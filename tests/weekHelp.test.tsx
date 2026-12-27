import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// The week's own card, drawn for every member and never for a Client (by the Client ROLE ID, not a role's name); the help
// panel picks it on the week. British, no em dash, and the card names no act the page lacks.
// =============================================================================

const h = vi.hoisted(() => ({
    user: { id: 7, roleId: 4, role: 'Member' } as { id: number; roleId: number; role: string } | null,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: h.user }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: () => ({ enabled: true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { noteForView, noteOn } = await import('../lib/help/howItWorksNotes');

afterEach(() => { cleanup(); h.user = { id: 7, roleId: 4, role: 'Member' }; });

const weekText = (): string => {
    render(<HowItWorksNotes />);
    return (document.querySelector('[data-help="week"]')?.textContent ?? '').replace(/\s+/g, ' ');
};

describe('How it works: the week', () => {
    it('the week reads its own card; a Client never does (noteOn by the Client role id)', () => {
        expect(noteForView('week', false)).toBe('week');
        const gate = { isClient: false, moduleOn: () => true, governmentsEnabled: true, canOpenConsole: false, marketplaceOpen: true };
        expect(noteOn('week', gate)).toBe(true);
        expect(noteOn('week', { ...gate, isClient: true })).toBe(false);
    });

    it('says where it is, the three scopes, the zone, the strip, the tags, the honesty and that nothing is changed from it', () => {
        const t = weekText();
        for (const s of ['My week', 'Mine', 'My unit', 'Org', 'Me › Settings', 'Marked free', 'Reply', 'Vote', 'Tight', 'Try again', 'At least', 'Press a row to open it']) {
            expect(t, s).toContain(s);
        }
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        expect(t).not.toMatch(/Subscribe/);
    });

    it('is drawn for a member and never for a Client by the Client role id', () => {
        expect(weekText()).not.toBe('');
        cleanup();
        h.user = { id: 8, roleId: 1, role: 'Member' };
        expect(weekText()).toBe('');
        cleanup();
        h.user = { id: 9, roleId: 5, role: 'Client' };
        expect(weekText()).not.toBe('');
    });
});
