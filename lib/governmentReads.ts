// The Government reads' contract (honest reads). Pure, type-only imports: the server's readers
// (lib/db/government/reads/**) build these shapes and the client lanes land them.
//
// The rules every read keeps.
//   - STRICT. A failed read throws (the subset answers 500) or answers its block `unavailable`; never [], 0 or a
//     confident empty. Nothing here goes through safeFetch.
//   - A list carries a ListMeta only from lib/listMeta.ts listMetaOf, and only where its filter runs entirely in SQL.
//   - No named ballot, ever: an election never carries a ballot or who chose what; the viewer's own "have I voted"
//     and "is my ballot sealed" are the only ballot facts that leave the server, and only to that viewer.
//   - A secret motion carries no tally until its vote concluded, and never the viewer's choice.
//   - The projection ("if it closed now") is an electoral officer's who is not a candidate and is outside
//     the electorate or has voted; reading it seals that officer's ballot.
import type { ListMeta } from '../types.js';
import type { GovJusticeDeskRow, GovJusticeOwed } from './justiceReads.js';

/** One block of a read: what it read, or that it could not. */
export type GovBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** A bounded list section with its honesty (the meta is listMetaOf's, on the same query as the rows). */
export interface GovList<T> {
    rows: T[];
    meta: ListMeta;
}

/** A person as Government names them: an allowlist rebuild, never a user row. */
export interface GovPerson {
    id: number;
    name: string;
    avatarUrl: string | null;
}

/** An office as a list row names it. */
export interface GovOfficeRef {
    id: number;
    name: string;
    abolished: boolean;
}

// ── The ONE 404 per record (missing, another org's, a draft that is not yours, a projection you may not read) ──────

export type GovRecordKind = 'election' | 'bill' | 'motion' | 'order' | 'office';

export const GOV_GONE_WORDS: Readonly<Record<GovRecordKind, string>> = Object.freeze({
    election: 'That election is no longer available.',
    bill: 'That bill is no longer available.',
    motion: 'That motion is no longer available.',
    order: 'That order is no longer available.',
    office: 'That office is no longer available.',
});

/** A member past the server's projection reads a minute (lib/authRateLimit.ts govProjectionLimiter): a 429 in these words. */
export const GOV_PROJECTION_RATE_LIMITED = 'The running count was read too often in a minute. Wait a moment, then try again.';

// ── The office history's end reasons ─────────────────────

export type GovEndReason = 'term_ended' | 'resigned' | 'removed' | 'org_left' | 'restructured' | 'ended';

/** What each end reason reads as. A removal is "Removed", whoever did it and whatever for (a ban vacate and an unseat leave the same row). */
export const END_REASON_WORDS: Readonly<Record<GovEndReason, string>> = Object.freeze({
    term_ended: 'Term ended',
    resigned: 'Resigned',
    removed: 'Removed',
    org_left: 'Left the org',
    restructured: 'Restructured',
    ended: 'Ended',
});

const STORED_END_REASONS: ReadonlySet<string> = new Set(['term_ended', 'resigned', 'removed', 'org_left', 'restructured']);

/** The vocabulary word a stored end reason reads as. Anything else (legacy free text, nothing) reads `ended`: the text never leaves. */
export function endReasonOf(stored: unknown): GovEndReason {
    return typeof stored === 'string' && STORED_END_REASONS.has(stored) ? stored as GovEndReason : 'ended';
}

// ── Paging and filters (every value shape-checked before it reaches a filter) ──────────────────────────────────────

/** A page holds 25, 50 or 100 rows (the kit Pager's sizes); 25 when none is asked. */
export const GOV_PAGE_SIZES = [25, 50, 100] as const;
export const GOV_PAGE_DEFAULT = 25;

/** The page size a request asked for, or null when it is not one of the kit's. */
export function parseGovPageSize(raw: unknown): number | null {
    if (raw === undefined || raw === null || raw === '') return GOV_PAGE_DEFAULT;
    if (typeof raw !== 'string' || !/^[0-9]{1,3}$/.test(raw)) return null;
    const n = Number(raw);
    return (GOV_PAGE_SIZES as readonly number[]).includes(n) ? n : null;
}

/** An integer-keyed list's cursor: every row with a smaller id (newest first by id). */
export function parseIdCursor(raw: unknown): number | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || !/^[1-9][0-9]{0,15}$/.test(raw)) return 'bad';
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : 'bad';
}

/** An instant as PostgREST emits one (verbatim in a cursor: a Date round-trip would drop microseconds). */
const CURSOR_INSTANT_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GovOrderCursor { before: string; beforeId: string }

/** The orders list's cursor (created order, then id): both or neither, each in an alphabet with no comma, paren or quote. */
export function parseOrderCursor(before: unknown, beforeId: unknown): GovOrderCursor | null | 'bad' {
    const none = (v: unknown) => v === undefined || v === null || v === '';
    if (none(before) && none(beforeId)) return null;
    if (typeof before !== 'string' || !CURSOR_INSTANT_RE.test(before) || Number.isNaN(Date.parse(before))) return 'bad';
    if (typeof beforeId !== 'string' || !UUID_RE.test(beforeId)) return 'bad';
    return { before, beforeId: beforeId.toLowerCase() };
}

/** A record's uuid id (an order). */
export const isGovUuid = (raw: unknown): raw is string => typeof raw === 'string' && UUID_RE.test(raw);

/** Statuses each list may be filtered to (a status outside its page is refused, never ignored). */
export const ELECTION_LIST_STATUSES = ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Cancelled', 'Runoff'] as const;
/** Bills: a bill in passage, or one that did not pass or was withdrawn (Bills and the Statute book never list the same bill). */
export const BILL_LIST_STATUSES = ['Draft', 'Proposed', 'Debate', 'Voting', 'Failed', 'Vetoed', 'Withdrawn'] as const;
/** The statute book: an act that passed and what became of it. */
export const STATUTE_LIST_STATUSES = ['Passed', 'Repealed', 'Amended'] as const;
export const MOTION_LIST_STATUSES = ['Open', 'Voting', 'Passed', 'Failed', 'Cancelled', 'Withdrawn'] as const;

/** `status=a,b`: each one of `allowed`, each once; null when none was asked (the page's every status). */
export function parseStatusList(raw: unknown, allowed: readonly string[]): string[] | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 200) return 'bad';
    const parts = raw.split(',');
    if (parts.some((p) => !allowed.includes(p)) || new Set(parts).size !== parts.length) return 'bad';
    return parts;
}

/** The statute book's search: refused past this many characters, never cut. */
export const GOV_SEARCH_MAX = 80;
export const GOV_SEARCH_TOO_LONG = `Keep the search to ${GOV_SEARCH_MAX} characters.`;
export const GOV_SEARCH_NOT_TEXT = 'Search with plain text.';
// eslint-disable-next-line no-control-regex
const SEARCH_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/** The search as the server takes it: trimmed, null when empty, or the refusal in words (a 400). */
export function parseGovSearch(raw: unknown): { q: string | null } | { problem: string } {
    if (raw === undefined || raw === null) return { q: null };
    if (typeof raw !== 'string' || SEARCH_CONTROL_RE.test(raw)) return { problem: GOV_SEARCH_NOT_TEXT };
    const q = raw.trim();
    if (Array.from(q).length > GOV_SEARCH_MAX) return { problem: GOV_SEARCH_TOO_LONG };
    return { q: q === '' ? null : q };
}

export type GovOrderScope = 'in_force' | 'all' | 'mine';
export const GOV_ORDER_SCOPES: readonly GovOrderScope[] = ['in_force', 'all', 'mine'];
export const isGovOrderScope = (raw: unknown): raw is GovOrderScope => typeof raw === 'string' && (GOV_ORDER_SCOPES as readonly string[]).includes(raw);

// ── The drawn counts ───────────────────────────────────────────────

/**
 * A list's quick-row counts (`gov{Elections,Bills,Statutes,Motions}Counts`, on the first page only): `all` the list's own
 * total and `byStatus` one per status of the page, each an exact head count under the list's own filter (its search, the
 * elections' office, a Draft only its author's), never cut at a page. A count that could not be read is null: Unavailable,
 * never 0. A quick option's count is the sum of its statuses, null when any of them is.
 */
export interface GovStatusCounts {
    all: number | null;
    byStatus: Record<string, number | null>;
}

/**
 * `govOrdersCounts` (the first page only): each page tab's exact count under the search (`mine` the viewer's own drafts),
 * and the header's two totals over every order whatever the search: in force now, and revoked since 1 January of this
 * year (UTC). Null: could not be read (Unavailable, never 0).
 */
export interface GovOrderCounts {
    scopes: Record<GovOrderScope, number | null>;
    inForce: number | null;
    revokedThisYear: number | null;
}

/** The sum of these statuses' counts, or null when any is unknown (a quick option's count). */
export function quickCountOf(counts: GovStatusCounts | null | undefined, statuses: readonly string[] | null): number | null {
    if (!counts) return null;
    if (statuses === null) return counts.all;
    let sum = 0;
    for (const s of statuses) {
        const n = counts.byStatus[s];
        if (typeof n !== 'number') return null;
        sum += n;
    }
    return sum;
}

// ── The secret tally ───────────────────────────────────────────────────────────────────────────────────

/** A motion's tally, or null where it is withheld. */
export interface GovTally {
    for: number;
    against: number;
    abstain: number;
}

/**
 * Is this motion's tally withheld? A SECRET motion shows its count only once its vote concluded (Passed or Failed): never
 * while voting (a running tally of a secret ballot says how the early voters went), never for a vote that was cancelled
 * before it concluded. An open motion's tally is public.
 */
export function secretTallyWithheld(motion: { isSecretBallot?: boolean | null; status?: string | null }): boolean {
    return motion.isSecretBallot === true && motion.status !== 'Passed' && motion.status !== 'Failed';
}

// ── Turnout and the quorum line (every gov:view holder; it reveals no choice) ─────────────────────────────────

export interface GovTurnout {
    /** Members who have voted (the registry), or null when it could not be counted. */
    voters: number | null;
    /** Who could vote, or null when it could not be counted (a failed or saturated read). */
    electorate: number | null;
    /** Whether `electorate` is the count's own snapshot (taken when voting opened) or a live count. */
    electorateSource: 'snapshot' | 'live' | null;
    /** Whole-number percentage, ONLY when both counts are known and the electorate is above zero. */
    percent: number | null;
    /** The election's quorum (min turnout %), or null when it has none. */
    quorumPct: number | null;
    /** Whether the quorum line is reached; null when there is no quorum or no percentage. */
    reached: boolean | null;
}

/** Turnout from its two counts: no percentage when either is unknown (a saturated or failed count is unknown), never a guess. */
export function turnoutOf(voters: number | null, electorate: number | null, electorateSource: GovTurnout['electorateSource'], quorumPct: number | null): GovTurnout {
    const known = typeof voters === 'number' && Number.isFinite(voters) && voters >= 0
        && typeof electorate === 'number' && Number.isFinite(electorate) && electorate > 0;
    const exact = known ? (voters / electorate) * 100 : null;
    const quorum = typeof quorumPct === 'number' && Number.isFinite(quorumPct) && quorumPct > 0 ? quorumPct : null;
    return {
        voters: typeof voters === 'number' ? voters : null,
        electorate: typeof electorate === 'number' ? electorate : null,
        electorateSource: typeof electorate === 'number' ? electorateSource : null,
        percent: exact === null ? null : Math.round(exact * 10) / 10,
        quorumPct: quorum,
        // The count's own test (electionClock.ts decideCount): turnout below the quorum fails it.
        reached: exact === null || quorum === null ? null : exact >= quorum,
    };
}

// ── The projection's gate ────────────────────────────────────────────────────────────────────────────

export interface ProjectionGateFacts {
    /** The election's status: the projection exists only while the polls are open. */
    status: string;
    /** Holds gov:electoral_officer (through the ladder). */
    isOfficer: boolean;
    /** Has a candidate row in this election (standing or withdrawn). */
    isCandidate: boolean;
    /** Holds gov:participate (the electorate). */
    inElectorate: boolean;
    /** Has a registry row (has voted). */
    hasVoted: boolean;
}

/**
 * Who may see "if it closed now": an electoral officer who is not a candidate, while the polls are open, and who is
 * outside the electorate or has already voted. Reading it seals that officer's own ballot, so an officer who saw the
 * running count can never change their vote after.
 */
export function mayProjectElection(f: ProjectionGateFacts): boolean {
    return f.status === 'Voting' && f.isOfficer && !f.isCandidate && (f.hasVoted || !f.inElectorate);
}

// ── The reads' shapes ────────────────────────────────────────────────────────────────────────────────────────────

/** gov_overview: vacant seats, with when each empty chair was left empty (oldest first; null when it could not be read). */
export interface GovVacancy {
    office: GovOfficeRef;
    branchName: string | null;
    vacant: number;
    /** One instant per empty chair, oldest first; null when the office's history could not be read (say Vacant only). */
    emptySince: string[] | null;
}

export interface GovTermEnding {
    holderId: number;
    office: GovOfficeRef;
    person: GovPerson | null;
    termEndsAt: string;
}

export interface GovStalledBill {
    id: number;
    title: string;
    votingStart: string;
    /**
     * "3 of 7 seats have voted", by the division's own rule (records.ts readDivision); `seats` every chair of every live
     * office that votes on bills (held or empty), `voted` the held seats whose holder voted from it, both exact. Null: could
     * not be read (Unavailable, never 0).
     */
    seatsVoted?: { voted: number; seats: number } | null;
}

export interface GovElectionAttention {
    id: number;
    title: string;
    status: string;
    office: GovOfficeRef | null;
    flagReason: string | null;
    countedAt: string | null;
    /**
     * Whether THIS viewer stands in it by the certify gate's rule (standing, or withdrawn at or after the polls closed;
     * lib/governmentReadTime.ts standsInCount), so Certify is offered exactly where the server takes it. Absent when the
     * read had no viewer. Candidacy is public on the record; never a ballot.
     */
    viewerStands?: boolean;
}

/** One live seat as the Overview's structure draws it. */
export interface GovStructureHolder {
    holderId: number;
    person: GovPerson | null;
    startedAt: string;
    /** The seat's recorded term end; null for an open-ended (legacy) seat, never derived from the office's term length. */
    termEndsAt: string | null;
}

/** A live office with its live seats. */
export interface GovStructureOffice {
    id: number;
    name: string;
    icon: string | null;
    fillMethod: string;
    maxHolders: number;
    termLengthDays: number | null;
    /** A seat that carries power (lib/db/government/internal.ts isApexPosition): only gov:admin seats or unseats it by hand. */
    apex: boolean;
    /**
     * Whether the delegation rule lets THIS viewer seat someone here by hand (an office that gives a released permission
     * their ROLE lacks refuses them; lib/db/government/reads/handSeat.ts). Null when not asked (no gov:manage) or not read:
     * the act is then the permissions' alone and the server decides.
     */
    mayHandSeat?: boolean | null;
    /** The seat's powers (the flags the seat checks read), for the console's offices. */
    powers?: { propose: boolean; vote: boolean; veto: boolean; call: boolean; issue: boolean; judge: boolean };
    holders: GovStructureHolder[];
}

export interface GovStructureBranch {
    id: number;
    name: string;
    branchType: string;
    icon: string | null;
    offices: GovStructureOffice[];
}

/**
 * The government and its live structure, read strictly, so "no government yet" is said only when a read that succeeded
 * found none (the `government` bundle reads through safeFetch and cannot tell a failure from an absence).
 */
export interface GovStructure {
    government: { name: string | null; description: string | null; type: string | null; foundedAt: string | null } | null;
    branches: GovStructureBranch[];
    /** Live offices in no branch. */
    unbranched: GovStructureOffice[];
}

export type GovDecidedKind = 'election' | 'bill' | 'motion' | 'order';

/** One decision on the record: the instrument, what became of it, and when. */
export interface GovDecided {
    kind: GovDecidedKind;
    id: number | string;
    title: string;
    /** The status word it ended in (Concluded, Void, Passed, Failed, Vetoed, Repealed, Amended, Issued, Revoked). */
    outcome: string;
    at: string;
}

/**
 * The `government` bundle's `governmentFloor`, the header's Elections, Legislation and Motions counts (elections Draft to
 * Counted; bills in Proposed, Debate or Voting; motions Open or in Voting), exact. Null: that count could not be read, so
 * none is drawn (never 0).
 */
export interface GovernmentFloorCounts {
    elections: number | null;
    bills: number | null;
    motions: number | null;
}

export interface GovOverview {
    vacancies: GovBlock<GovList<GovVacancy>>;
    termsEnding: GovBlock<GovList<GovTermEnding>>;
    stalledBills: GovBlock<GovList<GovStalledBill>>;
    elections: GovBlock<{ awaitingCertification: GovList<GovElectionAttention>; flagged: GovList<GovElectionAttention> }>;
    floor: {
        /** Bills in Proposed, Debate or Voting (a Draft is its author's and never counted). */
        bills: GovBlock<number>;
        /** Motions Open or in Voting. */
        motions: GovBlock<number>;
        /** Orders in force (active and not past their expiry). */
        orders: GovBlock<number>;
        /** The cases being heard that THIS viewer may read, while a hearing mode is on; null while Justice is off. */
        cases?: GovBlock<number> | null;
    };
    decided: GovBlock<GovDecided[]>;
    /** The government and its live branches, offices and seats. */
    structure: GovBlock<GovStructure>;
    /** What the court waits on from this viewer (judgment due) and the owed desk acts they hold. */
    justice?: GovBlock<{ judgmentDue: GovJusticeOwed[]; desk: GovJusticeDeskRow[] }>;
}

/** gov_office */
export interface GovOfficeHolder {
    holderId: number;
    person: GovPerson | null;
    startedAt: string;
    termEndsAt: string | null;
    /** Who seated them by hand; null when an election did (or the appointer's account is gone). */
    appointedBy: GovPerson | null;
    /**
     * The election that seated them, with its figures; null for a hand seating. `turnout`, "on a 41% turnout", the
     * election's voters (the registry, an exact head count) over its electorate snapshot (turnoutOf), null when either
     * could not be told (never a guess, never 0).
     */
    mandate: { electionId: number; title: string; votes: number | null; percent: number | null; ballotsCast: number | null; turnout?: number | null } | null;
}

export interface GovOfficeHistoryRow {
    holderId: number;
    person: GovPerson | null;
    startedAt: string;
    endedAt: string;
    reason: GovEndReason;
}

export interface GovOrderRow {
    id: string;
    number: string | null;
    title: string;
    /** As read now: an active order past its expiry reads `expired` (lib/governmentReadTime.ts orderStatusAt). */
    status: string;
    effectiveAt: string | null;
    expiresAt: string | null;
    issuedAt: string | null;
    revokedAt: string | null;
    createdAt: string;
    issuer: GovPerson | null;
    issuerOffice: GovOfficeRef | null;
    /** Everyone, or the named units below. */
    appliesToAll: boolean;
    appliesTo: Array<{ unitId: number | null; label: string }>;
    /** The order's one-line preamble, for the list's summary line. */
    preamble?: string | null;
    /** Why a revoked order was revoked, for the list's struck row. Null otherwise. */
    revokedReason?: string | null;
}

export interface GovOffice {
    office: {
        id: number;
        name: string;
        description: string | null;
        fillMethod: string;
        termLengthDays: number | null;
        maxHolders: number;
        createdAt: string;
        /** `abolished` when archived (or its branch was): it reads "Abolished" and seats nobody. */
        state: 'live' | 'abolished';
        abolishedAt: string | null;
        branch: { id: number; name: string; branchType: string; abolished: boolean } | null;
        /** The office's glyph (a Font Awesome class), as the structure draws it. */
        icon: string | null;
    };
    holders: GovBlock<GovOfficeHolder[]>;
    /**
     * When each empty chair was left empty, oldest first (the Overview's replay of the seat history); null for an abolished
     * office, which seats nobody. Unavailable: each chair says Vacant only, never a guessed 0.
     */
    emptySince: GovBlock<string[]> | null;
    history: GovBlock<GovList<GovOfficeHistoryRow>>;
    ordersInForce: GovBlock<GovList<GovOrderRow>>;
    carries: {
        powers: { propose: boolean; vote: boolean; veto: boolean; call: boolean; issue: boolean; judge: boolean };
        /** The permissions the office names that an office could ever confer (not retired, never on the never list). */
        namedGrants: string[];
        /** A seat that carries power (isApexPosition); only gov:admin seats or unseats it by hand. */
        apex: boolean;
        /**
         * Which named permissions are in force for this org now (its office policy is on, the name is released, and
         * Government is on); decided on the server, never on the client. Unavailable when the policy could not be read.
         */
        grants: GovBlock<{ on: boolean; inForce: string[] }>;
        /** Each named permission's words from the catalogue (its description), by name. */
        grantLabels?: GovBlock<Record<string, string>>;
    };
    /** As GovStructureOffice.mayHandSeat; false for an abolished office. */
    mayHandSeat?: boolean | null;
}

/** One member's live seats, each in a live office (the member record's Posts held). */
export interface GovMemberSeat {
    holderId: number;
    office: GovOfficeRef;
    branchName: string | null;
    startedAt: string;
    termEndsAt: string | null;
}

export interface GovMemberSeats {
    seats: GovMemberSeat[];
}

/** The list rows. */
export interface GovElectionRow {
    id: number;
    title: string;
    status: string;
    electionType: string;
    office: GovOfficeRef | null;
    isByElection: boolean;
    parentElectionId: number | null;
    candidacyStart: string | null;
    candidacyEnd: string | null;
    votingStart: string | null;
    votingEnd: string | null;
    countOutcome: string | null;
    flagReason: string | null;
    createdAt: string;
    /** Only for a poll that has opened: whether THIS viewer has voted (the registry), never how. */
    hasVoted?: boolean;
    /**
     * Only on a Counted or Concluded row, the winners the count marked (standing; null for one this org can no longer show), so a decided election says who
     * won. Public to every gov:view holder once counted, as the record's own count is.
     */
    winners?: Array<GovPerson | null>;
}

export interface GovBillRow {
    id: number;
    title: string;
    summary: string | null;
    status: string;
    author: GovPerson | null;
    sponsorOffice: GovOfficeRef | null;
    isConstitutionalAmendment: boolean;
    votingStart: string | null;
    votingEnd: string | null;
    /** A bill's division is public: the tally by vote. */
    tally: GovTally;
    stalled: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface GovStatuteRow {
    id: number;
    title: string;
    summary: string | null;
    status: string;
    passedAt: string | null;
    repealedAt: string | null;
    repealedByBillId: number | null;
    parentBillId: number | null;
    /** What this act did to its parent: amends or repeals (null with a parent reads as amends, 022). */
    parentAction: 'amends' | 'repeals' | null;
    isConstitutionalAmendment: boolean;
    /** The act that repealed this one, named (never someone else's Draft). */
    repealedBy?: { id: number; title: string } | null;
    /** Why the direct repeal took it out of force. Absent where the column could not be read. */
    repealReason?: string | null;
}

/** One act in a bill's amend and repeal chain (its parent, or a bill that names it), as the record links it. */
export interface GovActLink {
    id: number;
    title: string;
    status: string;
    /** What this link does to the act it names: amends or repeals (a parent's own action is the record's `parentAction`). */
    action: 'amends' | 'repeals' | null;
    repealedAt: string | null;
    /**
     * The repeal names the act that did it (a passed bill, or a direct repeal naming its repealer): 023 keeps no reason there
     * on purpose, so the chain says none was recorded only when this is false. The repealer's id is not carried.
     */
    repealedByBill?: boolean;
    /** As GovStatuteRow.repealReason: null for none recorded, absent where it could not be read. */
    repealReason?: string | null;
}

export interface GovMotionRow {
    id: number;
    title: string;
    status: string;
    isSecretBallot: boolean;
    restrictedToOfficeIds: number[];
    createdBy: GovPerson | null;
    votingStart: string | null;
    closesAt: string | null;
    concludedAt: string | null;
    flaggedAt: string | null;
    /** Null while withheld (a secret motion until it concluded). */
    tally: GovTally | null;
    /** Only in Voting: whether THIS viewer has voted. */
    hasVoted?: boolean;
    createdAt: string;
}

/** A list page: its rows, its meta (listMetaOf), and the cursor of the next page (null: there is none). */
export interface GovPage<T, C> {
    rows: T[];
    meta: ListMeta;
    next: C | null;
}

/** The records. */
export interface GovElectionCandidate {
    id: number;
    person: GovPerson | null;
    statement: string | null;
    declaredAt: string;
    /** Only once the count has landed. */
    votes?: number | null;
    percent?: number | null;
    isWinner?: boolean;
}

export interface GovElectionRecord {
    election: GovElectionRow & {
        description: string | null;
        minCandidates: number;
        maxWinners: number;
        minVoterTurnoutPct: number | null;
        minVoteThresholdPct: number | null;
        allowRunoff: boolean;
        runoffTopN: number;
        remainingTermDays: number | null;
        createdBy: GovPerson | null;
        concludedAt: string | null;
        conclusionReason: string | null;
        certifiedAt: string | null;
        certifiedBy: GovPerson | null;
        countedAt: string | null;
        pollsClosedAt: string | null;
        votingOpenedAt: string | null;
        nominationsClosedAt: string | null;
        flaggedAt: string | null;
        candidacyOpenedAt: string | null;
        /** Who moved each step and who ended it (the v15 record showed the same). */
        actors: GovElectionActors;
        /** The election a runoff came from, and the runoff this one went to (each in this org). */
        parent: GovElectionLink | null;
        runoff: (GovElectionLink & { status: string }) | null;
    };
    candidates: GovBlock<GovElectionCandidate[]>;
    /** Only once the poll has opened. */
    turnout: GovBlock<GovTurnout> | null;
    /** The viewer's own facts, and only theirs. Change opens a blank ballot: no choice is ever returned. */
    me: { hasVoted: boolean; sealed: boolean; mayProject: boolean };
    /**
     * Only while Counted, why certifying cannot seat the winners, said before the click (null; nothing the read can see
     * stands in the way). Advice: the certify writer stays the guard and answers its own 409 in words.
     */
    certifyBlocker?: GovBlock<GovCertifyBlocker | null>;
}

/** Who moved a step: a member (null when the row names nobody this org can show), or the clock. */
export type GovStepActor = { by: 'person'; person: GovPerson | null } | { by: 'clock' };

/** The record's actors, each null when nothing is on record (a legacy row, or a step not taken). */
export interface GovElectionActors {
    candidacyOpened: GovStepActor | null;
    nominationsClosed: GovStepActor | null;
    votingOpened: GovStepActor | null;
    pollsClosed: GovStepActor | null;
    /** Who cancelled or voided it. */
    ended: GovStepActor | null;
}

export interface GovElectionLink {
    id: number;
    title: string;
}

/**
 * Why a counted result cannot seat its winners, in the order the certify writer checks them. A by-election with no free
 * seat is `office_full` (ending a term frees one); a regular election whose winners outnumber what the office can seat,
 * even after it replaces the holders, is `office_too_small` (only a void helps).
 */
export type GovCertifyBlockerCode =
    | 'no_winner' | 'winner_gone' | 'office_gone' | 'office_archived' | 'not_electable' | 'winner_holds' | 'office_full' | 'office_too_small'
    | 'one_seat_per_chamber';

export interface GovCertifyBlocker {
    code: GovCertifyBlockerCode;
    words: string;
}

/** The blocker's words: the certify writer's own refusals, word for word (lib/db/government/elections.ts certifyElection). */
export const CERTIFY_BLOCKER_WORDS: Readonly<Record<GovCertifyBlockerCode, string>> = Object.freeze({
    no_winner: 'This count has no winner to seat. Void it with a reason.',
    winner_gone: 'A winner can no longer hold this office. Void it with a reason.',
    office_gone: 'The office no longer exists. Void it with a reason.',
    office_archived: 'This office was abolished. Void it with a reason.',
    not_electable: 'This office carries power and is not filled by election, so this result cannot seat anyone. Void it with a reason.',
    winner_holds: 'A winner already holds this office. Void it with a reason.',
    office_full: 'This office has no free seat for the winner. Void it with a reason, or end a term first.',
    office_too_small: 'This office has fewer seats than winners. Void it with a reason.',
    one_seat_per_chamber: 'A winner already holds another seat in this chamber. Void it with a reason, or end that seat first.',
});

/** What the certify pre-check reads. */
export interface CertifyBlockerFacts {
    isByElection: boolean;
    /** Every winner the count marked, withdrawn or not. */
    winners: ReadonlyArray<{ userId: number; withdrawn: boolean }>;
    /** Winners who are gone, on the Client role or banned for good (the writer's unseatable rule). */
    unseatableIds: readonly number[];
    /** Null: the office is not in this org any more. */
    office: { archived: boolean; maxHolders: number; electable: boolean } | null;
    /** The office's live seats' holders. */
    liveHolderIds: readonly number[];
    /** A winner holds a live seat in another office of this legislative chamber. */
    chamberConflict: boolean;
}

/** The first thing that stands between this count and its seats, in the certify writer's order; null when nothing does. */
export function certifyBlockerOf(f: CertifyBlockerFacts): GovCertifyBlocker | null {
    const say = (code: GovCertifyBlockerCode): GovCertifyBlocker => ({ code, words: CERTIFY_BLOCKER_WORDS[code] });
    if (f.winners.some((w) => w.withdrawn)) return say('winner_gone');
    const winnerIds = [...new Set(f.winners.map((w) => w.userId))];
    if (winnerIds.length === 0) return say('no_winner');
    if (!f.office) return say('office_gone');
    if (f.office.archived) return say('office_archived');
    if (!f.office.electable) return say('not_electable');
    if (f.unseatableIds.length > 0) return say('winner_gone');
    const winners = new Set(winnerIds);
    const seats = f.liveHolderIds;
    if (f.isByElection) {
        if (seats.some((id) => winners.has(id))) return say('winner_holds');
        if (seats.length + winnerIds.length > f.office.maxHolders) return say('office_full');
    } else {
        const reseated = seats.filter((id) => winners.has(id)).length;
        const others = seats.length - reseated;
        const need = Math.max(0, seats.length + winnerIds.length - f.office.maxHolders - reseated);
        if (winnerIds.length > f.office.maxHolders || need > others) return say('office_too_small');
    }
    if (f.chamberConflict) return say('one_seat_per_chamber');
    return null;
}

export interface GovDivisionSeat {
    office: GovOfficeRef;
    /** Null: an empty (vacant) seat. */
    holder: GovPerson | null;
    /** Null: has not voted (or the seat is vacant). */
    vote: 'for' | 'against' | 'abstain' | null;
}

export interface GovDivision {
    /** Every seat of every office that votes on bills, empty seats included. */
    seats: GovDivisionSeat[];
    /** Votes counted from members who no longer sit in the office they voted from (left, term ended). */
    formerSeats: Array<{ office: GovOfficeRef; person: GovPerson | null; vote: 'for' | 'against' | 'abstain' }>;
}

export interface GovBillComment {
    id: number;
    person: GovPerson | null;
    content: string;
    createdAt: string;
}

export interface GovBillRecord {
    bill: GovBillRow & {
        body: unknown;
        parentBillId: number | null;
        parentAction: 'amends' | 'repeals' | null;
        passedAt: string | null;
        vetoedAt: string | null;
        vetoedBy: GovPerson | null;
        vetoReason: string | null;
        repealedAt: string | null;
        repealedByBillId: number | null;
        stalledFlaggedAt: string | null;
        /** The act that repealed this one, named (never someone else's Draft). */
        repealedBy?: { id: number; title: string } | null;
        /**
         * The direct repeal's reason, to every gov:view holder. Null: none was recorded. Absent: the column could not be
         * read.
         */
        repealReason?: string | null;
    };
    /** The act this bill amends or repeals. */
    parent: { id: number; title: string; status: string; repealedAt?: string | null; repealedByBill?: boolean; repealReason?: string | null } | null;
    /** The bills that name this act, amending or repealing it (another member's Draft left out), oldest first. */
    children?: GovBlock<GovActLink[]>;
    comments: GovBlock<GovList<GovBillComment>>;
    /** Once the vote has opened. */
    division: GovBlock<GovDivision> | null;
}

export interface GovMotionRecord {
    motion: GovMotionRow & {
        description: unknown;
        restrictedOffices: GovOfficeRef[];
        concludedBy: string | null;
    };
    /** In Voting only: "N of M have voted" (M null when it could not be counted). */
    voted: GovBlock<{ count: number; of: number | null }> | null;
    /** The viewer's own facts. `myVote` only on an OPEN motion (a secret motion never carries it). */
    me: { hasVoted: boolean; myVote?: 'for' | 'against' | 'abstain' };
}

export interface GovOrderRecord {
    order: GovOrderRow & {
        preamble: string | null;
        body: string;
        rationale: string | null;
        revokedReason: string | null;
        revokedBy: GovPerson | null;
        /** The office the revoke was signed with; null when gov:admin acted from outside it. */
        revokedByOffice: GovOfficeRef | null;
        relatedBill: { id: number; title: string } | null;
    };
}

/** gov_election_projection: the count's own decision on the ballots so far. */
export interface GovElectionProjection {
    electionId: number;
    asOf: string;
    voters: number;
    electorate: number | null;
    /** `flag`: the count could not decide (no electorate on record under a quorum rule). */
    decision: 'flag' | 'Counted' | 'Void' | 'Runoff';
    outcome: string | null;
    reason: string | null;
    results: Array<{ candidateId: number; votes: number; percent: number }>;
    winners: number[];
    runoffSeeds: number[];
    /** Whether the viewer's own ballot is now sealed (they had voted). */
    sealed: boolean;
}

/** gov_citizen: the home strip's three lines. */
export interface GovOwedVote {
    kind: 'election' | 'bill' | 'motion';
    id: number;
    title: string;
    closesAt: string | null;
    /**
     * An election's alone: when its vote opened (nominations closed, else its stored start), as the bundle's election says it.
     * The bell's "Cast your vote" fallback dates its item by it when the home strip hands this list up.
     */
    openedAt?: string | null;
}

export interface GovCitizen {
    needsMe: GovBlock<GovOwedVote[]>;
    changedForMe: GovBlock<GovList<GovOrderRow>>;
    decided: GovBlock<GovDecided[]>;
    /** Needs me from the court; your answer, your turn, sign or dissent, judgment due. */
    justice?: GovBlock<GovJusticeOwed[]>;
}

/**
 * gov_citizen&part=changed: the "changed for me" line alone, for the bell (hooks/useActionRequired.ts), and
 * `notifiedOrders`: the ids of its orders inside NEW_ORDER_FALLBACK_MS whose `order_issued` notice the spine wrote (in
 * this org, to anyone), so the bell's fallback never says one twice. Unavailable whenever the line is.
 */
export type GovCitizenChanged = Pick<GovCitizen, 'changedForMe'> & { notifiedOrders: GovBlock<string[]> };

/** The bell's "A new order applies to you" fallback window: an order in force that applies to the member, issued this recently. */
export const NEW_ORDER_FALLBACK_MS = 48 * 60 * 60 * 1000;

/** How far back "changed for you" looks (orders in force that apply to the viewer, issued in this window). */
export const CHANGED_FOR_ME_DAYS = 7;
/** How many decisions the Overview and the strip list. */
export const DECIDED_COUNT = 5;
