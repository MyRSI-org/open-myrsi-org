import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's front door, the server half
// =============================================================================
// The anonymous page says "Answering now" or "Nobody on duty right now".
//
// Every case executes the real code — lib/db/public.ts over a row-store stub, the real
// api/public.ts handler, the real api/query.ts router for `public-preview`, the real
// request:create handler — against mocked neighbours. No source-grep.

const h = vi.hoisted(() => ({
    orgRow: null as Record<string, unknown> | null,
    settings: {} as Record<string, unknown>,
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    /** Every read, by table: the columns asked for and the filter/limit calls, in order. */
    reads: [] as Array<{ table: string; cols: string; calls: Array<[string, ...unknown[]]> }>,
    duty: { mode: 'availability', onDutyCount: 0 } as { mode: string; onDutyCount: number; unknown?: true },
    rpcRows: [] as Array<Record<string, unknown>>,
    // --- the query router harness ---
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    // --- the create handler harness ---
    isClient: false,
    /** The org's system Client role cannot be placed: the fail-closed reading is a Client for everyone. */
    unplaced: false,
    created: [] as Array<{ door: unknown; userId: unknown; organizationId: unknown }>,
}));

vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const rec = { table, cols: '', calls: [] as Array<[string, ...unknown[]]> };
        const b: any = {};
        b.select = (cols: string) => { rec.cols = cols; h.reads.push(rec); return b; };
        for (const m of ['eq', 'neq', 'not', 'gte', 'contains', 'order', 'limit', 'in', 'is', 'gt', 'or']) {
            b[m] = (...args: unknown[]) => { rec.calls.push([m, ...args]); return b; };
        }
        b.maybeSingle = async () => ({ data: table === 'organizations' ? h.orgRow : null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => {
            // The duty reading is keyset-paged on the row id; a page after the last row is empty.
            const after = rec.calls.find(([m, c]) => m === 'gt' && c === 'id')?.[2];
            return resolve({ data: (h.rows[table] || []).filter((r: { id?: unknown }) => after === undefined || String(r.id) > String(after)), error: null });
        };
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: h.rpcRows, error: null }) },
        handleSupabaseError: () => {},
        safeFetch: async () => [],
        broadcastToOrg: () => {},
        // A placed Client role nobody here holds: an unplaced one leaves the duty reading untaken (fail closed).
        getSystemRoles: async () => ({ client: { id: 999_999, name: 'Client' } }),
    };
});
vi.mock('../lib/db/system', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/system')>();
    return { ...actual, getPublicSettings: async () => h.settings };
});
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => h.duty }));
vi.mock('../lib/push', () => ({ sendPushToAll: async () => {}, sendPushToStaff: async () => {}, sendPushToUsers: async () => {} }));
vi.mock('../lib/discord.js', () => ({ sendDiscordChannelMessage: vi.fn(async () => ({ messageId: 'm' })) }));
// The query router.
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
// The barrel, as api/query.ts and api/actions/requests.ts import it. getPublicPageData is the
// REAL projection so the preview is observably the same function the anonymous reader serves.
vi.mock('../lib/db', async () => {
    const real = await import('../lib/db/public');
    return {
        getPublicPageData: vi.fn((slug: string, opts?: { preview?: boolean }) => real.getPublicPageData(slug, opts)),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        findActiveBan: vi.fn(async () => null),
        getPlatformSettings: async () => ({}),
        isClientCaller: vi.fn(async () => h.isClient || h.unplaced),
        // The fail-open reading (platform text only): a staff view permission reads as staff while the role is unplaced.
        isClientCallerFailOpen: vi.fn(async (_o: string, u: { permissions?: string[] } | null) => h.isClient || (h.unplaced && !u?.permissions?.includes('operations:view'))),
        createServiceRequest: vi.fn(async (_req: unknown, userId: number, organizationId: string, door: unknown) => {
            h.created.push({ door, userId, organizationId });
            return { id: 'SR-NEW', serviceType: 'Medical', urgency: 'High' };
        }),
        getOrgTenantUrl: async () => 'https://lyra.myrsi.org',
        supabase: { from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [] }) }) }) }) },
    };
});

import { getPublicPageData, getPublicPageCached, getPublicServicesForOrg, publicPageOrgKey, getMedianPickupMinutes, medianOf, PICKUP_MIN_SAMPLES, PICKUP_SAMPLE_LIMIT, PUBLIC_OPENINGS_LIMIT } from '../lib/db/public';
import { opaqueId } from '../lib/publicId';
import type { PublicPageResponse } from '../types';
import { cache } from '../lib/cache';
import { publicPageCacheKey, PUBLIC_PAGE_CACHE_TTL_MS } from '../lib/db/system';
import publicHandler, { PUBLIC_PAGE_MAX_AGE_S } from '../api/public';
import queryHandler, { PUBLIC_PREVIEW_PERMISSION } from '../api/query';
import { requestActions } from '../api/actions/requests';
import * as db from '../lib/db';

const ORG = 'org-1';

const onSettings = (over: Record<string, unknown> = {}) => ({
    publicPageConfig: {
        enabled: true,
        purpose: 'client_services',
        listed: true,
        referral: false,
        tags: ['SAR'],
        founded: 2952,
        motto: 'Nobody left behind',
        blurb: 'We fly.',
        modules: { stats: true, testimonials: false, services: true, links: false },
        links: [],
        featuredTestimonialIds: [],
        ...over,
    },
    brandingConfig: { name: 'Jim’s Org', iconUrl: 'https://cdn/icon.png' },
});

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
const publicReq = (query: Record<string, string>) => ({ method: 'GET', query, headers: {} } as any);
const queryReq = (query: Record<string, string>, token?: string) =>
    ({ method: 'GET', query, headers: token ? { cookie: `myrsi_session=${token}` } : {} } as any);

const readOf = (table: string) => h.reads.find((r) => r.table === table);
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

beforeEach(() => {
    h.orgRow = { id: ORG, subscription_status: 'active', member_count: 412 };
    h.settings = onSettings();
    h.rows = {};
    h.reads = [];
    h.duty = { mode: 'availability', onDutyCount: 0 };
    h.rpcRows = [];
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-uid', slug: 'lyra' };
    h.decoded = null;
    h.user = null;
    h.isClient = false;
    h.unplaced = false;
    h.created.length = 0;
    // Both entries of the cached loader: the projection by org AND the slug → org id.
    cache.invalidatePrefix('public_page');
    vi.mocked(db.getPublicPageData).mockClear();
});

// -----------------------------------------------------------------------------
// The preview — the same function, `preview` lifts only the switch
// -----------------------------------------------------------------------------
describe('getPublicPageData — preview', () => {
    it('with the page OFF, the anonymous read is the OFF projection and the preview is the full one', async () => {
        h.settings = onSettings({ enabled: false, listed: true });
        const anon = await getPublicPageData('lyra');
        const preview = await getPublicPageData('lyra', { preview: true });
        expect(anon?.enabled).toBe(false);
        expect(Object.keys(anon!).sort()).toEqual(['enabled', 'motto', 'notices', 'org']);
        if (preview?.enabled !== true) throw new Error('the preview must be the full projection');
        expect(preview.motto).toBe('Nobody left behind');
        expect(preview.tags).toEqual(['SAR']);
        // Listed is its own decision, page off included: the preview says it as stored, while the anonymous read above is
        // the door and carries no switch at all.
        expect(preview.listed).toBe(true);
        expect('listed' in anon!).toBe(false);
    });

    it('with the page ON, the preview and the anonymous read are the same object, key for key — plus the two lazy cards\' rows and the two policy bits the preview alone carries', async () => {
        const anon = await getPublicPageData('lyra');
        const preview = await getPublicPageData('lyra', { preview: true });
        if (!preview || preview.enabled !== true) throw new Error('expected the full projection');
        // The preview is the visitor projection PLUS `services` / `testimonials` — the rows the
        // door's lazy cards fetch from resources that answer 404 while the page is off — PLUS
        // `listed` / `referral`, which no visitor region draws (the tab reads its switches from
        // the config it holds). The anonymous projection carries none of the four. No
        // `faceFromProfile` (the page reads Branding alone).
        const { services, testimonials, listed, referral, ...previewWithoutRows } = preview;
        expect(Array.isArray(services)).toBe(true);
        expect(Array.isArray(testimonials)).toBe(true);
        expect(typeof listed).toBe('boolean');
        expect(typeof referral).toBe('boolean');
        expect(preview).not.toHaveProperty('faceFromProfile');
        expect(previewWithoutRows).toEqual(anon);
        for (const key of ['services', 'testimonials', 'listed', 'referral']) {
            expect(anon && key in anon, `${key} rode the anonymous projection`).toBe(false);
        }
    });
});

// -----------------------------------------------------------------------------
// The cached loader — ONE org-keyed cache on every anonymous path
// -----------------------------------------------------------------------------
describe('getPublicPageCached', () => {
    const tablesRead = () => h.reads.map((r) => r.table);

    it('builds once and then reads NOTHING: the second call is a cache hit by slug → org → projection', async () => {
        const first = await getPublicPageCached('lyra');
        expect(first?.orgId).toBe(ORG);
        expect(first?.page.enabled).toBe(true);
        expect(tablesRead()).toContain('organizations');
        expect(tablesRead()).toContain('announcements');
        expect(cache.get(publicPageOrgKey('lyra'))).toBe(ORG);
        expect(cache.get(publicPageCacheKey(ORG))).toBe(first?.page);

        h.reads = [];
        const second = await getPublicPageCached('lyra');
        expect(second?.page).toBe(first?.page);
        expect(h.reads).toEqual([]);
        // The slug key is case-insensitive, as the Host label and normSlug are.
        expect((await getPublicPageCached('LYRA'))?.page).toBe(first?.page);
        expect(h.reads).toEqual([]);
    });

    it('is keyed by ORG so updatePublicPageConfig’s invalidate rebuilds it — and the slug key alone is not a hit', async () => {
        await getPublicPageCached('lyra');
        h.settings = onSettings({ enabled: false });
        cache.invalidate(publicPageCacheKey(ORG));
        h.reads = [];
        const rebuilt = await getPublicPageCached('lyra');
        expect(rebuilt?.page.enabled).toBe(false);
        // The slug → org entry survived; the projection was rebuilt (an org read and a settings read).
        expect(tablesRead()).toContain('organizations');
    });

    it('a miss (unknown / suspended org) is null and is never cached', async () => {
        h.orgRow = null;
        expect(await getPublicPageCached('ghost')).toBeNull();
        expect(cache.get(publicPageOrgKey('ghost'))).toBeUndefined();
        h.orgRow = { id: ORG, subscription_status: 'active', suspended_at: '2026-09-12T00:00:00.000Z' };
        expect(await getPublicPageCached('lyra')).toBeNull();
        expect(cache.get(publicPageOrgKey('lyra'))).toBeUndefined();
        expect(cache.get(publicPageCacheKey(ORG))).toBeUndefined();
        expect(await getPublicPageCached('')).toBeNull();
    });

    it('the preview is never cached and never served from the cache: a hot cache does not spare the preview its build', async () => {
        h.settings = onSettings({ enabled: false });
        await getPublicPageCached('lyra');
        expect(cache.get<PublicPageResponse>(publicPageCacheKey(ORG))?.enabled).toBe(false);
        h.reads = [];
        const preview = await getPublicPageData('lyra', { preview: true });
        expect(preview?.enabled).toBe(true);
        expect(tablesRead()).toContain('organizations');
        // …and the OFF projection in the cache is untouched by it.
        expect(cache.get<PublicPageResponse>(publicPageCacheKey(ORG))?.enabled).toBe(false);
    });
});

// -----------------------------------------------------------------------------
// The answering word — a boolean or null, never a count
// -----------------------------------------------------------------------------
describe('answering', () => {
    const answering = async () => {
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        return out.answering;
    };

    it('is true with anyone on duty and false with nobody — the count never leaves', async () => {
        h.duty = { mode: 'availability', onDutyCount: 7391 };
        expect(await answering()).toBe(true);
        const serialized = JSON.stringify(await getPublicPageData('lyra'));
        expect(serialized).not.toContain('7391');
        expect(serialized).not.toContain('onDutyCount');
        h.duty = { mode: 'availability', onDutyCount: 0 };
        expect(await answering()).toBe(false);
    });

    it('is null with duty mode off', async () => {
        h.duty = { mode: 'off', onDutyCount: 0 };
        expect(await answering()).toBeNull();
    });

    it('is null when the reading could not be taken (unknown is legitimate output)', async () => {
        h.duty = { mode: 'availability', onDutyCount: 0, unknown: true };
        expect(await answering()).toBeNull();
    });

    it.each(['recruiting', 'presence'])('is null under a purpose that does not answer work (%s, ) — the board is not even read', async (purpose) => {
        h.duty = { mode: 'availability', onDutyCount: 9 };
        h.settings = onSettings({ purpose });
        expect(await answering()).toBeNull();
    });

    it('is a boolean under both', async () => {
        h.duty = { mode: 'availability', onDutyCount: 1 };
        h.settings = onSettings({ purpose: 'both' });
        expect(await answering()).toBe(true);
    });
});

// -----------------------------------------------------------------------------
// Referral — projected only where the purpose answers work
// -----------------------------------------------------------------------------
describe('referral', () => {
    it('on the PREVIEW it is true on a client_services door with referral on, false on a recruiting door whatever is stored — and it never rides the anonymous projection', async () => {
        h.settings = onSettings({ referral: true });
        let out = await getPublicPageData('lyra', { preview: true });
        expect(out?.enabled === true && out.referral).toBe(true);
        h.settings = onSettings({ referral: true, purpose: 'recruiting' });
        out = await getPublicPageData('lyra', { preview: true });
        expect(out?.enabled === true && out.referral).toBe(false);
        const anon = await getPublicPageData('lyra');
        expect(anon && 'referral' in anon).toBe(false);
        expect(JSON.stringify(anon)).not.toContain('referral');
    });
});

// -----------------------------------------------------------------------------
// Openings — recruiting | both, explicit columns, opaque ids, cap 12
// -----------------------------------------------------------------------------
describe('openings', () => {
    beforeEach(() => {
        h.rows.hr_job_postings = [
            // Only a vacancy whose position is advertised externally or both reaches the door.
            { id: 'job-uuid-1', title: 'Cutlass Red pilot', department: 'Medical', description: 'BRIEF-MUST-NOT-LEAVE', created_by_id: 7, closes_at: null, position: { advertise: 'external' } },
            { id: 'job-uuid-2', title: 'Dispatcher', department: 'Ops', closes_at: null, position: { advertise: 'both' } },
        ];
    });

    it.each(['recruiting', 'both'])('lists the open postings under %s with opaque ids and nothing but title, department and the reader word', async (purpose) => {
        h.settings = onSettings({ purpose });
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(out.openings).toEqual([
            // The reader is a position word on the allowlist; none when the vacancy names none.
            { id: opaqueId('job-uuid-1'), title: 'Cutlass Red pilot', department: 'Medical', readerLabel: null },
            { id: opaqueId('job-uuid-2'), title: 'Dispatcher', department: 'Ops', readerLabel: null },
        ]);
        const serialized = JSON.stringify(out);
        expect(serialized).not.toContain('job-uuid');
        expect(serialized).not.toContain('BRIEF-MUST-NOT-LEAVE');
        const read = readOf('hr_job_postings');
        expect(read?.cols).toBe('id, title, department, closes_at, reader_label, position:personnel_positions!inner(advertise)');
        expect(read?.calls).toContainEqual(['eq', 'organization_id', ORG]);
        expect(read?.calls).toContainEqual(['eq', 'status', 'Open']);
        expect(read?.calls).toContainEqual(['limit', PUBLIC_OPENINGS_LIMIT]);
        expect(PUBLIC_OPENINGS_LIMIT).toBe(12);
    });

    it.each(['client_services', 'presence'])('is empty under %s, and the postings table is not read', async (purpose) => {
        h.settings = onSettings({ purpose });
        const out = await getPublicPageData('lyra');
        expect(out?.enabled === true && out.openings).toEqual([]);
        expect(readOf('hr_job_postings')).toBeUndefined();
    });
});

// -----------------------------------------------------------------------------
// The median pickup
// -----------------------------------------------------------------------------
describe('the median pickup', () => {
    it('medianOf: the middle value, or the mean of the middle two', () => {
        expect(medianOf([])).toBeNull();
        expect(medianOf([7])).toBe(7);
        expect(medianOf([9, 1, 5])).toBe(5);
        expect(medianOf([1, 2, 3, 10])).toBe(2.5);
        expect(medianOf([10, 1, 2, 3, 100, 4])).toBe(3.5);
    });

    const accepted = (createdMinutesAgo: number, pickupMinutes: number | null, status = 'Success') => ({
        created_at: iso(NOW - createdMinutesAgo * 60_000),
        accepted_at: pickupMinutes === null ? null : iso(NOW - createdMinutesAgo * 60_000 + pickupMinutes * 60_000),
        status,
    });

    it('is null under five samples, whatever they say', async () => {
        h.rows.service_requests = [accepted(100, 2), accepted(90, 3), accepted(80, 4), accepted(70, 5)];
        expect(await getMedianPickupMinutes(ORG)).toBeNull();
        expect(PICKUP_MIN_SAMPLES).toBe(5);
    });

    it('is the median in whole minutes from five samples up; an even count is the mean of the middle two', async () => {
        h.rows.service_requests = [accepted(100, 2), accepted(90, 30), accepted(80, 4), accepted(70, 6), accepted(60, 8)];
        expect(await getMedianPickupMinutes(ORG)).toBe(6);
        h.rows.service_requests.push(accepted(50, 12));
        // sorted: 2 4 6 8 12 30 → (6 + 8) / 2 = 7
        expect(await getMedianPickupMinutes(ORG)).toBe(7);
    });

    it('rows without accepted_at are not samples', async () => {
        h.rows.service_requests = [accepted(100, 2), accepted(90, 3), accepted(80, 4), accepted(70, 5), accepted(60, null), accepted(50, null)];
        expect(await getMedianPickupMinutes(ORG)).toBeNull();
    });

    it('reads explicit columns over completed requests accepted in the window, newest 500', async () => {
        h.rows.service_requests = [];
        await getMedianPickupMinutes(ORG);
        const read = readOf('service_requests');
        expect(read?.cols).toBe('created_at, accepted_at');
        expect(read?.calls).toContainEqual(['eq', 'organization_id', ORG]);
        expect(read?.calls).toContainEqual(['eq', 'status', 'Success']);
        expect(read?.calls).toContainEqual(['not', 'accepted_at', 'is', null]);
        expect(read?.calls.find((c) => c[0] === 'gte')?.[1]).toBe('accepted_at');
        expect(read?.calls).toContainEqual(['limit', PICKUP_SAMPLE_LIMIT]);
        expect(PICKUP_SAMPLE_LIMIT).toBe(500);
    });

    it('rides the published stats — inline on the projection where modules.stats is on, and on resource=stats', async () => {
        h.rows.service_requests = [accepted(100, 2), accepted(90, 3), accepted(80, 4), accepted(70, 5), accepted(60, 6)];
        h.rpcRows = [{ total_completed: 1284, avg_rating_times10: 47, avg_response_minutes: 99, last30_completed: 40 }];
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(out.stats).toEqual({ medianPickupMinutes: 4, totalCompleted: 1284, avgRatingTimes10: 47, last30Completed: 40 });
        // The old average never dresses as a guarantee.
        expect(JSON.stringify(out.stats)).not.toContain('avgResponseMinutes');

        const res = mockRes();
        await publicHandler(publicReq({ resource: 'stats', slug: 'lyra' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.medianPickupMinutes).toBe(4);
    });
});

// -----------------------------------------------------------------------------
// api/public.ts — resource=page with the page off; the lazy sections stay gated
// -----------------------------------------------------------------------------
describe('api/public.ts', () => {
    it('resource=page answers the OFF projection (200, no-store) with the page off, whatever short name the page sends', async () => {
        h.settings = onSettings({ enabled: false });
        let res = mockRes();
        await publicHandler(publicReq({ resource: 'page', slug: 'lyra' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.enabled).toBe(false);
        const offBody = res.body;
        expect(Object.keys(res.body).sort()).toEqual(['enabled', 'motto', 'notices', 'org']);
        // The OFF projection goes out no-store, as the page-off 404 it replaced did — the
        // moment the page is turned ON, the next fetch shows it, not a held OFF body.
        expect(res.headers['Cache-Control']).toBe('no-store');

        // The short name finds nothing here: whatever it says, this is the one organisation's page.
        res = mockRes();
        await publicHandler(publicReq({ resource: 'page', slug: 'ghost' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.org).toEqual(offBody.org);
    });

    it('resource=page with the page ON is cacheable for exactly the projection cache’s TTL, and no longer', async () => {
        const res = mockRes();
        await publicHandler(publicReq({ resource: 'page', slug: 'lyra' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.enabled).toBe(true);
        expect(res.headers['Cache-Control']).toBe(`public, max-age=${PUBLIC_PAGE_MAX_AGE_S}`);
        expect(PUBLIC_PAGE_MAX_AGE_S * 1000).toBe(PUBLIC_PAGE_CACHE_TTL_MS);
    });

    it.each(['stats', 'services', 'testimonials'])('resource=%s is 404 while the page is off, even with the module on', async (resource) => {
        h.settings = onSettings({ enabled: false, modules: { stats: true, testimonials: true, services: true, links: true } });
        const res = mockRes();
        await publicHandler(publicReq({ resource, slug: 'lyra' }), res);
        expect(res.statusCode).toBe(404);
    });

    // The purpose is a server boundary: the wire withholds what the door withholds.
    describe('the purpose gate on the two lazy resources', () => {
        const allOn = (purpose: string) => onSettings({ purpose, modules: { stats: true, testimonials: true, services: true, links: true }, featuredTestimonialIds: ['sr-1'] });
        beforeEach(() => {
            h.rows.service_types = [{ name: 'Medical', icon: 'fa-kit', color: '#ff0000', description: 'Field medic', is_active: true }];
            h.rows.service_requests = [{ id: 'sr-1', client_rating: 5, client_feedback: 'CLIENT-QUOTE', service_type: 'Medical', updated_at: '2026-09-01T00:00:00Z' }];
        });

        it.each([
            ['services', 'recruiting'], ['services', 'presence'],
            ['testimonials', 'recruiting'], ['testimonials', 'presence'],
        ])('resource=%s is 404 under %s with the page ON and the module on — the org does not take outside work', async (resource, purpose) => {
            h.settings = allOn(purpose);
            const res = mockRes();
            await publicHandler(publicReq({ resource, slug: 'lyra' }), res);
            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({ error: 'not_found' });
            expect(JSON.stringify(res.body)).not.toContain('Medical');
            expect(JSON.stringify(res.body)).not.toContain('CLIENT-QUOTE');
            // Refused BEFORE the rows are read: the gate is the projection's purpose, not a strip.
            expect(h.reads.map((r) => r.table)).not.toContain('service_types');
        });

        it.each([
            ['services', 'client_services'], ['services', 'both'],
            ['testimonials', 'client_services'], ['testimonials', 'both'],
        ])('resource=%s answers under %s', async (resource, purpose) => {
            h.settings = allOn(purpose);
            const res = mockRes();
            await publicHandler(publicReq({ resource, slug: 'lyra' }), res);
            expect(res.statusCode).toBe(200);
            expect(res.body.items).toHaveLength(1);
        });

        it('resource=stats is drawn in every mode (AT A GLANCE rides the rail whatever the purpose) — it stays module-gated only', async () => {
            h.settings = allOn('recruiting');
            const res = mockRes();
            await publicHandler(publicReq({ resource: 'stats', slug: 'lyra' }), res);
            expect(res.statusCode).toBe(200);
            expect(res.body).toHaveProperty('medianPickupMinutes');
        });

        it('the preview and the wire agree: under recruiting the preview’s inline rows are empty exactly where the resources refuse', async () => {
            h.settings = allOn('recruiting');
            const preview = await getPublicPageData('lyra', { preview: true });
            if (preview?.enabled !== true) throw new Error('expected the full projection');
            expect(preview.services).toEqual([]);
            expect(preview.testimonials).toEqual([]);
        });
    });

    it('A service on the wire is its name, icon and description — the per-service colour hex is neither selected nor sent', async () => {
        h.settings = onSettings({ modules: { stats: false, testimonials: false, services: true, links: false } });
        h.rows.service_types = [{ name: 'Medical', icon: 'fa-kit', color: '#ff0000', description: 'Field medic', is_active: true }];
        const res = mockRes();
        await publicHandler(publicReq({ resource: 'services', slug: 'lyra' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.items).toEqual([{ name: 'Medical', icon: 'fa-kit', description: 'Field medic' }]);
        expect(JSON.stringify(res.body)).not.toContain('#ff0000');
        // The reader itself (the resource keeps its own 10-min cache, so pin the read directly):
        // explicit columns, the colour not among them, in-org, active only, capped.
        h.reads = [];
        expect(await getPublicServicesForOrg(ORG)).toEqual([{ name: 'Medical', icon: 'fa-kit', description: 'Field medic' }]);
        const read = readOf('service_types');
        expect(read?.cols).toBe('name, icon, description');
        expect(read?.calls).toContainEqual(['eq', 'organization_id', ORG]);
        expect(read?.calls).toContainEqual(['eq', 'is_active', true]);
        expect(read?.calls).toContainEqual(['limit', 200]);
        // The preview's inline rows are the same reader.
        const preview = await getPublicPageData('lyra', { preview: true });
        expect(preview?.enabled === true && preview.services).toEqual([{ name: 'Medical', icon: 'fa-kit', description: 'Field medic' }]);
        // The reader fails closed on a missing org.
        await expect(getPublicServicesForOrg('')).rejects.toThrow(/organizationId is required/);
    });

    it('the projection is cached by ORG and rebuilt after updatePublicPageConfig’s invalidation', async () => {
        let res = mockRes();
        await publicHandler(publicReq({ resource: 'page', slug: 'lyra' }), res);
        expect(res.body.enabled).toBe(true);
        const orgReads = () => h.reads.filter((r) => r.table === 'organizations').length;
        const before = orgReads();
        // A second request is served from the cache: no org read, no rebuild.
        res = mockRes();
        await publicHandler(publicReq({ resource: 'page', slug: 'lyra' }), res);
        expect(orgReads()).toBe(before);
        expect(cache.get(publicPageCacheKey(ORG))).toBeDefined();
        // The switch flips and the writer invalidates: the next request rebuilds and sees it.
        h.settings = onSettings({ enabled: false });
        cache.invalidate(publicPageCacheKey(ORG));
        res = mockRes();
        await publicHandler(publicReq({ resource: 'page', slug: 'lyra' }), res);
        expect(res.body.enabled).toBe(false);
    });
});

// -----------------------------------------------------------------------------
// The REAL getDutyReading with the mode in hand selects nothing from `settings`
// -----------------------------------------------------------------------------
describe('lib/db/duty.ts getDutyReading({ mode })', () => {
    it('with the mode passed, the reading never touches `settings`; without it, it reads them (the authed board’s path)', async () => {
        const duty = await vi.importActual<typeof import('../lib/db/duty')>('../lib/db/duty');
        h.rows.duty_shifts = [{ id: 'f1f1f1f1-0000-4000-8000-000000000007', user_id: 7 }];
        h.rows.users = [{ id: 7 }];
        h.rows.settings = [{ key: 'brandingConfig', value: { dutyMode: 'availability' } }, { key: 'discordConfig', value: { botToken: 'enc:SECRET' } }];

        h.reads = [];
        const withMode = await duty.getDutyReading(ORG, { mode: 'availability' });
        expect(withMode).toEqual({ mode: 'availability', onDutyCount: 1 });
        expect(h.reads.map((r) => r.table)).not.toContain('settings');
        expect(h.reads.map((r) => r.table)).toContain('duty_shifts');

        h.reads = [];
        const withoutMode = await duty.getDutyReading(ORG);
        expect(withoutMode).toEqual({ mode: 'availability', onDutyCount: 1 });
        expect(h.reads.map((r) => r.table)).toContain('settings');

        // Mode off in hand: 0 and the board is not read.
        h.reads = [];
        expect(await duty.getDutyReading(ORG, { mode: 'off' })).toEqual({ mode: 'off', onDutyCount: 0 });
        expect(h.reads).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
// GET /api/query?target=public-preview — the tab's own permission, the session's org
// -----------------------------------------------------------------------------
describe('public-preview', () => {
    const admin = () => ({ id: 7, organizationId: ORG, auth_user_id: 'not-the-owner', permissions: ['admin:config:branding'] });

    it('the permission is the tab’s own', () => {
        expect(PUBLIC_PREVIEW_PERMISSION).toBe('admin:config:branding');
    });

    it('is refused with no session', async () => {
        const res = mockRes();
        await queryHandler(queryReq({ target: 'public-preview' }), res);
        expect(res.statusCode).toBe(403);
        expect(db.getPublicPageData).not.toHaveBeenCalled();
    });

    it('is refused without admin:config:branding — a member with every other permission gets nothing', async () => {
        h.decoded = { userId: 7 };
        h.user = { ...admin(), permissions: ['admin:access', 'request:dispatch', 'user:view:roster'] };
        const res = mockRes();
        await queryHandler(queryReq({ target: 'public-preview' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toMatch(/Insufficient permissions/);
        expect(db.getPublicPageData).not.toHaveBeenCalled();
    });

    it('is refused for a session on a foreign org', async () => {
        h.decoded = { userId: 7 };
        h.user = { ...admin(), organizationId: 'org-2' };
        const res = mockRes();
        await queryHandler(queryReq({ target: 'public-preview' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(db.getPublicPageData).not.toHaveBeenCalled();
    });

    it('is refused off a tenant host', async () => {
        h.ctx = { type: 'PORTAL' };
        h.decoded = { userId: 7 };
        h.user = admin();
        const res = mockRes();
        await queryHandler(queryReq({ target: 'public-preview' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
    });

    it('is refused for a banned member even with the permission — and the ban check runs when ownerId is unset', async () => {
        h.ctx = { type: 'TENANT', organizationId: ORG, slug: 'lyra' }; // no ownerId on the row
        h.decoded = { userId: 7 };
        h.user = { ...admin(), auth_user_id: undefined };
        vi.mocked(db.findActiveBan).mockResolvedValueOnce({ id: 'ban-1' } as never);
        const res = mockRes();
        await queryHandler(queryReq({ target: 'public-preview' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_BANNED');
        expect(db.getPublicPageData).not.toHaveBeenCalled();
    });

    it('with the permission it returns getPublicPageData(<the org row’s slug>, { preview: true }) — the full projection with the page OFF, never cached', async () => {
        h.settings = onSettings({ enabled: false });
        h.decoded = { userId: 7 };
        h.user = admin();
        const res = mockRes();
        await queryHandler(queryReq({ target: 'public-preview', slug: 'someone-else' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(db.getPublicPageData).toHaveBeenCalledWith('lyra', { preview: true });
        expect(res.body.enabled).toBe(true);
        expect(res.body.motto).toBe('Nobody left behind');
        expect(res.body.memberCount).toBe(412);
        expect(res.headers['Cache-Control']).toBe('no-store');
        // The preview never primes the anonymous cache.
        expect(cache.get(publicPageCacheKey(ORG))).toBeUndefined();
    });
});

// -----------------------------------------------------------------------------
// request:create — the arrival door: two public words, else the caller's rule
// -----------------------------------------------------------------------------
describe('request:create door', () => {
    const create = (door: unknown, isClient: boolean) => {
        h.isClient = isClient;
        return (requestActions['request:create'] as unknown as (p: unknown) => Promise<unknown>)({
            newRequest: { serviceType: 'Medical', location: 'Grim HEX', description: 'Down', urgency: 'High' },
            userId: 5, organizationId: ORG, user: { roleId: 9, permissions: [] }, door,
        });
    };

    it.each(['public_page', 'directory'])('a Client naming %s files through it', async (door) => {
        await create(door, true);
        expect(h.created[0].door).toBe(door);
    });

    it.each([undefined, 'client_home', 'logged_by_member', 'DIRECTORY', 42, { door: 'public_page' }])('a Client naming %s files through client_home', async (door) => {
        await create(door, true);
        expect(h.created[0].door).toBe('client_home');
    });

    it('a member’s claim is never read — logged_by_member whatever the payload says', async () => {
        await create('public_page', false);
        expect(h.created[0].door).toBe('logged_by_member');
    });

    it('a Client role that cannot be placed fails closed to the narrower door: a staff member files through client_home', async () => {
        const asStaff = (door: unknown) => (requestActions['request:create'] as unknown as (p: unknown) => Promise<unknown>)({
            newRequest: { serviceType: 'Medical', location: 'Grim HEX', description: 'Down', urgency: 'High' },
            userId: 5, organizationId: ORG, user: { roleId: 7, permissions: ['operations:view', 'request:dispatch'] }, door,
        });
        h.isClient = false;
        h.unplaced = true;
        await asStaff(undefined);
        expect(h.created[0].door).toBe('client_home');
        h.unplaced = false;
        await asStaff(undefined);
        expect(h.created[1].door).toBe('logged_by_member');
        await create(undefined, true);
        expect(h.created[2].door).toBe('client_home');
    });
});
