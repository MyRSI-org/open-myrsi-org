import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { toQmCatalogItem, toQmInventoryItem, toQmIssuance, toQmPlatformItem, toQmPlatformCategory } from './mappers.js';
import { listActivePlaces, getPlace, assertPlaceLive } from './places.js';
import { SecurityDenial, RenderableDenial, refusedDenial } from '../errors.js';
import { assertWroteRow, auditId, recordGoneDenial } from './recordGone.js';
import { assertPlatformWroteRow } from './platformRecordGone.js';
import { countExactly, readExactly } from './exactReads.js';
import { checkedCount, usesByEntry, wholeCatalogue } from './catalogueCounts.js';
import { readKeyset, descending, idKey, KeysetReadFailed, type KeysetPageAnswer } from './keysetRead.js';
import { scalarMediaForStorage, signScalarMedia, signScalarMediaOne } from '../orgMediaScalar.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import { requireUuid, sanitizeOrSearchTerm, escapeLikePattern, listSearchOf } from '../pgrest.js';
import { STOCK_SEARCH_READ_MAX, stockItemsOf, stockSearchRows, type StockItem, type StockLine } from '../logistics/stockItems.js';
import { provenanceCsvRow } from '../provenance.js';
import { log as baseLog } from '../log.js';
import { moveNames } from '../listJoins.js';
import { csvDocument } from '../csv.js';
import {
    fetchUexCategories,
    fetchUexItemsForCategory,
    fetchUexItemAttributesForCategory,
    mapUexItemToQmRow,
} from './uex.js';
import type { UexCategory } from './uex.js';
import { HELD_FOR_BUYER } from '../marketplace.js';
import { NOT_ENOUGH_ON_HAND, QM_ISSUANCE_NOTES_MAX, QM_OPEN_ASKS_MAX, QM_WITHDRAWN_REASON, dueBackOf, notesOf, notesProblem } from '../logistics/rules.js';
import { listMetaOf } from '../listMeta.js';
import { assertStockChange, throwIfLineFull } from './stockLine.js';
import { withShortLease } from './shortLease.js';
import { createHash } from 'node:crypto';
import {
    HISTORY_MATCH_MAX, afterHistoryCursor, historyPageSize, idsMatching, likeOf, matchArms, membersMatching, nextHistoryCursor, type HistoryCursor,
} from './historyPage.js';
import type {
    ListMeta,
    QmCatalogItem,
    QmLocation,
    QmInventoryItem,
    QmIssuance,
    QmCatalogCategory,
    QmCondition,
    QmOverview,
    QmOverdueList,
    QmPlatformItem,
    QmPlatformItemWithUsage,
    QmPlatformCategory,
} from '../../types.js';

const log = baseLog.child({ module: 'db.quartermaster' });

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

// Explicit column lists per consumer mapper (no wildcard selects). Reused across
// list/search/insert/update so the minimal set lives in one place.
const CATALOG_COLS = 'id, organization_id, slug, name, category, subcategory, attributes, source, thumbnail_url, wiki_url, size_label, company_name, quality, is_vehicle_item, game_version, color, created_at, updated_at';

// A catalog picture of ours is stored as its key and signed for each read behind qm:view (lib/orgMediaScalar.ts); a
// platform row's address, or an older upload's public address, passes through.
const catalogPicture = { pick: (c: QmCatalogItem) => c.thumbnailUrl, put: (c: QmCatalogItem, thumbnailUrl: string | null): QmCatalogItem => ({ ...c, thumbnailUrl }) };
const signCatalogPictures = (org: string, items: QmCatalogItem[]) => signScalarMedia(org, 'quartermaster', items, catalogPicture.pick, catalogPicture.put);
const signCatalogPicture = (org: string, item: QmCatalogItem) => signScalarMediaOne(org, 'quartermaster', item, catalogPicture.pick, catalogPicture.put);
const stockPicture = {
    pick: (i: QmInventoryItem) => i.catalog?.thumbnailUrl,
    put: (i: QmInventoryItem, thumbnailUrl: string | null): QmInventoryItem => (i.catalog ? { ...i, catalog: { ...i.catalog, thumbnailUrl } } : i),
};
const signStockPictures = (org: string, items: QmInventoryItem[]) => signScalarMedia(org, 'quartermaster', items, stockPicture.pick, stockPicture.put);
const signStockPicture = (org: string, item: QmInventoryItem) => signScalarMediaOne(org, 'quartermaster', item, stockPicture.pick, stockPicture.put);

export async function listCatalog(organizationId: string): Promise<QmCatalogItem[]> {
    // Org-custom rows only. Platform rows (UEX-sourced, ~5600+ items) are NOT
    // eagerly loaded — tenants reach them via qm:search_catalog instead. This
    // keeps tenant catalog payloads tiny and avoids rendering a giant card grid
    // on every visit.
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('quartermaster_catalog')
        .select(CATALOG_COLS)
        .eq('organization_id', orgId)
        .order('category', { ascending: true })
        .order('name', { ascending: true });
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load catalog' });
    return signCatalogPictures(orgId, (data || []).map(toQmCatalogItem));
}

// Realtime by-id detail fetcher (Phase 4 targeted hydration). EXACT read-parity
// with listCatalog (same CATALOG_COLS + org scope) PLUS the source='custom'
// guard that update/deleteCatalogItem enforce — without it a platform-global
// UEX row could be patched into a tenant's catalog slice. Returns null for a
// genuine not-found (deleted → client removes locally); THROWS on any other
// error so the client self-heals via a full refetch.
export async function getQmCatalogItem(organizationId: string, id: number): Promise<QmCatalogItem | null> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('quartermaster_catalog')
        .select(CATALOG_COLS)
        .eq('id', id)
        .eq('organization_id', orgId)
        .eq('source', 'custom')
        .maybeSingle();
    if (error) throw error;
    return data ? signCatalogPicture(orgId, toQmCatalogItem(data)) : null;
}

/**
 * Server-side ILIKE search over the catalog. Used by the catalog tab when the
 * user opts into 'Include platform catalog' and by the Add Stock combobox.
 * Returns max 200 rows; default 50.
 */
export async function searchCatalog(
    organizationId: string,
    { query, source = 'both', limit = 50 }: { query: string; source?: 'custom' | 'platform' | 'both'; limit?: number }
): Promise<QmCatalogItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const q = (query || '').trim();
    if (!q) return [];
    // Escape ILIKE wildcards in user input. Shared helper — the inline copy
    // missed PostgREST's `*` alias for `%`.
    const safe = escapeLikePattern(q);
    const cap = Math.min(Math.max(limit, 1), 200);
    let qb = supabase.from('quartermaster_catalog')
        .select(CATALOG_COLS)
        .ilike('name', `%${safe}%`);
    if (source === 'custom') qb = qb.eq('organization_id', orgId);
    else if (source === 'platform') qb = qb.is('organization_id', null);
    else qb = qb.or(`organization_id.is.null,organization_id.eq.${orgId}`);
    qb = qb.order('source', { ascending: true }).order('name', { ascending: true }).limit(cap);
    const { data, error } = await qb;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to search catalog' });
    return signCatalogPictures(orgId, (data || []).map(toQmCatalogItem));
}

export interface CatalogInput {
    name: string;
    category: QmCatalogCategory;
    subcategory?: string | null;
    attributes?: Record<string, unknown>;
    thumbnailUrl?: string | null;
    wikiUrl?: string | null;
}

function slugify(name: string): string {
    return name.trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) || 'item';
}

/** The kinds a kit item is filed under (QmCatalogCategory); anything else is refused before the write. */
const QM_CATALOG_CATEGORIES: readonly QmCatalogCategory[] = ['weapon', 'armor', 'component', 'consumable', 'misc'];

/** A kit item's name, landed once: required, trimmed, at most QM_ITEM_NAME_MAX characters, refused in words (400) otherwise. */
function itemNameOf(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw refusedDenial('Enter a name.', { auditEvent: 'quartermaster.catalog.name_refused', httpStatus: 400, clientCode: 'ITEM_NAME' });
    if (name.length > QM_ITEM_NAME_MAX) {
        throw refusedDenial(`The name can be ${QM_ITEM_NAME_MAX} characters at most.`, { auditEvent: 'quartermaster.catalog.name_refused', httpStatus: 400, clientCode: 'ITEM_NAME' });
    }
    return name;
}

export async function createCatalogItem(organizationId: string, input: CatalogInput): Promise<QmCatalogItem> {
    if (!organizationId) throw new Error('createCatalogItem: organizationId is required');
    // The create carries no key into another table: the name and the category are checked here, the two links are sanitised
    // below, and the org is the session's. Refused in words before anything is written.
    const name = itemNameOf(input.name);
    if (!(QM_CATALOG_CATEGORIES as readonly unknown[]).includes(input.category)) {
        throw refusedDenial('Select a category.', { auditEvent: 'quartermaster.catalog.category_refused', httpStatus: 400, clientCode: 'ITEM_CATEGORY' });
    }
    const { data, error } = await supabase.from('quartermaster_catalog')
        .insert({
            organization_id: organizationId,
            slug: `${slugify(name)}-${Date.now().toString(36)}`,
            name,
            category: input.category,
            subcategory: input.subcategory ?? null,
            attributes: input.attributes || {},
            source: 'custom',
            // An upload of ours is stored as its key (lib/orgMediaScalar.ts), signed on each gated read.
            thumbnail_url: scalarMediaForStorage(organizationId, 'quartermaster', input.thumbnailUrl),
            wiki_url: sanitizePublicLinkUrl(input.wikiUrl),
        })
        .select(CATALOG_COLS)
        .single();
    handleSupabaseError({ error, message: 'Failed to create catalog item' });
    if (!data) throw new Error('Failed to create catalog item');
    broadcastToOrg(organizationId, 'qm:catalog_update', { catalogId: data.id });
    return signCatalogPicture(organizationId, toQmCatalogItem(data));
}

export interface CatalogUpdateInput extends Partial<CatalogInput> {
    id: number;
}

/** A kit item's name at most (the Catalogue's Add and Edit fields hold the same). */
const QM_ITEM_NAME_MAX = 100;

export async function updateCatalogItem(organizationId: string, input: CatalogUpdateInput): Promise<QmCatalogItem> {
    if (!organizationId) throw new Error('updateCatalogItem: organizationId is required');
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    // The Catalogue's Edit writes one column at a time; a name is required and at most 100 characters, refused in words
    // before anything is written.
    if (input.name !== undefined) patch.name = itemNameOf(input.name);
    if (input.category !== undefined) patch.category = input.category;
    if (input.subcategory !== undefined) patch.subcategory = input.subcategory;
    if (input.attributes !== undefined) patch.attributes = input.attributes;
    if (input.thumbnailUrl !== undefined) patch.thumbnail_url = scalarMediaForStorage(organizationId, 'quartermaster', input.thumbnailUrl);
    if (input.wikiUrl !== undefined) patch.wiki_url = sanitizePublicLinkUrl(input.wikiUrl);

    // Only allow editing the org's own custom rows — never platform rows. A platform row, another org's or none is the one
    // 404 (recordGone), answered alike and nothing signalled.
    const { data, error } = await supabase.from('quartermaster_catalog')
        .update(patch)
        .eq('id', input.id)
        .eq('organization_id', organizationId)
        .eq('source', 'custom')
        .select(CATALOG_COLS)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to update catalog item' });
    if (!data) throw recordGoneDenial(organizationId, { catalogId: auditId(input.id) });
    broadcastToOrg(organizationId, 'qm:catalog_update', { catalogId: input.id });
    return signCatalogPicture(organizationId, toQmCatalogItem(data));
}

/**
 * How many stock levels (019 quartermaster_levels, FK ON DELETE RESTRICT) name a catalogue item, in one org or
 * (organizationId null, the platform paths) in every org. Exact, or a throw: a delete never runs on a guess.
 */
async function levelsNaming(catalogId: number, organizationId: string | null): Promise<number> {
    return countExactly('the stock levels naming the item', () => {
        const q = supabase.from('quartermaster_levels').select('id', { count: 'exact', head: true }).eq('catalog_id', catalogId);
        return organizationId === null ? q : q.eq('organization_id', organizationId);
    });
}

function itemHasLevels(levels: number, fields: Record<string, unknown>, how: string): RenderableDenial {
    return new RenderableDenial(`A stock level is kept of this item at ${levels} ${levels === 1 ? 'place' : 'places'}. ${how}`, {
        auditEvent: 'quartermaster.catalog.has_levels',
        clientCode: 'ITEM_HAS_LEVELS',
        httpStatus: 409,
        fields,
        data: { levels },
    });
}

export async function deleteCatalogItem(organizationId: string, id: number): Promise<void> {
    if (!organizationId) throw new Error('deleteCatalogItem: organizationId is required');
    // A level names the item (ON DELETE RESTRICT). Refused in words BEFORE anything is written: the
    // inventory rewrites below cannot be taken back once the delete fails.
    const levels = await levelsNaming(id, organizationId);
    if (levels > 0) throw itemHasLevels(levels, { organizationId, catalogId: id }, 'Clear its levels first, then delete it.');
    // A blueprint's bill of materials names the item (036 blueprint_materials.qm_catalog_id, no ON DELETE): the DELETE below
    // would fail after the supply asks were closed and the lines renamed and unlinked. Refused in words first, nothing written.
    const bills = await countExactly('the bills of materials naming the item', () => supabase.from('blueprint_materials')
        .select('id', { count: 'exact', head: true })
        .eq('qm_catalog_id', id)
        .eq('organization_id', organizationId));
    if (bills > 0) {
        throw new RenderableDenial(`${bills === 1 ? 'A blueprint uses' : `${bills} blueprints use`} this item in a bill of materials. Take it off the bill, then delete it.`, {
            auditEvent: 'quartermaster.catalog.in_bills', clientCode: 'ITEM_IN_BILLS', httpStatus: 409, fields: { organizationId, catalogId: id }, data: { bills },
        });
    }
    // Inventory rows whose only identifier is catalog_id need a custom_name
    // snapshotted in before the FK's ON DELETE SET NULL fires — otherwise
    // qm_inventory_has_name (catalog_id OR non-empty custom_name) is violated.
    const { data: catalog, error: catalogErr } = await supabase.from('quartermaster_catalog')
        .select('name')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .eq('source', 'custom')
        .maybeSingle();
    handleSupabaseError({ error: catalogErr, message: 'Failed to load catalog item' });
    // Missing, another org's or a platform row: the one 404 before anything is written (the inventory rewrites below would
    // otherwise rename and unlink this org's lines that carry a platform item, under a success).
    if (!catalog) throw recordGoneDenial(organizationId, { catalogId: auditId(id) });
    // A supply ask's key CASCADEs: its offers close and their owed rows resolve first, or the delete stops. Only for a row this
    // call will delete (never another org's, never a platform row). Loaded here: logisticsSupply adds kit through this file.
    const { closeSupplyAsksOfCatalog } = await import('./logisticsSupply.js');
    await closeSupplyAsksOfCatalog(organizationId, id);
    const fallbackName = catalog.name?.trim() || 'Deleted catalog item';
    await supabase.from('quartermaster_inventory')
        .update({ custom_name: fallbackName })
        .eq('catalog_id', id)
        .eq('organization_id', organizationId)
        .is('custom_name', null);
    await supabase.from('quartermaster_inventory')
        .update({ custom_name: fallbackName })
        .eq('catalog_id', id)
        .eq('organization_id', organizationId)
        .eq('custom_name', '');

    // Explicit null-out of the inventory rows' catalog reference. NOTE: clients
    // subscribe to qm:* BROADCAST events only (not postgres_changes), so the
    // inventory change must be broadcast explicitly below or the affected
    // inventory cards' catalog embeds stay stale until an unrelated event.
    await supabase.from('quartermaster_inventory')
        .update({ catalog_id: null })
        .eq('catalog_id', id)
        .eq('organization_id', organizationId);
    const { error } = await supabase.from('quartermaster_catalog')
        .delete()
        .eq('id', id)
        .eq('organization_id', organizationId)
        .eq('source', 'custom');
    handleSupabaseError({ error, message: 'Failed to delete catalog item' });
    broadcastToOrg(organizationId, 'qm:catalog_update', { catalogId: id });
    // The null-out touched every line that named the item: the signal names the item, never a list of lines.
    broadcastToOrg(organizationId, 'qm:inventory_update', { catalogId: id });
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

// The org's places live in lib/db/places.ts: one list shared with the Warehouse, its own
// permissions, archived rather than deleted. These two names stay because the
// `quartermaster` bundle and `qm_location_detail` read through them.

/** Pickers: ACTIVE places only (archived ones leave every picker; history keeps their names). */
export async function listQmLocations(organizationId: string): Promise<QmLocation[]> {
    return listActivePlaces(organizationId);
}

/**
 * Realtime by-id detail (`qm_location_detail`). Returns an archived place too, with
 * `archivedAt`, so the client drops it from its pickers rather than treating it as gone.
 */
export async function getQmLocation(organizationId: string, id: number): Promise<QmLocation | null> {
    return getPlace(organizationId, id);
}

// ---------------------------------------------------------------------------
// Inventory — listing with computed quantities
// ---------------------------------------------------------------------------

// Catalog embed columns shared by every inventory read (explicit — the ESLint
// wildcard rule can't see inside a template/const, so keep this hand-maintained).
// Includes the richer item-info fields (size/manufacturer/vehicle/quality) surfaced
// to armory cards and used as the facet filter columns. `attributes` is the whole
// JSONB: PostgREST can't sub-select individual JSONB keys, so cards read only
// Grade/Class from it — an accepted, bounded over-fetch of public game metadata.
const INVENTORY_CATALOG_EMBED = 'id, slug, name, category, subcategory, thumbnail_url, size_label, company_name, is_vehicle_item, quality, attributes';

// Curated set of catalog.attributes keys promoted to armoury facets (populated by
// syncPlatformItemAttributes from UEX /items_attributes). Values are clean enums;
// the many numeric spec attributes (Mass, Integrity, …) are intentionally NOT
// faceted. Kept here as the single source of truth for both getArmoryFacets and
// the client dropdowns.
export const FACETABLE_ATTR_KEYS = ['Grade', 'Class', 'Armor Class', 'Weapon Class', 'Weapon Type'] as const;

const INVENTORY_ROW_COLS = 'id, organization_id, catalog_id, custom_name, location_id, condition, acquired_at, notes, is_archived, created_at, updated_at';

const INVENTORY_SELECT = `
    ${INVENTORY_ROW_COLS},
    catalog:quartermaster_catalog(${INVENTORY_CATALOG_EMBED}),
    location:quartermaster_locations(id, name, type)
`;

// Facet-mode select: the catalog embed becomes an INNER join so a facet filter on
// an embedded catalog column (.eq('catalog.<col>', …)) restricts the parent
// inventory rows. Free-text custom_name rows (catalog_id NULL) carry no attributes
// and are therefore excluded whenever a facet/category filter is active — by design.
const INVENTORY_SELECT_FACET = `
    ${INVENTORY_ROW_COLS},
    catalog:quartermaster_catalog!inner(${INVENTORY_CATALOG_EMBED}),
    location:quartermaster_locations(id, name, type)
`;

// Count-side inner embed — only needs the join + the filtered columns present so
// the .eq('catalog.<col>', …) facet filters resolve; head:true returns no rows.
const INVENTORY_COUNT_FACET_EMBED = 'catalog:quartermaster_catalog!inner(id, category, subcategory, size_label, company_name, is_vehicle_item, name, attributes)';

/**
 * Lists inventory for an org with computed quantityOnHand (sum of movements)
 * and quantityOnIssue (sum of active issuance quantities). Both computed in
 * parallel sub-queries so we stay in a single round-trip per table.
 */
export interface ListInventoryOptions {
    includeArchived?: boolean;
    locationId?: number | null;
    catalogId?: number | null;
    search?: string;
    // Catalog-attribute facets. Each filters the joined catalog row via an
    // INNER embed, so any active facet restricts results to catalogued stock.
    category?: QmCatalogCategory | null;      // catalog.category (weapon/armor/component/…)
    subcategory?: string | null;              // catalog.subcategory (component/weapon type)
    sizeLabel?: string | null;                // catalog.size_label
    manufacturer?: string | null;             // catalog.company_name
    itemKind?: 'vehicle' | 'personal' | null; // catalog.is_vehicle_item
    // JSONB attribute facets (Phase 2): { Grade: 'A', Class: 'Military', … } →
    // catalog.attributes @> {...}. Keys are validated against FACETABLE_ATTR_KEYS
    // at the action layer.
    attributes?: Record<string, string> | null;
    /** Default 1000 (legacy behavior). Set lower for paginated UIs. */
    limit?: number;
    offset?: number;
}

function hasAttrFacets(opts: ListInventoryOptions): boolean {
    return !!opts.attributes && Object.keys(opts.attributes).length > 0;
}

// True when any catalog-attribute facet (incl. category + JSONB attributes) is
// active — selects the INNER-join catalog embed so the facet filters restrict
// parent rows.
function inventoryFacetsActive(opts: ListInventoryOptions): boolean {
    return !!(opts.category || opts.subcategory || opts.sizeLabel || opts.manufacturer || opts.itemKind) || hasAttrFacets(opts);
}

// 'misc' is the ONE category that must also surface free-text custom stock
// (catalog_id IS NULL) — those rows carry no catalog row, so the INNER-join facet
// path would drop them (regression from the old client-side 'misc' bucketing).
// Only when 'misc' is the SOLE active filter (no attribute facet, which would
// require a catalog anyway) do we take the catalog-less-inclusive path.
function isMiscInclusive(opts: ListInventoryOptions): boolean {
    return opts.category === 'misc' && !opts.subcategory && !opts.sizeLabel && !opts.manufacturer && !opts.itemKind && !hasAttrFacets(opts);
}

// Catalog-attribute facet filters as (embedded-column, value) pairs, applied via
// `.eq('catalog.<col>', value)` on the INNER embed. Shared by listInventory and
// listInventoryCount so the page and its count apply IDENTICAL facet filters and
// can never disagree (read-parity — the desync class 0455bac fixed).
function facetEqPairs(opts: ListInventoryOptions): Array<[string, string | number | boolean]> {
    const pairs: Array<[string, string | number | boolean]> = [];
    if (opts.category) pairs.push(['catalog.category', opts.category]);
    if (opts.subcategory) pairs.push(['catalog.subcategory', opts.subcategory]);
    if (opts.sizeLabel) pairs.push(['catalog.size_label', opts.sizeLabel]);
    if (opts.manufacturer) pairs.push(['catalog.company_name', opts.manufacturer]);
    if (opts.itemKind === 'vehicle') pairs.push(['catalog.is_vehicle_item', true]);
    else if (opts.itemKind === 'personal') pairs.push(['catalog.is_vehicle_item', false]);
    return pairs;
}

// Search resolution for FACET mode: the term matches the catalog name only
// (custom_name rows have no catalog and are already excluded by the inner join).
// A typed-but-fully-stripped term must match NOTHING, not fall through to an
// unfiltered result. Non-facet mode keeps the buildInventorySearchOr OR-path.
function facetSearchIlike(search: string | undefined): { ilike?: string; matchNothing?: boolean } {
    const raw = String(search ?? '').trim();
    if (!raw) return {};
    const term = sanitizeOrSearchTerm(raw);
    if (!term) return { matchNothing: true };
    return { ilike: `%${term}%` };
}

// Armoury search must match an inventory row by EITHER its free-text
// custom_name OR the name of the catalog item it references. Catalog-sourced
// rows — the DEFAULT "Add Stock → From Catalog" path — carry the name only on
// the joined quartermaster_catalog row (custom_name is NULL), so the previous
// custom_name-only ILIKE never matched them; and because the paginator's COUNT
// query filtered the same way, the tab fell through to its empty state and
// showed "No inventory yet" for an item that had just been added.
//
// PostgREST can't OR across the embedded catalog table in a single filter, so
// we resolve the matching catalog ids first (platform-global rows + this org's
// custom rows — exactly the scope a member can pick from in Add Stock, mirrors
// searchCatalog) and fold them into a `custom_name.ilike … OR catalog_id.in …`
// row filter. Both listInventory and listInventoryCount route through this so
// the list and its count can never disagree (read-parity).
//
// The catalog-id lookup is bounded: a generic term can match a large slice of
// the ~5600 platform rows and an unbounded IN-list would bloat the request URL.
// A targeted search — the real use case — matches far fewer than the cap.
const CATALOG_SEARCH_MATCH_CAP = 500;

async function buildInventorySearchOr(orgId: string, rawSearch: string | undefined): Promise<string | null> {
    // No search supplied ⇒ no filter. But a term the user DID type that is
    // entirely stripped by sanitising (e.g. punctuation-only "%%%") must match
    // NOTHING, not fall through to an unfiltered query — otherwise a garbage
    // search would reveal the whole armoury instead of an empty result.
    if (!String(rawSearch ?? '').trim()) return null;
    // sanitizeOrSearchTerm strips to [A-Za-z0-9 _-] (also removing the LIKE
    // wildcards and the .or() metacharacters , . ( )), so the term is safe to
    // interpolate into both the .ilike() below and the raw .or() string.
    const term = sanitizeOrSearchTerm(rawSearch);
    if (!term) return 'id.eq.0'; // typed but nothing usable survived ⇒ match nothing (ids are always > 0)
    // Resolve matching catalog ids DETERMINISTICALLY: listInventory and
    // listInventoryCount call this independently, so without a stable order a
    // term matching more than the cap could hand the two queries different
    // 500-id windows and desync the page from its total. Order org-custom rows
    // first (non-null organization_id) so the cap, when it bites on a broad
    // term, truncates PLATFORM matches — never the org's own (few) custom items,
    // which are the likelier search targets — then by id for a total order.
    const { data: catRows, error } = await supabase.from('quartermaster_catalog')
        .select('id')
        .ilike('name', `%${term}%`)
        .or(`organization_id.is.null,organization_id.eq.${orgId}`)
        .order('organization_id', { ascending: true, nullsFirst: false })
        .order('id', { ascending: true })
        .limit(CATALOG_SEARCH_MATCH_CAP);
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to resolve catalog matches for search' });
    const catalogIds = (catRows || []).map((r) => r.id as number);
    const parts = [`custom_name.ilike.%${term}%`];
    if (catalogIds.length) parts.push(`catalog_id.in.(${catalogIds.join(',')})`);
    return parts.join(',');
}

// OR-filter for the 'misc'-inclusive path (see isMiscInclusive): catalog-less
// custom rows (catalog_id IS NULL) OR catalog rows whose category is 'misc'.
// Resolves the misc catalog ids the same way buildInventorySearchOr resolves
// search matches (org-custom + platform-null scope, deterministic order, capped —
// though 'misc' is a small slice so the cap never bites), and folds the optional
// search term into BOTH branches. Shared by listInventory + listInventoryCount so
// their filters stay identical (read-parity).
async function buildMiscInclusiveOr(orgId: string, rawSearch: string | undefined): Promise<string> {
    const raw = String(rawSearch ?? '').trim();
    const term = raw ? sanitizeOrSearchTerm(raw) : '';
    if (raw && !term) return 'id.eq.0'; // typed but nothing usable survived ⇒ match nothing
    let cq = supabase.from('quartermaster_catalog')
        .select('id')
        .eq('category', 'misc')
        .or(`organization_id.is.null,organization_id.eq.${orgId}`);
    if (term) cq = cq.ilike('name', `%${term}%`);
    cq = cq.order('organization_id', { ascending: true, nullsFirst: false })
        .order('id', { ascending: true })
        .limit(CATALOG_SEARCH_MATCH_CAP);
    const { data: catRows, error } = await cq;
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to resolve misc catalog matches' });
    const catalogIds = (catRows || []).map((r) => r.id as number);
    // Catalog-less custom rows: narrow by custom_name when searching, else any.
    const nullBranch = term ? `and(catalog_id.is.null,custom_name.ilike.%${term}%)` : 'catalog_id.is.null';
    const parts = [nullBranch];
    if (catalogIds.length) parts.push(`catalog_id.in.(${catalogIds.join(',')})`);
    return parts.join(',');
}

export async function listInventory(organizationId: string, opts: ListInventoryOptions = {}): Promise<QmInventoryItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 1000);
    const offset = Math.max(opts.offset ?? 0, 0);
    const miscInclusive = isMiscInclusive(opts);
    const facetsActive = !miscInclusive && inventoryFacetsActive(opts);
    let q = supabase.from('quartermaster_inventory')
        .select(facetsActive ? INVENTORY_SELECT_FACET : INVENTORY_SELECT)
        .eq('organization_id', orgId);
    if (!opts.includeArchived) q = q.eq('is_archived', false);
    if (opts.locationId != null) q = q.eq('location_id', opts.locationId);
    if (opts.catalogId != null) q = q.eq('catalog_id', opts.catalogId);
    if (miscInclusive) {
        q = q.or(await buildMiscInclusiveOr(orgId, opts.search));
    } else if (facetsActive) {
        for (const [col, val] of facetEqPairs(opts)) q = q.eq(col, val);
        if (opts.attributes && Object.keys(opts.attributes).length) q = q.contains('catalog.attributes', opts.attributes);
        const s = facetSearchIlike(opts.search);
        if (s.matchNothing) q = q.eq('id', 0);
        else if (s.ilike) q = q.ilike('catalog.name', s.ilike);
    } else {
        const searchOr = await buildInventorySearchOr(orgId, opts.search);
        if (searchOr) q = q.or(searchOr);
    }
    // id tiebreak: created_at is NOT unique (a bulk import stamps a whole batch with
    // one timestamp), so without it the offset window is non-deterministic and paging
    // can both duplicate and skip rows. That matters for the UI paginator and it
    // matters more for exportInventoryCsv below, whose correctness now depends on
    // pages composing into a complete set.
    q = q.order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit - 1);

    const { data, error } = await q;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load inventory' });
    const items = await signStockPictures(organizationId, ((data || []) as unknown as Parameters<typeof toQmInventoryItem>[0][]).map(toQmInventoryItem));
    if (items.length === 0) return items;

    // The quantities are SQL sums, one row per line. A failed read now throws (never a made-up zero).
    const qty = await inventoryQuantities(orgId, items.map((i) => i.id));
    return items.map((it) => {
        const q = qty.get(it.id);
        return { ...it, quantityOnHand: q?.onHand ?? 0, quantityOnIssue: q?.onIssue ?? 0, quantityHeld: q?.held ?? 0, lastCountedAt: q?.lastCountedAt ?? null };
    });
}

/** A line's figures as v_qm_inventory_with_qty sums them; `held` is 036's quantity_held (sold, held for a buyer). */
export interface InventoryQuantity { onHand: number; onIssue: number; held: number; lastCountedAt: string | null }

/**
 * On hand, on issue, held for buyers (036 quantity_held, the undelivered stages of the org's live sales from the
 * line) and last counted for the given lines of THIS org, from v_qm_inventory_with_qty (exact SQL sums). At most
 * 1,000 ids a call (the callers pass a page). Throws on a failed read.
 */
export async function inventoryQuantities(
    organizationId: string,
    ids: readonly number[],
): Promise<Map<number, InventoryQuantity>> {
    if (!organizationId) throw new Error('inventoryQuantities: organizationId is required');
    const out = new Map<number, InventoryQuantity>();
    if (ids.length === 0) return out;
    if (ids.length > 1000) throw new Error('inventoryQuantities: at most 1000 lines a call');
    const { data, error } = await supabase.from('v_qm_inventory_with_qty')
        .select('id, quantity_on_hand, quantity_on_issue, quantity_held, last_counted_at')
        .eq('organization_id', organizationId)
        .in('id', [...ids])
        .limit(1000);
    handleSupabaseError({ error, message: 'Failed to load inventory quantities' });
    for (const r of (data ?? []) as Array<{ id: number; quantity_on_hand: number | null; quantity_on_issue: number | null; quantity_held: number | null; last_counted_at: string | null }>) {
        out.set(r.id, {
            onHand: Number(r.quantity_on_hand ?? 0),
            onIssue: Number(r.quantity_on_issue ?? 0),
            held: Number(r.quantity_held ?? 0),
            lastCountedAt: r.last_counted_at ?? null,
        });
    }
    return out;
}

// --- The search's armoury leg ---------------
// An item is found by its catalogue row's name or the name a quartermaster typed for it, on live lines (not archived), as
// the armoury shows them, one statement at a time: the catalogued lines, the typed ones, their on hand (the view's exact
// sums, every condition), and the levels at their places (019 logistics_short's floor: a live place, what is held of the
// item there under its level). Grouped into one item with its depots (lib/logistics/stockItems.ts). Armoury lines carry no
// per-row gate past qm:view (a member's own kit is the issuance, never the line), so the org scope is the whole row gate.
// Every word is matched in SQL; a read that fills STOCK_SEARCH_READ_MAX fails, and every failure throws with the PostgREST
// code alone, never through handleSupabaseError (the message can quote the filter, and with it the term).

/** The columns a stock search matches in the armoury: the catalogue item's name and a typed line's name. */
export const KIT_SEARCH_COLUMNS: readonly string[] = Object.freeze(['quartermaster_catalog.name', 'quartermaster_inventory.custom_name']);

const KIT_LINE_COLS = 'id, catalog_id, custom_name, location_id, updated_at, location:quartermaster_locations(id, name, archived_at)';
const KIT_CATALOGUED_SELECT = `${KIT_LINE_COLS}, catalog:quartermaster_catalog!inner(id, name)`;

interface KitSearchLine {
    id: number; catalog_id: number | null; custom_name: string | null; location_id: number | null; updated_at: string | null;
    location: { id: number; name: string; archived_at: string | null } | null;
    catalog?: { id: number; name: string } | null;
}

const liveKitLines = (orgId: string, select: string) => supabase.from('quartermaster_inventory').select(select).eq('organization_id', orgId).eq('is_archived', false)
    .order('id', { ascending: true }).limit(STOCK_SEARCH_READ_MAX);

/** On hand, and the levels at their places, for these lines; then one item each (a typed name keyed by its lowest line). */
async function kitStockItems(orgId: string, lines: readonly KitSearchLine[]): Promise<StockItem[]> {
    if (lines.length === 0) return [];
    if (lines.length >= STOCK_SEARCH_READ_MAX) throw new Error('could not read the kit searched: over the search\'s read');
    const ids = lines.map((l) => l.id);
    const qty = stockSearchRows<{ id: number; quantity_on_hand: number | null }>(await supabase.from('v_qm_inventory_with_qty')
        .select('id, quantity_on_hand').eq('organization_id', orgId).in('id', ids).order('id', { ascending: true }).limit(STOCK_SEARCH_READ_MAX), 'the kit counted');
    const onHand = new Map(qty.map((r) => [r.id, Number(r.quantity_on_hand ?? 0)]));
    // The levels at their places: the catalogued items' by row, the typed names' (few) read whole at those places.
    type Level = { location_id: number; catalog_id: number | null; custom_name: string | null; min_level: number };
    const places = [...new Set(lines.map((l) => l.location_id).filter((p): p is number => p !== null))];
    const catalogIds = [...new Set(lines.map((l) => l.catalog_id).filter((c): c is number => c !== null))];
    const levelsAt = () => supabase.from('quartermaster_levels').select('location_id, catalog_id, custom_name, min_level').eq('organization_id', orgId).in('location_id', places)
        .order('id', { ascending: true }).limit(STOCK_SEARCH_READ_MAX);
    const levels: Level[] = [];
    if (places.length > 0 && catalogIds.length > 0) {
        levels.push(...stockSearchRows<Level>(await levelsAt().in('catalog_id', catalogIds), 'the kit levels'));
    }
    if (places.length > 0 && lines.some((l) => l.catalog_id === null)) {
        levels.push(...stockSearchRows<Level>(await levelsAt().is('catalog_id', null), 'the kit levels'));
    }
    const floorOf = (l: KitSearchLine): number | null => levels.find((v) => v.location_id === l.location_id
        && (l.catalog_id !== null ? v.catalog_id === l.catalog_id : v.catalog_id === null && v.custom_name === l.custom_name))?.min_level ?? null;
    // A typed name is one item: keyed by its lowest live line, so the same lines give the same id.
    const typedKey = new Map<string, number>();
    for (const l of lines) if (l.catalog_id === null && l.custom_name !== null) typedKey.set(l.custom_name, Math.min(typedKey.get(l.custom_name) ?? l.id, l.id));
    return stockItemsOf(lines.filter((l) => l.catalog_id !== null || l.custom_name !== null).map((l): StockLine => ({
        item: l.catalog_id !== null ? `kit-${l.catalog_id}` : `kit-line-${typedKey.get(l.custom_name as string)}`,
        store: 'quartermaster', name: l.catalog_id !== null ? l.catalog?.name ?? '' : l.custom_name ?? '', unit: null,
        placeId: l.location?.id ?? l.location_id, place: l.location?.name ?? null, placeLive: l.location !== null && l.location.archived_at === null,
        quantity: onHand.get(l.id) ?? 0, floor: floorOf(l), at: l.updated_at,
    })));
}

/** The org's armoury items whose catalogue or typed name holds every word, each with its depots and floors. */
export async function searchKitStockItems(organizationId: string, words: readonly string[]): Promise<StockItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    if (words.length === 0) return [];
    let catalogued = liveKitLines(orgId, KIT_CATALOGUED_SELECT);
    for (const w of words) catalogued = catalogued.ilike('catalog.name', `%${escapeLikePattern(w)}%`);
    const a = stockSearchRows<KitSearchLine>(await catalogued, 'the kit searched');
    let typed = liveKitLines(orgId, KIT_LINE_COLS).is('catalog_id', null);
    for (const w of words) typed = typed.ilike('custom_name', `%${escapeLikePattern(w)}%`);
    const b = stockSearchRows<KitSearchLine>(await typed, 'the kit searched');
    return kitStockItems(orgId, [...a, ...b]);
}

/**
 * The same items by id, for the recents' re-check: a catalogue item by its row, a typed one by the line its id names (its
 * name, then every live line of that name). The same select and rule, no words; an id another org's line holds names nothing.
 */
export async function readKitStockItems(organizationId: string, catalogIds: readonly number[], lineIds: readonly number[]): Promise<StockItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const lines: KitSearchLine[] = [];
    if (catalogIds.length > 0) {
        lines.push(...stockSearchRows<KitSearchLine>(await liveKitLines(orgId, KIT_CATALOGUED_SELECT).in('catalog_id', [...catalogIds]), 'the kit checked'));
    }
    if (lineIds.length > 0) {
        const named = stockSearchRows<{ custom_name: string | null }>(await liveKitLines(orgId, 'custom_name').is('catalog_id', null).in('id', [...lineIds]), 'the kit checked');
        for (const name of new Set(named.map((r) => r.custom_name).filter((n): n is string => n !== null))) {
            lines.push(...stockSearchRows<KitSearchLine>(await liveKitLines(orgId, KIT_LINE_COLS).is('catalog_id', null).eq('custom_name', name), 'the kit checked'));
        }
    }
    return kitStockItems(orgId, lines);
}

/** Cheap count for paginators / stat cards — no row payload. */
export async function listInventoryCount(organizationId: string, opts: ListInventoryOptions = {}): Promise<number> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const miscInclusive = isMiscInclusive(opts);
    const facetsActive = !miscInclusive && inventoryFacetsActive(opts);
    // In facet mode the count query carries the SAME INNER catalog embed so the
    // .eq('catalog.<col>', …) facet filters restrict the counted parent rows —
    // applying IDENTICAL filters to listInventory keeps the total in lock-step
    // with the page (read-parity, the desync class 0455bac fixed).
    const selectExpr = facetsActive ? `id, ${INVENTORY_COUNT_FACET_EMBED}` : 'id';
    let q = supabase.from('quartermaster_inventory').select(selectExpr, { count: 'exact', head: true }).eq('organization_id', orgId);
    if (!opts.includeArchived) q = q.eq('is_archived', false);
    if (opts.locationId != null) q = q.eq('location_id', opts.locationId);
    if (opts.catalogId != null) q = q.eq('catalog_id', opts.catalogId);
    if (miscInclusive) {
        q = q.or(await buildMiscInclusiveOr(orgId, opts.search));
    } else if (facetsActive) {
        for (const [col, val] of facetEqPairs(opts)) q = q.eq(col, val);
        if (opts.attributes && Object.keys(opts.attributes).length) q = q.contains('catalog.attributes', opts.attributes);
        const s = facetSearchIlike(opts.search);
        if (s.matchNothing) q = q.eq('id', 0);
        else if (s.ilike) q = q.ilike('catalog.name', s.ilike);
    } else {
        const searchOr = await buildInventorySearchOr(orgId, opts.search);
        if (searchOr) q = q.or(searchOr);
    }
    const { count, error } = await q;
    if (error && error.code === '42P01') return 0;
    handleSupabaseError({ error, message: 'Failed to count inventory' });
    return count ?? 0;
}

export interface ArmoryFacets {
    types: string[];          // distinct catalog.subcategory present in the armory
    sizes: string[];          // distinct catalog.size_label
    manufacturers: string[];  // distinct catalog.company_name
    hasVehicle: boolean;      // any is_vehicle_item stock present
    hasPersonal: boolean;     // any non-vehicle stock present
    // Distinct values for each FACETABLE_ATTR_KEYS key present in stock (e.g.
    // { Grade: ['A','B'], Class: ['Military','Civilian'] }). Keys with no in-stock
    // values are omitted, so the client only renders relevant dropdowns.
    attributes: Record<string, string[]>;
}

interface ArmoryFacetRow {
    catalog: {
        subcategory: string | null;
        size_label: string | null;
        company_name: string | null;
        is_vehicle_item: boolean | null;
        attributes: Record<string, unknown> | null;
    } | null;
}

// Bounded scan of the org's stocked (INNER-joined) inventory to collect the
// DISTINCT catalog-attribute values actually present, so the armory facet
// dropdowns only offer options that yield results. Non-sensitive item metadata,
// org-scoped + qm:view-gated. Capped so a huge armory can't force an unbounded
// scan on the shared service-role pool, with a deterministic .order() so the cap
// window (and therefore the offered options) is stable across calls rather than
// an arbitrary slice. Facet values are low-cardinality and captured well within
// the cap in practice; an org with >FACET_SCAN_CAP distinct-attribute rows would
// only ever miss a rare value, never mis-filter.
const FACET_SCAN_CAP = 5000;

/**
 * Ceilings for the inventory CSV export.
 *
 * exportInventoryCsv called listInventory ONCE, and listInventory clamps to 1000 rows
 * — so an org with more than a thousand items downloaded a silently short file with
 * nothing in it saying so, and filed it as the armoury inventory. That is the exact
 * failure exportLedgerCsv was written to prevent, in the same change, with a paging
 * loop and an in-band TRUNCATED notice row; this brings the sibling to parity.
 * MAX_INVENTORY_EXPORT_ROWS mirrors MAX_LEDGER_EXPORT_LIMIT, and
 * INVENTORY_EXPORT_PAGE equals listInventory's own clamp, so a full page is the most
 * one call can return. It is NOT a guarantee that a page arrives full: PostgREST
 * enforces a server-side max-rows we do not control, so the loop advances by the rows
 * actually received and terminates only on an empty page.
 */
const MAX_INVENTORY_EXPORT_ROWS = 5000;
const INVENTORY_EXPORT_PAGE = 1000;

export async function getArmoryFacets(
    organizationId: string,
    opts: { includeArchived?: boolean } = {},
): Promise<ArmoryFacets> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const empty: ArmoryFacets = { types: [], sizes: [], manufacturers: [], hasVehicle: false, hasPersonal: false, attributes: {} };
    // Keyset-paged newest first (one `.limit(5000)` was answered with PostgREST's 1,000 rows, so a value held only by
    // older stock was never offered). Past FACET_SCAN_CAP it logs and offers the newest rows' values.
    type FacetRow = ArmoryFacetRow & { id: number };
    let data: FacetRow[];
    try {
        const read = await readKeyset<FacetRow, number>({
            what: 'quartermaster_inventory facets', cap: FACET_SCAN_CAP, keyOf: (r) => idKey<number>(r), compare: descending,
            page: (after, size, withCount) => {
                let q = supabase.from('quartermaster_inventory')
                    .select('id, catalog:quartermaster_catalog!inner(subcategory, size_label, company_name, is_vehicle_item, attributes)', withCount ? { count: 'exact' } : undefined)
                    .eq('organization_id', orgId);
                if (!opts.includeArchived) q = q.eq('is_archived', false);
                if (after !== null) q = q.lt('id', after);
                return q.order('id', { ascending: false }).limit(size) as unknown as PromiseLike<KeysetPageAnswer<FacetRow>>;
            },
        });
        if (read.saturated) log.warn('armory facets: more stock rows than the scan reads; rare values may be missing', { organizationId: orgId, cap: FACET_SCAN_CAP });
        data = read.rows;
    } catch (err) {
        if (err instanceof KeysetReadFailed && err.code === '42P01') return empty;
        handleSupabaseError({ error: err, message: 'Failed to load armory facets' });
        throw err;
    }

    const types = new Set<string>();
    const sizes = new Set<string>();
    const manufacturers = new Set<string>();
    const attrSets = new Map<string, Set<string>>(FACETABLE_ATTR_KEYS.map((k) => [k, new Set<string>()]));
    let hasVehicle = false;
    let hasPersonal = false;
    for (const row of data) {
        const c = row.catalog;
        if (!c) continue;
        if (c.subcategory) types.add(c.subcategory);
        if (c.size_label) sizes.add(c.size_label);
        if (c.company_name) manufacturers.add(c.company_name);
        if (c.is_vehicle_item) hasVehicle = true; else hasPersonal = true;
        const attrs = c.attributes;
        if (attrs && typeof attrs === 'object') {
            for (const key of FACETABLE_ATTR_KEYS) {
                const v = (attrs as Record<string, unknown>)[key];
                if (typeof v === 'string' && v.trim()) attrSets.get(key)!.add(v);
            }
        }
    }
    const alpha = (a: string, b: string) => a.localeCompare(b);
    const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    const attributes: Record<string, string[]> = {};
    for (const key of FACETABLE_ATTR_KEYS) {
        const set = attrSets.get(key)!;
        if (set.size) attributes[key] = [...set].sort(numeric);
    }
    return {
        types: [...types].sort(alpha),
        sizes: [...sizes].sort(numeric),
        manufacturers: [...manufacturers].sort(alpha),
        hasVehicle,
        hasPersonal,
        attributes,
    };
}

export interface CreateInventoryInput {
    catalogId?: number | null;
    customName?: string | null;
    locationId?: number | null;
    condition?: QmCondition;
    initialQuantity: number;
    notes?: string | null;
}

/**
 * The tuple that makes an armoury entry "the same physical stock": item
 * identity (catalog row OR free-text name) + location + condition. Two
 * non-archived rows sharing all four are true duplicates — the source of the
 * "2× JS-400, can't merge" bug — so we consolidate on them.
 */
interface InventoryIdentity {
    catalogId: number | null;
    customName: string | null;
    locationId: number | null;
    condition: QmCondition;
}

/** Said when another write of the same line held it past the wait. Nothing was written. */
export const LINE_BUSY_WORDS = 'Another change is saving. Try again.';
/** Said when the turn could not be asked for at all (the lease could not be read). Nothing was written. */
export const LINE_UNCHECKED_WORDS = 'Stock not saved. Try again.';

/**
 * The app's writers that look for a live line of an identity (item, place, condition) and then write one (Add stock, a
 * member's supply received, Edit line's move, regrade or rename) take turns on that identity, across servers (withShortLease),
 * so two at once make one line, never twins. No unique index holds a line's identity (a migration's call), and Move part's
 * fold (068's qm_transfer_inventory) takes its own transaction lock in SQL, which this hold does not reach. A hold that could
 * not be had refuses in words, 409 LINE_BUSY, nothing written (fails closed, as the helper does).
 */
async function asOnlyLineWriter<T>(organizationId: string, identity: InventoryIdentity, work: () => Promise<T>): Promise<T> {
    const key = createHash('sha256').update(JSON.stringify([identity.catalogId, identity.customName, identity.locationId, identity.condition])).digest('hex').slice(0, 32);
    const answer = await withShortLease(`qm-line:${organizationId}:${key}`, work, { tries: 12, waitMs: 150 });
    if (!answer.held && answer.why === 'unavailable') throw refusedDenial(LINE_UNCHECKED_WORDS, { auditEvent: 'quartermaster.inventory.line_unchecked', httpStatus: 503, clientCode: 'LINE_UNCHECKED', fields: { organizationId } });
    if (!answer.held) throw refusedDenial(LINE_BUSY_WORDS, { auditEvent: 'quartermaster.inventory.line_busy', httpStatus: 409, clientCode: 'LINE_BUSY', fields: { organizationId } });
    return answer.value;
}

/**
 * Returns the id of an existing NON-archived inventory row with the exact same
 * identity (item + location + condition), or null. Org-scoped, so the returned
 * id is always in the caller's org (callers rely on this — the merge movements
 * are inserted against it without a further BOLA check). NULL FK columns are
 * matched with `.is(...,null)` since PostgREST `.eq` never matches NULL.
 */
async function findIdenticalInventoryRow(
    organizationId: string,
    identity: InventoryIdentity,
    excludeId?: number,
): Promise<number | null> {
    let q = supabase.from('quartermaster_inventory')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('is_archived', false)
        .eq('condition', identity.condition);
    q = identity.catalogId == null ? q.is('catalog_id', null) : q.eq('catalog_id', identity.catalogId);
    q = identity.customName == null ? q.is('custom_name', null) : q.eq('custom_name', identity.customName);
    q = identity.locationId == null ? q.is('location_id', null) : q.eq('location_id', identity.locationId);
    if (excludeId != null) q = q.neq('id', excludeId);
    q = q.order('id', { ascending: true }).limit(1);
    const { data, error } = await q;
    if (error && error.code === '42P01') return null;
    handleSupabaseError({ error, message: 'Failed to look up existing inventory' });
    return data && data.length ? (data[0].id as number) : null;
}

/**
 * Computes on-hand (sum of ledger deltas) and on-issue (sum of active issuance
 * quantities) for a SINGLE inventory row. The inventory_id is only ever passed
 * after an org-scoped lookup, so scoping the aggregates by inventory_id alone
 * is safe (the row is already proven in-org).
 */
async function computeInventoryQuantities(inventoryId: number): Promise<{ onHand: number; onIssue: number; held: number }> {
    // The SQL sums, never a JS sum over a capped read; a failed read throws. And the held figure.
    const { data, error } = await supabase.from('v_qm_inventory_with_qty')
        .select('quantity_on_hand, quantity_on_issue, quantity_held')
        .eq('id', inventoryId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load inventory quantities' });
    return { onHand: Number(data?.quantity_on_hand ?? 0), onIssue: Number(data?.quantity_on_issue ?? 0), held: Number(data?.quantity_held ?? 0) };
}

/**
 * Creates the inventory row and seeds quantity with an 'initial' movement in
 * one logical flow. The movement is inserted after the row exists so it can
 * reference the new id.
 *
 * CONSOLIDATION: if a non-archived entry with the same identity (catalog /
 * custom name + location + condition) already exists, the new quantity is
 * folded into it via an 'adjust' movement instead of inserting a second row.
 * This is the armoury de-dupe / merge behaviour — adding "JS-400" twice at the
 * same location yields one card with the combined total. The returned object
 * carries `consolidated: true` in that case so the UI can say "merged".
 */
export async function createInventoryItem(
    organizationId: string,
    actorUserId: number,
    input: CreateInventoryInput,
): Promise<QmInventoryItem & { consolidated: boolean }> {
    if (!input.catalogId && !input.customName?.trim()) {
        throw new Error('Select a catalog item or provide a custom name.');
    }
    const initialQty = Math.trunc(Number(input.initialQuantity));
    if (!Number.isFinite(initialQty) || initialQty < 0) {
        throw new Error('Initial quantity must be a non-negative integer.');
    }
    assertStockChange(organizationId, initialQty, {});
    const notes = lineNotesOf(input.notes) ?? null;
    // SECURITY: validate the client-supplied catalog / location FK VALUES belong to the
    // caller's org BEFORE persisting — the INVENTORY_SELECT catalog/location to-one embeds
    // resolve by FK and would otherwise leak a foreign org's row in the create response. The
    // place must also be live — stock is never put at an archived place (this covers the
    // consolidation path below too, which adds units to an existing line at the place).
    await assertQmCatalogInOrg(organizationId, input.catalogId);
    await assertPlaceLive(organizationId, input.locationId);

    const identity: InventoryIdentity = {
        catalogId: input.catalogId ?? null,
        customName: input.customName?.trim() || null,
        locationId: input.locationId ?? null,
        condition: input.condition || 'pristine',
    };

    // Consolidate into an identical existing entry rather than duplicate it. There is deliberately no backing UNIQUE index on
    // the identity tuple (a partial unique index can't be created while an org still holds the duplicate rows this feature
    // exists to clean up, and the nullable columns need NULLS NOT DISTINCT), so the look and the insert run as this identity's
    // only writer (asOnlyLineWriter): two adds at once make one line.
    const placed = await asOnlyLineWriter(organizationId, identity, async () => {
        const found = await findIdenticalInventoryRow(organizationId, identity);
        if (found != null) return { existingId: found, row: null };
        const { data: inserted, error: insErr } = await supabase.from('quartermaster_inventory')
            .insert({
                organization_id: organizationId,
                catalog_id: identity.catalogId,
                custom_name: identity.customName,
                location_id: identity.locationId,
                condition: identity.condition,
                notes,
            })
            .select(INVENTORY_SELECT)
            .single();
        handleSupabaseError({ error: insErr, message: 'Failed to create inventory item' });
        if (!inserted) throw new Error('Failed to create inventory item');
        return { existingId: null, row: inserted };
    });
    const existingId = placed.existingId;
    if (existingId != null) {
        if (initialQty > 0) {
            const { error: movErr } = await supabase.from('quartermaster_inventory_movements')
                .insert({
                    organization_id: organizationId,
                    inventory_id: existingId,
                    delta: initialQty,
                    reason: 'adjust',
                    actor_user_id: actorUserId,
                    notes,
                });
            throwIfLineFull(organizationId, movErr, { inventoryId: existingId });
            handleSupabaseError({ error: movErr, message: 'Failed to add stock to existing entry' });
        }
        broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: existingId });
        const { data: existingRow, error: fetchErr } = await supabase.from('quartermaster_inventory')
            .select(INVENTORY_SELECT)
            .eq('id', existingId)
            .eq('organization_id', organizationId)
            .single();
        handleSupabaseError({ error: fetchErr, message: 'Failed to load consolidated inventory item' });
        const { onHand, onIssue, held } = await computeInventoryQuantities(existingId);
        return {
            ...await signStockPicture(organizationId, toQmInventoryItem(existingRow as unknown as Parameters<typeof toQmInventoryItem>[0])),
            quantityOnHand: onHand,
            quantityOnIssue: onIssue,
            quantityHeld: held,
            consolidated: true,
        };
    }

    const row = placed.row;
    if (!row) throw new Error('Failed to create inventory item');

    if (initialQty > 0) {
        const { error: movErr } = await supabase.from('quartermaster_inventory_movements')
            .insert({
                organization_id: organizationId,
                inventory_id: row.id,
                delta: initialQty,
                reason: 'initial',
                actor_user_id: actorUserId,
            });
        handleSupabaseError({ error: movErr, message: 'Failed to record initial stock' });
    }

    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: row.id });
    return {
        ...await signStockPicture(organizationId, toQmInventoryItem(row as unknown as Parameters<typeof toQmInventoryItem>[0])),
        quantityOnHand: initialQty,
        quantityOnIssue: 0,
        consolidated: false,
    };
}

/**
 * A member's supply reaches the armoury; the place's matching live line, `pristine`, or a new one, its movement saying `supply`.
 * Server-internal, as addSupplyToStock is. NOTHING reads after the movement: the caller takes its claim back on a throw, so a read failing
 * after the stock rose would say "Nothing changed" and the next press would add the offer again, on a ledger that is never corrected.
 */
export async function addSupplyToInventory(
    organizationId: string,
    actorUserId: number,
    input: { catalogId: number; locationId: number; quantity: number },
): Promise<void> {
    if (!organizationId) throw new Error('addSupplyToInventory: organizationId is required');
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) throw new Error('A supply is a positive whole number.');
    await assertQmCatalogInOrg(organizationId, input.catalogId);
    await assertPlaceLive(organizationId, input.locationId);

    const identity: InventoryIdentity = { catalogId: input.catalogId, customName: null, locationId: input.locationId, condition: 'pristine' };
    // Found or made as this identity's only writer, so a supply and an Add stock at once make one line.
    const inventoryId = await asOnlyLineWriter(organizationId, identity, async () => {
        const found = await findIdenticalInventoryRow(organizationId, identity);
        if (found !== null) return found;
        const { data: row, error: insErr } = await supabase.from('quartermaster_inventory')
            .insert({
                organization_id: organizationId,
                catalog_id: input.catalogId,
                custom_name: null,
                location_id: input.locationId,
                condition: 'pristine',
                notes: null,
            })
            .select('id')
            .single();
        handleSupabaseError({ error: insErr, message: 'Failed to create inventory item' });
        if (!row) throw new Error('Failed to create inventory item');
        return row.id as number;
    });
    const { error: movErr } = await supabase.from('quartermaster_inventory_movements')
        .insert({
            organization_id: organizationId,
            inventory_id: inventoryId,
            delta: input.quantity,
            reason: 'supply',
            actor_user_id: actorUserId,
        });
    throwIfLineFull(organizationId, movErr, { inventoryId });
    handleSupabaseError({ error: movErr, message: 'Failed to add the supply' });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId });
}

export interface UpdateInventoryInput {
    id: number;
    locationId?: number | null;
    condition?: QmCondition;
    notes?: string | null;
    customName?: string | null;
}

/** A kit line's notes at most (Edit line's and Add stock's fields hold the same). */
export const QM_LINE_NOTES_MAX = 400;

/**
 * A kit line's notes as a client sent them: absent stays absent (nothing written), null or blank clears them, text is trimmed and
 * at most QM_LINE_NOTES_MAX characters; anything else (a number, an object) is refused in words, 400, before any write.
 */
function lineNotesOf(raw: unknown): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw !== 'string') throw refusedDenial('Notes are text.', { auditEvent: 'quartermaster.inventory.notes_refused', httpStatus: 400, clientCode: 'LINE_NOTES' });
    const notes = raw.trim();
    if (notes.length > QM_LINE_NOTES_MAX) {
        throw refusedDenial(`The notes can be ${QM_LINE_NOTES_MAX} characters at most.`, { auditEvent: 'quartermaster.inventory.notes_refused', httpStatus: 400, clientCode: 'LINE_NOTES' });
    }
    return notes || null;
}

/**
 * The line's own fields. Archiving is never written here: it goes through removeInventoryItem alone, past its held-units
 * and open-issuance guards (a held line archived here would leave a sale's units on a line nobody sees).
 */
export async function updateInventoryItem(organizationId: string, input: UpdateInventoryInput): Promise<void> {
    if (!organizationId) throw new Error('updateInventoryItem: organizationId is required');
    // The notes are landed before any read, so a refusal writes nothing.
    lineNotesOf(input.notes);
    const { data: current, error: curErr } = await supabase.from('quartermaster_inventory')
        .select('id, catalog_id, custom_name, location_id, condition, is_archived')
        .eq('id', input.id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: curErr, message: 'Failed to load inventory item' });
    // SECURITY: validate the client-supplied location FK is in the caller's org before
    // pinning it (the location:quartermaster_locations embed leaks a foreign row otherwise).
    // MOVING a line to a place needs a live place; re-sending the place a line already sits
    // at (an archived one included) is not a move and must not block an edit.
    if (input.locationId !== undefined && input.locationId !== null && (!current || current.location_id !== input.locationId)) {
        await assertPlaceLive(organizationId, input.locationId);
    }
    // Missing or another org's line: the one 404, nothing written or signalled.
    if (!current) throw recordGoneDenial(organizationId, { inventoryId: auditId(input.id) });
    // A custom line's name is the line's item, so it is required; a catalogue line takes the item's name.
    let customName: string | null | undefined;
    if (input.customName !== undefined) {
        const typed = typeof input.customName === 'string' ? input.customName.trim() : '';
        if (current.catalog_id != null) {
            if (typed) throw refusedDenial("A catalogue item's line takes the item's name.", { auditEvent: 'quartermaster.inventory.name_refused', httpStatus: 400, clientCode: 'LINE_NAME' });
            customName = undefined;
        } else {
            if (!typed) throw refusedDenial('Enter a name.', { auditEvent: 'quartermaster.inventory.name_refused', httpStatus: 400, clientCode: 'LINE_NAME' });
            if (typed.length > QM_ITEM_NAME_MAX) {
                throw refusedDenial(`A line's name is ${QM_ITEM_NAME_MAX} characters at most.`, { auditEvent: 'quartermaster.inventory.name_refused', httpStatus: 400, clientCode: 'LINE_NAME' });
            }
            customName = typed;
        }
    }
    // A live line moved, regraded or renamed onto another live line of the same item, place and condition would be a second
    // card of one thing (no unique index holds it); refused in words before anything is written. Count the stock into that
    // line and remove this one (Remove folds a line into its identical sibling). The look and the write run as that
    // identity's only writer, so an Add stock of it at the same moment cannot land between them.
    let landsOn: InventoryIdentity | null = null;
    if (!current.is_archived) {
        const next: InventoryIdentity = {
            catalogId: current.catalog_id ?? null,
            customName: customName !== undefined ? customName : current.custom_name ?? null,
            locationId: input.locationId !== undefined ? input.locationId : current.location_id ?? null,
            condition: input.condition ?? (current.condition as QmCondition),
        };
        const moved = next.customName !== (current.custom_name ?? null) || next.locationId !== (current.location_id ?? null) || next.condition !== current.condition;
        if (moved) landsOn = next;
    }
    // The line written (after the twin check, when it moves): its level carried first, put back if the write fails.
    const writeLine = async (): Promise<void> => {
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (input.locationId !== undefined) patch.location_id = input.locationId;
        if (input.condition !== undefined) patch.condition = input.condition;
        const notes = lineNotesOf(input.notes);
        if (notes !== undefined) patch.notes = notes;
        if (customName !== undefined) patch.custom_name = customName;

        // The level goes before the line, so a refusal over it writes nothing; a failed line write puts the level back.
        const carried = typeof customName === 'string' ? await carryLevelOnRename(organizationId, current, customName, input.id) : null;
        try {
            const { data: wrote, error } = await supabase.from('quartermaster_inventory')
                .update(patch)
                .eq('id', input.id)
                .eq('organization_id', organizationId)
                .select('id');
            handleSupabaseError({ error, message: 'Failed to update inventory item' });
            // Missing or another org's line: the one 404, nothing signalled.
            assertWroteRow(wrote, organizationId, { inventoryId: auditId(input.id) });
        } catch (e) {
            if (carried) {
                const { error: backErr } = await supabase.from('quartermaster_levels')
                    .update({ custom_name: carried.from })
                    .eq('id', carried.levelId)
                    .eq('organization_id', organizationId);
                if (backErr) log.warn('a carried level could not be put back after a failed line write', { organizationId, levelId: carried.levelId });
            }
            throw e;
        }
    };
    if (landsOn) {
        const to = landsOn;
        await asOnlyLineWriter(organizationId, to, async () => {
            if (await findIdenticalInventoryRow(organizationId, to, input.id) !== null) {
                throw refusedDenial('That place already has a line of this item in that condition. Move the stock to it, then remove this line.', {
                    auditEvent: 'quartermaster.inventory.line_exists', httpStatus: 409, clientCode: 'LINE_EXISTS', fields: { organizationId, inventoryId: auditId(input.id) },
                });
            }
            await writeLine();
        });
    } else {
        await writeLine();
    }
    // A live line moved off its place: when it was the item's last live line there, the level kept of it there goes too (it would
    // read Below level with no armoury row to clear it from). The item is the line's name after any rename (a carried level).
    if (!current.is_archived && input.locationId !== undefined && input.locationId !== (current.location_id ?? null)) {
        await dropLevelLeftBehind(organizationId, {
            catalogId: current.catalog_id ?? null,
            customName: customName !== undefined ? customName : current.custom_name ?? null,
        }, current.location_id ?? null, input.id);
    }
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: input.id });
}

/**
 * A kit level is kept of an item at a place while the place holds a live line of it. When the item's last live line there is
 * removed or moved away, the level goes with it, so Below level never counts an item nothing at that place holds and no level
 * is left that no armoury row can clear. Runs after the line's own write committed: a failure is logged (the level stays, as
 * before), never the act's failure. Answers whether a level was cleared.
 */
async function dropLevelLeftBehind(
    organizationId: string,
    item: { catalogId: number | null; customName: string | null },
    placeId: number | null,
    lineId: number,
): Promise<boolean> {
    if (placeId === null || (item.catalogId === null && !item.customName)) return false;
    try {
        let others = supabase.from('quartermaster_inventory').select('id')
            .eq('organization_id', organizationId)
            .eq('location_id', placeId)
            .eq('is_archived', false)
            .neq('id', lineId);
        others = item.catalogId !== null ? others.eq('catalog_id', item.catalogId) : others.is('catalog_id', null).eq('custom_name', item.customName as string);
        const { data: still, error: stillErr } = await others.limit(1);
        if (stillErr) throw stillErr;
        if (still && still.length) return false;
        let level = supabase.from('quartermaster_levels').delete()
            .eq('organization_id', organizationId)
            .eq('location_id', placeId);
        level = item.catalogId !== null ? level.eq('catalog_id', item.catalogId) : level.is('catalog_id', null).eq('custom_name', item.customName as string);
        const { data: gone, error } = await level.select('id');
        if (error) throw error;
        return !!gone && gone.length > 0;
    } catch (err) {
        log.warn('a level left behind by the last line at its place was not cleared', { organizationId, placeId, inventoryId: lineId, code: (err as { code?: string })?.code });
        return false;
    }
}

const LEVEL_EXISTS_WORDS = "That name already has a level at this place. Clear this item's level first.";

/**
 * A kit level is kept of an item at a place. A live custom line renamed while no other live line of its old name stays at
 * its place takes that level to the new name, so Logistics › Below level never counts a name nothing holds any more (no
 * screen could clear it: the Armoury draws its level control from live lines). The new name already holding a level there is
 * refused in words (409 `LEVEL_EXISTS`). Returns the carried level, or null when there is none to carry.
 */
async function carryLevelOnRename(
    organizationId: string,
    current: { catalog_id: number | null; custom_name: string | null; location_id: number | null; is_archived: boolean | null },
    nextName: string,
    lineId: number,
): Promise<{ levelId: number; from: string } | null> {
    const from = current.custom_name;
    const placeId = current.location_id;
    if (current.is_archived || current.catalog_id != null || placeId == null || !from || from === nextName) return null;
    const levelOf = async (name: string): Promise<number | null> => {
        const { data, error } = await supabase.from('quartermaster_levels').select('id')
            .eq('organization_id', organizationId)
            .eq('location_id', placeId)
            .is('catalog_id', null)
            .eq('custom_name', name)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to load the level' });
        return data ? (data.id as number) : null;
    };
    const levelId = await levelOf(from);
    if (levelId === null) return null;
    // Another live line of the old name at the place keeps the item there, and its level with it.
    const { data: others, error: othersErr } = await supabase.from('quartermaster_inventory').select('id')
        .eq('organization_id', organizationId)
        .eq('location_id', placeId)
        .is('catalog_id', null)
        .eq('custom_name', from)
        .eq('is_archived', false)
        .neq('id', lineId)
        .limit(1);
    handleSupabaseError({ error: othersErr, message: 'Failed to look up existing inventory' });
    if (others && others.length) return null;
    const refusal = () => refusedDenial(LEVEL_EXISTS_WORDS, {
        auditEvent: 'quartermaster.inventory.level_exists', httpStatus: 409, clientCode: 'LEVEL_EXISTS', fields: { organizationId, inventoryId: auditId(lineId) },
    });
    if (await levelOf(nextName) !== null) throw refusal();
    const { data: moved, error } = await supabase.from('quartermaster_levels')
        .update({ custom_name: nextName })
        .eq('id', levelId)
        .eq('organization_id', organizationId)
        .eq('custom_name', from)
        .select('id');
    // Someone set a level of the new name here a moment ago: the partial UNIQUE keeps theirs, and the rename is refused.
    if (error?.code === '23505') throw refusal();
    handleSupabaseError({ error, message: 'Failed to carry the level' });
    return moved && moved.length ? { levelId, from } : null;
}

export interface RemoveInventoryResult {
    archived: boolean;
    merged: boolean;
    siblingId: number | null;
    movedQuantity: number;
}

/**
 * Removes an armoury entry (soft-delete via is_archived — a hard delete is
 * impossible because the movement + issuance ledgers FK to it ON DELETE
 * RESTRICT, and history must be preserved). If an identical NON-archived
 * sibling exists (same item + location + condition), the removed entry's
 * on-hand stock is first moved into that sibling so nothing is lost; otherwise
 * it falls back to a plain archive. This is the cleanup path for the duplicate
 * rows the old create flow allowed.
 */
export async function removeInventoryItem(
    organizationId: string,
    actorUserId: number,
    inventoryId: number,
): Promise<RemoveInventoryResult> {
    // BOLA: confirm the target row is in the caller's org before touching it or
    // any derived sibling. The sibling is discovered server-side (org-scoped),
    // never supplied by the client.
    const { data: row, error: rowErr } = await supabase.from('quartermaster_inventory')
        .select('id, catalog_id, custom_name, location_id, condition, is_archived')
        .eq('id', inventoryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (rowErr && rowErr.code !== '42P01') handleSupabaseError({ error: rowErr, message: 'Failed to load inventory item' });
    if (!row) throw new SecurityDenial('Inventory item does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, inventoryId },
    });
    // Already gone — idempotent no-op.
    if (row.is_archived) {
        return { archived: true, merged: false, siblingId: null, movedQuantity: 0 };
    }

    // Refuse while stock is still out in the field: issuances FK to this
    // inventory id (ON DELETE RESTRICT) and a later return would credit an
    // archived/emptied entry. Make the officer close them out first.
    const { data: openIss } = await supabase.from('quartermaster_issuances')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('inventory_id', inventoryId)
        .in('status', ['requested', 'active'])
        .limit(1);
    if (openIss && openIss.length > 0) {
        throw new Error('Return or close the outstanding issuances for this entry before removing it.');
    }
    const siblingId = await findIdenticalInventoryRow(
        organizationId,
        {
            catalogId: row.catalog_id ?? null,
            customName: row.custom_name ?? null,
            locationId: row.location_id ?? null,
            condition: (row.condition as QmCondition) || 'pristine',
        },
        inventoryId,
    );

    // Read last, straight before the move (the function itself checks neither).
    const { onHand, held } = await computeInventoryQuantities(inventoryId);
    // Refused while a Marketplace sale holds units of it for a buyer (036 quantity_held). The merge would move the held units
    // to a sibling nothing holds, where an issue could take them; the sale is delivered or cancelled first.
    if (held > 0) {
        throw new RenderableDenial(HELD_FOR_BUYER, {
            auditEvent: 'qm.archive.held_for_buyer', clientCode: 'HELD_FOR_BUYER', httpStatus: 409, fields: { organizationId, inventoryId },
        });
    }
    // Nor below zero: its shortfall would come off its twin's units.
    if (onHand < 0) {
        throw refusedDenial('This line is below zero. Correct the count first.', {
            auditEvent: 'qm.archive.below_zero', clientCode: 'BELOW_ZERO', httpStatus: 409, fields: { organizationId, inventoryId },
        });
    }

    // Do the move+archive atomically under a row lock in the DB. Splitting the
    // debit / credit / archive across separate PostgREST calls would (a) lose
    // stock if the credit failed after the debit and (b) race a concurrent
    // adjust/issue/return against a stale on-hand read. The function computes
    // on-hand INSIDE the transaction and moves the balance (any sign) into the
    // sibling, so a negative (over-issued) balance is conserved, not dropped.
    const { data: res, error: rpcErr } = await supabase.rpc('qm_merge_and_archive', {
        p_source_id: inventoryId,
        p_sibling_id: siblingId,
        p_actor_id: actorUserId,
    });
    throwIfLineFull(organizationId, rpcErr, { inventoryId: siblingId });
    handleSupabaseError({ error: rpcErr, message: 'Failed to remove inventory item' });
    const out = (res || {}) as { archived?: boolean; merged?: boolean; movedQuantity?: number; siblingId?: number | null };
    // Archived with no twin to fold into: when no other live line of the item stays at its place, its level there goes with it.
    if (!out.merged) {
        await dropLevelLeftBehind(organizationId, { catalogId: row.catalog_id ?? null, customName: row.custom_name ?? null }, row.location_id ?? null, inventoryId);
    }

    // Two rows may have changed (the source and the sibling it folded into): both named.
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryIds: out.siblingId != null ? [inventoryId, Number(out.siblingId)] : [inventoryId] });
    return {
        archived: out.archived ?? true,
        merged: !!out.merged,
        siblingId: out.siblingId ?? null,
        movedQuantity: Math.abs(Number(out.movedQuantity ?? 0)),
    };
}

export async function adjustInventoryStock(
    organizationId: string,
    actorUserId: number,
    input: { inventoryId: number; delta: number; reason: 'adjust' | 'loss' | 'destruction'; notes?: string | null },
): Promise<void> {
    const delta = Math.trunc(Number(input.delta));
    if (!Number.isFinite(delta) || delta === 0) {
        throw new Error('Adjustment delta must be a non-zero integer.');
    }
    assertStockChange(organizationId, delta, { inventoryId: auditId(input.inventoryId) });
    const { notes } = issuanceFieldsOf(organizationId, { notes: input.notes });
    // BOLA: qm_adjust_inventory derives the org from the inventory row itself (it
    // takes no caller-org arg), so without this an org-scoped qm:manage holder
    // could corrupt ANOTHER org's stock + ledger by guessing an inventoryId.
    // Confirm the target belongs to the caller's org first (mirrors requestIssuance).
    await assertQmInventoryInOrg(organizationId, input.inventoryId);
    // Adding units puts stock at the line's place, which must be live. Taking units away (loss,
    // destruction, a negative adjust) is how an archived place is emptied, so it stays open.
    if (delta > 0) {
        const { data: line, error: lineErr } = await supabase.from('quartermaster_inventory')
            .select('location_id')
            .eq('id', input.inventoryId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: lineErr, message: 'Failed to load inventory item' });
        await assertPlaceLive(organizationId, line?.location_id ?? null);
    }
    const { error } = await supabase.rpc('qm_adjust_inventory', {
        p_inventory_id: input.inventoryId,
        p_delta: delta,
        p_reason: input.reason,
        p_actor_id: actorUserId,
        p_notes: notes,
    });
    throwIfLineFull(organizationId, error, { inventoryId: input.inventoryId });
    if (notOnHand(error)) {
        throw refusedDenial('Stock has changed. Reopen the line and try again.', {
            auditEvent: 'qm.adjust.not_on_hand', clientCode: 'NOT_ENOUGH_ON_HAND', httpStatus: 409, fields: { organizationId, inventoryId: input.inventoryId },
        });
    }
    handleSupabaseError({ error, message: 'Failed to adjust stock' });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: input.inventoryId });
}

/** What moving part of a line refuses with, in words. */
export const TRANSFER_WORDS = Object.freeze({
    quantity: 'Enter a whole number, 1 or more.',
    place: 'Select a place.',
    condition: 'Select a condition.',
    sameLine: 'Select a different place or condition.',
    keepOne: (onHand: number) => (onHand <= 1
        ? 'At least one must stay on the line. To move the line, use Edit line.'
        : `Up to ${onHand - 1} can be moved. To move all ${onHand}, use Edit line.`),
    placeArchived: 'That place is archived. Select another.',
    /** Two moves the opposite way between the same two lines at one moment: Postgres ends one (40P01); nothing of it was written. */
    collided: 'Another change was saving. Nothing moved. Try again.',
});

export interface TransferInventoryInput {
    inventoryId: unknown;
    quantity: unknown;
    toPlaceId: unknown;
    condition?: unknown;
}

export interface TransferInventoryResult {
    /** The line the units reached: the live line of the item there, or a new one. */
    targetId: number;
    created: boolean;
    /** What the source line holds after the move. */
    left: number;
}

const QM_CONDITIONS: readonly QmCondition[] = ['pristine', 'used', 'damaged', 'broken'];

/**
 * `quantity` of one live line to another place and/or condition ("20 of 50 rifles to Lorville"), folded into the live line
 * of the same item there, or a new line. One call of qm_transfer_inventory (068), so the source's minus, the destination's
 * plus (two `transfer` movements, one instant, one actor) and any new line commit together or not at all. The source line
 * and the destination place are this org's (the source not ours or gone is the one 404; a place not ours is refused as a
 * place, never named); at least one stays on the source line (moving all of it is Edit line's move), so it and any level
 * kept of its item at its place stay; units held for a Marketplace buyer never move.
 */
export async function transferInventory(organizationId: string, actorUserId: number, input: TransferInventoryInput): Promise<TransferInventoryResult> {
    if (!organizationId) throw new Error('transferInventory: organizationId is required');
    const refused = (words: string, clientCode: string, httpStatus = 400) => refusedDenial(words, {
        auditEvent: 'quartermaster.inventory.transfer_refused', httpStatus, clientCode, fields: { organizationId, inventoryId: auditId(input.inventoryId) },
    });
    const gone = () => recordGoneDenial(organizationId, { inventoryId: auditId(input.inventoryId) });
    const id = input.inventoryId;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw gone();
    const quantity = input.quantity;
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) throw refused(TRANSFER_WORDS.quantity, 'TRANSFER_QUANTITY');
    assertStockChange(organizationId, quantity, { inventoryId: id });
    const toPlace = input.toPlaceId;
    if (toPlace === undefined || (toPlace !== null && (typeof toPlace !== 'number' || !Number.isSafeInteger(toPlace) || toPlace <= 0))) throw refused(TRANSFER_WORDS.place, 'TRANSFER_PLACE');
    const condition = input.condition;
    if (condition !== undefined && condition !== null && !(QM_CONDITIONS as readonly unknown[]).includes(condition)) {
        throw refused(TRANSFER_WORDS.condition, 'TRANSFER_CONDITION');
    }
    // The place first: another org's or none is a refusal of the place (SecurityDenial, audited), never a 404 that names it.
    if (toPlace !== null) await assertPlaceLive(organizationId, toPlace);
    const { data, error } = await supabase.rpc('qm_transfer_inventory', {
        p_org: organizationId,
        p_source: id,
        p_quantity: quantity,
        // A null is SQL's NULL (no place; the source's condition); the generated Args type them as never null.
        p_to_place: toPlace as number,
        p_condition: (condition ?? null) as string,
        p_actor: actorUserId,
    });
    if (error) {
        const held = heldForBuyer(organizationId, error, { inventoryId: id });
        if (held) throw held;
        const msg = error.code === 'P0001' ? error.message : null;
        if (msg === 'line_gone') throw gone();
        if (msg === 'same_line') throw refused(TRANSFER_WORDS.sameLine, 'TRANSFER_SAME_LINE');
        if (msg === 'place_archived') throw refused(TRANSFER_WORDS.placeArchived, 'PLACE_ARCHIVED', 409);
        if (msg === 'place_gone') throw refused(TRANSFER_WORDS.place, 'TRANSFER_PLACE');
        if (error.code === '40P01') throw refused(TRANSFER_WORDS.collided, 'TRANSFER_COLLIDED', 409);
        if (msg === 'over_on_hand') {
            const { onHand } = await computeInventoryQuantities(id);
            throw refused(TRANSFER_WORDS.keepOne(onHand), 'TRANSFER_KEEP_ONE', 409);
        }
        throwIfLineFull(organizationId, error, { inventoryId: id });
        handleSupabaseError({ error, message: 'Failed to move the stock' });
    }
    const out = (data ?? {}) as { targetId?: unknown; created?: unknown; left?: unknown };
    // Two lines changed (the source and where the units went): one signal naming both, as Remove's merge sends.
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryIds: [id, Number(out.targetId)] });
    return { targetId: Number(out.targetId), created: out.created === true, left: Number(out.left) };
}

// ---------------------------------------------------------------------------
// Issuances
// ---------------------------------------------------------------------------

/** Shared by every issuance read (the lists, the by-id detail, the Q-Record and the queue: read-parity). */
export const ISSUANCE_SELECT = `
    id, organization_id, inventory_id, issued_to_user_id, quantity, status, requested_at, issued_at, due_back_at, returned_at, returned_quantity, outcome, requested_by_user_id, issued_by_user_id, closed_by_user_id, notes, operation_uuid, decline_reason, declined_at, wiped_era_id, last_chased_at, chase_count, created_at, updated_at,
    inventory:quartermaster_inventory(id, custom_name, catalog:quartermaster_catalog(name, category)),
    issued_to:users!quartermaster_issuances_issued_to_user_id_fkey(id, name, avatar_url, rsi_handle),
    requested_by:users!quartermaster_issuances_requested_by_user_id_fkey(id, name, avatar_url, rsi_handle),
    issued_by:users!quartermaster_issuances_issued_by_user_id_fkey(id, name, avatar_url, rsi_handle),
    closed_by:users!quartermaster_issuances_closed_by_user_id_fkey(id, name, avatar_url, rsi_handle)
`;

/** The statuses an issue ends in (Requests › History's rows; the Q-Record's closed history reads the same four). */
const QM_CLOSED_STATUSES: ReadonlyArray<QmIssuance['status']> = ['returned', 'written_off', 'declined', 'wiped'];

export interface ListIssuancesOpts {
    status?: QmIssuance['status'] | 'open' | 'closed'; // 'open' = requested + active; 'closed' = QM_CLOSED_STATUSES
    userId?: number;
    inventoryId?: number;
    limit?: number;
}

export async function listIssuances(
    organizationId: string,
    opts: ListIssuancesOpts = {},
): Promise<QmIssuance[]> {
    let q = supabase.from('quartermaster_issuances')
        .select(ISSUANCE_SELECT)
        .eq('organization_id', organizationId);
    if (opts.status === 'open') q = q.in('status', ['requested', 'active']);
    // History's window is closed rows only, so a busy org's open issues never fill it (no "nothing closed" off a cut read).
    else if (opts.status === 'closed') q = q.in('status', [...QM_CLOSED_STATUSES]);
    else if (opts.status) q = q.eq('status', opts.status);
    if (opts.userId) q = q.eq('issued_to_user_id', opts.userId);
    if (opts.inventoryId) q = q.eq('inventory_id', opts.inventoryId);
    const limit = Math.max(1, Math.min(500, opts.limit ?? 200));
    q = q.order('created_at', { ascending: false }).limit(limit);
    const { data, error } = await q;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load issuances' });
    return ((data || []) as unknown as Parameters<typeof toQmIssuance>[0][]).map(toQmIssuance);
}

/** A page of Kit History (`qm:list_issuances` paged): closed issues, newest first, and the key to the next. */
export interface KitHistoryPage { rows: QmIssuance[]; next: HistoryCursor<number> | null; meta: ListMeta }

/** This org's kit lines (archived too) whose own name or catalogue item's name holds the term. */
function kitLinesMatching(organizationId: string, term: string): Promise<number[]> {
    const like = likeOf(term);
    return idsMatching([
        supabase.from('quartermaster_inventory').select('id')
            .eq('organization_id', organizationId).ilike('custom_name', like).order('id', { ascending: true }).limit(HISTORY_MATCH_MAX + 1),
        supabase.from('quartermaster_inventory').select('id, catalog:quartermaster_catalog!inner(name)')
            .eq('organization_id', organizationId).ilike('catalog.name', like).order('id', { ascending: true }).limit(HISTORY_MATCH_MAX + 1),
    ], 'Failed to search the kit');
}

/**
 * The closed issues alone (QM_CLOSED_STATUSES), newest first, keyset on (created_at, id); a term keeps the issues to a
 * member or kit line it names, in SQL. `next` is null only when no closed issue lies past the page. The caller's gate
 * (qm:manage) and the op withholding (withholdKitOps) are the handler's.
 */
export async function listClosedIssuancesPage(
    organizationId: string,
    opts: { cursor: HistoryCursor<number> | null; term: string | null; limit?: unknown },
): Promise<KitHistoryPage> {
    if (!organizationId) throw new Error('listClosedIssuancesPage: organizationId is required');
    const size = historyPageSize(opts.limit);
    let match: string | null = null;
    if (opts.term) {
        const [members, lines] = await Promise.all([membersMatching(organizationId, opts.term), kitLinesMatching(organizationId, opts.term)]);
        match = matchArms([['issued_to_user_id', members], ['inventory_id', lines]]);
        if (match === null) return { rows: [], next: null, meta: listMetaOf([], size) };
    }
    let q = supabase.from('quartermaster_issuances')
        .select(ISSUANCE_SELECT)
        .eq('organization_id', organizationId)
        .in('status', [...QM_CLOSED_STATUSES]);
    if (match) q = q.or(match);
    if (opts.cursor) q = q.or(afterHistoryCursor(opts.cursor));
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(size + 1);
    handleSupabaseError({ error, message: 'Failed to load the kit history' });
    const read = (data ?? []) as unknown as Array<Parameters<typeof toQmIssuance>[0] & { created_at: string; id: number }>;
    const rows = read.slice(0, size).map(toQmIssuance);
    return { rows, next: nextHistoryCursor(read, size), meta: listMetaOf(rows, size, (r) => r.createdAt) };
}

// Realtime by-id detail fetcher (Phase 4 targeted hydration). Same
// ISSUANCE_SELECT + org scope as listIssuances — deliberately NO user
// narrowing: the list is org-wide for every qm:view holder, and the by-id
// path must preserve exactly that scope (it is gated qm:view in api/query.ts
// so it is never a weaker auth surface than the list RPC). Issuances are
// never hard-deleted (status transitions only), so null means a genuinely
// absent row. THROWS on any other error.
export async function getQmIssuance(organizationId: string, id: number): Promise<QmIssuance | null> {
    const { data, error } = await supabase.from('quartermaster_issuances')
        .select(ISSUANCE_SELECT)
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    return data ? toQmIssuance(data as unknown as Parameters<typeof toQmIssuance>[0]) : null;
}

// issued_to_user_id / inventory_id arrive from the client and are NOT forced by the
// dispatcher; both are single-column FKs and the service-role key bypasses RLS. Without
// these guards a qm:request/qm:manage holder could target any user/inventory id
// platform-wide and read the target's name/avatar/rsi_handle back through the
// ISSUANCE_SELECT embed (PII enumeration oracle) or pin a foreign inventory name.
async function assertQmUserInOrg(organizationId: string, userId: number | null | undefined): Promise<void> {
    if (userId == null) return;
    const { data } = await supabase.from('users')
        .select('id')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!data) throw new SecurityDenial('Target user does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, issuedToUserId: userId },
    });
}

async function assertQmInventoryInOrg(organizationId: string, inventoryId: number): Promise<void> {
    const { data, error } = await supabase.from('quartermaster_inventory')
        .select('id')
        .eq('id', inventoryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate inventory' });
    if (!data) throw new SecurityDenial('Inventory item does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, inventoryId },
    });
}

// catalogId arrives from the client on the inventory create path and is NOT forced by the
// dispatcher. A catalog row is either a PLATFORM/global definition (organization_id IS NULL,
// shared by every org) or an org-CUSTOM one (organization_id = the owning org). Without this
// a qm:manage holder could pin a foreign org's CUSTOM catalog row onto their own inventory
// item, and the catalog:quartermaster_catalog to-one embed (INVENTORY_SELECT) would then leak
// that org's item name/slug/category/thumbnail on read. Allow null-org (platform) or own-org;
// reject a foreign org's custom row.
export async function assertQmCatalogInOrg(organizationId: string, catalogId: number | null | undefined): Promise<void> {
    if (catalogId == null) return;
    const { data, error } = await supabase.from('quartermaster_catalog')
        .select('id, organization_id')
        .eq('id', catalogId)
        .maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate catalog item' });
    const owner = (data as { organization_id?: string | null } | null)?.organization_id;
    if (!data || (owner != null && owner !== organizationId)) {
        throw new SecurityDenial('Catalog item does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, catalogId },
        });
    }
}

// operationId arrives from the client on issuance create/issue paths and is NOT forced by
// the dispatcher. Without this a qm:request/qm:manage holder could pin an issuance to (and
// surface) another org's operation. Assert the supplied operation belongs to the caller's
// org before the insert/RPC.
//
// operations.id is a uuid, so the id is compared as a uuid string. Anything that is not a
// uuid is refused the same way a foreign op is. Exported for
// tests/qmOperationAssert.test.ts.
/** The one refusal of an operation an issue may not name: foreign, malformed, or hidden from this issuer (lib/db/opKit.ts). */
export const QM_OPERATION_REFUSED = 'Operation does not belong to this organization.';
const QM_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function assertQmOperationInOrg(organizationId: string, operationId: unknown): Promise<void> {
    if (!organizationId) throw new Error('assertQmOperationInOrg: organizationId is required');
    if (operationId == null) return;
    // Only a uuid-shaped id reaches the audit record; anything else is client text.
    const denied = (auditedId: string | null) => new SecurityDenial(QM_OPERATION_REFUSED, {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, operationId: auditedId },
    });
    if (typeof operationId !== 'string' || !QM_UUID_RE.test(operationId)) throw denied(null);
    const { data, error } = await supabase.from('operations')
        .select('id')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate operation' });
    if (!data) throw denied(operationId);
}

/** The words an issuance's free fields and a member's kit asks are refused in. */
export const QM_ISSUANCE_WORDS = Object.freeze({
    tooMany: `You have ${QM_OPEN_ASKS_MAX} pending kit requests, the maximum. Withdraw one first.`,
    unchecked: "Couldn't check your open requests. Try again.",
});

/**
 * The notes and the due-back date on any issuance write (an ask, an issue, a return, a write-off), as stored: the notes
 * through notesProblem (QM_ISSUANCE_NOTES_MAX, never cut), the date through dueBackOf. Refused in words, 400, before any read.
 */
function issuanceFieldsOf(organizationId: string, input: { notes?: unknown; dueBackAt?: unknown }): { notes: string | null; dueBackAt: string | null } {
    const notesWrong = notesProblem(input.notes, QM_ISSUANCE_NOTES_MAX);
    if (notesWrong) throw refusedDenial(notesWrong, { auditEvent: 'quartermaster.issuance.notes_refused', httpStatus: 400, clientCode: 'ISSUANCE_NOTES', fields: { organizationId } });
    const due = dueBackOf(input.dueBackAt);
    if ('problem' in due) throw refusedDenial(due.problem, { auditEvent: 'quartermaster.issuance.due_refused', httpStatus: 400, clientCode: 'ISSUANCE_DUE', fields: { organizationId } });
    return { notes: notesOf(input.notes), dueBackAt: due.at };
}

export interface RequestIssuanceInput {
    inventoryId: number;
    issuedToUserId?: number;   // defaults to requester
    quantity: number;
    dueBackAt?: string | null;
    notes?: string | null;
    /** An operation's uuid (the bigint operation_id is dead, dropped in 16.1). */
    operationId?: string | null;
}

export async function requestIssuance(
    organizationId: string,
    requesterUserId: number,
    input: RequestIssuanceInput,
): Promise<QmIssuance> {
    const qty = Math.trunc(Number(input.quantity));
    if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Quantity must be a positive integer.');
    }
    const fields = issuanceFieldsOf(organizationId, input);
    await assertQmInventoryInOrg(organizationId, input.inventoryId);
    await assertQmUserInOrg(organizationId, input.issuedToUserId);
    await assertQmOperationInOrg(organizationId, input.operationId);
    // The asker's open asks are bounded at the source (each owes every quartermaster a notice). A count that fails is not
    // "none": refused in words.
    const { count, error: countErr } = await supabase.from('quartermaster_issuances')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('requested_by_user_id', requesterUserId)
        .eq('status', 'requested');
    if (countErr || typeof count !== 'number') throw new Error(QM_ISSUANCE_WORDS.unchecked);
    if (count >= QM_OPEN_ASKS_MAX) {
        throw refusedDenial(QM_ISSUANCE_WORDS.tooMany, { auditEvent: 'quartermaster.issuance.open_cap', httpStatus: 409, clientCode: 'KIT_ASK_OPEN_CAP', fields: { organizationId, userId: requesterUserId } });
    }
    const { data, error } = await supabase.from('quartermaster_issuances')
        .insert({
            organization_id: organizationId,
            inventory_id: input.inventoryId,
            issued_to_user_id: input.issuedToUserId ?? requesterUserId,
            quantity: qty,
            status: 'requested',
            requested_at: new Date().toISOString(),
            due_back_at: fields.dueBackAt,
            requested_by_user_id: requesterUserId,
            notes: fields.notes,
            operation_uuid: input.operationId ?? null,
        })
        .select(ISSUANCE_SELECT)
        .single();
    handleSupabaseError({ error, message: 'Failed to submit issuance request' });
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId: data?.id });
    return toQmIssuance(data as unknown as Parameters<typeof toQmIssuance>[0]);
}

/**
 * 036's three issue functions refuse, under the line's lock, an issue that would take on hand below what a Marketplace
 * sale holds for its buyer (P0001, word for word HELD_FOR_BUYER); with nothing held they issue as before. That refusal
 * reaches the quartermaster in its words (409 HELD_FOR_BUYER), never as "Failed to issue".
 */
function heldForBuyer(organizationId: string, error: unknown, fields: Record<string, unknown>): RenderableDenial | null {
    const e = error as { code?: unknown; message?: unknown } | null;
    if (!e || e.code !== 'P0001' || e.message !== HELD_FOR_BUYER) return null;
    return new RenderableDenial(HELD_FOR_BUYER, {
        auditEvent: 'qm.issue.held_for_buyer',
        clientCode: 'HELD_FOR_BUYER',
        httpStatus: 409,
        fields: { organizationId, ...fields },
    });
}

/** 076: more than is on hand, refused under the line's lock: the armoury never goes below zero. */
const notOnHand = (error: { code?: string; message?: string } | null | undefined): boolean =>
    error?.code === 'P0001' && error.message === NOT_ENOUGH_ON_HAND;

/** A line's name for a refusal's words; null when it cannot be read (the words then say "this"). */
async function lineNameOf(organizationId: string, inventoryId: number): Promise<string | null> {
    const { data, error } = await supabase.from('quartermaster_inventory')
        .select('custom_name, catalog:quartermaster_catalog(name)')
        .eq('id', inventoryId).eq('organization_id', organizationId).maybeSingle();
    if (error || !data) return null;
    const row = data as unknown as { custom_name: string | null; catalog: { name: string | null } | null };
    return row.catalog?.name || row.custom_name || null;
}

/**
 * An issue the database refused: more than is on hand (076) or only a buyer's units left (036), 409 in words; null for any other
 * error. A kit of many lines (`nameLine`) says which one stopped it, by the line the function names, and carries its id.
 */
export async function issueRefusal(organizationId: string, error: unknown, fields: Record<string, unknown>, nameLine = false): Promise<RenderableDenial | null> {
    const e = error as { code?: string; message?: string; details?: unknown } | null;
    const held = heldForBuyer(organizationId, e, fields);
    if (!held && !notOnHand(e)) return null;
    const id = nameLine ? Number(e?.details) : 0;
    const inventoryId = Number.isSafeInteger(id) && id > 0 ? id : null;
    const name = inventoryId === null ? null : await lineNameOf(organizationId, inventoryId);
    if (held && !name) return held;
    return new RenderableDenial(held
        ? `Some of the ${name} is reserved for a buyer.`
        : `Not enough ${name ?? 'stock'} on hand. Restock it or correct the count first.`, {
        auditEvent: held ? 'qm.issue.held_for_buyer' : 'qm.issue.not_on_hand',
        clientCode: held ? 'HELD_FOR_BUYER' : 'NOT_ENOUGH_ON_HAND',
        httpStatus: 409,
        outcome: 'refused',
        fields: { organizationId, ...fields, ...(inventoryId === null ? {} : { inventoryId }) },
        data: inventoryId === null ? {} : { inventoryId },
    });
}

export async function fulfilIssuance(
    organizationId: string,
    actorUserId: number,
    issuanceId: number,
): Promise<boolean> {
    // Tenant scope check
    const { data: row, error: scopeErr } = await supabase.from('quartermaster_issuances')
        .select('id, status, inventory_id')
        .eq('id', issuanceId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: scopeErr, message: 'Failed to load issuance' });
    if (!row) throw new Error('Issuance not found.');
    if (row.status !== 'requested') return false;

    const { data, error } = await supabase.rpc('qm_fulfil_issuance', {
        p_issuance_id: issuanceId,
        p_actor_id: actorUserId,
    });
    const refusal = await issueRefusal(organizationId, error, { issuanceId });
    if (refusal) throw refusal;
    handleSupabaseError({ error, message: 'Failed to fulfil issuance' });
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: row.inventory_id });
    return Number(data ?? 0) > 0;
}

export interface IssueDirectInput {
    inventoryId: number;
    issuedToUserId: number;
    quantity: number;
    dueBackAt?: string | null;
    notes?: string | null;
    operationId?: string | null;
}

export async function issueDirect(
    organizationId: string,
    actorUserId: number,
    input: IssueDirectInput,
): Promise<number> {
    const fields = issuanceFieldsOf(organizationId, input);
    // Ensure the inventory row belongs to this org before calling the function.
    const { data: invRow, error: scopeErr } = await supabase.from('quartermaster_inventory')
        .select('id')
        .eq('id', input.inventoryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: scopeErr, message: 'Failed to load inventory' });
    if (!invRow) throw new Error('Inventory item not found.');
    await assertQmUserInOrg(organizationId, input.issuedToUserId);
    await assertQmOperationInOrg(organizationId, input.operationId);

    const { data, error } = await supabase.rpc('qm_issue_direct', {
        p_inventory_id: input.inventoryId,
        p_issued_to: input.issuedToUserId,
        p_quantity: Math.trunc(Number(input.quantity)),
        p_due_back_at: fields.dueBackAt,
        p_actor_id: actorUserId,
        p_notes: fields.notes,
        p_operation_uuid: input.operationId ?? null,
    });
    const refusal = await issueRefusal(organizationId, error, { inventoryId: input.inventoryId });
    if (refusal) throw refusal;
    handleSupabaseError({ error, message: 'Failed to issue item' });
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId: Number(data) });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: input.inventoryId });
    return Number(data);
}

export interface IssueBulkInput {
    issuedToUserId: number;
    lines: { inventoryId: number; quantity: number }[];
    dueBackAt?: string | null;
    notes?: string | null;
    operationId?: string | null;
}

/**
 * Lines one bulk quartermaster request may carry.
 *
 * Both bulk paths validated only `if (!input.lines?.length)` — non-empty, and
 * nothing else. The org-scope check runs over the DISTINCT ids, so a caller sending
 * 200,000 lines that all name ONE in-org inventory row produced a single-element
 * .in(), passed every gate, and handed the whole array to a plpgsql proc that loops
 * `FOR v_line IN jsonb_array_elements` taking a row lock per iteration. The only
 * real ceiling was the 10mb authed body cap, around 300k lines.
 *
 * 100 matches the house convention already set by BULK_ACTION_MAX (lib/db/users.ts)
 * and MAX_IMPORT_BATCH_SIZE (lib/db/system.ts) — this path simply never followed it.
 * A kit issue is a handful of items; a return is a handful of issuances.
 */
const QM_BULK_LINE_MAX = 100;

/**
 * The refusals a caller reads (Issue kit, Return many), written as plain words: a lead of a label and a colon (`Kit: ...`)
 * reads as one of our own names to isOpaqueServerError and would answer the generic words.
 */
const BULK_LINE_WORDS = {
    kit: {
        none: "A kit needs at least one line.",
        tooMany: (n: number) => `A kit takes at most ${QM_BULK_LINE_MAX} lines. This one has ${n}.`,
    },
    return: {
        none: "Select at least one issuance.",
        tooMany: (n: number) => `Close at most ${QM_BULK_LINE_MAX} issuances at once. ${n} are selected.`,
    },
} as const;

function assertBulkLines(lines: unknown, kind: keyof typeof BULK_LINE_WORDS): void {
    const words = BULK_LINE_WORDS[kind];
    if (!Array.isArray(lines) || lines.length === 0) {
        throw new Error(words.none);
    }
    if (lines.length > QM_BULK_LINE_MAX) {
        throw new Error(words.tooMany(lines.length));
    }
}

export async function issueDirectBulk(
    organizationId: string,
    actorUserId: number,
    input: IssueBulkInput,
): Promise<number[]> {
    // Bound the array BEFORE the org-scope read: the .in() below is built from
    // DISTINCT ids, so it cannot see — let alone reject — a pathological repeat count.
    assertBulkLines(input.lines, 'kit');
    const fields = issuanceFieldsOf(organizationId, input);

    // Verify every inventory row belongs to this org before handing off to the
    // transaction-wrapped stored proc. The proc doesn't re-check tenant scope
    // (it trusts that lookup), so this gate is load-bearing.
    const invIds = Array.from(new Set(input.lines.map(l => l.inventoryId)));
    const { data: invRows, error: scopeErr } = await supabase.from('quartermaster_inventory')
        .select('id')
        .eq('organization_id', organizationId)
        .in('id', invIds);
    handleSupabaseError({ error: scopeErr, message: 'Failed to load inventory' });
    const validIds = new Set((invRows || []).map((r: { id: number }) => r.id));
    for (const id of invIds) {
        if (!validIds.has(id)) throw new Error(`Inventory item ${id} not found in this org.`);
    }
    await assertQmUserInOrg(organizationId, input.issuedToUserId);
    await assertQmOperationInOrg(organizationId, input.operationId);

    const payload = input.lines.map(l => ({
        inventory_id: l.inventoryId,
        quantity: Math.trunc(Number(l.quantity)),
    }));

    const { data, error } = await supabase.rpc('qm_issue_bulk', {
        p_issued_to: input.issuedToUserId,
        p_due_back_at: fields.dueBackAt,
        p_actor_id: actorUserId,
        p_notes: fields.notes,
        p_operation_uuid: input.operationId ?? null,
        p_lines: payload,
    });
    // One line short, or taking held kit, refuses the lot (the bulk function is one transaction) and is named.
    const refusal = await issueRefusal(organizationId, error, { lines: payload.length }, true);
    if (refusal) throw refusal;
    handleSupabaseError({ error, message: 'Failed to issue kit' });
    const issuanceIds = ((data as unknown[]) || []).map((v) => Number(v));
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceIds });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryIds: invIds });
    return issuanceIds;
}

export interface ReturnIssuanceInput {
    issuanceId: number;
    returnedQuantity: number;
    outcome: 'returned_on_time' | 'returned_late' | 'returned_damaged';
    notes?: string | null;
}

export async function returnIssuance(
    organizationId: string,
    actorUserId: number,
    input: ReturnIssuanceInput,
): Promise<boolean> {
    const { notes } = issuanceFieldsOf(organizationId, { notes: input.notes });
    const { data: row } = await supabase.from('quartermaster_issuances')
        .select('id, status, inventory_id')
        .eq('id', input.issuanceId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!row) throw new Error('Issuance not found.');
    if (row.status !== 'active') return false;

    const { data, error } = await supabase.rpc('qm_return_issuance', {
        p_issuance_id: input.issuanceId,
        p_returned_qty: Math.trunc(Number(input.returnedQuantity)),
        p_outcome: input.outcome,
        p_actor_id: actorUserId,
        p_notes: notes,
    });
    handleSupabaseError({ error, message: 'Failed to close issuance' });
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId: input.issuanceId });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryId: row.inventory_id });
    return Number(data ?? 0) > 0;
}

export interface WriteOffIssuanceInput {
    issuanceId: number;
    outcome: 'lost' | 'destroyed_in_action';
    notes?: string | null;
}

export async function writeOffIssuance(
    organizationId: string,
    actorUserId: number,
    input: WriteOffIssuanceInput,
): Promise<boolean> {
    const { notes } = issuanceFieldsOf(organizationId, { notes: input.notes });
    const { data: row } = await supabase.from('quartermaster_issuances')
        .select('id, status')
        .eq('id', input.issuanceId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!row) throw new Error('Issuance not found.');
    if (row.status !== 'active') return false;

    const { data, error } = await supabase.rpc('qm_write_off_issuance', {
        p_issuance_id: input.issuanceId,
        p_outcome: input.outcome,
        p_actor_id: actorUserId,
        p_notes: notes,
    });
    handleSupabaseError({ error, message: 'Failed to write off issuance' });
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId: input.issuanceId });
    return Number(data ?? 0) > 0;
}

export interface ReturnBulkInput {
    lines: {
        issuanceId: number;
        returnedQuantity: number;
        outcome: 'returned_on_time' | 'returned_late' | 'returned_damaged';
    }[];
    notes?: string | null;
}

export async function returnIssuanceBulk(
    organizationId: string,
    actorUserId: number,
    input: ReturnBulkInput,
): Promise<number> {
    assertBulkLines(input.lines, 'return');
    const { notes } = issuanceFieldsOf(organizationId, { notes: input.notes });

    // Tenant scope: every issuance must live in this org. The stored proc
    // trusts this has been checked.
    const ids = Array.from(new Set(input.lines.map(l => l.issuanceId)));
    const { data: rows, error: scopeErr } = await supabase.from('quartermaster_issuances')
        .select('id, inventory_id')
        .eq('organization_id', organizationId)
        .in('id', ids);
    handleSupabaseError({ error: scopeErr, message: 'Failed to load issuances' });
    const validIds = new Set((rows || []).map((r: { id: number }) => r.id));
    const inventoryIds = Array.from(new Set((rows || []).map((r: { inventory_id: number }) => r.inventory_id)));
    for (const id of ids) {
        if (!validIds.has(id)) throw new Error(`Issuance ${id} not found in this org.`);
    }

    const payload = input.lines.map(l => ({
        issuance_id: l.issuanceId,
        returned_quantity: Math.trunc(Number(l.returnedQuantity)),
        outcome: l.outcome,
    }));

    const { data, error } = await supabase.rpc('qm_return_bulk', {
        p_actor_id: actorUserId,
        p_notes: notes,
        p_lines: payload,
    });
    handleSupabaseError({ error, message: 'Failed to close issuances' });
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceIds: ids });
    broadcastToOrg(organizationId, 'qm:inventory_update', { inventoryIds });
    return Number(data ?? 0);
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

/**
 * The overview's five figures. `withRecent`: the latest issuances name other members and their kit, so they ride only for
 * a viewer who holds qm:manage — everyone else gets an empty list. `pendingRequests` is what waits on a quartermaster: the
 * requests, and each open unit ask as one; a head count that fails fails the read.
 */
export async function getQuartermasterOverview(organizationId: string, opts: { withRecent?: boolean } = {}): Promise<QmOverview> {
    const orgId = requireUuid(organizationId, 'organizationId');
    // Single SQL aggregate call — replaces the previous "fetch entire inventory
    // + every open issuance row, sum in JS" pattern. Egress: ~5 numbers vs
    // potentially hundreds of KB of joined inventory rows.
    const [statsResult, unitAsks, recentIssuances] = await Promise.all([
        supabase.rpc('qm_overview_stats', { p_org_id: orgId }),
        supabase.from('qm_unit_asks').select('id', { count: 'exact', head: true }).eq('organization_id', orgId).eq('status', 'requested'),
        opts.withRecent === true ? listIssuances(orgId, { limit: 10 }) : Promise.resolve([] as QmIssuance[]),
    ]);
    handleSupabaseError({ error: statsResult.error, message: 'Failed to load overview stats' });
    handleSupabaseError({ error: unitAsks.error, message: 'Failed to count the unit asks' });
    const row: {
        total_items?: number | null;
        distinct_skus?: number | null;
        items_on_issue?: number | null;
        overdue_count?: number | null;
        pending_requests?: number | null;
    } = (statsResult.data && statsResult.data[0]) || {};
    return {
        totalItems: Number(row.total_items ?? 0),
        distinctSkus: Number(row.distinct_skus ?? 0),
        itemsOnIssue: Number(row.items_on_issue ?? 0),
        overdueCount: Number(row.overdue_count ?? 0),
        pendingRequests: Number(row.pending_requests ?? 0) + (unitAsks.count ?? 0),
        recentIssuances,
    };
}

// ---------------------------------------------------------------------------
// CSV export — inventory snapshot
// ---------------------------------------------------------------------------



export async function exportInventoryCsv(organizationId: string): Promise<string> {
    // Paged, with a ceiling and an in-band truncation notice — same shape as
    // exportLedgerCsv. One row past the ceiling is requested purely so "exactly
    // full" can be told apart from "there was more", which is a truncation we can
    // only report honestly if we can detect it.
    const rows: Awaited<ReturnType<typeof listInventory>> = [];
    let truncated = false;
    let offset = 0;
    for (;;) {
        const want = Math.min(INVENTORY_EXPORT_PAGE, MAX_INVENTORY_EXPORT_ROWS + 1 - rows.length);
        const page = await listInventory(organizationId, { includeArchived: false, limit: want, offset });
        rows.push(...page);
        if (page.length === 0) break;
        offset += page.length;
        if (rows.length > MAX_INVENTORY_EXPORT_ROWS) {
            rows.splice(MAX_INVENTORY_EXPORT_ROWS);
            truncated = true;
            break;
        }
        // NO SHORT-PAGE BREAK — deliberately, and this is a correction.
        //
        // A `if (page.length < want) break;` was here, justified by listInventory's own
        // JS clamp never returning a short page. That reasoning is wrong for the same
        // reason exportLedgerCsv's comment gives for the sibling this function claims to
        // mirror: PostgREST enforces its OWN server-side max-rows, so a request can come
        // back SHORT with no error at all. On such a page the loop would exit with
        // `truncated` still false — no warning, no TRUNCATED notice row, and a file that
        // looks complete. Advance by the rows actually received and stop only on an
        // EMPTY page.
    }
    const header = [
        'id', 'name', 'category', 'subcategory', 'location', 'condition',
        'quantity_on_hand', 'quantity_on_issue', 'acquired_at', 'notes',
    ];
    // csvDocument rather than a hand-rolled header join plus per-row `.map(csvCell)`,
    // so there is no per-cell opt-out to lose and the header is defused too.
    const body: unknown[][] = rows.map(r => [
        r.id,
        r.catalog?.name ?? r.customName ?? '',
        r.catalog?.category ?? '',
        r.catalog?.subcategory ?? '',
        r.location?.name ?? '',
        r.condition,
        r.quantityOnHand,
        r.quantityOnIssue,
        r.acquiredAt,
        r.notes,
    ]);

    if (truncated) {
        log.warn('inventory CSV export hit its row ceiling — the file is a partial window', {
            organizationId, ceiling: MAX_INVENTORY_EXPORT_ROWS, exported: rows.length,
        });
        // NOT silent, for the reason exportLedgerCsv gives: the caller downloads this
        // straight to disk and files it as the armoury inventory, so a partial file that
        // looks complete is the whole failure mode. Full-width so the document stays
        // rectangular through a spreadsheet import, and last so rows 1.N remain a clean,
        // parseable inventory.
        const notice = new Array(header.length).fill('');
        // `remedy` names the control THIS export has. It takes no range, so the kit's default
        // "Narrow the range" would name a control that does not exist.
        notice[0] = provenanceCsvRow({
            scope: 'partial', counted: rows.length, of: null, limit: MAX_INVENTORY_EXPORT_ROWS, what: 'items',
            remedy: 'Archive or narrow the armoury and re-export to see the rest.',
        }) ?? '';
        body.push(notice);
    }
    return csvDocument(header, body);
}

// ---------------------------------------------------------------------------
// Overdue kit, declining a request, chasing kit
// ---------------------------------------------------------------------------

/** The overdue list's cap. */
export const QM_OVERDUE_CAP = 200;

/**
 * Active kit past its due date, oldest due first, at most 200, with the EXACT total beside it. Every row names a
 * member and their kit, so it is for qm:manage holders only (the gate is the caller's: `qm:list_overdue` and the
 * `qm_overdue` subset). A failed read throws — never an empty list.
 */
export async function listOverdueIssuances(organizationId?: string): Promise<QmOverdueList> {
    if (!organizationId) throw new Error('listOverdueIssuances: organizationId is required');
    const nowIso = new Date().toISOString();
    const [rows, count] = await Promise.all([
        supabase.from('quartermaster_issuances')
            .select(ISSUANCE_SELECT)
            .eq('organization_id', organizationId)
            .eq('status', 'active')
            .not('due_back_at', 'is', null)
            .lt('due_back_at', nowIso)
            .order('due_back_at', { ascending: true })
            .order('id', { ascending: true })
            .limit(QM_OVERDUE_CAP),
        supabase.from('quartermaster_issuances')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('status', 'active')
            .not('due_back_at', 'is', null)
            .lt('due_back_at', nowIso),
    ]);
    handleSupabaseError({ error: rows.error, message: 'Failed to load overdue kit' });
    handleSupabaseError({ error: count.error, message: 'Failed to count overdue kit' });
    if (typeof count.count !== 'number') throw new Error('listOverdueIssuances: the count could not be read');
    const list = ((rows.data || []) as unknown as Parameters<typeof toQmIssuance>[0][]).map(toQmIssuance);
    return { rows: list, total: Math.max(count.count, list.length) };
}

/** Why a decline or a chase did not happen, in words (a conditional UPDATE matched no row). */
export type QmIssuanceMove = { applied: true; issuedToUserId: number } | { applied: false };

/** A kit request's id that is not a whole positive number: refused in words, 400, before any read or write. */
const kitRequestRefused = () => refusedDenial('Select a kit request.', { auditEvent: 'quartermaster.issuance.id_refused', httpStatus: 400, clientCode: 'ISSUANCE_ID' });

/**
 * A kit request's id as a client sent it, landed ONCE as a safe positive integer (a JSON number only: "12" and 12.5 are
 * refused, 400), so the write and the owed row's source id name the same request.
 */
export function kitRequestIdOf(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) throw kitRequestRefused();
    return raw;
}

/**
 * `qm:decline_issuance`: a REQUESTED issuance is declined with a reason the member reads (1–300 characters, 019
 * quartermaster_issuances_decline_reason_length). One conditional UPDATE — `status = 'requested'` in the WHERE,
 * `.select()` to see whether a row moved — so a second decline, a decline after a fulfil, or a foreign id moves
 * nothing and reports `applied: false`; the handler resolves the managers' owed-work row ONLY when a row moved.
 */
export async function declineIssuance(
    organizationId: string,
    actorUserId: number,
    issuanceId: number,
    reason: string,
): Promise<QmIssuanceMove> {
    if (!organizationId) throw new Error('declineIssuance: organizationId is required');
    if (!Number.isSafeInteger(issuanceId) || issuanceId <= 0) throw kitRequestRefused();
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('quartermaster_issuances')
        .update({
            status: 'declined',
            decline_reason: reason,
            declined_at: now,
            closed_by_user_id: actorUserId,
            updated_at: now,
        })
        .eq('id', issuanceId)
        .eq('organization_id', organizationId)
        .eq('status', 'requested')
        .select('id, issued_to_user_id');
    handleSupabaseError({ error, message: 'Failed to decline the kit request' });
    const row = (data ?? [])[0] as { id: number; issued_to_user_id: number } | undefined;
    if (!row) return { applied: false };
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId });
    return { applied: true, issuedToUserId: row.issued_to_user_id };
}

/**
 * `qm:withdraw_issuance`: a member takes back their own kit ask while it is still requested. The decline's shape: ONE conditional UPDATE
 * (this org, this id, status `requested`, and the ask the member's own: issued to them or asked by them) closes it `declined` with the
 * fixed reason "Withdrawn." and the member as its closer, so 019's CHECK is untouched. A repeat, a lost race (issued or declined first),
 * another member's ask, another org's or none moves nothing and reports `applied: false`, alike (no oracle); the handler resolves the
 * managers' owed-work row ONLY when a row moved.
 */
export async function withdrawIssuance(organizationId: string, memberId: number, issuanceId: number): Promise<{ applied: boolean }> {
    if (!organizationId) throw new Error('withdrawIssuance: organizationId is required');
    if (!Number.isSafeInteger(memberId) || memberId <= 0) throw new Error('withdrawIssuance: memberId is required');
    if (!Number.isSafeInteger(issuanceId) || issuanceId <= 0) throw kitRequestRefused();
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('quartermaster_issuances')
        .update({
            status: 'declined',
            decline_reason: QM_WITHDRAWN_REASON,
            declined_at: now,
            closed_by_user_id: memberId,
            updated_at: now,
        })
        .eq('id', issuanceId)
        .eq('organization_id', organizationId)
        .eq('status', 'requested')
        .or(`issued_to_user_id.eq.${memberId},requested_by_user_id.eq.${memberId}`)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw the kit request' });
    if (!(data ?? [])[0]) return { applied: false };
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId });
    return { applied: true };
}

/**
 * `qm:chase_issuance`: a manual reminder about ACTIVE kit past its due date, at most once in CHASE_INTERVAL_HOURS
 * per item, recorded as "chased {n} times". Claim-first: the UPDATE carries the count it read (a compare-and-set),
 * the status, the due predicate and the 24-hour floor, so two managers chasing at once move it once and only the
 * winner tells the holder.
 */
export async function chaseIssuance(
    organizationId: string,
    issuanceId: number,
    intervalHours: number,
): Promise<QmIssuanceMove> {
    if (!organizationId) throw new Error('chaseIssuance: organizationId is required');
    if (!Number.isSafeInteger(issuanceId) || issuanceId <= 0) throw new Error('Select the kit.');
    const { data: row, error: readErr } = await supabase.from('quartermaster_issuances')
        .select('id, status, due_back_at, chase_count, last_chased_at')
        .eq('id', issuanceId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load the kit' });
    if (!row) throw new Error('That kit is no longer on issue.');
    const now = Date.now();
    if (row.status !== 'active') throw new Error('That kit is no longer on issue.');
    if (!row.due_back_at || Date.parse(row.due_back_at) >= now) throw new Error('That kit is not overdue.');
    const floor = new Date(now - intervalHours * 3_600_000).toISOString();
    if (row.last_chased_at && row.last_chased_at > floor) throw new Error('A reminder was already sent in the last 24 hours.');
    const nowIso = new Date(now).toISOString();
    let q = supabase.from('quartermaster_issuances')
        .update({ chase_count: Number(row.chase_count ?? 0) + 1, last_chased_at: nowIso, updated_at: nowIso })
        .eq('id', issuanceId)
        .eq('organization_id', organizationId)
        .eq('status', 'active')
        .eq('chase_count', Number(row.chase_count ?? 0))
        .lt('due_back_at', nowIso);
    q = row.last_chased_at ? q.lt('last_chased_at', floor) : q.is('last_chased_at', null);
    const { data, error } = await q.select('id, issued_to_user_id');
    handleSupabaseError({ error, message: 'Failed to chase the kit' });
    const moved = (data ?? [])[0] as { id: number; issued_to_user_id: number } | undefined;
    if (!moved) return { applied: false };
    broadcastToOrg(organizationId, 'qm:issuance_update', { issuanceId });
    return { applied: true, issuedToUserId: moved.issued_to_user_id };
}

// ===========================================================================
// ===========================================================================
// PLATFORM ITEM CATALOG (UEX-sourced, platform-admin only)
// ===========================================================================
// Platform rows live in quartermaster_catalog with source='platform' and
// organization_id IS NULL. Tenant listCatalog() already merges them via
// the .or(...) query at the top of this file. The new editable category
// lookup is in quartermaster_platform_categories.

export async function listPlatformItemCategories(): Promise<QmPlatformCategory[]> {
    const { data, error } = await supabase.from('quartermaster_platform_categories')
        .select('id, uex_category_id, uex_category_name, uex_section, display_name, sort_order, is_hidden, created_at, updated_at')
        .order('sort_order', { ascending: true })
        .order('display_name', { ascending: true });
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load quartermaster platform categories' });
    return (data || []).map(toQmPlatformCategory);
}

export async function updatePlatformItemCategory(id: number, patch: Record<string, unknown>) {
    if (!Object.keys(patch).length) throw new Error('No updatable fields provided');
    patch.updated_at = new Date().toISOString();
    const { data: wrote, error } = await supabase.from('quartermaster_platform_categories')
        .update(patch)
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update quartermaster platform category' });
    assertPlatformWroteRow(wrote);
}

export async function deletePlatformItemCategory(id: number) {
    const count = await checkedCount(supabase.from('quartermaster_catalog')
        .select('id', { count: 'exact', head: true })
        .eq('platform_category_id', id), "Couldn't count the items in this category. Nothing was deleted.");
    if (count > 0) {
        throw new Error(`Cannot delete: ${count} item row(s) reference this category. Reassign first.`);
    }
    const { data: gone, error } = await supabase.from('quartermaster_platform_categories')
        .delete()
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete quartermaster platform category' });
    assertPlatformWroteRow(gone);
}

export interface ListPlatformItemsOptions {
    search?: string;
    platformCategoryId?: number | null;
    hideVehicleItems?: boolean;
    limit?: number;
    offset?: number;
}

/** What the platform items' search box looks in, for the list and its count. */
const ITEM_SEARCH_COLS = ['name', 'subcategory', 'company_name'] as const;

/**
 * Paginated, filtered server-side read for the admin item catalog. Replaces
 * the eager bulk fetch — typical egress drops from ~5MB (5600 rows) to ~50 KB
 * (50 rows) per visit.
 */
export async function getPlatformItemCatalog(opts: ListPlatformItemsOptions = {}): Promise<QmPlatformItem[]> {
    const search = listSearchOf(opts.search, ITEM_SEARCH_COLS);
    if (search.rows === 'none') return [];
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const offset = Math.max(opts.offset ?? 0, 0);
    let qb = supabase.from('quartermaster_catalog').select('id, slug, name, category, subcategory, attributes, thumbnail_url, wiki_url, external_uuid, external_id, is_vehicle_item, is_commodity, is_harvestable, screenshot_url, store_url, company_name, vehicle_name, quality, size_label, color, color2, game_version, platform_category_id, last_synced_at, created_at, updated_at').eq('source', 'platform');
    if (search.rows === 'matching') qb = qb.or(search.or);
    if (opts.platformCategoryId != null) qb = qb.eq('platform_category_id', opts.platformCategoryId);
    if (opts.hideVehicleItems) qb = qb.eq('is_vehicle_item', false);
    qb = qb.order('name', { ascending: true }).range(offset, offset + limit - 1);
    const { data, error } = await qb;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load platform item catalog' });
    return (data || []).map(toQmPlatformItem);
}

/** One page of the items, each with how many inventory rows name it in every org: exact, or the read throws. */
export async function getPlatformItemCatalogWithUsage(opts: ListPlatformItemsOptions = {}): Promise<QmPlatformItemWithUsage[]> {
    const items = await getPlatformItemCatalog(opts);
    if (!items.length) return [];
    const ids = items.map((i) => i.id);
    const usageMap = await usesByEntry<{ id: number; catalog_id: number | null }>({
        what: 'quartermaster_inventory item usage', words: "Couldn't count the inventory using these items.", ids, entryOf: (r) => r.catalog_id,
        page: (after, size, withCount) => {
            let q = supabase.from('quartermaster_inventory').select('id, catalog_id', withCount ? { count: 'exact' } : undefined).in('catalog_id', ids);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        },
        countOne: (id) => supabase.from('quartermaster_inventory').select('id', { count: 'exact', head: true }).eq('catalog_id', id),
    });
    return items.map((i) => ({ ...i, usageCount: usageMap.get(i.id) || 0 }));
}

/**
 * Server-side count for stats + pagination. Same filter shape as the listing
 * function; uses count-only query so no row payload is sent over the wire.
 */
export async function getPlatformItemCatalogCount(opts: ListPlatformItemsOptions = {}): Promise<number> {
    const search = listSearchOf(opts.search, ITEM_SEARCH_COLS);
    if (search.rows === 'none') return 0;
    let qb = supabase.from('quartermaster_catalog').select('id', { count: 'exact', head: true }).eq('source', 'platform');
    if (search.rows === 'matching') qb = qb.or(search.or);
    if (opts.platformCategoryId != null) qb = qb.eq('platform_category_id', opts.platformCategoryId);
    if (opts.hideVehicleItems) qb = qb.eq('is_vehicle_item', false);
    const { count, error } = await qb;
    if (error && error.code === '42P01') return 0;
    handleSupabaseError({ error, message: 'Failed to count platform items' });
    if (typeof count !== 'number') throw new Error("Couldn't count the items. Try again.");
    return count;
}

// ---------------------------------------------------------------------------
// UEX item sync — CHUNKED by category.
//
// That put the old single-request sync over Cloudflare's 100s origin-response
// budget: CF returned an HTML 524 the browser could not parse into an error,
// surfacing as the bare "Portal Action … failed" fallback with no server-side
// clue. The fetch cost is irreducible (quota-bound), so the only fix is to stop
// doing it in one request.
//
// Chunking is by a GROUP of categories, not one-per-request, deliberately. Each
// chunk is ~5-10s.
//
// The cursor is the last-processed CATEGORY ID (exclusive lower bound) over an
// id-sorted list, not an array index: stable if UEX adds a category mid-sweep,
// and correct even when consecutive chunks land on different server processes
// with different module-level category caches.
// ---------------------------------------------------------------------------

/** Categories processed per chunked sync request. */
export const ITEM_SYNC_CATEGORY_CHUNK = 6;
const ITEM_SYNC_CATEGORY_CHUNK_MAX = 20;

/**
 * Bounds the per-row upsert fallback. A batch that fails for a SYSTEMATIC reason
 * (missing column, ON CONFLICT target mismatch) would otherwise retry every row
 * individually, turning ~20 round-trips into ~2000 sequential ones — which
 * re-creates the very timeout chunking exists to prevent, and buries the real
 * error. Past the budget we stop retrying and report the rows as unattempted.
 */
const MAX_ROW_FALLBACK_ERRORS = 25;
/**
 * The same budget expressed in attempts, so a batch failure whose rows all
 * succeed individually can't retry forever (see the fallback loop). Sized to
 * absorb a couple of genuinely-bad batches without approaching the timeout.
 */
const MAX_ROW_FALLBACK_ATTEMPTS = 300;

export interface CategorySyncChunkProgress {
    /** Total UEX item categories in the sweep (denominator for progress). */
    totalCategories: number;
    /** Categories processed by THIS chunk (numerator increment). */
    chunkCategories: number;
    /** Pass back as `cursorCategoryId` for the next chunk; null when finished. */
    nextCursorCategoryId: number | null;
    done: boolean;
}

export interface ItemCatalogSyncChunkResult extends CategorySyncChunkProgress {
    itemsSynced: number;
    itemsSkipped: number;
    itemErrors: number;
    /** Rows not attempted because the per-row fallback budget was exhausted. */
    itemsUnattempted: number;
    fallbackAborted: boolean;
    categoriesInserted: number;
    categoriesUpdated: number;
    /** Category rows that failed to insert/update — their items sync uncategorized. */
    categoryErrors: number;
    fetchErrors: Array<{ categoryId: number; categoryName: string; message: string }>;
}

export interface ItemAttributesSyncChunkResult extends CategorySyncChunkProgress {
    itemsWithAttributes: number;
    itemsUpdated: number;
    itemErrors: number;
    fetchErrors: Array<{ categoryId: number; categoryName: string; message: string }>;
}

/**
 * A junk/absent cursor means "start from the beginning", never a NaN comparison.
 * This trio IS the server half of the cursor contract, and an off-by-one here
 * silently skips a category's items.
 */
export function normalizeCursor(raw: unknown): number | null {
    // Type-check BEFORE Number(): the bare coercion turns `true` into 1 (silently
    // skipping category 1) and '' / [] into 0. Only a number or a numeric string
    // is a cursor; everything else restarts the sweep.
    if (typeof raw !== 'number' && typeof raw !== 'string') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
}

export function clampChunkSize(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) return ITEM_SYNC_CATEGORY_CHUNK;
    return Math.min(n, ITEM_SYNC_CATEGORY_CHUNK_MAX);
}

/** Id-sorted so the cursor is deterministic across processes and re-syncs. */
async function getSortedUexItemCategories(): Promise<UexCategory[]> {
    const all = await fetchUexCategories();
    return all.filter(c => c.type === 'item').sort((a, b) => a.id - b.id);
}

/**
 * Slice the categories this chunk owns, and report what remains after it. An
 * empty slice yields done=true, so an over-run cursor terminates the client loop
 * instead of spinning.
 */
export function sliceCategoryChunk(categories: UexCategory[], cursor: number | null, chunkSize: number): {
    chunk: UexCategory[];
    progress: CategorySyncChunkProgress;
} {
    const pending = categories.filter(c => cursor === null || c.id > cursor);
    const chunk = pending.slice(0, chunkSize);
    const done = chunk.length === 0 || chunk.length === pending.length;
    return {
        chunk,
        progress: {
            totalCategories: categories.length,
            chunkCategories: chunk.length,
            nextCursorCategoryId: done ? null : chunk[chunk.length - 1].id,
            done,
        },
    };
}

/**
 * Upsert item-type UEX categories into quartermaster_platform_categories by
 * uex_category_id. Admin-edited display_name / sort_order / is_hidden are
 * PRESERVED across re-syncs (only uex_category_name and uex_section refresh).
 * The whole list runs on the first chunk; later chunks re-run it ONLY for
 * categories they are about to write items for that have no row yet.
 *
 * Failures are counted and logged, never silently dropped: a category with no
 * row makes every one of its items land with a null platform_category_id, which
 * un-categorizes them in the armoury facets while the sync still reports clean.
 */
async function upsertUexItemCategories(categories: UexCategory[]): Promise<{ inserted: number; updated: number; errors: number }> {
    const existingByUexId = await loadPlatformCategoryFkLookup();

    let inserted = 0;
    let updated = 0;
    let errors = 0;
    for (const cat of categories) {
        const existingId = existingByUexId.get(cat.id);
        if (existingId !== undefined) {
            const { error } = await supabase.from('quartermaster_platform_categories')
                .update({
                    uex_category_name: cat.name,
                    uex_section: cat.section || null,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', existingId);
            if (error) {
                errors++;
                log.warn('platform category update failed', { uexCategoryId: cat.id, code: error.code });
            } else updated++;
        } else {
            // No .select() — the caller reads the FK map back via
            // loadPlatformCategoryFkLookup, so the inserted row is not needed here.
            const { error } = await supabase.from('quartermaster_platform_categories')
                .insert({
                    uex_category_id: cat.id,
                    uex_category_name: cat.name,
                    uex_section: cat.section || null,
                    display_name: cat.name,
                });
            if (error) {
                errors++;
                log.warn('platform category insert failed', { uexCategoryId: cat.id, code: error.code });
            } else inserted++;
        }
    }
    return { inserted, updated, errors };
}

/**
 * uex_category_id -> quartermaster_platform_categories.id, for the item FK.
 *
 * THROWS on a read failure rather than returning the empty map Supabase's
 * `data: null` would produce. An empty map is indistinguishable from "no
 * categories exist", and mapUexItemToQmRow degrades a lookup miss to
 * `platform_category_id: null` — so a swallowed error here would make the
 * chunk's ON CONFLICT DO UPDATE overwrite a correct FK with NULL on every row
 * it touches, counted as itemsSynced with zero itemErrors. Fail closed.
 */
async function loadPlatformCategoryFkLookup(): Promise<Map<number, number>> {
    const { data, error } = await supabase.from('quartermaster_platform_categories')
        .select('id, uex_category_id');
    if (error) {
        log.error('platform category FK lookup failed', { code: error.code });
        throw new Error('Failed to load the platform category lookup; item sync aborted to avoid writing null categories.');
    }
    const m = new Map<number, number>();
    for (const r of (data || [])) m.set(r.uex_category_id, r.id);
    return m;
}

/**
 * One row per uuid, the last one UEX listed (what two upserts would leave). UEX lists some uuids under two ids, and one
 * statement cannot write a row twice (21000), so one pair failed its whole batch and spent the per-row budget.
 */
function oneRowPerUuid(rows: Record<string, unknown>[], names: string[]): { rows: Record<string, unknown>[]; names: string[] } {
    const lastAt = new Map<unknown, number>();
    rows.forEach((row, i) => lastAt.set(row.external_uuid, i));
    const keep = rows.map((row, i) => lastAt.get(row.external_uuid) === i);
    return { rows: rows.filter((_, i) => keep[i]), names: names.filter((_, i) => keep[i]) };
}

/**
 * A game update gives an item a new uuid under the same UEX id. The upsert keys on the uuid, so it would insert a second row
 * and be refused on external_id (23505) at every sync. The row held under that id takes the new uuid first: the same row, so
 * an org's stock lines on it stay. A failed read or write changes nothing, and the upsert reports the row as it did.
 */
async function adoptChangedUuids(rows: ReadonlyArray<Record<string, unknown>>): Promise<number> {
    const uuidOf = new Map<number, string>();
    for (const row of rows) {
        if (typeof row.external_id === 'number' && typeof row.external_uuid === 'string') uuidOf.set(row.external_id, row.external_uuid);
    }
    const externalIds = [...uuidOf.keys()];
    let adopted = 0;
    for (let i = 0; i < externalIds.length; i += 100) {
        const ids = externalIds.slice(i, i + 100);
        const { data, error } = await supabase.from('quartermaster_catalog')
            .select('id, external_id, external_uuid')
            .eq('source', 'platform')
            .in('external_id', ids)
            .limit(ids.length);
        if (error) {
            log.warn('uex changed uuids not read', { code: error.code });
            continue;
        }
        for (const held of data ?? []) {
            const uuid = held.external_id === null ? undefined : uuidOf.get(held.external_id);
            if (!uuid || held.external_uuid === uuid) continue;
            const { error: moveError } = await supabase.from('quartermaster_catalog')
                .update({ external_uuid: uuid })
                .eq('id', held.id)
                .eq('source', 'platform');
            if (moveError) log.warn('uex changed uuid not taken', { externalId: held.external_id, code: moveError.code });
            else adopted++;
        }
    }
    return adopted;
}

/**
 * Sync ONE chunk of the UEX item catalog. Call with no cursor to start (which
 * also upserts the category table), then keep passing the returned
 * `nextCursorCategoryId` until `done`. Per-category fetch errors are captured,
 * never thrown — one bad category must not abort the sweep.
 */
export async function syncPlatformItemCatalog(
    opts: { cursorCategoryId?: number | null; chunkSize?: number } = {}
): Promise<ItemCatalogSyncChunkResult> {
    const cursor = normalizeCursor(opts.cursorCategoryId);
    const chunkSize = clampChunkSize(opts.chunkSize);
    const itemCategories = await getSortedUexItemCategories();

    let categoriesInserted = 0;
    let categoriesUpdated = 0;
    let categoryErrors = 0;
    if (cursor === null) {
        const r = await upsertUexItemCategories(itemCategories);
        categoriesInserted = r.inserted;
        categoriesUpdated = r.updated;
        categoryErrors = r.errors;
    }
    // Rebuilt per chunk from the DB (one read) rather than re-writing 66 rows.
    let catFkLookup = await loadPlatformCategoryFkLookup();

    const { chunk, progress } = sliceCategoryChunk(itemCategories, cursor, chunkSize);

    // A category whose items THIS chunk writes must have a row first, else every
    // one of those items lands with a null FK. Two ways that happens even though
    // chunk 1 upserted the whole list: UEX published a category mid-sweep (each
    // chunk re-reads the category list, and the module cache is per-process with
    // a 1h TTL, so a later chunk legitimately sees more than chunk 1 did), or a
    // chunk-1 insert failed. Normally zero extra queries — it's a Set miss.
    const missingCategories = chunk.filter(c => !catFkLookup.has(c.id));
    if (missingCategories.length > 0) {
        log.warn('categories missing from the platform table mid-sweep — upserting before writing their items', {
            uexCategoryIds: missingCategories.map(c => c.id),
        });
        const r = await upsertUexItemCategories(missingCategories);
        categoriesInserted += r.inserted;
        categoriesUpdated += r.updated;
        categoryErrors += r.errors;
        catFkLookup = await loadPlatformCategoryFkLookup();
    }
    // Belt-and-braces: never write a chunk's items against an empty lookup.
    if (chunk.length > 0 && catFkLookup.size === 0) {
        throw new Error('Platform category table is empty; item sync aborted to avoid writing null categories.');
    }

    const fetchErrors: ItemCatalogSyncChunkResult['fetchErrors'] = [];
    const fetchedRows: Record<string, unknown>[] = [];
    const fetchedNames: string[] = [];
    let itemsSkipped = 0;

    for (const cat of chunk) {
        try {
            const batch = await fetchUexItemsForCategory(cat.id);
            for (const item of batch) {
                const row = mapUexItemToQmRow(item, catFkLookup);
                if (!row) { itemsSkipped++; continue; }
                fetchedRows.push(row);
                fetchedNames.push(item.name || '?');
            }
        } catch (e: unknown) {
            // Our words, never the catalogue service's (or the network's): the status our own helper put in its words, if any.
            const status = e instanceof Error ? Number(/^UEX API \S+ returned (\d{3})\.$/.exec(e.message)?.[1] ?? NaN) : NaN;
            const code = typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : (e instanceof Error ? e.name : null);
            const message = `No response from the catalogue service for this category.${Number.isFinite(status) ? ` Status ${status}.` : ''}`;
            fetchErrors.push({ categoryId: cat.id, categoryName: cat.name, message });
            log.warn('item category fetch failed', { categoryId: cat.id, status: Number.isFinite(status) ? status : null, code });
        }
    }

    const { rows: rowsToWrite, names: rowOriginalNames } = oneRowPerUuid(fetchedRows, fetchedNames);
    itemsSkipped += fetchedRows.length - rowsToWrite.length;
    const uuidsChanged = await adoptChangedUuids(rowsToWrite);

    // Batched upserts — a chunk is still ~1-2k rows, too many for single round-trips.
    const ITEM_BATCH_SIZE = 100;
    let itemsSynced = 0;
    let itemErrors = 0;
    let itemsUnattempted = 0;
    let fallbackAborted = false;
    // Attempts, not just failures — a batch can fail for a reason its individual
    // rows don't reproduce (a duplicate uuid inside one batch, a timeout on the
    // wide write), in which case every row succeeds, `itemErrors` never moves,
    // and an error-only budget would let the fallback run unbounded: exactly the
    // sequential round-trip storm this chunking exists to prevent.
    let rowFallbackAttempts = 0;
    const fallbackExhausted = () =>
        itemErrors >= MAX_ROW_FALLBACK_ERRORS || rowFallbackAttempts >= MAX_ROW_FALLBACK_ATTEMPTS;

    for (let i = 0; i < rowsToWrite.length; i += ITEM_BATCH_SIZE) {
        const batch = rowsToWrite.slice(i, i + ITEM_BATCH_SIZE);
        const { error } = await supabase.from('quartermaster_catalog')
            .upsert(batch, { onConflict: 'external_uuid' });
        if (!error) {
            itemsSynced += batch.length;
            continue;
        }
        // Batch failed — retry per row so one bad row doesn't cost the batch,
        // but only while the fallback budget holds.
        if (fallbackExhausted()) {
            itemsUnattempted += batch.length;
            fallbackAborted = true;
            continue;
        }
        for (let j = 0; j < batch.length; j++) {
            if (fallbackExhausted()) {
                itemsUnattempted += batch.length - j;
                fallbackAborted = true;
                break;
            }
            const row = batch[j];
            const name = rowOriginalNames[i + j];
            rowFallbackAttempts++;
            const { error: rowErr } = await supabase.from('quartermaster_catalog')
                .upsert(row, { onConflict: 'external_uuid' });
            if (rowErr) {
                itemErrors++;
                if (itemErrors <= 5) log.warn('uex item upsert failed', { name, externalUuid: row.external_uuid, code: rowErr.code });
            } else {
                itemsSynced++;
            }
        }
    }

    if (fallbackAborted) {
        log.error('uex item sync aborted per-row fallback — likely a systematic upsert failure', {
            itemErrors, itemsUnattempted, rowFallbackAttempts, chunkCategories: progress.chunkCategories,
        });
    }
    log.info('uex item sync chunk done', {
        ...progress, itemsSynced, itemsSkipped, itemErrors, itemsUnattempted, uuidsChanged,
        categoriesInserted, categoriesUpdated, categoryErrors, categoryFetchErrors: fetchErrors.length,
    });
    return {
        ...progress,
        itemsSynced,
        itemsSkipped,
        itemErrors,
        itemsUnattempted,
        fallbackAborted,
        categoriesInserted,
        categoriesUpdated,
        categoryErrors,
        fetchErrors,
    };
}

/**
 * Populates quartermaster_catalog.attributes from the UEX /items_attributes EAV
 * endpoint, matched by external_id (= UEX id_item). Fold each item's rows into a
 * { attribute_name: value } map, then update the matching platform catalog row.
 * Independent of syncPlatformItemCatalog (which no longer touches attributes), so
 * order does not matter and an item re-sync never wipes attribute data.
 *
 * CHUNKED by category on the same cursor contract as syncPlatformItemCatalog.
 * Call with no cursor, then keep passing `nextCursorCategoryId` until `done`.
 */
export async function syncPlatformItemAttributes(
    opts: { cursorCategoryId?: number | null; chunkSize?: number } = {}
): Promise<ItemAttributesSyncChunkResult> {
    const cursor = normalizeCursor(opts.cursorCategoryId);
    const chunkSize = clampChunkSize(opts.chunkSize);
    const itemCategories = await getSortedUexItemCategories();
    const { chunk, progress } = sliceCategoryChunk(itemCategories, cursor, chunkSize);

    // Fold EAV rows into external_id -> { attribute_name: value }.
    const fetchErrors: ItemAttributesSyncChunkResult['fetchErrors'] = [];
    const byItem = new Map<number, Record<string, string>>();
    for (const cat of chunk) {
        let attributes: Awaited<ReturnType<typeof fetchUexItemAttributesForCategory>>;
        try {
            attributes = await fetchUexItemAttributesForCategory(cat.id);
        } catch (e: unknown) {
            // Our words, never the catalogue service's (or the network's): the status our own helper put in its words, if any.
            const status = e instanceof Error ? Number(/^UEX API \S+ returned (\d{3})\.$/.exec(e.message)?.[1] ?? NaN) : NaN;
            const code = typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : (e instanceof Error ? e.name : null);
            const message = `No response from the catalogue service for this category.${Number.isFinite(status) ? ` Status ${status}.` : ''}`;
            fetchErrors.push({ categoryId: cat.id, categoryName: cat.name, message });
            log.warn('item attributes category fetch failed', { categoryId: cat.id, status: Number.isFinite(status) ? status : null, code });
            continue;
        }
        for (const a of attributes) {
            if (a.id_item == null || !a.attribute_name) continue;
            let m = byItem.get(a.id_item);
            if (!m) { m = {}; byItem.set(a.id_item, m); }
            m[a.attribute_name] = a.value == null ? '' : String(a.value);
        }
    }

    // Update each platform row's attributes, matched by external_id + source.
    // Chunked concurrency keeps the batch quick without hammering the pool.
    const entries = [...byItem.entries()];
    const CHUNK = 25;
    let itemsUpdated = 0;
    let itemErrors = 0;
    for (let i = 0; i < entries.length; i += CHUNK) {
        const chunk = entries.slice(i, i + CHUNK);
        const results = await Promise.all(chunk.map(async ([externalId, attrs]) => {
            const { error, count } = await supabase.from('quartermaster_catalog')
                .update({ attributes: attrs, updated_at: new Date().toISOString() }, { count: 'exact' })
                .eq('external_id', externalId)
                .eq('source', 'platform');
            return { error, count: count ?? 0 };
        }));
        for (const r of results) {
            if (r.error) { itemErrors++; if (itemErrors <= 5) log.warn('uex attribute update failed', { code: r.error.code }); }
            else if (r.count > 0) itemsUpdated++;
        }
    }

    log.info('uex attribute sync chunk done', {
        ...progress, itemsWithAttributes: byItem.size, itemsUpdated, itemErrors,
        categoryFetchErrors: fetchErrors.length,
    });
    return { ...progress, itemsWithAttributes: byItem.size, itemsUpdated, itemErrors, fetchErrors };
}

const QM_PLATFORM_PROTECTED_FIELDS = new Set([
    'id', 'organization_id', 'source', 'created_at',
]);

export async function updatePlatformItem(id: number, patch: Record<string, unknown>) {
    const safe: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
        if (QM_PLATFORM_PROTECTED_FIELDS.has(k)) continue;
        safe[k] = v;
    }
    if (!Object.keys(safe).length) throw new Error('No updatable fields provided');
    safe.updated_at = new Date().toISOString();
    const { data: wrote, error } = await supabase.from('quartermaster_catalog')
        .update(safe)
        .eq('id', id)
        .eq('source', 'platform')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update platform item' });
    assertPlatformWroteRow(wrote);
}

export async function deletePlatformItem(id: number) {
    // A level in any org names the item (ON DELETE RESTRICT): refused in words, like the inventory below.
    const levels = await levelsNaming(id, null);
    if (levels > 0) {
        throw new Error(`Cannot delete: ${levels} stock level(s) name this item. Use merge to move them first.`);
    }
    const count = await checkedCount(supabase.from('quartermaster_inventory')
        .select('id', { count: 'exact', head: true })
        .eq('catalog_id', id), "Couldn't count the inventory using this item. Nothing was deleted.");
    if (count > 0) {
        throw new Error(`Cannot delete: ${count} inventory row(s) reference this item. Use merge to reassign them first.`);
    }
    // Every org's open supply asks on it close first (their key CASCADEs), or the delete stops.
    const { closeSupplyAsksOfPlatformItem } = await import('./logisticsSupply.js');
    await closeSupplyAsksOfPlatformItem(id);
    const { data: gone, error } = await supabase.from('quartermaster_catalog')
        .delete()
        .eq('id', id)
        .eq('source', 'platform')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete platform item' });
    assertPlatformWroteRow(gone);
}

export async function mergePlatformItems(keepId: number, deleteId: number) {
    if (keepId === deleteId) throw new Error('Cannot merge an item with itself');
    // Verify both rows are platform rows before reassigning.
    const { data: rows, error: lookupErr } = await supabase.from('quartermaster_catalog')
        .select('id, source')
        .in('id', [keepId, deleteId]);
    handleSupabaseError({ error: lookupErr, message: 'Failed to look up items to merge' });
    if ((rows || []).length !== 2 || (rows || []).some(r => r.source !== 'platform')) {
        throw new Error('Both items must exist and be platform rows.');
    }

    // Every org's open supply asks on the item going close first (their key CASCADEs), or the merge stops with nothing moved. A
    // manager asks again on the item kept: its one-open-ask index could refuse a move, and an offer names what the member saw.
    const { closeSupplyAsksOfPlatformItem } = await import('./logisticsSupply.js');
    await closeSupplyAsksOfPlatformItem(deleteId);

    // The levels move to the item kept BEFORE the inventory does, so a failed move leaves nothing re-pointed. Where an
    // org keeps a level of both items at one place, the kept item's level stands and the other goes.
    await moveLevelsForMerge(keepId, deleteId);
    await moveNames('items', keepId, deleteId);

    const { error: reassignErr } = await supabase.from('quartermaster_inventory')
        .update({ catalog_id: keepId })
        .eq('catalog_id', deleteId);
    handleSupabaseError({ error: reassignErr, message: 'Failed to reassign inventory during merge' });

    const { error: delErr } = await supabase.from('quartermaster_catalog')
        .delete()
        .eq('id', deleteId)
        .eq('source', 'platform');
    handleSupabaseError({ error: delErr, message: 'Failed to delete merged item' });

    return { merged: true };
}

/** Every org's levels of `deleteId` re-keyed to `keepId`; a level both items have at one place keeps keepId's. */
async function moveLevelsForMerge(keepId: number, deleteId: number): Promise<void> {
    type LevelRow = { id: number; organization_id: string; location_id: number };
    const read = (catalogId: number) => readExactly<LevelRow>('the stock levels of a merged item', 20_000,
        () => supabase.from('quartermaster_levels').select('id', { count: 'exact', head: true }).eq('catalog_id', catalogId),
        (from, to) => supabase.from('quartermaster_levels').select('id, organization_id, location_id')
            .eq('catalog_id', catalogId).order('id', { ascending: true }).range(from, to));
    const going = await read(deleteId);
    if (going.length === 0) return;
    const kept = new Set((await read(keepId)).map((l) => `${l.organization_id}:${l.location_id}`));
    const clash = going.filter((l) => kept.has(`${l.organization_id}:${l.location_id}`)).map((l) => l.id);
    for (let i = 0; i < clash.length; i += 500) {
        const { error } = await supabase.from('quartermaster_levels').delete()
            .in('id', clash.slice(i, i + 500)).eq('catalog_id', deleteId);
        handleSupabaseError({ error, message: 'Failed to merge the stock levels' });
    }
    const { error } = await supabase.from('quartermaster_levels').update({ catalog_id: keepId }).eq('catalog_id', deleteId);
    handleSupabaseError({ error, message: 'Failed to merge the stock levels' });
}

export async function repairPlatformItemCatalogDuplicates() {
    // Same as commodities: external_uuid is UNIQUE so true UEX dupes can't
    // exist. Report rows sharing slug/name as informational only.
    const rows = await wholeCatalogue<{ id: number; slug: string; name: string; external_uuid: string | null }>('quartermaster_catalog duplicate check',
        (after, size, withCount) => {
            let q = supabase.from('quartermaster_catalog').select('id, slug, name, external_uuid', withCount ? { count: 'exact' } : undefined).eq('source', 'platform');
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        });
    const bySlug = new Map<string, Array<{ id: number; name: string; external_uuid: string | null }>>();
    for (const r of rows) {
        if (!bySlug.has(r.slug)) bySlug.set(r.slug, []);
        bySlug.get(r.slug)!.push({ id: r.id, name: r.name, external_uuid: r.external_uuid });
    }
    const summary: string[] = [];
    let groupsFound = 0;
    for (const [slug, group] of bySlug) {
        if (group.length > 1) {
            groupsFound++;
            summary.push(`Slug "${slug}" used by ${group.length} platform rows: ${group.map(g => `id=${g.id}(uuid=${g.external_uuid})`).join(', ')}`);
        }
    }
    return { groupsFound, summary };
}
