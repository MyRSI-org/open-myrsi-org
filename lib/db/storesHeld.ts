// What the org's places hold, summed per item. A linkage reads across a boundary and never writes across one: items and counts go out, no
// member, no issuance, no line id. Every read here is exact (lib/db/exactReads.ts) and a failed or over-cap read throws: a sum over a cut
// list is a guess, and each caller turns the throw into Unavailable.

import { supabase, moduleSwitchOf, handleSupabaseError } from './common.js';
import { chunksOf, readExactly } from './exactReads.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { log as baseLog } from '../log.js';
import type { FleetHullRecordView, StoreHeldLine } from '../../types.js';

const log = baseLog.child({ module: 'db.storesHeld' });

/** The most lines one answer names; the rest are counted (`more`), biggest first. */
export const STORE_HELD_LINES = 20;
/** The stock lines one sum reads. Past it the read is refused, never a part. */
const HELD_ROWS_MAX = 2_000;
/** The places one sum reads (one `in` list: at most IN_LIST_CHUNK). Past it the read is refused, never a part. */
const HELD_PLACES_MAX = 100;

/** A read of places for a sum, or the throw: it asks for one more than it may hold, so a cut list is never summed as if whole. */
export async function placesForSum(read: (limit: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<number[]> {
    const { data, error } = await read(HELD_PLACES_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to load the places' });
    const ids = ((data ?? []) as Array<{ id: number }>).map((r) => Number(r.id));
    if (ids.length > HELD_PLACES_MAX) throw new Error(`more than ${HELD_PLACES_MAX} places for one sum`);
    return ids;
}

export interface HeldLines { lines: StoreHeldLine[]; more: number }

function summed(rows: ReadonlyArray<{ key: string; name: string; quantity: number; unit: string | null }>): HeldLines {
    const byKey = new Map<string, StoreHeldLine>();
    for (const r of rows) {
        if (!(r.quantity > 0)) continue;
        const line = byKey.get(r.key);
        if (line) line.quantity += r.quantity;
        else byKey.set(r.key, { name: r.name, quantity: r.quantity, unit: r.unit });
    }
    const all = [...byKey.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
    return { lines: all.slice(0, STORE_HELD_LINES), more: Math.max(0, all.length - STORE_HELD_LINES) };
}

/** Kit on hand at these places, archived lines out. Throws on a failed or over-cap read. */
export async function kitHeldAt(organizationId: string, placeIds: readonly number[]): Promise<HeldLines> {
    if (!organizationId) throw new Error('kitHeldAt: organizationId is required');
    if (placeIds.length === 0) return { lines: [], more: 0 };
    const places = [...placeIds];
    const rows = await readExactly<{ catalog_id: number | null; custom_name: string | null; quantity_on_hand: number | null }>('the kit at the place', HELD_ROWS_MAX,
        () => supabase.from('v_qm_inventory_with_qty').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('location_id', places).eq('is_archived', false),
        (from, to) => supabase.from('v_qm_inventory_with_qty').select('catalog_id, custom_name, quantity_on_hand')
            .eq('organization_id', organizationId).in('location_id', places).eq('is_archived', false)
            .order('id', { ascending: true }).range(from, to));
    const names = new Map<number, string>();
    const catalogIds = [...new Set(rows.map((r) => r.catalog_id).filter((x): x is number => x !== null))];
    for (const chunk of chunksOf(catalogIds)) {
        const { data, error } = await supabase.from('quartermaster_catalog').select('id, name')
            .in('id', chunk).or(`organization_id.is.null,organization_id.eq.${organizationId}`).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to load the catalogue' });
        for (const c of (data ?? []) as Array<{ id: number; name: string }>) names.set(Number(c.id), c.name);
    }
    return summed(rows.map((r) => {
        const catalogName = r.catalog_id === null ? undefined : names.get(Number(r.catalog_id));
        const name = catalogName ?? r.custom_name ?? 'An item';
        return { key: catalogName ? `c:${r.catalog_id}` : `n:${name}`, name, quantity: Number(r.quantity_on_hand ?? 0), unit: null };
    }));
}

/** Commodities on hand at these places, archived catalogue lines out. Throws on a failed or over-cap read. */
export async function commodityHeldAt(organizationId: string, placeIds: readonly number[]): Promise<HeldLines> {
    if (!organizationId) throw new Error('commodityHeldAt: organizationId is required');
    if (placeIds.length === 0) return { lines: [], more: 0 };
    const places = [...placeIds];
    const rows = await readExactly<{ catalog_id: number | null; quantity_on_hand: number | null }>('the stock at the place', HELD_ROWS_MAX,
        () => supabase.from('v_warehouse_stock_with_qty').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('location_id', places),
        (from, to) => supabase.from('v_warehouse_stock_with_qty').select('catalog_id, quantity_on_hand')
            .eq('organization_id', organizationId).in('location_id', places)
            .order('id', { ascending: true }).range(from, to));
    const catalog = new Map<number, { name: string; unit: string | null; archived: boolean }>();
    const catalogIds = [...new Set(rows.map((r) => r.catalog_id).filter((x): x is number => x !== null))];
    for (const chunk of chunksOf(catalogIds)) {
        const { data, error } = await supabase.from('warehouse_catalog').select('id, name, unit, archived_at')
            .eq('organization_id', organizationId).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to load the commodities' });
        for (const c of (data ?? []) as Array<{ id: number; name: string; unit: string | null; archived_at: string | null }>) {
            catalog.set(Number(c.id), { name: c.name, unit: c.unit, archived: !!c.archived_at });
        }
    }
    return summed(rows.flatMap((r) => {
        const line = r.catalog_id === null ? undefined : catalog.get(Number(r.catalog_id));
        if (!line || line.archived) return [];
        return [{ key: `c:${r.catalog_id}`, name: line.name, quantity: Number(r.quantity_on_hand ?? 0), unit: line.unit ?? null }];
    }));
}

/**
 * The places of this org that name this hull, archived ones out. A failed read throws.
 */
function placesNamingHull(organizationId: string, userShipId: number): Promise<number[]> {
    return placesForSum((limit) => supabase.from('quartermaster_locations').select('id')
        .eq('organization_id', organizationId).eq('user_ship_id', userShipId).is('archived_at', null)
        .order('id', { ascending: true }).limit(limit));
}

/**
 * `aboard` on the hull's record and the lend sheet: absent (undefined) without qm:view or with Quartermaster off, so nothing names a store
 * the viewer cannot read; Unavailable when the read, or the switch itself, could not be read. Called after the record's own gate has
 * decided the viewer may open this hull. Never throws.
 */
export async function readHullAboard(organizationId: string, userShipId: number, viewer: { permissions?: readonly string[] | null }): Promise<FleetHullRecordView['aboard']> {
    if (!permissionSatisfied(viewer.permissions, 'qm:view')) return undefined;
    try {
        const on = await moduleSwitchOf(organizationId, 'quartermaster');
        if (on === false) return undefined;
        if (on === null) return { status: 'unavailable' };
        const places = await placesNamingHull(organizationId, userShipId);
        const held = await kitHeldAt(organizationId, places);
        return { status: 'ok', places: places.length, lines: held.lines, more: held.more };
    } catch (err) {
        log.warn('a hull\'s kit aboard could not be read', { organizationId, userShipId, err });
        return { status: 'unavailable' };
    }
}
