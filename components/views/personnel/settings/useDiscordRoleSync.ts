import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '../../../../contexts/SessionContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { roleSyncOutcome, serverSentence } from './settingsModel';

/** The server's cooldown after a sync (lib/db/users.ts SYNC_COOLDOWN_MS), shown locally once a pull ran. */
const LOCAL_COOLDOWN_S = 60 * 60;

export type RoleSyncNote = 'cap' | 'not_in_server' | null;

export interface DiscordRoleSync {
    /** A pull is in flight. */
    syncing: boolean;
    /** Seconds until the server accepts another pull; 0 when it would now. */
    cooldown: number;
    /** A finished pull that changed nothing, in why: the member cap, or not in the server. */
    note: RoleSyncNote;
    run: () => Promise<void>;
}

export interface DiscordRoleSyncOptions {
    /**
     * A pull that wrote (synced, or at the member cap, where the rank, name and picture still
     * change): the caller's open record reads again. The server emits no `user_update` for it.
     */
    onSynced?: () => void;
}

/**
 * Pull my roles from the org's Discord server (`user:sync_roles`, one an hour, server-enforced).
 * Shared so the member's record rail and the Client's Settings card run the same pull: the
 * cooldown clock, the member-cap outcome and the "not in the server" outcome are read one way.
 */
export function useDiscordRoleSync({ onSynced }: DiscordRoleSyncOptions = {}): DiscordRoleSync {
    const { syncCurrentUserRoles } = useSession();
    const onSyncedRef = useRef(onSynced);
    useEffect(() => { onSyncedRef.current = onSynced; });
    const { addToast } = useNotification();
    const [syncing, setSyncing] = useState(false);
    const [cooldown, setCooldown] = useState(0);
    const [note, setNote] = useState<RoleSyncNote>(null);
    const timer = useRef<ReturnType<typeof setInterval> | null>(null);

    const stopClock = useCallback(() => {
        if (timer.current !== null) {
            clearInterval(timer.current);
            timer.current = null;
        }
    }, []);

    const startClock = useCallback((seconds: number) => {
        stopClock();
        setCooldown(seconds);
        timer.current = setInterval(() => {
            setCooldown((left) => {
                if (left <= 1) {
                    stopClock();
                    return 0;
                }
                return left - 1;
            });
        }, 1000);
    }, [stopClock]);

    useEffect(() => stopClock, [stopClock]);

    const run = useCallback(async () => {
        if (syncing || cooldown > 0) return;
        setSyncing(true);
        setNote(null);
        try {
            const outcome = roleSyncOutcome(await syncCurrentUserRoles());
            switch (outcome.kind) {
                case 'cooldown':
                    startClock(outcome.minutes * 60);
                    break;
                case 'cap':
                    setNote('cap');
                    startClock(LOCAL_COOLDOWN_S);
                    onSyncedRef.current?.();
                    break;
                case 'not_in_server':
                    setNote('not_in_server');
                    break;
                case 'synced':
                    addToast('Roles pulled', null, '', { variant: 'success' });
                    startClock(LOCAL_COOLDOWN_S);
                    onSyncedRef.current?.();
                    break;
            }
        } catch (e) {
            // The cap can also arrive as a thrown MEMBER_CAP_EXCEEDED (a role change refused mid-write).
            if (e instanceof Error && e.message.includes('MEMBER_CAP_EXCEEDED')) {
                setNote('cap');
            } else {
                addToast('Roles not pulled', null, '', { variant: 'error', description: serverSentence(e, 'Try again.') });
            }
        } finally {
            setSyncing(false);
        }
    }, [syncing, cooldown, syncCurrentUserRoles, startClock, addToast]);

    return { syncing, cooldown, note, run };
}
