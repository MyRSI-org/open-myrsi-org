// =============================================================================
// `marketplace:listing`
// =============================================================================
// One listing, for a viewer in `organizationId`.
//   - Our own org's listing: whatever its state. What backs it in full (the stock or armoury line's on hand, what is held
//     against it and the bay it sits in) only while the line's store is switched on (Warehouse, Quartermaster) and only to
//     a viewer who may act for the org (sides.ts mayActForOrg) or who holds the line's own view permission (warehouse:view
//     for a stock line, qm:view for an armoury line), each through userHoldsPermission, so never a member on the system
//     Client role (by ROLE ID: a Client holds no kit and keeps no stores). Everyone else in the org reads the net free
//     figure, as another org does.
//   - Another org's: only while it reaches us, by the accept's own test (sides.ts listingLiveFor, strict): active,
//     not hidden, not taken down, not expired, its org trading (Marketplace on, not suspended, not locked; org
//     selling on for an org listing) and reaching us (a platform listing while both orgs trade beyond, an allied one
//     while its org's allied-trade grant to us is in force; a platform one through that grant too). Otherwise the ONE
//     404, whichever reason, and the offer on it is refused the same way (lib/db/marketplace.ts
//     proposeMarketplaceContract resolves it here, accept). A foreign viewer reads the net free figure only, never on
//     hand, held or the bay (the claims review: another tenant's stock).
// Who may edit the listing also reads `ownerEdit`, what Edit opens with: a member listing's own seller (its visibility and any v15 stock link), an org listing a member who may
// act for the org (its visibility alone); nobody else does. The seller is a face (./traders.ts): a foreign member the guest label. Its record summary rides along, the mean
// with its count, and `recordOpens`: whether the seller's Trading record opens for this viewer by this listing, decided by the record read's own rules (listingSellerOf,
// listingRelatesSeller, ./traderGate.ts relatedTrader), so the screen offers the link only when the page it opens will answer. Strict: a failed read throws; a by-id read of
// another org's row is the deliberate cross-org case above.

import { supabase, handleSupabaseError, moduleSwitchOf } from '../../common.js';
import { termInForce } from '../../alliances/terms.js';
import { HolderLookupUnavailable, userHoldsPermission } from '../../permissionHolders.js';
import { listingLiveFor, mayActForOrg, recordGone, standingOn, type ContractSideColumns } from '../sides.js';
import { backedKind, listingSource, type ShelfScope } from '../../../marketplace.js';
import type { ListingBay, ListingConsideration, ListingOwnStock, ListingView } from '../../../marketplaceReads.js';
import { faceOf, readTraderSummary, type TraderRef } from './traders.js';
import { relatedTrader } from './traderGate.js';
import { totalOf } from './shelf.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every column the read answers from, and nothing else. */
const LISTING_READ_COLS = 'id, organization_id, seller_id, by_org, kind, listing_type, category_id, title, description, quantity, '
    + 'quantity_claimed, price_uec, price_type, platform_location_id, location, tags, visibility, status, expires_at, warehouse_stock_id, '
    + 'qm_inventory_id, blueprint_id, lead_time_days, build_capacity, buyer_supplies_note, review_hidden_at, moderation_closed_at, created_at';

export interface ListingReadRow {
    id: string;
    organization_id: string;
    seller_id: number | null;
    by_org: boolean;
    kind: string;
    listing_type: string;
    category_id: number | null;
    title: string;
    description: string | null;
    quantity: number | null;
    quantity_claimed: number;
    price_uec: number | null;
    price_type: string;
    platform_location_id: number | null;
    location: string | null;
    tags: string[] | null;
    visibility: string;
    status: string;
    expires_at: string | null;
    warehouse_stock_id: number | null;
    qm_inventory_id: number | null;
    blueprint_id: number | null;
    lead_time_days: number | null;
    build_capacity: number | null;
    buyer_supplies_note: string | null;
    review_hidden_at: string | null;
    moderation_closed_at: string | null;
    created_at: string;
}

export interface VisibleListing {
    row: ListingReadRow;
    scope: ShelfScope;
}

/** Live on a shelf at all: active, not hidden under review, not taken down, not past its expiry. */
export const onShelf = (row: ListingReadRow, nowMs: number): boolean =>
    row.status === 'active' && row.review_hidden_at === null && row.moderation_closed_at === null
    && (row.expires_at === null || Date.parse(row.expires_at) > nowMs);

/** Who stands behind the listing: the org for an org listing, else its member seller; null when nobody does any more. */
export const listingSellerOf = (row: ListingReadRow): TraderRef | null => (row.by_org
    ? { orgId: row.organization_id, memberId: null, isOrg: true }
    : row.seller_id !== null ? { orgId: row.organization_id, memberId: row.seller_id, isOrg: false } : null);

/**
 * Does seeing the listing relate its seller by itself? Another org's is seen only while it reaches us on a shelf, so yes;
 * our own org's is seen in any state, so only while it is on a shelf (a storefront). Otherwise the relatedness gate decides,
 * exactly as by the seller's id (./traderGate.ts).
 */
export const listingRelatesSeller = (row: ListingReadRow, scope: ShelfScope, nowMs: number): boolean =>
    scope !== 'own' || onShelf(row, nowMs);

/**
 * The listing as this viewer may see it, or the ONE 404. Our own org's in any state; another org's only while it reaches
 * us (above). Shared by the trading record's `listingId` (the seller of a listing we can see).
 */
export async function visibleListing(organizationId: string, listingId: unknown): Promise<VisibleListing> {
    if (!organizationId) throw new Error('visibleListing: organizationId is required');
    if (typeof listingId !== 'string' || !UUID_RE.test(listingId)) throw recordGone(organizationId, {});
    const { data, error } = await supabase.from('marketplace_listings').select(LISTING_READ_COLS).eq('id', listingId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the listing' });
    const row = data as ListingReadRow | null;
    if (!row) throw recordGone(organizationId, { listingId });
    if (row.organization_id === organizationId) return { row, scope: 'own' };
    if (!onShelf(row, Date.now())) throw recordGone(organizationId, { listingId });
    const verdict = await listingLiveFor({ id: row.id, organization_id: row.organization_id, visibility: row.visibility, by_org: row.by_org }, organizationId, { strict: true });
    if (verdict !== 'live') throw recordGone(organizationId, { listingId });
    // How it reached us, as the shelf says it (036: an ally's grant first, then the platform).
    const allied = row.visibility !== 'internal' && await termInForce(row.organization_id, organizationId, 'allied_trade');
    return { row, scope: allied ? 'allied' : 'platform' };
}

interface LineRow { quantity_on_hand: number | null; held: number | null; location_id: number | null }

/** The stock or armoury line behind a listing, in the LISTING's org; null when the line is gone. */
async function lineOf(row: ListingReadRow): Promise<LineRow | null> {
    if (row.warehouse_stock_id !== null) {
        const { data, error } = await supabase.from('v_warehouse_stock_with_qty').select('id, quantity_on_hand, quantity_reserved, location_id')
            .eq('id', row.warehouse_stock_id).eq('organization_id', row.organization_id).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the listing' });
        const line = data as { quantity_on_hand: number | null; quantity_reserved: number | null; location_id: number | null } | null;
        return line ? { quantity_on_hand: line.quantity_on_hand, held: line.quantity_reserved, location_id: line.location_id } : null;
    }
    if (row.qm_inventory_id !== null) {
        const { data, error } = await supabase.from('v_qm_inventory_with_qty').select('id, quantity_on_hand, quantity_held, location_id')
            .eq('id', row.qm_inventory_id).eq('organization_id', row.organization_id).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the listing' });
        const line = data as { quantity_on_hand: number | null; quantity_held: number | null; location_id: number | null } | null;
        return line ? { quantity_on_hand: line.quantity_on_hand, held: line.quantity_held, location_id: line.location_id } : null;
    }
    return null;
}

/** Our own bay, read in our own org. */
async function bayOf(organizationId: string, locationId: number | null): Promise<ListingBay | null> {
    if (locationId === null) return null;
    const { data, error } = await supabase.from('quartermaster_locations').select('id, name')
        .eq('id', locationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the listing' });
    const bay = data as { id: number; name: string } | null;
    return bay ? { id: bay.id, name: bay.name } : null;
}

/**
 * The catalogue place an org listing names (platform data, the same for every org), so the page and the org's edit say
 * where it is; null when it names none. A failed read leaves the place unsaid rather than failing the listing.
 */
async function placeNameOf(placeId: number | null): Promise<string | null> {
    if (placeId === null) return null;
    const { data, error } = await supabase.from('platform_locations').select('id, name').eq('id', placeId).maybeSingle();
    if (error) return null;
    const place = data as { id: number; name: string | null } | null;
    return place?.name ?? null;
}

async function considerationsOf(listingId: string): Promise<ListingConsideration[]> {
    const { data, error } = await supabase.from('marketplace_listing_considerations')
        .select('component_type, label, quantity, notes, sort_order').eq('listing_id', listingId).order('sort_order', { ascending: true }).limit(20);
    handleSupabaseError({ error, message: 'Failed to read the listing' });
    return ((data ?? []) as Array<{ component_type: string; label: string; quantity: number; notes: string | null }>)
        .map((c) => ({ componentType: c.component_type, label: c.label, quantity: c.quantity, notes: c.notes }));
}

/** What the listing still offers: its quantity less what accepted contracts claimed (null: no quantity stated). */
const remainingOf = (row: ListingReadRow): number | null =>
    row.quantity === null ? null : Math.max(0, row.quantity - (row.quantity_claimed ?? 0));

/**
 * The net free figure: what can be bought on it now. A sale backed by a line is the line's on hand less what is held,
 * never above what the listing still offers (so another org never learns a line's size); anything else is what the
 * listing still offers. Null when the line could not be found or a figure is missing.
 */
function freeOf(row: ListingReadRow, line: LineRow | null): number | null {
    const remaining = remainingOf(row);
    const selling = row.listing_type === 'sell' || row.listing_type === 'offer';
    if (!selling || listingSource({ warehouseStockId: row.warehouse_stock_id, qmInventoryId: row.qm_inventory_id }) === null) return remaining;
    if (!line || line.quantity_on_hand === null) return null;
    const spare = Math.max(0, line.quantity_on_hand - (line.held ?? 0));
    return remaining === null ? spare : Math.min(spare, remaining);
}

/**
 * The net free figure of a listing as read, the line behind it read in the listing's org. The page's `free` and
 * propose's check are this one figure, so an offer the page says fits is never refused and one past it never accepted.
 */
export async function netFreeOf(row: ListingReadRow): Promise<number | null> {
    return freeOf(row, await lineOf(row));
}

/** Who reads the listing: the dispatcher's own member id and resolved permissions (never the payload's). */
export interface ListingViewer {
    userId: number;
    permissions?: string[];
}

/**
 * Will the seller's Trading record open for this viewer by this listing? The record read's own steps (traderRecord.ts
 * subjectOf, then the gate): nobody behind it, no; a listing that relates its seller, yes; else the relatedness gate. No
 * viewer, no. A failed read throws (never a guess either way).
 */
async function sellerRecordOpens(organizationId: string, viewer: ListingViewer | null, visible: VisibleListing): Promise<boolean> {
    const ref = listingSellerOf(visible.row);
    if (!ref) return false;
    if (listingRelatesSeller(visible.row, visible.scope, Date.now())) return true;
    if (!viewer) return false;
    return relatedTrader(organizationId, { userId: viewer.userId, permissions: viewer.permissions }, ref);
}

/**
 * May this viewer read the line behind our own listing (above)? Only while the line's store is switched on (Warehouse for
 * a stock line, Quartermaster for an armoury line: the line's own read needs its module too), a switch that could not be
 * read being no line, never a guess; then acting for the org, or the line's own view permission; never the system Client
 * role (userHoldsPermission and mayActForOrg refuse it by role id). A read that fails throws.
 */
async function mayReadLine(organizationId: string, viewer: ListingViewer | null, row: ListingReadRow): Promise<boolean> {
    if (!viewer) return false;
    const stockLine = row.warehouse_stock_id !== null;
    if ((await moduleSwitchOf(organizationId, stockLine ? 'warehouse' : 'quartermaster')) !== true) return false;
    if (await mayActForOrg(organizationId, viewer.userId)) return true;
    return stockLine
        ? userHoldsPermission(organizationId, viewer.userId, 'warehouse:view')
        : userHoldsPermission(organizationId, viewer.userId, 'qm:view');
}

/** How many of the viewer's waiting offers on one listing are read to find one they still stand on (propose allows one). */
const MY_OFFER_SCAN = 5;

/**
 * The viewer's own offer on the listing still waiting: a contract they proposed on it, still `proposed`, with their own org
 * one of its sides; its id or null. propose refuses a second one per proposer per listing, so the page sends a question to
 * that contract's conversation instead. No viewer, no offer. Named only while the viewer still stands on it (sides.ts
 * standingOn): an offer made for the org is theirs to name only while they may still act for it, so a proposer who lost
 * marketplace:sell_as_org or moved to the Client role (by role id) is named none; a member's own offer stands on their
 * member side. A failed read throws.
 */
async function myOfferOn(organizationId: string, listingId: string, viewer: ListingViewer | null): Promise<string | null> {
    if (!viewer) return null;
    const { data, error } = await supabase.from('marketplace_contracts')
        .select('id, seller_id, seller_org_id, seller_is_org, buyer_id, buyer_org_id, buyer_is_org')
        .eq('listing_id', listingId)
        .eq('proposed_by_id', viewer.userId)
        .eq('status', 'proposed')
        .or(`seller_org_id.eq.${organizationId},buyer_org_id.eq.${organizationId}`)
        .order('proposed_at', { ascending: false })
        .limit(MY_OFFER_SCAN);
    handleSupabaseError({ error, message: 'Failed to read the listing' });
    for (const offer of (data ?? []) as Array<ContractSideColumns & { id: string }>) {
        if (await standingOn(offer, viewer.userId, organizationId)) return offer.id;
    }
    return null;
}

/**
 * `marketplace:listing` for the viewer's org. Strict: a failed read throws; unseen is the ONE 404. With no viewer, nobody
 * reads the line behind it (the net free figure only) and no offer of theirs is named.
 */
export async function readListing(organizationId: string, listingId: unknown, viewer: ListingViewer | null = null): Promise<ListingView> {
    if (!organizationId) throw new Error('readListing: organizationId is required');
    const visible = await visibleListing(organizationId, listingId);
    const { row, scope } = visible;
    const own = scope === 'own';
    const sellerRef = { orgId: row.organization_id, memberId: row.by_org ? null : row.seller_id, isOrg: row.by_org };
    const [seller, sellerRecord, line, considerations, myOffer, recordOpens, placeName] = await Promise.all([
        faceOf(organizationId, sellerRef),
        row.by_org ? readTraderSummary({ orgId: row.organization_id })
            : row.seller_id !== null ? readTraderSummary({ memberId: row.seller_id }) : Promise.resolve(null),
        lineOf(row),
        considerationsOf(row.id),
        myOfferOn(organizationId, row.id, viewer),
        sellerRecordOpens(organizationId, viewer, visible),
        row.location === null ? placeNameOf(row.platform_location_id) : Promise.resolve(null),
    ]);
    let stock: ListingOwnStock | null = null;
    if (own && line && line.quantity_on_hand !== null && await mayReadLine(organizationId, viewer, row)) {
        stock = { onHand: line.quantity_on_hand, held: line.held ?? 0, bay: await bayOf(organizationId, line.location_id) };
    }
    const build = row.blueprint_id !== null
        ? { leadTimeDays: row.lead_time_days, buildCapacity: row.build_capacity, buyerSuppliesNote: row.buyer_supplies_note }
        : null;
    // Our own org's listing sold as the org, to a member who may act for the org (never the system Client role, by role id).
    // Where that could not be read (the Client role unplaced, a failed read) neither the take-down nor the reach is said,
    // and the listing still reads.
    const actsForOrg = own && row.by_org && viewer !== null && await mayActForOrg(organizationId, viewer.userId).catch((e: unknown) => {
        if (!(e instanceof HolderLookupUnavailable)) throw e;
        return false;
    });
    // A moderator's take-down is said only to someone who could put the listing back on sale: a member listing's own seller,
    // an org listing to a member who may act for the org; false to everyone else.
    const takenDown = own && row.moderation_closed_at !== null && viewer !== null
        && (row.by_org ? actsForOrg : row.seller_id === viewer.userId);
    return {
        id: row.id,
        scope,
        status: row.status,
        takenDown,
        title: row.title,
        description: row.description,
        kind: row.kind,
        listingType: row.listing_type,
        categoryId: row.category_id,
        placeId: row.platform_location_id,
        location: row.location ?? placeName,
        tags: row.tags ?? [],
        quantity: row.quantity,
        free: freeOf(row, line),
        priceUec: row.price_uec,
        priceType: row.price_type,
        totalUec: totalOf(row.price_uec, row.price_type, row.quantity),
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        backed: backedKind({ kind: row.kind, warehouseStockId: row.warehouse_stock_id, qmInventoryId: row.qm_inventory_id, blueprintId: row.blueprint_id }),
        seller,
        sellerRecord,
        recordOpens,
        stock,
        build,
        considerations,
        myOffer,
        ownerEdit: own && !row.by_org && viewer !== null && row.seller_id === viewer.userId
            ? { visibility: row.visibility, warehouseStockId: row.warehouse_stock_id }
            : actsForOrg ? { visibility: row.visibility } : null,
    };
}
