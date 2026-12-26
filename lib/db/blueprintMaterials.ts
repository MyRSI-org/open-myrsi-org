// A blueprint's bill of materials, the server half. The rule is lib/blueprintMaterials.ts (pure): a line is one
// catalogue row, the org's own or the platform's, or one platform commodity, never free text; at most 30. Whether
// a craft is Blocked is DERIVED from the shelves at every read and never stored: no column holds it, nothing here
// writes it, so it can never go stale.
//
// The stores: a commodity line is read against the org's warehouse (on hand less reserved, 036's view), an item line
// against the org's armoury (on hand less held, 036's view, less the craft's own kit requests not yet handed over: a kit
// request moves no stock until it is issued, so without that it would count as asked AND as free). A store switched off,
// or one whose read failed, gives no figure, so its lines are unknown, never enough and never short.
//
// Imported directly, never through the lib/db.ts barrel.
import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { log as baseLog } from '../log.js';
import {
    BILL_LINES_MAX, BILL_RACE_WORDS, BILL_WORDS, normaliseBill, materialKey, craftReadiness,
    type MaterialLine, type MaterialLineInput, type ShelfFigure, type StoreRead,
    type BillLineView, type CraftMaterials, type CraftMaterialLine, CLAIM_SOURCE, craftMaterialsOldSourceId, craftMaterialsSourceId,
} from '../blueprintMaterials.js';
import { financesSwitchOn } from './ledgerSpine.js';

const log = baseLog.child({ module: 'db.blueprintMaterials' });

const BILL_COLS = 'id, qm_catalog_id, platform_commodity_id, quantity, sort_order';
/** One page of a store read (PostgREST's own ceiling); a store read is paged, never raised past it. */
const PAGE = 1000;
/** A store read that needs more pages than this is unavailable, never a figure cut short. */
const MAX_PAGES = 10;
/** Ids per `.in()` filter. */
const IN_CHUNK = 100;

/** A bill line as stored. */
export interface BillLine { id: number; qmCatalogId: number | null; platformCommodityId: number | null; quantity: number; sortOrder: number }
/** One stock row (warehouse) or armoury line, keyed by the material it holds, with what is free on it. */
export interface ShelfRow { id: number; key: string; free: number }

type DbError = { code?: string; message?: string; details?: string; hint?: string } | null;
type Page<T> = PromiseLike<{ data: T[] | null; error: DbError }>;

const idOf = (raw: unknown): number | null =>
    typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null;

function chunks<T>(values: readonly T[]): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < values.length; i += IN_CHUNK) out.push(values.slice(i, i + IN_CHUNK));
    return out;
}

/** Every row of a keyset-free read, a page at a time; more than MAX_PAGES pages throws (the store is unavailable). */
async function pagedRead<T>(page: (from: number, to: number) => Page<T>, message: string): Promise<T[]> {
    const out: T[] = [];
    for (let n = 0; n < MAX_PAGES; n++) {
        const { data, error } = await page(n * PAGE, n * PAGE + PAGE - 1);
        handleSupabaseError({ error, message });
        const rows = data ?? [];
        out.push(...rows);
        if (rows.length < PAGE) return out;
    }
    throw new Error(`${message}: more rows than one read takes`);
}

/** A refusal in words (lib/errors.ts RenderableDenial), one audit line. */
export function materialsRefusal(
    organizationId: string, clientCode: string, words: string, httpStatus: number, fields: Record<string, number | string | null> = {},
): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'blueprint.materials.refused', outcome: 'refused', clientCode, httpStatus, fields: { organizationId, ...fields },
    });
}

// ── The records a caller names ───────────────────────────────────────────────────────────────────────────────────────

/** The blueprint, in THIS org; another org's or a missing one is a cross-org SecurityDenial. */
async function loadBlueprintInOrg(organizationId: string, blueprintId: unknown, fn: string): Promise<{ id: number; owner_id: number }> {
    const id = idOf(blueprintId);
    if (!id) throw new SecurityDenial('Blueprint not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, fn } });
    const { data, error } = await supabase.from('blueprints')
        .select('id, owner_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the blueprint' });
    if (!data) throw new SecurityDenial('Blueprint not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, blueprintId: id, fn } });
    return data as { id: number; owner_id: number };
}

export interface CraftRow { id: number; crafter_id: number | null; status: string; blueprint_id: number | null; quantity: number; marketplace_contract_id?: string | null }

/** A craft request, in THIS org; another org's or a missing one is a cross-org SecurityDenial. */
export async function loadCraftInOrg(organizationId: string, requestId: unknown, fn: string): Promise<CraftRow> {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    const id = idOf(requestId);
    if (!id) throw new SecurityDenial('Crafting request not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, fn } });
    const { data, error } = await supabase.from('blueprint_requests')
        .select('id, crafter_id, status, blueprint_id, quantity, marketplace_contract_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the crafting request' });
    if (!data) throw new SecurityDenial('Crafting request not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, requestId: id, fn } });
    return data as CraftRow;
}

/** Each line names a catalogue row of this org or the platform's, or a platform commodity; any miss is a SecurityDenial. */
async function assertCatalogueLines(organizationId: string, lines: readonly MaterialLine[]): Promise<void> {
    const itemIds = lines.flatMap((l) => (l.qmCatalogId != null ? [l.qmCatalogId] : []));
    const commodityIds = lines.flatMap((l) => (l.platformCommodityId != null ? [l.platformCommodityId] : []));
    if (itemIds.length > 0) {
        // By id (a bill holds at most 30 lines): one row per id at most, so the limit is exact.
        const { data, error } = await supabase.from('quartermaster_catalog').select('id, organization_id').in('id', itemIds)
            .order('id', { ascending: true }).limit(itemIds.length);
        handleSupabaseError({ error, message: 'Failed to check the catalogue' });
        const usable = new Set(((data ?? []) as { id: number; organization_id: string | null }[])
            .filter((r) => r.organization_id == null || r.organization_id === organizationId).map((r) => Number(r.id)));
        const miss = itemIds.find((id) => !usable.has(id));
        if (miss != null) {
            throw new SecurityDenial('That catalogue item is not available to this organization.', {
                auditEvent: 'authz.cross_org.denied', fields: { organizationId, qmCatalogId: miss },
            });
        }
    }
    if (commodityIds.length > 0) {
        const { data, error } = await supabase.from('warehouse_platform_commodities').select('id').in('id', commodityIds)
            .order('id', { ascending: true }).limit(commodityIds.length);
        handleSupabaseError({ error, message: 'Failed to check the commodities' });
        const known = new Set(((data ?? []) as { id: number }[]).map((r) => Number(r.id)));
        const miss = commodityIds.find((id) => !known.has(id));
        if (miss != null) {
            throw new SecurityDenial('That commodity is not in the catalogue.', {
                auditEvent: 'authz.cross_org.denied', fields: { organizationId, platformCommodityId: miss },
            });
        }
    }
}

// ── The bill ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The bill as stored, in its order. A strict read: a failure throws, never an empty bill. */
export async function readBillRows(organizationId: string, blueprintId: number): Promise<BillLine[]> {
    if (!organizationId) throw new Error('readBillRows: organizationId is required');
    const { data, error } = await supabase.from('blueprint_materials')
        .select(BILL_COLS)
        .eq('organization_id', organizationId)
        .eq('blueprint_id', blueprintId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(PAGE);
    handleSupabaseError({ error, message: 'Failed to load the bill of materials' });
    return ((data ?? []) as { id: number; qm_catalog_id: number | null; platform_commodity_id: number | null; quantity: number; sort_order: number }[])
        .map((r) => ({ id: r.id, qmCatalogId: r.qm_catalog_id, platformCommodityId: r.platform_commodity_id, quantity: r.quantity, sortOrder: r.sort_order }));
}

/** Each material's name and unit (SCU for a commodity). An item row of another org is never named. */
export async function readMaterialNames(organizationId: string, lines: readonly Pick<BillLine, 'qmCatalogId' | 'platformCommodityId'>[]): Promise<Map<string, { name: string; unit: 'SCU' | null }>> {
    const out = new Map<string, { name: string; unit: 'SCU' | null }>();
    const itemIds = [...new Set(lines.flatMap((l) => (l.qmCatalogId != null ? [l.qmCatalogId] : [])))];
    const commodityIds = [...new Set(lines.flatMap((l) => (l.platformCommodityId != null ? [l.platformCommodityId] : [])))];
    for (const ids of chunks(itemIds)) {
        // By id, a chunk of at most IN_CHUNK: one row per id at most, so the limit is exact (and so below).
        const { data, error } = await supabase.from('quartermaster_catalog').select('id, organization_id, name').in('id', ids)
            .order('id', { ascending: true }).limit(ids.length);
        handleSupabaseError({ error, message: 'Failed to load the materials\' names' });
        for (const r of (data ?? []) as { id: number; organization_id: string | null; name: string }[]) {
            if (r.organization_id == null || r.organization_id === organizationId) out.set(materialKey({ qmCatalogId: Number(r.id) }), { name: r.name, unit: null });
        }
    }
    for (const ids of chunks(commodityIds)) {
        const { data, error } = await supabase.from('warehouse_platform_commodities').select('id, name').in('id', ids)
            .order('id', { ascending: true }).limit(ids.length);
        handleSupabaseError({ error, message: 'Failed to load the materials\' names' });
        for (const r of (data ?? []) as { id: number; name: string }[]) out.set(materialKey({ platformCommodityId: Number(r.id) }), { name: r.name, unit: 'SCU' });
    }
    return out;
}

function viewOf(line: BillLine, names: ReadonlyMap<string, { name: string; unit: 'SCU' | null }>): BillLineView {
    const named = names.get(materialKey(line));
    return {
        lineId: line.id, qmCatalogId: line.qmCatalogId, platformCommodityId: line.platformCommodityId,
        name: named?.name ?? 'A material', unit: named?.unit ?? (line.platformCommodityId != null ? 'SCU' : null),
        quantity: line.quantity, sortOrder: line.sortOrder,
    };
}

async function readBillView(organizationId: string, blueprintId: number): Promise<BillLineView[]> {
    const lines = await readBillRows(organizationId, blueprintId);
    const names = await readMaterialNames(organizationId, lines);
    return lines.map((l) => viewOf(l, names));
}

/** blueprint:get_materials: a blueprint's bill, for its editor. The blueprint in this org. */
export async function getBlueprintBill(organizationId: string, blueprintId: unknown): Promise<{ blueprintId: number; lines: BillLineView[] }> {
    if (!organizationId) throw new Error('getBlueprintBill: organizationId is required');
    const blueprint = await loadBlueprintInOrg(organizationId, blueprintId, 'getBlueprintBill');
    return { blueprintId: blueprint.id, lines: await readBillView(organizationId, blueprint.id) };
}

/** One payload line, from its three fields only (never a spread); a value that is not a number fails the rule. */
function pickLine(raw: unknown): MaterialLineInput {
    const r = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const num = (v: unknown): number | null => (v == null ? null : typeof v === 'number' ? v : Number.NaN);
    return { qmCatalogId: num(r.qmCatalogId), platformCommodityId: num(r.platformCommodityId), quantity: typeof r.quantity === 'number' ? r.quantity : Number.NaN };
}

/** The bill's refusals in words: 045's blueprint_set_materials and 036's catalogue trigger, each raised P0001. */
function billSaveRefusal(organizationId: string, blueprintId: number, error: DbError): Error | null {
    const word = error?.code === 'P0001' ? error.message : null;
    if (word === 'BILL_FROZEN') return materialsRefusal(organizationId, 'BILL_FROZEN', BILL_RACE_WORDS.FROZEN, 409, { blueprintId });
    if (word === 'BILL_TOO_LONG') return materialsRefusal(organizationId, 'BILL_REFUSED', BILL_WORDS.TOO_MANY, 400, { blueprintId });
    if (word === 'BILL_REFUSED') return materialsRefusal(organizationId, 'BILL_REFUSED', BILL_WORDS.ONE_MATERIAL, 400, { blueprintId });
    if (word === 'BLUEPRINT_NOT_FOUND') {
        return new SecurityDenial('Blueprint not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, blueprintId } });
    }
    if (word === 'CROSS_TENANT_CATALOG') {
        return new SecurityDenial('That catalogue item is not available to this organization.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId, blueprintId },
        });
    }
    return null;
}

/**
 * blueprint:set_materials: the blueprint's owner, or a blueprint:manage holder, replaces its bill. Checked before
 * anything is written: the blueprint in this org, the lines by the rule (at most 30, each one material, 1 to
 * 1,000,000, each once), every catalogue row the org's or the platform's and every commodity the platform's. The save
 * itself is one transaction, 045's blueprint_set_materials: the blueprint's row locked first, refused while a craft of it
 * has anything asked for (BILL_FROZEN, decision 6b), diffed by material so a kept line keeps its id.
 */
export async function setBlueprintMaterials(
    organizationId: string, actor: { userId: number; canManage: boolean }, blueprintId: unknown, rawLines: unknown,
): Promise<{ blueprintId: number; lines: BillLineView[] }> {
    if (!organizationId) throw new Error('setBlueprintMaterials: organizationId is required');
    const blueprint = await loadBlueprintInOrg(organizationId, blueprintId, 'setBlueprintMaterials');
    if (blueprint.owner_id !== actor.userId && !actor.canManage) {
        throw new SecurityDenial('You can only set the materials of a blueprint you registered.', {
            auditEvent: 'authz.ownership.denied', fields: { organizationId, blueprintId: blueprint.id, userId: actor.userId },
        });
    }
    if (!Array.isArray(rawLines)) throw materialsRefusal(organizationId, 'BILL_REFUSED', BILL_WORDS.ONE_MATERIAL, 400, { blueprintId: blueprint.id });
    if (rawLines.length > BILL_LINES_MAX) throw materialsRefusal(organizationId, 'BILL_REFUSED', BILL_WORDS.TOO_MANY, 400, { blueprintId: blueprint.id });
    const bill = normaliseBill(rawLines.map(pickLine));
    if (!bill.ok) throw materialsRefusal(organizationId, 'BILL_REFUSED', bill.words, 400, { blueprintId: blueprint.id });
    await assertCatalogueLines(organizationId, bill.lines);

    const { error } = await supabase.rpc('blueprint_set_materials', {
        p_org: organizationId,
        p_blueprint: blueprint.id,
        // Each line from its checked fields, the array's order its sort order.
        p_lines: bill.lines.map((l) => (l.qmCatalogId != null
            ? { qm_catalog_id: l.qmCatalogId, quantity: l.quantity }
            : { platform_commodity_id: l.platformCommodityId, quantity: l.quantity })),
    });
    if (error) {
        const refusal = billSaveRefusal(organizationId, blueprint.id, error);
        if (refusal) throw refusal;
        handleSupabaseError({ error, message: 'Failed to save the bill of materials' });
    }
    void broadcastToOrg(organizationId, 'blueprint_update', { blueprintId: blueprint.id }).catch(() => undefined);
    return { blueprintId: blueprint.id, lines: await readBillView(organizationId, blueprint.id) };
}

// ── The shelves ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The org's warehouse stock of these platform commodities: each stock row's on hand less reserved (036's view). */
export async function readWarehouseShelf(organizationId: string, commodityIds: readonly number[]): Promise<ShelfRow[]> {
    if (!organizationId) throw new Error('readWarehouseShelf: organizationId is required');
    const commodityOf = new Map<number, number>();
    for (const ids of chunks([...new Set(commodityIds)])) {
        const rows = await pagedRead<{ id: number; platform_commodity_id: number | null }>((from, to) => supabase.from('warehouse_catalog')
            .select('id, platform_commodity_id')
            .eq('organization_id', organizationId)
            .in('platform_commodity_id', ids)
            .is('archived_at', null)
            .order('id', { ascending: true })
            .range(from, to) as unknown as Page<{ id: number; platform_commodity_id: number | null }>, 'Failed to read the warehouse catalogue');
        for (const r of rows) if (r.platform_commodity_id != null) commodityOf.set(Number(r.id), Number(r.platform_commodity_id));
    }
    const out: ShelfRow[] = [];
    for (const ids of chunks([...commodityOf.keys()])) {
        type Row = { id: number | null; catalog_id: number | null; quantity_on_hand: number | null; quantity_reserved: number | null };
        const rows = await pagedRead<Row>((from, to) => supabase.from('v_warehouse_stock_with_qty')
            .select('id, catalog_id, quantity_on_hand, quantity_reserved')
            .eq('organization_id', organizationId)
            .in('catalog_id', ids)
            .order('id', { ascending: true })
            .range(from, to) as unknown as Page<Row>, 'Failed to read the warehouse stock');
        for (const r of rows) {
            const commodity = r.catalog_id != null ? commodityOf.get(Number(r.catalog_id)) : undefined;
            if (r.id == null || commodity == null) continue;
            out.push({ id: Number(r.id), key: materialKey({ platformCommodityId: commodity }), free: Math.max(0, Number(r.quantity_on_hand ?? 0) - Number(r.quantity_reserved ?? 0)) });
        }
    }
    return out;
}

/** The org's armoury lines of these catalogue items, archived lines out: each line's on hand less held (036's view). */
export async function readArmouryShelf(organizationId: string, itemIds: readonly number[]): Promise<ShelfRow[]> {
    if (!organizationId) throw new Error('readArmouryShelf: organizationId is required');
    const out: ShelfRow[] = [];
    for (const ids of chunks([...new Set(itemIds)])) {
        type Row = { id: number | null; catalog_id: number | null; quantity_on_hand: number | null; quantity_held: number | null };
        const rows = await pagedRead<Row>((from, to) => supabase.from('v_qm_inventory_with_qty')
            .select('id, catalog_id, quantity_on_hand, quantity_held')
            .eq('organization_id', organizationId)
            .in('catalog_id', ids)
            .eq('is_archived', false)
            .order('id', { ascending: true })
            .range(from, to) as unknown as Page<Row>, 'Failed to read the armoury');
        for (const r of rows) {
            if (r.id == null || r.catalog_id == null) continue;
            out.push({ id: Number(r.id), key: materialKey({ qmCatalogId: Number(r.catalog_id) }), free: Math.max(0, Number(r.quantity_on_hand ?? 0) - Number(r.quantity_held ?? 0)) });
        }
    }
    return out;
}

/** What a craft has asked the stores for: by material, and its kit requests not yet handed over by armoury line. */
export interface CraftAsks { byMaterial: Map<string, number>; kitRequested: Map<number, number> }

/**
 * What a craft has asked the stores for. `byMaterial`: by material, the asks they still hold or have handed over.
 * `kitRequested`: by armoury line, the kit requests not yet handed over. A requested issuance moves no stock (only
 * fulfilment writes the movement) and 036's `quantity_held` counts Marketplace holds only, so this is taken off that
 * line's free figure (readBillShelves). A pending withdrawal needs no such step: the warehouse view reserves it.
 */
export async function readCraftAsks(organizationId: string, craftId: number): Promise<CraftAsks> {
    if (!organizationId) throw new Error('readCraftAsks: organizationId is required');
    const asked = new Map<string, number>();
    const kitRequested = new Map<number, number>();
    const add = (key: string, n: number) => asked.set(key, (asked.get(key) ?? 0) + Math.max(0, n));

    type WhAsk = { id: string; stock_id: number; requested_quantity: number; approved_quantity: number | null };
    const withdrawals = await pagedRead<WhAsk>((from, to) => supabase.from('warehouse_requests')
        .select('id, stock_id, requested_quantity, approved_quantity')
        .eq('organization_id', organizationId)
        .eq('blueprint_request_id', craftId)
        .in('status', ['pending', 'approved', 'fulfilled'])
        .order('id', { ascending: true })
        .range(from, to) as unknown as Page<WhAsk>, 'Failed to read the craft\'s withdrawals');
    if (withdrawals.length > 0) {
        const catalogueOf = new Map<number, number>();
        for (const ids of chunks([...new Set(withdrawals.map((w) => Number(w.stock_id)))])) {
            const { data, error } = await supabase.from('warehouse_stock').select('id, catalog_id').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).limit(ids.length);
            handleSupabaseError({ error, message: 'Failed to read the craft\'s withdrawals' });
            for (const r of (data ?? []) as { id: number; catalog_id: number }[]) catalogueOf.set(Number(r.id), Number(r.catalog_id));
        }
        const commodityOf = new Map<number, number>();
        for (const ids of chunks([...new Set(catalogueOf.values())])) {
            const { data, error } = await supabase.from('warehouse_catalog').select('id, platform_commodity_id').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).limit(ids.length);
            handleSupabaseError({ error, message: 'Failed to read the craft\'s withdrawals' });
            for (const r of (data ?? []) as { id: number; platform_commodity_id: number | null }[]) {
                if (r.platform_commodity_id != null) commodityOf.set(Number(r.id), Number(r.platform_commodity_id));
            }
        }
        for (const w of withdrawals) {
            const catalogue = catalogueOf.get(Number(w.stock_id));
            const commodity = catalogue != null ? commodityOf.get(catalogue) : undefined;
            if (commodity != null) add(materialKey({ platformCommodityId: commodity }), Number(w.approved_quantity ?? w.requested_quantity));
        }
    }

    type KitAsk = { id: number; inventory_id: number; quantity: number; status: string };
    const issues = await pagedRead<KitAsk>((from, to) => supabase.from('quartermaster_issuances')
        .select('id, inventory_id, quantity, status')
        .eq('organization_id', organizationId)
        .eq('blueprint_request_id', craftId)
        .in('status', ['requested', 'active', 'written_off'])
        .order('id', { ascending: true })
        .range(from, to) as unknown as Page<KitAsk>, 'Failed to read the craft\'s kit requests');
    if (issues.length > 0) {
        const itemOf = new Map<number, number>();
        for (const ids of chunks([...new Set(issues.map((i) => Number(i.inventory_id)))])) {
            const { data, error } = await supabase.from('quartermaster_inventory').select('id, catalog_id').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).limit(ids.length);
            handleSupabaseError({ error, message: 'Failed to read the craft\'s kit requests' });
            for (const r of (data ?? []) as { id: number; catalog_id: number | null }[]) if (r.catalog_id != null) itemOf.set(Number(r.id), Number(r.catalog_id));
        }
        for (const i of issues) {
            const item = itemOf.get(Number(i.inventory_id));
            if (item == null) continue;
            add(materialKey({ qmCatalogId: item }), Number(i.quantity));
            if (i.status === 'requested') kitRequested.set(Number(i.inventory_id), (kitRequested.get(Number(i.inventory_id)) ?? 0) + Math.max(0, Number(i.quantity)));
        }
    }
    return { byMaterial: asked, kitRequested };
}

/** A craft's asks not yet handed over: its withdrawals the warehouse holds, its kit requests the armoury has not issued. */
export interface CraftOpenAsks { withdrawals: { id: string; requestedBy: number }[]; kitRequests: number[] }

/** What a released craft still has open at the stores. A failed read throws. */
export async function readCraftOpenAsks(organizationId: string, craftId: number): Promise<CraftOpenAsks> {
    if (!organizationId) throw new Error('readCraftOpenAsks: organizationId is required');
    type Wh = { id: string; requested_by_user_id: number | null };
    const withdrawals = await pagedRead<Wh>((from, to) => supabase.from('warehouse_requests')
        .select('id, requested_by_user_id')
        .eq('organization_id', organizationId)
        .eq('blueprint_request_id', craftId)
        .in('status', ['pending', 'approved'])
        .order('id', { ascending: true })
        .range(from, to) as unknown as Page<Wh>, 'Failed to read the craft\'s withdrawals');
    type Kit = { id: number };
    const kit = await pagedRead<Kit>((from, to) => supabase.from('quartermaster_issuances')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('blueprint_request_id', craftId)
        .eq('status', 'requested')
        .order('id', { ascending: true })
        .range(from, to) as unknown as Page<Kit>, 'Failed to read the craft\'s kit requests');
    return {
        // A craft's ask always names its crafter (only an allied org's ask has no member, and it carries no craft).
        withdrawals: withdrawals.flatMap((w) => (w.requested_by_user_id != null ? [{ id: w.id, requestedBy: Number(w.requested_by_user_id) }] : [])),
        kitRequests: kit.map((k) => Number(k.id)),
    };
}

export interface BillShelves {
    shelves: Map<string, ShelfFigure>;
    rows: { warehouse: ShelfRow[]; armoury: ShelfRow[] };
    stores: { warehouse: StoreRead; armoury: StoreRead };
}

/**
 * The shelves behind a bill, read now: each store only when a line needs it and its module is on; a read that fails
 * leaves that store's lines without a figure and says so in `stores`. `kitRequested` (readCraftAsks) is taken off each
 * armoury line's free figure: kit the craft has requested is its own already, never free again.
 */
export async function readBillShelves(
    organizationId: string, lines: readonly BillLine[], names: ReadonlyMap<string, { name: string; unit: 'SCU' | null }>,
    kitRequested: ReadonlyMap<number, number>,
): Promise<BillShelves> {
    const commodityIds = lines.flatMap((l) => (l.platformCommodityId != null ? [l.platformCommodityId] : []));
    const itemIds = lines.flatMap((l) => (l.qmCatalogId != null ? [l.qmCatalogId] : []));
    const one = async (ids: number[], module: 'warehouse' | 'quartermaster', read: (o: string, ids: number[]) => Promise<ShelfRow[]>): Promise<{ state: StoreRead; rows: ShelfRow[] }> => {
        if (ids.length === 0) return { state: 'unused', rows: [] };
        if (!(await isModuleOn(organizationId, module))) return { state: 'off', rows: [] };
        try {
            return { state: 'read', rows: await read(organizationId, ids) };
        } catch (err) {
            log.warn('a store behind a bill could not be read', { organizationId, module, err });
            return { state: 'unavailable', rows: [] };
        }
    };
    const [warehouse, armouryRead] = await Promise.all([
        one(commodityIds, 'warehouse', readWarehouseShelf),
        one(itemIds, 'quartermaster', readArmouryShelf),
    ]);
    const armoury = { ...armouryRead, rows: armouryRead.rows.map((r) => ({ ...r, free: Math.max(0, r.free - (kitRequested.get(r.id) ?? 0)) })) };
    const shelves = new Map<string, ShelfFigure>();
    for (const l of lines) {
        const key = materialKey(l);
        const store = l.platformCommodityId != null ? warehouse : armoury;
        const free = store.state === 'read' ? store.rows.filter((r) => r.key === key).reduce((n, r) => n + r.free, 0) : null;
        const named = names.get(key);
        shelves.set(key, { name: named?.name ?? 'a material', unit: named?.unit ?? (l.platformCommodityId != null ? 'SCU' : null), free });
    }
    return { shelves, rows: { warehouse: warehouse.rows, armoury: armoury.rows }, stores: { warehouse: warehouse.state, armoury: armoury.state } };
}

// ── The crafter's materials claim: the checks the claim (lib/db/blueprints.ts claimCraftMaterials) and the card share ──

/** A craft's materials are claimed for once it has a crafter, until it is cancelled. */
export const MATERIALS_CLAIMABLE_STATUSES: ReadonlySet<string> = new Set(['claimed', 'ready', 'delivered', 'completed']);

/**
 * Whether this crafter's materials claim on the craft is on the ledger. A line under that old pair naming another crafter
 * is theirs and stays on the desk; it never stops this one claiming.
 */
export async function craftMaterialsClaimed(organizationId: string, craftId: number, crafterId: number): Promise<boolean> {
    if (!organizationId) throw new Error('craftMaterialsClaimed: organizationId is required');
    // Each read on its own: a pair can hold more than one line (a payout and its reversal's adjustment carry the same source),
    // so one capped read over both pairs could fill with the old pair's lines and miss this crafter's own.
    const pairOf = (sourceId: string, namesCrafter: boolean) => {
        const q = supabase.from('treasury_ledger_entries').select('id')
            .eq('organization_id', organizationId).eq('source', CLAIM_SOURCE).eq('source_id', sourceId);
        return (namesCrafter ? q.eq('counterparty_user_id', crafterId) : q).limit(1);
    };
    const [own, old] = await Promise.all([pairOf(craftMaterialsSourceId(craftId, crafterId), false), pairOf(craftMaterialsOldSourceId(craftId), true)]);
    handleSupabaseError({ error: own.error ?? old.error, message: 'Failed to read the materials claim' });
    return (own.data ?? []).length > 0 || (old.data ?? []).length > 0;
}

/** The contract that raised a build, as the claim reads it: this org the seller. A failed read throws. */
export interface ClaimContract { id: string; seller_is_org: boolean | null; seller_account_id: number | null; status: string }
export async function readClaimContract(organizationId: string, contractId: string): Promise<ClaimContract | null> {
    if (!organizationId) throw new Error('readClaimContract: organizationId is required');
    const { data, error } = await supabase.from('marketplace_contracts')
        .select('id, seller_is_org, seller_account_id, status')
        .eq('id', contractId)
        .eq('seller_org_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the build\'s contract' });
    return data as ClaimContract | null;
}

/**
 * The card's answer to "would the claim be taken now": the claim's own checks that need no amount, in its order. Only
 * the claiming crafter on an org build in a claimable status reads the contract, the ledger and the switch; a read that
 * fails throws, so the card says Unavailable rather than offer a claim nobody checked.
 */
async function craftClaimable(organizationId: string, craft: CraftRow, viewerId: number): Promise<boolean> {
    if (craft.marketplace_contract_id == null || craft.crafter_id == null || craft.crafter_id !== viewerId || !MATERIALS_CLAIMABLE_STATUSES.has(craft.status)) return false;
    const contract = await readClaimContract(organizationId, craft.marketplace_contract_id);
    if (!contract || contract.seller_is_org !== true || contract.status === 'cancelled') return false;
    if (await craftMaterialsClaimed(organizationId, craft.id, craft.crafter_id)) return false;
    return financesSwitchOn(organizationId);
}

// ── The craft card ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * blueprint:craft_materials: the craft's bill (its blueprint's, times the craft's quantity) against both stores now,
 * net of what the craft has already asked for; Blocked names what is short. The claiming crafter, or a
 * blueprint:manage holder. Nothing is written.
 */
export async function getCraftMaterials(
    organizationId: string, viewer: { userId: number; canManage: boolean; permissions: readonly string[] }, requestId: unknown,
): Promise<CraftMaterials> {
    const craft = await loadCraftInOrg(organizationId, requestId, 'getCraftMaterials');
    if (craft.crafter_id !== viewer.userId && !viewer.canManage) {
        throw new SecurityDenial('Only the crafter who claimed this request can see its materials.', {
            auditEvent: 'authz.ownership.denied', fields: { organizationId, requestId: craft.id, userId: viewer.userId },
        });
    }
    const builds = Math.max(1, Number(craft.quantity) || 1);
    // A build the org sells through the Marketplace (the craft carries the contract that raised it; only an org listing links
    // a blueprint), the one craft whose materials the org pays back. The claim checks it again.
    const orgBuild = craft.marketplace_contract_id != null;
    const claimable = await craftClaimable(organizationId, craft, viewer.userId);
    const bill = craft.blueprint_id != null ? await readBillRows(organizationId, craft.blueprint_id) : [];
    if (bill.length === 0) {
        return { requestId: craft.id, blueprintId: craft.blueprint_id, builds, state: 'no_bill', blockedLine: null, lines: [], stores: { warehouse: 'unused', armoury: 'unused' }, orgBuild, claimable };
    }
    const names = await readMaterialNames(organizationId, bill);
    const asked = await readCraftAsks(organizationId, craft.id);
    const shelf = await readBillShelves(organizationId, bill, names, asked.kitRequested);
    const readiness = craftReadiness(bill, shelf.shelves, builds, asked.byMaterial);
    const mayView = {
        warehouse: permissionSatisfied(viewer.permissions, 'warehouse:view'),
        armoury: permissionSatisfied(viewer.permissions, 'qm:view'),
    };
    const lines: CraftMaterialLine[] = bill.map((l, i) => {
        const r = readiness.lines[i];
        const shown = l.platformCommodityId != null ? mayView.warehouse : mayView.armoury;
        return { ...viewOf(l, names), need: r.need, asked: r.asked, free: shown ? r.free : null, short: r.short, state: r.state };
    });
    return { requestId: craft.id, blueprintId: craft.blueprint_id, builds, state: readiness.state, blockedLine: readiness.blockedLine, lines, stores: shelf.stores, orgBuild, claimable };
}
