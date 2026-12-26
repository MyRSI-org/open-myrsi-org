import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// The Wiki's Tools page. Export and import moved off the console's Data page onto the Wiki's own Tools section, driven
// here through the REAL NavigationProvider, AddressableRecords and WikiView: Tools is a section for wiki:edit_page
// alone (absent without it, never greyed; its address then opens Home), Export rides wiki:edit_page and Import needs
// wiki:add_page AND wiki:edit_page. The console keeps the count and a door here (tests/adminConsole.test.tsx).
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
const rpc = vi.fn(async () => ({ version: 2, pages: [] }));
h.rpc = rpc as unknown as typeof h.rpc;

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.noop, confirm: async () => true }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Editor', roleId: 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
const PAGES = [
    { id: '5a000000-0000-4000-8000-0000000000a1', parentPageId: null, title: 'Alpha page', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' },
    { id: '5a000000-0000-4000-8000-0000000000b2', parentPageId: null, title: 'Bravo page', classificationLevel: 0, sortOrder: 1, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' },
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
import { WIKI_NAV, visibleSections } from '../lib/moduleNav';
import type { ViewGateContext } from '../lib/navManifest';

function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'wiki' ? <WikiView /> : null;
}
const mountAt = (url: string) => {
    window.history.replaceState({}, '', url);
    return render(<NavigationProvider><AddressableRecords /><Shell /></NavigationProvider>);
};
const sectionsNav = () => screen.getByRole('navigation', { name: 'Wiki' });
const gate = (perms: string[], isClient = false): ViewGateContext => ({
    hasPermission: (p) => perms.includes(p), isClient, features: { wiki: { enabled: true } }, governmentsEnabled: false,
});

beforeEach(() => {
    rpc.mockClear();
    h.perms = new Set(['wiki:view']);
});

describe('Tools is a section for wiki:edit_page alone', () => {
    it('the nav lists it only for wiki:edit_page; never for a Client, nor while the Wiki is off', () => {
        const keys = (ctx: ViewGateContext) => visibleSections(WIKI_NAV, ctx).map((s) => s.key);
        expect(keys(gate(['wiki:view']))).toEqual(['home', 'wanted']);
        expect(keys(gate(['wiki:view', 'wiki:add_page']))).toEqual(['home', 'wanted']);
        expect(keys(gate(['wiki:view', 'wiki:edit_page']))).toEqual(['home', 'wanted', 'tools']);
        expect(keys(gate(['wiki:view', 'wiki:edit_page'], true))).toEqual([]);
        expect(keys({ ...gate(['wiki:view', 'wiki:edit_page']), features: { wiki: { enabled: false } } })).toEqual([]);
    });

    it('without wiki:edit_page the address opens Home: no Tools tab, no export, no import', async () => {
        mountAt('/?view=wiki&tab=tools');
        await waitFor(() => expect(sectionsNav()).toBeInTheDocument());
        expect(within(sectionsNav()).queryByRole('button', { name: /Tools/ })).toBeNull();
        expect(screen.queryByTestId('wiki-tools')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
        expect(await screen.findByText('What people use')).toBeInTheDocument();
    });

    it('with wiki:edit_page: the Tools tab is current at its address, Export runs wiki:export_pages, no Import', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page']);
        URL.createObjectURL = vi.fn(() => 'blob:x');
        URL.revokeObjectURL = vi.fn();
        mountAt('/?view=wiki&tab=tools');
        const tools = await screen.findByTestId('wiki-tools');
        // The Wiki reads at the reading width, its hubs too.
        expect(tools).toHaveAttribute('data-page-body', 'read');
        expect(tools).toHaveClass('mx-auto', 'max-w-[820px]');
        expect(within(sectionsNav()).getAllByRole('button', { name: /Tools/ }).some((b) => b.getAttribute('aria-current') === 'page')).toBe(true);
        expect(within(tools).getByRole('region', { name: 'Export' })).toHaveTextContent('The 2 pages you can read');
        expect(within(tools).queryByRole('button', { name: 'Import' })).toBeNull();
        fireEvent.click(within(tools).getByRole('button', { name: 'Export' }));
        await waitFor(() => expect(rpc).toHaveBeenCalledWith('wiki:export_pages', {}));
    });

    it('Import needs wiki:add_page AND wiki:edit_page; its card head is the accent', async () => {
        h.perms = new Set(['wiki:view', 'wiki:edit_page', 'wiki:add_page']);
        mountAt('/?view=wiki&tab=tools');
        const tools = await screen.findByTestId('wiki-tools');
        const importCard = within(tools).getByRole('region', { name: 'Import' });
        expect(within(importCard).getByRole('heading', { name: 'Import' }).className).toMatch(/\btext-accent\b/);
        fireEvent.click(within(importCard).getByRole('button', { name: 'Import' }));
        expect(await screen.findByRole('dialog', { name: 'Import a wiki export' })).toBeInTheDocument();
    });
});
