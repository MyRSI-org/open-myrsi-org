import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import React from 'react';

// A new request opens its detail on the row the server holds, read back by id through the gated `request_detail` read
// the address bar uses, never on a row made up in the browser. The create stays one act (one Submit, one write, then the
// detail). Pinned on both create forms (the member's and the ad hoc log).
//   - the detail opens on exactly the object the read returned (the server's words, not what was typed);
//   - the read back that fails, or answers with another row, opens nothing made up: the dialog closes, the requests list
//     opens, and a toast says it was sent (the result is off this screen);
//   - one create write, never two.

const h = vi.hoisted(() => ({
    currentUser: { id: 9, name: 'Member Nine', role: 'Member', reputation: 50 } as Record<string, unknown>,
    createRequest: vi.fn(),
    createAdHocRequest: vi.fn(),
    getServiceRequest: vi.fn(),
    refreshRequests: vi.fn(),
    viewRequestDetails: vi.fn(),
    setActiveView: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
    brandingConfig: { name: 'Lyra Org' },
    heroCardConfig: {},
    serviceTypes: [{ id: 'st-med', name: 'Medical', isActive: true }],
}));

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => false }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ createRequest: h.createRequest, createAdHocRequest: h.createAdHocRequest }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshRequests: h.refreshRequests, hydratedServiceRequests: [], orgMeta: undefined }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ onDutyCount: 3, dutyMode: 'availability', members: [], allUsers: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.brandingConfig, heroCardConfig: h.heroCardConfig, serviceTypes: h.serviceTypes }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: h.viewRequestDetails, setActiveView: h.setActiveView }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: h.getServiceRequest } }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
        <input aria-label="Location" value={value} onChange={(e) => onChange(e.target.value)} />
    ),
}));

const CreateRequestModal = (await import('../components/modals/CreateRequestModal')).default;
const CreateAdHocRequestModal = (await import('../components/modals/CreateAdHocRequestModal')).default;

/** The server's row: hydrated, with words the form never typed (its client, its history, its door). */
const SERVER_ROW = Object.freeze({
    id: 'SR-NEW1', serviceType: 'Medical', location: 'Port Olisar', description: 'Ship down', status: 'Submitted',
    urgency: 'Medium', threatLevel: 'None', door: 'logged_by_member', queuedReason: null,
    client: { id: 9, name: 'Member Nine' }, clientId: 9, assignedMembers: [], assignedMemberIds: [],
    statusHistory: [{ status: 'Submitted', updatedAt: '2026-11-22T17:00:00Z' }], createdAt: '2026-11-22T17:00:00Z',
});

const onClose = vi.fn();

const fillMember = () => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Location' }), { target: { value: 'Port Olisar' } });
    fireEvent.change(screen.getByPlaceholderText('Situation, hazards, requirements'), { target: { value: 'Ship down' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
};
const fillAdHoc = () => {
    fireEvent.change(screen.getByPlaceholderText('e.g. SquadLeader_1'), { target: { value: 'Walkin_Wes' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Location' }), { target: { value: 'Port Olisar' } });
    fireEvent.change(screen.getByPlaceholderText('Situation report'), { target: { value: 'Ship down' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log request' }));
};

const FORMS = [
    ['the member\'s request form', () => render(<CreateRequestModal isOpen onClose={onClose} />), fillMember, () => h.createRequest],
    ['the ad hoc log', () => render(<CreateAdHocRequestModal isOpen onClose={onClose} />), fillAdHoc, () => h.createAdHocRequest],
] as const;

beforeEach(() => {
    vi.clearAllMocks();
    h.createRequest.mockResolvedValue('SR-NEW1');
    h.createAdHocRequest.mockResolvedValue('SR-NEW1');
    h.getServiceRequest.mockResolvedValue(SERVER_ROW);
    h.refreshRequests.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe.each(FORMS)('%s: the new request opens on the server\'s row', (_name, renderForm, fill, create) => {
    it('opens the detail on exactly the row the by-id read returned, after one create', async () => {
        renderForm();
        fill();
        await waitFor(() => expect(h.viewRequestDetails).toHaveBeenCalledTimes(1));
        expect(h.getServiceRequest).toHaveBeenCalledWith('SR-NEW1');
        expect(h.viewRequestDetails.mock.calls[0][0]).toBe(SERVER_ROW);
        expect(create()).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
        // The detail shows the result: nothing to toast, and no detour through the list.
        expect(h.addToast).not.toHaveBeenCalled();
        expect(h.setActiveView).not.toHaveBeenCalled();
    });

    it('a read back that fails opens nothing made up: the list opens and the toast says it was sent', async () => {
        h.getServiceRequest.mockRejectedValueOnce(new Error('offline'));
        renderForm();
        fill();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(h.viewRequestDetails).not.toHaveBeenCalled();
        expect(h.setActiveView).toHaveBeenCalledWith('requests');
        expect(h.addToast).toHaveBeenCalledWith('Request sent', null, '', { variant: 'success', description: 'See it under Service requests.' });
        expect(create()).toHaveBeenCalledTimes(1);
    });

    it('a read back that answers with another row, or none, is not opened either', async () => {
        h.getServiceRequest.mockResolvedValueOnce({ ...SERVER_ROW, id: 'SR-OTHER' });
        renderForm();
        fill();
        await waitFor(() => expect(h.setActiveView).toHaveBeenCalledWith('requests'));
        expect(h.viewRequestDetails).not.toHaveBeenCalled();
    });
});
