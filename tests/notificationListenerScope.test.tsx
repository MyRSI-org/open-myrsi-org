import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import { REQUEST_ROW_READ_EVENT, requestReadOrder } from '../lib/requestToastReads';

// =============================================================================
// Dispatch-board toasts follow PERMISSIONS, not the derived tier
// =============================================================================
// `role` is a DERIVED tier, not a stored fact — inferUserRoleTier
// (lib/db/mappers.ts) computes it from a handful of permissions.
//
//     admin:access                       -> Admin
//     request:dispatch | request:triage  -> Dispatcher
//     request:accept | user:toggle_duty  -> Member
//     otherwise                          -> Client
//
// NotificationListener decided who is "staff" with
// `role === Member || Dispatcher || Admin` — i.e. "not a Client" — so it was
// really testing the union of those five permissions. Three of them are not board
// permissions: user:toggle_duty is not one, and admin:access is a seeded
// DISPATCHER default. A role customised to drop the request:* set while keeping
// either one still received the dispatch-board toast stream: every new service
// request with its service type, and every status change on requests its holder
// has no part in and cannot open.
//
// It now uses canReadRequestBoard, the SAME predicate the server uses to decide
// who may read the board at all, so the toast fires exactly for the people who can
// already see the request it refers to. The tests below fix the two tier
// permissions that are NOT board permissions, because those are the live drift;
// the free-text role name is pinned separately, since the gate must not read the
// field at all.

const h = vi.hoisted(() => ({
    currentUser: null as Record<string, unknown> | null,
    toasts: [] as string[],
    requests: [] as Array<Record<string, unknown>>,
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: h.requests }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: {} }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (title: string) => { h.toasts.push(title); },
        playSound: () => {},
    }),
}));

const NotificationListener = (await import('../components/utility/NotificationListener')).default;

/** A member of the org: an id, a derived role tier, and an explicit perm list. */
const user = (role: string, permissions: string[]) => ({
    id: 5, organizationId: 'org-1', name: 'Someone', role, permissions,
});

/**
 * A request raised: the signal names it alone, then this tab's own read of it, begun after the signal, lands carrying the
 * service type and the requester (lib/requestToastReads.ts).
 */
function fireNewRequest(clientId: number) {
    act(() => {
        window.dispatchEvent(new CustomEvent('app:realtime:new-request', { detail: { id: 'req-1' } }));
    });
    const began = requestReadOrder();
    act(() => {
        window.dispatchEvent(new CustomEvent(REQUEST_ROW_READ_EVENT, {
            detail: { requestId: 'req-1', began, status: 'Submitted', clientId, serviceType: 'Medical' },
        }));
    });
}

beforeEach(() => { h.toasts = []; h.currentUser = null; h.requests = []; });
afterEach(cleanup);

describe('the new-request toast is permission-gated', () => {
    it('fires for a member who holds a dispatch-board permission', () => {
        h.currentUser = user('Member', ['request:accept']);
        render(<NotificationListener />);
        fireNewRequest(99);
        expect(h.toasts.some(t => t.includes('New Priority Request'))).toBe(true);
    });

    it('does NOT fire for admin:access alone — the widening dressed as a narrowing', () => {
        // admin:access resolves to UserRole.Admin and is a seeded DISPATCHER default,
        // so the old "not a Client" test toasted every admin-ish custom role even
        // when it had been stripped of every request:* permission.
        h.currentUser = user('Admin', ['admin:access']);
        render(<NotificationListener />);
        fireNewRequest(99);
        expect(h.toasts).toEqual([]);
    });

    it('does NOT fire for user:toggle_duty alone', () => {
        // The other non-board tier permission. A role customised to drop the
        // request:* set but keep duty toggling still resolved to UserRole.Member.
        h.currentUser = user('Member', ['user:toggle_duty']);
        render(<NotificationListener />);
        fireNewRequest(99);
        expect(h.toasts).toEqual([]);
    });

    it('ignores the role field entirely, whatever it says', () => {
        // The gate must not read `role` at all. A User object carrying a staff tier
        // and no board permission is refused; the field is not consulted.
        for (const role of ['Admin', 'Dispatcher', 'Commander', 'Director']) {
            h.toasts = [];
            h.currentUser = user(role, []);
            const view = render(<NotificationListener />);
            fireNewRequest(99);
            expect(h.toasts, `${role} must not be toasted on the role field alone`).toEqual([]);
            view.unmount();
        }
    });

    it('does not fire for a Client, who holds create/cancel/rate and no board perm', () => {
        h.currentUser = user('Client', ['request:create', 'request:cancel', 'request:rate']);
        render(<NotificationListener />);
        fireNewRequest(99);
        expect(h.toasts).toEqual([]);
    });

    it('does not toast a board member about their OWN request', () => {
        // Pre-existing behaviour that must survive the predicate swap.
        h.currentUser = user('Member', ['request:accept']);
        render(<NotificationListener />);
        fireNewRequest(5);
        expect(h.toasts).toEqual([]);
    });

    it('fires on any of the board permissions, not one hard-coded name', () => {
        for (const perm of ['request:triage', 'request:dispatch', 'request:complete', 'request:view:feedback']) {
            h.toasts = [];
            h.currentUser = user('Something Custom', [perm]);
            const view = render(<NotificationListener />);
            fireNewRequest(99);
            expect(h.toasts.length, `expected a toast for ${perm}`).toBeGreaterThan(0);
            view.unmount();
        }
    });

    it('fails closed on a malformed permission list', () => {
        h.currentUser = { id: 5, organizationId: 'org-1', role: 'Admin', permissions: 'request:accept' };
        render(<NotificationListener />);
        fireNewRequest(99);
        expect(h.toasts).toEqual([]);
    });
});

describe('the new-request toast reads the request, never the signal', () => {
    const signal = (detail: Record<string, unknown>) => act(() => {
        window.dispatchEvent(new CustomEvent('app:realtime:new-request', { detail }));
    });
    const read = (detail: Record<string, unknown>) => act(() => {
        window.dispatchEvent(new CustomEvent(REQUEST_ROW_READ_EVENT, { detail }));
    });

    it('the toast names the service type the read carries, once, and nothing before the read lands', () => {
        h.currentUser = user('Member', ['request:accept']);
        render(<NotificationListener />);
        signal({ id: 'req-1', serviceType: 'Forged', clientId: 99 });
        expect(h.toasts).toEqual([]);
        const began = requestReadOrder();
        read({ requestId: 'req-1', began, status: 'Submitted', clientId: 99, serviceType: 'Rescue' });
        read({ requestId: 'req-1', began: requestReadOrder(), status: 'Submitted', clientId: 99, serviceType: 'Rescue' });
        expect(h.toasts).toEqual(['New Priority Request: Rescue']);
    });

    it('a request the reader cannot read (the read carries none) is never toasted', () => {
        h.currentUser = user('Member', ['request:accept']);
        render(<NotificationListener />);
        signal({ id: 'req-1' });
        read({ requestId: 'req-1', began: requestReadOrder(), status: null, clientId: null, serviceType: null });
        expect(h.toasts).toEqual([]);
    });

    it('a read begun before the signal settles nothing; one begun after does', () => {
        h.currentUser = user('Member', ['request:accept']);
        render(<NotificationListener />);
        const early = requestReadOrder();
        signal({ id: 'req-1' });
        read({ requestId: 'req-1', began: early, status: 'Submitted', clientId: 99, serviceType: 'Medical' });
        expect(h.toasts).toEqual([]);
        read({ requestId: 'req-1', began: requestReadOrder(), status: 'Submitted', clientId: 99, serviceType: 'Medical' });
        expect(h.toasts).toEqual(['New Priority Request: Medical']);
    });

    it('a request the reader raised, by the read\'s requester, is not toasted', () => {
        h.currentUser = user('Member', ['request:accept']);
        render(<NotificationListener />);
        signal({ id: 'req-1', clientId: 99 });
        read({ requestId: 'req-1', began: requestReadOrder(), status: 'Submitted', clientId: 5, serviceType: 'Medical' });
        expect(h.toasts).toEqual([]);
    });
});

describe('the request-status toast follows the same gate', () => {
    // The signal names the request alone; the status comes from this tab's own by-id read, begun after it
    // (lib/requestToastReads.ts).
    const completes = (rerender: (ui: React.ReactElement) => void) => {
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:request-update', { detail: { requestId: 'req-1' } })); });
        const began = requestReadOrder();
        h.requests = [{ id: 'req-1', status: 'Success', clientId: 99 }];
        rerender(<NotificationListener />);
        act(() => { window.dispatchEvent(new CustomEvent(REQUEST_ROW_READ_EVENT, { detail: { requestId: 'req-1', began, status: 'Success', clientId: 99 } })); });
    };
    beforeEach(() => { h.requests = [{ id: 'req-1', status: 'In-Progress', clientId: 99 }]; });

    it('fires for a board member', () => {
        h.currentUser = user('Member', ['request:complete']);
        const { rerender } = render(<NotificationListener />);
        completes(rerender);
        expect(h.toasts.some(t => t.includes('Request Completed'))).toBe(true);
    });

    it('stays silent for a staff TIER with no board permission', () => {
        h.currentUser = user('Admin', ['admin:access']);
        const { rerender } = render(<NotificationListener />);
        completes(rerender);
        expect(h.toasts).toEqual([]);
    });
});
