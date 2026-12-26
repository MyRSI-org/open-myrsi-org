import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import type { DutyElementWire, FleetHull } from '../types';

// =============================================================================
// The ship a crew flies and the member's own seat (components/shared/duty/CrewShip.tsx), as Your crew and the crew branch
// draw them. The control is drawn only where duty:set_hull would take it; the ships are read when the picker opens, from a
// read the viewer already has; what setting one does is said first; a refusal is said in the server's words.
// =============================================================================

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    setCrewShip: vi.fn(),
    setCrewSeat: vi.fn(),
    getStateSubset: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            hasPermission: (p: string) => permissionSatisfied(h.permissions, p),
            formCrew: vi.fn(), joinCrew: vi.fn(), leaveCrew: vi.fn(), setCrewShip: h.setCrewShip, setCrewSeat: h.setCrewSeat,
        }),
    };
});
vi.mock('../contexts/useShellFlags', () => ({ useShellFlags: () => ({ isTogglingDuty: false }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset } }));

const { CrewShip, CrewSeat } = await import('../components/shared/duty/CrewShip');
const CrewBranch = (await import('../components/shared/duty/CrewBranch')).default;
const { shipChoices } = await import('../components/shared/duty/crewShips');

const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as const;
const hull = (over: Partial<FleetHull>): FleetHull => ({
    id: 1, ownerId: 5, owner: { id: 5, name: 'Me', avatarUrl: null }, orgOwned: false, mine: true, name: null, ship: { name: 'Cutlass Red' },
    condition: 'flyable', lentOut: false, archived: null, ...over,
} as FleetHull);
const MINE = hull({ id: 1, name: 'Kestrel' });
const ORGS = hull({ id: 3, ownerId: null, owner: null, orgOwned: true, mine: false, name: 'Mercy', ship: { name: 'Apollo' } as FleetHull['ship'] });
const THEIRS = hull({ id: 2, ownerId: 8, owner: { id: 8, name: 'Nova', avatarUrl: null }, mine: false, name: 'Swift' });
const read = (rows: FleetHull[], over: Record<string, unknown> = {}) => ({ hulls: { status: 'ok', rows, ...over } });
const crew = (over: Partial<DutyElementWire> = {}): DutyElementWire => ({
    id: 'e1', kind: 'crew', callsign: 'Rescue 1', capability: null, state: 'free', standsDownAt: '2026-12-23T22:00:00.000Z', net: null, hull: null,
    members: [{ shiftId: 's1', seat: 'pilot', isLead: true }, { shiftId: 's9', seat: 'crew', isLead: false }], ...over,
});
const solo = (over: Partial<DutyElementWire> = {}) => crew({ id: 'e9', kind: 'solo', callsign: null, members: [{ shiftId: 's9', seat: 'pilot', isLead: true }], ...over });
const flying = (x: FleetHull | null) => ({ until: '2026-12-23T22:00:00.000Z', hull: x });

const draw = (element: DutyElementWire, canSet = true) => render(<CrewShip element={element} prefs={PREFS} canSet={canSet} />);
const openPicker = async (name = 'Set ship') => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const pick = async (id: number) => {
    fireEvent.change(screen.getByLabelText('Ship'), { target: { value: String(id) } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Book and set' })); });
};

beforeEach(() => {
    vi.clearAllMocks();
    h.permissions = ['user:toggle_duty', 'fleet:view', 'fleet:manage_own'];
    h.setCrewShip.mockResolvedValue({ answer: {}, reads: 0, board: Promise.resolve() });
    h.setCrewSeat.mockResolvedValue({ answer: {}, reads: 0, board: Promise.resolve() });
    h.getStateSubset.mockImplementation(async (s: string) => (s === 'fleet_register' ? read([MINE, ORGS, THEIRS]) : read([MINE])));
});

describe('the ship: who is offered it', () => {
    it.each([
        ['the board sent no ship at all (Fleet off, or no fleet:view)', crew({ hull: undefined }), [], true],
        ['a member who may not hold a shift', crew(), [], false],
        ['a member with no ships of their own to set (no fleet:manage_own)', crew(), ['user:toggle_duty', 'fleet:view'], true],
        ['a ship another member lent', crew({ hull: flying(THEIRS) }), [], true],
        ['a ship this viewer may not see', crew({ hull: flying(null) }), [], true],
    ])('no control: %s', (_name, element, perms, canSet) => {
        if (perms.length > 0) h.permissions = perms;
        draw(element, canSet);
        expect(screen.queryByRole('button')).toBeNull();
        expect(h.getStateSubset).not.toHaveBeenCalled();
    });

    it('nothing at all where the board sent no ship, and none for a member alone who can set none', () => {
        expect(draw(crew({ hull: undefined })).container).toBeEmptyDOMElement();
        h.permissions = ['user:toggle_duty', 'fleet:view'];
        expect(draw(solo()).container).toBeEmptyDOMElement();
    });

    it("fleet staff change a ship another member lent; its owner changes their own", () => {
        h.permissions = ['user:toggle_duty', 'fleet:manage'];
        const staff = draw(crew({ hull: flying(THEIRS) }));
        expect(screen.getByTestId('your-crew-hull')).toHaveTextContent('Swift');
        expect(screen.getByTestId('your-crew-hull')).toHaveTextContent('Nova’s · Booked until 22:00');
        expect(screen.getByRole('button', { name: 'Change ship' })).toBeInTheDocument();
        staff.unmount();
        h.permissions = ['user:toggle_duty', 'fleet:view', 'fleet:manage_own'];
        draw(crew({ hull: flying(MINE) }));
        expect(screen.getByRole('button', { name: 'Change ship' })).toBeInTheDocument();
    });
});

describe('the ship: the picker', () => {
    it("reads the member's own hangar only once it opens, says what setting books, and sends the ship's id", async () => {
        draw(crew());
        expect(h.getStateSubset).not.toHaveBeenCalled();
        await openPicker();
        expect(h.getStateSubset.mock.calls).toEqual([['fleet_hangar']]);
        expect(screen.getByTestId('crew-ship-books')).toHaveTextContent('Setting a ship books it until the crew stands down, now due at 22:00. Nobody else can book it until then. Your own ship is freed sooner if you leave the crew or go off duty.');
        expect(within(screen.getByLabelText('Ship')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Pick a ship', 'Kestrel · Cutlass Red']);
        await pick(1);
        expect(h.setCrewShip.mock.calls).toEqual([[1]]);
        expect(screen.queryByTestId('crew-ship-form')).toBeNull();
        expect(screen.getByRole('button', { name: 'Set ship' })).toHaveFocus();
    });

    it("fleet staff read the register: the org's ships and their own, never another member's", async () => {
        h.permissions = ['user:toggle_duty', 'fleet:manage'];
        draw(crew());
        await openPicker();
        expect(h.getStateSubset.mock.calls).toEqual([['fleet_register']]);
        const select = screen.getByLabelText('Ship');
        expect([...select.querySelectorAll('optgroup')].map((g) => [g.label, g.textContent])).toEqual([['Yours', 'Kestrel · Cutlass Red'], ['The org’s', 'Mercy · Apollo']]);
        expect(select).not.toHaveTextContent('Swift');
    });

    it('a refusal is said on the field in the server’s words, and the picker stays', async () => {
        h.setCrewShip.mockRejectedValue(new Error('That hull is already booked then.'));
        draw(crew());
        await openPicker();
        await pick(1);
        expect(screen.getByRole('alert')).toHaveTextContent('That hull is already booked then.');
        expect(screen.getByTestId('crew-ship-form')).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('nothing picked: said, and nothing sent', async () => {
        draw(crew());
        await openPicker();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Book and set' })); });
        expect(screen.getByRole('alert')).toHaveTextContent('Pick a ship.');
        expect(h.setCrewShip).not.toHaveBeenCalled();
    });

    it('a read that fails is said with Try again, never as no ships', async () => {
        h.getStateSubset.mockRejectedValueOnce(new Error('down'));
        draw(crew());
        await openPicker();
        expect(screen.getByText('The ships couldn’t be read.')).toBeInTheDocument();
        expect(screen.queryByText(/no ship to set/)).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(screen.getByLabelText('Ship')).toBeInTheDocument();
    });

    it('Take it off sends null, and works with no other ship to set', async () => {
        draw(crew({ hull: flying(MINE) }));
        await openPicker('Change ship');
        expect(screen.getByText('There is no other ship to set.')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take it off' })); });
        expect(h.setCrewShip.mock.calls).toEqual([[null]]);
    });

    it('leaves out what the server always refuses: retired, destroyed, lent out, and the one already set', () => {
        const rows = [MINE, hull({ id: 4, archived: { at: null, reason: 'sold' } }), hull({ id: 5, condition: 'destroyed' }), hull({ id: 6, lentOut: true }), hull({ id: 7, condition: 'needs_work' }), ORGS, THEIRS];
        expect(shipChoices(read(rows), false, 1)?.rows).toEqual([{ id: 7, org: false, label: 'Cutlass Red · Needs work' }]);
        expect(shipChoices(read(rows, { hullsMeta: { saturated: true, returned: 7 } }), true, 1)).toMatchObject({ first: 7, rows: [{ id: 7 }, { id: 3, org: true }] });
        expect(shipChoices({ hulls: { status: 'unavailable' } }, false, null)).toBeNull();
        expect(shipChoices(null, false, null)).toBeNull();
    });
});

describe('the seat', () => {
    const seat = () => render(<CrewSeat crew={crew()} myShiftId="s9" />);
    const flyIt = async () => { await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Pilot' })); }); };

    it('the member changes their own seat', async () => {
        seat();
        expect(screen.getByRole('radio', { name: 'Crew' })).toBeChecked();
        await flyIt();
        expect(h.setCrewSeat.mock.calls).toEqual([['pilot']]);
    });

    it('a second pilot is refused in the server’s words, and the seat reads as it was', async () => {
        h.setCrewSeat.mockRejectedValue(new Error('Someone else is flying.'));
        seat();
        await flyIt();
        expect(screen.getByRole('alert')).toHaveTextContent('Someone else is flying.');
        expect(screen.getByRole('radio', { name: 'Crew' })).toBeChecked();
    });
});

describe('the crew branch carries both (the header, Dispatch’s Crews)', () => {
    const branch = (mine: DutyElementWire) => render(
        <CrewBranch elements={[mine]} mine={mine} myShiftId="s9" prefs={PREFS} unknown={false} busy={false} onForm={vi.fn()} onJoin={vi.fn()} onLeave={vi.fn()} />,
    );

    it('crewed: the ship and the seat', () => {
        branch(crew());
        const mine = within(screen.getByTestId('duty-my-crew'));
        expect(mine.getByRole('button', { name: 'Set ship' })).toBeInTheDocument();
        expect(mine.getByRole('radiogroup', { name: 'Your seat' })).toBeInTheDocument();
    });

    it('alone: their own ship until they go off duty, and no seat', async () => {
        branch(solo());
        await openPicker();
        expect(screen.getByTestId('crew-ship-books')).toHaveTextContent('Setting a ship books it until you go off duty, now due at 22:00. Nobody else can book it until then. It is freed sooner if you form or join a crew.');
        expect(screen.queryByRole('radiogroup')).toBeNull();
        expect(screen.getByRole('button', { name: 'Form a crew' })).toBeInTheDocument();
    });
});
