import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';

// =============================================================================
// Withdrawing (#26) is changing your answer — one place to do it, the intent bar
// =============================================================================
// Before the rework, Admin & Logistics drew its own "Leave the operation" for a member on the roster without a seat.
// Joining needs no seat now: I'm in / Maybe / Can't are the intent bar's, on every tab, and Can't is the withdraw
// (operation:set_intent → the member's own leave, held to selfLeaveBlock on the server; its refusals are the bar's —
// tests/opIntentBar.test.tsx). A second Leave on A would be a second pattern for one act, so A draws none; what A
// keeps for the member is their own row: where they sit, and ready before go-live.

const ME = 5;

const h = vi.hoisted(() => ({ leaveOperation: vi.fn(async () => undefined), toggleParticipantReady: vi.fn(async () => undefined) }));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', organizationId: 'org-1' }, hasPermission: () => false }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ leaveOperation: h.leaveOperation, toggleParticipantReady: h.toggleParticipantReady, removeOperationParticipant: vi.fn(), assignSeat: vi.fn(), unassignSeat: vi.fn() }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: () => <div data-testid="seat-board" /> }));

const { AdminSection } = await import('../components/views/operations/plan/AdminSection');

const opWith = (status: OperationStatus, attendanceStatus: string | undefined, over: Record<string, unknown> = {}): HydratedOperation => {
    const me = { userId: ME, user: { id: ME, name: 'Pilot Five', organizationId: 'org-1' }, timeJoined: '2026-09-01T00:00:00Z', timeLeft: null, isReady: false, attendanceStatus, rsvpStatus: 'Accepted' };
    return {
        id: '0c0c0c0c-0000-4000-8000-000000000003', name: 'KESTREL', status, ownerId: 99, owner: { id: 99, name: 'Cdr Vale' }, organizationId: 'org-1',
        scheduledStart: '2026-10-01T18:00:00Z', participants: [me], log: [], tasks: [], logistics: [], shipSlots: [],
        viewer: { staff: false, deputy: false, onRoster: true },
        ...over,
    } as unknown as HydratedOperation;
};

const renderA = (op: HydratedOperation) =>
    render(<AdminSection operation={op} abilities={abilitiesOf(op, { id: ME, organizationId: 'org-1' })} orders={[]} timeZone="UTC" />);
const leave = () => screen.queryByRole('button', { name: /^Leave/ });

beforeEach(() => { cleanup(); h.leaveOperation.mockClear(); h.toggleParticipantReady.mockClear(); });
afterEach(cleanup);

describe("withdrawing is the intent bar's Can't: A draws no Leave of its own", () => {
    it.each([
        ['Planning', OperationStatus.Planning, undefined],
        ['Scheduled', OperationStatus.Scheduled, 'Registered'],
        ['Scheduled, over a No Show mark', OperationStatus.Scheduled, 'No Show'],
        ['Active', OperationStatus.Active, 'Registered'],
        ['Concluded', OperationStatus.Concluded, 'Attended'],
    ])('%s: no Leave on A, and nothing is sent', (_label, status, mark) => {
        renderA(opWith(status, mark));
        // Vacuity: A rendered, with the member on the roster.
        expect(screen.getByTestId('seat-board')).toBeInTheDocument();
        expect(screen.getAllByTestId('roster-row')).toHaveLength(1);
        expect(leave()).toBeNull();
        expect(h.leaveOperation).not.toHaveBeenCalled();
    });

    it('their own row says where they sit, or that they are in without a seat', () => {
        renderA(opWith(OperationStatus.Scheduled, 'Registered'));
        expect(screen.getByTestId('roster-me')).toHaveTextContent("You're in · No seat");
    });
});
