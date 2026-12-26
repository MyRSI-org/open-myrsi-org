// People Ops reads, pure: the shapes the readers answer, their words, the page sizes and the query values' parsers.
// lib/db/peopleOpsReads/** reads; api/query.ts checks every value here before a reader runs (a 400, never a silent
// empty). Plain module, type-only imports, so it compiles under both tsconfigs (the screens read the shapes).

import type { ListMeta } from '../types.js';
import { CASE_KINDS, CASE_SOURCES, CASE_TIERS, type CaseKind, type CaseSource, type CaseTier } from './peopleOps.js';
import type { RecusedWhy } from './recusalWords.js';

// ── Words ────────────────────────────────────────────────────────────────────────

/** ONE 404 for a case that is missing, another org's, or one the viewer may not see. */
export const PEOPLE_CASE_GONE = "That case wasn't found.";
/** ONE 404 for a member id that is not a member of this org. */
export const PEOPLE_MEMBER_GONE = 'That member is not here.';
/** ONE 404 for an appeal that is missing, another org's, or one the viewer may not see. */
export const BAN_APPEAL_GONE = "That appeal wasn't found.";

// ── Paging ───────────────────────────────────────────────────────────────────────

/** A page holds 25, 50 or 100 rows (the kit Pager's sizes); 25 when none is asked. */
export const PEOPLE_PAGE_SIZES = [25, 50, 100] as const;
export const PEOPLE_PAGE_DEFAULT = 25;

export function parsePeoplePageSize(raw: unknown): number | null {
    if (raw === undefined || raw === null || raw === '') return PEOPLE_PAGE_DEFAULT;
    if (typeof raw !== 'string' || !/^[0-9]{1,3}$/.test(raw)) return null;
    const n = Number(raw);
    return (PEOPLE_PAGE_SIZES as readonly number[]).includes(n) ? n : null;
}

/** An instant as PostgREST emits one (verbatim in a cursor: a Date round-trip would drop microseconds). */
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPeopleUuid = (raw: unknown): raw is string => typeof raw === 'string' && UUID_RE.test(raw);
/**
 * A withheld row's opaque handle (lib/caseHandle.ts seals and opens it on the server): `h1_` and base64url. It stands in
 * for the id a withheld row never carries, and for a cursor that would name a row the viewer was not shown; it opens only
 * for the org and the viewer it was made for, inside a day. Case-sensitive: never lower-cased.
 */
export const CASE_HANDLE_RE = /^h1_[A-Za-z0-9_-]{40,400}$/;
export const isCaseHandle = (raw: unknown): raw is string => typeof raw === 'string' && CASE_HANDLE_RE.test(raw);
const isInstant = (raw: string): boolean => INSTANT_RE.test(raw) && !Number.isNaN(Date.parse(raw));

/**
 * The register's cursor, `band|at|id|asOf`: the band the last row sat in (`o` overdue, `r` the rest), its created_at, its
 * id, and the instant the walk's first page split the bands at. Every later page splits them at that same instant, so a
 * case that falls due between pages keeps its place in the walk and is shown once. Open cases read overdue first, then
 * the rest, each oldest first; decided cases one band, newest first. Never a due date. A cursor that would name a row the
 * viewer was not shown readable (a withheld row) is sent sealed instead (a `casework-cursor` handle), so no `next`
 * carries a withheld row's id or age. A cursor without its instant is malformed.
 */
export type CaseworkBand = 'o' | 'r';
export interface CaseworkCursor { band: CaseworkBand; at: string; id: string; asOf: string }

export function parseCaseworkCursor(raw: unknown): CaseworkCursor | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 130) return 'bad';
    const m = /^([or])\|([^|]+)\|([^|]+)\|([^|]+)$/.exec(raw);
    if (!m || !isInstant(m[2]) || !isPeopleUuid(m[3]) || !isInstant(m[4])) return 'bad';
    return { band: m[1] as CaseworkBand, at: m[2], id: m[3].toLowerCase(), asOf: m[4] };
}

export const caseworkCursorOf = (band: CaseworkBand, row: { createdAt: string; id: string }, asOf: string): string =>
    `${band}|${row.createdAt}|${row.id}|${asOf}`;

/** A created-order list's cursor (newest first: created_at, then id), `at|id`. */
export interface CreatedCursor { at: string; id: string }

export function parseCreatedCursor(raw: unknown, idShape: 'uuid' | 'int' = 'uuid'): CreatedCursor | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 80) return 'bad';
    const bar = raw.indexOf('|');
    if (bar < 0) return 'bad';
    const at = raw.slice(0, bar);
    const id = raw.slice(bar + 1);
    if (!isInstant(at)) return 'bad';
    if (idShape === 'uuid' ? !isPeopleUuid(id) : !/^[1-9][0-9]{0,15}$/.test(id)) return 'bad';
    return { at, id: id.toLowerCase() };
}

export const createdCursorOf = (row: { createdAt: string; id: string | number }): string => `${row.createdAt}|${row.id}`;

/** The interviews' cursor (newest slot first, one awaiting its slot first of all, then id): `scheduled_at|id`, `-` for no slot. */
export interface InterviewCursor { at: string | null; id: string }

export function parseInterviewCursor(raw: unknown): InterviewCursor | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 80) return 'bad';
    const bar = raw.indexOf('|');
    if (bar < 0) return 'bad';
    const at = raw.slice(0, bar);
    const id = raw.slice(bar + 1);
    if (at !== '-' && !isInstant(at)) return 'bad';
    if (!isPeopleUuid(id)) return 'bad';
    return { at: at === '-' ? null : at, id: id.toLowerCase() };
}

export const interviewCursorOf = (row: { scheduledAt: string | null; id: string }): string => `${row.scheduledAt ?? '-'}|${row.id}`;

// ── Facets ───────────────────────────────────────────────────────────────────────

/** One of `list`, or null when none was asked; 'bad' for anything else. */
function oneOfOrNone<T extends string>(raw: unknown, list: readonly T[]): T | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    return typeof raw === 'string' && (list as readonly string[]).includes(raw) ? raw as T : 'bad';
}

export const parseCaseKind = (raw: unknown): CaseKind | null | 'bad' => oneOfOrNone(raw, CASE_KINDS);
export const parseCaseTier = (raw: unknown): CaseTier | null | 'bad' => oneOfOrNone(raw, CASE_TIERS);
export const parseCaseSource = (raw: unknown): CaseSource | null | 'bad' => oneOfOrNone(raw, CASE_SOURCES);

/** The register's states: undecided (no outcome, or referred to command) or decided. */
export const CASEWORK_STATES = ['open', 'closed'] as const;
export type CaseworkState = typeof CASEWORK_STATES[number];
export const parseCaseworkState = (raw: unknown): CaseworkState | null | 'bad' => oneOfOrNone(raw, CASEWORK_STATES);

/** The owner facet: mine, nobody's, or one member's id. */
export type OwnerFacet = 'me' | 'none' | number;
export function parseOwnerFacet(raw: unknown): OwnerFacet | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (raw === 'me' || raw === 'none') return raw;
    if (typeof raw !== 'string' || !/^[1-9][0-9]{0,9}$/.test(raw)) return 'bad';
    return Number(raw);
}

export const RECRUITMENT_VIEWS = ['board', 'list'] as const;
export type RecruitmentView = typeof RECRUITMENT_VIEWS[number];
/**
 * Recruitment's `state`, the List's State facet: `open` (no outcome), `held` (on hold), `decided` (any other outcome); none
 * for every application. The board reads the open and held ones whatever it is sent (`held` narrows it to the held ones).
 */
export const RECRUITMENT_STATES = ['open', 'held', 'decided'] as const;
export type RecruitmentState = typeof RECRUITMENT_STATES[number];
export const parseRecruitmentState = (raw: unknown): RecruitmentState | null | 'bad' => oneOfOrNone(raw, RECRUITMENT_STATES);
export const INTERVIEW_SCOPES = ['mine', 'all'] as const;
export type InterviewScope = typeof INTERVIEW_SCOPES[number];
export const BAN_APPEAL_STATES = ['pending', 'accepted', 'rejected'] as const;
export type BanAppealState = typeof BAN_APPEAL_STATES[number];
export const parseBanAppealState = (raw: unknown): BanAppealState | null | 'bad' => oneOfOrNone(raw, BAN_APPEAL_STATES);

// ── Shapes ───────────────────────────────────────────────────────────────────────

/** Who a case is about, as the case row names them (never a user row). */
export interface PeopleSubject {
    userId: number | null;
    name: string;
    handle: string | null;
}

/**
 * A case as a list row: the register's columns and nothing of its content. `level` is what caseAccess answered:
 * `full` (the reader may open it) or `row` (a Restricted case read as its row). Never the complainant.
 */
export interface CaseListRow {
    id: string;
    withheld: false;
    level: 'full' | 'row';
    canWrite: boolean;
    kind: CaseKind;
    tier: CaseTier;
    subject: PeopleSubject;
    ladderStage: string | null;
    stageId: string | null;
    ownerId: number | null;
    outcome: string | null;
    createdAt: string;
    stageDueAt: string | null;
    overdue: boolean;
}

/**
 * What a withheld row tells the ONE viewer whose recusal the override would lift: the case's kind, its stage as the rows
 * draw it (caseStageWords over `{ kind, ladderStage, outcome: referred ? 'referred_command': null }`, the same words a
 * readable row draws, since the stage words read no other outcome) and why they are recused (lib/recusalWords.ts
 * RECUSED_WHY_WORDS, in reason order). Never who: no subject, name, member or unit. Its presence is also the offer: that
 * viewer may Override from the row (by its handle).
 */
export interface WithheldRecusal {
    kind: CaseKind;
    ladderStage: string | null;
    referred: boolean;
    why: RecusedWhy[];
}

/**
 * A withheld row: kept and counted in place, its place and age only ("A case exists · sealed · day 9"). Never its id:
 * `handle` (lib/caseHandle.ts, kind `case`) is what opens it, for this viewer only, and a new one on every read.
 * `recusal` is set for the viewer the override would lift alone; for everyone else the key is absent (the row's bytes
 * are exactly the four above).
 */
export interface WithheldCaseRow {
    handle: string;
    withheld: true;
    sensitivity: string;
    createdAt: string;
    recusal?: WithheldRecusal;
}

export type CaseRegisterEntry = CaseListRow | WithheldCaseRow;

/** A list page: its rows, its meta (null when the filter did not run wholly in SQL), the next page's cursor or null. */
export interface PeoplePage<T> {
    rows: T[];
    meta: ListMeta | null;
    next: string | null;
    /** A readable-only page whose scan ran out before it could say whether more rows follow: "Could not tell if there are more". */
    unsure?: true;
}

/** One open owed-work row of the viewer's own (the spine's `action` rows), allowlisted. */
export interface NeedsYouOwedRow {
    id: number;
    type: string;
    source: string;
    sourceId: string | null;
    title: string;
    link: string | null;
    createdAt: string;
    /** An `hr_transfer_stage` row the viewer answers now (they are the stage's live lead): what they answer it on. */
    transfer?: TransferStageFacts;
    /** Set with `transfer` on the page's read (never Home's): its case answers the viewer (the lead view, or their full read), so the row offers Open. */
    opensCase?: true;
    /** An `hr_sponsor` row whose ask is still the viewer's to answer (readSponsorAsks): what they answer it on. */
    sponsor?: SponsorAskView;
    /** A `clearance_grant` row for a viewer who sets clearances now (readClearanceGrantFacts): the member and the level owed. */
    clearanceGrant?: ClearanceGrantFacts;
    /**
     * A row owed on a case (a referral, an appeal, People Ops' transfer stage) whose case the viewer, read NOW, is recused
     * from (lib/db/peopleOpsReads/needsYou.ts judgeOwedCases): never the recusal's source. `override` is the handle to send
     * hr:override_recusal with when the Override would lift it for them, else null (they cannot act on it).
     */
    recused?: { override: string | null };
}

/**
 * A named sponsor's view of an application: for the member a required sponsorship names, while their ask is open (asked,
 * the application undecided or on hold, the sponsor a live member who is not a Client), whatever caseAccess answers them
 * short of full. Only what they answer on: the applicant as the application names them (`memberId` only when the applicant
 * is a live member, not a Client by role id), the opening they applied to (null: the general path), and whether it is a
 * member's internal move. Never the log, a note, screening, background, interview results, the owner, the tier, the access
 * list or any other case.
 */
export interface SponsorAskView {
    caseId: string;
    applicant: { name: string; handle: string | null; memberId: number | null };
    opening: { title: string; department: string | null } | null;
    internal: boolean;
}

/**
 * What a clearance writer sets for an owed `clearance_grant` (lib/db/peopleOpsReads/clearanceGrant.ts): the member and the
 * level their granted vetting decided (its id and name), and whether they already hold it. Never the vetting's reason, its
 * checks, its notes or its case. `level` null: the granted level could not be found (the row opens the record instead).
 * `mayGrant`: the grant clamp would let this viewer set that level (lib/db/clearanceGrant.ts, the clamp's own rule); false,
 * the row offers no Set and no Close (hidden, never greyed) and says why.
 */
export interface ClearanceGrantFacts {
    member: { userId: number; name: string };
    level: { id: number; name: string } | null;
    held: boolean;
    mayGrant: boolean;
}

/** The stages of a transfer a unit lead answers (People Ops posts it). */
export const TRANSFER_LEAD_STAGES = ['losing', 'gaining'] as const;
export type TransferLeadStage = typeof TRANSFER_LEAD_STAGES[number];

/**
 * What a unit lead answers a transfer stage on, on their own Needs you row (lib/db/peopleOpsReads/transferAnswer.ts): sent only
 * with the lead's own open `hr_transfer_stage` row, in their org, while they are the LIVE lead of the unit whose stage the
 * transfer stands at. `why` is the member's own reason, only on a transfer they asked for: the shown statement they opened it
 * with under "Why (seen by both unit leads)" (never a v15 request's reason, a proposer's note, an internal log line or a
 * sanction). `dueAt` is the open stage's due date. Never where the transfer came from: a court's transfer from a hearing its
 * accused closed is named to nobody outside it, so a lead's facts are the same for every origin, and a lead's decline of a
 * sanction's transfer refuses its row in generic words (lib/db/transfers.ts TRANSFER_DECLINED_BY_UNIT). `losingComments` is the
 * losing unit's lead's comments on their endorsement, set only on the gaining stage's facts and only when that lead endorsed it
 * themself (`losing_answer` approved, not by People Ops); never People Ops' reason over a lead, a proposer's own stage, a
 * decline's reason, or the losing stage's facts. Null otherwise.
 */
export interface TransferStageFacts {
    stage: TransferLeadStage;
    member: { userId: number; name: string; handle: string | null };
    fromUnit: string | null;
    toUnit: string | null;
    why: string | null;
    losingComments: string | null;
    dueAt: string | null;
}

/** Where a transfer's losing stage stands on a lead's view: `none` when the member had no unit to leave. */
export const TRANSFER_LOSING_STATES = ['none', 'waiting', 'endorsed', 'declined'] as const;
export type TransferLosingState = typeof TRANSFER_LOSING_STATES[number];
/** Where its gaining stage stands. */
export const TRANSFER_GAINING_STATES = ['waiting', 'endorsed', 'declined'] as const;
export type TransferGainingState = typeof TRANSFER_GAINING_STATES[number];
/** People Ops' post: `waiting` once both units have endorsed it (nothing declined), else `not_yet`. */
export const TRANSFER_POST_STATES = ['waiting', 'not_yet'] as const;
export type TransferPostState = typeof TRANSFER_POST_STATES[number];

/**
 * A unit lead's view of a transfer's case: for the LIVE lead of the unit the member leaves or the unit they join, while the
 * transfer is open, whatever caseAccess answers them short of full (row, withheld for recusal in either scope, or none).
 * Only what a lead acts on: the member, both units' names, the member's own reason (TransferStageFacts.why's rule), each
 * stage's state, the open lead stage's due date (none at People Ops' post), the losing unit's lead's comments to the joining
 * unit's lead alone (TransferStageFacts.losingComments' rule), and the stage the viewer answers now (theirs, open). Never
 * the log, a note, the owner, the access list, the tier, a reason People Ops or a lead gave, where the transfer came from,
 * who is recused, or any other case.
 */
export interface TransferLeadView {
    caseId: string;
    member: { userId: number; name: string; handle: string | null };
    fromUnit: string | null;
    toUnit: string | null;
    why: string | null;
    stages: { losing: TransferLosingState; gaining: TransferGainingState; peopleOps: TransferPostState };
    /** The open lead stage's due date; null at People Ops' post or with none. */
    dueAt: string | null;
    /** The losing unit's lead's comments: only to the joining unit's live lead, only where that lead endorsed it themself. */
    losingComments: string | null;
    /** The stage this viewer answers now (their unit's, open), else null. */
    answers: TransferLeadStage | null;
}

/** The notice sources whose owed rows are People Ops work. */
export const PEOPLE_OPS_OWED_SOURCES = [
    'hr_sponsor', 'hr_case_referral', 'hr_case_response', 'hr_transfer_stage', 'sanction_action', 'ban',
    'member_departure', 'hr_sponsor_needed', 'clearance_review', 'clearance_grant', 'hr_probation_review',
] as const;

/**
 * The owed-work routing's override tier: a row owed to holders who can act only once they lift their recusal carries this in
 * its metadata. Its own link (the case, or the ban desk) reads withheld to them until they do, so the bell and Home's rail
 * open it on People Ops' Needs you, whose row offers the Override (needsYouModel owedRowLink). Says nothing the row's own
 * words do not.
 */
export const OWED_OVERRIDE_METADATA = Object.freeze({ owedTier: 'override' } as const);
/** The row carries the override tier's mark (OWED_OVERRIDE_METADATA). */
export const isOwedOverrideRow = (metadata: unknown): boolean =>
    metadata !== null && typeof metadata === 'object' && (metadata as { owedTier?: unknown }).owedTier === OWED_OVERRIDE_METADATA.owedTier;
/**
 * The routing's nobody tier on a row whose own link reads withheld to every recipient (a People Ops transfer stage's case, the
 * ban desk): the bell and Home's rail open it on People Ops' Needs you, whose row says they are recused, never a case page that
 * answers "That case wasn't found." (needsYouModel owedRowLink). Says nothing the row's own words do not.
 */
export const OWED_NOBODY_METADATA = Object.freeze({ owedTier: 'nobody' } as const);
/** The row carries the nobody tier's mark (OWED_NOBODY_METADATA). */
export const isOwedNobodyRow = (metadata: unknown): boolean =>
    metadata !== null && typeof metadata === 'object' && (metadata as { owedTier?: unknown }).owedTier === OWED_NOBODY_METADATA.owedTier;

/** An interview as a list row: when, who, which protocol; never a score, a note or an answer. */
export interface PeopleInterviewRow {
    id: string;
    withheld: false;
    applicationId: string;
    candidateName: string;
    scheduledAt: string | null;
    completedAt: string | null;
    status: string | null;
    templateId: number | null;
    interviewerId: number | null;
    panelIds: number[];
    /**
     * The viewer passes the casework writers' gate on it (Reschedule, Reassign, Reopen, Delete: hr:recruiter, and caseAccess
     * full with write on its case, break glass not counted). False hides them: a row read at `row`, or a seat's row on a
     * case whose access list does not hold them, is shown but cannot be changed by them.
     */
    mayWrite: boolean;
    /**
     * The viewer opens its sheet: a seat through the seat's gate (Mine), a caseworker through caseAccess full on its case
     * (hr:recruiter). False on a row read at `row`, so View is not offered where the sheet would refuse it.
     */
    mayView: boolean;
    /**
     * The case file's read only (a full reader, readCaseInterviewRows): the members seated on this open interview that
     * recusal now refuses, who can no longer sit on it. Never why. Absent when every seat can sit.
     */
    recusedSeats?: number[];
}
/**
 * A withheld interview: its slot only, and its handle (kind `interview`), never its id. `recusal` (why alone: an
 * interview row draws no kind or stage) only for the viewer the override would lift on its case; absent for everyone else.
 */
export interface WithheldInterviewRow {
    handle: string; withheld: true; scheduledAt: string | null; recusal?: { why: RecusedWhy[] };
    /** Mine only: the viewer's own seat on an open interview, which recusal now refuses (they can no longer sit on it). Never why. */
    seatRecused?: true;
}
/** What Reschedule opens on: the sheet's protocol, lead, panel and slot (`people_interviews?id=`), and the row's candidate. */
export interface InterviewEdit {
    id: string;
    candidateName: string;
    templateId: number | null;
    interviewerId: number | null;
    panelIds: number[];
    scheduledAt: string | null;
}
