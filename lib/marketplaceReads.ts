// =============================================================================
// What the Marketplace's reads answer, as plain interfaces
// =============================================================================
// The server builds these in lib/db/marketplace/reads/ and the screens read them. Type-only imports, so the module
// compiles in both programs and drags nothing of the server into the browser's.
//
// Who is shown how.
//   - a member of the viewer's own org is a member id (the screen hydrates it through MemberChip);
//   - the viewer's own org is `own`; another org is its id, its name and its short code;
//   - a member of ANOTHER org is the guest label only (lib/guestLabel.ts): never a name, an avatar or a user id.
// A rating's mean never travels without its count; a figure that could not be read is null, never 0.

import type { GuestLabel } from './guestLabel.js';
import type { BackedKind, CancelOutcome, ContractSide, ListingBacked, ShelfScope } from './marketplace.js';
import type { ListMeta } from '../types.js';

export type TraderFace =
    | { kind: 'member'; memberId: number | null }
    | { kind: 'org'; own: true }
    | { kind: 'org'; own: false; orgId: string; name: string; code: string }
    | { kind: 'guest'; label: GuestLabel }
    /** A contract side whose org has left the platform: the name the contract froze at propose, else null. */
    | { kind: 'gone'; name: string | null };

/**
 * Member free text (a message, the terms, a cancel reason, a rating's words) travels with the capture marking: a screen
 * draws `text` inside an element carrying `data-capture="classified"`, so an Alt+B capture leaves it out. The shape
 * makes the marking impossible to drop: there is no bare string to draw.
 */
export interface MarkedText {
    text: string;
    capture: 'classified';
}
export const markText = (text: string): MarkedText => ({ text, capture: 'classified' });
export const markTextOrNull = (text: string | null | undefined): MarkedText | null =>
    (typeof text === 'string' && text.trim() !== '' ? markText(text) : null);

/** One member's or one org's trading record, never both. */
export interface TraderRecordSummary {
    /** The mean of the ratings with their count; the mean is null while the count is 0. */
    rating: { mean: number | null; count: number };
    completed: number;
    /** Of the contracts it accepted as the seller, how many it delivered. */
    delivered: { delivered: number; accepted: number };
    /** The median reply (an offer arriving to the owner side's accept or cancel), over `count` replies. */
    reply: { medianSeconds: number | null; count: number };
    /** A count, never a score. */
    cancelled: number;
}

// ── The shelf ──────────────────────────────────────────────────────────────────

/** The seller filter: the org's own listings, its members', allied orgs', the platform's. */
export const SHELF_SELLER_FILTERS = ['org', 'members', 'allied', 'platform'] as const;
export type ShelfSellerFilter = typeof SHELF_SELLER_FILTERS[number];

/** A keyset position: the last row's creation time and id. */
/** How the shelf is sorted (045's `sort` key): newest first, or soonest to end with the undated last. */
export const SHELF_SORTS = ['newest', 'ending'] as const;
export type ShelfSort = typeof SHELF_SORTS[number];

/** The keyset follows the sort: newest `{ createdAt, id }`; ending `{ expiresAt, id }`, expiresAt null among the undated. */
export type ShelfCursor = { createdAt: string; id: string } | { expiresAt: string | null; id: string };

/** What the shelf is asked. */
export interface ShelfQuery {
    q?: string;
    kind?: 'item' | 'service';
    type?: 'sell' | 'buy' | 'offer' | 'request';
    categoryId?: number;
    placeId?: number;
    seller?: ShelfSellerFilter;
    backed?: ListingBacked;
    /** Only the listings that do (true) or do not (false) name part-trade goods. */
    barter?: boolean;
    sort?: ShelfSort;
    after?: ShelfCursor;
    limit?: number;
}

export interface ShelfRow {
    id: string;
    /** How the row reached the viewer: their own org's, an ally's under a trade term in force, or the platform's. */
    scope: ShelfScope;
    title: string;
    kind: string;
    listingType: string;
    seller: TraderFace;
    quantity: number | null;
    priceUec: number | null;
    priceType: string;
    /** The price times the quantity for a per-unit price, else the price. */
    totalUec: number | null;
    categoryId: number | null;
    placeId: number | null;
    location: string | null;
    tags: string[];
    backed: BackedKind;
    /** The listing names part-trade goods. */
    barter: boolean;
    expiresAt: string | null;
    createdAt: string;
}

/** The quick rows' exact counts, over every filter but the seller and the type chips' own. */
export interface ShelfCounts {
    total: number;
    own: number;
    /** Of `own`: the org's own listings (From the org) and its members' (Members); the two add up to `own`. */
    org: number;
    members: number;
    allied: number;
    platform: number;
    sell: number;
    buy: number;
    offer: number;
    request: number;
}

export interface ShelfPage {
    rows: ShelfRow[];
    next: ShelfCursor | null;
    counts: ShelfCounts;
    meta: ListMeta;
}

// ── A listing ──────────────────────────────────────────────────────────────────

export interface ListingBay {
    id: number;
    name: string;
}

/**
 * The stock or armoury line behind our own org's listing, for a viewer who may act for the org or holds the line's own
 * view permission (warehouse:view, qm:view); never a Client (by role id), never another org.
 */
export interface ListingOwnStock {
    onHand: number;
    held: number;
    bay: ListingBay | null;
}

export interface ListingBuildTerms {
    leadTimeDays: number | null;
    buildCapacity: number | null;
    buyerSuppliesNote: string | null;
}

export interface ListingConsideration {
    componentType: string;
    label: string;
    quantity: number;
    notes: string | null;
}

export interface ListingView {
    id: string;
    scope: ShelfScope;
    status: string;
    /**
     * Our own org's listing a moderator took down (`moderation_closed_at`, as Org trades reads it): neither writer puts it back
     * on sale, so the page never offers that. Said only to someone who could put it back: a member listing's seller, an org
     * listing to a member who may act for the org (never a Client); false to every other reader and on another org's listing.
     */
    takenDown: boolean;
    title: string;
    description: string | null;
    kind: string;
    listingType: string;
    categoryId: number | null;
    placeId: number | null;
    location: string | null;
    tags: string[];
    quantity: number | null;
    /** The net free figure: what can be bought on it now (null when it could not be read, or nothing is stated). */
    free: number | null;
    priceUec: number | null;
    priceType: string;
    totalUec: number | null;
    expiresAt: string | null;
    createdAt: string;
    backed: BackedKind;
    seller: TraderFace;
    /** The seller's record summary; null when the listing names no seller any more. */
    sellerRecord: TraderRecordSummary | null;
    /**
     * Whether the seller's Trading record opens for this viewer by this listing (`trader_record { listingId }`), decided by
     * that read's own rules on the server; false when nobody stands behind the listing. The link is offered only when true.
     */
    recordOpens: boolean;
    /** Only for our own org's listing backed by stock or the armoury, to a viewer who may read the line; null otherwise. */
    stock: ListingOwnStock | null;
    build: ListingBuildTerms | null;
    considerations: ListingConsideration[];
    /**
     * The viewer's own offer on this listing still waiting (a contract they proposed, `proposed`), by its id; null when none.
     * propose refuses a second one, so the page sends a question there (its conversation) rather than to a second offer.
     */
    myOffer: string | null;
    /**
     * What Edit opens with that the fields above do not carry, to who may edit the listing: on the viewer's own member listing
     * its visibility and the stock link a v15 listing may still hold (the form offers to keep or drop it); on our org's own, to
     * a member who may act for the org, its visibility alone; null to anyone else.
     */
    ownerEdit: ListingOwnerEdit | null;
}

/** The Edit fields of who may edit the listing. An org listing's carries no stock link. */
export interface ListingOwnerEdit {
    visibility: string;
    warehouseStockId?: number | null;
}

/** `my_listings` answers at most this many of the viewer's own listings, newest first. */
export const MY_LISTINGS_CAP = 50;

/** One of the viewer's own member listings, in any state. */
export interface MyListingRow {
    id: string;
    title: string;
    status: string;
    kind: string;
    listingType: string;
    priceUec: number | null;
    priceType: string;
    quantity: number | null;
    createdAt: string;
}

/** The viewer's own listings, newest first; `more` when there are others beyond MY_LISTINGS_CAP (never a claim of all). */
export interface MyListingsView {
    rows: MyListingRow[];
    more: boolean;
}

// ── The trading record ─────────────────────────────────────────────────────────

/** Ratings per page of the record. */
export const TRADER_RATINGS_PAGE = 20;

/** One rating received. Anonymised for a viewer outside the trader's org: no rater and no contract title. */
export interface TraderRating {
    id: number;
    stars: number;
    feedback: string | null;
    /** The side the RATER stood on. */
    raterSide: string;
    createdAt: string;
    contractKind: string | null;
    /** For a viewer in the trader's own org only. */
    contractTitle?: string | null;
    /** For a viewer in the trader's own org only, and only a rater who is a member there. */
    raterMemberId?: number | null;
    /** For our Client reading our own org's record: the rater is one of our members, never named. */
    raterIsMember?: true;
}

export interface TraderRecordView {
    trader: TraderFace;
    record: TraderRecordSummary;
    ratings: TraderRating[];
    /** The id to pass as `after` for the next page, or null at the end. */
    next: number | null;
}

// ── Contracts ─────────────────────────

/** A band that could not be read says so, never 0 or a confident empty. */
export type MarketplaceBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** The status partition of a contract list: an offer, live work, done, ended early. Every status is in exactly one. */
export const CONTRACT_BANDS = ['offered', 'live', 'completed', 'cancelled'] as const;
export type ContractBand = typeof CONTRACT_BANDS[number];
export const CONTRACT_BAND_STATUSES: Readonly<Record<ContractBand, readonly string[]>> = {
    offered: ['proposed'],
    live: ['accepted', 'in_progress', 'delivered'],
    completed: ['completed'],
    cancelled: ['cancelled'],
};

/** Whose contracts: the viewer's own member side, or the org's side (a seller for the org only). */
export const CONTRACT_SCOPES = ['mine', 'org'] as const;
export type ContractScope = typeof CONTRACT_SCOPES[number];

/** Rows per contract page, and per Org trades band. */
export const CONTRACTS_PAGE_MAX = 50;
/** Messages per page of a contract's conversation. */
export const THREAD_PAGE_MAX = 50;

/** A keyset position in a contract list: the proposal time and the id. */
export interface ContractCursor {
    proposedAt: string;
    id: string;
}

/** The rail (1g): the status, and how far the trade is through its stages. */
export interface ContractRail {
    status: string;
    stages: { total: number; delivered: number; received: number };
}

/** Where the viewer stands on a contract: their member side, or the org's side they act for. */
export interface ContractStanding {
    side: ContractSide;
    asOrg: boolean;
}

/** One contract in a list. The other side is a face (a foreign member the guest label, never an id). */
export interface ContractRow {
    id: string;
    reference: string;
    title: string;
    kind: string;
    status: string;
    rail: ContractRail;
    standing: ContractStanding;
    counterparty: TraderFace;
    quantity: number | null;
    totalUec: number | null;
    proposedAt: string;
    updatedAt: string;
}

export interface ContractsPage {
    scope: ContractScope;
    band: ContractBand | null;
    rows: ContractRow[];
    next: ContractCursor | null;
    meta: ListMeta;
    /** Each band's exact count over the same scope. */
    counts: MarketplaceBlock<Record<ContractBand, number>>;
}

/**
 * A stage's money, read from the ledger pair on the viewer's OWN org's books, and only when the viewer acts for that org
 * side and its books are the ones the stage writes to. Never the other side's (1f: "cannot touch theirs").
 *   none: this side writes no line for the stage; not_yet: its moment (delivery, or our own Received) has not come;
 *   line: the line on our books, in its spine status; not_written: the moment came and no line exists (Retry);
 *   finances_off: the moment came, no line, and our Finances is off; unavailable: the books could not be read.
 */
export type StageMoneyState =
    | { state: 'none' }
    | { state: 'not_yet' }
    | { state: 'line'; status: string }
    | { state: 'not_written'; words: string }
    | { state: 'finances_off'; words: string }
    | { state: 'unavailable' };

export interface ContractStageView {
    id: number;
    sortOrder: number;
    title: string;
    quantity: number | null;
    amountUec: number | null;
    /** The movement, for both sides. */
    deliveredAt: string | null;
    receivedAt: string | null;
    unwoundAt: string | null;
    /** Only for the viewer acting for an org side whose books this stage writes to; absent otherwise. */
    money?: StageMoneyState;
}

export interface ContractMilestoneView {
    id: number;
    sortOrder: number;
    title: string;
    description: MarkedText | null;
    completedAt: string | null;
}

/** One recorded act: what was done, for which side, and who did it (a foreign member the guest label). */
export interface ContractActView {
    id: number;
    act: string;
    side: string;
    asOrg: boolean;
    stageId: number | null;
    at: string;
    by: TraderFace;
}

export interface ThreadMessage {
    id: number;
    author: TraderFace;
    /** The viewer wrote it. */
    mine: boolean;
    body: MarkedText;
    at: string;
}

export interface ThreadPage {
    messages: ThreadMessage[];
    /** The id to pass as `after` for the next page, or null at the end. */
    next: number | null;
}

export interface ContractRatingView {
    id: number;
    /** The side the RATER stood on. */
    raterSide: string;
    stars: number;
    feedback: MarkedText | null;
    at: string;
}

export interface ContractConsiderationView {
    componentType: string;
    label: string;
    quantity: number;
    notes: MarkedText | null;
}

export interface ContractPageView {
    id: string;
    reference: string;
    title: string;
    kind: string;
    status: string;
    rail: ContractRail;
    standing: ContractStanding;
    seller: TraderFace;
    buyer: TraderFace;
    listingId: string | null;
    /** Frozen at propose. */
    terms: { quantity: number | null; totalUec: number | null; note: MarkedText | null; considerations: ContractConsiderationView[] };
    /** The listing's guide price now (null: none set), only on an offer still waiting, only for the side whose negotiable listing it is. */
    guide?: { uec: number | null };
    proposedAt: string;
    acceptedAt: string | null;
    deliveredAt: string | null;
    completedAt: string | null;
    cancelledAt: string | null;
    cancelReason: MarkedText | null;
    /** What a cancel would do now, in the server's words; null when it cannot be cancelled. */
    cancelOutcome: { outcome: CancelOutcome; words: string } | null;
    /**
     * Why the next stage cannot be delivered now (a build while the seller's Blueprints is off); `unavailable` when the
     * seller's switch could not be read (never drawn as off); null when nothing holds it.
     */
    deliveryBlocked: { code: 'BUILDS_OFF'; words: string } | { code: 'unavailable' } | null;
    stages: ContractStageView[];
    milestones: ContractMilestoneView[];
    acts: ContractActView[];
    thread: ThreadPage;
    ratings: ContractRatingView[];
}

// ── Org trades (sell_as_org) ───────────────────────────────────────────────────────────────────

export const ORG_TRADES_BANDS = ['listings', 'offers', 'in_flight'] as const;
export type OrgTradesBand = typeof ORG_TRADES_BANDS[number];

/** A keyset position in the org's listings: the creation time and the id. */
export interface ListingCursor {
    createdAt: string;
    id: string;
}

export interface OrgListingRow {
    id: string;
    title: string;
    kind: string;
    listingType: string;
    status: string;
    /** Hidden while a report is under review, or taken down by a decision. */
    hidden: boolean;
    takenDown: boolean;
    quantity: number | null;
    /** What it still offers: its quantity less what accepted contracts claimed (null: no quantity stated). */
    remaining: number | null;
    priceUec: number | null;
    priceType: string;
    totalUec: number | null;
    backed: BackedKind;
    expiresAt: string | null;
    createdAt: string;
    /** The member who listed it for the org (MemberChip), null once gone. */
    listedBy: number | null;
}

/** An offer the org is a side of, still waiting: on us (ours to answer) or on them (ours, made to them). */
export interface OrgOffer extends ContractRow {
    waitingOn: 'us' | 'them' | null;
    /** The listing it sits on and the quantity accepting it would claim there (an offer holds nothing until accepted). */
    blocks: { listingId: string | null; quantity: number | null };
}

export interface OrgTradesView {
    /** Present when asked for (no band asks for all three). */
    listings?: { rows: OrgListingRow[]; next: ListingCursor | null; meta: ListMeta };
    /** Oldest first. */
    offers?: { rows: OrgOffer[]; next: ContractCursor | null; meta: ListMeta };
    inFlight?: { rows: ContractRow[]; next: ContractCursor | null; meta: ListMeta };
    counts: MarketplaceBlock<{ listings: number; offers: number; inFlight: number }>;
}
