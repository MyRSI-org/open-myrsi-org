import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import { evList, evRow, EV_A, EV_B } from './helpers/eventsFixtures';

// =============================================================================
// v16 Events EB: the org's events on the Operations calendar. The rows come from the server's month read
// (`events&month=YYYY-MM`, one per UTC month the page touches); each is drawn apart from the operations (its own chip, never a
// tone edge, never dragged) and its popover opens the event's own page. A failed read says so, never a quiet month.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    ops: [] as unknown[],
    reads: [] as string[],
    answer: (_q: string): Promise<unknown> => Promise.resolve(null),
    viewEvent: vi.fn(),
    viewOperationDetails: vi.fn(),
    tz: 'UTC' as string,
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

// Partners' operations in the rail: tests/partnerOperationsRail.test.tsx.
vi.mock('../components/views/alliances/operations/PartnerOperationsRail', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshOperations: vi.fn().mockResolvedValue(undefined), isFetching: {}, rpcAction: vi.fn(), orgMeta: { features: {} } }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operations: h.ops, operationsUnavailable: false, operationsLoaded: true, operationTemplates: [],
        joinOperation: vi.fn(), acceptOperationInvite: vi.fn(), declineOperationInvite: vi.fn(),
        updateOperationStatus: vi.fn(), updateOperationDetails: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: vi.fn(), viewOperationDetails: h.viewOperationDetails, openOperations: vi.fn(), viewEvent: h.viewEvent }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getOperation: vi.fn(),
        getStateSubset: (q: string) => {
            h.reads.push(q);
            return h.answer(q);
        },
    },
}));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');
const { monthsBetween } = await import('../components/views/events/eventsModel');
const { EVENT_REFRESH } = await import('../hooks/useEvents');

const NOW = Date.parse('2026-11-17T09:00:00Z');
const op = (p: Partial<HydratedOperation> & { name: string }): HydratedOperation => ({
    id: '00000001-0000-4000-8000-000000000000', ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: '2026-11-10T10:00:00.000Z', updatedAt: '2026-11-10T10:00:00.000Z', isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [],
    seatSummary: { total: 4, claimed: 1, mine: null }, viewer: { staff: false, deputy: false, onRoster: false },
    ...p,
} as HydratedOperation);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view']);
    h.ops = [op({ name: 'OP LANTERN', scheduledStart: '2026-11-20T20:00:00.000Z', scheduledEnd: '2026-11-20T22:00:00.000Z' })];
    h.reads = [];
    h.tz = 'UTC';
    h.fmt.prefs.timezone = 'UTC';
    h.answer = () => Promise.resolve(evList([evRow()]));
    h.viewEvent.mockReset();
    h.viewOperationDetails.mockReset();
    try { window.localStorage.removeItem('myrsi.operations.centre.mode'); } catch { /* none */ }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const toScale = (scale: 'Month' | 'Week' | 'Day') => {
    if (!screen.queryByRole('radiogroup', { name: 'Calendar scale' })) fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Calendar scale' })).getByRole('radio', { name: scale }));
};

describe('the month read: asked for only while the calendar is on screen, for each UTC month the page touches', () => {
    it('the list asks nothing; the month asks its own month', async () => {
        render(<OperationsCentre />);
        // The read is asked on a microtask: let it run before saying nothing was asked.
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(h.reads).toEqual([]);
        toScale('Month');
        await screen.findByTestId('calendar-event');
        expect(h.reads).toEqual(['events&month=2026-11']);
    });

    it('a zone ahead of UTC asks for the month before too (its 1st begins on the last day of it in UTC)', async () => {
        h.fmt.prefs.timezone = 'Australia/Sydney';
        render(<OperationsCentre />);
        toScale('Month');
        await screen.findByTestId('calendar-event');
        expect(h.reads.sort()).toEqual(['events&month=2026-10', 'events&month=2026-11']);
    });

    it('monthsBetween: the months an instant window touches, never more than three', () => {
        expect(monthsBetween(Date.parse('2026-10-31T13:00:00Z'), Date.parse('2026-11-30T13:00:00Z'))).toEqual(['2026-10', '2026-11']);
        expect(monthsBetween(Date.parse('2026-12-31T00:00:00Z'), Date.parse('2027-01-01T00:00:00Z'))).toEqual(['2026-12']);
        expect(monthsBetween(0, Date.parse('2030-01-01T00:00:00Z'))).toHaveLength(3);
        expect(monthsBetween(5, 5)).toEqual([]);
    });

    it('without operations:view nothing is asked', async () => {
        h.perms = new Set();
        render(<OperationsCentre />);
        toScale('Month');
        await act(async () => { await Promise.resolve(); });
        expect(h.reads).toEqual([]);
    });
});

describe('an event row is drawn apart from the operations and opens the event page', () => {
    it('the month draws the event on its day as an event chip, not an operation chip', async () => {
        render(<OperationsCentre />);
        toScale('Month');
        const chip = await screen.findByTestId('calendar-event');
        expect(chip).toHaveAttribute('data-event', EV_A);
        expect(chip).not.toHaveAttribute('data-op');
        expect(chip).not.toHaveAttribute('draggable');
        expect(chip).toHaveTextContent('Friday pub night');
        expect(chip).toHaveTextContent('Event · 19:00');
        // The operation stays an operation chip.
        expect(screen.getAllByTestId('month-op')[0]).toHaveTextContent('OP LANTERN');
        expect(screen.getAllByTestId('calendar-event')).toHaveLength(1);
        // The month as a list on a narrow column carries it too.
        expect(screen.getByTestId('calendar-list-event')).toHaveTextContent('Friday pub night');
    });

    // Sweep (eb-events review-correctness): a day's events share the cell's cap with its operations; the rest wait behind
    // "+N more", which opens the whole day.
    it('a busy day draws three chips in all and "+N more" counts the rest, events included; opening it draws every one', async () => {
        const ids = ['f1', 'f2', 'f3', 'f4', 'f5'].map((s) => `00000000-0000-4000-8000-0000000000${s}`);
        h.answer = () => Promise.resolve(evList(ids.map((id, i) => evRow({ id, title: `Night ${i + 1}` }))));
        render(<OperationsCentre />);
        toScale('Month');
        await screen.findAllByTestId('calendar-event');
        const cell = screen.getAllByTestId('month-op')[0].closest('[role="gridcell"]') as HTMLElement;
        expect(within(cell).getAllByTestId('month-op')).toHaveLength(1);
        expect(within(cell).getAllByTestId('calendar-event')).toHaveLength(2);
        const more = within(cell).getByRole('button', { name: '+3 more' });
        fireEvent.click(more);
        expect(within(cell).getAllByTestId('calendar-event')).toHaveLength(5);
        expect(within(cell).queryByRole('button', { name: /more$/ })).toBeNull();
    });

    it("the chip says the viewer's own answer", async () => {
        h.answer = () => Promise.resolve(evList([evRow({ myAnswer: 'going' })]));
        render(<OperationsCentre />);
        toScale('Month');
        expect(await screen.findByTestId('calendar-event')).toHaveTextContent('Going · 19:00');
    });

    it("its popover says what, when and where, and Open the event opens the event's own page", async () => {
        render(<OperationsCentre />);
        toScale('Month');
        fireEvent.click(await screen.findByTestId('calendar-event'));
        const pop = await screen.findByTestId('calendar-event-popover');
        expect(pop).toHaveTextContent('Friday pub night');
        expect(pop).toHaveTextContent('Area18, ArcCorp');
        expect(pop).toHaveTextContent('Fri 20 Nov · 19:00');
        fireEvent.click(within(pop).getByTestId('calendar-event-open'));
        expect(h.viewEvent).toHaveBeenCalledWith(EV_A);
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
    });

    it('the week draws the day\'s events in their own row under the day heads; the day too', async () => {
        h.answer = () => Promise.resolve(evList([evRow(), evRow({ id: EV_B, title: 'Open day', startsAt: '2026-11-19T12:00:00.000Z' })]));
        render(<OperationsCentre />);
        toScale('Week');
        await screen.findAllByTestId('calendar-event');
        const rows = screen.getAllByTestId('calendar-day-events');
        expect(rows).toHaveLength(7);
        expect(rows[3]).toHaveTextContent('Open day');
        expect(rows[4]).toHaveTextContent('Friday pub night');
        // Never a block on the clock: no time-grid column holds an event.
        for (const col of screen.getAllByTestId('calendar-day-column')) expect(within(col).queryByTestId('calendar-event')).toBeNull();
    });

    it('a row the read sent outside the page is not drawn (the window is the page)', async () => {
        h.answer = () => Promise.resolve(evList([evRow({ startsAt: '2026-12-02T19:00:00.000Z' })]));
        render(<OperationsCentre />);
        toScale('Month');
        await waitFor(() => expect(h.reads.length).toBe(1));
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('calendar-event')).toBeNull();
    });
});

describe('The calendar never draws a quiet month for a failed read', () => {
    it('a failed read says so with Try again, and a retry draws the rows', async () => {
        let fail = true;
        h.answer = () => (fail ? Promise.reject(new Error('500')) : Promise.resolve(evList([evRow()])));
        render(<OperationsCentre />);
        toScale('Month');
        const line = await screen.findByTestId('calendar-events-failed');
        expect(line).toHaveTextContent("Events couldn't be loaded.");
        fail = false;
        fireEvent.click(within(line).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('calendar-event')).toBeInTheDocument();
        expect(screen.queryByTestId('calendar-events-failed')).toBeNull();
    });

    for (const scale of ['Month', 'Week', 'Day'] as const) {
        it(`${scale}: with no operations, a failed read never says "Nothing on this ${scale.toLowerCase()}."; a known empty read does`, async () => {
            h.ops = [];
            let fail = true;
            h.answer = () => (fail ? Promise.reject(new Error('500')) : Promise.resolve(evList([])));
            render(<OperationsCentre />);
            toScale(scale);
            const line = await screen.findByTestId('calendar-events-failed');
            expect(screen.queryByTestId('calendar-empty')).toBeNull();
            expect(screen.queryByText(/^Nothing on this/)).toBeNull();
            fail = false;
            fireEvent.click(within(line).getByRole('button', { name: 'Try again' }));
            await waitFor(() => expect(screen.queryByTestId('calendar-events-failed')).toBeNull());
            expect(await screen.findAllByText(`Nothing on this ${scale.toLowerCase()}.`)).not.toHaveLength(0);
        });
    }

    it('an answer that is not the read is a failed read, not an empty month', async () => {
        h.answer = () => Promise.resolve({ rows: 'nope' });
        render(<OperationsCentre />);
        toScale('Month');
        expect(await screen.findByTestId('calendar-events-failed')).toBeInTheDocument();
    });

    it('a month at its 200 says the calendar may not show every event', async () => {
        h.answer = () => Promise.resolve(evList(Array.from({ length: 200 }, (_, i) => evRow({ id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}` }))));
        render(<OperationsCentre />);
        toScale('Month');
        expect(await screen.findByTestId('calendar-events-capped')).toBeInTheDocument();
    });

    it('A month at its 200 claims no empty day, week or month (the cut may have taken events from the page)', async () => {
        h.ops = [];
        h.answer = () => Promise.resolve(evList(Array.from({ length: 200 }, (_, i) => evRow({
            id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, startsAt: '2026-11-02T19:00:00.000Z',
        }))));
        render(<OperationsCentre />);
        toScale('Day');
        expect(await screen.findByTestId('calendar-events-capped')).toBeInTheDocument();
        expect(screen.queryByText('Nothing on this day.')).toBeNull();
        toScale('Week');
        expect(screen.queryByText('Nothing on this week.')).toBeNull();
        toScale('Month');
        expect(screen.queryByText('Nothing on this month.')).toBeNull();
    });

    it('event_update re-reads the month', async () => {
        render(<OperationsCentre />);
        toScale('Month');
        await screen.findByTestId('calendar-event');
        expect(h.reads).toHaveLength(1);
        await act(async () => { window.dispatchEvent(new CustomEvent(EVENT_REFRESH)); });
        await waitFor(() => expect(h.reads).toHaveLength(2));
    });
});
