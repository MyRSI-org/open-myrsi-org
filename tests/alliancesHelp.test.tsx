import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// Alliances in the field manual and the 16.0 changelog, as built
// =============================================================================
// HowItWorksNotes draws an Alliances entry while the module is on, never for a Client (by the Client role id): where things are
// (Who we fly with on Home for every member, the four pages by the module bar's own words), relationships and the sign
// split, what we share, the inbox, our face and its three rungs, guests. No v15 place survives (the Diplomacy tab, My
// alliances, the health rating, the unread count). The 16.0 card carries one Alliances line. British, no em dash.
// =============================================================================

const h = vi.hoisted(() => ({
    on: true,
    user: { id: 7, roleId: 4, role: 'Member' } as { id: number; roleId: number; role: string } | null,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: h.user }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: (_t, key) => ({ enabled: key === 'alliances' ? h.on : true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { ALLIANCES_NAV } = await import('../lib/moduleNav');

afterEach(() => { cleanup(); h.on = true; h.user = { id: 7, roleId: 4, role: 'Member' }; });

function alliancesText(): string {
    render(<HowItWorksNotes />);
    return (document.querySelector('[data-help="alliances"]')?.textContent ?? '').replace(/\s+/g, ' ');
}

describe("How it works: Alliances entry", () => {
    it('names every page by the module bar\'s own word, how two servers pair, and who signs', () => {
        const t = alliancesText();
        for (const heading of ['Where to find it', 'Pairing', 'What we share', 'Joint operations']) expect(t, heading).toContain(heading);
        for (const page of ALLIANCES_NAV.sections.flatMap((s) => s.pages.map((p) => p.label))) expect(t, page).toContain(page);
        expect(t).toContain('signing for the org');
        expect(t).toContain('Nothing is sent while a switch is off');
    });

    it('British, no em dash, and no v15 place (the Diplomacy tab, My alliances, the health rating, the unread count)', () => {
        const t = alliancesText();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        expect(t).not.toMatch(/Diplomacy tab|My Alliances|My alliances|health rating|Excellent|Hostile|unread/);
    });

    it('is drawn only while Alliances is on, and never for a Client by the Client role id', () => {
        h.on = false;
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="alliances"]')).toBeNull();
        cleanup();
        h.on = true;
        h.user = { id: 8, roleId: 1, role: 'Member' };
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="alliances"]')).toBeNull();
        cleanup();
        // A role merely tiered Client that is not the Client role reads it.
        h.user = { id: 9, roleId: 5, role: 'Client' };
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="alliances"]')).not.toBeNull();
    });
});
