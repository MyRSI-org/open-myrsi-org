import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Row } from './fixtures/upliftRowStore';
import { opsClient } from './fixtures/opsRowStoreClient';

// =============================================================================
// Concluding an operation copies its comms log lines into operation_comms_record (lib/db/ops.ts onOperationConcluded ->
// lib/db/commsLog.ts copyOperationCommsRecord), executed through the real status writer on the ops row store.
//   - only this operation's lines of this org, each once;
//   - a reopen and a second conclude add only what is new (idempotent on source_line_id);
//   - voice never marks attendance: a member who was only on the net gets no participant row and no mark;
//   - a copy that fails never fails the conclude.
// =============================================================================

const h = vi.hoisted(() => ({ client: null as unknown as { from: (t: string) => unknown } }));

vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: () => new Promise<void>(() => undefined) }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
    isModuleOn: async () => true,
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined }));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => ({ id, name: 'Kell' }),
}));

const { moveOperationStatus } = await import('../lib/db/ops');
const { readOperationCommsRecord } = await import('../lib/db/commsLog');

const ORG = 'org-a';
const OTHER = 'org-b';
const OP = '11111111-1111-4111-8111-111111111111';
const OP_OTHER = '22222222-2222-4222-8222-222222222222';
const HOUR = 60 * 60 * 1000;
const at = (hrs: number) => new Date(Date.now() + hrs * HOUR).toISOString();
let serial = 0;
const line = (over: Row): Row => {
    serial += 1;
    return {
        id: `0000${String(serial).padStart(4, '0')}-0000-4000-8000-${String(serial).padStart(12, '0')}`,
        organization_id: ORG, at: at(-3 + serial / 100), kind: 'joined', net_key: `op-radio-${OP}`, net_name: 'Rusted Crown', carrier: 'livekit',
        listen: 'talk', actor_id: null, subject_id: 7, reached: null, words: null, request_id: null, operation_id: OP, session_id: null, ...over,
    };
};

let store: RowStore;
beforeEach(() => {
    serial = 0;
    store = makeRowStore({
        operations: [
            { id: OP, organization_id: ORG, name: 'RUSTED CROWN', status: 'Active', is_joint: false, live_status: 'Engaged', active_end_time: null },
            { id: OP_OTHER, organization_id: ORG, name: 'IRON TIDE', status: 'Active', is_joint: false, live_status: null, active_end_time: null },
        ],
        operation_participants: [{ operation_id: OP, user_id: 7, is_ready: true, live_status: 'Holding' }],
        users: [{ id: 7, organization_id: ORG, voice_channel_name: null }, { id: 8, organization_id: ORG, voice_channel_name: null }],
        fleet_bookings: [],
        operation_log_entries: [],
        operation_allied_orgs: [],
        operation_reminders: [],
        settings: [],
        comms_log: [
            line({}),
            line({ subject_id: 8 }),
            line({ kind: 'all_stations', actor_id: 7, subject_id: null, words: 'Hold at the gate.', reached: 1, listen: null }),
            line({ operation_id: OP_OTHER, net_key: `op-radio-${OP_OTHER}`, net_name: 'Iron Tide' }),
            line({ organization_id: OTHER, subject_id: 50 }),
            line({ operation_id: null, net_key: 'radio-ops', net_name: 'Ops' }),
        ],
        operation_comms_record: [],
    });
    h.client = opsClient(store);
});

const move = (from: string, to: string) => moveOperationStatus({
    operationId: OP, hostOrgId: ORG, from: from as never, to, actorId: 7, staff: true, deputy: false, settledAt: null,
    lock: { locksAt: null, locked: false }, lockWords: 'The debrief locked.',
    checklist: { scheduledStart: at(24), description: 'Hold the gate.', commsPlanCount: 1, payoutMode: 'equal' },
});
const record = () => store.tables.operation_comms_record;

describe('the operation\'s comms record at conclude', () => {
    it('copies this operation\'s lines of this org, each once, with the debrief read oldest first', async () => {
        await move('Active', 'Concluded');
        expect(record().map((r) => [r.source_line_id, r.organization_id, r.operation_id])).toEqual([
            [store.tables.comms_log[0].id, ORG, OP],
            [store.tables.comms_log[1].id, ORG, OP],
            [store.tables.comms_log[2].id, ORG, OP],
        ]);
        expect(record()[2]).toMatchObject({ kind: 'all_stations', words: 'Hold at the gate.', reached: 1, actor_id: 7, net_name: 'Rusted Crown' });
        const { lines: read, cut } = await readOperationCommsRecord(ORG, OP);
        expect(cut).toBe(false);
        expect(read.map((l) => l.kind)).toEqual(['joined', 'joined', 'all_stations']);
        expect(Object.keys(read[0]).sort()).toEqual(['actorId', 'at', 'fromNetName', 'kind', 'netName', 'reached', 'subjectId', 'words']);
    });

    it('a reopen and a second conclude add only what is new', async () => {
        await move('Active', 'Concluded');
        await move('Concluded', 'Active');
        store.tables.comms_log.push(line({ kind: 'left' }));
        await move('Active', 'Concluded');
        expect(record()).toHaveLength(4);
        expect(new Set(record().map((r) => r.source_line_id)).size).toBe(4);
    });

    it('voice is no attendance: a member only on the net gets no participant row and no mark', async () => {
        await move('Active', 'Concluded');
        expect(store.tables.operation_participants.filter((r) => r.user_id === 8)).toEqual([]);
        expect(store.writes().filter((c) => c.table === 'operation_participants' && JSON.stringify(c).includes('"user_id":8'))).toEqual([]);
    });

    it('a copy that fails never fails the conclude', async () => {
        delete (store.tables as Record<string, unknown>).operation_comms_record;
        await expect(move('Active', 'Concluded')).resolves.toBeDefined();
        expect(store.tables.operations.find((r) => r.id === OP)).toMatchObject({ status: 'Concluded' });
    });
});
