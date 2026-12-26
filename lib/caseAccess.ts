// caseAccess, pure: the ONE answer to "what of this case may this member see", used by every path that returns case
// content. Four levels: full the case and its file (canWrite says whether they may act on it); row the register's
// Restricted row: kind, subject, stage, owner, age; no content; withheld "A case exists": its place and age only (a
// Sealed case, or a recused reader's row); none not listed at all. The rules, in the order they bind.
//   0. A Client (by the system Client ROLE ID) or a departed member gets none, whatever they hold or are listed on (a
//      departed member sits on the Client role; lib/db/caseAccess.ts answers both true when it cannot place them).
//   1. The subject (or an application's applicant) gets none: being the subject outranks every permission, the access
//      list and break glass included (15c). Their own view is a separate projection.
//   2. A reader is: the owner, a member on the access list, the break-glass actor while they still hold hr:case:break_glass (the glass row and the
//      read-only list row it wrote stay as the audit and open nothing without it), a break-glass holder on a case referred to command, an
//      hr:recruiter (by the ladder), and on a ban appeal an admin:user:ban holder. Without one of these: none.
//   3. A caseworker reads a Routine case in full, a Restricted one as its row, a Sealed one withheld. An admin:user:ban
//      holder reads a Routine or Restricted appeal in full (v15's reach), a Sealed one withheld.
//   4. Recusal caps any reader at withheld. The override (hr:case:override_recusal, held, with its row) lifts it, but
//      never for a party (the subject or the complainant).

import { permissionSatisfied } from './permissionImplications.js';
import {
    BAN_APPEAL_PERMISSION, BREAK_GLASS_PERMISSION, OVERRIDE_RECUSAL_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION,
    type CaseKind, type CaseOutcome, type CaseTier,
} from './peopleOps.js';
import { isParty, overrideCovers, type RecusalReason } from './recusal.js';

export const CASE_ACCESS_LEVELS = ['full', 'row', 'withheld', 'none'] as const;
export type CaseAccessLevel = typeof CASE_ACCESS_LEVELS[number];

/** Why the level is what it is (for the audit and the screen's words; never sent with a withheld row's payload). */
export type CaseAccessWhy =
    | 'client' | 'departed' | 'subject' | 'party' | 'recused' | 'override'
    | 'owner' | 'access_list' | 'break_glass' | 'referral' | 'caseworker' | 'ban_reader'
    | 'restricted' | 'sealed' | 'no_access';

/** The viewer, as lib/db/caseAccess.ts reads them for this case. `permissions` is the RESOLVED set. */
export interface CaseViewer {
    userId: number;
    permissions: readonly string[];
    /** On the org's system Client role, by ROLE ID (true when the role cannot be placed). */
    isClient: boolean;
    /** users.departed_at is set, or the member row is gone or soft-deleted. */
    departed: boolean;
    /** Their OPEN hr_case_access row on this case, or null. */
    access: { canWrite: boolean } | null;
    /** They broke glass on this case (an hr_case_glass row of theirs). */
    brokeGlass: boolean;
    /** They overrode their recusal on this case (an hr_case_overrides row of theirs). */
    overrode: boolean;
    /** recusalOf's answer for them on this case (empty: not recused). */
    recusal: readonly RecusalReason[];
}

/** The case columns the answer reads. */
export interface CaseAccessRow {
    kind: CaseKind;
    sensitivity: CaseTier;
    /** assigned_recruiter_id. */
    ownerId: number | null;
    subjectUserId: number | null;
    /** linked_user_id: an application's applicant. */
    applicantUserId: number | null;
    complainantUserId: number | null;
    outcome: CaseOutcome | null;
}

export interface CaseAccess {
    level: CaseAccessLevel;
    canWrite: boolean;
    why: CaseAccessWhy;
}

const RANK: Record<CaseAccessLevel, number> = { none: 0, withheld: 1, row: 2, full: 3 };
const better = (a: CaseAccess, b: CaseAccess): CaseAccess =>
    RANK[b.level] > RANK[a.level] || (RANK[b.level] === RANK[a.level] && b.canWrite && !a.canWrite) ? b : a;

const NONE: CaseAccess = Object.freeze({ level: 'none', canWrite: false, why: 'no_access' });

export function caseAccess(viewer: CaseViewer, caseRow: CaseAccessRow): CaseAccess {
    const me = viewer.userId;
    // 0. A Client or a departed member reads no case: the access list and break glass included.
    if (viewer.isClient) return { level: 'none', canWrite: false, why: 'client' };
    if (viewer.departed) return { level: 'none', canWrite: false, why: 'departed' };
    // 1. The subject outranks every permission.
    if (me === caseRow.subjectUserId || me === caseRow.applicantUserId) return { level: 'none', canWrite: false, why: 'subject' };

    const held = viewer.permissions;
    const caseworker = permissionSatisfied(held, PEOPLE_OPS_CASEWORK_PERMISSION);
    const banReader = caseRow.kind === 'ban_appeal' && permissionSatisfied(held, BAN_APPEAL_PERMISSION);

    // 2 and 3. The best of the reader's paths.
    let got: CaseAccess = NONE;
    if (caseRow.ownerId === me && (caseworker || banReader)) got = better(got, { level: 'full', canWrite: true, why: 'owner' });
    // Break glass's read lasts only while they still hold hr:case:break_glass, as the override below does: the glass row and the
    // read-only list row it wrote stay as the audit (a glass breaker's read-only list row is always that row, as lib/db/hrCases.ts
    // actingAccess reads it), and a member who lost the permission reads what their other paths give.
    const glassHeld = permissionSatisfied(held, BREAK_GLASS_PERMISSION);
    const listRow = viewer.access && !(viewer.brokeGlass && !viewer.access.canWrite && !glassHeld) ? viewer.access : null;
    if (listRow) got = better(got, { level: 'full', canWrite: listRow.canWrite, why: 'access_list' });
    if (caseRow.outcome === 'referred_command' && permissionSatisfied(held, BREAK_GLASS_PERMISSION)) {
        got = better(got, { level: 'full', canWrite: true, why: 'referral' });
    }
    if (viewer.brokeGlass && glassHeld) got = better(got, { level: 'full', canWrite: false, why: 'break_glass' });
    if (banReader) {
        got = better(got, caseRow.sensitivity === 'sealed'
            ? { level: 'withheld', canWrite: false, why: 'sealed' }
            : { level: 'full', canWrite: true, why: 'ban_reader' });
    }
    if (caseworker) {
        got = better(got, caseRow.sensitivity === 'routine' ? { level: 'full', canWrite: true, why: 'caseworker' }
            : caseRow.sensitivity === 'restricted' ? { level: 'row', canWrite: false, why: 'restricted' }
                : { level: 'withheld', canWrite: false, why: 'sealed' });
    }
    if (got.level === 'none') return got;

    // 4. Recusal caps every reader at withheld; the override lifts it, never for a party.
    const party = isParty(viewer.recusal) || (caseRow.complainantUserId !== null && me === caseRow.complainantUserId);
    if (party) return { level: 'withheld', canWrite: false, why: 'party' };
    if (viewer.recusal.length > 0) {
        const lifted = viewer.overrode && overrideCovers(viewer.recusal) && permissionSatisfied(held, OVERRIDE_RECUSAL_PERMISSION);
        if (!lifted) return { level: 'withheld', canWrite: false, why: 'recused' };
        return { ...got, why: 'override' };
    }
    return got;
}

/**
 * The ONE viewer a withheld row tells why: withheld for recusal alone, holding hr:case:override_recusal, every reason
 * one the override lifts (overrideCovers: never a party), and the override would raise them above withheld (a Sealed
 * case they read withheld anyway, or a reader path they lack, is not lifted, so it stays the plain withheld row).
 * Everyone else's withheld row is unchanged. Pure: what caseAccess answers with the override's row in place.
 */
export function overrideWouldLift(viewer: CaseViewer, caseRow: CaseAccessRow, access: CaseAccess): boolean {
    if (access.level !== 'withheld' || access.why !== 'recused') return false;
    if (!permissionSatisfied(viewer.permissions, OVERRIDE_RECUSAL_PERMISSION)) return false;
    if (!overrideCovers(viewer.recusal)) return false;
    return RANK[caseAccess({ ...viewer, overrode: true }, caseRow).level] > RANK.withheld;
}
