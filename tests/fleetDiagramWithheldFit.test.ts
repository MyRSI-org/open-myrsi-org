// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// A fleet diagram's fit is judged against what the actor sees
// =============================================================================
// A slot whose ship is withheld on the diagram (a member's Private hull, here) is drawn as one cell with no size. Every fit a
// writer judges against it (CELL_TAKEN for a new slot, a moved slot, a ship into a slot, a slot's new size; a group carrying
// slots) treats it as that one cell, so no refusal tells its footprint; and the withheld slot itself is never moved, alone or
// with its group, since its own footprint at a new cell would tell its size. Through the real lib/db/fleetDiagrams.ts on the
// constraint-true fleet fake.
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
const { ORG, HULL, A } = W;
const { refusalOf } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');

const officer = A.officer;
const nodes = (diagramId: string): Row[] => h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === diagramId);
const blank = async () => (await D.createDiagram({ organizationId: ORG, actor: officer, name: 'Escort plan', kind: 'formation', from: 'blank' })).diagramId;
const slot = (diagramId: string, col: number, row: number, wantSize: string, extra: Record<string, unknown> = {}) =>
    D.placeNode({ organizationId: ORG, actor: officer, diagramId, col, row, wantSize, ...extra });
const writes = () => h.db.writes().filter((c) => c.table.startsWith('fleet_diagram_nodes') || c.table.startsWith('fleet_diagram_elements'));

/** The Albatross (a member's large hull, 3 by 2) placed at (2,0) while Visible, then made Private by its owner. */
async function withheldLarge(diagramId: string, elementId?: string): Promise<string> {
    const { nodeId } = await D.placeNode({ organizationId: ORG, actor: officer, diagramId, userShipId: HULL.albatross, col: 2, row: 0, ...(elementId ? { elementId } : {}) });
    h.db.tables.user_ships.find((s) => s.id === HULL.albatross)!.claim_level = 'private';
    return nodeId;
}

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    cache.clear();
    h.hook.staleNode = null; h.hook.staleAt = null;
});

describe('the fit is judged against the one cell a withheld ship is drawn as', () => {
    // Mutant: assertTileFits judged against every node's true footprint again (the old nodeArea) goes red on each probe.
    it('a new slot on a cell of its hidden footprint is placed; its own cell is taken, as the canvas shows it', async () => {
        const id = await blank();
        await withheldLarge(id);
        expect(await refusalOf(slot(id, 2, 0, 'small'))).toMatchObject({ code: 'CELL_TAKEN' });
        await slot(id, 3, 0, 'small');
        await slot(id, 4, 1, 'small');
        expect(nodes(id).map((n) => [n.col, n.row])).toEqual([[2, 0], [3, 0], [4, 1]]);
    });

    it('a slot moved onto, a slot resized over and a ship put into a slot over its hidden footprint all go through', async () => {
        const id = await blank();
        await withheldLarge(id);
        const { nodeId: mover } = await slot(id, 10, 10, 'small');
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId: mover, col: 3, row: 1, expectedAt: { col: 10, row: 10 } });
        const { nodeId: grower } = await slot(id, 0, 1, 'small');
        await D.setNodeWant({ organizationId: ORG, actor: officer, nodeId: grower, wantSize: 'medium' });
        const { nodeId: filled } = await slot(id, 4, 0, 'small');
        await D.placeNode({ organizationId: ORG, actor: officer, nodeId: filled, userShipId: HULL.workhorse });
        expect(nodes(id).find((n) => n.id === mover)).toMatchObject({ col: 3, row: 1 });
        expect(nodes(id).find((n) => n.id === grower)).toMatchObject({ want_size: 'medium' });
        expect(nodes(id).find((n) => n.id === filled)).toMatchObject({ user_ship_id: HULL.workhorse });
    });

    it('a group moved so a slot of its own lands on the hidden footprint goes through', async () => {
        const id = await blank();
        await withheldLarge(id);
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Wing', col: 10, row: 10, cols: 2, rows: 2 });
        await slot(id, 10, 10, 'small', { elementId });
        await D.updateElement({ organizationId: ORG, actor: officer, elementId, col: 3, row: 1 });
        expect(nodes(id).find((n) => n.element_id === elementId)).toMatchObject({ col: 3, row: 1 });
    });

    it('a visible ship\'s whole footprint still refuses (only the withheld are one cell)', async () => {
        const id = await blank();
        await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.albatross, col: 2, row: 0 });
        expect(await refusalOf(slot(id, 4, 1, 'small'))).toMatchObject({ code: 'CELL_TAKEN', words: 'Something already sits there.' });
    });
});

describe('a withheld slot is never moved', () => {
    // Mutant: the KEPT_PRIVATE_MOVE refusal dropped lets the move run, judged on its true footprint (OFF_GRID at 46 tells it is wide).
    it('alone: refused in words wherever it is sent, nothing written', async () => {
        const id = await blank();
        const nodeId = await withheldLarge(id);
        const before = writes().length;
        for (const to of [{ col: 46, row: 0 }, { col: 20, row: 20 }]) {
            expect(await refusalOf(D.moveNode({ organizationId: ORG, actor: officer, nodeId, ...to, expectedAt: { col: 2, row: 0 } })))
                .toMatchObject({ code: 'KEPT_PRIVATE_MOVE', status: 409, words: "A ship kept private can't be moved. Remove its slot first." });
        }
        expect(writes().length).toBe(before);
        expect(nodes(id).find((n) => n.id === nodeId)).toMatchObject({ col: 2, row: 0 });
    });

    // Mutant: the KEPT_PRIVATE_GROUP refusal dropped lets a shrink be judged on the true footprint (ELEMENT_TOO_SMALL tells it is wide).
    it('with its group: a move or a resize is refused in words; a rename still goes through', async () => {
        const id = await blank();
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Lead', col: 0, row: 0, cols: 8, rows: 4 });
        await withheldLarge(id, elementId);
        const before = writes().length;
        for (const change of [{ cols: 3 }, { col: 1, row: 1 }]) {
            expect(await refusalOf(D.updateElement({ organizationId: ORG, actor: officer, elementId, ...change })))
                .toMatchObject({ code: 'KEPT_PRIVATE_GROUP', status: 409 });
        }
        expect(writes().length).toBe(before);
        await D.updateElement({ organizationId: ORG, actor: officer, elementId, name: 'Vanguard' });
        expect(h.db.tables.fleet_diagram_elements.find((e) => e.id === elementId)).toMatchObject({ name: 'Vanguard', col: 0, row: 0, cols: 8 });
    });
});
