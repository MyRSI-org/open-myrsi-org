import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';

// =============================================================================
// The operations server, end to end through the REAL dispatcher
// =============================================================================
// api/services.ts → api/actions/operations.ts → lib/db/opPhase.ts (the one write guard) → lib/db/*
// over a PostgREST-shaped fake (tests/fixtures/m02Fake.ts; 015's seat functions modelled in
// tests/fixtures/m02Seats.ts, their SQL proven on PGlite and real Postgres). Only the session, the
// realtime emit, the module switch, the Client check, the member lookup and the notices are stubbed.
// The actor and the org are the dispatcher's: every payload below tries to forge them and loses.
//   - `operation:` is refused to a caller on the Client ROLE, whatever their role holds.
//   - the op-owner bypass needs operations:view.
//   - a RUN grant reaches RUN_SCOPE only, and only while the operation is Scheduled or Active.
//   - an accepted ally's managers run nothing on the host's operation.
//   - the phase gates per class: the order freezes at go-live, a concluded op takes no live
//     write, an op that ran is not deleted, money stops at the lock, the debrief opens at close.
//   - status moves exist or are refused in words, and publish names its gaps (OP_NOT_RUNNABLE);
//   - the projection on the detail read: the code and the commander's notes only to staff, a PIN
//     operation's stub off the roster, drafts hidden, an ally manager's clearance bypass closed;
//   - claiming a seat calls 015's function with the host org and the DISPATCHER's member;
//   - a hull is booked through fleet_bookings by its owner, in the host org only.
//   - a debrief action is an action notice WITH its resolve pair: complete, reassign, delete.
//   - closing marks only the unmarked rows, from the seat log, and writes no ledger row;
//   - the retired actions are gone.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ALLY = 'bbbbbbbb-0000-4000-8000-000000000002';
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
    // Each notice lands in the fake's notifications table too, one row a recipient with the spine's own columns, so a reader
    // of who already holds a notice reads what the real notify() would have written.
    notify: async (input: Record<string, unknown>) => {
        h.notifies.push(input);
        const users = (input.to as { users?: number[] }).users ?? [];
        for (const user_id of users) {
            (h.fake.tables.notifications ??= []).push({
                id: h.fake.nextId(), organization_id: input.organizationId, user_id, kind: input.kind, type: input.type,
                source: input.source ?? null, source_id: input.sourceId ?? null, resolved_at: null,
            });
        }
        return { recipientIds: users, notificationIds: [] };
    },
    resolveNotifications: async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; },
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number) => [1, 2, 6, 7].includes(id),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    // The host's system roles, by id (an Alliances notice's audience leaves the Client role out, failing closed).
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' }, member: { id: 3, name: 'Member' }, dispatcher: { id: 2, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
    // An operation notice's audience leaves the org's placed Client role out by its id.
    placedClientRoleId: async () => CLIENT_ROLE,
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
const { operationActions, PIN_MAX_MISSES, _resetPinGuesses } = await import('../api/actions/operations');
const { cache } = await import('../lib/cache');
const { RETIRED_OPERATION_ACTIONS } = await import('../lib/operations/phase');
const { guestKeyOf } = await import('../lib/db/opGuests');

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
    _resetPinGuesses();
});

describe('the map', () => {
    it('the retired actions are gone from the dispatcher and the handlers (400 Invalid action)', async () => {
        expect(RETIRED_OPERATION_ACTIONS).toHaveLength(8);
        for (const a of RETIRED_OPERATION_ACTIONS) {
            expect(fullPermissionMap[a], a).toBeUndefined();
            expect(Object.prototype.hasOwnProperty.call(operationActions, a), a).toBe(false);
        }
        const res = await as(1, 'operation:rsvp', { operationId: OP.sched, rsvpStatus: 'Accepted' });
        expect(res.statusCode).toBe(400);
    });
});

describe('a Client is refused every operation: action', () => {
    it('even holding operations:manage on a drifted Client role', async () => {
        const res = await as(5, 'operation:claim_seat', { operationId: OP.sched, slotId: 502 });
        expect(res.statusCode).toBe(403);
        expect(res.body?.message).toBe('This area is not available to clients.');
        expect(h.audits.some((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.fake.rpcs).toEqual([]);
    });
});

describe('the op-owner bypass needs operations:view', () => {
    it('an owner whose role lost operations is refused their own operation', async () => {
        const res = await as(3, 'operation:update', { operationId: OP.owned, updates: { name: 'Mine' } });
        expect(res.statusCode).toBe(403);
        expect(op(OP.owned).name).not.toBe('Mine');
    });
    it('an owner who can open operations edits their own (staff by ownership)', async () => {
        const res = await as(7, 'operation:update', { operationId: OP.owned2, updates: { name: 'Mine' } });
        expect(res.statusCode).toBe(200);
        expect(op(OP.owned2).name).toBe('Mine');
    });
});

// The owner's door is for the operation the payload names (OWNER_DOOR_ACTIONS). operation:create and
// operation:get_eligible_deputies ignore operationId, so naming an owned operation stood in for operations:create.
describe('the op-owner door reaches only actions scoped to the operation it names', () => {
    it('an owner without operations:create is refused operation:create, though the payload names their operation', async () => {
        const before = h.fake.tables.operations.length;
        const res = await as(7, 'operation:create', { operationId: OP.owned2, name: 'New op', type: 'PvE' });
        expect(res.statusCode).toBe(403);
        expect(h.fake.tables.operations.length).toBe(before);
        expect(h.fake.tables.operations.some((o) => o.name === 'New op')).toBe(false);
    });
    it('and operation:get_eligible_deputies', async () => {
        const res = await as(7, 'operation:get_eligible_deputies', { operationId: OP.owned2 });
        expect(res.statusCode).toBe(403);
    });
    it('the door is the op-scoped rules less the invite answers and the templates', async () => {
        const { OWNER_DOOR_ACTIONS, OPERATION_ACTION_RULES } = await import('../lib/operations/phase');
        for (const action of ['operation:create', 'operation:get_eligible_deputies', 'operation:accept_invite', 'operation:decline_invite', 'operation:template:from_operation']) {
            expect(OWNER_DOOR_ACTIONS.has(action), action).toBe(false);
        }
        for (const action of OWNER_DOOR_ACTIONS) expect(Object.prototype.hasOwnProperty.call(OPERATION_ACTION_RULES, action), action).toBe(true);
        expect(OWNER_DOOR_ACTIONS.has('operation:update')).toBe(true);
    });
});

describe('the RUN grant', () => {
    it('a live grant goes live (RUN_SCOPE)', async () => {
        const res = await as(6, 'operation:update_status', { operationId: OP.sched, status: 'Active' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(op(OP.sched).status).toBe('Active');
    });
    it('reaches nothing outside RUN_SCOPE', async () => {
        const res = await as(6, 'operation:update', { operationId: OP.sched, updates: { commanderNotes: 'x' } });
        expect(res.statusCode).toBe(403);
        const grant = await as(6, 'operation:grant_run', { operationId: OP.sched, targetUserId: 2 });
        expect(grant.statusCode).toBe(403);
    });
    it('counts only while the operation is Scheduled or Active', async () => {
        const draft = await as(6, 'operation:update_status', { operationId: OP.draft, status: 'Scheduled' });
        expect(draft.statusCode).toBe(403);
        const done = await as(6, 'operation:nudge', { operationId: OP.done, targetUserIds: [2] });
        expect(done.statusCode).toBe(403);
        expect(op(OP.draft).status).toBe('Planning');
    });
    it('a deputy goes live and closes, nothing else (a reopen or unpublish is refused)', async () => {
        const unpublish = await as(6, 'operation:update_status', { operationId: OP.sched, status: 'Planning' });
        expect(unpublish.statusCode).toBe(500);
        expect(unpublish.body?.message).toBe('A deputy can go live and close, nothing else.');
        expect(op(OP.sched).status).toBe('Scheduled');
        const close = await as(6, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(close.statusCode).toBe(200);
        expect(op(OP.active).status).toBe('Concluded');
    });
});

describe("an accepted ally's managers run nothing on the host's operation", () => {
    it.each([
        ['operation:add_uec', { amount: 100, reason: 'x' }],
        ['operation:update', { updates: { name: 'Taken' } }],
        ['operation:add_phase', { data: { name: 'P' } }],
        ['operation:invite_ally', { allyOrgId: ALLY }],
    ])('%s is refused: "Only the host org can change that."', async (action, extra) => {
        const res = await as(4, action, { operationId: OP.sched, ...extra });
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toBe('Only the host org can change that.');
        expect(h.audits.some((a) => a.event === 'authz.cross_org.denied' && a.action === action)).toBe(true);
        expect(op(OP.sched).name).toBe('Op 01');
        expect(op(OP.sched).total_uec).toBe(0);
    });
    it('their members still claim a seat (not host only)', async () => {
        const res = await as(4, 'operation:claim_seat', { operationId: OP.sched, slotId: 502 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.rpcs.at(-1)?.args).toMatchObject({ p_org: ORG, p_op: OP.sched, p_user: 4, p_actor: 4 });
    });
    it("A guest's seat tells the operation's owner in the HOST's tenant (alliance_guest_seat: fyi, generic, the op's link); a host member's tells nobody", async () => {
        const res = await as(4, 'operation:claim_seat', { operationId: OP.sched, slotId: 502 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const told = h.notifies.filter((n) => n.type === 'alliance_guest_seat');
        expect(told).toEqual([expect.objectContaining({
            organizationId: ORG, kind: 'fyi', category: 'ops_duty', push: false, sourceId: OP.sched,
            title: 'A guest took a seat', body: 'A guest from a partner org claimed a seat on your operation.',
            link: `?view=operation-detail&operation=${OP.sched}&tab=admin`,
        })]);
        expect((told[0].to as { users: number[] }).users).toContain(op(OP.sched).owner_id);
        h.notifies = [];
        expect((await as(2, 'operation:claim_seat', { operationId: OP.sched, slotId: 501 })).statusCode).toBe(200);
        expect(h.notifies.filter((n) => n.type === 'alliance_guest_seat')).toEqual([]);
    });
    it("The host's officer unseats a guest named by their guest key: the member it names on this operation", async () => {
        h.fake.tables.operation_participants.push(participant(OP.sched, 4));
        const res = await as(1, 'operation:remove_slot_assignment', { operationId: OP.sched, targetUserId: guestKeyOf(OP.sched, 4) });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.rpcs.at(-1)).toMatchObject({ fn: 'operation_leave_seat', args: { p_op: OP.sched, p_user: 4, p_actor: 1 } });
    });
});

describe('the phase gates per class', () => {
    it('plan: an order field after go-live is refused — the order froze', async () => {
        const res = await as(1, 'operation:update', { operationId: OP.active, updates: { situation: 'Changed' } });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_ORDER_FROZEN', message: 'The order froze at go-live. Issue an order instead.' });
        expect(op(OP.active).situation).toBeUndefined();
    });
    it('…while a settings-only edit still runs until the end', async () => {
        const res = await as(1, 'operation:update', { operationId: OP.active, updates: { commanderNotes: 'Hold the line.' } });
        expect(res.statusCode).toBe(200);
        expect(op(OP.active).commander_notes).toBe('Hold the line.');
    });
    it('live: a concluded operation takes no seat', async () => {
        const res = await as(2, 'operation:claim_seat', { operationId: OP.done, slotId: 521 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_CONCLUDED', message: 'That operation has concluded.' });
        expect(h.fake.rpcs).toEqual([]);
    });
    it('delete: an operation that ran stays on the record', async () => {
        const res = await as(1, 'operation:delete', { operationId: OP.active });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_RAN', message: 'An operation that ran stays on the record.' });
        expect(op(OP.active)).toBeTruthy();
    });
    it('money: stops at the debrief lock', async () => {
        const res = await as(1, 'operation:add_uec', { operationId: OP.locked, amount: 500, reason: 'late' });
        expect(res.statusCode).toBe(409);
        expect(res.body?.code).toBe('OP_DEBRIEF_LOCKED');
        expect(String(res.body?.message)).toMatch(/^The debrief locked on /);
    });
    it('debrief: opens at close and locks at the lock', async () => {
        const before = await as(1, 'operation:save_debrief', { operationId: OP.sched, text: 'Too early.' });
        expect(before.statusCode).toBe(409);
        expect(before.body?.code).toBe('OP_DEBRIEF_NOT_OPEN');
        const after = await as(1, 'operation:save_debrief', { operationId: OP.locked, text: 'Too late.' });
        expect(after.statusCode).toBe(409);
        expect(after.body?.code).toBe('OP_DEBRIEF_LOCKED');
        const ok = await as(1, 'operation:save_debrief', { operationId: OP.done, text: 'We held.' });
        expect(ok.statusCode).toBe(200);
        expect(op(OP.done).aar_summary).toBe('We held.');
    });
});

describe('status moves', () => {
    it('a move that does not exist is refused in words', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.draft, status: 'Concluded' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_NO_TRANSITION', message: "An operation can't move from Planning to Concluded." });
    });
    it('publish names the gaps (OP_NOT_RUNNABLE, `missing` beside the code) and writes nothing', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.bare, status: 'Scheduled' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_NOT_RUNNABLE', message: 'Not ready to publish: no mission line, no seat, no comms net.' });
        // A RenderableDenial's data rides at the top level of the body (api/services.ts respondDenial).
        expect(res.body?.missing).toEqual(['mission', 'seat', 'comms']);
        expect(op(OP.bare).status).toBe('Planning');
    });
    it('publish of a ready draft schedules it and makes its reminders', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.draft, status: 'Scheduled' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(op(OP.draft).status).toBe('Scheduled');
        expect(h.fake.tables.operation_reminders.filter((r) => r.operation_id === OP.draft).length).toBe(2);
    });
    it('close stamps the debrief lock (the default 14 days) and writes NO ledger row', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const row = op(OP.active);
        expect(row.status).toBe('Concluded');
        const days = (Date.parse(String(row.debrief_locks_at)) - Date.parse(String(row.active_end_time))) / (24 * HOUR);
        expect(days).toBeCloseTo(14, 5);
        expect(h.fake.calls.some((c) => c.table === 'treasury_ledger_entries')).toBe(false);
        expect(h.fake.rpcs.some((r) => r.fn.startsWith('finance_'))).toBe(false);
    });
    it('reopen clears the lock stamp (staff, unsettled, before the lock)', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.done, status: 'Active' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(op(OP.done).debrief_locks_at).toBeNull();
        const late = await as(1, 'operation:update_status', { operationId: OP.locked, status: 'Active' });
        expect(late.statusCode).toBe(409);
        expect(late.body?.code).toBe('OP_DEBRIEF_LOCKED');
    });
});

describe('the projection on the detail read', () => {
    const details = async (userId: number, id: string) => (await as(userId, 'operation:get_details', { operationId: id })).body?.data as Record<string, unknown> | null;
    it('the join code and the commander\'s notes go to staff only', async () => {
        const member = await details(2, OP.sched);
        expect(member).toBeTruthy();
        expect('joinCode' in (member as object)).toBe(false);
        expect('commanderNotes' in (member as object)).toBe(false);
        expect((member as { viewer?: unknown }).viewer).toEqual({ staff: false, deputy: false, onRoster: false, allyOfficer: false });
        const staff = await details(1, OP.sched);
        expect(staff?.joinCode).toBe('SECRET');
        expect(staff?.commanderNotes).toBe('Staff only.');
        const deputy = await details(6, OP.sched);
        expect(deputy?.commanderNotes).toBe('Staff only.');
    });
    // The people an operation embeds carry no tier (derived from permissions they never carry, so it read Client for
    // everyone, Admins included). Mutant: put the tier back on the mini projection and this goes red.
    it('the owner, the roster and the log authors carry no tier, their name and role id kept', async () => {
        const staff = await details(1, OP.sched) as { owner?: Record<string, unknown>; participants?: Array<{ user?: Record<string, unknown> }>; log?: Array<{ author?: Record<string, unknown> }> } | null;
        const people = [staff?.owner, ...(staff?.participants ?? []).map((p) => p.user), ...(staff?.log ?? []).map((l) => l.author)].filter(Boolean) as Array<Record<string, unknown>>;
        expect(people.length).toBeGreaterThan(0);
        for (const p of people) {
            expect(p).not.toHaveProperty('role');
            expect(typeof p.name).toBe('string');
        }
    });
    it('a PIN operation off the roster is its seven-key stub', async () => {
        const stub = await details(2, OP.pin);
        expect(Object.keys(stub as object).sort()).toEqual(['id', 'isSpecial', 'scheduledEnd', 'scheduledStart', 'status', 'type', 'withheld']);
        expect(stub).toMatchObject({ id: OP.pin, withheld: 'code', isSpecial: true });
    });
    it("no such operation, another org's and an invitation not accepted are the ONE 404 in its words with one audit record: never the 500 that tells the shell the server failed", async () => {
        const invited = '10000000-0000-4000-8000-0000000000f1';
        h.fake.tables.operations.push(opRow(invited, { is_joint: true }));
        h.fake.tables.operation_allied_orgs.push({ id: 9, operation_id: invited, organization_id: ALLY, accepted: false });
        for (const [who, id, event] of [
            [2, '10000000-0000-4000-8000-00000000dead', 'authz.not_found.denied'],
            [4, OP.done, 'authz.cross_org.denied'],
            [4, invited, 'authz.cross_org.denied'],
        ] as const) {
            h.audits = [];
            const res = await as(who, 'operation:get_details', { operationId: id });
            expect(res.statusCode, id).toBe(404);
            expect(res.body, id).toMatchObject({ success: false, code: 'OP_NOT_FOUND', message: 'Operation not found or access denied.' });
            expect(h.audits.map((a) => a.event), id).toEqual([event]);
        }
    });
    it('hidden is the same ONE 404 as no such operation, status and body alike, with the one record', async () => {
        const answerOf = async (who: number, id: string) => {
            h.audits = [];
            const res = await as(who, 'operation:get_details', { operationId: id });
            const { requestId: _requestId, ...body } = (res.body ?? {}) as Record<string, unknown>;
            return { status: res.statusCode, body, events: h.audits.map((a) => a.event) };
        };
        const missing = await answerOf(2, '10000000-0000-4000-8000-00000000dead');
        expect(missing).toEqual({ status: 404, body: expect.objectContaining({ code: 'OP_NOT_FOUND' }), events: ['authz.not_found.denied'] });
        // A draft off its roster, and the host's classified joint op to an ally manager (the clearance bypass closed).
        expect(await answerOf(2, OP.draft)).toEqual(missing);
        expect(await answerOf(4, OP.classified)).toEqual(missing);
    });
    it('a draft is hidden from a member off its roster', async () => {
        expect(await details(2, OP.draft)).toBeUndefined();
        expect((await details(1, OP.draft))?.id).toBe(OP.draft);
    });
    it("an ally manager's clearance bypass is closed (the host's classified joint op)", async () => {
        expect(await details(4, OP.classified)).toBeUndefined();
        expect((await details(1, OP.classified))?.id).toBe(OP.classified);
    });
});

describe('seats', () => {
    it('a claim calls 015 with the host org and the dispatcher\'s member, never the payload\'s', async () => {
        const res = await as(2, 'operation:claim_seat', { operationId: OP.sched, slotId: 502, userId: 99, organizationId: ALLY });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.rpcs).toEqual([{ fn: 'operation_take_seat', args: { p_org: ORG, p_op: OP.sched, p_slot: 502, p_user: 2, p_actor: 2 } }]);
    });
    it('a full seat answers in words (SEAT_FULL)', async () => {
        expect((await as(1, 'operation:claim_seat', { operationId: OP.sched, slotId: 501 })).statusCode).toBe(200);
        const res = await as(2, 'operation:claim_seat', { operationId: OP.sched, slotId: 501 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_FULL', message: 'That seat was just taken.' });
    });
    it('a PIN operation takes the code (and only the right one)', async () => {
        const none = await as(2, 'operation:claim_seat', { operationId: OP.pin, slotId: 511 });
        expect(none.statusCode).toBe(409);
        expect(none.body?.code).toBe('OP_JOIN_CODE');
        const wrong = await as(2, 'operation:claim_seat', { operationId: OP.pin, slotId: 511, joinCode: 'NOPE' });
        expect(wrong.statusCode).toBe(409);
        const right = await as(2, 'operation:claim_seat', { operationId: OP.pin, slotId: 511, joinCode: 'X1' });
        expect(right.statusCode, JSON.stringify(right.body)).toBe(200);
    });
    it('the code has an attempt bound per member per operation: the fifth miss locks that member, the right code too; the owner is told once; another member is untouched', async () => {
        for (let n = 1; n < PIN_MAX_MISSES; n++) {
            const miss = await as(2, 'operation:join', { operationId: OP.pin, joinCode: `WRONG${n}` });
            expect(miss.statusCode).toBe(409);
            expect(miss.body).toMatchObject({ code: 'OP_JOIN_CODE', message: 'That code is not right.' });
        }
        const fifth = await as(2, 'operation:join', { operationId: OP.pin, joinCode: 'WRONG5' });
        expect(fifth.body).toMatchObject({ code: 'OP_JOIN_CODE_LOCKED', message: 'Too many wrong codes. Try again in 15 minutes.' });
        expect(h.audits.some((a) => a.event === 'operations.join_code.lockout' && a.operationId === OP.pin && a.userId === 2)).toBe(true);
        const waiting = await as(2, 'operation:join', { operationId: OP.pin, joinCode: 'X1' });
        expect(waiting.body?.code).toBe('OP_JOIN_CODE_LOCKED');
        expect(h.audits.some((a) => a.event === 'operations.join_code.locked')).toBe(true);
        const told = h.notifies.filter((n) => n.type === 'operation_code_lockout');
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ to: { users: [1] }, kind: 'fyi', sourceId: OP.pin });
        expect(JSON.stringify(told[0])).not.toMatch(/X1|WRONG|"userId":2/);
        // Another member on the same operation: their own count, the right code joins.
        const other = await as(6, 'operation:join', { operationId: OP.pin, joinCode: 'X1' });
        expect(other.statusCode, JSON.stringify(other.body)).toBe(200);
    });
    it('a new or changed code needs at least six characters; an unchanged older code is not judged again', async () => {
        const weak = await as(1, 'operation:update', { operationId: OP.pin, updates: { joinCode: '1234' } });
        expect(weak.statusCode).toBe(400);
        expect(weak.body).toMatchObject({ code: 'OP_JOIN_CODE_WEAK', message: 'The code needs at least 6 characters.' });
        const same = await as(1, 'operation:update', { operationId: OP.pin, updates: { joinCode: 'X1', name: 'Renamed' } });
        expect(same.body?.code).not.toBe('OP_JOIN_CODE_WEAK');
    });
    it('a draft answers "not found" to a member off its roster', async () => {
        const res = await as(2, 'operation:claim_seat', { operationId: OP.draft, slotId: 531 });
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toBe('Operation not found or access denied.');
        expect(h.fake.rpcs).toEqual([]);
    });
    it("the commander's override records the officer as the actor and tells the member", async () => {
        const res = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: 502, targetUserId: 2 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.rpcs.at(-1)?.args).toMatchObject({ p_user: 2, p_actor: 1 });
    });
});

describe('the commander\'s seat override tells the member through the operation notice', () => {
    it('one fyi notice, ops_duty about the operation, linking to its phase — filed in the member\'s org', async () => {
        const res = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: 502, targetUserId: 2 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.notifies).toEqual([expect.objectContaining({
            organizationId: ORG, to: { users: [2] }, kind: 'fyi', category: 'ops_duty', source: 'operation', sourceId: OP.sched,
            type: 'operation_seat', link: `?view=operation-detail&operation=${OP.sched}&tab=admin`, push: false,
        })]);
    });
});

describe('hulls through fleet_bookings', () => {
    const slot = () => h.fake.tables.operation_ship_slots.find((r) => r.id === 501) as Row;
    const held = () => (h.fake.tables.fleet_bookings ?? []).filter((b) => b.state === 'held');

    it("another member's hull is refused, and nothing is booked", async () => {
        const res = await as(8, 'operation:bring_hull', { operationId: OP.sched, slotId: 501, userShipId: 901 });
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toBe("Only the hull's owner can book it.");
        expect(held()).toHaveLength(0);
        expect(slot().fleet_booking_id ?? null).toBeNull();
    });

    it('the owner brings their own: one held booking for the operation\'s window, and the element points at it', async () => {
        const res = await as(8, 'operation:bring_hull', { operationId: OP.sched, slotId: 501, userShipId: 900 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held()).toEqual([expect.objectContaining({
            organization_id: ORG, user_ship_id: 900, holder_kind: 'operation', holder_id: OP.sched, created_by: 8,
            starts_at: op(OP.sched).scheduled_start, ends_at: op(OP.sched).scheduled_end,
        })]);
        expect(slot()).toMatchObject({ fleet_booking_id: held()[0].id, ship_id: 77 });
    });

    it("an overlap is Postgres's (23P01), refused in words, and the element points at nothing", async () => {
        h.fake.faults['fleet_bookings:insert'] = { code: '23P01', message: 'conflicting key value violates exclusion constraint "fleet_bookings_no_overlap"' };
        const res = await as(8, 'operation:bring_hull', { operationId: OP.sched, slotId: 501, userShipId: 900 });
        expect(res.body?.message).toBe('That hull is already booked then.');
        expect(JSON.stringify(res.body)).not.toMatch(/exclusion|23P01|fleet_bookings_no_overlap/);
        expect(slot().fleet_booking_id ?? null).toBeNull();
    });

    it('a member without fleet:manage_own brings nothing; an ally\'s member cannot bring one to the host\'s operation', async () => {
        const plain = await as(2, 'operation:bring_hull', { operationId: OP.sched, slotId: 501, userShipId: 901 });
        expect(plain.body?.message).toBe("You can't bring a hull.");
        const ally = await as(4, 'operation:bring_hull', { operationId: OP.sched, slotId: 501, userShipId: 900 });
        expect(ally.body?.message).toBe('Only the host org can change that.');
        expect(held()).toHaveLength(0);
    });
});

describe('a debrief action is a notice WITH its resolve pair', () => {
    const entries = () => h.fake.tables.operation_aar_entries ?? [];
    async function addOne(assigneeId = 2): Promise<number> {
        const res = await as(1, 'operation:add_action', { operationId: OP.done, text: 'Fix the comms plan.', assigneeId });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        return Number((res.body?.data as { id: number }).id);
    }

    it('add_action writes the action on a named member and one ACTION notice about it, linking to the debrief', async () => {
        const id = await addOne();
        expect(entries()).toEqual([expect.objectContaining({ id, operation_id: OP.done, category: 'action_item', assignee_id: 2, author_id: 1, content: 'Fix the comms plan.' })]);
        expect(h.notifies).toEqual([expect.objectContaining({
            organizationId: ORG, to: { users: [2] }, kind: 'action', category: 'work', source: 'operation_action', sourceId: String(id),
            link: `?view=operation-detail&operation=${OP.done}&tab=debrief`,
        })]);
        // Generic: the action's text never rides the notice.
        expect(JSON.stringify(h.notifies)).not.toContain('Fix the comms plan.');
    });

    it('an action lands only on a member who can open operations (a Client or a stranger is refused, nothing written)', async () => {
        const res = await as(1, 'operation:add_action', { operationId: OP.done, text: 'x', assigneeId: 5 });
        expect(res.statusCode).toBe(409);
        expect(res.body?.code).toBe('ACTION_ASSIGNEE');
        expect(entries()).toHaveLength(0);
        expect(h.notifies).toHaveLength(0);
    });

    it('the assignee marks it done: the notice resolves (by them), and a second time changes nothing', async () => {
        const id = await addOne();
        const done = await as(2, 'operation:complete_action', { operationId: OP.done, entryId: id });
        expect(done.statusCode, JSON.stringify(done.body)).toBe(200);
        expect(entries()[0]).toMatchObject({ done_by: 2 });
        expect(h.resolves).toEqual([{ organizationId: ORG, source: 'operation_action', sourceId: String(id), resolvedBy: { by: 'user', userId: 2 }, scope: 'group' }]);
        const again = await as(2, 'operation:complete_action', { operationId: OP.done, entryId: id });
        expect((again.body?.data as { done: boolean }).done).toBe(false);
        expect(h.resolves).toHaveLength(1);
    });

    it('a member who is not its assignee (and not staff) cannot mark it done', async () => {
        const id = await addOne();
        const res = await as(7, 'operation:complete_action', { operationId: OP.done, entryId: id });
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toBe("You can't change that entry.");
        expect(entries()[0].done_at ?? null).toBeNull();
        expect(h.resolves).toHaveLength(0);
    });

    it('reassigning withdraws the old notice and tells the new assignee', async () => {
        const id = await addOne(2);
        h.notifies = [];
        const res = await as(1, 'operation:add_action', { operationId: OP.done, entryId: id, assigneeId: 7 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(entries()[0]).toMatchObject({ id, assignee_id: 7 });
        expect(h.resolves).toEqual([expect.objectContaining({ source: 'operation_action', sourceId: String(id), resolvedBy: { by: 'system', reason: 'withdrawn' } })]);
        expect(h.notifies).toEqual([expect.objectContaining({ to: { users: [7] }, kind: 'action', sourceId: String(id) })]);
    });

    it('deleting an open action withdraws its notice; an action on another operation is not reachable', async () => {
        const id = await addOne();
        const OTHER_DONE = '10000000-0000-4000-8000-00000000000b';
        h.fake.tables.operations.push(opRow(OTHER_DONE, { status: 'Concluded', active_start_time: iso(-30), active_end_time: iso(-26), debrief_locks_at: iso(24 * 10) }));
        const wrongOp = await as(1, 'operation:delete_aar_entry', { operationId: OTHER_DONE, entryId: id });
        expect(wrongOp.statusCode).toBe(500);
        expect(wrongOp.body?.message).toBe("That entry isn't on this operation.");
        expect(entries()).toHaveLength(1);
        expect(h.resolves).toHaveLength(0);
        const res = await as(1, 'operation:delete_aar_entry', { operationId: OP.done, entryId: id });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(entries()).toHaveLength(0);
        expect(h.resolves).toEqual([expect.objectContaining({ sourceId: String(id), resolvedBy: { by: 'system', reason: 'withdrawn' } })]);
    });
});

describe('the close marks only the unmarked, from the seat log', () => {
    it('Attended and Late from the seats; an officer\'s mark stays; the never-seated stay unmarked; the debrief is pre-written once', async () => {
        const live = op(OP.active);
        const goLive = Date.parse(String(live.active_start_time));
        const t = (min: number) => new Date(goLive + min * 60_000).toISOString();
        h.fake.tables.operation_participants.push(
            participant(OP.active, 2, { attendance_status: 'Registered' }),
            participant(OP.active, 6, { attendance_status: 'Pending' }),
            participant(OP.active, 7, { attendance_status: 'No Show' }),
            participant(OP.active, 8, { attendance_status: null }),
        );
        h.fake.tables.operation_seat_events.push(
            { id: 1, organization_id: ORG, operation_id: OP.active, slot_id: 541, user_id: 2, kind: 'claim', actor_id: 2, created_at: t(-30) },
            { id: 2, organization_id: ORG, operation_id: OP.active, slot_id: 541, user_id: 6, kind: 'claim', actor_id: 6, created_at: t(25) },
            { id: 3, organization_id: ORG, operation_id: OP.active, slot_id: 541, user_id: 7, kind: 'claim', actor_id: 7, created_at: t(1) },
        );
        const res = await as(1, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const mark = (u: number) => h.fake.tables.operation_participants.find((r) => r.operation_id === OP.active && r.user_id === u)?.attendance_status;
        expect([mark(2), mark(6), mark(7), mark(8)]).toEqual(['Attended', 'Late', 'No Show', null]);
        expect(String(op(OP.active).aar_summary)).toMatch(/^The operation ran for /);
        expect(String(op(OP.active).aar_summary)).toMatch(/1 of them more than ten minutes after it went live/);
    });

    it('staff words in the debrief are never overwritten by the pre-write', async () => {
        op(OP.active).aar_summary = 'Our own words.';
        const res = await as(1, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(res.statusCode).toBe(200);
        expect(op(OP.active).aar_summary).toBe('Our own words.');
    });
});

describe("rescheduling moves the operation's hulls with it, or refuses the whole edit", () => {
    const booking = (): Row => ({
        id: 'cccccccc-0000-4000-8000-000000000001', organization_id: ORG, user_ship_id: 900, holder_kind: 'operation', holder_id: OP.sched,
        starts_at: op(OP.sched).scheduled_start, ends_at: op(OP.sched).scheduled_end, state: 'held', created_by: 8,
    });

    it('a new window moves every held booking to it, and the operation takes it', async () => {
        h.fake.tables.fleet_bookings.push(booking());
        const starts = iso(48);
        const ends = iso(51);
        const res = await as(1, 'operation:update', { operationId: OP.sched, updates: { scheduledStart: starts, scheduledEnd: ends } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.tables.fleet_bookings[0]).toMatchObject({ starts_at: starts, ends_at: ends, state: 'held' });
        expect(op(OP.sched)).toMatchObject({ scheduled_start: starts, scheduled_end: ends });
    });

    it("an overlap elsewhere is Postgres's (23P01): refused in words, and neither the bookings nor the operation move", async () => {
        h.fake.tables.fleet_bookings.push(booking());
        const before = { start: op(OP.sched).scheduled_start, end: op(OP.sched).scheduled_end };
        h.fake.faults['fleet_bookings:update'] = { code: '23P01', message: 'conflicting key value violates exclusion constraint' };
        const res = await as(1, 'operation:update', { operationId: OP.sched, updates: { scheduledStart: iso(48), scheduledEnd: iso(51) } });
        expect(res.body?.message).toBe('A hull on this operation is booked elsewhere then. Withdraw it or pick another time.');
        expect(op(OP.sched)).toMatchObject({ scheduled_start: before.start, scheduled_end: before.end });
        expect(h.fake.tables.fleet_bookings[0]).toMatchObject({ starts_at: before.start, ends_at: before.end });
    });
});

// =============================================================================
// Slice 1 review
// =============================================================================

describe('review: a debrief action lands only on a member who can open THIS operation', () => {
    // An action is owed work its assignee completes (operation:complete_action, behind the write guard).
    // One who cannot open the operation — over their clearance, or a PIN operation they see only as its
    // stub — could never complete it, and an open action cannot be deleted: a badge for ever.
    const SECRET_DONE = '10000000-0000-4000-8000-00000000000c';
    const PIN_DONE = '10000000-0000-4000-8000-00000000000d';
    const concluded = { status: 'Concluded', active_start_time: iso(-30), active_end_time: iso(-26), debrief_locks_at: iso(24 * 10) };
    const entries = () => h.fake.tables.operation_aar_entries ?? [];
    const CANT_SEE = "They can't open this operation, so they wouldn't see it.";

    it('an assignee below the operation\'s clearance is refused in words: nothing written, nobody told', async () => {
        h.fake.tables.operations.push(opRow(SECRET_DONE, { ...concluded, clearance_level: 3 }));
        const res = await as(1, 'operation:add_action', { operationId: SECRET_DONE, text: 'Debrief the gunners.', assigneeId: 2 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'ACTION_ASSIGNEE', message: CANT_SEE });
        expect(entries()).toHaveLength(0);
        expect(h.notifies).toHaveLength(0);
        // Why: such an assignee could never complete it — the write guard hides the operation from them.
        h.fake.tables.operation_aar_entries.push({ id: 77, operation_id: SECRET_DONE, author_id: 1, category: 'action_item', content: 'x', assignee_id: 2, done_by: null, done_at: null });
        const stuck = await as(2, 'operation:complete_action', { operationId: SECRET_DONE, entryId: 77 });
        expect(stuck.body?.message).toBe('Operation not found or access denied.');
        h.fake.tables.operation_aar_entries = [];
        h.users[7] = { ...h.users[7], clearanceLevel: { level: 3 } };
        const ok = await as(1, 'operation:add_action', { operationId: SECRET_DONE, text: 'Debrief the gunners.', assigneeId: 7 });
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(entries()).toEqual([expect.objectContaining({ assignee_id: 7, category: 'action_item' })]);
    });

    it('a PIN operation: off its roster the assignee sees only the stub and is refused; on it, they take the action', async () => {
        h.fake.tables.operations.push(opRow(PIN_DONE, { ...concluded, is_special: true, join_code: 'P1' }));
        const off = await as(1, 'operation:add_action', { operationId: PIN_DONE, text: 'Fix the net.', assigneeId: 2 });
        expect(off.statusCode).toBe(409);
        expect(off.body).toMatchObject({ code: 'ACTION_ASSIGNEE', message: CANT_SEE });
        h.fake.tables.operation_participants.push(participant(PIN_DONE, 2));
        const on = await as(1, 'operation:add_action', { operationId: PIN_DONE, text: 'Fix the net.', assigneeId: 2 });
        expect(on.statusCode, JSON.stringify(on.body)).toBe(200);
        const id = Number((on.body?.data as { id: number }).id);
        // …and that assignee can complete it (the pair closes).
        const done = await as(2, 'operation:complete_action', { operationId: PIN_DONE, entryId: id });
        expect(done.statusCode, JSON.stringify(done.body)).toBe(200);
    });

    it('reassigning to a member who cannot see it is refused, and the old notice is not withdrawn', async () => {
        h.fake.tables.operations.push(opRow(SECRET_DONE, { ...concluded, clearance_level: 3 }));
        h.users[7] = { ...h.users[7], clearanceLevel: { level: 3 } };
        const first = await as(1, 'operation:add_action', { operationId: SECRET_DONE, text: 'Debrief the gunners.', assigneeId: 7 });
        const id = Number((first.body?.data as { id: number }).id);
        const res = await as(1, 'operation:add_action', { operationId: SECRET_DONE, entryId: id, assigneeId: 2 });
        expect(res.statusCode).toBe(409);
        expect(res.body?.code).toBe('ACTION_ASSIGNEE');
        expect(entries()[0]).toMatchObject({ id, assignee_id: 7 });
        expect(h.resolves).toHaveLength(0);
    });
});

describe('review: two hulls brought to one element at once', () => {
    // Both callers read the element empty, both book their own hull (no overlap: two airframes), and
    // the element can point at only one booking. The other must not stay HELD with nothing pointing at
    // it: that hull would be blocked for the window by a booking no operation shows.
    it('one hull is held for the element; the other caller is refused in words and their booking ends', async () => {
        h.fake.tables.users.push({ id: 9, organization_id: ORG, role_id: 3, deleted_at: null, name: 'Second pilot' });
        h.fake.tables.user_ships.push({ id: 902, organization_id: ORG, user_id: 9, status: 'Owned', ship_id: 79, custom_name: 'Raven' });
        const pilot = (id: number) => ({ id, name: `Pilot ${id}`, organizationId: ORG, roleId: 3, permissions: [...VIEW, 'fleet:manage_own'] });
        // The handler under its own caller each (the dispatcher's session global would be shared between
        // two in-flight requests in this harness); the write guard and the writers are the real ones.
        const bring = operationActions['operation:bring_hull'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
        const call = (id: number, hull: number) => bring({ operationId: OP.sched, slotId: 501, userShipId: hull, userId: id, organizationId: ORG, user: pilot(id) })
            .then(() => 'ok', (e: Error) => e.message);
        const results = await Promise.all([call(8, 900), call(9, 902)]);
        const held = h.fake.tables.fleet_bookings.filter((b) => b.state === 'held');
        const slot = h.fake.tables.operation_ship_slots.find((r) => r.id === 501) as Row;
        expect(held).toHaveLength(1);
        expect(slot.fleet_booking_id).toBe(held[0].id);
        expect([...results].sort()).toEqual(['This element already has a hull. Withdraw it first.', 'ok']);
    });
});

// A task or a command role named on a member who cannot see the operation is refused in words (operations:view, and the
// operation's own verdict on the member's flags as they stand), after the cross-org guard. A task or a command role seats
// nobody, so a draft and a PIN operation take only staff, deputies and their roster (review MEDIUM: judged "as on its roster",
// an off-roster member was given work on a draft silently, or on a PIN operation they open only as its stub). Nothing is
// written and nobody is told. Mutation-proved: the check skipped when the writer is handed a verdict (the member is assigned);
// the action passing no verdict (every assignment refused, the cleared included); the verdict judged as on the roster again
// (the PIN and draft cases land).
describe('An assignment the member cannot see is refused', () => {
    const WORDS = "That member can't see this operation.";
    beforeEach(() => {
        h.fake.tables.operation_tasks = [{ id: 1, operation_id: OP.classified, title: 'Escort', assigned_user_id: null }];
        h.fake.tables.operation_command_nodes = [{ id: 1, operation_id: OP.classified, label: 'Lead', node_type: 'position', assigned_user_id: null }];
    });
    const tasks = () => h.fake.tables.operation_tasks;
    const nodes = () => h.fake.tables.operation_command_nodes;

    it.each([
        ['operation:add_task', { data: { title: 'Scout', assignedUserId: 2 } }],
        ['operation:update_task', { taskId: 1, data: { assignedUserId: 2 } }],
        ['operation:add_command_node', { data: { label: 'Wing lead', nodeType: 'position', assignedUserId: 2 } }],
        ['operation:update_command_node', { nodeId: 1, data: { assignedUserId: 2 } }],
    ])('%s: a member under the operation\'s clearance is refused in words, nothing written, nobody told', async (action, payload) => {
        const res = await as(1, action, { operationId: OP.classified, ...payload });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(WORDS);
        expect(tasks()).toEqual([{ id: 1, operation_id: OP.classified, title: 'Escort', assigned_user_id: null }]);
        expect(nodes()).toEqual([{ id: 1, operation_id: OP.classified, label: 'Lead', node_type: 'position', assigned_user_id: null }]);
        expect(h.notifies).toEqual([]);
    });

    it.each([
        ['a PIN operation', OP.pin, 'operation:add_task', { data: { title: 'Scout', assignedUserId: 2 } }],
        ['a PIN operation', OP.pin, 'operation:add_command_node', { data: { label: 'Wing lead', nodeType: 'position', assignedUserId: 2 } }],
        ['a draft', OP.draft, 'operation:add_task', { data: { title: 'Scout', assignedUserId: 2 } }],
        ['a draft', OP.draft, 'operation:add_command_node', { data: { label: 'Wing lead', nodeType: 'position', assignedUserId: 2 } }],
    ])('%s: %s naming a member off its roster is refused in words, nothing written, nobody told', async (_kind, opId, action, payload) => {
        const res = await as(1, action, { operationId: opId, ...payload });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(WORDS);
        expect(tasks().filter((t) => t.operation_id === opId)).toEqual([]);
        expect(nodes().filter((n) => n.operation_id === opId)).toEqual([]);
        expect(h.notifies).toEqual([]);
    });

    it('a PIN operation and a draft take the same member once they are on its roster, and each tells them', async () => {
        h.fake.tables.operation_participants.push(participant(OP.pin, 2), participant(OP.draft, 2));
        for (const opId of [OP.pin, OP.draft]) {
            const res = await as(1, 'operation:add_task', { operationId: opId, data: { title: 'Scout', assignedUserId: 2 } });
            expect(res.statusCode, `${opId}: ${JSON.stringify(res.body)}`).toBe(200);
            expect(tasks().at(-1)).toMatchObject({ operation_id: opId, assigned_user_id: 2 });
        }
        const told = h.notifies.filter((n) => n.type === 'operation_assigned');
        expect(told.map((n) => n.to)).toEqual([{ users: [2] }, { users: [2] }]);
        expect(told.map((n) => String(n.link))).toEqual([expect.stringContaining(OP.pin), expect.stringContaining(OP.draft)]);
    });

    it('a member who cannot open operations at all is refused the same way on an open operation', async () => {
        const res = await as(1, 'operation:add_task', { operationId: OP.sched, data: { title: 'Scout', assignedUserId: 3 } });
        expect(res.statusCode).toBe(409);
        expect(res.body?.message).toBe(WORDS);
        expect(tasks().filter((t) => t.operation_id === OP.sched)).toEqual([]);
    });

    it('a member who can see it is assigned as before on all four: the manager on the classified one, a member on an open one', async () => {
        const ok = async (action: string, payload: Record<string, unknown>) => {
            const res = await as(1, action, payload);
            expect(res.statusCode, `${action}: ${JSON.stringify(res.body)}`).toBe(200);
        };
        await ok('operation:update_task', { operationId: OP.classified, taskId: 1, data: { assignedUserId: 1 } });
        await ok('operation:update_command_node', { operationId: OP.classified, nodeId: 1, data: { assignedUserId: 1 } });
        expect(tasks()[0].assigned_user_id).toBe(1);
        expect(nodes()[0].assigned_user_id).toBe(1);
        await ok('operation:add_task', { operationId: OP.sched, data: { title: 'Scout', assignedUserId: 2 } });
        await ok('operation:add_command_node', { operationId: OP.sched, data: { label: 'Wing lead', nodeType: 'position', assignedUserId: 2 } });
        expect(tasks().at(-1)).toMatchObject({ operation_id: OP.sched, assigned_user_id: 2 });
        expect(nodes().at(-1)).toMatchObject({ operation_id: OP.sched, assigned_user_id: 2 });
    });
});

// A deputy named on a draft heard nothing (the draft was not theirs to see); publishing it tells each named deputy once, through
// the operation's notice audience (only a deputy who can see it now), never the publisher. Mutation-proved: the publish call
// removed (nobody told); the audience bypassed with a direct notify (the hidden deputy told).
describe('Publishing a draft tells its named deputies', () => {
    const deputyNotices = () => h.notifies.filter((n) => n.type === 'operation_deputy');

    it('the deputy named on the draft is told once, with the operation\'s link', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.draft, status: 'Scheduled' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(deputyNotices()).toHaveLength(1);
        expect(deputyNotices()[0]).toMatchObject({
            organizationId: ORG, to: { users: [6] }, title: 'You can run a live operation', body: 'Open it to see which.',
            link: expect.stringContaining(OP.draft),
        });
    });

    it('a deputy the published operation stays hidden from is not told', async () => {
        op(OP.draft).clearance_level = 3;
        const res = await as(1, 'operation:update_status', { operationId: OP.draft, status: 'Scheduled' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(deputyNotices()).toEqual([]);
    });

    it('a move that publishes nothing tells no deputy', async () => {
        const res = await as(1, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(deputyNotices()).toEqual([]);
    });

    // Back to draft keeps the grants, so each Publish or Go live after it told every deputy again. Now a deputy who already
    // holds this operation's deputy notice in the host org is left out: each is told once. Mutation-proved: the holders' read
    // dropped (told again on every republish).
    describe('once each, however often it goes back to draft', () => {
        const FRESH = '10000000-0000-4000-8000-0000000000f1';
        const toMember = (uid: number) => deputyNotices().filter((n) => ((n.to as { users?: number[] }).users ?? []).includes(uid));
        const move = async (operationId: string, status: string) => {
            const res = await as(1, 'operation:update_status', { operationId, status });
            expect(res.statusCode, `${status}: ${JSON.stringify(res.body)}`).toBe(200);
            expect(op(operationId).status).toBe(status);
        };
        beforeEach(() => {
            // A published operation with no deputies yet, ready to publish again (a claimable seat).
            h.fake.tables.operations.push(opRow(FRESH));
            h.fake.tables.operation_ship_slots.push({ id: 591, operation_id: FRESH, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Fresh seat', capacity: 2 });
        });

        it('named on the published operation: told at grant_run, and not again by Back to draft and Publish', async () => {
            const g = await as(1, 'operation:grant_run', { operationId: FRESH, targetUserId: 2 });
            expect(g.statusCode, JSON.stringify(g.body)).toBe(200);
            expect(toMember(2)).toHaveLength(1);
            await move(FRESH, 'Planning');
            // The grant survives Back to draft (nothing revokes it), so the publish reads them as named.
            expect(h.fake.tables.operation_grants.some((r) => r.operation_id === FRESH && r.user_id === 2)).toBe(true);
            await move(FRESH, 'Scheduled');
            expect(toMember(2)).toHaveLength(1);
        });

        it('three cycles of Back to draft and Publish, then Back to draft and Go live: still one notice', async () => {
            await as(1, 'operation:grant_run', { operationId: FRESH, targetUserId: 2 });
            for (let i = 0; i < 3; i++) {
                await move(FRESH, 'Planning');
                await move(FRESH, 'Scheduled');
            }
            await move(FRESH, 'Planning');
            await move(FRESH, 'Active');
            expect(toMember(2)).toHaveLength(1);
        });

        it('named on the draft: told once at the publish, and not again after Back to draft and Publish', async () => {
            await move(OP.draft, 'Scheduled');
            expect(toMember(6)).toHaveLength(1);
            await move(OP.draft, 'Planning');
            await move(OP.draft, 'Scheduled');
            expect(toMember(6)).toHaveLength(1);
        });

        it('a deputy who holds the notice is left out, one who does not is still told', async () => {
            await as(1, 'operation:grant_run', { operationId: FRESH, targetUserId: 2 });
            await move(FRESH, 'Planning');
            // Named while it is a draft: hidden then, so not told at the grant.
            const g = await as(1, 'operation:grant_run', { operationId: FRESH, targetUserId: 7 });
            expect(g.statusCode, JSON.stringify(g.body)).toBe(200);
            expect(toMember(7)).toEqual([]);
            await move(FRESH, 'Scheduled');
            expect(toMember(2)).toHaveLength(1);
            expect(toMember(7)).toHaveLength(1);
            expect(deputyNotices().at(-1)).toMatchObject({ organizationId: ORG, to: { users: [7] } });
        });

        it('the read of who holds the notice is scoped to the host org, this operation and the deputy notice', async () => {
            await move(OP.draft, 'Scheduled');
            const read = h.fake.calls.find((c) => c.table === 'notifications' && c.verb === 'select');
            expect(read?.filters).toEqual(expect.arrayContaining([
                { op: 'eq', col: 'organization_id', val: ORG },
                { op: 'eq', col: 'source', val: 'operation' },
                { op: 'eq', col: 'source_id', val: OP.draft },
                { op: 'eq', col: 'type', val: 'operation_deputy' },
                { op: 'in', col: 'user_id', val: [6] },
            ]));
        });

        it('a read of who was told that fails tells nobody new, and the publish stands', async () => {
            h.fake.faults['notifications:select'] = { code: 'XX000', message: 'boom' };
            await move(OP.draft, 'Scheduled');
            expect(deputyNotices()).toEqual([]);
        });
    });
});
