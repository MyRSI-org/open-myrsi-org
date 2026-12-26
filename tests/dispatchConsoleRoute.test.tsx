import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { DutyElementWire, DutyShiftWire, HydratedServiceRequest, User } from '../types';

// =============================================================================
// The dispatch console reached by ROUTE, navigated between two requests (the route-swap blind spot)
// =============================================================================
// A fixed-id mount hides a view that keeps the previous record after a route change. So this harness drives what a
// dispatcher drives: the real NavigationProvider and address bar (AddressableRecords), a view switch on the keys
// DashboardApp mounts ('dispatch', 'request-detail' from the navigation's selectedRequest), the real console and the
// real request detail. The console's row opens its record; the next row opens the next record, never the last one; the
// detail's responders by callsign belong to the request on screen (A's crew never lingers on B), and the address
// follows each one.

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const BOARD_PERMS = ['request:triage', 'request:dispatch', 'request:accept', 'request:start', 'request:complete', 'request:update', 'request:manage_responders'];

const member = (id: number, name: string): User => ({ id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: true, permissions: [], createdAt: '' } as unknown as User);
const shift = (id: string, userId: number): DutyShiftWire => ({
    id, userId, capability: 'Medical', state: 'available', startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
});
const DEE = member(4, 'Dee');
const FIN = member(6, 'Fin');
const GUS = member(7, 'Gus');
const client = { id: 70, name: 'Cara Client', rsiHandle: 'cara', avatarUrl: '/c.png', reputation: 58, createdAt: '2026-03-04T00:00:00.000Z' };

const req = (over: Partial<HydratedServiceRequest>): HydratedServiceRequest => ({
    clientId: 70, client, description: 'Two ships down.', urgency: UrgencyLevel.High, threatLevel: ThreatLevel.None,
    createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(), updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    rated: false, assignedMembers: [], assignedMemberIds: [], door: 'client_home', queuedReason: null, statusHistory: [],
    ...over,
} as unknown as HydratedServiceRequest);

/** A: a crew tasked on it (Rescue 1, three responders); B: filed, nobody on it. */
const A = req({
    id: 'SR-AAA111', serviceType: 'Escort run', location: 'Port Olisar', status: ServiceRequestStatus.InProgress,
    assignedMembers: [DEE, FIN, GUS], assignedMemberIds: [4, 6, 7], leadResponderId: 4,
    responderElements: [4, 6, 7].map((userId) => ({ userId, elementId: 'e-crew', callsign: 'Rescue 1' })),
});
const B = req({ id: 'SR-BBB222', serviceType: 'Medical evac', location: 'Daymar', status: ServiceRequestStatus.Submitted });

const CREW: DutyElementWire = {
    id: 'e-crew', kind: 'crew', callsign: 'Rescue 1', capability: 'Medical',
    members: [{ shiftId: 's4', seat: 'pilot', isLead: true }, { shiftId: 's6', seat: 'crew', isLead: false }, { shiftId: 's7', seat: 'crew', isLead: false }],
    state: 'tasked', standsDownAt: LIVE_END, net: null,
};

const h = vi.hoisted(() => ({
    requests: [] as HydratedServiceRequest[],
    taskElement: vi.fn(async () => {}),
    addResponder: vi.fn(async () => {}),
}));

vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: vi.fn(async () => ({})), refreshRequests: vi.fn(async () => undefined), orgMeta: { clientRoleId: 1, features: {} } }),
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [DEE, FIN, GUS], members: [DEE, FIN, GUS], dutyMode: 'elements', onDutyCount: 3, units: [], myShift: null, clientRoleId: 1,
        shifts: [shift('s4', 4), shift('s6', 6), shift('s7', 7)],
        shiftFor: () => null, elements: [CREW], elementsUnknown: false, elementsWithheld: false,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 99, name: 'Dispatcher', role: 'Dispatcher', roleId: 3, organizationId: 'org-1', permissions: BOARD_PERMS },
            hasPermission: (p: string) => permissionSatisfied(BOARD_PERMS, p),
        }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }) }));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        hydratedServiceRequests: h.requests, addResponder: h.addResponder, taskElement: h.taskElement,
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
// A heavy child with its own tests; here it only has to exist.
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AddressableRecords = (await import('../components/layout/AddressableRecords')).default;
const DispatchCenterView = (await import('../components/views/operations/DispatchCenterView')).default;
const ServiceRequestDetailView = (await import('../components/views/operations/ServiceRequestDetailView')).default;

const noop = () => {};
/** DashboardApp's RequestDetailViewWrapper, on the real navigation state (no key, as the app mounts it). */
function RequestDetail() {
    const { selectedRequest, returnFromRequest, requestBackLabel } = useNavigation();
    if (!selectedRequest) return null;
    return (
        <ServiceRequestDetailView
            request={selectedRequest}
            onBack={returnFromRequest}
            backLabel={requestBackLabel}
            openCompleteModal={noop} openRateRequestModal={noop} openAddResponderModal={noop}
            openUpdateStatusModal={noop} openTriageModal={noop} openDispatchModal={noop}
        />
    );
}

/** DashboardApp's switch for the keys under test; without the address layer no history entry is written. */
function Shell({ address = true }: { address?: boolean }) {
    const { activeView, setActiveView, viewRequestDetails } = useNavigation();
    return (
        <>
            {address && <AddressableRecords />}
            <span data-testid="view">{activeView}</span>
            <button type="button" onClick={() => setActiveView('dispatch')}>go dispatch</button>
            <button type="button" onClick={() => viewRequestDetails(A)}>open A</button>
            <main>
                {activeView === 'dispatch' && <DispatchCenterView />}
                {activeView === 'request-detail' && <RequestDetail />}
            </main>
        </>
    );
}

const renderShell = () => render(<NavigationProvider><Shell /></NavigationProvider>);
const view = () => screen.getByTestId('view').textContent;
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const openRow = (serviceType: string) => {
    const row = screen.getAllByTestId('incident-row').find((r) => within(r).queryByText(serviceType) !== null)!;
    fireEvent.click(row);
};

beforeEach(() => {
    h.requests = [A, B];
    window.history.replaceState({}, '', '/');
});
afterEach(cleanup);

describe('the console through the router, between two requests', () => {
    it('A, back, B: each row opens its own record, and A\'s crew never lingers on B', async () => {
        renderShell();
        fireEvent.click(screen.getByText('go dispatch'));
        expect(view()).toBe('dispatch');
        // The tasked crew reads on its row by callsign.
        const rowA = screen.getAllByTestId('incident-row').find((r) => within(r).queryByText('Escort run') !== null)!;
        expect(within(rowA).getByTestId('incident-crew')).toHaveTextContent('Rescue 1, 3 crew');

        openRow('Escort run');
        expect(view()).toBe('request-detail');
        expect(title()).toBe('Escort run · Port Olisar');
        expect(screen.getByRole('region', { name: 'Rescue 1' })).toHaveTextContent('Rescue 1 · 3 crew');
        await waitFor(() => expect(window.location.search).toContain('SR-AAA111'));

        fireEvent.click(screen.getByText('go dispatch'));
        expect(view()).toBe('dispatch');
        openRow('Medical evac');
        expect(title()).toBe('Medical evac · Daymar');
        expect(screen.getByTestId('ref')).toHaveTextContent('REF-BBB222');
        expect(screen.queryByTestId('responders-by-callsign')).toBeNull();
        await waitFor(() => expect(window.location.search).toContain('SR-BBB222'));
        expect(window.location.search).not.toContain('SR-AAA111');
    });

    it('B to A without leaving the record: the detail swaps to A, crew and all', async () => {
        renderShell();
        fireEvent.click(screen.getByText('go dispatch'));
        openRow('Medical evac');
        expect(title()).toBe('Medical evac · Daymar');
        expect(screen.queryByTestId('responders-by-callsign')).toBeNull();

        fireEvent.click(screen.getByText('open A'));
        expect(title()).toBe('Escort run · Port Olisar');
        expect(screen.getByTestId('ref')).toHaveTextContent('REF-AAA111');
        expect(screen.getByRole('region', { name: 'Rescue 1' })).toHaveTextContent('Rescue 1 · 3 crew');
        await waitFor(() => expect(window.location.search).toContain('SR-AAA111'));
    });
});

// dispatch-3: a record opened from the console goes back to the console. Its first crumb reads Dispatch, and the crumb and
// Esc return there, stepping back through the record's own history entry where the address layer pushed one. A plain open
// keeps Service requests.
describe('the way back from a record opened on the console (dispatch-3)', () => {
    const crumb = (label: string) => within(screen.getByTestId('request-bar')).getByRole('button', { name: label });

    it('row, then the first crumb: it reads Dispatch and lands on the console through history, adding no entry', async () => {
        renderShell();
        fireEvent.click(screen.getByText('go dispatch'));
        await waitFor(() => expect(window.location.search).toContain('view=dispatch'));
        openRow('Escort run');
        await waitFor(() => expect(window.location.search).toContain('SR-AAA111'));
        const depth = window.history.length;
        fireEvent.click(crumb('Dispatch'));
        await waitFor(() => expect(view()).toBe('dispatch'));
        await waitFor(() => expect(window.location.search).toContain('view=dispatch'));
        expect(window.history.length).toBe(depth);
    });

    it('row, then Esc: lands on the console', async () => {
        renderShell();
        fireEvent.click(screen.getByText('go dispatch'));
        await waitFor(() => expect(window.location.search).toContain('view=dispatch'));
        openRow('Medical evac');
        await waitFor(() => expect(window.location.search).toContain('SR-BBB222'));
        fireEvent.keyDown(window, { key: 'Escape' });
        await waitFor(() => expect(view()).toBe('dispatch'));
    });

    it('with no history entry of its own to step back over, the crumb reopens Dispatch', () => {
        render(<NavigationProvider><Shell address={false} /></NavigationProvider>);
        fireEvent.click(screen.getByText('go dispatch'));
        openRow('Escort run');
        expect(view()).toBe('request-detail');
        fireEvent.click(crumb('Dispatch'));
        expect(view()).toBe('dispatch');
    });

    it('a plain open (a link, the list, the bell) keeps Service requests as the way back, and so does another request opened over it', () => {
        render(<NavigationProvider><Shell address={false} /></NavigationProvider>);
        fireEvent.click(screen.getByText('open A'));
        expect(crumb('Service requests')).toBeInTheDocument();
        fireEvent.click(crumb('Service requests'));
        expect(view()).toBe('requests');
        fireEvent.click(screen.getByText('go dispatch'));
        openRow('Medical evac');
        expect(crumb('Dispatch')).toBeInTheDocument();
        fireEvent.click(screen.getByText('open A'));
        expect(title()).toBe('Escort run · Port Olisar');
        expect(within(screen.getByTestId('request-bar')).queryByRole('button', { name: 'Dispatch' })).toBeNull();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(view()).toBe('requests');
    });

    // Verify: the held origin is let go by a plain open of the SAME request, not only of another one.
    it('the same request opened plainly after the console opened it reads Service requests, and Esc goes there', () => {
        render(<NavigationProvider><Shell address={false} /></NavigationProvider>);
        fireEvent.click(screen.getByText('go dispatch'));
        openRow('Escort run');
        expect(crumb('Dispatch')).toBeInTheDocument();
        fireEvent.click(crumb('Dispatch'));
        expect(view()).toBe('dispatch');
        // A again, from the list, a link or the bell.
        fireEvent.click(screen.getByText('open A'));
        expect(title()).toBe('Escort run · Port Olisar');
        expect(within(screen.getByTestId('request-bar')).queryByRole('button', { name: 'Dispatch' })).toBeNull();
        expect(crumb('Service requests')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(view()).toBe('requests');
    });
});
