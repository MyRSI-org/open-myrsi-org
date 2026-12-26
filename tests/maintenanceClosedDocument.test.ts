// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// The document under the closed page
// =============================================================================
// The real api/index.ts handler over reads that do not answer. The boot answers in 2 s (tests/queryAuthGate.test.ts), but a
// browser only asks for the boot once this HTML has arrived, so in a close every read behind the HTML has the same bound. A read
// the page can do without is left out; without the org or its meta tags the plain index.html goes out where it was asked for.
//
// Mutation-proved: each inTime() in api/index.ts taken off (its own case goes red); the bound on in every phase (the phases not
// closed go red); the close's sendFile back to the redirect (the plain-document cases).

const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    ctx: { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false } as Record<string, unknown>,
    /** A read named here waits for release(). */
    held: new Set<string>(),
    /** A read named here fails at once. */
    failing: new Set<string>(),
    release: () => undefined as void,
    gate: Promise.resolve() as Promise<void>,
    read<T>(name: string, value: T): Promise<T> {
        if (h.failing.has(name)) return Promise.reject(new Error('the database is moving'));
        return h.held.has(name) ? h.gate.then(() => value) : Promise.resolve(value);
    },
}));

vi.mock('../lib/context.js', () => ({ resolveContext: () => h.read('org', h.ctx) }));
vi.mock('../lib/db.js', () => ({
    getPlatformSettings: async () => h.settings,
    getPublicPageCached: () => h.read('page', { orgId: 'org-1', page: { enabled: false, org: { name: "Jim's Rescue", iconUrl: '' }, motto: '', heroImageUrl: '', profileImageUrl: '', notices: [] } }),
    getPublishedNewsPost: () => h.read('news', { title: 'Patch notes', excerpt: 'What moved.', hero_image_url: null }),
}));
// api/index.ts's OWN client, for the meta tags.
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const q = {
                select: () => q,
                in: () => q,
                limit: () => q,
                eq: () => q,
                is: () => q,
                then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
                    h.read('meta', { data: [{ key: 'brandingConfig', value: { name: "Jim's Rescue", iconUrl: '/jim.png' } }], error: null }).then(ok, no),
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
const { dropDocumentSettings } = await import('../lib/db/publicCaches');
const { MAINTENANCE_READ_BOUND_MS } = await import('../lib/maintenanceAdmin');

const TENANT = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
const PLAIN = /[\\/]dist[\\/]index\.html$/;

function serve(path = '/', cookie?: string) {
    const sent = { html: null as string | null, file: null as string | null, redirected: null as string | null, headers: {} as Record<string, string> };
    const req = { headers: cookie ? { cookie } : {}, path, method: 'GET' } as unknown as import('express').Request;
    const res = {
        setHeader: (k: string, v: string) => { sent.headers[k] = v; },
        send: (body: string) => { sent.html = body; },
        sendFile: (file: string) => { sent.file = file; },
        redirect: (_code: number, to: string) => { sent.redirected = to; },
        locals: {},
    } as unknown as import('express').Response;
    return { sent, done: handler(req, res) };
}

const answered = (sent: { html: string | null; file: string | null; redirected: string | null }) => sent.html !== null || sent.file !== null || sent.redirected !== null;

beforeEach(() => {
    vi.useFakeTimers();
    dropDocumentSettings('org-1'); // held 30 s an org: each case reads its own
    h.settings = { maintenance_mode: true, maintenance_scope: 'platform_wide' };
    h.ctx = TENANT;
    h.held = new Set();
    h.failing = new Set();
    h.gate = new Promise<void>((resolve) => { h.release = resolve; });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('in a close, a read that does not answer costs the page what it read, at the bound', () => {
    it('the org lookup: the plain document, where it was asked for, and not before the bound', async () => {
        h.held.add('org');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS - 1);
        expect(answered(sent)).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await done;
        expect(sent.file).toMatch(PLAIN);
        expect(sent.redirected).toBeNull();
        expect(sent.headers['Cache-Control']).toContain('no-store');
        expect(sent.headers['CDN-Cache-Control']).toBe('no-store');
        expect(sent.headers['Cloudflare-CDN-Cache-Control']).toBe('no-store');
    });

    it('the meta tags on a tenant host: the plain document', async () => {
        h.held.add('meta');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS);
        await done;
        expect(sent.file).toMatch(PLAIN);
        expect(sent.redirected).toBeNull();
    });

    it('the meta tags on the portal host, with only that table locked: the operator gets his page to open up from', async () => {
        h.ctx = { type: 'PORTAL' };
        h.held.add('meta');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS);
        await done;
        expect(sent.file).toMatch(PLAIN);
    });

    it('the door\'s projection: the branded document, without it', async () => {
        h.held.add('page');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS);
        await done;
        expect(sent.file).toBeNull();
        expect(sent.html).toContain('Jim&#39;s Rescue');
        expect(sent.html).not.toContain('__PUBLIC_PAGE__');
    });

    it('a close by the clock is a close: the switch is off and the read still has the bound', async () => {
        h.settings = { maintenance_mode: false, maintenance_window: storedWindow('closed') };
        h.held.add('org');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS);
        await done;
        expect(sent.file).toMatch(PLAIN);
    });

    it('a read that fails outright: the plain document in place too, never the address the app has no page for', async () => {
        h.failing.add('org');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(0);
        await done;
        expect(sent.file).toMatch(PLAIN);
        expect(sent.redirected).toBeNull();
    });

    it('reads that answer draw the document as ever: branded, with the door\'s projection', async () => {
        const { sent, done } = serve('/');
        await done;
        expect(sent.file).toBeNull();
        expect(sent.html).toContain('Jim&#39;s Rescue');
        expect(sent.html).toContain('__PUBLIC_PAGE__');
    });

    it('a document that carries the session cookie is the same document in a close: nothing is left out of it', async () => {
        const { sent, done } = serve('/', '__Host-myrsi_session=t');
        await done;
        expect(sent.html).toContain('__PUBLIC_PAGE__');
        expect(sent.html).not.toContain('__BOOT_READ__');
    });
});

describe('with no close there is no bound', () => {
    it.each([
        ['no window', {}],
        ['announced', { maintenance_window: storedWindow('announced') }],
        ['paused', { maintenance_window: storedWindow('paused') }],
    ])('%s: a slow read is waited for, and the branded document goes out', async (_name, settings) => {
        h.settings = settings;
        h.held.add('org');
        const { sent, done } = serve('/');
        await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS * 5);
        expect(answered(sent)).toBe(false);
        h.release();
        await done;
        expect(sent.file).toBeNull();
        expect(sent.html).toContain('Jim&#39;s Rescue');
    });

    it('a failed read keeps the redirect', async () => {
        h.settings = {};
        h.failing.add('org');
        const { sent, done } = serve('/');
        await done;
        expect(sent.redirected).toBe('/index.html');
        expect(sent.file).toBeNull();
    });
});
