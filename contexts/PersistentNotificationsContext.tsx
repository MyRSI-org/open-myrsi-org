// PersistentNotificationsContext — the per-user Notification Center inbox.
//
// Distinct from the ephemeral toast NotificationContext (useNotification): this
// owns the DURABLE, server-backed inbox — the list, the unread count, and the
// mark-read / mark-all-read / delete mutations. Reads come from the self-scoped GET
// /api/query 'notifications' subset (server derives the userId; a member only ever
// receives their OWN rows) and carry three numbers; the list, the unread count,
// and; openActionCount, the ONE thing the badge shows. Realtime is a window event
// relayed by DataCoreContext ('app:realtime:notification-update'). The self-filter
// lives THERE, above the relay cooldown, so only events addressed to this tab spend
// its budget; the check here (notificationTargetsUser again) is defensive, not the
// boundary — one member's notification never triggers a refetch (or reveals
// anything) on another's client either way. The signal is id-only: `{ targetUserIds
// }`, never content.
//
// An unresolved action row cannot be deleted — it is owed work and clears when
// somebody does it. The server refuses; this side never removes such a row
// optimistically, and when the refusal comes back it restores the row and says why.
//
// Only the newest read lands (a read sequence; an older one answering late is dropped, and a local change starts a new
// sequence so a read already in flight never paints over it). Mark read flips only the held rows still unread, lowers the
// count by those, and puts them back when the act fails. Clear read drops the cleared rows here as soon as the server took
// them, so a re-read that fails never leaves them drawn under "Cleared N".

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notificationTargetsUser, useDataCore } from './DataCoreContext';
import { useAuth } from './AuthContext';
import { useNotification } from './NotificationContext';
import apiService from '../services/apiService';
import { PersistentNotification } from '../types';
import { isClearableRead, isOpenAction, OPEN_ACTION_DELETE_REFUSAL } from '../lib/notificationSpine';
import { INBOX_REFRESH_EVENT } from '../lib/inboxRefresh';

export interface PersistentNotificationsContextValue {
    notifications: PersistentNotification[];
    unreadCount: number;
    /** Open action rows for this user — the badge. Not unread. */
    openActionCount: number;
    loaded: boolean;
    /** The last read failed. The list and the counts are the last ones read, if any were. */
    failed: boolean;
    refresh: () => Promise<void>;
    markRead: (ids: number[]) => Promise<void>;
    markAllRead: () => Promise<void>;
    deleteNotification: (id: number) => Promise<void>;
    /** The held rows Clear read would take (read notices, `isClearableRead`); the bell offers it above 0. */
    clearableCount: number;
    /** `notifications:clear_read`, then the inbox read again. Answers how many went (null: not said); throws the refusal. */
    clearRead: () => Promise<number | null>;
}

const PersistentNotificationsContext = createContext<PersistentNotificationsContextValue | null>(null);

export const PersistentNotificationsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { rpcAction } = useDataCore();
    const { currentUser } = useAuth();
    const { addToast } = useNotification();
    const [notifications, setNotifications] = useState<PersistentNotification[]>([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [openActionCount, setOpenActionCount] = useState(0);
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);

    const uid = currentUser?.id ?? null;
    // The read sequence: each read takes the next number and lands only while it is still the newest.
    const seqRef = useRef(0);

    // Shared refetch, used by the realtime handler + the mutations below (both
    // fire from event handlers / async callbacks — never synchronously in an
    // effect body).
    const refresh = useCallback(async () => {
        const mine = ++seqRef.current;
        try {
            const data = await apiService.getStateSubset('notifications');
            if (mine !== seqRef.current) return;
            setNotifications(Array.isArray(data?.notifications) ? data.notifications : []);
            setUnreadCount(typeof data?.unreadCount === 'number' ? data.unreadCount : 0);
            setOpenActionCount(typeof data?.openActionCount === 'number' ? data.openActionCount : 0);
            setLoaded(true);
            setFailed(false);
        } catch {
            // Non-fatal — the bell keeps its last-known state, and Home says a first read that failed.
            if (mine === seqRef.current) setFailed(true);
        }
    }, []);

    // Initial load whenever a signed-in user is present. Fetch + setState run in
    // a nested async fn (never a synchronous setState in the effect body), guarded
    // against a post-unmount write.
    useEffect(() => {
        if (!uid) return;
        let cancelled = false;
        const mine = ++seqRef.current;
        void (async () => {
            try {
                const data = await apiService.getStateSubset('notifications');
                if (cancelled || mine !== seqRef.current) return;
                setNotifications(Array.isArray(data?.notifications) ? data.notifications : []);
                setUnreadCount(typeof data?.unreadCount === 'number' ? data.unreadCount : 0);
                setOpenActionCount(typeof data?.openActionCount === 'number' ? data.openActionCount : 0);
                setLoaded(true);
                setFailed(false);
            } catch {
                if (!cancelled && mine === seqRef.current) setFailed(true);
            }
        })();
        return () => { cancelled = true; };
    }, [uid]);

    // Realtime: DataCoreContext already filtered the broadcast to this user before
    // spending the relay budget, so anything relayed is for us — refetch on it. The
    // re-check is defensive (the detail is untrusted public-channel data, typed
    // loosely) and never the boundary. The refetch fires from the event listener
    // (not the effect body).
    useEffect(() => {
        const handler = (e: Event) => {
            const detail: unknown = (e as CustomEvent).detail;
            if (notificationTargetsUser(detail, uid)) void refresh();
        };
        window.addEventListener('app:realtime:notification-update', handler);
        return () => window.removeEventListener('app:realtime:notification-update', handler);
    }, [refresh, uid]);

    // A quiet resolve of this member's own row (their vote): the tab that acted asks again (requestInboxRefresh).
    useEffect(() => {
        if (!uid) return;
        const again = () => { void refresh(); };
        window.addEventListener(INBOX_REFRESH_EVENT, again);
        return () => window.removeEventListener(INBOX_REFRESH_EVENT, again);
    }, [refresh, uid]);

    const markRead = useCallback(async (ids: number[]) => {
        const targets = ids.filter((id) => Number.isInteger(id) && id > 0);
        if (targets.length === 0) return;
        // Optimistic: flip the held rows still unread, then confirm + reconcile with the server.
        const now = new Date().toISOString();
        const before = new Map(notifications.filter((n) => targets.includes(n.id) && !n.readAt).map((n) => [n.id, n] as const));
        seqRef.current += 1;
        setNotifications((prev) => prev.map((n) => (before.has(n.id) && !n.readAt ? { ...n, readAt: now } : n)));
        setUnreadCount((prev) => Math.max(0, prev - before.size));
        try {
            await rpcAction('notifications:mark_read', { notificationIds: targets });
        } catch (e) {
            // Not marked: the rows read unread again, and the count with them.
            seqRef.current += 1;
            setNotifications((prev) => prev.map((n) => (n.readAt === now && before.has(n.id) ? (before.get(n.id) ?? n) : n)));
            setUnreadCount((prev) => prev + before.size);
            throw e;
        }
        await refresh();
    }, [notifications, rpcAction, refresh]);

    const markAllRead = useCallback(async () => {
        const now = new Date().toISOString();
        setNotifications((prev) => prev.map((n) => (n.readAt ? n : { ...n, readAt: now })));
        setUnreadCount(0);
        await rpcAction('notifications:mark_all_read', {});
        await refresh();
    }, [rpcAction, refresh]);

    const deleteNotification = useCallback(async (id: number) => {
        // An open action is owed work and the server refuses to delete it. So the
        // optimistic removal is made only for a row the server will accept — an
        // open action stays on screen until the server has answered (it will say
        // no), and a row this client does not hold is not guessed about.
        const row = notifications.find((n) => n.id === id);
        const removedOptimistically = row !== undefined && !isOpenAction(row);
        if (removedOptimistically) setNotifications((prev) => prev.filter((n) => n.id !== id));
        try {
            await rpcAction('notifications:delete', { notificationId: id });
        } catch (e) {
            // Any failure puts the row back where the server's order had it
            // (created_at desc, the list's own order) — a phantom removal is worse
            // than a stale row.
            if (removedOptimistically && row) {
                setNotifications((prev) => (prev.some((n) => n.id === id)
                    ? prev
                    : [...prev, row].sort((a, b) => b.createdAt.localeCompare(a.createdAt))));
            }
            const message = e instanceof Error ? e.message : String(e);
            if (message.includes(OPEN_ACTION_DELETE_REFUSAL)) {
                // The refusal is the member's own row talking, not an error to
                // propagate: say it in the refusal's words (a warning, not an alarm —
                // a task is not an emergency, 29j) and settle.
                addToast(OPEN_ACTION_DELETE_REFUSAL, null, '', { variant: 'warning' });
                return;
            }
            throw e;
        }
        await refresh();
    }, [notifications, rpcAction, refresh, addToast]);

    // The server takes the member's read notices in their org (never an action row) and signals the member's other
    // tabs; this tab reads its inbox again before it answers.
    const clearableCount = useMemo(() => notifications.filter(isClearableRead).length, [notifications]);
    const clearRead = useCallback(async (): Promise<number | null> => {
        const answer: unknown = await rpcAction('notifications:clear_read', {});
        seqRef.current += 1;
        setNotifications((prev) => prev.filter((n) => !isClearableRead(n)));
        await refresh();
        const cleared = answer !== null && typeof answer === 'object' ? (answer as { cleared?: unknown }).cleared : undefined;
        return typeof cleared === 'number' ? cleared : null;
    }, [rpcAction, refresh]);

    const value = useMemo<PersistentNotificationsContextValue>(() => ({
        notifications, unreadCount, openActionCount, loaded, failed, refresh, markRead, markAllRead, deleteNotification, clearableCount, clearRead,
    }), [notifications, unreadCount, openActionCount, loaded, failed, refresh, markRead, markAllRead, deleteNotification, clearableCount, clearRead]);

    return <PersistentNotificationsContext value={value}>{children}</PersistentNotificationsContext>;
};

/** The inbox where a provider is mounted, else null: for a screen that only listens to it. */
export const usePersistentNotificationsIfAny = (): PersistentNotificationsContextValue | null => use(PersistentNotificationsContext);

export const usePersistentNotifications = (): PersistentNotificationsContextValue => {
    const ctx = use(PersistentNotificationsContext);
    if (!ctx) throw new Error('usePersistentNotifications must be used within a PersistentNotificationsProvider');
    return ctx;
};
