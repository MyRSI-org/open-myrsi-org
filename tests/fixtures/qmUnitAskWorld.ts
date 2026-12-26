// The world of tests/qmUnitAsk.test.ts and tests/qRecordPlace.test.ts: the REAL dispatcher (api/services.ts → api/actions/quartermaster.ts
// → lib/db/qmUnitAsks.ts) and read router (api/query.ts → lib/db/qRecord.ts) over the PostgREST-shaped row store (./m02Fake). The one
// function is modelled here from its SQL (its SQL is proved on PGlite by a separate proof: 044-proof, these prove the server's wiring).
// Only the session, the realtime emit, the module switch, the Client check, the member lookup and the notices are stubbed, each from
// the people below, so the vi.mock lines in each test file stay one line.
import { makeM02Fake, type M02Fake, type Result, type Row } from './m02Fake';
import { HELD_FOR_BUYER } from '../../lib/marketplace';

export const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
export const OTHER_ORG = 'bbbbbbbb-0000-4000-8000-000000000002';
export const CLIENT_ROLE = 99;
export const UNIT = { rescue: 71, recon: 72, empty: 73, theirs: 81 };
export const KIT = { medkit: 501, comms: 502, scarce: 503, held: 504, archived: 505, noPlace: 506, theirs: 551 };
export const OPS = { open: '10000000-0000-4000-8000-000000000001', classified: '10000000-0000-4000-8000-000000000002', theirs: '10000000-0000-4000-8000-000000000003' };
export const ASK = { open: 'a5c00000-0000-4000-8000-000000000001', theirs: 'a5c00000-0000-4000-8000-000000000009' };

const REQUEST = ['qm:view', 'qm:request'];
const MANAGE = ['qm:view', 'qm:request', 'qm:manage'];
const WH_MANAGE = ['warehouse:view', 'warehouse:request', 'warehouse:manage'];
export const ID = {
    lead: 1, qm: 2, m1: 3, m2: 4, m3: 5, other: 6, client: 7, viewOnly: 8, keeper: 9, moved: 10, departed: 11, deleted: 12, clientInUnit: 13, reconLead: 14, stranger: 21, ownMember: 22,
    whManager: 30, whMember: 31, whClient: 32, qmAdmin: 33, whStranger: 34, fleetWhManager: 35, whView: 36,
};
interface Person { id: number; name: string; organizationId: string; roleId: number; permissions: string[]; unitId?: number | null; deletedAt?: string; departedAt?: string }
export const PEOPLE: Person[] = [
    { id: ID.lead, name: 'Lead Vale', organizationId: ORG, roleId: 5, permissions: REQUEST },
    { id: ID.qm, name: 'Quarter Master', organizationId: ORG, roleId: 3, permissions: [...MANAGE, 'operations:view'] },
    { id: ID.m1, name: 'Pilot One', organizationId: ORG, roleId: 5, permissions: REQUEST, unitId: UNIT.rescue },
    { id: ID.m2, name: 'Pilot Two', organizationId: ORG, roleId: 5, permissions: REQUEST, unitId: UNIT.rescue },
    { id: ID.m3, name: 'Pilot Three', organizationId: ORG, roleId: 5, permissions: REQUEST, unitId: UNIT.rescue },
    { id: ID.other, name: 'Other Member', organizationId: ORG, roleId: 5, permissions: REQUEST, unitId: UNIT.recon },
    // A Client holding everything: refused by the role id, never by what the role holds.
    { id: ID.client, name: 'Client Kade', organizationId: ORG, roleId: CLIENT_ROLE, permissions: MANAGE },
    { id: ID.viewOnly, name: 'View Only', organizationId: ORG, roleId: 5, permissions: ['qm:view'] },
    { id: ID.keeper, name: 'Era Keeper', organizationId: ORG, roleId: 4, permissions: ['admin:data:era'] },
    { id: ID.reconLead, name: 'Recon Lead', organizationId: ORG, roleId: 5, permissions: REQUEST },
    { id: ID.departed, name: 'Departed Pilot', organizationId: ORG, roleId: 5, permissions: REQUEST, unitId: UNIT.rescue, departedAt: '2026-11-01T00:00:00.000Z' },
    { id: ID.deleted, name: 'Deleted Pilot', organizationId: ORG, roleId: 5, permissions: REQUEST, unitId: UNIT.rescue, deletedAt: '2026-11-01T00:00:00.000Z' },
    { id: ID.clientInUnit, name: 'Client In Unit', organizationId: ORG, roleId: CLIENT_ROLE, permissions: [], unitId: UNIT.rescue },
    { id: ID.stranger, name: 'Stranger', organizationId: OTHER_ORG, roleId: 44, permissions: MANAGE },
    { id: ID.ownMember, name: 'Their Member', organizationId: OTHER_ORG, roleId: 44, permissions: REQUEST, unitId: UNIT.theirs },
    { id: ID.whManager, name: 'Ware Keeper', organizationId: ORG, roleId: 3, permissions: WH_MANAGE },
    { id: ID.fleetWhManager, name: 'Ware Flyer', organizationId: ORG, roleId: 3, permissions: [...WH_MANAGE, 'fleet:view'] },
    { id: ID.whMember, name: 'Ware Member', organizationId: ORG, roleId: 5, permissions: ['warehouse:view', 'warehouse:request'] },
    { id: ID.whView, name: 'Ware Viewer', organizationId: ORG, roleId: 5, permissions: ['warehouse:view'] },
    { id: ID.whClient, name: 'Ware Client', organizationId: ORG, roleId: CLIENT_ROLE, permissions: [...WH_MANAGE, ...MANAGE, 'fleet:view'] },
    { id: ID.qmAdmin, name: 'Catalogue Keeper', organizationId: ORG, roleId: 3, permissions: [...MANAGE, 'qm:admin'] },
    { id: ID.whStranger, name: 'Their Keeper', organizationId: OTHER_ORG, roleId: 44, permissions: [...WH_MANAGE, ...MANAGE] },
];
const toUser = (p: Person): Record<string, unknown> => ({
    id: p.id, name: p.name, organizationId: p.organizationId, roleId: p.roleId, permissions: [...p.permissions],
    clearanceLevel: undefined, limitingMarkers: [],
    auth_user_id: `auth-${p.id}`, discordId: `d-${p.id}`, tokensValidFrom: null,
    role: p.roleId === CLIENT_ROLE ? 'Client' : 'Member',
});

export const world = {
    fake: null as unknown as M02Fake,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    /** Every notify() call, as sent. */
    notifies: [] as Array<Record<string, unknown>>,
    /** Every resolve, in order, as sent. */
    resolves: [] as Array<Record<string, unknown>>,
    /** Everything a test wants to see in order (the unit's delete: the resolve before the row goes). */
    order: [] as string[],
    resolveFails: false,
    /** Runs as a notify() lands, before it is recorded (a close racing an owed row). */
    beforeNotify: null as null | ((input: Record<string, unknown>) => void),
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    users: {} as Record<number, Record<string, unknown>>,
    qmOn: true,
    /** Modules this test has turned off. */
    off: [] as string[],
    /** Modules whose switch could not be read (moduleSwitchOf's null). */
    unreadable: [] as string[],
};
const moduleIsOn = (key: string): boolean => !world.off.includes(key) && (key === 'quartermaster' || key === 'logistics' ? world.qmOn : true);

const issueOne = (fake: M02Fake, inventoryId: unknown, a: Row, quantity: unknown): number => {
    const id = fake.nextId();
    const shelf = fake.tables.quartermaster_inventory.find((v) => v.id === inventoryId);
    fake.tables.quartermaster_issuances.push({ id, organization_id: shelf?.organization_id, inventory_id: inventoryId, issued_to_user_id: a.p_issued_to, quantity, status: 'active', operation_uuid: a.p_operation_uuid ?? null, issued_by_user_id: a.p_actor_id, notes: a.p_notes ?? null });
    return id as number;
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
        world.beforeNotify?.(input);
        world.notifies.push(input);
        return { recipientIds: ((input.to as { users?: number[] }).users ?? []), notificationIds: [] };
    },
    resolveNotifications: async (input: Record<string, unknown>) => {
        if (world.resolveFails) throw new Error('resolve failed');
        world.resolves.push(input);
        world.order.push(`resolve:${String(input.sourceId)}`);
        return 1;
    },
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
    isModuleOn: async (_org: string, key: string) => moduleIsOn(key),
    moduleSwitchOf: async (_org: string, key: string) => (world.unreadable.includes(key) ? null : moduleIsOn(key)),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE } }),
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
    isModuleOn: async (_org: string, key: string) => moduleIsOn(key),
    hasFeature: async (_org: string, key: string) => moduleIsOn(key),
    getOrgFeatures: async () => ({ quartermaster: { enabled: world.qmOn } }),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    usersHoldingPermission: async () => ({ ids: [] }),
});

// ── The one function, modelled from its SQL ──
const said = (message: string, details?: string): Result => ({ data: null, error: { code: 'P0001', message, ...(details ? { details } : {}) } });
const UNIT_ASK_RPC = {
    // The short lease a line's writer takes is granted (no other server holds it here).
    try_acquire_cron_lock: (): Result => ({ data: true, error: null }),
    // 036's qm_issue_bulk and qm_issue_direct as far as a read can tell: one `active` issuance per line, each naming the operation it was given.
    qm_issue_bulk: (a: Row, fake: M02Fake): Result => ({ data: (a.p_lines as Row[]).map((l) => issueOne(fake, l.inventory_id, a, l.quantity)), error: null }),
    qm_issue_direct: (a: Row, fake: M02Fake): Result => ({ data: issueOne(fake, a.p_inventory_id, a, a.p_quantity), error: null }),
    qm_overview_stats: (): Result => ({ data: [{ total_items: 9, distinct_skus: 3, items_on_issue: 2, overdue_count: 0, pending_requests: 2 }], error: null }),
    qm_issue_unit_ask: (a: Row, fake: M02Fake): Result => {
        const ask = fake.tables.qm_unit_asks.find((x) => x.id === a.p_ask && x.organization_id === a.p_org);
        if (!ask || ask.status !== 'requested') return said('unit_ask_not_open');
        const members = [...new Set((a.p_members as number[]).filter((m) => m !== null))].sort((x, y) => x - y);
        if (members.length === 0) return said('unit_ask_no_members');
        const live = fake.tables.users.filter((u) => members.includes(u.id as number) && u.organization_id === a.p_org && u.unit_id === ask.unit_id && !u.deleted_at && !u.departed_at);
        if (live.length !== members.length) return said('unit_ask_member_moved');
        const lines = fake.tables.qm_unit_ask_lines.filter((l) => l.ask_id === a.p_ask && l.organization_id === a.p_org).sort((x, y) => Number(x.inventory_id) - Number(y.inventory_id));
        if (lines.length === 0) return said('unit_ask_no_lines');
        const shelf = (id: unknown) => fake.tables.v_qm_inventory_with_qty.find((v) => v.id === id)!;
        for (const l of lines) {
            const v = shelf(l.inventory_id);
            if (v.is_archived || Number(v.quantity_on_hand) < Number(l.quantity_each) * members.length) return said('unit_ask_short', String(l.inventory_id));
        }
        for (const l of lines) {
            const v = shelf(l.inventory_id);
            if (Number(v.quantity_held) > 0 && Number(v.quantity_on_hand) - Number(l.quantity_each) * members.length < Number(v.quantity_held)) return said(HELD_FOR_BUYER);
        }
        const ids: number[] = [];
        for (const m of members) {
            for (const l of lines) {
                const id = fake.nextId();
                ids.push(id);
                shelf(l.inventory_id).quantity_on_hand = Number(shelf(l.inventory_id).quantity_on_hand) - Number(l.quantity_each);
                fake.tables.quartermaster_issuances.push({
                    id, organization_id: a.p_org, inventory_id: l.inventory_id, issued_to_user_id: m, quantity: l.quantity_each, status: 'active',
                    unit_ask_id: a.p_ask, operation_uuid: ask.operation_uuid ?? null, due_back_at: ask.due_back_at ?? null, notes: null, issued_by_user_id: a.p_actor,
                    created_at: '2026-11-05T00:00:00.000Z', updated_at: '2026-11-05T00:00:00.000Z',
                });
            }
        }
        Object.assign(ask, { status: 'issued', decided_by: a.p_actor, decided_at: a.p_now, updated_at: a.p_now });
        return { data: { members, issuances: ids }, error: null };
    },
    logistics_start_era: (a: Row): Result => ({ data: { era_id: 700, number: (a.p_expected as { era: number }).era, kit_lines: 0, stock_lines: 0, issuances_wiped: 0, listings_paused: 0, holders: [], withdrawals_denied: [], requesters: [] }, error: null }),
    qm_record_counts: (): Result => ({ data: [], error: null }),
};

// ── The seed ──
const shelfRow = (id: number, org: string, onHand: number, held = 0, archived = false): Row => ({
    id, organization_id: org, location_id: 701, catalog_id: null, custom_name: `Line ${id}`, quantity_on_hand: onHand, quantity_held: held, quantity_on_issue: 0, is_archived: archived,
});
export const askRow = (over: Row = {}): Row => ({
    id: ASK.open, organization_id: ORG, unit_id: UNIT.rescue, requested_by_user_id: ID.lead, reason: 'For the rescue', operation_uuid: null, due_back_at: null,
    status: 'requested', decided_by: null, decided_at: null, decline_reason: null, created_at: '2026-11-04T10:00:00.000Z', updated_at: '2026-11-04T10:00:00.000Z',
    unit: { id: UNIT.rescue, name: 'Rescue 3' }, requested_by: { id: ID.lead, name: 'Lead Vale', avatar_url: null, rsi_handle: 'vale' },
    ...over,
});
export const lineRow = (ask: string, inv: number, each: number, org = ORG): Row => ({
    id: `${ask}-${inv}`, organization_id: org, ask_id: ask, inventory_id: inv, quantity_each: each,
    inventory: { id: inv, custom_name: `Line ${inv}`, catalog: inv === KIT.medkit ? { name: 'Medkit' } : null },
});
const seed = (): Record<string, Row[]> => ({
    units: [
        { id: UNIT.rescue, organization_id: ORG, name: 'Rescue 3', leader_id: ID.lead },
        { id: UNIT.recon, organization_id: ORG, name: 'Recon', leader_id: ID.reconLead },
        { id: UNIT.empty, organization_id: ORG, name: 'Empty', leader_id: ID.lead },
        { id: UNIT.theirs, organization_id: OTHER_ORG, name: 'Theirs', leader_id: ID.stranger },
    ],
    users: PEOPLE.map((p) => ({
        id: p.id, organization_id: p.organizationId, role_id: p.roleId, deleted_at: p.deletedAt ?? null, departed_at: p.departedAt ?? null, name: p.name, unit_id: p.unitId ?? null,
        created_at: '2026-01-01T00:00:00.000Z', avatar_url: null,
    })),
    roles: [{ id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true }, { id: 2, organization_id: ORG, name: 'Member', is_system: true }],
    quartermaster_inventory: [
        { id: KIT.medkit, organization_id: ORG, is_archived: false, location: { name: 'Armoury', platform_location: { path: 'Stanton > ArcCorp > Area18' } } },
        { id: KIT.comms, organization_id: ORG, is_archived: false, location: { name: 'Bay 3', platform_location: null } },
        { id: KIT.scarce, organization_id: ORG, is_archived: false, location: { name: 'Bay 3', platform_location: null } },
        { id: KIT.held, organization_id: ORG, is_archived: false, location: { name: 'Bay 3', platform_location: null } },
        { id: KIT.archived, organization_id: ORG, is_archived: true, location: { name: 'Bay 3', platform_location: null } },
        { id: KIT.noPlace, organization_id: ORG, is_archived: false, location: null },
        { id: KIT.theirs, organization_id: OTHER_ORG, is_archived: false, location: { name: 'Theirs', platform_location: null } },
    ],
    v_qm_inventory_with_qty: [
        shelfRow(KIT.medkit, ORG, 40), shelfRow(KIT.comms, ORG, 40), shelfRow(KIT.scarce, ORG, 2),
        shelfRow(KIT.held, ORG, 10, 8), shelfRow(KIT.archived, ORG, 40, 0, true), shelfRow(KIT.noPlace, ORG, 9), shelfRow(KIT.theirs, OTHER_ORG, 40),
    ],
    operations: [
        { id: OPS.open, organization_id: ORG, owner_id: ID.qm, clearance_level: 0, status: 'Planning' },
        { id: OPS.classified, organization_id: ORG, owner_id: 777, clearance_level: 9, status: 'Planning' },
        { id: OPS.theirs, organization_id: OTHER_ORG, owner_id: ID.stranger, clearance_level: 0, status: 'Planning' },
    ],
    operation_limiting_markers: [],
    member_suspensions: [],
    organization_bans: [],
    quartermaster_issuances: [],
    qm_unit_asks: [askRow({ id: ASK.theirs, organization_id: OTHER_ORG, unit_id: UNIT.theirs, requested_by_user_id: ID.stranger, unit: { id: UNIT.theirs, name: 'Theirs' } })],
    qm_unit_ask_lines: [lineRow(ASK.theirs, KIT.theirs, 1, OTHER_ORG)],
    org_eras: [],
    government_order_scopes: [],
    government_orders: [],
    personnel_positions: [],
    settings: [],
});

export function resetWorld(): void {
    world.fake = makeM02Fake(seed(), {
        rpc: UNIT_ASK_RPC,
        uuidIdTables: ['operations', 'organizations', 'qm_unit_asks', 'qm_unit_ask_lines', 'logistics_supply_asks', 'logistics_supply_offers', 'warehouse_movements'],
        uniques: {
            // 044's three partial uniques: one open ask per line, one live offer per member per ask.
            logistics_supply_asks: (r) => ((r.status ?? 'open') === 'open' ? `${String(r.organization_id)}|${String(r.store)}|${String(r.qm_catalog_id ?? '')}|${String(r.location_id ?? '')}|${String(r.warehouse_stock_id ?? '')}` : null),
            logistics_supply_offers: (r) => ((r.status ?? 'offered') === 'offered' ? `${String(r.ask_id)}|${String(r.member_id)}` : null),
        },
    });
    world.users = Object.fromEntries(PEOPLE.map((p) => [p.id, toUser(p)]));
    world.audits = [];
    world.notifies = [];
    world.resolves = [];
    world.order = [];
    world.resolveFails = false;
    world.beforeNotify = null;
    world.broadcasts = [];
    world.qmOn = true;
    world.off = [];
    world.unreadable = [];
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
export const dataOf = <T = Record<string, unknown>>(res: { body: Record<string, unknown> | undefined }): T => (res.body as { data: T }).data;
export const asks = (): Row[] => world.fake.tables.qm_unit_asks.filter((a) => a.organization_id === ORG);
export const lines = (): Row[] => world.fake.tables.qm_unit_ask_lines.filter((a) => a.organization_id === ORG);
export const issuances = (): Row[] => world.fake.tables.quartermaster_issuances;
export const owedRows = () => world.notifies.filter((n) => n.kind === 'action');
export const resolvesOf = (askId: string) => world.resolves.filter((r) => r.source === 'qm_unit_ask' && r.sourceId === askId);
export const SEED_OPEN = (over: Row = {}, kit: Array<[number, number]> = [[KIT.medkit, 2], [KIT.comms, 1]]) => {
    const row = askRow(over);
    world.fake.tables.qm_unit_asks.push(row);
    for (const [inv, each] of kit) world.fake.tables.qm_unit_ask_lines.push(lineRow(row.id as string, inv, each));
    return row;
};
