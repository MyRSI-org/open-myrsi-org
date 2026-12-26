// The court's clock. `tickJustice` is a slice of `government_windows` (5 minutes; lib/db/sweeps/governmentJobs.ts), handed
// each ELIGIBLE org by the runner (Government on, not suspended, not locked); it never decides eligibility, never touches
// the watch row and never broadcasts (the runner sends the one id-free `government_update` when it answers changed). The
// lease fails open, so every step is claim-first and only the winner notifies and logs to sweep_actions. In order.
//
//   1. LAPSE: a hearing not paused whose `lapse_due_at` (30 days from opening, moved on by every pause) has come
//      lapses through gov_lapse_case (claim-first in SQL: only the call that moved the state writes the lapsed
//      judgment). A lapse missed while unwatched fires on the first watched tick (it only favours the accused), so
//      `watchingSince` is not read here. The winner closes the case's owed rows, tells the parties and the bench,
//      writes a People Ops referral's line (`closeByJudgment`, not proven), and for an appeal whose lapse replaced
//      the first judgment undoes it.
//   2. PROCEED OR WAIT: a hearing whose turn's due has passed is flagged (`turn_flagged_at`, claimed on NULL) and the
//      live bench is owed "proceed or wait" (`case_proceed_due`); the bench's own turn raises nothing (it is the bench's
//      to take). It NEVER proceeds: only a judge moves past a turn, with a reason.
//   3. RETRY: the judgments with a row still due are carried out again (`retryJudgmentEffects`, at most 50 rows read), the
//      lapse's undo rows among them (people_ops_daily never takes those up). Logged `advanced` (and the tick answers changed,
//      so the runner signals) only for the judgments that moved: a row that stays due is not logged every 5 minutes.
//   4. SETTLE: owed rows whose subject moved (a seat ended, an order revoked or run out, an election voided) are settled
//      (./settle.ts, at most 50), the safety net behind the writers' hooks.
// Steps 1-2 and 3-4 each ask their table first (one limit-1 probe built from the same predicates, ../dueProbe.ts) and are
// skipped when it answers none; the sanction probe is asked after steps 1-2. It never decides a case: the lapse is the only
// outcome it writes.

import { supabase } from '../../common.js';
import { log } from '../internal.js';
import { closeByJudgment } from '../../hrCases.js';
import { plannedTurnAt } from '../../../justice.js';
import type { GovTick, GovTickResult } from '../../../sweeps.js';
import { noticeCaseLapsed, noticeProceedDue, resolveCaseEnded } from '../notices.js';
import { liveBenchOf, planOf, readCase } from './caseRow.js';
import { retryJudgmentEffects, JUDGMENT_RETRY_DUE } from './effects.js';
import { undoByLapsedAppeal } from './appeal.js';
import { settleMovedActions, SETTLE_MOVED_DUE } from './settle.js';
import { applyDue, askDue, probeDue, type DueCheck, type DuePredicate } from '../dueProbe.js';

export const CASE_SUBJECT = 'government_case';
export const JUDGMENT_SUBJECT = 'government_judgment';
export const SANCTION_SUBJECT = 'sanction_action';
/** At most this many cases a step takes up per org per tick. */
export const CASES_PER_TICK = 100;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function orgOf(t: GovTick): string {
    if (!t.organizationId) throw new Error('tickJustice: organizationId is required');
    return t.organizationId;
}

/** True (and one `deferred` line) once the tick's soft deadline has passed. */
function deadlineGuard(t: GovTick): () => boolean {
    let said = false;
    return () => {
        if (Date.now() <= t.deadlineMs) return false;
        if (!said) {
            said = true;
            t.log({ subject: CASE_SUBJECT, recordId: null, outcome: 'deferred' });
        }
        return true;
    };
}

/**
 * The court slice's case scans, at the tick's instant: ONE definition each, put on the scan as filters and on the slice's
 * government_cases probe as one member of its `or` (../dueProbe.ts).
 */
export const CASE_STEP_DUE = {
    /** A hearing not paused whose lapse has come. */
    lapse: (nowIso: string): DuePredicate => [
        { col: 'state', op: 'eq', val: 'hearing' }, { col: 'paused_at', op: 'is_null' }, { col: 'lapse_due_at', op: 'lte', val: nowIso },
    ],
    /** A hearing not paused whose turn's due has passed and is not flagged yet. */
    lateTurn: (nowIso: string): DuePredicate => [
        { col: 'state', op: 'eq', val: 'hearing' }, { col: 'paused_at', op: 'is_null' }, { col: 'turn_flagged_at', op: 'is_null' },
        { col: 'turn_due_at', op: 'not_null' }, { col: 'turn_due_at', op: 'lte', val: nowIso },
    ],
} as const;

/** Steps 1 and 2's predicates: the slice's government_cases probe. */
export const caseDuePredicates = (nowIso: string): DuePredicate[] => [CASE_STEP_DUE.lapse(nowIso), CASE_STEP_DUE.lateTurn(nowIso)];

/** Steps 3 and 4's predicates (the retry's due rows, the settle's owed rows): the slice's sanction_actions probe. */
export const SANCTION_DUE_PREDICATES: readonly DuePredicate[] = [JUDGMENT_RETRY_DUE, SETTLE_MOVED_DUE];

/** The slice's two questions: its probes and the tick's gov_clock_due checks are these. */
export const CASE_DUE_CHECK = (nowIso: string): DueCheck => ({ table: 'government_cases', predicates: caseDuePredicates(nowIso) });
export const SANCTION_DUE_CHECK: DueCheck = { table: 'sanction_actions', predicates: SANCTION_DUE_PREDICATES };

interface LapseAnswer { lapsed?: unknown; judgmentId?: unknown; appealOutcome?: unknown }

/** What the lapse's winner owes after the state moved. Each part logged on a failure; the lapse stands. */
async function afterLapse(org: string, caseId: string, judgmentId: string, appealOutcome: unknown): Promise<void> {
    const c = await readCase(org, caseId).catch(() => null);
    await resolveCaseEnded(org, caseId, 'closed');
    if (c) await noticeCaseLapsed(org, caseId, judgmentId, [c.row.accused_id, c.row.other_party_id, c.row.respondent_id].filter(isId), c.bench);
    if (c && c.row.hr_case_id !== null && (c.row.basis === 'hr' || c.row.basis === 'subject')) {
        try {
            await closeByJudgment(org, c.row.hr_case_id, judgmentId, 'not_proven');
        } catch (err) {
            log.error("justice: a lapsed case did not write its People Ops line", { organizationId: org, caseId, err: (err as Error)?.message });
        }
    }
    if (appealOutcome === 'replaced') {
        try {
            await undoByLapsedAppeal(org, judgmentId);
        } catch (err) {
            log.error('justice: a lapsed appeal did not undo the first judgment; the retry carries out what it wrote', { organizationId: org, judgmentId, err: (err as Error)?.message });
        }
    }
}

/** 1. The hearings past their lapse. Answers whether any lapsed (this replica's wins). */
async function lapseDue(t: GovTick, org: string, outOfTime: () => boolean): Promise<boolean> {
    const { data, error } = await applyDue(supabase.from('government_cases').select('id')
        .eq('organization_id', org), CASE_STEP_DUE.lapse(t.nowIso))
        .order('lapse_due_at', { ascending: true }).order('id', { ascending: true }).limit(CASES_PER_TICK);
    if (error) throw new Error(`tickJustice: the cases due to lapse could not be read (${error.code ?? 'read failed'})`);
    let any = false;
    for (const { id } of (data ?? []) as Array<{ id: string }>) {
        if (outOfTime()) break;
        // p_now is left to the database's own clock: a tick's instant may be older than 029's two-minute bound.
        const { data: answer, error: rpcError } = await supabase.rpc('gov_lapse_case', { p_org: org, p_case: id });
        if (rpcError) {
            log.error('justice: a case could not be lapsed; the next tick tries again', { organizationId: org, caseId: id, pgCode: rpcError.code });
            t.log({ subject: CASE_SUBJECT, recordId: id, outcome: 'failed' });
            continue;
        }
        const a = (answer ?? {}) as LapseAnswer;
        // Another replica (or a judgment) got there first: nothing to tell, nothing to log.
        if (a.lapsed !== true || typeof a.judgmentId !== 'string') continue;
        any = true;
        t.log({ subject: CASE_SUBJECT, recordId: id, outcome: 'lapsed' });
        await afterLapse(org, id, a.judgmentId, a.appealOutcome);
    }
    return any;
}

/** 2. The turns whose due has passed: flagged once, the bench told "proceed or wait". Never moves a turn. */
async function flagLateTurns(t: GovTick, org: string, outOfTime: () => boolean): Promise<boolean> {
    const { data, error } = await applyDue(supabase.from('government_cases').select('id')
        .eq('organization_id', org), CASE_STEP_DUE.lateTurn(t.nowIso))
        .order('turn_due_at', { ascending: true }).order('id', { ascending: true }).limit(CASES_PER_TICK);
    if (error) throw new Error(`tickJustice: the late turns could not be read (${error.code ?? 'read failed'})`);
    const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
    if (ids.length === 0 || outOfTime()) return false;
    const { data: won, error: claimError } = await supabase.from('government_cases').update({ turn_flagged_at: t.nowIso })
        .eq('organization_id', org).in('id', ids).eq('state', 'hearing').is('paused_at', null).is('turn_flagged_at', null)
        .lte('turn_due_at', t.nowIso)
        .select('id');
    if (claimError) throw new Error(`tickJustice: the late turns could not be flagged (${claimError.code ?? 'write failed'})`);
    let any = false;
    for (const { id } of (won ?? []) as Array<{ id: string }>) {
        any = true;
        t.log({ subject: CASE_SUBJECT, recordId: id, outcome: 'flagged' });
        try {
            const c = await readCase(org, id);
            if (!c) continue;
            // The bench's own turn is the bench's to take: nobody else is late.
            if (plannedTurnAt(planOf(c.row), c.row.turn)?.holder === 'bench') continue;
            await noticeProceedDue(org, id, c.bench.length > 0 ? c.bench : await liveBenchOf(org, id));
        } catch (err) {
            log.warn('justice: a late turn was flagged but the bench was not told', { organizationId: org, caseId: id, err: (err as Error)?.message });
        }
    }
    return any;
}

/** The court's slice of the 5-minute Government clock. Throws only for a step's failed read (the runner logs a failed slice). */
export async function tickJustice(t: GovTick): Promise<GovTickResult> {
    const org = orgOf(t);
    const outOfTime = deadlineGuard(t);
    // One question per table before its steps (the tick's verdict when the runner holds one, else a probe): only a clear
    // "no" skips them; a probe that could not tell runs them as before. The sanction_actions question is asked AFTER the
    // case steps, so a row a lapse writes (an appeal's undo) is retried in this same tick: after a lapse it is always a
    // fresh probe, never the verdict read at the tick's start.
    let changed = false;
    let lapsed = false;
    if (await askDue(t, CASE_DUE_CHECK(t.nowIso)) !== 'idle') {
        lapsed = await lapseDue(t, org, outOfTime);
        changed = lapsed;
        if (!outOfTime() && await flagLateTurns(t, org, outOfTime)) changed = true;
    }
    if (outOfTime()) return { changed };
    const sanctions = lapsed ? await probeDue(SANCTION_DUE_CHECK.table, org, SANCTION_DUE_CHECK.predicates) : await askDue(t, SANCTION_DUE_CHECK);
    if (sanctions === 'idle') return { changed };
    if (!outOfTime()) {
        const retried = await retryJudgmentEffects(org);
        if (retried > 0) {
            changed = true;
            t.log({ subject: JUDGMENT_SUBJECT, recordId: null, outcome: 'advanced', count: retried });
        }
    }
    if (!outOfTime()) {
        const settled = await settleMovedActions(org, { now: new Date(t.nowIso) });
        if (settled.length > 0) {
            changed = true;
            t.log({ subject: SANCTION_SUBJECT, recordId: null, outcome: 'concluded', count: settled.length });
        }
    }
    return { changed };
}
