// tests/justiceRules.test.ts and tests/justiceDraw.test.ts hold the rules. The tracker's kinds, modes and states are
// People Ops', never copied here. Pure: no database, no clock (every instant is passed in), no I/O; the draw's
// randomness is injected.

import { HR_SANCTION_KINDS, type SanctionKind } from './sanctions.js';
import { DISPUTE_WINDOW_DAYS } from './peopleOpsContract.js';

const oneOf = <T extends string>(list: readonly T[]) => (v: unknown): v is T =>
    typeof v === 'string' && (list as readonly string[]).includes(v);

// ── The mode (government_configs) ─────────────────────────────────────────────────

/** government_configs_justice_mode_check: Justice is off, a Tribunal or a Court. */
export const JUSTICE_MODES = ['off', 'tribunal', 'court'] as const;
export type JusticeMode = typeof JUSTICE_MODES[number];
export const isJusticeMode = oneOf(JUSTICE_MODES);

/** government_cases_mode_check: who hears a case, kept for the case's life. */
export const HEARING_MODES = ['tribunal', 'court'] as const;
export type HearingMode = typeof HEARING_MODES[number];
export const isHearingMode = oneOf(HEARING_MODES);

/**
 * The org's mode from its government_configs row. A row without a mode word throws (the reader reads strictly and says
 * it couldn't tell; it never guesses).
 */
export function justiceModeOf(row: { justice_mode?: unknown } | null | undefined): JusticeMode {
    if (row === null || row === undefined) return 'off';
    if (isJusticeMode(row.justice_mode)) return row.justice_mode;
    throw new Error('justiceModeOf: the government row carries no justice mode');
}

// ── The case (government_cases) ───────────────────────────────────────────────────

/** government_cases_kind_check. */
export const JUSTICE_CASE_KINDS = ['contested_conduct', 'member_dispute', 'order_or_election', 'office_removal'] as const;
export type JusticeCaseKind = typeof JUSTICE_CASE_KINDS[number];
export const isJusticeCaseKind = oneOf(JUSTICE_CASE_KINDS);

/** government_cases_state_check. */
export const JUSTICE_CASE_STATES = ['hearing', 'decided', 'concluded', 'lapsed', 'withdrawn', 'ended'] as const;
export type JusticeCaseState = typeof JUSTICE_CASE_STATES[number];

/** government_cases_basis_check (the four referral bases, and an appeal). */
export const JUSTICE_BASES = ['hr', 'subject', 'party', 'seat', 'appeal'] as const;
export type JusticeBasis = typeof JUSTICE_BASES[number];

/**
 * government_cases_basis_kind_check: People Ops and the subject bring contested conduct, a party a member dispute, a
 * seat an order or election challenge or a removal; an appeal keeps its first case's kind.
 */
export const BASIS_KINDS: Readonly<Record<JusticeBasis, readonly JusticeCaseKind[]>> = Object.freeze({
    hr: Object.freeze(['contested_conduct'] as const),
    subject: Object.freeze(['contested_conduct'] as const),
    party: Object.freeze(['member_dispute'] as const),
    seat: Object.freeze(['order_or_election', 'office_removal'] as const),
    appeal: JUSTICE_CASE_KINDS,
});

/** government_cases_advocate_check. An Advocate is named in a Court only. */
export const ADVOCATE_STATES = ['asked', 'accepted', 'declined'] as const;
export type AdvocateState = typeof ADVOCATE_STATES[number];
export const ADVOCATE_MODE: HearingMode = 'court';

/** government_cases_ended_check: the two ending states and the one reason each carries. */
export const CASE_END_REASONS = ['withdrawn', 'member_left'] as const;
export type CaseEndReason = typeof CASE_END_REASONS[number];
export const ENDED_STATE_REASON: Readonly<Record<'withdrawn' | 'ended', CaseEndReason>> = Object.freeze({
    withdrawn: 'withdrawn',
    ended: 'member_left',
});
export const END_NOTE_MAX = 500;

/** government_cases_ref_check: the reference is "<year>-<number>". */
export const CASE_REF_YEAR = Object.freeze({ min: 2000, max: 9999 });
export const CASE_REF_SEQ_MIN = 1;

/** government_cases_turn_check and government_case_statements_turn_check. */
export const CASE_TURN = Object.freeze({ min: 1, max: 16 });

/** government_cases_allegation_check. */
export const ALLEGATION_MAX = 4000;

/** government_cases_links_check: linked, never copied. */
export const CASE_LINKS_MAX = 10;

/** government_cases_subject_key_check: what a case is about; one hearing per key at a time. */
export const SUBJECT_KEY_KINDS = ['member', 'order', 'election', 'seat', 'appeal'] as const;
export type SubjectKeyKind = typeof SUBJECT_KEY_KINDS[number];
export const SUBJECT_KEY_ID_MAX = 64;
export const SUBJECT_KEY_PATTERN = new RegExp(`^(${SUBJECT_KEY_KINDS.join('|')}):[A-Za-z0-9-]{1,${SUBJECT_KEY_ID_MAX}}$`);

/** A subject key ("appeal:<judgment id>", "member:<id>"). Throws when the id does not fit the CHECK. */
export function subjectKey(kind: SubjectKeyKind, id: string | number): string {
    const key = `${kind}:${String(id)}`;
    if (!SUBJECT_KEY_PATTERN.test(key)) throw new Error('subjectKey: the id does not fit a subject key');
    return key;
}

/**
 * The text CHECKs 029 writes as `char_length(x) BETWEEN 1 AND max AND btrim(x) <> ''`: counted in characters (code
 * points, as Postgres counts), and blank only when nothing but spaces (btrim's default set). A writer may trim more.
 */
export function textFits(text: unknown, max: number): text is string {
    if (typeof text !== 'string') return false;
    const n = [...text].length;
    return n >= 1 && n <= max && text.replace(/^ +| +$/g, '') !== '';
}

/** One linked record: its kind and id, each read back through its own gate. */
export interface CaseLink {
    kind: string;
    id: string | number;
}

/** government_cases_links_check: an array of at most 10 objects, each with a string kind and an id. */
export function linksFit(links: unknown): boolean {
    if (!Array.isArray(links) || links.length > CASE_LINKS_MAX) return false;
    return links.every((l) => l !== null && typeof l === 'object' && !Array.isArray(l)
        && typeof (l as Record<string, unknown>).kind === 'string' && Object.prototype.hasOwnProperty.call(l, 'id'));
}

/** What a case is about and who it names: the columns 029's shape CHECKs read. */
export interface CaseShape {
    kind: JusticeCaseKind;
    basis: JusticeBasis;
    accusedId?: number | null;
    otherPartyId?: number | null;
    orderId?: string | null;
    electionId?: number | null;
    holderId?: number | null;
    hrCaseId?: string | null;
    conductRecordId?: number | null;
    appealOfJudgmentId?: string | null;
}
export type CaseShapeProblem = 'basis_kind' | 'accused' | 'parties' | 'subject' | 'holder' | 'appeal' | 'conduct_record' | 'hr_case';

const given = (v: unknown): boolean => v !== null && v !== undefined;

/**
 * government_cases_basis_kind_check, _kind_shape_check and _basis_shape_check, in that order: null when the case fits,
 * else the first problem. Conduct needs an accused; a dispute two distinct parties; a challenge exactly one of an order
 * and an election (and nothing else does); a removal a seat and an accused (and nothing else names a seat); an appeal,
 * and only an appeal, names the judgment it is about; a Dispute names the conduct entry, a People Ops referral its case.
 */
export function caseShapeProblem(c: CaseShape): CaseShapeProblem | null {
    if (!BASIS_KINDS[c.basis].includes(c.kind)) return 'basis_kind';
    if (c.kind === 'contested_conduct' && !given(c.accusedId)) return 'accused';
    if (c.kind === 'member_dispute' && (!given(c.accusedId) || !given(c.otherPartyId) || c.accusedId === c.otherPartyId)) return 'parties';
    const subjects = [c.orderId, c.electionId].filter(given).length;
    if (subjects !== (c.kind === 'order_or_election' ? 1 : 0)) return 'subject';
    if (c.kind === 'office_removal' ? !given(c.holderId) || !given(c.accusedId) : given(c.holderId)) return 'holder';
    if ((c.basis === 'appeal') !== given(c.appealOfJudgmentId)) return 'appeal';
    if (c.basis === 'subject' && !given(c.conductRecordId)) return 'conduct_record';
    if (c.basis === 'hr' && !given(c.hrCaseId)) return 'hr_case';
    return null;
}

/** A case's reference, "2026-04": the year and its number, at least two digits. */
export function caseRef(year: number, seq: number): string {
    if (!Number.isInteger(year) || year < CASE_REF_YEAR.min || year > CASE_REF_YEAR.max
        || !Number.isInteger(seq) || seq < CASE_REF_SEQ_MIN) {
        throw new Error('caseRef: a reference is a year and a number from 1');
    }
    return `${year}-${String(seq).padStart(2, '0')}`;
}

// ── Draws and the bench (government_case_draws, government_case_bench) ───────────────

/** government_case_draws_reason_check. */
export const DRAW_REASONS = ['opening', 'seat_ended', 'conflicted'] as const;
export type DrawReason = typeof DRAW_REASONS[number];

/** government_case_bench_left_reason_check. */
export const BENCH_LEAVE_REASONS = ['seat_ended', 'conflicted', 'left_org', 'case_ended'] as const;
export type BenchLeaveReason = typeof BENCH_LEAVE_REASONS[number];

/** gov_open_case: a Tribunal sits three and a Court one, never fewer. */
export const BENCH_SIZES: Readonly<Record<HearingMode, number>> = Object.freeze({ tribunal: 3, court: 1 });

/** gov_enter_judgment: the live bench's signatures on one version that enter it. */
export const SIGNATURES_TO_ENTER: Readonly<Record<HearingMode, number>> = Object.freeze({ tribunal: 2, court: 1 });

/** An integer in [0, n), uniformly (crypto.randomInt has this shape). Injected so the draw is testable. */
export type DrawRng = (n: number) => number;

export type BenchDraw =
    | { ok: true; eligible: number[]; drawn: number[] }
    | { ok: false; code: 'NO_BENCH'; eligibleCount: number; needed: number };

/**
 * The bench, drawn at random from the eligible: a Fisher-Yates shuffle, cut at `size`, over the eligible ids ascending
 * (the order gov_open_case stores them in), each id once. Fewer eligible than the bench needs is NO_BENCH: never a
 * smaller bench, never a warning. Both lists come back ascending, as the draw is recorded. A repeated or malformed id,
 * a bad size or an rng answer out of range throws: nothing is mended silently.
 */
export function drawBench(eligible: readonly number[], size: number, rng: DrawRng): BenchDraw {
    if (!Number.isInteger(size) || size < 1) throw new Error('drawBench: the bench size is a whole number from 1');
    if (!eligible.every((id) => Number.isSafeInteger(id) && id > 0)) throw new Error('drawBench: eligible is a list of member ids');
    const pool = [...eligible].sort((a, b) => a - b);
    if (pool.some((id, i) => i > 0 && pool[i - 1] === id)) throw new Error('drawBench: a member is eligible once');
    if (pool.length < size) return { ok: false, code: 'NO_BENCH', eligibleCount: pool.length, needed: size };
    const deck = [...pool];
    for (let i = 0; i < size; i++) {
        const left = deck.length - i;
        const r = rng(left);
        if (!Number.isInteger(r) || r < 0 || r >= left) throw new Error('drawBench: the rng answered out of range');
        const j = i + r;
        [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return { ok: true, eligible: pool, drawn: deck.slice(0, size).sort((a, b) => a - b) };
}

// ── The hearing (government_case_statements) ─────────────────────────────────────────

/** government_case_statements_role_check: each turn's statement, and the bench's signed proceed past a turn. */
export const STATEMENT_ROLES = ['case', 'member', 'advocate', 'called', 'reply', 'bench', 'answer', 'proceed'] as const;
export type StatementRole = typeof STATEMENT_ROLES[number];

/** government_case_statements_body_check. */
export const STATEMENT_MAX = 8000;

/** Who holds a turn: the one putting the case, the accused, the member they called, the side answering, the bench. */
export type TurnHolder = 'putter' | 'accused' | 'called' | 'respondent' | 'bench';

export interface PlannedTurn {
    /** 1-based, the number a statement in this turn carries. */
    turn: number;
    holder: TurnHolder;
    /** The roles a statement in this turn may carry (in a Court the accused's Advocate may answer for them). */
    roles: readonly StatementRole[];
    /** The least time the turn stays open before the bench may proceed past it with a reason. */
    minHours: number;
    /** The accused's answer: its window starts at the later of delivery and the end of a recorded away. */
    answer: boolean;
}

/**
 * The turns of a hearing, in order. A Court: the case is put, the member (or the Advocate they choose) answers, the
 * member they called speaks, the reply, the bench's questions. A Tribunal: the case, the member, the called member. A
 * challenge to an order or election names no accused, and an appeal is heard on the record, so neither has the member's
 * answer or a call: the side that made the decision (or the other side of the appeal) answers in their place.
 * `hasCalled` counts only where there is an accused to call someone.
 */
export function turnPlan(mode: HearingMode, kind: JusticeCaseKind, hasCalled: boolean, isAppeal: boolean): readonly PlannedTurn[] {
    const steps: Array<Omit<PlannedTurn, 'turn'>> = [{ holder: 'putter', roles: ['case'], minHours: TURN_HOURS, answer: false }];
    if (isAppeal || kind === 'order_or_election') {
        steps.push({ holder: 'respondent', roles: ['answer'], minHours: TURN_HOURS, answer: false });
    } else {
        steps.push({ holder: 'accused', roles: mode === ADVOCATE_MODE ? ['member', 'advocate'] : ['member'], minHours: ANSWER_MIN_HOURS, answer: true });
        if (hasCalled) steps.push({ holder: 'called', roles: ['called'], minHours: TURN_HOURS, answer: false });
    }
    if (mode === 'court') {
        steps.push({ holder: 'putter', roles: ['reply'], minHours: TURN_HOURS, answer: false });
        steps.push({ holder: 'bench', roles: ['bench'], minHours: TURN_HOURS, answer: false });
    }
    return Object.freeze(steps.map((s, i) => Object.freeze({ ...s, roles: Object.freeze([...s.roles]), turn: i + 1 })));
}

/** Whose turn it is, as NOT_YOUR_TURN says it ("Waiting on: the bench."); never a name. Past the last turn: the judgment. */
export const TURN_HOLDER_WORDS: Readonly<Record<TurnHolder | 'judgment', string>> = Object.freeze({
    putter: 'the one putting the case',
    accused: "the member's answer",
    called: 'the member called',
    respondent: 'the other side',
    bench: 'the bench',
    judgment: 'the judgment',
});

/** The turn the case is at, or null once every turn has been heard (the judgment is then due). */
export function plannedTurnAt(plan: readonly PlannedTurn[], turn: number): PlannedTurn | null {
    return Number.isInteger(turn) && turn >= 1 && turn <= plan.length ? plan[turn - 1] : null;
}

/**
 * Is the judgment due at this turn? Once every turn has been heard, or while the bench holds the turn (a Court's
 * questions): the bench may enter then, and that is when "a judgment is due" is raised.
 */
export function judgmentDueAt(plan: readonly PlannedTurn[], turn: number): boolean {
    const at = plannedTurnAt(plan, turn);
    return at === null ? turn > plan.length : at.holder === 'bench';
}

/** The role a statement in this turn carries: the turn's own, or 'advocate' when the accused's Advocate answers. */
export function statementRoleFor(turn: PlannedTurn, byAdvocate: boolean): StatementRole {
    if (!byAdvocate) return turn.roles[0];
    if (!turn.roles.includes('advocate')) throw new Error("statementRoleFor: an advocate answers in the member's court turn only");
    return 'advocate';
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * When a turn opening at `nowMs` is due: at least its hours (72) from its start. The accused's answer starts at the later
 * of delivery and the end of a recorded away: `awayLastDay` is the away's last day ('YYYY-MM-DD', UTC), so the window
 * starts the next UTC midnight. A due is never a timeout: the bench may proceed past it with a reason, and until then the
 * holder may still speak.
 */
export function turnDueAt(turn: PlannedTurn, nowMs: number, awayLastDay: string | null): string {
    if (!Number.isFinite(nowMs)) throw new Error('turnDueAt: now is not an instant');
    let start = nowMs;
    if (turn.answer && awayLastDay !== null) {
        const day = DAY_RE.test(awayLastDay) ? Date.parse(`${awayLastDay}T00:00:00.000Z`) : NaN;
        if (!Number.isFinite(day)) throw new Error('turnDueAt: the away is not a day');
        start = Math.max(nowMs, day + DAY_MS);
    }
    return new Date(start + turn.minHours * HOUR_MS).toISOString();
}

// ── The judgment (government_judgments, government_judgment_signatures) ──────────────

/** government_judgments_state_check. */
export const JUDGMENT_STATES = ['draft', 'entered'] as const;
export type JudgmentState = typeof JUDGMENT_STATES[number];

/** government_judgments_finding_check. */
export const JUDGMENT_FINDINGS = ['not_proven', 'proven', 'proven_no_sanction'] as const;
export type JudgmentFinding = typeof JUDGMENT_FINDINGS[number];
export const isJudgmentFinding = oneOf(JUDGMENT_FINDINGS);

/** government_judgments_appeal_outcome_check: an appeal's judgment upholds or replaces the first. */
export const APPEAL_OUTCOMES = ['upheld', 'replaced'] as const;
export type AppealOutcome = typeof APPEAL_OUTCOMES[number];

/** government_judgments_body_check (a lapse has no body). */
export const JUDGMENT_BODY_MAX = 12000;

/** government_judgments_lapsed_check: a lapse is entered, not proven. */
export const LAPSE_FINDING: JudgmentFinding = 'not_proven';

/** government_judgment_signatures_kind_check, _dissent_check and _office_label_check. */
export const SIGNATURE_KINDS = ['sign', 'dissent'] as const;
export type SignatureKind = typeof SIGNATURE_KINDS[number];
export const DISSENT_MAX = 4000;
export const OFFICE_LABEL_MAX = 200;

/** One remedy a judge may pick, and whether the form starts with it ticked. */
export interface RemedyOffer {
    kind: SanctionKind;
    preselected: boolean;
}

/**
 * The remedies a judgment may carry. Only Proven carries any: Not proven carries none, and Proven, no sanction writes
 * the finding and nothing else. Contested conduct, a member dispute and a removal offer the personal sanctions, a
 * removal with its seat already ticked; a challenge offers only its own revoke or void, so `subject` names whether it is
 * an order or an election. A Dispute's form lists People Ops' own sanctions instead.
 */
export function sanctionsFor(kind: JusticeCaseKind, finding: JudgmentFinding, subject?: 'order' | 'election'): readonly RemedyOffer[] {
    if (kind === 'order_or_election' && subject !== 'order' && subject !== 'election') {
        throw new Error('sanctionsFor: a challenge names its order or election');
    }
    if (finding !== 'proven') return Object.freeze([]);
    if (kind === 'order_or_election') {
        return Object.freeze([Object.freeze({ kind: subject === 'order' ? 'order_revoke' : 'election_void', preselected: false } as const)]);
    }
    return Object.freeze(HR_SANCTION_KINDS.map((k) => Object.freeze({ kind: k, preselected: kind === 'office_removal' && k === 'seat_removal' })));
}

// ── Timings ──────────────────────────────────────────────────────────────────────

/** gov_open_case: a hearing with no judgment in 30 days lapses in the accused's favour. */
export const LAPSE_DAYS = 30;
/** The accused's answer stays open at least 72 hours (the member's printed right). */
export const ANSWER_MIN_HOURS = 72;
/** Each other turn: 72 hours (gov_open_case's first turn), then the bench may proceed past it with a reason. */
export const TURN_HOURS = 72;
/** gov_enter_judgment: the appeal window, from entry (none on an appeal's judgment). */
export const APPEAL_DAYS = 14;
/** The subject's Dispute of a People Ops finding, from its decision. */
export const DISPUTE_DAYS = DISPUTE_WINDOW_DAYS;
/** private.gov_case_statement_locked: a statement's text may change for 15 minutes. */
export const EDIT_MINUTES = 15;

// ── Lapse and pause ──────────────────────────────────────────────────────────────

/** The words a lapsed judgment reads (it has no body of its own). */
export const LAPSE_WORDS = Object.freeze({
    hearing: `Lapsed: not proven. No judgment was entered within ${LAPSE_DAYS} days.`,
    appealReplaced: 'Lapsed on appeal: not proven.',
    appealUpheld: 'Lapsed on appeal. The judgment stands.',
});

export interface LapseOutcome {
    finding: JudgmentFinding;
    /** Null for a first hearing; an appeal's lapse upholds or replaces the first judgment. */
    appealOutcome: AppealOutcome | null;
    words: string;
}

/**
 * What a lapse writes. A first hearing lapses not proven. An appeal lapses in the accused's favour: a first judgment
 * against them (proven, or proven with no sanction) is replaced by the lapse, one in their favour (not proven) is
 * upheld.
 */
export function lapseOutcome(appealOf: { finding: JudgmentFinding } | null): LapseOutcome {
    if (appealOf === null) return { finding: LAPSE_FINDING, appealOutcome: null, words: LAPSE_WORDS.hearing };
    return appealOf.finding === 'not_proven'
        ? { finding: LAPSE_FINDING, appealOutcome: 'upheld', words: LAPSE_WORDS.appealUpheld }
        : { finding: LAPSE_FINDING, appealOutcome: 'replaced', words: LAPSE_WORDS.appealReplaced };
}

/**
 * gov_justice_pause: Government off pauses every hearing and every case whose entered judgment's appeal window is still
 * open, whatever the case's state.
 */
export function pauseCovers(c: { state: JusticeCaseState; appealDueAt: string | null }, now: string | Date): boolean {
    if (c.state === 'hearing') return true;
    return c.appealDueAt !== null && new Date(c.appealDueAt).getTime() > new Date(now).getTime();
}

/**
 * gov_justice_resume: a paused clock (a turn, the answer, the lapse, the appeal window) moves on by the time it was
 * paused; never back (a resume stamped before its pause moves nothing). A clock not set stays unset.
 */
export function resumeShift(due: string | null, pausedAt: string, resumedAt: string): string | null {
    if (due === null) return null;
    const paused = Math.max(new Date(resumedAt).getTime() - new Date(pausedAt).getTime(), 0);
    const at = new Date(due).getTime();
    if (!Number.isFinite(at) || !Number.isFinite(paused)) throw new Error('resumeShift: an instant is not a date');
    return new Date(at + paused).toISOString();
}

// ── Refusals in words (British spelling, sentence case, no em dash) ─────────

export const JUSTICE_REFUSALS = [
    'JUSTICE_OFF', 'NOT_A_REFERRER', 'CASE_OPEN', 'NO_BENCH', 'NOT_IN_GAME', 'NOT_YOUR_TURN', 'EDIT_WINDOW', 'NOT_BENCH',
    'BENCH_REDRAWN', 'APPEAL_CLOSED', 'ALREADY_APPEALED', 'ACTION_ANSWERED', 'CANT_BE_NAMED', 'CASE_GONE', 'JUDGMENT_GONE',
    'BENCH_STALE', 'CASE_CLOSED', 'JUSTICE_PAUSED', 'DRAFT_MOVED', 'SIGNATURES_SHORT', 'STATEMENT_LOCKED', 'STATEMENT_PERMANENT',
    // The referral's own refusals and the mode setting's.
    'TARGET_GONE', 'DISPUTE_CLOSED', 'ALREADY_DISPUTED', 'NO_GOVERNMENT', 'OFFICE_NAME_TAKEN',
    'TURN_OPEN', 'NOT_ACCUSED', 'NOT_ASKED', 'NO_ADVOCATE', 'ADVOCATE_NOT_NEEDED', 'ANSWER_GIVEN', 'ALREADY_CALLED', 'NOT_REFERRER',
    'BAD_STATEMENT', 'BAD_REASON',
    // The judgment's own.
    'JUDGMENT_NOT_DUE', 'BAD_FINDING', 'BAD_JUDGMENT', 'BAD_SANCTION', 'FINE_OFF', 'MODULE_OFF', 'BAD_DISSENT', 'ALREADY_SIGNED',
    'NO_DRAFT',
    'NOT_APPELLANT', 'BAD_GROUNDS',
] as const;
export type JusticeRefusal = typeof JUSTICE_REFUSALS[number];

export const JUSTICE_WORDS: Readonly<Record<JusticeRefusal, Readonly<{ status: number; words: string }>>> = Object.freeze({
    JUSTICE_OFF: { status: 409, words: "Justice is off. New cases can't be raised." },
    NOT_A_REFERRER: { status: 403, words: "You can't refer this kind of case." },
    CASE_OPEN: { status: 409, words: "There's already an open case about this." },
    NO_BENCH: { status: 409, words: 'Not enough judges without a conflict to hear this case.' },
    NOT_IN_GAME: { status: 400, words: 'The court hears conduct in the game only. Take anything else to People Ops.' },
    NOT_YOUR_TURN: { status: 409, words: "It's not your turn." },
    EDIT_WINDOW: { status: 409, words: `A statement can be changed for ${EDIT_MINUTES} minutes. Add a new one instead.` },
    NOT_BENCH: { status: 403, words: 'Only the judges on this case can do that.' },
    BENCH_REDRAWN: { status: 409, words: 'A judge on this case had a conflict, so a new judge was drawn. Read the case again.' },
    APPEAL_CLOSED: { status: 409, words: 'The time to appeal has passed.' },
    ALREADY_APPEALED: { status: 409, words: 'This judgment has already been appealed.' },
    ACTION_ANSWERED: { status: 409, words: 'That has already been answered.' },
    CANT_BE_NAMED: { status: 400, words: "That person can't be named in a case." },
    CASE_GONE: { status: 404, words: 'That case is no longer available.' },
    JUDGMENT_GONE: { status: 404, words: 'That judgment is no longer available.' },
    BENCH_STALE: { status: 409, words: "A judge's seat changed while the bench was being drawn. Try again." },
    CASE_CLOSED: { status: 409, words: 'This case is no longer being heard.' },
    JUSTICE_PAUSED: { status: 409, words: 'Government is off, so this case is paused.' },
    DRAFT_MOVED: { status: 409, words: 'The draft changed while you had it open. Read it again.' },
    SIGNATURES_SHORT: { status: 409, words: `It's entered once ${SIGNATURES_TO_ENTER.tribunal} judges have signed the same text.` },
    STATEMENT_LOCKED: { status: 409, words: "Only a statement's text can change, and only for a short while." },
    STATEMENT_PERMANENT: { status: 409, words: "A statement can't be deleted." },
    TARGET_GONE: { status: 404, words: 'What this case would be about is no longer available.' },
    DISPUTE_CLOSED: { status: 409, words: `The time to dispute this finding has passed. A finding can be disputed for ${DISPUTE_WINDOW_DAYS} days.` },
    ALREADY_DISPUTED: { status: 409, words: 'This finding has already been disputed.' },
    NO_GOVERNMENT: { status: 409, words: 'Set up the government first. Justice is part of it.' },
    OFFICE_NAME_TAKEN: { status: 409, words: 'An office with that name already exists. Let it judge cases, or rename it, then try again.' },
    TURN_OPEN: { status: 409, words: 'This turn is still open. The bench can move on once its time has passed.' },
    NOT_ACCUSED: { status: 403, words: 'Only the member this case is about can do that.' },
    NOT_ASKED: { status: 403, words: "You weren't asked to be the advocate in this case." },
    NO_ADVOCATE: { status: 409, words: 'Only a court case has an advocate.' },
    ADVOCATE_NOT_NEEDED: { status: 409, words: 'The bench names an advocate only when the member asked for one and nobody accepted.' },
    ANSWER_GIVEN: { status: 409, words: "The member's turn to answer has passed, so that can't change now." },
    ALREADY_CALLED: { status: 409, words: 'A member has already been called in this case.' },
    NOT_REFERRER: { status: 403, words: 'Only whoever brought this case can withdraw it.' },
    BAD_STATEMENT: { status: 400, words: `Write the statement, in up to ${STATEMENT_MAX} characters.` },
    BAD_REASON: { status: 400, words: `Give a reason, in up to ${END_NOTE_MAX} characters.` },
    JUDGMENT_NOT_DUE: { status: 409, words: 'The judgment is due once every turn has been heard.' },
    BAD_FINDING: { status: 400, words: 'Choose a finding: not proven, proven, or proven with no sanction.' },
    BAD_JUDGMENT: { status: 400, words: `Write the judgment, in up to ${JUDGMENT_BODY_MAX} characters.` },
    BAD_SANCTION: { status: 400, words: "That sanction can't be part of this judgment." },
    FINE_OFF: { status: 409, words: "Finances is off, so a fine can't be part of a judgment." },
    MODULE_OFF: { status: 409, words: 'Kit, listings and hull loans can be suspended only while their module is on.' },
    BAD_DISSENT: { status: 400, words: `Write the dissent, in up to ${DISSENT_MAX} characters.` },
    ALREADY_SIGNED: { status: 409, words: 'You have already signed or dissented on this text.' },
    NO_DRAFT: { status: 409, words: 'There is no draft judgment to sign yet.' },
    NOT_APPELLANT: { status: 403, words: 'Only the member it is about, the other side, or whoever brought the case can appeal it.' },
    BAD_GROUNDS: { status: 400, words: `Say why you are appealing, in up to ${ALLEGATION_MAX} characters.` },
});

/**
 * SIGNATURES_SHORT in the words of the mode: a Tribunal waits for a second signature on the same text; a Court's one
 * judge is short only when they dissented from the text they are entering, so a new version is what enters.
 */
export function signaturesShortWords(mode: HearingMode): string {
    return mode === 'court'
        ? 'You dissented from this text, so it cannot be entered. Save a new version to enter it.'
        : JUSTICE_WORDS.SIGNATURES_SHORT.words;
}

/** NOT_YOUR_TURN's sibling for the judgment: due once every turn is heard (the Court's bench turn included). */
export function judgmentNotDueWords(whose: string): string {
    return `${JUSTICE_WORDS.JUDGMENT_NOT_DUE.words} Waiting on: ${whose}.`;
}

// ── The judgment's sanctions: the fine's ledger line and what each line will do ──────────

/** The court's fine on the treasury spine: source government, this source id, category fine, a receivable. */
export const judgmentFineSourceIdOf = (judgmentId: string): string => `judgment:${judgmentId}`;
/** A collected fine paid back after its judgment is undone: a pending payout the Finances desk approves. */
export const judgmentRefundSourceIdOf = (judgmentId: string): string => `judgment:${judgmentId}:refund`;
/** The fine's ledger note: the case's reference only, never the reasons. */
export const judgmentFineNotesOf = (ref: string): string => `Fine · case ${ref}`;
export const judgmentRefundNotesOf = (ref: string): string => `Fine refund · case ${ref}`;
/** A case reference as caseRef writes it ("2026-04"); a fine's note carries nothing else. */
export const CASE_REF_PATTERN = /^\d{4}-\d{2,}$/;

/** What each line of a judgment will do, said before the click and on the answer after it. */
export const JUDGMENT_LINE_WORDS = Object.freeze({
    conduct: 'Recorded on their conduct record now',
    fine: 'On the treasury desk as a receivable',
    suspension: 'Suspended now',
    seatNow: 'Removed now',
    govAdmin: 'Sent to the government administrator',
    electoral: 'Sent to the electoral officers',
    orgRemoval: 'Sent to whoever can ban members',
    rank: 'Sent to whoever can change ranks',
    transfer: "Sent to the unit's leads as a transfer",
    keepEntry: 'Their People Ops entry stays',
    withdrawEntry: 'Their People Ops entry is withdrawn',
    undoNow: 'Undone now',
    undoOwed: 'Sent to its desk to be put right',
    stays: 'Stays as it is',
});

/**
 * The draft version a judgment's tracker row was planned for (its `v<n>-…` item key, lib/db/government/justice/actions.ts),
 * or null for a row no draft planned (the court's put-right rows, a lapse's undo rows). Only the entered version's rows
 * are ever carried out.
 */
export function judgmentKeyVersion(itemKey: unknown): number | null {
    if (typeof itemKey !== 'string') return null;
    const m = /^v([1-9]\d{0,8})-/.exec(itemKey);
    return m ? Number(m[1]) : null;
}

/** A replacing appeal's reason on what it withdraws or lifts. */
export const APPEAL_UNDO_REASON = 'Overturned on appeal';

/** A line carried out that could not be, for good: its words are printed on the judgment (the row's answer). */
export const JUDGMENT_EFFECT_WORDS = Object.freeze({
    financesOff: "Finances was off, so the fine wasn't put on the treasury desk.",
    accountClosed: "The account was closed, so the fine wasn't put on the treasury desk.",
    moduleOff: "Its module was off, so the suspension wasn't applied.",
    seatEnded: 'The seat had already ended.',
    memberLeft: 'The member had left.',
    refundReversed: 'The treasury desk reversed the refund payout.',
});

/**
 * The refusals that say a read failed (503, so never in JUSTICE_WORDS' 4xx table): the court never decides on a
 * partial answer. The mode is read strictly; the pool and the people a case names likewise.
 */
export const JUSTICE_UNREAD_WORDS = Object.freeze({
    mode: "Couldn't check whether Justice is on.",
    bench: "Couldn't check which judges can sit. Try again.",
    named: "Couldn't check who can be named in a case. Try again.",
    hearing: "Couldn't read the case. Try again.",
});

/** The bench forecast the referral dialog shows before the click. */
export function benchForecastWords(eligibleCount: number, benchSize: number): string {
    return `${eligibleCount} ${eligibleCount === 1 ? 'judge' : 'judges'} can sit; a bench of ${benchSize} will be drawn at random.`;
}

/**
 * The office a move to a hearing mode creates when no live office can judge, in a Judicial branch (created when the org
 * has none), Appointed, through the existing branch and office writers so 022's triggers apply.
 */
export const JUDICIAL_BRANCH_NAME = 'Judiciary';
export const JUDGING_OFFICE_BY_MODE: Readonly<Record<HearingMode, Readonly<{ name: string; seats: number }>>> = Object.freeze({
    tribunal: Object.freeze({ name: 'Tribunal member', seats: BENCH_SIZES.tribunal }),
    court: Object.freeze({ name: 'Judge', seats: BENCH_SIZES.court }),
});

/** NO_BENCH's second sentence, by where the case came from. */
export function noBenchWords(basis: JusticeBasis): string {
    const tail = basis === 'hr' ? 'It stays with People Ops.' : basis === 'appeal' ? 'The judgment stands.' : "It can't be heard.";
    return `${JUSTICE_WORDS.NO_BENCH.words} ${tail}`;
}

/** NOT_YOUR_TURN with whose turn it is ("Waiting on: the bench."). */
export function notYourTurnWords(whose: string): string {
    return `${JUSTICE_WORDS.NOT_YOUR_TURN.words} Waiting on: ${whose}.`;
}

/** Each P0001 word 029's functions and trigger raise, and the refusal a writer answers it with. */
export const JUSTICE_RAISES: Readonly<Record<string, JusticeRefusal>> = Object.freeze({
    case_open: 'CASE_OPEN',
    appeal_lodged: 'ALREADY_APPEALED',
    bench_stale: 'BENCH_STALE',
    case_not_hearing: 'CASE_CLOSED',
    paused: 'JUSTICE_PAUSED',
    not_bench: 'NOT_BENCH',
    draft_moved: 'DRAFT_MOVED',
    signatures_short: 'SIGNATURES_SHORT',
    statement_locked: 'STATEMENT_LOCKED',
    edit_window: 'EDIT_WINDOW',
    statement_permanent: 'STATEMENT_PERMANENT',
});

/** How a case ended, as the record says it. */
export const END_REASON_WORDS: Readonly<Record<CaseEndReason, string>> = Object.freeze({
    withdrawn: 'Withdrawn',
    member_left: 'Ended: the member left',
});

// ── Words other modules draw ───────────────────────────────────────────

/**
 * Said to the member before they dispute a finding (and to whoever appeals): a judgment is read by every member who can
 * open Government, never outside the org, never on a member chip, the directory or a public page.
 */
export const JUDGMENTS_PUBLISHED_WORDS = 'Judgments are published, with their reasons, to every member who can open Government.';

/** What a hearing waits on from this member, as the home strip and the Overview say it ("Case 2026-04: your answer"). */
export function justiceOwedWords(kind: 'answer' | 'turn' | 'sign' | 'judgment', ref: string): string {
    switch (kind) {
        case 'answer': return `Case ${ref} waits on your answer`;
        case 'turn': return `Case ${ref} waits on your statement`;
        case 'sign': return `Case ${ref}: sign or dissent the draft judgment`;
        default: return `Case ${ref}: judgment due`;
    }
}

/** An owed act of a judgment on the Overview: "Unseat the holder, as judgment 2026-04 ordered" (no ref when unreadable). */
export function judgmentOrderedWords(kind: 'seat_removal' | 'order_revoke' | 'election_void', ref: string | null): string {
    const act = kind === 'seat_removal' ? 'Unseat the holder' : kind === 'order_revoke' ? 'Revoke the order' : 'Void the election';
    return `${act}, as ${ref ? `judgment ${ref}` : 'a judgment'} ordered`;
}

/** The member record's Conduct block), pure so the screens that draw them read one rule. */
export const removalRecommendedWords = (ref: string): string => `Removal recommended by judgment ${ref}`;
export const byJudgmentWords = (ref: string): string => `By judgment ${ref}`;
/** A Dispute decided Proven, or Proven with no sanction, keeps the entry. */
export const upheldByJudgmentWords = (ref: string): string => `Upheld by judgment ${ref}`;
export const DISPUTED_WORD = 'Disputed';
