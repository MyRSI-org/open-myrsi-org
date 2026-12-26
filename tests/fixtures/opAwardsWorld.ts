// The world of tests/operationAwards.test.ts and tests/operationNominations.test.ts; a multi-row insert with one clash
// answers 23505 and writes nothing, as Postgres does. Only the session, the realtime emit, the module switch, the Client
// check, the member lookup, the notices and the permission holders are stubbed, each from the people below, so the vi.mock
// lines in each test file stay one line.
import { makeM02Fake, type M02Fake, type Row } from './m02Fake';
import { SEAT_RPC } from './m02Seats';

export const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
export const ALLY = 'bbbbbbbb-0000-4000-8000-000000000002';
export const STRANGER_ORG = 'cccccccc-0000-4000-8000-000000000003';
export const CLIENT_ROLE = 99;

export const OP = {
    done: '10000000-0000-4000-8000-000000000001',
    other: '10000000-0000-4000-8000-000000000002',
    live: '10000000-0000-4000-8000-000000000003',
    locked: '10000000-0000-4000-8000-000000000004',
    classified: '10000000-0000-4000-8000-000000000005',
    marked: '10000000-0000-4000-8000-000000000006',
    pin: '10000000-0000-4000-8000-000000000007',
    draft: '10000000-0000-4000-8000-000000000008',
};

const VIEW = ['operations:view'];
const MANAGE = ['operations:view', 'operations:manage'];
const AWARD = ['operations:view', 'admin:award:commendation'];
export const ID = {
    cmdr: 1, awarder: 2, catalogue: 3, member: 4, client: 5, deputy: 6, flew1: 7, flew2: 8, offRoster: 9, allyMember: 10, allyOfficer: 11,
    cleared: 12, stranger: 13, gone: 14, managerNoAward: 15, awardNoView: 16,
};
interface Person { id: number; name: string; organizationId: string; roleId: number; permissions: string[]; clearance?: number; markers?: number[]; deletedAt?: string }
export const PEOPLE: Person[] = [
    { id: ID.cmdr, name: 'Cmdr Vale', organizationId: ORG, roleId: 2, permissions: MANAGE },
    { id: ID.awarder, name: 'Award Holder', organizationId: ORG, roleId: 3, permissions: AWARD },
    { id: ID.catalogue, name: 'Catalogue Keeper', organizationId: ORG, roleId: 4, permissions: [...AWARD, 'admin:config:commendations'] },
    { id: ID.member, name: 'Member Ash', organizationId: ORG, roleId: 5, permissions: VIEW },
    // A Client holding everything: refused by the role id, never by what the role holds.
    { id: ID.client, name: 'Client Kade', organizationId: ORG, roleId: CLIENT_ROLE, permissions: [...MANAGE, 'admin:award:commendation', 'admin:config:commendations'] },
    { id: ID.deputy, name: 'Deputy Rho', organizationId: ORG, roleId: 5, permissions: VIEW },
    { id: ID.flew1, name: 'Pilot One', organizationId: ORG, roleId: 5, permissions: VIEW },
    { id: ID.flew2, name: 'Pilot Two', organizationId: ORG, roleId: 5, permissions: VIEW },
    { id: ID.offRoster, name: 'Off Roster', organizationId: ORG, roleId: 5, permissions: VIEW },
    { id: ID.allyMember, name: 'Ally Member', organizationId: ALLY, roleId: 33, permissions: VIEW },
    { id: ID.allyOfficer, name: 'Ally Officer', organizationId: ALLY, roleId: 34, permissions: [...MANAGE, 'admin:award:commendation'] },
    { id: ID.cleared, name: 'Cleared Holder', organizationId: ORG, roleId: 6, permissions: [...MANAGE, 'admin:award:commendation'], clearance: 3, markers: [7] },
    { id: ID.stranger, name: 'Stranger', organizationId: STRANGER_ORG, roleId: 44, permissions: VIEW },
    { id: ID.gone, name: 'Gone Pilot', organizationId: ORG, roleId: 5, permissions: VIEW, deletedAt: '2026-11-01T00:00:00.000Z' },
    { id: ID.managerNoAward, name: 'Manager Without', organizationId: ORG, roleId: 2, permissions: MANAGE },
    // The award permission and nothing of Operations: it opens no operation by itself.
    { id: ID.awardNoView, name: 'Award Only', organizationId: ORG, roleId: 3, permissions: ['admin:award:commendation'] },
];
const toUser = (p: Person): Record<string, unknown> => ({
    id: p.id, name: p.name, organizationId: p.organizationId, roleId: p.roleId, permissions: [...p.permissions],
    clearanceLevel: p.clearance ? { level: p.clearance } : undefined,
    limitingMarkers: (p.markers ?? []).map((id) => ({ id })),
    auth_user_id: `auth-${p.id}`, discordId: `d-${p.id}`, tokensValidFrom: null,
    role: p.roleId === CLIENT_ROLE ? 'Client' : 'Member',
});

export const world = {
    fake: null as unknown as M02Fake,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    notifies: [] as Array<Record<string, unknown>>,
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    users: {} as Record<number, Record<string, unknown>>,
    opsOn: true,
    /** A test's key on commendations, null for none (the seeder names one; the schema dump cannot show it). */
    commendationKey: null as ((r: Row) => string) | null,
};

// ── The mock factories (each test file's vi.mock lines call these) ──
export const supabaseServerMock = () => ({
    supabase: {
        from: (t: string) => world.fake.client.from(t),
        rpc: (fn: string, args?: Row) => world.fake.client.rpc(fn, args),
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
});
export const notificationsMock = (actual: object) => ({
    ...actual,
    notify: async (input: Record<string, unknown>) => {
        world.notifies.push(input);
        return { recipientIds: ((input.to as { users?: number[] }).users ?? []), notificationIds: [] };
    },
    resolveNotifications: async () => 1,
    createNotification: async () => null,
});
export const usersMock = (actual: object) => ({
    ...actual,
    getUserById: async (id: number, org?: string) => {
        const u = world.users[id];
        if (!u) return null;
        return org && u.organizationId !== org ? null : u;
    },
});
export const commonMock = (actual: object) => ({
    ...actual,
    broadcastToOrg: async (org: unknown, event: string, payload: unknown) => { world.broadcasts.push({ org, event, payload }); },
    isModuleOn: async (_org: string, key: string) => (key === 'operations' ? world.opsOn : true),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
});
export const dbMock = (actual: object) => ({
    ...actual,
    resolveActingUser: async (u: unknown) => u,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserByAuthId: async () => world.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => false,
    isModuleOn: async (_org: string, key: string) => (key === 'operations' ? world.opsOn : true),
    getOrgFeatures: async () => ({}),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
});

// ── The seed ──
const MIN = 60_000;
const HOUR = 60 * MIN;
export const iso = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
export const participant = (op: string, userId: number): Row => ({
    operation_id: op, user_id: userId, attendance_status: 'Attended', is_ready: false, rsvp_status: 'Accepted', joined_at: iso(-48),
});
const opRow = (id: string, extra: Row = {}): Row => ({
    id, organization_id: ORG, owner_id: ID.cmdr, name: 'Thresher', type: 'PvE', status: 'Concluded',
    description: 'Take the outpost.', comms_plan: [], is_special: false, join_code: null, clearance_level: 0, is_joint: false, payout_mode: 'equal',
    scheduled_start: iso(-30), scheduled_end: iso(-26), active_start_time: iso(-30), active_end_time: iso(-26), debrief_locks_at: iso(24 * 10),
    settled_at: null, limiting_markers: [], allied_orgs: [], participants: [], log: [], aar_summary: null,
    ...extra,
});
export const nomination = (over: Row = {}): Row => ({
    id: `90000000-0000-4000-8000-${String(1000 + Object.keys(over).length).padStart(12, '0')}`,
    organization_id: ORG, operation_id: OP.done, member_id: ID.flew1, nominated_by: ID.cmdr, why: 'Held the screen.',
    state: 'open', decided_by: null, decided_at: null, created_at: iso(-27), ...over,
});
export const COMM = { catalogue: 701, zero: 702, hidden: 703, foreign: 711 };
const seed = (): Record<string, Row[]> => ({
    operations: [
        opRow(OP.done, { is_joint: true }),
        opRow(OP.other, { name: 'Second' }),
        opRow(OP.live, { status: 'Active', active_end_time: null, debrief_locks_at: null, scheduled_end: iso(4) }),
        opRow(OP.locked, { debrief_locks_at: iso(-1) }),
        opRow(OP.classified, { name: 'Black Sky', clearance_level: 3 }),
        opRow(OP.marked, { name: 'Marked Ground', limiting_markers: [{ marker_id: 7 }] }),
        opRow(OP.pin, { name: 'Hidden Door', is_special: true, join_code: 'X1' }),
        opRow(OP.draft, { status: 'Planning', active_start_time: null, active_end_time: null, debrief_locks_at: null, scheduled_start: iso(24), scheduled_end: iso(27) }),
    ],
    operation_allied_orgs: [{ id: 1, operation_id: OP.done, organization_id: ALLY, accepted: true, invited_at: iso(-60), accepted_at: iso(-59) }],
    operation_participants: [OP.done, OP.other, OP.live, OP.locked, OP.classified, OP.marked, OP.pin, OP.draft]
        .flatMap((op) => [participant(op, ID.flew1), participant(op, ID.flew2), participant(op, ID.gone)])
        .concat([participant(OP.done, ID.allyMember), participant(OP.live, ID.allyMember), participant(OP.locked, ID.member), participant(OP.pin, ID.cleared)]),
    operation_grants: [{ id: 1, organization_id: ORG, operation_id: OP.live, user_id: ID.deputy, scope: 'run' }],
    // Still an Active Alliance, so an ally keeps the closed operation and reaches the host-only rule (opGuests allyKeepsClosedOp).
    org_alliances: [{ id: 'acac0000-0000-4000-8000-0000000000ac', org_a_id: ORG, org_b_id: ALLY, type: 'Alliance', status: 'Active' }],
    operation_award_nominations: [],
    operation_ship_slots: [],
    operation_slot_assignments: [],
    operation_seat_events: [],
    operation_log_entries: [],
    operation_limiting_markers: [{ operation_id: OP.marked, marker_id: 7 }],
    security_limiting_markers: [{ id: 7, organization_id: ORG, code: 'BLK', name: 'BLACK', sync_restricted: false }],
    commendations: [
        { id: COMM.catalogue, organization_id: ORG, name: 'Rescue Star', description: 'For a rescue.', icon: null, image_url: null, reputation_value: 5, ribbon: 'ok', catalogued: true },
        { id: COMM.zero, organization_id: ORG, name: 'Plain Thanks', description: null, icon: null, image_url: null, reputation_value: 0, ribbon: 'accent', catalogued: true },
        { id: COMM.hidden, organization_id: ORG, name: 'Old Single', description: null, icon: null, image_url: null, reputation_value: 9, ribbon: 'risk', catalogued: false },
        { id: COMM.foreign, organization_id: STRANGER_ORG, name: 'Their Star', description: null, icon: null, image_url: null, reputation_value: 50, ribbon: 'ok', catalogued: true },
    ],
    user_commendations: [],
    settings: [],
    roles: [
        { id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true },
        { id: 2, organization_id: ORG, name: 'Member', is_system: true },
        { id: 3, organization_id: ORG, name: 'Dispatcher', is_system: true },
        { id: 4, organization_id: ORG, name: 'Admin', is_system: true },
    ],
    users: PEOPLE.map((p) => ({
        id: p.id, organization_id: p.organizationId, role_id: p.roleId, deleted_at: p.deletedAt ?? null, name: p.name,
        clearance_level: p.clearance ? { level: p.clearance } : null,
    })),
    user_limiting_markers: PEOPLE.flatMap((p) => (p.markers ?? []).map((m) => ({ user_id: p.id, marker_id: m }))),
});

/** 043's three partial unique indexes: a key, or null for a row the predicate leaves out. And a test's key on commendations. */
const UNIQUES: Record<string, (r: Row) => string | null> = {
    operations: (r) => (r.series_id ? `${String(r.series_id)}|${String(r.series_seq)}` : null),
    commendations: (r) => world.commendationKey?.(r) ?? null,
    user_commendations: (r) => (r.operation_uuid ? `${String(r.operation_uuid)}|${String(r.commendation_id)}|${String(r.user_id)}` : null),
    operation_award_nominations: (r) => (r.state === 'open' || r.state === undefined ? `${String(r.operation_id)}|${String(r.member_id)}|${String(r.nominated_by)}` : null),
};

export function resetWorld(): void {
    world.fake = makeM02Fake(seed(), { rpc: SEAT_RPC, uuidIdTables: ['operations', 'fleet_bookings', 'organizations', 'operation_award_nominations', 'operation_series'], uniques: UNIQUES });
    world.users = Object.fromEntries(PEOPLE.map((p) => [p.id, toUser(p)]));
    world.audits = [];
    world.notifies = [];
    world.broadcasts = [];
    world.opsOn = true;
    world.commendationKey = null;
}

// ── The two doors ──
function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
function sessionFor(userId: number) {
    const u = world.users[userId];
    world.user = { ...u };
    world.ctx = { type: 'TENANT', organizationId: u.organizationId, ownerId: 'portal-owner', slug: 'org' };
}
type Handler = (req: never, res: never) => Promise<unknown> | unknown;
export const driver = (services: Handler, query: Handler) => ({
    as: async (userId: number, action: string, payload: Record<string, unknown> = {}) => {
        sessionFor(userId);
        const res = mockRes();
        await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res;
    },
    read: async (userId: number, q: Record<string, string>) => {
        sessionFor(userId);
        const res = mockRes();
        await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res;
    },
});
export const nominations = (): Row[] => world.fake.tables.operation_award_nominations;
export const awards = (): Row[] => world.fake.tables.user_commendations;
export const dataOf = <T = Record<string, unknown>>(res: { body: Record<string, unknown> | undefined }): T => (res.body as { data: T }).data;
