// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// Two editors on one diagram
// =============================================================================
// A slot's write holds only for the slot as its writer read it: a frame's move lands whole or not at all (the slots it
// moved put back when a later one is STALE), and a hull into an empty slot, a slot's want and a slot's move compare its
// cell and its group, so a fit checked against an old cell never lands over another tile and a group change made
// meanwhile is never written over. Against the constraint-true fleet fake.
// =============================================================================

type Call = { table: string; verb: string; columns: string | null; filters: Array<[string, string, unknown]> };
const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    hook: { staleNode: null as string | null, staleAt: null as { col: number; row: number } | null },
    intercept: null as null | ((call: Call) => { data: unknown; error: null } | null),
    after: null as null | ((table: string, verb: string, rows: Array<{ before: Row | null; after: Row }>) => void),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { diagramExt } = await import('./fixtures/fleetDiagramWorld');
    const base = diagramExt(h.hook);
    h.db = makeFleetDb({
        ...base,
        intercept: (call) => (h.intercept ? h.intercept(call) : null) ?? base.intercept!(call),
        after: (table, verb, rows) => { h.after?.(table, verb, rows); },
    });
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
const { ORG, HULL, A } = W;
const { refusalOf, STAFF_ONLY } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');

const officer = A.officer;
const nodeRow = (id: string): Row => h.db.tables.fleet_diagram_nodes.find((n) => n.id === id) as Row;
const elRow = (id: string): Row => h.db.tables.fleet_diagram_elements.find((e) => e.id === id) as Row;
const blank = async () => (await D.createDiagram({ organizationId: ORG, actor: officer, name: 'Lift', kind: 'task', from: 'blank' })).diagramId;
const slotAt = async (diagramId: string, col: number, row: number, elementId?: string) =>
    (await D.placeNode({ organizationId: ORG, actor: officer, diagramId, elementId, col, row, wantSize: 'small' })).nodeId;
const frame = async (diagramId: string, area: { col: number; row: number; cols: number; rows: number }) =>
    (await D.addElement({ organizationId: ORG, actor: officer, diagramId, name: 'Lead', ...area })).elementId;
const STALE = { code: 'STALE' };

/** The next by-id read of this slot answers it as it was (`seen`): another editor's write lands between read and write. */
function readAsSeen(nodeId: string, seen: Row): void {
    h.intercept = (call) => {
        if (call.table !== 'fleet_diagram_nodes' || call.verb !== 'select') return null;
        if (!call.filters.some(([op, col, v]) => op === 'eq' && col === 'id' && v === nodeId)) return null;
        h.intercept = null;
        const { id, diagram_id, element_id, user_ship_id, want_capability, want_size, col, row, sort_order } = seen;
        return { data: [{ id, diagram_id, element_id, user_ship_id, want_capability, want_size, col, row, sort_order }], error: null };
    };
}

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    h.intercept = null;
    h.after = null;
    h.hook.staleNode = null; h.hook.staleAt = null;
    cache.clear();
});

describe('a frame’s move lands whole or not at all', () => {
    it('a slot moved by another editor mid-move: the slots already moved go back, the frame stays, and a retry moves all', async () => {
        const d = await blank();
        const el = await frame(d, { col: 0, row: 0, cols: 10, rows: 10 });
        const s1 = await slotAt(d, 0, 0, el);
        const s2 = await slotAt(d, 5, 0, el);
        // The other editor moves s1 inside the frame the moment this move has written s2.
        h.after = (table, verb, rows) => {
            if (table === 'fleet_diagram_nodes' && verb === 'update' && rows.some((r) => r.after.id === s2)) { h.after = null; nodeRow(s1).row = 5; }
        };
        expect(await refusalOf(D.updateElement({ organizationId: ORG, actor: STAFF_ONLY, elementId: el, col: 20 }))).toMatchObject(STALE);
        expect(elRow(el)).toMatchObject({ col: 0, row: 0 });
        expect(nodeRow(s2)).toMatchObject({ col: 5, row: 0, element_id: el });
        expect(nodeRow(s1)).toMatchObject({ col: 0, row: 5, element_id: el });
        expect(await D.updateElement({ organizationId: ORG, actor: STAFF_ONLY, elementId: el, col: 20 })).toEqual({ elementId: el, moved: 2 });
        expect(elRow(el)).toMatchObject({ col: 20 });
        expect(nodeRow(s1)).toMatchObject({ col: 20, row: 5 });
        expect(nodeRow(s2)).toMatchObject({ col: 25, row: 0 });
    });

    it('the frame’s own write failing puts its moved slots back too', async () => {
        const d = await blank();
        const el = await frame(d, { col: 0, row: 0, cols: 10, rows: 10 });
        const s1 = await slotAt(d, 0, 0, el);
        const s2 = await slotAt(d, 5, 0, el);
        h.db.failNext.push({ table: 'fleet_diagram_elements', verb: 'update' });
        await expect(D.updateElement({ organizationId: ORG, actor: STAFF_ONLY, elementId: el, col: 20 })).rejects.toThrow();
        expect(elRow(el)).toMatchObject({ col: 0 });
        expect(nodeRow(s1)).toMatchObject({ col: 0, row: 0 });
        expect(nodeRow(s2)).toMatchObject({ col: 5, row: 0 });
    });
});

describe('a slot’s write compares the cell and the group its fit was checked against', () => {
    it('a hull into an empty slot moved meanwhile is STALE, never a footprint over another tile', async () => {
        const d = await blank();
        const s = await slotAt(d, 0, 0);
        const t = await slotAt(d, 11, 10);
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId: s, col: 10, row: 10, expectedAt: { col: 0, row: 0 } });
        // This editor's by-id read is from before that move. APOLLO is large (3x2): at (10,10) it would cover (11,10).
        h.hook.staleNode = s; h.hook.staleAt = { col: 0, row: 0 };
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: STAFF_ONLY, nodeId: s, userShipId: HULL.apollo }))).toMatchObject(STALE);
        expect(nodeRow(s)).toMatchObject({ col: 10, row: 10, want_size: 'small', user_ship_id: null });
        expect(nodeRow(t)).toMatchObject({ col: 11, row: 10 });
    });

    it('a want grown on a slot moved meanwhile is STALE', async () => {
        const d = await blank();
        const s = await slotAt(d, 0, 0);
        await slotAt(d, 11, 10);
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId: s, col: 10, row: 10, expectedAt: { col: 0, row: 0 } });
        h.hook.staleNode = s; h.hook.staleAt = { col: 0, row: 0 };
        expect(await refusalOf(D.setNodeWant({ organizationId: ORG, actor: STAFF_ONLY, nodeId: s, wantSize: 'large' }))).toMatchObject(STALE);
        expect(nodeRow(s)).toMatchObject({ col: 10, row: 10, want_size: 'small' });
    });

    it('a want or a hull checked as loose on a slot put into a small group meanwhile is STALE, never outside its group', async () => {
        const d = await blank();
        const s = await slotAt(d, 0, 0);
        const seenLoose = { ...nodeRow(s) };
        const el = await frame(d, { col: 0, row: 0, cols: 2, rows: 2 });
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId: s, col: 0, row: 0, elementId: el, expectedAt: { col: 0, row: 0 } });
        readAsSeen(s, seenLoose);
        expect(await refusalOf(D.setNodeWant({ organizationId: ORG, actor: STAFF_ONLY, nodeId: s, wantSize: 'large' }))).toMatchObject(STALE);
        readAsSeen(s, seenLoose);
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: STAFF_ONLY, nodeId: s, userShipId: HULL.apollo }))).toMatchObject(STALE);
        expect(nodeRow(s)).toMatchObject({ element_id: el, want_size: 'small', user_ship_id: null });
    });

    it('a move read before another editor took the slot out of its group never puts it back in', async () => {
        const d = await blank();
        const el = await frame(d, { col: 0, row: 0, cols: 10, rows: 10 });
        const s = await slotAt(d, 2, 2, el);
        const seenInGroup = { ...nodeRow(s) };
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId: s, col: 2, row: 2, elementId: null, expectedAt: { col: 2, row: 2 } });
        readAsSeen(s, seenInGroup);
        expect(await refusalOf(D.moveNode({ organizationId: ORG, actor: STAFF_ONLY, nodeId: s, col: 3, row: 3, expectedAt: { col: 2, row: 2 } }))).toMatchObject(STALE);
        expect(nodeRow(s)).toMatchObject({ col: 2, row: 2, element_id: null });
        // Read again, the move lands, loose as the other editor left it.
        await D.moveNode({ organizationId: ORG, actor: STAFF_ONLY, nodeId: s, col: 3, row: 3, expectedAt: { col: 2, row: 2 } });
        expect(nodeRow(s)).toMatchObject({ col: 3, row: 3, element_id: null });
    });
});
