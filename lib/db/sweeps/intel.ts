// Intelligence's two sweeps.
//
//   intel_tick, every five minutes (lib/cronJobs.ts). It REPLACES v15's bulletin_cleanup, which hard-deleted every expired
//   bulletin in every org:
//     1. a bulletin whose window ended is FILED (filed_at), never deleted. The winner of each claim sends
//        `bulletin_update { bulletinId, kind: 'ended' }` and, for a bulletin the nightly had flagged, closes its
//        owed work (system:expired). A subject's bulletin already has its dossier record, its `ends_at` the
//        window's end.
//     2. every stale subject (stale_at) is recomputed through the ONE store (lib/db/intelStandingStore.ts recomputeSubject),
//        200 a page, until a page comes back empty or the run's soft deadline. One pre-read per chunk of 100 orgs names the
//        orgs holding a stale subject, and only those are read (a failed or full pre-read reads every org of its chunk).
//   intel_nightly, once a day:
//     1. every assessment row whose own path stepped since it was written is recomputed through the store, which logs each
//        step in intel_standing_changes (cause decay; lib/intelStanding.ts passedSteps). Nothing here adds anything up.
//     2. an OPEN advisory of ours whose review is due is flagged (review_flagged_at) and owed by the warrant:manage
//        holders who read Intelligence and clear it.
//     3. a running bulletin of ours or a feed's (never an ally's copy: only its source may renew or end it) that is legacy
//        indefinite (window 0), or whose end was set more than 7 days after it was raised and was never renewed (a feed's
//        import), is flagged (indefinite_flagged_at) and owed by the intel:verify holders who clear it;
//     4. a collection task past its window is closed (expired).
//     5. every non-blocked source's agreement with us is measured over 90 days (measureAgreement) and written, and one
//        under 50% across 10 or more shared subjects drops one tier (never below Review, never raised; at most once in
//        90 days), its subjects marked stale and the intel:manage holders told.
//   Each owed row is written only beside its resolve paths (lib/db/intelNotices.ts INTEL_RESOLVE_PAIRS) and signalled to
//   INTEL_SIGNAL_AUDIENCE's whole audience.
//
// Eligible orgs only (orgGate.ts listModuleOrgs: Intelligence on, read uncached; not suspended; not locked over the member cap); an eligibility read that fails advances
// nothing. The lease (the scheduler's for the tick, withCronLease for the nightly) FAILS OPEN, so two replicas can run one tick: every transition is a claim-first
// conditional UPDATE (`.select()` returns the rows THIS run flipped), and only those rows are told, resolved, broadcast or logged. The recomputes are the store's own
// compare-and-set (a step is logged by the one writer that replaced the row). Never throws.

import { supabase, broadcastToOrg } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
import { recomputeSubject } from '../intelStandingStore.js';
import { noticeAdvisoryReviewDue, noticeBulletinFlagged, noticeSourceDrifted, resolveBulletinOwedBySystem } from '../intelNotices.js';
import { markSourceSubjectsStale } from '../intelSources.js';
import { bulletinFromAnotherOrg } from '../intelCommon.js';
import { bulletinFromBlockedSource, quotedInstant, readBlockedFeedLabels, readBlockedSources } from '../intel/reads/common.js';
import { passedSteps } from '../../intelStanding.js';
import { isAdvisoryOpen, type IntelAdvisorySeverity, type IntelSourceTier, type IntelWord } from '../../intelVocab.js';
import { CRON_JOBS } from '../../cronJobs.js';
import { unknownMinuteDue, type MinuteDueAnswer } from './minuteDue.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry, SweepOutcome } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.intel' });

/** Rows claimed per org chunk and pass (the next run takes the rest). */
export const INTEL_SWEEP_BATCH = 500;
/** Stale subjects read per page (the plan's pages of 200). */
export const INTEL_STALE_PAGE = 200;
/** Assessment rows, advisories and bulletins read per keyset page (a page the server shortens is not the end). */
const KEYSET_PAGE = 500;
/** A bulletin whose end was set more than this after it was raised, and never renewed, needs a window. */
export const BULLETIN_OVERLONG_MS = 7 * 86_400_000;
/** A run stops starting work this long before its lease hold runs out. */
const DEADLINE_MARGIN_MS = 30_000;

export interface IntelSweepResult {
    orgs: number;
    filed: number;
    recomputed: number;
    decayed: number;
    reviewsFlagged: number;
    bulletinsFlagged: number;
    tasksClosed: number;
    /** Sources whose agreement the nightly measured (and wrote), and those it lowered a tier. */
    sourcesMeasured: number;
    sourcesDrifted: number;
    told: number;
    deferred: boolean;
    failed: boolean;
}

const emptyResult = (): IntelSweepResult => ({
    orgs: 0, filed: 0, recomputed: 0, decayed: 0, reviewsFlagged: 0, bulletinsFlagged: 0, tasksClosed: 0, sourcesMeasured: 0, sourcesDrifted: 0,
    told: 0, deferred: false, failed: false,
});

/** Count lines, one per org and outcome. */
class Lines {
    private readonly counts = new Map<string, number>();
    constructor(private readonly job: string) {}
    add(organizationId: string, subject: string, outcome: SweepOutcome, n = 1): void {
        if (n <= 0) return;
        const key = `${organizationId}|${subject}|${outcome}`;
        this.counts.set(key, (this.counts.get(key) ?? 0) + n);
    }
    entries(): SweepLogEntry[] {
        return [...this.counts].map(([key, count]) => {
            const [organizationId, subject, outcome] = key.split('|');
            return { organizationId, job: this.job, subject, recordId: null, outcome: outcome as SweepOutcome, count };
        });
    }
}

/**
 * Every row a keyset query answers, page by page until a page comes back EMPTY or `max` rows are in hand (a failed page
 * throws). `keyOf` is the row's keyset column.
 */
async function keysetRows<T>(
    page: (cursor: string | null) => PromiseLike<{ data: unknown; error: unknown }>,
    keyOf: (row: T) => string,
    max = Number.POSITIVE_INFINITY,
): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | null = null;
    for (;;) {
        const { data, error } = await page(cursor);
        if (error) throw error;
        const rows = (data ?? []) as T[];
        if (rows.length === 0) return out;
        out.push(...rows);
        if (out.length >= max) return out;
        const last = keyOf(rows[rows.length - 1]);
        if (cursor !== null && last <= cursor) throw new Error('intel sweep: a keyset read did not advance');
        cursor = last;
    }
}

// ── intel_tick ──────────────────────────────────────────────────────────────────────────────────

/** File the bulletins whose window ended (claim-first; never deletes). */
async function fileEndedBulletins(orgs: readonly string[], nowIso: string, lines: Lines, result: IntelSweepResult): Promise<void> {
    for (const chunk of chunksOf(orgs)) {
        const { data, error } = await supabase.from('intel_bulletins').select('id')
            .in('organization_id', [...chunk]).is('filed_at', null).gt('duration_minutes', 0).lte('expires_at', nowIso)
            .order('expires_at', { ascending: true }).order('id', { ascending: true }).limit(INTEL_SWEEP_BATCH);
        if (error) { result.failed = true; log.warn('intel tick: ended bulletins could not be read', { code: (error as { code?: string }).code }); continue; }
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        for (const idChunk of chunksOf(ids)) {
            const { data: won, error: claimErr } = await supabase.from('intel_bulletins').update({ filed_at: nowIso })
                .in('id', [...idChunk]).in('organization_id', [...chunk]).is('filed_at', null).gt('duration_minutes', 0).lte('expires_at', nowIso)
                .select('id, organization_id, indefinite_flagged_at');
            if (claimErr) { result.failed = true; log.warn('intel tick: a filing claim failed', { code: (claimErr as { code?: string }).code }); continue; }
            for (const b of (won ?? []) as Array<{ id: string; organization_id: string; indefinite_flagged_at: string | null }>) {
                result.filed += 1;
                lines.add(b.organization_id, 'intel_bulletins', 'expired');
                void broadcastToOrg(b.organization_id, 'bulletin_update', { bulletinId: b.id, kind: 'ended' })
                    .catch((err: unknown) => log.warn('bulletin_update not sent', { organizationId: b.organization_id, err }));
                if (b.indefinite_flagged_at !== null) await resolveBulletinOwedBySystem(b.organization_id, b.id, 'expired');
            }
        }
    }
}

/**
 * A stale subject (024's partial index idx_intel_subjects_stale). ONE definition, applied by the stale pre-read and by each
 * org's page read alike (`.not(column, op, value)`), so the read that says which orgs have work and the read that does it
 * cannot drift apart (tests/intelStalePreRead.test.ts).
 */
export const STALE_SUBJECT = Object.freeze({ column: 'stale_at', op: 'is', value: null } as const);

/**
 * The orgs of one chunk that hold a stale subject (16.0.6 perf: one read a chunk, not one an org). `null` when the read
 * failed or came back full (INTEL_STALE_PAGE rows: rows are subjects, not orgs, so a full page may leave an org out): the
 * caller then walks the whole chunk as before, never "nothing stale".
 */
export async function orgsWithStaleSubjects(chunk: readonly string[]): Promise<Set<string> | null> {
    if (chunk.length === 0) return new Set();
    const { data, error } = await supabase.from('intel_subjects').select('organization_id')
        .in('organization_id', [...chunk]).not(STALE_SUBJECT.column, STALE_SUBJECT.op, STALE_SUBJECT.value)
        .order('organization_id', { ascending: true }).limit(INTEL_STALE_PAGE);
    if (error) {
        log.warn('intel tick: the stale pre-read failed; every org of the chunk is read', { code: (error as { code?: string }).code });
        return null;
    }
    const rows = (data ?? []) as Array<{ organization_id: string }>;
    if (rows.length >= INTEL_STALE_PAGE) return null;
    // Matched back to the chunk in code: a row naming an org outside it is not trusted to add one.
    const asked = new Set(chunk);
    return new Set(rows.map((r) => r.organization_id).filter((o) => asked.has(o)));
}

/** Recompute every stale subject of one org, a page at a time, until none is left or the deadline. False: the deadline. */
async function recomputeOrgStale(org: string, deadlineMs: number, result: IntelSweepResult): Promise<boolean> {
    let cursor: string | null = null;
    for (;;) {
        if (Date.now() >= deadlineMs) { result.deferred = true; return false; }
        let q = supabase.from('intel_subjects').select('id').eq('organization_id', org).not(STALE_SUBJECT.column, STALE_SUBJECT.op, STALE_SUBJECT.value);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(INTEL_STALE_PAGE);
        if (error) { result.failed = true; log.warn('intel tick: stale subjects could not be read', { organizationId: org, code: error.code }); return true; }
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (ids.length === 0) return true;
        for (const id of ids) {
            if (Date.now() >= deadlineMs) { result.deferred = true; return false; }
            const r = await recomputeSubject(org, id, { cause: 'recompute' });
            if (r.status === 'written') result.recomputed += 1;
            else result.failed = true;
        }
        cursor = ids[ids.length - 1];
    }
}

/**
 * Recompute every stale subject of these orgs, until none is left or the deadline. Per chunk of orgs, one pre-read names
 * the orgs holding one (orgsWithStaleSubjects); only those are read and recomputed. A pre-read that failed or came back full
 * walks every org of its chunk, as each did before. A subject marked stale after its chunk's pre-read waits for the next tick.
 */
async function recomputeStale(orgs: readonly string[], deadlineMs: number, result: IntelSweepResult): Promise<void> {
    for (const chunk of chunksOf(orgs)) {
        if (Date.now() >= deadlineMs) { result.deferred = true; return; }
        const named = await orgsWithStaleSubjects(chunk);
        for (const org of chunk) {
            if (named !== null && !named.has(org)) continue;
            if (!(await recomputeOrgStale(org, deadlineMs, result))) return;
        }
    }
}

/** The intel_tick cron body (see the file comment). Never throws. */
export async function runIntelTick(nowMs: number = Date.now(), opts: { deadlineMs?: number; due?: MinuteDueAnswer } = {}): Promise<IntelSweepResult> {
    const result = emptyResult();
    const nowIso = new Date(nowMs).toISOString();
    const deadlineMs = opts.deadlineMs ?? Date.now() + CRON_JOBS.intel_tick.holdSeconds * 1000 - DEADLINE_MARGIN_MS;
    const lines = new Lines('intel_tick');
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('intel', nowMs);
    } catch (e) {
        log.warn('intel tick: the eligible orgs could not be read; nothing advanced', { kind: e instanceof Error ? e.name : typeof e });
        return { ...result, failed: true };
    }
    result.orgs = orgs.length;
    if (orgs.length === 0) return result;
    // The minute's answer (fiveMinuteDue.ts, asked across every org, a superset of these orgs' reads): a half answered idle reads
    // nothing (its read would have found nothing).
    const due = opts.due ?? unknownMinuteDue(nowMs);
    if (due.mayHave('intel_bulletins')) {
        try { await fileEndedBulletins(orgs, nowIso, lines, result); } catch (e) { result.failed = true; log.warn('intel tick: filing threw', { kind: e instanceof Error ? e.name : typeof e }); }
    }
    if (due.mayHave('intel_subjects')) {
        try { await recomputeStale(orgs, deadlineMs, result); } catch (e) { result.failed = true; log.warn('intel tick: the recompute threw', { kind: e instanceof Error ? e.name : typeof e }); }
    }
    try { await recordSweepActions(lines.entries()); } catch { result.failed = true; }
    return result;
}

// ── intel_nightly ───────────────────────────────────────────────────────────────────────────────

/** Recompute every row whose own path stepped since it was written; the store logs each step (cause decay). */
async function refreshDecayed(orgs: readonly string[], nowIso: string, deadlineMs: number, result: IntelSweepResult): Promise<void> {
    for (const org of orgs) {
        type StandingRow = { subject_id: string; override_word: IntelWord | null; decay_words: IntelWord[] | null; decay_at: string[] | null; computed_at: string | null };
        let rows: StandingRow[];
        try {
            rows = await keysetRows<StandingRow>((cursor) => {
                let q = supabase.from('intel_standings').select('subject_id, override_word, decay_words, decay_at, computed_at').eq('organization_id', org);
                if (cursor !== null) q = q.gt('subject_id', cursor);
                return q.order('subject_id', { ascending: true }).limit(KEYSET_PAGE);
            }, (r) => r.subject_id);
        } catch (e) {
            result.failed = true;
            log.warn('intel nightly: the assessment rows could not be read', { organizationId: org, kind: e instanceof Error ? e.name : typeof e });
            continue;
        }
        const due = rows.filter((r) => passedSteps({ override: r.override_word, decayWords: r.decay_words ?? [], decayAt: r.decay_at ?? [], computedAt: r.computed_at }, nowIso).length > 0);
        for (const r of due) {
            if (Date.now() >= deadlineMs) { result.deferred = true; return; }
            const out = await recomputeSubject(org, r.subject_id, { cause: 'recompute' });
            if (out.status === 'written') result.decayed += 1;
            else result.failed = true;
        }
    }
}

/** Flag the open advisories of ours whose review is due, and owe each to the officers who clear it (claim-first). */
async function flagReviews(orgs: readonly string[], nowIso: string, lines: Lines, result: IntelSweepResult): Promise<void> {
    type AdvisoryRow = {
        id: string; organization_id: string; subject_id: string | null; severity: IntelAdvisorySeverity | null; status: string;
        closed_at: string | null; classification_level: number; warrant_limiting_markers: Array<{ marker_id: number }> | null;
    };
    for (const chunk of chunksOf(orgs)) {
        let rows: AdvisoryRow[];
        try {
            rows = await keysetRows<AdvisoryRow>((cursor) => {
                let q = supabase.from('warrants')
                    .select('id, organization_id, subject_id, severity, status, closed_at, classification_level, warrant_limiting_markers(marker_id)')
                    .in('organization_id', [...chunk]).is('source_feed_id', null).is('closed_at', null).is('review_flagged_at', null).lte('review_due_at', nowIso);
                if (cursor !== null) q = q.gt('id', cursor);
                return q.order('id', { ascending: true }).limit(KEYSET_PAGE);
            }, (r) => r.id, INTEL_SWEEP_BATCH);
        } catch (e) {
            result.failed = true;
            log.warn('intel nightly: due reviews could not be read', { kind: e instanceof Error ? e.name : typeof e });
            continue;
        }
        const open = rows.filter((a) => isAdvisoryOpen({
            closedAt: a.closed_at, severity: a.severity, status: a.status, level: a.classification_level ?? 0, caveated: (a.warrant_limiting_markers ?? []).length > 0,
        }));
        const byId = new Map(open.map((a) => [a.id, a]));
        for (const idChunk of chunksOf(open.map((a) => a.id))) {
            const { data: won, error } = await supabase.from('warrants').update({ review_flagged_at: nowIso })
                .in('id', [...idChunk]).in('organization_id', [...chunk]).is('review_flagged_at', null).is('closed_at', null).is('source_feed_id', null)
                // The level and caveats the audience is judged on are the CLAIM's (its RETURNING), never the earlier
                // read's: an amend that raised either in between would otherwise tell an officer who no longer clears it.
                .lte('review_due_at', nowIso).select('id, organization_id, classification_level, warrant_limiting_markers(marker_id)');
            if (error) { result.failed = true; log.warn('intel nightly: a review claim failed', { code: error.code }); continue; }
            type Claimed = { id: string; organization_id: string; classification_level: number | null; warrant_limiting_markers: Array<{ marker_id: number }> | null };
            for (const w of (won ?? []) as unknown as Claimed[]) {
                const a = byId.get(w.id);
                if (!a) continue;
                result.reviewsFlagged += 1;
                lines.add(w.organization_id, 'warrants', 'flagged');
                const told = await noticeAdvisoryReviewDue(w.organization_id, {
                    advisoryId: w.id, subjectId: a.subject_id, level: w.classification_level ?? 0, markers: (w.warrant_limiting_markers ?? []).map((m) => m.marker_id),
                });
                result.told += told;
                if (told > 0) lines.add(w.organization_id, 'warrants', 'told', told);
                else lines.add(w.organization_id, 'warrants', 'told_nobody');
            }
        }
    }
}

/** PURE: does this running bulletin need a window (the plan's rule)? A renewed one never does; an ended one is the tick's. */
export function bulletinNeedsWindow(
    b: { duration_minutes: number; expires_at: string; created_at: string; renewals: number; last_renewed_at: string | null },
    nowMs: number,
): boolean {
    if (b.duration_minutes === 0) return true;
    if (Date.parse(b.expires_at) <= nowMs) return false;
    return b.renewals === 0 && b.last_renewed_at === null && Date.parse(b.expires_at) - Date.parse(b.created_at) > BULLETIN_OVERLONG_MS;
}

type SourcedBulletin = {
    organization_id: string; source_organization_id: string | null; source_feed_id: string | null; created_by_id: number | null; source_organization_name: string | null;
};

/**
 * Leave out a blocked source's bulletins: the Bulletins page hides them (bulletinsBlockedTree), so owed work on one could
 * never be done, nor deleted. An org whose blocked sources cannot be read flags nothing (fail closed).
 */
async function withoutBlockedSources<T extends SourcedBulletin>(rows: readonly T[], result: IntelSweepResult): Promise<T[]> {
    const out: T[] = [];
    for (const org of [...new Set(rows.map((r) => r.organization_id))]) {
        let judge: (r: T) => boolean;
        try {
            const blocked = await readBlockedSources(org);
            const labels = await readBlockedFeedLabels(org, blocked);
            judge = (r) => bulletinFromBlockedSource(blocked, labels, r);
        } catch (e) {
            result.failed = true;
            log.warn('intel nightly: blocked sources could not be read', { organizationId: org, kind: e instanceof Error ? e.name : typeof e });
            continue;
        }
        for (const r of rows) if (r.organization_id === org && !judge(r)) out.push(r);
    }
    return out;
}

/** Flag the bulletins that need a window, and owe each to the verifiers who clear it (claim-first). */
async function flagBulletins(orgs: readonly string[], nowMs: number, nowIso: string, lines: Lines, result: IntelSweepResult): Promise<void> {
    type BulletinRow = SourcedBulletin & {
        id: string; classification_level: number; duration_minutes: number; expires_at: string; created_at: string;
        renewals: number; last_renewed_at: string | null; intel_bulletin_limiting_markers: Array<{ marker_id: number }> | null;
    };
    for (const chunk of chunksOf(orgs)) {
        let rows: BulletinRow[];
        try {
            rows = await keysetRows<BulletinRow>((cursor) => {
                let q = supabase.from('intel_bulletins')
                    .select('id, organization_id, classification_level, duration_minutes, expires_at, created_at, renewals, last_renewed_at, source_organization_id, source_feed_id, created_by_id, source_organization_name, intel_bulletin_limiting_markers(marker_id)')
                    .in('organization_id', [...chunk]).is('filed_at', null).is('indefinite_flagged_at', null).is('source_organization_id', null);
                if (cursor !== null) q = q.gt('id', cursor);
                return q.order('id', { ascending: true }).limit(KEYSET_PAGE);
            }, (r) => r.id);
        } catch (e) {
            result.failed = true;
            log.warn('intel nightly: running bulletins could not be read', { kind: e instanceof Error ? e.name : typeof e });
            continue;
        }
        const due = (await withoutBlockedSources(rows.filter((b) => bulletinNeedsWindow(b, nowMs)), result)).slice(0, INTEL_SWEEP_BATCH);
        const byId = new Map(due.map((b) => [b.id, b]));
        for (const idChunk of chunksOf(due.map((b) => b.id))) {
            // The claim holds the rule's own columns (bulletinNeedsWindow): one renewed since the read (its count moved, its
            // window set) is never flagged, or its owed work would stay open on a bulletin nobody owes anything for.
            const { data: won, error } = await supabase.from('intel_bulletins').update({ indefinite_flagged_at: nowIso })
                .in('id', [...idChunk]).in('organization_id', [...chunk]).is('indefinite_flagged_at', null).is('filed_at', null).is('source_organization_id', null)
                .or('duration_minutes.eq.0,and(renewals.eq.0,last_renewed_at.is.null)')
                .select('id, organization_id');
            if (error) { result.failed = true; log.warn('intel nightly: a bulletin claim failed', { code: error.code }); continue; }
            for (const w of (won ?? []) as Array<{ id: string; organization_id: string }>) {
                const b = byId.get(w.id);
                if (!b) continue;
                result.bulletinsFlagged += 1;
                lines.add(w.organization_id, 'intel_bulletins', 'flagged');
                const told = await noticeBulletinFlagged(w.organization_id, {
                    bulletinId: w.id, level: b.classification_level ?? 0, markers: (b.intel_bulletin_limiting_markers ?? []).map((m) => m.marker_id),
                    fromAnotherOrg: bulletinFromAnotherOrg(b),
                });
                result.told += told;
                if (told > 0) lines.add(w.organization_id, 'intel_bulletins', 'told', told);
                else lines.add(w.organization_id, 'intel_bulletins', 'told_nobody');
            }
        }
    }
}

/** Close the collection tasks past their window (claim-first). A standing task with no end never closes. */
async function closeTasks(orgs: readonly string[], nowIso: string, lines: Lines, result: IntelSweepResult): Promise<void> {
    for (const chunk of chunksOf(orgs)) {
        const { data, error } = await supabase.from('intel_collection_tasks').select('id')
            .in('organization_id', [...chunk]).is('closed_at', null).not('window_ends_at', 'is', null).lte('window_ends_at', nowIso)
            .order('window_ends_at', { ascending: true }).order('id', { ascending: true }).limit(INTEL_SWEEP_BATCH);
        if (error) { result.failed = true; log.warn('intel nightly: tasks past their window could not be read', { code: error.code }); continue; }
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        for (const idChunk of chunksOf(ids)) {
            const { data: won, error: claimErr } = await supabase.from('intel_collection_tasks')
                .update({ closed_at: nowIso, closed_by: null, closed_reason: 'expired' })
                .in('id', [...idChunk]).in('organization_id', [...chunk]).is('closed_at', null).lte('window_ends_at', nowIso).select('id, organization_id');
            if (claimErr) { result.failed = true; log.warn('intel nightly: a task claim failed', { code: claimErr.code }); continue; }
            for (const t of (won ?? []) as Array<{ id: string; organization_id: string }>) {
                result.tasksClosed += 1;
                lines.add(t.organization_id, 'intel_collection_tasks', 'lapsed');
            }
        }
    }
}

// ── Source agreement and drift ─────────────────────────────────

/** Agreement is measured over 90 days, needs 10 overlapping subjects, and a source under 50% drifts one tier. */
export const AGREEMENT_WINDOW_DAYS = 90;
export const AGREEMENT_MIN_OVERLAP = 10;
export const DRIFT_BELOW_RATE = 0.5;
const AGREEMENT_WINDOW_MS = AGREEMENT_WINDOW_DAYS * 86_400_000;

/**
 * PURE: one source's agreement with us. `ours` are the subjects our own accepted records name in the window; `theirs` the
 * source's records in the window our officers decided (accepted or rejected). A subject overlaps when both name it; on it
 * the source AGREES when our officers accepted at least as many of its records there as they rejected (a feed brings
 * records, not the partner's own assessment, so what we can measure it against is what our officers confirmed of it on
 * subjects we know first-hand). The rate only from AGREEMENT_MIN_OVERLAP subjects up ("Not enough overlap" below it, with
 * the overlap still written): null then, never a guess.
 */
export function measureAgreement(ours: ReadonlySet<string>, theirs: ReadonlyArray<{ subjectId: string; accepted: boolean }>): { overlap: number; agreed: number; rate: number | null } {
    const per = new Map<string, { accepted: number; rejected: number }>();
    for (const r of theirs) {
        if (!ours.has(r.subjectId)) continue;
        const t = per.get(r.subjectId) ?? { accepted: 0, rejected: 0 };
        if (r.accepted) t.accepted += 1; else t.rejected += 1;
        per.set(r.subjectId, t);
    }
    const overlap = per.size;
    const agreed = [...per.values()].filter((t) => t.accepted >= t.rejected).length;
    return { overlap, agreed, rate: overlap >= AGREEMENT_MIN_OVERLAP ? Math.round((agreed / overlap) * 10_000) / 10_000 : null };
}

/** PURE: the tier a drift lowers a source to: one step, never below Review, never from Review or Blocked (null: none). */
export function driftedTier(tier: IntelSourceTier): IntelSourceTier | null {
    return tier === 'trusted' ? 'accepted' : tier === 'accepted' ? 'review' : null;
}

const TIER_WORD: Readonly<Record<IntelSourceTier, string>> = Object.freeze({ trusted: 'Trusted', accepted: 'Accepted', review: 'Review', blocked: 'Blocked' });

type TierRow = { id: string; partner_organization_id: string | null; feed_id: string | null; tier: IntelSourceTier; set_at: string; drifted_at: string | null };
type TheirRecord = { id: string; subject_id: string; source_feed_id: string | null; source_organization_id: string | null; review_state: string };

/** Records seen in the window (one `.or()`): their own time, or their filing time when they carry none (the Index's seen time). */
const inWindow = (since: string): string => `occurred_at.gte.${quotedInstant(since)},and(occurred_at.is.null,created_at.gte.${quotedInstant(since)})`;

/**
 * Measure every non-blocked source of one org, write its agreement, and lower the tier of one that keeps disagreeing
 * (claim-first: the tier, no drift and no tier set by hand in the last 90 days, are the claim's own conditions, so a second
 * run, or a replica, lowers nothing again and tells nobody, and a tier an officer set starts a fresh window of evidence:
 * the window they overruled never lowers it again). Strict reads: a failed or uncut read measures nothing for the org.
 */
async function measureOrgSources(org: string, nowMs: number, nowIso: string, lines: Lines, result: IntelSweepResult): Promise<void> {
    const { data: tierData, error: tierErr } = await supabase.from('intel_source_tiers').select('id, partner_organization_id, feed_id, tier, set_at, drifted_at')
        .eq('organization_id', org).neq('tier', 'blocked').order('id', { ascending: true }).limit(1000);
    if (tierErr) throw tierErr;
    const tiers = (tierData ?? []) as TierRow[];
    if (tiers.length >= 1000) throw new Error('intel nightly: more source tiers than one read holds');
    if (tiers.length === 0) return;
    const { data: feedData, error: feedErr } = await supabase.from('trusted_intel_feeds').select('id, partner_organization_id')
        .eq('organization_id', org).order('id', { ascending: true }).limit(1000);
    if (feedErr) throw feedErr;
    const feeds = (feedData ?? []) as Array<{ id: string; partner_organization_id: string | null }>;
    if (feeds.length >= 1000) throw new Error('intel nightly: more feeds than one read holds');

    const since = new Date(nowMs - AGREEMENT_WINDOW_MS).toISOString();
    // Our own: a member's (never a partner's) accepted records, decision records never. Neither side counts the release-day
    // carry (024 section 11 marked every report on file accepted with no officer): only what an officer decided in v16 is
    // evidence.
    const ours = new Set((await keysetRows<{ id: string; subject_id: string }>((cursor) => {
        let q = supabase.from('intel_reports').select('id, subject_id').eq('organization_id', org).neq('origin', 'ext').not('created_by_id', 'is', null)
            .eq('review_state', 'accepted').is('carried_threat', null).neq('record_kind', 'decision').not('subject_id', 'is', null).or(inWindow(since));
        if (cursor !== null) q = q.gt('id', cursor);
        return q.order('id', { ascending: true }).limit(KEYSET_PAGE);
    }, (r) => r.id)).map((r) => r.subject_id));
    // Theirs: every partner record our officers decided in the window.
    const theirs = await keysetRows<TheirRecord>((cursor) => {
        let q = supabase.from('intel_reports').select('id, subject_id, source_feed_id, source_organization_id, review_state').eq('organization_id', org)
            .eq('origin', 'ext').in('review_state', ['accepted', 'rejected']).is('carried_threat', null).neq('record_kind', 'decision').not('subject_id', 'is', null).or(inWindow(since));
        if (cursor !== null) q = q.gt('id', cursor);
        return q.order('id', { ascending: true }).limit(KEYSET_PAGE);
    }, (r) => r.id);

    const driftCutoff = new Date(nowMs - AGREEMENT_WINDOW_MS).toISOString();
    for (const t of tiers) {
        const feedIds = t.partner_organization_id
            ? feeds.filter((f) => f.partner_organization_id === t.partner_organization_id).map((f) => f.id)
            : t.feed_id ? [t.feed_id] : [];
        const mine = theirs.filter((r) => (t.partner_organization_id !== null && r.source_organization_id === t.partner_organization_id)
            || (r.source_feed_id !== null && feedIds.includes(r.source_feed_id)));
        const m = measureAgreement(ours, mine.map((r) => ({ subjectId: r.subject_id, accepted: r.review_state === 'accepted' })));
        // Every measured night writes its overlap and time, the rate only from AGREEMENT_MIN_OVERLAP: a source never measured
        // (agreement_at NULL) reads apart from one measured with too few shared subjects.
        const measured = { agreement_rate: m.rate, agreement_overlap: m.overlap, agreement_at: nowIso };
        const next = driftedTier(t.tier);
        const settled = (iso: string | null) => iso === null || Date.parse(iso) < nowMs - AGREEMENT_WINDOW_MS;
        const drifts = m.rate !== null && m.rate < DRIFT_BELOW_RATE && next !== null && settled(t.drifted_at) && settled(t.set_at);
        if (drifts && next !== null) {
            const reason = `Lowered from ${TIER_WORD[t.tier]}: agreed with what we confirmed on ${m.agreed} of ${m.overlap} shared subjects in ${AGREEMENT_WINDOW_DAYS} days.`;
            const { data: won, error: claimErr } = await supabase.from('intel_source_tiers')
                .update({ ...measured, tier: next, drift_reason: reason, drifted_at: nowIso })
                .eq('id', t.id).eq('organization_id', org).eq('tier', t.tier).lt('set_at', driftCutoff)
                .or(`drifted_at.is.null,drifted_at.lt.${quotedInstant(driftCutoff)}`)
                .select('id');
            if (claimErr) { result.failed = true; lines.add(org, 'intel_source_tiers', 'failed'); continue; }
            if ((won ?? []).length === 1) {
                result.sourcesMeasured += 1;
                result.sourcesDrifted += 1;
                lines.add(org, 'intel_source_tiers', 'counted');
                lines.add(org, 'intel_source_tiers', 'advanced');
                await markSourceSubjectsStale(org, { partnerId: t.partner_organization_id, feedIds });
                const told = await noticeSourceDrifted(org);
                result.told += told;
                if (told > 0) lines.add(org, 'intel_source_tiers', 'told', told);
                else lines.add(org, 'intel_source_tiers', 'told_nobody');
                continue;
            }
            // Lost the claim (another run lowered it, or the tier moved by hand meanwhile): the measure alone, below.
        }
        const { error: writeErr } = await supabase.from('intel_source_tiers').update(measured).eq('id', t.id).eq('organization_id', org);
        if (writeErr) { result.failed = true; lines.add(org, 'intel_source_tiers', 'failed'); continue; }
        result.sourcesMeasured += 1;
        lines.add(org, 'intel_source_tiers', 'counted');
    }
}

/** Measure each eligible org's sources and drift the ones that keep disagreeing (see measureOrgSources). */
async function measureSources(orgs: readonly string[], nowMs: number, nowIso: string, deadlineMs: number, lines: Lines, result: IntelSweepResult): Promise<void> {
    for (const org of orgs) {
        if (Date.now() >= deadlineMs) { result.deferred = true; return; }
        try {
            await measureOrgSources(org, nowMs, nowIso, lines, result);
        } catch (e) {
            result.failed = true;
            lines.add(org, 'intel_source_tiers', 'failed');
            log.warn('intel nightly: sources could not be measured', { organizationId: org, kind: e instanceof Error ? e.name : typeof e });
        }
    }
}

/** The intel_nightly cron body (see the file comment). Never throws. */
export async function runIntelNightly(nowMs: number = Date.now(), opts: { deadlineMs?: number } = {}): Promise<IntelSweepResult> {
    const result = emptyResult();
    const nowIso = new Date(nowMs).toISOString();
    const deadlineMs = opts.deadlineMs ?? Date.now() + CRON_JOBS.intel_nightly.holdSeconds * 1000 - DEADLINE_MARGIN_MS;
    const lines = new Lines('intel_nightly');
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('intel', nowMs);
    } catch (e) {
        log.warn('intel nightly: the eligible orgs could not be read; nothing advanced', { kind: e instanceof Error ? e.name : typeof e });
        return { ...result, failed: true };
    }
    result.orgs = orgs.length;
    if (orgs.length === 0) return result;
    // The owed work and the task window first (cheap, and owed), then the recomputes, which the deadline may cut short.
    try { await flagReviews(orgs, nowIso, lines, result); } catch (e) { result.failed = true; log.warn('intel nightly: reviews threw', { kind: e instanceof Error ? e.name : typeof e }); }
    try { await flagBulletins(orgs, nowMs, nowIso, lines, result); } catch (e) { result.failed = true; log.warn('intel nightly: bulletins threw', { kind: e instanceof Error ? e.name : typeof e }); }
    try { await closeTasks(orgs, nowIso, lines, result); } catch (e) { result.failed = true; log.warn('intel nightly: tasks threw', { kind: e instanceof Error ? e.name : typeof e }); }
    try { await measureSources(orgs, nowMs, nowIso, deadlineMs, lines, result); } catch (e) { result.failed = true; log.warn('intel nightly: the source measure threw', { kind: e instanceof Error ? e.name : typeof e }); }
    try { await refreshDecayed(orgs, nowIso, deadlineMs, result); } catch (e) { result.failed = true; log.warn('intel nightly: decay threw', { kind: e instanceof Error ? e.name : typeof e }); }
    try { await recordSweepActions(lines.entries()); } catch { result.failed = true; }
    return result;
}
