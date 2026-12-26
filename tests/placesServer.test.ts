import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// The org's places: the data layer (lib/db/places.ts).
// =============================================================================
// Places belong to the org, not to a store module. These tests drive the REAL lib/db code
// against a row-store fake of the service client (tests/fixtures/placesFakeDb.ts):
//   - create / update validate every field server-side and write only an allowlist;
//   - a parent must be in the org (SecurityDenial), live, and never make a loop;
//   - a pin must point at a catalogue location a member could pick (not internal / hidden);
//   - the list is ACTIVE places unless archived ones are asked for; each place carries its usage
//     ONLY when that is asked for — computed in batched scans, org-scoped, never per place;
//   - every write says so on the STAFF channel (`places_update`) and on `qm:location_update`;
//   - every entry point refuses a missing org before it builds a query.
// Archive / restore and the writers that refuse an archived place: tests/placesArchive.test.ts.

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const places = await import('../lib/db/places');
const qm = await import('../lib/db/quartermaster');
const { SecurityDenial } = await import('../lib/errors');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const T = '2026-09-01T00:00:00Z';

function place(id: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, name: `Place ${id}`, type: 'custom', parent_id: null, description: null,
        sort_order: 0, created_at: T, updated_at: T, platform_location_id: null, archived_at: null, archived_by_id: null,
        ...over,
    };
}
function seed(table: string, rows: Row[]) { h.db.tables[table] = rows; }
const selectsOn = (table: string) => h.db.calls.filter(c => c.table === table && c.verb === 'select');

beforeEach(() => {
    h.db.reset();
    seed('platform_locations', [
        { id: 500, name: 'Area18', path: 'Stanton > ArcCorp > Area18', is_internal: false, is_hidden: false, star_system_id: 1 },
        { id: 501, name: 'ArcCorp orbit', path: 'Stanton > ArcCorp orbit', is_internal: true, is_hidden: false, star_system_id: 1 },
        { id: 502, name: 'Hidden', path: 'Stanton > Hidden', is_internal: false, is_hidden: true, star_system_id: 1 },
    ]);
});

// ---------------------------------------------------------------------------
describe('createPlace', () => {
    it('writes a trimmed name, the default type and exactly the allowlisted columns', async () => {
        const created = await places.createPlace(ORG, { name: '  Hangar 3  ' });
        expect(created.name).toBe('Hangar 3');
        expect(created.type).toBe('custom');
        expect(created.archivedAt).toBeNull();
        const inserts = h.db.writes('quartermaster_locations');
        expect(inserts).toHaveLength(1);
        expect(Object.keys(inserts[0].inserted?.[0] ?? {}).sort()).toEqual(
            ['description', 'name', 'organization_id', 'parent_id', 'platform_location_id', 'sort_order', 'type', 'user_ship_id'].sort(),
        );
        expect(inserts[0].inserted?.[0]).toMatchObject({ organization_id: ORG, name: 'Hangar 3', sort_order: 0, parent_id: null });
    });

    it.each([
        [{ name: '   ' }, /Give the place a name/],
        [{ name: 'x'.repeat(81) }, /80 characters/],
        [{ name: 'Bad\u0000name' }, /can't be saved/],
        [{ name: 'Two\nlines' }, /can't be saved/],
        [{ name: 'Ok', description: 'd'.repeat(401) }, /400 characters/],
        [{ name: 'Ok', description: 42 }, /must be text/],
        [{ name: 'Ok', type: 'bunker' }, /hangar, ship, station or custom/],
        [{ name: 'Ok', sortOrder: 1.5 }, /whole number/],
        [{ name: 'Ok', parentId: 'abc' }, /parent place/],
        [{ name: 'Ok', platformLocationId: -3 }, /from the list/],
    ])('refuses %j and writes nothing', async (input, message) => {
        await expect(places.createPlace(ORG, input)).rejects.toThrow(message);
        expect(h.db.writes()).toEqual([]);
    });

    it('accepts an 80-character name and a 400-character description (the caps are inclusive)', async () => {
        const created = await places.createPlace(ORG, { name: 'n'.repeat(80), description: 'd'.repeat(400) });
        expect(created.name).toHaveLength(80);
        expect(created.description).toHaveLength(400);
    });

    it('refuses a parent in another org with a SecurityDenial, and writes nothing', async () => {
        seed('quartermaster_locations', [place(7, { organization_id: OTHER })]);
        const err = await places.createPlace(ORG, { name: 'Child', parentId: 7 }).catch(e => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toMatch(/does not belong to this organization/);
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses an ARCHIVED parent in words (a plain Error, not an authorization event)', async () => {
        seed('quartermaster_locations', [place(7, { name: 'Old Hangar', archived_at: T })]);
        const err = await places.createPlace(ORG, { name: 'Child', parentId: 7 }).catch(e => e);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe('Old Hangar is archived. Pick another parent.');
        expect(h.db.writes()).toEqual([]);
    });

    it('accepts a live parent in the org', async () => {
        seed('quartermaster_locations', [place(7)]);
        const created = await places.createPlace(ORG, { name: 'Child', parentId: 7, type: 'station' });
        expect(created.parentId).toBe(7);
        expect(created.type).toBe('station');
    });

    it.each([501, 502, 999])('refuses a pin to catalogue location %i (internal, hidden or missing)', async (pin) => {
        await expect(places.createPlace(ORG, { name: 'Pinned', platformLocationId: pin })).rejects.toThrow('Pick a location from the list.');
        expect(h.db.writes()).toEqual([]);
    });

    it('stores a pin to a pickable location and hands back its path', async () => {
        const created = await places.createPlace(ORG, { name: 'My pad', platformLocationId: 500 });
        expect(created.platformLocationId).toBe(500);
        expect(created.platformPath).toBe('Stanton > ArcCorp > Area18');
        expect(created.name).toBe('My pad');
    });

    it('announces the new place on the STAFF channel, id only, and on qm:location_update', async () => {
        const created = await places.createPlace(ORG, { name: 'Hangar' });
        expect(h.db.emits).toEqual(expect.arrayContaining([
            { channel: `db-staff-${ORG}`, event: 'places_update', payload: { placeId: created.id } },
            { channel: `db-staff-${ORG}`, event: 'qm:location_update', payload: { locationId: created.id } },
        ]));
    });
});

// ---------------------------------------------------------------------------
describe('updatePlace', () => {
    beforeEach(() => {
        seed('quartermaster_locations', [
            place(1, { name: 'Hangar 1' }),
            place(2, { name: 'Bay', parent_id: 1 }),
            place(3, { name: 'Gone', archived_at: T }),
            place(4, { name: 'Under gone', parent_id: 3 }),
            place(9, { organization_id: OTHER, name: 'Theirs' }),
        ]);
    });

    it('refuses a place in another org with a SecurityDenial, and updates nothing', async () => {
        const err = await places.updatePlace(ORG, { placeId: 9, name: 'Mine now' }).catch(e => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes()).toEqual([]);
    });

    it('writes only allowlisted columns — an injected organization_id / archived_at never lands', async () => {
        const hostile = { placeId: 1, name: 'Renamed', organization_id: OTHER, archived_at: T, archived_by_id: 99, id: 77 } as unknown as Parameters<typeof places.updatePlace>[1];
        await places.updatePlace(ORG, hostile);
        const [upd] = h.db.writes('quartermaster_locations');
        expect(Object.keys(upd.patch ?? {}).sort()).toEqual(['name', 'updated_at']);
        expect(upd.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: 1 },
            { op: 'eq', col: 'organization_id', val: ORG },
        ]));
        expect(h.db.tables.quartermaster_locations.find(r => r.id === 1)).toMatchObject({ organization_id: ORG, archived_at: null, name: 'Renamed' });
    });

    it('refuses a place as its own parent', async () => {
        await expect(places.updatePlace(ORG, { placeId: 1, parentId: 1 })).rejects.toThrow("A place can't sit inside itself.");
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses a move that would make a loop (a place under its own child)', async () => {
        await expect(places.updatePlace(ORG, { placeId: 1, parentId: 2 })).rejects.toThrow('That would put the place inside itself.');
        expect(h.db.writes()).toEqual([]);
    });

    it('refuses a move under an archived place', async () => {
        await expect(places.updatePlace(ORG, { placeId: 1, parentId: 3 })).rejects.toThrow('Gone is archived. Pick another parent.');
        expect(h.db.writes()).toEqual([]);
    });

    it('lets a rename through when the client re-sends the archived parent the place already has', async () => {
        const updated = await places.updatePlace(ORG, { placeId: 4, name: 'Renamed', parentId: 3 });
        expect(updated.name).toBe('Renamed');
        const [upd] = h.db.writes('quartermaster_locations');
        expect(upd.patch).not.toHaveProperty('parent_id');
    });

    it('clears a parent and a pin with null', async () => {
        h.db.tables.quartermaster_locations[1].platform_location_id = 500;
        await places.updatePlace(ORG, { placeId: 2, parentId: null, platformLocationId: null });
        const [upd] = h.db.writes('quartermaster_locations');
        expect(upd.patch).toMatchObject({ parent_id: null, platform_location_id: null });
    });

    it('refuses a new pin to a hidden catalogue location', async () => {
        await expect(places.updatePlace(ORG, { placeId: 1, platformLocationId: 502 })).rejects.toThrow('Pick a location from the list.');
        expect(h.db.writes()).toEqual([]);
    });

    it('announces the change', async () => {
        await places.updatePlace(ORG, { placeId: 1, description: 'North pad' });
        expect(h.db.emits.map(e => e.event)).toEqual(['places_update', 'qm:location_update']);
        expect(h.db.emits[0].payload).toEqual({ placeId: 1 });
    });
});

// ---------------------------------------------------------------------------
describe('listPlaces — active by default, usage only on request, batched and org-scoped', () => {
    beforeEach(() => {
        seed('quartermaster_locations', [
            place(1, { name: 'Alpha', sort_order: 2 }),
            place(2, { name: 'Bravo', sort_order: 1 }),
            place(3, { name: 'Charlie', sort_order: 1 }),
            place(4, { name: 'Archived', archived_at: T }),
            place(9, { organization_id: OTHER, name: 'Theirs' }),
        ]);
        // Warehouse stock (the view carries the computed quantities).
        seed('v_warehouse_stock_with_qty', [
            { id: 11, organization_id: ORG, location_id: 1, quantity_on_hand: 5, quantity_reserved: 0 },
            { id: 12, organization_id: ORG, location_id: 1, quantity_on_hand: 0, quantity_reserved: 0 },   // empty: free
            { id: 13, organization_id: ORG, location_id: 1, quantity_on_hand: 0, quantity_reserved: 2 },   // reserved: in use
            { id: 14, organization_id: ORG, location_id: 2, quantity_on_hand: -1, quantity_reserved: 0 },  // negative: in use
            { id: 19, organization_id: OTHER, location_id: 1, quantity_on_hand: 50, quantity_reserved: 0 }, // another org's
        ]);
        seed('warehouse_stock', [
            { id: 11, organization_id: ORG, location_id: 1 }, { id: 12, organization_id: ORG, location_id: 1 },
            { id: 13, organization_id: ORG, location_id: 1 }, { id: 14, organization_id: ORG, location_id: 2 },
            { id: 19, organization_id: OTHER, location_id: 1 },
        ]);
        seed('warehouse_requests', [
            { id: 'r1', organization_id: ORG, stock_id: 13, status: 'pending' },
            { id: 'r2', organization_id: ORG, stock_id: 11, status: 'fulfilled' },
            { id: 'r3', organization_id: ORG, stock_id: 14, status: 'approved' },
            { id: 'r9', organization_id: OTHER, stock_id: 19, status: 'pending' },
        ]);
        seed('logistics_supply_asks', [
            // First by id: a read that took closed asks would count this one inside the open window.
            { id: 'a0', organization_id: ORG, location_id: 1, warehouse_stock_id: null, status: 'closed' },
            { id: 'a1', organization_id: ORG, location_id: 1, warehouse_stock_id: null, status: 'open' },
            { id: 'a2', organization_id: ORG, location_id: null, warehouse_stock_id: 14, status: 'open' },
            { id: 'a9', organization_id: OTHER, location_id: 1, warehouse_stock_id: null, status: 'open' },
        ]);
        seed('quartermaster_inventory', [
            { id: 21, organization_id: ORG, location_id: 1, is_archived: false },  // +3: in use
            { id: 22, organization_id: ORG, location_id: 1, is_archived: false },  // +2 -2: empty
            { id: 23, organization_id: ORG, location_id: 1, is_archived: true },   // archived line: never counted
            { id: 24, organization_id: ORG, location_id: 2, is_archived: false },  // -1: in use
            { id: 25, organization_id: ORG, location_id: null, is_archived: false },
            { id: 29, organization_id: OTHER, location_id: 1, is_archived: false },
        ]);
        seed('quartermaster_inventory_movements', [
            { id: 'm1', organization_id: ORG, inventory_id: 21, delta: 3 },
            { id: 'm2', organization_id: ORG, inventory_id: 22, delta: 2 },
            { id: 'm3', organization_id: ORG, inventory_id: 22, delta: -2 },
            { id: 'm4', organization_id: ORG, inventory_id: 23, delta: 4 },
            { id: 'm5', organization_id: ORG, inventory_id: 24, delta: -1 },
            { id: 'm9', organization_id: OTHER, inventory_id: 29, delta: 9 },
        ]);
        seed('quartermaster_issuances', [
            { id: 31, organization_id: ORG, inventory_id: 22, status: 'active' },
            { id: 32, organization_id: ORG, inventory_id: 21, status: 'returned' },
            { id: 33, organization_id: ORG, inventory_id: 23, status: 'requested' },
            { id: 39, organization_id: OTHER, inventory_id: 29, status: 'active' },
        ]);
    });

    it('returns the org\'s active places in its order, never another org\'s', async () => {
        const list = await places.listPlaces(ORG);
        expect(list.map(p => p.name)).toEqual(['Bravo', 'Charlie', 'Alpha']);
    });

    it('without includeUsage the rows carry NO usage and no usage table is read', async () => {
        const list = await places.listPlaces(ORG, { includeArchived: true });
        expect(list).toHaveLength(4);
        for (const p of list) expect(p).not.toHaveProperty('usage');
        expect(new Set(h.db.calls.map(c => c.table))).toEqual(new Set(['quartermaster_locations']));
    });

    it('adds archived places only when asked', async () => {
        const list = await places.listPlaces(ORG, { includeArchived: true });
        expect(list.map(p => p.name)).toContain('Archived');
        expect(list.find(p => p.name === 'Archived')?.archivedAt).toBe(T);
        expect(await places.countArchivedPlaces(ORG)).toBe(1);
    });

    it('counts what sits at each place — by quantity, never by row', async () => {
        const byName = Object.fromEntries((await places.listPlaces(ORG, { includeUsage: true })).map(p => [p.name, p.usage]));
        expect(byName.Alpha).toEqual({ stockRows: 2, openRequests: 1, qmItems: 1, openIssuances: 2, openKitAsks: 1, openStockAsks: 0 });
        expect(byName.Bravo).toEqual({ stockRows: 1, openRequests: 1, qmItems: 1, openIssuances: 0, openKitAsks: 0, openStockAsks: 1 });
        expect(byName.Charlie).toEqual({ stockRows: 0, openRequests: 0, qmItems: 0, openIssuances: 0, openKitAsks: 0, openStockAsks: 0 });
    });

    it('scans in batches, every read scoped to the org — never a query per place', async () => {
        await places.listPlaces(ORG, { includeUsage: true });
        const reads = h.db.calls.filter(c => c.verb === 'select');
        for (const r of reads) {
            expect(r.preds, `${r.table} read without the org filter`).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        }
        // One head count + one page per kind (stock, requests, lines, issuances), one movement chunk.
        expect(selectsOn('v_warehouse_stock_with_qty')).toHaveLength(2);
        expect(selectsOn('quartermaster_inventory_movements')).toHaveLength(2);
        expect(reads.every(r => !r.preds.some(p => p.col === 'location_id' && p.op === 'eq'))).toBe(true);
    });

    it('pages past a single response: 1,200 holding stock lines at one place are all counted', async () => {
        seed('v_warehouse_stock_with_qty', Array.from({ length: 1200 }, (_, i) => (
            { id: 1000 + i, organization_id: ORG, location_id: 3, quantity_on_hand: 1, quantity_reserved: 0 }
        )));
        const charlie = (await places.listPlaces(ORG, { includeUsage: true })).find(p => p.name === 'Charlie');
        expect(charlie?.usage?.stockRows).toBe(1200);
    });

    it('the pickers read active places only; the by-id detail still returns an archived one', async () => {
        const pickers = await qm.listQmLocations(ORG);
        expect(pickers.map(p => p.id)).toEqual([2, 3, 1]);
        const detail = await qm.getQmLocation(ORG, 4);
        expect(detail?.archivedAt).toBe(T);
        expect(await qm.getQmLocation(ORG, 9)).toBeNull();
        const pickerRead = selectsOn('quartermaster_locations')[0];
        expect(pickerRead.preds).toContainEqual({ op: 'is', col: 'archived_at', val: null });
    });
});

// ---------------------------------------------------------------------------
describe('every entry point fails CLOSED on a missing org, before any query', () => {
    const none = undefined as unknown as string;
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['listPlaces', () => places.listPlaces(none)],
        ['listActivePlaces', () => places.listActivePlaces(none)],
        ['countArchivedPlaces', () => places.countArchivedPlaces(none)],
        ['getPlace', () => places.getPlace(none, 1)],
        ['createPlace', () => places.createPlace(none, { name: 'X' })],
        ['updatePlace', () => places.updatePlace(none, { placeId: 1, name: 'X' })],
        ['archivePlace', () => places.archivePlace(none, 1, 5)],
        ['restorePlace', () => places.restorePlace(none, 1)],
        ['assertPlaceLive', () => places.assertPlaceLive(none, 1)],
        ['listQmLocations', () => qm.listQmLocations(none)],
    ];
    it.each(cases)('%s', async (name, call) => {
        await expect(call()).rejects.toThrow(`${name === 'listQmLocations' ? 'listActivePlaces' : name}: organizationId is required`);
        expect(h.db.calls).toEqual([]);
    });
});
