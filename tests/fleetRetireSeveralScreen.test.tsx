import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// My hangar's Retire several, on screen. Behaviour that must fail if a gate goes: drawn only while two or more live hulls carry
// the read's own can.retire (hidden, never greyed), only those offered; the act waits for one reason and the count typed
// (TypedPhraseField); it sends the picked ids, the reason and the count as typed; the answer is drawn per hull in the server's
// words, each hull named as it was offered (the hangar's re-read moves the retired out of the list); the picking stops at
// RETIRE_SEVERAL_MAX. The server's rules are tests/fleetRetireSeveral.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: null as string | null,
    query: {} as Record<string, unknown>,
    openFleet: vi.fn(),
    rerender: null as null | (() => void),
    replaceFleet: vi.fn((page: string | null, _hull?: number | null, q?: Record<string, unknown>) => { if (page === h.page && q !== undefined) { h.query = q; h.rerender?.(); } }),
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { RetireSeveralDialog } = await import('../components/views/fleet/hangar/RetireSeveral');

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name,
    claimLevel: 'pledged', condition: 'flyable', berthId: null, coverUntil: null, coverLti: true, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const hangar = (rows: unknown[], can: Record<string, unknown>) => ({
    hulls: { status: 'ok', rows, can }, ahead: { status: 'ok', rows: [] },
    summary: { status: 'ok', registered: rows.length, flyable: rows.length, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null },
    outOnLoan: { status: 'ok', rows: [] }, lentToYou: { status: 'ok', rows: [] },
});
const mine = (id: number, name: string) => hull(id, name, { mine: true, ownerId: 1, owner: { id: 1, name: 'Tom Halloran', avatarUrl: null }, claimLevel: 'visible' });
const ONE = mine(21, 'OWN 01');
const TWO = mine(22, 'OWN 02');
const THREE = mine(23, 'OWN 03');
const ALL = { setClaim: true, edit: true, reportOrMove: true, retire: true };

async function show() {
    const view = render(<FleetManagerView />);
    h.rerender = () => view.rerender(<FleetManagerView />);
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };

beforeEach(() => {
    cleanup();
    h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 };
    h.perms = new Set(['fleet:manage_own', 'fleet:view']);
    h.page = 'hangar';
    h.query = {};
    h.rpc.mockReset();
    h.reads = [];
    h.subsets = {
        fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } },
        fleet_hangar: hangar([ONE, TWO, THREE], { 21: ALL, 22: ALL, 23: { ...ALL, retire: false } }),
    };
});

describe('Retire several: drawn only on the read’s own flags (hidden, never greyed)', () => {
    it('two or more retirable hulls draw it, and only those are offered', async () => {
        await show();
        fireEvent.click(screen.getByTestId('hangar-retire-several'));
        await settle();
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByRole('checkbox', { name: /OWN 01/ })).toBeInTheDocument();
        expect(within(dialog).getByRole('checkbox', { name: /OWN 02/ })).toBeInTheDocument();
        expect(within(dialog).queryByRole('checkbox', { name: /OWN 03/ })).toBeNull();
    });

    it('one retirable hull, or none, draws no Retire several', async () => {
        h.subsets.fleet_hangar = hangar([ONE, TWO, THREE], { 21: ALL, 22: { ...ALL, retire: false } });
        await show();
        expect(screen.getByTestId('hangar-hulls')).toBeInTheDocument();
        expect(screen.queryByTestId('hangar-retire-several')).toBeNull();
    });
});

describe('Retire several: pick, one reason, the count typed; the answer per hull', () => {
    it('waits for the count, sends the picked ids with one reason and the typed count, then says what happened to each', async () => {
        h.rpc.mockResolvedValue({ retired: 1, results: [
            { userShipId: 21, retired: true, words: null },
            { userShipId: 22, retired: false, words: 'That ship is retired.' },
        ] });
        await show();
        fireEvent.click(screen.getByTestId('hangar-retire-several'));
        await settle();
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 01/ }));
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 02/ }));
        fireEvent.click(within(dialog).getByRole('radio', { name: /^Sold/ }));
        const save = within(dialog).getByTestId('retire-several-save');
        expect(save).toHaveTextContent('Retire 2 ships');
        const typed = within(dialog).getByTestId('retire-several-confirm');
        fireEvent.change(typed, { target: { value: '3' } });
        expect(save).toBeDisabled();
        fireEvent.change(typed, { target: { value: ' 2 ' } });
        expect(save).not.toBeDisabled();
        await act(async () => { fireEvent.click(save); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:retire_hulls', { userShipIds: [21, 22], reason: 'sold', typedCount: ' 2 ' });
        const results = screen.getByTestId('retire-several-results');
        expect(results.querySelector('[data-result="retired"]')).toHaveTextContent('OWN 01');
        expect(results.querySelector('[data-result="refused"]')).toHaveTextContent('OWN 02');
        expect(results.querySelector('[data-result="refused"]')).toHaveTextContent('That ship is retired.');
    });

    it('nothing is sent without a reason', async () => {
        await show();
        fireEvent.click(screen.getByTestId('hangar-retire-several'));
        await settle();
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 01/ }));
        fireEvent.change(within(dialog).getByTestId('retire-several-confirm'), { target: { value: '1' } });
        expect(within(dialog).getByTestId('retire-several-save')).toBeDisabled();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('names each hull it retired, though the hangar’s re-read has moved them out of the live list', async () => {
        const retiredAt = { at: at(now), reason: 'sold' };
        h.rpc.mockImplementation(async () => {
            // The server archived both; the hangar's next read says so.
            h.subsets.fleet_hangar = hangar([{ ...ONE, archived: retiredAt }, { ...TWO, archived: retiredAt }, THREE],
                { 21: { ...ALL, retire: false }, 22: { ...ALL, retire: false }, 23: { ...ALL, retire: false } });
            return { retired: 2, results: [{ userShipId: 21, retired: true, words: null }, { userShipId: 22, retired: true, words: null }] };
        });
        await show();
        fireEvent.click(screen.getByTestId('hangar-retire-several'));
        await settle();
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 01/ }));
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 02/ }));
        fireEvent.click(within(dialog).getByRole('radio', { name: /^Sold/ }));
        fireEvent.change(within(dialog).getByTestId('retire-several-confirm'), { target: { value: '2' } });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('retire-several-save')); });
        await settle();
        // The re-read ran, and the answer still names each hull.
        expect(h.reads.filter((q) => q.startsWith('fleet_hangar')).length).toBeGreaterThan(1);
        const rows = [...screen.getByTestId('retire-several-results').querySelectorAll('[data-result="retired"]')];
        expect(rows.map((r) => r.textContent)).toEqual(['OWN 01Retired', 'OWN 02Retired']);
    });
});

describe('Retire several: at most RETIRE_SEVERAL_MAX picked', () => {
    it('with 26 retirable hulls, clicking all 26 picks 25 and says so', async () => {
        const many = Array.from({ length: 26 }, (_, i) => mine(100 + i, `OWN ${String(i + 1).padStart(2, '0')}`));
        h.subsets.fleet_hangar = hangar(many, Object.fromEntries(many.map((x) => [x.id, ALL])));
        await show();
        fireEvent.click(screen.getByTestId('hangar-retire-several'));
        await settle();
        const dialog = screen.getByRole('dialog');
        const boxes = within(dialog).getAllByRole('checkbox');
        expect(boxes).toHaveLength(26);
        expect(within(dialog).queryByTestId('retire-several-full')).toBeNull();
        for (const box of boxes) fireEvent.click(box);
        const after = within(dialog).getAllByRole('checkbox') as HTMLInputElement[];
        expect(after.filter((x) => x.checked)).toHaveLength(25);
        // The one clicked last, past the limit, is not picked.
        expect(after[25].checked).toBe(false);
        expect(within(dialog).getByTestId('retire-several-full')).toHaveTextContent('At most 25 at a time.');
        expect(within(dialog).getByTestId('retire-several-save')).toHaveTextContent('Retire 25 ships');
    });
});

describe('a picked hull that leaves the list', () => {
    it('is neither counted nor sent: the count to type and the ids sent are what is still offered', async () => {
        const send = vi.fn(async () => ({ results: [], retired: 0 }));
        const props = { busy: false, onClose: vi.fn(), send };
        const view = render(<RetireSeveralDialog {...props} hulls={[ONE, TWO, THREE] as never} />);
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 01/ }));
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /OWN 02/ }));
        fireEvent.click(within(dialog).getByRole('radio', { name: /^Sold/ }));
        // Another tab retires OWN 01: the hangar's re-read takes it out of the list.
        view.rerender(<RetireSeveralDialog {...props} hulls={[TWO, THREE] as never} />);
        expect(screen.getByTestId('retire-several-save')).toHaveTextContent('Retire 1 ship');
        fireEvent.change(screen.getByTestId('retire-several-confirm'), { target: { value: '1' } });
        await act(async () => { fireEvent.click(screen.getByTestId('retire-several-save')); });
        expect(send).toHaveBeenCalledWith({ userShipIds: [22], reason: 'sold', typedCount: '1' });
    });
});
