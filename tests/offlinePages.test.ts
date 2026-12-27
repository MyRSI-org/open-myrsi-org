// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// =============================================================================
// Every page MyRSI draws when it cannot load the app is the cold boot's error look, with Try again. The manifest's splash is the ground the boot stands on.
//
// Light mode: the offline page has no script and no localStorage, so the worker answers on the member's own ground where the
// app left it in Cache Storage (lib/ground.ts), else on the org's (Branding › Colour).
// =============================================================================

const h = vi.hoisted(() => ({ rows: [] as Array<{ key: string; value: unknown }>, live: true }));
// lib/themeGround.ts DASHBOARD_LIGHT_LIVE: true (live, the shipped state) unless a test sets it false (held: the offline page is dark).
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return h.live; } };
});
const LYRA = { key: 'brandingConfig', value: { name: "Jim's <Rescue>" } };
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const b = { select: () => b, in: () => b, limit: () => b, eq: () => b, is: () => b, then: (done: (v: unknown) => unknown) => done({ data: h.rows }) };
            return b;
        },
    }),
}));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1' }) }));

const { default: swHandler, offlinePage } = await import('../api/sw');
const { dropDocumentSettings } = await import('../lib/db/publicCaches');
const { GROUND_PREF_CACHE, GROUND_PREF_PATH, THEME_CHROME_LIGHT, THEME_GROUND_LIGHT } = await import('../lib/themeGround');

type Handler = (event: Record<string, unknown>) => void;

/**
 * The worker the server writes, in a browser that says it is online or offline (`network`: whether a request really gets through,
 * the browser's word by default). A content blocker (Brave Shields, uBlock) drops any subresource request whose address matches
 * '?view=ad', so the fetch here refuses exactly those, as the owner's Brave did.
 */
async function loadWorker(onLine: boolean, network: boolean = onLine, pref?: string) {
    const res = { body: '', setHeader: () => res, status: () => res, send: (b: string) => { res.body = b; return res; } };
    // Whatever a case stored is fresh, as after a save: every settings writer drops the org's held document settings (lib/db/publicCaches.ts).
    dropDocumentSettings('org-1');
    await swHandler({ headers: {} } as never, res as never);
    const handlers: Record<string, Handler> = {};
    const self = {
        addEventListener: (type: string, fn: Handler) => { handlers[type] = fn; },
        skipWaiting: () => undefined,
        clients: { claim: async () => undefined },
        location: { hostname: 'lyra.myrsi.org', origin: 'https://lyra.myrsi.org' },
        navigator: { onLine },
    };
    const fetch = vi.fn(async (req: { url: string }) => {
        if (!network || /[?&]view=ad/.test(req.url)) throw new TypeError('Failed to fetch');
        return new Response('<!DOCTYPE html><title>MyRSI</title>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    // The member's ground as the app left it (lib/ground.ts mirrorGroundForWorker), in its own cache under its own path.
    const opened: string[] = [];
    const caches = {
        open: async (name: string) => {
            opened.push(name);
            return {
                match: async (key: string) => (name === GROUND_PREF_CACHE && key === GROUND_PREF_PATH && pref !== undefined ? new Response(pref) : undefined),
                put: async () => undefined,
                add: async () => undefined,
            };
        },
        keys: async () => [], delete: async () => true, match: async () => undefined,
    };
    new Function('self', 'caches', 'clients', 'Response', 'URL', 'fetch', res.body)(self, caches, self.clients, Response, URL, fetch);
    /** A page load through the worker (or a file's own request): its answer, or null when the worker left it to the browser. */
    const navigate = async (path: string, mode = 'navigate'): Promise<Response | null> => {
        let answered: Promise<Response> | null = null;
        let calls = 0;
        handlers.fetch({ request: { url: `https://lyra.myrsi.org${path}`, method: 'GET', mode }, respondWith: (p: Promise<Response>) => { calls += 1; answered = p; } });
        if (calls > 1) throw new Error('respondWith called twice');
        return answered ? await answered : null;
    };
    return { navigate, fetch, opened };
}

beforeEach(() => { h.rows = [LYRA]; h.live = true; });

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

describe('the service worker leaves an online page load to the browser', () => {
    it('online, an Admin console address (the one a blocker refuses) and any other page load are not answered and not fetched', async () => {
        const w = await loadWorker(true);
        for (const path of ['/?view=admin&page=public.colour', '/?view=admin', '/?view=intel', '/']) {
            expect(await w.navigate(path), path).toBeNull();
        }
        expect(w.fetch).not.toHaveBeenCalled();
    });

    it("the browser says online, nothing gets through (lie-fi, or a real disconnect on a desktop whose virtual adapter keeps onLine true): still the browser's load, so its own error page shows, not ours", async () => {
        const w = await loadWorker(true, false);
        for (const path of ['/?view=requests', '/?view=admin&page=public.colour', '/']) {
            expect(await w.navigate(path), path).toBeNull();
        }
        expect(w.fetch).not.toHaveBeenCalled();
    });
});

describe("the service worker's offline page", () => {
    it('offline, a page load is answered with the boot error look at once, without trying the network', async () => {
        const w = await loadWorker(false);
        const answer = await w.navigate('/?view=admin&page=public.colour');
        expect(w.fetch).not.toHaveBeenCalled();
        expect(answer).not.toBeNull();
        expect(await answer!.text()).toBe(offlinePage());
    });

    it('a navigation with no network is answered with the boot error look: the plate, the words, Try again, and nothing to run', async () => {
        const { navigate } = await loadWorker(false);
        const answer = (await navigate('/?view=requests'))!;
        expect(answer.headers.get('Content-Type')).toBe('text/html');
        const html = await answer.text();
        expect(html).toBe(offlinePage());
        const doc = parse(html);
        const node = doc.getElementById('__boot_splash__') as HTMLElement;
        expect(node.getAttribute('data-state')).toBe('error');
        expect(node.getAttribute('role')).toBe('alert');
        expect(node.querySelector('.bs-plate')).not.toBeNull();
        expect(node.querySelector('.bs-err-title')?.textContent).toBe("You're offline.");
        expect(node.querySelector('.bs-err-body')?.textContent).toBe('Nothing was changed.');
        // Try again loads the same address again, with no script behind it.
        const retry = node.querySelector('.bs-err .bs-retry') as HTMLAnchorElement;
        expect(retry.tagName).toBe('A');
        expect(retry.getAttribute('href')).toBe('');
        expect(retry.textContent).toBe('Try again');
        expect(doc.querySelectorAll('script')).toHaveLength(0);
        expect(html).not.toMatch(/\son[a-z]+=/i);
        // The ground and the console's chrome from the first frame.
        expect(doc.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#080d18');
        expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark');
        expect(html).not.toMatch(/You are offline|system-ui;display/);
    });

    it("were the switch false (held), a light org's worker answers on the dark ground, and a member's stored Light is not read", async () => {
        h.live = false;
        h.rows = [LYRA, { key: 'themeConfig', value: { enabled: false, surface: 'light' } }];
        const worker = await loadWorker(false, false, 'light');
        expect(await (await worker.navigate('/'))!.text()).toBe(offlinePage('dark'));
        expect(worker.opened).not.toContain(GROUND_PREF_CACHE);
    });

    it("a light org's worker answers on the light ground: the page, the browser's parts, the status bar and the node's own root", async () => {
        h.live = true;
        h.rows = [LYRA, { key: 'themeConfig', value: { enabled: false, surface: 'light' } }];
        const html = await (await (await loadWorker(false)).navigate('/'))!.text();
        expect(html).toBe(offlinePage('light'));
        const doc = parse(html);
        expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light');
        expect(doc.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(THEME_CHROME_LIGHT);
        expect(html).toContain(`background:${THEME_GROUND_LIGHT}`);
        // the node is its own console root, so it carries the ground itself
        const node = doc.getElementById('__boot_splash__') as HTMLElement;
        expect(node.getAttribute('data-surface')).toBe('console');
        expect(node.getAttribute('data-ground')).toBe('light');
        // a dark page's node carries none: the dark console exactly as it was
        expect(parse(offlinePage('dark')).getElementById('__boot_splash__')!.hasAttribute('data-ground')).toBe(false);
        expect(offlinePage()).toBe(offlinePage('dark'));
    });

    it("the member's own ground on this browser wins over the org's, either way; anything else in the entry is the org's", async () => {
        h.live = true;
        h.rows = [LYRA, { key: 'themeConfig', value: { surface: 'light' } }];
        const dark = await loadWorker(false, false, 'dark');
        expect(await (await dark.navigate('/'))!.text()).toBe(offlinePage('dark'));
        expect(dark.opened).toContain(GROUND_PREF_CACHE);
        h.rows = [LYRA];
        expect(await (await (await loadWorker(false, false, 'light')).navigate('/'))!.text()).toBe(offlinePage('light'));
        expect(await (await (await loadWorker(false, false, '<b>x</b>')).navigate('/'))!.text()).toBe(offlinePage('dark'));
    });

    it("the member's entry outlives a deploy: the worker's clean-up keeps its cache", () => {
        const swSource = readFileSync(resolve(__dirname, '..', 'api', 'sw.ts'), 'utf8');
        expect(swSource).toMatch(/cacheName !== CACHE_NAME && cacheName !== FONT_CACHE && cacheName !== PREFS_CACHE/);
    });
});

describe("pwa-init.js's screen for code that would not load", () => {
    const SOURCE = readFileSync(resolve(__dirname, '..', 'public', 'pwa-init.js'), 'utf8');
    let replace: ReturnType<typeof vi.fn>;
    let errorListener: ((e: unknown) => void) | null;

    beforeEach(() => {
        replace = vi.fn();
        errorListener = null;
        document.body.innerHTML = '<div id="root"></div>';
        sessionStorage.setItem('__chunkRecoveryAttempts', '2');
        delete (window as { __chunkErrorRecovery?: boolean }).__chunkErrorRecovery;
    });
    afterEach(() => {
        document.body.innerHTML = '';
        sessionStorage.clear();
        delete (window as { __chunkErrorRecovery?: boolean }).__chunkErrorRecovery;
    });

    const run = () => {
        const win = new Proxy(window, {
            get: (target, key) => {
                if (key === 'location') return { href: 'https://lyra.myrsi.org/?view=wiki', replace, reload: vi.fn() };
                if (key === 'addEventListener') return (type: string, fn: (e: unknown) => void) => { if (type === 'error') errorListener = fn; };
                return Reflect.get(target, key);
            },
            set: (target, key, value) => Reflect.set(target, key, value),
        });
        new Function('window', 'navigator', SOURCE)(win, {});
        errorListener?.({ message: 'Failed to fetch dynamically imported module: https://lyra.myrsi.org/assets/x.js' });
    };

    it('after its two reloads: the boot error look over the boot node, and Try again is the one cache-busted load', () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="__boot_splash__"></div>');
        run();
        expect(document.getElementById('__boot_splash__')).toBeNull();
        const screenNode = document.getElementById('__load_failed__') as HTMLElement;
        expect(screenNode.getAttribute('role')).toBe('alert');
        expect(screenNode.getAttribute('data-surface')).toBe('console');
        expect(screenNode.querySelector('.lf-plate')).not.toBeNull();
        expect(screenNode.textContent).toContain('This page could not load.');
        expect(screenNode.textContent).not.toMatch(/Ctrl|Shift|hard-refresh|clear your browser cache/);
        const button = screenNode.querySelector('button') as HTMLButtonElement;
        expect(button.textContent).toBe('Try again');
        expect(document.activeElement).toBe(button);
        button.click();
        expect(replace).toHaveBeenCalledTimes(1);
        const to = new URL(replace.mock.calls[0][0] as string);
        expect(to.searchParams.get('view')).toBe('wiki');
        expect(to.searchParams.get('_r')).toMatch(/^[0-9a-z]+$/);
    });
});
