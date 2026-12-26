import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Row } from './fixtures/upliftRowStore';
import { opsClient } from './fixtures/opsRowStoreClient';
import { SecurityDenial } from '../lib/errors';

// =============================================================================
// Concluding and deleting an operation — lib/db/ops.ts, executed
// =============================================================================
// A STATUS_CHANGE log line, a participant reset and a radio clear, all on a foreign op. Now every side
// effect waits for this org's UPDATE to return the row and keys on the stored id. moveOperationStatus
// is the ONLY status writer (operation:update no longer takes a status) — a compare-and-set on the
// status the write guard read, so a miss (a foreign id, or a status that moved) writes nothing and is
// refused in words. Closing runs onOperationConcluded(), which also releases the op's hull bookings;
// deleting an op cancels them.
//
// Concluding writes NO `users` row.

const h = vi.hoisted(() => ({
    client: null as unknown as { from: (t: string) => unknown },
    emits: [] as Array<{ org: unknown; event: string; payload: Record<string, unknown> }>,
    // Concluding closes the op's net. Never awaited; it never settles here, so a close that waited on
    // it would never return.
    closed: [] as Array<[string, string]>,
}));

vi.mock('../lib/db/commsVoice.js', () => ({
    closeNetRoom: (org: string, room: string) => { h.closed.push([org, room]); return new Promise<void>(() => undefined); },
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: Record<string, unknown> = {}) => {
        h.emits.push({ org, event, payload });
        return Promise.resolve();
    },
    isModuleOn: async () => true,
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined }));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => ({ id, name: 'Kell' }),
}));

const { moveOperationStatus, updateOperationDetails, deleteOperation } = await import('../lib/db/ops');

const ORG = 'org-a';
const OTHER = 'org-b';
const OP = '11111111-1111-4111-8111-111111111111';
const OP_SCHED = '22222222-2222-4222-8222-222222222222';
const OP_FOREIGN = '44444444-4444-4444-8444-444444444444';
const B_OURS = 'aaaaaaaa-0000-4000-8000-000000000001';
const B_THEIRS = 'aaaaaaaa-0000-4000-8000-000000000002';
const B_SCHED = 'aaaaaaaa-0000-4000-8000-000000000003';
const HOUR = 60 * 60 * 1000;
const at = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

const heldBooking = (id: string, org: string, hull: number, opId: string): Row => ({
    id, organization_id: org, user_ship_id: hull, holder_kind: 'operation', holder_id: opId,
    starts_at: at(-1), ends_at: at(3), state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: 7,
});

let store: RowStore;
beforeEach(() => {
    store = makeRowStore({
        operations: [
            { id: OP, organization_id: ORG, name: 'RUSTED CROWN', status: 'Active', is_joint: false, live_status: 'Engaged', active_end_time: null },
            { id: OP_SCHED, organization_id: ORG, name: 'IRON TIDE', status: 'Scheduled', is_joint: false, live_status: null, active_end_time: null },
            { id: OP_FOREIGN, organization_id: OTHER, name: 'NOT OURS', status: 'Active', is_joint: false, live_status: 'Engaged', active_end_time: null },
        ],
        operation_participants: [
            // No time_left: operation_participants has no such column
            // (tests/opParticipantColumns.test.ts runs these writers against the real column
            // list).
            { operation_id: OP, user_id: 7, is_ready: true, live_status: 'Holding' },
            { operation_id: OP_SCHED, user_id: 7, is_ready: true, live_status: 'Holding' },
            { operation_id: OP_FOREIGN, user_id: 50, is_ready: true, live_status: 'Holding' },
            // An accepted ally's member flying OUR op: their user row is in the other tenant.
            { operation_id: OP, user_id: 60, is_ready: true, live_status: 'Holding' },
        ],
        users: [
            { id: 7, organization_id: ORG, voice_channel_name: 'radio-dispatch' },
            { id: 50, organization_id: OTHER, voice_channel_name: 'their-net' },
            { id: 60, organization_id: OTHER, voice_channel_name: 'radio-bravo-command' },
        ],
        fleet_bookings: [heldBooking(B_OURS, ORG, 1, OP), heldBooking(B_THEIRS, OTHER, 9, OP_FOREIGN), heldBooking(B_SCHED, ORG, 2, OP_SCHED)],
        operation_log_entries: [],
        operation_allied_orgs: [],
        operation_reminders: [],
        settings: [],
    });
    h.client = opsClient(store);
    h.emits = [];
    h.closed = [];
});

const opRow = (id: string) => store.tables.operations.find((r) => r.id === id);
const participant = (opId: string) => store.tables.operation_participants.find((r) => r.operation_id === opId);
const userRow = (id: number) => store.tables.users.find((r) => r.id === id);
const bookingRow = (id: string) => store.tables.fleet_bookings.find((r) => r.id === id);

/** A move as the handler hands it over, after the write guard read the op (staff, unsettled, unlocked). */
const move = (operationId: string, from: string, to: string, extra: Record<string, unknown> = {}) => moveOperationStatus({
    operationId, hostOrgId: ORG, from: from as never, to, actorId: 7, staff: true, deputy: false, settledAt: null,
    lock: { locksAt: null, locked: false }, lockWords: 'The debrief locked.',
    checklist: { scheduledStart: at(24), description: 'Hold the gate.', commsPlanCount: 1, payoutMode: 'equal' },
    ...extra,
});

/** Everything another tenant owns is exactly as seeded. */
function expectForeignUntouched() {
    expect(opRow(OP_FOREIGN)).toMatchObject({ status: 'Active', live_status: 'Engaged', active_end_time: null });
    expect(participant(OP_FOREIGN)).toMatchObject({ is_ready: true, live_status: 'Holding' });
    expect(userRow(50)).toMatchObject({ voice_channel_name: 'their-net' });
    expect(bookingRow(B_THEIRS)).toMatchObject({ state: 'held', ended_at: null });
    expect(store.tables.operation_log_entries.filter((r) => r.operation_id === OP_FOREIGN)).toHaveLength(0);
}

describe('moveOperationStatus on a foreign op id', () => {
    it("matches nothing in this org: refused in words, and nothing of the other tenant's is written", async () => {
        await expect(move(OP_FOREIGN, 'Active', 'Concluded')).rejects.toMatchObject({ clientCode: 'OP_CHANGED', httpStatus: 409 });
        expectForeignUntouched();
        expect(h.emits).toHaveLength(0);
        expect(store.writes().filter((c) => c.table !== 'operations')).toEqual([]);
    });

    it('stays refused for a move that is not a conclusion', async () => {
        await expect(move(OP_FOREIGN, 'Concluded', 'Active')).rejects.toMatchObject({ clientCode: 'OP_CHANGED' });
        expect(store.tables.operation_log_entries).toHaveLength(0);
        expectForeignUntouched();
    });

    it('a status the guard read that moved since is the same refusal (the compare-and-set)', async () => {
        // The guard read Scheduled; the op went live since. The unpublish matches no row.
        await expect(move(OP, 'Scheduled', 'Planning')).rejects.toMatchObject({ clientCode: 'OP_CHANGED' });
        expect(opRow(OP)).toMatchObject({ status: 'Active' });
        expect(store.tables.operation_log_entries).toHaveLength(0);
    });
});

describe("moveOperationStatus on this org's op", () => {
    it('closing resets the participants, logs, stamps the debrief lock and releases the booked hulls', async () => {
        await move(OP, 'Active', 'Concluded');
        expect(opRow(OP)).toMatchObject({ status: 'Concluded', live_status: null });
        expect(opRow(OP)?.active_end_time).toBeTruthy();
        expect(opRow(OP)?.debrief_locks_at).toBeTruthy();
        expect(participant(OP)).toMatchObject({ is_ready: false, live_status: null });
        expect(participant(OP)).not.toHaveProperty('time_left');
        // The member's own standing net is theirs: concluding an op does not touch it.
        expect(userRow(7)).toMatchObject({ voice_channel_name: 'radio-dispatch' });
        expect(bookingRow(B_OURS)).toMatchObject({ state: 'released', ended_reason: 'operation_concluded', ended_by: 7 });
        expect(store.tables.operation_log_entries).toEqual([expect.objectContaining({ operation_id: OP, entry_type: 'STATUS_CHANGE' })]);
        expect(h.emits).toContainEqual({ org: ORG, event: 'fleet_update', payload: { userShipId: 1 } });
        expect(h.emits).toContainEqual({ org: ORG, event: 'operation_update', payload: { operationId: OP } });
        expectForeignUntouched();
    });

    it('a move that is not a close releases nothing and resets no one', async () => {
        await move(OP_SCHED, 'Scheduled', 'Planning');
        expect(opRow(OP_SCHED)).toMatchObject({ status: 'Planning' });
        expect(bookingRow(B_SCHED)).toMatchObject({ state: 'held' });
        expect(participant(OP_SCHED)).toMatchObject({ is_ready: true, live_status: 'Holding' });
    });

    it("an allied participant's row, in the other tenant, is never written — no users row is", async () => {
        await move(OP, 'Active', 'Concluded');
        expect(userRow(60)).toMatchObject({ organization_id: OTHER, voice_channel_name: 'radio-bravo-command' });
        expect(store.writes().filter((c) => c.table === 'users')).toEqual([]);

        await move(OP, 'Concluded', 'Active');
        await move(OP, 'Active', 'Concluded');
        expect(userRow(60)).toMatchObject({ voice_channel_name: 'radio-bravo-command' });
        expect(store.writes().filter((c) => c.table === 'users')).toEqual([]);
    });

    it('a failed release never undoes the conclusion', async () => {
        store.fail = (call) => (call.table === 'fleet_bookings' && call.verb === 'update' ? { code: '57014', message: 'statement timeout' } : null);
        await expect(move(OP, 'Active', 'Concluded')).resolves.toMatchObject({ transition: 'close', status: 'Concluded' });
        expect(opRow(OP)).toMatchObject({ status: 'Concluded' });
        expect(bookingRow(B_OURS)).toMatchObject({ state: 'held' });
    });
});

describe('updateOperationDetails never moves the status', () => {
    it('a status in the edit is ignored: nothing concludes, nothing is released', async () => {
        await updateOperationDetails(OP, { status: 'Concluded', name: 'RUSTED CROWN II' }, 7, ORG);
        expect(opRow(OP)).toMatchObject({ name: 'RUSTED CROWN II', status: 'Active', live_status: 'Engaged' });
        expect(bookingRow(B_OURS)).toMatchObject({ state: 'held' });
        expect(participant(OP)).toMatchObject({ is_ready: true, live_status: 'Holding' });
        expect(store.writes().filter((c) => c.table === 'operations').every((c) => !(c.rows ?? []).some((r) => 'status' in r))).toBe(true);
    });

    it('an edit that concludes nothing releases nothing', async () => {
        await updateOperationDetails(OP, { name: 'RUSTED CROWN II' }, 7, ORG);
        expect(opRow(OP)).toMatchObject({ name: 'RUSTED CROWN II', status: 'Active' });
        expect(bookingRow(B_OURS)).toMatchObject({ state: 'held' });
    });

    it('a foreign op id is refused before anything is written', async () => {
        await expect(updateOperationDetails(OP_FOREIGN, { name: 'TAKEN' }, 7, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(opRow(OP_FOREIGN)).toMatchObject({ name: 'NOT OURS' });
        expectForeignUntouched();
    });
});

describe('deleteOperation cancels the op\'s bookings', () => {
    it('this org\'s op: deleted, its held bookings cancelled as operation_deleted', async () => {
        await deleteOperation(OP, 7, ORG);
        expect(opRow(OP)).toBeUndefined();
        expect(bookingRow(B_OURS)).toMatchObject({ state: 'cancelled', ended_reason: 'operation_deleted', ended_by: 7 });
    });

    it('a foreign op id deletes nothing and cancels nothing', async () => {
        await deleteOperation(OP_FOREIGN, 7, ORG);
        expect(opRow(OP_FOREIGN)).toBeDefined();
        expectForeignUntouched();
    });
});

// An operation's net closes when it concludes — the host org's room, once, never awaited.
describe("concluding closes the operation's net", () => {
    it('a close closes op-radio-<id> in the host org; any other move, and a foreign op, close nothing', async () => {
        await move(OP_SCHED, 'Scheduled', 'Planning');
        await expect(move(OP_FOREIGN, 'Active', 'Concluded')).rejects.toMatchObject({ clientCode: 'OP_CHANGED' });
        expect(h.closed).toEqual([]);
        await move(OP, 'Active', 'Concluded');
        expect(h.closed).toEqual([[ORG, `op-radio-${OP}`]]);
    });
});
