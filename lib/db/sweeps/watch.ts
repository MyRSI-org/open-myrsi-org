// The Government clock's watch row: since when the clock has watched an org WITHOUT A BREAK.
//
// "Flag, never advance" needs one fact per org: a window that came due before the clock was
// watching was MISSED — it is flagged for a person, never moved on weeks late. There is no global
// deploy instant; the first tick's `watching_since` IS the org's v16 line, and the same row
// covers an org created between the uplift and the deploy, an import, an outage, a suspension and
// a spell with Government off.
//
//   - the windows job (`government_windows`) is the only writer while it runs. Missing row ⇒ insert
//     { first_watched_at, watching_since, last_tick_at } = now. Paused (`watching_since` NULL) or
//     not touched for longer than GOV_CLOCK_GAP_SECONDS ⇒ `watching_since` = now (a restart: what
//     came due in the gap is flagged). Always `last_tick_at` = now. `first_watched_at` never moves.
//   - the switch (lib/db/system.ts updateGovernmentsConfig) PAUSES it whenever `enabled` changes, so
//     "missed while off" is exact even for an off-spell shorter than the gap.
//   - the org gate (orgGate.ts) PAUSES it for an org it leaves out as suspended or locked, so a
//     suspension or lock shorter than the gap still breaks the line (best-effort).
//   - the terms job (`government_terms`) only READS it: no row, or paused ⇒ that org waits.
//
// Every write is conditional on the `watching_since` the tick read, so a pause that lands between
// the read and the write is never overwritten with the old line (the tick reads again and
// restarts). The bulk touch of idle orgs (touchIdleGovernmentClocks) only continues a line, on the
// same two facts: `last_tick_at` unchanged since the read and `watching_since` still set. A tick that restarts a PAUSED line re-reads the org's switch uncached before it hands
// the org to a slice: a switch-off that landed after the tick listed the org puts the pause back
// and the org is skipped, rather than undone by the tick. NEVER read through safeFetch: a missing
// table must skip the org, not look like "first sight — flag everything" or "nothing was ever
// missed".

import { supabase, governmentEnabledOf } from '../common.js';
import { resolveNotifications } from '../notifications.js';
import { chunksOf } from '../exactReads.js';
import { GOV_CLOCK_GAP_SECONDS } from '../../governmentClock.js';
import { log as baseLog } from '../../log.js';
import type { Tables } from '../rows.js';

const log = baseLog.child({ module: 'db.sweeps.watch' });
const WATCH_COLS = 'organization_id, first_watched_at, watching_since, last_tick_at';
export type WatchRow = Pick<Tables<'government_clock'>, 'organization_id' | 'first_watched_at' | 'watching_since' | 'last_tick_at'>;

/** The watch row could not be read or written. The org is not ticked. */
export class WatchRowUnavailable extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'WatchRowUnavailable';
    }
}

export type WatchTouchPlan = 'insert' | 'restart' | 'continue';

/**
 * PURE: what the windows job does to an org's watch row at `nowMs`. A row whose instants cannot
 * be read is a broken line, and a broken line restarts (flag, never advance).
 */
export function planWatchTouch(row: WatchRow | null, nowMs: number, gapSeconds: number = GOV_CLOCK_GAP_SECONDS): WatchTouchPlan {
    if (row === null) return 'insert';
    if (row.watching_since === null) return 'restart';
    if (!Number.isFinite(Date.parse(row.watching_since))) return 'restart';
    const last = Date.parse(row.last_tick_at);
    if (!Number.isFinite(last) || last < nowMs - gapSeconds * 1000) return 'restart';
    return 'continue';
}

export interface WatchLine {
    /** Since when the clock has watched without a break (ISO). */
    watchingSince: string;
    /** The org's v16 line — the first tick ever (ISO). */
    firstWatchedAt: string;
    /** True when this touch started a new line (first sight, a pause, or a gap). */
    restarted: boolean;
}

/** Attempts before a row that keeps moving under the tick is given up on for this tick. */
const TOUCH_ATTEMPTS = 3;

/**
 * The org's stored Government switch, read uncached (never isGovernmentEnabled: that one is cached
 * for five minutes). Throws WatchRowUnavailable when it cannot be read.
 */
async function governmentSwitchIsOn(organizationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'governmentsConfig')
        .maybeSingle();
    if (error) throw new WatchRowUnavailable('could not re-read the Government switch', { cause: error });
    return governmentEnabledOf((data as { value?: unknown } | null)?.value);
}

/**
 * Put a pause back after this tick restarted a paused line. Unconditional: a needless pause only
 * flags (the next tick restarts it); a pause lost would let the tick advance an org that is off.
 */
async function repause(organizationId: string, nowIso: string): Promise<void> {
    const { error } = await supabase.from('government_clock')
        .update({ watching_since: null, updated_at: nowIso })
        .eq('organization_id', organizationId);
    if (error) throw new WatchRowUnavailable('could not pause the watch row again', { cause: error });
}

/**
 * The windows job's touch for one org, at the tick's one instant. Returns the line the org's
 * slice of the tick is judged against, or null when the org must not be ticked: its line was
 * paused and its switch now reads off (a switch-off that landed after the tick listed the org —
 * the pause is put back). Throws WatchRowUnavailable on any read or write failure; when the switch
 * cannot be re-read the pause is put back first (best-effort) and the org is not ticked.
 *
 * `known` is the row as the runner read it up front this tick (`readGovernmentClocks`; null: it read
 * no row). It stands in for the first attempt's read, so a touch costs one write, not a read and a
 * write. It may be minutes old by the org's turn, so that write is guarded on BOTH instants it was
 * judged on (`watching_since` and `last_tick_at`): if either moved, nothing is written and the row
 * is read afresh, exactly as a touch without it would have found it. An insert from a row read as
 * missing that another replica wrote meanwhile meets the unique key (23505) and reads it too.
 */
export async function touchGovernmentClock(organizationId: string, nowIso: string, known?: { row: WatchRow | null }): Promise<WatchLine | null> {
    if (!organizationId) throw new Error('touchGovernmentClock: organizationId is required');
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) throw new Error('touchGovernmentClock: a valid instant is required');

    // The up-front row is one extra attempt, before the TOUCH_ATTEMPTS that read: a stale one never costs a fresh read.
    let hint = known;
    let reads = 0;
    while (hint !== undefined || reads < TOUCH_ATTEMPTS) {
        const fromHint = hint !== undefined;
        let row: WatchRow | null;
        if (hint !== undefined) {
            row = hint.row;
            hint = undefined;
        } else {
            reads += 1;
            const read = await supabase.from('government_clock')
                .select(WATCH_COLS)
                .eq('organization_id', organizationId)
                .maybeSingle();
            if (read.error) throw new WatchRowUnavailable('could not read the watch row', { cause: read.error });
            row = (read.data ?? null) as WatchRow | null;
        }
        const plan = planWatchTouch(row, nowMs);

        if (plan === 'insert' || row === null) {
            const ins = await supabase.from('government_clock')
                .insert({ organization_id: organizationId, first_watched_at: nowIso, watching_since: nowIso, last_tick_at: nowIso, updated_at: nowIso })
                .select('organization_id')
                .maybeSingle();
            // Another replica inserted it first (the lease fails open): read theirs.
            if (ins.error?.code === '23505') continue;
            if (ins.error || !ins.data) throw new WatchRowUnavailable('could not start the watch row', { cause: ins.error });
            return { watchingSince: nowIso, firstWatchedAt: nowIso, restarted: true };
        }

        const patch = plan === 'restart'
            ? { watching_since: nowIso, last_tick_at: nowIso, updated_at: nowIso }
            : { last_tick_at: nowIso, updated_at: nowIso };
        const base = supabase.from('government_clock').update(patch).eq('organization_id', organizationId);
        let guarded = row.watching_since === null ? base.is('watching_since', null) : base.eq('watching_since', row.watching_since);
        // A row read up front was judged on its last touch too: another replica's touch since moves it, so read afresh.
        if (fromHint) guarded = guarded.eq('last_tick_at', row.last_tick_at);
        const upd = await guarded.select('organization_id').maybeSingle();
        if (upd.error) throw new WatchRowUnavailable('could not touch the watch row', { cause: upd.error });
        // Zero rows: the line moved between the read and the write (a pause, or another replica's
        // restart). Read it again rather than write the old line back.
        if (!upd.data) continue;
        // A paused line was restarted. The switch pauses BEFORE it saves, so a switch-off can land
        // after the tick listed this org: re-read the switch, and if it is off (or unreadable),
        // put the pause back and leave the org alone.
        if (row.watching_since === null) {
            let on: boolean;
            try {
                on = await governmentSwitchIsOn(organizationId);
            } catch (err) {
                await repause(organizationId, nowIso).catch(() => undefined);
                throw err;
            }
            if (!on) {
                await repause(organizationId, nowIso);
                return null;
            }
        }
        return {
            watchingSince: plan === 'restart' || row.watching_since === null ? nowIso : row.watching_since,
            firstWatchedAt: row.first_watched_at,
            restarted: plan === 'restart',
        };
    }
    throw new WatchRowUnavailable('the watch row kept changing');
}

/**
 * The windows job's bulk touch: the orgs the tick's one question found idle in every step, whose up-front row continues
 * its line (planWatchTouch 'continue'), are touched together: ONE statement per 100 orgs that share a last touch,
 * `last_tick_at` = now WHERE the org is in the chunk AND `last_tick_at` is still the instant read up front AND
 * `watching_since` IS NOT NULL. That is the guard touchGovernmentClock puts on an up-front row, for many orgs at once: a
 * line restarted since (by another replica, or after a pause) has moved its `last_tick_at`, and a line paused since has no
 * `watching_since`, so neither is written. Only the orgs the statement returns were touched; every other org (not
 * returned, a chunk whose statement failed or threw, a chunk not sent because `more` said stop) takes the per-org touch,
 * exactly as before. A restart and an insert are never done here. Never throws.
 */
export async function touchIdleGovernmentClocks(
    rows: readonly WatchRow[],
    nowIso: string,
    more: () => boolean = () => true,
): Promise<Map<string, WatchLine>> {
    const touched = new Map<string, WatchLine>();
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) return touched;
    // Grouped by the last touch each was judged on (one tick's touches share it), in a stable order.
    const byLast = new Map<string, WatchRow[]>();
    const seen = new Set<string>();
    for (const row of rows) {
        if (!row.organization_id || seen.has(row.organization_id) || planWatchTouch(row, nowMs) !== 'continue') continue;
        seen.add(row.organization_id);
        const group = byLast.get(row.last_tick_at);
        if (group) group.push(row);
        else byLast.set(row.last_tick_at, [row]);
    }
    for (const [last, group] of byLast) {
        for (const chunk of chunksOf(group)) {
            if (!more()) return touched;
            const asked = new Map(chunk.map((r) => [r.organization_id, r]));
            try {
                const { data, error } = await supabase.from('government_clock')
                    .update({ last_tick_at: nowIso, updated_at: nowIso })
                    .in('organization_id', [...asked.keys()])
                    .eq('last_tick_at', last)
                    .not('watching_since', 'is', null)
                    .select('organization_id, watching_since');
                if (error) {
                    log.warn('government clock: a bulk touch failed; its orgs are touched one by one', { orgs: chunk.length, code: error.code });
                    continue;
                }
                for (const back of (data ?? []) as Array<Pick<WatchRow, 'organization_id' | 'watching_since'>>) {
                    const row = asked.get(back.organization_id);
                    // An org not asked about, or a line with no readable start, is not counted: its own touch decides it.
                    if (!row || typeof back.watching_since !== 'string' || !Number.isFinite(Date.parse(back.watching_since))) continue;
                    touched.set(back.organization_id, { watchingSince: back.watching_since, firstWatchedAt: row.first_watched_at, restarted: false });
                }
            } catch (err) {
                log.warn('government clock: a bulk touch threw; its orgs are touched one by one', { orgs: chunk.length, err });
            }
        }
    }
    return touched;
}

/**
 * The watch rows for a list of orgs (chunked ≤ 100): the terms job's read, and the windows job's
 * up-front read (its order, and each touch's first attempt). Orgs with no row are absent from the map. Throws WatchRowUnavailable on a read error (per chunk — the caller decides).
 */
export async function readGovernmentClocks(organizationIds: readonly string[]): Promise<Map<string, WatchRow>> {
    const out = new Map<string, WatchRow>();
    for (const chunk of chunksOf(organizationIds)) {
        const { data, error } = await supabase.from('government_clock')
            .select(WATCH_COLS)
            .in('organization_id', chunk)
            .order('organization_id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new WatchRowUnavailable('could not read the watch rows', { cause: error });
        for (const row of (data ?? []) as WatchRow[]) out.set(row.organization_id, row);
    }
    return out;
}

/**
 * The org gate left these orgs out as suspended or locked: break their lines, so the first tick
 * after they come back restarts it and flags what came due meanwhile instead of advancing it —
 * even when the spell was shorter than GOV_CLOCK_GAP_SECONDS (suspended orgs are skipped,
 * anything missed is flagged). Only a watching row is written (chunked ≤ 100). Best-effort, like
 * the gap it backs up: never throws; reports how many lines it paused and how many chunks failed.
 */
export async function pauseGovernmentClocks(organizationIds: readonly string[], nowIso: string): Promise<{ paused: number; failedChunks: number }> {
    let paused = 0;
    let failedChunks = 0;
    for (const chunk of chunksOf(organizationIds)) {
        try {
            const { data, error } = await supabase.from('government_clock')
                .update({ watching_since: null, updated_at: nowIso })
                .in('organization_id', chunk)
                .not('watching_since', 'is', null)
                .select('organization_id');
            if (error) failedChunks += 1;
            else paused += (data ?? []).length;
        } catch {
            failedChunks += 1;
        }
    }
    return { paused, failedChunks };
}

const isMissingTable = (e: { code?: string } | null | undefined) => e?.code === '42P01';

/**
 * The switch moved: the clock's line breaks here. The next windows tick restarts it, so whatever
 * came due while the switch was the other way is flagged, never advanced. A table that does not
 * exist yet has no line to break (the clock cannot run without it). Throws on any other failure.
 */
export async function pauseGovernmentClock(organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('pauseGovernmentClock: organizationId is required');
    const { error } = await supabase.from('government_clock')
        .update({ watching_since: null, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId);
    if (error && !isMissingTable(error)) throw new WatchRowUnavailable('could not pause the Government clock', { cause: error });
}

/**
 * The open Government actions a switch-off closes (their resolvers all 403 while Government is off): the officers' flags
 * and certifications, and every member's owed vote — a cast 403s too, so an open vote row would be a badge nobody can
 * clear. Switched back on, an election still at the vote shows its computed "Cast your vote" again, and a bill or motion
 * still at the vote is owed again (lib/db/government/notices.ts reopenOwedVotes).
 */
export const GOVERNMENT_SWITCH_OFF_TYPES = [
    'election_flag', 'election_certify', 'motion_flag',
    'election_voting_open', 'bill_vote_open', 'motion_vote_open',
] as const;

/** The owed-vote types among them (lib/db/government/notices.ts names the same three). */
export const GOVERNMENT_VOTE_TYPES = ['election_voting_open', 'bill_vote_open', 'motion_vote_open'] as const;
const OFFICER_TYPES = GOVERNMENT_SWITCH_OFF_TYPES.filter((t) => !(GOVERNMENT_VOTE_TYPES as readonly string[]).includes(t));

/** The votes one switch-off closes one by one (each signalling its whole audience); past it, the rest close unsignalled. */
const VOTE_SUBJECTS_MAX = 500;

const isColumnLag = (e: { code?: string } | null | undefined) => e?.code === '42P01' || e?.code === '42703' || e?.code === 'PGRST204';

/** The next vote (after `after`, in source_id order) with an owed-vote row still open in this org, or null. Throws. */
async function nextOpenVote(organizationId: string, after: string | null): Promise<string | null> {
    let q = supabase.from('notifications').select('source_id')
        .eq('organization_id', organizationId).eq('source', 'government').eq('kind', 'action')
        .in('type', [...GOVERNMENT_VOTE_TYPES]).is('resolved_at', null).not('source_id', 'is', null);
    if (after !== null) q = q.gt('source_id', after);
    const { data, error } = await q.order('source_id', { ascending: true }).limit(1);
    if (error) throw new Error('could not read the open votes', { cause: error });
    const next = (data as Array<{ source_id: string | null }> | null)?.[0]?.source_id;
    return typeof next === 'string' ? next : null;
}

/**
 * The owed votes, closed vote by vote: each resolve's signal names that vote's WHOLE audience (the spine's `audience`
 * signal), never the rows it closed, which are exactly the members who had not voted. Whatever is left (past the cap, a
 * read that failed, a vote whose resolve failed) is closed in one statement with no signal at all: complete, and naming
 * nobody. Throws only when that last statement fails.
 */
async function closeOwedVotes(organizationId: string): Promise<number> {
    let resolved = 0;
    let after: string | null = null;
    try {
        for (let i = 0; i < VOTE_SUBJECTS_MAX; i++) {
            const subject = await nextOpenVote(organizationId, after);
            if (subject === null) break;
            after = subject;
            try {
                resolved += await resolveNotifications({
                    organizationId, source: 'government', sourceId: subject, scope: 'group',
                    resolvedBy: { by: 'system', reason: 'closed' }, types: GOVERNMENT_VOTE_TYPES, signal: 'audience',
                });
            } catch (err) {
                log.warn('government switch-off: a vote was not closed on its own; the sweep closes it', { organizationId, err });
            }
        }
    } catch (err) {
        log.warn('government switch-off: the open votes could not be read; the sweep closes them', { organizationId, err });
    }
    resolved += await resolveNotifications({
        organizationId, source: 'government', scope: 'group',
        resolvedBy: { by: 'system', reason: 'closed' }, types: GOVERNMENT_VOTE_TYPES, signal: 'none',
    });
    return resolved;
}

/**
 * Government is off: close its owed work and forget that it was told, so the first tick after it
 * is switched back on tells the electoral officers again. Idempotent — it is run on every save that
 * leaves Government off, so saving again finishes a switch-off that failed half-way. The notices
 * are forgotten BEFORE the actions are resolved, so a failure leaves the actions open (still owed,
 * still visible) rather than resolved and never re-told. Throws on a failure that is not
 * migration lag.
 */
export async function closeGovernmentNoticesOnSwitchOff(organizationId: string): Promise<{ resolved: number }> {
    if (!organizationId) throw new Error('closeGovernmentNoticesOnSwitchOff: organizationId is required');
    const elFlag = await supabase.from('government_elections')
        .update({ flag_told_at: null })
        .eq('organization_id', organizationId)
        .not('flag_told_at', 'is', null);
    if (elFlag.error && !isColumnLag(elFlag.error)) throw new Error('closeGovernmentNoticesOnSwitchOff: could not reset election flags', { cause: elFlag.error });
    const elCertify = await supabase.from('government_elections')
        .update({ certify_told_at: null })
        .eq('organization_id', organizationId)
        .not('certify_told_at', 'is', null);
    if (elCertify.error && !isColumnLag(elCertify.error)) throw new Error('closeGovernmentNoticesOnSwitchOff: could not reset certification notices', { cause: elCertify.error });
    const motionFlag = await supabase.from('government_motions')
        .update({ flag_told_at: null })
        .eq('organization_id', organizationId)
        .not('flag_told_at', 'is', null);
    if (motionFlag.error && !isColumnLag(motionFlag.error)) throw new Error('closeGovernmentNoticesOnSwitchOff: could not reset motion flags', { cause: motionFlag.error });
    let resolved = await resolveNotifications({
        organizationId,
        source: 'government',
        scope: 'group',
        resolvedBy: { by: 'system', reason: 'closed' },
        types: OFFICER_TYPES,
    });
    resolved += await closeOwedVotes(organizationId);
    return { resolved };
}
