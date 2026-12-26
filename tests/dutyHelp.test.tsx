import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// The duty modes in the field manual and on the 16.0 changelog, as built
// =============================================================================
// How it works: duty entry names the four settings in the ladder's order, each in plain words, and the place an admin
// chooses one (the console's own words, placeOf). The v15 claims it replaced are gone: no sidebar toggle, no automatic
// switch-off after minutes of inactivity. The 16.0 card carries one duty line after People Ops'. British, no em dash.
// =============================================================================

const h = vi.hoisted(() => ({ fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: null }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: () => ({ enabled: true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { placeOf } = await import('../lib/adminConsole/pages');
const { DUTY_SETTING_NAME } = await import('../lib/db/uplift/steps/duty');

afterEach(cleanup);

const flat = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ');

describe("How it works: duty entry", () => {
    it('names the four settings in order, each in plain words, and where an admin chooses one', () => {
        render(<HowItWorksNotes />);
        const entry = document.querySelector('[data-help="duty"]');
        expect(entry).not.toBeNull();
        const items = Array.from(entry!.querySelectorAll('li')).map((li) => flat(li.textContent));
        expect(items.map((t) => t.split(':')[0])).toEqual(['Off', 'Availability', 'Elements', 'Watches']);
        expect(items[1]).toContain('Go on duty');
        expect(items[1]).toContain('three hours');
        expect(items[2]).toMatch(/^Elements: Availability, plus crews\./);
        expect(items[2]).toContain('Form a crew');
        expect(items[3]).toMatch(/^Watches: Elements, plus a weekly rota\./);
        expect(items[3]).toContain('Cover');
        expect(items[3]).toContain('Rota');
        const t = flat(entry!.textContent);
        expect(t).toContain(placeOf('modules'));
        expect(t).toContain(DUTY_SETTING_NAME);
    });

    it('British, no em dash, and none of the v15 claims it replaced', () => {
        render(<HowItWorksNotes />);
        const t = flat(document.querySelector('[data-help="duty"]')?.textContent);
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        const all = flat(document.body.textContent);
        expect(all).not.toMatch(/auto-toggles you|Toggle in the sidebar|ON DUTY in the sidebar/i);
    });
});

describe("the Personnel card's roster entry", () => {
    it("describes the roster as built: By unit or List, the Crew column, the Cover and Rota tabs, and none of v15's", () => {
        render(<HowItWorksNotes />);
        const head = Array.from(document.querySelectorAll('h3')).find((b) => flat(b.textContent).includes('Personnel and People Ops'));
        expect(head).toBeDefined();
        const card = flat(head!.parentElement?.textContent);
        expect(card).toContain('By unit');
        expect(card).not.toMatch(/Hierarchy|\bFlat\b|Hero stats/);
        const t = flat(document.querySelector('[data-help="roster"]')?.textContent);
        for (const w of ['By unit', 'List', 'name, RSI handle and rank', 'Unit and Rank', 'Capability', 'Crew', 'Cover', 'Rota', 'see Duty']) {
            expect(t).toContain(w);
        }
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
    });
});
