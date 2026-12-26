import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// Help's Operations card describes v16's Operations, and the 16.0 changelog says the lane's pieces
// =============================================================================
// The card names the board's views and lanes, the order's tabs and the header's moves by the screens' own words, the
// calendar's side panel, Administer by its gear, and the debrief; never v15's Live Command, My Status, AAR tab,
// Administer tab, ORBAT or Special Operation toggle. The staff home's op tile no longer sends you to Live Command.
// British, no em dash. The split section stays as it was.

const h = vi.hoisted(() => ({
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7, roleId: 4, role: 'Member' } }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: () => ({ enabled: true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { TAB_ORDER, TAB_WORDS } = await import('../components/views/operations/shell/shellModel');
const { LANE_WORDS } = await import('../lib/operations/lanes');
const { placeOf } = await import('../lib/adminConsole/pages');

afterEach(() => { cleanup(); });

const flat = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ');
const card = (name: string): string => {
    render(<HowItWorksNotes />);
    return flat(document.querySelector(`[data-help-note="${name}"]`));
};

describe("Help's Operations card", () => {
    it('names the board, its lanes, the order\'s tabs and the header\'s moves by the screens\' own words', () => {
        const t = card('operations');
        for (const view of ['List', 'Lanes', 'Calendar', 'Events']) expect(t, view).toContain(view);
        for (const lane of Object.values(LANE_WORDS)) expect(t, lane).toContain(lane);
        for (const tab of TAB_ORDER) expect(t, tab).toContain(TAB_WORDS[tab]);
        for (const move of ['Publish', 'Go live', 'Close', 'Reopen']) expect(t, move).toContain(move);
        for (const words of ["I'm in", 'Maybe', "Can't", 'You owe an answer', 'Pass', 'Administer', 'Save as a template', 'Start from a template',
            'Tell Discord', 'Who can see it', 'Add to calendar', 'Make this repeat', `under Operations in ${placeOf('modules')}`]) {
            expect(t, words).toContain(words);
        }
    });

    it('says nothing of v15\'s screens, anywhere in the manual', () => {
        const t = card('operations');
        for (const gone of ['Live Command', 'My Status', 'AAR', 'Administer tab', 'ORBAT', 'Special Operation', 'RSVP', 'upvote', '4-digit PIN']) {
            expect(t, gone).not.toContain(gone);
        }
        const whole = flat(document.body);
        expect(whole).not.toContain('Live Command');
        expect(whole).not.toContain('My Status');
        expect(flat(document.querySelector('[data-help-note="staff-home"]'))).toContain('open it on its Live tab');
    });

    it('keeps the split section, and reads British with no em dash', () => {
        const t = card('operations');
        expect(document.querySelector('[data-help-note="operations"] [data-help="operations-split"]')).not.toBeNull();
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
    });
});
