import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.APP_URL = 'https://ops.myrsi.org';

// =============================================================================
// A social card needs an absolute raster. A tenant or the portal that sets no Open Graph image fell back to the relative
// /icon.svg, so a shared link showed no picture. The real api/index.ts handler over stubbed reads.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: {} as Record<string, unknown>,
    settingsRows: [] as Array<{ key: string; value: unknown }>,
}));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/db.js', () => ({
    getPublicPageCached: async () => null,
    getPlatformSettings: async () => ({}),
    getPublishedNewsPost: async () => null,
}));
vi.mock('../lib/supabaseServer.js', () => {
    const q: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'in', 'limit', 'eq', 'is']) q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) => ok({ data: h.settingsRows, error: null });
    return { supabase: q, handleSupabaseError: () => undefined };
});
vi.mock('fs', async () => {
    const actual = await vi.importActual<typeof import('fs')>('fs');
    const doc = '<!doctype html><html><head><title>x</title><meta property="og:image" content="/old.png" /><meta name="twitter:image" content="/old.png" /></head><body><div id="root"></div></body></html>';
    return { ...actual, default: { ...actual, readFileSync: (p: string, ...rest: unknown[]) => {
        if (String(p).endsWith('manifest.json')) throw new Error('none');
        return /[\\/]dist[\\/]/.test(String(p)) ? doc : (actual.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    } } };
});

const { default: handler, PLATFORM_OG_IMAGE } = await import('../api/index');
const { dropDocumentSettings } = await import('../lib/db/publicCaches');

async function serve(): Promise<string> {
    dropDocumentSettings('org-1');
    let html = '';
    const req = { headers: { host: 'lyra.myrsi.org' }, path: '/', method: 'GET' } as unknown as import('express').Request;
    const res = { setHeader: () => undefined, send: (b: string) => { html = b; }, redirect: () => undefined, locals: { cspNonce: 'n' } } as unknown as import('express').Response;
    await handler(req, res);
    return html;
}
const imageOf = (html: string, attr: string, name: string) => new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`).exec(html)?.[1] ?? null;

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
    h.settingsRows = [{ key: 'brandingConfig', value: { name: 'Lyra' } }];
});

describe('the card picture of a document', () => {
    it('is an absolute raster on the server\'s own address wherever the organisation sets none', async () => {
        expect(PLATFORM_OG_IMAGE).toMatch(/^https:\/\/[^/]+\/.+\.png$/);
        for (const ctx of [
            { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false },
            { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: true },
        ]) {
            h.ctx = ctx;
            const html = await serve();
            expect(imageOf(html, 'property', 'og:image'), JSON.stringify(ctx)).toBe(PLATFORM_OG_IMAGE);
            expect(imageOf(html, 'name', 'twitter:image'), JSON.stringify(ctx)).toBe(PLATFORM_OG_IMAGE);
        }
    });

    it("an org's own Open Graph image is kept", async () => {
        h.settingsRows = [{ key: 'brandingConfig', value: { name: 'Lyra' } }, { key: 'openGraphConfig', value: { imageUrl: 'https://cdn.example/lyra.png' } }];
        expect(imageOf(await serve(), 'property', 'og:image')).toBe('https://cdn.example/lyra.png');
    });
});
