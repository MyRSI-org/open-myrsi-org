// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// Parts for a repair through Logistics' own withdrawal request
// =============================================================================
// The REAL lib/db/warehouse.ts createWithdrawalRequest (its member branch and its own in-org stock check) on the fleet fake
// with Warehouse's two tables, and the owed row through its one writer (warehouseOwed.oweWithdrawal, recorded here). The
// actor needs warehouse:request on top of fleet:'s gate; Warehouse off is refused ON THE SERVER (the dispatcher's feature
// gate is by namespace, and this is fleet:); another org's stock is refused by Logistics' own check; the request is linked
// to the repair in this org only; a second ask while the first is open is refused in words.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    owed: [] as Array<{ organizationId: string; requestId: string; requesterUserId: number | null }>,
    hangar: new Set<number>(),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb, fakeUuid } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({
        rpc: loanFnsFor(() => h.db),
        columns: {
            v_warehouse_stock_with_qty: ['id', 'organization_id', 'quantity_on_hand', 'quantity_reserved'],
            warehouse_requests: ['id', 'organization_id', 'stock_id', 'requested_by_user_id', 'requester_org_id', 'requester_label', 'alliance_term_id',
                'requested_quantity', 'reason_category', 'reason_notes', 'status', 'approved_by_user_id', 'approved_at', 'fulfilled_movement_id', 'fulfilled_at',
                'denial_reason', 'created_at', 'updated_at', 'blueprint_request_id'],
        },
        rels: { 'warehouse_requests.users!warehouse_requests_requested_by_user_id_fkey': 'requested_by_user_id' },
        uuidCols: ['warehouse_requests.id', 'fleet_repairs.parts_request_id'],
        defaults: { warehouse_requests: { status: 'pending' } },
        newId: (table) => (table === 'warehouse_requests' ? fakeUuid('c0de') : undefined),
    });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/db/warehouseOwed.js', () => ({
    oweWithdrawal: async (organizationId: string, requestId: string, requesterUserId: number | null) => { h.owed.push({ organizationId, requestId, requesterUserId }); },
    resolveWithdrawalOwed: async () => 0,
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => (permission === 'fleet:manage_own' || permission === 'fleet:view') && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, M, HULL, A, HANGAR, refusalOf } = W;
const { cache } = await import('../lib/cache');
const repairs = await import('../lib/db/fleetRepairs');
const { readHullRecord } = await import('../lib/db/fleetReads');

const STOCK = 301;
const THEIR_STOCK = 302;
const withRequest = (actor: typeof A.owner) => ({ ...actor, permissions: [...actor.permissions, 'warehouse:request'] });
const OWNER = withRequest(A.owner);
const repairRow = (id: string) => (h.db.tables.fleet_repairs as Row[]).find((r) => r.id === id) as Row;
const requests = () => (h.db.tables.warehouse_requests ?? []) as Row[];
const warehouseOn = (on: boolean) => {
    for (const o of h.db.tables.organizations) o.features = on ? { logistics: { enabled: true }, warehouse: { enabled: true } } : {};
    cache.clear();
};

/** ALBATROSS's repair, in the owner's hands (version 1). */
async function inHand(): Promise<string> {
    const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, report: 'Quantum drive dead.' });
    await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
    return repairId;
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    h.db.tables.v_warehouse_stock_with_qty = [STOCK, THEIR_STOCK].map((id) => ({ id, organization_id: id === STOCK ? ORG : OTHER, quantity_on_hand: 2_000_000, quantity_reserved: 0 }));
    h.db.tables.warehouse_requests = [];
    cache.clear();
    h.sent = [];
    h.owed = [];
    h.hangar = new Set(HANGAR);
    warehouseOn(true);
});

describe('the ask goes through Logistics’ own request', () => {
    it('a member withdrawal in this org, its owed row through the one writer, linked to the repair', async () => {
        const repairId = await inHand();
        const { requestId, linked } = await repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 4 });
        expect(linked).toBe(true);
        expect(requests()).toEqual([expect.objectContaining({
            id: requestId, organization_id: ORG, stock_id: STOCK, requested_by_user_id: M.owner, requested_quantity: 4, reason_category: 'other',
            reason_notes: 'Parts for a fleet repair.', status: 'pending', requester_org_id: null,
        })]);
        expect(h.owed).toEqual([{ organizationId: ORG, requestId, requesterUserId: M.owner }]);
        expect(repairRow(repairId)).toMatchObject({ parts_request_id: requestId, version: 2 });
        // Generic: the warehouse's queue never carries the hull's name or owner.
        expect(JSON.stringify(requests())).not.toMatch(/ALBATROSS|Mira/);
    });

    it('the member who holds the job asks, and the ship’s page tells them where the ask stands; unread, never “none”', async () => {
        const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, report: 'Quantum drive dead.' });
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer });
        const { requestId } = await repairs.askRepairParts({ organizationId: ORG, actor: withRequest(A.peer), repairId, stockId: STOCK, quantity: 1 });
        const parts = async () => (await readHullRecord(ORG, A.peer, HULL.albatross, null))?.repairJob?.row.parts;
        expect(await parts()).toEqual({ requestId, status: 'pending' });
        h.db.failNext.push({ table: 'warehouse_requests', verb: 'select' });
        expect(await parts()).toEqual({ requestId, status: null });
    });

    it('a second ask while the first is open is refused in words; once it is decided, another may be asked', async () => {
        const repairId = await inHand();
        await repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 1 });
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 1 }))).toMatchObject({ code: 'PARTS_ASKED', status: 409 });
        requests()[0].status = 'denied';
        await repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 2 });
        expect(requests()).toHaveLength(2);
    });
});

describe('refused, with nothing asked and nothing linked', () => {
    it('without warehouse:request (fleet:’s own gate is not the warehouse’s)', async () => {
        const repairId = await inHand();
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: A.owner, repairId, stockId: STOCK, quantity: 1 })))
            .toEqual({ kind: 'security', code: null, status: null, words: 'Your role cannot ask the warehouse for stock.' });
        expect(requests()).toEqual([]);
        expect(repairRow(repairId).parts_request_id).toBeNull();
    });

    it('Warehouse off: refused on the server, in words', async () => {
        const repairId = await inHand();
        warehouseOn(false);
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 1 })))
            .toMatchObject({ code: 'WAREHOUSE_OFF', words: 'Warehouse is switched off, so its stock cannot be asked for.' });
        expect(requests()).toEqual([]);
        expect(h.owed).toEqual([]);
    });

    it('another org’s stock, or a malformed id: Logistics’ own SecurityDenial', async () => {
        const repairId = await inHand();
        for (const stockId of [THEIR_STOCK, '301 OR 1=1']) {
            expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId, quantity: 1 })))
                .toEqual({ kind: 'security', code: null, status: null, words: 'Stock does not belong to this organization.' });
        }
        expect(requests()).toEqual([]);
        expect(repairRow(repairId).parts_request_id).toBeNull();
    });

    it('another org’s repair is the ONE 404, before any stock is read', async () => {
        const theirs = 'b00c0000-0000-4000-8000-0000000000f7';
        h.db.tables.fleet_repairs.push({ id: theirs, organization_id: OTHER, user_ship_id: HULL.foreign, loan_id: null, operation_id: null, raised_by: M.other, raised_at: new Date().toISOString(), report: 'theirs', names_user_id: null, state: 'in_hand', assignee_user_id: M.other, assigned_by: M.other, assigned_at: new Date().toISOString(), fault: null, estimate: null, cost: null, ready_by: null, account_id: null, parts_request_id: null, closed_at: null, closed_by: null, charge_posted_at: null, version: 1 });
        const other = withRequest(A.other);
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: { ...other, id: M.officer }, repairId: theirs, stockId: STOCK, quantity: 1 })))
            .toEqual({ kind: 'security', code: null, status: null, words: 'Ship not found.' });
        expect(requests()).toEqual([]);
        expect(repairRow(theirs).parts_request_id).toBeNull();
    });

    it('a job nobody has taken, a quantity that is not whole, and someone not on the job', async () => {
        const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, report: 'Quantum drive dead.' });
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 1 }))).toMatchObject({ code: 'REPAIR_NOT_IN_HAND' });
        await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: OWNER, repairId, stockId: STOCK, quantity: 0.5 }))).toMatchObject({ code: 'PARTS_QUANTITY' });
        expect(await refusalOf(repairs.askRepairParts({ organizationId: ORG, actor: withRequest(A.peer), repairId, stockId: STOCK, quantity: 1 }))).toMatchObject({ kind: 'security' });
        expect(requests()).toEqual([]);
    });
});
