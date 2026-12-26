import { ANSWER_MIN_HOURS, BENCH_SIZES, EDIT_MINUTES, LAPSE_DAYS, TURN_HOLDER_WORDS, type HearingMode, type JusticeBasis, type StatementRole } from '../../../../lib/justice';
import type { GovCaseRecord, GovCaseStatement } from '../../../../lib/justiceReads';
import type { GovPerson } from '../../../../lib/governmentReads';
import type { StepRailStep } from '../../../shared/ui';

/**
 * The case record's words and rules. Pure: no React. What a viewer may DO is the read's `may` (advice: the hearing's
 * writers decide again); this file only says the hearing in words.
 */

/**
 * The member's rights, numbered 1 to 4 and printed on the page. A Tribunal names no Advocate (a Court names one per
 * case), so its item 3 is the call alone.
 */
export function rightsFor(mode: HearingMode): readonly string[] {
    return Object.freeze([
        'To read the allegation in full before answering',
        `To answer, in their own words, without a time limit shorter than ${ANSWER_MIN_HOURS} hours`,
        mode === 'court'
            ? 'To call one member to speak, and to ask a member to speak for them as their Advocate'
            : 'To call one member to speak',
        'To read the judgment and its reasons, and to appeal once',
    ]);
}

/** Where the case came from, under the allegation (24s: "Referred by HR · case disputed by the member"). */
export const PROVENANCE_WORDS: Readonly<Record<JusticeBasis, string>> = Object.freeze({
    hr: 'Referred by People Ops',
    subject: 'Disputed by the member',
    party: 'Brought by a party',
    seat: 'Brought by an office-holder',
    appeal: 'An appeal against a judgment',
});

/**
 * Who can watch, said to everyone but the accused (who holds the switch). Only an accused member can close a hearing, and
 * only while it is heard (the read's `may.setHearingClosed`), so a case with no accused (an order or election challenge)
 * or one no longer heard never says that anyone can.
 */
export function watchWords(c: Pick<GovCaseRecord['case'], 'closed' | 'accused' | 'stage'>): string {
    if (c.closed) return c.accused ? "Closed at the member's request: only those in the case can read it." : 'Closed: only those in the case can read it.';
    return c.accused && c.stage === 'hearing'
        ? 'Open to anyone who can open Government. Only the member can close it.'
        : 'Open to anyone who can open Government.';
}

/** The page's one chip: the stage in words, a pause or how it ended said as the stage. */
export function statusWords(c: Pick<GovCaseRecord['case'], 'stage' | 'state' | 'paused'>): string {
    if (c.stage === 'hearing') return c.paused ? 'Paused' : 'Hearing';
    if (c.state === 'withdrawn') return 'Withdrawn';
    if (c.state === 'ended') return 'Ended';
    return c.stage === 'decided' ? 'Decided' : c.stage === 'concluded' ? 'Concluded' : 'Lapsed';
}

/** A case no longer heard, said once over the statements. Null while it is being heard. */
export function endLine(c: Pick<GovCaseRecord['case'], 'stage' | 'state' | 'endReason'>): string | null {
    if (c.stage === 'hearing') return null;
    if (c.stage === 'lapsed') return `Lapsed after ${LAPSE_DAYS} days with no judgment. It is entered as not proven.`;
    if (c.state === 'withdrawn' || c.endReason === 'withdrawn') return 'Withdrawn by whoever brought it. No finding was made.';
    if (c.state === 'ended') return 'Ended: the member left. No finding was made.';
    if (c.stage === 'decided') return 'Decided. Some of what the judgment orders is still open.';
    return 'Decided, and everything the judgment orders is settled.';
}

/** A hearing whose bench is short (a seat ended and no judge without a conflict could be drawn). */
export function benchShort(r: Pick<GovCaseRecord, 'bench'> & { case: Pick<GovCaseRecord['case'], 'stage' | 'mode'> }): boolean {
    return r.case.stage === 'hearing' && r.bench.length < BENCH_SIZES[r.case.mode];
}

/** The passage rail (24s): Referred · Bench set · Statements · N of M · Judgment. */
export function passageOf(r: Pick<GovCaseRecord, 'plan' | 'turn' | 'judgmentId'> & { case: Pick<GovCaseRecord['case'], 'stage' | 'state'> }): {
    steps: StepRailStep[]; current: string; done: string[];
} {
    const of = r.plan.length;
    const heard = r.turn ? Math.min(Math.max(r.turn.at - 1, 0), of) : of;
    const stage = r.case.stage;
    const settledNote = stage === 'lapsed' ? 'Lapsed' : stage === 'ended' ? (r.case.state === 'withdrawn' ? 'Withdrawn' : 'Ended') : undefined;
    const steps: StepRailStep[] = [
        { key: 'referred', label: 'Referred' },
        { key: 'bench', label: 'Bench set' },
        { key: 'statements', label: 'Statements', ...(of > 0 ? { count: { done: heard, of } } : {}) },
        { key: 'judgment', label: 'Judgment', ...(settledNote ? { note: settledNote, tone: 'mute' as const } : {}) },
    ];
    if (stage === 'decided' || stage === 'concluded') return { steps, current: 'judgment', done: ['referred', 'bench', 'statements', 'judgment'] };
    if (settledNote) return { steps, current: 'judgment', done: ['referred', 'bench', 'statements', 'judgment'] };
    const atJudgment = r.turn === null || (of > 0 && r.turn.at > of);
    return atJudgment
        ? { steps, current: 'judgment', done: ['referred', 'bench', 'statements'] }
        : { steps, current: 'statements', done: ['referred', 'bench'] };
}

/** The hearing's turn: a statement posted or a turn passed, painted until the next read lands. */
export interface TurnPaint {
    role: StatementRole;
    body: string;
    author: GovPerson | null;
    /** When it was sent (ISO), as the row's date. */
    at: string;
}

/**
 * Whether the viewer may change this statement's text now; their own, the case being heard, under EDIT_MINUTES
 * since it was taken (gov:edit_statement; the server decides again and answers EDIT_WINDOW in words).
 */
export function statementEditable(s: Pick<GovCaseStatement, 'author' | 'createdAt'>, meId: number | null, heard: boolean, nowMs: number): boolean {
    if (!heard || meId === null || s.author?.id !== meId) return false;
    const at = Date.parse(s.createdAt);
    return Number.isFinite(at) && nowMs - at < EDIT_MINUTES * 60_000;
}

/**
 * The role a statement from this viewer carries in the current turn, as the server gives it (`statementRoleFor`): the case
 * put, then the reply; the member's answer, or the Advocate's for them; the member called; the other side; the bench.
 */
export function turnRoleOf(record: GovCaseRecord, meId: number | null): StatementRole {
    const at = record.turn?.at ?? 0;
    switch (record.plan.find((t) => t.turn === at)?.holder) {
        case 'putter': return at === 1 ? 'case' : 'reply';
        case 'accused': return meId !== null && record.case.accused?.id === meId ? 'member' : 'advocate';
        case 'called': return 'called';
        case 'respondent': return 'answer';
        case 'bench': return 'bench';
        default: return 'case';
    }
}

/**
 * The record as it stands once the act lands: the statement in its turn, the turn moved to the next in the plan (the
 * judgment past the last), its due unknown until the read. The turn's own acts (speak, proceed, the call) go with it.
 */
export function paintTurn(record: GovCaseRecord, paint: TurnPaint): GovCaseRecord {
    if (!record.turn) return record;
    const at = record.turn.at;
    const next = record.plan.find((t) => t.turn === at + 1);
    return {
        ...record,
        statements: [...record.statements, { id: `painted-${at}`, role: paint.role, turn: at, author: paint.author, body: paint.body, createdAt: paint.at, editedAt: null }],
        turn: { at: at + 1, dueAt: null, awaiting: TURN_HOLDER_WORDS[next?.holder ?? 'judgment'] },
        may: { ...record.may, speak: false, proceed: false, callMember: false },
    };
}
