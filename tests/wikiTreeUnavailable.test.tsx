import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// A tree that could not be read is said, on every screen that counts from it. Home's By what you came for reads the
// reader's tree; when its read fails and no tree is held, it says the list is unavailable with Try again (as the rail
// does), never "No page has a template yet.". The Wiki keeps no finder of its own; its Jump is the app's Jump to. Driven
// through the real WikiView and WikiProvider, with refreshWiki reporting the failure the way DataContext does (onFailed).
// =============================================================================

const h = vi.hoisted(() => ({
    pages: [] as unknown[],
    treeFails: true,
    treeReads: 0,
    treeHeld: null as Promise<void> | null,
    perms: new Set<string>(['wiki:view']),
    noop: () => undefined,
    rpc: async () => ({}),
    home: { wikiHome: { startHere: { state: 'ok', data: null }, featured: { state: 'ok', data: [] }, used: { state: 'ok', data: [] }, needs: { state: 'ok', data: { flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false } }, writers: { state: 'ok', data: { writers: [], more: false } } } },
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.noop }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Reader', roleId: 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
const refreshWiki = async (opts?: { onFailed?: () => void }) => { h.treeReads += 1; if (h.treeHeld) await h.treeHeld; if (h.treeFails) opts?.onFailed?.(); };
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: ORG_META, isFetching: {}, wikiPages: h.pages, wikiPagesMeta: h.treeFails ? null : { returned: h.pages.length, cap: 2000, saturated: false, complete: true }, refreshWiki, rpcAction: h.rpc, reorderWikiPages: h.rpc }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: {}, updateWikiHomeConfig: h.rpc }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => h.noop }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiHome: async () => h.home,
        getWikiWanted: async () => ({ wikiWanted: { entries: [], next: null } }),
        getWikiPage: async () => null,
        getWikiBacklinks: async () => null,
        searchWiki: async () => ({ wikiSearch: { pages: [{ id: '5d000000-0000-4000-8000-0000000000a1', title: 'Alpha page', template: 'plain', level: 0, caveatCodes: [], headingId: null, heading: null, snippet: 'alpha words' }], truncated: false, cap: 8, queryUsed: 'alpha' } }),
        getServiceRequest: async () => null,
        getOperation: async () => null,
    },
}));

import { NavigationProvider } from '../contexts/NavigationContext';
import WikiView from '../components/views/wiki/WikiView';
import { JUMP_TO_EVENT } from '../hooks/useJumpTo';

const A = '5d000000-0000-4000-8000-0000000000a1';
const row = (id: string, title: string, template: string) => ({ id, parentPageId: null, title, classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template });

const mount = () => render(<NavigationProvider><WikiView /></NavigationProvider>);
const doors = () => screen.getByRole('region', { name: 'By what you came for' });
/** The rail (and its phone sheet) say the list is unavailable: the rule Home must match. */
const railSaysUnavailable = () => waitFor(() => expect(document.querySelector('[data-wiki-tree-unavailable]')).not.toBeNull());

beforeEach(() => {
    window.history.replaceState({}, '', '/');
    h.pages = [];
    h.treeFails = true;
    h.treeReads = 0;
    h.treeHeld = null;
});

describe('Home: By what you came for counts from the tree', () => {
    it('a failed tree read is unavailable with Try again, never "No page has a template yet."; Try again reads it again', async () => {
        mount();
        await railSaysUnavailable();
        await waitFor(() => expect(within(doors()).getByText('By what you came for is unavailable.')).toBeInTheDocument());
        expect(within(doors()).queryByText('No page has a template yet.')).toBeNull();
        expect(within(doors()).queryByText('No pages yet')).toBeNull();

        h.treeFails = false;
        h.pages = [row(A, 'Alpha page', 'doctrine')];
        const reads = h.treeReads;
        await act(async () => { fireEvent.click(within(doors()).getByRole('button', { name: 'Try again' })); });
        expect(h.treeReads).toBe(reads + 1);
        await waitFor(() => expect(within(doors()).getByText('1 page')).toBeInTheDocument());
        expect(within(doors()).queryByText('By what you came for is unavailable.')).toBeNull();
    });

    it('a list not read yet says neither that it is empty nor that it is unavailable; read and empty, it says so', async () => {
        h.treeFails = false;
        let land = () => {};
        h.treeHeld = new Promise<void>((r) => { land = r; });
        mount();
        await waitFor(() => expect(document.querySelector('[data-wiki-tree-loading]')).not.toBeNull());
        expect(screen.queryByText('No pages yet.')).toBeNull();
        expect(document.querySelector('[data-wiki-tree-unavailable]')).toBeNull();
        await act(async () => { land(); });
        await waitFor(() => expect(screen.getAllByText('No pages yet.').length).toBeGreaterThan(0));
        expect(document.querySelector('[data-wiki-tree-loading]')).toBeNull();
    });

    it('a tree that was read and holds no template still says so in its own words', async () => {
        h.treeFails = false;
        mount();
        await waitFor(() => expect(within(doors()).getByText('No page has a template yet.')).toBeInTheDocument());
        expect(within(doors()).queryByText('By what you came for is unavailable.')).toBeNull();
    });
});

describe('the Wiki keeps no finder of its own', () => {
    it("Ctrl+K inside the Wiki opens no dialog of its own, and every Jump asks for the app's Jump to", async () => {
        mount();
        await railSaysUnavailable();
        const asked = vi.fn();
        window.addEventListener(JUMP_TO_EVENT, asked);
        try {
            await act(async () => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
            expect(screen.queryByRole('dialog')).toBeNull();
            const jumps = screen.getAllByRole('button', { name: /^Jump/ });
            expect(jumps.length).toBeGreaterThan(0);
            for (const b of jumps) fireEvent.click(b);
            expect(asked).toHaveBeenCalledTimes(jumps.length);
            expect(screen.queryByRole('dialog')).toBeNull();
        } finally {
            window.removeEventListener(JUMP_TO_EVENT, asked);
        }
    });
});
