import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { americanSpellings } from './fixtures/britishSpelling';

// =============================================================================
// The Wiki in the field manual and the 16.0 changelog, as built: the two taps, [[, templates and drafts in plain words, the
// onboarding path and Start here, the Tools page, the dossier's Cited by; the console no longer claims the Wiki's tools. The
// 16.0 card carries one Wiki line. British, no em dash.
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

afterEach(cleanup);

describe("How it works: Wiki entry", () => {
    it('says the Wiki as built: the gate, templates, [[, the two taps, drafts, paths and Start here, Tools, Cited by', () => {
        render(<HowItWorksNotes />);
        const t = (document.querySelector('[data-help="wiki"]')?.textContent ?? '').replace(/\s+/g, ' ');
        for (const words of [
            'you read it only when you clear the level and hold every caveat',
            'Plain, Reference, Doctrine, Onboarding or Lore', 'Pages from before v16 are Plain and look as they did',
            'type [[ in the editor', 'This helped and Out of date', 'Mark as checked', 'Nobody sees who marked a page',
            'Drafts:', 'Onboarding paths:', 'Start here', 'first 14 days', "the Wiki's Tools page exports", 'Cited by:',
        ]) expect(t, words).toContain(words);
        expect(americanSpellings(t)).toEqual([]);
        expect(t).not.toMatch(/—|–/);
        // The v15 words are gone: no "below your clearance", no WikiEditor.
        expect(t).not.toMatch(/below your clearance|WikiEditor/);
    });

    it('the console no longer claims the Wiki tools (bulk reclassify, repair orphaned pages)', () => {
        render(<HowItWorksNotes />);
        expect(document.body.textContent).not.toMatch(/bulk reclassify|repair orphaned pages/i);
    });
});
