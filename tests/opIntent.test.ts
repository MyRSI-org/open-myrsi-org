import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';
import { ORG, ALLY, CLIENT_ROLE, OP, SEAT, USERS, VIEWERS, MANAGERS, seed, mockRes, sessionOf } from './fixtures/opReworkWorld';

// =============================================================================
// The Operations rework — joining without a seat
// =============================================================================
// Through the REAL dispatcher (api/services.ts → api/actions/operations.ts → the one write guard → lib/db/ops.ts):
//   - "I'm in" puts the member on the roster (RSVP Accepted, "Role I'd like"), no seat, and clears a stored answer;
//   - Maybe and Can't are 021's own list (operation_intents, on the HOST org), never a roster row; a rostered member
//     answering them leaves the roster through their own leave — not while it runs (409 OP_STAND_DOWN);
//   - Concluded refused, the PIN stub refused, a Client refused by role id, "Room for N" refused past it (409 OP_FULL);
//   - the actor is the dispatcher's: a forged userId / organizationId writes the caller's own answer;
//   - the detail read carries the counts to everyone, who said what to the staff only, and the viewer's own answer;
//   - go-live tells the roster (seated or not) and, as an fyi, the Maybes.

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

beforeEach(() => {
    h.fake = makeM02Fake(seed(), { rpc: SEAT_RPC });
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

describe("I'm in: the roster, no seat", () => {
    it("puts the member on the roster (Accepted, the role they'd like), seats nobody, and clears their stored Maybe", async () => {
        const res = await as(3, 'operation:set_intent', { operationId: OP.sched, intent: 'in', role: '  Pilot  ' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(rowOf(OP.sched, 3)).toMatchObject({ rsvp_status: 'Accepted', role_requested: 'Pilot', attendance_status: 'Registered' });
        expect(rowOf(OP.sched, 3)?.rsvp_at).toBeTruthy();
        expect(intents(OP.sched)).toEqual([]);
        expect(h.fake.rpcs).toEqual([]);
        expect(h.fake.tables.operation_slot_assignments).toEqual([]);
    });
    it('while it runs, too: onto the roster at once (the HUD is for everyone on it)', async () => {
        const res = await as(3, 'operation:set_intent', { operationId: OP.active, intent: 'in' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(rowOf(OP.active, 3)).toBeDefined();
    });
    it('the actor is the dispatcher\'s: a forged userId and organizationId still write the caller\'s own answer', async () => {
        const res = await as(3, 'operation:set_intent', { operationId: OP.sched, intent: 'in', userId: 2, organizationId: ALLY, user: { id: 2 } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(rowOf(OP.sched, 3)).toBeDefined();
        expect(rowOf(OP.sched, 2)).toBeUndefined();
    });
    it('an accepted ally\'s member joins the host\'s operation (not host only)', async () => {
        const res = await as(9, 'operation:set_intent', { operationId: OP.sched, intent: 'in' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(rowOf(OP.sched, 9)).toBeDefined();
    });
    it('a role past 60 characters is refused in words, and nothing is written', async () => {
        const res = await as(3, 'operation:set_intent', { operationId: OP.sched, intent: 'in', role: 'x'.repeat(61) });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_ROLE', message: 'Keep the role to 60 characters.' });
        expect(rowOf(OP.sched, 3)).toBeUndefined();
    });
    it('"Room for N" refuses a new row past it (409 OP_FULL); the one already on it can still change their role', async () => {
        const full = await as(2, 'operation:set_intent', { operationId: OP.full, intent: 'in' });
        expect(full.statusCode).toBe(409);
        expect(full.body).toMatchObject({ code: 'OP_FULL', message: 'This operation has no room left.' });
        expect(rowOf(OP.full, 2)).toBeUndefined();
        const again = await as(1, 'operation:set_intent', { operationId: OP.full, intent: 'in', role: 'Lead' });
        expect(again.statusCode, JSON.stringify(again.body)).toBe(200);
        expect(rowOf(OP.full, 1)).toMatchObject({ role_requested: 'Lead' });
    });
    // A seat is optional, so giving it up before go-live keeps the member in (and the role they asked for).
    it('giving up a seat before go-live keeps the member in, with their role; only the seat goes', async () => {
        await as(3, 'operation:set_intent', { operationId: OP.sched, intent: 'in', role: 'Gunner' });
        const claim = await as(3, 'operation:claim_seat', { operationId: OP.sched, slotId: SEAT.open });
        expect(claim.statusCode, JSON.stringify(claim.body)).toBe(200);
        const res = await as(3, 'operation:release_seat', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body?.data ?? res.body).toMatchObject({ left: false, slotId: SEAT.open });
        expect(rowOf(OP.sched, 3)).toMatchObject({ rsvp_status: 'Accepted', role_requested: 'Gunner' });
        expect((h.fake.tables.operation_slot_assignments ?? []).some((a) => a.user_id === 3 && a.status === 'assigned')).toBe(false);
    });
});

describe("Maybe and Can't: their own list, never a roster row", () => {
    it('off the roster: one answer row on the HOST org, no roster row', async () => {
        const res = await as(9, 'operation:set_intent', { operationId: OP.sched, intent: 'cant' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(intents(OP.sched)).toEqual([{ user: 3, intent: 'maybe', org: ORG }, { user: 9, intent: 'cant', org: ORG }]);
        expect(rowOf(OP.sched, 9)).toBeUndefined();
    });
    it('on the roster before go-live: leaves it (their own leave) and the answer is stored', async () => {
        const res = await as(1, 'operation:set_intent', { operationId: OP.sched, intent: 'maybe' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(rowOf(OP.sched, 1)).toBeUndefined();
        expect(intents(OP.sched)).toContainEqual({ user: 1, intent: 'maybe', org: ORG });
    });
    it('on the roster while it runs: refused — stand down from the seat instead (the record stays)', async () => {
        const res = await as(2, 'operation:set_intent', { operationId: OP.active, intent: 'cant' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_STAND_DOWN' });
        expect(rowOf(OP.active, 2)).toBeDefined();
        expect(intents(OP.active)).toEqual([]);
    });
    it('a word that is not one of the three is refused (409 OP_INTENT), and nothing is written', async () => {
        const res = await as(3, 'operation:set_intent', { operationId: OP.sched, intent: 'Tentative' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_INTENT' });
        expect(intents(OP.sched)).toEqual([{ user: 3, intent: 'maybe', org: ORG }]);
    });
});

describe('who may answer, and when', () => {
    it('a concluded operation takes no answer (the live class)', async () => {
        const res = await as(3, 'operation:set_intent', { operationId: OP.done, intent: 'maybe' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_CONCLUDED' });
        expect(intents(OP.done)).toEqual([]);
    });
    it('the PIN stub is refused: the code is operation:join\'s', async () => {
        const res = await as(2, 'operation:set_intent', { operationId: OP.pin, intent: 'in', joinCode: 'X1' });
        expect(res.statusCode).not.toBe(200);
        expect(rowOf(OP.pin, 2)).toBeUndefined();
        expect(h.audits.some((a) => a.event === 'authz.operation_hidden.denied')).toBe(true);
    });
    it('a draft is answered only by those who can see it (a member off its roster cannot)', async () => {
        const res = await as(2, 'operation:set_intent', { operationId: OP.draft, intent: 'maybe' });
        expect(res.statusCode).not.toBe(200);
        expect(intents(OP.draft)).toEqual([]);
    });
    it('a Client is refused by their role id, whatever the role holds', async () => {
        const res = await as(5, 'operation:set_intent', { operationId: OP.sched, intent: 'in' });
        expect(res.statusCode).toBe(403);
        expect(res.body?.message).toBe('This area is not available to clients.');
        expect(rowOf(OP.sched, 5)).toBeUndefined();
    });
    it('without operations:view the dispatcher refuses it', async () => {
        h.users[3] = { ...h.users[3], permissions: [] };
        const s = sessionOf(3);
        h.user = { ...s.user, permissions: [] };
        h.ctx = s.ctx;
        const res = mockRes();
        await services({ method: 'POST', body: { action: 'operation:set_intent', payload: { operationId: OP.sched, intent: 'in' } }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        expect(res.statusCode).toBe(403);
        expect(rowOf(OP.sched, 3)).toBeUndefined();
    });
});

describe('the detail read: counts for all, names to the staff, the viewer\'s own answer', () => {
    it('a member reads "1 in · 1 maybe · 0 can\'t" and their own answer, never who said Maybe', async () => {
        embedRoster(OP.sched);
        const res = await as(3, 'operation:get_details', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const op = (res.body as { data?: Row }).data ?? (res.body as Row);
        expect(op.intents).toEqual({ counts: { in: 1, maybe: 1, cant: 0 } });
        expect(op.myIntent).toBe('maybe');
    });
    it('the staff read who said what; on the roster their own answer is "in"', async () => {
        embedRoster(OP.sched);
        const res = await as(1, 'operation:get_details', { operationId: OP.sched });
        const op = (res.body as { data?: Row }).data ?? (res.body as Row);
        expect(op.intents).toEqual({ counts: { in: 1, maybe: 1, cant: 0 }, people: [{ userId: 3, intent: 'maybe', name: 'Member Two', avatarUrl: null }] });
        expect(op.myIntent).toBe('in');
    });
    it('answers that cannot be read are withheld: no counts, never "0 maybe"', async () => {
        h.fake.faults['operation_intents:select'] = { code: '57014', message: 'timeout' };
        embedRoster(OP.sched);
        const res = await as(3, 'operation:get_details', { operationId: OP.sched });
        const op = (res.body as { data?: Row }).data ?? (res.body as Row);
        expect(op.intents).toBeUndefined();
        expect(op.intentsUnavailable).toBe(true);
        expect(op.myIntent).toBeUndefined();
    });
});

// An act on an operation settles on its by-id row, which is the list's row (read parity). Without the answer a signal's patch
// turned a row's I'm in / Maybe into Open, and the calendar's panel into "Some answers could not be read."
describe('the by-id read (operation_detail) carries the viewer\'s own answer, as the list does', () => {
    const byId = async (userId: number) => (await getOperationById(OP.sched, h.users[userId] as never)) as unknown as Row;
    it('off the roster: the stored answer, null for none', async () => {
        embedRoster(OP.sched);
        expect((await byId(3)).myIntent).toBe('maybe');
        expect((await byId(9)).myIntent).toBeNull();
    });
    it('on the roster: in, whatever is stored, with no read of the answers', async () => {
        embedRoster(OP.sched);
        h.fake.faults['operation_intents:select'] = { code: '57014', message: 'timeout' };
        expect((await byId(1)).myIntent).toBe('in');
    });
    it('answers that cannot be read leave it off, never null', async () => {
        embedRoster(OP.sched);
        h.fake.faults['operation_intents:select'] = { code: '57014', message: 'timeout' };
        expect(await byId(3)).not.toHaveProperty('myIntent');
    });
});

describe('go-live tells the roster (seated or not) and, as an fyi, the Maybes', () => {
    it('the unseated roster gets the live notice; the Maybe gets the fyi; Can\'t and the one who pressed it nothing', async () => {
        await as(2, 'operation:set_intent', { operationId: OP.sched, intent: 'in' });
        await as(9, 'operation:set_intent', { operationId: OP.sched, intent: 'cant' });
        h.notifies = [];
        const res = await as(1, 'operation:update_status', { operationId: OP.sched, status: 'Active' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const live = h.notifies.filter((n) => n.type === 'operation_live');
        const maybe = h.notifies.filter((n) => n.type === 'operation_live_maybe');
        expect(live.flatMap((n) => (n.to as { users: number[] }).users)).toEqual([2]);
        expect(live[0]?.link).toBe(`?view=operation-detail&operation=${OP.sched}&tab=live`);
        expect(maybe.flatMap((n) => (n.to as { users: number[] }).users)).toEqual([3]);
        expect(maybe[0]).toMatchObject({ kind: 'fyi', push: false });
    });
    it('go live needs no seat and no comms net (they block a scheduled publish only)', async () => {
        const bare = h.fake.tables.operations.find((o) => o.id === OP.draft) as Row;
        bare.comms_plan = [];
        h.fake.tables.operation_ship_slots = h.fake.tables.operation_ship_slots.filter((s) => s.operation_id !== OP.draft);
        const publish = await as(1, 'operation:update_status', { operationId: OP.draft, status: 'Scheduled' });
        expect(publish.statusCode).toBe(409);
        expect(publish.body).toMatchObject({ code: 'OP_NOT_RUNNABLE' });
        const live = await as(1, 'operation:update_status', { operationId: OP.draft, status: 'Active' });
        expect(live.statusCode, JSON.stringify(live.body)).toBe(200);
        expect(bare.status).toBe('Active');
    });
});

describe('an Ask-first seat is not taken by an answer', () => {
    it("off the roster, Maybe withdraws the member's open seat request too (resolved as theirs)", async () => {
        await as(3, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const ask = (h.fake.tables.operation_slot_assignments ?? []).find((a) => a.user_id === 3) as Row;
        h.resolves = [];
        const res = await as(3, 'operation:set_intent', { operationId: OP.sched, intent: 'maybe' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((h.fake.tables.operation_slot_assignments ?? []).some((a) => a.id === ask.id)).toBe(false);
        expect(h.resolves).toEqual([{ organizationId: ORG, source: 'operation_seat_request', sourceId: String(ask.id), resolvedBy: { by: 'user', userId: 3 }, scope: 'group' }]);
    });
    it("I'm in leaves the member's open seat request alone; Can't withdraws it (resolved as theirs)", async () => {
        await as(2, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        const ask = (h.fake.tables.operation_slot_assignments ?? []).find((a) => a.user_id === 2) as Row;
        await as(2, 'operation:set_intent', { operationId: OP.sched, intent: 'in' });
        expect((h.fake.tables.operation_slot_assignments ?? []).some((a) => a.id === ask.id)).toBe(true);
        h.resolves = [];
        const res = await as(2, 'operation:set_intent', { operationId: OP.sched, intent: 'cant' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((h.fake.tables.operation_slot_assignments ?? []).some((a) => a.id === ask.id)).toBe(false);
        expect(h.resolves).toContainEqual({ organizationId: ORG, source: 'operation_seat_request', sourceId: String(ask.id), resolvedBy: { by: 'user', userId: 2 }, scope: 'group' });
    });
});
