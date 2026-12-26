import { describe, it, expect } from 'vitest';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import { monthCovered, pickOperationsWindow, windowOfLegs, type OperationsWindow } from '../lib/operations/listWindow';
import { owedAnswers, yourMonth, OWED_SHOWN } from '../components/views/operations/centre/answerPanel';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The Operations calendar's side panel (canvas 1j): YOU OWE AN ANSWER and YOUR <MONTH>, the model
// =============================================================================
// Owed: a published operation ahead of now, off the viewer's roster, with no answer of theirs; a could-not-read answer makes
// the list unable to say nothing is owed. The month: flown and coming up, counted only where the list holds the whole month
// and the viewer's part was read. No missed count, no show rate.

const NOW = Date.parse('2026-11-15T10:00:00Z');
const clock = { now: NOW, timeZone: 'UTC' };
const ALL: OperationsWindow = { openBefore: 'all', closedFrom: 'all' };
const NOV = { year: 2026, month: 11 };

let n = 0;
const op = (over: Partial<HydratedOperation> = {}): HydratedOperation => ({
    id: `op-${++n}`, name: `Op ${n}`, ownerId: 7, organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE,
    description: '', tracksUec: false, totalUec: 0, totalCosts: 0, payoutMode: 'equal', createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z', isSpecial: false, clearanceLevel: 0, isTraining: false, limitingMarkers: [], participants: [], log: [],
    isJoint: false, viewer: { staff: false, deputy: false, onRoster: false }, myIntent: null,
    scheduledStart: new Date(NOW + 86_400_000).toISOString(),
    seatSummary: { claimed: 2, total: 6 },
    ...over,
} as HydratedOperation);
const at = (iso: string) => ({ scheduledStart: iso });
const flown = (iso: string, over: Partial<HydratedOperation> = {}) => op({
    ...at(iso), status: OperationStatus.Concluded, viewer: { staff: false, deputy: false, onRoster: true }, myIntent: 'in',
    seatSummary: { claimed: 4, total: 6, mine: { label: 'Pilot' } } as HydratedOperation['seatSummary'], ...over,
});

describe('owedAnswers', () => {
    it('lists the unanswered, soonest first; Maybe, Can\'t, in, on the roster, a draft, a passed start and a code each owe nothing', () => {
        const later = op(at('2026-11-20T20:00:00Z'));
        const sooner = op(at('2026-11-16T20:00:00Z'));
        const rest = [
            op({ myIntent: 'maybe' }), op({ myIntent: 'cant' }), op({ myIntent: 'in' }),
            op({ viewer: { staff: false, deputy: false, onRoster: true } }),
            op({ status: OperationStatus.Planning }), op({ status: OperationStatus.Active }),
            op(at('2026-11-15T09:00:00Z')),
            op({ withheld: 'code' }),
        ];
        const r = owedAnswers([later, ...rest, sooner], clock, 'org-1', ALL);
        expect(r.rows.map((o) => o.id)).toEqual([sooner.id, later.id]);
        expect(r.whole).toBe(true);
        expect(r.more).toBe(0);
    });

    it('a joint invite the org has not answered is the staff\'s card, never the member\'s answer', () => {
        const invite = op({ organizationId: 'org-2', invitation: 'pending' });
        expect(owedAnswers([invite], clock, 'org-1', ALL).rows).toEqual([]);
    });

    it('an answer the server could not read, or no viewer flags, leaves it unable to say nothing is owed', () => {
        expect(owedAnswers([op({ myIntent: undefined })], clock, 'org-1', ALL)).toMatchObject({ rows: [], whole: false, unread: true });
        expect(owedAnswers([op({ viewer: undefined })], clock, 'org-1', ALL)).toMatchObject({ rows: [], whole: false, unread: true });
    });

    it('a list cut before its upcoming end, or no window at all, cannot say nothing is owed', () => {
        expect(owedAnswers([], clock, 'org-1', { openBefore: '2027-01-01T00:00:00Z', closedFrom: 'all' })).toMatchObject({ whole: false, unread: false });
        expect(owedAnswers([], clock, 'org-1', null)).toMatchObject({ whole: false, unread: false });
    });

    it(`shows ${OWED_SHOWN} and counts the rest`, () => {
        const many = [1, 2, 3, 4, 5].map((d) => op(at(`2026-11-${15 + d}T20:00:00Z`)));
        const r = owedAnswers(many, clock, 'org-1', ALL);
        expect(r.rows).toHaveLength(OWED_SHOWN);
        expect(r.more).toBe(2);
    });

    describe('a series is one row, as the list draws it', () => {
        const SERIES = { id: 'series-a', everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: 'UTC', occurrences: 12, stopped: false } as NonNullable<HydratedOperation['series']>;
        const weekly = (seq: number, over: Partial<HydratedOperation> = {}) => op({
            name: 'Weekly patrol', series: SERIES, seriesSeq: seq, seriesDetachedAt: null,
            scheduledStart: new Date(NOW + seq * 7 * 86_400_000).toISOString(), ...over,
        });
        const eight = (over: Partial<HydratedOperation> = {}) => [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => weekly(seq, over));

        it('eight unanswered instances of one weekly series: one row, its soonest, and none counted as more', () => {
            const instances = eight();
            const r = owedAnswers([...instances].reverse(), clock, 'org-1', ALL);
            expect(r.rows.map((o) => o.id)).toEqual([instances[0].id]);
            expect(r.more).toBe(0);
        });

        it('the series\' row is its soonest instance still owed once the next is answered', () => {
            const [first, ...rest] = eight();
            const r = owedAnswers([{ ...first, myIntent: 'maybe' }, ...rest], clock, 'org-1', ALL);
            expect(r.rows.map((o) => o.id)).toEqual([rest[0].id]);
            expect(r.more).toBe(0);
        });

        it('one changed by hand, or of a stopped series, stands on its own row, as in the list', () => {
            const instances = eight();
            const detached = { ...instances[3], seriesDetachedAt: '2026-11-10T00:00:00.000Z' };
            const r = owedAnswers([...instances.slice(0, 3), detached, ...instances.slice(4)], clock, 'org-1', ALL);
            expect(r.rows.map((o) => o.id)).toEqual([instances[0].id, detached.id]);
            const stopped = eight({ series: { ...SERIES, id: 'series-b', stopped: true } });
            expect(owedAnswers(stopped, clock, 'org-1', ALL)).toMatchObject({ more: stopped.length - OWED_SHOWN });
        });

        it('more counts rows: two series and two single operations show three and say one more', () => {
            const other = { ...SERIES, id: 'series-c' };
            const singles = [op(at('2026-11-16T20:00:00Z')), op(at('2026-11-17T20:00:00Z'))];
            const hourLater = eight({ series: other }).map((o) => ({ ...o, scheduledStart: new Date(Date.parse(o.scheduledStart ?? '') + 3_600_000).toISOString() }));
            const r = owedAnswers([...eight(), ...hourLater, ...singles], clock, 'org-1', ALL);
            expect(r.rows.map((o) => o.id)).toEqual([singles[0].id, singles[1].id, r.rows[2].id]);
            expect(r.rows[2].series?.id).toBe('series-a');
            expect(r.more).toBe(1);
        });
    });
});

describe('yourMonth', () => {
    it('counts what the viewer flew this month and what they are in that is still ahead', () => {
        const ops = [
            flown('2026-11-03T20:00:00Z'), flown('2026-11-10T20:00:00Z'),
            flown('2026-10-28T20:00:00Z'),                                        // another month
            flown('2026-11-05T20:00:00Z', { viewer: { staff: false, deputy: false, onRoster: false }, seatSummary: { claimed: 1, total: 6, mine: null } }), // not theirs
            op({ ...at('2026-11-20T20:00:00Z'), viewer: { staff: false, deputy: false, onRoster: true }, myIntent: 'in' }),
            op({ ...at('2026-11-22T20:00:00Z'), myIntent: 'in' }),
            op({ ...at('2026-11-25T20:00:00Z'), myIntent: 'maybe' }),            // an answer, not in
            op({ ...at('2026-11-14T20:00:00Z'), myIntent: 'in' }),               // passed: late, not coming up
            op({ ...at('2026-11-21T20:00:00Z'), withheld: 'code' }),             // a code: off its roster
        ];
        expect(yourMonth(ops, clock, NOV, 'org-1', ALL)).toEqual({ flown: 2, comingUp: 2 });
    });

    it('nothing this month, with the list whole, is a real 0', () => {
        expect(yourMonth([], clock, NOV, 'org-1', ALL)).toEqual({ flown: 0, comingUp: 0 });
    });

    it('no window: neither is counted, never 0', () => {
        expect(yourMonth([flown('2026-11-03T20:00:00Z')], clock, NOV, 'org-1', null)).toEqual({ flown: null, comingUp: null });
    });

    it('a closed leg that reaches only into the month: flown is not counted; coming up still is', () => {
        const w: OperationsWindow = { openBefore: 'all', closedFrom: '2026-11-08T00:00:00Z' };
        expect(yourMonth([flown('2026-11-10T20:00:00Z')], clock, NOV, 'org-1', w)).toEqual({ flown: null, comingUp: 0 });
    });

    it('an open leg that stops inside the month: coming up is not counted', () => {
        const w: OperationsWindow = { openBefore: '2026-11-25T00:00:00Z', closedFrom: 'all' };
        expect(yourMonth([], clock, NOV, 'org-1', w)).toEqual({ flown: 0, comingUp: null });
    });

    it('legs that reach past the month on both sides count it', () => {
        const w: OperationsWindow = { openBefore: '2027-02-01T00:00:00Z', closedFrom: '2026-09-01T00:00:00Z' };
        expect(yourMonth([flown('2026-11-03T20:00:00Z')], clock, NOV, 'org-1', w)).toEqual({ flown: 1, comingUp: 0 });
    });

    it('seats unread on one they were on: flown is not counted; flags unread on one ahead: coming up is not counted', () => {
        expect(yourMonth([flown('2026-11-03T20:00:00Z', { seatSummary: null })], clock, NOV, 'org-1', ALL).flown).toBeNull();
        expect(yourMonth([op({ ...at('2026-11-20T20:00:00Z'), viewer: undefined })], clock, NOV, 'org-1', ALL).comingUp).toBeNull();
    });

    it('a day is the viewer\'s: 23:30 UTC on the 30th is December the 1st in Auckland', () => {
        const late = op({ ...at('2026-11-30T23:30:00Z'), myIntent: 'in' });
        expect(yourMonth([late], clock, NOV, 'org-1', ALL).comingUp).toBe(1);
        expect(yourMonth([late], { ...clock, timeZone: 'Pacific/Auckland' }, NOV, 'org-1', ALL).comingUp).toBe(0);
    });
});

describe('the list window', () => {
    it('combines the legs: the earliest last start of a full open leg, the latest last end of a full closed leg', () => {
        const w = windowOfLegs([
            { openFull: true, openLast: '2027-03-01T00:00:00Z', closedFull: true, closedLast: '2026-06-01T00:00:00Z' },
            { openFull: true, openLast: '2027-01-01T00:00:00Z', closedFull: true, closedLast: '2026-08-01T00:00:00Z' },
        ], false);
        expect(w).toEqual({ openBefore: '2027-01-01T00:00:00Z', closedFrom: '2026-08-01T00:00:00Z' });
    });

    it('a short leg vouches for all; a full open leg ending in no start still holds every start', () => {
        expect(windowOfLegs([{ openFull: false, openLast: null, closedFull: false, closedLast: null }], false)).toEqual({ openBefore: 'all', closedFrom: 'all' });
        expect(windowOfLegs([{ openFull: true, openLast: null, closedFull: false, closedLast: null }], false).openBefore).toBe('all');
    });

    it('a full closed leg ending in no end, or cut links, vouch for nothing', () => {
        expect(windowOfLegs([{ openFull: false, openLast: null, closedFull: true, closedLast: null }], false).closedFrom).toBeNull();
        expect(windowOfLegs([{ openFull: false, openLast: null, closedFull: false, closedLast: null }], true)).toEqual({ openBefore: null, closedFrom: null });
    });

    it('lands only as itself: a malformed edge is "cannot tell"', () => {
        expect(pickOperationsWindow({ openBefore: 'all', closedFrom: '2026-08-01T00:00:00Z', extra: 1 })).toEqual({ openBefore: 'all', closedFrom: '2026-08-01T00:00:00Z' });
        expect(pickOperationsWindow({ openBefore: 'everything', closedFrom: 'all' })).toBeNull();
        expect(pickOperationsWindow({ closedFrom: 'all' })).toBeNull();
        expect(pickOperationsWindow(undefined)).toBeNull();
    });

    it('a month is covered with a zone\'s margin on each edge', () => {
        expect(monthCovered({ openBefore: '2026-12-01T00:00:00Z', closedFrom: '2026-11-01T00:00:00Z' }, 2026, 11)).toEqual({ open: false, closed: false });
        expect(monthCovered({ openBefore: '2026-12-01T14:00:00Z', closedFrom: '2026-10-31T10:00:00Z' }, 2026, 11)).toEqual({ open: true, closed: true });
    });
});

describe('the window rides only where the list goes', () => {
    it('the bundle drops it with the list: the same permission and the same module', async () => {
        const { GATED_BUNDLE_SLICES, FEATURE_BUNDLE_SLICES } = await import('../api/query');
        const gate = (key: string) => GATED_BUNDLE_SLICES.filter((g) => g.keys.includes(key)).map((g) => g.perms.join('+'));
        const feature = (key: string) => FEATURE_BUNDLE_SLICES.filter((f) => f.keys.includes(key)).map((f) => f.feature);
        expect(gate('operationsWindow')).toEqual(gate('operations'));
        expect(gate('operationsWindow')).toEqual(['operations:view']);
        expect(feature('operationsWindow')).toEqual(feature('operations'));
        expect(feature('operationsWindow')).toEqual(['operations']);
    }, timeBudget(30_000));
});
