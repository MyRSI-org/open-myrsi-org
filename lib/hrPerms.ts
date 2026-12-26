/**
 * Who counts as HR case-file staff.
 *
 * Deliberately in `lib/` rather than `lib/db/`: both the server projection
 * (lib/db/hrFilters.ts) and the client surfaces that must hide a count they can
 * no longer compute (HRHubView, OverviewTab, AdminUserDetailView, the v15 application file once,
 * and the server's console analytics) need the same answer, and a component
 * importing from lib/db would drag the database graph into the browser bundle.
 *
 * This module imports nothing, so it is safe on both sides.
 *
 * `hr:view` is NOT here, and that is the whole point: it is a seeded Member
 * default covering self-service career management, not a staff read gate.
 */
export const HR_CASE_FILE_PERMS = ['hr:recruiter', 'hr:manager', 'hr:admin'] as const;

/**
 * The permission the case-LOG action is gated on server-side.
 *
 * Exported so the client gate and the dispatcher read one constant rather than two
 * string literals that drifted: the action was narrowed to `hr:recruiter` while
 * this file's HR_CASE_FILE_PERMS drove the client fetch, so a manager- or
 * admin-only role passed the client gate and got a 403.
 *
 * The two now agree because HR is a LADDER — lib/permissionImplications.ts records
 * that hr:manager and hr:admin satisfy an hr:recruiter gate — so this single
 * permission and HR_CASE_FILE_PERMS describe the same set of people from the two
 * different directions each side needs.
 */
export const HR_CASE_LOG_PERM = 'hr:recruiter' as const;
