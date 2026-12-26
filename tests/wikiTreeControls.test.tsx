import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';

// =============================================================================
// The tree rail's controls: Add child page only for wiki:add_page (hidden otherwise, never greyed; the real WikiView
// decides it from the permission), Expand all and Collapse all for everyone, the amber dot on a page readers flagged out of
// date, and the keyboard's reorder (Alt+Arrow Up or Down among siblings, for a member who may reorder; never a page listed
// apart, never past either end).
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['wiki:view']),
    pages: [] as unknown[],
    refreshWiki: async () => undefined,
    rpc: async () => ({}),
    noop: () => undefined,
    meta: { returned: 3, cap: 2000, saturated: false, complete: true },
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: {} }),
    home: { wikiHome: { startHere: { state: 'ok', data: null }, featured: { state: 'ok', data: [] }, used: { state: 'ok', data: [] }, needs: { state: 'ok', data: { flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false } }, writers: { state: 'ok', data: { writers: [], more: false } } } },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.noop }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, roleId: 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: ORG_META, isFetching: {}, wikiPages: h.pages, wikiPagesMeta: h.meta, refreshWiki: h.refreshWiki, rpcAction: h.rpc, reorderWikiPages: h.rpc }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: {}, updateWikiHomeConfig: h.rpc }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../services/apiService', () => ({ default: { getWikiHome: async () => h.home, getWikiPage: async () => null, searchWiki: async () => null } }));

import WikiPageTree from '../components/views/wiki/WikiPageTree';
import WikiView from '../components/views/wiki/WikiView';
import { NavigationProvider } from '../contexts/NavigationContext';
import type { WikiPage } from '../types';

const page = (id: string, title: string, parentPageId: string | null, sortOrder: number, extra: Partial<WikiPage> = {}): WikiPage => ({
    id, parentPageId, title, classificationLevel: 0, sortOrder, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', ...extra,
});
const TREE = [
    page('r1', 'Operations', null, 0),
    page('r2', 'Our history', null, 1, { flagged: true }),
    page('r3', 'Reference', null, 2),
    page('c1', 'Search and rescue', 'r1', 0),
    page('c2', 'Convoy', 'r1', 1),
    page('x1', 'Annex', 'hidden-parent', 3, { elsewhere: true }),
];

beforeEach(() => {
    h.perms = new Set(['wiki:view']);
    h.pages = TREE;
});

describe('Add child page is for wiki:add_page only (the real WikiView decides)', () => {
    const mountView = () => render(<NavigationProvider><WikiView /></NavigationProvider>);

    it('without wiki:add_page no row offers it, and nothing is drawn greyed in its place', async () => {
        mountView();
        await screen.findAllByText('Operations');
        expect(screen.queryAllByRole('button', { name: /Add child page/ })).toHaveLength(0);
        expect(screen.queryAllByTitle('Add child page')).toHaveLength(0);
    });

    it('with wiki:add_page every row offers it, and it opens New page under that row', async () => {
        h.perms = new Set(['wiki:view', 'wiki:add_page']);
        mountView();
        await screen.findAllByText('Operations');
        const rail = screen.getByRole('complementary', { name: 'Pages' });
        const adds = within(rail).getAllByRole('button', { name: /Add child page under/ });
        // The three top-level rows and the page listed apart (children are collapsed).
        expect(adds.map((b) => b.getAttribute('aria-label'))).toEqual([
            'Add child page under Operations', 'Add child page under Our history', 'Add child page under Reference', 'Add child page under Annex',
        ]);
        await act(async () => { fireEvent.click(adds[0]); });
        // New page, under the row it was asked from.
        expect(await screen.findByRole('heading', { name: 'New page' })).toBeInTheDocument();
        expect((screen.getByRole('textbox', { name: /Title/ }) as HTMLInputElement).value).toBe('');
        expect((screen.getByLabelText('Parent page') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Operations');
    });
});

describe('the rail reads comfortably', () => {
    it('it is wider (212px from md, 256px from 2xl) and every page name is at the kit\'s body size', async () => {
        render(<NavigationProvider><WikiView /></NavigationProvider>);
        await screen.findAllByText('Operations');
        const rail = screen.getByRole('complementary', { name: 'Pages' });
        const widths = [...rail.classList].filter((c) => /(^|:)w-/.test(c));
        // Not from xl: at 1280px beside the expanded shell a 256px rail leaves the article under the 760px a template
        // page's infobox needs to stand beside its words (styles/wiki.css), so the facts would drop above the prose.
        expect(widths).toEqual(['md:w-[212px]', '2xl:w-[256px]']);
        for (const title of ['Operations', 'Our history', 'Reference', 'Annex']) {
            const name = within(rail).getByText(title);
            expect(name).toHaveClass('text-body');
            expect([...name.classList].filter((c) => /^text-\[/.test(c))).toEqual([]);
        }
    });
});

describe('the tree draws Add child page only for a writer, whoever hands it the act', () => {
    it('an act handed to a tree told its viewer may not add is not drawn', () => {
        const add = vi.fn();
        const { unmount } = render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={() => undefined} onAddChild={add} canEdit={false} />);
        expect(screen.queryAllByRole('button', { name: /Add child page/ })).toHaveLength(0);
        unmount();
        render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={() => undefined} onAddChild={add} canEdit />);
        fireEvent.click(screen.getByRole('button', { name: 'Add child page under Reference' }));
        expect(add).toHaveBeenCalledWith('r3');
    });
});

describe('Expand all and Collapse all', () => {
    it('open every page with children and close them again; both are always there for a tree with children', () => {
        render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={() => undefined} canEdit={false} />);
        expect(screen.queryByText('Search and rescue')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
        expect(screen.getByText('Search and rescue')).toBeInTheDocument();
        expect(screen.getByText('Convoy')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
        expect(screen.queryByText('Search and rescue')).toBeNull();
        expect(screen.getByRole('button', { name: 'Collapse all' })).not.toBeDisabled();
    });

    it('a flat tree draws neither', () => {
        render(<WikiPageTree pages={[page('a', 'Alpha', null, 0), page('b', 'Bravo', null, 1)]} selectedPageId={null} onSelect={() => undefined} canEdit={false} />);
        expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Collapse all' })).toBeNull();
    });
});

describe('the dot', () => {
    it('a page readers flagged out of date carries the amber dot, in words for a screen reader; no other row does', () => {
        render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={() => undefined} canEdit={false} />);
        const dots = screen.getAllByRole('img', { name: 'Flagged out of date' });
        expect(dots).toHaveLength(1);
        expect(dots[0].closest('[data-wiki-tree-row]')?.getAttribute('data-wiki-tree-row')).toBe('r2');
    });
});

describe('the keyboard reorder', () => {
    const titleButton = (title: string) => screen.getByText(title).closest('button') as HTMLElement;

    it('Alt+ArrowDown moves a row one place down among its siblings and sends only the rows that moved', () => {
        const sent: Array<Array<{ id: string; sortOrder: number }>> = [];
        render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={() => undefined} onReorder={(u) => sent.push(u)} canEdit />);
        fireEvent.keyDown(titleButton('Operations'), { key: 'ArrowDown', altKey: true });
        expect(sent).toEqual([[{ id: 'r2', sortOrder: 0 }, { id: 'r1', sortOrder: 1 }]]);
        fireEvent.keyDown(titleButton('Reference'), { key: 'ArrowUp', altKey: true });
        expect(sent[1]).toEqual([{ id: 'r3', sortOrder: 1 }, { id: 'r2', sortOrder: 2 }]);
        expect(screen.getByRole('status').textContent).toBe('Reference moved up.');
    });

    it('nothing moves past either end, without Alt, for a page listed apart, or for a member who may not reorder', () => {
        const sent: unknown[] = [];
        const { unmount } = render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={() => undefined} onReorder={(u) => sent.push(u)} canEdit />);
        fireEvent.keyDown(titleButton('Operations'), { key: 'ArrowUp', altKey: true });
        fireEvent.keyDown(titleButton('Reference'), { key: 'ArrowDown', altKey: true });
        fireEvent.keyDown(titleButton('Our history'), { key: 'ArrowDown' });
        fireEvent.keyDown(titleButton('Annex'), { key: 'ArrowUp', altKey: true });
        expect(sent).toEqual([]);
        unmount();
        const select: string[] = [];
        render(<WikiPageTree pages={TREE} selectedPageId={null} onSelect={(p) => select.push(p.id)} canEdit={false} />);
        fireEvent.keyDown(titleButton('Operations'), { key: 'ArrowDown', altKey: true });
        expect(titleButton('Operations').getAttribute('aria-keyshortcuts')).toBeNull();
        fireEvent.click(titleButton('Operations'));
        expect(select).toEqual(['r1']);
    });
});
