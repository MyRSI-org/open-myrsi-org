import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row, type RpcHandler } from './fixtures/m02Fake';
import type { PayoutMove } from '../lib/db/ops';
import { SEAT_RPC } from './fixtures/m02Seats';

// =============================================================================
// =============================================================================
// Writes through the REAL dispatcher (api/services.ts → api/actions/operations.ts → the one write guard
// → lib/db/*), reads through the REAL read router (api/query.ts → getOperationsState / getOperationById),
// over the PostgREST-shaped row store (tests/fixtures/m02Fake.ts; 015's seat functions modelled in
// tests/fixtures/m02Seats.ts). Only the session, the realtime emit, the module switch, the Client check,
// the member lookup, the permission holders (from the people below), the notices and the AI are stubbed.
// The actor and the org are the dispatcher's: payloads that try to forge them lose.
//   1. a PENDING joint-op invitee is sent the invite only (its operations:manage holders), a PIN op stays
//      the seven-key stub, its other members are sent nothing — on the list and on the by-id read;
//   2. who can be seated or granted: the op gate's own verdict (memberSeesOperation), a Client by ROLE ID,
//      and the server reads behind the seat and deputy pickers;
//   3. the five-deputy cap holds under concurrent grants;
//   4. operation:create is all-or-nothing;
//   5. operation:update's comms plan is rebuilt from the allowlist;
//   6. An unread debrief contribution list says so; a close whose debrief window could not be read is
//      refused rather than stamped with a guessed one.
//   7. the debrief never says "Nobody took a seat" (nor tells the AI so) when the seat log cannot vouch;
//   8. operation:toggle_payout_paid is retired; the paid mark by hand (operation:set_payout_paid) is the host staff's
//      while Finances is off.
//   9. a reopen: seat time stops at the close and starts again at the reopen.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ALLY = 'bbbbbbbb-0000-4000-8000-000000000002';
const INVITEE = 'cccccccc-0000-4000-8000-000000000003';
const INVITE_PAIR = 'acac0000-0000-4000-8000-0000000000ac';
const CLIENT_ROLE = 99;

const OP = {
    sched: '10000000-0000-4000-8000-000000000001',
    pin: '10000000-0000-4000-8000-000000000002',
    draft: '10000000-0000-4000-8000-000000000003',
    classified: '10000000-0000-4000-8000-000000000004',
    marked: '10000000-0000-4000-8000-000000000005',
    active: '10000000-0000-4000-8000-000000000006',
    done: '10000000-0000-4000-8000-000000000007',
    upgrade: '10000000-0000-4000-8000-000000000008',
    partial: '10000000-0000-4000-8000-000000000009',
    logged: '10000000-0000-4000-8000-00000000000a',
};

const MANAGE = ['operations:view', 'operations:manage', 'operations:create'];
const VIEW = ['operations:view'];
interface Person { id: number; name: string; organizationId: string; roleId: number; permissions: string[]; clearance?: number; markers?: number[] }
const PEOPLE: Person[] = [
    { id: 1, name: 'Cmdr Vale', organizationId: ORG, roleId: 2, permissions: MANAGE },
    { id: 2, name: 'Member Ash', organizationId: ORG, roleId: 3, permissions: VIEW },
    { id: 3, name: 'No View Bryn', organizationId: ORG, roleId: 4, permissions: [] },
    { id: 5, name: 'Client Kade', organizationId: ORG, roleId: CLIENT_ROLE, permissions: [...MANAGE] },
    { id: 6, name: 'Deputy Rho', organizationId: ORG, roleId: 3, permissions: VIEW },
    { id: 7, name: 'Cleared Ines', organizationId: ORG, roleId: 3, permissions: VIEW, clearance: 3, markers: [7] },
    { id: 8, name: 'Invitee Boss', organizationId: INVITEE, roleId: 22, permissions: MANAGE },
    { id: 9, name: 'Invitee Member', organizationId: INVITEE, roleId: 23, permissions: VIEW },
    { id: 10, name: 'Ally Member', organizationId: ALLY, roleId: 33, permissions: VIEW },
    ...[11, 12, 13, 14, 15].map((id) => ({ id, name: `Pilot ${id}`, organizationId: ORG, roleId: 3, permissions: VIEW })),
];
const person = (id: number) => PEOPLE.find((p) => p.id === id) as Person;
const toUser = (p: Person): Record<string, unknown> => ({
    id: p.id, name: p.name, organizationId: p.organizationId, roleId: p.roleId, permissions: [...p.permissions],
    clearanceLevel: p.clearance ? { level: p.clearance } : undefined,
    limitingMarkers: (p.markers ?? []).map((id) => ({ id })),
    auth_user_id: `auth-${p.id}`, discordId: `d-${p.id}`, tokensValidFrom: null,
    role: p.roleId === CLIENT_ROLE ? 'Client' : 'Member',
});

const h = vi.hoisted(() => ({
    fake: null as unknown as M02Fake,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    notifies: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
    aiInputs: [] as Array<Record<string, unknown>>,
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
vi.mock('../lib/ai', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/ai')>()),
    generateAARSummary: async (input: Record<string, unknown>) => { h.aiInputs.push(input); return { summary: 'Drafted.', lessonsLearned: '' }; },
}));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async (input: Record<string, unknown>) => { h.notifies.push(input); return { recipientIds: ((input.to as { users?: number[] }).users ?? []), notificationIds: [] }; },
    resolveNotifications: async () => 1,
    createNotification: async () => null,
}));
// The member lookup, org-scoped like the real one (a member of another org is not found there).
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number, org?: string) => {
        const u = h.users[id];
        if (!u) return null;
        return org && u.organizationId !== org ? null : u;
    },
}));
// "Who holds P" from the people above: live members of the org, the system Client role OUT by its id,
// the implication ladder — the gate's answer (lib/db/permissionHolders.ts's contract).
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/permissionHolders')>();
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const holds = (org: string, id: number, perm: string, excludeClients: boolean): boolean => {
        const u = h.users[id] as { organizationId?: string; roleId?: number; permissions?: string[] } | undefined;
        return !!u && u.organizationId === org && !(excludeClients && u.roleId === CLIENT_ROLE) && permissionSatisfied(u.permissions ?? [], perm);
    };
    return {
        ...actual,
        userHoldsPermission: async (org: string, id: number, perm: string, opts: { excludeClients?: boolean } = {}) => holds(org, id, perm, opts.excludeClients !== false),
        usersHoldingPermission: async (org: string, perm: string, opts: { excludeClients?: boolean; excludeUserIds?: number[]; countOnly?: boolean } = {}) => {
            const ids = Object.keys(h.users).map(Number)
                .filter((id) => holds(org, id, perm, opts.excludeClients !== false) && !(opts.excludeUserIds ?? []).includes(id))
                .sort((a, b) => a - b);
            return opts.countOnly ? { count: ids.length, saturated: false } : { ids, saturated: false };
        },
    };
});
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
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
const query = (await import('../api/query')).default;
const { fullPermissionMap, perUserActionLimiter } = await import('../api/services');
const { operationActions } = await import('../api/actions/operations');
const { cache } = await import('../lib/cache');
const { RETIRED_OPERATION_ACTIONS } = await import('../lib/operations/phase');
const { guestKeyOf, NOT_NAMED_HERE_WORDS } = await import('../lib/db/opGuests');
const { PAYOUT_PAID_WORDS, OPERATION_SETTLED_MESSAGE, UNTRACKED_MONEY_WORDS, PAYOUT_MARKS_TAKEN_WORDS, OPERATIONS_CONFIG_WORDS } = await import('../lib/db/ops');

const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const participant = (op: string, userId: number, extra: Row = {}): Row => ({
    operation_id: op, user_id: userId, attendance_status: 'Registered', is_ready: false, rsvp_status: 'Accepted', joined_at: iso(-48), ...extra,
});
const embedded = (op: string, userId: number): Row => ({
    ...participant(op, userId),
    user: { id: userId, name: person(userId).name, avatar_url: null, role_id: person(userId).roleId, organization_id: person(userId).organizationId },
});
const link = (id: number, op: string, org: string, accepted: boolean): Row => ({
    id, operation_id: op, organization_id: org, accepted, invited_at: '2026-09-30T10:00:00.000Z', accepted_at: accepted ? '2026-09-30T11:00:00.000Z' : null,
});
function opRow(id: string, extra: Row = {}): Row {
    return {
        id, organization_id: ORG, owner_id: 1, name: `Op ${id.slice(-2)}`, type: 'PvE', status: 'Scheduled',
        description: 'Take the outpost.', comms_plan: [{ id: 'n1', label: 'Command' }], is_special: false, join_code: 'SECRET',
        commander_notes: 'Staff only.', clearance_level: 0, is_joint: false, payout_mode: 'equal',
        scheduled_start: iso(24), scheduled_end: iso(27), active_start_time: null, active_end_time: null,
        debrief_locks_at: null, settled_at: null, created_at: iso(-72), updated_at: iso(-72), total_uec: 0, total_costs: 0,
        limiting_markers: [], allied_orgs: [], participants: [], owner: { id: 1, name: 'Cmdr Vale' }, log: [], aar_summary: null,
        ...extra,
    };
}
const concluded = (extra: Row = {}): Row => ({ status: 'Concluded', active_start_time: iso(-30), active_end_time: iso(-26), debrief_locks_at: iso(24 * 10), ...extra });

function seed(): Record<string, Row[]> {
    const links = [
        link(1, OP.sched, ALLY, true), link(2, OP.sched, INVITEE, false),
        link(3, OP.pin, INVITEE, false), link(4, OP.draft, INVITEE, false), link(5, OP.classified, INVITEE, false),
    ];
    const linksOf = (op: string) => links.filter((l) => l.operation_id === op);
    return {
        operations: [
            opRow(OP.sched, { is_joint: true, allied_orgs: linksOf(OP.sched), participants: [embedded(OP.sched, 1), embedded(OP.sched, 10)] }),
            opRow(OP.pin, { is_joint: true, is_special: true, join_code: 'X1', allied_orgs: linksOf(OP.pin) }),
            opRow(OP.draft, { status: 'Planning', is_joint: true, allied_orgs: linksOf(OP.draft) }),
            opRow(OP.classified, { is_joint: true, clearance_level: 3, allied_orgs: linksOf(OP.classified) }),
            opRow(OP.marked, { limiting_markers: [{ marker_id: 7, marker: { id: 7, name: 'BLACK', code: 'BLK' } }] }),
            opRow(OP.active, { status: 'Active', active_start_time: iso(-2), scheduled_start: iso(-2), scheduled_end: iso(2) }),
            opRow(OP.done, concluded()),
            opRow(OP.upgrade, { status: 'Active', active_start_time: iso(-2), scheduled_start: iso(-2), scheduled_end: iso(2) }),
            opRow(OP.partial, { status: 'Active', active_start_time: iso(-2), scheduled_start: iso(-2), scheduled_end: iso(2) }),
            opRow(OP.logged, { status: 'Active', active_start_time: iso(-2), scheduled_start: iso(-2), scheduled_end: iso(2) }),
        ],
        operation_allied_orgs: links,
        operation_participants: [participant(OP.sched, 1), participant(OP.sched, 10)],
        operation_ship_slots: [
            { id: 501, operation_id: OP.sched, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Solo', capacity: 1 },
            { id: 502, operation_id: OP.sched, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Wide', capacity: 9 },
            { id: 511, operation_id: OP.pin, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'PIN seat', capacity: 3 },
            { id: 521, operation_id: OP.classified, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Black seat', capacity: 3 },
            { id: 531, operation_id: OP.marked, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Marked seat', capacity: 3 },
            { id: 541, operation_id: OP.active, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Live seat', capacity: 3 },
            { id: 551, operation_id: OP.upgrade, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Old seat', capacity: 3 },
            { id: 561, operation_id: OP.partial, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Mixed seat', capacity: 3 },
            { id: 571, operation_id: OP.logged, parent_slot_id: null, ship_id: null, fleet_booking_id: null, label: 'Logged seat', capacity: 3 },
        ],
        operation_slot_assignments: [],
        operation_grants: [{ id: 1, organization_id: ORG, operation_id: OP.sched, user_id: 6, scope: 'run' }],
        operation_seat_events: [],
        operation_log_entries: [],
        operation_phases: [],
        operation_aar_entries: [],
        operation_reminders: [],
        operation_limiting_markers: [{ operation_id: OP.marked, marker_id: 7 }],
        security_limiting_markers: [{ id: 7, organization_id: ORG, code: 'BLK', name: 'BLACK', sync_restricted: false }],
        platform_ships: [{ id: 77, name: 'Cutlass' }],
        fleet_bookings: [],
        settings: [],
        users: PEOPLE.map((p) => ({
            id: p.id, organization_id: p.organizationId, role_id: p.roleId, deleted_at: null, name: p.name,
            clearance_level: p.clearance ? { level: p.clearance } : null,
        })),
        user_limiting_markers: PEOPLE.flatMap((p) => (p.markers ?? []).map((m) => ({ user_id: p.id, marker_id: m }))),
        permissions: [{ id: 1, name: 'operations:view' }],
        role_permissions: [{ role_id: 2, permission_id: 1 }, { role_id: 3, permission_id: 1 }],
        // The invites are live offers: the host and the invitee an Active Alliance with joint_ops in force both
        // ways.
        org_alliances: [{ id: INVITE_PAIR, org_a_id: ORG, org_b_id: INVITEE, type: 'Alliance', status: 'Active' }],
        alliance_terms: [
            { id: 'term-host', organization_id: ORG, partner_org_id: INVITEE, alliance_id: INVITE_PAIR, kind: 'joint_ops', state: 'in_force' },
            { id: 'term-invitee', organization_id: INVITEE, partner_org_id: ORG, alliance_id: INVITE_PAIR, kind: 'joint_ops', state: 'in_force' },
        ],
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
function sessionFor(userId: number) {
    const u = h.users[userId];
    h.user = { ...u };
    h.ctx = { type: 'TENANT', organizationId: u.organizationId, ownerId: 'portal-owner', slug: 'org' };
}
async function as(userId: number, action: string, payload: Record<string, unknown> = {}) {
    sessionFor(userId);
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
async function read(userId: number, q: Record<string, string>) {
    sessionFor(userId);
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const list = async (userId: number): Promise<Array<Record<string, unknown>>> => {
    const res = await read(userId, { subset: 'operations' });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    return (res.body as { operations: Array<Record<string, unknown>> }).operations;
};
const byId = (rows: Array<Record<string, unknown>>, id: string) => rows.find((o) => o.id === id);
const op = (id: string) => h.fake.tables.operations.find((o) => o.id === id) as Row;
const grantsOn = (id: string) => (h.fake.tables.operation_grants ?? []).filter((g) => g.operation_id === id);

beforeEach(() => {
    h.fake = makeM02Fake(seed(), { rpc: SEAT_RPC });
    h.users = Object.fromEntries(PEOPLE.map((p) => [p.id, toUser(p)]));
    h.audits = [];
    h.notifies = [];
    h.aiInputs = [];
    cache.clear();
    perUserActionLimiter._reset();
});

// =============================================================================
// 1. A pending joint-op invitee
// =============================================================================
describe('1. a PENDING joint-op invitee is sent the invite only', () => {
    const INVITE_KEYS = ['alliedOrgs', 'commsPlan', 'id', 'isJoint', 'limitingMarkers', 'log', 'name', 'organizationId', 'participants', 'scheduledEnd', 'scheduledStart', 'status', 'type'];
    const STUB_KEYS = ['id', 'isSpecial', 'scheduledEnd', 'scheduledStart', 'status', 'type', 'withheld'];

    it("the invitee's members are sent none of the host's operations — not the name, the roster or the seats", async () => {
        const ops = await list(9);
        expect(ops.map((o) => o.id)).toEqual([]);
        expect(JSON.stringify(ops)).not.toMatch(/Cmdr Vale|Ally Member|Take the outpost|SECRET|X1/);
    });

    it('its operations:manage holders are sent what the invite card needs, and nothing of the order, the roster or the seats', async () => {
        const ops = await list(8);
        const invite = byId(ops, OP.sched) as Record<string, unknown>;
        expect(invite, JSON.stringify(ops)).toBeTruthy();
        expect(Object.keys(invite).sort()).toEqual(INVITE_KEYS);
        expect(invite).toMatchObject({ id: OP.sched, name: 'Op 01', type: 'PvE', status: 'Scheduled', organizationId: ORG, isJoint: true, participants: [], limitingMarkers: [], log: [], commsPlan: [] });
        // Only the org's own link: never the host's other allies.
        expect(invite.alliedOrgs).toEqual([{ id: 2, operationId: OP.sched, organizationId: INVITEE, accepted: false, invitedAt: '2026-09-30T10:00:00.000Z' }]);
        expect(JSON.stringify(invite)).not.toMatch(/Cmdr Vale|Ally Member|Take the outpost|SECRET|Staff only|seatSummary/);
    });

    it('a PIN operation from a pending invite stays the stub, marked an invitation to its managers — never the name, never the code', async () => {
        const stub = byId(await list(8), OP.pin) as Record<string, unknown>;
        expect(Object.keys(stub).sort()).toEqual([...STUB_KEYS, 'invitation'].sort());
        expect(stub).toMatchObject({ id: OP.pin, withheld: 'code', isSpecial: true, invitation: 'pending' });
        expect(JSON.stringify(stub)).not.toMatch(/X1|Op 02|Cmdr Vale|Take the outpost|Staff only|PIN seat/);
        expect(stub.organizationId).toBeUndefined();
        expect(byId(await list(9), OP.pin)).toBeUndefined();
    });

    it('The invitation marker reaches the invited org\'s managers and nobody else', async () => {
        // The host's own member off the roster reads the plain seven-key stub: no marker, it is no invitation to them.
        const own = byId(await list(2), OP.pin) as Record<string, unknown>;
        expect(Object.keys(own).sort()).toEqual(STUB_KEYS);
        expect(own.invitation).toBeUndefined();
        const ownById = await read(2, { subset: 'operation_detail', id: OP.pin });
        expect(Object.keys(ownById.body as object).sort()).toEqual(STUB_KEYS);
        // A third org (an accepted ally of another of the host's operations, never linked to this one) is sent nothing of it.
        expect(byId(await list(10), OP.pin)).toBeUndefined();
        expect((await read(10, { subset: 'operation_detail', id: OP.pin })).body ?? null).toBeNull();
        // The invited org's member without operations:manage: nothing, on the list and by id.
        expect((await read(9, { subset: 'operation_detail', id: OP.pin })).body ?? null).toBeNull();
        // A Client of the invited org, even one holding operations:manage, is refused by the system Client ROLE ID.
        h.users[8] = { ...h.users[8], roleId: CLIENT_ROLE, role: 'Client' };
        const clientList = await read(8, { subset: 'operations' });
        const clientById = await read(8, { subset: 'operation_detail', id: OP.pin });
        expect(clientList.statusCode).not.toBe(200);
        expect(clientById.statusCode).not.toBe(200);
        expect(JSON.stringify([clientList.body, clientById.body])).not.toMatch(/invitation|pending/);
    });

    it('The detail read stays shut to the invited manager: the marker opens nothing of the PIN operation', async () => {
        const res = await as(8, 'operation:get_details', { operationId: OP.pin });
        expect(res.statusCode).not.toBe(200);
        expect(JSON.stringify(res.body)).not.toMatch(/X1|Op 02|Take the outpost|Staff only|PIN seat|invitation/);
    });

    it('a draft, and an operation over the manager\'s clearance, are not sent at all', async () => {
        const ops = await list(8);
        expect(byId(ops, OP.draft)).toBeUndefined();
        expect(byId(ops, OP.classified)).toBeUndefined();
    });

    it('the by-id read (realtime hydration) answers the same: the invite to its manager, nothing to its member', async () => {
        const mgr = await read(8, { subset: 'operation_detail', id: OP.sched });
        expect(mgr.statusCode).toBe(200);
        expect(Object.keys(mgr.body as object).sort()).toEqual(INVITE_KEYS);
        expect(mgr.body).toMatchObject({ id: OP.sched, organizationId: ORG, participants: [], limitingMarkers: [], log: [], commsPlan: [] });
        expect((mgr.body as { alliedOrgs: unknown[] }).alliedOrgs).toHaveLength(1);
        expect(JSON.stringify(mgr.body)).not.toMatch(/Cmdr Vale|Ally Member|Take the outpost|SECRET|Staff only/);
        const pin = await read(8, { subset: 'operation_detail', id: OP.pin });
        expect(Object.keys(pin.body as object).sort()).toEqual([...STUB_KEYS, 'invitation'].sort());
        expect(pin.body).toMatchObject({ id: OP.pin, invitation: 'pending' });
        const member = await read(9, { subset: 'operation_detail', id: OP.sched });
        expect(member.statusCode).toBe(200);
        expect(member.body ?? null).toBeNull();
    });

    it("an ACCEPTED ally's member still reads the whole operation (no regression)", async () => {
        const full = byId(await list(10), OP.sched) as Record<string, unknown>;
        expect(full?.description).toBe('Take the outpost.');
        expect((full.participants as unknown[]).length).toBe(2);
        expect(full.joinCode).toBeUndefined();
    });
});

// =============================================================================
// 1b. A pending invite that outlived its term
// =============================================================================
// A link the end's withdrawal never saw (a v15 dissolve, a missed best-effort delete, an invite racing the end) is
// a dead offer: the list and the by-id read serve it only while the host and the invitee hold joint_ops in force
// both ways (assertJointOpsTerm's line). Each end is applied to the rows directly, so no writer withdraws the link.
describe('1b. a pending invite whose host no longer runs joint ops with the invitee is not served', () => {
    const THIRD = 'dddddddd-0000-4000-8000-000000000004';
    const THIRD_PAIR = 'cdcd0000-0000-4000-8000-0000000000cd';
    const THIRD_OP = '10000000-0000-4000-8000-00000000000b';
    const pairRow = () => h.fake.tables.org_alliances.find((p) => p.id === INVITE_PAIR) as Row;
    const termOf = (id: string) => h.fake.tables.alliance_terms.find((t) => t.id === id) as Row;
    const ENDS: ReadonlyArray<readonly [string, () => void]> = [
        ['a stale link with no alliance or term behind it (a v15 dissolve)', () => {
            h.fake.tables.org_alliances = h.fake.tables.org_alliances.filter((p) => p.id !== INVITE_PAIR);
            h.fake.tables.alliance_terms = h.fake.tables.alliance_terms.filter((t) => t.alliance_id !== INVITE_PAIR);
        }],
        ['the alliance was dissolved', () => { pairRow().status = 'Dissolved'; }],
        ['the pair was reclassified Neutral', () => { pairRow().type = 'Neutral'; }],
        ['the pair was reclassified Rival', () => { pairRow().type = 'Rivalry'; }],
        ['the host dropped its half', () => { termOf('term-host').state = 'dropped'; }],
        ['the invitee dropped its half', () => { termOf('term-invitee').state = 'dropped'; }],
    ];
    const detail = async (userId: number, id: string) => {
        const r = await read(userId, { subset: 'operation_detail', id });
        return { status: r.statusCode, body: r.body ?? null };
    };

    // The invitee also runs joint ops with a third org that has an invite pending to it, so the partner set is never
    // empty after the end: the host filter itself, not an empty set, is what drops the stale card.
    beforeEach(() => {
        h.fake.tables.org_alliances.push({ id: THIRD_PAIR, org_a_id: INVITEE, org_b_id: THIRD, type: 'Alliance', status: 'Active' });
        h.fake.tables.alliance_terms.push(
            { id: 'term-third', organization_id: THIRD, partner_org_id: INVITEE, alliance_id: THIRD_PAIR, kind: 'joint_ops', state: 'in_force' },
            { id: 'term-invitee-third', organization_id: INVITEE, partner_org_id: THIRD, alliance_id: THIRD_PAIR, kind: 'joint_ops', state: 'in_force' },
        );
        const thirdLink = link(6, THIRD_OP, INVITEE, false);
        h.fake.tables.operations.push(opRow(THIRD_OP, { organization_id: THIRD, is_joint: true, allied_orgs: [thirdLink] }));
        h.fake.tables.operation_allied_orgs.push(thirdLink);
    });

    it.each(ENDS)('%s: the list omits the invite (the card and the PIN stub), the live third-org invite stays', async (_w, end) => {
        expect((await list(8)).map((o) => o.id).sort()).toEqual([OP.sched, OP.pin, THIRD_OP].sort());
        end();
        const ops = await list(8);
        expect(ops.map((o) => o.id)).toEqual([THIRD_OP]);
        expect(JSON.stringify(ops)).not.toMatch(/Op 01|Op 02|X1|"organizationId":"aaaaaaaa/);
        // A read never writes: the stale links are still there, still pending.
        expect(h.fake.tables.operation_allied_orgs.filter((l) => l.organization_id === INVITEE && l.accepted === false)).toHaveLength(5);
    });

    it.each(ENDS)('%s: the by-id read answers exactly as for an op they never had', async (_w, end) => {
        expect((await detail(8, OP.sched)).body).toMatchObject({ id: OP.sched, organizationId: ORG });
        end();
        // OP.marked is the host's op with no link to the invitee: the stranger's answer.
        const stranger = await detail(8, OP.marked);
        expect(stranger).toEqual({ status: 200, body: null });
        expect(await detail(8, OP.sched)).toEqual(stranger);
        expect(await detail(8, OP.pin)).toEqual(stranger);
        expect((await detail(8, THIRD_OP)).body).toMatchObject({ id: THIRD_OP, organizationId: THIRD });
    });

    it.each(ENDS)("%s: the host's own reads, and an op the invitee had joined, are unchanged", async (_w, end) => {
        // The invitee accepted the scheduled op before the end (a joined op runs to its close).
        for (const l of [...h.fake.tables.operation_allied_orgs, ...(op(OP.sched).allied_orgs as Row[])]) {
            if (l.id === 2) l.accepted = true;
        }
        // createdAt is stamped at read time where the fake's rows carry none: left out of the comparison.
        const snapshot = async () => JSON.parse(JSON.stringify({
            host: await list(1),
            hostDetail: await detail(1, OP.sched),
            joined: byId(await list(9), OP.sched),
            joinedDetail: await detail(9, OP.sched),
        }, (k, v) => (k === 'createdAt' ? undefined : v)));
        const before = await snapshot();
        expect(before.joined?.description).toBe('Take the outpost.');
        expect(before.host.map((o: Record<string, unknown>) => o.id)).toContain(OP.sched);
        end();
        expect(await snapshot()).toEqual(before);
    });
});

// =============================================================================
// 2. Who can be seated or granted
// =============================================================================
describe('2. who can be seated or granted — the op gate\'s own verdict', () => {
    const CANT_OPEN_SEAT = "They can't open operations, so they couldn't see their seat.";
    const CANT_SEE_SEAT = "They can't open this operation, so they couldn't see their seat.";
    const CANT_SEE_RUN = "They can't open this operation, so they couldn't run it.";
    const holds = (opId: string, userId: number) => (h.fake.tables.operation_slot_assignments ?? []).some((a) => a.operation_id === opId && a.user_id === userId && a.status === 'assigned');

    it('assign_slot refuses a Client (by role id, whatever the role holds): nothing written, nobody told', async () => {
        const res = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: 502, targetUserId: 5 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_MEMBER', message: CANT_OPEN_SEAT });
        expect(h.fake.rpcs).toEqual([]);
        expect(h.notifies).toEqual([]);
    });

    it('assign_slot refuses a member who cannot open operations', async () => {
        const res = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: 502, targetUserId: 3 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_MEMBER', message: CANT_OPEN_SEAT });
        expect(holds(OP.sched, 3)).toBe(false);
    });

    it('assign_slot refuses a member below the operation\'s clearance, or without its marker; seats one who has them', async () => {
        const low = await as(1, 'operation:assign_slot', { operationId: OP.classified, slotId: 521, targetUserId: 2 });
        expect(low.statusCode).toBe(409);
        expect(low.body).toMatchObject({ code: 'SEAT_MEMBER', message: CANT_SEE_SEAT });
        const unmarked = await as(1, 'operation:assign_slot', { operationId: OP.marked, slotId: 531, targetUserId: 2 });
        expect(unmarked.body).toMatchObject({ code: 'SEAT_MEMBER', message: CANT_SEE_SEAT });
        expect(holds(OP.classified, 2) || holds(OP.marked, 2)).toBe(false);
        const ok = await as(1, 'operation:assign_slot', { operationId: OP.classified, slotId: 521, targetUserId: 7 });
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(holds(OP.classified, 7)).toBe(true);
    });

    it('a PIN operation: a member off its roster is seated (the seat puts them on it); an accepted ally\'s member too, by their key', async () => {
        const pin = await as(1, 'operation:assign_slot', { operationId: OP.pin, slotId: 511, targetUserId: 2 });
        expect(pin.statusCode, JSON.stringify(pin.body)).toBe(200);
        // Another org's member is named only by their guest key, never by a raw id.
        const raw = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: 502, targetUserId: 10 });
        expect(raw.body?.message).toBe(NOT_NAMED_HERE_WORDS);
        expect(holds(OP.sched, 10)).toBe(false);
        const ally = await as(1, 'operation:assign_slot', { operationId: OP.sched, slotId: 502, targetUserId: guestKeyOf(OP.sched, 10) });
        expect(ally.statusCode, JSON.stringify(ally.body)).toBe(200);
        expect(holds(OP.sched, 10)).toBe(true);
    });

    it('grant_run refuses a member who cannot see the operation, in words; grants one who can', async () => {
        const res = await as(1, 'operation:grant_run', { operationId: OP.classified, targetUserId: 2 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'RUN_GRANT_TARGET', message: CANT_SEE_RUN });
        expect(grantsOn(OP.classified)).toEqual([]);
        expect(h.notifies).toEqual([]);
        const ok = await as(1, 'operation:grant_run', { operationId: OP.classified, targetUserId: 7 });
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(grantsOn(OP.classified).map((g) => g.user_id)).toEqual([7]);
    });

    it("create's deputies: one who cannot see the operation refuses the whole create — no draft is left", async () => {
        const before = h.fake.tables.operations.length;
        const res = await as(1, 'operation:create', { name: 'OP BLACKOUT', type: 'PvE', description: 'Quiet.', clearanceLevel: 3, deputies: [2] });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'RUN_GRANT_TARGET', message: CANT_SEE_RUN });
        expect(h.fake.tables.operations.length).toBe(before);
        // Refused BEFORE anything is written (not written and taken back): no draft ever existed.
        expect(h.fake.calls.some((c) => c.table === 'operations' && c.verb === 'insert')).toBe(false);
        expect(h.fake.tables.operation_grants).toHaveLength(1);
        const ok = await as(1, 'operation:create', { name: 'OP BLACKOUT', type: 'PvE', description: 'Quiet.', clearanceLevel: 3, deputies: [7] });
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(h.fake.tables.operations.length).toBe(before + 1);
    });

    it("create's deputy cap is refused in words (RUN_GRANT_FULL), before anything is written", async () => {
        const before = h.fake.tables.operations.length;
        const res = await as(1, 'operation:create', { name: 'OP CROWD', type: 'PvE', description: 'x', deputies: [2, 6, 7, 11, 12, 13] });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'RUN_GRANT_FULL', message: 'An operation has 5 deputies at most.' });
        expect(h.fake.tables.operations.length).toBe(before);
    });

    it('the seat and deputy picker read lists only who could be chosen (the staff)', async () => {
        const res = await as(1, 'operation:get_eligible_members', { operationId: OP.classified });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body?.data).toEqual({ seat: [1, 7], deputy: [1, 7], saturated: false });
        const marked = await as(1, 'operation:get_eligible_members', { operationId: OP.marked });
        expect(marked.body?.data).toEqual({ seat: [1, 7], deputy: [1, 7], saturated: false });
    });

    it('…an open operation lists every member who can open operations, and its accepted allies on the roster; never a Client', async () => {
        const res = await as(1, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(res.body?.data).toEqual({ seat: [1, 2, 6, 7, guestKeyOf(OP.sched, 10), 11, 12, 13, 14, 15], deputy: [1, 2, 6, 7, 11, 12, 13, 14, 15], saturated: false });
    });

    it('…a deputy is sent the seats only; a member who is neither is refused', async () => {
        const deputy = await as(6, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(deputy.statusCode, JSON.stringify(deputy.body)).toBe(200);
        expect(Object.keys(deputy.body?.data as object).sort()).toEqual(['saturated', 'seat']);
        const member = await as(2, 'operation:get_eligible_members', { operationId: OP.sched });
        expect(member.statusCode).toBe(500);
        expect(member.body?.message).toBe("You can't change that on this operation.");
    });

    it("the create page's deputy picker lists the members who can open operations (never a Client), not the caller", async () => {
        const res = await as(1, 'operation:get_eligible_deputies', {});
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body?.data).toEqual({ deputy: [2, 6, 7, 11, 12, 13, 14, 15], saturated: false });
        expect(fullPermissionMap['operation:get_eligible_deputies']).toBe('operations:create');
        expect((await as(2, 'operation:get_eligible_deputies', {})).statusCode).toBe(403);
    });
});

// =============================================================================
// 3. The five-deputy cap under concurrent grants
// =============================================================================
describe('3. the five-deputy cap holds when grants race', () => {
    it('four deputies and three concurrent grants end with at most five, and every refusal is the cap in words', async () => {
        h.fake.tables.operation_grants = [11, 12, 13].map((uid, i) => ({ id: 10 + i, organization_id: ORG, operation_id: OP.sched, user_id: uid, scope: 'run' }))
            .concat([{ id: 1, organization_id: ORG, operation_id: OP.sched, user_id: 6, scope: 'run' }]);
        const grant = operationActions['operation:grant_run'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
        // The handler under its own caller each (the dispatcher's session global would be shared between
        // in-flight requests in this harness); the write guard and the writers are the real ones.
        const call = (target: number) => grant({ operationId: OP.sched, targetUserId: target, userId: 1, organizationId: ORG, user: h.users[1] })
            .then(() => 'ok', (e: Error) => e.message);
        const results = await Promise.all([call(14), call(15), call(2)]);
        expect(grantsOn(OP.sched).length).toBeLessThanOrEqual(5);
        for (const r of results) expect(['ok', 'An operation has 5 deputies at most.']).toContain(r);
        expect(grantsOn(OP.sched).length).toBe(4 + results.filter((r) => r === 'ok').length);
    });
});

// =============================================================================
// 4. operation:create is all-or-nothing
// =============================================================================
describe('4. operation:create is all-or-nothing', () => {
    const base = { name: 'OP LANTERN', type: 'PvE', description: 'Sweep.' };

    it('a stale template ship is refused in words before anything is written, and a retry makes one draft', async () => {
        const before = h.fake.tables.operations.length;
        const res = await as(1, 'operation:create', { ...base, elements: [{ label: 'Nightjar', shipId: 999, seats: [{ label: 'Pilot' }] }] });
        expect(res.statusCode).toBe(409);
        expect(res.body?.code).toBe('OP_ELEMENT_SHIP');
        expect(res.body?.message).toBe('Nightjar names a ship model that is no longer in the catalogue.');
        expect(h.fake.tables.operations.length).toBe(before);
        expect(h.fake.calls.some((c) => c.table === 'operations' && c.verb === 'insert')).toBe(false);
        const retry = await as(1, 'operation:create', { ...base, elements: [{ label: 'Nightjar', shipId: 77, seats: [{ label: 'Pilot' }] }] });
        expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
        expect(h.fake.tables.operations.length).toBe(before + 1);
        const id = String((retry.body?.data as { id: string }).id);
        expect(h.fake.tables.operation_ship_slots.filter((s) => s.operation_id === id).map((s) => s.label)).toEqual(['Nightjar', 'Pilot']);
    });

    it('an element write that fails takes the draft away with it (nothing half-made is left)', async () => {
        const before = h.fake.tables.operations.length;
        h.fake.faults['operation_ship_slots:insert'] = { code: 'XX000', message: 'disk full' };
        const res = await as(1, 'operation:create', { ...base, elements: [{ label: 'Nightjar', seats: [] }] });
        expect(res.statusCode).toBe(500);
        // The draft row is gone (its children go with it in Postgres: ON DELETE CASCADE, which
        // deleteOperation relies on too — this row store does not model cascades).
        expect(h.fake.tables.operations.length).toBe(before);
        expect(h.fake.calls.some((c) => c.table === 'operations' && c.verb === 'delete'
            && c.filters.some((f) => f.col === 'status' && f.val === 'Planning'))).toBe(true);
    });

    it('a deputy grant that fails takes the draft and its elements away too', async () => {
        const before = h.fake.tables.operations.length;
        h.fake.faults['operation_grants:upsert'] = { code: 'XX000', message: 'disk full' };
        const res = await as(1, 'operation:create', { ...base, elements: [{ label: 'Nightjar', seats: [] }], deputies: [2] });
        expect(res.statusCode).toBe(500);
        expect(h.fake.tables.operations.length).toBe(before);
    });
});

describe('5. operation:update rebuilds the comms plan from the allowlist', () => {
    it('text stripped, a bad link dropped, unknown keys gone', async () => {
        const res = await as(1, 'operation:update', { operationId: OP.sched, updates: { commsPlan: [{ label: '<b>MED</b>-NET', provider: 'op_radio', url: 'javascript:alert(1)', injected: 'x' }] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(op(OP.sched).comms_plan).toEqual([{ label: 'MED-NET', provider: 'op_radio' }]);
    });
    it('a carrier the app does not know is refused and nothing is written', async () => {
        const res = await as(1, 'operation:update', { operationId: OP.sched, updates: { commsPlan: [{ label: 'X', provider: 'carrier_pigeon' }] } });
        expect(res.body?.message).toBe('Comms net #1 has a carrier this app does not know.');
        expect(op(OP.sched).comms_plan).toEqual([{ id: 'n1', label: 'Command' }]);
    });
});

describe('6. "Could not tell" is said, never drawn as empty or guessed', () => {
    it('a contribution list that could not be read is flagged on the detail (never an empty debrief)', async () => {
        h.fake.faults['operation_aar_entries:select'] = { code: 'XX000', message: 'timeout' };
        const res = await as(1, 'operation:get_details', { operationId: OP.done });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect((res.body?.data as Record<string, unknown>).aarEntriesUnavailable).toBe(true);
    });
    it('…and a read that worked carries no flag', async () => {
        const res = await as(1, 'operation:get_details', { operationId: OP.done });
        expect((res.body?.data as Record<string, unknown>).aarEntriesUnavailable).toBeUndefined();
    });
    it('a close whose debrief window could not be read is refused in words; the operation stays live, nothing stamped', async () => {
        h.fake.faults['settings:select'] = { code: 'XX000', message: 'timeout' };
        const res = await as(1, 'operation:update_status', { operationId: OP.active, status: 'Concluded' });
        expect(res.statusCode).toBe(409);
        expect(res.body?.code).toBe('OP_WINDOW_UNREAD');
        expect(op(OP.active)).toMatchObject({ status: 'Active', debrief_locks_at: null, active_end_time: null });
    });
});

describe('8. operation:toggle_payout_paid is retired', () => {
    it('gone from the map, the handlers and the rules; the dispatcher answers 400', async () => {
        expect(RETIRED_OPERATION_ACTIONS).toContain('operation:toggle_payout_paid');
        expect(fullPermissionMap['operation:toggle_payout_paid']).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(operationActions, 'operation:toggle_payout_paid')).toBe(false);
        h.fake.tables.operation_participants.push(participant(OP.active, 2));
        const res = await as(1, 'operation:toggle_payout_paid', { operationId: OP.active, targetUserId: 2, paid: true });
        expect(res.statusCode).toBe(400);
        expect(h.fake.tables.operation_participants.find((p) => p.operation_id === OP.active && p.user_id === 2)?.payout_paid_at ?? null).toBeNull();
    });
});

describe('8b. the paid mark by hand: operation:set_payout_paid, only while Finances is off', () => {
    const row = (u: number) => h.fake.tables.operation_participants.find((p) => p.operation_id === OP.done && p.user_id === u) as Row | undefined;
    const financesOff = () => { h.fake.tables.organizations = [{ id: ORG, features: { finances: { enabled: false } } }]; };
    beforeEach(() => {
        financesOff();
        Object.assign(op(OP.done), { tracks_uec: true, total_uec: 9000 });
        h.fake.tables.operation_participants.push(participant(OP.done, 1), participant(OP.done, 2), participant(OP.done, 10));
    });
    const mark = (by: number, target: unknown, paid: unknown, opId = OP.done) => as(by, 'operation:set_payout_paid', { operationId: opId, targetUserId: target, paid });

    it('mapped on operations:manage; the old name stays retired', () => {
        expect(fullPermissionMap['operation:set_payout_paid']).toBe('operations:manage');
        expect(RETIRED_OPERATION_ACTIONS).not.toContain('operation:set_payout_paid');
        expect(RETIRED_OPERATION_ACTIONS).toContain('operation:toggle_payout_paid');
    });
    it('host staff mark a member paid on a Concluded operation, and take it back: a stamp, no ledger row', async () => {
        const res = await mark(1, 2, true);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(row(2)).toMatchObject({ payout_paid_by: 1 });
        expect(typeof row(2)?.payout_paid_at).toBe('string');
        expect(h.fake.tables.treasury_ledger_entries ?? []).toHaveLength(0);
        const back = await mark(1, 2, false);
        expect(back.statusCode, JSON.stringify(back.body)).toBe(200);
        expect(row(2)).toMatchObject({ payout_paid_at: null, payout_paid_by: null });
    });
    it('a line already marked keeps its first stamp', async () => {
        Object.assign(row(2) as Row, { payout_paid_at: '2026-11-01T10:00:00.000Z', payout_paid_by: 6 });
        const res = await mark(1, 2, true);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(row(2)).toMatchObject({ payout_paid_at: '2026-11-01T10:00:00.000Z', payout_paid_by: 6 });
    });
    it('after the debrief lock too', async () => {
        op(OP.done).debrief_locks_at = iso(-1);
        const res = await mark(1, 2, true);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(row(2)?.payout_paid_by).toBe(1);
    });
    it('refused in words while Finances is on: the desk marks paid then', async () => {
        h.fake.tables.organizations = [{ id: ORG, features: { finances: { enabled: true } } }];
        const res = await mark(1, 2, true);
        expect(res.statusCode).toBe(409);
        expect(res.body?.error ?? res.body?.message).toBe(PAYOUT_PAID_WORDS.financesOn);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
    it('refused on a settled operation', async () => {
        op(OP.done).settled_at = iso(-1);
        const res = await mark(1, 2, true);
        expect(res.statusCode).toBe(409);
        expect(res.body?.error ?? res.body?.message).toBe(OPERATION_SETTLED_MESSAGE);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
    it('Refused before the operation has concluded (Scheduled, Active), nothing written', async () => {
        for (const status of ['Scheduled', 'Active']) {
            op(OP.done).status = status;
            const res = await mark(1, 2, true);
            expect(res.statusCode, status).toBe(409);
            expect(res.body?.error ?? res.body?.message).toBe(PAYOUT_PAID_WORDS.notConcluded);
            expect(row(2)?.payout_paid_at ?? null).toBeNull();
        }
        Object.assign(row(2) as Row, { payout_paid_at: '2026-11-01T10:00:00.000Z', payout_paid_by: 6 });
        const clear = await mark(1, 2, false);
        expect(clear.statusCode).toBe(409);
        expect(row(2)).toMatchObject({ payout_paid_at: '2026-11-01T10:00:00.000Z', payout_paid_by: 6 });
    });
    it('A paid flag that is not a yes or no is 400 in words, never a server fault', async () => {
        const flag = await mark(1, 2, 'yes');
        expect(flag.statusCode).toBe(400);
        expect(flag.body?.error ?? flag.body?.message).toBe(PAYOUT_PAID_WORDS.paidFlag);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
    it('a Finances switch that cannot be read is 503 in words, nothing written', async () => {
        h.fake.tables.organizations = [];
        const res = await mark(1, 2, true);
        expect(res.statusCode).toBe(503);
        expect(res.body?.error ?? res.body?.message).toBe(PAYOUT_PAID_WORDS.unread);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
    it('refused on an operation that tracks no aUEC', async () => {
        op(OP.done).tracks_uec = false;
        const res = await mark(1, 2, true);
        expect(res.statusCode).toBe(409);
        expect(res.body?.error ?? res.body?.message).toBe(UNTRACKED_MONEY_WORDS);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
    it('refused for someone not on the roster', async () => {
        const res = await mark(1, 11, true);
        expect(res.statusCode).toBe(409);
        expect(res.body?.error ?? res.body?.message).toBe(PAYOUT_PAID_WORDS.notOnRoster);
    });
    it('refused for an allied guest, named by their key', async () => {
        const res = await mark(1, guestKeyOf(OP.done, 10), true);
        expect(res.statusCode).toBe(409);
        expect(res.body?.error ?? res.body?.message).toBe(PAYOUT_PAID_WORDS.guest);
        expect(row(10)?.payout_paid_at ?? null).toBeNull();
    });
    it('a member without operations:manage is refused, nothing written', async () => {
        const res = await mark(2, 2, true);
        expect(res.statusCode).toBe(403);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
    it("another org's officer reaches nothing of the host's operation", async () => {
        const res = await mark(8, 2, true);
        expect(res.statusCode).not.toBe(200);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
    });
});

// =============================================================================
// 7. The debrief's truth for an operation live across the upgrade
// =============================================================================
describe('7. the debrief never claims "nobody sat" when the seat log cannot vouch', () => {
    const hold = (opId: string, slot: number, userId: number): Row => ({ id: 9000 + userId + slot, operation_id: opId, slot_id: slot, user_id: userId, status: 'assigned', assigned_by: userId });
    const claim = (opId: string, slot: number, userId: number, at: string): Row => ({ id: 8000 + userId + slot, organization_id: ORG, operation_id: opId, slot_id: slot, user_id: userId, kind: 'claim', actor_id: userId, created_at: at });
    const close = async (opId: string) => {
        const res = await as(1, 'operation:update_status', { operationId: opId, status: 'Concluded' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    };
    const mark = (opId: string, u: number) => h.fake.tables.operation_participants.find((r) => r.operation_id === opId && r.user_id === u)?.attendance_status;
    const debriefOf = async (opId: string) => ((await as(1, 'operation:get_details', { operationId: opId })).body?.data as { debrief: { logged: boolean } }).debrief;

    it('held seats beside an empty log (live across the upgrade): the pre-write keeps to the run, nobody is marked, `logged` is false', async () => {
        h.fake.tables.operation_slot_assignments.push(hold(OP.upgrade, 551, 2), hold(OP.upgrade, 551, 6));
        h.fake.tables.operation_participants.push(participant(OP.upgrade, 2), participant(OP.upgrade, 6));
        await close(OP.upgrade);
        const written = String(op(OP.upgrade).aar_summary);
        expect(written).toMatch(/^The operation ran for 2h\.?/);
        expect(written).not.toMatch(/took a seat|never took a seat/i);
        expect([mark(OP.upgrade, 2), mark(OP.upgrade, 6)]).toEqual(['Registered', 'Registered']);
        expect((await debriefOf(OP.upgrade)).logged).toBe(false);
    });

    it('…and the AI is never handed "nobody took a seat" as a fact', async () => {
        h.fake.tables.operation_slot_assignments.push(hold(OP.upgrade, 551, 2));
        h.fake.tables.operation_participants.push(participant(OP.upgrade, 2));
        await close(OP.upgrade);
        const res = await as(1, 'operation:generate_aar_summary', { operationId: OP.upgrade });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const facts = String(h.aiInputs[0]?.facts);
        expect(facts).not.toMatch(/Nobody took a seat|never took a seat/);
        expect(facts).toMatch(/^The operation ran for 2h\./);
        expect(facts).toContain("Seats weren't logged before v16.");
    });

    it('a log that saw some seats but not a hold taken before it (015) does not vouch: `logged` is false', async () => {
        const goLive = String(op(OP.partial).active_start_time);
        h.fake.tables.operation_slot_assignments.push(hold(OP.partial, 561, 2), hold(OP.partial, 561, 6));
        h.fake.tables.operation_seat_events.push(claim(OP.partial, 561, 6, new Date(Date.parse(goLive) + 20 * MIN).toISOString()));
        h.fake.tables.operation_participants.push(participant(OP.partial, 2), participant(OP.partial, 6));
        await close(OP.partial);
        expect((await debriefOf(OP.partial)).logged).toBe(false);
        expect(String(op(OP.partial).aar_summary)).not.toMatch(/took a seat/);
    });

    it('a log that saw every seat still writes its facts (no over-correction)', async () => {
        const goLive = String(op(OP.logged).active_start_time);
        h.fake.tables.operation_slot_assignments.push(hold(OP.logged, 571, 2));
        h.fake.tables.operation_seat_events.push(claim(OP.logged, 571, 2, goLive));
        h.fake.tables.operation_participants.push(participant(OP.logged, 2), participant(OP.logged, 6));
        await close(OP.logged);
        expect(String(op(OP.logged).aar_summary)).toMatch(/1 member took a seat\. 1 member on the roster never took a seat\./);
        expect([mark(OP.logged, 2), mark(OP.logged, 6)]).toEqual(['Attended', 'Registered']);
        expect((await debriefOf(OP.logged)).logged).toBe(true);
    });
});

// =============================================================================
// 9. Reopen: the closed gap is not seat time
// =============================================================================
describe('8c. a move of what is owed takes the paid marks set by hand', () => {
    const row = (u: number) => h.fake.tables.operation_participants.find((p) => p.operation_id === OP.done && p.user_id === u) as Row | undefined;
    const bump = (col: string): RpcHandler => (args, fake) => {
        const o = fake.tables.operations.find((x) => x.id === args.op_id) as Row;
        o[col] = Number(o[col] ?? 0) + Number(args.amount_to_add);
        return { data: null, error: null };
    };
    const MONEY_RPC: Record<string, RpcHandler> = {
        ...SEAT_RPC,
        add_uec_to_operation: bump('total_uec'),
        add_cost_to_operation: bump('total_costs'),
        operation_set_payout_shares: (args, fake) => {
            for (const sh of args.p_shares as Array<{ user_id: number; share: number }>) {
                const p = fake.tables.operation_participants.find((x) => x.operation_id === args.p_operation && x.user_id === sh.user_id);
                if (p) p.payout_share_percent = sh.share;
            }
            return { data: null, error: null };
        },
    };
    const markLines = (o: string = OP.done) => (h.fake.tables.operation_log_entries ?? [])
        .filter((l) => l.operation_id === o && String(l.log_entry).includes('marked paid by hand'))
        .map((l) => l.log_entry);
    /** Members 1 and 2, the two marked in beforeEach, as the line names them (by member id). */
    const BOTH = ['Cmdr Vale', 'Member Ash'];
    const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
    const mark = async (u: number, paid: boolean) => {
        const res = await as(1, 'operation:set_payout_paid', { operationId: OP.done, targetUserId: u, paid });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    };
    beforeEach(async () => {
        h.fake = makeM02Fake(seed(), { rpc: MONEY_RPC });
        h.fake.tables.organizations = [{ id: ORG, features: { finances: { enabled: false } } }];
        Object.assign(op(OP.done), { tracks_uec: true, total_uec: 10000 });
        h.fake.tables.operation_participants.push(participant(OP.done, 1), participant(OP.done, 2), participant(OP.done, 11));
        await mark(1, true);
        await mark(2, true);
        expect(row(2)?.payout_paid_by).toBe(1);
    });

    const moves: Array<[PayoutMove, string, Record<string, unknown>]> = [
        ['take', 'operation:add_uec', { amount: 10000, reason: 'Late haul' }],
        ['cost', 'operation:add_cost', { amount: 500, category: 'fuel' }],
        ['split', 'operation:set_payout_mode', { mode: 'custom' }],
        ['shares', 'operation:set_payout_splits', { splits: [{ userId: 1, percent: 50 }, { userId: 2, percent: 25 }, { userId: 11, percent: 25 }] }],
        ['roster', 'operation:add_participant', { targetUserId: 12 }],
        ['roster', 'operation:leave', { targetUserId: 11 }],
        ['reopen', 'operation:update_status', { status: 'Active' }],
    ];
    for (const [move, action, extra] of moves) {
        it(`${action} (${move}) takes every mark on the operation, both columns, with one line naming whose`, async () => {
            const res = await as(1, action, { operationId: OP.done, ...extra });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            for (const u of [1, 2]) expect(row(u)).toMatchObject({ payout_paid_at: null, payout_paid_by: null });
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, move)]);
            expect(markLines()[0]).toContain('Cmdr Vale and Member Ash are no longer marked paid by hand');
        });
    }

    // The marks go BEFORE the amount write, so a failed read or clear writes nothing and the retry is safe.
    const amounts: Array<[string, Record<string, unknown>, string, number]> = [
        ['operation:add_uec', { amount: 10000, reason: 'Late haul' }, 'total_uec', 20000],
        ['operation:add_cost', { amount: 500, category: 'fuel' }, 'total_costs', 500],
    ];
    for (const [action, extra, col, once] of amounts) {
        it(`${action}: a failed clear writes nothing; the retry records it once`, async () => {
            h.fake.faults['operation_participants:update'] = TIMEOUT;
            const first = await as(1, action, { operationId: OP.done, ...extra });
            expect(first.statusCode).not.toBe(200);
            expect(Number(op(OP.done)[col] ?? 0)).toBe(col === 'total_uec' ? 10000 : 0);
            for (const u of [1, 2]) expect(typeof row(u)?.payout_paid_at, `member ${u}`).toBe('string');
            expect(markLines()).toEqual([]);
            delete h.fake.faults['operation_participants:update'];
            const retry = await as(1, action, { operationId: OP.done, ...extra });
            expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
            expect(Number(op(OP.done)[col])).toBe(once);
            expect(markLines()).toHaveLength(1);
        });

        it(`${action}: a log line that fails after the money landed still answers success, so nobody retries it twice`, async () => {
            h.fake.faults['operation_log_entries:insert'] = TIMEOUT;
            const res = await as(1, action, { operationId: OP.done, ...extra });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(Number(op(OP.done)[col])).toBe(once);
            for (const u of [1, 2]) expect(row(u)?.payout_paid_at ?? null).toBeNull();
        });
    }

    it('a write that fails after the clear: the marks are taken (the safe side) and the line says the change did not save', async () => {
        h.fake.faults['rpc:add_uec_to_operation'] = TIMEOUT;
        const res = await as(1, 'operation:add_uec', { operationId: OP.done, amount: 10000, reason: 'Late haul' });
        expect(res.statusCode).not.toBe(200);
        expect(op(OP.done).total_uec).toBe(10000);
        for (const u of [1, 2]) expect(row(u)?.payout_paid_at ?? null).toBeNull();
        expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'take', false)]);
    });

    // A roster move takes the marks BEFORE its write, as every other move does.
    const rosterMoves: Array<[string, Record<string, unknown>, string]> = [
        ['operation:add_participant', { targetUserId: 12 }, 'operation_participants:upsert'],
        ['operation:leave', { targetUserId: 11 }, 'operation_participants:delete'],
    ];
    for (const [action, extra, write] of rosterMoves) {
        it(`${action}: a failed clear moves nobody; a write that fails after the clear says it did not save`, async () => {
            const roster = () => h.fake.tables.operation_participants.filter((p) => p.operation_id === OP.done).map((p) => p.user_id).sort();
            const was = roster();
            h.fake.faults['operation_participants:update'] = TIMEOUT;
            expect((await as(1, action, { operationId: OP.done, ...extra })).statusCode).not.toBe(200);
            expect(roster()).toEqual(was);
            for (const u of [1, 2]) expect(typeof row(u)?.payout_paid_at, `member ${u}`).toBe('string');
            expect(markLines()).toEqual([]);
            delete h.fake.faults['operation_participants:update'];
            h.fake.faults[write] = TIMEOUT;
            expect((await as(1, action, { operationId: OP.done, ...extra })).statusCode).not.toBe(200);
            expect(roster()).toEqual(was);
            for (const u of [1, 2]) expect(row(u)?.payout_paid_at ?? null).toBeNull();
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'roster', false)]);
        });
    }

    // A roster call that changes nothing moves no payout, so it takes no mark.
    it('a roster call that changes nothing keeps the hand marks: re-adding a member on the roster, removing one off it', async () => {
        const eleven = h.fake.tables.operation_participants.find((p) => p.operation_id === OP.done && p.user_id === 11) as Row;
        eleven.attendance_status = 'Attended';
        const readd = await as(1, 'operation:add_participant', { operationId: OP.done, targetUserId: 11 });
        expect(readd.statusCode, JSON.stringify(readd.body)).toBe(200);
        expect(eleven.attendance_status).toBe('Attended');
        const off = await as(1, 'operation:leave', { operationId: OP.done, targetUserId: 12 });
        expect(off.statusCode, JSON.stringify(off.body)).toBe(200);
        for (const u of [1, 2]) expect(row(u)).toMatchObject({ payout_paid_by: 1 });
        for (const u of [1, 2]) expect(typeof row(u)?.payout_paid_at, `member ${u}`).toBe('string');
        expect(markLines()).toEqual([]);
        expect(h.fake.tables.operation_participants.filter((p) => p.operation_id === OP.done).map((p) => p.user_id).sort()).toEqual([1, 11, 2]);
    });

    // Past the debrief lock a money operation's roster is final, and its split with it.
    it('operation:leave by staff past the debrief lock of a money operation: refused in the words add_participant gets; roster and marks stand', async () => {
        op(OP.done).debrief_locks_at = iso(-1);
        const res = await as(1, 'operation:leave', { operationId: OP.done, targetUserId: 11 });
        const add = await as(1, 'operation:add_participant', { operationId: OP.done, targetUserId: 12 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'OP_DEBRIEF_LOCKED', message: (add.body as { message: string }).message });
        expect(h.fake.tables.operation_participants.some((p) => p.operation_id === OP.done && p.user_id === 11)).toBe(true);
        for (const u of [1, 2]) expect(typeof row(u)?.payout_paid_at, `member ${u}`).toBe('string');
        expect(markLines()).toEqual([]);
        // The lock nobody stamped is its end + 14 days, as for every other money move.
        Object.assign(op(OP.done), { debrief_locks_at: null, active_end_time: iso(-24 * 15) });
        expect((await as(1, 'operation:leave', { operationId: OP.done, targetUserId: 11 })).statusCode).toBe(409);
        // An operation that tracks no aUEC has no split to keep: its roster still moves.
        Object.assign(op(OP.done), { tracks_uec: false, debrief_locks_at: iso(-1) });
        const free = await as(1, 'operation:leave', { operationId: OP.done, targetUserId: 11 });
        expect(free.statusCode, JSON.stringify(free.body)).toBe(200);
    });

    it('a reopen whose clear fails stays Concluded with its marks; the retry reopens and takes them', async () => {
        h.fake.faults['operation_participants:update'] = TIMEOUT;
        const first = await as(1, 'operation:update_status', { operationId: OP.done, status: 'Active' });
        expect(first.statusCode).not.toBe(200);
        expect(op(OP.done).status).toBe('Concluded');
        for (const u of [1, 2]) expect(typeof row(u)?.payout_paid_at, `member ${u}`).toBe('string');
        delete h.fake.faults['operation_participants:update'];
        const retry = await as(1, 'operation:update_status', { operationId: OP.done, status: 'Active' });
        expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
        expect(op(OP.done).status).toBe('Active');
        expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'reopen')]);
    });

    it('the verify sequence: a take added after the mark leaves no line reading Paid, and a mark set again after it stands', async () => {
        const res = await as(1, 'operation:add_uec', { operationId: OP.done, amount: 10000, reason: 'Late haul' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(op(OP.done).total_uec).toBe(20000);
        expect(row(2)?.payout_paid_at ?? null).toBeNull();
        await mark(2, true);
        expect(row(2)?.payout_paid_by).toBe(1);
        expect(typeof row(2)?.payout_paid_at).toBe('string');
    });

    it('a move on an operation with no mark standing writes no line', async () => {
        await mark(1, false);
        await mark(2, false);
        const res = await as(1, 'operation:add_cost', { operationId: OP.done, amount: 500, category: 'fuel' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(markLines()).toEqual([]);
    });

    it("a settled operation's stamps are the desk's: a write that reaches it leaves them", async () => {
        op(OP.done).settled_at = iso(-1);
        const res = await as(1, 'operation:add_uec', { operationId: OP.done, amount: 10000, reason: 'Late haul' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(row(2)?.payout_paid_by).toBe(1);
        expect(typeof row(2)?.payout_paid_at).toBe('string');
        expect(markLines()).toEqual([]);
    });

    // An unsettled operation's split reads the org's operations settings live, so a save that moves the seat roles'
    // weights or the hull allowance moves what is owed there, and takes the marks as any other move does.
    describe('a save of the operations settings that moves the split (admin:update_operations_config)', () => {
        const HULL = [{ ship_id: 77, owner_id: 1, via: 'operation' }];
        const saveSettings = (payload: Record<string, unknown>) => {
            const perms = h.users[1].permissions as string[];
            if (!perms.includes('admin:config:features')) perms.push('admin:config:features');
            return as(1, 'admin:update_operations_config', payload);
        };
        const stored = () => (h.fake.tables.settings.find((r) => r.organization_id === ORG && r.key === 'operationsConfig')?.value ?? null) as Row | null;
        const marksStand = () => {
            for (const u of [1, 2]) expect(typeof row(u)?.payout_paid_at, `member ${u}`).toBe('string');
            expect(markLines()).toEqual([]);
        };

        it('the hull allowance moved on a split that recorded a hull at close: every mark taken, one line naming whose, by the saver, then saved', async () => {
            op(OP.done).closed_hulls = HULL;
            const res = await saveSettings({ hullAllowancePercent: 20 });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            for (const u of [1, 2]) expect(row(u)).toMatchObject({ payout_paid_at: null, payout_paid_by: null });
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'settings')]);
            expect((h.fake.tables.operation_log_entries.find((l) => String(l.log_entry).includes('marked paid by hand')) as Row).author_id).toBe(1);
            expect(stored()).toMatchObject({ hullAllowancePercent: 20 });
        });

        it("the seat roles' weights moved on a role split: every mark taken", async () => {
            op(OP.done).payout_mode = 'role';
            const res = await saveSettings({ seatRoles: [{ label: 'Pilot', tenths: 15 }] });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            for (const u of [1, 2]) expect(row(u)).toMatchObject({ payout_paid_at: null, payout_paid_by: null });
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'settings')]);
        });

        // A split is fixed when its debrief locks; a later save moves only the operations still before it.
        it('an operation past its debrief lock keeps its marks and its split: the save keeps what stood, for its basis', async () => {
            Object.assign(op(OP.done), { closed_hulls: HULL, debrief_locks_at: iso(-1) });
            h.fake.tables.settings.push({ organization_id: ORG, key: 'operationsConfig', value: { hullAllowancePercent: 5 } });
            const res = await saveSettings({ hullAllowancePercent: 20 });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            marksStand();
            const kept = stored() as Row;
            expect(kept).toMatchObject({ hullAllowancePercent: 20 });
            const changes = (kept.splitHistory as { since: unknown; changes: Row[] }).changes;
            expect(changes).toHaveLength(1);
            expect(changes[0]).toMatchObject({ seatRoles: [], hullAllowancePercent: 5 });
            // The locked operation reads the 5% that stood at its lock, the open one the 20% now (lib/db/splitBasis.ts).
            const { splitSettingsAtLock } = await import('../lib/db/splitBasis');
            expect(splitSettingsAtLock({ value: kept }, Date.parse(op(OP.done).debrief_locks_at as string))).toEqual({ seatRoles: [], percent: 5 });
            expect(splitSettingsAtLock({ value: kept }, Date.now() + HOUR)).toEqual({ seatRoles: [], percent: 20 });
        });

        it('a save whose settings write fails after the take: refused, and the line says the change did not save', async () => {
            op(OP.done).closed_hulls = HULL;
            h.fake.faults['settings:upsert'] = TIMEOUT;
            const res = await saveSettings({ hullAllowancePercent: 20 });
            expect(res.statusCode).not.toBe(200);
            expect(stored()).toBeNull();
            for (const u of [1, 2]) expect(row(u)?.payout_paid_at ?? null).toBeNull();
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'settings', false)]);
        });

        it('a Client holding admin:config:features (role drift) is refused the save by role id, and takes no mark', async () => {
            op(OP.done).closed_hulls = HULL;
            (h.users[5].permissions as string[]).push('admin:config:features');
            const res = await as(5, 'admin:update_operations_config', { hullAllowancePercent: 20 });
            expect(res.statusCode).toBe(403);
            expect(stored()).toBeNull();
            marksStand();
        });

        const still: Array<[string, () => void, Record<string, unknown>]> = [
            ['the debrief window alone', () => { op(OP.done).closed_hulls = HULL; }, { debriefLockDays: 7 }],
            ['the same allowance saved again', () => {
                op(OP.done).closed_hulls = HULL;
                h.fake.tables.settings.push({ organization_id: ORG, key: 'operationsConfig', value: { hullAllowancePercent: 20 } });
            }, { hullAllowancePercent: 20 }],
            ['the allowance on a split that recorded no hull', () => undefined, { hullAllowancePercent: 20 }],
            ['the debrief window alone, the stored seat roles out of shape (verify3 LOW 2)', () => {
                op(OP.done).closed_hulls = HULL;
                h.fake.tables.settings.push({ organization_id: ORG, key: 'operationsConfig', value: { seatRoles: 'garbage', hullAllowancePercent: 0 } });
            }, { debriefLockDays: 7 }],
            ['the allowance on an operation not yet concluded (nothing can be marked there)', () => {
                op(OP.done).closed_hulls = HULL;
                op(OP.done).status = 'Active';
            }, { hullAllowancePercent: 20 }],
            ['the seat roles on an equal split', () => undefined, { seatRoles: [{ label: 'Pilot', tenths: 15 }] }],
            ['the seat roles reordered on a role split', () => {
                op(OP.done).payout_mode = 'role';
                h.fake.tables.settings.push({ organization_id: ORG, key: 'operationsConfig', value: { seatRoles: [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 10 }] } });
            }, { seatRoles: [{ label: 'Gunner', tenths: 10 }, { label: 'Pilot', tenths: 15 }] }],
            ['the allowance on a custom split', () => { op(OP.done).closed_hulls = HULL; op(OP.done).payout_mode = 'custom'; }, { hullAllowancePercent: 20 }],
            ["the allowance on a settled operation (its stamps are the desk's)", () => { op(OP.done).closed_hulls = HULL; op(OP.done).settled_at = iso(-1); }, { hullAllowancePercent: 20 }],
        ];
        for (const [what, arrange, payload] of still) {
            it(`a save that moves nothing owed leaves the marks: ${what}`, async () => {
                arrange();
                const res = await saveSettings(payload);
                expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
                marksStand();
            });
        }

        for (const fault of ['operations:select', 'operation_participants:select', 'operation_participants:update']) {
            it(`a failed ${fault} refuses the save in words: nothing saved, the marks stand, no line, and the retry takes them`, async () => {
                op(OP.done).closed_hulls = HULL;
                h.fake.faults[fault] = TIMEOUT;
                const res = await saveSettings({ hullAllowancePercent: 20 });
                expect(res.statusCode).not.toBe(200);
                expect(JSON.stringify(res.body)).toContain(OPERATIONS_CONFIG_WORDS.marks);
                expect(JSON.stringify(res.body)).not.toContain('statement timeout');
                expect(stored()).toBeNull();
                marksStand();
                delete h.fake.faults[fault];
                const retry = await saveSettings({ hullAllowancePercent: 20 });
                expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
                expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'settings')]);
                expect(stored()).toMatchObject({ hullAllowancePercent: 20 });
            });
        }

        it('the marks on every moved operation are read first, then each operation\'s cleared by member id, each named in its own log', async () => {
            const OTHER = '10000000-0000-4000-8000-0000000000b1';
            op(OP.done).closed_hulls = HULL;
            h.fake.tables.operations.push(opRow(OTHER, concluded({ tracks_uec: true, total_uec: 9000, closed_hulls: HULL })));
            h.fake.tables.operation_participants.push(participant(OTHER, 2, { payout_paid_at: iso(-20), payout_paid_by: 1 }));
            const before = h.fake.calls.length;
            const res = await saveSettings({ hullAllowancePercent: 20 });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            const calls = h.fake.calls.slice(before).filter((c) => c.table === 'operation_participants');
            const named = (c: (typeof calls)[number], op: string, col: string) => c.filters.find((f) => f.op === op && f.col === col)?.val;
            // No write clears a mark it does not name: each is one operation's, by the member ids the read found.
            const clears = calls.filter((c) => c.verb === 'update');
            expect(clears.map((c) => [named(c, 'eq', 'operation_id'), named(c, 'in', 'user_id')])).toEqual([[OP.done, [1, 2]], [OTHER, [2]]]);
            expect(calls.findIndex((c) => c.verb === 'select')).toBeLessThan(calls.findIndex((c) => c.verb === 'update'));
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'settings')]);
            expect(markLines(OTHER)).toEqual([PAYOUT_MARKS_TAKEN_WORDS(['Member Ash'], 'settings')]);
        });

        // The save's set is debriefLock's, so an operation nobody stamped is open until its end + 14 days and locked after
        // it.
        it('an operation with no lock stamp is open until its end + 14 days: a save moves it and takes its marks; past that it keeps both', async () => {
            Object.assign(op(OP.done), { closed_hulls: HULL, debrief_locks_at: null, active_end_time: iso(-26) });
            expect((await saveSettings({ hullAllowancePercent: 20 })).statusCode).toBe(200);
            for (const u of [1, 2]) expect(row(u)?.payout_paid_at ?? null).toBeNull();
            expect(markLines()).toEqual([PAYOUT_MARKS_TAKEN_WORDS(BOTH, 'settings')]);
            await mark(1, true);
            await mark(2, true);
            h.fake.tables.operation_log_entries = [];
            Object.assign(op(OP.done), { active_end_time: iso(-24 * 15) });
            expect((await saveSettings({ hullAllowancePercent: 10 })).statusCode).toBe(200);
            marksStand();
        });

        // Past SPLIT_HISTORY_MAX the save drops only changes no locked, unsettled payout reads.
        it('a history past its cap keeps the change a locked payout reads, so its split never goes unread', async () => {
            const { SPLIT_HISTORY_MAX, splitSettingsAtLock } = await import('../lib/db/splitBasis');
            Object.assign(op(OP.done), { closed_hulls: HULL, debrief_locks_at: iso(-1) });
            const lockMs = Date.parse(op(OP.done).debrief_locks_at as string);
            const changes = Array.from({ length: SPLIT_HISTORY_MAX }, (_, i) => ({ seatRoles: [], hullAllowancePercent: (i + 3) % 20, until: new Date(lockMs + (i + 1) * MIN).toISOString() }));
            h.fake.tables.settings.push({ organization_id: ORG, key: 'operationsConfig', value: { hullAllowancePercent: 1, splitHistory: { since: null, changes } } });
            const before = splitSettingsAtLock({ value: stored() }, lockMs);
            expect(before).toEqual({ seatRoles: [], percent: 3 });
            expect((await saveSettings({ hullAllowancePercent: 20 })).statusCode).toBe(200);
            const kept = (stored() as Row).splitHistory as { since: unknown; changes: Row[] };
            expect(kept.since).toBeNull();
            expect(kept.changes).toHaveLength(SPLIT_HISTORY_MAX);
            expect(kept.changes[0]).toEqual(changes[0]);
            expect(kept.changes[1]).toEqual(changes[2]);
            expect(splitSettingsAtLock({ value: stored() }, lockMs)).toEqual(before);
            marksStand();
        });

        // A save writes only over the row as it read it; one that lost runs again on what the other wrote.
        it('two saves at once both land, one after the other: both changes kept, neither lost', async () => {
            h.fake.tables.settings.push({ organization_id: ORG, key: 'operationsConfig', value: { hullAllowancePercent: 5 } });
            const [a, b] = await Promise.all([saveSettings({ hullAllowancePercent: 20 }), saveSettings({ seatRoles: [{ label: 'Pilot', tenths: 15 }] })]);
            expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
            expect(stored()).toMatchObject({ hullAllowancePercent: 20, seatRoles: [{ label: 'Pilot', tenths: 15 }], rev: 2 });
            expect(((stored() as Row).splitHistory as { changes: Row[] }).changes.map((c) => c.hullAllowancePercent)).toEqual([5, 20]);
        });
    });
});

describe('9. a reopened operation: seat time stops at the close and starts again at the reopen', () => {
    const T0 = Date.parse('2026-10-01T18:00:00.000Z');
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0); });
    afterEach(() => { vi.useRealTimers(); });

    it('an hour, closed for an hour, half an hour more: 90 minutes in the seat, and the debrief re-written at the second close', async () => {
        const run = op(OP.active);
        run.active_start_time = new Date(T0).toISOString();
        h.fake.tables.operation_slot_assignments.push({ id: 9541, operation_id: OP.active, slot_id: 541, user_id: 2, status: 'assigned', assigned_by: 2 });
        h.fake.tables.operation_seat_events.push({ id: 8541, organization_id: ORG, operation_id: OP.active, slot_id: 541, user_id: 2, kind: 'claim', actor_id: 2, created_at: new Date(T0).toISOString() });
        h.fake.tables.operation_participants.push(participant(OP.active, 2));
        const move = async (status: string) => {
            const res = await as(1, 'operation:update_status', { operationId: OP.active, status });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        };
        vi.setSystemTime(T0 + 60 * MIN);
        await move('Concluded');
        expect(String(op(OP.active).aar_summary)).toMatch(/^The operation ran for 1h\./);
        vi.setSystemTime(T0 + 120 * MIN);
        await move('Active');
        vi.setSystemTime(T0 + 150 * MIN);
        await move('Concluded');
        const detail = (await as(1, 'operation:get_details', { operationId: OP.active })).body?.data as { debrief: { whoFlew: Array<{ userId: number; minutes: number }> } };
        expect(detail.debrief.whoFlew).toEqual([expect.objectContaining({ userId: 2, minutes: 90 })]);
        expect(String(op(OP.active).aar_summary)).toMatch(/^The operation ran for 2h 30m\./);
    });
});

// =============================================================================
// Review — create is all-or-nothing past the elements; the limiting markers never fail open
// =============================================================================
describe('review: operation:create leaves nothing half-made, whatever write fails', () => {
    const base = { name: 'OP LANTERN', type: 'PvE', description: 'Sweep.' };
    const lanterns = () => h.fake.tables.operations.filter((o) => o.name === 'OP LANTERN');
    const discarded = () => h.fake.calls.some((c) => c.table === 'operations' && c.verb === 'delete'
        && c.filters.some((f) => f.col === 'status' && f.val === 'Planning') && c.filters.some((f) => f.col === 'organization_id' && f.val === ORG));

    it("the draft's own log line failing takes the draft away, and a retry makes exactly one", async () => {
        h.fake.faults['operation_log_entries:insert'] = { code: 'XX000', message: 'disk full' };
        const res = await as(1, 'operation:create', { ...base, elements: [{ label: 'Nightjar', seats: [{ label: 'Pilot' }] }] });
        expect(res.statusCode).toBe(500);
        expect(lanterns()).toEqual([]);
        expect(discarded()).toBe(true);
        delete h.fake.faults['operation_log_entries:insert'];
        const retry = await as(1, 'operation:create', { ...base, elements: [{ label: 'Nightjar', seats: [{ label: 'Pilot' }] }] });
        expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
        expect(lanterns()).toHaveLength(1);
    });

    it('a limiting marker that could not be written refuses the create: never an operation published past its markers', async () => {
        h.fake.faults['operation_limiting_markers:insert'] = { code: 'XX000', message: 'disk full' };
        const res = await as(1, 'operation:create', {
            ...base, markerIds: [7], publish: true, scheduledStart: iso(30), commsPlan: [{ label: 'Command' }],
            elements: [{ label: 'Nightjar', seats: [{ label: 'Pilot' }] }],
        });
        expect(res.statusCode).not.toBe(200);
        expect(lanterns()).toEqual([]);
        // A member without the marker reads the board: the operation is not there (it does not exist).
        expect((await list(2)).map((o) => o.name)).not.toContain('OP LANTERN');
    });

    it("an org that is not an ally, or a sync-restricted marker on a joint op, refuses the create and takes the draft away", async () => {
        const notAlly = await as(1, 'operation:create', { ...base, isJoint: true, alliedOrgIds: [ORG] });
        expect(notAlly.statusCode).not.toBe(200);
        expect(lanterns()).toEqual([]);
        h.fake.tables.security_limiting_markers.push({ id: 9, organization_id: ORG, code: 'NOFORN', name: 'NOFORN', sync_restricted: true });
        const restricted = await as(1, 'operation:create', { ...base, isJoint: true, markerIds: [9] });
        expect(restricted.statusCode).not.toBe(200);
        expect(lanterns()).toEqual([]);
    });

    it('a publish stopped by a failed read (not the checklist) takes the draft away; a checklist gap keeps it and names it', async () => {
        h.fake.faults['operation_ship_slots:select'] = { code: 'XX000', message: 'timeout' };
        const failed = await as(1, 'operation:create', { ...base, publish: true, scheduledStart: iso(30), commsPlan: [{ label: 'Command' }] });
        expect(failed.statusCode).toBe(500);
        expect(lanterns()).toEqual([]);
        delete h.fake.faults['operation_ship_slots:select'];
        const gap = await as(1, 'operation:create', { ...base, publish: true, scheduledStart: iso(30), commsPlan: [{ label: 'Command' }] });
        expect(gap.statusCode).toBe(409);
        expect(gap.body).toMatchObject({ code: 'OP_NOT_RUNNABLE' });
        expect(lanterns()).toHaveLength(1);
        expect(gap.body?.operationId).toBe(lanterns()[0].id);
        expect(lanterns()[0].status).toBe('Planning');
    });
});

describe("review: operation:update's limiting markers never fail open", () => {
    const markersOf = (id: string) => h.fake.tables.operation_limiting_markers.filter((m) => m.operation_id === id).map((m) => Number(m.marker_id)).sort();
    beforeEach(() => {
        h.fake.tables.security_limiting_markers.push({ id: 8, organization_id: ORG, code: 'RED', name: 'RED', sync_restricted: false });
    });

    it('a marker write that fails refuses the save and leaves the markers it had — never none', async () => {
        h.fake.faults['operation_limiting_markers:insert'] = { code: 'XX000', message: 'disk full' };
        h.fake.faults['operation_limiting_markers:upsert'] = { code: 'XX000', message: 'disk full' };
        const res = await as(1, 'operation:update', { operationId: OP.marked, updates: { markerIds: [8] } });
        expect(res.statusCode).not.toBe(200);
        expect(markersOf(OP.marked)).toEqual([7]);
    });

    it('a failure taking the old marker away leaves the operation more restricted, not less', async () => {
        h.fake.faults['operation_limiting_markers:delete'] = { code: 'XX000', message: 'disk full' };
        const res = await as(1, 'operation:update', { operationId: OP.marked, updates: { markerIds: [8] } });
        expect(res.statusCode).not.toBe(200);
        expect(markersOf(OP.marked)).toEqual([7, 8]);
    });

    it('a save that works replaces the set, and an empty list clears it', async () => {
        const swap = await as(1, 'operation:update', { operationId: OP.marked, updates: { markerIds: [8] } });
        expect(swap.statusCode, JSON.stringify(swap.body)).toBe(200);
        expect(markersOf(OP.marked)).toEqual([8]);
        const both = await as(1, 'operation:update', { operationId: OP.marked, updates: { markerIds: [7, 8] } });
        expect(both.statusCode, JSON.stringify(both.body)).toBe(200);
        expect(markersOf(OP.marked)).toEqual([7, 8]);
        const clear = await as(1, 'operation:update', { operationId: OP.marked, updates: { markerIds: [] } });
        expect(clear.statusCode, JSON.stringify(clear.body)).toBe(200);
        expect(markersOf(OP.marked)).toEqual([]);
    });

    it('two officers saving at once never leave the operation unmarked between them', async () => {
        h.fake.tables.security_limiting_markers.push({ id: 6, organization_id: ORG, code: 'BLUE', name: 'BLUE', sync_restricted: false });
        const update = operationActions['operation:update'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
        const save = (markerIds: number[]) => update({ operationId: OP.marked, updates: { markerIds }, userId: 1, organizationId: ORG, user: h.users[1] });
        await Promise.all([save([8]), save([6])]);
        expect(markersOf(OP.marked).length).toBeGreaterThan(0);
        expect(markersOf(OP.marked)).not.toContain(7);
    });
});

describe("operation:add_participant — the op gate's own verdict, as assign_slot's", () => {
    const CANT_OPEN = "They can't open operations, so they can't be added to one.";
    const CANT_SEE = "They can't open this operation, so they can't be added to it.";
    const onRoster = (opId: string, userId: number) => h.fake.tables.operation_participants.some((r) => r.operation_id === opId && r.user_id === userId);
    const rosterWrites = () => h.fake.calls.filter((c) => c.table === 'operation_participants' && (c.verb === 'upsert' || c.verb === 'insert'));

    it('refuses a Client (by role id, whatever the role holds): nothing written', async () => {
        const res = await as(1, 'operation:add_participant', { operationId: OP.sched, targetUserId: 5 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'ROSTER_MEMBER', message: CANT_OPEN });
        expect(onRoster(OP.sched, 5)).toBe(false);
        expect(rosterWrites()).toEqual([]);
    });

    it('refuses a member who cannot open operations', async () => {
        const res = await as(1, 'operation:add_participant', { operationId: OP.sched, targetUserId: 3 });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'ROSTER_MEMBER', message: CANT_OPEN });
        expect(onRoster(OP.sched, 3)).toBe(false);
    });

    it("refuses a member below the operation's clearance, or without its marker; adds one who has them", async () => {
        const low = await as(1, 'operation:add_participant', { operationId: OP.classified, targetUserId: 2 });
        expect(low.statusCode).toBe(409);
        expect(low.body).toMatchObject({ code: 'ROSTER_MEMBER', message: CANT_SEE });
        const unmarked = await as(1, 'operation:add_participant', { operationId: OP.marked, targetUserId: 2 });
        expect(unmarked.statusCode).toBe(409);
        expect(unmarked.body).toMatchObject({ code: 'ROSTER_MEMBER', message: CANT_SEE });
        expect(onRoster(OP.classified, 2) || onRoster(OP.marked, 2)).toBe(false);
        expect(rosterWrites()).toEqual([]);
        const ok = await as(1, 'operation:add_participant', { operationId: OP.classified, targetUserId: 7 });
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(onRoster(OP.classified, 7)).toBe(true);
    });

    it("an open operation still takes a member who can open it (a numeric string is that member); a pending invitee's member is refused", async () => {
        const member = await as(1, 'operation:add_participant', { operationId: OP.sched, targetUserId: '2' });
        expect(member.statusCode, JSON.stringify(member.body)).toBe(200);
        expect(onRoster(OP.sched, 2)).toBe(true);
        // A raw id of another org's member is refused before the roster's own rule, as a stranger's is.
        const invitee = await as(1, 'operation:add_participant', { operationId: OP.sched, targetUserId: 9 });
        expect(invitee.statusCode).not.toBe(200);
        expect(invitee.body?.message).toBe(NOT_NAMED_HERE_WORDS);
        expect(onRoster(OP.sched, 9)).toBe(false);
    });

    it('a PIN operation: a member off its roster is added — read as the roster will make them (the code is for those off it)', async () => {
        const res = await as(1, 'operation:add_participant', { operationId: OP.pin, targetUserId: 2 });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(onRoster(OP.pin, 2)).toBe(true);
    });
});

describe("A deleted request's net closes with it — only once the delete matched a row in this org", () => {
    const REQ = 'SR-NETDEL';
    const FOREIGN = 'SR-OTHERS';
    const leaseRooms = () => (h.fake.tables.comms_voice_leases ?? []).map((l) => String(l.room)).sort();
    const leaseDeletes = () => h.fake.calls.filter((c) => c.table === 'comms_voice_leases' && c.verb === 'delete');
    const settle = () => new Promise((r) => setTimeout(r, 25));
    beforeEach(() => {
        h.fake.tables.service_requests = [
            { id: REQ, organization_id: ORG, status: 'Accepted', client_id: 2 },
            { id: FOREIGN, organization_id: ALLY, status: 'Accepted', client_id: 10 },
        ];
        h.fake.tables.comms_voice_leases = [
            { id: 1, organization_id: ORG, user_id: 2, room: `radio-req-${REQ}`, listen: 'talk' },
            { id: 2, organization_id: ORG, user_id: 6, room: `radio-req-${FOREIGN}`, listen: 'monitor' },
        ];
        h.users[20] = toUser({ id: 20, name: 'Dispatcher Rae', organizationId: ORG, roleId: 5, permissions: ['request:delete'] });
    });

    it('a delete that removed the request closes its net: the leases on its room, in this org, go', async () => {
        const res = await as(20, 'request:delete', { requestId: REQ });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.fake.tables.service_requests.map((r) => r.id)).toEqual([FOREIGN]);
        await vi.waitFor(() => expect(leaseRooms()).toEqual([`radio-req-${FOREIGN}`]));
        expect(leaseDeletes()[0].filters).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'eq', col: 'room', val: `radio-req-${REQ}` },
        ]));
    });

    it("a delete that matched nothing here (another org's request) closes nothing", async () => {
        await as(20, 'request:delete', { requestId: FOREIGN });
        await settle();
        expect(h.fake.tables.service_requests.map((r) => r.id).sort()).toEqual([FOREIGN, REQ].sort());
        expect(leaseDeletes()).toEqual([]);
        expect(leaseRooms()).toEqual([`radio-req-${FOREIGN}`, `radio-req-${REQ}`].sort());
    });

    it('a delete of a request that is already gone closes nothing either', async () => {
        await as(20, 'request:delete', { requestId: 'SR-NOWHERE' });
        await settle();
        expect(leaseDeletes()).toEqual([]);
    });
});

describe('Deputies that could not be read are said so, never an empty list', () => {
    /** listRunDeputies' own read fails (the deputies with their names); every other operation_grants read works. */
    function failTheDeputiesRead() {
        const realFrom = h.fake.client.from;
        h.fake.client.from = (t: string) => {
            const q = realFrom(t) as { select: (cols?: string, o?: unknown) => unknown };
            if (t !== 'operation_grants') return q;
            const select = q.select.bind(q);
            q.select = (cols?: string, o?: unknown) => {
                const out = select(cols, o) as { then: unknown };
                if (typeof cols === 'string' && cols.includes('user:users')) {
                    out.then = (f?: (v: unknown) => unknown, r?: (e: unknown) => unknown) =>
                        Promise.resolve({ data: null, error: { code: 'XX000', message: 'timeout' } }).then(f, r);
                }
                return out;
            };
            return q;
        };
    }

    it('a deputies read that failed flags the detail (the list is then empty and means nothing)', async () => {
        failTheDeputiesRead();
        const res = await as(1, 'operation:get_details', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const data = res.body?.data as Record<string, unknown>;
        expect(data.runDeputiesUnavailable).toBe(true);
        expect(data.runDeputies).toEqual([]);
    });

    it('…and a read that worked carries no flag and lists the deputy', async () => {
        const res = await as(1, 'operation:get_details', { operationId: OP.sched });
        const data = res.body?.data as Record<string, unknown>;
        expect(data.runDeputiesUnavailable).toBeUndefined();
        expect((data.runDeputies as Array<{ userId: number }>).map((d) => d.userId)).toEqual([6]);
    });
});

describe('The debrief says whether its seat log vouches, so "nobody took a seat" is the server\'s word', () => {
    const close = async (opId: string) => {
        const res = await as(1, 'operation:update_status', { operationId: opId, status: 'Concluded' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    };
    const debriefOf = async (opId: string) => ((await as(1, 'operation:get_details', { operationId: opId })).body?.data as { debrief: { logged: boolean; vouched: boolean } }).debrief;

    it('a v16 operation nobody sat in: nothing logged, and the log vouches for that', async () => {
        h.fake.tables.operation_participants.push(participant(OP.logged, 2), participant(OP.logged, 6));
        await close(OP.logged);
        expect(await debriefOf(OP.logged)).toMatchObject({ logged: false, vouched: true });
    });

    it('live across the upgrade, its pre-015 sitters all unseated before the close (the log holds releases only): it does not vouch', async () => {
        const goLive = Date.parse(String(op(OP.upgrade).active_start_time));
        h.fake.tables.operation_participants.push(participant(OP.upgrade, 2), participant(OP.upgrade, 6));
        h.fake.tables.operation_seat_events.push({ id: 8551, organization_id: ORG, operation_id: OP.upgrade, slot_id: 551, user_id: 2, kind: 'release', actor_id: 2, created_at: new Date(goLive + 30 * MIN).toISOString() });
        await close(OP.upgrade);
        expect(await debriefOf(OP.upgrade)).toMatchObject({ logged: false, vouched: false });
    });

    it('a log that saw every seat vouches (and is logged)', async () => {
        const goLive = String(op(OP.logged).active_start_time);
        h.fake.tables.operation_slot_assignments.push({ id: 9571, operation_id: OP.logged, slot_id: 571, user_id: 2, status: 'assigned', assigned_by: 2 });
        h.fake.tables.operation_seat_events.push({ id: 8571, organization_id: ORG, operation_id: OP.logged, slot_id: 571, user_id: 2, kind: 'claim', actor_id: 2, created_at: goLive });
        h.fake.tables.operation_participants.push(participant(OP.logged, 2));
        await close(OP.logged);
        expect(await debriefOf(OP.logged)).toMatchObject({ logged: true, vouched: true });
    });
});

// =============================================================================
// 10. The seat-filling panel's sorties, for run staff only
// =============================================================================
// A sortie is another operation of the host org whose seat log holds a claim by the member; counted for the host org's
// live members on this roster only (never a guest), paged past PostgREST's 1,000-row cut, on the operations the reader may
// open in full (review HIGH: a deputy counted claims on operations hidden from them), and refused to anyone who cannot
// already assign the seat. Never a rate.
describe('10. operation:get_seat_sorties: sorties only, for run staff, never a guest', () => {
    const claim = (op: string, userId: number, org = ORG, kind = 'claim'): Row => ({
        id: h.fake.nextId(), organization_id: org, operation_id: op, slot_id: null, user_id: userId, kind, actor_id: null, created_at: iso(-100),
    });
    const ASK = { operationId: OP.sched, memberIds: [2, 11, 12, 10, 3, -5, '2', 0, guestKeyOf(OP.sched, 10)] };

    beforeEach(() => {
        h.fake.tables.operation_participants.push(participant(OP.sched, 2), participant(OP.sched, 11), participant(OP.sched, 12));
        const events = h.fake.tables.operation_seat_events;
        // Member 2: two other operations (one claimed twice), a release that is no sortie, this operation (not counted)
        // and a claim in another org's log (not this org's sortie).
        events.push(claim(OP.done, 2), claim(OP.active, 2), claim(OP.done, 2), claim(OP.marked, 2, ORG, 'release'), claim(OP.sched, 2), claim(OP.upgrade, 2, ALLY));
        // Member 11: 2,400 claims over 1,200 operations, past the 1,000-row page.
        for (let i = 0; i < 2400; i++) events.push(claim(`20000000-0000-4000-8000-${String(i % 1200).padStart(12, '0')}`, 11));
        // The ally's member (a guest) and a host member off this roster both have claims: neither is named.
        events.push(claim(OP.done, 10), claim(OP.done, 3));
    });

    it("the operation's staff read each host member's sorties on the roster, paged past 1,000 rows; a guest, a stranger and a bad id are never named", async () => {
        const res = await as(1, 'operation:get_seat_sorties', ASK);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body?.data).toEqual({ sorties: [{ userId: 2, sorties: 2 }, { userId: 11, sorties: 1200 }, { userId: 12, sorties: 0 }] });
        const pages = h.fake.calls.filter((c) => c.table === 'operation_seat_events' && c.verb === 'select');
        expect(pages.length).toBeGreaterThan(3);
        for (const c of pages) expect(c.filters).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        expect(JSON.stringify(res.body)).not.toMatch(/rate|show/i);
    });

    it('a live RUN deputy reads them too; a member, an accepted ally\'s member and a pending invitee are refused', async () => {
        const deputy = await as(6, 'operation:get_seat_sorties', ASK);
        expect(deputy.statusCode, JSON.stringify(deputy.body)).toBe(200);
        expect((deputy.body?.data as { sorties: unknown[] }).sorties).toHaveLength(3);
        for (const who of [2, 10, 8]) {
            const res = await as(who, 'operation:get_seat_sorties', ASK);
            expect(res.statusCode, `${who}: ${JSON.stringify(res.body)}`).not.toBe(200);
            expect(JSON.stringify(res.body)).not.toMatch(/sorties/);
        }
    });

    it('a seat log that cannot be read is no figure, never 0', async () => {
        h.fake.faults['operation_seat_events:select'] = { code: 'XX000', message: 'boom' };
        const res = await as(1, 'operation:get_seat_sorties', ASK);
        expect(res.statusCode).not.toBe(200);
        expect(JSON.stringify(res.body)).not.toMatch(/"sorties"/);
    });

    it('a live deputy counts only the operations they may open: none over their clearance, under a caveat they lack, a draft or a PIN roster they are off', async () => {
        const ONE = { operationId: OP.sched, memberIds: [2] };
        h.fake.tables.operation_seat_events.push(claim(OP.classified, 2), claim(OP.marked, 2), claim(OP.draft, 2), claim(OP.pin, 2));
        // The deputy is sent nothing of the first three (clearance 3, a caveat they lack, a draft) and the PIN one as its stub.
        const seen = await list(6);
        for (const id of [OP.classified, OP.marked, OP.draft]) expect(byId(seen, id)).toBeUndefined();
        expect(byId(seen, OP.pin)?.participants).toBeUndefined();
        // The operations manager opens all six.
        const staff = await as(1, 'operation:get_seat_sorties', ONE);
        expect(staff.body?.data).toEqual({ sorties: [{ userId: 2, sorties: 6 }] });
        // The deputy counts the two they open (the concluded and the live one): the member record's line (readOperationsFirst).
        const deputy = await as(6, 'operation:get_seat_sorties', ONE);
        expect(deputy.statusCode, JSON.stringify(deputy.body)).toBe(200);
        expect(deputy.body?.data).toEqual({ sorties: [{ userId: 2, sorties: 2 }] });
        // On the draft's and the PIN operation's roster they open both; the owner of the classified one opens it.
        h.fake.tables.operation_participants.push(participant(OP.draft, 6), participant(OP.pin, 6));
        op(OP.classified).owner_id = 6;
        const opened = await as(6, 'operation:get_seat_sorties', ONE);
        expect(opened.body?.data).toEqual({ sorties: [{ userId: 2, sorties: 5 }] });
    });

    it('what the reader may open of the claimed operations, unread, is no figure, never a smaller one', async () => {
        // Only the read after the seat log fails (the guard's own read of the operation is let through).
        Object.defineProperty(h.fake.faults, 'operations:select', {
            enumerable: true, configurable: true,
            get: () => (h.fake.calls.some((c) => c.table === 'operation_seat_events') ? { code: 'XX000', message: 'boom' } : undefined),
        });
        const res = await as(6, 'operation:get_seat_sorties', ASK);
        expect(h.fake.calls.some((c) => c.table === 'operation_seat_events')).toBe(true);
        expect(res.statusCode).not.toBe(200);
        expect(JSON.stringify(res.body)).not.toMatch(/"sorties"/);
    });
});

// =============================================================================
// The tactical board: a read that failed is said, never "Nothing on the board yet"; a mark's write that matched no
// row is refused in words, never a silent success.
// =============================================================================
describe('The tactical board says what it could not tell, and a write that changed nothing says so', () => {
    const MARK = { id: 77, operation_id: OP.sched, element_type: 'waypoint', label: 'Rally', pos_x: 10, pos_y: 10, width: null, height: null, rotation: 0, color: null, data: {}, layer: 0, sort_order: 0, created_at: '2026-11-01T00:00:00Z' };

    it('a board read that failed flags the detail (its marks are then empty and mean nothing)', async () => {
        h.fake.tables.operation_board_elements = [{ ...MARK }];
        h.fake.faults['operation_board_elements:select'] = { code: 'XX000', message: 'timeout' };
        const res = await as(1, 'operation:get_details', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const data = res.body?.data as Record<string, unknown>;
        expect(data.boardElementsUnavailable).toBe(true);
        expect(data.boardElements).toEqual([]);
    });

    it('…and a read that worked carries no flag and lists the mark', async () => {
        h.fake.tables.operation_board_elements = [{ ...MARK }];
        const res = await as(1, 'operation:get_details', { operationId: OP.sched });
        const data = res.body?.data as Record<string, unknown>;
        expect(data.boardElementsUnavailable).toBeUndefined();
        expect((data.boardElements as Array<{ id: number }>).map((e) => e.id)).toEqual([77]);
    });

    it('moving or deleting a mark that is no longer there is refused in words (409), never a 200 over nothing', async () => {
        h.fake.tables.operation_board_elements = [];
        const moved = await as(1, 'operation:update_board_element', { operationId: OP.sched, elementId: 77, data: { posX: 40 } });
        expect(moved.statusCode, JSON.stringify(moved.body)).toBe(409);
        expect(moved.body?.code).toBe('OP_MARK_GONE');
        expect(String((moved.body as { message?: unknown }).message ?? JSON.stringify(moved.body))).toMatch(/no longer on the board/);
        const removed = await as(1, 'operation:delete_board_element', { operationId: OP.sched, elementId: 77 });
        expect(removed.statusCode).toBe(409);
        expect(removed.body?.code).toBe('OP_MARK_GONE');
    });

    it("…a mark of another operation is the same refusal (the write is scoped), and one that is there lands", async () => {
        h.fake.tables.operation_board_elements = [{ ...MARK, operation_id: OP.active }];
        const foreign = await as(1, 'operation:update_board_element', { operationId: OP.sched, elementId: 77, data: { posX: 40 } });
        expect(foreign.statusCode).toBe(409);
        expect(h.fake.tables.operation_board_elements[0].pos_x).toBe(10);
        h.fake.tables.operation_board_elements = [{ ...MARK }];
        const moved = await as(1, 'operation:update_board_element', { operationId: OP.sched, elementId: 77, data: { posX: 40 } });
        expect(moved.statusCode, JSON.stringify(moved.body)).toBe(200);
        expect(h.fake.tables.operation_board_elements[0].pos_x).toBe(40);
        const removed = await as(1, 'operation:delete_board_element', { operationId: OP.sched, elementId: 77 });
        expect(removed.statusCode).toBe(200);
        expect(h.fake.tables.operation_board_elements).toEqual([]);
    });
});
