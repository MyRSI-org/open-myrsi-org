import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import { storedWindow } from './fixtures/maintenanceDispatcher';
import { BOOT_READ_SCRIPT } from '../lib/bootRead';
import { PRELOAD_SOURCES, preloadLinks, type BuildManifest  } from '../lib/bootPreload';

// The code this host is about to run (lib/bootPreload.ts, from Vite's manifest) and, on a tenant host, the boot read the
// document starts itself (lib/bootRead.ts; what the browser does with it is tests/bootRead.test.ts). The real api/index.ts
// handler over stubbed reads, the manifest and index.html from a stub.
//
// Mutation-proved: the entry's own closure not taken off; the cookie deciding nothing; a suspended or a closed document given
// either; the script after the stylesheet; a manifest entry's file named unread; an apex page other than / naming nothing; the
// faces left out of the head; the body without the landing surface; an apex document never stored (or a tenant one kept).

const MANIFEST: BuildManifest = {
    'index.html': { file: 'assets/index-a1.js', imports: ['_vendor-react-x.js'] },
    '_vendor-react-x.js': { file: 'assets/vendor-react-x.js' },
    'DashboardApp.tsx': { file: 'assets/DashboardApp-b2.js', imports: ['index.html', '_shared-c3.js'] },
    '_shared-c3.js': { file: 'assets/shared-c3.js', imports: ['_deep-d4.js', '_vendor-react-x.js'] },
    '_deep-d4.js': { file: 'assets/deep-d4.js', imports: ['DashboardApp.tsx'] },
    'components/views/operations/DashboardView.tsx': { file: 'assets/DashboardView-e5.js', imports: ['_shared-c3.js', '_home-f6.js'] },
    '_home-f6.js': { file: 'assets/home-f6.js' },
    'components/public/OrgPublicPage.tsx': { file: 'assets/OrgPublicPage-g7.js', imports: ['DashboardApp.tsx'] },
};
const hrefs = (html: string) => [...html.matchAll(/<link rel="modulepreload" crossorigin href="\/assets\/([^"]+)">/g)].map((m) => m[1]).sort();

const h = vi.hoisted(() => ({
    ctx: {} as Record<string, unknown>,
    settings: {} as Record<string, unknown>,
    manifest: null as string | null,
}));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/db.js', () => ({ getPlatformSettings: async () => h.settings, getPublicPageCached: async () => null, getPublishedNewsPost: async () => null }));
vi.mock('../lib/supabaseServer.js', () => {
    const q: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'in', 'limit', 'eq', 'is']) q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) => ok({ data: [{ key: 'brandingConfig', value: { name: 'Lyra' } }], error: null });
    return { supabase: q, handleSupabaseError: () => undefined };
});
vi.mock('fs', async () => {
    const actual = await vi.importActual<typeof import('fs')>('fs');
    const readFileSync = (path: string, ...rest: unknown[]) => {
        if (!/[\\/]dist[\\/]/.test(String(path))) return (actual.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
        if (!String(path).endsWith('manifest.json')) return '<!doctype html><html><head><meta charset="UTF-8"><title>x</title><link rel="stylesheet" href="/a.css"></head><body><div id="root"></div><script type="module" src="/a.js"></script></body></html>';
        if (h.manifest === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return h.manifest;
    };
    return { ...actual, default: { ...actual, readFileSync } };
});

const TENANT = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra', suspended: false };
const COOKIE = '__Host-myrsi_session=secret-token-value';

/** A fresh process (the manifest is read once) serving one document. */
async function serve(over: { cookie?: string; path?: string } = {}): Promise<string> {
    return (await serveWith(over)).html;
}
async function serveWith(over: { cookie?: string; path?: string } = {}): Promise<{ html: string; headers: Record<string, string> }> {
    vi.resetModules();
    const { default: handler } = await import('../api/index');
    let html = '';
    const headers: Record<string, string> = {};
    const req = { headers: over.cookie ? { cookie: over.cookie } : {}, path: over.path ?? '/', method: 'GET' } as unknown as import('express').Request;
    const res = { setHeader: (k: string, v: string) => { headers[k] = v; }, send: (b: string) => { html = b; }, sendFile: () => undefined, redirect: () => undefined, locals: { cspNonce: 'n0nce' } } as unknown as import('express').Response;
    await handler(req, res);
    return { html, headers };
}

beforeEach(() => { h.ctx = TENANT; h.settings = {}; h.manifest = JSON.stringify(MANIFEST); });

describe('the chunks a document names', () => {
    it('every source is a file the app imports (a rename would name nothing in silence)', () => {
        const app = fs.readFileSync('App.tsx', 'utf8') + fs.readFileSync('DashboardApp.tsx', 'utf8');
        for (const source of [...PRELOAD_SOURCES.home, ...PRELOAD_SOURCES.door]) {
            expect(fs.existsSync(source), source).toBe(true);
            expect(app, source).toContain(`'./${source.replace(/\.tsx$/, '')}'`);
        }
    });

    it('a closure, each chunk once, less the entry and what it imports; a cycle ends', () => {
        expect(hrefs(preloadLinks(MANIFEST, 'home'))).toEqual(['DashboardApp-b2.js', 'DashboardView-e5.js', 'deep-d4.js', 'home-f6.js', 'shared-c3.js']);
        expect(hrefs(preloadLinks(MANIFEST, 'door'))).toEqual(['DashboardApp-b2.js', 'OrgPublicPage-g7.js', 'deep-d4.js', 'shared-c3.js']);
        // Not code of its own today (it is in the entry): nothing to add.
        expect(preloadLinks(MANIFEST, 'landing')).toBe('');
    });

    it('the tenant document: the home with the session cookie, the door without it; nothing of the cookie is in the page', async () => {
        const member = await serve({ cookie: COOKIE });
        expect(hrefs(member)).toContain('DashboardView-e5.js');
        expect(hrefs(member)).not.toContain('OrgPublicPage-g7.js');
        expect(member).not.toContain('secret-token-value');
        const visitor = await serve();
        expect(hrefs(visitor)).toContain('OrgPublicPage-g7.js');
        expect(hrefs(visitor)).not.toContain('DashboardView-e5.js');
        // script-src 'self' covers them: no nonce on a link.
        expect(member).not.toMatch(/<link[^>]*nonce/);
    });

    it('with no manifest on disk the document is as it was', async () => {
        h.manifest = null;
        const html = await serve({ cookie: COOKIE });
        expect(hrefs(html)).toEqual([]);
        expect(html).toContain('<div id="root"></div>');
    });
});

describe('the boot read the document starts', () => {
    it('a tenant document: one nonced script, first in the head, before any stylesheet or link', async () => {
        for (const cookie of [COOKIE, undefined]) {
            const html = await serve({ cookie });
            expect(html).toContain(`<head>\n<script nonce="n0nce">${BOOT_READ_SCRIPT}</script>`);
            expect(html.split(BOOT_READ_SCRIPT)).toHaveLength(2);
            expect(html.indexOf(BOOT_READ_SCRIPT)).toBeLessThan(html.indexOf('<link'));
            // The charset is still inside the first 1,024 bytes a browser looks for it in.
            expect(html.indexOf('charset="UTF-8"')).toBeLessThan(1000);
        }
    });

    it('no other document starts one: the portal, the landing, an unknown host, a suspended org, a close', async () => {
        for (const ctx of [{ type: 'PORTAL' }, { type: 'LANDING' }, { type: 'UNKNOWN', slug: 'nobody' }, { ...TENANT, suspended: true }]) {
            h.ctx = ctx;
            expect(await serve({ cookie: COOKIE }), ctx.type).not.toContain('__BOOT_READ__');
        }
        h.ctx = TENANT;
        h.settings = { maintenance_window: storedWindow('closed') };
        expect(await serve({ cookie: COOKIE })).not.toContain('__BOOT_READ__');
    });
});
