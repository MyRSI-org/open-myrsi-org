// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// The diagram writers
// =============================================================================
// Against the constraint-true fleet fake (039's diagram CHECKs, org-pair keys and uniques written out in
// tests/fixtures/fleetDb.ts), executed through the real lib/db/fleetDiagrams.ts. One rule an `it`.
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
const { ORG, OP, M, HULL, A, GROUP } = W;
const { refusalOf } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');

const officer = A.officer;
const nodes = (diagramId: string): Row[] => h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === diagramId);
const elements = (diagramId: string): Row[] => h.db.tables.fleet_diagram_elements.filter((e) => e.diagram_id === diagramId);
const diagram = (id: string): Row => h.db.tables.fleet_diagrams.find((d) => d.id === id) as Row;
const blank = async (name = 'Escort plan') => (await D.createDiagram({ organizationId: ORG, actor: officer, name, kind: 'formation', from: 'blank' })).diagramId;
const slot = (diagramId: string, col: number, row: number, wantSize: string, extra: Record<string, unknown> = {}) =>
    D.placeNode({ organizationId: ORG, actor: officer, diagramId, col, row, wantSize, ...extra });
const writes = () => h.db.writes().filter((c) => c.table.startsWith('fleet_diagram'));

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    cache.clear();
    h.hook.staleNode = null; h.hook.staleAt = null;
});

describe('who may draw', () => {
    it('only fleet staff: a member without fleet:manage is refused, and nothing is written', async () => {
        const id = await blank();
        const before = writes().length;
        for (const p of [
            D.createDiagram({ organizationId: ORG, actor: A.owner, name: 'Mine', kind: 'task', from: 'blank' }),
            D.renameDiagram({ organizationId: ORG, actor: A.owner, diagramId: id, name: 'Mine' }),
            D.placeNode({ organizationId: ORG, actor: A.owner, diagramId: id, col: 0, row: 0, wantSize: 'small' }),
        ]) {
            expect(await refusalOf(p)).toMatchObject({ kind: 'security', words: 'Only fleet staff can draw diagrams.' });
        }
        expect(writes().length).toBe(before);
    });
});

describe('create_diagram', () => {
    it('blank: its name and kind in words; the writer is the actor; the change emits { diagramId }', async () => {
        expect(await refusalOf(D.createDiagram({ organizationId: ORG, actor: officer, name: '', kind: 'task', from: 'blank' }))).toMatchObject({ code: 'DIAGRAM_NAME', status: 400 });
        expect(await refusalOf(D.createDiagram({ organizationId: ORG, actor: officer, name: 'X', kind: 'command', from: 'blank' }))).toMatchObject({ code: 'DIAGRAM_KIND' });
        expect(await refusalOf(D.createDiagram({ organizationId: ORG, actor: officer, name: 'X', kind: 'task', from: 'somewhere' }))).toMatchObject({ code: 'DIAGRAM_FROM' });
        const id = await blank('  Escort plan ');
        expect(diagram(id)).toMatchObject({ organization_id: ORG, name: 'Escort plan', kind: 'formation', is_template: false, created_by: M.officer, updated_by: M.officer, archived_at: null });
        expect(h.db.emits).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'fleet_update', payload: { diagramId: id } })]));
    });

    it('from a template: its groups and empty slots, its kind by default, its key kept; an unknown key in words', async () => {
        const { diagramId } = await D.createDiagram({ organizationId: ORG, actor: officer, name: 'Run 4', from: 'template:salvage_screen' });
        expect(diagram(diagramId)).toMatchObject({ kind: 'task', from_template: 'salvage_screen' });
        expect(elements(diagramId).map((e) => e.name)).toEqual(['Salvage', 'Screen', 'Haul']);
        expect(nodes(diagramId)).toHaveLength(9);
        expect(nodes(diagramId).every((n) => n.user_ship_id === null)).toBe(true);
        expect(await refusalOf(D.createDiagram({ organizationId: ORG, actor: officer, name: 'X', from: 'template:nope' }))).toMatchObject({ code: 'TEMPLATE_UNKNOWN' });
    });

    it('from a diagram: its groups and slots; a slot whose hull is withheld is left out and counted, never its want', async () => {
        const src = await blank('Source');
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: src, name: 'Lead', col: 0, row: 0, cols: 10, rows: 4, fleetGroupId: GROUP });
        await D.placeNode({ organizationId: ORG, actor: officer, diagramId: src, userShipId: HULL.albatross, col: 0, row: 0, elementId });
        // A member's hull placed while Visible, then made Private by its owner: the officer no longer sees it.
        await D.placeNode({ organizationId: ORG, actor: officer, diagramId: src, userShipId: HULL.mercy, col: 4, row: 0, elementId });
        h.db.tables.user_ships.find((s) => s.id === HULL.mercy)!.claim_level = 'private';
        const { diagramId, leftOut } = await D.createDiagram({ organizationId: ORG, actor: officer, name: 'Copy', kind: 'task', from: `diagram:${src}` });
        const copy = nodes(diagramId);
        const copied = elements(diagramId);
        expect(copied).toMatchObject([{ name: 'Lead', fleet_group_id: GROUP }]);
        expect(copy.map((n) => [n.user_ship_id, n.want_size, n.want_capability, n.element_id])).toEqual([
            [HULL.albatross, 'large', 'search_recovery', copied[0].id],
        ]);
        expect(leftOut).toBe(1);
    });

    it('from an operation the actor reads in full: its ships as empty slots by size and role, packed; a ship with no model left out and counted', async () => {
        const out = await D.createDiagram({ organizationId: ORG, actor: officer, name: 'Crown ORBAT', kind: 'task', from: `operation:${OP}` });
        expect(out.leftOut).toBe(1);
        expect(nodes(out.diagramId).map((n) => [n.want_size, n.want_capability, n.col, n.row, n.user_ship_id])).toEqual([
            ['large', 'search_recovery', 0, 0, null],
            ['capital', 'escort', 3, 0, null],
        ]);
    });

    it('stops at 200 live diagrams an org (archived ones do not count)', async () => {
        const base = h.db.tables.fleet_diagrams.length;
        for (let i = 0; i < 200; i += 1) {
            h.db.tables.fleet_diagrams.push({ id: `e0000000-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, name: `D${i}`, kind: 'task', is_template: false,
                from_template: null, operation_id: null, created_by: null, updated_by: null, archived_by: null, created_at: null, updated_at: null,
                archived_at: i === 0 ? new Date().toISOString() : null, unachievable_told_at: null });
        }
        await blank('The 200th');
        expect(await refusalOf(blank('One more'))).toMatchObject({ code: 'DIAGRAMS_FULL', status: 409 });
        expect(h.db.tables.fleet_diagrams.length).toBe(base + 201);
    });
});

describe('rename, archive, save as a template', () => {
    it('rename: the name in words; an archived diagram is the ONE not found to every writer', async () => {
        const id = await blank();
        expect(await refusalOf(D.renameDiagram({ organizationId: ORG, actor: officer, diagramId: id, name: 'x'.repeat(61) }))).toMatchObject({ code: 'DIAGRAM_NAME' });
        await D.renameDiagram({ organizationId: ORG, actor: officer, diagramId: id, name: 'Night watch' });
        expect(diagram(id).name).toBe('Night watch');
        await D.archiveDiagram({ organizationId: ORG, actor: officer, diagramId: id });
        expect(diagram(id)).toMatchObject({ archived_by: M.officer });
        expect(diagram(id).archived_at).not.toBeNull();
        for (const p of [
            D.renameDiagram({ organizationId: ORG, actor: officer, diagramId: id, name: 'Again' }),
            slot(id, 0, 0, 'small'),
            D.archiveDiagram({ organizationId: ORG, actor: officer, diagramId: id }),
        ]) expect(await refusalOf(p)).toMatchObject({ kind: 'security', words: 'Diagram not found.' });
    });

    it('save as a template: a copy flagged a template, carrying every want and never a hull', async () => {
        const id = await blank();
        await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.apollo, col: 0, row: 0 });
        await slot(id, 5, 0, 'medium', { wantCapability: 'escort' });
        const { diagramId } = await D.saveTemplate({ organizationId: ORG, actor: officer, diagramId: id, name: 'Our escort' });
        expect(diagram(diagramId)).toMatchObject({ is_template: true, name: 'Our escort', kind: 'formation' });
        expect(nodes(diagramId).map((n) => [n.user_ship_id, n.want_size, n.want_capability])).toEqual([[null, 'large', 'search_recovery'], [null, 'medium', 'escort']]);
        // And a template takes no hull.
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: officer, diagramId, userShipId: HULL.albatross, col: 20, row: 20 }))).toMatchObject({ code: 'TEMPLATE_HULL' });
    });
});

describe('elements', () => {
    it('add: name, purpose and area in words; 24 at most; a command group linked', async () => {
        const id = await blank();
        const add = (extra: Record<string, unknown>) => D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Wing', col: 0, row: 0, cols: 2, rows: 2, ...extra });
        expect(await refusalOf(add({ name: '' }))).toMatchObject({ code: 'ELEMENT_NAME' });
        expect(await refusalOf(add({ purpose: 'p'.repeat(41) }))).toMatchObject({ code: 'ELEMENT_PURPOSE' });
        expect(await refusalOf(add({ cols: 25 }))).toMatchObject({ code: 'ELEMENT_AREA' });
        expect(await refusalOf(add({ col: 40, cols: 9 }))).toMatchObject({ code: 'ELEMENT_AREA' });
        const { elementId } = await add({ fleetGroupId: GROUP, purpose: 'Escort' });
        expect(elements(id)).toMatchObject([{ id: elementId, fleet_group_id: GROUP, purpose: 'Escort' }]);
        for (let i = 1; i < 24; i += 1) await add({ col: i, row: i });
        expect(await refusalOf(add({}))).toMatchObject({ code: 'ELEMENTS_FULL' });
    });

    it('update: its slots travel with the frame; a slot that would fall out of it is refused, and one landing on a tile', async () => {
        const id = await blank();
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Wing', col: 0, row: 0, cols: 4, rows: 2 });
        await slot(id, 0, 0, 'small', { elementId });
        await slot(id, 1, 0, 'small', { elementId });
        await slot(id, 6, 0, 'small');
        const r = await D.updateElement({ organizationId: ORG, actor: officer, elementId, col: 1, row: 1 });
        expect(r.moved).toBe(2);
        expect(nodes(id).filter((n) => n.element_id === elementId).map((n) => [n.col, n.row])).toEqual([[1, 1], [2, 1]]);
        expect(await refusalOf(D.updateElement({ organizationId: ORG, actor: officer, elementId, cols: 1 }))).toMatchObject({ code: 'ELEMENT_TOO_SMALL' });
        expect(await refusalOf(D.updateElement({ organizationId: ORG, actor: officer, elementId, col: 5, row: 0 }))).toMatchObject({ code: 'CELL_TAKEN' });
        expect(elements(id)[0]).toMatchObject({ col: 1, row: 1, cols: 4 });
    });

    it('remove: the frame goes, its slots stay where they are, loose', async () => {
        const id = await blank();
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Wing', col: 0, row: 0, cols: 4, rows: 2 });
        await slot(id, 0, 0, 'small', { elementId });
        await D.removeElement({ organizationId: ORG, actor: officer, elementId });
        expect(elements(id)).toHaveLength(0);
        expect(nodes(id)).toMatchObject([{ element_id: null, col: 0, row: 0, want_size: 'small' }]);
    });
});

describe('place_node', () => {
    it('a hull: its size and role taken as the slot’s want at placement', async () => {
        const id = await blank();
        await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.workhorse, col: 3, row: 4 });
        expect(nodes(id)).toMatchObject([{ user_ship_id: HULL.workhorse, want_size: 'snub', want_capability: 'transport_salvage', col: 3, row: 4 }]);
    });

    it('an empty slot needs a size and a known role, in words', async () => {
        const id = await blank();
        expect(await refusalOf(slot(id, 0, 0, 'huge'))).toMatchObject({ code: 'WANT_SIZE', status: 400 });
        expect(await refusalOf(slot(id, 0, 0, 'small', { wantCapability: 'piracy' }))).toMatchObject({ code: 'WANT_ROLE' });
        await slot(id, 0, 0, 'small', { wantCapability: null });
        expect(nodes(id)).toMatchObject([{ user_ship_id: null, want_size: 'small', want_capability: null }]);
    });

    it('CELL_TAKEN over any cell of another tile’s footprint, not only its anchor', async () => {
        const id = await blank();
        await slot(id, 0, 0, 'large');
        expect(await refusalOf(slot(id, 2, 1, 'small'))).toMatchObject({ code: 'CELL_TAKEN', words: 'Something already sits there.' });
        await slot(id, 3, 0, 'small');
    });

    it('ON_DIAGRAM: one hull once a diagram', async () => {
        const id = await blank();
        await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.albatross, col: 0, row: 0 });
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.albatross, col: 10, row: 10 })))
            .toMatchObject({ code: 'ON_DIAGRAM', words: 'That ship is already on this diagram.' });
    });

    it('the footprint stays on the grid and inside its group', async () => {
        const id = await blank();
        expect(await refusalOf(slot(id, 45, 0, 'capital'))).toMatchObject({ code: 'OFF_GRID' });
        expect(await refusalOf(slot(id, 48, 0, 'small'))).toMatchObject({ code: 'OFF_GRID' });
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Wing', col: 0, row: 0, cols: 2, rows: 2 });
        expect(await refusalOf(slot(id, 0, 0, 'large', { elementId }))).toMatchObject({ code: 'NOT_INSIDE' });
        await slot(id, 44, 46, 'capital');
    });

    it('DIAGRAM_FULL at 120 ships and slots', async () => {
        const id = await blank();
        for (let i = 0; i < 120; i += 1) await slot(id, i % 40, Math.floor(i / 40), 'small');
        expect(await refusalOf(slot(id, 0, 10, 'small'))).toMatchObject({ code: 'DIAGRAM_FULL', words: 'A diagram holds 120 ships and slots.' });
        expect(nodes(id)).toHaveLength(120);
    });

    it('a hull into an empty slot: the slot keeps its cell and takes the hull’s want; a filled slot is refused', async () => {
        const id = await blank();
        const { nodeId } = await slot(id, 0, 0, 'medium', { wantCapability: 'escort' });
        await D.placeNode({ organizationId: ORG, actor: officer, nodeId, userShipId: HULL.workhorse });
        expect(nodes(id)).toMatchObject([{ id: nodeId, user_ship_id: HULL.workhorse, want_size: 'snub', want_capability: 'transport_salvage', col: 0, row: 0 }]);
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: officer, nodeId, userShipId: HULL.albatross }))).toMatchObject({ code: 'CELL_TAKEN' });
    });
});

describe('move_node: per-slot compare-and-set', () => {
    it('moves while it still sits where the mover saw it', async () => {
        const id = await blank();
        const { nodeId } = await slot(id, 0, 0, 'small');
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 5, row: 6, expectedAt: { col: 0, row: 0 } });
        expect(nodes(id)).toMatchObject([{ col: 5, row: 6 }]);
    });

    it('STALE in words when it was moved since, and nothing is written', async () => {
        const id = await blank();
        const { nodeId } = await slot(id, 0, 0, 'small');
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 2, row: 2, expectedAt: { col: 0, row: 0 } });
        expect(await refusalOf(D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 9, row: 9, expectedAt: { col: 0, row: 0 } })))
            .toMatchObject({ code: 'STALE', status: 409, words: 'Someone changed this a moment ago. Here is the latest.' });
        expect(nodes(id)).toMatchObject([{ col: 2, row: 2 }]);
        expect(await refusalOf(D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 9, row: 9, expectedAt: undefined }))).toMatchObject({ code: 'MOVE_FROM' });
    });

    it('the write itself is the compare-and-set: a move landing between the read and the write is STALE, not overwritten', async () => {
        const id = await blank();
        const { nodeId } = await slot(id, 0, 0, 'small');
        // Someone else moved it to (7, 7); this writer's read still sees (0, 0).
        h.db.tables.fleet_diagram_nodes.find((n) => n.id === nodeId)!.col = 7;
        h.db.tables.fleet_diagram_nodes.find((n) => n.id === nodeId)!.row = 7;
        h.hook.staleNode = nodeId; h.hook.staleAt = { col: 0, row: 0 };
        expect(await refusalOf(D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 3, row: 3, expectedAt: { col: 0, row: 0 } }))).toMatchObject({ code: 'STALE' });
        expect(nodes(id)).toMatchObject([{ col: 7, row: 7 }]);
    });

    it('into a group of this diagram (or out of any with null); the footprint checked there', async () => {
        const id = await blank();
        const { nodeId } = await slot(id, 20, 20, 'medium');
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'Wing', col: 0, row: 0, cols: 4, rows: 4 });
        expect(await refusalOf(D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 3, row: 0, elementId, expectedAt: { col: 20, row: 20 } }))).toMatchObject({ code: 'NOT_INSIDE' });
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 1, row: 1, elementId, expectedAt: { col: 20, row: 20 } });
        expect(nodes(id)).toMatchObject([{ element_id: elementId, col: 1, row: 1 }]);
        await D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 30, row: 30, elementId: null, expectedAt: { col: 1, row: 1 } });
        expect(nodes(id)).toMatchObject([{ element_id: null, col: 30, row: 30 }]);
    });
});

describe('clear_node and set_node_want', () => {
    it('clear: the hull off, the slot keeping its want; remove: the slot taken away', async () => {
        const id = await blank();
        const { nodeId } = await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.albatross, col: 0, row: 0 });
        await D.clearNode({ organizationId: ORG, actor: officer, nodeId });
        expect(nodes(id)).toMatchObject([{ id: nodeId, user_ship_id: null, want_size: 'large', want_capability: 'search_recovery' }]);
        await D.clearNode({ organizationId: ORG, actor: officer, nodeId, remove: true });
        expect(nodes(id)).toHaveLength(0);
    });

    it('a want is set on an empty slot only, its new footprint checked', async () => {
        const id = await blank();
        const { nodeId: filled } = await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, userShipId: HULL.workhorse, col: 10, row: 10 });
        expect(await refusalOf(D.setNodeWant({ organizationId: ORG, actor: officer, nodeId: filled, wantSize: 'large' }))).toMatchObject({ code: 'WANT_OF_HULL' });
        const { nodeId } = await slot(id, 0, 0, 'small');
        await slot(id, 1, 0, 'small');
        expect(await refusalOf(D.setNodeWant({ organizationId: ORG, actor: officer, nodeId, wantSize: 'medium' }))).toMatchObject({ code: 'CELL_TAKEN' });
        await D.setNodeWant({ organizationId: ORG, actor: officer, nodeId, wantSize: 'small', wantCapability: 'medical' });
        expect(nodes(id).find((n) => n.id === nodeId)).toMatchObject({ want_size: 'small', want_capability: 'medical' });
    });
});
