// Justice's reads: what each Justice subset answers, and the pure rules its readers and screens share. The readers are
// lib/db/government/reads/justice/**. Pure: no database, no clock.

import type { ListMeta } from '../types.js';
import type { GovBlock, GovOfficeRef, GovPerson } from './governmentReads.js';
import { decodeKeyset, encodeKeyset, isPgInstant, type IntelKeyset } from './intelReads.js';
import {
    JUSTICE_CASE_KINDS, JUSTICE_WORDS, type AdvocateState, type AppealOutcome, type CaseEndReason, type HearingMode, type JusticeBasis,
    type JusticeCaseKind, type JusticeCaseState, type JusticeMode, type StatementRole, type TurnHolder,
} from './justice.js';

// ── The two partitions and the facet ────────────────────────────────────────────

/** The Cases page's stage partition: withdrawn and ended read as one stage. */
export const CASE_STAGES = ['hearing', 'decided', 'concluded', 'lapsed', 'ended'] as const;
export type CaseStage = typeof CASE_STAGES[number];
export const isCaseStage = (v: unknown): v is CaseStage => typeof v === 'string' && (CASE_STAGES as readonly string[]).includes(v);
/** A case's stage from its state. */
export const caseStageOf = (state: JusticeCaseState): CaseStage => (state === 'withdrawn' || state === 'ended' ? 'ended' : state);

/** The Judgments page's finding partition: a lapse is its own word (it is entered not proven, with no text). */
export const JUDGMENT_LIST_FINDINGS = ['not_proven', 'proven', 'proven_no_sanction', 'lapsed'] as const;
export type JudgmentListFinding = typeof JUDGMENT_LIST_FINDINGS[number];
export const isJudgmentListFinding = (v: unknown): v is JudgmentListFinding => typeof v === 'string' && (JUDGMENT_LIST_FINDINGS as readonly string[]).includes(v);

export const isCaseKind = (v: unknown): v is JusticeCaseKind => typeof v === 'string' && (JUSTICE_CASE_KINDS as readonly string[]).includes(v);

// ── The cursor (opened_at or entered_at, then id), handed back exactly as the SQL wrote it ─────────────────────────
// Intelligence's (at, id) keyset, one idiom: opaque on the wire, the instant kept verbatim (a Date would drop microseconds).

export type JusticeCursor = IntelKeyset;
export const encodeJusticeCursor = encodeKeyset;
export const decodeJusticeCursor = decodeKeyset;
export { isPgInstant };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isJusticeUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

// ── gov_cases ───────────────────────────────────────────────────────────────────

/**
 * What a challenge or a removal is about (24s's "STANDING ORDER 4" by the provenance): the order challenged, the
 * election, or the office a removal would end. Null for the other kinds, and for a target its own reader would not show
 * this viewer (another member's draft order) or that is gone: never a withheld row.
 */
export type GovCaseSubject =
    | { kind: 'order'; id: string; number: string | null; title: string }
    | { kind: 'election'; id: number; title: string }
    | { kind: 'office'; office: GovOfficeRef };

/** A subject has the shape the screens draw (the client's landers check it; anything else is a read that failed). */
export function isCaseSubject(v: unknown): v is GovCaseSubject {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const s = v as Record<string, unknown>;
    if (s.kind === 'order') return isJusticeUuid(s.id) && typeof s.title === 'string' && (s.number === null || typeof s.number === 'string');
    if (s.kind === 'election') return Number.isSafeInteger(s.id) && typeof s.title === 'string';
    if (s.kind !== 'office' || !s.office || typeof s.office !== 'object') return false;
    const o = s.office as Record<string, unknown>;
    return Number.isSafeInteger(o.id) && typeof o.name === 'string' && typeof o.abolished === 'boolean';
}

export interface GovCaseRow {
    id: string;
    /** "2026-04" (lib/justice.ts caseRef). */
    ref: string;
    kind: JusticeCaseKind;
    mode: HearingMode;
    stage: CaseStage;
    state: JusticeCaseState;
    accused: GovPerson | null;
    otherParty: GovPerson | null;
    /** What an order or election challenge or a removal is about; null otherwise. */
    subject: GovCaseSubject | null;
    /** A closed hearing: on this list only because the viewer is in it. */
    closed: boolean;
    /** Whether the viewer is in the case. */
    involved: boolean;
    openedAt: string;
    /** When the case reached its stage (the opening, the judgment, the end). */
    stageSince: string | null;
    paused: boolean;
    bench: GovPerson[];
}

export type CaseStageCounts = Record<CaseStage, number>;

export interface GovCasesPage {
    govCases: GovCaseRow[];
    govCasesMeta: ListMeta;
    govCasesNext: string | null;
    /** Each stage's exact count over the cases this viewer may read (the search and kind applied, not the stage). */
    govCasesCounts: CaseStageCounts;
}

// ── gov_my_cases ────────────────────────────────────────────────────────────────

/** Your cases holds this many to a page, and it is the read's only size. */
export const MY_CASES_PAGE = 25;

/** The viewer's own part in a case, from the rule's columns and the live bench (caseRow.ts casePartOf). */
export const CASE_PARTS = ['accused', 'respondent', 'other_party', 'advocate', 'called', 'bench', 'putter', 'referrer'] as const;
export type CasePart = typeof CASE_PARTS[number];
export const isCasePart = (v: unknown): v is CasePart => (CASE_PARTS as readonly unknown[]).includes(v);

/**
 * One of the viewer's own cases: what `gov_case?id=` already shows them, reduced to the line that gets them back to it, and
 * their own part in it. No other person, no allegation and nothing about the draw (tests/justiceYourCases.test.ts holds every
 * other field equal to the record).
 */
export interface GovMyCaseRow {
    id: string;
    ref: string;
    kind: JusticeCaseKind;
    /** What an order or election challenge or a removal is about; null otherwise. */
    subject: GovCaseSubject | null;
    stage: CaseStage;
    /** The record's `may.speak`. */
    yourTurn: boolean;
    part: CasePart;
    openedAt: string;
}

export interface GovMyCasesPage {
    govMyCases: GovMyCaseRow[];
    govMyCasesMeta: ListMeta;
    govMyCasesNext: string | null;
}

// ── gov_judgments ───────────────────────────────────────────────────────────────

export interface GovJudgmentRow {
    id: string;
    caseId: string;
    ref: string;
    kind: JusticeCaseKind;
    mode: HearingMode;
    finding: JudgmentListFinding;
    appealOutcome: AppealOutcome | null;
    isAppeal: boolean;
    /** An appeal replaced it (the replacing judgment is named on its record, to a viewer who may read it). */
    replaced: boolean;
    accused: GovPerson | null;
    otherParty: GovPerson | null;
    enteredAt: string;
}

export type JudgmentFindingCounts = Record<JudgmentListFinding, number>;

export interface GovJudgmentsPage {
    govJudgments: GovJudgmentRow[];
    govJudgmentsMeta: ListMeta;
    govJudgmentsNext: string | null;
    govJudgmentsCounts: JudgmentFindingCounts;
}

// ── gov_case?id= ────────────────────────────────────────────────────────────────

/** What the draw ran for every judge it seats: said the same way for each, never who was set aside or why. */
export const BENCH_CHECK_WORDS: readonly string[] = Object.freeze([
    'Holds a seat that can judge cases',
    'Not a party to the case, and did not bring it',
    'Not the subject, the complainant or anyone named in a statement',
    "Not in the member's chain of command",
    'Did not make the decision being challenged',
]);

export interface GovCaseJudge {
    person: GovPerson | null;
    office: GovOfficeRef | null;
    /** The seat's recorded term end, or null for an open-ended seat. */
    termEndsAt: string | null;
    seatedAt: string;
}

export interface GovCaseDraw {
    drawNo: number;
    reason: 'opening' | 'seat_ended' | 'conflicted';
    /** How many judges could sit: a count only, never who. */
    eligibleCount: number;
    drawn: GovPerson[];
    drawnAt: string;
}

/** Who could sit, and how many were set aside. */
export interface GovCaseDrawAudit {
    drawNo: number;
    eligible: GovPerson[];
    recusedCount: number;
}

export interface GovCaseStatement {
    id: string;
    role: StatementRole;
    turn: number;
    author: GovPerson | null;
    body: string;
    createdAt: string;
    editedAt: string | null;
}

export interface GovCaseTurn {
    turn: number;
    holder: TurnHolder;
}

export interface GovCaseMay {
    speak: boolean;
    proceed: boolean;
    callMember: boolean;
    nameAdvocate: boolean;
    answerAdvocacy: boolean;
    setHearingClosed: boolean;
    withdraw: boolean;
    enterJudgment: boolean;
}

export interface GovCaseRecord {
    case: {
        id: string;
        ref: string;
        kind: JusticeCaseKind;
        mode: HearingMode;
        state: JusticeCaseState;
        stage: CaseStage;
        basis: JusticeBasis;
        allegation: string;
        /** Linked records the reader may open. */
        links: Array<{ kind: string; id: string | number }>;
        accused: GovPerson | null;
        otherParty: GovPerson | null;
        /** What an order or election challenge or a removal is about; null otherwise. */
        subject: GovCaseSubject | null;
        referredBy: GovPerson | null;
        putter: GovPerson | null;
        advocate: { person: GovPerson | null; state: AdvocateState; answersForMember: boolean } | null;
        called: GovPerson | null;
        closed: boolean;
        openedAt: string;
        lapseDueAt: string;
        paused: boolean;
        endedAt: string | null;
        endReason: CaseEndReason | null;
        /** The appealed judgment, for an appeal. */
        appealOfJudgmentId: string | null;
    };
    bench: GovCaseJudge[];
    benchChecks: readonly string[];
    draws: GovCaseDraw[];
    /** Present only for a gov:admin who is no party, referrer, putter, Advocate, member called, judge or challenge's respondent. */
    drawAudit?: GovCaseDrawAudit[];
    statements: GovCaseStatement[];
    plan: GovCaseTurn[];
    /** Where the hearing stands, and whose turn it is in words ("the member's answer"); null once it is no longer heard. */
    turn: { at: number; dueAt: string | null; awaiting: string } | null;
    /** The entered judgment, once there is one. */
    judgmentId: string | null;
    involved: boolean;
    may: GovCaseMay;
}

// ── gov_judgment?id= ────────────────────────────────────────────────────────────

export interface GovJudgmentSignature {
    person: GovPerson | null;
    officeLabel: string;
    kind: 'sign' | 'dissent';
    dissent: string | null;
    signedAt: string;
}

export interface GovJudgmentAction {
    id: string;
    kind: string;
    mode: 'does' | 'owes';
    state: string;
    /** What the line does, or where it went (lib/justice.ts JUDGMENT_LINE_WORDS). */
    words: string;
    /** The permission whose holders answer an owed line; null for a line the app does. */
    desk: string | null;
    answeredAt: string | null;
    answeredBy: GovPerson | null;
    /** The signed reason of a refusal, or a failure's words. */
    answer: string | null;
}

export interface GovJudgmentRef { id: string; ref: string }

export interface GovJudgmentRecord {
    judgment: {
        id: string;
        caseId: string;
        ref: string;
        kind: JusticeCaseKind;
        mode: HearingMode;
        finding: JudgmentListFinding;
        appealOutcome: AppealOutcome | null;
        /** The judgment's text; null for a lapse (its words are lib/justice.ts LAPSE_WORDS). */
        body: string | null;
        enteredAt: string;
        appealDueAt: string | null;
        accused: GovPerson | null;
        otherParty: GovPerson | null;
    };
    signatures: GovJudgmentSignature[];
    actions: GovJudgmentAction[];
    appeal: {
        /** The appeal lodged against this judgment, to a viewer who may read that case. */
        lodged: { caseId: string; ref: string; state: JusticeCaseState } | null;
        /** An appeal replaced this judgment (always said); the replacing judgment, to a viewer who may read it. */
        replaced: boolean;
        replacedBy: GovJudgmentRef | null;
        /** This judgment is an appeal's: the judgment it was about, to a viewer who may read it. */
        appealOf: GovJudgmentRef | null;
    };
    may: { appeal: boolean };
}

// ── gov_justice_setup ───────────────────────────────────────────────────────────

export interface GovJusticeSetup {
    mode: JusticeMode;
    hearsRemoval: boolean;
    /** Whether a government row is saved (a mode can move only then). */
    saved: boolean;
    offices: GovBlock<Array<GovOfficeRef & { seats: number; holders: number }>>;
    /** The distinct live holders of the live judging offices: exact, or unavailable. */
    judges: GovBlock<number>;
    /** The cases being heard that this viewer may read (no closed hearing they are not in). */
    openCases: GovBlock<number>;
}

// ── Per viewer, elsewhere ───────────────────────────────────────────────────────

/** The `government` bundle's Justice keys for this viewer. Null each when unread, never false for "could not tell". */
export interface GovernmentJustice {
    /** The viewer is in a case still being heard or decided with work open. */
    involvedOpen: boolean | null;
    /** A hearing mode is on. */
    mayRefer: boolean | null;
}

/** gov_citizen's Justice lines and gov_overview's judgment-due rows: what a case waits on from this viewer. */
export type JusticeOwedKind = 'answer' | 'turn' | 'sign' | 'judgment';
export interface GovJusticeOwed {
    kind: JusticeOwedKind;
    caseId: string;
    ref: string;
    dueAt: string | null;
}

/** gov_overview's owed desk rows of a judgment (unseat, revoke, void), for whoever holds the act. */
export interface GovJusticeDeskRow {
    sanctionId: string;
    kind: 'seat_removal' | 'order_revoke' | 'election_void';
    since: string;
    /** The judgment that ordered it, to a viewer who may read it; null otherwise (the act is still theirs). */
    judgment: GovJudgmentRef | null;
}

/** The ONE 404 of each reader-decided subset: missing, another org's, closed to you, a Client: the same bytes. */
export const JUSTICE_GONE_WORDS = Object.freeze({
    case: JUSTICE_WORDS.CASE_GONE.words,
    judgment: JUSTICE_WORDS.JUDGMENT_GONE.words,
});
