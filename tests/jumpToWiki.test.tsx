import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// =============================================================================
// The Wiki's own quick jump is gone (three quick finders become one); Jump to is the Wiki's jump. Inside the Wiki the
// reader's pages lead, ranked as the Wiki ranks them (wikiJumpModel on the ladder), as console pages lead inside the
// console; outside it a held page is a record like any other, after the destinations. The newest pages lead an empty field
// inside the Wiki, after the recents. A page opens at its own address and joins the recents.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn(), open: vi.fn(), gov: false }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { role: 'Member' }, hasPermission: (p: string) => permissionSatisfied(['wiki:view', 'user:toggle_duty'], p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { wiki: { enabled: true } } } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.gov } }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: (...a: unknown[]) => h.rpc(...a) } }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { SearchProvider } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { SubsetCurrentContext, SubsetWatchContext } from '../contexts/useWatchSubset';
import { createFetchingStore, FetchingContext } from '../contexts/useIsFetching';
import { countingWatch } from './helpers/countingWatch';
import { JumpToSourcesValueProvider } from '../components/layout/jumpToSourcesContext';
import { readRecents, type RecentsScope } from '../hooks/useSearchRecents';
import { pagesById, wikiPageRecord } from '../components/views/wiki/wikiJumpModel';
import type { QuickFindCandidate } from '../lib/search/quickFind';
import type { WikiPage } from '../types';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const SCOPE: RecentsScope = { organizationId: 'org-1', memberId: 10 };
const ID = (n: number) => `5e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, title: string, extra: Partial<WikiPage> = {}): WikiPage => ({
    id: ID(n), parentPageId: null, title, classificationLevel: 0, sortOrder: n, limitingMarkers: [], updatedAt: `2026-10-${String(10 + n).padStart(2, '0')}T00:00:00Z`, ...extra,
});
const PAGES = [
    page(1, 'Organisation'),
    page(2, 'Rescue Wing', { parentPageId: ID(1) }),
    page(3, 'Rescue Wing standing orders'),
    page(4, 'Medical loadouts'),
];
// What JumpToSources builds: the held tree is a record source too, outside the Wiki.
const held = (): QuickFindCandidate[] => [
    { record: { kind: 'member', id: '7', title: 'Rescue Okafor', sub: '', link: '?view=member-record&member=7' }, exact: [], names: ['Rescue Okafor'], at: null },
    ...PAGES.map((p) => ({ record: wikiPageRecord(p, pagesById(PAGES)), exact: [], names: [p.title], at: p.updatedAt })),
];

function GoToWiki() {
    const nav = useNavigation();
    return <button type="button" onClick={() => nav.openWiki('home')}>to the wiki</button>;
}

function mount() {
    return render(
        <NavigationProvider>
            <SearchProvider>
                <JumpToSourcesValueProvider value={{ candidates: held(), wikiPages: PAGES, openLink: h.open, scope: SCOPE }}>
                    <JumpTo />
                    <GoToWiki />
                </JumpToSourcesValueProvider>
            </SearchProvider>
        </NavigationProvider>,
    );
}

const labels = () => screen.queryAllByRole('option').map((o) => o.textContent?.replace(/\s+/g, ' ').trim());
const combobox = () => screen.getByRole('combobox');
const openJumpTo = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
const type = (v: string) => fireEvent.change(combobox(), { target: { value: v } });
const enterWiki = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'to the wiki' })); }); };

beforeEach(() => {
    localStorage.clear();
    h.rpc.mockReset();
    h.open.mockReset();
    h.gov = false;
});

describe('inside the Wiki, its pages lead Jump to', () => {
    it('typed: the pages first, as the Wiki ranks them, then the other records, then the bridge; Enter opens the first page', async () => {
        mount();
        await enterWiki();
        openJumpTo();
        type('rescue');
        expect(labels()).toEqual([
            'Rescue Wing, Organisation, PAGE',
            'Rescue Wing standing orders, PAGE',
            'Rescue Okafor, PERSON',
            'Search everything for “rescue”⏎',
        ]);
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(h.open).toHaveBeenCalledWith(`?view=wiki&page=${ID(2)}`);
        expect(readRecents(SCOPE)).toEqual([{ kind: 'wiki', id: ID(2) }]);
    });

    it('a page lies ahead of a destination its words also name', async () => {
        mount();
        await enterWiki();
        openJumpTo();
        type('org');
        const rows = labels();
        expect(rows[0]).toBe('Organisation, PAGE');
        expect(rows.findIndex((r) => r?.startsWith('Wiki, '))).toBeGreaterThan(0);
    });

    it('the field empty: the newest pages lead the destinations', async () => {
        mount();
        await enterWiki();
        openJumpTo();
        expect(labels().slice(0, 4)).toEqual([
            'Medical loadouts, PAGE',
            'Rescue Wing standing orders, PAGE',
            'Rescue Wing, Organisation, PAGE',
            'Organisation, PAGE',
        ]);
    });

    it('a match inside a word still finds the page (the picker would not offer it)', async () => {
        mount();
        await enterWiki();
        openJumpTo();
        type('dical');
        expect(labels()[0]).toBe('Medical loadouts, PAGE');
    });
});

describe('outside the Wiki, a held page is a record like any other', () => {
    it('the destinations keep the first Enter; the pages come after them, never twice', () => {
        mount();
        openJumpTo();
        type('org');
        const rows = labels();
        expect(rows[0]?.startsWith('Wiki, ')).toBe(true);
        expect(rows.filter((r) => r === 'Organisation, PAGE')).toHaveLength(1);
        expect(rows.indexOf('Organisation, PAGE')).toBeGreaterThan(0);
    });

    it('the field empty offers no page at all', () => {
        mount();
        openJumpTo();
        expect(labels().some((r) => r?.endsWith('PAGE'))).toBe(false);
    });
});

describe('The open palette follows what it shows', () => {
    it('holds a watch on the Wiki tree only while open, and on Government too while Government is on', async () => {
        const w = countingWatch();
        const tree = render(
            <SubsetWatchContext value={w.watch}>
                <NavigationProvider>
                    <SearchProvider>
                        <JumpToSourcesValueProvider value={{ candidates: held(), wikiPages: PAGES, openLink: h.open, scope: SCOPE }}>
                            <JumpTo />
                        </JumpToSourcesValueProvider>
                    </SearchProvider>
                </NavigationProvider>
            </SubsetWatchContext>,
        );
        expect([w.held('wiki'), w.held('government')]).toEqual([0, 0]);
        openJumpTo();
        expect(combobox()).toBeInTheDocument();
        expect([w.held('wiki'), w.held('government')]).toEqual([1, 0]);
        tree.unmount();
        expect(w.held('wiki')).toBe(0);

        h.gov = true;
        const again = render(
            <SubsetWatchContext value={w.watch}>
                <NavigationProvider>
                    <SearchProvider>
                        <JumpToSourcesValueProvider value={{ candidates: held(), wikiPages: PAGES, openLink: h.open, scope: SCOPE }}>
                            <JumpTo />
                        </JumpToSourcesValueProvider>
                    </SearchProvider>
                </NavigationProvider>
            </SubsetWatchContext>,
        );
        openJumpTo();
        expect([w.held('wiki'), w.held('government')]).toEqual([1, 1]);
        again.unmount();
        expect([w.held('wiki'), w.held('government')]).toEqual([0, 0]);
    });
});

// A tree an earlier screen read and left has followed no signal since (a page reclassified, put behind a marker or deleted). The
// open palette offers none of its pages, inside the Wiki or out, until the catch-up under its watch lands; the read's end re-renders
// it. Fails if Jump to offers the held tree while it is not current.
describe('a Wiki tree nothing has followed since it was read', () => {
    it('offers no page until the catch-up lands, then the tree as it came back', async () => {
        const current = { wiki: false };
        const fetching = createFetchingStore();
        render(
            <FetchingContext value={fetching}>
                <SubsetCurrentContext value={(subset) => subset !== 'wiki' || current.wiki}>
                    <NavigationProvider>
                        <SearchProvider>
                            <JumpToSourcesValueProvider value={{ candidates: held(), wikiPages: PAGES, openLink: h.open, scope: SCOPE }}>
                                <JumpTo />
                                <GoToWiki />
                            </JumpToSourcesValueProvider>
                        </SearchProvider>
                    </NavigationProvider>
                </SubsetCurrentContext>
            </FetchingContext>,
        );
        openJumpTo();
        type('rescue');
        expect(labels().filter((r) => r?.endsWith('PAGE'))).toEqual([]);
        expect(labels()).toContain('Rescue Okafor, PERSON');
        fireEvent.keyDown(combobox(), { key: 'Escape' });
        await enterWiki();
        openJumpTo();
        expect(labels().filter((r) => r?.endsWith('PAGE'))).toEqual([]);
        // The catch-up goes out and lands: the tree is current and its end re-renders the palette.
        act(() => { fetching.set('wiki', true); });
        current.wiki = true;
        act(() => { fetching.set('wiki', false); });
        expect(labels()).toEqual([
            'Rescue Wing, Organisation, PAGE',
            'Rescue Wing standing orders, PAGE',
            'Rescue Okafor, PERSON',
            'Search everything for “rescue”⏎',
        ]);
    });
});
