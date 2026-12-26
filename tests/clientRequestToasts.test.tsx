import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, type PersistentNotification } from '../types';
import { REQUEST_ACT_EVENT, REQUEST_ROW_READ_EVENT, requestReadOrder } from '../lib/requestToastReads';

// The client is told once per step, in their words, by the status writer's notice, and never about a responder
// joining. With the app open that notice is their one tell: its row toasts as it lands in their inbox (once per row,
// with the sound), and the realtime relays (request_update, responder_change) toast only board readers and the peers
// already on the request.

const h = vi.hoisted(() => ({
    currentUser: null as Record<string, unknown> | null,
    requests: [] as Array<Record<string, unknown>>,
    toasts: [] as string[],
    toastOptions: [] as Array<Record<string, unknown> | undefined>,
    sounds: 0,
    inbox: { notifications: [] as unknown[], loaded: true } as { notifications: unknown[]; loaded: boolean } | null,
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: h.requests }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { assignmentSoundUrl: 'assign.mp3', newRequestSoundUrl: 'new.mp3' } }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (title: string, _icon: unknown, _className: string, options?: Record<string, unknown>) => {
            h.toasts.push(title);
            h.toastOptions.push(options);
        },
        playSound: () => { h.sounds += 1; },
    }),
}));

vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotificationsIfAny: () => h.inbox }));

const NotificationListener = (await import('../components/utility/NotificationListener')).default;

const CLIENT_ID = 42;
const client = { id: CLIENT_ID, organizationId: 'org-1', name: 'A client', role: 'Client', permissions: ['request:create', 'request:cancel', 'request:rate'] };
/** A board member who raised the request themselves: its client, as far as the notices go. */
const staffClient = { ...client, role: 'Member', permissions: ['request:accept', 'request:complete', 'request:create'] };
const peer = { id: 7, organizationId: 'org-1', name: 'A responder', role: 'Member', permissions: ['request:accept', 'request:complete'] };
const boardMember = { id: 8, organizationId: 'org-1', name: 'A dispatcher', role: 'Dispatcher', permissions: ['request:dispatch'] };

// Security stage 3 (question 2): the signal names the request alone; the status reaches this tab through its own by-id read
// of the request (DataCoreContext patches it by id), which lands in the list and is told as it lands (DataContext,
// lib/requestToastReads.ts). A read takes its place in the one order as it asks.
type Rerender = (ui: React.ReactElement) => void;
const signal = (detail: Record<string, unknown> = { requestId: 'req-1' }) => act(() => {
    window.dispatchEvent(new CustomEvent('app:realtime:request-update', { detail }));
});
const beginRead = () => requestReadOrder();
const relist = (rerender: Rerender, status: string) => {
    h.requests = [{ ...h.requests[0], status }];
    rerender(<NotificationListener />);
};
const reRead = (rerender: Rerender, status: string, began = beginRead()) => {
    relist(rerender, status);
    act(() => {
        window.dispatchEvent(new CustomEvent(REQUEST_ROW_READ_EVENT, { detail: { requestId: 'req-1', began, status, clientId: h.requests[0]!.clientId } }));
    });
};
/** This tab's own act (RequestsContext): sent, and painted at the press. */
// An act that shows its result at the press carries its paint (RequestsContext sendPainted), as this one does.
const paintAct = (rerender: Rerender, status: string) => {
    const paint = (row: { status: string }) => ({ ...row, status });
    act(() => { window.dispatchEvent(new CustomEvent(REQUEST_ACT_EVENT, { detail: { requestId: 'req-1', paint } })); });
    relist(rerender, status);
};
const fireStatus = (rerender: Rerender, status: string) => { signal(); reRead(rerender, status); };
const fireResponder = (action: 'assigned' | 'unassigned') => act(() => {
    window.dispatchEvent(new CustomEvent('app:realtime:responder-change', {
        detail: { requestId: 'req-1', userId: 9, action },
    }));
});

beforeEach(() => {
    h.toasts = [];
    h.toastOptions = [];
    h.sounds = 0;
    h.inbox = { notifications: [], loaded: true };
    h.requests = [{ id: 'req-1', clientId: CLIENT_ID, assignedMemberIds: [7, 9], status: ServiceRequestStatus.Submitted }];
});
afterEach(cleanup);

describe('the realtime relays add no tell for the request\'s client', () => {
    for (const who of [{ label: 'a Client', user: client }, { label: 'a board member who raised it', user: staffClient }]) {
        it(`${who.label}: no toast and no sound on any move of their request`, () => {
            h.currentUser = who.user;
            const { rerender } = render(<NotificationListener />);
            for (const status of Object.values(ServiceRequestStatus)) fireStatus(rerender, status);
            expect(h.toasts).toEqual([]);
            expect(h.sounds).toBe(0);
        });

        it(`${who.label}: no toast and no sound when a responder joins or leaves`, () => {
            h.currentUser = who.user;
            render(<NotificationListener />);
            fireResponder('assigned');
            fireResponder('unassigned');
            expect(h.toasts).toEqual([]);
            expect(h.sounds).toBe(0);
        });
    }
});

describe('the staff toasts stay', () => {
    it('a peer already on the request hears a responder join and leave', () => {
        h.currentUser = peer;
        render(<NotificationListener />);
        fireResponder('assigned');
        fireResponder('unassigned');
        expect(h.toasts).toEqual(['New responder added to your mission', 'Teammate off your mission']);
    });

    it('a board member hears a stand-down and a completion on another member\'s request, read off their own re-read', () => {
        h.currentUser = boardMember;
        const { rerender } = render(<NotificationListener />);
        signal();
        expect(h.toasts).toEqual([]);
        reRead(rerender, ServiceRequestStatus.Refused);
        fireStatus(rerender, ServiceRequestStatus.Success);
        expect(h.toasts).toEqual(['Request Refused', 'Request Completed']);
        expect(h.toastOptions.map((o) => o?.requestId)).toEqual(['req-1', 'req-1']);
    });

    it('the signal alone says nothing: a forged status on it, a re-read that moved nothing, a request this tab does not hold', () => {
        h.currentUser = boardMember;
        const { rerender } = render(<NotificationListener />);
        signal({ requestId: 'req-1', status: ServiceRequestStatus.Refused, clientId: 1 });
        reRead(rerender, ServiceRequestStatus.Submitted);
        signal({ requestId: 'req-other' });
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual([]);
        expect(h.sounds).toBe(0);
    });

    it("the actor's own tab painted the move before it sent: its re-read moves nothing, so it is not toasted", () => {
        h.currentUser = boardMember;
        const { rerender } = render(<NotificationListener />);
        paintAct(rerender, ServiceRequestStatus.Success);
        signal();
        reRead(rerender, ServiceRequestStatus.Success);
        expect(h.toasts).toEqual([]);
    });
});

// Review: the toast settles only on a by-id read begun after the signal, never on a change to the list, and a request this tab
// acts on is let go. Before, a signal whose re-read moved nothing stayed waiting, and the actor's next paint toasted them at
// their own press, with the warning sound, whatever the server then answered.
describe('the actor is never toasted at their own move', () => {
    beforeEach(() => {
        h.currentUser = boardMember;
        h.requests = [{ id: 'req-1', clientId: CLIENT_ID, assignedMemberIds: [7, 9], status: ServiceRequestStatus.InProgress }];
    });

    it('a note and its signal, then the same dispatcher marks it Failed: their paint says nothing, nor its own signal', () => {
        const { rerender } = render(<NotificationListener />);
        signal();
        reRead(rerender, ServiceRequestStatus.InProgress);
        relist(rerender, ServiceRequestStatus.Failed);
        signal();
        reRead(rerender, ServiceRequestStatus.Failed);
        expect(h.toasts).toEqual([]);
        expect(h.sounds).toBe(0);
    });

    it("an act's own signal, then the actor's next act seconds later: the second paint says nothing", () => {
        const { rerender } = render(<NotificationListener />);
        signal();
        reRead(rerender, ServiceRequestStatus.InProgress);
        relist(rerender, ServiceRequestStatus.Success);
        expect(h.toasts).toEqual([]);
        expect(h.sounds).toBe(0);
    });

    it("another's signal, its read still out when this tab acts: the read carrying this tab's own move says nothing", () => {
        const { rerender } = render(<NotificationListener />);
        signal();
        const out = beginRead();
        paintAct(rerender, ServiceRequestStatus.Failed);
        reRead(rerender, ServiceRequestStatus.Failed, out);
        signal();
        reRead(rerender, ServiceRequestStatus.Failed);
        expect(h.toasts).toEqual([]);
    });

    // An act that moves no status (a note, a responder) while another's move waits keeps that move as news.
    it("another's refusal signal, then this tab's note while the read is out: the read toasts it once", () => {
        const { rerender } = render(<NotificationListener />);
        signal();
        const out = beginRead();
        act(() => { window.dispatchEvent(new CustomEvent(REQUEST_ACT_EVENT, { detail: { requestId: 'req-1' } })); });
        reRead(rerender, ServiceRequestStatus.Refused, out);
        expect(h.toasts).toEqual(['Request Refused']);
    });

    it('a change to the list alone says nothing; the read begun after the signal does, once', () => {
        const { rerender } = render(<NotificationListener />);
        signal();
        relist(rerender, ServiceRequestStatus.Refused);
        expect(h.toasts).toEqual([]);
        reRead(rerender, ServiceRequestStatus.Refused);
        relist(rerender, ServiceRequestStatus.Refused);
        expect(h.toasts).toEqual(['Request Refused']);
        expect(h.sounds).toBe(1);
    });

    it('a read begun before the signal says nothing, whatever it carries; the one begun after it does', () => {
        const { rerender } = render(<NotificationListener />);
        const early = beginRead();
        signal();
        reRead(rerender, ServiceRequestStatus.Refused, early);
        expect(h.toasts).toEqual([]);
        reRead(rerender, ServiceRequestStatus.Refused);
        expect(h.toasts).toEqual(['Request Refused']);
    });

    it('two signals, the first read begun between them: it says what it carries, and the move after it is read too', () => {
        const { rerender } = render(<NotificationListener />);
        signal();
        const between = beginRead();
        signal();
        reRead(rerender, ServiceRequestStatus.InProgress, between);
        expect(h.toasts).toEqual([]);
        reRead(rerender, ServiceRequestStatus.Cancelled);
        expect(h.toasts).toEqual(['Request Cancelled']);
    });

    it('a read that lands after the wait says nothing', () => {
        const { rerender } = render(<NotificationListener />);
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        signal();
        const out = beginRead();
        clock.mockReturnValue(now + 31_000);
        reRead(rerender, ServiceRequestStatus.Refused, out);
        clock.mockRestore();
        expect(h.toasts).toEqual([]);
    });
});

// The row exactly as the status writer writes it for the client (lib/db/requests.ts updateRequestStatus; the same marks are
// asserted on the writer in clientRequestNotices.test.ts).
const REQ = 'SR-A1B2C3';
let nextNoticeId = 100;
const notice = (title: string, body: string, over: Partial<PersistentNotification> = {}): PersistentNotification => ({
    id: nextNoticeId++,
    type: 'request', kind: 'fyi', category: 'about_me', source: 'request', sourceId: REQ,
    title, body, link: `?view=request-detail&request=${REQ}`, metadata: { requestId: REQ },
    readAt: null, createdAt: new Date().toISOString(), resolvedAt: null, resolvedBy: null, voice: null, recipients: null,
    ...over,
});
const accepted = () => notice('Request accepted', 'Your request was accepted.');
const onTheWay = () => notice('Crew on the way', 'A crew is on the way for your request.');
/** A refetch of the inbox: a fresh array, as PersistentNotificationsContext.refresh sets it. */
const inboxNow = (rows: PersistentNotification[], loaded = true) => { h.inbox = { notifications: [...rows], loaded }; };

describe('with the app open, the client\'s notice toasts once as its row lands', () => {
    for (const who of [{ label: 'a Client', user: client }, { label: 'a board member who raised it', user: staffClient }]) {
        it(`${who.label}: each move's row toasts once, in its own words, with the sound; a refetch repeats nothing`, () => {
            h.currentUser = who.user;
            const earlier = notice('Request seen', 'Your request has been seen.');
            inboxNow([earlier]);
            const { rerender } = render(<NotificationListener />);
            expect(h.toasts).toEqual([]);

            const first = accepted();
            inboxNow([first, earlier]);
            rerender(<NotificationListener />);
            expect(h.toasts).toEqual(['Request accepted']);
            expect(h.toastOptions[0]).toMatchObject({ description: 'Your request was accepted.', requestId: REQ, silent: true });
            expect(h.sounds).toBe(1);

            inboxNow([first, earlier]);
            rerender(<NotificationListener />);
            fireStatus(rerender, ServiceRequestStatus.Accepted);
            expect(h.toasts).toEqual(['Request accepted']);
            expect(h.sounds).toBe(1);

            inboxNow([onTheWay(), first, earlier]);
            rerender(<NotificationListener />);
            expect(h.toasts).toEqual(['Request accepted', 'Crew on the way']);
            expect(h.sounds).toBe(2);
        });
    }

    it('what the inbox held before and at its first load is not news', () => {
        h.currentUser = client;
        const held = accepted();
        inboxNow([held], false);
        const { rerender } = render(<NotificationListener />);
        inboxNow([held]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual([]);
        inboxNow([onTheWay(), held]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual(['Crew on the way']);
    });

    it('only the client\'s notice: a responder\'s notice, an owed ask, another type or a row already read stays quiet', () => {
        h.currentUser = client;
        const { rerender } = render(<NotificationListener />);
        inboxNow([
            notice('Responder update', 'A request you are assigned to changed.', { type: 'responder', category: 'ops_duty' }),
            notice('New request', 'A new request needs triage.', { kind: 'action', category: 'work' }),
            notice('New crafting request', 'A new crafting request is open on the board.', { source: 'blueprint' }),
            notice('Request accepted', 'Your request was accepted.', { readAt: new Date().toISOString() }),
        ]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual([]);
        expect(h.sounds).toBe(0);
    });

    it('two moves landing in one read toast in order with one sound', () => {
        h.currentUser = client;
        const { rerender } = render(<NotificationListener />);
        const a = accepted();
        const b = onTheWay();
        inboxNow([b, a]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual(['Request accepted', 'Crew on the way']);
        expect(h.sounds).toBe(1);
    });

    it('another member signing in on this tab is not toasted the last member\'s rows', () => {
        h.currentUser = client;
        const { rerender } = render(<NotificationListener />);
        const theirs = accepted();
        h.currentUser = peer;
        inboxNow([theirs]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual([]);
        inboxNow([notice('Request seen', 'Your request has been seen.', { id: 50 })]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual([]);
        inboxNow([onTheWay()]);
        rerender(<NotificationListener />);
        expect(h.toasts).toEqual(['Crew on the way']);
    });
});
