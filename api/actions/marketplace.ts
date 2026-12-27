
import * as db from '../../lib/db.js';
import { assertListingReopenNotSuspended, assertNotSuspended } from '../../lib/db/sanctions.js';
// Imported directly, never through the lib/db.ts barrel.
import { createOrgListing, updateOrgListing, type OrgListingInput } from '../../lib/db/marketplace/orgListings.js';
import { expiredListingRelistsOn } from '../../lib/db/marketplace/sides.js';
import {
    decideReport, myReports, putUnderReview, reportContract, reportContractView, reportDesk, reportListing,
} from '../../lib/db/marketplace/moderation.js';
import { isReportDecision, isReportDeskFilter, LISTING_BACKED, SHELF_QUERY_MAX } from '../../lib/marketplace.js';
import { readShelf } from '../../lib/db/marketplace/reads/shelf.js';
import { readListing } from '../../lib/db/marketplace/reads/listing.js';
import { readTraderRecord, type TraderQuery } from '../../lib/db/marketplace/reads/traderRecord.js';
import { readMyListings } from '../../lib/db/marketplace/reads/myListings.js';
import {
    CONTRACT_BANDS, CONTRACT_SCOPES, ORG_TRADES_BANDS, SHELF_SELLER_FILTERS, SHELF_SORTS,
    type ContractCursor, type ListingCursor, type ShelfQuery,
} from '../../lib/marketplaceReads.js';
import { readContracts, type ContractsQuery } from '../../lib/db/marketplace/reads/contracts.js';
import { readContractPage } from '../../lib/db/marketplace/reads/contractPage.js';
import { readThread } from '../../lib/db/marketplace/reads/thread.js';
import { postMessage } from '../../lib/db/marketplace/thread.js';
import { readOrgTrades, type OrgTradesQuery } from '../../lib/db/marketplace/reads/orgTrades.js';
import { BadRequest } from './badRequest.js';
import { mayActOnOwnRecord } from '../../lib/ownRecord.js';
import type {
    MarketplaceConsiderationInput,
    ListingKind,
    ListingType,
    ListingVisibility,
    PriceType,
} from '../../types.js';

// ----------------------------------------------------------------------------
// Payload shapes. Every handler receives the request body with actor-id fields
// (userId, organizationId) injected server-side by services.ts. These mirror
// the field reads below — narrowing the dispatcher's `payload: any` here is
// assignment-safe because the registry erases handler param types.
// ----------------------------------------------------------------------------

interface OrgScopedPayload {
    organizationId: string;
}

interface ActorScopedPayload extends OrgScopedPayload {
    userId: number;
}

interface CreateListingPayload extends ActorScopedPayload {
    // Dispatcher-injected populated user.
    user?: { permissions?: string[] };
    kind: ListingKind;
    listingType: ListingType;
    categoryId: number | null;
    title: string;
    description?: string;
    quantity?: number | null;
    priceUec?: number | null;
    priceType?: PriceType;
    location?: string | null;
    tags?: string[];
    visibility: ListingVisibility;
    expiresAt?: string | null;
    warehouseStockId?: number | null;
    considerations?: MarketplaceConsiderationInput[];
}

interface UpdateListingPayload extends ActorScopedPayload {
    listingId: string;
    // Dispatcher-injected populated user — drives moderator bypass of seller scoping.
    user?: { roleId?: number | null; permissions?: string[] };
    adminId?: number;
    interviewerId?: number;
    // Allow-listed writable fields (db.updateMarketplaceListing re-filters).
    kind?: ListingKind;
    listingType?: ListingType;
    categoryId?: number | null;
    title?: string;
    description?: string;
    quantity?: number | null;
    priceUec?: number | null;
    priceType?: PriceType;
    location?: string | null;
    tags?: string[];
    visibility?: ListingVisibility;
    expiresAt?: string | null;
    warehouseStockId?: number | null;
    status?: string;
    considerations?: MarketplaceConsiderationInput[];
}

/**
 * An org listing's payload. The owner columns are the session's (orgListings.ts); these are the only keys a client may
 * say anything about, each picked by name below and checked by the writer.
 */
interface OrgListingPayload extends ActorScopedPayload {
    user?: { permissions?: string[] };
    kind?: unknown;
    listingType?: unknown;
    categoryId?: unknown;
    title?: unknown;
    description?: unknown;
    quantity?: unknown;
    priceUec?: unknown;
    priceType?: unknown;
    placeId?: unknown;
    tags?: unknown;
    visibility?: unknown;
    expiresAt?: unknown;
    warehouseStockId?: unknown;
    qmInventoryId?: unknown;
    blueprintId?: unknown;
    leadTimeDays?: unknown;
    buildCapacity?: unknown;
    buyerSuppliesNote?: unknown;
    accountId?: unknown;
    considerations?: unknown;
}

interface UpdateOrgListingPayload extends OrgListingPayload {
    listingId: string;
    status?: unknown;
}

/** The client's say on an org listing, by name. */
const orgListingInput = (p: OrgListingPayload): OrgListingInput => ({
    kind: p.kind, listingType: p.listingType, categoryId: p.categoryId, title: p.title, description: p.description,
    quantity: p.quantity, priceUec: p.priceUec, priceType: p.priceType, placeId: p.placeId, tags: p.tags,
    visibility: p.visibility, expiresAt: p.expiresAt, warehouseStockId: p.warehouseStockId, qmInventoryId: p.qmInventoryId,
    blueprintId: p.blueprintId, accountId: p.accountId, considerations: p.considerations,
    // A build's terms, beside its blueprint.
    leadTimeDays: p.leadTimeDays, buildCapacity: p.buildCapacity, buyerSuppliesNote: p.buyerSuppliesNote,
});

interface DeleteListingPayload extends ActorScopedPayload {
    listingId: string;
    user?: { roleId?: number | null; permissions?: string[] };
}

// Within a tenant only marketplace:admin may edit/delete another member's listing
// (platform moderation is a separate, platform-admin path); everyone else is
// scoped to their own listings (`marketplace:list` is held by every member).
//
// The Admin role does hold it. Dispatcher and Member deliberately never had it
// (DISPATCHER_/MEMBER_DEFAULT_PERMS stop at view/list/contract), so this narrows
// nothing they legitimately held.
//
// Never a Client's, whatever a custom grant says: the system Client ROLE ID is refused (isClientCaller), so a Client
// holding marketplace:admin edits and deletes only its own listings, like any seller.
async function canModerateListings(organizationId: string, user?: { roleId?: number | null; permissions?: string[] }): Promise<boolean> {
    if (!user?.permissions?.includes('marketplace:admin')) return false;
    return !(await db.isClientCaller(organizationId, user));
}

// A member listing never gains a stock link (lib/db/marketplace.ts LINK_NEEDS_ORG); org stock is listed by the org
// (lib/db/marketplace/orgListings.ts), where the warehouse:manage link gate now lives.

// Both carry the dispatcher-forced actor id + injected user: the profile gate needs
// to know WHO is asking, not just which org they are in. `targetUserId` is
// target-identity and stays client-supplied (and therefore untrusted).
interface ProposeContractPayload extends ActorScopedPayload {
    listingId: string;
    quantity?: number | null;
    termsNote?: string | null;
    milestones?: { title: string; description?: string | null }[];
    considerations?: MarketplaceConsiderationInput[];
    offeredPriceUec?: number | null;
    // The stages, an offer for the proposer's org through one of its accounts, and the thread's first line.
    stages?: unknown;
    asOrg?: unknown;
    accountId?: unknown;
    message?: unknown;
    // Ask a question: a message sent as an offer, which may come without a figure on a negotiable listing with no guide.
    question?: unknown;
}

interface MilestonePayload extends ActorScopedPayload {
    milestoneId: number;
    contractId: string;
}

interface ContractActionPayload extends ActorScopedPayload {
    contractId: string;
}

/** One stage of a contract (deliver_stage, receive_stage, retry_stage_money). */
interface StagePayload extends ActorScopedPayload {
    contractId: string;
    stageId: unknown;
}

interface CancelContractPayload extends ActorScopedPayload {
    contractId: string;
    reason?: string;
}

interface RateContractPayload extends ActorScopedPayload {
    contractId: string;
    stars: number;
    feedback: string | null;
}

interface ReportListingPayload extends ActorScopedPayload {
    listingId: string;
    reasonCategory: string;
    details?: string | null;
}

/** A party reports a contract. */
interface ReportContractPayload extends ActorScopedPayload {
    contractId: unknown;
    reasonCategory: unknown;
    details?: unknown;
}

/** One report on the org's desk, and what the desk says about it. */
interface DeskReportPayload extends ActorScopedPayload {
    user?: { permissions?: string[] };
    reportId: unknown;
    decision?: unknown;
    words?: unknown;
    categoryId?: unknown;
    after?: unknown;
}

interface DeskPagePayload extends ActorScopedPayload {
    status?: unknown;
    after?: unknown;
}

/** A report id, a page cursor: a positive whole number (a cursor may be absent), else the request is malformed. */
const wholeId = (v: unknown, field: string): number => {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v;
    throw new BadRequest(`${field} must be a positive whole number.`);
};
const cursor = (v: unknown): number | undefined => (v === undefined || v === null ? undefined : wholeId(v, 'after'));

/** The reads' payloads, checked here so 036's SQL never meets a filter it would refuse. */
interface ShelfPayload extends OrgScopedPayload {
    q?: unknown;
    kind?: unknown;
    type?: unknown;
    categoryId?: unknown;
    placeId?: unknown;
    seller?: unknown;
    backed?: unknown;
    barter?: unknown;
    sort?: unknown;
    after?: unknown;
    limit?: unknown;
}

interface ListingReadPayload extends ActorScopedPayload {
    user?: { permissions?: string[] };
    listingId?: unknown;
}

interface TraderRecordPayload extends ActorScopedPayload {
    user?: { permissions?: string[] };
    memberId?: unknown;
    orgId?: unknown;
    listingId?: unknown;
    contractId?: unknown;
    after?: unknown;
    limit?: unknown;
}

const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T | undefined {
    if (!present(v)) return undefined;
    if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
    throw new BadRequest(`${field} must be one of ${allowed.join(', ')}.`);
}
const optionalId = (v: unknown, field: string): number | undefined => (present(v) ? wholeId(v, field) : undefined);
const optionalLimit = (v: unknown): number | undefined => {
    if (!present(v)) return undefined;
    if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v;
    throw new BadRequest('limit must be a positive whole number.');
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shelfQueryOf(p: ShelfPayload): ShelfQuery {
    const query: ShelfQuery = {};
    if (present(p.q)) {
        if (typeof p.q !== 'string' || p.q.trim().length > SHELF_QUERY_MAX) throw new BadRequest(`Search for at most ${SHELF_QUERY_MAX} characters.`);
        query.q = p.q;
    }
    query.kind = oneOf(p.kind, ['item', 'service'] as const, 'kind');
    query.type = oneOf(p.type, ['sell', 'buy', 'offer', 'request'] as const, 'type');
    query.categoryId = optionalId(p.categoryId, 'categoryId');
    query.placeId = optionalId(p.placeId, 'placeId');
    query.seller = oneOf(p.seller, SHELF_SELLER_FILTERS, 'seller');
    query.backed = oneOf(p.backed, LISTING_BACKED, 'backed');
    if (present(p.barter)) {
        if (typeof p.barter !== 'boolean') throw new BadRequest('barter is true or false.');
        query.barter = p.barter;
    }
    query.sort = oneOf(p.sort, SHELF_SORTS, 'sort');
    if (present(p.after)) {
        const a = p.after as { createdAt?: unknown; expiresAt?: unknown; id?: unknown };
        if (typeof a !== 'object' || typeof a.id !== 'string' || !UUID_RE.test(a.id)) throw new BadRequest('after names a time and an id from the last page.');
        if (query.sort === 'ending') {
            // The undated rows' keyset names no time (null), so the key must be there and be a time or null.
            if (a.expiresAt === undefined || (a.expiresAt !== null && (typeof a.expiresAt !== 'string' || Number.isNaN(Date.parse(a.expiresAt))))) {
                throw new BadRequest('after names an expiresAt and an id from the last page.');
            }
            query.after = { expiresAt: a.expiresAt, id: a.id };
        } else {
            if (typeof a.createdAt !== 'string' || Number.isNaN(Date.parse(a.createdAt))) throw new BadRequest('after names a createdAt and an id from the last page.');
            query.after = { createdAt: a.createdAt, id: a.id };
        }
    }
    query.limit = optionalLimit(p.limit);
    return query;
}

interface ContractsPayload extends ActorScopedPayload {
    scope?: unknown;
    band?: unknown;
    after?: unknown;
    limit?: unknown;
    counts?: unknown;
}

interface ThreadPayload extends ActorScopedPayload {
    contractId?: unknown;
    after?: unknown;
    limit?: unknown;
}

interface PostMessagePayload extends ActorScopedPayload {
    contractId?: unknown;
    body?: unknown;
}

interface OrgTradesPayload extends ActorScopedPayload {
    band?: unknown;
    after?: unknown;
    limit?: unknown;
}

/** A keyset position `{ <stamp>, id }`: an instant and a uuid from the last page, else the request is malformed. */
function keysetOf(v: unknown, stamp: 'proposedAt' | 'createdAt'): { at: string; id: string } {
    const a = v as Record<string, unknown> | null;
    if (!a || typeof a !== 'object' || typeof a[stamp] !== 'string' || Number.isNaN(Date.parse(a[stamp] as string))
        || typeof a.id !== 'string' || !UUID_RE.test(a.id)) {
        throw new BadRequest(`after names a ${stamp} and an id from the last page.`);
    }
    return { at: a[stamp] as string, id: a.id };
}
const contractCursorOf = (v: unknown): ContractCursor => { const k = keysetOf(v, 'proposedAt'); return { proposedAt: k.at, id: k.id }; };
const listingCursorOf = (v: unknown): ListingCursor => { const k = keysetOf(v, 'createdAt'); return { createdAt: k.at, id: k.id }; };

function contractsQueryOf(p: ContractsPayload): ContractsQuery {
    const query: ContractsQuery = { scope: oneOf(p.scope, CONTRACT_SCOPES, 'scope') ?? 'mine' };
    query.band = oneOf(p.band, CONTRACT_BANDS, 'band');
    if (present(p.after)) query.after = contractCursorOf(p.after);
    query.limit = optionalLimit(p.limit);
    // `counts: false` alone skips the band counts (the live-work ask); anything else counts them as before.
    if (p.counts === false) query.counts = false;
    return query;
}

function orgTradesQueryOf(p: OrgTradesPayload): OrgTradesQuery {
    const query: OrgTradesQuery = { band: oneOf(p.band, ORG_TRADES_BANDS, 'band') };
    if (present(p.after)) {
        if (!query.band) throw new BadRequest('after pages one band: name it.');
        query.after = query.band === 'listings' ? listingCursorOf(p.after) : contractCursorOf(p.after);
    }
    query.limit = optionalLimit(p.limit);
    return query;
}

function traderQueryOf(p: TraderRecordPayload): TraderQuery {
    const asked = [p.memberId, p.orgId, p.listingId, p.contractId].filter(present).length;
    if (asked !== 1) throw new BadRequest('Name one member, one org, one listing or one contract.');
    const query: TraderQuery = { after: optionalId(p.after, 'after'), limit: optionalLimit(p.limit) };
    if (present(p.memberId)) query.memberId = wholeId(p.memberId, 'memberId');
    if (present(p.orgId)) query.orgId = String(p.orgId);
    if (present(p.listingId)) query.listingId = String(p.listingId);
    if (present(p.contractId)) query.contractId = String(p.contractId);
    return query;
}

// Every Marketplace notice (v15's six pushes included) is written by lib/db/marketplace/notices.ts from the writers
// themselves, through notify(), in each recipient's own org: nothing here tells anyone.

/**
 * Marketplace RPC action handlers. All mutations are tenant-scoped via the
 * organizationId injected by services.ts. Feature-flag gate is enforced in
 * services.ts before these handlers are dispatched.
 */
export const marketplaceActions = {
    // --- CATEGORIES (read-only for tenants; platform admin edits via portal) ---
    'marketplace:get_categories': async () => db.getMarketplaceCategories(),

    // --- LISTINGS --- --- THE READS (lib/db/marketplace/reads/; a foreign trader the guest label) --- The shelf: our own,
    // allied under a trade term in force, the platform with our switch, each foreign row only while its org trades. A
    // listing: ours in full to a member who may read the line behind it (never a Client, by role id), anyone else the net
    // free figure, unseen the ONE 404. The trading record: one member's or one org's, never merged, behind the relatedness
    // gate (`userId` and `user` are dispatcher-injected).
    'marketplace:shelf': async (p: ShelfPayload) => readShelf(p.organizationId, shelfQueryOf(p)),

    'marketplace:listing': async ({ listingId, organizationId, userId, user }: ListingReadPayload) =>
        readListing(organizationId, listingId, { userId, permissions: user?.permissions }),

    'marketplace:trader_record': async (p: TraderRecordPayload) => {
        return readTraderRecord(p.organizationId, { userId: p.userId, permissions: p.user?.permissions }, traderQueryOf(p));
    },

    // The viewer's own member listings, any state, newest first (lib/db/marketplace/reads/myListings.ts); the
    // dispatcher's member only, never a payload's.
    'marketplace:my_listings': async ({ organizationId, userId }: ActorScopedPayload) => readMyListings(organizationId, userId),

    'marketplace:create_listing': async ({
        organizationId, userId, user, kind, listingType, categoryId, title, description,
        quantity, priceUec, priceType, location, tags, visibility, expiresAt, warehouseStockId, considerations,
    }: CreateListingPayload) => {
        // A live listing suspension refuses a new listing, with its end date only.
        await assertNotSuspended(organizationId, userId, 'marketplace_listing');
        return db.createMarketplaceListing(
            { kind, listingType, categoryId, title, description, quantity, priceUec, priceType, location, tags, visibility, expiresAt, warehouseStockId, considerations },
            userId,
            organizationId,
        );
    },

    'marketplace:update_listing': async ({ listingId, organizationId, userId, user, adminId, interviewerId, ...patch }: UpdateListingPayload) => {
        // Reopening a listing (status back to active) is a new listing: its seller's live listing suspension refuses it,
        // with its end date only. Every other edit is not gated. An org listing is the ONE 404 in the writer to every
        // caller, a moderator included: it is edited through update_org_listing only. The gate judges a member listing's
        // seller only for the seller or a moderator: a peer's reopen hears the writer's ONE 404, never the seller's
        // suspension.
        const canModerate = await canModerateListings(organizationId, user);
        // A new end date on an expired listing is Put back on sale's own write, so it runs the same gate and checks.
        const status = (patch as { status?: unknown }).status;
        if (status === undefined && await expiredListingRelistsOn(organizationId, listingId, (patch as { expiresAt?: unknown }).expiresAt, false)) {
            (patch as { status?: string }).status = 'active';
        }
        if ((patch as { status?: unknown }).status === 'active') await assertListingReopenNotSuspended(organizationId, listingId, userId, canModerate);
        return db.updateMarketplaceListing(listingId, patch, organizationId, userId, canModerate, { ownRecord: mayActOnOwnRecord(user?.permissions) });
    },

    'marketplace:delete_listing': async ({ listingId, organizationId, userId, user }: DeleteListingPayload) =>
        db.deleteMarketplaceListing(listingId, organizationId, userId, await canModerateListings(organizationId, user)),

    // --- THE ORG'S LISTINGS (marketplace:sell_as_org, never a Client's; a live listing suspension refuses a new org listing
    // and a reopening for the ACTING member (an org listing has no seller). Read off the session alone, never the
    // listing, so the gate says nothing about anyone else.
    'marketplace:create_org_listing': async (p: OrgListingPayload) => {
        await assertNotSuspended(p.organizationId, p.userId, 'marketplace_listing');
        return createOrgListing(orgListingInput(p), { organizationId: p.organizationId, userId: p.userId, permissions: p.user?.permissions });
    },

    'marketplace:update_org_listing': async (p: UpdateOrgListingPayload) => {
        // A new end date on an expired listing is Put back on sale's own write (the same gate, then the writer's checks).
        const status = p.status === undefined && await expiredListingRelistsOn(p.organizationId, p.listingId, (p as { expiresAt?: unknown }).expiresAt, true) ? 'active' : p.status;
        if (status === 'active') await assertNotSuspended(p.organizationId, p.userId, 'marketplace_listing');
        return updateOrgListing(p.listingId, { ...orgListingInput(p), status }, { organizationId: p.organizationId, userId: p.userId, permissions: p.user?.permissions });
    },

    // --- CONTRACTS ---
    'marketplace:propose_contract': async ({ listingId, quantity, termsNote, milestones, considerations, offeredPriceUec, stages, asOrg, accountId, message, question, userId, organizationId }: ProposeContractPayload) =>
        db.proposeMarketplaceContract({ listingId, quantity, termsNote, milestones, considerations, offeredPriceUec, stages, asOrg, accountId, message, question }, userId, organizationId),

    'marketplace:toggle_milestone': async ({ milestoneId, contractId, userId, organizationId }: MilestonePayload) =>
        db.toggleContractMilestone(milestoneId, contractId, userId, organizationId),

    'marketplace:delete_milestone': async ({ milestoneId, contractId, userId, organizationId }: MilestonePayload) =>
        db.deleteContractMilestone(milestoneId, contractId, userId, organizationId),

    'marketplace:accept_contract': async ({ contractId, userId, organizationId }: ContractActionPayload) =>
        db.acceptMarketplaceContract(contractId, userId, organizationId),

    // --- STAGES AND THEIR MONEY --- The seller side delivers a stage; the buying org across orgs marks one Received; the
    // org side retries a line that was not written. Who may is decided in lib/db/marketplace.ts by side; the money is
    // lib/db/marketplace/money.ts.
    'marketplace:deliver_stage': async ({ contractId, stageId, userId, organizationId }: StagePayload) =>
        db.deliverContractStage(contractId, stageId, userId, organizationId),

    'marketplace:receive_stage': async ({ contractId, stageId, userId, organizationId }: StagePayload) =>
        db.receiveContractStage(contractId, stageId, userId, organizationId),

    'marketplace:retry_stage_money': async ({ contractId, stageId, userId, organizationId }: StagePayload) =>
        db.retryStageMoney(contractId, stageId, userId, organizationId),

    'marketplace:confirm_received': async ({ contractId, userId, organizationId }: ContractActionPayload) =>
        db.confirmContractReceived(contractId, userId, organizationId),

    // The free-text reason stays on the contract (both parties read it there); no notice carries it.
    'marketplace:cancel_contract': async ({ contractId, reason, userId, organizationId }: CancelContractPayload) =>
        db.cancelMarketplaceContract(contractId, userId, organizationId, reason),

    'marketplace:rate_contract': async ({ contractId, stars, feedback, userId, organizationId }: RateContractPayload) =>
        db.rateMarketplaceContract(contractId, stars, feedback, userId, organizationId),

    // --- THE PARTY READS (lib/db/marketplace/reads/) --- Contracts: mine by my member side, or the org's (a seller for the org only,
    // NOT_FOR_ORG); the status bands with exact counts; keyset. The contract page and its conversation: parties only, else the ONE
    // 404; the money state of a line only for our own org side's books. Org trades: the org's listings, offers waiting oldest
    // first, contracts in flight.
    'marketplace:contracts': async (p: ContractsPayload) => readContracts(p.organizationId, p.userId, contractsQueryOf(p)),

    'marketplace:contract_page': async ({ contractId, userId, organizationId }: ThreadPayload) =>
        readContractPage(organizationId, userId, contractId),

    'marketplace:thread': async (p: ThreadPayload) =>
        readThread(p.organizationId, p.userId, p.contractId, { after: optionalId(p.after, 'after'), limit: optionalLimit(p.limit) }),

    // A party writes on the conversation (lib/db/marketplace/thread.ts): the page's standing rule, else the ONE 404.
    'marketplace:post_message': async (p: PostMessagePayload) => postMessage(p.organizationId, p.userId, p.contractId, p.body),

    'marketplace:org_trades': async (p: OrgTradesPayload) => readOrgTrades(p.organizationId, p.userId, orgTradesQueryOf(p)),

    // --- REPORTS AND THE DESK (lib/db/marketplace/moderation.ts) --- A report goes to the org's desk when the reporter is in
    // the listing's org (a contract: both sides too), else to the platform; the org desk owes it. The desk
    // (marketplace:admin, never a Client's: CLIENT_DENIED_ACTIONS) works while Marketplace is off
    // (MARKETPLACE_LIVE_WORK_ACTIONS); every desk act reads the report in the caller's own queue.
    'marketplace:report_listing': async ({ listingId, reasonCategory, details, userId, organizationId }: ReportListingPayload) =>
        reportListing({ listingId, reasonCategory, details }, { organizationId, userId }),

    'marketplace:report_contract': async ({ contractId, reasonCategory, details, userId, organizationId }: ReportContractPayload) =>
        reportContract({ contractId, reasonCategory, details }, { organizationId, userId }),

    'marketplace:my_reports': async ({ after, userId, organizationId }: DeskPagePayload) =>
        myReports({ after: cursor(after) }, { organizationId, userId }),

    'marketplace:report_desk': async ({ status, after, userId, organizationId }: DeskPagePayload) => {
        if (status !== undefined && status !== null && !isReportDeskFilter(status)) throw new BadRequest('status must be waiting, decided, open, reviewing, actioned or dismissed.');
        return reportDesk({ status, after: cursor(after) }, { organizationId, userId });
    },

    'marketplace:put_under_review': async ({ reportId, userId, organizationId }: DeskReportPayload) =>
        putUnderReview({ reportId: wholeId(reportId, 'reportId') }, { organizationId, userId }),

    'marketplace:decide_report': async ({ reportId, decision, words, categoryId, userId, user, organizationId }: DeskReportPayload) => {
        if (!isReportDecision(decision)) throw new BadRequest('decision must be leave_up, take_down or fix.');
        return decideReport({ reportId: wholeId(reportId, 'reportId'), decision, words, categoryId }, { organizationId, userId, ownRecord: mayActOnOwnRecord(user?.permissions) });
    },

    'marketplace:report_contract_view': async ({ reportId, after, userId, organizationId }: DeskReportPayload) =>
        reportContractView({ reportId: wholeId(reportId, 'reportId'), after: cursor(after) }, { organizationId, userId }),
};
