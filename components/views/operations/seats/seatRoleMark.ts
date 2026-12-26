import { DEFAULT_ROLE_TENTHS, roleKeyOf, seatRoleText, weightWords, type SeatRoleWeight } from '../../../../lib/operations/splitBasis';

/**
 * "not in your list · ×1" for a typed role the org's seat-role list does not hold, matched as the server matches it
 * (seatRoleText, then roleKeyOf). Nothing for an empty role, while the list is unread (null: never a claim the screen
 * cannot make) or when the org has no list (then every role weighs ×1 and the mark would sit on every seat).
 */
export function unlistedRoleMark(typed: string, roles: readonly SeatRoleWeight[] | null | undefined): string | null {
    const words = seatRoleText(typed);
    if (!words || !roles || roles.length === 0) return null;
    const key = roleKeyOf(words);
    return roles.some((r) => roleKeyOf(r.label) === key) ? null : `not in your list · ${weightWords(DEFAULT_ROLE_TENTHS)}`;
}
