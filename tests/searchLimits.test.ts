import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Bounding the shared pool.
//   - the rate, through the REAL dispatcher: sixty calls a minute per org and member, the sixty-first a 429 in words with
//     SEARCH_RATE_LIMITED and retryAfter, one ratelimit.search.exceeded record and no term in it, and nothing searched;
//   - the slots: counted in statements, the process bound over the org's, held until the read REALLY settles, and no slot
//     inside the deadline is a group that did not answer.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    audits: [] as any[],
    runs: [] as any[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db/search/run', () => ({
    runSearch: async (input: any) => { h.runs.push(input); return { groups: [], queryUsed: input.query.queryUsed }; },
}));

const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { searchLimiter, SEARCHES_PER_MINUTE } = await import('../lib/authRateLimit');
const { acquireSlots, runBounded, searchSlotsInUse, _resetSearchSlots, SEARCH_PROCESS_STATEMENTS, SEARCH_ORG_STATEMENTS } = await import('../lib/db/search/limits');
const { timeBudget } = await import('./helpers/timeBudget');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = { id: 6, roleId: 2, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: ['user:manage:self'], tokensValidFrom: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(payload: Record<string, unknown>) {
    const res = mockRes();
    await services({ method: 'POST', body: { action: 'search:global', payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...member };
    h.audits = [];
    h.runs = [];
    perUserActionLimiter._reset();
    searchLimiter._reset();
    _resetSearchSlots();
});

describe('the rate: sixty a minute per org and member', () => {
    it('the sixty-first call is a 429 in words with retryAfter, one audit record with no term, and nothing searched', async () => {
        for (let i = 0; i < SEARCHES_PER_MINUTE; i++) {
            const res = await dispatch({ q: 'kestrel' });
            expect(res.statusCode, `call ${i + 1}`).toBe(200);
        }
        expect(h.runs).toHaveLength(SEARCHES_PER_MINUTE);
        const res = await dispatch({ q: 'kestrel' });
        expect(res.statusCode).toBe(429);
        expect(res.body.code).toBe('SEARCH_RATE_LIMITED');
        expect(res.body.message).toBe('Too many searches in a minute. Wait a moment, then search again.');
        expect(typeof res.body.retryAfter).toBe('number');
        expect(res.body.retryAfter).toBeGreaterThan(0);
        expect(h.runs).toHaveLength(SEARCHES_PER_MINUTE);
        const records = h.audits.filter((a) => a.event === 'ratelimit.search.exceeded');
        expect(records).toHaveLength(1);
        expect(JSON.stringify(records[0])).not.toContain('kestrel');
        expect(records[0]).toMatchObject({ organizationId: ORG, userId: 6 });
    });

    it('is per member: another member of the org is not slowed by the first', async () => {
        for (let i = 0; i < SEARCHES_PER_MINUTE; i++) await dispatch({ q: 'kestrel' });
        expect((await dispatch({ q: 'kestrel' })).statusCode).toBe(429);
        h.user = { ...member, id: 7, auth_user_id: 'other-auth' };
        expect((await dispatch({ q: 'kestrel' })).statusCode).toBe(200);
    });

    it('a refused payload spends nothing and searches nothing', async () => {
        for (const bad of [{ q: 'k' }, { q: 'kestrel', kinds: ['ships'] }, { q: 'kestrel', recheck: [] }, { q: 'kestrel', extra: 1 }]) {
            const res = await dispatch(bad);
            expect(res.statusCode, JSON.stringify(bad)).toBe(400);
        }
        expect(h.runs).toEqual([]);
        for (let i = 0; i < SEARCHES_PER_MINUTE; i++) expect((await dispatch({ q: 'kestrel' })).statusCode).toBe(200);
    });
});

describe('the slots: statements, held until the read settles', () => {
    it('the process holds three statements and an org two; a second org takes what the first leaves', async () => {
        expect(SEARCH_PROCESS_STATEMENTS).toBe(3);
        expect(SEARCH_ORG_STATEMENTS).toBe(2);
        const a = await acquireSlots('org-a', 2, 0);
        expect(a).not.toBeNull();
        expect(await acquireSlots('org-a', 1, 0)).toBeNull();
        const b = await acquireSlots('org-b', 1, 0);
        expect(b).not.toBeNull();
        expect(await acquireSlots('org-c', 1, 0)).toBeNull();
        a?.();
        expect(searchSlotsInUse().process).toBe(1);
        b?.();
        expect(searchSlotsInUse()).toEqual({ process: 0, byOrg: {}, waiting: 0 });
    });

    it('a read past its deadline answers late, and its slots stay held until it really settles', async () => {
        let settle: () => void = () => undefined;
        const stuck = new Promise<string>((resolve) => { settle = () => resolve('late'); });
        const outcome = await runBounded('org-a', 2, timeBudget(40), () => stuck);
        expect(outcome).toEqual({ ok: false, reason: 'late' });
        expect(searchSlotsInUse().byOrg['org-a']).toBe(2);
        settle();
        await stuck;
        await new Promise((r) => setTimeout(r, 0));
        expect(searchSlotsInUse().process).toBe(0);
    });

    it('no slot inside the deadline is no answer, and the read is never started', async () => {
        const held = await acquireSlots('org-a', 2, 0);
        const read = vi.fn(async () => 'never');
        const outcome = await runBounded('org-a', 1, timeBudget(40), read);
        expect(outcome).toEqual({ ok: false, reason: 'no_slot' });
        expect(read).not.toHaveBeenCalled();
        held?.();
    });

    it('one org queued on its own cap never holds up another org that fits: the second is granted at once and answers', async () => {
        const a = await acquireSlots('org-a', 2, 0);
        expect(a).not.toBeNull();
        let aGot: unknown = 'pending';
        void acquireSlots('org-a', 1, timeBudget(1_000)).then((r) => { aGot = r; });
        expect(searchSlotsInUse()).toEqual({ process: 2, byOrg: { 'org-a': 2 }, waiting: 1 });
        // The process has one statement free and org-b holds none: granted without waiting, even with org-a queued.
        const b = await acquireSlots('org-b', 1, 0);
        expect(b).not.toBeNull();
        b?.();
        // And through runBounded: a quick read of org-b answers, it does not wait on org-a's slow pair.
        const outcome = await runBounded('org-b', 1, timeBudget(500), async () => 'rows');
        expect(outcome).toEqual({ ok: true, value: 'rows' });
        expect(aGot).toBe('pending');
        a?.();
        await new Promise((r) => setTimeout(r, 0));
        expect(typeof aGot).toBe('function');
        (aGot as () => void)();
        expect(searchSlotsInUse()).toEqual({ process: 0, byOrg: {}, waiting: 0 });
    });

    it('a waiter is granted the moment a slot is released', async () => {
        const held = await acquireSlots('org-a', 2, 0);
        const waiting = acquireSlots('org-a', 1, timeBudget(1_000));
        held?.();
        const granted = await waiting;
        expect(granted).not.toBeNull();
        granted?.();
    });
});
