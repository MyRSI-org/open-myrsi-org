// Who holds a permission: the database half.
//
// The inverse of the resolver. `toUser` computes what ONE member may do (lib/permissionResolver.ts
// over their role grants) and every gate asks `permissionSatisfied(user.permissions, P)`. This file
// answers the other direction, "which members would that gate let through", and it is built so the
// two cannot disagree:
//
//   u ∈ usersHoldingPermission(org, P)  ⇔  u is a live member of org (deleted_at IS NULL)
//                                          ∧ u is not on the org's system Client role (by ROLE ID)
//                                          ∧ permissionSatisfied(resolvePermissions({ roleGrants, officeGrants,
//                                              officeGrantsEnabled, releasedList, isClientRole }), P)
//
// The office half is lib/db/officeGrants.ts officeHoldersOf (the members on a live seat of a live office whose
// released grants satisfy P, under the org's switch read uncached, never a Client), unioned with the role half below.
// Because satisfaction is per grant, "the union holds P" is exactly "the role holds P or an office does". A guard that
// must count ROLE holders only (the ban's last-lifter and peer rules, the delete-self check) passes `source: 'role'`;
// the roles editor's zero-holder rule never comes here (it reads role grants).
//
// "does this role hold P" is decided ONCE, in lib/permissionHolders.ts (`rolesHolding` /
// `grantsHold`), which the roles editor and the uplift steps share. tests/permissionHolders.test.ts
// runs the equivalence above for every catalogue permission over a fixture org.
//
// The defaults ARE the gate's answer: the implication ladder, Clients excluded, no system-Admin
// top-up (the gate has no super admin), deleted members excluded, ordered by id, capped. A caller
// that must keep a different, deliberate rule says so in an option — a guard that must match a gate
// which does NOT exclude Clients (the ban peer rule, the election quorum) passes
// `excludeClients: false`; the HR interviewer picker keeps its narrower exact list with `{ anyOf }`.
//
// Query shape: THIS org's roles (ordered, limited) with each role's grants among the satisfying names embedded, ONE statement
// (orgRolesWithGrants; a role's embedded list is at most the names asked, far below PostgREST's max-rows) → the one role rule
// → users by org + role ids, `deleted_at IS NULL`, ordered by id, capped. Where that statement cannot say it all (an org at
// the role limit, more names than one read takes, a database that cannot embed them) the role half is read in pieces, the
// same answer: permissions by name → the roles → role_permissions bounded by BOTH id lists (role_permissions has no
// organization_id of its own, so the org's role ids are what keep the scan single-tenant and from growing with platform
// tenant count). Any read that fails throws HolderLookupUnavailable naming the step; the CALLER decides what failing means (a
// notification audience tells nobody, a guard refuses). `saturated` says more holders exist than the answer carries (a cap
// was hit); a guard must treat a saturated answer as unknown.
//
// PAGED, because PostgREST caps every response at its max-rows (an operator can set it lower) and a
// trimmed response carries no error. A single `.limit(2000)` read came back cut at 1000 with
// `saturated` never set, and the ban peer rule then failed OPEN.
//
// The office half reads the org's granting policy on every walk (uncached: the switch, then Government's switch only when
// it is on) and only when P could be conferred at all (a never-grantable or retired P reads nothing). A list whose office
// half could not be read answers the role half with `saturated` (a holder may be missing); a COUNT throws instead (a
// figure that could not be read is Unavailable, never "many"), and so does the one-member answer, once its role said no.
// A loop that asks about many members passes one `grantingPolicy` memo, so the policy is read once per walk.
import { supabase, getSystemRoles } from './common.js';
import { filterActivelyBanned } from './bans.js';
import { grantsHold, grantsSatisfying, rolesHolding, type HolderMatch } from '../permissionHolders.js';
import { resolvePermissions } from '../permissionResolver.js';
import { refusedEmbed } from '../pgrest.js';
import { officeHoldersOf, memberOfficeHold, type GrantingPolicyMemo } from './officeGrants.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.permissionHolders' });

/** The most member ids one answer carries (and the default). Far above any org's holder list. */
export const HOLDER_CAP_MAX = 2000;
/**
 * The most rows one page asks for: PostgREST's default max-rows. A server set lower shortens a
 * page without ending the list, so a short page is never read as the end — the head count is.
 */
export const HOLDER_PAGE_SIZE = 1000;
/** `permissions.name` is UNIQUE platform-wide and a ladder is ≤ 3 names, so 50 is defensive. */
const PERMISSION_NAME_LIMIT = 50;
/** An org's own roles: the org-roles-FIRST step. More than this marks the answer saturated. */
const ORG_ROLE_LIMIT = 500;
/**
 * The floor of the grants read for the satisfying names among this org's roles. Paged. The read
 * goes up to roles × names when that is more (role_permissions is keyed on (role_id, permission_id),
 * so no more rows can exist): the walk then saturates on ROLES (ORG_ROLE_LIMIT), never on grants.
 * A cap of 2,000 grant rows fixed for every caller saturated the emergency message's 25-name receive
 * set at about 114 rank roles carrying the Member defaults — and every send was then refused.
 */
const ROLE_GRANT_LIMIT = 2000;
/** One role's grants (the single-member read) — bounded by the global catalogue (~100). */
const ONE_ROLE_GRANT_LIMIT = 1000;
/**
 * filterActivelyBanned reads at most 200 ban rows. A member has at most one un-lifted ban per org
 * (the partial unique index idx_org_bans_active_user), so asking about ≤ 200 ids at a time can never
 * be truncated.
 */
const BAN_CHECK_CHUNK = 200;

/**
 * A holder read failed. The message is safe to show (a guard that refuses on it surfaces it); the
 * step and the database code are for the log, and are deliberately NOT named `code` / `details`
 * (isOpaqueServerError would treat the error as a raw database error).
 */
export class HolderLookupUnavailable extends Error {
    readonly step: string;
    readonly pgCode: string | undefined;

    constructor(step: string, pgCode?: string) {
        super('Could not check permissions. Try again.');
        this.name = 'HolderLookupUnavailable';
        this.step = step;
        this.pgCode = pgCode;
        Object.setPrototypeOf(this, HolderLookupUnavailable.prototype);
    }
}

export interface HolderOptions {
    /** 'ladder' (default) = the gate's answer; `{ anyOf }` = exactly these grants. */
    match?: HolderMatch;
    /** Default TRUE: members on the org's system Client role never hold anything here. */
    excludeClients?: boolean;
    /** Default FALSE: add the org's system Admin role whether or not it holds P. The gate never does. */
    includeSystemAdminRole?: boolean;
    /** Default FALSE: drop members with an ACTIVE org ban (the filterActivelyBanned rule). */
    excludeBanned?: boolean;
    /** Dropped AFTER the cap — the same place notify() applies its excludeUserIds. */
    excludeUserIds?: readonly number[];
    /** Default and hard max HOLDER_CAP_MAX. Bounds a list; a plain countOnly is an exact head count. */
    cap?: number;
    /** 'resolved' (default) = the gate's answer: role grants ∪ live office grants. */
    source?: 'resolved' | 'role';
    /**
     * One walk's read of the office granting policy (lib/db/officeGrants.ts grantingPolicyMemo), shared by a loop that
     * asks about many members. Absent = read here, uncached.
     */
    grantingPolicy?: GrantingPolicyMemo;
}

export interface HolderIds { ids: number[]; saturated: boolean }
export interface HolderCount { count: number; saturated: boolean }

const clampCap = (cap: number | undefined): number =>
    typeof cap === 'number' && Number.isFinite(cap)
        ? Math.min(Math.max(Math.trunc(cap), 1), HOLDER_CAP_MAX)
        : HOLDER_CAP_MAX;

const isId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/** Which of `ids` hold an active ban, asked in chunks the ban read cannot truncate. */
async function activelyBannedAmong(organizationId: string, ids: readonly number[]): Promise<Set<number>> {
    const out = new Set<number>();
    for (let i = 0; i < ids.length; i += BAN_CHECK_CHUNK) {
        let banned: Set<number>;
        try {
            banned = await filterActivelyBanned(organizationId, ids.slice(i, i + BAN_CHECK_CHUNK));
        } catch {
            throw new HolderLookupUnavailable('organization_bans');
        }
        for (const id of banned) out.add(id);
    }
    return out;
}

/** A head count's answer, or HolderLookupUnavailable: a count that did not come back is not zero. */
function exactCount(step: string, res: { count: number | null; error: { code?: string } | null }): number {
    if (res.error) throw new HolderLookupUnavailable(step, res.error.code);
    const n = res.count;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new HolderLookupUnavailable(step);
    return n;
}

type GrantRow = { role_id: number; permission_id: number };

/**
 * The grants of `permissionIds` among `roleIds`: every row up to the larger of ROLE_GRANT_LIMIT and
 * roles × names (every row that can exist), and whether more exist. role_permissions has no id to
 * keyset on, so this pages by offset over its key order (role_id, permission_id). A page the server
 * shortened is not the end; the head count, asked once the first page is in, is. The offset follows
 * the rows RECEIVED and the end follows the DISTINCT rows: a grant added mid-read shifts a page, so a
 * row comes twice and counts once, and the read goes one row further; rows that run out before the
 * count (a grant removed mid-read) refuse.
 */
async function orgGrantRows(permissionIds: number[], roleIds: number[]): Promise<{ rows: GrantRow[]; saturated: boolean }> {
    const limit = Math.max(ROLE_GRANT_LIMIT, roleIds.length * permissionIds.length);
    const rows: GrantRow[] = [];
    const seen = new Set<string>();
    let received = 0;
    let total: number | null = null;
    for (;;) {
        const want = total === null ? limit : Math.min(total, limit);
        if (rows.length >= want) break;
        const size = Math.min(HOLDER_PAGE_SIZE, want - rows.length);
        const q = supabase.from('role_permissions')
            .select('role_id, permission_id')
            .in('permission_id', permissionIds)
            .in('role_id', roleIds)
            .order('role_id', { ascending: true })
            .order('permission_id', { ascending: true });
        const { data, error } = await (received === 0 ? q.limit(size) : q.range(received, received + size - 1));
        if (error) throw new HolderLookupUnavailable('role_permissions', error.code);
        const page = data || [];
        if (page.length === 0) break;
        received += page.length;
        for (const g of page) {
            const key = `${g.role_id}:${g.permission_id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            rows.push(g);
        }
        if (total === null) {
            const n = exactCount('role_permissions', await supabase.from('role_permissions')
                .select('role_id', { count: 'exact', head: true })
                .in('permission_id', permissionIds)
                .in('role_id', roleIds));
            total = Math.max(n, rows.length);
        }
    }
    if (total !== null && rows.length < Math.min(total, limit)) throw new HolderLookupUnavailable('role_permissions');
    return { rows, saturated: total !== null && total > limit };
}

/**
 * The ids (ascending) of this org's live members on `roleIds`: at most `cap`, and whether more
 * exist. Keyset-paged on id. A page the server shortened is not the end; the head count, asked
 * once the first page is in, is. An empty page ends it (the list is whole).
 */
async function liveMemberIds(organizationId: string, roleIds: number[], cap: number): Promise<{ ids: number[]; saturated: boolean }> {
    const ids: number[] = [];
    let cursor: number | null = null;
    let total: number | null = null;
    for (;;) {
        const want = total === null ? cap : Math.min(total, cap);
        if (ids.length >= want) break;
        let q = supabase.from('users')
            .select('id')
            .eq('organization_id', organizationId)
            .in('role_id', roleIds)
            .is('deleted_at', null);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(Math.min(HOLDER_PAGE_SIZE, want - ids.length));
        if (error) throw new HolderLookupUnavailable('users', error.code);
        const page = (data || []).map((u) => u.id).filter(isId);
        if (page.length === 0) break;
        const floor: number | null = cursor;
        for (const id of page) {
            // A server that ignored the cursor would loop for ever: refuse instead.
            if (floor !== null && id <= floor) throw new HolderLookupUnavailable('users');
            if (cursor === null || id > cursor) cursor = id;
            ids.push(id);
        }
        if (total === null) {
            const n = exactCount('users', await supabase.from('users')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .in('role_id', roleIds)
                .is('deleted_at', null));
            total = Math.max(n, ids.length);
        }
    }
    ids.sort((a, b) => a - b);
    return { ids: ids.slice(0, cap), saturated: total !== null && total > cap && ids.length >= cap };
}

/**
 * The live members of this org on `roleIds` (ascending), at most `cap` (default and hard max
 * HOLDER_CAP_MAX), and whether more exist: the member half of usersHoldingPermission, for a caller
 * that already holds its role ids (lib/db/notificationAudience.ts `{ roles }`, `{ staff }`, `{
 * command }` — the system broadcast's audience among them). Paged past PostgREST's max-rows like
 * every read here; a role id of another org matches nobody (the org filter). Throws
 * HolderLookupUnavailable when a read fails.
 */
export async function liveMembersOnRoles(organizationId: string, roleIds: readonly number[], cap?: number): Promise<HolderIds> {
    if (!organizationId) throw new Error('liveMembersOnRoles: organizationId is required');
    const wanted = [...new Set(roleIds.filter(isId))].sort((a, b) => a - b);
    if (wanted.length === 0) return { ids: [], saturated: false };
    return liveMemberIds(organizationId, wanted, clampCap(cap));
}

/** The resolver's answer per role, then the ONE "does this role hold P" rule. */
function rolesOfGrants(roleGrants: ReadonlyMap<number, string[]>, permission: string, match: HolderMatch): number[] {
    const resolved = new Map<number, string[]>();
    for (const [roleId, list] of roleGrants) resolved.set(roleId, resolvePermissions({ roleGrants: list }));
    return rolesHolding(resolved, permission, match);
}

/**
 * The role half's facts in one statement: each of this org's roles that grants any of `names`, and which. Null when the
 * statement cannot say it all, and then the pieces are read (orgRolesHolding): the database cannot embed it, the answer is
 * not roles each with their list, it holds no role (no org has none), or the org may have more roles than it carries (the
 * count that tells is the pieces'). A read that failed throws, as any step of the walk does. `names` is bounded by the caller
 * (PERMISSION_NAME_LIMIT), and a role grants a permission once, so no role's list is ever cut.
 */
async function orgRolesWithGrants(organizationId: string, names: string[]): Promise<Map<number, string[]> | null> {
    const unembedded = (code: string | undefined): null => {
        log.warn('the roles holding a permission could not be read in one statement; read in pieces', { organizationId, code });
        return null;
    };
    let answer: { data: unknown; error: { code?: string } | null };
    try {
        answer = await supabase.from('roles')
            .select('id, grants:role_permissions(permission:permissions!inner(name))')
            .eq('organization_id', organizationId)
            .in('grants.permission.name', names)
            .order('id', { ascending: true })
            .limit(ORG_ROLE_LIMIT);
    } catch {
        return unembedded('thrown');
    }
    if (answer.error) {
        if (refusedEmbed(answer.error)) return unembedded(answer.error.code);
        throw new HolderLookupUnavailable('roles', answer.error.code);
    }
    const roles = (Array.isArray(answer.data) ? answer.data : []) as Array<{ id: unknown; grants?: unknown }>;
    if (roles.length === 0 || roles.length >= ORG_ROLE_LIMIT) return null;
    const out = new Map<number, string[]>();
    for (const role of roles) {
        if (!Array.isArray(role.grants)) return null;
        if (!isId(role.id)) continue;
        const held = (role.grants as Array<{ permission?: { name?: unknown } | null }>)
            .map((g) => g.permission?.name)
            .filter((n): n is string => typeof n === 'string');
        if (held.length > 0) out.set(role.id, held);
    }
    return out;
}

/**
 * This org's role ids whose grants hold `permission` under `match` (the role half of the walk).
 * `saturated` when the org has more roles, or the roles more grants, than the walk reads.
 */
async function orgRolesHolding(
    organizationId: string,
    permission: string,
    match: HolderMatch,
): Promise<{ roleIds: number[]; saturated: boolean }> {
    const names = typeof permission === 'string' && permission.trim()
        ? grantsSatisfying(permission, match).filter((n) => typeof n === 'string' && n !== '')
        : [];
    if (names.length === 0) return { roleIds: [], saturated: false };
    // More satisfying names than one catalogue read returns would drop grants without a word: say
    // so (a ladder is ≤ 3 names; the EAM's `{ anyOf }` receive set is ~25 — lib/eam.ts).
    const namesSaturated = names.length > PERMISSION_NAME_LIMIT;

    const whole = namesSaturated ? null : await orgRolesWithGrants(organizationId, names);
    if (whole) return { roleIds: rolesOfGrants(whole, permission, match), saturated: false };

    const { data: perms, error: permsError } = await supabase.from('permissions')
        .select('id, name')
        .in('name', names)
        .order('id', { ascending: true })
        .limit(PERMISSION_NAME_LIMIT);
    if (permsError) throw new HolderLookupUnavailable('permissions', permsError.code);
    const nameById = new Map<number, string>();
    for (const p of perms || []) if (isId(p.id) && typeof p.name === 'string') nameById.set(p.id, p.name);
    if (nameById.size === 0) return { roleIds: [], saturated: namesSaturated };

    const { data: roles, error: rolesError } = await supabase.from('roles')
        .select('id')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(ORG_ROLE_LIMIT);
    if (rolesError) throw new HolderLookupUnavailable('roles', rolesError.code);
    const orgRoleIds = (roles || []).map((r) => r.id).filter(isId);
    let saturated = namesSaturated;
    if (orgRoleIds.length >= ORG_ROLE_LIMIT) {
        // A full list is either every role or the first ORG_ROLE_LIMIT of more: the count says which.
        saturated = exactCount('roles', await supabase.from('roles')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)) > orgRoleIds.length;
    }
    if (orgRoleIds.length === 0) return { roleIds: [], saturated };

    const grants = await orgGrantRows([...nameById.keys()], orgRoleIds);
    if (grants.saturated) saturated = true;
    const grantRows = grants.rows;

    // Only this org's roles: a grant row naming any other role id is ignored even if a read
    // returned it.
    const inOrg = new Set(orgRoleIds);
    const roleGrants = new Map<number, string[]>();
    for (const g of grantRows) {
        const name = nameById.get(g.permission_id);
        if (!name || !inOrg.has(g.role_id)) continue;
        const list = roleGrants.get(g.role_id) ?? [];
        list.push(name);
        roleGrants.set(g.role_id, list);
    }
    return { roleIds: rolesOfGrants(roleGrants, permission, match), saturated };
}

/** The options the ROLE half of the walk takes (rolesHoldingPermission). */
// With `excludeClients` (the default) a system Client role that cannot be PLACED (getSystemRoles placed none, or read
// nothing: it swallows its own read errors) fails the walk with HolderLookupUnavailable('system_roles') for EVERY caller,
// never a list that keeps whatever role the Client is. The emergency message once asked for this alone.
export type RoleHolderOptions = Pick<HolderOptions, 'match' | 'excludeClients' | 'includeSystemAdminRole'>;

export interface RoleHolders { roleIds: number[]; saturated: boolean }

/**
 * The ROLE half of usersHoldingPermission: this org's role ids (ascending) whose grants hold
 * `permission` under `match`, with the system Client role removed by its ROLE ID (getSystemRoles —
 * default `excludeClients: true`) and, only when asked, the system Admin role added. `saturated`
 * says the walk could not read everything (more than ORG_ROLE_LIMIT roles, more grants than
 * ROLE_GRANT_LIMIT, more satisfying names than one catalogue read): a guard treats a saturated
 * answer as unknown. Throws HolderLookupUnavailable when a read fails.
 *
 * Exported for the emergency message: its recipient snapshot is taken IN SQL from these role
 * ids, so it carries no member cap (HOLDER_CAP_MAX is unchanged for every other caller).
 * usersHoldingPermission resolves its members from exactly this answer.
 */
export async function rolesHoldingPermission(
    organizationId: string,
    permission: string,
    opts: RoleHolderOptions = {},
): Promise<RoleHolders> {
    if (!organizationId) throw new Error('rolesHoldingPermission: organizationId is required');
    const match = opts.match ?? 'ladder';
    const excludeClients = opts.excludeClients !== false;
    const includeAdmin = opts.includeSystemAdminRole === true;

    const walk = await orgRolesHolding(organizationId, permission, match);
    const holding = new Set(walk.roleIds);

    // The system roles by ID (getSystemRoles), never by a custom role's name. A Client that cannot be placed fails closed.
    if (excludeClients || includeAdmin) {
        const sys = await getSystemRoles(organizationId);
        if (excludeClients && !sys.client) throw new HolderLookupUnavailable('system_roles');
        if (includeAdmin && sys.admin) holding.add(sys.admin.id);
        if (excludeClients && sys.client) holding.delete(sys.client.id);
    }
    return { roleIds: [...holding].sort((a, b) => a - b), saturated: walk.saturated };
}

/**
 * Live members of this org who hold `permission` — the gate's answer by default (see the file
 * comment). Returns `{ ids, saturated }`, or `{ count, saturated }` with `countOnly`. Throws
 * HolderLookupUnavailable when a read fails.
 */
export function usersHoldingPermission(
    organizationId: string,
    permission: string,
    opts: HolderOptions & { countOnly: true },
): Promise<HolderCount>;
export function usersHoldingPermission(
    organizationId: string,
    permission: string,
    opts?: HolderOptions & { countOnly?: false },
): Promise<HolderIds>;
export async function usersHoldingPermission(
    organizationId: string,
    permission: string,
    opts: HolderOptions & { countOnly?: boolean } = {},
): Promise<HolderIds | HolderCount> {
    if (!organizationId) throw new Error('usersHoldingPermission: organizationId is required');
    const cap = clampCap(opts.cap);
    const excludeBanned = opts.excludeBanned === true;
    const excluded = new Set((opts.excludeUserIds ?? []).filter(isId));
    const countOnly = opts.countOnly === true;
    const answer = (ids: number[], saturated: boolean): HolderIds | HolderCount =>
        countOnly ? { count: ids.length, saturated } : { ids, saturated };

    // The role half (the walk, the Client role out by ID, the Admin top-up only when asked).
    const roles = await rolesHoldingPermission(organizationId, permission, {
        match: opts.match,
        excludeClients: opts.excludeClients,
        includeSystemAdminRole: opts.includeSystemAdminRole,
    });
    let saturated = roles.saturated;
    const roleIds = roles.roleIds;

    // The office half: live seats of live offices whose released grants satisfy P, under the org's switch, never a Client
    // and never a departed member (whatever excludeClients says: an office never grants to a Client). Only the members
    // the role half does not already count are added. An office half that could not be read leaves a LIST the role
    // half's, marked saturated (a holder may be missing, and a guard treats that as unknown); a COUNT cannot say that
    // honestly ("many" is a claim), so it throws as a failed role read does.
    const office = opts.source === 'role'
        ? { state: 'none' as const }
        : await officeHoldersOf(organizationId, permission, opts.match ?? 'ladder', HOLDER_CAP_MAX, opts.grantingPolicy);
    if (office.state === 'unread') {
        if (countOnly) throw new HolderLookupUnavailable('office_grants');
        saturated = true;
        log.warn('usersHoldingPermission: the office half could not be read (role holders only, saturated)', { organizationId });
    }
    const roleSet = new Set(roleIds);
    const officeExtra = office.state === 'ok'
        ? office.members.filter((m) => !roleSet.has(m.roleId)).map((m) => m.id)
        : [];
    if (office.state === 'ok' && office.saturated) saturated = true;
    if (roleIds.length === 0 && officeExtra.length === 0) return answer([], saturated);

    // A plain count is exact: a head count over the same predicate, no row cap to hit, plus the office-only members
    // (none of whom is on a holding role, so nobody is counted twice).
    if (countOnly && !excludeBanned && excluded.size === 0) {
        let count = 0;
        if (roleIds.length > 0) {
            const head = await supabase.from('users')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .in('role_id', roleIds)
                .is('deleted_at', null);
            if (head.error) throw new HolderLookupUnavailable('users', head.error.code);
            count = head.count ?? 0;
        }
        return { count: count + officeExtra.length, saturated };
    }

    let ids: number[] = [];
    if (roleIds.length > 0) {
        const members = await liveMemberIds(organizationId, roleIds, cap);
        ids = members.ids;
        if (members.saturated) {
            saturated = true;
            log.warn('usersHoldingPermission: cap hit', { organizationId, cap });
        }
    }
    if (officeExtra.length > 0) {
        ids = [...new Set([...ids, ...officeExtra])].sort((a, b) => a - b);
        if (ids.length > cap) {
            ids = ids.slice(0, cap);
            saturated = true;
            log.warn('usersHoldingPermission: cap hit', { organizationId, cap });
        }
    }
    if (excluded.size > 0) ids = ids.filter((id) => !excluded.has(id));
    if (excludeBanned && ids.length > 0) {
        const banned = await activelyBannedAmong(organizationId, ids);
        ids = ids.filter((id) => !banned.has(id));
    }
    return answer(ids, saturated);
}

/**
 * Does ONE member hold `permission`? The same answer usersHoldingPermission gives for them, read the
 * way `toUser` reads it (their role's grants through the permissions embed, resolved, then the one
 * role rule), and through a live office seat the way the acting-user read resolves it. False for a
 * member outside the org, a departed member, a member with no role and (by default) a member on the
 * system Client role, who is never granted anything by an office either. Throws
 * HolderLookupUnavailable when a read fails, the office half's included (once the role has said no:
 * an answer that could not be read is never "no"), and (by default) when the system Client role
 * cannot be placed.
 */
export async function userHoldsPermission(
    organizationId: string,
    userId: number,
    permission: string,
    opts: Omit<HolderOptions, 'cap' | 'excludeUserIds'> = {},
): Promise<boolean> {
    if (!organizationId) throw new Error('userHoldsPermission: organizationId is required');
    if (!isId(userId)) return false;
    const match = opts.match ?? 'ladder';
    const excludeClients = opts.excludeClients !== false;
    const includeAdmin = opts.includeSystemAdminRole === true;

    const { data: member, error: memberError } = await supabase.from('users')
        .select('id, role_id')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .maybeSingle();
    if (memberError) throw new HolderLookupUnavailable('users', memberError.code);
    const roleId = member?.role_id ?? null;
    if (!member || !isId(roleId)) return false;

    let held = false;
    if (excludeClients || includeAdmin) {
        const sys = await getSystemRoles(organizationId);
        // A Client that cannot be placed fails closed: could not tell, never "not a Client".
        if (excludeClients && !sys.client) throw new HolderLookupUnavailable('system_roles');
        if (excludeClients && roleId === sys.client?.id) return false;
        if (includeAdmin && sys.admin && roleId === sys.admin.id) held = true;
    }

    if (!held) {
        // The role id came off the org-scoped member row, so this child read is guarded by its parent.
        const { data: grants, error: grantsError } = await supabase.from('role_permissions')
            .select('permission:permissions(name)')
            .eq('role_id', roleId)
            .order('permission_id', { ascending: true })
            .limit(ONE_ROLE_GRANT_LIMIT);
        if (grantsError) throw new HolderLookupUnavailable('role_permissions', grantsError.code);
        const names = ((grants || []) as Array<{ permission?: { name?: string | null } | Array<{ name?: string | null }> | null }>)
            .map((rp) => (Array.isArray(rp.permission) ? rp.permission[0]?.name : rp.permission?.name));
        held = grantsHold(resolvePermissions({ roleGrants: names }), permission, match);
    }
    if (!held && opts.source !== 'role') {
        // The office half (never a Client, whatever excludeClients says).
        const office = await memberOfficeHold(organizationId, userId, roleId, permission, match, opts.grantingPolicy);
        if (office === 'unread') throw new HolderLookupUnavailable('office_grants');
        held = office === 'held';
    }
    if (!held) return false;

    if (opts.excludeBanned === true) {
        const banned = await activelyBannedAmong(organizationId, [userId]);
        if (banned.has(userId)) return false;
    }
    return true;
}
