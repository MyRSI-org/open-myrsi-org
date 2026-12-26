// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// attach
// =============================================================================
// A diagram is attached to an operation, or taken off it, only by someone who RUNS that operation (isOperationStaff:
// operations:manage in the host org, or its owner), never by one who merely reads it in full (a roster seat); only before
// it concludes (after, the drawing stays); one live diagram an operation; a template never. One refusal for an operation
// the actor does not run, whether missing, another org's or simply not theirs. Against the constraint-true fleet fake.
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
const { ORG, OP, OP_DRAFT, OP_OTHER, M, A, HULL, isoIn, DAY } = W;
const { refusalOf, STAFF_ONLY } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');
const R = await import('../lib/db/fleetDiagramReads');

/** A second operation of this org, run by the fleet officer (its owner). */
const OP2 = '88888888-8888-4888-8888-888888888888';
const NOT_RUN = { kind: 'security', words: D.DIAGRAM_OP_NOT_RUN };
const NOT_FOUND = { kind: 'security', words: 'Diagram not found.' };
/** Seat STAFF_ONLY (the officer: OP's and OP2's owner, no operations:manage) on the draft's roster: they read it in full. */
const seatOnDraft = () => { h.db.tables.operation_participants.push({ operation_id: OP_DRAFT, user_id: M.officer, user_ship_id: null }); };
const opRow = (id: string) => h.db.tables.operations.find((o) => o.id === id)!;
const dRow = (id: string) => h.db.tables.fleet_diagrams.find((d) => d.id === id)!;
const blank = async (name = 'Plan') => (await D.createDiagram({ organizationId: ORG, actor: A.officer, name, kind: 'task', from: 'blank' })).diagramId;
const attach = (actor: typeof A.officer, diagramId: string, operationId: string | null) => D.attachDiagram({ organizationId: ORG, actor, diagramId, operationId });

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    h.db.tables.operations.push({ id: OP2, organization_id: ORG, name: 'SECOND WIND', status: 'Scheduled', owner_id: M.officer, clearance_level: 0, is_special: false, type: 'Rescue', scheduled_start: isoIn(5 * DAY), scheduled_end: isoIn(5 * DAY + 3_600_000) });
    cache.clear();
});

describe('who may attach: the operation’s staff, not its readers', () => {
    it('a fleet officer who reads the operation in full (on its roster) but does not run it is refused, nothing written', async () => {
        const id = await blank();
        // The peer with fleet:manage and operations:view, seated on the draft: they read it in FULL (the projection's
        // roster rule), and on OP (scheduled, clearance 0) too. Neither is theirs to run.
        const reader = { ...A.peer, permissions: [...A.peer.permissions, 'fleet:manage'] };
        h.db.tables.operation_participants.push({ operation_id: OP_DRAFT, user_id: M.peer, user_ship_id: null });
        const before = h.db.writes('fleet_diagrams').length;
        for (const op of [OP, OP_DRAFT]) expect(await refusalOf(attach(reader, id, op))).toMatchObject(NOT_RUN);
        expect(h.db.writes('fleet_diagrams').length).toBe(before);
        expect(dRow(id).operation_id).toBeNull();
    });

    it('its owner attaches without operations:manage; a holder of operations:manage attaches any of this org’s', async () => {
        const a = await blank('A');
        const b = await blank('B');
        // STAFF_ONLY is the officer without operations:manage: OP's owner, so OP's staff.
        expect(await attach(STAFF_ONLY, a, OP)).toEqual({ diagramId: a, operationId: OP });
        expect(dRow(a).operation_id).toBe(OP);
        // The draft is the Admin's: not STAFF_ONLY's to run; A.officer holds operations:manage, so it is theirs.
        expect(await refusalOf(attach(STAFF_ONLY, b, OP_DRAFT))).toMatchObject(NOT_RUN);
        await attach(A.officer, b, OP_DRAFT);
        expect(dRow(b).operation_id).toBe(OP_DRAFT);
    });

    it('another org’s operation, an unknown one and a malformed id are the same one refusal', async () => {
        const id = await blank();
        for (const op of [OP_OTHER, '77777777-7777-4777-8777-777777777777', "x' OR 1=1"]) expect(await refusalOf(attach(A.officer, id, op))).toMatchObject(NOT_RUN);
        expect(dRow(id).operation_id).toBeNull();
    });

    it('without fleet:manage nothing is attached, whoever runs the operation', async () => {
        const id = await blank();
        const opsOnly = { ...A.peer, permissions: ['fleet:view', 'operations:view', 'operations:manage'] };
        expect(await refusalOf(attach(opsOnly, id, OP))).toMatchObject({ kind: 'security', words: 'Only fleet staff can draw diagrams.' });
        expect(dRow(id).operation_id).toBeNull();
    });

    it('taking it off, or moving it, needs the staff of the operation it is on', async () => {
        const id = await blank();
        await attach(A.officer, id, OP_DRAFT);
        // STAFF_ONLY runs OP and OP2 but not the draft it sits on. Off its roster they do not read it: not theirs at all.
        expect(await refusalOf(attach(STAFF_ONLY, id, null))).toMatchObject(NOT_FOUND);
        expect(await refusalOf(attach(STAFF_ONLY, id, OP2))).toMatchObject(NOT_FOUND);
        // Seated, they read it in full and still do not run it.
        seatOnDraft();
        expect(await refusalOf(attach(STAFF_ONLY, id, null))).toMatchObject(NOT_RUN);
        expect(await refusalOf(attach(STAFF_ONLY, id, OP2))).toMatchObject(NOT_RUN);
        expect(dRow(id).operation_id).toBe(OP_DRAFT);
        await attach(A.officer, id, OP2);
        expect(dRow(id).operation_id).toBe(OP2);
        await attach(STAFF_ONLY, id, null);
        expect(dRow(id).operation_id).toBeNull();
    });
});

describe('before it closes, one an operation, never a template', () => {
    it('a concluded operation takes no diagram, and one on it stays (OP_CLOSED in words)', async () => {
        const a = await blank('A');
        const b = await blank('B');
        await attach(A.officer, a, OP);
        opRow(OP).status = 'Concluded';
        expect(await refusalOf(attach(A.officer, b, OP))).toMatchObject({ code: 'OP_CLOSED', words: 'That operation has closed.' });
        expect(await refusalOf(attach(A.officer, a, null))).toMatchObject({ code: 'OP_CLOSED' });
        expect(await refusalOf(attach(A.officer, a, OP2))).toMatchObject({ code: 'OP_CLOSED' });
        expect(dRow(a).operation_id).toBe(OP);
        expect(dRow(b).operation_id).toBeNull();
    });

    it('one live diagram an operation: a second is refused in words; archiving the first frees it', async () => {
        const a = await blank('A');
        const b = await blank('B');
        await attach(A.officer, a, OP);
        expect(await refusalOf(attach(A.officer, b, OP))).toMatchObject({ code: 'OP_HAS_DIAGRAM', words: 'That operation already has a diagram.' });
        expect(dRow(b).operation_id).toBeNull();
        await D.archiveDiagram({ organizationId: ORG, actor: A.officer, diagramId: a });
        await attach(A.officer, b, OP);
        expect(dRow(b).operation_id).toBe(OP);
    });

    it('archiving a live operation’s diagram needs its staff; once it has closed any fleet officer, the operation kept as the record', async () => {
        const id = await blank();
        await attach(A.officer, id, OP_DRAFT);
        const archive = (actor: typeof A.officer, diagramId: string) => D.archiveDiagram({ organizationId: ORG, actor, diagramId });
        // Off the draft's roster STAFF_ONLY does not read it: the ONE not found, never "attached".
        expect(await refusalOf(archive(STAFF_ONLY, id))).toMatchObject(NOT_FOUND);
        // Seated they read it, and do not run it: archive's own words.
        seatOnDraft();
        expect(await refusalOf(archive(STAFF_ONLY, id))).toMatchObject({ kind: 'security', words: D.DIAGRAM_ARCHIVE_NOT_RUN });
        expect(dRow(id)).toMatchObject({ operation_id: OP_DRAFT, archived_at: null });
        // Closed: the drawing stays, archived by a fleet officer who does not run it, its operation kept.
        opRow(OP_DRAFT).status = 'Concluded';
        await archive(STAFF_ONLY, id);
        expect(dRow(id)).toMatchObject({ operation_id: OP_DRAFT, archived_by: M.officer });
        expect(dRow(id).archived_at).not.toBeNull();
        // Its staff archive one on a live operation; a fleet officer who reads it and does not run it may not.
        const live = await blank('Live');
        await attach(A.officer, live, OP2);
        opRow(OP2).owner_id = M.admin;
        expect(await refusalOf(archive(STAFF_ONLY, live))).toMatchObject({ kind: 'security', words: D.DIAGRAM_ARCHIVE_NOT_RUN });
        await archive(A.officer, live);
        expect(dRow(live)).toMatchObject({ operation_id: OP2 });
        expect(dRow(live).archived_at).not.toBeNull();
        // One on no operation is any fleet officer's to archive.
        const loose = await blank('Loose');
        await archive(STAFF_ONLY, loose);
        expect(dRow(loose).archived_at).not.toBeNull();
    });

    it('archive is a compare-and-set on the operation it was on: attached elsewhere meanwhile is STALE, and it stays', async () => {
        const id = await blank();
        await attach(A.officer, id, OP);
        const client = h.db.client as unknown as { from: (t: string) => unknown };
        const realFrom = client.from.bind(client);
        let armed = true;
        const spy = vi.spyOn(client, 'from').mockImplementation((t: string) => {
            if (t === 'operations' && armed) { armed = false; dRow(id).operation_id = OP2; }
            return realFrom(t);
        });
        try {
            expect(await refusalOf(D.archiveDiagram({ organizationId: ORG, actor: A.officer, diagramId: id }))).toMatchObject({ code: 'STALE' });
        } finally { spy.mockRestore(); }
        expect(dRow(id)).toMatchObject({ operation_id: OP2, archived_at: null });
    });

    it('with Operations off nothing is attached or taken off, whoever runs it', async () => {
        const id = await blank();
        const other = await blank('B');
        await attach(A.officer, id, OP);
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        expect(await refusalOf(attach(A.officer, other, OP2))).toMatchObject(NOT_RUN);
        expect(await refusalOf(attach(A.officer, id, null))).toMatchObject(NOT_RUN);
        // A loose one's "take it off" too: every diagram reads as loose, so the answer never tells which are attached.
        expect(await refusalOf(attach(A.officer, other, null))).toMatchObject(NOT_RUN);
        expect(dRow(other).operation_id).toBeNull();
        expect(dRow(id).operation_id).toBe(OP);
    });

    it('with Operations off an attached diagram reads as loose to every fleet reader and any fleet officer archives it', async () => {
        const id = await blank();
        await attach(A.officer, id, OP);
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        // A fleet officer who does not run OP (and an Admin) read it, and archive it; its operation stays as the record.
        const notStaff = { ...A.peer, permissions: [...A.peer.permissions, 'fleet:manage'] };
        for (const reader of [notStaff, A.admin]) {
            const v = await R.readDiagram(ORG, reader, id);
            expect(v?.id).toBe(id);
            expect(v).not.toHaveProperty('operation');
        }
        await D.archiveDiagram({ organizationId: ORG, actor: notStaff, diagramId: id });
        expect(dRow(id)).toMatchObject({ operation_id: OP, archived_by: M.peer });
        expect(dRow(id).archived_at).not.toBeNull();
    });

    it('200 diagrams on closed operations never lock the org out: any fleet officer archives one and a new one is drawn', async () => {
        const uuid = (p: string, n: number) => `${p}-0000-4000-8000-${String(n).padStart(12, '0')}`;
        for (let i = 1; i <= 200; i++) {
            const opId = uuid('a0000000', i);
            h.db.tables.operations.push({ id: opId, organization_id: ORG, name: `OLD ${i}`, status: 'Concluded', owner_id: M.admin, clearance_level: 0, is_special: false, type: 'Rescue', scheduled_start: isoIn(-10 * DAY), scheduled_end: isoIn(-10 * DAY + 3_600_000) });
            h.db.tables.fleet_diagrams.push({ id: uuid('b1000000', i), organization_id: ORG, name: `Old ${i}`, kind: 'task', is_template: false, from_template: null, operation_id: opId,
                created_by: M.admin, updated_by: M.admin, archived_by: null, created_at: null, updated_at: isoIn(-DAY), archived_at: null, unachievable_told_at: null });
        }
        const create = () => D.createDiagram({ organizationId: ORG, actor: STAFF_ONLY, name: 'New', kind: 'task', from: 'blank' });
        expect(await refusalOf(create())).toMatchObject({ code: 'DIAGRAMS_FULL' });
        // Taking it off a closed operation stays refused (the drawing stays); archiving it is any fleet officer's.
        expect(await refusalOf(attach(A.admin, uuid('b1000000', 1), null))).toMatchObject({ code: 'OP_CLOSED' });
        await D.archiveDiagram({ organizationId: ORG, actor: STAFF_ONLY, diagramId: uuid('b1000000', 1) });
        expect(dRow(uuid('b1000000', 1)).operation_id).toBe(uuid('a0000000', 1));
        expect((await create()).diagramId).toBeTruthy();
    });

    it('a template is never attached', async () => {
        const id = await blank();
        const { diagramId: t } = await D.saveTemplate({ organizationId: ORG, actor: A.officer, diagramId: id, name: 'Shape' });
        expect(await refusalOf(attach(A.officer, t, OP))).toMatchObject({ code: 'TEMPLATE_ATTACH' });
        expect(dRow(t).operation_id).toBeNull();
    });

    it('an attach clears the once-a-day stamp, touches the diagram and says so by id alone', async () => {
        const id = await blank();
        dRow(id).unachievable_told_at = isoIn(-3_600_000);
        h.db.emits.length = 0;
        await attach(A.officer, id, OP);
        expect(dRow(id)).toMatchObject({ operation_id: OP, unachievable_told_at: null, updated_by: M.officer });
        expect(h.db.emits).toEqual([expect.objectContaining({ event: 'fleet_update', payload: { diagramId: id } })]);
    });

    it('a compare-and-set on the operation it was on: an attach that lost the race is STALE and writes nothing', async () => {
        const id = await blank();
        // Read as unattached; attached to the draft by someone else after the read and before this write lands.
        const client = h.db.client as unknown as { from: (t: string) => unknown };
        const realFrom = client.from.bind(client);
        let armed = true;
        const spy = vi.spyOn(client, 'from').mockImplementation((t: string) => {
            if (t === 'operations' && armed) { armed = false; dRow(id).operation_id = OP_DRAFT; }
            return realFrom(t);
        });
        try {
            expect(await refusalOf(attach(A.officer, id, OP))).toMatchObject({ code: 'STALE' });
        } finally { spy.mockRestore(); }
        expect(dRow(id).operation_id).toBe(OP_DRAFT);
    });
});

describe('a diagram on an operation the actor does not read in full is not theirs at all (no writer says "attached")', () => {
    it('every writer answers the ONE not found and writes nothing; seated on its roster they reach it', async () => {
        const id = await blank();
        const { elementId } = await D.addElement({ organizationId: ORG, actor: A.officer, diagramId: id, name: 'Lead', col: 0, row: 0, cols: 10, rows: 10 });
        const slot = (await D.placeNode({ organizationId: ORG, actor: A.officer, diagramId: id, elementId, col: 1, row: 1, wantSize: 'small' })).nodeId;
        await attach(A.officer, id, OP_DRAFT);
        const o = { organizationId: ORG, actor: STAFF_ONLY };
        const calls: Array<[string, () => Promise<unknown>]> = [
            ['rename', () => D.renameDiagram({ ...o, diagramId: id, name: 'x' })],
            ['archive', () => D.archiveDiagram({ ...o, diagramId: id })],
            ['save_template', () => D.saveTemplate({ ...o, diagramId: id })],
            ['create from it', () => D.createDiagram({ ...o, name: 'x', from: `diagram:${id}` })],
            ['add_element', () => D.addElement({ ...o, diagramId: id, name: 'x', col: 20, row: 20, cols: 2, rows: 2 })],
            ['update_element', () => D.updateElement({ ...o, elementId, name: 'x' })],
            ['remove_element', () => D.removeElement({ ...o, elementId })],
            ['place_node', () => D.placeNode({ ...o, diagramId: id, col: 30, row: 30, wantSize: 'small' })],
            ['fill a slot', () => D.placeNode({ ...o, nodeId: slot, userShipId: HULL.apollo })],
            ['move_node', () => D.moveNode({ ...o, nodeId: slot, col: 2, row: 2, expectedAt: { col: 1, row: 1 } })],
            ['clear_node', () => D.clearNode({ ...o, nodeId: slot, remove: true })],
            ['set_node_want', () => D.setNodeWant({ ...o, nodeId: slot, wantSize: 'medium' })],
            ['attach elsewhere', () => attach(STAFF_ONLY, id, OP)],
            ['take off', () => attach(STAFF_ONLY, id, null)],
            ['book_diagram', () => D.bookDiagram({ ...o, diagramId: id })],
            ['heartbeat', () => D.diagramHeartbeat({ ...o, diagramId: id })],
            ['end_edit', () => D.endDiagramEdit({ ...o, diagramId: id })],
        ];
        const tables = () => JSON.stringify(['fleet_diagrams', 'fleet_diagram_elements', 'fleet_diagram_nodes', 'fleet_diagram_editors', 'fleet_bookings'].map((t) => h.db.tables[t]));
        const before = tables();
        for (const [label, call] of calls) expect(await refusalOf(call()), label).toMatchObject(NOT_FOUND);
        expect(tables()).toBe(before);
        seatOnDraft();
        expect(await D.renameDiagram({ ...o, diagramId: id, name: 'Seen' })).toEqual({ diagramId: id, name: 'Seen' });
        expect(await D.setNodeWant({ ...o, nodeId: slot, wantSize: 'medium' })).toEqual({ nodeId: slot });
    });
});
