import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The org's roles first, free text kept, an unlisted role marked ×1, hidden at close
// =============================================================================
// The seat board's Add seat and the create page's Elements and seats (SeatRoleField): the org's seat-role list
// (operationsConfig.seatRoles) is offered first, in its order, each with its weight; any other words are kept as typed
// and sent; a role the list does not hold, matched as the server matches it (cleaned, case-folded, trimmed), is marked
// "not in your list · ×1". While the list is unread nothing is offered or marked (never a claim it cannot make). Once the
// operation has closed a seat's role is fixed (the phase rules), and the field is not drawn.

const h = vi.hoisted(() => ({
    config: null as unknown,
    rpc: vi.fn(),
    createOperation: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'Europe/London', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Me', organizationId: 'org-1' }, hasPermission: (p: string) => ['operations:view', 'operations:create'].includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} }, ensureFleetLoaded: async () => undefined }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operationsConfig: h.config, operationTemplates: [], createOperation: h.createOperation, operations: [],
        claimSeat: vi.fn(), releaseSeat: vi.fn(), assignSeat: vi.fn(), unassignSeat: vi.fn(), bringHull: vi.fn(), withdrawHull: vi.fn(),
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], securityClearances: [] }) }));
vi.mock('../contexts/FleetContext', () => ({ useFleet: () => ({ userShips: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewOperationDetails: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: {} }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: {
    getOperation: vi.fn(),
    getStateSubset: async () => ({ alliancePartners: { for: 'joint_ops', partners: [] } }),
    rpc: async () => { throw new Error('not asked for in this test'); },
} }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <input aria-label="Where" value={value} onChange={(e) => onChange(e.target.value)} />,
}));

const { default: SeatBoard } = await import('../components/views/operations/seats/SeatBoard');
const { default: ElementsEditor } = await import('../components/views/operations/seats/ElementsEditor');
const { default: SeatRoleField } = await import('../components/views/operations/seats/SeatRoleField');
const { default: CreateOperationView } = await import('../components/views/operations/create/CreateOperationView');

const ROLES = [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 10 }, { label: 'Medic', tenths: 12 }];
const iso = (s: string) => new Date(s).toISOString();

function operation(status: OperationStatus): HydratedOperation {
    const slot = (id: number, label: string, extra: Record<string, unknown> = {}) => ({ id, operationId: 'op-1', label, capacity: 1, sortOrder: id, assignments: [], createdAt: iso('2026-09-10T10:00:00Z'), ...extra });
    return {
        id: 'op-1', name: 'OP LANTERN', ownerId: 7, owner: { id: 7, name: 'Rhea' }, organizationId: 'org-1', status,
        type: OperationType.NonCombat, description: 'x', tracksUec: true, totalUec: 0, totalCosts: 0, payoutMode: 'role',
        createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0, isTraining: false,
        limitingMarkers: [], log: [], isJoint: false, commsPlan: [], participants: [],
        viewer: { staff: true, deputy: false, onRoster: true },
        shipSlots: [slot(3, 'Nightjar'), slot(31, 'Seat 1', { parentSlotId: 3, seatRole: 'Pilot' })],
    } as unknown as HydratedOperation;
}

/** The field's offered roles, in order: each option's value and its weight. */
const offeredOf = (input: HTMLElement) => {
    const id = input.getAttribute('list');
    if (!id) return [];
    return [...(document.getElementById(id)?.querySelectorAll('option') ?? [])].map((o) => `${o.value} ${o.label}`);
};
const openAddSeat = async () => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Add seat/ })); });
    return screen.findByRole('dialog', { name: 'Add a seat to Nightjar' });
};

beforeEach(() => {
    h.config = { debriefLockDays: 14, seatRoles: ROLES, hullAllowancePercent: 0 };
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ id: 99 });
    h.createOperation.mockReset();
});
afterEach(cleanup);

describe('a pasted long role stays in the field for the server to refuse', () => {
    it('no maxLength cuts it', async () => {
        render(<SeatBoard operation={operation(OperationStatus.Scheduled)} mode="plan" />);
        const form = await openAddSeat();
        const role = within(form).getByRole('combobox', { name: 'Seat role' });
        expect(role).not.toHaveAttribute('maxlength');
        fireEvent.change(role, { target: { value: 'PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP' } });
        expect(role).toHaveValue('PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP');
    });
});

describe('the seat board\'s Add seat', () => {
    it('offers the org\'s roles first, in the list\'s order with each weight, and keeps free text, marking it ×1', async () => {
        render(<SeatBoard operation={operation(OperationStatus.Scheduled)} mode="plan" />);
        const form = await openAddSeat();
        const role = within(form).getByRole('combobox', { name: 'Seat role' });
        expect(offeredOf(role)).toEqual(['Pilot ×1.5', 'Gunner ×1', 'Medic ×1.2']);
        expect(within(form).queryByTestId('seat-role-unlisted')).toBeNull();
        // A listed role, however it is typed (case, outer spaces, a tag the server strips), is no mark.
        for (const typed of [' pilot ', 'GUNNER', '<b>Medic</b>']) {
            fireEvent.change(role, { target: { value: typed } });
            expect(within(form).queryByTestId('seat-role-unlisted')).toBeNull();
        }
        fireEvent.change(role, { target: { value: 'Quartermaster' } });
        expect(within(form).getByTestId('seat-role-unlisted')).toHaveTextContent(/^not in your list · ×1$/);
        expect(role).toHaveAccessibleDescription('not in your list · ×1');
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add seat' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:add_ship_slot', { operationId: 'op-1', data: { label: 'Seat 2', seatRole: 'Quartermaster', parentSlotId: 3, capacity: 1, sortOrder: 1 } });
    });

    it('while the list is unread nothing is offered and nothing is marked; with no list, no mark either', async () => {
        h.config = { debriefLockDays: 14 };
        render(<SeatBoard operation={operation(OperationStatus.Active)} mode="live" />);
        let form = await openAddSeat();
        let role = within(form).getByRole('textbox', { name: 'Seat role' });
        expect(role).not.toHaveAttribute('list');
        fireEvent.change(role, { target: { value: 'Quartermaster' } });
        expect(within(form).queryByTestId('seat-role-unlisted')).toBeNull();
        cleanup();
        h.config = { debriefLockDays: 14, seatRoles: [], hullAllowancePercent: 0 };
        render(<SeatBoard operation={operation(OperationStatus.Active)} mode="live" />);
        form = await openAddSeat();
        role = within(form).getByRole('textbox', { name: 'Seat role' });
        fireEvent.change(role, { target: { value: 'Quartermaster' } });
        expect(within(form).queryByTestId('seat-role-unlisted')).toBeNull();
    });

    it('is not drawn once the operation has closed (the staff included)', () => {
        render(<SeatBoard operation={operation(OperationStatus.Concluded)} mode="plan" />);
        expect(screen.queryByRole('combobox', { name: 'Seat role' })).toBeNull();
        expect(screen.queryByRole('textbox', { name: 'Seat role' })).toBeNull();
    });

    it('the field itself draws nothing for a closed operation, whatever it is handed', () => {
        const { container } = render(<SeatRoleField value="Pilot" onChange={() => undefined} roles={ROLES} closed aria-label="Seat role" />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe('the create page\'s Elements and seats', () => {
    it('each seat\'s role offers the list first and marks an unlisted one; the words typed reach the draft', () => {
        const onChange = vi.fn();
        const elements = [{ key: 'e1', label: 'NIGHTJAR', seats: [{ key: 's1', label: 'Seat 1', role: 'Scout' }, { key: 's2', label: 'Seat 2', role: 'medic' }] }];
        render(<ElementsEditor elements={elements as never} onChange={onChange} seatRoles={ROLES} />);
        const first = screen.getByRole('combobox', { name: 'Role of seat 1' });
        expect(offeredOf(first)).toEqual(['Pilot ×1.5', 'Gunner ×1', 'Medic ×1.2']);
        const marks = screen.getAllByTestId('seat-role-unlisted');
        expect(marks).toHaveLength(1);
        expect(first).toHaveAccessibleDescription('not in your list · ×1');
        fireEvent.change(first, { target: { value: 'Scout lead' } });
        expect(onChange).toHaveBeenCalledWith([{ ...elements[0], seats: [{ ...elements[0].seats[0], role: 'Scout lead' }, elements[0].seats[1]] }]);
    });

    it('the wizard hands the org\'s list to its seats', async () => {
        render(<CreateOperationView />);
        const click = async (name: RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
        await click(/From scratch/);
        fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'OP LANTERN' } });
        await click(/^Next/);
        await click(/^Next/);
        await click(/Add an element/);
        await click(/^Add a seat$/);
        expect(offeredOf(screen.getByRole('combobox', { name: 'Role of seat 1' }))).toEqual(['Pilot ×1.5', 'Gunner ×1', 'Medic ×1.2']);
    });
});
