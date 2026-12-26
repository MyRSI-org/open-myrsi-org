import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The page's nonce is on the scripts the platform wrote and on no other. The real api/index.ts handler over stubbed reads. A
// value that reached the document as markup (stood in for here by the theme block, whose builder is replaced) must find its
// script without the nonce, so the browser refuses it.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: {} as Record<string, unknown>,
    settingsRows: [] as Array<{ key: string; value: unknown }>,
    page: null as unknown,
    themeCss: null as string | null,
}));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/db.js', () => ({
    getPublicPageCached: async () => (h.page ? { page: h.page } : null),
    getPlatformSettings: async () => ({}),
    getPublishedNewsPost: async () => null,
}));
vi.mock('../lib/orgTheme.js', () => ({ orgThemeCss: () => h.themeCss }));
vi.mock('../lib/supabaseServer.js', () => {
    const q: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'in', 'limit', 'eq', 'is']) q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) => ok({ data: h.settingsRows, error: null });
    return { supabase: q, handleSupabaseError: () => undefined };
});
vi.mock('fs', async () => {
    const actual = await vi.importActual<typeof import('fs')>('fs');
    const doc = '<!doctype html><html><head><title>x</title><script type="application/ld+json">{"a":"b"}</script></head><body><div id="root"></div><script type="module" src="/a.js"></script><script src="/pwa-init.js" defer></script></body></html>';
    return { ...actual, default: { ...actual, readFileSync: (p: string, ...rest: unknown[]) => {
        if (String(p).endsWith('manifest.json')) throw new Error('none');
        return /[\\/]dist[\\/]/.test(String(p)) ? doc : (actual.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    } } };
});

const handler = (await import('../api/index')).default;
const { dropDocumentSettings } = await import('../lib/db/publicCaches');

async function serve(nonce = 'n0nce'): Promise<string> {
    dropDocumentSettings('org-1');
    let html = '';
    const req = { headers: { host: 'lyra.myrsi.org' }, path: '/', method: 'GET' } as unknown as import('express').Request;
    const res = { setHeader: () => undefined, send: (b: string) => { html = b; }, redirect: () => undefined, locals: { cspNonce: nonce } } as unknown as import('express').Response;
    await handler(req, res);
    return html;
}
const scripts = (html: string) => [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
    h.settingsRows = [{ key: 'brandingConfig', value: { name: 'Lyra' } }, { key: 'themeConfig', value: { enabled: true, accent: '#4cc3f5' } }];
    h.page = { enabled: true, org: { name: 'Lyra' } };
    h.themeCss = null;
});

describe('the nonce on the page', () => {
    // A tenant's inline scripts: Reduce motion and the boot read first in the head (lib/bootSplashMarkup.ts, lib/bootRead.ts),
    // the build id, and the splash's own after its node (a suspended org's document starts no boot read).
    it('is on every script the platform wrote, once each, on every kind of host', async () => {
        for (const [ctx, inline] of [
            [{ type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false }, 4],
            [{ type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: true }, 3],
            [{ type: 'PORTAL' }, 1],
            [{ type: 'LANDING' }, 1],
        ] as const) {
            h.ctx = ctx;
            const all = scripts(await serve());
            expect(all, JSON.stringify(ctx)).toHaveLength(3 + inline);
            for (const tag of all) expect(tag.match(/nonce="n0nce"/g), tag).toHaveLength(1);
        }
    });

    it('is not on a script a value carried in: the browser is never told that one is ours', async () => {
        h.themeCss = '</style><script>stolen()</script><SCRIPT src="https://elsewhere.example/a.js"></SCRIPT><style>';
        const html = await serve();
        expect(html).toContain('<script>stolen()</script>');
        const foreign = scripts(html).filter((t) => t === '<script>' || t.includes('elsewhere'));
        expect(foreign).toHaveLength(2);
        for (const tag of foreign) expect(tag).not.toContain('n0nce');
        // And the platform's own seven still carry it.
        expect(scripts(html).filter((t) => t.includes('nonce="n0nce"'))).toHaveLength(7);
    });

    it('a name, a title and a page written as markup are text in the document', async () => {
        const hostile = '</title><script>x()</script>';
        h.settingsRows = [
            { key: 'brandingConfig', value: { name: hostile, iconUrl: '"><script>x()</script>' } },
            { key: 'openGraphConfig', value: { title: hostile, description: hostile, imageUrl: hostile, faviconUrl: hostile } },
        ];
        h.page = { enabled: true, motto: '</script><script>x()</script>', org: { name: hostile } };
        const html = await serve();
        expect(html).not.toContain('<script>x()');
        expect(scripts(html)).toHaveLength(7);
    });

    it('a document with no nonce to give writes no empty one', async () => {
        for (const tag of scripts(await serve(''))) expect(tag).not.toContain('nonce');
    });
});
