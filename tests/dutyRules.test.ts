// The duty vocabulary's pure rules (lib/duty.ts, lib/dutyCrew.ts, lib/dutyWatch.ts). The modes' ladder, supersets and
// demands; a crew's callsign and seats with the lead flag; a watch's bounds, the week cap, the start window, the
// expansion of days by weeks and the week grid across a daylight-saving change; the away interval at both UTC edges
// and on a change. Each rule is asserted on both sides of its edge, so undoing it turns a case red.
import { describe, it, expect } from 'vitest';
import {
    DUTY_DEMAND_TONES, DUTY_MODE_DEMAND, DUTY_MODES, dutyModeOf, dutySurfaces, modeAtLeast,
} from '../lib/duty';
import type { DutyMode } from '../types';
import {
    callsignTaken, crewCallsignProblem, joinsAsLead, leadAfterLeave, normaliseCrewCallsign, PILOT_SEAT_TAKEN, SEAT_UNKNOWN,
    seatProblem, standsDownAt, type CallsignHolder, type OpenMembership,
} from '../lib/dutyCrew';
import { CALLSIGN_RESERVED_PROBLEM, CALLSIGN_SHAPE_PROBLEM } from '../lib/memberProfile';
import {
    awayAdded, awayInterval, dayIndexOf, expandWatches, overlaps, watchCapProblem, watchInAway, watchStartOpen,
    watchWindowProblem, weekGrid, zonedInstant, WATCH_CAP_PROBLEM, WATCH_DAYS_PROBLEM, WATCH_FAR_PROBLEM, WATCH_LONG_PROBLEM,
    WATCH_ORDER_PROBLEM, WATCH_PAST_PROBLEM, WATCH_SHORT_PROBLEM, WATCH_TIMES_PROBLEM, WATCH_WEEK_CAP, WATCH_WEEK_PROBLEM,
    WATCH_WEEKS_PROBLEM, WATCH_ZONE_PROBLEM, type Span, type WatchPattern,
} from '../lib/dutyWatch';

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const iso = (ms: number): string => new Date(ms).toISOString();
const Z = (s: string): number => Date.parse(s);
/** A word off the ladder, as a stored blob could hold one. */
const NOPE = 'nope' as unknown as DutyMode;

describe('the four modes: a ladder, each a superset of the one before, each with its demand', () => {
    it('off, availability, elements, watches, in that order; the stored word is read as written, anything else as availability', () => {
        expect(DUTY_MODES).toEqual(['off', 'availability', 'elements', 'watches']);
        for (const m of DUTY_MODES) expect(dutyModeOf({ dutyMode: m })).toBe(m);
        for (const junk of [undefined, null, '', 'Elements', 'crews', 'watch', 3]) expect(dutyModeOf({ dutyMode: junk })).toBe('availability');
        expect(dutyModeOf(undefined)).toBe('availability');
    });

    it('modeAtLeast reads the ladder: a mode meets its own floor and every lower one, never a higher one', () => {
        DUTY_MODES.forEach((mode, i) => DUTY_MODES.forEach((floor, j) => expect(modeAtLeast(mode, floor), `${mode} >= ${floor}`).toBe(i >= j)));
        expect(modeAtLeast('elements' as DutyMode, NOPE)).toBe(false);
        expect(modeAtLeast(NOPE, 'off')).toBe(false);
    });

    it("each mode shows what 10a's table gives it, and only adds to the one before", () => {
        const shown = (m: DutyMode): string[] => [...dutySurfaces(m)].sort();
        expect(shown('off')).toEqual([]);
        expect(shown('availability')).toEqual(['board', 'roster', 'toggle']);
        expect(shown('elements')).toEqual(['board', 'crews', 'roster', 'toggle']);
        expect(shown('watches')).toEqual(['board', 'cover', 'crews', 'roster', 'rota', 'toggle']);
        for (let i = 1; i < DUTY_MODES.length; i++) {
            const lower = dutySurfaces(DUTY_MODES[i - 1]);
            const upper = dutySurfaces(DUTY_MODES[i]);
            for (const s of lower) expect(upper.has(s), `${DUTY_MODES[i]} keeps ${s}`).toBe(true);
            expect(upper.size, `${DUTY_MODES[i]} adds something`).toBeGreaterThan(lower.size);
        }
        expect([...dutySurfaces(NOPE)]).toEqual([]);
    });

    it('each mode states what it demands, climbing with the ladder, Watches in the bad tone', () => {
        expect(DUTY_MODES.map((m) => DUTY_MODE_DEMAND[m])).toEqual(['mute', 'ok', 'info', 'bad']);
        const rank = DUTY_MODES.map((m) => DUTY_DEMAND_TONES.indexOf(DUTY_MODE_DEMAND[m]));
        for (let i = 1; i < rank.length; i++) expect(rank[i]).toBeGreaterThan(rank[i - 1]);
    });
});

describe("a crew's callsign: the member callsign's shape and words, unique among live crews whatever its case", () => {
    it('is stored with its whitespace runs made one space and trimmed', () => {
        expect(normaliseCrewCallsign('  Rescue \t  1 ')).toBe('Rescue 1');
        expect(normaliseCrewCallsign(7)).toBeNull();
    });

    it('takes the shape 2 to 24, letters and digits inside the allowed marks, and refuses the reserved words', () => {
        for (const ok of ['Rescue 1', '  Rescue   1  ', 'R2', 'Hawk-3', "O'Neil Six", 'x'.repeat(24)]) expect(crewCallsignProblem(ok), ok).toBeNull();
        for (const bad of ['R', 'x'.repeat(25), '-Rescue', 'Rescue!', '', '   ', null, 12]) expect(crewCallsignProblem(bad), String(bad)).toBe(CALLSIGN_SHAPE_PROBLEM);
        for (const word of ['Dispatch', 'ALL STATIONS', 'd.i.s.p.a.t.c.h', 'Mayday']) expect(crewCallsignProblem(word), word).toBe(CALLSIGN_RESERVED_PROBLEM);
    });

    const crews: CallsignHolder[] = [
        { id: 'c1', kind: 'crew', callsign: 'Rescue 1', stoodDownAt: null },
        { id: 'c2', kind: 'crew', callsign: 'Hawk', stoodDownAt: '2026-10-18T10:00:00Z' },
        { id: 's1', kind: 'solo', callsign: null, stoodDownAt: null },
    ];
    it('is taken by a live crew whatever its case or spacing; a stood-down crew frees it; a crew renaming keeps its own', () => {
        expect(callsignTaken('Rescue 1', crews)).toBe(true);
        expect(callsignTaken('RESCUE 1', crews)).toBe(true);
        expect(callsignTaken('rescue   1', crews)).toBe(true);
        expect(callsignTaken('Rescue 2', crews)).toBe(false);
        expect(callsignTaken('hawk', crews), 'Hawk stood down').toBe(false);
        expect(callsignTaken('rescue 1', crews, 'c1'), 'its own crew').toBe(false);
        expect(callsignTaken('rescue 1', crews, 'c9')).toBe(true);
    });
});

describe('seats and the lead flag', () => {
    const m = (id: string, seat: 'pilot' | 'crew', isLead: boolean, joinedAt: string, shiftLive = true): OpenMembership =>
        ({ id, shiftId: `shift-${id}`, seat, isLead, joinedAt, shiftLive });

    it('the pilot seat holds one; a crew seat is never full; a member\'s own pilot seat never blocks them', () => {
        const open = [m('a', 'crew', true, '2026-10-18T10:00:00Z'), m('b', 'pilot', false, '2026-10-18T10:05:00Z')];
        expect(seatProblem(open, 'pilot', null)).toBe(PILOT_SEAT_TAKEN);
        expect(seatProblem(open, 'pilot', 'shift-a')).toBe(PILOT_SEAT_TAKEN);
        expect(seatProblem(open, 'pilot', 'shift-b')).toBeNull();
        expect(seatProblem(open, 'crew', null)).toBeNull();
        expect(seatProblem([...open, m('c', 'crew', false, '2026-10-18T10:06:00Z')], 'crew', null)).toBeNull();
        expect(seatProblem(open, 'gunner', null)).toBe(SEAT_UNKNOWN);
    });

    it('the lead is a flag beside the seat: the lead may fly, and a lead in a crew seat does not take the pilot seat', () => {
        const leadFlies = [m('a', 'pilot', true, '2026-10-18T10:00:00Z')];
        expect(seatProblem(leadFlies, 'pilot', null)).toBe(PILOT_SEAT_TAKEN);
        expect(seatProblem([m('a', 'crew', true, '2026-10-18T10:00:00Z')], 'pilot', null)).toBeNull();
        expect(leadAfterLeave(leadFlies)).toBe('a');
    });

    it('a joiner takes the lead only when nobody holds it', () => {
        expect(joinsAsLead([])).toBe(true);
        expect(joinsAsLead([m('a', 'crew', false, '2026-10-18T10:00:00Z')])).toBe(true);
        expect(joinsAsLead([m('a', 'crew', true, '2026-10-18T10:00:00Z')])).toBe(false);
    });

    it('after a leave the live lead keeps it; a lead who left hands it to the earliest member on a live shift, by join then id; nobody left stands it down', () => {
        const b = m('b', 'pilot', false, '2026-10-18T10:05:00Z');
        const c = m('c', 'crew', false, '2026-10-18T10:05:00Z');
        const d = m('d', 'crew', false, '2026-10-18T10:01:00Z', false);
        expect(leadAfterLeave([b, c, m('e', 'crew', true, '2026-10-18T10:09:00Z')])).toBe('e');
        expect(leadAfterLeave([c, b])).toBe('b');
        expect(leadAfterLeave([c, b, d]), 'an ended shift never takes it').toBe('b');
        expect(leadAfterLeave([m('x', 'crew', false, '2026-10-18T11:00:00Z'), c])).toBe('c');
        expect(leadAfterLeave([d])).toBeNull();
        expect(leadAfterLeave([])).toBeNull();
        expect(b.seat, 'the seat is unchanged').toBe('pilot');
    });

    it('a crew stands down by itself at the latest of its members\' shift ends', () => {
        expect(standsDownAt(['2026-10-18T13:00:00Z', '2026-10-18T15:30:00Z', 'not a time', '2026-10-18T14:00:00Z'])?.toISOString()).toBe('2026-10-18T15:30:00.000Z');
        expect(standsDownAt([])).toBeNull();
    });
});

describe("a watch's bounds and its start window", () => {
    const now = Z('2026-10-18T12:00:00Z');
    const at = (startOffset: number, length: number) => ({ startsAt: iso(now + startOffset), endsAt: iso(now + startOffset + length) });

    it('runs 30 minutes to 12 hours, both inclusive', () => {
        expect(watchWindowProblem(at(H, 30 * MIN), now)).toBeNull();
        expect(watchWindowProblem(at(H, 30 * MIN - 1), now)).toBe(WATCH_SHORT_PROBLEM);
        expect(watchWindowProblem(at(H, 12 * H), now)).toBeNull();
        expect(watchWindowProblem(at(H, 12 * H + 1), now)).toBe(WATCH_LONG_PROBLEM);
        expect(watchWindowProblem(at(H, 0), now)).toBe(WATCH_ORDER_PROBLEM);
        expect(watchWindowProblem(at(H, -H), now)).toBe(WATCH_ORDER_PROBLEM);
        expect(watchWindowProblem({ startsAt: 'soon', endsAt: iso(now) }, now)).toBe(WATCH_TIMES_PROBLEM);
    });

    it('starts now or later, and at most 4 weeks from now', () => {
        expect(watchWindowProblem(at(0, H), now)).toBeNull();
        expect(watchWindowProblem(at(-1, H), now)).toBe(WATCH_PAST_PROBLEM);
        expect(watchWindowProblem(at(28 * DAY, H), now)).toBeNull();
        expect(watchWindowProblem(at(28 * DAY + 1, H), now)).toBe(WATCH_FAR_PROBLEM);
    });

    it('at most 200 start in any seven days that hold an added one', () => {
        const base = Z('2026-10-19T00:00:00Z');
        const week = (n: number, from = base, step = 30 * MIN) => Array.from({ length: n }, (_, i) => from + i * step);
        expect(watchCapProblem(week(199), [base + 7 * DAY - 1])).toBeNull();
        expect(watchCapProblem(week(200), [base + 7 * DAY - 1])).toBe(WATCH_CAP_PROBLEM);
        expect(watchCapProblem(week(200), [base + 7 * DAY]), 'seven days on from the first').toBeNull();
        expect(watchCapProblem([], week(WATCH_WEEK_CAP))).toBeNull();
        expect(watchCapProblem([], week(WATCH_WEEK_CAP + 1))).toBe(WATCH_CAP_PROBLEM);
        // any seven days, not a calendar week: 150 at the end of one week and 51 at the start of the next
        expect(watchCapProblem(week(150, base + 6 * DAY, MIN), week(51, base + 7 * DAY, MIN))).toBe(WATCH_CAP_PROBLEM);
        // a week already full does not block an add three weeks away
        expect(watchCapProblem(week(201), [base + 21 * DAY])).toBeNull();
    });

    it('its holder may go on duty from 30 minutes before it starts until it ends', () => {
        const slot = { startsAt: iso(now), endsAt: iso(now + 4 * H) };
        expect(watchStartOpen(slot, now - 30 * MIN)).toBe(true);
        expect(watchStartOpen(slot, now - 30 * MIN - 1)).toBe(false);
        expect(watchStartOpen(slot, now + 4 * H - 1)).toBe(true);
        expect(watchStartOpen(slot, now + 4 * H)).toBe(false);
    });
});

describe('the weeks expansion: wall-clock days in the keeper\'s zone, across a daylight-saving change', () => {
    const london = (over: Partial<WatchPattern>): WatchPattern =>
        ({ weekOf: '2026-10-19', days: [0, 2], start: '19:00', end: '23:00', weeks: 1, timeZone: 'Europe/London', ...over });
    const slotsOf = (p: WatchPattern): Span[] => {
        const r = expandWatches(p);
        if ('problem' in r) throw new Error(r.problem);
        return r.slots;
    };
    const isoSlots = (p: WatchPattern) => slotsOf(p).map((s) => [iso(s.startsAt), iso(s.endsAt)]);

    it('every picked day of every week, in start order, from the Monday of the week given', () => {
        expect(isoSlots(london({ weeks: 2, days: [2, 0, 2] }))).toEqual([
            ['2026-10-19T18:00:00.000Z', '2026-10-19T22:00:00.000Z'],
            ['2026-10-21T18:00:00.000Z', '2026-10-21T22:00:00.000Z'],
            ['2026-10-26T19:00:00.000Z', '2026-10-26T23:00:00.000Z'],
            ['2026-10-28T19:00:00.000Z', '2026-10-28T23:00:00.000Z'],
        ]);
        expect(isoSlots(london({ weekOf: '2026-10-22' }))).toEqual(isoSlots(london({})));
    });

    it('19:00 stays 19:00 on the clock as the clocks go back (London, Sunday 25 October 2026)', () => {
        const all = isoSlots(london({ days: [5, 6], weeks: 2 }));
        expect(all).toEqual([
            ['2026-10-24T18:00:00.000Z', '2026-10-24T22:00:00.000Z'],
            ['2026-10-25T19:00:00.000Z', '2026-10-25T23:00:00.000Z'],
            ['2026-10-31T19:00:00.000Z', '2026-10-31T23:00:00.000Z'],
            ['2026-11-01T19:00:00.000Z', '2026-11-01T23:00:00.000Z'],
        ]);
    });

    it('and as they go forward (New York, Sunday 14 March 2027)', () => {
        expect(isoSlots({ weekOf: '2027-03-08', days: [5, 6], start: '08:00', end: '12:00', weeks: 1, timeZone: 'America/New_York' })).toEqual([
            ['2027-03-13T13:00:00.000Z', '2027-03-13T17:00:00.000Z'],
            ['2027-03-14T12:00:00.000Z', '2027-03-14T16:00:00.000Z'],
        ]);
    });

    it('an end at or before the start is the next day, and the change night runs its real length, still judged by the bounds', () => {
        const [overnight] = slotsOf(london({ weekOf: '2026-10-24', days: [5], start: '22:00', end: '06:00' }));
        expect([iso(overnight.startsAt), iso(overnight.endsAt)]).toEqual(['2026-10-24T21:00:00.000Z', '2026-10-25T06:00:00.000Z']);
        expect(overnight.endsAt - overnight.startsAt).toBe(9 * H);
        const before = Z('2026-10-20T00:00:00Z');
        const [twelve] = slotsOf(london({ days: [5], start: '18:00', end: '06:00' }));
        expect(twelve.endsAt - twelve.startsAt, 'twelve hours on the clock, thirteen that night').toBe(13 * H);
        expect(watchWindowProblem(twelve, before)).toBe(WATCH_LONG_PROBLEM);
        const [ordinary] = slotsOf(london({ weekOf: '2026-11-02', days: [5], start: '18:00', end: '06:00' }));
        expect(watchWindowProblem(ordinary, before)).toBeNull();
    });

    it('a time the clocks skip is read an hour on; a time they repeat is its first occurrence', () => {
        expect(iso(zonedInstant('2027-03-28', '01:30', 'Europe/London') ?? NaN)).toBe('2027-03-28T01:30:00.000Z');
        expect(iso(zonedInstant('2026-10-25', '01:30', 'Europe/London') ?? NaN)).toBe('2026-10-25T00:30:00.000Z');
        expect(iso(zonedInstant('2026-11-01', '01:30', 'America/New_York') ?? NaN)).toBe('2026-11-01T05:30:00.000Z');
        expect(zonedInstant('2026-10-25', '25:00', 'Europe/London')).toBeNull();
    });

    it('refuses in words what it cannot expand', () => {
        const problem = (over: Partial<WatchPattern>) => { const r = expandWatches(london(over)); return 'problem' in r ? r.problem : null; };
        expect(problem({ days: [] })).toBe(WATCH_DAYS_PROBLEM);
        expect(problem({ days: [7] })).toBe(WATCH_DAYS_PROBLEM);
        expect(problem({ days: [1.5] })).toBe(WATCH_DAYS_PROBLEM);
        for (const weeks of [0, 5, 1.5]) expect(problem({ weeks })).toBe(WATCH_WEEKS_PROBLEM);
        expect(problem({ weeks: 4 })).toBeNull();
        expect(problem({ start: '24:00' })).toBe(WATCH_TIMES_PROBLEM);
        expect(problem({ end: '7pm' })).toBe(WATCH_TIMES_PROBLEM);
        expect(problem({ weekOf: '2026-02-30' })).toBe(WATCH_WEEK_PROBLEM);
        expect(problem({ timeZone: 'Mars/Olympus' })).toBe(WATCH_ZONE_PROBLEM);
        expect(problem({ timeZone: '' })).toBe(WATCH_ZONE_PROBLEM);
    });
});

describe("the cover's week: Monday to Sunday in the viewer's zone", () => {
    it('a week the clocks go back is 169 hours, its Sunday 25', () => {
        const g = weekGrid('2026-10-21T12:00:00Z', 'Europe/London');
        expect(g && [iso(g.startsAt), iso(g.endsAt)]).toEqual(['2026-10-18T23:00:00.000Z', '2026-10-26T00:00:00.000Z']);
        expect(g?.days.map((d) => d.day)).toEqual(['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25']);
        expect(g?.days.map((d) => (d.endsAt - d.startsAt) / H)).toEqual([24, 24, 24, 24, 24, 24, 25]);
        const next = weekGrid('2026-10-21T12:00:00Z', 'Europe/London', 1);
        expect(next && [iso(next.startsAt), (next.endsAt - next.startsAt) / H]).toEqual(['2026-10-26T00:00:00.000Z', 168]);
        const back = weekGrid('2026-10-21T12:00:00Z', 'Europe/London', -1);
        expect(back && iso(back.startsAt)).toBe('2026-10-11T23:00:00.000Z');
    });

    it('a week the clocks go forward is 167 hours, its Sunday 23', () => {
        const g = weekGrid('2027-03-24T12:00:00Z', 'Europe/London');
        expect(g && (g.endsAt - g.startsAt) / H).toBe(167);
        expect(g?.days[6]).toMatchObject({ day: '2027-03-28' });
        expect(g && (g.days[6].endsAt - g.days[6].startsAt) / H).toBe(23);
    });

    it('a slot sits in the column of its start on the viewer\'s clock; the next Monday is the next week', () => {
        const g = weekGrid('2026-10-21T12:00:00Z', 'Europe/London');
        if (!g) throw new Error('no grid');
        expect(dayIndexOf('2026-10-25T23:30:00Z', g)).toBe(6);
        expect(dayIndexOf('2026-10-26T00:00:00Z', g)).toBe(-1);
        expect(dayIndexOf('2026-10-18T23:00:00Z', g)).toBe(0);
        expect(dayIndexOf('2026-10-18T22:59:59Z', g)).toBe(-1);
    });

    it("one instant is a different week in another viewer's zone, and an unknown zone draws no grid", () => {
        const sunday = '2026-10-18T12:00:00Z';
        expect(weekGrid(sunday, 'Europe/London')?.days[0].day).toBe('2026-10-12');
        expect(weekGrid(sunday, 'Pacific/Auckland')?.days[0].day).toBe('2026-10-19');
        expect(weekGrid(sunday, 'Mars/Olympus')).toBeNull();
        expect(weekGrid('soon', 'UTC')).toBeNull();
    });
});

describe('away: the spell is UTC days, [startsOn 00:00Z, endsOn + 1 day 00:00Z)', () => {
    const spell = { startsOn: '2026-11-02', endsOn: '2026-11-04' };
    const slot = (s: string, e: string) => ({ startsAt: s, endsAt: e });

    it('covers its days to the instant at both UTC edges', () => {
        expect(awayInterval(spell)).toEqual({ startsAt: Z('2026-11-02T00:00:00Z'), endsAt: Z('2026-11-05T00:00:00Z') });
        expect(watchInAway(slot('2026-11-01T22:00:00Z', '2026-11-02T00:00:00Z'), spell), 'ends as it starts').toBe(false);
        expect(watchInAway(slot('2026-11-01T23:00:00Z', '2026-11-02T00:00:01Z'), spell), 'one second in').toBe(true);
        expect(watchInAway(slot('2026-11-04T23:30:00Z', '2026-11-05T03:00:00Z'), spell), 'the last day\'s last half hour').toBe(true);
        expect(watchInAway(slot('2026-11-05T00:00:00Z', '2026-11-05T04:00:00Z'), spell), 'the day after').toBe(false);
        expect(awayInterval({ startsOn: '2026-11-04', endsOn: '2026-11-02' })).toBeNull();
        expect(awayInterval({ startsOn: '2026-11-31', endsOn: '2026-12-02' })).toBeNull();
        expect(watchInAway(slot('2026-11-03T10:00:00Z', '2026-11-03T12:00:00Z'), { startsOn: 'x', endsOn: 'y' })).toBe(false);
    });

    it('a change releases only what it adds: an extension at either end, a moved spell all of it, a cut short nothing', () => {
        const span = (a: string, b: string): Span => ({ startsAt: Z(`${a}T00:00:00Z`), endsAt: Z(`${b}T00:00:00Z`) });
        expect(awayAdded(null, spell)).toEqual([span('2026-11-02', '2026-11-05')]);
        expect(awayAdded(spell, { startsOn: '2026-11-02', endsOn: '2026-11-06' })).toEqual([span('2026-11-05', '2026-11-07')]);
        expect(awayAdded(spell, { startsOn: '2026-10-31', endsOn: '2026-11-04' })).toEqual([span('2026-10-31', '2026-11-02')]);
        expect(awayAdded(spell, { startsOn: '2026-11-01', endsOn: '2026-11-05' })).toEqual([span('2026-11-01', '2026-11-02'), span('2026-11-05', '2026-11-06')]);
        expect(awayAdded(spell, { startsOn: '2026-11-02', endsOn: '2026-11-03' })).toEqual([]);
        expect(awayAdded(spell, spell)).toEqual([]);
        expect(awayAdded(spell, { startsOn: '2026-11-10', endsOn: '2026-11-11' })).toEqual([span('2026-11-10', '2026-11-12')]);
        // a slot over the old last day is not released again; one in the added day is
        const added = awayAdded(spell, { startsOn: '2026-11-02', endsOn: '2026-11-05' });
        expect(added.some((s) => overlaps(slot('2026-11-04T19:00:00Z', '2026-11-04T23:00:00Z'), s))).toBe(false);
        expect(added.some((s) => overlaps(slot('2026-11-05T19:00:00Z', '2026-11-05T23:00:00Z'), s))).toBe(true);
    });
});
