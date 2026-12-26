// The slow backstops inside a minute job.
//
// Three halves of the minute jobs are backstops, not clocks a member waits on, and run at most once per five-minute window:
// duty_cleanup's shift expiry (expireShifts) and the watch tick's stale gaps read (orgsWithStaleGaps), and comms_log_mirror's
// quiet sessions closing (closeQuietSessions). The rest of each job still runs every minute. Shift end, element memberships,
// the hull 031's trigger releases and the duty signal may therefore lag up to five minutes; expiry is read-time everywhere, so
// no reader is wrong in the meantime.
//
// A backstop is due on the first tick of each window of UTC wall time (00:00, 00:05, ...), so a tick missed at the window's start is made good by the next minute's, never five minutes
// later. It is marked run only once its run answered in full: a run whose read or write failed, or that stopped at its cap with work left, is due again the next minute, as it was before.
// The memory is this process's: a fresh process runs each backstop on its first tick, and a second replica runs its own, which the claim-first writes already make safe. The lease, the
// claims and the signals are unchanged.
//
// A backstop may also be given a longer window (createBackstop's `everySeconds`): billing_sync's housekeeping passes run hourly and its
// Stripe event purge daily, and fleet_clock's diagram presence prune hourly (lib/db/sweeps/fleet.ts), each with the same rules: due on
// the first tick of its window, marked run only once it answered in full.
//
// Dependency-free, as lib/cronJobs.ts is.

/** How often a backstop runs: one window of this many seconds, at most one run in it. */
export const BACKSTOP_SECONDS = 5 * 60;

export interface Backstop {
    /** Whether this tick should run the backstop: no run has answered yet in the window `nowMs` falls in. */
    due(nowMs: number): boolean;
    /** The backstop's run at `nowMs` answered in full (a run that failed or left work behind is not marked, so the next minute tries again). */
    ran(nowMs: number): void;
    /** Tests: forget the last run (a fresh process). */
    reset(): void;
}

/** The window `nowMs` falls in. */
export function backstopWindow(nowMs: number, everySeconds: number = BACKSTOP_SECONDS): number {
    return Math.floor(nowMs / (Math.max(1, everySeconds) * 1000));
}

/** A backstop's memory, one per backstop. */
export function createBackstop(everySeconds: number = BACKSTOP_SECONDS): Backstop {
    let last: number | null = null;
    return {
        // A clock stepped back reads as another window: the backstop runs rather than wait on a guess.
        due: (nowMs) => last === null || backstopWindow(nowMs, everySeconds) !== last,
        ran: (nowMs) => { last = backstopWindow(nowMs, everySeconds); },
        reset: () => { last = null; },
    };
}
