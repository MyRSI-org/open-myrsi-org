// A word or bound changed here and not in the migration (or the other way round) is the server and the database disagreeing
// about what can be saved. Below the vocabulary, the pure rules every Marketplace writer and screen shares: how a trade
// splits into stages, which money line a stage writes, what backs a listing, the contract's reference, which desk a report
// goes to, and the refusals in words. Pure (one type import, one of words), safe for the browser program.
import type { LedgerCategory, LedgerSource } from './ledger.js';
import { OWN_RECORD_WORDS } from './ownRecord.js';
import { STOCK_LINE_FULL_WORDS } from './logistics/rules.js';

/** The permission that lets a member sell for the org. Never office-grantable (lib/officeGrants.ts). */
export const SELL_AS_ORG = 'marketplace:sell_as_org';

/** A contract's two sides (marketplace_contract_acts_side_check). */
export const CONTRACT_SIDES = ['seller', 'buyer'] as const;
export type ContractSide = typeof CONTRACT_SIDES[number];

/** What an act records (marketplace_contract_acts_act_check). */
export const CONTRACT_ACTS = ['proposed', 'accepted', 'stage_delivered', 'stage_received', 'received', 'cancelled', 'rated'] as const;
export type ContractAct = typeof CONTRACT_ACTS[number];
/** The acts that name a stage (marketplace_contract_acts_stage_check). */
export const STAGE_ACTS = ['stage_delivered', 'stage_received'] as const;

/** A stage's load and money (marketplace_contract_milestones_quantity_check / _amount_check). */
export const STAGE_QUANTITY_MIN = 1;
export const STAGE_AMOUNT_MAX_UEC = 1_000_000_000_000;
/** The one stage a contract without stages is given: the backfill's title, and the writers'. */
export const ONE_STAGE_TITLE = 'The whole trade';

/** What backs a listing (marketplace_listings_one_source: at most one), as the shelf names it. */
export const LISTING_BACKED = ['stock', 'armoury', 'build'] as const;
export type ListingBacked = typeof LISTING_BACKED[number];

/** The workshop's terms, only beside a blueprint (marketplace_listings_*_check, marketplace_listings_build_terms). */
export const LEAD_TIME_DAYS_MIN = 1;
export const LEAD_TIME_DAYS_MAX = 90;
export const BUILD_CAPACITY_MIN = 1;
export const BUILD_CAPACITY_MAX = 20;
export const BUYER_SUPPLIES_NOTE_MAX = 200;
/** The most one build is made in (blueprint_requests quantity_check), so the most a build listing offers. */
export const BUILD_QUANTITY_MAX = 10000;

/** A message's body (marketplace_contract_messages_body_check). */
export const MESSAGE_BODY_MAX = 2000;

/** The report desks (marketplace_reports_queue_check); a report written without one goes to the platform's. */
export const REPORT_QUEUES = ['org', 'platform'] as const;
export type ReportQueue = typeof REPORT_QUEUES[number];
export const REPORT_DEFAULT_QUEUE: ReportQueue = 'org';
/** The decided statuses, each carrying its words (marketplace_reports_decided_words), 1 to 1,000 characters. */
export const REPORT_DECIDED_STATUSES = ['actioned', 'dismissed'] as const;
export const DECISION_WORDS_MAX = 1000;
/** The statuses a report waits in, on either desk (open, then under review). */
export const REPORT_WAITING_STATUSES = ['open', 'reviewing'] as const;
/** An offer withdrawn because a member side left, in fixed words on the contract. */
export const OFFER_WITHDRAWN_GONE_WORDS = 'They left the org.';
/** The desk's filters (report_desk { status }): waiting (the default), decided, or one status. */
export const REPORT_DESK_FILTERS = {
    waiting: ['open', 'reviewing'], decided: ['actioned', 'dismissed'],
    open: ['open'], reviewing: ['reviewing'], actioned: ['actioned'], dismissed: ['dismissed'],
} as const satisfies Record<string, readonly string[]>;
export type ReportDeskFilter = keyof typeof REPORT_DESK_FILTERS;
export const isReportDeskFilter = (v: unknown): v is ReportDeskFilter =>
    typeof v === 'string' && Object.prototype.hasOwnProperty.call(REPORT_DESK_FILTERS, v);
/** One page of the desk, of a reader's own reports, or of a reported contract's thread. */
export const REPORT_PAGE_MAX = 50;

/** A bill of materials line (blueprint_materials_quantity_check). */
export const MATERIAL_QUANTITY_MIN = 1;
export const MATERIAL_QUANTITY_MAX = 1_000_000;

export const QM_SALE_REASONS = ['sale', 'sale_reversal'] as const;

/** The shelf (marketplace_shelf_rows / _page): its scopes, its filter keys, a page and a search at most. */
export const SHELF_SCOPES = ['own', 'allied', 'platform'] as const;
export type ShelfScope = typeof SHELF_SCOPES[number];
export const SHELF_FILTER_KEYS = ['kind', 'type', 'category', 'place', 'scope', 'backed', 'by_org', 'q'] as const;
export const SHELF_PAGE_MAX = 50;
export const SHELF_QUERY_MAX = 100;

/** The orphan sweep's most per call (marketplace_drop_orphans). */
export const ORPHAN_SWEEP_MAX = 1000;
/** A reversal's reason (marketplace_reverse_stage). */
export const REVERSE_REASON_MAX = 200;

/** The kit issue functions' refusal when an issue would take what a sale holds, word for word. */
export const HELD_FOR_BUYER = 'Some of this is sold and held for a buyer.';

/** The stage functions' and 036's guards' stable refusal words (P0001), which the server maps to its own. The party
 *  guard reuses NOT_A_PARTY, NOT_THE_SELLER, NOT_THE_BUYER and STAGE_NOT_FOUND, and adds SIDE_MOVED (a contract's side or
 *  listing org changed to another org) and NOT_THE_LISTING_ORG (a contract report naming an org other than its contract's
 *  listing org); the bill's catalogue guard says CROSS_TENANT_CATALOG. */
export const STAGE_REFUSALS = [
    'ACTOR_NOT_IN_ORG', 'CONTRACT_NOT_FOUND', 'NOT_THE_SELLER', 'NOT_THE_BUYER', 'NOT_A_PARTY', 'CONTRACT_NOT_LIVE',
    'CONTRACT_NOT_CANCELLED', 'STAGE_NOT_FOUND', 'NOT_A_STAGE', 'STAGE_ALREADY_DELIVERED', 'STAGE_NOT_DELIVERED',
    'STAGE_ALREADY_RECEIVED', 'STAGE_UNWOUND', 'BUILD_NOT_DELIVERED', 'CROSS_TENANT_STOCK', 'WAREHOUSE_INSUFFICIENT_STOCK',
    'ARMOURY_INSUFFICIENT_STOCK', 'CROSS_TENANT_CATALOG', 'SIDE_MOVED', 'NOT_THE_LISTING_ORG',
] as const;
export type StageRefusal = typeof STAGE_REFUSALS[number];

// ── The pure rules ─────────────────────────────────────────────────────────────

const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The refusals, each with its status and the words the member reads. */
export const MARKETPLACE_WORDS = {
    NOT_FOR_ORG: { status: 403, words: 'Only people who sell for the org can do that.' },
    ORG_SELLING_OFF: { status: 409, words: 'The org isn\'t trading as itself. An admin turns it on in Modules.' },
    STAGES_ARE_DELIVERED: { status: 409, words: 'Stages are delivered, not ticked.' },
    MONEY_UNWOUND: { status: 409, words: 'This payment was unwound when the contract was cancelled.' },
    NEEDS_ACCOUNT: { status: 409, words: 'Choose the treasury account this listing pays into.' },
    // Admin › Modules, the org selling switch (admin:update_features).
    SELLING_NEEDS_FINANCES: { status: 409, words: 'The org trades as itself only while Finances is on.' },
    SELLING_NEEDS_ACCOUNT: { status: 409, words: 'Choose an active treasury account for the org\'s sales.' },
    LINK_NEEDS_ORG: { status: 409, words: 'Org stock is sold by the org. Choose the org as the seller.' },
    AT_CAPACITY: { status: 409, words: 'We\'re building as many as we can. Try again when a build finishes.' },
    STAGES_DONT_ADD_UP: { status: 400, words: 'The stages must add up to the quantity and the total.' },
    TOO_MANY_STAGES: { status: 400, words: 'A trade is split into at most 12 stages.' },
    BUILD_NOT_READY: { status: 409, words: 'That stage is delivered when its build is handed over.' },
    CANCEL_NEEDS_REASON: { status: 400, words: 'Say why. The other side reads it on the contract.' },
    NO_LONGER_REACHES: { status: 409, words: 'This listing no longer reaches your org, so the offer can\'t be accepted.' },
    LISTING_IN_USE: { status: 409, words: 'Contracts or reports name this listing, so it stays on record. Take it off sale instead.' },
    DECISION_NEEDS_WORDS: { status: 400, words: 'Write what you decided. The reporter reads it.' },
    WITH_THE_PLATFORM: { status: 409, words: 'This report is no longer with your org now.' },
    RECORD_GONE: { status: 404, words: 'That is no longer available.' },
    // A stage delivered and received (036's stage functions' P0001 words, mapped in lib/db/marketplace/stages.ts), the
    // retry, an offer made for the org, and the offer's first line.
    STAGE_ALREADY_DELIVERED: { status: 409, words: 'That stage is already delivered.' },
    STAGE_NOT_DELIVERED: { status: 409, words: 'That stage isn\'t delivered yet.' },
    STAGE_ALREADY_RECEIVED: { status: 409, words: 'That stage is already received.' },
    CONTRACT_NOT_LIVE: { status: 409, words: 'This contract isn\'t in progress.' },
    // An offer on our own org's listing that is not active (paused, closed, expired, a draft): it exists, so words, not the 404.
    LISTING_NOT_OPEN: { status: 409, words: 'This listing isn\'t taking offers right now.' },
    // Confirm receipt on a contract not delivered (still in progress, already confirmed by the other holder, cancelled).
    NOT_AWAITING_RECEIPT: { status: 409, words: 'This contract isn\'t waiting for anyone to confirm receipt.' },
    NOT_ENOUGH_STOCK: { status: 409, words: 'There isn\'t enough on hand to deliver that stage.' },
    // 066: units landing on a stock line whose place is archived (the database's place_archived).
    PLACE_ARCHIVED: { status: 409, words: 'The stock line\'s place is archived. Restore the place first.' },
    // 075: units landing on a line that would take it past the most one line holds (the database's stock_line_full).
    STOCK_LINE_FULL: { status: 409, words: STOCK_LINE_FULL_WORDS },
    NOTHING_LEFT_TO_DELIVER: { status: 409, words: 'Every stage is delivered.' },
    NO_LINE_TO_WRITE: { status: 409, words: 'This stage has no payment line to write.' },
    ORG_WITH_ITSELF: { status: 409, words: 'The org can\'t trade with itself.' },
    MESSAGE_TOO_LONG: { status: 400, words: 'A message is at most 2,000 characters.' },
    // The conversation's writer (post_message): a message says something, and an ended contract takes no more.
    MESSAGE_EMPTY: { status: 400, words: 'Write a message first.' },
    CONVERSATION_CLOSED: { status: 409, words: 'This contract has ended, so its conversation is closed.' },
    // A listing closed because its owner left reopens only by that owner, back as a member.
    CLOSED_AS_GONE: { status: 409, words: 'This listing closed when the member who listed it left the org. Only they can reopen it.' },
    // A reopen is pinned to the status and gone stamp it read; a write that lands on neither is refused, never half done.
    // lib/ownRecord.ts: a report on the decider's own listing (an admin's excepted).
    REPORT_OWN_LISTING: { status: 403, words: OWN_RECORD_WORDS.listingReport },
    LISTING_CHANGED: { status: 409, words: 'This listing changed just now. Open it again to see where it stands.' },
    // A listing goes back on sale only with an end date still ahead (or none): one already past would expire again.
    LISTING_ENDED: { status: 409, words: 'This listing\'s end date has passed. Choose when it ends to put it back on sale.' },
    // The report desk. A decision's words and an escalation's are 1 to 1,000 once trimmed (036's CHECK); a report
    // already decided answers in words; a listing under review starts nothing new (its live contracts continue).
    DECISION_TOO_LONG: { status: 400, words: 'A decision is at most 1,000 characters.' },
    REPORT_DECIDED: { status: 409, words: 'This report is already decided.' },
    UNDER_REVIEW: { status: 409, words: 'This listing is under review, so nothing new starts on it until a moderator decides.' },
    // A take-down hides the listing too: an offer left on it is answered as taken down, never as under review.
    TAKEN_DOWN: { status: 409, words: 'This listing was taken down, so nothing new starts on it.' },
    // The workshop. Its blueprint no longer offered, a stage that carries no part of the order, and the seller's
    // Blueprints switched off while a build's stage waits (either side may cancel).
    BUILD_NOT_OFFERED: { status: 409, words: 'That blueprint isn\'t offered for crafting now, so the build can\'t be taken on.' },
    BUILD_STAGE_NEEDS_LOAD: { status: 400, words: 'Each stage of a build carries part of the order.' },
    BUILDS_OFF: { status: 409, words: 'Builds are switched off at the seller, so this stage can\'t be delivered. Either side may cancel.' },
    // An offer on a negotiable listing with no guide price names a figure (0 is one); a question may come without one.
    NAME_YOUR_FIGURE: { status: 400, words: 'This listing has no guide price. Name your figure in aUEC to make an offer.' },
    // An offer on one's own listing, an accept of an offer already answered, a cancel of a contract past cancelling: words
    // and a 4xx, never a bare Error read as a server fault.
    OWN_LISTING: { status: 409, words: 'You can\'t make an offer on your own listing.' },
    NOT_AWAITING_ANSWER: { status: 409, words: 'This offer isn\'t waiting for an answer now.' },
    NOT_CANCELLABLE: { status: 409, words: 'This contract can\'t be cancelled now.' },
    // 056: one waiting report per member per listing, held by the database; a second is answered here.
    ALREADY_REPORTED: { status: 409, words: 'You\'ve already reported this listing. A moderator will decide it, and you\'ll see what they decide on your reports.' },
} as const satisfies Record<string, { status: 400 | 403 | 404 | 409; words: string }>;
export type MarketplaceWordCode = keyof typeof MARKETPLACE_WORDS;

// Stages (none given is one stage for the whole trade).

/** The most stages one trade is split into (propose_contract's stages[]). */
export const STAGES_MAX = 12;
/** A stage's title, the milestone title's cap. */
export const STAGE_TITLE_MAX = 150;

/** The trade a plan splits: its quantity (null for none) and its aUEC total (null for none: barter only). */
export interface StageTrade { quantity: number | null; totalUec: number | null }
export interface StageInput { title?: string | null; quantity?: number | null; amountUec?: number | null }
export interface PlannedStage { title: string; sortOrder: number; quantity: number | null; amountUec: number | null }
export type StagePlan =
    | { ok: true; stages: PlannedStage[] }
    | { ok: false; code: 'STAGES_DONT_ADD_UP' | 'TOO_MANY_STAGES' };

const quantityOk = (v: unknown): boolean => v == null || (isWhole(v) && v >= STAGE_QUANTITY_MIN);
const amountOk = (v: unknown): boolean => v == null || (isWhole(v) && v >= 0 && v <= STAGE_AMOUNT_MAX_UEC);

/**
 * The frozen stages of a trade (they freeze at propose). None given: one stage, the whole quantity and total. Given: at
 * most STAGES_MAX, and they add up: the stages' quantities to the trade's quantity and their amounts to its total, a figure
 * the trade does not have split nowhere (null on every stage). Every stage carries a quantity of at least one or an amount
 * of at least one aUEC, so none is a plain milestone; a trade with neither a quantity nor a price is carried as 0 aUEC, so
 * each of its stages is still delivered rather than ticked.
 */
export function stagePlan(trade: StageTrade, stages?: readonly StageInput[] | null): StagePlan {
    const refuse = { ok: false, code: 'STAGES_DONT_ADD_UP' } as const;
    const { quantity, totalUec } = trade;
    if (!quantityOk(quantity) || !amountOk(totalUec)) return refuse;
    const bare = quantity == null && totalUec == null;
    if (!stages || stages.length === 0) {
        return { ok: true, stages: [{ title: ONE_STAGE_TITLE, sortOrder: 0, quantity, amountUec: bare ? 0 : totalUec }] };
    }
    if (stages.length > STAGES_MAX) return { ok: false, code: 'TOO_MANY_STAGES' };
    let qtySum = 0;
    let amountSum = 0;
    const planned: PlannedStage[] = [];
    for (const [i, s] of stages.entries()) {
        const q = s.quantity ?? null;
        const a = s.amountUec ?? null;
        if (!quantityOk(q) || !amountOk(a)) return refuse;
        if ((quantity == null && q != null) || (totalUec == null && a != null)) return refuse;
        if (!bare && (q ?? 0) < 1 && (a ?? 0) < 1) return refuse;
        qtySum += q ?? 0;
        amountSum += a ?? 0;
        const title = String(s.title ?? '').trim().slice(0, STAGE_TITLE_MAX) || `Stage ${i + 1}`;
        planned.push({ title, sortOrder: i, quantity: q, amountUec: bare ? 0 : a });
    }
    if (quantity != null && qtySum !== quantity) return refuse;
    if (totalUec != null && amountSum !== totalUec) return refuse;
    return { ok: true, stages: planned };
}

// The money: which line a stage writes, on whose ledger, at which moment. One function, so the money table has one
// reading.

/** The ledger source every Marketplace line carries. */
export const MONEY_SOURCE: LedgerSource = 'marketplace';
/** An org purchase is Kit & supply, goods and services alike. */
export const PURCHASE_CATEGORY: LedgerCategory = 'kit_supply';
/** What a stage says when its org's Finances was off at the moment it would have written. */
export const FINANCES_OFF_WORDS = 'No treasury line: Finances was off.';
/** What a stage says when its line failed after the stock moved: shown, with Retry for the org side. */
export const LINE_NOT_WRITTEN_WORDS = 'Payment line not written';

export type SideKind = 'member' | 'org';
export interface MoneyTrade {
    seller: SideKind;
    buyer: SideKind;
    /** Both sides in one org: a member trading with their own org. */
    oneOrg: boolean;
    /** Goods (an item) rather than a service. */
    goods: boolean;
}
/** The two moments a line is written: the seller side's delivery of a stage, the buying org's own Received. */
export type MoneyMoment = 'delivered' | 'received';
export interface MoneyLine {
    /** Whose org's ledger the line is on: a line is only ever written on the acting org's own books. */
    ledger: 'seller' | 'buyer';
    /** Money expected in (a receivable, never confirmed) or a withdrawal the desk approves. */
    entry: 'receivable' | 'pending_withdrawal';
    category: LedgerCategory;
    /** The other side: a member of the ledger's org named by id, or the guest label as text. */
    counterparty: 'member' | 'label';
}
export type MoneyAnswer =
    | { line: MoneyLine }
    | { line: null; why: 'member_to_member' | 'not_at_this_moment' | 'nothing_to_pay' }
    | { line: null; why: 'finances_off'; words: typeof FINANCES_OFF_WORDS };

/**
 * The line one stage writes at one moment, or why none. Member to member: never. The org sells: a receivable on its
 * account at each stage's delivery, cargo sale for goods and contract for a service. The org buys from its own member: a
 * pending withdrawal at delivery. The org buys across orgs: a pending withdrawal at its own Received, stage by stage. An
 * org never trades with itself.
 */
export function moneyLineFor(
    trade: MoneyTrade, at: MoneyMoment, stage: { amountUec: number | null; financesOn: { seller: boolean; buyer: boolean } },
): MoneyAnswer {
    if (trade.seller === 'org' && trade.buyer === 'org' && trade.oneOrg) throw new Error('moneyLineFor: an org cannot trade with itself');
    if (trade.seller === 'member' && trade.buyer === 'member') return { line: null, why: 'member_to_member' };
    let line: MoneyLine | null = null;
    if (at === 'delivered' && trade.seller === 'org') {
        line = { ledger: 'seller', entry: 'receivable', category: trade.goods ? 'cargo_sale' : 'contract',
            counterparty: trade.oneOrg ? 'member' : 'label' };
    } else if (at === 'delivered' && trade.buyer === 'org' && trade.oneOrg) {
        line = { ledger: 'buyer', entry: 'pending_withdrawal', category: PURCHASE_CATEGORY, counterparty: 'member' };
    } else if (at === 'received' && trade.buyer === 'org' && !trade.oneOrg) {
        line = { ledger: 'buyer', entry: 'pending_withdrawal', category: PURCHASE_CATEGORY, counterparty: 'label' };
    }
    if (!line) return { line: null, why: 'not_at_this_moment' };
    if (!isWhole(stage.amountUec) || stage.amountUec <= 0) return { line: null, why: 'nothing_to_pay' };
    if (!stage.financesOn[line.ledger]) return { line: null, why: 'finances_off', words: FINANCES_OFF_WORDS };
    return { line };
}

/** A stage line's source id on the spine: one pair per stage, and one for each unwinding leg. */
export function stageMoneySourceId(contractId: string, stageId: number, leg?: 'refund' | 'refund_due'): string {
    if (!UUID_RE.test(contractId) || !isWhole(stageId) || stageId < 1) throw new Error('stageMoneySourceId: a contract uuid and a stage id');
    return `contract:${contractId.toLowerCase()}:stage:${stageId}${leg ? `:${leg}` : ''}`;
}

/**
 * The contract's reference: the memo the desk matches a transfer by, made from the contract id, never typed. MKT, a
 * dash and the id's first eight hex digits; never the minted deposit shape (lib/depositReference.ts).
 */
export function contractRef(contractId: string): string {
    if (!UUID_RE.test(contractId)) throw new Error('contractRef: a contract uuid');
    return `MKT-${contractId.slice(0, 8).toUpperCase()}`;
}

// Cancelling. While a trade is in progress every delivered stage stands, its stock movement and its money line with it,
// and the rest is released. Once every stage is delivered (before the buyer confirms) each stage is taken back: its
// stock movement reversed and each money line answered by the spine's own mechanism, in fixed words. The member's
// reason stays on the contract; it is never a ledger note or a movement note.

/** What a cancel does, by the status it cancels from. */
export const CANCEL_OUTCOMES = ['release', 'delivered_stand', 'unwind'] as const;
export type CancelOutcome = typeof CANCEL_OUTCOMES[number];
/** The contract says which before the click. */
export const CANCEL_OUTCOME_WORDS: Record<CancelOutcome, string> = {
    release: 'Nothing is delivered yet. Cancelling releases the whole trade.',
    delivered_stand: 'Delivered stages stand, with their stock and payment. Cancelling releases the rest.',
    unwind: 'Every stage is delivered. Cancelling takes each one back: its stock is returned and its payment answered.',
};

/** The outcome a cancel from this status would have, or null when the contract cannot be cancelled. */
export function cancelOutcomeOf(status: string | null | undefined): { outcome: CancelOutcome; words: string } | null {
    const outcome: CancelOutcome | null = status === 'proposed' || status === 'accepted'
        ? 'release'
        : status === 'in_progress' ? 'delivered_stand' : status === 'delivered' ? 'unwind' : null;
    return outcome ? { outcome, words: CANCEL_OUTCOME_WORDS[outcome] } : null;
}

/** Money already collected and now owed back is a payout the desk approves (the court's pattern). */
export const REFUND_CATEGORY: LedgerCategory = 'payout';
/** Money owed back to the org on a purchase it already paid is Contract. */
export const REFUND_DUE_CATEGORY: LedgerCategory = 'contract';
/** The fixed words each unwinding leg carries, built from the contract's reference only. */
export const cancelledLineReason = (contractId: string): string => `Contract cancelled · ${contractRef(contractId)}`;
export const refundNotes = (contractId: string): string => `Marketplace refund · ${contractRef(contractId)}`;
export const refundDueNotes = (contractId: string): string => `Refund due · ${contractRef(contractId)}`;

/** A stage's unwinding, as the cancel and its retry answer it. A waiting stage is retried by the clock. */
export const UNWIND_STATES = ['unwound', 'waiting_desk', 'waiting_other_org', 'stock_short', 'finances_off', 'not_finished'] as const;
export type UnwindState = typeof UNWIND_STATES[number];
export const UNWIND_WORDS: Record<Exclude<UnwindState, 'unwound'>, string> = {
    waiting_desk: 'Waiting on the treasury desk',
    waiting_other_org: 'Waiting on the other org to take back its side',
    stock_short: 'Waiting for stock: not enough on hand to take this stage back.',
    finances_off: 'Waiting on the treasury: Finances is off.',
    not_finished: 'Unwinding not finished',
};

// What backs a listing (the shelf's backed kind): org stock, an armoury line or a build; else a service, or goods on the
// seller's word.

export const BACKED_KINDS = [...LISTING_BACKED, 'service', 'word'] as const;
export type BackedKind = typeof BACKED_KINDS[number];
export interface ListingSources { warehouseStockId?: number | null; qmInventoryId?: number | null; blueprintId?: number | null }

/** The one source a listing or contract names, or null (marketplace_listings_one_source: at most one). */
export function listingSource(row: ListingSources): ListingBacked | null {
    const named = ([['stock', row.warehouseStockId], ['armoury', row.qmInventoryId], ['build', row.blueprintId]] as const)
        .filter(([, id]) => id != null);
    if (named.length > 1) throw new Error('listingSource: a listing names at most one source');
    return named.length === 1 ? named[0][0] : null;
}

export function backedKind(listing: ListingSources & { kind: string }): BackedKind {
    return listingSource(listing) ?? (listing.kind === 'service' ? 'service' : 'word');
}

// Reports: the desk a report goes to, and what a desk decides.

/** What a desk decides about a reported listing (decide_report). */
export const REPORT_DECISIONS = ['leave_up', 'take_down', 'fix'] as const;
export type ReportDecision = typeof REPORT_DECISIONS[number];
export const isReportDecision = (v: unknown): v is ReportDecision =>
    typeof v === 'string' && (REPORT_DECISIONS as readonly string[]).includes(v);

/**
 * The org's desk when the reporter is in the listing's org (a contract report: when both sides are in it too), else the
 * platform's. Read as the reporter's scope, never the listing's visibility; an org that cannot be placed sends it to the
 * platform.
 */
export function reportQueueFor(_r: { reporterOrgId: string | null; listingOrgId: string | null; contractOrgIds?: readonly (string | null)[] }): ReportQueue {
    return 'org';
}
