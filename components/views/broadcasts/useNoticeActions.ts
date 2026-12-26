import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useAnnouncements } from '../../../contexts/AnnouncementsContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { refusalText } from '../../../lib/voiceDock';
import type { Announcement } from '../../../types';

export interface NoticeActions {
    /** Brings a notice down now: its expiry set to this moment through `admin:update_announcement`, with an Undo. */
    takeDown: (notice: Announcement) => Promise<void>;
    /** Deletes a notice for good (`admin:delete_announcement`), after asking. */
    remove: (notice: Announcement) => Promise<void>;
    /** The notices a write is out for (each its own: two writes never clear each other). */
    busy: ReadonlySet<string>;
    /** The last refusal, in the server's words; cleared by the next write. */
    refusal: string | null;
    /** The moment the last take-down or undo was asked for: the desk splits its lists no earlier than this. */
    mark: number;
}

/**
 * The Broadcasts desk's two notice writes. Both are the actions the console's Notices list already used, on the same
 * permission (`admin:config:notices`), with the same payloads: no new action exists.
 *
 *   - Take down is an edit of the notice that sets its expiry to now (the whole notice is sent, as the composer sends
 *     it: the server rewrites every field it is given). The toast's Undo puts back only the expiry it had (null:
 *     Never), on the notice as it is NOW, so an edit made meanwhile is kept; a notice deleted meanwhile is said, not
 *     written.
 *   - Delete asks first and is said when the server refuses (the list puts the notice back). A notice already being
 *     written is not written again.
 */
export function useNoticeActions(): NoticeActions {
    const { announcements, updateAnnouncement, deleteAnnouncement, setAnnouncements } = useAnnouncements();
    const { addToast, confirm } = useNotification();
    const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
    const busyRef = useRef(new Set<string>());
    const [refusal, setRefusal] = useState<string | null>(null);
    const [mark, setMark] = useState(0);
    const listRef = useRef(announcements);
    useLayoutEffect(() => { listRef.current = announcements; });

    const hold = useCallback((id: string): boolean => {
        if (busyRef.current.has(id)) return false;
        busyRef.current.add(id);
        setBusy(new Set(busyRef.current));
        return true;
    }, []);
    const release = useCallback((id: string) => {
        busyRef.current.delete(id);
        setBusy(new Set(busyRef.current));
    }, []);

    const putBack = useCallback(async (taken: Announcement) => {
        setRefusal(null);
        const current = (listRef.current ?? []).find((a) => a.id === taken.id);
        if (!current) {
            setRefusal(`“${taken.title}” was deleted, so it cannot be put back up.`);
            return;
        }
        if (!hold(current.id)) return;
        setMark(Date.now());
        try {
            await updateAnnouncement({ ...current, expiryDate: taken.expiryDate ?? null });
        } catch (e) {
            setRefusal(`“${current.title}” was not put back up. ${refusalText(e, 'Try again in a moment.')}`);
        } finally {
            release(current.id);
        }
    }, [updateAnnouncement, hold, release]);

    const takeDown = useCallback(async (notice: Announcement) => {
        if (!hold(notice.id)) return;
        setRefusal(null);
        const at = Date.now();
        try {
            await updateAnnouncement({ ...notice, expiryDate: new Date(at).toISOString() });
        } catch (e) {
            setRefusal(`“${notice.title}” is still up. ${refusalText(e, 'Try again in a moment.')}`);
            return;
        } finally {
            release(notice.id);
        }
        setMark(at);
        addToast('Notice taken down', null, '', {
            variant: 'success',
            description: `“${notice.title}” is off every home and the sign-in screen.`,
            action: { label: 'Undo', onClick: () => { void putBack(notice); } },
        });
    }, [updateAnnouncement, addToast, putBack, hold, release]);

    const remove = useCallback(async (notice: Announcement) => {
        if (busyRef.current.has(notice.id)) return;
        if (!(await confirm({ title: 'Delete this notice?', message: `“${notice.title}” is deleted for good. Post again will no longer offer it.`, confirmText: 'Delete', variant: 'danger' }))) return;
        if (!hold(notice.id)) return;
        setRefusal(null);
        try {
            await deleteAnnouncement(notice.id);
        } catch (e) {
            // The list drops the row before the server answers: a refusal puts it back and says why.
            setAnnouncements((prev) => (prev.some((a) => a.id === notice.id) ? prev : [...prev, notice]));
            setRefusal(`“${notice.title}” was not deleted. ${refusalText(e, 'Try again in a moment.')}`);
        } finally {
            release(notice.id);
        }
    }, [confirm, deleteAnnouncement, setAnnouncements, hold, release]);

    return { takeDown, remove, busy, refusal, mark };
}
