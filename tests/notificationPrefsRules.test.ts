import { describe, it, expect } from 'vitest';
import {
    CATEGORY_DEFAULTS, MUTABLE_CATEGORIES, effectivePush, inQuietHours, quietWindowEndsAt,
} from '../lib/notificationPrefs';

// =============================================================================
// lib/notificationPrefs.ts: the defaults, what an unset switch reads as, and quiet hours on the member's wall clock
// =============================================================================
// Quiet hours are two minutes after local midnight (040). Every case below names the instant in UTC and what the member's
// clock reads then; the 2026 daylight-saving changes were read from Intl (Sydney 4 Oct 02:00 to 03:00 and 5 Apr 03:00 to
// 02:00; London 29 Mar 01:00 to 02:00 and 25 Oct 02:00 to 01:00).

const at = (iso: string): number => Date.parse(iso);
const hm = (h: number, m = 0): number => h * 60 + m;
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

describe("the defaults are 29f's", () => {
    it('push on for work, about me, operations and duty; off for org business and trade; Discord off everywhere', () => {
        expect(CATEGORY_DEFAULTS).toEqual({
            work: { push: true, discord: false },
            about_me: { push: true, discord: false },
            ops_duty: { push: true, discord: false },
            org_business: { push: false, discord: false },
            trade: { push: false, discord: false },
        });
        expect(Object.keys(CATEGORY_DEFAULTS)).toEqual([...MUTABLE_CATEGORIES]);
    });
});

describe('effectivePush: a stored switch is the answer; NULL reads the drawn default', () => {
    it('NULL and absent read 29f: on for work, about me, operations and duty; off for org business and trade', () => {
        for (const c of MUTABLE_CATEGORIES) {
            expect(effectivePush(null, c), c).toBe(CATEGORY_DEFAULTS[c].push);
            expect(effectivePush(undefined, c), c).toBe(CATEGORY_DEFAULTS[c].push);
        }
        expect(effectivePush(null, 'work')).toBe(true);
        expect(effectivePush(null, 'org_business')).toBe(false);
        expect(effectivePush(null, 'trade')).toBe(false);
    });

    it("a stored choice is the member's, either way, for every kind", () => {
        for (const c of MUTABLE_CATEGORIES) {
            expect(effectivePush(false, c), c).toBe(false);
            expect(effectivePush(true, c), c).toBe(true);
        }
    });
});

describe('quiet hours across midnight (UTC)', () => {
    const [start, end] = [hm(22), hm(7)];

    it('inside from the start minute up to the end minute, outside from the end minute', () => {
        expect(inQuietHours(at('2026-06-01T22:00:00Z'), 'UTC', start, end)).toBe(true);
        expect(inQuietHours(at('2026-06-01T23:30:00Z'), 'UTC', start, end)).toBe(true);
        expect(inQuietHours(at('2026-06-02T00:00:00Z'), 'UTC', start, end)).toBe(true);
        expect(inQuietHours(at('2026-06-02T06:59:59Z'), 'UTC', start, end)).toBe(true);
        expect(inQuietHours(at('2026-06-02T07:00:00Z'), 'UTC', start, end)).toBe(false);
        expect(inQuietHours(at('2026-06-01T21:59:59Z'), 'UTC', start, end)).toBe(false);
        expect(inQuietHours(at('2026-06-01T12:00:00Z'), 'UTC', start, end)).toBe(false);
    });

    it('the window ends at the next end minute, the next morning; outside a window there is no end', () => {
        expect(iso(quietWindowEndsAt(at('2026-06-01T23:30:00Z'), 'UTC', start, end))).toBe('2026-06-02T07:00:00.000Z');
        expect(iso(quietWindowEndsAt(at('2026-06-02T03:10:42Z'), 'UTC', start, end))).toBe('2026-06-02T07:00:00.000Z');
        expect(quietWindowEndsAt(at('2026-06-01T12:00:00Z'), 'UTC', start, end)).toBeNull();
    });

    it('a window within one day (09:00 to 17:00) is not read across midnight', () => {
        expect(inQuietHours(at('2026-06-01T08:59:00Z'), 'UTC', hm(9), hm(17))).toBe(false);
        expect(inQuietHours(at('2026-06-01T09:00:00Z'), 'UTC', hm(9), hm(17))).toBe(true);
        expect(inQuietHours(at('2026-06-01T23:00:00Z'), 'UTC', hm(9), hm(17))).toBe(false);
        expect(iso(quietWindowEndsAt(at('2026-06-01T12:00:00Z'), 'UTC', hm(9), hm(17)))).toBe('2026-06-01T17:00:00.000Z');
    });
});

describe('a one-minute window', () => {
    it('is inside for that minute alone and ends at the next', () => {
        expect(inQuietHours(at('2026-06-01T09:59:59Z'), 'UTC', hm(10), hm(10, 1))).toBe(false);
        expect(inQuietHours(at('2026-06-01T10:00:00Z'), 'UTC', hm(10), hm(10, 1))).toBe(true);
        expect(inQuietHours(at('2026-06-01T10:00:59Z'), 'UTC', hm(10), hm(10, 1))).toBe(true);
        expect(inQuietHours(at('2026-06-01T10:01:00Z'), 'UTC', hm(10), hm(10, 1))).toBe(false);
        expect(iso(quietWindowEndsAt(at('2026-06-01T10:00:30Z'), 'UTC', hm(10), hm(10, 1)))).toBe('2026-06-01T10:01:00.000Z');
        // 23:59 to 00:00 is one minute across midnight.
        expect(inQuietHours(at('2026-06-01T23:59:30Z'), 'UTC', hm(23, 59), 0)).toBe(true);
        expect(inQuietHours(at('2026-06-02T00:00:00Z'), 'UTC', hm(23, 59), 0)).toBe(false);
        expect(iso(quietWindowEndsAt(at('2026-06-01T23:59:30Z'), 'UTC', hm(23, 59), 0))).toBe('2026-06-02T00:00:00.000Z');
    });
});

describe('Australia/Sydney: both daylight-saving changes', () => {
    const Z = 'Australia/Sydney';

    it('spring (4 Oct, 02:00 to 03:00): a 22:00 to 07:00 night is an hour shorter, ending at 07:00 AEDT', () => {
        // 2026-10-03T12:00Z is 22:00 AEST; 07:00 AEDT on 4 Oct is 2026-10-03T20:00Z.
        expect(inQuietHours(at('2026-10-03T12:00:00Z'), Z, hm(22), hm(7))).toBe(true);
        expect(iso(quietWindowEndsAt(at('2026-10-03T12:00:00Z'), Z, hm(22), hm(7)))).toBe('2026-10-03T20:00:00.000Z');
        expect(inQuietHours(at('2026-10-03T19:59:00Z'), Z, hm(22), hm(7))).toBe(true);
        expect(inQuietHours(at('2026-10-03T20:00:00Z'), Z, hm(22), hm(7))).toBe(false);
    });

    it('spring: a window whose end the clock skips (01:00 to 02:30) ends at the jump', () => {
        // 01:10 AEST is 15:10Z; at 16:00Z the clock reads 03:00 AEDT, past 02:30.
        expect(inQuietHours(at('2026-10-03T15:10:00Z'), Z, hm(1), hm(2, 30))).toBe(true);
        expect(inQuietHours(at('2026-10-03T15:59:00Z'), Z, hm(1), hm(2, 30))).toBe(true);
        expect(inQuietHours(at('2026-10-03T16:00:00Z'), Z, hm(1), hm(2, 30))).toBe(false);
        expect(iso(quietWindowEndsAt(at('2026-10-03T15:10:00Z'), Z, hm(1), hm(2, 30)))).toBe('2026-10-03T16:00:00.000Z');
    });

    it('autumn (5 Apr, 03:00 to 02:00): a 22:00 to 07:00 night is an hour longer, ending at 07:00 AEST', () => {
        // 2026-04-04T11:00Z is 22:00 AEDT; 07:00 AEST on 5 Apr is 2026-04-04T21:00Z.
        expect(inQuietHours(at('2026-04-04T11:00:00Z'), Z, hm(22), hm(7))).toBe(true);
        expect(iso(quietWindowEndsAt(at('2026-04-04T11:00:00Z'), Z, hm(22), hm(7)))).toBe('2026-04-04T21:00:00.000Z');
        expect(inQuietHours(at('2026-04-04T20:59:00Z'), Z, hm(22), hm(7))).toBe(true);
        expect(inQuietHours(at('2026-04-04T21:00:00Z'), Z, hm(22), hm(7))).toBe(false);
    });
});

describe('Europe/London: both daylight-saving changes', () => {
    const Z = 'Europe/London';

    it('spring (29 Mar, 01:00 to 02:00): a 23:00 to 07:00 night ends at 07:00 BST, an hour shorter', () => {
        expect(iso(quietWindowEndsAt(at('2026-03-28T23:00:00Z'), Z, hm(23), hm(7)))).toBe('2026-03-29T06:00:00.000Z');
        expect(inQuietHours(at('2026-03-29T05:59:00Z'), Z, hm(23), hm(7))).toBe(true);
        expect(inQuietHours(at('2026-03-29T06:00:00Z'), Z, hm(23), hm(7))).toBe(false);
    });

    it('spring: a 23 h 30 window (02:00 to 01:30) whose end the jump skips ends at the jump, never a day later', () => {
        // 02:00 GMT Saturday (02:00Z); the clock goes 00:59 GMT to 02:00 BST at 01:00Z Sunday, so 01:30 never reads.
        expect(iso(quietWindowEndsAt(at('2026-03-28T02:00:00Z'), Z, hm(2), hm(1, 30)))).toBe('2026-03-29T01:00:00.000Z');
        expect(iso(quietWindowEndsAt(at('2026-03-29T00:30:00Z'), Z, hm(2), hm(1, 30)))).toBe('2026-03-29T01:00:00.000Z');
        // The next night's window starts at the jump and ends at its own 01:30 BST (00:30Z Monday).
        expect(iso(quietWindowEndsAt(at('2026-03-29T01:00:00Z'), Z, hm(2), hm(1, 30)))).toBe('2026-03-30T00:30:00.000Z');
    });

    it('spring: a window inside the missing hour (01:15 to 01:45) is never entered that night', () => {
        for (const t of ['2026-03-29T00:59:00Z', '2026-03-29T01:00:00Z', '2026-03-29T01:20:00Z', '2026-03-29T01:50:00Z']) {
            expect(inQuietHours(at(t), Z, hm(1, 15), hm(1, 45)), t).toBe(false);
        }
    });

    it('autumn (25 Oct, 02:00 to 01:00): a 23:00 to 07:00 night ends at 07:00 GMT, an hour longer', () => {
        // 2026-10-24T22:00Z is 23:00 BST; 07:00 GMT is 07:00Z.
        expect(iso(quietWindowEndsAt(at('2026-10-24T22:00:00Z'), Z, hm(23), hm(7)))).toBe('2026-10-25T07:00:00.000Z');
        expect(inQuietHours(at('2026-10-25T06:59:00Z'), Z, hm(23), hm(7))).toBe(true);
        expect(inQuietHours(at('2026-10-25T07:00:00Z'), Z, hm(23), hm(7))).toBe(false);
    });

    it('autumn: the repeated hour runs a window in it twice, and each run ends on the wall clock', () => {
        // 00:30 to 01:30 local: 01:15 BST (00:15Z) ends at 01:30 BST (00:30Z); 01:00 GMT (01:00Z) is inside again.
        expect(iso(quietWindowEndsAt(at('2026-10-25T00:15:00Z'), Z, hm(0, 30), hm(1, 30)))).toBe('2026-10-25T00:30:00.000Z');
        expect(inQuietHours(at('2026-10-25T00:45:00Z'), Z, hm(0, 30), hm(1, 30))).toBe(false);
        expect(inQuietHours(at('2026-10-25T01:00:00Z'), Z, hm(0, 30), hm(1, 30))).toBe(true);
        expect(iso(quietWindowEndsAt(at('2026-10-25T01:00:00Z'), Z, hm(0, 30), hm(1, 30)))).toBe('2026-10-25T01:30:00.000Z');
    });

    it('autumn: a clock put back before the start (01:30 to 05:00) ends the window at the change, as inQuietHours reads it', () => {
        // 01:40 BST is 00:40Z; at 01:00Z the clock reads 01:00 GMT, before 01:30.
        expect(iso(quietWindowEndsAt(at('2026-10-25T00:40:00Z'), Z, hm(1, 30), hm(5)))).toBe('2026-10-25T01:00:00.000Z');
        expect(inQuietHours(at('2026-10-25T01:00:00Z'), Z, hm(1, 30), hm(5))).toBe(false);
    });
});

describe('a zone at +05:45 (Asia/Kathmandu)', () => {
    it('reads its own wall clock, to the quarter hour', () => {
        const Z = 'Asia/Kathmandu';
        // 16:15Z is 22:00 local; 16:14Z is 21:59; 06:00 local is 00:15Z.
        expect(inQuietHours(at('2026-06-01T16:14:00Z'), Z, hm(22), hm(6))).toBe(false);
        expect(inQuietHours(at('2026-06-01T16:15:00Z'), Z, hm(22), hm(6))).toBe(true);
        expect(iso(quietWindowEndsAt(at('2026-06-01T16:15:00Z'), Z, hm(22), hm(6)))).toBe('2026-06-02T00:15:00.000Z');
        // The same instants on UTC read otherwise: the zone is applied.
        expect(inQuietHours(at('2026-06-01T16:15:00Z'), 'UTC', hm(22), hm(6))).toBe(false);
    });
});

describe('a member with no stored zone, or one this runtime does not know, is held on UTC', () => {
    const cases: Array<string | null | undefined> = [null, undefined, '', '   ', 'Mars/Olympus', 'not a zone'];
    it.each(cases.map((z) => [String(z), z] as const))('%s', (_label, zone) => {
        expect(inQuietHours(at('2026-06-01T22:30:00Z'), zone, hm(22), hm(7))).toBe(true);
        expect(inQuietHours(at('2026-06-02T07:00:00Z'), zone, hm(22), hm(7))).toBe(false);
        expect(iso(quietWindowEndsAt(at('2026-06-01T22:30:00Z'), zone, hm(22), hm(7)))).toBe('2026-06-02T07:00:00.000Z');
    });

    it('an unknown zone does not poison a known one read after it', () => {
        expect(inQuietHours(at('2026-06-01T16:15:00Z'), 'Mars/Olympus', hm(22), hm(6))).toBe(false);
        expect(inQuietHours(at('2026-06-01T16:15:00Z'), 'Asia/Kathmandu', hm(22), hm(6))).toBe(true);
    });
});

describe('no window, or not a window 040 would store, is never quiet', () => {
    it('both NULL, a half window, equal minutes, a minute out of range, a fraction', () => {
        const now = at('2026-06-01T23:00:00Z');
        for (const [s, e] of [[null, null], [hm(22), null], [null, hm(7)], [hm(22), hm(22)], [-1, hm(7)], [hm(22), 1440], [hm(22) + 0.5, hm(7)]] as const) {
            expect(inQuietHours(now, 'UTC', s, e), `${s}-${e}`).toBe(false);
            expect(quietWindowEndsAt(now, 'UTC', s, e), `${s}-${e}`).toBeNull();
        }
        expect(inQuietHours(Number.NaN, 'UTC', hm(22), hm(7))).toBe(false);
    });
});
