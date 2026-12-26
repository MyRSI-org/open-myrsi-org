import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation, type OperationSeriesFacts } from '../types';
import { LANE_ORDER, laneBoard } from '../lib/operations/lanes';
import { SERIES_WORDS } from '../lib/opSeries';
import { centreSeriesRows, foldSeries, seriesLeftOf } from '../components/views/operations/centre/centreModel';
import { chipLine } from '../components/views/operations/centre/calendarCtl';

// =============================================================================
// A series on the centre, behaviour
// =============================================================================
// Eight instances are one row in the lanes and the list, the next instance saying how many are left; the month and the week show each one.
// The rail's SERIES card says the rule and N left, EDIT for a holder of operations:manage alone. A series the projection withheld is simply
// absent: no row, no card, nothing folded.

const h = vi.hoisted(() => {
    const state = {
        perms: new Set<string>(),
        ops: [] as unknown[],
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        rpc: vi.fn(),
        refreshOperations: vi.fn(async () => undefined),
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
    useOperations: () => ({ operations: h.ops, operationsUnavailable: false, operationsLoaded: true, operationTemplates: [] }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView, viewOperationDetails: h.viewOperationDetails }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({ default: { getOperation: vi.fn(), getStateSubset: vi.fn(async () => ({ rows: [] })) } }));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');
const { peekSeriesEdit, clearSeriesEdit } = await import('../components/views/operations/plan/orderWrite');

const NOW = Date.parse('2026-09-15T10:00:00Z');
const clock = { now: NOW, timeZone: 'UTC' };
const WEEK = 7 * 86_400_000;
const FIRST = Date.parse('2026-09-15T20:00:00Z');

const SERIES: OperationSeriesFacts = { id: 'series-a', everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: 'Europe/London', occurrences: 8, stopped: false };
const STAFF_SERIES: OperationSeriesFacts = { ...SERIES, rev: 3, made: 8, fillStopped: false, draftsHeld: 0 };

const op = (over: Partial<HydratedOperation> & { id: string; name: string }): HydratedOperation => ({
    ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: '2026-09-10T10:00:00.000Z', updatedAt: '2026-09-10T10:00:00.000Z', isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [{ label: 'MED-NET' }],
    viewer: { staff: false, deputy: false, onRoster: false },
    ...over,
} as HydratedOperation);

/** A series' instance: seq 1 is tonight at 20:00, each later one a week on. */
const instance = (seq: number, over: Partial<HydratedOperation> = {}): HydratedOperation => op({
    id: `00000000-0000-4000-8000-00000000000${seq}`,
    name: 'Medical drill',
    series: SERIES,
    seriesSeq: seq,
    seriesDetachedAt: null,
    scheduledStart: new Date(FIRST + (seq - 1) * WEEK).toISOString(),
    scheduledEnd: new Date(FIRST + (seq - 1) * WEEK + 7_200_000).toISOString(),
    ...over,
});
const eight = (over: Partial<HydratedOperation> = {}) => [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => instance(seq, over));
const pickMode = (mode: string) => window.localStorage.setItem('myrsi.operations.centre.mode', mode);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view']);
    h.ops = [];
    h.setActiveView.mockReset();
    h.viewOperationDetails.mockReset();
    pickMode('lanes');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.localStorage.clear();
});

describe('centreSeriesRows: the model', () => {
    it('eight instances are one row: the next one, the rule by the series\' clock, 8 left, seven folded', () => {
        const rows = centreSeriesRows(eight(), clock);
        expect(rows).toHaveLength(1);
        expect(rows[0].next.seriesSeq).toBe(1);
        expect(rows[0].rule).toBe('Every Tue 20:00');
        expect(rows[0].left).toBe(8);
        expect(rows[0].folded).toHaveLength(7);
        expect(rows[0].folded).not.toContain(rows[0].next.id);
    });

    it('N left counts from the next, not the first: three flown leaves five', () => {
        const flown = [1, 2, 3].map((seq) => instance(seq, { status: OperationStatus.Concluded, activeStartTime: new Date(NOW - 86_400_000).toISOString(), activeEndTime: new Date(NOW - 80_000_000).toISOString() }));
        const rows = centreSeriesRows([...flown, instance(4), instance(5), instance(6), instance(7), instance(8)], clock);
        expect(rows[0].next.seriesSeq).toBe(4);
        expect(rows[0].left).toBe(5);
    });

    it('a start that passed with nobody live keeps its own row: it is owed work, and the next is the one after', () => {
        const rows = centreSeriesRows([instance(1, { scheduledStart: new Date(NOW - 3_600_000).toISOString() }), instance(2), instance(3)], clock);
        expect(rows[0].next.seriesSeq).toBe(2);
        expect(rows[0].folded).toEqual([instance(3).id]);
    });

    it('one changed by hand stands on its own row, and EDIT lands on the next that still follows', () => {
        const ops = [instance(1, { seriesDetachedAt: '2026-09-14T00:00:00.000Z' }), instance(2), instance(3, { seriesDetachedAt: '2026-09-14T00:00:00.000Z' }), instance(4)];
        const [row] = centreSeriesRows(ops, clock);
        expect(row.next.seriesSeq).toBe(2);
        expect(row.left).toBe(7);
        expect(row.editOn?.seriesSeq).toBe(2);
        expect(row.folded).toEqual([instance(4).id]);
    });

    it('the soonest changed by hand: the series keeps its row, the next that follows saying N left, the changed one beside it', () => {
        const ops = [instance(1, { name: 'One off, in Lorville', seriesDetachedAt: '2026-09-14T00:00:00.000Z' }), instance(2), instance(3), instance(4)];
        const rows = centreSeriesRows(ops, clock);
        expect(rows).toHaveLength(1);
        expect(rows[0].next.name).toBe('Medical drill');
        const board = foldSeries(laneBoard(ops, clock), rows);
        const shown = LANE_ORDER.flatMap((k) => board.lanes[k]);
        expect(shown.map((o) => o.seriesSeq).sort()).toEqual([1, 2]);
        expect(shown.find((o) => o.seriesSeq === 1)?.name).toBe('One off, in Lorville');
        expect(seriesLeftOf(shown.find((o) => o.seriesSeq === 2) as HydratedOperation, 'week')).toBe(7);
        expect(seriesLeftOf(shown.find((o) => o.seriesSeq === 1) as HydratedOperation, 'week')).toBeNull();
    });

    it('every one left changed by hand: nothing to edit from', () => {
        const [row] = centreSeriesRows([instance(1, { seriesDetachedAt: '2026-09-14T00:00:00.000Z' })], clock);
        expect(row.editOn).toBeNull();
    });

    it('a withheld series is absent: a stub says nothing and folds nothing', () => {
        const stubs = eight({ withheld: 'code' } as Partial<HydratedOperation>);
        expect(centreSeriesRows(stubs, clock)).toEqual([]);
    });

    it('an instance the projection withheld is simply not in the list, and what is left reads honestly', () => {
        expect(centreSeriesRows([], clock)).toEqual([]);
        const [row] = centreSeriesRows([instance(3)], clock);
        expect(row.left).toBe(6);
    });

    it('a stopped series has no row and folds nothing', () => {
        const stopped = eight({ series: { ...SERIES, stopped: true } });
        expect(centreSeriesRows(stopped, clock)).toEqual([]);
        expect(foldSeries(laneBoard(stopped, clock), []).lanes.tonight).toHaveLength(1);
    });

    it('two series are two rows, soonest first', () => {
        const other = op({ id: '00000000-0000-4000-8000-0000000000aa', name: 'Recruit drill', series: { ...SERIES, id: 'series-b', weekday: 3, localTime: '18:00' }, seriesSeq: 1, scheduledStart: new Date(FIRST - 3_600_000).toISOString() });
        const rows = centreSeriesRows([...eight(), other], clock);
        expect(rows.map((r) => r.next.name)).toEqual(['Recruit drill', 'Medical drill']);
    });

    it('foldSeries leaves one row in the lanes, and never takes what the viewer is on out of Next up', () => {
        const mine = { viewer: { staff: false, deputy: false, onRoster: true } };
        const ops = [instance(1), instance(2), instance(3, mine), instance(4)];
        const folded = foldSeries(laneBoard(ops, clock), centreSeriesRows(ops, clock));
        const ids = [...folded.lanes.tonight, ...folded.lanes.week, ...folded.lanes.later].map((o) => o.id);
        expect(ids).toEqual([instance(1).id]);
        expect(folded.nextMine?.id).toBe(instance(3).id);
    });

    it('seriesLeftOf: on what is still to come, never a changed one, a stopped series or a live row', () => {
        expect(seriesLeftOf(instance(3), 'week')).toBe(6);
        expect(seriesLeftOf(instance(3, { seriesDetachedAt: 'x' }), 'week')).toBeNull();
        expect(seriesLeftOf(instance(3, { series: { ...SERIES, stopped: true } }), 'week')).toBeNull();
        expect(seriesLeftOf(instance(3), 'live')).toBeNull();
        expect(seriesLeftOf(op({ id: 'x', name: 'One off' }), 'week')).toBeNull();
    });

    it('the calendar line is the pass\'s SERIES · 20:00; one changed by hand is a plain time', () => {
        expect(chipLine(instance(2), 'UTC', NOW)).toEqual({ line: 'Series · 20:00', tone: 'plain' });
        expect(chipLine(instance(2, { seriesDetachedAt: 'x' }), 'UTC', NOW)).toEqual({ line: '20:00', tone: 'plain' });
    });
});

describe('the lanes and the list: one row, N left', () => {
    it('Lanes: eight instances, one row saying 8 left', () => {
        h.ops = eight();
        render(<OperationsCentre />);
        const rows = screen.getAllByTestId('lane-row');
        expect(rows).toHaveLength(1);
        expect(within(rows[0]).getByTestId('row-series-left')).toHaveTextContent('8 left');
        expect(screen.getByTestId('lane-tonight')).toHaveTextContent('1 op');
    });

    it('the next one changed by hand: its own row beside the series\' one, which says N left', () => {
        h.ops = [instance(1, { name: 'One off, in Lorville', seriesDetachedAt: '2026-09-14T00:00:00.000Z' }), ...[2, 3, 4, 5, 6, 7, 8].map((seq) => instance(seq))];
        render(<OperationsCentre />);
        const rows = screen.getAllByTestId('lane-row');
        expect(rows).toHaveLength(2);
        const off = rows.find((r) => r.textContent?.includes('One off, in Lorville')) as HTMLElement;
        const series = rows.find((r) => r !== off) as HTMLElement;
        expect(within(off).queryByTestId('row-series-left')).toBeNull();
        expect(within(series).getByTestId('row-series-left')).toHaveTextContent('7 left');
        expect(series).toHaveTextContent('Medical drill');
    });

    it("the header's scheduled count reads as the lanes do: a series is one", () => {
        h.ops = eight();
        render(<OperationsCentre />);
        expect(screen.getByText('1 scheduled')).toBeInTheDocument();
    });

    it('List: the same one row', () => {
        pickMode('list');
        h.ops = eight();
        render(<OperationsCentre />);
        const list = screen.getByTestId('ops-list');
        expect(within(list).getAllByTestId('ops-list-status')).toHaveLength(1);
        expect(within(list).getAllByTestId('row-series-left')[0]).toHaveTextContent('8 left');
    });

    it('a one-off beside it keeps its row, and has no N left', () => {
        h.ops = [...eight(), op({ id: '00000000-0000-4000-8000-0000000000bb', name: 'OP LANTERN', scheduledStart: new Date(NOW + 2 * 86_400_000).toISOString() })];
        render(<OperationsCentre />);
        const rows = screen.getAllByTestId('lane-row');
        expect(rows).toHaveLength(2);
        expect(screen.getAllByTestId('row-series-left')).toHaveLength(1);
    });

    it("the rail's seats say a series once, on its next instance", () => {
        h.ops = eight({ seatSummary: { total: 4, claimed: 1, mine: null } });
        render(<OperationsCentre />);
        const rail = screen.getByTestId('centre-rail');
        expect(within(rail).getAllByText(/of 4 claimed/)).toHaveLength(1);
    });
});

describe('the month and the week show each', () => {
    it('the month: a chip in each Tuesday\'s cell, saying Series · 20:00, three in September, four in October, one in November', () => {
        pickMode('month');
        h.ops = eight();
        render(<OperationsCentre />);
        const chips = () => within(screen.getByRole('grid')).getAllByTestId('month-op');
        expect(chips()).toHaveLength(3);
        expect(chips()[0]).toHaveTextContent('Series · 20:00');
        const days = chips().map((c) => within(c.closest('[role="gridcell"]') as HTMLElement).getAllByRole('button')[0].textContent);
        expect(days).toEqual(['15', '22', '29']);
        fireEvent.click(screen.getByRole('button', { name: /next/i }));
        expect(chips()).toHaveLength(4);
        fireEvent.click(screen.getByRole('button', { name: /next/i }));
        expect(chips()).toHaveLength(1);
    });

    it('the week: its own instance, one block', () => {
        pickMode('week');
        h.ops = eight();
        render(<OperationsCentre />);
        expect(within(screen.getByTestId('time-grid')).getAllByText(/Series · 20:00/)).toHaveLength(1);
        expect(within(screen.getByTestId('time-grid')).getAllByText(/MEDICAL DRILL|Medical drill/i)).toHaveLength(1);
    });
});

describe('the SERIES card', () => {
    it('names the series, its rule and N left; a member gets no EDIT', () => {
        h.ops = eight();
        render(<OperationsCentre />);
        const card = screen.getByTestId('series-card');
        expect(within(card).getByRole('heading')).toHaveTextContent('Series');
        expect(within(card).getByTestId('series-row')).toHaveTextContent('Medical drill');
        expect(within(card).getByTestId('series-line')).toHaveTextContent('Every Tue 20:00 · 8 left');
        expect(within(card).queryByTestId('series-edit')).toBeNull();
    });

    it('no series, no card', () => {
        h.ops = [op({ id: 'one', name: 'OP LANTERN', scheduledStart: new Date(NOW + 86_400_000).toISOString() })];
        render(<OperationsCentre />);
        expect(screen.queryByTestId('series-card')).toBeNull();
    });

    it('a withheld series: no card and no row saying it', () => {
        h.ops = [instance(1, { withheld: 'code', isSpecial: true } as Partial<HydratedOperation>)];
        render(<OperationsCentre />);
        expect(screen.queryByTestId('series-card')).toBeNull();
        expect(screen.queryByTestId('row-series-left')).toBeNull();
        expect(screen.queryByText('Medical drill')).toBeNull();
    });

    it('EDIT is for a holder of operations:manage who read the rev: staff without the permission, or the permission without the rev, get none', () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        h.ops = eight({ series: STAFF_SERIES, viewer: { staff: true, deputy: false, onRoster: false } });
        const { unmount } = render(<OperationsCentre />);
        expect(screen.getByTestId('series-edit')).toBeInTheDocument();
        unmount();
        h.perms = new Set(['operations:view']);
        render(<OperationsCentre />);
        expect(screen.queryByTestId('series-edit')).toBeNull();
        cleanup();
        h.perms = new Set(['operations:view', 'operations:manage']);
        h.ops = eight({ series: SERIES, viewer: { staff: true, deputy: false, onRoster: false } });
        render(<OperationsCentre />);
        expect(screen.queryByTestId('series-edit')).toBeNull();
    });

    it("EDIT opens the next unbroken instance's order, with the switch on The series, no dialog", () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        const on = { series: STAFF_SERIES, viewer: { staff: true, deputy: false, onRoster: false } };
        const ops = [instance(1, { ...on, seriesDetachedAt: 'x' }), instance(2, on), instance(3, on)];
        h.ops = ops;
        render(<OperationsCentre />);
        fireEvent.click(screen.getByTestId('series-edit'));
        expect(h.viewOperationDetails).toHaveBeenCalledTimes(1);
        expect(h.viewOperationDetails.mock.calls[0][0].id).toBe(ops[1].id);
        expect(peekSeriesEdit(ops[1].id)).toBe(true);
        expect(screen.queryByRole('dialog')).toBeNull();
        clearSeriesEdit(ops[1].id);
    });

    it('with every one left changed by hand there is nothing to edit from: no EDIT', () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        h.ops = [instance(1, { series: STAFF_SERIES, viewer: { staff: true, deputy: false, onRoster: false }, seriesDetachedAt: 'x' })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('series-row')).toBeInTheDocument();
        expect(screen.queryByTestId('series-edit')).toBeNull();
    });

    it('the row opens the next instance', () => {
        const ops = eight();
        h.ops = ops;
        render(<OperationsCentre />);
        fireEvent.click(within(screen.getByTestId('series-row')).getByRole('button', { name: /Medical drill/ }));
        expect(h.viewOperationDetails.mock.calls[0][0].id).toBe(ops[0].id);
    });

    it('staff are told a stopped fill and the drafts it left; a failed count is said, never 0', () => {
        h.ops = eight({ series: { ...STAFF_SERIES, fillStopped: true, draftsHeld: 2 } });
        const { unmount } = render(<OperationsCentre />);
        expect(screen.getByTestId('series-fill-stopped')).toHaveTextContent(SERIES_WORDS.fillStopped);
        expect(screen.getByTestId('series-drafts-held')).toHaveTextContent('2 stayed drafts.');
        unmount();
        h.ops = eight({ series: { ...STAFF_SERIES, draftsHeld: null } });
        render(<OperationsCentre />);
        expect(screen.getByTestId('series-drafts-unread')).toBeInTheDocument();
        expect(screen.queryByTestId('series-drafts-held')).toBeNull();
        expect(screen.queryByTestId('series-fill-stopped')).toBeNull();
    });
});
