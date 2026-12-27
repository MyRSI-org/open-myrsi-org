import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// The How it works card's Quartermaster, Warehouse and Blueprints parts as v16 draws them. Quartermaster names its four pages and
// its acts by their words on screen (Ask, Ask for kit, Issue, Decline, Ask for a reason, Issue kit, Record return), no v15 tab or
// serial number; Warehouse names Withdrawals and Ledger; Blueprints has a part of its own, drawn while the module is on, so an org
// with only Blueprints on still reads the card. Never a Client's (by the Client role id).
// =============================================================================

const h = vi.hoisted(() => ({
    off: new Set<string>(),
    user: { id: 7, roleId: 4, role: 'Member' } as { id: number; roleId: number; role: string } | null,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: h.user }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: (_t, key) => ({ enabled: !h.off.has(String(key)) }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;

afterEach(() => { cleanup(); h.off = new Set(); h.user = { id: 7, roleId: 4, role: 'Member' }; });

const part = (k: string): string | null => {
    const el = document.querySelector(`[data-help="${k}"]`);
    return el ? (el.textContent ?? '').replace(/\s+/g, ' ') : null;
};

describe('How it works: Quartermaster, Warehouse and Blueprints as v16 draws them', () => {
    it("Quartermaster names its four pages and its acts by the screen's words, and no v15 tab or serial number", () => {
        render(<HowItWorksNotes />);
        const t = part('quartermaster') ?? '';
        for (const words of ['Armoury', 'Requests', 'Catalogue', 'My record', 'Ask', 'Request kit', 'Issue', 'Decline', 'Ask for reason', 'Issue kit', 'Record return', 'written off', 'due-back date']) {
            expect(t, words).toContain(words);
        }
        expect(t).not.toMatch(/serial #|Five tabs|Issuances|Settings|Armory|Fulfil/);
    });

    it('Warehouse names Withdrawals and the Ledger, never a movements ledger or serialised kit; the Logistics pages are named', () => {
        render(<HowItWorksNotes />);
        const w = part('warehouse') ?? '';
        expect(w).toContain('Withdrawals:');
        expect(w).toContain('Ledger:');
        expect(w).not.toMatch(/Movements ledger|serialised|Counterpart/);
        const l = part('logistics-pages') ?? '';
        for (const page of ['Overview', 'Below level', 'Movements', 'Places', 'New era']) expect(l, page).toContain(page);
    });

    it('Blueprints has its own part while the module is on; an org with only Blueprints on reads the card titled Blueprints', () => {
        h.off = new Set(['fleet', 'quartermaster', 'warehouse']);
        render(<HowItWorksNotes />);
        const note = document.querySelector('[data-help-note="logistics"]');
        expect(note?.querySelector('h3')?.textContent).toBe('Blueprints');
        const b = part('blueprints') ?? '';
        for (const words of ['Craftable', 'Request craft', 'Requests', 'Registry', 'Register blueprint']) expect(b, words).toContain(words);
        expect(part('quartermaster')).toBeNull();
        expect(part('warehouse')).toBeNull();
        cleanup();
        h.off = new Set(['blueprints']);
        render(<HowItWorksNotes />);
        expect(part('blueprints')).toBeNull();
        expect(part('quartermaster')).not.toBeNull();
    });

    it('a Client (by the Client role id) reads none of it', () => {
        h.user = { id: 8, roleId: 1, role: 'Member' };
        render(<HowItWorksNotes />);
        for (const k of ['logistics-pages', 'quartermaster', 'warehouse', 'blueprints']) expect(part(k), k).toBeNull();
    });

    it('British, no em dash', () => {
        render(<HowItWorksNotes />);
        const all = ['logistics-pages', 'quartermaster', 'warehouse', 'blueprints'].map((k) => part(k) ?? '').join(' ');
        expect(all.length).toBeGreaterThan(200);
        expect(americanSpellings(all)).toEqual([]);
        expect(all).not.toMatch(/—|–/);
    });
});
