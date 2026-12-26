import { describe, it, expect } from 'vitest';
import { AGREEMENT_MIN_OVERLAP, DRIFT_BELOW_RATE } from '../lib/db/sweeps/intel';
import type { IntelBulletinRow, IntelSourceRow } from '../lib/intelReads';
import { sourceLines } from '../components/views/intel/flowsModel';
import {
    AGREEMENT_SHARED_NEEDED, DRIFT_LINE, agreementFigure, agreementOf, agreementScale, agreementWordsOf, lastMeasured, standingDrifts,
} from '../components/views/intel/sources/sourcesModel';
import { HORIZON_MINUTES, HORIZON_TICKS, horizonAt, inForce, liveWords } from '../components/views/intel/bulletins/bulletinsModel';
import { reviewClock } from '../components/views/intel/advisories/advisoriesModel';

// =============================================================================
// x6 (the owner's 1 Dec reading of the Sources and Bulletins boards): the quieter pages' rules, pure. The agreement figure
// is never drawn under the nightly's overlap and never rounds a drifted rate onto the line; a drift offers the tier it came
// down from; the live bulletins run on one scale, the soonest dark first; an advisory's review clock counts whole days.
// =============================================================================

const source = (over: Partial<IntelSourceRow>): IntelSourceRow => ({
    id: 's', tier: 'accepted', partnerOrganizationId: null, partnerName: null, feed: null, setBy: null, setAt: '2026-10-03T10:00:00Z',
    driftReason: null, driftedAt: null, agreementRate: null, agreementOverlap: null, agreementAt: null, ...over,
});

const NOW = Date.parse('2026-11-16T18:50:00Z');
const at = (min: number): string => new Date(NOW + min * 60_000).toISOString();
const bulletin = (over: Partial<IntelBulletinRow>): IntelBulletinRow => ({
    id: 'b', title: 'A bulletin', body: '', severity: 'hostile', threatLevel: 'Critical', location: null, level: 0, markers: [],
    durationMinutes: 120, expiresAt: at(45), filedAt: null, live: true, renewals: 0, renewalsUnsighted: 0, lastRenewedAt: null,
    subject: null, author: null, own: true, sharedWithAllies: false, fromAlly: null, createdAt: at(-75), ...over,
});

describe("the browser's copies of the nightly's numbers", () => {
    it('the overlap a figure needs and the drift line are the sweep\'s own', () => {
        expect(AGREEMENT_SHARED_NEEDED).toBe(AGREEMENT_MIN_OVERLAP);
        expect(DRIFT_LINE).toBe(DRIFT_BELOW_RATE);
    });
});

describe('the agreement figure and its words', () => {
    it('whole percent, except a rate under the line never rounds onto it', () => {
        expect(agreementFigure(0.8387)).toBe('84%');
        expect(agreementFigure(0.4996)).toBe('49.9%');
        expect(agreementFigure(0.495)).toBe('49.5%');
        expect(agreementFigure(0.5)).toBe('50%');
        expect(agreementFigure(0.4949)).toBe('49%');
        expect(agreementFigure(1.2)).toBe('100%');
    });

    it('a measured source says its figure over its overlap; under the overlap never a figure; never measured says so', () => {
        const at0 = '2026-11-16T03:40:00Z';
        const measured = agreementOf({ tier: 'trusted', row: source({ agreementRate: 0.8387, agreementOverlap: 31, agreementAt: at0 }) });
        expect(measured).toMatchObject({ kind: 'measured', figure: '84%', shared: 31, under: false });
        expect(agreementWordsOf(measured)).toBe('84% over 31 shared');
        const thin = agreementOf({ tier: 'review', row: source({ agreementRate: null, agreementOverlap: 6, agreementAt: at0 }) });
        expect(agreementWordsOf(thin)).toBe('Not enough overlap (6 shared, 10 needed)');
        // A rate the row carried anyway under the overlap is still too thin to draw (the server writes none).
        expect(agreementOf({ tier: 'review', row: source({ agreementRate: 0.9, agreementOverlap: 6, agreementAt: at0 }) }).kind).toBe('thin');
        expect(agreementWordsOf(agreementOf({ tier: 'review', row: source({ agreementOverlap: 0, agreementAt: null }) }))).toBe('Not measured yet');
        expect(agreementWordsOf(agreementOf({ tier: 'review', row: null }))).toBe('Not measured yet');
        expect(agreementOf({ tier: 'blocked', row: source({ agreementRate: 0.9, agreementOverlap: 40, agreementAt: at0 }) }).kind).toBe('blocked');
    });

    it('the scale holds only measured sources, highest first; the rest are named off it; a blocked one on neither', () => {
        const a = '2026-11-16T03:40:00Z';
        const lines = sourceLines([
            source({ id: '1', partnerOrganizationId: 'p1', partnerName: 'Lighthouse', tier: 'review', agreementRate: 0.46, agreementOverlap: 12, agreementAt: a }),
            source({ id: '2', partnerOrganizationId: 'p2', partnerName: 'Polaris', tier: 'trusted', agreementRate: 0.84, agreementOverlap: 31, agreementAt: a }),
            source({ id: '3', partnerOrganizationId: 'p3', partnerName: 'Spectrum', tier: 'review', agreementOverlap: 6, agreementAt: a }),
            source({ id: '4', partnerOrganizationId: 'p4', partnerName: 'Gone', tier: 'blocked', agreementRate: 0.9, agreementOverlap: 40, agreementAt: a }),
        ], [{ id: 'f1', label: 'New feed', url: 'https://x.example', syncReports: true, syncWarrants: false, syncBulletins: false, inboundMaxClearance: 0, lastSyncedAt: null, partnerOrganizationId: null, createdAt: a }]);
        const { marks, off } = agreementScale(lines);
        expect(marks.map((m) => [m.name, m.figure, m.under])).toEqual([['Polaris', '84%', false], ['Lighthouse', '46%', true]]);
        expect(off.map((o) => [o.name, o.words])).toEqual([['Spectrum', 'Not enough overlap (6 shared, 10 needed)'], ['New feed', 'Not measured yet']]);
        expect(lastMeasured(lines)).toBe(a);
    });
});

describe('a drift standing', () => {
    it('newest first, Restore one tier up, never a blocked source, the reason as the nightly wrote it', () => {
        const lines = sourceLines([
            source({ id: '1', partnerOrganizationId: 'p1', partnerName: 'Lighthouse', tier: 'review', driftedAt: '2026-11-16T03:40:00Z', driftReason: ' Lowered from Accepted: 5 of 12. ' }),
            source({ id: '2', partnerOrganizationId: 'p2', partnerName: 'Polaris', tier: 'accepted', driftedAt: '2026-11-10T03:40:00Z', driftReason: null }),
            source({ id: '3', partnerOrganizationId: 'p3', partnerName: 'Gone', tier: 'blocked', driftedAt: '2026-11-17T03:40:00Z', driftReason: 'x' }),
            source({ id: '4', partnerOrganizationId: 'p4', partnerName: 'Steady', tier: 'trusted' }),
        ], []);
        const d = standingDrifts(lines);
        expect(d.map((x) => [x.line.name, x.restoreTo, x.reason])).toEqual([
            ['Lighthouse', 'accepted', 'Lowered from Accepted: 5 of 12.'],
            ['Polaris', 'trusted', null],
        ]);
    });
});

describe('in force: the time scale', () => {
    it('the soonest to go dark first, each with its time left; a bulletin with no window has no bar', () => {
        const rows = [
            bulletin({ id: 'late', title: 'Late', expiresAt: at(120) }),
            bulletin({ id: 'open', title: 'Open', durationMinutes: 0, expiresAt: at(100_000) }),
            bulletin({ id: 'soon', title: 'Soon', expiresAt: at(45) }),
            bulletin({ id: 'filed', title: 'Filed', live: false, expiresAt: at(10) }),
            bulletin({ id: 'week', title: 'Week', expiresAt: at(6 * 1440) }),
        ];
        const f = inForce(rows, NOW);
        expect(f.timed.map((t) => [t.b.id, t.left])).toEqual([['soon', '45m'], ['late', '2h'], ['week', '6d']]);
        expect(f.open.map((b) => b.id)).toEqual(['open']);
        const pos = f.timed.map((t) => t.at);
        expect(pos[0]).toBeLessThan(pos[1]);
        expect(pos[1]).toBeLessThan(pos[2]);
        expect(pos[2]).toBeLessThanOrEqual(1);
    });

    it('the scale runs log from now to seven days, each tick in order', () => {
        expect(horizonAt(0)).toBe(0);
        expect(horizonAt(HORIZON_MINUTES)).toBe(1);
        expect(horizonAt(HORIZON_MINUTES * 3)).toBe(1);
        expect(HORIZON_TICKS.map((t) => t.label)).toEqual(['Now', '1h', '6h', '1d', '7d']);
        const ticks = HORIZON_TICKS.map((t) => t.at);
        expect([...ticks].sort((x, y) => x - y)).toEqual(ticks);
        // Logarithmic: the first hour takes a fifth of the scale, not a 168th.
        expect(horizonAt(60)).toBeGreaterThan(0.15);
    });

    it('the count is whole only when the read was: a cut read is a floor, never a total', () => {
        expect(liveWords(1)).toBe('1 bulletin live');
        expect(liveWords(100)).toBe('100 bulletins live');
        expect(liveWords(100, true)).toBe('100+ bulletins live');
        expect(liveWords(1, true)).toBe('1+ bulletins live');
    });
});

describe("an advisory's review clock", () => {
    const DAY = 86_400_000;
    it('whole days left, down; past due in days; nothing rescinded or with no review', () => {
        const created = new Date(NOW - 25 * DAY).toISOString();
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: new Date(NOW + 5 * DAY + 7_200_000).toISOString() }, NOW)).toMatchObject({ words: '5 days left', past: false });
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: new Date(NOW + 30 * 3_600_000).toISOString() }, NOW)?.words).toBe('1 day left');
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: new Date(NOW + 3_600_000).toISOString() }, NOW)?.words).toBe('Under a day left');
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: new Date(NOW - 3_600_000).toISOString() }, NOW)).toMatchObject({ words: 'Past due', past: true, fill: 1 });
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: new Date(NOW - 2 * DAY - 60_000).toISOString() }, NOW)?.words).toBe('2 days past due');
        expect(reviewClock({ open: false, foreign: false, createdAt: created, reviewDueAt: new Date(NOW + DAY).toISOString() }, NOW)).toBeNull();
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: null }, NOW)).toBeNull();
        const half = reviewClock({ open: true, foreign: false, createdAt: new Date(NOW - 10 * DAY).toISOString(), reviewDueAt: new Date(NOW + 10 * DAY).toISOString() }, NOW);
        expect(half?.fill).toBeCloseTo(0.5, 5);
    });

    it("a partner's advisory has no clock, though 024 carried a review date onto it: nobody here keeps it and the nightly never flags it", () => {
        const created = new Date(NOW - 60 * DAY).toISOString();
        const late = new Date(NOW - 12 * DAY - 60_000).toISOString();
        expect(reviewClock({ open: true, foreign: true, createdAt: created, reviewDueAt: late }, NOW)).toBeNull();
        expect(reviewClock({ open: true, foreign: true, createdAt: created, reviewDueAt: new Date(NOW + 5 * DAY).toISOString() }, NOW)).toBeNull();
        // The same row as our own runs its clock.
        expect(reviewClock({ open: true, foreign: false, createdAt: created, reviewDueAt: late }, NOW)?.words).toBe('12 days past due');
    });
});
