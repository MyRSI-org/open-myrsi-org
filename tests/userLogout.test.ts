import { describe, it, expect, vi } from 'vitest';

/**
 * The tenant user:logout RPC must stamp the CALLER's per-user revocation
 * watermark (revokeUserSessions). The dispatcher force-sets userId to the authed
 * user and injects organizationId, so this can only ever revoke the caller's own
 * sessions.
 */
const h = vi.hoisted(() => ({
    revokeUserSessions: vi.fn(async () => ({ revoked: 1 })),
    dropPushEndpointOnSignOut: vi.fn(async () => undefined),
}));
vi.mock('../lib/db', () => ({ revokeUserSessions: h.revokeUserSessions, dropPushEndpointOnSignOut: h.dropPushEndpointOnSignOut }));

import { userActions } from '../api/actions/user';

const actions = userActions as unknown as Record<string, (p: { userId: number; organizationId?: string; pushEndpoint?: unknown }) => Promise<unknown>>;

describe('user:logout', () => {
    it('is registered as an action', () => {
        expect(typeof actions['user:logout']).toBe('function');
    });

    it('revokes the caller\'s sessions with the forced userId + injected org', async () => {
        await actions['user:logout']({ userId: 5, organizationId: 'org-1' });
        // `signed_out`: the member's own live streams end as a sign-out, not a manager's revoke.
        expect(h.revokeUserSessions).toHaveBeenCalledWith(5, 'org-1', 'signed_out');
    });

    // Signing out turns this device's push off; the row's drop is scoped to the forced caller.
    it('drops this device’s push row for the forced caller when the browser sends its endpoint, and answers the revoke', async () => {
        h.dropPushEndpointOnSignOut.mockClear();
        const answer = await actions['user:logout']({ userId: 5, organizationId: 'org-1', pushEndpoint: 'https://fcm.googleapis.com/fcm/send/x' });
        expect(h.dropPushEndpointOnSignOut).toHaveBeenCalledWith(5, 'https://fcm.googleapis.com/fcm/send/x');
        expect(answer).toEqual({ revoked: 1 });
    });

    it('a sign-out with no endpoint drops nothing', async () => {
        h.dropPushEndpointOnSignOut.mockClear();
        await actions['user:logout']({ userId: 5, organizationId: 'org-1' });
        expect(h.dropPushEndpointOnSignOut).not.toHaveBeenCalled();
    });
});
