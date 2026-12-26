import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// =============================================================================
// Font Awesome is ours. The document asks no other origin for a stylesheet, the app's own stylesheet carries the icon
// families it draws (their font files ship in the build), the CSP names no CDN for styles or fonts, and the service worker
// keeps the built font files, so an installed app that goes offline keeps its icons.
// =============================================================================

vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const b = { select: () => b, in: () => b, limit: () => b, eq: () => b, is: () => b, then: (resolve: (v: unknown) => unknown) => resolve({ data: [] }) };
            return b;
        },
    }),
}));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1' }) }));

const ROOT = resolve(__dirname, '..');
const { default: swHandler } = await import('../api/sw');

describe('the icon font is self-hosted', () => {
    it('the document links no stylesheet and no script from another origin', () => {
        const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
        const tags = [...html.matchAll(/<(link|script)\b[^>]*>/gi)].map((m) => m[0]);
        const remote = tags.filter((t) => /\b(href|src)=["']?(https?:)?\/\//i.test(t) && !/rel=["']?(canonical)/i.test(t));
        expect(remote).toEqual([]);
    });

    it("the app's stylesheet carries the core and the solid, regular and brands families, each with its woff2 in the package", () => {
        const css = readFileSync(resolve(ROOT, 'index.css'), 'utf8');
        const imports = [...css.matchAll(/@import '(@fortawesome\/fontawesome-free\/css\/[a-z-]+\.css)';/g)].map((m) => m[1]);
        expect(imports.map((i) => i.split('/').pop())).toEqual(['fontawesome.css', 'solid.css', 'regular.css', 'brands.css']);
        for (const family of imports.slice(1)) {
            const file = resolve(ROOT, 'node_modules', family);
            const woff2 = /url\("(\.\.\/webfonts\/[a-z0-9-]+\.woff2)"\)/.exec(readFileSync(file, 'utf8'))?.[1];
            expect(woff2, family).toBeDefined();
            expect(existsSync(resolve(dirname(file), woff2!)), family).toBe(true);
        }
    });

    it('the CSP lets styles come from this origin (and inline), and fonts from this origin alone', () => {
        const line = readFileSync(resolve(ROOT, 'server.ts'), 'utf8').split(/\r?\n/).find((l) => l.includes("setHeader('Content-Security-Policy'"))!;
        const directive = (name: string) => new RegExp(`${name} ([^;]*);`).exec(line)?.[1].split(' ');
        expect(directive('style-src')).toEqual(["'self'", "'unsafe-inline'"]);
        expect(directive('font-src')).toEqual(["'self'"]);
        expect(line).not.toMatch(/cdnjs/);
    });
});

type Handler = (event: Record<string, unknown>) => void;

async function loadWorker() {
    const res = { body: '', setHeader: () => res, status: () => res, send: (b: string) => { res.body = b; return res; } };
    await swHandler({ headers: {} } as never, res as never);
    const handlers: Record<string, Handler> = {};
    const stores = new Map<string, Map<string, Response>>();
    const caches = {
        open: async (name: string) => {
            const store = stores.get(name) ?? new Map<string, Response>();
            stores.set(name, store);
            return {
                match: async (req: { url: string }) => store.get(req.url)?.clone(),
                put: async (req: { url: string }, response: Response) => { store.set(req.url, response); },
                add: async () => undefined,
            };
        },
        keys: async () => [...stores.keys()],
        delete: vi.fn(async (name: string) => stores.delete(name)),
        match: async (req: { url: string }) => {
            for (const store of stores.values()) { const hit = store.get(req.url); if (hit) return hit.clone(); }
            return undefined;
        },
    };
    const navigator = { onLine: true };
    const self = {
        addEventListener: (type: string, fn: Handler) => { handlers[type] = fn; },
        skipWaiting: () => undefined,
        clients: { claim: async () => undefined },
        location: { hostname: 'lyra.myrsi.org', origin: 'https://lyra.myrsi.org' },
        navigator,
    };
    const fetch = vi.fn(async () => Object.defineProperty(new Response('font-bytes', { status: 200 }), 'type', { value: 'basic' }));
    new Function('self', 'caches', 'clients', 'Response', 'URL', 'fetch', res.body)(self, caches, self.clients, Response, URL, fetch);
    /** A request through the worker: what it answered with, or null when it let the browser have it. */
    const request = async (path: string): Promise<Response | null> => {
        let answered: Promise<Response> | null = null;
        handlers.fetch({ request: { url: `https://lyra.myrsi.org${path}`, method: 'GET', mode: 'cors' }, respondWith: (p: Promise<Response>) => { answered = p; } });
        return answered ? await answered : null;
    };
    const activate = async () => {
        const waits: Array<Promise<unknown>> = [];
        handlers.activate({ waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
        await Promise.all(waits);
    };
    /** The browser goes offline: it says so, and the network refuses. */
    const goOffline = () => { navigator.onLine = false; fetch.mockRejectedValue(new TypeError('Failed to fetch')); };
    return { request, activate, fetch, stores, caches, goOffline };
}

describe('the service worker keeps the built font files', () => {
    it('a font is fetched once and then served from the cache (offline too); the code chunks are left to the browser', async () => {
        const w = await loadWorker();
        const first = await w.request('/assets/fa-solid-900-Ab12Cd.woff2');
        expect(await first!.text()).toBe('font-bytes');
        expect(w.fetch).toHaveBeenCalledTimes(1);
        w.fetch.mockRejectedValue(new TypeError('offline'));
        const again = await w.request('/assets/fa-solid-900-Ab12Cd.woff2');
        expect(await again!.text()).toBe('font-bytes');
        expect(w.fetch).toHaveBeenCalledTimes(1);
        expect(await w.request('/assets/index-Ab12Cd.js')).toBeNull();
    });

    it("a deploy's activation keeps the font cache and drops the old build's", async () => {
        const w = await loadWorker();
        await w.request('/assets/fa-brands-400-Zz.woff2');
        await w.caches.open('myrsi-v19-old-build');
        await w.activate();
        expect(w.caches.delete).toHaveBeenCalledWith('myrsi-v19-old-build');
        expect(w.caches.delete).not.toHaveBeenCalledWith('myrsi-fonts-v1');
        expect([...w.stores.keys()]).toContain('myrsi-fonts-v1');
    });

    it('a font is cache first and an icon network first and kept, and offline both come from the cache, never the offline page', async () => {
        const w = await loadWorker();
        expect(await (await w.request('/assets/fa-regular-400-Qq.woff2'))!.text()).toBe('font-bytes');
        expect(await (await w.request('/icon.svg'))!.text()).toBe('font-bytes');
        expect(w.fetch).toHaveBeenCalledTimes(2);
        expect([...w.stores.keys()].some((name) => name.startsWith('myrsi-v20-'))).toBe(true);
        w.goOffline();
        const font = await w.request('/assets/fa-regular-400-Qq.woff2');
        const icon = await w.request('/icon.svg');
        expect(w.fetch).toHaveBeenCalledTimes(3);
        expect(await font!.text()).toBe('font-bytes');
        expect(await icon!.text()).toBe('font-bytes');
        expect(icon!.headers.get('Content-Type')).not.toBe('text/html');
    });
});
