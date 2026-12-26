// The Government clock's runner: one loop for both Government jobs.
//
//   government_windows (every 5 min): per eligible org, touch the watch row, then run the windows slice —
//   elections, motions, bills, orders — in that order. government_terms (hourly): per eligible org WITH a
//   live watch row (read, never written), run the terms slice; first ONE cross-org pre-read per 100 such orgs
//   names the orgs with a lapse, a warning or a departed holder due, and an org it answered "none" is not
//   walked. A failed or short pre-read answers nothing, and its orgs are walked as before.
//
// The runner owns everything that is not a record's own transition: which orgs (orgGate.ts — read
// fresh, fail closed: an eligibility error advances NOTHING), the watch line (watch.ts), the soft
// deadline, the log (log.ts, flushed in batches, best-effort) and the ONE `government_update`
// broadcast per org that changed. The slice functions (lib/db/government/electionClock.ts and
// govClock.ts) decide nothing about eligibility, never touch the watch row and never broadcast;
// each claims its transitions with conditional UPDATEs, because the lease fails open and two
// replicas may run one tick.
//
// Isolation: every org, and every slice within an org, is its own try/catch. One slice's throw is a
// `failed` line and the next slice still runs; one org's failure never stops the next org.
//
// The soft deadline is `start + (hold − 30) s`. Past it no new org and no new slice is started (the
// rest waits for the next tick and is logged `deferred`), so a run never outlives its lease and
// lets a second run in beside it.
//
// Order: the windows job serves the LEAST RECENTLY TOUCHED orgs first (the watch rows'
// `last_tick_at`, read up front; an org with no row or an unreadable instant goes first,
// organization_id breaks ties). If one tick reaches K orgs, every org is then touched at least once
// every ceil(n / K) ticks. The line breaks for want of a touch (a gap past GOV_CLOCK_GAP_SECONDS,
// three ticks, which flags everything due meanwhile) only when that is more than three ticks: about
// n > 3K, and never while n ≤ 2K even with a late-firing tick. A sliding rotation did not do that:
// it served each org K ticks running and then skipped it n − K ticks running, so it broke lines
// from n = K + 3. If the up-front read fails the order falls back to that rotation — order is
// fairness, never a safety input. Each org's touch is handed its up-front row in place of its own
// first read (one write a touch, not a read and a write), and writes only if the row still holds
// the two instants it was judged on, else reads afresh (watch.ts); with no up-front rows each touch
// reads its own. The terms job, which only reads the watch rows, keeps the rotation.
//
// The tick's one question (072, 16.0.6): before its first org the windows job asks gov_clock_due which of its orgs hold a
// row due in each of the slices' tables (lib/db/government/dueProbe.ts readClockDue; one call per 100 orgs), sending each
// step's `due` checks: the same predicates the slice's own probe and scans apply. An org the answer names is handed its
// verdict (`GovTick.due`); a step whose every table is idle is not run, and the slices read the verdict in place of their
// probes. The touch still runs for every org (the watch line is never skipped): an org idle in every step whose up-front
// row continues its line is touched in bulk (watch.ts touchIdleGovernmentClocks, one guarded statement per 100 orgs), and
// any org that statement did not return takes its own touch. An org with no verdict runs every step, and each slice
// probes as before (could not tell is never "nothing due"). The answer is read at the tick's start: a row written between
// it and an org's slice waits for the next tick.

import { broadcastToOrg } from '../common.js';
import { log as baseLog } from '../../log.js';
import { CRON_JOBS } from '../../cronJobs.js';
import type { GovJob, GovTick, GovTickResult } from '../../sweeps.js';
import { listGovernmentClockOrgs } from './orgGate.js';
import { touchGovernmentClock, touchIdleGovernmentClocks, readGovernmentClocks, planWatchTouch, type WatchLine, type WatchRow } from './watch.js';
import { SweepLog } from './log.js';
import { readClockDue, type DueCheck, type DueVerdict } from '../government/dueProbe.js';
import type { TermsLine } from '../government/govClock.js';

const log = baseLog.child({ module: 'db.sweeps.government' });

/** One slice of a Government tick: a record kind (the log's subject) and the function that works it. */
export interface GovTickStep {
    /** The record kind this slice works, as the log names it ('government_election', …). */
    subject: string;
    run: (t: GovTick) => Promise<GovTickResult>;
    /**
     * The tables this slice reads for due work, each with the predicates its own probe or scan applies (a windows slice).
     * The tick's one question sends these; a step without them always runs.
     */
    due?: (nowIso: string) => readonly DueCheck[];
    /**
     * The terms job's pre-read: ONE question before its first org, over every org with a live line, whether this step
     * has work in it (true) or none (false). An org answered false does not run the step; an org not answered (a failed
     * or short pre-read, or a throw) runs it as before. The windows job never asks it.
     */
    dueOrgs?: (lines: readonly TermsLine[], nowIso: string) => Promise<ReadonlyMap<string, boolean>>;
}

/** Seconds kept back from the lease hold: the log flush and the last broadcast fit in them. */
export const SOFT_DEADLINE_MARGIN_SECONDS = 30;

export interface GovJobDeps {
    /** The slices, in order. */
    steps: readonly GovTickStep[];
    /** The tick's one instant. Default: the moment the run starts. */
    now?: Date;
    /** The wall clock the soft deadline is judged against. Default Date.now. */
    clock?: () => number;
    /** Tell an org's members that Government changed. Default: one id-free `government_update`. */
    broadcast?: (organizationId: string) => Promise<void>;
    /** Which orgs may be ticked. Default: the uncached, fail-closed gate. */
    listOrgs?: (nowMs: number) => Promise<string[]>;
    /** The tick's one question (windows job). Default: gov_clock_due (072), never throwing. */
    readDue?: (orgIds: readonly string[], checks: readonly DueCheck[]) => Promise<Map<string, DueVerdict>>;
}

export interface GovJobSummary {
    job: GovJob;
    /** False when the eligibility read failed and nothing was advanced. */
    ran: boolean;
    eligible: number;
    ticked: number;
    changed: number;
    /** Orgs with at least one failed slice (or a watch row that could not be read). */
    failed: number;
    /** Orgs not started (or not finished) before the soft deadline. */
    deferred: number;
    /**
     * Orgs left for later: for the terms job, no watch row yet or a paused line; for the windows
     * job, an org whose paused line it restarted and whose switch it then found off.
     */
    waiting: number;
    /** Windows job: orgs the tick's one question answered (the rest probed per slice). */
    answered: number;
    log: { written: number; dropped: number; lost: number };
}

/**
 * PURE: `ids` rotated by the tick's index. The terms job's order, and the windows job's fallback
 * when the watch rows cannot be read up front.
 */
export function rotateForTick(ids: readonly string[], nowMs: number, intervalSeconds: number): string[] {
    if (ids.length === 0) return [];
    const tick = Math.floor(nowMs / (Math.max(1, intervalSeconds) * 1000));
    const offset = ((tick % ids.length) + ids.length) % ids.length;
    return [...ids.slice(offset), ...ids.slice(0, offset)];
}

/**
 * PURE: the windows job's order — least recently touched first. An org with no watch row (never
 * watched) or an unreadable `last_tick_at` sorts first; organization_id breaks ties.
 */
export function leastRecentlyTouchedFirst(ids: readonly string[], rows: ReadonlyMap<string, Pick<WatchRow, 'last_tick_at'>>): string[] {
    const lastTouch = (id: string): number => {
        const ms = Date.parse(rows.get(id)?.last_tick_at ?? '');
        return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
    };
    return ids
        .map((id) => ({ id, at: lastTouch(id) }))
        .sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.at - b.at))
        .map((o) => o.id);
}

const defaultBroadcast = (organizationId: string) => broadcastToOrg(organizationId, 'government_update', {});

/** Run one Government job over every eligible org. Never throws: every failure is a log line. */
export async function runGovernmentJob(job: GovJob, deps: GovJobDeps): Promise<GovJobSummary> {
    const clock = deps.clock ?? Date.now;
    const startMs = clock();
    const now = deps.now ?? new Date(startMs);
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const spec = CRON_JOBS[job];
    const deadlineMs = startMs + Math.max(0, spec.holdSeconds - SOFT_DEADLINE_MARGIN_SECONDS) * 1000;
    const broadcast = deps.broadcast ?? defaultBroadcast;
    const sweepLog = new SweepLog();
    const summary: GovJobSummary = { job, ran: false, eligible: 0, ticked: 0, changed: 0, failed: 0, deferred: 0, waiting: 0, answered: 0, log: { written: 0, dropped: 0, lost: 0 } };

    let orgIds: string[];
    try {
        orgIds = await (deps.listOrgs ?? listGovernmentClockOrgs)(nowMs);
    } catch (err) {
        // No org is known, so there is no org-scoped line to write — the structured log carries it.
        log.error('government clock: eligibility could not be read; nothing was advanced', { job, err });
        return summary;
    }
    summary.ran = true;
    summary.eligible = orgIds.length;

    // The terms job reads the watch rows up front (it never writes them). A chunk that cannot be
    // read leaves its orgs unticked: without a line there is nothing to judge against.
    let clocks: Map<string, WatchLine | 'unreadable'> | null = null;
    if (job === 'government_terms') {
        clocks = new Map();
        for (let i = 0; i < orgIds.length; i += 100) {
            const chunk = orgIds.slice(i, i + 100);
            try {
                const rows = await readGovernmentClocks(chunk);
                for (const [id, row] of rows) {
                    if (row.watching_since !== null) clocks.set(id, { watchingSince: row.watching_since, firstWatchedAt: row.first_watched_at, restarted: false });
                }
            } catch (err) {
                log.error('government terms: watch rows could not be read', { orgs: chunk.length, err });
                for (const id of chunk) clocks.set(id, 'unreadable');
            }
        }
    }

    // The terms job's pre-read: each step that has one is asked once about every org with a live line.
    const stepOrgs: Array<ReadonlyMap<string, boolean> | null> = deps.steps.map(() => null);
    if (clocks !== null) {
        const known = clocks;
        const lines: TermsLine[] = orgIds.flatMap((id) => {
            const line = known.get(id);
            return line === undefined || line === 'unreadable' ? [] : [{ organizationId: id, firstWatchedAt: line.firstWatchedAt }];
        });
        for (let k = 0; k < deps.steps.length && lines.length > 0; k++) {
            const ask = deps.steps[k].dueOrgs;
            if (!ask) continue;
            try {
                stepOrgs[k] = await ask(lines, nowIso);
            } catch (err) {
                log.warn('government terms: a step\'s pre-read threw; it runs on every org', { job, subject: deps.steps[k].subject, err });
            }
        }
    }

    let order: string[];
    // The windows job's up-front rows, handed to each org's touch in place of its own first read (null: none read).
    let upFront: Map<string, WatchRow> | null = null;
    if (job === 'government_windows') {
        try {
            upFront = await readGovernmentClocks(orgIds);
            order = leastRecentlyTouchedFirst(orgIds, upFront);
        } catch (err) {
            log.warn('government clock: watch rows unreadable up front; serving orgs in rotation', { job, err });
            order = rotateForTick(orgIds, nowMs, spec.intervalSeconds);
        }
    } else {
        order = rotateForTick(orgIds, nowMs, spec.intervalSeconds);
    }

    // The tick's one question: each step's tables (null: the step always runs), and the verdict per org it answered.
    const stepTables: Array<ReadonlySet<string> | null> = deps.steps.map(() => null);
    let verdicts: Map<string, DueVerdict> = new Map();
    if (job === 'government_windows' && orgIds.length > 0) {
        const checks: DueCheck[] = [];
        deps.steps.forEach((step, k) => {
            if (!step.due) return;
            try {
                const own = step.due(nowIso);
                if (own.length === 0) return;
                checks.push(...own);
                stepTables[k] = new Set(own.map((c) => c.table));
            } catch (err) {
                // A step whose checks cannot be built is never skipped and never asked about.
                log.warn('government clock: a step\'s due checks could not be built; it runs on every org', { job, subject: step.subject, err });
            }
        });
        if (checks.length > 0) {
            try {
                verdicts = await (deps.readDue ?? readClockDue)(orgIds, checks);
            } catch (err) {
                log.warn('government clock: the tick\'s due question threw; every org probes as before', { job, err });
                verdicts = new Map();
            }
        }
        summary.answered = orgIds.filter((id) => verdicts.has(id)).length;
    }

    // The bulk touch: an org whose verdict says every step is idle (so no step would run) and whose up-front row continues
    // its line is touched with the others by one guarded statement per 100 (watch.ts touchIdleGovernmentClocks). Only the
    // orgs it returns count as touched; every other org takes its own touch below, as before. A step with no checks always
    // runs, so then no org is idle in every step and nothing goes in bulk.
    let bulkTouched: Map<string, WatchLine> = new Map();
    if (job === 'government_windows' && upFront !== null && verdicts.size > 0 && deps.steps.length > 0 && stepTables.every((t) => t !== null)) {
        const known = upFront;
        const idle = orgIds.filter((id) => {
            const verdict = verdicts.get(id);
            const row = known.get(id);
            return verdict !== undefined && row !== undefined
                && stepTables.every((tables) => tables !== null && [...tables].every((table) => verdict.get(table) === false))
                && planWatchTouch(row, nowMs) === 'continue';
        });
        if (idle.length > 0) {
            bulkTouched = await touchIdleGovernmentClocks(idle.map((id) => known.get(id) as WatchRow), nowIso, () => clock() < deadlineMs);
        }
    }

    for (let i = 0; i < order.length; i++) {
        const organizationId = order[i];
        // Touched in bulk, idle in every step: ticked, with nothing to run (and never deferred: its touch is done).
        if (bulkTouched.has(organizationId)) {
            summary.ticked += 1;
            continue;
        }
        if (clock() >= deadlineMs) {
            const rest = order.slice(i).filter((id) => !bulkTouched.has(id));
            for (const id of rest) sweepLog.add({ organizationId: id, job, subject: null, recordId: null, outcome: 'deferred' });
            summary.deferred += rest.length;
            summary.ticked += order.length - i - rest.length;
            log.warn('government clock: out of time; the rest waits for the next tick', { job, deferred: rest.length });
            break;
        }

        let line: WatchLine;
        if (clocks !== null) {
            const found = clocks.get(organizationId);
            if (found === 'unreadable') {
                sweepLog.add({ organizationId, job, subject: 'government_clock', recordId: null, outcome: 'failed' });
                summary.failed += 1;
                continue;
            }
            // No row yet (the windows job has not watched this org), or paused by a switch.
            if (found === undefined) { summary.waiting += 1; continue; }
            line = found;
        } else {
            let touched: WatchLine | null;
            try {
                touched = await touchGovernmentClock(organizationId, nowIso, upFront === null ? undefined : { row: upFront.get(organizationId) ?? null });
            } catch (err) {
                log.error('government clock: watch row unavailable; org skipped', { job, organizationId, err });
                sweepLog.add({ organizationId, job, subject: 'government_clock', recordId: null, outcome: 'failed' });
                summary.failed += 1;
                continue;
            }
            // Switched off after this tick listed it: the line stays paused, nothing is ticked.
            if (touched === null) {
                log.info('government clock: switched off mid-tick; org skipped', { job, organizationId });
                summary.waiting += 1;
                continue;
            }
            line = touched;
        }

        const tick: GovTick = {
            organizationId,
            job,
            nowIso,
            watchingSince: line.watchingSince,
            firstWatchedAt: line.firstWatchedAt,
            deadlineMs,
            ...(verdicts.has(organizationId) ? { due: verdicts.get(organizationId) } : {}),
            log: (entry) => sweepLog.add({ ...entry, organizationId, job }),
        };
        const verdict = tick.due;

        let changed = false;
        let failed = false;
        let cutShort = false;
        for (let k = 0; k < deps.steps.length; k++) {
            const step = deps.steps[k];
            // The verdict says every table this step reads is idle: nothing to scan, not even a probe.
            const tables = stepTables[k];
            if (verdict !== undefined && tables !== null && [...tables].every((table) => verdict.get(table) === false)) continue;
            // The terms pre-read named no work for this step here.
            if (stepOrgs[k]?.get(organizationId) === false) continue;
            if (clock() >= deadlineMs) {
                sweepLog.add({ organizationId, job, subject: step.subject, recordId: null, outcome: 'deferred' });
                cutShort = true;
                break;
            }
            try {
                const result = await step.run(tick);
                if (result?.changed === true) changed = true;
            } catch (err) {
                failed = true;
                log.error('government clock: a slice failed; the org\'s next slice still runs', { job, organizationId, subject: step.subject, err });
                sweepLog.add({ organizationId, job, subject: step.subject, recordId: null, outcome: 'failed' });
            }
        }
        summary.ticked += 1;
        if (failed) summary.failed += 1;
        if (cutShort) summary.deferred += 1;
        if (changed) {
            summary.changed += 1;
            try {
                await broadcast(organizationId);
            } catch (err) {
                log.warn('government clock: broadcast failed', { job, organizationId, err });
            }
        }
        await sweepLog.flushIfFull();
    }

    summary.log = await sweepLog.flush();
    return summary;
}
