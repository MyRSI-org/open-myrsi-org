import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeOfficeGrantsDb } from './fixtures/officeGrantsDb';

// =============================================================================
// The member's own record carries their office grants; nobody else's does
// =============================================================================
// The acting member is resolved once per request (the REAL lib/db/officeGrants.ts resolveActingUser here, over a row
// store), and every path that hands a member their OWN record carries the result: the boot's `currentUser`, the login
// result, user_detail?id=self and their own row on the roster. Each carries `officePermissions` (what only an office
// gives them), so the client can keep the rules that stay on ROLE grants (the notice audience, EAM receipt) on the role.
// No other member's row ever carries an office grant or `officePermissions`, and no other member is ever resolved: the
// roster is toUser's role-only read.

const ORG = 'org-1';

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    self: null as unknown,
    other: null as unknown,
}));

function sbBuilder() {
    const b: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: (v: unknown) => unknown) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return {
        ...actual,
        verifyToken: () => ({ userId: 42 }),
        tokenIssuedAt: () => new Date('2026-09-20T00:00:00.000Z'),
        signToken: (c: { userId: number }) => `tok-for-${c.userId}`,
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));
vi.mock('../lib/radio', () => ({}));
vi.mock('../lib/discord', () => ({
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: '123', username: 'nova', global_name: 'Nova' }),
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 3, name: 'Member' } }),
    };
});
vi.mock('../lib/db', async () => {
    const officeGrants = await import('../lib/db/officeGrants');
    return (await import('./helpers/settingsReadsMock')).withSettingsReads({
        supabase: sbBuilder(),
        isClientCaller: async (_o: unknown, u: { roleId?: number } | null) => u?.roleId === 1,
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getAllSettings: async () => ({ brandingConfig: { name: 'Org', iconUrl: '/icon.svg' } }),
        // An Admin role, so the boot's set-up probe (db.supabase, the stub above) finds the org set up.
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 3, name: 'Member' }, admin: { id: 4, name: 'Admin' } }),
        getActiveTenantNotices: async () => [],
        getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }),
        getReleaseBriefing: async () => ({ seen: true, notices: [] }),
        isModuleOn: async () => true,
        hasFeature: async () => true,
        isGovernmentEnabled: async () => true,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        findActiveBan: async () => null,
        getBanNotice: async () => null,
        isDiscordIdBanned: async () => false,
        // Every read of a member by id is the role-only toUser object (the roster, user_detail, the session).
        getUserById: async (id: number) => (id === 42 ? h.self : h.other),
        // user_detail's member read, its statement started beside the gates and finished past them.
        startUserDetailRead: (id: number) => ({ finish: async () => (id === 42 ? h.self : h.other) }),
        getUserByAuthId: async () => h.self,
        resolveActingUser: officeGrants.resolveActingUser,
        // The roster: role-only rows, the caller's among them.
        getState: async () => ({ users: [h.self, h.other], onDutyCount: 0, requests: [] }),
        getMainState: async () => ({ users: [h.self, h.other] }),
        findUserByDiscordId: async () => h.self,
        refreshUserAvatar: async () => undefined,
    });
});

const query = (await import('../api/query')).default;
const { authActions } = await import('../api/actions/auth');
const { toUser } = await import('../lib/db/mappers');

const member = (id: number, grants: string[]) => toUser({
    id, organization_id: ORG, discord_id: '123', name: `M${id}`, avatar_url: 'https://cdn.example/avatar.png', created_at: '2026-01-01T00:00:00Z',
    role_id: 3, role: { id: 3, name: 'Member', description: null, role_permissions: grants.map((name) => ({ permission: { name } })) },
} as unknown as Parameters<typeof toUser>[0]);

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> } = { statusCode: 0, body: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    res.cookie = () => res;
    return res;
}
async function get(q: Record<string, unknown>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}

const ROLE_GRANTS = ['gov:view', 'request:accept'];

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'acme' };
    h.db = makeOfficeGrantsDb({
        office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['intel:view'], updated_at: '2026-10-01T00:00:00+00:00' }],
        government_positions: [{ id: 10, organization_id: ORG, name: 'Spymaster', archived_at: null, permissions_granted: ['intel:view'] }],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 10, user_id: 42, ended_at: null, term_ends_at: null },
            // The other member sits in the same office: their row must still never carry the grant.
            { id: 101, organization_id: ORG, position_id: 10, user_id: 43, ended_at: null, term_ends_at: null },
        ],
    });
    h.self = member(42, ROLE_GRANTS);
    h.other = member(43, ROLE_GRANTS);
});

const rosterRow = (body: Record<string, unknown>, id: number) => ((body.users ?? []) as Array<{ id: number }>).find((u) => u.id === id) as Record<string, unknown> | undefined;

describe('the member\'s own record carries their office grants', () => {
    it('the boot: currentUser has the grant and says it came from an office', async () => {
        const res = await get({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        const me = res.body.currentUser as Record<string, unknown>;
        expect(me.permissions).toEqual([...ROLE_GRANTS, 'intel:view']);
        expect(me.officePermissions).toEqual(['intel:view']);
    });

    it('the boot roster: their own row agrees with currentUser; another member\'s row never carries a grant', async () => {
        const res = await get({ target: 'initial-state' });
        const mine = rosterRow(res.body, 42);
        expect(mine?.permissions).toEqual([...ROLE_GRANTS, 'intel:view']);
        expect(mine?.officePermissions).toEqual(['intel:view']);
        const theirs = rosterRow(res.body, 43);
        expect(theirs).toBeDefined();
        expect(theirs?.officePermissions).toBeUndefined();
        expect(theirs?.permissions).toBeUndefined();
        // Only the caller was resolved: one seat read, for member 42.
        const seatReads = h.db.reads('government_position_holders');
        expect(seatReads).toHaveLength(1);
        expect(seatReads[0].preds).toContainEqual({ op: 'eq', col: 'user_id', val: 42 });
    });

    it('user_detail for self carries it; for another member it never does', async () => {
        const self = await get({ target: 'state', subset: 'user_detail', id: '42' });
        expect(self.statusCode).toBe(200);
        expect(self.body.permissions).toEqual([...ROLE_GRANTS, 'intel:view']);
        expect(self.body.officePermissions).toEqual(['intel:view']);
        const other = await get({ target: 'state', subset: 'user_detail', id: '43' });
        expect(other.statusCode).toBe(200);
        expect(other.body.officePermissions).toBeUndefined();
        expect(other.body.permissions).toBeUndefined();
    });

    it('the switch off: every self path is role-only, with no office grants named', async () => {
        h.db.tables.office_grant_policy[0].grants_enabled = false;
        const boot = await get({ target: 'initial-state' });
        const me = boot.body.currentUser as Record<string, unknown>;
        expect(me.permissions).toEqual(ROLE_GRANTS);
        expect(me.officePermissions).toEqual([]);
        expect(rosterRow(boot.body, 42)?.permissions).toEqual(ROLE_GRANTS);
    });

    it('the login result carries it too', async () => {
        const out = await authActions['auth:discord_callback']({ code: 'c', redirectUri: 'https://acme.myrsi.org', organizationId: ORG, state: 's' } as never) as { user: Record<string, unknown> };
        expect(out.user.permissions).toEqual([...ROLE_GRANTS, 'intel:view']);
        expect(out.user.officePermissions).toEqual(['intel:view']);
    });
});

describe('officeGrantsUntil rides the same carrier', () => {
    it("the boot, the caller's roster row and user_detail for self say when the giving seat ends; another member's row never does", async () => {
        const ends = new Date(Date.now() + 3 * 3_600_000).toISOString();
        h.db.tables.government_position_holders[0].term_ends_at = ends;
        h.db.tables.government_position_holders[1].term_ends_at = ends;
        const boot = await get({ target: 'initial-state' });
        expect((boot.body.currentUser as Record<string, unknown>).officeGrantsUntil).toBe(ends);
        expect(rosterRow(boot.body, 42)?.officeGrantsUntil).toBe(ends);
        expect(rosterRow(boot.body, 43)?.officeGrantsUntil).toBeUndefined();
        const self = await get({ target: 'state', subset: 'user_detail', id: '42' });
        expect(self.body.officeGrantsUntil).toBe(ends);
        const other = await get({ target: 'state', subset: 'user_detail', id: '43' });
        expect(other.body.officeGrantsUntil).toBeUndefined();
    });
});
