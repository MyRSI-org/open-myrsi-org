// =============================================================================
// The member's offered profile (member_profiles).
// =============================================================================
// Rules: lib/memberProfile.ts (callsign, lengths, the week encoding, the projection). Every write is a
// PATCH from an allowlist (never a spread), refuses over-length (never truncates), and is org-guarded
// on user_id AND organization_id. A missing row is the empty, all-hidden profile.
//
// Three writers, one table:
//   updateMyProfile   — personnel:update_profile. The member's OWN row: `userId` is the dispatcher-
//                       forced caller, never a payload field. Only the keys sent are written.
//                       clearProfileField — personnel:clear_profile_field. An officer CLEARS
//                       one field of another member's profile (never sets one), and the member
//                       is told (recordChange). deleteProfile — the member's departure
//                       (deleteUser): the self-authored words go.
//
// Realtime: `user_update { userId }` ONLY when the callsign changed (the roster carries it). An intro,
// a week or a switch is not on the roster, and a broadcast for every edit would be an "active now"
// signal on the base channel every member and Client joins.
import type { MemberProfilePatch, OwnMemberProfile, ProfileClearField } from '../../types.js';
import { supabase, handleSupabaseError, broadcastToOrg, placedClientRoleId } from './common.js';
import { toMemberProfileRow } from './mappers.js';
import { recordChange } from './personnelChanges.js';
import { SecurityDenial } from '../errors.js';
import {
    callsignProblem, isProfileClearField, isWeekDays, projectProfile,
    INTRO_MAX, WEEK_NOTE_MAX, CRAFT_MAX, LANGUAGES_MAX, LANGUAGE_MAX,
    LANGUAGES_TOO_MANY_PROBLEM, LANGUAGE_TOO_LONG_PROBLEM, LANGUAGE_REPEATED_PROBLEM, type MemberProfileRow,
} from '../memberProfile.js';
import type { Tables } from './rows.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.memberProfiles' });

/** The columns the projection reads (lib/db/mappers.ts toMemberProfileRow takes exactly these). */
export const MEMBER_PROFILE_SELECT = 'callsign, intro, intro_shown, week_days, week_note, week_shown, tz_shown, languages, languages_shown, craft, craft_shown';

/** The unique index that holds a callsign to one member of the org, case-insensitive (012). */
const CALLSIGN_UNIQUE_INDEX = 'member_profiles_org_callsign_key';

export const CALLSIGN_TAKEN_MESSAGE = 'That callsign is taken.';
// The server's sentence under the editor's "Profile not saved" toast when the fault is not the
// member's input (a read or write failed, a malformed value): what to do, not what went wrong.
export const PROFILE_NOT_SAVED_MESSAGE = 'Try again.';
export const INTRO_TOO_LONG_MESSAGE = `Keep it to ${INTRO_MAX} characters.`;
export const WEEK_NOTE_TOO_LONG_MESSAGE = `Keep the note to ${WEEK_NOTE_MAX} characters.`;
export const PLAIN_ONE_LINE_MESSAGE = 'Use one line of plain text.';
export const CRAFT_TOO_LONG_MESSAGE = `Keep your craft to ${CRAFT_MAX} characters.`;
export const OWN_PROFILE_MESSAGE = 'Edit your own profile instead.';
export const MEMBER_NOT_FOUND_MESSAGE = 'That member was not found.';

type ProfileRowWrite = Partial<Pick<Tables<'member_profiles'>,
    'callsign' | 'intro' | 'intro_shown' | 'week_days' | 'week_note' | 'week_shown' | 'tz_shown'
    | 'languages' | 'languages_shown' | 'craft' | 'craft_shown'>>;

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

// Refused, never stripped: the member sees why.
// eslint-disable-next-line no-control-regex
const NOT_PLAIN_ONE_LINE = /[\u0000-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/;

/** Length as Postgres char_length counts it (code points), so the app and 012's CHECK agree. */
const codePoints = (s: string): number => Array.from(s).length;

/**
 * A profile text (intro, week note): null clears it; a string is trimmed, blank is NULL (012 stores
 * no empty text), anything over `max` is REFUSED (never truncated), and it must be one line of plain
 * text. Anything that is neither a string nor null is refused.
 */
function profileText(v: unknown, max: number, tooLong: string): string | null {
    if (v === null) return null;
    if (typeof v !== 'string') throw new Error(PROFILE_NOT_SAVED_MESSAGE);
    const t = v.trim();
    if (t === '') return null;
    if (NOT_PLAIN_ONE_LINE.test(t)) throw new Error(PLAIN_ONE_LINE_MESSAGE);
    if (codePoints(t) > max) throw new Error(tooLong);
    return t;
}

/** A callsign: null clears it; blank is NULL; otherwise it must pass callsignProblem as stored. */
function callsignValue(v: unknown): string | null {
    if (v === null) return null;
    if (typeof v !== 'string') throw new Error(PROFILE_NOT_SAVED_MESSAGE);
    const t = v.trim();
    if (t === '') return null;
    const problem = callsignProblem(t);
    if (problem !== null) throw new Error(problem);
    return t;
}

function switchValue(v: unknown): boolean {
    if (typeof v !== 'boolean') throw new Error(PROFILE_NOT_SAVED_MESSAGE);
    return v;
}

/** The usual week: null (or 0, "no days") clears it; otherwise a valid 2-bit-a-day value. */
function weekDaysValue(v: unknown): number | null {
    if (v === null || v === 0) return null;
    if (!isWeekDays(v)) throw new Error(PROFILE_NOT_SAVED_MESSAGE);
    return v;
}

/**
 * The languages: null or an empty list clears them; otherwise each entry trimmed, a blank entry dropped, one line
 * of plain text, at most LANGUAGE_MAX characters, each once (case aside), at most LANGUAGES_MAX of them. Refused
 * in words, never cut to fit.
 */
function languagesValue(v: unknown): string[] | null {
    if (v === null) return null;
    if (!Array.isArray(v)) throw new Error(PROFILE_NOT_SAVED_MESSAGE);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of v) {
        if (typeof item !== 'string') throw new Error(PROFILE_NOT_SAVED_MESSAGE);
        const t = item.trim();
        if (t === '') continue;
        if (NOT_PLAIN_ONE_LINE.test(t)) throw new Error(PLAIN_ONE_LINE_MESSAGE);
        if (codePoints(t) > LANGUAGE_MAX) throw new Error(LANGUAGE_TOO_LONG_PROBLEM);
        const key = t.toLowerCase();
        if (seen.has(key)) throw new Error(LANGUAGE_REPEATED_PROBLEM);
        seen.add(key);
        out.push(t);
    }
    if (out.length > LANGUAGES_MAX) throw new Error(LANGUAGES_TOO_MANY_PROBLEM);
    return out.length === 0 ? null : out;
}

/**
 * The row to write from a PATCH: only the keys the caller SENT (own properties), each re-checked.
 * Unknown keys are ignored. Exported for tests; the writer is its only caller.
 */
export function profilePatchRow(patch: MemberProfilePatch): ProfileRowWrite {
    const row: ProfileRowWrite = {};
    if (!patch || typeof patch !== 'object') return row;
    if (has(patch, 'callsign')) row.callsign = callsignValue(patch.callsign);
    if (has(patch, 'intro')) row.intro = profileText(patch.intro, INTRO_MAX, INTRO_TOO_LONG_MESSAGE);
    if (has(patch, 'introShown')) row.intro_shown = switchValue(patch.introShown);
    if (has(patch, 'weekDays')) row.week_days = weekDaysValue(patch.weekDays);
    if (has(patch, 'weekNote')) row.week_note = profileText(patch.weekNote, WEEK_NOTE_MAX, WEEK_NOTE_TOO_LONG_MESSAGE);
    if (has(patch, 'weekShown')) row.week_shown = switchValue(patch.weekShown);
    if (has(patch, 'tzShown')) row.tz_shown = switchValue(patch.tzShown);
    if (has(patch, 'languages')) row.languages = languagesValue(patch.languages);
    if (has(patch, 'languagesShown')) row.languages_shown = switchValue(patch.languagesShown);
    if (has(patch, 'craft')) row.craft = profileText(patch.craft, CRAFT_MAX, CRAFT_TOO_LONG_MESSAGE);
    if (has(patch, 'craftShown')) row.craft_shown = switchValue(patch.craftShown);
    return row;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A 23505 on the org's callsign index (never the primary key). */
function isCallsignTaken(error: { code?: string; message?: string; details?: string } | null | undefined): boolean {
    if (!error || error.code !== '23505') return false;
    const text = `${error.message ?? ''} ${error.details ?? ''}`;
    return text.includes(CALLSIGN_UNIQUE_INDEX) || /lower\(callsign\)/.test(text);
}

/**
 * The profile's member: live, in THIS org, and not on the system Client role. A Client has no
 * directory entry and no profile; `personnel:` is Client-denied above the gate, and this is the
 * belt under it. Returns the member's app timezone for the offset projection.
 */
export async function readProfileMember(organizationId: string, userId: number): Promise<{ timezone: string | null } | null> {
    const { data, error } = await supabase.from('users')
        .select('id, role_id, timezone')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: PROFILE_NOT_SAVED_MESSAGE });
    if (!data) return null;
    // A Client role that cannot be placed fails closed: no profile, never one a Client might be reading.
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null || data.role_id === clientRoleId) return null;
    return { timezone: data.timezone ?? null };
}

async function readProfileRow(organizationId: string, userId: number): Promise<MemberProfileRow | null> {
    const { data, error } = await supabase.from('member_profiles')
        .select(MEMBER_PROFILE_SELECT)
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: PROFILE_NOT_SAVED_MESSAGE });
    return data ? toMemberProfileRow(data) : null;
}

/**
 * The week's YOU SAID FREE track: the member's OWN declared week, whatever `week_shown` says (it is their own), never another
 * member's. 0 when they declared none (no row, or the field empty); a failed read throws its PostgREST code alone, never the
 * message (the week answers `freeDays: null`). Only the one column the track draws.
 */
export async function readOwnWeekDays(organizationId: string, userId: number): Promise<number> {
    if (!organizationId) throw new Error('readOwnWeekDays: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('readOwnWeekDays: userId is required');
    const { data, error } = await supabase.from('member_profiles')
        .select('week_days')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) {
        const e = new Error('could not read the declared week') as Error & { code?: string };
        const code = typeof (error as { code?: unknown }).code === 'string' && /^[0-9A-Z]{2,8}$/.test((error as { code: string }).code) ? (error as { code: string }).code : null;
        if (code) e.code = code;
        throw e;
    }
    const days = (data as { week_days: unknown } | null)?.week_days;
    return typeof days === 'number' && Number.isSafeInteger(days) && days > 0 ? days : 0;
}

/** personnel:update_profile — the member's own row; returns the member's projection of the saved row. */
export async function updateMyProfile(organizationId: string, userId: number, patch: MemberProfilePatch): Promise<OwnMemberProfile> {
    if (!organizationId) throw new Error('updateMyProfile: organizationId is required');
    if (!isId(userId)) throw new Error('updateMyProfile: a member id is required');

    // Validate the whole PATCH before anything is read or written: one refused key refuses the save.
    const row = profilePatchRow(patch);

    const member = await readProfileMember(organizationId, userId);
    if (!member) {
        throw new SecurityDenial(MEMBER_NOT_FOUND_MESSAGE, {
            auditEvent: 'authz.personnel.profile_write.denied',
            fields: { organizationId, userId },
        });
    }
    const before = await readProfileRow(organizationId, userId);
    const now = new Date();
    if (Object.keys(row).length === 0) {
        return projectProfile(before, { self: true, timezone: member.timezone, now });
    }

    const stamp = { updated_at: now.toISOString(), updated_by: userId };
    let saved: MemberProfileRow | null;
    if (before) {
        const { data, error } = await supabase.from('member_profiles')
            .update({ ...row, ...stamp })
            .eq('user_id', userId)
            .eq('organization_id', organizationId)
            .select(MEMBER_PROFILE_SELECT)
            .maybeSingle();
        if (isCallsignTaken(error)) throw new Error(CALLSIGN_TAKEN_MESSAGE);
        handleSupabaseError({ error, message: PROFILE_NOT_SAVED_MESSAGE });
        saved = data ? toMemberProfileRow(data) : null;
    } else {
        // First save: the row starts at the table defaults plus the keys sent. organization_id is
        // the forced tenant, never the payload's.
        const { data, error } = await supabase.from('member_profiles')
            .insert({ user_id: userId, organization_id: organizationId, ...row, ...stamp })
            .select(MEMBER_PROFILE_SELECT)
            .maybeSingle();
        if (isCallsignTaken(error)) throw new Error(CALLSIGN_TAKEN_MESSAGE);
        handleSupabaseError({ error, message: PROFILE_NOT_SAVED_MESSAGE });
        saved = data ? toMemberProfileRow(data) : null;
    }
    if (!saved) throw new Error(PROFILE_NOT_SAVED_MESSAGE);

    if ((before?.callsign ?? null) !== (saved.callsign ?? null)) {
        broadcastToOrg(organizationId, 'user_update', { userId });
    }
    return projectProfile(saved, { self: true, timezone: member.timezone, now });
}

/**
 * personnel:clear_profile_field — an officer clears one field of another member's profile (clear
 * only). The target is a TARGET id (never dispatcher-forced), so it is asserted in-org, live and not
 * a Client before anything is written; the officer's own profile is refused (they edit it the normal
 * way). A field that is already empty OR HIDDEN changes nothing and tells nobody. Otherwise the
 * record gets a `profile` line naming the FIELD (never the words removed) and the officer, and the
 * member is told.
 */
export async function clearProfileField(
    organizationId: string,
    i: { targetUserId: number; field: ProfileClearField; clearedBy: number },
): Promise<void> {
    if (!organizationId) throw new Error('clearProfileField: organizationId is required');
    const { targetUserId, field, clearedBy } = i ?? ({} as typeof i);
    if (!isProfileClearField(field)) throw new Error('That field cannot be cleared.');
    if (!isId(clearedBy)) throw new Error('clearProfileField: the officer id is required');
    // A malformed id is a bad request, not an authorization event: refused before any lookup,
    // with no audit record (the handler answers it 400 before this runs). The cross-org denial
    // below is for a well-formed id this org does not hold.
    if (!isId(targetUserId)) throw new Error(MEMBER_NOT_FOUND_MESSAGE);
    if (targetUserId === clearedBy) throw new Error(OWN_PROFILE_MESSAGE);

    const member = await readProfileMember(organizationId, targetUserId);
    if (!member) {
        throw new SecurityDenial(MEMBER_NOT_FOUND_MESSAGE, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId, actorUserId: clearedBy },
        });
    }

    const clear: ProfileRowWrite = field === 'callsign' ? { callsign: null } : field === 'intro' ? { intro: null } : { week_note: null };
    let write = supabase.from('member_profiles')
        .update({ ...clear, updated_at: new Date().toISOString(), updated_by: clearedBy })
        .eq('user_id', targetUserId)
        .eq('organization_id', organizationId)
        .not(field, 'is', null);
    // Only what others can SEE: a hidden field is the member's alone, so the officer clears nothing
    // there, writes no line and tells nobody — exactly as for an empty one. A line for a hidden
    // field would tell every record viewer it existed. The callsign has no switch.
    if (field === 'intro') write = write.eq('intro_shown', true);
    else if (field === 'week_note') write = write.eq('week_shown', true);
    const { data, error } = await write
        .select('user_id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'That field was not cleared.' });
    if (!data) return; // nothing others can see there: no change, no line, no notice

    await recordChange({
        organizationId,
        userId: targetUserId,
        kind: 'profile',
        field,
        fromLabel: null,
        toLabel: null,
        actorUserId: clearedBy,
        source: 'profile_clear',
    });
    if (field === 'callsign') broadcastToOrg(organizationId, 'user_update', { userId: targetUserId });
    log.info('profile field cleared by an officer', { organizationId, targetUserId, actorUserId: clearedBy, field });
}

/** Departure: the member's self-authored profile goes with their account. Called by deleteUser. */
export async function deleteProfile(organizationId: string, userId: number): Promise<void> {
    if (!organizationId) throw new Error('deleteProfile: organizationId is required');
    if (!isId(userId)) throw new Error('deleteProfile: a member id is required');
    const { error } = await supabase.from('member_profiles')
        .delete()
        .eq('user_id', userId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Could not remove the profile.' });
}
