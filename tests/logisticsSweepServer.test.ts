// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// Kit (returned, written off, declined, wiped) and withdrawals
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

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MEMBER = 7;
const PAST = '2026-09-01T00:00:00.000Z';

function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
function issuance(id: number, status: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, inventory_id: 80, issued_to_user_id: MEMBER, quantity: 1, status,
        requested_at: PAST, issued_at: null, due_back_at: null, returned_at: null, decline_reason: null, declined_at: null,
        chase_count: 0, last_chased_at: null, created_at: `2026-09-${String(10 + id % 20).padStart(2, '0')}T00:00:00.000Z`, updated_at: PAST, operation_uuid: null, ...over,
    };
}
function withdrawal(id: string, status: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, stock_id: 5, requested_by_user_id: MEMBER, requester_org_id: null, requester_label: null, requested_quantity: 1,
        approved_quantity: null, reason_category: 'sale', reason_notes: null, status, approved_by_user_id: null, approved_at: null,
        fulfilled_movement_id: null, fulfilled_at: null, denial_reason: null, created_at: PAST, updated_at: PAST, ...over,
    };
}

beforeEach(() => {
    h.db.reset();
    seed('users', [{ id: MEMBER, organization_id: ORG, name: 'M. Sovik', avatar_url: null, created_at: PAST, deleted_at: null, role_id: 2 }]);
    seed('quartermaster_locations', [{ id: 1, organization_id: ORG, name: 'Hangar', archived_at: null }, { id: 2, organization_id: ORG, name: 'Lorville', archived_at: null }]);
    seed('quartermaster_catalog', [
        { id: 500, organization_id: ORG, name: 'P4-AR', category: 'weapon', source: 'custom' },
        { id: 600, organization_id: null, name: 'Platform rifle', category: 'weapon', source: 'platform' },
        { id: 700, organization_id: OTHER, name: 'Theirs', category: 'weapon', source: 'custom' },
    ]);
    seed('quartermaster_inventory', [
        { id: 80, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'pristine', notes: null },
    ]);
    seed('warehouse_catalog', [{ id: 3, organization_id: ORG, name: 'Agricium', category: 'refined', quality_label: null, unit: 'SCU' }]);
    seed('warehouse_stock', [{ id: 5, organization_id: ORG, catalog_id: 3, location_id: 1 }]);
    seed('v_warehouse_stock_with_qty', [{ id: 5, organization_id: ORG, quantity_on_hand: 40 }]);
});

// ---------------------------------------------------------------------------
describe("History's reads take status 'closed'", () => {
    it('kit: only the four statuses an issue ends in, and the cap counts closed rows alone', async () => {
        seed('quartermaster_issuances', [
            issuance(1, 'requested'), issuance(2, 'active'), issuance(3, 'returned'), issuance(4, 'written_off'),
            issuance(5, 'declined'), issuance(6, 'wiped'), issuance(7, 'active'), issuance(8, 'returned', { organization_id: OTHER }),
        ]);
        const closed = await qm.listIssuances(ORG, { status: 'closed', limit: 10 });
        expect(closed.map((i) => i.status).sort()).toEqual(['declined', 'returned', 'wiped', 'written_off']);
        // The newest two closed rows, not the newest two rows (the open ones are newer).
        const two = await qm.listIssuances(ORG, { status: 'closed', limit: 2 });
        expect(two.map((i) => i.id)).toEqual([6, 5]);
    });

    it('withdrawals: only fulfilled, denied and cancelled', async () => {
        seed('warehouse_requests', [
            withdrawal('a', 'pending'), withdrawal('b', 'approved'), withdrawal('c', 'fulfilled'), withdrawal('d', 'denied'),
            withdrawal('e', 'cancelled'), withdrawal('f', 'fulfilled', { organization_id: OTHER }),
        ]);
        const closed = await wh.listWithdrawalRequests(ORG, { status: 'closed', limit: 200 }, null);
        expect(closed.map((r) => r.status).sort()).toEqual(['cancelled', 'denied', 'fulfilled']);
    });
});

// ---------------------------------------------------------------------------
describe('updateCatalogItem, the Catalogue Edit\'s write', () => {
    const caught = async (p: Promise<unknown>): Promise<Error & { clientCode?: string; httpStatus?: number }> => {
        try { await p; } catch (e) { return e as Error; }
        throw new Error('expected a refusal');
    };

    it('writes only the column sent, on the org\'s own row', async () => {
        const out = await qm.updateCatalogItem(ORG, { id: 500, name: '  P4-AR Mk2  ' });
        expect(out.name).toBe('P4-AR Mk2');
        const [w] = h.db.writes('quartermaster_catalog');
        expect(Object.keys(w.patch ?? {}).sort()).toEqual(['name', 'updated_at']);
        expect(h.db.tables.quartermaster_catalog.find((c) => c.id === 500)?.category).toBe('weapon');
    });

    it('an empty or over-long name is refused in words, 400, before anything is written', async () => {
        for (const name of ['   ', 'x'.repeat(101)]) {
            const e = await caught(qm.updateCatalogItem(ORG, { id: 500, name }));
            expect(e.httpStatus).toBe(400);
            expect(e.message).toMatch(/^(Name the item\.|An item's name is 100 characters at most\.)$/);
        }
        expect(h.db.writes('quartermaster_catalog')).toEqual([]);
        expect((await qm.updateCatalogItem(ORG, { id: 500, name: 'x'.repeat(100) })).name).toHaveLength(100);
    });

    it("a platform row, another org's row or none is the one 404, and nothing changes", async () => {
        for (const id of [600, 700, 999]) {
            const e = await caught(qm.updateCatalogItem(ORG, { id, name: 'Renamed' }));
            expect([e.httpStatus, e.clientCode]).toEqual([404, 'RECORD_GONE']);
        }
        expect(h.db.tables.quartermaster_catalog.map((c) => c.name)).toEqual(['P4-AR', 'Platform rifle', 'Theirs']);
    });
});

// ---------------------------------------------------------------------------
describe("updateInventoryItem, the armoury's Edit line", () => {
    const caught = async (p: Promise<unknown>): Promise<Error & { clientCode?: string; httpStatus?: number }> => {
        try { await p; } catch (e) { return e as Error; }
        throw new Error('expected a refusal');
    };
    const line = (id: number, over: Row = {}): Row => ({
        id, organization_id: ORG, location_id: 1, catalog_id: 500, custom_name: null, is_archived: false, condition: 'pristine', notes: null, ...over,
    });

    it('a move, a regrade or a rename onto a live line of the same item, place and condition is refused in words, nothing written', async () => {
        seed('quartermaster_inventory', [
            line(80),
            line(81, { location_id: 2 }),
            line(82, { condition: 'used' }),
            line(90, { catalog_id: null, custom_name: 'Old crate' }),
            line(91, { catalog_id: null, custom_name: 'Crate' }),
        ]);
        for (const edit of [{ id: 80, locationId: 2 }, { id: 82, condition: 'pristine' as const }, { id: 90, customName: ' Crate ' }]) {
            const e = await caught(qm.updateInventoryItem(ORG, edit));
            expect([e.httpStatus, e.clientCode], JSON.stringify(edit)).toEqual([409, 'LINE_EXISTS']);
            expect(e.message).toBe('That place already has a line of this item in that condition. Count the stock into that line, then remove this one.');
        }
        expect(h.db.writes('quartermaster_inventory')).toEqual([]);
    });

    it('a move where no live line matches writes the line in place (an archived twin is no card)', async () => {
        seed('quartermaster_inventory', [line(80), line(81, { location_id: 2, is_archived: true })]);
        await qm.updateInventoryItem(ORG, { id: 80, locationId: 2, condition: 'used', notes: '  Moved for the op  ' });
        const row = h.db.tables.quartermaster_inventory.find((r) => r.id === 80);
        expect([row?.location_id, row?.condition, row?.notes]).toEqual([2, 'used', 'Moved for the op']);
        const [w] = h.db.writes('quartermaster_inventory');
        expect(Object.keys(w.patch ?? {}).sort()).toEqual(['condition', 'location_id', 'notes', 'updated_at']);
    });

    it('A move takes the turn of the line it lands on (the same as any other writer of that line); busy, it refuses and writes nothing', async () => {
        seed('quartermaster_inventory', [line(80), line(83, { location_id: 2, condition: 'used' })]);
        h.db.leaseBusy = true;
        const e = await caught(qm.updateInventoryItem(ORG, { id: 80, locationId: 2 }));
        expect([e.httpStatus, e.clientCode, e.message]).toEqual([409, 'LINE_BUSY', 'That line is being changed just now. Try again.']);
        expect(h.db.writes('quartermaster_inventory')).toEqual([]);
        // An edit that moves nothing (the notes) waits on nobody.
        await qm.updateInventoryItem(ORG, { id: 80, notes: 'Kept here' });
        expect(h.db.writes('quartermaster_inventory')).toHaveLength(1);
        h.db.leaseBusy = false;
        h.db.leases.length = 0;
        // A move to place 2 and a regrade at place 2 land on one line: one turn between them.
        await qm.updateInventoryItem(ORG, { id: 83, condition: 'pristine' });
        seed('quartermaster_inventory', [line(80)]);
        await qm.updateInventoryItem(ORG, { id: 80, locationId: 2 });
        expect(h.db.leases).toHaveLength(2);
        expect(h.db.leases[0]).toBe(h.db.leases[1]);
        expect(h.db.leases[0]).toMatch(new RegExp(`^qm-line:${ORG}:[0-9a-f]{32}$`));
    });

    it('A supply received takes the turn of the line it lands on; busy, nothing is made or moved', async () => {
        h.db.leaseBusy = true;
        const e = await caught(qm.addSupplyToInventory(ORG, MEMBER, { catalogId: 500, locationId: 2, quantity: 3 }));
        expect([e.httpStatus, e.clientCode]).toEqual([409, 'LINE_BUSY']);
        expect(h.db.writes('quartermaster_inventory')).toEqual([]);
        expect(h.db.writes('quartermaster_inventory_movements')).toEqual([]);
        h.db.leaseBusy = false;
        h.db.leases.length = 0;
        await qm.addSupplyToInventory(ORG, MEMBER, { catalogId: 500, locationId: 2, quantity: 3 });
        expect(h.db.writes('quartermaster_inventory')).toHaveLength(1);
        expect(h.db.leases).toHaveLength(1);
    });

    it("a custom line's name is required; a catalogue line takes the item's name", async () => {
        seed('quartermaster_inventory', [line(80), line(90, { catalog_id: null, custom_name: 'Old crate' })]);
        expect((await caught(qm.updateInventoryItem(ORG, { id: 90, customName: '  ' }))).message).toBe('Name the line.');
        expect((await caught(qm.updateInventoryItem(ORG, { id: 80, customName: 'Renamed' }))).clientCode).toBe('LINE_NAME');
        expect(h.db.writes('quartermaster_inventory')).toEqual([]);
        await qm.updateInventoryItem(ORG, { id: 90, customName: 'Salvage crate' });
        expect(h.db.tables.quartermaster_inventory.find((r) => r.id === 90)?.custom_name).toBe('Salvage crate');
    });

    // A kit level is keyed on its place and the typed name, and logistics_short counts live lines of that name. A rename that left
    // the level on the old name drew "Medpen, Hangar: 0 of 20" on Below level for good, with no armoury row to clear it.
    describe('a renamed custom line and its kept level', () => {
        const level = (id: number, over: Row = {}): Row => ({
            id, organization_id: ORG, location_id: 1, catalog_id: null, custom_name: 'Medpen', min_level: 20, set_by_id: MEMBER, set_at: PAST, ...over,
        });
        const levels = () => h.db.tables.quartermaster_levels.map((r) => [r.id, r.organization_id === ORG ? 'ours' : 'theirs', r.location_id, r.custom_name, r.min_level, r.set_at]);

        it('goes with the new name when no other live line of the old name stays at the place; no other level moves', async () => {
            seed('quartermaster_inventory', [
                line(90, { catalog_id: null, custom_name: 'Medpen' }),
                line(91, { catalog_id: null, custom_name: 'Medpen', location_id: 2 }),
                line(92, { catalog_id: null, custom_name: 'Medpen', condition: 'used', is_archived: true }),
            ]);
            seed('quartermaster_levels', [level(300), level(301, { location_id: 2 }), level(302, { organization_id: OTHER })]);
            await qm.updateInventoryItem(ORG, { id: 90, customName: ' Med pen ' });
            expect(h.db.tables.quartermaster_inventory.find((r) => r.id === 90)?.custom_name).toBe('Med pen');
            expect(levels()).toEqual([
                [300, 'ours', 1, 'Med pen', 20, PAST],
                [301, 'ours', 2, 'Medpen', 20, PAST],
                [302, 'theirs', 1, 'Medpen', 20, PAST],
            ]);
        });

        it('stays with the old name while another live line of it stays at the place', async () => {
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' }), line(93, { catalog_id: null, custom_name: 'Medpen', condition: 'used' })]);
            seed('quartermaster_levels', [level(300)]);
            await qm.updateInventoryItem(ORG, { id: 90, customName: 'Med pen' });
            expect(h.db.tables.quartermaster_inventory.find((r) => r.id === 90)?.custom_name).toBe('Med pen');
            expect(levels()).toEqual([[300, 'ours', 1, 'Medpen', 20, PAST]]);
        });

        it('renamed and moved at once, the last line leaving its place takes the level with it (logi-1206); another line staying keeps it, renamed', async () => {
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' })]);
            seed('quartermaster_levels', [level(300)]);
            await qm.updateInventoryItem(ORG, { id: 90, customName: 'Med pen', locationId: 2 });
            expect(levels()).toEqual([]);
            // A line of the new name staying at the place keeps the carried level there.
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' }), line(95, { catalog_id: null, custom_name: 'Med pen', condition: 'damaged' })]);
            seed('quartermaster_levels', [level(300)]);
            await qm.updateInventoryItem(ORG, { id: 90, customName: 'Med pen', locationId: 2 });
            expect(levels()).toEqual([[300, 'ours', 1, 'Med pen', 20, PAST]]);
        });

        it('an archived line, a notes-only edit or the same name moves no level', async () => {
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' }), line(94, { catalog_id: null, custom_name: 'Medpen', location_id: 2, is_archived: true })]);
            seed('quartermaster_levels', [level(300), level(301, { location_id: 2 })]);
            await qm.updateInventoryItem(ORG, { id: 94, customName: 'Med pen' });
            await qm.updateInventoryItem(ORG, { id: 90, notes: 'Shelf 3' });
            await qm.updateInventoryItem(ORG, { id: 90, customName: 'Medpen' });
            expect(h.db.writes('quartermaster_levels')).toEqual([]);
        });

        it('the new name already keeping a level at the place is refused in words, 409, nothing written', async () => {
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' })]);
            seed('quartermaster_levels', [level(300), level(303, { custom_name: 'Med pen', min_level: 5 })]);
            const e = await caught(qm.updateInventoryItem(ORG, { id: 90, customName: 'Med pen' }));
            expect([e.httpStatus, e.clientCode, e.message]).toEqual([409, 'LEVEL_EXISTS', "That name already has a level kept at this place. Clear this item's level, then rename the line."]);
            expect([h.db.writes('quartermaster_inventory'), h.db.writes('quartermaster_levels')]).toEqual([[], []]);
        });

        it('a level of the new name set a moment before the carry (23505) is the same refusal, and the line is not written', async () => {
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' })]);
            seed('quartermaster_levels', [level(300)]);
            h.db.failNext.push({ table: 'quartermaster_levels', verb: 'update', error: { code: '23505', message: 'duplicate key' } });
            const e = await caught(qm.updateInventoryItem(ORG, { id: 90, customName: 'Med pen' }));
            expect([e.httpStatus, e.clientCode]).toEqual([409, 'LEVEL_EXISTS']);
            expect(h.db.writes('quartermaster_inventory')).toEqual([]);
            expect(h.db.tables.quartermaster_inventory.find((r) => r.id === 90)?.custom_name).toBe('Medpen');
        });

        it('a line write that fails after the carry puts the level back on the old name', async () => {
            seed('quartermaster_inventory', [line(90, { catalog_id: null, custom_name: 'Medpen' })]);
            seed('quartermaster_levels', [level(300)]);
            h.db.failNext.push({ table: 'quartermaster_inventory', verb: 'update', error: { message: 'boom' } });
            await expect(qm.updateInventoryItem(ORG, { id: 90, customName: 'Med pen' })).rejects.toThrow('Failed to update inventory item');
            expect(levels()).toEqual([[300, 'ours', 1, 'Medpen', 20, PAST]]);
            expect(h.db.tables.quartermaster_inventory.find((r) => r.id === 90)?.custom_name).toBe('Medpen');
        });
    });

    it("another org's line, or none, is the one 404 with nothing written", async () => {
        seed('quartermaster_inventory', [line(80, { organization_id: OTHER })]);
        for (const id of [80, 999]) {
            const e = await caught(qm.updateInventoryItem(ORG, { id, notes: 'x' }));
            expect([e.httpStatus, e.clientCode]).toEqual([404, 'RECORD_GONE']);
        }
        expect(h.db.writes('quartermaster_inventory')).toEqual([]);
    });
});
