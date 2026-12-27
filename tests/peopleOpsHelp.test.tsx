import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// People Ops in the field manual and the 16.0 changelog, as built
// =============================================================================
// How it works: Personnel card carries People Ops while the module is on: where things are, applying, your own requests (the
// record's header opens Me › Requests with its form), cases and their tiers, onboarding and its verdicts, interviews, the
// ban wall and coming back as a client. Every console place it names is the console's own words (placeOf). The 16.0 card
// carries one People Ops line beside Justice's. British, no em dash, and no "HR" (tests/noHrWordOnScreen.test.ts).
// =============================================================================

const h = vi.hoisted(() => ({ hrOn: true, fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: null }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: (_t, key) => ({ enabled: key === 'hr' ? h.hrOn : true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { placeOf } = await import('../lib/adminConsole/pages');

afterEach(() => { cleanup(); h.hrOn = true; });

/** The People Ops part of the Personnel card (its one wrapper). */
function peopleOpsText(): string {
    render(<HowItWorksNotes />);
    return (document.querySelector('[data-help="people-ops"]')?.textContent ?? '').replace(/\s+/g, ' ');
}

describe("How it works: People Ops entry", () => {
    it('covers each part, as built, in the console\'s own place names', () => {
        const t = peopleOpsText();
        for (const heading of ['People Ops: where things are', 'Openings and applying', 'Your requests: transfers and clearance', 'Cases and conduct', 'Onboarding and probation', 'Interviews', 'Bans, leaving and coming back']) {
            expect(t, heading).toContain(heading);
        }
        for (const section of ['Action required', 'Recruitment', 'Casework', 'Onboarding', 'Openings', 'Manage']) expect(t, section).toContain(section);
        expect(t).toContain('Open My record from your avatar menu and choose Request transfer or Request clearance');
        expect(t).toContain('Routine, Restricted or Sealed');
        expect(t).toContain('Confirm, Extend (once) or Part ways');
        expect(t).toContain(placeOf('people.onboarding'));
        expect(t).toContain(placeOf('people.protocols'));
        expect(t).toContain('an open appeal does not lift the ban');
        expect(t).toContain('they come back as a client');
    });

    it('British, no em dash, no "HR", and no v15 place (the hub, the gazette, the ATS)', () => {
        const t = peopleOpsText();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        // The whole manual, every module on: the old name and its places are gone.
        const all = document.body.textContent ?? '';
        expect(all).not.toMatch(/(?<![-\w])HR(?![-\w])/);
        expect(all).not.toMatch(/HR Hub|Gazette|ATS/);
    });

    it('is drawn only while People Ops is on; the roster and the credentials stay either way', () => {
        h.hrOn = false;
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="people-ops"]')).toBeNull();
        expect(document.body.textContent).toContain('Certifications vs Commendations');
    });
});
