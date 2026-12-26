import { isWireLive } from '../../../../lib/duty';
import { isClientTier, type TierOrgMeta } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import type { DutyShiftWire, PersonnelRecord, User } from '../../../../types';
import { OWN_RECORD_PERMISSION } from '../../../../lib/ownRecord';
import { blockPermitted, leadsUnitOf } from './manageGates';

/**
 * Which blocks the record's Manage tab draws for this viewer on this record, and so whether the tab exists at all. Pure: the
 * Manage panel draws from it, and the record's mount asks it before the panel's code is here, so the tab is drawn (or not) as
 * soon as the record is read, never late. Every block renders only under its permission; the blocks that act on the member
 * themselves are left off your own record, where the server refuses self.
 */
export interface ManageInputs {
    has: (perm: string) => boolean;
    record: PersonnelRecord | null;
    viewerId: number | null | undefined;
    units: readonly { id: number; leaderId?: number | null }[];
    /** The member's roster row (null: not on this viewer's roster). */
    subjectRow: User | null;
    orgMeta: (TierOrgMeta & { features?: unknown }) | null | undefined;
    /** Finances and the Q-Record open for this viewer at all (`useOwnMoneyOpen` / `useOwnKitOpen`). */
    moneyOpen: boolean;
    kitOpen: boolean;
    governmentsEnabled: boolean;
    /** The member's shift as the board reads it (null: none, or the org runs no duty). */
    shift: DutyShiftWire | null;
    now: number;
}

export interface ProfileFieldAct { field: 'callsign' | 'intro' | 'week_note'; label: string; noun: string }

export interface ManageBlocks {
    canStanding: boolean; canRank: boolean; canRole: boolean; canClearance: boolean;
    canAwardCert: boolean; canAwardComm: boolean; canRevokeCert: boolean; canRevokeComm: boolean; canAwards: boolean;
    canConduct: boolean; canWithdrawConduct: boolean; canPersonnelNotes: boolean; canAdminNotes: boolean;
    peopleOpsOn: boolean; canCasework: boolean; canDeparture: boolean; canTransfer: boolean; canOnboard: boolean;
    canSessions: boolean; canDemote: boolean; canBan: boolean; canProfile: boolean; canMoney: boolean; canKit: boolean;
    canOfficeGrants: boolean; canDuty: boolean;
    profileFields: ProfileFieldAct[]; profileUnavailable: boolean; showProfile: boolean;
    anyOtherBlock: boolean; anyBlock: boolean;
}

/** The profile fields an officer may clear: only what others can SEE. */
export function profileFieldActs(profile: PersonnelRecord['profile'] | null | undefined): ProfileFieldAct[] {
    const out: ProfileFieldAct[] = [];
    if (profile?.callsign) out.push({ field: 'callsign', label: 'Remove callsign', noun: 'callsign' });
    // The intro is the "about line" everywhere a member reads it (the editor, the history).
    if (profile?.intro) out.push({ field: 'intro', label: 'Remove about line', noun: 'about line' });
    if (profile?.week?.note) out.push({ field: 'week_note', label: 'Remove week note', noun: 'week note' });
    return out;
}

export function manageBlocksOf(i: ManageInputs, profileFields: ProfileFieldAct[] = profileFieldActs(i.record?.profile)): ManageBlocks {
    const { has, record } = i;
    const subject = record?.subject ?? null;
    const isSelf = subject?.isSelf === true;

    // lib/ownRecord.ts: on your own record the rank, the staff notes and a conduct withdrawal are someone else's, or an admin's.
    const mayOwn = !isSelf || has(OWN_RECORD_PERMISSION);
    const canStanding = blockPermitted(has, 'standing');
    const canRank = canStanding && mayOwn;
    const canRole = canStanding && blockPermitted(has, 'role');
    const canClearance = blockPermitted(has, 'clearance');
    // Never your own record: the server refuses a certificate or a commendation to yourself in words.
    const canAwardCert = has('admin:award:certification') && !isSelf;
    const canAwardComm = has('admin:award:commendation') && !isSelf;
    const canRevokeCert = has('admin:revoke:certification');
    const canRevokeComm = has('admin:revoke:commendation');
    const canConduct = blockPermitted(has, 'conduct');
    const canWithdrawConduct = canConduct && mayOwn;
    // Personnel notes save through admin:update_user (admin:user:update), which writes them only for
    // a holder of user:manage:personnel_notes: the editor shows only to a viewer who can SAVE it.
    const canPersonnelNotes = has('user:manage:personnel_notes') && has('admin:user:update') && mayOwn;
    const canAdminNotes = has('admin:user:update') && mayOwn;
    const peopleOpsOn = moduleOn(i.orgMeta?.features as Parameters<typeof moduleOn>[0], 'hr');
    const canCasework = blockPermitted(has, 'casework') && peopleOpsOn;
    // Record a departure, never your own (the server refuses it in words).
    const canDeparture = blockPermitted(has, 'departure') && !isSelf;
    // A unit lead's Propose a transfer for a member of their unit, or People Ops' (hr:manager) for anyone.
    const leadsTheirUnit = leadsUnitOf(i.units, i.viewerId, subject?.unit?.id);
    const canTransfer = peopleOpsOn && !isSelf && (blockPermitted(has, 'transfer') || leadsTheirUnit) && i.units.some((u) => u.id !== subject?.unit?.id);
    // Start onboarding, only while the record says they hold no open track (a member, never a Client).
    const row = i.subjectRow;
    const canOnboard = peopleOpsOn && !isSelf && blockPermitted(has, 'onboarding') && record?.onboardingOpen === false
        && row !== null && !isClientTier(row, i.orgMeta) && !row.departedAt;
    const canSessions = blockPermitted(has, 'sessions') && !isSelf;
    const canDemote = blockPermitted(has, 'demote') && !isSelf;
    const canBan = blockPermitted(has, 'ban') && !isSelf;
    const canProfile = blockPermitted(has, 'profile') && !isSelf;
    const canMoney = blockPermitted(has, 'money') && i.moneyOpen && !isSelf;
    const canKit = blockPermitted(has, 'kit') && i.kitOpen && !isSelf;
    // Where their role is managed, what reaches them only through an office (never on your own record: that is the
    // record's own From your offices), and only while Government is on (no office gives anything while it is off).
    const canOfficeGrants = blockPermitted(has, 'officeGrants') && !isSelf && i.governmentsEnabled;
    // No duty control when the org runs no duty; only a LIVE shift can be cleared, never your own.
    const canDuty = blockPermitted(has, 'duty') && !isSelf && isWireLive(i.shift, i.now);

    // A profile the server could not read is said, never an absent block.
    const profileUnavailable = record?.profileUnavailable === true;
    const showProfile = canProfile && (profileFields.length > 0 || profileUnavailable);

    const canAwards = canAwardCert || canAwardComm || canRevokeCert || canRevokeComm;
    const anyOtherBlock = canStanding || canClearance || canAwards || canConduct || canDuty || showProfile || canPersonnelNotes
        || canAdminNotes || canCasework || canSessions || canDemote || canBan || canMoney || canKit || canDeparture || canTransfer || canOnboard;
    const anyBlock = anyOtherBlock || canOfficeGrants;
    return {
        canStanding, canRank, canRole, canClearance, canAwardCert, canAwardComm, canRevokeCert, canRevokeComm, canAwards,
        canConduct, canWithdrawConduct, canPersonnelNotes, canAdminNotes, peopleOpsOn, canCasework, canDeparture, canTransfer, canOnboard,
        canSessions, canDemote, canBan, canProfile, canMoney, canKit, canOfficeGrants, canDuty,
        profileFields, profileUnavailable, showProfile, anyOtherBlock, anyBlock,
    };
}
