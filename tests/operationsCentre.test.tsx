import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The Operations Centre (components/views/operations/centre/**)
// =============================================================================
//   - the lanes are placement by status and the viewer's clock, in the viewer's zone, 24-hour, the
//     zone named in the header; the viewer's own commitment is pinned;
//   - a PIN operation off the viewer's roster shows when it runs and NOTHING else — no name — until
//     the code; the code is entered through operation:join and the operation then opens;
//   - a failed read says "Couldn't read operations." and offers Retry; it is never "No operations yet.";
//   - every staff control is absent (not greyed) without its permission: New operation
//     (operations:create), a joint invite's Accept / Decline (operations:manage);
//   - at 390 the rail stacks under the lanes and a row is two lines (the container classes).

const h = vi.hoisted(() => {
    const state = {
        perms: new Set<string>(),
        tz: 'UTC' as string,
        ops: [] as unknown[],
        unavailable: false,
        loaded: true,
        templates: [] as unknown[],
        templatesRead: 'ok' as 'reading' | 'ok' | 'failed',
        templatesMeta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null } as unknown,
        refreshOperations: vi.fn(),
        readOperationNow: vi.fn(),
        joinOperation: vi.fn(),
        acceptOperationInvite: vi.fn(),
        declineOperationInvite: vi.fn(),
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        openTemplates: vi.fn(),
        getOperation: vi.fn(),
        getStateSubset: vi.fn(),
        addToast: vi.fn(),
        rpc: vi.fn(),
    };
    return Object.assign(state, {
        fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { get timezone() { return state.tz; }, dateFormat: 'iso_24h' } }),
    });
});

// Partners' operations in the rail: tests/partnerOperationsRail.test.tsx.
vi.mock('../components/views/alliances/operations/PartnerOperationsRail', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
// The module header reads the view gate (hooks/useJumpTo useViewGateContext), which reads Government's switch.
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshOperations: h.refreshOperations, isFetching: {}, rpcAction: h.rpc, orgMeta: { features: {} } }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operations: h.ops, operationsUnavailable: h.unavailable, operationsLoaded: h.loaded, operationTemplates: h.templates, operationTemplatesRead: h.templatesRead, operationTemplatesMeta: h.templatesMeta, readOperationNow: h.readOperationNow,
        joinOperation: h.joinOperation, acceptOperationInvite: h.acceptOperationInvite, declineOperationInvite: h.declineOperationInvite,
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, viewOperationDetails: h.viewOperationDetails }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: h.openTemplates }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({ default: { getOperation: (...a: unknown[]) => h.getOperation(...a), getStateSubset: (...a: unknown[]) => h.getStateSubset(...a) } }));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');
const { takeAwardsLanding } = await import('../components/views/operations/debrief/debriefClient');

const NOW = Date.parse('2026-09-15T17:50:00Z');
const iso = (s: string) => new Date(s).toISOString();
let n = 0;
const op = (p: Partial<HydratedOperation> & { name: string }): HydratedOperation => ({
    id: `0000${(++n).toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`, ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [{ label: 'MED-NET' }],
    viewer: { staff: false, deputy: false, onRoster: false },
    ...p,
} as HydratedOperation);

/** The stub as OperationsContext fills it out — plus a name that must never show (a stale merge). */
const stub = (p: Partial<HydratedOperation> = {}) => ({
    ...op({ name: 'OP NIGHTSHADE — the secret one', scheduledStart: iso('2026-09-15T22:00:00Z'), ...p }),
    withheld: 'code' as const, isSpecial: true, participants: [], seatSummary: undefined,
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view']);
    h.tz = 'UTC';
    h.ops = [];
    h.unavailable = false;
    h.loaded = true;
    h.templates = [];
    h.templatesMeta = { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null };
    for (const f of [h.refreshOperations, h.readOperationNow, h.joinOperation, h.acceptOperationInvite, h.declineOperationInvite, h.setActiveView, h.viewOperationDetails, h.openTemplates, h.getOperation, h.addToast, h.rpc]) f.mockReset();
    h.rpc.mockResolvedValue(null);
    h.refreshOperations.mockResolvedValue(undefined);
    // These describe the Lanes view: with nothing stored the Centre opens on the List, so the lanes are chosen.
    try { window.localStorage.setItem('myrsi.operations.centre.mode', 'lanes'); } catch { /* none */ }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the lanes', () => {
    it('places each operation by status and the viewer\'s day, names the zone, and times are 24-hour', () => {
        h.ops = [
            op({ name: 'OP LANTERN — Night SAR sweep', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 12, claimed: 9, mine: null } }),
            op({ name: 'OP GRIMHOLD — Pyro push', scheduledStart: iso('2026-09-17T19:00:00Z'), seatSummary: { total: 24, claimed: 18, mine: null } }),
            op({ name: 'OP SANDGLASS', status: OperationStatus.Planning, viewer: { staff: true, deputy: false, onRoster: true } }),
        ];
        render(<OperationsCentre />);
        // The zone rides the filter bar's count line on the lanes; the calendar keeps its own label.
        expect(within(screen.getByTestId('centre-toolbar')).getByText('Times in UTC')).toBeInTheDocument();
        const tonight = screen.getByTestId('lane-tonight');
        expect(within(tonight).getByText('OP LANTERN — Night SAR sweep')).toBeInTheDocument();
        expect(within(tonight).getAllByText('20:00').length).toBeGreaterThan(0);
        expect(within(tonight).getAllByText('T-2H 10M').length).toBeGreaterThan(0);
        expect(within(tonight).getAllByText('9 of 12 seats').length).toBeGreaterThan(0);
        expect(within(screen.getByTestId('lane-week')).getByText('OP GRIMHOLD — Pyro push')).toBeInTheDocument();
        expect(within(screen.getByTestId('lane-planning')).getByText('OP SANDGLASS')).toBeInTheDocument();
    });

    it('the same operation is Tonight for a viewer in London and This week for one in Tokyo', () => {
        vi.setSystemTime(Date.parse('2026-09-15T12:00:00Z'));
        h.ops = [op({ name: 'OP LATE', scheduledStart: iso('2026-09-15T22:30:00Z'), seatSummary: { total: 2, claimed: 0, mine: null } })];
        h.tz = 'Europe/London';
        render(<OperationsCentre />);
        expect(within(screen.getByTestId('lane-tonight')).getByText('OP LATE')).toBeInTheDocument();
        cleanup();
        h.tz = 'Asia/Tokyo';
        render(<OperationsCentre />);
        expect(screen.queryByTestId('lane-tonight')).toBeNull();
        expect(within(screen.getByTestId('lane-week')).getByText('OP LATE')).toBeInTheDocument();
        expect(within(screen.getByTestId('lane-week')).getAllByText('WED 07:30').length).toBeGreaterThan(0);
    });

    it('a start that passed with nobody going live stays a scheduled row in Tonight: nothing goes live by the clock', () => {
        h.ops = [op({ name: 'OP OVERDUE', scheduledStart: iso('2026-09-15T17:00:00Z'), seatSummary: { total: 3, claimed: 1, mine: null } })];
        render(<OperationsCentre />);
        expect(within(screen.getByTestId('lane-tonight')).getByText('OP OVERDUE')).toBeInTheDocument();
        expect(screen.queryByTestId('lane-live')).toBeNull();
        expect(screen.queryByTestId('pinned-live')).toBeNull();
    });

    // A row opens the operation on NO phase, so the shell follows the status (RUN while live, PLAN before,
    // DEBRIEF after) and a PLAN address never sticks past go-live.
    it('pins the viewer\'s live operation and enters it; the next one is pinned too', () => {
        const live = op({ name: 'OP THRESHER', status: OperationStatus.Active, activeStartTime: iso('2026-09-15T17:07:42Z'), seatSummary: { total: 14, claimed: 12, mine: { slotId: 1, label: 'Seat 1', element: 'Vanduul-Bait' } } });
        const next = op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 12, claimed: 9, mine: { slotId: 2, label: 'Scanner', element: 'Nightjar' } } });
        h.ops = [live, next];
        render(<OperationsCentre />);
        const pinned = screen.getByTestId('pinned-live');
        expect(pinned).toHaveTextContent('Live now · you\'re on it');
        expect(pinned).toHaveTextContent('Mission clock 00:42:18');
        expect(pinned).toHaveTextContent('Your seat: Vanduul-Bait · Seat 1');
        fireEvent.click(within(pinned).getByRole('button', { name: /Enter live op/ }));
        expect(h.viewOperationDetails.mock.lastCall).toEqual([live]);
        expect(screen.getByTestId('pinned-next')).toHaveTextContent('Next up for you · T-2H 10M');
        expect(screen.getByTestId('pinned-next')).toHaveTextContent('Your seat · Nightjar · Scanner');
        // The live one is pulled out of the lanes; the next one stays in its lane too.
        expect(screen.queryByTestId('lane-live')).toBeNull();
        expect(within(screen.getByTestId('lane-tonight')).getByText('OP LANTERN')).toBeInTheDocument();
    });

    it('a row answers in place (I\'m in, Maybe) with no seat needed; on the roster it says so and leads to the seats', async () => {
        // The rework: joining needs no seat, so a full seat count no longer closes the door.
        const open = op({ name: 'OP OPEN', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 2, mine: null }, myIntent: null });
        const maybe = op({ name: 'OP MAYBE', scheduledStart: iso('2026-09-15T21:15:00Z'), seatSummary: { total: 5, claimed: 2, mine: null }, myIntent: 'maybe' });
        const inNoSeat = op({ name: 'OP IN', scheduledStart: iso('2026-09-15T21:30:00Z'), seatSummary: { total: 5, claimed: 2, mine: null }, myIntent: 'in', viewer: { staff: false, deputy: false, onRoster: true } });
        const unread = op({ name: 'OP UNREAD', scheduledStart: iso('2026-09-15T22:30:00Z'), seatSummary: null });
        const closed = op({ name: 'OP CLOSED', status: OperationStatus.Concluded, activeEndTime: iso('2026-09-12T21:00:00Z'), debriefLocksAt: iso('2026-09-26T21:00:00Z') });
        h.ops = [open, maybe, inNoSeat, unread, closed];
        render(<OperationsCentre />);
        // OP IN is pinned as next up too: the row is the one in its lane.
        const rowOf = (name: string) => within(screen.getByTestId('centre-main')).getAllByText(name).map((el) => el.closest('[data-testid="lane-row"]')).find(Boolean) as HTMLElement;
        expect(screen.queryByText(/Claim a seat|Seats full/)).toBeNull();
        await act(async () => { fireEvent.click(within(rowOf('OP OPEN')).getByRole('button', { name: "I'm in" })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: open.id, intent: 'in' });
        // It settles on the one row, never the list.
        expect(h.readOperationNow).toHaveBeenCalledWith(open.id);
        expect(h.refreshOperations).not.toHaveBeenCalled();
        expect(within(rowOf('OP MAYBE')).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true');
        await act(async () => { fireEvent.click(within(rowOf('OP MAYBE')).getByRole('button', { name: 'Maybe' })); });
        expect(h.rpc).toHaveBeenLastCalledWith('operation:set_intent', { operationId: maybe.id, intent: 'maybe' });
        // On the roster without a seat: "You're in", and the press goes to Admin & Logistics, where the seats are.
        fireEvent.click(within(rowOf('OP IN')).getByRole('button', { name: "You're in, no seat yet" }));
        expect(h.viewOperationDetails.mock.lastCall).toEqual([inNoSeat, 'admin']);
        // An answer nobody could read offers no answer, only the way in; no seat count either.
        expect(within(rowOf('OP UNREAD')).queryByRole('button', { name: "I'm in" })).toBeNull();
        expect(within(rowOf('OP UNREAD')).queryByText(/seats/)).toBeNull();
        fireEvent.click(within(rowOf('OP UNREAD')).getByRole('button', { name: 'Open' }));
        expect(h.viewOperationDetails.mock.lastCall).toEqual([unread]);
        fireEvent.click(within(rowOf('OP CLOSED')).getByRole('button', { name: 'Debrief' }));
        expect(h.viewOperationDetails.mock.lastCall).toEqual([closed]);
    });

    // pressed, "You're in" from the press to the end.
    it('I\'m in reads You\'re in at once and through the read after the write; the row keeps its place, and the second tap opens nothing', async () => {
        const open = op({ name: 'OP OPEN', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 2, mine: null }, myIntent: null });
        h.ops = [open];
        let land!: () => void;
        const answered = new Promise<unknown>((res) => { land = () => res({ intent: 'in' }); });
        h.rpc.mockImplementationOnce(() => answered);
        const { rerender } = render(<OperationsCentre />);
        const row = () => screen.getByTestId('lane-row');
        const words = () => within(row()).getAllByRole('button').map((b) => b.textContent?.trim());
        fireEvent.click(within(row()).getByRole('button', { name: "I'm in" }));
        expect(words()).toContain("You're in");
        fireEvent.click(within(row()).getByRole('button', { name: "You're in, no seat yet" }));
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
        await act(async () => { land(); await Promise.resolve(); });
        expect(words()).toContain("You're in");
        // The read after the write; a later read of the list never finds the paint still standing over it.
        h.ops = [{ ...open, myIntent: 'in', viewer: { staff: false, deputy: false, onRoster: true } }];
        rerender(<OperationsCentre />);
        expect(words()).toContain("You're in");
        fireEvent.click(within(row()).getByRole('button', { name: "You're in, no seat yet" }));
        expect(h.viewOperationDetails).toHaveBeenCalledTimes(1);
        h.ops = [{ ...open, myIntent: 'maybe' }];
        rerender(<OperationsCentre />);
        expect(within(row()).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('two answers given close together: the second never goes back while the first\'s read lands', async () => {
        const a = op({ name: 'OP KESTREL', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 0, mine: null }, myIntent: null });
        const b = op({ name: 'OP HERON', scheduledStart: iso('2026-09-15T21:15:00Z'), seatSummary: { total: 2, claimed: 0, mine: null }, myIntent: null });
        h.ops = [a, b];
        const reads = new Map<string, () => void>();
        h.readOperationNow.mockImplementation((id: string) => new Promise<void>((res) => { reads.set(id, () => res()); }));
        const { rerender } = render(<OperationsCentre />);
        const row = (name: string) => within(screen.getByTestId('centre-main')).getAllByText(name).map((el) => el.closest('[data-testid="lane-row"]')).find(Boolean) as HTMLElement;
        const words = (name: string) => within(row(name)).getAllByRole('button').map((el) => el.textContent?.trim());
        await act(async () => { fireEvent.click(within(row('OP KESTREL')).getByRole('button', { name: "I'm in" })); });
        await act(async () => { fireEvent.click(within(row('OP HERON')).getByRole('button', { name: "I'm in" })); });
        // Both answered, both reads out. KESTREL's row lands: a new operations array, HERON's row as it was.
        const aIn = { ...a, myIntent: 'in' as const, viewer: { staff: false, deputy: false, onRoster: true } };
        h.ops = [aIn, b];
        await act(async () => { rerender(<OperationsCentre />); reads.get(a.id)!(); await Promise.resolve(); });
        expect(words('OP KESTREL')).toContain("You're in");
        expect(words('OP HERON')).toContain("You're in");
        expect(words('OP HERON')).not.toContain("I'm in");
        h.ops = [aIn, { ...b, myIntent: 'in' as const, viewer: { staff: false, deputy: false, onRoster: true } }];
        await act(async () => { rerender(<OperationsCentre />); reads.get(b.id)!(); await Promise.resolve(); });
        expect(words('OP HERON')).toContain("You're in");
        // And it is the row's own now: the next read of it is what shows.
        h.ops = [aIn, { ...b, myIntent: 'maybe' as const }];
        rerender(<OperationsCentre />);
        expect(within(row('OP HERON')).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('two taps on Maybe send one answer', async () => {
        const open = op({ name: 'OP OPEN', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 0, mine: null }, myIntent: null });
        h.ops = [open];
        render(<OperationsCentre />);
        const maybe = () => within(screen.getByTestId('lane-row')).getByRole('button', { name: 'Maybe' });
        fireEvent.click(maybe());
        expect(maybe()).toHaveAttribute('aria-pressed', 'true');
        await act(async () => { fireEvent.click(maybe()); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('a refused answer is said in words above the lanes, and can be put away', async () => {
        const open = op({ name: 'OP OPEN — Night run', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 0, mine: null }, myIntent: null });
        h.ops = [open];
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('There is no room left on this operation.'), { status: 409 }));
        render(<OperationsCentre />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: "I'm in" })); });
        expect(screen.getByTestId('centre-refusal')).toHaveTextContent('OP OPEN: There is no room left on this operation.');
        expect(screen.getByRole('button', { name: "I'm in" })).toBeInTheDocument();
        fireEvent.click(within(screen.getByTestId('centre-refusal')).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByTestId('centre-refusal')).toBeNull();
    });

    it('A refusal naming a classified operation carries its mark on the name; an open one\'s does not', async () => {
        const shade = op({ name: 'OP SHADE — Night run', clearanceLevel: 2, scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 0, mine: null }, myIntent: null });
        h.ops = [shade];
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('There is no room left on this operation.'), { status: 409 }));
        render(<OperationsCentre />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: "I'm in" })); });
        const refusal = screen.getByTestId('centre-refusal');
        expect(refusal).toHaveTextContent('OP SHADE: There is no room left on this operation.');
        expect(within(refusal).getByText('OP SHADE')).toHaveAttribute('data-capture', 'classified');
    });
});

describe('a PIN operation off the roster', () => {
    it('shows when it runs and its kind, never its name — on the row, in the month and in the rail', () => {
        h.ops = [stub()];
        render(<OperationsCentre />);
        const row = screen.getByText('Classified · code required').closest('[data-testid="lane-row"]') as HTMLElement;
        expect(row).toHaveAttribute('data-withheld', 'code');
        expect(row).toHaveTextContent('22:00');
        expect(row).toHaveTextContent('PVE');
        expect(screen.queryByText(/NIGHTSHADE/)).toBeNull();
        expect(screen.getByTestId('centre-rail')).not.toHaveTextContent(/NIGHTSHADE/);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        expect(screen.getByTestId('month-view')).toHaveTextContent('Classified');
        expect(screen.queryByText(/NIGHTSHADE/)).toBeNull();
    });

    it('the code is entered through operation:join; a wrong one is the server\'s sentence, a right one opens the operation', async () => {
        const s = stub();
        h.ops = [s];
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('button', { name: /Enter the code/ }));
        const dialog = await screen.findByRole('dialog');
        const wrong = Object.assign(new Error('That code is not right. (ref: r1)'), { code: 'OP_JOIN_CODE', body: { message: 'That code is not right.' } });
        h.joinOperation.mockRejectedValueOnce(wrong);
        fireEvent.change(within(dialog).getByLabelText(/Code/), { target: { value: '1111' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Open it' })); });
        expect(h.joinOperation).toHaveBeenCalledWith(s.id, '1111');
        expect(within(dialog).getByRole('alert')).toHaveTextContent('That code is not right.');
        expect(within(dialog).getByRole('alert')).not.toHaveTextContent('ref:');
        expect(h.viewOperationDetails).not.toHaveBeenCalled();

        const full = op({ name: 'OP NIGHTSHADE', id: s.id, status: OperationStatus.Scheduled });
        h.joinOperation.mockResolvedValueOnce(undefined);
        h.getOperation.mockResolvedValueOnce(full);
        fireEvent.change(within(dialog).getByLabelText(/Code/), { target: { value: '4242' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Open it' })); });
        expect(h.joinOperation).toHaveBeenLastCalledWith(s.id, '4242');
        expect(h.getOperation).toHaveBeenCalledWith(s.id);
        expect(h.viewOperationDetails.mock.lastCall).toEqual([full]);
    });

    it('arriving on a stub (an address, a notice) opens its code dialog, and closing it lands on the centre', async () => {
        const s = stub();
        h.ops = [];
        render(<OperationsCentre codeFor={s as HydratedOperation} />);
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(h.setActiveView).toHaveBeenCalledWith('operations');
    });
});

describe('honest states', () => {
    it('a failed read is "Couldn\'t read operations." with Retry, never "No operations yet."', async () => {
        h.unavailable = true;
        render(<OperationsCentre />);
        expect(screen.getByTestId('centre-failed')).toHaveTextContent('Couldn\'t read operations.');
        expect(screen.queryByText('No operations yet.')).toBeNull();
        expect(screen.queryByTestId('centre-rail')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOperations).toHaveBeenCalled();
    });

    it('an empty board is said only once the read came back', async () => {
        let land: () => void = () => undefined;
        h.loaded = false;
        h.refreshOperations.mockReturnValueOnce(new Promise<void>((r) => { land = () => { h.loaded = true; r(); }; }));
        render(<OperationsCentre />);
        expect(screen.getByTestId('centre-loading')).toBeInTheDocument();
        expect(screen.queryByText('No operations yet.')).toBeNull();
        await act(async () => { land(); await Promise.resolve(); });
        expect(screen.getByTestId('centre-empty')).toHaveTextContent('No operations yet.');
        // Signature touch 06: the kit empty with its drawing; New operation only for who may plan one.
        expect(screen.getByTestId('centre-empty').querySelector('[data-empty-drawing="radar"]')).not.toBeNull();
        expect(within(screen.getByTestId('centre-empty')).queryByRole('button', { name: 'New operation' })).toBeNull();
    });

    it('review: a first read that failed on the way (the refresh settles, nothing lands) is "Couldn\'t read operations.", never an empty board', async () => {
        // fetchDataSubset logs and swallows a failed request, so refreshOperations resolves either way: only a
        // LANDED list (operationsLoaded) may be "No operations yet."
        h.loaded = false;
        render(<OperationsCentre />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getByTestId('centre-failed')).toHaveTextContent('Couldn\'t read operations.');
        expect(screen.queryByText('No operations yet.')).toBeNull();
        expect(screen.queryByTestId('centre-rail')).toBeNull();
        // Retry lands the list this time: now the empty board may say so.
        h.refreshOperations.mockImplementationOnce(async () => { h.loaded = true; });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOperations).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('centre-empty')).toHaveTextContent('No operations yet.');
    });
});

describe('staff controls are absent, not greyed, without their permission', () => {
    const invite = () => op({ name: 'OP BLACKWATER', organizationId: 'org-2', isJoint: true, scheduledStart: iso('2026-09-17T19:00:00Z'), alliedOrgs: [{ id: 1, operationId: 'x', organizationId: 'org-1', accepted: false, invitedAt: iso('2026-09-14T10:00:00Z') }] });

    it('New operation needs operations:create', () => {
        h.ops = [op({ name: 'OP A', scheduledStart: iso('2026-09-15T20:00:00Z') })];
        render(<OperationsCentre />);
        expect(screen.queryByRole('button', { name: /New operation/ })).toBeNull();
        cleanup();
        h.perms.add('operations:create');
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('button', { name: /New operation/ }));
        expect(h.setActiveView).toHaveBeenCalledWith('operation-new');
    });

    it('a draft card and "Start from a template" — the latter only with operations:create', () => {
        h.ops = [op({ name: 'OP DRAFT', status: OperationStatus.Planning, description: 'x', commsPlan: [], seatSummary: { total: 4, claimed: 0, mine: null }, viewer: { staff: true, deputy: false, onRoster: true } })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('draft-card')).toHaveTextContent('Draft · 50% complete');
        expect(screen.getByTestId('draft-card')).toHaveTextContent('Missing: Start time · Comms net');
        expect(screen.queryByText('Start from a template')).toBeNull();
        cleanup();
        h.perms.add('operations:create');
        render(<OperationsCentre />);
        expect(screen.getByText('Start from a template')).toBeInTheDocument();
        expect(screen.getByText('0 saved')).toBeInTheDocument();
        // Templates not read are not "0 saved".
        for (const read of ['reading', 'failed'] as const) {
            cleanup();
            h.templatesRead = read;
            render(<OperationsCentre />);
            expect(screen.getByText('Start from a template')).toBeInTheDocument();
            expect(screen.queryByText(/ saved$/)).toBeNull();
        }
        h.templatesRead = 'ok';
        // A full window of templates is "100+ saved", never a count of all of them.
        cleanup();
        h.templates = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: `T${i}`, payload: { phases: [] } }));
        h.templatesMeta = { cap: 100, returned: 100, saturated: true, oldestIncludedAt: null };
        render(<OperationsCentre />);
        expect(screen.getByText('100+ saved')).toBeInTheDocument();
        h.templates = [];
        h.templatesMeta = { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null };
    });
});

describe('AWARDS PENDING: the award permission decides, and REVIEW NOMINATIONS lands on the panel', () => {
    const OP_ID = 'aaaaaaaa-0000-4000-8000-000000000000';
    const pending = { rows: [{ operationId: OP_ID, name: 'THRESHER', nominations: 2, locksAt: iso('2026-09-20T00:00:00Z'), closedAt: iso('2026-09-11T00:00:00Z') }], more: false };
    const opened = async () => {
        render(<OperationsCentre />);
        return within(await screen.findByTestId('awards-pending')).findByRole('button', { name: /Review nominations/ });
    };
    beforeEach(() => {
        h.getStateSubset.mockReset();
        h.getStateSubset.mockResolvedValue(pending);
        h.perms = new Set(['operations:view', 'admin:award:commendation']);
    });

    it('without the permission there is no card and no read', async () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        render(<OperationsCentre />);
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByTestId('centre-rail')).toBeInTheDocument();
        expect(screen.queryByTestId('awards-pending')).toBeNull();
        expect(h.getStateSubset).not.toHaveBeenCalled();
    });

    it('opens that operation on the debrief tab, at its awards', async () => {
        const listed = op({ id: OP_ID, name: 'THRESHER', status: OperationStatus.Concluded, activeEndTime: iso('2026-09-11T00:00:00Z') });
        h.ops = [listed];
        fireEvent.click(await opened());
        await act(async () => { await Promise.resolve(); });
        expect(h.viewOperationDetails).toHaveBeenCalledWith(listed, 'debrief');
        expect(takeAwardsLanding(OP_ID)).toBe(true);
    });

    it('an operation outside the list is read by id; one that cannot be read says so and opens nothing', async () => {
        const row = op({ id: OP_ID, name: 'THRESHER', status: OperationStatus.Concluded });
        h.getOperation.mockResolvedValueOnce(row);
        fireEvent.click(await opened());
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(h.viewOperationDetails).toHaveBeenCalledWith(row, 'debrief');
        cleanup();
        h.viewOperationDetails.mockClear();
        h.getOperation.mockResolvedValueOnce(null);
        fireEvent.click(await opened());
        expect(await screen.findByText('That operation could not be opened.')).toBeInTheDocument();
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
    });
});

describe('the 390 layout', () => {
    it('the rail follows the lanes in reading order and goes beside them only from a 62rem view', () => {
        h.ops = [op({ name: 'OP A', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 3, claimed: 1, mine: null } })];
        render(<OperationsCentre />);
        const main = screen.getByTestId('centre-main');
        const rail = screen.getByTestId('centre-rail');
        expect(main.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const railBox = rail.parentElement as HTMLElement;
        expect(railBox.className).toContain('@min-[62rem]:w-[300px]');
        expect(railBox.className).not.toMatch(/(^|\s)w-\[/);
        // The scroll area is the container the rail asks; the lanes column is the one a row asks.
        expect(main.parentElement?.parentElement?.className).toContain('@container');
        expect(main.className).toContain('@container');
    });

    it('a row is two lines on a narrow column: the name and the action, then the time, the countdown and the seats', () => {
        h.ops = [op({ name: 'OP A', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 3, claimed: 1, mine: null }, myIntent: null })];
        render(<OperationsCentre />);
        const row = screen.getByTestId('lane-row');
        expect(row.className).toContain('@max-[40rem]:h-auto');
        const phoneLine = Array.from(row.querySelectorAll('div')).find((d) => d.className.includes('@max-[40rem]:flex')) as HTMLElement;
        expect(phoneLine).toBeTruthy();
        expect(phoneLine).toHaveTextContent('20:00');
        expect(phoneLine).toHaveTextContent('T-2H 10M');
        expect(phoneLine).toHaveTextContent('1 of 3 seats');
        // The call to action stays on the first line at every width.
        expect(within(row).getByRole('group', { name: 'Your answer for OP A' }).className).not.toContain('@max-[40rem]:hidden');
    });
});

describe('the row\'s names (centreModel)', () => {
    it('an advisory tag carries the short name, a month cell the head', async () => {
        const { shortOpName, headOpName, rowCta } = await import('../components/views/operations/centre/centreModel');
        expect(shortOpName('OP KESTREL — Convoy screen, Hurston')).toBe('KESTREL');
        expect(headOpName('OP KESTREL — Convoy screen, Hurston')).toBe('OP KESTREL');
        expect(headOpName('Night drill')).toBe('Night drill');
        expect(rowCta(stub() as HydratedOperation, 'tonight')).toEqual({ kind: 'code' });
    });
});

// -----------------------------------------------------------------------------
// Review: a joint invite not yet accepted, honest counts, the month's bar.
// -----------------------------------------------------------------------------
describe('review — a joint invite the org has not accepted is the rail\'s, never the board\'s', () => {
    // Hosted by org-2; org-1 (the viewer's) is invited and has not answered. Until it accepts, the host
    // refuses org-1's members every read and write of it (verifyOperationAccess: host or ACCEPTED ally).
    const pending = () => op({
        name: 'OP BLACKWATER — Vanduul screen', organizationId: 'org-2', isJoint: true,
        scheduledStart: iso('2026-09-17T19:00:00Z'), scheduledEnd: iso('2026-09-17T21:00:00Z'),
        alliedOrgs: [{ id: 2, operationId: 'y', organizationId: 'org-1', accepted: false, invitedAt: iso('2026-09-14T10:00:00Z') }],
        seatSummary: { total: 12, claimed: 2, mine: null },
    });
    const own = () => op({
        name: 'OP GRIMHOLD — Pyro push', scheduledStart: iso('2026-09-17T19:00:00Z'), scheduledEnd: iso('2026-09-17T22:00:00Z'),
        seatSummary: { total: 24, claimed: 18, mine: null },
    });

    it('a member sees it nowhere: no lane row, no claim, no overlap tag, not in Seats still to fill, not in the month', () => {
        h.ops = [pending(), own()];
        render(<OperationsCentre />);
        const main = screen.getByTestId('centre-main');
        expect(main).not.toHaveTextContent(/BLACKWATER/);
        expect(within(main).getAllByTestId('lane-row')).toHaveLength(1);
        expect(screen.getByTestId('centre-rail')).not.toHaveTextContent(/BLACKWATER/);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        expect(screen.getByTestId('month-view')).not.toHaveTextContent(/BLACKWATER/);
        expect(screen.queryByTestId('month-invite')).toBeNull();
    });

    // A PIN operation's pending invite reaches its managers as the stub and the marker, with no org and no name.
    const invitedPin = () => ({ ...stub({ organizationId: undefined, scheduledStart: iso('2026-09-17T19:00:00Z') }), invitation: 'pending' as const }) as HydratedOperation;

    it('A PIN stub without the marker is no invitation: no card, its board row as before', () => {
        h.perms.add('operations:manage');
        h.ops = [stub({ organizationId: undefined }), own()];
        render(<OperationsCentre />);
        expect(screen.queryByTestId('joint-invite')).toBeNull();
        expect(screen.queryByText('Invitation')).toBeNull();
    });

    it('once the org accepts, it is an ordinary row', () => {
        const accepted = { ...pending(), myIntent: null, alliedOrgs: [{ id: 2, operationId: 'y', organizationId: 'org-1', accepted: true, invitedAt: iso('2026-09-14T10:00:00Z') }] } as HydratedOperation;
        h.ops = [accepted];
        render(<OperationsCentre />);
        const row = within(screen.getByTestId('lane-week')).getByText('OP BLACKWATER — Vanduul screen').closest('[data-testid="lane-row"]') as HTMLElement;
        expect(within(row).getByRole('button', { name: "I'm in" })).toBeInTheDocument();
    });
});

describe('Next up says LATE on an operation whose start passed', () => {
    it('the countdown reads LATE in the risk tone; one still ahead says only its countdown', () => {
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-15T17:20:00Z'), seatSummary: { total: 12, claimed: 9, mine: { slotId: 2, label: 'Scanner', element: 'Nightjar' } } })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('pinned-next')).toHaveTextContent('Next up for you · LATE · T+30M');
        expect(screen.getByTestId('pinned-next-late')).toHaveClass('text-risk');
        cleanup();
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 12, claimed: 9, mine: { slotId: 2, label: 'Scanner', element: 'Nightjar' } } })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('pinned-next')).toHaveTextContent('Next up for you · T-2H 10M');
        expect(screen.queryByTestId('pinned-next-late')).toBeNull();
    });
});

describe('review — the pinned cards never say "no seat" for seats nobody could read', () => {
    it('unreadable seats: the live card says nothing about the seat, the next-up card offers no claim', () => {
        h.ops = [
            op({ name: 'OP THRESHER', status: OperationStatus.Active, activeStartTime: iso('2026-09-15T17:07:42Z'), seatSummary: null, viewer: { staff: false, deputy: false, onRoster: true } }),
            op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: null, viewer: { staff: false, deputy: false, onRoster: true } }),
        ];
        render(<OperationsCentre />);
        const live = screen.getByTestId('pinned-live');
        expect(live).not.toHaveTextContent(/no seat/i);
        expect(live).toHaveTextContent('Net MED-NET');
        const next = screen.getByTestId('pinned-next');
        expect(next).not.toHaveTextContent(/no seat/i);
        expect(within(next).queryByRole('button', { name: /claim/i })).toBeNull();
        expect(within(next).getByRole('button', { name: 'Read the brief' })).toBeInTheDocument();
        cleanup();
        // Read, and the viewer truly has none: then it is said, and the claim is offered.
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 4, claimed: 1, mine: null }, viewer: { staff: false, deputy: false, onRoster: true } })];
        render(<OperationsCentre />);
        // A seat is optional: said plainly, and the press goes to Admin & Logistics, where the seats are.
        fireEvent.click(within(screen.getByTestId('pinned-next')).getByRole('button', { name: /No seat yet · take one/ }));
        expect(h.viewOperationDetails.mock.lastCall?.[1]).toBe('admin');
    });
});

describe('review — honest counts in the rail', () => {
    it('seat counts nobody could read are said, never "Every scheduled seat is taken."', () => {
        h.ops = [op({ name: 'OP UNREAD', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: null })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('seats-to-fill-none')).toHaveTextContent('The seat counts could not be read.');
        cleanup();
        h.ops = [op({ name: 'OP FULL', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 2, claimed: 2, mine: null } })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('seats-to-fill-none')).toHaveTextContent('Every scheduled seat is taken.');
        cleanup();
        h.ops = [op({ name: 'OP BARE', scheduledStart: iso('2026-09-15T21:00:00Z'), seatSummary: { total: 0, claimed: 0, mine: null } })];
        render(<OperationsCentre />);
        expect(screen.getByTestId('seats-to-fill-none')).toHaveTextContent('No scheduled seats yet.');
    });
});

describe('review — the month (1j): its navigation sits in the view\'s bar, its words', () => {
    it('in Month the bar carries the month\'s navigation instead of the search and templates (the search would filter nothing there)', () => {
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-15T20:00:00Z'), seatSummary: { total: 3, claimed: 1, mine: null } })];
        const { container } = render(<OperationsCentre />);
        // The module header carries the page's actions (Templates, New operation); the view's own controls are the
        // toolbar under it.
        const header = container.querySelector('header') as HTMLElement;
        const bar = screen.getByTestId('centre-toolbar');
        expect(within(header).getByRole('button', { name: 'Templates' })).toBeInTheDocument();
        // The templates are a page of the module, never a dialog over it.
        fireEvent.click(within(header).getByRole('button', { name: 'Templates' }));
        expect(h.setActiveView).toHaveBeenCalledWith('operation-templates');
        expect(within(bar).getByRole('searchbox')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        expect(within(bar).getByTestId('calendar-nav')).toHaveTextContent('September 2026');
        expect(within(bar).queryByRole('searchbox')).toBeNull();
        expect(within(header).queryByRole('button', { name: 'Templates' })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Next month' }));
        expect(within(bar).getByTestId('calendar-nav')).toHaveTextContent('October 2026');
        expect(screen.getByRole('grid', { name: 'October 2026' })).toBeInTheDocument();
        fireEvent.click(within(bar).getByRole('button', { name: 'Today' }));
        expect(screen.getByRole('grid', { name: 'September 2026' })).toBeInTheDocument();
    });

    it('a closed operation the viewer held a seat on reads "Flew" (the debrief\'s word), not "Your seat"', () => {
        h.ops = [op({ name: 'OP MERIDIAN — Courier escort', status: OperationStatus.Concluded, scheduledStart: iso('2026-09-11T19:00:00Z'), activeEndTime: iso('2026-09-11T21:00:00Z'), debriefLocksAt: iso('2026-09-25T21:00:00Z'), seatSummary: { total: 8, claimed: 8, mine: { slotId: 3, label: 'Turret', element: 'Lifeline' } } })];
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        expect(screen.getAllByTestId('month-op')[0]).toHaveTextContent('Flew · 19:00');
    });
});

// ── The lanes on the kit filter bar and page footer ────────────────────────────────
describe('the lanes on the kit filter bar and page footer', () => {
    const at = (day: number, hour: number) => iso(`2026-09-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`);
    const bar = () => screen.getByRole('search', { name: 'Filter operations' });
    const rowsIn = (lane: string) => within(screen.getByTestId(`lane-${lane}`)).getAllByTestId('lane-row');

    it('the search first, the lanes as a counted quick row (only lanes that hold anything), the Lanes and Calendar switch in the bar', () => {
        h.ops = [
            ...[20, 21, 22].map((hr, i) => op({ name: `OP TONIGHT ${i}`, scheduledStart: at(15, hr) })),
            ...[16, 17, 18].map((d, i) => op({ name: `OP WEEK ${i}`, scheduledStart: at(d, 19) })),
            ...[25, 28].map((d, i) => op({ name: `OP LATER ${i}`, scheduledStart: at(d, 19) })),
        ];
        render(<OperationsCentre />);
        const search = within(bar());
        expect(search.getByRole('searchbox', { name: 'Search operations' })).toBeInTheDocument();
        expect(search.getByRole('button', { name: 'All 8' })).toHaveAttribute('aria-pressed', 'true');
        expect(search.getByRole('button', { name: 'Tonight 3' })).toBeInTheDocument();
        expect(search.queryByRole('button', { name: /^Live now/ })).toBeNull();
        expect(search.getByRole('radio', { name: /Calendar/ })).toBeInTheDocument();
        fireEvent.click(search.getByRole('button', { name: 'This week 3' }));
        expect(screen.queryByTestId('lane-tonight')).toBeNull();
        expect(rowsIn('week')).toHaveLength(3);
        expect(bar()).toHaveTextContent('3 of 8');
        fireEvent.click(within(bar()).getAllByRole('button', { name: 'Clear all' })[0]);
        expect(rowsIn('tonight')).toHaveLength(3);
    });

    it('a short board draws no quick row; the search still stands first', () => {
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: at(15, 20) })];
        render(<OperationsCentre />);
        expect(within(bar()).getByRole('searchbox', { name: 'Search operations' })).toBeInTheDocument();
        expect(within(bar()).queryByRole('button', { name: /^All/ })).toBeNull();
    });

    it('25 a page across the lanes: a lane that runs on says "continued", the pinned card leads page 1 only', () => {
        const live = op({ name: 'OP THRESHER', status: OperationStatus.Active, activeStartTime: at(15, 17), seatSummary: { total: 4, claimed: 2, mine: { slotId: 1, label: 'Seat 1', element: 'Wing' } } });
        h.ops = [live, ...Array.from({ length: 30 }, (_, i) => op({ name: `OP WEEK ${String(i).padStart(2, '0')}`, scheduledStart: at(16 + (i % 5), 10 + Math.floor(i / 5)) }))];
        render(<OperationsCentre />);
        expect(screen.getByTestId('pinned-live')).toBeInTheDocument();
        expect(rowsIn('week')).toHaveLength(25);
        const pager = screen.getByRole('navigation', { name: 'Operations pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('31 operations');
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        expect(screen.queryByTestId('pinned-live')).toBeNull();
        expect(rowsIn('week')).toHaveLength(5);
        expect(screen.getByTestId('lane-week')).toHaveTextContent(/continued · 30 ops/i);
    });

    it('Still planning and Recently closed are on page 1 whole, however long the week: the Pager pages This week and Later', () => {
        const draft = op({ name: 'OP DRAFT', status: OperationStatus.Planning, viewer: { staff: true, deputy: false, onRoster: true } });
        const closed = op({ name: 'OP CLOSED', status: OperationStatus.Concluded, activeEndTime: at(12, 21), debriefLocksAt: at(26, 21) });
        h.ops = [draft, closed, ...Array.from({ length: 30 }, (_, i) => op({ name: `OP WEEK ${String(i).padStart(2, '0')}`, scheduledStart: at(16 + (i % 5), 10 + Math.floor(i / 5)) }))];
        render(<OperationsCentre />);
        expect(rowsIn('week')).toHaveLength(25);
        expect(screen.getByTestId('lane-planning')).toHaveTextContent('OP DRAFT');
        expect(screen.getByTestId('lane-closed')).toHaveTextContent('OP CLOSED');
        const pager = screen.getByRole('navigation', { name: 'Operations pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('32 operations');
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        expect(rowsIn('week')).toHaveLength(5);
        expect(screen.queryByTestId('lane-planning')).toBeNull();
        expect(screen.queryByTestId('lane-closed')).toBeNull();
    });

    it('the zone and the Lanes and Calendar switch close the search\'s line (from md); the lanes have the next line', () => {
        h.ops = Array.from({ length: 8 }, (_, i) => op({ name: `OP WEEK ${i}`, scheduledStart: at(16 + (i % 3), 10 + i) }));
        render(<OperationsCentre />);
        const view = bar().querySelector('[data-filter-view]') as HTMLElement;
        const firstPill = within(bar()).getByRole('button', { name: /^All 8$/ });
        expect(within(view).getByRole('radio', { name: /Calendar/ })).toBeInTheDocument();
        // In the bar's order: the search, the switch, then the lanes.
        expect(within(bar()).getByRole('searchbox').compareDocumentPosition(view) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(view.compareDocumentPosition(firstPill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(bar()).toHaveTextContent('Times in UTC');
    });

    it('a re-read that failed keeps the old list behind "Couldn\'t read operations." and counts no lanes', () => {
        h.ops = Array.from({ length: 8 }, (_, i) => op({ name: `OP WEEK ${i}`, scheduledStart: at(16 + (i % 3), 10 + i) }));
        h.unavailable = true;
        render(<OperationsCentre />);
        expect(screen.getByTestId('centre-failed')).toBeInTheDocument();
        expect(within(bar()).queryByRole('button', { name: /^All/ })).toBeNull();
        expect(bar()).not.toHaveTextContent(/\d+ of \d+/);
        expect(within(bar()).getByRole('searchbox', { name: 'Search operations' })).toBeInTheDocument();
    });

    it('a PIN stub is counted in its lane but never found by a search', async () => {
        h.ops = [stub(), ...Array.from({ length: 7 }, (_, i) => op({ name: `OP OPEN ${i}`, scheduledStart: at(16, 10 + i) }))];
        render(<OperationsCentre />);
        expect(within(bar()).getByRole('button', { name: 'Tonight 1' })).toBeInTheDocument();
        fireEvent.change(within(bar()).getByRole('searchbox', { name: 'Search operations' }), { target: { value: 'nightshade' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        expect(screen.queryByTestId('lane-tonight')).toBeNull();
        expect(screen.getByTestId('centre-no-match')).toHaveTextContent('Nothing matches');
        expect(document.body).not.toHaveTextContent('OP NIGHTSHADE');
    });
});

// ── Add to calendar on the popover, and the Flew cell's count on the month ──────────────────────────
describe('the calendar:', () => {
    const FLEW = { status: OperationStatus.Concluded, scheduledStart: iso('2026-09-11T19:00:00Z'), activeEndTime: iso('2026-09-11T21:00:00Z'), seatSummary: { total: 2, claimed: 1, mine: { slotId: 3, label: 'Seat 1', element: 'Nightjar' } } };

    it("the month's Flew cell gains the viewer's own count, from their own read", async () => {
        const flew = op({ name: 'OP RAVENHOLD', ...FLEW } as never);
        h.ops = [flew];
        h.getStateSubset.mockImplementation(async (s: string) => (s === 'ops_my_commends' ? { rows: [{ operationId: flew.id, commends: 3 }] } : null));
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getAllByTestId('month-op')[0]).toHaveTextContent('Flew · 3 commends');
    });

    it('a failed read says so on the cell, never 0', async () => {
        h.ops = [op({ name: 'OP RAVENHOLD', ...FLEW } as never)];
        h.getStateSubset.mockImplementation(async (s: string) => { if (s === 'ops_my_commends') throw new Error('no'); return null; });
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getAllByTestId('month-op')[0]).toHaveTextContent('Flew · Commends unavailable');
    });

    it('a month with nothing flown does not ask', async () => {
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-20T19:00:00Z') })];
        h.getStateSubset.mockReset();
        h.getStateSubset.mockResolvedValue(null);
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        await act(async () => { await Promise.resolve(); });
        expect(h.getStateSubset.mock.calls.filter(([s]) => s === 'ops_my_commends')).toEqual([]);
    });

    it('the popover offers Add to calendar for a scheduled operation, and a withheld stub offers none', async () => {
        h.perms = new Set(['operations:view', 'operations:manage']);
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: iso('2026-09-20T19:00:00Z'), viewer: { staff: true, deputy: false, onRoster: false } })];
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        fireEvent.click(screen.getAllByTestId('month-op')[0]);
        expect(await screen.findByTestId('cal-add-to-calendar')).toHaveTextContent('Add to calendar');
        cleanup();
        h.ops = [stub({ scheduledStart: iso('2026-09-20T19:00:00Z') })];
        render(<OperationsCentre />);
        fireEvent.click(screen.getByRole('radio', { name: /Calendar/ }));
        expect(screen.queryByTestId('cal-add-to-calendar')).toBeNull();
    });
});
