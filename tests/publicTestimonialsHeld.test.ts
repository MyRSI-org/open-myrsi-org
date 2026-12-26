import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The testimonials door reads the featured ids its page's build read
// =============================================================================
// `resource=testimonials` needs the featured testimonial ids, which the anonymous projection never carries. It read the
// settings again on every visit. The projection's build already reads them: the ids are now held beside the cached
// projection (the same build, TTL and generation guard) and dropped with it by invalidatePublicPage, so a held page
// answers the door with no settings read, and a cold one with the build's read alone. A page held without them (a
// build a drop overtook) reads the settings as before. The answers are the same; the ids never reach the wire.
// The real lib/db/public.ts and api/public.ts over a row-store stub; every statement counted (the two settings keys are
// one statement, as getPublicSettings sends them).

const h = vi.hoisted(() => ({
    orgRow: null as Record<string, unknown> | null,
    settings: {} as Record<string, unknown>,
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    statements: [] as string[],
    /** Run once inside the next settings read (a write landing while a build runs). */
    duringSettings: null as null | (() => void),
}));

vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const b: Record<string, unknown> = {};
        const chain = () => b;
        for (const m of ['select', 'eq', 'neq', 'not', 'gte', 'contains', 'order', 'limit', 'in', 'is', 'gt', 'or']) b[m] = chain;
        b.maybeSingle = async () => { h.statements.push(table); return { data: table === 'organizations' ? h.orgRow : null, error: null }; };
        b.then = (resolve: (v: unknown) => unknown) => { h.statements.push(table); return resolve({ data: h.rows[table] || [], error: null }); };
        return b;
    };
    return {
        supabase: { from, rpc: async () => { h.statements.push('rpc'); return { data: [], error: null }; } },
        handleSupabaseError: () => {},
        safeFetch: async () => [],
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({ client: { id: 999_999, name: 'Client' } }),
        isModuleOn: () => false,
    };
});
vi.mock('../lib/db/system', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/system')>();
    return {
        ...actual,
        getPublicSettings: async () => {
            h.statements.push('settings');
            const run = h.duringSettings;
            h.duringSettings = null;
            run?.();
            return structuredClone(h.settings);
        },
    };
});
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => ({ mode: 'off', onDutyCount: 0 }) }));
vi.mock('../lib/db/eventsPublic', () => ({ getPublicEventsForOrg: async () => [] }));

import { cache } from '../lib/cache';
import { invalidatePublicPage, publicPageFeaturedKey } from '../lib/db/publicCaches';
import publicHandler from '../api/public';

let n = 0;
let ORG = '';
let SLUG = '';

const settingsWith = (featured: string[]) => ({
    publicPageConfig: {
        enabled: true,
        purpose: 'client_services',
        modules: { stats: false, testimonials: true, services: false, links: false },
        links: [],
        featuredTestimonialIds: featured,
    },
    brandingConfig: { name: 'Org', iconUrl: '' },
});

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, string>; status: (c: number) => unknown; json: (b: unknown) => unknown; setHeader: (k: string, v: string) => unknown } = {
        statusCode: 0, body: undefined, headers: {},
        status: (c) => { res.statusCode = c; return res; },
        json: (b) => { res.body = b; return res; },
        setHeader: (k, v) => { res.headers[k] = v; return res; },
    };
    return res;
}
async function door(resource: string): Promise<ReturnType<typeof mockRes>> {
    const res = mockRes();
    await publicHandler({ method: 'GET', query: { resource, slug: SLUG }, headers: {} } as any, res as any);
    return res;
}
const quote = (id: string) => ({ id, client_rating: 5, client_feedback: `QUOTE-${id}`, service_type: 'Medical', updated_at: '2026-09-01T00:00:00Z' });

beforeEach(() => {
    // A fresh org and slug per case: the door's own body cache (api/public.ts) is keyed by org.
    n += 1;
    ORG = `org-p2-${n}`;
    SLUG = `p2org${n}`;
    h.orgRow = { id: ORG, subscription_status: 'active', member_count: 3 };
    h.settings = settingsWith(['sr-1']);
    h.rows = { service_requests: [quote('sr-1'), quote('sr-2')] };
    h.statements = [];
    h.duringSettings = null;
    cache.invalidatePrefix('public_page');
});

const settingsReads = () => h.statements.filter((t) => t === 'settings').length;

describe('resource=testimonials reads the featured ids the page build read', () => {
    it('cold: one settings read, was two; the same answer', async () => {
        const res = await door('testimonials');
        expect(res.statusCode).toBe(200);
        expect((res.body as { items: unknown[] }).items).toHaveLength(1);
        expect(JSON.stringify(res.body)).toContain('QUOTE-sr-1');
        expect(settingsReads()).toBe(1);
        expect(h.statements).toEqual(['organizations', 'settings', 'announcements', 'service_requests']);
    });

    it('the page held (a visitor read it first): no settings read, was one; the same answer', async () => {
        await door('page');
        h.statements = [];
        const res = await door('testimonials');
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.body)).toContain('QUOTE-sr-1');
        expect(settingsReads()).toBe(0);
        expect(h.statements).toEqual(['service_requests']);
    });

    it('a save drops the held ids with the page: the next visit reads the new featured set', async () => {
        await door('testimonials');
        h.settings = settingsWith(['sr-2']);
        invalidatePublicPage(ORG);
        expect(cache.get(publicPageFeaturedKey(ORG))).toBeUndefined();
        const res = await door('testimonials');
        expect(JSON.stringify(res.body)).toContain('QUOTE-sr-2');
        expect(JSON.stringify(res.body)).not.toContain('QUOTE-sr-1');
    });

    it('a drop that overtakes the build holds neither; the next visit reads the settings again and sees the new set', async () => {
        h.duringSettings = () => { h.settings = settingsWith(['sr-2']); invalidatePublicPage(ORG); };
        await door('page');
        expect(cache.get(publicPageFeaturedKey(ORG))).toBeUndefined();
        h.statements = [];
        const res = await door('testimonials');
        expect(JSON.stringify(res.body)).toContain('QUOTE-sr-2');
        expect(settingsReads()).toBe(1);
    });

    it('a page held without the ids reads the settings, as before', async () => {
        await door('page');
        cache.invalidate(publicPageFeaturedKey(ORG));
        h.statements = [];
        const res = await door('testimonials');
        expect(JSON.stringify(res.body)).toContain('QUOTE-sr-1');
        expect(h.statements).toEqual(['settings', 'service_requests']);
    });

    it('no featured ids: the empty list, and no testimonial read', async () => {
        h.settings = settingsWith([]);
        await door('page');
        h.statements = [];
        const res = await door('testimonials');
        expect(res.body).toEqual({ items: [] });
        expect(h.statements).toEqual([]);
    });

    it('the ids never ride the page: the projection on the wire names none', async () => {
        h.settings = settingsWith(['sr-1', 'sr-2']);
        const res = await door('page');
        expect(res.statusCode).toBe(200);
        const wire = JSON.stringify(res.body);
        expect(wire).not.toContain('featured');
        expect(wire).not.toContain('sr-1');
        expect(cache.get(publicPageFeaturedKey(ORG))).toEqual(['sr-1', 'sr-2']);
    });
});
