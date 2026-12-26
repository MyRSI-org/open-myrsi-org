import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { toUser } from '../lib/db/mappers';
import CertificationsSection from '../components/views/personnel/record/CertificationsSection';
import CommendationsSection from '../components/views/personnel/record/CommendationsSection';

// =============================================================================
// A claim signed by a deleted member keeps its force
// =============================================================================
// A certification or commendation awarded by a member who has since deleted their account reads "assessed by a former
// member" with the date, never their label and never a flag for re-assessment. The roster carries the signer as
// `former: true` (never the deletion time: data-minimised), the record as `byFormer`, and the record's sections say it.

afterEach(cleanup);

describe('the signer, as the roster carries it', () => {
    it('a deleted signer is `former: true` with no deletion time; a live one is as it was; none is Unknown', () => {
        const u = toUser({
            id: 9, organization_id: 'o', name: 'Pilot', role_id: 2,
            certifications: [
                { awarded_at: '2026-09-19T10:00:00Z', awardedBy: { id: 4, name: 'Former member 4821', deleted_at: '2026-10-01T00:00:00Z' }, certification: { id: 1, name: 'Medic' } },
                { awarded_at: '2026-09-20T10:00:00Z', awardedBy: { id: 5, name: 'Rhea Voss', deleted_at: null }, certification: { id: 2, name: 'Pilot' } },
                { awarded_at: '2026-09-21T10:00:00Z', awardedBy: null, certification: { id: 3, name: 'Gunner' } },
            ],
        } as never)!;
        const by = (u.certifications ?? []).map((c) => c.awardedBy as unknown as Record<string, unknown>);
        expect(by[0]).toEqual({ id: 4, name: 'Former member 4821', former: true });
        expect(by[1]).toEqual({ id: 5, name: 'Rhea Voss' });
        expect(by[2]).toEqual({ id: 0, name: 'Unknown' });
    });
});

describe('the record says it in words, with the date', () => {
    const prefs = { timezone: 'UTC' };
    it('a certification assessed by a former member, and a commendation awarded by one', () => {
        render(
            <>
                <CertificationsSection
                    loading={false}
                    prefs={prefs}
                    rows={[{ id: 1, name: 'Medic', awardedAt: '2026-09-19T10:00:00Z', awardedBy: { id: 4, name: 'Former member 4821' }, byFormer: true }]}
                />
                <CommendationsSection
                    loading={false}
                    prefs={prefs}
                    rows={[{ id: 7, name: 'Valour', citation: 'Held the line.', awardedAt: '2026-09-19T10:00:00Z', awardedBy: { id: 4, name: 'Former member 4821' }, byFormer: true }]}
                />
            </>,
        );
        expect(screen.getByText(/^Assessed by a former member, 19 Sept? 2026$/)).toBeInTheDocument();
        expect(screen.getByText(/^Awarded by a former member, 19 Sept? 2026$/)).toBeInTheDocument();
        expect(screen.queryByText('Former member 4821')).toBeNull();
    });
});
