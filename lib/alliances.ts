// =============================================================================
// =============================================================================
// Every list is word for word and in the order of its CHECK; every bound is the CHECK's. Readonly arrays with hand-written
// unions: no mapped or conditional types. Below them, the pure rules over these words (tests/allianceRules.test.ts): review
// dates, the three conflicts, quiet, expiry, the nudge, the cold limit, the org code, the wired-term registry and the
// refusals in words. No database and no React: the server, the client and the tests read the same rules.

import { INTEL_WORDS, type IntelWord } from './intelVocab.js';

/** How a request or an alliance closed (org_alliances.closed_reason, with closed_at): Declined, Expired and Withdrawn
 *  derive from it on a Dissolved row (no new enum value, README rule 4). */
export type AllianceCloseReason = 'declined' | 'expired' | 'withdrawn' | 'ended' | 'reclassified_out';
export const ALLIANCE_CLOSE_REASONS: readonly AllianceCloseReason[] = ['declined', 'expired', 'withdrawn', 'ended', 'reclassified_out'];

/** A decline's one optional line (org_alliances.decline_line), in characters. */
export const DECLINE_LINE_MIN = 1;
export const DECLINE_LINE_MAX = 200;

/** A request waits this many days, then expires (035 gives every request waiting on upgrade day this many from the paste). */
export const REQUEST_DAYS = 30;

/** Our private reading of a partner. */
export type AllianceReading = 'working_well' | 'no_opinion' | 'needs_attention' | 'avoid';
export const ALLIANCE_READINGS: readonly AllianceReading[] = ['working_well', 'no_opinion', 'needs_attention', 'avoid'];

export type LegacyHealthRating = 'Excellent' | 'Good' | 'Neutral' | 'Poor' | 'Hostile';
export const LEGACY_HEALTH_RATINGS: readonly LegacyHealthRating[] = ['Excellent', 'Good', 'Neutral', 'Poor', 'Hostile'];
export const READING_OF_LEGACY: Readonly<Record<LegacyHealthRating, AllianceReading>> = Object.freeze({
    Excellent: 'working_well',
    Good: 'working_well',
    Neutral: 'no_opinion',
    Poor: 'needs_attention',
    Hostile: 'avoid',
});

/** Days from setting a reading to its review date; null: the reading is never reviewed. */
export const READING_REVIEW_DAYS: Readonly<Record<AllianceReading, number | null>> = Object.freeze({
    working_well: 180,
    no_opinion: null,
    needs_attention: 30,
    avoid: 7,
});

/** The scheduled pull's last outcome on a feed. */
export type PullOutcome = 'ok' | 'failed' | 'refused';
export const PULL_OUTCOMES: readonly PullOutcome[] = ['ok', 'failed', 'refused'];

/** Our outbound agreement with one partner (alliance_sharing.state): nothing flows until signed. */
export type SharingState = 'unsigned' | 'live' | 'withdrawn';
export const SHARING_STATES: readonly SharingState[] = ['unsigned', 'live', 'withdrawn'];

/** The classification ceiling an agreement sends at (alliance_sharing.ceiling) and a wiki-pages term's limit. */
export const SHARING_CEILING_MIN = 0;
export const SHARING_CEILING_MAX = 10;

/** The words an agreement may send reports on: the six intelligence words (lib/intelVocab.ts). */
export const SHARING_REPORT_WORDS: readonly IntelWord[] = INTEL_WORDS;

/** What a new agreement sends before anyone narrows or widens it: its column defaults. */
export interface AgreementScope {
    readonly sendAdvisories: boolean;
    readonly sendReports: boolean;
    readonly sendBulletins: boolean;
    readonly sendPlaces: boolean;
    readonly reportWords: readonly IntelWord[];
    readonly ceiling: number;
}
export const NEW_AGREEMENT: AgreementScope = Object.freeze({
    sendAdvisories: true,
    sendReports: true,
    sendBulletins: false,
    sendPlaces: false,
    reportWords: Object.freeze(['hostile', 'watch'] as IntelWord[]),
    ceiling: 0,
});

/** The ledger of every record our feed sent a partner or withheld (alliance_share_ledger). */
export type ShareRecordKind = 'report' | 'advisory' | 'bulletin';
export const SHARE_RECORD_KINDS: readonly ShareRecordKind[] = ['report', 'advisory', 'bulletin'];
export type ShareOutcome = 'sent' | 'withheld';
export const SHARE_OUTCOMES: readonly ShareOutcome[] = ['sent', 'withheld'];
/** Why a record was withheld, or (places_stripped alone) what was cut from one sent. */
export type ShareReason = 'ceiling' | 'caveat' | 'kind_off' | 'word_off' | 'places_stripped' | 'member' | 'client' | 'unsigned';
export const SHARE_REASONS: readonly ShareReason[] = ['ceiling', 'caveat', 'kind_off', 'word_off', 'places_stripped', 'member', 'client', 'unsigned'];
/** The one reason a record SENT may carry. */
export const SENT_REASON: ShareReason = 'places_stripped';

/** A term one org grants another inside an alliance. */
export type TermKind = 'intel_exchange' | 'partner_priority' | 'kit_on_request' | 'wiki_pages' | 'allied_trade' | 'joint_ops' | 'hull_loans' | 'written';
export const TERM_KINDS: readonly TermKind[] = ['intel_exchange', 'partner_priority', 'kit_on_request', 'wiki_pages', 'allied_trade', 'joint_ops', 'hull_loans', 'written'];
export type TermState = 'proposed' | 'in_force' | 'declined' | 'dropped' | 'withdrawn' | 'ended';
export const TERM_STATES: readonly TermState[] = ['proposed', 'in_force', 'declined', 'dropped', 'withdrawn', 'ended'];
/** The states a term is open in: one per grantor, alliance and kind (written terms aside). */
export const OPEN_TERM_STATES: readonly TermState[] = ['proposed', 'in_force'];
/** A written term's words, in characters (only a written term carries words). */
export const TERM_BODY_MIN = 1;
export const TERM_BODY_MAX = 140;

/** The one sentence our members read about a partner, in characters. */
export const MEMBER_LINE_MIN = 1;
export const MEMBER_LINE_MAX = 140;
/** The most a diplomatic message or one of our notes holds (refused in words past it, never cut). */
export const DIPLOMATIC_TEXT_MAX = 4000;

/** An org's kit ask: the asking org's label on the granting org's queue (warehouse_requests.requester_label). */
export const REQUESTER_LABEL_MIN = 1;
export const REQUESTER_LABEL_MAX = 80;

// ── The rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const addDays = (from: Date, days: number): Date => new Date(from.getTime() + days * DAY_MS);

/** When a reading set at `setAt` falls due for review: 180, none, 30 or 7 days. Null: never reviewed. */
export function reviewAtOf(reading: AllianceReading, setAt: Date): Date | null {
    const days = READING_REVIEW_DAYS[reading];
    return days === null ? null : addDays(setAt, days);
}

/** The agreed standing of a relationship (org_alliances.type, the enum alliance_type). */
export type AllianceStanding = 'Alliance' | 'Neutral' | 'Rivalry';

export type AllianceConflict = 'allied_avoid' | 'allied_advisory' | 'rival_working';
export const ALLIANCE_CONFLICTS: readonly AllianceConflict[] = ['allied_avoid', 'allied_advisory', 'rival_working'];

/** The offer each conflict carries: narrow the scope, open the dossier, or clear a stale declaration. */
export type ConflictOffer = 'narrow_scope' | 'open_dossier' | 'clear_declaration';
export const CONFLICT_OFFER: Readonly<Record<AllianceConflict, ConflictOffer>> = Object.freeze({
    allied_avoid: 'narrow_scope',
    allied_advisory: 'open_dossier',
    rival_working: 'clear_declaration',
});

export interface ConflictFacts {
    /** The standing of a LIVE (Active) relationship; a waiting request is a decision of its own, never a conflict. */
    readonly standing: AllianceStanding;
    /** Our reading of them, or null when we have none. */
    readonly reading: AllianceReading | null;
    /**
     * Open advisories on their subject and on people our accepted records name as flying for them, at the reader's
     * clearance. The reader counts them; a count it could not take is its to refuse, never a 0 here.
     */
    readonly openAdvisories: number;
}

/** The one conflict a live relationship raises, or null. Allied and Avoid comes first: narrowing the scope answers both
 *  allied conflicts at once. */
export function conflictOf(facts: ConflictFacts): AllianceConflict | null {
    if (facts.standing === 'Alliance' && facts.reading === 'avoid') return 'allied_avoid';
    if (facts.standing === 'Alliance' && facts.openAdvisories > 0) return 'allied_advisory';
    if (facts.standing === 'Rivalry' && facts.reading === 'working_well') return 'rival_working';
    return null;
}

/** A relationship nobody has written to in this many days reads Quiet. */
export const QUIET_DAYS = 90;

/** Quiet: QUIET_DAYS or more since the last message, or, with none ever ("never"), since the relationship began. Measured
 *  from recorded times only, never estimated. */
export function isQuiet(lastMessageAt: Date | null, since: Date, now: Date): boolean {
    const from = lastMessageAt ?? since;
    return now.getTime() - from.getTime() >= QUIET_DAYS * DAY_MS;
}

/** A request sent at `sentAt` expires REQUEST_DAYS later (org_alliances.expires_at). */
export function requestExpiresAt(sentAt: Date): Date {
    return addDays(sentAt, REQUEST_DAYS);
}

/** Expired from the instant its expiry arrives, as the clock's claim reads it (`expires_at <= now()`). */
export function requestExpired(expiresAt: Date, now: Date): boolean {
    return expiresAt.getTime() <= now.getTime();
}

/** One nudge per request in this many days (org_alliances.nudged_at). */
export const NUDGE_DAYS = 7;

export function nudgeAllowed(nudgedAt: Date | null, now: Date): boolean {
    return nudgedAt === null || now.getTime() - nudgedAt.getTime() >= NUDGE_DAYS * DAY_MS;
}

/**
 * Messages an org may send another it has no alliance with, per window: one a day, counted on the recipient's copy
 * over the last COLD_WINDOW_HOURS.
 */
export const COLD_PER_DAY = 1;
export const COLD_WINDOW_HOURS = 24;

export interface ColdFacts {
    /** The pair holds an Active Alliance: not a cold message, no limit and no consent needed. */
    readonly allied: boolean;
    /** The recipient accepts messages from orgs it has no alliance with (org_directory_profiles.accepts_diplomatic_messages). */
    readonly acceptsApproaches: boolean;
    /** Our messages already on the recipient's copy from the last COLD_WINDOW_HOURS. */
    readonly sentInWindow: number;
}

/** Why a message to another org is refused, or null when it may go. */
export function coldRefusal(facts: ColdFacts): 'NOT_ACCEPTING' | 'COLD_TODAY' | null {
    if (facts.allied) return null;
    if (!facts.acceptsApproaches) return 'NOT_ACCEPTING';
    return facts.sentInWindow >= COLD_PER_DAY ? 'COLD_TODAY' : null;
}

/** The longest org code. */
export const ORG_CODE_MAX = 10;

const RSI_HOSTS: readonly string[] = ['robertsspaceindustries.com', 'www.robertsspaceindustries.com'];

/** The RSI organisation id an RSI org link names (https://robertsspaceindustries.com/orgs/LYRAR, a language prefix or a
 *  trailing page allowed), in capitals; null for any other link. The link is unverified. */
export function rsiOrgIdOf(url: string | null | undefined): string | null {
    if (!url) return null;
    let parsed: URL;
    try {
        parsed = new URL(url.trim());
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!RSI_HOSTS.includes(parsed.hostname.toLowerCase())) return null;
    const match = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?orgs\/([A-Za-z0-9]{1,10})(?:\/|$)/i.exec(parsed.pathname);
    return match ? match[1].toUpperCase() : null;
}

/** The RSI organisation ids more than one org's profile names: none of them is anybody's code. */
export function sharedRsiIdsOf(rsiOrgUrls: ReadonlyArray<string | null | undefined>): Set<string> {
    const seen = new Set<string>();
    const shared = new Set<string>();
    for (const url of rsiOrgUrls) {
        const id = rsiOrgIdOf(url);
        if (!id) continue;
        if (seen.has(id)) shared.add(id);
        seen.add(id);
    }
    return shared;
}

/**
 * An org's short code beside a guest's name, on the board and in the directory: its RSI organisation id when no
 * other org on MyRSI names the same one, else the first ten letters and digits of its MyRSI address in capitals. A
 * label only, never an identity or a key.
 */
export function orgCodeOf(org: { readonly slug: string; readonly rsiOrgUrl: string | null | undefined }, sharedRsiIds: ReadonlySet<string>): string {
    const rsi = rsiOrgIdOf(org.rsiOrgUrl);
    if (rsi && !sharedRsiIds.has(rsi)) return rsi;
    return org.slug.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ORG_CODE_MAX);
}

/** A term the app carries out; a written term is a promise between people and is not here. */
export type WiredTermKind = 'intel_exchange' | 'partner_priority' | 'kit_on_request' | 'wiki_pages' | 'allied_trade' | 'joint_ops' | 'hull_loans';

/** The module switch (organizations.features) a term needs on; null: it needs none. */
export type TermFeature = 'intel' | 'operations' | 'warehouse' | 'wiki' | 'marketplace' | 'fleet';

export interface TermContext {
    /** Whether the org has the module on (the reader resolves it through the registry's default). */
    readonly featureOn: (feature: TermFeature) => boolean;
}

export interface WiredTerm {
    readonly kind: WiredTermKind;
    /** Accepting one writes the acceptor's own grant back, in its own tenant, by its own act. */
    readonly mutual: boolean;
    readonly feature: TermFeature | null;
    /** The slice that makes the app keep it. Until that lands the term is never offered. */
    readonly keeper: string;
    readonly available: (ctx: TermContext) => boolean;
}

const term = (t: WiredTerm): WiredTerm => Object.freeze(t);

/** Every wired term, in alliance_terms.kind's order. Each `available` turns on in its keeper's slice, and only there. */
export const WIRED_TERMS: readonly WiredTerm[] = Object.freeze([
    // The exchange rides on the sharing agreement, joint operations on the operation invite. An allied listing of the grantor
    // reaches the partner while the grant is in force (lib/db/marketplace/sides.ts).
    term({ kind: 'intel_exchange', mutual: true, feature: 'intel', keeper: 'L4', available: (ctx) => ctx.featureOn('intel') }),
    // A client we mark as flying with the partner files ahead in our dispatch queue
    // (lib/db/alliances/priority.ts). Dispatch is no module, so it needs none.
    term({ kind: 'partner_priority', mutual: false, feature: null, keeper: 'L5a', available: () => true }),
    // An ally's ask files into the granting org's own Warehouse queue (lib/db/alliances/kit.ts).
    term({ kind: 'kit_on_request', mutual: false, feature: 'warehouse', keeper: 'L5a', available: (ctx) => ctx.featureOn('warehouse') }),
    // The partner's members read the grantor's named pages through the Wiki's outsider
    // mode, while the Wiki is on in the granting org.
    term({ kind: 'wiki_pages', mutual: false, feature: 'wiki', keeper: 'L5b', available: (ctx) => ctx.featureOn('wiki') }),
    term({ kind: 'allied_trade', mutual: true, feature: 'marketplace', keeper: 'M08 K7', available: (ctx) => ctx.featureOn('marketplace') }),
    term({ kind: 'joint_ops', mutual: true, feature: 'operations', keeper: 'L4', available: (ctx) => ctx.featureOn('operations') }),
    // A Loan out or org-owned hull of the grantor lent to the partner org (lib/db/fleetLoans.ts issueLoan's partner branch,
    // asserted by lib/db/alliances/hullLoans.ts), while Fleet is on in the granting org (a lend also needs it on in the
    // partner's).
    term({ kind: 'hull_loans', mutual: false, feature: 'fleet', keeper: 'L14', available: (ctx) => ctx.featureOn('fleet') }),
]);

/** The wired terms an org may offer a partner today. */
export function offerableTerms(ctx: TermContext): WiredTermKind[] {
    return WIRED_TERMS.filter((term) => term.available(ctx)).map((term) => term.kind);
}

// ── Realtime ──────────────────────────────────────────────────────────────────────────────────

/** What an `alliance_update` or `diplomacy_update` signal is about: both stay STAFF events and id-only, each carrying one
 *  of these words so a client refetches only the slice that moved. */
export type AllianceUpdateKind = 'relation' | 'request' | 'terms' | 'sharing' | 'conversation' | 'note' | 'profile' | 'partner_face';
/** `partner_face`: an org in a live pair with us changed what we read of it (its Branding copy or its listing). */
export const ALLIANCE_UPDATE_KINDS: readonly AllianceUpdateKind[] = ['relation', 'request', 'terms', 'sharing', 'conversation', 'note', 'profile', 'partner_face'];

/**
 * The words a retired v15 Alliances name answers (a stale tab): the five v15 subsets (410, api/query.ts RETIRED_SUBSETS),
 * the six v15 actions (400, api/services.ts RETIRED_ACTION_WORDS) and respond's `accept` boolean (400).
 */
export const ALLIANCES_RETIRED_WORDS = 'Alliances was updated. Reload to see it.';

// ── Refusals in words ───────────────────────────────────────────────────────────────────────────────────

export const ALLIANCE_WORDS = {
    NEEDS_SIGN: { status: 403, words: 'Only someone who can sign for the org can do that.' },
    BOTH_LISTED: { status: 409, words: 'Both of you must be listed to send or receive a request.' },
    LIVE_PAIR: { status: 409, words: 'You already have a relationship with this org.' },
    NOT_ACCEPTING: { status: 409, words: 'They are not accepting messages from orgs they have no alliance with.' },
    COLD_TODAY: { status: 429, words: 'You can write to an org you have no alliance with once a day.' },
    NUDGED: { status: 409, words: 'You nudged them in the last 7 days.' },
    NOT_ALLIES: { status: 409, words: 'Terms are only for allies.' },
    TERM_NOT_OFFERED: { status: 409, words: 'That term is not something the app can keep yet.' },
    /** A kept term whose module is off in the granting org (or, a mutual one, in either), or whose switches could not be read. */
    TERM_MODULE_OFF: { status: 409, words: 'That term needs a module switched on in both orgs.' },
    TERM_NOT_IN_FORCE: { status: 403, words: "That isn't part of your agreement with them." },
    NOT_IN_SCOPE: { status: 403, words: "That isn't something they share with you." },
    NO_AGREEMENT: { status: 409, words: 'Sign a sharing agreement first.' },
    READING_AVOID: { status: 409, words: 'You marked them Avoid. Change your reading before sharing with them.' },
    PUBLIC_NEEDS_CARD: { status: 409, words: 'List your card to other orgs on Our face before listing on the open web.' },
    GUEST_IS_CLIENT: { status: 403, words: "Clients can't hold a seat on another org's operation." },
    RECORD_GONE: { status: 404, words: 'That is no longer available.' },
    /** The other org is suspended or closed on the platform: no request and no message reaches it. */
    ORG_OFFLINE: { status: 409, words: 'They are offline. Try again when they are back.' },
    /** An accept re-checks the Alliances switch of both orgs. */
    ALLIANCES_OFF_HERE: { status: 409, words: 'Alliances is switched off for your org.' },
    ALLIANCES_OFF_THERE: { status: 409, words: 'They have switched Alliances off, so the request cannot be accepted.' },
    /** A change into an Alliance re-checks the partner's switch too. */
    ALLIANCES_OFF_THERE_CHANGE: { status: 409, words: 'They have switched Alliances off, so you cannot become allies.' },
    /** An Alliance takes both orgs: a change into one is an ask the other org agrees to (allyAsk.ts). */
    ALLY_ASK_WAITING: { status: 409, words: 'You have already asked them to become allies. Nothing changes until they agree.' },
    ALLY_ASK_THEIRS: { status: 409, words: 'They have already asked you to become allies. Answer that instead.' },
    ALLY_ASK_OWN: { status: 403, words: 'You asked them, so only they can agree.' },
    ALLY_ASK_NOT_READY: { status: 409, words: 'Asking to become allies is not ready yet. Nothing was changed.' },
    /** A request that named another standing is never accepted as an Alliance: its sender did not ask for one. */
    NOT_ASKED_FOR_ALLIANCE: { status: 409, words: 'They did not ask for an alliance. Accept as neutral, then ask them to become allies.' },
    /** A signature that mints keys re-checks the partner's switch too. */
    ALLIANCES_OFF_THERE_SHARING: { status: 409, words: 'They have switched Alliances off, so sharing cannot start.' },
    /** A hull lent to an ally re-checks the partner's switch too. */
    ALLIANCES_OFF_THERE_LEND: { status: 409, words: 'They have switched Alliances off, so a hull cannot be lent to them.' },
} as const;
