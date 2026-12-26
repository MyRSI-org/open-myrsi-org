// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A public page build already running when the page is dropped (Operations switched off, or a write to a public event)
// never puts its result back in the cache. The real getPublicPageCached over a row-store stub
// (tests/publicDoor.test.ts's), its events read held open across the drop: the build still answers the caller who asked,
// but the next visitor gets a fresh build, so the events leave the door at once rather than up to 60 s later. A build with
// no drop meanwhile is cached as before.
// =============================================================================

const h = vi.hoisted(() => ({
    orgRow: null as Record<string, unknown> | null,
    hold: null as null | Promise<void>,
    eventsReads: 0,
}));

vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        for (const m of ['eq', 'not', 'gte', 'contains', 'order', 'limit', 'in', 'is', 'gt', 'or']) b[m] = () => b;
        b.maybeSingle = async () => ({ data: table === 'organizations' ? h.orgRow : null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: [], error: null }) },
        handleSupabaseError: () => {},
        safeFetch: async () => [],
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
    };
});
vi.mock('../lib/db/system', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/system')>()),
    getPublicSettings: async () => ({
        publicPageConfig: { enabled: true, purpose: 'client_services', modules: { stats: false, testimonials: false, services: false, links: false }, links: [], featuredTestimonialIds: [] },
    }),
}));
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => ({ mode: 'availability', onDutyCount: 0 }) }));
vi.mock('../lib/db/alliances/profile', () => ({ readPublicFace: async () => null }));
vi.mock('../lib/db/eventsPublic', () => ({
    getPublicEventsForOrg: async () => {
        h.eventsReads++;
        if (h.hold) await h.hold;
        return [{ title: 'Open day', startsAt: '2026-12-01T19:00:00.000Z', placeLabel: 'Area18' }];
    },
}));

const { getPublicPageCached } = await import('../lib/db/public');
const { invalidatePublicPage, publicPageCacheKey } = await import('../lib/db/publicCaches');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';

beforeEach(() => {
    cache.clear();
    h.orgRow = { id: ORG, subscription_status: 'active', member_count: 12 };
    h.hold = null;
    h.eventsReads = 0;
});

describe('a drop while a build runs', () => {
    it('the build answers its caller but is not cached; the next visitor gets a fresh build', async () => {
        let release!: () => void;
        h.hold = new Promise<void>((r) => { release = r; });
        const running = getPublicPageCached('lyra');
        // The build has read its events (Operations was on) and waits; Operations is switched off now.
        await vi.waitFor(() => expect(h.eventsReads).toBe(1));
        invalidatePublicPage(ORG);
        release();
        const answered = await running;
        expect(answered?.orgId).toBe(ORG);
        expect(cache.get(publicPageCacheKey(ORG))).toBeUndefined();
        h.hold = null;
        await getPublicPageCached('lyra');
        expect(h.eventsReads).toBe(2);
    });

    it('with no drop meanwhile, the build is cached and the next visitor reads nothing', async () => {
        const first = await getPublicPageCached('lyra');
        expect(cache.get(publicPageCacheKey(ORG))).toBe(first?.page);
        await getPublicPageCached('lyra');
        expect(h.eventsReads).toBe(1);
    });

    it("another org's drop meanwhile only costs this build its cache entry, never a wrong page", async () => {
        let release!: () => void;
        h.hold = new Promise<void>((r) => { release = r; });
        const running = getPublicPageCached('lyra');
        await vi.waitFor(() => expect(h.eventsReads).toBe(1));
        invalidatePublicPage('org-2');
        release();
        expect((await running)?.orgId).toBe(ORG);
        h.hold = null;
        const again = await getPublicPageCached('lyra');
        expect(again?.orgId).toBe(ORG);
        expect(cache.get(publicPageCacheKey(ORG))).toBe(again?.page);
    });
});
