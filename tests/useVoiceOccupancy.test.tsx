import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useVoiceOccupancy } from '../hooks/useVoiceOccupancy';
import { parseStarCommsStatusRead, STAR_COMMS_POLL_MS } from '../lib/occupancy';

/** The hook's interval and live threshold are the caller's; these tests use Star Comms' interval and a threshold of their own. */
const POLL_MS = STAR_COMMS_POLL_MS;
const STALE_MS = 3 * POLL_MS;

// =============================================================================
// hooks/useVoiceOccupancy.ts on its own — the guards a view's disabled button would otherwise hide
// =============================================================================
//   - refresh() while a request is in flight never overlaps it: it asks again the moment that
//     request settles (once, however often it was asked), then the interval resumes;
//   - once our own call has failed, the next valid answer replaces the failure whatever its
//     stamp; while an answer is on screen an older-stamped one is still dropped;
//   - unmounting leaves no timer and no listener behind, and asks nothing more;
//   - a request that settles while the tab is hidden schedules nothing until the tab is visible;
//   - disabled ⇒ `hidden`, no request; disabling mid-request drops its late answer, and
//     enabling again starts clean (nothing read before is shown);
//   - 401/403 stops the loop for good, refresh() included.

const liveRead = () => ({ configured: true, source: 'live', asOf: new Date().toISOString(), operationOpen: true, nets: [] });
const stamped = (ms: number, occupancy = 0) => ({
    configured: true, source: 'live', asOf: new Date(ms).toISOString(), operationOpen: true,
    nets: occupancy ? [{ uid: 'net-1', name: 'Command', occupancy }] : [],
});
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

function deferred<T>() {
    let resolve: (v: T) => void = () => undefined;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

const rpc = vi.fn<(action: string, payload: Record<string, never>) => Promise<unknown>>();
const usePoll = (enabled: boolean, pauseWhenHidden = false) => useVoiceOccupancy({
    action: 'starcomms:status', rpc, parse: parseStarCommsStatusRead, carrier: 'starcomms',
    intervalMs: POLL_MS, staleAfterMs: STALE_MS, enabled, pauseWhenHidden,
});

beforeEach(() => {
    vi.useFakeTimers();
    rpc.mockReset();
});
afterEach(() => {
    delete (document as unknown as { visibilityState?: string }).visibilityState;
    vi.useRealTimers();
});

describe('one request at a time', () => {
    it('refresh() while a request is in flight never overlaps it, and asks again the moment it settles', async () => {
        const first = deferred<unknown>();
        rpc.mockReturnValueOnce(first.promise).mockResolvedValue(liveRead());
        const { result } = renderHook(() => usePoll(true));
        await advance(1);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(result.current.refreshing).toBe(true);
        act(() => { result.current.refresh(); result.current.refresh(); });
        // Never two at once.
        expect(rpc).toHaveBeenCalledTimes(1);
        // The in-flight answer may predate the caller's own move: ask again at once — once.
        await act(async () => { first.resolve(liveRead()); });
        expect(rpc).toHaveBeenCalledTimes(2);
        expect(result.current.view.kind).toBe('reading');
        // Then the interval resumes from that answer.
        await advance(POLL_MS - 1);
        expect(rpc).toHaveBeenCalledTimes(2);
        await advance(1);
        expect(rpc).toHaveBeenCalledTimes(3);
    });

    it('with no refresh asked, a settled request waits the interval', async () => {
        const first = deferred<unknown>();
        rpc.mockReturnValueOnce(first.promise).mockResolvedValue(liveRead());
        renderHook(() => usePoll(true));
        await advance(1);
        await act(async () => { first.resolve(liveRead()); });
        expect(rpc).toHaveBeenCalledTimes(1);
        await advance(POLL_MS);
        expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('refresh() when nothing is in flight asks at once', async () => {
        rpc.mockResolvedValue(liveRead());
        const { result } = renderHook(() => usePoll(true));
        await advance(1);
        expect(rpc).toHaveBeenCalledTimes(1);
        await act(async () => { result.current.refresh(); });
        expect(rpc).toHaveBeenCalledTimes(2);
    });
});

describe('the stamp rule', () => {
    it.each([
        ['a 502', () => Promise.reject(httpError(502)), 'rpc_failed'],
        ['an unreadable answer', () => Promise.resolve({ nets: [] }), 'rpc_unreadable'],
    ])('after %s, a valid answer replaces the failure whatever its stamp', async (_label, failing, code) => {
        const t = Date.now();
        rpc.mockResolvedValueOnce(stamped(t + 10_000, 2))
            .mockImplementationOnce(failing)
            .mockResolvedValueOnce(stamped(t + 5_000, 1))
            .mockImplementation(() => new Promise(() => {}));
        const { result } = renderHook(() => usePoll(true));
        await advance(1);
        expect(result.current.view.kind).toBe('reading');
        await advance(POLL_MS);
        expect(result.current.view).toMatchObject({ kind: 'unavailable', code });
        await advance(POLL_MS);
        // Older than the reading shown before the failure, and still MyRSI's answer: it lands.
        const v = result.current.view;
        expect(v.kind).toBe('reading');
        if (v.kind === 'reading' && v.read.configured && v.read.source === 'live') {
            expect(v.read.asOf).toBe(new Date(t + 5_000).toISOString());
            expect(v.read.nets[0]?.occupancy).toBe(1);
        }
    });

    it('after a "not set up" answer (it has no stamp), the next live answer lands whatever its stamp', async () => {
        const t = Date.now();
        rpc.mockResolvedValueOnce(stamped(t + 10_000, 2))
            .mockResolvedValueOnce({ configured: false })
            .mockResolvedValueOnce(stamped(t + 5_000, 1))
            .mockImplementation(() => new Promise(() => {}));
        const { result } = renderHook(() => usePoll(true));
        await advance(1);
        await advance(POLL_MS);
        expect(result.current.view).toEqual({ kind: 'unconfigured' });
        await advance(POLL_MS);
        const v = result.current.view;
        expect(v.kind).toBe('reading');
        if (v.kind === 'reading' && v.read.configured && v.read.source === 'live') {
            expect(v.read.asOf).toBe(new Date(t + 5_000).toISOString());
        }
    });

    it('while an answer is on screen, an older-stamped one is dropped', async () => {
        const t = Date.now();
        rpc.mockResolvedValueOnce(stamped(t + 10_000, 2))
            .mockResolvedValueOnce(stamped(t + 5_000, 1))
            .mockImplementation(() => new Promise(() => {}));
        const { result } = renderHook(() => usePoll(true));
        await advance(1);
        await advance(POLL_MS);
        expect(rpc).toHaveBeenCalledTimes(2);
        const v = result.current.view;
        expect(v.kind).toBe('reading');
        if (v.kind === 'reading' && v.read.configured && v.read.source === 'live') {
            expect(v.read.asOf).toBe(new Date(t + 10_000).toISOString());
        }
    });
});

describe('unmount', () => {
    it('mid-request: no timer is left, and the late answer schedules nothing', async () => {
        const first = deferred<unknown>();
        rpc.mockReturnValueOnce(first.promise).mockResolvedValue(liveRead());
        const { unmount } = renderHook(() => usePoll(true));
        await advance(1);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
        await act(async () => { first.resolve(liveRead()); });
        expect(vi.getTimerCount()).toBe(0);
        await advance(60_000);
        expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('between polls: the next poll and the stale-boundary wake are both cleared', async () => {
        rpc.mockResolvedValue(liveRead());
        const { unmount } = renderHook(() => usePoll(true));
        await advance(1);
        expect(vi.getTimerCount()).toBe(2);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
        await advance(60_000);
        expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('a visibility change after unmount asks nothing and starts no timer', async () => {
        rpc.mockResolvedValue(liveRead());
        const { unmount } = renderHook(() => usePoll(true, true));
        await advance(1);
        unmount();
        setVisibility('hidden');
        setVisibility('visible');
        await advance(60_000);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('the hidden tab', () => {
    it('a request that settles while hidden schedules nothing until the tab is visible again', async () => {
        const first = deferred<unknown>();
        rpc.mockReturnValueOnce(first.promise).mockResolvedValue(liveRead());
        renderHook(() => usePoll(true, true));
        await advance(1);
        setVisibility('hidden');
        await act(async () => { first.resolve(liveRead()); });
        await advance(60_000);
        expect(rpc).toHaveBeenCalledTimes(1);
        setVisibility('visible');
        await advance(1);
        expect(rpc).toHaveBeenCalledTimes(2);
    });
});

describe('enabled', () => {
    it('disabled ⇒ hidden and no request', async () => {
        const { result } = renderHook(() => usePoll(false));
        await advance(60_000);
        expect(rpc).not.toHaveBeenCalled();
        expect(result.current.view).toEqual({ kind: 'hidden' });
    });

    it('disabling mid-request drops its late answer; enabling again starts clean', async () => {
        const first = deferred<unknown>();
        rpc.mockReturnValueOnce(first.promise).mockImplementation(() => new Promise(() => {}));
        const { result, rerender } = renderHook(({ on }) => usePoll(on), { initialProps: { on: true } });
        await advance(1);
        rerender({ on: false });
        await act(async () => { first.resolve(liveRead()); });
        rerender({ on: true });
        expect(result.current.view).toEqual({ kind: 'loading' });
        await advance(1);
        expect(result.current.view).toEqual({ kind: 'loading' });
    });

    it('a reading shown before a disable is not shown after re-enabling', async () => {
        rpc.mockResolvedValueOnce(liveRead()).mockImplementation(() => new Promise(() => {}));
        const { result, rerender } = renderHook(({ on }) => usePoll(on), { initialProps: { on: true } });
        await advance(1);
        expect(result.current.view.kind).toBe('reading');
        rerender({ on: false });
        expect(result.current.view).toEqual({ kind: 'hidden' });
        rerender({ on: true });
        expect(result.current.view).toEqual({ kind: 'loading' });
    });
});

describe('a refusal is final', () => {
    it('403 ⇒ hidden; refresh() and the clock ask nothing more', async () => {
        rpc.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));
        const { result } = renderHook(() => usePoll(true));
        await advance(1);
        expect(result.current.view).toEqual({ kind: 'hidden' });
        act(() => { result.current.refresh(); });
        await advance(60_000);
        expect(rpc).toHaveBeenCalledTimes(1);
    });
});
