// People Ops' two uplift steps.
//
//   personnel.deleted_handles  every account deleted before v16 loses its stored RSI handle, a handle change in flight
//                              (the pending handle and its code) and its display name: v16's deleteUser clears
//                              them going forward, v15's kept them. plan() counts the accounts that still hold any
//                              of them; apply() clears them (rsi_handle is NOT NULL, so it is emptied). No notice.
//                              people_ops.v16 what v16 did to People Ops, as counts and a link, past tense, never
//                              a name (tag `hr`, module reach, except the three `roles` notices). It CLEARS one
//                              thing: a case owner who could not hold the case: the case's own subject or
//                              applicant (v15's createHRApplication defaulted the owner to the filer), a member
//                              who left or is not in the org, a member on the Client role, or a member whose role
//                              holds no HR ladder permission (a ban appeal: nor admin:user:ban, reassignCase's
//                              rule). Role grants only: office grants are off when v16 arrives. The case goes to
//                              Unclaimed; nobody is assigned. Every case, open or closed: an owner reads the file
//                              in full, so a subject who owned a closed case would read its internal lines. plan()
//                              counts them (the dry run writes nothing); apply() clears each one guarded on the
//                              owner it read, with one system line on the case, and the notice counts what was
//                              cleared.
//
// FYI ONLY (`owedSources: []`; the tripwire is untouched). Every list a count rests on is read exactly (../reads.ts): a cap
// or rows changing mid-read fail the step, so an undercount is never frozen into a notice.

import { grantsSatisfying, rolesHolding } from '../../../permissionHolders.js';
import { placeOf } from '../../../adminConsole/pages.js';
import {
    BAN_APPEAL_PERMISSION, BREAK_GLASS_PERMISSION, DELETED_ACCOUNT_CLEARS, OVERRIDE_RECUSAL_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION,
} from '../../../peopleOps.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';
import { requireSystemClientRoleId, type RoleRow } from './roles.js';

// ── personnel.deleted_handles ───────────────────────────────────────────────────

export const DELETED_HANDLES_RULE = 'D-6';
/** Anything a deleted account may still hold that names the person (each a text column; '' is already clear). */
const HELD_HANDLE_FILTER = 'rsi_handle.gt."",rsi_handle_pending.gt."",rsi_verification_code.gt."",display_name.gt.""';
/** `deleted_at IS NOT NULL`, as a comparison every timestamp passes. */
const EPOCH = '1970-01-01T00:00:00.000Z';

const deletedHolding = (db: UpliftDb, organizationId: string) => db.from('users')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .gt('deleted_at', EPOCH)
    .or(HELD_HANDLE_FILTER);

/** The org's deleted accounts that still hold a handle, a pending handle, its code or a display name. */
export async function countDeletedHandles(db: UpliftDb, organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('countDeletedHandles: organizationId is required');
    return countExactly("the org's deleted accounts that still hold a handle", () => deletedHolding(db, organizationId));
}

/** Clears them; returns how many accounts were cleared (counted before and after, never off the returned rows). */
export async function clearDeletedHandles(db: UpliftDb, organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('clearDeletedHandles: organizationId is required');
    const before = await countDeletedHandles(db, organizationId);
    if (before === 0) return 0;
    const { error } = await db.from('users')
        .update({ ...DELETED_ACCOUNT_CLEARS })
        .eq('organization_id', organizationId)
        .gt('deleted_at', EPOCH)
        .or(HELD_HANDLE_FILTER);
    if (error) throw new UpliftStepError("could not clear the deleted accounts' handles", { cause: error });
    const after = await countDeletedHandles(db, organizationId);
    return Math.max(0, before - after);
}

const empty = (carried = 0, defaulted: StepOutcome['defaulted'] = [], notices: ReleaseNoticeDraft[] = []): StepOutcome =>
    ({ notices, carried, defaulted, unmatched: { count: 0, ids: [] } });

export const deletedHandlesStep: UpliftStep = Object.freeze({
    id: 'personnel.deleted_handles',
    release: '16.0',
    module: 'personnel',
    rule: DELETED_HANDLES_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        const n = await countDeletedHandles(ctx.db, ctx.org.id);
        return empty(n, n > 0 ? [{ what: `${n} deleted accounts still hold a handle or display name; in a dry run nothing is cleared`, rule: DELETED_HANDLES_RULE }] : []);
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        const n = await clearDeletedHandles(ctx.write, ctx.org.id);
        return empty(n, n > 0 ? [{ what: `${n} deleted accounts had their handle and display name cleared`, rule: DELETED_HANDLES_RULE }] : []);
    },
});

// ── people_ops.v16 ───────────────────────────────────────────────────────────────

export const PEOPLE_OPS_NOTICE_MODULE = 'hr';
export const ROLES_NOTICE_MODULE = 'roles';
export const PEOPLE_OPS_RULE = 'D-181';

export const RECRUITMENT_KEY = 'people_ops_recruitment';
export const CASEWORK_KEY = 'people_ops_casework';
export const PROBATION_KEY = 'people_ops_probation';
export const TRANSFERS_KEY = 'people_ops_transfers';
export const BAN_APPEALS_KEY = 'ban_appeals_cases';
export const CASE_PERMISSIONS_KEY = 'case_permissions';
export const FORMER_MEMBER_KEY = 'former_member';
export const CLEARANCE_KEY = 'clearance_reviews';

/** Addresses (lib/addressable.ts, People Ops' pages) and the console. */
const PAGE = (page: string) => `?view=people-ops&page=${page}`;
const CONSOLE_LINK = 'admin';
const LOOK = 'Have a look →';

/** The level from which a clearance needs a yearly review. */
export const REVIEWED_CLEARANCE_LEVEL = 4;

const CASE_CAP = 20_000;
const PERMISSION_ROW_CAP = 50;
const ORG_ROLE_CAP = 500;
const ROLE_GRANT_CAP = 5000;
const CLEARANCE_CAP = 200;
const CASE_KINDS_BUT_APPEALS = ['application', 'transfer', 'vetting', 'conduct'];

type OwnedCase = { id: string; kind: string; assigned_recruiter_id: number; subject_user_id: number | null; linked_user_id: number | null };
type OwnerRow = { id: number; role_id: number | null; deleted_at: string | null };
type GrantRow = { role_id: number; permission_id: number };

export type InvalidOwnerWhy = 'own_case' | 'gone' | 'no_permission';
export interface InvalidOwner { caseId: string; ownerId: number; why: InvalidOwnerWhy }

/** The org's roles and, per role, which of `permissions` (each with its ladder alternatives) its grants hold. */
async function roleGrants(db: UpliftDb, organizationId: string, names: readonly string[]): Promise<{ roles: RoleRow[]; grantsOf: Map<number, string[]> }> {
    const perms = await readExactly<{ id: number; name: string }>('the HR permissions', PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', [...names]),
        (from, to) => db.from('permissions').select('id, name').in('name', [...names]).order('id', { ascending: true }).range(from, to));
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const grantsOf = new Map<number, string[]>(roles.map((r) => [r.id, []]));
    if (perms.length === 0 || roles.length === 0) return { roles, grantsOf };
    const roleIds = roles.map((r) => r.id);
    const permissionIds = perms.map((p) => p.id);
    const grants = await readExactly<GrantRow>("the roles' HR grants", ROLE_GRANT_CAP,
        () => db.from('role_permissions').select('role_id', { count: 'exact', head: true }).in('role_id', roleIds).in('permission_id', permissionIds),
        (from, to) => db.from('role_permissions').select('role_id, permission_id').in('role_id', roleIds).in('permission_id', permissionIds)
            .order('role_id', { ascending: true }).order('permission_id', { ascending: true }).range(from, to));
    const nameOf = new Map(perms.map((p) => [p.id, p.name]));
    for (const g of grants) {
        const name = nameOf.get(g.permission_id);
        const held = grantsOf.get(g.role_id);
        if (name !== undefined && held !== undefined) held.push(name);
    }
    return { roles, grantsOf };
}

/**
 * Every case of the org whose owner could not hold it, and why (the file comment). Reads only. Org-scoped: throws
 * without an org.
 */
export async function invalidCaseOwners(db: UpliftDb, organizationId: string): Promise<InvalidOwner[]> {
    if (!organizationId) throw new Error('invalidCaseOwners: organizationId is required');
    const owned = await readExactly<OwnedCase>("the org's owned cases", CASE_CAP,
        () => db.from('hr_applications').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).gt('assigned_recruiter_id', 0),
        (from, to) => db.from('hr_applications').select('id, kind, assigned_recruiter_id, subject_user_id, linked_user_id')
            .eq('organization_id', organizationId).gt('assigned_recruiter_id', 0).order('id', { ascending: true }).range(from, to));
    if (owned.length === 0) return [];
    const ownerIds = [...new Set(owned.map((c) => c.assigned_recruiter_id))].sort((a, b) => a - b);
    const owners = new Map<number, OwnerRow>();
    for (const ids of chunksOf(ownerIds)) {
        const rows = await readExactly<OwnerRow>("the cases' owners", ids.length,
            () => db.from('users').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('id', ids),
            (from, to) => db.from('users').select('id, role_id, deleted_at').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) owners.set(r.id, r);
    }
    const names = [...new Set([...grantsSatisfying(PEOPLE_OPS_CASEWORK_PERMISSION), ...grantsSatisfying(BAN_APPEAL_PERMISSION)])];
    const { roles, grantsOf } = await roleGrants(db, organizationId, names);
    const clientRoleId = requireSystemClientRoleId(roles);
    const casework = new Set(rolesHolding(grantsOf, PEOPLE_OPS_CASEWORK_PERMISSION).filter((id) => id !== clientRoleId));
    const bans = new Set(rolesHolding(grantsOf, BAN_APPEAL_PERMISSION).filter((id) => id !== clientRoleId));
    const out: InvalidOwner[] = [];
    for (const c of owned) {
        const ownerId = c.assigned_recruiter_id;
        const owner = owners.get(ownerId);
        let why: InvalidOwnerWhy | null = null;
        if (ownerId === c.subject_user_id || ownerId === c.linked_user_id) why = 'own_case';
        else if (!owner || owner.deleted_at !== null) why = 'gone';
        else if (owner.role_id === null || (!casework.has(owner.role_id) && !(c.kind === 'ban_appeal' && bans.has(owner.role_id)))) why = 'no_permission';
        if (why) out.push({ caseId: c.id, ownerId, why });
    }
    return out;
}

/** The case's line when its owner was cleared (no name, no reason beyond the rule). */
export const UNCLAIMED_LINE = 'Unclaimed when v16 arrived: its owner could not hold this case.';

/** Clears each owner, guarded on the owner read (a case claimed since is left as it is). How many were cleared. */
export async function clearInvalidOwners(db: UpliftDb, organizationId: string, invalid: readonly InvalidOwner[], nowIso: string): Promise<number> {
    if (!organizationId) throw new Error('clearInvalidOwners: organizationId is required');
    const byOwner = new Map<number, string[]>();
    for (const i of invalid) byOwner.set(i.ownerId, [...(byOwner.get(i.ownerId) ?? []), i.caseId]);
    let cleared = 0;
    for (const [ownerId, caseIds] of byOwner) {
        for (const ids of chunksOf(caseIds)) {
            const { data, error } = await db.from('hr_applications')
                .update({ assigned_recruiter_id: null, claimed_at: null, updated_at: nowIso })
                .eq('organization_id', organizationId)
                .eq('assigned_recruiter_id', ownerId)
                .in('id', ids)
                .select('id');
            if (error) throw new UpliftStepError("could not clear the cases' owners", { cause: error });
            const done = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
            cleared += done.length;
            if (done.length === 0) continue;
            const { error: lineError } = await db.from('hr_application_logs').insert(done.map((caseId) => ({
                organization_id: organizationId, application_id: caseId, user_id: null, action_type: 'system',
                message: UNCLAIMED_LINE, entry_kind: 'system', internal: true,
            })));
            if (lineError) throw new UpliftStepError("could not write the cleared cases' lines", { cause: lineError });
        }
    }
    return cleared;
}

export interface PeopleOpsCensus {
    openApplications: number;
    anyCase: boolean;
    /** Cases whose owner could not hold them (plan: to clear; apply: cleared). */
    unclaimed: number;
    probation: number;
    openTransfers: number;
    banAppeals: number;
    /** Permission sets that got the two new case permissions, and that held hr:admin. */
    newPermissionSets: number;
    hrAdminSets: number;
    reviewedClearanceHolders: number;
}

const head = (db: UpliftDb, table: string) => db.from(table).select('id', { count: 'exact', head: true });

/** Everything the notices count, but the owners (the caller adds them). Reads only. */
export async function peopleOpsCensus(db: UpliftDb, organizationId: string): Promise<Omit<PeopleOpsCensus, 'unclaimed'>> {
    if (!organizationId) throw new Error('peopleOpsCensus: organizationId is required');
    const cases = () => head(db, 'hr_applications').eq('organization_id', organizationId);
    const openApplications = await countExactly('the open applications', () => cases().eq('kind', 'application').is('outcome', null));
    const anyCase = await countExactly("the org's cases", () => cases().in('kind', CASE_KINDS_BUT_APPEALS)) > 0;
    const openTransfers = await countExactly('the open transfers', () => cases().eq('kind', 'transfer').is('outcome', null));
    const banAppeals = await countExactly('the ban appeals', () => cases().eq('kind', 'ban_appeal'));
    const probation = await countExactly('the members on probation', () => head(db, 'hr_onboarding_tracks')
        .eq('organization_id', organizationId).is('verdict', null));

    const { grantsOf } = await roleGrants(db, organizationId, [BREAK_GLASS_PERMISSION, OVERRIDE_RECUSAL_PERMISSION, 'hr:admin']);
    let newPermissionSets = 0;
    let hrAdminSets = 0;
    for (const grants of grantsOf.values()) {
        if (grants.includes(BREAK_GLASS_PERMISSION) || grants.includes(OVERRIDE_RECUSAL_PERMISSION)) newPermissionSets++;
        if (grants.includes('hr:admin')) hrAdminSets++;
    }

    const levels = await readExactly<{ id: number; level: number }>("the org's clearance levels", CLEARANCE_CAP,
        () => head(db, 'security_clearances').eq('organization_id', organizationId),
        (from, to) => db.from('security_clearances').select('id, level').eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const reviewed = levels.filter((l) => typeof l.level === 'number' && l.level >= REVIEWED_CLEARANCE_LEVEL).map((l) => l.id);
    const reviewedClearanceHolders = reviewed.length === 0 ? 0 : await countExactly('the members holding a level 4 or higher clearance',
        () => head(db, 'users').eq('organization_id', organizationId).is('deleted_at', null).in('clearance_level_id', reviewed));

    return { openApplications, anyCase, openTransfers, banAppeals, probation, newPermissionSets, hrAdminSets, reviewedClearanceHolders };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const sets = (n: number) => (n === 0 ? 'no permission set' : plural(n, 'permission set', 'permission sets'));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The first yearly review's date: the run's day, 12 months on (UTC), in words ("16 October 2027"). */
export function firstReviewDue(runMs: number): string {
    const d = new Date(runMs);
    const due = new Date(Date.UTC(d.getUTCFullYear() + 1, d.getUTCMonth(), d.getUTCDate()));
    return `${due.getUTCDate()} ${MONTHS[due.getUTCMonth()]} ${due.getUTCFullYear()}`;
}

/** The release notices for one org's census. Pure. */
export function peopleOpsNotices(c: PeopleOpsCensus, runMs: number): ReleaseNoticeDraft[] {
    const out: ReleaseNoticeDraft[] = [];
    out.push({
        module: PEOPLE_OPS_NOTICE_MODULE, key: RECRUITMENT_KEY, priority: 40, audiencePermission: 'hr:admin',
        title: 'Recruitment runs on your own stages',
        body: c.openApplications > 0
            ? `When v16 arrived, ${plural(c.openApplications, 'open application was', 'open applications were')} placed on a pipeline named after v15's statuses. The stages are yours to rename, add or remove.`
            : 'When v16 arrived, recruitment moved onto a pipeline of stages. The stages are yours to rename, add or remove.',
        link: PAGE('recruitment'), linkLabel: LOOK,
    });
    if (c.anyCase) {
        out.push({
            module: PEOPLE_OPS_NOTICE_MODULE, key: CASEWORK_KEY, priority: 41, audiencePermission: PEOPLE_OPS_CASEWORK_PERMISSION,
            title: 'Cases carry sensitivity and recusal',
            body: 'When v16 arrived, every case was kept Routine, and sensitivity and recusal applied from then on.'
                + (c.unclaimed > 0 ? ` ${plural(c.unclaimed, "case whose owner wasn't allowed to keep it was", "cases whose owner wasn't allowed to keep them were")} left Unclaimed.` : ''),
            link: PAGE('casework'), linkLabel: LOOK,
        });
    }
    if (c.probation > 0) {
        out.push({
            module: PEOPLE_OPS_NOTICE_MODULE, key: PROBATION_KEY, priority: 42, audiencePermission: 'hr:manager',
            title: 'Probation carried over',
            body: `When v16 arrived, ${plural(c.probation, 'member on probation was', 'members on probation were')} carried over. None had a sponsor yet.`,
            link: PAGE('onboarding'), linkLabel: LOOK,
        });
    }
    if (c.openTransfers > 0) {
        out.push({
            module: PEOPLE_OPS_NOTICE_MODULE, key: TRANSFERS_KEY, priority: 43, audiencePermission: 'hr:manager',
            title: 'Transfers wait on unit leads',
            body: `When v16 arrived, ${plural(c.openTransfers, 'open transfer', 'open transfers')} began waiting on ${c.openTransfers === 1 ? 'its' : 'their'} unit leads.`,
            link: PAGE('casework'), linkLabel: LOOK,
        });
    }
    if (c.banAppeals > 0) {
        out.push({
            module: ROLES_NOTICE_MODULE, key: BAN_APPEALS_KEY, priority: 44, audiencePermission: BAN_APPEAL_PERMISSION,
            title: 'Ban appeals became cases',
            body: `When v16 arrived, ${plural(c.banAppeals, 'ban appeal became a case', 'ban appeals became cases')}. ${placeOf('people.bans')} links to them.`,
            link: CONSOLE_LINK, linkLabel: LOOK,
        });
    }
    out.push({
        module: ROLES_NOTICE_MODULE, key: CASE_PERMISSIONS_KEY, priority: 39, audiencePermission: 'admin:config:roles',
        title: 'Two new permissions for sensitive cases',
        body: `When v16 arrived, opening sealed cases and acting on a case you are recused from became permissions of their own, and using either asks for a reason. They went to ${sets(c.newPermissionSets)}. Change them in ${placeOf('people.sets')}.`,
        link: CONSOLE_LINK, linkLabel: LOOK,
    });
    out.push({
        module: ROLES_NOTICE_MODULE, key: FORMER_MEMBER_KEY, priority: 45, audiencePermission: 'admin:access',
        title: '"Former member" names a deleted account',
        body: 'When v16 arrived, every deleted account was given a number of its own, and records name it "Former member" with that number.',
    });
    if (c.reviewedClearanceHolders > 0) {
        out.push({
            module: PEOPLE_OPS_NOTICE_MODULE, key: CLEARANCE_KEY, priority: 46, audiencePermission: 'admin:user:manage_clearance',
            title: 'High clearances need a yearly review',
            body: `When v16 arrived, clearances at level ${REVIEWED_CLEARANCE_LEVEL} and above began needing a review every 12 months. The first falls due on ${firstReviewDue(runMs)}.`,
        });
    }
    return out;
}

const breakdown = (invalid: readonly InvalidOwner[], verb: string): StepOutcome['defaulted'] => {
    const n = (why: InvalidOwnerWhy) => invalid.filter((i) => i.why === why).length;
    const out: StepOutcome['defaulted'] = [];
    if (n('own_case') > 0) out.push({ what: `${n('own_case')} case owners were the case's own subject or applicant: ${verb}`, rule: PEOPLE_OPS_RULE });
    if (n('no_permission') > 0) out.push({ what: `${n('no_permission')} case owners held no HR permission: ${verb}`, rule: PEOPLE_OPS_RULE });
    if (n('gone') > 0) out.push({ what: `${n('gone')} case owners had left or were not members: ${verb}`, rule: PEOPLE_OPS_RULE });
    return out;
};

export const peopleOpsV16Step: UpliftStep = Object.freeze({
    id: 'people_ops.v16',
    release: '16.0',
    module: PEOPLE_OPS_NOTICE_MODULE,
    rule: PEOPLE_OPS_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        const invalid = await invalidCaseOwners(ctx.db, ctx.org.id);
        const census = await peopleOpsCensus(ctx.db, ctx.org.id);
        return empty(invalid.length, breakdown(invalid, 'to be left Unclaimed; in a dry run nothing is cleared'),
            peopleOpsNotices({ ...census, unclaimed: invalid.length }, Date.now()));
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        const now = Date.now();
        const invalid = await invalidCaseOwners(ctx.db, ctx.org.id);
        const cleared = await clearInvalidOwners(ctx.write, ctx.org.id, invalid, new Date(now).toISOString());
        const census = await peopleOpsCensus(ctx.db, ctx.org.id);
        return empty(cleared, breakdown(invalid, 'left Unclaimed'), peopleOpsNotices({ ...census, unclaimed: cleared }, now));
    },
});
