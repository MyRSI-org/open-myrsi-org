// Sync members from Discord: the server run's status as the dialog draws it (lib/db/memberRolesSync.ts MemberSyncStatus).

/** The run's status: counts only. `total` is null until the server has read the roster. */
export interface MemberSyncView {
    state: 'idle' | 'running' | 'elsewhere' | 'finished' | 'stopped' | 'lost' | 'failed';
    total: number | null;
    done: number;
    failed: number;
    notInServer: number;
    cut: boolean;
}

const STATES: ReadonlyArray<MemberSyncView['state']> = ['idle', 'running', 'elsewhere', 'finished', 'stopped', 'lost', 'failed'];
const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);

/** The answer as the dialog draws it, or null when it is not one (an answer that cannot be told is never drawn as idle). */
export function memberSyncViewOf(raw: unknown): MemberSyncView | null {
    if (raw === null || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!STATES.includes(r.state as MemberSyncView['state'])) return null;
    return {
        state: r.state as MemberSyncView['state'],
        total: typeof r.total === 'number' && Number.isSafeInteger(r.total) && r.total >= 0 ? r.total : null,
        done: count(r.done),
        failed: count(r.failed),
        notInServer: count(r.notInServer),
        cut: r.cut === true,
    };
}

/** The states the dialog keeps reading (a run going here, or one held elsewhere until it ends). */
export const isMemberSyncGoing = (state: MemberSyncView['state'] | undefined): boolean => state === 'running' || state === 'elsewhere';

/** How often an open dialog reads a running sync's counts. */
export const MEMBER_SYNC_POLL_MS = 2000;

export const MEMBER_SYNC_STATE_WORDS: Readonly<Record<MemberSyncView['state'], string>> = {
    idle: 'Ready to start.',
    running: 'Updating names, avatars and ranks',
    // A run this server does not hold (another server, or one a restart left); its counts are not here.
    elsewhere: 'A sync is already running. You can start one when it has finished.',
    finished: 'Finished.',
    stopped: 'Stopped.',
    lost: 'The sync stopped part way. Start it again to finish.',
    failed: 'The sync could not finish. Try again.',
};
