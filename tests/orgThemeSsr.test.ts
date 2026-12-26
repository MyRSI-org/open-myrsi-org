// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org theme's SSR injection. The real api/index.ts handler against a stubbed context, a
// stubbed settings read for the meta tags and a stubbed index.html. What is pinned.
//   - an opted-in tenant gets `<style id="__org_theme__">` with THREE rules — the :root sky ramp,
//     the dark console set, the light set under both `[data-ground='light']` selector shapes —
//     and the block is byte-for-byte lib/orgTheme.ts orgThemeCss(accent);
//   - a SUSPENDED org gets the SAME block (the suspended branch no longer zeroes the theme);
//   - `enabled: false`, an absent row, an invalid accent and a non-tenant context inject nothing;
//   - the accent that reaches the CSS is the RE-VALIDATED one — an injection string never does.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false } as Record<string, unknown>,
    settingsRows: [] as Array<{ key: string; value: unknown }>,
}));

vi.mock('../lib/context.js', () => ({ resolveContext: vi.fn(async () => h.ctx) }));
vi.mock('../lib/db.js', () => ({
    // The door's projection is pinned elsewhere (tests/orgPublicDoorSsr); here it is inert.
    getPublicPageCached: vi.fn(async () => null),
    getPlatformSettings: vi.fn(async () => ({})),
    getPublishedNewsPost: vi.fn(async () => null),
}));
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const q = {
                select: () => q,
                in: () => q,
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
const { orgThemeCss } = await import('../lib/orgTheme');
const { dropDocumentSettings } = await import('../lib/db/publicCaches');

async function serve(): Promise<string> {
    // The document's settings are held 30 s an org (tests/orgPublicDoorSsr.test.ts); every render here reads its own.
    dropDocumentSettings('org-1');
    let html = '';
    const req = { headers: {}, path: '/', method: 'GET' } as unknown as import('express').Request;
    const res = {
        setHeader: vi.fn(),
        send: vi.fn((body: string) => { html = body; }),
        redirect: vi.fn(),
        locals: {},
    } as unknown as import('express').Response;
    await handler(req, res);
    return html;
}

/** The injected theme block's CSS, or null when the page carries none. */
const themeBlock = (html: string): string | null => {
    const m = /<style id="__org_theme__">([\s\S]*?)<\/style>/.exec(html);
    return m ? m[1] : null;
};

const branding = { key: 'brandingConfig', value: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' } };

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
    h.settingsRows = [branding];
});

describe('api/index.ts — the org theme <style> block', () => {
    it('an opted-in tenant gets THREE rules, byte-for-byte orgThemeCss(accent)', async () => {
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#7C3AED', surface: 'light' } }];
        const css = themeBlock(await serve());
        expect(css).not.toBeNull();
        expect(css).toBe(orgThemeCss('#7c3aed'));
        // the three selectors, in order, once each
        const order = [':root{', "}[data-surface='console']{", "}[data-surface='console'][data-ground='light'],[data-surface='console'] [data-ground='light']{"];
        let last = -1;
        for (const sel of order) {
            const at = css!.indexOf(sel);
            expect(at, sel).toBeGreaterThan(last);
            expect(css!.split(sel).length, sel).toBe(2);
            last = at;
        }
        // both families in both console rules
        expect(css!.match(/--sf-brand:/g)).toHaveLength(2);
        expect(css!.match(/--sf-accent:/g)).toHaveLength(2);
        expect(css!.match(/--color-sky-500:/g)).toHaveLength(1);
        // exactly one block in the document, in <head>
        expect((await serve()).split('<style id="__org_theme__">').length).toBe(2);
    });

    it('a SUSPENDED org still gets the block — the ORG OFFLINE door wears the org', async () => {
        h.ctx = { ...h.ctx, suspended: true };
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#f0b429' } }];
        const css = themeBlock(await serve());
        expect(css).toBe(orgThemeCss('#f0b429'));
    });

    it('the surface choice does not change the block — the light set is ALWAYS emitted, the root attribute picks it', async () => {
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#f0b429', surface: 'dark' } }];
        const dark = themeBlock(await serve());
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#f0b429', surface: 'light' } }];
        const light = themeBlock(await serve());
        expect(dark).toBe(light);
        expect(dark).toContain("[data-ground='light']{");
    });

    it('injects nothing when the theme is off, absent, not strictly enabled, or the accent fails re-validation', async () => {
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: false, accent: '#f0b429' } }];
        expect(themeBlock(await serve())).toBeNull();
        h.settingsRows = [branding];
        expect(themeBlock(await serve())).toBeNull();
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: 'true', accent: '#f0b429' } }];
        expect(themeBlock(await serve())).toBeNull();
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: 'red;}</style><script>alert(1)</script>' } }];
        const html = await serve();
        expect(themeBlock(html)).toBeNull();
        expect(html).not.toContain('alert(1)');
    });

    it('injects nothing for a non-tenant context even with a theme row', async () => {
        h.ctx = { type: 'PORTAL', organizationId: null, slug: null, suspended: false };
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#f0b429' } }];
        expect(themeBlock(await serve())).toBeNull();
    });
});
