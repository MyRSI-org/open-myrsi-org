// =============================================================================
// Away and leave.
// =============================================================================
// A member declares a spell away: a first and a last day (027 holds the span to 365 days, one open spell per member).
// It shows on the chip, the record and the roster as the LAST DAY ONLY (`awayUntil`) to anyone who may already see the
// member's row: never the start, never a reason (there is none). The member alone reads their own spell, a future one
// included (the record's `away`). It records itself as a fact: every set and end writes an `away` history line through
// recordChange (source `self`, so nobody is told: it is the member's own act).
//
// Writers, both the member's own (`userId` is the dispatcher-forced caller, never a payload field):
//   setAway  — personnel:set_away. Over an open spell it REPLACES it (the dates change in place, the day-before claim is
//              reset): a member who extends their leave says so once. A spell that already ran its course is closed
//              first (ended_by NULL, the sweep's own close), so it never blocks a new one.
//   endAway  — personnel:end_away. Ends the open spell today (an early return, or a cancel of one not yet started,
//              recorded as withdrawn, never as a return). With nothing open it is a no-op (null).
//
// Reads: readAwayUntil (the roster: every member away today, by id), readOwnAway (the member's record), isAway. The day
// is the server's UTC day (lib/memberProfile.ts utcDayOf); awayProblem refuses a past start one day back at most, except
// the open spell's own stored start, which a change may keep.
import type { OwnAway } from '../../types.js';
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { recordChange } from './personnelChanges.js';
import { readProfileMember, MEMBER_NOT_FOUND_MESSAGE } from './memberProfiles.js';
// A spell opens the watches it covers. A cycle by design (dutyWatches reads readOwnAway); each side calls the other only
// inside functions, never at load.
import { releaseWatchesOf } from './dutyWatches.js';
import { SecurityDenial } from '../errors.js';
import { firstPageWhole } from './keysetRead.js';
import { awayProblem, utcDayOf } from '../memberProfile.js';
import { awayAdded, awayInterval, type AwayDays, type Span } from '../dutyWatch.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.absences' });

/** The columns every absence read takes (the writers' and the sweep's). */
export const ABSENCE_COLS = 'id, user_id, starts_on, ends_on, ended_at';

export const AWAY_NOT_SAVED_MESSAGE = "Your away wasn't saved. Try again.";
export const AWAY_MOVED_MESSAGE = 'Your away changed at the same moment. Try again.';

/** Open spells read per page by readAwayUntil (one per member at most; keyset on user_id). */
const AWAY_PAGE = 1000;
/** Pages before the read stops (a million members); past it the read throws rather than answer short. */
const AWAY_MAX_PAGES = 1000;
/** Members read at once by readAwaySpellsOf (one open spell each at most). */
const AWAY_IN_CHUNK = 200;

export interface AbsenceRow { id: string; user_id: number; starts_on: string; ends_on: string; ended_at: string | null }

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The member, live, in this org and not a Client (the profile writer's own check); a SecurityDenial otherwise. */
async function assertSelfMember(organizationId: string, userId: number): Promise<void> {
    const member = await readProfileMember(organizationId, userId);
    if (!member) {
        throw new SecurityDenial(MEMBER_NOT_FOUND_MESSAGE, {
            auditEvent: 'authz.personnel.away_write.denied',
            fields: { organizationId, userId },
        });
    }
}

/** The member's open spell, or null. Throws on a failed read. */
async function readOpen(organizationId: string, userId: number): Promise<AbsenceRow | null> {
    const { data, error } = await supabase.from('member_absences')
        .select(ABSENCE_COLS)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('ended_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: AWAY_NOT_SAVED_MESSAGE });
    return (data as AbsenceRow | null) ?? null;
}

/** Close a spell that ran its course (ended_by NULL: nobody ended it). Claim-first; true when this call closed it. */
async function closeLapsed(organizationId: string, row: AbsenceRow, today: string, nowIso: string): Promise<boolean> {
    const { data, error } = await supabase.from('member_absences')
        .update({ ended_at: nowIso, updated_at: nowIso })
        .eq('id', row.id)
        .eq('organization_id', organizationId)
        .is('ended_at', null)
        .lt('ends_on', today)
        .select('id');
    handleSupabaseError({ error, message: AWAY_NOT_SAVED_MESSAGE });
    return ((data as unknown[] | null) ?? []).length > 0;
}

/** A 23505 on 027's one-open index: another set landed between the read and the insert. */
const isOneOpenRace = (error: { code?: string; message?: string } | null | undefined): boolean =>
    !!error && error.code === '23505';

/**
 * personnel:set_away — declare (or replace) the member's own spell. Dates are 'YYYY-MM-DD' days; refused in words, never
 * adjusted. Returns the spell as the member's record carries it.
 */
export async function setAway(
    organizationId: string,
    userId: number,
    input: { startsOn: unknown; endsOn: unknown },
    now: Date = new Date(),
): Promise<OwnAway> {
    if (!organizationId) throw new Error('setAway: organizationId is required');
    if (!isId(userId)) throw new Error('setAway: a member id is required');
    const today = utcDayOf(now);
    // Every rule but the past start, before any read: a request that can never be stored reads nothing.
    const early = awayProblem(input?.startsOn, input?.endsOn, today, typeof input?.startsOn === 'string' ? input.startsOn : null);
    if (early !== null) throw new Error(early);
    const startsOn = input.startsOn as string;
    const endsOn = input.endsOn as string;
    await assertSelfMember(organizationId, userId);

    const nowIso = now.toISOString();
    let open = await readOpen(organizationId, userId);
    if (open && open.ends_on < today) {
        await closeLapsed(organizationId, open, today, nowIso);
        open = null;
    }
    // The past start, judged against the open spell: a change that keeps its stored first day (a running spell
    // extended or cut short) stands; any other start behind today is refused.
    const problem = awayProblem(startsOn, endsOn, today, open?.starts_on ?? null);
    if (problem !== null) throw new Error(problem);

    let fromLabel: string | null = null;
    // What the save adds to the time away (all of a new spell; an extension's days; a cut short, nothing).
    const added = awayAdded(open ? { startsOn: open.starts_on, endsOn: open.ends_on } : null, { startsOn, endsOn });
    if (open) {
        if (open.starts_on === startsOn && open.ends_on === endsOn) return { startsOn, endsOn };
        fromLabel = open.ends_on;
        // The replace: the open row's dates, in place, and the day-before claim reset for the new last day.
        const { data, error } = await supabase.from('member_absences')
            .update({ starts_on: startsOn, ends_on: endsOn, notified_at: null, updated_at: nowIso })
            .eq('id', open.id)
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .is('ended_at', null)
            .select('id');
        handleSupabaseError({ error, message: AWAY_NOT_SAVED_MESSAGE });
        if (((data as unknown[] | null) ?? []).length === 0) throw new Error(AWAY_MOVED_MESSAGE);
    } else {
        const { error } = await supabase.from('member_absences')
            .insert({ organization_id: organizationId, user_id: userId, starts_on: startsOn, ends_on: endsOn, created_by: userId })
            .select('id')
            .maybeSingle();
        if (isOneOpenRace(error)) throw new Error(AWAY_MOVED_MESSAGE);
        handleSupabaseError({ error, message: AWAY_NOT_SAVED_MESSAGE });
    }

    // The fact, on the record: the last day, never the first. The member's own act: nobody is told.
    if (fromLabel !== endsOn) {
        await recordChange({ organizationId, userId, kind: 'away', fromLabel, toLabel: endsOn, actorUserId: userId, source: 'self' });
    }
    // The roster carries awayUntil: every reader's copy refetches (id only).
    broadcastToOrg(organizationId, 'user_update', { userId });
    await releaseAwayWatches(organizationId, userId, added);
    return { startsOn, endsOn };
}

/**
 * The held watches in what a save added are opened (`releaseWatchesOf`, 'away'), each within 7 days owed to the keepers; a
 * released slot never comes back. Best-effort and logged: the away is saved, and the tick still owes a no-show's gap for a
 * slot this could not open.
 */
async function releaseAwayWatches(organizationId: string, userId: number, spans: readonly Span[]): Promise<void> {
    for (const s of spans) {
        try {
            await releaseWatchesOf(organizationId, userId, s.startsAt, s.endsAt, 'away');
        } catch (err) {
            log.warn('away: the watches in the spell could not be released', { organizationId, userId, err });
        }
    }
}

/**
 * How many of the member's own held watches saving this spell would open, for the away dialog to state before saving: on a
 * new spell every one it covers, on a change those in the days it adds (a cut short opens none). Null when it could not be
 * checked (a failed read, days that cannot be read): the dialog says "Couldn't check your watches", never "none".
 */
export async function awayWatchCount(
    organizationId: string,
    userId: number,
    input: { startsOn: unknown; endsOn: unknown },
    now: Date = new Date(),
): Promise<number | null> {
    if (!organizationId) throw new Error('awayWatchCount: organizationId is required');
    if (!isId(userId) || typeof input?.startsOn !== 'string' || typeof input?.endsOn !== 'string') return null;
    const next: AwayDays = { startsOn: input.startsOn, endsOn: input.endsOn };
    if (!awayInterval(next)) return null;
    try {
        const open = await readOpen(organizationId, userId);
        const before = open && open.ends_on >= utcDayOf(now) ? { startsOn: open.starts_on, endsOn: open.ends_on } : null;
        const nowMs = now.getTime();
        let count = 0;
        // The spans awayAdded returns are a day or more apart and a slot is 12 hours at most: no slot is counted twice.
        for (const s of awayAdded(before, next)) {
            const from = Math.max(nowMs, s.startsAt);
            if (s.endsAt <= from) continue;
            const { count: n, error } = await supabase.from('duty_watches')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .eq('holder_id', userId)
                .gt('ends_at', new Date(from).toISOString())
                .lt('starts_at', new Date(s.endsAt).toISOString());
            if (error || typeof n !== 'number') return null;
            count += n;
        }
        return count;
    } catch (err) {
        log.warn('awayWatchCount: read failed', { organizationId, userId, err });
        return null;
    }
}

/**
 * The open spells (running or ahead) of these members, by id, for the watch tick's reminder skip. Org-scoped; throws on a
 * failed read (the tick then reminds nobody in the org this minute).
 */
export async function readAwaySpellsOf(organizationId: string, userIds: readonly number[], now: Date = new Date()): Promise<Map<number, AwayDays>> {
    if (!organizationId) throw new Error('readAwaySpellsOf: organizationId is required');
    const ids = [...new Set(userIds.filter(isId))];
    const out = new Map<number, AwayDays>();
    const today = utcDayOf(now);
    for (let i = 0; i < ids.length; i += AWAY_IN_CHUNK) {
        const chunk = ids.slice(i, i + AWAY_IN_CHUNK);
        const { data, error } = await supabase.from('member_absences')
            .select('user_id, starts_on, ends_on')
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .is('ended_at', null)
            .gte('ends_on', today)
            .order('user_id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error(`readAwaySpellsOf: ${error.code ?? 'read failed'}`);
        for (const r of (data ?? []) as Array<{ user_id: number; starts_on: string; ends_on: string }>) {
            out.set(r.user_id, { startsOn: r.starts_on, endsOn: r.ends_on });
        }
    }
    return out;
}

/**
 * personnel:end_away — end the member's open spell today (an early return, or a cancel of one ahead). Null either way:
 * the member is no longer away. Nothing open, or only a spell that already ran its course (closed here), writes no line.
 */
export async function endAway(organizationId: string, userId: number, now: Date = new Date()): Promise<null> {
    if (!organizationId) throw new Error('endAway: organizationId is required');
    if (!isId(userId)) throw new Error('endAway: a member id is required');
    await assertSelfMember(organizationId, userId);
    const today = utcDayOf(now);
    const nowIso = now.toISOString();
    const open = await readOpen(organizationId, userId);
    if (!open) return null;
    if (open.ends_on < today) {
        await closeLapsed(organizationId, open, today, nowIso);
        return null;
    }
    const { data, error } = await supabase.from('member_absences')
        .update({ ended_at: nowIso, ended_by: userId, updated_at: nowIso })
        .eq('id', open.id)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('ended_at', null)
        .select('id');
    handleSupabaseError({ error, message: AWAY_NOT_SAVED_MESSAGE });
    if (((data as unknown[] | null) ?? []).length === 0) return null; // another end landed first: already not away
    // The fact: back from a spell that ran ("was until" its last day), or a spell withdrawn before its first day,
    // which never happened (both labels empty: never "Back from away").
    const withdrawn = open.starts_on > today;
    await recordChange({ organizationId, userId, kind: 'away', fromLabel: withdrawn ? null : open.ends_on, toLabel: null, actorUserId: userId, source: 'self' });
    broadcastToOrg(organizationId, 'user_update', { userId });
    return null;
}

/**
 * Every member of the org away TODAY, with the last day of their spell: started, not past its last day, not ended. One
 * open spell per member, so the read pages on user_id until a page comes back empty, or stops at the first page when
 * that page holds its exact count (the usual case: one statement). Throws on any read error (the
 * caller decides what a failed read shows; it is never "nobody is away" by default).
 */
export async function readAwayUntil(organizationId: string, now: Date = new Date()): Promise<Map<number, string>> {
    if (!organizationId) throw new Error('readAwayUntil: organizationId is required');
    const today = utcDayOf(now);
    const out = new Map<number, string>();
    let after: number | null = null;
    for (let page = 0; ; page++) {
        if (page >= AWAY_MAX_PAGES) throw new Error('readAwayUntil: the read did not end');
        let q = supabase.from('member_absences')
            .select('user_id, ends_on', page === 0 ? { count: 'exact' } : {})
            .eq('organization_id', organizationId)
            .is('ended_at', null)
            .lte('starts_on', today)
            .gte('ends_on', today);
        if (after !== null) q = q.gt('user_id', after);
        const { data, error, count } = await q.order('user_id', { ascending: true }).limit(AWAY_PAGE);
        if (error) throw new Error(`readAwayUntil: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<{ user_id: number; ends_on: string }>;
        if (rows.length === 0) break;
        for (const r of rows) out.set(r.user_id, r.ends_on);
        // A first page holding as many spells as its exact count is the whole read (firstPageWhole, one statement, one
        // snapshot); else on to an empty page, as before.
        if (page === 0 && firstPageWhole(rows.length, count)) break;
        const last = rows[rows.length - 1].user_id;
        if (after !== null && last <= after) throw new Error('readAwayUntil: the read did not advance');
        after = last;
    }
    return out;
}

/** One member's awayUntil as anyone who sees their row reads it (the roster patch's by-id read): the spell running today. */
export async function awayUntilOf(organizationId: string, userId: number, now: Date = new Date()): Promise<string | null> {
    if (!organizationId) throw new Error('awayUntilOf: organizationId is required');
    if (!isId(userId)) return null;
    const today = utcDayOf(now);
    const { data, error } = await supabase.from('member_absences')
        .select('ends_on')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('ended_at', null)
        .lte('starts_on', today)
        .gte('ends_on', today)
        .maybeSingle();
    if (error) throw new Error(`awayUntilOf: ${error.code ?? 'read failed'}`);
    return (data as { ends_on: string } | null)?.ends_on ?? null;
}

/** The member's own open spell, running or ahead (one past its last day is none). Throws on a failed read. */
export async function readOwnAway(organizationId: string, userId: number, now: Date = new Date()): Promise<OwnAway | null> {
    if (!organizationId) throw new Error('readOwnAway: organizationId is required');
    const today = utcDayOf(now);
    const { data, error } = await supabase.from('member_absences')
        .select('starts_on, ends_on')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('ended_at', null)
        .gte('ends_on', today)
        .maybeSingle();
    if (error) throw new Error(`readOwnAway: ${error.code ?? 'read failed'}`);
    const row = data as { starts_on: string; ends_on: string } | null;
    return row ? { startsOn: row.starts_on, endsOn: row.ends_on } : null;
}

/**
 * Is this member away today? Throws on a failed read: a reminder that cannot tell decides for itself, and the safe
 * direction for a nag is not to send it.
 */
export async function isAway(organizationId: string, userId: number, now: Date = new Date()): Promise<boolean> {
    if (!organizationId) throw new Error('isAway: organizationId is required');
    if (!isId(userId)) return false;
    const today = utcDayOf(now);
    const { data, error } = await supabase.from('member_absences')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('ended_at', null)
        .lte('starts_on', today)
        .gte('ends_on', today)
        .maybeSingle();
    if (error) {
        log.warn('isAway: read failed', { organizationId, userId, code: error.code });
        throw new Error('isAway: read failed');
    }
    return data !== null;
}
