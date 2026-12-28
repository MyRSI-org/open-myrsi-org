import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial, RenderableDenial, isOpaqueServerError, refusedDenial } from '../errors.js';
import { assertWroteRow, auditId, recordGoneDenial } from './recordGone.js';
import { throwIfNameTaken } from './nameTaken.js';
import { assertPlatformWroteRow } from './platformRecordGone.js';
import { log as baseLog } from '../log.js';
import { moveNames } from '../listJoins.js';
import { requireUuid, escapeLikePattern, listSearchOf } from '../pgrest.js';
import { checkedCount, usesByEntry, wholeCatalogue } from './catalogueCounts.js';
import { STOCK_SEARCH_READ_MAX, stockItemsOf, stockSearchRows, type StockItem, type StockLine } from '../logistics/stockItems.js';
import { toWarehousePlatformCommodity, toWarehousePlatformCategory } from './mappers.js';
import { assertPlaceLive } from './places.js';
import { assertStockChange, throwIfLineFull } from './stockLine.js';
import { clampApproval, reasonProblem, priceProblem, supplyQuantityProblem, WITHDRAWAL_REASON_MAX, MEMBER_OPEN_ASKS_MAX, WITHDRAWAL_NOTES_MAX, STOCK_NOTES_MAX, notesOf, notesProblem } from '../logistics/rules.js';
import type { Tables } from './rows.js';
import { orgsWithheldFrom } from './alliances/reads/partners.js';
import type { IntelReaderSource } from '../intelReader.js';
import { PARTNER_WITHHELD_LABEL } from '../guestLabel.js';
import { listMetaOf } from '../listMeta.js';
import {
    HISTORY_MATCH_MAX, afterHistoryCursor, historyPageSize, idsMatching, likeOf, matchArms, membersMatching, nextHistoryCursor, type HistoryCursor,
} from './historyPage.js';
import {
    fetchUexCommodities,
    mapUexCommodityToWarehouseRow,
    slugify,
    withDistinctSlugs,
} from './uex.js';
import type {
    ListMeta,
    WarehouseCatalogItem,
    WarehouseCatalogCategory,
    WarehouseStock,
    WarehouseMovement,
    WarehouseMovementReason,
    WarehouseRequest,
    WarehouseRequestStatus,
    WarehouseReasonCategory,
    WarehouseOverview,
    WarehousePlatformCommodity,
    WarehousePlatformCommodityWithUsage,
    WarehousePlatformCategory,
    WarehouseCatalogSearchResult,
    WarehouseCatalogueFacts,
} from '../../types.js';

const log = baseLog.child({ module: 'db.warehouse' });

// ---------------------------------------------------------------------------
// Mappers — local; keeping them here avoids cluttering shared mappers.ts
// Row types include the joined embeds the select()s hydrate (not captured by
// the generated base-table types).
// ---------------------------------------------------------------------------

// A keyed line carries what the game catalogue says of it (the FROM THE CATALOGUE column, the illegal flag).
// Public catalogue data, read beside the org's own row; null on an org line.
type CatalogueFactsEmbed = {
    name: string; price_sell: number | null; is_refinable: boolean | null; is_illegal: boolean | null;
    is_volatile_qt: boolean | null; is_volatile_time: boolean | null;
};
type CatalogRow = Tables<'warehouse_catalog'> & { catalogue?: CatalogueFactsEmbed | null };
type LocationEmbed = { id: number; name: string; type: string };
type ActorEmbed = { id: number; name: string; avatar_url: string | null };
type StockRow = Tables<'warehouse_stock'> & {
    catalog?: CatalogRow | null;
    location?: LocationEmbed | null;
    quantity_on_hand?: number | null;
    quantity_reserved?: number | null;
    last_counted_at?: string | null;
};
type StockEmbed = StockRow;
type MovementRow = Tables<'warehouse_movements'> & { actor?: ActorEmbed | null; stock?: StockEmbed | null };
type RequestRow = Tables<'warehouse_requests'> & { stock?: StockEmbed | null; requested_by?: ActorEmbed | null };

/** A keyed line's catalogue facts, field by field (exported for tests/logisticsS4Server.test.ts: nothing else of the row leaves). */
export function toCatalogueFacts(row: CatalogueFactsEmbed | null): WarehouseCatalogueFacts | null {
    if (!row) return null;
    return {
        name: row.name,
        sellPerUnitUec: row.price_sell === null || row.price_sell === undefined ? null : Number(row.price_sell),
        refinable: row.is_refinable === true,
        illegal: row.is_illegal === true,
        volatile: row.is_volatile_qt === true || row.is_volatile_time === true,
    };
}

function toCatalogItem(row: CatalogRow): WarehouseCatalogItem {
    return {
        id: row.id,
        organizationId: row.organization_id,
        name: row.name,
        category: row.category as WarehouseCatalogCategory,
        qualityLabel: row.quality_label || null,
        unit: row.unit,
        description: row.description || null,
        archivedAt: row.archived_at || null,
        platformCommodityId: row.platform_commodity_id ?? null,
        pricePerUnitUec: row.price_per_unit_uec ?? null,
        priceSetAt: row.price_set_at ?? null,
        ...(row.catalogue !== undefined ? { catalogue: toCatalogueFacts(row.catalogue) } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function toStock(row: StockRow): WarehouseStock {
    return {
        id: row.id,
        organizationId: row.organization_id,
        catalogId: row.catalog_id,
        catalog: row.catalog ? toCatalogItem(row.catalog) : undefined,
        locationId: row.location_id,
        location: row.location ? { id: row.location.id, name: row.location.name, type: row.location.type } : undefined,
        notes: row.notes || null,
        quantityOnHand: typeof row.quantity_on_hand === 'number' ? row.quantity_on_hand : 0,
        quantityReserved: typeof row.quantity_reserved === 'number' ? row.quantity_reserved : 0,
        minLevel: row.min_level ?? null,
        lastCountedAt: row.last_counted_at ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function toMovement(row: MovementRow): WarehouseMovement {
    return {
        id: row.id,
        organizationId: row.organization_id,
        stockId: row.stock_id,
        delta: row.delta,
        reason: row.reason as WarehouseMovementReason,
        actorUserId: row.actor_user_id,
        actor: row.actor ? { id: row.actor.id, name: row.actor.name, avatarUrl: row.actor.avatar_url } : undefined,
        stock: row.stock ? {
            id: row.stock.id,
            catalogId: row.stock.catalog_id,
            catalog: row.stock.catalog ? {
                id: row.stock.catalog.id,
                name: row.stock.catalog.name,
                category: row.stock.catalog.category as WarehouseCatalogCategory,
                qualityLabel: row.stock.catalog.quality_label || null,
                unit: row.stock.catalog.unit,
            } : undefined,
            location: row.stock.location ? {
                id: row.stock.location.id,
                name: row.stock.location.name,
                type: row.stock.location.type,
            } : undefined,
        } : undefined,
        relatedRequestId: row.related_request_id || null,
        relatedMovementId: row.related_movement_id || null,
        relatedContractId: row.related_contract_id || null,
        notes: row.notes || null,
        createdAt: row.created_at,
    };
}

function toRequest(row: RequestRow): WarehouseRequest {
    return {
        id: row.id,
        organizationId: row.organization_id,
        stockId: row.stock_id,
        stock: row.stock ? {
            id: row.stock.id,
            catalogId: row.stock.catalog_id,
            catalog: row.stock.catalog ? {
                id: row.stock.catalog.id,
                name: row.stock.catalog.name,
                category: row.stock.catalog.category as WarehouseCatalogCategory,
                qualityLabel: row.stock.catalog.quality_label || null,
                unit: row.stock.catalog.unit,
            } : undefined,
            location: row.stock.location ? {
                id: row.stock.location.id,
                name: row.stock.location.name,
                type: row.stock.location.type,
            } : undefined,
            quantityOnHand: typeof row.stock.quantity_on_hand === 'number' ? row.stock.quantity_on_hand : undefined,
        } : undefined,
        requestedByUserId: row.requested_by_user_id,
        requestedBy: row.requested_by ? { id: row.requested_by.id, name: row.requested_by.name, avatarUrl: row.requested_by.avatar_url } : undefined,
        // An allied org's kit ask names the asking org (its id and its label, the org's name when it asked). `orgAsk`
        // marks it an org's ask whoever reads it; the id and the label go only to a reader the org is not withheld from
        // (withholdAskers, below).
        orgAsk: !!row.requester_org_id,
        requesterOrgId: row.requester_org_id ?? null,
        requesterLabel: row.requester_label ?? null,
        requestedQuantity: row.requested_quantity,
        reasonCategory: row.reason_category as WarehouseReasonCategory,
        reasonNotes: row.reason_notes || null,
        status: row.status as WarehouseRequestStatus,
        approvedByUserId: row.approved_by_user_id || null,
        approvedAt: row.approved_at || null,
        fulfilledMovementId: row.fulfilled_movement_id || null,
        fulfilledAt: row.fulfilled_at || null,
        // One column holds a denial's reason and a part approval's; each is shown only as itself.
        denialReason: row.status === 'denied' ? row.denial_reason || null : null,
        approvalReason: row.status === 'denied' ? null : row.denial_reason || null,
        approvedQuantity: row.approved_quantity ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

// Explicit column list for warehouse_catalog (toCatalogItem reads all of them).
// Reused by the catalog list/insert/update and the stock embed.
const WH_CATALOG_COLS = 'id, organization_id, name, category, quality_label, unit, description, archived_at, platform_commodity_id, price_per_unit_uec, price_set_at, created_at, updated_at';
// The catalogue READ (the list, the by-id fetch and the stock embed share it for read-parity): the org's row plus what
// the game catalogue says of a keyed line. Writes keep returning WH_CATALOG_COLS.
const WH_CATALOG_READ = `${WH_CATALOG_COLS}, catalogue:warehouse_platform_commodities(name, price_sell, is_refinable, is_illegal, is_volatile_qt, is_volatile_time)`;

// Stock select (list + by-id detail) — v_warehouse_stock_with_qty carries the
// computed quantity_on_hand/reserved; catalog + location embeds trimmed to the
// consumed cols. Shared so the realtime by-id fetcher keeps read-parity.
const WH_STOCK_SELECT = `
            id, organization_id, catalog_id, location_id, notes, created_at, updated_at,
            quantity_on_hand, quantity_reserved, min_level, last_counted_at,
            catalog:warehouse_catalog(${WH_CATALOG_READ}),
            location:quartermaster_locations(id, name, type)
        `;

// Withdrawal-request select (list + by-id detail). quantity_on_hand on the
// embedded stock is hydrated in a follow-up qty-view query (PostgREST can't
// embed the view's computed column). Shared for read-parity.
const WH_REQUEST_SELECT = `
            id, organization_id, stock_id, requested_by_user_id, requester_org_id, requester_label, requested_quantity, approved_quantity, reason_category, reason_notes, status, approved_by_user_id, approved_at, fulfilled_movement_id, fulfilled_at, denial_reason, created_at, updated_at,
            requested_by:users!warehouse_requests_requested_by_user_id_fkey(id, name, avatar_url),
            stock:warehouse_stock!warehouse_requests_stock_id_fkey(
                id, catalog_id, location_id,
                catalog:warehouse_catalog(id, name, category, quality_label, unit),
                location:quartermaster_locations(id, name, type)
            )
        `;

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export interface ListWarehouseCatalogOptions {
    /** Default 1000 (Supabase PostgREST hard ceiling). Set lower for paginated UIs. */
    limit?: number;
    offset?: number;
}

export async function listWarehouseCatalog(
    organizationId: string,
    opts: ListWarehouseCatalogOptions = {},
): Promise<WarehouseCatalogItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 1000);
    const offset = Math.max(opts.offset ?? 0, 0);
    const { data, error } = await supabase.from('warehouse_catalog')
        .select(WH_CATALOG_READ)
        .eq('organization_id', orgId)
        .order('category', { ascending: true })
        .order('name', { ascending: true })
        .range(offset, offset + limit - 1);
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load warehouse catalog' });
    return ((data || []) as unknown as CatalogRow[]).map(toCatalogItem);
}

export async function listWarehouseCatalogCount(organizationId: string): Promise<number> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { count, error } = await supabase.from('warehouse_catalog')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId);
    if (error && error.code === '42P01') return 0;
    handleSupabaseError({ error, message: 'Failed to count warehouse catalog' });
    return count ?? 0;
}

/**
 * Server-side ILIKE search across both tenant warehouse_catalog (custom) and
 * platform warehouse_platform_commodities. Returns a unified shape so the
 * tenant UI can render and pick from a mixed list. Caller can scope to
 * 'custom', 'platform', or 'both' (default).
 */
export async function searchWarehouseCatalog(
    organizationId: string,
    { query, source = 'both', limit = 50 }: { query: string; source?: 'custom' | 'platform' | 'both'; limit?: number }
): Promise<WarehouseCatalogSearchResult[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const q = (query || '').trim();
    if (!q) return [];
    // Shared helper — the inline copy missed PostgREST's `*` alias for `%`.
    const safe = escapeLikePattern(q);
    const cap = Math.min(Math.max(limit, 1), 200);

    const results: WarehouseCatalogSearchResult[] = [];

    // Custom (tenant) rows.
    if (source === 'custom' || source === 'both') {
        const { data, error } = await supabase.from('warehouse_catalog')
            .select('id, name, category, quality_label, unit, archived_at')
            .eq('organization_id', orgId)
            .ilike('name', `%${safe}%`)
            .order('name', { ascending: true })
            .limit(cap);
        if (error && error.code !== '42P01') {
            handleSupabaseError({ error, message: 'Failed to search warehouse custom catalog' });
        }
        for (const r of (data || [])) {
            results.push({
                id: r.id,
                source: 'custom',
                name: r.name,
                category: r.category ?? null,
                qualityLabel: r.quality_label ?? null,
                unit: r.unit ?? null,
                archived: !!r.archived_at,
            });
        }
    }

    // Platform rows.
    if (source === 'platform' || source === 'both') {
        const { data, error } = await supabase.from('warehouse_platform_commodities')
            .select('id, name, kind')
            .ilike('name', `%${safe}%`)
            .order('name', { ascending: true })
            .limit(cap);
        if (error && error.code !== '42P01') {
            handleSupabaseError({ error, message: 'Failed to search warehouse platform catalog' });
        }
        for (const r of (data || [])) {
            results.push({
                id: r.id,
                source: 'platform',
                name: r.name,
                category: r.kind ?? null,
                qualityLabel: null,
                unit: null,
                archived: false,
            });
        }
    }

    // Deterministic order: custom first (tenant's own data takes precedence),
    // then platform, both alphabetic by name.
    results.sort((a, b) => {
        if (a.source !== b.source) return a.source === 'custom' ? -1 : 1;
        return a.name.localeCompare(b.name);
    });

    // Total cap across both lists.
    return results.slice(0, cap);
}

export interface WarehouseCatalogInput {
    name: string;
    category: WarehouseCatalogCategory;
    qualityLabel?: string | null;
    unit?: string;
    description?: string | null;
}

/** `uq_warehouse_catalog_org_name_quality`: one line a name and quality in an org, an archived one included. */
const COMMODITY_NAME_RULE = 'A name and quality are used once, archived commodities included.';

export async function createWarehouseCatalogItem(organizationId: string, input: WarehouseCatalogInput): Promise<WarehouseCatalogItem> {
    const name = (input.name || '').trim();
    if (!name) throw new Error('Commodity name is required.');
    const { data, error } = await supabase.from('warehouse_catalog')
        .insert({
            organization_id: organizationId,
            name,
            category: input.category,
            quality_label: input.qualityLabel?.trim() || null,
            unit: (input.unit || 'units').trim() || 'units',
            description: input.description?.trim() || null,
        })
        .select(WH_CATALOG_COLS)
        .single();
    throwIfNameTaken(error, organizationId, 'a commodity of that quality', name, COMMODITY_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to create warehouse catalog item' });
    if (!data) throw new Error('Failed to create warehouse catalog item');
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId: data.id });
    return toCatalogItem(data);
}

export interface WarehouseCatalogUpdateInput extends Partial<WarehouseCatalogInput> {
    id: number;
}

export async function updateWarehouseCatalogItem(organizationId: string, input: WarehouseCatalogUpdateInput): Promise<WarehouseCatalogItem> {
    const patch: Partial<Tables<'warehouse_catalog'>> = { updated_at: new Date().toISOString() };
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.category !== undefined) patch.category = input.category;
    if (input.qualityLabel !== undefined) patch.quality_label = input.qualityLabel?.trim() || null;
    if (input.unit !== undefined) patch.unit = (input.unit || 'units').trim() || 'units';
    if (input.description !== undefined) patch.description = input.description?.trim() || null;
    const { data, error } = await supabase.from('warehouse_catalog')
        .update(patch)
        .eq('id', input.id)
        .eq('organization_id', organizationId)
        .select(WH_CATALOG_COLS)
        .single();
    throwIfNameTaken(error, organizationId, 'a commodity of that quality', input.name, COMMODITY_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to update warehouse catalog item' });
    if (!data) throw new Error('Failed to update warehouse catalog item');
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId: input.id });
    return toCatalogItem(data);
}

export async function archiveWarehouseCatalogItem(organizationId: string, id: number, archive: boolean = true): Promise<void> {
    if (!organizationId) throw new Error('archiveWarehouseCatalogItem: organizationId is required');
    if (archive) await closeSupplyAsksOfArchivedLine(organizationId, id);
    const { data: wrote, error } = await supabase.from('warehouse_catalog')
        .update({ archived_at: archive ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to archive warehouse catalog item' });
    // Missing or another org's line (its asks' close above found none of ours): the one 404, nothing signalled.
    assertWroteRow(wrote, organizationId, { catalogId: auditId(id) });
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId: id });
}

/**
 * Delete a commodity line — only one that never held anything. A ledger is never deleted, so a
 * line with any movement or withdrawal request on any of its stock rows is refused (the way out
 * is archiving it, which already exists). What a history-free line can still carry is empty stock
 * rows (created, never moved); those go with it. Marketplace listing/contract references to those
 * stock rows are ON DELETE SET NULL, so they only detach.
 */
export async function deleteWarehouseCatalogItem(organizationId: string, id: number): Promise<void> {
    if (!organizationId) throw new Error('deleteWarehouseCatalogItem: organizationId is required');
    const { data: line, error: lineErr } = await supabase.from('warehouse_catalog')
        .select('id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: lineErr, message: 'Failed to load warehouse catalog item' });
    if (!line) {
        throw new SecurityDenial('Catalog item not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, catalogId: id },
        });
    }

    const stockIds = await stockIdsOfLine(organizationId, id);
    if (await stockHasHistory(organizationId, stockIds)) {
        throw new Error("This commodity has stock history, so it can't be deleted. Archive it instead.");
    }

    if (stockIds.length > 0) {
        // As deleteWarehouseStock: the asks on these lines close first, or the delete stops.
        const { closeSupplyAsksOfStocks } = await import('./logisticsSupply.js');
        await closeSupplyAsksOfStocks(organizationId, stockIds);
        const { error: stockError } = await supabase.from('warehouse_stock')
            .delete()
            .eq('organization_id', organizationId)
            .in('id', stockIds);
        handleSupabaseError({ error: stockError, message: 'Failed to delete commodity stock' });
    }

    const { error } = await supabase.from('warehouse_catalog')
        .delete()
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete warehouse catalog item' });
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId: id });
    // The empty stock rows went with it — multi-row, so an id-less stock_update drives a full
    // stock refetch on clients (the id-ful catalog patch alone would leave ghost stock rows).
    if (stockIds.length > 0) {
        broadcastToOrg(organizationId, 'warehouse:stock_update', {});
    }
}

/** A commodity line has one stock row per place at most — far under this. */
const LINE_STOCK_CAP = 1000;

/** Every stock row of one commodity line (org-scoped). Refuses rather than truncate. */
async function stockIdsOfLine(organizationId: string, catalogId: number, tooMany = 'This commodity has too many stock rows to delete. Archive it instead.'): Promise<number[]> {
    const { data, count, error } = await supabase.from('warehouse_stock')
        .select('id', { count: 'exact' })
        .eq('organization_id', organizationId)
        .eq('catalog_id', catalogId)
        .order('id', { ascending: true })
        .limit(LINE_STOCK_CAP);
    handleSupabaseError({ error, message: 'Failed to load commodity stock' });
    const ids = (data ?? []).map((r: { id: number }) => r.id);
    if ((count ?? ids.length) > ids.length) throw new Error(tooMany);
    return ids;
}

/**
 * A commodity archived leaves the rebuild list, so members are no longer asked for it and nothing more lands on it. Its asks close
 * first, each live offer and owed row with them; a failure stops the archive with the ask open, so the next press finds it. A restore
 * reopens nothing: a manager asks again.
 */
async function closeSupplyAsksOfArchivedLine(organizationId: string, catalogId: number): Promise<void> {
    const stockIds = await stockIdsOfLine(organizationId, catalogId, 'This commodity has too many stock rows to archive.');
    if (stockIds.length === 0) return;
    const { closeSupplyAsksOfStocks } = await import('./logisticsSupply.js');
    await closeSupplyAsksOfStocks(organizationId, stockIds, 'line_archived');
}

/**
 * True when any of these stock rows carries a ledger row: a movement or a withdrawal request
 * (in any state — a fulfilled or denied request is history too). Head counts only.
 */
async function stockHasHistory(organizationId: string, stockIds: readonly number[]): Promise<boolean> {
    for (let i = 0; i < stockIds.length; i += 100) {
        const ids = stockIds.slice(i, i + 100);
        const [moves, requests] = await Promise.all([
            supabase.from('warehouse_movements').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('stock_id', ids),
            supabase.from('warehouse_requests').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('stock_id', ids),
        ]);
        handleSupabaseError({ error: moves.error, message: 'Failed to check stock history' });
        handleSupabaseError({ error: requests.error, message: 'Failed to check stock history' });
        if ((moves.count ?? 0) > 0 || (requests.count ?? 0) > 0) return true;
    }
    return false;
}

// ---------------------------------------------------------------------------
// Catalog import/export (JSON, round-trippable, paginated)
// ---------------------------------------------------------------------------
//
// Catalog imports run as a client-driven offset/limit loop so a 5000-row
// import can show a progress bar and survive being cancelled mid-flight.
// `bulkUpsertWarehouseCatalog` processes one slice per call; the client loops
// until `nextOffset === null`. Server clamps `limit` to
// MAX_WAREHOUSE_IMPORT_BATCH_SIZE upstream regardless of what the client asks.
//
// Catalog exports paginate the same way — the client loops, accumulating
// pages into an in-memory array and writing one Blob at the end. The first
// page returns the export envelope metadata (version, exportedAt) so the
// client doesn't need a separate "info" call.

const VALID_CATEGORIES: ReadonlyArray<WarehouseCatalogCategory> =
    ['ore', 'refined', 'fuel', 'rmc', 'munition', 'consumable', 'misc'];

export const MAX_WAREHOUSE_IMPORT_BATCH_SIZE = 100;

export interface WarehouseCatalogExportItem {
    name: string;
    category: WarehouseCatalogCategory;
    qualityLabel: string | null;
    unit: string;
    description: string | null;
    archived: boolean;
}

export interface WarehouseCatalogExport {
    version: 1;
    exportedAt: string;
    organizationId: string;
    items: WarehouseCatalogExportItem[];
}

export interface WarehouseCatalogExportPage {
    items: WarehouseCatalogExportItem[];
    total: number;
    nextOffset: number | null;
    /** Present only on the first page (offset === 0). */
    filename?: string;
    /** Present only on the first page. */
    version?: 1;
    /** Present only on the first page. */
    exportedAt?: string;
    /** Present only on the first page. */
    organizationId?: string;
}

export async function exportWarehouseCatalog(
    organizationId: string,
    opts: { offset?: number; limit?: number } = {},
): Promise<WarehouseCatalogExportPage> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const safeLimit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    const safeOffset = Math.max(opts.offset ?? 0, 0);

    const total = await listWarehouseCatalogCount(orgId);
    const items = await listWarehouseCatalog(orgId, { offset: safeOffset, limit: safeLimit });
    const exportItems: WarehouseCatalogExportItem[] = items.map((c) => ({
        name: c.name,
        category: c.category,
        qualityLabel: c.qualityLabel,
        unit: c.unit,
        description: c.description,
        archived: !!c.archivedAt,
    }));

    const consumedThroughEnd = safeOffset + exportItems.length;
    const nextOffset = consumedThroughEnd < total && exportItems.length > 0 ? consumedThroughEnd : null;

    const page: WarehouseCatalogExportPage = {
        items: exportItems,
        total,
        nextOffset,
    };
    if (safeOffset === 0) {
        const date = new Date().toISOString().slice(0, 10);
        page.filename = `warehouse-catalog-${date}.json`;
        page.version = 1;
        page.exportedAt = new Date().toISOString();
        page.organizationId = orgId;
    }
    return page;
}

export interface WarehouseCatalogImportItem {
    name: string;
    category: WarehouseCatalogCategory;
    qualityLabel: string | null;
    unit: string;
    description: string | null;
    archived: boolean;
}

export interface WarehouseCatalogImportPreview {
    newCount: number;
    updateCount: number;
    skipCount: number;
    conflicts: Array<{
        name: string;
        qualityLabel: string | null;
        changes: Record<string, { from: unknown; to: unknown }>;
    }>;
    invalid: Array<{ index: number; name?: string; reason: string }>;
    total: number;
}

export interface WarehouseCatalogImportProgress {
    processed: number;
    total: number;
    nextOffset: number | null;
    inserted: number;
    updated: number;
    errors: Array<{ index: number; name?: string; reason: string }>;
}

// Existing-catalog row shapes cached during import dedupe. Preview needs the
// full editable column set for diffing; the write path also caches freshly
// inserted rows that only carry the key columns.
type PreviewExistingRow = Pick<Tables<'warehouse_catalog'>, 'id' | 'name' | 'quality_label' | 'category' | 'unit' | 'description' | 'archived_at'>;
type ImportExistingRow = Pick<Tables<'warehouse_catalog'>, 'id' | 'name' | 'quality_label'> & Partial<Pick<Tables<'warehouse_catalog'>, 'category' | 'unit' | 'description' | 'archived_at'>>;

// Composite match key: (name, quality_label) — matches the
// uq_warehouse_catalog_org_name_quality unique index.
function catalogIndexKey(name: string, quality: string | null | undefined): string {
    return `${name.trim().toLowerCase()}|${(quality || '').trim().toLowerCase()}`;
}

// Validate + normalise a raw import row. Returns null with a reason on failure
// so the caller can collect it as an `invalid` entry without aborting.
function normalizeCatalogImportRow(raw: unknown): { item: WarehouseCatalogImportItem } | { reason: string; name?: string } {
    if (!raw || typeof raw !== 'object') return { reason: 'Row is not an object.' };
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!name) return { reason: 'Missing name.' };
    const category = r.category as WarehouseCatalogCategory;
    if (!VALID_CATEGORIES.includes(category)) {
        return { name, reason: `Invalid category "${r.category}". Expected one of: ${VALID_CATEGORIES.join(', ')}.` };
    }
    const qualityLabel = r.qualityLabel == null || r.qualityLabel === '' ? null : String(r.qualityLabel).trim();
    const unit = (typeof r.unit === 'string' && r.unit.trim()) || 'units';
    const description = r.description == null || r.description === '' ? null : String(r.description).trim();
    const archived = !!r.archived;
    return {
        item: { name, category, qualityLabel, unit, description, archived },
    };
}

// Diff editable fields between an existing DB row and an incoming item.
// Excludes name/quality_label — those are the match key, not editable here.
function diffCatalogRow(
    existing: Pick<Tables<'warehouse_catalog'>, 'category' | 'unit' | 'description' | 'archived_at'>,
    incoming: WarehouseCatalogImportItem,
): Record<string, { from: unknown; to: unknown }> {
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if ((existing.category ?? null) !== incoming.category) {
        changes.category = { from: existing.category ?? null, to: incoming.category };
    }
    if ((existing.unit ?? null) !== incoming.unit) {
        changes.unit = { from: existing.unit ?? null, to: incoming.unit };
    }
    if ((existing.description ?? null) !== (incoming.description ?? null)) {
        changes.description = { from: existing.description ?? null, to: incoming.description ?? null };
    }
    const existingArchived = !!existing.archived_at;
    if (existingArchived !== incoming.archived) {
        changes.archived = { from: existingArchived, to: incoming.archived };
    }
    return changes;
}

export async function previewWarehouseCatalogImport(
    organizationId: string,
    items: unknown,
): Promise<WarehouseCatalogImportPreview> {
    const orgId = requireUuid(organizationId, 'organizationId');
    if (!Array.isArray(items)) throw new Error('items must be an array.');

    const invalid: WarehouseCatalogImportPreview['invalid'] = [];
    const valid: WarehouseCatalogImportItem[] = [];
    const seen = new Set<string>();
    items.forEach((raw, i: number) => {
        const result = normalizeCatalogImportRow(raw);
        if ('reason' in result) {
            invalid.push({ index: i, name: result.name ?? (typeof raw?.name === 'string' ? raw.name : undefined), reason: result.reason });
            return;
        }
        const key = catalogIndexKey(result.item.name, result.item.qualityLabel);
        if (seen.has(key)) {
            invalid.push({ index: i, name: result.item.name, reason: 'Duplicate (name + quality) within import file.' });
            return;
        }
        seen.add(key);
        valid.push(result.item);
    });

    if (valid.length === 0) {
        return { newCount: 0, updateCount: 0, skipCount: 0, conflicts: [], invalid, total: items.length };
    }

    // Bulk-fetch only the names we care about — bounded by the file size, not
    // by the org's total catalog. Avoids the >1000-row dedupe bug that the
    // old implementation had.
    const names = Array.from(new Set(valid.map((v) => v.name)));
    const { data: existingRows, error } = await supabase
        .from('warehouse_catalog')
        .select('id, name, category, quality_label, unit, description, archived_at')
        .eq('organization_id', orgId)
        .in('name', names);
    handleSupabaseError({ error, message: 'Failed to load existing warehouse catalog for import preview' });

    const existingByKey = new Map<string, PreviewExistingRow>();
    for (const row of existingRows || []) {
        existingByKey.set(catalogIndexKey(row.name, row.quality_label), row);
    }

    let newCount = 0;
    let updateCount = 0;
    let skipCount = 0;
    const conflicts: WarehouseCatalogImportPreview['conflicts'] = [];
    for (const item of valid) {
        const existing = existingByKey.get(catalogIndexKey(item.name, item.qualityLabel));
        if (!existing) {
            newCount += 1;
            continue;
        }
        const changes = diffCatalogRow(existing, item);
        if (Object.keys(changes).length === 0) {
            skipCount += 1;
            continue;
        }
        updateCount += 1;
        conflicts.push({ name: item.name, qualityLabel: item.qualityLabel, changes });
    }

    return { newCount, updateCount, skipCount, conflicts, invalid, total: items.length };
}

// A row the database refused is answered in fixed words and logged: its message is the upstream's own text (the 522 page in
// front of the project names its host, a constraint names our schema), and this list is drawn as it comes.
const IMPORT_ROW_NOT_SAVED = 'This row could not be saved.';

export async function bulkUpsertWarehouseCatalog(
    organizationId: string,
    items: unknown,
    { offset = 0, limit = MAX_WAREHOUSE_IMPORT_BATCH_SIZE }: { offset?: number; limit?: number } = {},
): Promise<WarehouseCatalogImportProgress> {
    const orgId = requireUuid(organizationId, 'organizationId');
    if (!Array.isArray(items)) throw new Error('items must be an array.');

    const safeLimit = Math.max(1, Math.min(MAX_WAREHOUSE_IMPORT_BATCH_SIZE, Math.floor(limit) || MAX_WAREHOUSE_IMPORT_BATCH_SIZE));
    const safeOffset = Math.max(0, Math.floor(offset) || 0);
    const total = items.length;

    if (safeOffset >= total) {
        return { processed: total, total, nextOffset: null, inserted: 0, updated: 0, errors: [] };
    }

    const slice = items.slice(safeOffset, safeOffset + safeLimit);
    const errors: WarehouseCatalogImportProgress['errors'] = [];

    // Normalise the slice first; collect invalid rows in errors[] so the loop
    // below only touches DB for rows that should be written.
    type PreparedRow = { absoluteIndex: number; item: WarehouseCatalogImportItem };
    const prepared: PreparedRow[] = [];
    slice.forEach((raw, i: number) => {
        const absoluteIndex = safeOffset + i;
        const result = normalizeCatalogImportRow(raw);
        if ('reason' in result) {
            errors.push({ index: absoluteIndex, name: result.name ?? (typeof raw?.name === 'string' ? raw.name : undefined), reason: result.reason });
            return;
        }
        prepared.push({ absoluteIndex, item: result.item });
    });

    // Bulk-fetch only the existing rows that match this slice's names — bounded
    // by slice size, not by the org's total catalog. Fixes the historical
    // dedupe bug where >1000 catalog rows broke importWarehouseCatalog.
    const sliceNames = Array.from(new Set(prepared.map((p) => p.item.name)));
    const existingByKey = new Map<string, ImportExistingRow>();
    if (sliceNames.length > 0) {
        const { data: existingRows, error } = await supabase
            .from('warehouse_catalog')
            .select('id, name, category, quality_label, unit, description, archived_at')
            .eq('organization_id', orgId)
            .in('name', sliceNames);
        if (error) throw error;
        for (const row of existingRows || []) {
            existingByKey.set(catalogIndexKey(row.name, row.quality_label), row);
        }
    }

    let inserted = 0;
    let updated = 0;
    for (const { absoluteIndex, item } of prepared) {
        try {
            const match = existingByKey.get(catalogIndexKey(item.name, item.qualityLabel));
            if (match) {
                // An import can archive a line too. A failed close lands in this row's errors, the line unarchived.
                if (item.archived && !match.archived_at) await closeSupplyAsksOfArchivedLine(orgId, match.id);
                const { error } = await supabase.from('warehouse_catalog')
                    .update({
                        category: item.category,
                        unit: item.unit,
                        description: item.description,
                        archived_at: item.archived ? (match.archived_at || new Date().toISOString()) : null,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', match.id)
                    .eq('organization_id', orgId);
                if (error) {
                    log.error('catalogue import: a row was not saved', { organizationId: orgId, index: absoluteIndex, err: error });
                    errors.push({ index: absoluteIndex, name: item.name, reason: IMPORT_ROW_NOT_SAVED });
                    continue;
                }
                updated += 1;
            } else {
                const { data, error } = await supabase.from('warehouse_catalog')
                    .insert({
                        organization_id: orgId,
                        name: item.name,
                        category: item.category,
                        quality_label: item.qualityLabel,
                        unit: item.unit,
                        description: item.description,
                        archived_at: item.archived ? new Date().toISOString() : null,
                    })
                    .select('id, name, quality_label')
                    .single();
                if (error) {
                    log.error('catalogue import: a row was not saved', { organizationId: orgId, index: absoluteIndex, err: error });
                    errors.push({ index: absoluteIndex, name: item.name, reason: IMPORT_ROW_NOT_SAVED });
                    continue;
                }
                if (data) {
                    // Cache the inserted row so a later slice in the same upload
                    // referencing the same (name, quality) updates instead of
                    // double-inserting and tripping the unique index.
                    existingByKey.set(catalogIndexKey(data.name, data.quality_label), data);
                }
                inserted += 1;
            }
        } catch (err) {
            log.error('catalogue import: a row was not saved', { organizationId: orgId, index: absoluteIndex, err });
            errors.push({ index: absoluteIndex, name: item.name, reason: (err instanceof Error && !isOpaqueServerError(err) && err.message) || IMPORT_ROW_NOT_SAVED });
        }
    }

    const consumedThroughEnd = safeOffset + slice.length;
    const nextOffset = consumedThroughEnd < total ? consumedThroughEnd : null;

    // Broadcast once on the final batch to avoid spamming realtime per slice.
    if (nextOffset === null && (inserted > 0 || updated > 0)) {
        broadcastToOrg(orgId, 'warehouse:catalog_update', { bulk: true });
    }

    return {
        processed: consumedThroughEnd,
        total,
        nextOffset,
        inserted,
        updated,
        errors,
    };
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

export interface ListWarehouseStockOptions {
    catalogId?: number | null;
    locationId?: number | null;
    /** Default 1000 (legacy behavior). Set lower for paginated UIs. */
    limit?: number;
    offset?: number;
}

export async function listWarehouseStock(
    organizationId: string,
    opts: ListWarehouseStockOptions = {},
): Promise<WarehouseStock[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 1000);
    const offset = Math.max(opts.offset ?? 0, 0);
    let q = supabase.from('v_warehouse_stock_with_qty')
        .select(WH_STOCK_SELECT)
        .eq('organization_id', orgId);
    if (opts.catalogId != null) q = q.eq('catalog_id', opts.catalogId);
    if (opts.locationId != null) q = q.eq('location_id', opts.locationId);
    q = q.order('updated_at', { ascending: false }).range(offset, offset + limit - 1);
    const { data, error } = await q;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load warehouse stock' });
    return ((data || []) as unknown as StockRow[]).map(toStock);
}

export async function listWarehouseStockCount(
    organizationId: string,
    opts: ListWarehouseStockOptions = {},
): Promise<number> {
    const orgId = requireUuid(organizationId, 'organizationId');
    let q = supabase.from('warehouse_stock').select('id', { count: 'exact', head: true }).eq('organization_id', orgId);
    if (opts.catalogId != null) q = q.eq('catalog_id', opts.catalogId);
    if (opts.locationId != null) q = q.eq('location_id', opts.locationId);
    const { count, error } = await q;
    if (error && error.code === '42P01') return 0;
    handleSupabaseError({ error, message: 'Failed to count warehouse stock' });
    return count ?? 0;
}

export interface WarehouseStockInput {
    catalogId: number;
    locationId: number;
    notes?: string | null;
    /** When 'platform', catalogId references warehouse_platform_commodities and
     *  is materialised into a tenant warehouse_catalog row before the stock row
     *  is created. Defaults to 'custom'. */
    source?: 'custom' | 'platform';
    /** Optional quality label to stamp on the auto-created catalog row when
     *  source='platform'. Ignored when source='custom' (the picked catalog row
     *  already carries its own quality). */
    qualityLabel?: string | null;
}

/**
 * Materialise a platform commodity into the tenant warehouse_catalog so the
 * stock row's catalog_id FK is satisfied. Idempotent.
 *
 * A line is looked up by its CATALOGUE KEY first — (org, platform_commodity_id, quality) — and
 * only then by name, and a line created here carries the key. The name fallback never stamps a
 * key onto a line the org typed itself: matching org lines to commodities is report-only
 * (Logistics 21n, "never applied automatically"). The key is FK RESTRICT, so a commodity an org
 * uses cannot be deleted from the game catalogue.
 */
async function ensureCatalogFromPlatformCommodity(
    organizationId: string,
    platformCommodityId: number,
    qualityLabel: string | null,
): Promise<number> {
    if (!organizationId) throw new Error('ensureCatalogFromPlatformCommodity: organizationId is required');
    const { data: pc, error: pcErr } = await supabase
        .from('warehouse_platform_commodities')
        .select('id, name, is_fuel, is_refined, is_extractable, is_raw, is_mineral')
        .eq('id', platformCommodityId)
        .maybeSingle();
    handleSupabaseError({ error: pcErr, message: 'Failed to look up platform commodity' });
    if (!pc) throw new Error('That commodity is not in the game catalogue.');

    const name = (pc.name || '').trim();
    if (!name) throw new Error('That commodity has no name.');

    // 1. By key. There is no unique index on (org, key, quality) — two lines may carry one key —
    //    so take a live line first, then the oldest.
    let byKey = supabase
        .from('warehouse_catalog')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('platform_commodity_id', pc.id);
    byKey = qualityLabel ? byKey.eq('quality_label', qualityLabel) : byKey.is('quality_label', null);
    const { data: keyed, error: keyErr } = await byKey
        .order('archived_at', { ascending: true, nullsFirst: true })
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error: keyErr, message: 'Failed to look up existing catalog row' });
    const keyedId = keyed?.[0]?.id;
    if (keyedId !== undefined) return keyedId;

    // 2. By name. The (organization_id, name, COALESCE(quality_label, '')) unique index lets
    //    us reuse a matching row instead of inserting a duplicate (which it would refuse).
    const lookup = supabase
        .from('warehouse_catalog')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('name', name);
    const { data: existing, error: lookupErr } = await (
        qualityLabel ? lookup.eq('quality_label', qualityLabel) : lookup.is('quality_label', null)
    ).maybeSingle();
    handleSupabaseError({ error: lookupErr, message: 'Failed to look up existing catalog row' });
    if (existing) return existing.id;

    const category: WarehouseCatalogCategory =
        pc.is_fuel ? 'fuel'
        : pc.is_refined ? 'refined'
        : (pc.is_extractable || pc.is_raw || pc.is_mineral) ? 'ore'
        : 'misc';

    const { data: created, error: insErr } = await supabase
        .from('warehouse_catalog')
        .insert({
            organization_id: organizationId,
            name,
            category,
            quality_label: qualityLabel,
            unit: 'SCU',
            description: null,
            platform_commodity_id: pc.id,
        })
        .select('id')
        .single();
    handleSupabaseError({ error: insErr, message: 'Failed to materialise platform commodity into catalog' });
    if (!created) throw new Error('Failed to materialise platform commodity into catalog');
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId: created.id });
    return created.id;
}

/** A line's note as sent: trimmed, blank none; anything but text or past STOCK_NOTES_MAX is refused in words, 400. */
function stockNoteOf(organizationId: string, raw: unknown): string | null {
    const problem = notesProblem(raw, STOCK_NOTES_MAX);
    if (problem) throw refusedDenial(problem, { auditEvent: 'warehouse.stock.note_refused', httpStatus: 400, clientCode: 'STOCK_NOTE', fields: { organizationId } });
    return notesOf(raw);
}

/**
 * `warehouse:set_note` {stockId, notes}: a stock line's note written over, blank clearing it (the last one is not kept).
 * One org-scoped write: a line that is missing or another org's is the ONE 404, and nothing is signalled.
 */
export async function setWarehouseStockNote(organizationId: string, stockId: unknown, rawNotes: unknown): Promise<void> {
    if (!organizationId) throw new Error('setWarehouseStockNote: organizationId is required');
    // Absent is never read as a clear: only null or a blank text is.
    if (rawNotes === undefined) throw refusedDenial('Enter a note, or leave it blank to clear it.', { auditEvent: 'warehouse.stock.note_refused', httpStatus: 400, clientCode: 'STOCK_NOTE', fields: { organizationId } });
    const notes = stockNoteOf(organizationId, rawNotes);
    if (typeof stockId !== 'number' || !Number.isSafeInteger(stockId) || stockId <= 0) throw recordGoneDenial(organizationId, { stockId: auditId(stockId) });
    const { data, error } = await supabase.from('warehouse_stock')
        .update({ notes })
        .eq('id', stockId)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to save the note' });
    assertWroteRow(data, organizationId, { stockId });
    broadcastToOrg(organizationId, 'warehouse:stock_update', { stockId });
}

/**
 * A new stock line. The org keeps one line a commodity at a place (uq_warehouse_stock_org_catalog_location): where one is
 * already there it is answered as it stands, its real figures and its own notes untouched, with `consolidated: true`.
 */
export async function createWarehouseStock(organizationId: string, input: WarehouseStockInput): Promise<WarehouseStock & { consolidated?: true }> {
    // The note first: a refusal writes nothing, a materialised catalog line included.
    const notes = stockNoteOf(organizationId, input.notes);
    // location_id is a client-supplied single-column FK; the service-role key bypasses RLS, so
    // confirm it belongs to this org before insert — otherwise a foreign location name leaks
    // through the embed below. And that it is live — no new stock line at an archived place.
    // Checked FIRST, so a refusal never leaves a freshly materialised catalog line behind.
    if (input.locationId === null || input.locationId === undefined) throw new Error('Select a place.');
    await assertPlaceLive(organizationId, input.locationId);

    const catalogId = input.source === 'platform'
        ? await ensureCatalogFromPlatformCommodity(organizationId, input.catalogId, input.qualityLabel?.trim() || null)
        : input.catalogId;

    // catalog_id (custom path) is client-supplied too — same reasoning.
    if (input.source !== 'platform') {
        const { data: cat } = await supabase.from('warehouse_catalog').select('id')
            .eq('id', catalogId).eq('organization_id', organizationId).maybeSingle();
        if (!cat) throw new SecurityDenial('Catalog item does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, catalogId } });
    }

    const { data, error } = await supabase.from('warehouse_stock')
        .insert({
            organization_id: organizationId,
            catalog_id: catalogId,
            location_id: input.locationId,
            notes,
        })
        .select(`
            id, organization_id, catalog_id, location_id, notes, created_at, updated_at,
            catalog:warehouse_catalog(${WH_CATALOG_COLS}),
            location:quartermaster_locations(id, name, type)
        `)
        .single();
    if (error?.code === '23505') {
        const { data: held, error: heldErr } = await supabase.from('v_warehouse_stock_with_qty')
            .select(WH_STOCK_SELECT)
            .eq('organization_id', organizationId)
            .eq('catalog_id', catalogId)
            .eq('location_id', input.locationId)
            .maybeSingle();
        handleSupabaseError({ error: heldErr, message: 'Failed to read the stock line already there' });
        if (held) return { ...toStock(held as unknown as StockRow), consolidated: true };
    }
    handleSupabaseError({ error, message: 'Failed to create warehouse stock' });
    broadcastToOrg(organizationId, 'warehouse:stock_update', { stockId: data?.id });
    return toStock({ ...data, quantity_on_hand: 0, quantity_reserved: 0 } as unknown as StockRow);
}

/**
 * Delete a stock row — only one with no history. The movement ledger and the withdrawal
 * requests are never deleted, so a row with any movement or request (in any state) is refused;
 * the way out is adjusting it to zero, which keeps the row and its history. Also refused while
 * the row has reserved quantity (open withdrawals or marketplace contracts). Marketplace
 * listing/contract FKs to warehouse_stock are ON DELETE SET NULL, so they only detach.
 */
export async function deleteWarehouseStock(organizationId: string, stockId: number): Promise<void> {
    if (!organizationId) throw new Error('deleteWarehouseStock: organizationId is required');
    const { data: stockRow, error: lookupErr } = await supabase
        .from('warehouse_stock')
        .select('id')
        .eq('id', stockId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: lookupErr, message: 'Failed to validate stock row' });
    if (!stockRow) {
        throw new SecurityDenial('Stock row not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, stockId },
        });
    }

    const { data: qtyRow, error: qtyErr } = await supabase
        .from('v_warehouse_stock_with_qty')
        .select('quantity_reserved')
        .eq('id', stockId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: qtyErr, message: 'Failed to read stock reservations' });
    const reserved = Number(qtyRow?.quantity_reserved) || 0;
    if (reserved > 0) {
        throw new Error(`Cannot delete: ${reserved} unit(s) are reserved by open withdrawals or marketplace contracts. Resolve those first.`);
    }

    if (await stockHasHistory(organizationId, [stockId])) {
        throw new Error("This stock line has history, so it can't be deleted.");
    }

    // A supply ask's key CASCADEs: its offers close and their owed rows resolve first, or the delete stops. Loaded here:
    // logisticsSupply adds stock through this file.
    const { closeSupplyAsksOfStocks } = await import('./logisticsSupply.js');
    await closeSupplyAsksOfStocks(organizationId, [stockId]);

    const { error } = await supabase.from('warehouse_stock')
        .delete()
        .eq('id', stockId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete warehouse stock' });
    broadcastToOrg(organizationId, 'warehouse:stock_update', { stockId });
}

export async function adjustWarehouseStock(
    organizationId: string,
    stockId: number,
    delta: number,
    reason: WarehouseMovementReason,
    actorUserId: number,
    notes?: string | null,
): Promise<string> {
    if (!Number.isFinite(delta) || delta === 0) throw new Error('Delta must be a non-zero integer.');
    const allowed: WarehouseMovementReason[] = ['initial', 'adjust', 'restock', 'loss', 'destruction'];
    if (!allowed.includes(reason)) throw new Error(`Invalid adjustment reason: ${reason}`);
    assertStockChange(organizationId, delta, { stockId: auditId(stockId) });

    // Tenant-scope guard before calling the proc.
    const { data: row, error: lookupErr } = await supabase.from('warehouse_stock')
        .select('id, organization_id, location_id')
        .eq('id', stockId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: lookupErr, message: 'Failed to validate stock row' });
    if (!row) {
        throw new SecurityDenial('Stock row not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, stockId },
        });
    }
    // Adding units puts stock at the row's place, which must be live. Taking units away is how
    // an archived place's leftovers are written off, so a negative adjustment stays open.
    if (delta > 0) await assertPlaceLive(organizationId, row.location_id);

    const { data, error } = await supabase.rpc('warehouse_adjust_stock', {
        p_stock_id: stockId,
        p_delta: Math.trunc(delta),
        p_reason: reason,
        p_actor_id: actorUserId,
        p_notes: notes?.trim() || null,
    });
    // 066's trigger: the place was archived between the check above and the write. Nothing was added; said in words, 409.
    if (error?.code === 'P0001' && error.message === 'place_archived') {
        throw new RenderableDenial('That place has been archived. Nothing was added.', {
            auditEvent: 'places.archived_refused', outcome: 'refused', clientCode: 'PLACE_ARCHIVED', httpStatus: 409, fields: { organizationId, stockId },
        });
    }
    throwIfLineFull(organizationId, error, { stockId });
    handleSupabaseError({ error, message: 'Failed to adjust warehouse stock' });
    broadcastToOrg(organizationId, 'warehouse:stock_update', { stockId });
    return data as string;
}

/**
 * A member's supply landing on a stock line, reason `supply`, from lib/db/logisticsSupply.ts only (it holds the claim). A direct insert
 * because `warehouse_adjust_stock` refuses this reason by name and 044 widened the column's CHECK, not that function;
 * `warehouse:adjust_stock` keeps its own list, so no client can write this reason. The row's FK takes its key lock, so this waits on an
 * era's lock on the stock row, and adding can never take a line below zero, the one thing the function's lock guards.
 */
export async function addSupplyToStock(organizationId: string, stockId: number, quantity: number, actorUserId: number): Promise<string> {
    if (!organizationId) throw new Error('addSupplyToStock: organizationId is required');
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('A supply is a positive whole number.');
    const { data: row, error: lookupErr } = await supabase.from('warehouse_stock')
        .select('id, location_id, catalog_id')
        .eq('id', stockId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: lookupErr, message: 'Failed to validate stock row' });
    if (!row) {
        throw new SecurityDenial('Stock row not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, stockId },
        });
    }
    await assertPlaceLive(organizationId, row.location_id);
    // An archive landing during the receive's claim: nothing more lands on an archived commodity (the claim goes back, in words).
    const { data: line, error: lineErr } = await supabase.from('warehouse_catalog').select('archived_at')
        .eq('id', row.catalog_id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: lineErr, message: 'Failed to load the commodity' });
    if ((line as { archived_at?: string | null } | null)?.archived_at) throw new Error('addSupplyToStock: the commodity is archived');
    const { data, error } = await supabase.from('warehouse_movements').insert({
        organization_id: organizationId,
        stock_id: stockId,
        delta: quantity,
        reason: 'supply',
        actor_user_id: actorUserId,
    }).select('id').single();
    throwIfLineFull(organizationId, error, { stockId });
    handleSupabaseError({ error, message: 'Failed to add the supply' });
    const { error: touchErr } = await supabase.from('warehouse_stock').update({ updated_at: new Date().toISOString() })
        .eq('id', stockId).eq('organization_id', organizationId);
    if (touchErr) log.warn('a stock line was not stamped after a supply', { organizationId, stockId, code: touchErr.code });
    broadcastToOrg(organizationId, 'warehouse:stock_update', { stockId });
    return (data as { id: string }).id;
}

export async function transferWarehouseStock(
    organizationId: string,
    fromStockId: number,
    toStockId: number,
    quantity: number,
    actorUserId: number,
    notes?: string | null,
): Promise<string> {
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Quantity must be positive.');
    assertStockChange(organizationId, quantity, { stockId: auditId(fromStockId) });

    // Tenant-scope both stocks.
    const { data: rows, error: lookupErr } = await supabase.from('warehouse_stock')
        .select('id, organization_id, location_id')
        .in('id', [fromStockId, toStockId])
        .eq('organization_id', organizationId);
    handleSupabaseError({ error: lookupErr, message: 'Failed to validate transfer endpoints' });
    const target = rows?.find(r => String(r.id) === String(toStockId));
    if (!rows || rows.length !== 2 || !target) {
        throw new SecurityDenial('One or both stock rows not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, fromStockId, toStockId },
        });
    }
    // The units land at the target row's place, which must be live. The source may sit at an
    // archived place — moving stock OUT is how one is emptied.
    await assertPlaceLive(organizationId, target.location_id);

    const { data, error } = await supabase.rpc('warehouse_transfer_stock', {
        p_from_stock_id: fromStockId,
        p_to_stock_id: toStockId,
        p_quantity: Math.trunc(quantity),
        p_actor_id: actorUserId,
        p_notes: notes?.trim() || null,
    });
    throwIfLineFull(organizationId, error, { stockId: toStockId });
    handleSupabaseError({ error, message: 'Failed to transfer warehouse stock' });
    broadcastToOrg(organizationId, 'warehouse:stock_update', {});
    return data as string;
}

// ---------------------------------------------------------------------------
// Movements
// ---------------------------------------------------------------------------

export interface MovementFilters {
    stockId?: number;
    reason?: WarehouseMovementReason;
    actorUserId?: number;
    sinceIso?: string;
    untilIso?: string;
    limit?: number;
    offset?: number;
}

export async function listWarehouseMovements(organizationId: string, filters: MovementFilters = {}): Promise<WarehouseMovement[]> {
    // Embed the joined stock row (catalog + location) on each movement so the
    // movements tab no longer has to read warehouseStock from DataContext just
    // to resolve stockId → name/quality/location.
    let q = supabase.from('warehouse_movements')
        .select(`
            id, organization_id, stock_id, delta, reason, actor_user_id, related_request_id, related_movement_id, related_contract_id, notes, created_at,
            actor:users!warehouse_movements_actor_user_id_fkey(id, name, avatar_url),
            stock:warehouse_stock(
                id, catalog_id, location_id,
                catalog:warehouse_catalog(id, name, category, quality_label, unit),
                location:quartermaster_locations(id, name, type)
            )
        `)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });

    if (filters.stockId != null) q = q.eq('stock_id', filters.stockId);
    if (filters.reason) q = q.eq('reason', filters.reason);
    if (filters.actorUserId != null) q = q.eq('actor_user_id', filters.actorUserId);
    if (filters.sinceIso) q = q.gte('created_at', filters.sinceIso);
    if (filters.untilIso) q = q.lte('created_at', filters.untilIso);
    // Clamp the client-supplied limit/offset server-side. The legit client sends
    // limit:200 (WarehouseView), so an uncapped .range() over this 3-table-embed
    // query is a DoS lever for any warehouse:view member — mirror listWarehouseStock.
    const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
    const offset = Math.max(filters.offset ?? 0, 0);
    q = q.range(offset, offset + limit - 1);

    const { data, error } = await q;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load warehouse movements' });
    return ((data || []) as unknown as MovementRow[]).map(toMovement);
}

// ---------------------------------------------------------------------------
// Withdrawal requests
// ---------------------------------------------------------------------------

export interface WithdrawalRequestInput {
    stockId: number;
    requestedQuantity: number;
    reasonCategory: WarehouseReasonCategory;
    reasonNotes?: string | null;
}

/**
 * An allied org's kit ask (lib/db/alliances/kit.ts only, every field server-derived): the asking org, its label on our
 * queue and the kit term it asked under (035's key holds the term to one granted by this org to that org).
 */
export interface OrgRequester { orgId: string; label: string; termId: string }

/** The words a member's withdrawal ask is refused in. */
export const WITHDRAWAL_ASK_WORDS = Object.freeze({
    tooMany: `You have ${MEMBER_OPEN_ASKS_MAX} pending withdrawals, the maximum. Cancel one first.`,
    unchecked: "Couldn't check your open requests. Try again.",
    tooMuch: 'That is more than is available.',
});

const askOverCap = (organizationId: string, userId: number) =>
    refusedDenial(WITHDRAWAL_ASK_WORDS.tooMany, { auditEvent: 'warehouse.withdrawal.open_cap', httpStatus: 409, clientCode: 'WITHDRAWAL_OPEN_CAP', fields: { organizationId, userId } });
const askNotOurStock = (organizationId: string, stockId: unknown) =>
    new SecurityDenial('Stock does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, stockId: auditId(stockId) } });
const askOverFree = (organizationId: string, stockId: number) =>
    refusedDenial(WITHDRAWAL_ASK_WORDS.tooMuch, { auditEvent: 'warehouse.withdrawal.over_free', httpStatus: 409, clientCode: 'WITHDRAWAL_OVER_FREE', fields: { organizationId, stockId } });

let askRoutineMissingSaid = false;

/**
 * 075's warehouse_ask_withdrawal: the ask as filed, its refusals in the same words as the path below, or null while the routine is
 * absent (42883 / PGRST202, logged once). Any other error throws: whether the ask was filed is then unknown, so it is never sent again
 * by the other path. The row is built from what was sent and what the routine says it wrote.
 */
async function askUnderLock(organizationId: string, member: number | null, input: WithdrawalRequestInput, org: OrgRequester | undefined): Promise<RequestRow | null> {
    if (typeof input.stockId !== 'number' || !Number.isSafeInteger(input.stockId)) throw askNotOurStock(organizationId, input.stockId);
    const notes = notesOf(input.reasonNotes);
    const { data, error } = await supabase.rpc('warehouse_ask_withdrawal', {
        p_org: organizationId, p_stock: input.stockId, p_quantity: input.requestedQuantity, p_category: input.reasonCategory,
        // A null is SQL's NULL; the generated Args type them as never null.
        p_notes: notes as string, p_member: member as number, p_member_max: MEMBER_OPEN_ASKS_MAX,
        p_asking_org: (org?.orgId ?? null) as string, p_asking_label: (org?.label ?? null) as string, p_term: (org?.termId ?? null) as string,
    });
    if (error && (error.code === '42883' || error.code === 'PGRST202')) {
        if (!askRoutineMissingSaid) log.info('withdrawal asks: warehouse_ask_withdrawal is not there yet (075); filed without the lock', { code: error.code });
        askRoutineMissingSaid = true;
        return null;
    }
    handleSupabaseError({ error, message: 'Failed to submit withdrawal request' });
    const out = (data ?? {}) as { result?: unknown; id?: unknown; status?: unknown; created_at?: unknown; updated_at?: unknown };
    if (out.result === 'too_many' && member !== null) throw askOverCap(organizationId, member);
    if (out.result === 'no_stock') throw askNotOurStock(organizationId, input.stockId);
    if (out.result === 'over_free') throw askOverFree(organizationId, input.stockId);
    if (out.result !== 'filed' || typeof out.id !== 'string') throw new Error('Failed to submit withdrawal request');
    return {
        id: out.id, organization_id: organizationId, stock_id: input.stockId, requested_by_user_id: member,
        requester_org_id: org?.orgId ?? null, requester_label: org?.label ?? null,
        requested_quantity: input.requestedQuantity, reason_category: input.reasonCategory, reason_notes: notes,
        status: String(out.status), created_at: String(out.created_at), updated_at: String(out.updated_at),
    } as RequestRow;
}

export async function createWithdrawalRequest(
    organizationId: string,
    // Null only with `opts.requesterOrg`: an org asks, never a member of ours (035's CHECK: exactly one of the two).
    requesterUserId: number | null,
    input: WithdrawalRequestInput,
    opts: { requesterOrg?: OrgRequester } = {},
): Promise<WarehouseRequest> {
    const org = opts.requesterOrg;
    if ((requesterUserId === null) !== (org !== undefined)) throw new Error('createWithdrawalRequest: one requester, a member or an org');
    if (org && org.orgId === organizationId) throw new Error('createWithdrawalRequest: an org asks only another org\'s queue, for itself');
    // A whole number, bounded above as supply's quantities are (v_warehouse_stock_with_qty sums a line's open asks as an integer).
    const quantityWrong = supplyQuantityProblem(input.requestedQuantity);
    if (quantityWrong) throw refusedDenial(quantityWrong, { auditEvent: 'warehouse.withdrawal.quantity_refused', httpStatus: 400, clientCode: 'WITHDRAWAL_QUANTITY', fields: { organizationId } });
    const allowed: WarehouseReasonCategory[] = ['sale', 'craft', 'transport', 'other'];
    if (!allowed.includes(input.reasonCategory)) throw new Error('Select a reason.');
    // The notes every Withdrawals reader and every manager's queue carry, bounded (never cut) before any read.
    const notesWrong = notesProblem(input.reasonNotes, WITHDRAWAL_NOTES_MAX);
    if (notesWrong) throw refusedDenial(notesWrong, { auditEvent: 'warehouse.withdrawal.notes_refused', httpStatus: 400, clientCode: 'WITHDRAWAL_NOTES', fields: { organizationId } });
    // 075: the open asks counted, the line locked, what is free read and the ask written in one call, so asks made at the same
    // moment can't over-hold a line. Null while the database has no such routine: the reads and the insert below do it, unlocked.
    const filed = await askUnderLock(organizationId, requesterUserId, input, org);
    if (filed) {
        broadcastToOrg(organizationId, 'warehouse:request_update', { requestId: filed.id });
        return toRequest(filed);
    }
    // A member's open asks are bounded at the source (each owes every manager a notice). An allied org's ask is
    // bounded by its own door (lib/db/alliances/kit.ts). A count that fails is not "none": refused in words.
    if (requesterUserId !== null) {
        const { count, error: countErr } = await supabase.from('warehouse_requests')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('requested_by_user_id', requesterUserId)
            .in('status', ['pending', 'approved']);
        if (countErr || typeof count !== 'number') throw new Error(WITHDRAWAL_ASK_WORDS.unchecked);
        if (count >= MEMBER_OPEN_ASKS_MAX) {
            throw askOverCap(organizationId, requesterUserId);
        }
    }

    // stock_id is a client-supplied single-column FK and the service-role key
    // bypasses RLS, so confirm the stock row belongs to this org before insert —
    // mirrors createWarehouseStock above. Otherwise a member can enumerate a
    // foreign org's sequential stock ids, leaking its catalog/location names
    // through the FK embeds on read-back (listWithdrawalRequests /
    // getWithdrawalRequest) and polluting this org's withdrawal queue.
    const { data: stock, error: stockErr } = await supabase.from('v_warehouse_stock_with_qty').select('id, quantity_on_hand, quantity_reserved')
        .eq('id', input.stockId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: stockErr, message: 'Failed to read the stock' });
    if (!stock) throw askNotOurStock(organizationId, input.stockId);
    // Never past what is free (on hand less what open asks and agreed sales hold), as the ask dialogs and the kit door hold it: an
    // ask above it could not be met and would hold the whole line from everyone else. The words give no figure.
    if (input.requestedQuantity > Number(stock.quantity_on_hand ?? 0) - Number(stock.quantity_reserved ?? 0)) throw askOverFree(organizationId, input.stockId);

    const { data, error } = await supabase.from('warehouse_requests')
        .insert({
            organization_id: organizationId,
            stock_id: input.stockId,
            requested_by_user_id: requesterUserId,
            ...(org ? { requester_org_id: org.orgId, requester_label: org.label, alliance_term_id: org.termId } : {}),
            requested_quantity: input.requestedQuantity,
            reason_category: input.reasonCategory,
            reason_notes: notesOf(input.reasonNotes),
        })
        .select(`
            id, organization_id, stock_id, requested_by_user_id, requester_org_id, requester_label, requested_quantity, reason_category, reason_notes, status, approved_by_user_id, approved_at, fulfilled_movement_id, fulfilled_at, denial_reason, created_at, updated_at,
            requested_by:users!warehouse_requests_requested_by_user_id_fkey(id, name, avatar_url)
        `)
        .single();
    handleSupabaseError({ error, message: 'Failed to submit withdrawal request' });
    if (!data) throw new Error('Failed to submit withdrawal request');
    broadcastToOrg(organizationId, 'warehouse:request_update', { requestId: data.id });
    return toRequest(data as unknown as RequestRow);
}

/**
 * An allied org's kit ask names its org (id and label) only to a reader that org is not withheld from
 * (alliances/reads/partners.ts orgsWithheldFrom, our Intelligence's own readers; a reader who cannot be placed is the
 * narrowest). A withheld asker keeps `orgAsk` and loses its id, and its label is PARTNER_WITHHELD_LABEL (the stored label
 * is never rewritten): no name and no id that resolves to one through the directory. One sight read for the page; one that
 * fails draws every asker withheld (fail closed, logged), never a name on a guess. A page with no org ask reads nothing
 * more.
 */
async function withholdAskers(organizationId: string, viewer: IntelReaderSource | null | undefined, rows: WarehouseRequest[]): Promise<WarehouseRequest[]> {
    const askers = rows.map((r) => r.requesterOrgId).filter((id): id is string => !!id);
    if (askers.length === 0) return rows;
    let withheld: Set<string> | null;
    try {
        withheld = await orgsWithheldFrom(organizationId, viewer, askers);
    } catch (err) {
        log.warn('warehouse: whether the asking orgs are withheld could not be read; each drawn as another org', { organizationId, err });
        withheld = null;
    }
    for (const r of rows) {
        if (r.requesterOrgId && (withheld === null || withheld.has(r.requesterOrgId.toLowerCase()))) {
            r.requesterOrgId = null;
            r.requesterLabel = PARTNER_WITHHELD_LABEL;
        }
    }
    return rows;
}

/** The statuses a withdrawal ends in (Withdrawals › History's rows, warehouseModel isClosed). */
const WH_CLOSED_STATUSES: ReadonlyArray<WarehouseRequestStatus> = ['fulfilled', 'denied', 'cancelled'];

export interface RequestFilters {
    status?: WarehouseRequestStatus | 'open' | 'closed';
    requesterUserId?: number;
    stockId?: number;
    limit?: number;
}

/** `viewer`: the reader (the session's member); an allied org withheld from them is not named (withholdAskers). */
export async function listWithdrawalRequests(organizationId: string, filters: RequestFilters, viewer: IntelReaderSource | null | undefined): Promise<WarehouseRequest[]> {
    // Embed the joined stock row (catalog + location) on each request so the
    // withdrawals tab no longer has to read warehouseStock from DataContext
    // to render a request card. The computed quantity_on_hand isn't available
    // through PostgREST's FK-embed mechanism (the view lacks an FK comment),
    // so we hydrate it in a follow-up bulk query against the qty view.
    let q = supabase.from('warehouse_requests')
        .select(WH_REQUEST_SELECT)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });

    if (filters.status === 'open') {
        q = q.in('status', ['pending', 'approved']);
    } else if (filters.status === 'closed') {
        // History's window is closed asks only, so a busy org's open ones never fill it.
        q = q.in('status', [...WH_CLOSED_STATUSES]);
    } else if (filters.status) {
        q = q.eq('status', filters.status);
    }
    if (filters.requesterUserId != null) q = q.eq('requested_by_user_id', filters.requesterUserId);
    if (filters.stockId != null) q = q.eq('stock_id', filters.stockId);
    // Always apply a clamped cap (not only when the client sends a limit) so the list
    // can't be forced unbounded — previously a missing limit returned every row.
    q = q.limit(Math.min(Math.max(filters.limit ?? 1000, 1), 1000));

    const { data, error } = await q;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load withdrawal requests' });
    return finishRequests(organizationId, ((data || []) as unknown as RequestRow[]).map(toRequest), viewer);
}

/** A page of Warehouse History (`warehouse:list_withdrawals` paged): closed asks, newest first, and the key to the next. */
export interface WithdrawalHistoryPage { rows: WarehouseRequest[]; next: HistoryCursor<string> | null; meta: ListMeta }

/**
 * The closed asks alone (WH_CLOSED_STATUSES), newest first, keyset on (created_at, id); a term keeps the asks to one of this
 * org's members who asked or a stock line whose item it names, in SQL (an allied org's label is never searched: it may be
 * withheld from this reader). `next` is null only when no closed ask lies past the page. The gate (warehouse:view) is the
 * handler's; the on-hand figures and the withheld askers as on every list read. `requester` keeps the page to one member's own
 * asks (Withdrawals › Mine: the session's member, set by the handler, never sent).
 */
export async function listClosedWithdrawalsPage(
    organizationId: string,
    opts: { cursor: HistoryCursor<string> | null; term: string | null; limit?: unknown; requester?: number | null },
    viewer: IntelReaderSource | null | undefined,
): Promise<WithdrawalHistoryPage> {
    if (!organizationId) throw new Error('listClosedWithdrawalsPage: organizationId is required');
    const size = historyPageSize(opts.limit);
    let match: string | null = null;
    if (opts.term) {
        const like = likeOf(opts.term);
        const [members, lines] = await Promise.all([
            membersMatching(organizationId, opts.term),
            idsMatching([
                supabase.from('warehouse_stock').select('id, catalog:warehouse_catalog!inner(name)')
                    .eq('organization_id', organizationId).ilike('catalog.name', like).order('id', { ascending: true }).limit(HISTORY_MATCH_MAX + 1),
            ], 'Failed to search the stock'),
        ]);
        match = matchArms([['requested_by_user_id', members], ['stock_id', lines]]);
        if (match === null) return { rows: [], next: null, meta: listMetaOf([], size) };
    }
    let q = supabase.from('warehouse_requests')
        .select(WH_REQUEST_SELECT)
        .eq('organization_id', organizationId)
        .in('status', [...WH_CLOSED_STATUSES]);
    if (opts.requester != null) q = q.eq('requested_by_user_id', opts.requester);
    if (match) q = q.or(match);
    if (opts.cursor) q = q.or(afterHistoryCursor(opts.cursor));
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(size + 1);
    handleSupabaseError({ error, message: 'Failed to load the withdrawal history' });
    const read = (data ?? []) as unknown as RequestRow[];
    const rows = await finishRequests(organizationId, read.slice(0, size).map(toRequest), viewer);
    return { rows, next: nextHistoryCursor(read, size), meta: listMetaOf(rows, size, (r) => r.createdAt) };
}

/** The list reads' last step: each row's stock on hand, then the allied askers withheld from this viewer. */
async function finishRequests(organizationId: string, rows: WarehouseRequest[], viewer: IntelReaderSource | null | undefined): Promise<WarehouseRequest[]> {
    if (rows.length === 0) return rows;

    const stockIds = Array.from(new Set(rows.map((r) => r.stockId)));
    const { data: qtyRows, error: qtyErr } = await supabase
        .from('v_warehouse_stock_with_qty')
        .select('id, quantity_on_hand')
        .eq('organization_id', organizationId)
        .in('id', stockIds)
        .limit(stockIds.length);
    handleSupabaseError({ error: qtyErr, message: 'Failed to load stock on hand' });
    const qtyById = new Map<number, number>();
    for (const q of (qtyRows || [])) qtyById.set(q.id, Number(q.quantity_on_hand) || 0);
    for (const r of rows) {
        if (r.stock) r.stock.quantityOnHand = qtyById.get(r.stockId) ?? 0;
    }
    return withholdAskers(organizationId, viewer, rows);
}

// --- The search's Warehouse leg -------------
// A commodity is found by its name on a live catalogue line, as the Stock list shows it, and read as ONE statement: every
// stock line of the org on such a commodity, with the view's own on hand and the line's level (019 logistics_short's floor),
// grouped into one item with its depots (lib/logistics/stockItems.ts). Warehouse rows carry no per-row gate past
// warehouse:view, so the org scope is the whole row gate. Every word is matched in SQL, so nothing past the cut is
// unfiltered; past STOCK_SEARCH_READ_MAX lines a depot's figure could be short, so the read fails, never a floor drawn as a
// count. A failure throws with the PostgREST code alone (the message can quote the filter, and with it the term).

/** The column a stock search matches in the Warehouse: the commodity's name. */
export const WAREHOUSE_SEARCH_COLUMNS: readonly string[] = Object.freeze(['warehouse_catalog.name']);

const WH_STOCK_SEARCH_SELECT = 'id, catalog_id, location_id, quantity_on_hand, min_level, updated_at, catalog:warehouse_catalog!inner(id, name, unit, archived_at), location:quartermaster_locations(id, name, archived_at)';

interface WarehouseSearchLine {
    id: number; catalog_id: number | null; location_id: number | null; quantity_on_hand: number | null; min_level: number | null; updated_at: string | null;
    catalog: { id: number; name: string; unit: string | null } | null;
    location: { id: number; name: string; archived_at: string | null } | null;
}

function warehouseStockItems(rows: readonly WarehouseSearchLine[]): StockItem[] {
    return stockItemsOf(rows.filter((r) => r.catalog !== null && r.catalog_id !== null).map((r): StockLine => ({
        item: `wh-${r.catalog_id}`, store: 'warehouse', name: r.catalog?.name ?? '', unit: r.catalog?.unit ?? null,
        placeId: r.location?.id ?? r.location_id, place: r.location?.name ?? null, placeLive: r.location !== null && r.location.archived_at === null,
        quantity: Number(r.quantity_on_hand ?? 0), floor: r.min_level ?? null, at: r.updated_at,
    })));
}

/** The org's commodities whose name holds every word (live catalogue lines), each with its depots and floors. One statement. */
export async function searchWarehouseStockItems(organizationId: string, words: readonly string[]): Promise<StockItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    if (words.length === 0) return [];
    let q = supabase.from('v_warehouse_stock_with_qty').select(WH_STOCK_SEARCH_SELECT).eq('organization_id', orgId).is('catalog.archived_at', null);
    for (const w of words) q = q.ilike('catalog.name', `%${escapeLikePattern(w)}%`);
    return warehouseStockItems(stockSearchRows<WarehouseSearchLine>(await q.order('id', { ascending: true }).limit(STOCK_SEARCH_READ_MAX), 'the stock searched'));
}

/** The same items by commodity id, for the recents' re-check: the same select and rule, no words. */
export async function readWarehouseStockItems(organizationId: string, catalogIds: readonly number[]): Promise<StockItem[]> {
    const orgId = requireUuid(organizationId, 'organizationId');
    if (catalogIds.length === 0) return [];
    const q = supabase.from('v_warehouse_stock_with_qty').select(WH_STOCK_SEARCH_SELECT).eq('organization_id', orgId).is('catalog.archived_at', null)
        .in('catalog_id', [...catalogIds]);
    return warehouseStockItems(stockSearchRows<WarehouseSearchLine>(await q.order('id', { ascending: true }).limit(STOCK_SEARCH_READ_MAX), 'the stock checked'));
}

// --- Realtime by-id detail fetchers (Phase 4 targeted hydration) -----------
// Each returns the single list-shaped row with FULL read-parity to its list
// fetcher (same shared SELECT + org scope). Returns null for a genuine
// not-found (deleted → client removes locally); THROWS on any other error so
// the client self-heals via a full refetch. Warehouse rows are org-only with no
// per-row clearance filter, so .eq(id).eq(organization_id) is exact parity.

export async function getWarehouseCatalogItem(organizationId: string, id: number): Promise<WarehouseCatalogItem | null> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('warehouse_catalog')
        .select(WH_CATALOG_READ)
        .eq('id', id)
        .eq('organization_id', orgId)
        .maybeSingle();
    if (error) throw error;
    return data ? toCatalogItem(data as unknown as CatalogRow) : null;
}

export async function getWarehouseStockRow(organizationId: string, id: number): Promise<WarehouseStock | null> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('v_warehouse_stock_with_qty')
        .select(WH_STOCK_SELECT)
        .eq('id', id)
        .eq('organization_id', orgId)
        .maybeSingle();
    if (error) throw error;
    return data ? toStock(data as unknown as StockRow) : null;
}

/** `viewer`: as listWithdrawalRequests (read-parity: the same asker withheld from the same reader). */
export async function getWithdrawalRequest(organizationId: string, id: string, viewer: IntelReaderSource | null | undefined): Promise<WarehouseRequest | null> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('warehouse_requests')
        .select(WH_REQUEST_SELECT)
        .eq('id', id)
        .eq('organization_id', orgId)
        // Read-parity with the slice's load query (listWithdrawalRequests
        // {status:'open'}): the warehouseRequests slice holds OPEN requests
        // only, so a deny/cancel/fulfil transition must resolve to null here →
        // the client REMOVES the row instead of upserting a terminal-status row
        // the list would never have shown.
        .in('status', ['pending', 'approved'])
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const row = toRequest(data as unknown as RequestRow);
    // Hydrate quantity_on_hand for the embedded stock (same as the list path).
    if (row.stock) {
        const { data: qty, error: qtyErr } = await supabase
            .from('v_warehouse_stock_with_qty')
            .select('id, quantity_on_hand')
            .eq('organization_id', orgId)
            .eq('id', row.stockId)
            .maybeSingle();
        if (qtyErr) throw qtyErr;
        row.stock.quantityOnHand = qty ? (Number(qty.quantity_on_hand) || 0) : 0;
    }
    return (await withholdAskers(orgId, viewer, [row]))[0];
}

// The three exits of `pending` return WHETHER A ROW MOVED. Each is a
// status-guarded UPDATE, so a foreign, unknown or already-moved id matches zero
// rows and — with a bare `.update()` — returns normally, exactly like success.
// The action handler resolves every manager's owed-work row for the subject
// after the call, so a no-op that reads as success let a Member clear another
// member's still-pending request out of every inbox with two permitted calls
// (`warehouse:list_withdrawals` + `warehouse:cancel_withdrawal`, both seeded
// Member defaults) and no audit. `.select('id')` makes the row count visible;
// the handler gates the resolve (and the emit stays on the true path only).
/**
 * What a decision did: whether a row moved, and whom to tell (the requester) — and, on an approval, how much. An
 * allied org's ask has no member requester (`requestedByUserId` null) and names the asking org instead, which the
 * handler tells (alliance_kit_decided), never a member id of 0.
 */
export type WithdrawalDecision =
    | { applied: true; requestedByUserId: number | null; requesterOrgId: string | null; requested: number; approved: number }
    | { applied: false };

const requesterOf = (row: { requested_by_user_id: number | null; requester_org_id?: string | null }): { requestedByUserId: number | null; requesterOrgId: string | null } => ({
    requestedByUserId: row.requested_by_user_id === null || row.requested_by_user_id === undefined ? null : Number(row.requested_by_user_id),
    requesterOrgId: row.requester_org_id ?? null,
});

/**
 * `warehouse:approve_withdrawal`: all of it, or PART of it, clamped on the SERVER — the amount is a whole number
 * from 1 to what was asked (`clampApproval`; above is cut to the ask) and must be on the shelf now (on hand − what
 * OTHER open requests hold); below the ask a reason (1–300) is required and stored as the request's reason. One
 * conditional UPDATE on `status = 'pending'` AND the requested quantity it read, so a request that moved or changed
 * in between is not approved.
 */
export async function approveWithdrawalRequest(
    organizationId: string,
    requestId: string,
    actorUserId: number,
    opts: { approvedQuantity?: unknown; reason?: unknown } = {},
): Promise<WithdrawalDecision> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data: req, error: readErr } = await supabase.from('warehouse_requests')
        .select('id, stock_id, status, requested_quantity, requested_by_user_id, requester_org_id')
        .eq('id', requestId)
        .eq('organization_id', orgId)
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load withdrawal request' });
    if (!req || req.status !== 'pending') return { applied: false };
    const requested = Number(req.requested_quantity);
    const approved = clampApproval(requested, opts.approvedQuantity);
    if (approved === null) throw new Error('Approve at least 1.');
    let reason: string | null = null;
    if (approved < requested) {
        const problem = reasonProblem(opts.reason, WITHDRAWAL_REASON_MAX);
        if (problem) throw new Error(`Enter a reason for the partial approval. ${problem === 'Say why.' ? '' : problem}`.trim());
        reason = String(opts.reason).trim();
    }
    // On the shelf for THIS request: on hand minus what the other open requests and agreed sales hold (the view's
    // reserved figure counts this request at its ask, so it is added back).
    const { data: qty, error: qtyErr } = await supabase.from('v_warehouse_stock_with_qty')
        .select('quantity_on_hand, quantity_reserved')
        .eq('organization_id', orgId)
        .eq('id', req.stock_id)
        .maybeSingle();
    handleSupabaseError({ error: qtyErr, message: 'Failed to load stock on hand' });
    if (!qty) throw new Error('That stock line is no longer available.');
    const free = Number(qty.quantity_on_hand ?? 0) - Number(qty.quantity_reserved ?? 0) + requested;
    if (approved > free) throw new Error(`Only ${Math.max(free, 0)} available to approve.`);
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('warehouse_requests')
        .update({
            status: 'approved',
            approved_quantity: approved,
            denial_reason: reason,
            approved_by_user_id: actorUserId,
            approved_at: now,
            updated_at: now,
        })
        .eq('id', requestId)
        .eq('organization_id', orgId)
        .eq('status', 'pending')
        .eq('requested_quantity', requested)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to approve withdrawal request' });
    const applied = (data ?? []).length > 0;
    if (!applied) return { applied: false };
    broadcastToOrg(organizationId, 'warehouse:request_update', { requestId });
    return { applied: true, ...requesterOf(req), requested, approved };
}

/** `warehouse:deny_withdrawal`: a reason is required and the requester reads it. */
export async function denyWithdrawalRequest(organizationId: string, requestId: string, actorUserId: number, denialReason?: unknown): Promise<WithdrawalDecision> {
    const problem = reasonProblem(denialReason, WITHDRAWAL_REASON_MAX);
    if (problem) throw new Error(problem === 'Say why.' ? 'Enter a reason for denying the request.' : problem);
    const { data, error } = await supabase.from('warehouse_requests')
        .update({
            status: 'denied',
            approved_by_user_id: actorUserId,
            approved_at: new Date().toISOString(),
            denial_reason: String(denialReason).trim(),
            updated_at: new Date().toISOString(),
        })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .in('status', ['pending', 'approved'])
        .select('id, requested_by_user_id, requester_org_id, requested_quantity');
    handleSupabaseError({ error, message: 'Failed to deny withdrawal request' });
    const row = (data ?? [])[0] as { id: string; requested_by_user_id: number | null; requester_org_id: string | null; requested_quantity: number } | undefined;
    if (!row) return { applied: false };
    broadcastToOrg(organizationId, 'warehouse:request_update', { requestId });
    return { applied: true, ...requesterOf(row), requested: Number(row.requested_quantity), approved: 0 };
}

/** A request's requester and the amount it moved, read BY ID in the org. */
export async function getWithdrawalRequester(organizationId: string, requestId: string): Promise<{ requestedByUserId: number | null; requesterOrgId: string | null; quantity: number } | null> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('warehouse_requests')
        .select('requested_by_user_id, requester_org_id, requested_quantity, approved_quantity')
        .eq('id', requestId)
        .eq('organization_id', orgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load withdrawal request' });
    if (!data) return null;
    return { ...requesterOf(data), quantity: Number(data.approved_quantity ?? data.requested_quantity) };
}

/** `warehouse:set_price`: a line's price per unit in aUEC, or null (not priced). Manual only. */
export async function setWarehousePrice(organizationId: string, catalogId: number, price: unknown): Promise<void> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const problem = priceProblem(price);
    if (problem) throw new Error(problem);
    await assertWarehouseCatalogInOrg(orgId, catalogId);
    const value = price as number | null;
    const { error } = await supabase.from('warehouse_catalog')
        .update({ price_per_unit_uec: value, price_set_at: value === null ? null : new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', catalogId)
        .eq('organization_id', orgId);
    handleSupabaseError({ error, message: 'Failed to set the price' });
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId });
}

/**
 * `warehouse:link_commodity`: pin a line to the game catalogue's commodity, or unpin it (null). Manual only.
 * The commodity must exist; the line must be this org's.
 */
export async function linkWarehouseCommodity(organizationId: string, catalogId: number, platformCommodityId: unknown): Promise<void> {
    const orgId = requireUuid(organizationId, 'organizationId');
    await assertWarehouseCatalogInOrg(orgId, catalogId);
    let key: number | null = null;
    if (platformCommodityId !== null) {
        if (typeof platformCommodityId !== 'number' || !Number.isSafeInteger(platformCommodityId) || platformCommodityId <= 0) {
            throw new Error('Select a commodity from the catalogue.');
        }
        const { data, error } = await supabase.from('warehouse_platform_commodities')
            .select('id')
            .eq('id', platformCommodityId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to check the commodity' });
        if (!data) throw new Error('That commodity is not in the catalogue.');
        key = platformCommodityId;
    }
    const { error } = await supabase.from('warehouse_catalog')
        .update({ platform_commodity_id: key, updated_at: new Date().toISOString() })
        .eq('id', catalogId)
        .eq('organization_id', orgId);
    handleSupabaseError({ error, message: 'Failed to link the commodity' });
    broadcastToOrg(organizationId, 'warehouse:catalog_update', { catalogId });
}

/** A client-supplied catalogue line id is this org's, or a SecurityDenial. */
async function assertWarehouseCatalogInOrg(organizationId: string, catalogId: unknown): Promise<void> {
    if (typeof catalogId !== 'number' || !Number.isSafeInteger(catalogId) || catalogId <= 0) throw new Error('Select a catalogue line.');
    const { data, error } = await supabase.from('warehouse_catalog')
        .select('id')
        .eq('id', catalogId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate catalogue line' });
    if (!data) {
        throw new SecurityDenial('Catalogue line does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, catalogId },
        });
    }
}

export async function cancelWithdrawalRequest(organizationId: string, requestId: string, requesterUserId: number): Promise<boolean> {
    const { data, error } = await supabase.from('warehouse_requests')
        .update({
            status: 'cancelled',
            updated_at: new Date().toISOString(),
        })
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .eq('requested_by_user_id', requesterUserId)
        .in('status', ['pending', 'approved'])
        .select('id');
    handleSupabaseError({ error, message: 'Failed to cancel withdrawal request' });
    const applied = (data ?? []).length > 0;
    if (applied) broadcastToOrg(organizationId, 'warehouse:request_update', { requestId });
    return applied;
}

export async function fulfilWithdrawalRequest(organizationId: string, requestId: string, actorUserId: number): Promise<string> {
    // Tenant-scope guard before calling the proc.
    const { data: row, error: lookupErr } = await supabase.from('warehouse_requests')
        .select('id')
        .eq('id', requestId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: lookupErr, message: 'Failed to validate request' });
    if (!row) {
        throw new SecurityDenial('Request not found in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, requestId },
        });
    }

    const { data, error } = await supabase.rpc('warehouse_fulfil_request', {
        p_request_id: requestId,
        p_actor_id: actorUserId,
    });
    handleSupabaseError({ error, message: 'Failed to fulfil withdrawal request' });
    broadcastToOrg(organizationId, 'warehouse:request_update', { requestId });
    broadcastToOrg(organizationId, 'warehouse:stock_update', {});
    return data as string;
}

// ---------------------------------------------------------------------------
// Overview + CSV export
// ---------------------------------------------------------------------------

export async function getWarehouseOverview(organizationId: string): Promise<WarehouseOverview> {
    const orgId = requireUuid(organizationId, 'organizationId');
    // Single SQL aggregate — no longer fetches every stock row + every open request just to compute SUMs. ~5 numbers
    // vs potentially hundreds of KB. The catalogue's line count (a head count, org-scoped) rides along, so the page
    // can tell a failed bundle from an empty catalogue; a failed read must never draw the first-run card that invites
    // duplicates.
    const [{ data, error }, catalogueCount] = await Promise.all([
        supabase.rpc('warehouse_overview_stats', { p_org_id: orgId }),
        listWarehouseCatalogCount(orgId),
    ]);
    handleSupabaseError({ error, message: 'Failed to load warehouse overview stats' });
    const row: Record<string, unknown> = (data && data[0]) || {};
    return {
        totalStocks: Number(row.total_stocks ?? 0),
        totalOnHand: Number(row.total_on_hand ?? 0),
        totalReserved: Number(row.total_reserved ?? 0),
        lowStockCount: Number(row.low_stock_count ?? 0),
        openRequestCount: Number(row.open_request_count ?? 0),
        catalogueCount,
    };
}

export interface WarehouseStockExportRow {
    commodity: string;
    quality: string;
    category: string;
    unit: string;
    location: string;
    onHand: number;
    reserved: number;
    notes: string;
}

export interface WarehouseStockExportPage {
    rows: WarehouseStockExportRow[];
    total: number;
    nextOffset: number | null;
    /** Present only on the first page (offset === 0). */
    filename?: string;
}

// Stock CSV export, paginated. Returns raw row objects so the client can
// assemble the CSV in one Blob at the end of the loop — avoids re-streaming
// the header on every page and avoids the server holding an unbounded string
// in memory.
export async function exportWarehouseCsv(
    organizationId: string,
    opts: { offset?: number; limit?: number } = {},
): Promise<WarehouseStockExportPage> {
    const orgId = requireUuid(organizationId, 'organizationId');
    const safeLimit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    const safeOffset = Math.max(opts.offset ?? 0, 0);

    const total = await listWarehouseStockCount(orgId);
    const stocks = await listWarehouseStock(orgId, { offset: safeOffset, limit: safeLimit });

    const rows: WarehouseStockExportRow[] = stocks.map((s) => ({
        commodity: s.catalog?.name ?? '',
        quality: s.catalog?.qualityLabel ?? '',
        category: s.catalog?.category ?? '',
        unit: s.catalog?.unit ?? '',
        location: s.location?.name ?? '',
        onHand: s.quantityOnHand,
        reserved: s.quantityReserved,
        notes: s.notes ?? '',
    }));

    const consumedThroughEnd = safeOffset + rows.length;
    const nextOffset = consumedThroughEnd < total && rows.length > 0 ? consumedThroughEnd : null;

    const page: WarehouseStockExportPage = { rows, total, nextOffset };
    if (safeOffset === 0) {
        const date = new Date().toISOString().slice(0, 10);
        page.filename = `warehouse-${date}.csv`;
    }
    return page;
}

// ===========================================================================
// PLATFORM COMMODITY CATALOG (UEX-sourced, platform-admin only)
// ===========================================================================
// Standalone from tenant warehouse_catalog. Lives in warehouse_platform_commodities.
// Tenant code (listWarehouseCatalog etc.) is intentionally untouched — this table is
// only ever read via the platform: RPC actions.

export async function listPlatformCommodityCategories(): Promise<WarehousePlatformCategory[]> {
    const { data, error } = await supabase.from('warehouse_platform_categories')
        .select('id, slug, uex_kind, display_name, sort_order, is_hidden, created_at, updated_at')
        .order('sort_order', { ascending: true })
        .order('display_name', { ascending: true });
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load warehouse platform categories' });
    return (data || []).map(toWarehousePlatformCategory);
}

export async function updatePlatformCommodityCategory(id: number, patch: Partial<Tables<'warehouse_platform_categories'>>) {
    if (!Object.keys(patch).length) throw new Error('No updatable fields provided');
    patch.updated_at = new Date().toISOString();
    const { data: wrote, error } = await supabase.from('warehouse_platform_categories')
        .update(patch)
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update warehouse platform category' });
    assertPlatformWroteRow(wrote);
}

export async function deletePlatformCommodityCategory(id: number) {
    const count = await checkedCount(supabase.from('warehouse_platform_commodities')
        .select('id', { count: 'exact', head: true })
        .eq('platform_category_id', id), "Couldn't count the commodities in this category. Nothing was deleted.");
    if (count > 0) {
        throw new Error(`Cannot delete: ${count} commodity row(s) reference this category. Reassign first.`);
    }
    const { data: gone, error } = await supabase.from('warehouse_platform_categories')
        .delete()
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete warehouse platform category' });
    assertPlatformWroteRow(gone);
}

export interface ListPlatformCommoditiesOptions {
    search?: string;
    platformCategoryId?: number | null;
    illegalOnly?: boolean;
    legalOnly?: boolean;
    limit?: number;
    offset?: number;
}

/** What the commodities' search box looks in, for the list and its count. */
const COMMODITY_SEARCH_COLS = ['name', 'kind', 'code'] as const;

export async function getPlatformCommodityCatalog(opts: ListPlatformCommoditiesOptions = {}): Promise<WarehousePlatformCommodity[]> {
    const search = listSearchOf(opts.search, COMMODITY_SEARCH_COLS);
    if (search.rows === 'none') return [];
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const offset = Math.max(opts.offset ?? 0, 0);
    let qb = supabase.from('warehouse_platform_commodities').select('id, external_id, external_uuid, slug, name, code, kind, weight_scu, price_buy, price_sell, is_available, is_available_live, is_visible, is_extractable, is_mineral, is_raw, is_pure, is_refined, is_refinable, is_harvestable, is_buyable, is_sellable, is_temporary, is_illegal, is_volatile_qt, is_volatile_time, is_inert, is_explosive, is_buggy, is_fuel, wiki_url, platform_category_id, uex_date_added, uex_date_modified, last_synced_at, created_at, updated_at');
    if (search.rows === 'matching') qb = qb.or(search.or);
    if (opts.platformCategoryId != null) qb = qb.eq('platform_category_id', opts.platformCategoryId);
    if (opts.illegalOnly) qb = qb.eq('is_illegal', true);
    if (opts.legalOnly) qb = qb.or('is_illegal.is.null,is_illegal.eq.false');
    qb = qb.order('name', { ascending: true }).range(offset, offset + limit - 1);
    const { data, error } = await qb;
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load platform commodity catalog' });
    return (data || []).map(toWarehousePlatformCommodity);
}

/**
 * Platform commodities with usage counts for the visible page: how many org catalog lines carry
 * the commodity's key (warehouse_catalog.platform_commodity_id). Exact, or the read throws.
 */
export async function getPlatformCommodityCatalogWithUsage(opts: ListPlatformCommoditiesOptions = {}): Promise<WarehousePlatformCommodityWithUsage[]> {
    const rows = await getPlatformCommodityCatalog(opts);
    if (rows.length === 0) return [];
    const ids = rows.map(c => c.id);
    const usage = await usesByEntry<{ id: number; platform_commodity_id: number | null }>({
        what: 'warehouse_catalog commodity usage', words: "Couldn't count the org catalog lines using these commodities.", ids, entryOf: (r) => r.platform_commodity_id,
        page: (after, size, withCount) => {
            let q = supabase.from('warehouse_catalog').select('id, platform_commodity_id', withCount ? { count: 'exact' } : undefined).in('platform_commodity_id', ids);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        },
        countOne: (id) => supabase.from('warehouse_catalog').select('id', { count: 'exact', head: true }).eq('platform_commodity_id', id),
    });
    return rows.map(c => ({ ...c, usageCount: usage.get(c.id) ?? 0 }));
}

export async function getPlatformCommodityCatalogCount(opts: ListPlatformCommoditiesOptions = {}): Promise<number> {
    const search = listSearchOf(opts.search, COMMODITY_SEARCH_COLS);
    if (search.rows === 'none') return 0;
    let qb = supabase.from('warehouse_platform_commodities').select('id', { count: 'exact', head: true });
    if (search.rows === 'matching') qb = qb.or(search.or);
    if (opts.platformCategoryId != null) qb = qb.eq('platform_category_id', opts.platformCategoryId);
    if (opts.illegalOnly) qb = qb.eq('is_illegal', true);
    if (opts.legalOnly) qb = qb.or('is_illegal.is.null,is_illegal.eq.false');
    const { count, error } = await qb;
    if (error && error.code === '42P01') return 0;
    handleSupabaseError({ error, message: 'Failed to count platform commodities' });
    if (typeof count !== 'number') throw new Error("Couldn't count the commodities. Try again.");
    return count;
}

/**
 * Sync from UEX. Two-pass:
 *   1. Derive distinct kinds from the response and upsert into
 *      warehouse_platform_categories by slug. Admin display_name is preserved
 *      across re-syncs (we only set display_name on first insert).
 *   2. Upsert each commodity row by external_id (the UEX commodity id).
 */
export async function syncPlatformCommodityCatalog() {
    const commodities = withDistinctSlugs(await fetchUexCommodities());
    log.info('uex commodities fetched', { count: commodities.length });

    // Pass 1: categories
    const distinctKinds = new Map<string, string>();
    for (const c of commodities) {
        if (!c.kind) continue;
        const slug = slugify(c.kind);
        if (slug && !distinctKinds.has(slug)) distinctKinds.set(slug, c.kind);
    }

    // Read before any write: with no categories known, every commodity would be written with none.
    const { data: existingCats, error: catsError } = await supabase.from('warehouse_platform_categories').select('id, slug');
    handleSupabaseError({ error: catsError, message: "Couldn't load the commodity categories. Nothing was synced." });
    const existingBySlug = new Map<string, number>();
    for (const r of (existingCats || [])) existingBySlug.set(r.slug, r.id);

    const catFkLookup = new Map<string, number>();
    let categoriesInserted = 0;
    let categoriesUpdated = 0;
    let categoryErrors = 0;

    for (const [slug, kind] of distinctKinds) {
        const existingId = existingBySlug.get(slug);
        if (existingId !== undefined) {
            // Refresh uex_kind only; preserve admin-edited display_name.
            const { error } = await supabase.from('warehouse_platform_categories')
                .update({ uex_kind: kind, updated_at: new Date().toISOString() })
                .eq('id', existingId);
            if (error) {
                categoryErrors++;
                log.warn('commodity category update failed', { slug, code: error.code });
            } else categoriesUpdated++;
            catFkLookup.set(slug, existingId);
        } else {
            const { data, error } = await supabase.from('warehouse_platform_categories')
                .insert({ slug, uex_kind: kind, display_name: kind })
                .select('id')
                .single();
            if (error || !data) {
                categoryErrors++;
                log.warn('commodity category insert failed', { slug, code: error?.code });
            } else {
                catFkLookup.set(slug, data.id);
                categoriesInserted++;
            }
        }
    }

    // Pass 2: commodities (batched)
    const COMMODITY_BATCH_SIZE = 100;
    let updated = 0;
    let errors = 0;
    const rows = commodities.map(c => mapUexCommodityToWarehouseRow(c, catFkLookup));
    const names = commodities.map(c => c.name || '?');

    for (let i = 0; i < rows.length; i += COMMODITY_BATCH_SIZE) {
        const batch = rows.slice(i, i + COMMODITY_BATCH_SIZE);
        const { error } = await supabase.from('warehouse_platform_commodities')
            .upsert(batch, { onConflict: 'external_id' });
        if (error) {
            // Fall back to per-row upserts on batch failure.
            for (let j = 0; j < batch.length; j++) {
                const { error: rowErr } = await supabase.from('warehouse_platform_commodities')
                    .upsert(batch[j], { onConflict: 'external_id' });
                if (rowErr) {
                    errors++;
                    if (errors <= 5) log.warn('uex commodity upsert failed', { name: names[i + j], code: rowErr.code });
                } else {
                    updated++;
                }
            }
        } else {
            updated += batch.length;
        }
    }

    log.info('uex commodities sync done', { synced: updated, errors, categoriesInserted, categoriesUpdated, categoryErrors });
    return {
        commoditiesSynced: updated,
        commodityErrors: errors,
        categoriesInserted,
        categoriesUpdated,
        /** Category rows that failed to save: a new one's commodities are written with no category. */
        categoryErrors,
    };
}

export async function updatePlatformCommodity(id: number, patch: Partial<Tables<'warehouse_platform_commodities'>>) {
    if (!Object.keys(patch).length) throw new Error('No updatable fields provided');
    patch.updated_at = new Date().toISOString();
    const { data: wrote, error } = await supabase.from('warehouse_platform_commodities')
        .update(patch)
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update platform commodity' });
    assertPlatformWroteRow(wrote);
}

/**
 * "A catalogue row an org uses cannot be deleted": refused in words while any org catalog line
 * carries the commodity's key. The FK (ON DELETE RESTRICT) is the backstop.
 */
export async function deletePlatformCommodity(id: number) {
    const used = await checkedCount(supabase.from('warehouse_catalog')
        .select('id', { count: 'exact', head: true })
        .eq('platform_commodity_id', id), "Couldn't count the org catalog lines using this commodity. Nothing was deleted.");
    if (used > 0) {
        throw new Error(`Cannot delete: ${used} org catalog ${used === 1 ? 'line uses' : 'lines use'} this commodity. Merge it into another instead.`);
    }
    const { data: gone, error } = await supabase.from('warehouse_platform_commodities')
        .delete()
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete platform commodity' });
    assertPlatformWroteRow(gone);
}

/** Merge: the org lines keyed to the loser are re-keyed to the keeper, then the loser goes. */
export async function mergePlatformCommodities(keepId: number, deleteId: number) {
    if (keepId === deleteId) throw new Error('Cannot merge a commodity with itself');
    const { data: both, error: lookupErr } = await supabase.from('warehouse_platform_commodities')
        .select('id')
        .in('id', [keepId, deleteId])
        .limit(2);
    handleSupabaseError({ error: lookupErr, message: 'Failed to look up commodities to merge' });
    if ((both ?? []).length !== 2) throw new Error('Both commodities must exist.');

    const { error: rekeyErr } = await supabase.from('warehouse_catalog')
        .update({ platform_commodity_id: keepId, updated_at: new Date().toISOString() })
        .eq('platform_commodity_id', deleteId);
    handleSupabaseError({ error: rekeyErr, message: 'Failed to re-key catalog lines during merge' });

    await moveNames('commodities', keepId, deleteId);
    await deletePlatformCommodity(deleteId);
    return { merged: true };
}

export async function repairPlatformCommodityCatalogDuplicates() {
    // UEX commodities are keyed by external_id (UNIQUE constraint), so true
    // duplicates can only come from manual admin inserts. Find rows sharing
    // a slug and report them — don't auto-merge since we can't pick canonical.
    const rows = await wholeCatalogue<{ id: number; slug: string; name: string; external_id: number }>('warehouse_platform_commodities duplicate check',
        (after, size, withCount) => {
            let q = supabase.from('warehouse_platform_commodities').select('id, slug, name, external_id', withCount ? { count: 'exact' } : undefined);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        });
    const bySlug = new Map<string, Array<{ id: number; name: string; external_id: number }>>();
    for (const r of rows) {
        if (!bySlug.has(r.slug)) bySlug.set(r.slug, []);
        bySlug.get(r.slug)!.push({ id: r.id, name: r.name, external_id: r.external_id });
    }
    const summary: string[] = [];
    let groupsFound = 0;
    for (const [slug, group] of bySlug) {
        if (group.length > 1) {
            groupsFound++;
            summary.push(`Slug "${slug}" used by ${group.length} rows: ${group.map(g => `id=${g.id}(ext=${g.external_id})`).join(', ')}`);
        }
    }
    return { groupsFound, summary };
}

