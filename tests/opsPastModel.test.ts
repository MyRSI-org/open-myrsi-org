import { describe, it, expect } from 'vitest';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import { opMatches, pastOrder, pastRows, rowCta, rowLaneOf } from '../components/views/operations/centre/centreModel';
import { PAST_WORD, closedOnWords, dayMonthYear } from '../lib/operations/lanes';

// =============================================================================
// The centre's Past, the pure half: which operations it holds, in what order, how it searches and what a row says. The
// read itself is tests/opsPast.test.ts; the screen is tests/opsCentrePast.test.tsx.
// =============================================================================

let n = 0;
const op = (p: Partial<HydratedOperation> & { name: string }): HydratedOperation => ({
    id: `0000${(++n).toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`, ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Concluded, type: OperationType.PvE, description: 'Sweep the belt.', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z', isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [],
    ...p,
} as HydratedOperation);

describe('pastRows', () => {
    it('holds every Concluded operation once, newest close first; an operation with no close last; ties by created, then id', () => {
        const a = op({ name: 'A', activeEndTime: '2026-09-10T20:00:00.000Z' });
        const b = op({ name: 'B', activeEndTime: '2026-09-12T20:00:00.000Z' });
        const c = op({ name: 'C', activeEndTime: null as unknown as string, createdAt: '2026-08-01T00:00:00.000Z' });
        const d = op({ name: 'D', activeEndTime: '2026-09-10T20:00:00.000Z', createdAt: '2026-09-02T10:00:00.000Z' });
        const e = op({ name: 'E', activeEndTime: '2026-09-10T20:00:00.000Z', createdAt: '2026-09-02T10:00:00.000Z' });
        const out = pastRows([a, b], [c, d, e, a]);
        expect(out.map((o) => o.name)).toEqual(['B', ...(e.id > d.id ? ['E', 'D'] : ['D', 'E']), 'A', 'C']);
        expect(new Set(out.map((o) => o.id)).size).toBe(out.length);
    });

    it("the list's copy wins over a page read earlier, and one the list now holds reopened leaves Past", () => {
        const kept = op({ name: 'OLD NAME', activeEndTime: '2026-09-10T20:00:00.000Z' });
        const reopened = op({ name: 'REOPENED', activeEndTime: '2026-09-11T20:00:00.000Z' });
        const fresh = { ...kept, name: 'NEW NAME' };
        const live = { ...reopened, status: OperationStatus.Active };
        expect(pastRows([fresh, live], [kept, reopened]).map((o) => o.name)).toEqual(['NEW NAME']);
    });

    it('anything not Concluded is never Past, and a PIN stub never is (the lanes never show one once it closes)', () => {
        const live = op({ name: 'LIVE', status: OperationStatus.Active });
        const draft = op({ name: 'DRAFT', status: OperationStatus.Planning });
        const stub = { ...op({ name: 'PIN', activeEndTime: '2026-09-10T20:00:00.000Z' }), withheld: 'code' as const };
        const done = op({ name: 'DONE', activeEndTime: '2026-09-10T20:00:00.000Z' });
        expect(pastRows([live, draft, stub, done], [stub]).map((o) => o.name)).toEqual(['DONE']);
    });

    it('pastOrder is the same order over any arrangement', () => {
        const ops = Array.from({ length: 12 }, (_, i) => op({ name: `O${i}`, activeEndTime: i % 4 === 0 ? (null as unknown as string) : `2026-09-${String(10 + (i % 3)).padStart(2, '0')}T20:00:00.000Z`, createdAt: `2026-08-${String(10 + (i % 2)).padStart(2, '0')}T00:00:00.000Z` }));
        const one = [...ops].sort(pastOrder).map((o) => o.id);
        const two = [...ops].reverse().sort(pastOrder).map((o) => o.id);
        expect(two).toEqual(one);
    });
});

describe("Past's search and row", () => {
    it('matches the name, the commander and the briefing, never a withheld operation', () => {
        const o = op({ name: 'OP LANTERN', description: 'Escort the convoy.' });
        expect(opMatches(o, 'lantern')).toBe(true);
        expect(opMatches(o, 'rhea')).toBe(true);
        expect(opMatches(o, 'convoy')).toBe(true);
        expect(opMatches(o, 'nothing')).toBe(false);
        expect(opMatches({ ...o, withheld: 'code' } as HydratedOperation, 'lantern')).toBe(false);
        expect(opMatches(o, '')).toBe(true);
    });

    it('says Closed and the close date with its year in the viewer\'s zone; its call is the debrief, never an answer', () => {
        expect(PAST_WORD).toBe('Closed');
        const o = op({ name: 'X', activeEndTime: '2025-10-12T23:30:00.000Z', viewer: { staff: false, deputy: false, onRoster: false }, myIntent: null });
        expect(closedOnWords(o, 'UTC')).toBe('12 OCT 2025');
        // The viewer's zone decides the day.
        expect(closedOnWords(o, 'Asia/Tokyo')).toBe('13 OCT 2025');
        expect(dayMonthYear(Date.parse('2024-02-29T12:00:00Z'), 'UTC')).toBe('29 FEB 2024');
        expect(closedOnWords(op({ name: 'Y', activeEndTime: null as unknown as string, scheduledEnd: undefined }), 'UTC')).toBe('');
        expect(rowLaneOf('past')).toBe('closed');
        expect(rowCta(o, rowLaneOf('past'))).toEqual({ kind: 'debrief' });
    });
});
