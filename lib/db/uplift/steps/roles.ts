// The permission resolver's first-run report, as an uplift step.
//
// The resolver's first run changes nothing anybody can do (lib/permissionResolver.ts: toUser passes
// role grants only). What v16 CAN do on day one is say, once, the one inherited grant that is wider
// than an org may have meant: `admin:broadcast:eam`, the gate of the emergency message
// (api/services.ts `broadcast:eam` / `broadcast:alert`). It is a seeded Dispatcher default
// (lib/db/seeder.ts), and an emergency message rings every member who gets them (the receive set,
// Clients never) — a bell row and a push each, plus a Discord post. So the admins who edit roles
// (`admin:config:roles`) are told how many people could send one when v16 arrived, and where to
// narrow it.
//
// FYI ONLY (`owedSources: []`): "narrow it" is a link to the roles editor, not owed work — an owed
// row would need a "keep as is" resolving action that does not exist, and nobody could clear it.
// No `apply()`: the step changes nothing.
//
// THE COUNT, frozen at first write, is what the gate admits — the same rule the roles editor's
// blast radius uses on release day (lib/permissionHolders.ts): live members (`deleted_at IS NULL`)
// whose ROLE holds the permission through the ladder (grantsSatisfying / rolesHolding — no
// system-Admin top-up, no office source in v16.0), minus the actively banned (lib/db/bans.ts
// filterActivelyBanned's rule: a user_id ban, not lifted, with no expiry or one still ahead —
// asked of the server, so expired bans that were never lifted are not read at all). The system
// Client role is NOT counted: `broadcast:` is a Client-denied namespace (api/services.ts
// CLIENT_DENIED_NAMESPACES), so the gate refuses a Client by the Client ROLE ID whatever their
// role drifted into. The Client role is identified the way getSystemRoles does (systemClientRoleId
// below). Every read is exact (./reads.ts): paged past the server's row limit, and a cap or rows
// changing mid-read fail the step — an undercount is never frozen.
//
// WRITTEN ONLY WHEN SOMEONE OUTSIDE THE SYSTEM ADMIN ROLE COULD SEND IT: an org whose only senders
// are its Admins is told nothing. The Admin role is identified the way lib/db/common.ts
// getSystemRoles does (slot four of the `is_system` roles, else the role named "Admin", else the
// org's fourth role), through the handle — the same mirror ./notices.ts clientRoleHoldsPermission
// keeps for the Client role. An org whose Admin role cannot be identified has nobody provably
// inside it, so its senders are all "outside".
//
// THE OFFICE CENSUS (operator only — the report's `defaulted` / `unmatched`, never a notice): how
// many filled offices grant nothing because office grants are off, how many offices name a
// permission no office may ever grant (lib/officeGrants.ts), and which offices name a permission
// the catalogue does not have. There is no member-facing office row in 16.0.
//
// It reads no presence and no last-seen column (the handle refuses both — ../context.ts).

import { grantsSatisfying, rolesHolding } from '../../../permissionHolders.js';
import { isNeverOfficeGrantable } from '../../../officeGrants.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UNMATCHED_IDS_CAP, UpliftStepError } from '../types.js';
import { placeOf } from '../../../adminConsole/pages.js';
import { placedClientIdOf, placeSystemRoleSlots } from '../../../clientRolePlacement.js';
import { CLIENT_DEFAULT_PERMS } from '../../../clientRolePermissions.js';

/** The emergency alert's gate (api/services.ts `broadcast:eam` / `broadcast:alert`). */
export const EMERGENCY_PERMISSION = 'admin:broadcast:eam';
/** The notice's tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`: the audience gates it). */
export const ROLES_NOTICE_MODULE = 'roles';
export const EMERGENCY_NOTICE_KEY = 'emergency_senders';
export const EMERGENCY_NOTICE_PRIORITY = 5;
/** The people who can narrow it: the roles editor's gate (api/services.ts `admin:update_role_permissions`). */
export const ROLES_AUDIENCE = 'admin:config:roles';

/**
 * Where the grant is taken away, in the LIVE words: the console page that holds the editor, through the page registry
 * (lib/adminConsole/pages.ts `placeOf('people.sets')` — "Admin Console › People › Permission sets"). Written into a
 * FROZEN row — a move changes this in the same commit, before the release's uplift runs. tests/upliftRolesPlace.test.ts
 * walks it through the rendered console.
 */
export const ROLES_SETTING_PLACE = placeOf('people.sets');
/**
 * The permission's label in the permission-set editor: each card shows the catalogue's description (lib/db/system.ts
 * GLOBAL_PERMISSIONS). Pinned by tests/upliftRolesPlace.test.ts. The catalogue is one global table that Repair re-describes
 * (lib/db/system.ts repairDatabase), so the deploy runs one Repair before anyone reads this notice.
 */
export const EAM_PERMISSION_LABEL = 'Send an emergency message';
/** A view key (the spine's link rule); the Admin tabs are not addressable. */
export const ROLES_LINK = 'admin';
export const ROLES_LINK_LABEL = 'Have a look →';

const people = (n: number): string => (n === 1 ? '1 person' : `${n} people`);

/**
 * "To every member", not "to everyone": an emergency message reaches the members who get them,
 * never a Client. Frozen at the release's uplift run.
 */
export const emergencySendersTitle = (n: number): string => `${people(n)} could send an emergency message to every member`;
/** The body is only the action: the title already says who and how many. The label is quoted: it reads as a sentence otherwise. */
export const EMERGENCY_SENDERS_BODY = `To narrow it, remove “${EAM_PERMISSION_LABEL}” from a permission set in ${ROLES_SETTING_PLACE}.`;

/**
 * Bounds on each read. Every one is exact (../reads.ts): above its cap the step fails, it never
 * counts part; below it the rows are paged, so a cap above the server's row limit still reads whole.
 */
const PERMISSION_ROW_CAP = 50;
const ORG_ROLE_CAP = 500;
const ROLE_GRANT_CAP = 5000;
const BAN_ROW_CAP = 2000;
const POSITION_CAP = 500;
const OPEN_SEAT_CAP = 2000;
/** Distinct permission names across an org's offices the census will look up. */
const OFFICE_NAME_CAP = 1000;

export type RoleRow = { id: number; name: string | null; is_system: boolean | null };
type GrantRow = { role_id: number; permission_id: number };
type BanRow = { user_id: number | null };
type PositionRow = { id: number; permissions_granted: unknown };
type SeatRow = { position_id: number; user_id: number };

/**
 * The org's system Admin role id, found as lib/db/common.ts getSystemRoles finds it (lib/clientRolePlacement.ts
 * placeSystemRoleSlots: by name first, the seed order only beside a placed Client, never the Client role). `roles` must be
 * the org's roles in id order. Null when the slot cannot be told.
 */
export function systemAdminRoleId(roles: readonly RoleRow[]): number | null {
    return placeSystemRoleSlots(roles).admin?.id ?? null;
}

/**
 * The org's system Client role id, placed as lib/db/common.ts getSystemRoles places it (lib/clientRolePlacement.ts: the
 * seeder's flag, never id order or the org's first role; the ../notices.ts clientRoleHoldsPermission mirror). Null when it
 * cannot be placed.
 */
export function systemClientRoleId(roles: readonly RoleRow[]): number | null {
    return placedClientIdOf(roles);
}

/** systemClientRoleId, or the step refuses for the org: a Client role that cannot be placed fails closed, nothing counted or granted on a guess. */
export function requireSystemClientRoleId(roles: readonly RoleRow[]): number {
    const id = systemClientRoleId(roles);
    if (id === null) throw new UpliftStepError("the org's Client role could not be placed; nothing was counted or granted");
    return id;
}

export interface EmergencySenders {
    /** Live, not-actively-banned members whose role holds the permission. */
    count: number;
    /** Of those, the ones NOT on the system Admin role. */
    outsideAdmin: number;
}

/**
 * Who could send the emergency alert in this org (the module comment's rule). Org-scoped: throws
 * without an org. Every read is exact; any failure throws UpliftStepError.
 */
export async function countEmergencySenders(db: UpliftDb, organizationId: string, now: number): Promise<EmergencySenders> {
    if (!organizationId) throw new Error('countEmergencySenders: organizationId is required');
    const none: EmergencySenders = { count: 0, outsideAdmin: 0 };

    // The catalogue rows that satisfy the gate (the ladder's alternatives included — none today).
    const names = grantsSatisfying(EMERGENCY_PERMISSION);
    const perms = await readExactly<{ id: number; name: string }>('the emergency alert permission', PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', names),
        (from, to) => db.from('permissions').select('id, name').in('name', names)
            .order('id', { ascending: true }).range(from, to));
    if (perms.length === 0) return none;

    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    if (roles.length === 0) return none;

    const roleIds = roles.map((r) => r.id);
    const permissionIds = perms.map((p) => p.id);
    const grants = await readExactly<GrantRow>("the roles' grants of it", ROLE_GRANT_CAP,
        () => db.from('role_permissions').select('role_id', { count: 'exact', head: true })
            .in('role_id', roleIds).in('permission_id', permissionIds),
        (from, to) => db.from('role_permissions').select('role_id, permission_id')
            .in('role_id', roleIds).in('permission_id', permissionIds)
            .order('role_id', { ascending: true }).order('permission_id', { ascending: true }).range(from, to));

    // Every org role, with the grants read above: the ONE "does this role hold it" rule decides.
    const nameOf = new Map(perms.map((p) => [p.id, p.name]));
    const grantsOf = new Map<number, string[]>(roles.map((r) => [r.id, []]));
    for (const g of grants) {
        const name = nameOf.get(g.permission_id);
        const held = grantsOf.get(g.role_id);
        if (name !== undefined && held !== undefined) held.push(name);
    }
    // The Client role never sends one, whatever it drifted into: `broadcast:` is Client-denied by its
    // ROLE ID above the permission gate, so the gate admits nobody on it.
    const clientRoleId = requireSystemClientRoleId(roles);
    const holding = rolesHolding(grantsOf, EMERGENCY_PERMISSION).filter((id) => id !== clientRoleId);
    if (holding.length === 0) return none;
    const adminRoleId = systemAdminRoleId(roles);
    const outside = holding.filter((id) => id !== adminRoleId);

    // Head counts: exact, and no member row comes back.
    const liveHolders = (roleSet: readonly number[], ids?: readonly number[]) => {
        let q = db.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('role_id', roleSet).is('deleted_at', null);
        if (ids) q = q.in('id', ids);
        return q;
    };
    const all = await countExactly('the members who hold it', () => liveHolders(holding));
    if (all === 0) return none;
    const allOutside = outside.length > 0 ? await countExactly('the members outside the Admin role who hold it', () => liveHolders(outside)) : 0;

    // The actively banned, subtracted (filterActivelyBanned's rule, lib/db/bans.ts isActive). A ban
    // names a user id or a Discord id; only user-id bans are the gate's, as there. ACTIVE is asked
    // of the server — not lifted, and no expiry or one still ahead of `now` (one read per half,
    // each a plain filter) — so the expired bans nobody lifted, which only ever pile up, are never
    // read.
    const nowIso = new Date(now).toISOString();
    const permanent = await readExactly<BanRow>("the org's active bans with no end date", BAN_ROW_CAP,
        () => db.from('organization_bans').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('lifted_at', null).is('expires_at', null),
        (from, to) => db.from('organization_bans').select('user_id')
            .eq('organization_id', organizationId).is('lifted_at', null).is('expires_at', null)
            .order('id', { ascending: true }).range(from, to));
    const running = await readExactly<BanRow>("the org's active bans with an end date", BAN_ROW_CAP,
        () => db.from('organization_bans').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('lifted_at', null).gt('expires_at', nowIso),
        (from, to) => db.from('organization_bans').select('user_id')
            .eq('organization_id', organizationId).is('lifted_at', null).gt('expires_at', nowIso)
            .order('id', { ascending: true }).range(from, to));
    const banned = [...new Set([...permanent, ...running]
        .map((b) => b.user_id)
        .filter((id): id is number => typeof id === 'number'))].sort((a, b) => a - b);
    let bannedAll = 0;
    let bannedOutside = 0;
    for (const ids of chunksOf(banned)) {
        bannedAll += await countExactly('the banned members who hold it', () => liveHolders(holding, ids));
        if (outside.length > 0) bannedOutside += await countExactly('the banned members outside the Admin role who hold it', () => liveHolders(outside, ids));
    }
    return { count: Math.max(0, all - bannedAll), outsideAdmin: Math.max(0, allOutside - bannedOutside) };
}

export interface OfficeCensus {
    /** Distinct open seats (office + holder) whose holder is a live member. */
    filled: number;
    /** Offices naming at least one permission no office may ever grant. */
    denylisted: number;
    /** Offices naming a permission the catalogue does not have, by id (all of them; the runner caps the report). */
    unmatched: string[];
}

const officeGrantNames = (p: PositionRow): string[] =>
    Array.isArray(p.permissions_granted) ? p.permissions_granted.filter((x): x is string => typeof x === 'string') : [];

/**
 * The operator's office census for this org (the module comment). Org-scoped: throws without an
 * org. An org with no office reads nothing more.
 */
export async function censusOffices(db: UpliftDb, organizationId: string): Promise<OfficeCensus> {
    if (!organizationId) throw new Error('censusOffices: organizationId is required');
    const positions = await readExactly<PositionRow>("the org's offices", POSITION_CAP,
        () => db.from('government_positions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('government_positions').select('id, permissions_granted').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    if (positions.length === 0) return { filled: 0, denylisted: 0, unmatched: [] };

    const denylisted = positions.filter((p) => officeGrantNames(p).some(isNeverOfficeGrantable)).length;

    const names = [...new Set(positions.flatMap(officeGrantNames))].sort();
    if (names.length > OFFICE_NAME_CAP) {
        throw new UpliftStepError(`the org's offices name ${names.length} permissions, more than the ${OFFICE_NAME_CAP} this step looks up`);
    }
    const known = new Set<string>();
    for (const chunk of chunksOf(names)) {
        const rows = await readExactly<{ name: string }>('the permission catalogue', chunk.length * 2,
            () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', chunk),
            (from, to) => db.from('permissions').select('name').in('name', chunk).order('id', { ascending: true }).range(from, to));
        for (const r of rows) known.add(r.name);
    }
    const unmatched = positions.filter((p) => officeGrantNames(p).some((n) => !known.has(n))).map((p) => String(p.id));

    const seats = await readExactly<SeatRow>("the org's open office seats", OPEN_SEAT_CAP,
        () => db.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('ended_at', null),
        (from, to) => db.from('government_position_holders').select('position_id, user_id')
            .eq('organization_id', organizationId).is('ended_at', null)
            .order('id', { ascending: true }).range(from, to));
    const officeIds = new Set(positions.map((p) => p.id));
    const inOrg = seats.filter((s) => officeIds.has(s.position_id));
    const holderIds = [...new Set(inOrg.map((s) => s.user_id))].sort((a, b) => a - b);
    const live = new Set<number>();
    for (const ids of chunksOf(holderIds)) {
        const rows = await readExactly<{ id: number }>('the office holders', ids.length,
            () => db.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('id', ids).is('deleted_at', null),
            (from, to) => db.from('users').select('id')
                .eq('organization_id', organizationId).in('id', ids).is('deleted_at', null)
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) live.add(r.id);
    }
    const filled = new Set(inOrg.filter((s) => live.has(s.user_id)).map((s) => `${s.position_id}:${s.user_id}`)).size;
    return { filled, denylisted, unmatched };
}

/** The notice, when one is due: someone outside the Admin role could send the alert. */
export function emergencySendersNotice(senders: EmergencySenders): ReleaseNoticeDraft | null {
    if (senders.count <= 0 || senders.outsideAdmin <= 0) return null;
    return {
        module: ROLES_NOTICE_MODULE,
        key: EMERGENCY_NOTICE_KEY,
        priority: EMERGENCY_NOTICE_PRIORITY,
        audiencePermission: ROLES_AUDIENCE,
        title: emergencySendersTitle(senders.count),
        body: EMERGENCY_SENDERS_BODY,
        link: ROLES_LINK,
        linkLabel: ROLES_LINK_LABEL,
    };
}

/** The census as the report's lines (operator only). */
export function officeCensusLines(census: OfficeCensus): Pick<StepOutcome, 'defaulted' | 'unmatched'> {
    const defaulted: StepOutcome['defaulted'] = [];
    if (census.filled > 0) {
        defaulted.push({
            what: `office grants off: ${census.filled} filled ${census.filled === 1 ? 'office grants' : 'offices grant'} nothing`,
            rule: 'D-20',
        });
    }
    if (census.denylisted > 0) {
        defaulted.push({
            what: `${census.denylisted} ${census.denylisted === 1 ? 'office names' : 'offices name'} a permission no office may grant`,
            rule: 'D-21',
        });
    }
    return {
        defaulted,
        unmatched: { count: census.unmatched.length, ids: census.unmatched.slice(0, UNMATCHED_IDS_CAP) },
    };
}

async function planRoles(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('roles.emergency_senders plan: organizationId is required');
    const senders = await countEmergencySenders(ctx.db, ctx.org.id, Date.now());
    const census = await censusOffices(ctx.db, ctx.org.id);
    const notice = emergencySendersNotice(senders);
    return { notices: notice ? [notice] : [], carried: 0, ...officeCensusLines(census) };
}

export const rolesStep: UpliftStep = Object.freeze({
    id: 'roles.emergency_senders',
    // The v16.0 first-run report, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: ROLES_NOTICE_MODULE,
    rule: 'D-1042',
    owedSources: Object.freeze([]),
    plan: planRoles,
});

// ── The Client set at release ───────────────────────────
//
// Every permission on the org's system Client role beyond the Client set (lib/clientRolePermissions.ts CLIENT_DEFAULT_PERMS)
// is taken off, once, at the release: grants made before the Client lock arrived, or by a direct edit. The gates already
// refuse a Client by the role id whatever the role holds (lib/permissionResolver.ts resolves a Client to the Client set
// alone); this leaves the stored role saying what the gates do. The Client role is placed as getSystemRoles places it
// (requireSystemClientRoleId): one that cannot be placed refuses the org, nothing stripped on a guess.
//
//   plan()   reads the Client role's grants and counts those beyond the Client set; the notice when any.
//   apply()  deletes exactly those grants, from the Client role only, and nothing else; a second run finds none and writes
//            nothing (and no notice). A delete that fails throws: the grants already taken stay taken, a re-run finishes.
// The notice tells the people who edit permission sets (`admin:config:roles`) how many went, never which.

export const CLIENT_STRIP_NOTICE_KEY = 'client_set_trimmed';
/** Beside the emergency senders' notice (5): the roles band. */
export const CLIENT_STRIP_NOTICE_PRIORITY = 6;
/** The Client lock: a Client role holds the Client set alone. */
export const CLIENT_STRIP_RULE = 'D-321';
const CLIENT_GRANT_CAP = 1000;

export const clientStripTitle = (n: number): string =>
    `${n === 1 ? '1 permission was' : `${n} permissions were`} taken off the Client set`;
export const CLIENT_STRIP_BODY = `Clients keep only what the Client set allows. You can see it in ${ROLES_SETTING_PLACE}.`;

export interface ClientSetCensus {
    clientRoleId: number;
    /** permission ids on the Client role beyond the Client set, ascending. */
    excess: number[];
    /** grants the Client set allows (kept). */
    kept: number;
}

/** The Client role's grants beyond the Client set. Org-scoped: throws without an org; every read is exact. */
export async function clientSetCensus(db: UpliftDb, organizationId: string): Promise<ClientSetCensus> {
    if (!organizationId) throw new Error('clientSetCensus: organizationId is required');
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    // An org with no roles has no Client role and nothing on it; one whose Client cannot be placed refuses (below).
    if (roles.length === 0) return { clientRoleId: 0, excess: [], kept: 0 };
    const clientRoleId = requireSystemClientRoleId(roles);
    const grants = await readExactly<GrantRow>("the Client role's grants", CLIENT_GRANT_CAP,
        () => db.from('role_permissions').select('role_id', { count: 'exact', head: true }).eq('role_id', clientRoleId),
        (from, to) => db.from('role_permissions').select('role_id, permission_id').eq('role_id', clientRoleId)
            .order('permission_id', { ascending: true }).range(from, to));
    const ids = [...new Set(grants.filter((g) => g.role_id === clientRoleId).map((g) => g.permission_id))].sort((a, b) => a - b);
    const allowed = new Set<number>();
    for (const chunk of chunksOf(ids)) {
        const names = await readExactly<{ id: number; name: string }>("the names of the Client role's grants", chunk.length,
            () => db.from('permissions').select('id', { count: 'exact', head: true }).in('id', chunk),
            (from, to) => db.from('permissions').select('id, name').in('id', chunk).order('id', { ascending: true }).range(from, to));
        for (const p of names) if (CLIENT_DEFAULT_PERMS.includes(p.name)) allowed.add(p.id);
    }
    return { clientRoleId, excess: ids.filter((id) => !allowed.has(id)), kept: allowed.size };
}

/** The notice, when any grant is (or was) taken off. */
export function clientStripNotice(n: number): ReleaseNoticeDraft | null {
    if (n <= 0) return null;
    return {
        module: ROLES_NOTICE_MODULE,
        key: CLIENT_STRIP_NOTICE_KEY,
        priority: CLIENT_STRIP_NOTICE_PRIORITY,
        audiencePermission: ROLES_AUDIENCE,
        title: clientStripTitle(n),
        body: CLIENT_STRIP_BODY,
        link: ROLES_LINK,
        linkLabel: ROLES_LINK_LABEL,
    };
}

function clientStripOutcome(c: ClientSetCensus, verb: 'to go' | 'went'): StepOutcome {
    const notice = clientStripNotice(c.excess.length);
    return {
        notices: notice ? [notice] : [],
        carried: c.kept,
        defaulted: c.excess.length > 0
            ? [{ what: `${c.excess.length === 1 ? '1 Client grant' : `${c.excess.length} Client grants`} beyond the Client set ${verb}`, rule: CLIENT_STRIP_RULE }]
            : [],
        unmatched: { count: 0, ids: [] },
    };
}

/** Takes the census' excess grants off the Client role, and nothing else. */
async function stripClientGrants(ctx: UpliftWriteCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('roles.client_set apply: organizationId is required');
    const c = await clientSetCensus(ctx.db, ctx.org.id);
    for (const chunk of chunksOf(c.excess)) {
        const { error } = await ctx.write.from('role_permissions').delete().eq('role_id', c.clientRoleId).in('permission_id', chunk);
        if (error) throw new UpliftStepError('could not take a grant off the Client role; a re-run finishes this', { cause: error });
    }
    return clientStripOutcome(c, 'went');
}

export const clientSetStep: UpliftStep = Object.freeze({
    id: 'roles.client_set',
    // The v16.0 strip, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: ROLES_NOTICE_MODULE,
    rule: CLIENT_STRIP_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('roles.client_set plan: organizationId is required');
        return clientStripOutcome(await clientSetCensus(ctx.db, ctx.org.id), 'to go');
    },
    apply: stripClientGrants,
});
