//   - 036's marketplace_deliver_stage, marketplace_receive_stage and marketplace_reverse_stage (064: the actor a member who
//     has not left), guard for guard and branch for branch on the warehouse link and the armoury's sale and the workshop's
//     build (no movement; its build handed over first). A second delivery of one stage); here they stand in so the TypeScript
//     around them runs; which org it passes as p_org, and what it writes after.
//   - the ledger's 010 source indexes (uq_treasury_ledger_receivable_source, uq_treasury_ledger_posted_out): a second
//     LIVE line for one (org, source, source id) is refused 23505, so postLedgerEntry's `exists` path is the real one.
import type { MarketplaceFakeDb, Row } from './marketplaceFakeDb';

const refuse = (word: string) => ({ data: null, error: { code: 'P0001', message: word } });
const isStage = (m: Row) => m.quantity != null || m.amount_uec != null;
let moveSeq = 0;

function onHand(db: MarketplaceFakeDb, stockId: unknown): number {
    return (db.tables.warehouse_movements ?? []).filter((m) => m.stock_id === stockId).reduce((n, m) => n + Number(m.delta), 0);
}

function move(db: MarketplaceFakeDb, row: Row): string {
    const id = `move-${++moveSeq}`;
    (db.tables.warehouse_movements ||= []).push({ id, ...row });
    return id;
}

/** An armoury line's on hand (the sum of its movements, as v_qm_inventory_with_qty sums it). */
export function kitOnHand(db: MarketplaceFakeDb, inventoryId: unknown): number {
    return (db.tables.quartermaster_inventory_movements ?? []).filter((m) => m.inventory_id === inventoryId).reduce((n, m) => n + Number(m.delta), 0);
}

function kitMove(db: MarketplaceFakeDb, row: Row): string {
    const id = `kit-${++moveSeq}`;
    (db.tables.quartermaster_inventory_movements ||= []).push({ id, ...row });
    return id;
}

/**
 * 036's v_qm_inventory_with_qty (computed from the rows on every read, as the view is) and its three issue functions' hold: an issue that would take
 * on hand below what is held is refused, word for word. 076: and one past what is on hand, the line in details; a loss alike. Proved on PGlite by the
 * files' proofs; stood in here so the app's issue paths and the listing checks run against it.
 */
export function installArmoury(db: MarketplaceFakeDb): void {
    db.tables.quartermaster_inventory ||= [];
    db.tables.quartermaster_inventory_movements ||= [];
    db.tables.quartermaster_issuances ||= [];
    const isStageRow = (m: Row) => m.quantity != null || m.amount_uec != null;
    const held = (inventoryId: unknown): number => {
        let n = 0;
        for (const c of db.tables.marketplace_contracts ?? []) {
            if (c.qm_inventory_id !== inventoryId || !['accepted', 'in_progress'].includes(String(c.status)) || c.quantity == null) continue;
            if ((db.tables.marketplace_listings ?? []).find((l) => l.id === c.listing_id)?.listing_type !== 'sell') continue;
            const stages = (db.tables.marketplace_contract_milestones ?? []).filter((m) => m.contract_id === c.id && isStageRow(m));
            n += stages.length === 0 ? Number(c.quantity) : stages.filter((s) => s.quantity != null && !s.delivered_at).reduce((k, s) => k + Number(s.quantity), 0);
        }
        return n;
    };
    Object.defineProperty(db.tables, 'v_qm_inventory_with_qty', {
        configurable: true,
        enumerable: true,
        get: () => (db.tables.quartermaster_inventory ?? []).map((i) => ({
            id: i.id, organization_id: i.organization_id, catalog_id: i.catalog_id ?? null, custom_name: i.custom_name ?? null,
            location_id: i.location_id ?? null, condition: i.condition ?? 'pristine', is_archived: i.is_archived === true,
            quantity_on_hand: kitOnHand(db, i.id),
            quantity_on_issue: (db.tables.quartermaster_issuances ?? []).filter((x) => x.inventory_id === i.id && x.status === 'active').reduce((k, x) => k + Number(x.quantity), 0),
            last_counted_at: null,
            quantity_held: held(i.id),
        })),
        set: () => undefined,
    });
    const no = (message: string, inventoryId: unknown) => ({ data: null, error: { code: 'P0001', message, details: String(inventoryId) } });
    const over = (inventoryId: unknown, quantity: number) => {
        const have = kitOnHand(db, inventoryId);
        if (have < quantity) return no('There is not enough of this on hand.', inventoryId);
        return have - held(inventoryId) < quantity ? no('Some of this is sold and held for a buyer.', inventoryId) : null;
    };
    const issue = (inventoryId: unknown, to: unknown, quantity: number, actor: unknown): number => {
        const id = 7000 + (db.tables.quartermaster_issuances ?? []).length + 1;
        const org = (db.tables.quartermaster_inventory ?? []).find((i) => i.id === inventoryId)?.organization_id;
        db.tables.quartermaster_issuances.push({ id, organization_id: org, inventory_id: inventoryId, issued_to_user_id: to, quantity, status: 'active' });
        kitMove(db, { organization_id: org, inventory_id: inventoryId, delta: -quantity, reason: 'issue', actor_user_id: actor, related_issuance_id: id });
        return id;
    };
    db.rpcHandlers.qm_issue_direct = (a) => {
        const refused = over(a.p_inventory_id, Number(a.p_quantity));
        if (refused) return refused;
        return { data: issue(a.p_inventory_id, a.p_issued_to, Number(a.p_quantity), a.p_actor_id), error: null };
    };
    db.rpcHandlers.qm_issue_bulk = (a) => {
        // One transaction: every line is judged before any is written; one short, or taking held kit, rolls the lot back.
        const lines = (a.p_lines as Array<{ inventory_id: unknown; quantity: number }>);
        const taken = new Map<unknown, number>();
        for (const l of lines) {
            const so = (taken.get(l.inventory_id) ?? 0) + Number(l.quantity);
            const refused = over(l.inventory_id, so);
            if (refused) return refused;
            taken.set(l.inventory_id, so);
        }
        return { data: lines.map((l) => issue(l.inventory_id, a.p_issued_to, Number(l.quantity), a.p_actor_id)), error: null };
    };
    db.rpcHandlers.qm_fulfil_issuance = (a) => {
        const x = (db.tables.quartermaster_issuances ?? []).find((r) => r.id === a.p_issuance_id);
        if (!x || x.status !== 'requested') return { data: 0, error: null };
        const refused = over(x.inventory_id, Number(x.quantity));
        if (refused) return refused;
        x.status = 'active';
        kitMove(db, { organization_id: x.organization_id, inventory_id: x.inventory_id, delta: -Number(x.quantity), reason: 'issue', actor_user_id: a.p_actor_id, related_issuance_id: x.id });
        return { data: 1, error: null };
    };
    db.rpcHandlers.qm_adjust_inventory = (a) => {
        const org = (db.tables.quartermaster_inventory ?? []).find((i) => i.id === a.p_inventory_id)?.organization_id;
        if (Number(a.p_delta) < 0 && kitOnHand(db, a.p_inventory_id) + Number(a.p_delta) < 0) return no('There is not enough of this on hand.', a.p_inventory_id);
        return { data: kitMove(db, { organization_id: org, inventory_id: a.p_inventory_id, delta: Number(a.p_delta), reason: a.p_reason, actor_user_id: a.p_actor_id }), error: null };
    };
}

export function installStageFunctions(db: MarketplaceFakeDb): void {
    db.rpcHandlers.marketplace_deliver_stage = (a) => {
        const now = new Date().toISOString();
        if (!(db.tables.users ?? []).some((u) => u.id === a.p_actor && u.organization_id === a.p_org && u.deleted_at == null)) return refuse('ACTOR_NOT_IN_ORG');
        const c = (db.tables.marketplace_contracts ?? []).find((r) => r.id === a.p_contract);
        if (!c) return refuse('CONTRACT_NOT_FOUND');
        if (c.seller_org_id !== a.p_org || (c.seller_is_org !== true && c.seller_id !== a.p_actor)) return refuse('NOT_THE_SELLER');
        if (!['accepted', 'in_progress'].includes(String(c.status))) return refuse('CONTRACT_NOT_LIVE');
        const st = (db.tables.marketplace_contract_milestones ?? []).find((m) => m.id === a.p_stage && m.contract_id === a.p_contract);
        if (!st) return refuse('STAGE_NOT_FOUND');
        if (!isStage(st)) return refuse('NOT_A_STAGE');
        if (st.delivered_at) return refuse('STAGE_ALREADY_DELIVERED');
        const type = (db.tables.marketplace_listings ?? []).find((l) => l.id === c.listing_id)?.listing_type;
        let moved: string | null = null;
        if (c.blueprint_id != null) {
            // A workshop load moves no stock; it is delivered with its build (036's first branch).
            const handedOver = (db.tables.blueprint_requests ?? []).some((b) => b.marketplace_stage_id === st.id
                && b.organization_id === a.p_org && ['delivered', 'completed'].includes(String(b.status)));
            if (!handedOver) return refuse('BUILD_NOT_DELIVERED');
        } else if (c.warehouse_stock_id != null && st.quantity != null && (type === 'sell' || type === 'buy')) {
            const stockOrg = (db.tables.warehouse_stock ?? []).find((s) => s.id === c.warehouse_stock_id)?.organization_id;
            const base = { organization_id: a.p_org, stock_id: c.warehouse_stock_id, actor_user_id: a.p_actor, related_contract_id: c.id, related_stage_id: st.id };
            if (type === 'sell') {
                if (stockOrg !== a.p_org) return refuse('CROSS_TENANT_STOCK');
                if (onHand(db, c.warehouse_stock_id) < Number(st.quantity)) return refuse('WAREHOUSE_INSUFFICIENT_STOCK');
                moved = move(db, { ...base, delta: -Number(st.quantity), reason: 'withdraw_sale' });
            } else if (c.buyer_org_id === a.p_org) {
                if (stockOrg !== a.p_org) return refuse('CROSS_TENANT_STOCK');
                moved = move(db, { ...base, delta: Number(st.quantity), reason: 'restock' });
            }
        }
        let kitMoved: string | null = null;
        if (c.blueprint_id == null && c.warehouse_stock_id == null && c.qm_inventory_id != null && st.quantity != null && type === 'sell') {
            // Our armoury's line leaves as a sale.
            if (!(db.tables.quartermaster_inventory ?? []).some((i) => i.id === c.qm_inventory_id && i.organization_id === a.p_org)) return refuse('CROSS_TENANT_STOCK');
            if (kitOnHand(db, c.qm_inventory_id) < Number(st.quantity)) return refuse('ARMOURY_INSUFFICIENT_STOCK');
            kitMoved = kitMove(db, { organization_id: a.p_org, inventory_id: c.qm_inventory_id, delta: -Number(st.quantity), reason: 'sale', actor_user_id: a.p_actor, related_contract_id: c.id, related_stage_id: st.id, notes: '[marketplace] Stage delivered' });
        }
        st.delivered_at = now;
        (db.tables.marketplace_contract_acts ||= []).push({ contract_id: c.id, organization_id: a.p_org, actor_id: a.p_actor, side: 'seller', as_org: c.seller_is_org === true, act: 'stage_delivered', stage_id: st.id });
        const left = (db.tables.marketplace_contract_milestones ?? []).filter((m) => m.contract_id === c.id && isStage(m) && !m.delivered_at).length;
        c.status = left === 0 ? 'delivered' : 'in_progress';
        if (left === 0) c.delivered_at = now;
        return { data: { stage_id: st.id, status: c.status, warehouse_movement_id: moved, armoury_movement_id: kitMoved }, error: null };
    };

    db.rpcHandlers.marketplace_receive_stage = (a) => {
        const now = new Date().toISOString();
        if (!(db.tables.users ?? []).some((u) => u.id === a.p_actor && u.organization_id === a.p_org && u.deleted_at == null)) return refuse('ACTOR_NOT_IN_ORG');
        const c = (db.tables.marketplace_contracts ?? []).find((r) => r.id === a.p_contract);
        if (!c) return refuse('CONTRACT_NOT_FOUND');
        if (c.buyer_org_id !== a.p_org || (c.buyer_is_org !== true && c.buyer_id !== a.p_actor)) return refuse('NOT_THE_BUYER');
        const st = (db.tables.marketplace_contract_milestones ?? []).find((m) => m.id === a.p_stage && m.contract_id === a.p_contract);
        if (!st) return refuse('STAGE_NOT_FOUND');
        if (!st.delivered_at) return refuse('STAGE_NOT_DELIVERED');
        if (st.unwound_at) return refuse('STAGE_UNWOUND');
        if (st.received_at) return refuse('STAGE_ALREADY_RECEIVED');
        const type = (db.tables.marketplace_listings ?? []).find((l) => l.id === c.listing_id)?.listing_type;
        let moved: string | null = null;
        if (c.warehouse_stock_id != null && st.quantity != null && type === 'buy' && c.seller_org_id !== a.p_org) {
            const stockOrg = (db.tables.warehouse_stock ?? []).find((s) => s.id === c.warehouse_stock_id)?.organization_id;
            if (stockOrg !== a.p_org) return refuse('CROSS_TENANT_STOCK');
            moved = move(db, { organization_id: a.p_org, stock_id: c.warehouse_stock_id, actor_user_id: a.p_actor, related_contract_id: c.id, related_stage_id: st.id, delta: Number(st.quantity), reason: 'restock' });
        }
        st.received_at = now;
        (db.tables.marketplace_contract_acts ||= []).push({ contract_id: c.id, organization_id: a.p_org, actor_id: a.p_actor, side: 'buyer', as_org: c.buyer_is_org === true, act: 'stage_received', stage_id: st.id });
        return { data: { stage_id: st.id, warehouse_movement_id: moved }, error: null };
    };

    db.rpcHandlers.marketplace_reverse_stage = (a) => {
        const reason = typeof a.p_reason === 'string' ? a.p_reason.trim() : '';
        if (reason.length < 1 || reason.length > 200) return { data: null, error: { code: '22023', message: 'marketplace_reverse_stage: the reason is 1 to 200 characters' } };
        if (!(db.tables.users ?? []).some((u) => u.id === a.p_actor && u.organization_id === a.p_org && u.deleted_at == null)) return refuse('ACTOR_NOT_IN_ORG');
        const c = (db.tables.marketplace_contracts ?? []).find((r) => r.id === a.p_contract);
        if (!c) return refuse('CONTRACT_NOT_FOUND');
        if (a.p_org !== c.seller_org_id && a.p_org !== c.buyer_org_id) return refuse('NOT_A_PARTY');
        if (c.status !== 'cancelled') return refuse('CONTRACT_NOT_CANCELLED');
        const st = (db.tables.marketplace_contract_milestones ?? []).find((m) => m.id === a.p_stage && m.contract_id === a.p_contract);
        if (!st) return refuse('STAGE_NOT_FOUND');
        if (!st.delivered_at) return refuse('STAGE_NOT_DELIVERED');
        const all = db.tables.warehouse_movements ?? [];
        const originals = all.filter((w) => w.related_stage_id === st.id && w.organization_id === a.p_org
            && ['withdraw_sale', 'restock'].includes(String(w.reason)) && w.related_movement_id == null
            && !all.some((x) => x.related_movement_id === w.id));
        // A refusal part way writes nothing at all, so every guard runs before the first write.
        for (const m of originals) {
            if (!(db.tables.warehouse_stock ?? []).some((s) => s.id === m.stock_id && s.organization_id === a.p_org)) return refuse('CROSS_TENANT_STOCK');
            if (m.reason === 'restock' && onHand(db, m.stock_id) < Number(m.delta)) return refuse('WAREHOUSE_INSUFFICIENT_STOCK');
        }
        const ids: string[] = [];
        for (const m of originals) {
            ids.push(move(db, {
                organization_id: a.p_org, stock_id: m.stock_id, delta: -Number(m.delta), reason: m.reason === 'withdraw_sale' ? 'restock' : 'loss',
                actor_user_id: a.p_actor, related_contract_id: c.id, related_stage_id: st.id, related_movement_id: m.id,
                notes: `[marketplace] Reversal: ${reason}`,
            }));
        }
        // Our own armoury sale for the stage, answered once by its sale_reversal (chained by the stage and the line).
        const kit = db.tables.quartermaster_inventory_movements ?? [];
        const sales = kit.filter((q) => q.related_stage_id === st.id && q.organization_id === a.p_org && q.reason === 'sale'
            && !kit.some((x) => x.related_stage_id === st.id && x.organization_id === a.p_org && x.inventory_id === q.inventory_id && x.reason === 'sale_reversal'));
        for (const m of sales) {
            if (!(db.tables.quartermaster_inventory ?? []).some((i) => i.id === m.inventory_id && i.organization_id === a.p_org)) return refuse('CROSS_TENANT_STOCK');
        }
        for (const m of sales) {
            ids.push(kitMove(db, {
                organization_id: a.p_org, inventory_id: m.inventory_id, delta: -Number(m.delta), reason: 'sale_reversal', actor_user_id: a.p_actor,
                related_contract_id: c.id, related_stage_id: st.id, notes: `[marketplace] Reversal: ${reason}`,
            }));
        }
        return { data: { stage_id: st.id, reversed: ids.length, movement_ids: ids }, error: null };
    };
}

/** The ledger's partial unique indexes (010), as Postgres answers a second row inside one: 23505, nothing stored. A
 *  row is refused only when it falls inside an index's predicate itself (a pending payment claim on a receivable shares
 *  the receivable's source pair and is not inside uq_treasury_ledger_receivable_source). */
const inReceivableSource = (e: Row) => ['receivable', 'collected'].includes(String(e.status));
const inPostedOut = (e: Row) => e.transfer_group_id == null && ['withdrawal', 'payout'].includes(String(e.entry_type)) && ['pending', 'confirmed'].includes(String(e.status));
const inReceivableClaim = (e: Row) => e.entry_type === 'deposit' && e.related_entry_id != null && ['pending', 'confirmed'].includes(String(e.status));

export function installLedgerSourceIndexes(db: MarketplaceFakeDb): void {
    const taken = { code: '23505', message: 'duplicate key value violates unique constraint' };
    db.insertGuards.treasury_ledger_entries = (row, store) => {
        if (inReceivableClaim(row) && store.some((e) => inReceivableClaim(e) && e.related_entry_id === row.related_entry_id)) return taken;
        if (row.source == null || row.source_id == null) return null;
        const same = store.filter((e) => e.organization_id === row.organization_id && e.source === row.source && e.source_id === row.source_id);
        if (inReceivableSource(row) && same.some(inReceivableSource)) return taken;
        if (inPostedOut(row) && same.some(inPostedOut)) return taken;
        return null;
    };
}
