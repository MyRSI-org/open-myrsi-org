import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, User, HydratedServiceRequest, ActiveRoom, CarrierFailure, ListMeta, BoardNet } from '../types';
import { boardDown, boardLive, boardUnconfigured, room as boardRoom, standingNet, unitNet } from './fixtures/commsBoardFixture';

// =============================================================================
// Dispatch's comms board is honest about LiveKit
// =============================================================================
// Executed against the REAL view and the REAL board poll (comms:board, hooks/useCommsBoard.ts), fake timers:
//   - LiveKit unavailable (any server code) ⇒ ONE line in the LiveKit group: the Unavailable chip and a sentence
//     naming LiveKit. No "Live", no count (a dash read as "not known"), no "Nobody on it", no people, no unit
//     "Not on these nets" chip;
//   - our own call failing (5xx, 429, network) ⇒ the same, in MyRSI's words, and no rows at all; an answer that is
//     not the board's (the pre-step-3 `{ activeChannels }`) ⇒ "reload"; a failure after a live reading REPLACES it —
//     nothing is held over (no freeze);
//   - 401 / 403 ⇒ the board is not the viewer's, and polling stops;
//   - an answer stamped older than one already shown is ignored;
//   - a live reading older than 15 s on THIS tab's clock turns "as of" (and the unit chips go); a hanging request is
//     never overlapped by the next;
//   - counts are LiveKit's `participantCount`, not the people drawn: a room whose names could not be read keeps its
//     count; somebody this roster does not resolve gets LiveKit's name (or "Unnamed"), and only a roster KNOWN
//     complete makes it the dashed "not on this roster" claim;
//   - "{n} on the nets" is every room on the board, each person once;
//   - the refresh is never disabled by a poll: focus stays, the icon spins, a click queues;
//   - an "as of" line gives THIS tab's receipt time and ages from it, whatever the server's clock;
//   - a live zero is a real zero ("Nobody on it", "Not on these nets").

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});
const member = (id: number, name: string): User => ({
    id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '',
} as unknown as User);

const DISPATCH = standingNet('ch1', 'Dispatch');
const OPS = standingNet('ch2', 'Ops');
const NETS: BoardNet[] = [DISPATCH, OPS];

const room = (roomName: string, ids: string[], names: string[], over: Partial<ActiveRoom> = {}): ActiveRoom => boardRoom(roomName, ids, names, over);
const live = (rooms: ActiveRoom[], asOf = new Date().toISOString(), nets: BoardNet[] = NETS) => boardLive(nets, rooms, { asOf });
const down = (reason: CarrierFailure) => boardDown(NETS, reason);
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

const COMPLETE_ROSTER: ListMeta = { cap: 10_000, returned: 2, saturated: false, oldestIncludedAt: null };

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    allUsers: [] as User[],
    usersMeta: null as unknown,
    shifts: [] as DutyShiftWire[],
    rpcAction: vi.fn(async (): Promise<unknown> => ({})),
}));

// The module header reads the view gate (hooks/useJumpTo useViewGateContext), which reads Government's switch.
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [] as HydratedServiceRequest[], rpcAction: h.rpcAction, orgMeta: { features: {} } }),
    // The order is comms:move through the comms writers (tests/dispatchAssign.test.tsx pins it).
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers, usersMeta: h.usersMeta, dutyMode: 'availability', onDutyCount: h.shifts.length,
        shifts: h.shifts, units: [], myShift: null, shiftFor: () => null,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({ currentUser: { id: 99, name: 'Dispatcher' }, hasPermission: (p: string) => permissionSatisfied(h.permissions, p) }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ addResponder: vi.fn(async () => {}) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }),
}));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }),
}));
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));

const DispatchCenterView = (await import('../components/views/operations/DispatchCenterView')).default;

const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const comms = () => screen.getByRole('region', { name: 'Comms' });
const strip = () => screen.queryByTestId('comms-freshness');
const netOf = (name: string) => screen.getAllByTestId('net-row').find(c => within(c).queryByTestId('net-name')?.textContent === name);
const unitOf = (name: string) => screen.getAllByTestId('unit-card').find(c => within(c).queryByText(name) !== null);
const boardCalls = () => h.rpcAction.mock.calls.filter((c) => (c as unknown[])[0] === 'comms:board').length;

/** No claim about who is on the nets anywhere in the column or on a unit. */
const expectNoOccupancyClaim = () => {
    const col = comms();
    expect(col.querySelector('[data-freshness="live"]')).toBeNull();
    expect(col.querySelector('[data-status="Live"]')).toBeNull();
    expect(within(col).queryByText(/nobody on it/i)).toBeNull();
    expect(within(col).queryAllByTestId(/^occupant/)).toEqual([]);
    for (const card of screen.queryAllByTestId('net-row')) {
        const count = within(card).getByTestId('row-count');
        expect(count.textContent).toBe('·');
        expect(within(count).getByRole('img', { name: 'not known' })).toBeInTheDocument();
    }
    expect(screen.queryAllByTestId('unit-comms')).toEqual([]);
    expect(screen.queryByText('Not on these nets')).toBeNull();
};

beforeEach(() => {
    vi.useFakeTimers();
    h.permissions = ['request:dispatch', 'radio:manage'];
    h.allUsers = [member(1, 'Ann'), member(2, 'Bob')];
    h.usersMeta = COMPLETE_ROSTER;
    h.shifts = [shift({ id: 's1', userId: 1, state: 'available' }), shift({ id: 's2', userId: 2, state: 'available' })];
    h.rpcAction.mockReset();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('LiveKit unavailable: one line, no counts', () => {
    it('unreachable ⇒ the Unavailable chip and Kestrel\'s sentence in the LiveKit group; the nets listed, nothing reads as a count', async () => {
        h.rpcAction.mockResolvedValue(down('unreachable'));
        render(<DispatchCenterView />);
        await advance(1);
        const line = within(strip() as HTMLElement).getByTestId('comms-unavailable');
        expect(line).toHaveAttribute('role', 'status');
        // The kit's one line (CarrierUnavailable), not a hand-built copy.
        expect(line).toHaveAttribute('data-carrier-unavailable');
        expect(line.querySelector('[data-status="Unavailable"]')).not.toBeNull();
        expect(line).toHaveTextContent('LiveKit may be down or having problems right now.');
        expect(screen.getAllByTestId('net-row')).toHaveLength(2);
        expectNoOccupancyClaim();
        // The refresh is still offered.
        expect(screen.getByRole('button', { name: /refresh comms/i })).toBeInTheDocument();
    });

    it.each([
        ['refused', /LiveKit rejected the saved API Key or API Secret\. An admin can update them in the Admin console, under Connections\.$/],
        ['address_refused', /MyRSI can't use the saved LiveKit Server URL\. An admin can change it in the Admin console, under Connections\.$/],
        ['settings_unreadable', /MyRSI couldn't read the saved LiveKit settings\.$/],
        ['unreadable', /LiveKit may be down or having problems right now\.$/],
        ['over_limit', /LiveKit lists more rooms than MyRSI can check at once\.$/],
    ] as [CarrierFailure, RegExp][])('%s ⇒ its own words, still no counts', async (reason, words) => {
        h.rpcAction.mockResolvedValue(down(reason));
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByTestId('comms-unavailable')).toHaveTextContent(words);
        expectNoOccupancyClaim();
    });

    it('before the first answer: "Checking the nets", no rows, never zeros', async () => {
        h.rpcAction.mockImplementation(() => new Promise(() => {}));
        render(<DispatchCenterView />);
        await advance(1);
        // Past the skeleton's delay (200 ms): the wait is drawn.
        await advance(200);
        expect(screen.getByRole('status', { name: 'Checking the nets' })).toHaveAttribute('data-testid', 'comms-loading');
        expect(screen.queryAllByTestId('net-row')).toEqual([]);
        expectNoOccupancyClaim();
    });
});

describe('our own call failing', () => {
    it.each([
        ['a 500', () => Promise.reject(httpError(500))],
        ['a 429', () => Promise.reject(httpError(429))],
        ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('%s ⇒ "Couldn\'t reach MyRSI. Retrying." with no rows and no counts, and it keeps asking', async (_label, fail) => {
        h.rpcAction.mockImplementation(fail);
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByTestId('comms-unavailable')).toHaveTextContent("Couldn't reach MyRSI. Retrying.");
        expect(screen.queryAllByTestId('net-row')).toEqual([]);
        expectNoOccupancyClaim();
        await advance(5_000);
        expect(boardCalls()).toBe(2);
    });

    it('an answer that is not the board\'s is not read as empty: "reload", no rows', async () => {
        h.rpcAction.mockResolvedValue({ activeChannels: [] });
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByTestId('comms-unavailable')).toHaveTextContent('MyRSI has been updated. Reload the page.');
        expect(screen.queryAllByTestId('net-row')).toEqual([]);
        expectNoOccupancyClaim();
    });

    it('a failure after a live reading replaces it: nothing from the old reading stays on screen', async () => {
        h.rpcAction
            .mockResolvedValueOnce(live([room('radio-ch1', ['1'], ['Ann'])]))
            .mockRejectedValueOnce(httpError(503));
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('row-count')).toHaveTextContent('1');
        expect(within(unitOf('Ann') as HTMLElement).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
        await advance(5_000);
        expect(screen.getByTestId('comms-unavailable')).toHaveTextContent("Couldn't reach MyRSI");
        expectNoOccupancyClaim();
    });
});

describe('a refusal: the board is not the viewer\'s', () => {
    it.each([403, 401])('%i ⇒ the board says so and polling stops', async (status) => {
        h.rpcAction.mockRejectedValue(httpError(status));
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByText('The comms board is not yours to see.')).toBeInTheDocument();
        expect(strip()).toBeNull();
        expect(screen.queryByRole('button', { name: /refresh comms/i })).toBeNull();
        expect(screen.queryAllByTestId('row-count')).toEqual([]);
        expect(screen.queryAllByTestId('unit-comms')).toEqual([]);
        await advance(60_000);
        expect(boardCalls()).toBe(1);
    });
});

describe('a live reading', () => {
    it('shows the kit Live line over LiveKit\'s count, the people, and the unit chips (a live zero is a real zero)', async () => {
        h.rpcAction.mockResolvedValue(live([room('radio-ch1', ['1'], ['Ann'])]));
        render(<DispatchCenterView />);
        await advance(1);
        const line = strip() as HTMLElement;
        expect(line.querySelector('[data-freshness="live"]')).not.toBeNull();
        expect(line).toHaveTextContent('1 on the nets');
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('row-count')).toHaveTextContent('1');
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('occupant-pill')).toHaveTextContent('Ann');
        expect(within(netOf('Ops') as HTMLElement).getByTestId('row-count')).toHaveTextContent('0');
        expect(within(netOf('Ops') as HTMLElement).getByText('Nobody on it')).toBeInTheDocument();
        expect(within(unitOf('Ann') as HTMLElement).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
        expect(within(unitOf('Bob') as HTMLElement).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
    });

    it('counts are LiveKit\'s: names not read keep the count; an identity off a complete roster is the dashed claim', async () => {
        h.rpcAction.mockResolvedValue(live([
            room('radio-ch1', [], [], { participantCount: 3, participantsComplete: false }),
            room('radio-ch2', ['1', '404'], ['Ann', 'Gone Member']),
        ]));
        render(<DispatchCenterView />);
        await advance(1);
        const dispatch = netOf('Dispatch') as HTMLElement;
        expect(within(dispatch).getByTestId('row-count')).toHaveTextContent('3');
        expect(within(dispatch).getByTestId('names-missing')).toHaveTextContent("Couldn't get the names from LiveKit");
        expect(within(dispatch).queryByText(/nobody on it/i)).toBeNull();
        const ops = netOf('Ops') as HTMLElement;
        expect(within(ops).getByTestId('row-count')).toHaveTextContent('2');
        expect(within(ops).getByTestId('occupant-pill')).toHaveTextContent('Ann');
        const other = within(ops).getByTestId('occupant-other');
        expect(other).toHaveTextContent('Gone Member');
        // The claim is made for eyes (the dashed chip, and the tooltip says what the dash means) and
        // for a screen reader; the tooltip carries the full name too.
        expect(other).toHaveClass('border-dashed');
        expect(within(other).getByText(/not on this roster/)).toHaveClass('sr-only');
        expect(other).toHaveAttribute('title', 'Gone Member, not on this roster');
        expect(strip()).toHaveTextContent('5 on the nets');
    });

    it.each([
        ['failed (no meta)', null],
        ['stopped at its cap', { cap: 10_000, returned: 10_000, saturated: true, oldestIncludedAt: null }],
    ])('a roster that %s makes no "not on this roster" claim: the LiveKit name, plainly', async (_label, meta) => {
        h.usersMeta = meta;
        h.rpcAction.mockResolvedValue(live([room('radio-ch2', ['1', '404'], ['Ann', 'Gone Member'])]));
        render(<DispatchCenterView />);
        await advance(1);
        const other = within(netOf('Ops') as HTMLElement).getByTestId('occupant-other');
        expect(other).toHaveTextContent('Gone Member');
        expect(other).not.toHaveClass('border-dashed');
        expect(within(other).queryByText(/not on this roster/)).toBeNull();
        expect(screen.queryByText(/not on this roster/)).toBeNull();
        // Nor does the tooltip: it is LiveKit's name and nothing more.
        expect(other).toHaveAttribute('title', 'Gone Member');
    });

    it('somebody LiveKit gave no name is still drawn, so the people add up to the count', async () => {
        h.rpcAction.mockResolvedValue(live([room('radio-ch1', ['1', 'agent-7'], ['Ann', ''])]));
        render(<DispatchCenterView />);
        await advance(1);
        const card = netOf('Dispatch') as HTMLElement;
        expect(within(card).getByTestId('row-count')).toHaveTextContent('2');
        const drawn = within(card).queryAllByTestId('occupant-pill').length + within(card).queryAllByTestId('occupant-other').length;
        expect(drawn).toBe(2);
        expect(within(card).getByTestId('occupant-other')).toHaveTextContent('Unnamed');
    });

    it('"on the nets" counts every room on the board: people only on a unit\'s net are counted, and the unit card names it', async () => {
        h.rpcAction.mockResolvedValue(live([room('radio-unit-3', ['1', '2'], ['Ann', 'Bob'])], undefined, [...NETS, unitNet(3, 'Alpha')]));
        render(<DispatchCenterView />);
        await advance(1);
        expect(strip()).toHaveTextContent('2 on the nets');
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('row-count')).toHaveTextContent('0');
        expect(within(netOf('Alpha') as HTMLElement).getByTestId('row-count')).toHaveTextContent('2');
        expect(within(unitOf('Ann') as HTMLElement).getByTestId('unit-comms')).toHaveTextContent('Alpha');
    });

    it('"on the nets" counts a person once: Ann on two nets is one', async () => {
        h.rpcAction.mockResolvedValue(live([room('radio-ch1', ['1'], ['Ann'], { listening: ['1'] }), room('radio-ch2', ['1', '2'], ['Ann', 'Bob'])]));
        render(<DispatchCenterView />);
        await advance(1);
        expect(strip()).toHaveTextContent('2 on the nets');
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('row-count')).toHaveTextContent('1');
        // Where she talks is what her unit card says; the net she only listens to is not it.
        expect(within(unitOf('Ann') as HTMLElement).getByTestId('unit-comms')).toHaveTextContent('Ops');
    });

    it('"as of" gives this tab\'s receipt time and its age, whatever the server\'s clock said', async () => {
        const receivedAt = Date.now() + 1;
        // The server's clock is two hours behind this tab's.
        h.rpcAction
            .mockResolvedValueOnce(live([room('radio-ch1', ['1'], ['Ann'])], new Date(receivedAt - 2 * 60 * 60 * 1000).toISOString()))
            .mockImplementation(() => new Promise(() => {}));
        render(<DispatchCenterView />);
        await advance(1);
        await advance(15_001);
        const line = strip() as HTMLElement;
        expect(line.querySelector('[data-freshness="as-of"]')).not.toBeNull();
        expect(line.querySelector('time')).toHaveAttribute('dateTime', new Date(receivedAt).toISOString());
        expect(line).toHaveTextContent('just now');
        expect(line).not.toHaveTextContent(/\dh ago/);
    });

    it('an answer stamped older than the one shown is ignored', async () => {
        h.rpcAction
            .mockResolvedValueOnce(live([room('radio-ch1', ['1'], ['Ann'])], '2026-09-25T20:11:10.000Z'))
            .mockResolvedValueOnce(live([], '2026-09-25T20:11:05.000Z'));
        render(<DispatchCenterView />);
        await advance(1);
        await advance(5_000);
        expect(boardCalls()).toBe(2);
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('row-count')).toHaveTextContent('1');
        expect(within(netOf('Dispatch') as HTMLElement).getByTestId('occupant-pill')).toHaveTextContent('Ann');
    });

    it('older than 15 s on this tab\'s clock it reads "as of"; a hanging request is never overlapped', async () => {
        h.rpcAction
            .mockResolvedValueOnce(live([room('radio-ch1', ['1'], ['Ann'])]))
            .mockImplementation(() => new Promise(() => {}));
        render(<DispatchCenterView />);
        await advance(1);
        expect((strip() as HTMLElement).querySelector('[data-freshness="live"]')).not.toBeNull();
        await advance(15_000);
        expect((strip() as HTMLElement).querySelector('[data-freshness="live"]')).not.toBeNull();
        await advance(1);
        const line = strip() as HTMLElement;
        expect(line.querySelector('[data-freshness="as-of"]')).not.toBeNull();
        expect(line.querySelector('[data-status="Live"]')).toBeNull();
        expect(line).toHaveTextContent('1 on the nets');
        // A stale reading makes no claim about right now: the unit chips go, and an empty net is a dash.
        expect(screen.queryAllByTestId('unit-comms')).toEqual([]);
        expect(within(netOf('Ops') as HTMLElement).getByTestId('row-count').textContent).toBe('·');
        await advance(60_000);
        expect(boardCalls()).toBe(2);
    });

    it('the refresh asks now, and not while a request is in flight', async () => {
        h.rpcAction.mockResolvedValue(live([]));
        render(<DispatchCenterView />);
        await advance(1);
        expect(boardCalls()).toBe(1);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /refresh comms/i })); });
        expect(boardCalls()).toBe(2);
        h.rpcAction.mockImplementation(() => new Promise(() => {}));
        await advance(5_000);
        expect(boardCalls()).toBe(3);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /refresh comms/i })); });
        expect(boardCalls()).toBe(3);
    });

    it('a poll never takes the refresh away: it stays enabled and focused, spins, and a click queues one ask', async () => {
        h.rpcAction.mockResolvedValue(live([]));
        render(<DispatchCenterView />);
        await advance(1);
        const button = screen.getByRole('button', { name: /refresh comms/i });
        button.focus();
        let settle: (v: unknown) => void = () => undefined;
        h.rpcAction.mockImplementation(() => new Promise((r) => { settle = r; }));
        await advance(5_000);
        expect(boardCalls()).toBe(2);
        // Mid-poll (every 5 s on this board): the keyboard user resting on it keeps it.
        expect(button).not.toBeDisabled();
        expect(button).toHaveFocus();
        expect(button.querySelector('i')).toHaveClass('fa-spin');
        await act(async () => { fireEvent.click(button); });
        expect(boardCalls()).toBe(2);
        // The poll settles: the queued ask goes at once, not at the next interval.
        h.rpcAction.mockResolvedValue(live([]));
        await act(async () => { settle(live([])); });
        expect(boardCalls()).toBe(3);
        expect(button).toHaveFocus();
        expect(button.querySelector('i')).not.toHaveClass('fa-spin');
    });

    it('LiveKit "not set up" is the one line, not a column of dashes — and the board then asks once a minute, not every 5 s', async () => {
        h.rpcAction.mockResolvedValue(boardUnconfigured(NETS));
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByText('No voice server. Nobody has set one up.')).toBeInTheDocument();
        expect(screen.queryAllByTestId('net-row')).toEqual([]);
        expect(strip()).toBeNull();
        await advance(30_000);
        expect(boardCalls()).toBe(1);
        await advance(30_000);
        expect(boardCalls()).toBe(2);
    });

    it('LiveKit not set up but the org Discord bot on: the board keeps asking every 5 s', async () => {
        h.rpcAction.mockResolvedValue({ ...boardUnconfigured(NETS), discord: { configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason: 'lost', nets: [] } });
        render(<DispatchCenterView />);
        await advance(1);
        await advance(5_000);
        expect(boardCalls()).toBe(2);
    });

    it('the MDT tab is off screen for the board: nothing is asked until CAD is back', async () => {
        h.rpcAction.mockResolvedValue(live([]));
        render(<DispatchCenterView />);
        await advance(1);
        expect(boardCalls()).toBe(1);
        // CAD and MDT are the module header's two sections.
        const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement;
        fireEvent.click(within(sectionRow()).getByRole('button', { name: /MDT/ }));
        await advance(30_000);
        expect(boardCalls()).toBe(1);
        fireEvent.click(within(sectionRow()).getByRole('button', { name: /CAD/ }));
        await advance(1);
        expect(boardCalls()).toBe(2);
    });
});
