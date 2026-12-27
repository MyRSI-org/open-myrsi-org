import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// Fleet in the field manual and the 16.0 changelog, as built
// =============================================================================
// HowItWorksNotes draws a Fleet entry while the module is on, never for a Client (by the Client role id): where things are (every
// page by the module bar's own words), the claim levels and Retire several, loans and the carried markers, repairs and
// insurance claims, diagrams and readiness. No v15 place survives (Add Ship, the status list, Org Fleet, the drag-pan chart).
// The 16.0 card carries one Fleet line, after Alliances. British, no em dash.
// =============================================================================

// HowItWorksNotes draws an Alliances entry while the module is on, never for a Client (by the Client role id): where things are
// (the Alliances strip on Home for every member, the four pages by the module bar's own words), relationships and the sign
// split, what we share, the inbox, our face and its three rungs, guests. No v15 place survives (the Diplomacy tab, My
// alliances, the health rating, the unread count). The 16.0 card carries one Alliances line. British, no em dash.
// =============================================================================

const h = vi.hoisted(() => ({
    on: true,
    off: new Set<string>(),
    user: { id: 7, roleId: 4, role: 'Member' } as { id: number; roleId: number; role: string } | null,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: h.user }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: (_t, key) => ({ enabled: key === 'fleet' ? h.on : !h.off.has(String(key)) }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { FLEET_NAV } = await import('../lib/moduleNav');

afterEach(() => { cleanup(); h.on = true; h.off = new Set(); h.user = { id: 7, roleId: 4, role: 'Member' }; });

function fleetText(): string {
    render(<HowItWorksNotes />);
    return (document.querySelector('[data-help="fleet"]')?.textContent ?? '').replace(/\s+/g, ' ');
}

describe("How it works: Fleet entry", () => {
    it("names every page by the module bar's own word, the visibility levels, Retire several, loans, repairs, claims and diagrams", () => {
        const t = fleetText();
        for (const heading of ['Where to find it', 'Your hulls and their visibility', 'Loans', 'Repairs and insurance claims', 'Diagrams and readiness']) {
            expect(t, heading).toContain(heading);
        }
        for (const page of FLEET_NAV.sections.flatMap((s) => s.pages.map((p) => p.label))) expect(t, page).toContain(page);
        for (const rung of ['Private', 'Visible', 'Pledged', 'Loanable']) expect(t, rung).toContain(rung);
        expect(t).toContain('Retire several');
        expect(t).toContain('the number of ships typed');
        expect(t).toContain('a loan with no borrower recorded');
        expect(t).toContain('insurance claim');
        expect(t).toContain('Chain of command');
        expect(t).toContain('ORBAT');
    });

    it('British, no em dash, and no v15 place (Add Ship, the status list, Org Fleet, the drag-pan chart)', () => {
        const t = fleetText();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        expect(t).not.toMatch(/Add Ship|Active \/ Stored|Org Fleet|drag-pan|Stacked/);
    });

    it('is drawn only while Fleet is on, and never for a Client by the Client role id', () => {
        h.on = false;
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="fleet"]')).toBeNull();
        cleanup();
        h.on = true;
        h.user = { id: 8, roleId: 1, role: 'Member' };
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="fleet"]')).toBeNull();
        cleanup();
        // A role merely tiered Client that is not the Client role reads it.
        h.user = { id: 9, roleId: 5, role: 'Client' };
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="fleet"]')).not.toBeNull();
    });
});

// The shared card was drawn with an empty body once Fleet's part was hidden and Logistics was off.
function logisticsCard(): { title: string | null; body: string } {
    render(<HowItWorksNotes />);
    const head = Array.from(document.querySelectorAll('h3')).find((e) => /Fleet|Quartermaster|Warehouse/.test(e.textContent ?? ''));
    if (!head) return { title: null, body: '' };
    // The card is the note now, its head the card's title and every section under it (nothing to expand).
    const note = head.closest('[data-help-note]') as HTMLElement;
    const body = Array.from(note.children).filter((c) => c !== head).map((c) => c.textContent ?? '').join(' ');
    return { title: head.textContent, body: body.replace(/\s+/g, ' ').trim() };
}

describe("Help's Fleet, Quartermaster and Warehouse card", () => {
    it('a fresh org (Fleet recorded off, Logistics off by default): no card at all', () => {
        h.on = false;
        h.off = new Set(['logistics', 'quartermaster', 'warehouse']);
        expect(logisticsCard()).toEqual({ title: null, body: '' });
    });

    it('a Client (by the Client role id) in an org with every part on: no card at all, Quartermaster and Warehouse included', () => {
        h.user = { id: 8, roleId: 1, role: 'Member' };
        expect(logisticsCard()).toEqual({ title: null, body: '' });
        cleanup();
        // A role merely tiered Client that is not the Client role reads every part.
        h.user = { id: 9, roleId: 5, role: 'Client' };
        expect(logisticsCard().title).toBe('Fleet, Quartermaster, Warehouse & Blueprints');
    });

    it('a Client (by the Client role id) in an org with Logistics off: no card at all', () => {
        h.off = new Set(['logistics', 'quartermaster', 'warehouse']);
        h.user = { id: 8, roleId: 1, role: 'Member' };
        expect(logisticsCard()).toEqual({ title: null, body: '' });
    });

    it('is titled from the parts it draws, so a Fleet-off org never reads Fleet in its head', () => {
        expect(logisticsCard().title).toBe('Fleet, Quartermaster, Warehouse & Blueprints');
        cleanup();
        h.user = { id: 7, roleId: 4, role: 'Member' };
        h.off = new Set(['logistics', 'quartermaster', 'warehouse']);
        const fleetOnly = logisticsCard();
        expect(fleetOnly.title).toBe('Fleet');
        expect(fleetOnly.body).toContain('Retire several');
        cleanup();
        h.on = false;
        h.off = new Set(['warehouse', 'blueprints']);
        const qmOnly = logisticsCard();
        expect(qmOnly.title).toBe('Quartermaster');
        expect(qmOnly.body).toContain('Record return');
    });
});
