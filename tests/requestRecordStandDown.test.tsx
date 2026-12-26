import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React, { useState } from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest } from '../types';

// The request record's OWN dialogs (Stand down, the caution rail's Refuse) live in ServiceRequestDetailView's state.
// RequestDetailViewWrapper (DashboardApp) keys the record by its request, so a move to another request (Back, a push tap,
// any viewRequestDetails while the view stays request-detail) is a fresh record: nothing asked or typed on one is asked over,
// or written to, the next. The key itself is held by tests/requestCaseRecordMoves.test.tsx against the real AppContent.

const PERMS = ['request:update', 'request:complete'];
const client = { id: 70, name: 'Cara Client', rsiHandle: 'cara', avatarUrl: '/c.png', reputation: 58, createdAt: '2026-03-04T00:00:00.000Z' };
const base = {
    serviceType: 'Escort run', location: 'Port Olisar', status: ServiceRequestStatus.InProgress,
    clientId: 70, client, description: 'Two ships down.', urgency: UrgencyLevel.High, threatLevel: ThreatLevel.None,
    createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(), updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    rated: false, assignedMembers: [], assignedMemberIds: [], door: 'client_home', queuedReason: null, statusHistory: [],
};
const A = { ...base, id: 'SR-AAA111' } as unknown as HydratedServiceRequest;
const B = { ...base, id: 'SR-BBB222', client: { ...client, id: 71, name: 'Bo Other' }, clientId: 71 } as unknown as HydratedServiceRequest;

const h = vi.hoisted(() => ({ requests: [] as HydratedServiceRequest[], updateRequestStatus: null as unknown as ReturnType<typeof vi.fn> }));
h.updateRequestStatus = vi.fn(async () => undefined);

vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: vi.fn(async () => ({})), refreshRequests: vi.fn(async () => undefined), orgMeta: { clientRoleId: 1, features: {} } }),
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [], members: [], dutyMode: 'elements', onDutyCount: 0, units: [], myShift: null, clientRoleId: 1, shifts: [], shiftFor: () => null, elements: [], elementsUnknown: false, elementsWithheld: false }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 99, name: 'Dispatcher', role: 'Dispatcher', roleId: 3, organizationId: 'org-1', permissions: PERMS },
            hasPermission: (p: string) => permissionSatisfied(PERMS, p),
        }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }) }));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        hydratedServiceRequests: h.requests, addResponder: vi.fn(), taskElement: vi.fn(),
        updateRequestStatus: h.updateRequestStatus, addRequestNote: vi.fn(), attachOperation: vi.fn(), acceptRequest: vi.fn(),
        refuseRequest: vi.fn(), cancelRequest: vi.fn(), startMission: vi.fn(), deleteRequest: vi.fn(),
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false), playSound: () => {}, volume: 50, setVolume: () => {} }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: [], refresh: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(async () => null), getStateSubset: vi.fn(async () => ({})) } }));

const { NavigationProvider } = await import('../contexts/NavigationContext');
const ServiceRequestDetailView = (await import('../components/views/operations/ServiceRequestDetailView')).default;

h.requests = [A, B];
const noop = () => {};
/** RequestDetailViewWrapper's shape: one ServiceRequestDetailView, its `request` the shell's selectedRequest, keyed by its id. */
function Shell() {
    const [req, setReq] = useState<HydratedServiceRequest>(A);
    return (
        <>
            <button type="button" onClick={() => setReq(B)}>move to B</button>
            <ServiceRequestDetailView
                key={req.id}
                request={req}
                dialogAsked={false}
                closeDialogs={noop}
                onBack={noop}
                openCompleteModal={noop} openRateRequestModal={noop} openAddResponderModal={noop}
                openUpdateStatusModal={noop} openTriageModal={noop} openDispatchModal={noop}
            />
        </>
    );
}

afterEach(cleanup);

// RULE: a Stand down asked on one request never stands over, or is submitted for, another.
describe("the request record's own Stand down across a move to another request", () => {
    it("Stand down opened on A with a reason typed for A's client, then the record moves to B: nothing of A's is asked over B", async () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Stand down' }));
        const dialog = document.querySelector('dialog');
        if (!dialog) throw new Error('no dialog');
        fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'Cara, we cannot reach Port Olisar tonight.' } });
        // Back/forward or a push tap: viewRequestDetails(B), the view key stays 'request-detail'.
        fireEvent.click(screen.getByText('move to B'));
        const still = document.querySelector('dialog');
        let submittedFor: unknown = null;
        if (still) {
            const form = still.querySelector('form');
            if (form) fireEvent.submit(form);
            await vi.waitFor(() => expect(h.updateRequestStatus).toHaveBeenCalled());
            submittedFor = h.updateRequestStatus.mock.calls[0];
        }
        // Wanted: the stand-down asked on A is gone once B is on screen; nothing of A's is written to B.
        expect({ dialogStillUp: !!still, submittedFor }).toEqual({ dialogStillUp: false, submittedFor: null });
    });
});
