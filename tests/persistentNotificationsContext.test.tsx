import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor } from '@testing-library/react';
import React from 'react';
import type { PersistentNotification } from '../types';

// =============================================================================
// =============================================================================
// Three things this provider now owes the bell, each pinned by RUNNING it:
//
//   1. The self-scoped subset carries THREE numbers — the list, unreadCount
//      and openActionCount — and the third is what the badge shows (the badge
//      counts owed work, not unread).
//   2. Realtime is a relayed window event whose self-filter moved UP into
//      DataCoreContext (above the relay budget). The provider refetches on what is
//      relayed and re-checks the address with the SAME exported predicate — a
//      defensive second look, never the boundary, so a stray event for someone
//      else still costs this tab nothing.
//   3. An unresolved action row cannot be deleted. The server refuses; this side
//      never removes such a row optimistically, and on the refusal it restores
//      whatever it did remove and says why through the toast layer.
//
// The provider is rendered against mocked siblings (DataCore's rpcAction, Auth's
// currentUser, the toast context) and a recording apiService; nothing here reads
// the provider's source.

const h = vi.hoisted(() => ({
    currentUser: { id: 1 } as { id: number } | null,
    subset: { notifications: [] as unknown[], unreadCount: 0, openActionCount: 0 } as Record<string, unknown>,
    getStateSubset: vi.fn(async (_subset: string) => h.subset),
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => null),
    toasts: [] as Array<{ message: string; options: { variant?: string } | undefined }>,
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (subset: string) => h.getStateSubset(subset),
        rpc: async () => ({ data: null }),
        getInitialState: async () => ({}),
    },
}));
// DataCoreContext is imported for REAL (so the shared notificationTargetsUser
// predicate is the one the handler uses), with only the hook stubbed.
vi.mock('../contexts/DataCoreContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/DataCoreContext')>()),
    useDataCore: () => ({ rpcAction: (action: string, payload?: unknown) => h.rpcAction(action, payload) }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (message: string, _icon: unknown, _className: string, options?: { variant?: string }) => {
            h.toasts.push({ message, options });
        },
    }),
}));

const { PersistentNotificationsProvider, usePersistentNotifications } = await import('../contexts/PersistentNotificationsContext');
const { OPEN_ACTION_DELETE_REFUSAL } = await import('../lib/notificationSpine');

/** A row as the server maps it. createdAt descends with id so the list order is the server's. */
const row = (id: number, over: Partial<PersistentNotification> = {}): PersistentNotification => ({
    id, type: 'request', title: `Row ${id}`, body: '', link: null, metadata: {},
    readAt: null, createdAt: new Date(Date.UTC(2026, 8, 19, 12, 0, id)).toISOString(),
    kind: 'fyi', category: 'about_me', source: null, sourceId: null,
    resolvedAt: null, resolvedBy: null, voice: null, recipients: null, ...over,
});
const OPEN_ACTION = row(3, { kind: 'action', category: 'work', source: 'finance', sourceId: '41', recipients: 9 });
const FYI = row(2);
const RESOLVED = row(1, {
    kind: 'action', category: 'work', source: 'qm', sourceId: '7',
    resolvedAt: '2026-09-19T13:00:00.000Z', resolvedBy: { by: 'user', userId: 5, name: 'Cdr Vale' },
});
const FIXTURE = [OPEN_ACTION, FYI, RESOLVED];

let ctx: ReturnType<typeof usePersistentNotifications>;
// Captured in an effect, not during render (react-hooks/globals).
const Probe: React.FC = () => {
    const v = usePersistentNotifications();
    React.useEffect(() => { ctx = v; }, [v]);
    return null;
};

async function mount() {
    render(<PersistentNotificationsProvider><Probe /></PersistentNotificationsProvider>);
    await waitFor(() => expect(ctx.loaded).toBe(true));
}

const ids = () => ctx.notifications.map(n => n.id);

function relay(detail: unknown) {
    act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update', { detail })); });
}

/** A hanging RPC so the optimistic state can be observed BEFORE the server answers. */
function deferRpc() {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    h.rpcAction.mockImplementationOnce(() => new Promise<unknown>((res, rej) => { resolve = res; reject = rej; }));
    return { resolve: (v: unknown = null) => resolve(v), reject: (e: unknown) => reject(e) };
}

beforeEach(() => {
    h.currentUser = { id: 1 };
    h.subset = { notifications: FIXTURE, unreadCount: 2, openActionCount: 1 };
    h.getStateSubset.mockClear();
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue(null);
    h.toasts = [];
});
afterEach(cleanup);

describe('the subset: three numbers, self-scoped', () => {
    it('loads the notifications subset once on mount and exposes openActionCount', async () => {
        await mount();
        expect(h.getStateSubset).toHaveBeenCalledTimes(1);
        expect(h.getStateSubset).toHaveBeenCalledWith('notifications');
        expect(ids()).toEqual([3, 2, 1]);
        expect(ctx.unreadCount).toBe(2);
        expect(ctx.openActionCount).toBe(1);
    });

    it('a first read that failed is failed and not loaded; the next read that answers is both again', async () => {
        h.getStateSubset.mockImplementationOnce(async () => { throw new Error('down'); });
        render(<PersistentNotificationsProvider><Probe /></PersistentNotificationsProvider>);
        await waitFor(() => expect(ctx.failed).toBe(true));
        expect(ctx.loaded).toBe(false);
        await act(async () => { await ctx.refresh(); });
        expect([ctx.loaded, ctx.failed]).toEqual([true, false]);
        // A later failure keeps the list read, and says it failed.
        h.getStateSubset.mockImplementationOnce(async () => { throw new Error('down'); });
        await act(async () => { await ctx.refresh(); });
        expect([ctx.loaded, ctx.failed]).toEqual([true, true]);
        expect(ids()).toEqual([3, 2, 1]);
    });

    it('openActionCount is 0, not undefined, when the server does not send it (deploy skew)', async () => {
        h.subset = { notifications: FIXTURE, unreadCount: 2 };
        await mount();
        expect(ctx.openActionCount).toBe(0);
    });

    it('an open action OLDER than the page comes first, exactly as the server merged it', async () => {
        // The server prepends every open action (oldest first) to the newest-50 page and
        // dedupes the page against it, so an action older than anything on the page —
        // the oldest owed work, the first thing the page used to lose — is still on the
        // list. The provider takes that order as given: it never re-sorts by createdAt
        // (which would bury the old row under the page again) and never drops a row for
        // being out of id order. An id says nothing about age; created_at does.
        const OLD_ACTION = row(99, {
            kind: 'action', category: 'work', source: 'warehouse', sourceId: '12', recipients: 4,
            createdAt: '2026-08-01T00:00:00.000Z',
        });
        h.subset = { notifications: [OLD_ACTION, OPEN_ACTION, FYI, RESOLVED], unreadCount: 3, openActionCount: 2 };
        await mount();
        expect(ids()).toEqual([99, 3, 2, 1]);
        expect(ctx.notifications[0]).toMatchObject({ id: 99, kind: 'action', resolvedAt: null, createdAt: '2026-08-01T00:00:00.000Z' });
        expect(ctx.openActionCount, 'the badge and the list agree').toBe(ctx.notifications.filter(n => n.kind === 'action' && n.resolvedAt === null).length);
        // A refetch keeps the server's shape too.
        relay({ targetUserIds: [1] });
        await waitFor(() => expect(h.getStateSubset).toHaveBeenCalledTimes(2));
        expect(ids()).toEqual([99, 3, 2, 1]);
    });

    it('does not fetch at all without a signed-in user', async () => {
        h.currentUser = null;
        render(<PersistentNotificationsProvider><Probe /></PersistentNotificationsProvider>);
        await act(async () => { await Promise.resolve(); });
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(ctx.loaded).toBe(false);
    });
});

describe('realtime: refetch on the relayed event, re-checked against self', () => {
    it('refetches on app:realtime:notification-update addressed to me and picks up the new counts', async () => {
        await mount();
        h.subset = { notifications: FIXTURE, unreadCount: 3, openActionCount: 4 };
        relay({ targetUserIds: [7, 1] });
        await waitFor(() => expect(ctx.openActionCount).toBe(4));
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);
        expect(ctx.unreadCount).toBe(3);
    });

    it('the legacy scalar { targetUserId } still refetches', async () => {
        await mount();
        h.subset = { notifications: FIXTURE, unreadCount: 0, openActionCount: 2 };
        relay({ notificationId: 9, targetUserId: 1 });
        await waitFor(() => expect(ctx.openActionCount).toBe(2));
    });

    it("an event for someone else — or for nobody — does NOT refetch (the defensive re-check)", async () => {
        await mount();
        relay({ targetUserIds: [2] });
        relay({ targetUserId: 2 });
        relay({});
        relay(undefined);
        await act(async () => { await Promise.resolve(); });
        expect(h.getStateSubset).toHaveBeenCalledTimes(1);
    });
});

describe('delete:, an unresolved action row cannot be deleted', () => {
    it('a fyi row is removed optimistically, then the server is asked and the list refreshed', async () => {
        await mount();
        const rpc = deferRpc();
        let done: Promise<void> | undefined;
        act(() => { done = ctx.deleteNotification(2); });
        await waitFor(() => expect(ids()).toEqual([3, 1]));      // gone before the server answers
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:delete', { notificationId: 2 });
        h.subset = { notifications: [OPEN_ACTION, RESOLVED], unreadCount: 1, openActionCount: 1 };
        await act(async () => { rpc.resolve(); await done; });
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);       // the confirming refresh
        expect(ids()).toEqual([3, 1]);
    });

    it('an OPEN ACTION is never removed optimistically — it stays until the server has answered', async () => {
        await mount();
        const rpc = deferRpc();
        let done: Promise<void> | undefined;
        act(() => { done = ctx.deleteNotification(3); });
        await act(async () => { await Promise.resolve(); });
        expect(ids(), 'still on screen while the request is in flight').toEqual([3, 2, 1]);
        await act(async () => { rpc.reject(new Error(OPEN_ACTION_DELETE_REFUSAL)); await done; });
        expect(ids(), 'and still on screen after the refusal').toEqual([3, 2, 1]);
    });

    it('a refused delete surfaces the refusal as a WARNING toast and does not throw', async () => {
        await mount();
        h.rpcAction.mockRejectedValueOnce(new Error(`${OPEN_ACTION_DELETE_REFUSAL} (ref: abc123)`));
        await act(async () => { await expect(ctx.deleteNotification(3)).resolves.toBeUndefined(); });
        expect(h.toasts).toEqual([{ message: OPEN_ACTION_DELETE_REFUSAL, options: { variant: 'warning' } }]);
    });

    it('a refusal for a row this client thought was deletable restores it in its place', async () => {
        // The local copy can lag the server (a row that turned into an action, an
        // older tab). The optimistic removal is undone and the row goes back where
        // created_at desc had it — between 3 and 1, not at the end.
        await mount();
        h.rpcAction.mockRejectedValueOnce(new Error(OPEN_ACTION_DELETE_REFUSAL));
        await act(async () => { await ctx.deleteNotification(2); });
        expect(ids()).toEqual([3, 2, 1]);
        expect(h.toasts.map(t => t.message)).toEqual([OPEN_ACTION_DELETE_REFUSAL]);
        expect(h.getStateSubset, 'no refresh — the server already said what it holds').toHaveBeenCalledTimes(1);
    });

    it('any other failure restores the row and rethrows, with no toast from here', async () => {
        await mount();
        h.rpcAction.mockRejectedValueOnce(new Error('boom'));
        await act(async () => { await expect(ctx.deleteNotification(2)).rejects.toThrow('boom'); });
        expect(ids()).toEqual([3, 2, 1]);
        expect(h.toasts).toEqual([]);
    });

    it('deleting an id this client does not hold asks the server and guesses nothing locally', async () => {
        await mount();
        await act(async () => { await ctx.deleteNotification(999); });
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:delete', { notificationId: 999 });
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);
    });
});

describe('mark-read stays optimistic', () => {
    it('markRead flips readAt and the unread count before the server answers, then confirms', async () => {
        await mount();
        const rpc = deferRpc();
        let done: Promise<void> | undefined;
        act(() => { done = ctx.markRead([2, 3]); });
        await waitFor(() => expect(ctx.unreadCount).toBe(0));
        expect(ctx.notifications.filter(n => [2, 3].includes(n.id)).every(n => n.readAt !== null)).toBe(true);
        expect(ctx.notifications.find(n => n.id === 1)?.readAt, 'a row outside the set is untouched').toBeNull();
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:mark_read', { notificationIds: [2, 3] });
        await act(async () => { rpc.resolve(); await done; });
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);
    });

    it('markAllRead zeroes the unread count immediately', async () => {
        await mount();
        const rpc = deferRpc();
        let done: Promise<void> | undefined;
        act(() => { done = ctx.markAllRead(); });
        await waitFor(() => expect(ctx.unreadCount).toBe(0));
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:mark_all_read', {});
        await act(async () => { rpc.resolve(); await done; });
    });
});

// Mark read flips and counts only the held rows still unread and puts them back when the act fails; only the newest read
// lands; Clear read drops the cleared rows even when the read after it fails.
describe('12-07: mark read rolls back, the newest read lands, clear read drops what went', () => {
    it('A failed Mark read puts the rows back unread and the count with them; a row already read is not counted', async () => {
        const READ = row(5, { readAt: '2026-09-19T14:00:00.000Z' });
        h.subset = { notifications: [OPEN_ACTION, FYI, READ], unreadCount: 2, openActionCount: 1 };
        await mount();
        const rpc = deferRpc();
        let done: Promise<void> | undefined;
        act(() => { done = ctx.markRead([2, 5]); });
        await waitFor(() => expect(ctx.unreadCount).toBe(1));
        expect(ctx.notifications.find((n) => n.id === 2)?.readAt).not.toBeNull();
        await act(async () => {
            rpc.reject(new Error('Too many requests. Please slow down and try again shortly.'));
            await expect(done).rejects.toThrow('Too many requests');
        });
        expect(ctx.unreadCount).toBe(2);
        expect(ctx.notifications.find((n) => n.id === 2)?.readAt).toBeNull();
        expect(ctx.notifications.find((n) => n.id === 5)?.readAt).toBe('2026-09-19T14:00:00.000Z');
    });

    it('A read that answers after a newer one is dropped', async () => {
        await mount();
        let answerOld!: (v: unknown) => void;
        h.getStateSubset.mockImplementationOnce(() => new Promise((res) => { answerOld = res as (v: unknown) => void; }) as never);
        let oldRead: Promise<void> | undefined;
        act(() => { oldRead = ctx.refresh(); });
        h.subset = { notifications: [FYI], unreadCount: 1, openActionCount: 0 };
        await act(async () => { await ctx.refresh(); });
        expect(ids()).toEqual([2]);
        await act(async () => { answerOld({ notifications: FIXTURE, unreadCount: 2, openActionCount: 1 }); await oldRead; });
        expect(ids()).toEqual([2]);
        expect(ctx.openActionCount).toBe(0);
    });

    it('Clear read takes the cleared rows off even when the read after it fails', async () => {
        h.subset = { notifications: [row(5, { readAt: '2026-09-19T14:00:00.000Z' }), OPEN_ACTION], unreadCount: 0, openActionCount: 1 };
        await mount();
        h.rpcAction.mockResolvedValueOnce({ success: true, cleared: 1 });
        h.getStateSubset.mockRejectedValueOnce(new Error('down'));
        await act(async () => { await ctx.clearRead(); });
        expect(ids()).toEqual([3]);
        expect(ctx.clearableCount).toBe(0);
    });
});

// The held count is the server's predicate (a read notice; never an action row, owed or done), and the act reads the inbox
// again before it answers, so the list and the count follow.
describe('clear read: the read notices go, then the inbox is read again', () => {
    it('clearableCount counts the read notices held, never an action row, owed or done', async () => {
        const readFyi = row(5, { readAt: '2026-09-19T14:00:00.000Z' });
        const readOwed = row(6, { kind: 'action', category: 'work', source: 'qm', sourceId: '8', readAt: '2026-09-19T14:00:00.000Z' });
        const readDone = row(7, { ...RESOLVED, id: 7, readAt: '2026-09-19T14:00:00.000Z' });
        h.subset = { notifications: [readFyi, readOwed, readDone, FYI], unreadCount: 1, openActionCount: 1 };
        await mount();
        expect(ctx.clearableCount).toBe(1);
    });

    it('asks the server with nothing of its own, reads the inbox again, and answers the server\'s count', async () => {
        h.subset = { notifications: [row(5, { readAt: '2026-09-19T14:00:00.000Z' }), OPEN_ACTION], unreadCount: 0, openActionCount: 1 };
        await mount();
        expect(ctx.clearableCount).toBe(1);
        h.rpcAction.mockResolvedValueOnce({ success: true, cleared: 1 });
        h.subset = { notifications: [OPEN_ACTION], unreadCount: 0, openActionCount: 1 };
        let cleared: number | null | undefined;
        await act(async () => { cleared = await ctx.clearRead(); });
        expect(h.rpcAction).toHaveBeenCalledWith('notifications:clear_read', {});
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);       // the refresh after the clear
        expect(cleared).toBe(1);
        expect(ids()).toEqual([3]);
        expect(ctx.clearableCount).toBe(0);
    });

    it('a count the server did not say is null, never a guess', async () => {
        await mount();
        h.rpcAction.mockResolvedValueOnce({ success: true, cleared: null });
        let cleared: number | null | undefined = -1;
        await act(async () => { cleared = await ctx.clearRead(); });
        expect(cleared).toBeNull();
    });

    it('a refusal is thrown to the bell, which says it; nothing is read again', async () => {
        await mount();
        h.rpcAction.mockRejectedValueOnce(new Error('Too many requests. Please slow down and try again shortly.'));
        await expect(ctx.clearRead()).rejects.toThrow('Too many requests');
        expect(h.getStateSubset).toHaveBeenCalledTimes(1);
        expect(h.toasts).toEqual([]);
    });
});
