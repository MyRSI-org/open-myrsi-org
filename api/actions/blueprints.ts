
import * as db from '../../lib/db.js';
import * as discord from '../../lib/discord.js';
import { sendPushToUsers } from '../../lib/push.js';
// Direct import, never via the lib/db.js barrel: tests that mock the barrel must
// still see the real notify / resolve calls.
import { resolveNotifications } from '../../lib/db/notifications.js';
import type { NotificationCategory } from '../../lib/notificationSpine.js';
import { SecurityDenial } from '../../lib/errors.js';
import { permissionSatisfied } from '../../lib/permissionImplications.js';
import { log as baseLog } from '../../lib/log.js';
import { startPost } from '../../lib/startedPosts.js';
// Direct imports, never through the barrel.
import { setBlueprintMaterials, getBlueprintBill, getCraftMaterials } from '../../lib/db/blueprintMaterials.js';
import { claimCraftMaterials, notifyCraftOwed, oweContractBuilds, requestCraftMaterials } from '../../lib/db/blueprints.js';
import { oweWithdrawal } from '../../lib/db/warehouseOwed.js';
import { oweIssuance } from './quartermaster.js';
import type { BlueprintRequest, BlueprintRequestStatus } from '../../types.js';

const log = baseLog.child({ module: 'actions.blueprints' });

// ----------------------------------------------------------------------------
// Payload shapes. Every handler receives the request body with actor-id fields
// (userId, organizationId) injected server-side by services.ts. These mirror the
// field reads below — narrowing the dispatcher's `payload: any` here is
// assignment-safe because the registry erases handler param types.
// ----------------------------------------------------------------------------

interface ActorPayload {
    organizationId: string;
    userId: number;
    user?: { roleId?: number | null; permissions?: string[] };
}

interface ListRegistryPayload extends ActorPayload {
    search?: string;
    craftableOnly?: boolean;
    ownerId?: number;
    limit?: number;
    /** Throw on a failed read instead of answering []. */
    strict?: unknown;
    /** The Registry opened on one blueprint (its address); another org's id names nothing. */
    blueprintId?: number;
}

interface ListCraftablePayload extends ActorPayload {
    category?: string;
    search?: string;
    limit?: number;
    /** Throw on a failed read instead of answering []. */
    strict?: unknown;
}

interface RegisterBlueprintPayload extends ActorPayload {
    qmCatalogId?: number | null;
    itemName: string;
    notes?: string | null;
    offersCrafting?: boolean;
}

interface UpdateBlueprintPayload extends ActorPayload {
    blueprintId: number;
    [key: string]: unknown;
}

interface BlueprintIdPayload extends ActorPayload {
    blueprintId: number;
}

interface ListRequestsPayload extends ActorPayload {
    status?: BlueprintRequestStatus;
    limit?: number;
    /** Throw on a failed read instead of answering []. */
    strict?: unknown;
}

interface CreateRequestPayload extends ActorPayload {
    qmCatalogId?: number | null;
    itemName: string;
    quantity?: number;
    materialsNote?: string | null;
    offerPriceUec?: number | null;
}

interface RequestIdPayload extends ActorPayload {
    requestId: number;
}

interface CancelRequestPayload extends RequestIdPayload {
    reason?: string;
}

/** The bill's lines, each read field by field in lib/db/blueprintMaterials.ts (never spread). */
interface SetMaterialsPayload extends BlueprintIdPayload {
    lines?: unknown;
}

interface RequestMaterialsPayload extends RequestIdPayload {
    lineIds?: unknown;
}

interface ClaimMaterialsPayload extends RequestIdPayload {
    amountUec?: unknown;
    note?: unknown;
}

/**
 * Only blueprint:manage may act on another member's row.
 *
 * Both capability helpers hard-deny Clients regardless of the permissions on
 * their role. Org admins can edit role permissions, and granting a Client
 * blueprint:craft would otherwise hand them the open board — every unclaimed
 * request in the org, complete with the requester's identity embed — which is
 * the module's Client boundary inverted. Clients get view + request; the
 * crafting side is members-only by construction, not by grant.
 *
 * NO ROLE-NAME BYPASS on the GRANT side. The real Admin role is unaffected.
 *
 * It claimed "a mis-named role can only ever be denied more, never granted more"
 * because Client was the fallback tier. False: the tier resolved by NAME first, so a
 * permissionless role named "Commander" mapped to Admin and sailed past every `role
 * === 'Client'` compare in this file. The deny is now keyed on the system Client
 * ROLE ID (isClientCaller), which cannot be forged by naming a role or defeated by
 * granting one a permission.
 *
 * And it must not become a bare permission test either: CLIENT_DEFAULT_PERMS is
 * enforced by repairDatabase / the portal audit / the seeder, but NOT by the tenant's
 * own role-permission update path — so an org admin really can grant its Client role
 * blueprint:craft from the Roles UI, which is exactly what the deny above is for.
 */
async function canManageBlueprints(organizationId: string, user?: { roleId?: number | null; permissions?: string[] }): Promise<boolean> {
    // Through the implication ladder, never a bare includes.
    if (!permissionSatisfied(user?.permissions, 'blueprint:manage')) return false;
    return !(await db.isClientCaller(organizationId, user));
}

async function canCraft(organizationId: string, user?: { roleId?: number | null; permissions?: string[] }): Promise<boolean> {
    if (!permissionSatisfied(user?.permissions, 'blueprint:craft')) return false;
    return !(await db.isClientCaller(organizationId, user));
}

/**
 * THE Client boundary. blueprint:view means two different things by role: a
 * member browses the registry (item + owner), a Client sees only the craftable
 * ITEM list. Clients are refused the registry read outright rather than served a
 * filtered version of it — see the note atop lib/db/blueprints.ts.
 */
async function assertNotClient(
    user: { roleId?: number | null; permissions?: string[] } | undefined,
    organizationId: string,
    userId: number,
): Promise<void> {
    // "Is a client" = holds the org's system Client ROLE. Not the role tier, which
    // was name-derived and therefore self-service via addRole; and not a permission
    // test, which would be defeated by an org granting blueprint:craft to its Client
    // role from the Roles UI. See isClientCaller.
    if (await db.isClientCaller(organizationId, user)) {
        throw new SecurityDenial('Clients can only see what the organization offers to craft.', {
            auditEvent: 'authz.role.denied',
            fields: { organizationId, userId },
        });
    }
}

/**
 * Notify everyone party to the request EXCEPT the actor. Computed as a set
 * rather than "the other one": when a blueprint:manage third party cancels, both
 * the requester and the mid-job crafter need telling, and a two-way swap would
 * have silently notified only the requester.
 *
 * Note both parties are already known to each other by the time either can be a
 * target (crafter_id is only set by that crafter's own claim), so this cannot
 * disclose an identity — and the bodies carry the item name only, never a name.
 *
 * ONE `sendPushToUsers` for the whole set (one row per party, one realtime
 * emit) with the org threaded through — the wrapper now writes the bell row and
 * refuses an unscoped fan-out. Every party notice is fyi on the subject
 * blueprint:<request id> so repeats fold at read time; `category` says what it
 * means to the recipient — `about_me` when it is their own request or claim
 * moving, `work` when something is now waiting on them.
 */
async function notifyParties(
    organizationId: string,
    request: Pick<BlueprintRequest, 'id' | 'requesterId' | 'crafterId'>,
    actorId: number,
    category: NotificationCategory,
    title: string,
    body: string,
) {
    const targets = [...new Set(
        [request.requesterId, request.crafterId]
            .filter((id): id is number => typeof id === 'number' && id !== actorId),
    )];
    if (targets.length === 0) return;
    try {
        await sendPushToUsers(targets, {
            title,
            body,
            tag: `blueprint-request-${request.id}`,
            notice: { category, source: 'blueprint', sourceId: String(request.id), link: 'blueprints' },
        }, organizationId);
    } catch (err) {
        log.warn('push failed', { organizationId, requestId: request.id, err });
    }
}

/**
 * Blueprint Manager RPC action handlers. All mutations are tenant-scoped via the
 * organizationId injected by services.ts. The optional-module feature gate
 * (organizations.features.blueprints) is enforced in services.ts before these
 * handlers are dispatched.
 */
/**
 * Post a new crafting request to the org's Discord channel.
 *
 * Mirrors notifyDiscordNewRequest (api/actions/requests.ts) — the same read of
 * discordConfig + brandingConfig, the same truncation helper, the same
 * swallow-everything try/catch, because the request is already persisted and
 * visible on the board and a Discord failure must never fail the submission.
 *
 * CONTENT IS DELIBERATELY NARROWER THAN THE BOARD, and deliberately WIDER than the
 * in-app notification a few lines below. Both are intentional:
 *
 *  - No requester identity. `blueprint:request` is a Client-default permission, so
 *    the requester can be an external customer. A Discord channel has no permission
 *    model, and naming them there turns a work board into member surveillance.
 *  - No materials note. It is 2000 characters of free text authored by that same
 *    Client-tier requester; it does not belong in an org channel.
 *  - Item, quantity and offered price DO ride. The in-app notification omits them
 *    (it is one click from the board, so it can afford to say nothing), but a
 *    Discord post nobody can evaluate is a post nobody acts on — the price is what
 *    makes a crafter open the board. Owner's call, recorded here so the difference
 *    between the two paths reads as a decision rather than an oversight.
 *
 * Item name is server-resolved from the registry (resolveCraftableItemName), so it
 * cannot be attacker-chosen text.
 */
async function notifyDiscordCraftingRequest(request: BlueprintRequest, organizationId: string) {
    try {
        const { data: settingsData } = await db.supabase.from('settings')
            .select('key, value')
            .eq('organization_id', organizationId)
            .in('key', ['discordConfig', 'brandingConfig']);
        const settings = (settingsData ?? []).reduce<Record<string, unknown>>((acc, curr: { key: string; value: unknown }) => ({ ...acc, [curr.key]: curr.value }), {});

        const discordConfig = settings.discordConfig as { craftingRequestChannelId?: string; newRequestChannelId?: string } | undefined;
        // Falls back to the service-request channel so an org that has already
        // configured Discord gets this without touching settings again.
        const channelId = discordConfig?.craftingRequestChannelId || discordConfig?.newRequestChannelId;
        if (!channelId) return;

        const branding = (settings.brandingConfig as { name?: string; iconUrl?: string } | undefined) || {};
        const safeValue = (val: unknown, fallback: string, maxLength = 1024) => {
            if (val === null || val === undefined) return fallback;
            const str = String(val).trim();
            if (str.length === 0) return fallback;
            return str.length > maxLength ? str.substring(0, maxLength - 3) + '...' : str;
        };

        const fields: { name: string; value: string; inline?: boolean }[] = [
            { name: 'Item', value: safeValue(request.itemName, 'Unspecified item', 256), inline: true },
            { name: 'Quantity', value: safeValue(request.quantity, '1', 32), inline: true },
        ];
        // Only when actually offered — a '0 aUEC' field reads as an insult rather
        // than as 'no price set'.
        if (typeof request.offerPriceUec === 'number' && request.offerPriceUec > 0) {
            fields.push({ name: 'Offered', value: `${request.offerPriceUec.toLocaleString('en-US')} aUEC`, inline: true });
        }

        const embed = {
            title: '🔧 NEW CRAFTING REQUEST',
            description: 'A new request is open on the crafting board.',
            color: 0xa855f7,
            fields,
            timestamp: new Date().toISOString(),
            footer: {
                text: `${branding.name || 'Organization'} Blueprint Manager`,
                ...(branding.iconUrl && branding.iconUrl.startsWith('http') ? { icon_url: branding.iconUrl } : {}),
            },
        };

        await discord.sendDiscordChannelMessage(channelId, { embeds: [embed] }, organizationId);
    } catch (err) {
        log.error('crafting request discord notification failed', { organizationId, requestId: request.id, err });
    }
}

/**
 * The board's owed row to every crafter, ONE `notify()` (not a row-per-recipient loop): one insert, one realtime emit,
 * every row on the subject blueprint:<request id>, so a claim or a cancel clears them all at once. OWED WORK (any crafter's
 * claim makes it obsolete), `kind: 'action'`. Written at the create and again at a release (the request back on the open
 * board), never to the requester (getCraftNotifyIds leaves them out) nor to `alsoExclude`. Best-effort: the request is
 * already written and on the board, so a failure never fails its act.
 */
async function oweCrafters(organizationId: string, requestId: number, requesterId: number, alsoExclude: readonly number[]): Promise<void> {
    try {
        const crafters = (await db.getCraftNotifyIds(organizationId, requesterId)).filter((id) => !alsoExclude.includes(id));
        // The one writer of the board's owed row (lib/db/blueprints.ts): fixed words, no requester, item or price.
        await notifyCraftOwed(organizationId, requestId, crafters);
    } catch (err) {
        log.error('crafting request notification failed', { organizationId, requestId, err });
    }
}

export const blueprintActions = {
    // --- REGISTRY (members) ---
    'blueprint:list_registry': async ({ organizationId, userId, user, search, craftableOnly, ownerId, limit, strict, blueprintId }: ListRegistryPayload) => {
        await assertNotClient(user, organizationId, userId);
        return db.listBlueprints(organizationId, { search, craftableOnly, ownerId, limit, strict: strict === true, id: blueprintId });
    },

    // --- CRAFTABLE ITEMS (everyone with blueprint:view, including Clients) ---
    'blueprint:list_craftable': async ({ organizationId, userId, search, limit, category, strict }: ListCraftablePayload) =>
        // viewerId is the dispatcher-forced actor, so the caller cannot ask to see
        // somebody else's list. It marks the viewer's OWN offers (requestable:false,
        // offeredByYou:true) instead of dropping them: they cannot raise a request
        // against themselves, but an offer that vanishes from the one tab named for
        // it reads as a broken toggle.
        db.listCraftableItems(organizationId, { search, limit, category, viewerId: userId, strict: strict === true }),

    // The registry is members-only on the write side too: a Client must not be
    // able to put their own name into it, whatever perms their role carries.
    'blueprint:register': async ({ organizationId, userId, user, qmCatalogId, itemName, notes, offersCrafting }: RegisterBlueprintPayload) => {
        await assertNotClient(user, organizationId, userId);
        return db.registerBlueprint({ qmCatalogId, itemName, notes, offersCrafting }, userId, organizationId);
    },

    // The rest-spread is the PATCH, and db.updateBlueprint applies an explicit
    // column allowlist to it — nothing here is written straight through.
    'blueprint:update': async ({ blueprintId, organizationId, userId, user, adminId, ...patch }: UpdateBlueprintPayload) => {
        await assertNotClient(user, organizationId, userId);
        return db.updateBlueprint(blueprintId, patch, organizationId, userId, await canManageBlueprints(organizationId, user));
    },

    'blueprint:delete': async ({ blueprintId, organizationId, userId, user }: BlueprintIdPayload) => {
        await assertNotClient(user, organizationId, userId);
        return db.deleteBlueprint(blueprintId, organizationId, userId, await canManageBlueprints(organizationId, user));
    },

    // --- CRAFTING REQUESTS ---
    'blueprint:list_requests': async ({ organizationId, userId, user, status, limit, strict }: ListRequestsPayload) =>
        db.listBlueprintRequests(organizationId, userId, {
            canCraft: await canCraft(organizationId, user),
            canManage: await canManageBlueprints(organizationId, user),
            status,
            limit,
            strict: strict === true,
        }),

    'blueprint:create_request': async ({ organizationId, userId, qmCatalogId, itemName, quantity, materialsNote, offerPriceUec }: CreateRequestPayload) => {
        const request = await db.createBlueprintRequest({ qmCatalogId, itemName, quantity, materialsNote, offerPriceUec }, userId, organizationId);
        // Tell the people who can actually take it. Best-effort: the request is
        // already persisted and visible on the open board, so a notification
        // failure must never fail the submission.
        await oweCrafters(organizationId, request.id, userId, []);
        // Separate from the in-app fan-out above: a Discord failure must not stop in-app notifications, and vice versa.
        // The module's own feature gate (OPTIONAL_FEATURE_NAMESPACES) already 403s this action when Blueprints is
        // disabled, so a disabled module cannot reach here and needs no second check. Not awaited: nothing reads the
        // post's answer and Discord may take ten seconds to give one; its failure is logged once, inside.
        startPost('crafting request', notifyDiscordCraftingRequest(request, organizationId));
        return request;
    },

    'blueprint:claim_request': async ({ requestId, organizationId, userId }: RequestIdPayload) => {
        const request = await db.claimBlueprintRequest(requestId, userId, organizationId);
        // The claim IS the work the board asked for: clear "New crafting request"
        // in every crafter's inbox at once. Awaited, never fatal — the claim is
        // already committed.
        await resolveNotifications({
            organizationId, source: 'blueprint', sourceId: String(request.id),
            resolvedBy: { by: 'user', userId }, scope: 'group',
        }).catch((err) => log.warn('claim resolve failed', { organizationId, requestId: request.id, err }));
        await notifyParties(organizationId, request, userId, 'about_me', 'Crafting request claimed',
            `Someone has claimed your request for "${request.itemName}".`);
        return request;
    },

    // A release puts the request back on the open board, so it is owed work again: the crafters are owed it afresh
    // through the create's own writer (oweCrafters), the requester and whoever released it left out, on the same
    // subject, so the create's resolve pair (the claim, the cancel, scope group) resolves it too.
    'blueprint:release_request': async ({ requestId, organizationId, userId, user }: RequestIdPayload) => {
        const { releasedCrafterId, releasedContractId, ...request } = await db.releaseBlueprintRequest(requestId, userId, organizationId, await canManageBlueprints(organizationId, user));
        // A contract's build (11-22): owed again only while its contract is taken on, its buyer and whoever released it left out.
        if (releasedContractId) await oweContractBuilds(organizationId, releasedContractId, { onlyIds: [request.id], alsoExclude: [userId] });
        else await oweCrafters(organizationId, request.id, request.requesterId, [userId]);
        // crafterId on the returned row is already null, so the ex-crafter is
        // reinstated here purely as a notification target — this is how a
        // blueprint:manage release reaches the member whose claim was taken.
        await notifyParties(organizationId, { ...request, crafterId: releasedCrafterId }, userId, 'about_me', 'Crafting request released',
            `The request for "${request.itemName}" is back on the open board.`);
        return request;
    },

    'blueprint:mark_ready': async ({ requestId, organizationId, userId }: RequestIdPayload) => {
        const request = await db.markBlueprintRequestReady(requestId, userId, organizationId);
        await notifyParties(organizationId, request, userId, 'about_me', 'Craft ready',
            `"${request.itemName}" is ready for delivery.`);
        return request;
    },

    'blueprint:mark_delivered': async ({ requestId, organizationId, userId }: RequestIdPayload) => {
        const request = await db.markBlueprintRequestDelivered(requestId, userId, organizationId);
        await notifyParties(organizationId, request, userId, 'work', 'Craft delivered',
            `"${request.itemName}" has been marked delivered. Confirm when you have it.`);
        return request;
    },

    'blueprint:confirm_received': async ({ requestId, organizationId, userId }: RequestIdPayload) => {
        const request = await db.confirmBlueprintRequestReceived(requestId, userId, organizationId);
        await notifyParties(organizationId, request, userId, 'work', 'Craft confirmed received',
            `The requester confirmed receipt of "${request.itemName}".`);
        return request;
    },

    'blueprint:cancel_request': async ({ requestId, organizationId, userId, user, reason }: CancelRequestPayload) => {
        const request = await db.cancelBlueprintRequest(requestId, userId, organizationId, await canManageBlueprints(organizationId, user), reason);
        // A cancel is the other way the board item stops being owed: the same
        // group resolve as a claim. Awaited, never fatal.
        await resolveNotifications({
            organizationId, source: 'blueprint', sourceId: String(request.id),
            resolvedBy: { by: 'user', userId }, scope: 'group',
        }).catch((err) => log.warn('cancel resolve failed', { organizationId, requestId: request.id, err }));
        await notifyParties(organizationId, request, userId, 'work', 'Crafting request cancelled',
            `The request for "${request.itemName}" was cancelled.`);
        return request;
    },

    // --- BILL OF MATERIALS. Members only: a Client keeps Craftable and their own requests. ---

    // The blueprint's owner, or blueprint:manage: replaces the bill (catalogue lines only, at most 30).
    'blueprint:set_materials': async ({ organizationId, userId, user, blueprintId, lines }: SetMaterialsPayload) => {
        await assertNotClient(user, organizationId, userId);
        return setBlueprintMaterials(organizationId, { userId, canManage: await canManageBlueprints(organizationId, user) }, blueprintId, lines);
    },

    // A blueprint's bill, for its editor (no stock figures).
    'blueprint:get_materials': async ({ organizationId, userId, user, blueprintId }: BlueprintIdPayload) => {
        await assertNotClient(user, organizationId, userId);
        return getBlueprintBill(organizationId, blueprintId);
    },

    // The craft card: the claiming crafter (or blueprint:manage) reads the craft's bill against both stores, now.
    'blueprint:craft_materials': async ({ organizationId, userId, user, requestId }: RequestIdPayload) => {
        await assertNotClient(user, organizationId, userId);
        return getCraftMaterials(organizationId, {
            userId, canManage: await canManageBlueprints(organizationId, user), permissions: user?.permissions ?? [],
        }, requestId);
    },

    // The claiming crafter asks the stores for lines of the craft's bill: each ask is the store's own request (a
    // withdrawal or a kit request) carrying the craft, and raises that request's owed row, as its own path does.
    'blueprint:request_materials': async ({ organizationId, userId, user, requestId, lineIds }: RequestMaterialsPayload) => {
        await assertNotClient(user, organizationId, userId);
        const result = await requestCraftMaterials(organizationId, { userId, permissions: user?.permissions ?? [] }, requestId, lineIds);
        for (const ask of result.asks) {
            if (ask.store === 'warehouse') oweWithdrawal(organizationId, String(ask.id), userId);
            else oweIssuance(organizationId, Number(ask.id), userId);
        }
        return result;
    },

    // The claiming crafter's claim for materials they bought. On a build the org sells through the Marketplace, a
    // pending payout to them on the treasury desk (the spine tells the desk); on a member's own craft, refused in words.
    'blueprint:claim_materials': async ({ organizationId, userId, user, requestId, amountUec, note }: ClaimMaterialsPayload) => {
        await assertNotClient(user, organizationId, userId);
        return claimCraftMaterials(organizationId, { userId }, requestId, amountUec, note);
    },
};
