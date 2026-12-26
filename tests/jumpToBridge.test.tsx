import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// Jump to finds people and held records and bridges to Search. "okon" jumps to Okonkwo in one keystroke; Enter on the last
// row opens Search with the term handed over in memory; at most eight records, the bridge last; an empty field shows the
// recents re-checked on open, Clear empties them; a failed check draws none and says so. The real NavigationProvider and
// SearchProvider; the sources handed in directly.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn(), open: vi.fn(), perms: ['operations:view', 'user:view:roster'] as string[] }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { role: 'Member' }, hasPermission: (p: string) => permissionSatisfied(h.perms, p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: (...a: unknown[]) => h.rpc(...a) } }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { SearchProvider, useSearch } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { JumpToSourcesValueProvider } from '../components/layout/jumpToSourcesContext';
import { addSearchRecent, readRecents, type RecentsScope } from '../hooks/useSearchRecents';
import type { QuickFindCandidate } from '../lib/search/quickFind';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const SCOPE: RecentsScope = { organizationId: 'org-1', memberId: 10 };

const person = (id: number, name: string, handle: string): QuickFindCandidate => ({
    record: { kind: 'member', id: String(id), title: name, sub: 'Lieutenant', link: `?view=member-record&member=${id}`, mono: handle },
    exact: [name, handle], names: [name, handle], at: null,
});

function Probe() {
    const nav = useNavigation();
    const { globalSearchQuery } = useSearch();
    return <><span data-testid="view">{nav.activeView}</span><span data-testid="query">{globalSearchQuery}</span></>;
}

function mount(candidates: QuickFindCandidate[] = []) {
    return render(
        <NavigationProvider>
            <SearchProvider>
                <JumpToSourcesValueProvider value={{ candidates, openLink: h.open, scope: SCOPE }}>
                    <JumpTo />
                </JumpToSourcesValueProvider>
                <Probe />
            </SearchProvider>
        </NavigationProvider>,
    );
}

const labels = () => screen.queryAllByRole('option').map((o) => o.textContent?.replace(/\s+/g, ' ').trim());
const combobox = () => screen.getByRole('combobox');
const openJumpTo = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
const type = (v: string) => fireEvent.change(combobox(), { target: { value: v } });
const key = (k: string) => fireEvent.keyDown(combobox(), { key: k });

beforeEach(() => {
    localStorage.clear();
    h.rpc.mockReset();
    h.open.mockReset();
    h.perms = ['operations:view', 'user:view:roster'];
});

describe('Jump to: people and held records, then the bridge', () => {
    // A held record is offered only when the viewer can open it, as a Search row opens (recordLinkOpens).
    it('a held record the viewer cannot open is never offered: no roster, no person; their own record still opens on me', () => {
        h.perms = ['operations:view'];
        const request = { record: { kind: 'request' as const, id: 'SR-OKON01', title: 'Okon rescue', sub: '', link: '?view=request-detail&request=SR-OKON01' }, exact: [], names: ['Okon rescue'], at: null };
        mount([person(7, 'Mireille Okonkwo', 'MOkonkwo'), person(10, 'Okon Self', 'OkonSelf'), request]);
        openJumpTo();
        type('okon');
        expect(labels()).toEqual(['Okon Self, Lieutenant, PERSON', 'Okon rescue, REQUEST', 'Search everything for “okon”⏎']);
    });

    it('"okon" jumps to Okonkwo in one keystroke, and the record joins the recents', () => {
        mount([person(7, 'Mireille Okonkwo', 'MOkonkwo'), person(8, 'Ruth Narrow', 'RuthN')]);
        openJumpTo();
        type('okon');
        expect(labels()).toEqual(['Mireille Okonkwo, Lieutenant, PERSON', 'Search everything for “okon”⏎']);
        key('Enter');
        expect(h.open).toHaveBeenCalledWith('?view=member-record&member=7');
        expect(readRecents(SCOPE)).toEqual([{ kind: 'member', id: '7' }]);
        expect(document.querySelector('dialog[open]')).toBeNull();
    });

    it('Enter on the last row opens Search with the term handed over, and nothing is opened or held', () => {
        mount([person(7, 'Mireille Okonkwo', 'MOkonkwo')]);
        openJumpTo();
        type('okon');
        key('End');
        key('Enter');
        expect(screen.getByTestId('view').textContent).toBe('search');
        expect(screen.getByTestId('query').textContent).toBe('okon');
        expect(h.open).not.toHaveBeenCalled();
        expect(readRecents(SCOPE)).toEqual([]);
    });

    it('the destinations keep their order and lead; at most eight records follow; the bridge is last', () => {
        mount(Array.from({ length: 12 }, (_, i) => person(i + 1, `Operations Officer ${i + 1}`, `ops${i + 1}`)));
        openJumpTo();
        type('operations');
        const rows = labels();
        expect(rows[0]).toBe('Operations');
        expect(rows.filter((l) => l?.endsWith('PERSON'))).toHaveLength(8);
        expect(rows[rows.length - 1]).toBe('Search everything for “operations”⏎');
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('Jump to: the recents on an empty field', () => {
    it('re-checks once on open, draws only what came back, and Clear empties them', async () => {
        addSearchRecent(SCOPE, { kind: 'member', id: '8' });
        addSearchRecent(SCOPE, { kind: 'member', id: '7' });
        h.rpc.mockResolvedValue({ data: { records: [{ kind: 'member', id: '7', title: 'Mireille Okonkwo', sub: '', link: '?view=member-record&member=7' }], failed: [] } });
        mount();
        openJumpTo();
        await waitFor(() => expect(labels()[0]).toBe('Mireille Okonkwo, PERSON'));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(screen.getByText('RECENT')).toBeInTheDocument();
        expect(screen.queryByText(/could not be checked/i)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
        expect(labels()[0]).toBe('Dashboard');
        expect(readRecents(SCOPE)).toEqual([]);
    });

    it('a failed re-check draws none and says so', async () => {
        addSearchRecent(SCOPE, { kind: 'member', id: '7' });
        h.rpc.mockRejectedValue(new Error('500'));
        mount();
        openJumpTo();
        expect(await screen.findByText('Recent records could not be checked.')).toBeInTheDocument();
        expect(labels().some((l) => l?.endsWith('PERSON'))).toBe(false);
        expect(readRecents(SCOPE)).toEqual([{ kind: 'member', id: '7' }]);
    });
});
