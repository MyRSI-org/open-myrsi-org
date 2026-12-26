// One ledger reading.
//
// Three keyset reads merged by instant: kit movements (qm:manage), commodity movements (warehouse:view) and delivered
// crafts (blueprint:manage), each only while its module is on. The first page is the last 30 days (`windowDays`, said
// on the screen); "Show older" passes the cursor. The cursor is (instant, row key): an era start writes hundreds of
// movements at ONE instant, so an instant-only cursor would skip rows. A row's key is `<kind>:<id>` with numeric ids
// zero-padded, so the key order is the id order within a kind. A failed read throws, never a short page.

import { supabase, handleSupabaseError, isModuleOn } from './common.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { LogisticsMovementKind, LogisticsMovementRow, LogisticsMovementsPage } from '../../types.js';

export const MOVEMENTS_WINDOW_DAYS = 30;
export const MOVEMENTS_PAGE = 50;
const KINDS: readonly LogisticsMovementKind[] = ['kit', 'commodity', 'craft'];
const KIND_PERMISSION: Readonly<Record<LogisticsMovementKind, string>> = { kit: 'qm:manage', commodity: 'warehouse:view', craft: 'blueprint:manage' };
const KIND_MODULE: Readonly<Record<LogisticsMovementKind, string>> = { kit: 'quartermaster', commodity: 'warehouse', craft: 'blueprints' };
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const KEY_RE = /^(kit|commodity|craft):([0-9a-f-]{1,36})$/;

/** The kinds this viewer may read in this org: its permission, and its module on. */
export async function readableMovementKinds(organizationId: string, permissions: readonly string[] | null | undefined): Promise<LogisticsMovementKind[]> {
    const out: LogisticsMovementKind[] = [];
    for (const k of KINDS) {
        if (permissionSatisfied(permissions, KIND_PERMISSION[k]) && await isModuleOn(organizationId, KIND_MODULE[k])) out.push(k);
    }
    return out;
}

/** `kinds` as sent ("kit,commodity"), narrowed to the readable ones; absent = all readable. */
export function landKinds(raw: unknown, readable: readonly LogisticsMovementKind[]): LogisticsMovementKind[] {
    if (typeof raw !== 'string' || raw.trim() === '') return [...readable];
    const asked = new Set(raw.split(',').map((s) => s.trim()));
    return readable.filter((k) => asked.has(k));
}

export interface MovementsCursor { before: string; key: string }

/** The cursor as sent, null for the first page, or undefined when it is malformed (the handler answers 400). */
export function landMovementsCursor(before: unknown, key: unknown): MovementsCursor | null | undefined {
    if ((before === undefined || before === null || before === '') && (key === undefined || key === null || key === '')) return null;
    if (typeof before !== 'string' || !ISO_RE.test(before) || !Number.isFinite(Date.parse(before))) return undefined;
    if (typeof key !== 'string' || !KEY_RE.test(key)) return undefined;
    return { before, key };
}

const pad = (id: unknown): string => (typeof id === 'number' || /^\d+$/.test(String(id)) ? String(id).padStart(19, '0') : String(id).toLowerCase());
const rawId = (key: string): string => {
    const id = key.slice(key.indexOf(':') + 1);
    return /^\d+$/.test(id) ? id.replace(/^0+(?=\d)/, '') : id;
};
/** Sorts below every row at its instant (commodity is the lowest kind name; the nil uuid the lowest id). */
const LOWEST_KEY = 'commodity:00000000-0000-0000-0000-000000000000';

type Named = { id: number; name: string } | null;
const named = (u: unknown): Named => {
    const r = u as { id?: number; name?: string } | null;
    return r && typeof r.id === 'number' ? { id: r.id, name: r.name ?? 'Member' } : null;
};

// The cursor as a filter on ONE kind's read. Rows sort by (instant desc, key desc). At the cursor's instant, a kind
// whose name sorts below the cursor's kind comes wholly after it, one above wholly before; the same kind continues
// below the cursor's id.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a PostgREST builder of any table
function afterCursor(q: any, col: string, kind: LogisticsMovementKind, cursor: MovementsCursor | null, upper: string): any {
    if (!cursor) return q.lt(col, upper);
    const ck = cursor.key.slice(0, cursor.key.indexOf(':'));
    if (kind < ck) return q.lte(col, cursor.before);
    if (kind > ck) return q.lt(col, cursor.before);
    return q.or(`${col}.lt.${cursor.before},and(${col}.eq.${cursor.before},id.lt.${rawId(cursor.key)})`);
}

async function kitRows(organizationId: string, cursor: MovementsCursor | null, upper: string, lower: string | null): Promise<LogisticsMovementRow[]> {
    let q = supabase.from('quartermaster_inventory_movements')
        .select('id, created_at, reason, delta, era_id, actor:users!quartermaster_inventory_movements_actor_user_id_fkey(id, name), inventory:quartermaster_inventory(custom_name, condition, catalog:quartermaster_catalog(name), location:quartermaster_locations(id, name)), issuance:quartermaster_issuances!qm_movements_related_issuance_fk(issued_to:users!quartermaster_issuances_issued_to_user_id_fkey(id, name))')
        .eq('organization_id', organizationId);
    q = afterCursor(q, 'created_at', 'kit', cursor, upper);
    if (lower) q = q.gte('created_at', lower);
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MOVEMENTS_PAGE + 1);
    handleSupabaseError({ error, message: 'Failed to load the kit movements' });
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((r) => {
        const inv = r.inventory as { custom_name?: string | null; condition?: string | null; catalog?: { name?: string } | null; location?: { id: number; name: string } | null } | null;
        // The member the kit went to or came back from (an issue or a return names its issuance).
        const issuance = r.issuance as { issued_to?: unknown } | null;
        return {
            kind: 'kit' as const, id: `kit:${pad(r.id)}`, at: String(r.created_at), reason: String(r.reason), delta: Number(r.delta),
            itemName: inv?.catalog?.name ?? inv?.custom_name ?? 'Item', unit: null,
            actor: named(r.actor), party: named(issuance?.issued_to ?? null), place: inv?.location ? { id: inv.location.id, name: inv.location.name } : null,
            eraId: r.era_id === null || r.era_id === undefined ? null : Number(r.era_id),
            // The line's condition, so a move that changed it (068) reads as that, never a place to itself.
            condition: typeof inv?.condition === 'string' ? inv.condition : null,
        };
    });
}

async function commodityRows(organizationId: string, cursor: MovementsCursor | null, upper: string, lower: string | null): Promise<LogisticsMovementRow[]> {
    let q = supabase.from('warehouse_movements')
        .select('id, created_at, reason, delta, era_id, stock_id, notes, related_request_id, related_contract_id, actor:users!warehouse_movements_actor_user_id_fkey(id, name), stock:warehouse_stock(catalog:warehouse_catalog(name, unit, quality_label), location:quartermaster_locations(id, name))')
        .eq('organization_id', organizationId);
    q = afterCursor(q, 'created_at', 'commodity', cursor, upper);
    if (lower) q = q.gte('created_at', lower);
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MOVEMENTS_PAGE + 1);
    handleSupabaseError({ error, message: 'Failed to load the stock movements' });
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((r) => {
        const st = r.stock as { catalog?: { name?: string; unit?: string; quality_label?: string | null } | null; location?: { id: number; name: string } | null } | null;
        return {
            kind: 'commodity' as const, id: `commodity:${pad(r.id)}`, at: String(r.created_at), reason: String(r.reason), delta: Number(r.delta),
            itemName: st?.catalog?.name ?? 'Commodity', unit: st?.catalog?.unit ?? null,
            actor: named(r.actor), party: null, place: st?.location ? { id: st.location.id, name: st.location.name } : null,
            eraId: r.era_id === null || r.era_id === undefined ? null : Number(r.era_id),
            // What Warehouse › Movements showed (its line, quality, note and source), on the same gate.
            lineId: r.stock_id === null || r.stock_id === undefined ? null : Number(r.stock_id),
            quality: st?.catalog?.quality_label ?? null,
            note: typeof r.notes === 'string' && r.notes.trim() !== '' ? r.notes : null,
            source: r.related_contract_id ? 'contract' as const : r.related_request_id ? 'request' as const : null,
        };
    });
}

async function craftRows(organizationId: string, cursor: MovementsCursor | null, upper: string, lower: string | null): Promise<LogisticsMovementRow[]> {
    let q = supabase.from('blueprint_requests')
        .select('id, delivered_at, item_name, quantity, crafter:users!blueprint_requests_crafter_id_fkey(id, name), requester:users!blueprint_requests_requester_id_fkey(id, name)')
        .eq('organization_id', organizationId).not('delivered_at', 'is', null);
    q = afterCursor(q, 'delivered_at', 'craft', cursor, upper);
    if (lower) q = q.gte('delivered_at', lower);
    const { data, error } = await q.order('delivered_at', { ascending: false }).order('id', { ascending: false }).limit(MOVEMENTS_PAGE + 1);
    handleSupabaseError({ error, message: 'Failed to load the crafts' });
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((r) => ({
        kind: 'craft' as const, id: `craft:${pad(r.id)}`, at: String(r.delivered_at), reason: 'delivered', delta: Number(r.quantity ?? 0),
        itemName: String(r.item_name ?? 'Item'), unit: null,
        actor: named(r.crafter), party: named(r.requester), place: null, eraId: null,
    }));
}

const instantOrder = (a: LogisticsMovementRow, b: LogisticsMovementRow): number => {
    const ta = Date.parse(a.at), tb = Date.parse(b.at);
    if (ta !== tb) return tb - ta;
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

/**
 * One page of the ledger, newest first: the first page (no cursor) is bounded below by the 30-day window; a cursor
 * page reads strictly after the cursor with no floor. `next` is null only when no read was cut and no window bounded it.
 */
export async function readMovements(
    organizationId: string,
    kinds: readonly LogisticsMovementKind[],
    cursor: MovementsCursor | null,
): Promise<LogisticsMovementsPage> {
    if (!organizationId) throw new Error('readMovements: organizationId is required');
    const upper = new Date(Date.now() + 1000).toISOString();
    const lower = cursor ? null : new Date(Date.now() - MOVEMENTS_WINDOW_DAYS * 86_400_000).toISOString();
    const reads = await Promise.all(kinds.map((k) =>
        k === 'kit' ? kitRows(organizationId, cursor, upper, lower)
            : k === 'commodity' ? commodityRows(organizationId, cursor, upper, lower)
                : craftRows(organizationId, cursor, upper, lower)));
    const cut = reads.some((r) => r.length > MOVEMENTS_PAGE);
    const merged = reads.flat().sort(instantOrder);
    const rows = merged.slice(0, MOVEMENTS_PAGE);
    const last = rows[rows.length - 1];
    let next: LogisticsMovementsPage['next'] = null;
    if (cut || merged.length > MOVEMENTS_PAGE) next = last ? { before: last.at, key: last.id } : null;
    else if (lower) next = last ? { before: last.at, key: last.id } : { before: lower, key: LOWEST_KEY };
    return { rows, next, windowDays: MOVEMENTS_WINDOW_DAYS, kinds: [...kinds] };
}
