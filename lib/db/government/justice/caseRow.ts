// One court case as its writers read it: the row, the live bench, who is in it, and the court's recusal context for a
// redraw. Every read is org-scoped and strict (a failed read is a 503 in words, never a guess). A missing case, a case of
// another org and a closed hearing the caller is not in are ONE 404 (CASE_GONE): a write never says which.
//
// Who is "in" a case: the accused, the other party, whoever brought it, the one putting it, the advocate asked or accepted (one who declined is out, on every path: namedBy,
// below), the member called, a challenge's respondent (045's column: the order's author or the election's caller alone, never the office's other holders) and the live bench.
// Anyone else reads an open hearing with gov:view, never a closed one. Being in a case lets a member read it; each writer behind this asks its own question after it.

import { supabase } from '../../common.js';
import { actorHolds } from '../seatAuthority.js';
import { liveSeatHoldersOf, type GovActor } from '../internal.js';
import { readCaseAuthRow } from '../../caseAccess.js';
import { readCaseRecusalContext, type CaseRecusalSource } from '../../recusal.js';
import { ADVOCATE_MODE, plannedTurnAt, turnPlan, type HearingMode, type JusticeBasis, type JusticeCaseKind, type JusticeCaseState, type PlannedTurn, type AdvocateState } from '../../../justice.js';
import type { RecusalContext } from '../../../peopleOpsContract.js';
import type { CasePart } from '../../../justiceReads.js';
import { justiceDenial, justiceUnread } from './denial.js';

/** The columns every Justice writer reads. */
export const CASE_COLS = 'id, kind, mode, state, basis, referred_by_id, putter_id, accused_id, other_party_id, order_id, election_id, '
    + 'hr_case_id, hearing_closed, advocate_id, advocate_state, advocate_answers, called_id, turn, turn_due_at, answer_due_at, paused_at, '
    + 'appeal_of_judgment_id, respondent_id';

export interface CaseRow {
    id: string;
    kind: JusticeCaseKind;
    mode: HearingMode;
    state: JusticeCaseState;
    basis: JusticeBasis;
    referred_by_id: number;
    putter_id: number | null;
    accused_id: number | null;
    other_party_id: number | null;
    order_id: string | null;
    election_id: number | null;
    hr_case_id: string | null;
    hearing_closed: boolean;
    advocate_id: number | null;
    advocate_state: AdvocateState | null;
    advocate_answers: boolean;
    called_id: number | null;
    turn: number;
    turn_due_at: string | null;
    answer_due_at: string | null;
    paused_at: string | null;
    /** An appeal names the judgment it is about (basis appeal, and only an appeal). */
    appeal_of_judgment_id?: string | null;
    /** Null on every other case and on an appeal. */
    respondent_id: number | null;
}

export interface CaseRead {
    row: CaseRow;
    /** The live bench, ascending member ids. */
    bench: number[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** A bench is three at most; a page well past it is refused rather than trusted. */
const BENCH_CAP = 50;
/** Statements on one case: 16 turns, a handful each. */
const STATEMENT_CAP = 1000;

export const isCaseUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** The case and its live bench, or null when the id is not a case of this org. Throws (503 words) on a failed read. */
export async function readCase(organizationId: string, caseId: unknown): Promise<CaseRead | null> {
    if (!organizationId) throw new Error('readCase: organizationId is required');
    if (!isCaseUuid(caseId)) return null;
    const fields = { organizationId };
    const { data, error } = await supabase.from('government_cases')
        .select(CASE_COLS)
        .eq('organization_id', organizationId)
        .eq('id', caseId)
        .maybeSingle();
    if (error) throw justiceUnread('hearing', fields);
    const row = data as unknown as CaseRow | null;
    if (!row) return null;
    return { row, bench: await liveBenchOf(organizationId, row.id) };
}

/** The case's live bench (left_at null), ascending. Throws (503 words) on a failed read. */
export async function liveBenchOf(organizationId: string, caseId: string): Promise<number[]> {
    const { data, error } = await supabase.from('government_case_bench')
        .select('member_id')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .is('left_at', null)
        .order('member_id', { ascending: true })
        .limit(BENCH_CAP);
    if (error) throw justiceUnread('hearing', { organizationId, caseId });
    const ids = ((data ?? []) as Array<{ member_id: number }>).map((r) => r.member_id).filter(isId);
    if (ids.length >= BENCH_CAP) throw justiceUnread('hearing', { organizationId, caseId });
    return [...new Set(ids)].sort((a, b) => a - b);
}

/**
 * The columns that name a member of a case. caseMembers, the viewer's own reads (their logic tree, below) and 050's two list
 * functions all say this one list (tests/justiceRespondent.test.ts holds the functions equal to it).
 */
export const CASE_MEMBER_COLUMNS = ['accused_id', 'other_party_id', 'referred_by_id', 'putter_id', 'advocate_id', 'called_id', 'respondent_id'] as const;
export type CaseMemberColumn = typeof CASE_MEMBER_COLUMNS[number];

/**
 * Who a column puts in the case. An Advocate who declined is out: their column stays until the bench names someone else
 * (hearing.ts), so it counts only while the state is not declined. Named again, the state is `asked` and they are back.
 * caseMemberTerm and 050's two list functions say the same.
 */
const namedBy = (r: CaseRow, col: CaseMemberColumn): number | null => (col === 'advocate_id' && r.advocate_state === 'declined' ? null : r[col]);

/** Everyone the case names, the live bench included. */
export function caseMembers(c: CaseRead): Set<number> {
    const r = c.row;
    return new Set([...CASE_MEMBER_COLUMNS.map((k) => namedBy(r, k)), ...c.bench].filter(isId));
}

/** namedBy as one term of a logic tree. 029's CHECK gives a named Advocate a state, so `neq` never drops a NULL. */
export const caseMemberTerm = (col: CaseMemberColumn, memberId: number): string =>
    (col === 'advocate_id' ? `and(advocate_id.eq.${memberId},advocate_state.neq.declined)` : `${col}.eq.${memberId}`);

/** The same list as the terms of a logic tree, for a read of the cases one member is named in. */
export const caseMemberTerms = (memberId: number): string[] => CASE_MEMBER_COLUMNS.map((k) => caseMemberTerm(k, memberId));

/** The parts a column names, the ones a case is about first, so a case against a member reads as that whatever else they are in it. */
const PART_OF_COLUMN: ReadonlyArray<readonly [CaseMemberColumn, CasePart]> = [
    ['accused_id', 'accused'], ['respondent_id', 'respondent'], ['other_party_id', 'other_party'], ['advocate_id', 'advocate'], ['called_id', 'called'],
];
/** Behind the bench, the two who only brought it. */
const PART_AFTER_BENCH: ReadonlyArray<readonly [CaseMemberColumn, CasePart]> = [['putter_id', 'putter'], ['referred_by_id', 'referrer']];

/** This member's part in the case, from the rule's own columns and the live bench; null when they are not in it. */
export function casePartOf(c: CaseRead, memberId: number): CasePart | null {
    const of = (list: ReadonlyArray<readonly [CaseMemberColumn, CasePart]>) => list.find(([col]) => namedBy(c.row, col) === memberId)?.[1] ?? null;
    return of(PART_OF_COLUMN) ?? (c.bench.includes(memberId) ? 'bench' : of(PART_AFTER_BENCH));
}

/** May this caller read the case at all? In it, or gov:view on an open hearing. */
export function mayReadCase(c: CaseRead, actor: GovActor | undefined, actorId: number): boolean {
    if (caseMembers(c).has(actorId)) return true;
    return !c.row.hearing_closed && actorHolds(actor, 'gov:view');
}

/**
 * The case a writer acts on: ONE 404 for a missing, foreign or closed-to-you case; a case no longer being heard is
 * CASE_CLOSED; a paused one (Government switched off under it) JUSTICE_PAUSED.
 */
export async function caseForWrite(organizationId: string, caseId: unknown, actor: GovActor | undefined, actorId: number): Promise<CaseRead> {
    const fields = { organizationId, userId: actorId };
    const c = await readCase(organizationId, caseId);
    if (!c || !mayReadCase(c, actor, actorId)) throw justiceDenial('CASE_GONE', fields);
    if (c.row.state !== 'hearing') throw justiceDenial('CASE_CLOSED', { ...fields, caseId: c.row.id });
    if (c.row.paused_at !== null) throw justiceDenial('JUSTICE_PAUSED', { ...fields, caseId: c.row.id });
    return c;
}

/**
 * A Tribunal's draft at the judgment: the live bench (or the judges given in `c.bench`) who have neither signed nor dissented
 * on its current version. Throws on a failed read. The switch (./switch.ts) and the redraw (./bench.ts) ask it.
 */
export async function owesSignature(organizationId: string, c: CaseRead): Promise<number[]> {
    if (c.row.mode !== 'tribunal') return [];
    const { data: j, error } = await supabase.from('government_judgments').select('id, version, state')
        .eq('organization_id', organizationId).eq('case_id', c.row.id).maybeSingle();
    if (error) throw new Error(`owesSignature: ${error.code ?? 'read failed'}`);
    const draft = j as { id: string; version: number; state: string } | null;
    if (!draft || draft.state !== 'draft') return [];
    const { data: sigs, error: sigError } = await supabase.from('government_judgment_signatures').select('member_id')
        .eq('organization_id', organizationId).eq('judgment_id', draft.id).eq('version', draft.version).limit(50);
    if (sigError) throw new Error(`owesSignature: ${sigError.code ?? 'read failed'}`);
    const done = new Set(((sigs ?? []) as Array<{ member_id: number }>).map((s) => s.member_id));
    // Nobody signed this version yet: the draft is not up for signature (the drafter signs it as they save it).
    if (done.size === 0) return [];
    return c.bench.filter((id) => !done.has(id));
}

/** The case's turn plan today: a call adds the called member's turn. */
export function planOf(row: CaseRow): readonly PlannedTurn[] {
    return turnPlan(row.mode, row.kind, row.called_id !== null, row.basis === 'appeal');
}

/** Does this member hold the turn now (the record's `may.speak`)? Only while the case is being heard and not paused. */
export function holdsTurn(c: CaseRead, memberId: number): boolean {
    const r = c.row;
    if (r.state !== 'hearing' || r.paused_at !== null) return false;
    switch (plannedTurnAt(planOf(r), r.turn)?.holder) {
        case 'putter': return r.putter_id === memberId;
        case 'accused': return r.accused_id === memberId
            || (r.mode === ADVOCATE_MODE && r.advocate_id === memberId && r.advocate_state === 'accepted' && r.advocate_answers);
        case 'called': return r.called_id === memberId;
        case 'respondent': return respondentOf(r) === memberId;
        case 'bench': return c.bench.includes(memberId);
        default: return false;
    }
}

/**
 * Who answers in the respondent's turn. An order or election challenge: who made the decision, the case's own column (its
 * author, or the officer who called it; 045's trigger, whatever a writer sends). An appeal: the other side of it, the one
 * of the other party and the accused who is not the appellant (./appeal.ts writes the other side as the appeal's other
 * party wherever the first case had none).
 */
export function respondentOf(row: Pick<CaseRow, 'basis' | 'other_party_id' | 'accused_id' | 'putter_id' | 'respondent_id'>): number | null {
    if (row.basis === 'appeal') return [row.other_party_id, row.accused_id].find((id): id is number => isId(id) && id !== row.putter_id) ?? null;
    return isId(row.respondent_id) ? row.respondent_id : null;
}

/**
 * Every author of a party's statement in this case, never the bench's own (its questions, a proceed past a turn): a judge
 * is not recused by judging, and recusal runs again at entry. Throws on a failed read.
 */
async function statementAuthors(organizationId: string, caseId: string): Promise<number[]> {
    const { data, error } = await supabase.from('government_case_statements')
        .select('author_id, role')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .order('created_at', { ascending: true })
        .limit(STATEMENT_CAP);
    if (error) throw new Error(`statementAuthors: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as Array<{ author_id: number; role: string }>;
    if (rows.length >= STATEMENT_CAP) throw new Error('statementAuthors: too many statements to read');
    return [...new Set(rows.filter((r) => r.role !== 'bench' && r.role !== 'proceed').map((r) => r.author_id).filter(isId))];
}

/**
 * An appeal's recusal, at its opening (`id` null: no statements yet) and at every redraw: the first case's own context as
 * it stands (its subject, complainant, statement authors and relations), every judge who ever sat on the first case, and
 * the appeal's own relations (the appellant, its statement authors, the other side, its advocate and its member called).
 * Throws on any failed read.
 */
export async function appealRecusalContext(
    organizationId: string,
    row: Pick<CaseRow, 'referred_by_id' | 'other_party_id' | 'advocate_id' | 'called_id' | 'appeal_of_judgment_id'> & { id: string | null },
    nowIso: string,
): Promise<RecusalContext> {
    const first = await firstCaseOf(organizationId, { id: row.id ?? '', appeal_of_judgment_id: row.appeal_of_judgment_id });
    if (!first || first.row.basis === 'appeal') throw new Error('appealRecusalContext: the appealed case is gone');
    const [base, firstJudges, authors] = await Promise.all([
        courtRecusalContext(organizationId, first.row, nowIso),
        everSatOnCase(organizationId, first.row.id),
        row.id === null ? Promise.resolve([] as number[]) : statementAuthors(organizationId, row.id),
    ]);
    const relations = (ids: Array<number | null>, reason: string) => ids.filter(isId).map((memberId) => ({ memberId, reason }));
    return {
        ...base,
        statementAuthorIds: [...new Set([...base.statementAuthorIds, ...authors])],
        namedIds: [...new Set([...base.namedIds, ...[row.other_party_id, row.advocate_id, row.called_id].filter(isId)])],
        extra: [
            ...(base.extra ?? []), ...relations(firstJudges, 'first_bench'), ...relations([row.referred_by_id], 'appellant'),
            ...relations([row.advocate_id], 'advocate'), ...relations([row.called_id], 'called'),
        ],
    };
}

/** The case an appeal is about, and the appealed judgment's id, or null when either is gone. Throws on a failed read. */
export async function firstCaseOf(organizationId: string, row: Pick<CaseRow, 'id' | 'appeal_of_judgment_id'>): Promise<(CaseRead & { judgmentId: string }) | null> {
    const judgmentId = row.appeal_of_judgment_id;
    if (typeof judgmentId !== 'string') return null;
    const { data, error } = await supabase.from('government_judgments').select('case_id')
        .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
    if (error) throw new Error(`firstCaseOf: ${error.code ?? 'read failed'}`);
    const caseId = (data as { case_id?: unknown } | null)?.case_id;
    const first = await readCase(organizationId, caseId);
    return first ? { ...first, judgmentId } : null;
}

/** Everyone who ever sat on a case's bench, whether they left it or not (an appeal's bench has none of them). Throws. */
export async function everSatOnCase(organizationId: string, caseId: string): Promise<number[]> {
    const { data, error } = await supabase.from('government_case_bench').select('member_id')
        .eq('organization_id', organizationId).eq('case_id', caseId)
        .order('member_id', { ascending: true }).limit(BENCH_CAP);
    if (error) throw new Error(`everSatOnCase: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as Array<{ member_id: number }>;
    if (rows.length >= BENCH_CAP) throw new Error('everSatOnCase: too many bench rows to read');
    return [...new Set(rows.map((r) => r.member_id).filter(isId))];
}

/** The disputed finding's columns the court's recusal reads (a Dispute, at the opening and at every redraw). */
export const FINDING_RECUSAL_COLS = 'id, kind, subject_user_id, linked_user_id, complainant_user_id, ban_id, decided_by';

export interface FindingRecusalRow extends CaseRecusalSource {
    decided_by: number | null;
}

/**
 * A Dispute's recusal from the finding it disputes: the People Ops case's complainant, every statement author and
 * named member on its log, and its decider as the decision disputed. The opening and every redraw read it the same
 * way. Throws on a failed read.
 */
export async function findingRecusalOf(organizationId: string, finding: FindingRecusalRow): Promise<Omit<RecusalContext, 'subjectId'>> {
    const ctx = await readCaseRecusalContext(organizationId, finding);
    const decider = isId(finding.decided_by) ? finding.decided_by : ctx.appealedDeciderId;
    return {
        ...(ctx.complainantId !== undefined ? { complainantId: ctx.complainantId } : {}),
        statementAuthorIds: ctx.statementAuthorIds,
        namedIds: ctx.namedIds,
        ...(decider !== undefined ? { appealedDeciderId: decider } : {}),
    };
}

/**
 * The court's recusal context for a case already open (a redraw): what the referral built (the People Ops case's own for an
 * hr basis and for a Dispute, with the finding's decider; the decision maker, the certifier and the candidates for a
 * challenge) plus what the hearing has added since, every statement author, the advocate and the member called (reading
 * 16). Throws on any failed read: a redraw never draws from a guess.
 */
export async function courtRecusalContext(organizationId: string, row: CaseRow, nowIso: string): Promise<RecusalContext> {
    const named = [row.other_party_id, row.advocate_id, row.called_id].filter(isId);
    const relations = (ids: Array<number | null>, reason: string) => ids.filter(isId).map((memberId) => ({ memberId, reason }));
    if (row.basis === 'appeal') return appealRecusalContext(organizationId, row, nowIso);
    const extra = [
        ...relations([row.referred_by_id], 'referrer'), ...relations([row.putter_id], 'putter'),
        ...relations([row.advocate_id], 'advocate'), ...relations([row.called_id], 'called'),
    ];
    const authors = await statementAuthors(organizationId, row.id);
    let subjectId: number | null = row.accused_id;
    let base: Omit<RecusalContext, 'subjectId'> = { statementAuthorIds: [], namedIds: [] };
    if (row.basis === 'hr' && row.hr_case_id !== null) {
        const hrRow = await readCaseAuthRow(organizationId, row.hr_case_id);
        if (!hrRow) throw new Error('courtRecusalContext: the People Ops case is gone');
        const ctx = await readCaseRecusalContext(organizationId, hrRow);
        base = { complainantId: ctx.complainantId, statementAuthorIds: ctx.statementAuthorIds, namedIds: ctx.namedIds, appealedDeciderId: ctx.appealedDeciderId };
    } else if (row.basis === 'subject' && row.hr_case_id !== null) {
        const { data, error } = await supabase.from('hr_applications')
            .select(FINDING_RECUSAL_COLS).eq('organization_id', organizationId).eq('id', row.hr_case_id).maybeSingle();
        if (error) throw new Error(`courtRecusalContext: ${error.code ?? 'read failed'}`);
        const finding = data as unknown as FindingRecusalRow | null;
        if (!finding) throw new Error('courtRecusalContext: the disputed finding is gone');
        base = await findingRecusalOf(organizationId, finding);
    }
    if (row.order_id !== null || row.election_id !== null) {
        const decider = respondentOf(row);
        subjectId = decider;
        if (decider !== null) base = { ...base, appealedDeciderId: decider };
        if (row.order_id !== null) {
            const { data, error } = await supabase.from('government_orders')
                .select('issuer_position_id').eq('organization_id', organizationId).eq('id', row.order_id).maybeSingle();
            if (error) throw new Error(`courtRecusalContext: ${error.code ?? 'read failed'}`);
            const office = (data as { issuer_position_id: number | null } | null)?.issuer_position_id;
            if (isId(office)) extra.push(...relations(await liveSeatHoldersOf(organizationId, [office], nowIso), 'order_office'));
        } else {
            // The officer who certified it sits out, as at the opening.
            const { data: election, error: electionError } = await supabase.from('government_elections')
                .select('certified_by_id').eq('organization_id', organizationId).eq('id', row.election_id as number).maybeSingle();
            if (electionError) throw new Error(`courtRecusalContext: ${electionError.code ?? 'read failed'}`);
            extra.push(...relations([(election as { certified_by_id: number | null } | null)?.certified_by_id ?? null], 'election_officer'));
            const { data, error } = await supabase.from('government_election_candidates')
                .select('user_id').eq('organization_id', organizationId).eq('election_id', row.election_id as number)
                .order('id', { ascending: true }).limit(500);
            if (error || (data ?? []).length >= 500) throw new Error('courtRecusalContext: the candidates could not be read');
            extra.push(...relations(((data ?? []) as Array<{ user_id: number }>).map((c) => c.user_id), 'candidate'));
        }
    }
    if (subjectId === null) subjectId = row.referred_by_id;
    return {
        ...base,
        subjectId,
        statementAuthorIds: [...new Set([...base.statementAuthorIds, ...authors])],
        namedIds: [...new Set([...base.namedIds, ...named])],
        extra,
    };
}
