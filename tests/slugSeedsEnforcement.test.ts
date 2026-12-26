// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';

// =============================================================================
// The org-by-slug lookup carries the enforcement verdict's columns and seeds the verdict only when it can be judged with NO
// read (lib/context.ts, lib/db/orgEnforcementCache.ts seedOrgEnforcement)
// =============================================================================
// The slug cache holds 30 s, the verdict 15 s, the tier's cap 10 min. A request that finds the slug and the verdict both cold read
// the org row twice: once by slug, once by id for the verdict. The slug read now names over_cap_grace_until, member_count and
// pricing_tier too; with the tier's cap cached and the stored count present, the verdict is held from that row (under the cache's
// generation mark, so an invalidate after the read puts nothing back) and the gate reads nothing more. The verdict is NEVER
// computed on the slug path otherwise: a cold tier cap is no pricing_tiers read there (unauthenticated requests share it).
// The REAL dispatcher over the evaluating fake (tests/fixtures/personnelRecordWavesWorld.ts). Pinned: the cold coincidence
// 1 organizations statement, was 2, the answer byte-identical; every other path's statements unchanged.
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
const h = vi.hoisted(() => ({ fake: null as unknown as Fake }));

vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { worldFrom } = await import('./fixtures/personnelRecordWavesWorld');
    h.fake = makeFakePostgrest();
    const from = worldFrom(h.fake);
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from,
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
            auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
        },
    };
});

const { cache } = await import('../lib/cache');
const { _resetOrgContextCache } = await import('../lib/context');
const { getOrgEnforcement, invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { seedOrgEnforcement, orgEnforcementSeedMark, orgEnforcementCacheKey } = await import('../lib/db/orgEnforcementCache');
const { signToken } = await import('../lib/auth');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { default: servicesHandler } = await import('../api/services');
const W = await import('./fixtures/personnelRecordWavesWorld');

function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as {
        statusCode: number; body: unknown; headers: Record<string, unknown>;
        status(c: number): unknown; json(b: unknown): unknown; setHeader(k: string, v: unknown): unknown; set(k: string, v: unknown): unknown;
    };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.set = res.setHeader;
    return res;
}

const token = () => signToken({ userId: W.STAFF, memberCreatedAt: W.SESSION_CREATED });

async function act(): Promise<{ status: number; sha: string; tables: string[] }> {
    const headers = { host: `${W.SLUG}.localhost:3000`, cookie: `myrsi_session=${token()}`, origin: `http://${W.SLUG}.localhost:3000` };
    const req = { method: 'POST', query: {}, body: { action: 'hr:my_application', payload: {} }, headers, ip: '127.0.0.1', socket: {} };
    const res = mockRes();
    const from = h.fake.calls.length;
    await servicesHandler(req as never, res as never);
    const tables = h.fake.calls.slice(from).map((c) => c.table);
    return { status: res.statusCode, sha: createHash('sha1').update(JSON.stringify(res.body ?? null)).digest('hex'), tables };
}

const seed = (over: Record<string, unknown> = {}) => {
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] });
    (h.fake.tables as Record<string, unknown[]>).pricing_tiers = [{ tier_name: 'pro', is_active: true, min_members: 1, max_members: 3000 }];
    Object.assign((h.fake.tables.organizations as Array<Record<string, unknown>>)[0], { pricing_tier: 'pro', ...over });
    cache.clear();
    _resetOrgContextCache();
};

/** The slug and the verdict cold, everything else (the tier's cap, the roles, the switches, the settings) warm. */
const slugAndVerdictCold = () => { _resetOrgContextCache(); invalidateOrgEnforcementCache(W.ORG); };
const count = (tables: string[], t: string) => tables.filter((x) => x === t).length;

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(W.NOW));
});
afterAll(() => { vi.useRealTimers(); });

describe('the cold coincidence: the slug and the verdict both cold, the tier cap warm', () => {
    it('reads the org row once (1 organizations statement, was 2); the answer byte-identical', async () => {
        seed();
        const warmUp = await act(); // fills every cache, the tier's cap included
        slugAndVerdictCold();
        const got = await act();
        expect(got.status).toBe(warmUp.status);
        expect(got.sha).toBe(warmUp.sha);
        expect(count(got.tables, 'organizations')).toBe(1);
        expect(count(got.tables, 'pricing_tiers')).toBe(0);
    });

    it('everything cold (the tier cap too): nothing seeded, the verdict read as before (2 organizations, 1 pricing_tiers)', async () => {
        seed();
        const got = await act();
        expect(count(got.tables, 'organizations')).toBe(2);
        expect(count(got.tables, 'pricing_tiers')).toBe(1);
    });

    it('a stored count never backfilled (null): nothing seeded, the verdict counts live as before', async () => {
        seed({ member_count: null });
        await act();
        slugAndVerdictCold();
        const got = await act();
        expect(count(got.tables, 'organizations')).toBe(2);
    });
});

describe('the seeded verdict is the verdict getOrgEnforcement reads', () => {
    const rows = [
        { suspended_at: null, over_cap_grace_until: null, member_count: 6, pricing_tier: 'pro' },
        { suspended_at: '2026-11-01T00:00:00.000Z', over_cap_grace_until: null, member_count: 6, pricing_tier: 'pro' },
        { suspended_at: null, over_cap_grace_until: null, member_count: 4000, pricing_tier: 'pro' }, // over cap, no grace: locked
        { suspended_at: null, over_cap_grace_until: '2099-01-01T00:00:00.000Z', member_count: 4000, pricing_tier: 'pro' }, // in grace
        { suspended_at: null, over_cap_grace_until: '2020-01-01T00:00:00.000Z', member_count: 4000, pricing_tier: 'pro' }, // grace ended
        { suspended_at: null, over_cap_grace_until: null, member_count: 9, pricing_tier: null }, // free
    ];
    it.each(rows.map((r, i) => [i, r]))('row %s', async (_i, row) => {
        seed(row);
        (h.fake.tables as Record<string, unknown[]>).pricing_tiers.push({ tier_name: 'free', is_active: true, min_members: 1, max_members: 20 });
        const read = await getOrgEnforcement(W.ORG); // the read, its tier cap now cached
        invalidateOrgEnforcementCache(W.ORG);
        expect(seedOrgEnforcement(W.ORG, row as never, orgEnforcementSeedMark())).toBe(true);
        const calls = h.fake.calls.length;
        expect(await getOrgEnforcement(W.ORG)).toEqual(read);
        expect(h.fake.calls.length).toBe(calls); // held: no read
    });

    it('never puts back a row read before an invalidate, and never replaces a held verdict', async () => {
        seed();
        await getOrgEnforcement(W.ORG);
        const row = { suspended_at: null, over_cap_grace_until: null, member_count: 6, pricing_tier: 'pro' };
        expect(seedOrgEnforcement(W.ORG, row, orgEnforcementSeedMark())).toBe(false); // held
        const mark = orgEnforcementSeedMark();
        invalidateOrgEnforcementCache(W.ORG); // a write after the read began
        expect(seedOrgEnforcement(W.ORG, row, mark)).toBe(false);
        expect(cache.get(orgEnforcementCacheKey(W.ORG))).toBeUndefined();
    });
});
