/**
 * berths: Fleet's own list of where hulls live.
 *
 * A berth is a name at a site (a catalogue location a member could pick — never internal or hidden), a size limit, a
 * capacity and a long-term-storage flag. Over size or over capacity is a WARNING the register's writers give, never a
 * refusal; "not recorded" (no berth) is legitimate. Occupancy counts the live hulls on a berth EXCEPT private ones: a
 * private hull is counted per capability and per group, never per berth — that would locate it. Deleting a berth says
 * first how many ships will read "Somewhere else" and refuses when that number moved.
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { assertPickableCatalogueLocation } from './places.js';
import { readOrgHulls, readBerthHulls, countsAsBerthOccupant, requireClientRoleId } from './fleetFilters.js';
import { recordHullEvents } from './fleetHistory.js';
import { notifyHullChanged, hullLabelOf } from './fleetNotices.js';
import { berthNameOf, BERTH_CAPACITY_MAX, BERTH_CAPACITY_MIN, BERTHS_PER_ORG_MAX, BERTH_NAME_MAX, HULL_SIZES, isHullSize, sizeOf, type HullSize } from '../fleet/sizes.js';
import type { FleetBerthView, FleetBerthsView } from '../../types.js';

export const BERTH_WORDS = Object.freeze({
    name: `A berth's name is 1–${BERTH_NAME_MAX} characters.`,
    size: 'Pick the largest size the berth takes.',
    capacity: `A berth holds ${BERTH_CAPACITY_MIN}–${BERTH_CAPACITY_MAX} ships.`,
    duplicate: 'There is already a berth of that name at that site.',
    tooMany: `An org can keep ${BERTHS_PER_ORG_MAX} berths at most.`,
    notFound: 'Berth not found.',
    stale: (n: number) => `${n === 1 ? '1 ship is' : `${n} ships are`} at this berth now; ${n === 1 ? 'it' : 'they'} will read Somewhere else.`,
});

const BERTH_COLS = 'id, name, platform_location_id, max_size, capacity, storage_only, sort_order';

/**
 * The catalogue site a berth names (its name and path: reference data any member may search), for the berth screen's
 * site cards and a berth's label everywhere ("Area18 · Hangar A"). Two columns, never the location's row.
 */
export const BERTH_SITE_EMBED = 'site:platform_locations!fleet_berths_platform_location_id_fkey(name, path)';

/** The embedded site as the views carry it; anything else is no site. */
export function berthSiteOf(v: unknown): { name: string; path: string | null } | null {
    const one = Array.isArray(v) ? v[0] : v;
    if (!one || typeof one !== 'object') return null;
    const s = one as { name?: unknown; path?: unknown };
    if (typeof s.name !== 'string' || !s.name) return null;
    return { name: s.name, path: typeof s.path === 'string' && s.path ? s.path : null };
}

interface BerthRow { id: number; name: string; platform_location_id: number | null; max_size: string; capacity: number; storage_only: boolean; sort_order: number; site?: unknown }

const idOf = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : NaN);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
};

async function loadBerth(organizationId: string, actorId: number, rawId: unknown): Promise<BerthRow> {
    const id = idOf(rawId);
    const { data, error } = id === null ? { data: null, error: null } : await supabase.from('fleet_berths').select(BERTH_COLS)
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the berth' });
    if (!data) throw new SecurityDenial(BERTH_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actorId, berthId: id } });
    return data as BerthRow;
}

function sizeOrThrow(v: unknown): HullSize {
    if (!isHullSize(v)) throw new Error(BERTH_WORDS.size);
    return v;
}

function capacityOrThrow(v: unknown): number {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : NaN);
    if (!Number.isInteger(n) || n < BERTH_CAPACITY_MIN || n > BERTH_CAPACITY_MAX) throw new Error(BERTH_WORDS.capacity);
    return n;
}

async function siteOrThrow(v: unknown): Promise<number | null> {
    if (v === undefined || v === null || v === '') return null;
    const id = idOf(v);
    if (id === null) throw new Error('Pick a location from the list.');
    await assertPickableCatalogueLocation(id);
    return id;
}

const emit = (organizationId: string, berthId: number) => void broadcastToOrg(organizationId, 'fleet_update', { berthId });

export interface BerthInput {
    organizationId: string;
    actorId: number;
    platformLocationId?: unknown;
    name?: unknown;
    maxSize?: unknown;
    capacity?: unknown;
    storageOnly?: unknown;
}

export async function createBerth(input: BerthInput): Promise<{ berthId: number }> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('createBerth: organizationId is required');
    const name = berthNameOf(input.name);
    if (!name) throw new Error(BERTH_WORDS.name);
    const maxSize = sizeOrThrow(input.maxSize);
    const capacity = capacityOrThrow(input.capacity);
    if (input.storageOnly !== undefined && typeof input.storageOnly !== 'boolean') throw new Error('Long-term storage or not.');
    const site = await siteOrThrow(input.platformLocationId);
    const { count, error: countErr } = await supabase.from('fleet_berths').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
    handleSupabaseError({ error: countErr, message: 'Failed to read the berths' });
    if ((count ?? BERTHS_PER_ORG_MAX) >= BERTHS_PER_ORG_MAX) throw new Error(BERTH_WORDS.tooMany);
    const { data, error } = await supabase.from('fleet_berths').insert({
        organization_id: organizationId, platform_location_id: site, name, max_size: maxSize, capacity,
        storage_only: input.storageOnly === true, sort_order: ((count ?? 0) + 1) * 10, created_by: input.actorId,
    }).select('id').single();
    if ((error as { code?: string } | null)?.code === '23505') throw new Error(BERTH_WORDS.duplicate);
    handleSupabaseError({ error, message: 'Failed to create the berth' });
    const berthId = (data as { id: number }).id;
    emit(organizationId, berthId);
    return { berthId };
}

export async function updateBerth(input: BerthInput & { berthId: unknown }): Promise<{ berthId: number }> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('updateBerth: organizationId is required');
    const berth = await loadBerth(organizationId, input.actorId, input.berthId);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.name !== undefined) {
        const name = berthNameOf(input.name);
        if (!name) throw new Error(BERTH_WORDS.name);
        patch.name = name;
    }
    if (input.maxSize !== undefined) patch.max_size = sizeOrThrow(input.maxSize);
    if (input.capacity !== undefined) patch.capacity = capacityOrThrow(input.capacity);
    if (input.storageOnly !== undefined) {
        if (typeof input.storageOnly !== 'boolean') throw new Error('Long-term storage or not.');
        patch.storage_only = input.storageOnly;
    }
    if (input.platformLocationId !== undefined) patch.platform_location_id = await siteOrThrow(input.platformLocationId);
    const { error } = await supabase.from('fleet_berths').update(patch).eq('id', berth.id).eq('organization_id', organizationId);
    if ((error as { code?: string } | null)?.code === '23505') throw new Error(BERTH_WORDS.duplicate);
    handleSupabaseError({ error, message: 'Failed to update the berth' });
    emit(organizationId, berth.id);
    return { berthId: berth.id };
}

/**
 * Occupancy: the live hulls each berth holds, and how many have none — never counting a private hull (it would be
 * located) or a departed member's / a Client's (out of every count). The one rule the view, the delete preview and the
 * delete's own check share, so the number a manager confirmed is the number checked. Throws on a failed read.
 */
async function berthOccupancy(organizationId: string): Promise<{ byBerth: Map<number, number>; largest: Map<number, HullSize>; unplaced: number }> {
    const [rows, clientRoleId] = await Promise.all([readOrgHulls(organizationId), requireClientRoleId(organizationId)]);
    const byBerth = new Map<number, number>();
    // The largest size each berth holds, from the same counted hulls (never a private one: it would size and place it).
    const largest = new Map<number, HullSize>();
    let unplaced = 0;
    for (const r of rows) {
        if (!countsAsBerthOccupant(r, clientRoleId)) continue;
        if (r.berth_id == null) { unplaced++; continue; }
        byBerth.set(r.berth_id, (byBerth.get(r.berth_id) ?? 0) + 1);
        const size = sizeOf(r.ship?.size ?? null);
        const was = largest.get(r.berth_id);
        if (size && (!was || HULL_SIZES.indexOf(size) > HULL_SIZES.indexOf(was))) largest.set(r.berth_id, size);
    }
    return { byBerth, largest, unplaced };
}

/**
 * Delete a berth: its hulls read "Somewhere else" (the composite key's SET NULL clears the berth alone). `expectedHulls`
 * is the number the view showed (the berth's `occupants`); when it moved, 409 STALE_COUNT with the new number and the
 * words, and nothing is deleted. Each counted hull gets the signed berth line a move would write ("{berth}" to
 * "Somewhere else"), and each member owner other than the actor the berth notice; a private hull moves silently, and so
 * does a departed member's or a Client's.
 */
export async function deleteBerth(input: { organizationId: string; actorId: number; berthId: unknown; expectedHulls: unknown }): Promise<{ berthId: number; hullsUnplaced: number }> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('deleteBerth: organizationId is required');
    const berth = await loadBerth(organizationId, input.actorId, input.berthId);
    const [atBerth, clientRoleId] = await Promise.all([readBerthHulls(organizationId, berth.id), requireClientRoleId(organizationId)]);
    const counted = atBerth.filter((r) => countsAsBerthOccupant(r, clientRoleId));
    const n = counted.length;
    if (input.expectedHulls !== n) {
        throw new RenderableDenial(BERTH_WORDS.stale(n), { auditEvent: 'fleet.berth.stale_count', clientCode: 'STALE_COUNT', httpStatus: 409, data: { hulls: n }, fields: { organizationId, berthId: berth.id } });
    }
    const { data: gone, error } = await supabase.from('fleet_berths').delete().eq('id', berth.id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete the berth' });
    // Deleted a moment ago by another manager: answered as a missing berth is, so its hulls' lines and notices are written
    // once, by that delete.
    if (!Array.isArray(gone) || gone.length === 0) {
        throw new SecurityDenial(BERTH_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: input.actorId, berthId: berth.id } });
    }
    void recordHullEvents(organizationId, counted.map((r) => ({ userShipId: r.id, kind: 'berth' as const, from: berth.name, to: 'Somewhere else', actorId: input.actorId })));
    for (const r of counted) {
        if (!r.org_owned && r.user_id !== input.actorId) void notifyHullChanged(organizationId, { ownerId: r.user_id, userShipId: r.id, hullLabel: hullLabelOf(r), change: 'berth' });
    }
    emit(organizationId, berth.id);
    return { berthId: berth.id, hullsUnplaced: n };
}

/**
 * The berths view (fleet_berths subset): every berth with its occupancy (berthOccupancy's rule — the number a delete
 * confirms), and how many counted hulls have no berth. Each block is ok or unavailable: a berth list whose occupancy
 * could not be read is not shown as if every berth were empty.
 */
export async function readBerths(organizationId: string): Promise<FleetBerthsView> {
    if (!organizationId) throw new Error('readBerths: organizationId is required');
    const out: FleetBerthsView = { berths: { status: 'unavailable' }, unplaced: { status: 'unavailable' } };
    let berthRows: BerthRow[] | null = null;
    try {
        const { data, error } = await supabase.from('fleet_berths').select(`${BERTH_COLS}, ${BERTH_SITE_EMBED}`).eq('organization_id', organizationId)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(BERTHS_PER_ORG_MAX);
        if (error) throw error;
        berthRows = (data ?? []) as BerthRow[];
    } catch { /* unavailable */ }
    try {
        const { byBerth: occupancy, largest, unplaced } = await berthOccupancy(organizationId);
        out.unplaced = { status: 'ok', count: unplaced };
        if (berthRows) {
            const views: FleetBerthView[] = berthRows.map((b) => ({
                id: b.id, name: b.name, platformLocationId: b.platform_location_id ?? null, site: berthSiteOf(b.site),
                maxSize: isHullSize(b.max_size) ? b.max_size : 'capital', capacity: b.capacity, storageOnly: !!b.storage_only,
                sortOrder: b.sort_order, occupants: occupancy.get(b.id) ?? 0, largestHeld: largest.get(b.id) ?? null,
            }));
            out.berths = { status: 'ok', rows: views };
        }
    } catch { /* hulls unavailable: the berths list without occupancy is not shown as if empty */ }
    return out;
}
