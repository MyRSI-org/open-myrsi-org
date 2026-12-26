// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The cold-request preamble: the org-by-slug lookup (lib/context.ts) reads the org's `features` column beside its own and
// seeds the features cache (lib/db/common.ts seedOrgFeatures), so a cold request reads the org row once.
//
//   - The seed is what getOrgFeatures itself would hold: the same shape (a null column is `{}`), the same 5 minute TTL.
//   - Only when nothing is held: an entry already held keeps its own expiry (the lookup's 30 s does not refresh it).
//   - Every invalidation path holds: a features write after the seed drops it, and a write that lands while the lookup is out
//     leaves nothing behind (the mark is taken before the read).
//   - The lookup selects `features` and nothing else new, and the context carries no part of it.
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
const h = vi.hoisted(() => ({ fake: null as unknown as Fake, holdOrgs: null as null | { release: () => void; sent: Promise<void> } }));

vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    // `holdOrgs` holds the next organizations statement at its `then` until released: a write can land while it is out.
    const from = (table: string): unknown => {
        const wrap = (b: Record<string, unknown>): unknown => new Proxy(b, {
            get(target, prop) {
                const v = target[prop as string];
                if (prop === 'then' && table === 'organizations' && h.holdOrgs && typeof v === 'function') {
                    const hold = h.holdOrgs;
                    h.holdOrgs = null;
                    return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) =>
                        hold.sent.then(() => (v as (f: typeof onF, r?: typeof onR) => Promise<unknown>).call(target, onF, onR));
                }
                // The writer's compare-and-set on the column as read (the fake has no `filter`): the one row is the row read.
                if (prop === 'filter' && v === undefined) return () => wrap(target);
                if (typeof v !== 'function') return v;
                return (...args: unknown[]) => {
                    const r = (v as (...x: unknown[]) => unknown).apply(target, args);
                    return r && typeof r === 'object' ? wrap(r as Record<string, unknown>) : r;
                };
            },
        });
        return wrap(h.fake.supabase.from(table) as Record<string, unknown>);
    };
    return { ...(await importOriginal<object>()), supabase: { from, rpc: async () => ({ data: null, error: null }) } };
});

const { cache } = await import('../lib/cache');
const { resolveContext, _resetOrgContextCache } = await import('../lib/context');
const { getOrgFeatures, hasFeature, isModuleOn, invalidateFeatureCache } = await import('../lib/db/common');
const { updateOrgFeatures } = await import('../lib/db/organizations');

const ORG = '11111111-1111-4111-8111-111111111111';
const SLUG = 'acme';
const FEATURES = { operations: { enabled: true }, hr: { enabled: true }, marketplace: { enabled: false } };
const NOW = Date.parse('2026-12-17T12:00:00.000Z');

const req = () => ({ headers: { host: `${SLUG}.localhost:3000` }, socket: {} }) as never;

function seed(features: unknown = FEATURES): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.tables = {
        organizations: [{ id: ORG, slug: SLUG, owner_id: 'owner-auth', subscription_status: 'active', suspended_at: null, features }],
    };
    cache.clear();
    _resetOrgContextCache();
}

/** The organizations statements since `from`, as their selects. */
const orgSelects = (from: number) => h.fake.calls.slice(from).filter((c) => c.table === 'organizations').map((c) => c.select);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => {
    vi.useRealTimers();
    h.holdOrgs = null;
});

describe('the org lookup carries the module switches', () => {
    it('selects features beside its own columns and nothing else; the context carries none of it', async () => {
        seed();
        const ctx = await resolveContext(req());
        expect(orgSelects(0)).toEqual(['id, slug, owner_id, subscription_status, suspended_at, features, over_cap_grace_until, member_count, pricing_tier']);
        expect(ctx).toEqual({ type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: SLUG });
    });

    it('a cold request reads the org row once: every switch reader is answered from the seed, with no statement', async () => {
        seed();
        await resolveContext(req());
        const from = h.fake.calls.length;
        expect(await getOrgFeatures(ORG)).toEqual(FEATURES);
        expect(await hasFeature(ORG, 'hr')).toBe(true);
        expect(await hasFeature(ORG, 'marketplace')).toBe(false);
        expect(await isModuleOn(ORG, 'operations')).toBe(true);
        expect(h.fake.calls.length).toBe(from);
    });

    it.each([['a switch map', FEATURES], ['a null column', null], ['an empty map', {}]])('the seed holds what getOrgFeatures holds for %s', async (_, column) => {
        seed(column);
        const own = await getOrgFeatures(ORG);
        seed(column);
        await resolveContext(req());
        const from = h.fake.calls.length;
        expect(await getOrgFeatures(ORG)).toEqual(own);
        expect(h.fake.calls.length).toBe(from);
    });

    it('the seed lives the features cache\'s 5 minutes, then the row is read again', async () => {
        seed();
        await resolveContext(req());
        vi.setSystemTime(NOW + 5 * 60_000);
        let from = h.fake.calls.length;
        await getOrgFeatures(ORG);
        expect(orgSelects(from)).toEqual([]);
        vi.setSystemTime(NOW + 5 * 60_000 + 1);
        from = h.fake.calls.length;
        await getOrgFeatures(ORG);
        expect(orgSelects(from)).toEqual(['features']);
    });

    it('an entry already held keeps its own expiry: a later lookup neither replaces it nor lengthens it', async () => {
        seed();
        await getOrgFeatures(ORG); // held from t=0 until t=5 min
        h.fake.tables.organizations[0].features = { hr: { enabled: false } };
        vi.setSystemTime(NOW + 4 * 60_000);
        _resetOrgContextCache();
        await resolveContext(req()); // reads the row (and the new switches) at t=4 min
        expect(await getOrgFeatures(ORG)).toEqual(FEATURES);
        vi.setSystemTime(NOW + 5 * 60_000 + 1);
        const from = h.fake.calls.length;
        expect(await getOrgFeatures(ORG)).toEqual({ hr: { enabled: false } });
        expect(orgSelects(from)).toEqual(['features']);
    });
});

describe('every invalidation path holds', () => {
    it('a features write after the seed drops it: the next reader reads the row the write left', async () => {
        seed();
        await resolveContext(req());
        expect(await hasFeature(ORG, 'marketplace')).toBe(false);
        await updateOrgFeatures({ marketplace: { enabled: true } }, ORG);
        const from = h.fake.calls.length;
        expect(await hasFeature(ORG, 'marketplace')).toBe(true);
        expect(orgSelects(from)).toEqual(['features']);
    });

    it('invalidateFeatureCache after the seed: read again', async () => {
        seed();
        await resolveContext(req());
        invalidateFeatureCache(ORG);
        const from = h.fake.calls.length;
        await getOrgFeatures(ORG);
        expect(orgSelects(from)).toEqual(['features']);
    });

    it('a write that lands while the lookup is out leaves nothing behind (the mark is taken before the read)', async () => {
        seed();
        let release = () => undefined as void;
        h.holdOrgs = { release: () => release(), sent: new Promise<void>((r) => { release = r; }) };
        const resolving = resolveContext(req());
        await new Promise((r) => setImmediate(r));
        // The switch is written and its cache dropped while the lookup is out, holding the switches as they were.
        h.fake.tables.organizations[0].features = { hr: { enabled: false } };
        invalidateFeatureCache(ORG);
        release();
        await resolving;
        const from = h.fake.calls.length;
        expect(await getOrgFeatures(ORG)).toEqual({ hr: { enabled: false } });
        expect(orgSelects(from)).toEqual(['features']);
    });

    it('a cache cleared while the lookup is out: nothing is seeded', async () => {
        seed();
        let release = () => undefined as void;
        h.holdOrgs = { release: () => release(), sent: new Promise<void>((r) => { release = r; }) };
        const resolving = resolveContext(req());
        await new Promise((r) => setImmediate(r));
        cache.clear();
        release();
        await resolving;
        const from = h.fake.calls.length;
        await getOrgFeatures(ORG);
        expect(orgSelects(from)).toEqual(['features']);
    });

    it('any address is the one organisation; no organisation yet, no seed', async () => {
        seed();
        expect(await resolveContext({ headers: { host: 'nobody.localhost:3000' }, socket: {} } as never)).toMatchObject({ type: 'TENANT', organizationId: ORG, slug: SLUG });
        seed();
        h.fake.tables.organizations = [];
        expect(await resolveContext(req())).toEqual({ type: 'UNKNOWN', slug: 'org' });
        expect(cache.get(`org_features:${ORG}`)).toBeUndefined();
    });
});
