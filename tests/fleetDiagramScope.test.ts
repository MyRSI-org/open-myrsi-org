// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// What a diagram writer may reach
// =============================================================================
// place_node refuses a hull the actor may not see (hullAccess none), and a gone owner's; another org's hull, command
// group, element, operation or diagram is refused before anything is written; an element of another diagram is never
// named; an operation the actor does not read in full through its projection is refused; a retired hull leaves its want
// (an honest empty slot), the clear before the archive and failing closed. Against the constraint-true fleet fake.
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
const { ORG, OP, OP_SECRET, OP_DRAFT, OP_OTHER, M, HULL, A, GROUP, DGM, OTHER_GROUP } = W;
const { refusalOf, STAFF_ONLY } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');
const reg = await import('../lib/db/fleetRegister');

const officer = A.officer;
const SHIP_NOT_FOUND = { kind: 'security', words: 'Ship not found.' };
const NOT_FOUND = { kind: 'security', words: 'Diagram not found.' };
const diagramRows = (): Row[] => h.db.tables.fleet_diagram_nodes.concat(h.db.tables.fleet_diagram_elements, h.db.tables.fleet_diagrams);
const blank = async (actor = officer) => (await D.createDiagram({ organizationId: ORG, actor, name: 'Plan', kind: 'task', from: 'blank' })).diagramId;
const place = (diagramId: string, userShipId: number, col = 0, row = 0) => D.placeNode({ organizationId: ORG, actor: officer, diagramId, userShipId, col, row });

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    cache.clear();
});

describe('place_node and the hull the actor may see', () => {
    it('refuses a hull whose hullAccess for the actor is none (a member’s Private hull) as the ONE "Ship not found.", writing nothing', async () => {
        const id = await blank();
        const before = diagramRows().length;
        for (const hull of [HULL.ghost, HULL.hidden]) expect(await refusalOf(place(id, hull))).toMatchObject(SHIP_NOT_FOUND);
        expect(diagramRows().length).toBe(before);
        // The same hulls shared are placed: the refusal is the access, not the hull.
        h.db.tables.user_ships.find((s) => s.id === HULL.hidden)!.claim_level = 'visible';
        await place(id, HULL.hidden);
    });

    it('a member’s Private hull is never placed, its owner’s own on a staff seat included (in words): no want of it is stored', async () => {
        const ownerStaff = { ...A.owner, permissions: [...A.owner.permissions, 'fleet:manage'] };
        const id = await blank(ownerStaff);
        const PRIVATE = { code: 'DIAGRAM_PRIVATE', words: "This ship is Private, so it can't be drawn." };
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: ownerStaff, diagramId: id, userShipId: HULL.ghost, col: 0, row: 0 }))).toMatchObject(PRIVATE);
        const { nodeId } = await D.placeNode({ organizationId: ORG, actor: ownerStaff, diagramId: id, col: 0, row: 0, wantSize: 'small' });
        expect(await refusalOf(D.placeNode({ organizationId: ORG, actor: ownerStaff, nodeId, userShipId: HULL.ghost }))).toMatchObject(PRIVATE);
        expect(h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === id)).toMatchObject([{ user_ship_id: null, want_size: 'small', want_capability: null }]);
    });

    it('refuses another org’s hull, a gone owner’s and a Client’s the same way; a retired one in words', async () => {
        const id = await blank();
        for (const hull of [HULL.foreign, HULL.leftover, HULL.clientShip, 99_999]) expect(await refusalOf(place(id, hull))).toMatchObject(SHIP_NOT_FOUND);
        expect(await refusalOf(place(id, HULL.sold))).toMatchObject({ code: 'HULL_RETIRED', words: 'That ship is retired.' });
        expect(h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === id)).toHaveLength(0);
    });
});

describe('another org’s records, refused before anything is written', () => {
    it('another org’s diagram is the ONE not found to every writer and as a source', async () => {
        const before = h.db.writes().length;
        for (const p of [
            D.renameDiagram({ organizationId: ORG, actor: officer, diagramId: DGM.other, name: 'Ours now' }),
            D.archiveDiagram({ organizationId: ORG, actor: officer, diagramId: DGM.other }),
            D.saveTemplate({ organizationId: ORG, actor: officer, diagramId: DGM.other }),
            D.addElement({ organizationId: ORG, actor: officer, diagramId: DGM.other, name: 'X', col: 0, row: 0, cols: 1, rows: 1 }),
            D.placeNode({ organizationId: ORG, actor: officer, diagramId: DGM.other, col: 20, row: 20, wantSize: 'small' }),
            D.createDiagram({ organizationId: ORG, actor: officer, name: 'Copy', kind: 'task', from: `diagram:${DGM.other}` }),
            D.renameDiagram({ organizationId: ORG, actor: officer, diagramId: "x' OR 1=1", name: 'X' }),
        ]) expect(await refusalOf(p)).toMatchObject(NOT_FOUND);
        expect(h.db.writes().length).toBe(before);
        expect(h.db.tables.fleet_diagrams.find((d) => d.id === DGM.other)).toMatchObject({ name: 'Their plan', archived_at: null });
    });

    it('another org’s element and slot are the ONE not found; so is an element of another diagram of this org', async () => {
        const id = await blank();
        const mine = await blank();
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: mine, name: 'Wing', col: 0, row: 0, cols: 4, rows: 4 });
        const { nodeId } = await D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, col: 10, row: 10, wantSize: 'small' });
        for (const p of [
            D.updateElement({ organizationId: ORG, actor: officer, elementId: DGM.otherElement, name: 'Ours' }),
            D.removeElement({ organizationId: ORG, actor: officer, elementId: DGM.otherElement }),
            D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, col: 0, row: 0, wantSize: 'small', elementId: DGM.otherElement }),
            D.placeNode({ organizationId: ORG, actor: officer, diagramId: id, col: 0, row: 0, wantSize: 'small', elementId }),
            D.moveNode({ organizationId: ORG, actor: officer, nodeId, col: 1, row: 1, elementId, expectedAt: { col: 10, row: 10 } }),
            D.moveNode({ organizationId: ORG, actor: officer, nodeId: DGM.otherNode, col: 5, row: 5, expectedAt: { col: 0, row: 0 } }),
            D.clearNode({ organizationId: ORG, actor: officer, nodeId: DGM.otherNode }),
            D.setNodeWant({ organizationId: ORG, actor: officer, nodeId: DGM.otherNode, wantSize: 'small' }),
            D.placeNode({ organizationId: ORG, actor: officer, nodeId: DGM.otherNode, userShipId: HULL.albatross }),
        ]) expect(await refusalOf(p)).toMatchObject(NOT_FOUND);
        expect(h.db.tables.fleet_diagram_nodes.find((n) => n.id === DGM.otherNode)).toMatchObject({ user_ship_id: 9, col: 0, row: 0, want_size: 'large' });
        expect(h.db.tables.fleet_diagram_elements.find((e) => e.id === DGM.otherElement)).toMatchObject({ name: 'Theirs' });
        expect(h.db.tables.fleet_diagram_nodes.find((n) => n.id === nodeId)).toMatchObject({ element_id: null, col: 10, row: 10 });
    });

    it('another org’s command group is refused on add and on update, before the write', async () => {
        const id = await blank();
        expect(await refusalOf(D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'X', col: 0, row: 0, cols: 2, rows: 2, fleetGroupId: OTHER_GROUP })))
            .toMatchObject({ kind: 'security', words: 'Command group not found.' });
        expect(h.db.tables.fleet_diagram_elements.filter((e) => e.diagram_id === id)).toHaveLength(0);
        const { elementId } = await D.addElement({ organizationId: ORG, actor: officer, diagramId: id, name: 'X', col: 0, row: 0, cols: 2, rows: 2, fleetGroupId: GROUP });
        expect(await refusalOf(D.updateElement({ organizationId: ORG, actor: officer, elementId, fleetGroupId: OTHER_GROUP }))).toMatchObject({ words: 'Command group not found.' });
        expect(h.db.tables.fleet_diagram_elements.find((e) => e.id === elementId)).toMatchObject({ fleet_group_id: GROUP });
    });

    it('an operation is drawn from only when the actor reads it in full through its projection; another org’s never', async () => {
        const OP_NOT_FOUND = { kind: 'security', words: 'Operation not found.' };
        const from = (actor: typeof officer, op: string) => D.createDiagram({ organizationId: ORG, actor, name: 'ORBAT', kind: 'task', from: `operation:${op}` });
        const before = h.db.tables.fleet_diagrams.length;
        // Another org's, unknown, malformed: refused for fleet and operations staff alike.
        for (const op of [OP_OTHER, '77777777-7777-4777-8777-777777777777', 'nope']) expect(await refusalOf(from(officer, op))).toMatchObject(OP_NOT_FOUND);
        // Over the actor's clearance (fleet:manage without operations:manage, so no host-org bypass), and a draft they
        // neither run nor sit on: the projection hides both.
        expect(await refusalOf(from(STAFF_ONLY, OP_SECRET))).toMatchObject(OP_NOT_FOUND);
        expect(await refusalOf(from(STAFF_ONLY, OP_DRAFT))).toMatchObject(OP_NOT_FOUND);
        // Without operations:view at all, even as the operation's owner (its staff).
        expect(await refusalOf(from({ ...STAFF_ONLY, permissions: ['fleet:view', 'fleet:manage'] }, OP))).toMatchObject(OP_NOT_FOUND);
        // A PIN operation they are off the roster of is the stub: no ships read.
        h.db.tables.operations.find((o) => o.id === OP)!.owner_id = M.admin;
        h.db.tables.operations.find((o) => o.id === OP)!.is_special = true;
        expect(await refusalOf(from(STAFF_ONLY, OP))).toMatchObject(OP_NOT_FOUND);
        expect(h.db.tables.fleet_diagrams.length).toBe(before);
        // With Operations off no operation is drawn from, whoever runs it.
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        expect(await refusalOf(from(officer, OP_DRAFT))).toMatchObject(OP_NOT_FOUND);
        expect(h.db.tables.fleet_diagrams.length).toBe(before);
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = {};
        cache.clear();
        // On the roster, the PIN operation reads in full; the draft too once they sit on it.
        h.db.tables.operation_participants.push({ operation_id: OP, user_id: M.officer }, { operation_id: OP_DRAFT, user_id: M.officer });
        await from(STAFF_ONLY, OP);
        await from(STAFF_ONLY, OP_DRAFT);
        expect(h.db.tables.fleet_diagrams.length).toBe(before + 2);
    });
});

describe('a withheld hull’s slot is never described: its want is the hull’s own size and role', () => {
    const tileAt = async (diagramId: string, col: number, row: number) => {
        const v = await R.readDiagram(ORG, A.peer, diagramId);
        return (v!.layout as { nodes: Array<{ col: number; row: number; tile: unknown }> }).nodes.find((n) => n.col === col && n.row === row)?.tile;
    };
    /** MERCY (the owner's Cutlass Red, small, medical) placed by fleet staff, then made Private by its owner. */
    async function withheldMercy(): Promise<{ id: string; nodeId: string }> {
        const id = await blank();
        const { nodeId } = await place(id, HULL.mercy, 0, 0);
        h.db.tables.user_ships.find((s) => s.id === HULL.mercy)!.claim_level = 'private';
        expect(await tileAt(id, 0, 0)).toEqual({ kind: 'withheld' });
        return { id, nodeId };
    }

    it('a copy and a template leave it out and count it; a gone owner’s hull too', async () => {
        const { id } = await withheldMercy();
        h.db.tables.fleet_diagram_nodes.push({ id: READ_NODE(40), organization_id: ORG, diagram_id: id, element_id: null, user_ship_id: HULL.leftover, want_capability: 'escort', want_size: 'medium', col: 10, row: 10, sort_order: 40 });
        const copy = await D.createDiagram({ organizationId: ORG, actor: officer, name: 'Copy', from: `diagram:${id}` });
        const tpl = await D.saveTemplate({ organizationId: ORG, actor: officer, diagramId: id, name: 'Tpl' });
        for (const made of [copy, tpl]) {
            expect(made.leftOut).toBe(2);
            expect(h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === made.diagramId)).toHaveLength(0);
            expect(await tileAt(made.diagramId, 0, 0)).toBeUndefined();
        }
    });

    it('clear_node takes the slot away rather than leave an empty slot of its size and role', async () => {
        const { id, nodeId } = await withheldMercy();
        expect(await D.clearNode({ organizationId: ORG, actor: officer, nodeId })).toEqual({ nodeId, removed: true });
        expect(h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === id)).toHaveLength(0);
    });

    it('retiring a member’s Private ship takes its slots with it', async () => {
        const id = await blank();
        h.db.tables.fleet_diagram_nodes.push({ id: READ_NODE(41), organization_id: ORG, diagram_id: id, element_id: null, user_ship_id: HULL.ghost, want_capability: 'medical', want_size: 'small', col: 0, row: 0, sort_order: 0 });
        await reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.ghost, reason: 'sold', confirmName: 'GHOST' });
        expect(h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === id)).toHaveLength(0);
        expect(h.db.emits).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'fleet_update', payload: { diagramId: id } })]));
    });
});

describe('a retired hull leaves its want', () => {
    it('retire takes the hull off every slot of every diagram; each slot keeps the size and role it had', async () => {
        const a = await blank();
        const b = await blank();
        // Another org's slot naming the same hull id (039's org-pair key forbids it; the write is org-scoped anyway).
        h.db.tables.fleet_diagram_nodes.find((n) => n.id === DGM.otherNode)!.user_ship_id = HULL.workhorse;
        await place(a, HULL.workhorse, 0, 0);
        await place(b, HULL.workhorse, 5, 5);
        await reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' });
        const slots = h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === a || n.diagram_id === b);
        expect(slots.map((n) => [n.user_ship_id, n.want_size, n.want_capability])).toEqual([[null, 'snub', 'transport_salvage'], [null, 'snub', 'transport_salvage']]);
        expect(h.db.emits).toEqual(expect.arrayContaining([
            expect.objectContaining({ event: 'fleet_update', payload: { diagramId: a } }),
            expect.objectContaining({ event: 'fleet_update', payload: { diagramId: b } }),
        ]));
        // Another org's slot is untouched.
        expect(h.db.tables.fleet_diagram_nodes.find((n) => n.id === DGM.otherNode)).toMatchObject({ user_ship_id: HULL.workhorse });
    });

    it('the clear runs before the archive and fails closed: a failed clear leaves the hull live and on its diagram', async () => {
        const a = await blank();
        await place(a, HULL.workhorse, 0, 0);
        h.db.failNext.push({ table: 'fleet_diagram_nodes', verb: 'update' });
        await expect(reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' })).rejects.toThrow();
        expect(h.db.tables.user_ships.find((s) => s.id === HULL.workhorse)).toMatchObject({ archived_at: null });
        expect(h.db.tables.fleet_diagram_nodes.find((n) => n.diagram_id === a)).toMatchObject({ user_ship_id: HULL.workhorse });
    });

    it('a placement that lands after the retire gives the hull up again and is refused in words', async () => {
        const a = await blank();
        // The hull is read live, then retired before the slot is written: archive it from inside the slot insert.
        const hull = h.db.tables.user_ships.find((s) => s.id === HULL.albatross)!;
        let armed = true;
        const realPush = h.db.tables.fleet_diagram_nodes.push.bind(h.db.tables.fleet_diagram_nodes);
        h.db.tables.fleet_diagram_nodes.push = (...rows: Row[]) => {
            if (armed) { armed = false; Object.assign(hull, { archived_at: new Date().toISOString(), archive_reason: 'sold', status: 'Sold' }); }
            return realPush(...rows);
        };
        expect(await refusalOf(place(a, HULL.albatross))).toMatchObject({ code: 'HULL_RETIRED' });
        expect(h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === a)).toMatchObject([{ user_ship_id: null, want_size: 'large' }]);
    });
});

// =============================================================================
// Part 2: the reads (lib/db/fleetDiagramReads.ts)
// =============================================================================
// A member's Private hull is one withheld tile for EVERY reader, its owner too: counted, never named or described (no
// hull, model, size or role on the tile); so is a hull whose owner left. Every operation field goes through the
// reader's projection: a draft, an operation over their clearance and a PIN operation's stub leave no trace on the
// diagram or its card (not even "attached"). A missing, archived or another org's diagram is the ONE null (404).
// =============================================================================

const R = await import('../lib/db/fleetDiagramReads');
const { PRIVATE_WORDS } = W;
const READ_NODE = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A diagram with GHOST (the owner's Private), HIDDEN (the peer's Private), LEFTOVER (a gone member's), MERCY and
 *  ALBATROSS (the owner's, shared) and one empty slot, written as rows (placement refuses the first three). */
async function board(): Promise<string> {
    const id = await blank();
    const node = (i: number, userShipId: number | null): Row => ({
        id: READ_NODE(i), organization_id: ORG, diagram_id: id, element_id: null, user_ship_id: userShipId,
        want_capability: userShipId === null ? 'medical' : 'combat', want_size: 'capital', col: i * 5, row: 20, sort_order: i,
    });
    h.db.tables.fleet_diagram_nodes.push(
        node(1, HULL.ghost), node(2, HULL.hidden), node(3, HULL.leftover), node(4, HULL.mercy), node(5, HULL.albatross), node(6, null),
    );
    return id;
}
const withheldIds: number[] = [HULL.ghost, HULL.hidden, HULL.leftover];
const READERS = [A.owner, A.peer, officer, A.admin];
const setOp = (diagramId: string, op: string | null) => { h.db.tables.fleet_diagrams.find((d) => d.id === diagramId)!.operation_id = op; };
type Ok<T> = Extract<T, { status: 'ok' }>;
const layoutOf = (v: Awaited<ReturnType<typeof R.readDiagram>>) => v!.layout as Ok<NonNullable<typeof v>['layout']>;

describe('a private hull on a diagram is one withheld tile, for every reader', () => {
    it('never named or described, counted, its owner’s own included: the record', async () => {
        const id = await board();
        for (const reader of READERS) {
            const v = await R.readDiagram(ORG, reader, id);
            expect(v?.layout.status).toBe('ok');
            const layout = layoutOf(v);
            expect(layout.withheld).toBe(3);
            const held = layout.nodes.filter((n) => n.tile.kind === 'withheld');
            expect(held.map((n) => n.id).sort()).toEqual([READ_NODE(1), READ_NODE(2), READ_NODE(3)].sort());
            for (const n of held) expect(n.tile).toEqual({ kind: 'withheld' });
            const hulls = layout.nodes.flatMap((n) => (n.tile.kind === 'hull' ? [n.tile.hull.id] : []));
            expect(hulls.sort()).toEqual([HULL.mercy, HULL.albatross].sort());
            expect(hulls.some((x) => withheldIds.includes(x))).toBe(false);
            const text = JSON.stringify(v);
            for (const w of [...PRIVATE_WORDS, 'LEFTOVER']) expect(text, `${reader.id} reads ${w}`).not.toContain(w);
        }
    });

    it('the library counts it, never names it: ships, slots and withheld for every reader', async () => {
        const id = await board();
        for (const reader of READERS) {
            const lib = await R.readDiagramLibrary(ORG, reader);
            expect(lib.diagrams.status).toBe('ok');
            const card = (lib.diagrams as Ok<typeof lib.diagrams>).rows.find((c) => c.id === id);
            expect(card).toMatchObject({ ships: 2, slots: 1, withheld: 3 });
            for (const w of PRIVATE_WORDS) expect(JSON.stringify(lib)).not.toContain(w);
        }
    });
});

describe('every operation field through the reader’s projection', () => {
    async function onDraft(): Promise<string> {
        const id = await board();
        setOp(id, OP_DRAFT);
        h.db.tables.operation_participants.push(
            { operation_id: OP_DRAFT, user_id: M.owner, user_ship_id: HULL.mercy },
            { operation_id: OP_DRAFT, user_id: M.other, user_ship_id: HULL.mercy },
        );
        return id;
    }

    it('a draft’s diagram is no trace to a reader it withholds, not even "attached": the ONE 404 and no card', async () => {
        const id = await onDraft();
        const loose = await board();
        expect(await R.readDiagram(ORG, A.peer, id)).toBeNull();
        const lib = await R.readDiagramLibrary(ORG, A.peer);
        const rows = (lib.diagrams as Ok<typeof lib.diagrams>).rows;
        expect(rows.find((c) => c.id === id)).toBeUndefined();
        expect(rows.find((c) => c.id === loose)).toBeDefined();
        for (const w of ['DRAFTY', OP_DRAFT, id]) expect(JSON.stringify(lib)).not.toContain(w);
    });

    it('the library page keeps its cursor past a card it leaves out', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 26; i++) ids.push(await blank());
        // The newest change first: the 25th of the page is attached to the draft the peer is not admitted to.
        h.db.tables.fleet_diagrams.forEach((d, i) => { d.updated_at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(); });
        const order = [...h.db.tables.fleet_diagrams].filter((d) => d.organization_id === ORG && d.archived_at === null)
            .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        setOp(String(order[24].id), OP_DRAFT);
        const first = (await R.readDiagramLibrary(ORG, A.peer)).diagrams as Ok<Awaited<ReturnType<typeof R.readDiagramLibrary>>['diagrams']>;
        expect(first.rows).toHaveLength(24);
        expect(first.rows.map((c) => c.id)).not.toContain(order[24].id);
        expect(first.next).toBe(`${order[24].updated_at}|${order[24].id}`);
        const second = (await R.readDiagramLibrary(ORG, A.peer, R.diagramCursorOf(first.next))).diagrams as typeof first;
        expect(second.rows.map((c) => c.id)).toEqual(order.slice(25).map((d) => d.id));
    });

    it('its staff read it in full: the name, the window, the crew by id and an ally’s member under the guest label', async () => {
        const id = await onDraft();
        const v = await R.readDiagram(ORG, officer, id);
        expect(v?.operation).toMatchObject({ id: OP_DRAFT, name: 'DRAFTY', status: 'Planning' });
        expect(v?.operation?.scheduledStart).toBeTruthy();
        const mercy = layoutOf(v).nodes.find((n) => n.tile.kind === 'hull' && n.tile.hull.id === HULL.mercy)!;
        expect(mercy.tile).toMatchObject({ crew: { memberIds: [M.owner], guests: 1 } });
        expect(JSON.stringify(v)).not.toContain('Kai Other');
        const lib = await R.readDiagramLibrary(ORG, officer);
        expect((lib.diagrams as Ok<typeof lib.diagrams>).rows.find((c) => c.id === id)).toMatchObject({ operation: { id: OP_DRAFT, name: 'DRAFTY' } });
    });

    it('a seat on its roster admits the reader, as the projection does', async () => {
        const id = await onDraft();
        h.db.tables.operation_participants.push({ operation_id: OP_DRAFT, user_id: M.peer, user_ship_id: null });
        expect((await R.readDiagram(ORG, A.peer, id))?.operation).toMatchObject({ name: 'DRAFTY' });
    });

    it('over the reader’s clearance, or a PIN operation they are off the roster of: nothing', async () => {
        const id = await board();
        setOp(id, OP_SECRET);
        expect(await R.readDiagram(ORG, A.peer, id)).toBeNull();
        expect((await R.readDiagram(ORG, officer, id))?.operation).toMatchObject({ name: 'BLACK LANTERN' });
        setOp(id, OP);
        h.db.tables.operations.find((o) => o.id === OP)!.is_special = true;
        h.db.tables.operations.find((o) => o.id === OP)!.owner_id = M.admin;
        expect(await R.readDiagram(ORG, A.peer, id)).toBeNull();
    });

    it('with Operations off the operation is withheld from every reader, its staff included', async () => {
        const id = await board();
        setOp(id, OP);
        expect((await R.readDiagram(ORG, officer, id))?.operation).toMatchObject({ name: 'RUSTED CROWN' });
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        const v = await R.readDiagram(ORG, officer, id);
        expect(v).not.toHaveProperty('operation');
        expect(v).not.toHaveProperty('achievable');
        const lib = await R.readDiagramLibrary(ORG, officer);
        expect((lib.diagrams as Ok<typeof lib.diagrams>).rows.find((c) => c.id === id)).not.toHaveProperty('operation');
    });

    it('without operations:view the operation is withheld, even from its owner', async () => {
        const id = await board();
        setOp(id, OP);
        // The officer owns OP (its staff); with operations:view they read it, without it nothing.
        expect((await R.readDiagram(ORG, STAFF_ONLY, id))?.operation).toMatchObject({ name: 'RUSTED CROWN' });
        const fleetOnly = { ...STAFF_ONLY, permissions: ['fleet:view', 'fleet:manage'] };
        expect(await R.readDiagram(ORG, fleetOnly, id)).toBeNull();
    });
});

describe('ONE 404', () => {
    it('missing, archived, another org’s and malformed are the same null', async () => {
        const id = await blank();
        await D.archiveDiagram({ organizationId: ORG, actor: officer, diagramId: id });
        for (const raw of [id, DGM.other, '99999999-9999-4999-8999-999999999999', 'nope', null]) {
            expect(await R.readDiagram(ORG, officer, raw)).toBeNull();
        }
        const lib = await R.readDiagramLibrary(ORG, officer);
        const ids = (lib.diagrams as Ok<typeof lib.diagrams>).rows.map((c) => c.id);
        expect(ids).not.toContain(id);
        expect(ids).not.toContain(DGM.other);
    });

    it('a read that fails is Unavailable, never a confident empty', async () => {
        const id = await board();
        h.db.failNext.push({ table: 'fleet_diagram_nodes', verb: 'select' });
        expect((await R.readDiagram(ORG, officer, id))?.layout).toEqual({ status: 'unavailable' });
        h.db.failNext.push({ table: 'fleet_diagram_nodes', verb: 'select' });
        expect((await R.readDiagramLibrary(ORG, officer)).diagrams).toEqual({ status: 'unavailable' });
    });
});
