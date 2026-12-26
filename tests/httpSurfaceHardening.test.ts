import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// HARDENING OF THE HTTP SURFACE ITSELF (server.ts + api/query.ts) — the routing,
// parameter-typing, second-auth-mechanism and rate-limiting layer that sits UNDER the
// permission/tenant gates the rest of the suite covers.
//
// Four things are pinned here:
//   1. /api/manifest cannot be steered onto another query target. The fix is
//      structural: call the sub-handler directly.
//   2. Every caller-supplied query param is TYPE-GUARDED. A duplicated param
//      (`?id=a&id=b`) is an ARRAY in Express; casting it to string sent an array into
//      `.eq()` (matches nothing → looks like "row absent") or into `parseInt()` (takes
//      the first element). handleState already guarded `subset`; nothing else did.
//   3. The federation feed — the platform's SECOND auth mechanism (x-api-key) — is
//      audited, throttled, maintenance-gated, subscription-gated, cursor-validated,
//      and tells the caller when its row cap truncated the answer.
//   4. The two unauthenticated, uncached, DB-touching routes outside the /api limiter
//      (the SSR catch-all and /sw.js) are bounded.

const h = vi.hoisted(() => ({
    ctx: null as any,
    platformSettings: {} as any,
    keyData: null as any,
    orgRow: { data: { subscription_status: 'active' } as any, error: null as any },
    feed: null as any,
    audits: [] as any[],
    calls: { verifyApiKey: 0, getPublicFeedData: 0, feedArgs: [] as any[], getWarrantDetail: 0, keyScopes: [] as unknown[] },
    ctxReads: 0,
    settingsRows: null as any,
    // lib/themeGround.ts DASHBOARD_LIGHT_LIVE: true (live, the shipped state) unless a test sets it false (the held branch).
    dashboardLight: true,
}));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return h.dashboardLight; } };
});

vi.mock('../lib/context', async (importOriginal) => ({
    ORG_UNREADABLE_WORDS: (await importOriginal<typeof import('../lib/context')>()).ORG_UNREADABLE_WORDS,
    resolveContext: async () => { h.ctxReads += 1; return h.ctx; },
}));
vi.mock('../lib/audit', () => ({
    securityAudit: (fields: any) => { h.audits.push(fields); },
    registerSecurityEventSink: () => { /* no sink in tests */ },
}));

// Chainable supabase stub. The only query api/query.ts issues on the paths under test
// here is the feed's org-suspension lookup, which terminates in maybeSingle().
function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'or']) {
        b[m] = () => b;
    }
    b.maybeSingle = async () => { if (h.orgRow instanceof Error) throw h.orgRow; return h.orgRow; };
    b.then = (resolve: any) => resolve({ count: 1, data: h.settingsRows, error: null });
    return b;
}

vi.mock('../lib/db', () => ({
    supabase: sbBuilder(),
    getPlatformSettings: async () => h.platformSettings,
    getAllSettings: async () => ({}),
    getUserById: async () => null,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    // The enforcement gate reads this on every authed request and fails closed (503) when
    // it is missing — a clear org here keeps these cases about what they test.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
    getBanNotice: async () => null,
    getSystemRoles: async () => ({ admin: { id: 4 } }),
    hasFeature: async () => true,
    isGovernmentEnabled: async () => true,
    getWarrantDetail: async () => { h.calls.getWarrantDetail++; return { id: 'w1' }; },
    verifyApiKey: async (_key: string, scope: unknown) => {
        h.calls.verifyApiKey++;
        h.calls.keyScopes.push(scope);
        if (h.keyData === 'fault') throw new (await import('../lib/errors')).ApiKeyLookupFailed();
        return h.keyData;
    },
    getPublicFeedData: async (since?: string, orgId?: string) => {
        h.calls.getPublicFeedData++;
        h.calls.feedArgs.push({ since, orgId });
        if (h.feed instanceof Error) throw h.feed;
        return h.feed;
    },
}));

const query = await import('../api/query');
const handler = query.default;
const { handleManifest, FEED_ROW_CAP, _resetFeedRateLimits, pruneFeedRateLimitBuckets, _resetManifestCache } = query;
const { MODULE_OFF_FEED_WORDS } = await import('../lib/db/feedGate');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.send = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
function mockReq(query: any, headers: Record<string, any> = {}) {
    return {
        method: 'GET',
        query,
        headers: { host: 'acme.myrsi.org', 'cf-connecting-ip': '203.0.113.7', ...headers },
    } as any;
}

const emptyFeed = () => ({
    reports: [] as any[],
    warrants: [] as any[],
    bulletins: [] as any[],
    _meta: {
        maxShareableLevel: 2,
        totalReportsBeforeFilter: 0,
        totalBulletinsBeforeFilter: 0,
        reportsExcludedByMarker: 0,
        reportsExcludedByClearance: 0,
        bulletinsExcludedByMarker: 0,
        bulletinsExcludedByClearance: 0,
    },
});

let savedVerifySecret: string | undefined;
beforeAll(() => {
    // getClientIp only honours CF-Connecting-IP in "firewall-only" mode (no origin
    // verify secret). Pin that so the per-IP limiter has a real key rather than
    // 'unknown', which fails open by design.
    savedVerifySecret = process.env.CF_ORIGIN_VERIFY_SECRET;
    delete process.env.CF_ORIGIN_VERIFY_SECRET;
});
afterAll(() => {
    if (savedVerifySecret !== undefined) process.env.CF_ORIGIN_VERIFY_SECRET = savedVerifySecret;
});

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'acme' };
    h.platformSettings = {};
    h.keyData = { id: 'key-1', organization_id: 'org-1' };
    h.orgRow = { data: { subscription_status: 'active' }, error: null };
    h.feed = emptyFeed();
    h.audits = [];
    h.calls = { verifyApiKey: 0, getPublicFeedData: 0, feedArgs: [], getWarrantDetail: 0, keyScopes: [] };
    _resetFeedRateLimits();
    _resetManifestCache();
});

const repoRoot = process.cwd();
const read = (p: string) => readFileSync(join(repoRoot, p), 'utf8');

// ---------------------------------------------------------------------------
// 1. MANIFEST TARGET FORGERY
// ---------------------------------------------------------------------------
describe('/api/manifest — the target is structurally unforgeable', () => {
    it('server.ts calls handleManifest directly and no longer rewrites req.url', () => {
        const src = read('server.ts');
        // The forgeable idiom, anywhere in the file. `req.url = req.url + sep + 'target=…'`
        // is what a trailing '#' defeats: parseurl treats the appended text as a fragment
        // and drops it, so the rewritten target never survives to req.query.
        // (Matched as an ASSIGNMENT, so the comment documenting why the rewrite is gone
        // doesn't trip the guard.)
        expect(src).not.toMatch(/^\s*req\.url\s*=/m);

        // …and the route body itself dispatches to the sub-handler, not the generic one.
        const start = src.indexOf("app.get('/api/manifest'");
        expect(start).toBeGreaterThan(-1);
        const route = src.slice(start, src.indexOf('});', start));
        expect(route).toMatch(/await handleManifest\(req, res\)/);
        expect(route).not.toMatch(/queryFn/);
    });

    it('handleManifest ignores a forged ?target and always answers a manifest', async () => {
        const res = mockRes();
        await handleManifest(mockReq({ target: 'state', subset: 'warrants' }), res);
        expect(res.statusCode).toBe(200);
        // A manifest, not org state.
        expect(res.body.start_url).toBe('/?source=pwa');
        expect(res.body.warrants).toBeUndefined();
        expect(h.calls.getWarrantDetail).toBe(0);
    });

    // The host form names its org by the request's host, which a URL-keyed edge cannot see, so it is never kept; the slug form
    // every page links names its org in the URL and stays edge-cacheable.
    it('the host form is never kept by a cache; the slug form is', async () => {
        const hostForm = mockRes();
        await handleManifest(mockReq({}, { 'x-forwarded-host': 'other.myrsi.org' }), hostForm);
        expect(hostForm.statusCode).toBe(200);
        expect(hostForm.headers['Cache-Control']).toBe('no-store');
        expect(hostForm.headers['CDN-Cache-Control']).toBe('no-store');
        const slugForm = mockRes();
        await handleManifest(mockReq({ slug: 'acme' }), slugForm);
        expect(slugForm.headers['Cache-Control']).toBe('public, s-maxage=60, stale-while-revalidate=300');
    });

    it('a format-invalid ?slug never reaches the DB and still yields a valid manifest', async () => {
        const res = mockRes();
        await handleManifest(mockReq({ slug: '../../etc/passwd' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.name).toBeTruthy();
        expect(res.body.icons.length).toBeGreaterThan(0);
    });

    // The splash an installed app opens on is the ground the boot node stands on, always; the status bar is the shell's chrome,
    // or the org's own colour (its share card's, else its branding's), as the served page says; and nothing locks the app to
    // portrait.
    it("The splash is the v16 ground; the status bar is the chrome, or the org's own colour; no locked orientation", async () => {
        _resetManifestCache();
        try {
            const plain = mockRes();
            await handleManifest(mockReq({ slug: 'k14-plain' }), plain);
            expect(plain.body.theme_color).toBe('#080d18');
            expect(plain.body.background_color).toBe('#060a12');
            expect(plain.body).not.toHaveProperty('orientation');
            h.settingsRows = [{ key: 'openGraphConfig', value: { themeColor: '#E11D48' } }];
            const own = mockRes();
            await handleManifest(mockReq({ slug: 'k14-own' }), own);
            expect(own.body.theme_color).toBe('#e11d48');
            expect(own.body.background_color).toBe('#060a12');
            h.settingsRows = [{ key: 'brandingConfig', value: { themeColor: '#0F766E' } }];
            const branded = mockRes();
            await handleManifest(mockReq({ slug: 'k14-branded' }), branded);
            expect(branded.body.theme_color).toBe('#0f766e');
            // Light mode, were the switch false (held): a light org's installed app opens on the dark ground under the dark chrome,
            // as before.
            h.dashboardLight = false;
            h.settingsRows = [{ key: 'themeConfig', value: { enabled: false, surface: 'light' } }];
            const held = mockRes();
            await handleManifest(mockReq({ slug: 'k14-light-held' }), held);
            expect(held.body.theme_color).toBe('#080d18');
            expect(held.body.background_color).toBe('#060a12');
            // Live: the light ground under the light chrome (the org's default: a manifest knows no member), and its own colour
            // still stands.
            h.dashboardLight = true;
            const light = mockRes();
            await handleManifest(mockReq({ slug: 'k14-light' }), light);
            expect(light.body.theme_color).toBe('#ffffff');
            expect(light.body.background_color).toBe('#eef1f6');
            h.settingsRows = [{ key: 'themeConfig', value: { surface: 'light' } }, { key: 'openGraphConfig', value: { themeColor: '#E11D48' } }];
            const lightOwn = mockRes();
            await handleManifest(mockReq({ slug: 'k14-light-own' }), lightOwn);
            expect(lightOwn.body.theme_color).toBe('#e11d48');
            expect(lightOwn.body.background_color).toBe('#eef1f6');
        } finally {
            h.settingsRows = null;
            h.dashboardLight = true;
            _resetManifestCache();
        }
    });

    // The MyRSI set where the org has no icon (or carries a platform stand-in); the rounded tile 'any' at 192, 512 and as SVG, the
    // full-bleed tile 'maskable'. An org's own icon is 'any' alone, never a mask. short_name keeps whole words.
    it('the MyRSI icon set by default; an org icon is offered as any only; short_name is cut at a word', async () => {
        _resetManifestCache();
        const read = async (slug: string, rows: unknown) => {
            h.settingsRows = rows;
            const res = mockRes();
            await handleManifest(mockReq({ slug }), res);
            return res.body;
        };
        try {
            const house = await read('pwa-house', null);
            expect(house.icons).toEqual([
                { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
                { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
                { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            ]);
            expect(house.shortcuts[0].icons).toEqual([{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }]);
            expect(house.short_name).toBe('Operations');

            const stand = await read('pwa-stand', [{ key: 'brandingConfig', value: { name: 'Lyra', iconUrl: '/icon.svg' } }]);
            expect(stand.icons).toEqual(house.icons);
            expect(stand.short_name).toBe('Lyra');

            const raster = await read('pwa-raster', [{ key: 'brandingConfig', value: { name: "Jim's Rescue Wing", iconUrl: 'https://cdn.example/lyra.png' } }]);
            expect(raster.icons.filter((i: { purpose: string }) => i.purpose === 'maskable')).toEqual([]);
            expect(raster.icons.filter((i: { src: string }) => i.src === 'https://cdn.example/lyra.png').map((i: { sizes: string }) => i.sizes)).toEqual(['192x192', '512x512']);
            expect(raster.short_name).toBe("Jim's Rescue");

            const svg = await read('pwa-svg', [{ key: 'openGraphConfig', value: { pwaIconUrl: '/uploads/own.svg' } }, { key: 'brandingConfig', value: { name: 'ACME - Mining Corp' } }]);
            expect(svg.icons).toEqual([{ src: '/uploads/own.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }]);
            expect(svg.short_name).toBe('ACME');
        } finally {
            h.settingsRows = null;
            _resetManifestCache();
        }
    });

    it('repeat fetches for the same key are served from the short-TTL cache', async () => {
        const first = mockRes();
        await handleManifest(mockReq({ slug: 'acme' }), first);
        const second = mockRes();
        await handleManifest(mockReq({ slug: 'acme' }), second);
        expect(second.statusCode).toBe(200);
        expect(second.body).toBe(first.body); // identical object ⇒ served from cache
    });

    // An org lookup that failed is could-not-tell, never the platform's manifest served and cached as this org's for its window.
    it('an unreadable org lookup answers 503, uncached, and the next readable read is a manifest', async () => {
        _resetManifestCache();
        const saved = h.ctx;
        try {
            h.ctx = { type: 'UNKNOWN', slug: 'acme', unreadable: true };
            const failed = mockRes();
            await handleManifest(mockReq({}), failed);
            expect([failed.statusCode, failed.headers['Cache-Control'], failed.body?.code]).toEqual([503, 'no-store', 'ORG_UNREADABLE']);
            h.ctx = saved;
            const next = mockRes();
            await handleManifest(mockReq({}), next);
            expect(next.statusCode).toBe(200);
        } finally {
            h.ctx = saved;
            _resetManifestCache();
        }
    });

    // Every tenant page links its manifest as ?slug=<slug> (api/index.ts), and that branch reads the org itself. A failed or thrown
    // lookup is the same 503, and nothing is cached: the next healthy read is the org's own manifest.
    it.each([
        ['answers an error', { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }],
        ['throws', new Error('fetch failed')],
    ])('the tenant page manifest (?slug=) whose org lookup %s answers 503, uncached', async (_what, failedRow) => {
        _resetManifestCache();
        const savedRow = h.orgRow;
        try {
            h.settingsRows = [{ key: 'brandingConfig', value: { name: 'ACME OWN' } }];
            h.orgRow = failedRow as any;
            const failed = mockRes();
            await handleManifest(mockReq({ slug: 'acme' }), failed);
            expect([failed.statusCode, failed.headers['Cache-Control'], failed.headers['Retry-After'], failed.body?.code])
                .toEqual([503, 'no-store', '5', 'ORG_UNREADABLE']);
            expect(failed.body?.name).toBeUndefined();
            h.orgRow = { data: { id: 'org-1' }, error: null };
            const next = mockRes();
            await handleManifest(mockReq({ slug: 'acme' }), next);
            expect([next.statusCode, next.body?.name]).toEqual([200, 'ACME OWN']);
        } finally {
            h.orgRow = savedRow;
            h.settingsRows = null;
            _resetManifestCache();
        }
    });

    it('the cache key includes the slug, so one tenant cannot be served under another', async () => {
        const a = mockRes();
        await handleManifest(mockReq({ slug: 'acme' }), a);
        const b = mockRes();
        await handleManifest(mockReq({ slug: 'other' }), b);
        expect(b.body).not.toBe(a.body);
    });
});

// ---------------------------------------------------------------------------
// 2. QUERY-PARAM TYPE GUARDS
// ---------------------------------------------------------------------------
describe('query params are type-guarded, not cast', () => {
    it('a duplicated ?target (array) is a 400, not a silently different code path', async () => {
        const res = mockRes();
        await handler(mockReq({ target: ['state', 'feed'] }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toMatch(/target/i);
    });

    it('an absent target still 404s (unknown target), not 400', async () => {
        const res = mockRes();
        await handler(mockReq({}), res);
        expect(res.statusCode).toBe(404);
    });

    it('no by-id subset reads req.query without the guard, and none casts to string', () => {
        const src = read('api/query.ts');
        // The two idioms this task removed. `const { id } = req.query` produced the
        // untyped value; `id as string` laundered an array past the type system.
        expect(src).not.toMatch(/const \{ id(: \w+)? \} = req\.query/);
        expect(src).not.toMatch(/\bid as string\b/);
        // Every caller-supplied param now goes through the single guarded reader.
        expect(src).toMatch(/function queryParam\(req: Request, name: string\): string \| undefined/);
        expect(src).toMatch(/queryParam\(req, 'id'\)/);
        expect(src).toMatch(/queryParam\(req, 'since'\)/);
        expect(src).toMatch(/queryParam\(req, 'slug'\)/);
        // …and the pre-existing subset guard is still the model (tenantScopeSweep pins it too).
        expect(src).toMatch(/typeof req\.query\.subset === 'string'/);
    });
});

// ---------------------------------------------------------------------------
// 3. FEED (x-api-key) HARDENING
// ---------------------------------------------------------------------------
// `key: null` means "send no x-api-key header at all" (an explicit `undefined` would
// fall back to the default parameter, which is the opposite of what these cases want).
const feedReq = (q: any = {}, key: string | string[] | null = 'partner-key', ip = '203.0.113.7') =>
    mockReq({ target: 'feed', ...q }, key === null ? { 'cf-connecting-ip': ip } : { 'x-api-key': key, 'cf-connecting-ip': ip });

describe('feed auth — audit trail', () => {
    it('a missing key is 401 AND leaves an audit record', async () => {
        const res = mockRes();
        await handler(feedReq({}, null), res);
        expect(res.statusCode).toBe(401);
        expect(h.audits.map(a => a.event)).toContain('feed.auth.denied');
        expect(h.audits[0].reason).toBe('missing_key');
        expect(h.calls.verifyApiKey).toBe(0);
    });

    // The door asks for the scope it serves; a key not scoped for it is refused inside verifyApiKey
    // (tests/apiKeyFeedHonesty.test.ts) and answers here as any refused key does.
    it('the feed door asks for the feed scope, and a refused key is 403 with its audit record', async () => {
        h.keyData = null;
        const res = mockRes();
        await handler(feedReq({}), res);
        expect(h.calls.keyScopes).toEqual(['feed']);
        expect(res.statusCode).toBe(403);
        expect(h.audits.map(a => a.reason)).toContain('invalid_key');
    });

    it('an array x-api-key header is treated as missing, never joined into a string', async () => {
        const res = mockRes();
        await handler(feedReq({}, ['a', 'b']), res);
        expect(res.statusCode).toBe(401);
        expect(h.calls.verifyApiKey).toBe(0);
    });

    it('an invalid key is 403 AND audited — without the key itself in the record', async () => {
        h.keyData = null;
        const res = mockRes();
        await handler(feedReq({}, 'wrong-key'), res);
        expect(res.statusCode).toBe(403);
        const denial = h.audits.find(a => a.event === 'feed.auth.denied');
        expect(denial.reason).toBe('invalid_key');
        expect(JSON.stringify(h.audits)).not.toContain('wrong-key');
    });

    // A key lookup that could not be done was a 403 "Invalid API Key" (the partner read it as revoked). Mutant: answer null
    // on a fault in verifyApiKey, or drop this catch (a 500), and this goes red.
    it('a key that could not be checked is 503 in plain words, never the refusal, and nothing is served', async () => {
        h.keyData = 'fault';
        const res = mockRes();
        await handler(feedReq({}, 'partner-key'), res);
        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({ message: query.FEED_KEY_UNCHECKED_ANSWER });
        expect(h.calls.getPublicFeedData).toBe(0);
        expect(h.audits.find((a) => a.event === 'feed.auth.denied')).toBeUndefined();
        expect(JSON.stringify([res.body, h.audits])).not.toContain('partner-key');
    });
});

describe('feed auth — throttling', () => {
    it('per-IP attempts are capped before the key is even looked up', async () => {
        h.keyData = null;
        let last = mockRes();
        // 30/min/IP. Drive well past it and assert the cap engaged.
        for (let i = 0; i < 40; i++) {
            last = mockRes();
            await handler(feedReq({}, 'guess-' + i), last);
        }
        expect(last.statusCode).toBe(429);
        expect(last.headers['Retry-After']).toBeTruthy();
        expect(h.audits.some(a => a.event === 'feed.rate_limited' && a.scope === 'ip')).toBe(true);
        // The point of checking BEFORE verification: the tail of the guess loop cost
        // no database round-trips at all.
        expect(h.calls.verifyApiKey).toBeLessThan(40);
    });

    it('a valid key is capped per-key, so one partner cannot spin the feed query', async () => {
        let last = mockRes();
        for (let i = 0; i < 25; i++) {
            last = mockRes();
            // Vary the IP so the per-IP bucket is not what trips.
            await handler(feedReq({}, 'partner-key', '198.51.100.' + i), last);
        }
        expect(last.statusCode).toBe(429);
        expect(h.audits.some(a => a.event === 'feed.rate_limited' && a.scope === 'key')).toBe(true);
        expect(h.calls.getPublicFeedData).toBeLessThan(25);
    });

    it('the limiter buckets are prunable (server.ts sweeps them on its interval)', async () => {
        await handler(feedReq(), mockRes());
        expect(pruneFeedRateLimitBuckets(Date.now() + 10 * 60_000)).toBeGreaterThan(0);
    });
});

describe('feed — platform + subscription gates', () => {
    // Sweep: in a tenants-only close the read gate tells the landing page and the portal by the host alone, so a tenant's
    // held read answers 503 with no org lookup. Mutant: the gate back on resolveContext reads the context here.
    it('a close holds a read without an org lookup, whatever address it came to', async () => {
        h.platformSettings = { maintenance_mode: true, maintenance_scope: 'tenants_only' };
        h.ctxReads = 0;
        const held = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }), held);
        expect(held.statusCode).toBe(503);
        expect(held.body?.code).toBe('PLATFORM_CLOSED');
        expect(h.ctxReads).toBe(0);
        for (const host of ['myrsi.org', 'manage.myrsi.org', '192.168.1.20:3000']) {
            const res = mockRes();
            await handler(mockReq({ target: 'state', subset: 'main' }, { host }), res);
            expect(res.statusCode, host).toBe(503);
        }
    });

    it('maintenance mode stops federation (the feed has no admin bypass)', async () => {
        h.platformSettings = { maintenance_mode: true, maintenance_scope: 'tenants_only' };
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(503);
        expect(h.calls.getPublicFeedData).toBe(0);
    });

    it('maintenance blocks the feed even when it is addressed to a non-tenant host', async () => {
        // The feed's org comes from the KEY, not the Host header, so `tenants_only`
        // scope must not let it through on the apex.
        h.ctx = { type: 'LANDING' };
        h.platformSettings = { maintenance_mode: true, maintenance_scope: 'tenants_only' };
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(503);
    });

    it('a suspended org stops federating', async () => {
        h.orgRow = { data: { subscription_status: 'suspended' }, error: null };
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.getPublicFeedData).toBe(0);
        expect(h.audits.some(a => a.event === 'feed.org_inactive.denied')).toBe(true);
    });

    // The 16.0.6 review: the key's org switched Intelligence off serves nothing, in words, audited with the module.
    it('an org with Intelligence switched off is 403 in words, audited feed.module_off.denied, and nothing is read', async () => {
        h.orgRow = { data: { subscription_status: 'active', features: { intel: { enabled: false } } }, error: null };
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: MODULE_OFF_FEED_WORDS });
        expect(MODULE_OFF_FEED_WORDS).toBe('This org has switched off the sharing this feed comes from.');
        expect(h.calls.getPublicFeedData).toBe(0);
        const audit = h.audits.find(a => a.event === 'feed.module_off.denied');
        expect(audit).toMatchObject({ outcome: 'denied', module: 'intel' });
        expect(JSON.stringify(h.audits)).not.toContain('partner-key');
    });

    it('an org row that cannot be read is a retryable 503, not a permanent 403', async () => {
        h.orgRow = { data: null, error: { message: 'boom' } };
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(503);
        expect(h.calls.getPublicFeedData).toBe(0);
    });

    it('an active org federates normally', async () => {
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.getPublicFeedData).toBe(1);
    });

    // A feed that could not be read whole (a list, the markers, the sharing ceiling) is a 500 the partner retries, never a 200
    // over an empty or level-0 window.
    it('a feed that could not be read whole is a 500, never a 200', async () => {
        h.feed = new Error('Feed temporarily unavailable');
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({ message: 'Internal Error' });
    });
});

describe('feed — the `since` cursor', () => {
    it('a malformed cursor is a loud 400, never a silent empty 200', async () => {
        const res = mockRes();
        await handler(feedReq({ since: 'yesterday' }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toMatch(/since/i);
        // The whole failure mode: an unusable cursor used to reach the query, error
        // inside it, and come back as an empty 200 — which advances a partner's cursor.
        expect(h.calls.getPublicFeedData).toBe(0);
    });

    it('a duplicated ?since (array) is rejected, not coerced', async () => {
        const res = mockRes();
        await handler(feedReq({ since: ['2026-01-01T00:00:00Z', 'junk'] }), res);
        expect(res.statusCode).toBe(400);
        expect(h.calls.getPublicFeedData).toBe(0);
    });

    it('a Postgres timestamptz cursor (as syncTrustedFeeds sends it) is accepted and canonicalised', async () => {
        const res = mockRes();
        await handler(feedReq({ since: '2026-08-06T12:34:56.789123+00:00' }), res);
        expect(res.statusCode).toBe(200);
        const sent = h.calls.feedArgs[0].since;
        expect(sent).toBe('2026-08-06T12:34:56.789Z');
        // Canonicalising drops sub-millisecond precision, which can only WIDEN the
        // window (a re-sent row the importer dedupes) — it must never move forward.
        expect(Date.parse(sent)).toBeLessThanOrEqual(Date.parse('2026-08-06T12:34:56.789123+00:00'));
    });

    it('a date-only cursor and a bare-offset timestamp are both accepted', async () => {
        const a = mockRes();
        await handler(feedReq({ since: '2026-08-06' }), a);
        expect(a.statusCode).toBe(200);
        const b = mockRes();
        await handler(feedReq({ since: '2026-08-06 12:34:56.789+00' }), b);
        expect(b.statusCode).toBe(200);
    });

    it('an empty ?since means "no cursor" (a superset), not an error', async () => {
        const res = mockRes();
        await handler(feedReq({ since: '' }), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.feedArgs[0].since).toBeUndefined();
    });
});

describe('feed — row-cap truncation is visible', () => {
    it('a saturated collection sets _meta.truncated', async () => {
        const feed = emptyFeed();
        feed.reports = Array.from({ length: FEED_ROW_CAP }, (_, i) => ({ id: 'r' + i }));
        feed._meta.totalReportsBeforeFilter = FEED_ROW_CAP;
        h.feed = feed;
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.statusCode).toBe(200);
        expect(res.body._meta.truncated).toBe(true);
        expect(res.body._meta.rowCap).toBe(FEED_ROW_CAP);
    });

    it('truncation is detected from the PRE-filter count, not the delivered count', async () => {
        // The cap is applied before the marker/clearance filter, so a partner can be
        // handed 3 rows out of a saturated 500-row window. Reporting on the delivered
        // count would call that "not truncated" and the partner would advance its cursor.
        const feed = emptyFeed();
        feed.reports = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }];
        feed._meta.totalReportsBeforeFilter = FEED_ROW_CAP;
        h.feed = feed;
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.body._meta.truncated).toBe(true);
    });

    it('an unsaturated feed reports truncated:false and still withholds the volume counts', async () => {
        const res = mockRes();
        await handler(feedReq(), res);
        expect(res.body._meta.truncated).toBe(false);
        expect(res.body._meta.maxShareableLevel).toBe(2);
        // The withheld-volume counts stay server-side — they would tell a key-holding
        // ally how much intel it is NOT cleared to see.
        expect(res.body._meta.totalReportsBeforeFilter).toBeUndefined();
        expect(res.body._meta.reportsExcludedByClearance).toBeUndefined();
    });

    it('FEED_ROW_CAP matches the cap getPublicFeedData actually applies', () => {
        // The cap is a literal in lib/db/system.ts; this file mirrors it to describe
        // truncation, so pin the two together rather than let them drift.
        const src = read('lib/db/system.ts');
        const start = src.indexOf('export async function getPublicFeedData');
        expect(start).toBeGreaterThan(-1);
        const after = src.indexOf('\nexport ', start + 10);
        const feedFn = src.slice(start, after === -1 ? undefined : after);
        // The three collection queries. (The marker lookup uses .limit(REF_LIST_LIMIT),
        // a named const, so it is not picked up by this numeric-literal scan.)
        const limits = [...feedFn.matchAll(/\.limit\((\d+)\)/g)].map(m => Number(m[1]));
        expect(limits.length).toBeGreaterThanOrEqual(3);
        for (const l of limits) expect(l).toBe(FEED_ROW_CAP);
    });
});

// ---------------------------------------------------------------------------
// 4. RATE LIMITING OF THE UNAUTHENTICATED, DB-TOUCHING ROUTES
// ---------------------------------------------------------------------------
describe('server.ts — the routes outside the /api limiter are bounded', () => {
    const src = read('server.ts');

    it('the SSR catch-all is rate-limited, and skips static-asset-shaped paths', () => {
        expect(src).toMatch(/const ssrLimiter = rateLimit\(/);
        expect(src).toMatch(/app\.get\(\/\(\.\*\)\/, ssrLimiter,/);
        // A stale-service-worker client emits a burst of missing-chunk requests during
        // a deploy window; those must not spend a real user's HTML budget.
        //
        // BUT the skip predicate must be the SAME test the handler's 404 short-circuit
        // uses. It was originally STATIC_ASSET_404_RE, which also matches the `/assets/`
        // PREFIX while the handler keys on a DOT — so `/assets/<no-dot>` was skipped by
        // the limiter yet still rendered a full SSR page. That left real users capped and
        // the attacker uncapped: an unbounded unauthenticated path to the very
        // resolveContext + settings reads this limiter exists to bound.
        expect(src).toMatch(/skip: \(req\) => !rendersSsr\(req\.path\)/);
        expect(src, 'the skip predicate and the handler 404 must share one definition')
            .toMatch(/const rendersSsr = \(path: string\) => !\(path\.includes\('\.'\) && !path\.endsWith\('\.html'\)\)/);
        // ...and the prefix-matching regex must NOT be what gates the limiter any more.
        expect(src).not.toMatch(/skip: \(req\) => STATIC_ASSET_404_RE\.test\(req\.path\)/);
    });

    it('the SSR limit is loose enough for real page loads (a 429 here is a blank page)', () => {
        const block = src.slice(src.indexOf('const ssrLimiter'), src.indexOf('const ssrLimiter') + 400);
        const max = Number(/max:\s*(\d+)/.exec(block)?.[1]);
        expect(max).toBeGreaterThanOrEqual(60);
    });

    it('/sw.js is rate-limited and memoised per HOST (never across tenants)', () => {
        expect(src).toMatch(/app\.get\('\/sw\.js', swLimiter,/);
        expect(src).toMatch(/const swLimiter = rateLimit\(/);
        expect(src).toMatch(/swCache\.set\(key/);
        // The cache key is the host resolveContext() itself keys on — anything looser
        // would serve one org's branding inside another org's service worker.
        expect(src).toMatch(/function hostCacheKey/);
        expect(src).toMatch(/const key = hostCacheKey\(req\)/);
        // Still uncacheable at the CDN: the DEPLOY_ID inside it changes per deploy.
        expect(src).toMatch(/no-cache, no-store, must-revalidate/);
    });

    it('the feed limiter buckets are swept by the server cleanup interval', () => {
        expect(src).toMatch(/pruneFeedRateLimitBuckets\(now\)/);
        expect(src).toMatch(/pruneServiceWorkerCache\(now\)/);
    });
});
