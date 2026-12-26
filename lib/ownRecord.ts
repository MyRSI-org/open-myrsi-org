// =============================================================================
// Acting on your own record: some acts lift or clear a mark that others put on a member (a conduct entry, a staff note, a
// fine, a rank, an advisory, a report on a listing). Someone else does those, except an admin: a holder of
// `admin:config:roles`, who sets what every role may do, on their own. An org's last admin has nobody above them to ask.
// The permission is the fact asked, never a role's name or tier. No office can carry it (lib/officeGrants.ts).
// Shared by the server's refusals and the screens that hide the control.
// =============================================================================

import { permissionSatisfied } from './permissionImplications.js';

export const OWN_RECORD_PERMISSION = 'admin:config:roles' as const;

export const mayActOnOwnRecord = (permissions: readonly string[] | null | undefined): boolean =>
    permissionSatisfied(permissions as string[] | null | undefined, OWN_RECORD_PERMISSION);

/** The refusals' words, one per act. */
export const OWN_RECORD_WORDS = Object.freeze({
    conduct: 'Someone else must withdraw an entry on your own record.',
    notes: 'Someone else must change the staff notes about you.',
    rank: 'Someone else must change your rank.',
    fine: 'Someone else must write off a fine you owe.',
    advisory: 'Someone else must change an advisory about you.',
    listingReport: 'Someone else must decide a report on your own listing. You can take the listing down.',
} as const);

/** A handle as compared: trimmed, no leading @, case blind. Null for none. */
export const handleKeyOf = (handle: unknown): string | null => {
    const key = typeof handle === 'string' ? handle.trim().replace(/^@/, '').trim().toLowerCase() : '';
    return key === '' ? null : key;
};
