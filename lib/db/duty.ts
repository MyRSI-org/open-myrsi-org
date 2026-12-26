/**
 * Foundation 03 — duty as a shift: the ONE owner of every `duty_shifts` read and write.
 *
 * Every state word comes from lib/duty.ts — nothing here re-derives a state from a timestamp.
 * What this module adds is the DB truth around it:
 *
 *   - the member's own three verbs (start / top up / end) and the officer's one.
 *   - THE one on-duty reading that the client header chip, the request-form warning and the
 *     roster's hero stat all show.
 *   - the board Dispatch and the roster read.
 *
 * `users.is_duty` is dual-written in the same sequence as the row on every path.
 *
 * Every org-scoped function guards `organizationId` BEFORE its first query; refusals throw
 * SecurityDenial with a dotted audit event. Every list read is ordered + capped; every
 * broadcast is id-only on the base channel (`duty_update`; Clients need the count).
 */

import { supabase, handleSupabaseError, getSystemRoles } from './common.js';
import { readKeyset, ascending, idKey, KeysetReadFailed, type KeysetPageAnswer } from './keysetRead.js';
import { chunksOf, chunkCut } from './exactReads.js';
import { getServiceTypes } from './system.js';
// Direct import, never via the lib/db.js barrel: tests that mock the barrel must still see
// the real notify call (the same rule api/actions/finances.ts records).
import { notify, resolveNotifications } from './notifications.js';
// The crew half. A cycle by design (dutyCrews reads the shift helpers below); each side calls the other only inside
// functions, never at load.
import {
    afterMembershipsEnded, elementIdsOfShifts, releaseWindowStart, syncElementHull, readBoardElements, seesElements,
    dissolveCrewsForMode, signalDuty, type ElementViewer,
} from './dutyCrews.js';
import { toDutyShift } from './mappers.js';
import type { Tables } from './rows.js';
import { isAway } from './absences.js';
import { findActiveBan } from './bans.js';
import { userHoldsPermission } from './permissionHolders.js';
// The watch a start names, the gap a start resolves, and the board's own watch line. A cycle by design, as dutyCrews
// (each side calls the other only inside functions, never at load).
import { assertWatchInOrg, resolveGapOnStart } from './dutyWatches.js';
import { mayReadCover, readMyWatch, weekDutyInstant, weekDutyRows } from './dutyCover.js';
import { WATCH_WORDS, watchEnded, watchStartOpen } from '../dutyWatch.js';
import { SecurityDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { ACTIVE_REQUEST_STATUSES } from '../requestStates.js';
import { startRead } from '../startRead.js';
import type { DutyBoard, DutyMode, DutyModePreview, DutyPresence, DutyShiftState, DutyShiftWire } from '../../types.js';
import { applyMinuteDue, shiftExpiryDue } from './sweeps/minuteDue.js';
import {
    LAPSED_VISIBLE_MS, CAPABILITY_MAX,
    dutySettingsOf, isLive, shiftState, presenceBucket, shiftEndsAt,
    capabilityOptions, boundShiftText, modeAtLeast, BRING_ON_WORDS,
} from '../duty.js';

// The substrate's constants, re-exported so the server side reads them off the barrel.
export { DEFAULT_SHIFT_MS, LAPSED_VISIBLE_MS, dutyModeOf } from '../duty.js';
export type { DutyMode } from '../../types.js';

const log = baseLog.child({ module: 'db.duty' });

/**
 * The one column list every duty_shifts read uses (read-parity: the by-member read, the board and
 * the top-up's returned row can never drift). `created_at` is deliberately absent — the wire has
 * `startedAt`, and a second "when" invites a caller to trust the wrong one. So are `channel` and
 * `location`: going on duty asks only for the role, and an older row's words in those columns are
 * never read again.
 */
export const DUTY_SHIFT_SELECT = 'id, organization_id, user_id, capability, started_at, ends_at, topped_up_at, ended_at, ended_reason, cleared_by';

/** A duty_shifts row as DUTY_SHIFT_SELECT returns it. */
export type DutyShiftRow = Pick<
    Tables<'duty_shifts'>,
    'id' | 'organization_id' | 'user_id' | 'capability' | 'started_at' | 'ends_at'
    | 'topped_up_at' | 'ended_at' | 'ended_reason' | 'cleared_by'
>;

/** The role is the only thing a member says when going on duty; or the watch they hold (its id, from the wire). */
export interface StartShiftInput {
    organizationId: string;
    userId: number;
    capability?: string | null;
    watchId?: unknown;
}

/** The later of two instants (a top-up never shortens a shift: a watch's end may lie past three hours on). */
const laterIso = (a: string, b: string): string => (Date.parse(a) >= Date.parse(b) ? a : b);

// ---------------------------------------------------------------------------
// The live set is one row per member (the partial unique index), so the roster ceiling
// from lib/db/users.ts bounds every per-org read here; a set that is small by
// construction, with the same ceiling as a safety net, not a boundary.
// ---------------------------------------------------------------------------
const ROSTER_SCAN_LIMIT = 10000;
const SWEEP_SCAN_LIMIT = 10000;
// Open requests in one org — tens, rarely hundreds. The tasked lookup is one !inner embed
// query over them, so the cap bounds a multi-embed scan on the shared pool.
const OPEN_REQUEST_SCAN_LIMIT = 2000;
// Org reference lists (specialisation names): tens at most.
const REF_LIST_LIMIT = 500;
// The strip runs before the cap so a tag-stuffed value is measured after the tags are gone;
// this only bounds the strip itself — the real limit is the field's own cap.
const TEXT_SCAN_MAX = 4000;

/**
 * Every row one duty read matches, in id order, keyset-paged past PostgREST's 1,000-row cut (one `.limit(10_000)`
 * was answered with 1,000 rows and nothing said so). Past `cap` it refuses: a count, a board or a tasked set built
 * on part of the rows is a wrong answer, so the reader says "could not tell" instead.
 */
async function readAllById<T extends { id: string }>(
    what: string,
    cap: number,
    page: (afterId: string | null, size: number, withCount: boolean) => PromiseLike<KeysetPageAnswer<T>>,
): Promise<T[]> {
    const read = await readKeyset<T, string>({ what, cap, keyOf: (r) => idKey<string>(r), compare: ascending, page });
    if (read.saturated) throw new KeysetReadFailed(what, 'over_cap');
    return read.rows;
}

const byEndsAt = (a: { ends_at: string; id: string }, b: { ends_at: string; id: string }): number =>
    ascending(a.ends_at, b.ends_at) || ascending(a.id, b.id);

/** A responder on an ACTIVE request is Tasked — the one set every surface reads (lib/requestStates.ts). */
const OPEN_REQUEST_STATUSES: readonly string[] = ACTIVE_REQUEST_STATUSES;

/**
 * The perms that may read the presence bucket ("presence bucketed to dispatch-class perms
 * only"). Ladder-aware like hasAnyStaffViewPerm, so a holder of an implying perm agrees
 * with every other gate.
 */
const DISPATCH_CLASS_PERMS: readonly string[] = ['request:dispatch', 'request:triage', 'operations:manage'];

export function isDispatchClass(permissions: readonly string[] | null | undefined): boolean {
    if (!permissions || permissions.length === 0) return false;
    return DISPATCH_CLASS_PERMS.some((p) => permissionSatisfied(permissions, p));
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

const clockOf = (row: Pick<DutyShiftRow, 'ends_at' | 'ended_at' | 'ended_reason'>) =>
    ({ endsAt: row.ends_at, endedAt: row.ended_at, endedReason: row.ended_reason });

/** The member's open row (ended_at IS NULL) — at most one, by the partial unique index. */
export async function openShiftFor(organizationId: string, userId: number): Promise<DutyShiftRow | null> {
    if (!organizationId) throw new Error('openShiftFor: organizationId is required');
    const { data, error } = await supabase
        .from('duty_shifts')
        .select(DUTY_SHIFT_SELECT)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('ended_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read duty shift' });
    return (data as unknown as DutyShiftRow | null) ?? null;
}

/**
 * Record the clock's verdict on an open row whose ends_at has passed (a member or officer
 * acting on it first must not turn "the clock did it" into a decision nobody made).
 */
async function closeAsExpired(organizationId: string, row: Pick<DutyShiftRow, 'id' | 'ends_at'>): Promise<void> {
    const ending = await endingElements(organizationId, [row.id]);
    const { error } = await supabase
        .from('duty_shifts')
        .update({ ended_at: row.ends_at, ended_reason: 'expired' })
        .eq('id', row.id)
        .eq('organization_id', organizationId)
        .is('ended_at', null);
    handleSupabaseError({ error, message: 'Failed to close expired duty shift' });
    await afterMembershipsEnded(organizationId, ending.elementIds, ending.since);
}

/**
 * The elements of the memberships a shift-ending write is about to end, read BEFORE it (031's duty_shift_closed
 * releases the leaver's own hull and an emptied element's), and the window start afterMembershipsEnded reads releases
 * from. A failed read is logged and signals nothing: it never refuses the end.
 */
async function endingElements(organizationId: string, shiftIds: readonly string[]): Promise<{ elementIds: string[]; since: string }> {
    const since = releaseWindowStart();
    try {
        return { elementIds: await elementIdsOfShifts(organizationId, shiftIds), since };
    } catch (err) {
        log.warn('duty memberships could not be read before an end', { organizationId, err });
        return { elementIds: [], since };
    }
}

/** A top-up moves the shift's element hull to the new stand-down time (never shorter). Best-effort. */
async function followTopUp(organizationId: string, shiftId: string): Promise<void> {
    try {
        const [elementId] = await elementIdsOfShifts(organizationId, [shiftId]);
        await syncElementHull(organizationId, elementId ?? null);
    } catch (err) {
        log.warn('the element hull could not follow a top-up', { organizationId, err });
    }
}

/** The dual-written legacy flag — written right after the row moves, on every path. */
async function mirrorDutyFlag(organizationId: string, userId: number, isDuty: boolean): Promise<void> {
    const { error } = await supabase
        .from('users')
        .update({ is_duty: isDuty })
        .eq('id', userId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to mirror duty flag' });
}

/**
 * Stamp the heartbeat when the member presses on / tops up, so a fresh shift never reads
 * Quiet before the browser's own heartbeat (at most one per ~5 min) has fired.
 */
async function touchPresence(organizationId: string, userId: number, nowIso: string): Promise<void> {
    const { error } = await supabase
        .from('user_presence')
        .upsert({ user_id: userId, organization_id: organizationId, last_active_at: nowIso }, { onConflict: 'user_id' });
    if (error) log.warn('duty presence touch failed', { organizationId, userId, err: error });
}

/**
 * The capability as typed: strip tags and control characters, collapse whitespace, then apply
 * the field's cap. Over-length is refused, not truncated — the member typed it and should be
 * told, not silently cut.
 */
function boundField(value: unknown, max: number, field: string): string | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw new Error(`${field} must be text`);
    return boundShiftText(stripHtmlSingleLine(value, TEXT_SCAN_MAX), max, field);
}

/**
 * The capability must be one of the org's own words (canvas 10a): an active service type, or —
 * for an org with none — a specialisation. Anything else is refused: the roster's capability
 * column and the dispatch filter read this text, so it must be a word the org recognises.
 */
export async function resolveCapability(organizationId: string, raw: unknown): Promise<string | null> {
    if (!organizationId) throw new Error('resolveCapability: organizationId is required');
    const given = boundField(raw, CAPABILITY_MAX, 'capability');
    if (given === null) return null;
    const options = await dutyCapabilityWords(organizationId);
    const wanted = given.toLowerCase();
    const match = options.find((o) => o.toLowerCase() === wanted);
    if (!match) throw new Error('Unknown capability');
    return match;
}

/** A failed read of the org's capability words: the write refuses, never taking it as "the org has none". */
export const CAPABILITY_READ_FAILED = "Couldn't check the org's capabilities. Try again.";

/** The org's own words for what a member can be on duty as (canvas 10a), as the bot's autocomplete lists them (lenient: getServiceTypes is safeFetch). */
export async function dutyCapabilityOptions(organizationId: string): Promise<string[]> {
    if (!organizationId) throw new Error('dutyCapabilityOptions: organizationId is required');
    return capabilityWordsOver(organizationId, await getServiceTypes(organizationId));
}

/**
 * The same words read STRICTLY, for every write that checks, carries or copies a capability (`resolveCapability`, a
 * watch's start, a repeated week): a failed service-types or specialisations read throws CAPABILITY_READ_FAILED, so a
 * word is dropped as retired only when the read is known good.
 */
export async function dutyCapabilityWords(organizationId: string): Promise<string[]> {
    if (!organizationId) throw new Error('dutyCapabilityWords: organizationId is required');
    const { data, error } = await supabase
        .from('service_types')
        .select('name, is_active')
        .eq('organization_id', organizationId)
        .order('name', { ascending: true })
        .limit(REF_LIST_LIMIT);
    handleSupabaseError({ error, message: CAPABILITY_READ_FAILED });
    const types = ((data || []) as Array<Pick<Tables<'service_types'>, 'name' | 'is_active'>>)
        .map((t) => ({ name: t.name, isActive: t.is_active !== false }));
    try {
        return await capabilityWordsOver(organizationId, types);
    } catch {
        throw new Error(CAPABILITY_READ_FAILED);
    }
}

/** The org's active service types in its own words; an org with none, its specialisations (a failed read of those throws). */
async function capabilityWordsOver(organizationId: string, serviceTypes: ReadonlyArray<{ name: string; isActive?: boolean }>): Promise<string[]> {
    const options = capabilityOptions(serviceTypes, null);
    if (options.length > 0) return options;
    const { data, error } = await supabase
        .from('specialization_tags')
        .select('name')
        .eq('organization_id', organizationId)
        .order('name', { ascending: true })
        .limit(REF_LIST_LIMIT);
    handleSupabaseError({ error, message: 'Failed to read specialisations' });
    return capabilityOptions(null, (data || []) as Array<Pick<Tables<'specialization_tags'>, 'name'>>);
}

/** The lapsed row's capability, if the org still has that word; null (a plain on) otherwise. A failed read of the words refuses (never a drop). */
async function carryCapability(organizationId: string, previous: string | null): Promise<string | null> {
    if (previous === null) return null;
    try {
        return await resolveCapability(organizationId, previous);
    } catch (e) {
        if (e instanceof Error && e.message === 'Unknown capability') return null;
        throw e;
    }
}

/** A positive integer id, from a number or a string of digits — never Number()'s coercions (true → 1, [7] → 7, '0x7' → 7). */
function parseUserId(raw: unknown): number | null {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
}

/** The duty mode and timeout off brandingConfig, by their JSON paths: what dutySettingsOf reads, under its own names. */
export const DUTY_SETTINGS_SELECT = 'dutyMode:value->dutyMode, dutyTimeoutMinutes:value->dutyTimeoutMinutes';

/**
 * The org's duty mode and timeout. STRICT: a failed settings read throws, so every write that reads it refuses (the mode read
 * strictly at every new write). Only getDutyReading keeps its fail-open (the request form). It reads the two fields of the one key
 * both live in (`->`, each its JSON type kept), never the rest of brandingConfig (its terms among it). No settings table (42P01)
 * is the defaults, as getAllSettings has it.
 */
export async function readDutySettings(organizationId: string): Promise<{ mode: DutyMode; timeoutMinutes: number }> {
    if (!organizationId) throw new Error('readDutySettings: organizationId is required');
    const { data, error } = await supabase
        .from('settings')
        .select(DUTY_SETTINGS_SELECT)
        .eq('organization_id', organizationId)
        .eq('key', 'brandingConfig')
        .maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to get settings' });
    // A value that is no object answers null for both fields, which dutySettingsOf reads as the defaults, as it read that value.
    return dutySettingsOf(data ?? null);
}

/**
 * Drop rows held by anyone the reading must not count: a member no longer in the org, a
 * soft-deleted one, or the system Client role (a Client cannot start a shift — the namespace
 * refuses them — so this is belt and braces, keyed on the ROLE ID as isClientCaller is, never
 * on a name or a tier). One filter for the count AND the board, so they cannot disagree. A Client role that cannot be
 * placed throws: the reading is not taken (getDutyReading says unknown), never counted with Clients in.
 */
async function onlyEligible<T extends { user_id: number }>(organizationId: string, rows: T[]): Promise<T[]> {
    if (rows.length === 0) return rows;
    const ids = [...new Set(rows.map((r) => r.user_id))];
    const sysRoles = await getSystemRoles(organizationId);
    const clientRoleId = sysRoles?.client?.id;
    if (typeof clientRoleId !== 'number') throw new Error('the Client role cannot be placed, so the duty reading is not taken');
    // In chunks, one row per id, so no response is cut at 1,000 members.
    const eligible = new Set<number>();
    for (const chunk of chunksOf(ids)) {
        const q = (head: boolean) => supabase
            .from('users')
            .select('id', head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .is('deleted_at', null)
            .neq('role_id', clientRoleId);
        const { data, error } = await q(false).order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read duty members' });
        if (await chunkCut(data, chunk.length, () => q(true))) throw new Error('the duty members read came back cut, so the reading is not taken');
        for (const u of (data || []) as Array<Pick<Tables<'users'>, 'id'>>) eligible.add(u.id);
    }
    return rows.filter((r) => eligible.has(r.user_id));
}

/**
 * Who is Tasked: a responder on an open request. ONE query, org-scoped on the parent row
 * (`service_requests.organization_id` — request_responders has no org column of its own; the
 * !inner embed filtered to the live members restricts the parent set and lists only them).
 */
async function taskedUserIds(organizationId: string, userIds: number[]): Promise<Set<number>> {
    if (userIds.length === 0) return new Set();
    // keyset-paged. One read stopped at 1,000 open requests, so a responder on a later one read as not Tasked.
    type TaskedRow = { id: string; responders: Array<{ user_id: number }> | null };
    const requests = await readAllById<TaskedRow>('service_requests tasked', OPEN_REQUEST_SCAN_LIMIT, (after, size, withCount) => {
        let q = supabase
            .from('service_requests')
            .select('id, responders:request_responders!inner(user_id)', withCount ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId)
            .in('status', OPEN_REQUEST_STATUSES)
            .in('responders.user_id', userIds);
        if (after !== null) q = q.gt('id', after);
        return q.order('id', { ascending: true }).limit(size) as unknown as PromiseLike<KeysetPageAnswer<TaskedRow>>;
    });
    const tasked = new Set<number>();
    for (const req of requests) {
        for (const r of req.responders || []) tasked.add(r.user_id);
    }
    return tasked;
}

/**
 * The heartbeat, read ONLY to age the live rows into a bucket (online is not duty). The
 * timestamps never leave this function.
 */
async function lastActiveByUser(organizationId: string, userIds: number[]): Promise<Map<number, string | null>> {
    const out = new Map<number, string | null>();
    if (userIds.length === 0) return out;
    // In chunks, one heartbeat row per member, so no response is cut at 1,000.
    for (const chunk of chunksOf([...new Set(userIds)])) {
        const q = (head: boolean) => supabase
            .from('user_presence')
            .select('user_id, last_active_at', head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId)
            .in('user_id', chunk);
        const { data, error } = await q(false).order('user_id', { ascending: true }).limit(chunk.length);
        if (error || await chunkCut(data, chunk.length, () => q(true))) {
            // A missing heartbeat reads as Quiet (lib/duty.ts) — the honest default, never "fresh".
            log.warn('duty presence read failed', { organizationId, err: error });
            return new Map();
        }
        for (const row of (data || []) as Array<Pick<Tables<'user_presence'>, 'user_id' | 'last_active_at'>>) {
            out.set(row.user_id, row.last_active_at ?? null);
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * BOLA guard for a client-supplied target id: the member must be in the caller's org and not
 * deleted. Lives here (not users.ts) so users.ts may import this module without a cycle.
 */
export async function assertUserInOrg(organizationId: string, userId: number): Promise<void> {
    if (!organizationId) throw new Error('assertUserInOrg: organizationId is required');
    const { data, error } = await supabase
        .from('users')
        .select('id')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to look up user' });
    if (!data) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId },
        });
    }
}

// ---------------------------------------------------------------------------
// The member's verbs
// ---------------------------------------------------------------------------

/**
 * Go on duty — for three hours, for this capability. The role is the only thing asked: a `channel` or `location` on
 * the payload is not on the allowlist, so it is never stored. While a row is live this is a top-up (same id,
 * `started_at` untouched, the capability replaced when given) — pressing twice is not two shifts. After a lapse it is
 * a NEW row (the kit; "Start again starts a NEW lease; nothing revives the old one").
 */
export async function startShift(input: StartShiftInput): Promise<DutyShiftRow> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('startShift: organizationId is required');
    // A watch id from the wire is this org's before anything is read through it.
    const watch = input.watchId === undefined || input.watchId === null ? null : await assertWatchInOrg(organizationId, input.watchId, userId);
    const { mode } = await readDutySettings(organizationId);
    if (mode === 'off') {
        // An org with duty off never claims to be answering. Hidden in the UI; refused here.
        throw new SecurityDenial('This org does not run shifts.', {
            auditEvent: 'authz.duty_mode_off.denied',
            fields: { organizationId, userId },
        });
    }
    const now = Date.now();
    if (watch) {
        // Only its holder, from 30 minutes before it starts to its end; the mode read strictly.
        if (mode !== 'watches') throw new Error(WATCH_WORDS.noRota);
        if (watch.holder_id !== userId) throw new Error(WATCH_WORDS.notYours);
        const slot = { startsAt: watch.starts_at, endsAt: watch.ends_at };
        if (watchEnded(slot, now)) throw new Error(WATCH_WORDS.ended);
        if (!watchStartOpen(slot, now)) throw new Error(WATCH_WORDS.notOpenYet);
    }
    // A watch's capability is what the shift covers; a slot that names none, or one the org has since retired, leaves the member's own.
    const watchCapability = watch?.capability != null ? await carryCapability(organizationId, watch.capability) : null;
    const capability = watchCapability !== null
        ? watchCapability
        : input.capability === undefined ? undefined : await resolveCapability(organizationId, input.capability);

    const nowIso = new Date(now).toISOString();
    // A watch's shift runs to the slot's end; any other start, the fixed three hours.
    const endsAt = watch ? watch.ends_at : shiftEndsAt(now).toISOString();
    const open = await openShiftFor(organizationId, userId);
    const carried: { capability?: string | null } = {};

    let row: DutyShiftRow | null = null;
    if (open && isLive(clockOf(open), now)) {
        const { data, error } = await supabase
            .from('duty_shifts')
            .update({
                // Already on duty: a top-up that extends, never shortens.
                ends_at: laterIso(open.ends_at, endsAt),
                topped_up_at: nowIso,
                ...(capability !== undefined ? { capability } : {}),
            })
            .eq('id', open.id)
            .eq('organization_id', organizationId)
            .is('ended_at', null)
            .select(DUTY_SHIFT_SELECT)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to top up duty shift' });
        row = (data as unknown as DutyShiftRow | null) ?? null;
        // null = the row ended between the read and the write. The member pressed on; a
        // fresh row below is what they asked for.
        if (row) await followTopUp(organizationId, row.id);
    } else if (open) {
        await closeAsExpired(organizationId, open);
        // "Start again" is the same shift again: the lapsed row's role carries over when the caller
        // names none. A capability the org has since retired downgrades to a plain on — a refusal
        // here would strand the member for the lapsed hour with no other way on.
        if (capability === undefined) carried.capability = await carryCapability(organizationId, open.capability);
    }

    if (!row) {
        const { data, error } = await supabase
            .from('duty_shifts')
            .insert({
                organization_id: organizationId,
                user_id: userId,
                capability: capability ?? carried.capability ?? null,
                started_at: nowIso,
                ends_at: endsAt,
            })
            .select(DUTY_SHIFT_SELECT)
            .single();
        handleSupabaseError({ error, message: 'Failed to start duty shift' });
        row = data as unknown as DutyShiftRow;
    }

    await mirrorDutyFlag(organizationId, userId, true);
    await touchPresence(organizationId, userId, nowIso);
    // Any start by a member who holds a running slot resolves that slot's gap (they went on duty for it).
    await resolveGapOnStart(organizationId, userId, now);
    await signalDuty(organizationId);
    return row;
}

/** Another three hours from now on the LIVE row — the Extend the header's Lease offers. */
export async function topUpShift({ organizationId, userId }: { organizationId: string; userId: number }): Promise<DutyShiftRow> {
    if (!organizationId) throw new Error('topUpShift: organizationId is required');
    const { mode } = await readDutySettings(organizationId);
    if (mode === 'off') {
        throw new SecurityDenial('This org does not run shifts.', {
            auditEvent: 'authz.duty_mode_off.denied',
            fields: { organizationId, userId },
        });
    }
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const open = await openShiftFor(organizationId, userId);
    if (!open || !isLive(clockOf(open), now)) throw new Error('No live shift to top up');

    const { data, error } = await supabase
        .from('duty_shifts')
        // Never shorter: a watch's shift may already run past three hours on.
        .update({ ends_at: laterIso(open.ends_at, shiftEndsAt(now).toISOString()), topped_up_at: nowIso })
        .eq('id', open.id)
        .eq('organization_id', organizationId)
        .is('ended_at', null)
        .select(DUTY_SHIFT_SELECT)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to top up duty shift' });
    if (!data) throw new Error('No live shift to top up');
    await followTopUp(organizationId, open.id);

    await mirrorDutyFlag(organizationId, userId, true);
    await touchPresence(organizationId, userId, nowIso);
    await signalDuty(organizationId);
    return data as unknown as DutyShiftRow;
}

/**
 * The member goes off. Idempotent: nothing live ⇒ false, no throw. Never reads the mode —
 * turning duty off destroys nothing and must not strand anyone on a row they cannot end.
 */
export async function endShift({ organizationId, userId }: { organizationId: string; userId: number }): Promise<boolean> {
    if (!organizationId) throw new Error('endShift: organizationId is required');
    const now = Date.now();
    const open = await openShiftFor(organizationId, userId);
    if (!open) return false;
    if (!isLive(clockOf(open), now)) {
        // The clock decided before the member did.
        await closeAsExpired(organizationId, open);
        await mirrorDutyFlag(organizationId, userId, false);
        await signalDuty(organizationId);
        return false;
    }
    const ending = await endingElements(organizationId, [open.id]);
    const { data, error } = await supabase
        .from('duty_shifts')
        .update({ ended_at: new Date(now).toISOString(), ended_reason: 'off' })
        .eq('id', open.id)
        .eq('organization_id', organizationId)
        .is('ended_at', null)
        .select('id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to end duty shift' });
    await mirrorDutyFlag(organizationId, userId, false);
    if (!data) return false;
    await afterMembershipsEnded(organizationId, ending.elementIds, ending.since);
    await signalDuty(organizationId);
    return true;
}

// ---------------------------------------------------------------------------
// The officer's verb
// ---------------------------------------------------------------------------

/**
 * An officer clears a member's shift — attributed (`cleared_by`) and the member is told, as an
 * fyi with a GENERIC body. The target is a client-supplied id, so it is asserted in-org BEFORE
 * anything is written. Refuses self: a member ends their own shift with endShift. Never reads
 * the mode. Nothing live ⇒ null, and nobody is told.
 */
export async function clearShift(
    { organizationId, targetUserId: rawTarget, clearedBy }: { organizationId: string; targetUserId: number; clearedBy: number },
): Promise<DutyShiftRow | null> {
    if (!organizationId) throw new Error('clearShift: organizationId is required');
    // `targetUserId` is the one field the dispatcher does not force: coerce before comparing,
    // or a string '5' slips past the self check and the in-org assert alike.
    const targetUserId = parseUserId(rawTarget);
    if (targetUserId === null) throw new Error('targetUserId must be a positive integer');
    if (targetUserId === clearedBy) throw new Error('Use end shift to go off duty yourself.');
    await assertUserInOrg(organizationId, targetUserId);

    const now = Date.now();
    const open = await openShiftFor(organizationId, targetUserId);
    if (!open) return null;
    if (!isLive(clockOf(open), now)) {
        await closeAsExpired(organizationId, open);
        await mirrorDutyFlag(organizationId, targetUserId, false);
        await signalDuty(organizationId);
        return null;
    }
    const ending = await endingElements(organizationId, [open.id]);
    const { data, error } = await supabase
        .from('duty_shifts')
        .update({ ended_at: new Date(now).toISOString(), ended_reason: 'cleared', cleared_by: clearedBy })
        .eq('id', open.id)
        .eq('organization_id', organizationId)
        .is('ended_at', null)
        .select(DUTY_SHIFT_SELECT)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to clear duty shift' });
    await mirrorDutyFlag(organizationId, targetUserId, false);
    const row = (data as unknown as DutyShiftRow | null) ?? null;
    if (!row) return null;

    await afterMembershipsEnded(organizationId, ending.elementIds, ending.since);
    await signalDuty(organizationId);
    // The ONE notice this module writes. fyi; nobody resolves it (no notice on start /
    // top-up / end / expiry / quiet; the header's Lease IS the offer).
    await notify({
        organizationId,
        to: { users: [targetUserId] },
        kind: 'fyi',
        category: 'ops_duty',
        source: 'duty',
        sourceId: row.id,
        type: 'duty_cleared',
        title: 'Your duty was cleared',
        body: 'An officer ended your shift.',
        link: 'member-record',
        metadata: { clearedBy },
    }).catch((err) => log.warn('duty clear notice failed', { organizationId, targetUserId, err }));
    return row;
}

/**
 * The bring-on target: a live member of this org. Another org's id, or none, is a SecurityDenial (one message, so the
 * read is no oracle); a Client by the Client ROLE ID, a departed member, a banned one and one who cannot end a shift
 * are refused in ONE word, so the refusal never tells the desk which. The Client role not placed, the ban or the
 * permission not checkable, refuses (fail closed).
 */
async function assertBringOnTarget(organizationId: string, targetUserId: number, actorId: number): Promise<void> {
    const { data, error } = await supabase
        .from('users')
        .select('id, role_id, departed_at')
        .eq('id', targetUserId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to look up user' });
    const target = data as Pick<Tables<'users'>, 'id' | 'role_id' | 'departed_at'> | null;
    if (!target) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId: actorId, targetUserId },
        });
    }
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof clientRoleId !== 'number') throw new Error(BRING_ON_WORDS.unplaced);
    if (target.role_id === clientRoleId || target.departed_at !== null) throw new Error(BRING_ON_WORDS.notMember);
    if (await findActiveBan(organizationId, { userId: targetUserId })) throw new Error(BRING_ON_WORDS.notMember);
    let mayEnd: boolean;
    try {
        mayEnd = await userHoldsPermission(organizationId, targetUserId, 'user:toggle_duty');
    } catch (err) {
        log.warn('bring-on: the target permission read failed', { organizationId, targetUserId, err });
        throw new Error(BRING_ON_WORDS.unplaced, { cause: err });
    }
    if (!mayEnd) throw new Error(BRING_ON_WORDS.notMember);
}

/**
 * A dispatcher (`duty:bring_on`, request:dispatch) brings another member of the org on duty, for the default length and
 * the capability the dispatcher picks. A NORMAL start: the same row duty:start writes (no column says who; the start
 * trigger makes the solo, as for any start), the member's heartbeat untouched. Refused in words with nothing written:
 * the actor names themselves (that is duty:start), the mode is Off, the target is not a live member
 * (assertBringOnTarget), away today, or already on duty (never a silent top-up). Then ONE audit record (actor, member,
 * shift id) and the member told through notify(), generic with a deep link and no actor-chosen text. No owed work: they
 * end it with their normal End. The clear, the officer's stand-down and this are the only writes to another member's
 * duty.
 */
export async function bringOnShift(
    { organizationId, targetUserId: rawTarget, actorId, capability: rawCapability }:
    { organizationId: string; targetUserId: unknown; actorId: number; capability?: unknown },
): Promise<{ shiftId: string; endsAt: string }> {
    if (!organizationId) throw new Error('bringOnShift: organizationId is required');
    // `targetUserId` is not dispatcher-forced: coerce before comparing, as clearShift does.
    const targetUserId = parseUserId(rawTarget);
    if (targetUserId === null) throw new Error('targetUserId must be a positive integer');
    if (targetUserId === actorId) throw new Error(BRING_ON_WORDS.self);
    const { mode } = await readDutySettings(organizationId);
    if (mode === 'off') throw new Error(BRING_ON_WORDS.off);
    await assertBringOnTarget(organizationId, targetUserId, actorId);
    if (await isAway(organizationId, targetUserId)) throw new Error(BRING_ON_WORDS.away);
    const capability = rawCapability === undefined ? null : await resolveCapability(organizationId, rawCapability);

    const now = Date.now();
    const open = await openShiftFor(organizationId, targetUserId);
    if (open && isLive(clockOf(open), now)) throw new Error(BRING_ON_WORDS.alreadyOn);
    // The clock's verdict first, as any start records it.
    if (open) await closeAsExpired(organizationId, open);

    const { data, error } = await supabase
        .from('duty_shifts')
        .insert({
            organization_id: organizationId,
            user_id: targetUserId,
            capability,
            started_at: new Date(now).toISOString(),
            ends_at: shiftEndsAt(now).toISOString(),
        })
        .select('id, ends_at')
        .single();
    // Two desks at once: the one-open-row index lets one in; the other reads the same words as the read above.
    if (error?.code === '23505') throw new Error(BRING_ON_WORDS.alreadyOn);
    handleSupabaseError({ error, message: 'Failed to start duty shift' });
    const row = data as Pick<DutyShiftRow, 'id' | 'ends_at'>;

    await mirrorDutyFlag(organizationId, targetUserId, true);
    // Brought on while holding a running slot covers it, so its gap is resolved (by the desk that brought them on).
    await resolveGapOnStart(organizationId, targetUserId, now, actorId);
    await signalDuty(organizationId);
    securityAudit({ event: 'duty.brought_on', outcome: 'allowed', organizationId, actorUserId: actorId, targetUserId, shiftId: row.id });
    await notify({
        organizationId,
        to: { users: [targetUserId] },
        kind: 'fyi',
        category: 'ops_duty',
        source: 'duty',
        sourceId: row.id,
        type: 'duty_brought_on',
        title: 'You are on duty',
        body: 'A dispatcher brought you on duty.',
        link: 'roster',
    }).catch((err) => log.warn('bring-on notice failed', { organizationId, targetUserId, err }));
    return { shiftId: row.id, endsAt: row.ends_at };
}

// ---------------------------------------------------------------------------
// The readings
// ---------------------------------------------------------------------------

/**
 * THE one on-duty reading: live rows, one per member, held by eligible members; 0 when the
 * org's duty mode is off. Called from getMainState and the `duty` subset, so the header chip,
 * the request-form warning and the roster stat cannot disagree.
 *
 * `opts.mode`: a caller that already holds the org's duty mode from its OWN narrow settings
 * read — the anonymous projection reads `brandingConfig` through the two-key
 * getPublicSettings, never the encrypted rows — passes it in, and this reading then selects
 * nothing from `settings` at all. Without it the reading takes the mode itself, as the authed
 * board does.
 *
 * Fails OPEN to 0 on a DB error (log.warn): the request form must never 500 on this, and
 * "nobody on duty" is the safe direction — it warns rather than inventing availability.
 */
export async function getDutyReading(organizationId: string, opts: { mode?: DutyMode } = {}): Promise<{ mode: DutyMode; onDutyCount: number; unknown?: true }> {
    if (!organizationId) throw new Error('getDutyReading: organizationId is required');
    try {
        const mode = opts.mode ?? (await readDutySettings(organizationId)).mode;
        if (mode === 'off') return { mode, onDutyCount: 0 };
        const nowIso = new Date().toISOString();
        const shifts = await readAllById<Pick<Tables<'duty_shifts'>, 'id' | 'user_id'>>('duty_shifts live', ROSTER_SCAN_LIMIT, (after, size, withCount) => {
            let q = supabase
                .from('duty_shifts')
                .select('id, user_id', withCount ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId)
                .is('ended_at', null)
                .gt('ends_at', nowIso);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        });
        const live = await onlyEligible(organizationId, shifts);
        return { mode, onDutyCount: live.length };
    } catch (err) {
        // The surfaces that read this degrade to "nobody" — but the reading was NOT taken,
        // and a writer that would record it as a fact (a queued reason on a request, "no
        // units were on duty when this arrived") must be able to tell the two apart.
        log.warn('duty reading failed', { organizationId, err });
        return { mode: 'availability', onDutyCount: 0, unknown: true };
    }
}

/**
 * The board: live rows plus rows the clock ended within LAPSED_VISIBLE_MS (Dispatch sees
 * "Lapsed · ended HH:MM · not cleared by anyone"), each carrying its computed state. Viewer
 * projection happens HERE, not in the subset handler:
 *   - `shifts` is [] for a viewer without user:toggle_duty (a Client gets the reading only),
 *     and the board says so with `shiftsWithheld: true` — never an empty list that reads as
 *     none.
 *   - a failed read answers `unknown: true`, never a bare "nobody on duty".
 *   - `presence` rides only for dispatch-class viewers, only on live rows, suppressed
 *     while tasked — and the wire row never carries the heartbeat timestamp.
 * Mode off ⇒ the reading is 0 and the list is empty. Ended rows are kept seven days, then
 * deleted by platform_daily (lib/db/sweeps/retention.ts) — the board only ever reads the
 * last LAPSED_VISIBLE_MS of them.
 *
 * In Elements mode and above the board also carries `elements` (crews and solos,
 * lib/db/dutyCrews.ts readBoardElements), projected per viewer: withheld for a viewer without
 * user:toggle_duty or dispatch class, for a Client by the Client ROLE ID whatever the role holds,
 * and for everyone when the caller could not place the Client role (`opts.clientRoleId` absent or
 * null: fail closed). A failed element read says `elementsUnknown`; the reading still stands.
 *
 * `opts.settings`: the duty settings off a settings blob the caller's own answer already read (the boot, `main`), so the
 * board reads none. Without it the board reads them itself.
 */
export async function getDutyBoard(
    organizationId: string,
    viewer: ElementViewer | null | undefined,
    opts: { clientRoleId?: number | null; settings?: { mode: DutyMode; timeoutMinutes: number } } = {},
): Promise<DutyBoard> {
    if (!organizationId) throw new Error('getDutyBoard: organizationId is required');
    const perms = viewer?.permissions ?? [];
    const seesPresence = isDispatchClass(perms);
    // The rows go to anyone who may hold a shift (the roster is theirs) and to anyone who
    // dispatches (the board exists for them) — a dispatch desk role without the member
    // baseline must not read a blank board under a non-zero count.
    const canSeeShifts = permissionSatisfied(perms, 'user:toggle_duty') || seesPresence;
    try {
        const { mode, timeoutMinutes } = opts.settings ?? await readDutySettings(organizationId);
        if (mode === 'off') return { mode, onDutyCount: 0, shifts: [] };

        const now = Date.now();
        const sinceIso = new Date(now - LAPSED_VISIBLE_MS).toISOString();
        // Each read keyset-paged past the 1,000-row cut, then put back in end order.
        const pageOf = (lapsed: boolean) => (after: string | null, size: number, withCount: boolean) => {
            let q = supabase
                .from('duty_shifts')
                .select(DUTY_SHIFT_SELECT, withCount ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId);
            q = lapsed ? q.eq('ended_reason', 'expired').gt('ended_at', sinceIso) : q.is('ended_at', null);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size) as unknown as PromiseLike<KeysetPageAnswer<DutyShiftRow>>;
        };
        const [openRows, expiredRows] = await Promise.all([
            readAllById<DutyShiftRow>('duty_shifts open', ROSTER_SCAN_LIMIT, pageOf(false)),
            readAllById<DutyShiftRow>('duty_shifts lapsed', ROSTER_SCAN_LIMIT, pageOf(true)),
        ]);
        const read = [...openRows.sort(byEndsAt), ...expiredRows.sort(byEndsAt)];
        // Who is Tasked and the heartbeat are asked beside the eligibility read, for every live holder read (a holder it then
        // drops is kept out of both below). Judged after it, so its failure is still the board's; when it fails, or drops every
        // live holder, what they sent is spent and never judged: a read the answer does not need is not its failure.
        const readLiveIds = read.filter((r) => isLive(clockOf(r), now)).map((r) => r.user_id);
        const taskedSide = startRead(() => taskedUserIds(organizationId, readLiveIds));
        const heartbeatSide = seesPresence ? startRead(() => lastActiveByUser(organizationId, readLiveIds)) : null;
        const rows = await onlyEligible(organizationId, read);

        const liveIds = rows.filter((r) => isLive(clockOf(r), now)).map((r) => r.user_id);
        const liveSet = new Set(liveIds);
        let taskedRead = new Set<number>();
        let heartbeatRead = new Map<number, string | null>();
        if (liveIds.length > 0) {
            // A wider Tasked read that failed (the scan cap counts the dropped holders' requests too) is asked again of the
            // eligible alone, so the read the board was always judged on still decides.
            const dropped = liveIds.length < readLiveIds.length;
            [taskedRead, heartbeatRead] = await Promise.all([
                taskedSide.catch((err: unknown) => {
                    if (!dropped) throw err;
                    return taskedUserIds(organizationId, liveIds);
                }),
                heartbeatSide ?? heartbeatRead,
            ]);
        }
        const tasked = new Set([...taskedRead].filter((id) => liveSet.has(id)));
        const heartbeat = new Map([...heartbeatRead].filter(([id]) => liveSet.has(id)));

        const shifts: DutyShiftWire[] = [];
        let onDutyCount = 0;
        for (const row of rows) {
            // "Start again" leaves the lapsed row inside its window beside the new live one; a
            // new lease supersedes it (the kit: nothing revives the old one), and every client
            // reader takes the member's FIRST row — so the lapsed one must not be on the wire.
            if (row.ended_at !== null && liveSet.has(row.user_id)) continue;
            const isTasked = tasked.has(row.user_id);
            const state: DutyShiftState | null = shiftState(clockOf(row), now, isTasked);
            if (state === null) continue;   // history: neither live nor visibly lapsed
            if (state !== 'lapsed') onDutyCount += 1;
            const wire: DutyShiftWire = { ...toDutyShift(row), state };
            if (seesPresence && state !== 'lapsed') {
                const presence: DutyPresence = presenceBucket(heartbeat.get(row.user_id) ?? null, timeoutMinutes, now, isTasked);
                wire.presence = presence;
            }
            shifts.push(wire);
        }
        shifts.sort((a, b) => a.endsAt.localeCompare(b.endsAt));
        // The elements, Elements mode and above, projected per viewer (see the comment above).
        const board: DutyBoard = canSeeShifts
            ? { mode, onDutyCount, shifts }
            // A stripped board SAYS it was stripped. An empty list here is not "nobody on duty" but
            // "not yours to see"; the count beside it is still the one reading.
            : { mode, onDutyCount, shifts: [], shiftsWithheld: true };
        if (modeAtLeast(mode, 'elements')) {
            const clientRoleId = opts.clientRoleId;
            if (!seesElements(viewer, clientRoleId) || typeof clientRoleId !== 'number') {
                board.elementsWithheld = true;
            } else {
                try {
                    const live = rows.filter((r) => isLive(clockOf(r), now))
                        .map((r) => ({ id: r.id, user_id: r.user_id, capability: r.capability, ends_at: r.ends_at }));
                    board.elements = await readBoardElements(organizationId, viewer ?? {}, live, tasked, clientRoleId);
                } catch (err) {
                    log.warn('duty board elements failed', { organizationId, err });
                    board.elementsUnknown = true;
                }
            }
        }
        // Watches mode: the viewer's own watch line, only for a viewer who may read the cover and never a Client by
        // the Client ROLE ID (a role the read cannot place answers unknown, never a guess).
        if (mode === 'watches' && typeof viewer?.id === 'number' && mayReadCover(perms)) {
            const clientRoleId = opts.clientRoleId;
            if (typeof clientRoleId !== 'number') {
                board.myWatchUnknown = true;
            } else if (viewer.roleId !== clientRoleId) {
                try {
                    const mine = await readMyWatch(organizationId, viewer.id, clientRoleId, now);
                    if (mine) board.myWatch = mine;
                } catch (err) {
                    log.warn('duty board watch failed', { organizationId, err });
                    board.myWatchUnknown = true;
                }
            }
        }
        return board;
    } catch (err) {
        // The board could not be read. `unknown` says no reading was taken; the zeros stay only so a
        // reader that ignores the flag still degrades the safe way.
        log.warn('duty board failed', { organizationId, err });
        return { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true };
    }
}

// ---------------------------------------------------------------------------
// The mode flip
// ---------------------------------------------------------------------------

/**
 * Re-derive the legacy flag after the org's duty mode changes. Off hides the surface and keeps
 * the history — the live rows stay, but `is_duty` is a derived read and every reader still on
 * it (search, the admin roster, the record chip) must stop claiming anyone is on duty while
 * the org "does not run shifts". Availability puts the flag back for whoever is still live.
 * One event-only signal either way.
 */
export async function reconcileDutyFlags(organizationId: string): Promise<{ mode: DutyMode; onDuty: number }> {
    if (!organizationId) throw new Error('reconcileDutyFlags: organizationId is required');
    const { mode } = await readDutySettings(organizationId);
    const nowIso = new Date().toISOString();
    // keyset-paged. A read cut at 1,000 put the flag back for the first 1,000 live members and cleared the rest's.
    const live = await readAllById<Pick<DutyShiftRow, 'id' | 'user_id'>>('duty_shifts live', ROSTER_SCAN_LIMIT, (after, size, withCount) => {
        let q = supabase
            .from('duty_shifts')
            .select('id, user_id', withCount ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId)
            .is('ended_at', null)
            .gt('ends_at', nowIso);
        if (after !== null) q = q.gt('id', after);
        return q.order('id', { ascending: true }).limit(size);
    });
    const liveIds = [...new Set(live.map((r) => r.user_id))].sort((a, b) => a - b);

    if (mode === 'off' || liveIds.length === 0) {
        const off = await supabase
            .from('users')
            .update({ is_duty: false })
            .eq('organization_id', organizationId)
            .eq('is_duty', true);
        handleSupabaseError({ error: off.error, message: 'Failed to clear duty flags' });
    } else {
        const on = await supabase
            .from('users')
            .update({ is_duty: true })
            .eq('organization_id', organizationId)
            .in('id', liveIds)
            .eq('is_duty', false);
        handleSupabaseError({ error: on.error, message: 'Failed to restore duty flags' });
        const off = await supabase
            .from('users')
            .update({ is_duty: false })
            .eq('organization_id', organizationId)
            .eq('is_duty', true)
            .not('id', 'in', `(${liveIds.join(',')})`);
        handleSupabaseError({ error: off.error, message: 'Failed to clear stale duty flags' });
    }
    await signalDuty(organizationId);
    return { mode, onDuty: mode === 'off' ? 0 : liveIds.length };
}

/** Resolved by every path, the mode lowered below watches one. */
export const DUTY_WATCH_GAP_SOURCE = 'duty_watch';
export const DUTY_WATCH_GAP_TYPE = 'duty_watch_gap';

/**
 * The mode flip (today's reconcileDutyFlags with the crew and watch halves), run by `admin:update_branding_config`
 * whenever the blob carries `dutyMode`. It reconciles to the mode now set, so it needs no "from" and a re-run changes
 * nothing.
 *   - below Elements (Availability or Off): every live crew stands down `mode` (each member back to a solo of their
 *     own) and every held element booking is released (`stood_down`), each released hull signalled;
 *   - below Watches (Elements, Availability or Off): the open gap rows resolve `system:mode_changed` (no slot is
 *     written below watches: the cover is hidden and the tick skips the org).
 *   - then the legacy flag, as reconcileDutyFlags always did. Live shifts are kept on every path; nothing is deleted.
 */
export async function reconcileDutyMode(organizationId: string): Promise<{ mode: DutyMode; onDuty: number; crewsStoodDown: number }> {
    if (!organizationId) throw new Error('reconcileDutyMode: organizationId is required');
    const { mode } = await readDutySettings(organizationId);
    let crewsStoodDown = 0;
    if (!modeAtLeast(mode, 'elements')) crewsStoodDown = (await dissolveCrewsForMode(organizationId)).crews;
    if (!modeAtLeast(mode, 'watches')) {
        await resolveNotifications({
            organizationId, source: DUTY_WATCH_GAP_SOURCE, scope: 'group', types: [DUTY_WATCH_GAP_TYPE],
            resolvedBy: { by: 'system', reason: 'mode_changed' },
        });
    }
    const flags = await reconcileDutyFlags(organizationId);
    return { ...flags, crewsStoodDown };
}

/** The open gap rows the preview reads (distinct slots); a read at the cap cannot say how many. */
const PREVIEW_GAP_READ_CAP = 1000;
const PREVIEW_IN_CHUNK = 200;

/**
 * `duty_mode_preview` (the console's mode setting, admin:config:branding; Client-refused): what lowering the mode would
 * end — live crews and the members in them, the slots in the next seven days, the open gaps (distinct slots owed to the
 * keepers). Counted in SQL (head counts); `{ unavailable: true }` when any of it could not be read, never zeros.
 */
export async function getDutyModePreview(organizationId: string): Promise<DutyModePreview> {
    if (!organizationId) throw new Error('getDutyModePreview: organizationId is required');
    try {
        const now = new Date();
        const weekOn = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        const [crewsRes, slotsRes, gapsRes] = await Promise.all([
            supabase.from('duty_elements')
                .select('id')
                .eq('organization_id', organizationId)
                .eq('kind', 'crew')
                .is('stood_down_at', null)
                .order('id', { ascending: true })
                .limit(PREVIEW_GAP_READ_CAP),
            supabase.from('duty_watches')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .gte('starts_at', now.toISOString())
                .lt('starts_at', weekOn.toISOString()),
            supabase.from('notifications')
                .select('source_id')
                .eq('organization_id', organizationId)
                .eq('source', DUTY_WATCH_GAP_SOURCE)
                .eq('type', DUTY_WATCH_GAP_TYPE)
                .eq('kind', 'action')
                .is('resolved_at', null)
                .order('source_id', { ascending: true })
                .limit(PREVIEW_GAP_READ_CAP),
        ]);
        if (crewsRes.error || slotsRes.error || gapsRes.error || typeof slotsRes.count !== 'number') return { unavailable: true };
        const crewIds = ((crewsRes.data ?? []) as Array<{ id: string }>).map((c) => c.id);
        const gapRows = (gapsRes.data ?? []) as Array<{ source_id: string | null }>;
        // A read at the cap may have been cut, so it cannot say how many.
        if (crewIds.length >= PREVIEW_GAP_READ_CAP || gapRows.length >= PREVIEW_GAP_READ_CAP) return { unavailable: true };
        let crewMembers = 0;
        for (let i = 0; i < crewIds.length; i += PREVIEW_IN_CHUNK) {
            const { count, error } = await supabase.from('duty_element_members')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .in('element_id', crewIds.slice(i, i + PREVIEW_IN_CHUNK))
                .is('left_at', null);
            if (error || typeof count !== 'number') return { unavailable: true };
            crewMembers += count;
        }
        const openGaps = new Set(gapRows.map((g) => g.source_id).filter((s): s is string => !!s)).size;
        return { liveCrews: crewIds.length, crewMembers, slotsNext7Days: slotsRes.count, openGaps };
    } catch (err) {
        log.warn('duty mode preview failed', { organizationId, err });
        return { unavailable: true };
    }
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/** Which of `userIds` still hold an open shift (one open row per member), or null when a chunk could not be read. */
async function stillOnShift(organizationId: string, userIds: readonly number[]): Promise<Set<number> | null> {
    const keep = new Set<number>();
    for (const chunk of chunksOf(userIds)) {
        const q = (head: boolean) => supabase
            .from('duty_shifts')
            .select('user_id', head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .is('ended_at', null);
        const { data, error } = await q(false).order('user_id', { ascending: true }).limit(chunk.length);
        if (error || await chunkCut(data, chunk.length, () => q(true))) return null;
        for (const r of (data || []) as Array<Pick<Tables<'duty_shifts'>, 'user_id'>>) keep.add(r.user_id);
    }
    return keep;
}

/**
 * The `duty_cleanup` cron body (expiry is read-time everywhere — every reader already treats
 * a past ends_at as not on duty; this only RECORDS the verdict and mirrors the legacy flag).
 * Platform-wide. Status-guarded per row, so a member who ended or an officer who cleared the
 * row in the same second wins and a re-run touches nothing. ONE id-less `{ sweep: true }`
 * broadcast per org touched.
 *
 * lib/db/sweeps/retention.ts runDutyCleanup). Never a shift id: duty is never logged as activity.
 *
 * `more`: this run left shifts for the next (its read reached SWEEP_SCAN_LIMIT, or a write failed), so duty_cleanup's
 * five-minute backstop runs it again the next minute rather than five on (lib/cronBackstop.ts).
 */
export async function expireShifts(now: Date = new Date()): Promise<{ orgs: number; expired: number; expiredByOrg: Record<string, number>; more: boolean }> {
    // Keyset-paged (one read stopped at 1,000 rows a tick). Past SWEEP_SCAN_LIMIT the rest wait for the next tick.
    type Candidate = Pick<Tables<'duty_shifts'>, 'id' | 'organization_id' | 'user_id' | 'ends_at'>;
    const read = await readKeyset<Candidate, string>({
        what: 'duty_shifts expiring', cap: SWEEP_SCAN_LIMIT, keyOf: (r) => idKey<string>(r), compare: ascending,
        page: (after, size, withCount) => {
            // shiftExpiryDue: live, its clock run out (the definition the minute's due question asks too, lib/db/sweeps/minuteDue.ts).
            let q = applyMinuteDue(supabase
                .from('duty_shifts')
                .select('id, organization_id, user_id, ends_at', withCount ? { count: 'exact' } : undefined), shiftExpiryDue(now.getTime()));
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        },
    });
    if (read.saturated) log.warn('duty expiry: more expiring shifts than one tick reads; the rest wait for the next', { cap: SWEEP_SCAN_LIMIT });
    const candidates = read.rows.sort(byEndsAt);

    // The elements whose memberships this expiry ends, read per org BEFORE it, so the hulls 031's trigger releases
    // are signalled after (the bulk expiry is one of the shift-ending writers).
    const shiftsByOrg = new Map<string, string[]>();
    for (const row of candidates) shiftsByOrg.set(row.organization_id, [...(shiftsByOrg.get(row.organization_id) ?? []), row.id]);
    const endingByOrg = new Map<string, { elementIds: string[]; since: string }>();
    for (const [organizationId, shiftIds] of shiftsByOrg) endingByOrg.set(organizationId, await endingElements(organizationId, shiftIds));

    const byOrg = new Map<string, Set<number>>();
    const expiredByOrg: Record<string, number> = {};
    let expired = 0;
    let more = read.saturated;
    for (const row of candidates) {
        const { data: done, error: updErr } = await supabase
            .from('duty_shifts')
            .update({ ended_at: row.ends_at, ended_reason: 'expired' })
            .eq('id', row.id)
            .eq('organization_id', row.organization_id)
            .is('ended_at', null)
            .select('id')
            .maybeSingle();
        if (updErr) {
            log.error('duty shift expiry failed', { organizationId: row.organization_id, shiftId: row.id, err: updErr });
            more = true;
            continue;
        }
        if (!done) continue;   // somebody decided first — their reason stands
        expired += 1;
        expiredByOrg[row.organization_id] = (expiredByOrg[row.organization_id] ?? 0) + 1;
        const orgUsers = byOrg.get(row.organization_id) ?? new Set<number>();
        orgUsers.add(row.user_id);
        byOrg.set(row.organization_id, orgUsers);
    }

    for (const [organizationId, userIds] of byOrg) {
        try {
            // A member who started again in the same tick holds a new open row; their flag stays. Read in chunks, and
            // a chunk that fails clears no flag on a guess.
            const keep = await stillOnShift(organizationId, [...userIds]);
            if (keep === null) log.error('duty flag mirror skipped after expiry: the open shifts could not be read', { organizationId });
            const offIds = keep === null ? [] : [...userIds].filter((id) => !keep.has(id));
            if (offIds.length > 0) {
                const { error: flagErr } = await supabase
                    .from('users')
                    .update({ is_duty: false })
                    .eq('organization_id', organizationId)
                    .in('id', offIds)
                    .eq('is_duty', true);
                if (flagErr) log.error('duty flag mirror failed after expiry', { organizationId, err: flagErr });
            }
            const ending = endingByOrg.get(organizationId);
            if (ending) await afterMembershipsEnded(organizationId, ending.elementIds, ending.since);
            await signalDuty(organizationId);
        } catch (err) {
            log.error('duty expiry per-org step failed', { organizationId, err });
        }
    }
    return { orgs: byOrg.size, expired, expiredByOrg, more };
}

// ── The week ────────────────────────────────────────────────────────────────────

/** The viewer's own live shift as the week draws it ("On duty" until its end). */
export interface WeekShiftRow { id: string; capability: string | null; startedAt: string; endsAt: string }

/**
 * The week's `shift`: the viewer's OWN live shift (open, not past its end: the row the board draws as on duty) when it
 * overlaps the window, through DUTY_SHIFT_SELECT (read parity with openShiftFor). Never another member's shift and never an
 * ended one: a week of past shifts is a presence log. At most one (the partial unique index). Strict: a failed read throws
 * its PostgREST code alone.
 */
export async function readWeekShift(organizationId: string, viewerId: number, ask: { from: string; to: string; nowMs: number }): Promise<WeekShiftRow | null> {
    if (!organizationId) throw new Error('readWeekShift: organizationId is required');
    if (!Number.isSafeInteger(viewerId) || viewerId <= 0) throw new Error('readWeekShift: a viewer is required');
    const from = weekDutyInstant(ask.from, 'start');
    const to = weekDutyInstant(ask.to, 'end');
    const now = weekDutyInstant(new Date(ask.nowMs).toISOString(), 'clock');
    const rows = weekDutyRows<DutyShiftRow>(await supabase.from('duty_shifts').select(DUTY_SHIFT_SELECT)
        .eq('organization_id', organizationId).eq('user_id', viewerId).is('ended_at', null)
        .gt('ends_at', now > from ? now : from).lt('started_at', to)
        .order('started_at', { ascending: true }).limit(1), 'your shift');
    const row = rows.find((r) => r.user_id === viewerId && r.ended_at === null);
    return row ? { id: row.id, capability: row.capability, startedAt: row.started_at, endsAt: row.ends_at } : null;
}
