// Foundation 07a — the v16 uplift runner's contract. Types and the three error classes only — no
// I/O.
//
// The runner (runner.ts) visits every organisation once, runs each registered step (registry.ts)
// against it, writes the step's release notices (notices.ts) and any owed-work rows through the
// spine's `notify()`, and hands back a per-org report (report.ts). It is run ONCE per release from
// the deploy runbook — never per request, never on a cron.
//
// A step never imports the database: it receives an injected context whose `db` is a guarded view
// of the service client (context.ts) — reads only in `plan()`, presence banned everywhere. That a
// step cannot reach around the handle (import the service client or a lib/db helper) is the
// eslint.config.js "uplift steps" block plus the import-closure walk in
// tests/upliftRegistryParity.test.ts.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { NotificationCategory } from '../../notificationSpine.js';
import type { ReleaseNoticeDraft } from '../../releaseNotices.js';
import type { NotifyInput, NotifyResult } from '../notifications.js';

export type UpliftMode = 'dry-run' | 'apply';

/**
 * The only door a step or the runner has to the database: `from(table)`. The runner's `client`
 * is the real service client (it satisfies this); what a step receives is a guarded view of it.
 */
export type UpliftDb = Pick<SupabaseClient, 'from'>;

/** The organisation a step is run for. `suspended` is `organizations.suspended_at IS NOT NULL`. */
export interface UpliftOrg {
    id: string;
    slug: string;
    name: string;
    suspended: boolean;
}

/** What `plan()` receives: the org and a READ-ONLY, presence-banned view of the database. */
export interface UpliftReadCtx {
    org: UpliftOrg;
    db: UpliftDb;
}

/**
 * What `apply()` receives, in apply mode only: the read view plus `write`, which may write
 * (still presence-banned, and never to `release_notices` / `notifications` — the runner owns
 * those; a step hands it DRAFTS). A dry-run never constructs one.
 */
export interface UpliftWriteCtx extends UpliftReadCtx {
    write: UpliftDb;
}

/**
 * An owed-work subject a step may emit. Declared STATICALLY, with the RPC action whose handler
 * is meant to resolve it (the spine's rule: an action row is written only together with its
 * resolve path — an action nobody resolves is a permanent, undeletable badge item). A draft whose
 * `action.source` is not declared here is refused by the runner.
 *
 * What is CHECKED about `resolvedBy` is only that it is a registered action NAME
 * (tests/upliftRegistryParity.test.ts) — not that its handler resolves this subject. That proof
 * is a behavioural pair test the first owing step must bring (the tripwire "no step owes work
 * until its resolve pair is tested" in the same file says what it must contain).
 */
export interface OwedSource {
    source: string;
    /** A registered RPC action name (api/services.ts `actions`) whose handler resolves the subject. */
    resolvedBy: string;
    category: NotificationCategory;
}

/** What a step reports about one org. Counts only — never names or row content. */
export interface StepOutcome {
    notices: ReleaseNoticeDraft[];
    /** Legacy items carried into the new shape unchanged. */
    carried: number;
    /** Every default the step wrote or relied on, with the decision that authorises it — reported, never inferred. */
    defaulted: Array<{ what: string; rule: string }>;
    /** Legacy items the step could not match; `ids` is capped at UNMATCHED_IDS_CAP. */
    unmatched: { count: number; ids: string[] };
}

export interface UpliftStep {
    /** Stable, unique: `<module>.<what>` ("duty.shift_clock"). */
    readonly id: string;
    /**
     * The release line this step belongs to ("16.0" — RELEASE_LINE_RE). A run executes only the
     * steps of its own release line, so a step keeps its release for ever: the 16.1 uplift never
     * re-runs a 16.0 step (which would re-key its notices under 16.1 and show them again).
     */
    readonly release: string;
    /** The module tag the step speaks for (a registered tag — lib/releaseNotices.ts RELEASE_NOTICE_TAGS). */
    readonly module: string;
    /** The decision id that authorises the step's default. */
    readonly rule: string;
    readonly owedSources: ReadonlyArray<OwedSource>;
    /** Read-only. Runs in both modes. */
    plan(ctx: UpliftReadCtx): Promise<StepOutcome>;
    /** Apply mode only; guarded writes. Its notices are written only after it resolves. */
    apply?(ctx: UpliftWriteCtx, planned: StepOutcome): Promise<StepOutcome>;
}

/** The spine's `notify()` — injected, so tests pass a fake and the script passes the real one. */
export type UpliftNotify = (input: NotifyInput) => Promise<NotifyResult>;

/** How many unmatched ids a report carries per step (lib/orgMediaGc.ts precedent). */
export const UNMATCHED_IDS_CAP = 20;

/** The bell's icon key (`notifications.type`) on an uplift owed-work row. */
export const UPLIFT_OWED_TYPE = 'release_notice';

/**
 * A step's own failure, in words the operator can act on ("could not read the org's duty
 * settings"). The report prints the message (plus the database error CODE of its cause, never
 * the cause's text); anything else a step throws is reported generically and logged.
 */
export class UpliftStepError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'UpliftStepError';
    }
}

/** A step or the runner reached for something the guarded context forbids (context.ts). */
export class UpliftGuardError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UpliftGuardError';
    }
}

/**
 * The run as a whole refused before visiting any org (a malformed registry, the preflight, an
 * unknown `--org`, the org list unreadable). The script exits 2 on it: nothing ran.
 */
export class UpliftRefusal extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'UpliftRefusal';
    }
}

// ── The report ────────────────────────────────────────────────────────────────

export interface NoticeTally {
    written: number;
    alreadyPresent: number;
    /** Dry-run only: drafts not yet in the table. */
    wouldWrite: number;
    /** Already-present rows whose stored columns differ from today's draft. The stored row stands (frozen). */
    drift: Array<{ module: string; key: string; fields: string[] }>;
}

export interface OwedTally {
    /** Subjects written this run (each is one row per recipient). */
    written: number;
    /** Rows written across those subjects. */
    recipients: number;
    /** Subjects that already had a row — resolved or not (asked once stays asked once). */
    alreadyPresent: number;
    /** Dry-run only. */
    wouldWrite: number;
    /** `source:sourceId` of subjects whose audience resolved to nobody; the next run retries. */
    noRecipient: string[];
}

export interface StepReport {
    stepId: string;
    status: 'ok' | 'failed';
    /** Generic, operator-facing; never a raw database message. */
    error: string | null;
    carried: number;
    defaulted: Array<{ what: string; rule: string }>;
    unmatched: { count: number; ids: string[] };
    notices: NoticeTally;
    owed: OwedTally;
    /** The audience of every notice this step has (or would have) in the table (`--json`; the card folds past five, lib/releaseBriefing.ts). */
    noticeAudiences: Array<string | null>;
}

export interface OrgReport {
    id: string;
    slug: string;
    name: string;
    suspended: boolean;
    steps: StepReport[];
}

export interface UpliftReport {
    version: string;
    mode: UpliftMode;
    /** The ONLY timestamp in the report. */
    startedAt: string;
    orgFilter: string | null;
    steps: Array<{ id: string; module: string; rule: string }>;
    /** Run-level remarks (a release with no step). */
    notes: string[];
    orgs: OrgReport[];
}
