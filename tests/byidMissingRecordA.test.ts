import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A write on a missing record answers the ONE 404 (operations, the console). Security stage 2 made "an admitted write that
// matched no row but answered success" a failing cell. Each writer runs against a PostgREST-shaped fake holding two orgs, A
// (the caller's) and B.
//   - another org's id and a missing id get the SAME answer (status and words: the one 404), and nothing of B's changes;
//   - nothing is signalled for a write that matched nothing (the operation handlers signal AFTER the write, so they are driven
//     whole, through the real handler, with the write guard standing in for the operation the gate admitted);
//   - a write on a row of this org (or this operation) still answers success and signals, as before.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The write guard admitted the caller to OP_A (lib/db/opPhase.ts loadOpForWrite is proved in tests/opPhaseRules.test.ts and the
// joint-op suites); here it stands in for that verdict so the handler's own write and signal are what is under test.
vi.mock('../lib/db/opPhase', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opPhase')>()),
    loadOpForWrite: async (input: { operationId: unknown; callerOrg: unknown }) => ({
        operationId: input.operationId, hostOrgId: input.callerOrg, callerOrg: input.callerOrg, isJoint: false,
        op: { status: 'Planning' }, flags: {}, hostMember: true, lock: { locksAt: null, locked: false }, pinLocked: false,
        rule: {}, cls: 'plan', allyOwn: false,
    }),
}));
vi.mock('../lib/db/opGuests', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opGuests')>()),
    withGuestTargets: async (_op: string, _host: string, _caller: string, p: unknown) => p,
    guestKeysInAnswer: async (answer: unknown) => answer,
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { updateRole, deleteRole, updateLocation, deleteLocation, updateCertification, updateUnit } from '../lib/db/system';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { RenderableDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const { operationActions } = await import('../api/actions/operations');

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const OP_A = 'aaaaaaaa-00ae-4000-8111-000000000070';
const OP_A2 = 'aaaaaaaa-00ae-4000-8111-000000000071';
const OP_B = 'bbbbbbbb-00ae-4000-8111-000000000070';
const ADMIN_A = 11;
const MISSING = 987654;

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: B, name: 'B', slug: 'b', features: {}, owner_id: null }],
    users: [{ id: ADMIN_A, organization_id: A, name: 'Admin A', role_id: 1, deleted_at: null }],
    roles: [
        { id: 51, organization_id: A, name: 'Scouts', description: null, is_system: false },
        { id: 61, organization_id: B, name: 'Theirs', description: null, is_system: false },
    ],
    locations: [{ id: 52, organization_id: A, name: 'Hangar A', type: 'hangar', parent_id: null }, { id: 62, organization_id: B, name: 'Hangar B', type: 'hangar', parent_id: null }],
    certifications: [{ id: 53, organization_id: A, name: 'EVA' }, { id: 63, organization_id: B, name: 'Gunnery' }],
    units: [{ id: 54, organization_id: A, name: 'Alpha', parent_unit_id: null }, { id: 64, organization_id: B, name: 'Bravo', parent_unit_id: null }],
    operation_templates: [{ id: 55, organization_id: A, name: 'Patrol' }, { id: 65, organization_id: B, name: 'Escort' }],
    operations: [{ id: OP_A, organization_id: A, is_joint: false }, { id: OP_A2, organization_id: A, is_joint: false }, { id: OP_B, organization_id: B, is_joint: false }],
    // Each child table: one row of OP_A (the caller's), one of another of A's operations, one of B's.
    operation_phases: [{ id: 1101, operation_id: OP_A, name: 'P1', status: 'Pending' }, { id: 1102, operation_id: OP_A2, name: 'P2' }, { id: 1201, operation_id: OP_B, name: 'B1' }],
    operation_schedule_entries: [{ id: 1501, operation_id: OP_A, label: 'Muster' }, { id: 1502, operation_id: OP_A2, label: 'Other' }, { id: 1503, operation_id: OP_B, label: 'B' }],
    operation_tasks: [{ id: 1601, operation_id: OP_A, title: 'Scout' }, { id: 1602, operation_id: OP_A2, title: 'Other' }, { id: 1603, operation_id: OP_B, title: 'B' }],
    operation_command_nodes: [{ id: 1301, operation_id: OP_A, label: 'Lead' }, { id: 1302, operation_id: OP_A2, label: 'Other' }, { id: 1401, operation_id: OP_B, label: 'B lead' }],
    operation_ship_slots: [{ id: 1701, operation_id: OP_A, label: 'Nightjar', parent_slot_id: null }, { id: 1702, operation_id: OP_A2, label: 'Other', parent_slot_id: null }, { id: 1703, operation_id: OP_B, label: 'B', parent_slot_id: null }],
    operation_logistics: [{ id: 1801, operation_id: OP_A, item_name: 'Medpen' }, { id: 1802, operation_id: OP_A2, item_name: 'Other' }, { id: 1803, operation_id: OP_B, item_name: 'B' }],
    settings: [],
    notifications: [],
});

beforeEach(() => {
    h.world = makeWorld(seed());
    resetRealtimeCapture();
});

type Answer = 'ok' | { status: number; words: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS };
const row = (table: string, id: unknown) => (h.world.tables[table] ?? []).find((r) => String(r.id) === String(id));
const snapshot = (table: string, id: unknown) => JSON.stringify(row(table, id) ?? null);
const signals = () => capturedRealtimeSignals().length;
/** The table reads as it is until a write of `verb` on it is evaluated, which then finds nothing: another writer took the row first. */
const losesTheRace = (table: string, verb: 'update' | 'delete') => {
    const rows = h.world.tables[table];
    Object.defineProperty(h.world.tables, table, {
        configurable: true,
        get: () => (h.world.requests.some((r) => r.table === table && r.calls.some((c) => c[0] === verb)) ? [] : rows),
        set: () => undefined,
    });
};

describe('the console: a role, a location, a certificate and a unit answer success only for a row of this org', () => {
    const cases: Array<{ name: string; table: string; own: number; foreign: number; run: (id: number) => Promise<unknown> }> = [
        { name: 'admin:update_role', table: 'roles', own: 51, foreign: 61, run: (id) => updateRole({ id, name: id === 51 ? 'Scouts' : 'Theirs', description: 'd' } as never, A) },
        { name: 'admin:delete_role', table: 'roles', own: 51, foreign: 61, run: (id) => deleteRole(id, A) },
        { name: 'updateLocation', table: 'locations', own: 52, foreign: 62, run: (id) => updateLocation({ id, name: 'N', type: 'hangar' } as never, A) },
        { name: 'deleteLocation', table: 'locations', own: 52, foreign: 62, run: (id) => deleteLocation(id, A) },
        { name: 'admin:update_certification', table: 'certifications', own: 53, foreign: 63, run: (id) => updateCertification({ id, name: 'N' } as never, A) },
        { name: 'admin:update_unit', table: 'units', own: 54, foreign: 64, run: (id) => updateUnit({ id, name: 'N' } as never, A) },
    ];
    for (const c of cases) {
        it(`${c.name}: B's id and a missing id get the one 404, nothing of B's changes and nothing is signalled; A's own is written`, async () => {
            const before = snapshot(c.table, c.foreign);
            const foreign = await answer(c.run(c.foreign));
            const missing = await answer(c.run(MISSING));
            expect(foreign).toEqual(GONE);
            expect(missing).toEqual(foreign);
            expect(snapshot(c.table, c.foreign)).toBe(before);
            expect(signals()).toBe(0);
            expect(await answer(c.run(c.own))).toBe('ok');
            expect(signals()).toBeGreaterThan(0);
        });
    }

    it('a role save or delete that lost the race (the row went between the read and the write): the one 404, nothing signalled', async () => {
        losesTheRace('roles', 'update');
        expect(await answer(updateRole({ id: 51, name: 'Scouts', description: 'd' } as never, A))).toEqual(GONE);
        h.world = makeWorld(seed());
        losesTheRace('roles', 'delete');
        expect(await answer(deleteRole(51, A))).toEqual(GONE);
        expect(signals()).toBe(0);
    });
});

/** The handlers as the dispatcher calls them, after the write guard admitted the caller to OP_A. */
const act = (action: string, p: Record<string, unknown>): Promise<unknown> =>
    (operationActions as unknown as Record<string, (x: Record<string, unknown>) => Promise<unknown>>)[action]({
        operationId: OP_A, organizationId: A, userId: ADMIN_A, user: { id: ADMIN_A, organizationId: A, permissions: ['operations:view', 'operations:manage'] }, ...p,
    });

describe('an operation\'s child rows: an edit or a delete of a row not on this operation is the one 404, and nothing is signalled', () => {
    const families: Array<{ table: string; key: string; own: number; otherOp: number; foreign: number; update?: string; remove: string; data?: Record<string, unknown> }> = [
        { table: 'operation_phases', key: 'phaseId', own: 1101, otherOp: 1102, foreign: 1201, update: 'operation:update_phase', remove: 'operation:delete_phase', data: { name: 'N' } },
        { table: 'operation_schedule_entries', key: 'entryId', own: 1501, otherOp: 1502, foreign: 1503, update: 'operation:update_schedule_entry', remove: 'operation:delete_schedule_entry', data: { label: 'N' } },
        { table: 'operation_tasks', key: 'taskId', own: 1601, otherOp: 1602, foreign: 1603, update: 'operation:update_task', remove: 'operation:delete_task', data: { title: 'N' } },
        { table: 'operation_command_nodes', key: 'nodeId', own: 1301, otherOp: 1302, foreign: 1401, update: 'operation:update_command_node', remove: 'operation:delete_command_node', data: { label: 'N' } },
        { table: 'operation_ship_slots', key: 'slotId', own: 1701, otherOp: 1702, foreign: 1703, update: 'operation:update_ship_slot', remove: 'operation:delete_ship_slot', data: { label: 'N' } },
        { table: 'operation_logistics', key: 'itemId', own: 1801, otherOp: 1802, foreign: 1803, update: 'operation:update_logistics', remove: 'operation:delete_logistics', data: { notes: 'N' } },
    ];
    for (const f of families) {
        for (const action of [f.update, f.remove].filter((a): a is string => !!a)) {
            it(`${action}: B's, another operation's and a missing one answer alike, nothing of theirs changes, nothing is signalled; this operation's own is written`, async () => {
                const before = JSON.stringify([row(f.table, f.otherOp), row(f.table, f.foreign)]);
                const foreign = await answer(act(action, { [f.key]: f.foreign, data: f.data }));
                expect(foreign).toEqual(GONE);
                expect(await answer(act(action, { [f.key]: f.otherOp, data: f.data }))).toEqual(foreign);
                expect(await answer(act(action, { [f.key]: MISSING, data: f.data }))).toEqual(foreign);
                expect(JSON.stringify([row(f.table, f.otherOp), row(f.table, f.foreign)])).toBe(before);
                expect(signals()).toBe(0);
                expect(await answer(act(action, { [f.key]: f.own, data: f.data }))).toBe('ok');
                expect(signals()).toBeGreaterThan(0);
            });
        }
    }

    it('operation:update_ship_slot nesting an element: B\'s element with seats, B\'s bare one and a missing one answer alike; this operation\'s seated element keeps its words', async () => {
        h.world.tables.operation_ship_slots.push(
            { id: 1704, operation_id: OP_B, label: 'B seat', parent_slot_id: 1703 },
            { id: 1705, operation_id: OP_B, label: 'B bare', parent_slot_id: null },
            { id: 1706, operation_id: OP_A, label: 'Carrack', parent_slot_id: null },
            { id: 1707, operation_id: OP_A, label: 'Pilot', parent_slot_id: 1706 },
            { id: 1708, operation_id: OP_A, label: 'Pisces', parent_slot_id: null },
        );
        const nest = (slotId: number) => answer(act('operation:update_ship_slot', { slotId, data: { parentSlotId: 1701 } }));
        const before = JSON.stringify(h.world.tables.operation_ship_slots.filter((r) => r.operation_id === OP_B));
        const seated = await nest(1703);
        expect(seated).toEqual(GONE);
        expect(await nest(1705)).toEqual(seated);
        expect(await nest(MISSING)).toEqual(seated);
        expect(JSON.stringify(h.world.tables.operation_ship_slots.filter((r) => r.operation_id === OP_B))).toBe(before);
        expect(signals()).toBe(0);
        expect(await nest(1706)).toEqual({ status: 500, words: 'This ship has seats; remove them before nesting it under another ship.' });
        expect(row('operation_ship_slots', 1706)!.parent_slot_id).toBeNull();
        expect(signals()).toBe(0);
        expect(await nest(1708)).toBe('ok');
        expect(row('operation_ship_slots', 1708)!.parent_slot_id).toBe(1701);
        expect(signals()).toBeGreaterThan(0);
    });

    // The element is read on this operation once, before its hull is ended; a missing one, another operation's and B's are
    // the one 404 there, so nothing after it runs (no asks read, no delete tried, no misleading hull warning).
    it('operation:delete_ship_slot: B\'s, another operation\'s and a missing element are refused before anything else runs; this operation\'s goes', async () => {
        const del = (slotId: number) => answer(act('operation:delete_ship_slot', { slotId }));
        const touched = () => h.world.requests.filter((r) => r.calls.some((c) => c[0] === 'delete')).length;
        expect(await del(1703)).toEqual(GONE);
        expect(await del(1702)).toEqual(GONE);
        expect(await del(MISSING)).toEqual(GONE);
        expect(touched()).toBe(0);
        expect(signals()).toBe(0);
        expect(await del(1701)).toBe('ok');
        expect(row('operation_ship_slots', 1701)).toBeUndefined();
        expect(signals()).toBeGreaterThan(0);
    });

    it('a phase completed by an id not on this operation cascades nothing onto this operation\'s tasks', async () => {
        h.world.tables.operation_tasks.push({ id: 1604, operation_id: OP_A, title: 'Hold', phase_id: 1201, status: 'Pending' });
        expect(await answer(act('operation:update_phase', { phaseId: 1201, data: { status: 'Completed' } }))).toEqual(GONE);
        expect(row('operation_tasks', 1604)!.status).toBe('Pending');
        expect(signals()).toBe(0);
    });
});

describe('an operation template', () => {
    it('operation:template:delete: B\'s and a missing one get the one 404, B\'s stays, nothing is signalled; A\'s own goes', async () => {
        const del = (id: number) => (operationActions as unknown as Record<string, (x: Record<string, unknown>) => Promise<unknown>>)['operation:template:delete']({ id, organizationId: A, userId: ADMIN_A });
        expect(await answer(del(65))).toEqual(GONE);
        expect(await answer(del(MISSING))).toEqual(GONE);
        expect(row('operation_templates', 65)).toBeDefined();
        expect(signals()).toBe(0);
        expect(await answer(del(55))).toBe('ok');
        expect(row('operation_templates', 55)).toBeUndefined();
        expect(capturedRealtimeSignals().map((s) => s.event)).toEqual(['operation_templates_changed']);
    });
});
