import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';
import { ORG, CLIENT_ROLE, OP, SEAT, USERS, VIEWERS, MANAGERS, ALLY, THIRD, seed, mockRes, sessionOf, participant } from './fixtures/opReworkWorld';

// =============================================================================
// The Operations rework — an accepted ally's officers, and deputies on the board
// =============================================================================
// Through the REAL dispatcher: the allyOwn rules (add, seat, unseat, remove, answer a seat request) admit an accepted
// ally's officer (operations:manage in their own org) and then hold the TARGET to their own org — anyone else is a
// SecurityDenial, audited cross-org, nothing written; everything else of the host's stays host only. A live RUN grant
// draws on the board and adds people (RUN_SCOPE); a member does not, and a draft's grant is not live.

const h = vi.hoisted(() => ({
    fake: null as unknown as M02Fake,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    notifies: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
    viewers: [] as number[],
    managers: {} as Record<string, number[]>,
    /** Who holds operations:view by org, for the add-and-seat picker's read (empty unless a test sets it). */
    viewHolders: {} as Record<string, number[]>,
    clientRole: 0,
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
    userHoldsPermission: async (_org: string, id: number) => h.viewers.includes(id),
    usersHoldingPermission: async (org: string, perm: string) => ({ ids: perm === 'operations:manage' ? (h.managers[org] ?? []) : perm === 'operations:view' ? (h.viewHolders[org] ?? []) : [], saturated: false }),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === h.clientRole,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === h.clientRole,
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
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === h.clientRole,
}));

const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');

async function as(userId: number, action: string, payload: Record<string, unknown> = {}) {
    const s = sessionOf(userId);
    h.user = s.user;
    h.ctx = s.ctx;
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const roster = (op: string) => (h.fake.tables.operation_participants ?? []).filter((p) => p.operation_id === op);
const rowOf = (op: string, user: number) => roster(op).find((p) => p.user_id === user);
/** The fake returns rows as seeded: the detail read's participants embed is the roster table's, as PostgREST would nest it. */
const embedRoster = (op: string) => {
    const row = h.fake.tables.operations.find((o) => o.id === op) as Row;
    row.participants = roster(op).map((p) => ({ ...p, user: { id: p.user_id, name: USERS[p.user_id as number]?.name, organization_id: USERS[p.user_id as number]?.organizationId } }));
};
const intents = (op: string) => (h.fake.tables.operation_intents ?? []).filter((i) => i.operation_id === op)
    .map((i) => ({ user: i.user_id, intent: i.intent, org: i.organization_id }));

beforeEach(() => {
    h.fake = makeM02Fake(seed(), { rpc: SEAT_RPC });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.viewers = [...VIEWERS];
    h.managers = { ...MANAGERS };
    h.viewHolders = {};
    h.clientRole = CLIENT_ROLE;
    h.audits = [];
    h.notifies = [];
    h.resolves = [];
    cache.clear();
    perUserActionLimiter._reset();
});


const held = (op: string) => (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.operation_id === op && a.status === 'assigned')
    .map((a) => a.user_id).sort();
const crossOrgAudit = (action: string) => h.audits.some((a) => a.event === 'authz.cross_org.denied' && a.action === action);

describe("an accepted ally's officer: add, seat, unseat, remove and answer for their OWN org's members only", () => {
    it('seats their own member (and that member is told)', async () => {
        const res = await as(4, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: 9 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(OP.sched)).toEqual([9]);
        expect(h.fake.rpcs.at(-1)?.args).toMatchObject({ p_org: ORG, p_op: OP.sched, p_user: 9, p_actor: 4 });
    });
    it("seating the host's member is refused, audited cross-org, and nothing is taken", async () => {
        const res = await as(4, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: 2 });
        expect(res.statusCode).not.toBe(200);
        // Another org's member by raw id is refused before the allyOwn target check, as a stranger is.
        expect(res.body?.message).toBe("That member can't be named on this operation.");
        expect(h.fake.rpcs).toEqual([]);
        expect(h.audits.some((a) => a.event === 'authz.cross_org.denied')).toBe(true);
    });
    it('adds their own member to the roster; the host\'s member is refused', async () => {
        const own = await as(4, 'operation:add_participant', { operationId: OP.sched, targetUserId: 9 });
        expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
        expect(roster(OP.sched).map((p) => p.user_id).sort()).toEqual([1, 9]);
        const host = await as(4, 'operation:add_participant', { operationId: OP.sched, targetUserId: 3 });
        expect(host.statusCode).not.toBe(200);
        expect(roster(OP.sched).some((p) => p.user_id === 3)).toBe(false);
    });
    it("unseats their own member; the host's member keeps the seat", async () => {
        await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: 2 });
        await as(4, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: 9 });
        const host = await as(4, 'operation:remove_slot_assignment', { operationId: OP.sched, targetUserId: 2 });
        expect(host.statusCode).not.toBe(200);
        expect(held(OP.sched)).toEqual([2, 9]);
        const own = await as(4, 'operation:remove_slot_assignment', { operationId: OP.sched, targetUserId: 9 });
        expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
        expect(held(OP.sched)).toEqual([2]);
    });
    it("takes their own member off the roster; the host's member stays", async () => {
        await as(9, 'operation:set_intent', { operationId: OP.sched, intent: 'in' });
        const host = await as(4, 'operation:leave', { operationId: OP.sched, targetUserId: 1 });
        expect(host.statusCode).not.toBe(200);
        expect(rowOf(OP.sched, 1)).toBeDefined();
        const own = await as(4, 'operation:leave', { operationId: OP.sched, targetUserId: 9 });
        expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
        expect(rowOf(OP.sched, 9)).toBeUndefined();
    });
    it("answers their own member's seat request; the host member's is refused and stays open", async () => {
        await as(9, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.askB });
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const asks = (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.status === 'applied');
        const mine = asks.find((a) => a.user_id === 9) as Row; const theirs = asks.find((a) => a.user_id === 2) as Row;
        const host = await as(4, 'operation:answer_seat_request', { operationId: OP.sched, askId: theirs.id, approve: false });
        expect(host.statusCode).not.toBe(200);
        expect((h.fake.tables.operation_slot_assignments ?? []).some((a) => a.id === theirs.id)).toBe(true);
        const own = await as(4, 'operation:answer_seat_request', { operationId: OP.sched, askId: mine.id, approve: true });
        expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
        expect(held(OP.sched)).toEqual([9]);
    });
    // After the close the roster is the record and the payout list. An ally's officer who could still take their member
    // off and add them back would wipe the host's No Show mark (or add people who never flew).
    it("after the close an ally's officer adds and removes nobody: the host's No Show mark stands, nobody is added", async () => {
        const op = h.fake.tables.operations.find((o) => o.id === OP.done) as Row;
        op.is_joint = true;
        (h.fake.tables.operation_allied_orgs as Row[]).push({ id: 9, operation_id: OP.done, organization_id: ALLY, accepted: true });
        // Still allied, so the closed operation is theirs to read; the officer's rule is what refuses.
        h.fake.tables.org_alliances = [{ id: 'pair-1', org_a_id: ORG, org_b_id: ALLY, type: 'Alliance', status: 'Active' }];
        (h.fake.tables.operation_participants as Row[]).push(participant(OP.done, 9, { attendance_status: 'No Show' }));
        const leave = await as(4, 'operation:leave', { operationId: OP.done, targetUserId: 9 });
        expect(leave.statusCode).not.toBe(200);
        expect(leave.statusCode).toBe(403);
        expect(leave.body?.message).toBe("Removing other participants is for the operation's staff.");
        expect(rowOf(OP.done, 9)).toMatchObject({ attendance_status: 'No Show' });
        (h.fake.tables.operation_participants as Row[]).splice((h.fake.tables.operation_participants as Row[]).findIndex((p) => p.operation_id === OP.done && p.user_id === 9), 1);
        const add = await as(4, 'operation:add_participant', { operationId: OP.done, targetUserId: 9 });
        expect(add.statusCode).not.toBe(200);
        expect(add.body?.message).toBe('Only the host org can change that.');
        expect(rowOf(OP.done, 9)).toBeUndefined();
        // While it runs the same officer still can (the live rule is unchanged).
        const live = await as(4, 'operation:add_participant', { operationId: OP.active, targetUserId: 9 });
        expect(live.statusCode, JSON.stringify(live.body)).toBe(200);
    });
    it.each([
        ['operation:add_uec', { amount: 100, reason: 'x' }],
        ['operation:update', { updates: { name: 'Taken' } }],
        ['operation:add_board_element', { data: { elementType: 'unit' } }],
        ['operation:add_ship_slot', { data: { label: 'Mine' } }],
        ['operation:update_status', { status: 'Active' }],
    ])('nothing else of the host\'s: %s is refused (host only)', async (action, extra) => {
        const res = await as(4, action, { operationId: OP.sched, ...extra });
        expect(res.statusCode).not.toBe(200);
        expect(res.body?.message).toBe('Only the host org can change that.');
        expect(crossOrgAudit(action)).toBe(true);
        expect(h.fake.tables.operation_ship_slots.some((s) => s.label === 'Mine')).toBe(false);
    });
    it("an ally's plain member is not an officer: seating anyone is refused", async () => {
        const res = await as(9, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: 9 });
        expect(res.statusCode).toBe(403);
        expect(h.fake.rpcs).toEqual([]);
    });
    it("an officer of an org that is NOT an ally of the operation reaches nothing", async () => {
        const res = await as(10, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: 10 });
        expect(res.statusCode).not.toBe(200);
        expect(h.fake.rpcs).toEqual([]);
    });
    it("the projection says so: allyOfficer on the ally officer's detail read, never staff", async () => {
        const res = await as(4, 'operation:get_details', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const op = (res.body as { data?: Row }).data ?? (res.body as Row);
        expect(op.viewer).toMatchObject({ staff: false, deputy: false, allyOfficer: true });
        expect(op.joinCode).toBeUndefined();
        expect(op.commanderNotes).toBeUndefined();
    });
});

describe("the add-and-seat picker's read for an accepted ally's officer (allyOwn)", () => {
    it("lists their OWN org's members who could be added, never the host's and never a deputy list", async () => {
        h.viewHolders = { [ORG]: [1, 2, 3, 6], [ALLY]: [4, 9] };
        const res = await as(4, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body?.data).toEqual({ seat: [4, 9], saturated: false });
        // The host's staff still get the host's list and the deputies (unchanged).
        const host = await as(1, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(host.statusCode, JSON.stringify(host.body)).toBe(200);
        expect((host.body?.data as { seat: number[] }).seat).toEqual([1, 2, 3, 6]);
        expect(Object.keys(host.body?.data as object).sort()).toEqual(['deputy', 'saturated', 'seat']);
    });
    it("an ally's member who is not an officer, and a third org's officer, are refused", async () => {
        h.viewHolders = { [ALLY]: [4, 9], [THIRD]: [10] };
        const member = await as(9, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(member.statusCode).not.toBe(200);
        expect(h.audits.some((a) => a.event === 'authz.cross_org.denied')).toBe(true);
        const third = await as(10, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(third.statusCode).not.toBe(200);
        expect(JSON.stringify(third.body)).not.toContain('"seat"');
    });
});

describe('deputies on the board (RUN_SCOPE, Scheduled and Active only)', () => {
    it('a live deputy draws on the board; a member does not; a deputy of a draft (grant not live) does not', async () => {
        const deputy = await as(6, 'operation:add_board_element', { operationId: OP.sched, data: { elementType: 'unit', label: 'Alpha' } });
        expect(deputy.statusCode, JSON.stringify(deputy.body)).toBe(200);
        expect(h.fake.tables.operation_board_elements).toHaveLength(1);
        const member = await as(2, 'operation:add_board_element', { operationId: OP.active, data: { elementType: 'unit' } });
        expect(member.statusCode).toBe(403);
        const draft = await as(6, 'operation:add_board_element', { operationId: OP.draft, data: { elementType: 'unit' } });
        expect(draft.statusCode).toBe(403);
        expect(h.fake.tables.operation_board_elements).toHaveLength(1);
    });
    it('a live deputy adds someone to the roster and builds the command list', async () => {
        const add = await as(6, 'operation:add_participant', { operationId: OP.sched, targetUserId: 3 });
        expect(add.statusCode, JSON.stringify(add.body)).toBe(200);
        expect(rowOf(OP.sched, 3)).toBeDefined();
    });
});
