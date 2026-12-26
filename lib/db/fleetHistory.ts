/**
 * A hull's signed history.
 *
 * recordHullEvents writes one line a change, after the change itself landed. The change is already saved, and a
 * history line that could not be written is logged, never a failed act. Only the owner and fleet staff read it
 * (through the hull record's gate).
 */
import { supabase } from './common.js';
import { log as baseLog } from '../log.js';
import { eventLabel, HULL_HISTORY_PAGE, isHullEventKind, type HullEventKind } from '../fleet/history.js';

const log = baseLog.child({ module: 'db.fleetHistory' });

export interface HullEventInput {
    userShipId: number;
    kind: HullEventKind;
    from?: string | null;
    to?: string | null;
    actorId: number | null;
    operationId?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Write the lines (one insert). Never throws; returns how many were written. */
export async function recordHullEvents(organizationId: string, events: readonly HullEventInput[]): Promise<number> {
    if (!organizationId) { log.warn('hull history: no org'); return 0; }
    const rows = events.filter((e) => Number.isInteger(e.userShipId) && e.userShipId > 0 && isHullEventKind(e.kind)).map((e) => ({
        organization_id: organizationId,
        user_ship_id: e.userShipId,
        kind: e.kind,
        from_label: eventLabel(e.from ?? null),
        to_label: eventLabel(e.to ?? null),
        actor_id: Number.isInteger(e.actorId) && (e.actorId as number) > 0 ? e.actorId : null,
        operation_id: typeof e.operationId === 'string' && UUID_RE.test(e.operationId) ? e.operationId : null,
    }));
    if (rows.length === 0) return 0;
    try {
        const { error } = await supabase.from('fleet_hull_events').insert(rows);
        if (error) { log.warn('hull history: lines not written', { organizationId, code: error.code, lines: rows.length }); return 0; }
        return rows.length;
    } catch (e) {
        log.warn('hull history: lines not written', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return 0;
    }
}

export interface HullEventRow {
    id: number;
    kind: string;
    from_label: string | null;
    to_label: string | null;
    actor_id: number | null;
    operation_id: string | null;
    created_at: string;
}

/**
 * One page of a hull's history, newest first, strictly older than the cursor (`before` + `beforeId`, the keyset).
 * `next` is null only when the page holds the rest. Throws on a failed read (the caller says `unavailable`).
 */
export async function readHullHistory(organizationId: string, userShipId: number, cursor: { before: string; beforeId: number } | null)
    : Promise<{ rows: HullEventRow[]; next: { before: string; beforeId: number } | null }> {
    if (!organizationId) throw new Error('readHullHistory: organizationId is required');
    let q = supabase.from('fleet_hull_events')
        .select('id, kind, from_label, to_label, actor_id, operation_id, created_at')
        .eq('organization_id', organizationId)
        .eq('user_ship_id', userShipId);
    if (cursor) q = q.or(`created_at.lt.${cursor.before},and(created_at.eq.${cursor.before},id.lt.${cursor.beforeId})`);
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(HULL_HISTORY_PAGE + 1);
    if (error) throw error;
    const all = (data ?? []) as HullEventRow[];
    const rows = all.slice(0, HULL_HISTORY_PAGE);
    const last = rows[rows.length - 1];
    return { rows, next: all.length > HULL_HISTORY_PAGE && last ? { before: last.created_at, beforeId: last.id } : null };
}

/**
 * A history cursor off the wire: an ISO instant and a positive id. Null when either is not one. The instant is put in
 * UTC (`Z`, no `+` to lose in a URL) KEEPING its fraction to the microsecond: created_at is stored to the microsecond,
 * and a cursor cut to milliseconds sorts before the row it names, so the keyset skipped every line written in the same
 * millisecond as a page's last (the second line of a two-line write among them).
 */
export function hullHistoryCursorOf(before: unknown, beforeId: unknown): { before: string; beforeId: number } | null {
    if (typeof before !== 'string' || before.length > 40 || !Number.isFinite(Date.parse(before))) return null;
    const shape = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:?\d{2})$/.exec(before);
    if (!shape) return null;
    const id = typeof beforeId === 'string' && /^[1-9]\d{0,17}$/.test(beforeId) ? Number(beforeId) : (typeof beforeId === 'number' ? beforeId : NaN);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    // The whole seconds from the parsed instant (an offset moves whole minutes), the fraction exactly as it came.
    const seconds = new Date(Date.parse(before)).toISOString().slice(0, 19);
    return { before: `${seconds}.${(shape[1] ?? '').padEnd(6, '0')}Z`, beforeId: id };
}
