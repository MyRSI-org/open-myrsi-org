import { describe, it, expect } from 'vitest';
import {
    SERIES_MAX_OCCURRENCES, SERIES_WORDS, isSeriesTimeZone, ruleWords, seriesLeft, seriesOccurrence, seriesOccurrences, seriesRuleOf, seriesRuleProblem,
    type SeriesRule,
} from '../lib/opSeries';

// =============================================================================
// The rule of a repeating operation. Pure.
// =============================================================================
// An operation at 20:00 stays at 20:00 across a clock change: the rule is the first date plus whole weeks on the calendar, read through
// the zone. Weekly, fortnightly and 4-weekly, at most 52 times. Mutating the zone to UTC turns this file red.

const LONDON = 'Europe/London';
const rule = (over: Partial<SeriesRule> = {}): SeriesRule => ({
    everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: LONDON, durationMinutes: 120, occurrences: 8, firstDate: '2026-10-20', ...over,
});
const starts = (r: SeriesRule): string[] => seriesOccurrences(r).map((o) => o.startIso);

describe('the clock of its zone', () => {
    it('London, autumn: 20:00 stays 20:00 when the clocks go back (19:00 UTC, then 20:00 UTC)', () => {
        // British Summer Time ended on Sunday.
        expect(starts(rule({ occurrences: 3 }))).toEqual([
            '2026-10-20T19:00:00.000Z',
            '2026-10-27T20:00:00.000Z',
            '2026-11-03T20:00:00.000Z',
        ]);
    });

    it('London, spring: 20:00 stays 20:00 when the clocks go forward (20:00 UTC, then 19:00 UTC)', () => {
        // British Summer Time begins on Sunday 2027-03-28.
        expect(starts(rule({ firstDate: '2027-03-23', occurrences: 3 }))).toEqual([
            '2027-03-23T20:00:00.000Z',
            '2027-03-30T19:00:00.000Z',
            '2027-04-06T19:00:00.000Z',
        ]);
    });

    it('a zone on the other side of the world follows its own change, not London\'s', () => {
        // Sydney's daylight time began on Sunday (+10 to +11).
        expect(starts(rule({ timeZone: 'Australia/Sydney', localTime: '19:30', firstDate: '2026-09-29', occurrences: 2 }))).toEqual([
            '2026-09-29T09:30:00.000Z',
            '2026-10-06T08:30:00.000Z',
        ]);
    });

    it('a time the spring skips lands an hour on that one night, and goes back the next', () => {
        // 01:30 on 2027-03-28 does not exist in London: 01:00 jumps to 02:00.
        const [before, gap, after] = starts(rule({ firstDate: '2027-03-21', localTime: '01:30', occurrences: 3 }));
        expect(before).toBe('2027-03-21T01:30:00.000Z');
        expect(gap).toBe('2027-03-28T01:30:00.000Z'); // reads 02:30 BST
        expect(after).toBe('2027-04-04T00:30:00.000Z'); // reads 01:30 BST
    });

    it('a time the autumn repeats is the first of the two', () => {
        // 01:30 happens twice in London: 00:30 UTC, then 01:30 UTC.
        expect(starts(rule({ firstDate: '2026-10-18', localTime: '01:30', occurrences: 2 }))[1]).toBe('2026-10-25T00:30:00.000Z');
    });

    it('each window keeps its length across the change', () => {
        for (const o of seriesOccurrences(rule({ durationMinutes: 90 }))) {
            expect(Date.parse(o.endIso) - Date.parse(o.startIso)).toBe(90 * 60_000);
        }
    });

    it('the rule an operation\'s own start makes is read in the series\' zone: its weekday and its date too', () => {
        // Tuesday 22:30 in Los Angeles is already Wednesday in UTC.
        const made = seriesRuleOf({ startIso: '2026-11-11T06:30:00.000Z', endIso: '2026-11-11T08:00:00.000Z', timeZone: 'America/Los_Angeles', everyWeeks: 1, occurrences: 4 });
        expect(made).toMatchObject({ weekday: 2, localTime: '22:30', firstDate: '2026-11-10', durationMinutes: 90 });
        expect(seriesOccurrence(made, 1)?.startIso).toBe('2026-11-11T06:30:00.000Z');
        // The zone decides: the same instant in London is Wednesday morning.
        expect(seriesRuleOf({ startIso: '2026-11-11T06:30:00.000Z', timeZone: LONDON, everyWeeks: 1, occurrences: 4 })).toMatchObject({ weekday: 3, localTime: '06:30', firstDate: '2026-11-11' });
    });

    it('with no end it repeats at a stated length, never nothing', () => {
        expect(seriesRuleOf({ startIso: '2026-11-11T20:00:00.000Z', endIso: null, timeZone: LONDON, everyWeeks: 1, occurrences: 2 }).durationMinutes).toBe(120);
    });
});

describe('every week, every 2 weeks, every 4 weeks', () => {
    it('fortnightly: every other Tuesday at 20:00, the clock change included', () => {
        expect(starts(rule({ everyWeeks: 2, firstDate: '2026-10-13', occurrences: 3 }))).toEqual([
            '2026-10-13T19:00:00.000Z',
            '2026-10-27T20:00:00.000Z',
            '2026-11-10T20:00:00.000Z',
        ]);
    });

    it('4-weekly', () => {
        expect(starts(rule({ everyWeeks: 4, firstDate: '2026-11-03', occurrences: 3 }))).toEqual([
            '2026-11-03T20:00:00.000Z',
            '2026-12-01T20:00:00.000Z',
            '2026-12-29T20:00:00.000Z',
        ]);
    });

    it('every other rhythm is refused in words', () => {
        for (const everyWeeks of [0, 3, 8, '1', null]) {
            expect(seriesRuleProblem({ startIso: '2026-11-03T20:00:00.000Z', timeZone: LONDON, everyWeeks, occurrences: 4 })).toBe(SERIES_WORDS.everyWeeks);
        }
    });
});

describe('the 52 cap', () => {
    it('2 to 52 and nothing else, whole numbers only', () => {
        const at = (occurrences: unknown) => seriesRuleProblem({ startIso: '2026-11-03T20:00:00.000Z', timeZone: LONDON, everyWeeks: 1, occurrences });
        for (const bad of [0, 1, 53, 100, 2.5, '8', null, undefined]) expect(at(bad), String(bad)).toBe(SERIES_WORDS.occurrences);
        for (const fine of [2, 8, 52]) expect(at(fine), String(fine)).toBeNull();
    });

    it('52 weekly occurrences, the last exactly 51 weeks on at 20:00', () => {
        const all = seriesOccurrences(rule({ occurrences: 52, firstDate: '2026-11-03' }));
        expect(all).toHaveLength(52);
        expect(all[0].startIso).toBe('2026-11-03T20:00:00.000Z');
        expect(all[51].seq).toBe(52);
        // 2027-10-26 falls before British Summer Time ends on 2027-10-31: 19:00 UTC, and still a Tuesday.
        expect(all[51].startIso).toBe('2027-10-26T19:00:00.000Z');
        expect(new Date(all[51].startIso).getUTCDay()).toBe(2);
    });

    it('a stored row past the cap, or a seq outside the rule, makes nothing', () => {
        expect(seriesOccurrences(rule({ occurrences: 60 }))).toHaveLength(SERIES_MAX_OCCURRENCES);
        expect(seriesOccurrence(rule({ occurrences: 60 }), 53)).toBeNull();
        expect(seriesOccurrence(rule(), 9)).toBeNull();
        expect(seriesOccurrence(rule(), 0)).toBeNull();
        expect(seriesOccurrence(rule(), 1.5)).toBeNull();
    });
});

describe('the zone', () => {
    it('an IANA name only: a fixed offset would not follow a clock change, and a made-up name is refused', () => {
        for (const good of [LONDON, 'UTC', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5']) expect(isSeriesTimeZone(good), good).toBe(true);
        for (const bad of ['+01:00', '-05:00', 'Mars/Olympus', '', 'x'.repeat(65), null, 7, 'Europe/London; DROP']) expect(isSeriesTimeZone(bad), String(bad)).toBe(false);
        expect(seriesRuleProblem({ startIso: '2026-11-03T20:00:00.000Z', timeZone: '+01:00', everyWeeks: 1, occurrences: 4 })).toBe(SERIES_WORDS.timeZone);
    });

    it('a start that is not a time is refused, and the rule of it throws those words', () => {
        const input = { startIso: 'soon', timeZone: LONDON, everyWeeks: 1, occurrences: 4 };
        expect(seriesRuleProblem(input)).toBe(SERIES_WORDS.noStart);
        expect(() => seriesRuleOf(input)).toThrow(SERIES_WORDS.noStart);
    });
});

describe('ruleWords and what is left', () => {
    it('the series\' own weekday and clock', () => {
        expect(ruleWords({ everyWeeks: 1, weekday: 2, localTime: '20:00' })).toBe('Every Tue 20:00');
        expect(ruleWords({ everyWeeks: 2, weekday: 0, localTime: '09:05:00' })).toBe('Every 2 weeks, Sun 09:05');
        expect(ruleWords({ everyWeeks: 4, weekday: 6, localTime: '7:30' })).toBe('Every 4 weeks, Sat 07:30');
    });

    it('"8 left" on the first of eight, 1 on the last, never below none', () => {
        expect(seriesLeft(8, 1)).toBe(8);
        expect(seriesLeft(8, 8)).toBe(1);
        expect(seriesLeft(8, 9)).toBe(0);
    });
});
