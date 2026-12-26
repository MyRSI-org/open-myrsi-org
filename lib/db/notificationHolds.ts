/**
 * Quiet hours: the hold and the release. Server only, inside the spine: lib/db/notifications.ts and this file are the
 * only importers of `deliverPush` (tests/deliverPushImporters.test.ts).
 *
 * THE HOLD. notify()'s push step hands over the members its preference read left to push; a member inside their quiet
 * window now (their stored zone, UTC when none is stored, through inQuietHours) gets a notification_push_holds row carrying
 * their own bell row's id instead of the push. A member with a window whom the zone read left out (it failed) could not be
 * told, so is held. The org voice (the emergency message) and Send a test never come here. A hold that cannot
 * be written is no push for those members (logged): quieter, never louder. The bell row is written either way.
 *
 * THE RELEASE (CRON_JOBS.quiet_hours_release, every 5 minutes under the scheduler's lease, which fails open, so two replicas can
 * run one tick). The distinct members with holds, keyset 500 rows a page on (organization_id, user_id); for each whose
 * window has ended, or who turned quiet hours off, `DELETE ... RETURNING notification_id` is the claim: only the rows THIS
 * run deleted are counted, so a second replica claims nothing and pushes nothing. A member with a window whom the zone read
 * left out could not be told: nothing is claimed for them this tick. The held ids still unread (read_at IS
 * NULL, scoped by org and member, 100 a chunk) are counted; a kind the member muted or a bell-only notice was never held,
 * so it counts nothing. Any, and ONE push "While quiet hours were on, N notices arrived" opens the dashboard, where the
 * bell is, with no bell row of its own: the spine's one direct push besides notify(). Holds older than 48 h go without a
 * push. A count that cannot be read sends nothing (the holds are already claimed: quieter, never louder). A member whose
 * account was deleted after their hold was written (deleteUser forgets the settings before it marks the account) has their
 * holds claimed and dropped without a push; when that read fails, nothing is claimed for the members due this tick. A
 * window whose gap is shorter than a tick (23 h 55 m and more) is in quiet hours at every tick, so a member still quiet is
 * due too when a window end fell inside the last two ticks: only their holds written before that end are claimed, so the
 * next tick, or a hold of the new night, never makes a second summary. Never throws.
 */
import { supabase } from './common.js';
import { log as baseLog } from '../log.js';
import type { MinuteDueAnswer } from './sweeps/minuteDue.js';
import { deliverPush, loadRecipientProfiles } from '../pushTransport.js';
import type { PushPayload, RecipientProfile } from '../pushTransport.js';
import { readPrefsFor } from './notificationPrefs.js';
import type { StoredPrefs } from './notificationPrefs.js';
import { inQuietHours, isQuietWindow, quietWindowEndsAt } from '../notificationPrefs.js';

const log = baseLog.child({ module: 'db.notificationHolds' });

export const QUIET_HOURS_RELEASE_JOB = 'quiet_hours_release' as const;
/** A hold older than this goes without a push. */
export const HOLD_MAX_AGE_MS = 48 * 60 * 60 * 1000;
/** Hold rows per keyset page of the release (well under PostgREST's 1,000-row cut). */
export const HOLD_PAGE = 500;
/** Held ids per unread count, and members per stale-hold delete: postgrest serialises .in() into the request URI. */
const ID_CHUNK = 100;
/** Hold rows per insert. */
const HOLD_INSERT_CHUNK = 500;
/** Runaway backstop on the keyset loop (each page moves past at least one member). */
const MAX_PAGES = 400;
/** The release's tick (CRON_JOBS.quiet_hours_release, every 5 minutes). */
const RELEASE_TICK_MS = 5 * 60 * 1000;
/** One tag, so a later summary replaces an earlier one on the device. */
export const QUIET_SUMMARY_TAG = 'quiet-hours-summary';

// ── The hold (notify()'s push step) ──

export interface QuietHoldInput {
    organizationId: string;
    type: string;
    /** The members notify() would push to now (their kind reads on). */
    memberIds: readonly number[];
    /** The same preference read notify() made: the window is in it. */
    prefs: ReadonlyMap<number, StoredPrefs>;
    /** Each recipient's own bell row id. */
    notificationIdOf: ReadonlyMap<number, number>;
    /** The recipients' profiles when notify() already loaded them (a per-recipient render), else null. */
    profiles: ReadonlyMap<number, RecipientProfile> | null;
    nowMs: number;
}

/**
 * Split the members to push into those pushed now (returned) and those inside quiet hours, who get a hold row by their
 * notice's id instead. Only members with a window are looked up for a zone; a member with no row or no window is pushed.
 * A member with a window missing from the profiles (a zone read that failed; no stored zone is `timezone: null`, present)
 * could not be told, so is held: quieter, never louder.
 */
export async function holdInsideQuietHours(input: QuietHoldInput): Promise<number[]> {
    const { organizationId, type, memberIds, prefs, notificationIdOf, nowMs } = input;
    if (!organizationId) throw new Error('holdInsideQuietHours: organizationId is required');
    const windowed = memberIds.filter((id) => {
        const p = prefs.get(id);
        return p !== undefined && isQuietWindow(p.quiet_start, p.quiet_end);
    });
    if (windowed.length === 0) return [...memberIds];
    let profiles: ReadonlyMap<number, RecipientProfile> = new Map();
    if (input.profiles !== null) profiles = input.profiles;
    else {
        try {
            profiles = await loadRecipientProfiles(windowed);
        } catch (err) {
            log.warn('quiet hours: the zones could not be read', { organizationId, type, members: windowed.length, err });
        }
    }
    const unknown = windowed.filter((id) => !profiles.has(id)).length;
    if (unknown > 0) log.warn('quiet hours: zones not read, so those members are held', { organizationId, type, members: unknown });
    const quiet = new Set(windowed.filter((id) => {
        const profile = profiles.get(id);
        if (profile === undefined) return true;
        const p = prefs.get(id) as StoredPrefs;
        return inQuietHours(nowMs, profile.timezone, p.quiet_start, p.quiet_end);
    }));
    if (quiet.size === 0) return [...memberIds];
    const rows: Array<{ organization_id: string; user_id: number; notification_id: number }> = [];
    for (const id of quiet) {
        const notificationId = notificationIdOf.get(id);
        if (notificationId !== undefined) rows.push({ organization_id: organizationId, user_id: id, notification_id: notificationId });
    }
    for (let i = 0; i < rows.length; i += HOLD_INSERT_CHUNK) {
        const chunk = rows.slice(i, i + HOLD_INSERT_CHUNK);
        const { error } = await supabase.from('notification_push_holds').insert(chunk);
        if (error) log.warn('quiet hours: holds not written, so those members get no push for this notice (the rows are written)', { organizationId, type, members: chunk.length, code: error.code });
    }
    return memberIds.filter((id) => !quiet.has(id));
}

// ── The release (CRON_JOBS.quiet_hours_release) ──

export interface QuietHoursReleaseResult {
    /** Members with holds looked at. */
    members: number;
    /** Members whose holds this run claimed (their window over, or quiet hours off). */
    released: number;
    /** Of those, members sent the one summary push. */
    pushed: number;
    /** Holds dropped past 48 h without a push. */
    dropped: number;
    /** A read or a delete failed somewhere (what it covered waits for the next tick, or goes quietly). */
    failed: boolean;
    /**
     * Where this tick stopped when it ran out of time (or pages), for the next tick to start from; null once it reached the
     * last member with holds. Without it every tick starts at the first member, so the ones past a tick's budget never come
     * round and their summaries wait on whoever sorts first.
     */
    resume: QuietHoursReleaseResume | null;
}

/** The keyset place a tick stopped at: the last (org, member) it looked at. */
export interface QuietHoursReleaseResume { org: string; user: number }

/** The summary's words: plain counts, never what the notices were. */
export function quietSummaryTitle(n: number): string {
    return n === 1 ? 'While quiet hours were on, 1 notice arrived' : `While quiet hours were on, ${n} notices arrived`;
}

const summaryPayload = (n: number): PushPayload => ({
    title: quietSummaryTitle(n),
    body: n === 1 ? 'Open the bell to read it.' : 'Open the bell to read them.',
    tag: QUIET_SUMMARY_TAG,
    data: { url: '/' },
});

interface ClaimedHold { notification_id: number; held_at: string }

/** How many of these held ids are still unread by their member: exact head counts, 100 a chunk. Null when any fails. */
async function unreadOf(organizationId: string, userId: number, ids: readonly number[]): Promise<number | null> {
    let total = 0;
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const { count, error } = await supabase.from('notifications')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .in('id', ids.slice(i, i + ID_CHUNK))
            .is('read_at', null);
        if (error || typeof count !== 'number') return null;
        total += count;
    }
    return total;
}

/** Which of these members' accounts in the org are deleted: org-scoped reads, 100 a chunk. Throws when a read fails. */
async function deletedOf(organizationId: string, memberIds: readonly number[]): Promise<Set<number>> {
    const gone = new Set<number>();
    for (let i = 0; i < memberIds.length; i += ID_CHUNK) {
        const chunk = memberIds.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('users').select('id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .not('deleted_at', 'is', null)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw Object.assign(new Error('quiet hours release: the members could not be read'), { code: error.code });
        for (const r of (data ?? []) as Array<{ id: number }>) gone.add(r.id);
    }
    return gone;
}

async function releaseOrg(organizationId: string, memberIds: readonly number[], nowMs: number, out: QuietHoursReleaseResult): Promise<void> {
    let prefs: Map<number, StoredPrefs>;
    try {
        prefs = await readPrefsFor(organizationId, memberIds);
    } catch (err) {
        // Cannot tell who is still quiet: nothing is claimed this tick.
        log.warn('quiet hours release: the preferences could not be read; held for the next tick', { organizationId, members: memberIds.length, err });
        out.failed = true;
        return;
    }
    const windowed = memberIds.filter((id) => {
        const p = prefs.get(id);
        return p !== undefined && isQuietWindow(p.quiet_start, p.quiet_end);
    });
    let zones: ReadonlyMap<number, RecipientProfile> = new Map();
    if (windowed.length > 0) {
        try {
            zones = await loadRecipientProfiles(windowed);
        } catch (err) {
            log.warn('quiet hours release: the zones could not be read', { organizationId, members: windowed.length, err });
        }
    }
    const stillQuiet: number[] = [];
    const due: number[] = [];
    /** A member due by a window end that fell between ticks: only holds written before that end are theirs to claim. */
    const claimBefore = new Map<number, string>();
    let unknown = 0;
    for (const id of memberIds) {
        const p = prefs.get(id);
        if (p === undefined || !isQuietWindow(p.quiet_start, p.quiet_end)) { due.push(id); continue; }
        const profile = zones.get(id);
        // Not in the zone read: cannot tell whether they are still quiet, so nothing is claimed this tick (stale holds still go).
        if (profile === undefined) { unknown += 1; stillQuiet.push(id); continue; }
        if (!inQuietHours(nowMs, profile.timezone, p.quiet_start, p.quiet_end)) { due.push(id); continue; }
        // Quiet now, but the window they were in two ticks ago may have ended since (a gap shorter than a tick).
        const endedAt = quietWindowEndsAt(nowMs - 2 * RELEASE_TICK_MS, profile.timezone, p.quiet_start, p.quiet_end);
        if (endedAt !== null && endedAt <= nowMs) {
            due.push(id);
            claimBefore.set(id, new Date(endedAt).toISOString());
        } else stillQuiet.push(id);
    }
    if (unknown > 0) {
        log.warn('quiet hours release: zones not read; held for the next tick', { organizationId, members: unknown });
        out.failed = true;
    }
    const cutoffMs = nowMs - HOLD_MAX_AGE_MS;
    const cutoff = new Date(cutoffMs).toISOString();
    for (let i = 0; i < stillQuiet.length; i += ID_CHUNK) {
        const { data, error } = await supabase.from('notification_push_holds').delete()
            .eq('organization_id', organizationId)
            .in('user_id', stillQuiet.slice(i, i + ID_CHUNK))
            .lt('held_at', cutoff)
            .select('id');
        if (error) { out.failed = true; continue; }
        out.dropped += (data ?? []).length;
    }
    // A deleted account gets no summary: its holds are claimed and dropped. Could not tell: nothing claimed for the due.
    let gone: Set<number> = new Set();
    if (due.length > 0) {
        try {
            gone = await deletedOf(organizationId, due);
        } catch (err) {
            log.warn('quiet hours release: the members could not be read; held for the next tick', { organizationId, members: due.length, code: (err as { code?: unknown }).code });
            out.failed = true;
            return;
        }
    }
    const byCount = new Map<number, number[]>();
    for (const userId of due) {
        // The claim: only the rows this statement deleted are this run's.
        let claim = supabase.from('notification_push_holds').delete()
            .eq('organization_id', organizationId)
            .eq('user_id', userId);
        const before = claimBefore.get(userId);
        if (before !== undefined) claim = claim.lt('held_at', before);
        const { data, error } = await claim.select('notification_id, held_at');
        if (error) { out.failed = true; continue; }
        const claimed = (data ?? []) as ClaimedHold[];
        if (claimed.length === 0) continue;
        out.released += 1;
        if (gone.has(userId)) { out.dropped += claimed.length; continue; }
        const fresh = claimed.filter((h) => Date.parse(h.held_at) >= cutoffMs);
        out.dropped += claimed.length - fresh.length;
        const ids = [...new Set(fresh.map((h) => h.notification_id))];
        if (ids.length === 0) continue;
        const unread = await unreadOf(organizationId, userId, ids);
        if (unread === null) {
            log.warn('quiet hours release: the held notices could not be counted; no summary sent', { organizationId, userId });
            out.failed = true;
            continue;
        }
        if (unread > 0) byCount.set(unread, [...(byCount.get(unread) ?? []), userId]);
    }
    for (const [n, userIds] of byCount) {
        try {
            await deliverPush(userIds, summaryPayload(n), { lane: organizationId });
            out.pushed += userIds.length;
        } catch (err) {
            log.warn('quiet hours release: the summary push failed', { organizationId, members: userIds.length, err });
            out.failed = true;
        }
    }
}

/**
 * One tick of the release. `stopAtMs` is when to stop starting work (the lease's hold less a margin); the next tick takes
 * the rest. Never throws.
 */
export async function runQuietHoursRelease(opts: { nowMs?: number; stopAtMs?: number; resume?: QuietHoursReleaseResume | null; due?: MinuteDueAnswer } = {}): Promise<QuietHoursReleaseResult> {
    const out: QuietHoursReleaseResult = { members: 0, released: 0, pushed: 0, dropped: 0, failed: false, resume: null };
    const nowMs = opts.nowMs ?? Date.now();
    // The minute's answer (sweeps/fiveMinuteDue.ts quietHoldDue): no hold at all is a pass that read an empty first page and reached
    // the end (the next tick starts at the start).
    if (opts.due && !opts.due.mayHave('notification_push_holds')) return out;
    // A tick starts where the last one stopped; reaching the end hands the next tick the start again.
    let cursor: QuietHoursReleaseResume | null = opts.resume ?? null;
    let reachedEnd = false;
    try {
        for (let page = 0; page < MAX_PAGES; page++) {
            if (opts.stopAtMs !== undefined && Date.now() >= opts.stopAtMs) break;
            let q = supabase.from('notification_push_holds').select('organization_id, user_id');
            if (cursor !== null) q = q.or(`organization_id.gt.${cursor.org},and(organization_id.eq.${cursor.org},user_id.gt.${cursor.user})`);
            const { data, error } = await q.order('organization_id', { ascending: true }).order('user_id', { ascending: true }).limit(HOLD_PAGE);
            if (error) {
                log.warn('quiet hours release: the holds could not be listed', { code: error.code });
                out.failed = true;
                break;
            }
            const rows = (data ?? []) as Array<{ organization_id: string; user_id: number }>;
            if (rows.length === 0) { reachedEnd = true; break; }
            const byOrg = new Map<string, number[]>();
            for (const r of rows) {
                const members = byOrg.get(r.organization_id) ?? [];
                if (members[members.length - 1] !== r.user_id) members.push(r.user_id);
                byOrg.set(r.organization_id, members);
            }
            for (const [organizationId, members] of byOrg) {
                out.members += members.length;
                await releaseOrg(organizationId, members, nowMs, out);
            }
            const last = rows[rows.length - 1];
            cursor = { org: last.organization_id, user: last.user_id };
            if (rows.length < HOLD_PAGE) { reachedEnd = true; break; }
        }
    } catch (err) {
        log.error('quiet hours release failed', { err });
        out.failed = true;
    }
    out.resume = reachedEnd ? null : cursor;
    return out;
}
