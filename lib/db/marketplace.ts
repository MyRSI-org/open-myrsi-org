
import { supabase, handleSupabaseError, broadcastToOrg, hasFeature, isModuleOn } from './common.js';
import { toMarketplaceListing, toMarketplaceCategory, toMarketplaceContract, toMarketplaceRating } from './mappers.js';
import { SecurityDenial, RenderableDenial, refusedDenial, PlatformRefusal } from '../errors.js';
import { assertPlatformWroteRow, platformRecordGone } from './platformRecordGone.js';
import { assertPlaceLive } from './places.js';
import { assertListableAboveLevel, assertWarehouseOnForListing, assertArmouryOnForListing, armouryNotSpare, stockNotSpare } from './stockLevels.js';
import { log as baseLog } from '../log.js';
import { supplyQuantityProblem } from '../logistics/rules.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { reportQueueFor, MESSAGE_BODY_MAX, cancelOutcomeOf, type CancelOutcome } from '../marketplace.js';
import {
    standingOn, otherSideOf, writeAct, listingLiveFor, marketplaceRefusal, recordGone, mayActForOrg, orgSellingOn, orgAccountFor,
    listingExpiryOf, assertReopenEndsAhead, expiryMoves, type Standing, type ListingReachRow,
} from './marketplace/sides.js';
import {
    planStages, stageRows, contractStages, stageOf, deliverStageInSql, receiveStageInSql, type StageRow,
} from './marketplace/stages.js';
import { stageMoneyAt, retryStageLine, type StageMoney } from './marketplace/money.js';
import { isUnwinding, unwindDeliveredStages, unwindIfCancelled, type StageUnwinding } from './marketplace/unwind.js';
import { raiseWorkshopBuilds, takeBackContractBuilds, ensureContractBuilds } from './marketplace/sources.js';
import { assertContractCrafter } from './blueprints.js';
import {
    oweOffer, noticeAccepted, noticeStageDelivered, noticeCompleted, noticeCancelled, noticeRated,
    resolveListingOffers, resolveOffersIfListingClosed, oweListingOffersAgain, isLiveMember, isGoneMember,
} from './marketplace/notices.js';
import { visibleListing, netFreeOf } from './marketplace/reads/listing.js';
import type { Tables } from './rows.js';
import type { MarketplaceListing, MarketplaceCategory, MarketplaceConsiderationInput, ListingKind, ListingType, ListingVisibility } from '../../types.js';
import { orgShownNamesOf } from './orgShownName.js';

// Embed-shaped row types accepted by the mappers (base table row + joined embeds).
// Derived from the mapper signatures so they stay in lockstep.
type ListingRowWithEmbeds = Parameters<typeof toMarketplaceListing>[0];
type ContractRowWithEmbeds = Parameters<typeof toMarketplaceContract>[0];


// Minimal column lists (the mappers read exactly these; created_at intentionally omitted).
const log = baseLog.child({ module: 'db.marketplace' });

const CATEGORY_COLS = 'id, slug, name, parent_id, listing_kind, icon, sort_order, active';

// ---------------------------------------------------------------------------
// Barter / mixed consideration (aUEC + item/commodity legs)
// ---------------------------------------------------------------------------
// The aUEC leg lives in the price_uec / agreed_price_uec scalar; these are the
// NON-cash legs only. All limits are server-authoritative (the UI mirrors them).
const MAX_CONSIDERATIONS = 10;
const MAX_UEC = 1_000_000_000_000;   // 1e12 — a sane aUEC ceiling, well below 2^53
const MAX_LEG_QTY = 1_000_000_000;   // 1e9
const MAX_LABEL_LEN = 120;
const MAX_NOTES_LEN = 500;

// Listing free text. The barter legs, contract terms note, milestones and report
// details were all bounded when they were written; the LISTING's own fields never
// were, and they are the widest surface of the three:
//
//   * marketplace:list is held by every member, so this is a member-tier write.
//   * title/description/location/tags ride buildListingSelect() on the BROWSE
//     read, which any member can run, and at 'platform' visibility any member of
//     any org on the platform. A megabyte pasted into description is therefore a
//     megabyte re-sent to every browser that opens the marketplace, out of the
//     shared service-role connection pool.
//   * tags is a text[] with no length bound of its own, so it multiplies.
//
// Truncated rather than rejected, matching the idiom the rest of this module
// already uses for free text (buildConsiderationRows' label/notes, termsNote,
// milestone title/description, report details). A member pasting an over-long
// description gets it clipped, not a failed submit.
export const MAX_TITLE_LEN = 150;        // matches the milestone title cap
export const MAX_DESC_LEN = 4000;
const MAX_LOCATION_LEN = 120;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 40;

/** Trim + clamp one free-text field. Empty (or absent) collapses to null. */
export function clampText(value: unknown, max: number): string | null {
    if (typeof value !== 'string') return null;
    return value.trim().slice(0, max) || null;
}

/**
 * Tags are a bounded set of short labels, not a free-text sink: clamp each one,
 * drop the empties, de-duplicate (case-insensitively — 'Cargo' and 'cargo' are
 * one tag to every consumer) and cap the count.
 */
export function clampTags(tags: unknown): string[] {
    if (!Array.isArray(tags)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const t of tags) {
        const tag = clampText(t, MAX_TAG_LEN);
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(tag);
        if (out.length >= MAX_TAGS) break;
    }
    return out;
}

// Explicit column list for a consideration row + its kind-correct platform-catalog
// to-one embeds. Shared by the listing + contract embeds so list/detail never drift
// (the ESLint AST rule can't see inside a const).
const CONSIDERATION_SELECT = 'id, component_type, label, qm_catalog_id, commodity_id, quantity, notes, sort_order, qm_catalog:quartermaster_catalog(id, name), commodity:warehouse_platform_commodities(id, name)';

/** Coerce a client aUEC amount to a bounded non-negative integer, or throw. */
export function normalizeUecAmount(n: number | null | undefined, label = 'Price'): number | null {
    if (n == null) return null;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${label} must be a number.`);
    const v = Math.floor(n);
    if (v < 0 || v > MAX_UEC) throw new Error(`${label} must be between 0 and ${MAX_UEC.toLocaleString()} aUEC.`);
    return v;
}

/**
 * A barter leg may pin a PLATFORM-GLOBAL catalog row only (shared reference data,
 * no org scope): quartermaster_catalog platform rows (organization_id IS NULL) for
 * items, warehouse_platform_commodities for commodities. Reject org-custom / foreign
 * refs — those must be free text — so no org-private row is ever referenced or
 * embedded (zero BOLA, zero cross-org inventory leak). Mirrors assertQmCatalogInOrg
 * but stricter (platform-only). The dispatcher does NOT force these client FK values.
 */
async function assertPlatformCatalogRef(componentType: 'item' | 'commodity', qmCatalogId: number | null, commodityId: number | null): Promise<void> {
    if (componentType === 'item' && qmCatalogId != null) {
        const { data, error } = await supabase.from('quartermaster_catalog')
            .select('id, organization_id')
            .eq('id', qmCatalogId)
            .maybeSingle();
        if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate catalog item' });
        const owner = (data as { organization_id?: string | null } | null)?.organization_id;
        if (!data || owner != null) {
            throw new SecurityDenial('Only items of the game catalogue can be pinned to a barter leg.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { qmCatalogId },
            });
        }
    }
    if (componentType === 'commodity' && commodityId != null) {
        const { data, error } = await supabase.from('warehouse_platform_commodities')
            .select('id')
            .eq('id', commodityId)
            .maybeSingle();
        if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate commodity' });
        if (!data) {
            throw new SecurityDenial('Referenced commodity was not found.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { commodityId },
            });
        }
    }
}

export type ConsiderationRow = {
    component_type: 'item' | 'commodity';
    label: string;
    qm_catalog_id: number | null;
    commodity_id: number | null;
    quantity: number;
    notes: string | null;
    sort_order: number;
};

/**
 * Validate + rebuild each client consideration leg from an explicit allowlist. Caps
 * count/label/notes/ quantity, whitelists component_type, keeps ONLY the FK matching
 * the kind, and asserts every catalog ref is platform-global. Returns DB-ready rows
 * (no parent FK).
 */
export async function buildConsiderationRows(inputs: MarketplaceConsiderationInput[] | undefined | null): Promise<ConsiderationRow[]> {
    if (!inputs || inputs.length === 0) return [];
    if (!Array.isArray(inputs)) throw new Error('Barter items must be a list.');
    if (inputs.length > MAX_CONSIDERATIONS) throw new Error(`A trade can include at most ${MAX_CONSIDERATIONS} barter items.`);
    const rows: ConsiderationRow[] = [];
    for (let i = 0; i < inputs.length; i++) {
        const c = inputs[i] || {} as MarketplaceConsiderationInput;
        const componentType: 'item' | 'commodity' | null =
            c.componentType === 'commodity' ? 'commodity' : c.componentType === 'item' ? 'item' : null;
        if (!componentType) throw new Error('Each barter item must be an item or a commodity.');
        const label = (c.label || '').trim().slice(0, MAX_LABEL_LEN);
        if (!label) throw new Error('Each barter item needs a name.');
        if (typeof c.quantity !== 'number' || !Number.isFinite(c.quantity)) throw new Error('Each barter item needs a quantity.');
        const quantity = Math.floor(c.quantity);
        if (quantity < 1 || quantity > MAX_LEG_QTY) throw new Error(`Quantity must be between 1 and ${MAX_LEG_QTY.toLocaleString()}.`);
        // Keep ONLY the FK matching the kind; null the other (mirrors the DB CHECK).
        const qmCatalogId = componentType === 'item' ? (c.qmCatalogId ?? null) : null;
        const commodityId = componentType === 'commodity' ? (c.commodityId ?? null) : null;
        await assertPlatformCatalogRef(componentType, qmCatalogId, commodityId);
        const notes = (c.notes || '').trim().slice(0, MAX_NOTES_LEN) || null;
        rows.push({ component_type: componentType, label, qm_catalog_id: qmCatalogId, commodity_id: commodityId, quantity, notes, sort_order: i });
    }
    return rows;
}

/**
 * Confirm the caller may write the parent listing IN their org before any
 * consideration DELETE/INSERT (which is keyed on the client-supplied listing_id).
 * updateMarketplaceListing refuses a peer's listing with the one 404 before it writes
 * (assertMemberListing); the child table has no org of its own, so this proves its
 * parent again where the legs are replaced, standing on its own.
 */
async function assertListingWritableByCaller(listingId: string, organizationId: string, callerUserId?: number, canModerate?: boolean): Promise<void> {
    let q = supabase.from('marketplace_listings')
        .select('id')
        .eq('id', listingId)
        .eq('organization_id', organizationId);
    if (!canModerate && callerUserId != null) q = q.eq('seller_id', callerUserId);
    const { data } = await q.maybeSingle();
    if (!data) {
        throw new SecurityDenial('Listing not found or not editable by you.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, listingId },
        });
    }
}

// ---------------------------------------------------------------------------
// Categories (platform-level; read-only for tenants, CRUD for platform admin)
// ---------------------------------------------------------------------------

export async function getMarketplaceCategories(): Promise<MarketplaceCategory[]> {
    const { data, error } = await supabase.from('marketplace_categories')
        .select(CATEGORY_COLS)
        .eq('active', true)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });
    if (error && error.code === '42P01') return []; // Migration not yet run
    handleSupabaseError({ error, message: 'Failed to load marketplace categories' });
    return (data || []).map(toMarketplaceCategory);
}

/** Platform admin: list ALL categories (including inactive). */
export async function listAllMarketplaceCategories(): Promise<MarketplaceCategory[]> {
    const { data, error } = await supabase.from('marketplace_categories')
        .select(CATEGORY_COLS)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load categories' });
    return (data || []).map(toMarketplaceCategory);
}

export interface CategoryInput {
    id?: number;
    slug: string;
    name: string;
    parentId?: number | null;
    listingKind?: 'item' | 'service' | 'both';
    icon?: string | null;
    sortOrder?: number;
    active?: boolean;
}

/** Platform admin: create or update a category. Slug must be unique. */
export async function upsertMarketplaceCategory(input: CategoryInput): Promise<MarketplaceCategory> {
    const row = {
        slug: input.slug.trim().toLowerCase(),
        name: input.name.trim(),
        parent_id: input.parentId ?? null,
        listing_kind: input.listingKind || 'item',
        icon: input.icon || null,
        sort_order: input.sortOrder ?? 0,
        active: input.active !== false,
    };
    if (!row.slug || !row.name) throw new Error('Slug and name are required.');

    // An edit of a category deleted meanwhile (or never there) matches no row: the portal's one 404, never a failed save.
    const q = input.id
        ? supabase.from('marketplace_categories').update(row).eq('id', input.id).select(CATEGORY_COLS).maybeSingle()
        : supabase.from('marketplace_categories').insert(row).select(CATEGORY_COLS).single();
    const { data, error } = await q;
    if (error && error.code === '23505') {
        throw new Error(`Slug "${row.slug}" already exists. Choose a unique slug.`);
    }
    handleSupabaseError({ error, message: 'Failed to save category' });
    if (!data && input.id) throw platformRecordGone();
    if (!data) throw new Error('Failed to save category');
    return toMarketplaceCategory(data);
}

/** The most categories one delete walks under the one named (the platform holds tens). */
const CATEGORY_TREE_MAX = 1000;
/** Ids named per read or write of the walk. */
const CATEGORY_ID_CHUNK = 100;

/**
 * Platform admin: delete a category. The categories under it go with it, and every listing on the category or any category
 * under it is let go first (category_id nulled; the key is ON DELETE SET NULL, so this holds whatever the key says). A delete
 * the key still refuses is said in words.
 */
export async function deleteMarketplaceCategory(id: number): Promise<void> {
    // The category is found first: a missing one (another operator's delete) is the portal's one 404 and nulls no listing.
    const { data: found, error: readError } = await supabase.from('marketplace_categories').select('id').eq('id', id).limit(1);
    handleSupabaseError({ error: readError, message: 'Failed to delete category' });
    assertPlatformWroteRow(found);
    // The category and every category under it, a level at a time; a loop in the tree is walked once.
    const tree = new Set<number>([id]);
    let frontier: number[] = [id];
    while (frontier.length > 0 && tree.size < CATEGORY_TREE_MAX) {
        const next: number[] = [];
        for (let at = 0; at < frontier.length; at += CATEGORY_ID_CHUNK) {
            const { data: kids, error: kidsError } = await supabase.from('marketplace_categories').select('id')
                .in('parent_id', frontier.slice(at, at + CATEGORY_ID_CHUNK)).order('id').limit(CATEGORY_TREE_MAX);
            handleSupabaseError({ error: kidsError, message: 'Failed to delete category' });
            for (const k of (kids ?? []) as Array<{ id: number }>) if (!tree.has(k.id)) { tree.add(k.id); next.push(k.id); }
        }
        frontier = next;
    }
    const ids = [...tree];
    for (let at = 0; at < ids.length; at += CATEGORY_ID_CHUNK) {
        const { error: nullError } = await supabase.from('marketplace_listings').update({ category_id: null }).in('category_id', ids.slice(at, at + CATEGORY_ID_CHUNK));
        handleSupabaseError({ error: nullError, message: 'Failed to delete category' });
    }
    const { data: gone, error } = await supabase.from('marketplace_categories').delete().eq('id', id).select('id');
    if (error && error.code === '23503') {
        throw new PlatformRefusal('This category is still in use, so it was not deleted. Reload and try again.', { httpStatus: 409, clientCode: 'CATEGORY_IN_USE' });
    }
    handleSupabaseError({ error, message: 'Failed to delete category' });
    assertPlatformWroteRow(gone);
}

// ---------------------------------------------------------------------------
// Listings — CRUD
// ---------------------------------------------------------------------------

// The seller embed never carries `users.reputation`. The Marketplace's own trader record (stars,
// count, tier) is computed separately.
export function buildListingSelect(): string {
    return `
        id, organization_id, seller_id, kind, listing_type, category_id, title, description, quantity, quantity_claimed, price_uec, price_type, location, tags, visibility, status, expires_at, warehouse_stock_id, created_at, updated_at,
        seller:users!marketplace_listings_seller_id_fkey(id, name, avatar_url, rsi_handle),
        category:marketplace_categories(id, slug, name, listing_kind, icon),
        organization:organizations(id, slug),
        considerations:marketplace_listing_considerations(${CONSIDERATION_SELECT})
    `;
}

/**
 * A listing read in its OWN org, for a caller that has already resolved it for the reader (reads/listing.ts
 * visibleListing). Strict: a failed read throws; a row no longer there is null.
 */
async function listingInItsOrg(listingId: string, listingOrgId: string): Promise<MarketplaceListing | null> {
    const { data: raw, error } = await supabase.from('marketplace_listings')
        .select(buildListingSelect())
        .eq('id', listingId)
        .eq('organization_id', listingOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    const data = raw as unknown as ListingRowWithEmbeds | null;
    return data ? toMarketplaceListing(data) : null;
}

interface CreateListingInput {
    kind: ListingKind;
    listingType: ListingType;
    categoryId: number | null;
    title: string;
    description?: string;
    quantity?: number | null;
    priceUec?: number | null;
    priceType?: 'fixed' | 'negotiable' | 'per_unit' | 'hourly';
    location?: string | null;
    tags?: string[];
    visibility: ListingVisibility;
    expiresAt?: string | null;
    warehouseStockId?: number | null;
    /** Advertised non-cash barter legs (only honored when marketplace.barter_enabled). */
    considerations?: MarketplaceConsiderationInput[];
}

/**
 * LINKING A LISTING TO WAREHOUSE STOCK IS A WAREHOUSE WRITE, AND MUST BE GATED
 * LIKE ONE.
 *
 * marketplace:create_listing and :update_listing both map to `marketplace:list`
 * (api/services.ts), which seedNewOrganization grants to the default Member role.
 * Linking checked only that the stock row was in the caller's OWN org — no
 * warehouse permission at all. But MEMBER_DEFAULT_PERMS carries warehouse:view
 * and warehouse:request and NOT warehouse:manage (lib/db/seeder.ts), so a member
 * who cannot move a unit of stock through the warehouse module could link a
 * listing to a stock row and then move it through the marketplace: accept a
 * contract, mark it delivered, and warehouse_marketplace_deliver writes the
 * movement. A second door to a capability the first door refuses them.
 *
 * The gate belongs on the LINK rather than on the settlement. Settlement is the
 * wrong place for three reasons found the hard way:
 *   * on a buy listing the settling seller is the PROPOSER, who may be in another
 *     org entirely and can never hold a permission there — a settlement gate
 *     ends cross-org warehouse-linked buy settlement permanently;
 *   * gating the CANCEL path (the mirror of settlement) freezes contracts that
 *     can then never be closed, and v_warehouse_stock_with_qty keeps counting
 *     them into quantity_reserved, so the stock is held for ever; and
 *   * the link is what the stock org actually authorises. Once it is authorised
 *     by someone entitled in that org, the movement that follows is the contract
 *     both parties agreed to, not an escalation.
 *
 * Because validateWarehouseStockBelongsToOrg already proves the stock row is in
 * the CALLER's org, "caller holds warehouse:manage" and "stock row is in the
 * caller's org" together mean "caller holds warehouse:manage in the stock row's
 * org" — which is the property we actually need.
 */
export function assertMayLinkWarehouseStock(canManageWarehouse: boolean, organizationId: string, stockId: number): void {
    if (canManageWarehouse) return;
    throw new SecurityDenial('Linking a listing to warehouse stock requires the warehouse:manage permission.', {
        auditEvent: 'authz.denied',
        fields: { organizationId, stockId },
    });
}

/**
 * Verify a warehouse_stock row belongs to the given org. Throws if not found
 * or mismatched. Reused by listing create/update to prevent cross-tenant
 * picking via crafted payloads. Returns the row's place (a BUY listing's
 * delivery lands there, so it must be live — see assertBuyDeliveryPlaceLive).
 */
export async function validateWarehouseStockBelongsToOrg(stockId: number, organizationId: string): Promise<number> {
    const { data, error } = await supabase.from('warehouse_stock')
        .select('id, organization_id, location_id')
        .eq('id', stockId)
        .maybeSingle();
    if (error) handleSupabaseError({ error, message: 'Failed to validate warehouse stock' });
    const stockRow = data as { id: number; organization_id: string; location_id: number } | null;
    // Security stage 1: another org's stock and a missing row get ONE answer, the house's RECORD_GONE.
    const gone = recordGone(organizationId, { stockId: typeof stockId === 'number' ? stockId : null });
    if (!stockRow) throw gone;
    // The same answer; the audit still names the cross-org try.
    if (stockRow.organization_id !== organizationId) {
        throw refusedDenial(gone.message, { auditEvent: 'authz.cross_org.denied', httpStatus: gone.httpStatus, clientCode: gone.clientCode, fields: { organizationId, stockId } });
    }
    return stockRow.location_id;
}

/**
 * "Deliver to Warehouse". Only a BUY listing moves units INTO the linked stock row
 * (warehouse_marketplace_deliver credits it on delivery), so only a buy link must point at a
 * live place. A sell listing takes units OUT, which is how an archived place is emptied.
 * Checked when the link is made: settlement is deliberately never gated (see above).
 */
export async function assertBuyDeliveryPlaceLive(listingType: string | null | undefined, organizationId: string, placeId: number): Promise<void> {
    if (listingType !== 'buy') return;
    await assertPlaceLive(organizationId, placeId);
}

/**
 * Org stock is sold by the org. A member listing never gains a stock link; one it already has stands, and can be
 * dropped. Thrown before anything is written, whatever the caller holds.
 */
function linkNeedsOrg(organizationId: string, fields: Record<string, string | number | null>) {
    return marketplaceRefusal(organizationId, 'LINK_NEEDS_ORG', fields);
}

export async function createMarketplaceListing(input: CreateListingInput, sellerId: number, organizationId?: string): Promise<{ id: string }> {
    if (!organizationId) throw new Error('createMarketplaceListing: organizationId is required');
    if (!sellerId) throw new Error('createMarketplaceListing: sellerId is required');
    if (input.kind === 'item' && input.warehouseStockId != null) throw linkNeedsOrg(organizationId, { stockId: input.warehouseStockId });

    // Enforce item vs service invariant
    if (input.kind === 'item' && (!input.quantity || input.quantity < 1)) {
        throw new Error('Item listings require a positive quantity.');
    }
    const quantityWrong = input.kind === 'item' ? supplyQuantityProblem(input.quantity) : null;
    if (quantityWrong) throw new BadRequest(quantityWrong);
    if (input.kind === 'service' && input.quantity != null) {
        throw new Error('Service listings cannot have a quantity.');
    }

    if (input.visibility !== undefined && input.visibility !== 'internal') throw new BadRequest('Listings here are for this org.');
    const effectiveVisibility = 'internal';

    // Barter legs only when the org has opted in. Validate+build BEFORE the insert
    // so an invalid bundle rejects the whole create (nothing is written).
    const barterOn = await hasFeature(organizationId, 'marketplace.barter_enabled');
    const considerationRows = barterOn ? await buildConsiderationRows(input.considerations) : [];

    // The owner columns are the session's, never the payload's (036: one owner, who listed it).
    const row = {
        organization_id: organizationId,
        seller_id: sellerId,
        by_org: false,
        listed_by_id: sellerId,
        kind: input.kind,
        listing_type: input.listingType,
        category_id: input.categoryId,
        title: clampText(input.title, MAX_TITLE_LEN) ?? '',
        description: clampText(input.description, MAX_DESC_LEN),
        quantity: input.kind === 'item' ? input.quantity : null,
        quantity_claimed: 0,
        price_uec: normalizeUecAmount(input.priceUec),
        price_type: input.priceType || 'fixed',
        location: clampText(input.location, MAX_LOCATION_LEN),
        tags: clampTags(input.tags),
        visibility: effectiveVisibility,
        status: 'active',
        // The end date parsed and written as ISO, or none; anything else refused before a row is written (as an edit).
        expires_at: listingExpiryOf(input.expiresAt),
        warehouse_stock_id: null,
    };

    const { data: raw, error } = await supabase.from('marketplace_listings')
        .insert(row)
        .select('id')
        .single();
    handleSupabaseError({ error, message: 'Failed to create listing' });
    const listingId = (raw as { id: string }).id;

    // Insert advertised barter legs. If this fails, delete the just-created listing
    // so we never leave a listing with a half-written bundle (effective atomicity).
    if (considerationRows.length > 0) {
        const { error: cErr } = await supabase.from('marketplace_listing_considerations')
            .insert(considerationRows.map(r => ({ ...r, listing_id: listingId })));
        if (cErr) {
            const { error: rbErr } = await supabase.from('marketplace_listings').delete().eq('id', listingId);
            if (rbErr) log.error('listing create rollback failed; orphaned listing', { listingId });
            handleSupabaseError({ error: cErr, message: 'Failed to save barter items' });
        }
    }

    // Phase 5a-0: no 'marketplace_update' emits anywhere in this file — no client handler ever subscribed, so each one
    // only burned N+1 realtime messages. Marketplace views hydrate on navigation; re-add a narrow emit only when a live
    // consumer ships with it. The answer is the new listing's id; List something reads only `id` and opens the listing
    // through its own read.
    return { id: listingId };
}

/**
 * The member listing writers act on member listings only. The org's own listing is the ONE 404 here to every
 * caller, a moderator included. Read before anything is written.
 */
async function assertMemberListing(listingId: string, organizationId: string, callerUserId?: number, canModerate?: boolean): Promise<void> {
    if (typeof listingId !== 'string' || listingId.length === 0) throw recordGone(organizationId, { listingId: null });
    let q = supabase.from('marketplace_listings').select('id')
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .eq('by_org', false);
    // The caller's own listing (any member listing in the org for a moderator): a peer's is the same one 404 as a missing
    // one, before anything else is read, written or said about it.
    if (!canModerate && callerUserId != null) q = q.eq('seller_id', callerUserId);
    const { data, error } = await q.maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    if (!data) throw recordGone(organizationId, { listingId });
}

/** The member listing's gone stamp (null; not closed as gone), read org-scoped. */
async function goneStampOf(organizationId: string, listingId: string): Promise<string | null | undefined> {
    const { data, error } = await supabase.from('marketplace_listings')
        .select('gone_closed_at')
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error && error.code === '42703') return undefined;
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    return (data as { gone_closed_at?: string | null } | null)?.gone_closed_at ?? null;
}

export async function updateMarketplaceListing(listingId: string, patch: Partial<CreateListingInput> & { status?: string }, organizationId?: string, callerUserId?: number, canModerate?: boolean, opts: { ownRecord?: boolean } = {}): Promise<void> {
    if (!organizationId) throw new Error('updateMarketplaceListing: organizationId is required');
    await assertMemberListing(listingId, organizationId, callerUserId, canModerate);

    // Only writable fields — allow-list to prevent mass assignment via patch spread.
    const updates: {
        title?: string;
        description?: string | null;
        category_id?: number | null;
        quantity?: number | null;
        price_uec?: number | null;
        price_type?: CreateListingInput['priceType'];
        location?: string | null;
        tags?: string[];
        visibility?: ListingVisibility;
        expires_at?: string | null;
        /** Cleared when the end date moves, so the clock warns of the new one. */
        expiry_warned_at?: null;
        status?: string;
        warehouse_stock_id?: number | null;
        updated_at?: string;
        /** Cleared only by the owner's own reopening (never from the patch). */
        gone_closed_at?: null;
    } = {};
    // Same caps as create — an update path that skips them is the same unbounded
    // write one call later.
    if (patch.title !== undefined) updates.title = clampText(patch.title, MAX_TITLE_LEN) ?? '';
    if (patch.description !== undefined) updates.description = clampText(patch.description, MAX_DESC_LEN);
    if (patch.categoryId !== undefined) updates.category_id = patch.categoryId;
    if (patch.quantity !== undefined) {
        // Bounded as create bounds it (a service's stays null).
        const quantityWrong = patch.quantity === null ? null : supplyQuantityProblem(patch.quantity);
        if (quantityWrong) throw new BadRequest(quantityWrong);
        updates.quantity = patch.quantity;
    }
    if (patch.priceUec !== undefined) updates.price_uec = normalizeUecAmount(patch.priceUec);
    if (patch.priceType !== undefined) updates.price_type = patch.priceType;
    if (patch.location !== undefined) updates.location = clampText(patch.location, MAX_LOCATION_LEN);
    if (patch.tags !== undefined) updates.tags = clampTags(patch.tags);
    if (patch.visibility !== undefined) {
        if (patch.visibility !== 'internal') throw new BadRequest('Listings here are for this org.');
        updates.visibility = 'internal';
    }
    // The end date parsed and written as ISO, or none; anything else refused before a column is written.
    if (patch.expiresAt !== undefined) {
        updates.expires_at = listingExpiryOf(patch.expiresAt);
        if (await expiryMoves(organizationId, listingId, updates.expires_at)) updates.expiry_warned_at = null;
    }
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.warehouseStockId !== undefined) {
        if (patch.warehouseStockId == null) {
            // UNLINK IS ALWAYS ALLOWED, deliberately. It only ever removes a
            // capability, and it is the escape hatch for a listing that carries a
            // link its owner is not (or is no longer) entitled to renew. Gating it
            // would strand exactly the population this change exists to unwind.
            updates.warehouse_stock_id = null;
        } else {
            // NO-OP DIFF, and it is load-bearing rather than an optimisation.
            //
            // MarketplaceView's edit modal prefills warehouseStockId from the stored
            // row and re-sends it on every save, including a save that only changes
            // the price. Without this check, the owner of an ALREADY-LINKED listing
            // who lacks warehouse:manage could not edit their own listing at all —
            // not the title, not the price — because an unchanged link would be
            // re-validated as if it were a new one. Re-asserting a link that already
            // exists grants nothing, so it needs no permission.
            const { data: current } = await supabase.from('marketplace_listings')
                .select('warehouse_stock_id, listing_type')
                .eq('id', listingId)
                .eq('organization_id', organizationId)
                .maybeSingle();
            const currentRow = current as { warehouse_stock_id: number | null; listing_type: string } | null;
            const unchanged = currentRow?.warehouse_stock_id === patch.warehouseStockId;
            // A new or different link is the org's to make (orgListings.ts), never a member's.
            if (!unchanged) throw linkNeedsOrg(organizationId, { listingId, stockId: patch.warehouseStockId });
            updates.warehouse_stock_id = patch.warehouseStockId;
        }
    }
    // A linked SELL listing whose quantity or link changes offers at most on hand − reserved − the line's level. The
    // row is read org-scoped; an unchanged link with an unchanged quantity is not re-checked.
    if (patch.quantity !== undefined || (patch.warehouseStockId !== undefined && patch.warehouseStockId !== null)) {
        const { data: cur, error: curErr } = await supabase.from('marketplace_listings')
            .select('warehouse_stock_id, listing_type, quantity')
            .eq('id', listingId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: curErr, message: 'Failed to load the listing' });
        const row = cur as { warehouse_stock_id: number | null; listing_type: string; quantity: number | null } | null;
        const stockId = patch.warehouseStockId !== undefined ? patch.warehouseStockId : row?.warehouse_stock_id ?? null;
        const quantity = patch.quantity !== undefined ? patch.quantity : row?.quantity ?? null;
        const changed = patch.quantity !== undefined || stockId !== (row?.warehouse_stock_id ?? null);
        if (row && changed && row.listing_type === 'sell' && stockId !== null && quantity !== null && quantity !== undefined) {
            await assertListableAboveLevel(organizationId, stockId, Number(quantity));
        }
    }
    // Moderation safety (non-moderator sellers):
    //  - status writes are limited to the seller-facing active<->closed toggle.
    //  - a listing a platform moderator closed (moderation_closed_at set) may NOT be
    //    re-activated by the seller — that would undo the moderation. Soft-fail on
    //    42703 (pre-migration: column absent → cannot enforce, allow as before).
    //  - a moderator is held to that on their own listing, an admin excepted (lib/ownRecord.ts).
    if (updates.status !== undefined && !canModerate && updates.status !== 'active' && updates.status !== 'closed') {
        delete updates.status;
    } else if (updates.status === 'active' && (!canModerate || opts.ownRecord !== true)) {
        const { data: row } = await supabase.from('marketplace_listings')
            .select('moderation_closed_at, seller_id')
            .eq('id', listingId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        const closed = row as { moderation_closed_at?: string | null; seller_id?: number | null } | null;
        if (closed?.moderation_closed_at && (!canModerate || closed.seller_id === callerUserId)) {
            throw new SecurityDenial('This listing was closed by a moderator and cannot be reopened.', {
                auditEvent: 'authz.denied',
                fields: { organizationId, listingId },
            });
        }
    }
    // Putting a stock-linked listing back on sale (an era paused it, or it was closed) runs the checks a link runs:
    // Warehouse on, and a sell listing offers no more than on hand − reserved − the line's level. Read org-scoped; a
    // listing already on sale is not re-checked here (a quantity change is, above).
    let reopening = false;
    // What the reopen read, which its write is pinned to.
    let pinned: { status: string; stamp: string | null | undefined; sellerId: number | null } | null = null;
    if (updates.status === 'active') {
        const { data: cur, error: curErr } = await supabase.from('marketplace_listings')
            .select('status, warehouse_stock_id, listing_type, quantity, seller_id, expires_at')
            .eq('id', listingId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: curErr, message: 'Failed to load the listing' });
        const row = cur as { status: string; warehouse_stock_id: number | null; listing_type: string; quantity: number | null; seller_id: number | null; expires_at?: string | null } | null;
        reopening = !!row && row.status !== 'active';
        // A listing closed because its owner left goes back on sale only by the owner's own reopening, while they are a live
        // member of the org (notices.ts isLiveMember), which clears the stamp. Anyone else's, a moderator's included, is
        // refused in words before anything is written: a gone owner's listing is never on sale again. The write is pinned to
        // the status and the stamp read here, and gone re-stamps a stamped listing, so a gone landing between this check and
        // the write makes the write miss (refused below), never on sale unstamped.
        if (reopening && row) {
            const stamp = await goneStampOf(organizationId, listingId);
            if (stamp) {
                const own = callerUserId != null && row.seller_id === callerUserId && await isLiveMember(organizationId, callerUserId);
                if (!own) throw marketplaceRefusal(organizationId, 'CLOSED_AS_GONE', { listingId });
                updates.gone_closed_at = null;
            } else if (!(callerUserId != null && row.seller_id === callerUserId) && await isGoneMember(organizationId, row.seller_id)) {
                // An owner who left with no stamp on the listing (they left before v16, which closed nothing, or the gone
                // run failed): anyone else's reopen, a moderator's included, is refused the same way, so it is never on
                // sale with nobody to answer an offer. The row keeps no mark of a move to the Client role, so a Client's own
                // reopen stands (the Client role edits its own listings).
                throw marketplaceRefusal(organizationId, 'CLOSED_AS_GONE', { listingId });
            }
            // Back on sale ends ahead or never: the patch's end date, else the one it has, already past is refused in words.
            assertReopenEndsAhead(organizationId, updates.expires_at !== undefined ? updates.expires_at : row.expires_at, { listingId });
            pinned = { status: row.status, stamp, sellerId: row.seller_id };
        }
        if (row && row.status !== 'active') {
            const stockId = updates.warehouse_stock_id !== undefined ? updates.warehouse_stock_id : row.warehouse_stock_id;
            const quantity = updates.quantity !== undefined ? updates.quantity : row.quantity;
            if (stockId !== null && stockId !== undefined) {
                if (row.listing_type === 'sell' && quantity !== null && quantity !== undefined) {
                    await assertListableAboveLevel(organizationId, stockId, Number(quantity));
                } else {
                    await assertWarehouseOnForListing(organizationId);
                }
            }
        }
    }
    updates.updated_at = new Date().toISOString();

    // Horizontal-auth: `marketplace:list` lets any member create a listing, so the
    // update MUST be scoped to the seller's own listing (else a member could edit a
    // peer's listing). A moderator/admin (canModerate) may edit any listing in-org.
    let q = supabase.from('marketplace_listings').update(updates)
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .eq('by_org', false);
    if (!canModerate && callerUserId != null) q = q.eq('seller_id', callerUserId);
    if (pinned) {
        q = q.eq('status', pinned.status);
        if (pinned.stamp === null) q = q.is('gone_closed_at', null);
        else if (pinned.stamp !== undefined) q = q.eq('gone_closed_at', pinned.stamp);
    }
    const { data: wrote, error } = await q.select('id');
    handleSupabaseError({ error, message: 'Failed to update listing' });
    // A reopen by its owner or a moderator that matched nothing lost to a write in between (a gone sweep's included): refused
    // in words. Anyone else was refused the one 404 before anything was read (assertMemberListing).
    if (pinned && (!Array.isArray(wrote) || wrote.length === 0) && (canModerate || (callerUserId != null && pinned.sellerId === callerUserId))) {
        throw marketplaceRefusal(organizationId, 'LISTING_CHANGED', { listingId });
    }
    // Closed by its owner or a moderator, the listing's open offers stop being owed. Only after the write is proven to
    // have matched: a non-owner's no-op never closes anyone's work.
    if ((updates.status === 'closed' || updates.status === 'expired') && Array.isArray(wrote) && wrote.length > 0) {
        await resolveListingOffers(organizationId, listingId, 'listing_closed');
    }
    // Back on sale after a close (reopened or renewed), proven the same way: the offers still proposed on it are owed again.
    if (reopening && Array.isArray(wrote) && wrote.length > 0) await oweListingOffersAgain(organizationId, listingId);

    // Replace advertised barter legs when provided (and barter is enabled). The child
    // DELETE/INSERT is keyed on the client-supplied listing_id, so the parent is
    // proven the caller's again here (a peer was refused the one 404 before the UPDATE
    // above).
    if (patch.considerations !== undefined) {
        const barterOn = await hasFeature(organizationId, 'marketplace.barter_enabled');
        if (barterOn) {
            await assertListingWritableByCaller(listingId, organizationId, callerUserId, canModerate);
            const rows = await buildConsiderationRows(patch.considerations);
            // Replace INSERT-before-DELETE so a failed insert leaves the prior bundle
            // intact (no data loss). Legs have no natural key, so the brief duplication
            // between insert and the id-scoped delete is harmless and self-heals.
            const { data: oldRows } = await supabase.from('marketplace_listing_considerations')
                .select('id')
                .eq('listing_id', listingId);
            const oldIds = ((oldRows || []) as { id: string }[]).map(r => r.id);
            if (rows.length > 0) {
                const { error: cErr } = await supabase.from('marketplace_listing_considerations')
                    .insert(rows.map(r => ({ ...r, listing_id: listingId })));
                handleSupabaseError({ error: cErr, message: 'Failed to save barter items' });
            }
            if (oldIds.length > 0) {
                const { error: dErr } = await supabase.from('marketplace_listing_considerations')
                    .delete().in('id', oldIds);
                if (dErr) log.warn('barter replace: stale legs not cleaned up', { listingId });
            }
        }
    }
}

export async function deleteMarketplaceListing(listingId: string, organizationId?: string, callerUserId?: number, canModerate?: boolean): Promise<void> {
    if (!organizationId) throw new Error('deleteMarketplaceListing: organizationId is required');
    // The caller's own listing (any member listing in the org for a moderator), read first so the reference check below
    // never tells a non-owner whether a listing is in use: a peer's is the same one 404 as a missing one.
    await assertMemberListing(listingId, organizationId, callerUserId, canModerate);

    // A listing any contract (and so any stage) or report names is closed, never deleted. A contract's key onto it is
    // SET NULL, so the database would orphan the contract silently; a report's is NO ACTION (036), so it is refused
    // there too and read as the same words.
    await assertListingUnreferenced(listingId, organizationId);
    let q = supabase.from('marketplace_listings').delete()
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .eq('by_org', false);
    if (!canModerate && callerUserId != null) q = q.eq('seller_id', callerUserId);
    const { data: gone, error } = await q.select('id');
    if (error && error.code === '23503') throw marketplaceRefusal(organizationId, 'LISTING_IN_USE', { listingId });
    handleSupabaseError({ error, message: 'Failed to delete listing' });
    // A delete that raced another (the listing already gone) removed nothing: the gone words, never a delete that worked.
    if (!Array.isArray(gone) || gone.length === 0) throw recordGone(organizationId, { listingId });
}

/** LISTING_IN_USE while any contract or report names the listing (already proven the caller's org's). */
async function assertListingUnreferenced(listingId: string, organizationId: string): Promise<void> {
    const [contracts, reports] = await Promise.all([
        supabase.from('marketplace_contracts').select('id', { count: 'exact', head: true })
            .eq('listing_id', listingId).eq('listing_org_id', organizationId),
        supabase.from('marketplace_reports').select('id', { count: 'exact', head: true })
            .eq('listing_id', listingId).eq('listing_org_id', organizationId),
    ]);
    handleSupabaseError({ error: contracts.error, message: 'Failed to check the listing' });
    handleSupabaseError({ error: reports.error, message: 'Failed to check the listing' });
    if (contracts.count == null || reports.count == null) throw new Error('Could not tell whether the listing is in use.');
    if (contracts.count > 0 || reports.count > 0) throw marketplaceRefusal(organizationId, 'LISTING_IN_USE', { listingId });
}

// ---------------------------------------------------------------------------
// Contracts — lifecycle (propose → accept → deliver → complete)
// ---------------------------------------------------------------------------

/**
 * The contract as a party check and its acts read it: the scalar columns alone. No seller, buyer or considerations embed:
 * nothing on these paths reads them (the side checks and the CAS pin read the scalar ids), and the embeds pulled another
 * org's member's name, avatar and RSI handle into server memory on every act. The contract page reads through
 * `reads/contractPage.ts`.
 */
const CONTRACT_PARTY_SELECT = 'id, listing_id, listing_org_id, seller_id, seller_org_id, seller_is_org, buyer_id, buyer_org_id, buyer_is_org, proposed_by_id, kind, title, quantity, agreed_price_uec, terms_note, status, proposed_at, accepted_at, delivered_at, completed_at, cancelled_at, cancel_reason, warehouse_stock_id, blueprint_id, created_at, updated_at';

export interface ContractMilestoneInput {
    title: string;
    description?: string | null;
}

/** A sell or offer listing's owner is the seller; a buy or request listing's owner is the buyer. */
const ownerIsSeller = (listingType: string | null | undefined): boolean => listingType === 'sell' || listingType === 'offer';

/** What the contract writers read of a listing beyond the shelf's card: its owner side, account, scope and stock link. */
interface ListingOwnerRow extends ListingReachRow {
    listing_type: string;
    account_id: number | null;
    warehouse_stock_id: number | null;
    /** A moderator hid it (under review, or taken down): it starts nothing new. */
    review_hidden_at: string | null;
    /** The armoury line an org sale is sold from (036, only ever on an org listing). */
    qm_inventory_id: number | null;
    /** The blueprint a build is made from, and how many of its builds may be open at once. */
    blueprint_id: number | null;
    build_capacity: number | null;
}
const LISTING_OWNER_COLS = 'id, organization_id, listing_type, visibility, by_org, account_id, warehouse_stock_id, review_hidden_at, qm_inventory_id, blueprint_id, build_capacity';

/** The listing, read in its own org, or null. */
async function listingOwnerOf(listingId: string, organizationId: string): Promise<ListingOwnerRow | null> {
    const { data, error } = await supabase.from('marketplace_listings')
        .select(LISTING_OWNER_COLS)
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    const row = data as unknown as Partial<ListingOwnerRow> | null;
    if (!row || typeof row.id !== 'string' || typeof row.organization_id !== 'string') return null;
    return {
        id: row.id,
        organization_id: row.organization_id,
        listing_type: String(row.listing_type ?? ''),
        visibility: String(row.visibility ?? 'internal'),
        by_org: row.by_org === true,
        account_id: row.account_id ?? null,
        warehouse_stock_id: row.warehouse_stock_id ?? null,
        review_hidden_at: row.review_hidden_at ?? null,
        qm_inventory_id: row.qm_inventory_id ?? null,
        blueprint_id: row.blueprint_id ?? null,
        build_capacity: row.build_capacity ?? null,
    };
}

/**
 * The orgs' names as other orgs are shown them now (their Branding, else the account name): frozen onto the contract at
 * propose (036), so a side that leaves keeps its name. Names already frozen on a contract are never rewritten.
 */
async function orgNamesOf(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
    return orgShownNamesOf(ids);
}

/**
 * Buyer proposes a contract against a listing. Supports partial quantity
 * (e.g. listing is 50 units, buyer claims 10). Creates a pending contract in
 * 'proposed' state; seller must accept.
 * Optional milestones[] array creates structured deliverables for service contracts.
 */
/** An offer on a listing whose free figure cannot be told (the line behind it gone, or its count unread) is refused. */
export const FREE_UNKNOWN_WORDS = "What this listing can spare isn't known right now, so it can't take an offer.";

export async function proposeMarketplaceContract(input: {
    listingId: string;
    quantity?: number | null;
    termsNote?: string | null;
    milestones?: ContractMilestoneInput[];
    /** Proposer's offered non-cash barter legs (only honored when barter is enabled). */
    considerations?: MarketplaceConsiderationInput[];
    /** Proposer's offered aUEC, the whole offer's total: replaces the listing-derived price on a negotiable listing or while
     *  barter is on; ignored on any other price, so a fixed price is never undercut. */
    offeredPriceUec?: number | null;
    /** The trade split into stages (lib/db/marketplace/stages.ts planStages); none given is one stage. */
    stages?: unknown;
    /** The proposer offers for their org (the side rule, org selling on), through one of its accounts. */
    asOrg?: unknown;
    accountId?: unknown;
    /** The thread's first line, 1 to MESSAGE_BODY_MAX once trimmed (none when blank). */
    message?: unknown;
    /** Ask a question: with a message, the offer may name no figure on a negotiable listing that has no guide price. */
    question?: unknown;
}, buyerId: number, buyerOrgId: string): Promise<{ id: string }> {
    if (!buyerOrgId) throw new Error('proposeMarketplaceContract: buyerOrgId is required');
    if (!buyerId) throw new Error('proposeMarketplaceContract: buyerId is required');

    // The listing is resolved the listing read's way (reads/listing.ts visibleListing) and by nothing else, before any other
    // check: our own in any state; another org's only while it is on a shelf (active, not hidden, not taken down, not past
    // its expiry), its org trading and it reaches us (a platform listing through both orgs' Trade beyond OR the listing
    // org's allied-trade grant to us, an allied one through that grant). Otherwise the ONE 404 a made-up id gets, never
    // words that say it exists, and nothing is written. v15's getMarketplaceListing is not asked first: for a platform
    // listing it read the proposer's Trade beyond alone, so it refused one the shelf and the page show.
    const seen = await visibleListing(buyerOrgId, input.listingId);
    const listing = await listingInItsOrg(seen.row.id, seen.row.organization_id);
    if (!listing) throw recordGone(buyerOrgId, { listingId: seen.row.id });
    // visibleListing answers another org's off-shelf listing with the ONE 404; only our own reaches here in any state.
    if (listing.status !== 'active') throw marketplaceRefusal(buyerOrgId, 'LISTING_NOT_OPEN', { listingId: listing.id });
    if (listing.sellerId === buyerId) throw marketplaceRefusal(buyerOrgId, 'OWN_LISTING', { listingId: listing.id });

    // The listing's owner side (a member, or the org with the account its listing pays into), and whether it is still
    // live for the proposer's org. An org that stopped selling as itself refuses a new offer in words to its own members;
    // to another org, as to one whose listing org is switched off, suspended or locked, or which the listing no longer
    // reaches, it is absent.
    const owner = await listingOwnerOf(listing.id, listing.organizationId);
    if (!owner) throw recordGone(buyerOrgId, { listingId: listing.id });
    // A listing a moderator hid is off the shelf: an offer on it is the ONE 404 (never says it is under review).
    if (owner.review_hidden_at) throw recordGone(buyerOrgId, { listingId: listing.id });
    const live = await listingLiveFor({ id: listing.id, organization_id: listing.organizationId, visibility: listing.visibility, by_org: owner.by_org }, buyerOrgId);
    if (live !== 'live') {
        if (live === 'selling_off' && listing.organizationId === buyerOrgId) throw marketplaceRefusal(buyerOrgId, 'ORG_SELLING_OFF', { listingId: listing.id });
        throw recordGone(buyerOrgId, { listingId: listing.id });
    }

    // An offer made for the proposer's org. The org side is any holder of marketplace:sell_as_org in THAT org (sides.ts
    // mayActForOrg: the role's grants, never a Client by role id), while it sells as itself, through one of its own
    // active accounts. An org never trades with itself. Asked before any write.
    const asOrg = input.asOrg === true;
    let proposerAccountId: number | null = null;
    if (asOrg) {
        const fields = { listingId: listing.id, userId: buyerId };
        if (owner.by_org && listing.organizationId === buyerOrgId) throw marketplaceRefusal(buyerOrgId, 'ORG_WITH_ITSELF', fields);
        if (!(await mayActForOrg(buyerOrgId, buyerId))) throw marketplaceRefusal(buyerOrgId, 'NOT_FOR_ORG', fields);
        if (!(await orgSellingOn(buyerOrgId))) throw marketplaceRefusal(buyerOrgId, 'ORG_SELLING_OFF', fields);
        proposerAccountId = await orgAccountFor(buyerOrgId, input.accountId, fields);
    }

    // The offer's first line of the thread, refused past its bound (never cut) before any write.
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (message.length > MESSAGE_BODY_MAX) throw marketplaceRefusal(buyerOrgId, 'MESSAGE_TOO_LONG', { listingId: listing.id });

    // The quantity is checked against the listing page's own figure (reads/listing.ts netFreeOf): what it still offers, and for a
    // sale over a stock or armoury line never more than the line spares now. Accept asks the line again under its lock.
    let requestedQty: number | null = null;
    if (listing.kind === 'item') {
        requestedQty = input.quantity && input.quantity > 0 ? Math.floor(input.quantity) : 1;
        const free = await netFreeOf(seen.row);
        const fields = { organizationId: buyerOrgId, listingId: listing.id };
        if (free === null) throw refusedDenial(FREE_UNKNOWN_WORDS, { auditEvent: 'marketplace.write.refused', httpStatus: 409, clientCode: 'FREE_UNKNOWN', fields });
        if (requestedQty > free) throw refusedDenial(`Only ${free} unit(s) remaining.`, { auditEvent: 'marketplace.write.refused', httpStatus: 409, clientCode: 'NOT_ENOUGH_FREE', fields });
    }

    const note = (input.termsNote || '').slice(0, 250); // enforce 250-char cap

    // "seller" + "buyer" depend on listing type:
    //   - sell listing: listing owner is the seller, proposer is the buyer
    //   - buy listing: listing owner is the buyer, proposer is the seller
    //   - offer (service): listing owner is the service seller, proposer is the buyer
    //   - request (service): listing owner is the buyer, proposer is the service seller
    //   - an org listing (036 by_org): the owner side is the org itself, no member, and the account the listing pays into
    const listingOwnerIsSeller = ownerIsSeller(listing.listingType);
    const ownerMemberId = owner.by_org ? null : listing.sellerId;
    const ownerAccountId = owner.by_org ? owner.account_id : null;
    const contractSellerId = listingOwnerIsSeller ? ownerMemberId : buyerId;
    const contractSellerOrgId = listingOwnerIsSeller ? listing.organizationId : buyerOrgId;
    const contractBuyerId = listingOwnerIsSeller ? buyerId : ownerMemberId;
    const contractBuyerOrgId = listingOwnerIsSeller ? buyerOrgId : listing.organizationId;
    const orgNames = await orgNamesOf([contractSellerOrgId, contractBuyerOrgId]);

    // One OPEN proposal per proposer per listing.
    //
    // marketplace:propose is a member permission and every accepted proposal writes
    // a contract row plus a push notification to the other party. Nothing stopped
    // the same member proposing against the same listing repeatedly, so a script
    // could fill the seller's contract list — and their device — with hundreds of
    // identical pending offers that each have to be cancelled by hand.
    //
    // Scoped to 'proposed' on purpose: once a proposal is accepted, cancelled or
    // completed it is no longer competing for the seller's attention, and proposing
    // again is legitimate (a repeat customer, or a fresh offer after a cancel).
    //
    // This is check-then-act, and deliberately so: it is an anti-spam control, not
    // a security boundary, and the worst outcome of losing the race is ONE extra
    // pending proposal. Making it airtight would need a partial unique index, which
    // is a migration for no security gain.
    const { data: openProposal } = await supabase.from('marketplace_contracts')
        .select('id')
        .eq('listing_id', listing.id)
        .eq('proposed_by_id', buyerId)
        .eq('status', 'proposed')
        .limit(1)
        .maybeSingle();
    if (openProposal) {
        throw new Error('You already have a pending proposal on this listing.');
    }

    // Barter legs only when the org has opted in. Validate+build BEFORE the insert
    // so an invalid bundle rejects before any contract row is created.
    const barterOn = await hasFeature(buyerOrgId, 'marketplace.barter_enabled');
    const considerationRows = barterOn ? await buildConsiderationRows(input.considerations) : [];

    // agreed_price_uec: the aUEC the proposer named (validated), on a negotiable listing (the stored row's price type, never
    // the payload's) or while barter is on; otherwise derived from the listing, so a fixed price stands whatever was sent.
    // A negotiable listing's price is a guide for the whole offer, kept when no figure is named; with no guide (none, or 0:
    // the shelf shows neither) an offer names its figure, and only a question with its words written goes without one.
    // normalizeUecAmount also bounds the per_unit product below 2^53 (overflow guard).
    const negotiable = listing.priceType === 'negotiable';
    const noGuide = negotiable && !(listing.priceUec != null && listing.priceUec > 0);
    const figureNamed = negotiable ? input.offeredPriceUec != null : barterOn && input.offeredPriceUec !== undefined;
    if (noGuide && !figureNamed && !(input.question === true && message)) {
        throw marketplaceRefusal(buyerOrgId, 'NAME_YOUR_FIGURE', { listingId: listing.id });
    }
    const listingDerivedPrice = listing.priceUec != null && requestedQty != null && listing.priceType === 'per_unit'
        ? listing.priceUec * requestedQty
        : noGuide ? null : listing.priceUec;
    const agreedPrice = figureNamed
        ? normalizeUecAmount(input.offeredPriceUec)
        : normalizeUecAmount(listingDerivedPrice);

    // The stages, frozen here: goods and services alike, none given is one stage, at most 12, adding up to the quantity and
    // the total, else refused in words before anything is written.
    const plannedStages = planStages(buyerOrgId, { quantity: requestedQty, totalUec: agreedPrice }, input.stages);
    // A build's stages are each made (one build per stage at accept), so each carries part of the order.
    if (owner.blueprint_id != null && plannedStages.some((s) => s.quantity == null)) {
        throw marketplaceRefusal(buyerOrgId, 'BUILD_STAGE_NEEDS_LOAD', { listingId: listing.id });
    }

    const { data: raw, error } = await supabase.from('marketplace_contracts').insert({
        listing_id: listing.id,
        // 036: a contract naming a listing names its listing's own org (the org pair onto the listing; a CHECK refuses the
        // listing without it). The listing owner is one of the two sides, so it is one of them too.
        listing_org_id: listing.organizationId,
        // The proposer's side is the proposer, or their org with its account and no member.
        seller_id: listingOwnerIsSeller ? contractSellerId : (asOrg ? null : contractSellerId),
        seller_org_id: contractSellerOrgId,
        seller_is_org: listingOwnerIsSeller ? owner.by_org : asOrg,
        seller_account_id: listingOwnerIsSeller ? ownerAccountId : proposerAccountId,
        seller_org_name: orgNames.get(contractSellerOrgId) ?? null,
        buyer_id: listingOwnerIsSeller ? (asOrg ? null : contractBuyerId) : contractBuyerId,
        buyer_org_id: contractBuyerOrgId,
        buyer_is_org: listingOwnerIsSeller ? asOrg : owner.by_org,
        buyer_account_id: listingOwnerIsSeller ? proposerAccountId : ownerAccountId,
        buyer_org_name: orgNames.get(contractBuyerOrgId) ?? null,
        // The caller is the proposer regardless of which side they ended up on
        // (the self-listing guard above ensures they are not the listing owner).
        // The listing owner — the OTHER party — is the one who accepts.
        proposed_by_id: buyerId,
        kind: listing.kind,
        title: listing.title,
        quantity: requestedQty,
        agreed_price_uec: agreedPrice,
        terms_note: note || null,
        status: 'proposed',
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to propose contract' });
    const contractId = (raw as { id: string }).id;

    // Best-effort rollback of the just-created (still-pending) contract if a child
    // insert fails. Scoped to status='proposed' so a racing accept (which reserves
    // stock) can never be deleted out from under its reservation; a rollback failure
    // is logged, not swallowed (worst residual = a benign empty 'proposed' contract).
    const rollbackContract = async () => {
        const { error: rbErr } = await supabase.from('marketplace_contracts')
            .delete().eq('id', contractId).eq('status', 'proposed');
        if (rbErr) log.error('propose rollback failed; orphaned proposed contract', { contractId });
    };

    // Insert optional milestones (services only — UI gates this, but enforce here too).
    let plainMilestones = 0;
    if (listing.kind === 'service' && input.milestones && input.milestones.length > 0) {
        const rows = input.milestones
            .filter(m => m.title && m.title.trim())
            .slice(0, 20)
            .map((m, i) => ({
                contract_id: contractId,
                title: m.title.trim().slice(0, 150),
                description: (m.description || '').trim().slice(0, 500) || null,
                sort_order: i,
            }));
        if (rows.length > 0) {
            // Previously this swallowed its error; surface it (+ roll the contract back).
            const { error: mErr } = await supabase.from('marketplace_contract_milestones').insert(rows);
            if (mErr) { await rollbackContract(); handleSupabaseError({ error: mErr, message: 'Failed to save milestones' }); }
            plainMilestones = rows.length;
        }
    }

    // The stages, after the plain milestones. Part of the terms, so a proposal without them is rolled back.
    const { error: sErr } = await supabase.from('marketplace_contract_milestones').insert(stageRows(contractId, plannedStages, plainMilestones));
    if (sErr) { await rollbackContract(); handleSupabaseError({ error: sErr, message: 'Failed to save the stages' }); }

    // Snapshot the proposer's barter legs onto the contract — frozen (no update path).
    // On failure, roll the just-created contract back so terms are never half-written.
    if (considerationRows.length > 0) {
        const { error: cErr } = await supabase.from('marketplace_contract_considerations')
            .insert(considerationRows.map(r => ({ ...r, contract_id: contractId })));
        if (cErr) { await rollbackContract(); handleSupabaseError({ error: cErr, message: 'Failed to save barter terms' }); }
    }

    // The record of who acted: the proposer, on the side opposite the listing's owner, as themselves or for their org. Part of
    // the terms, so a proposal whose act is not written is rolled back like one whose terms were not.
    const proposerStanding: Standing = { side: listingOwnerIsSeller ? 'buyer' : 'seller', asOrg };
    if (!(await writeAct({ contractId, organizationId: buyerOrgId, actorId: buyerId, standing: proposerStanding, act: 'proposed' }))) {
        await rollbackContract();
        throw new Error('Failed to propose contract');
    }

    // The message is the thread's first line, written in the proposer's org; one that is not written takes the
    // proposal with it.
    if (message) {
        const { error: tErr } = await supabase.from('marketplace_contract_messages').insert({
            contract_id: contractId,
            organization_id: buyerOrgId,
            author_id: buyerId,
            body: message,
        });
        if (tErr) { await rollbackContract(); handleSupabaseError({ error: tErr, message: 'Failed to propose contract' }); }
    }

    // The offer is owed by the listing's owner side, in the listing's org (notices.ts; never fails the propose).
    await oweOffer({ contractId, listingOrgId: listing.organizationId, listingId: listing.id, byOrg: owner.by_org, proposerId: buyerId });

    // The answer is the new contract's id and nothing else. The re-read it replaced (a contract select with member embeds,
    // gone) handed the proposing org the other side's member id, name, avatar and RSI handle; the offer dialog reads only
    // `id`.
    return { id: contractId };
}

// ---------------------------------------------------------------------------
// Contract Milestones (service contracts — structured checklist)
// ---------------------------------------------------------------------------

export interface ContractMilestone {
    id: number;
    contractId: string;
    title: string;
    description: string | null;
    sortOrder: number;
    completedAt: string | null;
    completedById: number | null;
}

/**
 * A milestone on this contract, read by its parent (the party check proved the contract). A stage is refused in
 * words; none is "not found".
 */
async function milestoneOf(milestoneId: number, contractId: string, orgId: string): Promise<{ completed_at: string | null }> {
    const { data, error } = await supabase.from('marketplace_contract_milestones')
        .select('completed_at, contract_id, quantity, amount_uec')
        .eq('id', milestoneId)
        .eq('contract_id', contractId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the milestone' });
    const m = data as { completed_at: string | null; contract_id: string; quantity?: number | null; amount_uec?: number | null } | null;
    if (!m || m.contract_id !== contractId) throw new Error('Milestone not found on this contract.');
    if (m.quantity != null || m.amount_uec != null) throw marketplaceRefusal(orgId, 'STAGES_ARE_DELIVERED', { contractId, milestoneId });
    return { completed_at: m.completed_at ?? null };
}

/** Seller toggles a milestone's completed state. Only the seller can mark progress. */
export async function toggleContractMilestone(milestoneId: number, contractId: string, userId: number, orgId: string): Promise<void> {
    const { row, isSeller } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (!isSeller) {
        throw new SecurityDenial('Only the seller can mark milestone progress.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId: orgId, contractId, milestoneId, userId },
        });
    }
    if (row.status === 'completed' || row.status === 'cancelled') {
        throw new Error(`Cannot edit milestones on a ${row.status} contract.`);
    }

    const m = await milestoneOf(milestoneId, contractId, orgId);

    const nextCompleted = m.completed_at ? null : new Date().toISOString();
    const nextCompletedBy = m.completed_at ? null : userId;

    const { error } = await supabase.from('marketplace_contract_milestones').update({
        completed_at: nextCompleted,
        completed_by_id: nextCompletedBy,
    }).eq('id', milestoneId)
        .eq('contract_id', contractId)
        .is('quantity', null)
        .is('amount_uec', null);
    handleSupabaseError({ error, message: 'Failed to update milestone' });

    // Auto-advance: first completed milestone bumps 'accepted' -> 'in_progress'.
    //
    // CAS, not a bare write. This was the one status writer the atomicity commit did
    // not convert: no from-state predicate, no returning clause, no error check.
    // row.status was read at the top of this function and a cancel or a
    // mark-delivered can land in between, so the bare UPDATE RESURRECTED a cancelled
    // contract to 'in_progress' and reported success.
    //
    // Zero rows is NOT an error here — it only means the contract moved while the
    // milestone was being ticked, and the tick itself (already written above) still
    // stands. Refusing the whole call would report failure for work that happened;
    // the client's next fetch shows the real status.
    if (nextCompleted && row.status === 'accepted') {
        const { moved } = await tryTransitionContract(contractId, ['accepted'], {
            status: 'in_progress',
            updated_at: new Date().toISOString(),
        });
        if (!moved) log.info('milestone auto-advance skipped; contract moved out of accepted', { contractId, organizationId: orgId, milestoneId });
    }
}

/** Delete a milestone. Only allowed while contract is proposed/accepted (pre-work). */
export async function deleteContractMilestone(milestoneId: number, contractId: string, userId: number, orgId: string): Promise<void> {
    const { row, isSeller, isBuyer } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (!isSeller && !isBuyer) {
        throw new SecurityDenial('Not a party to this contract.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId: orgId, contractId, milestoneId, userId },
        });
    }
    if (!['proposed', 'accepted'].includes(row.status)) {
        throw new Error('Milestones are locked once work has started.');
    }
    await milestoneOf(milestoneId, contractId, orgId);
    // A stage is never deleted here (milestoneOf refuses one): zero rows is a milestone this contract does not have.
    const { data: gone, error } = await supabase.from('marketplace_contract_milestones').delete()
        .eq('id', milestoneId)
        .eq('contract_id', contractId)
        .is('quantity', null)
        .is('amount_uec', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete milestone' });
    if (!gone || gone.length === 0) throw new Error('Milestone not found on this contract.');
}

/** The contract row as the party check reads it (CONTRACT_PARTY_SELECT): the mapper's scalar columns, never its embeds. */
type PartyContractRow = Omit<ContractRowWithEmbeds, 'seller' | 'buyer' | 'considerations'> & {
    listing_org_id?: string | null;
    /** The blueprint a workshop contract is built from (036, snapshotted at accept). */
    blueprint_id?: number | null;
    seller_is_org?: boolean | null;
    buyer_is_org?: boolean | null;
};

/**
 * Verify the caller stands on a side of the contract (lib/db/marketplace/sides.ts standingOn: their member side in their
 * org, or an org side of their org they may act for), then return the row and the standing. A missing contract and one
 * the caller does not stand on are the same ONE 404, so a member without the permission learns nothing about the org's
 * trades.
 */
async function loadContractWithPartyCheck(contractId: string, userId: number, orgId: string): Promise<{ row: PartyContractRow; standing: Standing; isSeller: boolean; isBuyer: boolean }> {
    if (!orgId) throw new Error('loadContractWithPartyCheck: orgId is required');
    const { data, error } = await supabase.from('marketplace_contracts')
        .select(CONTRACT_PARTY_SELECT)
        .eq('id', contractId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the contract' });
    const row = data as unknown as PartyContractRow | null;
    const standing = row ? await standingOn(row, userId, orgId) : null;
    if (!row || !standing) throw recordGone(orgId, { contractId, userId });
    return { row, standing, isSeller: standing.side === 'seller', isBuyer: standing.side === 'buyer' };
}

/** The CAS's pin on the acting side: a member side by its member, an org side by its org (sides never move, 036). */
function sidePin(row: PartyContractRow, standing: Standing): Array<[string, string | number]> {
    if (standing.asOrg) {
        const org = standing.side === 'seller' ? row.seller_org_id : row.buyer_org_id;
        return org ? [[`${standing.side}_org_id`, org]] : [];
    }
    const member = standing.side === 'seller' ? row.seller_id : row.buyer_id;
    return member != null ? [[`${standing.side}_id`, member]] : [];
}

/** The act just taken, on the caller's standing (its row is the record of who acted for an org side). */
const actOf = (contractId: string, orgId: string, userId: number, standing: Standing, act: 'accepted' | 'stage_delivered' | 'received' | 'cancelled' | 'rated') =>
    writeAct({ contractId, organizationId: orgId, actorId: userId, standing, act });

/**
 * Move a contract between states, and PROVE the move happened.
 *
 * Every transition in this module was read-then-write: loadContractWithPartyCheck
 * reads the row, the handler checks row.status in JS, and a separate UPDATE
 * writes the new state. Nothing holds the row between those two statements, so
 * two concurrent calls both read the same status and both proceed — and the
 * damage is not confined to the status column, because each handler then fires
 * its side effects: accept reserves listing stock, delivered fires the warehouse
 * movement RPC, cancel releases stock and can fire a compensating reversal. Two
 * accepts reserved the same units twice; accept racing cancel could release
 * stock that the other call had just reserved.
 *
 * Two halves are needed and only the first was present:
 *
 *   1. The status PREDICATE on the UPDATE. accept had it (.eq('status',
 *      'proposed')); delivered, confirm and cancel had none at all, so their JS
 *      status check was the only gate and a stale one always won.
 *   2. .select() TO SEE WHETHER IT MATCHED. This is the trap: a PostgREST UPDATE
 *      that matches zero rows is NOT an error. Without a returning clause the
 *      call reports success, handleSupabaseError sees no error, and the handler
 *      runs its side effects on a transition that never happened. accept's
 *      predicate was therefore inert — it prevented the second status write and
 *      nothing else, while the second stock reservation went through.
 *
 * The UPDATE ... WHERE status IN (...) RETURNING is a single statement, so under
 * READ COMMITTED the second caller blocks on the row lock, re-evaluates the
 * predicate against the winner's committed row, and matches nothing. Exactly one
 * caller gets a row back; everyone else raises.
 */
async function tryTransitionContract(
    contractId: string,
    fromStatuses: string[],
    updates: Record<string, unknown>,
    extraEq: Array<[string, string | number]> = [],
): Promise<{ moved: boolean; from: string | null }> {
    let q = supabase.from('marketplace_contracts')
        .update(updates)
        .eq('id', contractId)
        .in('status', fromStatuses);
    for (const [col, val] of extraEq) q = q.eq(col, val);
    const { data, error } = await q.select('id');
    handleSupabaseError({ error, message: 'Failed to update contract' });
    const moved = !!data && (data as unknown[]).length > 0;
    // The from-state is NOT readable from the returning clause. PostgREST's
    // UPDATE ... RETURNING reports the row AFTER the write, so .select('id, status')
    // would hand back the status we just wrote — which is why the obvious "widen the
    // select" fix does not work. The only way to know where the row moved FROM is to
    // have pinned the CAS to a single status, so a caller whose side effects depend
    // on the prior state must pass a one-element from-set (see
    // cancelMarketplaceContract).
    return { moved, from: moved && fromStatuses.length === 1 ? fromStatuses[0] : null };
}

/**
 * Throwing wrapper: the transition must have happened, or the caller stops.
 *
 * Returns the CAS-CONFIRMED from-state when the caller pinned a single from-status,
 * and null otherwise. A caller that branches on the prior state must use the return
 * value, never the row it read before the CAS — that stale value is exactly what the
 * CAS exists to distrust.
 */
async function transitionContract(
    contractId: string,
    fromStatuses: string[],
    updates: Record<string, unknown>,
    extraEq: Array<[string, string | number]> = [],
): Promise<string | null> {
    const { moved, from } = await tryTransitionContract(contractId, fromStatuses, updates, extraEq);
    if (!moved) {
        throw new Error('This contract changed while you were working on it. Refresh and try again.');
    }
    return from;
}

/** The armoury or stock line an accept takes: in the listing's org, the org 045's function holds it to. */
interface AcceptLine { org: string; kind: 'armoury' | 'stock'; id: number }

/**
 * The accept of a line-linked contract: 045's marketplace_accept_line, the contract FOR UPDATE, the line FOR UPDATE, the free
 * figure read after the lock, then proposed to accepted with the line's snapshot. Each refusal in the words the unlocked path
 * says it: NOT_SPARE is BELOW_LEVEL's sentence, a contract that moved is transitionContract's, a line or org that does not match
 * is the cross-org denial.
 */
async function acceptLineLinked(contractId: string, line: AcceptLine, quantity: number, stamp: string): Promise<void> {
    const { error } = await supabase.rpc('marketplace_accept_line', {
        p_org: line.org,
        p_contract: contractId,
        p_kind: line.kind,
        p_line: line.id,
        p_qty: quantity,
        p_stamps: { accepted_at: stamp, updated_at: stamp },
    });
    if (!error) return;
    const word = error.code === 'P0001' ? error.message : null;
    if (word === 'NOT_SPARE') {
        const most = Math.max(0, Number(error.details) || 0);
        throw line.kind === 'armoury' ? await armouryNotSpare(line.org, line.id, most) : await stockNotSpare(line.org, line.id, most);
    }
    if (word === 'CONTRACT_NOT_PROPOSED' || word === 'CONTRACT_CHANGED' || word === 'CONTRACT_NOT_FOUND') {
        throw new Error('This contract changed while you were working on it. Refresh and try again.');
    }
    if (word === 'NOT_THE_LISTING_ORG' || word === 'CROSS_TENANT_STOCK') {
        throw new SecurityDenial('Stock does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId: line.org, contractId },
        });
    }
    handleSupabaseError({ error, message: 'Failed to accept the contract' });
}

/**
 * The listing owner accepts a proposed contract — i.e. the party who did NOT
 * propose it. For sell/offer listings that's the seller; for buy/request
 * listings it's the buyer. Reserves stock on the parent listing.
 */
export async function acceptMarketplaceContract(contractId: string, userId: number, orgId: string): Promise<void> {
    const { row, standing } = await loadContractWithPartyCheck(contractId, userId, orgId);
    // The listing (read in its own org) names the side that answers an offer: its owner, a member or, on an org
    // listing, any holder of that org (never the proposer, never the member who is the other side).
    const listing = row.listing_id && row.listing_org_id ? await listingOwnerOf(row.listing_id, row.listing_org_id) : null;
    const notYours = (message: string) => new SecurityDenial(message, {
        auditEvent: 'authz.ownership.denied',
        fields: { organizationId: orgId, contractId, userId },
    });
    if (userId === row.proposed_by_id) throw notYours('You proposed this contract. The other party must accept it.');
    if (listing) {
        if (standing.side !== (ownerIsSeller(listing.listing_type) ? 'seller' : 'buyer')) {
            throw notYours('You proposed this contract. The other party must accept it.');
        }
    } else if (row.proposed_by_id == null && !(standing.side === 'seller' && !standing.asOrg)) {
        // Legacy rows with no proposer recorded fall back to the old seller-accepts rule.
        throw notYours('Only the seller can accept a contract.');
    }
    if (row.status !== 'proposed') throw marketplaceRefusal(orgId, 'NOT_AWAITING_ANSWER', { contractId });
    // A listing a moderator hid starts nothing new; its offers wait for the decision (a leave up owes them again). A
    // take-down hides it as well, and says so (its stamp read only on this refusal, so a database without the moderation
    // column still accepts; a stamp that could not be read says under review, a refusal either way).
    if (listing?.review_hidden_at) {
        throw marketplaceRefusal(orgId, (await listingTakenDown(listing.id, listing.organization_id)) ? 'TAKEN_DOWN' : 'UNDER_REVIEW', { contractId });
    }

    // Accept re-checks what propose checked: an org listing's org still sells as itself, and for an offer from another
    // org, both orgs still trade and the listing still reaches the proposer's org. A live contract never re-checks
    // reach; this is the last moment it is asked.
    if (listing) {
        const proposerSide = standing.side === 'seller' ? 'buyer' : 'seller';
        const proposerOrgId = proposerSide === 'seller' ? row.seller_org_id : row.buyer_org_id;
        const verdict = proposerOrgId ? await listingLiveFor(listing, proposerOrgId) : 'gone';
        if (verdict === 'selling_off') throw marketplaceRefusal(orgId, 'ORG_SELLING_OFF', { contractId });
        if (verdict === 'gone') throw marketplaceRefusal(orgId, 'NO_LONGER_REACHES', { contractId });
        // An offer made for the proposer's org stands only while that org still sells as itself (asked at propose).
        // Another org's switch reads as reach lost: its state is not this org's to read.
        const proposerIsOrg = (proposerSide === 'seller' ? row.seller_is_org : row.buyer_is_org) === true;
        if (proposerIsOrg && proposerOrgId && !(await orgSellingOn(proposerOrgId))) {
            throw marketplaceRefusal(orgId, proposerOrgId === orgId ? 'ORG_SELLING_OFF' : 'NO_LONGER_REACHES', { contractId });
        }
    }

    const now = new Date().toISOString();

    // Snapshot the parent listing's warehouse_stock_id onto the contract row at
    // accept time. Subsequent edits to the listing's link don't retroactively
    // affect this contract's reservation.
    const snapshotWarehouseStockId: number | null = listing && row.kind === 'item' && row.quantity ? listing.warehouse_stock_id : null;
    // The armoury line likewise, on a sale (the only listing that names one): from this accept the line holds the
    // contract's undelivered stages (036 quantity_held), each stage's delivery is its armoury sale, and a cancel's
    // unwinding reverses it on the listing org's books.
    const snapshotArmouryId: number | null = listing && listing.listing_type === 'sell' && row.kind === 'item' && row.quantity ? listing.qm_inventory_id : null;
    // The workshop. A build listing's contract is built, not taken off a shelf: it snapshots the blueprint (036's
    // delivery then needs each stage's build handed over and moves no stock) and holds no crate.
    const workshopBlueprintId: number | null = listing && listing.listing_type === 'sell' && row.kind === 'item' && row.quantity ? listing.blueprint_id : null;

    const updates: {
        status: string;
        accepted_at: string;
        updated_at: string;
        warehouse_stock_id?: number;
        qm_inventory_id?: number;
        blueprint_id?: number;
    } = { status: 'accepted', accepted_at: now, updated_at: now };
    if (snapshotWarehouseStockId != null) updates.warehouse_stock_id = snapshotWarehouseStockId;
    if (snapshotArmouryId != null) updates.qm_inventory_id = snapshotArmouryId;
    if (workshopBlueprintId != null) updates.blueprint_id = workshopBlueprintId;

    const needsReservation = !!(row.listing_id && row.kind === 'item' && row.quantity);

    // 045 (decision 6): a contract naming an armoury or stock line moves under the line's lock, or not at all. Two listings of
    // one line each passed their spare check when written, and two accepts reading the figure first could both pass it, so the
    // free figure is read only there, after the lock.
    const lineLink: AcceptLine | null = listing && snapshotArmouryId != null
        ? { org: listing.organization_id, kind: 'armoury', id: snapshotArmouryId }
        : listing && snapshotWarehouseStockId != null ? { org: listing.organization_id, kind: 'stock', id: snapshotWarehouseStockId } : null;

    // An accept naming a line starts work on that line's store, so the store's switch is asked first, in the line's org
    // (Warehouse for a stock line, Quartermaster for an armoury line), before anything is raised or reserved: refused in its
    // words, the contract stays proposed. Delivering a contract already live stays exempt (live work).
    if (lineLink?.kind === 'stock') await assertWarehouseOnForListing(lineLink.org);
    else if (lineLink?.kind === 'armoury') await assertArmouryOnForListing(lineLink.org);

    // RESERVE FIRST. Capacity was only ever checked when the PROPOSAL was written, and a proposal consumes nothing — a
    // listing of 10 can carry ten proposals for 10 units each and every one passes that check. The reservation is the only
    // place that can refuse, so it has to run before the status commits, or an over-committing accept ends up 'accepted'
    // with no reservation behind it. One build per stage in the listing's org, at most its capacity open at once
    // (AT_CAPACITY in words), raised before anything is reserved, so a refusal keeps nothing; taken back below if the accept
    // does not go through (only what no other accept of this contract relies on: a double click shares the first click's
    // builds).
    const workshop = workshopBlueprintId != null && listing
        ? await raiseWorkshopBuilds(listing.organization_id, {
            contractId, listingId: listing.id, blueprintId: workshopBlueprintId, capacity: listing.build_capacity, requesterId: userId,
            stages: (await contractStages(contractId)).map((s) => ({ id: s.id, quantity: s.quantity })),
        })
        : null;
    const takeBackBuilds = async () => {
        if (workshop && listing) await takeBackContractBuilds(listing.organization_id, workshop.input, workshop.raised);
    };

    // Was the listing live when this reservation landed? Only then may the rollback below put it back on sale.
    let foundLive = false;
    if (needsReservation) {
        let reserved = false;
        try {
            const reservation = await reserveListingStock(row.listing_id as string, row.quantity as number);
            reserved = reservation.reserved;
            foundLive = reservation.foundLive;
        } finally {
            if (!reserved) await takeBackBuilds();
        }
        if (!reserved) throw new Error('Could not reserve stock for this contract. Refresh and try again.');
    }

    let transitioned = false;
    try {
        // CAS: the reservation above must not be claimed by two accepts of one contract.
        if (lineLink) await acceptLineLinked(contractId, lineLink, row.quantity as number, now);
        else await transitionContract(contractId, ['proposed'], updates);
        transitioned = true;
    } finally {
        // COMPENSATE. Reserving first inverts the failure mode: a lost CAS (someone
        // else accepted, or a cancel landed inside the window) would otherwise leave
        // units reserved against a contract that never became accepted, and nothing
        // in the module would ever release them — the listing under-sells for ever.
        // The compensation's own failure must not mask the refusal the caller needs
        // to see, so it is logged, never rethrown.
        // 045: every NOT_SPARE comes through here too, on a listing an era paused or its owner closed, as an accept never
        // asks the listing's status: it hands back the units, and a listing it did not find live keeps its status.
        if (!transitioned && needsReservation) {
            try {
                const released = await undoReservation(row.listing_id as string, row.quantity as number, row.listing_org_id, foundLive);
                if (!released) log.error('accept rollback: stock CAS exhausted; listing left over-reserved', { contractId, listingId: row.listing_id, organizationId: orgId });
            } catch (relErr) {
                log.error('accept rollback failed; listing stock reserved for a contract that was not accepted', { contractId, listingId: row.listing_id, organizationId: orgId, err: relErr });
            }
        }
        if (!transitioned) await takeBackBuilds();
    }
    // Taken on, every stage has its build: another accept of this contract that lost may have taken back the builds this one
    // read and relied on before this CAS.
    if (workshop && listing) await ensureContractBuilds(listing.organization_id, workshop.input);

    await actOf(contractId, orgId, userId, standing, 'accepted');
    // The offer is no longer owed (named to the acceptor) and the proposer side is told; when this accept reserved
    // the listing's last unit (it closed), its other offers stop being owed too.
    await noticeAccepted(row, { userId, organizationId: orgId }, standing.side);
    if (needsReservation) await resolveOffersIfListingClosed(row.listing_org_id, row.listing_id);

    // The view-side reservation now reflects this contract via warehouse_stock_id.
    if (snapshotWarehouseStockId != null && row.listing_org_id) {
        broadcastToOrg(row.listing_org_id, 'warehouse:stock_update', { stockId: snapshotWarehouseStockId });
    }
    // And the armoury's held figure (id only, the staff channel).
    if (snapshotArmouryId != null && row.listing_org_id) broadcastToOrg(row.listing_org_id, 'qm:inventory_update', { inventoryId: snapshotArmouryId });
}

/**
 * How many times a lost update on quantity_claimed is retried before giving up.
 *
 * The counter is a read-modify-write and PostgREST cannot express
 * `quantity_claimed = quantity_claimed + n` — an UPDATE only sets literals — so
 * the fix without a SQL function is optimistic concurrency: predicate the write
 * on the value we read, and retry when someone else got there first. Two
 * contracts accepted against the same listing at the same moment each read the
 * same quantity_claimed and the second overwrote the first, so the listing
 * over-sold: the units were promised twice and it never auto-closed.
 *
 * Contention here is between contracts on ONE listing, so it is low; a handful of
 * attempts is ample and the loop is bounded so a hot listing cannot pin a worker.
 */
const STOCK_CAS_ATTEMPTS = 5;

/**
 * Apply a delta to a listing's quantity_claimed with a compare-and-swap.
 *
 * `.eq('quantity_claimed', seen)` is the CAS predicate and `.select('id')` is
 * what makes it a check rather than a wish — a PostgREST UPDATE matching zero
 * rows raises no error, so without the returning clause a lost update is
 * indistinguishable from a successful one.
 */
// gone_closed_at and expires_at too, so a release never reopens a listing closed as gone or past its expiry.
const LISTING_STOCK_SELECT = 'quantity, quantity_claimed, status, moderation_closed_at, gone_closed_at, expires_at';
const LISTING_STOCK_SELECT_PRE_MODERATION = 'quantity, quantity_claimed, status';

type ListingStockRow = {
    quantity: number | null;
    quantity_claimed: number | null;
    status: string;
    moderation_closed_at?: string | null;
    gone_closed_at?: string | null;
    expires_at?: string | null;
};

/**
 * May a release put this listing back on sale? Never one a platform moderator closed, never one closed because its owner
 * left (037 gone_closed_at: the owner moved to the Client role, departed, deleted or permanently banned; only their own
 * reopening clears it), never one past its expiry, and never when those columns could not be read (the pre-migration
 * fallback): an answer that could not be read is never "reopen".
 */
const releaseMayReopen = (l: ListingStockRow, stampsRead: boolean, nowMs: number): boolean =>
    stampsRead && !l.moderation_closed_at && !l.gone_closed_at && (l.expires_at == null || Date.parse(l.expires_at) > nowMs);

async function adjustListingClaimed(
    listingId: string,
    delta: number,
    decide: (l: { quantity: number | null; claimed: number; status: string; mayReopen: boolean }, next: number) => string | undefined,
    /**
     * Pre-write veto, evaluated against the SAME read the CAS predicate pins to.
     * Return a client-safe message to refuse the adjustment outright.
     */
    veto?: (l: { quantity: number | null; claimed: number; status: string }, next: number) => string | undefined,
): Promise<boolean> {
    for (let attempt = 0; attempt < STOCK_CAS_ATTEMPTS; attempt++) {
        // The error is CAPTURED, not discarded. which, with the error dropped, made
        // `l` null, tripped the `if (!l) return` below, and turned EVERY reserve and
        // release into a silent no-op.
        // eslint-disable-next-line prefer-const -- listingRow IS reassigned on the migration-fallback path below
        let { data: listingRow, error: readErr } = await supabase.from('marketplace_listings')
            .select(LISTING_STOCK_SELECT)
            .eq('id', listingId)
            .maybeSingle();
        let stampsRead = true;
        if (readErr && (readErr.code === '42703' || readErr.code === 'PGRST204')) {
            stampsRead = false;
            log.warn('marketplace_listings stamp columns missing; a release reopens nothing until v16-upgrade.sql has run', { listingId, migration: true });
            // The fallback's OWN error was previously discarded, so a failure here fell
            // through to the same false-success path as the one below.
            const fallback = await supabase.from('marketplace_listings')
                .select(LISTING_STOCK_SELECT_PRE_MODERATION)
                .eq('id', listingId)
                .maybeSingle();
            handleSupabaseError({ error: fallback.error, message: 'Failed to read listing capacity' });
            // Cast: the pre-moderation select omits the stamps by design; with stampsRead
            // false a release never reopens (releaseMayReopen), so their absence is never "open".
            listingRow = fallback.data as typeof listingRow;
        } else if (readErr) {
            // ANY OTHER READ FAILURE IS A FAILURE, not an absent listing.
            //
            // Only the two migration-lag codes above are recoverable. A timeout, a
            // dropped connection, a PostgREST fault; used to leave `listingRow` null and
            // fall into the `if (!l) return true` below, which reports to the caller
            // that stock WAS reserved. acceptMarketplaceContract then sails past its `if
            // (!reserved) throw`, commits the status CAS to 'accepted', never increments
            // quantity_claimed, and never runs the capacity veto. Fail loudly instead;
            // the caller's compensating release in `finally` is written for a throw.
            handleSupabaseError({ error: readErr, message: 'Failed to read listing capacity' });
        }
        const l = listingRow as ListingStockRow | null;
        // The listing is gone (contracts.listing_id is ON DELETE SET NULL), so there
        // is nothing to reserve or release. Vacuously satisfied, not a failure. This is
        // now reachable ONLY for a genuinely absent row — a read error can no longer
        // masquerade as one.
        if (!l) return true;

        const seen = l.quantity_claimed || 0;
        const next = Math.max(0, seen + delta);

        const refusal = veto?.({ quantity: l.quantity, claimed: seen, status: l.status }, next);
        if (refusal) throw new Error(refusal);

        const updates: { quantity_claimed: number; updated_at: string; status?: string } =
            { quantity_claimed: next, updated_at: new Date().toISOString() };
        const nextStatus = decide(
            { quantity: l.quantity, claimed: seen, status: l.status, mayReopen: releaseMayReopen(l, stampsRead, Date.now()) },
            next,
        );
        if (nextStatus) updates.status = nextStatus;

        let cas = supabase.from('marketplace_listings')
            .update(updates)
            .eq('id', listingId)
            // NULL and 0 are the same quantity but not the same value, so the CAS
            // predicate has to match whichever one is actually stored.
            .eq('quantity_claimed', l.quantity_claimed as number);
        // A reopen is also pinned to "not closed as gone", so gone.ts stamping the listing between this read and this
        // write (it moves no quantity) fails the CAS, and the next attempt reads the stamp and leaves it closed.
        if (nextStatus === 'active') cas = cas.is('gone_closed_at', null);
        // A status write is pinned to the status it decided from: an era, an owner's close or the clock landing between this
        // read and this write moves no quantity either, and the next attempt decides again from what it reads.
        if (nextStatus) cas = cas.eq('status', l.status);
        const { data, error } = await cas.select('id');
        handleSupabaseError({ error, message: 'Failed to update listing stock' });
        if (data && (data as unknown[]).length > 0) return true;
    }
    log.warn('listing stock CAS exhausted its retries; quantity_claimed may be stale', { listingId, delta });
    return false;
}

/**
 * Increment quantity_claimed and, when that consumes a live listing, close it. Only a live one: a listing an era paused, its
 * owner closed or the clock expired keeps its status, and `foundLive` says whether it was active at the write that landed.
 *
 * The capacity VETO is the point: capacity was only ever checked when the proposal
 * was written, and a proposal consumes nothing — a listing of 10 can carry ten
 * proposals for 10 units each and every one passes that check. Refusing here, inside
 * the retry loop and against the same read the CAS pins to, is what makes the
 * reservation the real gate.
 */
async function reserveListingStock(listingId: string, claimQty: number): Promise<{ reserved: boolean; foundLive: boolean }> {
    // Set on every attempt, so it holds the answer of the attempt whose write landed.
    let foundLive = false;
    const reserved = await adjustListingClaimed(
        listingId,
        claimQty,
        (l, next) => {
            foundLive = l.status === 'active';
            return foundLive && l.quantity != null && next >= l.quantity ? 'closed' : undefined;
        },
        (l, next) => (l.quantity != null && next > l.quantity)
            ? `Only ${Math.max(0, l.quantity - l.claimed)} unit(s) remaining.`
            : undefined,
    );
    return { reserved, foundLive };
}

/**
 * The accept's own rollback, a release like a cancel's that reopens only a listing this accept found live and a fill closed:
 * it stood full before these units went back. The fill may be this reservation or another accept's, which may already have
 * closed the listing's offers, so the release owes them again. A close with room left in the listing is someone's hand and
 * stays closed.
 */
async function undoReservation(listingId: string, claimQty: number, listingOrgId: string | null | undefined, foundLive: boolean): Promise<boolean> {
    return releaseListingStock(listingId, claimQty, listingOrgId, (l) => foundLive && l.quantity != null && l.claimed >= l.quantity);
}

/**
 * Release reserved stock (on cancel). The release whose CAS wrote the reopen (only one can) owes the listing's offers
 * still proposed again, in `listingOrgId` (notices.ts).
 */
async function releaseListingStock(
    listingId: string,
    claimQty: number,
    listingOrgId?: string | null,
    reopenAllowed: (l: { quantity: number | null; claimed: number }) => boolean = () => true,
): Promise<boolean> {
    // A member listing whose owner left (isGoneMember, stamp or not) is never reopened; read before the CAS, which is pinned
    // to "no stamp", so a gone run landing after this read fails it and the next attempt reads the stamp. Nor an org listing
    // while the org does not sell as itself (a reopening is refused then: a cancel is exempt live work, its reopen is not).
    const ownerGone = listingOrgId ? await listingMayNotReopen(listingOrgId, listingId) : false;
    // Set on every attempt, so it holds the answer of the attempt whose write landed.
    let reopened = false;
    const released = await adjustListingClaimed(listingId, -claimQty, (l, next) => {
        // Auto-reopen if we dropped below capacity and the listing was auto-closed — but NEVER un-close
        // a listing a platform moderator closed. That flip needed no moderation permission and put the
        // listing straight back on the shelf. The units are still released either way; nor one closed
        // because its owner left, nor one past its expiry (releaseMayReopen).
        const status = (l.mayReopen && !ownerGone && l.status === 'closed' && l.quantity != null && next < l.quantity && reopenAllowed(l)) ? 'active' : undefined;
        reopened = status === 'active';
        return status;
    });
    if (released && reopened) await oweListingOffersAgain(listingOrgId, listingId);
    return released;
}

/** Did a moderator take this listing down (moderation_closed_at)? Read org-scoped; a read that fails answers false. */
async function listingTakenDown(listingId: string, organizationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('marketplace_listings')
        .select('moderation_closed_at')
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) { log.warn('marketplace: the take-down stamp of a hidden listing could not be read; said as under review', { organizationId, listingId }); return false; }
    return (data as { moderation_closed_at?: string | null } | null)?.moderation_closed_at != null;
}

/**
 * Is this a member listing whose owner left the org (notices.ts isGoneMember), or an org listing while org selling is off
 * (unread reads off)? Read org-scoped. A read that fails answers true (logged): a reopen that could not be judged is
 * never made.
 */
async function listingMayNotReopen(organizationId: string, listingId: string): Promise<boolean> {
    try {
        const { data, error } = await supabase.from('marketplace_listings')
            .select('by_org, seller_id')
            .eq('id', listingId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error) throw error;
        const l = data as { by_org: boolean | null; seller_id: number | null } | null;
        if (!l) return false;
        if (l.by_org === true) return !(await orgSellingOn(organizationId));
        return await isGoneMember(organizationId, l.seller_id);
    } catch (err) {
        log.warn("marketplace: a released listing's owner could not be judged; it is not reopened", { organizationId, listingId, err });
        return true;
    }
}

// ---------------------------------------------------------------------------
// Stages delivered and received, and their money
// ---------------------------------------------------------------------------
// Stock, stage and status move in ONE SQL transaction per act (036 marketplace_deliver_stage / _receive_stage, called
// with the caller's org: lib/db/marketplace/stages.ts); the money follows in lib/db/marketplace/money.ts, which never
// fails the act: a stage already moved is never reported as failed, its line is shown and retried.

/** What a stage act answers: the stage, the contract's status after a delivery, and the stage's money. */
export interface StageActResult {
    stageId: number;
    status: string | null;
    money: StageMoney;
}

/** A workshop contract's stage cannot be delivered while the seller's Blueprints is off (either side may cancel). */
async function buildsOffAt(row: Pick<PartyContractRow, 'blueprint_id'>, sellerOrgId: string | null | undefined): Promise<boolean> {
    return row.blueprint_id != null && !!sellerOrgId && !(await isModuleOn(sellerOrgId, 'blueprints'));
}

async function deliverStageCore(row: PartyContractRow, stage: StageRow, userId: number, orgId: string): Promise<StageActResult> {
    if (await buildsOffAt(row, orgId)) throw marketplaceRefusal(orgId, 'BUILDS_OFF', { contractId: row.id, stageId: stage.id });
    const moved = await deliverStageInSql(orgId, row.id, stage.id, userId);
    if (moved.movementWritten && row.warehouse_stock_id) broadcastToOrg(orgId, 'warehouse:stock_update', { stockId: row.warehouse_stock_id });
    if (moved.armouryMoved) broadcastToOrg(orgId, 'qm:inventory_update', {});
    const money = await stageMoneyAt(row.id, stage, 'delivered', userId, orgId);
    // A cancel from delivered may have read this stage's lines before this one was in: look again (unwind.ts).
    if (money.state === 'written') await unwindIfCancelled(orgId, row.id, stage.id, userId);
    // The buyer side hears of the stage; the last one owes them the confirmation (notices.ts).
    await noticeStageDelivered(row, { userId, organizationId: orgId }, moved.status, stage.id);
    return { stageId: stage.id, status: moved.status, money };
}

async function receiveStageCore(row: PartyContractRow, stage: StageRow, userId: number, orgId: string): Promise<StageActResult> {
    const moved = await receiveStageInSql(orgId, row.id, stage.id, userId);
    if (moved.movementWritten && row.warehouse_stock_id) broadcastToOrg(orgId, 'warehouse:stock_update', { stockId: row.warehouse_stock_id });
    const money = await stageMoneyAt(row.id, stage, 'received', userId, orgId);
    // 036's receive does not read the contract's status, so its restock can land after a cancel from delivered reversed
    // the stage and before its stamp: look again whenever it moved stock, not only when it wrote a line (unwind.ts).
    if (moved.movementWritten || money.state === 'written') await unwindIfCancelled(orgId, row.id, stage.id, userId);
    return { stageId: stage.id, status: null, money };
}

const onlyTheSeller = (orgId: string, contractId: string, userId: number) => new SecurityDenial('Only the seller delivers a stage.', {
    auditEvent: 'authz.ownership.denied',
    fields: { organizationId: orgId, contractId, userId },
});

/**
 * The seller side delivers one stage (a member seller, or any holder for an org seller). The first moves the contract
 * to in progress and the last to delivered (036); the seller's own line follows, and an in-org buyer's.
 */
export async function deliverContractStage(contractId: string, stageId: unknown, userId: number, orgId: string): Promise<StageActResult> {
    const { row, isSeller } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (!isSeller) throw onlyTheSeller(orgId, contractId, userId);
    const stage = await stageOf(contractId, stageId, orgId);
    return deliverStageCore(row, stage, userId, orgId);
}

/** What a build's handover did to its contract's stage (lib/db/blueprints.ts markBlueprintRequestDelivered). */
export type BuildStageOutcome =
    | { delivered: true; stageId: number; status: string | null; money: StageMoney }
    | { delivered: false; stageId: number; code: string; words: string };

const BUILD_STAGE_NOT_MOVED = 'The build is handed over, but its stage was not delivered. The seller can deliver it from the contract.';

/**
 * A contract build's delivery delivers its stage. Called by lib/db/blueprints.ts once the build is delivered, for the
 * crafter, in the build's org: the seller org, where the contract raised it. The contract is read there as the org seller's,
 * never another org's; the stage's delivery is the org seller's act with the crafter named as who acted (036 writes no
 * movement for a build and needs it handed over), then its money and notices as any delivery's. It never fails the build's
 * handover: what could not move is answered in words, and the seller's own deliver_stage is the retry.
 */
export async function deliverBuildStage(orgId: string, contractId: string, stageId: number, crafterId: number): Promise<BuildStageOutcome> {
    if (!orgId) throw new Error('deliverBuildStage: orgId is required');
    try {
        const { data, error } = await supabase.from('marketplace_contracts')
            .select(CONTRACT_PARTY_SELECT)
            .eq('id', contractId)
            .eq('seller_org_id', orgId)
            .eq('seller_is_org', true)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to load the contract' });
        const row = data as unknown as PartyContractRow | null;
        if (!row || row.blueprint_id == null) throw recordGone(orgId, { contractId, stageId });
        // Belt under blueprints.ts (which refuses both at the claim and the handover): the seller's act is never made by the
        // contract's own buyer, nor by a Client (by the system Client role id).
        await assertContractCrafter(orgId, contractId, crafterId, { buyerId: row.buyer_id ?? null });
        const stage = await stageOf(contractId, stageId, orgId);
        const done = await deliverStageCore(row, stage, crafterId, orgId);
        return { delivered: true, stageId: done.stageId, status: done.status, money: done.money };
    } catch (err) {
        if (err instanceof RenderableDenial) return { delivered: false, stageId, code: err.clientCode, words: err.message };
        log.error('a build was handed over and its stage was not delivered', { organizationId: orgId, contractId, stageId, err });
        return { delivered: false, stageId, code: 'NOT_DELIVERED', words: BUILD_STAGE_NOT_MOVED };
    }
}

/**
 * The buying org marks one delivered stage Received: an org buyer across orgs only, any holder. Its own restock (a
 * wanted listing's bay) and its own pending withdrawal for that stage follow, on its own ledger. A member buyer, and an
 * org buying from its own member (its delivery brought the goods in and wrote the line), confirm the whole trade
 * instead.
 */
export async function receiveContractStage(contractId: string, stageId: unknown, userId: number, orgId: string): Promise<StageActResult> {
    const { row, standing } = await loadContractWithPartyCheck(contractId, userId, orgId);
    const acrossOrgs = !!row.seller_org_id && row.seller_org_id !== row.buyer_org_id;
    if (standing.side !== 'buyer' || !standing.asOrg || !acrossOrgs) {
        throw new SecurityDenial('Only an org buying from another org marks a stage received.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId: orgId, contractId, userId },
        });
    }
    // A contract cancelled from delivered is being taken back: nothing of it is received now (a cancel in progress
    // leaves its delivered stages standing, so those still can be).
    if (isUnwinding(row)) throw marketplaceRefusal(orgId, 'CONTRACT_NOT_LIVE', { contractId });
    const stage = await stageOf(contractId, stageId, orgId);
    return receiveStageCore(row, stage, userId, orgId);
}

/** What confirming receipt answers: each stage it received, with that stage's money (its words included). */
export interface ConfirmReceivedResult {
    stages: Array<{ stageId: number; money: StageMoney }>;
}

/**
 * The buyer side confirms receipt: every delivered stage not yet received is received first (each with its own money,
 * answered per stage), then the contract completes, unlocking ratings.
 */
export async function confirmContractReceived(contractId: string, userId: number, orgId: string): Promise<ConfirmReceivedResult> {
    const { row, standing, isBuyer } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (!isBuyer) {
        // The twin of the seller check on delivery, which was converted and this was not — the same
        // sibling-door shape the review kept finding.
        throw new SecurityDenial('Only the buyer can confirm receipt.', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId: orgId, contractId, userId },
        });
    }
    if (row.status !== 'delivered') throw marketplaceRefusal(orgId, 'NOT_AWAITING_RECEIPT', { contractId });

    const received: ConfirmReceivedResult['stages'] = [];
    for (const stage of await contractStages(contractId)) {
        if (stage.delivered_at == null || stage.received_at != null || stage.unwound_at != null) continue;
        try {
            const done = await receiveStageCore(row, stage, userId, orgId);
            received.push({ stageId: done.stageId, money: done.money });
        } catch (err) {
            // A concurrent confirm received it first: the stage stands received, once.
            if ((err as { clientCode?: string }).clientCode === 'STAGE_ALREADY_RECEIVED') continue;
            throw err;
        }
    }

    const now = new Date().toISOString();
    await transitionContract(
        contractId,
        ['delivered'],
        { status: 'completed', completed_at: now, updated_at: now },
        sidePin(row, standing),
    );
    await actOf(contractId, orgId, userId, standing, 'received');
    // The confirmation is no longer owed (named to the confirmer); the seller side is told.
    await noticeCompleted(row, { userId, organizationId: orgId });
    return { stages: received };
}

/**
 * The org side retries a stage's line that was not written, posting once. Refused on a contract cancelled from delivered
 * or an unwound stage (MONEY_UNWOUND: a withdrawn line frees its source pair); a cancel in progress leaves its delivered
 * stages standing with their payment, so their lines can still be posted. A member side is told only org sellers may.
 */
export async function retryStageMoney(contractId: string, stageId: unknown, userId: number, orgId: string): Promise<StageMoney> {
    const { row, standing } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (!standing.asOrg) throw marketplaceRefusal(orgId, 'NOT_FOR_ORG', { contractId });
    if (isUnwinding(row)) throw marketplaceRefusal(orgId, 'MONEY_UNWOUND', { contractId });
    const stage = await stageOf(contractId, stageId, orgId);
    if (stage.unwound_at != null) throw marketplaceRefusal(orgId, 'MONEY_UNWOUND', { contractId, stageId: stage.id });
    const money = await retryStageLine(contractId, stage, standing.side, userId, orgId);
    // A cancel from delivered landing while the retry wrote: the line is taken back with its stage (unwind.ts).
    if (money.state === 'written') await unwindIfCancelled(orgId, contractId, stage.id, userId);
    return money;
}

/**
 * Cancel a contract, either side, from proposed, accepted, in progress or delivered. The reason (1 to 250
 * once trimmed) is the member's words on the contract, never a note.
 *   - proposed: nothing was held; accepted: the reservation is freed;
 *   - in progress: every delivered stage stands, its stock movement and its line with it; the rest is released;
 *   - delivered (before the buyer confirms): every stage is taken back on the canceller's own books (unwind.ts): its
 *     movement reversed, its line answered in fixed words; each says unwound or why it waits.
 * Nothing is deleted and nothing is confirmed.
 */
const CANCELLABLE_STATUSES = ['proposed', 'accepted', 'in_progress', 'delivered'];

/** The most a cancel reason says (the other side reads it on the contract). */
const CANCEL_REASON_MAX = 250;

/** What a cancel answers: the outcome it had, and each delivered stage's unwinding (only on a cancel from delivered). */
export interface CancelResult {
    outcome: CancelOutcome;
    stages: StageUnwinding[];
}

export async function cancelMarketplaceContract(contractId: string, userId: number, orgId: string, reason?: string): Promise<CancelResult> {
    if (!orgId) throw new Error('cancelMarketplaceContract: orgId is required');
    // A cancel says why, 1 to 250 characters once trimmed; asked before anything is read.
    const why = typeof reason === 'string' ? reason.trim().slice(0, CANCEL_REASON_MAX) : '';
    if (!why) throw marketplaceRefusal(orgId, 'CANCEL_NEEDS_REASON', { contractId });
    const { row, standing } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (!CANCELLABLE_STATUSES.includes(row.status)) throw marketplaceRefusal(orgId, 'NOT_CANCELLABLE', { contractId });

    const now = new Date().toISOString();
    // Cancel had NO status predicate at all, so it could cancel a completed
    // contract, and two concurrent cancels both reached releaseListingStock —
    // returning the units to the listing twice and letting it over-sell.
    //
    // PIN THE CAS TO THE STATUS WE READ, not to the whole cancellable set. Both
    // compensations below are CHOSEN by the prior state — 'proposed' reserved
    // nothing so releases nothing, 'delivered' already fired the warehouse movement
    // so needs the reversal — and row.status is exactly the stale value the CAS
    // exists to distrust. Widened to CANCELLABLE_STATUSES, a cancel that read
    // 'proposed' could commit against an 'accepted' row and skip
    // releaseListingStock, leaking quantity_claimed for the life of the listing; a
    // cancel that read 'accepted' could commit against 'delivered', release the
    // stock and skip the compensating reversal, leaving the warehouse movement
    // uncompensated. Pinned, the loser of either race gets the existing
    // refresh-and-retry error and re-reads the true state.
    const movedFrom = (await transitionContract(contractId, [row.status], {
        status: 'cancelled',
        cancelled_at: now,
        cancel_reason: why,
        updated_at: now,
    }));
    await actOf(contractId, orgId, userId, standing, 'cancelled');
    // The offer and the confirmation stop being owed in their orgs; the other side is told, never the reason.
    await noticeCancelled(row, { userId, organizationId: orgId }, standing.side);
    if (movedFrom === null) {
        // Unreachable while the from-set above has exactly one element, and that is
        // the point: transitionContract only knows the from-state when the caller
        // pins it. If a future edit widens that array, the compensations below would
        // silently go back to reading the stale row.status this fix removed — so say
        // so loudly rather than degrading in silence.
        log.error('cancel CAS returned no from-state; the from-set must stay pinned to one status', { contractId, organizationId: orgId });
    }
    const from = movedFrom ?? row.status;
    const outcome = cancelOutcomeOf(from)?.outcome ?? 'release';

    // The reservation, freed past proposed. In progress, a delivered stage's units were sold and stay claimed: only the
    // rest is released, counted from the stages read AFTER the CAS (a delivery after it is refused, 036's lock).
    if (from !== 'proposed' && row.listing_id && row.kind === 'item' && row.quantity) {
        let release = row.quantity;
        if (from === 'in_progress') {
            const delivered = (await contractStages(contractId))
                .filter((s) => s.delivered_at != null)
                .reduce((n, s) => n + Number(s.quantity ?? 0), 0);
            release = Math.max(0, row.quantity - delivered);
        }
        if (release > 0) await releaseListingStock(row.listing_id, release, row.listing_org_id);
    }

    // Cancelled once every stage was delivered: each stage is taken back on this org's own books, stock and money.
    const stages = from === 'delivered' ? await unwindDeliveredStages(orgId, contractId, userId) : [];

    // The stock line is the listing org's (snapshotted from its listing at accept): its id goes to that org's streams alone,
    // never to the other side's, whose warehouse a cancel does not touch.
    if (row.warehouse_stock_id && row.kind === 'item' && row.quantity && row.listing_org_id) {
        broadcastToOrg(row.listing_org_id, 'warehouse:stock_update', { stockId: row.warehouse_stock_id });
    }
    return { outcome, stages };
}

/** Post a 1-5 star rating on a completed contract. One rating per user per contract. */
export async function rateMarketplaceContract(contractId: string, stars: number, feedback: string | null, userId: number, orgId: string): Promise<void> {
    const { row, standing } = await loadContractWithPartyCheck(contractId, userId, orgId);
    if (row.status !== 'completed') throw new Error('Ratings are only allowed on completed contracts.');
    const starsInt = Math.max(1, Math.min(5, Math.round(stars)));

    // One rating per side (036 UNIQUE (contract_id, rater_role)): an org side rates once, by whichever holder answers for
    // it. The rated side is the other one: its member, or its org (rated as the org).
    const rated = otherSideOf(row, standing.side);
    const { error } = await supabase.from('marketplace_ratings').insert({
        contract_id: contractId,
        rater_id: userId,
        ratee_id: rated.isOrg ? null : rated.memberId,
        ratee_org_id: rated.isOrg ? rated.orgId : null,
        rater_role: standing.side,
        stars: starsInt,
        feedback: (feedback || '').trim().slice(0, 500) || null,
    });
    if (error && (error.code === '23505')) {
        // Unique violation — this side already rated this contract.
        throw new Error('You have already rated this contract.');
    }
    handleSupabaseError({ error, message: 'Failed to submit rating' });
    await actOf(contractId, orgId, userId, standing, 'rated');
    // The rated side is told (never the stars or the words).
    await noticeRated(row, { userId, organizationId: orgId }, standing.side);
}

// ---------------------------------------------------------------------------
// Reports (moderation queue for platform admin)
// ---------------------------------------------------------------------------

/** 056's index: one waiting report per member per listing. */
export const ONE_REPORT_INDEX = 'marketplace_reports_one_waiting_per_member';
const isOneReportViolation = (e: { code?: string; message?: string; details?: string }): boolean =>
    e.code === '23505' && `${e.message ?? ''} ${e.details ?? ''}`.includes(ONE_REPORT_INDEX);

const VALID_REPORT_CATEGORIES = ['scam', 'spam', 'offensive', 'misleading', 'price_manipulation', 'rmt_violation', 'other'];

export async function createMarketplaceReport(input: {
    listingId?: string | null;
    contractId?: string | null;
    reasonCategory: string;
    details?: string | null;
}, reporterId: number, reporterOrgId: string): Promise<{ id: number; queue: string; listingOrgId: string | null }> {
    if (!reporterOrgId) throw new Error('createMarketplaceReport: reporterOrgId is required');
    if (!input.listingId && !input.contractId) throw new Error('Report must target a listing or contract.');
    if (!VALID_REPORT_CATEGORIES.includes(input.reasonCategory)) throw new Error('Invalid report category.');

    // Enforce that the reporter can actually see the target (prevents drive-by reporting of hidden content). A listing
    // report names the listing's org (036: required, and the org pair onto the listing), so that org's delete takes the
    // report with it; the queue is the reporter's scope (an org's own listing to its desk, else the platform). A contract
    // report (no listing) names its contract's listing org, as 036's backfill does (its party guard refuses any other),
    // and goes to that org's desk only when both sides are in it too. The contract is used only when the reporter's org is
    // one of its sides.
    let listingOrgId: string | null = null;
    let contractOrgIds: (string | null)[] | undefined;
    // The listing is resolved the listing read's way (reads/listing.ts visibleListing), as propose resolves it, so Report
    // works on exactly the listings the page shows (a platform listing reaching us through its org's allied-trade grant
    // included, which v15's getMarketplaceListing refused while our Trade beyond was off).
    if (input.listingId) {
        const seen = await visibleListing(reporterOrgId, input.listingId);
        listingOrgId = seen.row.organization_id;
    }
    if (input.contractId) {
        const { data: contractRow } = await supabase.from('marketplace_contracts')
            .select('listing_org_id, seller_org_id, buyer_org_id')
            .eq('id', input.contractId)
            .maybeSingle();
        const contract = contractRow as Pick<Tables<'marketplace_contracts'>, 'listing_org_id' | 'seller_org_id' | 'buyer_org_id'> | null;
        if (!contract || (contract.seller_org_id !== reporterOrgId && contract.buyer_org_id !== reporterOrgId)) {
            throw new Error('Contract not found or not visible to you.');
        }
        if (!input.listingId) {
            listingOrgId = contract.listing_org_id;
            contractOrgIds = [contract.seller_org_id, contract.buyer_org_id];
        }
    }

    // The new row is handed back (its id and desk), so lib/db/marketplace/moderation.ts owes the org's own desk a report
    // that reached it.
    const { data, error } = await supabase.from('marketplace_reports').insert({
        listing_id: input.listingId || null,
        listing_org_id: listingOrgId,
        queue: reportQueueFor({ reporterOrgId, listingOrgId, contractOrgIds }),
        contract_id: input.contractId || null,
        reporter_id: reporterId,
        reporter_org_id: reporterOrgId,
        reason_category: input.reasonCategory,
        details: (input.details || '').trim().slice(0, 1000) || null,
    }).select('id, queue, listing_org_id').single();
    // 056: a member's second waiting report on one listing is refused by its unique index (race-safe: two at once cannot
    // both land), answered in words, never the raw Postgres error.
    if (error && isOneReportViolation(error)) throw marketplaceRefusal(reporterOrgId, 'ALREADY_REPORTED', { listingId: input.listingId ?? null, userId: reporterId });
    handleSupabaseError({ error, message: 'Failed to submit report' });
    const row = data as { id: number; queue: string; listing_org_id: string | null } | null;
    if (!row) throw new Error('Failed to submit report');
    return { id: row.id, queue: row.queue, listingOrgId: row.listing_org_id };
}

// The platform's queue, its decisions in words and its contract read: lib/db/marketplace/moderation.ts.

// ---------------------------------------------------------------------------
// Mappers + type re-export stub for consumers that import from here
// ---------------------------------------------------------------------------

export { toMarketplaceListing, toMarketplaceCategory, toMarketplaceContract, toMarketplaceRating };
