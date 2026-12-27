/**
 * Decision 16 (a retired hull never counts) at the retire: the hull off every element of this org's operations not yet
 * Concluded that still names one of its bookings, whatever the booking (an operation's own or a loan's hold) and wherever it
 * came from (a loan returned after go-live keeps its element on the released hold, decision 15; an own hold released from
 * Fleet after go-live keeps its element too). 041's guard counts a hold released after go-live, so without this a hull
 * retired before the close was recorded in `closed_hulls`, paid a hull allowance and written "flown". Its own module,
 * importing only the db core, as fleetDiagramClear.ts is (the register does not drag the operations graph).
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { closedHullsOf } from '../operations/splitBasis.js';

export const ELEMENTS_CLEAR_WORDS = "Couldn't remove the ship from its operations. Try again.";

/** A page of bookings or elements (PostgREST cuts a response at 1,000 rows: each listing is read a page at a time by id). */
const PAGE = 1000;
/** Booking ids in one `in` filter. */
const CHUNK = 200;
/** Pages a listing may take before it is called endless, failing closed (100,000 rows: far past any hull's life). */
const MAX_PAGES = 100;

/**
 * Its bookings a close can count (held, or released) are read in this org, a page at a time by id; the elements naming them,
 * by id; the operations those elements belong to, in this org, keeping only those not Concluded (a Concluded operation's
 * record is already written, and its elements keep the hull for its debrief). Each element of those operations still naming
 * one of the bookings is emptied (the write re-checks the booking, so an element moved to another hull meanwhile keeps it);
 * an element of another org's operation is never counted by the guard (its hull is not that org's) and is left alone. Each
 * operation changed is told (`operation_update`, id only). A close that lands between the status read and the write is
 * read again after it: an operation now Concluded whose record (`closed_hulls`) holds this hull gets its element back, so
 * it keeps the hull it recorded. A failed read or write throws, so the retire fails closed. Returns the elements emptied.
 */
export async function clearHullFromElements(organizationId: string, userShipId: number): Promise<number> {
    if (!organizationId) throw new Error('clearHullFromElements: organizationId is required');
    const bookingIds: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error(ELEMENTS_CLEAR_WORDS);
        let q = supabase.from('fleet_bookings').select('id')
            .eq('organization_id', organizationId).eq('user_ship_id', userShipId).in('state', ['held', 'released']);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: ELEMENTS_CLEAR_WORDS });
        const rows = (data ?? []) as Array<{ id: string }>;
        bookingIds.push(...rows.map((r) => r.id));
        if (rows.length < PAGE) break;
        cursor = rows[rows.length - 1].id;
    }
    let emptied = 0;
    const told = new Set<string>();
    for (let i = 0; i < bookingIds.length; i += CHUNK) {
        const chunk = bookingIds.slice(i, i + CHUNK);
        const opIds = new Set<string>();
        const bookingOf = new Map<number, string>();
        let after: number | null = null;
        for (let page = 0; ; page++) {
            if (page >= MAX_PAGES) throw new Error(ELEMENTS_CLEAR_WORDS);
            let q = supabase.from('operation_ship_slots').select('id, operation_id, fleet_booking_id').in('fleet_booking_id', chunk);
            if (after !== null) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
            handleSupabaseError({ error, message: ELEMENTS_CLEAR_WORDS });
            const rows = (data ?? []) as Array<{ id: number; operation_id: string; fleet_booking_id: string }>;
            for (const r of rows) {
                opIds.add(String(r.operation_id).toLowerCase());
                bookingOf.set(r.id, r.fleet_booking_id);
            }
            if (rows.length < PAGE) break;
            after = rows[rows.length - 1].id;
        }
        const ids = [...opIds];
        for (let j = 0; j < ids.length; j += CHUNK) {
            const opChunk = ids.slice(j, j + CHUNK);
            const { data: ops, error: opsErr } = await supabase.from('operations').select('id, status')
                .eq('organization_id', organizationId).in('id', opChunk).order('id', { ascending: true }).limit(opChunk.length);
            handleSupabaseError({ error: opsErr, message: ELEMENTS_CLEAR_WORDS });
            const open = ((ops ?? []) as Array<{ id: string; status: string | null }>)
                .filter((o) => o.status !== 'Concluded').map((o) => String(o.id).toLowerCase());
            if (open.length === 0) continue;
            const { data: cleared, error: clearErr } = await supabase.from('operation_ship_slots')
                .update({ fleet_booking_id: null, updated_at: new Date().toISOString() })
                .in('operation_id', open).in('fleet_booking_id', chunk)
                .select('id, operation_id');
            handleSupabaseError({ error: clearErr, message: ELEMENTS_CLEAR_WORDS });
            const rows = ((cleared ?? []) as Array<{ id: number; operation_id: string }>).map((r) => ({ id: r.id, op: String(r.operation_id).toLowerCase() }));
            const kept = await closedSinceRead(organizationId, userShipId, [...new Set(rows.map((r) => r.op))]);
            for (const r of rows) {
                if (kept.has(r.op)) {
                    const { error: backErr } = await supabase.from('operation_ship_slots').update({ fleet_booking_id: bookingOf.get(r.id) ?? null })
                        .eq('id', r.id).eq('operation_id', r.op).is('fleet_booking_id', null);
                    handleSupabaseError({ error: backErr, message: ELEMENTS_CLEAR_WORDS });
                    continue;
                }
                emptied += 1;
                told.add(r.op);
            }
        }
    }
    // By its id only where the operation is open (lib/db/opSignal.ts reads it first, so the signal is waited for).
    await Promise.all([...told].map((operationId) => broadcastToOrg(organizationId, 'operation_update', { operationId })));
    return emptied;
}

/** Of these operations, the ones now Concluded whose record holds this hull (a close landed between the read and the write). */
async function closedSinceRead(organizationId: string, userShipId: number, opIds: string[]): Promise<Set<string>> {
    const kept = new Set<string>();
    if (opIds.length === 0) return kept;
    const { data, error } = await supabase.from('operations').select('id, status, closed_hulls')
        .eq('organization_id', organizationId).in('id', opIds).order('id', { ascending: true }).limit(opIds.length);
    handleSupabaseError({ error, message: ELEMENTS_CLEAR_WORDS });
    for (const o of (data ?? []) as Array<{ id: string; status: string | null; closed_hulls: unknown }>) {
        if (o.status === 'Concluded' && (closedHullsOf(o.closed_hulls) ?? []).some((c) => c.ship_id === userShipId)) kept.add(String(o.id).toLowerCase());
    }
    return kept;
}
