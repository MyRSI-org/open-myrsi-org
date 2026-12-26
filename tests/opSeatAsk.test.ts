import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';
import { ORG, ALLY, CLIENT_ROLE, OP, SEAT, USERS, VIEWERS, MANAGERS, seed, mockRes, sessionOf } from './fixtures/opReworkWorld';

// =============================================================================
// The Operations rework — Ask-first seats
// =============================================================================
// Through the REAL dispatcher: an Ask-first seat is asked for (claiming it is the staff's and deputies' only); the
// request is owed work — ONE action notice per recipient org to the staff, the live deputies and, for an ally's
// member, that org's officers — and EVERY resolve path closes it: answered (approve / decline), withdrawn, the asker
// seated elsewhere, the seat filled, the asker out with Can't (tests/opIntent), the seat deleted, the operation
// closed, deleted and purged (tests/consolePurge). Seats are added and edited after go-live, each change logged.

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
    /** Runs as a notice is written / as a member's permission is read: lands a concurrent write in that gap. */
    onNotify: null as null | ((input: Record<string, unknown>) => void),
    onHolds: null as null | ((id: number) => void),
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
    notify: async (input: Record<string, unknown>) => { h.notifies.push(input); h.onNotify?.(input); return { recipientIds: ((input.to as { users?: number[] }).users ?? []), notificationIds: [] }; },
    resolveNotifications: async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; },
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number) => { h.onHolds?.(id); return h.viewers.includes(id); },
    usersHoldingPermission: async (org: string, perm: string) => ({ ids: perm === 'operations:manage' ? (h.managers[org] ?? []) : [], saturated: false }),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === h.clientRole,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === h.clientRole,
    // An operation notice's audience leaves the org's placed Client role out by its id.
    placedClientRoleId: async () => h.clientRole,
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
// An operation notice's audience is judged by the operation's own read (tests/opNoticeVisibility.test.ts drives the real
// judge). The fake's users rows carry no role embed, so each member reads with the world's permissions here.
vi.mock('../lib/db/opRosterDrop.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opRosterDrop')>()),
    strictOperationReader: async (raw: Record<string, unknown>) => ({
        id: raw.id, organizationId: raw.organization_id,
        permissions: (await import('./fixtures/opReworkWorld')).USERS[raw.id as number]?.permissions ?? [],
    }),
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
    h.clientRole = CLIENT_ROLE;
    h.audits = [];
    h.notifies = [];
    h.resolves = [];
    h.onNotify = null;
    h.onHolds = null;
    cache.clear();
    perUserActionLimiter._reset();
});


const asks = () => (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.status === 'applied');
const askOf = (user: number) => asks().find((a) => a.user_id === user) as Row | undefined;
const resolved = (id: unknown, resolvedBy: Record<string, unknown>, organizationId: string = ORG) =>
    ({ organizationId, source: 'operation_seat_request', sourceId: String(id), resolvedBy, scope: 'group' });
const actionNotices = () => h.notifies.filter((n) => n.kind === 'action' && n.source === 'operation_seat_request');

describe('an Ask-first seat is asked for, not claimed', () => {
    it('a member claiming it is refused in words (409 SEAT_ASK_FIRST) and no seat is taken; the staff take it directly', async () => {
        const res = await as(2, 'operation:claim_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_ASK_FIRST', message: 'This seat is Ask first. Ask for it instead.' });
        expect(h.fake.rpcs).toEqual([]);
        const staff = await as(1, 'operation:claim_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(staff.statusCode, JSON.stringify(staff.body)).toBe(200);
    });
    it('asking for an open seat is refused (take it instead)', async () => {
        const res = await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.open });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_NOT_ASK_FIRST' });
        expect(asks()).toEqual([]);
    });
    it('a seat on another operation is not this one\'s (one refusal, audited)', async () => {
        const res = await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.liveAsk });
        expect(res.statusCode).not.toBe(200);
        expect(asks()).toEqual([]);
        expect(h.audits.some((a) => a.event === 'authz.cross_org.denied')).toBe(true);
    });
});

describe('the request is owed work: one action notice to command, with every resolve path', () => {
    it('asking writes one applied row and ONE action notice to the staff and the live deputy — never the asker — linking to the A tab', async () => {
        const res = await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask, userId: 3 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const ask = askOf(2) as Row;
        expect(ask).toMatchObject({ slot_id: SEAT.ask, status: 'applied' });
        expect(askOf(3)).toBeUndefined();
        expect(res.body?.data ?? res.body).toMatchObject({ askId: ask.id, slotId: SEAT.ask });
        expect(actionNotices()).toEqual([expect.objectContaining({
            organizationId: ORG, kind: 'action', category: 'ops_duty', source: 'operation_seat_request', sourceId: String(ask.id),
            link: `?view=operation-detail&operation=${OP.sched}&tab=admin`, push: false,
        })]);
        expect((actionNotices()[0].to as { users: number[] }).users.sort()).toEqual([1, 6]);
    });
    it('a deputy who asks is not told of their own request (the asker never owes it)', async () => {
        const res = await as(6, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(actionNotices().map((n) => (n.to as { users: number[] }).users)).toEqual([[1]]);
    });
    it('one open request per member per operation (409 SEAT_ONE_ASK)', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const res = await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.askB });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_ONE_ASK' });
        expect(asks()).toHaveLength(1);
    });
    it('withdrawn by the asker: the row goes, resolved as theirs', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        const res = await as(2, 'operation:withdraw_seat_request', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toEqual([]);
        expect(h.resolves).toEqual([resolved(id, { by: 'user', userId: 2 })]);
    });
    it('approved by the staff: promoted in place (a seat, the roster), resolved by them, the asker told — and the seat now full closes the other request (withdrawn, told it was filled)', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        await as(3, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const mine = askOf(2) as Row; const other = askOf(3) as Row;
        h.notifies = [];
        const res = await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId: mine.id, approve: true });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((h.fake.tables.operation_slot_assignments ?? []).find((a) => a.id === mine.id)).toMatchObject({ status: 'assigned', assigned_by: 1 });
        expect((h.fake.tables.operation_participants ?? []).some((p) => p.operation_id === OP.sched && p.user_id === 2)).toBe(true);
        expect(askOf(3)).toBeUndefined();
        expect(h.resolves).toEqual([resolved(mine.id, { by: 'user', userId: 1 }), resolved(other.id, { by: 'system', reason: 'withdrawn' })]);
        expect(h.notifies.map((n) => [n.type, (n.to as { users: number[] }).users])).toEqual([
            ['operation_seat_request_approved', [2]], ['operation_seat_request_closed', [3]],
        ]);
    });
    it('declined by a live deputy: the row goes, resolved by them, the asker told', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        h.notifies = [];
        const res = await as(6, 'operation:answer_seat_request', { operationId: OP.sched, askId: id, approve: false });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toEqual([]);
        expect(h.resolves).toEqual([resolved(id, { by: 'user', userId: 6 })]);
        expect(h.notifies.map((n) => n.type)).toEqual(['operation_seat_request_declined']);
    });
    it('a plain member cannot answer one (staff only), and nothing moves', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        const res = await as(3, 'operation:answer_seat_request', { operationId: OP.sched, askId: id, approve: true });
        expect(res.statusCode).toBe(403);
        expect(askOf(2)).toBeDefined();
        expect(h.resolves).toEqual([]);
    });
    it('the asker seated elsewhere: their request closes (withdrawn)', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        const res = await as(2, 'operation:claim_seat', { operationId: OP.sched, slotId: SEAT.open });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toEqual([]);
        expect(h.resolves).toEqual([resolved(id, { by: 'system', reason: 'withdrawn' })]);
    });
    it('the asker taken off the roster by the staff: their request closes (withdrawn)', async () => {
        await as(2, 'operation:set_intent', { operationId: OP.sched, intent: 'in' });
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        h.resolves = [];
        const res = await as(1, 'operation:leave', { operationId: OP.sched, targetUserId: 2 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toEqual([]);
        expect(h.resolves).toEqual([resolved(id, { by: 'system', reason: 'withdrawn' })]);
    });
    it('the operation closed: every open request goes, resolved system:closed', async () => {
        await as(3, 'operation:request_seat', { operationId: OP.active, slotId: SEAT.liveAsk });
        const id = askOf(3)?.id;
        const res = await as(1, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toEqual([]);
        expect(h.resolves).toContainEqual(resolved(id, { by: 'system', reason: 'closed' }));
    });
    it('the operation deleted: its open requests resolve system:purged', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        const res = await as(1, 'operation:delete', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.resolves).toContainEqual(resolved(id, { by: 'system', reason: 'purged' }));
    });
    it('the seat deleted (before go-live): its requests go first, resolved as withdrawn', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        const res = await as(1, 'operation:delete_ship_slot', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(asks()).toEqual([]);
        expect(h.resolves).toEqual([resolved(id, { by: 'system', reason: 'withdrawn' })]);
    });
    it('turning Ask first off while a request waits is refused in words (answer them first)', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const res = await as(1, 'operation:update_ship_slot', { operationId: OP.sched, slotId: SEAT.ask, data: { askFirst: false } });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_HAS_ASKS', message: '1 request is waiting for this seat. Answer them first.' });
        const seat = h.fake.tables.operation_ship_slots.find((s) => s.id === SEAT.ask) as Row;
        expect(seat.ask_first).toBe(true);
    });
    it("an ally's member asks: the notice reaches their own org's officers too, and the answer resolves it in both orgs", async () => {
        const res = await as(9, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const id = askOf(9)?.id;
        expect(actionNotices().map((n) => [n.organizationId, (n.to as { users: number[] }).users.sort()])).toEqual([[ORG, [1, 6]], [ALLY, [4]]]);
        await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId: id, approve: false });
        expect(h.resolves).toEqual([resolved(id, { by: 'user', userId: 1 }), resolved(id, { by: 'user', userId: 1 }, ALLY)]);
    });
    // Command seating the asker straight into the seat they asked for promotes the request in place; its owed work
    // must still resolve (as the officer's), never stay on the badge for good.
    it('the staff seat the asker in the seat they asked for (assign_slot): the request resolves as theirs', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        const res = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.ask, targetUserId: 2 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((h.fake.tables.operation_slot_assignments ?? []).find((a) => a.id === id)).toMatchObject({ status: 'assigned' });
        expect(h.resolves).toContainEqual(resolved(id, { by: 'user', userId: 1 }));
    });
    it('a deputy who asked then claims that seat directly (command may): the request resolves as theirs', async () => {
        await as(6, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(6)?.id;
        const res = await as(6, 'operation:claim_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.resolves).toContainEqual(resolved(id, { by: 'user', userId: 6 }));
    });
    // The notice is written several reads after the request; whatever closed it in that gap is read again.
    it('withdrawn while its notice was being written: the notice resolves at once (never owed for ever)', async () => {
        h.onNotify = (n) => {
            if (n.kind !== 'action') return;
            h.fake.tables.operation_slot_assignments = (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.status !== 'applied');
        };
        const res = await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const id = ((res.body?.data ?? res.body) as { askId?: number } | undefined)?.askId;
        expect(actionNotices()).toHaveLength(1);
        expect(h.resolves).toEqual([resolved(id, { by: 'system', reason: 'withdrawn' })]);
    });
    it("the operation closed between the guard and the request: the request goes the close's way and the asker is told", async () => {
        h.onNotify = (n) => {
            if (n.kind !== 'action') return;
            (h.fake.tables.operations.find((o) => o.id === OP.active) as Row).status = 'Concluded';
        };
        const res = await as(3, 'operation:request_seat', { operationId: OP.active, slotId: SEAT.liveAsk });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_CONCLUDED' });
        expect(asks()).toEqual([]);
        expect(h.resolves).toHaveLength(1);
        expect(h.resolves[0]).toMatchObject({ source: 'operation_seat_request', resolvedBy: { by: 'system', reason: 'closed' } });
    });
    // An answer acts on the request only while it is still one.
    it('an approve that lands after the asker withdrew seats nobody (SEAT_ASK_GONE)', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        h.onHolds = (uid) => {
            if (uid !== 2) return;
            h.fake.tables.operation_slot_assignments = (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.id !== id);
        };
        h.notifies = [];
        const res = await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId: id, approve: true });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_ASK_GONE' });
        expect((h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.user_id === 2)).toEqual([]);
        expect(h.notifies.map((n) => n.type)).toEqual([]);
    });
    it('a decline that lands after another officer approved deletes nothing and tells nobody "declined"', async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const id = askOf(2)?.id;
        let reads = 0;
        const from = h.fake.client.from.bind(h.fake.client);
        h.fake.client.from = (t: string) => {
            // The decline's read of the request (slot assignments, then the askers' orgs): the approve lands right after.
            if (t === 'users' && ++reads === 1) {
                const row = (h.fake.tables.operation_slot_assignments ?? []).find((a) => a.id === id);
                if (row) Object.assign(row, { status: 'assigned', assigned_by: 6 });
            }
            return from(t);
        };
        h.notifies = [];
        const res = await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId: id, approve: false });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_ASK_GONE' });
        expect((h.fake.tables.operation_slot_assignments ?? []).find((a) => a.id === id)).toMatchObject({ status: 'assigned' });
        expect(h.notifies.map((n) => n.type)).toEqual([]);
    });
    it('a request that is gone answers in words, never Postgres text', async () => {
        const res = await as(1, 'operation:answer_seat_request', { operationId: OP.sched, askId: 999999, approve: true });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_ASK_GONE', message: "That request isn't open any more." });
    });
    it('a Client is refused every one of the three by role id', async () => {
        for (const [action, extra] of [['operation:request_seat', { slotId: SEAT.ask }], ['operation:withdraw_seat_request', {}], ['operation:answer_seat_request', { askId: 1, approve: true }]] as const) {
            const res = await as(5, action, { operationId: OP.sched, ...extra });
            expect(res.statusCode, action).toBe(403);
        }
        expect(asks()).toEqual([]);
    });
});

describe('seats are added and edited after go-live; each live change is logged', () => {
    it('the staff add a seat to a live operation and a log line says so under "admin"', async () => {
        const res = await as(1, 'operation:add_ship_slot', { operationId: OP.active, data: { label: 'Late seat', capacity: 1, askFirst: true } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.tables.operation_ship_slots.find((s) => s.label === 'Late seat')).toMatchObject({ ask_first: true, operation_id: OP.active });
        expect(h.fake.tables.operation_log_entries).toContainEqual(expect.objectContaining({ entry_type: 'CHANGE', section: 'admin', log_entry: 'Cmdr added a seat', author_id: 1 }));
    });
    it('a live deputy adds a seat too; a seat is not deleted once it ran (delete stays PLAN)', async () => {
        const add = await as(6, 'operation:add_ship_slot', { operationId: OP.active, data: { label: 'Deputy seat' } });
        expect(add.statusCode, JSON.stringify(add.body)).toBe(200);
        const del = await as(1, 'operation:delete_ship_slot', { operationId: OP.active, slotId: SEAT.liveOpen });
        expect(del.statusCode).toBe(409);
        expect(del.body).toMatchObject({ code: 'OP_ORDER_FROZEN' });
    });
    it('before go-live a change is not logged (the order is still being written)', async () => {
        await as(1, 'operation:add_ship_slot', { operationId: OP.sched, data: { label: 'Early seat' } });
        expect(h.fake.tables.operation_log_entries.filter((l) => l.entry_type === 'CHANGE')).toEqual([]);
    });
});
