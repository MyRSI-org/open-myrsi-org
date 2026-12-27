// The wire shapes the platform admin screens read (org directory, system health). Types only,
// with no imports, so a browser file can name them without pulling lib/db into its program.
// lib/db/platform.ts re-exports every one of them.
/**
 * The org-directory rows, i.e. ADMIN_ORG_COLS minus `features` plus the three
 * projections. Exported so the client (and tests) code against the shape rather
 * than the column string.
 */
export interface PlatformOrgDirectoryRow {
    id: string;
    slug: string;
    name: string;
    owner_id: string | null;
    owner_email: string | null;
    /** Present when the owner's email read failed: the email is unknown, never "no email on file". */
    owner_email_unread?: true;
    pricing_tier: string | null;
    subscription_status: string | null;
    subscription_ends_at: string | null;
    over_cap_grace_until: string | null;
    created_at: string | null;
    member_count: number | null;
    tier_override: boolean | null;
    tier_override_reason: string | null;
    stripe_subscription_id: string | null;
    suspended_at: string | null;
    suspension_reason: string | null;
    payment_failed_at: string | null;
    billing_interval: string | null;
    current_period_end: string | null;
    /** Keys of `features` whose `enabled === true`, sorted. Never the blob. */
    modules: string[];
    /** Users on the seeded Client role (deleted_at null). null = UNKNOWN (the facts read failed), never 0. */
    clientCount: number | null;
    /** discordConfig carries a clientId AND a botToken. null = UNKNOWN, never false. */
    discordConfigured: boolean | null;
}

/** A Desk figure: a count, or 'unavailable' when the server could not count it. */
export type DeskFigure = number | 'unavailable';

/** platform:desk_counts: the open-report figures and the self-hosted cards waiting, each a head count in SQL. */
export interface DeskCounts {
    /** Open ToS content reports. */
    contentReports: DeskFigure;
    /** Open reports in the platform's marketplace queue. */
    marketplaceReports: DeskFigure;
    /** Self-hosted orgs' cards nobody has judged yet. */
    selfHostedCards: DeskFigure;
    /** Listed orgs' names and pictures nobody has looked at yet. */
    directory: DeskFigure;
}

/**
 * A refund prompt on the Desk: a billing:second_plan_ended, billing:released_plan_ended or billing:orphaned_checkout_ended
 * line within SECOND_PLAN_WINDOW_DAYS, one per kind and subscription (the latest), ids only. Every one is listed, whatever
 * its organisation's state, so each is shown with the subscription and the account to refund.
 */
export interface PlanEndedRow {
    kind: 'second_plan_ended' | 'released_plan_ended' | 'orphaned_checkout_ended';
    /** The subscription billing ended. */
    subscriptionId: string;
    /** The organisation the line names; null when it names none. */
    orgId: string | null;
    /**
     * Where that organisation stands: 'listed' (a row of this directory), 'gone' (deleted), 'unlisted' (exists past the directory's
     * cap), 'unknown' (the check failed, or the line names none).
     */
    org: 'listed' | 'gone' | 'unlisted' | 'unknown';
    /** The portal account the plan billed, when the line carries it (lines written before it was recorded carry none). */
    ownerId: string | null;
    /** When billing wrote the line. */
    at: string;
}

export interface SweepHealth {
    /** Lines with outcome `flagged` in the last 24 hours (records the clock left for a person). */
    flagged24h: number;
    /** Lines with outcome `failed` in the last 24 hours (a record or an org that will be retried). */
    failed24h: number;
    /**
     * Lines with outcome `deferred` in the last 24 hours: a run out of time before it reached an
     * org or a slice. The clock falling behind shows here before its gaps turn into flags.
     */
    deferred24h: number;
    /**
     * The `failed` lines of the last 24 hours by job (a CRON_JOBS name, or `other` for lines no scheduled job names), most
     * first then by name; empty when nothing failed. Counts only: no org, record or row.
     */
    failedJobs: Array<{ job: string; count: number }>;
    /** When the newest line was written; null when the log is empty. */
    lastAt: string | null;
}

/**
 * What a lease row says about its job's LAST run, decoded from how the two RPCs write
 * it.
 * - `released`   the run finished and released — release_cron_lock sets locked_until AND
 *                updated_at to the same now(), so locked_until <= updated_at. The normal
 *                end state of every healthy run; its expiry is in the past BY DESIGN.
 * - `running`    acquired (locked_until = now + hold, so it sits ABOVE updated_at) and the
 *                hold has not expired.
 * - `unreleased` acquired, hold expired, never released — the holder died mid-run. The
 *                next tick re-acquires and overwrites the row, so this is visible for at
 *                most one interval.
 * - `never`      the scheduler knows the job but no row exists yet.
 */
export type CronLeaseState = 'running' | 'released' | 'unreleased' | 'never';

/** One job on the wire — only what the strip renders. */
export interface CronJobHealth {
    jobName: string;
    label: string;
    /** When the last run acquired the lease (`locked_at`); null when it has never run. */
    lastRunAt: string | null;
    /**
     * Seconds between ticks per lib/cronJobs.ts; null for a row the scheduler does not
     * know (a retired job, the migration's selftest) — listed, never judged, never an alarm.
     */
    cadenceSeconds: number | null;
    state: CronLeaseState;
    /**
     * The heartbeat: the last run is more than OVERDUE_TICKS intervals ago (or, for a job
     * that has never run, this process has been up that long). THIS is the signal the
     * strip exists for. An expired lease is not — see `released` above.
     */
    overdue: boolean;
}

/**
 * The orgs whose live roster (non-deleted users, members and Clients alike: what the roster
 * reads) has passed `alertAt`, largest first, each counted exactly in SQL. Named to the
 * operator only: this crosses on platform:get_system_health, behind assertPlatformAdmin.
 */
export interface RosterCapHealth {
    alertAt: number;
    /** Where every roster read stops (lib/rosterCap.ts ROSTER_CAP). */
    cap: number;
    orgs: Array<{ id: string; slug: string | null; name: string | null; users: number }>;
}

export interface SystemHealth {
    db: { ok: boolean; latencyMs: number };
    /** null when the cron_locks read failed — render as UNKNOWN, never as "nothing overdue". */
    cron: CronJobHealth[] | null;
    /** null when the processed_stripe_events read failed; lastEventAt null with the object present = no events yet. */
    stripe: { lastEventAt: string | null; lastEventType: string | null } | null;
    platformBot: { configured: boolean };
    secretsEncryption: { configured: boolean };
    /** The key an org's export is sealed with. False: exports go out unsealed, and no server imports one. */
    exportSeal: { configured: boolean };
    build: { deployId: string };
    /** Render as UNKNOWN, never as "nothing failed". */
    sweeps: SweepHealth | null;
    /** null when a roster count failed or the check ran past its budget: UNKNOWN, never "no org near the cap". */
    roster: RosterCapHealth | null;
    /**
     * The treasury accounts the nightly check has in drift (drift_seen_at set), every org's, an exact head count (no
     * org id). null when the count failed.
     */
    treasuryDrift: number | null;
    /** Which probes could not be read this time — the strip lists them instead of showing green. */
    degraded: Array<'db' | 'cron' | 'stripe' | 'sweeps' | 'roster' | 'treasury'>;
}

/**
 * One treasury account in drift, as the operator's list shows it to a platform operator; the org, the account's
 * name and the two figures a recompute compares (the stored balance and the booked sum the check last saw), nothing
 * else of the org's ledger.
 */
export interface TreasuryDriftRow {
    organizationId: string;
    orgName: string | null;
    orgSlug: string | null;
    accountId: number;
    accountName: string;
    /** The stored balance the check saw. */
    cached: number;
    /** The booked sum the check computed. */
    computed: number;
    /** computed − cached: what a recompute moves the stored balance by. */
    delta: number;
    seenAt: string;
}

/** The list, oldest first, at most TREASURY_DRIFT_LIST_CAP rows, and the exact number in drift ("200 of N"). */
export interface TreasuryDriftList {
    rows: TreasuryDriftRow[];
    total: number;
}
