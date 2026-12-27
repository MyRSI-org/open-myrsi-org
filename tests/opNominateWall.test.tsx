import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import type { HydratedOperation } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';
import { NOW, participant, thresher } from './fixtures/opShellFixtures';

// =============================================================================
// Nominate on the wall and the wall's seat drawer, behaviour
// =============================================================================
// For the host's staff and deputies while it runs; on a member of this org, never a guest, never the officer themself. One
// line of why, the server's cap in the server's words. Pressed, the control is the mark: the nominator has no read of it.

const h = vi.hoisted(() => ({ rpc: vi.fn(async () => ({ nominated: true, already: false, nominationId: 'n-1' }) as unknown), clientRoleId: 99 as number | null }));

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, organizationId: 'org-1' }, hasPermission: () => false }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} } }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operationsConfig: null }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ dutyMode: 'off', shiftFor: () => null, members: [], clientRoleId: h.clientRoleId }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => null }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => null }));
vi.mock('../components/views/operations/OpDiscordChannel', () => ({ OpChannelPeople: () => null }));

// Live's Desk is the wall for the run staff: its readiness rows, and the Command bar's Seat someone.
const { default: RunPhase } = await import('../components/views/operations/run/RunPhase');
const CommanderWall = ({ operation, abilities, timeZone }: { operation: HydratedOperation; abilities: ReturnType<typeof abilitiesOf>; timeZone: string; nowMs: number }) => (
    <RunPhase operation={operation} abilities={abilities} timeZone={timeZone} onGoTo={() => undefined} />
);

const STAFF = { staff: true, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: true };
const guest = () => participant(-41, { guest: { handle: 'Sparrow', orgCode: 'CV', certifications: null }, user: { id: -41, name: 'Sparrow · CV' } });

function wall(over: Partial<HydratedOperation> = {}, me: { id: number; organizationId: string } = { id: 1, organizationId: 'org-1' }) {
    const op = thresher({ viewer: STAFF, ...over });
    render(<CommanderWall operation={op} abilities={abilitiesOf(op, me)} timeZone="UTC" nowMs={NOW} />);
    return op;
}
const nominateOn = (name: string) => screen.queryByRole('button', { name: `Nominate ${name}` });

beforeEach(() => {
    h.clientRoleId = 99;
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({ nominated: true, already: false, nominationId: 'n-1' }));
});
afterEach(cleanup);

describe('who may nominate whom', () => {
    it("the staff, on a member: every row but the officer's own", () => {
        wall();
        expect(nominateOn('Kael Drexler')).toBeInTheDocument();
        expect(nominateOn('Rhea Voss')).toBeNull();
    });

    it('a deputy too', () => {
        wall({ viewer: DEPUTY });
        expect(nominateOn('Kael Drexler')).toBeInTheDocument();
    });

    it('a member on the system Client role is not offered, by the role id; a role that cannot be placed offers no press', () => {
        const base = thresher();
        const kaelAClient = base.participants.map((p) => (p.user?.name === 'Kael Drexler' ? { ...p, user: { ...p.user, roleId: 99 } } : p));
        const { unmount } = render(<CommanderWall operation={thresher({ viewer: STAFF, participants: kaelAClient })} abilities={abilitiesOf(thresher({ viewer: STAFF }), { id: 1, organizationId: 'org-1' })} timeZone="UTC" nowMs={NOW} />);
        expect(screen.getAllByText('Kael Drexler').length).toBeGreaterThan(0);
        expect(nominateOn('Kael Drexler')).toBeNull();
        unmount();
        h.clientRoleId = null;
        wall();
        expect(screen.queryAllByRole('button', { name: /^Nominate / })).toEqual([]);
    });

    it("an ally's guest on the roster is not offered", () => {
        const base = thresher();
        wall({ participants: [...base.participants, guest()] });
        expect(screen.getByText(/Sparrow/)).toBeInTheDocument();
        expect(nominateOn('Sparrow · CV')).toBeNull();
    });

    it("the wall of an operation the viewer's org does not host offers nobody", () => {
        wall({ viewer: DEPUTY }, { id: 1, organizationId: 'org-ally' });
        expect(screen.queryByTestId('nominate')).toBeNull();
    });

    it('someone who is neither staff nor a deputy is offered nothing, should the wall ever reach them', () => {
        wall({ viewer: { staff: false, deputy: false, onRoster: true } });
        expect(screen.queryByTestId('nominate')).toBeNull();
    });
});

describe('one operation per mount: a bell or a search link between two live walls', () => {
    const ME = { id: 1, organizationId: 'org-1' };
    const opA = () => thresher({ viewer: STAFF, id: 'op-a' });
    const opB = () => thresher({ viewer: STAFF, id: 'op-b', name: 'Second' });
    const mark = () => screen.queryByRole('img', { name: 'Kael Drexler is nominated' });
    const nominate = () => {
        fireEvent.click(nominateOn('Kael Drexler')!);
        const form = screen.getByTestId('nominate-form');
        fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Held the rear screen' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Nominate' }));
    };

    it('a nomination on A is not drawn on B, where the commander can still make it and it names B', async () => {
        const view = render(<CommanderWall operation={opA()} abilities={abilitiesOf(opA(), ME)} timeZone="UTC" nowMs={NOW} />);
        nominate();
        expect(await screen.findByRole('img', { name: 'Kael Drexler is nominated' })).toBeInTheDocument();

        view.rerender(<CommanderWall operation={opB()} abilities={abilitiesOf(opB(), ME)} timeZone="UTC" nowMs={NOW} />);
        expect(mark()).toBeNull();
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenLastCalledWith('operation:nominate_award', expect.objectContaining({ operationId: 'op-a' }));

        nominate();
        await waitFor(() => expect(h.rpc).toHaveBeenLastCalledWith('operation:nominate_award', expect.objectContaining({ operationId: 'op-b', targetUserId: 2 })));
        expect(await screen.findByRole('img', { name: 'Kael Drexler is nominated' })).toBeInTheDocument();
    });

    it('the same operation handed back (a refetch, the clock) keeps the mark', async () => {
        const view = render(<CommanderWall operation={opA()} abilities={abilitiesOf(opA(), ME)} timeZone="UTC" nowMs={NOW} />);
        nominate();
        expect(await screen.findByRole('img', { name: 'Kael Drexler is nominated' })).toBeInTheDocument();
        view.rerender(<CommanderWall operation={opA()} abilities={abilitiesOf(opA(), ME)} timeZone="UTC" nowMs={NOW + 60_000} />);
        expect(mark()).toBeInTheDocument();
        expect(nominateOn('Kael Drexler')).toBeNull();
    });
});

describe('the line of why', () => {
    const open = (name: string) => {
        fireEvent.click(nominateOn(name)!);
        return screen.getByTestId('nominate-form');
    };
    const why = (form: HTMLElement, text: string) => fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: text } });
    const send = (form: HTMLElement) => fireEvent.click(within(form).getByRole('button', { name: 'Nominate' }));

    it('sends the member and the line, then the control is the mark', async () => {
        const op = wall();
        const form = open('Kael Drexler');
        why(form, 'Held the rear screen');
        send(form);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:nominate_award', { operationId: op.id, targetUserId: 2, why: 'Held the rear screen' }));
        expect(await screen.findByRole('img', { name: 'Kael Drexler is nominated' })).toBeInTheDocument();
        expect(nominateOn('Kael Drexler')).toBeNull();
    });

    it('nothing written, or over the cap, is refused in the server\'s words with no request and never cut', async () => {
        wall();
        const form = open('Kael Drexler');
        send(form);
        expect(await within(form).findByTestId('nominate-error')).toHaveTextContent('Enter a reason, up to 120 characters.');
        const long = 'x'.repeat(121);
        why(form, long);
        send(form);
        expect(within(form).getByTestId('nominate-error')).toHaveTextContent('Enter a reason, up to 120 characters.');
        expect((within(form).getByRole('textbox', { name: 'Reason' }) as HTMLInputElement).value).toBe(long);
        expect(within(form).getByText('121 / 120')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it("the server's refusal is shown and the control stays", async () => {
        h.rpc.mockRejectedValueOnce(new Error("Only your own org's members on this operation's roster can be nominated."));
        wall();
        const form = open('Kael Drexler');
        why(form, 'Held the rear screen');
        send(form);
        expect(await within(form).findByTestId('nominate-error')).toHaveTextContent('can be nominated');
        expect(nominateOn('Kael Drexler')).toBeInTheDocument();
    });

    it('a second press by the same officer answers already: the mark, the same as the first', async () => {
        h.rpc.mockResolvedValueOnce({ nominated: true, already: true, nominationId: null });
        wall();
        const form = open('Kael Drexler');
        why(form, 'Held the rear screen');
        send(form);
        expect(await screen.findByRole('img', { name: 'Kael Drexler is nominated' })).toBeInTheDocument();
    });
});

describe("the wall's seat drawer", () => {
    it("a seat's holder on the system Client role carries no Nominate, by the role id", async () => {
        const base = thresher();
        wall({ shipSlots: base.shipSlots, participants: base.participants.map((p) => (p.user?.name === 'Kael Drexler' ? { ...p, user: { ...p.user, roleId: 99 } } : p)) });
        fireEvent.click(screen.getByTestId('wall-seat'));
        const drawer = await screen.findByTestId('seat-drawer');
        expect(within(drawer).getByRole('button', { name: 'Nominate Mira Sovik' })).toBeInTheDocument();
        expect(within(drawer).queryByRole('button', { name: 'Nominate Kael Drexler' })).toBeNull();
    });

    it("a seat's holder carries Nominate, not the officer's own seat, and what was nominated there stays marked on the wall", async () => {
        const base = thresher();
        wall({ shipSlots: base.shipSlots });
        fireEvent.click(screen.getByTestId('wall-seat'));
        const drawer = await screen.findByTestId('seat-drawer');
        // Holders on the seat fixture: Kael (2), Mira (3), Ida-the-roster's 9 and 7.
        const kael = within(drawer).getByRole('button', { name: 'Nominate Kael Drexler' });
        fireEvent.click(kael);
        const form = screen.getByTestId('nominate-form');
        fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Held the rear screen' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Nominate' }));
        await waitFor(() => expect(within(drawer).getAllByTestId('nominated-mark').length).toBeGreaterThan(0));
        // The seat board opens in the Desk's place (direction B); Done brings the Desk back, and its readiness row hears it
        // too: one set of marks for this visit.
        fireEvent.click(within(drawer).getByRole('button', { name: 'Done' }));
        expect(screen.getByRole('img', { name: 'Kael Drexler is nominated' })).toBeInTheDocument();
    });
});
