// =============================================================================
// The org's places.
// =============================================================================
// One list of places per org, shared by the Quartermaster and the Warehouse. The rows live in
// `quartermaster_locations` (the table name predates the split); what changed is who owns them:
// places have their own permissions (`org:places:view` / `org:places:manage`, reached today
// through the qm:* / warehouse:* ladder in lib/permissionImplications.ts) and no module switch.
//
// A place is never deleted. Deleting used to tear down the Warehouse's stock, movements and
// withdrawal requests at the place (the old deleteQmLocation). It is ARCHIVED instead:
// `archived_at` + `archived_by_id`, one UPDATE scoped by id and org, refused while anything still
// sits there (PLACE_IN_USE). Movement history is never touched, and every history render keeps
// the archived place's name. Pickers read active places only.
//
// Writers that PUT STOCK at a place call assertPlaceLive(): an archived place is refused with a
// plain Error (the id is in the caller's org, so this is not an authorization event); a place in
// another org is a SecurityDenial, as it always was.
//
// Realtime: every write emits `places_update { placeId }` (a STAFF event — lib/db/common.ts) and,
// while the Quartermaster still patches through `qm_location_detail`, `qm:location_update`.
//
// A ship place may name its hull (`user_ship_id`). A place names its hull to every store reader, so a Private hull is refused at the write,
// in the same words as a hull of another org (no oracle for a hull nobody may see), and a hull that went Private, was retired or lost its
// owner since is withheld at every read (`hullOfPlace`), the link left as it is: Fleet writes nothing here. Fleet's switch is a server
// boundary here too: off, no place says or takes a hull; naming one also takes `fleet:view`. Reading the name does not.
// =============================================================================

import { supabase, handleSupabaseError, broadcastToOrg, moduleSwitchOf } from './common.js';
import { toQmLocation } from './mappers.js';
import { clientRoleIdOf, ownerExcluded, readHull, reachableByOthers } from './fleetFilters.js';
import { isArchivedRow } from '../fleet/condition.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { log as baseLog } from '../log.js';
import type { Tables } from './rows.js';
import type { QmLocation, QmLocationType, OrgPlace, PlaceUsage } from '../../types.js';

const log = baseLog.child({ module: 'db.places' });

export const PLACE_TYPES: readonly QmLocationType[] = ['hangar', 'ship', 'station', 'custom'];
export const PLACE_NAME_MAX = 80;
export const PLACE_DESCRIPTION_MAX = 400;

/** The most places one list returns. PostgREST cuts a response at 1000 rows anyway. */
const PLACE_LIST_CAP = 1000;
/** A parent chain deeper than this is refused (and is far past anything the UI builds). */
const PLACE_DEPTH_MAX = 32;

// One select for the list, the by-id detail and every write's read-back (read-parity). The pinned
// catalogue location contributes only its path; the org's own label stays `name`.
const PLACE_SELECT = 'id, organization_id, name, type, parent_id, description, sort_order, created_at, updated_at, platform_location_id, archived_at, user_ship_id, platform_location:platform_locations(path), hull:user_ships!quartermaster_locations_user_ship_fkey(id, custom_name, org_owned, claim_level, archived_at, status, ship:platform_ships!user_ships_ship_id_fkey(name), owner:users!user_ships_user_id_fkey(role_id, deleted_at))';

type PlaceRow = Pick<Tables<'quartermaster_locations'>,
    'id' | 'organization_id' | 'name' | 'type' | 'parent_id' | 'description' | 'sort_order' | 'created_at' | 'updated_at' | 'platform_location_id' | 'archived_at'>
    // PostgREST hands a to-one embed back as an object; the untyped client infers an array.
    & { user_ship_id?: number | null; platform_location?: PathEmbed | PathEmbed[] | null; hull?: HullEmbed | HullEmbed[] | null };
type PathEmbed = { path: string | null };
/** What the place says of its hull and what decides whether it may say it: never the owner's name. */
type HullEmbed = {
    id: number; custom_name: string | null; org_owned: boolean | null; claim_level: string | null; archived_at: string | null; status: string | null;
    ship?: { name: string | null } | Array<{ name: string | null }> | null;
    owner?: { role_id: number | null; deleted_at: string | null } | Array<{ role_id: number | null; deleted_at: string | null }> | null;
};

/** A to-one embed, whichever shape the client typed it as. */
function one<T>(embed: T | T[] | null | undefined): T | null {
    if (Array.isArray(embed)) return embed[0] ?? null;
    return embed ?? null;
}

/** What a read must know before a place names a hull. `fleet` null: the switch could not be read. `clientRoleId` null: the role could not be placed. */
export interface HullReach { fleet: boolean | null; clientRoleId: number | null }

/**
 * What a place may say of its hull now. Fleet off: nothing. A Private hull is no row anywhere (fleetFilters), so a place whose hull went Private
 * since, was retired, or whose owner left or is on the Client role says nothing of it, whatever else could be read. Past those, a switch that could
 * not be read, or a member's hull that cannot be told from a Client's, is `unread`: withheld, no name, and never "no hull".
 */
function hullOfPlace(row: PlaceRow, reach: HullReach): NonNullable<QmLocation['hull']> | 'unread' | null {
    const hull = one(row.hull);
    if (!hull || reach.fleet === false) return null;
    if (!reachableByOthers(hull) || isArchivedRow(hull)) return null;
    // -1 is nobody's role: with the Client role unplaced, the owner's own row still says they left.
    if (ownerExcluded({ org_owned: hull.org_owned, owner: one(hull.owner) ?? null }, reach.clientRoleId ?? -1)) return null;
    if (reach.fleet === null || (!hull.org_owned && reach.clientRoleId === null)) return 'unread';
    return { id: Number(hull.id), name: hull.custom_name ?? null, model: one(hull.ship)?.name ?? null };
}

export function toPlace(row: PlaceRow, reach: HullReach): QmLocation {
    const said = hullOfPlace(row, reach);
    const hull = said === 'unread' ? null : said;
    return {
        ...toQmLocation(row),
        platformLocationId: row.platform_location_id ?? null,
        platformPath: one(row.platform_location)?.path ?? null,
        archivedAt: row.archived_at ?? null,
        userShipId: hull?.id ?? null,
        hull,
        ...(said === 'unread' ? { hullUnread: true } : {}),
    };
}

/**
 * Fleet's switch, read only when one of these rows names a hull; the org's Client role, only with Fleet on and a member's hull among them.
 * One that cannot be read is null: the hull is withheld, and the place says it could not read it.
 */
async function hullReachOf(organizationId: string, rows: readonly PlaceRow[]): Promise<HullReach> {
    const hulls = rows.map((r) => one(r.hull)).filter((h): h is HullEmbed => !!h);
    if (hulls.length === 0) return { fleet: null, clientRoleId: null };
    const fleet = await moduleSwitchOf(organizationId, 'fleet').catch(() => null);
    if (fleet !== true || hulls.every((h) => h.org_owned)) return { fleet, clientRoleId: null };
    return { fleet, clientRoleId: await clientRoleIdOf(organizationId).catch(() => null) };
}

/** One row as a client reads it. */
async function placeView(organizationId: string, row: PlaceRow): Promise<QmLocation> {
    return toPlace(row, await hullReachOf(organizationId, [row]));
}

function emitPlaceChange(organizationId: string, placeId: number): void {
    broadcastToOrg(organizationId, 'places_update', { placeId });
    // The Quartermaster view still patches its slice through qm_location_detail on this event.
    broadcastToOrg(organizationId, 'qm:location_update', { locationId: placeId });
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** A positive integer id, from a number or a digit string; anything else is null. */
function asId(raw: unknown): number | null {
    if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
    if (typeof raw === 'string' && /^\d{1,15}$/.test(raw)) {
        const n = Number(raw);
        return n > 0 ? n : null;
    }
    return null;
}

/** undefined = not sent; null (or '') = cleared; otherwise a valid id or a throw with `message`. */
function optionalId(raw: unknown, message: string): number | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw === '') return null;
    const id = asId(raw);
    if (id === null) throw new Error(message);
    return id;
}

function requiredPlaceId(raw: unknown): number {
    const id = asId(raw);
    if (id === null) throw new Error('Pick a place.');
    return id;
}

// Postgres text refuses NUL outright, and no other control character belongs in a label.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function cleanName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw new Error('Give the place a name.');
    if (name.length > PLACE_NAME_MAX) throw new Error(`Keep the name to ${PLACE_NAME_MAX} characters.`);
    if (CONTROL_CHARS.test(name) || /[\r\n\t]/.test(name)) throw new Error('The name has a character that can\'t be saved.');
    return name;
}

function cleanDescription(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw new Error('The description must be text.');
    const text = raw.trim();
    if (!text) return null;
    if (text.length > PLACE_DESCRIPTION_MAX) throw new Error(`Keep the description to ${PLACE_DESCRIPTION_MAX} characters.`);
    if (CONTROL_CHARS.test(text)) throw new Error('The description has a character that can\'t be saved.');
    return text;
}

function cleanType(raw: unknown): QmLocationType {
    const found = PLACE_TYPES.find(t => t === raw);
    if (!found) throw new Error('Pick a type: hangar, ship, station or custom.');
    return found;
}

function cleanSortOrder(raw: unknown): number {
    if (raw === null || raw === undefined || raw === '') return 0;
    const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || Math.abs(n) > 1_000_000_000) {
        throw new Error('Sort order must be a whole number.');
    }
    return n;
}

// Said to a writer putting stock at a place. The pickers never offer an archived place, so this
// is met from an Adjust dialog (which has no place picker) or a race: Restore is the way out.
const archivedMessage = (name: string) => `${name} is archived. Restore it to put stock there.`;
// Said to the place form, which does have a parent picker.
const archivedParentMessage = (name: string) => `${name} is archived. Pick another parent.`;

function notInOrg(organizationId: string, placeId: number): SecurityDenial {
    return new SecurityDenial('Location does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, locationId: placeId },
    });
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * The place a writer is about to put stock at: in the caller's org (SecurityDenial otherwise)
 * and not archived (409 PLACE_ARCHIVED, in its words). null/undefined is "no place" and passes — the callers whose
 * place is optional (QM inventory) keep that meaning.
 */
export async function assertPlaceLive(organizationId: string, placeId: number | null | undefined): Promise<void> {
    if (!organizationId) throw new Error('assertPlaceLive: organizationId is required');
    if (placeId === null || placeId === undefined) return;
    const { data, error } = await supabase.from('quartermaster_locations')
        .select('id, name, archived_at')
        .eq('id', placeId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate location' });
    if (!data) throw notInOrg(organizationId, placeId);
    // This org's place, archived: refused in its words, 409, never a fault (choosing a live place is the caller's to do).
    if (data.archived_at) {
        throw new RenderableDenial(archivedMessage(data.name), {
            auditEvent: 'places.archived_refused', outcome: 'refused', clientCode: 'PLACE_ARCHIVED', httpStatus: 409, fields: { organizationId, locationId: placeId },
        });
    }
}

/** A place's parent: in-org, live, not the place itself, and never one of its own descendants. */
async function assertParentUsable(organizationId: string, parentId: number, selfId: number | null): Promise<void> {
    if (selfId !== null && parentId === selfId) throw new Error('A place can\'t sit inside itself.');
    const { data: parent, error } = await supabase.from('quartermaster_locations')
        .select('id, name, parent_id, archived_at')
        .eq('id', parentId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate location' });
    if (!parent) throw notInOrg(organizationId, parentId);
    if (parent.archived_at) throw new Error(archivedParentMessage(parent.name));
    if (selfId === null) return;
    // Walk up from the new parent: meeting the place itself means the move would make a loop.
    let next = parent.parent_id;
    for (let depth = 0; next !== null && next !== undefined; depth++) {
        if (next === selfId) throw new Error('That would put the place inside itself.');
        if (depth >= PLACE_DEPTH_MAX) throw new Error('Places can only nest so deep. Pick a higher parent.');
        const { data: up, error: upErr } = await supabase.from('quartermaster_locations')
            .select('id, parent_id')
            .eq('id', next)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: upErr, message: 'Failed to validate location' });
        next = up ? up.parent_id : null;
    }
}

/** Said for a hull of another org, a Private one, a retired one, one whose owner is out, Fleet off and no `fleet:view`: one set of words, so nothing can be told apart. */
const HULL_REFUSED = 'Pick a hull from the register.';

/** Who names a hull: the action's `user`, which the dispatcher forces. No writer holds nothing. */
export type PlaceWriter = { permissions?: readonly string[] | null } | null | undefined;

/**
 * The hull a ship place is about to name. Fleet on and a writer who can read the register, before any row of it is read, so every id gets that
 * answer. Then of this org (the cross-org denial) and one the register shows to others: never Private, retired, or a departed member's or a
 * Client's (a place would name it to every store reader).
 */
async function assertHullPlaceable(organizationId: string, writer: PlaceWriter, userShipId: number): Promise<void> {
    const fleet = await moduleSwitchOf(organizationId, 'fleet').catch(() => null);
    if (fleet === null) throw new Error('Fleet could not be read just now. Try again.');
    if (!fleet || !permissionSatisfied(writer?.permissions, 'fleet:view')) {
        throw new SecurityDenial(HULL_REFUSED, { auditEvent: 'authz.denied', fields: { organizationId, userShipId } });
    }
    const hull = await readHull(organizationId, userShipId);
    if (!hull) {
        throw new SecurityDenial(HULL_REFUSED, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userShipId } });
    }
    const clientRoleId = reachableByOthers(hull) && !isArchivedRow(hull) ? await clientRoleIdOf(organizationId) : null;
    if (clientRoleId === null || ownerExcluded(hull, clientRoleId)) {
        throw new SecurityDenial(HULL_REFUSED, { auditEvent: 'authz.denied', fields: { organizationId, userShipId } });
    }
}

/** A pin must point at a catalogue location a member could pick (never internal or hidden). */
export async function assertPickableCatalogueLocation(platformLocationId: number): Promise<void> {
    const { data, error } = await supabase.from('platform_locations')
        .select('id')
        .eq('id', platformLocationId)
        .eq('is_internal', false)
        .eq('is_hidden', false)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate catalog location' });
    if (!data) throw new Error('Pick a location from the list.');
}

async function loadOwnPlace(organizationId: string, placeId: number) {
    const { data, error } = await supabase.from('quartermaster_locations')
        .select('id, name, type, parent_id, platform_location_id, user_ship_id, archived_at')
        .eq('id', placeId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load place' });
    if (!data) {
        throw new SecurityDenial('Place not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, placeId },
        });
    }
    return data;
}

// ---------------------------------------------------------------------------
// Usage — what still sits at a place
// ---------------------------------------------------------------------------

type CountQuery = PromiseLike<{ count: number | null; error: unknown }>;
type RowsQuery<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

/** Rows per page — under PostgREST's default max-rows, which trims a response silently. */
const USAGE_PAGE = 500;
// Scan ceilings. Generous on purpose: a cap that truncates real data is worse than the scan it
// bounds. The archive guard refuses when any scan is incomplete, so a truncation can only ever
// make a place look MORE used, never free.
const USAGE_STOCK_CAP = 10_000;
const USAGE_OPEN_CAP = 5_000;
const USAGE_INVENTORY_CAP = 5_000;
const USAGE_MOVEMENT_CAP = 20_000;
/** `.in()` lists travel in the URL — keep each one short. */
const IN_CHUNK = 100;

/** A warehouse stock line holds something: units on hand (any sign) or units reserved. */
const STOCK_HOLDING = 'quantity_on_hand.neq.0,quantity_reserved.gt.0';
const OPEN_REQUEST_STATES = ['pending', 'approved'];
const OPEN_ISSUANCE_STATES = ['requested', 'active'];

interface Paged<T> { rows: T[]; total: number; complete: boolean }

/** A head count, then the rows in pages up to `cap`. `complete` says whether every row came back. */
async function readPaged<T>(
    what: string,
    cap: number,
    count: () => CountQuery,
    page: (from: number, to: number) => RowsQuery<T>,
): Promise<Paged<T>> {
    const counted = await count();
    handleSupabaseError({ error: counted.error, message: `Failed to count ${what}` });
    const total = counted.count ?? 0;
    if (total <= 0) return { rows: [], total: 0, complete: true };
    const want = Math.min(total, cap);
    const rows: T[] = [];
    while (rows.length < want) {
        const from = rows.length;
        const read = await page(from, Math.min(from + USAGE_PAGE, want) - 1);
        handleSupabaseError({ error: read.error, message: `Failed to read ${what}` });
        const got = read.data ?? [];
        if (got.length === 0) break;
        rows.push(...got);
    }
    return { rows, total, complete: rows.length >= total };
}

function chunked<T>(xs: readonly T[]): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += IN_CHUNK) out.push(xs.slice(i, i + IN_CHUNK));
    return out;
}

const emptyUsage = (): PlaceUsage => ({ stockRows: 0, qmItems: 0, openIssuances: 0, openRequests: 0, openKitAsks: 0, openStockAsks: 0 });

interface UsageScan { usage: Map<number, PlaceUsage>; complete: boolean }
type StockEmbed = { location_id: number };

/**
 * Usage per place, batched; one scan per kind, grouped here; open asks of the members on a stock line at the place, empty or not
 * (after a wipe the line is usually empty)
 *
 * With no `placeId` (the manager's list) each kind is read for the whole org. With a `placeId`
 * (the archive check) every read is scoped to that place: open requests are counted through the
 * place's stock lines and open issuances through its armory lines, so a big org's open totals can
 * never stop an empty place being archived. A read that hits its cap marks the scan incomplete.
 */
async function scanUsage(organizationId: string, placeId: number | null): Promise<UsageScan> {
    const usage = new Map<number, PlaceUsage>();
    const bump = (loc: number | null | undefined, key: keyof PlaceUsage, by = 1) => {
        if (loc === null || loc === undefined || by <= 0) return;
        if (placeId !== null && loc !== placeId) return;
        const u = usage.get(loc) ?? emptyUsage();
        u[key] += by;
        usage.set(loc, u);
    };

    const [stock, inventory, orgRequests, orgIssuances, placeStockLines, orgAsks] = await Promise.all([
        readPaged<{ id: number | null; location_id: number | null }>(
            'warehouse stock at places', USAGE_STOCK_CAP,
            () => {
                let q = supabase.from('v_warehouse_stock_with_qty').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).or(STOCK_HOLDING);
                if (placeId !== null) q = q.eq('location_id', placeId);
                return q;
            },
            (from, to) => {
                let q = supabase.from('v_warehouse_stock_with_qty').select('id, location_id')
                    .eq('organization_id', organizationId).or(STOCK_HOLDING);
                if (placeId !== null) q = q.eq('location_id', placeId);
                return q.order('id', { ascending: true }).range(from, to);
            },
        ),
        readPaged<{ id: number; location_id: number | null; is_archived: boolean }>(
            'armory lines at places', USAGE_INVENTORY_CAP,
            () => {
                let q = supabase.from('quartermaster_inventory').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).not('location_id', 'is', null);
                if (placeId !== null) q = q.eq('location_id', placeId);
                return q;
            },
            (from, to) => {
                let q = supabase.from('quartermaster_inventory').select('id, location_id, is_archived')
                    .eq('organization_id', organizationId).not('location_id', 'is', null);
                if (placeId !== null) q = q.eq('location_id', placeId);
                return q.order('id', { ascending: true }).range(from, to);
            },
        ),
        // The whole org: open requests are few (they close), so the open set is read and grouped
        // through the stock row's place — the same embed the withdrawal list uses.
        placeId !== null ? null : readPaged<{ id: string; stock: StockEmbed | StockEmbed[] | null }>(
            'open withdrawal requests', USAGE_OPEN_CAP,
            () => supabase.from('warehouse_requests').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('status', OPEN_REQUEST_STATES),
            (from, to) => supabase.from('warehouse_requests')
                .select('id, stock:warehouse_stock!warehouse_requests_stock_id_fkey(location_id)')
                .eq('organization_id', organizationId).in('status', OPEN_REQUEST_STATES)
                .order('id', { ascending: true }).range(from, to),
        ),
        placeId !== null ? null : readPaged<{ id: number; inventory_id: number }>(
            'open issuances', USAGE_OPEN_CAP,
            () => supabase.from('quartermaster_issuances').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('status', OPEN_ISSUANCE_STATES),
            (from, to) => supabase.from('quartermaster_issuances').select('id, inventory_id')
                .eq('organization_id', organizationId).in('status', OPEN_ISSUANCE_STATES)
                .order('id', { ascending: true }).range(from, to),
        ),
        // One place: every stock line there, empty or not (a request can sit on any of them).
        placeId === null ? null : readPaged<{ id: number }>(
            'warehouse stock lines at the place', USAGE_STOCK_CAP,
            () => supabase.from('warehouse_stock').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('location_id', placeId),
            (from, to) => supabase.from('warehouse_stock').select('id')
                .eq('organization_id', organizationId).eq('location_id', placeId)
                .order('id', { ascending: true }).range(from, to),
        ),
        // The whole org, as the open requests are: a kit ask names its place, a commodity ask its stock line.
        placeId !== null ? null : readPaged<{ id: string; location_id: number | null; stock: StockEmbed | StockEmbed[] | null }>(
            'open supply asks', USAGE_OPEN_CAP,
            () => supabase.from('logistics_supply_asks').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('status', 'open'),
            (from, to) => supabase.from('logistics_supply_asks')
                .select('id, location_id, stock:warehouse_stock!logistics_supply_asks_stock_fkey(location_id)')
                .eq('organization_id', organizationId).eq('status', 'open')
                .order('id', { ascending: true }).range(from, to),
        ),
    ]);
    let complete = stock.complete && inventory.complete;

    for (const s of stock.rows) bump(s.location_id, 'stockRows');

    const placeOfLine = new Map<number, number>();
    for (const line of inventory.rows) if (line.location_id !== null) placeOfLine.set(line.id, line.location_id);

    if (orgRequests) {
        complete = complete && orgRequests.complete;
        for (const r of orgRequests.rows) bump(one(r.stock)?.location_id, 'openRequests');
    }
    if (orgIssuances) {
        complete = complete && orgIssuances.complete;
        for (const iss of orgIssuances.rows) bump(placeOfLine.get(iss.inventory_id), 'openIssuances');
    }
    if (orgAsks) {
        complete = complete && orgAsks.complete;
        for (const a of orgAsks.rows) {
            if (a.location_id !== null) bump(a.location_id, 'openKitAsks');
            else bump(one(a.stock)?.location_id, 'openStockAsks');
        }
    }
    if (placeId !== null && placeStockLines) {
        complete = complete && placeStockLines.complete;
        const [openRequests, openIssuances, openKitAsks, openStockAsks] = await Promise.all([
            countInChunks('open withdrawal requests', placeStockLines.rows.map(r => r.id), ids =>
                supabase.from('warehouse_requests').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('stock_id', ids).in('status', OPEN_REQUEST_STATES)),
            countInChunks('open issuances', [...placeOfLine.keys()], ids =>
                supabase.from('quartermaster_issuances').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('inventory_id', ids).in('status', OPEN_ISSUANCE_STATES)),
            countInChunks('open supply asks', [placeId], ids =>
                supabase.from('logistics_supply_asks').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('location_id', ids).eq('status', 'open')),
            countInChunks('open supply asks', placeStockLines.rows.map(r => r.id), ids =>
                supabase.from('logistics_supply_asks').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('warehouse_stock_id', ids).eq('status', 'open')),
        ]);
        bump(placeId, 'openRequests', openRequests);
        bump(placeId, 'openIssuances', openIssuances);
        bump(placeId, 'openKitAsks', openKitAsks);
        bump(placeId, 'openStockAsks', openStockAsks);
    }

    // On hand is the sum of a line's movements (there is no stored quantity column).
    const liveLines = inventory.rows.filter(l => !l.is_archived).map(l => l.id);
    const onHand = new Map<number, number>();
    for (const ids of chunked(liveLines)) {
        const moves = await readPaged<{ inventory_id: number; delta: number }>(
            'armory movements', USAGE_MOVEMENT_CAP,
            () => supabase.from('quartermaster_inventory_movements').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('inventory_id', ids),
            (from, to) => supabase.from('quartermaster_inventory_movements').select('inventory_id, delta')
                .eq('organization_id', organizationId).in('inventory_id', ids)
                .order('id', { ascending: true }).range(from, to),
        );
        if (!moves.complete) {
            // A partial sum could read as zero. Count every line in the chunk as holding stock.
            complete = false;
            for (const id of ids) onHand.set(id, Number.NaN);
            continue;
        }
        for (const m of moves.rows) onHand.set(m.inventory_id, (onHand.get(m.inventory_id) ?? 0) + Number(m.delta));
    }
    for (const id of liveLines) {
        const qty = onHand.get(id);
        if (qty !== undefined && qty !== 0) bump(placeOfLine.get(id), 'qmItems');
    }
    return { usage, complete };
}

/** Exact head counts over an id list, one chunk at a time (`.in()` lists travel in the URL). */
async function countInChunks(what: string, ids: readonly number[], count: (chunk: number[]) => CountQuery): Promise<number> {
    let total = 0;
    for (const chunk of chunked(ids)) {
        const counted = await count(chunk);
        handleSupabaseError({ error: counted.error, message: `Failed to count ${what}` });
        total += counted.count ?? 0;
    }
    return total;
}

const plural = (n: number, singular: string, several: string) => `${n} ${n === 1 ? singular : several}`;

/**
 * "It still holds 3 stock lines and 1 open request." The panel's toast title already names the
 * place and says it can't be archived, and not everything listed can be moved (an open request,
 * an issuance), so the message states what is there and stops.
 */
export function placeInUseMessage(u: PlaceUsage): string {
    const parts: string[] = [];
    if (u.stockRows > 0) parts.push(plural(u.stockRows, 'stock line', 'stock lines'));
    if (u.qmItems > 0) parts.push(plural(u.qmItems, 'armoury item', 'armoury items'));
    if (u.openIssuances > 0) parts.push(plural(u.openIssuances, 'open issuance', 'open issuances'));
    if (u.openRequests > 0) parts.push(plural(u.openRequests, 'open request', 'open requests'));
    const asks = u.openKitAsks + u.openStockAsks;
    if (asks > 0) parts.push(plural(asks, 'supply ask', 'supply asks'));
    const list = parts.length <= 1
        ? (parts[0] ?? '')
        : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
    return `It still holds ${list}.`;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function readPlaceRows(organizationId: string, includeArchived: boolean): Promise<QmLocation[]> {
    let q = supabase.from('quartermaster_locations').select(PLACE_SELECT).eq('organization_id', organizationId);
    if (!includeArchived) q = q.is('archived_at', null);
    q = q.order('sort_order', { ascending: true }).order('name', { ascending: true }).order('id', { ascending: true }).limit(PLACE_LIST_CAP);
    const { data, error } = await q;
    handleSupabaseError({ error, message: 'Failed to load places' });
    const rows: PlaceRow[] = data ?? [];
    if (rows.length >= PLACE_LIST_CAP) log.warn('place list reached its cap', { organizationId, cap: PLACE_LIST_CAP });
    const reach = await hullReachOf(organizationId, rows);
    return rows.map((r) => toPlace(r, reach));
}

/** The places every picker offers: active only, in the org's order. */
export async function listActivePlaces(organizationId: string): Promise<QmLocation[]> {
    if (!organizationId) throw new Error('listActivePlaces: organizationId is required');
    return readPlaceRows(organizationId, false);
}

/**
 * The org's places: active ones, plus archived ones on request. `includeUsage` adds what sits at
 * each place — an org-wide scan of stock, requests, armory lines, movements and issuances, so it
 * runs ONLY when asked (the manager's panel; api/query.ts asks only for org:places:manage). Without
 * it the rows carry no `usage` at all and none of those tables is read.
 */
export async function listPlaces(
    organizationId: string,
    opts: { includeArchived?: boolean; includeUsage?: boolean } = {},
): Promise<OrgPlace[]> {
    if (!organizationId) throw new Error('listPlaces: organizationId is required');
    const places = await readPlaceRows(organizationId, opts.includeArchived === true);
    if (places.length === 0 || opts.includeUsage !== true) return places;
    const scan = await scanUsage(organizationId, null);
    if (!scan.complete) log.warn('place usage scan hit a cap; counts are lower bounds', { organizationId });
    return places.map(p => ({ ...p, usage: scan.usage.get(p.id) ?? emptyUsage() }));
}

/** How many archived places the org has (the manager's "Archived (N)"). */
export async function countArchivedPlaces(organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('countArchivedPlaces: organizationId is required');
    const { count, error } = await supabase.from('quartermaster_locations')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .not('archived_at', 'is', null);
    handleSupabaseError({ error, message: 'Failed to count archived places' });
    return count ?? 0;
}

/**
 * By-id detail (realtime patch). Archived places ARE returned, with `archivedAt`, so a client can
 * drop them from its pickers instead of treating the row as gone. Null only when not found.
 */
export async function getPlace(organizationId: string, placeId: number): Promise<QmLocation | null> {
    if (!organizationId) throw new Error('getPlace: organizationId is required');
    const { data, error } = await supabase.from('quartermaster_locations')
        .select(PLACE_SELECT)
        .eq('id', placeId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    return data ? placeView(organizationId, data) : null;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface PlaceInput {
    name?: unknown;
    type?: unknown;
    parentId?: unknown;
    description?: unknown;
    sortOrder?: unknown;
    platformLocationId?: unknown;
    userShipId?: unknown;
}

export interface PlaceUpdateInput extends PlaceInput {
    placeId: unknown;
}

const SHIP_PLACE_ONLY = 'Only a ship place can name a hull.';

export async function createPlace(organizationId: string, input: PlaceInput, writer?: PlaceWriter): Promise<QmLocation> {
    if (!organizationId) throw new Error('createPlace: organizationId is required');
    const name = cleanName(input.name);
    const type = input.type === undefined || input.type === null || input.type === '' ? 'custom' : cleanType(input.type);
    const description = cleanDescription(input.description);
    const sortOrder = cleanSortOrder(input.sortOrder);
    const parentId = optionalId(input.parentId, 'Pick a parent place from the list.') ?? null;
    const platformLocationId = optionalId(input.platformLocationId, 'Pick a location from the list.') ?? null;
    const userShipId = optionalId(input.userShipId, HULL_REFUSED) ?? null;
    if (userShipId !== null && type !== 'ship') throw new Error(SHIP_PLACE_ONLY);
    if (parentId !== null) await assertParentUsable(organizationId, parentId, null);
    if (platformLocationId !== null) await assertPickableCatalogueLocation(platformLocationId);
    if (userShipId !== null) await assertHullPlaceable(organizationId, writer, userShipId);

    const { data, error } = await supabase.from('quartermaster_locations')
        .insert({
            organization_id: organizationId,
            name,
            type,
            parent_id: parentId,
            description,
            sort_order: sortOrder,
            platform_location_id: platformLocationId,
            user_ship_id: userShipId,
        })
        .select(PLACE_SELECT)
        .single();
    handleSupabaseError({ error, message: 'Failed to create place' });
    if (!data) throw new Error('Failed to create place');
    const place = await placeView(organizationId, data);
    emitPlaceChange(organizationId, place.id);
    return place;
}

export async function updatePlace(organizationId: string, input: PlaceUpdateInput, writer?: PlaceWriter): Promise<QmLocation> {
    if (!organizationId) throw new Error('updatePlace: organizationId is required');
    const placeId = requiredPlaceId(input.placeId);
    const current = await loadOwnPlace(organizationId, placeId);

    // An explicit allowlist: nothing from the payload reaches the row unless it is named here.
    const patch: {
        name?: string; type?: QmLocationType; description?: string | null; sort_order?: number;
        parent_id?: number | null; platform_location_id?: number | null; user_ship_id?: number | null; updated_at: string;
    } = { updated_at: new Date().toISOString() };
    if (input.name !== undefined) patch.name = cleanName(input.name);
    if (input.type !== undefined) patch.type = cleanType(input.type);
    if (input.description !== undefined) patch.description = cleanDescription(input.description);
    if (input.sortOrder !== undefined) patch.sort_order = cleanSortOrder(input.sortOrder);

    const parentId = optionalId(input.parentId, 'Pick a parent place from the list.');
    // Only a CHANGED parent is checked: re-sending the one the place already has (even an
    // archived one) must not block a rename.
    if (parentId !== undefined && parentId !== current.parent_id) {
        if (parentId !== null) await assertParentUsable(organizationId, parentId, placeId);
        patch.parent_id = parentId;
    }
    const platformLocationId = optionalId(input.platformLocationId, 'Pick a location from the list.');
    if (platformLocationId !== undefined && platformLocationId !== current.platform_location_id) {
        if (platformLocationId !== null) await assertPickableCatalogueLocation(platformLocationId);
        patch.platform_location_id = platformLocationId;
    }
    // Only a CHANGED hull is checked, as the parent is: a rename must not trip over a hull that went Private since (the read withholds it).
    const userShipId = optionalId(input.userShipId, HULL_REFUSED);
    const nextType = patch.type ?? current.type;
    if (userShipId !== undefined && userShipId !== null && nextType !== 'ship') throw new Error(SHIP_PLACE_ONLY);
    if (userShipId !== undefined && userShipId !== current.user_ship_id) {
        if (userShipId !== null) await assertHullPlaceable(organizationId, writer, userShipId);
        patch.user_ship_id = userShipId;
    }
    // A place that stops being a ship stops naming one (044's CHECK).
    if (nextType !== 'ship' && current.user_ship_id !== null) patch.user_ship_id = null;

    const { data, error } = await supabase.from('quartermaster_locations')
        .update(patch)
        .eq('id', placeId)
        .eq('organization_id', organizationId)
        .select(PLACE_SELECT)
        .single();
    handleSupabaseError({ error, message: 'Failed to update place' });
    if (!data) throw new Error('Failed to update place');
    emitPlaceChange(organizationId, placeId);
    return placeView(organizationId, data);
}

/** What places_archive (066) answers: the archive, or why not. */
type ArchiveAnswer =
    | { result: 'archived' | 'already' | 'missing' }
    | { result: 'in_use'; usage: PlaceUsage };

const USAGE_KEYS: ReadonlyArray<keyof PlaceUsage> = ['stockRows', 'qmItems', 'openIssuances', 'openRequests', 'openKitAsks', 'openStockAsks'];

/** The function's answer, read strictly: anything else is not an answer (refused, never taken as archived). */
function archiveAnswerOf(data: unknown): ArchiveAnswer | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as { result?: unknown; usage?: unknown };
    if (d.result === 'archived' || d.result === 'already' || d.result === 'missing') return { result: d.result };
    if (d.result !== 'in_use' || !d.usage || typeof d.usage !== 'object') return null;
    const raw = d.usage as Record<string, unknown>;
    const usage = emptyUsage();
    for (const k of USAGE_KEYS) {
        const n = raw[k];
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return null;
        usage[k] = n;
    }
    return { result: 'in_use', usage };
}

/**
 * Archive: places_archive takes the place row FOR UPDATE, counts in SQL what sits there (scanUsage's rule, every kind) and
 * archives only at zero, in one transaction; a write putting stock at the place holds that row FOR KEY SHARE
 * (private.place_live_for_stock), so the two take turns and stock never lands on an archived place. Refused while anything
 * sits there (PLACE_IN_USE, 409, the message names what is there; the RPC client forwards only the message). Nothing else is
 * written: stock rows, movements, requests and QM lines keep pointing at the place.
 */
export async function archivePlace(organizationId: string, rawPlaceId: unknown, actorUserId: number | null | undefined): Promise<QmLocation> {
    if (!organizationId) throw new Error('archivePlace: organizationId is required');
    const placeId = requiredPlaceId(rawPlaceId);
    const current = await loadOwnPlace(organizationId, placeId);
    if (current.archived_at) {
        const already = await getPlace(organizationId, placeId);
        if (!already) throw new Error('Failed to archive place');
        return already;
    }

    const actor = typeof actorUserId === 'number' && Number.isSafeInteger(actorUserId) && actorUserId > 0 ? actorUserId : null;
    const { data, error } = await supabase.rpc('places_archive', { p_org: organizationId, p_place: placeId, ...(actor !== null ? { p_actor: actor } : {}) });
    handleSupabaseError({ error, message: 'Failed to archive place' });
    const answer = archiveAnswerOf(data);
    if (answer === null) throw new Error('Failed to archive place');
    if (answer.result === 'missing') {
        throw new SecurityDenial('Place not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, placeId },
        });
    }
    if (answer.result === 'in_use') {
        const { usage } = answer;
        throw new RenderableDenial(placeInUseMessage(usage), {
            auditEvent: 'places.archive.in_use_refused',
            outcome: 'refused',
            clientCode: 'PLACE_IN_USE',
            httpStatus: 409,
            fields: { organizationId, placeId, ...usage },
            data: { usage },
        });
    }
    // 'already': another request archived it first. Same end state, nothing to tell.
    const place = await getPlace(organizationId, placeId);
    if (!place) throw new Error('Failed to archive place');
    if (answer.result === 'archived') emitPlaceChange(organizationId, placeId);
    return place;
}

/** Restore an archived place to every picker. A place that is not archived is returned as it is. */
export async function restorePlace(organizationId: string, rawPlaceId: unknown): Promise<QmLocation> {
    if (!organizationId) throw new Error('restorePlace: organizationId is required');
    const placeId = requiredPlaceId(rawPlaceId);
    const current = await loadOwnPlace(organizationId, placeId);
    if (!current.archived_at) {
        const live = await getPlace(organizationId, placeId);
        if (!live) throw new Error('Failed to restore place');
        return live;
    }
    const { data, error } = await supabase.from('quartermaster_locations')
        .update({ archived_at: null, archived_by_id: null, updated_at: new Date().toISOString() })
        .eq('id', placeId)
        .eq('organization_id', organizationId)
        .select(PLACE_SELECT)
        .single();
    handleSupabaseError({ error, message: 'Failed to restore place' });
    if (!data) throw new Error('Failed to restore place');
    emitPlaceChange(organizationId, placeId);
    return placeView(organizationId, data);
}
