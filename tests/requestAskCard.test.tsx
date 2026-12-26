import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest, PersistentNotification } from '../types';

// =============================================================================
// The ask card on the request detail: an OPEN crew_ask on THIS request, answered here
// =============================================================================
// The REAL ServiceRequestDetailView against mocked hooks (the requestDetail harness, plus the
// spine). What is pinned:
//   - the card leads the rail for the viewer who holds an open `crew_ask` action row whose
//     source is THIS request — and for nothing else: a resolved ask, another request's ask, an
//     fyi, or another type on the same source draws no card;
//   - Join calls `joinRequest(requestId)` once, re-reads the inbox, and the card is gone at
//     once; "Not this time" does the same through `declineAsk`;
//   - both controls are busy while an answer is in flight and a second click sends nothing;
//   - a refusal is the risk toast with the server's words, the inbox is NOT re-read, and the
//     card stays so the answer can be tried again;
//   - a new ask (a new row id) after an answered one shows the card again.

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const BOARD_PERMS = ['request:accept', 'request:manage_responders'];

const client = { id: 7, name: 'Cara Client', rsiHandle: 'cara', avatarUrl: '/c.png', reputation: 58, createdAt: '2026-03-04T00:00:00.000Z' };

function req(over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest {
    return {
        id: 'SR-ABC123',
        clientId: 7,
        client: client as unknown as HydratedServiceRequest['client'],
        serviceType: 'Medical',
        location: 'Lorville',
        description: 'Two ships down.',
        status: ServiceRequestStatus.Accepted,
        urgency: UrgencyLevel.High,
        threatLevel: ThreatLevel.None,
        createdAt: at(-20 * MIN),
        updatedAt: at(-10 * MIN),
        acceptedAt: at(-10 * MIN),
        rated: false,
        assignedMembers: [],
        assignedMemberIds: [],
        door: 'client_home',
        queuedReason: null,
        statusHistory: [{ status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true }],
        ...over,
    } as HydratedServiceRequest;
}

const ask = (over: Partial<PersistentNotification> = {}): PersistentNotification => ({
    id: 901,
    type: 'crew_ask',
    title: 'You were asked to crew a request',
    body: 'A dispatcher asked you to join the crew. Open it to answer.',
    link: 'requests/SR-ABC123',
    metadata: { requestId: 'SR-ABC123', askedBy: 9 },
    readAt: null,
    createdAt: at(-5 * MIN),
    kind: 'action',
    category: 'ops_duty',
    source: 'request',
    sourceId: 'SR-ABC123',
    resolvedAt: null,
    resolvedBy: null,
    voice: null,
    recipients: null,
    ...over,
});

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, organizationId: 'org-ours' } as Record<string, unknown>,
    rows: [] as unknown[],
    notifications: [] as unknown[],
    refreshNotifications: vi.fn(),
    joinRequest: vi.fn(),
    declineAsk: vi.fn(),
    acceptRequest: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(),
    getServiceRequest: vi.fn(),
}));

const crew = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => ({})),
    refreshRequests: vi.fn(async () => undefined),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { ...h.currentUser, permissions: h.permissions },
        hasPermission: (p: string) => h.permissions.includes(p),
    }),
    useFormatDate: () => ({ prefs: {} }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        hydratedServiceRequests: h.rows,
        joinRequest: h.joinRequest,
        declineAsk: h.declineAsk,
        acceptRequest: h.acceptRequest,
        updateRequestStatus: vi.fn(),
        addRequestNote: vi.fn(),
        attachOperation: vi.fn(),
        cancelRequest: vi.fn(),
        startMission: vi.fn(),
        deleteRequest: vi.fn(),
    }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({
        notifications: h.notifications,
        unreadCount: 0,
        openActionCount: h.notifications.length,
        loaded: true,
        refresh: h.refreshNotifications,
        markRead: vi.fn(),
        markAllRead: vi.fn(),
        deleteNotification: vi.fn(),
    }),
}));
// The crew edited in place reads the requests slice, sends through rpcAction and reads again with refreshRequests; the
// roster names someone just added.
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: crew.rpcAction, refreshRequests: crew.refreshRequests, hydratedServiceRequests: h.rows }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: vi.fn(), viewDossier: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: h.getServiceRequest } }));

const ServiceRequestDetailView = (await import('../components/views/operations/ServiceRequestDetailView')).default;

const modals = {
    onBack: vi.fn(),
    openCompleteModal: vi.fn(),
    openRateRequestModal: vi.fn(),
    openAddResponderModal: vi.fn(),
    openUpdateStatusModal: vi.fn(),
    openTriageModal: vi.fn(),
    openDispatchModal: vi.fn(),
};

const renderDetail = (request: HydratedServiceRequest = req()) => render(<ServiceRequestDetailView request={request} {...modals} />);

const rail = () => screen.getByRole('complementary', { name: 'Request rail' });
const card = () => screen.queryByTestId('ask-card');

beforeEach(() => {
    vi.clearAllMocks();
    h.permissions = [...BOARD_PERMS];
    h.rows = [];
    h.notifications = [];
    // The detail's own caution read stays pending; it is beside the point here.
    h.getServiceRequest.mockReturnValue(new Promise(() => {}));
    h.refreshNotifications.mockResolvedValue(undefined);
    h.joinRequest.mockResolvedValue(undefined);
    h.declineAsk.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('the ask card — when it is drawn', () => {
    it('leads the rail for an OPEN crew_ask on THIS request, with the two answers', () => {
        h.notifications = [ask()];
        renderDetail();
        const c = card();
        expect(c).not.toBeNull();
        expect(rail().firstElementChild).toBe(c);
        expect(within(c as HTMLElement).getByText('ASKED TO CREW')).toBeInTheDocument();
        expect(within(c as HTMLElement).getByText('A dispatcher asked you to join this crew.')).toBeInTheDocument();
        expect(within(c as HTMLElement).getByRole('button', { name: 'Join' })).toBeInTheDocument();
        expect(within(c as HTMLElement).getByRole('button', { name: 'Not this time' })).toBeInTheDocument();
        // The status card still follows it — nothing else in the rail moved.
        expect(rail().children[1]).toHaveAttribute('aria-label', 'Status');
    });

    it('is absent on a CLOSED row even while the inbox still holds the open ask — the close withdraws it server-side and a Join would only refuse', () => {
        h.notifications = [ask()];
        for (const status of [ServiceRequestStatus.Success, ServiceRequestStatus.Cancelled, ServiceRequestStatus.Refused]) {
            cleanup();
            renderDetail(req({ status, acceptedAt: at(-10 * MIN) }));
            expect(card()).toBeNull();
            expect(screen.queryByRole('button', { name: 'Join' })).toBeNull();
        }
    });

    it('is absent with no rows at all, and the status card leads the rail as before', () => {
        renderDetail();
        expect(card()).toBeNull();
        expect(rail().firstElementChild).toHaveAttribute('aria-label', 'Status');
    });

    it.each([
        ['a resolved ask', ask({ resolvedAt: at(-1 * MIN), resolvedBy: { by: 'user', userId: 5 } as PersistentNotification['resolvedBy'] })],
        ["another request's ask", ask({ sourceId: 'SR-OTHER1', link: 'requests/SR-OTHER1', metadata: { requestId: 'SR-OTHER1' } })],
        ['an fyi on this request', ask({ kind: 'fyi', type: 'crew_ask_answered' })],
        ['another action type on this request', ask({ type: 'something_else' })],
        ['an ask from another source with this id', ask({ source: 'operation' })],
    ])('is absent for %s', (_label, row) => {
        h.notifications = [row];
        renderDetail();
        expect(card()).toBeNull();
    });

    it('is drawn from THIS request\'s row even when the inbox holds other rows first', () => {
        h.notifications = [ask({ id: 1, sourceId: 'SR-OTHER1' }), ask({ id: 2, kind: 'fyi' }), ask({ id: 3 })];
        renderDetail();
        expect(card()).not.toBeNull();
    });
});

describe('the ask card — answering', () => {
    it('Join calls joinRequest once with the request id, re-reads the inbox, and the card goes at once', async () => {
        h.notifications = [ask()];
        renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Join' }));
        await waitFor(() => expect(card()).toBeNull());
        expect(h.joinRequest).toHaveBeenCalledTimes(1);
        expect(h.joinRequest).toHaveBeenCalledWith('SR-ABC123');
        expect(h.declineAsk).not.toHaveBeenCalled();
        await waitFor(() => expect(h.refreshNotifications).toHaveBeenCalledTimes(1));
        expect(h.addToast).not.toHaveBeenCalled();
        // The rail is the plain one again, with the status card first.
        expect(rail().firstElementChild).toHaveAttribute('aria-label', 'Status');
    });

    it('Not this time calls declineAsk once with the request id, re-reads the inbox, and the card goes', async () => {
        h.notifications = [ask()];
        renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Not this time' }));
        await waitFor(() => expect(card()).toBeNull());
        expect(h.declineAsk).toHaveBeenCalledTimes(1);
        expect(h.declineAsk).toHaveBeenCalledWith('SR-ABC123');
        expect(h.joinRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(h.refreshNotifications).toHaveBeenCalledTimes(1));
    });

    it('both answers are busy while one is in flight, and a second click sends nothing', async () => {
        h.notifications = [ask()];
        let settle: () => void = () => {};
        h.joinRequest.mockReturnValueOnce(new Promise<void>(resolve => { settle = resolve; }));
        renderDetail();
        const join = screen.getByRole('button', { name: 'Join' });
        const decline = screen.getByRole('button', { name: 'Not this time' });
        fireEvent.click(join);
        await waitFor(() => expect(join).toHaveAttribute('aria-busy', 'true'));
        expect(decline).toHaveAttribute('aria-busy', 'true');
        expect(decline).toBeDisabled();
        fireEvent.click(join);
        fireEvent.click(decline);
        expect(h.joinRequest).toHaveBeenCalledTimes(1);
        expect(h.declineAsk).not.toHaveBeenCalled();
        settle();
        await waitFor(() => expect(card()).toBeNull());
    });

    it('a refusal is the risk toast with the server\'s words; the inbox is not re-read and the card stays', async () => {
        h.notifications = [ask()];
        h.joinRequest.mockRejectedValueOnce(new Error('You were not asked to crew this request.'));
        renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Join' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast).toHaveBeenCalledWith('You did not join the crew', null, '', { variant: 'error', description: 'You were not asked to crew this request.' });
        expect(h.refreshNotifications).not.toHaveBeenCalled();
        expect(card()).not.toBeNull();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled());
        expect(screen.getByRole('button', { name: 'Not this time' })).toBeEnabled();
    });

    it('a declined refusal is its own toast', async () => {
        h.notifications = [ask()];
        h.declineAsk.mockRejectedValueOnce(new Error('This request is closed.'));
        renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Not this time' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('The ask was not declined', null, '', { variant: 'error', description: 'This request is closed.' }));
        expect(card()).not.toBeNull();
    });

    it('a NEW ask after an answered one (a new row id) shows the card again; the same row stays hidden until the inbox drops it', async () => {
        h.notifications = [ask({ id: 901 })];
        const view = renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Join' }));
        await waitFor(() => expect(card()).toBeNull());
        // The inbox still holds the same row (the refetch has not landed): hidden.
        view.rerender(<ServiceRequestDetailView request={req()} {...modals} />);
        expect(card()).toBeNull();
        // A different open ask on the same request is a new question.
        h.notifications = [ask({ id: 902 })];
        view.rerender(<ServiceRequestDetailView request={req()} {...modals} />);
        expect(card()).not.toBeNull();
    });
});
