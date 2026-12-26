import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, User } from '../types';

// =============================================================================
// DispatchModal on the kit Modal: who can go NOW, one write on Dispatch
// =============================================================================
// Rendered REAL (tests/setup.ts stubs <dialog>.showModal/close) against mocked hooks. What
// is pinned, by driving the dialog and never by reading its source:
//   - the picker offers on-duty rows only: no off-duty expander, whatever the roster
//     holds.
//   - the selection is pre-seeded with the current crew and the footer counts it;
//   - Dispatch sends the selection through `dispatchMembers` ONCE (a replace, an empty list
//     being a clear), then closes; a refusal is the risk toast and the dialog stays;
//   - Cancel writes nothing; a second click while sending sends nothing;
//   - MemberPicker's `offDutyMode="hidden"` on its own, and the default left as it was.

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member' } as Record<string, unknown>,
    members: [] as User[],
    shifts: [] as DutyShiftWire[],
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    dispatchMembers: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: (p: string) => h.permissions.has(p) }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        allUsers: h.members,
        units: [],
        ranks: [],
        shifts: h.shifts,
        dutyMode: 'availability',
        onDutyCount: h.shifts.length,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
    }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ dispatchMembers: h.dispatchMembers }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }),
}));

import DispatchModal from '../components/modals/DispatchModal';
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

/** Two live, one lapsed, one with no row at all: exactly two may be dispatched. */
const seedBoard = () => {
    h.members = [member(1, 'Ada Available'), member(2, 'Bob Lapsed'), member(3, 'Cal Flagged'), member(4, 'Dee Tasked')];
    h.shifts = [shift(1, 'available'), shift(2, 'lapsed'), shift(4, 'tasked')];
};

const request = (assigned: User[] = []) => ({
    id: 'SR-A1B2C3',
    serviceType: 'Medical',
    location: 'Lorville',
    status: 'Submitted',
    urgency: 'Medium',
    assignedMembers: assigned,
    assignedMemberIds: assigned.map(m => m.id),
    leadResponderId: undefined,
} as never);

const onClose = vi.fn();
const renderModal = (assigned: User[] = []) => render(<DispatchModal isOpen onClose={onClose} request={request(assigned)} />);

const dialog = (): HTMLDialogElement => {
    const el = document.querySelector('dialog');
    if (!el) throw new Error('no <dialog> rendered');
    return el;
};
const optionNames = () => screen.getAllByRole('option').map(o => o.textContent ?? '');
const offDutyExpander = () => screen.queryByRole('button', { name: /off duty \(/i });

beforeEach(() => {
    h.permissions = new Set(['request:dispatch', 'request:manage_responders']);
    h.members = [];
    h.shifts = [];
    vi.clearAllMocks();
    h.dispatchMembers.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('DispatchModal — the kit dialog, and who it offers', () => {
    it('is the kit dialog with the eyebrow, the title and the consequence, and lists only LIVE shifts', () => {
        seedBoard();
        renderModal();
        expect(dialog().open).toBe(true);
        expect(screen.getByText('Service request')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'Dispatch a crew' })).toBeInTheDocument();
        expect(screen.getByText('Confirm replaces the crew with your selection. A crew on a filed request accepts it.')).toBeInTheDocument();
        expect(screen.getByTestId('dispatch-ref')).toHaveTextContent('REF-A1B2C3 · Medical');

        const names = optionNames();
        expect(names.some(n => n.includes('Ada Available'))).toBe(true);
        expect(names.some(n => n.includes('Dee Tasked'))).toBe(true);
        expect(names.some(n => n.includes('Bob Lapsed'))).toBe(false);
        expect(names.some(n => n.includes('Cal Flagged'))).toBe(false);
    });

    it('renders NO off-duty expander although two members are off duty — dispatch offers who can go now', () => {
        seedBoard();
        renderModal();
        expect(offDutyExpander()).toBeNull();
        expect(screen.queryByText(/focus search/i)).toBeNull();
        expect(screen.queryByText(/Ask /)).toBeNull();
        // Searching for an off-duty member finds nobody and does not summon the expander.
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: 'Cal' } });
        return waitFor(() => {
            expect(screen.queryAllByRole('option')).toEqual([]);
            expect(offDutyExpander()).toBeNull();
            expect(screen.getByText('Try clearing filters.')).toBeInTheDocument();
        });
    });

    it('is pre-seeded with the current crew, and the footer counts the selection as it changes', () => {
        seedBoard();
        renderModal([member(4, 'Dee Tasked')]);
        expect(screen.getByRole('option', { name: /Dee Tasked/i })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('option', { name: /Ada Available/i })).toHaveAttribute('aria-selected', 'false');
        expect(screen.getByTestId('selected-count')).toHaveTextContent('1 selected');

        fireEvent.click(screen.getByRole('option', { name: /Ada Available/i }));
        expect(screen.getByTestId('selected-count')).toHaveTextContent('2 selected');
        fireEvent.click(screen.getByRole('option', { name: /Dee Tasked/i }));
        expect(screen.getByTestId('selected-count')).toHaveTextContent('1 selected');
        expect(h.dispatchMembers).not.toHaveBeenCalled();
    });
});

describe('DispatchModal — one write on Dispatch', () => {
    it('sends the selected ids through dispatchMembers ONCE and closes', async () => {
        seedBoard();
        renderModal([member(4, 'Dee Tasked')]);
        fireEvent.click(screen.getByRole('option', { name: /Ada Available/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Dispatch' }));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(h.dispatchMembers).toHaveBeenCalledTimes(1);
        expect(h.dispatchMembers).toHaveBeenCalledWith('SR-A1B2C3', [4, 1]);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a cleared selection is a real dispatch of nobody — an empty list, not a no-op', async () => {
        seedBoard();
        renderModal([member(4, 'Dee Tasked')]);
        fireEvent.click(screen.getByRole('option', { name: /Dee Tasked/i }));
        expect(screen.getByTestId('selected-count')).toHaveTextContent('0 selected');
        fireEvent.click(screen.getByRole('button', { name: 'Dispatch' }));
        await waitFor(() => expect(h.dispatchMembers).toHaveBeenCalledWith('SR-A1B2C3', []));
    });

    it('a refusal is said in the dialog in the server\'s words (never a toast under its backdrop), and it stays open for another go', async () => {
        seedBoard();
        h.dispatchMembers.mockRejectedValueOnce(new Error('This request is closed.'));
        renderModal();
        fireEvent.click(screen.getByRole('option', { name: /Ada Available/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Dispatch' }));
        await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('This request is closed.'));
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog().open).toBe(true);
        // Not stuck busy: the button is usable again.
        await waitFor(() => expect(screen.getByRole('button', { name: 'Dispatch' })).toBeEnabled());
    });

    it('is busy while sending: a second click sends nothing, and Cancel is locked', async () => {
        seedBoard();
        let settle: () => void = () => {};
        h.dispatchMembers.mockReturnValueOnce(new Promise<void>(resolve => { settle = resolve; }));
        renderModal();
        const dispatch = screen.getByRole('button', { name: 'Dispatch' });
        fireEvent.click(dispatch);
        await waitFor(() => expect(dispatch).toHaveAttribute('aria-busy', 'true'));
        expect(dispatch).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        fireEvent.click(dispatch);
        expect(h.dispatchMembers).toHaveBeenCalledTimes(1);
        settle();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('Cancel closes and writes nothing', () => {
        seedBoard();
        renderModal([member(4, 'Dee Tasked')]);
        fireEvent.click(screen.getByRole('option', { name: /Ada Available/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(h.dispatchMembers).not.toHaveBeenCalled();
    });

    it('the kit close (Esc) on an unchanged selection closes without asking; the footer has exactly Cancel and Dispatch', async () => {
        seedBoard();
        renderModal([member(4, 'Dee Tasked')]);
        h.confirm.mockReset();
        await act(async () => { fireEvent(dialog(), new Event('cancel', { cancelable: true })); });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
        const footerButtons = within(dialog()).getAllByRole('button').filter(b => ['Cancel', 'Dispatch'].includes(b.textContent ?? ''));
        expect(footerButtons).toHaveLength(2);
    });

    it('the kit close on a CHANGED selection asks the kit question first (never the browser box): Keep holds it, Discard closes', async () => {
        seedBoard();
        renderModal([member(4, 'Dee Tasked')]);
        fireEvent.click(screen.getByRole('option', { name: /Ada Available/i }));
        const browser = vi.spyOn(window, 'confirm');
        h.confirm.mockReset();
        h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await act(async () => { fireEvent(dialog(), new Event('cancel', { cancelable: true })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?', confirmText: 'Discard' }));
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog()).toBeInTheDocument();
        await act(async () => { fireEvent(dialog(), new Event('cancel', { cancelable: true })); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(browser).not.toHaveBeenCalled();
        browser.mockRestore();
    });
});

describe('MemberPicker offDutyMode', () => {
    it('"hidden" renders no off-duty section and never auto-expands, even with nobody on duty', () => {
        seedBoard();
        h.shifts = [];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} offDutyMode="hidden" />);
        expect(screen.queryAllByRole('option')).toEqual([]);
        expect(screen.getByText('No members are currently on duty.')).toBeInTheDocument();
        expect(offDutyExpander()).toBeNull();
        expect(screen.queryByText(/off-duty members from the/i)).toBeNull();
    });

    it('the default is the expander as it was: present, counted, and read-only', async () => {
        seedBoard();
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);
        const expander = offDutyExpander();
        expect(expander).toHaveTextContent('Off Duty (2)');
        fireEvent.click(expander as HTMLElement);
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: 'Cal' } });
        await waitFor(() => expect(screen.getByText('Cal Flagged')).toBeInTheDocument());
        expect(screen.queryByRole('button', { name: /^Ask / })).toBeNull();
        expect(screen.queryByText('ASKED')).toBeNull();
    });
});
