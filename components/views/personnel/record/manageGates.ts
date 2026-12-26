import { PEOPLE_OPS_CASEWORK_PERMISSION, RECORD_DEPARTURE_PERMISSION } from '../../../../lib/peopleOps';

/**
 * The blocks of the record's Manage tab (the staff tools on another member's record) and the ONE permission (or
 * any-of) each renders under (HR pass [#1l]: "each control on its own permission"). These are the controls
 * AdminUserDetailView carried, re-homed; its reputation card, reputation history and "Client ratings" are gone for a
 * member subject (reputation is a client object; the ratings list showed the admin's own ratings, a dispatcher-forcing
 * bug). Pure, so a mount can ask whether a viewer gets a Manage panel at all before it hands the record one.
 *
 * Demote to client (the role write, `admin:bulk_demote_to_client` on admin:user:update_role) and Ban from this org
 * (`ban:place` on admin:user:ban).
 *
 * The record carries no money or kit, so Manage links to them; the member's money in Finances (`page=member`,
 * finance:approve) and their Q-Record (qm:manage). Each is a link, never a card; the page reads it.
 */
export type StaffBlock = 'standing' | 'role' | 'clearance' | 'awards' | 'conduct' | 'duty' | 'profile' | 'notes' | 'casework' | 'sessions' | 'demote' | 'ban' | 'money' | 'kit'
    | 'officeGrants' | 'departure' | 'transfer' | 'onboarding';

export const STAFF_BLOCK_PERMS: Readonly<Record<StaffBlock, readonly string[]>> = Object.freeze({
    standing: ['admin:user:update'],
    role: ['admin:user:update_role'],
    clearance: ['admin:user:manage_clearance'],
    awards: ['admin:award:certification', 'admin:award:commendation', 'admin:revoke:certification', 'admin:revoke:commendation'],
    conduct: ['user:manage:conduct_record'],
    duty: ['request:dispatch'],
    profile: ['admin:user:update'],
    // Both notes save through admin:update_user (admin:user:update); personnel notes ALSO need
    // user:manage:personnel_notes (ManagePanel checks both). Without admin:user:update nothing saves.
    notes: ['admin:user:update'],
    // The by-subject read (`member_casework`) and Open a case are both hr:recruiter's (hr:manager and hr:admin satisfy
    // it through the ladder).
    casework: [PEOPLE_OPS_CASEWORK_PERMISSION],
    sessions: ['admin:user:update_role'],
    demote: ['admin:user:update_role'],
    ban: ['admin:user:ban'],
    money: ['finance:approve'],
    kit: ['qm:manage'],
    // What reaches the member only through an office (member_office_grants), for the permission sets' owner.
    officeGrants: ['admin:config:roles'],
    // Record a departure, under Consequences; never office-granted, Admins by default.
    departure: [RECORD_DEPARTURE_PERMISSION],
    // Propose a transfer, People Ops' manager rung; the member's own unit lead too (a fact, not a permission:
    // `leadsUnitOf`).
    transfer: ['hr:manager'],
    // Start onboarding for a member with no open track (hr:open_track and hr:start_onboarding).
    onboarding: ['hr:manager'],
});

/** The viewer leads the unit the member sits in (`units.leader_id`): a unit lead's Propose a transfer (14a). */
export function leadsUnitOf(units: readonly { id: number; leaderId?: number | null }[], viewerId: number | null | undefined, unitId: number | null | undefined): boolean {
    if (viewerId == null || unitId == null) return false;
    return units.some((u) => u.id === unitId && u.leaderId === viewerId);
}

/** The viewer leads some unit: the member-record page hands a lead the panel (it shows only what they may do here). */
export function leadsAnyUnit(units: readonly { leaderId?: number | null }[], viewerId: number | null | undefined): boolean {
    return viewerId != null && units.some((u) => u.leaderId === viewerId);
}

type Has = (perm: string) => boolean;

/** Whether the viewer holds any permission of the block. */
export const blockPermitted = (has: Has, block: StaffBlock): boolean => STAFF_BLOCK_PERMS[block].some((p) => has(p));

/** Whether the viewer holds a permission behind ANY staff block — the mounts hand the record a Manage panel only then. */
export function managePermitted(has: Has): boolean {
    return (Object.keys(STAFF_BLOCK_PERMS) as StaffBlock[]).some((b) => blockPermitted(has, b));
}
