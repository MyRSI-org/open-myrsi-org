
import { supabase, handleSupabaseError, safeFetch, broadcastToOrg, isModuleOn, isClientCallerFailClosed } from './common.js';
import { isMissingRelationError } from './missingRelation.js';
import { toBlueprint, toBlueprintRequest, toCraftableItem } from './mappers.js';
import { escapeLikePattern, requireIntId } from '../pgrest.js';
import { SecurityDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { log as baseLog } from '../log.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { assertNotSuspended } from './sanctions.js';
import { cancelWithdrawalRequest } from './warehouse.js';
import { resolveWithdrawalOwed } from './warehouseOwed.js';
import { declineIssuance } from './quartermaster.js';
import { notify, resolveNotifications } from './notifications.js';
import {
    MATERIALS_CLAIMABLE_STATUSES, craftMaterialsClaimed, loadCraftInOrg, materialsRefusal, readBillRows,
    readBillShelves, readClaimContract, readCraftAsks, readCraftOpenAsks, readMaterialNames, type BillLine, type ShelfRow,
} from './blueprintMaterials.js';
import {
    BILL_LINES_MAX, BILL_RACE_WORDS, CLAIM_SOURCE, CLAIM_WORDS, MATERIALS_CLAIM_MAX_UEC, MATERIALS_CLAIM_NOTE_MAX, craftMaterialsNotes,
    craftMaterialsSourceId, craftReadiness, materialKey, type MaterialsAsk, type MaterialsAskResult, type MaterialsClaimResult,
} from '../blueprintMaterials.js';
import { financesSwitchOn, postLedgerEntry } from './ledgerSpine.js';
import type { Blueprint, BlueprintRequest, BlueprintRequestStatus, CraftableItem } from '../../types.js';
import type { BuildStageOutcome } from './marketplace.js';

const log = baseLog.child({ module: 'db.blueprints' });

// ---------------------------------------------------------------------------
// Blueprint Manager — registry + two-sided crafting-request lifecycle.
// ---------------------------------------------------------------------------
// THE CLIENT BOUNDARY, in one place: a Client may learn WHAT the org can craft,
// never WHO owns the blueprint. That is enforced by having two separate reads —
// listBlueprints (members; embeds the owner) and listCraftableItems (Clients;
// selects three item columns and no owner_id at all) — rather than one query
// that is filtered afterwards. Do not "unify" them: the guarantee here is that
// the owner column is never fetched on the Client path, so there is nothing for
// a later mapper/serialiser change to leak. The tables are also deny_all +
// grant-revoked for anon/authenticated, so the same split cannot be walked
// around over PostgREST with the published anon key.
//
// crafter_id is the ONE place a requester learns an owner's identity, and only
// after that crafter voluntarily claims their request.

/** Shape `safeFetch<T>` expects: a thenable yielding { data, error }. */
type FetchResult<T> = PromiseLike<{ data: T | null; error: { code?: string; message?: string; hint?: string; details?: string } | null }>;

/** A read that throws on failure when the caller asked for `strict`, else safeFetch's empty fallback. */
async function readRows<T>(query: FetchResult<T[]>, strict: boolean | undefined, label: string): Promise<T[]> {
    if (!strict) return (await safeFetch(query, [] as T[], label)) || [];
    const { data, error } = await query;
    handleSupabaseError({ error, message: `Failed to load ${label}` });
    return data || [];
}

/**
 * Blueprints' realtime: one id, never content, on the STAFF channel (lib/db/common.ts STAFF_EVENTS). The receiver
 * re-reads through blueprint:list_requests / list_registry, which scope every row to the viewer, so the id tells
 * nobody anything the read would not. Never awaited, never fatal.
 */
function emitBlueprint(organizationId: string, payload: { requestId: number } | { blueprintId: number }): void {
    void broadcastToOrg(organizationId, 'blueprint_update', payload).catch(() => undefined);
}

// Minimal column lists. A by-id fetcher MUST reuse the SAME const as its list
// query so the two never drift. The ESLint AST rule cannot see inside these
// consts; keep them wildcard-free by hand. reference_url is intentionally
// absent; the field was retired (an unvalidated third-party URL with no
// consumer). The column remains in the table holding old values, but nothing
// reads or writes it, so it cannot surface.
const BLUEPRINT_COLS = 'id, owner_id, qm_catalog_id, item_name, category, notes, offers_crafting, created_at, updated_at';
const BLUEPRINT_OWNER_EMBED = 'owner:users!blueprints_owner_id_fkey(id, name, avatar_url, rsi_handle)';
const BLUEPRINT_SELECT = `${BLUEPRINT_COLS}, ${BLUEPRINT_OWNER_EMBED}`;

/**
 * The Client-facing column set. Deliberately NOT derived from BLUEPRINT_COLS —
 * it must not inherit a column added there later. owner_id is absent by design.
 */
const CRAFTABLE_COLS = 'qm_catalog_id, item_name, category';

const REQUEST_COLS = 'id, requester_id, crafter_id, blueprint_id, qm_catalog_id, item_name, quantity, materials_note, offer_price_uec, status, claimed_at, ready_at, delivered_at, completed_at, cancelled_at, cancel_reason, created_at, updated_at';
const REQUEST_SELECT = `${REQUEST_COLS}, requester:users!blueprint_requests_requester_id_fkey(id, name, avatar_url, rsi_handle), crafter:users!blueprint_requests_crafter_id_fkey(id, name, avatar_url, rsi_handle)`;

// Server-authoritative limits (the UI mirrors them).
const MAX_LIST = 500;
const DEFAULT_LIST = 200;
const MAX_ITEM_NAME_LEN = 160;
const MAX_CATEGORY_LEN = 80;
const MAX_NOTES_LEN = 2000;
const MAX_QUANTITY = 10000;
const MAX_UEC = 1_000_000_000_000;

type CraftableRow = Parameters<typeof toCraftableItem>[0];
type BlueprintRowWithEmbeds = Parameters<typeof toBlueprint>[0];
type RequestRowWithEmbeds = Parameters<typeof toBlueprintRequest>[0];

function clampLimit(limit: unknown): number {
    const n = typeof limit === 'number' ? limit : Number(limit);
    // Lower-clamped to 1: a fractional limit floored to 0 would silently return an
    // empty list rather than the caller's "smallest page".
    return Number.isFinite(n) && n > 0 ? Math.min(Math.max(Math.floor(n), 1), MAX_LIST) : DEFAULT_LIST;
}

/**
 * Neutralise LIKE metacharacters in caller text used as an ilike pattern.
 * `%` and `_` are Postgres wildcards, `\` is the default escape character, and
 * PostgREST additionally rewrites `*` to `%` before it reaches Postgres — so all
 * four have to go or a caller controls the match instead of describing it.
 */
function likeSafe(raw: string): string {
    return raw.replace(/[\\%_*]/g, '');
}

function requiredText(raw: unknown, field: string, max: number): string {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s) throw new Error(`${field} is required.`);
    if (s.length > max) throw new Error(`${field} must be ${max} characters or fewer.`);
    return s;
}

function optionalText(raw: unknown, field: string, max: number): string | null {
    if (raw == null || raw === '') return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (s.length > max) throw new Error(`${field} must be ${max} characters or fewer.`);
    return s;
}

function clampQuantity(raw: unknown): number {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return 1;
    return Math.min(Math.max(Math.floor(n), 1), MAX_QUANTITY);
}

function normalizeUec(raw: unknown): number | null {
    if (raw == null || raw === '') return null;
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) throw new Error('Offered price must be a number.');
    const v = Math.floor(n);
    if (v < 0 || v > MAX_UEC) throw new Error(`Offered price must be between 0 and ${MAX_UEC.toLocaleString()} aUEC.`);
    return v;
}

/** Coerce an optional client-supplied id to a positive integer, or null. */
function positiveIntOrNull(raw: unknown): number | null {
    if (raw == null || raw === '' || raw === false) return null;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
}

// ---------------------------------------------------------------------------
// In-org / reference asserts
// ---------------------------------------------------------------------------

/**
 * A blueprint may pin a catalog row that is either PLATFORM-shared
 * (organization_id IS NULL) or this org's own custom row. Anything else is a
 * cross-tenant reference and is refused. The dispatcher does NOT force
 * qmCatalogId, so this runs before the value is persisted.
 */
async function assertQmCatalogRef(organizationId: string, qmCatalogId: number | null): Promise<{ category: string | null }> {
    if (qmCatalogId == null) return { category: null };
    const { data, error } = await supabase.from('quartermaster_catalog')
        // `category` is selected because it is now the SOURCE of a blueprint's
        // category — the field is no longer client-authored.
        .select('id, organization_id, category')
        .eq('id', qmCatalogId)
        .maybeSingle();
    // A not-yet-migrated / absent catalog table must not hard-fail the module —
    // but it also must not let an unvalidated reference through, so treat it as a
    // miss rather than a pass.
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate catalog item' });
    const owner = (data as { organization_id?: string | null } | null)?.organization_id;
    if (!data || (owner != null && owner !== organizationId)) {
        throw new SecurityDenial('Referenced catalog item is not available to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, qmCatalogId },
        });
    }
    return { category: (data as { category?: string | null }).category ?? null };
}

/**
 * Confirm a blueprint id belongs to THIS org and return the columns the callers
 * need for their own guards. Throws SecurityDenial on a foreign/missing row —
 * never relies on an org-scoped UPDATE silently no-op'ing.
 */
async function loadBlueprintInOrg(organizationId: string, blueprintId: unknown, fnName: string): Promise<{ id: number; owner_id: number }> {
    if (!organizationId) throw new Error(`${fnName}: organizationId is required`);
    const id = positiveIntOrNull(blueprintId);
    if (!id) throw new SecurityDenial('Invalid blueprint id.', {
        auditEvent: 'authz.cross_org.denied', fields: { organizationId, fnName },
    });
    const { data, error } = await supabase.from('blueprints')
        .select('id, owner_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // A transient DB fault also yields data === null. Surfacing that as a
    // cross-org denial would poison the security audit trail with false
    // positives, so only a CLEAN miss is treated as an authorization failure.
    handleSupabaseError({ error, message: 'Failed to load blueprint' });
    if (!data) throw new SecurityDenial('Blueprint not found.', {
        auditEvent: 'authz.cross_org.denied', fields: { organizationId, blueprintId: id, fnName },
    });
    return data as { id: number; owner_id: number };
}

/**
 * A crafting request may only be raised for an item somebody in the org has
 * actually offered to craft — that toggle is the whole consent model.
 *
 * Returns the CANONICAL item name, taken from the matched registry row, and the
 * caller persists that rather than the client's string. Two reasons:
 *   - the client's `itemName` is otherwise unbound from the `qmCatalogId` it
 *     claims to describe, so a caller could pin a genuinely craftable catalog id
 *     and store 160 characters of arbitrary text, which then lands on every
 *     crafter's board and inside the push notifications;
 *   - the name is matched by EXACT case-insensitive comparison in JS, with the
 *     ilike used only to narrow. An unescaped ilike pattern (`%`, `_`, or a `*`
 *     that PostgREST rewrites to `%`) would otherwise match any offered item and
 *     wave the request straight past this gate.
 *
 * The matched row's OWNER is deliberately never surfaced to the caller — a
 * Client raising a request must not learn who it matched.
 */
async function resolveCraftableItemName(organizationId: string, qmCatalogId: number | null, itemName: string, requesterId: number): Promise<string> {
    const deny = () => new Error('Nobody else in this organization is currently offering to craft that item.');
    // A request nobody but the requester could fill is a dead request: it sits
    // `open` forever, because claimBlueprintRequest already refuses a self-claim.
    // Excluding the requester's own registry rows HERE — rather than letting the
    // request through and failing at claim time — is what makes "you cannot raise
    // a crafting request against yourself" true. `.neq('owner_id', …)` is a filter
    // on a blueprints column, so it needs none of the users join the Client read
    // path is forbidden from making (see this file's header).
    const rid = requireIntId(requesterId, 'requesterId');

    if (qmCatalogId != null) {
        const { data, error } = await supabase.from('blueprints')
            .select('item_name')
            .eq('organization_id', organizationId)
            .eq('offers_crafting', true)
            .eq('qm_catalog_id', qmCatalogId)
            .neq('owner_id', rid)
            .limit(1)
            .maybeSingle();
        if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate craftable item' });
        if (!data) throw deny();
        return (data as { item_name: string }).item_name;
    }

    const wanted = itemName.trim().toLowerCase();
    const { data, error } = await supabase.from('blueprints')
        .select('item_name')
        .eq('organization_id', organizationId)
        .eq('offers_crafting', true)
        .neq('owner_id', rid)
        .ilike('item_name', likeSafe(itemName))
        .limit(MAX_LIST);
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate craftable item' });
    const match = ((data || []) as { item_name: string }[])
        .find(r => r.item_name.trim().toLowerCase() === wanted);
    if (!match) throw deny();
    return match.item_name;
}

// ---------------------------------------------------------------------------
// Registry reads
// ---------------------------------------------------------------------------

/**
 * The MEMBER view of the registry: every registered blueprint with its owner.
 * Callers must hold blueprint:view AND not be a Client — api/actions/blueprints.ts
 * routes Clients to listCraftableItems instead.
 */
export async function listBlueprints(organizationId: string, opts: { search?: string; craftableOnly?: boolean; ownerId?: number; limit?: number; strict?: boolean; id?: number } = {}): Promise<Blueprint[]> {
    if (!organizationId) throw new Error('listBlueprints: organizationId is required');
    let query = supabase.from('blueprints')
        .select(BLUEPRINT_SELECT)
        .eq('organization_id', organizationId);
    if (opts.craftableOnly) query = query.eq('offers_crafting', true);
    if (opts.ownerId != null) query = query.eq('owner_id', requireIntId(opts.ownerId, 'ownerId'));
    // The Registry opened on one blueprint (`?view=blueprints-registry&blueprint=<id>`): the same read, one id.
    if (opts.id != null) query = query.eq('id', requireIntId(opts.id, 'blueprintId'));
    if (opts.search) query = query.ilike('item_name', `%${likeSafe(opts.search)}%`);

    const rows = await readRows(
        query.order('item_name', { ascending: true }).limit(clampLimit(opts.limit)) as unknown as FetchResult<BlueprintRowWithEmbeds[]>,
        opts.strict,
        'blueprints.list',
    );
    return rows.map(toBlueprint);
}

/** The column a blueprint search matches: the item name, as the Registry lists and searches it. */
export const BLUEPRINT_SEARCH_COLUMNS: readonly string[] = Object.freeze(['blueprints.item_name']);

/**
 * The Registry's read for the search: the org's blueprints whose item name holds every word, or those ids (the recents'
 * re-check), with the Registry's own select and mapping, in its order, at most `limit`. The Registry has no row gate past
 * blueprint:view and the Client refusal (the search's gate), so the org scope is the whole of it. A failure throws with the
 * PostgREST code alone, never through handleSupabaseError (its message can quote the term).
 */
export async function searchRegistryBlueprints(organizationId: string, by: { words: readonly string[]; ownerId?: number | null } | { ids: readonly number[] }, limit: number): Promise<Blueprint[]> {
    if (!organizationId) throw new Error('searchRegistryBlueprints: organizationId is required');
    let query = supabase.from('blueprints').select(BLUEPRINT_SELECT).eq('organization_id', organizationId);
    if ('ids' in by) {
        if (by.ids.length === 0) return [];
        query = query.in('id', [...by.ids]);
    } else {
        if (by.words.length === 0) return [];
        // Escaped, never stripped: a stripped word would match wider than the row shows, and the belt would then drop rows after the cut.
        for (const w of by.words) query = query.ilike('item_name', `%${escapeLikePattern(w)}%`);
        // That member's blueprints (the owner the Registry names on every row), in SQL before the cut.
        if (by.ownerId != null) query = query.eq('owner_id', requireIntId(by.ownerId, 'ownerId'));
    }
    const { data, error } = await query.order('item_name', { ascending: true }).order('id', { ascending: true }).limit(Math.min(Math.max(Math.trunc(limit) || 1, 1), MAX_LIST));
    if (error || !Array.isArray(data)) {
        const e = new Error('could not read the blueprints searched') as Error & { code?: string };
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && /^[0-9A-Z]{2,8}$/.test(code)) e.code = code;
        throw e;
    }
    return (data as unknown as BlueprintRowWithEmbeds[]).map(toBlueprint);
}

/**
 * The CLIENT view: what the org can craft, with no owner identity whatsoever.
 * Distinct-ing happens in JS because PostgREST has no DISTINCT ON — but note the
 * dedupe operates on rows that never carried an owner in the first place.
 *
 * When a viewer is supplied this runs TWO reads rather than one, and the split is
 * the point:
 *   - the shared read is everyone ELSE's offers. It selects CRAFTABLE_COLS and
 *     filters `.neq('owner_id', viewer)`, so no owner value is ever fetched onto
 *     the Client path (see this file's header — do not unify these).
 *   - the second read is `.eq('owner_id', viewer)`: the viewer's OWN offers, which
 *     are their own rows and carry nobody else's identity.
 * Merging them lets an item the viewer offers RENDER — previously it was filtered
 * out entirely, so a member who registered a blueprint and ticked "offer to craft"
 * saw "Nothing on offer yet" and reasonably concluded the toggle was broken. The
 * consent rule it was protecting is unchanged: `requestable` is false for an item
 * only the viewer offers, so the UI hides the request button instead of leading
 * them into `resolveCraftableItemName`'s refusal.
 *
 * `requestable` discloses nothing new: an item the viewer offers that somebody
 * else ALSO offers already appeared in this list (the neq only ever removed the
 * viewer's own rows), so "another member offers this" was already visible. What
 * stays withheld is the same as before — who they are, and how many.
 */
export async function listCraftableItems(
    organizationId: string,
    opts: { search?: string; limit?: number; category?: string; viewerId?: number; strict?: boolean } = {},
): Promise<CraftableItem[]> {
    if (!organizationId) throw new Error('listCraftableItems: organizationId is required');
    // Shared shape for both reads. Filters only — `.order()` narrows the builder
    // type, so each caller appends its own owner predicate before ordering.
    const base = () => {
        let query = supabase.from('blueprints')
            .select(CRAFTABLE_COLS)
            .eq('organization_id', organizationId)
            .eq('offers_crafting', true);
        if (opts.category) query = query.eq('category', opts.category);
        if (opts.search) query = query.ilike('item_name', `%${likeSafe(opts.search)}%`);
        return query;
    };
    const sorted = (query: ReturnType<typeof base>) =>
        query.order('item_name', { ascending: true }).limit(MAX_LIST) as unknown as FetchResult<CraftableRow[]>;

    const viewerId = opts.viewerId != null ? requireIntId(opts.viewerId, 'viewerId') : null;

    // Issued together: the second read is a split of one logical list, not a
    // follow-up that depends on the first, so it costs latency to serialise them.
    const [otherRows, ownRows] = await Promise.all([
        readRows(
            sorted(viewerId != null ? base().neq('owner_id', viewerId) : base()),
            opts.strict,
            'blueprints.craftable',
        ),
        viewerId != null
            ? readRows(sorted(base().eq('owner_id', viewerId)), opts.strict, 'blueprints.craftable.own')
            : Promise.resolve([] as CraftableRow[]),
    ]);

    // Two owners offering the same item collapse to ONE entry — otherwise the
    // number of duplicate rows would count the owners, which is exactly the
    // fact this projection exists to withhold.
    //
    // The key is the NAME ALONE, deliberately. Mixed pinning is the normal
    // state, because the catalog picker only renders for members who hold
    // qm:view with Quartermaster enabled.
    const byName = new Map<string, { row: CraftableRow; requestable: boolean; offeredByYou: boolean }>();
    // Somebody else's rows go in FIRST so they win the representative slot. The
    // representative supplies the qm_catalog_id the request modal sends back, and
    // resolveCraftableItemName resolves that id with `.neq('owner_id', requester)`:
    // a catalog id taken from the viewer's own row would deny a request for an
    // item that genuinely IS requestable from someone else.
    for (const row of otherRows || []) {
        const key = row.item_name.trim().toLowerCase();
        if (!byName.has(key)) byName.set(key, { row, requestable: true, offeredByYou: false });
    }
    for (const row of ownRows || []) {
        const key = row.item_name.trim().toLowerCase();
        const existing = byName.get(key);
        if (existing) existing.offeredByYou = true;
        else byName.set(key, { row, requestable: false, offeredByYou: true });
    }

    // Re-sorted in JS: two individually ordered reads do not concatenate sorted.
    return [...byName.values()]
        .sort((a, b) => a.row.item_name.localeCompare(b.row.item_name))
        .slice(0, clampLimit(opts.limit))
        .map(e => toCraftableItem(e.row, { requestable: e.requestable, offeredByYou: e.offeredByYou }));
}

// ---------------------------------------------------------------------------
// Registry writes
// ---------------------------------------------------------------------------

export async function registerBlueprint(data: Record<string, unknown>, ownerId: number, organizationId: string): Promise<Blueprint> {
    if (!organizationId) throw new Error('registerBlueprint: organizationId is required');
    const qmCatalogId = positiveIntOrNull(data.qmCatalogId);
    // Category is DERIVED from the pinned catalog row, never taken from the
    // client. Deriving it also gives the craftable list a vocabulary it can group
    // by (the QmCatalogCategory enum) instead of whatever each member happened to
    // type.
    const { category } = await assertQmCatalogRef(organizationId, qmCatalogId);

    const { data: row, error } = await supabase.from('blueprints').insert({
        organization_id: organizationId,
        owner_id: ownerId,
        qm_catalog_id: qmCatalogId,
        item_name: requiredText(data.itemName, 'Item name', MAX_ITEM_NAME_LEN),
        // NULL for a freehand entry (no catalog pin) — those show as Uncategorised.
        category,
        notes: optionalText(data.notes, 'Notes', MAX_NOTES_LEN),
        offers_crafting: data.offersCrafting === true,
    }).select(BLUEPRINT_SELECT).single();

    if (error?.code === '23505') throw new Error('You have already registered that blueprint.');
    handleSupabaseError({ error, message: 'Failed to register blueprint' });
    const created = toBlueprint(row as unknown as BlueprintRowWithEmbeds);
    emitBlueprint(organizationId, { blueprintId: created.id });
    return created;
}

/**
 * Explicit allowlist — never spread a client patch blob into the row.
 * owner_id and organization_id are NOT editable here.
 */
export async function updateBlueprint(blueprintId: number, patch: Record<string, unknown>, organizationId: string, userId: number, canManage: boolean): Promise<Blueprint> {
    const existing = await loadBlueprintInOrg(organizationId, blueprintId, 'updateBlueprint');
    if (existing.owner_id !== userId && !canManage) {
        throw new SecurityDenial('You can only edit blueprints you registered.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, blueprintId: existing.id, userId },
        });
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if ('itemName' in patch) updates.item_name = requiredText(patch.itemName, 'Item name', MAX_ITEM_NAME_LEN);
    if ('notes' in patch) updates.notes = optionalText(patch.notes, 'Notes', MAX_NOTES_LEN);
    // `category` and `referenceUrl` are deliberately NOT in this allowlist.
    // Category follows the catalog pin (see the qmCatalogId branch below), and the
    // reference link has been retired — it was an unvalidated third-party URL with
    // no consumer. Ignoring the keys rather than erroring means an older client
    // that still sends them is harmless. CONSENT DOES NOT TRANSFER.
    // blueprint:manage may moderate someone else's entry (rename, retag, remove)
    // but may not decide on their behalf that they will craft for others.
    if ('offersCrafting' in patch) {
        if (existing.owner_id !== userId) {
            throw new SecurityDenial('Only the member who registered a blueprint can offer it for crafting.', {
                auditEvent: 'authz.ownership.denied',
                fields: { organizationId, blueprintId: existing.id, userId },
            });
        }
        updates.offers_crafting = patch.offersCrafting === true;
    }
    if ('qmCatalogId' in patch) {
        const qmCatalogId = positiveIntOrNull(patch.qmCatalogId);
        const { category } = await assertQmCatalogRef(organizationId, qmCatalogId);
        updates.qm_catalog_id = qmCatalogId;
        // Category travels WITH the pin, including back to null when it is cleared —
        // otherwise unlinking would strand a category with nothing behind it.
        updates.category = category;
    }

    const { data: row, error } = await supabase.from('blueprints')
        .update(updates)
        .eq('id', existing.id)
        .eq('organization_id', organizationId)
        .select(BLUEPRINT_SELECT)
        .single();

    if (error?.code === '23505') {
        throw new Error(existing.owner_id === userId
            ? 'You have already registered that blueprint.'
            : 'That member has already registered a blueprint with that name.');
    }
    handleSupabaseError({ error, message: 'Failed to update blueprint' });
    const updated = toBlueprint(row as unknown as BlueprintRowWithEmbeds);
    emitBlueprint(organizationId, { blueprintId: updated.id });
    return updated;
}

export async function deleteBlueprint(blueprintId: number, organizationId: string, userId: number, canManage: boolean): Promise<{ id: number }> {
    const existing = await loadBlueprintInOrg(organizationId, blueprintId, 'deleteBlueprint');
    if (existing.owner_id !== userId && !canManage) {
        throw new SecurityDenial('You can only remove blueprints you registered.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, blueprintId: existing.id, userId },
        });
    }
    const { error } = await supabase.from('blueprints')
        .delete()
        .eq('id', existing.id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to remove blueprint' });
    // In-flight requests survive: blueprint_id is ON DELETE SET NULL and the
    // request's own item_name/qm_catalog_id were frozen at creation.
    emitBlueprint(organizationId, { blueprintId: existing.id });
    return { id: existing.id };
}

/**
 * Withdraw a departing member's crafting offers. Called from deleteUser.
 *
 * Member removal is a SOFT delete (`deleted_at`), and the registry deliberately
 * keeps the rows — a blueprint is org history. `offers_crafting` is not history
 * though, it is a live consent flag: it is the ONLY thing that publishes an item
 * to the Client-visible craftable list (listCraftableItems) and the ONLY thing
 * that admits a new crafting request (resolveCraftableItemName). Left set, a
 * member who has left the org keeps advertising work nobody can fulfil, and
 * Clients keep raising requests against it.
 *
 * This is deliberately a WRITE-path fix. Filtering the departed owner out of
 * listCraftableItems would mean joining `users` from the Client query — and that
 * owner-bearing join is precisely what the two-read split at the top of this
 * file exists to make impossible.
 *
 * Throws on a real failure; the caller decides whether that is fatal (deleteUser
 * logs and continues — a member removal must not hinge on an optional module).
 * A missing table is NOT a real failure: the Blueprint Manager migration may not
 * be applied on this deployment, in which case there is nothing to withdraw.
 */
export async function withdrawCraftingOffers(userId: number, organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('withdrawCraftingOffers: organizationId is required');
    const { data, error } = await supabase.from('blueprints')
        .update({ offers_crafting: false, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('owner_id', requireIntId(userId, 'userId'))
        .eq('offers_crafting', true)
        .select('id');
    if (error && !isMissingRelationError(error)) {
        handleSupabaseError({ error, message: 'Failed to withdraw crafting offers' });
    }
    return ((data || []) as { id: number }[]).length;
}

// ---------------------------------------------------------------------------
// Request reads
// ---------------------------------------------------------------------------

/**
 * Visibility ladder, narrowest first:
 *   - no craft/manage (Clients, and members without blueprint:craft) → their OWN
 *     requests only. A Client must not browse other people's requests.
 *   - blueprint:craft → own (as requester or crafter) + the open board.
 *   - blueprint:manage → everything in the org.
 */
export async function listBlueprintRequests(
    organizationId: string,
    viewerId: number,
    opts: { canCraft?: boolean; canManage?: boolean; status?: BlueprintRequestStatus; limit?: number; strict?: boolean } = {},
): Promise<BlueprintRequest[]> {
    if (!organizationId) throw new Error('listBlueprintRequests: organizationId is required');
    // vid is interpolated into the .or() filter string below — validate it as an
    // integer first so it can never carry PostgREST filter syntax.
    const vid = requireIntId(viewerId, 'viewerId');

    let query = supabase.from('blueprint_requests')
        .select(REQUEST_SELECT)
        .eq('organization_id', organizationId);

    if (!opts.canManage) {
        query = opts.canCraft
            ? query.or(`requester_id.eq.${vid},crafter_id.eq.${vid},status.eq.open`)
            : query.eq('requester_id', vid);
    }
    if (opts.status) query = query.eq('status', opts.status);

    const ordered = query.order('created_at', { ascending: false }).limit(clampLimit(opts.limit)) as unknown as FetchResult<RequestRowWithEmbeds[]>;
    // `strict` (the Logistics hub): a failed read throws, so the caller says Unavailable rather than drawing an empty
    // board as "none waiting". Blueprints' own screen keeps safeFetch's empty fallback.
    if (opts.strict) {
        const { data, error } = await ordered;
        handleSupabaseError({ error, message: 'Failed to load the craft requests' });
        return (data || []).map(toBlueprintRequest);
    }
    const rows = await safeFetch(ordered, [], 'blueprints.requests');
    return (rows || []).map(toBlueprintRequest);
}

// ---------------------------------------------------------------------------
// Request lifecycle
// ---------------------------------------------------------------------------

/**
 * Load a request scoped to the org. Returns the columns every transition guard
 * needs. Throws SecurityDenial (not a bare Error) on a foreign/missing row.
 */
interface RequestGuardRow {
    id: number;
    requester_id: number;
    crafter_id: number | null;
    status: BlueprintRequestStatus;
    /** A build a Marketplace contract raised names the contract and its stage (036). */
    marketplace_contract_id?: string | null;
    marketplace_stage_id?: number | null;
}

async function loadRequestInOrg(organizationId: string, requestId: unknown, fnName: string): Promise<RequestGuardRow> {
    if (!organizationId) throw new Error(`${fnName}: organizationId is required`);
    const id = positiveIntOrNull(requestId);
    if (!id) throw new SecurityDenial('Invalid request id.', {
        auditEvent: 'authz.cross_org.denied', fields: { organizationId, fnName },
    });
    const { data, error } = await supabase.from('blueprint_requests')
        .select('id, requester_id, crafter_id, status, marketplace_contract_id, marketplace_stage_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // See loadBlueprintInOrg: a query error is a fault, not an attack.
    handleSupabaseError({ error, message: 'Failed to load crafting request' });
    if (!data) throw new SecurityDenial('Crafting request not found.', {
        auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId: id, fnName },
    });
    return data as RequestGuardRow;
}

/**
 * Apply a transition as a compare-and-swap: the UPDATE re-asserts the expected
 * `from` status AND the actor predicate in its WHERE clause, so two concurrent
 * callers cannot both apply it (the loser's update matches zero rows and throws).
 * Org scope is re-asserted on the UPDATE too — defence in depth behind
 * loadRequestInOrg.
 *
 * `actor` is not optional decoration. Status alone is an A-B-A: crafter A reads
 * a `claimed` row, releases it from a second connection, crafter B claims it,
 * and A's in-flight UPDATE still matches `status = 'claimed'` — advancing B's
 * job on A's behalf. Re-asserting `crafter_id`/`requester_id` in the same WHERE
 * makes the swap fail for anyone who is no longer the party they read as.
 */
async function transitionRequest(
    organizationId: string,
    requestId: number,
    from: BlueprintRequestStatus,
    updates: Record<string, unknown>,
    actor?: { column: 'crafter_id' | 'requester_id'; userId: number } | { column: 'crafter_id'; unclaimed: true },
): Promise<BlueprintRequest> {
    let query = supabase.from('blueprint_requests')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .eq('status', from);
    if (actor) {
        query = 'unclaimed' in actor
            ? query.is(actor.column, null)
            : query.eq(actor.column, actor.userId);
    }
    const { data: row, error } = await query
        .select(REQUEST_SELECT)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to update crafting request' });
    if (!row) {
        // Someone else moved it between our read and our write.
        throw new Error('That crafting request has moved on. Refresh and try again.');
    }
    const moved = toBlueprintRequest(row as unknown as RequestRowWithEmbeds);
    emitBlueprint(organizationId, { requestId: moved.id });
    return moved;
}

/**
 * How many requests one member may have in flight at once.
 *
 * blueprint:request is a CLIENT-DEFAULT permission, and each created request now fans a
 * notification to every blueprint:craft holder — one row insert, one org-channel
 * broadcast and one web push each. Without a ceiling the lowest-privileged role in the
 * org holds an amplification lever: at the member's allowance (300 requests a minute,
 * api/requestAllowance.ts) and 50 crafters that is thousands of notifications, pushes and
 * live signals a minute from one account. Capping open requests bounds it at the source
 * rather than trying to rate-limit the fan-out afterwards.
 */
const MAX_OPEN_REQUESTS_PER_REQUESTER = 10;

export async function createBlueprintRequest(data: Record<string, unknown>, requesterId: number, organizationId: string): Promise<BlueprintRequest> {
    if (!organizationId) throw new Error('createBlueprintRequest: organizationId is required');

    const { count: openCount } = await supabase.from('blueprint_requests')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('requester_id', requireIntId(requesterId, 'requesterId'))
        .in('status', ['open', 'claimed', 'ready', 'delivered']);
    if ((openCount ?? 0) >= MAX_OPEN_REQUESTS_PER_REQUESTER) {
        throw new Error(`You already have ${MAX_OPEN_REQUESTS_PER_REQUESTER} crafting requests in progress. Close some before raising another.`);
    }
    const qmCatalogId = positiveIntOrNull(data.qmCatalogId);
    await assertQmCatalogRef(organizationId, qmCatalogId);
    // Server-derived from the matched registry row, never the client's string —
    // and matched against OTHER members' offers only, so a request can never be
    // one only the requester could fill.
    const itemName = await resolveCraftableItemName(
        organizationId, qmCatalogId, requiredText(data.itemName, 'Item name', MAX_ITEM_NAME_LEN), requesterId,
    );

    const { data: row, error } = await supabase.from('blueprint_requests').insert({
        organization_id: organizationId,
        requester_id: requesterId,
        // blueprint_id stays NULL until a crafter claims it — pinning one owner's
        // registry row at creation would tell the requester who matched.
        blueprint_id: null,
        crafter_id: null,
        qm_catalog_id: qmCatalogId,
        item_name: itemName,
        quantity: clampQuantity(data.quantity),
        materials_note: optionalText(data.materialsNote, 'Materials note', MAX_NOTES_LEN),
        offer_price_uec: normalizeUec(data.offerPriceUec),
        status: 'open',
    }).select(REQUEST_SELECT).single();

    handleSupabaseError({ error, message: 'Failed to raise crafting request' });
    const raised = toBlueprintRequest(row as unknown as RequestRowWithEmbeds);
    emitBlueprint(organizationId, { requestId: raised.id });
    return raised;
}

/**
 * open → claimed. Any member with blueprint:craft may claim; owning a matching
 * registered blueprint is NOT required (free-text names make that unreliable),
 * but if the crafter owns one FOR THIS ITEM it is recorded as provenance.
 */
export async function claimBlueprintRequest(requestId: number, crafterId: number, organizationId: string): Promise<BlueprintRequest> {
    const existing = await loadRequestInOrg(organizationId, requestId, 'claimBlueprintRequest');
    if (existing.status !== 'open') throw new Error('Only an open request can be claimed.');
    if (existing.requester_id === crafterId) throw new Error('You cannot claim your own crafting request.');
    if (existing.marketplace_contract_id) await assertContractCrafter(organizationId, existing.marketplace_contract_id, crafterId);

    return transitionRequest(organizationId, existing.id, 'open', {
        status: 'claimed',
        crafter_id: crafterId,
        claimed_at: new Date().toISOString(),
        blueprint_id: await findCrafterBlueprintForRequest(organizationId, crafterId, existing.id),
    }, { column: 'crafter_id', unclaimed: true });
}

/**
 * The claiming crafter's own registry entry FOR THE REQUESTED ITEM, or null.
 * Matching on owner alone would pin whichever of their blueprints Postgres
 * happened to return first — a provenance column pointing at the wrong row, and
 * one that ships to the requester.
 */
async function findCrafterBlueprintForRequest(organizationId: string, crafterId: number, requestId: number): Promise<number | null> {
    const { data: req } = await supabase.from('blueprint_requests')
        .select('item_name, qm_catalog_id')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    const target = req as { item_name: string; qm_catalog_id: number | null } | null;
    if (!target) return null;

    let query = supabase.from('blueprints')
        .select('id, item_name')
        .eq('organization_id', organizationId)
        .eq('owner_id', crafterId)
        .eq('offers_crafting', true);
    query = target.qm_catalog_id != null
        ? query.eq('qm_catalog_id', target.qm_catalog_id)
        : query.ilike('item_name', likeSafe(target.item_name));

    const { data } = await query.order('id', { ascending: true }).limit(MAX_LIST);
    const rows = (data || []) as { id: number; item_name: string }[];
    if (target.qm_catalog_id != null) return rows[0]?.id ?? null;
    const wanted = target.item_name.trim().toLowerCase();
    return rows.find(r => r.item_name.trim().toLowerCase() === wanted)?.id ?? null;
}

/** The reason a released (or cancelled) craft's kit request reads on the member's record. Fixed words, never member text. */
const CRAFT_RELEASED_REASON = 'The craft was released.';
const CRAFT_CANCELLED_REASON = 'The craft was cancelled.';

/**
 * A released craft's asks not yet handed over close, each through the path that closes it anywhere else, its owed row
 * resolved. Called after the status moved: blueprint_ask_materials asks `claimed` under the craft's lock, so no ask lands
 * behind this read. What was handed over stays: it is in the first crafter's hands and counts against the bill. The release
 * has committed, so a failure is logged and the next ask goes on: the store's desk can still deny whatever is left.
 */
async function closeCraftAsks(organizationId: string, craftId: number, userId: number, words: string = CRAFT_RELEASED_REASON): Promise<void> {
    const fields = { organizationId, requestId: craftId };
    let open: Awaited<ReturnType<typeof readCraftOpenAsks>>;
    try {
        open = await readCraftOpenAsks(organizationId, craftId);
    } catch (err) {
        log.error('release: the craft\'s open asks could not be read; the stores still hold them', { ...fields, err });
        return;
    }
    for (const w of open.withdrawals) {
        try {
            if (await cancelWithdrawalRequest(organizationId, w.id, w.requestedBy)) await resolveWithdrawalOwed(organizationId, w.id, { by: 'user', userId });
        } catch (err) {
            log.error('release: a withdrawal stayed open', { ...fields, err });
        }
    }
    for (const id of open.kitRequests) {
        try {
            const moved = await declineIssuance(organizationId, userId, id, words);
            if (moved.applied) {
                await resolveNotifications({ organizationId, source: 'qm', sourceId: String(id), resolvedBy: { by: 'user', userId }, scope: 'group' });
            }
        } catch (err) {
            log.error('release: a kit request stayed open', { ...fields, err });
        }
    }
}

/**
 * claimed → open. The claiming crafter (or blueprint:manage) hands it back, and the craft's asks not yet handed over close.
 *
 * Returns the released crafter alongside the row: the row itself has already had
 * crafter_id nulled, so a caller that wants to tell the ex-crafter their claim
 * was taken off them (the blueprint:manage path) has no other way to reach them.
 */
export async function releaseBlueprintRequest(requestId: number, userId: number, organizationId: string, canManage: boolean): Promise<BlueprintRequest & { releasedCrafterId: number | null; releasedContractId: string | null }> {
    const existing = await loadRequestInOrg(organizationId, requestId, 'releaseBlueprintRequest');
    if (existing.status !== 'claimed') throw new Error('Only a claimed request can be released.');
    if (existing.crafter_id !== userId && !canManage) {
        throw new SecurityDenial('Only the crafter who claimed this request can release it.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId: existing.id, userId },
        });
    }
    // The CAS pins the crafter we read, so a manage-holder releasing someone
    // else's claim still cannot race a re-claim by a third party.
    const released = await transitionRequest(organizationId, existing.id, 'claimed', {
        status: 'open',
        crafter_id: null,
        claimed_at: null,
        blueprint_id: null,
    }, existing.crafter_id != null ? { column: 'crafter_id', userId: existing.crafter_id } : undefined);
    await closeCraftAsks(organizationId, existing.id, userId);
    // A contract's build is owed again through oweContractBuilds (its buyer left out), so the action is told whose it is.
    return { ...released, releasedCrafterId: existing.crafter_id, releasedContractId: existing.marketplace_contract_id ?? null };
}

/** The requester's notice when the crafter who claimed their request has left (fixed words: no item, no name). */
export const CRAFT_CLAIM_RETURNED_WORDS = Object.freeze({
    title: 'Crafting request back on the board',
    body: 'The crafter who claimed it has left. It is open again.',
});
/** How many of a gone member's claims one pass reads; the in-flight cap per member is far below it. */
const GONE_CLAIMS_MAX = 100;

/**
 * A member gone (lib/db/logisticsGone.ts, every site a member leaves by), their CLAIMED requests go back to the open board.
 * Each through releaseBlueprintRequest (the CAS on their crafter id, the craft's asks not yet handed over closed), then owed
 * again as a release owes it: a contract's build through oweContractBuilds, a member's request to the crafters
 * (notifyCraftOwed), the gone member left out either way; the requester told in fixed words. A `ready` craft stays theirs: the
 * item is in their hands, and the requester or blueprint:manage cancels it. Returns the ids released; a release that failed
 * throws after the rest went on (the site logs it); the notices are best-effort.
 */
export async function releaseClaimsOf(organizationId: string, memberId: number): Promise<number[]> {
    if (!organizationId) throw new Error('releaseClaimsOf: organizationId is required');
    requireIntId(memberId, 'memberId');
    const crafter = memberId;
    const { data, error } = await supabase.from('blueprint_requests')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('crafter_id', crafter)
        .eq('status', 'claimed')
        .order('id', { ascending: true })
        .limit(GONE_CLAIMS_MAX);
    if (error) {
        if (isMissingRelationError(error)) return [];
        handleSupabaseError({ error, message: 'Failed to read the claims to release' });
    }
    const released: number[] = [];
    const failures: unknown[] = [];
    for (const { id } of (data ?? []) as Array<{ id: number }>) {
        let request: BlueprintRequest;
        let contractId: string | null;
        try {
            const out = await releaseBlueprintRequest(id, crafter, organizationId, false);
            request = out;
            contractId = out.releasedContractId;
            released.push(id);
        } catch (err) {
            failures.push(err);
            continue;
        }
        try {
            if (contractId) await oweContractBuilds(organizationId, contractId, { onlyIds: [id], alsoExclude: [crafter] });
            else await notifyCraftOwed(organizationId, id, (await getCraftNotifyIds(organizationId, request.requesterId)).filter((u) => u !== crafter));
            await notify({
                organizationId, to: { users: [request.requesterId] }, kind: 'fyi', category: 'about_me',
                source: 'blueprint', sourceId: String(id), type: 'request',
                title: CRAFT_CLAIM_RETURNED_WORDS.title, body: CRAFT_CLAIM_RETURNED_WORDS.body,
                link: craftRequestLink(id), excludeUserIds: [crafter],
            });
        } catch (err) {
            log.error('a released claim was not owed again; it is open on the board', { organizationId, requestId: id, err });
        }
    }
    if (failures.length > 0) throw new Error(`releaseClaimsOf: ${failures.length} claim(s) not released`, { cause: failures[0] });
    return released;
}

/** claimed → ready. Crafter only — blueprint:manage does NOT stand in for them. */
export async function markBlueprintRequestReady(requestId: number, userId: number, organizationId: string): Promise<BlueprintRequest> {
    const existing = await loadRequestInOrg(organizationId, requestId, 'markBlueprintRequestReady');
    if (existing.status !== 'claimed') throw new Error('Only a claimed request can be marked ready.');
    assertIsCrafter(existing, userId, organizationId, 'markBlueprintRequestReady');
    return transitionRequest(organizationId, existing.id, 'claimed', {
        status: 'ready',
        ready_at: new Date().toISOString(),
    }, { column: 'crafter_id', userId });
}

/**
 * ready → delivered. A build a Marketplace contract raised delivers its stage with it; 036's delivery, which writes no
 * stock movement for a build and needs this build delivered, then the stage's money and notices (./marketplace.ts
 * deliverBuildStage). The build's handover stands whatever the stage answers; `stage` says what it did.
 */
export async function markBlueprintRequestDelivered(requestId: number, userId: number, organizationId: string): Promise<BlueprintRequest & { stage?: BuildStageOutcome }> {
    const existing = await loadRequestInOrg(organizationId, requestId, 'markBlueprintRequestDelivered');
    if (existing.status !== 'ready') throw new Error('Only a request marked ready can be marked delivered.');
    assertIsCrafter(existing, userId, organizationId, 'markBlueprintRequestDelivered');
    // A contract build held by one who may not build it (claimed before the rule, or its crafter since moved to the Client
    // role) is not handed over: the handover is the seller's delivery of the stage.
    if (existing.marketplace_contract_id) await assertContractCrafter(organizationId, existing.marketplace_contract_id, userId);
    const delivered = await transitionRequest(organizationId, existing.id, 'ready', {
        status: 'delivered',
        delivered_at: new Date().toISOString(),
    }, { column: 'crafter_id', userId });
    if (!existing.marketplace_contract_id || existing.marketplace_stage_id == null) return delivered;
    // Imported here: ./marketplace.ts raises the builds through this file (marketplace/sources.ts), so a static import
    // would make the two a cycle.
    const { deliverBuildStage } = await import('./marketplace.js');
    const stage = await deliverBuildStage(organizationId, existing.marketplace_contract_id, existing.marketplace_stage_id, userId);
    return { ...delivered, stage };
}

// ---------------------------------------------------------------------------
// The builds a Marketplace contract raises
// ---------------------------------------------------------------------------
// Accepting an offer on a workshop listing raises one build per stage in the listing's org, its requester the accepting
// member, the contract and the stage named (036 marketplace_contract_id / marketplace_stage_id; the party guard keeps
// both a side's). No crate is held: nothing is reserved on a shelf. At most the listing's capacity of its builds are open
// at once. There is no row lock to count under through PostgREST, so the count is taken after the write: the builds are
// written, then every open build of the listing's live contracts is counted, and over the capacity this accept's own builds
// are taken back and it is refused. The later of two racing accepts always counts both, so the capacity is never passed;
// two racing for the last places may both be refused (try again), never both taken on.
// Two accepts of ONE contract (a double click) share its builds: the second reads the first's and raises none. So an accept
// that does not go through takes back only what no accept relies on (takeBackContractBuilds), and every accept that goes
// through, and every take-back that finds the contract taken on, gives a stage left without a build its build again.

/** A build still to be made: not yet handed over, not cancelled. */
const OPEN_BUILD_STATUSES: readonly BlueprintRequestStatus[] = ['open', 'claimed', 'ready'];
/** A contract whose builds hold a place: an offer being accepted, accepted, in progress. */
const BUILD_HOLDING_CONTRACTS = ['proposed', 'accepted', 'in_progress'];
/** A contract some accept took on: its builds are the order's, never taken back. */
const CONTRACT_TAKEN_ON = new Set(['accepted', 'in_progress']);

/** Why a member may not build a contract's order (each a SecurityDenial). */
const CONTRACT_CRAFTER_WORDS = {
    BUYER: 'You are buying this order, so you cannot build it.',
    CLIENT: 'Clients cannot build an order the organization sells.',
    NOT_OURS: 'That build is not one this organization sells.',
} as const;

/**
 * Who may build a contract's order (claim its build, hand it over). The handover is the seller org's delivery of the stage
 * (./marketplace.ts deliverBuildStage), so never the member who is the contract's buyer (never the member who is the other
 * side), and never a Client: by the system Client ROLE ID, failing closed when it cannot be placed or the crafter is not a
 * member of the org. The contract is read as the org seller's, in the build's org. Pass `buyerId` when the contract is read.
 */
export async function assertContractCrafter(organizationId: string, contractId: string, crafterId: number, known?: { buyerId: number | null }): Promise<void> {
    if (!organizationId) throw new Error('assertContractCrafter: organizationId is required');
    let buyerId = known?.buyerId ?? null;
    if (!known) {
        const { data, error } = await supabase.from('marketplace_contracts')
            .select('buyer_id')
            .eq('id', contractId)
            .eq('seller_org_id', organizationId)
            .eq('seller_is_org', true)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to load the build\'s contract' });
        if (!data) throw new SecurityDenial(CONTRACT_CRAFTER_WORDS.NOT_OURS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, contractId, userId: crafterId } });
        buyerId = (data as { buyer_id: number | null }).buyer_id;
    }
    if (buyerId != null && buyerId === crafterId) {
        throw new SecurityDenial(CONTRACT_CRAFTER_WORDS.BUYER, { auditEvent: 'authz.ownership.denied', fields: { organizationId, contractId, userId: crafterId } });
    }
    const { data: member, error: mErr } = await supabase.from('users')
        .select('role_id')
        .eq('id', crafterId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .maybeSingle();
    handleSupabaseError({ error: mErr, message: 'Failed to load the crafter' });
    const roleId = (member as { role_id: number | null } | null)?.role_id ?? null;
    if (!member || await isClientCallerFailClosed(organizationId, { roleId })) {
        throw new SecurityDenial(CONTRACT_CRAFTER_WORDS.CLIENT, { auditEvent: 'authz.role.denied', fields: { organizationId, contractId, userId: crafterId } });
    }
}

/** The org's open contract builds are bounded by its listings' capacities (at most 20 each); a read that fills this cannot count. */
const OPEN_CONTRACT_BUILDS_MAX = 1000;
/** Contracts per `.in()` read, keeping the request line short. */
const CONTRACT_ID_CHUNK = 100;

export interface ContractBuildInput {
    contractId: string;
    listingId: string;
    capacity: number;
    requesterId: number;
    item: { qmCatalogId: number | null; itemName: string };
    stages: ReadonlyArray<{ id: number; quantity: number }>;
}

/** How many builds of this listing are open now (its live contracts' builds not yet handed over). A read that fails throws. */
async function openBuildsOfListing(organizationId: string, listingId: string): Promise<number> {
    const { data, error } = await supabase.from('blueprint_requests')
        .select('id, marketplace_contract_id')
        .eq('organization_id', organizationId)
        .in('status', [...OPEN_BUILD_STATUSES])
        .not('marketplace_contract_id', 'is', null)
        .order('id', { ascending: true })
        .limit(OPEN_CONTRACT_BUILDS_MAX);
    handleSupabaseError({ error, message: 'Failed to count the builds' });
    const builds = (data ?? []) as Array<{ id: number; marketplace_contract_id: string | null }>;
    if (builds.length >= OPEN_CONTRACT_BUILDS_MAX) throw new Error('The open builds could not all be counted. Try again later.');
    const ids = [...new Set(builds.map((b) => b.marketplace_contract_id).filter((c): c is string => typeof c === 'string'))];
    const ofListing = new Set<string>();
    for (let i = 0; i < ids.length; i += CONTRACT_ID_CHUNK) {
        const chunk = ids.slice(i, i + CONTRACT_ID_CHUNK);
        const { data: rows, error: cErr } = await supabase.from('marketplace_contracts')
            .select('id')
            .in('id', chunk)
            .eq('listing_id', listingId)
            .eq('listing_org_id', organizationId)
            .in('status', BUILD_HOLDING_CONTRACTS)
            .limit(chunk.length);
        handleSupabaseError({ error: cErr, message: 'Failed to count the builds' });
        for (const r of (rows ?? []) as Array<{ id: string }>) ofListing.add(r.id);
    }
    return builds.filter((b) => b.marketplace_contract_id != null && ofListing.has(b.marketplace_contract_id)).length;
}

/** The contract's builds still standing (any status but cancelled), in its org. A read that fails throws. */
async function standingContractBuilds(organizationId: string, contractId: string): Promise<Array<{ id: number; marketplace_stage_id: number | null }>> {
    const { data, error } = await supabase.from('blueprint_requests')
        .select('id, marketplace_stage_id')
        .eq('organization_id', organizationId)
        .eq('marketplace_contract_id', contractId)
        .neq('status', 'cancelled')
        .order('id', { ascending: true })
        .limit(50);
    handleSupabaseError({ error, message: 'Failed to read the contract\'s builds' });
    return (data ?? []) as Array<{ id: number; marketplace_stage_id: number | null }>;
}

/** Whether some accept took the contract on (accepted or in progress), read in the listing's org. A read that fails throws. */
async function contractTakenOn(organizationId: string, contractId: string): Promise<boolean> {
    const { data, error } = await supabase.from('marketplace_contracts')
        .select('status')
        .eq('id', contractId)
        .eq('listing_org_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the contract' });
    return CONTRACT_TAKEN_ON.has(String((data as { status?: string } | null)?.status ?? ''));
}

/** Write one build for each of the contract's stages that has none standing; answers the ids written. */
async function raiseMissingBuilds(organizationId: string, input: ContractBuildInput): Promise<number[]> {
    const requesterId = Number(requireIntId(input.requesterId, 'requesterId'));
    const built = new Set((await standingContractBuilds(organizationId, input.contractId)).map((r) => r.marketplace_stage_id));
    const rows = input.stages.filter((s) => !built.has(s.id)).map((s) => ({
        organization_id: organizationId,
        requester_id: requesterId,
        crafter_id: null,
        // The crafter's own blueprint is pinned when they claim it (claimBlueprintRequest), as for any request.
        blueprint_id: null,
        qm_catalog_id: input.item.qmCatalogId,
        item_name: input.item.itemName,
        quantity: clampQuantity(s.quantity),
        materials_note: null,
        // The listing's price is the contract's; a build raised for the org carries no member's offer to a crafter.
        offer_price_uec: null,
        status: 'open',
        marketplace_contract_id: input.contractId,
        marketplace_stage_id: s.id,
    }));
    if (rows.length === 0) return [];
    const { data: written, error } = await supabase.from('blueprint_requests').insert(rows).select('id');
    handleSupabaseError({ error, message: 'Failed to raise the builds' });
    return ((written ?? []) as Array<{ id: number }>).map((r) => r.id);
}

/**
 * Raise a contract's builds, one per stage (a stage that already has one, from an accept that died part way or another
 * accept of the same contract, keeps it), then count the listing's open builds. Within the capacity: `{ ok: true, raised }`,
 * the ids this call wrote (for the accept to take back if it does not go through). Over it: this call's builds are taken
 * back and `{ ok: false }`. Writes nothing in another org: every row is the caller's org's.
 */
export async function raiseContractBuilds(organizationId: string, input: ContractBuildInput): Promise<{ ok: true; raised: number[] } | { ok: false }> {
    if (!organizationId) throw new Error('raiseContractBuilds: organizationId is required');
    const raised = await raiseMissingBuilds(organizationId, input);
    let open: number;
    try {
        open = await openBuildsOfListing(organizationId, input.listingId);
    } catch (err) {
        await takeBackContractBuilds(organizationId, input, raised);
        throw err;
    }
    if (open > input.capacity) {
        await takeBackContractBuilds(organizationId, input, raised);
        return { ok: false };
    }
    for (const id of raised) emitBlueprint(organizationId, { requestId: id });
    return { ok: true, raised };
}

/**
 * An accept that went through (or a take-back that found the contract taken on): every stage left without a standing build
 * is given one, as accept raises them (no capacity count: the order is taken on). Another accept of the same contract may
 * have taken back the builds this one relied on before its CAS. Logged, never thrown.
 */
export async function ensureContractBuilds(organizationId: string, input: ContractBuildInput): Promise<void> {
    if (!organizationId) return;
    try {
        for (const id of await raiseMissingBuilds(organizationId, input)) emitBlueprint(organizationId, { requestId: id });
    } catch (err) {
        log.error('a taken-on contract has a stage with no build; the seller can cancel it', { organizationId, count: input.stages.length, err });
    }
    // The order is taken on: its builds waiting on the board are owed to the crafters (each once).
    await oweContractBuilds(organizationId, input.contractId);
}

// ── A contract build's owed row ─────────────────────────────────────────

/** A build's own address on the craft requests (lib/addressable.ts STORE_ITEM_VIEWS: `request=`). */
export const craftRequestLink = (requestId: number): string => `?view=blueprints&request=${requestId}`;

/** The board's owed row, its words fixed: no requester, item, price or contract (the notify contract). */
export const CRAFT_OWED_WORDS = { title: 'New crafting request', body: 'A new crafting request is open on the board.' } as const;

/**
 * ONE `notify()` owing a request on the board to `to`, every row on the subject blueprint:<request id>, so a claim or a cancel
 * clears them all at once. The one writer of the board's owed row: a member's request (api/actions/blueprints.ts oweCrafters)
 * and a contract's build (oweContractBuilds).
 */
export async function notifyCraftOwed(organizationId: string, requestId: number, to: readonly number[]): Promise<void> {
    if (!organizationId) throw new Error('notifyCraftOwed: organizationId is required');
    if (to.length === 0) return;
    await notify({
        organizationId,
        to: { users: [...to] },
        kind: 'action',
        category: 'work',
        source: 'blueprint',
        sourceId: String(requestId),
        type: 'request',
        title: CRAFT_OWED_WORDS.title,
        body: CRAFT_OWED_WORDS.body,
        // The build itself on the craft requests, never the bare board.
        link: craftRequestLink(requestId),
        metadata: { blueprintRequestId: requestId },
    });
}

/**
 * A contract's builds waiting on the board (open, unclaimed) owed to the members who can take them: `blueprint:craft` holders
 * (the system Client role out by id, and off an active ban), never the build's requester (they cannot claim it), never the
 * contract's member buyer (assertContractCrafter refuses them), never `alsoExclude` (whoever released it), and never a
 * crafter already owed that build (an open row of it). Only while the contract is taken on (accepted or in progress), read as
 * the org seller's in this org: an offer, an ended contract or another org's owes nothing. The first owing rides the accept
 * (ensureContractBuilds), which the Marketplace switch already refuses while off; a release while it is off owes the build
 * again, as the live work it is. Resolved by the claim and the cancel (the board's pair, scope group), the take-back
 * (withdrawContractBuilds) and the contract ending (resolveContractBuildsOwed). Best-effort: logged, never thrown.
 */
export async function oweContractBuilds(organizationId: string, contractId: string, opts: { onlyIds?: readonly number[]; alsoExclude?: readonly number[] } = {}): Promise<number> {
    if (!organizationId) return 0;
    try {
        const { data: c, error } = await supabase.from('marketplace_contracts')
            .select('status, buyer_id, buyer_is_org')
            .eq('id', contractId)
            .eq('seller_org_id', organizationId)
            .eq('seller_is_org', true)
            .maybeSingle();
        if (error) throw error;
        const contract = c as { status: string; buyer_id: number | null; buyer_is_org: boolean } | null;
        if (!contract || !CONTRACT_TAKEN_ON.has(contract.status)) return 0;
        let q = supabase.from('blueprint_requests')
            .select('id, requester_id')
            .eq('organization_id', organizationId)
            .eq('marketplace_contract_id', contractId)
            .eq('status', 'open')
            .is('crafter_id', null);
        if (opts.onlyIds) q = q.in('id', [...opts.onlyIds]);
        const { data: b, error: bErr } = await q.order('id', { ascending: true }).limit(50);
        if (bErr) throw bErr;
        const builds = (b ?? []) as Array<{ id: number; requester_id: number }>;
        if (builds.length === 0) return 0;
        const { data: owed, error: oErr } = await supabase.from('notifications')
            .select('source_id, user_id')
            .eq('organization_id', organizationId)
            .eq('source', 'blueprint')
            .in('source_id', builds.map((r) => String(r.id)))
            .eq('kind', 'action')
            .is('resolved_at', null)
            .limit(1000);
        if (oErr) throw oErr;
        const owedTo = new Map<string, Set<number>>();
        for (const r of (owed ?? []) as Array<{ source_id: string; user_id: number }>) {
            const set = owedTo.get(r.source_id) ?? new Set<number>();
            set.add(r.user_id);
            owedTo.set(r.source_id, set);
        }
        // The board's audience (the Client role out by id), and off an active ban: a banned member takes no build.
        const { ids: crafters } = await usersHoldingPermission(organizationId, 'blueprint:craft', { cap: MAX_NOTIFY_FANOUT, excludeBanned: true });
        const never = new Set<number>(opts.alsoExclude ?? []);
        if (!contract.buyer_is_org && contract.buyer_id != null) never.add(contract.buyer_id);
        let owedBuilds = 0;
        for (const build of builds) {
            const already = owedTo.get(String(build.id)) ?? new Set<number>();
            const to = crafters.filter((id) => id !== build.requester_id && !never.has(id) && !already.has(id));
            if (to.length === 0) continue;
            await notifyCraftOwed(organizationId, build.id, to);
            owedBuilds += 1;
        }
        return owedBuilds;
    } catch (err) {
        log.error('a contract build was not owed to the crafters; it waits on the board', { organizationId, err });
        return 0;
    }
}

/** Every crafter's owed row of these builds closed (scope group), as the system's `reason`. Logged, never thrown. */
async function resolveBuildsOwed(organizationId: string, ids: readonly number[], reason: 'taken_back' | 'contract_ended'): Promise<void> {
    for (const id of ids) {
        await resolveNotifications({ organizationId, source: 'blueprint', sourceId: String(id), resolvedBy: { by: 'system', reason }, scope: 'group' })
            .catch((err) => log.warn('a contract build\'s owed row was not resolved', { organizationId, requestId: id, err }));
    }
}

/**
 * The contract ended (completed or cancelled): its builds stop being owed on the board, whatever state each is in (a claimed
 * one's rows closed at the claim). Read in the build's org, the org seller's (`sellerOrgId`). Logged, never thrown.
 */
export async function resolveContractBuildsOwed(sellerOrgId: string | null | undefined, contractId: string): Promise<void> {
    if (!sellerOrgId) return;
    try {
        const { data, error } = await supabase.from('blueprint_requests')
            .select('id')
            .eq('organization_id', sellerOrgId)
            .eq('marketplace_contract_id', contractId)
            .order('id', { ascending: true })
            .limit(50);
        if (error) throw error;
        await resolveBuildsOwed(sellerOrgId, ((data ?? []) as Array<{ id: number }>).map((r) => r.id), 'contract_ended');
    } catch (err) {
        log.error('an ended contract\'s builds were not resolved on the board', { organizationId: sellerOrgId, err });
    }
}

/**
 * Take back the builds an accept raised and did not keep (over capacity, a lost reservation, a lost CAS). Another accept of
 * the same contract (a double click) may have gone through on them: the second reads the first's builds and raises none.
 * So while the contract is taken on, only those of these builds whose stage has another standing build go, never the one a
 * stage relies on; otherwise all of them. A take-back can land after the winning accept looked, so when the contract is
 * taken on once it is done, a stage left without a build is given one. A read that fails keeps every build. Logged, never
 * thrown.
 */
export async function takeBackContractBuilds(organizationId: string, input: ContractBuildInput, ids: readonly number[]): Promise<void> {
    if (!organizationId || ids.length === 0) return;
    try {
        let gone: number[] = [...ids];
        if (await contractTakenOn(organizationId, input.contractId)) {
            const mine = new Set(ids);
            const standing = await standingContractBuilds(organizationId, input.contractId);
            gone = standing
                .filter((b) => mine.has(b.id) && standing.some((o) => !mine.has(o.id) && o.marketplace_stage_id === b.marketplace_stage_id))
                .map((b) => b.id);
        }
        if (gone.length === 0) return;
        await withdrawContractBuilds(organizationId, gone);
        if (await contractTakenOn(organizationId, input.contractId)) await ensureContractBuilds(organizationId, input);
    } catch (err) {
        log.error('contract builds not taken back; they stay on the board', { organizationId, count: ids.length, err });
    }
}

/**
 * Withdraw builds no accept relies on (takeBackContractBuilds decides which): deleted while still open and unclaimed; one a
 * crafter claimed in the moment between is cancelled in fixed words instead. Logged, never thrown.
 */
async function withdrawContractBuilds(organizationId: string, ids: readonly number[]): Promise<void> {
    if (!organizationId || ids.length === 0) return;
    try {
        const { data: gone, error } = await supabase.from('blueprint_requests').delete()
            .eq('organization_id', organizationId)
            .in('id', [...ids])
            .eq('status', 'open')
            .is('crafter_id', null)
            .select('id');
        if (error) throw error;
        const deleted = new Set(((gone ?? []) as Array<{ id: number }>).map((r) => r.id));
        // A build taken back is owed to nobody: its rows close for every crafter (one owed before a take-back landed).
        await resolveBuildsOwed(organizationId, [...deleted], 'taken_back');
        const left = ids.filter((id) => !deleted.has(id));
        if (left.length === 0) return;
        const { error: cErr } = await supabase.from('blueprint_requests')
            .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancel_reason: 'The trade was not taken on.', updated_at: new Date().toISOString() })
            .eq('organization_id', organizationId)
            .in('id', left)
            .in('status', [...OPEN_BUILD_STATUSES]);
        if (cErr) throw cErr;
        await resolveBuildsOwed(organizationId, left, 'taken_back');
        for (const id of left) emitBlueprint(organizationId, { requestId: id });
    } catch (err) {
        log.error('contract builds not taken back; they stay on the board', { organizationId, count: ids.length, err });
    }
}

/**
 * delivered → completed. REQUESTER ONLY, deliberately with no blueprint:manage
 * bypass: "the customer confirms receipt" is the point of the two-sided close,
 * and an admin force-completing on their behalf would forge that confirmation.
 * A stuck request is resolved by cancelling it, which is audited as a cancel.
 */
export async function confirmBlueprintRequestReceived(requestId: number, userId: number, organizationId: string): Promise<BlueprintRequest> {
    const existing = await loadRequestInOrg(organizationId, requestId, 'confirmBlueprintRequestReceived');
    // Ownership BEFORE status, deliberately. The other order turns this action
    // into an oracle: a non-participant could distinguish "wrong state" from
    // "not yours" and walk the id space to map every request's status, which is
    // precisely what pinning a Client to their own rows in listBlueprintRequests
    // is meant to prevent.
    if (existing.requester_id !== userId) {
        throw new SecurityDenial('Only the member who raised this request can confirm they received it.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId: existing.id, userId },
        });
    }
    if (existing.status !== 'delivered') throw new Error('Only a delivered request can be confirmed as received.');
    return transitionRequest(organizationId, existing.id, 'delivered', {
        status: 'completed',
        completed_at: new Date().toISOString(),
    }, { column: 'requester_id', userId });
}

/**
 * any pre-completed → cancelled. Requester or blueprint:manage. A crafter who
 * cannot finish releases the request instead of cancelling someone else's ask.
 */
export async function cancelBlueprintRequest(requestId: number, userId: number, organizationId: string, canManage: boolean, reason?: unknown): Promise<BlueprintRequest> {
    const existing = await loadRequestInOrg(organizationId, requestId, 'cancelBlueprintRequest');
    // Ownership before status — see confirmBlueprintRequestReceived.
    if (existing.requester_id !== userId && !canManage) {
        throw new SecurityDenial('Only the requester can cancel this crafting request.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId: existing.id, userId },
        });
    }
    if (existing.status === 'completed' || existing.status === 'cancelled') {
        throw new Error('That crafting request is already closed.');
    }
    const cancelled = await transitionRequest(organizationId, existing.id, existing.status, {
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
        cancel_reason: optionalText(reason, 'Cancellation reason', MAX_NOTES_LEN),
    }, canManage ? undefined : { column: 'requester_id', userId });
    // As a release does: what the stores have not handed over closes, its owed rows resolved, so no ask waits on a craft that is gone.
    await closeCraftAsks(organizationId, existing.id, userId, CRAFT_CANCELLED_REASON);
    return cancelled;
}

function assertIsCrafter(
    row: { id: number; crafter_id: number | null },
    userId: number,
    organizationId: string,
    fnName: string,
): void {
    if (row.crafter_id !== userId) {
        throw new SecurityDenial('Only the crafter who claimed this request can update it.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, requestId: row.id, userId, fnName },
        });
    }
}

/** Hard ceiling on one request's notification fan-out — see MAX_OPEN_REQUESTS_PER_REQUESTER. */
const MAX_NOTIFY_FANOUT = 50;

/**
 * In-org user ids who can actually take a crafting request — holders of
 * `blueprint:craft` — minus the requester, who cannot claim their own.
 *
 * lib/db/permissionHolders.ts usersHoldingPermission with the gate's defaults (org
 * roles first, live members, the system Client role out — canCraft keeps Clients
 * off the board too), the first MAX_NOTIFY_FANOUT by id, and the requester dropped
 * after that cap as before. Best-effort: a failed read notifies nobody and says
 * so.
 */
export async function getCraftNotifyIds(organizationId: string, excludeUserId?: number): Promise<number[]> {
    if (!organizationId) throw new Error('getCraftNotifyIds: organizationId is required');
    try {
        const { ids } = await usersHoldingPermission(organizationId, 'blueprint:craft', {
            cap: MAX_NOTIFY_FANOUT,
            excludeUserIds: typeof excludeUserId === 'number' ? [excludeUserId] : [],
        });
        return ids;
    } catch (err) {
        log.warn('getCraftNotifyIds: holder lookup failed', { organizationId, err });
        return [];
    }
}


/** The line ids an ask names: a list of 1 to 30 ids, each once. */
function lineIdsOf(organizationId: string, raw: unknown, requestId: number): number[] {
    const ok = Array.isArray(raw) && raw.length > 0 && raw.length <= BILL_LINES_MAX
        && raw.every((v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0);
    if (!ok) throw materialsRefusal(organizationId, 'LINES_REFUSED', 'Choose the materials to ask for.', 400, { requestId });
    return [...new Set(raw as number[])];
}

/** A store's own gates, as its own ask has them: the request permission and the module on. */
async function assertStoreAsk(organizationId: string, actor: { userId: number; permissions: readonly string[] }, store: 'warehouse' | 'armoury'): Promise<void> {
    const permission = store === 'warehouse' ? 'warehouse:request' : 'qm:request';
    if (!permissionSatisfied(actor.permissions, permission)) {
        throw new SecurityDenial(store === 'warehouse' ? 'Your role cannot ask the warehouse for stock.' : 'Your role cannot ask the armoury for kit.', {
            auditEvent: 'authz.permission_denied', fields: { organizationId, userId: actor.userId },
        });
    }
    if (!(await isModuleOn(organizationId, store === 'warehouse' ? 'warehouse' : 'quartermaster'))) {
        throw materialsRefusal(organizationId, 'STORE_OFF', store === 'warehouse'
            ? 'Warehouse is switched off, so its stock cannot be asked for.'
            : 'Quartermaster is switched off, so its kit cannot be asked for.', 409, { userId: actor.userId });
    }
}

/** The rows one line draws on, most free first, until what remains of it is covered. */
function takesFor(rows: readonly ShelfRow[], key: string, remaining: number): { takes: { id: number; quantity: number }[]; covered: boolean } {
    const takes: { id: number; quantity: number }[] = [];
    let left = remaining;
    for (const r of rows.filter((x) => x.key === key && x.free > 0).sort((a, b) => b.free - a.free || a.id - b.id)) {
        if (left <= 0) break;
        const n = Math.min(left, r.free);
        takes.push({ id: r.id, quantity: n });
        left -= n;
    }
    return { takes, covered: left <= 0 };
}

const NO_BILL_WORDS = 'This craft\'s blueprint has no bill of materials.';
const NOT_CLAIMED_WORDS = 'Materials are asked for while the craft is claimed.';
const NOT_THE_CRAFTER_WORDS = 'Only the crafter who claimed this request can ask for its materials.';

/**
 * Line ids not on this craft's bill: one answer, The bill changed, whoever holds the id, so the answer is no oracle for which ids
 * another org's bills hold. The read is deliberately unscoped, by id alone, only to audit a line another org holds; nothing of its
 * row leaves it.
 */
async function refuseMissingLines(organizationId: string, requestId: number, missing: readonly number[]): Promise<never> {
    const { data, error } = await supabase.from('blueprint_materials').select('id, organization_id').in('id', [...missing]).order('id', { ascending: true }).limit(missing.length);
    handleSupabaseError({ error, message: 'Failed to read the bill of materials' });
    const foreign = ((data ?? []) as { id: number; organization_id: string }[]).find((r) => r.organization_id !== organizationId);
    if (foreign) securityAudit({ event: 'authz.cross_org.denied', outcome: 'denied', organizationId, requestId, lineId: foreign.id });
    throw materialsRefusal(organizationId, 'BILL_CHANGED', BILL_RACE_WORDS.CHANGED, 409, { requestId });
}

type AskedRow = { store: MaterialsAsk['store']; id: string | number; line_id: number; quantity: number };

/** blueprint_ask_materials' refusals (045, each P0001) in the words the checks above use; null for anything else (a fault). */
function askRefusal(
    organizationId: string, requestId: number, userId: number, error: { code?: string; message?: string },
): Error | null {
    switch (error.code === 'P0001' ? error.message : null) {
        case 'CRAFT_NOT_FOUND': return new SecurityDenial('Crafting request not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId } });
        case 'NOT_THE_CRAFTER': return new SecurityDenial(NOT_THE_CRAFTER_WORDS, { auditEvent: 'authz.ownership.denied', fields: { organizationId, requestId, userId } });
        case 'CRAFT_NOT_CLAIMED': return materialsRefusal(organizationId, 'CRAFT_NOT_CLAIMED', NOT_CLAIMED_WORDS, 409, { requestId });
        case 'NO_BILL': return materialsRefusal(organizationId, 'NO_BILL', NO_BILL_WORDS, 409, { requestId });
        case 'BILL_CHANGED': return materialsRefusal(organizationId, 'BILL_CHANGED', BILL_RACE_WORDS.CHANGED, 409, { requestId });
        case 'OVER_BILL': return materialsRefusal(organizationId, 'OVER_BILL', BILL_RACE_WORDS.OVER, 409, { requestId });
        case 'NOT_THE_LINES_STOCK': return materialsRefusal(organizationId, 'STOCK_CHANGED', BILL_RACE_WORDS.STOCK, 409, { requestId });
        default: return null;
    }
}

/**
 * blueprint:request_materials: the claiming crafter asks the stores for lines of their craft's bill. Each line asks for
 * what the bill needs for the craft's quantity less what the craft has already asked for (so an ask never passes the
 * bill), from the org's own stock rows, through the store's own request path: a withdrawal request (reason `craft`)
 * or a kit request issued to the crafter, each carrying the craft. Never a stock write. Refused, before anything is
 * written: anyone but the claiming crafter (ownership before status), a craft not claimed, a line not on this craft's
 * bill, a store whose request permission the crafter lacks or whose module is off, a kit suspension, stock that could
 * not be read, and a line short of what is free (the Blocked words). A line already wholly asked for is skipped; all
 * of them is refused. A line id no row holds any more is the bill having moved (409 BILL_CHANGED); one held by another
 * bill stays the denial. The asks go in together or not at all (045's blueprint_ask_materials): the blueprint's row, then the
 * craft's, each asked again, and what the craft holds of each material re-derived under them (OVER_BILL). The owed rows are the
 * handler's, after the commit.
 */
export async function requestCraftMaterials(
    organizationId: string, actor: { userId: number; permissions: readonly string[] }, requestId: unknown, rawLineIds: unknown,
): Promise<MaterialsAskResult> {
    const craft = await loadCraftInOrg(organizationId, requestId, 'requestCraftMaterials');
    if (craft.crafter_id !== actor.userId) {
        throw new SecurityDenial(NOT_THE_CRAFTER_WORDS, {
            auditEvent: 'authz.ownership.denied', fields: { organizationId, requestId: craft.id, userId: actor.userId },
        });
    }
    if (craft.status !== 'claimed') {
        throw materialsRefusal(organizationId, 'CRAFT_NOT_CLAIMED', NOT_CLAIMED_WORDS, 409, { requestId: craft.id });
    }
    const lineIds = lineIdsOf(organizationId, rawLineIds, craft.id);
    const bill = craft.blueprint_id != null ? await readBillRows(organizationId, craft.blueprint_id) : [];
    if (bill.length === 0) {
        throw materialsRefusal(organizationId, 'NO_BILL', NO_BILL_WORDS, 409, { requestId: craft.id });
    }
    const byId = new Map(bill.map((l) => [l.id, l]));
    const missing = lineIds.filter((id) => !byId.has(id));
    if (missing.length > 0) await refuseMissingLines(organizationId, craft.id, missing);
    const chosen: BillLine[] = lineIds.flatMap((id) => byId.get(id) ?? []);
    if (chosen.some((l) => l.platformCommodityId != null)) await assertStoreAsk(organizationId, actor, 'warehouse');
    if (chosen.some((l) => l.qmCatalogId != null)) {
        await assertStoreAsk(organizationId, actor, 'armoury');
        // A kit request for a member under a live kit suspension is refused, as qm:request_issuance does.
        await assertNotSuspended(organizationId, actor.userId, 'kit');
    }

    const names = await readMaterialNames(organizationId, chosen);
    const asked = await readCraftAsks(organizationId, craft.id);
    const shelf = await readBillShelves(organizationId, chosen, names, asked.kitRequested);
    const unread = (s: string) => s !== 'read' && s !== 'unused';
    if (unread(shelf.stores.warehouse) || unread(shelf.stores.armoury)) {
        throw materialsRefusal(organizationId, 'STOCK_UNREAD', 'The org\'s stock could not be read, so nothing was asked for. Try again.', 409, { requestId: craft.id });
    }
    const readiness = craftReadiness(chosen, shelf.shelves, Math.max(1, Number(craft.quantity) || 1), asked.byMaterial);
    if (readiness.lines.every((l) => l.state === 'asked')) {
        throw materialsRefusal(organizationId, 'ALREADY_ASKED', 'Everything this craft needs of those materials is already asked for.', 409, { requestId: craft.id });
    }
    const plans = chosen.flatMap((line, i) => {
        const r = readiness.lines[i];
        if (r.state === 'asked') return [];
        const store = line.platformCommodityId != null ? 'warehouse' as const : 'armoury' as const;
        return [{ line, store, ...takesFor(shelf.rows[store], materialKey(line), r.remaining) }];
    });
    if (readiness.state !== 'ready' || plans.some((p) => !p.covered)) {
        throw materialsRefusal(organizationId, 'BLOCKED', readiness.blockedLine ?? 'Blocked: the org hasn\'t got enough of these materials.', 409, { requestId: craft.id });
    }

    const { data, error } = await supabase.rpc('blueprint_ask_materials', {
        p_org: organizationId,
        p_craft: craft.id,
        p_actor: actor.userId,
        p_takes: plans.flatMap((p) => p.takes.map((t) => ({ store: p.store, id: t.id, line_id: p.line.id, quantity: t.quantity }))),
    });
    if (error) {
        const refusal = askRefusal(organizationId, craft.id, actor.userId, error);
        if (refusal) throw refusal;
        handleSupabaseError({ error, message: 'Failed to ask for the materials' });
    }
    const asks: MaterialsAsk[] = ((data ?? []) as unknown as AskedRow[]).map((a) => ({ store: a.store, id: a.id, lineId: a.line_id, quantity: a.quantity }));
    // The same signals the stores' own request paths send, one per row, ids only.
    for (const a of asks) {
        if (a.store === 'warehouse') broadcastToOrg(organizationId, 'warehouse:request_update', { requestId: a.id });
        else broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId: a.id });
    }
    emitBlueprint(organizationId, { requestId: craft.id });
    return { requestId: craft.id, asks };
}

// ---------------------------------------------------------------------------
// The crafter's claim for materials they bought
// ---------------------------------------------------------------------------

/** A craft is claimed for once it has a crafter, until it is cancelled (the card's read shares it). */
const CLAIMABLE_STATUSES = MATERIALS_CLAIMABLE_STATUSES;

interface ClaimCraftRow { id: number; crafter_id: number | null; status: string; marketplace_contract_id: string | null }

/** The craft, in THIS org, with the contract that raised it (if any); another org's or a missing one is a cross-org denial. */
async function loadClaimCraftInOrg(organizationId: string, requestId: unknown): Promise<ClaimCraftRow> {
    if (!organizationId) throw new Error('claimCraftMaterials: organizationId is required');
    const id = positiveIntOrNull(requestId);
    if (!id) throw new SecurityDenial('Crafting request not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId } });
    const { data, error } = await supabase.from('blueprint_requests')
        .select('id, crafter_id, status, marketplace_contract_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the crafting request' });
    if (!data) throw new SecurityDenial('Crafting request not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId: id } });
    return data as ClaimCraftRow;
}

/** The claim's amount: whole aUEC, 1 to MATERIALS_CLAIM_MAX_UEC; anything else is refused in words. */
function claimAmountOf(organizationId: string, raw: unknown, requestId: number): number {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > MATERIALS_CLAIM_MAX_UEC) {
        throw materialsRefusal(organizationId, 'CLAIM_AMOUNT', CLAIM_WORDS.AMOUNT, 400, { requestId });
    }
    return raw;
}

/** The crafter's note: optional text within its bound, refused past it (never cut). It never reaches the ledger. */
function claimNoteChecked(organizationId: string, raw: unknown, requestId: number): void {
    if (raw === undefined || raw === null) return;
    if (typeof raw !== 'string' || raw.trim().length > MATERIALS_CLAIM_NOTE_MAX) {
        throw materialsRefusal(organizationId, 'CLAIM_NOTE', CLAIM_WORDS.NOTE, 400, { requestId });
    }
}

/** The account the claim is paid from: named, of THIS org (a SecurityDenial otherwise) and not archived. */
async function assertClaimAccountInOrg(organizationId: string, accountId: number | null, requestId: number): Promise<number> {
    if (accountId == null) throw materialsRefusal(organizationId, 'NEEDS_ACCOUNT', CLAIM_WORDS.NO_ACCOUNT, 409, { requestId });
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to check the treasury account' });
    if (!data) {
        throw new SecurityDenial('Treasury account does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId, accountId },
        });
    }
    if ((data as { is_active: boolean | null }).is_active === false) {
        throw materialsRefusal(organizationId, 'ACCOUNT_ARCHIVED', CLAIM_WORDS.ACCOUNT_ARCHIVED, 409, { requestId, accountId });
    }
    return accountId;
}

/**
 * blueprint:claim_materials: the claiming crafter claims back what they spent on a craft's materials. Only on a build the org
 * sells through the Marketplace (the craft names a contract whose seller is this org itself): the claim is a PENDING payout
 * naming the crafter, from the listing's account as the contract froze it at propose (asserted in the org and active), through
 * postLedgerEntry with source `blueprint` and source id `craft:<id>:materials:<crafter>`, so the treasury desk is told and
 * decides; never confirmed here. Once per craft and crafter: a line for the pair in ANY state (one the desk rejected included),
 * or one under the pair's old form naming them, refuses a second claim in words, writing nothing; a first crafter's claim stays
 * on the desk and never stops the next crafter's. A contract since cancelled refuses in words. On a member's own craft request
 * (no contract, or a member selling) nothing is written and the claim is refused in words: the requester and the crafter settle
 * between themselves. Finances off writes nothing and says so. The ledger line's notes are fixed words and the craft's
 * reference; the crafter's note is checked against its bound and never written there. Refused, before anything is written:
 * anyone but the claiming crafter (ownership before status), a craft not yet claimed or cancelled, an amount that is not whole
 * aUEC within the ceiling.
 */
export async function claimCraftMaterials(
    organizationId: string, actor: { userId: number }, requestId: unknown, rawAmount: unknown, rawNote: unknown,
): Promise<MaterialsClaimResult> {
    const craft = await loadClaimCraftInOrg(organizationId, requestId);
    if (craft.crafter_id == null || craft.crafter_id !== actor.userId) {
        throw new SecurityDenial('Only the crafter who claimed this request can claim its materials.', {
            auditEvent: 'authz.ownership.denied', fields: { organizationId, requestId: craft.id, userId: actor.userId },
        });
    }
    if (!CLAIMABLE_STATUSES.has(craft.status)) {
        throw materialsRefusal(organizationId, 'CLAIM_NOT_NOW', CLAIM_WORDS.NOT_NOW, 409, { requestId: craft.id });
    }
    const amount = claimAmountOf(organizationId, rawAmount, craft.id);
    claimNoteChecked(organizationId, rawNote, craft.id);
    if (!craft.marketplace_contract_id) {
        throw materialsRefusal(organizationId, 'NOT_ORG_BUILD', CLAIM_WORDS.NOT_ORG_BUILD, 409, { requestId: craft.id });
    }

    const sale = await readClaimContract(organizationId, craft.marketplace_contract_id);
    if (!sale) {
        throw new SecurityDenial('That build is not one this organization sells.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId: craft.id },
        });
    }
    if (sale.seller_is_org !== true) {
        throw materialsRefusal(organizationId, 'NOT_ORG_BUILD', CLAIM_WORDS.NOT_ORG_BUILD, 409, { requestId: craft.id });
    }
    if (sale.status === 'cancelled') {
        throw materialsRefusal(organizationId, 'CONTRACT_CANCELLED', CLAIM_WORDS.CONTRACT_CANCELLED, 409, { requestId: craft.id });
    }

    const sourceId = craftMaterialsSourceId(craft.id, craft.crafter_id);
    if (await craftMaterialsClaimed(organizationId, craft.id, craft.crafter_id)) {
        throw materialsRefusal(organizationId, 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY, 409, { requestId: craft.id });
    }
    if (!(await financesSwitchOn(organizationId))) {
        throw materialsRefusal(organizationId, 'FINANCES_OFF', CLAIM_WORDS.FINANCES_OFF, 409, { requestId: craft.id });
    }
    const accountId = await assertClaimAccountInOrg(organizationId, sale.seller_account_id, craft.id);

    const posted = await postLedgerEntry({
        organizationId,
        actorUserId: actor.userId,
        source: CLAIM_SOURCE,
        sourceId,
        direction: 'out',
        amount,
        category: 'payout',
        accountId,
        counterpartyUserId: craft.crafter_id,
        notes: craftMaterialsNotes(craft.id, sale.id),
    });
    // The spine re-reads the switch and is the arbiter of the pair: Finances turned off, or a claim landing between our
    // read and the insert, writes nothing and is said the same way.
    if (posted.status === 'finances_off') {
        throw materialsRefusal(organizationId, 'FINANCES_OFF', CLAIM_WORDS.FINANCES_OFF, 409, { requestId: craft.id });
    }
    if (posted.status === 'exists') {
        throw materialsRefusal(organizationId, 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY, 409, { requestId: craft.id });
    }
    emitBlueprint(organizationId, { requestId: craft.id });
    return { requestId: craft.id, entryId: posted.entry.id, amountUec: amount, accountId, status: 'pending' };
}
