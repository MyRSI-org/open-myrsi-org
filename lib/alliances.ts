/** How a request or an alliance closed (org_alliances.closed_reason, with closed_at): Declined, Expired and Withdrawn
 *  derive from it on a Dissolved row (no new enum value, README rule 4). */
export type AllianceCloseReason = 'declined' | 'expired' | 'withdrawn' | 'ended' | 'reclassified_out';
export const DECLINE_LINE_MAX = 200;

/** Our private reading of a partner. */
export type AllianceReading = 'working_well' | 'no_opinion' | 'needs_attention' | 'avoid';

/** The scheduled pull's last outcome on a feed. */
export type PullOutcome = 'ok' | 'failed' | 'refused';
export const PULL_OUTCOMES: readonly PullOutcome[] = ['ok', 'failed', 'refused'];

/** Our outbound agreement with one partner (alliance_sharing.state): nothing flows until signed. */
export type SharingState = 'unsigned' | 'live' | 'withdrawn';

/** The classification ceiling an agreement sends at (alliance_sharing.ceiling) and a wiki-pages term's limit. */
export const SHARING_CEILING_MIN = 0;
export const SHARING_CEILING_MAX = 10;

/** The ledger of every record our feed sent a partner or withheld (alliance_share_ledger). */
export type ShareRecordKind = 'report' | 'advisory' | 'bulletin';
export type ShareOutcome = 'sent' | 'withheld';
/** Why a record was withheld, or (places_stripped alone) what was cut from one sent. */
export type ShareReason = 'ceiling' | 'caveat' | 'kind_off' | 'word_off' | 'places_stripped' | 'member' | 'client' | 'unsigned';

/** A term one org grants another inside an alliance. */
export type TermKind = 'intel_exchange' | 'partner_priority' | 'kit_on_request' | 'wiki_pages' | 'allied_trade' | 'joint_ops' | 'hull_loans' | 'written';
export const TERM_KINDS: readonly TermKind[] = ['intel_exchange', 'partner_priority', 'kit_on_request', 'wiki_pages', 'allied_trade', 'joint_ops', 'hull_loans', 'written'];
export type TermState = 'proposed' | 'in_force' | 'declined' | 'dropped' | 'withdrawn' | 'ended';
/** A written term's words, in characters (only a written term carries words). */
export const TERM_BODY_MIN = 1;
export const TERM_BODY_MAX = 140;
export const REQUESTER_LABEL_MAX = 80;

/** The agreed standing of a relationship (org_alliances.type, the enum alliance_type). */
export type AllianceStanding = 'Alliance' | 'Neutral' | 'Rivalry';

/** A relationship nobody has written to in this many days reads Quiet. */
export const QUIET_DAYS = 90;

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
    NEEDS_SIGN: { status: 403, words: 'Requires permission to sign for the org.' },
    BOTH_LISTED: { status: 409, words: 'Both orgs must be listed to send or receive requests.' },
    LIVE_PAIR: { status: 409, words: 'You already have a relationship with this org.' },
    NOT_ACCEPTING: { status: 409, words: "This org doesn't accept messages from new orgs." },
    COLD_TODAY: { status: 429, words: 'Limit reached: one message a day to orgs without a relationship.' },
    NUDGED: { status: 409, words: 'A reminder was already sent in the last 7 days.' },
    NOT_ALLIES: { status: 409, words: 'Terms require an alliance.' },
    TERM_NOT_OFFERED: { status: 409, words: "That term isn't supported." },
    /** A kept term whose module is off in the granting org (or, a mutual one, in either), or whose switches could not be read. */
    TERM_MODULE_OFF: { status: 409, words: 'That term needs its module enabled in both orgs.' },
    TERM_NOT_IN_FORCE: { status: 403, words: 'Not covered by your agreement with this org.' },
    NOT_IN_SCOPE: { status: 403, words: "This org doesn't share that with you." },
    NO_AGREEMENT: { status: 409, words: 'Sign a sharing agreement first.' },
    READING_AVOID: { status: 409, words: 'This org is assessed Avoid. Change the assessment before sharing.' },
    PUBLIC_NEEDS_CARD: { status: 409, words: 'List your org in the directory (Alliances › Org profile) before listing on the open web.' },
    GUEST_IS_CLIENT: { status: 403, words: "Clients can't hold a seat on another org's operation." },
    RECORD_GONE: { status: 404, words: 'That is no longer available.' },
    INVITES_FULL: { status: 409, words: 'Limit reached: 5 invite codes.' },
    /** The other org is suspended or closed on the platform: no request and no message reaches it. */
    ORG_OFFLINE: { status: 409, words: 'This org is offline. Try again later.' },
    /** An accept re-checks the Alliances switch of both orgs. */
    ALLIANCES_OFF_HERE: { status: 409, words: 'Alliances is disabled for your org.' },
    ALLIANCES_OFF_THERE: { status: 409, words: "Can't accept: this org has disabled Alliances." },
    /** A change into an Alliance re-checks the partner's switch too. */
    ALLIANCES_OFF_THERE_CHANGE: { status: 409, words: "Can't form an alliance: this org has disabled Alliances." },
    /** An Alliance takes both orgs: a change into one is an ask the other org agrees to. */
    ALLY_ASK_WAITING: { status: 409, words: 'Alliance already requested.' },
    ALLY_ASK_THEIRS: { status: 409, words: 'This org has already requested an alliance. Answer that request instead.' },
    ALLY_ASK_OWN: { status: 403, words: 'Only the other org can accept this request.' },
    ALLY_ASK_NOT_READY: { status: 409, words: "Alliance requests aren't available yet. No changes made." },
    /** A request that named another standing is never accepted as an Alliance: its sender did not ask for one. */
    NOT_ASKED_FOR_ALLIANCE: { status: 409, words: "This org didn't request an alliance. Accept as neutral, then request one." },
    /** A signature that mints keys re-checks the partner's switch too. */
    ALLIANCES_OFF_THERE_SHARING: { status: 409, words: "Can't share: this org has disabled Alliances." },
    /** A hull lent to an ally re-checks the partner's switch too. */
    ALLIANCES_OFF_THERE_LEND: { status: 409, words: "Can't lend a hull: this org has disabled Alliances." },
} as const;
