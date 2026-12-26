import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';

// =============================================================================
// A guest key is never undone by the write that named it, and a task or a command role never names an ally's member
// off the roster or their Client
// =============================================================================
// Through the REAL dispatcher (api/services.ts -> api/actions/operations.ts `phased` -> lib/db/*), over the operations
// server's PostgREST-shaped fake (tests/fixtures/m02Fake.ts; the harness of tests/opM02Dispatch.test.ts). `phased` answers
// through guestKeysInAnswer (lib/db/opGuests.ts): every member of another org than the caller's it names is their key.
// The task and command-role writers hold another org's member to this operation's roster and the guest Client check
// (lib/db/ops.ts assertAssigneeOnOperation), refused in one sentence whatever the reason.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ALLY = 'bbbbbbbb-0000-4000-8000-000000000002';
const THIRD = 'cccccccc-0000-4000-8000-000000000003';
const CLIENT_ROLE = 99;

const OP = {
    sched: '10000000-0000-4000-8000-000000000001',
    draft: '10000000-0000-4000-8000-000000000002',
    active: '10000000-0000-4000-8000-000000000003',
    done: '10000000-0000-4000-8000-000000000004',
    locked: '10000000-0000-4000-8000-000000000005',
    pin: '10000000-0000-4000-8000-000000000006',
    owned: '10000000-0000-4000-8000-000000000007',
    owned2: '10000000-0000-4000-8000-000000000008',
    classified: '10000000-0000-4000-8000-000000000009',
    bare: '10000000-0000-4000-8000-00000000000a',
};

const MANAGE = ['operations:view', 'operations:manage', 'operations:create'];
const VIEW = ['operations:view'];
const USERS: Record<number, Row> = {
    1: { id: 1, name: 'Cmdr', organizationId: ORG, roleId: 2, permissions: MANAGE },
    2: { id: 2, name: 'Member', organizationId: ORG, roleId: 3, permissions: VIEW },
    3: { id: 3, name: 'Owner without view', organizationId: ORG, roleId: 4, permissions: [] },
    4: { id: 4, name: 'Ally manager', organizationId: ALLY, roleId: 12, permissions: MANAGE },
    5: { id: 5, name: 'Client', organizationId: ORG, roleId: CLIENT_ROLE, permissions: [...MANAGE] },
    6: { id: 6, name: 'Deputy', organizationId: ORG, roleId: 3, permissions: VIEW },
    7: { id: 7, name: 'Owner with view', organizationId: ORG, roleId: 3, permissions: VIEW },
    8: { id: 8, name: 'Pilot', organizationId: ORG, roleId: 3, permissions: [...VIEW, 'fleet:manage_own'] },
};

/** A fixed id for every randomUUID the dispatcher draws (its requestId), when a case sets one. */
const fixedUuid = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:crypto')>();
    return { ...actual, default: actual, randomUUID: () => fixedUuid.value ?? actual.randomUUID() };
});

/** An answer as the caller reads it, less the ids the server generates (a requestId is random and may hold any four digits). */
const answerWithoutGeneratedIds = (body: unknown): string => JSON.stringify(body, (key, value: unknown) => (key === 'requestId' ? undefined : value));

const h = vi.hoisted(() => ({
    fake: null as unknown as M02Fake,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    notifies: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args?: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: () => ({ userId: h.user?.id }),
    tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async (input: Record<string, unknown>) => { h.notifies.push(input); return { recipientIds: ((input.to as { users?: number[] }).users ?? []), notificationIds: [] }; },
    resolveNotifications: async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; },
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number) => [1, 2, 4, 6, 7, 10].includes(id),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    // The host's system roles, by id (an Alliances notice's audience leaves the Client role out, failing closed).
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' }, member: { id: 3, name: 'Member' }, dispatcher: { id: 2, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    resolveActingUser: async (u: any) => u,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, perUserActionLimiter } = await import('../api/services');
const { operationActions } = await import('../api/actions/operations');
const { cache } = await import('../lib/cache');
const { RETIRED_OPERATION_ACTIONS } = await import('../lib/operations/phase');
const { guestKeyOf, guestKeysInAnswer, NOT_NAMED_HERE_WORDS } = await import('../lib/db/opGuests');
const { _resetNudges } = await import('../lib/db/ops');

const HOUR = 3600_000;
const iso = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
const participant = (op: string, userId: number, extra: Row = {}): Row => ({
    operation_id: op, user_id: userId, attendance_status: 'Registered', is_ready: false, rsvp_status: 'Accepted', joined_at: iso(-48), ...extra,
});
function opRow(id: string, extra: Row = {}): Row {
    return {
        id, organization_id: ORG, owner_id: 1, name: `Op ${id.slice(-2)}`, type: 'PvE', status: 'Scheduled',
        description: 'Take the outpost.', comms_plan: [{ id: 'n1', label: 'Command' }], is_special: false, join_code: 'SECRET',
        commander_notes: 'Staff only.', clearance_level: 0, is_joint: false, payout_mode: 'equal',
        scheduled_start: iso(24), scheduled_end: iso(27), active_start_time: null, active_end_time: null,
        debrief_locks_at: null, settled_at: null, created_at: iso(-72), updated_at: iso(-72), total_uec: 0, total_costs: 0,
        limiting_markers: [], allied_orgs: [], participants: [], owner: { id: 1, name: 'Cmdr' }, log: [],
        ...extra,
    };
}

function seed(): Record<string, Row[]> {
    return {
        operations: [
            opRow(OP.sched, { is_joint: true }),
            opRow(OP.draft, { status: 'Planning' }),
            opRow(OP.active, { status: 'Active', active_start_time: iso(-2) }),
            opRow(OP.done, { status: 'Concluded', active_start_time: iso(-30), active_end_time: iso(-26), debrief_locks_at: iso(24 * 10) }),
            opRow(OP.locked, { status: 'Concluded', active_start_time: iso(-400), active_end_time: iso(-390), debrief_locks_at: iso(-1) }),
            opRow(OP.pin, { is_special: true, join_code: 'X1' }),
            opRow(OP.owned, { owner_id: 3 }),
            opRow(OP.owned2, { owner_id: 7 }),
            opRow(OP.classified, { is_joint: true, clearance_level: 3 }),
            opRow(OP.bare, { status: 'Planning', description: null, comms_plan: [] }),
        ],
        operation_allied_orgs: [
            { id: 1, operation_id: OP.sched, organization_id: ALLY, accepted: true },
            { id: 2, operation_id: OP.classified, organization_id: ALLY, accepted: true },
        ],
        operation_participants: [participant(OP.sched, 1), participant(OP.done, 2), participant(OP.locked, 2)],
        operation_ship_slots: [
            { id: 501, operation_id: OP.sched, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Solo', capacity: 1 },
            { id: 502, operation_id: OP.sched, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Wide', capacity: 3 },
            { id: 511, operation_id: OP.pin, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'PIN seat', capacity: 2 },
            { id: 521, operation_id: OP.done, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Done seat', capacity: 2 },
            { id: 531, operation_id: OP.draft, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Draft seat', capacity: 2 },
            { id: 541, operation_id: OP.active, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Live seat', capacity: 2 },
        ],
        operation_slot_assignments: [],
        operation_grants: [
            { id: 1, organization_id: ORG, operation_id: OP.sched, user_id: 6, scope: 'run' },
            { id: 2, organization_id: ORG, operation_id: OP.draft, user_id: 6, scope: 'run' },
            { id: 3, organization_id: ORG, operation_id: OP.done, user_id: 6, scope: 'run' },
            { id: 4, organization_id: ORG, operation_id: OP.active, user_id: 6, scope: 'run' },
        ],
        operation_seat_events: [],
        operation_log_entries: [],
        operation_phases: [],
        operation_aar_entries: [],
        operation_reminders: [],
        fleet_bookings: [],
        settings: [],
        users: Object.values(USERS).map((u) => ({ id: u.id, organization_id: u.organizationId, role_id: u.roleId, deleted_at: null, name: u.name })),
        user_ships: [
            { id: 900, organization_id: ORG, user_id: 8, status: 'Owned', ship_id: 77, custom_name: 'Kestrel' },
            { id: 901, organization_id: ORG, user_id: 2, status: 'Owned', ship_id: 78, custom_name: 'Not yours' },
        ],
        operation_limiting_markers: [],
        // The operation notices' read gate (operations:view), for the roles the seed's members sit in.
        permissions: [{ id: 1, name: 'operations:view' }],
        role_permissions: [{ role_id: 2, permission_id: 1 }, { role_id: 3, permission_id: 1 }],
    };
}

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
async function as(userId: number, action: string, payload: Record<string, unknown> = {}) {
    const u = USERS[userId];
    h.user = { ...u, auth_user_id: `auth-${userId}`, role: u.roleId === CLIENT_ROLE ? 'Client' : 'Member', tokensValidFrom: null };
    h.ctx = { type: 'TENANT', organizationId: u.organizationId, ownerId: 'portal-owner', slug: 'org' };
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const op = (id: string) => h.fake.tables.operations.find((o) => o.id === id) as Row;

beforeEach(() => {
    h.fake = makeM02Fake(seed(), { rpc: SEAT_RPC });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.audits = [];
    h.notifies = [];
    h.resolves = [];
    cache.clear();
    perUserActionLimiter._reset();
    fixedUuid.value = null;
});

// ── The answer to a write that names a guest by key ─────────────────────────────────────────────────────────────
// User 4 is the ally's member (ALLY, accepted on OP.sched). The host reads them only as guestKeyOf(OP.sched, 4): a write
// naming that key acts on them (withGuestTargets) and its answer names them by the key again (guestKeysInAnswer), never 4.
const KEY = () => guestKeyOf(OP.sched, 4);
/** Any field of an answer naming a member, holding the guest's real id. */
const leaksId4 = (body: unknown) => /"(nudged|assigned_user_id|assignedUserId|userId|user_id|targetUserId|targetUserIds|assigneeId|assignee_id|assigned_by|assignedBy|id)":\[?(\d+,)*4[,\]}]/.test(JSON.stringify(body));
const seatGuest = () => {
    h.fake.tables.operation_participants.push(participant(OP.sched, 4));
    h.fake.tables.operation_slot_assignments.push({ id: 700, operation_id: OP.sched, slot_id: 502, user_id: 4, status: 'assigned', assigned_by: 4, user_ship_id: null });
};
/** The guest on the Concluded operation too (its debrief open), so a debrief write reaches the person rule: the ally
 *  accepted there and 4 on its roster. Returns the guest's key on it. */
const guestOnDone = (): number => {
    op(OP.done).is_joint = true;
    h.fake.tables.operation_allied_orgs.push({ id: 9, operation_id: OP.done, organization_id: ALLY, accepted: true });
    h.fake.tables.operation_participants.push(participant(OP.done, 4));
    return guestKeyOf(OP.done, 4);
};

describe('every write that takes a target answers with the guest\'s key, never their user id', () => {
    it('operation:nudge names the guest by key: { nudged: [<key>] }', async () => {
        Object.assign(op(OP.sched), { status: 'Active', active_start_time: iso(-1) });
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        const res = await as(1, 'operation:nudge', { operationId: OP.sched, targetUserIds: [KEY()] });
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ data: { nudged: [KEY()] } });
        expect(leaksId4(res.body)).toBe(false);
    });

    it('operation:add_task assigned by key: the row answers assigned_user_id = <key>, and the guest is the one assigned', async () => {
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        const res = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Escort the hauler', assignedUserId: KEY() } });
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.body)).toContain(`"assigned_user_id":${KEY()}`);
        expect(leaksId4(res.body)).toBe(false);
        expect(h.fake.tables.operation_tasks?.at(-1)).toMatchObject({ assigned_user_id: 4 });
    });

    it('operation:add_command_node assigned by key: the row answers assigned_user_id = <key>', async () => {
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        const res = await as(1, 'operation:add_command_node', { operationId: OP.sched, data: { label: 'Wing 2 lead', nodeType: 'position', assignedUserId: KEY() } });
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.body)).toContain(`"assigned_user_id":${KEY()}`);
        expect(leaksId4(res.body)).toBe(false);
    });

    // The rest of the writes that take a target: whatever each answers (a refusal included), never the guest's id.
    const TARGETED: Array<[string, () => Record<string, unknown>]> = [
        ['operation:assign_slot', () => ({ operationId: OP.sched, slotId: 501, targetUserId: KEY() })],
        ['operation:remove_slot_assignment', () => ({ operationId: OP.sched, targetUserId: KEY() })],
        ['operation:add_participant', () => ({ operationId: OP.sched, targetUserId: KEY() })],
        ['operation:update_participant', () => ({ operationId: OP.sched, targetUserId: KEY(), updates: { attendanceStatus: 'Attended' } })],
        ['operation:leave', () => ({ operationId: OP.sched, targetUserId: KEY() })],
        ['operation:grant_run', () => ({ operationId: OP.sched, targetUserId: KEY() })],
        ['operation:revoke_run', () => ({ operationId: OP.sched, targetUserId: KEY() })],
        ['operation:set_payout_splits', () => ({ operationId: OP.sched, splits: [{ userId: KEY(), percent: 50 }, { userId: 1, percent: 50 }] })],
        ['operation:update_task', () => ({ operationId: OP.sched, taskId: 1, data: { assignedUserId: KEY() } })],
        ['operation:update_command_node', () => ({ operationId: OP.sched, nodeId: 1, data: { assignedUserId: KEY() } })],
        // A debrief write: on the Concluded operation, where the debrief is open (on a Scheduled one the class guard refuses
        // it before any person is read).
        ['operation:add_action', () => ({ operationId: OP.done, text: 'Debrief the escort', assigneeId: guestOnDone() })],
    ];
    it.each(TARGETED)('%s', async (action, payload) => {
        seatGuest();
        const res = await as(1, action, payload());
        expect(leaksId4(res.body), `${action} answered ${res.statusCode} ${JSON.stringify(res.body)}`).toBe(false);
    });

    it('guestKeysInAnswer: a member of another org by key (ids, lists and user objects as the label); ours and an unplaced id as they came', async () => {
        const answer = { userId: 1, nudged: [4, 2], row: { assigned_user_id: 4, owner_id: 777 }, assignee: { id: 4, name: 'Ally manager', avatarUrl: 'x' } };
        const out = await guestKeysInAnswer(answer, OP.sched, ORG, 1);
        expect(out.userId).toBe(1);
        expect(out.nudged).toEqual([KEY(), 2]);
        expect(out.row).toEqual({ assigned_user_id: KEY(), owner_id: 777 });
        expect(out.assignee.id).toBe(KEY());
        expect(JSON.stringify(out)).not.toContain('Ally manager');
        expect(answer.nudged).toEqual([4, 2]); // never mutates
    });

    it('an answer naming only the caller reads nothing', async () => {
        const from = vi.spyOn(h.fake.client, 'from');
        const answer = { userId: 1, slotId: 501 };
        expect(await guestKeysInAnswer(answer, OP.sched, ORG, 1)).toBe(answer);
        expect(from).not.toHaveBeenCalled();
    });
});

// ── A task's or a command role's member: an ally's member only once on this operation's roster, never a Client ──
describe('a task or a command role names a member of another org only on this operation\'s roster, never their Client', () => {
    /** Refused (the cross-org SecurityDenial, as every stranger is): never a 200. */
    const refused = (res: { statusCode: number; body: Record<string, unknown> | undefined }) => res.statusCode >= 400 && res.body?.success === false;
    /** What the caller is told, the request id aside. */
    const words = (res: { statusCode: number; body: Record<string, unknown> | undefined }) => ({ status: res.statusCode, message: res.body?.message });
    const allyClient = () => {
        h.fake.tables.users.push({ id: 9, organization_id: ALLY, role_id: CLIENT_ROLE, deleted_at: null, name: 'Ally Client' });
        h.users[9] = { id: 9, name: 'Ally Client', organizationId: ALLY, roleId: CLIENT_ROLE, permissions: [] };
    };

    it("the ally's Client (never on the roster) by raw id: refused, nothing written, nobody told", async () => {
        allyClient();
        const res = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Escort', assignedUserId: 9 } });
        expect(refused(res)).toBe(true);
        expect(h.audits.map((a) => a.event)).toContain('authz.cross_org.denied');
        expect(h.fake.tables.operation_tasks ?? []).toHaveLength(0);
        expect(h.notifies).toHaveLength(0);
    });

    it("the ally's Client somehow on the roster, named by key: GUEST_IS_CLIENT, nothing written", async () => {
        allyClient();
        h.fake.tables.operation_participants.push(participant(OP.sched, 9));
        const res = await as(1, 'operation:add_command_node', { operationId: OP.sched, data: { label: 'Lead', nodeType: 'position', assignedUserId: guestKeyOf(OP.sched, 9) } });
        expect(res.statusCode).toBe(403);
        expect(JSON.stringify(res.body)).toContain('GUEST_IS_CLIENT');
        expect(h.fake.tables.operation_command_nodes ?? []).toHaveLength(0);
    });

    it('an ally member on nothing of this operation, by raw id: refused in the same words as a stranger (no membership oracle)', async () => {
        const offRoster = await as(1, 'operation:add_command_node', { operationId: OP.sched, data: { label: 'Lead', nodeType: 'position', assignedUserId: 4 } });
        h.fake.tables.users.push({ id: 31, organization_id: 'cccccccc-0000-4000-8000-000000000003', role_id: 3, deleted_at: null, name: 'Stranger' });
        const stranger = await as(1, 'operation:add_command_node', { operationId: OP.sched, data: { label: 'Lead', nodeType: 'position', assignedUserId: 31 } });
        const nobody = await as(1, 'operation:add_command_node', { operationId: OP.sched, data: { label: 'Lead', nodeType: 'position', assignedUserId: 99999 } });
        expect(refused(offRoster)).toBe(true);
        expect(words(offRoster)).toEqual(words(stranger));
        expect(words(offRoster)).toEqual(words(nobody));
        expect(h.fake.tables.operation_command_nodes ?? []).toHaveLength(0);
    });

    it('the same ally member once on the roster, by raw id: refused as a stranger is (only their key names them)', async () => {
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        h.fake.tables.users.push({ id: 31, organization_id: THIRD, role_id: 3, deleted_at: null, name: 'Stranger' });
        const res = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Escort', assignedUserId: 4 } });
        const stranger = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Escort', assignedUserId: 31 } });
        expect(refused(res)).toBe(true);
        expect(words(res)).toEqual(words(stranger));
        expect(JSON.stringify(res.body)).not.toContain(String(KEY()));
        expect(h.fake.tables.operation_tasks ?? []).toHaveLength(0);
        const byKey = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Escort', assignedUserId: KEY() } });
        expect(byKey.statusCode).toBe(200);
        expect(h.fake.tables.operation_tasks?.at(-1)).toMatchObject({ assigned_user_id: 4 });
    });

    it('update_task moves a task onto an off-roster ally member: refused the same way', async () => {
        h.fake.tables.operation_tasks = [{ id: 1, operation_id: OP.sched, title: 'Escort', assigned_user_id: null }];
        const res = await as(1, 'operation:update_task', { operationId: OP.sched, taskId: 1, data: { assignedUserId: 4 } });
        expect(refused(res)).toBe(true);
        expect(h.fake.tables.operation_tasks[0].assigned_user_id).toBeNull();
    });

    it("the host's own member off the roster is assigned as before (the host's rules)", async () => {
        const res = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Escort', assignedUserId: 2 } });
        expect(res.statusCode).toBe(200);
        expect(h.fake.tables.operation_tasks?.at(-1)).toMatchObject({ assigned_user_id: 2 });
    });
});

// ── A member is named by a positive integer or a guest key; plain digits are read as their integer (PostgREST casts "31") ─
describe('a task or a command role named by a string is refused and nothing is written, unless it is plain digits naming our own member, written as the integer', () => {
    const refused = (res: { statusCode: number; body: Record<string, unknown> | undefined }) => res.statusCode >= 400 && res.body?.success === false;
    const WRITERS: Array<[string, (id: unknown) => Record<string, unknown>, () => Row[] | undefined]> = [
        ['operation:add_task', (id) => ({ operationId: OP.sched, data: { title: 'Escort', assignedUserId: id } }), () => h.fake.tables.operation_tasks],
        ['operation:update_task', (id) => ({ operationId: OP.sched, taskId: 1, data: { assignedUserId: id } }), () => h.fake.tables.operation_tasks],
        ['operation:add_command_node', (id) => ({ operationId: OP.sched, data: { label: 'Lead', nodeType: 'position', assignedUserId: id } }), () => h.fake.tables.operation_command_nodes],
        ['operation:update_command_node', (id) => ({ operationId: OP.sched, nodeId: 1, data: { assignedUserId: id } }), () => h.fake.tables.operation_command_nodes],
    ];
    it.each(WRITERS)('%s', async (action, payload, rowsOf) => {
        h.fake.tables.users.push({ id: 9, organization_id: ALLY, role_id: CLIENT_ROLE, deleted_at: null, name: 'Ally Client' });
        h.fake.tables.users.push({ id: 31, organization_id: THIRD, role_id: 3, deleted_at: null, name: 'Stranger' });
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        h.fake.tables.operation_tasks = [{ id: 1, operation_id: OP.sched, title: 'Escort', assigned_user_id: null }];
        h.fake.tables.operation_command_nodes = [{ id: 1, operation_id: OP.sched, label: 'Lead', node_type: 'position', assigned_user_id: null }];
        // The ally's Client off the roster, a third org's member, the ally's member on the roster; the host's own member
        // in anything but plain digits.
        for (const id of ['9', '31', '4', ' 2', '2.0', 'x', '0_2', '', '0']) {
            const res = await as(1, action, payload(id));
            expect(refused(res), `${action} ${JSON.stringify(id)} answered ${res.statusCode} ${JSON.stringify(res.body)}`).toBe(true);
            expect(JSON.stringify(res.body)).not.toContain('Stranger');
        }
        expect((rowsOf() ?? []).map((r) => r.assigned_user_id ?? null).filter((v) => v !== null)).toEqual([]);
        expect(rowsOf() ?? []).toHaveLength(1);
        expect(h.notifies).toHaveLength(0);
        // The host's own member in plain digits is the member Postgres reads it as, and the row holds the integer.
        const own = await as(1, action, payload('2'));
        expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
        expect((rowsOf() ?? []).map((r) => r.assigned_user_id).filter((v) => v !== null && v !== undefined)).toEqual([2]);
    });
});

// ── Another org's member is named only by key: a raw id never comes back as a key ─────────────────────────────────
describe("a raw id naming another org's member is refused in a stranger's words, so no answer pairs an id with a key", () => {
    const words = (res: { statusCode: number; body: Record<string, unknown> | undefined }) => ({ status: res.statusCode, message: res.body?.message });
    const RAW: Array<[string, (id: unknown) => Record<string, unknown>]> = [
        ['operation:add_task', (id) => ({ operationId: OP.sched, data: { title: 'Escort', assignedUserId: id } })],
        ['operation:update_task', (id) => ({ operationId: OP.sched, taskId: 1, data: { assignedUserId: id } })],
        ['operation:add_command_node', (id) => ({ operationId: OP.sched, data: { label: 'Lead', nodeType: 'position', assignedUserId: id } })],
        ['operation:update_command_node', (id) => ({ operationId: OP.sched, nodeId: 1, data: { assignedUserId: id } })],
        ['operation:add_participant', (id) => ({ operationId: OP.sched, targetUserId: id })],
        ['operation:assign_slot', (id) => ({ operationId: OP.sched, slotId: 501, targetUserId: id })],
        ['operation:remove_slot_assignment', (id) => ({ operationId: OP.sched, targetUserId: id })],
        ['operation:update_participant', (id) => ({ operationId: OP.sched, targetUserId: id, updates: { attendanceStatus: 'Attended' } })],
        ['operation:leave', (id) => ({ operationId: OP.sched, targetUserId: id })],
        ['operation:set_payout_splits', (id) => ({ operationId: OP.sched, splits: [{ userId: id, percent: 50 }, { userId: 1, percent: 50 }] })],
        // On the Concluded operation (its debrief open): on a Scheduled one the class guard refuses every value first.
        ['operation:add_action', (id) => ({ operationId: OP.done, text: 'Debrief the escort', assigneeId: id })],
    ];
    const stage = () => {
        seatGuest();
        h.fake.tables.users.push({ id: 31, organization_id: THIRD, role_id: 3, deleted_at: null, name: 'Stranger' });
        h.fake.tables.operation_tasks = [{ id: 1, operation_id: OP.sched, title: 'Escort', assigned_user_id: null }];
        h.fake.tables.operation_command_nodes = [{ id: 1, operation_id: OP.sched, label: 'Lead', node_type: 'position', assigned_user_id: null }];
    };
    it.each(RAW)('%s', async (action, payload) => {
        stage();
        const stranger = await as(1, action, payload(31));
        // The person rule itself answers the stranger (no class or phase guard before it), so the battery below tests it.
        expect(words(stranger).message, `${action} answered ${stranger.statusCode} ${JSON.stringify(stranger.body)}`).toBe(NOT_NAMED_HERE_WORDS);
        const nobody = await as(1, action, payload(99999));
        // The guest by raw id, in any shape a write or Postgres could read as 4: a number, a string, inside an array
        // (PostgREST sends [4] as eq.4), a boolean (Number(true) is 1), "0_4" (Postgres 16 reads it as 4).
        for (const id of [4, '4', [4], ['4'], true, '0_4']) {
            const res = await as(1, action, payload(id));
            expect(res.statusCode, `${action} ${JSON.stringify(id)} answered ${res.statusCode} ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(400);
            expect(words(res), `${action} ${JSON.stringify(id)}`).toEqual(words(stranger));
            expect(words(res), `${action} ${JSON.stringify(id)}`).toEqual(words(nobody));
            expect(JSON.stringify(res.body)).not.toContain(String(KEY()));
        }
        expect(h.fake.tables.operation_tasks[0].assigned_user_id).toBeNull();
        expect(h.fake.tables.operation_command_nodes[0].assigned_user_id).toBeNull();
        // Nothing reached the guest: their mark, their seat and their notices are as they were.
        expect(h.fake.tables.operation_participants.find((r) => r.operation_id === OP.sched && r.user_id === 4)?.attendance_status).toBe('Registered');
        expect(h.fake.tables.operation_slot_assignments.filter((r) => r.user_id === 4).map((r) => r.status)).toEqual(['assigned']);
        expect(h.notifies).toHaveLength(0);
    });

    // A key resolves on the operation's answers and seat asks as well as its roster, so a write that refuses a guest off
    // the roster must not say who the key named (a refusal's words never pass through guestKeysInAnswer).
    it.each([
        ...RAW,
        ['operation:grant_run', (id: unknown) => ({ operationId: OP.sched, targetUserId: id })],
        ['operation:revoke_run', (id: unknown) => ({ operationId: OP.sched, targetUserId: id })],
        ['operation:nudge', (id: unknown) => ({ operationId: OP.sched, targetUserIds: [id] })],
    ] as Array<[string, (id: unknown) => Record<string, unknown>]>)('%s: a key naming an ally member off the roster (a Maybe answer) is never answered with their id', async (action, payload) => {
        const MAYBE = 4321;
        // The answer's requestId holds the same digits: only the member's id may not be there.
        fixedUuid.value = '00004321-4321-4321-8321-000000004321';
        stage();
        h.fake.tables.users.push({ id: MAYBE, organization_id: ALLY, role_id: 12, deleted_at: null, name: 'Ally maybe' });
        h.users[MAYBE] = { id: MAYBE, name: 'Ally maybe', organizationId: ALLY, roleId: 12, permissions: VIEW };
        h.fake.tables.operation_intents = [{ organization_id: ORG, operation_id: OP.sched, user_id: MAYBE, intent: 'maybe' }];
        const res = await as(1, action, payload(guestKeyOf(OP.sched, MAYBE)));
        expect(answerWithoutGeneratedIds(res.body), `${action} answered ${res.statusCode} ${JSON.stringify(res.body)}`).not.toMatch(/(^|[^0-9])4321([^0-9]|$)/);
        if (action === 'operation:set_payout_splits') {
            expect(res.statusCode).toBeGreaterThanOrEqual(400);
            expect(res.body?.message).toBe('Everyone in a split must be on the roster.');
        }
    });

    it('operation:nudge on a live operation: the guest by raw id is refused as a stranger is; by key, nudged by key', async () => {
        _resetNudges();
        Object.assign(op(OP.sched), { status: 'Active', active_start_time: iso(-1) });
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        h.fake.tables.users.push({ id: 31, organization_id: THIRD, role_id: 3, deleted_at: null, name: 'Stranger' });
        const guest = await as(1, 'operation:nudge', { operationId: OP.sched, targetUserIds: [4] });
        const stranger = await as(1, 'operation:nudge', { operationId: OP.sched, targetUserIds: [31] });
        expect(guest.statusCode).toBeGreaterThanOrEqual(400);
        expect(words(guest)).toEqual(words(stranger));
        expect(JSON.stringify(guest.body)).not.toContain(String(KEY()));
        expect(h.notifies).toHaveLength(0);
        const byKey = await as(1, 'operation:nudge', { operationId: OP.sched, targetUserIds: [KEY()] });
        expect(byKey.body).toMatchObject({ data: { nudged: [KEY()] } });
    });

    it("the ally's officer names their own org's member by raw id as before", async () => {
        h.fake.tables.users.push({ id: 10, organization_id: ALLY, role_id: 12, deleted_at: null, name: 'Ally pilot' });
        h.users[10] = { id: 10, name: 'Ally pilot', organizationId: ALLY, roleId: 12, permissions: VIEW };
        const res = await as(4, 'operation:add_participant', { operationId: OP.sched, targetUserId: 10 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.tables.operation_participants.some((r) => r.operation_id === OP.sched && r.user_id === 10)).toBe(true);
    });
});
