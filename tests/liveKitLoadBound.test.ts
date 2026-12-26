import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVEKIT_LOAD_BOUND_MS, LiveKitLoadError, liveKitLoader, type LiveKit } from '../lib/audio/livekit';

// =============================================================================
// A stalled import never settles of itself, so without a bound every join waits on it for good and a press of another net joins
// the same wait. At the bound the load is a LiveKitLoadError (the dock's callers treat that as code that did not load, never a
// refused microphone), nothing is left behind, and an import landing late is kept.
// =============================================================================

const MODULE = { Room: class {} } as unknown as LiveKit;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the bounded loader', () => {
    it('an import that never settles rejects at the bound, and the next load asks again', async () => {
        const imports: Array<(m: LiveKit) => void> = [];
        const importModule = vi.fn(() => new Promise<LiveKit>((resolve) => { imports.push(resolve); }));
        const kit = liveKitLoader(importModule);

        const first = kit.load();
        const caught = first.catch((e: unknown) => e);
        // A press of another net while it waits joins the same wait.
        expect(kit.load()).toBe(first);
        await vi.advanceTimersByTimeAsync(LIVEKIT_LOAD_BOUND_MS - 1);
        let settled = false;
        void first.then(() => { settled = true; }, () => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await caught).toBeInstanceOf(LiveKitLoadError);
        expect(kit.held()).toBeNull();

        // Nothing left behind: the next press asks the import again.
        const second = kit.load();
        expect(second).not.toBe(first);
        expect(importModule).toHaveBeenCalledTimes(2);
        imports[1](MODULE);
        await expect(second).resolves.toBe(MODULE);
    });

    it('an import landing after the bound is kept, and the next load answers with it at once', async () => {
        let land: (m: LiveKit) => void = () => undefined;
        const importModule = vi.fn(() => new Promise<LiveKit>((resolve) => { land = resolve; }));
        const kit = liveKitLoader(importModule);

        const first = kit.load().catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(LIVEKIT_LOAD_BOUND_MS);
        expect(await first).toBeInstanceOf(LiveKitLoadError);

        land(MODULE);
        await vi.advanceTimersByTimeAsync(0);
        expect(kit.held()).toBe(MODULE);
        await expect(kit.load()).resolves.toBe(MODULE);
        expect(importModule).toHaveBeenCalledTimes(1);
    });

    it('an import inside the bound answers as before, and its timer is let go', async () => {
        const kit = liveKitLoader(async () => MODULE);
        await expect(kit.load()).resolves.toBe(MODULE);
        expect(vi.getTimerCount()).toBe(0);
    });
});
