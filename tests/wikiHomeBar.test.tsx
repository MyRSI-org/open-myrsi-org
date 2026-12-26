import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';

// =============================================================================
// "The Jump and Edit Home buttons create an odd sort of right column for wiki pages that are otherwise width constrained."
// Driven through the REAL NavigationProvider, AddressableRecords and WikiView: Jump and Edit home are the Wiki's module
// bar's (ModuleHeader's actions), the home's welcome block holds its words alone (Start here follows them), Edit home is
// drawn on Home only and only for wiki:edit_page (hidden, never greyed), it opens the home's editor and the editor shuts
// when the reader leaves Home.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['wiki:view']),
    rpc: (async () => ({})) as (...a: unknown[]) => Promise<unknown>,
    noop: () => undefined,
    refreshWiki: async () => undefined,
    meta: { returned: 2, cap: 2000, saturated: false, complete: true },
    home: { wikiHome: { startHere: { state: 'ok', data: null }, featured: { state: 'ok', data: [] }, used: { state: 'ok', data: [] }, needs: { state: 'ok', data: { flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false } }, writers: { state: 'ok', data: { writers: [], more: false } } } },
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
const rpc = vi.fn(async () => ({}));
h.rpc = rpc as unknown as typeof h.rpc;

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.noop, confirm: async () => true }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Editor', roleId: 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
const PAGES = [
    { id: '5a000000-0000-4000-8000-0000000000a1', parentPageId: null, title: 'Alpha page', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' },
];
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: ORG_META, isFetching: {}, wikiPages: PAGES, wikiPagesMeta: h.meta, refreshWiki: h.refreshWiki, rpcAction: h.rpc, reorderWikiPages: h.rpc }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: {}, updateWikiHomeConfig: h.rpc, brandingConfig: { name: 'Lyra Org' } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => h.noop }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiPage: async () => null,
        getWikiHome: async () => h.home,
        getWikiWanted: async () => ({ wikiWanted: { entries: [], next: null } }),
        getWikiBacklinks: async () => null,
        searchWiki: async () => ({ wikiSearch: { pages: [], truncated: false, cap: 8, queryUsed: '' } }),
        getServiceRequest: async () => null,
        getOperation: async () => null,
    },
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import WikiView from '../components/views/wiki/WikiView';

function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'wiki' ? <WikiView /> : null;
}
const mountAt = (url: string) => {
    window.history.replaceState({}, '', url);
    return render(<NavigationProvider><AddressableRecords /><Shell /></NavigationProvider>);
};
const bar = () => document.querySelector('[data-module-header]') as HTMLElement;
const welcome = () => document.querySelector('[data-wiki-home-welcome]') as HTMLElement;
const editHome = () => within(bar()).queryByRole('button', { name: 'Edit home' });

beforeEach(() => {
    rpc.mockClear();
    h.perms = new Set(['wiki:view']);
});

describe('Jump and Edit home sit in the Wiki\'s module bar, never in a column beside the home', () => {
    it('a reader: Jump in the bar, no Edit home anywhere, and the welcome block holds no button of the bar\'s', async () => {
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        expect(within(bar()).getByRole('button', { name: 'Jump' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit home' })).toBeNull();
        expect(within(welcome()).queryByRole('button', { name: 'Jump' })).toBeNull();
    });

    it('an editor: Edit home in the bar opens the home\'s editor; Back shuts it and the button returns', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page']);
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        expect(within(welcome()).queryByRole('button', { name: 'Edit home' })).toBeNull();
        fireEvent.click(editHome() as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        expect(editHome()).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        await waitFor(() => expect(editHome()).not.toBeNull());
        expect(document.querySelector('[data-wiki-home-start-here]')).toBeNull();
    });

    it('Edit home is one of the bar\'s other acts: a phone folds it into More (the row keeps Pages, Jump and New page); a reader has no More', async () => {
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        expect(bar().querySelector('[data-module-more]')).toBeNull();
        cleanup();

        h.perms = new Set(['wiki:view', 'wiki:edit_page', 'wiki:add_page']);
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        const more = bar().querySelector('[data-module-more]') as HTMLElement;
        expect(more).not.toBeNull();
        fireEvent.click(more);
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit home' }));
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        expect(bar().querySelector('[data-module-more]')).toBeNull();
        expect(within(bar()).getByRole('button', { name: 'New page' })).toBeInTheDocument();
    });

    it('Edit home is Home\'s alone: another section draws none, and leaving Home shuts the editor', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page']);
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        fireEvent.click(editHome() as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        const sections = screen.getByRole('navigation', { name: 'Wiki' });
        fireEvent.click(within(sections).getByRole('button', { name: /Wanted/ }));
        await waitFor(() => expect(editHome()).toBeNull());
        fireEvent.click(within(sections).getByRole('button', { name: /Home/ }));
        await screen.findByText('What people use');
        expect(document.querySelector('[data-wiki-home-start-here]')).toBeNull();
        expect(editHome()).not.toBeNull();
    });

    it('Home asked again while the home\'s editor is open (Jump to) keeps the editor, so unsaved words stay', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page']);
        function JumpHome() {
            const { openWiki } = useNavigation();
            return <button type="button" onClick={() => openWiki('home')}>jump home</button>;
        }
        window.history.replaceState({}, '', '/?view=wiki');
        render(<NavigationProvider><AddressableRecords /><Shell /><JumpHome /></NavigationProvider>);
        await screen.findByText('What people use');
        fireEvent.click(editHome() as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'jump home' }));
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        expect(editHome()).toBeNull();
    });

    it('New page from the bar shuts the home\'s editor: back from New page, Home opens as read, not mid-edit', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page', 'wiki:add_page']);
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        fireEvent.click(editHome() as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        fireEvent.click(within(bar()).getByRole('button', { name: 'New page' }));
        const back = await screen.findByRole('button', { name: 'Back' });
        fireEvent.click(back);
        await screen.findByText('What people use');
        expect(document.querySelector('[data-wiki-home-start-here]')).toBeNull();
        expect(editHome()).not.toBeNull();
    });
});

describe('The Wiki bar is one kit size, and its home editor sits under the bar h1', () => {
    it('Jump, New page and Edit home are one ActionButton size (the reader bar), never Edit home the smaller', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page', 'wiki:add_page']);
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        const size = (name: string) => within(bar()).getByRole('button', { name }).className.split(/\s+/).filter((c) => /^(?:px|py|rounded)-|^text-\[/.test(c)).sort().join(' ');
        expect(size('Jump')).toBe(size('Edit home'));
        expect(size('New page')).toBe(size('Edit home'));
    });

    it('the home editor heading is a section of the page (h2), the bar "Wiki" the one h1', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page']);
        mountAt('/?view=wiki');
        await screen.findByText('What people use');
        fireEvent.click(editHome() as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-wiki-home-start-here]')).not.toBeNull());
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Wiki']);
        expect(screen.getByRole('heading', { level: 2, name: 'Edit the home page' })).toBeInTheDocument();
    });
});
