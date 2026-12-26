// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A tenant's document is the console from its first byte (the body is the surface root), so a themed organisation's accent
// (the __org_theme__ rule) paints the boot's node too and the hue never changes when React mounts; its accent fallback is the
// organisation's own, never v15's cyan. A tenant's status bar, where its organisation sets none, is the console chrome in
// api/index.ts and DashboardApp alike; index.html (the platform's) keeps the ground. The real api/index.ts handler, as
// tests/orgThemeSsr.test.ts drives it.
//
// Light mode: the document starts on the org's own ground (Branding › Colour), the same one body root wearing it, and a
// member's document opens <body> with their own (lib/ground.ts); tests/groundChoice.test.tsx runs it. Live (lib/themeGround.ts
// DASHBOARD_LIGHT_LIVE true, the shipped state). Were it false (held), every tenant document would be the dark console as
// before, whatever the org chose: the held block below sets it false (`live.on`).
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false } as Record<string, unknown>,
    settingsRows: [] as Array<{ key: string; value: unknown }>,
}));

vi.mock('../lib/context.js', () => ({ resolveContext: vi.fn(async () => h.ctx) }));
const live = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return live.on; } };
});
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
const { dropDocumentSettings } = await import('../lib/db/publicCaches');

async function serve(opts: { cookie?: string; nonce?: string } = {}): Promise<string> {
    // The document's settings are held 30 s an org (tests/orgPublicDoorSsr.test.ts); every render here reads its own.
    dropDocumentSettings('org-1');
    let html = '';
    const req = { headers: opts.cookie ? { cookie: opts.cookie } : {}, path: '/', method: 'GET' } as unknown as import('express').Request;
    const res = {
        setHeader: vi.fn(),
        send: vi.fn((body: string) => { html = body; }),
        redirect: vi.fn(),
        locals: opts.nonce ? { cspNonce: opts.nonce } : {},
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

const splashOf = (html: string): string => {
    const at = html.indexOf('<div id="__boot_splash__"');
    // The node is one line (lib/bootSplashMarkup.ts); the server's script follows on the next.
    return html.slice(at, html.indexOf('\n', at));
};
const themeColorOf = (html: string): string | null => /<meta name="theme-color" content="([^"]+)"/.exec(html)?.[1] ?? null;

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
    h.settingsRows = [branding];
    live.on = true;
});

describe("were the switch false (held), a light organisation's member dashboard document is the dark console, as before this work", () => {
    beforeEach(() => { live.on = false; });

    it('no ground on the body, no member script, a dark scheme, the dark chrome and the iOS clock over the page', async () => {
        const { GROUND_BODY_SCRIPT } = await import('../lib/bootSplashMarkup');
        const { THEME_CHROME } = await import('../lib/themeGround');
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: false, surface: 'light' } }];
        for (const cookie of [undefined, '__Host-myrsi_session=t']) {
            const html = await serve({ cookie });
            expect(html).toMatch(/<body data-surface="console" data-tenant-surface>/);
            expect(html).not.toContain(GROUND_BODY_SCRIPT);
            expect(html).not.toContain('data-org-ground');
            expect(html).toContain('<meta name="color-scheme" content="dark" />');
            expect(themeColorOf(html)).toBe(THEME_CHROME);
            expect(html).not.toContain('apple-mobile-web-app-status-bar-style');
            expect(splashOf(html)).toContain('var(--sf-ground,#060a12)');
        }
    });
});

describe('the server splash', () => {
    it("a themed organisation: the body is the console root, the splash's accent fallback is the org's and no #4cc3f5 is painted", async () => {
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#E11D48' } }];
        const html = await serve();
        expect(html).toContain('<style id="__org_theme__">');
        expect(html).toMatch(/<body data-surface="console" data-tenant-surface>/);
        expect(html).toContain('<meta name="color-scheme" content="dark" />');
        const splash = splashOf(html);
        // The body is the one root (tests/tenantSurfaceRoot.test.tsx): the server's node never carries a second.
        expect(splash).toMatch(/^<div id="__boot_splash__" data-boot-splash="" data-boot-ssr="" data-icon="logo"/);
        expect(splash).not.toContain('data-surface');
        expect(splash).toContain('var(--sf-accent,#e11d48)');
        expect(splash.toLowerCase()).not.toContain('#4cc3f5');
        // Every colour the splash paints is a console token (each with its fallback), so the theme rule reaches all of it.
        const bare = splash.replace(/var\(--sf-[a-z0-9-]+,(#[0-9a-f]{6}|rgb\([^)]*\))\)/gi, '');
        expect(bare.match(/#[0-9a-f]{3,8}(?![0-9a-z])/gi) ?? []).toEqual([]);
    });

    it('an unthemed organisation: the console tokens with the v16 defaults as their fallbacks', async () => {
        const html = await serve();
        expect(html).toMatch(/<body data-surface="console" data-tenant-surface>/);
        const splash = splashOf(html);
        expect(splash).toContain('var(--sf-accent,#4cc3f5)');
        expect(splash).toContain('var(--sf-ground,#060a12)');
    });

    // The status is plain words with the version, the org's name a <p> as it wrote it (never an h1, never TERMINAL or Termlink).
    it('says what it is doing in plain words, never v15\'s uplink', async () => {
        const splash = splashOf(await serve());
        expect(splash).toMatch(/<p class="bs-status">CONNECTING · v16[^<]*<\/p>/);
        expect(splash).toContain('<p class="bs-name">Jim&#39;s Rescue</p>');
        expect(splash).not.toMatch(/Uplink|Establishing|TERMINAL|Termlink|<h1/i);
        // A live status, announced once by name; the picture is decoration.
        expect(splash).toMatch(/ role="status" aria-live="polite" aria-busy="true">/);
        expect(splash).toContain('<p class="bs-sr">Loading Jim&#39;s Rescue</p>');
    });

    it("the member's Reduce motion is read before anything else in the head; the splash's own script follows its node", async () => {
        const html = await serve();
        const head = html.slice(html.indexOf('<head>'), html.indexOf('<title>'));
        expect(head).toContain("localStorage.getItem('myrsi.motion.v1')");
        expect(html.indexOf('<div id="__boot_splash__"')).toBeLessThan(html.indexOf("data-boot-wired"));
    });
});

describe('the theme colour where an organisation sets none', () => {
    it("is the console chrome for a tenant, in the served page and DashboardApp alike; the platform's index.html keeps the ground", async () => {
        const { readFileSync } = await vi.importActual<typeof import('fs')>('fs');
        const { resolve } = await import('path');
        const html = await serve();
        const { THEME_CHROME, THEME_GROUND } = await import('../lib/themeGround');
        expect(themeColorOf(html)).toBe(THEME_CHROME);
        // marked as the house default, so a member's own ground may move it (and only then)
        expect(html).toContain(`<meta name="theme-color" content="${THEME_CHROME}" data-house-chrome=""`);
        // The chrome is the shell's top bar (styles/surfaces.css --sf-chrome), so the bar never changes as the shell paints.
        const surfaces = readFileSync(resolve(__dirname, '..', 'styles', 'surfaces.css'), 'utf8');
        expect(surfaces).toContain(`--sf-chrome: ${THEME_CHROME};`);
        const index = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8');
        expect(themeColorOf(index)).toBe('#060a12');
        // DashboardApp writes the org's own colour, else the chrome of the ground the body wears (lib/ground.ts writeThemeColour,
        // the same constants through themeChromeOf, tests/groundChoice.test.tsx).
        const app = readFileSync(resolve(__dirname, '..', 'DashboardApp.tsx'), 'utf8');
        expect(app).toMatch(/normalizeHexColor\(brandingConfig\?\.themeColor\) \|\| null;/);
        expect(app).toContain('writeThemeColour(ownThemeColor);');
        expect(app).not.toMatch(/updateMeta\('theme-color'/);
        expect([html, index, app].join(' ')).not.toContain('#0f172a');
        // One constant, the manifest's and the offline page's.
        expect(THEME_GROUND).toBe('#060a12');
    });

    it('the portal keeps the ground', async () => {
        h.ctx = { type: 'PORTAL', organizationId: undefined };
        h.settingsRows = [];
        const html = await serve();
        expect(themeColorOf(html)).toBe('#060a12');
        expect(html).not.toMatch(/<meta name="theme-color"[^>]*data-house-chrome/);
    });

    it("an organisation's own colour stands on both grounds: never marked, so no member's ground moves it", async () => {
        h.settingsRows = [{ key: 'brandingConfig', value: { name: 'Jim', themeColor: '#123456' } }, { key: 'themeConfig', value: { surface: 'light' } }];
        const html = await serve({ cookie: '__Host-myrsi_session=t' });
        expect(themeColorOf(html)).toBe('#123456');
        expect(html).not.toMatch(/<meta name="theme-color"[^>]*data-house-chrome/);
    });
});

describe("the org's ground and the member's own, before the first paint", () => {
    beforeEach(() => { live.on = true; });

    it('a light organisation: the body root itself is light, the browser draws its parts light, the status bar is the light chrome', async () => {
        const { THEME_CHROME_LIGHT } = await import('../lib/themeGround');
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: false, surface: 'light' } }];
        const html = await serve();
        expect(html).toMatch(/<body data-surface="console" data-tenant-surface data-ground="light" data-org-ground="light">/);
        // still the one root: the server's node carries no surface or ground of its own
        expect(splashOf(html)).not.toMatch(/data-surface|data-ground/);
        expect(html).toContain('<meta name="color-scheme" content="light" />');
        expect(html).toContain(`<meta name="theme-color" content="${THEME_CHROME_LIGHT}" data-house-chrome=""`);
        // the splash's fallbacks are the light ground's
        expect(splashOf(html)).toContain('var(--sf-ground,#eef1f6)');
        expect(splashOf(html)).toContain('var(--sf-accent,#006587)');
        // an installed iOS app's clock takes the default bar (dark words on its own strip), never white words on the light chrome
        expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default" />');
    });

    it('a dark organisation is exactly as it was: no ground attribute and a dark scheme', async () => {
        h.settingsRows = [branding, { key: 'themeConfig', value: { enabled: true, accent: '#E11D48', surface: 'dark' } }];
        const html = await serve({ cookie: '__Host-myrsi_session=t' });
        expect(html).not.toMatch(/<body[^>]*data-ground/);
        expect(html).not.toContain('data-org-ground');
        expect(html).toContain('<meta name="color-scheme" content="dark" />');
        expect(html).not.toContain('apple-mobile-web-app-status-bar-style');
    });

    it("a member's document (the session cookie) opens <body> with their own ground's script, nonced, before the boot's node", async () => {
        const { GROUND_BODY_SCRIPT } = await import('../lib/bootSplashMarkup');
        const html = await serve({ cookie: '__Host-myrsi_session=t', nonce: 'n0nce' });
        const at = html.indexOf(GROUND_BODY_SCRIPT);
        expect(at).toBeGreaterThan(-1);
        expect(html.indexOf(GROUND_BODY_SCRIPT, at + 1)).toBe(-1);
        // the first thing in <body>, so nothing is parsed (or painted) under the other ground
        expect(html).toMatch(/<body[^>]*>\n<script nonce="n0nce">try\{var g=localStorage\.getItem\('myrsi\.ground\.v1'\)/);
        expect(at).toBeLessThan(html.indexOf('<div id="__boot_splash__"'));
    });

    it("a visitor's document (no cookie) and a suspended org's carry no member's script: the org's ground alone", async () => {
        const { GROUND_BODY_SCRIPT } = await import('../lib/bootSplashMarkup');
        expect(await serve()).not.toContain(GROUND_BODY_SCRIPT);
        h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: true };
        expect(await serve({ cookie: '__Host-myrsi_session=t' })).not.toContain(GROUND_BODY_SCRIPT);
    });
});
