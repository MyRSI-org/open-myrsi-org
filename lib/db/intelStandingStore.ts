/**
 * Intelligence: the standing STORE. Every write that can move a subject's word recomputes it here, through
 * lib/intelStanding.ts computeStanding (the ONE place the arithmetic lives), and writes the ONE intel_standings row.
 *
 * THE COMPARE-AND-SET. A recompute reads the subject's `standing_rev`, reads every fact, computes, then claims the next rev
 * with a conditional UPDATE (`... WHERE standing_rev = <read>`). A writer that lost the race (another recompute moved the
 * rev in between: its facts may be older) reads everything again, three tries in all; after the third it marks the subject
 * stale (`stale_at`) for the tick and returns `stale`, never a word computed on facts it could not vouch for. The winner
 * writes the row only over an OLDER rev, a compare-and-set on the exact rev it replaces, so a slow writer never puts an
 * older answer over a newer one; a missing row is inserted. A changed word leaves one intel_standing_changes line, gated by
 * what caused it (the caller's draws), whose `from` is the word of the row this write REPLACED (never a word read before
 * the claim: two writers would both log from the same word). A row a newer rev already replaced was never shown, so it logs
 * nothing. Before that line, every step the replaced row's own path took after it was written (decay nobody wrote down:
 * lib/intelStanding.ts passedSteps) leaves one `decay` line, dated by its step and gated by the replaced row's union; only
 * the writer that replaced the row has them, so a step is logged once.
 *
 * THE STALE MARK. A mark (`stale_at`) is stamped afresh every time something the facts depend on moves outside a recompute
 * (a source's tier), so a recompute clears only the mark it READ, by its exact value: a mark that landed after the facts
 * were read survives for the tick (a claim never erases a mark it did not see).
 *
 * THE FACTS, each read exactly (past PostgREST's 1,000-row cap) and org-scoped:
 *   - records: every intel_reports row on the subject with its markers; a partner's carries its source key and tier;
 *   - advisories: every warrants row on the subject; open by lib/intelVocab.ts isAdvisoryOpen (the ONE open rule: it reads
 *     warrants.status, so v16's writers keep status Active while open and Cancelled once closed), closedAt = closed_at, or
 *     updated_at when v15 closed it without one (StandingAdvisoryInput's documented mapping); own = no source feed;
 *   - commercial: requests in Success whose client is this handle, matched by the database's own case-insensitive
 *     comparison (ILIKE on an escaped literal), the newest one's closing time.
 *   - the override and the org's decay floor.
 *
 * Decay, overrides and recomputes notify nobody. The realtime signal is id-only (intelCommon broadcastSubject).
 */

import { supabase } from './common.js';
import { readExactly } from './exactReads.js';
import { computeStanding, wordAt, passedSteps, type StandingRecordInput, type StandingAdvisoryInput, type IntelStandingRow } from '../intelStanding.js';
import {
    isAdvisoryOpen, advisorySeverityOf, INTEL_WORDS,
    type IntelChangeCause, type IntelWord, type IntelAdvisorySeverity, type IntelRecordKind, type IntelReviewState,
    type IntelRecordOrigin, type IntelCarriedThreat, type IntelSureness,
} from '../intelVocab.js';
import { escapeLikePattern } from '../pgrest.js';
import { readSourceTiers, sourceOf, broadcastSubject, log } from './intelCommon.js';

/** A subject's records and advisories, at most this many each (a subject past it is marked stale, never half-counted). */
const SUBJECT_FACT_CAP = 20_000;
/** Compare-and-set tries before the subject is left stale for the tick. */
export const RECOMPUTE_TRIES = 3;

/** What a change was caused by, for its change-log line's gate (the level and caveats of what caused it). */
export interface RecomputeCause {
    readonly cause: IntelChangeCause;
    readonly by?: number | null;
    /** The level and caveats of what caused it. Absent: the new row's own union (the widest gate). */
    readonly draws?: { readonly maxLevel: number; readonly markers: readonly number[] };
}

export type RecomputeResult =
    | { readonly status: 'written'; readonly rev: number; readonly word: IntelWord; readonly changed: boolean }
    | { readonly status: 'stale' };

export interface SubjectFacts {
    readonly rev: number;
    /** The subject's stale mark as the facts read it (null: none). A recompute clears exactly this mark, never a newer one. */
    readonly staleAt: string | null;
    readonly kind: string;
    readonly handle: string;
    readonly input: Parameters<typeof computeStanding>[0];
    /** intel_reports.id of each entry of input.records, in the same order (the preview changes one record). */
    readonly recordIds: readonly string[];
}

type MarkerEmbed = { marker_id: number }[] | null;

interface RecordRow {
    id: string;
    record_kind: IntelRecordKind;
    review_state: IntelReviewState;
    origin: IntelRecordOrigin;
    weightless: boolean;
    carried_threat: IntelCarriedThreat | null;
    sureness: IntelSureness | null;
    created_by_id: number | null;
    source_feed_id: string | null;
    source_organization_id: string | null;
    classification_level: number | null;
    platform_location_id: number | null;
    occurred_at: string | null;
    created_at: string;
    accepted_at: string | null;
    intel_report_limiting_markers: MarkerEmbed;
}

interface AdvisoryRow {
    id: string;
    severity: IntelAdvisorySeverity | null;
    action: string;
    status: string;
    closed_at: string | null;
    updated_at: string | null;
    created_at: string;
    classification_level: number | null;
    source_feed_id: string | null;
    warrant_limiting_markers: MarkerEmbed;
}

const RECORD_COLS = 'id, record_kind, review_state, origin, weightless, carried_threat, sureness, created_by_id, source_feed_id, source_organization_id, classification_level, platform_location_id, occurred_at, created_at, accepted_at, intel_report_limiting_markers(marker_id)';
const ADVISORY_COLS = 'id, severity, action, status, closed_at, updated_at, created_at, classification_level, source_feed_id, warrant_limiting_markers(marker_id)';

const markersOf = (m: MarkerEmbed): number[] => [...new Set((m ?? []).map((x) => x.marker_id))].sort((a, b) => a - b);

/**
 * The positive half's facts: a person's clean jobs (Success only) and the newest one's close. Two legs that never
 * overlap: requests of a member whose handle this is (users.rsi_handle), and requests filed under this handle with no
 * account behind them. Matched by the database's own case-insensitive comparison on an escaped literal (ILIKE); no key is
 * computed here. Exact counts; a failed read throws.
 */
async function readCommercial(organizationId: string, kind: string, handle: string): Promise<{ cleanJobs: number; lastCleanJobAt: string | null }> {
    if (kind !== 'person') return { cleanJobs: 0, lastCleanJobAt: null };
    const pattern = escapeLikePattern(handle);
    const clients = await supabase.from('users').select('id').eq('organization_id', organizationId).ilike('rsi_handle', pattern).limit(50);
    if (clients.error) throw clients.error;
    const ids = ((clients.data ?? []) as Array<{ id: number }>).map((r) => r.id);
    let cleanJobs = 0;
    let last: string | null = null;
    const take = (rows: Array<{ closed_at: string | null; created_at: string }> | null): void => {
        const top = rows?.[0];
        const t = top ? (top.closed_at ?? top.created_at) : null;
        if (t && (last === null || Date.parse(t) > Date.parse(last))) last = t;
    };
    if (ids.length > 0) {
        const count = await supabase.from('service_requests').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('status', 'Success').in('client_id', ids);
        if (count.error) throw count.error;
        cleanJobs += count.count ?? 0;
        if ((count.count ?? 0) > 0) {
            const newest = await supabase.from('service_requests').select('closed_at, created_at')
                .eq('organization_id', organizationId).eq('status', 'Success').in('client_id', ids)
                .order('closed_at', { ascending: false, nullsFirst: false }).limit(1);
            if (newest.error) throw newest.error;
            take(newest.data as Array<{ closed_at: string | null; created_at: string }> | null);
        }
    }
    const loose = await supabase.from('service_requests').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('status', 'Success').is('client_id', null).ilike('unregistered_client_rsi_handle', pattern);
    if (loose.error) throw loose.error;
    cleanJobs += loose.count ?? 0;
    if ((loose.count ?? 0) > 0) {
        const newest = await supabase.from('service_requests').select('closed_at, created_at')
            .eq('organization_id', organizationId).eq('status', 'Success').is('client_id', null).ilike('unregistered_client_rsi_handle', pattern)
            .order('closed_at', { ascending: false, nullsFirst: false }).limit(1);
        if (newest.error) throw newest.error;
        take(newest.data as Array<{ closed_at: string | null; created_at: string }> | null);
    }
    return { cleanJobs, lastCleanJobAt: last };
}

/** Every fact the engine needs for one subject, read now. Throws on any failed or over-cap read. */
async function readFacts(organizationId: string, subjectId: string, now: string): Promise<SubjectFacts | null> {
    const subject = await supabase.from('intel_subjects')
        .select('id, kind, handle, standing_rev, stale_at, override_word, override_level')
        .eq('id', subjectId).eq('organization_id', organizationId).maybeSingle();
    if (subject.error) throw subject.error;
    if (!subject.data) return null;
    const s = subject.data as { id: string; kind: string; handle: string; standing_rev: number; stale_at: string | null; override_word: string | null; override_level: number | null };

    const [records, advisories, tiers, clock, commercial] = await Promise.all([
        readExactly<RecordRow>("a subject's records", SUBJECT_FACT_CAP,
            () => supabase.from('intel_reports').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('subject_id', subjectId),
            (from, to) => supabase.from('intel_reports').select(RECORD_COLS).eq('organization_id', organizationId).eq('subject_id', subjectId)
                .order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{ data: RecordRow[] | null; error: unknown }>),
        readExactly<AdvisoryRow>("a subject's advisories", SUBJECT_FACT_CAP,
            () => supabase.from('warrants').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('subject_id', subjectId),
            (from, to) => supabase.from('warrants').select(ADVISORY_COLS).eq('organization_id', organizationId).eq('subject_id', subjectId)
                .order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{ data: AdvisoryRow[] | null; error: unknown }>),
        readSourceTiers(organizationId),
        supabase.from('intel_clock').select('decay_floor').eq('organization_id', organizationId).maybeSingle(),
        readCommercial(organizationId, s.kind, s.handle),
    ]);
    if (clock.error) throw clock.error;

    const recordInputs: StandingRecordInput[] = records.map((r) => {
        const src = r.origin === 'ext' ? sourceOf(tiers, { sourceOrganizationId: r.source_organization_id, sourceFeedId: r.source_feed_id }) : { key: null, tier: null };
        return {
            kind: r.record_kind,
            state: r.review_state,
            origin: r.origin,
            weightless: r.weightless,
            carriedThreat: r.carried_threat,
            sureness: r.sureness,
            reporterId: r.origin === 'ext' ? null : r.created_by_id,
            sourceKey: src.key,
            sourceTier: src.tier,
            level: r.classification_level ?? 0,
            markers: markersOf(r.intel_report_limiting_markers),
            placeKey: r.platform_location_id,
            occurredAt: r.occurred_at,
            createdAt: r.created_at,
            acceptedAt: r.accepted_at,
        };
    });
    const advisoryInputs: StandingAdvisoryInput[] = advisories.map((a) => {
        const markers = markersOf(a.warrant_limiting_markers);
        const severity = advisorySeverityOf({ severity: a.severity, action: a.action });
        const open = isAdvisoryOpen({ closedAt: a.closed_at, severity: a.severity, status: a.status, level: a.classification_level ?? 0, caveated: markers.length > 0 });
        const src = a.source_feed_id ? sourceOf(tiers, { sourceOrganizationId: null, sourceFeedId: a.source_feed_id }) : { key: null, tier: null };
        return {
            severity,
            own: !a.source_feed_id,
            sourceKey: src.key,
            sourceTier: src.tier,
            level: a.classification_level ?? 0,
            markers,
            openedAt: a.created_at,
            open,
            // StandingAdvisoryInput: null while open, else closed_at, or updated_at when v15 closed it without one.
            closedAt: open ? null : (a.closed_at ?? a.updated_at ?? null),
        };
    });
    const overrideWord = s.override_word && (INTEL_WORDS as readonly string[]).includes(s.override_word) ? s.override_word as IntelWord : null;
    return {
        rev: Number(s.standing_rev) || 0,
        staleAt: s.stale_at ?? null,
        recordIds: records.map((r) => r.id),
        kind: s.kind,
        handle: s.handle,
        input: {
            now,
            decayFloor: (clock.data as { decay_floor: string } | null)?.decay_floor ?? null,
            records: recordInputs,
            advisories: advisoryInputs,
            commercial,
            override: overrideWord ? { word: overrideWord, level: s.override_level ?? 0 } : null,
        },
    };
}

/** The intel_standings row for a computed answer. */
function rowFor(organizationId: string, subjectId: string, row: IntelStandingRow, rev: number, now: string) {
    return {
        subject_id: subjectId,
        organization_id: organizationId,
        score: row.score,
        decay_words: [...row.decayWords],
        decay_at: [...row.decayAt],
        override_word: row.override,
        confidence: row.confidence,
        reporters: row.reporters,
        lines: row.lines as unknown as never,
        max_level: row.maxLevel,
        markers: [...row.markers],
        clock_at: row.clockAt,
        held: row.held,
        rev,
        computed_at: now,
    };
}

/** How many times the row write re-reads a row another writer moved under it before it gives the subject to the tick. */
const ROW_WRITE_TRIES = 5;

/**
 * Write the row only over an OLDER rev (or as the first row), as a compare-and-set on the exact rev it replaces, and answer
 * the word of the row it replaced (the change log's `from`). A newer writer's row is never replaced, and a write that finds
 * one wrote nothing (`wrote: false`: its answer was never shown, so it logs nothing).
 */
interface ReplacedRow {
    /** The word the replaced row showed at now (the change log's `from`). */
    readonly before: IntelWord | null;
    /** The steps its own path took after it was written and before now: decay nobody wrote down (passedSteps). */
    readonly steps: ReadonlyArray<{ from: IntelWord; to: IntelWord; at: string }>;
    /** The replaced row's union: what a decay line of its draws on. */
    readonly union: { maxLevel: number; markers: number[] };
}
const NOTHING_REPLACED: ReplacedRow = { before: null, steps: [], union: { maxLevel: 0, markers: [] } };

async function writeRow(organizationId: string, subjectId: string, row: ReturnType<typeof rowFor>, now: string): Promise<{ wrote: boolean } & ReplacedRow> {
    for (let attempt = 0; attempt < ROW_WRITE_TRIES; attempt++) {
        const current = await supabase.from('intel_standings').select('rev, override_word, decay_words, decay_at, computed_at, max_level, markers')
            .eq('subject_id', subjectId).eq('organization_id', organizationId).maybeSingle();
        if (current.error) throw current.error;
        const c = current.data as {
            rev: number; override_word: IntelWord | null; decay_words: IntelWord[]; decay_at: string[];
            computed_at: string | null; max_level: number | null; markers: number[] | null;
        } | null;
        if (!c) {
            const inserted = await supabase.from('intel_standings').upsert(row, { onConflict: 'subject_id', ignoreDuplicates: true }).select('subject_id');
            if (inserted.error) throw inserted.error;
            if ((inserted.data ?? []).length > 0) return { wrote: true, ...NOTHING_REPLACED };
            continue; // another writer's first row landed between the two: judge it
        }
        if ((Number(c.rev) || 0) >= row.rev) return { wrote: false, ...NOTHING_REPLACED };
        const updated = await supabase.from('intel_standings').update(row)
            .eq('subject_id', subjectId).eq('organization_id', organizationId).eq('rev', c.rev).select('subject_id');
        if (updated.error) throw updated.error;
        if ((updated.data ?? []).length > 0) {
            const path = { override: c.override_word ?? null, decayWords: c.decay_words ?? [], decayAt: c.decay_at ?? [], computedAt: c.computed_at ?? null };
            return {
                wrote: true,
                before: c.override_word ?? wordAt(path, now),
                steps: passedSteps(path, now),
                union: { maxLevel: Math.max(0, Math.floor(Number(c.max_level) || 0)), markers: [...new Set(c.markers ?? [])].sort((a, b) => a - b) },
            };
        }
    }
    throw new Error('writeRow: the standing row kept moving');
}

/**
 * Leave the subject for the tick. The mark is stamped afresh even on a subject already marked: a recompute whose facts
 * were read before this moment then clears nothing (it clears only the mark it read, by value), so the subject waits for a
 * recompute that reads after the change.
 */
export async function markSubjectsStale(organizationId: string, subjectIds: readonly string[]): Promise<void> {
    if (!organizationId) throw new Error('markSubjectsStale: organizationId is required');
    const ids = [...new Set(subjectIds)].filter(Boolean);
    for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('intel_subjects').update({ stale_at: new Date().toISOString() })
            .eq('organization_id', organizationId).in('id', ids.slice(i, i + 200));
        if (error) throw error;
    }
}

/** Every subject of this org, marked stale afresh (a change the per-subject read could not bound, e.g. a tier change). */
export async function markOrgStale(organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('markOrgStale: organizationId is required');
    const { error } = await supabase.from('intel_subjects').update({ stale_at: new Date().toISOString() }).eq('organization_id', organizationId);
    if (error) throw error;
}

/** Clear the stale mark this recompute READ (by its exact value); a mark stamped since stays for the tick. Logged, never thrown. */
async function clearReadMark(organizationId: string, subjectId: string, staleAt: string | null): Promise<void> {
    if (staleAt === null) return;
    const { error } = await supabase.from('intel_subjects').update({ stale_at: null })
        .eq('id', subjectId).eq('organization_id', organizationId).eq('stale_at', staleAt);
    if (error) log.warn('intel: a stale mark was not cleared; the tick recomputes it again', { organizationId, subjectId, err: error });
}

/**
 * Recompute one subject's word and write its ONE row (see the header). Never throws for a lost race (stale); a failed
 * read marks the subject stale and rethrows nothing to the caller's mutation, which has already happened: the word is the
 * tick's to fix. Returns what it did.
 */
export async function recomputeSubject(organizationId: string, subjectId: string, cause: RecomputeCause, opts: { now?: () => string } = {}): Promise<RecomputeResult> {
    if (!organizationId) throw new Error('recomputeSubject: organizationId is required');
    const clock = opts.now ?? (() => new Date().toISOString());
    try {
        for (let attempt = 0; attempt < RECOMPUTE_TRIES; attempt++) {
            const now = clock();
            const facts = await readFacts(organizationId, subjectId, now);
            if (!facts) return { status: 'stale' };
            const computed = computeStanding(facts.input);
            const next = facts.rev + 1;
            // The claim moves only the rev: the stale mark is cleared AFTER the row is written, and only the mark these facts
            // read (a mark stamped since, a source's tier moved under them, stays for the tick).
            const claim = await supabase.from('intel_subjects').update({ standing_rev: next })
                .eq('id', subjectId).eq('organization_id', organizationId).eq('standing_rev', facts.rev).select('id');
            if (claim.error) throw claim.error;
            if ((claim.data ?? []).length === 0) continue; // another recompute moved the rev: read again
            const { wrote, before, steps, union } = await writeRow(organizationId, subjectId, rowFor(organizationId, subjectId, computed, next, now), now);
            await clearReadMark(organizationId, subjectId, facts.staleAt);
            // Decay the replaced row took on its own path since it was written is logged first, once: only the writer that
            // replaced the row has its steps, so a racing recompute (or a second replica) never logs one twice. Each line
            // draws on the replaced row's union and is dated by its step.
            if (wrote && steps.length > 0) {
                const { error } = await supabase.from('intel_standing_changes').insert(steps.map((s) => ({
                    organization_id: organizationId,
                    subject_id: subjectId,
                    from_word: s.from,
                    to_word: s.to,
                    cause: 'decay' as const,
                    cause_max_level: union.maxLevel,
                    cause_markers: union.markers,
                    at: s.at,
                    by: null,
                })));
                if (error) log.warn('intel: a decay step was not logged', { organizationId, subjectId, err: error });
            }
            const changed = wrote && before !== computed.word;
            if (changed) {
                const draws = cause.draws ?? { maxLevel: computed.maxLevel, markers: computed.markers };
                const { error } = await supabase.from('intel_standing_changes').insert({
                    organization_id: organizationId,
                    subject_id: subjectId,
                    from_word: before,
                    to_word: computed.word,
                    cause: cause.cause,
                    cause_max_level: Math.max(0, Math.floor(draws.maxLevel) || 0),
                    cause_markers: [...new Set(draws.markers)].sort((a, b) => a - b),
                    at: now,
                    by: cause.by ?? null,
                });
                if (error) log.warn('intel: the change log line was not written', { organizationId, subjectId, err: error });
            }
            broadcastSubject(organizationId, subjectId);
            return { status: 'written', rev: next, word: computed.word, changed };
        }
    } catch (err) {
        log.warn('intel: a recompute failed; the subject waits for the tick', { organizationId, subjectId, err });
    }
    try {
        await markSubjectsStale(organizationId, [subjectId]);
    } catch (err) {
        log.error('intel: a subject could not be marked stale', { organizationId, subjectId, err });
    }
    return { status: 'stale' };
}

/** What the engine would answer for this subject with one record changed (accept's preview). Reads; writes nothing. */
export async function previewSubject(
    organizationId: string,
    subjectId: string,
    change: (input: SubjectFacts['input'], recordIds: readonly string[]) => SubjectFacts['input'],
    now: string = new Date().toISOString(),
): Promise<{ before: IntelStandingRow; after: IntelStandingRow } | null> {
    const facts = await readFacts(organizationId, subjectId, now);
    if (!facts) return null;
    return { before: computeStanding(facts.input), after: computeStanding(change(facts.input, facts.recordIds)) };
}
