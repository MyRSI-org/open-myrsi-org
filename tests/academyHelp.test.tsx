import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// The Academy in the field manual and the 16.0 changelog, as built
// =============================================================================
// HowItWorksNotes draws an Academy card while the module is on: where things are (the seven pages by hat), taking a course,
// building one (the checks, linking every lesson, frozen in review), running one, and records and certificates (the
// refresh interval in the console's own words, placeOf). The 16.0 card carries one Academy line, which says the courses
// in review went back to their authors and that instructors see their own runs only. British, no em dash, no purple.
// =============================================================================

const h = vi.hoisted(() => ({ academyOn: true, fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: null }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: (_t, key) => ({ enabled: key === 'academy' ? h.academyOn : true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { placeOf } = await import('../lib/adminConsole/pages');

afterEach(() => { cleanup(); h.academyOn = true; });

function academyText(): string {
    render(<HowItWorksNotes />);
    return (document.querySelector('[data-help="academy"]')?.textContent ?? '').replace(/\s+/g, ' ');
}

describe("How it works: Academy entry", () => {
    it('names every page by who sees it, and the rules as built, in the console\'s own place names', () => {
        const t = academyText();
        for (const heading of ['Where to find it', 'Taking a course', 'Building a course', 'Running a course', 'Records and certificates']) {
            expect(t, heading).toContain(heading);
        }
        for (const page of ['Learning', 'Catalogue', 'Instruction', 'Courses', 'Runs', 'Sign-off', 'Records']) expect(t, page).toContain(page);
        expect(t).toContain('every lesson must be linked to what it teaches');
        expect(t).toContain('While it waits for review nobody can change it');
        expect(t).toContain(placeOf('structure.credentials'));
        expect(t).toContain('Request to join');
    });

    it('British, no em dash, and no v15 place (the hub, its tabs)', () => {
        const t = academyText();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        expect(t).not.toMatch(/Course catalog|My Learning|Reporting|Academy Hub/);
    });

    it('is drawn only while the Academy is on', () => {
        h.academyOn = false;
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="academy"]')).toBeNull();
    });
});

describe('How it works: the console', () => {
    it("names the rail's areas as built, from the console's own list: Broadcasts left it for the sidebar", async () => {
        const { CONSOLE_AREAS } = await import('../lib/adminConsole/pages');
        render(<HowItWorksNotes />);
        const t = (document.querySelector('[data-help-note="admin"]')?.textContent ?? '').replace(/\s+/g, ' ');
        expect(t).toContain('The rail has six areas: People, Structure, Modules, Connections, Branding and Server, with Analytics below them.');
        expect(CONSOLE_AREAS.map((a) => a.label)).toEqual(['People', 'Structure', 'Modules', 'Connections', 'Branding', 'Server']);
        expect(t).not.toMatch(/\bBroadcast,/);
    });
});
