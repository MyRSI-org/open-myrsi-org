import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import type { OperationsWindow } from '../lib/operations/listWindow';

// =============================================================================
// The Operations calendar's side panel (canvas 1j), on screen
// =============================================================================
// At the head of the rail while the calendar is on, never in the List or the Lanes: YOU OWE AN ANSWER, answered in place
// through the centre's own operation:set_intent (I'm in, Pass = Can't), and YOUR <MONTH> in two counts that say "Not
// counted" when the list cannot vouch for the month. No missed count, no show rate.

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    ops: [] as unknown[],
    window: null as unknown,
    rpc: vi.fn(async () => ({ intent: 'in' })),
    refreshOperations: vi.fn(async () => undefined),
    readOperationNow: vi.fn(async () => undefined),
    viewOperationDetails: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshOperations: h.refreshOperations, isFetching: {}, rpcAction: h.rpc, orgMeta: { features: {} } }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: h.ops, operationsUnavailable: false, operationsLoaded: true, operationsWindow: h.window, operationTemplates: [], readOperationNow: h.readOperationNow }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewOperationDetails: h.viewOperationDetails }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({ default: { getOperation: vi.fn(), getStateSubset: vi.fn(async () => ({ rows: [] })) } }));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');

const NOW = Date.parse('2026-11-15T10:00:00Z');
const ALL: OperationsWindow = { openBefore: 'all', closedFrom: 'all' };

const op = (over: Partial<HydratedOperation> & { id: string; name: string }): HydratedOperation => ({
    ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z', isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false,
    viewer: { staff: false, deputy: false, onRoster: false }, myIntent: null, seatSummary: { claimed: 5, total: 15 },
    scheduledStart: '2026-11-15T21:30:00.000Z',
    ...over,
} as HydratedOperation);

const KESTREL = op({ id: '00000000-0000-4000-8000-000000000001', name: 'Op Kestrel' });
const ANSWERED = op({ id: '00000000-0000-4000-8000-000000000002', name: 'Op Answered', myIntent: 'maybe', scheduledStart: '2026-11-18T19:00:00.000Z' });
const IN = op({ id: '00000000-0000-4000-8000-000000000003', name: 'Op Grimhold', myIntent: 'in', viewer: { staff: false, deputy: false, onRoster: true }, scheduledStart: '2026-11-19T19:00:00.000Z' });
const FLEW = op({
    id: '00000000-0000-4000-8000-000000000004', name: 'Op Thresher', status: OperationStatus.Concluded, myIntent: 'in',
    viewer: { staff: false, deputy: false, onRoster: true }, scheduledStart: '2026-11-04T19:00:00.000Z',
    seatSummary: { claimed: 6, total: 6, mine: { label: 'Pilot' } } as HydratedOperation['seatSummary'],
});

const pickMode = (mode: string) => window.localStorage.setItem('myrsi.operations.centre.mode', mode);
const panel = () => screen.getByTestId('owed-answers');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.ops = [KESTREL, ANSWERED, IN, FLEW];
    h.window = ALL;
    h.rpc.mockClear();
    pickMode('month');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.localStorage.clear();
});

describe('the calendar\'s side panel', () => {
    it('leads the rail while the calendar is on: the unanswered operation alone, and the month in two counts', () => {
        render(<OperationsCentre />);
        const rows = within(panel()).getAllByTestId('owed-row');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent('Op Kestrel');
        expect(rows[0]).toHaveTextContent(/5 of 15 seats/i);
        const month = screen.getByTestId('your-month');
        expect(within(month).getByRole('heading', { level: 2 })).toHaveTextContent('Your November');
        expect(within(screen.getByTestId('your-month-flown')).getByText('1')).toBeInTheDocument();
        expect(within(screen.getByTestId('your-month-coming')).getByText('1')).toBeInTheDocument();
        expect(month).not.toHaveTextContent(/missed|show rate|streak/i);
    });

    it('I\'m in answers through operation:set_intent with in; Pass with Can\'t', async () => {
        const { rerender } = render(<OperationsCentre />);
        fireEvent.click(within(panel()).getByRole('button', { name: /I'm in/i }));
        // Said at once, in its place: the row under it never slides up under a second tap, and its own buttons wait for the read.
        expect(within(panel()).getByRole('button', { name: /You're in/i })).toHaveAttribute('aria-pressed', 'true');
        expect(within(panel()).getByRole('button', { name: 'Pass' })).toBeDisabled();
        await vi.waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: KESTREL.id, intent: 'in' }));
        await vi.waitFor(() => expect(h.readOperationNow).toHaveBeenCalledWith(KESTREL.id));
        expect(within(panel()).getByTestId('owed-row')).toHaveTextContent('Op Kestrel');
        // The read after the write: answered, the row leaves.
        h.ops = [{ ...KESTREL, myIntent: 'in' }, ANSWERED, IN, FLEW];
        rerender(<OperationsCentre />);
        expect(within(panel()).queryByTestId('owed-row')).toBeNull();
        cleanup();
        h.ops = [KESTREL, ANSWERED, IN, FLEW];
        render(<OperationsCentre />);
        fireEvent.click(within(panel()).getByRole('button', { name: 'Pass' }));
        expect(within(panel()).getByRole('button', { name: 'Pass' })).toHaveAttribute('aria-pressed', 'true');
        await vi.waitFor(() => expect(h.rpc).toHaveBeenLastCalledWith('operation:set_intent', { operationId: KESTREL.id, intent: 'cant' }));
    });

    it('a list that cannot vouch for the month says Not counted, never 0', () => {
        h.window = null;
        render(<OperationsCentre />);
        expect(screen.getByTestId('your-month-flown')).toHaveTextContent('Not counted');
        expect(screen.getByTestId('your-month-coming')).toHaveTextContent('Not counted');
    });

    it('nothing owed is said only when the list can vouch for it', () => {
        h.ops = [ANSWERED, IN];
        render(<OperationsCentre />);
        expect(screen.getByTestId('owed-none')).toHaveTextContent('Nothing is waiting on you.');
        cleanup();
        h.ops = [ANSWERED, IN, op({ id: '00000000-0000-4000-8000-000000000005', name: 'Op Unread', myIntent: undefined })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('owed-none')).toHaveTextContent('Some answers could not be read.');
    });

    it('a list that does not vouch for what is upcoming says nothing in the list is waiting, never that answers went unread', () => {
        // A member is not told how far the list reaches (lib/db/ops.ts windowFor): every answer read, the list not vouched for.
        h.window = null;
        h.ops = [ANSWERED, IN];
        render(<OperationsCentre />);
        expect(screen.getByTestId('owed-none')).toHaveTextContent('Nothing in the list is waiting on you.');
    });

    it('is not drawn in the List or the Lanes', () => {
        pickMode('list');
        render(<OperationsCentre />);
        expect(screen.getByTestId('centre-rail')).toBeInTheDocument();
        expect(screen.queryByTestId('owed-answers')).toBeNull();
        expect(screen.queryByTestId('your-month')).toBeNull();
    });

    it('a weekly series of eight unanswered is one row, as in the list, and never said as more in the list', () => {
        const series = { id: 'series-a', everyWeeks: 1, weekday: 2, localTime: '20:00', timeZone: 'UTC', occurrences: 12, stopped: false } as NonNullable<HydratedOperation['series']>;
        const weekly = [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => op({
            id: `00000000-0000-4000-8000-0000000001${String(seq).padStart(2, '0')}`, name: 'Weekly patrol', series, seriesSeq: seq, seriesDetachedAt: null,
            scheduledStart: new Date(NOW + seq * 7 * 86_400_000).toISOString(),
        }));
        h.ops = [KESTREL, ...weekly];
        render(<OperationsCentre />);
        const rows = within(panel()).getAllByTestId('owed-row');
        expect(rows.map((r) => r.querySelector('button span')?.textContent)).toEqual(['Op Kestrel', 'Weekly patrol']);
        expect(screen.queryByTestId('owed-more')).toBeNull();
    });
});
