import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// A wiki reorder moves the row at once, through the kit's usePendingAct, while the write is out; the tree reads again after
// (one forced read) and nothing waits on it; a refused move goes back and the tree says the server's words. Driven through
// the real WikiView, WikiProvider and WikiPageTree, Alt+Arrow Down on a row.
// =============================================================================

const h = vi.hoisted(() => ({
    pages: [] as unknown[],
    treeReads: 0,
    perms: new Set<string>(['wiki:view', 'wiki:edit_page']),
    noop: () => undefined,
    rpc: (async () => ({})) as (action: string, payload: Record<string, unknown>) => Promise<unknown>,
    sent: [] as Array<{ action: string; payload: Record<string, unknown> }>,
    home: { wikiHome: { startHere: { state: 'ok', data: null }, featured: { state: 'ok', data: [] }, used: { state: 'ok', data: [] }, needs: { state: 'ok', data: { flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false } }, writers: { state: 'ok', data: { writers: [], more: false } } } },
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.noop }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Writer', roleId: 2, clearanceLevel: { level: 0 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
const ORG_META = { features: { wiki: { enabled: true } }, clientRoleId: 1 };
const refreshWiki = async () => { h.treeReads += 1; };
const rpcAction = (action: string, payload: Record<string, unknown>) => { h.sent.push({ action, payload }); return h.rpc(action, payload); };
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: ORG_META, isFetching: {}, wikiPages: h.pages, wikiPagesMeta: { returned: h.pages.length, cap: 2000, saturated: false, complete: true }, refreshWiki, rpcAction }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: {}, updateWikiHomeConfig: async () => ({}) }) }));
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
        getServiceRequest: async () => null,
        getOperation: async () => null,
    },
}));

import { NavigationProvider } from '../contexts/NavigationContext';
import WikiView from '../components/views/wiki/WikiView';

const A = '5d000000-0000-4000-8000-0000000000a1';
const B = '5d000000-0000-4000-8000-0000000000b2';
const row = (id: string, title: string, sortOrder: number) => ({ id, parentPageId: null, title, classificationLevel: 0, sortOrder, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'plain' });

const mount = () => render(<NavigationProvider><WikiView /></NavigationProvider>);
const order = () => Array.from(document.querySelector('[data-wiki-tree]')?.querySelectorAll('[data-wiki-tree-row]') ?? []).map((e) => e.getAttribute('data-wiki-tree-row'));
const moveDown = (id: string) => {
    const title = document.querySelector<HTMLElement>(`[data-wiki-tree-row="${id}"] button[aria-keyshortcuts]`)
        ?? document.querySelector<HTMLElement>(`[data-wiki-tree-row="${id}"] button`)!;
    fireEvent.keyDown(title, { key: 'ArrowDown', altKey: true });
};
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

beforeEach(() => {
    window.history.replaceState({}, '', '/');
    h.pages = [row(A, 'Alpha page', 0), row(B, 'Beta page', 1)];
    h.treeReads = 0;
    h.sent = [];
    h.perms = new Set(['wiki:view', 'wiki:edit_page']);
});

describe('a wiki reorder paints first and reconciles after', () => {
    it('the row moves at once while the write is out; one forced read follows the write, and nothing waited on it', async () => {
        mount();
        await waitFor(() => expect(order()).toEqual([A, B]));
        await settle();
        const readsBefore = h.treeReads;
        let land: (v: unknown) => void = () => undefined;
        h.rpc = () => new Promise((r) => { land = r; });

        act(() => moveDown(A));
        expect(order()).toEqual([B, A]);
        await act(async () => { await Promise.resolve(); });
        expect(order()).toEqual([B, A]);
        expect(h.sent).toEqual([{ action: 'wiki:reorder_pages', payload: { pages: [{ id: B, sortOrder: 0 }, { id: A, sortOrder: 1 }] } }]);
        expect(h.treeReads).toBe(readsBefore);

        // The server stored the move; the read after the write is the only read, and the tree stays where it was painted.
        h.pages = [row(A, 'Alpha page', 1), row(B, 'Beta page', 0)];
        await act(async () => { land({}); });
        await settle();
        expect(h.treeReads).toBe(readsBefore + 1);
        expect(order()).toEqual([B, A]);
        expect(document.querySelector('[data-wiki-tree-refusal]')).toBeNull();
    });

    it('a refused move goes back, and the tree says the server\'s words', async () => {
        mount();
        await waitFor(() => expect(order()).toEqual([A, B]));
        await settle();
        const words = 'Pages can be reordered under a parent that holds at most 200 pages. This one holds more.';
        h.rpc = () => Promise.reject(new Error(words));

        await act(async () => { moveDown(A); });
        await settle();
        expect(order()).toEqual([A, B]);
        expect(screen.getByRole('alert')).toHaveTextContent(`Not moved. ${words}`);

        // The next move clears the words.
        h.rpc = async () => ({});
        act(() => moveDown(A));
        expect(document.querySelector('[data-wiki-tree-refusal]')).toBeNull();
    });

    it('a reader who may not reorder moves nothing and sends nothing', async () => {
        h.perms = new Set(['wiki:view']);
        mount();
        await waitFor(() => expect(order()).toEqual([A, B]));
        act(() => moveDown(A));
        expect(order()).toEqual([A, B]);
        expect(h.sent).toEqual([]);
    });
});
