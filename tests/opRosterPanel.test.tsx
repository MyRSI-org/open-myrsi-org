import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, act, waitFor } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';
import { RETURNS } from '../components/views/operations/shell/tabMap';

// =============================================================================
// The Operations rework, A · Admin & Logistics: the roster is the spine
// =============================================================================
// The REAL AdminSection, RosterPanel, AddPeople and SeatBoard over mocked contexts:
//   - the roster is everyone who said I'm in, seated or not; Maybe and Can't are their own short lists and never
//     on the roster's count; answers the server could not read are said, never zeros.
//   - command adds, or adds AND seats, in one step from one picker that offers only the server's answer
//     (operation:get_eligible_members); an accepted ally's officer acts for their own org's members only;
//   - Room for N returns (the staff, operation:update maxParticipants); ready before go-live returns on your own row;
//   - the marks are the staff's; "Paid" is the treasury's, shown to the staff and the payee.
//   - every control is absent, never greyed, for a viewer the server would refuse.

const ORG = 'org-1';
const ALLY = 'org-ally';

const h = vi.hoisted(() => ({
    me: 1,
    org: 'org-1',
    members: [] as Array<{ id: number; name: string; organizationId?: string }>,
    units: [] as Array<{ id: number; name: string }>,
    ranks: [] as Array<{ id: number; name: string; sortOrder: number }>,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    rpc: vi.fn(),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
    confirm: vi.fn(async () => true),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.me, name: 'Me', organizationId: h.org }, hasPermission: () => false }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} }, ensureFleetLoaded: async () => undefined, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: h.members, rosterState: h.rosterState, units: h.units, ranks: h.ranks }) }));
vi.mock('../contexts/FleetContext', () => ({ useFleet: () => ({ userShips: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => <div data-testid="ledger-payout" /> }));

const { AdminSection } = await import('../components/views/operations/plan/AdminSection');

const iso = (s: string) => new Date(s).toISOString();
const person = (id: number, name: string, extra: Record<string, unknown> = {}, org = ORG) =>
    ({ userId: id, user: { id, name, avatarUrl: '', organizationId: org }, timeJoined: iso('2026-09-14T10:00:00Z'), isReady: false, ...extra });
const slot = (id: number, label: string, extra: Record<string, unknown> = {}) =>
    ({ id, operationId: 'op-1', label, capacity: 1, sortOrder: id, assignments: [] as unknown[], createdAt: iso('2026-09-10T10:00:00Z'), ...extra });
const held = (slotId: number, userId: number) => ({ id: slotId * 100 + userId, operationId: 'op-1', slotId, userId, status: 'assigned', createdAt: iso('2026-09-14T10:00:00Z') });
const applied = (slotId: number, userId: number) => ({ ...held(slotId, userId), id: 9000 + userId, status: 'applied' });

const STAFF = { staff: true, deputy: false, onRoster: true };
const MEMBER = { staff: false, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: false };
const ALLY_OFFICER = { staff: false, deputy: false, onRoster: false, allyOfficer: true };

/**
 * Four in (Rhea leads, seated; Kael no seat, a role, ready; Mira seated, marked No Show; an ally's pilot, no seat);
 * two maybe and one can't (never on the roster); Nightjar has one open seat (13, the turret).
 */
function lantern(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: 'op-1', name: 'OP LANTERN', ownerId: 1, owner: { id: 1, name: 'Rhea Voss' }, organizationId: ORG, status: OperationStatus.Scheduled,
        type: OperationType.NonCombat, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0, payoutMode: 'equal',
        createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0, isTraining: false,
        limitingMarkers: [], log: [], isJoint: true, commsPlan: [], logistics: [], maxParticipants: 12,
        alliedOrgs: [{ id: 1, operationId: 'op-1', organizationId: ALLY, accepted: true, invitedAt: iso('2026-09-10T10:00:00Z'), profile: { displayName: 'Crusader Sec' } } as never],
        participants: [
            person(1, 'Rhea Voss'),
            person(2, 'Kael Drexler', { roleRequested: 'Medic', isReady: true }),
            person(3, 'Mira Sovik', { attendanceStatus: 'No Show' }),
            person(9, 'Ally Pilot', {}, ALLY),
        ],
        intents: {
            counts: { in: 4, maybe: 2, cant: 1 },
            people: [
                { userId: 20, intent: 'maybe', name: 'Tam Corrin', avatarUrl: null },
                { userId: 21, intent: 'maybe', name: 'Odis Vane', avatarUrl: null },
                { userId: 22, intent: 'cant', name: 'Bex Roan', avatarUrl: null },
            ],
        },
        myIntent: 'in',
        viewer: STAFF,
        shipSlots: [
            slot(10, 'Nightjar'),
            { ...slot(11, 'Seat 1', { parentSlotId: 10, seatRole: 'Pilot' }), assignments: [held(11, 1)] },
            { ...slot(12, 'Seat 2', { parentSlotId: 10, seatRole: 'Scanner' }), assignments: [held(12, 3)] },
            slot(13, 'Seat 3', { parentSlotId: 10, seatRole: 'Turret' }),
        ],
        ...over,
    } as unknown as HydratedOperation;
}

const renderA = (op: HydratedOperation, me = h.me, org = h.org) => {
    h.me = me;
    h.org = org;
    return render(<AdminSection operation={op} abilities={abilitiesOf(op, { id: me, organizationId: org })} orders={[]} timeZone="UTC" />);
};
const row = (name: string) => screen.getAllByTestId('roster-row').find((li) => li.textContent?.includes(name)) as HTMLElement;
const eligibleAre = (seat: number[], saturated = false) => h.rpc.mockImplementation(async (action: string) =>
    (action === 'operation:get_eligible_members' ? { seat, saturated } : null));

beforeEach(() => {
    h.me = 1;
    h.org = ORG;
    h.rosterState = 'loaded';
    h.members = [{ id: 1, name: 'Rhea Voss' }, { id: 2, name: 'Kael Drexler' }, { id: 3, name: 'Mira Sovik' }, { id: 40, name: 'Gideon Tal' }, { id: 41, name: 'Ida Merrow' }];
    h.units = [];
    h.ranks = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue(null);
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    const ok = () => vi.fn(async () => undefined);
    h.ops = {
        addOperationParticipant: ok(), removeOperationParticipant: ok(), toggleParticipantReady: ok(), updateOperationParticipant: ok(),
        assignSeat: vi.fn(async () => ({ slotId: 13, movedFrom: null })), unassignSeat: vi.fn(async () => ({ slotId: null })),
        claimSeat: vi.fn(async () => ({ slotId: 13, movedFrom: null })), releaseSeat: vi.fn(async () => ({ left: false })),
        bringHull: ok(), withdrawHull: ok(), leaveOperation: ok(),
    };
});
afterEach(cleanup);

describe("the roster: I'm in, seated or not; Maybe and Can't in their own lists", () => {
    it('counts the roster alone ("4 of 12 in · 2 maybe · 1 can\'t"); the answers are never roster rows', () => {
        renderA(lantern());
        expect(screen.getByTestId('roster-intents')).toHaveTextContent("4 of 12 in · 2 maybe · 1 can't");
        expect(screen.getAllByTestId('roster-row')).toHaveLength(4);
        for (const name of ['Tam Corrin', 'Odis Vane', 'Bex Roan']) expect(screen.getAllByTestId('roster-row').some((li) => li.textContent?.includes(name))).toBe(false);
        // The staff see the answers by name, each in its own short list.
        expect(within(screen.getByTestId('roster-maybe')).getByText('Tam Corrin')).toBeInTheDocument();
        expect(within(screen.getByTestId('roster-maybe')).getByText('Odis Vane')).toBeInTheDocument();
        expect(within(screen.getByTestId('roster-cant')).getByText('Bex Roan')).toBeInTheDocument();
        // Seat fill and "in without a seat" read the roster: Kael and the ally's pilot.
        expect(screen.getByTestId('roster-seats')).toHaveTextContent('2 / 3');
        expect(screen.getByTestId('roster-seats')).toHaveTextContent('2 in without a seat');
    });

    it('a member sees the roster and the counts, never the answers by name', () => {
        renderA(lantern({ viewer: MEMBER, intents: { counts: { in: 4, maybe: 2, cant: 1 } } }), 2);
        expect(screen.getAllByTestId('roster-row')).toHaveLength(4);
        expect(screen.getByTestId('roster-intents')).toHaveTextContent("2 maybe · 1 can't");
        expect(screen.queryByTestId('roster-answers')).toBeNull();
    });

    it('answers the server could not read are said, never zeros', () => {
        renderA(lantern({ intents: undefined, intentsUnavailable: true }));
        expect(screen.getByTestId('roster-intents')).toHaveTextContent('4 of 12 in');
        expect(screen.getByTestId('roster-intents')).not.toHaveTextContent('0 maybe');
        expect(screen.getByTestId('roster-answers-unread')).toHaveTextContent("Couldn't read the Maybe and Can't answers.");
        expect(screen.queryByTestId('roster-answers')).toBeNull();
    });

    it('each row says the seat or "No seat", the lead, the role they would like, ready and an ally\'s org', () => {
        renderA(lantern());
        expect(row('Rhea Voss')).toHaveTextContent('Nightjar · Seat 1 · Pilot');
        expect(row('Rhea Voss')).toHaveTextContent('Lead');
        expect(row('Kael Drexler')).toHaveTextContent('No seat');
        expect(row('Kael Drexler')).toHaveTextContent('Medic');
        expect(row('Kael Drexler')).toHaveTextContent('Ready');
        expect(row('Ally Pilot')).toHaveTextContent('Crusader Sec');
        // The lead first.
        expect(screen.getAllByTestId('roster-row')[0]).toHaveTextContent('Rhea Voss');
    });

    it('the marks are the staff\'s: a member sees no No Show and no Mark', () => {
        renderA(lantern());
        expect(row('Mira Sovik')).toHaveTextContent('No Show');
        expect(within(row('Mira Sovik')).getByRole('button', { name: 'Attendance for Mira Sovik' })).toBeInTheDocument();
        cleanup();
        renderA(lantern({ viewer: MEMBER }), 2);
        expect(row('Mira Sovik')).not.toHaveTextContent('No Show');
        expect(screen.queryByRole('button', { name: /^Attendance for/ })).toBeNull();
    });
});

describe('Room for N returns (#55): the staff set it; the join refuses past it', () => {
    it('the staff change it (operation:update maxParticipants) by leaving the box, lift it, and a number out of range is refused before sending', async () => {
        renderA(lantern());
        const tile = screen.getByTestId('roster-room');
        expect(tile).toHaveAttribute('data-op-home', 'room-for');
        fireEvent.click(within(tile).getByTestId('room-for'));
        const dialog = await screen.findByRole('dialog', { name: 'Room for' });
        // No Save; the number goes on leaving it, once it parses.
        expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
        const input = within(dialog).getByLabelText('Room for');
        fireEvent.change(input, { target: { value: '600' } });
        await act(async () => { fireEvent.blur(input); });
        expect(within(dialog).getByText('Enter a whole number from 1 to 500')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: '20' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
        expect(h.rpc).not.toHaveBeenCalled(); // a number never goes on a pause
        await act(async () => { fireEvent.blur(input); });
        expect(h.rpc).toHaveBeenCalledWith('operation:update', { operationId: 'op-1', updates: { maxParticipants: 20 } });
        await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent('Saved'));
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'No limit' })); });
        expect(h.rpc).toHaveBeenLastCalledWith('operation:update', { operationId: 'op-1', updates: { maxParticipants: null } });
    });

    it('a member, a deputy and an ally\'s officer read it and change nothing', () => {
        for (const [viewer, me, org] of [[MEMBER, 2, ORG], [DEPUTY, 6, ORG], [ALLY_OFFICER, 50, ALLY]] as const) {
            renderA(lantern({ viewer }), me, org);
            expect(screen.getByTestId('roster-intents')).toHaveTextContent('4 of 12 in');
            expect(screen.queryByTestId('room-for')).toBeNull();
            cleanup();
        }
    });
});

describe('ready before go-live returns (#25) on your own row', () => {
    it('from Scheduled, on the roster: Mark me ready (operation:toggle_ready); not in a draft, not off the roster, not after the close', async () => {
        renderA(lantern({ viewer: MEMBER }), 3);
        const me = screen.getByTestId('roster-me');
        expect(me).toHaveAttribute('data-op-home', 'prelive-ready');
        expect(me).toHaveTextContent("You're in · Nightjar · Seat 2 · Scanner");
        const ready = within(me).getByRole('button', { name: 'Mark me ready' });
        expect(ready).toHaveAttribute('aria-pressed', 'false');
        await act(async () => { fireEvent.click(ready); });
        expect(h.ops.toggleParticipantReady).toHaveBeenCalledWith('op-1');
        cleanup();
        renderA(lantern({ viewer: MEMBER }), 2);
        expect(within(screen.getByTestId('roster-me')).getByRole('button', { name: 'Ready' })).toHaveAttribute('aria-pressed', 'true');
        cleanup();
        renderA(lantern({ viewer: MEMBER, status: OperationStatus.Planning }), 3);
        expect(screen.queryByTestId('roster-ready')).toBeNull();
        cleanup();
        renderA(lantern({ viewer: { staff: false, deputy: false, onRoster: false } }), 30);
        expect(screen.queryByTestId('roster-me')).toBeNull();
        cleanup();
        renderA(lantern({ viewer: MEMBER, status: OperationStatus.Concluded }), 3);
        expect(screen.queryByTestId('roster-ready')).toBeNull();
    });
});

describe('add and seat in one step (#35): one picker, the server\'s list', () => {
    it('Add people offers only who the server would add, adds (operation:add_participant) or seats (operation:assign_slot) from the same row', async () => {
        eligibleAre([2, 40, 41]);
        renderA(lantern());
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        expect(h.rpc).toHaveBeenCalledWith('operation:get_eligible_members', { operationId: 'op-1' });
        // Kael is on it without a seat (listed first, to seat); Gideon and Ida are off it; Rhea and Mira hold seats.
        const rows = await within(picker).findAllByTestId('add-people-row');
        expect(rows.map((r) => r.textContent?.match(/Kael Drexler|Gideon Tal|Ida Merrow|Rhea Voss|Mira Sovik/)?.[0])).toEqual(['Kael Drexler', 'Gideon Tal', 'Ida Merrow']);
        expect(within(rows[0]).queryByRole('button', { name: 'Add Kael Drexler' })).toBeNull();
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add Gideon Tal' })); });
        expect(h.ops.addOperationParticipant).toHaveBeenCalledWith('op-1', 40);
        expect(within(rows[1]).getByRole('status')).toHaveTextContent('Added');
        // Add and seat in one step: the seat menu on Ida's row.
        fireEvent.click(within(picker).getByRole('button', { name: 'Seat Ida Merrow' }));
        const menu = await screen.findByRole('menu', { name: 'Seat Ida Merrow' });
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: /Nightjar · Seat 3 · Turret/ })); });
        expect(h.ops.assignSeat).toHaveBeenCalledWith('op-1', 13, 41);
        expect(within(rows[2]).getByRole('status')).toHaveTextContent('Seated: Nightjar · Seat 3 · Turret');
    });

    it('a refusal stays on its row in the server\'s words; a failed read offers nobody and Retry asks again', async () => {
        eligibleAre([40]);
        h.ops.addOperationParticipant.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'OP_FULL', body: { message: 'This operation has no room left.' } }));
        renderA(lantern());
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        await act(async () => { fireEvent.click(await within(picker).findByRole('button', { name: 'Add Gideon Tal' })); });
        expect(within(picker).getByRole('alert')).toHaveTextContent('This operation has no room left.');
        cleanup();
        h.rpc.mockReset();
        h.rpc.mockRejectedValueOnce(new Error('HTTP 502')).mockResolvedValue({ seat: [40], saturated: false });
        renderA(lantern());
        fireEvent.click(screen.getByTestId('roster-add'));
        const again = await screen.findByRole('dialog', { name: 'Add people' });
        expect(await within(again).findByText("Couldn't check who can join.")).toBeInTheDocument();
        expect(within(again).queryAllByTestId('add-people-row')).toEqual([]);
        await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Try again' })); });
        expect(await within(again).findByRole('button', { name: 'Add Gideon Tal' })).toBeInTheDocument();
    });

    it('a roster row seats someone already in (the same menu), unseats them, and the staff take someone off after a confirm', async () => {
        renderA(lantern());
        fireEvent.click(within(row('Kael Drexler')).getByRole('button', { name: 'Seat Kael Drexler' }));
        const menu = await screen.findByRole('menu', { name: 'Seat Kael Drexler' });
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: /Seat 3 · Turret/ })); });
        expect(h.ops.assignSeat).toHaveBeenCalledWith('op-1', 13, 2);
        await act(async () => { fireEvent.click(within(row('Mira Sovik')).getByRole('button', { name: 'Unseat Mira Sovik' })); });
        expect(h.ops.unassignSeat).toHaveBeenCalledWith('op-1', 3);
        expect(within(row('Rhea Voss')).queryByRole('button', { name: 'Take Rhea Voss off' })).toBeNull();
        await act(async () => { fireEvent.click(within(row('Kael Drexler')).getByRole('button', { name: 'Take Kael Drexler off' })); });
        expect(h.confirm).toHaveBeenCalled();
        expect(h.ops.removeOperationParticipant).toHaveBeenCalledWith('op-1', 2);
    });

    it('a member has no Add people, no Seat menu, no Unseat, no Take off', () => {
        renderA(lantern({ viewer: MEMBER }), 2);
        expect(screen.queryByTestId('roster-add')).toBeNull();
        expect(screen.queryByRole('button', { name: /^(Seat|Move|Unseat) |^Take .* off$/ })).toBeNull();
    });

    it('a live deputy adds and seats, but neither marks nor takes anyone off', () => {
        renderA(lantern({ viewer: DEPUTY }), 6);
        expect(screen.getByTestId('roster-add')).toBeInTheDocument();
        expect(within(row('Kael Drexler')).getByRole('button', { name: 'Seat Kael Drexler' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Attendance for|^Take .* off$/ })).toBeNull();
    });
});

describe("an accepted ally's officer: their own org's members only, until the close", () => {
    it('adds, seats, unseats and takes off their own; the host\'s rows carry no control', async () => {
        h.members = [{ id: 9, name: 'Ally Pilot', organizationId: ALLY }, { id: 51, name: 'Ally Gunner', organizationId: ALLY }];
        eligibleAre([9, 51]);
        renderA(lantern({ viewer: ALLY_OFFICER }), 50, ALLY);
        expect(within(row('Ally Pilot')).getByRole('button', { name: 'Seat Ally Pilot' })).toBeInTheDocument();
        expect(within(row('Ally Pilot')).getByRole('button', { name: 'Take Ally Pilot off' })).toBeInTheDocument();
        for (const name of ['Rhea Voss', 'Kael Drexler', 'Mira Sovik']) {
            expect(within(row(name)).queryByRole('button')).toBeNull();
        }
        expect(screen.queryByRole('button', { name: /^Attendance for/ })).toBeNull();
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        const rows = await within(picker).findAllByTestId('add-people-row');
        expect(rows.map((r) => r.textContent?.match(/Ally Pilot|Ally Gunner/)?.[0])).toEqual(['Ally Pilot', 'Ally Gunner']);
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add Ally Gunner' })); });
        expect(h.ops.addOperationParticipant).toHaveBeenCalledWith('op-1', 51);
    });

    it('after the close they change nothing', () => {
        renderA(lantern({ viewer: ALLY_OFFICER, status: OperationStatus.Concluded }), 50, ALLY);
        expect(screen.queryByTestId('roster-add')).toBeNull();
        expect(screen.queryByRole('button', { name: /^(Seat|Move|Unseat) |^Take .* off$/ })).toBeNull();
    });
});

describe('seat requests (#39) and Paid from the treasury (#42)', () => {
    it('command is told requests wait and lands on them; the panel answers them', async () => {
        const op = lantern();
        op.shipSlots = op.shipSlots!.map((s) => (s.id === 13 ? { ...s, askFirst: true, assignments: [applied(13, 2)] } as never : s));
        renderA(op);
        expect(screen.getByTestId('roster-asks-waiting')).toHaveTextContent('1 seat request is waiting');
        const asks = screen.getByTestId('seat-asks');
        expect(asks).toHaveAttribute('data-op-home', 'seat-asks');
        await act(async () => { fireEvent.click(within(asks).getByRole('button', { name: 'Approve Kael Drexler: Nightjar · Seat 3 · Turret' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:answer_seat_request', { operationId: 'op-1', askId: 9002, approve: true });
    });

    it('"Paid" reads the treasury\'s mirror: the staff see every payee\'s, a member only their own; no tick to set', () => {
        const paid = (op: HydratedOperation) => ({ ...op, participants: op.participants.map((p) => (p.userId === 2 || p.userId === 3 ? { ...p, payoutPaidAt: iso('2026-09-20T10:00:00Z') } : p)) });
        renderA(paid(lantern({ status: OperationStatus.Concluded })));
        expect(screen.getAllByTestId('roster-paid')).toHaveLength(2);
        expect(screen.queryByRole('button', { name: /paid/i })).toBeNull();
        cleanup();
        renderA(paid(lantern({ status: OperationStatus.Concluded, viewer: MEMBER })), 2);
        expect(screen.getAllByTestId('roster-paid')).toHaveLength(1);
        expect(within(row('Kael Drexler')).getByTestId('roster-paid')).toBeInTheDocument();
    });
});

describe('logistics and the ledger on A', () => {
    it('the staff add a need while it runs (live class); removing one stays before go-live; the ledger is open for the staff', () => {
        renderA(lantern({ status: OperationStatus.Active, tracksUec: true, logistics: [{ id: 7, operationId: 'op-1', itemName: 'Med pens', quantityNeeded: 4, quantityFulfilled: 1, category: 'medical' } as never] }));
        expect(screen.getByRole('button', { name: /Add a need/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Remove Med pens' })).toBeNull();
        expect(screen.getByTestId('ledger-payout')).toBeInTheDocument();
        cleanup();
        renderA(lantern({ viewer: MEMBER, tracksUec: true }), 2);
        expect(screen.queryByTestId('ledger-payout')).toBeNull();
        expect(screen.queryByRole('button', { name: /Add a need/ })).toBeNull();
    });
});

describe("the A tab's returns are drawn for their audience", () => {
    it('every return has its home on A', async () => {
        const s5 = RETURNS.filter((r) => r.slice === 'S5');
        expect(s5.map((r) => r.anchor).sort()).toEqual(['prelive-ready', 'room-for', 'seat-asks']);
        const op = lantern();
        op.shipSlots = op.shipSlots!.map((s) => (s.id === 13 ? { ...s, askFirst: true, assignments: [applied(13, 2)] } as never : s));
        // The staff (Rhea, on the roster): Room for, the requests and her own ready.
        renderA(op);
        await waitFor(() => {
            for (const r of s5) expect(document.querySelector(`[data-op-home="${r.anchor}"]`), r.anchor).not.toBeNull();
        });
    });
});

// ── The review: what a busy officer meets next ────────────────────────────────────────────
describe('The next step is always there, and nothing is offered that leads nowhere', () => {
    it('"N in without a seat" narrows a short roster and leaves the way back to All', async () => {
        renderA(lantern());
        expect(screen.getAllByTestId('roster-row')).toHaveLength(4);
        fireEvent.click(within(screen.getByTestId('roster-seats')).getByRole('button', { name: '2 in without a seat' }));
        expect(screen.getAllByTestId('roster-row')).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: /^All/ }));
        expect(screen.getAllByTestId('roster-row')).toHaveLength(4);
    });

    it('someone just added can be seated from the same row, without leaving the picker', async () => {
        eligibleAre([40]);
        renderA(lantern());
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        await act(async () => { fireEvent.click(await within(picker).findByRole('button', { name: 'Add Gideon Tal' })); });
        const [gideon] = within(picker).getAllByTestId('add-people-row');
        expect(within(gideon).getByRole('status')).toHaveTextContent('Added');
        fireEvent.click(within(gideon).getByRole('button', { name: 'Seat Gideon Tal' }));
        const menu = await screen.findByRole('menu', { name: 'Seat Gideon Tal' });
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: /Seat 3 · Turret/ })); });
        expect(h.ops.assignSeat).toHaveBeenCalledWith('op-1', 13, 40);
        expect(within(gideon).getByRole('status')).toHaveTextContent('Seated: Nightjar · Seat 3 · Turret');
    });

    it('with no open seat there is no Seat menu anywhere (hidden, never an empty menu)', async () => {
        eligibleAre([2, 40]);
        const op = lantern();
        op.shipSlots = op.shipSlots!.map((s) => (s.id === 13 ? { ...s, assignments: [held(13, 2)] } as never : s));
        op.participants = op.participants.map((p) => p);
        renderA(op);
        expect(screen.queryByRole('button', { name: /^Seat / })).toBeNull();
        expect(within(row('Mira Sovik')).queryByRole('button', { name: 'Move Mira Sovik' })).toBeNull();
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        const rows = await within(picker).findAllByTestId('add-people-row');
        expect(rows.map((r) => r.textContent?.match(/Kael Drexler|Gideon Tal/)?.[0])).toEqual(['Gideon Tal']);
        expect(within(picker).getByRole('button', { name: 'Add Gideon Tal' })).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /^Seat / })).toBeNull();
    });

    it('a seat filled while its picker is open offers nobody more, and says why', async () => {
        eligibleAre([2, 40]);
        const { rerender } = renderA(lantern());
        fireEvent.click(screen.getByRole('button', { name: 'Seat someone: Seat 3 · Turret on Nightjar' }));
        const picker = await screen.findByRole('dialog', { name: /Seat someone/ });
        expect(await within(picker).findByRole('button', { name: 'Seat Gideon Tal here' })).toBeInTheDocument();
        const filled = lantern();
        filled.shipSlots = filled.shipSlots!.map((s) => (s.id === 13 ? { ...s, assignments: [held(13, 2)] } as never : s));
        rerender(<AdminSection operation={filled} abilities={abilitiesOf(filled, { id: 1, organizationId: ORG })} orders={[]} timeZone="UTC" />);
        const again = screen.getByRole('dialog', { name: /Seat someone/ });
        expect(within(again).queryByRole('button', { name: /here$/ })).toBeNull();
        expect(within(again).getByText('This seat is full.')).toBeInTheDocument();
    });

    it("the org's roster unread is said, never \"everyone is on it\"", async () => {
        eligibleAre([40]);
        h.members = [];
        h.rosterState = 'missing';
        renderA(lantern());
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        expect(await within(picker).findByText("Couldn't read the members.")).toBeInTheDocument();
        expect(within(picker).queryByText('Everyone who can join is on it.')).toBeNull();
    });

    it("an ally's officer who asked for a seat sees their own request to withdraw, never an Approve on it", async () => {
        const op = lantern({ viewer: ALLY_OFFICER });
        op.participants = [...op.participants, person(50, 'Ally Officer', {}, ALLY) as never];
        op.shipSlots = op.shipSlots!.map((s) => (s.id === 13 ? { ...s, askFirst: true, assignments: [applied(13, 50), applied(13, 9)] } as never : s));
        renderA(op, 50, ALLY);
        expect(screen.getByTestId('seat-my-ask')).toHaveTextContent('You asked for Nightjar · Seat 3 · Turret');
        expect(screen.queryByRole('button', { name: /^Approve Ally Officer/ })).toBeNull();
        expect(within(screen.getByTestId('seat-asks')).getByRole('button', { name: 'Approve Ally Pilot: Nightjar · Seat 3 · Turret' })).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(screen.getByTestId('seat-my-ask')).getByRole('button', { name: 'Withdraw' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:withdraw_seat_request', { operationId: 'op-1' });
    });
});

describe('After the close the board is a record; your own row only when it has a step', () => {
    it('a member\'s seat after the close offers no Leave (the server refuses it), empty seats are not Open, no "short"', () => {
        renderA(lantern({ viewer: MEMBER, status: OperationStatus.Concluded, intents: { counts: { in: 4, maybe: 2, cant: 1 } } }), 3);
        expect(screen.queryByRole('button', { name: /Leave this seat/ })).toBeNull();
        expect(screen.queryByText(/leave this seat/i)).toBeNull();
        expect(screen.queryByText(/seats? short/)).toBeNull();
        expect(screen.queryByText('Open')).toBeNull();
        expect(screen.getByTestId('seat-empty')).toHaveTextContent('Empty');
    });

    it('in a draft with no seats, your own row (nothing to do there) is not drawn', () => {
        renderA(lantern({ status: OperationStatus.Planning, shipSlots: [] }));
        expect(screen.queryByTestId('roster-me')).toBeNull();
        cleanup();
        renderA(lantern({ status: OperationStatus.Planning }), 2);
        expect(screen.getByTestId('roster-me')).toHaveTextContent("You're in · No seat");
    });
});

describe('Finding people, and adding someone missed after the close', () => {
    it('Add people finds a member by unit or rank as well as by name, and says it on the row', async () => {
        eligibleAre([40, 41]);
        h.members = [...h.members.filter((m) => m.id !== 41), { id: 41, name: 'Ida Merrow', rank: { id: 1, name: 'Lieutenant' }, unit: { id: 7, name: 'Hornet Wing' } } as never];
        renderA(lantern());
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        await within(picker).findByRole('button', { name: 'Add Gideon Tal' });
        fireEvent.change(within(picker).getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'hornet' } });
        const rows = within(picker).getAllByTestId('add-people-row');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent('Ida Merrow');
        expect(rows[0]).toHaveTextContent('Lieutenant · Hornet Wing');
    });

    it('after the close the staff still add someone who flew (no seat offered) until the debrief locks or it settles', async () => {
        eligibleAre([40]);
        const closed = (over: Partial<HydratedOperation>) => lantern({ status: OperationStatus.Concluded, debriefLocksAt: '2099-01-01T00:00:00.000Z', ...over } as Partial<HydratedOperation>);
        renderA(closed({}));
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        expect(await within(picker).findByRole('button', { name: 'Add Gideon Tal' })).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /^Seat / })).toBeNull();
        cleanup();
        renderA(closed({ debriefLocksAt: '2020-01-01T00:00:00.000Z' } as Partial<HydratedOperation>));
        expect(screen.queryByTestId('roster-add')).toBeNull();
        cleanup();
        renderA(closed({ settledAt: '2026-09-20T00:00:00.000Z' } as Partial<HydratedOperation>));
        expect(screen.queryByTestId('roster-add')).toBeNull();
        cleanup();
        renderA(closed({ viewer: DEPUTY }));
        expect(screen.queryByTestId('roster-add')).toBeNull();
    });

    it('a closed board draws no element as the hole (nothing is left to fill)', () => {
        renderA(lantern({ status: OperationStatus.Concluded, debriefLocksAt: '2099-01-01T00:00:00.000Z' } as Partial<HydratedOperation>));
        for (const el of screen.getAllByTestId('seat-element')) expect(el.className).not.toMatch(/border-risk/);
    });
});

// ── Unit and Rank beside the search, the cap only while nothing narrows, Add all N shown ──
describe('Add people: Unit and Rank filters, every match reachable, and Add all N shown', () => {
    const HORNET = { id: 7, name: 'Hornet Wing' };
    const CAPTAIN = { id: 2, name: 'Captain', sortOrder: 2 };
    const LIEUTENANT = { id: 3, name: 'Lieutenant', sortOrder: 3 };
    /** `n` of the host's members in Hornet Wing, named Pilot 100..; the first a Captain, the rest Lieutenants. */
    const pilots = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 100 + i, name: `Pilot ${100 + i}`, unit: HORNET, rank: i === 0 ? CAPTAIN : LIEUTENANT }) as never);
    const named = (rows: HTMLElement[]) => rows.map((r) => r.textContent?.match(/Pilot \d+|Gideon Tal|Ida Merrow/)?.[0]);
    const openPicker = async () => {
        fireEvent.click(screen.getByTestId('roster-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add people' });
        await within(picker).findByRole('button', { name: 'Add Gideon Tal' });
        return picker;
    };
    const pick = (picker: HTMLElement, facet: string, choice: RegExp) => {
        fireEvent.click(within(picker).getByRole('button', { name: new RegExp(`^${facet}`) }));
        fireEvent.click(within(screen.getByRole('menu', { name: facet })).getByRole('menuitemradio', { name: choice }));
    };

    it('the 40-row cap holds only while nothing narrows the list; a row already acted on never counts toward it', async () => {
        h.members = [...h.members, ...pilots(45)];
        h.units = [HORNET];
        eligibleAre([40, 41, ...Array.from({ length: 45 }, (_, i) => 100 + i)]);
        renderA(lantern());
        const picker = await openPicker();
        // Gideon, Ida, then Pilot 100..137: 40 rows and the rest said.
        expect(within(picker).getAllByTestId('add-people-row')).toHaveLength(40);
        expect(within(picker).getByText('7 more. Find them by name, unit or rank.')).toBeInTheDocument();
        // One added keeps its row and its place, and the cap still draws 40 more: Pilot 138 is reached.
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add Gideon Tal' })); });
        const after = within(picker).getAllByTestId('add-people-row');
        expect(after).toHaveLength(41);
        expect(named(after)[0]).toBe('Gideon Tal');
        expect(named(after)).toContain('Pilot 138');
        // The whole unit, the 41st member and on: no cap while a filter is set. Gideon, added, stays in sight with his
        // outcome.
        pick(picker, 'Unit', /^Hornet Wing/);
        const unit = within(picker).getAllByTestId('add-people-row');
        expect(unit).toHaveLength(46);
        expect(named(unit)[0]).toBe('Gideon Tal');
        expect(named(unit)).toContain('Pilot 144');
        expect(within(picker).queryByText(/more\. Find them/)).toBeNull();
    });

    it('Unit and Rank narrow to who holds them, counted; with no units or ranks there is no filter', async () => {
        h.members = [...h.members, ...pilots(3)];
        h.units = [HORNET, { id: 8, name: 'Empty Wing' }];
        h.ranks = [LIEUTENANT, CAPTAIN];
        eligibleAre([40, 41, 100, 101, 102]);
        renderA(lantern());
        const picker = await openPicker();
        // A unit nobody on offer holds is no choice; the ranks in their order, each counted.
        fireEvent.click(within(picker).getByRole('button', { name: /^Unit/ }));
        expect(within(screen.getByRole('menu', { name: 'Unit' })).getAllByRole('menuitemradio').map((m) => m.textContent)).toEqual(['Any5', 'Hornet Wing3']);
        fireEvent.click(within(picker).getByRole('button', { name: /^Unit/ }));
        pick(picker, 'Rank', /^Captain/);
        expect(named(within(picker).getAllByTestId('add-people-row'))).toEqual(['Pilot 100']);
        fireEvent.click(within(picker).getByRole('button', { name: 'Clear Rank' }));
        pick(picker, 'Unit', /^Hornet Wing/);
        expect(named(within(picker).getAllByTestId('add-people-row'))).toEqual(['Pilot 100', 'Pilot 101', 'Pilot 102']);
        cleanup();
        h.units = [];
        h.ranks = [];
        renderA(lantern());
        const plain = await openPicker();
        expect(within(plain).queryByRole('button', { name: /^(Unit|Rank)/ })).toBeNull();
    });

    it('Add all N shown adds each row in turn through the same act, each row says its own outcome, and it ends "N of M added."', async () => {
        h.members = [...h.members, ...pilots(3)];
        h.units = [HORNET];
        eligibleAre([40, 41, 100, 101, 102]);
        let release: () => void = () => undefined;
        h.ops.addOperationParticipant
            .mockImplementationOnce(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }))
            .mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'OP_FULL', body: { message: 'This operation has no room left.' } }));
        renderA(lantern());
        const picker = await openPicker();
        // Nothing narrows the list: no Add all (never an arbitrary 40 of the org).
        expect(within(picker).queryByRole('button', { name: /^Add all/ })).toBeNull();
        pick(picker, 'Unit', /^Hornet Wing/);
        const all = within(picker).getByRole('button', { name: 'Add all 3 shown' });
        all.focus();
        await act(async () => { fireEvent.click(all); });
        // In turn: the second waits for the first.
        expect(h.ops.addOperationParticipant).toHaveBeenCalledTimes(1);
        expect(within(picker).getByTestId('add-people-batch')).toHaveTextContent('Adding 1 of 3…');
        // Add all goes as it is pressed: the focus is on the line that says how far it got, never the page.
        expect(within(picker).queryByRole('button', { name: /^Add all/ })).toBeNull();
        expect(document.activeElement).toBe(within(picker).getByTestId('add-people-batch'));
        await act(async () => { release(); });
        await waitFor(() => expect(h.ops.addOperationParticipant).toHaveBeenCalledTimes(3));
        expect(h.ops.addOperationParticipant.mock.calls.map((c) => c[1])).toEqual([100, 101, 102]);
        await waitFor(() => expect(within(picker).getByTestId('add-people-batch')).toHaveTextContent('2 of 3 added.'));
        expect(document.activeElement).toBe(within(picker).getByTestId('add-people-batch'));
        const [p100, p101, p102] = within(picker).getAllByTestId('add-people-row');
        expect(within(p100).getByRole('status')).toHaveTextContent('Added');
        expect(within(p101).getByRole('alert')).toHaveTextContent('This operation has no room left.');
        expect(within(p102).getByRole('status')).toHaveTextContent('Added');
        // Only the one refused is left to add, so no Add all for one row; a seat stays the row's own act.
        expect(within(picker).queryByRole('button', { name: /^Add all/ })).toBeNull();
        expect(within(p101).getByRole('button', { name: 'Add Pilot 101' })).toBeInTheDocument();
    });

    it('Closing the picker stops Add all; the rows not yet sent are never sent', async () => {
        h.members = [...h.members, ...pilots(3)];
        h.units = [HORNET];
        eligibleAre([40, 41, 100, 101, 102]);
        let release: () => void = () => undefined;
        h.ops.addOperationParticipant.mockImplementationOnce(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }));
        renderA(lantern());
        const picker = await openPicker();
        pick(picker, 'Unit', /^Hornet Wing/);
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add all 3 shown' })); });
        expect(h.ops.addOperationParticipant).toHaveBeenCalledTimes(1);
        // Done while the first is still going: the picker closes, the first settles, and nothing more goes.
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Done' })); });
        expect(screen.queryByRole('dialog', { name: 'Add people' })).toBeNull();
        await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(h.ops.addOperationParticipant.mock.calls.map((c) => c[1])).toEqual([100]);
    });

    it('A search typed while Add all runs; the rows it hides are not sent, a row added by hand meanwhile is not sent again, and the rows acted on stay in sight', async () => {
        h.members = [...h.members, ...pilots(4)];
        h.units = [HORNET];
        eligibleAre([40, 41, 100, 101, 102, 103]);
        let release: () => void = () => undefined;
        h.ops.addOperationParticipant.mockImplementationOnce(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }));
        renderA(lantern());
        const picker = await openPicker();
        pick(picker, 'Unit', /^Hornet Wing/);
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add all 4 shown' })); });
        expect(h.ops.addOperationParticipant.mock.calls.map((c) => c[1])).toEqual([100]);
        // While the first is going: Pilot 101 is added by hand, then a search narrows the list to Pilot 103 (and Pilot 100, in hand).
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add Pilot 101' })); });
        fireEvent.change(within(picker).getByRole('searchbox', { name: 'Find a member' }), { target: { value: 'pilot 103' } });
        await act(async () => { release(); });
        await waitFor(() => expect(within(picker).getByTestId('add-people-batch')).toHaveTextContent(/added\.$/));
        // Pilot 101 went once (by hand); Pilot 102, hidden by the search, never went.
        expect(h.ops.addOperationParticipant.mock.calls.map((c) => c[1])).toEqual([100, 101, 103]);
        // Every row acted on is still in sight, with its outcome, under a search that matches only Pilot 103.
        expect(named(within(picker).getAllByTestId('add-people-row'))).toEqual(['Pilot 100', 'Pilot 101', 'Pilot 103']);
    });

    it('Add all takes only rows off the roster; someone on it without a seat is neither sent nor counted', async () => {
        // Kael is on the roster with no seat (the turret is open, so he is offered for a seat) and in Hornet Wing.
        h.members = [...h.members.filter((m) => m.id !== 2), { id: 2, name: 'Kael Drexler', unit: HORNET } as never, ...pilots(2)];
        h.units = [HORNET];
        eligibleAre([2, 40, 41, 100, 101]);
        renderA(lantern());
        const picker = await openPicker();
        pick(picker, 'Unit', /^Hornet Wing/);
        expect(within(picker).getAllByTestId('add-people-row').map((r) => r.textContent?.match(/Kael Drexler|Pilot \d+/)?.[0])).toEqual(['Kael Drexler', 'Pilot 100', 'Pilot 101']);
        await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Add all 2 shown' })); });
        await waitFor(() => expect(within(picker).getByTestId('add-people-batch')).toHaveTextContent('2 of 2 added.'));
        expect(h.ops.addOperationParticipant.mock.calls.map((c) => c[1])).toEqual([100, 101]);
    });
});

// ── The roster on the kit filter bar and page footer ───────────────────────────────
describe('the roster on the kit filter bar and page footer', () => {
    /** LANTERN plus `n` more of the host's own, named Crew 01..: a roster past one page. */
    const crowded = (n: number, over: Partial<HydratedOperation> = {}) => {
        const base = lantern(over);
        const extra = Array.from({ length: n }, (_, i) => person(100 + i, `Crew ${String(i + 1).padStart(2, '0')}`));
        return { ...base, participants: [...base.participants, ...extra] } as HydratedOperation;
    };
    const quick = (name: RegExp) => within(screen.getByRole('search', { name: 'Filter the roster' })).getByRole('button', { name });

    it('past six rows: the counted quick row; past twelve a search; 25 a page with the Pager, no Show more', () => {
        renderA(crowded(30));
        expect(screen.getByRole('search', { name: 'Filter the roster' })).toBeInTheDocument();
        expect(quick(/^All 34$/)).toHaveAttribute('aria-pressed', 'true');
        expect(quick(/^No seat 32$/)).toBeInTheDocument();
        expect(screen.getAllByTestId('roster-row')).toHaveLength(25);
        const pager = screen.getByRole('navigation', { name: 'Roster pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('34 members');
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        expect(screen.getAllByTestId('roster-row')).toHaveLength(9);
        expect(screen.queryByRole('button', { name: /Show (all|more)/ })).toBeNull();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find on the roster' }), { target: { value: 'kael' } });
        expect(screen.getAllByTestId('roster-row')).toHaveLength(1);
        expect(screen.getByRole('search', { name: 'Filter the roster' })).toHaveTextContent('1 of 34');
    });

    it('six rows or fewer: no bar (a tile still sets one, and its way back); twelve or fewer: no search', () => {
        renderA(lantern());
        expect(screen.queryByRole('search', { name: 'Filter the roster' })).toBeNull();
        cleanup();
        renderA(crowded(5));
        expect(screen.getByRole('search', { name: 'Filter the roster' })).toBeInTheDocument();
        expect(screen.queryByRole('searchbox', { name: 'Find on the roster' })).toBeNull();
    });

    it("the Org facet shows only while an ally's member is on the roster, and narrows to that org", () => {
        renderA(crowded(4));
        fireEvent.click(screen.getByRole('button', { name: /^Org / }));
        fireEvent.click(within(screen.getByRole('menu', { name: 'Org' })).getByRole('menuitemradio', { name: /Crusader Sec/ }));
        expect(screen.getAllByTestId('roster-row').map((li) => li.getAttribute('data-user'))).toEqual(['9']);
        fireEvent.click(screen.getByRole('button', { name: 'Clear Org' }));
        expect(screen.getAllByTestId('roster-row')).toHaveLength(8);
        cleanup();
        const solo = crowded(4, { isJoint: false, alliedOrgs: [] } as Partial<HydratedOperation>);
        renderA({ ...solo, participants: solo.participants.filter((p) => p.userId !== 9) } as HydratedOperation);
        expect(screen.getByRole('search', { name: 'Filter the roster' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Org / })).toBeNull();
    });

    it("an ally's officer narrows to their own org and acts on those rows only, as before", () => {
        renderA(crowded(4, { viewer: ALLY_OFFICER } as Partial<HydratedOperation>), 50, ALLY);
        fireEvent.click(screen.getByRole('button', { name: /^Org / }));
        fireEvent.click(within(screen.getByRole('menu', { name: 'Org' })).getByRole('menuitemradio', { name: /Host org/ }));
        for (const li of screen.getAllByTestId('roster-row')) {
            expect(within(li).queryByRole('button', { name: /^(Seat|Move|Unseat|Take) / })).toBeNull();
        }
    });

    it("a member's search never reaches the Maybe and Can't names, even ones the read carried", () => {
        renderA(crowded(12, { viewer: MEMBER } as Partial<HydratedOperation>), 2);
        expect(screen.queryByTestId('roster-answers')).toBeNull();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find on the roster' }), { target: { value: 'tam' } });
        expect(screen.getByTestId('roster-no-match')).toHaveTextContent('Nobody matches.');
        expect(document.body).not.toHaveTextContent('Tam Corrin');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find on the roster' }), { target: { value: 'bex' } });
        expect(document.body).not.toHaveTextContent('Bex Roan');
        // The staff read them by name, beside the roster (never as roster rows, never narrowed by its search).
        cleanup();
        renderA(crowded(12));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find on the roster' }), { target: { value: 'tam' } });
        expect(screen.queryAllByTestId('roster-row')).toHaveLength(0);
        expect(within(screen.getByTestId('roster-maybe')).getByText('Tam Corrin')).toBeInTheDocument();
    });

    it('Nobody matches: one way back, the bar\'s Clear all (no second clear in other words)', () => {
        renderA(crowded(12));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find on the roster' }), { target: { value: 'zzz' } });
        expect(screen.getByTestId('roster-no-match')).toHaveTextContent('Nobody matches.');
        expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
        fireEvent.click(within(screen.getByRole('search', { name: 'Filter the roster' })).getAllByRole('button', { name: 'Clear all' })[0]);
        expect(screen.getAllByTestId('roster-row')).toHaveLength(16);
    });

    it('the bar names the order drawn: the lead and the deputies first, then by name', () => {
        renderA(crowded(4));
        expect(screen.getByRole('search', { name: 'Filter the roster' })).toHaveTextContent(/lead and deputies first, then by name/i);
    });

    it('a Not ready filter goes with its pill when a status move stops showing ready', () => {
        const op = crowded(4);
        const { rerender } = renderA(op);
        fireEvent.click(quick(/^Not ready/));
        expect(screen.getAllByTestId('roster-row')).toHaveLength(7);
        const planning = { ...op, status: OperationStatus.Planning } as HydratedOperation;
        rerender(<AdminSection operation={planning} abilities={abilitiesOf(planning, { id: h.me, organizationId: h.org })} orders={[]} timeZone="UTC" />);
        expect(within(screen.getByRole('search', { name: 'Filter the roster' })).queryByRole('button', { name: /^Not ready/ })).toBeNull();
        expect(screen.getAllByTestId('roster-row')).toHaveLength(8);
    });

    it('two allies that read the same are told apart on the Org facet, never two identical choices', () => {
        const base = crowded(4);
        const unnamed = {
            ...base,
            alliedOrgs: [
                { id: 1, operationId: 'op-1', organizationId: ALLY, accepted: true, invitedAt: iso('2026-09-10T10:00:00Z'), profile: null },
                { id: 2, operationId: 'op-1', organizationId: 'org-two', accepted: true, invitedAt: iso('2026-09-10T10:00:00Z'), profile: null },
            ],
            participants: [...base.participants, person(31, 'Second Ally Pilot', {}, 'org-two')],
        } as unknown as HydratedOperation;
        renderA(unnamed);
        fireEvent.click(screen.getByRole('button', { name: /^Org / }));
        const names = within(screen.getByRole('menu', { name: 'Org' })).getAllByRole('menuitemradio').map((m) => m.textContent?.replace(/\d+$/, '').trim());
        expect(names.filter((n) => n?.startsWith('Allied org'))).toEqual(['Allied org · ORGA', 'Allied org · ORGT']);
    });
});
