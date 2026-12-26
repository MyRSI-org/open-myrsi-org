import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// Justice in the field manual and the 16.0 changelog, as built
// =============================================================================
// How it works: Government card carries Justice: the modes, referral, the bench, hearings, judgments, what the app does and
// what goes to a desk, appeals. Every number it says is the rule's own constant, and every place it names is the console's
// own words (placeOf), so a rule that moves fails here. It is drawn only while Government is on. The 16.0 card carries one
// Justice line. British, no em dash.
// =============================================================================

const h = vi.hoisted(() => ({ govOn: true, fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: null }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: () => ({ enabled: true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.govOn } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { placeOf } = await import('../lib/adminConsole/pages');
const J = await import('../lib/justice');
const { SUSPENSION_MAX_DAYS } = await import('../lib/sanctions');

afterEach(() => { cleanup(); h.govOn = true; });

/** The Justice part of the Government card (its one wrapper). */
function justiceText(): string {
    render(<HowItWorksNotes />);
    return document.querySelector('[data-help="justice"]')?.textContent ?? '';
}

describe("How it works: Justice entry", () => {
    it('covers each part, as built, in the rules\' own numbers and the console\'s own place names', () => {
        const t = justiceText();
        for (const heading of ['Justice: how cases are decided', 'Referral', 'The bench', 'Hearings', 'Judgments', 'What the app does, and what goes to a desk', 'Appeals']) {
            expect(t, heading).toContain(heading);
        }
        expect(J.BENCH_SIZES).toEqual({ tribunal: 3, court: 1 });
        expect(J.SIGNATURES_TO_ENTER.tribunal).toBe(2);
        expect(t).toContain('A Tribunal is three judges, and two of them sign the judgment.');
        expect(t).toContain('A Court is one judge');
        expect(t).toContain(placeOf('modules'));
        expect(t).toContain(`has ${J.DISPUTE_DAYS} days from the decision to Dispute it`);
        expect(t).toContain(`A turn is due in ${J.TURN_HOURS} hours.`);
        expect(t).toContain(`A statement can be changed for ${J.EDIT_MINUTES} minutes.`);
        expect(t).toContain(`A case with no judgment after ${J.LAPSE_DAYS} days lapses.`);
        expect(t).toContain(`appeal once, within ${J.APPEAL_DAYS} days`);
        expect(t).toContain(`for up to ${SUSPENSION_MAX_DAYS} days`);
        expect(t).toContain(J.JUDGMENTS_PUBLISHED_WORDS.replace(/\.$/, ''));
        expect(t).toContain(`It waits in ${placeOf('people.bans')} as Removal recommended.`.replace('It waits', 'it waits'));
        expect(t).toContain('Only conduct in the game goes to the court');
    });

    it('British, no em dash', () => {
        const t = justiceText();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
    });

    it('is drawn only while Government is on', () => {
        h.govOn = false;
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="justice"]')).toBeNull();
        expect(document.body.textContent).not.toContain('Justice: how cases are decided');
    });
});
