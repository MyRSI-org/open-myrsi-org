import { describe, it, expect } from 'vitest';
import { formatCountdown, formatRelativeTime } from '../lib/time';

// The ban screen needs a seconds-granular countdown. formatRelativeTime cannot
// do it — it collapses everything under 45 seconds to "just now", which is
// exactly the stretch a countdown exists to show. These pin the new formatter's
// behaviour and the reason it had to exist.

const T0 = Date.UTC(2026, 7, 2, 12, 0, 0);
const at = (ms: number) => new Date(T0 + ms).toISOString();

describe('formatCountdown', () => {
    it('drops the days field until there is a day to show', () => {
        expect(formatCountdown(at(57_000), T0)).toBe('00:57');
        expect(formatCountdown(at(13 * 60_000 + 57_000), T0)).toBe('13:57');
        expect(formatCountdown(at(4 * 3_600_000 + 13 * 60_000 + 57_000), T0)).toBe('04:13:57');
        expect(formatCountdown(at(2 * 86_400_000 + 4 * 3_600_000 + 13 * 60_000 + 57_000), T0)).toBe('2d 04:13:57');
    });

    it('counts the final seconds instead of rounding them away', () => {
        // The exact window formatRelativeTime erases.
        expect(formatCountdown(at(1_000), T0)).toBe('00:01');
        expect(formatRelativeTime(at(1_000))).not.toBe('00:01');
    });

    // null is the "expired" signal the view branches on — it must not render 00:00.
    it('returns null once the target has passed, and exactly at it', () => {
        expect(formatCountdown(at(0), T0)).toBeNull();
        expect(formatCountdown(at(-1), T0)).toBeNull();
        expect(formatCountdown(at(-86_400_000), T0)).toBeNull();
    });

    // A permanent ban has no expiry; the view renders different copy for it.
    it('returns null for an absent or unparseable target', () => {
        expect(formatCountdown(null, T0)).toBeNull();
        expect(formatCountdown(undefined, T0)).toBeNull();
        expect(formatCountdown('not a date', T0)).toBeNull();
    });

    it('accepts a Date or an epoch as well as an ISO string', () => {
        expect(formatCountdown(new Date(T0 + 90_000), T0)).toBe('01:30');
        expect(formatCountdown(T0 + 90_000, T0)).toBe('01:30');
    });

    // Pure and clock-agnostic: `now` is an argument so the caller owns the tick
    // rate, and so this never disagrees with itself mid-render.
    it('is a pure function of (target, now)', () => {
        const target = at(3_661_000);
        expect(formatCountdown(target, T0)).toBe(formatCountdown(target, T0));
        expect(formatCountdown(target, T0 + 1_000)).toBe('01:01:00');
    });
});
