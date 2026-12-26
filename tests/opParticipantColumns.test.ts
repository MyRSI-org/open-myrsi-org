import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';
import { makeOpsFake, exportColumnsOf, type OpsFake } from './fixtures/opsPostgrestFake';
import { SecurityDenial } from '../lib/errors';

// =============================================================================
// Operation participants: the op-alert push and the conclude reset
// =============================================================================
// Ported to v16 from the main hotfix (f1eccca, tests/opParticipantColumns.test.ts); the v16
// shapes differ: the conclude reset lives in onOperationConcluded, which runs only when the
// org-scoped UPDATE matched, and a foreign op id is a SecurityDenial rather than a silent no-op.
//
// operation_participants has no `time_left` column. Leaving an op deletes the participant row, so
// every row that exists is an active participant. Two server paths nevertheless filtered on it
// (and one wrote it):
//
//   * broadcastOperationAlert read the push recipients with `.is('time_left', null)`. PostgREST
//     refuses a filter on an unknown column (42703), the error was never read, `participants` came
//     back null, and the alert push reached nobody.
//   * the conclude reset wrote `time_left: now` and filtered `.is('time_left', null)`. PostgREST
//     refuses both (PGRST204 / 42703), so on conclude nothing was reset.
//
// The stubs other ops tests use accept any column, which is how this shipped. The fake here
// (tests/fixtures/opsPostgrestFake.ts) refuses any column the table does not have, with the column
// lists taken from lib/db/exportColumns.ts (validated here: operations, operation_participants and
// users).
//
// Also ported from main (c5cafd9): the alert's push audience is its READ audience — the host read off
// the op row, its ACCEPTED allies, live members of those orgs only — filed per recipient org. A
// member who DECLINED is not on the operation's call list, so no alert reaches them.

const h = vi.hoisted(() => ({
    fake: null as unknown as OpsFake,
    pushes: [] as Array<{ userIds: number[]; payload: Record<string, unknown>; organizationId: string }>,
    /** Every realtime emit: the channel it went to and the event. */
    broadcasts: [] as Array<{ channel: string; event: string }>,
    /** When set, the Nth `users` request from here on is refused (1-based), and every one after it. */
    failUsersReadAt: null as number | null,
    usersRequests: 0,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => {
            if (t === 'users' && h.failUsersReadAt !== null && ++h.usersRequests >= h.failUsersReadAt) {
                h.fake.state.faults['users:select'] = { code: 'XX002', message: 'injected fault on a later chunk' };
            }
            return h.fake.client.from(t);
        },
        rpc: (fn: string, args: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        // The channel handle is pooled per name by lib/db/common.ts, so the emit is recorded at
        // httpSend time with the name the handle was minted for.
        channel: (name: string) => ({
            httpSend: async (event: string) => {
                h.broadcasts.push({ channel: name, event });
                return { success: true };
            },
        }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (error) throw new Error(message);
    },
}));

vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async (userIds: number[], payload: Record<string, unknown>, organizationId: string) => {
        h.pushes.push({ userIds: [...userIds], payload, organizationId });
    },
    sendPushToAll: () => Promise.resolve(),
    sendPushToStaff: () => Promise.resolve(),
    sendPushToCommand: () => Promise.resolve(),
}));

// The notice audience also judges each member by the operation's own read, with the roster drop's strict judge
// (tests/opNoticeVisibility.test.ts drives the real one). Here the operation is open (no clearance, no markers, not a draft or
// PIN) and each member reads as themselves, so this file pins the audience's other legs as before.
vi.mock('../lib/db/opRosterDrop.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opRosterDrop')>()),
    MEMBER_JUDGE_SELECT: 'id, organization_id, role_id',
    readOperationVerdictSource: async (hostOrgId: string, operationId: string) => ({
        source: { id: operationId, status: 'Concluded', type: 'Other', organizationId: hostOrgId, clearanceLevel: null, limitingMarkers: [] },
        code: null,
    }),
    strictOperationReader: async (raw: Record<string, unknown>) => ({ id: raw.id, organizationId: raw.organization_id, permissions: [] }),
}));

import { broadcastOperationAlert, moveOperationStatus } from '../lib/db/ops';
import { refreshLogLevel } from '../lib/log';

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const ALLY_ORG = 'org-ally';        // accepted ally of OP_JOINT
const PENDING_ORG = 'org-pending';  // invited to OP_JOINT, never accepted
const EX_ALLY_ORG = 'org-ex-ally';  // was an ally of OP_JOINT; its allied row was deleted
const ACTOR = 7;
const OP = '0a0a0a0a-0000-4000-8000-000000000001';
const OP_OTHER = '0a0a0a0a-0000-4000-8000-000000000002';
const OP_JOINT = '0a0a0a0a-0000-4000-8000-000000000003';
const OP_MANY = '0a0a0a0a-0000-4000-8000-000000000004';
const OP_MISSING = '0a0a0a0a-0000-4000-8000-0000000000ff';
const MSG = 'Hold at the jump point';
const PERM_OPS_VIEW = 1;
const PERM_REQUEST_CREATE = 2;
const ROLE_MEMBER = 101;
const ROLE_CLIENT = 102;
const ROLE_OTHER = 201;
const ROLE_ALLY = 301;
const ROLE_EX_ALLY = 401;
const ROLE_PENDING = 501;

const participantsOf = (operationId: string) =>
    (h.fake.state.tables.operation_participants ?? []).filter((r) => r.operation_id === operationId);
const operation = (id: string) => (h.fake.state.tables.operations ?? []).find((r) => r.id === id);

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.broadcasts.push({ channel: s.channel, event: s.event }); });

beforeEach(() => {
    h.pushes = [];
    h.broadcasts = [];
    h.failUsersReadAt = null;
    h.usersRequests = 0;
    h.fake = makeOpsFake({
        operations: [
            { id: OP, organization_id: ORG, status: 'Active', clearance_level: 0, is_joint: false, live_status: 'Engaged' },
            { id: OP_OTHER, organization_id: OTHER_ORG, status: 'Active', clearance_level: 0, is_joint: false, live_status: 'Engaged' },
            { id: OP_JOINT, organization_id: ORG, status: 'Active', clearance_level: 0, is_joint: true, live_status: null },
        ],
        operation_allied_orgs: [
            { id: 1, operation_id: OP_JOINT, organization_id: ALLY_ORG, accepted: true },
            { id: 2, operation_id: OP_JOINT, organization_id: PENDING_ORG, accepted: false },
        ],
        operation_participants: [
            { operation_id: OP, user_id: 11, rsvp_status: 'Attending', is_ready: true, live_status: 'Engaged' },
            { operation_id: OP, user_id: 12, rsvp_status: 'Pending', is_ready: true, live_status: 'RTB' },
            { operation_id: OP, user_id: 13, rsvp_status: 'Declined', is_ready: false, live_status: null },
            { operation_id: OP_OTHER, user_id: 21, rsvp_status: 'Attending', is_ready: true, live_status: 'Engaged' },
            { operation_id: OP_JOINT, user_id: 11, rsvp_status: 'Attending', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 13, rsvp_status: 'Declined', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 14, rsvp_status: 'Attending', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 15, rsvp_status: 'Attending', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 16, rsvp_status: 'Attending', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 31, rsvp_status: 'Attending', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 41, rsvp_status: 'Attending', is_ready: false, live_status: null },
            { operation_id: OP_JOINT, user_id: 51, rsvp_status: 'Attending', is_ready: false, live_status: null },
            // No users row at all: a participant the recipient read cannot place.
            { operation_id: OP_JOINT, user_id: 99, rsvp_status: 'Attending', is_ready: false, live_status: null },
        ],
        users: [
            { id: 11, organization_id: ORG, role_id: ROLE_MEMBER, deleted_at: null },
            { id: 12, organization_id: ORG, role_id: ROLE_MEMBER, deleted_at: null },
            { id: 13, organization_id: ORG, role_id: ROLE_MEMBER, deleted_at: null },
            // Left via user:delete_self: soft-deleted, participant row and push subscriptions kept.
            { id: 14, organization_id: ORG, role_id: ROLE_MEMBER, deleted_at: '2026-09-01T00:00:00.000Z' },
            // Joined as a member, later demoted to Client: the participant row stays.
            { id: 15, organization_id: ORG, role_id: ROLE_CLIENT, deleted_at: null },
            // No role at all.
            { id: 16, organization_id: ORG, role_id: null, deleted_at: null },
            { id: 21, organization_id: OTHER_ORG, role_id: ROLE_OTHER, deleted_at: null },
            { id: 31, organization_id: ALLY_ORG, role_id: ROLE_ALLY, deleted_at: null },
            { id: 41, organization_id: EX_ALLY_ORG, role_id: ROLE_EX_ALLY, deleted_at: null },
            { id: 51, organization_id: PENDING_ORG, role_id: ROLE_PENDING, deleted_at: null },
        ],
        // The alert's read gate is operations:view: every org's member role grants it, so the org
        // and deletion legs are tested on their own; ORG's Client role grants only request:create.
        permissions: [
            { id: PERM_OPS_VIEW, name: 'operations:view' },
            { id: PERM_REQUEST_CREATE, name: 'request:create' },
        ],
        role_permissions: [
            ...[ROLE_MEMBER, ROLE_OTHER, ROLE_ALLY, ROLE_EX_ALLY, ROLE_PENDING].map((role_id) => ({ role_id, permission_id: PERM_OPS_VIEW })),
            { role_id: ROLE_MEMBER, permission_id: PERM_REQUEST_CREATE },
            { role_id: ROLE_CLIENT, permission_id: PERM_REQUEST_CREATE },
        ],
        // Each org's placed system Client role (placedClientRoleId): a Client is never told, whatever their role holds.
        roles: [
            { id: ROLE_CLIENT, organization_id: ORG, name: 'Client', is_system: true },
            { id: 902, organization_id: ALLY_ORG, name: 'Client', is_system: true },
            { id: 903, organization_id: OTHER_ORG, name: 'Client', is_system: true },
            { id: 904, organization_id: EX_ALLY_ORG, name: 'Client', is_system: true },
            { id: 905, organization_id: PENDING_ORG, name: 'Client', is_system: true },
        ],
    }, { validate: ['operations', 'operation_participants', 'users', 'role_permissions'] });
});

const pushedTo = () => h.pushes.flatMap((p) => p.userIds).sort((a, b) => a - b);
/** org -> the ids its one notice call carried. */
const pushedByOrg = () => Object.fromEntries(h.pushes.map((p) => [p.organizationId, [...p.userIds].sort((a, b) => a - b)]));
const alertedOrgs = () => h.broadcasts
    .filter((b) => b.event === 'operation_alert')
    .map((b) => b.channel.replace(/^db-(staff|changes)-/, ''))
    .sort();
const usersReads = () => h.fake.state.calls.filter((c) => c.table === 'users' && c.verb === 'select');

describe('the fake refuses columns the table does not have', () => {
    it('knows the real participant columns and refuses time_left on read and on write', async () => {
        const cols = exportColumnsOf('operation_participants');
        for (const c of ['operation_id', 'user_id', 'is_ready', 'live_status']) expect(cols.has(c)).toBe(true);
        expect(cols.has('time_left')).toBe(false);

        const read = await h.fake.client.from('operation_participants')
            .select('user_id').eq('operation_id', OP).is('time_left', null);
        expect(read.error?.code).toBe('42703');
        expect(read.data).toBeNull();

        const write = await h.fake.client.from('operation_participants')
            .update({ is_ready: false, time_left: 'now' }).eq('operation_id', OP);
        expect(write.error?.code).toBe('PGRST204');
        expect(participantsOf(OP)[0].is_ready).toBe(true);
    });
});

describe('broadcastOperationAlert', () => {
    it('pushes the alert to every participant row of the operation but a declined RSVP', async () => {
        await broadcastOperationAlert(OP, 'Form up at the hangar', ORG, 'Command');

        expect(h.pushes).toHaveLength(1);
        expect([...h.pushes[0].userIds].sort((a, b) => a - b)).toEqual([11, 12]);
        expect(h.pushes[0].payload.body).toBe('Form up at the hangar');
    });
});

// The rule: the push audience of an op alert is the alert's READ audience. operation:get_alert lets the
// host org and its ACCEPTED allies read it back (verifyOperationAccess); a participant row proves
// neither, because removing an ally deletes only its operation_allied_orgs row and a member who deleted
// their account keeps theirs.
describe('broadcastOperationAlert on a joint op: the push reaches only members who may read the alert', () => {
    it("files one notice per org: the host's and the accepted ally's live members, a declined RSVP left out", async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedByOrg()).toEqual({ [ORG]: [11], [ALLY_ORG]: [31] });
        expect(pushedTo()).not.toContain(13);
        expect(h.pushes).toHaveLength(2);
        for (const p of h.pushes) expect(p.payload.body).toBe(MSG);
    });

    it('does not push to a member of a former ally (its allied row is gone, its participant row is not)', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedTo()).not.toContain(41);
        expect(h.pushes.map((p) => p.organizationId)).not.toContain(EX_ALLY_ORG);
    });

    it('does not push to a member of an org whose invite was never accepted', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedTo()).not.toContain(51);
        expect(h.pushes.map((p) => p.organizationId)).not.toContain(PENDING_ORG);
    });

    it('does not push to a member who deleted their account', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedTo()).not.toContain(14);
    });

    it('does not push to a participant whose role does not hold operations:view (a member demoted to Client)', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedTo()).not.toContain(15);
    });

    it('does not push to a participant with no role', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedTo()).not.toContain(16);
    });

    it('pushes to nobody when operations:view is not a permission on this database', async () => {
        h.fake.state.tables.permissions = h.fake.state.tables.permissions.filter((p) => p.name !== 'operations:view');
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(h.pushes).toHaveLength(0);
    });

    it('drops a participant the recipient read cannot place, rather than filing it under the host', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(pushedTo()).not.toContain(99);
        expect(pushedByOrg()[ORG]).toEqual([11]);
    });

    it('an alert sent by an ally is broadcast to the host org too, and to no pending or former ally', async () => {
        await broadcastOperationAlert(OP_JOINT, MSG, ALLY_ORG, 'Ally Command');

        expect(alertedOrgs()).toEqual([ALLY_ORG, ORG].sort());
        expect(pushedByOrg()).toEqual({ [ORG]: [11], [ALLY_ORG]: [31] });
    });

    it('reads the recipients in id lists of at most 100', async () => {
        const many = Array.from({ length: 250 }, (_, i) => 1000 + i);
        h.fake.state.tables.operations.push({ id: OP_MANY, organization_id: ORG, status: 'Active', clearance_level: 0, is_joint: false, live_status: null });
        for (const id of many) {
            h.fake.state.tables.users.push({ id, organization_id: ORG, role_id: ROLE_MEMBER, deleted_at: null });
            h.fake.state.tables.operation_participants.push({ operation_id: OP_MANY, user_id: id, rsvp_status: 'Attending', is_ready: false, live_status: null });
        }

        await broadcastOperationAlert(OP_MANY, 'All hands', ORG, 'Command');

        expect(pushedTo()).toEqual(many);
        const idLists = usersReads().map((c) => c.filters.find((f) => f.op === 'in' && f.col === 'id')?.val as unknown[] | undefined);
        expect(idLists.length).toBeGreaterThanOrEqual(3);
        for (const list of idLists) {
            expect(list).toBeDefined();
            expect(list!.length).toBeLessThanOrEqual(100);
        }
    });
});

/** The close, as operation:update_status hands it over after the write guard (staff, unsettled). */
const close = (operationId: string, hostOrgId: string) => moveOperationStatus({
    operationId, hostOrgId, from: 'Active' as never, to: 'Concluded', actorId: ACTOR, staff: true, deputy: false, settledAt: null,
    lock: { locksAt: null, locked: false }, lockWords: '',
    checklist: { scheduledStart: null, description: null, commsPlanCount: 0, payoutMode: null },
});

describe('moveOperationStatus → Concluded (the close)', () => {
    // The conclude path reads the actor through getUserById, whose embed select the fake does not
    // model on a validated table; `users` is validated for the alert's recipient read only.
    beforeEach(() => { delete h.fake.state.columns.users; });

    it("resets readiness and live status for the operation's participants, and only theirs", async () => {
        await close(OP, ORG);

        expect(operation(OP)?.status).toBe('Concluded');
        const rows = participantsOf(OP);
        expect(rows).toHaveLength(3);
        for (const r of rows) {
            expect(r.is_ready).toBe(false);
            expect(r.live_status).toBeNull();
        }
        expect(participantsOf(OP_OTHER)[0]).toMatchObject({ is_ready: true, live_status: 'Engaged' });
    });

    it("refuses another org's op and touches none of its participants", async () => {
        // The compare-and-set is org-scoped: a foreign id matches no row, so nothing is written.
        await expect(close(OP_OTHER, ORG)).rejects.toMatchObject({ clientCode: 'OP_CHANGED' });
        // A RenderableDenial is a SecurityDenial: the refusal is audited through the dispatcher.
        await expect(close(OP_OTHER, ORG)).rejects.toBeInstanceOf(SecurityDenial);

        expect(operation(OP_OTHER)?.status).toBe('Active');
        expect(participantsOf(OP_OTHER)[0]).toMatchObject({ is_ready: true, live_status: 'Engaged' });
        expect(h.fake.state.calls.filter((c) => c.table === 'operation_participants' && c.verb === 'update')).toHaveLength(0);
    });
});

describe('a failed participant read or reset is logged, not swallowed', () => {
    let stderrSpy: ReturnType<typeof vi.spyOn>;
    let savedLevel: string | undefined;

    beforeEach(() => {
        savedLevel = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = 'warn';
        refreshLogLevel();
        stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        stderrSpy.mockRestore();
        if (savedLevel === undefined) delete process.env.LOG_LEVEL;
        else process.env.LOG_LEVEL = savedLevel;
        refreshLogLevel();
    });

    const records = (): Array<Record<string, unknown>> => (stderrSpy.mock.calls as unknown[][])
        .map((c: unknown[]) => String(c[0]).trim())
        .filter((line: string) => line.startsWith('{'))
        .map((line: string) => JSON.parse(line) as Record<string, unknown>);

    it('logs the alert participant read failure with the operation and code', async () => {
        h.fake.state.faults['operation_participants:select'] = { code: 'XX000', message: 'injected fault' };
        await broadcastOperationAlert(OP, 'Form up', ORG, 'Command');

        expect(h.pushes).toHaveLength(0);
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP, code: 'XX000' }));
    });

    it('logs the conclude reset failure with the operation and code, and the conclusion stands', async () => {
        delete h.fake.state.columns.users; // getUserById's embed select (see the conclude describe)
        h.fake.state.faults['operation_participants:update'] = { code: 'XX000', message: 'injected fault' };
        await close(OP, ORG);

        expect(operation(OP)?.status).toBe('Concluded');
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP, code: 'XX000' }));
    });

    it('fails closed when the alert recipient read fails: no push, logged', async () => {
        h.fake.state.faults['users:select'] = { code: 'XX001', message: 'injected fault' };
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(h.pushes).toHaveLength(0);
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP_JOINT, code: 'XX001' }));
    });

    it('a failed read on a later chunk sends nothing at all, not the chunks already read', async () => {
        const many = Array.from({ length: 250 }, (_, i) => 1000 + i);
        h.fake.state.tables.operations.push({ id: OP_MANY, organization_id: ORG, status: 'Active', clearance_level: 0, is_joint: false, live_status: null });
        for (const id of many) {
            h.fake.state.tables.users.push({ id, organization_id: ORG, role_id: ROLE_MEMBER, deleted_at: null });
            h.fake.state.tables.operation_participants.push({ operation_id: OP_MANY, user_id: id, rsvp_status: 'Attending', is_ready: false, live_status: null });
        }
        h.failUsersReadAt = 2;

        await broadcastOperationAlert(OP_MANY, 'All hands', ORG, 'Command');

        expect(usersReads().length).toBeGreaterThanOrEqual(2);
        expect(h.pushes).toHaveLength(0);
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP_MANY, code: 'XX002' }));
    });

    it('fails closed when the role grant read fails: no push, logged', async () => {
        h.fake.state.faults['role_permissions:select'] = { code: 'XX003', message: 'injected fault' };
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(h.pushes).toHaveLength(0);
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP_JOINT, code: 'XX003' }));
    });

    it('fails closed when the permission read fails: no push, logged', async () => {
        h.fake.state.faults['permissions:select'] = { code: 'XX004', message: 'injected fault' };
        await broadcastOperationAlert(OP_JOINT, MSG, ORG, 'Command');

        expect(h.pushes).toHaveLength(0);
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP_JOINT, code: 'XX004' }));
    });

    it('sends nothing for an operation that cannot be found (no push, no broadcast, no alert row), and logs it', async () => {
        await broadcastOperationAlert(OP_MISSING, MSG, ORG, 'Command');

        expect(h.pushes).toHaveLength(0);
        expect(h.broadcasts).toEqual([]);
        expect(h.fake.state.calls.filter((c) => c.table === 'operation_alerts')).toEqual([]);
        expect(records()).toContainEqual(expect.objectContaining({ module: 'db.ops', operationId: OP_MISSING }));
    });
});
