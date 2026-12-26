// What the sweeps keep, and for how long.
//
// Retention decides nothing, so it runs for EVERY org — suspended, Government off, anything. Each
// pass is bounded, loops until a page comes back EMPTY (PostgREST's max-rows trims a page without
// an error, so a short page is never the end), and never throws: one pass failing must not stop
// the next.
//
// Also here: the duty_cleanup job's body, because its per-org count line is a sweep-log write and
// the log has one home (tests/sweepActionsInventory.test.ts). The job ticks every minute for the watch
// tick; the shift expiry in it runs once per five minutes (runDutyCleanupMinute, lib/cronBackstop.ts).

import { supabase } from '../common.js';
import { expireShifts } from '../duty.js';
import { pruneOldNotificationsByOrg } from '../notifications.js';
import { chunksOf } from '../exactReads.js';
import { log as baseLog } from '../../log.js';
import { ENDED_SHIFT_RETENTION_DAYS, SWEEP_LOG_RETENTION_DAYS, type SweepLogEntry } from '../../sweeps.js';
import { EAM_RETENTION_DAYS } from '../../eam.js';
import { COMMS_RECORD_RETENTION_DAYS } from '../../commsVoice.js';
import { WATCH_RETENTION_DAYS } from '../../dutyWatch.js';
import { WIKI_DRAFT_RETENTION_DAYS, WIKI_EDIT_CLAIM_RETENTION_DAYS } from '../../wiki/vocab.js';
import { recordSweepActions } from './log.js';
import { pruneAccessAsks } from '../accessAsks.js';
import { pruneLapsedSubdomainHolds } from '../organizations.js';
import { runWatchTick, type WatchTickResult } from './dutyWatches.js';
import { createBackstop, type Backstop } from '../../cronBackstop.js';
import type { MinuteDueAnswer } from './minuteDue.js';

const log = baseLog.child({ module: 'db.sweeps.retention' });

const DAY_MS = 86_400_000;
/** Rows per page (well under max-rows). */
const PAGE = 500;
/** Runaway backstop: 4,000 pages of 500 is two million rows in one run. */
const MAX_PAGES = 4000;

/** One count line per org, for one job and one kind of record. Zero is never written. */
function countLines(job: string, subject: string, outcome: SweepLogEntry['outcome'], byOrg: Record<string, number>): SweepLogEntry[] {
    return Object.entries(byOrg)
        .filter(([, n]) => Number.isInteger(n) && n > 0)
        .map(([organizationId, count]) => ({ organizationId, job, subject, recordId: null, outcome, count }));
}

/**
 * The duty_cleanup cron body: record the shifts whose clock ran out (expireShifts), then one
 * `expired` count line per org that had any. Throws only what expireShifts throws (its candidate
 * read); the log is best-effort.
 */
export async function runDutyCleanup(now: Date = new Date()): Promise<{ orgs: number; expired: number; logged: number; more: boolean }> {
    const { orgs, expired, expiredByOrg, more } = await expireShifts(now);
    const { written } = await recordSweepActions(countLines('duty_cleanup', 'duty_shifts', 'expired', expiredByOrg));
    return { orgs, expired, logged: written, more };
}

/** duty_cleanup's two backstops: the shift expiry, and the watch tick's stale gaps read. */
export interface DutyCleanupBackstops { expiry: Backstop; staleGaps: Backstop }
/** This process's backstops, the ones server.ts hands the job. */
export const DUTY_CLEANUP_BACKSTOPS: DutyCleanupBackstops = Object.freeze({ expiry: createBackstop(), staleGaps: createBackstop() });

/** One duty_cleanup minute: the expiry's count line when it ran (`not_due` between its runs, `failed` when its read failed), and the watch tick. */
export interface DutyCleanupMinute {
    expiry: { orgs: number; expired: number; logged: number; more: boolean } | 'not_due' | 'failed';
    watch: WatchTickResult;
}

/**
 * The duty_cleanup job, one minute of it: the shift expiry (runDutyCleanup) once per five-minute window, marked run only when it
 * answered in full, so a failed read, a failed write or a read stopped at its cap (`more`) is tried again the next minute, as
 * every minute was before; then the watch tick every minute, its stale gaps read on its own backstop. The lease, the claims (each
 * expiry and each watch write status-guarded) and the duty signal are unchanged. Never throws. `due`: the minute's due answer
 * (lib/db/sweeps/minuteDue.ts, read at `now`): duty_shifts answered idle (asked only when the expiry is due), the expiry reads
 * nothing and is marked run with the count a run that found nothing answers; the watch tick takes it too (runWatchTick). Absent,
 * or not answered, every read runs as before.
 */
export async function runDutyCleanupMinute(now: Date = new Date(), backstops: DutyCleanupBackstops = DUTY_CLEANUP_BACKSTOPS, due?: Pick<MinuteDueAnswer, 'mayHave'>): Promise<DutyCleanupMinute> {
    const nowMs = now.getTime();
    let expiry: DutyCleanupMinute['expiry'] = 'not_due';
    if (backstops.expiry.due(nowMs)) {
        try {
            expiry = due && !due.mayHave('duty_shifts') ? { orgs: 0, expired: 0, logged: 0, more: false } : await runDutyCleanup(now);
            if (!expiry.more) backstops.expiry.ran(nowMs);
        } catch (err) {
            expiry = 'failed';
            log.error('cron duty expiry failed', { err });
        }
    }
    const watch = await runWatchTick(now, undefined, backstops.staleGaps, due);
    return { expiry, watch };
}

/**
 * Delete duty shifts that ENDED more than `days` ago. A live row (`ended_at` NULL) is never
 * selected and never deleted, whatever its `ends_at` says — recording that it ran out is
 * expireShifts' job. Never throws.
 */
export async function pruneEndedDutyShifts(days: number = ENDED_SHIFT_RETENTION_DAYS, nowMs: number = Date.now()): Promise<{ total: number; byOrg: Record<string, number> }> {
    let total = 0;
    const byOrg: Record<string, number> = {};
    try {
        const cutoff = new Date(nowMs - Math.max(days, 1) * DAY_MS).toISOString();
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, error } = await supabase.from('duty_shifts')
                .select('id, organization_id')
                .not('ended_at', 'is', null)
                .lt('ended_at', cutoff)
                .order('ended_at', { ascending: true })
                .order('id', { ascending: true })
                .limit(PAGE);
            if (error) {
                if (error.code !== '42P01') log.warn('pruneEndedDutyShifts select failed', { code: error.code });
                break;
            }
            const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
            if (rows.length === 0) break;
            let deleted = 0;
            let failed = false;
            // Shift ids are uuids: 100 to a URL.
            for (const chunk of chunksOf(rows)) {
                const { data: gone, error: delErr } = await supabase.from('duty_shifts')
                    .delete()
                    .in('id', chunk.map((r) => r.id))
                    .not('ended_at', 'is', null)
                    .lt('ended_at', cutoff)
                    .select('id, organization_id');
                if (delErr) { log.warn('pruneEndedDutyShifts delete failed', { code: delErr.code }); failed = true; break; }
                for (const r of (gone ?? []) as Array<{ id: string; organization_id: string }>) {
                    deleted += 1;
                    byOrg[r.organization_id] = (byOrg[r.organization_id] ?? 0) + 1;
                }
            }
            total += deleted;
            if (failed) break;
            if (deleted === 0) {
                log.warn('pruneEndedDutyShifts made no progress; stopping', { page: rows.length });
                break;
            }
        }
    } catch (e) {
        log.warn('pruneEndedDutyShifts threw', { err: e });
    }
    return { total, byOrg };
}

/**
 * Delete watch slots that ENDED more than `days` ago (ninety). A slot still running or ahead is never selected or
 * deleted. Paged by id, oldest end first, the age asserted again on the delete itself (two replicas can run one tick;
 * whoever deletes a row counts it). The count line is per org, never a slot id or a holder.
 */
export async function pruneEndedWatches(days: number = WATCH_RETENTION_DAYS, nowMs: number = Date.now()): Promise<{ total: number; byOrg: Record<string, number> }> {
    let total = 0;
    const byOrg: Record<string, number> = {};
    try {
        const cutoff = new Date(nowMs - Math.max(days, 1) * DAY_MS).toISOString();
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, error } = await supabase.from('duty_watches')
                .select('id, organization_id')
                .lt('ends_at', cutoff)
                .order('ends_at', { ascending: true })
                .order('id', { ascending: true })
                .limit(PAGE);
            if (error) {
                if (error.code !== '42P01') log.warn('pruneEndedWatches select failed', { code: error.code });
                break;
            }
            const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
            if (rows.length === 0) break;
            let deleted = 0;
            let failed = false;
            for (const chunk of chunksOf(rows)) {
                const { data: gone, error: delErr } = await supabase.from('duty_watches')
                    .delete()
                    .in('id', chunk.map((r) => r.id))
                    .lt('ends_at', cutoff)
                    .select('id, organization_id');
                if (delErr) { log.warn('pruneEndedWatches delete failed', { code: delErr.code }); failed = true; break; }
                for (const r of (gone ?? []) as Array<{ id: string; organization_id: string }>) {
                    deleted += 1;
                    byOrg[r.organization_id] = (byOrg[r.organization_id] ?? 0) + 1;
                }
            }
            total += deleted;
            if (failed) break;
            if (deleted === 0) {
                log.warn('pruneEndedWatches made no progress; stopping', { page: rows.length });
                break;
            }
        }
    } catch (e) {
        log.warn('pruneEndedWatches threw', { err: e });
    }
    return { total, byOrg };
}

/** Emergency-message heads per delete: each cascade carries its lines and up to 10,000 recipient rows. */
const EAM_HEADS_PER_DELETE = 20;

/**
 * Delete emergency-message threads whose HEAD was sent more than `days` ago (ninety, the log and its
 * delivery rows together). Deleting a head takes its lines and its recipient rows with it (013's
 * composite keys, ON DELETE CASCADE). Heads only, oldest first, a small batch a delete; the age is
 * asserted again on the delete itself, because the job's lease fails open and two replicas can run
 * one tick (claim-safe: whoever deletes a row counts it).
 */
export async function pruneOldEams(days: number = EAM_RETENTION_DAYS, nowMs: number = Date.now()): Promise<{ total: number; byOrg: Record<string, number> }> {
    let total = 0;
    const byOrg: Record<string, number> = {};
    try {
        const cutoff = new Date(nowMs - Math.max(days, 1) * DAY_MS).toISOString();
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, error } = await supabase.from('eam_messages')
                .select('id, organization_id')
                .is('head_id', null)
                .lt('created_at', cutoff)
                .order('created_at', { ascending: true })
                .order('id', { ascending: true })
                .limit(EAM_HEADS_PER_DELETE);
            if (error) {
                if (error.code !== '42P01') log.warn('pruneOldEams select failed', { code: error.code });
                break;
            }
            const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
            if (rows.length === 0) break;
            const { data: gone, error: delErr } = await supabase.from('eam_messages')
                .delete()
                .in('id', rows.map((r) => r.id))
                .is('head_id', null)
                .lt('created_at', cutoff)
                .select('id, organization_id');
            if (delErr) { log.warn('pruneOldEams delete failed', { code: delErr.code }); break; }
            const deleted = (gone ?? []) as Array<{ id: string; organization_id: string }>;
            for (const r of deleted) byOrg[r.organization_id] = (byOrg[r.organization_id] ?? 0) + 1;
            total += deleted.length;
            if (deleted.length === 0) {
                log.warn('pruneOldEams made no progress; stopping', { page: rows.length });
                break;
            }
        }
    } catch (e) {
        log.warn('pruneOldEams threw', { err: e });
    }
    return { total, byOrg };
}

/**
 * Delete comms orders and all-stations calls sent more than `days` ago (ninety). An order still OPEN is
 * never selected or deleted (comms_lapse closes it, and its ask's bell row with it); a call is pinned two
 * hours, so every call that old has long expired. Paged by id, oldest first, the age (and an order's
 * state) asserted again on the delete itself — the job's lease fails open and two replicas can run one
 * tick, and whoever deletes a row counts it.
 *
 * The comms log's lines older than `days` by `at`, and its sessions OPENED that long ago that have closed (an open one is a net still
 * in use; its lines go by their own age). An operation's record (operation_comms_record) is never touched: its lines were copied at
 * conclude and outlive the 90 days in the debrief.
 */
export async function pruneCommsRecords(days: number = COMMS_RECORD_RETENTION_DAYS, nowMs: number = Date.now()): Promise<{
    moves: { total: number; byOrg: Record<string, number> };
    calls: { total: number; byOrg: Record<string, number> };
    logLines: { total: number; byOrg: Record<string, number> };
    logSessions: { total: number; byOrg: Record<string, number> };
}> {
    const cutoff = new Date(nowMs - Math.max(days, 1) * DAY_MS).toISOString();
    type CommsTable = 'comms_moves' | 'comms_net_calls' | 'comms_log' | 'comms_log_sessions';
    const ageOf: Record<CommsTable, 'created_at' | 'at' | 'opened_at'> = {
        comms_moves: 'created_at', comms_net_calls: 'created_at', comms_log: 'at', comms_log_sessions: 'opened_at',
    };
    const prune = async (table: CommsTable): Promise<{ total: number; byOrg: Record<string, number> }> => {
        let total = 0;
        const byOrg: Record<string, number> = {};
        const age = ageOf[table];
        try {
            for (let page = 0; page < MAX_PAGES; page++) {
                let q = supabase.from(table)
                    .select('id, organization_id')
                    .lt(age, cutoff);
                if (table === 'comms_moves') q = q.neq('state', 'open');
                if (table === 'comms_log_sessions') q = q.not('closed_at', 'is', null);
                const { data, error } = await q
                    .order(age, { ascending: true })
                    .order('id', { ascending: true })
                    .limit(PAGE);
                if (error) {
                    if (error.code !== '42P01') log.warn('pruneCommsRecords select failed', { table, code: error.code });
                    break;
                }
                const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
                if (rows.length === 0) break;
                let deleted = 0;
                let failed = false;
                for (const chunk of chunksOf(rows)) {
                    let d = supabase.from(table)
                        .delete()
                        .in('id', chunk.map((r) => r.id))
                        .lt(age, cutoff);
                    if (table === 'comms_moves') d = d.neq('state', 'open');
                    if (table === 'comms_log_sessions') d = d.not('closed_at', 'is', null);
                    const { data: gone, error: delErr } = await d.select('id, organization_id');
                    if (delErr) { log.warn('pruneCommsRecords delete failed', { table, code: delErr.code }); failed = true; break; }
                    for (const r of (gone ?? []) as Array<{ id: string; organization_id: string }>) {
                        deleted += 1;
                        byOrg[r.organization_id] = (byOrg[r.organization_id] ?? 0) + 1;
                    }
                }
                total += deleted;
                if (failed) break;
                if (deleted === 0) {
                    log.warn('pruneCommsRecords made no progress; stopping', { table, page: rows.length });
                    break;
                }
            }
        } catch (e) {
            log.warn('pruneCommsRecords threw', { table, err: e });
        }
        return { total, byOrg };
    };
    const moves = await prune('comms_moves');
    const calls = await prune('comms_net_calls');
    const logLines = await prune('comms_log');
    const logSessions = await prune('comms_log_sessions');
    return { moves, calls, logLines, logSessions };
}

/**
 * Delete the Wiki's drafts not saved for `days` (ninety) and editors' claims whose last heartbeat is `claimDays` old (one;
 * a claim past 90 seconds is never read). Paged oldest first, the age asserted again on the delete itself (two replicas
 * can run one tick; whoever deletes a row counts it). The count line is per org, never a draft, page or member.
 */
export async function pruneWikiDraftsAndClaims(days: number = WIKI_DRAFT_RETENTION_DAYS, claimDays: number = WIKI_EDIT_CLAIM_RETENTION_DAYS, nowMs: number = Date.now()): Promise<{
    drafts: { total: number; byOrg: Record<string, number> };
    claims: { total: number; byOrg: Record<string, number> };
}> {
    const drafts = { total: 0, byOrg: {} as Record<string, number> };
    try {
        const cutoff = new Date(nowMs - Math.max(days, 1) * DAY_MS).toISOString();
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, error } = await supabase.from('wiki_page_drafts')
                .select('id, organization_id')
                .lt('saved_at', cutoff)
                .order('saved_at', { ascending: true })
                .order('id', { ascending: true })
                .limit(PAGE);
            if (error) {
                if (error.code !== '42P01') log.warn('pruneWikiDrafts select failed', { code: error.code });
                break;
            }
            const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
            if (rows.length === 0) break;
            let deleted = 0;
            let failed = false;
            for (const chunk of chunksOf(rows)) {
                const { data: gone, error: delErr } = await supabase.from('wiki_page_drafts')
                    .delete()
                    .in('id', chunk.map((r) => r.id))
                    .lt('saved_at', cutoff)
                    .select('id, organization_id');
                if (delErr) { log.warn('pruneWikiDrafts delete failed', { code: delErr.code }); failed = true; break; }
                for (const r of (gone ?? []) as Array<{ id: string; organization_id: string }>) {
                    deleted += 1;
                    drafts.byOrg[r.organization_id] = (drafts.byOrg[r.organization_id] ?? 0) + 1;
                }
            }
            drafts.total += deleted;
            if (failed) break;
            if (deleted === 0) {
                log.warn('pruneWikiDrafts made no progress; stopping', { page: rows.length });
                break;
            }
        }
    } catch (e) {
        log.warn('pruneWikiDrafts threw', { err: e });
    }
    // A claim's key is (page, member): a page of old claims names their pages, and the delete takes every claim on those
    // pages past the cutoff (all of them due), the age asserted on the delete itself.
    const claims = { total: 0, byOrg: {} as Record<string, number> };
    try {
        const cutoff = new Date(nowMs - Math.max(claimDays, 1) * DAY_MS).toISOString();
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, error } = await supabase.from('wiki_page_edit_claims')
                .select('page_id, user_id, organization_id')
                .lt('heartbeat_at', cutoff)
                .order('heartbeat_at', { ascending: true })
                .order('page_id', { ascending: true })
                .limit(PAGE);
            if (error) {
                if (error.code !== '42P01') log.warn('pruneWikiEditClaims select failed', { code: error.code });
                break;
            }
            const rows = (data ?? []) as Array<{ page_id: string; organization_id: string }>;
            if (rows.length === 0) break;
            let deleted = 0;
            let failed = false;
            for (const chunk of chunksOf([...new Set(rows.map((r) => r.page_id))])) {
                const { data: gone, error: delErr } = await supabase.from('wiki_page_edit_claims')
                    .delete()
                    .in('page_id', chunk)
                    .lt('heartbeat_at', cutoff)
                    .select('page_id, organization_id');
                if (delErr) { log.warn('pruneWikiEditClaims delete failed', { code: delErr.code }); failed = true; break; }
                for (const r of (gone ?? []) as Array<{ page_id: string; organization_id: string }>) {
                    deleted += 1;
                    claims.byOrg[r.organization_id] = (claims.byOrg[r.organization_id] ?? 0) + 1;
                }
            }
            claims.total += deleted;
            if (failed) break;
            if (deleted === 0) {
                log.warn('pruneWikiEditClaims made no progress; stopping', { page: rows.length });
                break;
            }
        }
    } catch (e) {
        log.warn('pruneWikiEditClaims threw', { err: e });
    }
    return { drafts, claims };
}

/**
 * Delete sweep-log lines older than `days`. The count goes to the structured log only. Never
 * throws.
 */
export async function pruneSweepActions(days: number = SWEEP_LOG_RETENTION_DAYS, nowMs: number = Date.now()): Promise<number> {
    try {
        const cutoff = new Date(nowMs - Math.max(days, 1) * DAY_MS).toISOString();
        const { count, error } = await supabase.from('sweep_actions')
            .delete({ count: 'exact' })
            .lt('created_at', cutoff);
        if (error) {
            if (error.code !== '42P01') log.warn('pruneSweepActions failed', { code: error.code });
            return 0;
        }
        return typeof count === 'number' ? count : 0;
    } catch (e) {
        log.warn('pruneSweepActions threw', { err: e });
        return 0;
    }
}

export interface DailyRetentionResult {
    sweepLog: number;
    notifications: number;
    dutyShifts: number;
    /** Emergency-message threads (heads) removed at 90 days, their lines and delivery rows with them. */
    eams: number;
    /** Comms orders removed at 90 days; an open one never. */
    commsMoves: number;
    /** All-stations calls removed at 90 days. */
    commsCalls: number;
    /** Watch slots removed 90 days after they ended. */
    watches: number;
    /** Wiki drafts not saved for 90 days. */
    wikiDrafts: number;
    /** Wiki editors' claims a day old. */
    wikiEditClaims: number;
    /** Closed access asks past 180 days (their reasons and words with them). */
    accessAsks: number;
    /** Open `access_ask` rows whose ask is no longer open (a resolve that failed), resolved `system:gone`. */
    accessAskOrphans: number;
    /** Freed subdomains' holds past their 14 days (platform rows, no org: no count line). */
    subdomainHolds: number;
    logged: number;
}

/** The retention half of platform_daily. Each pass is independent; none throws. */
export async function runDailyRetention(nowMs: number = Date.now()): Promise<DailyRetentionResult> {
    const sweepLog = await pruneSweepActions(SWEEP_LOG_RETENTION_DAYS, nowMs);
    const notifications = await pruneOldNotificationsByOrg();
    const duty = await pruneEndedDutyShifts(ENDED_SHIFT_RETENTION_DAYS, nowMs);
    const eams = await pruneOldEams(EAM_RETENTION_DAYS, nowMs);
    const comms = await pruneCommsRecords(COMMS_RECORD_RETENTION_DAYS, nowMs);
    const watches = await pruneEndedWatches(WATCH_RETENTION_DAYS, nowMs);
    const wiki = await pruneWikiDraftsAndClaims(WIKI_DRAFT_RETENTION_DAYS, WIKI_EDIT_CLAIM_RETENTION_DAYS, nowMs);
    const asks = await pruneAccessAsks(nowMs);
    const subdomainHolds = await pruneLapsedSubdomainHolds(nowMs);
    const { written } = await recordSweepActions([
        ...countLines('platform_daily', 'notifications', 'pruned', notifications.byOrg),
        ...countLines('platform_daily', 'duty_shifts', 'pruned', duty.byOrg),
        ...countLines('platform_daily', 'eam_messages', 'pruned', eams.byOrg),
        ...countLines('platform_daily', 'comms_moves', 'pruned', comms.moves.byOrg),
        ...countLines('platform_daily', 'comms_net_calls', 'pruned', comms.calls.byOrg),
        ...countLines('platform_daily', 'comms_log', 'pruned', comms.logLines.byOrg),
        ...countLines('platform_daily', 'comms_log_sessions', 'pruned', comms.logSessions.byOrg),
        ...countLines('platform_daily', 'duty_watches', 'pruned', watches.byOrg),
        ...countLines('platform_daily', 'wiki_page_drafts', 'pruned', wiki.drafts.byOrg),
        ...countLines('platform_daily', 'wiki_page_edit_claims', 'pruned', wiki.claims.byOrg),
        ...countLines('platform_daily', 'access_asks', 'pruned', asks.pruned.byOrg),
    ]);
    return {
        sweepLog, notifications: notifications.total, dutyShifts: duty.total, eams: eams.total,
        commsMoves: comms.moves.total, commsCalls: comms.calls.total, watches: watches.total,
        wikiDrafts: wiki.drafts.total, wikiEditClaims: wiki.claims.total,
        accessAsks: asks.pruned.total, accessAskOrphans: asks.orphans.total, subdomainHolds, logged: written,
    };
}
