import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The Operations rework, the centre's calendar (walkthrough #8, #9: v15 had them, v16 had dropped them):
//   - Month · Week · Day beside the lanes; the week and the day on a time grid, the week a list on a phone;
//   - a creator's press on a free slot (or a day's "+") opens the create page with that start filled in;
//   - the staff move an operation's time from the calendar (drag, or the popover's "Move to") through the
//     same operation:update the order uses, its refusal said in words;
//   - the staff's popover carries the header's own status moves (Publish / Go live / Close / Reopen); a
//     member gets no popover and no control: a press opens the operation. Hidden, never greyed.
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        perms: new Set<string>(),
        me: { id: 5, name: 'Kael', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
        ops: [] as unknown[],
        refreshOperations: vi.fn(),
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        updateStatus: vi.fn(),
        updateDetails: vi.fn(),
        confirm: vi.fn(),
        rpc: vi.fn(),
    };
    return Object.assign(state, {
        fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    });
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
// The module header reads the view gate (hooks/useJumpTo useViewGateContext), which reads Government's switch.
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshOperations: h.refreshOperations, isFetching: {}, rpcAction: h.rpc, orgMeta: { features: {} } }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operations: h.ops, operationsUnavailable: false, operationsLoaded: true, operationTemplates: [],
        joinOperation: vi.fn(), acceptOperationInvite: vi.fn(), declineOperationInvite: vi.fn(),
        updateOperationStatus: h.updateStatus, updateOperationDetails: h.updateDetails,
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, viewOperationDetails: h.viewOperationDetails }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
// v16 Events EB: the calendar's events month read answers an empty month (a page is said to be empty only once that read is known).
vi.mock('../services/apiService', () => ({
    default: {
        getOperation: vi.fn(),
        getStateSubset: (q: string) => (q.startsWith('events&month=') ? Promise.resolve({ rows: [], meta: { complete: true }, next: null }) : Promise.reject(new Error(`unexpected read ${q}`))),
    },
}));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');
const model = await import('../components/views/operations/centre/centreModel');
const { peekCreateStart, clearCreateStart, stageCreateStart } = await import('../components/views/operations/create/createModel');
const { RETURNS } = await import('../components/views/operations/shell/tabMap');
const { HOUR_PX } = await import('../components/views/operations/centre/CalendarView');
const { zonedParts } = await import('../lib/operations/lanes');

const NOW = Date.parse('2026-09-15T17:50:00Z'); // Tue 15 Sep 2026, 17:50 UTC
const iso = (s: string) => new Date(s).toISOString();
const STAFF = { staff: true, deputy: false, onRoster: false };
const DEPUTY = { staff: false, deputy: true, onRoster: true };
const MEMBER = { staff: false, deputy: false, onRoster: false };
let n = 0;
const op = (p: Partial<HydratedOperation> & { name: string }): HydratedOperation => ({
    id: `0000${(++n).toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`, ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [{ label: 'MED-NET' }],
    seatSummary: { total: 4, claimed: 1, mine: null }, viewer: MEMBER,
    ...p,
} as HydratedOperation);
const lantern = (p: Partial<HydratedOperation> = {}) => op({
    name: 'OP LANTERN — Night SAR sweep', scheduledStart: iso('2026-09-16T20:00:00Z'), scheduledEnd: iso('2026-09-16T22:00:00Z'), ...p,
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view']);
    h.me = { id: 5, name: 'Kael', organizationId: 'org-1' };
    h.ops = [];
    for (const f of [h.refreshOperations, h.setActiveView, h.viewOperationDetails, h.updateStatus, h.updateDetails, h.confirm, h.rpc]) f.mockReset();
    h.refreshOperations.mockResolvedValue(undefined);
    h.updateStatus.mockResolvedValue(undefined);
    h.updateDetails.mockResolvedValue(null);
    h.confirm.mockResolvedValue(true);
    clearCreateStart();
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
const nav = () => screen.getByTestId('calendar-nav');
const column = (day: string) => screen.getAllByTestId('calendar-day-column').find((c) => c.getAttribute('data-day') === day) as HTMLElement;
/** clientY for a minute of the day (jsdom puts every box at 0, so the offset is the coordinate). */
const yOf = (minute: number) => (minute / 60) * HOUR_PX + 1;
/** jsdom has no DragEvent: a mouse event of the drag's type carries the coordinate React reads. */
const dragEvent = (type: 'dragover' | 'drop', clientY: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
const dragOverAt = (el: HTMLElement, clientY: number) => act(() => { el.dispatchEvent(dragEvent('dragover', clientY)); });
const dropAt = async (el: HTMLElement, clientY: number) => act(async () => { el.dispatchEvent(dragEvent('drop', clientY)); });

describe('Month · Week · Day (#8 returns)', () => {
    it('the week is seven days on the clock, Monday first; its bar moves a week at a time and comes back to today', () => {
        h.ops = [lantern()];
        render(<OperationsCentre />);
        toScale('Week');
        expect(nav()).toHaveTextContent('14–20 Sep 2026');
        const grid = screen.getByTestId('time-grid');
        expect(grid).toHaveAttribute('data-op-home', 'calendar-week');
        expect(screen.getAllByTestId('calendar-day-column').map((c) => c.getAttribute('data-day'))).toEqual([
            '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', '2026-09-18', '2026-09-19', '2026-09-20',
        ]);
        // The block sits on its day, from its start, as long as its window (20:00 to 22:00).
        const block = within(column('2026-09-16')).getByTestId('calendar-op');
        expect(block).toHaveTextContent('OP LANTERN');
        expect(block.style.top).toBe(`${(20 * HOUR_PX) + 1}px`);
        expect(block.style.height).toBe(`${2 * HOUR_PX - 2}px`);
        // Today is marked, and the clock's line runs across it.
        expect(within(column('2026-09-15')).getByTestId('calendar-now')).toBeInTheDocument();
        fireEvent.click(within(nav()).getByRole('button', { name: 'Next week' }));
        expect(nav()).toHaveTextContent('21–27 Sep 2026');
        fireEvent.click(within(nav()).getByRole('button', { name: 'Today' }));
        expect(nav()).toHaveTextContent('14–20 Sep 2026');
        expect(within(nav()).queryByRole('button', { name: 'Today' })).toBeNull();
    });

    it('a day head, or a day in the month, shows that day; the day steps a day at a time', () => {
        h.ops = [lantern()];
        render(<OperationsCentre />);
        toScale('Week');
        // The grid's head (the phone's day list carries the same button; the container query shows one).
        fireEvent.click(screen.getAllByRole('button', { name: 'Wed 16 Sep, show the day' })[0]);
        expect(within(screen.getByRole('radiogroup', { name: 'Calendar scale' })).getByRole('radio', { name: 'Day' })).toBeChecked();
        expect(nav()).toHaveTextContent('Wed 16 Sep 2026');
        expect(screen.getByTestId('time-grid')).toHaveAttribute('data-op-home', 'calendar-day');
        expect(screen.getAllByTestId('calendar-day-column')).toHaveLength(1);
        expect(screen.getByTestId('calendar-op')).toHaveTextContent('OP LANTERN');
        fireEvent.click(within(nav()).getByRole('button', { name: 'Previous day' }));
        expect(nav()).toHaveTextContent('Tue 15 Sep 2026');
        toScale('Month');
        fireEvent.click(screen.getAllByRole('button', { name: 'Thu 17 Sep, show the day' })[0]);
        expect(nav()).toHaveTextContent('Thu 17 Sep 2026');
    });

    it('the last scale used is the one you get back (a per-viewer convenience)', () => {
        render(<OperationsCentre />);
        toScale('Day');
        cleanup();
        render(<OperationsCentre />);
        expect(screen.getByTestId('calendar-day')).toBeInTheDocument();
    });

    it('overlapping operations sit side by side; the week is a day list on a phone', () => {
        h.ops = [lantern(), op({ name: 'OP KESTREL — Convoy screen', scheduledStart: iso('2026-09-16T21:00:00Z'), scheduledEnd: iso('2026-09-16T23:00:00Z') })];
        render(<OperationsCentre />);
        toScale('Week');
        const blocks = within(column('2026-09-16')).getAllByTestId('calendar-op');
        expect(blocks.map((b) => b.style.width)).toEqual(['calc(50% - 4px)', 'calc(50% - 4px)']);
        expect(blocks.map((b) => b.style.left)).toEqual(['calc(0% + 2px)', 'calc(50% + 2px)']);
        // The container query hides the grid below 40rem and shows the list (both are in the tree in jsdom).
        expect(screen.getByTestId('time-grid').parentElement?.className).toContain('@max-[40rem]:hidden');
        const list = screen.getByTestId('calendar-week-list');
        expect(list.className).toContain('@max-[40rem]:flex');
        expect(list).toHaveTextContent('OP LANTERN');
        expect(list).toHaveTextContent('OP KESTREL');
    });
});

describe('start a new operation from the calendar', () => {
    it('a creator\'s press on a free slot opens the create page with that day and time filled in', () => {
        h.perms.add('operations:create');
        render(<OperationsCentre />);
        toScale('Week');
        const slots = within(column('2026-09-16')).getByTestId('calendar-slots');
        fireEvent.pointerMove(slots, { clientY: yOf(20 * 60 + 30) });
        expect(within(column('2026-09-16')).getByTestId('calendar-ghost')).toHaveTextContent('+ 20:30');
        fireEvent.click(slots, { clientY: yOf(20 * 60 + 30) });
        expect(h.setActiveView).toHaveBeenLastCalledWith('operation-new');
        expect(peekCreateStart()).toEqual({ date: '2026-09-16', time: '20:30' });
    });

    it('today\'s past slots and earlier days start nothing; the day\'s "+" is the keyboard\'s way, a day with no time', () => {
        h.perms.add('operations:create');
        render(<OperationsCentre />);
        toScale('Week');
        // Earlier in the week: no slots, no "+".
        expect(within(column('2026-09-14')).queryByTestId('calendar-slots')).toBeNull();
        expect(screen.queryByRole('button', { name: 'New operation on Mon 14 Sep' })).toBeNull();
        // Today before 17:50 starts nothing; after it does.
        fireEvent.click(within(column('2026-09-15')).getByTestId('calendar-slots'), { clientY: yOf(9 * 60) });
        expect(h.setActiveView).not.toHaveBeenCalled();
        fireEvent.click(screen.getAllByRole('button', { name: 'New operation on Thu 17 Sep' })[0]);
        expect(h.setActiveView).toHaveBeenLastCalledWith('operation-new');
        expect(peekCreateStart()).toEqual({ date: '2026-09-17', time: '' });
    });

    it('without operations:create there is no slot, no "+" and no ghost (hidden, never greyed)', () => {
        render(<OperationsCentre />);
        toScale('Week');
        expect(screen.queryAllByTestId('calendar-slots')).toHaveLength(0);
        expect(screen.queryAllByTestId('calendar-new-day')).toHaveLength(0);
        toScale('Month');
        expect(screen.queryAllByTestId('calendar-new-day')).toHaveLength(0);
    });

    it('the hand-off takes a real date and a 24-hour time only, and is read once', () => {
        stageCreateStart({ date: '2026-09-16', time: '25:00' });
        expect(peekCreateStart()).toEqual({ date: '2026-09-16', time: '' });
        stageCreateStart({ date: 'next tuesday' });
        expect(peekCreateStart()).toBeNull();
        stageCreateStart({ date: '2026-09-16', time: '07:30' });
        expect(peekCreateStart()).toEqual({ date: '2026-09-16', time: '07:30' });
        clearCreateStart();
        expect(peekCreateStart()).toBeNull();
    });
});

describe('the status from the calendar (#9 returns): the staff\'s popover, nobody else\'s', () => {
    it('the anchors the shell\'s list of returns names are drawn here', async () => {
        h.ops = [lantern({ viewer: STAFF })];
        render(<OperationsCentre />);
        toScale('Week');
        const week = RETURNS.find((r) => r.row === 8);
        expect(document.querySelector(`[data-op-home="${week?.anchor}"]`)).not.toBeNull();
        fireEvent.click(screen.getByTestId('calendar-op'));
        const status = RETURNS.find((r) => r.row === 9);
        expect(await screen.findByTestId('calendar-popover')).toBeInTheDocument();
        expect(document.querySelector(`[data-op-home="${status?.anchor}"]`)).not.toBeNull();
    });

    it('a member\'s press opens the operation: no popover, no move, no drag', () => {
        h.ops = [lantern()];
        render(<OperationsCentre />);
        toScale('Week');
        const block = screen.getByTestId('calendar-op');
        expect(block).not.toHaveAttribute('draggable');
        fireEvent.click(block);
        expect(h.viewOperationDetails).toHaveBeenLastCalledWith(h.ops[0]);
        expect(screen.queryByTestId('calendar-popover')).toBeNull();
        toScale('Month');
        fireEvent.click(screen.getAllByTestId('month-op')[0]);
        expect(screen.queryByTestId('calendar-popover')).toBeNull();
    });

    it('staff: Go live from the popover asks first and goes through operation:update_status; a refusal is said there', async () => {
        const lan = lantern({ viewer: STAFF });
        h.ops = [lan];
        render(<OperationsCentre />);
        toScale('Week');
        fireEvent.click(screen.getByTestId('calendar-op'));
        const pop = await screen.findByTestId('calendar-popover');
        expect(pop).toHaveTextContent('Scheduled');
        expect(pop).toHaveTextContent('Wed 16 Sep · 20:00–22:00');
        expect(within(pop).getByTestId('cal-move-goLive')).toHaveTextContent('Go live');
        expect(within(pop).getByTestId('cal-move-unpublish')).toHaveTextContent('Back to draft');
        await act(async () => { fireEvent.click(within(pop).getByTestId('cal-move-goLive')); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Go live now?' }));
        expect(h.updateStatus).toHaveBeenCalledWith(lan.id, OperationStatus.Active);
        // Landed: the popover closes.
        expect(screen.queryByTestId('calendar-popover')).toBeNull();

        h.updateStatus.mockRejectedValueOnce(new Error('Another officer already moved it.'));
        fireEvent.click(screen.getByTestId('calendar-op'));
        const again = await screen.findByTestId('calendar-popover');
        await act(async () => { fireEvent.click(within(again).getByTestId('cal-move-goLive')); });
        expect(within(again).getByTestId('calendar-refusal')).toHaveTextContent('Another officer already moved it.');
    });

    it('a draft\'s Publish names its gaps instead of sending, as the header does', async () => {
        h.ops = [lantern({ status: OperationStatus.Planning, viewer: STAFF, commsPlan: [] })];
        render(<OperationsCentre />);
        toScale('Week');
        fireEvent.click(screen.getByTestId('calendar-op'));
        const pop = await screen.findByTestId('calendar-popover');
        await act(async () => { fireEvent.click(within(pop).getByTestId('cal-move-publish')); });
        expect(h.updateStatus).not.toHaveBeenCalled();
        expect(within(pop).getByTestId('calendar-refusal')).toHaveTextContent(/^Not ready to publish: /);
    });

    it('a live deputy gets Close only (Go live and Close are theirs), and never the order\'s time', async () => {
        h.ops = [op({ name: 'OP THRESHER', status: OperationStatus.Active, scheduledStart: iso('2026-09-15T17:00:00Z'), activeStartTime: iso('2026-09-15T17:07:00Z'), viewer: DEPUTY })];
        render(<OperationsCentre />);
        toScale('Day');
        fireEvent.click(screen.getByTestId('calendar-op'));
        const pop = await screen.findByTestId('calendar-popover');
        expect(within(pop).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Close', 'Open the operation', 'Add to calendar']);
        expect(within(pop).queryByTestId('calendar-move')).toBeNull();
    });

    it('a classified operation off the roster asks for its code, whoever presses it', () => {
        h.ops = [{ ...lantern({ viewer: STAFF }), withheld: 'code' as const, name: 'OP SECRET' } as HydratedOperation];
        render(<OperationsCentre />);
        toScale('Week');
        expect(screen.getByTestId('calendar-op')).toHaveTextContent('Classified');
        expect(screen.queryByText(/SECRET/)).toBeNull();
        fireEvent.click(screen.getByTestId('calendar-op'));
        expect(screen.queryByTestId('calendar-popover')).toBeNull();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
});

describe('the staff move an operation\'s time from the calendar (the order\'s own rules)', () => {
    it('"Move to" sends the new start through operation:update; the window keeps its length', async () => {
        const lan = lantern({ viewer: STAFF });
        h.ops = [lan];
        render(<OperationsCentre />);
        toScale('Week');
        fireEvent.click(screen.getByTestId('calendar-op'));
        const form = await screen.findByTestId('calendar-move');
        expect(within(form).getByLabelText('Date')).toHaveValue('2026-09-16');
        expect(within(form).getByLabelText('Time, 24-hour')).toHaveValue('20:00');
        fireEvent.change(within(form).getByLabelText('Date'), { target: { value: '2026-09-18' } });
        fireEvent.change(within(form).getByLabelText('Time, 24-hour'), { target: { value: '1930' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Move' })); });
        expect(h.updateDetails).toHaveBeenCalledWith(lan.id, { scheduledStart: '2026-09-18T19:30:00.000Z', scheduledEnd: '2026-09-18T21:30:00.000Z' });
        // A deliberate form needs no second question.
        expect(h.confirm).not.toHaveBeenCalled();
    });

    it('a time that is not one is said, and nothing is sent; the server\'s refusal is said in the popover', async () => {
        h.ops = [lantern({ viewer: STAFF })];
        render(<OperationsCentre />);
        toScale('Week');
        fireEvent.click(screen.getByTestId('calendar-op'));
        const form = await screen.findByTestId('calendar-move');
        fireEvent.change(within(form).getByLabelText('Time, 24-hour'), { target: { value: 'soon' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Move' })); });
        expect(h.updateDetails).not.toHaveBeenCalled();
        expect(screen.getByTestId('calendar-refusal')).toHaveTextContent('Give a date and a 24-hour time, like 20:00.');
        h.updateDetails.mockRejectedValueOnce(new Error("A hull it holds is booked elsewhere then."));
        fireEvent.change(within(form).getByLabelText('Time, 24-hour'), { target: { value: '21:00' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Move' })); });
        expect(screen.getByTestId('calendar-refusal')).toHaveTextContent('A hull it holds is booked elsewhere then.');
    });

    it('a drag to another slot asks first, then moves it there; a refusal is said above the calendar', async () => {
        const lan = lantern({ viewer: STAFF });
        h.ops = [lan];
        render(<OperationsCentre />);
        toScale('Week');
        const block = screen.getByTestId('calendar-op');
        expect(block).toHaveAttribute('draggable', 'true');
        fireEvent.dragStart(block);
        const target = column('2026-09-17');
        dragOverAt(target, yOf(19 * 60));
        expect(within(target).getByTestId('calendar-ghost')).toHaveTextContent('Move to 19:00');
        await dropAt(target, yOf(19 * 60));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Move OP LANTERN?', message: 'It moves to Thu 17 Sep 19:00. Everyone sees the new time.' }));
        expect(h.updateDetails).toHaveBeenCalledWith(lan.id, { scheduledStart: '2026-09-17T19:00:00.000Z', scheduledEnd: '2026-09-17T21:00:00.000Z' });

        h.updateDetails.mockRejectedValueOnce(new Error('The order froze at go-live.'));
        fireEvent.dragStart(screen.getByTestId('calendar-op'));
        await dropAt(column('2026-09-18'), yOf(19 * 60));
        expect(screen.getByTestId('centre-refusal')).toHaveTextContent('OP LANTERN: The order froze at go-live.');
    });

    it('backing out of the question moves nothing; a month drop keeps the time of day', async () => {
        const lan = lantern({ viewer: STAFF });
        h.ops = [lan];
        h.confirm.mockResolvedValueOnce(false);
        render(<OperationsCentre />);
        toScale('Month');
        fireEvent.dragStart(screen.getAllByTestId('month-op')[0]);
        const cell = screen.getAllByRole('gridcell').find((c) => within(c).queryByRole('button', { name: 'Mon 21 Sep, show the day' })) as HTMLElement;
        await act(async () => { fireEvent.drop(cell); });
        expect(h.updateDetails).not.toHaveBeenCalled();
        fireEvent.dragStart(screen.getAllByTestId('month-op')[0]);
        await act(async () => { fireEvent.drop(cell); });
        expect(h.updateDetails).toHaveBeenCalledWith(lan.id, { scheduledStart: '2026-09-21T20:00:00.000Z', scheduledEnd: '2026-09-21T22:00:00.000Z' });
    });

    it('a live operation\'s time is frozen: the staff get its status moves, but no move and no drag', async () => {
        h.ops = [op({ name: 'OP THRESHER', status: OperationStatus.Active, scheduledStart: iso('2026-09-15T17:00:00Z'), activeStartTime: iso('2026-09-15T17:07:00Z'), viewer: STAFF })];
        render(<OperationsCentre />);
        toScale('Day');
        const block = screen.getByTestId('calendar-op');
        expect(block).not.toHaveAttribute('draggable');
        fireEvent.click(block);
        const pop = await screen.findByTestId('calendar-popover');
        expect(within(pop).getByTestId('cal-move-close')).toBeInTheDocument();
        expect(within(pop).queryByTestId('calendar-move')).toBeNull();
    });
});

describe('the calendar\'s rules (centreModel, pure)', () => {
    const tz = 'UTC';

    it('a day\'s blocks: overlaps share columns per run; no end is an hour; past midnight is cut at the day', () => {
        const day = { year: 2026, month: 9, day: 16 };
        const a = lantern();
        const b = op({ name: 'B', scheduledStart: iso('2026-09-16T21:00:00Z'), scheduledEnd: iso('2026-09-17T02:00:00Z') });
        const c = op({ name: 'C', scheduledStart: iso('2026-09-16T08:00:00Z') });
        const blocks = model.dayBlocks([a, b, c], day, tz, zonedParts);
        const of = (o: HydratedOperation) => blocks.find((x) => x.op.id === o.id);
        expect(of(c)).toMatchObject({ startMin: 480, endMin: 540, col: 0, cols: 1 });
        expect(of(a)).toMatchObject({ startMin: 1200, endMin: 1320, col: 0, cols: 2 });
        expect(of(b)).toMatchObject({ startMin: 1260, endMin: 1440, col: 1, cols: 2 });
    });

    it('a move keeps the window\'s length; no end stays no end; a non-time is nothing', () => {
        const a = lantern();
        expect(model.movedWindow(a, '2026-09-20T10:00:00.000Z')).toEqual({ scheduledStart: '2026-09-20T10:00:00.000Z', scheduledEnd: '2026-09-20T12:00:00.000Z' });
        expect(model.movedWindow({ scheduledStart: a.scheduledStart, scheduledEnd: undefined }, '2026-09-20T10:00:00.000Z')).toEqual({ scheduledStart: '2026-09-20T10:00:00.000Z', scheduledEnd: null });
        expect(model.movedWindow(a, 'later')).toBeNull();
    });

    it('slots, titles and paging', () => {
        expect(model.slotAt(-5, 44)).toBe(0);
        expect(model.slotAt(Number.NaN, 44)).toBe(0);
        expect(model.slotAt(44 * 20.5 + 1, 44)).toBe(20 * 60 + 30);
        expect(model.slotAt(44 * 30, 44)).toBe(23 * 60 + 30);
        expect(model.calendarTitle({ year: 2026, month: 9, day: 30 }, 'week', [])).toBe('28 Sep – 4 Oct 2026');
        expect(model.calendarTitle({ year: 2026, month: 12, day: 31 }, 'week', [])).toBe('28 Dec 2026 – 3 Jan 2027');
        expect(model.moveCursor({ year: 2026, month: 1, day: 31 }, 'month', 1)).toEqual({ year: 2026, month: 2, day: 28 });
        expect(model.moveCursor({ year: 2026, month: 9, day: 15 }, 'week', -1)).toEqual({ year: 2026, month: 9, day: 8 });
    });

    it('no em-dash on the calendar\'s own words', () => {
        h.perms = new Set(['operations:view', 'operations:create']);
        h.ops = [lantern({ viewer: STAFF })];
        render(<OperationsCentre />);
        for (const s of ['Month', 'Week', 'Day'] as const) {
            toScale(s);
            const own = (screen.getByTestId('centre-main').textContent ?? '').replace(/OP LANTERN — Night SAR sweep/g, '');
            expect(own).not.toContain('—');
        }
    });
});

describe('the review: keyboard, screen readers, the late op, the empty page', () => {
    it('the month grid is ONE tab stop: today\'s controls are tabbable, every other day\'s are not; the arrows, Home and End move the day', () => {
        h.perms = new Set(['operations:view', 'operations:create']);
        h.ops = [lantern({ viewer: STAFF }), op({ name: 'OP TALON', scheduledStart: iso('2026-09-24T19:00:00Z'), viewer: STAFF })];
        render(<OperationsCentre />);
        toScale('Month');
        const grid = screen.getByRole('grid', { name: 'September 2026' });
        const head = (d: number) => grid.querySelector(`[data-day-head="${d}"]`) as HTMLElement;
        const tabbable = [...grid.querySelectorAll('button')].filter((b) => b.tabIndex >= 0);
        // Today (Tue 15): its number and its "+"; nothing from any other day.
        expect(tabbable).toEqual([head(15), within(head(15).parentElement as HTMLElement).getByTestId('calendar-new-day')]);
        expect(within(grid).getAllByTestId('month-op').every((b) => b.tabIndex === -1)).toBe(true);
        act(() => { head(15).focus(); });
        fireEvent.keyDown(head(15), { key: 'ArrowRight' });
        expect(document.activeElement).toBe(head(16));
        // The day moved: Wed 16's operation is reachable by Tab now, today's controls are not.
        expect(within(grid).getAllByTestId('month-op').find((b) => /LANTERN/.test(b.textContent ?? ''))?.tabIndex).toBe(0);
        expect(head(15).tabIndex).toBe(-1);
        fireEvent.keyDown(head(16), { key: 'ArrowDown' });
        expect(document.activeElement).toBe(head(23));
        fireEvent.keyDown(head(23), { key: 'End' });
        expect(document.activeElement).toBe(head(27));
        fireEvent.keyDown(head(27), { key: 'Home' });
        expect(document.activeElement).toBe(head(21));
        // The edge holds: no day past the month's last.
        for (let i = 0; i < 3; i += 1) fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(head(30));
        // Enter on a day is the day's own button: it shows the day.
        fireEvent.click(head(30));
        expect(nav()).toHaveTextContent('Wed 30 Sep 2026');
    });

    it('a published op whose start has passed and is not live is called Late (v15\'s Overdue); a live or later one is not', () => {
        h.ops = [
            op({ name: 'OP RIVET', scheduledStart: iso('2026-09-15T16:00:00Z'), scheduledEnd: iso('2026-09-15T17:00:00Z') }),
            op({ name: 'OP EMBER', status: OperationStatus.Active, scheduledStart: iso('2026-09-15T15:00:00Z'), activeStartTime: iso('2026-09-15T15:00:00Z') }),
            lantern(),
        ];
        render(<OperationsCentre />);
        toScale('Week');
        const blocks = screen.getAllByTestId('calendar-op');
        expect(blocks.find((b) => /RIVET/.test(b.textContent ?? ''))).toHaveTextContent('Late · 16:00');
        expect(blocks.find((b) => /EMBER/.test(b.textContent ?? ''))).not.toHaveTextContent('Late');
        expect(blocks.find((b) => /LANTERN/.test(b.textContent ?? ''))).not.toHaveTextContent('Late');
    });

    it('a block too short for its line still names its time to a screen reader', () => {
        h.ops = [lantern({ scheduledEnd: iso('2026-09-16T20:30:00Z') })];
        render(<OperationsCentre />);
        toScale('Week');
        const block = screen.getByTestId('calendar-op');
        const hidden = block.querySelector('.sr-only');
        expect(hidden).toHaveTextContent('20:00');
    });

    it('a time-grid block is opaque under its tone, so the clock\'s line never runs through its words', () => {
        h.ops = [op({ name: 'OP THRESHER', status: OperationStatus.Active, scheduledStart: iso('2026-09-15T17:00:00Z'), scheduledEnd: iso('2026-09-15T20:00:00Z'), activeStartTime: iso('2026-09-15T17:00:00Z') })];
        render(<OperationsCentre />);
        toScale('Day');
        const block = screen.getByTestId('calendar-op');
        expect(block.className.split(/\s+/)).toContain('bg-panel');
        expect(block.className).not.toContain('bg-ok/8');
        expect(block.querySelector('[aria-hidden="true"].absolute')?.className).toContain('bg-ok/8');
        // The now line is the scale's z-base (1, styles/surfaces.css), the block a local step over it (z-2).
        const z = (cls: string) => { const v = /(?:^|\s)z-(base|\d)(?:\s|$)/.exec(cls)?.[1]; return v === 'base' ? 1 : Number(v); };
        expect(z(screen.getByTestId('calendar-now').className)).toBeLessThan(z(block.className));
    });

    it('an empty day or week says so, not a blank grid', async () => {
        h.ops = [lantern()];
        render(<OperationsCentre />);
        toScale('Day');
        expect(await screen.findByTestId('calendar-empty')).toHaveTextContent('Nothing on this day.');
        fireEvent.click(within(nav()).getByRole('button', { name: 'Next day' }));
        expect(screen.queryByTestId('calendar-empty')).toBeNull();
        toScale('Week');
        fireEvent.click(within(nav()).getByRole('button', { name: 'Next week' }));
        expect(await screen.findByTestId('calendar-empty')).toHaveTextContent('Nothing on this week.');
    });
});

// The month's cells hold no text under the 9.5px label floor (the chip lines, Today, "+N more" truncate rather than shrink). A
// glyph (`<i>`) is not text.
describe('the month is drawn at the label floor', () => {
    it('no text in a month cell is under 9.5px', () => {
        h.ops = [0, 1, 2, 3, 4].map((i) => op({ name: `OP STACK ${i}`, scheduledStart: iso(`2026-09-16T1${i}:00:00Z`), scheduledEnd: iso(`2026-09-16T1${i}:30:00Z`) }));
        render(<OperationsCentre />);
        toScale('Month');
        const month = screen.getByTestId('month-view');
        expect(within(month).getByText('Today')).toBeInTheDocument();
        expect(within(month).getByText('+2 more')).toBeInTheDocument();
        const sized = Array.from(month.querySelectorAll<HTMLElement>('[class*="text-["]')).filter((el) => el.tagName !== 'I');
        expect(sized.length).toBeGreaterThan(10);
        const under: string[] = [];
        for (const el of sized) {
            for (const t of el.className.split(/\s+/)) {
                const px = /^text-\[(\d+(?:\.\d+)?)px\]$/.exec(t)?.[1];
                if (px !== undefined && Number(px) < 9.5) under.push(`${el.textContent?.trim() ?? ''} at ${px}px`);
            }
        }
        expect(under).toEqual([]);
    });
});
