// =============================================================================
// Who reads two personnel facts about ANOTHER member
// =============================================================================
// Probation dates and a Client's reputation score (the fold's reputation fix) are re-added to a
// stripped user by these LITERAL permission sets, the way every re-add in lib/db/userFilters.ts reads
// a permission: `includes`, not the implication ladder. Ladder-blind can only over-block (a holder of
// a higher rung who lacks the literal loses the re-add), never widen, and every HR rung is listed so
// none relies on the ladder. One set per fact, shared by the roster strip and the record history's
// probation filter, so the two cannot drift.
//
// Pure, imports nothing but the HR rung list: safe on both sides.

import { HR_CASE_FILE_PERMS } from './hrPerms.js';

/**
 * Who reads ANOTHER member's probation dates: HR's rungs and whoever edits members. hr:view is
 * a Member default and is not here. Literal, ladder-blind: it can only over-block.
 */
export const PROBATION_VISIBLE_PERMS: readonly string[] = Object.freeze(['admin:user:update', ...HR_CASE_FILE_PERMS]);

/**
 * Who reads a CLIENT subject's reputation off the roster: the surfaces that act on a customer's
 * standing (the Clients register, the rating adjustment, the HR case file, the dispatch board).
 * request:triage is not here: no roster surface a triager reaches reads a Client's score.
 */
export const CLIENT_REPUTATION_PERMS: readonly string[] = Object.freeze(
    ['admin:view:clients', 'admin:user:adjust_reputation', ...HR_CASE_FILE_PERMS, 'request:dispatch'],
);

/** Literal includes (the userFilters rule): does the list hold any permission of the set? */
export function holdsAnyOf(perms: readonly string[] | null | undefined, set: readonly string[]): boolean {
    if (!Array.isArray(perms)) return false;
    return set.some((p) => perms.includes(p));
}

/** A member always reads their own probation; anyone else only with a PROBATION_VISIBLE_PERMS grant. */
export function mayReadProbation(isSelf: boolean, perms: readonly string[] | null | undefined): boolean {
    return isSelf === true || holdsAnyOf(perms, PROBATION_VISIBLE_PERMS);
}
