import { vi } from 'vitest';

/**
 * The landing's timer rule, made countable: the page runs exactly one timer, the hero carousel's, one timeout pending at a
 * time, and no interval or animation frame at all. This fakes the timer families (nothing fires unless a test advances the
 * clock) and watches them, so a test can say which LONG timeouts (500 ms or more, a step anyone would see) are still pending,
 * and at what length. Short timeouts (a focus hand-off, a zero-delay defer) are a frame's bookkeeping, not a clock, and are
 * left to their own tests.
 *
 * A pending timeout is one set and never cleared. The carousel clears its timeout whenever its step changes, the step its
 * own timeout just made included, so a timeout that has run is counted as cleared too.
 */
export function watchLandingTimers() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const interval = vi.spyOn(globalThis, 'setInterval');
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame');

    const longCalls = () => timeout.mock.calls
        .map(([, ms], i) => ({ ms, id: timeout.mock.results[i]?.value as unknown }))
        .filter((c): c is { ms: number; id: unknown } => typeof c.ms === 'number' && c.ms >= 500);
    /** The lengths of the long timeouts set and not cleared, in the order they were set. */
    const longPending = () => {
        const gone = new Set(clear.mock.calls.map(([id]) => id as unknown));
        return longCalls().filter((c) => !gone.has(c.id)).map((c) => c.ms);
    };
    return { timeout, interval, frame, longCalls, longPending };
}
