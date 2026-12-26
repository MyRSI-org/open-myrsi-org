import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The logistics spine's server, the REAL lib/db code against the row-store fake
// (tests/fixtures/placesFakeDb.ts). Each block names the defect or decision it holds; a member reads their
// own kit only
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
// The system Client role's id for the Q-Record's one-404 rule (lib/db/structureMeets.ts reads it from the roles).
vi.mock('../lib/db/structureMeets.js', () => ({ clientRoleIdOf: async () => 1 }));

const qm = await import('../lib/db/quartermaster');
const wh = await import('../lib/db/warehouse');
const levels = await import('../lib/db/stockLevels');
const eras = await import('../lib/db/eras');
const record = await import('../lib/db/qRecord');
const ledger = await import('../lib/db/logisticsLedger');
const common = await import('../lib/db/common');
const { moduleOn } = await import('../lib/modules');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { kitPrivateStep, placesMovedStep, placesMovedNotice } = await import('../lib/db/uplift/steps/logistics');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OP = '33333333-3333-4333-8333-333333333333';
const ACTOR = 42;
const MEMBER = 7;
const PAST = '2026-09-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const writesOn = (table: string) => h.db.writes(table);
const caught = async (p: Promise<unknown>): Promise<Error> => { try { await p; } catch (e) { return e as Error; } throw new Error('expected a refusal'); };

function issuance(id: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, inventory_id: 80, issued_to_user_id: MEMBER, quantity: 1, status: 'requested',
        requested_at: PAST, issued_at: null, due_back_at: null, returned_at: null, decline_reason: null, declined_at: null,
        chase_count: 0, last_chased_at: null, created_at: PAST, updated_at: PAST, ...over,
    };
}

beforeEach(() => {
    h.db.reset();
    common.invalidateFeatureCache(ORG);
    common.invalidateFeatureCache(OTHER);
    seed('users', [
        { id: ACTOR, organization_id: ORG, name: 'Quartermaster', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 3 },
        { id: MEMBER, organization_id: ORG, name: 'Member', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 2 },
        { id: 8, organization_id: ORG, name: 'Gone', avatar_url: null, created_at: PAST, deleted_at: PAST, role_id: 2 },
        { id: 9, organization_id: ORG, name: 'A Client', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 1 },
        { id: 99, organization_id: OTHER, name: 'Theirs', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 2 },
    ]);
    seed('quartermaster_locations', [
        { id: 1, organization_id: ORG, name: 'Hangar', archived_at: null },
        { id: 2, organization_id: ORG, name: 'Old Bay', archived_at: PAST },
        { id: 9, organization_id: OTHER, name: 'Their Bay', archived_at: null },
    ]);
    seed('quartermaster_inventory', [
        { id: 80, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rifle', is_archived: false, condition: 'pristine' },
        { id: 89, organization_id: OTHER, location_id: 9, catalog_id: null, custom_name: 'Theirs', is_archived: false, condition: 'pristine' },
    ]);
    seed('quartermaster_catalog', [
        { id: 500, organization_id: null, name: 'P4-AR', category: 'weapon' },
        { id: 501, organization_id: OTHER, name: 'Their custom', category: 'misc' },
    ]);
});

// ---------------------------------------------------------------------------
describe('Declining a kit request', () => {
    it('declines a REQUESTED issuance with the reason the member reads, once', async () => {
        seed('quartermaster_issuances', [issuance(31)]);
        await expect(qm.declineIssuance(ORG, ACTOR, 31, 'Not for this op')).resolves.toEqual({ applied: true, issuedToUserId: MEMBER });
        expect(h.db.tables.quartermaster_issuances[0]).toMatchObject({ status: 'declined', decline_reason: 'Not for this op', closed_by_user_id: ACTOR });
        // The second decline (or one racing it) matches no row: nothing moves, nothing to resolve.
        await expect(qm.declineIssuance(ORG, ACTOR, 31, 'again')).resolves.toEqual({ applied: false });
        expect(h.db.tables.quartermaster_issuances[0].decline_reason).toBe('Not for this op');
    });

    it('moves nothing for active kit, or for another org\'s request', async () => {
        seed('quartermaster_issuances', [issuance(31, { status: 'active' }), issuance(32, { organization_id: OTHER })]);
        await expect(qm.declineIssuance(ORG, ACTOR, 31, 'x')).resolves.toEqual({ applied: false });
        await expect(qm.declineIssuance(ORG, ACTOR, 32, 'x')).resolves.toEqual({ applied: false });
        expect(h.db.tables.quartermaster_issuances.map((r) => r.status)).toEqual(['active', 'requested']);
    });
});

describe('By hand, overdue only, once a day', () => {
    it('stamps the chase and counts it; a second chase inside the day is refused in words', async () => {
        seed('quartermaster_issuances', [issuance(31, { status: 'active', issued_at: PAST, due_back_at: PAST })]);
        await expect(qm.chaseIssuance(ORG, 31, 24)).resolves.toEqual({ applied: true, issuedToUserId: MEMBER });
        expect(h.db.tables.quartermaster_issuances[0].chase_count).toBe(1);
        await expect(qm.chaseIssuance(ORG, 31, 24)).rejects.toThrow('That kit was chased in the last day. Try again tomorrow.');
        expect(h.db.tables.quartermaster_issuances[0].chase_count).toBe(1);
    });

    it('kit not yet due is not chased', async () => {
        seed('quartermaster_issuances', [issuance(31, { status: 'active', issued_at: PAST, due_back_at: FUTURE })]);
        await expect(qm.chaseIssuance(ORG, 31, 24)).rejects.toThrow('That kit is not overdue yet.');
        expect(writesOn('quartermaster_issuances')).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('The withdrawal decisions', () => {
    beforeEach(() => {
        seed('warehouse_requests', [
            { id: 'wr-1', organization_id: ORG, stock_id: 60, requested_by_user_id: MEMBER, requested_quantity: 40, approved_quantity: null, status: 'pending' },
            { id: 'wr-9', organization_id: OTHER, stock_id: 69, requested_by_user_id: 99, requested_quantity: 5, approved_quantity: null, status: 'pending' },
        ]);
        // 100 on hand; 60 reserved, 40 of it by this request itself.
        seed('v_warehouse_stock_with_qty', [{ id: 60, organization_id: ORG, quantity_on_hand: 100, quantity_reserved: 60, min_level: null }]);
    });

    it('all of it: approves at the ask (anything above is cut to the ask), and names whom to tell', async () => {
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, { approvedQuantity: 500 }))
            .resolves.toEqual({ applied: true, requestedByUserId: MEMBER, requesterOrgId: null, requested: 40, approved: 40 });
        expect(h.db.tables.warehouse_requests[0]).toMatchObject({ status: 'approved', approved_quantity: 40, denial_reason: null });
    });

    it('part of it needs a reason, and stores it beside the amount', async () => {
        expect((await caught(wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, { approvedQuantity: 25 }))).message).toBe('Say why the rest was not approved.');
        expect(writesOn('warehouse_requests')).toEqual([]);
        await wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, { approvedQuantity: 25.9, reason: '  Keeping 15 for the op  ' });
        expect(h.db.tables.warehouse_requests[0]).toMatchObject({ status: 'approved', approved_quantity: 25, denial_reason: 'Keeping 15 for the op' });
    });

    it('below one, or more than the shelf holds for it, is refused before anything is written', async () => {
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, { approvedQuantity: 0 })).rejects.toThrow('Approve at least 1.');
        h.db.tables.v_warehouse_stock_with_qty[0].quantity_on_hand = 50; // free for this request: 50 − 60 + 40 = 30
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, {})).rejects.toThrow('Only 30 can be approved from what is on the shelf now.');
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, { approvedQuantity: 31, reason: 'part' })).rejects.toThrow('Only 30 can be approved');
        expect(writesOn('warehouse_requests')).toEqual([]);
    });

    it('another org\'s request, or one that already moved, approves nothing', async () => {
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-9', ACTOR, {})).resolves.toEqual({ applied: false });
        h.db.tables.warehouse_requests[0].status = 'denied';
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-1', ACTOR, {})).resolves.toEqual({ applied: false });
        expect(writesOn('warehouse_requests')).toEqual([]);
    });

    it('deny needs a reason; with one, the requester is named', async () => {
        await expect(wh.denyWithdrawalRequest(ORG, 'wr-1', ACTOR, '   ')).rejects.toThrow('Say why the request is denied.');
        await expect(wh.denyWithdrawalRequest(ORG, 'wr-1', ACTOR, 'Reserved for the op')).resolves.toMatchObject({ applied: true, requestedByUserId: MEMBER });
        expect(h.db.tables.warehouse_requests[0]).toMatchObject({ status: 'denied', denial_reason: 'Reserved for the op' });
    });

    it('The fulfilled notice\'s requester is read BY ID, in the org; never the org\'s newest request', async () => {
        h.db.tables.warehouse_requests.push({ id: 'wr-2', organization_id: ORG, stock_id: 60, requested_by_user_id: ACTOR, requested_quantity: 3, approved_quantity: null, status: 'pending', created_at: FUTURE });
        h.db.tables.warehouse_requests[0].approved_quantity = 25;
        await expect(wh.getWithdrawalRequester(ORG, 'wr-1')).resolves.toEqual({ requestedByUserId: MEMBER, requesterOrgId: null, quantity: 25 });
        await expect(wh.getWithdrawalRequester(ORG, 'wr-9')).resolves.toBeNull();
    });

    it('An allied org\'s kit ask names the asking org and no member (never a 0), for every decision and the fulfil', async () => {
        const ASKER = '0f0f0000-0000-4000-8000-00000000000f';
        h.db.tables.warehouse_requests.push(
            { id: 'wr-k1', organization_id: ORG, stock_id: 60, requested_by_user_id: null, requester_org_id: ASKER, requested_quantity: 4, approved_quantity: null, status: 'pending' },
            { id: 'wr-k2', organization_id: ORG, stock_id: 60, requested_by_user_id: null, requester_org_id: ASKER, requested_quantity: 2, approved_quantity: null, status: 'pending' },
        );
        await expect(wh.approveWithdrawalRequest(ORG, 'wr-k1', ACTOR, {})).resolves.toEqual({ applied: true, requestedByUserId: null, requesterOrgId: ASKER, requested: 4, approved: 4 });
        await expect(wh.denyWithdrawalRequest(ORG, 'wr-k2', ACTOR, 'Not today')).resolves.toEqual({ applied: true, requestedByUserId: null, requesterOrgId: ASKER, requested: 2, approved: 0 });
        await expect(wh.getWithdrawalRequester(ORG, 'wr-k1')).resolves.toEqual({ requestedByUserId: null, requesterOrgId: ASKER, quantity: 4 });
    });
});

// ---------------------------------------------------------------------------
describe('Naming an operation on kit writes the uuid column', () => {
    it('a request names the op by uuid in operation_uuid (the bigint column is never written)', async () => {
        seed('operations', [{ id: OP, organization_id: ORG }]);
        await qm.requestIssuance(ORG, MEMBER, { inventoryId: 80, quantity: 1, operationId: OP });
        const insert = writesOn('quartermaster_issuances')[0];
        expect(insert.inserted?.[0]).toMatchObject({ operation_uuid: OP });
        expect(insert.inserted?.[0]).not.toHaveProperty('operation_id');
    });

    it('a direct issue passes the uuid to the uuid overload of qm_issue_direct', async () => {
        seed('operations', [{ id: OP, organization_id: ORG }]);
        h.db.rpcAnswer = (name) => (name === 'qm_issue_direct' ? { data: 77, error: null } : undefined);
        await qm.issueDirect(ORG, ACTOR, { inventoryId: 80, issuedToUserId: MEMBER, quantity: 1, operationId: OP });
        expect(h.db.rpcs[0]).toMatchObject({ name: 'qm_issue_direct', args: { p_operation_uuid: OP } });
        expect(h.db.rpcs[0].args).not.toHaveProperty('p_operation_id');
    });
});

describe('The armoury\'s quantities are the SQL sums, and a failed read is never 0', () => {
    it('reads on hand, on issue and last counted from v_qm_inventory_with_qty', async () => {
        seed('v_qm_inventory_with_qty', [{ id: 80, organization_id: ORG, quantity_on_hand: 1500, quantity_on_issue: 12, last_counted_at: PAST }]);
        const [line] = await qm.listInventory(ORG);
        expect(line).toMatchObject({ id: 80, quantityOnHand: 1500, quantityOnIssue: 12, lastCountedAt: PAST });
        expect(h.db.calls.filter((c) => c.table === 'quartermaster_inventory_movements')).toEqual([]);
    });

    it('a failed quantities read throws — never a line that says 0 on hand', async () => {
        h.db.failNext.push({ table: 'v_qm_inventory_with_qty', verb: 'select', error: { code: '57014', message: 'timeout' } });
        await expect(qm.listInventory(ORG)).rejects.toThrow('Failed to load inventory quantities');
    });
});

describe('The overdue list is capped with its exact total', () => {
    it('200 rows at most, and the total says how many there are', async () => {
        seed('quartermaster_issuances', Array.from({ length: 250 }, (_, i) => issuance(1000 + i, { status: 'active', issued_at: PAST, due_back_at: PAST })));
        const out = await qm.listOverdueIssuances(ORG);
        expect(out.rows).toHaveLength(200);
        expect(out.total).toBe(250);
    });
});

// ---------------------------------------------------------------------------
describe('kit records are private', () => {
    beforeEach(() => {
        seed('quartermaster_issuances', [
            issuance(31, { status: 'active', issued_at: PAST, due_back_at: FUTURE }),
            issuance(32, { issued_to_user_id: ACTOR, status: 'active', issued_at: PAST }),
            issuance(33, { status: 'declined', decline_reason: 'Ask again', declined_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
        ]);
        h.db.rpcAnswer = (name) => (name === 'qm_record_counts'
            ? { data: [{ user_id: MEMBER, era: 1, on_time: 29, late: 2, damaged: 0, written_off: 0, wiped: 0, holding: 1, overdue: 0 }], error: null }
            : undefined);
    });

    it('qm_mine is the caller\'s own kit only (and a decline\'s words come with it)', async () => {
        const mine = await record.readQmMine(ORG, MEMBER);
        expect(mine.issuances.state).toBe('ok');
        const rows = mine.issuances.state === 'ok' ? mine.issuances.data : [];
        expect(rows.map((r) => r.id).sort()).toEqual([31, 33]);
        expect(rows.find((r) => r.id === 33)?.declineReason).toBe('Ask again');
        expect(mine.counts).toEqual({ state: 'ok', data: { lifetime: { onTime: 29, late: 2, damaged: 0, writtenOff: 0, wiped: 0, holding: 1, overdue: 0 }, byEra: [expect.objectContaining({ era: 1, onTime: 29 })] } });
    });

    it('a failed read is unavailable, never an empty list or a zero', async () => {
        h.db.failNext.push({ table: 'quartermaster_issuances', verb: 'select', error: { code: '57014', message: 'timeout' } });
        h.db.rpcAnswer = () => ({ data: null, error: { code: '57014', message: 'timeout' } });
        const mine = await record.readQmMine(ORG, MEMBER);
        expect(mine.issuances).toEqual({ state: 'unavailable' });
        expect(mine.counts).toEqual({ state: 'unavailable' });
    });

    it('the Q-Record: refused (null) unless the caller may read it; ONE null for foreign, departed and Client subjects', async () => {
        await expect(record.readQRecord(ORG, MEMBER, false, null)).resolves.toBeNull();
        for (const subject of [99, 8, 9, 12345]) await expect(record.readQRecord(ORG, subject, true, null)).resolves.toBeNull();
        const r = await record.readQRecord(ORG, MEMBER, true, null);
        expect(r?.subject).toMatchObject({ id: MEMBER, name: 'Member' });
        expect(r?.holding.state === 'ok' && r.holding.data.map((i) => i.id)).toEqual([31]);
        expect(r?.history).toEqual({ state: 'ok', data: { rows: [expect.objectContaining({ id: 33 })], next: null } });
    });

    it('the record counts are outcomes per era, summed for the lifetime — never a score', async () => {
        h.db.rpcAnswer = () => ({ data: [
            { user_id: MEMBER, era: 1, on_time: 10, late: 1, damaged: 0, written_off: 1, wiped: 0, holding: 0, overdue: 0 },
            { user_id: MEMBER, era: 2, on_time: 19, late: 1, damaged: 1, written_off: 0, wiped: 2, holding: 1, overdue: 1 },
        ], error: null });
        const counts = (await record.recordCounts(ORG, [MEMBER])).get(MEMBER);
        expect(counts?.lifetime).toEqual({ onTime: 29, late: 2, damaged: 1, writtenOff: 1, wiped: 2, holding: 1, overdue: 1 });
        expect(Object.keys(counts?.lifetime ?? {})).not.toContain('score');
    });
});

describe('the queue names an operation only to a viewer who may see it', () => {
    it('a viewer without operations:view reads "a restricted operation" — the op is never named', async () => {
        seed('quartermaster_issuances', [issuance(31, { operation_uuid: OP })]);
        seed('operations', [{ id: OP, organization_id: ORG, name: 'Secret Op', owner_id: 1, clearance_level: 0, scheduled_start: null }]);
        seed('v_qm_inventory_with_qty', [{ id: 80, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rifle', quantity_on_hand: 4, quantity_held: 3 }]);
        h.db.rpcAnswer = () => ({ data: [], error: null });
        const q = await record.readQmQueue(ORG, { id: ACTOR, permissions: ['qm:manage'] });
        expect(q.rows[0]).toMatchObject({ onShelf: 4, heldForBuyer: 3, level: null, operation: { visible: false } });
        expect(JSON.stringify(q)).not.toContain('Secret Op');
        expect(q.total).toBe(1);
        const seen = await record.readQmQueue(ORG, { id: ACTOR, permissions: ['qm:manage', 'operations:view'] });
        expect(seen.rows[0].operation).toEqual({ visible: true, id: OP, name: 'Secret Op', scheduledStart: null });
    });

    it('A named operation carries its marking, so the ask draws a classified one\'s name out of a report\'s picture', async () => {
        seed('quartermaster_issuances', [issuance(31, { operation_uuid: OP })]);
        seed('operations', [{ id: OP, organization_id: ORG, name: 'Secret Op', owner_id: 1, clearance_level: 0, scheduled_start: null, status: 'Scheduled' }]);
        seed('operation_limiting_markers', [{ operation_id: OP, marker_id: 9 }]);
        seed('v_qm_inventory_with_qty', [{ id: 80, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rifle', quantity_on_hand: 4 }]);
        h.db.rpcAnswer = () => ({ data: [], error: null });
        const seen = await record.readQmQueue(ORG, { id: ACTOR, permissions: ['qm:manage', 'operations:manage'] });
        expect(seen.rows[0].operation).toEqual({ visible: true, id: OP, name: 'Secret Op', scheduledStart: null, classified: true });
    });
});

// ---------------------------------------------------------------------------
describe('levels', () => {
    it('a kit level is set only on an item a live line of this org holds at the place; clearing one is always allowed', async () => {
        seed('quartermaster_inventory', [
            { id: 70, organization_id: OTHER, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false },
            { id: 71, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: true },
            { id: 72, organization_id: ORG, location_id: 2, catalog_id: 500, custom_name: null, is_archived: false },
            { id: 74, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rifle', is_archived: false },
        ]);
        seed('quartermaster_levels', [{ id: 5, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rope', min_level: 3 }]);
        for (const item of [{ catalogId: 500 }, { customName: 'Rope' }]) {
            const e = await caught(levels.setKitLevel(ORG, ACTOR, { placeId: 1, ...item, minLevel: 4 })) as Error & { httpStatus?: number; clientCode?: string };
            expect([e.httpStatus, e.clientCode, e.message]).toEqual([409, 'LEVEL_NO_LINE', 'Nothing of this item is kept at this place. Add a line of it here, then set its level.']);
        }
        expect(writesOn('quartermaster_levels')).toEqual([]);
        // An orphan level (no line holds Rope here) can still be cleared; a typed item a live line holds takes a level.
        await levels.setKitLevel(ORG, ACTOR, { placeId: 1, customName: 'Rope', minLevel: null });
        await levels.setKitLevel(ORG, ACTOR, { placeId: 1, customName: 'Rifle', minLevel: 2 });
        expect(h.db.tables.quartermaster_levels).toEqual([expect.objectContaining({ location_id: 1, catalog_id: null, custom_name: 'Rifle', min_level: 2 })]);
        expect(capturedRealtimeSignals().map((s) => [s.event, s.payload])).toEqual([['qm:inventory_update', { placeId: 1 }], ['qm:inventory_update', { placeId: 1 }]]);
    });

    it('a kit level: in-org catalogue, a live place; set, changed, cleared (no level is no row)', async () => {
        seed('quartermaster_inventory', [{ id: 73, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false }]);
        await expect(levels.setKitLevel(ORG, ACTOR, { placeId: 1, catalogId: 500, minLevel: 4 })).resolves.toEqual({ placeId: 1, minLevel: 4 });
        expect(h.db.tables.quartermaster_levels).toEqual([expect.objectContaining({ location_id: 1, catalog_id: 500, custom_name: null, min_level: 4, set_by_id: ACTOR })]);
        await levels.setKitLevel(ORG, ACTOR, { placeId: 1, catalogId: 500, minLevel: 6 });
        expect(h.db.tables.quartermaster_levels).toHaveLength(1);
        expect(h.db.tables.quartermaster_levels[0].min_level).toBe(6);
        await levels.setKitLevel(ORG, ACTOR, { placeId: 1, catalogId: 500, minLevel: null });
        expect(h.db.tables.quartermaster_levels).toEqual([]);
    });

    it('refuses another org\'s catalogue row or place, an archived place, and a bad number — before writing', async () => {
        expect(await caught(levels.setKitLevel(ORG, ACTOR, { placeId: 1, catalogId: 501, minLevel: 4 }))).toBeInstanceOf(SecurityDenial);
        expect(await caught(levels.setKitLevel(ORG, ACTOR, { placeId: 9, customName: 'Rope', minLevel: 4 }))).toBeInstanceOf(SecurityDenial);
        expect((await caught(levels.setKitLevel(ORG, ACTOR, { placeId: 2, customName: 'Rope', minLevel: 4 }))).message).toMatch(/archived/);
        expect((await caught(levels.setKitLevel(ORG, ACTOR, { placeId: 1, customName: 'Rope', minLevel: 0 }))).message).toBe('A level is 1 to 1,000,000.');
        expect((await caught(levels.setKitLevel(ORG, ACTOR, { placeId: 1, catalogId: 500, customName: 'Rope', minLevel: 4 }))).message).toBe('Choose one item: from the catalogue, or by its name.');
        expect(writesOn('quartermaster_levels')).toEqual([]);
    });

    it('a commodity level: another org\'s stock line is a SecurityDenial; clearing it clears who set it', async () => {
        // The foreign line sits at one of OUR places, so only the line's own org check can refuse it (not the place's).
        seed('warehouse_stock', [{ id: 60, organization_id: ORG, location_id: 1 }, { id: 69, organization_id: OTHER, location_id: 1 }]);
        expect(await caught(levels.setStockLevel(ORG, ACTOR, { stockId: 69, minLevel: 5 }))).toBeInstanceOf(SecurityDenial);
        await levels.setStockLevel(ORG, ACTOR, { stockId: 60, minLevel: 5 });
        expect(h.db.tables.warehouse_stock[0]).toMatchObject({ min_level: 5, min_level_set_by_id: ACTOR });
        await levels.setStockLevel(ORG, ACTOR, { stockId: 60, minLevel: null });
        expect(h.db.tables.warehouse_stock[0]).toMatchObject({ min_level: null, min_level_set_by_id: null, min_level_set_at: null });
    });

    it('a stock note: written over trimmed, blank clears it, one id-only signal; 400 characters at most', async () => {
        seed('warehouse_stock', [{ id: 60, organization_id: ORG, location_id: 1, notes: 'Top shelf', min_level: 5 }, { id: 69, organization_id: OTHER, location_id: 1, notes: 'Theirs' }]);
        await wh.setWarehouseStockNote(ORG, 60, '  Bay 3, for the medical wing ');
        expect(h.db.tables.warehouse_stock[0]).toMatchObject({ notes: 'Bay 3, for the medical wing', min_level: 5 });
        expect(capturedRealtimeSignals().map((s) => [s.event, s.payload])).toEqual([['warehouse:stock_update', { stockId: 60 }]]);
        await wh.setWarehouseStockNote(ORG, 60, 'x'.repeat(400));
        for (const [notes, words] of [['x'.repeat(401), 'Keep the notes to 400 characters.'], [{ a: 1 }, 'Notes are text.'], [undefined, 'Send the note, or a blank one to clear it.']] as const) {
            const err = await caught(wh.setWarehouseStockNote(ORG, 60, notes)) as InstanceType<typeof RenderableDenial>;
            expect([err.httpStatus, err.clientCode, err.message]).toEqual([400, 'STOCK_NOTE', words]);
        }
        expect(h.db.tables.warehouse_stock[0].notes).toBe('x'.repeat(400));
        await wh.setWarehouseStockNote(ORG, 60, '   ');
        expect(h.db.tables.warehouse_stock[0].notes).toBeNull();
    });

    it("a stock note on another org's line, a missing one or a malformed id is the ONE 404, nothing written or signalled", async () => {
        seed('warehouse_stock', [{ id: 69, organization_id: OTHER, location_id: 1, notes: 'Theirs' }]);
        for (const id of [69, 7777, '69', { id: 69 }, null]) {
            const err = await caught(wh.setWarehouseStockNote(ORG, id, 'Ours now')) as InstanceType<typeof RenderableDenial>;
            expect([err.httpStatus, err.clientCode, err.message], String(id)).toEqual([404, 'RECORD_GONE', 'That is no longer available.']);
        }
        expect(h.db.tables.warehouse_stock[0].notes).toBe('Theirs');
        expect(capturedRealtimeSignals()).toEqual([]);
        await expect(wh.setWarehouseStockNote('', 60, 'x')).rejects.toThrow('organizationId is required');
    });

    it('Add stock holds the same 400 characters, refused before anything is written', async () => {
        const err = await caught(wh.createWarehouseStock(ORG, { catalogId: 700, locationId: 1, source: 'platform', notes: 'x'.repeat(401) })) as InstanceType<typeof RenderableDenial>;
        expect([err.httpStatus, err.clientCode]).toEqual([400, 'STOCK_NOTE']);
        expect(h.db.writes()).toEqual([]);
    });

    it('the short list says how many lines carry a level, in this org only, so nothing short is told apart from no levels', async () => {
        h.db.rpcAnswer = () => ({ data: [], error: null });
        seed('quartermaster_levels', [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }, { id: 3, organization_id: OTHER }]);
        seed('warehouse_stock', [{ id: 60, organization_id: ORG, min_level: null }, { id: 61, organization_id: ORG, min_level: 5 }, { id: 62, organization_id: OTHER, min_level: 9 }]);
        expect(await levels.readShortList(ORG, 'kit', 12)).toMatchObject({ total: 0, levelled: 2 });
        expect(await levels.readShortList(ORG, 'commodity', 12)).toMatchObject({ total: 0, levelled: 1 });
        seed('quartermaster_levels', []);
        expect(await levels.readShortList(ORG, 'kit', 12)).toMatchObject({ total: 0, levelled: 0 });
    });

    it('the short list is the SQL answer with its exact total; a failed read throws', async () => {
        h.db.rpcAnswer = () => ({ data: [{ ref_id: 3, place_id: 1, place_name: 'Hangar', catalog_id: null, item_name: 'Cure pack', unit: null, held: 0, min_level: 50, total: 7 }], error: null });
        const short = await levels.readShortList(ORG, 'kit', 12);
        expect(short).toMatchObject({ kind: 'kit', total: 7, rows: [{ refId: 3, itemName: 'Cure pack', held: 0, minLevel: 50 }] });
        // Never fewer levelled lines than short ones, whatever the count says.
        expect(short.levelled).toBe(7);
        expect(h.db.rpcs[0]).toEqual({ name: 'logistics_short', args: { p_org: ORG, p_kind: 'kit', p_limit: 12 } });
        h.db.rpcAnswer = () => ({ data: null, error: { code: '57014', message: 'timeout' } });
        await expect(levels.readShortList(ORG, 'kit', 12)).rejects.toThrow('Failed to load the short list');
    });
});

describe('A sell listing never offers past on hand − reserved − the level', () => {
    beforeEach(() => {
        seed('organizations', [{ id: ORG, features: { warehouse: { enabled: true } } }]);
        seed('v_warehouse_stock_with_qty', [{ id: 60, organization_id: ORG, location_id: 1, quantity_on_hand: 100, quantity_reserved: 30, min_level: 20 }]);
    });

    it('up to the most is listable; one past it is refused naming the place and the most', async () => {
        await expect(levels.assertListableAboveLevel(ORG, 60, 50)).resolves.toBeUndefined();
        const e = await caught(levels.assertListableAboveLevel(ORG, 60, 51));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', httpStatus: 409, clientData: { most: 50, place: 'Hangar' } });
        expect(e.message).toBe('The stock at Hangar can list at most 50: the rest is held for open requests and keeps 20 back for its level.');
    });

    it('Warehouse off — directly, or through the Logistics parent — refuses the link in words', async () => {
        h.db.tables.organizations = [{ id: ORG, features: { warehouse: { enabled: true }, logistics: { enabled: false } } }];
        common.invalidateFeatureCache(ORG);
        expect(await caught(levels.assertListableAboveLevel(ORG, 60, 1))).toMatchObject({ clientCode: 'WAREHOUSE_OFF' });
    });
});

describe('The Logistics parent switch: one rule for the server gate and the client', () => {
    it('absent: on when any of the three is on; a child needs its own switch AND the parent', () => {
        expect(moduleOn({}, 'logistics')).toBe(false);
        expect(moduleOn({ quartermaster: { enabled: true } }, 'logistics')).toBe(true);
        expect(moduleOn({ quartermaster: { enabled: true } }, 'quartermaster')).toBe(true);
        expect(moduleOn({ quartermaster: { enabled: true }, logistics: { enabled: false } }, 'quartermaster')).toBe(false);
        expect(moduleOn({ logistics: { enabled: true } }, 'warehouse')).toBe(false);
        expect(moduleOn({ logistics: { enabled: true }, blueprints: { enabled: true } }, 'blueprints')).toBe(true);
    });

    it('the server\'s isModuleOn reads the stored parent the same way', async () => {
        seed('organizations', [{ id: ORG, features: { quartermaster: { enabled: true }, logistics: { enabled: false } } }]);
        await expect(common.isModuleOn(ORG, 'quartermaster')).resolves.toBe(false);
        h.db.tables.organizations = [{ id: ORG, features: { quartermaster: { enabled: true } } }];
        common.invalidateFeatureCache(ORG);
        await expect(common.isModuleOn(ORG, 'quartermaster')).resolves.toBe(true);
        await expect(common.isModuleOn(ORG, 'logistics')).resolves.toBe(true);
    });
});

// ---------------------------------------------------------------------------
describe('The era start and undo', () => {
    const FIGURES = { era: 2, kit_lines: 3, kit_units: 40, stock_lines: 2, stock_units: 900, scu: 900, issuances: 5, withdrawals: 1, listings: 1 };

    it('the phrase must be START ERA {n} for the figures confirmed; nothing is called otherwise', async () => {
        await expect(eras.startEra(ORG, ACTOR, { name: 'Wipe 4.2', phrase: 'start era 2', expected: FIGURES })).rejects.toThrow('Type START ERA 2 to confirm.');
        await expect(eras.startEra(ORG, ACTOR, { name: ' Wipe', phrase: 'START ERA 2', expected: FIGURES })).rejects.toThrow('Take the space off the end of the name.');
        expect(h.db.rpcs).toEqual([]);
    });

    it('figures that moved: 409 STALE_COUNT carrying the NEW figures and their phrase', async () => {
        h.db.rpcAnswer = (name) => (name === 'logistics_start_era'
            ? { data: null, error: { code: 'P0001', message: 'era_stale' } }
            : name === 'logistics_era_counts' ? { data: { ...FIGURES, kit_lines: 4 }, error: null } : undefined);
        const e = await caught(eras.startEra(ORG, ACTOR, { name: 'Wipe 4.2', phrase: 'START ERA 2', expected: FIGURES }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'STALE_COUNT', httpStatus: 409, clientData: { figures: { ...FIGURES, kit_lines: 4 }, phrase: 'START ERA 2' } });
    });

    it('figures with a stray key never reach the function (a malformed call, said in words — not "the stores changed")', async () => {
        h.db.rpcAnswer = (name) => (name === 'logistics_era_counts' ? { data: FIGURES, error: null } : undefined);
        const e = await caught(eras.startEra(ORG, ACTOR, { name: 'Wipe', phrase: 'START ERA 2', expected: { ...FIGURES, extra: 1 } }));
        expect(e).not.toBeInstanceOf(RenderableDenial);
        expect(e.message).toBe('Send back the figures you were shown, as they are.');
        expect(h.db.rpcs).toEqual([]);
    });

    it('a start returns what moved, and whom to tell', async () => {
        h.db.rpcAnswer = (name) => (name === 'logistics_start_era' ? { data: {
            era_id: 11, number: 2, kit_lines: 3, stock_lines: 2, issuances_wiped: 5, holders: [MEMBER], withdrawals_denied: ['wr-1'], requesters: [MEMBER], listings_paused: 1,
        }, error: null } : undefined);
        await expect(eras.startEra(ORG, ACTOR, { name: 'Wipe 4.2', phrase: 'START ERA 2', expected: FIGURES })).resolves.toEqual({
            eraId: 11, number: 2, kitLines: 3, stockLines: 2, issuancesWiped: 5, listingsPaused: 1, holders: [MEMBER], withdrawalsDenied: ['wr-1'], requesters: [MEMBER], unitAsksWiped: 0, unitAskers: [], supplyAsksClosed: 0, supplyOfferers: [],
        });
        expect(h.db.rpcs[0].args).toEqual({ p_org: ORG, p_actor: ACTOR, p_name: 'Wipe 4.2', p_expected: FIGURES });
    });

    it('undo: another org\'s era, and one the function refuses, are the same 409', async () => {
        seed('org_eras', [{ id: 11, organization_id: ORG, number: 2 }, { id: 12, organization_id: OTHER, number: 2 }]);
        expect(await caught(eras.undoEra(ORG, ACTOR, { eraId: 12, phrase: 'UNDO ERA 2' }))).toMatchObject({ clientCode: 'ERA_NOT_UNDOABLE' });
        h.db.rpcAnswer = () => ({ data: null, error: { code: 'P0001', message: 'era_not_undoable' } });
        expect(await caught(eras.undoEra(ORG, ACTOR, { eraId: 11, phrase: 'UNDO ERA 2' }))).toMatchObject({ clientCode: 'ERA_NOT_UNDOABLE' });
        expect((await caught(eras.undoEra(ORG, ACTOR, { eraId: 11, phrase: 'UNDO ERA 3' }))).message).toBe('Type UNDO ERA 2 to confirm.');
    });

    it('the era read: any member sees the eras; only the era permission gets the live figures', async () => {
        seed('org_eras', [{ id: 11, organization_id: ORG, number: 2, name: 'Wipe', started_at: new Date().toISOString(), reversed_at: null }]);
        h.db.rpcAnswer = (name) => (name === 'logistics_era_counts' ? { data: { ...FIGURES, era: 3 }, error: null } : undefined);
        const member = await eras.readEraState(ORG, { permissions: ['qm:view'] });
        expect(member.current).toMatchObject({ number: 2, name: 'Wipe' });
        expect(member).not.toHaveProperty('figures');
        const admin = await eras.readEraState(ORG, { permissions: ['admin:data:era'] });
        expect(admin.figures).toEqual({ state: 'ok', data: { figures: { ...FIGURES, era: 3 }, phrase: 'START ERA 3' } });
        expect(admin.eras[0].undoableUntil).not.toBeNull();
    });
});

// ---------------------------------------------------------------------------
describe('one ledger reading — an era\'s hundreds of rows at ONE instant page without a gap or a repeat', () => {
    it('60 kit movements at the same instant: 50, then the other 10', async () => {
        const at = new Date(Date.now() - 86_400_000).toISOString();
        const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
        seed('quartermaster_inventory_movements', Array.from({ length: 60 }, (_, i) => ({ id: id(i), organization_id: ORG, inventory_id: 80, created_at: at, reason: 'era_wipe', delta: -1, era_id: 11 })));
        const first = await ledger.readMovements(ORG, ['kit'], null);
        expect(first.rows).toHaveLength(50);
        expect(first.next).not.toBeNull();
        const cursor = ledger.landMovementsCursor(first.next?.before, first.next?.key);
        expect(cursor).toBeTruthy();
        const second = await ledger.readMovements(ORG, ['kit'], cursor ?? null);
        const ids = [...first.rows, ...second.rows].map((r) => r.id);
        expect(new Set(ids).size).toBe(60);
        expect(second.rows).toHaveLength(10);
        expect(second.next).toBeNull();
    });
});

describe('the uplift step: FYI, counts only', () => {
    it('the kit notices, and the places notice with the live count (none without a place)', async () => {
        const kit = await kitPrivateStep.plan({ org: { id: ORG, slug: 'o', name: 'O', suspended: false }, db: h.db.client as never });
        expect(kit.notices.map((n) => [n.module, n.key, n.audiencePermission])).toEqual([['quartermaster', 'kit_private', 'qm:view'], ['quartermaster', 'levels_new', 'qm:manage']]);
        const places = await placesMovedStep.plan({ org: { id: ORG, slug: 'o', name: 'O', suspended: false }, db: h.db.client as never });
        expect(places.notices).toEqual([expect.objectContaining({ key: 'places_moved', body: '1 place came across. Find it under Logistics.' })]);
        expect(placesMovedNotice(3)?.body).toBe('3 places came across. Find them under Logistics.');
        expect(kitPrivateStep.owedSources).toEqual([]);
        expect(placesMovedStep.owedSources).toEqual([]);
    });
});
