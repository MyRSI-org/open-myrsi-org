// =============================================================================
// The org's own listings
// =============================================================================
// An org listing is the org's (036 by_org): no member is its seller, the member who listed it is recorded beside it
// (listed_by_id), and it pays into one of the org's treasury accounts. Its owner columns are built from the session and
// the permission here, never read from a payload: by_org is true, seller_id is null, listed_by_id is the acting member,
// organization_id is the acting member's org. Every other column comes from an explicit allowlist below, each value
// checked.
//
// Who may: any holder of marketplace:sell_as_org in THIS org (./sides.ts mayActForOrg: through userHoldsPermission, never
// a role name, never a Client by role id), while the org sells as itself (Admin › Modules, org selling). A member without
// the permission is told "Only people who sell for the org can do that." when there is nothing to confirm (a new listing);
// on an existing listing's private surface they get the ONE 404 a missing listing gets. A stock link is the org's to make
// and needs warehouse:manage (the link gate kept, 1e rule 04; the stock in this org, Warehouse on, a buy listing's
// delivery place live, a sell listing offering at most on hand less reserved less the line's level. An armoury line is the
// org's to sell under qm:manage (./sources.ts: the line in this org first, a sale from a live line, Quartermaster on, at
// most on hand less held less the item's level). A build is the org's to sell to order under blueprint:manage
// (./sources.ts: the blueprint in this org first, a sale of an item, Blueprints on, the blueprint offered for crafting,
// its lead time and capacity stated). The place is a catalogue key (platform_locations). The suspension gate is the
// action's.

import { supabase, handleSupabaseError, hasFeature } from '../common.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { assertListableAboveLevel, assertWarehouseOnForListing, assertArmouryListableAboveLevel, assertArmouryOnForListing } from '../stockLevels.js';
import {
    assertArmouryLinkable, assertBlueprintLinkable, assertBuildListable, buildTermsOf, namesBuildTerms, WORKSHOP_LINK_WORDS,
} from './sources.js';
import { SecurityDenial } from '../../errors.js';
import { log as baseLog } from '../../log.js';
import { supplyQuantityProblem } from '../../logistics/rules.js';
import { BadRequest } from '../../../api/actions/badRequest.js';
import { listingSource, BUILD_QUANTITY_MAX } from '../../marketplace.js';
import {
    MAX_TITLE_LEN, MAX_DESC_LEN, clampText, clampTags, normalizeUecAmount, buildConsiderationRows,
    validateWarehouseStockBelongsToOrg, assertMayLinkWarehouseStock, assertBuyDeliveryPlaceLive,
} from '../marketplace.js';
import { mayActForOrg, orgSellingOn, orgAccountFor, marketplaceRefusal, recordGone, listingExpiryOf as expiryOf, assertReopenEndsAhead, expiryMoves } from './sides.js';
import { oweListingOffersAgain, resolveListingOffers } from './notices.js';
import type { MarketplaceConsiderationInput } from '../../../types.js';

const log = baseLog.child({ module: 'db.marketplace.orgListings' });

/** The acting member, as the dispatcher forces and injects them (never the payload's). */
export interface OrgListingActor {
    organizationId: string;
    userId: number;
    /** The dispatcher-injected resolved set: drives the warehouse link gate only. */
    permissions?: readonly string[] | null;
}

/** What a client may say about an org listing. Everything else on the payload is ignored. */
export interface OrgListingInput {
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
    /** A build's terms, only beside a blueprint. */
    leadTimeDays?: unknown;
    buildCapacity?: unknown;
    buyerSuppliesNote?: unknown;
    accountId?: unknown;
    status?: unknown;
    considerations?: unknown;
}

const KINDS = ['item', 'service'] as const;
const LISTING_TYPES = ['sell', 'buy', 'offer', 'request'] as const;
const PRICE_TYPES = ['fixed', 'negotiable', 'per_unit', 'hourly'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const oneOf = <T extends string>(values: readonly T[], v: unknown): T | null =>
    typeof v === 'string' && (values as readonly string[]).includes(v) ? v as T : null;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function idOrNull(v: unknown, what: string): number | null {
    if (v === undefined || v === null) return null;
    if (!isId(v)) throw new Error(`${what} is not valid.`);
    return v;
}

function quantityFor(kind: 'item' | 'service', v: unknown): number | null {
    if (kind === 'service') {
        if (v !== undefined && v !== null) throw new Error('Service listings cannot have a quantity.');
        return null;
    }
    if (!isId(v)) throw new Error('Item listings require a positive quantity.');
    const wrong = supplyQuantityProblem(v);
    if (wrong) throw new BadRequest(wrong);
    return v;
}

/** A listing is for the org, and for nobody beyond it. */
function visibilityFor(v: unknown): 'internal' {
    if (v !== undefined && v !== null && v !== 'internal') throw new BadRequest('Listings here are for this org.');
    return 'internal';
}

/** The account the listing pays into (./sides.ts, shared with an offer made for the org). */
const accountFor = orgAccountFor;

/** A catalogue place (platform_locations: the platform's own list, no org). Absent is none; unknown is refused in words. */
async function placeKeyOf(raw: unknown): Promise<number | null> {
    if (raw === undefined || raw === null) return null;
    if (!isId(raw)) throw new Error('That place is not in the catalogue.');
    const { data, error } = await supabase.from('platform_locations').select('id').eq('id', raw).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate the place' });
    if (!data) throw new Error('That place is not in the catalogue.');
    return raw;
}

/**
 * The org's stock behind a new link: in this org first (a foreign id is refused as cross-org, before the permission is
 * consulted), then warehouse:manage, a buy listing's delivery place live, Warehouse on, and a sell listing within on
 * hand less reserved less the line's level.
 */
async function assertStockLinkable(actor: OrgListingActor, stockId: number, listingType: string, quantity: number | null): Promise<void> {
    const placeId = await validateWarehouseStockBelongsToOrg(stockId, actor.organizationId);
    assertMayLinkWarehouseStock(permissionSatisfied(actor.permissions ?? [], 'warehouse:manage'), actor.organizationId, stockId);
    await assertBuyDeliveryPlaceLive(listingType, actor.organizationId, placeId);
    await assertWarehouseOnForListing(actor.organizationId);
    if (listingType === 'sell' && quantity != null) await assertListableAboveLevel(actor.organizationId, stockId, quantity);
}

/** The one source a payload names: org stock, an armoury line or a blueprint. */
function sourceLinkOf(input: OrgListingInput): { stockId: number | null; armouryId: number | null; blueprintId: number | null } {
    const source = listingSource({
        warehouseStockId: idOrNull(input.warehouseStockId, 'The stock'),
        qmInventoryId: idOrNull(input.qmInventoryId, 'The armoury line'),
        blueprintId: idOrNull(input.blueprintId, 'The blueprint'),
    });
    const none = { stockId: null, armouryId: null, blueprintId: null };
    if (source === 'stock') return { ...none, stockId: input.warehouseStockId as number };
    if (source === 'armoury') return { ...none, armouryId: input.qmInventoryId as number };
    if (source === 'build') return { ...none, blueprintId: input.blueprintId as number };
    return none;
}

/** A build's terms named with no build to carry them (a null clears nothing that is there): refused in words. */
function assertNoTermsWithoutBuild(input: OrgListingInput): void {
    if ((input.leadTimeDays ?? null) !== null || (input.buildCapacity ?? null) !== null || (input.buyerSuppliesNote ?? null) !== null) {
        throw new Error(WORKSHOP_LINK_WORDS.TERMS_NEED_A_BUILD);
    }
}
/** 036 marketplace_listings_one_source: at most one of the stock, the armoury line and the build. */
const ONE_SOURCE = 'A listing sells from one source: the stock, the armoury or a build. Drop the other first.';

function assertActorShape(actor: OrgListingActor, fn: string): void {
    if (!actor?.organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!isId(actor.userId)) throw new Error(`${fn}: userId is required`);
}

/**
 * List as the org (create_org_listing). Refused, before anything is written: NOT_FOR_ORG without the permission,
 * ORG_SELLING_OFF while the org does not sell as itself, NEEDS_ACCOUNT without an active account of the org's, and every
 * client-supplied key (account, place, stock) checked first.
 */
export async function createOrgListing(input: OrgListingInput, actor: OrgListingActor): Promise<{ id: string }> {
    assertActorShape(actor, 'createOrgListing');
    const organizationId = actor.organizationId;
    if (!(await mayActForOrg(organizationId, actor.userId))) {
        throw marketplaceRefusal(organizationId, 'NOT_FOR_ORG', { userId: actor.userId });
    }
    if (!(await orgSellingOn(organizationId))) throw marketplaceRefusal(organizationId, 'ORG_SELLING_OFF', { userId: actor.userId });

    const kind = oneOf(KINDS, input.kind);
    if (!kind) throw new Error('A listing is an item or a service.');
    const listingType = oneOf(LISTING_TYPES, input.listingType);
    if (!listingType) throw new Error('A listing is selling, buying, offering or requesting.');
    const title = clampText(input.title, MAX_TITLE_LEN);
    if (!title) throw new Error('A listing needs a title.');
    const quantity = quantityFor(kind, input.quantity);
    const priceUec = normalizeUecAmount(input.priceUec == null ? null : input.priceUec as number);
    const priceType = input.priceType === undefined || input.priceType === null ? 'fixed' : oneOf(PRICE_TYPES, input.priceType);
    if (!priceType) throw new Error('That is not a price type.');
    const categoryId = idOrNull(input.categoryId, 'The category');
    const expiresAt = expiryOf(input.expiresAt);

    const accountId = await accountFor(organizationId, input.accountId, { userId: actor.userId });
    const placeId = await placeKeyOf(input.placeId);
    const { stockId, armouryId, blueprintId } = sourceLinkOf(input);
    if (stockId !== null) {
        if (kind !== 'item') throw new Error('Only an item listing sells or buys stock.');
        await assertStockLinkable(actor, stockId, listingType, quantity);
    }
    if (armouryId !== null) {
        if (kind !== 'item') throw new Error('Only an item listing sells or buys stock.');
        await assertArmouryLinkable(actor, armouryId, listingType, quantity);
    }
    // A build, sold to order (./sources.ts), with its lead time and capacity; its terms only beside it.
    let terms: { leadTimeDays: number | null; buildCapacity: number | null; buyerSuppliesNote: string | null } = { leadTimeDays: null, buildCapacity: null, buyerSuppliesNote: null };
    if (blueprintId !== null) {
        await assertBlueprintLinkable(actor, blueprintId, listingType, kind, quantity);
        terms = buildTermsOf(input, null);
    } else {
        assertNoTermsWithoutBuild(input);
    }
    const visibility = visibilityFor(input.visibility);
    const barterOn = await hasFeature(organizationId, 'marketplace.barter_enabled');
    const considerationRows = barterOn ? await buildConsiderationRows(input.considerations as MarketplaceConsiderationInput[] | undefined) : [];

    const row = {
        organization_id: organizationId,
        seller_id: null,
        by_org: true,
        listed_by_id: actor.userId,
        account_id: accountId,
        kind,
        listing_type: listingType,
        category_id: categoryId,
        title,
        description: clampText(input.description, MAX_DESC_LEN),
        quantity,
        quantity_claimed: 0,
        price_uec: priceUec,
        price_type: priceType,
        location: null,
        platform_location_id: placeId,
        tags: clampTags(input.tags),
        visibility,
        status: 'active',
        expires_at: expiresAt,
        warehouse_stock_id: stockId,
        qm_inventory_id: armouryId,
        blueprint_id: blueprintId,
        lead_time_days: terms.leadTimeDays,
        build_capacity: terms.buildCapacity,
        buyer_supplies_note: terms.buyerSuppliesNote,
    };
    const { data: raw, error } = await supabase.from('marketplace_listings').insert(row).select('id').single();
    handleSupabaseError({ error, message: 'Failed to create listing' });
    const listingId = (raw as { id: string }).id;

    if (considerationRows.length > 0) {
        const { error: cErr } = await supabase.from('marketplace_listing_considerations')
            .insert(considerationRows.map((r) => ({ ...r, listing_id: listingId })));
        if (cErr) {
            const { error: rbErr } = await supabase.from('marketplace_listings').delete()
                .eq('id', listingId).eq('organization_id', organizationId);
            if (rbErr) log.error('org listing create rollback failed; orphaned listing', { listingId, organizationId });
            handleSupabaseError({ error: cErr, message: 'Failed to save barter items' });
        }
    }
    // The answer is the new listing's id; List something reads only `id` and opens the listing through its own read.
    return { id: listingId };
}

/** What update_org_listing writes, each from its own checked field. */
interface OrgListingUpdates {
    title?: string;
    description?: string | null;
    category_id?: number | null;
    quantity?: number | null;
    price_uec?: number | null;
    price_type?: string;
    platform_location_id?: number | null;
    tags?: string[];
    visibility?: string;
    expires_at?: string | null;
    /** Cleared when the end date moves, so the clock warns of the new one. */
    expiry_warned_at?: null;
    status?: string;
    account_id?: number;
    warehouse_stock_id?: number | null;
    qm_inventory_id?: number | null;
    blueprint_id?: number | null;
    lead_time_days?: number | null;
    build_capacity?: number | null;
    buyer_supplies_note?: string | null;
    updated_at?: string;
}

interface OrgListingRow {
    id: string;
    kind: string;
    listing_type: string;
    status: string;
    quantity: number | null;
    warehouse_stock_id: number | null;
    qm_inventory_id: number | null;
    blueprint_id?: number | null;
    lead_time_days?: number | null;
    build_capacity?: number | null;
    buyer_supplies_note?: string | null;
    moderation_closed_at: string | null;
    expires_at?: string | null;
}

/**
 * Edit an org listing (update_org_listing): any holder in the org, the status included (on sale or closed). A listing
 * that is missing, another org's, a member's, or one the caller may not answer for is the ONE 404. Putting it back on
 * sale needs the org selling as itself, never undoes a moderator's close, and runs the stock checks a link runs. A
 * link can be dropped always, kept as it is, or changed under the link rules; the account and the place are checked as
 * at create.
 */
export async function updateOrgListing(listingId: string, patch: OrgListingInput, actor: OrgListingActor): Promise<void> {
    assertActorShape(actor, 'updateOrgListing');
    const organizationId = actor.organizationId;
    if (typeof listingId !== 'string' || !UUID_RE.test(listingId)) throw recordGone(organizationId, { listingId: null });
    const { data, error } = await supabase.from('marketplace_listings')
        .select('id, kind, listing_type, status, quantity, warehouse_stock_id, qm_inventory_id, blueprint_id, lead_time_days, build_capacity, buyer_supplies_note, moderation_closed_at, expires_at')
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .eq('by_org', true)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    const current = data as OrgListingRow | null;
    if (!current || !(await mayActForOrg(organizationId, actor.userId))) throw recordGone(organizationId, { listingId });
    const fields = { listingId, userId: actor.userId };

    const updates: OrgListingUpdates = {};
    const kind = current.kind === 'service' ? 'service' : 'item';
    if (patch.title !== undefined) {
        const title = clampText(patch.title, MAX_TITLE_LEN);
        if (!title) throw new Error('A listing needs a title.');
        updates.title = title;
    }
    if (patch.description !== undefined) updates.description = clampText(patch.description, MAX_DESC_LEN);
    if (patch.categoryId !== undefined) updates.category_id = idOrNull(patch.categoryId, 'The category');
    if (patch.quantity !== undefined) updates.quantity = quantityFor(kind, patch.quantity);
    if (patch.priceUec !== undefined) updates.price_uec = normalizeUecAmount(patch.priceUec == null ? null : patch.priceUec as number);
    if (patch.priceType !== undefined) {
        const priceType = oneOf(PRICE_TYPES, patch.priceType);
        if (!priceType) throw new Error('That is not a price type.');
        updates.price_type = priceType;
    }
    if (patch.tags !== undefined) updates.tags = clampTags(patch.tags);
    if (patch.visibility !== undefined) updates.visibility = visibilityFor(patch.visibility);
    if (patch.expiresAt !== undefined) {
        updates.expires_at = expiryOf(patch.expiresAt);
        // A moved end date is warned of again (the row read above is the one compared).
        if (await expiryMoves(organizationId, listingId, updates.expires_at, current.expires_at ?? null)) updates.expiry_warned_at = null;
    }
    if (patch.accountId !== undefined) {
        if (patch.accountId === null) throw marketplaceRefusal(organizationId, 'NEEDS_ACCOUNT', fields);
        updates.account_id = await accountFor(organizationId, patch.accountId, fields);
    }
    if (patch.placeId !== undefined) updates.platform_location_id = await placeKeyOf(patch.placeId);

    let stockId = current.warehouse_stock_id;
    if (patch.warehouseStockId !== undefined) {
        const next = idOrNull(patch.warehouseStockId, 'The stock');
        // Dropping the link only ever removes a capability; re-sending the link it has grants nothing.
        if (next !== null && next !== current.warehouse_stock_id) {
            if (kind !== 'item') throw new Error('Only an item listing sells or buys stock.');
            await assertStockLinkable(actor, next, current.listing_type, updates.quantity !== undefined ? updates.quantity : current.quantity);
        }
        updates.warehouse_stock_id = next;
        stockId = next;
    }
    // The armoury line, under the same rules as a stock link (./sources.ts); another org's line is refused before
    // anything is written.
    let armouryId = current.qm_inventory_id ?? null;
    if (patch.qmInventoryId !== undefined) {
        const next = idOrNull(patch.qmInventoryId, 'The armoury line');
        if (next !== null && next !== armouryId) {
            if (kind !== 'item') throw new Error('Only an item listing sells or buys stock.');
            await assertArmouryLinkable(actor, next, current.listing_type, updates.quantity !== undefined ? updates.quantity : current.quantity);
        }
        updates.qm_inventory_id = next;
        armouryId = next;
    }
    // The build, under the same order (./sources.ts): another org's blueprint is refused before anything is written.
    let blueprintId = current.blueprint_id ?? null;
    if (patch.blueprintId !== undefined) {
        const next = idOrNull(patch.blueprintId, 'The blueprint');
        if (next !== null && next !== blueprintId) {
            await assertBlueprintLinkable(actor, next, current.listing_type, kind, updates.quantity !== undefined ? updates.quantity : current.quantity);
        }
        updates.blueprint_id = next;
        blueprintId = next;
    }
    if ([stockId, armouryId, blueprintId].filter((id) => id !== null).length > 1) throw new Error(ONE_SOURCE);
    const blueprintChanged = blueprintId !== (current.blueprint_id ?? null);
    if (blueprintId !== null) {
        if (blueprintChanged || namesBuildTerms(patch)) {
            const terms = buildTermsOf(patch, {
                leadTimeDays: current.lead_time_days ?? undefined,
                buildCapacity: current.build_capacity ?? undefined,
                buyerSuppliesNote: current.buyer_supplies_note ?? null,
            });
            // On the same build only the terms named are written: two edits crossing never put back what the other changed.
            if (blueprintChanged || patch.leadTimeDays !== undefined) updates.lead_time_days = terms.leadTimeDays;
            if (blueprintChanged || patch.buildCapacity !== undefined) updates.build_capacity = terms.buildCapacity;
            if (blueprintChanged || patch.buyerSuppliesNote !== undefined) updates.buyer_supplies_note = terms.buyerSuppliesNote;
        }
    } else {
        assertNoTermsWithoutBuild(patch);
        // The build dropped: its terms go with it (036 marketplace_listings_build_terms).
        if (blueprintChanged) Object.assign(updates, { lead_time_days: null, build_capacity: null, buyer_supplies_note: null });
    }
    const quantity = updates.quantity !== undefined ? updates.quantity : current.quantity;
    const linkChanged = stockId !== current.warehouse_stock_id;
    const armouryChanged = armouryId !== (current.qm_inventory_id ?? null);
    // A linked sell listing whose quantity changes still offers at most what it may (a new link was checked above).
    if (!linkChanged && patch.quantity !== undefined && stockId !== null && current.listing_type === 'sell' && quantity !== null) {
        await assertListableAboveLevel(organizationId, stockId, quantity);
    }
    if (!armouryChanged && patch.quantity !== undefined && armouryId !== null && current.listing_type === 'sell' && quantity !== null) {
        await assertArmouryListableAboveLevel(organizationId, armouryId, quantity);
    }
    if (!blueprintChanged && patch.quantity !== undefined && blueprintId !== null && quantity !== null && quantity > BUILD_QUANTITY_MAX) {
        throw new Error(WORKSHOP_LINK_WORDS.TOO_MANY);
    }

    if (patch.status !== undefined) {
        const status = patch.status === 'active' || patch.status === 'closed' ? patch.status : null;
        if (!status) throw new Error('A listing is put on sale or closed.');
        if (status === 'active' && current.status !== 'active') {
            if (current.moderation_closed_at) {
                throw new SecurityDenial('This listing was closed by a moderator and cannot be reopened.', {
                    auditEvent: 'authz.denied',
                    fields: { organizationId, listingId },
                });
            }
            if (!(await orgSellingOn(organizationId))) throw marketplaceRefusal(organizationId, 'ORG_SELLING_OFF', fields);
            // Back on sale ends ahead or never: the patch's end date, else the one it has, already past is refused in words.
            assertReopenEndsAhead(organizationId, updates.expires_at !== undefined ? updates.expires_at : current.expires_at, fields);
            if (stockId !== null && !linkChanged) {
                if (current.listing_type === 'sell' && quantity !== null) await assertListableAboveLevel(organizationId, stockId, quantity);
                else await assertWarehouseOnForListing(organizationId);
            }
            // Back on sale (an era paused it, or a holder closed it) only within what the armoury can spare now.
            if (armouryId !== null && !armouryChanged) {
                if (current.listing_type === 'sell' && quantity !== null) await assertArmouryListableAboveLevel(organizationId, armouryId, quantity);
                else await assertArmouryOnForListing(organizationId);
            }
            // A build goes back on sale only while Blueprints is on and its blueprint is still offered.
            if (blueprintId !== null && !blueprintChanged) await assertBuildListable(organizationId, blueprintId);
        }
        updates.status = status;
    }
    updates.updated_at = new Date().toISOString();

    const { data: written, error: writeErr } = await supabase.from('marketplace_listings').update(updates)
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .eq('by_org', true)
        .select('id');
    handleSupabaseError({ error: writeErr, message: 'Failed to update listing' });
    if (!written || (written as unknown[]).length === 0) throw recordGone(organizationId, { listingId });
    // Closed by a holder, the listing's open offers stop being owed (notices.ts).
    if (updates.status === 'closed') await resolveListingOffers(organizationId, listingId, 'listing_closed');
    // Back on sale after a close: the offers still proposed on it are owed again.
    else if (updates.status === 'active' && current.status !== 'active') await oweListingOffersAgain(organizationId, listingId);

    // The advertised barter legs, replaced insert-before-delete (a failed insert leaves the old bundle), when barter is on.
    if (patch.considerations !== undefined && await hasFeature(organizationId, 'marketplace.barter_enabled')) {
        const rows = await buildConsiderationRows(patch.considerations as MarketplaceConsiderationInput[] | undefined);
        // A bundle holds at most 10 legs (buildConsiderationRows); a replace briefly doubles it. Far above either.
        const { data: oldRows, error: oldErr } = await supabase.from('marketplace_listing_considerations')
            .select('id')
            .eq('listing_id', listingId)
            .order('id', { ascending: true })
            .limit(100);
        handleSupabaseError({ error: oldErr, message: 'Failed to load barter items' });
        const oldIds = ((oldRows ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (rows.length > 0) {
            const { error: cErr } = await supabase.from('marketplace_listing_considerations')
                .insert(rows.map((r) => ({ ...r, listing_id: listingId })));
            handleSupabaseError({ error: cErr, message: 'Failed to save barter items' });
        }
        if (oldIds.length > 0) {
            const { error: dErr } = await supabase.from('marketplace_listing_considerations').delete()
                .eq('listing_id', listingId).in('id', oldIds);
            if (dErr) log.warn('org listing barter replace: stale legs not cleaned up', { listingId, organizationId });
        }
    }
}
