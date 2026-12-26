// A role's grants as every member read names them, in one place: the member selects embed them on the role
// (lib/db/users.ts ROLE_GRANTS_EMBED), and the roster reads them once per role apart from its rows, under their own
// alias, so no grant ever enters the org's role list (ORG_LISTS.roles, `roles` on an answer). Imports nothing.

/** A role's grants, as an embed on the role. */
export const ROLE_GRANTS_LIST = 'role_permissions(permission:permissions(name))';

/** The roster's read of its roles' grants: each role's id and its grants under their own alias (`grants`), nothing else. */
export const ROSTER_ROLE_GRANTS_SELECT = `id, grants:${ROLE_GRANTS_LIST}`;

/**
 * The alias the combined org-lists read (lib/db/orgLists.ts readOrgLists) carries the roster's roles' grants under, for an
 * answer that reads a roster: never `roles`, so the role list it carries beside them holds no grant.
 */
export const ROSTER_GRANTS_ALIAS = 'rosterRoleGrants';

/**
 * At most this many of an org's roles are read with their grants for the roster: PostgREST's response ceiling, and far past
 * any real org's roles (ORG_LISTS.roles has the same cap). A role past it is read by id, so a full read is never taken as
 * every role.
 */
export const ROSTER_ROLES_CAP = 1_000;
