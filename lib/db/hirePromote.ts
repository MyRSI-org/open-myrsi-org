// The hire's promote: ONE rule for every wire that makes an applicant a member: the v16 accept (`hr:accept_application`,
// lib/db/hrRecruitment.ts), and the v15 board's writer (lib/db/hr.ts updateApplicationStatus, whose action retired with the
// v15 application file).
//
//   - decideHirePromote: reads, refuses, writes nothing. The promote happens only when the applicant is on the system
//     Client ROLE ID; then the hirer's ROLE must hold the hire permission, and the roles editor's tier rule judges the
//     person, and the Member set given holds nothing the hirer's ROLE does not hold exactly. System roles that cannot
//     be placed refuse (503). A departed member who came back as a Client passes as a REJOIN (assertCanChangeRoleOf's
//     `rejoin`): the one way off the Client role for them. A deleted account stays refused there (409).
//   - carryOutHirePromote: acts on that decision only (never decides again): a rejoin first clears the departure
//     stamp (compare-and-set on the stamp read and the Client role), then promoteUserToMember; a promote that fails
//     puts the stamp back. The `rejoin` record line follows the promote.

import { supabase, getSystemRoles } from './common.js';
import { RenderableDenial } from '../errors.js';
import { userHoldsPermission } from './permissionHolders.js';
import { recordChange } from './personnelChanges.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.hirePromote' });

/** The permission a hire is made with (fullPermissionMap['hr:accept_application']). */
export const HIRE_PERMISSION = 'hr:recruiter';

/** What an office-granted recruiter hears when their hire would make a Client a Member. */
export const HIRE_NEEDS_ROLE_WORDS = 'Hiring a client makes them a member, and that needs recruiting from your role. An office cannot give it.';

/** Said when the org's Client and Member roles cannot be placed, so a hire cannot tell whether it promotes anyone. */
export const HIRE_ROLES_UNREADABLE_WORDS = 'The hire was not saved: the member roles could not be read. Try again.';

/** Said when an internal move is accepted for someone who is no longer a member (they left, or are on the Client role). */
export const INTERNAL_NOT_MEMBER_WORDS = 'They are no longer a member, so this internal move cannot be accepted. Decline it; to come back they apply to join.';

export interface HirePromote {
    memberId: number;
    clientRoleId: number;
    memberRoleId: number;
    /** The departure stamp read when the hire was decided: set for a rejoin (the hire clears it), else null. */
    departedAt: string | null;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The promote's ONE decision for a hire of `linkedUserId` by `hirerId`: the member to promote, or null when the hire moves
 * nobody between tiers (no linked account, or one not on the Client role). Refused in words, before anything is written,
 * when the hirer's role does not hold the hire permission (403) or the tier rule refuses (403 / 409); a read that fails
 * refuses (fail closed).
 */
export async function decideHirePromote(
    organizationId: string,
    applicationId: string,
    linkedUserId: number | null | undefined,
    hirerId: number | undefined,
    opts: { internal?: boolean } = {},
): Promise<HirePromote | null> {
    if (!organizationId) throw new Error('decideHirePromote: organizationId is required');
    if (!isId(linkedUserId)) return null;
    const sysRoles = await getSystemRoles(organizationId);
    if (!sysRoles.client || !sysRoles.member) {
        throw new RenderableDenial(HIRE_ROLES_UNREADABLE_WORDS, {
            auditEvent: 'authz.hire_promote.unreadable',
            outcome: 'refused',
            clientCode: 'HIRE_ROLES_UNREADABLE',
            httpStatus: 503,
            fields: { organizationId, actorUserId: hirerId ?? null, applicationId, targetUserId: linkedUserId },
        });
    }
    const { data: target, error } = await supabase.from('users').select('role_id, departed_at')
        .eq('id', linkedUserId).eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(HIRE_ROLES_UNREADABLE_WORDS, { cause: error });
    const t = target as { role_id?: number | null; departed_at?: string | null } | null;
    // An internal move is a member's: one who has since left or moved to the Client role is not moved by it, and is
    // never brought back by it (a returning member applies to join: the cooldown, the sponsor and the track apply).
    if (opts.internal && t && (t.role_id === sysRoles.client.id || typeof t.departed_at === 'string')) {
        throw new RenderableDenial(INTERNAL_NOT_MEMBER_WORDS, {
            auditEvent: 'hr.recruitment.refused',
            outcome: 'refused',
            clientCode: 'INTERNAL_NOT_MEMBER',
            httpStatus: 409,
            fields: { organizationId, actorUserId: hirerId ?? null, applicationId, targetUserId: linkedUserId },
        });
    }
    if (!t || t.role_id !== sysRoles.client.id) return null;
    const byRole = isId(hirerId) && await userHoldsPermission(organizationId, hirerId, HIRE_PERMISSION, { source: 'role' });
    if (!byRole) {
        throw new RenderableDenial(HIRE_NEEDS_ROLE_WORDS, {
            auditEvent: 'authz.hire_promote.denied',
            clientCode: 'HIRE_NEEDS_ROLE',
            httpStatus: 403,
            fields: { organizationId, actorUserId: hirerId ?? null, applicationId, targetUserId: linkedUserId },
        });
    }
    // The promote moves a person's role, so the hirer must sit above the Client tier (the system Admin by role id
    // excepted). A departed member is judged as a rejoin; a deleted account is refused in its words.
    const { assertCanChangeRoleOf, assertSetGrantsHeld } = await import('./users.js');
    await assertCanChangeRoleOf({ id: hirerId }, linkedUserId, organizationId, { toRoleId: sysRoles.member.id, rejoin: true });
    // The hire GIVES the Member set, so the hirer's ROLE must hold every permission it carries (the roles editor's
    // not_held rule, the system Admin by role id excepted), as every other wire that gives a set is judged.
    await assertSetGrantsHeld({ id: hirerId }, sysRoles.member.id, organizationId);
    return {
        memberId: linkedUserId, clientRoleId: sysRoles.client.id, memberRoleId: sysRoles.member.id,
        departedAt: typeof t.departed_at === 'string' ? t.departed_at : null,
    };
}

/** A rejoin's stamp, put back when the promote after it failed (best-effort, logged). */
async function restoreStamp(organizationId: string, decision: HirePromote, stamp: { departed_at: string; departed_by_id: number | null; departed_reason: string | null }) {
    const { error } = await supabase.from('users').update(stamp)
        .eq('organization_id', organizationId).eq('id', decision.memberId).eq('role_id', decision.clientRoleId).is('departed_at', null);
    if (error) log.error('hire: the departure stamp could not be put back after a failed promote', { organizationId, userId: decision.memberId, code: error.code });
}

/**
 * Carry out the decision: 'promoted', or 'moved' when the member left the Client role (or rejoined) meanwhile, so nothing
 * was done (a narrowing re-check: it can skip a promote, never add one). A promote that throws (the member cap reached
 * meanwhile, MEMBER_CAP_EXCEEDED) throws on, with a rejoin's stamp put back first.
 */
export async function carryOutHirePromote(organizationId: string, decision: HirePromote, hirerId: number | null): Promise<'promoted' | 'moved'> {
    if (!organizationId) throw new Error('carryOutHirePromote: organizationId is required');
    let stamp: { departed_at: string; departed_by_id: number | null; departed_reason: string | null } | null = null;
    if (decision.departedAt !== null) {
        const { data: before, error: readError } = await supabase.from('users').select('departed_by_id, departed_reason')
            .eq('organization_id', organizationId).eq('id', decision.memberId).maybeSingle();
        if (readError) throw new Error(HIRE_ROLES_UNREADABLE_WORDS, { cause: readError });
        const b = before as { departed_by_id?: number | null; departed_reason?: string | null } | null;
        const { data, error } = await supabase.from('users')
            .update({ departed_at: null, departed_by_id: null, departed_reason: null })
            .eq('organization_id', organizationId).eq('id', decision.memberId)
            .eq('role_id', decision.clientRoleId).eq('departed_at', decision.departedAt)
            .select('id');
        if (error) throw new Error(HIRE_ROLES_UNREADABLE_WORDS, { cause: error });
        if (((data ?? []) as unknown[]).length === 0) return 'moved';
        stamp = { departed_at: decision.departedAt, departed_by_id: b?.departed_by_id ?? null, departed_reason: b?.departed_reason ?? null };
    }
    try {
        const { promoteUserToMember } = await import('./users.js');
        await promoteUserToMember(decision.memberId, organizationId);
    } catch (err) {
        if (stamp) await restoreStamp(organizationId, decision, stamp);
        throw err;
    }
    if (stamp) {
        // The record's line (who accepted them back). recordChange never throws and tells nobody for a rejoin.
        await recordChange({
            organizationId, userId: decision.memberId, kind: 'rejoin', fromLabel: null, toLabel: null,
            actorUserId: isId(hirerId) ? hirerId : null, ...(isId(hirerId) ? {} : { actorSystem: 'hr_hire' as const }), source: 'hr_hire',
        });
    }
    return 'promoted';
}
