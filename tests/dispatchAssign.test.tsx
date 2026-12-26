import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, DutyMode, User, HydratedServiceRequest, CommsMoveResult } from '../types';
import { boardLive, room, standingNet } from './fixtures/commsBoardFixture';

// =============================================================================
// The dispatch console's one gesture
// =============================================================================
// Executed against the REAL view with mocked hooks and fake timers:
//   - grab: a live unit card is a <button aria-pressed>; clicking holds it, clicking again or Esc
//     releases it; while held every incident row shows CREW IT and every net the unit may be moved to
//     MOVE HERE, the other units dim, the held card lifts; nothing is a target while nothing is held;
//   - a lapsed unit has no grab (not a button, no handler);
//   - drop: the assignment is PENDING for 3 s — painted at once (DST-<ref> on the unit, crew +1 on
//     the row, the status word untouched), the ok strip with UNDO, and NOTHING written;
//   - UNDO inside the window ⇒ never written, the paint reverts; after the window ⇒ ONE write with
//     the right ids;
//   - ONE pending at a time: a second drop flushes the first immediately;
//   - unmount / pagehide / a hidden tab ⇒ flush (the write happens; a closed tab loses
//     nothing); the pagehide / hidden-tab flush sends with `{ keepalive: true }` so the
//     request outlives the document; the timer, the unmount and the second-drop flush pass
//     nothing.
//   - the crew paint is a LIST: a write keeps painting after its promise settles until the
//     refreshed rows carry the member (then it is dropped for good), or the server refuses
//     it; two overlapping drops keep both paints; a resolved write the data never shows is
//     dropped after PAINT_SETTLE_GRACE_MS (the backstop, never before the window closed).
//   - the drag path goes through the same pending commit;
//   - a net drop is ONE order — moveManyToNet([userId], roomName), comms:move's list form — after
//     the window (the TARGET's order, never the dispatcher's); its paint ends on the ANSWER, which
//     the outcome strip says; without comms:manage a net is not a target at all.
//   - a person on a net drags onto NETS only: an incident ignores a person's drop;
//   - No CREW IT / MOVE HERE, no drop, a click stages nothing.
//   - a crew refusal ⇒ the risk toast; a refused order ⇒ the outcome strip, in the server's words;
//   - Esc is never swallowed while nothing is held.

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});

const member = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '',
    ...over,
} as User);

const request = (id: string, serviceType: string): HydratedServiceRequest => ({
    id, status: 'Submitted', urgency: 'Low', serviceType, location: 'Port Olisar',
    createdAt: new Date().toISOString(), assignedMembers: [], assignedMemberIds: [], client: null,
} as unknown as HydratedServiceRequest);

const REQ_1 = request('SR-ABC123', 'Escort run');
const REQ_2 = request('SR-DEF456', 'Medical evac');
const DISPATCH = standingNet('ch1', 'Dispatch');
const OPS = standingNet('ch2', 'Ops');
/** A row that already carries `users` on its crew — the server's view, not a paint. */
const crewed = (req: HydratedServiceRequest, users: User[]): HydratedServiceRequest =>
    ({ ...req, assignedMembers: users, assignedMemberIds: users.map(u => u.id) }) as HydratedServiceRequest;
const moved = (targetUserId: number): CommsMoveResult => ({ targetUserId, outcome: 'moved', moveId: `0f0f0f0f-0000-4000-8000-0000000000${String(targetUserId).padStart(2, '0')}`, expiresAt: LIVE_END });

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    dutyMode: 'availability' as DutyMode,
    onDutyCount: 0,
    shifts: [] as DutyShiftWire[],
    allUsers: [] as User[],
    requests: [] as HydratedServiceRequest[],
    board: null as unknown,
    addResponder: vi.fn(async () => {}),
    moveManyToNet: vi.fn(async (_ids: readonly number[], _room: string, _opts?: unknown): Promise<unknown> => []),
    rpcAction: vi.fn(async (_action: string): Promise<unknown> => ({})),
    addToast: vi.fn(),
    viewRequestDetails: vi.fn(),
}));

// The module header reads the view gate (hooks/useJumpTo useViewGateContext), which reads Government's switch.
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: h.rpcAction, orgMeta: { features: {} } }),
    useCommsNets: () => ({ moveManyToNet: h.moveManyToNet, callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers,
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        shifts: h.shifts,
        units: [],
        myShift: null,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    // The session's hasPermission reads the ladder: radio:manage satisfies comms:manage (its alias).
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 99, name: 'Dispatcher', role: 'Dispatcher' },
            hasPermission: (p: string) => permissionSatisfied(h.permissions, p),
        }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ addResponder: h.addResponder }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, playSound: () => {}, volume: 50, setVolume: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: h.viewRequestDetails, viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }),
}));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }),
}));
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));

const consoleModule = await import('../components/views/operations/DispatchCenterView');
const DispatchCenterView = consoleModule.default;
const { PAINT_SETTLE_GRACE_MS } = consoleModule;

const seed = () => {
    h.allUsers = [member(1, 'Ann'), member(2, 'Bob'), member(3, 'Cid')];
    h.shifts = [
        shift({ id: 's1', userId: 1, state: 'available', capability: 'Escort' }),
        shift({ id: 's2', userId: 2, state: 'available', capability: 'Medical' }),
        shift({ id: 's3', userId: 3, state: 'lapsed', capability: 'Escort', endsAt: '2026-09-20T10:15:00Z', endedAt: '2026-09-20T10:15:00Z', endedReason: 'expired' }),
    ];
    h.onDutyCount = 2;
    h.requests = [REQ_1, REQ_2];
    // A live board with nobody on the one net.
    h.board = boardLive([DISPATCH], []);
    h.permissions = ['request:dispatch', 'radio:manage'];
};

const liveCards = () => screen.queryAllByTestId('unit-card');
const cardOf = (name: string) => [...liveCards(), ...screen.queryAllByTestId('lapsed-unit-card')].find(c => within(c).queryByText(name) !== null);
const rowOf = (service: string) => screen.getAllByTestId('incident-row').find(r => within(r).queryByText(service) !== null);
const grab = (name: string) => fireEvent.click(cardOf(name)!);
const dropOn = (service: string) => fireEvent.click(rowOf(service)!);
const dragStart = (el: HTMLElement) => fireEvent.dragStart(el, { dataTransfer: { effectAllowed: 'none' } });
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const assignStrip = () => screen.queryByTestId('assign-strip');
const assignedStrip = () => screen.queryByTestId('assigned-strip');
const escape = () => {
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    act(() => { window.dispatchEvent(ev); });
    return ev;
};
const pageHide = () => { act(() => { window.dispatchEvent(new Event('pagehide')); }); };
const tabHidden = () => {
    const original = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    try {
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    } finally {
        delete (document as unknown as { visibilityState?: string }).visibilityState;
        if (original) Object.defineProperty(Document.prototype, 'visibilityState', original);
    }
};
const netRows = () => screen.getAllByTestId('net-row');
const netOf = (name: string) => netRows().find(c => within(c).queryByTestId('net-name')?.textContent === name)!;
/** Move here on a net (the click path's target). */
const moveHere = (name: string) => fireEvent.click(within(netOf(name)).getByTestId('move-here'));
/** Let the first comms:board poll (a 0 ms timer, then the RPC) land. */
const pollBoard = async () => { await advance(1); };

beforeEach(() => {
    vi.useFakeTimers();
    seed();
    vi.clearAllMocks();
    h.addResponder.mockResolvedValue(undefined);
    h.rpcAction.mockImplementation(async (action: string) => (action === 'comms:board' ? h.board : {}));
    h.moveManyToNet.mockImplementation(async (ids) => ids.map(moved));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('grab — holding a unit puts the console into assign mode', () => {
    it('a live card is a <button aria-pressed>; clicking holds it, the strip names it, targets light, the others dim', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        const ann = cardOf('Ann')!;
        const bob = cardOf('Bob')!;
        expect(ann.tagName).toBe('BUTTON');
        expect(ann).toHaveAttribute('aria-pressed', 'false');
        // Nothing is a target while nothing is held.
        expect(screen.queryAllByTestId('crew-it')).toEqual([]);
        expect(screen.queryAllByTestId('move-here')).toEqual([]);
        expect(assignStrip()).toBeNull();

        grab('Ann');
        expect(ann).toHaveAttribute('aria-pressed', 'true');
        expect(ann.className).toContain('translate-x-1');
        expect(ann.className).toContain('border-accent-line');
        expect(bob).toHaveAttribute('aria-pressed', 'false');
        expect(bob.className).toContain('opacity-45');
        expect(ann.className).not.toContain('opacity-45');
        const strip = assignStrip()!;
        expect(strip).toHaveAttribute('role', 'status');
        expect(strip).toHaveTextContent('Assigning Ann');
        expect(strip).toHaveTextContent('Pick an incident to crew it, or a net to move their radio');
        // Every incident row and every net is a target.
        expect(screen.getAllByTestId('crew-it')).toHaveLength(2);
        expect(screen.getAllByTestId('move-here')).toHaveLength(1);
        expect(within(netOf('Dispatch')).getByTestId('move-here').tagName).toBe('BUTTON');
    });

    it('clicking the held card again releases it', () => {
        render(<DispatchCenterView />);
        grab('Ann');
        grab('Ann');
        expect(cardOf('Ann')).toHaveAttribute('aria-pressed', 'false');
        expect(assignStrip()).toBeNull();
        expect(screen.queryAllByTestId('crew-it')).toEqual([]);
        expect(cardOf('Bob')!.className).not.toContain('opacity-45');
    });

    it('clicking another card moves the hold to it', () => {
        render(<DispatchCenterView />);
        grab('Ann');
        grab('Bob');
        expect(cardOf('Ann')).toHaveAttribute('aria-pressed', 'false');
        expect(cardOf('Bob')).toHaveAttribute('aria-pressed', 'true');
        expect(assignStrip()).toHaveTextContent('Assigning Bob');
    });

    it('the strip\'s ESC · CANCEL is a button that releases', () => {
        render(<DispatchCenterView />);
        grab('Ann');
        const cancel = within(assignStrip()!).getByRole('button', { name: /cancel/i });
        fireEvent.click(cancel);
        expect(assignStrip()).toBeNull();
        expect(cardOf('Ann')).toHaveAttribute('aria-pressed', 'false');
    });

    it('Esc releases the held unit — and is not swallowed while nothing is held', () => {
        render(<DispatchCenterView />);
        // Nothing held: the keydown reaches the page untouched.
        expect(escape().defaultPrevented).toBe(false);
        grab('Ann');
        const ev = escape();
        expect(ev.defaultPrevented).toBe(true);
        expect(cardOf('Ann')).toHaveAttribute('aria-pressed', 'false');
        expect(assignStrip()).toBeNull();
        expect(screen.queryAllByTestId('crew-it')).toEqual([]);
    });

    it('a lapsed unit has no grab: not a button, no aria-pressed, a click holds nothing', () => {
        render(<DispatchCenterView />);
        const cid = cardOf('Cid')!;
        expect(cid.tagName).not.toBe('BUTTON');
        expect(cid).not.toHaveAttribute('aria-pressed');
        expect(cid).not.toHaveAttribute('draggable');
        fireEvent.click(cid);
        expect(assignStrip()).toBeNull();
        expect(screen.queryAllByTestId('crew-it')).toEqual([]);
    });
});

describe('drop — pending for three seconds, painted at once, then one write', () => {
    it('paints the unit, the row and the ok strip immediately, and writes nothing until the window closes', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        // The hold is released; the assigned strip is a polite status with UNDO.
        expect(assignStrip()).toBeNull();
        expect(cardOf('Ann')).toHaveAttribute('aria-pressed', 'false');
        const strip = assignedStrip()!;
        expect(strip).toHaveAttribute('role', 'status');
        expect(strip).toHaveTextContent('Ann assigned to Escort run · REF-ABC123');
        expect(within(strip).getByRole('button', { name: /undo/i })).toBeInTheDocument();
        // The paint: DST-<ref> on the unit, crew +1 on the row, the status word still the server's.
        expect(within(cardOf('Ann')!).getByTestId('unit-task')).toHaveTextContent('DST-ABC123');
        const row = rowOf('Escort run')!;
        expect(within(row).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(row.querySelector('[data-status]')).toHaveAttribute('data-status', 'Needs triage');
        expect(within(rowOf('Medical evac')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        // Nothing written yet — not at 2 999 ms either.
        expect(h.addResponder).not.toHaveBeenCalled();
        await advance(2_999);
        expect(h.addResponder).not.toHaveBeenCalled();
        await advance(1);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1);
        // The timer flush passes NO option: keepalive is for the page-hide path only.
        expect(h.addResponder.mock.calls[0]).toHaveLength(2);
        // The strip goes with the window; the row paint holds until the refreshed rows carry the member.
        expect(assignedStrip()).toBeNull();
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });

    it('UNDO inside the window: nothing was written, the paint reverts', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        fireEvent.click(within(assignedStrip()!).getByRole('button', { name: /undo/i }));
        expect(assignedStrip()).toBeNull();
        expect(within(cardOf('Ann')!).queryByTestId('unit-task')).toBeNull();
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        await advance(5_000);
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('a second drop while one is pending flushes the first immediately', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        expect(h.addResponder).not.toHaveBeenCalled();
        grab('Bob');
        dropOn('Medical evac');
        // The first went the moment the second was staged; the second waits its own window.
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1);
        expect(assignedStrip()).toHaveTextContent('Bob assigned to Medical evac · REF-DEF456');
        await advance(3_000);
        expect(h.addResponder).toHaveBeenCalledTimes(2);
        expect(h.addResponder).toHaveBeenLastCalledWith('SR-DEF456', 2);
    });

    it('unmount flushes: the write happens, nothing is lost because the view was left — the document stays, so no keepalive', async () => {
        const { unmount } = render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        expect(h.addResponder).not.toHaveBeenCalled();
        unmount();
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1);
        expect(h.addResponder.mock.calls[0]).toHaveLength(2);
        // The timer was cleared with it: no second write.
        await advance(5_000);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
    });

    it('pagehide flushes — with keepalive, so the write outlives the document', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        pageHide();
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1, { keepalive: true });
        await advance(5_000);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
    });

    it('a tab going hidden flushes — with keepalive', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        tabHidden();
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1, { keepalive: true });
        await advance(5_000);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
    });

    it('a pending net move flushed by pagehide goes with keepalive too; its timer flush without', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        moveHere('Dispatch');
        pageHide();
        expect(h.moveManyToNet).toHaveBeenCalledTimes(1);
        expect(h.moveManyToNet).toHaveBeenCalledWith([1], 'radio-ch1', { keepalive: true });
        // A second move, left to its window: no option.
        await act(async () => {});
        grab('Bob');
        moveHere('Dispatch');
        await advance(3_000);
        expect(h.moveManyToNet).toHaveBeenCalledTimes(2);
        expect(h.moveManyToNet).toHaveBeenLastCalledWith([2], 'radio-ch1');
        expect(h.moveManyToNet.mock.calls[1]).toHaveLength(2);
    });

    it('the second-drop flush passes nothing either: only the page-hide path asks to outlive the document', () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        grab('Bob');
        dropOn('Medical evac');
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder.mock.calls[0]).toEqual(['SR-ABC123', 1]);
    });

    it('the drag path goes through the same pending commit: one write after the window', async () => {
        render(<DispatchCenterView />);
        dragStart(cardOf('Ann')!);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(h.addResponder).not.toHaveBeenCalled();
        expect(assignedStrip()).toHaveTextContent('Ann assigned to Escort run · REF-ABC123');
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        await advance(3_000);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1);
    });

    it('a net drop is ONE order after the window — moveManyToNet([userId], roomName) — said as Moving, never as done', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        moveHere('Dispatch');
        expect(assignedStrip()).toHaveTextContent('Moving Ann to Dispatch');
        // The unit's comms chip paints the move at once.
        expect(within(cardOf('Ann')!).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        await advance(3_000);
        expect(h.moveManyToNet).toHaveBeenCalledTimes(1);
        expect(h.moveManyToNet).toHaveBeenCalledWith([1], 'radio-ch1');
        expect(h.addResponder).not.toHaveBeenCalled();
        // The answer, in its words.
        expect(screen.getByTestId('outcome-strip')).toHaveTextContent("Moved Ann to Dispatch. They're on duty.");
    });

    it('the drag path stages the same order as the click path', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        moveHere('Dispatch');
        await advance(3_000);
        dragStart(cardOf('Ann')!);
        fireEvent.drop(netOf('Dispatch'));
        await advance(3_000);
        expect(h.moveManyToNet.mock.calls).toEqual([[[1], 'radio-ch1'], [[1], 'radio-ch1']]);
    });

    it('a crew refusal is a risk toast, and the paint reverts', async () => {
        h.addResponder.mockRejectedValueOnce(new Error('Already on the crew.'));
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        await advance(3_000);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('The crew was not assigned', null, '', { variant: 'error', description: 'Already on the crew.' });
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        expect(within(cardOf('Ann')!).queryByTestId('unit-task')).toBeNull();
    });

    it('an order that failed is said in the strip — who was not moved, keeping the reference — and the paint ends', async () => {
        // MyRSI answered and refused (a 4xx): nothing was done, so "not moved" is known.
        h.moveManyToNet.mockRejectedValueOnce(Object.assign(new Error('No such channel. (ref: r-4)'), { status: 404 }));
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        moveHere('Dispatch');
        await advance(3_000);
        expect(screen.getByTestId('outcome-strip')).toHaveTextContent('Ann was not moved. No such channel. (ref: r-4)');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(within(cardOf('Ann')!).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
    });

    it("the server's refusal of the order is shown in its own words, without the transport's ref, once", async () => {
        const words = "Members join an operation's net from the operation, so they were not moved.";
        h.moveManyToNet.mockRejectedValueOnce(Object.assign(new Error(`${words} (ref: r-5)`), { code: 'MOVE_REFUSED', body: { message: words } }));
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        moveHere('Dispatch');
        await advance(3_000);
        const strip = screen.getByTestId('outcome-strip');
        expect(strip).toHaveTextContent(words);
        expect(within(strip).getAllByRole('listitem')).toHaveLength(1);
        expect(strip).not.toHaveTextContent('ref:');
    });
});

describe('the paint is a list: a crew write keeps painting until the data carries it; a net order until its answer', () => {
    it('holds the row and unit paint after the RPC settles while the rows are unchanged; drops it for good once the refreshed rows carry the member', async () => {
        const { rerender } = render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        await advance(3_000);
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        // The promise has settled (the mock resolved inside the act above); the rows have NOT
        // changed — the refetch is still in flight. The paint stays: no flicker back to "No crew".
        await act(async () => {});
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(within(cardOf('Ann')!).getByTestId('unit-task')).toHaveTextContent('DST-ABC123');
        await advance(2_000);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');

        // The refetch lands: the row carries Ann. The count is the row's own (1, never 1 + 1).
        h.requests = [crewed(REQ_1, [member(1, 'Ann')]), REQ_2];
        rerender(<DispatchCenterView />);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');

        // Proof the paint was DROPPED, not merely masked by the row: when a later refresh no
        // longer carries her (another console removed her), the row reads the server's truth.
        h.requests = [REQ_1, REQ_2];
        rerender(<DispatchCenterView />);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        expect(within(cardOf('Ann')!).queryByTestId('unit-task')).toBeNull();
    });

    it('two overlapping drops keep both paints, through both writes', async () => {
        // Writes that never settle: both are in flight for the whole case.
        h.addResponder.mockReturnValue(new Promise<void>(() => {}));
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        grab('Bob');
        dropOn('Medical evac');
        // Ann's write went with Bob's drop; Bob's is pending. BOTH rows and BOTH units are painted.
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(within(rowOf('Medical evac')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(within(cardOf('Ann')!).getByTestId('unit-task')).toHaveTextContent('DST-ABC123');
        expect(within(cardOf('Bob')!).getByTestId('unit-task')).toHaveTextContent('DST-DEF456');
        await advance(3_000);
        expect(h.addResponder).toHaveBeenCalledTimes(2);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(within(rowOf('Medical evac')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(within(cardOf('Ann')!).getByTestId('unit-task')).toHaveTextContent('DST-ABC123');
        expect(within(cardOf('Bob')!).getByTestId('unit-task')).toHaveTextContent('DST-DEF456');
    });

    it('a refusal clears only the refused paint; the other write keeps painting', async () => {
        h.addResponder
            .mockImplementationOnce(() => Promise.reject(new Error('Already on the crew.')))
            .mockImplementationOnce(() => new Promise<void>(() => {}));
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        grab('Bob');
        dropOn('Medical evac');
        await act(async () => {});
        // Ann's write was refused the moment it went; Bob's is still pending, then in flight.
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        expect(within(cardOf('Ann')!).queryByTestId('unit-task')).toBeNull();
        expect(within(rowOf('Medical evac')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        await advance(3_000);
        expect(within(rowOf('Medical evac')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        expect(within(cardOf('Bob')!).getByTestId('unit-task')).toHaveTextContent('DST-DEF456');
    });

    it('a resolved write the rows never carry is dropped after the grace — the backstop, never before the window closed', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        await advance(3_000);
        await act(async () => {});
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        await advance(PAINT_SETTLE_GRACE_MS - 1);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('1 crew');
        await advance(1);
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        expect(within(cardOf('Ann')!).queryByTestId('unit-task')).toBeNull();
        // One write, still.
        expect(h.addResponder).toHaveBeenCalledTimes(1);
    });

    it('a net order paints until its answer — while it is out the unit says the net; on the answer, LiveKit\'s reading again (never the roster\'s voiceChannelName)', async () => {
        let answer: (v: unknown) => void = () => undefined;
        h.moveManyToNet.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        moveHere('Dispatch');
        await advance(3_000);
        // In flight: still painted, on the unit and on the net.
        expect(within(cardOf('Ann')!).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
        expect(within(netOf('Dispatch')).getByTestId('occupant-painted')).toHaveTextContent('Ann');
        await act(async () => { answer([moved(1)]); });
        expect(within(netOf('Dispatch')).queryByTestId('occupant-painted')).toBeNull();
        expect(within(cardOf('Ann')!).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
        // The board is read again at once: the next reading says where she is.
        expect(h.rpcAction.mock.calls.filter((c) => c[0] === 'comms:board')).toHaveLength(2);
    });
});

describe('a person on a net drags onto nets only', () => {
    const ROOMS = () => [room('radio-ch1', ['1'], ['Ann'])];
    beforeEach(() => {
        h.board = boardLive([DISPATCH, OPS], ROOMS());
    });

    it('a person dropped on an incident is ignored: nothing staged, nothing written', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        const pill = within(netOf('Dispatch')).getByTestId('occupant-pill');
        expect(pill).toHaveTextContent('Ann');
        dragStart(pill);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(assignedStrip()).toBeNull();
        expect(within(rowOf('Escort run')!).getByTestId('incident-crew')).toHaveTextContent('No crew');
        await advance(5_000);
        expect(h.addResponder).not.toHaveBeenCalled();
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });

    it('a person dropped on another net is one order through the same pending commit', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        dragStart(within(netOf('Dispatch')).getByTestId('occupant-pill'));
        fireEvent.drop(netOf('Ops'));
        expect(assignedStrip()).toHaveTextContent('Moving Ann to Ops');
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        await advance(3_000);
        expect(h.moveManyToNet).toHaveBeenCalledTimes(1);
        expect(h.moveManyToNet).toHaveBeenCalledWith([1], 'radio-ch2');
    });

    it('a person dropped back on their own net is ignored (already there)', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        dragStart(within(netOf('Dispatch')).getByTestId('occupant-pill'));
        fireEvent.drop(netOf('Dispatch'));
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        await advance(5_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });

    it('a unit card still drags onto an incident — the source, not the drop, decides', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        dragStart(cardOf('Bob')!);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Bob assigned to Escort run');
    });
});

describe('what is not a target while a unit is held', () => {
    it('No CREW IT, dimmed, a click stages nothing and keeps the hold', async () => {
        h.requests = [crewed(REQ_1, [member(1, 'Ann')]), REQ_2];
        render(<DispatchCenterView />);
        grab('Ann');
        const escort = rowOf('Escort run')!;
        const medical = rowOf('Medical evac')!;
        expect(within(escort).queryByTestId('crew-it')).toBeNull();
        expect(escort).toHaveAttribute('aria-disabled', 'true');
        expect(escort.className).toContain('opacity-45');
        expect(escort.className).not.toContain('border-l-accent');
        expect(within(medical).getByTestId('crew-it')).toBeInTheDocument();
        expect(medical).not.toHaveAttribute('aria-disabled');
        fireEvent.click(escort);
        // The hold stays (the assign strip still names her); nothing was staged, nothing opened.
        expect(assignStrip()).toHaveTextContent('Assigning Ann');
        expect(cardOf('Ann')).toHaveAttribute('aria-pressed', 'true');
        expect(assignedStrip()).toBeNull();
        expect(h.viewRequestDetails).not.toHaveBeenCalled();
        await advance(5_000);
        expect(h.addResponder).not.toHaveBeenCalled();
        // The other row still takes her.
        fireEvent.click(medical);
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Ann assigned to Medical evac');
    });

    it('the same row is a target for a DIFFERENT unit', () => {
        h.requests = [crewed(REQ_1, [member(1, 'Ann')]), REQ_2];
        render(<DispatchCenterView />);
        grab('Bob');
        expect(within(rowOf('Escort run')!).getByTestId('crew-it')).toBeInTheDocument();
        expect(screen.getAllByTestId('crew-it')).toHaveLength(2);
    });

    it('a row the held unit is PAINTED onto (pending or in flight) is not a target either', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        // The window is open; Ann is painted on Escort run. Holding her again offers only the other row.
        grab('Ann');
        expect(within(rowOf('Escort run')!).queryByTestId('crew-it')).toBeNull();
        expect(within(rowOf('Medical evac')!).getByTestId('crew-it')).toBeInTheDocument();
        await advance(3_000);
        // In flight now (the mock resolved; the rows are unchanged): still not a target.
        expect(within(rowOf('Escort run')!).queryByTestId('crew-it')).toBeNull();
    });

    it('the drag path refuses the row the unit is already on', async () => {
        h.requests = [crewed(REQ_1, [member(1, 'Ann')]), REQ_2];
        render(<DispatchCenterView />);
        dragStart(cardOf('Ann')!);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        await advance(5_000);
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('the net the held unit is already on (by LiveKit\'s live reading): no MOVE HERE, dimmed, nothing staged', async () => {
        h.board = boardLive([DISPATCH, OPS], [room('radio-ch1', ['1'], ['Ann'])]);
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        const dispatch = netOf('Dispatch');
        const ops = netOf('Ops');
        expect(within(dispatch).queryByTestId('move-here')).toBeNull();
        expect(dispatch.className).toContain('opacity-45');
        expect(within(ops).getByTestId('move-here')).toBeInTheDocument();
        fireEvent.click(dispatch);
        expect(assignStrip()).toHaveTextContent('Assigning Ann');
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        await advance(5_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        // Bob is on no net: both take him.
        grab('Bob');
        expect(screen.getAllByTestId('move-here')).toHaveLength(2);
    });
});

describe("without comms:manage (or radio:manage, its alias) a net is not part of the gesture (hide, don't disable)", () => {
    beforeEach(() => {
        h.permissions = ['request:dispatch'];
        h.board = boardLive([DISPATCH, OPS], [], { scope: 'hear' });
    });

    it('holding a unit lights the incidents only: no MOVE HERE, no net dims, the strip offers no net', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        expect(screen.getAllByTestId('crew-it')).toHaveLength(2);
        expect(screen.queryAllByTestId('move-here')).toEqual([]);
        for (const card of netRows()) expect(card.className).not.toContain('opacity-45');
        expect(assignStrip()).toHaveTextContent('Pick an incident to crew it');
        expect(assignStrip()).not.toHaveTextContent(/net/i);
    });

    it('a click on a net while holding stages nothing, keeps the hold, and never writes', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        grab('Ann');
        fireEvent.click(netOf('Ops'));
        expect(assignedStrip()).toBeNull();
        expect(assignStrip()).toHaveTextContent('Assigning Ann');
        await advance(5_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });

    it('a unit dragged onto a net is ignored — the drag path is gated the same way', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        dragStart(cardOf('Ann')!);
        fireEvent.drop(netOf('Ops'));
        expect(assignedStrip()).toBeNull();
        await advance(5_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });

    it('the incidents still take the unit', async () => {
        render(<DispatchCenterView />);
        grab('Ann');
        dropOn('Escort run');
        await advance(3_000);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1);
    });
});

describe('the row when nothing is held', () => {
    it('opens the record — viewRequestDetails(request, Dispatch as its way back) — and assigns nobody', () => {
        render(<DispatchCenterView />);
        dropOn('Escort run');
        expect(h.viewRequestDetails).toHaveBeenCalledTimes(1);
        // dispatch-3: the record's first crumb and Esc come back to the console.
        expect(h.viewRequestDetails).toHaveBeenCalledWith(REQ_1, { label: 'Dispatch' });
        expect(assignedStrip()).toBeNull();
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('a click on a net when nothing is held moves nobody', async () => {
        render(<DispatchCenterView />);
        await pollBoard();
        const card = netOf('Dispatch');
        expect(within(card).queryByTestId('move-here')).toBeNull();
        fireEvent.click(card);
        expect(assignedStrip()).toBeNull();
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });
});

describe('partner priority', () => {
    it('an open request the server marks Partner priority is drawn first with its chip; the rest stay newest first', () => {
        const older = { ...request('SR-PRI001', 'Cargo haul'), createdAt: new Date(Date.now() - 60 * 60_000).toISOString(), partnerPriority: true } as HydratedServiceRequest;
        h.requests = [REQ_1, REQ_2, older];
        render(<DispatchCenterView />);
        const rows = screen.getAllByTestId('incident-row');
        expect(rows).toHaveLength(3);
        expect(within(rows[0]).getByText('Cargo haul')).toBeTruthy();
        expect(within(rows[0]).getByText('Partner · priority')).toHaveAttribute('data-partner-priority');
        expect(rows.slice(1).map((r) => r.querySelector('[data-partner-priority]'))).toEqual([null, null]);
    });
});
