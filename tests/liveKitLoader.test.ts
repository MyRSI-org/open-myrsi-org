// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// lib/audio/livekit.ts: livekit-client behind one memoised loader, and lib/buildMoved.ts's own question to the server for a load
// that failed before the banner has looked. A missing module is a failure (vite answers a failed import with undefined while
// index.tsx holds its preloadError), and a failure leaves nothing behind.
// =============================================================================

const MODULE = { Room: class {} } as never;
let unhandled: unknown[] = [];
const onUnhandled = (e: PromiseRejectionEvent | { reason: unknown }) => { unhandled.push(e); };
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise((r) => { setTimeout(r, 0); }); };

beforeEach(() => {
    vi.resetModules();
    unhandled = [];
    process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    vi.unstubAllGlobals();
    delete (window as { __BUILD_ID__?: unknown }).__BUILD_ID__;
});
const loaderOf = async (load: () => Promise<never>) => (await import('../lib/audio/livekit')).liveKitLoader(load);

describe('the loader', () => {
    it('requests for the module once however many wait on it, and keeps it', async () => {
        const load = vi.fn(async () => MODULE);
        const kit = await loaderOf(load);
        expect(kit.held()).toBeNull();
        kit.warm();
        const [a, b] = await Promise.all([kit.load(), kit.load()]);
        expect(a).toBe(b);
        expect(kit.held()).toBe(a);
        await kit.load();
        kit.warm();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('a module that comes back missing, or half there, is a failure; nothing is kept and the next one asks again', async () => {
        const answers: unknown[] = [undefined, {}, MODULE];
        const kit = await loaderOf(async () => answers.shift() as never);
        const { LiveKitLoadError } = await import('../lib/audio/livekit');
        await expect(kit.load()).rejects.toBeInstanceOf(LiveKitLoadError);
        expect(kit.held()).toBeNull();
        await expect(kit.load()).rejects.toBeInstanceOf(LiveKitLoadError);
        await expect(kit.load()).resolves.toBe(MODULE);
        expect(kit.held()).toBe(MODULE);
    });

    it('a warm that fails is silent and handled, and poisons nothing', async () => {
        const answers: Array<() => Promise<never>> = [
            () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')), async () => MODULE,
        ];
        const kit = await loaderOf(() => (answers.shift() as () => Promise<never>)());
        kit.warm();
        await settle();
        expect(unhandled).toEqual([]);
        expect(kit.held()).toBeNull();
        await expect(kit.load()).resolves.toBe(MODULE);
    });

    it('is not warmed once the build has moved under the tab; a join still asks', async () => {
        const load = vi.fn(async () => MODULE);
        const kit = await loaderOf(load);
        (await import('../lib/buildMoved')).markBuildMoved();
        kit.warm();
        expect(load).not.toHaveBeenCalled();
        await expect(kit.load()).resolves.toBe(MODULE);
    });
});

describe('whether the build moved, asked of the server now', () => {
    const version = (answer: () => Promise<unknown>) => {
        const fetched = vi.fn(answer);
        vi.stubGlobal('fetch', fetched);
        return fetched;
    };
    const ok = (buildId: unknown) => ({ ok: true, json: async () => ({ buildId }) });
    const moved = async () => await import('../lib/buildMoved');

    it('another build: moved, marked for every preload, and not asked again', async () => {
        (window as { __BUILD_ID__?: unknown }).__BUILD_ID__ = 'one';
        const fetched = version(async () => ok('two'));
        const m = await moved();
        expect(await Promise.all([m.buildMovedNow(), m.buildMovedNow()])).toEqual([true, true]);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(m.buildMoved()).toBe(true);
        expect(await m.buildMovedNow()).toBe(true);
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it('the same build, a refusal, no answer or a page with no build of its own: not known to have moved', async () => {
        (window as { __BUILD_ID__?: unknown }).__BUILD_ID__ = 'one';
        const m = await moved();
        for (const answer of [async () => ok('one'), async () => ok(undefined), async () => ({ ok: false, json: async () => ({ buildId: 'two' }) }), () => Promise.reject(new TypeError('offline'))]) {
            version(answer);
            expect(await m.buildMovedNow()).toBe(false);
        }
        delete (window as { __BUILD_ID__?: unknown }).__BUILD_ID__;
        const fetched = version(async () => ok('two'));
        expect(await m.buildMovedNow()).toBe(false);
        expect(fetched).not.toHaveBeenCalled();
        expect(m.buildMoved()).toBe(false);
    });
});
