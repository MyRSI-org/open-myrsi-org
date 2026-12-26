// Foundation 03 — the pure duty state machine (lib/duty.ts). The server and every client
// surface call these and never re-derive a state from a timestamp themselves, so this is
// where the words are pinned.

import { describe, it, expect } from 'vitest';
import {
    DEFAULT_SHIFT_MS,
    LAPSED_VISIBLE_MS,
    EXPIRING_WITHIN_MS,
    dutyModeOf,
    dutyTimeoutMinutesOf,
    isLive,
    isLapsedVisible,
    shiftState,
    wireShiftState,
    isWireLive,
    isExpiring,
    presenceBucket,
    shiftEndsAt,
    capabilityOptions,
    boundShiftText,
    CAPABILITY_MAX,
} from '../lib/duty';

const NOW = Date.parse('2026-09-20T20:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe('dutyModeOf — a missing key is availability, on purpose', () => {
    it('reads the four modes, and everything else as availability', () => {
        expect(dutyModeOf({ dutyMode: 'off' })).toBe('off');
        expect(dutyModeOf({ dutyMode: 'availability' })).toBe('availability');
        expect(dutyModeOf({ dutyMode: 'elements' })).toBe('elements');
        expect(dutyModeOf({ dutyMode: 'watches' })).toBe('watches');
        expect(dutyModeOf({})).toBe('availability');
        expect(dutyModeOf(null)).toBe('availability');
        expect(dutyModeOf({ dutyMode: 'crews' })).toBe('availability');
        expect(dutyModeOf({ dutyMode: 'Watches' })).toBe('availability');
        expect(dutyModeOf({ dutyMode: 42 })).toBe('availability');
    });
});

describe('dutyTimeoutMinutesOf — the inactivity threshold, clamped', () => {
    it('defaults to 30 and clamps to [5, 720]', () => {
        expect(dutyTimeoutMinutesOf({})).toBe(30);
        expect(dutyTimeoutMinutesOf({ dutyTimeoutMinutes: 45 })).toBe(45);
        expect(dutyTimeoutMinutesOf({ dutyTimeoutMinutes: 1 })).toBe(5);
        expect(dutyTimeoutMinutesOf({ dutyTimeoutMinutes: 5000 })).toBe(720);
        expect(dutyTimeoutMinutesOf({ dutyTimeoutMinutes: Number.NaN })).toBe(30);
        expect(dutyTimeoutMinutesOf({ dutyTimeoutMinutes: '30' })).toBe(30);
    });
});

describe('isLive / shiftState — the row words', () => {
    it('a row with no end and a future clock is live: available, or tasked when on a job', () => {
        const row = { endsAt: at(2 * 60 * MIN), endedAt: null };
        expect(isLive(row, NOW)).toBe(true);
        expect(shiftState(row, NOW, false)).toBe('available');
        expect(shiftState(row, NOW, true)).toBe('tasked');
    });

    it('The clock passing makes it lapsed', () => {
        const row = { endsAt: at(-1 * MIN), endedAt: null };
        expect(isLive(row, NOW)).toBe(false);
        expect(shiftState(row, NOW, false)).toBe('lapsed');
        // tasked does not rescue a lapsed row: the seat holds, the shift does not.
        expect(shiftState(row, NOW, true)).toBe('lapsed');
    });

    it('the instant of ends_at is not live (now < ends_at, strictly)', () => {
        const row = { endsAt: at(0), endedAt: null };
        expect(isLive(row, NOW)).toBe(false);
        expect(shiftState(row, NOW, false)).toBe('lapsed');
    });

    it('a sweep-recorded expiry stays lapsed for the visibility window, then is history', () => {
        const justExpired = { endsAt: at(-10 * MIN), endedAt: at(-9 * MIN), endedReason: 'expired' };
        expect(shiftState(justExpired, NOW, false)).toBe('lapsed');
        const old = { endsAt: at(-3 * 60 * MIN), endedAt: at(-(LAPSED_VISIBLE_MS + MIN)), endedReason: 'expired' };
        expect(isLapsedVisible(old, NOW)).toBe(false);
        expect(shiftState(old, NOW, false)).toBeNull();
    });

    it('a row a person ended is never lapsed — somebody decided', () => {
        const off = { endsAt: at(60 * MIN), endedAt: at(-1 * MIN), endedReason: 'off' };
        const cleared = { endsAt: at(60 * MIN), endedAt: at(-1 * MIN), endedReason: 'cleared' };
        expect(shiftState(off, NOW, false)).toBeNull();
        expect(shiftState(cleared, NOW, false)).toBeNull();
        expect(isLive(off, NOW)).toBe(false);
    });

    it('an unreadable clock is not live (fails closed) and is not lapsed either', () => {
        const row = { endsAt: 'not a date', endedAt: null };
        expect(isLive(row, NOW)).toBe(false);
        expect(shiftState(row, NOW, false)).toBeNull();
    });
});

describe('wireShiftState / isWireLive — the client applies its own clock', () => {
    it('a live wire row whose clock has since run out reads lapsed before any refetch', () => {
        expect(wireShiftState({ state: 'available', endsAt: at(5 * MIN) }, NOW)).toBe('available');
        expect(wireShiftState({ state: 'tasked', endsAt: at(5 * MIN) }, NOW)).toBe('tasked');
        expect(wireShiftState({ state: 'available', endsAt: at(-1) }, NOW)).toBe('lapsed');
        expect(wireShiftState({ state: 'tasked', endsAt: at(0) }, NOW)).toBe('lapsed');
        expect(wireShiftState({ state: 'lapsed', endsAt: at(5 * MIN) }, NOW)).toBe('lapsed');
    });

    it('isWireLive is the roster question: available or tasked, and not past the clock; nothing is not live', () => {
        expect(isWireLive({ state: 'available', endsAt: at(MIN) }, NOW)).toBe(true);
        expect(isWireLive({ state: 'tasked', endsAt: at(MIN) }, NOW)).toBe(true);
        expect(isWireLive({ state: 'available', endsAt: at(-MIN) }, NOW)).toBe(false);
        expect(isWireLive({ state: 'lapsed', endsAt: at(-MIN) }, NOW)).toBe(false);
        expect(isWireLive(null, NOW)).toBe(false);
        expect(isWireLive(undefined, NOW)).toBe(false);
    });
});

describe('isExpiring — the moment duty OFFERS a top-up', () => {
    it('is true inside the last 15 minutes of a live row and false outside it or once lapsed', () => {
        expect(isExpiring({ endsAt: at(EXPIRING_WITHIN_MS), endedAt: null }, NOW)).toBe(true);
        expect(isExpiring({ endsAt: at(EXPIRING_WITHIN_MS + MIN), endedAt: null }, NOW)).toBe(false);
        expect(isExpiring({ endsAt: at(-MIN), endedAt: null }, NOW)).toBe(false);
    });
});

describe('presenceBucket — the coarse heartbeat word, never a timestamp', () => {
    it('is fresh inside the threshold, quiet at or beyond it, quiet with no heartbeat at all', () => {
        expect(presenceBucket(at(-29 * MIN), 30, NOW, false)).toBe('fresh');
        expect(presenceBucket(at(-30 * MIN), 30, NOW, false)).toBe('quiet');
        expect(presenceBucket(at(-31 * MIN), 30, NOW, false)).toBe('quiet');
        // The pre-v16 ghost: a NULL last_active_at was never matched by the old sweep.
        expect(presenceBucket(null, 30, NOW, false)).toBe('quiet');
        expect(presenceBucket(undefined, 30, NOW, false)).toBe('quiet');
        expect(presenceBucket('garbage', 30, NOW, false)).toBe('quiet');
    });

    it('is suppressed while tasked — a member on a job is not nagged', () => {
        expect(presenceBucket(at(-90 * MIN), 30, NOW, true)).toBe('fresh');
        expect(presenceBucket(null, 30, NOW, true)).toBe('fresh');
    });
});

describe('shiftEndsAt — three hours, fixed', () => {
    it('is now + DEFAULT_SHIFT_MS', () => {
        expect(shiftEndsAt(NOW).toISOString()).toBe(at(DEFAULT_SHIFT_MS));
        expect(DEFAULT_SHIFT_MS).toBe(3 * 60 * 60 * 1000);
    });
});

describe('capabilityOptions — the org\'s own words (canvas 10a)', () => {
    it('prefers active service types, falls back to specialisations, else nothing', () => {
        expect(capabilityOptions(
            [{ name: 'Medical evac', isActive: true }, { name: 'Escort', isActive: false }, { name: ' Salvage ' }],
            [{ name: 'Pilot' }],
        )).toEqual(['Medical evac', 'Salvage']);
        expect(capabilityOptions([{ name: 'Escort', isActive: false }], [{ name: 'Pilot' }, { name: 'pilot' }])).toEqual(['Pilot']);
        expect(capabilityOptions([], [])).toEqual([]);
        expect(capabilityOptions(null, undefined)).toEqual([]);
    });
});

describe('boundShiftText — what the member typed, trimmed and bounded', () => {
    it('returns null for blank, trims, collapses line breaks, and refuses over-length', () => {
        expect(boundShiftText(undefined, CAPABILITY_MAX, 'capability')).toBeNull();
        expect(boundShiftText('   ', CAPABILITY_MAX, 'capability')).toBeNull();
        expect(boundShiftText('  Daymar \n canyon ', CAPABILITY_MAX, 'capability')).toBe('Daymar canyon');
        expect(() => boundShiftText('x'.repeat(CAPABILITY_MAX + 1), CAPABILITY_MAX, 'capability')).toThrow(/longer than 80/);
        expect(() => boundShiftText(12, CAPABILITY_MAX, 'capability')).toThrow(/must be text/);
    });
});
