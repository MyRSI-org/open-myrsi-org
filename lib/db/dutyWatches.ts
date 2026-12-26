/**
 * watches: the keeper's rota (add, repeat a week, remove) and the member's claim, drop and the no-show take, the
 * release when a holder is away or leaves, and the gap as owed work for the keepers with every path that resolves it.
 * Pure rules (bounds, the calendar, the words) are lib/dutyWatch.ts.
 *
 *   - The keeper is the dispatch desk's `request:dispatch`; the member verbs are `user:toggle_duty`. Both sit in the
 *     `duty:` namespace, refused to a Client above the permission gate.
 *   - Every slot id from the wire goes through assertWatchInOrg (SecurityDenial, `authz.cross_org.denied`) before it
 *     is read through; every write reads the mode strictly ("This org does not run a watch rota.").
 *   - A claim is claim-first on `holder_id IS NULL`, so two claims of one slot write one holder; the database's
 *     EXCLUDE (one holder, one place at a time) refuses an overlap. No capability check.
 *   - The gap (`duty_watch_gap`, action, `ops_duty`, source `duty_watch`, the slot's id, audience the keeper permission):
 *     owed when a holder drops, is away over, or leaves a slot starting within 7 days, and by the tick for a no-show.
 *     Whoever owes it first wins the slot's `gap_told_at`, claim-first, and only the winner writes, so one holding of a
 *     slot is owed once however the paths race. Resolved by a claim, a take, the holder going on duty for it
 *     (lib/db/duty.ts), a keeper's remove, the slot's end (settleEndedWatches, the tick's), the mode lowered below
 *     watches (reconcileDutyMode) and the org's delete. A take and a start set `gap_told_at` back to NULL once the gap
 *     has resolved, so the next holding's no-show is owed again.
 *   - No attendance trace: no read returns a count per member, and `reminded_at` / `gap_told_at` (the claim
 *     columns) are never selected: they are only filtered on and written.
 */

import { supabase, handleSupabaseError, placedClientRoleId } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
// A cycle by design (duty.ts reads the watch helpers below for a start and the board); each side calls the other only
// inside functions, never at load.
import { readDutySettings, resolveCapability, dutyCapabilityWords, DUTY_WATCH_GAP_SOURCE, DUTY_WATCH_GAP_TYPE } from './duty.js';
import { signalDuty } from './dutyCrews.js';
import { readOwnAway } from './absences.js';
import type { Tables } from './rows.js';
import { SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { formerMemberLabel } from '../memberChip.js';
import {
    WATCH_WORDS, WATCH_WEEK_CAP, WATCH_WEEK_PROBLEM, WATCH_ZONE_PROBLEM, WATCH_GAP_OWED_WITHIN_MS, WATCH_MAX_MS, WATCH_TAKE_AFTER_MS,
    expandWatches, watchWindowProblem, watchCapProblem, watchEnded, watchRunning, watchTakeOpen, watchGapOwed,
    watchInAway, weekGrid, spanWeeksOn, isKnownZone, weekAtOfInstant, type Span,
} from '../dutyWatch.js';
import type { DutyWatchHolder } from '../../types.js';
import type { ResolvedBy } from '../notificationSpine.js';

const log = baseLog.child({ module: 'db.dutyWatches' });

/** The rota keeper, and the gap's audience. A literal here (notifyPermissionLiterals). */
const WATCH_KEEPER_PERMISSION = 'request:dispatch';

/**
 * The one column list every slot read uses. Never `reminded_at` / `gap_told_at` (the tick's own) nor `created_by` /
 * `claimed_at`: nothing a reader returns can say who turned up, or when somebody claimed.
 */
export const WATCH_COLS = 'id, capability, starts_at, ends_at, holder_id';
export type WatchRow = Pick<Tables<'duty_watches'>, 'id' | 'capability' | 'starts_at' | 'ends_at' | 'holder_id'>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** One week's slots: at most 200 start in any seven days, so a week (23 or 25 hours a day at a clock change) is under this. */
export const WEEK_READ_CAP = 2 * WATCH_WEEK_CAP;
/** The cap's neighbourhood (an add's weeks and a week either side), read in pages. */
const CAP_PAGE = 500;
const CAP_MAX_PAGES = 4;
/** Slots one member holds from now on (the EXCLUDE keeps them apart; four weeks of half-hour slots is under this). */
const HELD_READ_CAP = 1000;
const IN_CHUNK = 200;
/** Ended slots the end settles per page (each page resolves, then clears, so it leaves the read), and pages per run. */
const SETTLE_PAGE = IN_CHUNK;
const SETTLE_MAX_PAGES = 20;
/**
 * No gap outlives its slot by more than this: a gap is owed only for a slot starting within 7 days, and a slot is at
 * most 12 hours long (031's CHECK). An open gap older than this names a slot that has ended or is gone.
 */
export const WATCH_GAP_STALE_MS = WATCH_GAP_OWED_WITHIN_MS + WATCH_MAX_MS + 60 * 60_000;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const msOf = (v: string | number | Date): number => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));
const span = (w: Pick<WatchRow, 'starts_at' | 'ends_at'>) => ({ startsAt: w.starts_at, endsAt: w.ends_at });

/**
 * The cover at the week holding the slot (the gap and removal notices' deep link). It names the slot's START INSTANT
 * ('2026-10-26T0100Z'), and the client opens the week that instant falls in for the viewer's zone: a UTC day would open
 * the neighbouring week near a week's edge for a viewer far from UTC. A link written before still opens by its day.
 */
export function coverLink(startsAt: string): string {
    const at = weekAtOfInstant(startsAt);
    return at ? `?view=roster&tab=cover&week=${at}` : 'roster';
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * BOLA guard for a client-supplied slot id: a slot of this org, or a SecurityDenial (`authz.cross_org.denied`). One
 * message for "another org's", "none" and a malformed id, so none is an oracle.
 */
export async function assertWatchInOrg(organizationId: string, rawId: unknown, actorId?: number): Promise<WatchRow> {
    if (!organizationId) throw new Error('assertWatchInOrg: organizationId is required');
    const id = typeof rawId === 'string' && UUID_RE.test(rawId) ? rawId.toLowerCase() : null;
    let row: WatchRow | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('duty_watches')
            .select(WATCH_COLS)
            .eq('id', id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the watch' });
        row = (data as WatchRow | null) ?? null;
    }
    if (!row) {
        throw new SecurityDenial(WATCH_WORDS.notFound, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId: actorId, watchId: id },
        });
    }
    return row;
}

/** The mode, read strictly (a failed read throws, so the write is refused), held to Watches in words. */
async function requireWatches(organizationId: string): Promise<void> {
    const { mode } = await readDutySettings(organizationId);
    if (mode !== 'watches') throw new Error(WATCH_WORDS.noRota);
}

/** Of these members, who is on a live shift now. Org-scoped; throws on a failed read. */
export async function liveShiftHolders(organizationId: string, userIds: readonly number[], now: number = Date.now()): Promise<Set<number>> {
    if (!organizationId) throw new Error('liveShiftHolders: organizationId is required');
    const ids = [...new Set(userIds.filter(isId))];
    const out = new Set<number>();
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const { data, error } = await supabase.from('duty_shifts')
            .select('user_id')
            .eq('organization_id', organizationId)
            .in('user_id', ids.slice(i, i + IN_CHUNK))
            .is('ended_at', null)
            .gt('ends_at', new Date(now).toISOString())
            .order('user_id', { ascending: true })
            .limit(IN_CHUNK);
        handleSupabaseError({ error, message: 'Failed to read live duty shifts' });
        for (const r of (data ?? []) as Array<{ user_id: number }>) out.add(r.user_id);
    }
    return out;
}

// ---------------------------------------------------------------------------
// The gap (owed work for the keepers) and every path that resolves it
// ---------------------------------------------------------------------------

/**
 * One slot's gap to the keepers, by the caller that has just won the slot's claim (`gap_told_at`, set claim-first by
 * whoever owes it): one action row per keeper through notify(), generic ("A watch needs cover"), linked to the cover at
 * that week, never naming the holder who left it. Only a claim's winner calls this, so a slot's holding is owed once.
 */
export async function tellWatchGap(organizationId: string, slot: Pick<WatchRow, 'id' | 'starts_at'>): Promise<void> {
    if (!organizationId) throw new Error('tellWatchGap: organizationId is required');
    await notify({
        organizationId,
        to: { permission: WATCH_KEEPER_PERMISSION },
        kind: 'action',
        category: 'ops_duty',
        source: DUTY_WATCH_GAP_SOURCE,
        sourceId: slot.id,
        type: DUTY_WATCH_GAP_TYPE,
        title: 'A watch needs cover',
        link: coverLink(slot.starts_at),
        // The title and the cover link in the org's Operations and duty channel, drawn from the keepers' permission.
        room: { group: WATCH_KEEPER_PERMISSION },
    });
}

/**
 * Owe the keepers a gap for each slot just opened (a drop, a release) that starts within 7 days, under the slot's
 * claim: `gap_told_at` is set claim-first while the slot is still open and not yet owed, and only the slots won are
 * told. So a drop racing the tick's no-show, a second opening and two replicas owe one slot once, and a slot taken
 * again in between is not owed. The tick's no-show makes its own claim (on the holder) and calls tellWatchGap.
 */
export async function oweWatchGaps(
    organizationId: string,
    slots: ReadonlyArray<Pick<WatchRow, 'id' | 'starts_at' | 'ends_at'>>,
    now: number = Date.now(),
): Promise<number> {
    if (!organizationId) throw new Error('oweWatchGaps: organizationId is required');
    const owed = new Map(slots.filter((s) => watchGapOwed(span(s), now)).map((s) => [s.id, s]));
    if (owed.size === 0) return 0;
    const nowIso = new Date(now).toISOString();
    const ids = [...owed.keys()];
    let told = 0;
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const { data, error } = await supabase.from('duty_watches')
            .update({ gap_told_at: nowIso })
            .eq('organization_id', organizationId)
            .in('id', ids.slice(i, i + IN_CHUNK))
            .is('holder_id', null)
            .is('gap_told_at', null)
            .gt('ends_at', nowIso)
            .select('id');
        handleSupabaseError({ error, message: 'Failed to owe the watch gaps' });
        for (const won of (data ?? []) as Array<{ id: string }>) {
            const slot = owed.get(won.id);
            if (!slot) continue;
            await tellWatchGap(organizationId, slot);
            told += 1;
        }
    }
    return told;
}

/**
 * After a slot's gap has resolved for its holder (a take, a start): the claim back to NULL, so a later no-show of that
 * holding is owed again. Best-effort and logged: the take or the start stands, and the slot's end clears what this
 * could not (that holding's no-show then goes unowed, as before this reset).
 */
async function resetGapClaim(organizationId: string, slotId: string, holderId: number): Promise<void> {
    try {
        const { error } = await supabase.from('duty_watches')
            .update({ gap_told_at: null })
            .eq('id', slotId)
            .eq('organization_id', organizationId)
            .eq('holder_id', holderId)
            .not('gap_told_at', 'is', null);
        handleSupabaseError({ error, message: 'Failed to reset the watch gap' });
    } catch (err) {
        log.warn('the watch gap claim could not be reset', { organizationId, watchId: slotId, err });
    }
}

/** Resolve a slot's open gap rows (every keeper's copy): a claim, a take, a start, a remove, its end. */
export async function resolveWatchGap(organizationId: string, slotId: string, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveWatchGap: organizationId is required');
    return resolveNotifications({
        organizationId, source: DUTY_WATCH_GAP_SOURCE, sourceId: slotId, scope: 'group', types: [DUTY_WATCH_GAP_TYPE], resolvedBy,
    });
}

/**
 * Any start by a member who holds a running slot resolves that slot's gap (the holder went on duty for it). Best-effort
 * and logged: the start stands, and the slot's end resolves what this could not.
 */
export async function resolveGapOnStart(organizationId: string, userId: number, now: number = Date.now(), resolvedById: number = userId): Promise<void> {
    try {
        const nowIso = new Date(now).toISOString();
        const { data, error } = await supabase.from('duty_watches')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('holder_id', userId)
            .lte('starts_at', nowIso)
            .gt('ends_at', nowIso)
            .order('starts_at', { ascending: true })
            .limit(1);
        handleSupabaseError({ error, message: 'Failed to read the running watch' });
        const slot = ((data ?? []) as Array<{ id: string }>)[0];
        if (slot) {
            await resolveWatchGap(organizationId, slot.id, { by: 'user', userId: resolvedById });
            // Resolved first, then the claim reset: going off again mid-slot is a no-show of its own.
            await resetGapClaim(organizationId, slot.id, userId);
        }
    } catch (err) {
        log.warn('the watch gap could not be resolved at a start', { organizationId, userId, err });
    }
}

/**
 * The slot's end (the tick, `duty_cleanup`), read by slot, never by the keepers' copies:
 *   1. the ended slots whose gap was owed (`gap_told_at` set: every owing path claims it first) resolve `system:expired`,
 *      a page at a time, and only then have both claim columns set back to NULL (so nothing kept says whether the holder
 *      turned up); a page cleared leaves the read, so the next page is the next slots, and the rest wait a minute;
 *   2. the ended slots carrying only `reminded_at` have it set back to NULL;
 *   3. a gap older than any slot it could name (WATCH_GAP_STALE_MS: its slot is gone, a removed slot's own resolve having
 *      failed) resolves `system:expired` by its slot id, a page a minute (each resolve closes every copy).
 * Re-runs and a second replica change nothing.
 */
export async function settleEndedWatches(organizationId: string, now: Date = new Date()): Promise<{ cleared: number; resolved: number }> {
    if (!organizationId) throw new Error('settleEndedWatches: organizationId is required');
    const nowIso = now.toISOString();
    let cleared = 0;
    let resolved = 0;
    for (let page = 0; page < SETTLE_MAX_PAGES; page++) {
        const { data, error } = await supabase.from('duty_watches')
            .select('id')
            .eq('organization_id', organizationId)
            .lte('ends_at', nowIso)
            .not('gap_told_at', 'is', null)
            .order('id', { ascending: true })
            .limit(SETTLE_PAGE);
        handleSupabaseError({ error, message: 'Failed to read ended watches' });
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (ids.length === 0) break;
        for (const id of ids) resolved += await resolveWatchGap(organizationId, id, { by: 'system', reason: 'expired' });
        const { data: done, error: clearErr } = await supabase.from('duty_watches')
            .update({ reminded_at: null, gap_told_at: null })
            .eq('organization_id', organizationId)
            .in('id', ids)
            .lte('ends_at', nowIso)
            .select('id');
        handleSupabaseError({ error: clearErr, message: 'Failed to clear ended watches' });
        cleared += (done ?? []).length;
    }

    const { data: reminded, error: remindErr } = await supabase.from('duty_watches')
        .update({ reminded_at: null })
        .eq('organization_id', organizationId)
        .lte('ends_at', nowIso)
        .not('reminded_at', 'is', null)
        .is('gap_told_at', null)
        .select('id');
    handleSupabaseError({ error: remindErr, message: 'Failed to clear ended watches' });
    cleared += (reminded ?? []).length;

    const { data: stale, error: staleErr } = await supabase.from('notifications')
        .select('source_id')
        .eq('organization_id', organizationId)
        .eq('source', DUTY_WATCH_GAP_SOURCE)
        .eq('type', DUTY_WATCH_GAP_TYPE)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .lt('created_at', new Date(now.getTime() - WATCH_GAP_STALE_MS).toISOString())
        .order('id', { ascending: true })
        .limit(SETTLE_PAGE);
    handleSupabaseError({ error: staleErr, message: 'Failed to read open watch gaps' });
    const staleIds = new Set(((stale ?? []) as Array<{ source_id: string | null }>).map((g) => g.source_id).filter((s): s is string => !!s));
    for (const slotId of staleIds) resolved += await resolveWatchGap(organizationId, slotId, { by: 'system', reason: 'expired' });
    return { cleared, resolved };
}

// ---------------------------------------------------------------------------
// The keeper's rota (request:dispatch)
// ---------------------------------------------------------------------------

/** The starts already published in [from, to), paged; null when the read could not finish (the cap cannot be judged). */
async function startsBetween(organizationId: string, from: number, to: number): Promise<string[] | null> {
    const out: string[] = [];
    for (let page = 0; page < CAP_MAX_PAGES; page++) {
        const { data, error } = await supabase.from('duty_watches')
            .select('starts_at')
            .eq('organization_id', organizationId)
            .gte('starts_at', new Date(from).toISOString())
            .lt('starts_at', new Date(to).toISOString())
            .order('starts_at', { ascending: true })
            .order('id', { ascending: true })
            .range(page * CAP_PAGE, (page + 1) * CAP_PAGE - 1);
        handleSupabaseError({ error, message: 'Failed to read the rota' });
        const rows = (data ?? []) as Array<{ starts_at: string }>;
        out.push(...rows.map((r) => r.starts_at));
        if (rows.length < CAP_PAGE) return out;
    }
    return null;
}

/**
 * Judge new slots and write them: those already started are left out (a week's earlier days have passed); none left is
 * "That time has passed."; any other bound refuses the whole add in its words; the 200-a-week cap is judged against the
 * published neighbourhood. One statement, so an add lands whole or not at all. Never a holder (2e: nobody is assigned).
 */
async function publishSlots(
    organizationId: string, createdBy: number, items: ReadonlyArray<{ capability: string | null; span: Span }>, now: number,
): Promise<number> {
    const ahead = items.filter((i) => i.span.startsAt >= now);
    if (ahead.length === 0) throw new Error(WATCH_WORDS.allPassed);
    for (const i of ahead) {
        const problem = watchWindowProblem(i.span, now);
        if (problem) throw new Error(problem);
    }
    const starts = ahead.map((i) => i.span.startsAt);
    const existing = await startsBetween(organizationId, Math.min(...starts) - WEEK_MS, Math.max(...starts) + WEEK_MS);
    if (existing === null) throw new Error(WATCH_WORDS.couldNotCheck);
    const capProblem = watchCapProblem(existing, starts);
    if (capProblem) throw new Error(capProblem);
    const { error } = await supabase.from('duty_watches').insert(ahead.map((i) => ({
        organization_id: organizationId,
        capability: i.capability,
        starts_at: new Date(i.span.startsAt).toISOString(),
        ends_at: new Date(i.span.endsAt).toISOString(),
        created_by: createdBy,
    })));
    handleSupabaseError({ error, message: 'Failed to add the watches' });
    await signalDuty(organizationId, 'cover');
    return ahead.length;
}

export interface AddWatchesInput {
    organizationId: string;
    createdBy: number;
    capability?: unknown;
    weekOf?: unknown;
    days?: unknown;
    start?: unknown;
    end?: unknown;
    weeks?: unknown;
    timeZone?: unknown;
}

/** `duty:add_watches` (the keeper): a pattern of days and times, 1 to 4 weeks, in the keeper's zone. Slots start empty. */
export async function addWatches(input: AddWatchesInput): Promise<{ added: number }> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('addWatches: organizationId is required');
    await requireWatches(organizationId);
    const capability = input.capability === undefined || input.capability === null || input.capability === ''
        ? null : await resolveCapability(organizationId, input.capability);
    const expanded = expandWatches({
        weekOf: String(input.weekOf ?? ''),
        days: Array.isArray(input.days) ? (input.days as unknown[]).map((d) => (typeof d === 'number' ? d : Number.NaN)) : [],
        start: String(input.start ?? ''),
        end: String(input.end ?? ''),
        weeks: typeof input.weeks === 'number' ? input.weeks : Number.NaN,
        timeZone: String(input.timeZone ?? ''),
    });
    if ('problem' in expanded) throw new Error(expanded.problem);
    return { added: await publishSlots(organizationId, input.createdBy, expanded.slots.map((sp) => ({ capability, span: sp })), Date.now()) };
}

/**
 * `duty:repeat_week` (the keeper): one week's slots (the week holding `weekOf` in the zone) copied a week on at the same
 * wall-clock times, never a holder (2e: nobody is auto-assigned). Refused when the week after already has slots.
 */
export async function repeatWatchWeek(input: { organizationId: string; createdBy: number; weekOf?: unknown; timeZone?: unknown }): Promise<{ added: number }> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('repeatWatchWeek: organizationId is required');
    await requireWatches(organizationId);
    if (typeof input.weekOf !== 'string' || !DAY_RE.test(input.weekOf)) throw new Error(WATCH_WEEK_PROBLEM);
    if (!isKnownZone(input.timeZone)) throw new Error(WATCH_ZONE_PROBLEM);
    const timeZone = input.timeZone;
    const source = weekGrid(Date.parse(`${input.weekOf}T12:00:00Z`), timeZone, 0);
    const target = weekGrid(Date.parse(`${input.weekOf}T12:00:00Z`), timeZone, 1);
    if (!source || !target) throw new Error(WATCH_WEEK_PROBLEM);

    const [srcRes, tgtRes] = await Promise.all([
        supabase.from('duty_watches')
            .select('capability, starts_at, ends_at')
            .eq('organization_id', organizationId)
            .gte('starts_at', new Date(source.startsAt).toISOString())
            .lt('starts_at', new Date(source.endsAt).toISOString())
            .order('starts_at', { ascending: true })
            .limit(WEEK_READ_CAP),
        supabase.from('duty_watches')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .gte('starts_at', new Date(target.startsAt).toISOString())
            .lt('starts_at', new Date(target.endsAt).toISOString()),
    ]);
    handleSupabaseError({ error: srcRes.error, message: 'Failed to read the week' });
    handleSupabaseError({ error: tgtRes.error, message: 'Failed to read the week after' });
    const rows = (srcRes.data ?? []) as Array<Pick<WatchRow, 'capability' | 'starts_at' | 'ends_at'>>;
    if (rows.length >= WEEK_READ_CAP || typeof tgtRes.count !== 'number') throw new Error(WATCH_WORDS.couldNotCheck);
    if (tgtRes.count > 0) throw new Error(WATCH_WORDS.weekHasSlots);
    if (rows.length === 0) throw new Error(WATCH_WORDS.nothingToRepeat);

    // The org's words now, read strictly: a capability it has since retired is not copied forward (the new slot names none);
    // a failed read refuses the repeat rather than copy every word as retired.
    const words = rows.some((r) => r.capability !== null) ? await dutyCapabilityWords(organizationId) : [];
    const current = (c: string | null) => (c === null ? null : words.find((o) => o.toLowerCase() === c.toLowerCase()) ?? null);
    const moved = rows.map((r) => ({ capability: current(r.capability), span: spanWeeksOn(span(r), timeZone, 1) }));
    if (moved.some((m) => m.span === null)) throw new Error(WATCH_WEEK_PROBLEM);
    return { added: await publishSlots(organizationId, input.createdBy, moved as Array<{ capability: string | null; span: Span }>, Date.now()) };
}

/**
 * `duty:remove_watch` (the keeper): a slot not yet running, claim-first on its start, so a slot that began between the
 * read and the write is refused ("That watch is running."). Its open gap resolves (the keeper made it obsolete); a
 * holder is told, generically.
 */
export async function removeWatch(input: { organizationId: string; removedBy: number; watchId: unknown }): Promise<{ removed: true }> {
    const { organizationId, removedBy } = input;
    if (!organizationId) throw new Error('removeWatch: organizationId is required');
    const slot = await assertWatchInOrg(organizationId, input.watchId, removedBy);
    await requireWatches(organizationId);
    const now = Date.now();
    if (watchEnded(span(slot), now)) throw new Error(WATCH_WORDS.ended);
    if (watchRunning(span(slot), now)) throw new Error(WATCH_WORDS.running);
    const { data, error } = await supabase.from('duty_watches')
        .delete()
        .eq('id', slot.id)
        .eq('organization_id', organizationId)
        .gt('starts_at', new Date(now).toISOString())
        .select('id, holder_id');
    handleSupabaseError({ error, message: 'Failed to remove the watch' });
    const gone = ((data ?? []) as Array<{ id: string; holder_id: number | null }>)[0];
    if (!gone) throw new Error(WATCH_WORDS.running);
    await resolveWatchGap(organizationId, slot.id, { by: 'user', userId: removedBy });
    if (isId(gone.holder_id) && gone.holder_id !== removedBy && await holderMayBeTold(organizationId, gone.holder_id)) {
        await notify({
            organizationId,
            to: { users: [gone.holder_id] },
            kind: 'fyi',
            category: 'ops_duty',
            source: 'duty',
            sourceId: slot.id,
            type: 'duty_watch_removed',
            title: 'A watch you held was removed',
            link: coverLink(slot.starts_at),
        });
    }
    await signalDuty(organizationId, 'cover');
    return { removed: true };
}

/**
 * A removed watch's holder is told only while they could hold one: a live member off the system Client ROLE ID. A Client
 * role that cannot be placed, or a failed read, tells nobody (a fyi, never owed work: the cover shows the slot gone).
 */
async function holderMayBeTold(organizationId: string, holderId: number): Promise<boolean> {
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) return false;
    try {
        return (await readHolders(organizationId, [holderId], clientRoleId)).get(holderId)?.eligible === true;
    } catch (err) {
        log.warn('a removed watch\'s holder could not be read', { organizationId, err });
        return false;
    }
}

// ---------------------------------------------------------------------------
// The member's verbs (user:toggle_duty, their own)
// ---------------------------------------------------------------------------

const isExclusion = (e: { code?: string } | null | undefined) => e?.code === '23P01';

/** Refuse a claim inside the member's away spell. A failed read refuses. */
async function refuseIfAway(organizationId: string, userId: number, slot: WatchRow): Promise<void> {
    const spell = await readOwnAway(organizationId, userId);
    if (spell && watchInAway(span(slot), spell)) throw new Error(WATCH_WORDS.away);
}

/**
 * Has the current holder held this slot for 15 minutes (the tick's "a fresh taker is not owed at once")? Filter-only: the
 * claim time is never returned. A failed read refuses. duty_take_watch's holder closes the window after this read.
 */
async function holdingSettled(organizationId: string, watchId: string, now: number): Promise<boolean> {
    const { data, error } = await supabase.from('duty_watches')
        .select('id')
        .eq('id', watchId)
        .eq('organization_id', organizationId)
        .lte('claimed_at', new Date(now - WATCH_TAKE_AFTER_MS).toISOString())
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the watch' });
    return data !== null;
}

/**
 * `duty:claim_watch` ("Take"), the caller's own: an open slot, claim-first on `holder_id IS NULL` (two claims, one holder);
 * or a no-show's slot (running 15 minutes or more, and held 15 minutes or more, so a member who has just taken it keeps it)
 * through 045's duty_take_watch, one UPDATE claimed on the holder read AND on that holder having no live shift, so a holder
 * going on duty never loses the slot, not even for a moment. Refused while away then, and on an overlap (the EXCLUDE). No
 * capability check. Resolves the slot's gap.
 */
export async function claimWatch(input: { organizationId: string; userId: number; watchId: unknown }): Promise<{ watchId: string }> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('claimWatch: organizationId is required');
    const slot = await assertWatchInOrg(organizationId, input.watchId, userId);
    await requireWatches(organizationId);
    const now = Date.now();
    if (watchEnded(span(slot), now)) throw new Error(WATCH_WORDS.ended);
    if (slot.holder_id === userId) return { watchId: slot.id };
    const previous = slot.holder_id;
    if (previous !== null) {
        // The no-show take: only 15 minutes in; whether the holder is on duty is the function's to say, under its claim.
        if (!watchTakeOpen(span(slot), now)) throw new Error(watchRunning(span(slot), now) ? WATCH_WORDS.notYet : WATCH_WORDS.held);
        if (!(await holdingSettled(organizationId, slot.id, now))) throw new Error(WATCH_WORDS.taken);
    }
    await refuseIfAway(organizationId, userId, slot);

    if (previous === null) {
        const nowIso = new Date(now).toISOString();
        const { data, error } = await supabase.from('duty_watches')
            // A new holder is reminded afresh (a slot dropped after its reminder went out would otherwise stay silent).
            .update({ holder_id: userId, claimed_at: nowIso, reminded_at: null })
            .eq('id', slot.id)
            .eq('organization_id', organizationId)
            .gt('ends_at', nowIso)
            .is('holder_id', null)
            .select('id');
        if (isExclusion(error)) throw new Error(WATCH_WORDS.overlap);
        handleSupabaseError({ error, message: 'Failed to take the watch' });
        if (((data ?? []) as unknown[]).length === 0) throw new Error(WATCH_WORDS.taken);
    } else {
        const { data, error } = await supabase.rpc('duty_take_watch', { p_org: organizationId, p_watch: slot.id, p_taker: userId, p_holder: previous });
        if (isExclusion(error)) throw new Error(WATCH_WORDS.overlap);
        handleSupabaseError({ error, message: 'Failed to take the watch' });
        if (data === 'on_duty') throw new Error(WATCH_WORDS.holderOnDuty);
        if (data === 'gone') throw new Error(WATCH_WORDS.taken);
        if (data !== 'taken') throw new Error('Failed to take the watch');
    }
    await resolveWatchGap(organizationId, slot.id, { by: 'user', userId });
    // Resolved first, then the claim reset: the new holding's no-show is owed again (the tick waits 15 minutes from now).
    await resetGapClaim(organizationId, slot.id, userId);
    await signalDuty(organizationId, 'cover');
    return { watchId: slot.id };
}

/**
 * `duty:drop_watch`, the caller's own holding, before its end; no reason asked (2e). Claim-first on `holder_id = me`.
 * A slot starting within 7 days becomes the keepers' owed gap, under its claim (a no-show already owed is not owed again).
 */
export async function dropWatch(input: { organizationId: string; userId: number; watchId: unknown }): Promise<{ dropped: true }> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('dropWatch: organizationId is required');
    const slot = await assertWatchInOrg(organizationId, input.watchId, userId);
    await requireWatches(organizationId);
    const now = Date.now();
    if (slot.holder_id !== userId) throw new Error(WATCH_WORDS.notYours);
    if (watchEnded(span(slot), now)) throw new Error(WATCH_WORDS.ended);
    const nowIso = new Date(now).toISOString();
    const { data, error } = await supabase.from('duty_watches')
        .update({ holder_id: null, claimed_at: null })
        .eq('id', slot.id)
        .eq('organization_id', organizationId)
        .eq('holder_id', userId)
        .gt('ends_at', nowIso)
        .select(WATCH_COLS);
    handleSupabaseError({ error, message: 'Failed to drop the watch' });
    const dropped = ((data ?? []) as WatchRow[])[0];
    if (!dropped) throw new Error(WATCH_WORDS.notYours);
    await oweWatchGaps(organizationId, [dropped], now);
    await signalDuty(organizationId, 'cover');
    return { dropped: true };
}

// ---------------------------------------------------------------------------
// Away and leaving
// ---------------------------------------------------------------------------

export type WatchReleaseReason = 'away' | 'left';

/**
 * Open every slot a member holds that has not ended and overlaps [from, to) (`to` null: every one ahead), claim-first on
 * `holder_id = them`. Each released slot starting within 7 days is owed to the keepers while the org runs watches (a
 * failed mode read owes nothing: the cover still reads Nobody yet). A released slot never comes back. Never refused by
 * the mode: leaving must never be held up by the rota.
 */
export async function releaseWatchesOf(
    organizationId: string,
    userId: number,
    from: string | number | Date,
    to: string | number | Date | null,
    reason: WatchReleaseReason,
): Promise<{ released: number }> {
    if (!organizationId) throw new Error('releaseWatchesOf: organizationId is required');
    if (!isId(userId)) return { released: 0 };
    const now = Date.now();
    const fromMs = Math.max(now, msOf(from));
    const toMs = to === null ? null : msOf(to);
    if (!Number.isFinite(fromMs) || (toMs !== null && (!Number.isFinite(toMs) || toMs <= fromMs))) return { released: 0 };
    let q = supabase.from('duty_watches')
        .update({ holder_id: null, claimed_at: null })
        .eq('organization_id', organizationId)
        .eq('holder_id', userId)
        .gt('ends_at', new Date(fromMs).toISOString());
    if (toMs !== null) q = q.lt('starts_at', new Date(toMs).toISOString());
    const { data, error } = await q.select(WATCH_COLS);
    handleSupabaseError({ error, message: 'Failed to release the watches' });
    const released = ((data ?? []) as WatchRow[]).slice(0, HELD_READ_CAP);
    if (released.length === 0) return { released: 0 };
    let owesGaps = false;
    try {
        owesGaps = (await readDutySettings(organizationId)).mode === 'watches';
    } catch (err) {
        log.warn('released watches: the mode could not be read, no gaps owed', { organizationId, err });
    }
    if (owesGaps) await oweWatchGaps(organizationId, released, now);
    log.info('watches released', { organizationId, reason, released: released.length });
    await signalDuty(organizationId, 'cover');
    return { released: released.length };
}

/**
 * Leaving (a departure, a delete, a ban, a move to the Client role): every slot the member holds that has not ended is
 * opened (`releaseWatchesOf`, 'left'), each within 7 days owed as a gap. Never throws past the org check: the leaving
 * stands, and the cover reads a deleted or Client holder as a gap whatever this managed.
 */
export async function releaseWatchesOnLeaving(organizationId: string, userId: number): Promise<void> {
    if (!organizationId) throw new Error('releaseWatchesOnLeaving: organizationId is required');
    try {
        await releaseWatchesOf(organizationId, userId, Date.now(), null, 'left');
    } catch (err) {
        log.error('the watches of a member who left could not be released', { organizationId, userId, err });
    }
}

// ---------------------------------------------------------------------------
// Holders, as the cover and the header draw them
// ---------------------------------------------------------------------------

export interface HolderFacts { holder: DutyWatchHolder; eligible: boolean }

/**
 * The holders of these slots, org-scoped: a live member by id (the chip reads the roster), a deleted one by the org's
 * former-member label; `eligible` false for a deleted member and one on the Client ROLE ID (a Client never covers).
 * Throws on a failed read.
 */
export async function readHolders(organizationId: string, holderIds: readonly number[], clientRoleId: number): Promise<Map<number, HolderFacts>> {
    if (!organizationId) throw new Error('readHolders: organizationId is required');
    const ids = [...new Set(holderIds.filter(isId))];
    const out = new Map<number, HolderFacts>();
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const chunk = ids.slice(i, i + IN_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, role_id, deleted_at, former_member_no')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(IN_CHUNK);
        handleSupabaseError({ error, message: 'Failed to read watch holders' });
        for (const u of (data ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null; former_member_no: number | null }>) {
            out.set(u.id, u.deleted_at !== null
                ? { holder: { former: formerMemberLabel(organizationId, { id: u.id, organizationId, formerMemberNo: u.former_member_no }) }, eligible: false }
                : { holder: { id: u.id }, eligible: u.role_id !== clientRoleId });
        }
        for (const id of chunk) {
            if (!out.has(id)) out.set(id, { holder: { former: formerMemberLabel(organizationId, { id, organizationId, formerMemberNo: null }) }, eligible: false });
        }
    }
    return out;
}
