import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within, cleanup, act } from '@testing-library/react';

// WHY THIS INVARIANT MATTERS
// --------------------------
// The MDT (Dispatch's lookup) found nothing for the owner. It read ONE page of the Index's search (`q` is a substring of
// the handle, the page ordered by threat word then last contact, 25 rows) and kept only an exact handle: a handle whose
// row sat past the first page, or one typed short of its last letters, read "Nothing on file" though the reader could
// open the file. The look-up now follows the Index's own cursor until the handle's row is found or the search is spent,
// and a handle with no row of its own names the files it may be. It reads only through `intel_index`, the Index's
// per-reader listing rule on the server (clearance, caveats, the Client denial), so it can never show more than the
// reader may read; a viewer without intel:view reads nothing at all. Suggestions ride the same read as the handle is
// typed: debounced, from two letters, a short list, arrows and Enter, Escape closes.

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    getStateSubset: vi.fn(),
    rpc: vi.fn(),
}));

const iso = (v?: string | null) => String(v ?? '');
const FMT = Object.assign(iso, { date: iso, time: iso, prefs: {} });

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', organizationId: 'org-ours' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => FMT,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, rpcAction: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: null, governmentConfig: null }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [], dutyMode: 'off', myShift: null }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: h.getStateSubset } }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const MDTPanel = (await import('../components/views/operations/dispatch/MDTPanel')).default;
const { SubjectChipGateContext } = await import('../components/shared/ui/surface/subjectChipGate');

const uuid = (n: number) => `5ab1ec70-0000-4000-8000-${String(n).padStart(12, '0')}`;
const indexRow = (n: number, handle: string, word: string | null = 'watch', over: Record<string, unknown> = {}) => ({
    id: uuid(n), kind: 'person', handle, word, confidence: null, clearsAll: true, records: 2, lastAt: null, openAdvisory: false, nextStepAt: null, ...over,
});
/** One Index page as the server lands it (the rows, the cursor, the sidecars). */
const page = (rows: unknown[], next: string | null = null) => ({
    intelIndex: rows, intelIndexNext: next, intelIndexMeta: { cap: 100, returned: rows.length, saturated: next !== null, oldestIncludedAt: null },
    intelIndexCounts: {}, intelIndexFigures: {}, intelIndexAbove: 0,
});
const indexCalls = () => h.getStateSubset.mock.calls.map((c) => String(c[0])).filter((q) => q.startsWith('intel_index'));

beforeEach(() => {
    vi.clearAllMocks();
    h.perms = new Set(['intel:view', 'intel:create']);
    h.getStateSubset.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the MDT look-up finds the handle the reader may read', () => {
    it('finds a handle whose row is past the Index search\'s first page (red on the bug as found)', async () => {
        // A hundred handles hold the letters "ghost" and rank ahead of the subject itself (threat word, then last contact).
        const crowd = Array.from({ length: 100 }, (_, i) => indexRow(100 + i, `ghost_${i}`, 'hostile'));
        h.getStateSubset.mockImplementation(async (q: string) => {
            if (q.startsWith('intel_index') && !q.includes('after=')) return page(crowd, 'CURSOR-2');
            if (q.startsWith('intel_index') && q.includes('after=CURSOR-2')) return page([indexRow(1, 'Ghost', 'clear')]);
            return new Promise(() => {});
        });
        render(<MDTPanel target="ghost" canViewIntel onChangeTarget={vi.fn()} />);
        const found = await screen.findByTestId('mdt-found');
        expect(found).toHaveTextContent('Ghost');
        expect(screen.queryByTestId('mdt-none')).toBeNull();
        // The second page was asked from the first page's own cursor, the same search.
        expect(indexCalls()).toEqual(['intel_index&q=ghost&limit=100', 'intel_index&q=ghost&limit=100&after=CURSOR-2']);
    });

    it('a handle typed short of its last letters names the files it may be, and one opens as a search does', async () => {
        h.getStateSubset.mockImplementation(async (q: string) => (q.startsWith('intel_index')
            ? page([indexRow(1, 'Ghost', 'hostile'), indexRow(2, 'GhostLight', 'watch')])
            : new Promise(() => {})));
        const onChangeTarget = vi.fn();
        render(<MDTPanel target="ghos" canViewIntel onChangeTarget={onChangeTarget} />);
        const none = await screen.findByTestId('mdt-none');
        expect(none).toHaveTextContent('Nothing on file you can read for this handle.');
        const near = within(screen.getByTestId('mdt-near'));
        expect(near.getAllByRole('button').map((b) => b.getAttribute('data-handle'))).toEqual(['Ghost', 'GhostLight']);
        // Each near file (a handle and Intelligence's word) is a block in a report's picture.
        for (const b of near.getAllByRole('button')) expect(b).toHaveAttribute('data-capture', 'classified');
        fireEvent.click(near.getByRole('button', { name: /GhostLight/ }));
        expect(onChangeTarget).toHaveBeenCalledWith('GhostLight');
    });

    it('a search spent without the handle says nothing on file; a search it could not finish never says so', async () => {
        h.getStateSubset.mockImplementation(async (q: string) => (q.startsWith('intel_index') ? page([]) : new Promise(() => {})));
        render(<MDTPanel target="nobody" canViewIntel onChangeTarget={vi.fn()} />);
        expect(await screen.findByTestId('mdt-none')).toHaveTextContent('Nothing on file you can read for this handle.');
        expect(screen.queryByTestId('mdt-near')).toBeNull();
        cleanup();
        vi.clearAllMocks();
        // Every page full and another always waiting: the look-up stops at its bound and says it could not tell.
        h.getStateSubset.mockImplementation(async (q: string) => (q.startsWith('intel_index')
            ? page(Array.from({ length: 100 }, (_, i) => indexRow(1000 + i, `x${i}`)), `C${Math.random()}`)
            : new Promise(() => {})));
        render(<MDTPanel target="x" canViewIntel onChangeTarget={vi.fn()} />);
        expect(await screen.findByTestId('mdt-failed')).toBeInTheDocument();
        expect(screen.queryByTestId('mdt-none')).toBeNull();
        expect(indexCalls().length).toBe(5);
    });

    it('draws only what the server sent this reader: a withheld confidence is not drawn, the verdict is the row\'s word', async () => {
        h.getStateSubset.mockImplementation(async (q: string) => (q.startsWith('intel_index')
            ? page([indexRow(1, 'Ghost', 'caution', { confidence: null, clearsAll: false, records: 1 })])
            : new Promise(() => {})));
        render(<SubjectChipGateContext value={{ canOpen: true, open: vi.fn() }}><MDTPanel target="Ghost" canViewIntel onChangeTarget={vi.fn()} /></SubjectChipGateContext>);
        const found = await screen.findByTestId('mdt-found');
        expect(within(found).getByTestId('mdt-verdict-head')).toHaveTextContent('Risk verdict · Take precautions');
        expect(within(found).getByTestId('mdt-verdict-summary')).toHaveTextContent('One record on this handle.');
        expect(found).not.toHaveTextContent(/Unconfirmed|Single source|Corroborated|Confirmed/);
        // "Open the full file" is the card's last act.
        const acts = within(found).getAllByRole('button');
        expect(acts[acts.length - 1]).toHaveTextContent('Open the full file');
    });

    it('a viewer without intel:view reads nothing (no look-up, no suggestion) and may still log a sighting', async () => {
        h.perms = new Set(['intel:create']);
        vi.useFakeTimers();
        render(<MDTPanel target="ghost" canViewIntel onChangeTarget={vi.fn()} />);
        // The field already holds the target ("ghost"), so the typed text must differ from it, or no change fires and the
        // suggestion list never opens: the gate would go untested.
        fireEvent.change(screen.getByRole('combobox', { name: 'RSI handle' }), { target: { value: 'ghostx' } });
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(screen.getByTestId('mdt-panel')).toHaveTextContent('You can log a sighting of this handle');
        expect(screen.getByTestId('mdt-log-sighting')).toBeInTheDocument();
    });
});

describe('suggestions while the handle is typed', () => {
    const field = () => screen.getByRole('combobox', { name: 'RSI handle' });
    const type = async (v: string, ms = 0) => {
        fireEvent.change(field(), { target: { value: v } });
        if (ms) await act(async () => { vi.advanceTimersByTime(ms); });
    };

    it('reads once the typing settles, from two letters, through the same gated read', async () => {
        vi.useFakeTimers();
        h.getStateSubset.mockImplementation(async () => page([indexRow(1, 'Ghost')]));
        render(<MDTPanel target={null} canViewIntel onChangeTarget={vi.fn()} />);
        await type('g', 400);
        expect(indexCalls()).toEqual([]);
        await type('gh', 100);
        await type('gho', 100);
        expect(indexCalls()).toEqual([]);
        await type('ghos', 300);
        expect(indexCalls()).toEqual(['intel_index&q=ghos&limit=25']);
    });

    it('shows a short list, never the whole page', async () => {
        vi.useFakeTimers();
        h.getStateSubset.mockImplementation(async () => page(Array.from({ length: 25 }, (_, i) => indexRow(i + 1, `ghost${i}`))));
        render(<MDTPanel target={null} canViewIntel onChangeTarget={vi.fn()} />);
        await type('ghost', 300);
        expect(within(screen.getByRole('listbox', { name: 'On file' })).getAllByRole('option')).toHaveLength(6);
    });

    it('arrows move, Enter opens the one chosen as a search does, Escape closes', async () => {
        vi.useFakeTimers();
        h.getStateSubset.mockImplementation(async () => page([indexRow(1, 'Ghost', 'hostile'), indexRow(2, 'GhostLight')]));
        const onChangeTarget = vi.fn();
        render(<MDTPanel target={null} canViewIntel onChangeTarget={onChangeTarget} />);
        await type('gho', 300);
        const options = () => within(screen.getByRole('listbox', { name: 'On file' })).getAllByRole('option');
        expect(options()).toHaveLength(2);
        fireEvent.keyDown(field(), { key: 'ArrowDown' });
        fireEvent.keyDown(field(), { key: 'ArrowDown' });
        expect(options()[1]).toHaveAttribute('aria-selected', 'true');
        expect(field()).toHaveAttribute('aria-activedescendant', options()[1].id);
        fireEvent.keyDown(field(), { key: 'ArrowUp' });
        expect(options()[0]).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(field(), { key: 'Escape' });
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(field()).toHaveAttribute('aria-expanded', 'false');
        // Typing again brings the list back; Enter on a chosen row opens it.
        await type('ghos', 300);
        fireEvent.keyDown(field(), { key: 'ArrowDown' });
        fireEvent.keyDown(field(), { key: 'ArrowDown' });
        fireEvent.keyDown(field(), { key: 'Enter' });
        expect(onChangeTarget).toHaveBeenCalledWith('GhostLight');
        // Enter with nothing chosen looks up what was typed.
        onChangeTarget.mockClear();
        await type('ghost_77', 300);
        fireEvent.keyDown(field(), { key: 'Enter' });
        fireEvent.submit(field().closest('form') as HTMLFormElement);
        expect(onChangeTarget).toHaveBeenCalledWith('ghost_77');
    });

    it('a failed suggestion read shows no list and claims nothing', async () => {
        vi.useFakeTimers();
        h.getStateSubset.mockImplementation(async () => { throw new Error('offline'); });
        render(<MDTPanel target={null} canViewIntel onChangeTarget={vi.fn()} />);
        await type('ghost', 300);
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(screen.queryByText(/Nothing on file/)).toBeNull();
    });
});
