import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The seat board (components/views/operations/seats/SeatBoard.tsx)
// =============================================================================
//   - a member claims an open seat (operation:claim_seat), moves to another (the same call: the
//     database moves them), or leaves their own (operation:release_seat, after a confirm that says
//     what leaving means);
//   - a full seat offers no claim; a refusal is the server's sentence ("That seat was just taken.");
//   - the commander (staff, or a RUN deputy) seats someone (operation:assign_slot) or unseats them
//     (operation:remove_slot_assignment); a member sees none of that, and nobody but the staff, in
//     PLAN, before go-live, builds the elements — every control absent, never greyed;
//   - the fill panel names the hole that matters and who is in without a seat.

const h = vi.hoisted(() => ({
    me: 5,
    org: 'org-1',
    perms: new Set<string>(['operations:view']),
    features: {} as Record<string, { enabled?: boolean }>,
    rpc: vi.fn(),
    claimSeat: vi.fn(),
    releaseSeat: vi.fn(),
    assignSeat: vi.fn(),
    unassignSeat: vi.fn(),
    bringHull: vi.fn(),
    withdrawHull: vi.fn(),
    confirm: vi.fn(),
    ships: [] as unknown[],
    reads: [] as string[],
    hangar: null as unknown,
    // The fill panel's sortie read (straight to the service, so it never shares the write mock above).
    serviceRpc: vi.fn(),
    certifications: [] as Array<{ id: number; name: string }>,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.me, name: 'Me', organizationId: h.org }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features }, ensureFleetLoaded: async () => undefined, certifications: h.certifications }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        claimSeat: h.claimSeat, releaseSeat: h.releaseSeat, assignSeat: h.assignSeat, unassignSeat: h.unassignSeat,
        bringHull: h.bringHull, withdrawHull: h.withdrawHull,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [{ id: 40, name: 'Gideon Tal' }] }) }));
vi.mock('../contexts/FleetContext', () => ({ useFleet: () => ({ userShips: h.ships }) }));
// Bring a hull reads the viewer's own hangar (fleet_hangar) when its menu opens, never the org's fleet.
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (h.hangar === null) throw new Error('no');
            return h.hangar;
        },
        rpc: (action: string, payload: unknown) => h.serviceRpc(action, payload),
    },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));

const { default: SeatBoard } = await import('../components/views/operations/seats/SeatBoard');
const { seatBoardModel } = await import('../components/views/operations/seats/seatModel');

const iso = (s: string) => new Date(s).toISOString();
const person = (id: number, name: string) => ({ userId: id, user: { id, name, avatarUrl: '' }, timeJoined: iso('2026-09-14T10:00:00Z'), isReady: false });
const slot = (id: number, label: string, extra: Record<string, unknown> = {}) => ({ id, operationId: 'op-1', label, capacity: 1, sortOrder: id, assignments: [] as unknown[], createdAt: iso('2026-09-10T10:00:00Z'), ...extra });
const held = (slotId: number, userId: number) => ({ id: slotId * 100 + userId, operationId: 'op-1', slotId, userId, status: 'assigned', createdAt: iso('2026-09-14T10:00:00Z') });

function operation(over: Partial<HydratedOperation> = {}, seated: Record<number, number> = { 21: 36, 23: 8, 31: 9 }): HydratedOperation {
    const slots = [
        slot(2, 'Vanduul-Bait', { hull: { userShipId: 2, name: 'Vanduul-Bait', model: 'Cutlass Black', ownerId: 9, held: true } }),
        slot(21, 'Seat 1', { parentSlotId: 2, seatRole: 'Pilot' }),
        slot(22, 'Seat 2', { parentSlotId: 2, seatRole: 'Turret' }),
        slot(23, 'Seat 3', { parentSlotId: 2, seatRole: 'Turret' }),
        slot(3, 'Nightjar'),
        slot(31, 'Seat 1', { parentSlotId: 3, seatRole: 'Pilot' }),
        slot(32, 'Seat 2', { parentSlotId: 3, seatRole: 'Scanner' }),
        slot(33, 'Seat 3', { parentSlotId: 3, seatRole: 'Turret' }),
        slot(34, 'Seat 4', { parentSlotId: 3, seatRole: 'Engineer' }),
    ].map((s) => ({ ...s, assignments: seated[s.id] ? [held(s.id, seated[s.id])] : [] }));
    return {
        id: 'op-1', name: 'OP LANTERN', ownerId: 7, owner: { id: 7, name: 'Rhea' }, organizationId: 'org-1', status: OperationStatus.Scheduled,
        type: OperationType.NonCombat, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0, payoutMode: 'equal',
        createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0, isTraining: false,
        limitingMarkers: [], log: [], isJoint: false, commsPlan: [],
        participants: [person(36, 'Gideon Tal'), person(8, 'Mira Sovik'), person(9, 'Lena Brandt'), person(5, 'Me'), person(44, 'Ida Merrow')],
        viewer: { staff: false, deputy: false, onRoster: true },
        shipSlots: slots,
        ...over,
    } as unknown as HydratedOperation;
}

const refreshes: string[] = [];
/** Nightjar's card (element 3). */
const nightjar = () => screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '3') as HTMLElement;
const onRefresh = (e: Event) => { refreshes.push(String((e as CustomEvent).detail?.operationId)); };

/** The server's answer to operation:get_eligible_members (who could be seated; ids only). */
const eligibleAre = (seat: number[], saturated = false) => h.rpc.mockImplementation(async (action: string) =>
    (action === 'operation:get_eligible_members' ? { seat, deputy: seat, saturated } : null));
/** Opens "Seat someone" on Nightjar's open Seat 2 (a scanner seat nobody holds). */
const openSeatTwoPicker = async () => {
    const nightjar = screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '3') as HTMLElement;
    fireEvent.click(within(within(nightjar).getAllByTestId('seat-open')[0]).getByRole('button', { name: /^Seat someone: / }));
    return screen.findByRole('dialog', { name: /Seat someone: Seat 2 · Scanner on Nightjar/ });
};

beforeEach(() => {
    h.me = 5;
    h.org = 'org-1';
    h.perms = new Set(['operations:view']);
    h.features = {};
    h.ships = [];
    h.reads = [];
    h.hangar = null;
    for (const f of [h.rpc, h.claimSeat, h.releaseSeat, h.assignSeat, h.unassignSeat, h.bringHull, h.withdrawHull, h.confirm, h.serviceRpc]) f.mockReset();
    h.serviceRpc.mockRejectedValue(new Error('not asked for in this test'));
    h.claimSeat.mockResolvedValue({ slotId: 0, movedFrom: null });
    h.releaseSeat.mockResolvedValue({ left: true });
    h.assignSeat.mockResolvedValue({ slotId: 0, movedFrom: null });
    h.unassignSeat.mockResolvedValue({ slotId: 0 });
    h.confirm.mockResolvedValue(true);
    refreshes.length = 0;
    window.addEventListener('app:realtime:operation-detail-refresh', onRefresh);
});
afterEach(() => {
    cleanup();
    window.removeEventListener('app:realtime:operation-detail-refresh', onRefresh);
});

describe('a member claims, moves and leaves', () => {
    it('claims an open seat through operation:claim_seat, shows it as theirs, and asks the detail to read again', async () => {
        render(<SeatBoard operation={operation()} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim: Seat 2 · Scanner on Nightjar' })); });
        expect(h.claimSeat).toHaveBeenCalledWith('op-1', 32);
        expect(within(nightjar()).getByRole('button', { name: 'Your seat: Seat 2 · Scanner on Nightjar. Leave this seat' })).toBeInTheDocument();
        // The seat is the answer; no success line.
        expect(screen.getByTestId('seat-notice')).toHaveTextContent('');
        expect(refreshes).toEqual(['op-1']);
    });

    it('The claim paints before the server answers, and a refusal takes it back with the words on the element', async () => {
        let refuse: (e: unknown) => void = () => undefined;
        h.claimSeat.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
        render(<SeatBoard operation={operation()} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim: Seat 2 · Scanner on Nightjar' })); });
        expect(within(nightjar()).getByTestId('seat-mine')).toBeInTheDocument();
        expect(screen.getByTestId('seat-count')).toHaveTextContent('4 of 7 claimed');
        await act(async () => { refuse(Object.assign(new Error('x'), { code: 'SEAT_FULL', body: { message: 'That seat was just taken.' } })); });
        expect(within(nightjar()).queryByTestId('seat-mine')).toBeNull();
        expect(within(nightjar()).getByRole('alert')).toHaveTextContent('That seat was just taken.');
        expect(screen.getByTestId('seat-count')).toHaveTextContent('3 of 7 claimed');
    });

    it("a refusal's words stand through the read it asks for and go with the read after it", async () => {
        let refuse: (e: unknown) => void = () => undefined;
        h.claimSeat.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
        const { rerender } = render(<SeatBoard operation={operation()} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim: Seat 2 · Scanner on Nightjar' })); });
        await act(async () => { refuse(Object.assign(new Error('x'), { code: 'SEAT_FULL', body: { message: 'That seat was just taken.' } })); });
        expect(within(nightjar()).getByRole('alert')).toHaveTextContent('That seat was just taken.');
        // The read the refusal asked for: the words stay.
        rerender(<SeatBoard operation={operation()} mode="plan" />);
        expect(within(nightjar()).getByRole('alert')).toHaveTextContent('That seat was just taken.');
        // The next read: they go.
        rerender(<SeatBoard operation={operation()} mode="plan" />);
        expect(within(nightjar()).queryByText('That seat was just taken.')).toBeNull();
    });

    it('A move paints the member out of their old seat at once; leaving paints them out', async () => {
        h.claimSeat.mockImplementationOnce(() => new Promise(() => undefined));
        render(<SeatBoard operation={operation({}, { 21: 36, 22: 5, 23: 8, 31: 9 })} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move here: Seat 3 · Turret on Nightjar' })); });
        const bait = screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '2') as HTMLElement;
        expect(within(bait).queryByTestId('seat-mine')).toBeNull();
        expect(within(nightjar()).getByRole('button', { name: /^Your seat: Seat 3 · Turret on Nightjar/ })).toBeInTheDocument();
        cleanup();
        h.releaseSeat.mockImplementationOnce(() => new Promise(() => undefined));
        render(<SeatBoard operation={operation({}, { 21: 36, 22: 5, 23: 8, 31: 9 })} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Your seat: Seat 2 · Turret/ })); });
        expect(screen.queryByTestId('seat-mine')).toBeNull();
    });

    it('holding a seat, every open one says "Move here" and the same call moves them', async () => {
        render(<SeatBoard operation={operation({}, { 21: 36, 22: 5, 23: 8, 31: 9 })} mode="plan" />);
        expect(screen.queryByRole('button', { name: /^Claim:/ })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move here: Seat 3 · Turret on Nightjar' })); });
        expect(h.claimSeat).toHaveBeenCalledWith('op-1', 33);
    });

    it('a full seat offers no claim; the viewer\'s own seat leaves, after saying what leaving means', async () => {
        render(<SeatBoard operation={operation({}, { 21: 36, 22: 5, 23: 8, 31: 9 })} mode="plan" />);
        const element = screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '2') as HTMLElement;
        expect(within(element).getAllByText('Taken')).toHaveLength(2);
        expect(within(element).queryByRole('button', { name: /Claim|Move here/ })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Your seat: Seat 2 · Turret on Vanduul-Bait. Leave this seat' })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'You stay on the operation without a seat.' }));
        expect(h.releaseSeat).toHaveBeenCalledWith('op-1');
    });

    it('during RUN, leaving keeps you on the operation and an open seat is "Take this seat"', async () => {
        render(<SeatBoard operation={operation({ status: OperationStatus.Active }, { 21: 36, 22: 5, 23: 8, 31: 9 })} mode="live" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Your seat:/ })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'You stay on the operation; your seat time stops.' }));
        cleanup();
        render(<SeatBoard operation={operation({ status: OperationStatus.Active })} mode="live" />);
        expect(screen.getByRole('button', { name: 'Take this seat: Seat 2 · Scanner on Nightjar' })).toBeInTheDocument();
    });

    it('a refusal is the server\'s sentence, without the reference', async () => {
        h.claimSeat.mockRejectedValueOnce(Object.assign(new Error('That seat was just taken. (ref: abc)'), { code: 'SEAT_FULL', body: { message: 'That seat was just taken.' } }));
        render(<SeatBoard operation={operation()} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim: Seat 2 · Scanner on Nightjar' })); });
        expect(within(nightjar()).getByRole('alert')).toHaveTextContent('That seat was just taken.');
        expect(within(nightjar()).getByRole('alert')).not.toHaveTextContent('ref');
    });

    it('a concluded operation offers no claim at all', () => {
        render(<SeatBoard operation={operation({ status: OperationStatus.Concluded })} mode="plan" />);
        expect(screen.queryByRole('button', { name: /Claim|Move here|Take this seat/ })).toBeNull();
        // Review: and no element says it is claimable.
        expect(screen.queryByText(/Claimable now/i)).toBeNull();
        expect(screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '2')).toHaveTextContent('2/3 held');
        expect(screen.queryByTestId('seat-hole')).toBeNull();
    });
});

describe('the commander seats and unseats; a member sees none of it', () => {
    it('a member has no Seat someone, no Unseat, no element tools', () => {
        render(<SeatBoard operation={operation()} mode="plan" />);
        expect(screen.queryByRole('button', { name: /^Seat someone: / })).toBeNull();
        expect(screen.queryByTestId('seat-unseat')).toBeNull();
        expect(screen.queryByRole('button', { name: /Add element/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add seat/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    });

    it('the staff seat someone from the roster (operation:assign_slot) and unseat them (operation:remove_slot_assignment)', async () => {
        eligibleAre([5, 8, 9, 36, 40, 44]);
        render(<SeatBoard operation={operation({ viewer: { staff: true, deputy: false, onRoster: true } })} mode="plan" />);
        const picker = await openSeatTwoPicker();
        await act(async () => { fireEvent.click(await within(picker).findByRole('button', { name: /Ida Merrow/ })); });
        expect(h.assignSeat).toHaveBeenCalledWith('op-1', 32, 44);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unseat Lena Brandt' })); });
        expect(h.unassignSeat).toHaveBeenCalledWith('op-1', 9);
    });

    it('a RUN deputy seats people while it runs and adds seats for a late arrival; removing one is not theirs', () => {
        render(<SeatBoard operation={operation({ status: OperationStatus.Active, viewer: { staff: false, deputy: true, onRoster: true } })} mode="live" />);
        expect(screen.getAllByRole('button', { name: /^Seat someone: / }).length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: /Add element/ })).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /Add seat/ }).length).toBe(2);
        expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    });

    it('seats are added after go-live (the rework); removing one stays the staff\'s, before go-live', async () => {
        render(<SeatBoard operation={operation({ viewer: { staff: true, deputy: false, onRoster: true } })} mode="plan" />);
        expect(screen.getByRole('button', { name: /Add element/ })).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /Add seat/ }).length).toBe(2);
        expect(screen.getAllByRole('button', { name: /^Remove the seat/ }).length).toBeGreaterThan(0);
        cleanup();
        // Live: adding goes on (each change is logged on the server); nothing that ran is removed.
        render(<SeatBoard operation={operation({ status: OperationStatus.Active, viewer: { staff: true, deputy: false, onRoster: true } })} mode="plan" />);
        expect(screen.getByRole('button', { name: /Add element/ })).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /Add seat/ }).length).toBe(2);
        expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /Add seat/ })[1]); });
        const form = await screen.findByRole('dialog', { name: 'Add a seat to Nightjar' });
        fireEvent.change(within(form).getByRole('textbox', { name: 'Seat role' }), { target: { value: 'Medic' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add seat' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:add_ship_slot', { operationId: 'op-1', data: { label: 'Seat 5', seatRole: 'Medic', parentSlotId: 3, capacity: 1, sortOrder: 4 } });
        cleanup();
        // Concluded: nothing is built.
        render(<SeatBoard operation={operation({ status: OperationStatus.Concluded, viewer: { staff: true, deputy: false, onRoster: true } })} mode="plan" />);
        expect(screen.queryByRole('button', { name: /Add element|Add seat/ })).toBeNull();
    });

    it('a held seat is not removed out from under its holder: the server\'s count comes back in words', async () => {
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SEAT_HELD', body: { message: '2 people hold seats here. Move them first.' } }));
        render(<SeatBoard operation={operation({ viewer: { staff: true, deputy: false, onRoster: true } }, {})} mode="plan" />);
        const remove = screen.getAllByRole('button', { name: /^Remove Vanduul-Bait$/ })[0];
        await act(async () => { fireEvent.click(remove); });
        expect(h.rpc).toHaveBeenCalledWith('operation:delete_ship_slot', { operationId: 'op-1', slotId: 2 });
        expect(screen.getByTestId('seat-notice')).toHaveTextContent('2 people hold seats here. Move them first.');
    });
});

describe('hulls', () => {
    it('Bring a hull reads only the viewer’s own hangar, and only when it opens; a failed read says so', async () => {
        h.perms.add('fleet:manage_own');
        h.features = { fleet: { enabled: true } };
        const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({ id, name, ship: { name: 'Carrack' }, condition: 'flyable', archived: null, ...extra });
        h.hangar = { hulls: { status: 'ok', rows: [hull(11, 'ALBATROSS'), hull(12, 'OLD GLORY', { archived: { at: null, reason: 'sold' } }), hull(13, 'SECOND WIND', { condition: 'needs_work' })] }, ahead: { status: 'ok', rows: [] }, summary: { status: 'ok' }, lentToYou: { status: 'ok', rows: [] } };
        render(<SeatBoard operation={operation()} mode="plan" />);
        expect(h.reads).toEqual([]);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Bring a hull/ })); });
        await act(async () => { await Promise.resolve(); });
        expect(h.reads).toEqual(['fleet_hangar']);
        const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
        expect(items).toEqual([expect.stringContaining('Bring ALBATROSS'), expect.stringContaining('Bring SECOND WIND')]);
        expect(items[1]).toMatch(/Needs work/);
        expect(screen.queryByText("Couldn't read the hulls lent to you.")).toBeNull();
        cleanup();
        // A borrower with no hull of their own whose loans could not be read is told so, never "no hull".
        h.hangar = { hulls: { status: 'ok', rows: [] }, ahead: { status: 'ok', rows: [] }, summary: { status: 'ok' }, lentToYou: { status: 'unavailable' } };
        render(<SeatBoard operation={operation()} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Bring a hull/ })); });
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByText("Couldn't read the hulls lent to you.")).toBeInTheDocument();
        expect(screen.queryByText('You have no hull to bring.')).toBeNull();
        cleanup();
        h.hangar = null;
        h.reads = [];
        render(<SeatBoard operation={operation()} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Bring a hull/ })); });
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByText("Couldn't read your hangar.")).toBeInTheDocument();
        expect(screen.queryByText('You have no hull to bring.')).toBeNull();
    });

    it('Bring a hull needs fleet:manage_own and Fleet on; Withdraw is the hull owner\'s or the staff\'s', () => {
        render(<SeatBoard operation={operation()} mode="plan" />);
        expect(screen.queryByRole('button', { name: /Bring a hull/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Withdraw hull' })).toBeNull();
        cleanup();
        h.perms.add('fleet:manage_own');
        h.features = { fleet: { enabled: true } };
        render(<SeatBoard operation={operation()} mode="plan" />);
        // Nightjar has no hull: it can take one. Vanduul-Bait's hull is held.
        expect(screen.getAllByRole('button', { name: /Bring a hull/ })).toHaveLength(1);
        cleanup();
        h.me = 9; // the hull's owner
        render(<SeatBoard operation={operation()} mode="plan" />);
        expect(screen.getByRole('button', { name: 'Withdraw hull' })).toBeInTheDocument();
    });
});

describe('the fill panel names the hole, never a rate', () => {
    it('the emptiest element and who is in without a seat', () => {
        render(<SeatBoard operation={operation()} mode="plan" />);
        expect(screen.getByTestId('seat-hole')).toHaveTextContent('Nightjar is 3 short.');
        expect(screen.getByTestId('seat-hole')).toHaveTextContent('In, no seat yet: 2');
        expect(screen.getByTestId('seat-hole')).toHaveTextContent('Ida Merrow');
        expect(screen.getByTestId('seat-hole')).not.toHaveTextContent(/rate|%/i);
    });

    // Sorties only, for those who can already assign the seat.
    const sortiesAre = (rows: Array<{ userId: number; sorties: number }> | Error) => h.serviceRpc.mockImplementation(async (action: string) => {
        if (action !== 'operation:get_seat_sorties') return { data: null };
        if (rows instanceof Error) throw rows;
        return { data: { sorties: rows } };
    });
    const sortieAsks = () => h.serviceRpc.mock.calls.filter(([a]) => a === 'operation:get_seat_sorties');
    const guest = { userId: -4821, user: { id: -4821, name: 'Vex · CV', avatarUrl: '' }, guest: { handle: 'Vex', orgCode: 'CV', certifications: [] }, timeJoined: iso('2026-09-14T10:00:00Z'), isReady: false };

    it('Run staff read each suggested member\'s sorties beside them; never a rate', async () => {
        sortiesAre([{ userId: 44, sorties: 31 }, { userId: 5, sorties: 1 }]);
        render(<SeatBoard operation={operation({ viewer: { staff: true, deputy: false, onRoster: true } })} mode="plan" />);
        expect(await within(screen.getByTestId('seat-hole')).findByText('31 sorties')).toBeInTheDocument();
        expect(screen.getByTestId('seat-hole')).toHaveTextContent('1 sortie');
        expect(sortieAsks()).toEqual([['operation:get_seat_sorties', { operationId: 'op-1', memberIds: [5, 44] }]]);
        expect(screen.getByTestId('seat-hole')).not.toHaveTextContent(/rate|%|show/i);
        // The write mock is never the read's: no user act was sent.
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('A live deputy reads them too', async () => {
        sortiesAre([{ userId: 44, sorties: 31 }]);
        render(<SeatBoard operation={operation({ status: OperationStatus.Active, viewer: { staff: false, deputy: true, onRoster: true } })} mode="live" />);
        expect(await within(screen.getByTestId('seat-hole')).findByText('31 sorties')).toBeInTheDocument();
    });

    it('A member, an ally\'s officer and a closed operation never ask and draw no figure', async () => {
        sortiesAre([{ userId: 44, sorties: 31 }]);
        for (const op of [
            operation(),
            operation({ viewer: { staff: false, deputy: false, onRoster: false, allyOfficer: true } }),
            operation({ status: OperationStatus.Concluded, viewer: { staff: true, deputy: false, onRoster: true } }),
        ]) {
            render(<SeatBoard operation={op} mode="plan" />);
            await act(async () => { await Promise.resolve(); });
            expect(screen.queryByTestId('seat-sorties')).toBeNull();
            cleanup();
        }
        expect(sortieAsks()).toHaveLength(0);
    });

    it('A guest is never asked about and gets no figure; a member the answer leaves out, or a failed read, is no figure, never 0', async () => {
        sortiesAre([{ userId: 44, sorties: 31 }]);
        const op = operation({ viewer: { staff: true, deputy: false, onRoster: true } });
        op.participants = [...op.participants, guest] as HydratedOperation['participants'];
        render(<SeatBoard operation={op} mode="plan" />);
        expect(await within(screen.getByTestId('seat-hole')).findByText('31 sorties')).toBeInTheDocument();
        expect(screen.getByTestId('seat-hole')).toHaveTextContent('In, no seat yet: 3');
        expect(sortieAsks()[0][1]).toEqual({ operationId: 'op-1', memberIds: [5, 44] });
        expect(screen.getAllByTestId('seat-sorties')).toHaveLength(1);
        // The pass's second line (the Operations sweep): under the name, never beside it in faint grey.
        const figure = screen.getByTestId('seat-sorties');
        expect(figure.parentElement).toHaveAttribute('data-testid', 'seat-fill-line');
        expect(figure.closest('[data-testid="seat-fill-row"]')?.firstElementChild).not.toContainElement(figure);
        expect(figure).not.toHaveClass('text-faint');
        expect(screen.getByRole('heading', { level: 3, name: 'Ships & seats' })).toHaveClass('text-accent');
        cleanup();
        h.serviceRpc.mockReset();
        sortiesAre(new Error('no'));
        render(<SeatBoard operation={operation({ viewer: { staff: true, deputy: false, onRoster: true } })} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(sortieAsks()).toHaveLength(1);
        expect(screen.queryByTestId('seat-sorties')).toBeNull();
        expect(screen.getByTestId('seat-hole')).not.toHaveTextContent(/0 sorties/);
    });

    it('the model counts an element with no named seats as a seat of its own, with its capacity', () => {
        const op = operation();
        (op.shipSlots as unknown as Array<Record<string, unknown>>).push({ ...slot(5, 'Solo fighters', { capacity: 4 }), assignments: [held(5, 44)] });
        const model = seatBoardModel(op, 44);
        const solo = model.elements.find((e) => e.element.id === 5);
        expect(solo?.isGroup).toBe(true);
        expect(solo?.total).toBe(4);
        expect(solo?.claimed).toBe(1);
        expect(model.mine?.slot.id).toBe(5);
        expect(model.total).toBe(3 + 4 + 4);
    });
});

// -----------------------------------------------------------------------------
// Review: the multi-actor and honest-state cases the first pass missed.
// -----------------------------------------------------------------------------
describe('review — hulls are the host org\'s, and an unreadable one is said', () => {
    it('an accepted ally\'s member is offered no hull control: bring_hull and withdraw_hull are host-only on the server', () => {
        h.perms.add('fleet:manage_own');
        h.features = { fleet: { enabled: true } };
        // The viewer's org is org-1; this joint operation is hosted by org-host. The viewer even owns the
        // id the Vanduul-Bait hull names: a cross-org click would be refused and audited, so nothing is drawn.
        h.me = 9;
        render(<SeatBoard operation={operation({ organizationId: 'org-host' })} mode="plan" />);
        expect(screen.queryByRole('button', { name: /Bring a hull/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Withdraw hull' })).toBeNull();
        // The ally's member still claims.
        expect(screen.getAllByRole('button', { name: /^Move here:|^Claim:/ }).length).toBeGreaterThan(0);
        cleanup();
        // The host's own member, the same flags: both are there.
        render(<SeatBoard operation={operation()} mode="plan" />);
        expect(screen.getAllByRole('button', { name: /Bring a hull/ })).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'Withdraw hull' })).toBeInTheDocument();
    });

    it('a hull booking the read could not resolve says so — never "No hull yet" — and offers no Bring or Withdraw', () => {
        h.perms.add('fleet:manage_own');
        h.features = { fleet: { enabled: true } };
        const op = operation({ viewer: { staff: true, deputy: false, onRoster: true } });
        (op.shipSlots as unknown as Array<Record<string, unknown>>).find((s) => s.id === 3)!.hull = null;
        render(<SeatBoard operation={op} mode="plan" />);
        const nightjar = screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '3') as HTMLElement;
        expect(within(nightjar).getByTestId('hull-unknown')).toHaveTextContent("Couldn't read the hull");
        expect(nightjar).not.toHaveTextContent(/No hull yet/i);
        expect(within(nightjar).queryByRole('button', { name: /Bring a hull/ })).toBeNull();
        expect(within(nightjar).queryByRole('button', { name: 'Withdraw hull' })).toBeNull();
    });

    it('a closed operation\'s hulls were released at close: "Hull released", not "Hull withdrawn"', () => {
        const op = operation({ status: OperationStatus.Concluded });
        (op.shipSlots as unknown as Array<Record<string, unknown>>).find((s) => s.id === 2)!.hull = { userShipId: 2, name: 'Vanduul-Bait', model: 'Cutlass Black', ownerId: 9, held: false };
        render(<SeatBoard operation={op} mode="plan" />);
        const bait = screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '2') as HTMLElement;
        expect(bait).toHaveTextContent(/Hull released/i);
        expect(bait).not.toHaveTextContent(/Hull withdrawn/i);
        cleanup();
        const open = operation();
        (open.shipSlots as unknown as Array<Record<string, unknown>>).find((s) => s.id === 2)!.hull = { userShipId: 2, name: 'Vanduul-Bait', model: 'Cutlass Black', ownerId: 9, held: false };
        render(<SeatBoard operation={open} mode="plan" />);
        expect(screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '2')).toHaveTextContent(/Hull withdrawn/i);
    });

    it('a lent hull returned to its owner mid-run says "Hull returned", never "Hull withdrawn"', () => {
        const open = operation();
        (open.shipSlots as unknown as Array<Record<string, unknown>>).find((s) => s.id === 2)!.hull = { userShipId: 2, name: 'Vanduul-Bait', model: 'Cutlass Black', ownerId: 9, held: false, returned: true };
        render(<SeatBoard operation={open} mode="plan" />);
        const bait = screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === '2') as HTMLElement;
        expect(bait).toHaveTextContent(/Hull returned/i);
        expect(bait).not.toHaveTextContent(/Hull withdrawn/i);
    });
});

describe('review — a shared seat members hold takes no named seats', () => {
    it('the staff\'s "Add seat" is not offered on an element held as one seat (the server refuses it); an empty one keeps it', () => {
        const op = operation({ viewer: { staff: true, deputy: false, onRoster: true } });
        const slots = op.shipSlots as unknown as Array<Record<string, unknown>>;
        slots.push({ ...slot(5, 'Solo fighters', { capacity: 4 }), assignments: [held(5, 44)] });
        slots.push({ ...slot(6, 'Reserve', { capacity: 2 }), assignments: [] });
        render(<SeatBoard operation={op} mode="plan" />);
        const element = (id: number) => screen.getAllByTestId('seat-element').find((el) => el.getAttribute('data-element') === String(id)) as HTMLElement;
        expect(within(element(5)).queryByRole('button', { name: /Add seat/ })).toBeNull();
        expect(within(element(6)).getByRole('button', { name: /Add seat/ })).toBeInTheDocument();
    });
});

describe('review — seats the detail could not read', () => {
    it('says so with Try again: never "No seats on this operation yet", never an open seat to claim', async () => {
        render(<SeatBoard operation={operation({ seatsUnavailable: true, shipSlots: [] })} mode="plan" />);
        expect(screen.getByTestId('seats-unavailable')).toHaveTextContent("Couldn't read the seats.");
        expect(screen.queryByText(/No seats on this operation yet/)).toBeNull();
        expect(screen.queryByRole('button', { name: /Claim|Move here|Take this seat/ })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(refreshes).toEqual(['op-1']);
    });
});

describe('"Seat someone" offers only who the server would seat (operation:get_eligible_members)', () => {
    const STAFF = { staff: true, deputy: false, onRoster: true };

    it('asks the server only as the picker opens, and lists only its ids — anyone it would refuse is not offered', async () => {
        eligibleAre([44]);
        render(<SeatBoard operation={operation({ viewer: STAFF })} mode="plan" />);
        expect(h.rpc).not.toHaveBeenCalled();
        const picker = await openSeatTwoPicker();
        expect(h.rpc).toHaveBeenCalledWith('operation:get_eligible_members', { operationId: 'op-1' });
        expect(await within(picker).findByRole('button', { name: /Ida Merrow/ })).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /Lena Brandt|Mira Sovik|Gideon Tal/ })).toBeNull();
        // A member off the roster is found by name only when the server would seat them.
        fireEvent.change(within(picker).getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'Gid' } });
        expect(within(picker).queryByRole('button', { name: /Gideon Tal/ })).toBeNull();
    });

    it('a read that failed offers nobody and says so; Try again asks again', async () => {
        h.rpc.mockRejectedValueOnce(new Error('HTTP 502')).mockResolvedValue({ seat: [44], deputy: [44], saturated: false });
        render(<SeatBoard operation={operation({ viewer: STAFF })} mode="plan" />);
        const picker = await openSeatTwoPicker();
        expect(await within(picker).findByText("Couldn't check who can sit here.")).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /Ida Merrow/ })).toBeNull();
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Try again' })); });
        expect(await within(picker).findByRole('button', { name: /Ida Merrow/ })).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledTimes(2);
    });

    it('a list the server cut at its cap says someone may be missing (never read as everyone)', async () => {
        eligibleAre([44], true);
        render(<SeatBoard operation={operation({ viewer: STAFF })} mode="plan" />);
        const picker = await openSeatTwoPicker();
        expect(await within(picker).findByTestId('eligible-cut')).toBeInTheDocument();
        expect(within(picker).getByRole('button', { name: /Ida Merrow/ })).toBeInTheDocument();
    });
});

// =============================================================================
// The Operations rework: Ask-first seats, add and seat in one step, places, ally officers
// =============================================================================

/** Nightjar's Seat 2 (32) asks first; `asks` are open requests on it (applied assignments), oldest first. */
const askFirstOp = (over: Partial<HydratedOperation> = {}, asks: number[] = [], seated: Record<number, number> = { 21: 36, 23: 8, 31: 9 }) => {
    const op = operation(over, seated);
    op.shipSlots = (op.shipSlots ?? []).map((s) => (s.id === 32
        ? { ...s, askFirst: true, assignments: [...s.assignments, ...asks.map((u, i) => ({ id: 900 + u, operationId: 'op-1', slotId: 32, userId: u, status: 'applied' as const, createdAt: iso(`2026-09-14T1${i}:00:00Z`) }))] }
        : s));
    return op;
};
const STAFF_V = { staff: true, deputy: false, onRoster: true };

describe("Ask-first seats: a member asks, command answers", () => {
    it('a member asks for an Ask-first seat (operation:request_seat), never claims it', async () => {
        render(<SeatBoard operation={askFirstOp()} mode="plan" />);
        expect(screen.queryByRole('button', { name: 'Claim: Seat 2 · Scanner on Nightjar' })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask for this seat: Seat 2 · Scanner on Nightjar' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:request_seat', { operationId: 'op-1', slotId: 32 });
        expect(h.claimSeat).not.toHaveBeenCalled();
        expect(screen.getByTestId('seat-my-ask')).toHaveTextContent('You asked for Nightjar · Seat 2 · Scanner.');
    });

    it('their open request is said with Withdraw (operation:withdraw_seat_request); no second ask is offered meanwhile', async () => {
        const op = askFirstOp({}, [5]);
        op.shipSlots = (op.shipSlots ?? []).map((s) => (s.id === 33 ? { ...s, askFirst: true } : s));
        render(<SeatBoard operation={op} mode="plan" />);
        expect(screen.getByTestId('seat-my-ask')).toHaveTextContent('You asked for Nightjar · Seat 2 · Scanner. Waiting for an answer.');
        // One open request at a time: Seat 3 asks first too, and offers no ask while this one waits.
        expect(screen.queryByRole('button', { name: /Ask for this seat: Seat 3/ })).toBeNull();
        await act(async () => { fireEvent.click(within(screen.getByTestId('seat-my-ask')).getByRole('button', { name: 'Withdraw' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:withdraw_seat_request', { operationId: 'op-1' });
        expect(screen.queryByTestId('seat-my-ask')).toBeNull();
    });

    it('command sees the requests and approves or declines each (operation:answer_seat_request); the seat says how many wait', async () => {
        render(<SeatBoard operation={askFirstOp({ viewer: STAFF_V }, [44, 8])} mode="plan" />);
        const panel = screen.getByTestId('seat-asks');
        expect(within(panel).getAllByTestId('seat-ask').map((li) => li.textContent)).toEqual([
            expect.stringContaining('Ida Merrow'), expect.stringContaining('Mira Sovik'),
        ]);
        expect(screen.getByTestId('seat-waiting')).toHaveTextContent('2 asking');
        await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Approve Ida Merrow: Nightjar · Seat 2 · Scanner' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:answer_seat_request', { operationId: 'op-1', askId: 944, approve: true });
        // Ida sits in the seat at once and her request leaves the panel.
        expect(within(nightjar()).getByText('Ida Merrow')).toBeInTheDocument();
        expect(within(panel).getAllByTestId('seat-ask').map((li) => li.textContent)).toEqual([expect.stringContaining('Mira Sovik')]);
        await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Decline Mira Sovik: Nightjar · Seat 2 · Scanner' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:answer_seat_request', { operationId: 'op-1', askId: 908, approve: false });
    });

    it("a request on a seat that filled offers Decline only and says it is full; a refusal is the server's words", async () => {
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SEAT_ASK_GONE', body: { message: 'That request was already answered.' } }));
        render(<SeatBoard operation={askFirstOp({ viewer: STAFF_V }, [44], { 21: 36, 23: 8, 31: 9, 32: 40 })} mode="plan" />);
        const ask = screen.getByTestId('seat-ask');
        expect(ask).toHaveTextContent('Nightjar · Seat 2 · Scanner · full');
        expect(within(ask).queryByRole('button', { name: /^Approve/ })).toBeNull();
        await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: /^Decline/ })); });
        expect(within(screen.getByTestId('seat-asks')).getByRole('alert')).toHaveTextContent('That request was already answered.');
        expect(screen.getByTestId('seat-ask')).toBeInTheDocument();
    });

    it('the staff take an Ask-first seat directly; a member sees no requests but their own', async () => {
        render(<SeatBoard operation={askFirstOp({ viewer: STAFF_V })} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim: Seat 2 · Scanner on Nightjar' })); });
        expect(h.claimSeat).toHaveBeenCalledWith('op-1', 32);
        cleanup();
        render(<SeatBoard operation={askFirstOp({}, [44])} mode="plan" />);
        expect(screen.queryByTestId('seat-asks')).toBeNull();
        expect(screen.queryByTestId('seat-waiting')).toBeNull();
    });

    it('the staff turn Ask first on and off per seat (operation:update_ship_slot); a member has no toggle', async () => {
        h.rpc.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SEAT_HAS_ASKS', body: { message: 'Answer the requests on this seat first.' } }));
        render(<SeatBoard operation={askFirstOp({ viewer: STAFF_V }, [44])} mode="plan" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask first: Seat 3 · Turret on Nightjar' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:update_ship_slot', { operationId: 'op-1', slotId: 33, data: { askFirst: true } });
        expect(screen.getByRole('button', { name: 'Ask first: Seat 3 · Turret on Nightjar' })).toHaveAttribute('aria-pressed', 'true');
        const on = screen.getByRole('button', { name: 'Ask first: Seat 2 · Scanner on Nightjar' });
        expect(on).toHaveAttribute('aria-pressed', 'true');
        await act(async () => { fireEvent.click(on); });
        expect(h.rpc).toHaveBeenLastCalledWith('operation:update_ship_slot', { operationId: 'op-1', slotId: 32, data: { askFirst: false } });
        expect(within(nightjar()).getByRole('alert')).toHaveTextContent('Answer the requests on this seat first.');
        expect(screen.getByRole('button', { name: 'Ask first: Seat 2 · Scanner on Nightjar' })).toHaveAttribute('aria-pressed', 'true');
        cleanup();
        render(<SeatBoard operation={askFirstOp()} mode="plan" />);
        expect(screen.queryByTestId('seat-ask-toggle')).toBeNull();
        expect(screen.getByRole('button', { name: 'Ask for this seat: Seat 2 · Scanner on Nightjar' })).toHaveTextContent('Ask first');
    });
});

describe("add and seat in one step, places, and an ally's officer", () => {
    it('"Seat someone" seats a member who is not on the roster yet (operation:assign_slot puts them on it)', async () => {
        eligibleAre([40, 44]);
        render(<SeatBoard operation={operation({ viewer: STAFF_V })} mode="plan" />);
        const picker = await openSeatTwoPicker();
        await act(async () => { fireEvent.click(await within(picker).findByRole('button', { name: 'Seat Gideon Tal here' })); });
        expect(h.assignSeat).toHaveBeenCalledWith('op-1', 32, 40);
        expect(await within(picker).findByText('Seated: Nightjar · Seat 2 · Scanner')).toBeInTheDocument();
    });

    it('A seat given in the picker shows on its row before the server answers; a refusal takes it back with the words on the row', async () => {
        eligibleAre([40, 44]);
        let refuse: (e: unknown) => void = () => undefined;
        h.assignSeat.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
        render(<SeatBoard operation={operation({ viewer: STAFF_V })} mode="plan" />);
        const picker = await openSeatTwoPicker();
        await act(async () => { fireEvent.click(await within(picker).findByRole('button', { name: 'Seat Gideon Tal here' })); });
        expect(within(picker).getByText('Seated: Nightjar · Seat 2 · Scanner')).toBeInTheDocument();
        expect(within(picker).getByTestId('add-people-full')).toBeInTheDocument();
        await act(async () => { refuse(Object.assign(new Error('x'), { code: 'SEAT_FULL', body: { message: 'That seat was just taken.' } })); });
        expect(within(picker).queryByText('Seated: Nightjar · Seat 2 · Scanner')).toBeNull();
        expect(within(picker).getByRole('alert')).toHaveTextContent('That seat was just taken.');
        expect(within(picker).getByRole('button', { name: 'Seat Gideon Tal here' })).toBeInTheDocument();
    });

    it('closing the picker reads nothing more: each add already read the operation again', async () => {
        eligibleAre([40, 44]);
        render(<SeatBoard operation={operation({ viewer: STAFF_V })} mode="plan" />);
        const picker = await openSeatTwoPicker();
        await act(async () => { fireEvent.click(await within(picker).findByRole('button', { name: 'Seat Gideon Tal here' })); });
        expect(refreshes).toEqual(['op-1']);
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Done' })); });
        expect(refreshes).toEqual(['op-1']);
    });

    it('a seat of its own grows by a place while it runs (operation:update_ship_slot capacity)', async () => {
        const op = operation({ status: OperationStatus.Active, viewer: STAFF_V });
        op.shipSlots = [...(op.shipSlots ?? []), { ...slot(4, 'Solo fighters', { capacity: 2 }), assignments: [held(4, 44)] } as never];
        render(<SeatBoard operation={op} mode="live" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add a place to Solo fighters' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:update_ship_slot', { operationId: 'op-1', slotId: 4, data: { capacity: 3 } });
        expect(screen.getByRole('button', { name: 'Take a place off Solo fighters' })).toBeInTheDocument();
    });

    it("an ally's officer seats and unseats their own org's members only, and builds nothing", () => {
        h.me = 70;
        h.org = 'org-ally';
        const op = operation({ viewer: { staff: false, deputy: false, onRoster: false, allyOfficer: true } });
        // Mira Sovik (8) is the officer's own; Gideon Tal (36) and Lena Brandt (9) are the host's.
        op.participants = op.participants.map((p) => ({ ...p, user: { ...p.user, organizationId: p.userId === 8 ? 'org-ally' : 'org-1' } })) as never;
        render(<SeatBoard operation={op} mode="plan" />);
        expect(screen.getByRole('button', { name: 'Unseat Mira Sovik' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Unseat Gideon Tal' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Unseat Lena Brandt' })).toBeNull();
        expect(screen.getAllByRole('button', { name: /^Seat someone: / }).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: /Add element|Add seat/ })).toBeNull();
        expect(screen.queryByTestId('seat-ask-toggle')).toBeNull();
    });
});

// ── A seat can need a certificate: warn and rank, never a refusal ─────────────────────────────
describe('a seat that needs a certificate', () => {
    const SAR = { id: 71, name: 'SAR' };
    const academyOn = () => { h.features = { academy: { enabled: true } }; h.certifications = [SAR, { id: 72, name: 'Gunner' }]; };
    /** Seat 2 on Nightjar (32) needs SAR. */
    const needing = (over: Partial<HydratedOperation> = {}) => {
        const op = operation(over);
        for (const s of op.shipSlots ?? []) if (s.id === 32) s.requiredCertification = SAR;
        return op;
    };
    const needsCert = (message = 'This seat needs SAR, and you don\'t hold it.') => Object.assign(new Error(message), { code: 'SEAT_NEEDS_CERT', body: { message } });
    const claimButton = () => screen.getByRole('button', { name: /Claim: Seat 2 · Scanner on Nightjar/ });

    beforeEach(() => {
        h.features = {};
        h.certifications = [];
        h.claimSeat.mockReset();
        h.confirm.mockReset();
        h.rpc.mockReset();
        h.serviceRpc.mockReset();
        h.serviceRpc.mockResolvedValue({ data: { sorties: [], holdings: [] } });
    });

    it('wears a chip while the Academy is on', () => {
        academyOn();
        render(<SeatBoard operation={needing()} mode="plan" />);
        expect(screen.getByTestId('seat-certificate')).toHaveTextContent('Needs SAR');
    });

    it('with the Academy off nothing of it is drawn: no chip, no picker, no read', async () => {
        // The org has certificates: it is the switch alone that hides all of it.
        h.certifications = [SAR];
        const staff = needing({ viewer: { staff: true, deputy: false, onRoster: true } as never });
        render(<SeatBoard operation={staff} mode="plan" />);
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('seat-certificate')).toBeNull();
        expect(screen.queryByTestId('seat-certificate-control')).toBeNull();
        expect(h.serviceRpc.mock.calls.filter(([a]) => a === 'operation:get_seat_holdings')).toEqual([]);
    });

    it("the claim's warning is the member's confirm, in the server's words; yes takes the seat with the flag", async () => {
        academyOn();
        h.claimSeat.mockRejectedValueOnce(needsCert()).mockResolvedValueOnce({ slotId: 32, movedFrom: null });
        h.confirm.mockResolvedValue(true);
        render(<SeatBoard operation={needing()} mode="plan" />);
        await act(async () => { fireEvent.click(claimButton()); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: "This seat needs SAR, and you don't hold it.", confirmText: 'Take the seat' }));
        expect(h.claimSeat.mock.calls).toEqual([['op-1', 32], ['op-1', 32, undefined, { acceptUncertified: true }]]);
        expect(within(nightjar()).getByTestId('seat-mine')).toBeInTheDocument();
        expect(within(nightjar()).queryByRole('alert')).toBeNull();
    });

    it('no leaves the seat free and says nothing was done', async () => {
        academyOn();
        h.claimSeat.mockRejectedValueOnce(needsCert());
        h.confirm.mockResolvedValue(false);
        render(<SeatBoard operation={needing()} mode="plan" />);
        await act(async () => { fireEvent.click(claimButton()); });
        expect(h.claimSeat).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('seat-notice')).toHaveTextContent('');
        expect(within(nightjar()).queryByRole('alert')).toBeNull();
        expect(within(nightjar()).queryByTestId('seat-mine')).toBeNull();
    });

    it('any other refusal is shown, never turned into a confirm', async () => {
        academyOn();
        h.claimSeat.mockRejectedValueOnce(Object.assign(new Error('That seat was just taken.'), { code: 'SEAT_FULL', body: { message: 'That seat was just taken.' } }));
        render(<SeatBoard operation={needing()} mode="plan" />);
        await act(async () => { fireEvent.click(claimButton()); });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(within(nightjar()).getByRole('alert')).toHaveTextContent('That seat was just taken.');
    });

    it('whoever builds the board sets it on a seat: the writer is the seat writer', async () => {
        academyOn();
        h.rpc.mockResolvedValue(undefined);
        render(<SeatBoard operation={operation({ viewer: { staff: true, deputy: false, onRoster: true } as never })} mode="plan" />);
        fireEvent.click(screen.getAllByTestId('seat-certificate-control')[0]);
        fireEvent.change(screen.getByRole('combobox', { name: /Needs a certificate/ }), { target: { value: '71' } });
        await act(async () => { await Promise.resolve(); });
        expect(h.rpc).toHaveBeenCalledWith('operation:update_ship_slot', { operationId: 'op-1', slotId: 21, data: { requiredCertificationId: 71 } });
    });

    it('a member has no picker', () => {
        academyOn();
        render(<SeatBoard operation={needing()} mode="plan" />);
        expect(screen.queryByTestId('seat-certificate-control')).toBeNull();
    });

    it('the fill panel ranks holders first and names what they hold, for whoever fills the seats', async () => {
        academyOn();
        h.serviceRpc.mockImplementation(async (action: string) => (action === 'operation:get_seat_holdings'
            ? { data: { holdings: [{ userId: 44, certificationId: 71, stale: false }] } }
            : { data: { sorties: [] } }));
        const staff = needing({ viewer: { staff: true, deputy: false, onRoster: true } as never });
        render(<SeatBoard operation={staff} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        const rows = screen.getAllByTestId('seat-fill-row');
        expect(rows[0]).toHaveTextContent('Ida Merrow');
        expect(rows[0]).toHaveTextContent('SAR');
        expect(h.serviceRpc).toHaveBeenCalledWith('operation:get_seat_holdings', { operationId: 'op-1', memberIds: [5, 44] });
    });

    it('a certificate set on a second seat is read too: its holders lead the panel and are named', async () => {
        academyOn();
        const GUNNER = { id: 72, name: 'Gunner' };
        // What the server answers: the certificates the op's seats name at the moment of the read.
        let named = [71];
        h.serviceRpc.mockImplementation(async (action: string) => (action === 'operation:get_seat_holdings'
            ? { data: { holdings: named.includes(72) ? [{ userId: 44, certificationId: 72, stale: false }] : [] } }
            : { data: { sorties: [] } }));
        const staff = { viewer: { staff: true, deputy: false, onRoster: true } as never };
        const holdingsReads = () => h.serviceRpc.mock.calls.filter(([a]) => a === 'operation:get_seat_holdings');
        const { rerender } = render(<SeatBoard operation={needing(staff)} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(holdingsReads()).toHaveLength(1);
        expect(screen.getAllByTestId('seat-fill-row')[0]).toHaveTextContent('Me');

        const withGunner = needing(staff);
        for (const s of withGunner.shipSlots ?? []) if (s.id === 33) s.requiredCertification = GUNNER;
        named = [71, 72];
        rerender(<SeatBoard operation={withGunner} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(holdingsReads()).toHaveLength(2);
        const rows = screen.getAllByTestId('seat-fill-row');
        expect(rows[0]).toHaveTextContent('Ida Merrow');
        expect(rows[0]).toHaveTextContent('Gunner');
    });

    it('the same certificates are the same question: a refresh, or the seats in another order, reads nothing again', async () => {
        academyOn();
        const GUNNER = { id: 72, name: 'Gunner' };
        h.serviceRpc.mockImplementation(async (action: string) => (action === 'operation:get_seat_holdings' ? { data: { holdings: [] } } : { data: { sorties: [] } }));
        const both = (swapped: boolean) => {
            const op = needing({ viewer: { staff: true, deputy: false, onRoster: true } as never });
            for (const s of op.shipSlots ?? []) {
                if (s.id === 33) s.requiredCertification = GUNNER;
                if (swapped && s.id === 32) s.sortOrder = 33;
                if (swapped && s.id === 33) s.sortOrder = 32;
            }
            return op;
        };
        const { rerender } = render(<SeatBoard operation={both(false)} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        rerender(<SeatBoard operation={both(false)} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        rerender(<SeatBoard operation={both(true)} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(h.serviceRpc.mock.calls.filter(([a]) => a === 'operation:get_seat_holdings')).toHaveLength(1);
    });

    it('a member reads no holdings: the roster stays in its order', async () => {
        academyOn();
        render(<SeatBoard operation={needing()} mode="plan" />);
        await act(async () => { await Promise.resolve(); });
        expect(h.serviceRpc.mock.calls.filter(([a]) => a === 'operation:get_seat_holdings')).toEqual([]);
        expect(screen.queryByTestId('seat-fill-holds')).toBeNull();
    });

    it('a failed holdings read names nobody and ranks nobody', async () => {
        academyOn();
        h.serviceRpc.mockImplementation(async (action: string) => { if (action === 'operation:get_seat_holdings') throw new Error('no'); return { data: { sorties: [] } }; });
        render(<SeatBoard operation={needing({ viewer: { staff: true, deputy: false, onRoster: true } as never })} mode="plan" />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getAllByTestId('seat-fill-row')[0]).toHaveTextContent('Me');
        expect(screen.queryByTestId('seat-fill-holds')).toBeNull();
    });
});
