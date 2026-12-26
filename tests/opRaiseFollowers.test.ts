import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';
import { ALLY, CLIENT_ROLE, ORG, OP, SEAT, USERS, VIEWERS, MANAGERS, seed, mockRes, sessionOf } from './fixtures/opReworkWorld';

// =============================================================================
// A Maybe and a live deputy follow an operation off its roster (go-live's fyi to the Maybes, a seat request's owed work to the
// live deputies). A clearance raise that keeps them out clears the Maybe and takes back the run grant (lib/db/opRosterDrop.ts),
// says so to whoever raised it, and neither is told anything about the operation afterwards; the cleared keep theirs.
// =============================================================================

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
    usersHoldingPermission: async (org: string, perm: string) => ({ ids: perm === 'operations:manage' ? (h.managers[org] ?? []) : [], saturated: false }),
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
const { getOperationById } = await import('../lib/db/ops');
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

// Each org's seeded system roles, the Client placed. The host's Client is CLIENT_ROLE (h.clientRole, the Client member 5's
// role); the ally's sits on an id no member holds; every other member (host roles 2 and 3, ally roles 12 and 13) is off the
// Client role.
const SYSTEM_ROLES: Row[] = [
    { id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true },
    { id: 3, organization_id: ORG, name: 'Member', is_system: true },
    { id: 98, organization_id: ALLY, name: 'Client', is_system: true },
    { id: 13, organization_id: ALLY, name: 'Member', is_system: true },
];

beforeEach(() => {
    h.fake = makeM02Fake({ ...seed(), roles: SYSTEM_ROLES }, { rpc: SEAT_RPC });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.viewers = [...VIEWERS];
    h.managers = { ...MANAGERS };
    h.clientRole = CLIENT_ROLE;
    h.audits = [];
    h.notifies = [];
    h.resolves = [];
    cache.clear();
    perUserActionLimiter._reset();
});

/** A member cleared at `level`: their session (getUserById here) and their row (the drop's own strict read). */
const clearAt = (userId: number, level: number) => {
    (h.users[userId] as Record<string, unknown>).clearanceLevel = { id: level, level };
    const row = (h.fake.tables.users ?? []).find((u) => u.id === userId) as Row;
    row.clearance_level = { id: level, level, name: `L${level}`, description: null };
};

describe('a raise clears the Maybe of a member it keeps out, so go-live tells them nothing', () => {
    it('raise to 3 (Member Two holds no clearance): the answer is cleared and said; go live sends no Maybe fyi', async () => {
        expect(intents(OP.sched).map((i) => i.user)).toContain(3);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        expect((raise.body as { data?: { rosterAnswersCleared?: number; rosterDropWords?: string } }).data?.rosterAnswersCleared).toBe(1);
        expect((raise.body as { data?: { rosterDropWords?: string } }).data?.rosterDropWords).toContain("1 Maybe or Can't answer from a member no longer cleared was cleared.");
        expect(intents(OP.sched).map((i) => i.user)).not.toContain(3);
        expect(await getOperationById(OP.sched, h.users[3] as never)).toBeNull();
        h.notifies = [];
        const live = await as(1, 'operation:update_status', { operationId: OP.sched, status: 'Active' });
        expect(live.statusCode, JSON.stringify(live.body)).toBe(200);
        expect(h.notifies.filter((n) => n.type === 'operation_live_maybe').flatMap((n) => (n.to as { users: number[] }).users)).toEqual([]);
    });

    it('the positive twin: a Maybe cleared for it keeps the answer and is told it went live', async () => {
        clearAt(3, 5);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        expect(intents(OP.sched).map((i) => i.user)).toContain(3);
        h.notifies = [];
        await as(1, 'operation:update_status', { operationId: OP.sched, status: 'Active' });
        expect(h.notifies.filter((n) => n.type === 'operation_live_maybe').flatMap((n) => (n.to as { users: number[] }).users)).toEqual([3]);
    });
});

describe('a raise takes back the run grant of a deputy it keeps out, so no seat request is owed to them', () => {
    it('raise to 3; the deputy (6, no clearance) loses the grant, said; a cleared member asks; the owed work goes to the staff only', async () => {
        clearAt(2, 5);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        expect((raise.body as { data?: { rosterDeputiesRevoked?: number } }).data?.rosterDeputiesRevoked).toBe(1);
        expect((raise.body as { data?: { rosterDropWords?: string } }).data?.rosterDropWords).toContain('1 deputy no longer cleared was taken off the deputies.');
        const grants = (h.fake.tables.operation_grants ?? []).map((g) => `${g.operation_id}:${g.user_id}`);
        expect(grants).not.toContain(`${OP.sched}:6`);
        expect(grants).toContain(`${OP.active}:6`);
        h.notifies = [];
        const res = await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const action = h.notifies.filter((n) => n.kind === 'action');
        expect(action).toHaveLength(1);
        expect(((action[0].to as { users: number[] }).users)).toEqual([1]);
    });

    it('the positive twin: a deputy cleared for it keeps the grant', async () => {
        clearAt(6, 5);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        expect((h.fake.tables.operation_grants ?? []).map((g) => `${g.operation_id}:${g.user_id}`)).toContain(`${OP.sched}:6`);
    });
});

// Verify (withheld, MEDIUM 1): a seat request needs no place on the roster, and its outcome (declined, or the seat filled) is told to
// the asker. A raise that keeps the asker out withdraws it by the system, so the staff's owed work resolves, the asker is told nothing
// about the operation afterwards, and whoever raised it is told. The cleared keep theirs.
const asksOf = (op: string, user: number) => (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.operation_id === op && a.user_id === user && a.status === 'applied');
const toldTo = (user: number) => h.notifies.filter((n) => ((n.to as { users?: number[] }).users ?? []).includes(user));

describe('a raise withdraws the open seat request of an asker it keeps out, so its outcome tells them nothing', () => {
    it('Member Two (no clearance, off the roster) asks; raise to 3: the request is withdrawn, said, resolved; a fill tells them nothing', async () => {
        clearAt(2, 5);
        const ask = await as(3, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(ask.statusCode, JSON.stringify(ask.body)).toBe(200);
        const askId = (ask.body as { data?: { askId?: number } }).data?.askId;
        expect(rowOf(OP.sched, 3)).toBeUndefined();
        h.notifies = [];
        h.resolves = [];
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        const data = (raise.body as { data?: { rosterAsksWithdrawn?: number; rosterDropWords?: string } }).data;
        expect(data?.rosterAsksWithdrawn).toBe(1);
        expect(data?.rosterDropWords).toContain('1 seat request from a member no longer cleared was withdrawn.');
        expect(asksOf(OP.sched, 3)).toEqual([]);
        expect(h.resolves.filter((r) => r.source === 'operation_seat_request' && r.sourceId === String(askId))
            .map((r) => r.resolvedBy)).toContainEqual({ by: 'system', reason: 'withdrawn' });
        expect(await getOperationById(OP.sched, h.users[3] as never)).toBeNull();
        expect(toldTo(3)).toEqual([]);
        // The request cannot be answered any more, and the seat filled by a cleared member tells Member Two nothing.
        const decline = await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId, approve: false });
        expect(decline.statusCode).not.toBe(200);
        const fill = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.ask, targetUserId: 2 });
        expect(fill.statusCode, JSON.stringify(fill.body)).toBe(200);
        expect(toldTo(3)).toEqual([]);
    });

    it('the positive twin: an asker cleared for it keeps the request, and a decline still tells them', async () => {
        clearAt(3, 5);
        const ask = await as(3, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(ask.statusCode, JSON.stringify(ask.body)).toBe(200);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        expect((raise.body as { data?: { rosterAsksWithdrawn?: number } }).data?.rosterAsksWithdrawn).toBe(0);
        const open = asksOf(OP.sched, 3);
        expect(open).toHaveLength(1);
        h.notifies = [];
        const decline = await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId: open[0].id, approve: false });
        expect(decline.statusCode, JSON.stringify(decline.body)).toBe(200);
        expect(h.notifies.filter((n) => n.type === 'operation_seat_request_declined').flatMap((n) => (n.to as { users: number[] }).users)).toEqual([3]);
    });
});

// Verify (withheld, MEDIUM 2): an ally's officer is held to the host operation's clearance and markers (no bypass). A seat request
// by an ally's member is owed to that org's officers only when the operation opens to them in full (the write guard's verdict), so an
// uncleared officer is never owed work on an operation hidden from them.
describe("an ally's seat request is owed only to the ally officers who can open the operation", () => {
    const allyAction = () => h.notifies.filter((n) => n.kind === 'action' && n.organizationId === ALLY).flatMap((n) => (n.to as { users: number[] }).users);

    it('raise to 3; the ally member (cleared) asks: the host staff are owed it, the uncleared ally officer is not', async () => {
        clearAt(9, 5);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        expect(await getOperationById(OP.sched, h.users[4] as never)).toBeNull();
        h.notifies = [];
        const ask = await as(9, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(ask.statusCode, JSON.stringify(ask.body)).toBe(200);
        expect(h.notifies.filter((n) => n.kind === 'action' && n.organizationId !== ALLY).flatMap((n) => (n.to as { users: number[] }).users)).toEqual([1]);
        expect(allyAction()).toEqual([]);
        expect(toldTo(4)).toEqual([]);
    });

    it('the positive twin: an ally officer cleared for it is owed the request', async () => {
        clearAt(9, 5);
        clearAt(4, 5);
        const raise = await as(1, 'operation:update', { operationId: OP.sched, updates: { clearanceLevel: 3 } });
        expect(raise.statusCode, JSON.stringify(raise.body)).toBe(200);
        h.notifies = [];
        const ask = await as(9, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(ask.statusCode, JSON.stringify(ask.body)).toBe(200);
        expect(allyAction()).toEqual([4]);
    });
});
