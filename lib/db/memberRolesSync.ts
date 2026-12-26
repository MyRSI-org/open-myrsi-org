// Sync all members from Discord as a server run.
//
// admin:sync_all_member_roles starts the run and answers at once: the browser no longer drives a loop, so the tab can close. One run
// per org, held by the lease `discord_member_sync:<org>` (lib/cronLock.ts withCronClaim, which FAILS CLOSED: a lease that cannot be
// read starts nothing), renewed every MEMBER_SYNC_RENEW_MS on a timer for the run's life, and a run whose lease is lost stops before
// its next member, said as `lost`. The status read asks the lease when this process has no run going: held by another server (or a
// run a restart left) is `elsewhere`, never idle. No in-memory cooldown: the lease is the only guard. Each member's Discord read goes
// through the guild's paced queue (lib/discord.ts, about 4 a second, a 429 waited out and tried again). The counts live with the run,
// in the process that holds it, and admin:member_sync_status reads them: numbers and times only, never a member, a Discord id or a
// token.

import { cronLeaseHolder, holdCronLease, withCronClaim } from '../cronLock.js';
import { RenderableDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { syncAllMemberRoles, type MemberSyncOutcome } from './users.js';

const log = baseLog.child({ module: 'memberRolesSync' });

/** The lease's hold, renewed every MEMBER_SYNC_RENEW_MS while the run goes: a process that dies frees the org within it. */
export const MEMBER_SYNC_HOLD_SECONDS = 120;
export const MEMBER_SYNC_RENEW_MS = 30_000;

export const memberSyncJobOf = (organizationId: string): string => `discord_member_sync:${organizationId}`;

/** `elsewhere`: a run another server holds (or one a restart left, until its hold runs out); `lost`: this run lost its lease and stopped. */
export type MemberSyncState = 'idle' | 'running' | 'elsewhere' | 'finished' | 'stopped' | 'lost' | 'failed';

/** What the status read answers: counts and times only. `total` is null until the roster is read. */
export interface MemberSyncStatus {
    state: MemberSyncState;
    total: number | null;
    done: number;
    failed: number;
    notInServer: number;
    /** The roster held more members than one run syncs (ROSTER_SCAN_LIMIT): the run synced the first `total`. */
    cut: boolean;
    startedAt: string | null;
    endedAt: string | null;
}

interface Run {
    status: MemberSyncStatus;
    stopAsked: boolean;
    leaseLost: boolean;
}

const runs = new Map<string, Run>();

const IDLE: MemberSyncStatus = Object.freeze({ state: 'idle', total: null, done: 0, failed: 0, notInServer: 0, cut: false, startedAt: null, endedAt: null });

export const MEMBER_SYNC_RUNNING_WORDS = 'A sync is already running. Try again in a few minutes.';
export const MEMBER_SYNC_UNAVAILABLE_WORDS = 'The sync could not be started. Try again in a moment.';

const COUNT_OF: Readonly<Record<MemberSyncOutcome, 'done' | 'failed' | 'notInServer'>> = { done: 'done', failed: 'failed', not_in_server: 'notInServer' };

/** The run's own work, under the lease: renewed on a timer for the run's life; stops where it is lost or Stop was pressed. */
async function runSync(organizationId: string, run: Run): Promise<void> {
    const job = memberSyncJobOf(organizationId);
    // Renewed every MEMBER_SYNC_RENEW_MS from the last renewal's answer, whatever one member's reads are waiting on.
    let ended = false;
    let renew: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
        renew = setTimeout(() => {
            void holdCronLease(job, MEMBER_SYNC_HOLD_SECONDS).then((held) => {
                if (ended) return;
                if (!held) {
                    run.leaseLost = true;
                    log.warn('member role sync: the lease was lost, the run stops', { organizationId });
                    return;
                }
                schedule();
            });
        }, MEMBER_SYNC_RENEW_MS);
        (renew as { unref?: () => void }).unref?.();
    };
    schedule();
    try {
        const { stopped } = await syncAllMemberRoles(organizationId, {
            onTotal: (total, cut) => { run.status.total = total; run.status.cut = cut; },
            onMember: (outcome) => { run.status[COUNT_OF[outcome]] += 1; },
            keepGoing: async () => !run.stopAsked && !run.leaseLost,
        });
        run.status.state = run.leaseLost ? 'lost' : stopped ? 'stopped' : 'finished';
    } catch (e) {
        run.status.state = 'failed';
        log.error('member role sync run failed', { organizationId, err: e instanceof Error ? e.name : 'unknown' });
    } finally {
        ended = true;
        if (renew !== undefined) clearTimeout(renew);
        run.status.endedAt = new Date().toISOString();
    }
}

/**
 * admin:sync_all_member_roles: starts the run and answers its status at once. A run already going in this process answers its
 * status; the lease held elsewhere is 409 in words, and a lease that cannot be read is 503 (nothing started).
 */
export async function startMemberRolesSync(organizationId: string): Promise<MemberSyncStatus> {
    if (!organizationId) throw new Error('startMemberRolesSync: organizationId is required');
    const going = runs.get(organizationId);
    if (going?.status.state === 'running') return { ...going.status };

    const run: Run = {
        status: { ...IDLE, state: 'running', startedAt: new Date().toISOString() },
        stopAsked: false,
        leaseLost: false,
    };
    let begin!: () => void;
    const began = new Promise<'began'>((resolve) => { begin = () => resolve('began'); });
    const claim = withCronClaim(memberSyncJobOf(organizationId), MEMBER_SYNC_HOLD_SECONDS, async () => {
        runs.set(organizationId, run);
        begin();
        await runSync(organizationId, run);
    });
    claim.catch((e) => log.error('member role sync claim failed', { organizationId, err: e instanceof Error ? e.name : 'unknown' }));
    const first = await Promise.race([began, claim.catch(() => 'unavailable' as const)]);
    if (first === 'began' || first === 'ran') return { ...run.status };
    throw new RenderableDenial(first === 'held' ? MEMBER_SYNC_RUNNING_WORDS : MEMBER_SYNC_UNAVAILABLE_WORDS, {
        auditEvent: first === 'held' ? 'discord.member_sync.running' : 'discord.member_sync.unavailable',
        outcome: 'refused',
        clientCode: first === 'held' ? 'MEMBER_SYNC_RUNNING' : 'MEMBER_SYNC_UNAVAILABLE',
        httpStatus: first === 'held' ? 409 : 503,
        fields: { organizationId },
    });
}

/**
 * admin:member_sync_status: the org's run going in this process; else, while another server holds the lease (or a run a restart
 * left), `elsewhere` with no counts; else this process's last run, or idle. Counts and times only. A lease that could not be read
 * throws (the dialog says it could not read the sync, never "Ready to start").
 */
export async function memberRolesSyncStatus(organizationId: string): Promise<MemberSyncStatus> {
    if (!organizationId) throw new Error('memberRolesSyncStatus: organizationId is required');
    const run = runs.get(organizationId);
    if (run?.status.state === 'running') return { ...run.status };
    if (await cronLeaseHolder(memberSyncJobOf(organizationId)) === 'other') return { ...IDLE, state: 'elsewhere' };
    return run ? { ...run.status } : { ...IDLE };
}

/** admin:stop_member_sync: the run stops before its next member (the one in flight finishes and is counted). */
export function stopMemberRolesSync(organizationId: string): MemberSyncStatus {
    if (!organizationId) throw new Error('stopMemberRolesSync: organizationId is required');
    const run = runs.get(organizationId);
    if (run && run.status.state === 'running') run.stopAsked = true;
    return run ? { ...run.status } : { ...IDLE };
}

/** Test seam: no run is held. */
export function _resetMemberSyncRuns(): void {
    runs.clear();
}
