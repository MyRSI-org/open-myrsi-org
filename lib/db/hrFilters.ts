/**
 * HR case-file visibility — who may read the recruitment pipeline.
 *
 * Sibling of `userFilters.ts`, and the same reasoning: `hr:view` is deliberately
 * a MEMBER default (it is how a member does self-service career management — My
 * Applications, My Interviews, My Transfers), so it CANNOT also be the gate on
 * recruiter-grade case files. It was, and every member of every org received the
 * whole pipeline in their boot bundle; applicant names and RSI handles, the
 * free-text recruiter `notes`, `referral_source`; interview scores, per-question
 * answers and transfer admin notes. The Search Center rendered the notes as
 * result summaries.
 *
 * The fix is a SCOPE narrowing, not a field blanklist. A non-recruiter's HR
 * views only ever render their OWN rows, so the server sends only those rows.
 * Two consequences worth keeping:
 *
 *  1. A column added to hr_applications later cannot leak by default, because
 *     the row never reaches a non-recruiter at all. A field blanklist would
 *     have to be updated for every new column — the same argument that made
 *     ROSTER_SAFE_FIELDS an allowlist rebuild rather than a denylist.
 *  2. It must be enforced with a narrowed QUERY, never a filter over the bundle
 *     result: `getHRApplications` caps at 200 rows ordered created_at DESC, so
 *     in a busy org a member's own application falls outside that window and
 *     post-filtering would show them nothing.
 */

/**
 * The subset of the authed user the HR reads need. Kept structural rather than
 * importing `User` so this module stays free of the client type graph.
 */
export interface HRRequester {
    id?: number;
    permissions?: readonly string[];
}

// Single source of truth, shared with the client surfaces that must hide a count
// they can no longer compute. See lib/hrPerms.ts for why it lives outside lib/db.
import { HR_CASE_FILE_PERMS as CASE_FILE_PERMS } from '../hrPerms.js';
export { HR_CASE_FILE_PERMS } from '../hrPerms.js';
import { permissionSatisfied } from '../permissionImplications.js';

/**
 * May this caller read case files belonging to other members?
 *
 * Fails CLOSED: no requester, or no permissions array, means self-service scope.
 */
export const canReadHRCaseFiles = (requester?: HRRequester): boolean => {
    const perms = requester?.permissions;
    if (!Array.isArray(perms)) return false;
    return CASE_FILE_PERMS.some(p => perms.includes(p));
};

/**
 * The numeric in-app user id to scope self-service reads by, or undefined when
 * there isn't a usable one.
 *
 * Undefined must be treated as "return nothing" by every caller, not as
 * "return everything": an unidentified caller is the case we are defending
 * against, so it gets the empty projection rather than the unscoped query.
 */
export const hrSelfScopeId = (requester?: HRRequester): number | undefined => {
    const id = requester?.id;
    return typeof id === 'number' && Number.isFinite(id) && id > 0 ? id : undefined;
};

/**
 * Does this caller read the org's vacancies whole (every status, the brief, the bar, the position)? Only an hr:manager
 * holder (hr:admin implies it, permissionSatisfied; an office grant counts, as the resolved set holds it), the readers of
 * Manage vacancies. Anyone else reads the Open ones' id, title, status and updated time (OPEN_VACANCY_SELECT). Fails
 * CLOSED: no requester or no permissions reads the narrow rows.
 */
export const readsWholeVacancies = (requester?: HRRequester): boolean => permissionSatisfied(requester?.permissions, 'hr:manager');
