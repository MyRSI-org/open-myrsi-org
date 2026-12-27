// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// Logistics server checks, against the REAL lib/db/quartermaster.ts and its handlers over the row store
// (tests/fixtures/placesFakeDb.ts): a catalogue item a bill of materials names is not deleted; a kit request id is a whole number;
// an item's name and category, and a line's notes, are checked before anything is written; a level goes with the last line of its
// item at a place; every kit signal names what it touched.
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
const { quartermasterActions } = await import('../api/actions/quartermaster');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const QM = 7;

type Refusal = Error & { httpStatus?: number; clientCode?: string };
const refusal = async (p: Promise<unknown>): Promise<Refusal> => {
    try { await p; } catch (e) { return e as Refusal; }
    throw new Error('expected a refusal');
};
const said = (e: Refusal) => [e.httpStatus, e.clientCode, e.message];
const seed = (table: string, rows: Row[]) => { h.db.tables[table] = rows; };
const signals = () => capturedRealtimeSignals().map((s) => [s.event, s.payload]);

beforeEach(() => {
    h.db.reset();
    seed('quartermaster_locations', [
        { id: 1, organization_id: ORG, name: 'Area18', archived_at: null },
        { id: 2, organization_id: ORG, name: 'Lorville', archived_at: null },
    ]);
    seed('quartermaster_catalog', [
        { id: 600, organization_id: ORG, source: 'custom', name: 'Hull plate', category: 'component' },
    ]);
    seed('users', [{ id: 30, organization_id: ORG, name: 'Pilot', deleted_at: null, role_id: 2 }]);
});

describe('a catalogue item a bill of materials names', () => {
    it('is not deleted: refused in words, 409, before the supply asks close or any line is renamed or unlinked', async () => {
        seed('blueprint_materials', [{ id: 1, organization_id: ORG, blueprint_id: 3, qm_catalog_id: 600, platform_commodity_id: null, quantity: 4 }]);
        seed('quartermaster_inventory', [{ id: 80, organization_id: ORG, catalog_id: 600, custom_name: null, location_id: 1, is_archived: false }]);
        const e = await refusal(quartermasterActions['qm:delete_catalog_item']({ organizationId: ORG, catalogId: 600 } as never));
        expect(said(e)).toEqual([409, 'ITEM_IN_BILLS', 'A blueprint uses this item in a bill of materials. Take it off the bill, then delete it.']);
        expect(h.db.writes()).toEqual([]);
        expect(signals()).toEqual([]);
    });

    it('counts the bills of this org: two blueprints say so', async () => {
        seed('blueprint_materials', [
            { id: 1, organization_id: ORG, blueprint_id: 3, qm_catalog_id: 600 },
            { id: 2, organization_id: ORG, blueprint_id: 4, qm_catalog_id: 600 },
        ]);
        const e = await refusal(qm.deleteCatalogItem(ORG, 600));
        expect(e.message).toBe('2 blueprints use this item in a bill of materials. Take it off the bill, then delete it.');
    });
});

describe('a new kit item: its name and category, checked before the write', () => {
    it.each([
        [{ name: '   ', category: 'weapon' }, [400, 'ITEM_NAME', 'Enter a name.']],
        [{ name: 'x'.repeat(101), category: 'weapon' }, [400, 'ITEM_NAME', "The name can be 100 characters at most."]],
        [{ name: 'Rifle', category: 'vehicle' }, [400, 'ITEM_CATEGORY', 'Select a category.']],
        [{ name: 12, category: 'weapon' }, [400, 'ITEM_NAME', 'Enter a name.']],
    ])('%j is refused in words and nothing is written', async (input, words) => {
        const e = await refusal(quartermasterActions['qm:create_catalog_item']({ organizationId: ORG, ...input } as never));
        expect(said(e)).toEqual(words);
        expect(h.db.writes()).toEqual([]);
    });

    it('a name of 100 characters is kept, in this org, and no org is refused before any write', async () => {
        await qm.createCatalogItem(ORG, { name: ` ${'x'.repeat(100)} `, category: 'misc' });
        expect(h.db.writes('quartermaster_catalog')[0].inserted).toEqual([expect.objectContaining({ organization_id: ORG, name: 'x'.repeat(100), category: 'misc', source: 'custom' })]);
        await expect(qm.createCatalogItem('', { name: 'Rifle', category: 'weapon' })).rejects.toThrow('createCatalogItem: organizationId is required');
    });
});

describe("a kit line's notes", () => {
    beforeEach(() => {
        seed('quartermaster_inventory', [{ id: 80, organization_id: ORG, catalog_id: 600, custom_name: null, location_id: 1, condition: 'pristine', is_archived: false, notes: 'Old' }]);
    });

    it.each([
        ['n'.repeat(401), 'The notes can be 400 characters at most.'],
        [12, 'Notes are text.'],
        [{ text: 'x' }, 'Notes are text.'],
    ])('%j is refused 400 in words on Edit line and on Add stock, nothing written', async (notes, words) => {
        expect(said(await refusal(qm.updateInventoryItem(ORG, { id: 80, notes } as never)))).toEqual([400, 'LINE_NOTES', words]);
        expect(said(await refusal(qm.createInventoryItem(ORG, QM, { catalogId: 600, locationId: 2, initialQuantity: 1, notes } as never)))).toEqual([400, 'LINE_NOTES', words]);
        expect(h.db.writes()).toEqual([]);
        expect(h.db.tables.quartermaster_inventory[0].notes).toBe('Old');
    });

    it('400 characters are kept trimmed; blank or null clears them; absent leaves them', async () => {
        await qm.updateInventoryItem(ORG, { id: 80, notes: ` ${'n'.repeat(400)} ` });
        expect(h.db.tables.quartermaster_inventory[0].notes).toBe('n'.repeat(400));
        await qm.updateInventoryItem(ORG, { id: 80, condition: 'used' });
        expect(h.db.tables.quartermaster_inventory[0].notes).toBe('n'.repeat(400));
        await qm.updateInventoryItem(ORG, { id: 80, notes: '   ' });
        expect(h.db.tables.quartermaster_inventory[0].notes).toBeNull();
    });
});

describe('a kit request id is a whole number, landed once', () => {
    beforeEach(() => {
        seed('quartermaster_issuances', [{ id: 12, organization_id: ORG, issued_to_user_id: QM, requested_by_user_id: QM, status: 'requested' }]);
    });

    it.each([['12'], ['12.0'], [12.5], [0], [null], [Number.MAX_SAFE_INTEGER + 1]])('%p is refused 400 at withdraw, decline and chase; nothing moves', async (issuanceId) => {
        const words = [400, 'ISSUANCE_ID', 'Select a kit request.'];
        expect(said(await refusal(quartermasterActions['qm:withdraw_issuance']({ organizationId: ORG, userId: QM, issuanceId } as never)))).toEqual(words);
        expect(said(await refusal(quartermasterActions['qm:decline_issuance']({ organizationId: ORG, userId: QM, issuanceId, reason: 'No stock' } as never)))).toEqual(words);
        expect(h.db.writes()).toEqual([]);
        expect(h.db.tables.quartermaster_issuances[0].status).toBe('requested');
    });

    it('a whole number withdraws that request', async () => {
        expect(await quartermasterActions['qm:withdraw_issuance']({ organizationId: ORG, userId: QM, issuanceId: 12 } as never)).toEqual({ applied: true });
        expect(h.db.tables.quartermaster_issuances[0].status).toBe('declined');
    });
});

describe('a level goes with the last line of its item at a place', () => {
    beforeEach(() => {
        seed('quartermaster_inventory', [
            { id: 80, organization_id: ORG, catalog_id: 600, custom_name: null, location_id: 1, condition: 'pristine', is_archived: false },
            { id: 85, organization_id: ORG, catalog_id: null, custom_name: 'Rope', location_id: 1, condition: 'pristine', is_archived: false },
            { id: 89, organization_id: OTHER, catalog_id: 600, custom_name: null, location_id: 1, condition: 'pristine', is_archived: false },
        ]);
        seed('quartermaster_levels', [
            { id: 1, organization_id: ORG, location_id: 1, catalog_id: 600, custom_name: null, min_level: 5 },
            { id: 2, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Rope', min_level: 2 },
            { id: 3, organization_id: ORG, location_id: 2, catalog_id: 600, custom_name: null, min_level: 1 },
            { id: 9, organization_id: OTHER, location_id: 1, catalog_id: 600, custom_name: null, min_level: 7 },
        ]);
        seed('v_qm_inventory_with_qty', [{ id: 80, quantity_on_hand: 3, quantity_on_issue: 0, quantity_held: 0 }, { id: 85, quantity_on_hand: 1, quantity_on_issue: 0, quantity_held: 0 }]);
        seed('quartermaster_issuances', []);
        h.db.rpcAnswer = (name) => (name === 'qm_merge_and_archive' ? { data: { archived: true, merged: false, movedQuantity: 0, siblingId: null }, error: null } : undefined);
    });
    const levelIds = () => h.db.tables.quartermaster_levels.map((r) => r.id);

    it('Remove of the last line: its level at that place is cleared, the others stay; the signal names the line', async () => {
        await qm.removeInventoryItem(ORG, QM, 80);
        expect(levelIds()).toEqual([2, 3, 9]);
        expect(signals()).toEqual([['qm:inventory_update', { inventoryIds: [80] }]]);
        await qm.removeInventoryItem(ORG, QM, 85);
        expect(levelIds()).toEqual([3, 9]);
    });

    it('Remove while another live line of the item stays at the place (another condition): the level stays', async () => {
        h.db.tables.quartermaster_inventory.push({ id: 81, organization_id: ORG, catalog_id: 600, custom_name: null, location_id: 1, condition: 'damaged', is_archived: false });
        await qm.removeInventoryItem(ORG, QM, 80);
        expect(levelIds()).toEqual([1, 2, 3, 9]);
    });

    it('Remove folded into a twin: the level stays; the signal names both lines', async () => {
        h.db.rpcAnswer = () => ({ data: { archived: true, merged: true, movedQuantity: 3, siblingId: 81 }, error: null });
        await qm.removeInventoryItem(ORG, QM, 80);
        expect(levelIds()).toEqual([1, 2, 3, 9]);
        expect(signals()).toEqual([['qm:inventory_update', { inventoryIds: [80, 81] }]]);
    });

    it('Edit line moving the last line to another place clears the level it left; a move that leaves one behind does not', async () => {
        await qm.updateInventoryItem(ORG, { id: 85, locationId: 2 });
        expect(levelIds()).toEqual([1, 3, 9]);
        h.db.tables.quartermaster_inventory.push({ id: 81, organization_id: ORG, catalog_id: 600, custom_name: null, location_id: 1, condition: 'damaged', is_archived: false });
        await qm.updateInventoryItem(ORG, { id: 80, locationId: 2 });
        expect(levelIds()).toEqual([1, 3, 9]);
    });

    it('Edit line that does not move the line leaves every level', async () => {
        await qm.updateInventoryItem(ORG, { id: 80, condition: 'used', notes: 'Checked' });
        expect(levelIds()).toEqual([1, 2, 3, 9]);
    });
});

describe('every kit signal names what it touched', () => {
    beforeEach(() => {
        seed('quartermaster_inventory', [
            { id: 80, organization_id: ORG, catalog_id: 600, custom_name: null, location_id: 1, condition: 'pristine', is_archived: false },
            { id: 81, organization_id: ORG, catalog_id: null, custom_name: 'Rope', location_id: 1, condition: 'pristine', is_archived: false },
        ]);
        seed('quartermaster_issuances', [
            { id: 50, organization_id: ORG, inventory_id: 80, status: 'active' },
            { id: 51, organization_id: ORG, inventory_id: 81, status: 'active' },
            { id: 52, organization_id: ORG, inventory_id: 81, status: 'requested' },
        ]);
    });

    it('a kit issued in one press names its issuances and its lines', async () => {
        h.db.rpcAnswer = (name) => (name === 'qm_issue_bulk' ? { data: [90, 91], error: null } : undefined);
        await qm.issueDirectBulk(ORG, QM, { issuedToUserId: 30, lines: [{ inventoryId: 80, quantity: 1 }, { inventoryId: 81, quantity: 2 }] });
        expect(signals()).toEqual([['qm:issuance_update', { issuanceIds: [90, 91] }], ['qm:inventory_update', { inventoryIds: [80, 81] }]]);
    });

    it('a return, a return of several and a fulfil name their lines', async () => {
        h.db.rpcAnswer = (name) => ({ qm_return_issuance: { data: 1, error: null }, qm_return_bulk: { data: 2, error: null }, qm_fulfil_issuance: { data: 1, error: null } } as Record<string, { data: unknown; error: null }>)[name];
        await qm.returnIssuance(ORG, QM, { issuanceId: 50, returnedQuantity: 1, outcome: 'returned_on_time' });
        await qm.returnIssuanceBulk(ORG, QM, { lines: [{ issuanceId: 50, returnedQuantity: 1, outcome: 'returned_on_time' }, { issuanceId: 51, returnedQuantity: 1, outcome: 'returned_late' }] });
        await qm.fulfilIssuance(ORG, QM, 52);
        expect(signals()).toEqual([
            ['qm:issuance_update', { issuanceId: 50 }], ['qm:inventory_update', { inventoryId: 80 }],
            ['qm:issuance_update', { issuanceIds: [50, 51] }], ['qm:inventory_update', { inventoryIds: [80, 81] }],
            ['qm:issuance_update', { issuanceId: 52 }], ['qm:inventory_update', { inventoryId: 81 }],
        ]);
    });

    it('a direct issue names its line', async () => {
        h.db.rpcAnswer = (name) => (name === 'qm_issue_direct' ? { data: 93, error: null } : undefined);
        await qm.issueDirect(ORG, QM, { inventoryId: 81, issuedToUserId: 30, quantity: 1 });
        expect(signals()).toEqual([['qm:issuance_update', { issuanceId: 93 }], ['qm:inventory_update', { inventoryId: 81 }]]);
    });
});
