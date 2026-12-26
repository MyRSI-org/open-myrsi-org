// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Client role is placed by the seeder's flag, and an unplaced one fails closed everywhere
// =============================================================================
//   - placement (lib/clientRolePlacement.ts, through lib/db/common.ts getSystemRoles): the one is_system role named
//     Client, or a RENAMED system Client where Member, Dispatcher and Admin each sit on one of exactly four system roles;
//     never by id order, never a custom role named Client, never the org's first role;
//   - unplaced, every gate kind refuses (an action, a subset, an audience, a notice) and the reason is logged;
//   - placed, a member who is not a Client is refused by none of them;
// The REAL getSystemRoles / isClientCaller / placedClientRoleId over a row store of roles and users.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    ctx: null as any,
    user: null as any,
    ran: [] as string[],
    audits: [] as any[],
    warns: [] as Array<{ msg: string; fields: Record<string, unknown> }>,
}));

vi.mock('../lib/log.js', () => {
    const logger: Record<string, unknown> = {
        warn: (msg: string, fields: Record<string, unknown> = {}) => { h.warns.push({ msg, fields }); },
        info: () => undefined, error: () => undefined, debug: () => undefined, trace: () => undefined, fatal: () => undefined,
    };
    logger.child = () => logger;
    return { log: logger, logger };
});
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx, contextForOrg: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id ?? 5 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', async () => {
    const common = await import('../lib/db/common');
    return {
        // The real Client discriminators over the row store.
        isClientCaller: common.isClientCaller,
        isClientCallerFailClosed: common.isClientCallerFailClosed,
        isClientCallerFailOpen: common.isClientCallerFailOpen,
        placedClientRoleId: common.placedClientRoleId,
        getSystemRoles: common.getSystemRoles,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        getUserByAuthId: async () => h.user,
        resolveActingUser: async (u: any) => u,
        hasFeature: async () => true,
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => true,
        getOrgFeatures: async () => ({}),
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    };
});
vi.mock('../api/actions/duty', () => ({ dutyActions: { 'duty:start': async () => { h.ran.push('duty:start'); return { ok: true }; } } }));

const { makeRowStore } = await import('./fixtures/upliftRowStore');
const { mockRes } = await import('./fixtures/maintenanceDispatcher');
const { placeClientRole } = await import('../lib/clientRolePlacement');
const { getSystemRoles, isClientCaller } = await import('../lib/db/common');
const { cache } = await import('../lib/cache');
const services = (await import('../api/services')).default;
const { fullPermissionMap, perUserActionLimiter } = await import('../api/services');
const { assertSubsetReadable, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const { resolveAudience } = await import('../lib/db/notificationAudience');
const { notify } = await import('../lib/db/notifications');
const { getDutyReading } = await import('../lib/db/duty');
const { unvotedChamber } = await import('../lib/db/government/govClock');
const { appointPositionHolder, unseatableWinners } = await import('../lib/db/government/internal');
const { systemClientRoleId, requireSystemClientRoleId } = await import('../lib/db/uplift/steps/roles');
const { clientRoleIdOf: windowsClientRoleIdOf } = await import('../lib/db/uplift/steps/governmentWindows');
const { clientRoleHoldsPermission } = await import('../lib/db/uplift/notices');
const { UpliftStepError } = await import('../lib/db/uplift/types');

type RoleSeed = { id: number; name: string; is_system: boolean };
const sys = (id: number, name: string): RoleSeed => ({ id, name, is_system: true });
const custom = (id: number, name: string): RoleSeed => ({ id, name, is_system: false });

// The seeded four, named as the seeder names them.
const SEEDED = [sys(10, 'Client'), sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin')];
// The system Client renamed, the four out of id order (the lowest id is the Admin), and a custom role named Client beside them.
const RENAMED = [sys(20, 'Admin'), sys(21, 'Member'), sys(22, 'Customers'), sys(23, 'Dispatcher'), custom(30, 'Client')];
// Shapes that place nothing: the Client deleted (a custom "Client" and the org's first role are not it), two renamed, two named Client.
const UNPLACED: Record<string, RoleSeed[]> = {
    'the system Client gone, a custom role named Client left': [sys(11, 'Member'), sys(12, 'Dispatcher'), sys(13, 'Admin'), custom(30, 'Client')],
    'the Client and the Member both renamed': [sys(10, 'Customers'), sys(11, 'Crew'), sys(12, 'Dispatcher'), sys(13, 'Admin')],
    'two system roles named Client': [...SEEDED, sys(14, 'client')],
};

let n = 0;
let ORG = '';
const MEMBER_ID = 1;
const CLIENT_ID = 2;
const roleOf = (roles: RoleSeed[], name: string) => roles.find((r) => r.name === name)?.id ?? 99;

function seed(roles: RoleSeed[], clientRoleId: number, memberRoleId: number, extra: Record<string, Array<Record<string, unknown>>> = {}) {
    ORG = `11111111-1111-4111-8111-${String(++n).padStart(12, '0')}`;
    cache.invalidate(`system_roles:${ORG}`);
    const store = makeRowStore({
        roles: roles.map((r) => ({ ...r, organization_id: ORG, description: null })),
        users: [
            { id: MEMBER_ID, organization_id: ORG, role_id: memberRoleId, deleted_at: null, departed_at: null, name: 'Member', display_name: null },
            { id: CLIENT_ID, organization_id: ORG, role_id: clientRoleId, deleted_at: null, departed_at: null, name: 'Client', display_name: null },
        ],
        ...extra,
    });
    h.store = store as unknown as typeof h.store;
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    return store;
}

const DUTY_PERM = fullPermissionMap['duty:start'];
const SUBSET = SUBSET_DENIED_TO_CLIENTS[0];
const SUBSET_PERM = (SUBSET_REQUIRED_PERMISSION as Record<string, string | undefined>)[SUBSET];
const person = (id: number, roleId: number) => ({
    id, organizationId: ORG, roleId, role: 'Member', permissions: [DUTY_PERM, ...(SUBSET_PERM ? [SUBSET_PERM] : [])],
    tokensValidFrom: null, discordId: '300000000000000003', auth_user_id: null,
});

async function dispatch(action: string, as: ReturnType<typeof person>) {
    h.user = as;
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload: {} }, headers: { cookie: 'myrsi_session=tok' } } as never, res);
    return res as unknown as { statusCode: number; body: { message?: string } };
}

// The org voice (the emergency message's alone) is the one notify() drops Clients from, by the role id.
const notice = (to: number[]) => ({ organizationId: ORG, to: { users: to }, kind: 'fyi' as const, category: 'emergency' as const, voice: 'org' as const, source: 'eam', sourceId: '00000000-0000-4000-8000-000000000001', type: 'eam', title: 'A notice', push: false as const });
const noticeRows = (store: ReturnType<typeof makeRowStore>) => (store.tables.notifications ?? []).map((r) => r.user_id);

beforeEach(() => {
    h.ran = [];
    h.audits = [];
    h.warns = [];
    perUserActionLimiter._reset();
});

describe('placement: the seeder\'s flag, never a name an org can make, id order or the first role', () => {
    it('the one system role named Client', () => {
        expect(placeClientRole(SEEDED)).toEqual({ placed: { id: 10, name: 'Client' } });
    });

    it('a renamed system Client is still placed: the role left when Member, Dispatcher and Admin each sit on one of four', () => {
        expect(placeClientRole(RENAMED)).toEqual({ placed: { id: 22, name: 'Customers' } });
    });

    it('nothing else is placed, and says why', () => {
        expect(placeClientRole(UNPLACED['the system Client gone, a custom role named Client left'])).toEqual({ unplaced: 'none' });
        expect(placeClientRole(UNPLACED['the Client and the Member both renamed'])).toEqual({ unplaced: 'none' });
        expect(placeClientRole(UNPLACED['two system roles named Client'])).toEqual({ unplaced: 'ambiguous' });
        expect(placeClientRole([])).toEqual({ unplaced: 'no_roles' });
    });

    it('the runtime places a renamed Client: its holder is a Client, the member and the lowest-id Admin are not', async () => {
        seed(RENAMED, 22, 21);
        expect((await getSystemRoles(ORG)).client).toEqual({ id: 22, name: 'Customers' });
        expect(await isClientCaller(ORG, { roleId: 22 })).toBe(true);
        expect(await isClientCaller(ORG, { roleId: 21 })).toBe(false);
        expect(await isClientCaller(ORG, { roleId: 20 })).toBe(false);
        expect(await isClientCaller(ORG, { roleId: 30 })).toBe(false);
    });

    it('the uplift places it by the same rule (the steps never import the runtime)', () => {
        const rows = RENAMED.map((r) => ({ ...r }));
        expect(systemClientRoleId(rows)).toBe(22);
        expect(windowsClientRoleIdOf(rows)).toBe(22);
        for (const shape of Object.values(UNPLACED)) {
            expect(systemClientRoleId(shape)).toBeNull();
            expect(windowsClientRoleIdOf(shape)).toBeNull();
            expect(() => requireSystemClientRoleId(shape)).toThrow(UpliftStepError);
        }
    });

    it("the uplift's drift guard asks the renamed Client, not the lowest-id role, and refuses an unplaced one", async () => {
        const store = seed(RENAMED, 22, 21, {
            permissions: [{ id: 7, name: 'gov:participate' }],
            role_permissions: [{ role_id: 22, permission_id: 7 }],
        });
        expect(await clientRoleHoldsPermission(store.client, ORG, 'gov:participate')).toBe(true);
        const unplaced = seed(UNPLACED['the Client and the Member both renamed'], 10, 12, { permissions: [{ id: 7, name: 'gov:participate' }], role_permissions: [] });
        await expect(clientRoleHoldsPermission(unplaced.client, ORG, 'gov:participate')).rejects.toThrow(UpliftStepError);
    });
});

describe('placed (renamed): nobody but the Client is refused', () => {
    beforeEach(() => { seed(RENAMED, 22, 21); });

    it('an action: the Client is refused, the member runs it', async () => {
        const refused = await dispatch('duty:start', person(CLIENT_ID, 22));
        expect(refused.statusCode).toBe(403);
        expect(refused.body.message).toBe('This area is not available to clients.');
        expect(h.ran).toEqual([]);
        expect((await dispatch('duty:start', person(MEMBER_ID, 21))).statusCode).toBe(200);
        expect(h.ran).toEqual(['duty:start']);
    });

    it('a subset: the Client is refused, the member passes', async () => {
        expect(await assertSubsetReadable(h.ctx, person(CLIENT_ID, 22), SUBSET)).not.toBeNull();
        expect(await assertSubsetReadable(h.ctx, person(MEMBER_ID, 21), SUBSET)).toBeNull();
    });

    it('an audience and a notice: the member is told, the Client is not', async () => {
        expect(await resolveAudience(ORG, { users: [MEMBER_ID, CLIENT_ID] }, { excludeClients: true })).toEqual([MEMBER_ID]);
        const store = seed(RENAMED, 22, 21);
        await notify(notice([MEMBER_ID, CLIENT_ID]));
        expect(noticeRows(store)).toEqual([MEMBER_ID]);
    });

    it('nothing is logged as unplaced', async () => {
        await isClientCaller(ORG, { roleId: 21 });
        expect(h.warns.filter((w) => w.msg.includes('Client role cannot be placed'))).toEqual([]);
    });
});

describe.each(Object.entries(UNPLACED))('unplaced (%s): every gate kind fails closed, with a logged reason', (_shape, roles) => {
    const memberRole = roleOf(roles, 'Dispatcher');
    let store: ReturnType<typeof makeRowStore>;
    beforeEach(() => { store = seed(roles, 999, memberRole); });

    it('an action: a member holding the permission is refused as a Client, and nothing runs', async () => {
        const res = await dispatch('duty:start', person(MEMBER_ID, memberRole));
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.ran).toEqual([]);
    });

    it('a subset: a member holding the permission is refused', async () => {
        expect(await assertSubsetReadable(h.ctx, person(MEMBER_ID, memberRole), SUBSET)).not.toBeNull();
    });

    it('an audience: refused, never sent on a guess', async () => {
        await expect(resolveAudience(ORG, { users: [MEMBER_ID] }, { excludeClients: true })).rejects.toThrow(/Client role could not be placed/);
    });

    it('a notice: nothing is written', async () => {
        await expect(notify(notice([MEMBER_ID]))).rejects.toThrow(/Client role could not be placed/);
        expect(noticeRows(store)).toEqual([]);
    });

    it('the reason is logged once a minute per org, however many gates ask', async () => {
        await isClientCaller(ORG, { roleId: memberRole });
        await isClientCaller(ORG, { roleId: memberRole });
        const said = h.warns.filter((w) => w.msg.includes('Client role cannot be placed'));
        expect(said).toHaveLength(1);
        expect(said[0].fields).toMatchObject({ organizationId: ORG, reason: roles.length === 5 ? 'ambiguous' : 'none' });
    });
});

describe('the hand-rolled exclusions fail closed', () => {
    const FUTURE = '2999-01-01T00:00:00.000Z';
    const shifts = () => ({
        duty_shifts: [
            { id: 1, organization_id: ORG, user_id: MEMBER_ID, ended_at: null, ends_at: FUTURE },
            { id: 2, organization_id: ORG, user_id: CLIENT_ID, ended_at: null, ends_at: FUTURE },
        ],
    });

    it('the duty reading counts the member and not the Client; unplaced, the reading is not taken (never counted with Clients in)', async () => {
        seed(RENAMED, 22, 21);
        h.store = makeRowStore({ ...(h.store as unknown as ReturnType<typeof makeRowStore>).tables, ...shifts() }) as unknown as typeof h.store;
        expect(await getDutyReading(ORG, { mode: 'availability' })).toEqual({ mode: 'availability', onDutyCount: 1 });
        seed(UNPLACED['the Client and the Member both renamed'], 10, 12);
        h.store = makeRowStore({ ...(h.store as unknown as ReturnType<typeof makeRowStore>).tables, ...shifts() }) as unknown as typeof h.store;
        expect(await getDutyReading(ORG, { mode: 'availability' })).toEqual({ mode: 'availability', onDutyCount: 0, unknown: true });
    });

    const chamber = () => ({
        government_positions: [{ id: 1, organization_id: ORG, can_vote_legislation: true }],
        government_position_holders: [
            { id: 1, organization_id: ORG, position_id: 1, user_id: MEMBER_ID, ended_at: null, term_ends_at: null },
            { id: 2, organization_id: ORG, position_id: 1, user_id: CLIENT_ID, ended_at: null, term_ends_at: null },
        ],
        government_legislation_votes: [],
    });

    it("a stalled bill's chamber is told without the Client; unplaced, nobody is told on a guess", async () => {
        seed(RENAMED, 22, 21);
        h.store = makeRowStore({ ...(h.store as unknown as ReturnType<typeof makeRowStore>).tables, ...chamber() }) as unknown as typeof h.store;
        expect(await unvotedChamber(ORG, 5, new Date().toISOString())).toEqual([MEMBER_ID]);
        seed(UNPLACED['the Client and the Member both renamed'], 10, 12);
        h.store = makeRowStore({ ...(h.store as unknown as ReturnType<typeof makeRowStore>).tables, ...chamber() }) as unknown as typeof h.store;
        await expect(unvotedChamber(ORG, 5, new Date().toISOString())).rejects.toThrow(/Client role cannot be placed/);
    });

    it('an appointment and an election\'s winners refuse while the Client cannot be placed; nothing is seated', async () => {
        const store = seed(UNPLACED['the Client and the Member both renamed'], 10, 12);
        const err = await appointPositionHolder({ positionId: 3, userId: MEMBER_ID }, ORG, { id: 9, permissions: ['gov:manage'] } as never).catch((e) => e);
        expect(err).toMatchObject({ clientCode: 'CLIENT_ROLE_UNPLACED', httpStatus: 503 });
        await expect(unseatableWinners(ORG, [MEMBER_ID])).rejects.toThrow(/Client role cannot be placed/);
        expect(store.writes()).toEqual([]);
    });

    it('placed (renamed): the Client is not seatable and the member is', async () => {
        seed(RENAMED, 22, 21);
        expect(await unseatableWinners(ORG, [MEMBER_ID, CLIENT_ID])).toEqual([CLIENT_ID]);
    });
});
