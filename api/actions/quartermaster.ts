import * as db from '../../lib/db.js';
import { assertIssuanceNotSuspended, assertNotSuspended, liveSuspensionsAmong } from '../../lib/db/sanctions.js';
import { supplyActions } from '../../lib/db/logisticsSupply.js';
import { assertIssuerReadsOperation } from '../../lib/db/opKit.js';
import { askForPress, askUnitKit, declineUnitAsk, issueUnitAsk, readUnitMembers, resolveUnitAskOwed, withdrawUnitAsk, type AskUnitKitInput } from '../../lib/db/qmUnitAsks.js';
import { sendPushToPermission } from '../../lib/push.js';
// Direct import, never via the lib/db.js barrel: tests that mock the barrel must
// still see the real resolve call.
import { resolveNotifications } from '../../lib/db/notifications.js';
import { log as baseLog } from '../../lib/log.js';
import { createPlaceAction, updatePlaceAction, archivePlaceAction } from './places.js';
import { tellMembers } from './logistics.js';
import { setKitLevel } from '../../lib/db/stockLevels.js';
import { kitRequestIdOf } from '../../lib/db/quartermaster.js';
import { oncePerPress, pressKeyOf } from '../../lib/db/qmPressOnce.js';
import { reasonProblem, DECLINE_REASON_MAX, CHASE_INTERVAL_HOURS, UNIT_ASK_MEMBERS_MAX } from '../../lib/logistics/rules.js';
import { permissionSatisfied } from '../../lib/permissionImplications.js';
import { RenderableDenial } from '../../lib/errors.js';
import { withholdKitOps, withholdOverdue, withholdOverview, type KitViewer } from '../../lib/db/kitOps.js';
import { landHistoryCursor, landHistoryTerm } from '../../lib/db/historyPage.js';
import type { QmCatalogCategory, QmCondition, QmIssuanceStatus, User } from '../../types.js';

const log = baseLog.child({ module: 'actions.quartermaster' });

// --- Payload shapes ---
// Every payload carries the actor's organizationId (injected server-side) and,
// for mutations, the authenticated userId. Numeric ids are treated as numbers
// by the lib/db layer; the listing handlers coerce loosely-typed client values.

interface OrgOnlyPayload {
    organizationId: string;
}

/** The authed member (a PLUMBING field the dispatcher forces); absent, every operation on kit is withheld. */
type KitReader = { user?: KitViewer | null };
const kitViewerOf = (user: KitViewer | null | undefined): KitViewer => user ?? { id: 0, permissions: [] };

interface SearchCatalogPayload {
    organizationId: string;
    query: string;
    source?: 'custom' | 'platform' | 'both';
    limit?: number;
}

interface CreateCatalogItemPayload {
    organizationId: string;
    name: string;
    category: QmCatalogCategory;
    subcategory?: string | null;
    attributes?: Record<string, unknown>;
    thumbnailUrl?: string | null;
    wikiUrl?: string | null;
}

interface UpdateCatalogItemPayload {
    organizationId: string;
    catalogId: number;
    name?: string;
    category?: QmCatalogCategory;
    subcategory?: string | null;
    attributes?: Record<string, unknown>;
    thumbnailUrl?: string | null;
    wikiUrl?: string | null;
}

interface DeleteCatalogItemPayload {
    organizationId: string;
    catalogId: number;
}

// Catalog-attribute facets. Loosely typed off the wire; coerced/validated via
// facetCategory/facetStr/facetKind before reaching the db layer.
interface InventoryFacetFields {
    category?: unknown;
    subcategory?: unknown;
    sizeLabel?: unknown;
    manufacturer?: unknown;
    itemKind?: unknown;
    attributes?: unknown;
}

interface ListInventoryPayload extends InventoryFacetFields {
    organizationId: string;
    includeArchived?: boolean;
    locationId?: number | string | null;
    catalogId?: number | string | null;
    search?: string;
    limit?: number;
    offset?: number;
}

interface CountInventoryPayload extends InventoryFacetFields {
    organizationId: string;
    includeArchived?: boolean;
    locationId?: number | string | null;
    catalogId?: number | string | null;
    search?: string;
}

interface FacetsPayload {
    organizationId: string;
    includeArchived?: boolean;
}

interface CreateInventoryPayload {
    organizationId: string;
    userId: number;
    catalogId?: number | null;
    customName?: string | null;
    locationId?: number | null;
    condition?: QmCondition;
    initialQuantity: number;
    notes?: string | null;
}

interface UpdateInventoryPayload {
    organizationId: string;
    inventoryId: number;
    locationId?: number | null;
    condition?: QmCondition;
    notes?: string | null;
    customName?: string | null;
}

/** Part of a line moved (qm:transfer_inventory); every field typed and checked by the db layer. */
interface TransferInventoryPayload {
    organizationId: string;
    userId: number;
    inventoryId: unknown;
    quantity: unknown;
    toPlaceId: unknown;
    condition?: unknown;
}

interface RemoveInventoryPayload {
    organizationId: string;
    userId: number;
    inventoryId: number;
}

interface AdjustInventoryPayload {
    organizationId: string;
    userId: number;
    inventoryId: number;
    delta: number;
    reason: 'adjust' | 'loss' | 'destruction';
    notes?: string | null;
}

interface ListIssuancesPayload extends KitReader {
    organizationId: string;
    status?: QmIssuanceStatus | 'open' | 'closed';
    userIdFilter?: number;
    inventoryId?: number;
    limit?: number;
    /** Kit History's page (closed issues, keyset, a term), answered as { rows, next, meta }. */
    paged?: boolean;
    cursor?: unknown;
    term?: unknown;
}

interface RequestIssuancePayload {
    organizationId: string;
    userId: number;
    inventoryId: number;
    issuedToUserId?: number;
    quantity: number;
    dueBackAt?: string | null;
    notes?: string | null;
    operationId?: string | null;
}

interface FulfilIssuancePayload {
    organizationId: string;
    userId: number;
    issuanceId: number;
}

interface IssueDirectPayload {
    organizationId: string;
    userId: number;
    user?: User;
    inventoryId: number;
    issuedToUserId: number;
    quantity: number;
    dueBackAt?: string | null;
    notes?: string | null;
    operationId?: string | null;
}

interface IssueBulkPayload {
    organizationId: string;
    userId: number;
    user?: User;
    issuedToUserId: number;
    lines: { inventoryId: number; quantity: number }[];
    dueBackAt?: string | null;
    notes?: string | null;
    operationId?: string | null;
    /** Issue kit's press key: the same key again after a lost answer gets that answer, never a second issue. */
    pressKey?: unknown;
}

interface ReturnIssuancePayload {
    organizationId: string;
    userId: number;
    issuanceId: number;
    returnedQuantity: number;
    outcome: 'returned_on_time' | 'returned_late' | 'returned_damaged';
    notes?: string | null;
}

interface ReturnBulkPayload {
    organizationId: string;
    userId: number;
    lines: {
        issuanceId: number;
        returnedQuantity: number;
        outcome: 'returned_on_time' | 'returned_late' | 'returned_damaged';
    }[];
    notes?: string | null;
}

interface WriteOffIssuancePayload {
    organizationId: string;
    userId: number;
    issuanceId: number;
    outcome: 'lost' | 'destroyed_in_action';
    notes?: string | null;
}

interface OverviewPayload {
    organizationId: string;
    user?: KitViewer | null;
}

interface DeclineIssuancePayload {
    organizationId: string;
    userId: number;
    issuanceId: number;
    reason?: unknown;
}

interface ChaseIssuancePayload {
    organizationId: string;
    userId: number;
    issuanceId: number;
}

interface WithdrawIssuancePayload {
    organizationId: string;
    userId: number;
    issuanceId?: unknown;
}

interface SetKitLevelPayload {
    organizationId: string;
    userId: number;
    placeId?: unknown;
    catalogId?: unknown;
    customName?: unknown;
    minLevel?: unknown;
}

interface AskUnitKitPayload extends AskUnitKitInput { organizationId: string; userId: number; user?: User | null }
interface UnitAskPayload extends KitReader { organizationId: string; userId: number; askId?: unknown }
interface IssueUnitAskPayload extends UnitAskPayload { excludeSuspended?: unknown }
interface DeclineUnitAskPayload extends UnitAskPayload { reason?: unknown }

// --- Facet coercion --- Client-supplied facet values are non-sensitive item
// metadata but still coerced to a safe shape before hitting the db layer:
// strings trimmed + length-capped, category constrained to the known enum,
// itemKind to a fixed pair. Applied to BOTH list and count so the two stay in
// read-parity.
const CATEGORY_VALUES: readonly QmCatalogCategory[] = ['weapon', 'armor', 'component', 'consumable', 'misc'];

const facetStr = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    return t ? t.slice(0, 120) : null;
};

const facetCategory = (v: unknown): QmCatalogCategory | null => {
    const s = facetStr(v);
    return s && (CATEGORY_VALUES as readonly string[]).includes(s) ? (s as QmCatalogCategory) : null;
};

const facetKind = (v: unknown): 'vehicle' | 'personal' | null =>
    v === 'vehicle' || v === 'personal' ? v : null;

// JSONB attribute facets: rebuild the map from an ALLOWLIST of facetable keys
// only (db.FACETABLE_ATTR_KEYS) with trimmed, length-capped string values, so a
// client can never inject arbitrary keys/values into the catalog.attributes
// containment filter.
const facetAttributes = (v: unknown): Record<string, string> | null => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const src = v as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const key of db.FACETABLE_ATTR_KEYS) {
        const val = src[key];
        if (typeof val === 'string' && val.trim()) out[key] = val.trim().slice(0, 120);
    }
    return Object.keys(out).length ? out : null;
};

const facetOptsFrom = (p: InventoryFacetFields) => ({
    category: facetCategory(p.category),
    subcategory: facetStr(p.subcategory),
    sizeLabel: facetStr(p.sizeLabel),
    manufacturer: facetStr(p.manufacturer),
    itemKind: facetKind(p.itemKind),
    attributes: facetAttributes(p.attributes),
});

/**
 * OWED WORK (any qm:manage holder can fulfil it), so the row is an
 * `action` on qm:<issuance id> and the whole group resolves when one of
 * them does. Generic body by rule: the quantity and the item name fan to
 * every manager; the issuance queue has them. The requester is not owed
 * their own request, so they leave the audience after resolution (29b: an
 * action is owed by a DIFFERENT person).
 */
export function oweIssuance(organizationId: string, issuanceId: number, requesterId: number): void {
    sendPushToPermission('qm:manage', {
        title: 'Issuance request',
        body: 'A kit issuance has been requested.',
        tag: `qm-request-${issuanceId}`,
        data: { view: 'quartermaster-requests', issuanceId },
        notice: { kind: 'action', category: 'work', source: 'qm', sourceId: String(issuanceId), link: 'quartermaster-requests', excludeUserIds: [requesterId] },
    }, organizationId).catch((err) => log.warn('request push failed', { err }));
}

/**
 * Quartermaster RPC action handlers. All mutations are tenant-scoped via the
 * organizationId injected by services.ts. Feature-flag gate and permission
 * checks are enforced in services.ts before these handlers are dispatched.
 */
export const quartermasterActions = {
    // --- CATALOG ---
    'qm:list_catalog': async ({ organizationId }: OrgOnlyPayload) =>
        db.listCatalog(organizationId),

    'qm:search_catalog': async ({ organizationId, query, source, limit }: SearchCatalogPayload) =>
        db.searchCatalog(organizationId, { query, source, limit }),

    'qm:create_catalog_item': async ({ organizationId, name, category, subcategory, attributes, thumbnailUrl, wikiUrl }: CreateCatalogItemPayload) =>
        db.createCatalogItem(organizationId, { name, category, subcategory, attributes, thumbnailUrl, wikiUrl }),

    'qm:update_catalog_item': async ({ organizationId, catalogId, name, category, subcategory, attributes, thumbnailUrl, wikiUrl }: UpdateCatalogItemPayload) =>
        db.updateCatalogItem(organizationId, { id: catalogId, name, category, subcategory, attributes, thumbnailUrl, wikiUrl }),

    'qm:delete_catalog_item': async ({ organizationId, catalogId }: DeleteCatalogItemPayload) =>
        db.deleteCatalogItem(organizationId, catalogId),

    // --- Places are the org's (lib/db/places.ts, the org:places:* actions). These four stay for
    // one release as thin aliases onto the places handlers, on their old qm:* permissions and
    // the Quartermaster switch. Delete ARCHIVES: it never removes a place or anything that sits
    // at it. The list is active places only.
    'qm:list_locations': async ({ organizationId }: OrgOnlyPayload) =>
        db.listQmLocations(organizationId),

    'qm:create_location': createPlaceAction,

    'qm:update_location': updatePlaceAction,

    'qm:delete_location': archivePlaceAction,

    // --- INVENTORY ---
    'qm:list_inventory': async (payload: ListInventoryPayload) => {
        const { organizationId, includeArchived, locationId, catalogId, search, limit, offset } = payload;
        return db.listInventory(organizationId, {
            includeArchived: !!includeArchived,
            locationId: locationId != null ? Number(locationId) : null,
            catalogId: catalogId != null ? Number(catalogId) : null,
            search: typeof search === 'string' ? search : undefined,
            ...facetOptsFrom(payload),
            limit: typeof limit === 'number' ? limit : undefined,
            offset: typeof offset === 'number' ? offset : undefined,
        });
    },

    'qm:count_inventory': async (payload: CountInventoryPayload) => {
        const { organizationId, includeArchived, locationId, catalogId, search } = payload;
        return db.listInventoryCount(organizationId, {
            includeArchived: !!includeArchived,
            locationId: locationId != null ? Number(locationId) : null,
            catalogId: catalogId != null ? Number(catalogId) : null,
            search: typeof search === 'string' ? search : undefined,
            ...facetOptsFrom(payload),
        });
    },

    'qm:list_inventory_facets': async ({ organizationId, includeArchived }: FacetsPayload) =>
        db.getArmoryFacets(organizationId, { includeArchived: !!includeArchived }),

    'qm:create_inventory': async ({ organizationId, userId, catalogId, customName, locationId, condition, initialQuantity, notes }: CreateInventoryPayload) =>
        db.createInventoryItem(organizationId, userId, { catalogId, customName, locationId, condition, initialQuantity, notes }),

    'qm:update_inventory': async ({ organizationId, inventoryId, locationId, condition, notes, customName }: UpdateInventoryPayload) =>
        db.updateInventoryItem(organizationId, { id: inventoryId, locationId, condition, notes, customName }),

    // Part of a line to another place and/or condition, both halves in one transaction (068).
    'qm:transfer_inventory': async ({ organizationId, userId, inventoryId, quantity, toPlaceId, condition }: TransferInventoryPayload) =>
        db.transferInventory(organizationId, userId, { inventoryId, quantity, toPlaceId, condition }),

    'qm:remove_inventory': async ({ organizationId, userId, inventoryId }: RemoveInventoryPayload) =>
        db.removeInventoryItem(organizationId, userId, inventoryId),

    'qm:adjust_inventory': async ({ organizationId, userId, inventoryId, delta, reason, notes }: AdjustInventoryPayload) =>
        db.adjustInventoryStock(organizationId, userId, { inventoryId, delta, reason, notes }),

    // --- ISSUANCES ---
    'qm:list_issuances': async ({ organizationId, user, status, userIdFilter, inventoryId, limit, paged, cursor, term }: ListIssuancesPayload) => {
        if (paged === true) {
            // Kit History's page: the cursor and term landed (a bad one refused, 400) before any read.
            const page = await db.listClosedIssuancesPage(organizationId, { cursor: landHistoryCursor(cursor, 'number'), term: landHistoryTerm(term), limit });
            return { ...page, rows: await withholdKitOps(organizationId, kitViewerOf(user), page.rows) };
        }
        return withholdKitOps(organizationId, kitViewerOf(user), await db.listIssuances(organizationId, { status, userId: userIdFilter, inventoryId, limit }));
    },

    'qm:request_issuance': async ({
        organizationId, userId, user, inventoryId, issuedToUserId, quantity, dueBackAt, notes, operationId,
    }: RequestIssuancePayload & { user?: User | null }) => {
        // The kit's record and its notices go to the member it is for, so only a qm:manage holder may ask for
        // someone else (a member could otherwise file kit in another member's name that the asker cannot see).
        if (issuedToUserId !== undefined && issuedToUserId !== null && issuedToUserId !== userId
            && !permissionSatisfied(user?.permissions, 'qm:manage')) {
            throw new RenderableDenial('You can only request kit for yourself.', {
                auditEvent: 'authz.denied',
                clientCode: 'KIT_FOR_SELF',
                httpStatus: 403,
                fields: { organizationId, userId, targetUserId: Number(issuedToUserId) || null },
            });
        }
        // A live kit suspension of the member it is for refuses the ask, with its end date only.
        await assertNotSuspended(organizationId, issuedToUserId ?? userId, 'kit');
        // An operation the asker may not read is refused in the missing words, as an issue's is.
        await assertIssuerReadsOperation(organizationId, user, operationId);
        const issuance = await db.requestIssuance(organizationId, userId, {
            inventoryId, issuedToUserId, quantity, dueBackAt, notes, operationId,
        });
        oweIssuance(organizationId, issuance.id, userId);
        return issuance;
    },

    'qm:fulfil_issuance': async ({ organizationId, userId, issuanceId }: FulfilIssuancePayload) => {
        // The kit's member under a live kit suspension: refused, with its end date only.
        await assertIssuanceNotSuspended(organizationId, issuanceId);
        const ok = await db.fulfilIssuance(organizationId, userId, issuanceId);
        if (ok) {
            // Fulfil is the ONLY exit of `requested` (lib/db/quartermaster.ts
            // fulfilIssuance; there is no qm reset handler), so this is the one place
            // the group's action row clears. Awaited, never fatal.
            await resolveNotifications({
                organizationId, source: 'qm', sourceId: String(issuanceId),
                resolvedBy: { by: 'user', userId }, scope: 'group',
            }).catch((err) => log.warn('fulfil resolve failed', { organizationId, issuanceId, err }));
            // Notify the recipient that their request was fulfilled. It was looked
            // up in a one-row list of the org's newest issuances, so the requester
            // was told only by luck.
            const issuance = await db.getQmIssuance(organizationId, issuanceId).catch((err) => {
                log.warn('fulfil: the issuance could not be read back', { organizationId, issuanceId, err });
                return null;
            });
            if (issuance && issuance.issuedToUserId !== userId) {
                await db.createNotification(organizationId, issuance.issuedToUserId, {
                    type: 'qm_issuance',
                    title: 'Loadout ready',
                    body: `Your issuance of ${issuance.quantity}× ${issuance.inventory?.catalog?.name || issuance.inventory?.customName || 'item'} has been fulfilled.`,
                    link: 'quartermaster-record',
                    metadata: { issuanceId },
                    category: 'about_me',
                    source: 'qm',
                    sourceId: String(issuanceId),
                }).catch((err) => log.warn('fulfil notification failed', { err }));
            }
        }
        return { applied: ok };
    },

    'qm:issue_direct': async ({
        organizationId, userId, user, inventoryId, issuedToUserId, quantity, dueBackAt, notes, operationId,
    }: IssueDirectPayload) => {
        // Kit is not issued to a member under a live kit suspension (the end date only).
        await assertNotSuspended(organizationId, issuedToUserId, 'kit');
        await assertIssuerReadsOperation(organizationId, user, operationId);
        const issuanceId = await db.issueDirect(organizationId, userId, {
            inventoryId, issuedToUserId, quantity, dueBackAt, notes, operationId,
        });
        if (issuedToUserId !== userId) {
            // The recipient's own kit: fyi, about_me, subject qm:<issuance id> so
            // repeats within the hour fold into one line.
            await db.createNotification(organizationId, issuedToUserId, {
                type: 'qm_issuance',
                title: 'Loadout issued',
                body: `You've been issued ${quantity}× item by an officer.`,
                link: 'quartermaster-record',
                metadata: { issuanceId },
                category: 'about_me',
                source: 'qm',
                sourceId: String(issuanceId),
            }).catch((err) => log.warn('issue notification failed', { err }));
        }
        return { issuanceId };
    },

    'qm:issue_bulk': async ({
        organizationId, userId, user, issuedToUserId, lines, dueBackAt, notes, operationId, pressKey,
    }: IssueBulkPayload) => oncePerPress(`${organizationId}:${userId}`, pressKeyOf(pressKey), { issuedToUserId, lines, dueBackAt, notes, operationId }, async () => {
        // One press, one issue: a press sent again after its answer was lost gets the first answer (lib/db/qmPressOnce.ts).
        // The same for a whole kit at once.
        await assertNotSuspended(organizationId, issuedToUserId, 'kit');
        await assertIssuerReadsOperation(organizationId, user, operationId);
        const issuanceIds = await db.issueDirectBulk(organizationId, userId, {
            issuedToUserId, lines, dueBackAt, notes, operationId,
        });
        if (issuedToUserId !== userId && issuanceIds.length > 0) {
            // One notice for the whole kit; the subject is the first issuance id
            // (the bulk proc returns them in line order) so the row still deep-links
            // to a record and groups with the recipient's other qm rows.
            await db.createNotification(organizationId, issuedToUserId, {
                type: 'qm_issuance',
                title: 'Kit issued',
                body: `An officer issued ${issuanceIds.length} ${issuanceIds.length === 1 ? 'item' : 'items'} to you.`,
                link: 'quartermaster-record',
                metadata: { issuanceId: issuanceIds[0] },
                category: 'about_me',
                source: 'qm',
                sourceId: String(issuanceIds[0]),
            }).catch((err) => log.warn('bulk issue notification failed', { err }));
        }
        return { issuanceIds };
    }),

    'qm:return_issuance': async ({ organizationId, userId, issuanceId, returnedQuantity, outcome, notes }: ReturnIssuancePayload) => {
        const ok = await db.returnIssuance(organizationId, userId, { issuanceId, returnedQuantity, outcome, notes });
        return { applied: ok };
    },

    'qm:return_bulk': async ({ organizationId, userId, lines, notes }: ReturnBulkPayload) => {
        const closed = await db.returnIssuanceBulk(organizationId, userId, { lines, notes });
        return { closed };
    },

    'qm:write_off_issuance': async ({ organizationId, userId, issuanceId, outcome, notes }: WriteOffIssuancePayload) => {
        const ok = await db.writeOffIssuance(organizationId, userId, { issuanceId, outcome, notes });
        return { applied: ok };
    },

    // --- The overview's latest issuances name other members' kit, so they ride only for qm:manage.
    'qm:get_overview': async ({ organizationId, user }: OverviewPayload) =>
        withholdOverview(organizationId, kitViewerOf(user),
            await db.getQuartermasterOverview(organizationId, { withRecent: permissionSatisfied(user?.permissions, 'qm:manage') })),

    'qm:export_csv': async ({ organizationId }: OrgOnlyPayload) => {
        const csv = await db.exportInventoryCsv(organizationId);
        return { csv, filename: `inventory-${new Date().toISOString().slice(0, 10)}.csv` };
    },

    // --- OVERDUE (qm:manage: every row names a member's kit) — at most 200 rows and the exact total ---
    'qm:list_overdue': async ({ organizationId, user }: OrgOnlyPayload & KitReader) =>
        withholdOverdue(organizationId, kitViewerOf(user), await db.listOverdueIssuances(organizationId)),

    // --- Declining a request, chasing kit, levels ---

    // A requested issuance declined with a reason the member reads. The managers' owed-work row (source qm,
    // the issuance id) resolves ONLY when a row moved — a second decline, a decline after a fulfil or a
    // foreign id moves nothing and resolves nothing (the action row and its resolve path together).
    'qm:decline_issuance': async ({ organizationId, userId, issuanceId, reason }: DeclineIssuancePayload) => {
        const problem = reasonProblem(reason, DECLINE_REASON_MAX);
        if (problem) throw new Error(problem === 'Say why.' ? 'Enter a reason for declining.' : problem);
        // The id landed once (a whole number, else 400) and used for the write and the owed row alike.
        const id = kitRequestIdOf(issuanceId);
        const moved = await db.declineIssuance(organizationId, userId, id, String(reason).trim());
        if (!moved.applied) return { applied: false };
        await resolveNotifications({
            organizationId, source: 'qm', sourceId: String(id),
            resolvedBy: { by: 'user', userId }, scope: 'group',
        }).catch((err) => log.warn('decline resolve failed', { organizationId, issuanceId: id, err }));
        if (moved.issuedToUserId !== userId) {
            await tellMembers(organizationId, [moved.issuedToUserId], {
                type: 'qm_issuance', title: 'Kit request declined', body: 'Your kit request was declined. View it for the reason.',
                link: 'quartermaster-record', source: 'qm', sourceId: String(id),
            });
        }
        return { applied: true };
    },

    // A member takes back their own ask while it is still requested (qm:request; the dispatcher forces userId). The managers'
    // owed-work row resolves ONLY when a row moved, by the decline's resolve path; nobody is told (the member did it).
    'qm:withdraw_issuance': async ({ organizationId, userId, issuanceId }: WithdrawIssuancePayload) => {
        const id = kitRequestIdOf(issuanceId);
        const moved = await db.withdrawIssuance(organizationId, userId, id);
        if (!moved.applied) return { applied: false };
        await resolveNotifications({
            organizationId, source: 'qm', sourceId: String(id),
            resolvedBy: { by: 'user', userId }, scope: 'group',
        }).catch((err) => log.warn('withdraw resolve failed', { organizationId, issuanceId: id, err }));
        return { applied: true };
    },

    // Reading 9: a manual reminder, at most once a day per item; the holder is told (bell only).
    'qm:chase_issuance': async ({ organizationId, userId, issuanceId }: ChaseIssuancePayload) => {
        const moved = await db.chaseIssuance(organizationId, Number(issuanceId), CHASE_INTERVAL_HOURS);
        if (!moved.applied) return { applied: false };
        if (moved.issuedToUserId !== userId) {
            await tellMembers(organizationId, [moved.issuedToUserId], {
                type: 'qm_issuance', title: 'Kit is due back', body: 'Kit issued to you is due back.',
                link: 'quartermaster-record', source: 'qm', sourceId: String(issuanceId),
            });
        }
        return { applied: true };
    },

    // --- A unit's kit (lib/db/qmUnitAsks.ts; the owed row and every path that resolves it are documented there) ---

    // The unit's own leader, or qm:manage: the writer asks, after the unit is asserted in this org.
    'qm:ask_unit_kit': async ({ organizationId, user, userId, unitId, lines, reason, operationId, dueBackAt }: AskUnitKitPayload) =>
        askUnitKit(organizationId, { id: userId, permissions: user?.permissions }, { unitId, lines, reason, operationId, dueBackAt },
            (id) => assertIssuerReadsOperation(organizationId, user, id)),

    'qm:withdraw_unit_ask': async ({ organizationId, user, userId, askId }: UnitAskPayload) => {
        const moved = await withdrawUnitAsk(organizationId, { id: userId, permissions: user?.permissions }, askId);
        // A quartermaster took back a leader's ask: the leader hears it, generically; their own read says the rest.
        if (moved.applied && moved.requesterId !== null && moved.requesterId !== userId) {
            await tellMembers(organizationId, [moved.requesterId], {
                type: 'qm_unit_ask_closed', title: 'A unit kit ask was withdrawn', body: 'A unit kit ask of yours was withdrawn.',
                link: 'quartermaster-record', source: 'qm_unit_ask', sourceId: String(askId),
            });
        }
        return { applied: moved.applied };
    },

    // Issue all. Who is in the unit is read HERE, at the press; a suspended member is named with their end date, and the press
    // repeats with excludeSuspended (a flag, never a list: the server decides who is suspended, at that press).
    'qm:issue_unit_ask': async ({ organizationId, userId, askId, excludeSuspended }: IssueUnitAskPayload) => {
        const ask = await askForPress(organizationId, askId);
        const members = await readUnitMembers(organizationId, ask.unitId);
        if (members === null) {
            throw new RenderableDenial(`Units over ${UNIT_ASK_MEMBERS_MAX} members can't be issued at once. Issue individually.`, {
                auditEvent: 'qm.unit_ask.too_many', clientCode: 'UNIT_TOO_LARGE', httpStatus: 409, outcome: 'refused', fields: { organizationId, askId: ask.askId },
            });
        }
        const suspended = await liveSuspensionsAmong(organizationId, members.map((m) => m.id), 'kit');
        if (suspended.size > 0 && excludeSuspended !== true) {
            throw new RenderableDenial('Some members are under kit suspension. Issue to the remaining members?', {
                auditEvent: 'qm.unit_ask.suspended', clientCode: 'MEMBERS_SUSPENDED', httpStatus: 409, outcome: 'refused', fields: { organizationId, askId: ask.askId },
                data: { suspended: members.filter((m) => suspended.has(m.id)).map((m) => ({ memberId: m.id, name: m.name, endsAt: suspended.get(m.id) })) },
            });
        }
        const to = members.filter((m) => !suspended.has(m.id)).map((m) => m.id);
        if (to.length === 0) {
            throw new RenderableDenial('No members of this unit can be issued kit.', {
                auditEvent: 'qm.unit_ask.nobody', clientCode: 'NOBODY_TO_ISSUE', httpStatus: 409, outcome: 'refused', fields: { organizationId, askId: ask.askId },
            });
        }
        const issued = await issueUnitAsk(organizationId, userId, ask.askId, to);
        await resolveUnitAskOwed(organizationId, ask.askId, { by: 'user', userId })
            .catch((err) => log.warn('issue all: the owed row was not resolved', { organizationId, askId: ask.askId, err }));
        // Each member's own kit, as a bulk issue tells them: bell only, generic, their record behind the link.
        await tellMembers(organizationId, issued.members.filter((id) => id !== userId), {
            type: 'qm_issuance', title: 'Kit issued', body: 'An officer issued kit to you.', link: 'quartermaster-record', source: 'qm_unit_ask', sourceId: ask.askId,
        });
        return { issued: issued.members.length, issuanceIds: issued.issuanceIds, skipped: suspended.size };
    },

    'qm:decline_unit_ask': async ({ organizationId, userId, askId, reason }: DeclineUnitAskPayload) => {
        const moved = await declineUnitAsk(organizationId, userId, askId, reason);
        if (!moved.applied) return { applied: false };
        if (moved.requesterId !== null && moved.requesterId !== userId) {
            await tellMembers(organizationId, [moved.requesterId], {
                type: 'qm_unit_ask_declined', title: 'Unit kit request declined', body: 'Your unit kit request was declined. View it for the reason.',
                link: 'quartermaster-record', source: 'qm_unit_ask', sourceId: String(askId),
            });
        }
        return { applied: true };
    },

    // Members' supply, kit side (lib/db/logisticsSupply.ts: the owed row and every path that resolves it).
    ...supplyActions('kit'),

    // The level kept of one item at one place (null clears it).
    'qm:set_level': async ({ organizationId, userId, placeId, catalogId, customName, minLevel }: SetKitLevelPayload) =>
        setKitLevel(organizationId, userId, { placeId, catalogId, customName, minLevel }),
};
