// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MAIN_FOLLOW_MAX_MS, MAIN_FOLLOW_MS, useMainFollow, type MainLandings } from '../contexts/useMainFollow';

// A save whose landing could not be made waits for `main` (now()). When that read fails, or lands nothing, the follow is
// still owed and runs: the setting saved is shown, never the old value the failed read left.

/** The tab's `main`: reads are numbered as they begin; one that lands draws the server's value into `shown`. */
function makeMain() {
    const s = { begun: 0, landed: 0, server: 'off', shown: 'off', fail: 0, reads: 0 };
    const readOnce = async () => {
        s.reads += 1;
        const gen = ++s.begun;
        if (s.fail > 0) { s.fail -= 1; throw new Error('main failed'); }
        s.shown = s.server;
        s.landed = Math.max(s.landed, gen);
    };
    const landings: MainLandings = {
        supersede: () => { s.begun += 1; },
        begun: () => s.begun,
        landedSince: (mark) => s.landed > mark,
        wholeSince: (mark) => s.landed > mark,
        outSince: () => false,
        read: readOnce,
        landFeatures: () => false,
    };
    return { s, readOnce, landings };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('now() over a main that fails', () => {
    it('a save that waits for main, whose main fails, leaves the follow owed: it runs, and the saved value is shown', async () => {
        const { s, readOnce, landings } = makeMain();
        const { result } = renderHook(() => useMainFollow(readOnce, { current: landings }));
        s.fail = 1;
        // The switch is saved ON; its landing cannot be drawn from the answer, so the save waits for main.
        await act(async () => {
            await result.current.save(async () => { s.server = 'on'; return { ok: true }; }, () => false).catch(() => undefined);
        });
        expect(s.shown).toBe('off');
        expect(s.reads).toBe(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(MAIN_FOLLOW_MS); });
        expect(s.reads).toBe(2);
        expect(s.shown).toBe('on');
    });

    it('now() rejecting still rethrows to its caller, and the follow fires later', async () => {
        const { s, readOnce, landings } = makeMain();
        const { result } = renderHook(() => useMainFollow(readOnce, { current: landings }));
        s.fail = 1;
        s.server = 'on';
        let thrown: unknown = null;
        await act(async () => { await result.current.now().catch((e: unknown) => { thrown = e; }); });
        expect((thrown as Error | null)?.message).toBe('main failed');
        await act(async () => { await vi.advanceTimersByTimeAsync(MAIN_FOLLOW_MAX_MS); });
        expect(s.shown).toBe('on');
    });

    it('a read that lands nothing (it never draws) leaves the follow owed too', async () => {
        const { s, readOnce, landings } = makeMain();
        const silent = vi.fn(async () => { s.begun += 1; });
        const { result } = renderHook(() => useMainFollow(silent, { current: landings }));
        s.server = 'on';
        await act(async () => { await result.current.now(); });
        expect(s.shown).toBe('off');
        await act(async () => { await vi.advanceTimersByTimeAsync(MAIN_FOLLOW_MS); });
        expect(s.reads).toBe(1);
        expect(s.shown).toBe('on');
    });

    it('a now() that lands pays the follow: nothing more is read', async () => {
        const { s, readOnce, landings } = makeMain();
        const { result } = renderHook(() => useMainFollow(readOnce, { current: landings }));
        act(() => { result.current.soon(); });
        await act(async () => { await result.current.now(); });
        expect(s.reads).toBe(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(MAIN_FOLLOW_MAX_MS); });
        expect(s.reads).toBe(1);
    });
});
