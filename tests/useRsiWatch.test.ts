// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RsiCheckResult } from '../services/apiService';
import {
    RSI_WATCH_CODE_ABSENT_AFTER_ATTEMPTS, RSI_WATCH_INTERVAL_MS, RSI_WATCH_SLOW_AFTER_ATTEMPTS, RSI_WATCH_SLOW_INTERVAL_MS,
    RSI_WATCH_THROTTLE_BACKOFF_MS, RSI_WATCH_UNREACHABLE_INTERVAL_MS, throttleOf, useRsiWatch,
} from '../hooks/useRsiWatch';

// =============================================================================
// The watcher behind VERIFY under fake timers: the 8 s cadence, the 30 s unreachable cadence,
// the 20 s slow cadence after 40 attempts, a `throttled` reply rescheduling at the gate's word,
// a THROWN 429 taking that same path (no attempt, no error, a back-off — the IP limiter's word
// for a venue of members behind one address), one look in flight at a time, `found` stopping the
// loop and running the commit ONCE (a failed commit resumes the watching), code_absent held as
// WATCHING until the threshold, a foreground tab looking at once, and every timer gone on
// disable/unmount.
// =============================================================================

const T0 = 1_800_000_000_000;

const found: RsiCheckResult = { status: 'found', checkedAt: 'x' };
const absent: RsiCheckResult = { status: 'code_absent', checkedAt: 'x' };
const notFound: RsiCheckResult = { status: 'handle_not_found', checkedAt: 'x' };
const unreachable: RsiCheckResult = { status: 'rsi_unreachable', reason: 'timeout', checkedAt: 'x' };

/** Run the 0 ms kick-off tick (reset + first look) and let the probe's promise settle. */
const kick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
});
afterEach(() => {
    vi.useRealTimers();
});

describe('useRsiWatch — cadence', () => {
    it('looks once on enable, then every 8 s while the code is absent', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const onFound = vi.fn<() => Promise<void>>().mockResolvedValue();
        const { result } = renderHook(() => useRsiWatch({ check, onFound, enabled: true }));
        expect(result.current.phase).toBe('watching');
        expect(check).not.toHaveBeenCalled();

        await kick();
        expect(check).toHaveBeenCalledTimes(1);
        expect(result.current.attempt).toBe(1);
        expect(result.current.lastCheckedAt).toBe(T0);
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_INTERVAL_MS);

        await advance(RSI_WATCH_INTERVAL_MS - 1);
        expect(check).toHaveBeenCalledTimes(1);
        await advance(1);
        expect(check).toHaveBeenCalledTimes(2);
        expect(result.current.attempt).toBe(2);
        expect(RSI_WATCH_INTERVAL_MS).toBe(8_000);
    });

    it('holds WATCHING through the early code_absent looks and escalates to code_absent at the threshold', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        for (let i = 1; i < RSI_WATCH_CODE_ABSENT_AFTER_ATTEMPTS; i += 1) {
            expect(result.current.phase).toBe('watching');
            await advance(RSI_WATCH_INTERVAL_MS);
        }
        expect(result.current.attempt).toBe(RSI_WATCH_CODE_ABSENT_AFTER_ATTEMPTS);
        expect(result.current.phase).toBe('code_absent');
        expect(result.current.lastReachedAt).toBe(T0 + (RSI_WATCH_CODE_ABSENT_AFTER_ATTEMPTS - 1) * RSI_WATCH_INTERVAL_MS);
    });

    it('a code_absent threshold of 1 surfaces the state on the first look', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true, codeAbsentAfterAttempts: 1 }));
        await kick();
        expect(result.current.phase).toBe('code_absent');
    });

    it('handle_not_found surfaces at once and keeps the normal cadence', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(notFound);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(result.current.phase).toBe('handle_not_found');
        expect(result.current.lastReachedAt).toBe(T0);
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_INTERVAL_MS);
    });

    it('rsi_unreachable surfaces at once and slows to 30 s; a later answer restores 8 s', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValueOnce(unreachable).mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(result.current.phase).toBe('rsi_unreachable');
        expect(result.current.lastReachedAt).toBeNull();
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_UNREACHABLE_INTERVAL_MS);
        expect(RSI_WATCH_UNREACHABLE_INTERVAL_MS).toBe(30_000);

        await advance(RSI_WATCH_INTERVAL_MS);
        expect(check).toHaveBeenCalledTimes(1);
        await advance(RSI_WATCH_UNREACHABLE_INTERVAL_MS - RSI_WATCH_INTERVAL_MS);
        expect(check).toHaveBeenCalledTimes(2);
        expect(result.current.phase).toBe('watching');
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_UNREACHABLE_INTERVAL_MS + RSI_WATCH_INTERVAL_MS);
    });

    it('after 40 attempts the cadence becomes 20 s', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        for (let i = 1; i < RSI_WATCH_SLOW_AFTER_ATTEMPTS; i += 1) await advance(RSI_WATCH_INTERVAL_MS);
        expect(result.current.attempt).toBe(RSI_WATCH_SLOW_AFTER_ATTEMPTS);
        expect(result.current.nextAt).toBe(result.current.lastCheckedAt as number + RSI_WATCH_SLOW_INTERVAL_MS);
        expect(RSI_WATCH_SLOW_INTERVAL_MS).toBe(20_000);
    });

    it('a throttled reply is not an attempt and reschedules at the gate’s retryAfterMs (floor 1 s)', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>()
            .mockResolvedValueOnce({ status: 'throttled', retryAfterMs: 3_500 })
            .mockResolvedValueOnce({ status: 'throttled', retryAfterMs: 10 })
            .mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(result.current.attempt).toBe(0);
        expect(result.current.nextAt).toBe(T0 + 3_500);
        await advance(3_500);
        expect(check).toHaveBeenCalledTimes(2);
        expect(result.current.attempt).toBe(0);
        expect(result.current.nextAt).toBe(T0 + 3_500 + 1_000);
        await advance(1_000);
        expect(check).toHaveBeenCalledTimes(3);
        expect(result.current.attempt).toBe(1);
    });

    it('a THROWN 429 is a throttle, not a failure: no attempt, no error, no lastCheckedAt; rescheduled at the 15 s back-off', async () => {
        // The Express/dispatcher limiter's refusal as publicAction throws it: the message + status.
        const limited = Object.assign(new Error('Too many authentication attempts. Please wait a minute and try again.'), { status: 429 });
        const check = vi.fn<() => Promise<RsiCheckResult>>()
            .mockRejectedValueOnce(limited)
            .mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(result.current.attempt).toBe(0);
        expect(result.current.error).toBeNull();
        expect(result.current.lastCheckedAt).toBeNull();
        expect(result.current.phase).toBe('watching');
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_THROTTLE_BACKOFF_MS);
        expect(RSI_WATCH_THROTTLE_BACKOFF_MS).toBe(15_000);
        // Not the 8 s cadence: the bucket needs the room.
        await advance(RSI_WATCH_INTERVAL_MS);
        expect(check).toHaveBeenCalledTimes(1);
        await advance(RSI_WATCH_THROTTLE_BACKOFF_MS - RSI_WATCH_INTERVAL_MS);
        expect(check).toHaveBeenCalledTimes(2);
        expect(result.current.attempt).toBe(1);
        expect(result.current.error).toBeNull();
    });

    it('a 429 that names its own retryAfterMs is honoured (floor 1 s), and a bare retryAfterMs on any throw is a throttle too', async () => {
        const named = Object.assign(new Error('Too many'), { status: 429, retryAfterMs: 3_000 });
        const tight = Object.assign(new Error('Too many'), { status: 429, retryAfterMs: 10 });
        const gateWord = Object.assign(new Error('Not yet'), { retryAfterMs: 2_500 });
        const check = vi.fn<() => Promise<RsiCheckResult>>()
            .mockRejectedValueOnce(named)
            .mockRejectedValueOnce(tight)
            .mockRejectedValueOnce(gateWord)
            .mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(result.current.nextAt).toBe(T0 + 3_000);
        await advance(3_000);
        expect(check).toHaveBeenCalledTimes(2);
        expect(result.current.nextAt).toBe(T0 + 3_000 + 1_000);
        await advance(1_000);
        expect(check).toHaveBeenCalledTimes(3);
        expect(result.current.nextAt).toBe(T0 + 4_000 + 2_500);
        expect(result.current.attempt).toBe(0);
        expect(result.current.error).toBeNull();
        await advance(2_500);
        expect(check).toHaveBeenCalledTimes(4);
        expect(result.current.attempt).toBe(1);
    });

    it('throttleOf: a 429 (with or without its own wait) and a retryAfterMs are throttles; a 403, a 502 and a plain Error are not', () => {
        expect(throttleOf(Object.assign(new Error('x'), { status: 429 }))).toEqual({ retryAfterMs: RSI_WATCH_THROTTLE_BACKOFF_MS });
        expect(throttleOf(Object.assign(new Error('x'), { status: 429, retryAfterMs: 4_000 }))).toEqual({ retryAfterMs: 4_000 });
        expect(throttleOf(Object.assign(new Error('x'), { retryAfterMs: 700 }))).toEqual({ retryAfterMs: 700 });
        expect(throttleOf(Object.assign(new Error('x'), { status: 429, retryAfterMs: Number.NaN }))).toEqual({ retryAfterMs: RSI_WATCH_THROTTLE_BACKOFF_MS });
        expect(throttleOf(Object.assign(new Error('x'), { status: 403 }))).toBeNull();
        expect(throttleOf(Object.assign(new Error('x'), { status: 502 }))).toBeNull();
        expect(throttleOf(new Error('x'))).toBeNull();
        expect(throttleOf(null)).toBeNull();
        expect(throttleOf('429')).toBeNull();
    });
});

describe('useRsiWatch — serialisation and the commit', () => {
    it('never has two looks in flight: checkNow during a slow look is ignored', async () => {
        let resolveFirst: (r: RsiCheckResult) => void = () => {};
        const check = vi.fn<() => Promise<RsiCheckResult>>()
            .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
            .mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(check).toHaveBeenCalledTimes(1);
        expect(result.current.checking).toBe(true);
        act(() => { result.current.checkNow(); result.current.checkNow(); });
        expect(check).toHaveBeenCalledTimes(1);
        // The interval passing while the look is in flight does not start another either.
        await advance(RSI_WATCH_INTERVAL_MS * 2);
        expect(check).toHaveBeenCalledTimes(1);
        await act(async () => { resolveFirst(absent); await vi.advanceTimersByTimeAsync(0); });
        expect(result.current.checking).toBe(false);
        expect(result.current.attempt).toBe(1);
    });

    it('checkNow between ticks looks at once and re-arms the cadence from that look', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        await advance(3_000);
        await act(async () => { result.current.checkNow(); await vi.advanceTimersByTimeAsync(0); });
        expect(check).toHaveBeenCalledTimes(2);
        expect(result.current.nextAt).toBe(T0 + 3_000 + RSI_WATCH_INTERVAL_MS);
    });

    it('found stops the loop and awaits onFound exactly once', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(found);
        const onFound = vi.fn<() => Promise<void>>().mockResolvedValue();
        const { result } = renderHook(() => useRsiWatch({ check, onFound, enabled: true }));
        await kick();
        expect(result.current.phase).toBe('found');
        expect(result.current.nextAt).toBeNull();
        expect(onFound).toHaveBeenCalledTimes(1);
        await advance(RSI_WATCH_INTERVAL_MS * 5);
        expect(check).toHaveBeenCalledTimes(1);
        expect(onFound).toHaveBeenCalledTimes(1);
        act(() => { result.current.checkNow(); });
        await advance(0);
        expect(check).toHaveBeenCalledTimes(1);
    });

    it('a failed onFound shows its message and RESUMES watching; the next found tries again', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(found);
        const onFound = vi.fn<() => Promise<void>>()
            .mockRejectedValueOnce(new Error('Verification failed. Ensure the code is saved in your RSI bio and try again.'))
            .mockResolvedValue();
        const { result } = renderHook(() => useRsiWatch({ check, onFound, enabled: true }));
        await kick();
        expect(result.current.phase).toBe('watching');
        expect(result.current.error).toMatch(/Verification failed/);
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_INTERVAL_MS);
        await advance(RSI_WATCH_INTERVAL_MS);
        expect(onFound).toHaveBeenCalledTimes(2);
        expect(result.current.phase).toBe('found');
        expect(result.current.error).toBeNull();
    });

    it('a probe that throws keeps watching and shows the message; the next answer clears it', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>()
            .mockRejectedValueOnce(new Error('RPC action auth:check_rsi failed (HTTP 502)'))
            .mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        expect(result.current.error).toMatch(/502/);
        expect(result.current.attempt).toBe(1);
        expect(result.current.nextAt).toBe(T0 + RSI_WATCH_INTERVAL_MS);
        await advance(RSI_WATCH_INTERVAL_MS);
        expect(result.current.error).toBeNull();
    });
});

describe('useRsiWatch — lifecycle', () => {
    it('a foreground tab looks at once (visibilitychange → visible)', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        await advance(2_000);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(check).toHaveBeenCalledTimes(2);
    });

    it('A hidden tab takes no look and schedules none; shown, it looks at once and the cadence resumes', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { result } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        const show = (state: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
        try {
            show('hidden');
            await advance(RSI_WATCH_INTERVAL_MS * 10);
            // Was one look each 8 s while hidden (450 then 180 an hour): now none, and no timer left running.
            expect(check).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
            expect(result.current.nextAt).toBeNull();
            show('visible');
            await act(async () => {
                document.dispatchEvent(new Event('visibilitychange'));
                await vi.advanceTimersByTimeAsync(0);
            });
            expect(check).toHaveBeenCalledTimes(2);
            await advance(RSI_WATCH_INTERVAL_MS);
            expect(check).toHaveBeenCalledTimes(3);
        } finally {
            show('visible');
        }
    });

    it('disabled = idle, no looks, no timers; disabling mid-flight discards the answer', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const onFound = vi.fn<() => Promise<void>>().mockResolvedValue();
        const { result, rerender } = renderHook(({ enabled }: { enabled: boolean }) => useRsiWatch({ check, onFound, enabled }), { initialProps: { enabled: false } });
        expect(result.current.phase).toBe('idle');
        await advance(RSI_WATCH_INTERVAL_MS * 3);
        expect(check).not.toHaveBeenCalled();

        rerender({ enabled: true });
        await kick();
        expect(check).toHaveBeenCalledTimes(1);
        rerender({ enabled: false });
        expect(result.current.phase).toBe('idle');
        await advance(RSI_WATCH_INTERVAL_MS * 3);
        expect(check).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('re-enabling resets the attempt count and looks again', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { result, rerender } = renderHook(({ enabled }: { enabled: boolean }) => useRsiWatch({ check, onFound: async () => {}, enabled }), { initialProps: { enabled: true } });
        await kick();
        await advance(RSI_WATCH_INTERVAL_MS);
        expect(result.current.attempt).toBe(2);
        rerender({ enabled: false });
        rerender({ enabled: true });
        await kick();
        expect(result.current.attempt).toBe(1);
        expect(check).toHaveBeenCalledTimes(3);
    });

    it('unmount clears every timer and the visibility listener', async () => {
        const check = vi.fn<() => Promise<RsiCheckResult>>().mockResolvedValue(absent);
        const { unmount } = renderHook(() => useRsiWatch({ check, onFound: async () => {}, enabled: true }));
        await kick();
        unmount();
        expect(vi.getTimerCount()).toBe(0);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        await advance(RSI_WATCH_INTERVAL_MS * 2);
        expect(check).toHaveBeenCalledTimes(1);
    });
});
