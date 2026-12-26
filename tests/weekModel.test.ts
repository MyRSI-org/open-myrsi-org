import { describe, it, expect } from 'vitest';
import {
    WEEK_TIGHT_MS, cellsOf, chosenDayIndexOf, dayCountOf, dayCountWords, freeTrackOf, owedVerbOf, owedVerbsOf, rowTagOf,
    rowsOfDay, tightKeysOf, weekDaysOf, weekRecordKeyOf, weekRowOpens, weekScopesOffered, type WeekKindStanding,
} from '../components/views/week/weekModel';
import { partialPlacesOf } from '../components/views/week/weekWords';
import { encodeWeek } from '../lib/memberProfile';
import { WEEK_KINDS, type WeekRow } from '../lib/week/kinds';
import type { ViewGateContext } from '../lib/viewGates';

// =============================================================================
// The days are the member's zone's, DST-correct; Tight is two of the viewer's own rows that take their time overlapping or
// under 30 minutes apart, Mine only; the owed tag matches by the record a link names; a cell is empty only when every kind
// answered whole; the day's count is a floor while a kind is partial and absent while one failed or is still out.
// =============================================================================

const OP_A = '0b0b0b0b-0000-4000-8000-000000000001';
const OP_B = '0b0b0b0b-0000-4000-8000-000000000002';
const EV_A = '0e0e0e0e-0000-4000-8000-000000000003';
const W_A = '0a0a0a0a-0000-4000-8000-000000000004';

const row = (over: Partial<WeekRow> & Pick<WeekRow, 'kind' | 'id' | 'at'>): WeekRow => ({
    title: 'T', sub: '', endsAt: null, link: `?view=operation-detail&operation=${OP_A}`, mine: true, ...over,
});

// Brisbane has no daylight saving: Monday 23 Nov 2026 00:00 +10:00 is 22 Nov 14:00 UTC.
const FROM = '2026-11-22T14:00:00.000Z';
const ZONE = 'Australia/Brisbane';
const days = () => weekDaysOf(FROM, ZONE) as NonNullable<ReturnType<typeof weekDaysOf>>;

describe('the days are the member\'s zone\'s', () => {
    it('Monday to Sunday on the zone\'s wall clock, from the answer\'s from', () => {
        const d = days();
        expect(d.map((x) => x.day)).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
        expect(new Date(d[0].startsMs).toISOString()).toBe(FROM);
        expect(d[6].endsMs - d[0].startsMs).toBe(7 * 86_400_000);
    });
    it('a week the clocks change in has a 23-hour day (London, 29 March 2026)', () => {
        const d = weekDaysOf('2026-03-23T00:00:00.000Z', 'Europe/London') as NonNullable<ReturnType<typeof weekDaysOf>>;
        expect(d[6].day).toBe('2026-03-29');
        expect(d[6].endsMs - d[6].startsMs).toBe(23 * 3_600_000);
    });
    it('a from that is not the zone\'s Monday midnight is not read (never a shifted week)', () => {
        expect(weekDaysOf('2026-11-23T00:00:00.000Z', ZONE)).toBeNull();
        expect(weekDaysOf('not a date', ZONE)).toBeNull();
    });
    it('the chosen day: the address\'s day in the week, else today in this week, else Monday', () => {
        const d = days();
        const wed = Date.parse('2026-11-25T03:00:00Z');
        expect(chosenDayIndexOf(d, '2026-11-28', wed)).toBe(5);
        expect(chosenDayIndexOf(d, '2026-12-28', wed)).toBe(2);
        expect(chosenDayIndexOf(d, null, wed)).toBe(2);
        expect(chosenDayIndexOf(d, null, Date.parse('2026-12-25T03:00:00Z'))).toBe(0);
    });
    it('a span from before the day is on the day, marked continued; a point row only on its own day', () => {
        const d = days();
        const span = row({ kind: 'watch', id: W_A, at: '2026-11-24T12:00:00Z', endsAt: '2026-11-25T04:00:00Z' });
        const point = row({ kind: 'event', id: EV_A, at: '2026-11-25T02:00:00Z' });
        expect(rowsOfDay([point, span], d[2]).map((x) => [x.row.id, x.continued])).toEqual([[W_A, true], [EV_A, false]]);
        expect(rowsOfDay([point, span], d[1]).map((x) => x.row.id)).toEqual([W_A]);
        expect(rowsOfDay([point, span], d[3])).toEqual([]);
    });
});

describe('Tight is derived in the browser, Mine only', () => {
    const op = row({ kind: 'operation', id: OP_A, at: '2026-11-28T10:00:00Z', endsAt: '2026-11-28T12:00:00Z' });
    const near = row({ kind: 'event', id: EV_A, at: new Date(Date.parse('2026-11-28T12:00:00Z') + WEEK_TIGHT_MS - 60_000).toISOString() });
    it('two of the viewer\'s own rows under 30 minutes apart are both Tight', () => {
        expect([...tightKeysOf([op, near], 'mine')].sort()).toEqual([`event:${EV_A}`, `operation:${OP_A}`]);
    });
    it('30 minutes apart or more is not Tight; an overlap is', () => {
        const far = { ...near, at: new Date(Date.parse('2026-11-28T12:00:00Z') + WEEK_TIGHT_MS).toISOString() };
        expect(tightKeysOf([op, far], 'mine').size).toBe(0);
        const overlap = row({ kind: 'watch', id: W_A, at: '2026-11-28T11:00:00Z', endsAt: '2026-11-28T15:00:00Z' });
        expect(tightKeysOf([op, overlap], 'mine').size).toBe(2);
    });
    it('never in My unit or The org; never a row that is not the viewer\'s own, a cancelled one, a shift or a date', () => {
        expect(tightKeysOf([op, near], 'org').size).toBe(0);
        expect(tightKeysOf([op, near], 'unit').size).toBe(0);
        expect(tightKeysOf([op, { ...near, mine: false }], 'mine').size).toBe(0);
        expect(tightKeysOf([op, { ...near, status: 'Cancelled' }], 'mine').size).toBe(0);
        const shift = row({ kind: 'shift', id: W_A, at: '2026-11-28T09:00:00Z', endsAt: '2026-11-28T20:00:00Z' });
        expect(tightKeysOf([op, shift], 'mine').size).toBe(0);
        const edge = row({ kind: 'government', id: 'election:1:voting_opens', at: '2026-11-28T12:05:00Z' });
        expect(tightKeysOf([op, edge], 'mine').size).toBe(0);
    });
});

describe('the owed tag matches by the record a link names', () => {
    const op = row({ kind: 'operation', id: OP_A, at: '2026-11-28T10:00:00Z' });
    it('an owed row on the same operation (another tab) tags it; another operation\'s does not', () => {
        const verbs = owedVerbsOf([{ link: `?view=operation-detail&operation=${OP_A}&tab=seats`, verb: 'Answer' }]);
        expect(owedVerbOf(op, verbs)).toBe('Answer');
        expect(owedVerbOf({ link: `?view=operation-detail&operation=${OP_B}` }, verbs)).toBeNull();
    });
    it('a Government record matches by kind and id; a page with no record never matches', () => {
        const verbs = owedVerbsOf([{ link: '?view=government&page=bills&bill=7', verb: 'Vote' }]);
        expect(owedVerbOf({ link: '?view=government&page=bills&bill=7' }, verbs)).toBe('Vote');
        expect(owedVerbOf({ link: '?view=government&page=bills&bill=8' }, verbs)).toBeNull();
        expect(owedVerbOf({ link: '?view=government&page=motions&motion=7' }, verbs)).toBeNull();
        expect(weekRecordKeyOf('?view=logistics-era')).toBeNull();
        expect(weekRecordKeyOf('roster')).toBeNull();
    });
    it('a record owed twice keeps the specific verb over Needs you; null owed tags nothing', () => {
        const link = `?view=operation-detail&operation=${OP_A}`;
        expect(owedVerbOf(op, owedVerbsOf([{ link, verb: 'Needs you' }, { link, verb: 'Answer' }]))).toBe('Answer');
        expect(owedVerbOf(op, owedVerbsOf(null))).toBeNull();
        expect(owedVerbOf(op, owedVerbsOf(undefined))).toBeNull();
    });
    it('the tag: the owed verb, else Tight, else the status word', () => {
        const verbs = owedVerbsOf([{ link: `?view=operation-detail&operation=${OP_A}`, verb: 'Answer' }]);
        const tight = new Set([`operation:${OP_A}`]);
        expect(rowTagOf({ ...op, status: 'Scheduled' }, verbs, tight)).toEqual({ kind: 'owed', word: 'Answer' });
        expect(rowTagOf({ ...op, status: 'Scheduled' }, new Map(), tight)).toEqual({ kind: 'tight', word: 'Tight' });
        expect(rowTagOf({ ...op, status: 'Scheduled' }, new Map(), new Set())).toEqual({ kind: 'status', word: 'Scheduled' });
        expect(rowTagOf(op, new Map(), new Set())).toBeNull();
    });
});

describe('the cells and the count are honest about the read', () => {
    const sat = row({ kind: 'event', id: EV_A, at: '2026-11-28T02:00:00Z' });
    const whole: WeekKindStanding[] = ['server', 'server'];
    it('a day with a row is filled in its first row\'s kind; an empty day is empty only when every kind answered whole', () => {
        const cells = cellsOf(days(), [sat], whole);
        expect(cells[5]).toEqual({ day: '2026-11-28', index: 5, state: 'filled', kind: 'event' });
        expect(cells[0].state).toBe('empty');
    });
    it('a partial or failed kind makes an empty day Not known; a kind still out makes it pending', () => {
        expect(cellsOf(days(), [sat], ['server', 'partial'])[0].state).toBe('unknown');
        expect(cellsOf(days(), [sat], ['server', 'failed'])[0].state).toBe('unknown');
        expect(cellsOf(days(), [sat], ['server', 'pending'])[0].state).toBe('pending');
        expect(cellsOf(days(), [sat], ['pending', 'failed'])[0].state).toBe('unknown');
        expect(cellsOf(days(), [sat], ['server', 'failed'])[5].state).toBe('filled');
        // Partial while another kind is out: pending, never hatched before the last call lands.
        expect(cellsOf(days(), [sat], ['partial', 'pending'])[0].state).toBe('pending');
        expect(cellsOf(days(), [sat], ['pending', 'server', 'partial'])[0].state).toBe('pending');
    });
    it('the count: a floor while partial, none while failed or still out', () => {
        expect(dayCountOf(4, whole)).toEqual({ n: 4, floor: false });
        expect(dayCountOf(12, ['server', 'partial'])).toEqual({ n: 12, floor: true });
        expect(dayCountOf(12, ['partial', 'failed'])).toBeNull();
        expect(dayCountOf(12, ['server', 'pending'])).toBeNull();
        // A partial kind while another is still out: no floor; the count is absent until the last call lands.
        expect(dayCountOf(12, ['partial', 'pending'])).toBeNull();
        expect(dayCountOf(12, ['pending', 'partial', 'server'])).toBeNull();
    });
    it('the count in words, by scope', () => {
        expect(dayCountWords({ n: 4, floor: false }, 'mine', null)).toBe('4 things touch you');
        expect(dayCountWords({ n: 1, floor: false }, 'mine', null)).toBe('1 thing touches you');
        expect(dayCountWords({ n: 4, floor: false }, 'unit', 'Vanguard')).toBe('4 things for Vanguard');
        expect(dayCountWords({ n: 12, floor: false }, 'org', null)).toBe('12 things');
        expect(dayCountWords({ n: 12, floor: true }, 'org', null)).toBe('At least 12 things');
        // The verb agrees with the number, floor or not.
        expect(dayCountWords({ n: 1, floor: true }, 'mine', null)).toBe('At least 1 thing touches you');
        expect(dayCountWords({ n: 2, floor: true }, 'mine', null)).toBe('At least 2 things touch you');
    });
});

describe('the free track and the scopes offered', () => {
    it('the declared week, or null when unread, not asked or none declared', () => {
        expect(freeTrackOf(encodeWeek([1, 0, 0, 0, 0, 2, 1]))).toEqual([1, 0, 0, 0, 0, 2, 1]);
        expect(freeTrackOf(null)).toBeNull();
        expect(freeTrackOf(undefined)).toBeNull();
        expect(freeTrackOf(0)).toBeNull();
    });
    it('My unit only with a unit and the roster', () => {
        expect(weekScopesOffered(4, true)).toEqual(['mine', 'unit', 'org']);
        expect(weekScopesOffered(4, false)).toEqual(['mine', 'org']);
        expect(weekScopesOffered(null, true)).toEqual(['mine', 'org']);
        expect(weekScopesOffered(0, true)).toEqual(['mine', 'org']);
    });
});

describe('the partial foot\'s places open where the viewer may go', () => {
    const people = { selfId: 5, onDirectory: () => true };
    const gate = (allow: boolean): ViewGateContext => ({
        hasPermission: () => allow, isClient: false, governmentsEnabled: allow,
        features: new Proxy({}, { get: () => ({ enabled: allow }) }) as ViewGateContext['features'],
    });

    it('every place is an address that opens for a viewer who may open its module (a bare view key never opens)', () => {
        const places = partialPlacesOf(WEEK_KINDS);
        expect(places.length).toBeGreaterThan(0);
        for (const p of places) expect([p.to, weekRowOpens({ link: p.to }, gate(true), people)]).toEqual([p.to, true]);
    });

    it('none is offered to a viewer who may open none of them', () => {
        for (const p of partialPlacesOf(WEEK_KINDS)) expect([p.to, weekRowOpens({ link: p.to }, gate(false), people)]).toEqual([p.to, false]);
    });

    it('events open the Events tab, operations the board, one place a module', () => {
        expect(partialPlacesOf(['operation', 'event', 'booking', 'loan'])).toEqual([
            { to: '?view=operations', label: 'Open Operations' },
            { to: '?view=operations&tab=events', label: 'Open Events' },
            { to: '?view=fleet', label: 'Open Fleet' },
        ]);
    });
});
