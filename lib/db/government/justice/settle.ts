// A judgment's owed Government action whose subject already moved. An owed unseat whose seat has ended, an owed revoke whose
// order was revoked or ran out, an owed void whose election was voided: the thing the desk was asked to do has happened by
// another path, so the row is answered `done` by the system with the words of what happened, its desk's notice closes
// (`system:settled`), and the judgment's case concludes once its last row is settled. Claim-first on the row's `owed` state,
// so two replicas settle a row once and only the winner answers for it. The safety net behind the writers' own hooks: the
// seat-end sites (resign, the term clock, certify) call it for the members whose seats they ended, and the clock for the
// whole org, 50 rows a tick. A People Ops case's owed unseat (source `hr_case`; the only one of these kinds a case may owe)
// settles the same way.

import { supabase } from '../../common.js';
import { liveSeatFilter, log } from '../internal.js';
import { resolveSanctionOwed } from '../../sanctionNotices.js';
import type { SanctionKind } from '../../../sanctions.js';
import { concludeIfSettled } from './effects.js';
import { applyDue, type DuePredicate } from '../dueProbe.js';

/** What the row's answer says happened (the tracker prints it as the line's answer). */
export const SUBJECT_MOVED_WORDS = Object.freeze({
    seat_removal: 'The seat had already ended.',
    order_revoke: 'The order was no longer in force.',
    election_void: 'The election had already been voided.',
});
type MovedKind = keyof typeof SUBJECT_MOVED_WORDS;
const MOVED_KINDS = Object.keys(SUBJECT_MOVED_WORDS) as MovedKind[];

/** A judgment's rows, and a People Ops case's: COURT_ONLY_SANCTION_KINDS keeps a case to seat_removal of these kinds. */
const SETTLED_SOURCES = ['judgment', 'hr_case'];

/** An owed row the settle may answer: a judgment's or a People Ops case's, still owed (both paths). */
const OWED_SETTLEABLE: DuePredicate = [{ col: 'source', op: 'in', val: SETTLED_SOURCES }, { col: 'state', op: 'eq', val: 'owed' }];

/**
 * The clock's settle scan (no members named): every owed row of a kind whose subject can move. ONE definition, put on the
 * scan and on the court slice's sanction_actions probe (./clock.ts, ../dueProbe.ts).
 */
export const SETTLE_MOVED_DUE: DuePredicate = [...OWED_SETTLEABLE, { col: 'kind', op: 'in', val: MOVED_KINDS }];

/** At most this many owed rows are looked at per call (the clock's tick; a seat-end names a handful). */
export const SETTLE_BATCH = 50;

const ORDER_GONE = new Set(['revoked', 'expired']);
const ELECTION_GONE = new Set(['Void']);

interface OwedRow { id: string; kind: MovedKind; params: Record<string, unknown> | null; judgment_id: string | null; holder_id: number | null; order_id: string | null; election_id: number | null }

/** The ids of `ids` whose record has moved, by kind. Throws on a failed read. */
async function movedSubjects(organizationId: string, rows: readonly OwedRow[], nowIso: string): Promise<Set<string>> {
    const moved = new Set<string>();
    const holders = [...new Set(rows.filter((r) => r.kind === 'seat_removal' && typeof r.holder_id === 'number').map((r) => r.holder_id as number))];
    if (holders.length > 0) {
        const { data, error } = await liveSeatFilter(supabase.from('government_position_holders').select('id')
            .eq('organization_id', organizationId).in('id', holders).limit(holders.length), nowIso);
        if (error) throw new Error(`movedSubjects: ${error.code ?? 'read failed'}`);
        const live = new Set(((data ?? []) as Array<{ id: number }>).map((h) => h.id));
        for (const r of rows) if (r.kind === 'seat_removal' && typeof r.holder_id === 'number' && !live.has(r.holder_id)) moved.add(r.id);
    }
    const orders = [...new Set(rows.filter((r) => r.kind === 'order_revoke' && typeof r.order_id === 'string').map((r) => r.order_id as string))];
    if (orders.length > 0) {
        const { data, error } = await supabase.from('government_orders').select('id, status')
            .eq('organization_id', organizationId).in('id', orders).limit(orders.length);
        if (error) throw new Error(`movedSubjects: ${error.code ?? 'read failed'}`);
        const gone = new Set(((data ?? []) as Array<{ id: string; status: string }>).filter((o) => ORDER_GONE.has(o.status)).map((o) => o.id));
        for (const r of rows) if (r.kind === 'order_revoke' && typeof r.order_id === 'string' && gone.has(r.order_id)) moved.add(r.id);
    }
    const elections = [...new Set(rows.filter((r) => r.kind === 'election_void' && typeof r.election_id === 'number').map((r) => r.election_id as number))];
    if (elections.length > 0) {
        const { data, error } = await supabase.from('government_elections').select('id, status')
            .eq('organization_id', organizationId).in('id', elections).limit(elections.length);
        if (error) throw new Error(`movedSubjects: ${error.code ?? 'read failed'}`);
        const gone = new Set(((data ?? []) as Array<{ id: number; status: string }>).filter((e) => ELECTION_GONE.has(e.status)).map((e) => e.id));
        for (const r of rows) if (r.kind === 'election_void' && typeof r.election_id === 'number' && gone.has(r.election_id)) moved.add(r.id);
    }
    return moved;
}

export interface SettleOptions {
    /** Only the owed unseats of these members' seats (a seat-end site). Absent: every moved row of the org (the clock). */
    memberIds?: readonly number[];
    now?: Date;
}

/**
 * Settle the owed rows whose subject moved. Answers the ids THIS call settled (claim-first). Throws on a failed read or
 * claim (the clock logs a failed slice; the seat-end sites call settleSeatActionsOf, which never throws).
 */
export async function settleMovedActions(organizationId: string, opts: SettleOptions = {}): Promise<string[]> {
    if (!organizationId) throw new Error('settleMovedActions: organizationId is required');
    const nowIso = (opts.now ?? new Date()).toISOString();
    let q = supabase.from('sanction_actions')
        .select('id, kind, params, judgment_id, holder_id, order_id, election_id')
        .eq('organization_id', organizationId);
    if (opts.memberIds !== undefined) {
        const ids = [...new Set(opts.memberIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
        if (ids.length === 0) return [];
        q = applyDue(q, OWED_SETTLEABLE).eq('kind', 'seat_removal').in('target_user_id', ids);
    } else {
        q = applyDue(q, SETTLE_MOVED_DUE);
    }
    const { data, error } = await q.order('id', { ascending: true }).limit(SETTLE_BATCH);
    if (error) throw new Error(`settleMovedActions: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as OwedRow[];
    if (rows.length === 0) return [];
    const moved = await movedSubjects(organizationId, rows, nowIso);
    const settled: string[] = [];
    const judgments = new Set<string>();
    for (const row of rows) {
        if (!moved.has(row.id)) continue;
        const { data: won, error: claimError } = await supabase.from('sanction_actions')
            .update({ state: 'done', answered_at: nowIso, answered_reason: SUBJECT_MOVED_WORDS[row.kind], updated_at: nowIso })
            .eq('organization_id', organizationId).eq('id', row.id).eq('state', 'owed')
            .select('id');
        if (claimError) throw new Error(`settleMovedActions: ${claimError.code ?? 'write failed'}`);
        if (((won ?? []) as unknown[]).length === 0) continue;
        settled.push(row.id);
        try {
            await resolveSanctionOwed(organizationId, { id: row.id, kind: row.kind as SanctionKind, params: row.params }, { by: 'system', reason: 'settled' });
        } catch (err) {
            log.warn("justice: a settled row's desk notice was not closed", { organizationId, sanctionId: row.id, err: (err as Error)?.message });
        }
        if (typeof row.judgment_id === 'string') judgments.add(row.judgment_id);
    }
    for (const judgmentId of judgments) await concludeIfSettled(organizationId, judgmentId);
    return settled;
}

/** A seat-end site's hook: the members whose seats it ended. Never throws (the seat has ended either way). */
export async function settleSeatActionsOf(organizationId: string, memberIds: readonly number[], now?: Date): Promise<number> {
    try {
        return (await settleMovedActions(organizationId, { memberIds, now })).length;
    } catch (err) {
        log.warn("justice: owed unseats were not settled after their seats ended; the clock settles them", { organizationId, err: (err as Error)?.message });
        return 0;
    }
}
