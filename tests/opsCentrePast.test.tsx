import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The Operations Centre's Past
// =============================================================================
// In the List alone, the quick row gains Past after Recently closed: every operation that has closed, the list's own
// first (a locked debrief included), newest close first, each row "Closed" with its close date and year and the debrief
// as its call, never an answer. Older past what Past holds reads the next page (`operations_past`), and only then: from
// the newest, asking for what it holds and a page more, then on from the server's cursor. The end is said only when the
// server said it; a failed read is said in words with Try again; a read that could not tell says so; nothing is ever an
// empty claim. The Past chip counts only what it holds: no number before a read, "N+" while more is proved, the number at
// the end.

const MODE_KEY = 'myrsi.operations.centre.mode';

const h = vi.hoisted(() => {
    const state = {
        perms: new Set<string>(['operations:view']),
        ops: [] as unknown[],
        refreshOperations: vi.fn(),
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        rpc: vi.fn(),
        getStateSubset: vi.fn(),
    };
    return Object.assign(state, {
        fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    });
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshOperations: h.refreshOperations, isFetching: {}, rpcAction: h.rpc, orgMeta: { features: {} } }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operations: h.ops, operationsUnavailable: false, operationsLoaded: true, operationTemplates: [],
        joinOperation: vi.fn(), acceptOperationInvite: vi.fn(), declineOperationInvite: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, viewOperationDetails: h.viewOperationDetails }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: (s: string) => h.getStateSubset(s), getOperation: vi.fn(async () => null) },
}));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');

const NOW = Date.parse('2026-09-15T17:50:00Z');
let n = 0;
const op = (p: Partial<HydratedOperation> & { name: string }): HydratedOperation => ({
    id: `0000${(++n).toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`, ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Concluded, type: OperationType.PvE, description: 'Sweep the belt.', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: '2026-07-01T10:00:00.000Z', updatedAt: '2026-07-01T10:00:00.000Z', isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [],
    viewer: { staff: false, deputy: false, onRoster: false }, myIntent: null,
    ...p,
} as HydratedOperation);
const closed = (name: string, end: string, locks: string) => op({ name, activeEndTime: end, debriefLocksAt: locks, scheduledStart: end });

const RECENT = closed('OP HERON', '2026-09-14T22:00:00.000Z', '2026-09-28T22:00:00.000Z');
const LOCKED = closed('OP LANTERN', '2026-08-01T22:00:00.000Z', '2026-08-15T22:00:00.000Z');
const LIVE = op({ name: 'OP LIVE', status: OperationStatus.Active, scheduledStart: '2026-09-15T17:00:00.000Z', activeStartTime: '2026-09-15T17:00:00.000Z' });
const STUB = { ...op({ name: 'OP SECRET', scheduledStart: '2026-07-01T20:00:00.000Z', scheduledEnd: '2026-07-01T23:00:00.000Z' }), withheld: 'code' as const, isSpecial: true };
const OLD = [1, 2, 3, 4].map((i) => closed(`OP OLD ${i}`, `2025-0${9 - i}-10T20:00:00.000Z`, '2025-12-01T00:00:00.000Z'));

const pastCalls = () => h.getStateSubset.mock.calls.map(([s]) => String(s)).filter((s) => s.startsWith('operations_past'));
const bar = () => within(screen.getByRole('search', { name: 'Filter operations' }));
const lanePills = () => within(bar().getByRole('group', { name: 'Lane' })).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
const pastList = () => screen.getByTestId('centre-past');
const names = () => within(pastList()).queryAllByTestId('ops-list-name').map((e) => e.textContent);
const choosePast = () => fireEvent.click(bar().getByRole('button', { name: /^Past/ }));
const pressOlder = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Older' })); }); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view']);
    h.ops = [LIVE, RECENT, LOCKED, STUB];
    for (const f of [h.refreshOperations, h.setActiveView, h.viewOperationDetails, h.rpc, h.getStateSubset]) f.mockReset();
    h.rpc.mockResolvedValue(null);
    h.refreshOperations.mockResolvedValue(undefined);
    h.getStateSubset.mockResolvedValue(null);
    try { window.localStorage.removeItem(MODE_KEY); window.localStorage.removeItem('myrsi.pageSize.v1:ops.centre'); } catch { /* none */ }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('Past in the quick row', () => {
    it('comes after Recently closed, in the List alone, and choosing it reads nothing', () => {
        render(<OperationsCentre />);
        const pills = lanePills();
        expect(pills.slice(-2)).toEqual(['Recently closed 1', 'Past']);
        choosePast();
        expect(pastList()).toBeInTheDocument();
        expect(pastCalls()).toEqual([]);
        // The Lanes and the calendar never offer it; leaving the List with Past chosen comes back on every lane.
        fireEvent.click(screen.getByRole('radio', { name: /Lanes/ }));
        expect(bar().queryByRole('button', { name: /^Past/ })).toBeNull();
        expect(screen.getByTestId('lane-live')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: /List/ }));
        expect(screen.queryByTestId('centre-past')).toBeNull();
        expect(screen.getByTestId('ops-list')).toHaveTextContent('OP LIVE');
    });

    it('is offered even when the list is short enough to wear no lane row', () => {
        h.ops = [RECENT];
        render(<OperationsCentre />);
        expect(lanePills()).toEqual(['All 1', 'Recently closed 1', 'Past']);
    });
});

describe("what Past holds before it reads anything: the list's own closed operations", () => {
    it('newest close first, a locked debrief included: Closed, the date with its year, the debrief, never an answer', () => {
        render(<OperationsCentre />);
        choosePast();
        expect(names()).toEqual(['OP HERON', 'OP LANTERN']);
        const rows = within(pastList()).getAllByTestId('ops-list-status');
        expect(rows.map((r) => r.getAttribute('data-lane'))).toEqual(['past', 'past']);
        expect(rows[0]).toHaveTextContent('Closed');
        expect(pastList()).toHaveTextContent('14 SEP 2026');
        expect(pastList()).toHaveTextContent('1 AUG 2026');
        expect(within(pastList()).getAllByRole('button', { name: 'Debrief' }).length).toBeGreaterThan(0);
        expect(within(pastList()).queryByRole('button', { name: "I'm in" })).toBeNull();
        expect(within(pastList()).queryByRole('button', { name: 'Maybe' })).toBeNull();
        // Nothing is claimed: no end, no count, and Older is there to read further.
        expect(screen.queryByTestId('centre-past-end')).toBeNull();
        expect(bar().getByRole('button', { name: 'Past' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Older' })).toBeInTheDocument();
    });

    it('with nothing closed in the list it says none is read yet, never that there is none', () => {
        h.ops = [LIVE];
        render(<OperationsCentre />);
        choosePast();
        expect(screen.getByTestId('centre-past-none')).toHaveTextContent(/^No closed operations read yet\.$/);
        expect(pastList()).not.toHaveTextContent(/No past operation/);
        expect(screen.getByRole('button', { name: 'Older' })).toBeInTheDocument();
    });

    it('a row opens its operation', () => {
        render(<OperationsCentre />);
        choosePast();
        fireEvent.click(within(pastList()).getByText('OP LANTERN'));
        expect(h.viewOperationDetails).toHaveBeenCalledWith(LOCKED);
    });
});

describe('Older reads the next page, and only then', () => {
    it('from the newest asking for what it holds and a page more, then on from the cursor, to the end the server vouched', async () => {
        const serverHeron = { ...RECENT, name: 'OP HERON (an older read)' };
        h.getStateSubset.mockImplementation(async (s: string) => {
            if (s.startsWith('operations_past&limit=27')) return { rows: [serverHeron, LOCKED, OLD[0], OLD[1], OLD[2]], next: 'CUR1', unsure: false };
            if (s === 'operations_past&limit=25&after=CUR1') return { rows: [OLD[3]], next: null, unsure: false };
            return null;
        });
        render(<OperationsCentre />);
        choosePast();
        await pressOlder();
        expect(pastCalls()).toEqual(['operations_past&limit=27']);
        // The list's copy wins; the new rows follow on the same page (where the first new row lands).
        expect(names()).toEqual(['OP HERON', 'OP LANTERN', 'OP OLD 1', 'OP OLD 2', 'OP OLD 3']);
        expect(bar().getByRole('button', { name: 'Past 5+' })).toBeInTheDocument();
        expect(screen.queryByTestId('centre-past-end')).toBeNull();
        await pressOlder();
        expect(pastCalls()).toEqual(['operations_past&limit=27', 'operations_past&limit=25&after=CUR1']);
        expect(names()).toEqual(['OP HERON', 'OP LANTERN', 'OP OLD 1', 'OP OLD 2', 'OP OLD 3', 'OP OLD 4']);
        expect(screen.getByTestId('centre-past-end')).toHaveTextContent('That is every past operation.');
        expect(bar().getByRole('button', { name: 'Past 6' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
        expect(screen.getByRole('navigation', { name: 'Past operations pages' })).toHaveTextContent(/6 operations/);
    });

    it('Older pages through what Past holds first and reads only past its last page; the page lands where the new rows begin', async () => {
        const many = Array.from({ length: 30 }, (_, i) => closed(`OP MANY ${String(i + 1).padStart(2, '0')}`, new Date(Date.parse('2026-07-20T20:00:00Z') - i * 86_400_000).toISOString(), '2026-07-30T00:00:00.000Z'));
        h.getStateSubset.mockImplementation(async (s: string) => {
            if (s === 'operations_past&limit=27') return { rows: [RECENT, LOCKED, ...many.slice(0, 25)], next: 'CUR1', unsure: false };
            if (s === 'operations_past&limit=25&after=CUR1') return { rows: many.slice(25), next: null, unsure: false };
            return null;
        });
        render(<OperationsCentre />);
        choosePast();
        await pressOlder();
        expect(names()).toHaveLength(25);
        expect(names()[0]).toBe('OP HERON');
        const nav = () => screen.getByRole('navigation', { name: 'Past operations pages' });
        expect(nav()).toHaveTextContent('Page 1');
        // Page 2 is held: Older moves to it and reads nothing.
        await pressOlder();
        expect(pastCalls()).toEqual(['operations_past&limit=27']);
        expect(names()).toEqual(many.slice(23, 25).map((o) => o.name));
        // Past its last page Older reads on from the cursor, and the list stays where the new rows begin (this page has room).
        await pressOlder();
        expect(pastCalls()).toEqual(['operations_past&limit=27', 'operations_past&limit=25&after=CUR1']);
        expect(names()).toEqual(many.slice(23, 30).map((o) => o.name));
        expect(nav()).toHaveTextContent('Page 2 of 2');
        expect(screen.getByTestId('centre-past-end')).toHaveTextContent('That is every past operation.');
    });

    it('a failed read is said in words with Try again, never as the end or as none', async () => {
        h.ops = [LIVE];
        h.getStateSubset.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 500 }));
        render(<OperationsCentre />);
        choosePast();
        await pressOlder();
        expect(screen.getByTestId('centre-past-failed')).toHaveTextContent("Couldn't read older operations.");
        expect(screen.queryByTestId('centre-past-end')).toBeNull();
        expect(pastList()).not.toHaveTextContent(/No past operation/);
        h.getStateSubset.mockResolvedValueOnce({ rows: [OLD[0]], next: null, unsure: false });
        await act(async () => { fireEvent.click(within(screen.getByTestId('centre-past-failed')).getByRole('button', { name: 'Try again' })); });
        expect(screen.queryByTestId('centre-past-failed')).toBeNull();
        expect(names()).toEqual(['OP OLD 1']);
        expect(screen.getByTestId('centre-past-end')).toHaveTextContent('That is every past operation.');
    });

    it('a place the server no longer finds is dropped, and the same press reads on from the place before it', async () => {
        let fromCur1 = 0;
        h.getStateSubset.mockImplementation(async (s: string) => {
            if (s === 'operations_past&limit=27') return { rows: [RECENT, LOCKED, OLD[0]], next: 'CUR1', unsure: false };
            if (s === 'operations_past&limit=25&after=CUR1') {
                fromCur1 += 1;
                return { rows: [OLD[1]], next: fromCur1 === 1 ? 'GONE' : 'CUR2', unsure: false };
            }
            if (s.includes('after=GONE')) throw Object.assign(new Error('400'), { status: 400 });
            if (s === 'operations_past&limit=25&after=CUR2') return { rows: [OLD[2]], next: null, unsure: false };
            return null;
        });
        render(<OperationsCentre />);
        choosePast();
        await pressOlder();
        await pressOlder();
        expect(names()).toContain('OP OLD 2');
        await pressOlder();
        expect(pastCalls()).toEqual([
            'operations_past&limit=27', 'operations_past&limit=25&after=CUR1',
            'operations_past&limit=25&after=GONE', 'operations_past&limit=25&after=CUR1', 'operations_past&limit=25&after=CUR2',
        ]);
        expect(screen.queryByTestId('centre-past-failed')).toBeNull();
        expect(names()).toEqual(['OP HERON', 'OP LANTERN', 'OP OLD 1', 'OP OLD 2', 'OP OLD 3']);
        expect(screen.getByTestId('centre-past-end')).toHaveTextContent('That is every past operation.');
    });

    it('when the only place held is gone, the same press reads from the newest, asking for what it holds and a page more', async () => {
        h.getStateSubset.mockImplementation(async (s: string) => {
            if (s === 'operations_past&limit=27') return { rows: [RECENT, LOCKED, OLD[0]], next: 'GONE', unsure: false };
            if (s.includes('after=GONE')) throw Object.assign(new Error('400'), { status: 400 });
            if (s === 'operations_past&limit=28') return { rows: [RECENT, LOCKED, OLD[0], OLD[1]], next: null, unsure: false };
            return null;
        });
        render(<OperationsCentre />);
        choosePast();
        await pressOlder();
        await pressOlder();
        expect(screen.queryByTestId('centre-past-failed')).toBeNull();
        expect(pastCalls()).toEqual(['operations_past&limit=27', 'operations_past&limit=25&after=GONE', 'operations_past&limit=28']);
        expect(names()).toEqual(['OP HERON', 'OP LANTERN', 'OP OLD 1', 'OP OLD 2']);
    });

    it('a read that could not tell says so, with no way on and no end', async () => {
        h.getStateSubset.mockResolvedValue({ rows: [OLD[0]], next: null, unsure: true });
        render(<OperationsCentre />);
        choosePast();
        await pressOlder();
        expect(screen.getByRole('navigation', { name: 'Past operations pages' })).toHaveTextContent('Could not tell if there are more');
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
        expect(screen.queryByTestId('centre-past-end')).toBeNull();
        expect(bar().getByRole('button', { name: 'Past' })).toBeInTheDocument();
    });
});

describe('a search in Past', () => {
    const search = async (term: string) => {
        fireEvent.change(bar().getByRole('searchbox', { name: 'Search operations' }), { target: { value: term } });
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    };

    it('narrows what it holds, and claims none older match only once the server vouched for the end', async () => {
        render(<OperationsCentre />);
        choosePast();
        await search('lantern');
        expect(names()).toEqual(['OP LANTERN']);
        await search('zzz');
        expect(screen.getByTestId('centre-past-none')).toHaveTextContent(/^Nothing read so far matches “zzz”\.$/);
        h.getStateSubset.mockResolvedValue({ rows: [RECENT, LOCKED, OLD[0]], next: null, unsure: false });
        await pressOlder();
        expect(screen.getByTestId('centre-past-none')).toHaveTextContent('No past operation matches “zzz”.');
    });
});
