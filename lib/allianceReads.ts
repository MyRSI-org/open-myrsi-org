// =============================================================================
// What the Alliances reads answer on the wire: the board, a partner, a request, the terms, the strip, sharing and its
// ledger CSV, the inbox and a conversation, and the request card's caution partner line. Shared by the server readers
// (lib/db/alliances/reads/) and the screens. Browser-safe (its one runtime import is lib/alliances.ts): the browser
// program reads it.
// =============================================================================
// Every org is its id, name (its directory name, else the org's) and short code (lib/alliances.ts orgCodeOf); nothing of
// a partner's but what a row names. A partner whose Intelligence subject is above the reader's clearance is a hatched
// row on the board, dropped from the strip with no count, and its records (the partner, its request, its terms) answer
// the ONE 404.

import type {
    AllianceCloseReason, AllianceConflict, AllianceReading, AllianceStanding, ConflictOffer, PullOutcome, SharingState,
    ShareOutcome, ShareReason, ShareRecordKind, TermKind, TermState,
} from './alliances.js';
import type { ListMeta } from '../types.js';
import { ALLIANCE_WORDS } from './alliances.js';

/** The word members read for a standing. */
export type StandingWord = 'ally' | 'neutral' | 'rival';
export function standingWordOf(standing: AllianceStanding): StandingWord {
    return standing === 'Alliance' ? 'ally' : standing === 'Rivalry' ? 'rival' : 'neutral';
}

/** The ONE 404 every reader-decided Alliances record answers (a stranger, a Client, another org's member, no record). */
export const ALLIANCE_GONE_WORDS: string = ALLIANCE_WORDS.RECORD_GONE.words;

// ── The board (`alliance_board`) ────────────────────────────────────────────────────────────────────────────────────

/** Terms in force each way and both agreements' states: what flows. */
export interface BoardFlows {
    /** Our agreement with them (what we send), or null when none was ever written. */
    ours: SharingState | null;
    /** Theirs with us (what they send). */
    theirs: SharingState | null;
    /** The terms we grant them, in force, each kind once. */
    granted: TermKind[];
    /** The terms they grant us, in force. */
    received: TermKind[];
}

export interface BoardRelationship {
    withheld: false;
    allianceId: string;
    orgId: string;
    name: string;
    code: string;
    /** The roster's count (organizations.member_count), null when the org has none recorded. */
    memberCount: number | null;
    /** Their profile's logo and banner (the two images their directory card serves, sanitised), null when none is set. */
    logoUrl: string | null;
    bannerUrl: string | null;
    standing: AllianceStanding;
    since: string | null;
    /** Our private reading of them, or null. */
    reading: AllianceReading | null;
    flows: BoardFlows;
    /** Our last message either way (our copy), or null: "never", said only on a read that succeeded. */
    lastContactAt: string | null;
    /** Ninety days or more since the last message, else since the relationship began. */
    quiet: boolean;
}

/** A relationship above the reader's clearance: its place (the standing) and its age only. */
export interface BoardWithheldRow {
    withheld: true;
    standing: AllianceStanding;
    since: string | null;
}

export type BoardRow = BoardRelationship | BoardWithheldRow;

interface DecisionOrg { withheld: false; allianceId: string; orgId: string; name: string; code: string }

export type BoardDecision =
    | (DecisionOrg & { kind: 'incoming'; standing: AllianceStanding; sentAt: string | null; daysWaited: number; replied: boolean; expiresAt: string | null })
    | (DecisionOrg & { kind: 'outgoing'; standing: AllianceStanding; sentAt: string | null; daysWaited: number; expiresAt: string | null; mayNudge: boolean })
    /** An ask to become allies waiting on an Active Neutral or Rival pair: theirs, ours to answer; ours, waiting on them. */
    | (DecisionOrg & { kind: 'ally_incoming' | 'ally_outgoing'; standing: AllianceStanding; sentAt: string | null; daysWaited: number })
    | (DecisionOrg & { kind: 'unsigned' })
    | (DecisionOrg & { kind: 'conflict'; conflict: AllianceConflict; offer: ConflictOffer })
    | { withheld: true; kind: 'incoming' | 'outgoing' | 'ally_incoming' | 'ally_outgoing' | 'unsigned' | 'conflict' };

/**
 * Exact counts over every relationship. A facet on a column a hatched row does not show (sharing, quiet) counts the rows
 * shown only; the standing facets count hatched rows in their place.
 */
export interface BoardFacets { all: number; allied: number; neutral: number; rival: number; sharing: number; quiet: number }

export interface AllianceBoard {
    decisions: BoardDecision[];
    relationships: BoardRow[];
    facets: BoardFacets;
    /** How many relationships are hatched. */
    withheld: number;
    /** The open-advisory conflict was read for this viewer (they read Intelligence); false: it is not theirs to raise. */
    advisoriesRead: boolean;
}

// ── A partner (`alliance_partner?org=`) ─────────────────────────────────────────────────────────────────────────────

export type PartnerBand = 'conversation' | 'notes' | 'record';
export const PARTNER_BANDS: readonly PartnerBand[] = ['conversation', 'notes', 'record'];
/** Each band's page. */
export const PARTNER_PAGE = 20;

/** Their name and code; their roster count only while the pair is live (Active, or a request still waiting), else null. */
export interface PartnerFace { orgId: string; name: string; code: string; memberCount: number | null }

/** An ask to become allies waiting on the pair: who asked, when, and our own member who did (never theirs). */
export interface PartnerAllyAsk { by: 'us' | 'them'; at: string | null; userId: number | null }

export interface PartnerRelationship {
    allianceId: string;
    status: 'Pending' | 'Active' | 'Dissolved';
    standing: AllianceStanding;
    since: string | null;
    initiatedByUs: boolean;
    closedReason: AllianceCloseReason | null;
    closedAt: string | null;
    /** An Active pair not yet allied, one of the two waiting for the other to agree; else null. */
    allyAsk: PartnerAllyAsk | null;
}

export interface TermLine {
    id: string;
    kind: TermKind;
    state: TermState;
    /** A written term's words (both orgs' record); null for a wired one. */
    body: string | null;
    inherited: boolean;
    proposedAt: string;
    decidedAt: string | null;
}

export interface PartnerAgreement {
    /** Our agreement: our signer named to us. */
    ours: { state: SharingState; inherited: boolean; signedBy: number | null; signedAt: string | null } | null;
    /** Theirs: their signer is their org. */
    theirs: { state: SharingState; signedAt: string | null } | null;
    /** Terms proposed or in force, each way. */
    terms: { granted: TermLine[]; received: TermLine[] };
}

export interface PartnerMessage {
    id: string;
    conversationId: string;
    at: string;
    fromUs: boolean;
    /** Our sender (a MemberChip), never theirs. */
    senderUserId: number | null;
    body: string;
}

export interface PartnerNote { id: string; at: string; updatedAt: string; authorUserId: number | null; body: string }

export interface PartnerEvent {
    id: string;
    kind: string;
    at: string;
    /** Our member who acted (a MemberChip); null when it was them, the system or a reconstruction. */
    actorUserId: number | null;
    /** Seeded from the relationship's own row where the record holds nothing older. */
    reconstructed: boolean;
    detail: Record<string, string | number | boolean | null>;
}

export interface PartnerPage<T> { items: T[]; meta: ListMeta | null; next: string | null }

export interface PartnerFlows {
    lastPullAt: string | null;
    lastPullOutcome: PullOutcome | null;
    /** Records our feed sent them in the last 30 days (the ledger, exact). */
    sent30: number;
    /** Records from their feed dated in the last 30 days that the reader clears (Intelligence's reader: accepted, the
     *  legs, the markers, the blocked sources), exact; null when Intelligence is not this reader's to read. */
    received30: number | null;
    /** An Active Alliance with no live feed of ours from them (deleted, or withdrawn with the sharing): said in place of a
     *  pull. Signing again issues a fresh pair of keys and feeds. */
    feedRemoved: boolean;
}

export interface PartnerIntelligence {
    /**
     * Open advisories on their subject and on people our accepted records name as flying for them, at the reader's
     * clearance.
     */
    openAdvisories: number;
    /** Their feed's tier and agreement rate: intel:manage only (absent otherwise). */
    tier?: string | null;
    agreementRate?: number | null;
}

/** Their two links as far as the pair's sight reaches (the request read's rule, faceSightOf): as their card stands while
 *  allied or on their own request still waiting, on ours waiting only while it is listed; null after an end, a decline or
 *  an expiry, or with no card. Each sanitised (sanitizePublicLinkUrl), null when they gave none. */
export interface PartnerLinks { rsiOrgUrl: string | null; discordInviteUrl: string | null }

export interface AlliancePartnerRecord {
    partner: PartnerFace;
    links: PartnerLinks | null;
    relationship: PartnerRelationship;
    agreement: PartnerAgreement;
    reading: { reading: AllianceReading | null; reviewAt: string | null; setBy: number | null; setAt: string } | null;
    flows: PartnerFlows;
    /** Null: Intelligence is not this reader's (no intel:view, or the module off). */
    intelligence: PartnerIntelligence | null;
    conversation: PartnerPage<PartnerMessage>;
    notes: PartnerPage<PartnerNote>;
    record: PartnerPage<PartnerEvent>;
}

/** `band=` asks for one band's next page only. */
export type AlliancePartnerBandPage =
    | { band: 'conversation'; page: PartnerPage<PartnerMessage> }
    | { band: 'notes'; page: PartnerPage<PartnerNote> }
    | { band: 'record'; page: PartnerPage<PartnerEvent> };

// ── A request (`alliance_request?id=`) ──────────────────────────────────────────────────────────────────────────────

/**
 * What accepting as an alliance sets up: a key and a feed in each org, two agreements unsigned, and joint operations
 * both ways. Accepting as neutral sets up nothing.
 */
export type AcceptProvision = 'keys' | 'feeds' | 'agreements_unsigned' | 'joint_ops';
export const ACCEPT_PROVISIONS: readonly AcceptProvision[] = ['keys', 'feeds', 'agreements_unsigned', 'joint_ops'];

/** Their face. The profile fields and the roster count only while the pair is live (Active, or a request still waiting);
 *  after an end, a decline or an expiry the name and code alone, every other field null or empty. */
export interface RequestFace {
    orgId: string;
    name: string;
    code: string;
    description: string | null;
    logoUrl: string | null;
    bannerUrl: string | null;
    focusAreas: string[];
    recruitment: string | null;
    rsiOrgUrl: string | null;
    discordInviteUrl: string | null;
    memberCount: number | null;
}

export interface AllianceRequestRecord {
    allianceId: string;
    direction: 'incoming' | 'outgoing';
    status: 'Pending' | 'Active' | 'Dissolved';
    /** The standing the request named. */
    standing: AllianceStanding;
    sentAt: string | null;
    expiresAt: string | null;
    daysWaited: number;
    closedReason: AllianceCloseReason | null;
    closedAt: string | null;
    declineLine: string | null;
    /** The message in the requester's own words. */
    message: string | null;
    /** Ours: the member who sent it, else "your org"; theirs: always their org. */
    sentBy: { kind: 'member'; userId: number } | { kind: 'org' };
    face: RequestFace;
    /** Our own records only. */
    ourRecords: {
        /** Our requests a dispatcher's mark stamped as theirs (exact). */
        stampedRequests: number;
        /** Open advisories at the reader's clearance; null when Intelligence is not theirs to read. */
        advisories: number | null;
        /** Accepted records from a trusted partner's feed on them, at the reader's clearance; null as above. */
        extRecords: number | null;
    };
    /** What Accept as an alliance provisions (an incoming request still waiting); empty otherwise. */
    provisions: AcceptProvision[];
    /** "Accepting needs alliance:sign, held by N people": exact, or null when it could not be counted exactly. */
    signHolders: number | null;
}

// ── The terms (`alliance_terms?org=`) ───────────────────────────────────────────────────────────────────────────────

export const TERMS_PAGE = 50;

export interface TermEntry extends TermLine {
    direction: 'granted' | 'received';
    ceiling: number | null;
    droppedAt: string | null;
    /** Whether we dropped it; null while not dropped. */
    droppedByUs: boolean | null;
    /** How many pages or stockrooms the grantor's scope names; null for a kind that takes none. */
    scope: { pages: number; stockrooms: number } | null;
}

export interface AllianceTermsRecord {
    partnerOrgId: string;
    /** The pair is an Active Alliance now. */
    allied: boolean;
    /** What we may offer them today (WIRED_TERMS by `available`, then a written term); none off Alliance. */
    offerable: TermKind[];
    terms: TermEntry[];
    meta: ListMeta;
    next: string | null;
}

// ── Sharing (`alliance_sharing?org=`) and its ledger (`alliance_ledger_csv?org=`) ──────────────────────────────────

/** The ledger's page on the sharing record. */
export const SHARING_LEDGER_PAGE = 50;

/** What our agreement sends them (alliance_sharing's scope columns). */
export interface SharingScope {
    sendAdvisories: boolean;
    sendReports: boolean;
    sendBulletins: boolean;
    sendPlaces: boolean;
    reportWords: string[];
    ceiling: number;
}

/** One ledger line: a record our feed (or a bulletin copy) sent them or withheld, with its reason. */
export interface SharingLedgerLine {
    id: string;
    at: string;
    kind: ShareRecordKind;
    /** Null, with `level`, on a line whose record sits above the reader's clearance. */
    recordId: string | null;
    level: number | null;
    outcome: ShareOutcome;
    reason: ShareReason | null;
}

export interface AllianceSharingRecord {
    partner: PartnerFace;
    /** The pair is an Active Alliance now (only then may an agreement be signed or set). */
    allied: boolean;
    /** Our agreement (what we send): null when none was ever written. Our signer named to us. */
    ours: {
        state: SharingState; inherited: boolean; scope: SharingScope; signedBy: number | null; signedAt: string | null; withdrawnAt: string | null;
    } | null;
    /** Theirs with us: its state only (their signer is their org). */
    theirs: { state: SharingState; signedAt: string | null } | null;
    /** The ledger's last 30 days, newest first, keyset (the filter all SQL, so listMetaOf), and its exact counts. */
    ledger: { lines: SharingLedgerLine[]; meta: ListMeta; next: string | null; sent30: number; withheld30: number };
    /** Our feed's last pull and what came from theirs in 30 days (exact). */
    flows: PartnerFlows;
    /** Their feed's tier and agreement rate: intel:manage (with Intelligence on) only, absent otherwise. */
    tier?: { tier: string | null; agreementRate: number | null };
}

/** The ledger as a CSV document (the shared formula-defusing writer); `truncated` when the cap cut it, its last line saying so. */
export interface AllianceLedgerCsv { csv: string; rows: number; truncated: boolean }

// ── The inbox (`alliance_inbox`) and a conversation (`alliance_conversation?id=`) ──────────────────────────────────

/** Waiting on us (their message is the latest), Ours (the reader holds the claim), All, Quiet (90 days since the latest). */
export type InboxView = 'waiting' | 'ours' | 'all' | 'quiet';
export const INBOX_VIEWS: readonly InboxView[] = ['waiting', 'ours', 'all', 'quiet'];
export const INBOX_PAGE = 50;
/** The longest search the inbox takes. */
export const INBOX_Q_MAX = 100;
/** The latest message's opening words on an inbox row. */
export const INBOX_PREVIEW_CHARS = 140;

export interface InboxConversation {
    conversationId: string;
    partner: { orgId: string; name: string; code: string };
    /** Our live relationship's standing, or null: none (a message from an org we have no relationship with). */
    standing: AllianceStanding | null;
    /** No live relationship, but a request waiting between us (either way, not past its expiry). */
    pending: boolean;
    latestAt: string;
    latestFromUs: boolean;
    preview: string;
    /** Their messages since this member last read it, exact. */
    unread: number;
    /** Our member holding the claim (a MemberChip), or null. */
    claimedBy: number | null;
    waiting: boolean;
    quiet: boolean;
}


/** Exact over our copies (the inbox is read whole and grouped, so no list meta). With `q`, over the matching ones. */
export interface InboxFacets { waiting: number; ours: number; all: number; quiet: number }

export interface AllianceInbox {
    view: InboxView;
    q: string | null;
    /** A conversation with an org withheld from the reader is not here, and not counted. */
    rows: InboxConversation[];
    facets: InboxFacets;
    next: string | null;
}

/** A conversation's page of messages. */
export const CONVERSATION_PAGE = 50;

export interface AllianceConversationRecord {
    conversationId: string;
    partner: { orgId: string; name: string; code: string };
    standing: AllianceStanding | null;
    /** No live relationship, but a request waiting between us (either way, not past its expiry). */
    pending: boolean;
    /** Any pair row of ours with them (live, ended or a closed request): the partner record opens for it. */
    hasRecord: boolean;
    claimedBy: number | null;
    /** Who a hand may go to, as `hand_conversation` would take them (live, off the Client role, not banned, holding
     *  alliance:view, never the claimer), ascending; `complete` false when the holder list was capped or its office half
     *  could not be read. Null: the reader may not hand (no alliance:manage). */
    handTo: { ids: number[]; complete: boolean } | null;
    /** Our copy only, newest first, keyset; no receipts (theirs is never read). */
    messages: PartnerPage<PartnerMessage>;
}

// ── The strip (`alliance_strip`) and the caution partner line ───────────────────────────────────────────────────────

export interface AllianceStripEntry {
    name: string;
    code: string;
    standing: StandingWord;
    /** The one line a signer wrote for our members, or null. */
    line: string | null;
}

export interface AllianceStrip { partners: AllianceStripEntry[] }

export interface CautionPartnerLine extends AllianceStripEntry {
    /** The request was stamped as theirs at filing, or the client's records name the partner's code. */
    source: 'stamped' | 'records';
}

/** The request card's partner line: the partners the request is linked to, or `not_checked` when a read failed. */
export type CautionPartner = { state: 'checked'; partners: CautionPartnerLine[] } | { state: 'not_checked' };

/** The days from `fromIso` to `now`, whole, never below 0; 0 for an unreadable instant. */
export function daysSince(fromIso: string | null, now: Date): number {
    const t = fromIso ? Date.parse(fromIso) : NaN;
    if (!Number.isFinite(t)) return 0;
    return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}
