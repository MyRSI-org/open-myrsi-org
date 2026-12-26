import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, User } from '../types';

// =============================================================================
// AddResponderModal ("Crew") on the kit Modal: on duty joins, off duty is ASKED
// =============================================================================
// Rendered REAL against mocked hooks. What is pinned, by driving the dialog:
//   - an on-duty row adds through `request:add_responder`; an assigned on-duty row removes
//     through `request:remove_responder`; each is its own write.
//   - an off-duty row carries an Ask, not a toggle: ONE `askResponder(requestId, memberId)`
//     call, no responder write, then the row reads ASKED with no second control and no toast
//     (the row is the answer); a refused ask is the dialog's alert and the Ask stays;
//   - the Ask reads the server's `{ asked }`: `{ asked: false }` (an open ask already exists)
//     says "Already asked. It's still in their rail." in a line and STILL marks the row; a
//     result without the flag reads as asked;
//   - the Ask renders ONLY for `request:manage_responders`: the request lead and a
//     `request:set_lead` holder without it get the read-only off-duty expander — no ask
//     row, no Ask button, nothing that would 403 — while their on-duty add still works.
//   - an off-duty member already on the crew reads ON CREW and cannot be asked;
//   - the crew chips: the lead wears the crown, a chip removes; a viewer without
//     `request:manage_responders` (and not the lead) gets a PLAIN chip for themselves — not a
//     disabled button — and a click on their own on-duty row writes nothing;
//   - the lead select is the `request:set_lead` gate with a crew, and writes `setLeadResponder`;
//   - Done closes; a refused add is the dialog's alert.

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member' } as Record<string, unknown>,
    members: [] as User[],
    shifts: [] as DutyShiftWire[],
    addToast: vi.fn(),
    addResponder: vi.fn(),
    removeResponder: vi.fn(),
    setLeadResponder: vi.fn(),
    askResponder: vi.fn(),
    // The dispatcher's bring on through the session's duty writer; the Client role id and the duty mode it reads.
    bringOnDuty: vi.fn(),
    clientRoleId: undefined as number | undefined,
    dutyMode: 'availability' as string,
    refreshRequests: vi.fn(),
    // The requests slice the paint lies over: one stable object per test (a new object is a new read).
    slice: [] as unknown[],
}));

/** The crew writes go out through `rpcAction` now; each routes to the old spy so the payloads read the same. */
const routeRpc = (action: string, payload: { requestId: string; memberId?: number }): Promise<unknown> => {
    if (action === 'request:add_responder') return h.addResponder(payload.requestId, payload.memberId);
    if (action === 'request:remove_responder') return h.removeResponder(payload.requestId, payload.memberId);
    if (action === 'request:set_lead') return h.setLeadResponder(payload.requestId, payload.memberId);
    return Promise.reject(new Error(`unexpected ${action}`));
};
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: routeRpc, refreshRequests: h.refreshRequests, hydratedServiceRequests: h.slice }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: (p: string) => h.permissions.has(p), bringOnDuty: h.bringOnDuty }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        allUsers: h.members,
        units: [],
        ranks: [],
        shifts: h.shifts,
        dutyMode: h.dutyMode,
        clientRoleId: h.clientRoleId,
        onDutyCount: h.shifts.length,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
    }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ askResponder: h.askResponder }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast }),
}));

import AddResponderModal from '../components/modals/AddResponderModal';
import MemberPicker from '../components/shared/MemberPicker';

// --- fixtures -------------------------------------------------------------------

const member = (id: number, name: string): User => ({
    id,
    name,
    rsiHandle: name.toLowerCase().replace(/\s+/g, '_'),
    avatarUrl: '/a.png',
    isDuty: false,
    role: 'Member',
    reputation: 50,
    rank: { id: 1, name: 'Ensign', sortOrder: 1 },
    specializations: [],
} as unknown as User);

const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const PAST_END = new Date(Date.now() - 5 * 60 * 1000).toISOString();

const shift = (userId: number, state: DutyShiftWire['state'], endsAt: string = state === 'lapsed' ? PAST_END : LIVE_END): DutyShiftWire => ({
    id: `shift-${userId}`,
    userId,
    capability: null,
    startedAt: STARTED,
    endsAt,
    toppedUpAt: null,
    endedAt: state === 'lapsed' ? endsAt : null,
    endedReason: state === 'lapsed' ? 'expired' : null,
    clearedBy: null,
    state,
});

const ADA = member(1, 'Ada Available');
const BOB = member(2, 'Bob Lapsed');
const CAL = member(3, 'Cal Flagged');
const DEE = member(4, 'Dee Tasked');
const SELF = member(5, 'Pilot Five');

/** Ada, Dee and the viewer live; Bob lapsed; Cal with no row. */
const seedBoard = () => {
    h.members = [ADA, BOB, CAL, DEE, SELF];
    h.shifts = [shift(1, 'available'), shift(2, 'lapsed'), shift(4, 'tasked'), shift(5, 'available')];
};

const request = (assigned: User[] = [], leadResponderId?: number) => ({
    id: 'SR-A1B2C3',
    serviceType: 'Medical',
    location: 'Lorville',
    status: 'Accepted',
    urgency: 'Medium',
    assignedMembers: assigned,
    assignedMemberIds: assigned.map(m => m.id),
    leadResponderId,
} as never);

const onClose = vi.fn();
const renderModal = (assigned: User[] = [], leadResponderId?: number) =>
    render(<AddResponderModal isOpen onClose={onClose} request={request(assigned, leadResponderId)} />);

/** The picker's own list — the lead <select>'s <option>s share the role, so rows are read inside it. */
const picker = (): HTMLElement => {
    const el = document.getElementById('member-picker-list');
    if (!el) throw new Error('the picker did not render its list');
    return el;
};
const pickerOption = (name: RegExp) => within(picker()).getByRole('option', { name });

const askRowOf = (name: string): HTMLElement => {
    const row = screen.getAllByTestId('ask-row').find(r => r.textContent?.includes(name));
    if (!row) throw new Error(`no ask row for ${name}`);
    return row;
};

/** Expand the off-duty section and search `term` until `name`'s ask row has rendered (the search is debounced). */
const revealOffDuty = async (term: string, name: string) => {
    fireEvent.click(screen.getByRole('button', { name: /off duty \(/i }));
    fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: term } });
    await waitFor(() => askRowOf(name));
};

beforeEach(() => {
    h.permissions = new Set(['request:manage_responders', 'request:set_lead']);
    h.currentUser = { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member' };
    h.members = [];
    h.shifts = [];
    vi.clearAllMocks();
    h.addResponder.mockResolvedValue(undefined);
    h.removeResponder.mockResolvedValue(undefined);
    h.setLeadResponder.mockResolvedValue(undefined);
    h.refreshRequests.mockResolvedValue(undefined);
    h.slice = [];
    // The context's contract: the server's `{ asked }` comes back after the refresh.
    h.askResponder.mockResolvedValue({ asked: true });
    h.bringOnDuty.mockResolvedValue(undefined);
    h.clientRoleId = undefined;
    h.dutyMode = 'availability';
});
afterEach(cleanup);

describe('AddResponderModal — the dialog and the crew chips', () => {
    it('is the kit dialog titled Crew, counts the crew, crowns the lead, and a chip removes through removeResponder', async () => {
        seedBoard();
        renderModal([ADA, DEE], 1);
        expect(document.querySelector('dialog')?.open).toBe(true);
        expect(screen.getByText('Service request')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'Crew' })).toBeInTheDocument();
        expect(screen.getByTestId('crew-count')).toHaveTextContent('Crew · 2');

        const leadChip = screen.getByRole('button', { name: 'Remove Ada Available (lead)' });
        expect(leadChip.querySelector('.fa-crown')).not.toBeNull();
        const plainChip = screen.getByRole('button', { name: 'Remove Dee Tasked' });
        expect(plainChip.querySelector('.fa-crown')).toBeNull();

        fireEvent.click(plainChip);
        await waitFor(() => expect(h.removeResponder).toHaveBeenCalledWith('SR-A1B2C3', 4));
        expect(h.removeResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('says so when the crew is empty, and Done closes', () => {
        seedBoard();
        renderModal([]);
        expect(screen.getByText('No crew yet. Pick from the on-duty list below.')).toBeInTheDocument();
        expect(screen.queryByText(/click a chip to remove/i)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('AddResponderModal — on duty joins at once', () => {
    it('an on-duty row adds through addResponder; an assigned on-duty row removes', async () => {
        seedBoard();
        renderModal([ADA]);
        expect(pickerOption(/Ada Available/i)).toHaveAttribute('aria-selected', 'true');
        fireEvent.click(pickerOption(/Dee Tasked/i));
        await waitFor(() => expect(h.addResponder).toHaveBeenCalledWith('SR-A1B2C3', 4));
        fireEvent.click(pickerOption(/Ada Available/i));
        await waitFor(() => expect(h.removeResponder).toHaveBeenCalledWith('SR-A1B2C3', 1));
        expect(h.askResponder).not.toHaveBeenCalled();
    });

    it('a click paints the crew at once, before the server answers, and the read runs once after the write', async () => {
        seedBoard();
        let answer: () => void = () => undefined;
        h.addResponder.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = resolve; }));
        renderModal([ADA], 1);
        fireEvent.click(pickerOption(/Dee Tasked/i));
        // Painted on the click: the chip, the count and the picker row, while the write is still out.
        expect(screen.getByRole('button', { name: 'Remove Dee Tasked' })).toBeInTheDocument();
        expect(screen.getByTestId('crew-count')).toHaveTextContent('Crew · 2');
        expect(pickerOption(/Dee Tasked/i)).toHaveAttribute('aria-selected', 'true');
        expect(h.refreshRequests).not.toHaveBeenCalled();
        await waitFor(() => expect(h.addResponder).toHaveBeenCalledWith('SR-A1B2C3', 4));
        answer();
        await waitFor(() => expect(h.refreshRequests).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', { name: 'Remove Dee Tasked' })).toBeInTheDocument();
    });

    it('a removal paints at once too, and a removed lead leaves the crew with no lead (the server\'s rule)', async () => {
        seedBoard();
        h.removeResponder.mockImplementationOnce(() => new Promise<void>(() => undefined));
        renderModal([ADA, DEE], 1);
        fireEvent.click(screen.getByRole('button', { name: 'Remove Ada Available (lead)' }));
        expect(screen.queryByRole('button', { name: /Remove Ada Available/ })).toBeNull();
        expect(screen.getByTestId('crew-count')).toHaveTextContent('Crew · 1');
        expect((screen.getByLabelText('Lead') as HTMLSelectElement).value).toBe('');
    });

    it('a refused add takes the paint back and says the server\'s words in the dialog, never a toast', async () => {
        seedBoard();
        h.addResponder.mockRejectedValueOnce(new Error('This request is closed.'));
        renderModal([]);
        fireEvent.click(pickerOption(/Dee Tasked/i));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This request is closed.'));
        expect(screen.queryByRole('button', { name: 'Remove Dee Tasked' })).toBeNull();
        expect(screen.getByTestId('crew-count')).toHaveTextContent('Crew · 0');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // The review fixes: the chip painted at once, so after Done the add looked made. A refusal landing once the dialog has
    // gone (DashboardApp renders it only while open) has no alert to be said in: a toast says it, with the server's words.
    it('a refusal that lands after Done is said by a toast, with the server\'s words', async () => {
        seedBoard();
        let refuse: (e: unknown) => void = () => undefined;
        h.addResponder.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        const Host = () => {
            const [open, setOpen] = React.useState(true);
            return open ? <AddResponderModal isOpen onClose={() => setOpen(false)} request={request([])} /> : <p data-testid="record">record</p>;
        };
        render(<Host />);
        fireEvent.click(pickerOption(/Dee Tasked/i));
        expect(screen.getByTestId('crew-count')).toHaveTextContent('Crew · 1');
        await waitFor(() => expect(h.addResponder).toHaveBeenCalledWith('SR-A1B2C3', 4));
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(screen.getByTestId('record')).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
        refuse(new Error('Dee is not on duty any more.'));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('The member was not added', null, '', expect.objectContaining({
            variant: 'error', description: 'Dee is not on duty any more.',
        })));
        expect(h.addToast).toHaveBeenCalledTimes(1);
    });
});

describe('AddResponderModal — off duty is asked, never added', () => {
    it('the off-duty row carries an Ask: ONE askResponder call, no responder write, then ASKED and no toast', async () => {
        seedBoard();
        renderModal([]);
        await revealOffDuty('Cal', 'Cal Flagged');
        const row = askRowOf('Cal Flagged');
        // Not an option: nothing here selects an off-duty member.
        expect(within(picker()).queryByRole('option', { name: /Cal Flagged/i })).toBeNull();
        expect(within(row).getByText(/off duty/i)).toBeInTheDocument();

        fireEvent.click(within(row).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(h.askResponder).toHaveBeenCalledWith('SR-A1B2C3', 3));
        expect(h.askResponder).toHaveBeenCalledTimes(1);
        expect(h.addResponder).not.toHaveBeenCalled();

        await waitFor(() => expect(within(askRowOf('Cal Flagged')).getByText('ASKED')).toBeInTheDocument());
        expect(within(askRowOf('Cal Flagged')).queryByRole('button')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ask-note')).toBeNull();
    });

    it('a second Ask on the same row is impossible, and a different row asks on its own', async () => {
        seedBoard();
        renderModal([]);
        await revealOffDuty('Cal', 'Cal Flagged');
        fireEvent.click(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(within(askRowOf('Cal Flagged')).getByText('ASKED')).toBeInTheDocument());

        // Bob is off duty too (lapsed); his row still offers the Ask.
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: 'Bob' } });
        await waitFor(() => askRowOf('Bob Lapsed'));
        fireEvent.click(within(askRowOf('Bob Lapsed')).getByRole('button', { name: 'Ask Bob Lapsed' }));
        await waitFor(() => expect(h.askResponder).toHaveBeenCalledWith('SR-A1B2C3', 2));
        expect(h.askResponder).toHaveBeenCalledTimes(2);
    });

    it('a refused ask is the dialog\'s alert in the server\'s words and the row keeps its Ask', async () => {
        seedBoard();
        h.askResponder.mockRejectedValueOnce(new Error('Already on the crew.'));
        renderModal([]);
        await revealOffDuty('Cal', 'Cal Flagged');
        fireEvent.click(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Already on the crew.'));
        expect(h.addToast).not.toHaveBeenCalled();
        await waitFor(() => expect(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' })).toBeEnabled());
        expect(within(askRowOf('Cal Flagged')).queryByText('ASKED')).toBeNull();
    });

    it('a refused ask that lands after the dialog has closed is said by a toast', async () => {
        seedBoard();
        let refuse: (e: unknown) => void = () => undefined;
        h.askResponder.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        const view = renderModal([]);
        await revealOffDuty('Cal', 'Cal Flagged');
        fireEvent.click(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(h.askResponder).toHaveBeenCalledTimes(1));
        view.unmount();
        refuse(new Error('Already on the crew.'));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('The ask did not go through', null, '', expect.objectContaining({
            variant: 'error', description: 'Already on the crew.',
        })));
    });

    it('{ asked: false } says "Already asked" in a line, and still marks the row ASKED', async () => {
        seedBoard();
        h.askResponder.mockResolvedValueOnce({ asked: false });
        renderModal([]);
        await revealOffDuty('Cal', 'Cal Flagged');
        fireEvent.click(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(h.askResponder).toHaveBeenCalledWith('SR-A1B2C3', 3));

        await waitFor(() => expect(within(askRowOf('Cal Flagged')).getByText('ASKED')).toBeInTheDocument());
        expect(within(askRowOf('Cal Flagged')).queryByRole('button')).toBeNull();
        expect(screen.getByTestId('ask-note')).toHaveTextContent("Already asked. It's still in their rail.");
        // Not a refusal: no alert, no toast, and nothing was added.
        expect(screen.queryByRole('alert')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('a result without the flag (the pre-{ asked } contract, a bare resolve) still reads as asked', async () => {
        seedBoard();
        h.askResponder.mockResolvedValueOnce(undefined);
        renderModal([]);
        await revealOffDuty('Cal', 'Cal Flagged');
        fireEvent.click(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(within(askRowOf('Cal Flagged')).getByText('ASKED')).toBeInTheDocument());
        expect(screen.queryByTestId('ask-note')).toBeNull();
    });

    it('an off-duty member already on the crew reads ON CREW and has no Ask', async () => {
        seedBoard();
        renderModal([BOB]);
        await revealOffDuty('Bob', 'Bob Lapsed');
        const row = askRowOf('Bob Lapsed');
        expect(within(row).getByText('ON CREW')).toBeInTheDocument();
        expect(within(row).queryByRole('button')).toBeNull();
        // The chip strip still removes them.
        expect(screen.getByRole('button', { name: 'Remove Bob Lapsed' })).toBeInTheDocument();
    });
});

describe('AddResponderModal — the Ask renders only for request:manage_responders', () => {
    /** Expand the off-duty section and search `term` until `name`'s row (of either kind) has rendered. */
    const revealOffDutyByName = async (term: string, name: string) => {
        fireEvent.click(screen.getByRole('button', { name: /off duty \(/i }));
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: term } });
        await waitFor(() => screen.getByText(name));
    };

    it('the request LEAD without the permission gets the read-only expander: no ask row, no Ask button — while their on-duty add still works', async () => {
        h.permissions = new Set();
        seedBoard();
        renderModal([SELF, ADA], 5);
        await revealOffDutyByName('Cal', 'Cal Flagged');

        // Cal is listed (the expander the lead had before), but nothing on the row asks.
        expect(screen.queryAllByTestId('ask-row')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /^Ask / })).toBeNull();
        expect(screen.queryByText('ASKED')).toBeNull();
        expect(screen.getByText(/On-duty members join at once\.$/)).toBeInTheDocument();
        expect(screen.queryByText(/an off-duty member is asked/)).toBeNull();

        // The lead's bypass still adds an on-duty member (clear the search first — it filters both lists).
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: '' } });
        await waitFor(() => pickerOption(/Dee Tasked/i));
        fireEvent.click(pickerOption(/Dee Tasked/i));
        await waitFor(() => expect(h.addResponder).toHaveBeenCalledWith('SR-A1B2C3', 4));
        expect(h.askResponder).not.toHaveBeenCalled();
    });

    it('a request:set_lead holder without the permission likewise sees no Ask', async () => {
        h.permissions = new Set(['request:set_lead']);
        seedBoard();
        renderModal([ADA], 1);
        expect(screen.getByLabelText('Lead')).toBeInTheDocument();
        await revealOffDutyByName('Cal', 'Cal Flagged');
        expect(screen.queryAllByTestId('ask-row')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /^Ask / })).toBeNull();
        expect(h.askResponder).not.toHaveBeenCalled();
    });

    it('with the permission the off-duty row is the Ask and the consequence says so', async () => {
        h.permissions = new Set(['request:manage_responders']);
        seedBoard();
        renderModal([ADA], 1);
        expect(screen.getByText(/On-duty members join at once; an off-duty member is asked\.$/)).toBeInTheDocument();
        await revealOffDuty('Cal', 'Cal Flagged');
        expect(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' })).toBeInTheDocument();
    });
});

describe('AddResponderModal — the self-removal gate and the lead', () => {
    it('without request:manage_responders the viewer\'s own chip is plain (not a disabled button) and their own row click writes nothing', async () => {
        h.permissions = new Set(['request:set_lead']);
        seedBoard();
        renderModal([SELF, ADA], 1);
        expect(screen.queryByRole('button', { name: /Remove Pilot Five/ })).toBeNull();
        expect(screen.getByTestId('crew-chip-self')).toHaveTextContent('Pilot Five');
        // Others are still removable.
        expect(screen.getByRole('button', { name: 'Remove Ada Available (lead)' })).toBeInTheDocument();

        fireEvent.click(pickerOption(/Pilot Five/i));
        // A no-op settles without a write; give the promise a turn.
        await new Promise(r => setTimeout(r, 0));
        expect(h.removeResponder).not.toHaveBeenCalled();
    });

    it('the lead may remove themselves without the permission (the server\'s own bypass)', async () => {
        h.permissions = new Set();
        seedBoard();
        renderModal([SELF, ADA], 5);
        fireEvent.click(screen.getByRole('button', { name: 'Remove Pilot Five (lead)' }));
        await waitFor(() => expect(h.removeResponder).toHaveBeenCalledWith('SR-A1B2C3', 5));
    });

    it('the lead select shows for request:set_lead with a crew, writes setLeadResponder, and shows the choice at once', async () => {
        seedBoard();
        renderModal([ADA, DEE], 1);
        const select = screen.getByLabelText('Lead') as HTMLSelectElement;
        expect(select.value).toBe('1');
        expect(Array.from(select.options).map(o => o.textContent)).toEqual(['No lead set', 'Ada Available', 'Dee Tasked']);
        fireEvent.change(select, { target: { value: '4' } });
        expect(select.value).toBe('4');
        expect(screen.getByRole('button', { name: 'Remove Dee Tasked (lead)' })).toBeInTheDocument();
        await waitFor(() => expect(h.setLeadResponder).toHaveBeenCalledWith('SR-A1B2C3', 4));
        fireEvent.change(select, { target: { value: '' } });
        await waitFor(() => expect(h.setLeadResponder).toHaveBeenCalledWith('SR-A1B2C3', undefined));
    });

    it('the lead select is absent without request:set_lead, and with no crew', () => {
        seedBoard();
        h.permissions = new Set(['request:manage_responders']);
        renderModal([ADA, DEE], 1);
        expect(screen.queryByLabelText('Lead')).toBeNull();
        cleanup();
        h.permissions = new Set(['request:manage_responders', 'request:set_lead']);
        renderModal([]);
        expect(screen.queryByLabelText('Lead')).toBeNull();
    });
});

describe('MemberPicker offDutyMode="ask" on its own', () => {
    it('asks through onAsk once per row and reads askedIds', async () => {
        seedBoard();
        const onAsk = vi.fn(async () => {});
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} offDutyMode="ask" onAsk={onAsk} askedIds={new Set([2])} />);
        fireEvent.click(screen.getByRole('button', { name: /off duty \(2\)/i }));
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: 'l' } });
        await waitFor(() => expect(screen.getAllByTestId('ask-row').length).toBeGreaterThan(0));
        // Bob (2) was asked before this render; Cal (3) was not.
        expect(within(askRowOf('Bob Lapsed')).getByText('ASKED')).toBeInTheDocument();
        fireEvent.click(within(askRowOf('Cal Flagged')).getByRole('button', { name: 'Ask Cal Flagged' }));
        await waitFor(() => expect(onAsk).toHaveBeenCalledWith(3));
        expect(onAsk).toHaveBeenCalledTimes(1);
    });
});

describe('AddResponderModal: a dispatcher brings an off-duty member on from the row', () => {
    const bringRowOf = (name: string): HTMLElement => {
        const row = screen.getAllByTestId('bring-on-row').find(r => r.textContent?.includes(name));
        if (!row) throw new Error(`no bring-on row for ${name}`);
        return row;
    };
    const reveal = async (term: string, name: string) => {
        fireEvent.click(screen.getByRole('button', { name: /off duty \(/i }));
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: term } });
        await waitFor(() => bringRowOf(name));
    };

    beforeEach(() => {
        h.permissions = new Set(['request:manage_responders', 'request:set_lead', 'request:dispatch']);
        h.clientRoleId = 1;
        h.currentUser = { ...h.currentUser, roleId: 3 };
    });

    it('the row carries Bring on beside the Ask: ONE bring on (Just on), ON DUTY, no responder write and no toast', async () => {
        seedBoard();
        renderModal([]);
        await reveal('Cal', 'Cal Flagged');
        const row = bringRowOf('Cal Flagged');
        expect(within(row).getByRole('button', { name: 'Ask Cal Flagged' })).toBeInTheDocument();
        fireEvent.click(within(row).getByRole('button', { name: 'Bring Cal Flagged on duty' }));
        await waitFor(() => expect(within(bringRowOf('Cal Flagged')).getByTestId('brought-on')).toHaveTextContent('ON DUTY'));
        expect(h.bringOnDuty).toHaveBeenCalledTimes(1);
        expect(h.bringOnDuty).toHaveBeenCalledWith(3, null);
        expect(h.addResponder).not.toHaveBeenCalled();
        expect(h.askResponder).not.toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a refusal is said on that row in the server words and the Bring on stays', async () => {
        seedBoard();
        h.bringOnDuty.mockRejectedValueOnce(new Error('They are away today.'));
        renderModal([]);
        await reveal('Cal', 'Cal Flagged');
        fireEvent.click(within(bringRowOf('Cal Flagged')).getByRole('button', { name: 'Bring Cal Flagged on duty' }));
        await waitFor(() => expect(within(bringRowOf('Cal Flagged')).getByTestId('bring-on-refusal')).toHaveTextContent('They are away today.'));
        expect(within(bringRowOf('Cal Flagged')).getByRole('button', { name: 'Bring Cal Flagged on duty' })).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // Review (access): the Crew dialog is mounted only while open (DashboardApp), so a refusal after Done has no row left.
    it('a refusal that lands after the dialog has closed is a toast in the server words', async () => {
        seedBoard();
        let refuse!: (e: Error) => void;
        h.bringOnDuty.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        const { unmount } = renderModal([]);
        await reveal('Cal', 'Cal Flagged');
        fireEvent.click(within(bringRowOf('Cal Flagged')).getByRole('button', { name: 'Bring Cal Flagged on duty' }));
        expect(h.bringOnDuty).toHaveBeenCalledWith(3, null);
        unmount();
        await act(async () => { refuse(new Error('They are away today.')); });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('Cal Flagged was not brought on', null, '', { variant: 'error', description: 'They are away today.' });
    });

    it('never on the viewer\'s own row', async () => {
        seedBoard();
        h.shifts = h.shifts.filter(s => s.userId !== 5);
        renderModal([]);
        await reveal('Pilot', 'Pilot Five');
        expect(within(bringRowOf('Pilot Five')).queryByRole('button', { name: /^Bring / })).toBeNull();
    });

    it('never shown where the server would refuse: without request:dispatch, for a Client by role id, the Client role not placed, the mode off', async () => {
        const noBringOn = async () => {
            seedBoard();
            renderModal([]);
            await revealOffDuty('Cal', 'Cal Flagged');
            expect(screen.queryAllByTestId('bring-on-row')).toHaveLength(0);
            expect(screen.queryByRole('button', { name: /^Bring Cal/ })).toBeNull();
            cleanup();
        };
        h.permissions = new Set(['request:manage_responders', 'request:set_lead']);
        await noBringOn();
        h.permissions = new Set(['request:manage_responders', 'request:set_lead', 'request:dispatch']);
        h.currentUser = { ...h.currentUser, roleId: 1 };
        await noBringOn();
        h.currentUser = { ...h.currentUser, roleId: 3 };
        h.clientRoleId = undefined;
        await noBringOn();
        h.clientRoleId = 1;
        h.dutyMode = 'off';
        await noBringOn();
    });
});
