import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React, { useCallback, useState } from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest } from '../types';

// =============================================================================
// Escape over a request dialog still loading
// =============================================================================
// R asks for Complete; its code is not loaded yet, so nothing is drawn. Escape then is the dialog's, never the
// record's: the view stays, and when the code lands the dialog opens over the record. Leaving the record by its
// button lowers the dialog's flag, so nothing opens over the list when the code lands later.

const PERMS = ['request:complete', 'request:update', 'request:dispatch'];
const client = { id: 70, name: 'Cara Client', rsiHandle: 'cara', avatarUrl: '/c.png', reputation: 58, createdAt: '2026-03-04T00:00:00.000Z' };
const A = {
    id: 'SR-AAA111', serviceType: 'Escort run', location: 'Port Olisar', status: ServiceRequestStatus.InProgress,
    clientId: 70, client, description: 'Two ships down.', urgency: UrgencyLevel.High, threatLevel: ThreatLevel.None,
    createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(), updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    rated: false, assignedMembers: [], assignedMemberIds: [], door: 'client_home', queuedReason: null, statusHistory: [],
} as unknown as HydratedServiceRequest;

const h = vi.hoisted(() => ({ requests: [] as HydratedServiceRequest[] }));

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
        updateRequestStatus: vi.fn(), addRequestNote: vi.fn(), attachOperation: vi.fn(), acceptRequest: vi.fn(),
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

h.requests = [A];
const noop = () => {};
/**
 * DashboardApp's RequestDetailViewWrapper and its modal host, with the Complete dialog's code held: the flag is up
 * from the press, the dialog draws only once `land code` is pressed (useStarted's code arriving).
 */
function Shell() {
    const [view, setView] = useState<'record' | 'list'>('record');
    const [completeAsked, setCompleteAsked] = useState(false);
    const [codeLanded, setCodeLanded] = useState(false);
    const closeDialogs = useCallback(() => setCompleteAsked(false), []);
    return (
        <>
            <span data-testid="view">{view}</span>
            <button type="button" onClick={() => setCodeLanded(true)}>land code</button>
            {view === 'record' && (
                <ServiceRequestDetailView
                    request={A}
                    dialogAsked={completeAsked}
                    closeDialogs={closeDialogs}
                    onBack={() => setView('list')}
                    openCompleteModal={() => setCompleteAsked(true)}
                    openRateRequestModal={noop} openAddResponderModal={noop}
                    openUpdateStatusModal={noop} openTriageModal={noop} openDispatchModal={noop}
                />
            )}
            {completeAsked && codeLanded && <dialog open data-testid="complete-dialog" data-over={view}>Complete</dialog>}
        </>
    );
}

const key = (k: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });

afterEach(cleanup);

describe('a request dialog asked for cold', () => {
    it('Escape while Complete\'s code loads keeps the record, and the dialog opens over the record when the code lands', () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        key('r');
        expect(screen.queryByTestId('complete-dialog')).toBeNull();
        key('Escape');
        expect(screen.getByTestId('view').textContent).toBe('record');
        fireEvent.click(screen.getByText('land code'));
        expect(screen.getByTestId('complete-dialog')).toHaveAttribute('data-over', 'record');
    });

    it('leaving by the record\'s button lowers the flag: the code landing later opens nothing over the list', () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        key('r');
        fireEvent.click(screen.getByRole('button', { name: 'Service requests' }));
        expect(screen.getByTestId('view').textContent).toBe('list');
        fireEvent.click(screen.getByText('land code'));
        expect(screen.queryByTestId('complete-dialog')).toBeNull();
    });

    it('with no dialog asked for, Escape still goes back', () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        key('Escape');
        expect(screen.getByTestId('view').textContent).toBe('list');
    });
});
