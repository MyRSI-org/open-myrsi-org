// Who answers member reports after the upgrade. Registered last (the registry is append-only).
//
//   plan()   counts, never names: whether an earlier run already granted here, which role is the org's system Admin, whether it holds
//            support:triage. A dry run writes nothing; a read that fails fails the org, never a guess.
//   apply()  support:triage to the org's system Admin role, and to no other. Once per org: where a run has placed the role, the org
//            carries its mark, and a later run grants nothing, leaving the role as an owner set it on v16.
//
// THE ADMIN ROLE IS PLACED, NEVER GUESSED. The rule is the seeder's own marker, as lib/db/common.ts seededClientRole places the
// Client: the one is_system role named Admin (trimmed, any case); in an org from before the flag, the one role of that name. A system
// Admin an org has renamed is still certain when the other three seeded names each sit on one of exactly four system roles: it is the
// role left. Anything else (none, two, a renamed Client beside it, roles in another shape) places nothing: the report says so, nothing
// is granted, no mark is written, and a run with --org after the org is repaired grants. So the id order, which roles.ts
// systemAdminRoleId falls back on, plays no part: with the seeded four in another id order it would name the Client role. The Client
// role cannot be chosen by this rule: it is either named Client, or a renamed Client makes two roles unnamed and nothing is placed. The one
// exception is a swap stored before the app refused that rename (the Client named Admin, the Admin renamed): such an org has no
// placeable Client, so isClientCaller fails closed there and nothing is reachable through the role.
//
// THE MARK is one row in platform_audit_log (action HELP_UPLIFT_MARK, target the org): a true record of a privileged write made outside the roles editor, and the only residue a
// removed grant leaves. The marketplace step marks itself the same way (its notices exist only where the Marketplace is on). Written AFTER the grant, whichever way the grant went
// (an Admin role that already holds it through Repair is marked too), so a failure between the two is finished by the re-run.

import { readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';
import type { RoleRow } from './roles.js';

export const HELP_V16_RULE = 'D-815';
/** The step's release line for ever (registry.ts). */
export const HELP_V16_RELEASE = '16.0';
/** The tag (lib/releaseNotices.ts `help`, always): the step writes no notice under it. */
export const HELP_V16_MODULE = 'help';
export const SUPPORT_TRIAGE = 'support:triage';
/** The audit row that says this org's grant is done (see the file comment). Not an RPC action: nothing can dispatch it. */
export const HELP_UPLIFT_MARK = 'uplift:help.v16';
/**
 * The mark's actor: the nil uuid, no person. the operator's log asks platform_users for every actor on a page with one uuid list
 * (lib/db/platform.ts), so a word here would 22P02 that read and blank every operator's email on the page; a uuid nobody holds
 * simply reads as itself, and the summary says who acted.
 */
export const HELP_UPLIFT_ACTOR = '00000000-0000-0000-0000-000000000000';
/** The 16.0 changelog line that says the change, in place of a notice (components/views/help/ChangeLogView.tsx). */
export const HELP_CHANGELOG_LINE = 'help';

const ORG_ROLE_CAP = 500;
const OTHER_SEEDED_NAMES = ['client', 'member', 'dispatcher'] as const;

const named = (role: RoleRow, name: string): boolean => String(role.name ?? '').trim().toLowerCase() === name;

/** The org's system Admin role id, or null when it cannot be placed (see the file comment). Pure; never by id order. */
export function placeSystemAdminRole(roles: readonly RoleRow[]): number | null {
    const system = roles.filter((r) => r.is_system === true);
    const pool = system.length > 0 ? system : roles;
    const admins = pool.filter((r) => named(r, 'admin'));
    if (admins.length === 1) return admins[0].id;
    if (admins.length > 1 || system.length !== 4) return null;
    if (!OTHER_SEEDED_NAMES.every((name) => system.filter((r) => named(r, name)).length === 1)) return null;
    return system.find((r) => !OTHER_SEEDED_NAMES.some((name) => named(r, name)))?.id ?? null;
}

export interface HelpV16Census {
    /** An earlier run placed the role here: this run grants nothing, whatever the role holds now. */
    marked: boolean;
    /** The org's system Admin role, or null when it cannot be placed. */
    adminRoleId: number | null;
    /** The permission's catalogue row (null: v16-upgrade.sql has not run). */
    permissionId: number | null;
    /** That role holds the permission now (false too while no role or row is there to ask about). */
    held: boolean;
}

export async function helpV16Census(db: UpliftDb, organizationId: string): Promise<HelpV16Census> {
    if (!organizationId) throw new Error('helpV16Census: organizationId is required');
    const mark = await db.from('platform_audit_log').select('id')
        .eq('action', HELP_UPLIFT_MARK).eq('target_type', 'org').eq('target_id', organizationId).order('id', { ascending: true }).limit(1);
    if (mark.error) throw new UpliftStepError('could not tell whether an earlier run granted here', { cause: mark.error });
    const marked = ((mark.data ?? []) as unknown[]).length > 0;
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const adminRoleId = placeSystemAdminRole(roles);
    const perm = await db.from('permissions').select('id').eq('name', SUPPORT_TRIAGE).maybeSingle();
    if (perm.error) throw new UpliftStepError('could not read the support:triage permission', { cause: perm.error });
    const permissionId = (perm.data as { id: number } | null)?.id ?? null;
    if (adminRoleId === null || permissionId === null) return { marked, adminRoleId, permissionId, held: false };
    const grant = await db.from('role_permissions').select('role_id').eq('role_id', adminRoleId).eq('permission_id', permissionId).limit(1);
    if (grant.error) throw new UpliftStepError("could not read the Admin role's grant", { cause: grant.error });
    return { marked, adminRoleId, permissionId, held: ((grant.data ?? []) as unknown[]).length > 0 };
}

const NOT_PLACED = 'the system Admin role (not placed)';
const NOT_IN_CATALOGUE = 'support:triage (not in the catalogue: v16-upgrade.sql has not run)';

/** What the operator reads for this org. A role that cannot be placed is said, in `unmatched`, and never counts as done. */
function outcome(c: HelpV16Census, what: string): StepOutcome {
    const missing = c.marked ? null : c.adminRoleId === null ? NOT_PLACED : c.permissionId === null ? NOT_IN_CATALOGUE : null;
    return {
        notices: [],
        carried: 0,
        defaulted: [{ what, rule: HELP_V16_RULE }],
        unmatched: missing ? { count: 1, ids: [missing] } : { count: 0, ids: [] },
    };
}

export const helpV16Step: UpliftStep = Object.freeze({
    id: 'help.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: HELP_V16_RELEASE,
    module: HELP_V16_MODULE,
    rule: HELP_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('help.v16 plan: organizationId is required');
        const c = await helpV16Census(ctx.db, ctx.org.id);
        if (c.marked) return outcome(c, 'support:triage: an earlier run granted here, so this one grants nothing');
        if (c.adminRoleId === null) return outcome(c, 'support:triage: granted to no role, the system Admin role cannot be placed');
        if (c.permissionId === null) return outcome(c, 'support:triage: granted to no role, the catalogue has no row (a dry run before 046)');
        return outcome(c, c.held ? 'support:triage: the system Admin role already holds it' : 'support:triage: to be granted to the system Admin role (a dry run writes nothing)');
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('help.v16 apply: organizationId is required');
        const c = await helpV16Census(ctx.db, ctx.org.id);
        if (c.marked) return outcome(c, 'support:triage: an earlier run granted here, so this run granted nothing');
        if (c.adminRoleId === null) return outcome(c, 'support:triage: granted to no role, the system Admin role cannot be placed');
        // The catalogue has no row to grant. Refused, never skipped: the run says the paste comes first.
        if (c.permissionId === null) throw new UpliftStepError('the support:triage permission is not in the catalogue (v16-upgrade.sql has not run); nothing was granted');
        if (!c.held) {
            const { error } = await ctx.write.from('role_permissions')
                .upsert([{ role_id: c.adminRoleId, permission_id: c.permissionId }], { onConflict: 'role_id,permission_id', ignoreDuplicates: true })
                .select('role_id');
            if (error) throw new UpliftStepError('could not grant support:triage to the system Admin role', { cause: error });
        }
        const { error: markError } = await ctx.write.from('platform_audit_log').insert({
            actor_uid: HELP_UPLIFT_ACTOR,
            action: HELP_UPLIFT_MARK,
            target_type: 'org',
            target_id: ctx.org.id,
            summary: 'The uplift gave support:triage to the system Admin role',
            details: { roleId: c.adminRoleId, alreadyHeld: c.held },
        });
        if (markError) throw new UpliftStepError('granted support:triage but could not record it; a re-run finishes this', { cause: markError });
        return outcome(c, c.held ? 'support:triage: the system Admin role already held it' : 'support:triage: granted to the system Admin role');
    },
});
