// =============================================================================
// Recording a departure
// =============================================================================
// Leaving the org is not deleting the account; the member keeps their name, handle, record and history (NO anonymising,
// that is deletion's), and a later sign-in is a Client. recordDeparture is the Justice contract's item 12
// (lib/peopleOpsContract.ts RecordDeparture, frozen).
//
// Claim-first on `departed_at IS NULL` (and the role the tier rule judged): one UPDATE stamps the three columns, moves
// the member to the system Client ROLE ID (their access ends with the next request) and ends their unit, and only the
// call that claimed it runs the rest. Then, each through the site that already owns it (never a copy), best-effort and
// logged like deleteUser's; the duty shift, Government seats (`vacateAllPositions`, the generic `org_left`) and owed
// bill votes, position holdings, hull bookings ahead, voice leases, crafting offers, the open cases they own (released
// to nobody, so they sit in every caseworker's Needs you), the member count; one `departure` history line; the unit lead
// and hr:manager told (never the org, Personnel 14e); the owed departure resolved.

import { supabase, handleSupabaseError, broadcastToOrg, getSystemRoles } from './common.js';
import { assertCanChangeRoleOf } from './users.js';
import { vacateAllPositions } from './government/internal.js';
import { releaseBillVotesOf } from './government/notices.js';
import { onMemberGone } from './government/justice/lifecycle.js';
import { cancelOwnerHullBookings } from './fleetBookings.js';
import { signalCutOff } from './commsCutSignal.js';
import { endShift } from './duty.js';
import { releaseWatchesOf } from './dutyWatches.js';
import { withdrawCraftingOffers } from './blueprints.js';
import { updateOrgMemberCount } from './organizations.js';
import { closeAllHoldingsOf } from './positionHoldings.js';
import { recordChange, PERSONNEL_DIRECTORY_LINK } from './personnelChanges.js';
import { notify } from './notifications.js';
import { reraiseTransferStagesForLead } from './transfers.js';
import { oweDeparture, resolveOwedDeparture, sponsorLeftHook } from './departureNotices.js';
import { resolveClearanceOwedWork } from './clearanceNotices.js';
import { withdrawOwedSanctionsOf } from './sanctionNotices.js';
import { releaseCasesOf } from './hrCases.js';
import { academyMemberGone } from './academy/gone.js';
import { notificationSettingsMemberGone } from './notificationPrefs.js';
import { allianceMemberGone } from './alliances/gone.js';
import { eventsMemberGone } from './eventsGone.js';
import { accessAsksMemberGone } from './accessAsks.js';
import { marketplaceMemberGone } from './marketplace/gone.js';
import { fleetMemberGone } from './fleetGone.js';
import { logisticsMemberGone } from './logisticsGone.js';
import { supportMemberGone } from './support/gone.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { DEPARTURE_REASON_MAX, RECORD_DEPARTURE_PERMISSION } from '../peopleOps.js';
import type { RecordDeparture } from '../peopleOpsContract.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.departure' });

export const DEPARTURE_WORDS = Object.freeze({
    self: "You can't record your own departure. Ask an admin, or delete your account.",
    reason: `Keep the reason to ${DEPARTURE_REASON_MAX} characters.`,
    already: 'Their departure is already recorded.',
    deleted: 'That account was deleted.',
    client: 'They are a client, not a member, so there is no departure to record.',
    changed: 'Their role changed while you were recording this. Read their record again.',
    roles: "The member roles couldn't be read. Nothing was changed. Try again.",
    failed: "Couldn't record the departure. Try again.",
});

/** What the unit lead and People Ops read (fyi, work, bell; generic, the directory link). */
export const DEPARTURE_NOTICE_WORDS = Object.freeze({ title: 'A member left the organisation', body: 'Open Personnel to see who.' });
export const DEPARTURE_NOTICE_TYPE = 'member_departed' as const;
export const DEPARTURE_NOTICE_SOURCE = 'personnel' as const;
/** Who hears of a departure beside the unit lead. */
export const DEPARTURE_TOLD_PERMISSION = 'hr:manager' as const;
/** The holdings' end reason on a departure. */
export const DEPARTURE_END_REASON = 'departed' as const;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

const refuse = (words: string, clientCode: string, httpStatus: number, fields: Record<string, unknown>) =>
    new RenderableDenial(words, { auditEvent: 'authz.departure.refused', outcome: 'refused', clientCode, httpStatus, fields });

/** The staff-only reason: trimmed, blank is none, over 028's bound refused in words (never cut). */
function departureReason(raw: unknown, fields: Record<string, unknown>): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw refuse(DEPARTURE_WORDS.reason, 'DEPARTURE_REASON', 400, fields);
    const t = raw.trim();
    if (t.length === 0) return null;
    if (Array.from(t).length > DEPARTURE_REASON_MAX) throw refuse(DEPARTURE_WORDS.reason, 'DEPARTURE_REASON', 400, fields);
    return t;
}

async function settle(what: string, organizationId: string, run: () => Promise<unknown>): Promise<void> {
    try {
        await run();
    } catch (err) {
        log.error('a departure effect failed', { organizationId, what, err });
    }
}

/** The unit's lead, in the org; null when none or unreadable (logged). */
async function unitLeadOf(organizationId: string, unitId: number | null): Promise<number | null> {
    if (!isId(unitId)) return null;
    const { data, error } = await supabase.from('units').select('leader_id').eq('organization_id', organizationId).eq('id', unitId).maybeSingle();
    if (error) {
        log.warn('departure: the unit lead could not be read; nobody told for the unit', { organizationId, code: error.code });
        return null;
    }
    const lead = (data as { leader_id: number | null } | null)?.leader_id ?? null;
    return isId(lead) ? lead : null;
}

/** The unit lead and hr:manager holders are told (never the member, never the actor); one row each. */
async function tellDeparture(organizationId: string, memberId: number, by: number, leadId: number | null): Promise<void> {
    const base = {
        organizationId, kind: 'fyi' as const, category: 'work' as const, type: DEPARTURE_NOTICE_TYPE, source: DEPARTURE_NOTICE_SOURCE,
        title: DEPARTURE_NOTICE_WORDS.title, body: DEPARTURE_NOTICE_WORDS.body, link: PERSONNEL_DIRECTORY_LINK, push: false as const,
        excludeUserIds: [memberId, by],
    };
    const told = await notify({
        ...base, to: { permission: 'hr:manager' }, signal: 'audience', signalAudience: { permission: 'hr:manager' },
    });
    if (leadId !== null && leadId !== memberId && leadId !== by && !told.recipientIds.includes(leadId)) {
        await notify({ ...base, to: { users: [leadId] } });
    }
}

/**
 * Record that a member has left (personnel:record_departure). `by` is the dispatcher-forced actor. Refused in words:
 * your own departure (400), a reason over 500 (400), a peer or above for anyone not on the system Admin role, a deleted
 * account, a Client, a departure already recorded or a role moved meanwhile (409); a member outside the org is a
 * SecurityDenial. Resolves to nothing once the claim has landed; every later effect is best-effort.
 */
export const recordDeparture: RecordDeparture = async (organizationId, memberId, by, reason) => {
    if (!organizationId) throw new Error('recordDeparture: organizationId is required');
    if (!isId(memberId) || !isId(by)) throw new Error('recordDeparture: member and actor ids are required');
    const fields = { organizationId, actorUserId: by, targetUserId: memberId };
    const why = departureReason(reason, fields);
    if (memberId === by) throw refuse(DEPARTURE_WORDS.self, 'DEPARTURE_SELF', 400, fields);

    const sysRoles = await getSystemRoles(organizationId);
    const clientRoleId = sysRoles.client?.id;
    if (!isId(clientRoleId)) throw refuse(DEPARTURE_WORDS.roles, 'DEPARTURE_ROLES_UNREADABLE', 503, fields);

    // Both in the org, the member below the actor's tier (the system Admin by id excepted). `departure`: a departed or
    // deleted member is answered below in the departure's own words (and its owed row resolved).
    const judged = await assertCanChangeRoleOf({ id: by }, memberId, organizationId, { departure: true });
    const judgedRole = judged.get(memberId) ?? null;

    const { data: rowData, error: rowError } = await supabase.from('users')
        .select('id, role_id, unit_id, departed_at, deleted_at')
        .eq('organization_id', organizationId)
        .eq('id', memberId)
        .maybeSingle();
    handleSupabaseError({ error: rowError, message: DEPARTURE_WORDS.failed });
    const row = rowData as { id: number; role_id: number | null; unit_id: number | null; departed_at: string | null; deleted_at: string | null } | null;
    if (!row) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, actorUserId: by, targetUserId: memberId },
        });
    }
    if (row.deleted_at !== null) throw refuse(DEPARTURE_WORDS.deleted, 'DEPARTURE_DELETED', 409, fields);
    if (row.departed_at !== null) {
        // Already recorded: an owed departure still open for them is answered now (never a badge nobody can clear).
        await settle('owed departure', organizationId, () => resolveOwedDeparture(organizationId, memberId, { by: 'user', userId: by }));
        throw refuse(DEPARTURE_WORDS.already, 'DEPARTURE_RECORDED', 409, fields);
    }
    if (row.role_id === clientRoleId) {
        // A member demoted to Client before it was recorded: there is nothing left to record, so the owed row is answered.
        await settle('owed departure', organizationId, () => resolveOwedDeparture(organizationId, memberId, { by: 'user', userId: by }));
        throw refuse(DEPARTURE_WORDS.client, 'DEPARTURE_CLIENT', 409, fields);
    }
    if ((row.role_id ?? null) !== judgedRole) throw refuse(DEPARTURE_WORDS.changed, 'DEPARTURE_CHANGED', 409, fields);

    // The claim: one UPDATE, guarded on no departure, no deletion and the role judged. Only the call it matched goes on.
    const nowIso = new Date().toISOString();
    let claim = supabase.from('users')
        .update({
            departed_at: nowIso, departed_by_id: by, departed_reason: why,
            role_id: clientRoleId, unit_id: null, is_duty: false, voice_channel_name: null,
        })
        .eq('organization_id', organizationId)
        .eq('id', memberId)
        .is('departed_at', null)
        .is('deleted_at', null);
    claim = row.role_id === null ? claim.is('role_id', null) : claim.eq('role_id', row.role_id);
    const { data: claimed, error: claimError } = await claim.select('id');
    handleSupabaseError({ error: claimError, message: DEPARTURE_WORDS.failed });
    if (((claimed ?? []) as unknown[]).length === 0) throw refuse(DEPARTURE_WORDS.already, 'DEPARTURE_RECORDED', 409, fields);

    // The ends, each through its own site.
    await settle('duty shift', organizationId, () => endShift({ organizationId, userId: memberId }));
    // The claim made them a Client: they stop leading and crewing the org's open requests, as every move to the Client role
    // does (lib/db/requests.ts leaveRequestCrewsOnDemote, loaded on use as the other moves load it).
    await settle('request crews', organizationId, async () => {
        const { leaveRequestCrewsOnDemote } = await import('./requests.js');
        await leaveRequestCrewsOnDemote(organizationId, memberId);
    });
    // Every watch they hold that has not ended is opened, each within 7 days owed to the keepers.
    await settle('watches', organizationId, () => releaseWatchesOf(organizationId, memberId, Date.now(), null, 'left'));
    await settle('government seats', organizationId, () => vacateAllPositions(memberId, organizationId, 'org_left'));
    await settle('bill votes', organizationId, () => releaseBillVotesOf(organizationId, [memberId]));
    await settle('position holdings', organizationId, () => closeAllHoldingsOf(organizationId, memberId, DEPARTURE_END_REASON));
    await settle('hull bookings', organizationId, () => cancelOwnerHullBookings(organizationId, memberId));
    // The claim made them a Client: off every net they no longer hold, at once (never awaited, never throws).
    signalCutOff(organizationId, memberId, 'departure');
    await settle('crafting offers', organizationId, () => withdrawCraftingOffers(memberId, organizationId));
    await settle('open cases', organizationId, () => releaseCasesOf(organizationId, memberId));
    // A transfer stage owed to them as a unit's lead goes to People Ops (the claim made them a lead who left).
    await settle('transfer stages', organizationId, () => reraiseTransferStagesForLead(organizationId, memberId));
    await settle('member count', organizationId, () => updateOrgMemberCount(organizationId));

    // The record line (who recorded it; the reason is staff-only and never on it). recordChange never throws.
    await recordChange({
        organizationId, userId: memberId, kind: 'departure', fromLabel: null, toLabel: null, actorUserId: by, source: 'admin',
    });
    const leadId = await unitLeadOf(organizationId, row.unit_id);
    await settle('departure notice', organizationId, () => tellDeparture(organizationId, memberId, by, leadId));
    await settle('owed departure', organizationId, () => resolveOwedDeparture(organizationId, memberId, { by: 'user', userId: by }));
    await settle('sponsor left', organizationId, () => sponsorLeftHook(organizationId, memberId, { by: 'system', reason: 'member_left' }));
    // Their owed clearance review and owed grant are answered (nobody reviews a former member's clearance).
    await settle('owed clearance work', organizationId, () => resolveClearanceOwedWork(organizationId, memberId, { by: 'system', reason: 'member_left' }));
    await settle('owed sanctions', organizationId, () => withdrawOwedSanctionsOf(organizationId, memberId, { by: 'system', reason: 'member_left' }));
    // Their open court cases end "Ended; the member left" and their benches redraw.
    await settle('court cases', organizationId, () => onMemberGone(organizationId, memberId));
    // Their active enrolments are withdrawn, their asks closed, and every Academy row owed about them resolved.
    await settle('academy work', organizationId, () => academyMemberGone(organizationId, memberId));
    // Their held pushes and digest address go (lib/db/notificationPrefs.ts); their choices stay for a return.
    await settle('notification settings', organizationId, () => notificationSettingsMemberGone(organizationId, memberId));
    // v16 Events EA: their event answers go (lib/db/eventsGone.ts).
    await settle('event answers', organizationId, () => eventsMemberGone(organizationId, memberId));
    // Their access asks go (the reasons and words with them), their owed copies resolved (lib/db/accessAsks.ts).
    await settle('access asks', organizationId, () => accessAsksMemberGone(organizationId, memberId));
    // Their conversation claims released (each claimed message owed again), their Alliances rows resolved.
    await settle('alliances work', organizationId, () => allianceMemberGone(organizationId, memberId));
    // Their listings closed, their open offers withdrawn, every Marketplace row owed about them resolved.
    await settle('marketplace work', organizationId, () => marketplaceMemberGone(organizationId, memberId));
    // The owners of hulls they hold on loan told (the loans stay); their own loans' owed work owed to fleet staff.
    await settle('fleet work', organizationId, () => fleetMemberGone(organizationId, memberId));
    // Their open unit kit asks close, each owed row resolved (lib/db/logisticsGone.ts).
    await settle('logistics work', organizationId, () => logisticsMemberGone(organizationId, memberId));
    // Their reports stay as a member who left; every owed row about one still with the org resolves.
    await settle('member reports', organizationId, () => supportMemberGone(organizationId, memberId));

    // The member's own tab and every roster refetch the row (id only).
    broadcastToOrg(organizationId, 'user_update', { userId: memberId });
};

/**
 * Part ways: with personnel:record_departure the departure is recorded now; without it the verdict stands and the
 * departure is owed to the permission's holders, resolved when one of them records it. `actor.permissions` is the
 * dispatcher's resolved set (the permission is never office-granted, so it is the role's).
 */
export async function recordOrOweDeparture(
    organizationId: string,
    memberId: number,
    actor: { id: number; permissions?: readonly string[] | null },
    reason?: string,
): Promise<'recorded' | 'owed'> {
    if (permissionSatisfied(actor.permissions ? [...actor.permissions] : [], RECORD_DEPARTURE_PERMISSION)) {
        await recordDeparture(organizationId, memberId, actor.id, reason);
        return 'recorded';
    }
    await oweDeparture(organizationId, memberId);
    return 'owed';
}
