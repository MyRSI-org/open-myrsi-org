// =============================================================================
// What the delete dialog is told before the member confirms
// =============================================================================
// The last person who can manage roles MAY delete their account; the dialog warns first and points
// at the server settings, where the org owner can give the role to someone else. The server's
// `user:check_delete_self` (lib/db/users.ts checkDeleteSelf) answers one of three words, and it is
// advice, never a gate: `deleteSelf` itself reads no holder list and is never refused.
//
//   last      the caller holds admin:config:roles and nobody else does (a complete answer)
//   not_last  the caller does not hold it, or someone else in sight does
//   unknown   a read failed, or a capped answer showed nobody else — "could not tell"
//
// Pure, imports nothing: the server writes the answer and the dialog reads it with the same words.

export const ROLES_ADMIN_STANDINGS = ['last', 'not_last', 'unknown'] as const;
export type RolesAdminStanding = typeof ROLES_ADMIN_STANDINGS[number];

/** `user:check_delete_self`'s answer. */
export interface DeleteSelfCheck { rolesAdmin: RolesAdminStanding }

/**
 * The action the session sends. One name for both sides: tests/checkDeleteSelfDispatch.test.ts
 * proves the dispatcher registers exactly it, so a typo cannot turn every answer into a silent
 * 'unknown'.
 */
export const CHECK_DELETE_SELF_ACTION = 'user:check_delete_self';

/**
 * The dialog's landing guard for that answer. Anything but one of the three words (a missing or
 * malformed body, a rejected read, a timeout) is 'unknown', never 'not_last': silence must never
 * read as "someone else can manage roles".
 */
export function rolesAdminStandingOf(res: unknown): RolesAdminStanding {
    if (!res || typeof res !== 'object') return 'unknown';
    const word = (res as { rolesAdmin?: unknown }).rolesAdmin;
    return typeof word === 'string' && (ROLES_ADMIN_STANDINGS as readonly string[]).includes(word)
        ? word as RolesAdminStanding
        : 'unknown';
}
