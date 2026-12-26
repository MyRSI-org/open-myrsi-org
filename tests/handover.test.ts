import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOVER_MS, createHandover } from '../lib/handover';

/** lib/handover.ts: one answer read before its record is on screen, taken once, never kept past its time. */
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('an answer handed to a record', () => {
    it('is looked at as often as wanted and taken once, by its own id alone', () => {
        const h = createHandover<string>();
        const end = vi.fn();
        h.give('a', 'one', end);
        expect([h.peek('a'), h.peek('a'), h.peek('b'), h.take('b')]).toEqual(['one', 'one', null, null]);
        expect(end).not.toHaveBeenCalled();
        expect([h.take('a'), h.take('a'), h.peek('a')]).toEqual(['one', null, null]);
        expect(end).toHaveBeenCalledTimes(1);
    });

    it('is replaced by a later one, whose own time then starts', () => {
        const h = createHandover<string>();
        const first = vi.fn();
        h.give('a', 'one', first);
        vi.advanceTimersByTime(HANDOVER_MS - 1);
        h.give('b', 'two');
        expect(first).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(HANDOVER_MS - 1);
        expect([h.peek('a'), h.peek('b')]).toEqual([null, 'two']);
        vi.advanceTimersByTime(1);
        expect(h.peek('b')).toBeNull();
        expect(first).toHaveBeenCalledTimes(1);
    });

    it('is dropped by its id, and gone when its time is up', () => {
        const h = createHandover<string>();
        const end = vi.fn();
        h.give('a', 'one', end);
        h.drop('b');
        expect(h.peek('a')).toBe('one');
        h.drop('a');
        expect([h.peek('a'), end.mock.calls.length]).toEqual([null, 1]);
        h.give('c', 'three', end);
        vi.advanceTimersByTime(HANDOVER_MS);
        expect([h.take('c'), end.mock.calls.length]).toEqual([null, 2]);
    });
});
