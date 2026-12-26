// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// fleet_diagram_reading, fleet_command_diagram, fleet_berth_diagram and fleet_op_orbat
// (lib/db/fleetDiagramReads.ts).
// =============================================================================
// The chain of command is read from fleet_groups live (a placement moved in Setup moves the tile; a read writes no
// diagram row); a ship sits under its own placement, an empty slot under its element's command group, with every group
// above so the chain reads; a member's Private hull is under nothing, counted, never named; the diagram inside a
// reading is readDiagram's own answer (the same projections, the same ONE 404, an operation's fields only for a FULL
// read); the berth map never holds a private hull; the ORBAT read answers only for an operation the reader reads in
// full. Against the constraint-true fleet fake.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    hook: { staleNode: null as string | null, staleAt: null as { col: number; row: number } | null },
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { diagramExt } = await import('./fixtures/fleetDiagramWorld');
    h.db = makeFleetDb(diagramExt(h.hook));
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));

const W = await import('./fixtures/fleetDiagramWorld');
const { ORG, OTHER, OP, OP_SECRET, OP_DRAFT, M, HULL, A, GROUP, BERTH, PRIVATE_WORDS } = W;
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');
const R = await import('../lib/db/fleetDiagramReads');
const { readGroups } = await import('../lib/db/fleetReads');

const N = (n: number) => `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ELEMENT = 'e1000000-0000-4000-8000-000000000001';
const READERS = [A.owner, A.peer, A.officer, A.admin];
type Ok<T> = Extract<T, { status: 'ok' }>;
const placesOf = (v: Awaited<ReturnType<typeof R.readDiagramReading>>) => v!.places as Ok<NonNullable<typeof v>['places']>;
const diagramWrites = () => h.db.writes().filter((c) => c.table.startsWith('fleet_diagram'));

/**
 * A diagram drawn as rows: MERCY (shared, placed in Medical), ALBATROSS (shared, in no group, at Hangar A), WORKHORSE
 * (shared, nowhere), GHOST (the owner's Private, placed in Medical and at Hangar A), an empty slot in the ALPHA group
 * (linked to Medical) and a loose empty slot.
 */
async function board(opts: { ghost?: boolean } = {}): Promise<string> {
    const id = (await D.createDiagram({ organizationId: ORG, actor: A.officer, name: 'Rescue plan', kind: 'formation', from: 'blank' })).diagramId;
    h.db.tables.fleet_diagram_elements.push({ id: ELEMENT, organization_id: ORG, diagram_id: id, name: 'ALPHA', purpose: 'Search', col: 0, row: 0, cols: 12, rows: 4, sort_order: 0, fleet_group_id: GROUP });
    const node = (i: number, userShipId: number | null, elementId: string | null): Row => ({
        id: N(i), organization_id: ORG, diagram_id: id, element_id: elementId, user_ship_id: userShipId,
        want_capability: userShipId === null ? 'combat' : null, want_size: 'small', col: i * 2, row: elementId ? 0 : 10, sort_order: i,
    });
    h.db.tables.fleet_diagram_nodes.push(
        node(1, HULL.mercy, ELEMENT), node(2, HULL.albatross, ELEMENT), node(3, HULL.workhorse, null),
        node(5, null, ELEMENT), node(6, null, null),
        ...(opts.ghost === false ? [] : [node(4, HULL.ghost, ELEMENT)]),
    );
    return id;
}
const setOp = (diagramId: string, op: string | null) => { h.db.tables.fleet_diagrams.find((d) => d.id === diagramId)!.operation_id = op; };

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    cache.clear();
});

describe('Chain of command: the live chain, never a copy', () => {
    it('a ship under its own fleet_groups placement, an empty slot under its element’s group, the rest Not in this structure', async () => {
        const id = await board();
        for (const reader of READERS) {
            const places = placesOf(await R.readDiagramReading(ORG, reader, id, 'command'));
            expect(places.rows.map((p) => p.key)).toEqual([`g:${GROUP}`]);
            expect(places.rows[0]).toMatchObject({ kind: 'group', id: GROUP, name: 'Medical', type: 'Wing', commanderId: M.officer, parentKey: null, nodeIds: [N(1), N(5)] });
            // ALBATROSS sits in ALPHA (linked to Medical), but the chain does not place it: outside, by its own placement.
            expect(places.outside).toEqual([N(2), N(3), N(6)]);
        }
    });

    it('moving a placement in Setup moves the tile on the next read, and no read writes a diagram row', async () => {
        const id = await board();
        h.db.calls.length = 0;
        h.db.tables.fleet_group_ships = h.db.tables.fleet_group_ships.filter((p) => p.user_ship_id !== HULL.mercy);
        h.db.tables.fleet_group_ships.push({ id: 599, fleet_group_id: GROUP, user_ship_id: HULL.albatross, sort_order: 5, assigned_at: null });
        const places = placesOf(await R.readDiagramReading(ORG, A.peer, id, 'command'));
        expect(places.rows[0].nodeIds).toEqual([N(2), N(5)]);
        expect(places.outside).toEqual([N(1), N(3), N(6)]);
        await R.readDiagramReading(ORG, A.peer, id, 'berth');
        await R.readCommandDiagram(ORG, A.peer);
        expect(diagramWrites()).toEqual([]);
    });

    it('every group above a held one is drawn, parents first, so the chain reads', async () => {
        const id = await board();
        h.db.tables.fleet_groups.push({ id: 49, organization_id: ORG, name: 'Rescue Wing', type: 'Wing', parent_id: null, commander_id: M.admin, description: null, icon: null, sort_order: 1, updated_at: null, created_at: null });
        h.db.tables.fleet_groups.push({ id: 48, organization_id: ORG, name: 'Unrelated', type: 'Flight', parent_id: null, commander_id: null, description: null, icon: null, sort_order: 0, updated_at: null, created_at: null });
        h.db.tables.fleet_groups.find((g) => g.id === GROUP)!.parent_id = 49;
        const places = placesOf(await R.readDiagramReading(ORG, A.peer, id, 'command'));
        expect(places.rows.map((p) => [p.key, p.parentKey, p.nodeIds.length])).toEqual([['g:49', null, 0], [`g:${GROUP}`, 'g:49', 2]]);
    });

    it('the command diagram is the chain itself (readGroups), no slots', async () => {
        for (const reader of READERS) expect(await R.readCommandDiagram(ORG, reader)).toEqual(await readGroups(ORG, reader));
    });

    it('a chain that could not be read is unavailable, never an empty structure', async () => {
        const id = await board();
        h.db.failNext.push({ table: 'fleet_group_ships', verb: 'select' });
        const v = await R.readDiagramReading(ORG, A.peer, id, 'command');
        expect(v?.places).toEqual({ status: 'unavailable' });
        expect(v?.diagram.layout.status).toBe('ok');
    });
});

describe('1: hollow per group', () => {
    it('true when the group has slots and no flyable ship; false with one; null when only a ship kept private might be it', async () => {
        const plain = await board({ ghost: false });
        const hollow = async (id: string) => placesOf(await R.readDiagramReading(ORG, A.peer, id, 'command')).rows.find((p) => p.id === GROUP)?.hollow;
        expect(await hollow(plain)).toBe(false);
        h.db.tables.user_ships.find((s) => s.id === HULL.mercy)!.condition = 'needs_work';
        expect(await hollow(plain)).toBe(true);
        const withGhost = await board();
        expect(await hollow(withGhost)).toBeNull();
    });
});

describe('a member’s Private hull: under nothing, counted, never named', () => {
    it('in both readings, for every reader, its owner included', async () => {
        const id = await board();
        for (const reader of READERS) {
            for (const as of ['command', 'berth'] as const) {
                const v = await R.readDiagramReading(ORG, reader, id, as);
                const places = placesOf(v);
                expect(places.withheld).toBe(1);
                const laid = [...places.rows.flatMap((p) => p.nodeIds), ...places.outside];
                expect(laid).not.toContain(N(4));
                const text = JSON.stringify(v);
                for (const w of PRIVATE_WORDS) expect(text, `${reader.id} ${as} reads ${w}`).not.toContain(w);
            }
        }
    });

    it('a berth map never holds one (it would place it), and names only this org’s berths at the site', async () => {
        h.db.tables.fleet_berths.push({ id: 202, organization_id: OTHER, platform_location_id: 1, name: 'Their Area18 pad', max_size: 'small', capacity: 1, storage_only: false, sort_order: 0, created_by: M.other, created_at: null, updated_at: null });
        for (const reader of READERS) {
            const map = await R.readBerthDiagram(ORG, reader, 1);
            expect(map?.site).toEqual({ id: 1, name: 'Area18', path: 'Stanton > ArcCorp > Area18' });
            const rows = (map!.berths as Ok<NonNullable<typeof map>['berths']>).rows;
            expect(rows.map((b) => b.id)).toEqual([BERTH.hangarA]);
            expect(rows[0].hulls.map((x) => x.id)).toEqual([HULL.albatross]);
            for (const w of [...PRIVATE_WORDS, 'Their Area18 pad']) expect(JSON.stringify(map)).not.toContain(w);
        }
        expect(await R.readBerthDiagram(ORG, A.peer, 2)).toBeNull();
        expect(await R.readBerthDiagram(OTHER, A.other, 1)).toMatchObject({ berths: { status: 'ok', rows: [{ id: 202, hulls: [] }] } });
    });

    it('a berth map reads its berths\' hulls in one exact read, however many berths the site has, each hull under its own berth', async () => {
        h.db.tables.fleet_berths.push({ id: 203, organization_id: ORG, platform_location_id: 1, name: 'Area18 pad 2', max_size: 'large', capacity: 2, storage_only: false, sort_order: 9, created_by: M.admin, created_at: null, updated_at: null });
        (h.db.tables.user_ships.find((s) => s.id === HULL.workhorse) as Record<string, unknown>).berth_id = 203;
        const before = h.db.calls.length;
        const map = await R.readBerthDiagram(ORG, A.admin, 1);
        const rows = (map!.berths as Ok<NonNullable<typeof map>['berths']>).rows;
        expect(new Map(rows.map((b) => [b.id, b.hulls.map((x) => x.id)]))).toEqual(new Map([[BERTH.hangarA, [HULL.albatross]], [203, [HULL.workhorse]]]));
        const hullReads = h.db.calls.slice(before).filter((c) => c.table === 'user_ships' && c.filters.some((f) => f[1] === 'berth_id'));
        expect(hullReads).toHaveLength(2); // the exact count, then the one page
    });
});

describe('By berth', () => {
    it('a ship under the berth its record names, with its site; an empty slot or a ship at no berth outside', async () => {
        const id = await board();
        const places = placesOf(await R.readDiagramReading(ORG, A.peer, id, 'berth'));
        expect(places.rows).toEqual([{ key: `b:${BERTH.hangarA}`, kind: 'berth', id: BERTH.hangarA, name: 'Hangar A', type: null, parentKey: null, commanderId: null,
            site: { name: 'Area18', path: 'Stanton > ArcCorp > Area18' }, nodeIds: [N(2)], hollow: null }]);
        expect(places.outside).toEqual([N(1), N(3), N(5), N(6)]);
    });
});

describe('the projections: a reading is readDiagram’s own answer', () => {
    it('the diagram inside it equals readDiagram for each reader, and the ONE 404 is the same', async () => {
        const id = await board();
        setOp(id, OP);
        for (const reader of READERS) {
            const reading = await R.readDiagramReading(ORG, reader, id, 'command');
            expect(reading?.diagram).toEqual(await R.readDiagram(ORG, reader, id));
            expect(reading?.diagram.operation?.name).toBe('RUSTED CROWN');
        }
        for (const missing of ['f9999999-0000-4000-8000-000000000000', 'not-a-uuid']) expect(await R.readDiagramReading(ORG, A.peer, missing, 'berth')).toBeNull();
        expect(await R.readDiagramReading(OTHER, A.other, id, 'command')).toBeNull();
    });

    it('a diagram on an operation the reader does not read in full is the ONE 404, no trace of the operation', async () => {
        const id = await board();
        setOp(id, OP_DRAFT);
        expect(await R.readDiagramReading(ORG, A.peer, id, 'command')).toBeNull();
        expect(await R.readDiagramReading(ORG, A.peer, id, 'berth')).toBeNull();
        const admitted = await R.readDiagramReading(ORG, A.admin, id, 'command');
        expect(admitted?.diagram.operation?.name).toBe('DRAFTY');
    });
});

describe('fleet_op_orbat: the attached diagram, only for an operation read in full', () => {
    it('answers for an admitted operation, null for a draft, a cleared one, Operations off, no operations:view, or nothing attached', async () => {
        const id = await board();
        expect(await R.readOperationOrbat(ORG, A.peer, OP)).toBeNull();
        setOp(id, OP);
        const seen = await R.readOperationOrbat(ORG, A.peer, OP);
        expect(seen?.id).toBe(id);
        expect(seen?.operation?.id).toBe(OP);
        expect(seen).toEqual(await R.readDiagram(ORG, A.peer, id));
        const noOps = { ...A.peer, permissions: A.peer.permissions.filter((p) => !p.startsWith('operations:')) };
        expect(await R.readOperationOrbat(ORG, noOps, OP)).toBeNull();
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        expect(await R.readOperationOrbat(ORG, A.peer, OP)).toBeNull();
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = {};
        cache.clear();
        for (const hidden of [OP_DRAFT, OP_SECRET]) {
            setOp(id, hidden);
            expect(await R.readOperationOrbat(ORG, A.peer, hidden)).toBeNull();
        }
        setOp(id, OP_DRAFT);
        expect((await R.readOperationOrbat(ORG, A.admin, OP_DRAFT))?.id).toBe(id);
        expect(await R.readOperationOrbat(OTHER, A.other, OP_DRAFT)).toBeNull();
    });
});

describe('the library’s live cards (page one only)', () => {
    it('the chain and a berth map per site, counted from Setup live; none past page one', async () => {
        await board();
        for (const reader of READERS) {
            const lib = await R.readDiagramLibrary(ORG, reader);
            expect(lib.live).toEqual({
                command: { status: 'ok', groups: 1, hulls: 1, withheld: 2 },
                berthMaps: { status: 'ok', rows: [{ siteId: 1, name: 'Area18', berths: 1, hulls: 1 }] },
            });
        }
        expect((await R.readDiagramLibrary(ORG, A.peer, { updatedAt: new Date().toISOString(), id: N(1) })).live).toBeUndefined();
    });
});
