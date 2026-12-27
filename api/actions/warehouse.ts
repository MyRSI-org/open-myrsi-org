import * as db from '../../lib/db.js';
import { sendPushToUsers } from '../../lib/push.js';
// Direct imports, never via the lib/db.js barrel: tests that mock the barrel must
// still see the real owed row and its resolve.
import { oweWithdrawal, resolveWithdrawalOwed } from '../../lib/db/warehouseOwed.js';
import { tellKitDecided, type KitOutcome } from '../../lib/db/alliances/notices.js';
import { log as baseLog } from '../../lib/log.js';
import { tellMembers } from './logistics.js';
import { setStockLevel } from '../../lib/db/stockLevels.js';
import { supplyActions } from '../../lib/db/logisticsSupply.js';
import { readWithdrawalHaul } from '../../lib/db/warehouseHaul.js';
import { landHistoryCursor, landHistoryTerm } from '../../lib/db/historyPage.js';
import type { IntelReaderSource } from '../../lib/intelReader.js';
import type {
    WarehouseCatalogCategory,
    WarehouseMovementReason,
    WarehouseReasonCategory,
    WarehouseRequestStatus,
} from '../../types.js';

const log = baseLog.child({ module: 'actions.warehouse' });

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

// --- CATALOG ---

interface SearchCatalogPayload extends OrgScopedPayload {
    query: string;
    source?: 'custom' | 'platform' | 'both';
    limit?: number;
}

interface CreateCatalogItemPayload extends OrgScopedPayload {
    name: string;
    category: WarehouseCatalogCategory;
    qualityLabel?: string | null;
    unit?: string;
    description?: string | null;
}

interface UpdateCatalogItemPayload extends OrgScopedPayload {
    catalogId: number;
    name?: string;
    category?: WarehouseCatalogCategory;
    qualityLabel?: string | null;
    unit?: string;
    description?: string | null;
}

interface ArchiveCatalogItemPayload extends OrgScopedPayload {
    catalogId: number;
    archive?: boolean;
}

interface CatalogItemPayload extends OrgScopedPayload {
    catalogId: number;
}

interface PaginatedExportPayload extends OrgScopedPayload {
    offset?: number;
    limit?: number;
}

interface ImportCatalogPayload extends OrgScopedPayload {
    items: unknown;
    offset?: number;
    limit?: number;
}

interface PreviewImportCatalogPayload extends OrgScopedPayload {
    items: unknown;
}

// --- LOCATIONS (aliases onto api/actions/places.ts — see the handlers below) ---

interface ApproveWithdrawalPayload extends ActorScopedPayload {
    requestId: string;
    approvedQuantity?: unknown;
    reason?: unknown;
}

interface GetHaulPayload extends OrgScopedPayload {
    /** The dispatcher's session member: the crew half reads their fleet:view. */
    user?: { permissions?: readonly string[] | null };
    requestIds?: unknown;
}

interface SetStockLevelPayload extends ActorScopedPayload {
    stockId?: unknown;
    minLevel?: unknown;
}

interface SetStockNotePayload extends OrgScopedPayload {
    stockId?: unknown;
    notes?: unknown;
}

interface SetPricePayload extends OrgScopedPayload {
    catalogId: number;
    price?: unknown;
}

interface LinkCommodityPayload extends OrgScopedPayload {
    catalogId: number;
    platformCommodityId?: unknown;
}

// --- STOCK ---

interface ListStockPayload extends OrgScopedPayload {
    catalogId?: number | string | null;
    locationId?: number | string | null;
    limit?: number;
    offset?: number;
}

interface CountStockPayload extends OrgScopedPayload {
    catalogId?: number | string | null;
    locationId?: number | string | null;
}

interface CreateStockPayload extends OrgScopedPayload {
    catalogId: number;
    locationId: number;
    notes?: string | null;
    source?: string;
    qualityLabel?: string | null;
}

interface StockPayload extends OrgScopedPayload {
    stockId: number | string;
}

interface AdjustStockPayload extends ActorScopedPayload {
    stockId: number;
    delta: number;
    reason: WarehouseMovementReason;
    notes?: string | null;
}

interface TransferStockPayload extends ActorScopedPayload {
    fromStockId: number;
    toStockId: number;
    quantity: number;
    notes?: string | null;
}

// --- MOVEMENTS ---

interface ListMovementsPayload extends OrgScopedPayload {
    stockId?: number;
    reason?: WarehouseMovementReason;
    actorUserId?: number;
    sinceIso?: string;
    untilIso?: string;
    limit?: number;
    offset?: number;
}

// --- WITHDRAWAL REQUESTS ---

interface RequestWithdrawalPayload extends ActorScopedPayload {
    stockId: number;
    requestedQuantity: number;
    reasonCategory: WarehouseReasonCategory;
    reasonNotes?: string | null;
}

/** Withdrawals › Mine: the session's member (the dispatcher forces `userId`); a payload without one fails closed. */
function mineOf(userId: unknown): number {
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) throw new Error('mineOf: the session member is required');
    return userId;
}

interface ListWithdrawalsPayload extends OrgScopedPayload {
    /** The dispatcher's session member: an allied org withheld from them is not named on its kit ask. */
    user?: IntelReaderSource;
    status?: WarehouseRequestStatus | 'open' | 'closed';
    requesterUserId?: number;
    stockId?: number;
    limit?: number;
    /** Warehouse History's page (closed asks, keyset, a term), answered as { rows, next, meta }. */
    paged?: boolean;
    /** With `paged`: only the session member's own closed asks (Withdrawals › Mine). The member is `userId`, the dispatcher's. */
    mine?: boolean;
    userId?: number;
    cursor?: unknown;
    term?: unknown;
}

interface WithdrawalActionPayload extends ActorScopedPayload {
    requestId: string;
}

interface DenyWithdrawalPayload extends ActorScopedPayload {
    requestId: string;
    denialReason?: unknown;
}

/**
 * OWED WORK (any warehouse:manage holder can approve or deny it): the row is an `action` on warehouse:<request id>,
 * written by ONE helper, and the whole group resolves when one of them acts (resolveWithdrawalOwed). Generic body; the
 * requester is never owed their own request.
 *
 * A decision on an allied org's kit ask (`requesterOrgId`, no member requester) tells the ASKING org's
 * alliance:manage holders, in their own tenant (alliance_kit_decided, fixed words), and never a member id the request
 * does not carry. A notice never fails the decision.
 */
function tellAskingOrg(grantorOrgId: string, askingOrgId: string, requestId: string, outcome: KitOutcome): Promise<void> {
    return tellKitDecided(askingOrgId, { requestId, outcome })
        .then(() => undefined, (err) => log.warn('a kit decision notice failed', { organizationId: grantorOrgId, requestId, err }));
}

/**
 * Warehouse RPC action handlers. Sister module to Quartermaster, but for bulk
 * fungible commodities (ore, refined materials, fuel, RMC, missiles).
 *
 * All mutations are tenant-scoped via the organizationId injected by services.ts.
 * Feature-flag gate and permission checks are enforced in services.ts before
 * these handlers are dispatched.
 */
export const warehouseActions = {
    // --- CATALOG ---
    'warehouse:list_catalog': async ({ organizationId }: OrgScopedPayload) =>
        db.listWarehouseCatalog(organizationId),

    'warehouse:search_catalog': async ({ organizationId, query, source, limit }: SearchCatalogPayload) =>
        db.searchWarehouseCatalog(organizationId, { query, source, limit }),

    'warehouse:create_catalog_item': async ({ organizationId, name, category, qualityLabel, unit, description }: CreateCatalogItemPayload) =>
        db.createWarehouseCatalogItem(organizationId, { name, category, qualityLabel, unit, description }),

    'warehouse:update_catalog_item': async ({ organizationId, catalogId, name, category, qualityLabel, unit, description }: UpdateCatalogItemPayload) =>
        db.updateWarehouseCatalogItem(organizationId, { id: catalogId, name, category, qualityLabel, unit, description }),

    'warehouse:archive_catalog_item': async ({ organizationId, catalogId, archive }: ArchiveCatalogItemPayload) =>
        db.archiveWarehouseCatalogItem(organizationId, catalogId, archive !== false),

    'warehouse:delete_catalog_item': async ({ organizationId, catalogId }: CatalogItemPayload) => {
        await db.deleteWarehouseCatalogItem(organizationId, catalogId);
        return { applied: true };
    },

    'warehouse:export_catalog': async ({ organizationId, offset, limit }: PaginatedExportPayload) =>
        db.exportWarehouseCatalog(organizationId, {
            offset: typeof offset === 'number' ? offset : undefined,
            limit: typeof limit === 'number' ? limit : undefined,
        }),

    'warehouse:preview_import_catalog': async ({ organizationId, items }: PreviewImportCatalogPayload) =>
        db.previewWarehouseCatalogImport(organizationId, items),

    'warehouse:import_catalog': async ({ organizationId, items, offset, limit }: ImportCatalogPayload) =>
        db.bulkUpsertWarehouseCatalog(organizationId, items, {
            offset: typeof offset === 'number' ? offset : 0,
            limit: typeof limit === 'number' ? limit : db.MAX_WAREHOUSE_IMPORT_BATCH_SIZE,
        }),

    // --- The four warehouse:*_location aliases are DELETED; places are the org's, read through the `places`
    // subset and written through org:places:* (lib/db/places.ts). The three qm:*_location writes stay until
    // 16.1 for tabs left open.

    // --- STOCK ---
    'warehouse:list_stock': async ({ organizationId, catalogId, locationId, limit, offset }: ListStockPayload) =>
        db.listWarehouseStock(organizationId, {
            catalogId: catalogId != null ? Number(catalogId) : null,
            locationId: locationId != null ? Number(locationId) : null,
            limit: typeof limit === 'number' ? limit : undefined,
            offset: typeof offset === 'number' ? offset : undefined,
        }),

    'warehouse:count_stock': async ({ organizationId, catalogId, locationId }: CountStockPayload) =>
        db.listWarehouseStockCount(organizationId, {
            catalogId: catalogId != null ? Number(catalogId) : null,
            locationId: locationId != null ? Number(locationId) : null,
        }),

    'warehouse:create_stock': async ({ organizationId, catalogId, locationId, notes, source, qualityLabel }: CreateStockPayload) =>
        db.createWarehouseStock(organizationId, {
            catalogId,
            locationId,
            notes,
            source: source === 'platform' ? 'platform' : 'custom',
            qualityLabel: typeof qualityLabel === 'string' ? qualityLabel : null,
        }),

    'warehouse:delete_stock': async ({ organizationId, stockId }: StockPayload) => {
        await db.deleteWarehouseStock(organizationId, Number(stockId));
        return { applied: true };
    },

    'warehouse:adjust_stock': async ({ organizationId, userId, stockId, delta, reason, notes }: AdjustStockPayload) => {
        const movementId = await db.adjustWarehouseStock(organizationId, stockId, delta, reason, userId, notes);
        return { movementId };
    },

    'warehouse:transfer_stock': async ({ organizationId, userId, fromStockId, toStockId, quantity, notes }: TransferStockPayload) => {
        const movementId = await db.transferWarehouseStock(organizationId, fromStockId, toStockId, quantity, userId, notes);
        return { movementId };
    },

    // --- MOVEMENTS ---
    'warehouse:list_movements': async ({ organizationId, stockId, reason, actorUserId, sinceIso, untilIso, limit, offset }: ListMovementsPayload) =>
        db.listWarehouseMovements(organizationId, { stockId, reason, actorUserId, sinceIso, untilIso, limit, offset }),

    'warehouse:export_csv': async ({ organizationId, offset, limit }: PaginatedExportPayload) =>
        db.exportWarehouseCsv(organizationId, {
            offset: typeof offset === 'number' ? offset : undefined,
            limit: typeof limit === 'number' ? limit : undefined,
        }),

    // --- WITHDRAWAL REQUESTS ---
    'warehouse:request_withdrawal': async ({ organizationId, userId, stockId, requestedQuantity, reasonCategory, reasonNotes }: RequestWithdrawalPayload) => {
        const request = await db.createWithdrawalRequest(organizationId, userId, {
            stockId, requestedQuantity, reasonCategory, reasonNotes,
        });
        void oweWithdrawal(organizationId, request.id, userId);
        return request;
    },

    'warehouse:list_withdrawals': async ({ organizationId, user, userId, status, requesterUserId, stockId, limit, paged, mine, cursor, term }: ListWithdrawalsPayload) =>
        (paged === true
            // Warehouse History's page: the cursor and term landed (a bad one refused, 400) before any read. Mine is the session's
            // member, never an id the caller names; no member fails closed.
            ? db.listClosedWithdrawalsPage(organizationId, { cursor: landHistoryCursor(cursor, 'uuid'), term: landHistoryTerm(term), limit, ...(mine === true ? { requester: mineOf(userId) } : {}) }, user ?? null)
            : db.listWithdrawalRequests(organizationId, { status, requesterUserId, stockId, limit }, user ?? null)),

    // The three exits of `pending` (approve / deny / the requester's own cancel) each clear the managers' action
    // rows. Fulfil is not one: it follows approve, by which point the rows are already resolved, except that the
    // SQL also fulfils a pending request, so fulfil resolves too. Awaited, never fatal.
    //
    // GATED on the db result, like finances and qm. The three db functions are status-guarded UPDATEs that report
    // whether a row moved; a foreign, unknown or already-moved id is a `false`, not a throw. Resolving on that
    // path would let a Member — `warehouse:list_withdrawals` lists every pending id and
    // `warehouse:cancel_withdrawal` is seeded to `warehouse:request` — clear the managers' owed-work rows for
    // ANOTHER member's still-pending request with no audit and no recreate path. Approve takes `approvedQuantity`
    // (1.requested, clamped and checked against the shelf on the SERVER) and a required `reason` below the ask.
    // The requester is told every outcome (bell only, generic, a link to the request).
    'warehouse:approve_withdrawal': async ({ organizationId, userId, requestId, approvedQuantity, reason }: ApproveWithdrawalPayload) => {
        const decision = await db.approveWithdrawalRequest(organizationId, requestId, userId, { approvedQuantity, reason });
        if (decision.applied) {
            await resolveWithdrawalOwed(organizationId, String(requestId), { by: 'user', userId });
            if (decision.requesterOrgId) {
                await tellAskingOrg(organizationId, decision.requesterOrgId, String(requestId), 'approved');
            } else if (decision.requestedByUserId !== null && decision.requestedByUserId !== userId) {
                const part = decision.approved < decision.requested;
                await tellMembers(organizationId, [decision.requestedByUserId], {
                    type: 'warehouse_request',
                    title: part ? 'Withdrawal partially approved' : 'Withdrawal approved',
                    body: part ? 'Your withdrawal was partially approved. View it for the reason.' : 'Your withdrawal was approved.',
                    link: 'warehouse', source: 'warehouse', sourceId: String(requestId),
                });
            }
        }
        return { applied: decision.applied };
    },

    'warehouse:deny_withdrawal': async ({ organizationId, userId, requestId, denialReason }: DenyWithdrawalPayload) => {
        const decision = await db.denyWithdrawalRequest(organizationId, requestId, userId, denialReason);
        if (decision.applied) {
            await resolveWithdrawalOwed(organizationId, String(requestId), { by: 'user', userId });
            if (decision.requesterOrgId) {
                await tellAskingOrg(organizationId, decision.requesterOrgId, String(requestId), 'denied');
            } else if (decision.requestedByUserId !== null && decision.requestedByUserId !== userId) {
                await tellMembers(organizationId, [decision.requestedByUserId], {
                    type: 'warehouse_request', title: 'Withdrawal denied', body: 'Your withdrawal was denied. View it for the reason.',
                    link: 'warehouse', source: 'warehouse', sourceId: String(requestId),
                });
            }
        }
        return { applied: decision.applied };
    },

    'warehouse:cancel_withdrawal': async ({ organizationId, userId, requestId }: WithdrawalActionPayload) => {
        const ok = await db.cancelWithdrawalRequest(organizationId, requestId, userId);
        if (ok) await resolveWithdrawalOwed(organizationId, String(requestId), { by: 'user', userId });
        return { applied: ok };
    },

    'warehouse:fulfil_withdrawal': async ({ organizationId, userId, requestId }: WithdrawalActionPayload) => {
        const movementId = await db.fulfilWithdrawalRequest(organizationId, requestId, userId);
        // warehouse_fulfil_request also fulfils a PENDING request, which skips approve; the managers' owed-work rows
        // are resolved here too (a no-op after an approve). Only after the fulfil moved the stock.
        await resolveWithdrawalOwed(organizationId, String(requestId), { by: 'user', userId });
        // The request is read BY ID (it was looked up in a one-row list of the org's newest requests, so the
        // requester was told only by luck).
        const request = await db.getWithdrawalRequester(organizationId, requestId).catch((err) => {
            log.warn('fulfil: the request could not be read back', { organizationId, requestId, err });
            return null;
        });
        if (request?.requesterOrgId) {
            // An allied org's kit ask: the asking org's managers, generic words (never the quantity).
            await tellAskingOrg(organizationId, request.requesterOrgId, String(requestId), 'fulfilled');
        } else if (request && request.requestedByUserId !== null && request.requestedByUserId !== userId) {
            // The requester's OWN withdrawal: fyi, about_me, subject warehouse:<request id>.
            // The quantity is theirs (they asked for it), so it stays.
            sendPushToUsers([request.requestedByUserId], {
                title: 'Withdrawal fulfilled',
                body: `Your withdrawal of ${request.quantity} has been released.`,
                tag: `wh-fulfilled-${requestId}`,
                data: { view: 'warehouse', tab: 'withdrawals', requestId },
                notice: { category: 'about_me', source: 'warehouse', sourceId: String(requestId), link: 'warehouse' },
            }, organizationId).catch((err) => log.warn('withdrawal fulfil push failed', { err }));
        }
        return { movementId };
    },

    // --- OVERVIEW ---
    'warehouse:get_overview': async ({ organizationId }: OrgScopedPayload) =>
        db.getWarehouseOverview(organizationId),

    // --- What a withdrawal takes to move and what the org could fly (lib/db/warehouseHaul.ts) ---
    'warehouse:get_haul': async ({ organizationId, user, requestIds }: GetHaulPayload) =>
        readWithdrawalHaul(organizationId, user, requestIds),

    // --- Members' supply, commodity side (lib/db/logisticsSupply.ts: the owed row and every path that resolves it) ---
    ...supplyActions('commodity'),

    // --- A commodity line's level (null clears it); the line and its place asserted in-org and live.
    'warehouse:set_level': async ({ organizationId, userId, stockId, minLevel }: SetStockLevelPayload) =>
        setStockLevel(organizationId, userId, { stockId, minLevel }),

    // A stock line's note, written over; blank clears it.
    'warehouse:set_note': async ({ organizationId, stockId, notes }: SetStockNotePayload) => {
        await db.setWarehouseStockNote(organizationId, stockId, notes);
        return { applied: true };
    },

    // Reading 12: a line's price per unit (null = not priced). Manual only.
    'warehouse:set_price': async ({ organizationId, catalogId, price }: SetPricePayload) => {
        await db.setWarehousePrice(organizationId, catalogId, price);
        return { applied: true };
    },

    // Pin a line to the game catalogue's commodity (null unpins). Manual only.
    'warehouse:link_commodity': async ({ organizationId, catalogId, platformCommodityId }: LinkCommodityPayload) => {
        await db.linkWarehouseCommodity(organizationId, catalogId, platformCommodityId);
        return { applied: true };
    },
};
