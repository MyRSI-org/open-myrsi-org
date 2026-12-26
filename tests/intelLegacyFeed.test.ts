import { describe, it, expect } from 'vitest';

// The INTERIM adapter (lib/intelLegacyFeed.ts) from the v16 reads to the v15 shapes still read (the live bulletins,
// the header's figures): nothing widened, it maps only what the server cleared.

import { bulletinAsLegacy, hubStatsOf } from '../lib/intelLegacyFeed';
import type { IntelBulletinRow } from '../lib/intelReads';

describe('a bulletin reads as the v15 board\'s', () => {
    const B: IntelBulletinRow = {
        renewalsUnsighted: 0,
        id: 'b0000000-0000-4000-8000-000000000f03', title: 'Pirates at Yela', body: 'Three ships', severity: 'hostile', threatLevel: 'hostile',
        location: 'Yela', level: 2, markers: [{ id: 7, name: 'NOFORN', code: 'NF' }], durationMinutes: 0, expiresAt: '2026-10-14T12:00:00.000Z',
        filedAt: null, live: true, renewals: 0, lastRenewedAt: null, subject: null, author: { id: 9, name: 'Scout', avatarUrl: null }, own: false,
        sharedWithAllies: false, fromAlly: null, createdAt: '2026-10-14T10:00:00.000Z',
    };

    it('the v16 word mapped to the pill, the author kept (author sees and ends their own), the level and caveats kept', () => {
        expect(bulletinAsLegacy(B)).toMatchObject({ threatLevel: 'High', createdById: 9, classificationLevel: 2, limitingMarkers: [{ id: 7, name: 'NOFORN', code: 'NF' }] });
    });

    it('a stored v15 threat reads as itself; a legacy indefinite one never runs out on the v15 board', () => {
        const v15 = bulletinAsLegacy({ ...B, threatLevel: 'Critical' });
        expect(v15.threatLevel).toBe('Critical');
        expect(Date.parse(v15.expiresAt)).toBeGreaterThan(Date.parse('2100-01-01T00:00:00Z'));
    });
});

describe('the header\'s figures read the Index\'s', () => {
    it('the hub figures come from the Index\'s; none while the records count is unknown (never a guessed 0)', () => {
        const figures = { records: 41, hostile: 2, underWatch: 5, goingStale: 1, total: 9, awaiting: 0, oldestAwaitingAt: null, filedWeek: 3, filedWeekMembers: 2, filedWeekSources: 1 };
        expect(hubStatsOf(figures)).toEqual({ totalReports: 41, criticalCount: 2, recentCount7d: 3 });
        expect(hubStatsOf({ ...figures, records: null })).toBeNull();
    });
});
