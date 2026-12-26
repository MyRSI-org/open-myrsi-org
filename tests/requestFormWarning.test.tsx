import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import React from 'react';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));

// =============================================================================
// The request form's answer when nobody may answer
// =============================================================================
// v15 REFUSED: with nobody on duty both request forms swapped themselves for a "Service(s)
// Unavailable" card and a Discord link, and a request could not be sent. It never claims to be
// answering). The rules pinned here, on the member's form (the client home's own form is
// components/views/client/ClientHomeView — tests/clientHome.test.tsx pins the same reading there).
//   - at onDutyCount 0 the form is present and submit fires createRequest with the typed
//     fields — nothing about duty reaches the payload or blocks it;
//   - mode off ⇒ the info sentence; mode availability + 0 ⇒ the warn sentence with the
//     org's name and no referral link (outsourcing is off by default).
//   - the submit button reads "Send anyway" in either warning state;
//   - with somebody on duty there is no banner and the button reads as before;
//   - the v15 refusal copy is gone.

const h = vi.hoisted(() => ({
    currentUser: { id: 9, name: 'Client Nine', role: 'Client', reputation: 50 } as Record<string, unknown>,
    confirm: vi.fn(async (_o?: unknown) => true),
    onDutyCount: 0,
    dutyMode: 'availability' as 'availability' | 'off',
    dutyUnknown: false,
    createRequest: vi.fn(),
    refreshRequests: vi.fn(),
    refreshMainState: vi.fn(),
    viewRequestDetails: vi.fn(),
    setActiveView: vi.fn(),
    // Stable references: the quick form syncs its service type against this list during
    // render, so a fresh array per hook call would re-render it without end.
    brandingConfig: { name: 'Lyra Org' },
    heroCardConfig: { discordUrl: 'https://discord.gg/example' },
    serviceTypes: [{ id: 'st-med', name: 'Medical', isActive: true }, { id: 'st-old', name: 'Retired', isActive: false }],
    orgMeta: undefined as { clientRoleId?: number } | undefined,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => false }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ createRequest: h.createRequest }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshRequests: h.refreshRequests, refreshMainState: h.refreshMainState, hydratedServiceRequests: [], announcements: [], isFetching: false, orgMeta: h.orgMeta }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ onDutyCount: h.onDutyCount, dutyMode: h.dutyMode, dutyUnknown: h.dutyUnknown, members: [], allUsers: [] }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.brandingConfig, heroCardConfig: h.heroCardConfig, serviceTypes: h.serviceTypes }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewRequestDetails: h.viewRequestDetails, setActiveView: h.setActiveView }),
}));
// The home view's other tenants — never rendered here, mocked so their import graphs stay out.
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrJobs: [], hrApplicants: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [], warrants: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [], deleteBulletin: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({}) }));
// The location field searches the platform over RPC as you type; a plain input is enough here.
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: async (id: string) => ({ id, status: 'Submitted' }) } }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
        <input aria-label="Location" value={value} onChange={(e) => onChange(e.target.value)} />
    ),
}));
// The modal chrome is the kit Modal on a native <dialog>, rendered REAL: tests/setup.ts stubs
// showModal()/close(), so the form under test sits inside an open dialog exactly as shipped.

const CreateRequestModal = (await import('../components/modals/CreateRequestModal')).default;

const OFF_TITLE = 'This org does not run shifts.';
const OFF_BODY = 'You can still send this. It will wait for a member to see it, and it is possible nobody will be able to respond.';
const NOBODY_TITLE = 'No units are on duty at Lyra Org right now.';
const NOBODY_BODY = 'You can still send this. It will wait until a crew comes on shift, and it is possible nobody will be able to respond. If it is urgent, try another org.';
const V15_REFUSAL = /Service Unavailable|Services Unavailable|No Units Available|Contact Command/;

const onClose = vi.fn();
const renderModal = () => render(<CreateRequestModal isOpen onClose={onClose} />);

beforeEach(() => {
    h.currentUser = { id: 9, name: 'Client Nine', role: 'Client', reputation: 50 };
    h.onDutyCount = 0;
    h.dutyMode = 'availability';
    h.dutyUnknown = false;
    h.orgMeta = undefined;
    h.createRequest.mockReset().mockResolvedValue('SR-NEW1');
    h.refreshRequests.mockReset().mockResolvedValue(undefined);
    h.refreshMainState.mockReset();
    h.viewRequestDetails.mockReset();
    h.setActiveView.mockReset();
    onClose.mockReset();
});
afterEach(cleanup);

describe('CreateRequestModal — nobody on duty is a warning, never a refusal', () => {
    it('a duty reading that could not be taken says so, never that nobody is on duty or to try another org', () => {
        h.dutyUnknown = true;
        renderModal();
        const banner = screen.getByTestId('duty-warning');
        expect(banner).toHaveTextContent("Couldn't read who is on duty at Lyra Org.");
        expect(document.body.textContent).not.toMatch(/No units are on duty|try another org/);
        expect(screen.getByRole('button', { name: 'Submit request' })).toBeInTheDocument();
        cleanup();
        // Mode off is a setting, not the reading: it still says the org runs no shifts.
        h.dutyMode = 'off';
        renderModal();
        expect(screen.getByTestId('duty-warning')).toHaveTextContent(OFF_TITLE);
    });

    it('at onDutyCount 0 the form is OPEN and submit sends the typed fields', async () => {
        renderModal();

        // The form is here, not the v15 card — an OPEN dialog titled for the form.
        const dialog = document.querySelector('dialog');
        if (!(dialog instanceof HTMLDialogElement)) throw new Error('no <dialog> rendered');
        expect(dialog.open).toBe(true);
        expect(screen.getByRole('heading', { name: 'Create a service request' })).toBeInTheDocument();
        expect(dialog.querySelector('form')).not.toBeNull();
        expect(document.body.textContent).not.toMatch(V15_REFUSAL);
        expect(screen.queryByRole('link')).toBeNull();

        // The warning, in words, with the org's name — and it is a live-region alert.
        const banner = screen.getByTestId('duty-warning');
        expect(banner).toHaveAttribute('role', 'alert');
        expect(within(banner).getByText(NOBODY_TITLE)).toBeInTheDocument();
        expect(within(banner).getByText(NOBODY_BODY)).toBeInTheDocument();

        const send = screen.getByRole('button', { name: 'Send anyway' });
        expect(send).toHaveAttribute('type', 'submit');

        // The kit Field names its group "Location" too (the widget owns its own input), so the
        // control is found by role rather than by label text.
        fireEvent.change(screen.getByRole('textbox', { name: 'Location' }), { target: { value: 'Port Olisar' } });
        fireEvent.change(screen.getByPlaceholderText('Provide detailed briefing...'), { target: { value: 'Ship down, two aboard' } });
        fireEvent.click(screen.getByRole('checkbox'));
        expect(send).toBeEnabled();
        fireEvent.click(send);

        await waitFor(() => expect(h.createRequest).toHaveBeenCalledTimes(1));
        expect(h.createRequest).toHaveBeenCalledWith({
            serviceType: 'Medical',
            location: 'Port Olisar',
            description: 'Ship down, two aboard',
            urgency: 'Medium',
            threatLevel: 'None',
            partyInfo: undefined,
            secondaryClientHandles: [],
        });
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        // The detail opens on the row the server returned for that id (tests/requestCreateOpensServerRow.test.tsx).
        await waitFor(() => expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-NEW1', status: 'Submitted' })));
    });

    it('mode off says the org does not run shifts — an info status, still "Send anyway"', () => {
        h.dutyMode = 'off';
        renderModal();
        const banner = screen.getByTestId('duty-warning');
        expect(banner).toHaveAttribute('role', 'status');
        expect(within(banner).getByText(OFF_TITLE)).toBeInTheDocument();
        expect(within(banner).getByText(OFF_BODY)).toBeInTheDocument();
        expect(document.body.textContent).not.toContain('No units are on duty');
        expect(screen.getByRole('button', { name: 'Send anyway' })).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Provide detailed briefing...')).toBeInTheDocument();
    });

    it('mode availability with nobody up says so — a warn alert, no referral link', () => {
        h.dutyMode = 'availability';
        renderModal();
        const banner = screen.getByTestId('duty-warning');
        expect(banner).toHaveAttribute('role', 'alert');
        expect(within(banner).getByText(NOBODY_TITLE)).toBeInTheDocument();
        expect(within(banner).queryByRole('link')).toBeNull();
        expect(document.body.textContent).not.toContain(OFF_TITLE);
    });

    it('with somebody on duty there is no banner and the button reads as before', () => {
        h.onDutyCount = 2;
        renderModal();
        expect(screen.queryByTestId('duty-warning')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(document.body.textContent).not.toMatch(/on duty|run shifts/);
        expect(screen.getByRole('button', { name: 'Submit request' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Send anyway' })).toBeNull();
    });

    it('the warning keeps the v15 block’s audience: a staff viewer at count 0 sees the plain form', () => {
        h.currentUser = { id: 3, name: 'Member Three', role: 'Member', reputation: 50 };
        renderModal();
        expect(screen.queryByTestId('duty-warning')).toBeNull();
        expect(screen.getByRole('button', { name: 'Submit request' })).toBeInTheDocument();
        // The staff form still carries urgency (hidden from a Client).
        expect(screen.getByDisplayValue('Medium')).toBeInTheDocument();
    });
});

// Reputation is a client object. The request form's floor is for Clients only, and "Client" is the
// system Client ROLE ID (useIsClient), never the derived tier.
describe('the reputation floor is for Clients only', () => {
    it('a member at low reputation gets the form', () => {
        h.currentUser = { id: 3, name: 'Member Three', role: 'Member', roleId: 2, reputation: 5 };
        h.orgMeta = { clientRoleId: 7 };
        h.onDutyCount = 2;
        renderModal();
        expect(screen.queryByText('Access restricted')).toBeNull();
        expect(screen.getByRole('button', { name: 'Submit request' })).toBeInTheDocument();
    });

    it('a Client (by role id) at low reputation is refused the form', () => {
        h.currentUser = { id: 9, name: 'Client Nine', role: 'Member', roleId: 7, reputation: 5 };
        h.orgMeta = { clientRoleId: 7 };
        renderModal();
        expect(screen.getByText('Access restricted')).toBeInTheDocument();
    });

    // The form's floor is the server's (lib/reputation.ts), and so are its words.
    it('a Client at the floor is told the sentence the server refuses with; one over it gets the form', async () => {
        const { REQUEST_LOCK_WORDS, REQUEST_LOCK_FLOOR } = await import('../lib/reputation');
        h.currentUser = { id: 9, name: 'Client Nine', role: 'Member', roleId: 7, reputation: REQUEST_LOCK_FLOOR };
        h.orgMeta = { clientRoleId: 7 };
        h.onDutyCount = 2;
        const atFloor = renderModal();
        expect(screen.getByText('Access restricted')).toBeInTheDocument();
        expect(screen.getByText(REQUEST_LOCK_WORDS, { exact: false })).toBeInTheDocument();
        atFloor.unmount();
        h.currentUser = { id: 9, name: 'Client Nine', role: 'Member', roleId: 7, reputation: REQUEST_LOCK_FLOOR + 1 };
        renderModal();
        expect(screen.queryByText('Access restricted')).toBeNull();
        expect(screen.getByRole('button', { name: 'Submit request' })).toBeInTheDocument();
    });

    it('a permission-light member whose derived tier reads Client is judged by role id', () => {
        h.currentUser = { id: 4, name: 'Member Four', role: 'Client', roleId: 2, reputation: 5 };
        h.orgMeta = { clientRoleId: 7 };
        h.onDutyCount = 2;
        renderModal();
        expect(screen.queryByText('Access restricted')).toBeNull();
    });
});

// ui-lows: a refused send says the server's own words, never v15's "Please try again or contact support".
describe('a refused request says the server’s words', () => {
    it('the banner carries the refusal the server wrote', async () => {
        h.onDutyCount = 2;
        h.createRequest.mockReset().mockRejectedValue(new Error('This service type is not taking requests.'));
        renderModal();
        fireEvent.change(screen.getByRole('textbox', { name: 'Location' }), { target: { value: 'Port Olisar' } });
        fireEvent.change(screen.getByPlaceholderText('Provide detailed briefing...'), { target: { value: 'Ship down' } });
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
        expect(await screen.findByText('This service type is not taking requests.')).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Please try again|contact support/);
        expect(onClose).not.toHaveBeenCalled();
    });
});

// The discard question is the kit's (useDiscardQuestion), never the browser's own box.
describe('closing with something typed asks the kit question', () => {
    it('Esc asks, Keep holds the words, the second Esc discards; the browser box is never used', async () => {
        const browser = vi.spyOn(window, 'confirm');
        try {
            onClose.mockReset();
            h.confirm.mockReset();
            h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
            renderModal();
            const dialog = screen.getByRole('dialog');
            const area = dialog.querySelector('textarea');
            if (!area) throw new Error('no text area');
            fireEvent.change(area, { target: { value: 'Ship down near Daymar' } });
            await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
            expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?', confirmText: 'Discard' }));
            expect(onClose).not.toHaveBeenCalled();
            expect(area).toHaveValue('Ship down near Daymar');
            await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(browser).not.toHaveBeenCalled();
        } finally {
            browser.mockRestore();
        }
    });
});
