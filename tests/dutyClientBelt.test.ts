import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Client belt, by the system Client ROLE ID, whatever the role holds.
//   - the board's crews are withheld from a Client in the boot bundle, `main` and the `duty` subset: each read hands
//     getDutyBoard the org's Client role id (the board's own gate, lib/db/dutyCrews.ts seesElements, is REAL here), and a
//     member on another role reads them;
//   - `duty_mode_preview` is Client-refused (SUBSET_DENIED_TO_CLIENTS) above its admin:config:branding gate, and refused
//     to a member without that permission;
//   - every crew verb is refused by the `duty:` namespace (CLIENT_DENIED_NAMESPACES) before any handler runs.
// The REAL api/query.ts and api/services.ts, lib/db mocked at the barrel (tests/releaseBriefingBoot.test.ts's harness).
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    boards: [] as Array<{ viewer: any; opts: any }>,
    previews: 0,
    calls: [] as string[],
}));

const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: () => anyBuilder(() => ({ data: [], error: null })) },
    isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === CLIENT_ROLE,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db', async () => {
    const { seesElements } = await import('../lib/db/dutyCrews');
    const crew = { id: 'c0c0c0c0-0000-4000-8000-000000000001', kind: 'crew', callsign: 'Rescue 1', capability: null, members: [], state: 'free', standsDownAt: null, net: null };
    return (await import('./helpers/settingsReadsMock')).withSettingsReads({
        isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
        supabase: anyBuilder(() => ({ count: 1, data: { id: 4 }, error: null })),
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getLandingStats: async () => ({}),
        getUserById: async () => h.user,
        getUserByAuthId: async () => h.user,
        resolveActingUser: async (u: any) => u,
        findActiveBan: async () => null,
        getBanNotice: async () => null,
        getAllSettings: async () => ({ brandingConfig: { name: 'Org', iconUrl: '/icon.svg', dutyMode: 'elements' } }),
        getSystemRoles: async () => ({ client: { id: CLIENT_ROLE }, admin: { id: 4 } }),
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getActiveTenantNotices: async () => [],
        getReleaseBriefing: async () => null,
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => true,
        getFullOperationDetails: async () => null,
        getState: async () => ({ users: [], onDutyCount: 1, dutyMode: 'elements' }),
        getMainState: async () => ({ users: [], onDutyCount: 1, dutyMode: 'elements' }),
        // The board as getDutyBoard builds it, its element gate the REAL seesElements on what the read handed it.
        getDutyBoard: async (_org: string, viewer: any, opts: any = {}) => {
            h.boards.push({ viewer, opts });
            return { mode: 'elements', onDutyCount: 1, shifts: [], ...(seesElements(viewer, opts.clientRoleId) ? { elements: [crew] } : { elementsWithheld: true }) };
        },
        getDutyModePreview: async () => { h.previews += 1; return { liveCrews: 1, crewMembers: 2, slotsNext7Days: 0, openGaps: 0 }; },
        formCrew: async () => { h.calls.push('formCrew'); return {}; },
        joinCrew: async () => { h.calls.push('joinCrew'); return {}; },
        leaveCrew: async () => { h.calls.push('leaveCrew'); return {}; },
        setSeat: async () => { h.calls.push('setSeat'); return {}; },
        setCrew: async () => { h.calls.push('setCrew'); return {}; },
        setElementHull: async () => { h.calls.push('setElementHull'); return {}; },
        standDownOwnCrew: async () => { h.calls.push('standDownOwnCrew'); return {}; },
        standDownCrewByOfficer: async () => { h.calls.push('standDownCrewByOfficer'); return {}; },
    });
});

const query = (await import('../api/query')).default;
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const services = await import('../api/services');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const EVERYTHING = ['user:toggle_duty', 'request:dispatch', 'fleet:view', 'admin:config:branding', 'admin:access'];
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: 'u' };
const CLIENT = { ...base, id: 5, roleId: CLIENT_ROLE, role: 'Client', permissions: EVERYTHING };
const MEMBER = { ...base, id: 8, roleId: 2, role: 'Member', permissions: ['user:toggle_duty'] };
const ADMIN = { ...base, id: 9, roleId: 4, role: 'Admin', permissions: EVERYTHING };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
const wire = (body: unknown) => JSON.parse(JSON.stringify(body ?? null));
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const READS: Array<[string, Record<string, string>, (body: any) => any]> = [
    ['the boot bundle', { target: 'initial-state' }, (b) => b.duty],
    ['main', { target: 'state', subset: 'main' }, (b) => b.duty],
    ['the duty subset', { target: 'state', subset: 'duty' }, (b) => b],
];

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'org' };
    h.boards = [];
    h.previews = 0;
    h.calls = [];
    cache.clear();
});

describe("the board's crews, by the Client ROLE ID", () => {
    for (const [name, q, dutyOf] of READS) {
        it(`${name}: a Client holding every permission reads no crew; a member does`, async () => {
            h.user = { ...CLIENT };
            const asClient = await read(q);
            expect(asClient.statusCode).toBe(200);
            expect(h.boards.at(-1)!.opts.clientRoleId).toBe(CLIENT_ROLE);
            const clientDuty = dutyOf(wire(asClient.body));
            expect(clientDuty.elementsWithheld).toBe(true);
            expect(clientDuty).not.toHaveProperty('elements');
            expect(JSON.stringify(clientDuty)).not.toContain('Rescue 1');

            h.user = { ...MEMBER };
            const asMember = await read(q);
            expect(dutyOf(wire(asMember.body)).elements).toHaveLength(1);
        });
    }
});

describe('duty_mode_preview', () => {
    it('is in SUBSET_DENIED_TO_CLIENTS and gated on admin:config:branding', () => {
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('duty_mode_preview');
        expect(SUBSET_REQUIRED_PERMISSION.duty_mode_preview).toBe('admin:config:branding');
    });

    it('a Client holding admin:config:branding is refused; the reader never runs', async () => {
        h.user = { ...CLIENT };
        const res = await read({ target: 'state', subset: 'duty_mode_preview' });
        expect(res.statusCode).toBe(403);
        expect(h.previews).toBe(0);
    });

    it('a member without the setting is refused; an admin reads the counts', async () => {
        h.user = { ...MEMBER };
        expect((await read({ target: 'state', subset: 'duty_mode_preview' })).statusCode).toBe(403);
        h.user = { ...ADMIN };
        const res = await read({ target: 'state', subset: 'duty_mode_preview' });
        expect(res.statusCode).toBe(200);
        expect(wire(res.body)).toMatchObject({ liveCrews: 1, crewMembers: 2 });
    });
});

describe('the crew verbs, by the namespace', () => {
    it('a Client holding every permission reaches no crew handler', async () => {
        h.user = { ...CLIENT };
        for (const a of ['duty:form_crew', 'duty:join_crew', 'duty:leave_crew', 'duty:set_seat', 'duty:set_crew', 'duty:set_hull', 'duty:stand_down', 'duty:stand_down_crew']) {
            expect((await dispatch(a, { elementId: 'c0c0c0c0-0000-4000-8000-000000000001', callsign: 'Rescue 1' })).statusCode, a).toBe(403);
        }
        expect(h.calls).toEqual([]);
    });
});
