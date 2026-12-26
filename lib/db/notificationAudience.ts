/**
 * Who a notice goes to.
 *
 * `resolveAudience(organizationId, to)` turns a NotifyAudience into a deduped, org-scoped,
 * capped list of LIVE member ids. Every branch here is the only place a recipient set is
 * decided, so the rules are enforced once:
 *
 *   - The org is required, and every `users` read carries `.eq('organization_id', …)`; an
 *     id, a role id or a permission name that belongs to another tenant matches nothing.
 *     Under the service-role key this filter IS the tenant boundary (the old
 *     sendPushToPermission scanned role_permissions across every tenant and relied on the
 *     users query alone; this resolver walks this org's roles first).
 *   - `deleted_at IS NULL` on every branch: a soft-deleted member keeps their rows and their
 *     push subscriptions, and must never be told anything new (the old sendPushToRoles
 *     forgot this filter).
 *   - Every read is `.limit()`-ed at MAX_RECIPIENTS or a smaller structural bound
 *     (tests/listQueryCaps.test.ts ratchets this file). An org has far fewer members than
 *     2000, so hitting the cap is a signal, not a truncation to hide — it is logged. The
 *     role branches (`roles`, `staff`, `command`) page past PostgREST's 1,000-row response
 *     cut: one `.limit(2000)` read came back cut at 1,000 with no error, so an org's
 *     1,001st member on those roles was never told.
 *
 * The `{ permission }` branch: exactly the people the gate would let do it —
 * lib/db/permissionHolders.ts `usersHoldingPermission` with its defaults: live members of
 * this org whose role satisfies the permission through the implication ladder, Clients
 * (the system Client ROLE ID) excluded, and NO system-Admin top-up. A notice about work is
 * owed only to someone who can act on it, so an Admin whose role lacks the permission is
 * not told, and a permission nobody holds reaches nobody — which is why
 * tests/notifyPermissionLiterals.test.ts keeps every literal audience a real permission.
 * Nothing outside `notify()` calls this resolver.
 *
 * `excludeClients` (AudienceOptions): notify() sets it for the org voice, so the emergency
 * message never reaches a member on the system Client role whatever list its caller built. It
 * rides the reads each branch already makes.
 */

import { supabase, getSystemRoles } from './common.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { liveMembersOnRoles, usersHoldingPermission, HolderLookupUnavailable } from './permissionHolders.js';
import { log as baseLog } from '../log.js';
import { chunkCut } from './exactReads.js';

const log = baseLog.child({ module: 'db.notificationAudience' });

/** Ceiling on one fan-out. Far above any org's roster; hitting it is logged, never silent. */
export const MAX_RECIPIENTS = 2000;
/** Ids per `.in()` read of named recipients: under PostgREST's 1,000-row cut and a short URL. */
const USER_ID_CHUNK = 200;

/**
 * Who a notice is for. Resolved server-side, never from a client payload: a module decides
 * the audience from what it knows about the work (29d).
 */
export type NotifyAudience =
    /** Explicit recipients; ids outside this org (or soft-deleted) are DROPPED with a log, never written. */
    | { users: number[] }
    /** The live, non-Client members the gate would let do it (usersHoldingPermission, the ladder). */
    | { permission: string }
    /** Org-scoped role ids. */
    | { roles: number[] }
    /** Member + Dispatcher + Admin (getSystemRoles — by `is_system`, never by name). */
    | { staff: true }
    /** Dispatcher + Admin. */
    | { command: true };
// True }` (every member, Clients included) with sendPushToAll; the emergency message names its
// frozen recipients and the system broadcast names the EAM receive set's roles.

/** How notify() narrows an audience it resolves. */
export interface AudienceOptions {
    /**
     * Drop members on the org's system Client role — by ROLE ID (getSystemRoles), never by a role
     * name. notify() sets it for the org voice: the emergency message never reaches a Client,
     * whatever list its caller built, so a member made a Client after a send is not told of its
     * stand-down either. `{ permission }` already excludes Clients (usersHoldingPermission). When
     * the Client role cannot be placed (both of getSystemRoles' reads came back empty) the audience
     * is REFUSED (resolveAudience throws, so notify() writes, emits and pushes nothing for that
     * call), never kept on a guess. The send's own walk already refused to snapshot without the role
     * placed (eamAudienceRoles), and a placed role is cached, so this only bites when the role reads
     * are failing outright.
     */
    excludeClients?: boolean;
}

const positiveInts = (ids: readonly number[]): number[] =>
    [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];

/** Pick the populated SystemRoles slots and return their ids. */
const roleIdsOf = (...slots: Array<{ id: number; name: string } | undefined>): number[] =>
    slots.filter((r): r is { id: number; name: string } => !!r).map((r) => r.id);

/** Member rows as the reads below return them. `role_id` is read for the Client filter. */
type MemberRow = { id: number; role_id: number | null };

/** Ids of `rows`, without anyone on `clientRoleId` (null = keep everyone). */
const withoutRole = (rows: readonly MemberRow[], clientRoleId: number | null): number[] =>
    rows.filter((u) => clientRoleId === null || u.role_id !== clientRoleId).map((u) => u.id);

/** A role-id list without `clientRoleId` (null = unchanged). */
const withoutClientRole = (roleIds: number[], clientRoleId: number | null): number[] =>
    roleIds.filter((id) => id !== clientRoleId);

/**
 * Live members of THIS org holding any of `roleIds`, at most MAX_RECIPIENTS. A foreign role id
 * matches nothing. Paged past PostgREST's max-rows (liveMembersOnRoles: keyset on id, the exact head
 * count says where the list ends), so a role with more than 1,000 members is told whole.
 */
async function usersByRoles(organizationId: string, roleIds: number[]): Promise<number[]> {
    if (roleIds.length === 0) return [];
    try {
        const { ids, saturated } = await liveMembersOnRoles(organizationId, roleIds, MAX_RECIPIENTS);
        if (saturated) log.warn('resolveAudience: recipient cap hit', { organizationId, cap: MAX_RECIPIENTS });
        return ids;
    } catch (err) {
        if (err instanceof HolderLookupUnavailable) {
            // Fail closed: a resolver that cannot read the roster tells nobody rather than
            // guessing. The caller (notify) treats an empty audience as "nothing to write".
            log.warn('resolveAudience: users read failed', { organizationId, step: err.step, code: err.pgCode });
            return [];
        }
        throw err;
    }
}

/**
 * Fail closed (the usersByRoles rule): a permission lookup that errors tells NOBODY. The
 * alternative — carrying on with an empty step — silently shrank an ACTION fan-out, and
 * `metadata.recipients` then recorded that smaller number as "N people can do this" with
 * no trace that anyone was missed. The empty audience makes notify() write nothing, and
 * the warning names the step that failed.
 */
function permissionLookupFailed(organizationId: string, table: string, code: string | undefined): number[] {
    log.warn('resolveAudience: permission lookup failed', { organizationId, table, code });
    return [];
}

/**
 * The `{ permission }` audience: usersHoldingPermission with the gate's defaults (see the
 * file comment), capped at MAX_RECIPIENTS. Its org-roles-FIRST walk (permissions by name →
 * this org's roles → role_permissions bounded by both id lists → users by org + role ids)
 * is the tenant boundary here. A failed read throws HolderLookupUnavailable naming the
 * step; this resolver turns that into "nobody", never a partial audience.
 */
async function usersByPermission(organizationId: string, permission: string): Promise<number[]> {
    // A retired permission (lib/retiredPermissions.ts) gates nothing, so a notice addressed to its holders would reach
    // whoever happens to keep the row for a rollback: refused, and said in the log (tests/notifyPermissionLiterals).
    if (isRetiredPermission(permission)) {
        log.warn('resolveAudience: a retired permission is no audience', { organizationId, permission });
        return [];
    }
    try {
        const { ids, saturated } = await usersHoldingPermission(organizationId, permission, { cap: MAX_RECIPIENTS });
        if (saturated) log.warn('resolveAudience: recipient cap hit', { organizationId, cap: MAX_RECIPIENTS });
        return ids;
    } catch (err) {
        if (err instanceof HolderLookupUnavailable) return permissionLookupFailed(organizationId, err.step, err.pgCode);
        throw err;
    }
}

/**
 * Explicit ids, kept only when they are live members of THIS org — and, with `clientRoleId`, not on
 * the Client role. A Client dropped here is not "outside the org": the warning counts only those.
 */
async function usersByIds(organizationId: string, requested: readonly number[], clientRoleId: number | null): Promise<number[]> {
    const ids = positiveInts(requested);
    if (ids.length === 0) return [];
    if (ids.length > MAX_RECIPIENTS) log.warn('resolveAudience: recipient cap hit', { organizationId, cap: MAX_RECIPIENTS, requested: ids.length });
    const wanted = ids.slice(0, MAX_RECIPIENTS);
    // In chunks, one row per id, so no response is cut at 1,000 (a notice to 1,500 named members reached the first
    // 1,000 and logged the rest as outside the org) and no URL carries 2,000 ids. A failed chunk sends nothing.
    const rows: MemberRow[] = [];
    for (let i = 0; i < wanted.length; i += USER_ID_CHUNK) {
        const chunk = wanted.slice(i, i + USER_ID_CHUNK);
        const q = (head: boolean) => supabase.from('users')
            .select('id, role_id', head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .is('deleted_at', null);
        const { data, error } = await q(false).order('id', { ascending: true }).limit(chunk.length);
        // A cut chunk is a failed read: the ids it lost would read as outside the org and be dropped.
        if (error || await chunkCut(data, chunk.length, () => q(true))) {
            log.warn('resolveAudience: users read failed', { organizationId, code: error?.code ?? 'cut' });
            return [];
        }
        rows.push(...((data || []) as MemberRow[]));
    }
    // An id that did not come back is outside this org or soft-deleted. Either way it
    // gets no row and no push — dropped, and said so, never written.
    const dropped = wanted.length - rows.length;
    if (dropped > 0) log.warn('notify: recipients outside org dropped', { organizationId, count: dropped });
    const kept = withoutRole(rows, clientRoleId);
    if (kept.length < rows.length) log.info('resolveAudience: Clients dropped from an org-voice notice', { organizationId, count: rows.length - kept.length });
    return kept;
}

/**
 * The org's system Client role id when the options ask for Clients to be dropped; null when they do
 * not. Throws when they do and the role cannot be placed (see AudienceOptions.excludeClients).
 */
async function clientRoleToDrop(organizationId: string, opts: AudienceOptions): Promise<number | null> {
    if (opts.excludeClients !== true) return null;
    const sys = await getSystemRoles(organizationId);
    const id = sys.client?.id;
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) return id;
    log.warn('resolveAudience: the Client role could not be placed; nothing sent', { organizationId });
    throw new Error('resolveAudience: the Client role could not be placed, so this notice is not sent on a guess');
}

/**
 * Resolve an audience to live, in-org, deduped member ids. Empty when nobody qualifies —
 * notify() then writes nothing, emits nothing and pushes nothing.
 */
export async function resolveAudience(organizationId: string, to: NotifyAudience, opts: AudienceOptions = {}): Promise<number[]> {
    if (!organizationId) throw new Error('resolveAudience: organizationId is required');
    if (!to || typeof to !== 'object') throw new Error('resolveAudience: an audience is required');

    const clientRoleId = await clientRoleToDrop(organizationId, opts);

    let ids: number[];
    if ('users' in to) {
        ids = await usersByIds(organizationId, to.users, clientRoleId);
    } else if ('permission' in to) {
        // usersHoldingPermission excludes the Client role by default, for every voice.
        ids = await usersByPermission(organizationId, to.permission);
    } else if ('roles' in to) {
        ids = await usersByRoles(organizationId, withoutClientRole(positiveInts(to.roles), clientRoleId));
    } else if ('staff' in to) {
        const sys = await getSystemRoles(organizationId);
        ids = await usersByRoles(organizationId, withoutClientRole(roleIdsOf(sys.member, sys.dispatcher, sys.admin), clientRoleId));
    } else if ('command' in to) {
        const sys = await getSystemRoles(organizationId);
        ids = await usersByRoles(organizationId, withoutClientRole(roleIdsOf(sys.dispatcher, sys.admin), clientRoleId));
    } else {
        throw new Error('resolveAudience: unknown audience shape');
    }
    return positiveInts(ids);
}
