import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { dismissHandleChange, isHandleChangeDismissed } from '../lib/handleChangeDismiss';

// =============================================================================
// Settings › RSI handle and the handle change. Was ProfileView; the account page is the Settings
// tab now, rendered standalone at the `profile` route. A member who said "Keep working as @old
// for now" left the watching page; the way back is a kit Banner on the card it concerns — "Handle
// change pending" + "Finish verifying" — whose link clears the tab flag DashboardApp's gate
// reads. Starting a NEW change from here clears a stale flag too, so the journey is never hidden
// by an earlier "keep working". The flow is today's: Change → New handle → Continue →
// `initiateRsiHandleUpdate`, whose refresh lands `rsiHandlePending` and mounts the journey (the
// verify step lives there). The old confirm dialog repeated what the card now says under the
// field, so it went.
//
// Fold 3: deleting an account empties the handle, so a member who comes back has none. The card says
// "No handle yet" (never "@" alone) and offers Add; the form that files a case on the member's own
// handle (the application, hr:apply) says "Add your RSI handle in Settings first." where its submit
// was, and sends nothing. (the v16 clearance and transfer requests file on the member, not the handle,
// so the v15 forms' guard left with them.)
// =============================================================================

type Viewer = {
    id: number; name: string; avatarUrl: string; role: string; roleId: number; rsiHandle: string; rsiHandlePending?: string;
    displayName?: string | null; timezone?: string | null; dateFormat?: string | null; permissions: string[];
    unit?: { id: number; name: string } | null;
};

const h = vi.hoisted(() => ({
    currentUser: null as Viewer | null,
    initiateRsiHandleUpdate: vi.fn<(handle: string) => Promise<void>>(),
    addToast: vi.fn(),
    rpcAction: vi.fn<(action: string, payload: unknown) => Promise<unknown>>(),
    refreshHR: vi.fn(),
}));

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({
        currentUser: h.currentUser,
        initiateRsiHandleUpdate: h.initiateRsiHandleUpdate,
        syncCurrentUserRoles: vi.fn(),
        updateDisplayName: vi.fn(),
        updateUserPreferences: vi.fn(),
        logout: vi.fn(),
        deleteCurrentUser: vi.fn(),
    }),
}));
vi.mock('../contexts/PushNotificationContext', () => ({
    usePushNotification: () => ({ isPushActive: false, subscribeToPush: vi.fn(), checkPushSubscription: vi.fn() }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, refreshHR: h.refreshHR, orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openDeleteAccountModal: vi.fn() }) }));
// The three case-filing forms read the member through useAuth and the org's lists through useMembers.
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        units: [{ id: 1, name: 'Alpha', sortOrder: 1 }, { id: 2, name: 'Bravo', sortOrder: 2 }],
        securityClearances: [{ id: 5, level: 2, name: 'Secret' }],
        limitingMarkers: [],
    }),
}));

const SettingsTab = (await import('../components/views/personnel/SettingsTab')).default;
// A Client's application (and a member's) is the one apply form over hr:apply.
const { ApplySheet } = await import('../components/views/peopleOps/openings/ApplySheet');

const viewer = (extra: Partial<Viewer> = {}): Viewer => ({
    id: 7, name: 'mira.vaunt', avatarUrl: '', role: 'Member', roleId: 3, rsiHandle: 'MiraVaunt', permissions: [], ...extra,
});

const handleCard = () => screen.getByRole('region', { name: 'RSI handle' });

beforeEach(() => {
    h.currentUser = viewer();
    h.initiateRsiHandleUpdate.mockReset();
    h.initiateRsiHandleUpdate.mockResolvedValue();
    h.addToast.mockReset();
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue({ success: true });
    h.refreshHR.mockReset();
    try { sessionStorage.clear(); } catch { /* jsdom */ }
    // Every test starts with the flag UP — the member walked away from a change earlier.
    dismissHandleChange();
});
afterEach(() => {
    cleanup();
});

describe('the pending banner', () => {
    it('with a handle change in flight: the warn banner names both handles and offers "Finish verifying"', () => {
        h.currentUser = viewer({ rsiHandlePending: 'MiraV' });
        render(<SettingsTab standalone />);
        const banner = within(handleCard()).getByTestId('profile-handle-change-pending');
        expect(banner.getAttribute('role')).toBe('alert');
        expect(banner).toHaveTextContent('Handle change pending');
        expect(banner).toHaveTextContent('@MiraVaunt stays until you verify @MiraV.');
        expect(within(banner).getByRole('button', { name: 'Finish verifying' })).toBeInTheDocument();
    });

    it('"Finish verifying" clears the tab flag the DashboardApp gate reads (nothing is written)', () => {
        h.currentUser = viewer({ rsiHandlePending: 'MiraV' });
        expect(isHandleChangeDismissed()).toBe(true);
        render(<SettingsTab standalone />);
        fireEvent.click(screen.getByRole('button', { name: 'Finish verifying' }));
        expect(isHandleChangeDismissed()).toBe(false);
        expect(h.initiateRsiHandleUpdate).not.toHaveBeenCalled();
    });

    it('with no change in flight there is no banner', () => {
        render(<SettingsTab standalone />);
        expect(screen.queryByTestId('profile-handle-change-pending')).toBeNull();
    });
});

describe('starting a change from Settings', () => {
    it('Change → type a new handle → Continue: initiates the update and clears a stale "keep working" flag; the card says what happens', async () => {
        render(<SettingsTab standalone />);
        const card = handleCard();
        expect(within(card).getByText('@MiraVaunt')).toBeInTheDocument();
        fireEvent.click(within(card).getByRole('button', { name: 'Change' }));
        // The two true lines ride with the field (never "you will be logged out").
        expect(card).toHaveTextContent('Your current handle stays until you verify the new one.');
        expect(card).toHaveTextContent('The new handle replaces the old one everywhere, past records included.');
        expect(screen.queryByText(/logged out/)).toBeNull();
        const input = within(card).getByLabelText('New handle');
        // Continue waits for a handle that is new.
        expect(within(card).getByRole('button', { name: 'Continue' })).toBeDisabled();
        fireEvent.change(input, { target: { value: 'MiraVaunt' } });
        expect(within(card).getByRole('button', { name: 'Continue' })).toBeDisabled();
        fireEvent.change(input, { target: { value: '  MiraV ' } });
        expect(isHandleChangeDismissed()).toBe(true);
        await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Continue' })); });
        expect(h.initiateRsiHandleUpdate).toHaveBeenCalledTimes(1);
        expect(h.initiateRsiHandleUpdate).toHaveBeenCalledWith('MiraV');
        expect(isHandleChangeDismissed()).toBe(false);
    });

    it('Enter in the field is Continue', async () => {
        render(<SettingsTab standalone />);
        fireEvent.click(within(handleCard()).getByRole('button', { name: 'Change' }));
        const input = within(handleCard()).getByLabelText('New handle');
        fireEvent.change(input, { target: { value: 'MiraV' } });
        await act(async () => { fireEvent.submit(input.closest('form') as HTMLFormElement); });
        expect(h.initiateRsiHandleUpdate).toHaveBeenCalledWith('MiraV');
    });

    it('a refused update keeps the flag as it was and says the server’s sentence on the field', async () => {
        h.initiateRsiHandleUpdate.mockRejectedValueOnce(Object.assign(new Error('That is not a valid RSI handle. (ref: r1)'), {
            body: { message: 'That is not a valid RSI handle.' },
        }));
        render(<SettingsTab standalone />);
        fireEvent.click(within(handleCard()).getByRole('button', { name: 'Change' }));
        fireEvent.change(within(handleCard()).getByLabelText('New handle'), { target: { value: 'bad handle' } });
        await act(async () => { fireEvent.click(within(handleCard()).getByRole('button', { name: 'Continue' })); });
        expect(within(handleCard()).getByRole('alert')).toHaveTextContent('That is not a valid RSI handle.');
        expect(within(handleCard()).getByRole('alert')).not.toHaveTextContent('ref:');
        expect(isHandleChangeDismissed()).toBe(true);
        // The field stays open with what they typed, so they can fix it.
        expect(within(handleCard()).getByLabelText('New handle')).toHaveValue('bad handle');
    });

    it('Cancel closes the editor and puts focus back on Change', () => {
        render(<SettingsTab standalone />);
        fireEvent.click(within(handleCard()).getByRole('button', { name: 'Change' }));
        fireEvent.click(within(handleCard()).getByRole('button', { name: 'Cancel' }));
        expect(within(handleCard()).queryByLabelText('New handle')).toBeNull();
        expect(document.activeElement).toBe(within(handleCard()).getByRole('button', { name: 'Change' }));
        expect(h.initiateRsiHandleUpdate).not.toHaveBeenCalled();
    });
});

describe('a member with no handle', () => {
    it('the card says "No handle yet", never "@" alone, and offers Add', () => {
        h.currentUser = viewer({ rsiHandle: '' });
        render(<SettingsTab standalone />);
        const card = handleCard();
        const none = within(card).getByTestId('settings-handle-none');
        expect(none).toHaveTextContent('No handle');
        // Plain words, not a monospaced handle.
        expect(none.className).not.toMatch(/font-mono/);
        expect(within(card).queryByText('@')).toBeNull();
        expect(card.textContent).not.toMatch(/@(?![A-Za-z0-9_-])/);
        expect(within(card).getByRole('button', { name: 'Add' })).toBeInTheDocument();
        expect(within(card).queryByRole('button', { name: 'Change' })).toBeNull();
    });

    it('Add → "Your RSI handle" → Continue initiates the same verify flow, without "your current handle stays"', async () => {
        h.currentUser = viewer({ rsiHandle: '' });
        render(<SettingsTab standalone />);
        const card = handleCard();
        fireEvent.click(within(card).getByRole('button', { name: 'Add' }));
        expect(within(card).queryByLabelText('New handle')).toBeNull();
        const input = within(card).getByLabelText('RSI handle');
        expect(card).not.toHaveTextContent('Your current handle stays until you verify the new one.');
        expect(card).toHaveTextContent('The new handle replaces the old one everywhere, past records included.');
        fireEvent.change(input, { target: { value: ' MiraV ' } });
        await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Continue' })); });
        expect(h.initiateRsiHandleUpdate).toHaveBeenCalledWith('MiraV');
    });

    it('a pending handle reads "Verify @new to add it." (nothing "stays")', () => {
        h.currentUser = viewer({ rsiHandle: '', rsiHandlePending: 'MiraV' });
        render(<SettingsTab standalone />);
        const banner = within(handleCard()).getByTestId('profile-handle-change-pending');
        expect(banner).toHaveTextContent('Verify @MiraV to add it.');
        expect(banner).not.toHaveTextContent('stays until');
    });

    it('a handle of spaces is no handle', () => {
        h.currentUser = viewer({ rsiHandle: '   ' });
        render(<SettingsTab standalone />);
        expect(within(handleCard()).getByText('No handle')).toBeInTheDocument();
    });

    it('a member WITH a handle keeps today\'s card', () => {
        render(<SettingsTab standalone />);
        expect(within(handleCard()).queryByTestId('settings-handle-none')).toBeNull();
        expect(within(handleCard()).getByText('@MiraVaunt')).toBeInTheDocument();
        expect(within(handleCard()).getByRole('button', { name: 'Change' })).toBeInTheDocument();
    });
});

describe('the forms that file a case on the member\'s own handle', () => {
    const ADD_FIRST = 'Add your RSI handle in Settings first.';

    it('the application (hr:apply): no handle → the line in place of the submit, and nothing is sent', async () => {
        const send = vi.fn(async () => ({}));
        render(<ApplySheet open opening={null} shortfall={null} policy={null} noHandle act={send} onDone={vi.fn()} onClose={vi.fn()} />);
        fireEvent.change(screen.getByTestId('apply-statement'), { target: { value: 'I fly medevac.' } });
        expect(screen.getByTestId('add-handle-first')).toHaveTextContent(ADD_FIRST);
        expect(screen.queryByTestId('apply-submit')).toBeNull();
        const form = screen.getByTestId('apply-statement').closest('form') as HTMLFormElement;
        await act(async () => { fireEvent.submit(form); });
        expect(send).not.toHaveBeenCalled();
    });

    it('the application (hr:apply): with a handle → the submit, and it is sent (the server writes the account\'s own handle)', async () => {
        const send = vi.fn(async () => ({}));
        render(<ApplySheet open opening={null} shortfall={null} policy={null} act={send} onDone={vi.fn()} onClose={vi.fn()} />);
        expect(screen.queryByTestId('add-handle-first')).toBeNull();
        fireEvent.change(screen.getByTestId('apply-statement'), { target: { value: 'I fly medevac.' } });
        await act(async () => { fireEvent.click(screen.getByTestId('apply-submit')); });
        expect(send).toHaveBeenCalledWith('hr:apply', { vacancyId: null, statement: 'I fly medevac.' });
    });

    // The clearance request and the transfer are Me › Requests' RequestSheet (hr:request_clearance /
    // hr:request_transfer), which file on the member, never on the handle; the v15 forms that wrote the handle are gone.
});
