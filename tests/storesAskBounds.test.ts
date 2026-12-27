import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// The stores' free text and a member's open asks are bounded at the writer, the REAL lib/db code over the row-store fake
// (tests/fixtures/placesFakeDb.ts).
//   - warehouse:request_withdrawal: the notes optional text of WITHDRAWAL_NOTES_MAX at most (never cut, never a non-string),
//     a whole quantity within SUPPLY_QUANTITY_MAX and what is free on the line, and MEMBER_OPEN_ASKS_MAX open asks (pending or approved) per member; a count that fails refuses;
//   - qm:request_issuance and every issuance write (issue, bulk issue, return, bulk return, write-off, adjust): the notes of
//     QM_ISSUANCE_NOTES_MAX at most, the due-back date a date; QM_OPEN_ASKS_MAX requested asks per member.
// Each refusal comes before any write, so nothing is stored, signalled or owed.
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
vi.mock('../lib/db/structureMeets.js', () => ({ clientRoleIdOf: async () => 1 }));

const qm = await import('../lib/db/quartermaster');
const wh = await import('../lib/db/warehouse');
const rules = await import('../lib/logistics/rules');
const { RenderableDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const MEMBER = 7;
const OTHER_MEMBER = 6;
const PAST = '2026-09-01T00:00:00.000Z';

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const caught = async (p: Promise<unknown>): Promise<Error & { httpStatus?: number; clientCode?: string }> => {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
};
const writesOn = (table: string) => h.db.writes(table);

beforeEach(() => {
    h.db.reset();
    seed('users', [
        { id: MEMBER, organization_id: ORG, name: 'Member', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 2 },
        { id: OTHER_MEMBER, organization_id: ORG, name: 'Another', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 2 },
    ]);
    seed('warehouse_stock', [{ id: 60, organization_id: ORG, catalog_id: 1, location_id: 1 }]);
    seed('v_warehouse_stock_with_qty', [{ id: 60, organization_id: ORG, quantity_on_hand: 50, quantity_reserved: 10 }]);
    seed('warehouse_requests', []);
    seed('quartermaster_inventory', [{ id: 80, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rifle', is_archived: false, condition: 'pristine' }]);
    seed('quartermaster_issuances', [{ id: 31, organization_id: ORG, inventory_id: 80, issued_to_user_id: MEMBER, quantity: 1, status: 'active' }]);
});

describe('warehouse:request_withdrawal: the notes and the open asks', () => {
    const ask = (reasonNotes: unknown, who = MEMBER) =>
        wh.createWithdrawalRequest(ORG, who, { stockId: 60, requestedQuantity: 1, reasonCategory: 'other', reasonNotes: reasonNotes as string });

    it.each([
        ['past the bound', 'x'.repeat(rules.WITHDRAWAL_NOTES_MAX + 1), `The notes can be ${rules.WITHDRAWAL_NOTES_MAX} characters at most.`],
        ['a megabyte', 'x'.repeat(1_000_000), `The notes can be ${rules.WITHDRAWAL_NOTES_MAX} characters at most.`],
        ['a number', 42, 'Notes are text.'],
        ['an object', { a: 1 }, 'Notes are text.'],
    ])('notes %s are refused in words, 400, before any write', async (_what, notes, words) => {
        const e = await caught(ask(notes));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: words, httpStatus: 400, clientCode: 'WITHDRAWAL_NOTES' });
        expect(writesOn('warehouse_requests')).toEqual([]);
    });

    it('notes within the bound are stored trimmed; none is null', async () => {
        await ask('  for the refinery run  ');
        await ask(undefined, OTHER_MEMBER);
        expect(h.db.tables.warehouse_requests.map((r) => r.reason_notes)).toEqual(['for the refinery run', null]);
    });

    it(`a member holds ${rules.MEMBER_OPEN_ASKS_MAX} open asks at most; a decided one does not count, nor another member's`, async () => {
        const open = Array.from({ length: rules.MEMBER_OPEN_ASKS_MAX }, (_, i) => ({
            id: `wr-${i}`, organization_id: ORG, stock_id: 60, requested_by_user_id: MEMBER, requested_quantity: 1, status: i % 2 ? 'approved' : 'pending',
        }));
        seed('warehouse_requests', [...open, { id: 'wr-done', organization_id: ORG, stock_id: 60, requested_by_user_id: MEMBER, requested_quantity: 1, status: 'fulfilled' }]);
        const e = await caught(ask('one more'));
        expect(e).toMatchObject({ message: wh.WITHDRAWAL_ASK_WORDS.tooMany, httpStatus: 409, clientCode: 'WITHDRAWAL_OPEN_CAP' });
        expect(writesOn('warehouse_requests')).toEqual([]);
        await expect(ask('mine', OTHER_MEMBER)).resolves.toMatchObject({ reasonNotes: 'mine' });
    });

    it('a count of the open asks that failed is not "none": refused in words, nothing written', async () => {
        h.db.failNext.push({ table: 'warehouse_requests', verb: 'select', error: { code: '57014', message: 'canceling statement' } });
        const e = await caught(ask('hello'));
        expect(e.message).toBe(wh.WITHDRAWAL_ASK_WORDS.unchecked);
        expect(writesOn('warehouse_requests')).toEqual([]);
    });
});

describe('warehouse:request_withdrawal: how much', () => {
    const ask = (requestedQuantity: unknown, stockId = 60) =>
        wh.createWithdrawalRequest(ORG, MEMBER, { stockId, requestedQuantity: requestedQuantity as number, reasonCategory: 'sale' });

    it.each([
        ['none', 0], ['less than none', -5], ['part of one', 1.5], ['past the bound', rules.SUPPLY_QUANTITY_MAX + 1], ['the largest a column holds', 2_147_483_647],
        ['no number', NaN], ['endless', Infinity], ['text', '5'], ['a list', [5]], ['nothing sent', undefined],
    ])('%s is refused in words, 400, before anything is read', async (_what, quantity) => {
        const e = await caught(ask(quantity));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: rules.supplyQuantityProblem(quantity), httpStatus: 400, clientCode: 'WITHDRAWAL_QUANTITY' });
        expect(h.db.calls).toEqual([]);
    });

    it('all that is free is asked for; one more is refused in words with no figure, and nothing is written', async () => {
        const e = await caught(ask(41));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: wh.WITHDRAWAL_ASK_WORDS.tooMuch, httpStatus: 409, clientCode: 'WITHDRAWAL_OVER_FREE' });
        expect(e.message).not.toMatch(/\d/);
        expect(writesOn('warehouse_requests')).toEqual([]);
        await expect(ask(40)).resolves.toMatchObject({ requestedQuantity: 40 });
    });

    it('a line held past what is on it has nothing free', async () => {
        seed('v_warehouse_stock_with_qty', [{ id: 60, organization_id: ORG, quantity_on_hand: 5, quantity_reserved: 9 }]);
        expect(await caught(ask(1))).toMatchObject({ clientCode: 'WITHDRAWAL_OVER_FREE' });
        expect(writesOn('warehouse_requests')).toEqual([]);
    });

    it("another org's line is refused as one that is not ours; a stock read that failed is neither", async () => {
        seed('v_warehouse_stock_with_qty', [{ id: 61, organization_id: '22222222-2222-4222-8222-222222222222', quantity_on_hand: 50, quantity_reserved: 0 }]);
        expect((await caught(ask(1, 61))).message).toBe('Stock does not belong to this organization.');
        h.db.failNext.push({ table: 'v_warehouse_stock_with_qty', verb: 'select', error: { code: '57014', message: 'canceling statement' } });
        expect((await caught(ask(1))).message).toBe('Failed to read the stock');
        expect(writesOn('warehouse_requests')).toEqual([]);
    });
});

describe('warehouse:request_withdrawal on 075: filed under the stock line\'s lock, in one call', () => {
    const ask = (over: Record<string, unknown> = {}) =>
        wh.createWithdrawalRequest(ORG, MEMBER, { stockId: 60, requestedQuantity: 4, reasonCategory: 'sale', reasonNotes: '  for the run  ', ...over } as never);
    const answer = (data: unknown, error: unknown = null) => { h.db.rpcAnswer = (name) => (name === 'warehouse_ask_withdrawal' ? { data, error } : undefined); };
    const asked = () => h.db.rpcs.filter((r) => r.name === 'warehouse_ask_withdrawal');

    it('sends the ask as checked, reads and writes nothing itself, and tells the queue of the row it filed', async () => {
        answer({ result: 'filed', id: 'wr-1', status: 'pending', created_at: PAST, updated_at: PAST });
        await expect(ask()).resolves.toMatchObject({ id: 'wr-1', stockId: 60, requestedByUserId: MEMBER, requestedQuantity: 4, reasonCategory: 'sale', reasonNotes: 'for the run', status: 'pending', createdAt: PAST, orgAsk: false });
        expect(asked()).toEqual([{ name: 'warehouse_ask_withdrawal', args: {
            p_org: ORG, p_stock: 60, p_quantity: 4, p_category: 'sale', p_notes: 'for the run', p_member: MEMBER, p_member_max: rules.MEMBER_OPEN_ASKS_MAX,
            p_asking_org: null, p_asking_label: null, p_term: null,
        } }]);
        expect(h.db.calls).toEqual([]);
        expect(h.db.emits.map((e) => [e.event, e.payload])).toEqual([['warehouse:request_update', expect.objectContaining({ requestId: 'wr-1' })]]);
    });

    it('an allied org\'s ask carries its org, label and term, and no member', async () => {
        answer({ result: 'filed', id: 'wr-2', status: 'pending', created_at: PAST, updated_at: PAST });
        const requesterOrg = { orgId: '22222222-2222-4222-8222-222222222222', label: 'Bravo', termId: '33333333-3333-4333-8333-333333333333' };
        await expect(wh.createWithdrawalRequest(ORG, null, { stockId: 60, requestedQuantity: 1, reasonCategory: 'other' }, { requesterOrg })).resolves.toMatchObject({ id: 'wr-2', orgAsk: true, requesterLabel: 'Bravo' });
        expect(asked()[0].args).toMatchObject({ p_member: null, p_asking_org: requesterOrg.orgId, p_asking_label: 'Bravo', p_term: requesterOrg.termId });
    });

    it.each([
        ['too_many', { message: wh.WITHDRAWAL_ASK_WORDS.tooMany, httpStatus: 409, clientCode: 'WITHDRAWAL_OPEN_CAP' }],
        ['over_free', { message: wh.WITHDRAWAL_ASK_WORDS.tooMuch, httpStatus: 409, clientCode: 'WITHDRAWAL_OVER_FREE' }],
        ['no_stock', { message: 'Stock does not belong to this organization.' }],
    ])('its %s is the refusal the older path gives', async (result, want) => {
        answer({ result });
        expect(await caught(ask())).toMatchObject(want);
        expect(h.db.calls).toEqual([]);
        expect(h.db.emits).toEqual([]);
    });

    it('an error that is not its absence is never answered by filing the ask again', async () => {
        for (const [data, error] of [[null, { code: '57014', message: 'canceling statement' }], [null, null], [{ result: 'filed' }, null]] as const) {
            answer(data, error);
            expect((await caught(ask())).message).toBe('Failed to submit withdrawal request');
            expect(h.db.calls).toEqual([]);
        }
    });

    it('a stock id that is no id is refused as a line that is not ours, before any call', async () => {
        for (const stockId of ['60', 1.5, null, { a: 'x'.repeat(500) }]) {
            const e = await caught(ask({ stockId }));
            expect(e.message).toBe('Stock does not belong to this organization.');
            // What was sent is never written to the audit trail as it came.
            expect(JSON.stringify((e as unknown as { auditFields: unknown }).auditFields).length).toBeLessThan(200);
        }
        expect([asked(), h.db.calls]).toEqual([[], []]);
    });
});

describe('075: one line holds a billion units at most', () => {
    const full = { data: null, error: { code: 'P0001', message: 'stock_line_full' } };
    const refusal = { message: rules.STOCK_LINE_FULL_WORDS, httpStatus: 409, clientCode: 'STOCK_LINE_FULL' };
    beforeEach(() => {
        seed('quartermaster_locations', [{ id: 1, organization_id: ORG, name: 'Bay', archived_at: null }]);
        seed('warehouse_stock', [{ id: 60, organization_id: ORG, catalog_id: 1, location_id: 1 }, { id: 61, organization_id: ORG, catalog_id: 1, location_id: 1 }]);
        seed('warehouse_catalog', [{ id: 1, organization_id: ORG, archived_at: null }]);
    });

    it.each([
        ['a restock', () => wh.adjustWarehouseStock(ORG, 60, 5, 'restock', MEMBER)],
        ['a transfer', () => wh.transferWarehouseStock(ORG, 60, 61, 5, MEMBER)],
        ['an armoury count', () => qm.adjustInventoryStock(ORG, MEMBER, { inventoryId: 80, delta: 5, reason: 'adjust' })],
        ['part of an armoury line moved', () => qm.transferInventory(ORG, MEMBER, { inventoryId: 80, quantity: 5, toPlaceId: 1 } as never)],
    ])('%s the database refuses for the line\'s size is said in words, and nothing is signalled', async (_what, act) => {
        h.db.rpcAnswer = () => full;
        expect(await caught(act())).toMatchObject(refusal);
        expect(h.db.emits).toEqual([]);
    });

    it.each([
        ['a member\'s supply', 'warehouse_movements', () => wh.addSupplyToStock(ORG, 60, 5, MEMBER)],
        ['an armoury supply', 'quartermaster_inventory_movements', () => { seed('quartermaster_catalog', [{ id: 4, organization_id: ORG }]); return qm.addSupplyToInventory(ORG, MEMBER, { catalogId: 4, locationId: 1, quantity: 5 }); }],
    ])('%s alike', async (_what, table, act) => {
        h.db.failNext.push({ table, verb: 'insert', error: full.error });
        expect(await caught(act())).toMatchObject(refusal);
        expect(h.db.emits).toEqual([]);
    });

    it('units added to an armoury line that is already there, and a line folded into its twin, alike', async () => {
        h.db.failNext.push({ table: 'quartermaster_inventory_movements', verb: 'insert', error: full.error });
        expect(await caught(qm.createInventoryItem(ORG, MEMBER, { customName: 'Rifle', locationId: 1, condition: 'pristine', initialQuantity: 5 } as never))).toMatchObject(refusal);
        const line = h.db.tables.quartermaster_inventory[0];
        seed('quartermaster_inventory', [line, { ...line, id: 81 }]);
        seed('quartermaster_issuances', []);
        h.db.rpcAnswer = (name) => (name === 'qm_merge_and_archive' ? full : undefined);
        expect(await caught(qm.removeInventoryItem(ORG, MEMBER, 81))).toMatchObject(refusal);
        expect(h.db.rpcs.map((r) => r.name)).toEqual(['qm_merge_and_archive']);
        expect(h.db.emits).toEqual([]);
    });

    it.each([
        ['a restock', () => wh.adjustWarehouseStock(ORG, 60, rules.STOCK_LINE_MAX + 1, 'restock', MEMBER)],
        ['a loss', () => wh.adjustWarehouseStock(ORG, 60, -rules.STOCK_LINE_MAX - 1, 'loss', MEMBER)],
        ['an armoury count', () => qm.adjustInventoryStock(ORG, MEMBER, { inventoryId: 80, delta: 3_000_000_000, reason: 'adjust' })],
        ['a new armoury line', () => qm.createInventoryItem(ORG, MEMBER, { customName: 'Rifle', initialQuantity: 3_000_000_000 } as never)],
        ['a transfer', () => wh.transferWarehouseStock(ORG, 60, 61, 3_000_000_000, MEMBER)],
        ['part of an armoury line moved', () => qm.transferInventory(ORG, MEMBER, { inventoryId: 80, quantity: 3_000_000_000, toPlaceId: 1 } as never)],
    ])('%s larger than a line is refused in words, 400, before anything is read or written', async (_what, act) => {
        expect(await caught(act())).toMatchObject({ message: 'One change moves at most 1,000,000,000 units.', httpStatus: 400, clientCode: 'STOCK_CHANGE' });
        expect([h.db.calls, h.db.rpcs]).toEqual([[], []]);
    });
});

describe('qm:request_issuance and the issuance writes: the notes, the due-back date and the open asks', () => {
    const askKit = (over: Record<string, unknown>, who = MEMBER) => qm.requestIssuance(ORG, who, { inventoryId: 80, quantity: 1, ...over } as never);

    it.each([
        ['notes past the bound', { notes: 'x'.repeat(rules.QM_ISSUANCE_NOTES_MAX + 1) }, `The notes can be ${rules.QM_ISSUANCE_NOTES_MAX} characters at most.`, 'ISSUANCE_NOTES'],
        ['notes that are not text', { notes: ['x'] }, 'Notes are text.', 'ISSUANCE_NOTES'],
        ['a due-back date that is no date', { dueBackAt: 'next tuesday' }, 'Enter a valid due-back date.', 'ISSUANCE_DUE'],
        ['a due-back date that is a number', { dueBackAt: 1700000000000 }, 'Enter a valid due-back date.', 'ISSUANCE_DUE'],
        ['a due-back date far past any loan', { dueBackAt: '9999-12-31T00:00:00.000Z' }, 'Enter a valid due-back date.', 'ISSUANCE_DUE'],
    ])('an ask with %s is refused in words, 400, before any write', async (_what, over, words, code) => {
        const e = await caught(askKit(over));
        expect(e).toMatchObject({ message: words, httpStatus: 400, clientCode: code });
        expect(writesOn('quartermaster_issuances')).toEqual([]);
    });

    it('an ask within the bounds stores the notes trimmed and the date as the instant it names', async () => {
        await askKit({ notes: '  for Friday  ', dueBackAt: '2026-12-20' });
        const inserted = writesOn('quartermaster_issuances')[0].inserted?.[0];
        expect(inserted).toMatchObject({ notes: 'for Friday', due_back_at: '2026-12-20T00:00:00.000Z' });
    });

    it(`a member holds ${rules.QM_OPEN_ASKS_MAX} requested asks at most; an active issuance does not count`, async () => {
        seed('quartermaster_issuances', [
            ...Array.from({ length: rules.QM_OPEN_ASKS_MAX }, (_, i) => ({ id: 100 + i, organization_id: ORG, inventory_id: 80, issued_to_user_id: MEMBER, requested_by_user_id: MEMBER, quantity: 1, status: 'requested' })),
            { id: 31, organization_id: ORG, inventory_id: 80, issued_to_user_id: MEMBER, requested_by_user_id: MEMBER, quantity: 1, status: 'active' },
        ]);
        const e = await caught(askKit({}));
        expect(e).toMatchObject({ message: qm.QM_ISSUANCE_WORDS.tooMany, httpStatus: 409, clientCode: 'KIT_ASK_OPEN_CAP' });
        expect(writesOn('quartermaster_issuances')).toEqual([]);
        await askKit({}, OTHER_MEMBER);
        expect(writesOn('quartermaster_issuances')).toHaveLength(1);
    });

    it('a count of the open asks that failed refuses in words and writes nothing', async () => {
        h.db.failNext.push({ table: 'quartermaster_issuances', verb: 'select', error: { code: '57014', message: 'canceling statement' } });
        const e = await caught(askKit({}));
        expect(e.message).toBe(qm.QM_ISSUANCE_WORDS.unchecked);
        expect(writesOn('quartermaster_issuances')).toEqual([]);
    });

    it.each([
        ['an issue', () => qm.issueDirect(ORG, 42, { inventoryId: 80, issuedToUserId: MEMBER, quantity: 1, notes: 'x'.repeat(rules.QM_ISSUANCE_NOTES_MAX + 1) })],
        ['an issue with a bad date', () => qm.issueDirect(ORG, 42, { inventoryId: 80, issuedToUserId: MEMBER, quantity: 1, dueBackAt: 'soon' })],
        ['a bulk issue', () => qm.issueDirectBulk(ORG, 42, { issuedToUserId: MEMBER, lines: [{ inventoryId: 80, quantity: 1 }], notes: 'x'.repeat(rules.QM_ISSUANCE_NOTES_MAX + 1) })],
        ['a return', () => qm.returnIssuance(ORG, 42, { issuanceId: 31, returnedQuantity: 1, outcome: 'returned_on_time', notes: 'x'.repeat(rules.QM_ISSUANCE_NOTES_MAX + 1) })],
        ['a bulk return', () => qm.returnIssuanceBulk(ORG, 42, { lines: [{ issuanceId: 31, returnedQuantity: 1, outcome: 'returned_on_time' }], notes: { a: 1 } as never })],
        ['a write-off', () => qm.writeOffIssuance(ORG, 42, { issuanceId: 31, outcome: 'lost', notes: 'x'.repeat(rules.QM_ISSUANCE_NOTES_MAX + 1) })],
        ['an adjustment', () => qm.adjustInventoryStock(ORG, 42, { inventoryId: 80, delta: -1, reason: 'loss', notes: 'x'.repeat(rules.QM_ISSUANCE_NOTES_MAX + 1) })],
    ])('%s past the bounds is refused in words, 400, and no function is called', async (_what, run) => {
        const e = await caught(run());
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.httpStatus).toBe(400);
        expect(h.db.rpcs).toEqual([]);
    });
});

describe('the rules themselves', () => {
    it('dueBackOf takes the date the Issue kit form sends and none for blank', () => {
        expect(rules.dueBackOf(new Date(Date.UTC(2026, 11, 20, 18)).toISOString())).toEqual({ at: '2026-12-20T18:00:00.000Z' });
        expect(rules.dueBackOf('')).toEqual({ at: null });
        expect(rules.dueBackOf(null)).toEqual({ at: null });
        expect(rules.dueBackOf('2026-13-45')).toHaveProperty('problem');
    });
});
