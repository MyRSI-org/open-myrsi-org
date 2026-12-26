import { useCallback, useMemo } from 'react';
import { useDataCore } from '../contexts/DataCoreContext';
import type { MemberProfilePatch, OwnMemberProfile, ProfileClearField } from '../types';
import { isProfileClearField } from '../lib/memberProfile';
import { isOwnProfile } from '../components/views/personnel/profile/profileModel';

/**
 * The two profile writes.
 *
 * `personnel:update_profile` is a PATCH on the member's OWN profile: the dispatcher forces the
 * actor, so the payload names no member, and only the keys handed in are sent (an unsent key is
 * never written — the editor sends one card's keys per save). `personnel:clear_profile_field` is
 * an officer clearing another member's callsign, intro or week note (clear only; the server
 * asserts the target in-org, refuses self and a Client, and tells the member who did it).
 *
 * Both return plain promises and toast nothing: the caller owns its words. A refusal carries the
 * server's sentence; `profileRefusal` reads it without the transport's "(ref: …)".
 */

/** The patch's keys, in the order the payload is built. The payload is rebuilt from these, never spread. */
export const PROFILE_PATCH_KEYS = [
    'callsign', 'intro', 'introShown', 'weekDays', 'weekNote', 'weekShown', 'tzShown',
    'languages', 'languagesShown', 'craft', 'craftShown',
] as const;

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const textOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const intOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v));
const textsOrNull = (v: unknown): v is string[] | null => v === null || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

/**
 * The payload for one save: exactly the allowlisted keys the patch carries, each of its own type.
 * Anything else — another member's id, an unknown key, a mistyped value — is not sent.
 */
export function profilePatchPayload(patch: MemberProfilePatch): MemberProfilePatch {
    const out: MemberProfilePatch = {};
    if (!patch || typeof patch !== 'object') return out;
    if (has(patch, 'callsign') && textOrNull(patch.callsign)) out.callsign = patch.callsign;
    if (has(patch, 'intro') && textOrNull(patch.intro)) out.intro = patch.intro;
    if (has(patch, 'introShown') && typeof patch.introShown === 'boolean') out.introShown = patch.introShown;
    if (has(patch, 'weekDays') && intOrNull(patch.weekDays)) out.weekDays = patch.weekDays;
    if (has(patch, 'weekNote') && textOrNull(patch.weekNote)) out.weekNote = patch.weekNote;
    if (has(patch, 'weekShown') && typeof patch.weekShown === 'boolean') out.weekShown = patch.weekShown;
    if (has(patch, 'tzShown') && typeof patch.tzShown === 'boolean') out.tzShown = patch.tzShown;
    // The languages as a whole list (a copy, never the caller's array), the craft line, and their two switches.
    if (has(patch, 'languages') && textsOrNull(patch.languages)) out.languages = patch.languages === null ? null : [...patch.languages];
    if (has(patch, 'languagesShown') && typeof patch.languagesShown === 'boolean') out.languagesShown = patch.languagesShown;
    if (has(patch, 'craft') && textOrNull(patch.craft)) out.craft = patch.craft;
    if (has(patch, 'craftShown') && typeof patch.craftShown === 'boolean') out.craftShown = patch.craftShown;
    return out;
}

/** A refused write in the words to show, and the reference to quote when it was not a refusal in words. */
export function profileRefusal(e: unknown): { message: string; requestId?: string } {
    const err = (e && typeof e === 'object' ? e : {}) as { code?: unknown; body?: { message?: unknown }; requestId?: unknown };
    const bodyMessage = typeof err.body?.message === 'string' && err.body.message.trim() ? err.body.message.trim() : null;
    // A renderable refusal (a code + its sentence) is shown as the server wrote it.
    if (typeof err.code === 'string' && bodyMessage) return { message: bodyMessage };
    const requestId = typeof err.requestId === 'string' && err.requestId ? err.requestId : undefined;
    let message = bodyMessage ?? (e instanceof Error ? e.message : '');
    // The transport appends "(ref: …)" to the sentence; the toast carries the reference on its own.
    if (requestId) message = message.replace(` (ref: ${requestId})`, '');
    message = message.trim();
    return { message: message || 'Try again.', ...(requestId ? { requestId } : {}) };
}

export interface ProfileActions {
    /**
     * Saves the member's own profile. Resolves with the profile the server returned when it is one
     * (else null — the caller's refetch shows the result). An empty patch sends nothing.
     */
    updateProfile: (patch: MemberProfilePatch) => Promise<OwnMemberProfile | null>;
    /** Clears one field of ANOTHER member's profile (officers; `admin:user:update`). */
    clearProfileField: (targetUserId: number, field: ProfileClearField) => Promise<void>;
}

export function useProfileActions(): ProfileActions {
    const { rpcAction } = useDataCore();

    const updateProfile = useCallback(async (patch: MemberProfilePatch): Promise<OwnMemberProfile | null> => {
        const payload = profilePatchPayload(patch);
        if (Object.keys(payload).length === 0) return null;
        const result: unknown = await rpcAction('personnel:update_profile', payload);
        return isOwnProfile(result) ? result : null;
    }, [rpcAction]);

    const clearProfileField = useCallback(async (targetUserId: number, field: ProfileClearField): Promise<void> => {
        if (!Number.isSafeInteger(targetUserId) || targetUserId < 1) throw new RangeError('clearProfileField: a member id');
        if (!isProfileClearField(field)) throw new RangeError('clearProfileField: callsign, intro or week_note');
        await rpcAction('personnel:clear_profile_field', { targetUserId, field });
    }, [rpcAction]);

    return useMemo(() => ({ updateProfile, clearProfileField }), [updateProfile, clearProfileField]);
}
