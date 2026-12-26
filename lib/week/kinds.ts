// =============================================================================
// The week: one read across every module's dated rows, each through its own gate. IMPORT-FREE: the browser program and the
// server share it (tests/clientProgramBoundary.test.ts compiles it alone).
// =============================================================================
// Every one of the twelve kinds is declared here with its band, its module and the scopes it answers in. A kind is READ only
// once its server adapter is registered (lib/db/week/registry.ts) and it is named in WEEK_READ_KINDS; a declared kind that is
// not read is absent from every answer, as Search's "declared, not searched". The week owns nothing: no table, no date, no
// rule. Each kind mirrors its module's read.

/** The twelve kinds, in the plan's order. */
export const WEEK_KINDS = [
    'operation', 'event', 'watch', 'shift', 'government', 'era',
    'booking', 'loan', 'run', 'interview', 'onboarding', 'milestone',
] as const;
export type WeekKind = typeof WEEK_KINDS[number];

export const isWeekKind = (v: unknown): v is WeekKind => typeof v === 'string' && (WEEK_KINDS as readonly string[]).includes(v);

/** The three scopes: Mine is the default, every time. */
export const WEEK_SCOPES = ['mine', 'unit', 'org'] as const;
export type WeekScope = typeof WEEK_SCOPES[number];
export const isWeekScope = (v: unknown): v is WeekScope => typeof v === 'string' && (WEEK_SCOPES as readonly string[]).includes(v);

/** The two calls a first read of a week makes, so a slow kind never holds the quick ones. */
export const WEEK_BANDS = ['a', 'b'] as const;
export type WeekBand = typeof WEEK_BANDS[number];

/** What a call may ask beside its kinds, Mine only: the owed tag's rows and the YOU SAID FREE track. */
export const WEEK_ALSO = ['owed', 'free'] as const;
export type WeekAlso = typeof WEEK_ALSO[number];
export const isWeekAlso = (v: unknown): v is WeekAlso => typeof v === 'string' && (WEEK_ALSO as readonly string[]).includes(v);

export interface WeekKindSpec {
    readonly kind: WeekKind;
    readonly band: WeekBand;
    /** The module's own word, on the row's chip (a row belongs to the module that wrote it and says so). */
    readonly word: string;
    /** The optional module it belongs to (a lib/modules.ts key), or null for a core one (Duty). */
    readonly module: string | null;
    /** The scopes it answers in (the org-wide kinds and the rest are not sorted by unit). */
    readonly scopes: readonly WeekScope[];
    /** The record kind its link names (lib/addressable.ts ENTITY_VIEWS), the owed tag's match, or null when its link is a page. */
    readonly entity: string | null;
    /** The lane that registers its adapter. */
    readonly lane: 'W1a' | 'W1b' | 'W2';
}

const ALL: readonly WeekScope[] = Object.freeze(['mine', 'unit', 'org']);
const NOT_UNIT: readonly WeekScope[] = Object.freeze(['mine', 'org']);
const MINE: readonly WeekScope[] = Object.freeze(['mine']);

const spec = (kind: WeekKind, band: WeekBand, word: string, module: string | null, scopes: readonly WeekScope[], entity: string | null, lane: WeekKindSpec['lane']): WeekKindSpec =>
    Object.freeze({ kind, band, word, module, scopes, entity, lane });

/** One row a kind. `Record<WeekKind, …>` fails the build without its row. */
export const WEEK_KIND_SPECS: Readonly<Record<WeekKind, WeekKindSpec>> = Object.freeze({
    operation: spec('operation', 'a', 'Operations', 'operations', ALL, 'operation', 'W1a'),
    event: spec('event', 'a', 'Events', 'operations', ALL, 'event', 'W1a'),
    watch: spec('watch', 'a', 'Duty', null, ALL, null, 'W1b'),
    shift: spec('shift', 'a', 'Duty', null, MINE, null, 'W1b'),
    government: spec('government', 'a', 'Government', 'government', NOT_UNIT, null, 'W1b'),
    era: spec('era', 'a', 'Logistics', 'logistics', NOT_UNIT, null, 'W1b'),
    booking: spec('booking', 'b', 'Fleet', 'fleet', NOT_UNIT, 'hull', 'W2'),
    loan: spec('loan', 'b', 'Fleet', 'fleet', NOT_UNIT, 'hull', 'W2'),
    run: spec('run', 'b', 'Academy', 'academy', NOT_UNIT, null, 'W2'),
    interview: spec('interview', 'b', 'People Ops', 'hr', NOT_UNIT, null, 'W2'),
    onboarding: spec('onboarding', 'b', 'People Ops', 'hr', NOT_UNIT, 'member', 'W2'),
    milestone: spec('milestone', 'b', 'Marketplace', 'marketplace', NOT_UNIT, null, 'W2'),
});

export const weekKindsInBand = (band: WeekBand): WeekKind[] => WEEK_KINDS.filter((k) => WEEK_KIND_SPECS[k].band === band);

/**
 * The kinds read today. One list the two programs type against: the server's registry takes an adapter only for a kind named
 * here and null for every other, so a kind is read in both places or in none.
 */
export const WEEK_READ_KINDS = [
    'operation', 'event', 'watch', 'shift', 'government', 'era', 'booking', 'loan', 'run', 'interview', 'onboarding', 'milestone',
] as const satisfies readonly WeekKind[];
export type WeekReadKind = typeof WEEK_READ_KINDS[number];

/**
 * A read kind's row id shape (weekAddressParity: a row's link parses to that kind's record with the row's id). One line a read
 * kind: naming a kind in WEEK_READ_KINDS fails the build until its shape is here.
 */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WEEK_ID_SHAPES: Readonly<Record<WeekReadKind, RegExp>> = Object.freeze({
    operation: UUID_SHAPE,
    event: UUID_SHAPE,
    watch: UUID_SHAPE,
    shift: UUID_SHAPE,
    // One row an edge: an election's four, a bill's or motion's two, a seat's term end (the office, the edge, the seat).
    government: /^(?:election:[1-9][0-9]{0,9}:(?:candidacy_opens|candidacy_closes|voting_opens|voting_closes)|(?:bill|motion):[1-9][0-9]{0,9}:(?:voting_opens|voting_closes)|office:[1-9][0-9]{0,9}:term_ends:[1-9][0-9]{0,9})$/,
    era: /^[1-9][0-9]{0,9}$/,
    // A booking's and a loan's own ids (the row links the hull's record); a run's.
    booking: UUID_SHAPE,
    loan: UUID_SHAPE,
    run: UUID_SHAPE,
    // An interview's and an onboarding track's own ids; a milestone's act (the milestone, the act: one row each).
    interview: UUID_SHAPE,
    onboarding: UUID_SHAPE,
    milestone: /^[1-9][0-9]{0,9}:(?:delivered|received|done|unwound)$/,
});

/**
 * The Government records a `government` row links to (lib/governmentLinks.ts, `?view=government&page=…&<kind>=<id>`): not an
 * ENTITY_VIEWS record, so the owed tag matches them by the Government record its link names (lib/addressable.ts `govRecord`).
 * Only the three a vote is owed on; an office's term end owes nothing.
 */
export const WEEK_GOV_OWED_RECORDS = ['election', 'bill', 'motion'] as const;
/** The owed tag's key for a Government record kind (beside the ENTITY_VIEWS kinds, which are plain words). */
export const weekGovOwedKey = (kind: string): string => `government:${kind}`;

/** Rows a kind answers in a week; each reader reads one more to prove `more` (a floor, never a count). */
export const WEEK_KIND_CAP = 200;

/** The weeks a call may ask, as offsets from this week (four back, eight ahead). */
export const WEEK_OFFSET_MIN = -4;
export const WEEK_OFFSET_MAX = 8;

/** Where the zone came from: the member's profile, the device's, or neither (UTC). */
export type WeekZoneSource = 'profile' | 'device' | 'utc';

/**
 * Where a kind's answer stands: `server` every row this viewer may read in the week; `partial` the rows are real but the
 * read could not prove it saw every one (the cap reached, a bounded sub-read cut, one part of several unread); `failed`
 * nothing came (an error, the deadline, no slot, a switch or mode unread). A kind the viewer may not read, or whose module
 * is off, is absent.
 */
export const WEEK_STATES = ['server', 'partial', 'failed'] as const;
export type WeekState = typeof WEEK_STATES[number];

/** An edge of a window, on its own day. */
export const WEEK_EDGES = ['candidacy_opens', 'candidacy_closes', 'voting_opens', 'voting_closes', 'term_ends'] as const;
export type WeekEdge = typeof WEEK_EDGES[number];

/** One row, built field by field on the server (an allowlist). */
export interface WeekRow {
    kind: WeekKind;
    id: string;
    title: string;
    sub: string;
    /** ISO instant: a span's start, or a point row's instant. */
    at: string;
    /** ISO instant: a span's end, or null for a point row. */
    endsAt: string | null;
    edge?: WeekEdge;
    /** A view key or a 1c address (lib/notificationSpine.ts isNotificationLink). */
    link: string;
    /** The viewer is part of it by the row's own facts (Mine's legs). */
    mine: boolean;
    /** The module's own status word. */
    status?: string;
    /** Member ids for MemberChip, only where the module's row names them to this viewer. */
    people?: number[];
    /** The record carries a clearance or caveats: the screen marks it for the report picture. */
    classified?: true;
}

export interface WeekGroup {
    kind: WeekKind;
    state: WeekState;
    rows: WeekRow[];
    /** A further row this viewer may read lies past the cap: the kind is `partial`, a floor. */
    more: boolean;
}

/** One owed row the page may match a week row to: its link and the verb, nothing else. */
export interface WeekOwed { link: string; verb: string }

export interface WeekAnswer {
    zone: string;
    zoneSource: WeekZoneSource;
    /** The window: Monday 00:00 to the next Monday 00:00 on the zone's wall clock, ISO instants. */
    from: string;
    to: string;
    scope: WeekScope;
    unit: { name: string } | null;
    /** Asked with `also: ['free']` only: the member's own declared week (member_profiles.week_days), 0 for none, null unread. */
    freeDays?: number | null;
    /** Asked with `also: ['owed']` only: null when unread or past its cap (nothing says "nothing owed"). */
    owed?: WeekOwed[] | null;
    groups: WeekGroup[];
}

/** The owed tag's verb by the owed row's source. */
export const WEEK_OWED_VERBS: Readonly<Record<string, string>> = Object.freeze({ government: 'Vote', operation: 'Answer' });
export const WEEK_OWED_VERB_ELSE = 'Needs you';
/**
 * The owed-vote types (lib/db/sweeps/watch.ts GOVERNMENT_VOTE_TYPES names the same three). VOTE is "you have not
 * voted": a Government row of any other type (an officer's certify or flag) is "Needs you".
 */
export const WEEK_OWED_VOTE_TYPES: readonly string[] = Object.freeze(['election_voting_open', 'bill_vote_open', 'motion_vote_open']);
export const weekOwedVerbOf = (source: unknown, type: unknown): string => {
    if (typeof source !== 'string' || !Object.prototype.hasOwnProperty.call(WEEK_OWED_VERBS, source)) return WEEK_OWED_VERB_ELSE;
    if (source === 'government' && !(typeof type === 'string' && WEEK_OWED_VOTE_TYPES.includes(type))) return WEEK_OWED_VERB_ELSE;
    return WEEK_OWED_VERBS[source];
};

/** The words the server refuses in and the page draws. */
export const WEEK_WORDS = Object.freeze({
    unreadable: "Your week couldn't be read.",
    rateLimited: 'Too many reads of the week in a minute. Wait a moment, then try again.',
    payload: "This week couldn't be read. Reload and try again.",
    noUnit: 'My unit needs a unit and the roster.',
    unitTooLarge: 'Your unit has too many units under it to show by unit. Choose Mine or The org.',
});
