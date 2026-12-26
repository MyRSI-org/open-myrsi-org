import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// The Marketplace in the field manual and the 16.0 changelog, as built
// =============================================================================
// HowItWorksNotes draws a Marketplace entry while the module is on: where things are (the five pages by who has them), listing
// something (what backs it; the org's stock, armoury and builds only the org's), offers and contracts (stages, the
// conversation, a reason to end early, a rating each), trading as the org (the switch in the console's own words, money
// expected) and reports (the org's desk, the platform across orgs). No v15 place survives (the board, + New Listing, the
// trader profile and its tiers). The 16.0 card carries one Marketplace line. British, no em dash.
// =============================================================================

const h = vi.hoisted(() => ({ on: true, fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: null }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: (_t, key) => ({ enabled: key === 'marketplace' ? h.on : true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { HELP_ANSWERS: helpAnswers } = await import('../lib/help/answers');
const { placeOf } = await import('../lib/adminConsole/pages');
const { MARKETPLACE_NAV } = await import('../lib/moduleNav');

afterEach(() => { cleanup(); h.on = true; });

function marketplaceText(): string {
    render(<HowItWorksNotes />);
    return (document.querySelector('[data-help="marketplace"]')?.textContent ?? '').replace(/\s+/g, ' ');
}

describe("How it works: Marketplace entry", () => {
    it("names every page by its own word and the rules as built, in the console's own place names", () => {
        const t = marketplaceText();
        for (const heading of ['Where to find it', 'Listing something', 'Offers and contracts', 'Trading as the org', 'Reports']) {
            expect(t, heading).toContain(heading);
        }
        // Every page the module bar offers, by the words the bar uses.
        for (const page of MARKETPLACE_NAV.sections.flatMap((s) => s.pages.map((p) => p.label))) expect(t, page).toContain(page);
        for (const verb of ['List something', 'Make an offer', 'Ask a question']) expect(t, verb).toContain(verb);
        expect(t).toContain(placeOf('modules'));
        expect(t).toContain('money expected');
        expect(t).toContain('Ending one early needs a reason');
    });

    it("List something's answer names the org's seller choice as it is drawn (by the org's name), never a choice called The org", () => {
        const body = helpAnswers.find((a) => a.id === 'list-on-the-marketplace')?.body ?? '';
        expect(body).toContain('Choose your org (shown by its name) under Who is selling');
        expect(body).not.toContain('Choose The org');
    });

    it('Trading as the org and the answer name Who is offering, the org buying or selling into a Wanted listing', () => {
        expect(marketplaceText()).toContain('choose the org under Who is offering in Make an offer');
        expect(helpAnswers.find((a) => a.id === 'list-on-the-marketplace')?.body ?? '').toContain('to offer for your org, choose it under Who is offering');
    });

    it('British, no em dash, and no v15 place (the board, + New Listing, the trader profile, its tiers)', () => {
        const t = marketplaceText();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        expect(t).not.toMatch(/New Listing|Propose Contract|Trader Profile|Guild Master|Marketplace board|in_progress/);
    });

    it('is drawn only while the Marketplace is on', () => {
        h.on = false;
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="marketplace"]')).toBeNull();
    });
});
