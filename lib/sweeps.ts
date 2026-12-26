// The runner (lib/db/sweeps/**) owns the loop: which orgs are eligible, the per-org watch row, the
// soft deadline, the log and the one broadcast per org. The per-org work is done by functions
// the Government writers export against the GovTick shape below. Pure and dependency-free.

export const SWEEP_OUTCOMES = [
    'advanced',     // a window moved on (candidacy opened, nominations closed, voting opened)
    'counted',      // the polls closed and the count landed (Counted)
    'voided',       // the count found no result (Void), or a person voided it
    'runoff',       // the count called a runoff
    'concluded',    // a motion closed on its time
    'flagged',      // the clock refused to move a record on and raised it for a person
    'told',         // an owed notice went out (count = recipients)
    'told_nobody',  // an owed notice found nobody who holds the permission
    'expired',      // an order's end was recorded
    'warned',       // a term's 14-day warning went out
    'lapsed',       // a term's recorded end was written down
    'vacated',      // a departed holder's seat was closed
    'pruned',       // retention removed rows (count only)
    'failed',       // a record or an org failed this tick; it retries
    'deferred',     // the tick ran out of time; the rest waits for the next one
] as const;
export type SweepOutcome = (typeof SWEEP_OUTCOMES)[number];

/** `recordId` is an id as text, never a name or a body. */
export interface SweepLogEntry {
    organizationId: string;
    /** A CRON_JOBS key. */
    job: string;
    /** The record's kind, spine-style noun ('government_election', 'duty_shifts', …); null on an org-level line. */
    subject: string | null;
    recordId: string | null;
    outcome: SweepOutcome;
    /** ≥ 1; a zero is never written. Defaults to 1. */
    count?: number;
}

export type GovJob = 'government_windows' | 'government_terms';

/**
 * What one org's slice of a Government tick is handed. The writers never decide eligibility,
 * never touch the watch row and never broadcast: the runner does all three.
 */
export interface GovTick {
    organizationId: string;
    job: GovJob;
    /** One instant per tick (ISO). Every due comparison in the tick uses it. */
    nowIso: string;
    /**
     * Since when the clock has watched this org without a break (ISO). A due time before it was
     * missed: flag it, never advance it.
     */
    watchingSince: string;
    /** When the clock first watched this org at all (ISO) — the org's v16 line. Never moves. */
    firstWatchedAt: string;
    /** Epoch ms after which no new record should be started (the soft deadline). */
    deadlineMs: number;
    /**
     * The tick's one question (072, lib/db/government/dueProbe.ts readClockDue), read at the tick's start: table to due (true)
     * or idle (false) for this org. A table not in it, or no map, was not answered: the slice asks its own probe.
     */
    due?: ReadonlyMap<string, boolean>;
    /** Append a log line (organizationId and job are filled in by the runner). */
    log: (entry: Omit<SweepLogEntry, 'organizationId' | 'job'>) => void;
}

export interface GovTickResult {
    /** True when anything this org's members can see changed (the runner broadcasts once). */
    changed: boolean;
}

/** Log retention. */
export const SWEEP_LOG_RETENTION_DAYS = 90;

/** Ended duty shifts are deleted after this. The board's Lapsed window is one hour. */
export const ENDED_SHIFT_RETENTION_DAYS = 7;
