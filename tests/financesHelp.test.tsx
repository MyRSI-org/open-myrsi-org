import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// Finances and the operation's split in the field manual and the 16.0 changelog, as built
// =============================================================================
// HowItWorksNotes draws a Finances entry while the module is on, never for a Client (by the Client role id): every page by the module
// bar's own word, the three settings for who sees the money by their own words (Summary only and what it withholds), the desk's
// filter, statements and the drift check. Operations names the four splits by the pickers' own words, never v15's three modes or a
// permission that does not exist. The 16.0 card carries one line for each, after Fleet. British, no em dash.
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
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: (_t, key) => ({ enabled: key === 'finances' ? h.on : true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { FINANCES_NAV } = await import('../lib/moduleNav');
const { PRESET_WORDS } = await import('../components/views/finances/accounts/accountsModel');
const { PAYOUT_MODE_LABELS, SETTABLE_PAYOUT_MODES } = await import('../lib/operations/payoutModes');
const { placeOf } = await import('../lib/adminConsole/pages');
const { DESK_BANDS, DESK_BAND_WORDS } = await import('../components/views/finances/desk/deskModel');

afterEach(() => { cleanup(); h.on = true; h.user = { id: 7, roleId: 4, role: 'Member' }; });

const flat = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ');
const entry = (name: string): string => {
    render(<HowItWorksNotes />);
    return flat(document.querySelector(`[data-help="${name}"]`));
};

describe("How it works: Finances entry", () => {
    it("names every page by the module bar's own word", () => {
        const t = entry('finances');
        for (const page of FINANCES_NAV.sections.flatMap((s) => s.pages.map((p) => p.label))) expect(t, page).toContain(page);
    });

    it('says the three settings by their own words: what Summary only shows and what it withholds, and what no setting closes', () => {
        const t = entry('finances');
        for (const preset of Object.values(PRESET_WORDS)) expect(t, preset.title).toContain(`${preset.title}:`);
        expect(t).toContain('members see the totals, the categories and their own entries on My money');
        expect(t).toContain('a count of the entries withheld');
        expect(t).toContain("They never see other people's amounts");
        expect(t).toContain('the Treasury and the Ledger stay closed to them');
        expect(t).toContain("An operation's debrief shows its split to whoever can open the operation, under all three");
    });

    it("Names every band of the desk by the desk's own word, and what Awaiting payment holds and its two acts", () => {
        const t = entry('finances');
        const words = DESK_BANDS.map((b) => DESK_BAND_WORDS[b]);
        expect(t).toContain(`Officers work one band at a time: ${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}.`);
        expect(t).toContain('Awaiting payment holds money owed to the org: a fine from a conduct verdict, a Marketplace sale');
        expect(t).toContain('Press Mark paid when the money arrives');
        expect(t).toContain('can Write off a debt that will not be paid');
    });

    it("says the desk's filter: by Who, a payout is its payee's, the count stays the whole desk's", () => {
        const t = entry('finances');
        expect(t).toContain('Filter by Who');
        expect(t).toContain("A payout is its payee's");
        expect(t).toContain("The count at the top stays the whole desk's");
    });

    it("says what a statement writes, that the first can't know the past, and that the platform repairs drift", () => {
        const t = entry('finances');
        for (const words of ['the statement is all that is written', 'one signed correction for exactly the difference', 'That correction is never reversed',
            "A difference can't be filed while anything for that alt waits on the desk", "An alt's first statement can't tell what happened before it",
            'checked against its entries each day', 'someone with the Admin role puts it right']) {
            expect(t, words).toContain(words);
        }
    });

    it('is drawn only while the module is on, and never for a Client', () => {
        expect(entry('finances')).not.toBe('');
        cleanup();
        h.on = false;
        expect(document.querySelector('[data-help="finances"]')).toBeNull();
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="finances"]')).toBeNull();
        cleanup();
        h.on = true;
        h.user = { id: 7, roleId: 1, role: 'Client' };
        render(<HowItWorksNotes />);
        expect(document.querySelector('[data-help="finances"]')).toBeNull();
    });

    it('is British, with no em dash and none of the old entry', () => {
        const t = entry('finances');
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        expect(t).not.toContain('Confirm or Deny');
    });
});

describe("How it works: Operations split", () => {
    it("names the four splits by the pickers' own words, where the weights live, and what settling keeps; no v15 mode or dead permission", () => {
        const t = entry('operations-split');
        for (const mode of SETTABLE_PAYOUT_MODES) expect(t, mode).toContain(`${PAYOUT_MODE_LABELS[mode]}:`);
        expect(t).toContain(`under Operations in ${placeOf('modules')}`);
        for (const words of ['seat they held longest', 'weigh ×1', 'for each hull', 'never take more than half the pool', 'Custom never takes it',
            'Settling keeps the weights and hulls it used']) {
            expect(t, words).toContain(words);
        }
        const whole = flat(document.body);
        expect(whole).not.toContain('Three payout modes');
        expect(whole).not.toContain('operations:manage_finance');
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
    });
});
