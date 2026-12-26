// The roles editor — the server half.
//
// Every answer here is computed from ONE grant matrix of the org, read whole:
//   the permission catalogue · the org's roles · their role_permissions · the live members off
//   the Client role (id, role, display name) · who among them is actively banned.
// The matrix FAILS CLOSED: a read error, a ban check that cannot answer, or a cap that is hit
// refuses the whole answer ("could not check who holds these permissions") — a truncated
// matrix under-counts holders, and an under-count is exactly how a save would strip the last
// holder of something while the check said somebody was left.
//
// A HOLDER of a permission is a live member, not actively banned, not on the org's system
// Client role (by role ID, never a name), whose ROLE satisfies it through the implication
// ladder — resolvePermissions({ roleGrants }) read by grantsHold, the gate's own answer. An
// office's grants never count here (the zero-holder rule counts ROLE holders only; a seat
// ends with a term), so a role's holders all move together.
//
// The save (updateRolePermissions) is the ONE write path for a tenant role's permission set.
// It recomputes everything the preview showed — the preview is advice, never trusted — and
// refuses, in order: a role outside the org · the locked Client role · unknown names · an
// escalation (lib/db/users.ts checkRoleEscalation) · a role that changed since the editor read
// it (STALE_PREVIEW) · a save that would leave a permission with nobody able to exercise it.
// Those, and dependency-blocked delete, are the only refusals.
//
// Names (display name only — no Discord id, handle, avatar or last-seen) leave this module only
// through admin:config:roles-gated actions. No Client is ever named: the Client row is a count.
import { createHash } from 'node:crypto';
import { supabase, handleSupabaseError, getSystemRoles, broadcastToOrg, type SystemRoles } from './common.js';
import { signalCutOff } from './commsCutSignal.js';
import { settleAccessAsksAfterChange } from './accessAsks.js';
import { filterActivelyBanned } from './bans.js';
import { inferUserRoleTier } from './mappers.js';
import { assertCanManageRolePermissions, checkRoleEscalation, retiredRefusal } from './users.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { resolvePermissions } from '../permissionResolver.js';
import { grantsHold } from '../permissionHolders.js';
import { PERMISSION_SATISFIED_BY, permissionSatisfied } from '../permissionImplications.js';
import { SecurityDenial, RenderableDenial, clientRoleUnplacedDenial, refusedDenial, ACTOR_UNKNOWN_WORDS } from '../errors.js';
import { securityAudit } from '../audit.js';
import { log as baseLog } from '../log.js';
import type {
    User, RoleDetails, RoleEditorMember, RoleEditorPermission, RoleLock, RolesOverview,
    RolePermissionEffect, RolePermissionsPreview, RoleChangeTest, RolePermissionsSaveResult,
} from '../../types.js';

const log = baseLog.child({ module: 'db.rolesEditor' });

// ---------------------------------------------------------------------------
// Caps. Backstops, not page sizes: hitting one REFUSES the answer rather than computing on a
// truncated matrix. Reads are paged below PostgREST's own max-rows, and a page is only the
// end when it comes back EMPTY (or the exact count is reached) — a server row cap shortens a
// page without ending the result.
// ---------------------------------------------------------------------------
const CATALOGUE_CAP = 1000;
const ROLE_CAP = 500;
const GRANT_CAP = 20000;
/**
 * Live members OFF the Client role. The plans do NOT bound this list: the pro tier sells up to
 * 3,000 members and enterprise has no limit. It is the roster's own ceiling instead (ROSTER_CAP
 * in lib/db.ts, which the member roster already reads to), so any org the roster can show can
 * open the editor; past it the editor refuses rather than count a truncated roster. Clients are
 * counted, never listed.
 */
export const MEMBER_CAP = 10_000;
const PAGE_SIZE = 500;
/** filterActivelyBanned reads at most 200 rows; one un-lifted ban per member (the partial unique index) keeps a 200-id chunk whole. */
const BAN_CHECK_CHUNK = 200;
/** Ban-check chunks in flight at once (a roster of 10,000 is 50 chunks: 13 round trips, not 50). */
const BAN_CHECK_CONCURRENCY = 4;
const NAMED_LIST_MAX = 200;
const REMAINING_SAMPLE_MAX = 10;
const TEST_PERMISSION_MAX = 20;
/** The user_update fan-out: one id-only event per affected member up to this many, else one bulk event. */
const FANOUT_PER_ID_MAX = 25;

/** The grant matrix could not be read whole; every roles-editor answer refuses rather than guess. */
export class RolesMatrixUnavailable extends Error {
    constructor() {
        super('Could not check who holds these permissions.');
        this.name = 'RolesMatrixUnavailable';
        Object.setPrototypeOf(this, RolesMatrixUnavailable.prototype);
    }
}

export interface RolesCatalogueEntry { id: number; name: string; description: string | null; category: string | null }
export interface RolesMatrixRole { id: number; name: string; description: string | null; isSystem: boolean }
export interface RolesMatrixMember { id: number; roleId: number | null; label: string }

export interface GrantMatrix {
    organizationId: string;
    catalogue: RolesCatalogueEntry[];
    byName: Map<string, RolesCatalogueEntry>;
    roles: RolesMatrixRole[];
    roleById: Map<number, RolesMatrixRole>;
    /** role id → grant names, in catalogue order. */
    grants: Map<number, string[]>;
    /** Live members off the Client role, ordered by id. Banned members are here (they are on their role). */
    members: RolesMatrixMember[];
    /** Live members on the Client role — a count, never names. */
    clientCount: number;
    banned: Set<number>;
    clientRoleId: number | null;
    sysRoles: SystemRoles;
}

type PageResult<T> = { data: T[] | null; error: unknown; count?: number | null };

/** Read every row a paged query returns, or refuse. */
async function readAll<T>(what: string, cap: number, page: (from: number, to: number) => PromiseLike<PageResult<T>>): Promise<T[]> {
    const rows: T[] = [];
    let total: number | null = null;
    for (;;) {
        const { data, error, count } = await page(rows.length, rows.length + PAGE_SIZE - 1);
        if (error) {
            log.error('roles matrix read failed', { what, err: error });
            throw new RolesMatrixUnavailable();
        }
        if (total === null && typeof count === 'number') total = count;
        const got = data ?? [];
        if (got.length > 0) rows.push(...got);
        if ((total !== null && total > cap) || rows.length > cap) {
            log.warn('roles matrix read hit its cap', { what, cap });
            throw new RolesMatrixUnavailable();
        }
        if (got.length === 0 || (total !== null && rows.length >= total)) break;
    }
    if (total !== null && rows.length < total) {
        // Rows vanished between pages. Refuse rather than count a short list.
        log.warn('roles matrix read came back short', { what, total, read: rows.length });
        throw new RolesMatrixUnavailable();
    }
    return rows;
}

/** A read started before it is awaited: the promise itself (awaiting it still throws), never an unhandled rejection. */
function quiet<T>(p: Promise<T>): Promise<T> {
    p.catch(() => undefined);
    return p;
}

/**
 * Who among `ids` is actively banned, in chunks of BAN_CHECK_CHUNK, BAN_CHECK_CONCURRENCY at a time; RolesMatrixUnavailable
 * when any chunk cannot answer (no chunk is started after one has failed).
 */
async function activelyBannedOf(organizationId: string, ids: readonly number[]): Promise<Set<number>> {
    const banned = new Set<number>();
    try {
        for (let i = 0; i < ids.length; i += BAN_CHECK_CHUNK * BAN_CHECK_CONCURRENCY) {
            const chunks: number[][] = [];
            for (let j = i; j < Math.min(ids.length, i + BAN_CHECK_CHUNK * BAN_CHECK_CONCURRENCY); j += BAN_CHECK_CHUNK) chunks.push(ids.slice(j, j + BAN_CHECK_CHUNK));
            for (const found of await Promise.all(chunks.map((chunk) => filterActivelyBanned(organizationId, chunk)))) {
                for (const id of found) banned.add(id);
            }
        }
    } catch (err) {
        log.error('roles matrix ban check failed', { err });
        throw new RolesMatrixUnavailable();
    }
    return banned;
}

/** toUser's name rule: the trimmed display name, else the Discord name. */
const labelOf = (row: { name: string | null; display_name: string | null }): string => {
    const display = typeof row.display_name === 'string' ? row.display_name.trim() : '';
    return display || row.name || 'Unknown';
};

/**
 * Load the org's grant matrix whole, or throw RolesMatrixUnavailable.
 *
 * Reads only, every one before the caller decides or writes anything. What does not wait on another read goes out together
 * (the system roles, the catalogue and the roles; then the grants on the roles read, and the members and the Client count on
 * the Client role), and the ban checks run a few chunks at a time. They are awaited in the order they were once read in, so a
 * failure throws exactly what it threw then; a read started for nothing (an earlier one failed) is left to settle unheard.
 */
export async function loadGrantMatrix(organizationId: string): Promise<GrantMatrix> {
    if (!organizationId) throw new Error('loadGrantMatrix: organizationId is required');
    const sysRolesRead = quiet(getSystemRoles(organizationId));
    const clientRoleRead = quiet(sysRolesRead.then((sys) => sys.client?.id ?? null));

    const catalogueRead = quiet(readAll<RolesCatalogueEntry>('permissions', CATALOGUE_CAP, (from, to) => supabase.from('permissions')
        .select('id, name, description, category', { count: 'exact' })
        .order('id', { ascending: true })
        .range(from, to)));
    const roleRowsRead = quiet(readAll<{ id: number; name: string; description: string | null; is_system: boolean | null }>('roles', ROLE_CAP, (from, to) => supabase.from('roles')
        .select('id, name, description, is_system', { count: 'exact' })
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .range(from, to)));
    const grantRowsRead = quiet(roleRowsRead.then((roleRows) => {
        const roleIds = roleRows.map((r) => r.id);
        return roleIds.length === 0 ? [] : readAll<{ role_id: number; permission_id: number }>('role_permissions', GRANT_CAP, (from, to) => supabase.from('role_permissions')
            .select('role_id, permission_id', { count: 'exact' })
            .in('role_id', roleIds)
            .order('role_id', { ascending: true })
            .order('permission_id', { ascending: true })
            .range(from, to));
    }));
    // Clients are unlimited on every plan, so they are counted, never listed: the list is
    // bounded by MEMBER_CAP. `neq` also drops members with no role, who hold nothing (0 is
    // never a role id, for an org whose Client role cannot be resolved).
    const memberRowsRead = quiet(clientRoleRead.then((clientRoleId) => readAll<{ id: number; role_id: number | null; name: string | null; display_name: string | null }>('users', MEMBER_CAP, (from, to) => supabase.from('users')
        .select('id, role_id, name, display_name', { count: 'exact' })
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .neq('role_id', clientRoleId ?? 0)
        .order('id', { ascending: true })
        .range(from, to))));
    const clientCountRead = quiet(clientRoleRead.then(async (clientRoleId) => {
        if (clientRoleId === null) return 0;
        const { count, error } = await supabase.from('users')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .is('deleted_at', null)
            .eq('role_id', clientRoleId);
        if (error || typeof count !== 'number') {
            log.error('roles matrix client count failed', { err: error });
            throw new RolesMatrixUnavailable();
        }
        return count;
    }));
    // When it cannot tell who is banned, it does not conclude that somebody is available.
    const bannedRead = quiet(memberRowsRead.then((rows) => activelyBannedOf(organizationId, rows.map((u) => u.id))));

    const sysRoles = await sysRolesRead;
    const clientRoleId = await clientRoleRead;
    const fullCatalogue = await catalogueRead;
    const roleRows = await roleRowsRead;
    const grantRows = await grantRowsRead;
    const memberRows = await memberRowsRead;
    const clientCount = await clientCountRead;

    // byId / byName know EVERY catalogue row, so a role's grant of a retired permission is still named (the matrix is
    // whole); `catalogue` is what the editor shows and judges, the retired names left out (lib/retiredPermissions.ts).
    const byId = new Map(fullCatalogue.map((p) => [p.id, p]));
    const byName = new Map(fullCatalogue.map((p) => [p.name, p]));
    const catalogue = fullCatalogue.filter((p) => !isRetiredPermission(p.name));
    const roles: RolesMatrixRole[] = roleRows.map((r) => ({ id: r.id, name: r.name, description: r.description ?? null, isSystem: r.is_system === true }));
    const grants = new Map<number, string[]>(roles.map((r) => [r.id, []]));
    for (const g of grantRows) {
        const entry = byId.get(g.permission_id);
        const list = grants.get(g.role_id);
        // A grant we cannot name (or a row for a role we did not read) means the matrix is not whole.
        if (!entry || !list) throw new RolesMatrixUnavailable();
        list.push(entry.name);
    }
    const members: RolesMatrixMember[] = memberRows.map((u) => ({ id: u.id, roleId: u.role_id ?? null, label: labelOf(u) }));
    const banned = await bannedRead;

    return {
        organizationId, catalogue, byName, roles, roleById: new Map(roles.map((r) => [r.id, r])),
        grants, members, clientCount, banned, clientRoleId, sysRoles,
    };
}

// ---------------------------------------------------------------------------
// Pure computations over a matrix.
// ---------------------------------------------------------------------------

/**
 * A retired permission is never shown and never removed (lib/retiredPermissions.ts). What a role SHOWS is its grants
 * without them; what a save STORES is the proposed names plus the retired ones the role already holds; ADDING one is
 * refused (here, and by the escalation check in lib/db/users.ts).
 */
export const shownGrants = (grants: readonly string[]): string[] => grants.filter((g) => !isRetiredPermission(g));
export function storedAfter(current: readonly string[], proposed: readonly string[]): string[] {
    return [...new Set([...shownGrants(proposed), ...current.filter((g) => isRetiredPermission(g))])];
}
function assertNoRetiredAdds(current: readonly string[], proposed: readonly string[]): void {
    const added = proposed.filter((p) => isRetiredPermission(p) && !current.includes(p));
    if (added.length > 0) throw new Error(retiredRefusal(added));
}

/** A stable version of a role's grant set (as the editor shows it): the save refuses when it no longer matches. */
export function roleBaseVersion(grants: readonly string[]): string {
    const sorted = [...new Set(grants)].sort();
    return createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 32);
}

/** Members who count as holders, per role: live (the read), not banned, not a Client. */
function eligibleByRole(m: GrantMatrix): Map<number, RolesMatrixMember[]> {
    const out = new Map<number, RolesMatrixMember[]>();
    for (const member of m.members) {
        if (member.roleId === null || member.roleId === m.clientRoleId || m.banned.has(member.id)) continue;
        const list = out.get(member.roleId);
        if (list) list.push(member); else out.set(member.roleId, [member]);
    }
    return out;
}

/** What each role resolves to (the gate's set), with one role's grants swapped for a proposal. */
function resolvedByRole(m: GrantMatrix, override?: { roleId: number; grants: readonly string[] }): Map<number, string[]> {
    const out = new Map<number, string[]>();
    for (const role of m.roles) {
        const roleGrants = override && override.roleId === role.id ? override.grants : (m.grants.get(role.id) ?? []);
        out.set(role.id, resolvePermissions({ roleGrants }));
    }
    return out;
}

function holdersOf(permission: string, resolved: Map<number, string[]>, eligible: Map<number, RolesMatrixMember[]>): RolesMatrixMember[] {
    const out: RolesMatrixMember[] = [];
    for (const [roleId, members] of eligible) {
        if (grantsHold(resolved.get(roleId) ?? [], permission)) out.push(...members);
    }
    return out.sort((a, b) => a.id - b.id);
}

function holderCount(permission: string, resolved: Map<number, string[]>, eligible: Map<number, RolesMatrixMember[]>): number {
    let n = 0;
    for (const [roleId, members] of eligible) {
        if (grantsHold(resolved.get(roleId) ?? [], permission)) n += members.length;
    }
    return n;
}

/**
 * answered: the permissions a save would leave with NOBODY able to exercise them — held by ≥1
 * before, by 0 after. Every catalogue permission is in scope; one already held by nobody is not
 * a refusal (it belongs to the held-by-nobody report).
 */
export function zeroHolderLosses(m: GrantMatrix, roleId: number, proposed: readonly string[]): RolesCatalogueEntry[] {
    const eligible = eligibleByRole(m);
    const before = resolvedByRole(m);
    const after = resolvedByRole(m, { roleId, grants: proposed });
    const out: RolesCatalogueEntry[] = [];
    for (const entry of m.catalogue) {
        const heldBefore = holderCount(entry.name, before, eligible);
        const heldAfter = holderCount(entry.name, after, eligible);
        if (heldBefore >= 1 && heldAfter === 0) out.push(entry);
    }
    return out;
}

function grantDiff(current: readonly string[], proposed: readonly string[]): { added: string[]; removed: string[] } {
    const cur = new Set(current);
    const next = new Set(proposed);
    return { added: proposed.filter((p) => !cur.has(p)), removed: current.filter((p) => !next.has(p)) };
}

const toMember = (m: RolesMatrixMember): RoleEditorMember => ({ id: m.id, label: m.label });
const toPermission = (e: RolesCatalogueEntry): RoleEditorPermission => ({ id: e.id, name: e.name, description: e.description, category: e.category });
/** A permission as the editor's checkbox shows it: the catalogue label verbatim, else its name. */
const labelOfPermission = (e: RolesCatalogueEntry): string => e.description || e.name;
const lockOf = (m: GrantMatrix, roleId: number): RoleLock => (m.clientRoleId !== null && roleId === m.clientRoleId ? 'client' : null);
/** Live members on a role, banned included (they are still on it). Never called for the Client role. */
const membersOnRole = (m: GrantMatrix, roleId: number): RolesMatrixMember[] => m.members.filter((x) => x.roleId === roleId);
/** The actor's ROLE grants — never the resolved set. A role outside the org holds nothing. */
const actorRoleGrants = (m: GrantMatrix, actor: Partial<User>): string[] =>
    (actor.roleId && m.roleById.has(actor.roleId) ? m.grants.get(actor.roleId) ?? [] : []);

/** Which higher rung keeps `permission` in `held`, if one does. */
const rungKeeping = (held: readonly string[], permission: string): string | null =>
    (PERMISSION_SATISFIED_BY[permission] ?? []).find((alt) => held.includes(alt)) ?? null;

// ---------------------------------------------------------------------------
// Input.
// ---------------------------------------------------------------------------

function toId(value: unknown, what: string): number {
    const n = typeof value === 'number' ? value : (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`Invalid ${what}.`);
    return n;
}

function readNameList(value: unknown, max: number): string[] {
    if (!Array.isArray(value)) throw new Error('Permissions must be a list.');
    if (value.length > max) throw new Error(`At most ${max} permissions.`);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const v of value) {
        if (typeof v !== 'string' || v.length === 0 || v.length > 128) throw new Error('Permissions must be a list of names.');
        if (!seen.has(v)) { seen.add(v); out.push(v); }
    }
    return out;
}

/** Unknown names are refused with the list — never silently dropped, so the preview and the write agree. */
function assertKnown(names: readonly string[], m: GrantMatrix): void {
    const unknown = names.filter((n) => !m.byName.has(n));
    if (unknown.length === 0) return;
    const shown = unknown.slice(0, 5).map((n) => n.slice(0, 64)).join(', ');
    const more = unknown.length > 5 ? ` and ${unknown.length - 5} more` : '';
    throw new Error(`${unknown.length === 1 ? 'Unknown permission' : 'Unknown permissions'}: ${shown}${more}.`);
}

function assertActor(actor: Partial<User> | null | undefined, organizationId: string, roleId: number): Partial<User> & { id: number } {
    if (!actor || typeof actor.id !== 'number' || !actor.id) {
        throw refusedDenial(ACTOR_UNKNOWN_WORDS, {
            auditEvent: 'authz.denied',
            fields: { organizationId, roleId },
        });
    }
    return actor as Partial<User> & { id: number };
}

const CLIENT_LOCKED_MESSAGE = 'The Client role is locked and its permissions cannot be changed.';

/**
 * The role is in the caller's org and is not the locked Client role. Checked BEFORE the matrix,
 * so the lock holds even when the matrix cannot be read.
 *
 * Only the SAVE audits its refusals: a write aimed at a role outside the org or at the locked
 * Client role is an attempt worth a security record. The read-only paths (preview, test) refuse
 * the same roles with a plain Error — a role deleted in another tab, or an editor that opened
 * the Client role, is not an attack, and a false record would feed the suspect detector.
 */
async function assertEditableRole(roleId: number, organizationId: string, forSave: boolean): Promise<void> {
    const { data: role, error } = await supabase.from('roles')
        .select('id, organization_id')
        .eq('id', roleId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Could not load the role.' });
    if (!role || role.organization_id !== organizationId) {
        if (!forSave) throw new Error('Role not found.');
        throw new SecurityDenial('Cannot modify role permissions: Role does not belong to your organization', {
            auditEvent: 'authz.role_escalation.denied',
            fields: { organizationId, roleId },
        });
    }
    // THE CLIENT ROLE IS LOCKED: clients do not count against member capacity, so the client set cannot be given member
    // powers. Keyed on the system Client role ID; one that cannot be placed (renamed, or two) fails closed, since any role
    // might then be it (the read-only paths in the matrix's words, below).
    const sysRoles = await getSystemRoles(organizationId);
    if (!sysRoles.client) {
        if (!forSave) throw new Error('Could not place the Client role.');
        throw clientRoleUnplacedDenial({ organizationId, roleId });
    }
    if (sysRoles.client?.id === roleId) {
        if (!forSave) throw new Error(CLIENT_LOCKED_MESSAGE);
        throw new SecurityDenial(CLIENT_LOCKED_MESSAGE, {
            auditEvent: 'authz.role_escalation.denied',
            fields: { organizationId, roleId },
        });
    }
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

/** admin:get_role_details — the role, the catalogue, who is on the role, and the version to save against. */
export async function getRoleDetails(roleId: unknown, organizationId?: string): Promise<RoleDetails> {
    if (!organizationId) throw new Error('getRoleDetails: organizationId is required');
    const id = toId(roleId, 'role');
    const m = await loadGrantMatrix(organizationId);
    const role = m.roleById.get(id);
    if (!role) throw new Error('Role not found.');
    const grants = shownGrants(m.grants.get(id) ?? []);
    const lock = lockOf(m, id);
    const onRole = lock === 'client' ? [] : membersOnRole(m, id);
    const holderTotal = lock === 'client' ? m.clientCount : onRole.length;
    return {
        role: { id: role.id, organization_id: organizationId, name: role.name, description: role.description, is_system: role.isSystem, permissions: grants },
        allPermissions: m.catalogue.map(toPermission),
        clientRoleId: m.clientRoleId,
        holderCount: holderTotal,
        holders: onRole.slice(0, NAMED_LIST_MAX).map(toMember),
        moreHolders: lock === 'client' ? 0 : Math.max(0, onRole.length - NAMED_LIST_MAX),
        baseVersion: roleBaseVersion(grants),
        lock,
    };
}

/** admin:get_roles_overview — the set list, and what is held by nobody or by exactly one person. */
export async function getRolesOverview(organizationId?: string): Promise<RolesOverview> {
    if (!organizationId) throw new Error('getRolesOverview: organizationId is required');
    const m = await loadGrantMatrix(organizationId);
    const eligible = eligibleByRole(m);
    const resolved = resolvedByRole(m);
    const unheld: string[] = [];
    const soleHeld: RolesOverview['soleHeld'] = [];
    for (const entry of m.catalogue) {
        const holders = holdersOf(entry.name, resolved, eligible);
        if (holders.length === 0) unheld.push(entry.name);
        else if (holders.length === 1) soleHeld.push({ permission: entry.name, holder: toMember(holders[0]) });
    }
    const onRoleCount = new Map<number, number>();
    for (const x of m.members) if (x.roleId !== null) onRoleCount.set(x.roleId, (onRoleCount.get(x.roleId) ?? 0) + 1);
    return {
        catalogueSize: m.catalogue.length,
        roles: m.roles.map((r) => ({
            id: r.id,
            name: r.name,
            description: r.description,
            isSystem: r.isSystem,
            lock: lockOf(m, r.id),
            grantCount: shownGrants(m.grants.get(r.id) ?? []).length,
            holderCount: lockOf(m, r.id) === 'client' ? m.clientCount : (onRoleCount.get(r.id) ?? 0),
        })),
        unheld,
        soleHeld,
    };
}

/** The preview, computed over a matrix. The save recomputes the parts it enforces. */
export function buildRolePreview(m: GrantMatrix, roleId: number, proposedNames: readonly string[], actor: Partial<User>): RolePermissionsPreview {
    const stored = m.grants.get(roleId) ?? [];
    const current = shownGrants(stored);
    // What the save would store: the shown proposal plus the retired grants the role keeps (never shown, never removed).
    const proposed = storedAfter(stored, proposedNames);
    const { added, removed } = grantDiff(current, shownGrants(proposed));
    const eligible = eligibleByRole(m);
    const before = resolvedByRole(m);
    const after = resolvedByRole(m, { roleId, grants: proposed });
    const roleBefore = before.get(roleId) ?? [];
    const roleAfter = after.get(roleId) ?? [];
    const onRole = eligible.get(roleId) ?? [];
    const changed = added.length > 0 || removed.length > 0;

    const effects: RolePermissionEffect[] = [];
    for (const entry of m.catalogue) {
        const had = grantsHold(roleBefore, entry.name);
        const has = grantsHold(roleAfter, entry.name);
        if (had === has) continue;
        const effect: RolePermissionEffect = { permission: entry.name, description: entry.description, direction: has ? 'gain' : 'lose', affectedCount: onRole.length };
        if (!has) {
            const remaining = holdersOf(entry.name, after, eligible);
            effect.remainingAfter = {
                count: remaining.length,
                sample: remaining.slice(0, REMAINING_SAMPLE_MAX).map((x) => ({
                    ...toMember(x),
                    via: { kind: 'role' as const, roleName: (x.roleId !== null ? m.roleById.get(x.roleId)?.name : undefined) ?? '' },
                })),
            };
        }
        effects.push(effect);
    }
    const impliedNoChange = removed
        .map((g) => ({ permission: g, by: rungKeeping(roleAfter, g) }))
        .filter((x): x is { permission: string; by: string } => x.by !== null);
    const lost = zeroHolderLosses(m, roleId, proposed);
    const verdict = checkRoleEscalation({
        actorRoleId: actor.roleId, actorRoleGrants: actorRoleGrants(m, actor), roleId,
        currentGrants: stored, proposedGrants: proposed, sysRoles: m.sysRoles,
    });
    const tierFrom = inferUserRoleTier(roleBefore);
    const tierTo = inferUserRoleTier(roleAfter);
    const byName = (n: string) => m.byName.get(n);
    return {
        roleId,
        baseVersion: roleBaseVersion(current),
        grants: {
            added: added.map(byName).filter((e): e is RolesCatalogueEntry => !!e).map(toPermission),
            removed: removed.map(byName).filter((e): e is RolesCatalogueEntry => !!e).map(toPermission),
        },
        effects,
        impliedNoChange,
        affected: changed
            ? { count: onRole.length, members: onRole.slice(0, NAMED_LIST_MAX).map(toMember), more: Math.max(0, onRole.length - NAMED_LIST_MAX) }
            : { count: 0, members: [], more: 0 },
        zeroHolder: { refused: lost.length > 0, permissions: lost.map((e) => ({ name: e.name, description: e.description })) },
        escalation: verdict.refused
            // 'retired' cannot reach here (previewRolePermissions refuses a retired add first); it reads as not held.
            ? { refused: true, reason: verdict.reason === 'retired' ? 'not_held' : verdict.reason, permissions: verdict.reason === 'tier' ? [] : verdict.permissions }
            : { refused: false, reason: null, permissions: [] },
        tierChange: tierFrom !== tierTo ? { from: tierFrom, to: tierTo } : null,
    };
}

/** admin:preview_role_permissions — read-only. */
export async function previewRolePermissions(input: {
    organizationId: string; roleId: unknown; permissionNames: unknown; actor: Partial<User> | null | undefined;
}): Promise<RolePermissionsPreview> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('previewRolePermissions: organizationId is required');
    const roleId = toId(input.roleId, 'role');
    const actor = assertActor(input.actor, organizationId, roleId);
    const names = readNameList(input.permissionNames, CATALOGUE_CAP);
    await assertEditableRole(roleId, organizationId, false);
    const m = await loadGrantMatrix(organizationId);
    assertKnown(names, m);
    assertNoRetiredAdds(m.grants.get(roleId) ?? [], names);
    return buildRolePreview(m, roleId, names, actor);
}

/**
 * admin:test_role_change — one member against the proposed set. Answers for the named
 * permissions only (≤20), never the member's whole set: other members' permission arrays are an
 * escalation target map. The target is live, in the org, and not a Client.
 */
export async function testRoleChange(input: {
    organizationId: string; roleId: unknown; permissionNames: unknown; targetUserId: unknown; permissions?: unknown;
}): Promise<RoleChangeTest> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('testRoleChange: organizationId is required');
    const roleId = toId(input.roleId, 'role');
    const targetId = toId(input.targetUserId, 'member');
    const names = readNameList(input.permissionNames, CATALOGUE_CAP);
    const asked = input.permissions == null ? null : readNameList(input.permissions, TEST_PERMISSION_MAX);
    await assertEditableRole(roleId, organizationId, false);

    const { data: target, error } = await supabase.from('users')
        .select('id, organization_id, role_id, deleted_at, name, display_name')
        .eq('id', targetId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Could not load the member.' });
    if (!target || target.organization_id !== organizationId) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: targetId },
        });
    }
    if (target.deleted_at) throw new Error('That member has left.');

    const m = await loadGrantMatrix(organizationId);
    // Fails closed (member_office_grants' rule, officeGrantReads.ts): with no Client role to place, the target cannot be
    // told from a Client, so nothing past here is read or named (their offices least of all).
    if (m.clientRoleId === null) throw new Error('Could not place the Client role.');
    if (target.role_id === m.clientRoleId) throw new Error('Clients can\'t be tested here.');
    assertKnown(names, m);
    if (asked) assertKnown(asked, m);

    const stored = m.grants.get(roleId) ?? [];
    assertNoRetiredAdds(stored, names);
    const current = shownGrants(stored);
    const { added, removed } = grantDiff(current, shownGrants(names));
    const roleBefore = resolvePermissions({ roleGrants: stored });
    const roleAfter = resolvePermissions({ roleGrants: storedAfter(stored, names) });
    const targetRoleId = target.role_id ?? null;
    const onRole = targetRoleId === roleId;
    const targetBefore = targetRoleId !== null ? resolvePermissions({ roleGrants: m.grants.get(targetRoleId) ?? [] }) : [];
    const targetAfter = onRole ? roleAfter : targetBefore;

    let list: string[];
    if (asked) list = asked;
    else {
        const flips = m.catalogue.map((e) => e.name).filter((p) => grantsHold(roleBefore, p) !== grantsHold(roleAfter, p));
        list = [...new Set([...flips, ...added, ...removed])];
    }
    const shown = list.slice(0, TEST_PERMISSION_MAX);

    const sourceOf = (held: readonly string[], p: string): { source: 'role' | 'implied' | null; impliedBy: string | null } => {
        if (held.includes(p)) return { source: 'role', impliedBy: null };
        const by = rungKeeping(held, p);
        return by ? { source: 'implied', impliedBy: by } : { source: null, impliedBy: null };
    };
    // The office line, by member_office_grants' own rule (lib/db/officeGrantReads.ts), read only for a live, in-org,
    // non-Client target (refused above). A failed read never fails the test: it says Unavailable.
    const offices = await officeLineOf(organizationId, target.id, targetRoleId);
    const officesFor = (p: string) => {
        if (offices.line !== 'on') return {};
        const out: Array<{ id: number; name: string; until: string | null }> = [];
        for (const [granted, list] of offices.grants) {
            if (!permissionSatisfied([granted], p)) continue;
            for (const o of list) if (!out.some((x) => x.id === o.id)) out.push({ id: o.id, name: o.name, until: o.until });
        }
        return { offices: out };
    };
    return {
        target: {
            id: target.id,
            label: labelOf(target),
            roleName: (targetRoleId !== null ? m.roleById.get(targetRoleId)?.name : undefined) ?? '',
            onRole,
        },
        results: shown.map((p) => {
            const before = permissionSatisfied(targetBefore, p);
            const after = permissionSatisfied(targetAfter, p);
            return { permission: p, description: m.byName.get(p)?.description ?? null, before, after, ...sourceOf(after ? targetAfter : targetBefore, p), ...officesFor(p) };
        }),
        more: list.length - shown.length,
        officeLine: offices.line,
    };
}

/** The office line's read for one member: 'on' with what each office gives, 'off', or 'unavailable' (logged). */
async function officeLineOf(organizationId: string, memberId: number, roleId: number | null): Promise<{ line: RoleChangeTest['officeLine']; grants: ReadonlyMap<string, ReadonlyArray<{ id: number; name: string; until: string | null }>> }> {
    try {
        // Lazy: officeGrantReads sits outside the lib/db.ts barrel this file is under.
        const { readOfficeGrantSources } = await import('./officeGrantReads.js');
        const read = await readOfficeGrantSources(organizationId, { id: memberId, roleId });
        return { line: read.on ? 'on' : 'off', grants: read.grants };
    } catch (err) {
        log.warn('test role change: the office line could not be read', { organizationId, targetUserId: memberId, err });
        return { line: 'unavailable', grants: new Map() };
    }
}

// ---------------------------------------------------------------------------
// The save.
// ---------------------------------------------------------------------------

/** ZERO_HOLDER: names the first permission by its label, and says what to do. */
function zeroHolderMessage(lost: readonly RolesCatalogueEntry[]): string {
    const label = labelOfPermission(lost[0]);
    const others = lost.length - 1;
    if (others === 0) return `Nobody else has ${label}. Give it to another role first.`;
    return `Nobody else has ${label} or ${others} other ${others === 1 ? 'permission' : 'permissions'}. Give them to another role first.`;
}

/** Refresh the clients of the members whose permissions changed: per id up to 25, else one bulk event. */
function fanOutUserUpdate(organizationId: string, userIds: readonly number[]): void {
    if (userIds.length === 0) return;
    // Whoever this role's save touched may have lost a net, at once.
    signalCutOff(organizationId, userIds, 'role_permissions');
    if (userIds.length <= FANOUT_PER_ID_MAX) {
        for (const userId of userIds) broadcastToOrg(organizationId, 'user_update', { userId });
        return;
    }
    broadcastToOrg(organizationId, 'user_update', { bulk: true, count: userIds.length });
}

const SAVE_FAILED_MESSAGE = 'Could not save the role.';

/**
 * The save's delete failed AFTER its insert landed, so the role holds the union of both
 * versions. Delete the just-inserted grants to put the pre-save set back. If that fails too,
 * the added grants are LIVE: record it (outcome 'partial', ids and counts only) and tell the
 * holders' clients, exactly as a finished save would, so a grant never lands unaudited. The
 * caller throws the save's failure either way.
 */
async function undoInsertedGrants(input: {
    organizationId: string; actorUserId: number; roleId: number;
    addedIds: readonly number[]; removedIds: readonly number[]; affected: readonly number[]; err: unknown;
}): Promise<void> {
    const { organizationId, actorUserId, roleId, addedIds, removedIds, affected, err } = input;
    log.error('role save: delete failed after insert', { organizationId, roleId, err });
    if (addedIds.length === 0) return; // nothing landed: the role is as it was
    const { error: undoError } = await supabase.from('role_permissions')
        .delete()
        .eq('role_id', roleId)
        .in('permission_id', addedIds);
    if (!undoError) return;
    log.error('role save: rollback failed; the added grants are live', { organizationId, roleId, err: undoError });
    securityAudit({
        event: 'authz.role_permissions.changed',
        outcome: 'partial',
        organizationId,
        actorUserId,
        roleId,
        addedCount: addedIds.length,
        removedCount: 0,
        removeFailedCount: removedIds.length,
        affectedCount: affected.length,
    });
    broadcastToOrg(organizationId, 'reference_update', {});
    fanOutUserUpdate(organizationId, affected);
}

/**
 * admin:update_role_permissions — the ONE write path for a tenant role's permission set. See the
 * header for the refusal order. The write is a DIFF (insert the added grants, then delete the
 * removed ones — so a failure part-way never leaves the role holding less than either version),
 * both errors checked. A delete that fails after the insert landed puts the pre-save set back
 * (undoInsertedGrants), and audits the union as 'partial' when even that fails. One success
 * audit (ids and counts only); `reference_update` for the role list and the `user_update`
 * fan-out so holders' clients re-read their permissions.
 */
export async function updateRolePermissions(
    roleId: unknown,
    permissionNames: unknown,
    organizationId: string | undefined,
    opts: { actor: Partial<User> | null | undefined; baseVersion: unknown },
): Promise<RolePermissionsSaveResult> {
    // Fail closed: without an org the role-ownership check below would be skipped,
    // leaving an unscoped rewrite of ANY role's permissions (privilege escalation).
    if (!organizationId) throw new Error('updateRolePermissions: organizationId is required');
    const id = toId(roleId, 'role');
    const actor = assertActor(opts.actor, organizationId, id);
    const names = readNameList(permissionNames, CATALOGUE_CAP);

    await assertEditableRole(id, organizationId, true);
    const m = await loadGrantMatrix(organizationId);
    assertKnown(names, m);

    const current = m.grants.get(id) ?? [];
    // The escalation check sees the proposal as sent, so a retired name ADDED is refused there (by anyone).
    await assertCanManageRolePermissions(actor, id, names, organizationId, {
        currentGrants: current,
        actorRoleGrants: actorRoleGrants(m, actor),
        labels: new Map(m.catalogue.map((e) => [e.name, labelOfPermission(e)])),
    });
    assertNoRetiredAdds(current, names);
    // What is stored: the shown proposal, plus the retired grants the role keeps for a rollback (never shown, never removed).
    const finalNames = storedAfter(current, names);

    if (typeof opts.baseVersion !== 'string' || opts.baseVersion !== roleBaseVersion(shownGrants(current))) {
        throw new RenderableDenial('This role changed while you were editing. Reload and try again.', {
            auditEvent: 'authz.role_permissions.stale_refused',
            outcome: 'refused',
            clientCode: 'STALE_PREVIEW',
            httpStatus: 409,
            fields: { organizationId, roleId: id },
        });
    }

    const { added, removed } = grantDiff(current, finalNames);
    if (added.length === 0 && removed.length === 0) return { affectedCount: 0, baseVersion: roleBaseVersion(shownGrants(current)) };

    const lost = zeroHolderLosses(m, id, finalNames);
    if (lost.length > 0) {
        throw new RenderableDenial(zeroHolderMessage(lost), {
            auditEvent: 'authz.role_permissions.zero_holder_refused',
            outcome: 'refused',
            clientCode: 'ZERO_HOLDER',
            httpStatus: 409,
            fields: { organizationId, roleId: id, lostCount: lost.length },
            data: { permissions: lost.map((e) => ({ name: e.name, description: e.description })) },
        });
    }

    const idOf = (n: string): number => {
        const entry = m.byName.get(n);
        if (!entry) throw new RolesMatrixUnavailable();
        return entry.id;
    };
    const addedIds = added.map(idOf);
    const removedIds = removed.map(idOf);
    const affected = (eligibleByRole(m).get(id) ?? []).map((x) => x.id);
    if (addedIds.length > 0) {
        const { error } = await supabase.from('role_permissions').insert(addedIds.map((permission_id) => ({ role_id: id, permission_id })));
        handleSupabaseError({ error, message: SAVE_FAILED_MESSAGE });
    }
    if (removedIds.length > 0) {
        const { error } = await supabase.from('role_permissions')
            .delete()
            .eq('role_id', id)
            .in('permission_id', removedIds);
        if (error) {
            await undoInsertedGrants({ organizationId, actorUserId: actor.id, roleId: id, addedIds, removedIds, affected, err: error });
            throw new Error(SAVE_FAILED_MESSAGE);
        }
    }

    securityAudit({
        event: 'authz.role_permissions.changed',
        outcome: 'allowed',
        organizationId,
        actorUserId: actor.id,
        roleId: id,
        addedCount: added.length,
        removedCount: removed.length,
        affectedCount: affected.length,
    });
    broadcastToOrg(organizationId, 'reference_update', {});
    fanOutUserUpdate(organizationId, affected);
    // An ask this save answered closes now (granted, the member told), and a manager who can no longer give loses their
    // copy; best effort (logged). The access_asks clock is the guarantee.
    await settleAccessAsksAfterChange(organizationId);

    return { affectedCount: affected.length, baseVersion: roleBaseVersion(shownGrants(finalNames)) };
}

/** Said when the Admin role holds a permission by the time its restore writes: nothing to give back. */
export const ADMIN_ROLE_NOT_BARE_WORDS = 'The Admin role already holds permissions, so nothing was changed.';

/**
 * The owner's way back from an Admin role that holds no permission, the portal's Restore (org:restore_admin_role). The Admin
 * role alone gets every catalogued permission but a retired one, as the seed gives it; no other set, no branding and no
 * setting changes (Repair structure, which resets those, stays its own act). `roleId` is the org's Admin role as
 * lib/orgSetup.ts adminRoleAsRead placed it ('bare'), never an id from a payload. It only adds, and only to a role holding
 * nothing, read again here (409 in words otherwise), so it undoes nobody's choice: no base version, no escalation or
 * zero-holder judgement (each is about a removal or an editor's own grants). The role is in the org and is not the locked
 * Client role (assertEditableRole). One audit, `reference_update`, and the `user_update` fan-out, which the comms cut hears.
 */
export async function restoreBareAdminRole(organizationId: string, roleId: number, actorUserId: string): Promise<{ restored: number }> {
    if (!organizationId) throw new Error('restoreBareAdminRole: organizationId is required');
    const id = toId(roleId, 'role');
    await assertEditableRole(id, organizationId, true);
    const m = await loadGrantMatrix(organizationId);
    // A retired grant gates nothing (an Admin set emptied in the editor keeps v15's), so it is not holding something.
    if (shownGrants(m.grants.get(id) ?? []).length > 0) {
        throw new RenderableDenial(ADMIN_ROLE_NOT_BARE_WORDS, {
            auditEvent: 'authz.role_permissions.stale_refused',
            outcome: 'refused',
            clientCode: 'ADMIN_ROLE_NOT_BARE',
            httpStatus: 409,
            fields: { organizationId, roleId: id },
        });
    }
    const permissionIds = m.catalogue.map((e) => e.id);
    if (permissionIds.length === 0) throw new RolesMatrixUnavailable();
    // A restore landing at the same moment adds the same rows: the second adds nothing.
    const { error } = await supabase.from('role_permissions')
        .upsert(permissionIds.map((permission_id) => ({ role_id: id, permission_id })), { ignoreDuplicates: true });
    handleSupabaseError({ error, message: 'Could not restore the Admin role.' });

    const affected = (eligibleByRole(m).get(id) ?? []).map((x) => x.id);
    securityAudit({
        event: 'authz.role_permissions.changed',
        outcome: 'allowed',
        organizationId,
        actorUserId,
        roleId: id,
        addedCount: permissionIds.length,
        removedCount: 0,
        affectedCount: affected.length,
    });
    broadcastToOrg(organizationId, 'reference_update', {});
    fanOutUserUpdate(organizationId, affected);
    await settleAccessAsksAfterChange(organizationId);
    return { restored: permissionIds.length };
}
