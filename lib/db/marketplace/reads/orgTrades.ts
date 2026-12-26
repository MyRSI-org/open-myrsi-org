// =============================================================================
// `marketplace:org_trades`
// =============================================================================
// The org's own trading desk, for a member who may act for the org (sides.ts mayActForOrg: a role holder of
// marketplace:sell_as_org, never the system Client role by id; the dispatcher refuses the Client role first,
// CLIENT_DENIED_ACTIONS). Anyone else is NOT_FOR_ORG. Three bands, each a keyset page of at most CONTRACTS_PAGE_MAX with
// its filter entirely in SQL, so each carries listMetaOf:
//   - listings: the org's own listings (by_org), every state, newest first, with what each still offers;
//   - offers: proposals the org is a side of, OLDEST first (the longest waiting at the top), each saying whom it waits on
//     (the proposing side, from the act recorded at propose) and what it blocks (the listing and the quantity accepting
//     it would claim there);
//   - in flight: accepted, in progress or delivered contracts on the org's side, newest first, each with the rail.
// No band asks for all three; `band` with `after` pages one. The counts are exact head counts, `unavailable` when one
// could not be read (never 0). Strict for the rows: a failed read throws.

import { supabase, handleSupabaseError } from '../../common.js';
import { countExactly } from '../../exactReads.js';
import { log as baseLog } from '../../../log.js';
import { quoteFilterValue, requireUuid } from '../../../pgrest.js';
import { listMetaOf } from '../../../listMeta.js';
import { backedKind } from '../../../marketplace.js';
import {
    CONTRACT_BAND_STATUSES, CONTRACTS_PAGE_MAX,
    type ContractCursor, type ContractRow, type ListingCursor, type MarketplaceBlock, type OrgListingRow, type OrgOffer,
    type OrgTradesBand, type OrgTradesView,
} from '../../../marketplaceReads.js';
import { mayActForOrg, marketplaceRefusal } from '../sides.js';
import { totalOf } from './shelf.js';
import {
    contractCursorOf, contractRowsOf, contractRowsPage, countContracts, orgSideFilter, type ContractReadRow,
} from './contracts.js';

const log = baseLog.child({ module: 'db.marketplace.reads.orgTrades' });

/** Every column the org's listings band answers from. */
const ORG_LISTING_COLS = 'id, organization_id, by_org, listed_by_id, kind, listing_type, title, quantity, quantity_claimed, price_uec, '
    + 'price_type, status, expires_at, warehouse_stock_id, qm_inventory_id, blueprint_id, review_hidden_at, moderation_closed_at, created_at';

interface OrgListingReadRow {
    id: string; organization_id: string; by_org: boolean; listed_by_id: number | null; kind: string; listing_type: string;
    title: string; quantity: number | null; quantity_claimed: number | null; price_uec: number | null; price_type: string;
    status: string; expires_at: string | null; warehouse_stock_id: number | null; qm_inventory_id: number | null;
    blueprint_id: number | null; review_hidden_at: string | null; moderation_closed_at: string | null; created_at: string;
}

export interface OrgTradesQuery {
    band?: OrgTradesBand;
    after?: ContractCursor | ListingCursor;
    limit?: number;
}

const byNewest = (a: OrgListingReadRow, b: OrgListingReadRow): number =>
    (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

async function listingsBand(organizationId: string, after: ListingCursor | undefined, limit: number): Promise<NonNullable<OrgTradesView['listings']>> {
    let q = supabase.from('marketplace_listings').select(ORG_LISTING_COLS)
        .eq('organization_id', organizationId)
        .eq('by_org', true);
    if (after) {
        const t = quoteFilterValue(after.createdAt);
        const id = quoteFilterValue(after.id);
        q = q.or(`created_at.lt.${t},and(created_at.eq.${t},id.lt.${id})`);
    }
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
    handleSupabaseError({ error, message: "Failed to read the org's listings" });
    const raw = ((data ?? []) as unknown as OrgListingReadRow[]).slice().sort(byNewest);
    const rows: OrgListingRow[] = raw.map((r) => ({
        id: r.id,
        title: r.title,
        kind: r.kind,
        listingType: r.listing_type,
        status: r.status,
        hidden: r.review_hidden_at !== null,
        takenDown: r.moderation_closed_at !== null,
        quantity: r.quantity,
        remaining: r.quantity === null ? null : Math.max(0, r.quantity - (r.quantity_claimed ?? 0)),
        priceUec: r.price_uec,
        priceType: r.price_type,
        totalUec: totalOf(r.price_uec, r.price_type, r.quantity),
        backed: backedKind({ kind: r.kind, warehouseStockId: r.warehouse_stock_id, qmInventoryId: r.qm_inventory_id, blueprintId: r.blueprint_id }),
        expiresAt: r.expires_at,
        createdAt: r.created_at,
        listedBy: r.listed_by_id,
    }));
    const last = raw[raw.length - 1];
    return {
        rows,
        next: raw.length >= limit && last ? { createdAt: last.created_at, id: last.id } : null,
        meta: listMetaOf(rows, limit, (r) => r.createdAt),
    };
}

const ourSide = (row: ContractReadRow, organizationId: string) =>
    (row.seller_is_org === true && row.seller_org_id === organizationId ? 'seller' as const : 'buyer' as const);

/** Whom each offer waits on: the side that did NOT propose (the act recorded at propose); null when none was recorded. */
async function waitingOnOf(organizationId: string, rows: readonly ContractReadRow[]): Promise<Map<string, 'us' | 'them'>> {
    const out = new Map<string, 'us' | 'them'>();
    if (rows.length === 0) return out;
    const orgs = [...new Set(rows.flatMap((r) => [r.seller_org_id, r.buyer_org_id]).filter((o): o is string => !!o))];
    // These contracts were read in our org's side scope; their acts by contract and by the two sides' orgs.
    const { data, error } = await supabase.from('marketplace_contract_acts')
        .select('id, contract_id, organization_id, side, act')
        .in('contract_id', rows.map((r) => r.id))
        .in('organization_id', orgs)
        .eq('act', 'proposed')
        .order('id', { ascending: true })
        .limit(rows.length * 2);
    handleSupabaseError({ error, message: 'Failed to read the offers' });
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const a of (data ?? []) as Array<{ contract_id: string; side: string; act: string }>) {
        const row = byId.get(a.contract_id);
        if (!row || a.act !== 'proposed' || out.has(a.contract_id)) continue;
        out.set(a.contract_id, a.side === ourSide(row, organizationId) ? 'them' : 'us');
    }
    return out;
}

const orgStanding = (organizationId: string) => (row: ContractReadRow) => ({ side: ourSide(row, organizationId), asOrg: true });

async function offersBand(organizationId: string, after: ContractCursor | undefined, limit: number): Promise<NonNullable<OrgTradesView['offers']>> {
    const raw = await contractRowsPage({ scope: orgSideFilter(organizationId), statuses: CONTRACT_BAND_STATUSES.offered, after, limit, asc: true });
    const [rows, waiting] = await Promise.all([contractRowsOf(organizationId, raw, orgStanding(organizationId)), waitingOnOf(organizationId, raw)]);
    const offers: OrgOffer[] = rows.map((r, i) => ({
        ...r,
        waitingOn: waiting.get(r.id) ?? null,
        blocks: { listingId: raw[i].listing_id, quantity: raw[i].quantity },
    }));
    // Oldest first: the window has no recency stamp to claim (listMetaOf's stamp is the newest-first window's).
    return { rows: offers, next: contractCursorOf(raw, limit), meta: listMetaOf(offers, limit) };
}

async function inFlightBand(organizationId: string, after: ContractCursor | undefined, limit: number): Promise<NonNullable<OrgTradesView['inFlight']>> {
    const raw = await contractRowsPage({ scope: orgSideFilter(organizationId), statuses: CONTRACT_BAND_STATUSES.live, after, limit });
    const rows: ContractRow[] = await contractRowsOf(organizationId, raw, orgStanding(organizationId));
    return { rows, next: contractCursorOf(raw, limit), meta: listMetaOf(rows, limit, (r) => r.proposedAt) };
}

async function countsOf(organizationId: string): Promise<OrgTradesView['counts']> {
    const scope = orgSideFilter(organizationId);
    try {
        const [listings, offers, inFlight] = await Promise.all([
            countExactly("the org's listings", () => supabase.from('marketplace_listings').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('by_org', true)),
            countContracts(scope, CONTRACT_BAND_STATUSES.offered, "the org's offers"),
            countContracts(scope, CONTRACT_BAND_STATUSES.live, "the org's contracts in flight"),
        ]);
        return { state: 'ok', data: { listings, offers, inFlight } } satisfies MarketplaceBlock<{ listings: number; offers: number; inFlight: number }>;
    } catch (err) {
        log.warn('marketplace org trades counts unavailable', { organizationId, err });
        return { state: 'unavailable' };
    }
}

/** `marketplace:org_trades { band, after, limit }` for a member who may act for the org. */
export async function readOrgTrades(organizationId: string, userId: number, query: OrgTradesQuery = {}): Promise<OrgTradesView> {
    if (!organizationId) throw new Error('readOrgTrades: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId');
    if (!(await mayActForOrg(org, userId))) throw marketplaceRefusal(org, 'NOT_FOR_ORG', { userId });
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? CONTRACTS_PAGE_MAX), 1), CONTRACTS_PAGE_MAX);
    const wants = (b: OrgTradesBand): boolean => !query.band || query.band === b;
    const after = query.band ? query.after : undefined;
    const [listings, offers, inFlight, counts] = await Promise.all([
        wants('listings') ? listingsBand(org, after as ListingCursor | undefined, limit) : Promise.resolve(undefined),
        wants('offers') ? offersBand(org, after as ContractCursor | undefined, limit) : Promise.resolve(undefined),
        wants('in_flight') ? inFlightBand(org, after as ContractCursor | undefined, limit) : Promise.resolve(undefined),
        countsOf(org),
    ]);
    const view: OrgTradesView = { counts };
    if (listings) view.listings = listings;
    if (offers) view.offers = offers;
    if (inFlight) view.inFlight = inFlight;
    return view;
}
