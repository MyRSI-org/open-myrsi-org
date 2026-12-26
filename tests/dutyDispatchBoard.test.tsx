import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, DutyMode, User, HydratedServiceRequest, DutyElementWire } from '../types';
import { boardLive, boardUnconfigured, room, standingNet } from './fixtures/commsBoardFixture';

// =============================================================================
// The dispatch board reads SHIFTS
// =============================================================================
// Pinned here, each executed against mocked hooks and the real view:
//   - the on-duty units are the shift board joined to the roster for a name and an avatar —
//     NOT `allUsers.filter(isDuty)`: a roster row whose flag says on duty but which holds no
//     shift is not a unit, and a shift whose flag lags IS one;
//   - a lapsed shift is its own group below the live list ("Dispatch sees why"), carries the
//     Lapsed chip and the time the clock ended it, and is NOT draggable — no attribute, no
//     handler, so a drop after "dragging" it assigns nobody;
//   - a live card carries the capability, the time left and the Available / Tasked chip,
//     and the mono QUIET only when the wire says quiet.
//   - the strip's ON DUTY is THE one reading, not the card count — and a dash when the org
//     does not run shifts; the UNITS ON DUTY header chip counts what the column DRAWS and,
//     when that differs from the reading, says "of N on duty" beside it (two numbers never
//     disagree in silence).
//   - the drag path still assigns: dragging a live unit onto a request calls addResponder.
//   - The clock is read HERE; a row the server sent as available whose endsAt has since
//     passed is in the Lapsed group
//   - mode off says so in words; otherwise the existing "No units on duty".
//   - the COMMS column is the comms board: no voice server ⇒ one line, never a LiveKit net; a
//     dispatcher without comms:manage reads the board scoped to the nets they can hear, with no
//     manager's control; a manager's board is every net, with the live line
//     (tests/voiceOccupancyDispatch.test.tsx owns the unavailable, failed, denied and stale cases,
//     tests/commsBoard.test.tsx the rest).

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
/** A shift the server still calls available, whose clock ran out five minutes ago. */
const PAST_END = new Date(Date.now() - 5 * 60 * 1000).toISOString();
const PAST_END_HHMM = PAST_END.slice(11, 16); // the viewer's prefs are UTC / 24h below

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});

const member = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '',
    ...over,
} as User);

const REQUEST = {
    id: 'SR-ABC123', status: 'Submitted', urgency: 'Low', serviceType: 'Escort run', location: 'Port Olisar',
    createdAt: new Date().toISOString(), assignedMembers: [], client: null,
} as unknown as HydratedServiceRequest;

const DISPATCH_NET = standingNet('ch1', 'Dispatch');

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    dutyMode: 'availability' as DutyMode,
    onDutyCount: 0,
    dutyUnknown: false,
    refreshDuty: vi.fn(async () => {}),
    shifts: [] as DutyShiftWire[],
    allUsers: [] as User[],
    requests: [] as HydratedServiceRequest[],
    // The board's elements as MembersContext lands them, the Client role id, the viewer's role.
    elements: [] as DutyElementWire[],
    elementsUnknown: false,
    elementsWithheld: false,
    clientRoleId: 1 as number | null,
    viewerRoleId: 3,
    // The console's Bring on, through the session's duty writer; the org's capability words.
    bringOnDuty: vi.fn(async (_userId: number, _capability: string | null) => {}),
    // dispatch-8: the console's clear, through the session's duty writer, behind the kit confirm.
    clearDuty: vi.fn(async (_userId: number) => {}),
    confirm: vi.fn(async (_opts: unknown) => true),
    serviceTypes: [] as Array<{ name: string; icon?: string }>,
    addResponder: vi.fn(async () => {}),
    taskElement: vi.fn(async (_requestId: string, _elementId: string, _opts?: { keepalive?: boolean }) => {}),
    rpcAction: vi.fn(async (_action?: string): Promise<unknown> => ({})),
    addToast: vi.fn(),
    viewRequestDetails: vi.fn(),
    // dispatch-5: the window's provenance and the server's head counts (RequestsContext); the Open tab's opener; the read.
    requestsMeta: null as null | { cap: number; returned: number; saturated: boolean; oldestIncludedAt: null; oldestIncludedId: null },
    requestCounts: null as null | Record<string, number>,
    requestCountsBehind: false,
    watchRequestCounts: vi.fn(() => () => {}),
    openRequests: vi.fn(),
    refreshRequests: vi.fn(async () => {}),
}));

// The module header reads the view gate (hooks/useJumpTo useViewGateContext), which reads Government's switch.
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: h.rpcAction, orgMeta: { features: {} }, refreshRequests: h.refreshRequests }),
    // The radio move is comms:move through the comms writers (tests/dispatchAssign.test.tsx).
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers,
        // The Bring on dialog's picker reads the directory (Clients out by role id) and the filters' ranks.
        members: h.allUsers.filter((u) => u.roleId !== h.clientRoleId),
        ranks: [],
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        dutyUnknown: h.dutyUnknown,
        refreshDuty: h.refreshDuty,
        shifts: h.shifts,
        units: [],
        myShift: null,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
        elements: h.elements,
        elementsUnknown: h.elementsUnknown,
        elementsWithheld: h.elementsWithheld,
        clientRoleId: h.clientRoleId,
        specializationTags: [],
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: h.serviceTypes, starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 99, name: 'Dispatcher', role: 'Dispatcher', roleId: h.viewerRoleId },
            hasPermission: (p: string) => permissionSatisfied(h.permissions, p),
            bringOnDuty: h.bringOnDuty,
            clearDuty: h.clearDuty,
        }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        addResponder: h.addResponder, taskElement: h.taskElement,
        requestsMeta: h.requestsMeta, requestCounts: h.requestCounts, requestCountsBehind: h.requestCountsBehind, watchRequestCounts: h.watchRequestCounts,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm, playSound: () => {}, volume: 50, setVolume: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: h.viewRequestDetails, viewMemberProfile: vi.fn(), openRequests: h.openRequests }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }),
}));
// A heavy child with its own tests; here it only has to exist.
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));

const DispatchCenterView = (await import('../components/views/operations/DispatchCenterView')).default;

/**
 * Ann available (flag stale: false), Bob tasked + quiet, Cid lapsed (ended 10:15Z), Eve holds
 * NO shift but her roster flag says on duty — the trap the flag-based board fell into.
 */
const seed = () => {
    h.allUsers = [
        member(1, 'Ann', { isDuty: false }),
        member(2, 'Bob', { isDuty: true }),
        member(3, 'Cid', { isDuty: false }),
        member(5, 'Eve', { isDuty: true }),
    ];
    h.shifts = [
        shift({ id: 's1', userId: 1, state: 'available', capability: 'Escort', presence: 'fresh' }),
        shift({ id: 's2', userId: 2, state: 'tasked', capability: 'Medical', presence: 'quiet' }),
        shift({ id: 's3', userId: 3, state: 'lapsed', capability: 'Escort', endsAt: '2026-09-20T10:15:00Z', endedAt: '2026-09-20T10:15:00Z', endedReason: 'expired' }),
    ];
    h.onDutyCount = 2;
    h.requests = [REQUEST];
};

const liveCards = () => screen.queryAllByTestId('unit-card');
const lapsedCards = () => screen.queryAllByTestId('lapsed-unit-card');
const nameOf = (c: HTMLElement) => c.querySelector('[data-member-chip] [data-chip-name]')?.textContent;
const cardOf = (name: string) => [...liveCards(), ...lapsedCards()].find(c => within(c).queryByText(name) !== null);
const chipsIn = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-status]')).map(c => c.getAttribute('data-status'));
const dragStart = (el: HTMLElement) => fireEvent.dragStart(el, { dataTransfer: { effectAllowed: 'none' } });
const unitsCount = () => screen.getByTestId('units-count').textContent;
/** The StatStrip cell's value: the kit renders the label, then the value as its next sibling. */
const statValue = (label: string) => within(screen.getByTestId('dispatch-stats')).getByText(label).nextElementSibling?.textContent;

beforeEach(() => {
    h.permissions = [];
    h.dutyMode = 'availability';
    h.dutyUnknown = false;
    h.refreshDuty.mockClear();
    h.elements = [];
    h.elementsUnknown = false;
    h.elementsWithheld = false;
    h.clientRoleId = 1;
    h.viewerRoleId = 3;
    h.serviceTypes = [];
    // A whole window by default (the rows are the count); dispatch-5's block cuts it.
    h.requestsMeta = { cap: 200, returned: 3, saturated: false, oldestIncludedAt: null, oldestIncludedId: null };
    h.requestCounts = null;
    h.requestCountsBehind = false;
    seed();
    vi.clearAllMocks();
    h.addResponder.mockResolvedValue(undefined);
    h.taskElement.mockResolvedValue(undefined);
    h.bringOnDuty.mockResolvedValue(undefined);
    h.clearDuty.mockResolvedValue(undefined);
    h.confirm.mockResolvedValue(true);
    h.rpcAction.mockResolvedValue({});
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the on-duty units are the shift board, not the roster flag', () => {
    it('lists the members with a live shift, joined to the roster for a name — and nobody else', () => {
        render(<DispatchCenterView />);
        expect(liveCards().map(nameOf)).toEqual(['Ann', 'Bob']);
        // Eve's flag says on duty; she holds no shift, so she is not a unit.
        expect(screen.queryByText('Eve')).toBeNull();
        expect(unitsCount()).toBe('2');
    });

    it('drops a shift whose member is not on the roster the viewer holds (no name to draw)', () => {
        h.shifts = [...h.shifts, shift({ id: 's9', userId: 42, state: 'available' })];
        render(<DispatchCenterView />);
        expect(liveCards()).toHaveLength(2);
    });

    it('a live card shows the capability, the time left and the Available / Tasked chip', () => {
        render(<DispatchCenterView />);
        const ann = cardOf('Ann')!;
        expect(chipsIn(ann)).toEqual(['Available']);
        expect(within(ann).getByText('Escort')).toBeInTheDocument();
        expect(within(ann).getByText(/^(1h 5\dm|2h) left$/)).toBeInTheDocument();
        expect(ann).toHaveAttribute('draggable', 'true');
        const bob = cardOf('Bob')!;
        expect(chipsIn(bob)).toEqual(['Tasked']);
        expect(within(bob).getByText('Medical')).toBeInTheDocument();
    });

    it('renders the mono QUIET only on the card whose wire says quiet, and never as a chip', () => {
        render(<DispatchCenterView />);
        expect(within(cardOf('Ann')!).queryByText(/quiet/i)).toBeNull();
        const quiet = within(cardOf('Bob')!).getByText(/quiet/i);
        expect(quiet).toHaveAttribute('role', 'status');
        expect(quiet).not.toHaveAttribute('data-status');
    });

    it('renders only registered words on the cards and never Active / Offline / Idle / On duty', () => {
        render(<DispatchCenterView />);
        const cards = [...liveCards(), ...lapsedCards()];
        expect(cards.flatMap(chipsIn).sort()).toEqual(['Available', 'Lapsed', 'Tasked']);
        for (const card of cards) {
            expect(card.textContent).not.toMatch(/\b(active|offline|idle|on duty)\b/i);
        }
    });

    it('claims no comms when there is no voice server: the chip is absent, not "Not on these nets"', () => {
        render(<DispatchCenterView />);
        expect(within(cardOf('Ann')!).queryByTestId('unit-comms')).toBeNull();
    });
});

describe('a unit is drawn through the member chip', () => {
    it('a live and a lapsed card draw the member as the chip: the name mark, the face, the duty pip, never a link', () => {
        render(<DispatchCenterView />);
        const ann = cardOf('Ann')!;
        const chip = ann.querySelector('[data-member-chip="row"]')!;
        expect(chip).not.toBeNull();
        expect(chip).toHaveAttribute('data-capture', 'name');
        expect(chip).toHaveAttribute('data-capture-member', '1');
        expect(chip.querySelector('img')).toHaveAttribute('src', '/1.png');
        expect(chip.querySelector('[data-pip]')).not.toBeNull();
        expect(ann.querySelector('a')).toBeNull();
        const cid = lapsedCards()[0];
        expect(cid.querySelector('[data-member-chip] [data-chip-name]')).toHaveTextContent('Cid');
        expect(cid.querySelector('[data-member-chip]')).toHaveAttribute('data-capture-member', '3');
        expect(cid.querySelector('[data-member-chip] [data-pip]')).toHaveAttribute('data-pip', 'Lapsed');
        expect(cid.querySelector('a')).toBeNull();
    });
});

describe('the lapsed group', () => {
    it('sits in its own group below the live list with the Lapsed chip and "ended HH:MM"', () => {
        render(<DispatchCenterView />);
        const group = screen.getByTestId('lapsed-group');
        expect(within(group).getByText(/lapsed \(1\)/i)).toBeInTheDocument();
        const cid = within(group).getByTestId('lapsed-unit-card');
        expect(within(cid).getByText('Cid')).toBeInTheDocument();
        expect(chipsIn(cid)).toEqual(['Lapsed']);
        expect(within(cid).getByText(/ended 10:15/)).toBeInTheDocument();
        // Not a live unit: absent from the live list and its count.
        expect(liveCards().some(c => within(c).queryByText('Cid') !== null)).toBe(false);
        // Below, not among: the group follows every live card in document order.
        const lastLive = liveCards().at(-1)!;
        expect(lastLive.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('is not draggable — no attribute, and a drop after dragging it assigns nobody', async () => {
        vi.useFakeTimers();
        render(<DispatchCenterView />);
        const cid = cardOf('Cid')!;
        expect(cid).not.toHaveAttribute('draggable');
        dragStart(cid);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('is absent when no shift is lapsed', () => {
        h.shifts = h.shifts.filter(s => s.state !== 'lapsed');
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('lapsed-group')).toBeNull();
        expect(lapsedCards()).toEqual([]);
    });
});

describe('the clock is read here: a row whose endsAt has passed is Lapsed before any refetch', () => {
    // Fay's row is what a tab that lost its socket holds: the server said available at fetch
    // time, the clock has since run out, no `{ sweep: true }` broadcast has landed.
    beforeEach(() => {
        h.allUsers = [...h.allUsers, member(6, 'Fay', { isDuty: true })];
        h.shifts = [...h.shifts, shift({ id: 's6', userId: 6, state: 'available', capability: 'Salvage', endsAt: PAST_END, presence: 'quiet' })];
    });

    it('sits in the Lapsed group with the chip and "ended HH:MM", not among the live units or their count', () => {
        render(<DispatchCenterView />);
        expect(liveCards().map(nameOf)).toEqual(['Ann', 'Bob']);
        expect(unitsCount()).toBe('2');
        const group = screen.getByTestId('lapsed-group');
        expect(within(group).getByText(/lapsed \(2\)/i)).toBeInTheDocument();
        const fay = cardOf('Fay')!;
        expect(fay).toHaveAttribute('data-testid', 'lapsed-unit-card');
        expect(fay).toHaveAttribute('data-shift-state', 'lapsed');
        expect(chipsIn(fay)).toEqual(['Lapsed']);
        expect(within(fay).getByText(`ended ${PAST_END_HHMM}`)).toBeInTheDocument();
        // No time left, and no QUIET: the bucket is about a live row.
        expect(within(fay).queryByText(/left$/)).toBeNull();
        expect(within(fay).queryByText(/quiet/i)).toBeNull();
    });

    it('is not draggable — no attribute, and a drop after dragging it assigns nobody', async () => {
        vi.useFakeTimers();
        render(<DispatchCenterView />);
        const fay = cardOf('Fay')!;
        expect(fay).not.toHaveAttribute('draggable');
        dragStart(fay);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.addResponder).not.toHaveBeenCalled();
    });
});

describe('the drag path still assigns a live unit', () => {
    it('dragging a live card onto a request calls addResponder(request.id, userId) once the undo window closes', async () => {
        vi.useFakeTimers();
        render(<DispatchCenterView />);
        dragStart(cardOf('Ann')!);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(h.addResponder).not.toHaveBeenCalled();
        await act(async () => { vi.advanceTimersByTime(3_000); });
        expect(h.addResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).toHaveBeenCalledWith('SR-ABC123', 1);
    });
});

describe('the strip reads the one reading', () => {
    it('ON DUTY is the server\'s onDutyCount, not the card count — and the header names both when they differ', () => {
        h.onDutyCount = 7; // deliberately not the two live cards
        render(<DispatchCenterView />);
        expect(statValue('On duty')).toBe('7');
        // The chip counts what the column draws; the mono line beside it says what the reading is.
        expect(unitsCount()).toBe('2');
        const header = screen.getByTestId('units-header');
        expect(within(header).getByTestId('units-of-count')).toHaveTextContent('of 7 on duty');
        expect(header).toHaveTextContent(/2\s*of 7 on duty/);
    });

    it('the header says nothing extra when the column draws exactly the reading', () => {
        h.onDutyCount = 2; // the two live cards
        render(<DispatchCenterView />);
        expect(unitsCount()).toBe('2');
        expect(screen.queryByTestId('units-of-count')).toBeNull();
        expect(screen.getByTestId('units-header')).not.toHaveTextContent(/on duty$/i);
    });

    it('the header\'s "of N" follows the reading, not the roster: a shift the tab\'s clock lapsed still counts on the server', () => {
        // Fay: sent as available, endsAt in the past — drawn under Lapsed, not in the chip.
        h.allUsers = [...h.allUsers, member(6, 'Fay', { isDuty: true })];
        h.shifts = [...h.shifts, shift({ id: 's6', userId: 6, state: 'available', capability: 'Salvage', endsAt: PAST_END })];
        h.onDutyCount = 3;
        render(<DispatchCenterView />);
        expect(unitsCount()).toBe('2');
        expect(screen.getByTestId('units-of-count')).toHaveTextContent('of 3 on duty');
    });

    it('mode off: the chip reads 0 and no "of N" line is drawn (the column already says the org runs no shifts)', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        render(<DispatchCenterView />);
        expect(unitsCount()).toBe('0');
        expect(screen.queryByTestId('units-of-count')).toBeNull();
    });

    it('ON DUTY is a dash when the org does not run shifts — never a zero that claims nobody is up', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        render(<DispatchCenterView />);
        expect(statValue('On duty')).toBe('·');
    });

    it('INCOMING counts the filed rows and OVER 2H the active rows older than two hours', () => {
        const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
        h.requests = [
            REQUEST,
            { ...REQUEST, id: 'SR-OLD001', status: 'In-Progress', createdAt: old } as HydratedServiceRequest,
            { ...REQUEST, id: 'SR-NEW001', status: 'Accepted' } as HydratedServiceRequest,
        ];
        render(<DispatchCenterView />);
        expect(statValue('Incoming')).toBe('1');
        expect(statValue('Active')).toBe('2');
        expect(statValue('Over 2h')).toBe('1');
    });
});

describe('the empty state', () => {
    it('a board that could not be read: no figure, no chip and the words with Try again, never "No units on duty"', () => {
        h.shifts = [];
        h.onDutyCount = 0;
        h.dutyUnknown = true;
        render(<DispatchCenterView />);
        expect(statValue('On duty · not read')).toBe('·');
        expect(screen.queryByText('On duty')).toBeNull();
        expect(screen.queryByTestId('units-count')).toBeNull();
        expect(screen.queryByTestId('units-of-count')).toBeNull();
        expect(screen.queryByText('No units on duty')).toBeNull();
        const column = screen.getByRole('region', { name: 'Units on duty' });
        expect(column).toHaveTextContent("Duty couldn't be read.");
        fireEvent.click(within(column).getByRole('button', { name: 'Try again' }));
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
    });

    it('says "No units on duty" when the mode is on and nobody is', () => {
        h.shifts = [];
        h.onDutyCount = 0;
        render(<DispatchCenterView />);
        expect(screen.getByText('No units on duty')).toBeInTheDocument();
        expect(screen.queryByText(/does not run shifts/)).toBeNull();
    });

    it('says "This org does not run shifts." when the mode is off — and shows no unit even with rows on the wire', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        render(<DispatchCenterView />);
        expect(screen.getByText('This org does not run shifts.')).toBeInTheDocument();
        expect(screen.queryByText('No units on duty')).toBeNull();
        expect(liveCards()).toEqual([]);
        expect(lapsedCards()).toEqual([]);
        expect(screen.queryByTestId('lapsed-group')).toBeNull();
    });
});

describe('the COMMS column is the comms board', () => {
    it('no voice server ⇒ one line, no LiveKit net, no LIVE chip — and nothing about a plan', async () => {
        h.permissions = ['request:dispatch', 'radio:manage'];
        h.rpcAction.mockResolvedValue(boardUnconfigured([DISPATCH_NET]));
        const { container } = render(<DispatchCenterView />);
        await waitFor(() => expect(screen.getByText('No voice server. Nobody has set one up.')).toBeInTheDocument());
        expect(h.rpcAction).toHaveBeenCalledWith('comms:board', {});
        // No "plan" anywhere on the console — there is no entitlement system to mention.
        expect(container.textContent).not.toMatch(/\bplan\b/i);
        expect(screen.queryAllByTestId('net-row')).toEqual([]);
        expect(screen.queryByTestId('comms-freshness')).toBeNull();
    });

    it('a dispatcher without comms:manage reads the nets they can hear, with their people — and no manager\'s control', async () => {
        h.permissions = ['request:dispatch'];
        h.rpcAction.mockResolvedValue(boardLive([DISPATCH_NET], [room('radio-ch1', ['1'], ['Ann'])], { scope: 'hear' }));
        render(<DispatchCenterView />);
        await waitFor(() => expect(screen.getByTestId('comms-scope')).toHaveTextContent('Nets you can hear'));
        const card = screen.getByTestId('net-row');
        expect(within(card).getByText('Dispatch')).toBeInTheDocument();
        expect(within(card).getByText('Ann')).toBeInTheDocument();
        expect(within(card).queryByTestId('net-menu')).toBeNull();
        expect(within(card).queryByTestId('occupant-pill')).toBeNull();
        // A board of the nets they can hear says where Ann is, and of Bob only what is true of this board: not on these nets.
        expect(within(cardOf('Ann')!).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
        expect(within(cardOf('Bob')!).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
    });

    it('a manager\'s board: the LIVE line, the refresh, the occupancy, and "Not on these nets" for a unit on none', async () => {
        h.permissions = ['request:dispatch', 'radio:manage'];
        h.rpcAction.mockResolvedValue(boardLive([DISPATCH_NET], [room('radio-ch1', ['1'], ['Ann'])]));
        render(<DispatchCenterView />);
        expect(screen.getByRole('button', { name: /refresh comms/i })).toBeInTheDocument();
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('comms:board', {}));
        const card = screen.getByTestId('net-row');
        await waitFor(() => expect(within(card).getByText('Ann')).toBeInTheDocument());
        // The group's freshness line: the kit's Live chip (the one pulse) over LiveKit's count.
        const line = screen.getByTestId('comms-freshness');
        expect(line.querySelector('[data-freshness="live"]')).not.toBeNull();
        expect(line.querySelector('[data-status="Live"]')).not.toBeNull();
        expect(line).toHaveTextContent('1 on the nets');
        expect(within(card).getByTestId('row-count')).toHaveTextContent('1');
        // The unit's comms chip names the net, not the room.
        expect(within(cardOf('Ann')!).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
        expect(within(cardOf('Bob')!).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
    });
});

// =============================================================================
// The console against elements (Duty 10b "What dispatch sees", Personnel 2c)
// =============================================================================
// Availability keeps today's unit card (no element is drawn, whatever the wire carries); from Elements mode the board's
// elements sit above it in ONE shape for a solo and a crew; picking up either stages the same tasking, Undo inside the
// 3 s window writes nothing, the window's end writes exactly one request:task_element, a hidden tab flushes it with
// keepalive; no element card for a viewer without request:dispatch, a Client by the Client ROLE ID, or a board that
// withheld them.

const HULL = { until: LIVE_END, hull: { id: 70, name: null, ship: { id: 1, name: 'Cutlass Red' } } } as unknown as DutyElementWire['hull'];
const CREW: DutyElementWire = {
    id: 'e-crew', kind: 'crew', callsign: 'Rescue 1', capability: 'Medical',
    members: [{ shiftId: 's4', seat: 'pilot', isLead: true }, { shiftId: 's6', seat: 'crew', isLead: false }, { shiftId: 's7', seat: 'crew', isLead: false }],
    state: 'free', standsDownAt: LIVE_END, net: { name: 'MED-NET', heard: true }, hull: HULL,
};
const SOLO: DutyElementWire = {
    id: 'e-ann', kind: 'solo', callsign: null, capability: null,
    members: [{ shiftId: 's1', seat: 'pilot', isLead: true }],
    state: 'free', standsDownAt: LIVE_END, net: null, hull: null,
};

const seedElements = () => {
    h.allUsers = [...h.allUsers, member(4, 'Dee'), member(6, 'Fin'), member(7, 'Gus')];
    h.shifts = [
        ...h.shifts,
        shift({ id: 's4', userId: 4, state: 'available', capability: 'Medical' }),
        shift({ id: 's6', userId: 6, state: 'available', capability: 'Medical' }),
        shift({ id: 's7', userId: 7, state: 'available', capability: 'Medical' }),
    ];
    h.elements = [CREW, SOLO];
    h.permissions = ['request:dispatch', 'request:manage_responders'];
    h.dutyMode = 'elements';
};

const elementCards = () => screen.queryAllByTestId('element-card');
const elementCard = (name: string) => elementCards().find(c => c.textContent?.includes(name))!;
const factsOf = (c: HTMLElement) => c.querySelector('[data-crew-facts]')?.textContent;
const stateOf = (c: HTMLElement) => c.querySelector('[data-crew-state]')?.textContent;
const incidentCrew = () => screen.getByTestId('incident-crew').textContent;
const hideTab = () => {
    const original = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    try {
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    } finally {
        delete (document as unknown as { visibilityState?: string }).visibilityState;
        if (original) Object.defineProperty(Document.prototype, 'visibilityState', original);
    }
};

describe('Availability keeps the unit card', () => {
    it('draws no element card in Availability whatever the wire carries; a unit card Elements mode leaves is the same bytes', () => {
        seedElements();
        h.dutyMode = 'availability';
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('element-group')).toBeNull();
        expect(elementCards()).toEqual([]);
        expect(liveCards().map(nameOf)).toEqual(['Ann', 'Bob', 'Dee', 'Fin', 'Gus']);
        const before = cardOf('Bob')!.outerHTML;
        cleanup();
        h.dutyMode = 'elements';
        render(<DispatchCenterView />);
        expect(screen.getByTestId('element-group')).toBeInTheDocument();
        expect(cardOf('Bob')!.outerHTML).toBe(before);
    });
});

describe('The elements, one shape above the unit cards', () => {
    beforeEach(seedElements);

    it('a crew is its callsign, count, hull and net; a solo its member, Alone, capability and No hull; both Free', () => {
        render(<DispatchCenterView />);
        const group = screen.getByTestId('element-group');
        expect(group.compareDocumentPosition(liveCards()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const cards = within(group).getAllByTestId('element-card');
        expect(cards.map(c => c.querySelector('[data-crew-card]')?.getAttribute('data-crew-card'))).toEqual(['crew', 'solo']);
        const crew = elementCard('Rescue 1');
        expect(factsOf(crew)).toBe('3 crew · Cutlass Red · MED-NET');
        expect(stateOf(crew)).toBe('Free');
        const solo = elementCard('Ann');
        expect(factsOf(solo)).toBe('Alone · Escort · No hull');
        expect(stateOf(solo)).toBe('Free');
        // The same control for both: a pressed-state button that drags.
        for (const c of cards) {
            expect(c.tagName).toBe('BUTTON');
            expect(c).toHaveAttribute('aria-pressed', 'false');
            expect(c).toHaveAttribute('draggable', 'true');
        }
    });

    it('a tasked crew says Tasked and where, and row reads "Rescue 1, 3 crew"', () => {
        h.elements = [{ ...CREW, state: 'tasked' }, SOLO];
        h.requests = [{
            ...REQUEST, status: 'In-Progress',
            assignedMembers: [4, 6, 7].map(id => h.allUsers.find(u => u.id === id)!),
            assignedMemberIds: [4, 6, 7],
            responderElements: [4, 6, 7].map(userId => ({ userId, elementId: 'e-crew', callsign: 'Rescue 1' })),
        } as HydratedServiceRequest];
        render(<DispatchCenterView />);
        const crew = elementCard('Rescue 1');
        expect(stateOf(crew)).toBe('Tasked');
        expect(factsOf(crew)).toBe('3 crew · Cutlass Red · MED-NET · On REF-ABC123');
        expect(incidentCrew()).toBe('Rescue 1, 3 crew');
    });

    it('a row with no crew tasked keeps the plain count', () => {
        h.requests = [{ ...REQUEST, status: 'In-Progress', assignedMembers: [h.allUsers[0]], assignedMemberIds: [1] } as HydratedServiceRequest];
        render(<DispatchCenterView />);
        expect(incidentCrew()).toBe('1 crew');
    });

    it('In Availability a row keeps the plain count, whatever callsign a crew tasked before the mode came down left', () => {
        h.dutyMode = 'availability';
        h.requests = [{
            ...REQUEST, status: 'In-Progress',
            assignedMembers: [4, 6, 7].map(id => h.allUsers.find(u => u.id === id)!),
            assignedMemberIds: [4, 6, 7],
            responderElements: [4, 6, 7].map(userId => ({ userId, elementId: 'e-crew', callsign: 'Rescue 1' })),
        } as HydratedServiceRequest];
        render(<DispatchCenterView />);
        expect(incidentCrew()).toBe('3 crew');
        expect(screen.getByTestId('incident-crew').textContent).not.toContain('Rescue 1');
    });

    it('Tasked reads in one tone down the column: a tasked crew card in the unit card\'s amber', () => {
        h.elements = [{ ...CREW, state: 'tasked' }, SOLO];
        render(<DispatchCenterView />);
        // Bob is tasked and in no element, so he keeps his unit card and its StatusChip.
        const unitWord = cardOf('Bob')!.querySelector('[data-status="Tasked"]');
        expect(unitWord).toHaveClass('text-warn');
        const crewWord = elementCard('Rescue 1').querySelector('[data-crew-state]');
        expect(crewWord).toHaveTextContent('Tasked');
        expect(crewWord).toHaveClass('text-warn');
        expect(crewWord).not.toHaveClass('text-accent');
    });

    it('elements the board could not read say so in words, never "no crews"', () => {
        h.elements = [];
        h.elementsUnknown = true;
        render(<DispatchCenterView />);
        expect(screen.getByTestId('elements-unknown')).toHaveTextContent("Elements couldn't be read.");
        expect(elementCards()).toEqual([]);
    });
});

describe('The tasking commit (the same 3 s window, one request:task_element)', () => {
    beforeEach(() => {
        seedElements();
        vi.useFakeTimers();
    });

    it('pick up a crew, drop it, Undo inside 3 s: nothing is written and the paint reverts', async () => {
        render(<DispatchCenterView />);
        fireEvent.click(elementCard('Rescue 1'));
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Assigning Rescue 1');
        expect(elementCard('Rescue 1')).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(screen.getByText('Escort run'));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Rescue 1 assigned to Escort run · REF-ABC123');
        expect(incidentCrew()).toBe('Rescue 1, 3 crew');
        await act(async () => { vi.advanceTimersByTime(2_000); });
        fireEvent.click(within(screen.getByTestId('assigned-strip')).getByRole('button', { name: 'Undo' }));
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.taskElement).not.toHaveBeenCalled();
        expect(h.addResponder).not.toHaveBeenCalled();
        expect(incidentCrew()).toBe('No crew');
    });

    it('after 3 s exactly one request:task_element for the crew, never a member-id write', async () => {
        render(<DispatchCenterView />);
        fireEvent.click(elementCard('Rescue 1'));
        fireEvent.click(screen.getByText('Escort run'));
        await act(async () => { vi.advanceTimersByTime(2_999); });
        expect(h.taskElement).not.toHaveBeenCalled();
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(h.taskElement).toHaveBeenCalledTimes(1);
        expect(h.taskElement).toHaveBeenCalledWith('SR-ABC123', 'e-crew');
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.taskElement).toHaveBeenCalledTimes(1);
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('a solo picked up by drag stages the same write against its own id', async () => {
        render(<DispatchCenterView />);
        dragStart(elementCard('Ann'));
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Ann assigned to Escort run · REF-ABC123');
        await act(async () => { vi.advanceTimersByTime(3_000); });
        expect(h.taskElement).toHaveBeenCalledTimes(1);
        expect(h.taskElement).toHaveBeenCalledWith('SR-ABC123', 'e-ann');
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('a tab going hidden flushes the tasking at once, with keepalive', async () => {
        render(<DispatchCenterView />);
        fireEvent.click(elementCard('Rescue 1'));
        fireEvent.click(screen.getByText('Escort run'));
        hideTab();
        expect(h.taskElement).toHaveBeenCalledTimes(1);
        expect(h.taskElement).toHaveBeenCalledWith('SR-ABC123', 'e-crew', { keepalive: true });
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.taskElement).toHaveBeenCalledTimes(1);
    });
});

describe('Who sees an element card', () => {
    beforeEach(seedElements);

    it('a viewer without request:dispatch sees none', () => {
        h.permissions = ['request:manage_responders'];
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('element-group')).toBeNull();
        expect(elementCards()).toEqual([]);
        expect(liveCards().length).toBeGreaterThan(0);
    });

    it('a Client by the Client ROLE ID sees none, whatever the role holds', () => {
        h.viewerRoleId = 1;
        render(<DispatchCenterView />);
        expect(elementCards()).toEqual([]);
    });

    it('none while the Client role cannot be placed, and none from a board that withheld them', () => {
        h.clientRoleId = null;
        render(<DispatchCenterView />);
        expect(elementCards()).toEqual([]);
        cleanup();
        h.clientRoleId = 1;
        h.elementsWithheld = true;
        render(<DispatchCenterView />);
        expect(elementCards()).toEqual([]);
    });

    it('without request:manage_responders the cards are read, never picked up (no button, no drag)', () => {
        h.permissions = ['request:dispatch'];
        render(<DispatchCenterView />);
        const cards = elementCards();
        expect(cards).toHaveLength(2);
        for (const c of cards) {
            expect(c.tagName).toBe('DIV');
            expect(c).not.toHaveAttribute('draggable');
            expect(c).not.toHaveAttribute('aria-pressed');
        }
    });
});

describe('From Elements mode each card is an element (plan row 6), so nobody is drawn twice', () => {
    beforeEach(seedElements);

    it('a member an element holds has no unit card: the crew and the solo are drawn once, as their elements', () => {
        render(<DispatchCenterView />);
        // Bob's shift sits in no element (the start trigger's moment): his unit card is the only one left.
        expect(liveCards().map(nameOf)).toEqual(['Bob']);
        for (const name of ['Ann', 'Dee', 'Fin', 'Gus']) expect(cardOf(name)).toBeUndefined();
        expect(elementCards()).toHaveLength(2);
        // The header still counts the people the column draws, through their elements.
        expect(unitsCount()).toBe('5');
    });

    it('elements the board could not read: the unit cards are read, never picked up, and a card then a row writes nothing', async () => {
        vi.useFakeTimers();
        h.elements = [];
        h.elementsUnknown = true;
        render(<DispatchCenterView />);
        const cards = liveCards();
        expect(cards.map(nameOf)).toEqual(['Ann', 'Bob', 'Dee', 'Fin', 'Gus']);
        for (const c of cards) {
            expect(c.tagName).toBe('DIV');
            expect(c).not.toHaveAttribute('draggable');
            expect(c).not.toHaveAttribute('aria-pressed');
        }
        fireEvent.click(cardOf('Dee')!);
        expect(screen.queryByTestId('assign-strip')).toBeNull();
        dragStart(cardOf('Fin')!);
        fireEvent.drop(screen.getByText('Escort run'));
        fireEvent.click(screen.getByText('Escort run'));
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.addResponder).not.toHaveBeenCalled();
        expect(h.taskElement).not.toHaveBeenCalled();
    });

    it('the same while the Client role cannot be placed, and from a board that withheld the elements', () => {
        h.clientRoleId = null;
        render(<DispatchCenterView />);
        expect(liveCards()).toHaveLength(5);
        for (const c of liveCards()) expect(c.tagName).toBe('DIV');
        cleanup();
        h.clientRoleId = 1;
        h.elementsWithheld = true;
        render(<DispatchCenterView />);
        expect(liveCards()).toHaveLength(5);
        for (const c of liveCards()) expect(c.tagName).toBe('DIV');
    });

    it('a unit held or dragged when its shift joins an element is let go: the click or the drop writes nothing', async () => {
        vi.useFakeTimers();
        const joined = { ...SOLO, id: 'e-bob', members: [{ shiftId: 's2', seat: 'pilot' as const, isLead: true }] };
        const { rerender } = render(<DispatchCenterView />);
        dragStart(cardOf('Bob')!);
        h.elements = [...h.elements, joined];
        rerender(<DispatchCenterView />);
        fireEvent.drop(screen.getByText('Escort run'));
        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(h.addResponder).not.toHaveBeenCalled();
        cleanup();
        h.elements = [CREW, SOLO];
        const second = render(<DispatchCenterView />);
        fireEvent.click(cardOf('Bob')!);
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Assigning Bob');
        h.elements = [...h.elements, joined];
        second.rerender(<DispatchCenterView />);
        expect(screen.queryByTestId('assign-strip')).toBeNull();
        cleanup();
        // Held, then the elements cannot be read: a crew can no longer be told from a solo, so the hold goes too.
        h.elements = [CREW, SOLO];
        const third = render(<DispatchCenterView />);
        fireEvent.click(cardOf('Bob')!);
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Assigning Bob');
        h.elements = [];
        h.elementsUnknown = true;
        third.rerender(<DispatchCenterView />);
        expect(screen.queryByTestId('assign-strip')).toBeNull();
    });
});

describe('The console brings members on duty (duty:bring_on), many per visit, from the kit picker', () => {
    const openBringOn = () => fireEvent.click(screen.getByTestId('bring-on'));
    const dialog = () => screen.getByTestId('bring-on-dialog');
    const rowOf = (name: string) => within(dialog()).queryAllByTestId('bring-on-row').find((r) => within(r).queryByText(name) !== null) ?? null;
    /** Search the picker (debounced) and read the off-duty rows that answer. */
    const search = (term: string) => fireEvent.change(within(dialog()).getByPlaceholderText(/search by name/i), { target: { value: term } });
    const offDutyNames = () => within(dialog()).queryAllByTestId('bring-on-row').map((r) => r.querySelector('[data-chip-name]')?.textContent);
    const bringOnHal = async () => {
        search('hal');
        await waitFor(() => expect(rowOf('Hal')).not.toBeNull());
        await act(async () => { fireEvent.click(within(rowOf('Hal') as HTMLElement).getByRole('button', { name: 'Bring Hal on duty' })); });
    };

    beforeEach(() => {
        h.permissions = ['request:dispatch'];
        h.allUsers = [
            ...h.allUsers,
            member(8, 'Hal'),
            member(9, 'Ivy', { roleId: 1 }),
            member(10, 'Jo', { departedAt: '2026-10-01T00:00:00Z' }),
            member(99, 'Dispatcher'),
        ];
    });

    it('is a kit dialog: the on-duty members are read (no option), and the off-duty ones are listed as it opens', () => {
        render(<DispatchCenterView />);
        openBringOn();
        expect(within(dialog()).getByText('Bring on duty')).toBeInTheDocument();
        expect(within(dialog()).queryAllByRole('option')).toHaveLength(0);
        expect(within(dialog()).getAllByTestId('on-duty-row').map((r) => r.querySelector('[data-chip-name]')?.textContent)).toEqual(['Ann', 'Bob']);
        // No capability words: no capability field.
        expect(within(dialog()).queryByLabelText('Capability')).toBeNull();
        // Owner, production: "the off-duty list shows no members". With no search typed, the members on no live shift are
        // the list (never the viewer, a Client or a departed member), each with its Bring on, never a blank behind a search.
        expect(offDutyNames()).toEqual(['Cid', 'Eve', 'Hal']);
        expect(within(rowOf('Hal') as HTMLElement).getByRole('button', { name: 'Bring Hal on duty' })).toBeInTheDocument();
        expect(within(dialog()).queryByRole('button', { name: 'Focus search' })).toBeNull();
        expect(within(dialog()).queryByTestId('off-duty-more')).toBeNull();
    });

    it('the off-duty list shares the dialog height with the on-duty read; collapsed, the on-duty list has it all', () => {
        // Review: listed as it opens, a fixed off-duty block (its list up to 256px, never shrinking) left the on-duty read a
        // sliver in the 460px box, and nothing on a 768px laptop. Open, both lists take an equal share and scroll on their own.
        render(<DispatchCenterView />);
        openBringOn();
        const onDuty = dialog().querySelector('#member-picker-list') as HTMLElement;
        expect(onDuty).toHaveClass('flex-1', 'min-h-0', 'overflow-y-auto');
        expect(within(dialog()).getByTestId('off-duty-section')).toHaveClass('flex', 'flex-col', 'flex-1', 'min-h-0');
        expect(within(dialog()).getByTestId('off-duty-section')).not.toHaveClass('shrink-0');
        expect(within(dialog()).getByTestId('off-duty-list')).toHaveClass('flex-1', 'min-h-0', 'overflow-y-auto');
        expect(within(dialog()).getByTestId('off-duty-list')).not.toHaveClass('max-h-64');
        // Collapsed, the section is its header alone: the on-duty list takes the height back.
        fireEvent.click(within(dialog()).getByRole('button', { name: /off duty \(/i }));
        expect(within(dialog()).queryByTestId('off-duty-list')).toBeNull();
        expect(within(dialog()).getByTestId('off-duty-section')).toHaveClass('shrink-0');
        expect(within(dialog()).getByTestId('off-duty-section')).not.toHaveClass('flex-1');
    });

    it('a long roster lists the first 50 off-duty members and says how many more a search reaches', () => {
        h.allUsers = [...h.allUsers, ...Array.from({ length: 60 }, (_, i) => member(200 + i, `Crew ${String(i).padStart(2, '0')}`))];
        render(<DispatchCenterView />);
        openBringOn();
        expect(offDutyNames()).toHaveLength(50);
        expect(within(dialog()).getByTestId('off-duty-more')).toHaveTextContent('Showing 50 of 63. Type more of a name to narrow it.');
    });

    it('the search matches the shown name and the RSI handle only, never a rank or a specialty', async () => {
        // Owner, production: "searching 'J' for himself returned 'Ryker'". The old search also read the rank and the
        // specialties, so a "j" in Major or Jump pilot answered for a member whose name and handle hold none.
        const major = { id: 7, name: 'Major', iconUrl: '', sortOrder: 1 };
        h.allUsers = [
            ...h.allUsers.map((u) => (u.id === 2 ? { ...u, rank: major } : u)),
            member(11, 'Ryker', { rank: major, specializations: [{ id: 1, name: 'Jump pilot' }] }),
            member(12, 'Kat', { rsiHandle: 'JaxKat' }),
            member(13, 'Jenna'),
        ];
        render(<DispatchCenterView />);
        openBringOn();
        search('J');
        // Kat by her handle, Jenna by her name (case ignored); Ryker (off duty) and Bob (on duty, a Major) are not found.
        await waitFor(() => expect(offDutyNames()).toEqual(['Jenna', 'Kat']));
        expect(within(dialog()).queryAllByTestId('on-duty-row')).toHaveLength(0);
        search('major');
        await waitFor(() => expect(within(dialog()).queryByText(/No off-duty members match/)).not.toBeNull());
        expect(offDutyNames()).toEqual([]);
        // The box says what it reads.
        expect(within(dialog()).getByPlaceholderText('Search by name or handle…')).toBeInTheDocument();
    });

    it('offers the members on no live shift: never the viewer, a Client by role id or a departed member', async () => {
        render(<DispatchCenterView />);
        openBringOn();
        search('i');
        // Cid (lapsed) answers "i"; Ivy is a Client and Dispatcher is the viewer.
        await waitFor(() => expect(offDutyNames()).toEqual(['Cid']));
        search('e');
        await waitFor(() => expect(offDutyNames()).toEqual(['Eve']));
        search('jo');
        await waitFor(() => expect(within(dialog()).queryByText(/No off-duty members match/)).not.toBeNull());
        expect(offDutyNames()).toEqual([]);
    });

    it('each press brings one member on with the picked capability; the dialog stays open for the next, and no toast', async () => {
        h.serviceTypes = [{ name: 'Medical' }];
        render(<DispatchCenterView />);
        openBringOn();
        fireEvent.change(within(dialog()).getByLabelText('Capability'), { target: { value: 'Medical' } });
        await bringOnHal();
        expect(h.bringOnDuty).toHaveBeenCalledTimes(1);
        expect(h.bringOnDuty).toHaveBeenCalledWith(8, 'Medical');
        expect(within(rowOf('Hal') as HTMLElement).getByTestId('brought-on')).toHaveTextContent('ON DUTY');
        expect(within(rowOf('Hal') as HTMLElement).queryByRole('button', { name: 'Bring Hal on duty' })).toBeNull();
        search('eve');
        await waitFor(() => expect(rowOf('Eve')).not.toBeNull());
        await act(async () => { fireEvent.click(within(rowOf('Eve') as HTMLElement).getByRole('button', { name: 'Bring Eve on duty' })); });
        expect(h.bringOnDuty).toHaveBeenCalledTimes(2);
        expect(h.bringOnDuty).toHaveBeenLastCalledWith(5, 'Medical');
        expect(screen.getByTestId('bring-on-dialog')).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('"Just on" names no capability', async () => {
        h.serviceTypes = [{ name: 'Medical' }];
        render(<DispatchCenterView />);
        openBringOn();
        expect((within(dialog()).getByLabelText('Capability') as HTMLSelectElement).options[0].textContent).toBe('Just on');
        await bringOnHal();
        expect(h.bringOnDuty).toHaveBeenCalledWith(8, null);
    });

    it('a member brought on moves to the on-duty list as the board lands', async () => {
        h.bringOnDuty.mockImplementationOnce(async () => {
            h.shifts = [...h.shifts, shift({ id: 's8', userId: 8, state: 'available' })];
        });
        const { rerender } = render(<DispatchCenterView />);
        openBringOn();
        await bringOnHal();
        rerender(<DispatchCenterView />);
        // The on-duty list lands from the refetch the bring-on starts: waited for, since under a loaded suite it lands late.
        await waitFor(() => expect(within(dialog()).getAllByTestId('on-duty-row').map((r) => r.querySelector('[data-chip-name]')?.textContent)).toContain('Hal'));
        expect(rowOf('Hal')).toBeNull();
    });

    it('a refusal is said on that row in the server words; the row keeps its Bring on and the dialog stays open', async () => {
        h.bringOnDuty.mockRejectedValueOnce(new Error('They are away today.'));
        render(<DispatchCenterView />);
        openBringOn();
        await bringOnHal();
        const row = rowOf('Hal') as HTMLElement;
        expect(within(row).getByTestId('bring-on-refusal')).toHaveTextContent('They are away today.');
        expect(within(row).getByRole('button', { name: 'Bring Hal on duty' })).toBeInTheDocument();
        expect(within(row).queryByTestId('brought-on')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
        expect(screen.getByTestId('bring-on-dialog')).toBeInTheDocument();
    });

    // Review (ux): a keyboard dispatcher keeps their place across many presses.
    it('a press keeps the focus: the Bring on stays focusable while it runs, then the search takes it with its words selected', async () => {
        let land!: () => void;
        h.bringOnDuty.mockImplementationOnce(() => new Promise<void>((res) => { land = res; }));
        render(<DispatchCenterView />);
        openBringOn();
        search('hal');
        await waitFor(() => expect(rowOf('Hal')).not.toBeNull());
        const button = within(rowOf('Hal') as HTMLElement).getByRole('button', { name: 'Bring Hal on duty' });
        button.focus();
        await act(async () => { fireEvent.click(button); });
        expect(button).not.toBeDisabled();
        expect(button).toHaveAttribute('aria-busy', 'true');
        expect(document.activeElement).toBe(button);
        // A second press while it runs sends nothing more.
        await act(async () => { fireEvent.click(button); });
        expect(h.bringOnDuty).toHaveBeenCalledTimes(1);
        await act(async () => { land(); });
        expect(within(rowOf('Hal') as HTMLElement).getByTestId('brought-on')).toBeInTheDocument();
        const field = within(dialog()).getByPlaceholderText(/search by name/i) as HTMLInputElement;
        expect(document.activeElement).toBe(field);
        expect([field.selectionStart, field.selectionEnd]).toEqual([0, 3]);
    });

    it('a refusal keeps the focus on the Bring on it answers', async () => {
        h.bringOnDuty.mockRejectedValueOnce(new Error('They are away today.'));
        render(<DispatchCenterView />);
        openBringOn();
        search('hal');
        await waitFor(() => expect(rowOf('Hal')).not.toBeNull());
        const button = within(rowOf('Hal') as HTMLElement).getByRole('button', { name: 'Bring Hal on duty' });
        button.focus();
        await act(async () => { fireEvent.click(button); });
        expect(within(rowOf('Hal') as HTMLElement).getByTestId('bring-on-refusal')).toHaveTextContent('They are away today.');
        expect(document.activeElement).toBe(button);
    });

    // Review (ux): bringing on the last member left never takes the dialog away mid-visit.
    it('the last member left: the dialog stays with them on duty, and the button goes only once it closes', async () => {
        h.shifts = [
            shift({ id: 's1', userId: 1, state: 'available' }),
            shift({ id: 's2', userId: 2, state: 'tasked' }),
            shift({ id: 's3', userId: 3, state: 'available' }),
            shift({ id: 's5', userId: 5, state: 'available' }),
            shift({ id: 's99', userId: 99, state: 'available' }),
        ];
        h.bringOnDuty.mockImplementationOnce(async () => {
            h.shifts = [...h.shifts, shift({ id: 's8', userId: 8, state: 'available' })];
        });
        const { rerender } = render(<DispatchCenterView />);
        openBringOn();
        await bringOnHal();
        rerender(<DispatchCenterView />);
        // Hal joins the on-duty list with the board's refresh after the bring-on, not on the same render: wait for it.
        await waitFor(() => expect(within(dialog()).getAllByTestId('on-duty-row').map((r) => r.querySelector('[data-chip-name]')?.textContent)).toContain('Hal'));
        expect(screen.getByTestId('bring-on')).toBeInTheDocument();
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
        expect(screen.queryByTestId('bring-on-dialog')).toBeNull();
        expect(screen.queryByTestId('bring-on')).toBeNull();
    });

    // Review (access): an answer after the dialog has closed has no row to be said on, so the page says it.
    it('a refusal that lands after Done, or after the dialog was opened again, is a toast in the server words', async () => {
        let refuse!: (e: Error) => void;
        h.bringOnDuty.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        render(<DispatchCenterView />);
        openBringOn();
        await bringOnHal();
        expect(h.bringOnDuty).toHaveBeenCalledWith(8, null);
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
        expect(screen.queryByTestId('bring-on-dialog')).toBeNull();
        await act(async () => { refuse(new Error('They are away today.')); });
        expect(h.addToast).toHaveBeenCalledWith('Hal was not brought on', null, '', { variant: 'error', description: 'They are away today.' });
        // Closed and opened again: the new visit's rows never heard of that press.
        h.addToast.mockClear();
        openBringOn();
        h.bringOnDuty.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        await bringOnHal();
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
        openBringOn();
        await act(async () => { refuse(new Error('They are already on duty.')); });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('Hal was not brought on', null, '', { variant: 'error', description: 'They are already on duty.' });
        expect(within(dialog()).queryByTestId('bring-on-refusal')).toBeNull();
    });

    // Verify: the success path hands the search the focus, so the next name is typed while a press may still run.
    it('a press stays listed above the matches whatever the search, so its refusal is said on its row', async () => {
        let refuse!: (e: Error) => void;
        h.bringOnDuty.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        render(<DispatchCenterView />);
        openBringOn();
        await bringOnHal();
        search('eve');
        // The whole list already holds Eve: wait for the search itself (debounced) to answer.
        await waitFor(() => expect(offDutyNames()).toEqual(['Hal', 'Eve']));
        await act(async () => { refuse(new Error('They are away today.')); });
        expect(within(rowOf('Hal') as HTMLElement).getByTestId('bring-on-refusal')).toHaveTextContent('They are away today.');
        expect(h.addToast).not.toHaveBeenCalled();
        // Still said with the search cleared, on its row in the whole list.
        search('');
        await waitFor(() => expect(offDutyNames()).toEqual(['Cid', 'Eve', 'Hal']));
        expect(within(rowOf('Hal') as HTMLElement).getByTestId('bring-on-refusal')).toHaveTextContent('They are away today.');
    });

    // Verify: the last member brought on takes the button with the dialog, so the focus needs a place on the page.
    it('Done after the last member left gives the focus to the Units on duty heading', async () => {
        h.shifts = [
            shift({ id: 's1', userId: 1, state: 'available' }),
            shift({ id: 's2', userId: 2, state: 'tasked' }),
            shift({ id: 's3', userId: 3, state: 'available' }),
            shift({ id: 's5', userId: 5, state: 'available' }),
            shift({ id: 's99', userId: 99, state: 'available' }),
        ];
        h.bringOnDuty.mockImplementationOnce(async () => {
            h.shifts = [...h.shifts, shift({ id: 's8', userId: 8, state: 'available' })];
        });
        const { rerender } = render(<DispatchCenterView />);
        const trigger = screen.getByTestId('bring-on');
        trigger.focus();
        fireEvent.click(trigger);
        await bringOnHal();
        rerender(<DispatchCenterView />);
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
        expect(screen.queryByTestId('bring-on')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('units-heading'));
    });

    it('Done with members still to bring on gives the focus back to Bring on', () => {
        render(<DispatchCenterView />);
        const trigger = screen.getByTestId('bring-on');
        trigger.focus();
        fireEvent.click(trigger);
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
        expect(document.activeElement).toBe(screen.getByTestId('bring-on'));
    });

    // Duty that could not be read lists nobody as if nobody were on duty; the picker says so, with Try again.
    it('duty that could not be read: the dialog says so with Try again and offers nobody to bring on', () => {
        // An unread board holds no shifts.
        h.dutyUnknown = true;
        h.shifts = [];
        render(<DispatchCenterView />);
        openBringOn();
        const unread = within(dialog()).getByTestId('member-picker-duty-unread');
        expect(unread).toHaveTextContent("Duty couldn't be read.");
        expect(within(dialog()).queryByRole('button', { name: /off duty|members \(/i })).toBeNull();
        expect(within(dialog()).queryAllByTestId('bring-on-row')).toHaveLength(0);
        fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
    });

    it('hidden without request:dispatch, for a Client by role id, while the Client role cannot be placed, and when the mode is off', () => {
        const absent = () => {
            render(<DispatchCenterView />);
            expect(screen.queryByTestId('bring-on')).toBeNull();
            cleanup();
        };
        h.permissions = ['request:manage_responders'];
        absent();
        h.permissions = ['request:dispatch'];
        h.viewerRoleId = 1;
        absent();
        h.viewerRoleId = 3;
        h.clientRoleId = null;
        absent();
        h.clientRoleId = 1;
        h.dutyMode = 'off';
        absent();
        h.dutyMode = 'availability';
        render(<DispatchCenterView />);
        expect(screen.getByTestId('bring-on')).toBeInTheDocument();
    });
});

// dispatch-5: the console reads the window as the queue and Home do. Over a cut window the server's head counts stand in
// for the rows, the open requests the window does not hold are said and linked, and nothing is ever called clear.
describe('the console\'s counts over a window that may be cut (dispatch-5)', () => {
    const OLD = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const SATURATED = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: null, oldestIncludedId: null };
    const SERVER = { open: 12, needs_triage: 4, queued: 1, accepted: 3, en_route: 4, closed_today: 0, all: 640 };
    const chip = () => screen.queryByTestId('incidents-count')?.textContent ?? null;
    const older = () => screen.queryByTestId('incidents-older');

    beforeEach(() => {
        h.requests = [
            REQUEST,
            { ...REQUEST, id: 'SR-OLD001', status: 'In-Progress', createdAt: OLD } as HydratedServiceRequest,
            { ...REQUEST, id: 'SR-NEW001', status: 'Accepted' } as HydratedServiceRequest,
        ];
    });

    it('a saturated window takes the server figures, says how many older open requests are not shown and links to the Open tab', () => {
        h.requestsMeta = SATURATED;
        h.requestCounts = SERVER;
        render(<DispatchCenterView />);
        expect(statValue('Incoming')).toBe('5');
        expect(statValue('Active')).toBe('7');
        // Over 2h has no server count: the rows held are a floor, never a bare figure.
        expect(statValue('Over 2h')).toBe('1+');
        expect(chip()).toBe('12');
        expect(older()).toHaveTextContent('9 older open requests are not shown');
        fireEvent.click(older() as HTMLElement);
        expect(h.openRequests).toHaveBeenCalledWith(null);
        expect(h.watchRequestCounts).toHaveBeenCalled();
    });

    it('a saturated window holding no open request never says the queue is clear', () => {
        h.requests = [{ ...REQUEST, id: 'SR-DONE01', status: 'Success' } as HydratedServiceRequest];
        h.requestsMeta = SATURATED;
        h.requestCounts = { ...SERVER, open: 2, needs_triage: 1, queued: 0, accepted: 1, en_route: 0 };
        render(<DispatchCenterView />);
        expect(screen.getByText('None open in the latest 200 requests')).toBeInTheDocument();
        expect(screen.queryByText(/The queue is clear/)).toBeNull();
        expect(older()).toHaveTextContent('2 older open requests are not shown');
        expect(chip()).toBe('2');
    });

    it('counts read before the last request signal vouch for nothing: the rows held as a floor, and the line in words', () => {
        h.requestsMeta = SATURATED;
        h.requestCounts = SERVER;
        h.requestCountsBehind = true;
        render(<DispatchCenterView />);
        expect(statValue('Incoming')).toBe('1+');
        expect(statValue('Active')).toBe('2+');
        expect(chip()).toBe('3+');
        expect(older()).toHaveTextContent('Older open requests may not be shown');
    });

    it('no window read: nothing is called clear, the readings are dots with words, and Try again reads the requests', () => {
        h.requests = [];
        h.requestsMeta = null;
        render(<DispatchCenterView />);
        expect(screen.getByText("Incidents couldn't be read.")).toBeInTheDocument();
        expect(screen.queryByText('No incidents')).toBeNull();
        expect(statValue('Incoming · not read')).toBe('·');
        expect(chip()).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(h.refreshRequests).toHaveBeenCalledTimes(1);
    });

    it('a whole window is its own count: the rows, no line, and an empty one is clear', () => {
        render(<DispatchCenterView />);
        expect(statValue('Incoming')).toBe('1');
        expect(chip()).toBe('3');
        expect(older()).toBeNull();
        cleanup();
        h.requests = [];
        render(<DispatchCenterView />);
        expect(screen.getByText('No incidents')).toBeInTheDocument();
        expect(chip()).toBe('0');
    });
});

// dispatch-8: a quiet unit, or one brought on by mistake, comes off duty from the console with the roster's own clear.
describe('Clear duty beside a live unit card (dispatch-8)', () => {
    const clearOf = (name: string) => screen.queryByRole('button', { name: `Clear duty for ${name}` });

    beforeEach(() => {
        h.permissions = ['request:dispatch'];
        h.allUsers = [...h.allUsers, member(99, 'Dispatcher')];
        h.shifts = [...h.shifts, shift({ id: 's99', userId: 99, state: 'available' })];
    });

    it('offered beside each live card, never inside the card\'s button and never on the viewer\'s own', () => {
        render(<DispatchCenterView />);
        for (const name of ['Ann', 'Bob']) {
            const button = clearOf(name) as HTMLElement;
            expect(button).not.toBeNull();
            expect((cardOf(name) as HTMLElement).contains(button)).toBe(false);
        }
        expect(clearOf('Dispatcher')).toBeNull();
        // A lapsed unit is not on duty: nothing to clear.
        expect(clearOf('Cid')).toBeNull();
    });

    it('hidden without request:dispatch, for a Client by role id, and when the mode is off', () => {
        const absent = () => {
            render(<DispatchCenterView />);
            expect(screen.queryAllByTestId('unit-clear')).toHaveLength(0);
            cleanup();
        };
        h.permissions = ['request:manage_responders'];
        absent();
        h.permissions = ['request:dispatch'];
        h.viewerRoleId = 1;
        absent();
        h.viewerRoleId = 3;
        h.dutyMode = 'off';
        absent();
    });

    it('asks first in the roster\'s words, then clears through the session\'s clear; a No clears nobody', async () => {
        h.confirm.mockResolvedValueOnce(false);
        render(<DispatchCenterView />);
        await act(async () => { fireEvent.click(clearOf('Ann') as HTMLElement); });
        expect(h.confirm).toHaveBeenCalledWith({ title: 'Clear their duty?', message: 'Ann will be taken off duty and told.', confirmText: 'Clear duty' });
        expect(h.clearDuty).not.toHaveBeenCalled();
        h.confirm.mockResolvedValueOnce(true);
        await act(async () => { fireEvent.click(clearOf('Ann') as HTMLElement); });
        expect(h.clearDuty).toHaveBeenCalledTimes(1);
        expect(h.clearDuty).toHaveBeenCalledWith(1);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // Review (ux): a grab by keyboard keeps its card; the clear's place stays, so nothing remounts or moves.
    it('a grab keeps the card it grabbed and its focus: the Clears go for the hold, the cards stay', async () => {
        render(<DispatchCenterView />);
        const card = cardOf('Ann') as HTMLElement;
        expect(card.tagName).toBe('BUTTON');
        card.focus();
        await act(async () => { fireEvent.click(card); });
        expect(card).toHaveAttribute('aria-pressed', 'true');
        expect(card.isConnected).toBe(true);
        expect(document.activeElement).toBe(card);
        expect(screen.queryAllByTestId('unit-clear')).toHaveLength(0);
        expect(screen.getAllByTestId('unit-row')).toHaveLength(3);
    });

    // Review (ux): the Clear holds the focus while it runs, and the next card's Clear takes it once the card has gone.
    it('a clear keeps the keyboard\'s place in the column', async () => {
        let land!: () => void;
        h.clearDuty.mockImplementationOnce(() => new Promise<void>((res) => {
            land = () => { h.shifts = h.shifts.filter((s) => s.userId !== 1); res(); };
        }));
        const { rerender } = render(<DispatchCenterView />);
        const annClear = clearOf('Ann') as HTMLElement;
        annClear.focus();
        await act(async () => { fireEvent.click(annClear); });
        expect(h.clearDuty).toHaveBeenCalledWith(1);
        expect(annClear).not.toBeDisabled();
        expect(annClear).toHaveAttribute('aria-busy', 'true');
        expect(document.activeElement).toBe(annClear);
        await act(async () => { land(); });
        rerender(<DispatchCenterView />);
        expect(clearOf('Ann')).toBeNull();
        expect(document.activeElement).toBe(clearOf('Bob'));
    });

    it('a refusal is said in the server\'s words', async () => {
        h.confirm.mockResolvedValueOnce(true);
        h.clearDuty.mockRejectedValueOnce(new Error('They are not on duty.'));
        render(<DispatchCenterView />);
        await act(async () => { fireEvent.click(clearOf('Bob') as HTMLElement); });
        expect(h.addToast).toHaveBeenCalledWith('Duty was not cleared', null, '', { variant: 'error', description: 'They are not on duty.' });
    });

    // Verify: each member's clear runs on its own; only the running one reads busy.
    it('a second Clear pressed while another runs asks and clears that member too', async () => {
        let land!: () => void;
        h.clearDuty.mockImplementationOnce(() => new Promise<void>((res) => { land = res; }));
        render(<DispatchCenterView />);
        await act(async () => { fireEvent.click(clearOf('Ann') as HTMLElement); });
        expect(clearOf('Ann')).toHaveAttribute('aria-busy', 'true');
        const bob = clearOf('Bob') as HTMLElement;
        expect(bob).not.toHaveAttribute('aria-disabled');
        await act(async () => { fireEvent.click(bob); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(h.confirm).toHaveBeenLastCalledWith({ title: 'Clear their duty?', message: 'Bob will be taken off duty and told.', confirmText: 'Clear duty' });
        expect(h.clearDuty.mock.calls.map((c) => c[0])).toEqual([1, 2]);
        // Ann's own Clear sends nothing more while hers runs.
        await act(async () => { fireEvent.click(clearOf('Ann') as HTMLElement); });
        expect(h.clearDuty).toHaveBeenCalledTimes(2);
        await act(async () => { land(); });
        expect(clearOf('Ann')).not.toHaveAttribute('aria-busy');
    });

    // Verify: from Elements mode every live shift is an element card, so a solo carries its member's Clear.
    it('Elements mode: a solo element carries its member\'s Clear; a crew and the viewer\'s own solo keep the place empty', async () => {
        seedElements();
        const soloOf = (id: string, shiftId: string): DutyElementWire => ({ ...SOLO, id, members: [{ shiftId, seat: 'pilot', isLead: true }] });
        h.elements = [CREW, SOLO, soloOf('e-bob', 's2'), soloOf('e-me', 's99')];
        render(<DispatchCenterView />);
        expect(liveCards()).toHaveLength(0);
        expect(screen.getAllByTestId('unit-clear').map((b) => b.getAttribute('aria-label'))).toEqual(['Clear duty for Ann', 'Clear duty for Bob']);
        expect((elementCard('Ann') as HTMLElement).contains(clearOf('Ann'))).toBe(false);
        for (const name of ['Dee', 'Fin', 'Gus', 'Dispatcher']) expect(clearOf(name)).toBeNull();
        // Every card keeps one width: a row for each element, the crew's and the viewer's own with the place kept.
        expect(screen.getAllByTestId('unit-row')).toHaveLength(4);
        await act(async () => { fireEvent.click(clearOf('Bob') as HTMLElement); });
        expect(h.clearDuty).toHaveBeenCalledWith(2);
    });

    it('Elements mode: the solo\'s Clear goes for a hold, like the unit card\'s', async () => {
        seedElements();
        render(<DispatchCenterView />);
        expect(clearOf('Ann')).not.toBeNull();
        await act(async () => { fireEvent.click(elementCard('Rescue 1')); });
        expect(screen.queryAllByTestId('unit-clear')).toHaveLength(0);
        expect(elementCard('Rescue 1')).toHaveAttribute('aria-pressed', 'true');
    });
});
