import { describe, it, expect } from 'vitest';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import {
    laneOf, laneBoard, zonedDayKey, clock24, dayClock, countdownWords, laneSpanWords, overlapsOf, overlappingWindow,
    draftProgress, listChecklistGaps, seatsToFill, monthWeeks, opsByDay, opCode, seatWords, mySeatWords, whenWords, zoneLabel, isMine,
} from '../lib/operations/lanes';

// =============================================================================
// The Operations Centre's lanes (lib/operations/lanes.ts)
// =============================================================================
// Placement only: a lane is read from an operation's STATUS and the viewer's clock, in the viewer's
// zone. Nothing here derives a status: an operation whose start has passed is still Scheduled, and
// still in Tonight, until a person goes live; a closed one leaves the lanes when its debrief locks,
// it is not "closed" by the clock.

const iso = (s: string) => new Date(s).toISOString();
let n = 0;
const op = (p: Partial<HydratedOperation>): HydratedOperation => ({
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, name: `Op ${n}`, ownerId: 1, owner: { id: 1, name: 'Cmdr' } as HydratedOperation['owner'],
    status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: iso('2026-09-01T00:00:00Z'), updatedAt: iso('2026-09-01T00:00:00Z'), isSpecial: false,
    clearanceLevel: 0, isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [],
    ...p,
} as HydratedOperation);

describe('the lane is the status and the viewer\'s calendar day, nothing else', () => {
    const now = Date.parse('2026-09-15T17:50:00Z');

    it('places by status: live, drafts, closed with an open debrief', () => {
        expect(laneOf(op({ status: OperationStatus.Active }), { now })).toBe('live');
        expect(laneOf(op({ status: OperationStatus.Planning }), { now })).toBe('planning');
        expect(laneOf(op({ status: OperationStatus.Concluded, debriefLocksAt: iso('2026-09-20T00:00:00Z') }), { now })).toBe('closed');
        // A locked debrief leaves the lanes (the month keeps it); the status is not touched.
        expect(laneOf(op({ status: OperationStatus.Concluded, debriefLocksAt: iso('2026-09-10T00:00:00Z') }), { now })).toBeNull();
    });

    it('a scheduled start today is Tonight, the next six days This week, beyond (or no start) Later', () => {
        const at = (s: string) => laneOf(op({ scheduledStart: iso(s) }), { now, timeZone: 'UTC' });
        expect(at('2026-09-15T23:59:00Z')).toBe('tonight');
        expect(at('2026-09-16T00:00:00Z')).toBe('week');
        expect(at('2026-09-21T23:00:00Z')).toBe('week');
        expect(at('2026-09-22T00:30:00Z')).toBe('later');
        expect(laneOf(op({ scheduledStart: undefined }), { now })).toBe('later');
    });

    it('a start that has passed with nobody going live stays Scheduled and stays in Tonight (the clock moves nothing live)', () => {
        const late = op({ scheduledStart: iso('2026-09-15T17:00:00Z') });
        expect(laneOf(late, { now, timeZone: 'UTC' })).toBe('tonight');
        expect(late.status).toBe(OperationStatus.Scheduled);
        // Even days late it is placed, never promoted.
        expect(laneOf(op({ scheduledStart: iso('2026-09-12T20:00:00Z') }), { now, timeZone: 'UTC' })).toBe('tonight');
        const board = laneBoard([late, op({ status: OperationStatus.Active })], { now, timeZone: 'UTC' });
        expect(board.lanes.tonight.map((o) => o.status)).toEqual([OperationStatus.Scheduled]);
        expect(board.lanes.live.map((o) => o.status)).toEqual([OperationStatus.Active]);
    });

    it('across time zones: one instant is Tonight in London and This week in Tokyo', () => {
        const nowLondon = Date.parse('2026-09-15T12:00:00Z'); // 13:00 Tue 15 in London, 21:00 Tue 15 in Tokyo
        const start = op({ scheduledStart: iso('2026-09-15T22:30:00Z') }); // 23:30 Tue in London, 07:30 Wed in Tokyo
        expect(laneOf(start, { now: nowLondon, timeZone: 'Europe/London' })).toBe('tonight');
        expect(laneOf(start, { now: nowLondon, timeZone: 'Asia/Tokyo' })).toBe('week');
        expect(clock24(Date.parse(start.scheduledStart as string), 'Europe/London')).toBe('23:30');
        expect(clock24(Date.parse(start.scheduledStart as string), 'Asia/Tokyo')).toBe('07:30');
        expect(dayClock(Date.parse(start.scheduledStart as string), 'Asia/Tokyo')).toBe('WED 07:30');
    });

    it('at midnight the lanes move with the viewer\'s own day: 23:59 and 00:01 are different days', () => {
        const start = op({ scheduledStart: iso('2026-09-16T01:00:00Z') });
        // 23:59 UTC on the 15th: the start is tomorrow.
        expect(laneOf(start, { now: Date.parse('2026-09-15T23:59:00Z'), timeZone: 'UTC' })).toBe('week');
        // Two minutes later it is today.
        expect(laneOf(start, { now: Date.parse('2026-09-16T00:01:00Z'), timeZone: 'UTC' })).toBe('tonight');
        // Los Angeles is still on the 15th at 00:01 UTC on the 16th: the 18:00 start there is tonight.
        expect(laneOf(start, { now: Date.parse('2026-09-16T00:01:00Z'), timeZone: 'America/Los_Angeles' })).toBe('tonight');
        expect(zonedDayKey(Date.parse('2026-09-16T00:01:00Z'), 'America/Los_Angeles')).toBe('2026-09-15');
        expect(zonedDayKey(Date.parse('2026-09-16T00:01:00Z'), 'Pacific/Auckland')).toBe('2026-09-16');
    });

    it('an unknown zone falls back to the runtime\'s and never throws', () => {
        expect(() => laneOf(op({ scheduledStart: iso('2026-09-15T20:00:00Z') }), { now, timeZone: 'Not/AZone' })).not.toThrow();
        expect(typeof zoneLabel('Not/AZone', now)).toBe('string');
        expect(zoneLabel('UTC', now)).toBe('UTC');
    });
});

describe('the pinned commitment and the board', () => {
    const now = Date.parse('2026-09-15T17:50:00Z');
    const clock = { now, timeZone: 'UTC' };

    it('pins the live operation the viewer is on (pulled out of its lane) and the next one they are on (kept in its lane)', () => {
        const liveMine = op({ status: OperationStatus.Active, activeStartTime: iso('2026-09-15T17:00:00Z'), viewer: { staff: false, deputy: false, onRoster: true } });
        const liveOther = op({ status: OperationStatus.Active, activeStartTime: iso('2026-09-15T16:00:00Z') });
        const nextMine = op({ scheduledStart: iso('2026-09-17T19:00:00Z'), seatSummary: { total: 4, claimed: 1, mine: { slotId: 3, label: 'Pilot', element: 'Nightjar' } } });
        const sooner = op({ scheduledStart: iso('2026-09-15T20:00:00Z') });
        const board = laneBoard([liveMine, liveOther, nextMine, sooner], clock);
        expect(board.liveMine?.id).toBe(liveMine.id);
        expect(board.lanes.live.map((o) => o.id)).toEqual([liveOther.id]);
        expect(board.nextMine?.id).toBe(nextMine.id);
        expect(board.lanes.week.map((o) => o.id)).toContain(nextMine.id);
    });

    it('a PIN stub is never "yours": it carries no seat and no roster', () => {
        const stub = op({ withheld: 'code', isSpecial: true, seatSummary: { total: 1, claimed: 1, mine: { slotId: 1, label: 'x' } }, viewer: { staff: true, deputy: true, onRoster: true } });
        expect(isMine(stub)).toBe(false);
    });

    it('sorts each lane: by start, drafts newest first, closed newest first', () => {
        const a = op({ scheduledStart: iso('2026-09-15T21:00:00Z') });
        const b = op({ scheduledStart: iso('2026-09-15T19:00:00Z') });
        const d1 = op({ status: OperationStatus.Planning, updatedAt: iso('2026-09-10T00:00:00Z') });
        const d2 = op({ status: OperationStatus.Planning, updatedAt: iso('2026-09-14T00:00:00Z') });
        const c1 = op({ status: OperationStatus.Concluded, activeEndTime: iso('2026-09-12T00:00:00Z'), debriefLocksAt: iso('2026-09-30T00:00:00Z') });
        const c2 = op({ status: OperationStatus.Concluded, activeEndTime: iso('2026-09-14T00:00:00Z'), debriefLocksAt: iso('2026-09-30T00:00:00Z') });
        const board = laneBoard([a, b, d1, d2, c1, c2], clock);
        expect(board.lanes.tonight.map((o) => o.id)).toEqual([b.id, a.id]);
        expect(board.lanes.planning.map((o) => o.id)).toEqual([d2.id, d1.id]);
        expect(board.lanes.closed.map((o) => o.id)).toEqual([c2.id, c1.id]);
    });

    it('the lane\'s span, the row\'s when and countdown, in the viewer\'s zone, 24-hour', () => {
        const ops = [op({ scheduledStart: iso('2026-09-15T20:00:00Z'), scheduledEnd: iso('2026-09-15T22:00:00Z') }), op({ scheduledStart: iso('2026-09-15T22:00:00Z'), scheduledEnd: iso('2026-09-15T23:30:00Z') })];
        expect(laneSpanWords(ops, 'UTC')).toBe('20:00 – 23:30');
        expect(whenWords(ops[0], 'tonight', 'UTC')).toBe('20:00');
        expect(whenWords(op({ scheduledStart: iso('2026-09-17T19:00:00Z') }), 'week', 'UTC')).toBe('THU 19:00');
        expect(whenWords(op({ scheduledStart: iso('2026-10-12T19:00:00Z') }), 'later', 'UTC')).toBe('12 OCT 19:00');
        expect(countdownWords(Date.parse('2026-09-15T20:00:00Z'), now)).toBe('T-2H 10M');
        expect(countdownWords(Date.parse('2026-09-15T18:30:00Z'), now)).toBe('T-40M');
        expect(countdownWords(Date.parse('2026-09-15T17:08:00Z'), now)).toBe('T+42M');
        expect(countdownWords(Date.parse('2026-09-18T01:50:00Z'), now)).toBe('T-2D 8H');
    });

    it('the row\'s words: the code, the seats (none when unreadable), the viewer\'s seat with its element', () => {
        expect(opCode('4b71c9aa-0000-4000-8000-000000000001')).toBe('OP-4B71C9');
        expect(seatWords({ total: 12, claimed: 9, mine: null })).toBe('9 of 12 seats');
        expect(seatWords(null)).toBeNull();
        expect(mySeatWords({ total: 4, claimed: 2, mine: { slotId: 2, label: 'Scanner', element: 'Nightjar' } })).toBe('Nightjar · Scanner');
        expect(mySeatWords({ total: 4, claimed: 2, mine: { slotId: 2, label: 'Fighter 3', element: null } })).toBe('Fighter 3');
    });

    it('overlaps are advisory: two scheduled windows that share time, nothing else', () => {
        const a = op({ scheduledStart: iso('2026-09-15T20:00:00Z'), scheduledEnd: iso('2026-09-15T22:00:00Z') });
        const b = op({ scheduledStart: iso('2026-09-15T21:30:00Z'), scheduledEnd: iso('2026-09-15T23:30:00Z') });
        const c = op({ scheduledStart: iso('2026-09-15T22:00:00Z'), scheduledEnd: iso('2026-09-15T23:00:00Z') });
        const drafted = op({ status: OperationStatus.Planning, scheduledStart: iso('2026-09-15T20:00:00Z'), scheduledEnd: iso('2026-09-15T23:00:00Z') });
        const map = overlapsOf([a, b, c, drafted]);
        expect(map.get(a.id)?.map((o) => o.id)).toEqual([b.id]);
        expect(map.get(c.id)?.map((o) => o.id)).toEqual([b.id]);
        expect(map.has(drafted.id)).toBe(false);
        expect(overlappingWindow([a, b, c], Date.parse('2026-09-15T21:00:00Z'), Date.parse('2026-09-15T21:45:00Z')).map((o) => o.id)).toEqual([a.id, b.id]);
        expect(overlappingWindow([a], null, null)).toEqual([]);
    });

    it('a draft\'s progress is the checklist\'s blocking lines; unreadable seats are left out, not guessed', () => {
        const d = op({ status: OperationStatus.Planning, description: 'x', scheduledStart: undefined, commsPlan: [], seatSummary: { total: 6, claimed: 0, mine: null } });
        expect(draftProgress(d)).toEqual({ pct: 50, missing: ['start', 'comms'] });
        const unknownSeats = op({ status: OperationStatus.Planning, description: 'x', scheduledStart: iso('2026-09-20T20:00:00Z'), commsPlan: [{ label: 'Net' }], seatSummary: null });
        expect(draftProgress(unknownSeats)).toEqual({ pct: 100, missing: [] });
    });

    it('the calendar\'s status moves are held to the same lines: publish names seat and comms, go live never does', () => {
        const bare = op({ status: OperationStatus.Planning, description: 'x', scheduledStart: iso('2026-09-20T20:00:00Z'), commsPlan: [], seatSummary: { total: 0, claimed: 0, mine: null } });
        expect(listChecklistGaps(bare, 'publish')).toEqual(['seat', 'comms']);
        expect(listChecklistGaps(bare, 'goLive')).toEqual([]);
        // Seats nobody could read are the server's to judge on the press, never a gap here.
        expect(listChecklistGaps({ ...bare, seatSummary: null } as HydratedOperation, 'publish')).toEqual(['comms']);
        // Going live needs a mission line, never a start time (it starts now).
        expect(listChecklistGaps(op({ status: OperationStatus.Planning, description: '', scheduledStart: undefined }), 'goLive')).toEqual(['mission']);
    });

    it('seats still to fill: scheduled or live, readable, with a free seat, soonest first', () => {
        const a = op({ scheduledStart: iso('2026-09-17T19:00:00Z'), seatSummary: { total: 14, claimed: 2, mine: null } });
        const b = op({ scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 8, claimed: 4, mine: null } });
        const full = op({ scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 4, claimed: 4, mine: null } });
        const unknown = op({ scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: null });
        const stub = op({ withheld: 'code', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 9, claimed: 0, mine: null } });
        expect(seatsToFill([a, b, full, unknown, stub]).map((x) => [x.op.id, x.open])).toEqual([[b.id, 4], [a.id, 12]]);
    });
});

describe('the month', () => {
    it('weeks start on Monday and pad with nulls', () => {
        const sept = monthWeeks(2026, 9); // 1 Sep 2026 is a Tuesday
        expect(sept[0]).toEqual([null, 1, 2, 3, 4, 5, 6]);
        expect(sept[sept.length - 1]).toEqual([28, 29, 30, null, null, null, null]);
        expect(monthWeeks(2026, 2).flat().filter((d) => d !== null)).toHaveLength(28);
    });

    it('an operation sits on the viewer\'s calendar day of its start', () => {
        const late = op({ scheduledStart: iso('2026-09-15T23:30:00Z') });
        expect([...opsByDay([late], 'UTC').keys()]).toEqual(['2026-09-15']);
        expect([...opsByDay([late], 'Asia/Tokyo').keys()]).toEqual(['2026-09-16']);
        expect(opsByDay([op({ scheduledStart: undefined })], 'UTC').size).toBe(0);
    });
});
