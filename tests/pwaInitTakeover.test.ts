// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';

// A new service worker taking control reloads the page only where the page is not the server's build. Every deploy and
// every restart installs a worker, and the document that fetched it was already the new one, so the reload drew the same
// page twice. The real public/pwa-init.js, run over a stub worker container.
//
// Mutation-proved: the compare dropped (an equal build reloads); the no-build-id case dropped; the hidden tab reloaded at once;
// the one-reload guard dropped.

const SOURCE = fs.readFileSync('public/pwa-init.js', 'utf8');
interface Page { __BUILD_ID__?: unknown; __chunkErrorRecovery?: boolean }
const page = window as unknown as Page;

let reload: ReturnType<typeof vi.fn>;
let takeover: () => void;
let become: () => void;
let visibility: 'visible' | 'hidden';
let version: () => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;
const settle = () => new Promise((r) => setTimeout(r, 10));
const build = (id: string) => async () => new Response(JSON.stringify({ buildId: id }));

/** The page's script with its browser handed in: jsdom's own location, worker container and visibility cannot be set. */
function runPage({ controlled = true } = {}) {
    const listeners: Record<string, () => void> = {};
    const shown: Array<() => void> = [];
    const container = {
        controller: controlled ? {} : null,
        addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; },
        register: () => new Promise(() => undefined),
    };
    const doc = {
        title: 't',
        get visibilityState() { return visibility; },
        addEventListener: (name: string, fn: () => void) => { if (name === 'visibilitychange') shown.push(fn); },
        removeEventListener: (_name: string, fn: () => void) => { shown.splice(shown.indexOf(fn), 1); },
        getElementById: () => null,
    };
    const win = new Proxy(window, {
        get: (target, key) => (key === 'location' ? { href: 'https://lyra.example/', reload } : key === 'addEventListener' ? () => undefined : Reflect.get(target, key)),
        set: (target, key, value) => Reflect.set(target, key, value),
    });
    new Function('window', 'document', 'navigator', 'location', SOURCE)(win, doc, { serviceWorker: container }, { href: 'https://lyra.example/' });
    takeover = () => listeners.controllerchange();
    become = () => { visibility = 'visible'; for (const fn of [...shown]) fn(); };
}

beforeEach(() => {
    reload = vi.fn();
    visibility = 'visible';
    page.__BUILD_ID__ = 'build-1';
    delete page.__chunkErrorRecovery;
    version = build('build-1');
    fetchMock = vi.fn(() => version());
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); delete page.__BUILD_ID__; delete page.__chunkErrorRecovery; });

describe('a new worker takes control', () => {
    it('the page is the build the server runs: no reload, however often it happens', async () => {
        runPage();
        takeover(); takeover();
        await settle();
        expect(fetchMock).toHaveBeenCalledWith('/api/version', { cache: 'no-store' });
        expect(reload).not.toHaveBeenCalled();
    });

    it('the page is an older build: one reload, however often it happens', async () => {
        version = build('build-2');
        runPage();
        takeover(); takeover();
        await settle();
        takeover();
        await settle();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a build that moves later still reloads (an equal answer is not the last word)', async () => {
        runPage();
        takeover();
        await settle();
        version = build('build-2');
        takeover();
        await settle();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('the page carries no build id (a stale worker served it): reloads, asking nothing', async () => {
        delete page.__BUILD_ID__;
        runPage();
        takeover();
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a failed fetch', () => Promise.reject(new TypeError('offline'))],
        ['a 502', async () => new Response('', { status: 502 })],
        ['no id', async () => new Response('{}')],
    ] as Array<[string, () => Promise<Response>]>)('%s cannot tell: no reload', async (_name, answer) => {
        version = answer;
        runPage();
        takeover();
        await settle();
        expect(reload).not.toHaveBeenCalled();
    });

    it('a hidden tab waits until it is looked at', async () => {
        version = build('build-2');
        visibility = 'hidden';
        runPage();
        takeover();
        await settle();
        expect(reload).not.toHaveBeenCalled();
        become();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a first install (no worker before), or a chunk recovery under way: never', async () => {
        version = build('build-2');
        runPage({ controlled: false });
        takeover();
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
        runPage();
        takeover();
        page.__chunkErrorRecovery = true;
        await settle();
        expect(reload).not.toHaveBeenCalled();
    });
});
