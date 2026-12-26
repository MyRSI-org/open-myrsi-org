// lib/certCurrency.ts. A holding is due at the latest of its award, its last renewal or review, and the interval's
// set time, plus the interval in calendar months (UTC, as 033's functions add them); stale at or after it. Setting
// the interval counts every holder from the change; the bound is 1 to 60.
import { describe, it, expect } from 'vitest';
import {
    DUE_SOON_DAYS, REFRESH_MONTHS_MAX, REFRESH_MONTHS_MIN, addMonthsUtc, certCurrency, certDueAt, isRefreshMonths, isStale,
    nextRefreshInterval, type Holding, type RefreshInterval,
} from '../lib/certCurrency';
import { currencyByMember } from '../lib/db/certCurrency';

const NOW = new Date('2026-10-20T12:00:00.000Z');
const twelve = (setAt: string): RefreshInterval => ({ refreshMonths: 12, refreshSetAt: setAt });

describe('counted from the set time', () => {
    it('a holder awarded long before the interval was set counts from the set time, so nobody wakes up stale', () => {
        const h: Holding = { awardedAt: '2023-01-05T09:00:00.000Z', reviewedAt: null };
        const c = twelve(NOW.toISOString());
        expect(certDueAt(h, c)?.toISOString()).toBe('2027-10-20T12:00:00.000Z');
        expect(certCurrency(h, c, NOW)).toBe('current');
    });
    it('a holder awarded after the set time counts from the award', () => {
        const h: Holding = { awardedAt: '2026-03-01T00:00:00.000Z', reviewedAt: null };
        expect(certDueAt(h, twelve('2026-01-01T00:00:00.000Z'))?.toISOString()).toBe('2027-03-01T00:00:00.000Z');
    });
    it('stale at the due moment, not a millisecond later; due soon within 90 days before it', () => {
        const h: Holding = { awardedAt: '2025-10-20T12:00:00.000Z', reviewedAt: null };
        const c = twelve('2025-01-01T00:00:00.000Z');
        expect(certCurrency(h, c, NOW)).toBe('stale');
        expect(isStale(h, c, NOW)).toBe(true);
        expect(certCurrency(h, c, new Date(NOW.getTime() - 1))).toBe('due_soon');
        expect(certCurrency(h, c, new Date(NOW.getTime() - DUE_SOON_DAYS * 86_400_000))).toBe('due_soon');
        expect(certCurrency(h, c, new Date(NOW.getTime() - DUE_SOON_DAYS * 86_400_000 - 1))).toBe('current');
    });
    it('no interval: never stale, no due date', () => {
        const h: Holding = { awardedAt: '2010-01-01T00:00:00.000Z', reviewedAt: null };
        expect(certDueAt(h, { refreshMonths: null, refreshSetAt: null })).toBeNull();
        expect(certCurrency(h, { refreshMonths: null, refreshSetAt: null }, NOW)).toBe('no_interval');
    });
});

describe('a renewal and a review count from their date', () => {
    const c = twelve('2024-01-01T00:00:00.000Z');
    const stale: Holding = { awardedAt: '2024-06-01T00:00:00.000Z', reviewedAt: null };
    it('a renewal by a fresh award of a held certificate (reviewed_at) makes a stale holding current', () => {
        expect(certCurrency(stale, c, NOW)).toBe('stale');
        const renewed = { ...stale, reviewedAt: '2026-10-19T08:00:00.000Z' };
        expect(certDueAt(renewed, c)?.toISOString()).toBe('2027-10-19T08:00:00.000Z');
        expect(certCurrency(renewed, c, NOW)).toBe('current');
    });
    it("a review (\"Still holds it\") is the same date; an older review than the award does not pull it back", () => {
        expect(certDueAt({ awardedAt: '2026-05-01T00:00:00.000Z', reviewedAt: '2025-05-01T00:00:00.000Z' }, c)?.toISOString())
            .toBe('2027-05-01T00:00:00.000Z');
    });
});

describe('calendar months in UTC, as them', () => {
    it('the day is kept, else the month\'s last; the time of day is kept', () => {
        expect(addMonthsUtc(new Date('2026-01-31T23:30:00.000Z'), 1).toISOString()).toBe('2026-02-28T23:30:00.000Z');
        expect(addMonthsUtc(new Date('2028-01-31T00:00:00.000Z'), 1).toISOString()).toBe('2028-02-29T00:00:00.000Z');
        expect(addMonthsUtc(new Date('2026-08-31T05:00:00.000Z'), 6).toISOString()).toBe('2027-02-28T05:00:00.000Z');
        expect(addMonthsUtc(new Date('2026-03-15T10:00:00.000Z'), 60).toISOString()).toBe('2031-03-15T10:00:00.000Z');
    });
});

describe('the bound and the set time on an edit', () => {
    it('1 to 60 whole months', () => {
        expect([REFRESH_MONTHS_MIN, REFRESH_MONTHS_MAX]).toEqual([1, 60]);
        for (const ok of [1, 12, 60]) expect(isRefreshMonths(ok), String(ok)).toBe(true);
        for (const bad of [0, 61, -1, 1.5, Number.NaN, '12', null]) expect(isRefreshMonths(bad), String(bad)).toBe(false);
        expect(() => nextRefreshInterval({ refreshMonths: null, refreshSetAt: null }, 61, NOW)).toThrow(/1 to 60 months/);
        expect(() => nextRefreshInterval({ refreshMonths: null, refreshSetAt: null }, 0, NOW)).toThrow(/1 to 60 months/);
    });
    it('a new number is set now; the same number keeps its set time; none clears both', () => {
        const prev = twelve('2025-02-02T00:00:00.000Z');
        expect(nextRefreshInterval({ refreshMonths: null, refreshSetAt: null }, 12, NOW)).toEqual(twelve(NOW.toISOString()));
        expect(nextRefreshInterval(prev, 24, NOW)).toEqual({ refreshMonths: 24, refreshSetAt: NOW.toISOString() });
        expect(nextRefreshInterval(prev, 12, NOW)).toBe(prev);
        expect(nextRefreshInterval(prev, null, NOW)).toEqual({ refreshMonths: null, refreshSetAt: null });
    });
});

// The server's per-member reading (lib/db/certCurrency.ts currencyByMember), what the requirement checkers take as
// `certificationIds` and `staleCertificationIds`. A 12-month interval set today leaves every holder current.
describe('each member\'s held and stale certificates', () => {
    const rows = [
        { user_id: 1, certification_id: 41, awarded_at: '2023-01-05T09:00:00.000Z', reviewed_at: null },
        { user_id: 1, certification_id: 42, awarded_at: '2023-01-05T09:00:00.000Z', reviewed_at: null },
        { user_id: 2, certification_id: 41, awarded_at: '2023-01-05T09:00:00.000Z', reviewed_at: '2026-10-01T00:00:00.000Z' },
    ];
    it('a 12-month interval set today leaves every holder current, however old the award', () => {
        const { held, stale } = currencyByMember(rows, new Map([[41, twelve(NOW.toISOString())]]), NOW.getTime());
        expect([...(held.get(1) ?? [])]).toEqual([41, 42]);
        expect(stale.size).toBe(0);
    });
    it('past the interval the holding is stale; a review renews it; a certificate with no interval never is', () => {
        const intervals = new Map([[41, twelve('2024-01-01T00:00:00.000Z')], [42, { refreshMonths: null, refreshSetAt: null }]]);
        const { held, stale } = currencyByMember(rows, intervals, NOW.getTime());
        expect([...(stale.get(1) ?? [])]).toEqual([41]);
        expect(stale.has(2)).toBe(false);
        expect([...(held.get(2) ?? [])]).toEqual([41]);
    });
});
