// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The shared link's preview (api/index.ts, sharePreviewOf). The Open Graph fields win where set; else the name, the start of
// the About and the banner, those two ONLY while the page is published, then the tagline and the platform's picture. The About
// and the banner come from the door's own projection, read for a visitor's document only: a document carrying the session
// cookie keeps the Open Graph words or the name, and the page's blob is never read a second time. A suspended org drops every
// Open Graph field.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false } as Record<string, unknown>,
    settingsRows: [] as Array<{ key: string; value: unknown }>,
    inKeys: null as string[] | null,
    page: null as Record<string, unknown> | null,
    pageReads: 0,
}));

vi.mock('../lib/context.js', () => ({ resolveContext: vi.fn(async () => h.ctx) }));
vi.mock('../lib/db.js', () => ({
    getPublicPageCached: async () => { h.pageReads += 1; return h.page ? { page: h.page } : null; },
    getPlatformSettings: vi.fn(async () => ({})),
    getPublishedNewsPost: vi.fn(async () => null),
}));
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const q = {
                select: () => q,
                in: (_col: string, keys: string[]) => { h.inKeys = keys; return q; },
                limit: () => q,
                eq: () => q,
                is: () => q,
                then: (resolve: (v: unknown) => void) => resolve({ data: h.settingsRows, error: null }),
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
const { SHARE_DESCRIPTION_DEFAULT } = await import('../lib/brandIdentity');

const ABOUT_HTML = '<p>We fly <strong>together</strong> &amp; rescue</p><p>Second &lt;line&gt;</p>';
const door = (over: Record<string, unknown> = {}) => ({
    enabled: true, org: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' }, motto: 'Nobody stays stranded',
    blurb: '', blurbHtml: ABOUT_HTML, heroImageUrl: 'https://cdn.example/banner.png', links: [], modules: {}, notices: [], ...over,
});

async function serve(cookie?: string): Promise<{ description: string; image: string; title: string }> {
    let html = '';
    const req = { headers: cookie ? { cookie } : {}, path: '/', method: 'GET' } as unknown as import('express').Request;
    const res = { setHeader: vi.fn(), send: vi.fn((b: string) => { html = b; }), redirect: vi.fn(), locals: {} } as unknown as import('express').Response;
    await handler(req, res);
    const meta = (prop: string) => new RegExp(`<meta property="${prop}" content="([^"]*)"`).exec(html)?.[1] ?? '';
    return { description: meta('og:description'), image: meta('og:image'), title: meta('og:title') };
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
    h.settingsRows = [{ key: 'brandingConfig', value: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' } }];
    h.page = door();
    h.pageReads = 0;
    h.inKeys = null;
    dropDocumentSettings('org-1');
});

describe('the shared link', () => {
    it('published: the name, the start of the About (formatting out, escapes read back once) and the banner', async () => {
        const meta = await serve();
        expect(meta.title).toMatch(/^Jim&#0?39;s Rescue$/);
        expect(meta.description).toBe('We fly together &amp; rescue Second &lt;line&gt;');
        expect(meta.image).toBe('https://cdn.example/banner.png');
    });

    it('unpublished: the About and the banner never reach the meta; the tagline and the platform picture stand in', async () => {
        h.page = door({ enabled: false, blurbHtml: undefined, heroImageUrl: undefined });
        const meta = await serve();
        expect(meta.description).toBe('Nobody stays stranded');
        expect(meta.image).not.toContain('cdn.example/banner');
        expect(meta.description).not.toContain('We fly');
    });

    it('Open Graph fields set win over everything', async () => {
        h.settingsRows.push({ key: 'openGraphConfig', value: { title: 'OG title', description: 'OG words', imageUrl: 'https://cdn.example/og.png' } });
        const meta = await serve();
        expect(meta).toEqual({ title: 'OG title', description: 'OG words', image: 'https://cdn.example/og.png' });
    });

    it('a legacy plain About reads as itself', async () => {
        h.page = door({ blurb: 'Plain words, from before.', blurbHtml: '' });
        expect((await serve()).description).toBe('Plain words, from before.');
    });

    it("a member's document (the session cookie) reads no page: the name and the default words", async () => {
        const meta = await serve('myrsi_session=abc.def.ghi');
        expect(h.pageReads).toBe(0);
        expect(meta.description).toBe(SHARE_DESCRIPTION_DEFAULT);
        expect(meta.image).not.toContain('cdn.example/banner');
    });

    it('the meta read never asks for the page blob', async () => {
        await serve();
        expect(h.inKeys).not.toContain('publicPageConfig');
    });

    it('a suspended org drops every Open Graph field and reads no page', async () => {
        h.ctx = { ...h.ctx, suspended: true };
        h.settingsRows.push({ key: 'openGraphConfig', value: { title: 'OG title', description: 'OG words', imageUrl: 'https://cdn.example/og.png' } });
        const meta = await serve();
        expect(h.pageReads).toBe(0);
        expect(meta.description).toBe(SHARE_DESCRIPTION_DEFAULT);
        expect(meta.image).not.toContain('og.png');
    });
});
