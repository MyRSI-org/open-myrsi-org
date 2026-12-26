// The hearing. Every writer here sits on user:manage:self in the map, so who may act is decided HERE every time, from the
// case: the turn's holder speaks, the accused calls a member, names an advocate (a Court only) and holds the hearing
// switch, the asked advocate answers, and the case's live bench proceeds past a turn once its time has passed. A missing,
// foreign or closed-to-you case is ONE 404 (./caseRow.ts).
//
// TURNS. The plan is lib/justice.ts turnPlan; the case row's `turn` is where the hearing stands. A statement by the turn's
// holder ends the turn and opens the next, at least 72 hours long. The move is ONE guarded write on the case (the turn it
// was read at, still being heard, not paused), made before the statement is written: two statements in one turn cannot both
// land. A due is never a timeout: nothing moves a turn by itself, the holder may still speak after it, and only the bench
// moves past it, with a reason, as a `proceed` statement it signs. A statement's text may change for 15 minutes by its
// author (029's trigger holds the lock; the window is also checked here so the refusal reads in words).

import { supabase } from '../../common.js';
import { actorIdOf } from '../seatAuthority.js';
import { log, type GovActor } from '../internal.js';
import { readAwayUntil } from '../../absences.js';
import {
    ADVOCATE_MODE, EDIT_MINUTES, END_NOTE_MAX, STATEMENT_MAX, TURN_HOLDER_WORDS, notYourTurnWords, plannedTurnAt, statementRoleFor,
    textFits, turnDueAt, type PlannedTurn, type StatementRole,
} from '../../../justice.js';
import {
    noticeAdvocateAsked, noticeAnswerDue, noticeJudgmentDue, noticeTurn, resolveAdvocateAnswered, resolveAdvocateRenamed, resolveTurnEnded,
} from '../notices.js';
import { denialOfRaise, justiceDenial, justiceUnread } from './denial.js';
import { caseForWrite, isCaseUuid, planOf, readCase, respondentOf, type CaseRead, type CaseRow } from './caseRow.js';
import { assertNameable } from './refer.js';
import { relayCase } from './relay.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const EDIT_MS = EDIT_MINUTES * 60_000;

export interface HearingOptions { now?: Date }

// ── Whose turn ───────────────────────────────────────────────────────────────────────

/** Does this member hold the turn? The accused's accepted advocate holds the accused's turn when asked to answer for them. */
function holdsTurn(c: CaseRead, turn: PlannedTurn, actorId: number): { byAdvocate: boolean } | null {
    const r = c.row;
    switch (turn.holder) {
        case 'putter': return r.putter_id === actorId ? { byAdvocate: false } : null;
        case 'accused':
            if (r.accused_id === actorId) return { byAdvocate: false };
            return r.mode === ADVOCATE_MODE && r.advocate_id === actorId && r.advocate_state === 'accepted' && r.advocate_answers
                ? { byAdvocate: true } : null;
        case 'called': return r.called_id === actorId ? { byAdvocate: false } : null;
        case 'respondent': return respondentOf(r) === actorId ? { byAdvocate: false } : null;
        case 'bench': return c.bench.includes(actorId) ? { byAdvocate: false } : null;
    }
}

const notYourTurn = (turn: PlannedTurn | null, fields: Record<string, unknown>) =>
    justiceDenial('NOT_YOUR_TURN', fields, { words: notYourTurnWords(TURN_HOLDER_WORDS[turn?.holder ?? 'judgment']) });

/** The turn the accused answers in (1-based), or null for a case with no accused. */
const answerTurnOf = (plan: readonly PlannedTurn[]): number | null => plan.find((t) => t.holder === 'accused')?.turn ?? null;

/** A guarded write on the case matched nothing: read it again and refuse in the words of what changed. */
async function refuseChanged(organizationId: string, caseId: string, fields: Record<string, unknown>): Promise<never> {
    const again = await readCase(organizationId, caseId);
    if (!again || again.row.state !== 'hearing') throw justiceDenial('CASE_CLOSED', fields);
    if (again.row.paused_at !== null) throw justiceDenial('JUSTICE_PAUSED', fields);
    throw notYourTurn(plannedTurnAt(planOf(again.row), again.row.turn), fields);
}

/**
 * A guarded write on the case that matched nothing: read again and say why in words. Closed since the read (CASE_CLOSED),
 * paused since (JUSTICE_PAUSED), or else the writer's own refusal (what it guards moved: an answer given, the accused changed).
 */
async function refuseUnchanged(organizationId: string, caseId: string, otherwise: 'ACTION_ANSWERED' | 'CASE_CLOSED', fields: Record<string, unknown>): Promise<never> {
    const again = await readCase(organizationId, caseId);
    if (!again || again.row.state !== 'hearing') throw justiceDenial('CASE_CLOSED', fields);
    if (again.row.paused_at !== null) throw justiceDenial('JUSTICE_PAUSED', fields);
    throw justiceDenial(otherwise, fields);
}

// ── Moving the hearing on ─────────────────────────────────────────────────────────────

/** When the accused's away ends, as its last day, or null. Strict: a failed read refuses (503), never a shorter answer window. */
async function awayLastDayOf(organizationId: string, memberId: number | null, now: Date, fields: Record<string, unknown>): Promise<string | null> {
    if (!isId(memberId)) return null;
    try {
        return (await readAwayUntil(organizationId, now)).get(memberId) ?? null;
    } catch {
        throw justiceUnread('hearing', fields);
    }
}

/** The plan the move was computed on changed under it (a call landed), the turn itself unmoved: read the case again. */
class PlanMoved extends Error {
    readonly caseId: string;
    readonly fields: Record<string, unknown>;
    constructor(caseId: string, fields: Record<string, unknown>) {
        super('justice: the plan moved under the turn');
        this.caseId = caseId;
        this.fields = fields;
    }
}

/**
 * The guarded move from `row.turn` to the next turn: ONE update keyed on the turn it was read at and the plan it was computed
 * on (the member called, as read), the case still being heard and not paused. The next turn's due is its hours from now; past
 * the last turn there is no due (the judgment is). A move that matched nothing refuses in words; one whose turn is unmoved
 * but whose plan changed (a call landed under an answer) throws PlanMoved, and the writer reads the case again once
 * (withOneReread), so the next turn is never one the stale plan lacked.
 */
async function moveOn(organizationId: string, row: CaseRow, plan: readonly PlannedTurn[], now: Date, fields: Record<string, unknown>): Promise<PlannedTurn | null> {
    const next = plannedTurnAt(plan, row.turn + 1);
    const away = next?.answer ? await awayLastDayOf(organizationId, row.accused_id, now, fields) : null;
    const due = next ? turnDueAt(next, now.getTime(), away) : null;
    const q = supabase.from('government_cases')
        .update({ turn: row.turn + 1, turn_due_at: due, turn_flagged_at: null, ...(next?.answer ? { answer_due_at: due } : {}) })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', 'hearing')
        .eq('turn', row.turn)
        .is('paused_at', null);
    const { data, error } = await (row.called_id === null ? q.is('called_id', null) : q.eq('called_id', row.called_id)).select('id');
    if (error) {
        log.error('justice: a turn could not be moved on', { organizationId, caseId: row.id, pgCode: error.code });
        throw justiceUnread('hearing', fields);
    }
    if (((data ?? []) as unknown[]).length === 0) {
        const again = await readCase(organizationId, row.id);
        if (again && again.row.state === 'hearing' && again.row.paused_at === null && again.row.turn === row.turn && again.row.called_id !== row.called_id) {
            throw new PlanMoved(row.id, fields);
        }
        return refuseChanged(organizationId, row.id, fields);
    }
    return next;
}

/** A turn's writer run again once when its plan moved under it (PlanMoved); a second move under it refuses in words. */
async function withOneReread<T>(organizationId: string, act: () => Promise<T>): Promise<T> {
    try {
        return await act();
    } catch (err) {
        if (!(err instanceof PlanMoved)) throw err;
    }
    try {
        return await act();
    } catch (err) {
        if (err instanceof PlanMoved) return refuseChanged(organizationId, err.caseId, err.fields);
        throw err;
    }
}

/** The move taken back (the statement it was for could not be written): only while nothing has moved since. */
async function moveBack(organizationId: string, row: CaseRow): Promise<void> {
    const { error } = await supabase.from('government_cases')
        .update({ turn: row.turn, turn_due_at: row.turn_due_at, answer_due_at: row.answer_due_at })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('turn', row.turn + 1);
    if (error) log.error('justice: a turn moved on for a statement that was not written could not be taken back', { organizationId, caseId: row.id, pgCode: error.code });
}

/**
 * The next turn's owed notice: the accused's answer, another holder's turn, or the judgment from the bench. The judgment is
 * due when the bench's own turn opens or, with no bench turn, once the last turn is heard; the bench's turn ending raises
 * nothing new (its judgment due is already open).
 */
async function noticeNextTurn(organizationId: string, c: CaseRead, next: PlannedTurn | null, ended: PlannedTurn): Promise<void> {
    const r = c.row;
    try {
        if (next === null) {
            if (ended.holder !== 'bench') await noticeJudgmentDue(organizationId, r.id, c.bench);
            return;
        }
        switch (next.holder) {
            case 'accused': if (isId(r.accused_id)) await noticeAnswerDue(organizationId, r.id, r.accused_id); return;
            case 'putter': if (isId(r.putter_id)) await noticeTurn(organizationId, r.id, r.putter_id); return;
            case 'called': if (isId(r.called_id)) await noticeTurn(organizationId, r.id, r.called_id); return;
            case 'respondent': {
                const who = respondentOf(r);
                if (who !== null) await noticeTurn(organizationId, r.id, who);
                return;
            }
            case 'bench': await noticeJudgmentDue(organizationId, r.id, c.bench); return;
        }
    } catch (err) {
        log.warn('justice: the next turn was not told', { organizationId, caseId: r.id, err: (err as Error)?.message });
    }
}

/**
 * The hearing's CURRENT turn told again (Government switched back on: whoever holds it then, ./switch.ts): the accused's
 * answer, another holder's turn, or the judgment from the bench once the bench's turn opened or every turn is heard.
 */
export async function noticeCurrentTurn(organizationId: string, c: CaseRead): Promise<void> {
    const current = plannedTurnAt(planOf(c.row), c.row.turn);
    if (current === null) {
        await noticeJudgmentDue(organizationId, c.row.id, c.bench);
        return;
    }
    await noticeNextTurn(organizationId, c, current, current);
}

/** A statement that ends the turn it is in: the move, then the statement, then the turn's owed rows and the next turn's. */
async function speak(
    organizationId: string, c: CaseRead, plan: readonly PlannedTurn[], turn: PlannedTurn, actorId: number, role: StatementRole, body: string,
    now: Date, fields: Record<string, unknown>,
): Promise<{ statementId: string; turn: number }> {
    const next = await moveOn(organizationId, c.row, plan, now, fields);
    const { data, error } = await supabase.from('government_case_statements')
        .insert({ organization_id: organizationId, case_id: c.row.id, author_id: actorId, role, turn: turn.turn, body })
        .select('id')
        .single();
    if (error || !data) {
        await moveBack(organizationId, c.row);
        log.error('justice: a statement could not be written', { organizationId, caseId: c.row.id, pgCode: error?.code });
        throw justiceUnread('hearing', fields);
    }
    await resolveTurnEnded(organizationId, c.row.id, actorId);
    await noticeNextTurn(organizationId, c, next, turn);
    relayCase(organizationId, c.row);
    return { statementId: (data as { id: string }).id, turn: turn.turn };
}

// ── The writers ───────────────────────────────────────────────────────────────────────

export interface StatementInput { caseId?: unknown; body?: unknown }

/** gov:add_statement: only the turn's holder, out of turn refused in words with whose turn it is. Ends the turn. */
export async function addStatement(organizationId: string, actor: GovActor | undefined, input: StatementInput, opts: HearingOptions = {}): Promise<{ statementId: string; turn: number }> {
    if (!organizationId) throw new Error('addStatement: organizationId is required');
    return withOneReread(organizationId, () => addStatementOnce(organizationId, actor, input, opts));
}

async function addStatementOnce(organizationId: string, actor: GovActor | undefined, input: StatementInput, opts: HearingOptions): Promise<{ statementId: string; turn: number }> {
    const now = opts.now ?? new Date();
    const actorId = actorIdOf(actor, organizationId);
    const c = await caseForWrite(organizationId, input.caseId, actor, actorId);
    const fields = { organizationId, userId: actorId, caseId: c.row.id };
    const plan = planOf(c.row);
    const turn = plannedTurnAt(plan, c.row.turn);
    const holds = turn ? holdsTurn(c, turn, actorId) : null;
    if (!turn || !holds) throw notYourTurn(turn, fields);
    if (!textFits(input.body, STATEMENT_MAX)) throw justiceDenial('BAD_STATEMENT', fields);
    return speak(organizationId, c, plan, turn, actorId, statementRoleFor(turn, holds.byAdvocate), input.body, now, fields);
}

/**
 * gov:proceed_past_turn: a judge on the case's live bench moves past the current turn once its time has passed, with a
 * reason, as a `proceed` statement they sign. Before the due: TURN_OPEN. Never done by the clock.
 */
export async function proceedPastTurn(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; reason?: unknown }, opts: HearingOptions = {}): Promise<{ statementId: string; turn: number }> {
    if (!organizationId) throw new Error('proceedPastTurn: organizationId is required');
    return withOneReread(organizationId, () => proceedOnce(organizationId, actor, input, opts));
}

async function proceedOnce(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; reason?: unknown }, opts: HearingOptions): Promise<{ statementId: string; turn: number }> {
    const now = opts.now ?? new Date();
    const actorId = actorIdOf(actor, organizationId);
    const c = await caseForWrite(organizationId, input.caseId, actor, actorId);
    const fields = { organizationId, userId: actorId, caseId: c.row.id };
    if (!c.bench.includes(actorId)) throw justiceDenial('NOT_BENCH', fields);
    const plan = planOf(c.row);
    const turn = plannedTurnAt(plan, c.row.turn);
    if (!turn) throw notYourTurn(null, fields);
    if (c.row.turn_due_at !== null && now.getTime() < Date.parse(c.row.turn_due_at)) throw justiceDenial('TURN_OPEN', fields);
    if (!textFits(input.reason, END_NOTE_MAX)) throw justiceDenial('BAD_REASON', fields);
    return speak(organizationId, c, plan, turn, actorId, 'proceed', input.reason, now, fields);
}

/** gov:edit_statement: the author, within 15 minutes, while the case is heard; only the text changes (029's lock). */
export async function editStatement(organizationId: string, actor: GovActor | undefined, input: { statementId?: unknown; body?: unknown }, opts: HearingOptions = {}): Promise<{ statementId: string; editedAt: string | null }> {
    if (!organizationId) throw new Error('editStatement: organizationId is required');
    const now = opts.now ?? new Date();
    const actorId = actorIdOf(actor, organizationId);
    const fields: Record<string, unknown> = { organizationId, userId: actorId };
    if (!isCaseUuid(input.statementId)) throw justiceDenial('CASE_GONE', fields);
    const { data, error } = await supabase.from('government_case_statements')
        .select('id, case_id, author_id, role, created_at')
        .eq('organization_id', organizationId)
        .eq('id', input.statementId)
        .maybeSingle();
    if (error) throw justiceUnread('hearing', fields);
    const st = data as { id: string; case_id: string; author_id: number; role: string; created_at: string } | null;
    // Somebody else's statement is not theirs to change: the same 404 as a missing one.
    if (!st || st.author_id !== actorId) throw justiceDenial('CASE_GONE', fields);
    const c = await caseForWrite(organizationId, st.case_id, actor, actorId);
    if (!(now.getTime() - Date.parse(st.created_at) <= EDIT_MS)) throw justiceDenial('EDIT_WINDOW', { ...fields, caseId: st.case_id });
    // A proceed's reason keeps its own cap when edited (proceedPastTurn's END_NOTE_MAX), never a statement's.
    if (st.role === 'proceed') {
        if (!textFits(input.body, END_NOTE_MAX)) throw justiceDenial('BAD_REASON', fields);
    } else if (!textFits(input.body, STATEMENT_MAX)) throw justiceDenial('BAD_STATEMENT', fields);
    const { data: edited, error: editError } = await supabase.from('government_case_statements')
        .update({ body: input.body })
        .eq('organization_id', organizationId)
        .eq('id', st.id)
        .eq('author_id', actorId)
        .select('id, edited_at');
    if (editError) {
        const denial = denialOfRaise(editError, { ...fields, caseId: st.case_id });
        if (denial) throw denial;
        throw justiceUnread('hearing', fields);
    }
    const row = ((edited ?? []) as Array<{ id: string; edited_at: string | null }>)[0];
    if (!row) throw justiceDenial('CASE_GONE', fields);
    relayCase(organizationId, c.row);
    return { statementId: row.id, editedAt: row.edited_at };
}

/** The accused, before their answer is in (the same refusal for each of their acts). */
function asAccusedBeforeAnswer(c: CaseRead, actorId: number, fields: Record<string, unknown>): void {
    if (c.row.accused_id !== actorId) throw justiceDenial('NOT_ACCUSED', fields);
    const answerTurn = answerTurnOf(planOf(c.row));
    if (answerTurn === null) throw justiceDenial('NOT_ACCUSED', fields);
    if (c.row.turn > answerTurn) throw justiceDenial('ANSWER_GIVEN', fields);
}

/** A member the hearing names (the called member, an advocate): in-org and nameable, never the accused, never on the bench. */
async function assertMayBeNamedHere(organizationId: string, c: CaseRead, memberId: unknown, fields: Record<string, unknown>): Promise<number> {
    if (!isId(memberId) || memberId === c.row.accused_id || c.bench.includes(memberId)) throw justiceDenial('CANT_BE_NAMED', fields);
    await assertNameable(organizationId, [memberId], fields);
    return memberId;
}

/** gov:call_member: the accused calls one in-org member, never a bench member, before their answer is in. */
export async function callMember(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; memberId?: unknown }): Promise<{ calledId: number }> {
    if (!organizationId) throw new Error('callMember: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    const c = await caseForWrite(organizationId, input.caseId, actor, actorId);
    const fields = { organizationId, userId: actorId, caseId: c.row.id };
    asAccusedBeforeAnswer(c, actorId, fields);
    if (c.row.called_id !== null) throw justiceDenial('ALREADY_CALLED', fields);
    const calledId = await assertMayBeNamedHere(organizationId, c, input.memberId, fields);
    const { data, error } = await supabase.from('government_cases')
        .update({ called_id: calledId })
        .eq('organization_id', organizationId)
        .eq('id', c.row.id)
        .eq('state', 'hearing')
        .eq('turn', c.row.turn)
        .is('called_id', null)
        .is('paused_at', null)
        .select('id');
    if (error) throw justiceUnread('hearing', fields);
    if (((data ?? []) as unknown[]).length === 0) {
        const again = await readCase(organizationId, c.row.id);
        if (again?.row.called_id != null) throw justiceDenial('ALREADY_CALLED', fields);
        return refuseChanged(organizationId, c.row.id, fields);
    }
    relayCase(organizationId, c.row);
    return { calledId };
}

/**
 * gov:name_advocate (a Court only): the accused names an advocate (and whether they answer for them) before their answer is
 * in; the live bench may name one only when the accused asked and nobody accepted, an ask, never a compulsion. The named
 * member must accept. A new name closes any earlier ask.
 */
export async function nameAdvocate(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; memberId?: unknown; answersForMe?: unknown }): Promise<{ advocateId: number }> {
    if (!organizationId) throw new Error('nameAdvocate: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    const c = await caseForWrite(organizationId, input.caseId, actor, actorId);
    const fields = { organizationId, userId: actorId, caseId: c.row.id };
    const byBench = c.row.accused_id !== actorId && c.bench.includes(actorId);
    if (c.row.mode !== ADVOCATE_MODE) throw justiceDenial('NO_ADVOCATE', fields);
    if (byBench) {
        const answerTurn = answerTurnOf(planOf(c.row));
        if (answerTurn === null || c.row.turn > answerTurn) throw justiceDenial('ANSWER_GIVEN', fields);
        if (c.row.advocate_state !== 'declined') throw justiceDenial('ADVOCATE_NOT_NEEDED', fields);
    } else {
        asAccusedBeforeAnswer(c, actorId, fields);
    }
    const advocateId = await assertMayBeNamedHere(organizationId, c, input.memberId, fields);
    const answers = byBench ? c.row.advocate_answers : input.answersForMe === true;
    let q = supabase.from('government_cases')
        .update({ advocate_id: advocateId, advocate_state: 'asked', advocate_answers: answers })
        .eq('organization_id', organizationId)
        .eq('id', c.row.id)
        .eq('state', 'hearing')
        .is('paused_at', null);
    // The ask as it was read: a name that changed in between is not overwritten.
    q = c.row.advocate_id === null ? q.is('advocate_id', null) : q.eq('advocate_id', c.row.advocate_id).eq('advocate_state', c.row.advocate_state as string);
    const { data, error } = await q.select('id');
    if (error) throw justiceUnread('hearing', fields);
    if (((data ?? []) as unknown[]).length === 0) return refuseChanged(organizationId, c.row.id, fields);
    if (c.row.advocate_id !== null) await resolveAdvocateRenamed(organizationId, c.row.id);
    await noticeAdvocateAsked(organizationId, c.row.id, advocateId);
    relayCase(organizationId, c.row);
    return { advocateId };
}

/** gov:answer_advocacy: the member asked to be the advocate accepts or declines, once. */
export async function answerAdvocacy(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; accept?: unknown }): Promise<{ accepted: boolean }> {
    if (!organizationId) throw new Error('answerAdvocacy: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    const c = await caseForWrite(organizationId, input.caseId, actor, actorId);
    const fields = { organizationId, userId: actorId, caseId: c.row.id };
    if (c.row.advocate_id !== actorId) throw justiceDenial('NOT_ASKED', fields);
    if (c.row.advocate_state !== 'asked') throw justiceDenial('ACTION_ANSWERED', fields);
    if (typeof input.accept !== 'boolean') throw new Error('answerAdvocacy: accept is a boolean (the handler checks it)');
    const { data, error } = await supabase.from('government_cases')
        .update({ advocate_state: input.accept ? 'accepted' : 'declined' })
        .eq('organization_id', organizationId)
        .eq('id', c.row.id)
        .eq('advocate_id', actorId)
        .eq('advocate_state', 'asked')
        .eq('state', 'hearing')
        .is('paused_at', null)
        .select('id');
    if (error) throw justiceUnread('hearing', fields);
    if (((data ?? []) as unknown[]).length === 0) return refuseUnchanged(organizationId, c.row.id, 'ACTION_ANSWERED', fields);
    await resolveAdvocateAnswered(organizationId, c.row.id, actorId);
    relayCase(organizationId, c.row);
    return { accepted: input.accept };
}

/** gov:set_hearing_closed: only the accused holds the hearing switch (24s). */
export async function setHearingClosed(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; closed?: unknown }): Promise<{ closed: boolean }> {
    if (!organizationId) throw new Error('setHearingClosed: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    const c = await caseForWrite(organizationId, input.caseId, actor, actorId);
    const fields = { organizationId, userId: actorId, caseId: c.row.id };
    if (c.row.accused_id !== actorId) throw justiceDenial('NOT_ACCUSED', fields);
    if (typeof input.closed !== 'boolean') throw new Error('setHearingClosed: closed is a boolean (the handler checks it)');
    const { data, error } = await supabase.from('government_cases')
        .update({ hearing_closed: input.closed })
        .eq('organization_id', organizationId)
        .eq('id', c.row.id)
        .eq('state', 'hearing')
        .eq('accused_id', actorId)
        .is('paused_at', null)
        .select('id');
    if (error) throw justiceUnread('hearing', fields);
    if (((data ?? []) as unknown[]).length === 0) return refuseUnchanged(organizationId, c.row.id, 'CASE_CLOSED', fields);
    // Closed now: the relay carries no id from here on.
    relayCase(organizationId, { id: c.row.id, hearing_closed: input.closed });
    return { closed: input.closed };
}
