// The admin console's two first-run notices.
//
//   console.purge_permission  to the people who manage permission sets (admin:config:roles): deleting old records has
//                             Written only where somebody holds it. structure.positions_moved to the people who
//                             manage positions (hr:manage:positions): positions are edited in the console now,
//                             off the HR switch, and a position can name a unit, a minimum rank and
//                             certifications — advice that never blocks.
//
// FYI ONLY (`owedSources: []`) and no `apply()`: nothing is carried and nothing is owed — the permission's grants are
// the migration's, not this step's. Past tense, counts and a link, never a name; frozen at first write. Every place
// in the copy is `placeOf(page)` from the console's page registry, so a frozen notice names a page that exists.
//
// THE COUNT is what the gate admits, read the way steps/roles.ts reads the emergency senders: live members
// (`deleted_at IS NULL`) whose ROLE holds admin:data:purge through the ladder, the system Client role excepted (017
// never gives it to that role, and the Client role reaches no console action), minus the actively banned. Every read is
// exact (../reads.ts): a cap or rows changing mid-read fail the step, so an undercount is never frozen.

import { grantsSatisfying, rolesHolding } from '../../../permissionHolders.js';
import { placeOf } from '../../../adminConsole/pages.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { requireSystemClientRoleId, type RoleRow } from './roles.js';

/** The two tags (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`: the audiences gate them). */
export const CONSOLE_NOTICE_MODULE = 'console';
export const STRUCTURE_NOTICE_MODULE = 'structure';

/** The permission 017 carried, and the people who manage permission sets (who are told). */
export const PURGE_PERMISSION = 'admin:data:purge';
export const PURGE_NOTICE_AUDIENCE = 'admin:config:roles';
export const PURGE_NOTICE_KEY = 'purge_permission';
/** Beside the roles notice (5). */
export const PURGE_NOTICE_PRIORITY = 6;

/** The people who manage positions (who are told), and the notice. */
export const POSITIONS_NOTICE_AUDIENCE = 'hr:manage:positions';
export const POSITIONS_NOTICE_KEY = 'positions_moved';
export const POSITIONS_NOTICE_PRIORITY = 35;

/** A view key (the spine's link rule): the console. Its pages gain addresses with the console's frame. */
export const CONSOLE_LINK = 'admin';
export const CONSOLE_LINK_LABEL = 'Have a look →';

const people = (n: number): string => (n === 1 ? '1 person' : `${n} people`);

export const PURGE_NOTICE_TITLE = 'Deleting old records has its own permission';
export const purgeNoticeBody = (n: number): string =>
    `It went to the ${people(n)} who could manage permission sets. Change it in ${placeOf('people.sets')}.`;

export const POSITIONS_NOTICE_TITLE = 'Positions moved to the admin console';
export const POSITIONS_NOTICE_BODY = `Edit them in ${placeOf('structure.positions')}. A position can name a unit, a minimum rank and certifications; they advise and never block.`;

export const PURGE_RULE = 'D-1108';
export const POSITIONS_RULE = 'D-348';

/** Bounds on each read; every one is exact (above its cap the step fails, it never counts part). */
const PERMISSION_ROW_CAP = 50;
const ORG_ROLE_CAP = 500;
const ROLE_GRANT_CAP = 5000;
const BAN_ROW_CAP = 2000;

type GrantRow = { role_id: number; permission_id: number };
type BanRow = { user_id: number | null };

/**
 * Live members of the org whose role holds `permission` (the ladder's alternatives included), the system Client role
 * excepted, minus the actively banned. Org-scoped: throws without an org. Any read failure throws UpliftStepError.
 */
export async function countPermissionHolders(db: UpliftDb, organizationId: string, permission: string, now: number): Promise<number> {
    if (!organizationId) throw new Error('countPermissionHolders: organizationId is required');
    const names = grantsSatisfying(permission);
    const perms = await readExactly<{ id: number; name: string }>(`the ${permission} permission`, PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', names),
        (from, to) => db.from('permissions').select('id, name').in('name', names).order('id', { ascending: true }).range(from, to));
    if (perms.length === 0) return 0;
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    if (roles.length === 0) return 0;
    const roleIds = roles.map((r) => r.id);
    const permissionIds = perms.map((p) => p.id);
    const grants = await readExactly<GrantRow>(`the roles' grants of ${permission}`, ROLE_GRANT_CAP,
        () => db.from('role_permissions').select('role_id', { count: 'exact', head: true }).in('role_id', roleIds).in('permission_id', permissionIds),
        (from, to) => db.from('role_permissions').select('role_id, permission_id').in('role_id', roleIds).in('permission_id', permissionIds)
            .order('role_id', { ascending: true }).order('permission_id', { ascending: true }).range(from, to));
    const nameOf = new Map(perms.map((p) => [p.id, p.name]));
    const grantsOf = new Map<number, string[]>(roles.map((r) => [r.id, []]));
    for (const g of grants) {
        const name = nameOf.get(g.permission_id);
        const held = grantsOf.get(g.role_id);
        if (name !== undefined && held !== undefined) held.push(name);
    }
    const clientRoleId = requireSystemClientRoleId(roles);
    const holding = rolesHolding(grantsOf, permission).filter((id) => id !== clientRoleId);
    if (holding.length === 0) return 0;
    const liveHolders = (ids?: readonly number[]) => {
        let q = db.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('role_id', holding).is('deleted_at', null);
        if (ids) q = q.in('id', ids);
        return q;
    };
    const all = await countExactly(`the members who hold ${permission}`, () => liveHolders());
    if (all === 0) return 0;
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
    const banned = [...new Set([...permanent, ...running].map((b) => b.user_id).filter((id): id is number => typeof id === 'number'))]
        .sort((a, b) => a - b);
    let bannedHolders = 0;
    for (const ids of chunksOf(banned)) bannedHolders += await countExactly(`the banned members who hold ${permission}`, () => liveHolders(ids));
    return Math.max(0, all - bannedHolders);
}

/** The purge notice, when somebody holds the permission. */
export function purgePermissionNotice(holders: number): ReleaseNoticeDraft | null {
    if (holders <= 0) return null;
    return {
        module: CONSOLE_NOTICE_MODULE,
        key: PURGE_NOTICE_KEY,
        priority: PURGE_NOTICE_PRIORITY,
        audiencePermission: PURGE_NOTICE_AUDIENCE,
        title: PURGE_NOTICE_TITLE,
        body: purgeNoticeBody(holders),
        link: CONSOLE_LINK,
        linkLabel: CONSOLE_LINK_LABEL,
    };
}

async function planPurgePermission(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('console.purge_permission plan: organizationId is required');
    const holders = await countPermissionHolders(ctx.db, ctx.org.id, PURGE_PERMISSION, Date.now());
    const notice = purgePermissionNotice(holders);
    return {
        notices: notice ? [notice] : [],
        carried: 0,
        defaulted: holders > 0 ? [{ what: `delete old records: carried to ${people(holders)} from managing permission sets`, rule: PURGE_RULE }] : [],
        unmatched: { count: 0, ids: [] },
    };
}

export const POSITIONS_MOVED_NOTICE: ReleaseNoticeDraft = Object.freeze({
    module: STRUCTURE_NOTICE_MODULE,
    key: POSITIONS_NOTICE_KEY,
    priority: POSITIONS_NOTICE_PRIORITY,
    audiencePermission: POSITIONS_NOTICE_AUDIENCE,
    title: POSITIONS_NOTICE_TITLE,
    body: POSITIONS_NOTICE_BODY,
    link: CONSOLE_LINK,
    linkLabel: CONSOLE_LINK_LABEL,
});

async function planPositionsMoved(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('structure.positions_moved plan: organizationId is required');
    return { notices: [{ ...POSITIONS_MOVED_NOTICE }], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
}

export const purgePermissionStep: UpliftStep = Object.freeze({
    id: 'console.purge_permission',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: CONSOLE_NOTICE_MODULE,
    rule: PURGE_RULE,
    owedSources: Object.freeze([]),
    plan: planPurgePermission,
});

export const positionsMovedStep: UpliftStep = Object.freeze({
    id: 'structure.positions_moved',
    release: '16.0',
    module: STRUCTURE_NOTICE_MODULE,
    rule: POSITIONS_RULE,
    owedSources: Object.freeze([]),
    plan: planPositionsMoved,
});
