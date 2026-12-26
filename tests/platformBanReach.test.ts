import { describe, it, expect, vi, beforeEach } from 'vitest';

// Every door asks the platform ban beside the org ban (lib/live/admit.ts and api/query.ts): a banned person's session is
// answered as ended wherever it is shown, ban-notice acts included; a ban that could not be told is a fault to try again,
// never a pass and never said to be a ban; a member with no Discord id is asked nothing.
const h = vi.hoisted(() => ({
    user: null as any,
    asked: [] as unknown[],
    banned: new Set<string>(),
    down: false,
    audits: [] as string[],
    notices: 0,
}));
vi.mock('../lib/db/platformBanList.js', () => ({
    platformBanned: async (id: string | null | undefined) => {
        h.asked.push(id ?? null);
        if (h.down) throw new Error('could not tell');
        return !!id && h.banned.has(id);
    },
    forgetPlatformBans: () => undefined,
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: { event: string }) => { h.audits.push(r.event); }, auditLog: vi.fn() }));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (o) => ({ ...(await o<object>()), verifyToken: () => ({ userId: 5 }), tokenIssuedAt: () => new Date(0) }));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, keepSession: null, degraded: false }),
    getAllSettings: async () => ({ brandingConfig: { name: 'Lyra' } }),
    getAllPricingTiers: async () => [],
    getUserById: async () => h.user,
    findActiveBan: async () => null,
    getBanNotice: async () => { h.notices++; return null; },
    resolveActingUser: async (u: unknown) => u,
    getState: async () => { throw new Error('the bundle was built'); },
    getPublicPageData: async () => ({ page: true }),
    // The boot's setup probe: this org has its Admin.
    getSystemRoles: async () => ({ admin: { id: 4, name: 'Admin' }, client: { id: 1, name: 'Client' } }),
    supabase: { from: () => { const b: any = { select: () => b, eq: () => b, is: () => b, not: () => b, then: (ok: (v: unknown) => unknown) => ok({ data: null, count: 1, error: null }) }; return b; } },
}));

const { admitResolvedMember } = await import('../lib/live/admit');
const query = (await import('../api/query')).default;
const { mockRes } = await import('./fixtures/maintenanceDispatcher');

const CTX = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth' };
const DISCORD = '300000000000000003';
const admit = (banExempt = false) => admitResolvedMember({ ctx: CTX as never, user: h.user, actorIp: undefined, action: 'ban:my_notice', banExempt, enforcement: 'skip' });
async function get(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res);
    return { status: res.statusCode, body: res.body };
}
const ENDED = { force_logout: true };

beforeEach(() => {
    Object.assign(h, { asked: [], banned: new Set(), down: false, audits: [], notices: 0 });
    h.user = { id: 5, organizationId: 'org-1', roleId: 2, permissions: ['request:accept', 'admin:access', 'admin:config:branding'], discordId: DISCORD, auth_user_id: null, tokensValidFrom: null };
});

describe('the dispatcher, the upload and the live door (admitResolvedMember)', () => {
    it('let a member nobody bans through, asked once', async () => {
        expect(await admit()).toMatchObject({ ok: true });
        expect(h.asked).toEqual([DISCORD]);
    });

    it.each([[false], [true]])('answer a banned person as a session that ended (ban-notice act: %s)', async (exempt) => {
        h.banned.add(DISCORD);
        expect(await admit(exempt)).toMatchObject({ ok: false, status: 401, body: ENDED });
        expect(h.audits).toEqual(['authz.platform_ban.denied']);
    });

    it('answer a ban that could not be told as a fault to try again', async () => {
        h.down = true;
        expect(await admit()).toMatchObject({ ok: false, status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE' } });
        expect(h.audits).toEqual([]);
    });

    it('a member of another org is refused for that, and the ban is not asked', async () => {
        h.user.organizationId = 'org-2';
        expect(await admit()).toMatchObject({ ok: false, status: 403 });
        expect(h.asked).toEqual([]);
    });
});

describe.each([
    ['a subset read', { target: 'state', subset: 'warrants' }, 410],
    ['the public page preview', { target: 'public-preview' }, 200],
])('%s', (_name, q, through) => {
    it('lets a member nobody bans through', async () => {
        const r = await get(q);
        expect(r.status, JSON.stringify(r.body)).toBe(through);
    });
    it('answers a banned person as a session that ended', async () => {
        h.banned.add(DISCORD);
        expect(await get(q)).toMatchObject({ status: 401, body: ENDED });
    });
    it('answers a ban that could not be told as a fault to try again', async () => {
        h.down = true;
        expect(await get(q)).toMatchObject({ status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE' } });
    });
});

describe('the boot', () => {
    it('asks, and a member nobody bans goes on to the org\'s own notice', async () => {
        await get({ target: 'initial-state' });
        expect(h.asked).toEqual([DISCORD]);
        expect(h.notices).toBe(1);
    });

    it('a banned person: the public answer, no bundle and no notice', async () => {
        h.banned.add(DISCORD);
        const r = await get({ target: 'initial-state' });
        expect(r.status).toBe(200);
        expect(r.body).toHaveProperty('brandingConfig');
        expect(r.body).not.toHaveProperty('currentUser');
        expect(r.body).not.toHaveProperty('banNotice');
        expect(h.notices).toBe(0);
    });

    // A ban that could not be told is the boot's outage answer, never the sign-in page.
    it('a ban that could not be told: the outage answer, no bundle, no sign-in page and no notice', async () => {
        h.down = true;
        const r = await get({ target: 'initial-state' });
        expect(r.status).toBe(200);
        expect(Object.keys(r.body as object).sort()).toEqual(['config', 'error']);
        expect(r.body).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
        expect(h.notices).toBe(0);
    });
});
