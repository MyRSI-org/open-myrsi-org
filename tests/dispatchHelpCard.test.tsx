import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// dispatch-4 and dispatch-6: Help's Dispatch and Home cards describe v16's screens, and a Client reads no card on Home or
// their requests
// =============================================================================
// The Dispatch card names the request's v16 controls by the screens' own words (Triage with its Urgency, Triage to board,
// Assign lead and Refuse; Responders opening Crew; the Request net; Update status; Complete the request and its outcomes; the
// console's Bring on), the staff card says Needs you. No card carries v15's control names. A Client's Home, My requests and a
// request read no How it works card, and no card anywhere still describes v15's request form or states.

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

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { noteForView, noteOn, HOW_IT_WORKS_NOTES } = await import('../lib/help/howItWorksNotes');

afterEach(() => { cleanup(); });

const flat = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ');
const card = (name: string): string => {
    render(<HowItWorksNotes />);
    return flat(document.querySelector(`[data-help-note="${name}"]`));
};

describe("Help's Dispatch card", () => {
    it("names the request's v16 controls and the console's Bring on by the screens' own words", () => {
        const t = card('dispatch');
        for (const words of [
            'Needs triage', 'Triage', 'Urgency', 'Triage to board', 'Assign lead', 'Immediate assignment', 'Refuse',
            'Responders', 'Crew', 'Lead', 'Request net', 'Update status', 'Complete the request', 'Outcome', 'Completed',
            'Failed · game error', 'Stand down (aborted)', 'UEC earned', 'Medigel (L)', 'After-action report', 'Client conduct',
            'File an intelligence report', 'Log ad-hoc', 'Bring on',
        ]) {
            expect(t, words).toContain(words);
        }
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
    });

    it('the staff card says Needs you', () => {
        expect(card('staff-home')).toContain('Needs you');
    });

    it("no card carries v15's control names", () => {
        render(<HowItWorksNotes />);
        const whole = flat(document.body);
        for (const gone of ['Manage Team', 'Triage Console', 'More options', 'Debrief modal', 'Action Required', 'mission radio channel', 'Status pills']) {
            expect(whole, gone).not.toContain(gone);
        }
    });
});

describe("a Client's Home and requests (dispatch-6)", () => {
    it('read no How it works card: their requests are answers', () => {
        for (const view of ['dashboard', 'requests', 'request-detail']) expect(noteForView(view, true), view).toBeNull();
        // A member's still read the staff cards.
        expect(noteForView('dashboard', false)).toBe('staff-home');
        expect(noteForView('request-detail', false)).toBe('dispatch');
    });

    it("no card a Client may read, nor any card at all, describes v15's request form or its states", () => {
        const gate = { isClient: true, moduleOn: () => true, governmentsEnabled: true, canOpenConsole: false, marketplaceOpen: true };
        const forClient = HOW_IT_WORKS_NOTES.filter((n) => noteOn(n, gate));
        expect(forClient.length).toBeGreaterThan(0);
        render(<HowItWorksNotes />);
        const whole = flat(document.body);
        for (const gone of ['Service Type', 'Threat Level', 'Party Members', 'In-Progress', 'Uplink']) {
            expect(whole, gone).not.toContain(gone);
        }
        // "New Request" is still a sound's and a Discord channel's name; v15's form instruction is what is gone.
        expect(whole).not.toMatch(/click New Request|New Request from the sidebar/i);
    });
});
