// The minute's due question, assembled (lib/db/sweeps/minuteDue.ts holds the grammar and the definitions).
//
// One check per table the four minute jobs scan, each holding the very predicates its scans apply at the same instant:
//   operation_reminders  op_reminders' reminders                         opReminderDue
//   operations           op_reminders' Discord start notices             opStartNoticeDue
//   duty_watches         duty_cleanup's watch tick, its three passes     watchTickDue (passRule, term for term)
//   comms_moves          comms_lapse's orders                            commsMoveLapseDue
//   comms_voice_leases   comms_lapse's leases                            voiceLeaseLapseDue
//   comms_log_sessions   comms_log_mirror's mirror and quiet sessions    logMirrorDue, logQuietDue (both, always: one table, one answer)
//   duty_shifts          duty_cleanup's expiry backstop                  shiftExpiryDue, only in a minute the backstop is due
//   notifications        the watch tick's stale gaps backstop            staleGapsDue, only in a minute the backstop is due
// A table not asked is never answered idle (MinuteDueAnswer.mayHave), so a backstop not due costs the routine nothing and its
// job reads as it would have.

import { readMinuteDue, logMirrorDue, logQuietDue, opReminderDue, opStartNoticeDue, commsMoveLapseDue, voiceLeaseLapseDue, shiftExpiryDue,
    type MinuteDueAnswer, type MinuteDueCheck } from './minuteDue.js';
import { watchTickDue, staleGapsDue } from './dutyWatches.js';
import { MIRROR_WINDOW_MS, SESSION_QUIET_MS } from './commsLogMirror.js';
import { DUTY_CLEANUP_BACKSTOPS, type DutyCleanupBackstops } from './retention.js';
import { OP_RADIO_ROOM_PREFIX } from '../../commsNets.js';
import { fiveMinuteDueChecks } from './fiveMinuteDue.js';

/** The minute's checks at `atMs`: the backstops' tables only when their backstop is due at that instant. */
export function minuteDueChecks(atMs: number, backstops: DutyCleanupBackstops = DUTY_CLEANUP_BACKSTOPS): MinuteDueCheck[] {
    const checks: MinuteDueCheck[] = [
        { table: 'operation_reminders', predicates: [opReminderDue(atMs)] },
        { table: 'operations', predicates: [opStartNoticeDue(atMs)] },
        { table: 'duty_watches', predicates: watchTickDue(atMs) },
        { table: 'comms_moves', predicates: [commsMoveLapseDue(atMs)] },
        { table: 'comms_voice_leases', predicates: [voiceLeaseLapseDue(atMs)] },
        { table: 'comms_log_sessions', predicates: [logMirrorDue(atMs, OP_RADIO_ROOM_PREFIX, MIRROR_WINDOW_MS), logQuietDue(atMs, SESSION_QUIET_MS)] },
    ];
    if (backstops.expiry.due(atMs)) checks.push({ table: 'duty_shifts', predicates: [shiftExpiryDue(atMs)] });
    if (backstops.staleGaps.due(atMs)) checks.push({ table: 'notifications', predicates: [staleGapsDue(atMs)] });
    return checks;
}

/** The minute's one answer for a minute job starting at `nowMs` (shared by the four; never throws). */
export function readMinuteDueNow(nowMs: number = Date.now(), backstops: DutyCleanupBackstops = DUTY_CLEANUP_BACKSTOPS): Promise<MinuteDueAnswer> {
    return readMinuteDue(nowMs, (atMs) => minuteDueChecks(atMs, backstops));
}

/** The four minute jobs that read the question (its tables are theirs). */
export const MINUTE_DUE_JOBS: readonly string[] = Object.freeze(['op_reminders', 'duty_cleanup', 'comms_lapse', 'comms_log_mirror']);

/**
 * The checks the scheduler's lease call asks (074's cron_minute_hold; lib/cronLock.ts runSchedulerMinute), for the jobs due this minute:
 * the minute jobs' (minuteDueChecks) when one of them is due, and each five-minute sweep's due this minute (fiveMinuteDue.ts). The
 * answer is seeded for the minute, so each job reads it as if the first of them had asked, at the same instant.
 */
export function schedulerMinuteChecks(atMs: number, jobs: readonly string[], backstops: DutyCleanupBackstops = DUTY_CLEANUP_BACKSTOPS): MinuteDueCheck[] {
    return [...(jobs.some((j) => MINUTE_DUE_JOBS.includes(j)) ? minuteDueChecks(atMs, backstops) : []), ...fiveMinuteDueChecks(atMs, jobs)];
}
