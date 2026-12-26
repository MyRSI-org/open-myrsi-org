// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Achievable and hollow and the clock's half 7
// =============================================================================
// A diagram stops being achievable when a ship on it is in repair, destroyed, retired, on loan over the operation's time
// or booked elsewhere then; an empty slot or a ship needing work does not count. A group with slots but no flyable ship
// is hollow. Half 7 assesses diagrams attached to operations starting within 7 days, claims each one it tells (claim-
// first: two ticks at once tell once), at most once a day, its author and each affected group's commander (live, off
// the Client role, fleet:view, operations:view or manage, and the operation's projection), never of a ship withheld for
// every reader, never with Operations off, reading every operation ahead past PostgREST's 1,000 cut.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    hook: { staleNode: null as string | null, staleAt: null as { col: number; row: number } | null },
    viewers: new Set<number>(),
    opsView: new Set<number>(),
    opsManage: new Set<number>(),
    hidden: new Set<number>(),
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
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) =>
        (permission === 'fleet:view' && h.viewers.has(userId))
        || (permission === 'operations:view' && h.opsView.has(userId))
        || (permission === 'operations:manage' && h.opsManage.has(userId)),
}));
vi.mock('../lib/db/opPhase.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/opPhase')>()),
    memberSeesOperation: async (_g: unknown, userId: number) => !h.hidden.has(userId),
}));

const W = await import('./fixtures/fleetDiagramWorld');
const { ORG, OP, OP_SECRET, M, HULL, A, GROUP, isoIn, DAY, HOUR } = W;
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');
const R = await import('../lib/db/fleetDiagramReads');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');
const P = await import('../lib/fleet/diagrams');

const NODE = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ELEMENT = 'c1000000-0000-4000-8000-000000000001';
let diagramId = '';
const hull = (id: number) => h.db.tables.user_ships.find((s) => s.id === id)!;
const dRow = () => h.db.tables.fleet_diagrams.find((d) => d.id === diagramId)!;
const told = () => h.db.tables.notifications.filter((n) => n.type === 'fleet_diagram_unachievable');
type Ok<T> = Extract<T, { status: 'ok' }>;

/** OP's diagram, drawn by the officer: a group linked to GROUP (commanded by the Admin) holding APOLLO (org-owned) and
 *  an empty slot, and MERCY (the owner's, pledged) loose. */
async function seedBoard(): Promise<void> {
    diagramId = (await D.createDiagram({ organizationId: ORG, actor: A.officer, name: 'Lift', kind: 'task', from: 'blank' })).diagramId;
    await D.attachDiagram({ organizationId: ORG, actor: A.officer, diagramId, operationId: OP });
    h.db.tables.fleet_groups.find((g) => g.id === GROUP)!.commander_id = M.admin;
    h.db.tables.fleet_diagram_elements.push({ id: ELEMENT, organization_id: ORG, diagram_id: diagramId, name: 'Lead', purpose: '', col: 0, row: 0, cols: 20, rows: 10, sort_order: 0, fleet_group_id: GROUP });
    const node = (i: number, userShipId: number | null, element: string | null, col: number): Row => ({
        id: NODE(i), organization_id: ORG, diagram_id: diagramId, element_id: element, user_ship_id: userShipId,
        want_capability: null, want_size: 'large', col, row: element ? 0 : 20, sort_order: i,
    });
    h.db.tables.fleet_diagram_nodes.push(node(1, HULL.apollo, ELEMENT, 0), node(2, null, ELEMENT, 5), node(3, HULL.mercy, null, 0));
}

const read = async (reader = A.officer) => {
    const v = await R.readDiagram(ORG, reader, diagramId);
    return { v: v!, layout: v!.layout as Ok<NonNullable<typeof v>['layout']> };
};
const reasonsOf = (layout: Awaited<ReturnType<typeof read>>['layout'], userShipId: number) => {
    const n = layout.nodes.find((x) => x.tile.kind === 'hull' && x.tile.hull.id === userShipId);
    return n && n.tile.kind === 'hull' ? n.tile.reasons : null;
};

beforeEach(async () => {
    W.seedDiagramWorld(h.db);
    h.sent.length = 0;
    h.viewers = new Set([M.officer, M.admin, M.owner, M.peer]);
    h.opsView = new Set([M.officer, M.admin, M.owner, M.peer]);
    h.opsManage = new Set();
    h.hidden = new Set();
    cache.clear();
    await seedBoard();
});

describe('the rules, pure', () => {
    const base = { condition: 'flyable' as const, retired: false, onLoanThen: false, bookedElsewhereThen: false };
    it('each reason, and what never counts', () => {
        expect(P.nodeUnachievableReasons(base)).toEqual([]);
        expect(P.nodeUnachievableReasons({ ...base, condition: 'needs_work' })).toEqual([]);
        expect(P.nodeUnachievableReasons({ ...base, condition: 'in_repair' })).toEqual(['in_repair']);
        expect(P.nodeUnachievableReasons({ ...base, condition: 'destroyed' })).toEqual(['destroyed']);
        expect(P.nodeUnachievableReasons({ ...base, retired: true })).toEqual(['retired']);
        expect(P.nodeUnachievableReasons({ ...base, onLoanThen: true })).toEqual(['on_loan']);
        expect(P.nodeUnachievableReasons({ ...base, bookedElsewhereThen: true })).toEqual(['booked_elsewhere']);
        expect(P.nodeUnachievableReasons({ ...base, onLoanThen: null, bookedElsewhereThen: null })).toEqual([]);
    });
    it('a diagram: false on any reason; true over empty slots; could-not-tell over a withheld ship', () => {
        expect(P.diagramAchievable(['empty', [], []])).toBe(true);
        expect(P.diagramAchievable(['empty', ['in_repair'], 'withheld'])).toBe(false);
        expect(P.diagramAchievable(['empty', [], 'withheld'])).toBeNull();
        expect(P.diagramAchievable([])).toBe(true);
    });
    it('a group: hollow with slots and no flyable ship; never with none; could-not-tell over a withheld ship', () => {
        expect(P.elementHollow([])).toBe(false);
        expect(P.elementHollow(['empty'])).toBe(true);
        expect(P.elementHollow(['empty', { flyable: false }])).toBe(true);
        expect(P.elementHollow(['empty', { flyable: true }])).toBe(false);
        expect(P.elementHollow(['empty', 'withheld'])).toBeNull();
        expect(P.tileFlyable({ condition: 'needs_work', retired: false })).toBe(false);
        expect(P.tileFlyable({ condition: 'flyable', retired: true })).toBe(false);
    });
    it('windows overlap half-open; an open end runs for ever', () => {
        expect(P.windowsOverlap({ start: 0, end: 10 }, { start: 10, end: 20 })).toBe(false);
        expect(P.windowsOverlap({ start: 0, end: 11 }, { start: 10, end: 20 })).toBe(true);
        expect(P.windowsOverlap({ start: 0, end: null }, { start: 10, end: 20 })).toBe(true);
    });
});

describe('the read: reasons and achievable for a reader the operation admits', () => {
    it('all flyable: achievable, no reasons; a ship needing work does not count', async () => {
        hull(HULL.mercy).condition = 'needs_work';
        const { v, layout } = await read();
        expect(v.achievable).toBe(true);
        expect(reasonsOf(layout, HULL.mercy)).toEqual([]);
    });

    it('in repair or destroyed: not achievable, the reason on the ship', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        let { v, layout } = await read();
        expect(v.achievable).toBe(false);
        expect(reasonsOf(layout, HULL.apollo)).toEqual(['in_repair']);
        hull(HULL.apollo).condition = 'destroyed';
        ({ v, layout } = await read());
        expect(reasonsOf(layout, HULL.apollo)).toEqual(['destroyed']);
        expect(v.achievable).toBe(false);
    });

    it('booked elsewhere across the window counts; a booking for this operation does not', async () => {
        const held = (holderId: string): Row => ({
            id: `b0000000-0000-4000-8000-00000000000${holderId === OP ? 1 : 2}`, organization_id: ORG, user_ship_id: HULL.apollo, holder_kind: 'operation',
            holder_id: holderId, starts_at: isoIn(2 * DAY - HOUR), ends_at: isoIn(2 * DAY + HOUR), state: 'held', ended_at: null, ended_reason: null,
            requested_until: null, created_by: M.officer, created_at: isoIn(-DAY), updated_at: isoIn(-DAY),
        });
        h.db.tables.fleet_bookings.push(held(OP));
        expect((await read()).v.achievable).toBe(true);
        h.db.tables.fleet_bookings = [held(OP_SECRET)];
        const { v, layout } = await read();
        expect(v.achievable).toBe(false);
        expect(reasonsOf(layout, HULL.apollo)).toEqual(['booked_elsewhere']);
    });

    it('on loan over the window counts; a loan due back before it does not', async () => {
        const loan: Row = {
            id: 'a0000000-0000-4000-8000-000000000001', organization_id: ORG, user_ship_id: HULL.apollo, source: 'issued', borrower_user_id: M.peer,
            issued_by: M.officer, issued_at: isoIn(-DAY), due_at: isoIn(DAY), condition_out: 'flyable', returned_at: null, created_at: isoIn(-DAY),
        };
        h.db.tables.fleet_loans.push(loan);
        expect((await read()).v.achievable).toBe(true);
        loan.due_at = isoIn(3 * DAY);
        const { v, layout } = await read();
        expect(v.achievable).toBe(false);
        expect(reasonsOf(layout, HULL.apollo)).toEqual(['on_loan']);
    });

    it('a withheld ship leaves it could-not-tell, never a confident yes', async () => {
        h.db.tables.fleet_diagram_nodes.push({ id: NODE(9), organization_id: ORG, diagram_id: diagramId, element_id: null, user_ship_id: HULL.hidden, want_capability: null, want_size: 'small', col: 30, row: 30, sort_order: 9 });
        expect((await read()).v.achievable).toBeNull();
    });

    it('hollow: a group with slots and no flyable ship; flyable again, not hollow', async () => {
        hull(HULL.apollo).condition = 'needs_work';
        let { layout } = await read();
        expect(layout.elements[0]).toMatchObject({ id: ELEMENT, hollow: true, group: { id: GROUP, commanderId: M.admin } });
        hull(HULL.apollo).condition = 'flyable';
        ({ layout } = await read());
        expect(layout.elements[0].hollow).toBe(false);
    });
});

describe('the clock’s half 7', () => {
    it('tells the author and the affected group’s commander once, by bell, in generic words', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        const r = await runFleetClock();
        expect(r.diagramsTold).toBe(1);
        expect(told().map((n) => n.user_id).sort()).toEqual([M.officer, M.admin].sort());
        for (const n of told()) expect(n).toMatchObject({ kind: 'fyi', category: 'ops_duty', source: 'fleet_diagram', source_id: diagramId });
        expect(h.sent.filter((s) => s.type === 'fleet_diagram_unachievable').every((s) => s.push === false)).toBe(true);
        expect(JSON.stringify(told())).not.toMatch(/RUSTED CROWN|APOLLO|Lift/);
        expect(dRow().unachievable_told_at).not.toBeNull();
        expect(h.db.tables.sweep_actions).toEqual(expect.arrayContaining([expect.objectContaining({ organization_id: ORG, subject: 'fleet_diagrams', outcome: 'told', count: 1 })]));
    });

    it('an achievable diagram is told nothing and not stamped', async () => {
        const r = await runFleetClock();
        expect(r.diagramsTold).toBe(0);
        expect(told()).toHaveLength(0);
        expect(dRow().unachievable_told_at).toBeNull();
    });

    it('once a day: a second tick within the day tells nobody; a day on, told again', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        const t0 = Date.now();
        await runFleetClock(t0);
        await runFleetClock(t0 + HOUR);
        expect(told()).toHaveLength(2);
        await runFleetClock(t0 + DAY + HOUR);
        expect(told()).toHaveLength(4);
    });

    it('claim-first: two ticks at once tell once', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        const t0 = Date.now();
        const [a, b] = await Promise.all([runFleetClock(t0), runFleetClock(t0)]);
        expect((a.diagramsTold ?? 0) + (b.diagramsTold ?? 0)).toBe(1);
        expect(told()).toHaveLength(2);
    });

    it('each only while holding fleet:view and admitted by the operation’s projection', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        h.viewers.delete(M.admin);
        h.hidden.add(M.officer);
        await runFleetClock();
        expect(told()).toHaveLength(0);
        // Claimed all the same: the day is spent (nobody may be told of it).
        expect(dRow().unachievable_told_at).not.toBeNull();
    });

    it('a ship withheld for every reader never decides it: a Private hull in repair, a gone owner’s destroyed, tell nobody', async () => {
        const push = (i: number, userShipId: number) => h.db.tables.fleet_diagram_nodes.push({ id: NODE(i), organization_id: ORG, diagram_id: diagramId, element_id: ELEMENT, user_ship_id: userShipId, want_capability: null, want_size: 'small', col: 10 + i, row: 0, sort_order: i });
        push(7, HULL.hidden);
        hull(HULL.hidden).condition = 'in_repair';
        expect((await read()).v.achievable).toBeNull();
        await runFleetClock();
        h.db.tables.fleet_diagram_nodes = h.db.tables.fleet_diagram_nodes.filter((n) => n.id !== NODE(7));
        push(8, HULL.leftover);
        hull(HULL.leftover).condition = 'destroyed';
        await runFleetClock();
        expect(told()).toHaveLength(0);
        expect(dRow().unachievable_told_at).toBeNull();
        // A ship every reader sees stops it: told as ever, the withheld one beside it changing nothing.
        hull(HULL.apollo).condition = 'in_repair';
        await runFleetClock();
        expect(told().map((n) => n.user_id).sort()).toEqual([M.officer, M.admin].sort());
    });

    it('a Client (by role id) or a gone member, as author or commander, is never told', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        dRow().created_by = M.client;
        h.db.tables.fleet_groups.find((g) => g.id === GROUP)!.commander_id = M.gone;
        for (const id of [M.client, M.gone]) { h.viewers.add(id); h.opsView.add(id); }
        await runFleetClock();
        expect(told()).toHaveLength(0);
        expect(dRow().unachievable_told_at).not.toBeNull();
    });

    it('only with operations:view or manage, the diagram read’s own gate', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        h.opsView.delete(M.admin);
        const t0 = Date.now();
        await runFleetClock(t0);
        expect(told().map((n) => n.user_id)).toEqual([M.officer]);
        h.opsManage.add(M.admin);
        await runFleetClock(t0 + DAY + HOUR);
        expect(told().map((n) => n.user_id).sort()).toEqual([M.officer, M.officer, M.admin].sort());
    });

    it('with Operations off nothing is assessed, told or stamped', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        const r = await runFleetClock();
        expect(r.diagramsTold).toBe(0);
        expect(told()).toHaveLength(0);
        expect(dRow().unachievable_told_at).toBeNull();
    });

    it('an operation outside the 7 days, concluded, or a diagram archived: nothing assessed, nothing stamped', async () => {
        hull(HULL.apollo).condition = 'in_repair';
        const op = h.db.tables.operations.find((o) => o.id === OP)!;
        op.scheduled_start = isoIn(8 * DAY);
        op.scheduled_end = isoIn(8 * DAY + HOUR);
        await runFleetClock();
        op.scheduled_start = isoIn(2 * DAY);
        op.scheduled_end = isoIn(2 * DAY + HOUR);
        op.status = 'Concluded';
        await runFleetClock();
        op.status = 'Scheduled';
        dRow().archived_at = isoIn(-HOUR);
        await runFleetClock();
        expect(told()).toHaveLength(0);
        expect(dRow().unachievable_told_at).toBeNull();
    });

    it('reads every operation ahead past PostgREST’s 1,000 cut: the last of 1,100 is told', async () => {
        const opId = (n: number) => `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const dgId = (n: number) => `f2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        for (let n = 1; n <= 1100; n++) {
            h.db.tables.operations.push({ id: opId(n), organization_id: ORG, name: `OP ${n}`, status: 'Scheduled', owner_id: M.officer, clearance_level: 0, is_special: false, type: 'Rescue', scheduled_start: isoIn(3 * DAY), scheduled_end: isoIn(3 * DAY + HOUR) });
            h.db.tables.fleet_diagrams.push({ id: dgId(n), organization_id: ORG, name: `D ${n}`, kind: 'task', is_template: false, from_template: null, operation_id: opId(n), created_by: M.officer, updated_by: M.officer, archived_by: null, created_at: isoIn(-DAY), updated_at: isoIn(-DAY), archived_at: null, unachievable_told_at: null });
        }
        h.db.tables.fleet_diagram_nodes.push({ id: NODE(50), organization_id: ORG, diagram_id: dgId(1100), element_id: null, user_ship_id: HULL.workhorse, want_capability: null, want_size: 'snub', col: 0, row: 0, sort_order: 0 });
        hull(HULL.workhorse).condition = 'destroyed';
        const r = await runFleetClock();
        expect(r.diagramsTold).toBe(1);
        expect(told()).toEqual([expect.objectContaining({ user_id: M.officer, source_id: dgId(1100) })]);
    }, timeBudget(60_000));
});
