// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The door's SSR injection
// =============================================================================
// The real api/index.ts handler over the REAL lib/db/public.ts (a row-store stub under
// lib/db/common counts every read), against a stubbed context, a stubbed settings read for
// the meta tags and a stubbed index.html. What is pinned:
//   - The first render builds the projection; the SECOND render reads NOTHING — the
//     injection is a cache hit, and a hot /api/public?resource=page cache spares the SSR
//     too.
//   - the OFF projection is injected as the loader returns it (the door paints on first
//     render with the page off, the org's notices under `notices`) — no second read, no
//     merge, no dormant announcements path.
//   - A SUSPENDED org is never asked for its page, and the boot-branding OFF projection is
//     injected in its place — the four keys, `notices: []`, nothing computed.
//   - nothing is injected for an unresolvable org (null) or a projection that threw — and the
//     document is still served, not redirected;
//   - the JSON is escaped for a <script> context (`</script>` in a motto cannot close the tag);
//   - the settings read for the meta tags no longer asks for publicPageConfig.
//   - A document that CARRIES the session cookie reads no page and injects none; a visitor's page is read by the org the
//     context resolved, its row beside its settings; the three meta keys are held 30 s an org.

const h = vi.hoisted(() => ({
    ctx: { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false } as Record<string, unknown>,
    settingsRows: [{ key: 'brandingConfig', value: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' } }] as Array<{ key: string; value: unknown }>,
    inKeys: null as string[] | null,
    /** The meta tags' settings reads, and what the next one answers instead of the rows. */
    metaReads: 0,
    metaError: null as unknown,
    metaGate: null as Promise<void> | null,
    /** How the organizations row was asked for, and a gate it waits on. */
    orgBy: [] as string[],
    orgGate: null as Promise<void> | null,
    // --- the projection's own reads (lib/db/public.ts over the row-store stub) ---
    orgRow: null as Record<string, unknown> | null,
    settings: {} as Record<string, unknown>,
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    reads: [] as string[],
    duty: { mode: 'availability', onDutyCount: 1 } as { mode: string; onDutyCount: number; unknown?: true },
    /** The barrel's `getPublicPageCached` — defaults to the REAL loader; a test may override it. */
    loader: vi.fn(),
}));

vi.mock('../lib/context.js', () => ({ resolveContext: vi.fn(async () => h.ctx) }));
vi.mock('../lib/db.js', () => ({
    getPublicPageCached: (...args: unknown[]) => h.loader(...args),
    getPlatformSettings: vi.fn(async () => ({})),
    getPublishedNewsPost: vi.fn(async () => null),
}));
vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const b: any = {};
        b.select = () => { h.reads.push(table); return b; };
        for (const m of ['not', 'gte', 'contains', 'order', 'limit', 'in', 'is', 'gt']) b[m] = () => b;
        b.eq = (col: string, value: unknown) => { if (table === 'organizations') h.orgBy.push(`${col}=${String(value)}`); return b; };
        b.maybeSingle = async () => (table === 'organizations' && h.orgGate ? h.orgGate : Promise.resolve()).then(() => ({ data: table === 'organizations' ? h.orgRow : null, error: null }));
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: h.rows[table] || [], error: null });
        return b;
    };
    return {
        supabase: { from, rpc: async () => { h.reads.push('rpc:public_stats_for_org'); return { data: [], error: null }; } },
        handleSupabaseError: () => {},
        safeFetch: async () => [],
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
    };
});
vi.mock('../lib/db/system', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/system')>();
    return { ...actual, getPublicSettings: async () => { h.reads.push('settings:public'); return h.settings; } };
});
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => { h.reads.push('duty:reading'); return h.duty; } }));
// api/index.ts's OWN client, for the meta-tag settings read (never the projection's).
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const q = {
                select: () => q,
                in: (_col: string, keys: string[]) => { h.inKeys = keys; return q; },
                limit: () => q,
                eq: () => q,
                is: () => q,
                then: (resolve: (v: unknown) => void) => {
                    h.metaReads += 1;
                    const answer = h.metaError ? { data: null, error: h.metaError } : { data: h.settingsRows, error: null };
                    void (h.metaGate ?? Promise.resolve()).then(() => resolve(answer));
                },
            };
            return q;
        },
    }),
}));
vi.mock('fs', async () => {
    const actual = await vi.importActual<typeof import('fs')>('fs');
    return {
        ...actual,
        default: { ...actual, readFileSync: () => '<!doctype html><html><head><title>x</title></head><body><div id="root"></div><script src="/a.js"></script></body></html>' },
    };
});

const handler = (await import('../api/index')).default;
const realPublic = await import('../lib/db/public');
const { cache } = await import('../lib/cache');
const { publicPageCacheKey } = await import('../lib/db/system');
const { DOCUMENT_SETTINGS_TTL_MS, dropDocumentSettings } = await import('../lib/db/publicCaches');
const publicHandler = (await import('../api/public')).default;

type Sent = { html: string; redirected: string | null };

async function serve(cookie?: string): Promise<Sent> {
    let html = '';
    let redirected: string | null = null;
    const req = { headers: cookie ? { cookie } : {}, path: '/', method: 'GET' } as unknown as import('express').Request;
    const res = {
        setHeader: vi.fn(),
        send: vi.fn((body: string) => { html = body; }),
        redirect: vi.fn((_code: number, to: string) => { redirected = to; }),
        locals: {},
    } as unknown as import('express').Response;
    await handler(req, res);
    return { html, redirected };
}

/** The injected projection, parsed back from the <script> the browser would run — or null when absent. */
function injected(html: string): Record<string, unknown> | null {
    const m = /window\.__PUBLIC_PAGE__=(.*?)<\/script>/s.exec(html);
    if (!m) return null;
    // The injection escapes < > & as \u003c \u003e \u0026, which JSON.parse restores.
    return JSON.parse(m[1]) as Record<string, unknown>;
}

const OFF_KEYS = ['enabled', 'motto', 'notices', 'org'];

const onConfig = (over: Record<string, unknown> = {}) => ({
    enabled: true, purpose: 'client_services', listed: true, referral: false, tags: [], founded: null,
    motto: 'Nobody stays stranded', blurb: '', modules: { stats: true, testimonials: false, services: true, links: false },
    links: [], featuredTestimonialIds: [], ...over,
});

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
    h.inKeys = null;
    h.metaReads = 0;
    h.metaError = null;
    h.metaGate = null;
    h.orgBy = [];
    h.orgGate = null;
    dropDocumentSettings('org-1');
    h.orgRow = { id: 'org-1', subscription_status: 'active', member_count: 412 };
    h.settings = { publicPageConfig: onConfig(), brandingConfig: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' } };
    // As the DB returns them (the projection orders in the query, newest first); the stub
    // applies no order of its own, so the fixture is already in that order.
    h.rows = {
        announcements: [
            { id: 'new', title: 'Newer', body: 'b', author: 'ops', type: 'Information', audience: ['Login Screen'], publish_date: '2026-09-15', expiry_date: '2026-10-01T00:00:00.000Z' },
            { id: 'expired', title: 'Expired', body: 'b', author: 'ops', type: 'Information', audience: ['Login Screen'], publish_date: '2026-09-13', expiry_date: '2026-09-20T00:00:00.000Z' },
            { id: 'members', title: 'Members only', body: 'b', author: 'ops', type: 'Information', audience: ['Members'], publish_date: '2026-09-12', expiry_date: null },
            { id: 'old', title: 'Older', body: 'b', author: 'AUTHOR-MUST-NOT-LEAVE', type: 'Information', audience: ['Login Screen'], publish_date: '2026-09-01', expiry_date: null },
        ],
    };
    h.reads = [];
    h.duty = { mode: 'availability', onDutyCount: 1 };
    h.loader.mockReset();
    h.loader.mockImplementation((slug: string, organizationId?: string) => realPublic.getPublicPageCached(slug, organizationId));
    cache.invalidatePrefix('public_page');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-21T12:00:00.000Z'));
});

afterEach(() => {
    vi.useRealTimers();
});

describe('api/index.ts injects the projection as window.__PUBLIC_PAGE__', () => {
    it('The first render builds the projection through the cached loader; the SECOND render reads NOTHING', async () => {
        const first = await serve();
        expect(first.redirected).toBeNull();
        expect(h.loader).toHaveBeenCalledWith('lyra', 'org-1');
        const p = injected(first.html);
        expect(p).not.toBeNull();
        expect(p!.enabled).toBe(true);
        expect(p!.answering).toBe(true);
        // The build cost, once: the org row, the two-key settings read, the notices, the duty
        // word, the stats — every one of them from the row-store stub, none from a second copy.
        expect(h.reads).toContain('organizations');
        expect(h.reads).toContain('settings:public');
        expect(h.reads).toContain('announcements');
        expect(h.reads).toContain('duty:reading');
        expect(h.reads).toContain('rpc:public_stats_for_org');
        // …and it primed the org-keyed cache the resource path reads.
        expect(cache.get(publicPageCacheKey('org-1'))).toBeDefined();

        h.reads = [];
        const second = await serve();
        expect(injected(second.html)).toEqual(p);
        expect(h.reads).toEqual([]);
    });

    it('A hot /api/public?resource=page cache spares the SSR its build, and the two serve the same object', async () => {
        const res: any = { status: () => res, json: (b: unknown) => { res.body = b; return res; }, setHeader: () => res };
        await publicHandler({ method: 'GET', query: { resource: 'page', slug: 'lyra' }, headers: {} } as any, res);
        expect(res.body.enabled).toBe(true);
        h.reads = [];
        const { html } = await serve();
        expect(h.reads).toEqual([]);
        expect(injected(html)).toEqual(JSON.parse(JSON.stringify(res.body)));
    });

    it('The writer’s invalidation of the org key makes the next render rebuild — unpublishing is immediate', async () => {
        await serve();
        (h.settings.publicPageConfig as Record<string, unknown>).enabled = false;
        cache.invalidate(publicPageCacheKey('org-1'));
        h.reads = [];
        const { html } = await serve();
        expect(injected(html)!.enabled).toBe(false);
        expect(h.reads).toContain('settings:public');
    });

    it('OFF: the OFF projection is injected as the loader returns it — four keys, the Login Screen notices (unexpired, in the query’s order) under `notices`, no author, no audience', async () => {
        h.settings = { publicPageConfig: onConfig({ enabled: false }), brandingConfig: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' } };
        const { html, redirected } = await serve();
        expect(redirected).toBeNull();
        const p = injected(html);
        expect(p).not.toBeNull();
        expect(p!.enabled).toBe(false);
        expect(p!.org).toEqual({ name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' });
        expect(p!.motto).toBe('Nobody stays stranded');
        expect((p!.notices as Array<{ id: string }>).map((n) => n.id)).toEqual(['new', 'old']);
        expect(Object.keys(p!).sort()).toEqual(OFF_KEYS);
        expect(Object.keys((p!.notices as Array<Record<string, unknown>>)[1]).sort()).toEqual(['body', 'id', 'publishDate', 'title', 'type']);
        expect(html).not.toContain('AUTHOR-MUST-NOT-LEAVE');
        // The projection is the ONE read of the announcements — never a second, unfiltered one.
        expect(h.reads.filter((t) => t === 'announcements')).toHaveLength(1);
    });

    it('a null projection (the org unresolvable) injects nothing, and the document is still served with its branding', async () => {
        h.orgRow = null;
        const { html, redirected } = await serve();
        expect(redirected).toBeNull();
        expect(html).not.toContain('__PUBLIC_PAGE__');
        expect(html).toContain('window.__BRANDING__={"name":"Jim\'s Rescue"');
    });

    it('A suspended org is never asked for its page, and the boot-branding OFF projection is injected in its place — four keys, nothing computed, notices []', async () => {
        h.ctx = { ...h.ctx, suspended: true };
        const { html, redirected } = await serve();
        expect(redirected).toBeNull();
        expect(h.loader).not.toHaveBeenCalled();
        expect(h.reads).toEqual([]);
        const p = injected(html);
        expect(p).toEqual({
            enabled: false,
            org: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' },
            motto: '',
            notices: [],
        });
        expect(Object.keys(p!).sort()).toEqual(OFF_KEYS);
        // Exactly the branding the splash carries — the door's own fallback, painted at once.
        expect(html).toContain('window.__BRANDING__={"name":"Jim\'s Rescue","iconUrl":"https://cdn.example/icon.png"}');
        // Nothing of the suspended org's page reaches the document.
        expect(html).not.toContain('Nobody stays stranded');
    });

    it('The suspended org’s injection falls back to the platform defaults when the org has no branding row', async () => {
        h.ctx = { ...h.ctx, suspended: true };
        h.settingsRows = [];
        const { html } = await serve();
        expect(injected(html)!.org).toEqual({ name: 'Dashboard', iconUrl: '/icon.svg' });
        h.settingsRows = [{ key: 'brandingConfig', value: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' } }];
    });

    it('a projection that throws injects nothing and does not lose the SSR document (no redirect)', async () => {
        h.loader.mockRejectedValue(new Error('walk budget'));
        const { html, redirected } = await serve();
        expect(redirected).toBeNull();
        expect(html).not.toContain('__PUBLIC_PAGE__');
        expect(html).toContain('<div id="root"></div>');
    });

    it('escapes the JSON for a <script> context: a </script> in the motto cannot close the tag', async () => {
        (h.settings.publicPageConfig as Record<string, unknown>).motto = 'x</script><script>alert(1)</script>';
        const { html } = await serve();
        const start = html.indexOf('window.__PUBLIC_PAGE__=');
        const tail = html.slice(start);
        expect(tail).not.toContain('</script><script>alert');
        expect(tail).toContain('\\u003c/script\\u003e');
        expect(injected(html)!.motto).toBe('x</script><script>alert(1)</script>');
    });

    it('the meta-tag settings read no longer asks for publicPageConfig (the projection owns it)', async () => {
        await serve();
        expect(h.inKeys).not.toBeNull();
        expect(h.inKeys).not.toContain('publicPageConfig');
        expect(h.inKeys).toEqual(expect.arrayContaining(['brandingConfig', 'openGraphConfig', 'themeConfig']));
    });
});

describe('A document skips what its reader never sees', () => {
    it.each(['__Host-myrsi_session=t', 'other=1; myrsi_session=t'])('a document that carries the session cookie (%s) reads no page and injects none; its branding, theme and splash are as ever', async (cookie) => {
        const { html, redirected } = await serve(cookie);
        expect(redirected).toBeNull();
        expect(h.loader).not.toHaveBeenCalled();
        expect(h.reads).toEqual([]);
        expect(html).not.toContain('__PUBLIC_PAGE__');
        expect(html).toContain('window.__BRANDING__={"name":"Jim\'s Rescue"');
        expect(html).toContain('id="__boot_splash__"');
        // Nothing of the cookie reaches the page.
        expect(html).not.toContain('myrsi_session');
    });

    it('any other cookie is a visitor: the page is read and injected; an empty session cookie is no session', async () => {
        expect(injected((await serve('theme=dark; cf_clearance=x')).html)!.enabled).toBe(true);
        expect(injected((await serve('__Host-myrsi_session=')).html)!.enabled).toBe(true);
    });

    it('a suspended org with the cookie still injects the boot-branding OFF projection (the refusal paints at once)', async () => {
        h.ctx = { ...h.ctx, suspended: true };
        expect(injected((await serve('__Host-myrsi_session=t')).html)!.notices).toEqual([]);
    });

    it('a visitor: the org row is read by the context id, never by the slug again, and beside the projection settings', async () => {
        let open = () => undefined as void;
        h.orgGate = new Promise<void>((done) => { open = done; });
        const rendering = serve();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.orgBy).toEqual(['id=org-1']);
        expect(h.reads).toEqual(expect.arrayContaining(['organizations', 'settings:public']));
        // …and the meta tags' settings did not wait for either.
        expect(h.metaReads).toBe(1);
        open();
        expect(injected((await rendering).html)!.enabled).toBe(true);
    });

    it('a visitor: an org the row refuses (suspended, deleted) is injected nothing, whatever its settings say', async () => {
        for (const row of [{ id: 'org-1', subscription_status: 'active', suspended_at: '2026-09-20T00:00:00Z', member_count: 4 }, { id: 'org-1', subscription_status: 'deleted', suspended_at: null, member_count: 4 }]) {
            cache.invalidatePrefix('public_page');
            h.orgRow = row;
            expect((await serve()).html).not.toContain('__PUBLIC_PAGE__');
        }
    });

    it('the meta tags settings are held 30 s an org, then read again', async () => {
        await serve('__Host-myrsi_session=t');
        expect(h.metaReads).toBe(1);
        await serve('__Host-myrsi_session=t');
        await serve();
        expect(h.metaReads).toBe(1);
        vi.setSystemTime(Date.now() + DOCUMENT_SETTINGS_TTL_MS + 1);
        await serve('__Host-myrsi_session=t');
        expect(h.metaReads).toBe(2);
        // Another org's document reads its own.
        h.ctx = { ...h.ctx, organizationId: 'org-2' };
        await serve('__Host-myrsi_session=t');
        expect(h.metaReads).toBe(3);
        dropDocumentSettings('org-2');
    });

    it('a save drops them: the next document reads the new name, and a read that began before the save is never held', async () => {
        await serve('__Host-myrsi_session=t');
        const before = h.settingsRows;
        try {
            h.settingsRows = [{ key: 'brandingConfig', value: { name: 'New Name', iconUrl: '' } }];
            dropDocumentSettings('org-1');
            expect((await serve('__Host-myrsi_session=t')).html).toContain('<title>New Name</title>');
            // The race: the read starts, the save lands, the read answers the old rows.
            dropDocumentSettings('org-1');
            let open = () => undefined as void;
            h.metaGate = new Promise<void>((done) => { open = done; });
            const rendering = serve('__Host-myrsi_session=t');
            await vi.advanceTimersByTimeAsync(0);
            dropDocumentSettings('org-1');
            open();
            expect((await rendering).html).toContain('<title>New Name</title>');
            h.metaGate = null;
            h.settingsRows = [{ key: 'brandingConfig', value: { name: 'Newest', iconUrl: '' } }];
            expect((await serve('__Host-myrsi_session=t')).html).toContain('<title>Newest</title>');
        } finally { h.settingsRows = before; }
    });

    it('a settings read that failed is never held', async () => {
        h.metaError = { code: '57014', message: 'timeout' };
        expect((await serve('__Host-myrsi_session=t')).html).toContain('<title>Operations Dashboard</title>');
        h.metaError = null;
        expect((await serve('__Host-myrsi_session=t')).html).toContain('<title>Jim&#39;s Rescue</title>');
        expect(h.metaReads).toBe(2);
    });
});

describe('a SUSPENDED org keeps its name in the meta tags but none of its own words or picture', () => {
    const OG_ROWS = [
        { key: 'brandingConfig', value: { name: 'Lyra Rescue', iconUrl: 'https://cdn.example/icon.png' } },
        { key: 'openGraphConfig', value: { title: 'OG-TITLE-ORG-WORDS', description: 'OG-DESCRIPTION-ORG-WORDS', imageUrl: 'https://cdn.example/og-org-picture.png' } },
    ];
    let before: Array<{ key: string; value: unknown }>;
    beforeEach(() => { before = h.settingsRows; h.settingsRows = OG_ROWS; });
    afterEach(() => { h.settingsRows = before; });

    it('a live org: its Open Graph title, description and image are in the document', async () => {
        const { html } = await serve();
        expect(html).toContain('OG-TITLE-ORG-WORDS');
        expect(html).toContain('OG-DESCRIPTION-ORG-WORDS');
        expect(html).toContain('og-org-picture.png');
    });

    it('suspended: the org name is the title, the platform default the description, no org picture', async () => {
        h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: true };
        const { html, redirected } = await serve();
        expect(redirected).toBeNull();
        expect(html).not.toContain('OG-TITLE-ORG-WORDS');
        expect(html).not.toContain('OG-DESCRIPTION-ORG-WORDS');
        expect(html).not.toContain('og-org-picture.png');
        expect(html).toContain('<title>Lyra Rescue</title>');
        expect(html).toContain('Secure Operations Terminal');
    });
});

// The tab and home-screen icons. An org's own (its share card's favicon, else its logo) for both; where it has none, or carries a
// platform stand-in, and on the apex: the MyRSI set (lib/pwaIcons.ts), the PNG favicons and home-screen tile.
describe('the head icons', () => {
    const iconLinks = (html: string) => Array.from(html.matchAll(/<link[^>]*rel="(?:icon|apple-touch-icon)"[^>]*>/g)).map((m) => m[0]);
    const HOUSE = [
        '<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">',
        '<link rel="icon" href="/favicon-48.png" sizes="48x48" type="image/png">',
        '<link rel="icon" href="/icon.svg" type="image/svg+xml">',
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">',
    ];
    let before: typeof h.settingsRows;
    beforeEach(() => { before = h.settingsRows; });
    afterEach(() => { h.settingsRows = before; });

    it('an org with its own icon: that icon for the tab and the home screen, nothing of the MyRSI set', async () => {
        const { html } = await serve();
        expect(iconLinks(html)).toEqual(['<link rel="icon" href="https://cdn.example/icon.png">', '<link rel="apple-touch-icon" href="https://cdn.example/icon.png">']);
    });

    it.each([
        ['no icon', { name: 'Lyra' }],
        ['a platform stand-in', { name: 'Lyra', iconUrl: '/icon.svg' }],
    ])('an org with %s: the MyRSI set', async (_why, branding) => {
        h.settingsRows = [{ key: 'brandingConfig', value: branding }];
        const { html } = await serve();
        expect(iconLinks(html)).toEqual(HOUSE);
    });
});
