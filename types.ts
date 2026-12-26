import React, { ReactNode } from 'react';
import type { HomeLayout } from './lib/homeLayout.js';
import type { EamToneChoice } from './lib/eamTone.js';
import type { LedgerCategory, LedgerSource } from './lib/ledger.js';
import type { SplitBasisRead } from './lib/operations/splitBasis.js';
import type { OpCommsRecordLine } from './lib/commsLogShapes.js';
import type { RecordEventKind, RecordEventSeat, RecordEventField, RecordEventSource, RecordEventSystemActor } from './lib/memberProfile.js';
import type {
    EamAppState, EamDeliveryState, EamDiscordOutcome, EamLineKind, EamPushState, EamReachKind, EamReasonCode, EamTemplateKey,
} from './lib/eam.js';
import type { NoticeAudience, PlatformComponent, PlatformNoticeKind, PolicyPath } from './lib/platformNotices.js';
import type { MaintenancePhase, PublicMaintenanceWindow } from './lib/maintenanceWindow.js';
import type {
    AdvocateState, AppealOutcome, BenchLeaveReason, CaseEndReason, CaseLink, DrawReason, HearingMode, JudgmentFinding,
    JudgmentState, JusticeBasis, JusticeCaseKind, JusticeCaseState, SignatureKind, StatementRole,
} from './lib/justice.js';
import type { ClaimLevel } from './lib/fleet/claim.js';
import type { CautionPartner } from './lib/allianceReads.js';
import type { RequirementGap, PositionRequirementKind } from './lib/structure/requirements.js';
import type { AcademyAttendance, AcademyDelivery, AcademyRequestState, AcademyRsvp } from './lib/academy.js';
import type { ArchiveReason, HullCondition } from './lib/fleet/condition.js';
import type { CapabilityGroup } from './lib/fleet/capability.js';
import type { RepairChargeState } from './lib/fleet/repairs.js';
import type { HullSize } from './lib/fleet/sizes.js';
import type { HullEventKind } from './lib/fleet/history.js';
import type { CrewVerdict } from './lib/fleet/readiness.js';
import type { WikiDoctrineStatus, WikiTemplate } from './lib/wiki/vocab.js';

// Re-exported here so every wire type below, and every consumer, names them from one place.
export type { EamAppState, EamDeliveryState, EamDiscordOutcome, EamLineKind, EamPushState, EamReachKind, EamReasonCode, EamTemplateKey };

// Re-exported here for the same reason.
export type { NoticeAudience, PlatformComponent, PlatformNoticeKind, PolicyPath };

export enum UserRole {
    Client = 'Client',
    Member = 'Member',
    Dispatcher = 'Dispatcher',
    Admin = 'Admin'
}

export enum ServiceRequestStatus {
    Submitted = 'Submitted',
    Triaged = 'Triaged',
    Accepted = 'Accepted',
    InProgress = 'In-Progress',
    Success = 'Success',
    Failed = 'Failed',
    Cancelled = 'Cancelled',
    Refused = 'Refused',
    Aborted = 'Aborted',
    GameError = 'GameError'
}

export enum UrgencyLevel {
    Low = 'Low',
    Medium = 'Medium',
    High = 'High',
    Critical = 'Critical'
}

export enum ThreatLevel {
    None = 'None',
    Low = 'Low',
    Medium = 'Medium',
    High = 'High',
    Critical = 'Critical',
    PVP = 'PVP'
}

export enum OperationStatus {
    Planning = 'Planning',
    Scheduled = 'Scheduled',
    Active = 'Active',
    Concluded = 'Concluded'
}

export enum OperationLiveStatus {
    Holding = 'Holding',
    Engaged = 'Engaged',
    Regrouping = 'Regrouping',
    Disengaging = 'Disengaging',
    RTB = 'RTB',
    Standby = 'Standby'
}

/**
 * The four ways an operation's net aUEC pool is split (lib/operations/payoutModes.ts holds the list and which an officer
 * may pick: `role` waits for its split and its pickers).
 */
export type OperationPayoutMode = 'equal' | 'weighted' | 'role' | 'custom';

/**
 * One crew line of `HydratedOperation.crewPay`. `withheld`: another member's line to a reader the books preset narrows, its
 * figures (amount, share, allowance, hulls) null; the role and weight are the split's basis, not money, and stay.
 */
export interface OperationCrewPayRow {
    userId: number;
    withheld: boolean;
    amount: number | null;
    sharePercent: number | null;
    allowance: number | null;
    hulls: number | null;
    role: string | null;
    tenths: number | null;
}

/**
 * The crew's split for a narrowed reader: a line per roster row and no paid count. Settled, a count of the rows owed (in-org
 * and above zero) beside the Paid stamps names every unstamped member as owed nothing once the desk has paid the rest.
 */
export interface OperationCrewPay {
    rows: OperationCrewPayRow[];
}

/** Hard-coded cost categories. Rarely changes; admin-configurable categories
 *  add tenant-config surface that's out of scope. */
export type OperationCostCategory = 'fuel' | 'repairs' | 'supplies' | 'consumables' | 'crew' | 'other';

/** Shape of a row in `HydratedOperation.log`. */
export interface OperationLogEntry {
    id: number;
    entryType: string;
    logEntry: string;
    createdAt: string;
    uecAmount?: number;
    /** Set when entryType === 'UEC_COST'. */
    costCategory?: OperationCostCategory;
    costDescription?: string;
    /** A logged order's heading (entryType 'ORDER'). Absent on every other line. */
    section?: OperationOrderSection;
    author?: { id: number; name: string; avatarUrl?: string };
}

/** A logged order's heading (lib/operations/phase.ts ORDER_SECTIONS). */
export type OperationOrderSection = 'situation' | 'mission' | 'execution' | 'admin' | 'command';

/** What the server decided about the viewer of one operation (lib/operations/projection.ts). */
export interface OperationViewerFlags {
    /** Host-org operations:manage, or the operation's owner. */
    staff: boolean;
    /** A live RUN grant (Scheduled or Active only). */
    deputy: boolean;
    onRoster: boolean;
    /**
     * The Operations rework: an officer (operations:manage in their own org) of an ACCEPTED ally. They add, seat,
     * unseat, remove and answer seat requests for their OWN org's members only (the server holds the target's org);
     * nothing else of the host's. Absent on a flag set made before the rework (read it as false).
     */
    allyOfficer?: boolean;
}

/** The Operations rework (021): "12 in · 4 maybe · 2 can't", and — to the staff only — who said what. */
export interface OperationIntentSummary {
    counts: { in: number; maybe: number; cant: number };
    /** The Maybe and Can't answers by member, named (staff only; "in" is the roster itself). */
    people?: Array<{ userId: number; intent: 'maybe' | 'cant'; name: string | null; avatarUrl: string | null }>;
}

/**
 * A PIN operation shown to someone off its roster who is not its staff: when it runs, and nothing
 * else. The server sends exactly these seven keys; the client draws "Classified — code required"
 * and the code dialog. OperationsContext fills inert defaults around it so a list consumer never
 * reads a missing array (`withheld` stays 'code' so the new screens can tell).
 */
export interface OperationStub {
    id: string;
    status: OperationStatus;
    type: OperationType;
    scheduledStart?: string;
    scheduledEnd?: string;
    isSpecial: true;
    withheld: 'code';
    /**
     * Set ONLY on a PIN operation's pending joint invite as the invited org's operations:manage holders receive
     * it (lib/operations/projection.ts projectInviteForViewer): the fact of their own invitation, so the rail's
     * invite card can answer it. Never on any other stub, never to anyone else.
     */
    invitation?: 'pending';
}

/**
 * A joint operation the viewer's org is invited to and has not accepted, as that org's operations:manage
 * holders receive it (they answer it: accepting binds the whole org). Until the org accepts, the host
 * refuses it every read and write, so this is all it is sent: what the invite card and the month's
 * dashed invite draw — never the brief, the owner, the roster, the seats or the code. The four lists are
 * always empty, so a list consumer never reads a missing array; `alliedOrgs` holds only the org's own
 * link, which is how the client tells it apart (lib/operations/lanes.ts isPendingInvite). A PIN
 * operation is never sent as one: it stays the OperationStub. The org's other members are sent nothing
 * at all.
 */
export interface OperationInvite {
    id: string;
    name: string;
    type: OperationType;
    status: OperationStatus;
    scheduledStart?: string;
    scheduledEnd?: string;
    organizationId: string;
    isJoint: true;
    alliedOrgs: OperationAlliedOrg[];
    participants: never[];
    limitingMarkers: never[];
    log: never[];
    commsPlan: never[];
}

/**
 * Who the commander may pick on one operation (operation:get_eligible_members): the members who could
 * be seated (they can open operations, are not on the system Client role, and would read this operation
 * in full once on its roster) and, for the staff only, who could be named a deputy. Ids only: the
 * client names them from the roster and the operation's own participants. `saturated` says the member
 * read was cut at its cap, so someone who could be chosen may be missing.
 */
export interface OperationEligibleMembers {
    seat: number[];
    deputy?: number[];
    saturated: boolean;
}

/** "{claimed} of {total} seats" on the board row; null on an op means the seats could not be read. */
export interface OperationSeatSummary {
    /** Seats a member can claim, by capacity (elements without seats count their own capacity). */
    total: number;
    /** Seats held. */
    claimed: number;
    /**
     * The viewer's own seat on this operation, and the element it sits on ("Nightjar" for its seat
     * "Scanner"); `element` is null for an element that is itself the seat.
     */
    mine: { slotId: number; label: string; element?: string | null } | null;
}

/** An element's hull, as its fleet booking. */
export interface OperationHull {
    userShipId: number;
    /** The hull's own name, else its model's. */
    name: string;
    model: string | null;
    ownerId: number;
    /** The booking is still held (false once withdrawn or released). */
    held: boolean;
    /** Present (true) only when the booking is a loan's hold its return released: a lent hull back with its owner mid-run. */
    returned?: true;
}

/** A RUN deputy (operation_grants, scope 'run'). */
export interface OperationRunDeputy {
    userId: number;
    name: string;
    avatarUrl?: string;
}

/**
 * A member of ANOTHER org than the viewer's on a joint operation, as the viewer reads them
 * (lib/operations/guestProjection.ts). Their `userId` on the operation is a guest key (a negative number, the same for
 * that person on every read of that operation), never their user id; their name is the label.
 */
export interface OperationGuest {
    /** The callsign, else the RSI handle (lib/guestLabel.ts). */
    handle: string;
    /** Their org's short code; empty when the org could not be named. */
    orgCode: string;
    /** Null: they could not be read. */
    certifications: Array<{ id: number; name: string }> | null;
}

/** The debrief's facts, written from the seat log (null in OperationDebrief when it could not be read). */
export interface OperationDebriefFacts {
    ranMinutes: number | null;
    tookASeat: number;
    neverSeated: number;
    late: number;
    phasesDone: number;
    phasesTotal: number;
    /** The deterministic "what happened" paragraph (durations only). */
    paragraph: string;
}

export interface OperationWhoFlew {
    userId: number;
    /** The seat held longest; '' when it was deleted. */
    seat: string;
    /** Its element (the ship), when the seat is one of a ship's. */
    element: string | null;
    minutes: number;
    late: boolean;
}

export interface OperationNeverSeated {
    userId: number;
    /** Minutes on the roster during the run. */
    rosterMinutes: number;
}

/** On a Concluded operation's detail read only. */
export interface OperationDebrief {
    /** When the debrief locks (null only when nobody can tell; then `locked` is true). */
    locksAt: string | null;
    locked: boolean;
    /**
     * The seat log can vouch for this operation's seats: it has entries, and it saw every seat held
     * during the run from the start — no seat held now that it never saw claimed, and no release during
     * the run of a seat it never saw claimed. False: "Seats weren't logged before v16."
     */
    logged: boolean;
    /**
     * The seat log vouches for the seats whether or not it holds entries. `vouched` without `logged` is the
     * one "Nobody took a seat": a v16 operation nobody sat in. Without it — an operation live across the
     * upgrade whose pre-015 sitters were all unseated before the close leaves a log of releases only and no
     * seat held — the debrief never says "0 took a seat". False when the facts are null.
     */
    vouched: boolean;
    facts: OperationDebriefFacts | null;
    whoFlew: OperationWhoFlew[];
    neverSeated: OperationNeverSeated[];
    /**
     * "On the net", the operation's comms log lines copied at conclude (never swept), oldest first, for a reader in the host org. Null
     * when it could not be read; absent for an ally's reader. Voice is no attendance.
     */
    onTheNet?: OpCommsRecordLine[] | null;
    /** True when the record holds more lines than `onTheNet` carries (the first ON_THE_NET_MAX, oldest first): said on screen. */
    onTheNetCut?: boolean;
}

/** The org's operations settings (`operationsConfig`, Admin › Modules). */
export interface OperationsConfig {
    /** 7-60, default 14. */
    debriefLockDays: number;
    /**
     * 041: the org's seat-role list for By role weight (at most 30; a label of 1-40, unique case-folded; tenths 1-50,
     * x0.1-x5.0). Absent on a read is "couldn't read it" (its stored value failed its shape); [] is no list.
     */
    seatRoles?: Array<{ label: string; tenths: number }>;
    /** 041: the hull allowance, a whole 0 (off, the default) to 20. Absent on a read is "couldn't read it". */
    hullAllowancePercent?: number;
}

export enum PhaseStatus {
    Pending = 'Pending',
    Active = 'Active',
    Completed = 'Completed',
    Skipped = 'Skipped'
}

export enum TaskStatus {
    Pending = 'Pending',
    Active = 'Active',
    Completed = 'Completed',
    Failed = 'Failed'
}

export enum TaskPriority {
    Low = 'Low',
    Normal = 'Normal',
    High = 'High',
    Critical = 'Critical'
}

export enum AARCategory {
    Observation = 'observation',
    Sustain = 'sustain',
    Improve = 'improve',
    ActionItem = 'action_item'
}

export enum LogisticsCategory {
    Ammo = 'ammo',
    Medical = 'medical',
    Transport = 'transport',
    Fuel = 'fuel',
    General = 'general'
}

export enum LogisticsStatus {
    Needed = 'Needed',
    Partial = 'Partial',
    Fulfilled = 'Fulfilled'
}

export enum OperationType {
    PvP = 'PvP',
    PvE = 'PvE',
    Mixed = 'Mixed',
    NonCombat = 'Non-Combat',
    Training = 'Training',
    Social = 'Social'
}

// Caution levels (formerly bounty "actions"). Reframed from kill-on-sight
// bounties to defensive caution advisories to align with CIG's Terms of Service.
// The enum identifier and DB type (warrant_action) are kept stable; only the
// values changed.
export enum WarrantAction {
    Caution = 'Caution',
    HighCaution = 'High Caution',
    ExtremeCaution = 'Extreme Caution'
}

export enum WarrantStatus {
    Active = 'Active',
    Claimed = 'Claimed',
    Cancelled = 'Cancelled',
    Standing = 'Standing'
}

export enum IntelSubjectType {
    Person = 'Person',
    Organization = 'Organization'
}

export enum IntelThreatLevel {
    None = 'None',
    Low = 'Low',
    Medium = 'Medium',
    High = 'High',
    Critical = 'Critical'
}

export enum ApplicationStatus {
    Applied = 'Applied',
    Screening = 'Screening',
    Interviewing = 'Interviewing',
    OnHold = 'On Hold',
    Offered = 'Offered',
    Rejected = 'Rejected',
    Accepted = 'Accepted',
    Hired = 'Hired',
    Withdrawn = 'Withdrawn'
}

export enum JobPostingStatus {
    Draft = 'Draft',
    Open = 'Open',
    Closed = 'Closed',
    Filled = 'Filled'
}

export enum TransferRequestStatus {
    Pending = 'Pending',
    Approved = 'Approved',
    Denied = 'Denied',
    Cancelled = 'Cancelled'
}

export enum ConductRecordType {
    Commendation = 'Commendation',
    Observation = 'Observation',
    Counseling = 'Counseling',
    Warning = 'Warning',
    Infraction = 'Infraction'
}

export enum LocationType {
    System = 'System',
    Planet = 'Planet',
    Moon = 'Moon',
    Station = 'Station',
    Facility = 'Facility'
}

// Fleet Manager
export enum ShipStatus { Active = 'Active', Stored = 'Stored', Damaged = 'Damaged', Lent = 'Lent', Sold = 'Sold' }
export enum FleetGroupType { Division = 'Division', Squadron = 'Squadron', Wing = 'Wing', Taskforce = 'Taskforce', Custom = 'Custom' }

// Operations RSVP
export enum RSVPStatus { Pending = 'Pending', Accepted = 'Accepted', Declined = 'Declined', Tentative = 'Tentative' }

// Alliance System
export enum AllianceStatus { Pending = 'Pending', Active = 'Active', Dissolved = 'Dissolved' }
export enum AllianceType { Alliance = 'Alliance', Rivalry = 'Rivalry', Neutral = 'Neutral' }

// Government System
export enum GovernmentType {
    MilitaryJunta = 'military_junta',
    CorporateBoard = 'corporate_board',
    DemocraticRepublic = 'democratic_republic',
    ConstitutionalMonarchy = 'constitutional_monarchy',
    Westminster = 'westminster',
    Technocracy = 'technocracy',
    PirateCode = 'pirate_code',
    // The founding list's shapes (lib/governmentTemplates.ts). The v15 words above stay: an existing government keeps
    // its type and its label.
    SingleLeader = 'single_leader',
    CouncilElected = 'council_elected',
    CouncilAppointed = 'council_appointed',
    TwoChamber = 'two_chamber',
    DirectDemocracy = 'direct_democracy',
    Meritocratic = 'meritocratic',
    Constitutional = 'constitutional',
    Custom = 'custom'
}

export enum GovernmentBranchType {
    Executive = 'Executive',
    Legislative = 'Legislative',
    Judicial = 'Judicial',
    Custom = 'Custom'
}

export enum PositionFillMethod {
    Appointed = 'Appointed',
    Elected = 'Elected',
    Hereditary = 'Hereditary',
    Merit = 'Merit'
}

export enum ElectionType {
    SimpleMajority = 'SimpleMajority',
    Preferential = 'Preferential',
    ProportionalRepresentation = 'ProportionalRepresentation',
    Approval = 'Approval',
    Plurality = 'Plurality'
}

export enum ElectionStatus {
    Draft = 'Draft',
    Candidacy = 'Candidacy',
    Voting = 'Voting',
    Concluded = 'Concluded',
    Cancelled = 'Cancelled',
    Runoff = 'Runoff',
    // The clock closes the polls into Counting, the count lands in Counted (awaiting a named
    // certification — Concluded is certified and seated) or Void (seats nobody, carries a reason).
    Counting = 'Counting',
    Counted = 'Counted',
    Void = 'Void'
}

/** What the count found. 'elected' waits for certification; the rest are Void or a runoff. */
export type ElectionCountOutcome = 'elected' | 'runoff' | 'no_quorum' | 'no_votes' | 'inconclusive' | 'tie';

/** Why the clock stopped short on an election (a person clears it). */
export type ElectionFlagReason = 'missed' | 'too_few_candidates' | 'electorate_unknown' | 'count_failed' | 'runoff_unscheduled';

export enum LegislationStatus {
    Draft = 'Draft',
    Proposed = 'Proposed',
    Debate = 'Debate',
    Voting = 'Voting',
    Passed = 'Passed',
    Failed = 'Failed',
    Vetoed = 'Vetoed',
    Repealed = 'Repealed',
    Amended = 'Amended'
}

export enum MotionStatus {
    Open = 'Open',
    Voting = 'Voting',
    Passed = 'Passed',
    Failed = 'Failed',
    Cancelled = 'Cancelled',
    Withdrawn = 'Withdrawn'
}

export type ServiceType = string;

export interface Rank {
    id: number;
    name: string;
    iconUrl: string;
    sortOrder: number;
}

export interface OrganizationalUnit {
    id: number;
    name: string;
    parentUnitId?: number;
    sortOrder?: number;
    leaderId?: number;
    logoUrl?: string;
    bannerUrl?: string;
    motto?: string;
    description?: string;
    hasRadioChannel?: boolean;
    linkedChannelId?: string;
    leader?: User;
    // When true, the unit's detail page (roster, feed, operations) is gated
    // to its members + users with the units:view_all permission. The card
    // itself remains visible in the Org Chart with a lock badge so the org
    // structure stays legible. Defaults to false (open) for new and existing
    // units; pre-migration rows return undefined which is treated the same.
    isRestricted?: boolean;
}

/** A member's unit as a member read carries it (User.unit): the id and the name, never the rest of the unit. */
export type MemberUnit = Pick<OrganizationalUnit, 'id' | 'name'>;

export interface Role {
    id: number;
    name: string;
    description?: string;
    permissions?: string[];
    memberCount?: number;
    is_system?: boolean;
}

// --- The roles editor's wire (lib/db/rolesEditor.ts; every action is admin:config:roles) ---

/** A member as the roles editor names them: the display name only — no Discord id, handle or avatar. */
export interface RoleEditorMember {
    id: number;
    label: string;
}

/** One row of the permission catalogue. */
export interface RoleEditorPermission {
    id: number;
    name: string;
    description: string | null;
    category: string | null;
}

/** The Client role is locked; no other role is. */
export type RoleLock = 'client' | null;

/** admin:get_role_details. `holders` is empty for the Client role — a count only. */
export interface RoleDetails {
    role: { id: number; organization_id: string; name: string; description: string | null; is_system: boolean; permissions: string[] };
    allPermissions: RoleEditorPermission[];
    clientRoleId: number | null;
    /** Live members on the role. */
    holderCount: number;
    holders: RoleEditorMember[];
    moreHolders: number;
    /** Echo it back on the save: a role that changed since this read refuses as STALE_PREVIEW. */
    baseVersion: string;
    lock: RoleLock;
}

/** admin:get_roles_overview — the set list, plus the held-by-nobody / by-one-person report. */
export interface RolesOverview {
    catalogueSize: number;
    roles: Array<{ id: number; name: string; description: string | null; isSystem: boolean; lock: RoleLock; grantCount: number; holderCount: number }>;
    unheld: string[];
    soleHeld: Array<{ permission: string; holder: RoleEditorMember }>;
}

/** A capability a save flips for the role's holders (through the implication ladder, not the rows). */
export interface RolePermissionEffect {
    permission: string;
    description: string | null;
    direction: 'gain' | 'lose';
    affectedCount: number;
    /** Only on a loss: who still holds it org-wide after the save, and through which role. */
    remainingAfter?: { count: number; sample: Array<RoleEditorMember & { via: { kind: 'role'; roleName: string } }> };
}

/** admin:preview_role_permissions — read-only; the save recomputes every part of it. */
export interface RolePermissionsPreview {
    roleId: number;
    baseVersion: string;
    grants: { added: RoleEditorPermission[]; removed: RoleEditorPermission[] };
    effects: RolePermissionEffect[];
    /** A grant the save removes whose capability the role keeps through a higher rung. */
    impliedNoChange: Array<{ permission: string; by: string }>;
    affected: { count: number; members: RoleEditorMember[]; more: number };
    zeroHolder: { refused: boolean; permissions: Array<{ name: string; description: string | null }> };
    escalation: { refused: boolean; reason: 'not_held' | 'tier' | null; permissions: string[] };
    tierChange: { from: UserRole; to: UserRole } | null;
}

/** admin:test_role_change — one member against the proposed set. */
export interface RoleChangeTest {
    target: RoleEditorMember & { roleName: string; onRole: boolean };
    results: Array<{
        permission: string;
        description: string | null;
        before: boolean;
        after: boolean;
        /** How they hold it (after the save when they do, else before): a grant, or a higher rung. */
        source: 'role' | 'implied' | null;
        impliedBy: string | null;
        /**
         * Only while `officeLine` is 'on'); each office that gives the member this permission now, directly or by a rung,
         * through a live seat, and until when (that seat's term end. `before` and `after` stay the ROLE's answer; this is what
         * an office still gives whatever the role says ("granted by office X until").
         */
        offices?: Array<{ id: number; name: string; until: string | null }>;
    }>;
    more: number;
    /**
     * Whether the office line was read. 'off': offices grant this member nothing now (the org's switch or Government is off,
     * nothing is released, or the member has no role); 'on': each row carries its `offices`; 'unavailable': the offices could
     * not be read, so the role's answer stands alone and the screen says it could not tell.
     */
    officeLine: 'on' | 'off' | 'unavailable';
}

/** admin:update_role_permissions. `baseVersion` is the role's new version, for the next save. */
export interface RolePermissionsSaveResult {
    affectedCount: number;
    baseVersion: string;
}

export interface PersonnelPosition {
    id: number;
    name: string;
    description?: string;
    icon?: string;
    department?: string;
    updatedAt?: string;
}

export interface SecurityClearance {
    id: number;
    level: number;
    name: string;
    description?: string;
}

export interface LimitingMarker {
    id: number;
    name: string;
    code: string;
    description?: string;
    syncRestricted?: boolean;
}

export interface SpecializationTag {
    id: number;
    name: string;
    description?: string;
    icon?: string;
    imageUrl?: string;
}

export interface Certification {
    id: number;
    name: string;
    description?: string;
    icon?: string;
    imageUrl?: string;
    awardedAt?: string;
    awardedBy?: User;
    /** The refresh interval in months and when it was set (lib/certCurrency.ts). Both or neither. */
    refreshMonths?: number | null;
    refreshSetAt?: string | null;
    /** On a member's holding, past its refresh interval: it reads "Needs review" (the member keeps it). */
    needsReview?: true;
}

export interface Commendation {
    id: number;
    name: string;
    description?: string;
    icon?: string;
    imageUrl?: string;
    /** False is THIS OP ONLY, which a catalogue picker leaves out. Never its value: see lib/db.ts' catalogue read. */
    catalogued?: boolean;
    awardedAt?: string;
    awardedBy?: User;
    reason?: string;
}

export interface ConductRecord {
    id: number;
    type: ConductRecordType;
    reason: string;
    enteredBy: User;
    createdAt: string;
}

export interface User {
    id: number;
    discordId: string;
    /** Effective display name — `displayName` if the user has set one, otherwise the Discord-sourced name. Use this everywhere. */
    name: string;
    /** User-set override. `null` or `undefined` = no override (app falls back to Discord name). Exposed so admin/profile UIs can tell whether a custom name is active. */
    displayName?: string | null;
    /** Raw Discord-sourced name (global_name or guild nick). Surfaced so admin views / the Profile page can show "what Discord says" when a custom name is set. */
    discordName?: string;
    avatarUrl: string;
    rsiHandle: string;
    role: UserRole;
    roleId: number;
    rank?: Rank;
    /**
     * The member's unit: its id and name, all any member read carries (lib/db/users.ts MEMBER_UNIT_EMBED) and all any reader
     * of a member uses. Read anything more from the unit itself (the `units` list, the unit's page).
     */
    unit?: MemberUnit;
    /** The first position held (`positions` is the whole list; one-position surfaces such as the chip read this). */
    position?: PersonnelPosition;
    /** Every position the member holds (their open holdings), in the order taken up. Most hold none. */
    positions?: PersonnelPosition[];
    /**
     * A Client's standing with the org. The wire carries it for a Client subject, and for the
     * member themselves; a member subject viewed by anyone else arrives WITHOUT it
     * (lib/db/userFilters.ts). Absent renders nothing, never 0.
     */
    reputation?: number;
    isDuty: boolean;
    /** Admin-toggled visual flag — only meaningful when role === Client. */
    isAffiliate?: boolean;
    /** Admin-toggled visual flag — only meaningful when role === Client. */
    isVip?: boolean;
    permissions: string[];
    /**
     * The permissions this member holds ONLY through a live office seat (the resolved set minus the role's grants), set by
     * the server's acting-user read (lib/db/officeGrants.ts resolveActingUser) and carried on the member's OWN record alone
     * (lib/db/userFilters.ts), never on anyone else's. Absent = not resolved (role grants only). The rules that stay on ROLE
     * grants read `roleGrantsOf` (lib/officeGrants.ts): the notice audience, EAM receipt.
     */
    officePermissions?: string[];
    /**
     * The earliest instant a seat that gives one of `officePermissions` ends by its term (ISO), or null. Same carrier as
     * `officePermissions` (the member's own record alone).
     */
    officeGrantsUntil?: string | null;
    createdAt: string;
    adminNotes?: string;
    personnelNotes?: string;
    /**
     * The reader's projection of each staff note above that holds a link, beside the note (which is then the text as the
     * reader's editor round-trips it). Only with a note the reader may read; a screen draws these, never a parse.
     */
    staffNoteLinks?: StaffNoteLinks;
    /** The links could not all be read; every link in `staffNoteLinks` is then withheld. */
    staffNoteLinksUnavailable?: true;
    clearanceLevel?: SecurityClearance;
    /**
     * When the clearance was last granted or renewed by a vetting case (NULL: a v15 grant). Server-side input to the 12-month
     * lapse only (lib/db/clearanceLapse.ts); never on a roster or user_detail row (not roster-safe).
     */
    clearanceReviewedAt?: string | null;
    limitingMarkers?: LimitingMarker[];
    specializations?: SpecializationTag[];
    certifications?: Certification[];
    commendations?: Commendation[];
    conductRecord?: ConductRecord[];
    rsiHandlePending?: string;
    rsiVerificationCode?: string;
    jobTitle?: string;
    voiceChannelName?: string;
    /**
     * Session-revocation watermark (ISO timestamp). Any session token issued
     * before this is rejected at the dispatcher, forcing a re-login. Set by an
     * admin force-logout (`admin:revoke_user_sessions`) or on soft-delete/removal.
     * Server-resolved for the authenticated caller; `null`/`undefined` = nothing revoked.
     */
    tokensValidFrom?: string | null;
    /**
     * When the member's departure was recorded (ISO), else null. A departed member sits on the Client role but is not a
     * client: they leave the Clients register and every client count. Roster-safe (the date only; who recorded it and
     * why stay on the server).
     */
    departedAt?: string | null;
    /** IANA timezone, e.g. "Europe/London". `null`/`undefined` = use the browser's detected zone. */
    timezone?: string | null;
    /** Date format preset key. `null`/`undefined` = `compact_12h` ("01 Apr 26 10:00 AM"). */
    dateFormat?: 'compact_12h' | 'iso_24h' | 'us_12h' | null;
    /**
     * The member home's arrangement (lib/homeLayout.ts), SELF ONLY: the mapper reads it off
     * the row, and the roster projection (lib/db/userFilters.ts) drops it for everyone but the
     * member themselves. `null` / absent = the default arrangement.
     */
    homeLayout?: HomeLayout | null;
    /**
     * The member's callsign (member_profiles.callsign, via the roster's profile embed). Shown with the
     * name wherever it is set; it has no hide switch. `null` / absent = none.
     */
    callsign?: string | null;
    /**
     * The last day of the member's away spell running today ('YYYY-MM-DD'), for anyone who may see this
     * row. Never the start, never a reason. Absent = not away (or not read).
     */
    awayUntil?: string | null;
    organization_id?: string;
    organizationId?: string; // For consistency if used elsewhere
    auth_user_id?: string;
    probationStart?: string;
    probationEnd?: string;
    /** Admin override for tenure start. When set, replaces createdAt for "member since" / tenure displays. Null = use createdAt. */
    tenureStartDate?: string | null;
}

/** A single HR or Government position assignment in a user's career timeline. Source: user_position_history_unified view. */
export interface PositionHistoryEntry {
    kind: 'hr' | 'government';
    id: number;
    organizationId: string;
    userId: number;
    /** Null for an HR holding whose position was deleted (028 unlinks it; the name is the snapshot). */
    positionId: number | null;
    positionName: string;
    positionDescription?: string;
    positionIcon?: string;
    startedAt: string;
    endedAt?: string | null;
    endReason?: string | null;
}

// --- Personnel core: the record, the offered profile, the chip --- The vocabularies (event kinds, fields,
// sources, system actors, clearable fields) live in lib/memberProfile.ts beside the rules that use them;
// 012's CHECKs equal them.

/** One section of the record: its data, or that it could not be read. */
export type RecordRead<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/**
 * An owed clearance grant on the member's record: the level their granted vetting owes (null: it could not be found), whether
 * they hold it as it reads, and whether the grant clamp lets this viewer set it. Never the vetting's reasons.
 */
export interface RecordOwedClearance { level: { id: number; name: string } | null; held: boolean; mayGrant: boolean }

/** Who owns a record section, as its microlabel says. */
export type RecordOwner = 'personnel' | 'people' | 'academy' | 'operations' | 'clients';

/**
 * Everything a member chip may show (lib/memberChip.ts toChipData builds it literally). No
 * reputation, tier, permissions, notes, clearance, conduct, presence or Discord id, ever.
 */
export interface MemberChipData {
    id: number;
    name: string;
    avatarUrl?: string | null;
    callsign?: string | null;
    rank?: { name: string; iconUrl?: string | null } | null;
    unit?: { id: number; name: string } | null;
    position?: { name: string } | null;
    /** tenureStartDate ?? createdAt — shown as tenure, never ranked. */
    tenureSince?: string | null;
    /** The last day of the away spell running today ('YYYY-MM-DD'); absent when not away. */
    awayUntil?: string | null;
}

/** One day of the usual week: 0 none, 1 usually, 2 sometimes. */
export type WeekDayState = 0 | 1 | 2;

/**
 * The profile as a viewer other than the member reads it (lib/memberProfile.ts projectProfile). A key
 * is absent when the field is hidden OR empty — the two are identical bytes. `utcOffset` is a label
 * ("UTC+1"); the member's IANA zone never ships.
 */
export interface MemberProfileView {
    callsign?: string;
    intro?: string;
    week?: { days: WeekDayState[]; note?: string };
    utcOffset?: string;
    /** The languages the member offers, in their order. */
    languages?: string[];
    craft?: string;
}

/**
 * The member's own profile: the view keys are exactly what others see; beside them the switches,
 * whether the member has a readable app timezone, and the stored values.
 */
export interface OwnMemberProfile extends MemberProfileView {
    introShown: boolean;
    weekShown: boolean;
    tzShown: boolean;
    languagesShown: boolean;
    craftShown: boolean;
    hasTimezone: boolean;
    raw: { intro: string | null; weekDays: number | null; weekNote: string | null; languages: string[]; craft: string | null };
}

/** personnel:update_profile — a PATCH: only the keys sent are written; `null` clears a field. */
export type MemberProfilePatch = Partial<{
    callsign: string | null;
    intro: string | null;
    introShown: boolean;
    weekDays: number | null;
    weekNote: string | null;
    weekShown: boolean;
    tzShown: boolean;
    /** The whole list (an empty list or null clears it); each entry trimmed, 1 to 32, at most 8, each once. */
    languages: string[] | null;
    languagesShown: boolean;
    craft: string | null;
    craftShown: boolean;
}>;

/** The member's own away spell, as their own record carries it (a future one included). */
export interface OwnAway {
    startsOn: string;
    endsOn: string;
}

/** personnel:clear_profile_field — the fields an officer may clear: 'callsign' | 'intro' | 'week_note'. */
export type { ProfileClearField } from './lib/memberProfile.js';

/**
 * One line of the record's change history: who changed the member's rank, unit, position or a
 * profile / record field, from what to what, or a withdrawn commendation (its name as
 * `fromLabel`). Labels are snapshots.
 */
export interface RecordEvent {
    id: string;
    kind: RecordEventKind;
    seat?: RecordEventSeat;
    /** On a `profile` event only: the field that changed, never the words removed. */
    field?: RecordEventField;
    fromLabel: string | null;
    toLabel: string | null;
    /** The person who made the change, as a chip; null when a system actor made it or they are gone. */
    by: MemberChipData | null;
    bySystem?: RecordEventSystemActor;
    at: string;
    /** On a `rank` event made through the member's file: why, 1 to 500 characters. */
    reason?: string;
}

/** The record's subject: the chip data plus what the header shows. */
export interface RecordSubject extends MemberChipData {
    rsiHandle: string;
    positions: { id: number; name: string }[];
    memberSince: string;
    probationEnd: string | null;
    isSelf: boolean;
}

/**
 * One operation on a member's record: one they took part in, dated by when it ran. `classified`: a classified operation
 * (lib/operations/classified.ts), its name drawn out of a report's picture.
 */
export interface RecordOperationRow { id: string; name: string; status: OperationStatus; at: string; role: string | null; classified?: true }
/** One request on a member's record: a completed one they responded to, dated by when it closed. */
export interface RecordRequestRow { id: string; serviceType: string; status: ServiceRequestStatus; at: string }
/** The two history lists the record pages from the server (`personnel_history_page`). */
export type RecordHistorySection = 'operations' | 'requests';
/** Where a history list continues: the last row's `at` exactly as the server sent it, and its id. */
export interface RecordCursor { before: string; beforeId: string }
/** One page strictly older than the cursor. `next` null = nothing older (known, never guessed). */
export interface RecordHistoryPage<T> { rows: T[]; next: RecordCursor | null }

/**
 * The member's open onboarding track on their record, for the member and the track's own sponsor only. The org's
 * checklist with this track's ticks; `endsAt` only for a viewer who reads probation, else null; `mayTick` for the sponsor
 * (the member never ticks their own).
 */
export interface RecordOnboarding {
    trackId: string;
    started: boolean;
    endsAt: string | null;
    sponsorUserId: number | null;
    checklist: { id: string; label: string }[];
    tickedItemIds: string[];
    mayTick: boolean;
    /** The sponsor's own word for the review: present only for the track's sponsor (null: none written), never for the member. */
    sponsorWord?: OnboardingSponsorWord | null;
}

/** The sponsor's word on an onboarding review: the text and when it was last written, signed by the sponsor. */
export interface OnboardingSponsorWord { text: string; at: string }

/**
 * The `personnel_record` subset (lib/db/memberRecord.ts getPersonnelRecord): the one file, the same
 * bytes for the member, a lead and HR, with each section gated on the server. An optional key is
 * ABSENT when the viewer may not read it (conduct, clearance) or the module is off (operations).
 */
export interface PersonnelRecord {
    subject: RecordSubject;
    /**
     * The member's own reputation, the sum of their awards' stamped values. On their OWN record alone: another viewer's
     * payload has no such key, whoever they are. null means the read FAILED: drawn Unavailable, never 0.
     */
    memberReputation?: number | null;
    profile: MemberProfileView | OwnMemberProfile | null;
    /**
     * Set only when the profile read FAILED (then `profile` is null): the record draws "Couldn't load
     * this section." there. Absent when the member simply offered nothing — never the same bytes.
     */
    profileUnavailable?: true;
    counts: {
        requests: RecordRead<number>;
        operations?: RecordRead<number>;
        certifications: number;
        commendations: number;
    };
    events: RecordRead<RecordEvent[]>;
    eventsMeta: ListMeta | null;
    /**
     * The day the org's history began (the `created_at` of its 16.0 personnel
     * `records_and_profiles` release notice). Null ⇒ the history's honesty line is omitted.
     */
    historySince: string | null;
    positions: RecordRead<PositionHistoryEntry[]>;
    operations?: RecordRead<RecordOperationRow[]>;
    /**
     * With `operations` ok: where its next page starts; null = the list is complete. Absent with the
     * section. A client reads an absent key as "not known complete", never as complete.
     */
    operationsNext?: RecordCursor | null;
    /** Rows only for the member themselves or a request-board reader; `null` data = the count alone. */
    requests: RecordRead<RecordRequestRow[] | null>;
    /** With request ROWS only (never for a count-only viewer): the next page, or null when complete. */
    requestsNext?: RecordCursor | null;
    /** The member's own personnel notes: on their OWN record only, absent when empty. Admin notes never ride this payload. */
    personnelNotes?: string;
    /** With `personnelNotes` holding a link, its projection for the member (`personnelNotes` alone). */
    staffNoteLinks?: StaffNoteLinks;
    /** Those links could not all be read; every one is then withheld. */
    staffNoteLinksUnavailable?: true;
    /**
     * On the member's OWN record only: their open spell (running or ahead), null for none, absent when it could not be
     * read. Anyone else reads `subject.awayUntil` and nothing more.
     */
    away?: OwnAway | null;
    /**
     * The open onboarding track (RecordOnboarding), for the member and its sponsor only. Absent for anyone else, while
     * People Ops is off, and when there is none; unavailable when it could not be read.
     */
    onboarding?: RecordRead<RecordOnboarding>;
    /**
     * Whether the member holds an open onboarding track, for a viewer holding hr:manager on another member's record while
     * People Ops is on (the Manage tab's Start onboarding). Absent otherwise, and when it could not be read.
     */
    onboardingOpen?: boolean;
    /**
     * An owed clearance grant (`clearance_grant`), for a viewer holding admin:user:manage_clearance on another member's
     * record while one is owed: the Clearance block's Set (admin:write_owed_clearance). Absent otherwise; unavailable when it
     * could not be read.
     */
    owedClearance?: RecordRead<RecordOwedClearance>;
    /**
     * `byFormer`: who awarded it has since deleted their account. The claim keeps its force and reads "assessed by a
     * former member" with the date, never their label.
     */
    certifications: { id: number; name: string; icon?: string; imageUrl?: string; awardedAt: string; awardedBy: MemberChipData | null; byFormer?: true; needsReview?: true }[];
    commendations: { id: number; name: string; icon?: string; imageUrl?: string; citation: string; awardedAt: string; awardedBy: MemberChipData | null; byFormer?: true }[];
    specialisations: SpecializationTag[];
    /**
     * `level` / `name` are null when the member holds no current level: the section then rides only
     * for the member or a clearance officer, and only to carry their markers or clearance history.
     * `historyUnavailable` is set (and `history` absent) only when the viewer may read the history
     * and the read FAILED: the history slot then says "Couldn't load this section.". In the
     * no-level case it alone keeps the section, so a failed read never looks like "never held one".
     */
    clearance?: {
        level: number | null;
        name: string | null;
        markers?: LimitingMarker[];
        history?: ClearanceHistoryEntry[];
        historyUnavailable?: true;
    };
    /**
     * conduct_records.id is an integer. `judgment` names the judgment that entered it, `disputed` the case that disputes it,
     * each only where the viewer may read that case.
     */
    conduct?: {
        id: number; type: ConductRecordType; reason: string; createdAt: string; enteredBy: MemberChipData | null;
        judgment?: { id: string; ref: string };
        /** `state` is that case's (the record says "Disputed" while it is heard, `hearing`). */
        disputed?: { caseId: string; ref: string; state: string };
        /** The judgment of that Dispute, where it kept the entry ("Upheld by judgment 2026-04"). */
        upheld?: { id: string; ref: string };
        /** Your own record only: the entry is yours to Dispute until then (a People Ops finding upheld inside 14 days). */
        disputeClosesAt?: string;
    }[];
    /** The conduct entries' court links could not be read (the entries stand; their links are not known). */
    conductLinksUnavailable?: true;
}

/**
 * One change for lib/db/personnelChanges.ts recordChange: one member_record_events row and its notice,
 * or a withdrawn commendation (its name as `fromLabel`).
 * `unitMove` carries the two unit ids a unit change notifies the leads of.
 */
export interface PersonnelChange {
    organizationId: string;
    userId: number;
    kind: RecordEventKind;
    seat?: RecordEventSeat;
    field?: RecordEventField;
    fromLabel: string | null;
    toLabel: string | null;
    actorUserId: number | null;
    actorSystem?: RecordEventSystemActor;
    source: RecordEventSource;
    unitMove?: { fromUnitId: number | null; toUnitId: number | null };
    /**
     * The rank / seat ids a rank or position change moved between, when the writer has them (null =
     * none). "Unchanged" is judged on these, never on the labels: two ranks may share a name, and a
     * failed name read leaves both labels null. Labels decide only when neither id is given. Not
     * stored: the row keeps the labels (snapshots).
     */
    fromId?: number | null;
    toId?: number | null;
    /** A `rank` change's reason: written on the line when given; any other kind carries none. */
    reason?: string | null;
}

export interface Announcement {
    id: string;
    title: string;
    body: string;
    author: string;
    type: AnnouncementType;
    audience: string[];
    publishDate: string;
    expiryDate?: string;
}

// Persistent Notification Center: a durable, per-recipient inbox row. Carries
// only a NON-SENSITIVE summary + deep-link — never clearance-gated content
// (clicking deep-links to the permission-gated view, which re-checks access).
// organizationId/user_id live on the DB row but are NOT surfaced to the client.
/** Who resolved an owed action: a member, named at read time, or the system with a reason. */
export type NotificationResolvedBy =
    | { by: 'user'; userId: number; name: string }
    | { by: 'system'; reason: string };

export interface PersistentNotification {
    id: number;
    type: string;
    title: string;
    body: string;
    link: string | null;
    metadata: Record<string, unknown>;
    readAt: string | null;
    createdAt: string;
    /** The spine (lib/notificationSpine.ts): a task is not a message. */
    kind: 'fyi' | 'action';
    category: 'emergency' | 'work' | 'about_me' | 'ops_duty' | 'org_business' | 'trade';
    /** The subject an action is about; null on a legacy row or a personal fyi. */
    source: string | null;
    sourceId: string | null;
    resolvedAt: string | null;
    resolvedBy: NotificationResolvedBy | null;
    /** Broadcasts' three senders ride the same spine; null for a module notice. */
    voice: 'org' | 'platform' | 'build' | null;
    /** How many people were told (group actions only) — the "9 managers can do this" line. */
    recipients: number | null;
}

export enum AnnouncementType {
    Information = 'Information',
    Warning = 'Warning',
    Danger = 'Danger'
}

/**
 * The four doors a request arrives through. Stored on the record; the only difference
 * between them is this word.
 */
export type RequestDoor = 'public_page' | 'directory' | 'client_home' | 'logged_by_member';

/** Nobody was on duty (`no_units`) or the org does not run shifts (`duty_off`). */
export type QueuedReason = 'no_units' | 'duty_off';

/**
 * The client's history with THIS org, counted by the server over every request the org holds
 * for them (never the newest-200 window). Board viewers only; absent for the owner.
 */
export interface ClientHistory {
    /** Every request this client has filed with the org, this one included. */
    requests: number;
    /** Those that reached a completed close (COMPLETED_STATUSES). */
    completed: number;
    /** The mean of the ratings the client gave, one decimal, or null when they have rated nothing. */
    ratedYou: number | null;
    /** A close of ANOTHER request of theirs exists — the band is not NEW (lib/reputation reputationBand). */
    hasHistory: boolean;
}

export interface ServiceRequest {
    id: string;
    clientId?: number;
    client?: User;
    unregisteredClientRsiHandle?: string;
    serviceType: string;
    location: string;
    description: string;
    status: ServiceRequestStatus;
    urgency: UrgencyLevel;
    threatLevel: ThreatLevel;
    leadResponderId?: number;
    leadResponder?: User;
    createdAt: string;
    updatedAt: string;
    uecEarned?: number;
    medigelConsumed?: number;
    clientRating?: number;
    clientFeedback?: string;
    rated: boolean;
    partyInfo?: string;
    secondaryClientHandles?: string[];
    assignedMembers: User[];
    assignedMemberIds: number[];
    /**
     * The responders tasked with an element (a solo or a crew) and its callsign at the tasking. Board viewers only, never a
     * Client by the Client ROLE ID (lib/db.ts projectRequestForViewer); absent when no responder came with one.
     */
    responderElements?: Array<{ userId: number; elementId: string; callsign: string | null }>;
    /** Null on rows older than the third v16 migration. */
    door?: RequestDoor | null;
    /** Set at filing when nobody could answer; cleared by triage or acceptance. */
    queuedReason?: QueuedReason | null;
    /** A stand-down always carries a reason, and the client reads it. */
    stoodDownReason?: string | null;
    /** Attached to an operation, never promoted into one. */
    operationId?: string | null;
    triagedAt?: string | null;
    /** The pickup clock stops here; it started at `createdAt`. First acceptance only. */
    acceptedAt?: string | null;
    closedAt?: string | null;
    /** The one rating ask, dismissed for good on this request. */
    ratingDismissedAt?: string | null;
    /** The server's count over the org's whole history; board viewers only, absent for the client. */
    clientHistory?: ClientHistory;
    /**
     * The viewer's threat word for the client (lib/db/requestCaution.ts), on the window and the detail. Only for an
     * `intel:view` holder with Intelligence on, never the requester or a Client; absent when there is nothing to show.
     */
    assessment?: RequestAssessment;
    /** The request rail's caution check, on the detail only, under the same gate as `assessment`. */
    riskVerdict?: RequestRiskVerdict;
    /**
     * A close of ANOTHER request of this client exists, exactly, or null when it could not be told. Board viewers only, a
     * registered client only, never on the requester's own row.
     */
    clientHasHistory?: boolean | null;
    /**
     * A completed job's fee on the treasury desk, on the detail read only, to a finance:view holder of this org who is not its
     * client, while Finances is on; booked, written off on the desk, not booked with no service fee account chosen, not booked
     * with the chosen one archived, not booked, or `unknown` when the read failed. Absent otherwise.
     */
    feeOnDesk?: 'booked' | 'written_off' | 'no_account' | 'account_unusable' | 'not_booked' | 'unknown';
    /**
     * Filed by a client marked as flying with a partner while our partner priority to it was in force, and that grant still
     * in force now ("Partner · priority": the queue chips it and draws it first while it is open). Only for a
     * request:dispatch viewer off the Client ROLE ID; absent otherwise. The partner itself never rides.
     */
    partnerPriority?: true;
    /**
     * The caution card's partner line, on the detail only, under `riskVerdict`'s gate with Alliances on: the partner the
     * request was stamped as, or whose code the client's accepted records name; `not_checked` on a failure.
     */
    cautionPartner?: CautionPartner;
}

/** A threat word (lib/intelVocab.ts INTEL_WORDS) as the viewer reads it, or a check that did not run (never a guessed word). */
export type RequestAssessment = 'hostile' | 'caution' | 'watch' | 'unknown' | 'clear' | 'trusted' | 'not_checked';

/** The request rail's verdict: the client's subject as this viewer reads it, or a check that did not run. */
export type RequestRiskVerdict =
    | { readonly state: 'not_checked' }
    | {
        readonly state: 'checked';
        readonly subject: { readonly id: string; readonly kind: 'person' | 'org'; readonly handle: string };
        readonly word: Exclude<RequestAssessment, 'not_checked'>;
        /** Null: withheld from this reader (they do not clear the whole assessment), never "none". */
        readonly confidence: 'unconfirmed' | 'single_source' | 'corroborated' | 'confirmed' | null;
        /** The records on file this reader clears. */
        readonly records: number;
    };

/** One movement or note on a request. What the client's thread may show. */
export interface RequestHistoryEntry {
    status: ServiceRequestStatus;
    updatedAt: string;
    updatedBy?: User;
    note?: string | null;
    clientVisible: boolean;
}

export interface HydratedServiceRequest extends ServiceRequest {
    /** The request's movements and notes, oldest first. Sent once. */
    statusHistory: RequestHistoryEntry[];
}

/**
 * What an instance's reader is told of its series (lib/operations/projection.ts rebuilds it per viewer). Never the payload.
 * `rev`, `made`, `fillStopped` and `draftsHeld` are the staff's alone.
 */
export interface OperationSeriesFacts {
    id: string;
    everyWeeks: 1 | 2 | 4;
    /** 0 Sunday to 6 Saturday, in the series' zone. */
    weekday: number;
    /** HH:MM, in the series' zone. */
    localTime: string;
    timeZone: string;
    occurrences: number;
    stopped: boolean;
    /** The rev an edit compares (409 when it moved). */
    rev?: number;
    made?: number;
    /** The fill stopped: its creator left or lost operations:manage. Editing the series takes it over. */
    fillStopped?: boolean;
    /** Instances that stayed drafts (a refused publish, an id since gone). Null when it could not be read, absent when unasked. */
    draftsHeld?: number | null;
}

export interface HydratedOperation {
    id: string;
    name: string;
    ownerId: number;
    owner: User;
    /** The HOST org (a joint operation is hosted by one org; allies read it). */
    organizationId?: string;
    status: OperationStatus;
    type: OperationType;
    description: string;
    tracksUec: boolean;
    totalUec: number;
    /** Running sum of UEC_COST entries — gross cost, not signed. */
    totalCosts: number;
    /** How payouts are split among participants when calculating estimates. */
    payoutMode: OperationPayoutMode;
    /** 041: what a Concluded operation's split is worked out on (lib/operations/splitBasis.ts), on its detail read only;
     *  the host's, keyed as its roster is, and never on an ally's mirror. */
    splitBasis?: SplitBasisRead;
    /**
     * Set only for a reader the books preset narrows (lib/operations/crewPay.ts): the crew's split as the server worked it
     * out, every other member's figures null and withheld, the reader's own line kept. Present, the screen draws these rows
     * and works nothing out (the detail's `splitBasis` then carries the reader's own hulls only and `per_hull` 0); absent,
     * the reader reads the split as before. Withholds the figures from the screen, not from arithmetic: every split but
     * Custom, the hull allowance included, can be worked out from the same read (the totals, roster times and weights stay,
     * the elements name each hull's owner, the percent and totals give per_hull).
     */
    crewPay?: OperationCrewPay;
    /**
     * Stamped by the database when the op moves INTO Concluded (the commander's close marks it ready to settle)
     * and cleared when it leaves. Null on every op concluded before v16 — they are never settled.
     */
    settleReadyAt?: string | null;
    /** Set once, by the treasury's settlement (`finance:settle_operation`). The op's money is then frozen. */
    settledAt?: string | null;
    settledBy?: number | null;
    createdAt: string;
    updatedAt: string;
    activeStartTime?: string;
    activeEndTime?: string;
    /** 025: each span the operation stood closed between a close and a reopen ({ from, to }, ISO). Never By-time or seat time. */
    closedSpans?: Array<{ from: string; to: string }>;
    scheduledStart?: string;
    scheduledEnd?: string;
    isSpecial: boolean;
    joinCode?: string;
    clearanceLevel: number;
    isTraining: boolean;
    maxParticipants?: number;
    unitId?: number;
    /** The unit's id and name, all the list row carries (lib/db/ops.ts OP_LIST_UNIT_COLS); read anything more from the unit itself. */
    unit?: Pick<OrganizationalUnit, 'id' | 'name'>;
    locationId?: number;
    location?: Location;
    // Secondary locations attached via operation_locations. The primary still
    // travels through `location`; this list excludes it.
    additionalLocations?: Location[];
    // Free-text location strings sourced from the platform_locations search
    // (LocationInput component). Preferred over `location` / `additionalLocations`
    // for new ops; legacy ops fall back to the joined org-locations rows.
    locationText?: string;
    additionalLocationTexts?: string[];
    discordEventId?: string;
    // Channel + message IDs for the optional embed announcement (separate from
    // the Guild Scheduled Event above). Channel ID is set on create when the
    // wizard's "Post Announcement Embed" toggle is on; message ID is back-filled
    // by the server after the embed posts and is used to edit the embed in
    // place when the operation is updated (preserving Discord-side reactions).
    discordAnnouncementChannelId?: string;
    /** Opt-in: post a 'starting soon' embed to Discord shortly before the start.
     *  Defaults false — it is the org's consent to publish this op to a channel. */
    discordStartNotice?: boolean;
    discordAnnouncementMessageId?: string;
    // ID of the operation_template this op was instantiated from, if any.
    templateId?: number;
    limitingMarkers: LimitingMarker[];
    participants: {
        userId: number;
        user: User;
        timeJoined: string;
        timeLeft?: string;
        isReady: boolean;
        roleRequested?: string;
        shipUtilized?: string;
        attendanceStatus?: string;
        rsvpStatus?: string;
        shipId?: number;
        userShipId?: number;
        liveStatus?: OperationLiveStatus;
        /** Custom payout share — used only when operation.payoutMode === 'custom'. */
        payoutSharePercent?: number;
        /** Set when this participant has been settled. Read-only once op concluded. */
        payoutPaidAt?: string;
        payoutPaidBy?: number;
        /** A member of another org than the viewer's, as their label (`userId` is then a guest key). */
        guest?: OperationGuest;
    }[];
    log: OperationLogEntry[];
    /**
     * The log is the detail's alone (operation:get_details): the list row and the realtime by-id row never carry it. Set on the
     * page's operation while no detail has been read (mergeOperationDetail), so a reader of the log says it is unavailable
     * rather than drawing an empty one.
     */
    logUnavailable?: true;
    // Joint operations
    isJoint: boolean;
    alliedOrgs?: OperationAlliedOrg[];
    /** The partners asked to it, with the people each sends (the operation's own page). Null: could not be read. */
    fromPartners?: import('./lib/link/types.js').LinkOpGuest[] | null;
    // SMEAC planning fields
    situation?: string;
    roe?: string;
    /** Staff and deputies only: the server removes it for everyone else. */
    commanderNotes?: string;
    commsPlan: CommsPlanEntry[];
    liveStatus?: OperationLiveStatus;
    /** Stamped at close. */
    debriefLocksAt?: string | null;
    /** The board row's seat count (list reads); null when the seats could not be read. */
    seatSummary?: OperationSeatSummary | null;
    /**
     * The elements and seats could not be read. `shipSlots` is then empty and means nothing: the seat
     * board says it could not load them, never "no seats" or every seat open.
     */
    seatsUnavailable?: boolean;
    /** What the server decided about the viewer (list and detail reads). */
    viewer?: OperationViewerFlags;
    /** The series this operation is an instance of, as this viewer may read it. Absent for any other, and from a stub, an invite and a mirror. */
    series?: OperationSeriesFacts;
    /** Which instance ("3 of 8"). 1 is the operation the series started from. */
    seriesSeq?: number;
    /** Set once its brief was edited by hand: a series edit no longer reaches it. */
    seriesDetachedAt?: string | null;
    /**
     * The rework (detail reads): the roster's "in" and the Maybe / Can't answers (021). Absent with
     * `intentsUnavailable` when the answers could not be read: never "0 maybe" for "could not tell".
     */
    intents?: OperationIntentSummary;
    intentsUnavailable?: boolean;
    /**
     * The rework (list and detail reads): the viewer's own answer — 'in' when on the roster, else their stored
     * Maybe / Can't, else null (no answer). Absent when it could not be read (and they are off the roster).
     */
    myIntent?: 'in' | 'maybe' | 'cant' | null;
    /** The RUN deputies (detail reads). */
    runDeputies?: OperationRunDeputy[];
    /**
     * The deputies could not be read. `runDeputies` is then empty and means nothing: the header, OP COMMAND
     * and Administer say they could not load them, never "no deputies".
     */
    runDeputiesUnavailable?: boolean;
    /** The debrief (detail reads of a Concluded operation). */
    debrief?: OperationDebrief;
    /** Set ONLY on a PIN stub the client filled out (OperationsContext); never on a full operation. */
    withheld?: 'code';
    /** The PIN stub of a joint invite pending to the viewer's org, as its managers receive it (OperationStub). */
    invitation?: 'pending';
    /**
     * The viewer's org is an accepted ally, not the host, and reads the operation's mirror: no money, comms plan, staff
     * notes, host unit or Discord, the host's other log lines and debrief lines withheld.
     */
    mirror?: true;
    // AAR
    aarSummary?: string;
    /**
     * The reader's projection of each text that holds a link (the order's `description`, `situation`, `roe` and the
     * debrief's `aarSummary`): a screen draws these segments, never a parse of the string, which is the same text as the
     * editor round-trips it (lib/wiki/textTokens.ts editableTextOf). A text with no link is absent here.
     */
    textLinks?: OperationTextLinks;
    /** The links could not be read; every link in `textLinks` is then withheld and means nothing more. */
    textLinksUnavailable?: true;
    aarLessonsLearned?: string;
    aarSubmittedAt?: string;
    aarSubmittedBy?: number;
    aarAiGeneratedAt?: string;
    // Sub-resources (populated on detail fetch)
    phases?: OperationPhase[];
    scheduleEntries?: OperationScheduleEntry[];
    tasks?: OperationTask[];
    commandNodes?: OperationCommandNode[];
    shipSlots?: OperationShipSlot[];
    boardElements?: OperationBoardElement[];
    /**
     * The tactical board's marks could not be read. `boardElements` is then empty and means nothing: the board says
     * it could not load them and offers no tools, never "Nothing on the board yet".
     */
    boardElementsUnavailable?: boolean;
    logistics?: OperationLogisticsItem[];
    aarEntries?: AAREntry[];
    /**
     * The debrief's entries (contributions, what to keep doing, what to fix and the actions) could not
     * be read. `aarEntries` is then empty and means nothing: the debrief says it could not load them,
     * never "no contributions yet".
     */
    aarEntriesUnavailable?: boolean;
}

export type CommsProvider =
    | 'discord_voice'
    | 'discord_text'
    | 'op_radio'
    | 'teamspeak'
    | 'mumble'
    | 'simple_radio'
    | 'dcs_srs'
    | 'external'
    | 'other';

export interface CommsPlanEntry {
    // v2 fields — added 2026-04. Optional for backward-compat with legacy rows
    // that only have `channel/frequency/callsign/notes` populated.
    id?: string;
    purpose?: string;
    provider?: CommsProvider;
    label?: string;
    discordChannelId?: string;
    address?: string;
    port?: number;
    url?: string;

    // Legacy + provider-conditional fields. `channel` survives as a legacy
    // free-text fallback; `frequency` and `callsign` are still meaningful
    // for SimpleRadio / DCS-SRS / in-game radio rows.
    channel?: string;
    frequency?: string;
    callsign?: string;
    notes?: string;
}

export interface OperationAlliedOrg {
    id: number;
    operationId: string;
    /** Absent when the org is withheld from the reader. */
    organizationId?: string;
    accepted: boolean;
    invitedAt: string;
    acceptedAt?: string;
    profile?: OrgDirectoryProfile;
    /** An org withheld from the reader, drawn as PARTNER_WITHHELD_LABEL (lib/guestLabel.ts): no id, no profile. */
    withheld?: true;
}

export interface OperationPhase {
    id: number;
    operationId: string;
    name: string;
    description?: string;
    phaseType: 'sequential' | 'contingency';
    sortOrder: number;
    status: PhaseStatus;
    color?: string;
    createdAt: string;
}

export interface OperationScheduleEntry {
    id: number;
    operationId: string;
    label: string;
    scheduledTime: string;
    phaseId?: number;
    notes?: string;
    status?: string;
    sortOrder: number;
    createdAt: string;
}

export interface OperationTask {
    id: number;
    operationId: string;
    title: string;
    description?: string;
    taskType: 'primary' | 'secondary' | 'assignment';
    assignedUnitId?: number;
    assignedUserId?: number;
    assignedUser?: User;
    /** The unit's id and name, all the detail's task embed carries (lib/db/ops.ts OP_LIST_UNIT_COLS). */
    assignedUnit?: Pick<OrganizationalUnit, 'id' | 'name'>;
    phaseId?: number;
    status: TaskStatus;
    priority: TaskPriority;
    sortOrder: number;
    createdAt: string;
}

// Operation Templates capture only the structural plan (phases + their child
// milestones and tasks) so users can spin up similar ops quickly. Participants,
// command nodes, board elements, logistics, allies, and logs are intentionally
// excluded — those are op-specific runtime state.
export interface OperationTemplateMilestone {
    label: string;
    notes?: string;
    // Minutes from the new operation's scheduled start. Optional — milestones
    // may be left unscheduled and timed later.
    offsetMinutes?: number;
}

export interface OperationTemplateTask {
    title: string;
    description?: string;
    taskType?: 'primary' | 'secondary' | 'assignment';
    priority?: TaskPriority;
}

export interface OperationTemplatePhase {
    name: string;
    description?: string;
    phaseType?: 'sequential' | 'contingency';
    color?: string;
    milestones?: OperationTemplateMilestone[];
    tasks?: OperationTemplateTask[];
}

/** An element a template carries: the shape operation:create takes (a name, a ship class, its seats). */
export interface OperationTemplateElement {
    label: string;
    /** A platform_ships id (a ship class), never a hull: hulls are booked on the operation. */
    shipId?: number;
    /** The certificate an element that is a seat of its own asks for, asserted in the org by the writer. */
    requiredCertificationId?: number;
    seats?: Array<{ label: string; role?: string; requiredCertificationId?: number }>;
}

export interface OperationTemplatePayload {
    phases: OperationTemplatePhase[];
    /** The order's rules of engagement, carried to a new operation. */
    roe?: string;
    /** The comms plan a new operation starts with. */
    commsPlan?: CommsPlanEntry[];
    /** The elements and seats a new operation starts with (at most 30 × 30). */
    elements?: OperationTemplateElement[];
}

export interface OperationTemplate {
    id: number;
    organizationId: string;
    name: string;
    description?: string;
    createdBy?: number;
    createdByName?: string;
    createdAt: string;
    updatedAt: string;
    payload: OperationTemplatePayload;
}

export interface OperationCommandNode {
    id: number;
    operationId: string;
    parentId?: number;
    label: string;
    nodeType: 'command' | 'unit' | 'position';
    assignedUserId?: number;
    assignedUnitId?: number;
    assignedUser?: User;
    /** The unit's id and name, all the detail's command-node embed carries (lib/db/ops.ts OP_LIST_UNIT_COLS). */
    assignedUnit?: Pick<OrganizationalUnit, 'id' | 'name'>;
    fleetGroupId?: number;
    fleetGroup?: FleetGroup;
    posX: number;
    posY: number;
    color?: string;
    icon?: string;
    sortOrder: number;
    liveStatus?: string;
    createdAt: string;
    children?: OperationCommandNode[];
}

// A designated ship (parent) with named seats (children via parentSlotId) or a
// flat capacity slot ('Solo Fighters' x10), with its seat assignments.
export interface OperationShipSlot {
    id: number;
    operationId: string;
    parentSlotId?: number;
    shipId?: number;
    ship?: { id: number; name: string; imageUrl?: string };
    label: string;
    seatRole?: string;
    capacity: number;
    sortOrder: number;
    notes?: string;
    assignments: OperationSlotAssignment[];
    createdAt: string;
    /** An element's status on the live wall. */
    liveStatus?: OperationLiveStatus;
    /** An element's hull (its fleet booking); null when it has none or it could not be read. */
    hull?: OperationHull | null;
    /**
     * The rework (021): members ask for this seat instead of claiming it. An ask is an `applied` assignment, shown to
     * the asker, the staff, the deputies and (for their own org's members) an ally's officers.
     */
    askFirst?: boolean;
    /** The certificate this seat asks for. It warns and ranks, and refuses nobody. Never on an ally's mirror. */
    requiredCertification?: { id: number; name: string };
}

export interface OperationSlotAssignment {
    id: number;
    operationId: string;
    slotId: number;
    userId: number;
    status: 'applied' | 'assigned';
    userShipId?: number;
    assignedBy?: number;
    applicant?: User;
    createdAt: string;
}

export interface OperationBoardElement {
    id: number;
    operationId: string;
    elementType: 'unit' | 'waypoint' | 'line' | 'zone' | 'text' | 'icon' | 'ship';
    label?: string;
    posX: number;
    posY: number;
    width?: number;
    height?: number;
    rotation: number;
    color?: string;
    data: Record<string, any>;
    layer: number;
    sortOrder: number;
    createdAt: string;
}

export interface OperationLogisticsItem {
    id: number;
    operationId: string;
    itemName: string;
    quantityNeeded: number;
    quantityFulfilled: number;
    fulfilledByOrgId?: string;
    fulfilledByUserId?: number;
    category: LogisticsCategory;
    status: LogisticsStatus;
    notes?: string;
    createdAt: string;
}

export interface AAREntry {
    id: number;
    operationId: string;
    authorId: number;
    author?: User;
    category: AARCategory;
    content: string;
    upvotes: number;
    createdAt: string;
    /** The person an action item lands on. */
    assigneeId?: number;
    assignee?: User;
    /** Who marked the action done, and when. */
    doneBy?: number;
    doneAt?: string;
}

export interface HydratedOperationTeam {
    id: string;
    name: string;
}

export interface HydratedOperationPosition {
    id: string;
    name: string;
}

export interface HydratedWarrant {
    id: string;
    targetRsiHandle: string;
    reason: string;
    action: WarrantAction;
    uecReward: number;
    status: WarrantStatus;
    issuedBy: number;
    issuedByUser: User;
    claimedBy?: number;
    claimedByUser?: User;
    issuedAt: string;
    // Last-write-wins key for realtime targeted hydration (warrant_update patches
    // a single warrant by id; updateWarrant/addWarrantNote advance updated_at).
    updatedAt?: string;
    claimedAt?: string;
    // Cached "latest note" for list-view rendering. Canonical history lives
    // in the warrant_notes table (#11). Loaded lazily on detail-modal open.
    notes?: string;
    sourceFeedId?: string;
    sourceFeedLabel?: string;
    externalId?: string;
}

export interface HydratedIntelligenceReport {
    id: string;
    targetId: string;
    subjectType: IntelSubjectType;
    threatLevel: IntelThreatLevel;
    tags: string[];
    summary: string;
    evidenceUrls: string[];
    createdBy?: User;
    externalAuthor?: string;
    affiliatedOrg?: string;
    sourceFeedLabel?: string;
    createdAt: string;
    classificationLevel: number;
    limitingMarkers: LimitingMarker[];
}

export interface IntelTargetIndexEntry {
    targetId: string;
    threatLevel: IntelThreatLevel;
}

export interface IntelHubStats {
    totalReports: number;
    criticalCount: number;
    recentCount7d: number;
}

export interface PaginatedIntelReports {
    items: HydratedIntelligenceReport[];
    nextCursor: string | null;
    hasMore: boolean;
}

/** One audience Console › Links can give a link (admin:list_tool_audiences). */
export interface ToolAudienceOption {
    name: string;
    words: string;
    category: string;
}

export interface ExternalTool {
    id: number;
    title: string;
    description: string;
    url: string;
    icon: string;
    // One value: 'everyone' or a catalogue permission (lib/toolAudience.ts). Read it through that module, never by hand.
    audience: string[];
    // The audience in words, from the server's read: "Everyone" or the permission's description.
    audienceWords?: string;
    // Optional grouping label. Tools without a category fall into a synthetic
    // "General" bucket in the user-facing tools view.
    category?: string;
    // Lower numbers display first within a category. Defaults to 0 server-side
    // so existing rows keep their current order until an admin reorders.
    sortOrder?: number;
}

export interface RadioChannel {
    id: string;
    name: string;
    color: string;
    type?: string;
    sortOrder?: number;
    isPreset?: boolean;
    description?: string;
}

// ── Comms nets (Comms step 1: the net object) ──────────────────────────────────────────────
// One net object over the four legacy channel models: `radio_channels` (standing LiveKit nets),
// `units.has_radio_channel` / `linked_channel_id` (unit nets), `operations.comms_plan` (operation
// nets) and the `radio-req-<id>` rooms nothing recorded (request nets). The legacy stores keep what
// they already hold and are READ THROUGH; `comms_nets` holds only what they cannot say. The
// vocabularies, the carrier product names, the capability grid and every room and name derivation
// live in lib/commsNets.ts, whose lists 011's CHECKs mirror.

/**
 * Who carries a net's audio, or where it is written down: the legacy `CommsProvider` words with
 * `op_radio` read as `livekit`, plus `starcomms` and `in_game`. Shown ONLY by its product name. A
 * net's carrier is IMMUTABLE once it is made: no update payload carries it. Equal to 011's carrier
 * CHECK (`COMMS_CARRIERS`).
 */
export type CommsCarrier =
    | 'livekit'
    | 'starcomms'
    | 'discord_voice'
    | 'discord_text'
    | 'teamspeak'
    | 'mumble'
    | 'simple_radio'
    | 'dcs_srs'
    | 'in_game'
    | 'external'
    | 'other';

/** What a net is bound to (1b). Op and request nets expire with their subject; standing ones don't. */
export type CommsNetScope = 'standing' | 'unit' | 'operation' | 'request';

/** A net's two stored lists: who is expected to hear it, and who is expected to speak on it. */
export type CommsAccessMode = 'hear' | 'speak';

/** 1o's five presets: everyone · on duty · a unit · a permission · named roles. */
export type CommsAccessPreset = 'everyone' | 'on_duty' | 'unit' | 'permission' | 'role';

/**
 * How a net is addressed on the wire (lib/commsNets.ts `netKeyOf` / `parseNetKey`):
 *   channel:<slug> — a standing LiveKit net: the `radio_channels` row with that id in the caller's org;
 *   unit:<id>      — a unit's net (`units.id`), whether or not it has an overlay row yet;
 *   net:<uuid>     — a stored `comms_nets` row no legacy store identifies (a written carrier).
 * A key is a client string: the server re-parses every key it is sent and resolves it in-org.
 */
export type CommsNetKey = `channel:${string}` | `unit:${number}` | `net:${string}`;

/**
 * One stored hear or speak rule. ADVISORY: a record of who is expected to listen or speak, never a
 * gate. The ENFORCED rule is the scope's floor (`floorWords`): a staff permission, unit membership,
 * the request's party while it is open, the operation's own gate. Nothing stored here widens or
 * narrows a join. Exactly one of `unitId` / `permission` / `roleId` is set, and only for its own
 * preset (011's shape CHECK; `accessRuleOf` rebuilds a rule to that shape).
 */
export interface CommsAccessRule {
    preset: CommsAccessPreset;
    unitId?: number;
    permission?: string;
    roleId?: number;
}

/**
 * The nets editor's row: a standing or unit net, read through its legacy store and its overlay.
 * Operation and request nets are never listed there: no row, no count.
 *   - `name`: a standing LiveKit net's is `radio_channels.name`, a unit net's is the unit's real
 *     name, every other net's is its own `comms_nets.name`. One owner per fact.
 *   - `legacyName`: the old guessed name, kept as a note for one pass, e.g. "SQD-2ND".
 *   - `carrier`: rendered through `CARRIER_WORDS` only. Immutable after create.
 *   - `isStartNet`: the net people start on (`settings.radioConfig.channelName`).
 *   - `access`: the advisory lists, never what the server enforces.
 */
export interface CommsNet {
    key: CommsNetKey;
    scope: CommsNetScope;
    carrier: CommsCarrier;
    name: string;
    legacyName: string | null;
    purpose: string | null;
    frequency: string | null;
    callsign: string | null;
    address: string | null;
    port: number | null;
    url: string | null;
    /** A binding and a join link only; nothing watches the channel in. */
    discordChannelId: string | null;
    sortOrder: number;
    isStartNet: boolean;
    /** Set on a unit net: its room is `radio-unit-<unitId>`. */
    unitId?: number;
    /** Set on a standing LiveKit net: its `radio_channels.id`, so its room is `radio-<slug>`. */
    channelSlug?: string;
    /**
     * A legacy standing channel whose id the minter reads as a unit or request room (`unit-…` / `req-…`)
     * or that holds a character no room id may: it can never work as a channel, so the editor lists it
     * flagged, offers only Delete, and never sends it an overlay. Absent on every other net.
     */
    unusable?: boolean;
    access: { hear: CommsAccessRule[]; speak: CommsAccessRule[] };
}

/** subset `comms_nets` → `{ commsNets }`. `meta` is null when the reader cannot state its window. */
export interface CommsNetsEditorData {
    nets: CommsNet[];
    meta: ListMeta | null;
    /**
     * The permission names an "A permission" rule may name: the org's catalogue as the server's rule
     * check reads it (minus `user:manage:self`, in the rule's name shape), sorted. Names only — the
     * subset is radio:manage-gated and Client-denied.
     */
    permissionChoices: string[];
}

/**
 * A stored `comms_nets` row, camelCased (lib/db/mappers.ts `toCommsNet`). The server-side input the
 * nets reader composes a `CommsNet` from, together with the legacy store. Not a wire shape: it
 * carries NULL where a legacy store owns the fact, and is never shipped as-is. No `created_by`, no
 * `organization_id`, no timestamps: nothing downstream reads them, so no select has to carry them.
 */
export interface CommsNetRecord {
    id: string;
    scope: CommsNetScope;
    carrier: CommsCarrier;
    channelSlug: string | null;
    unitId: number | null;
    operationId: string | null;
    requestId: string | null;
    name: string | null;
    legacyName: string | null;
    purpose: string | null;
    frequency: string | null;
    callsign: string | null;
    address: string | null;
    port: number | null;
    url: string | null;
    discordChannelId: string | null;
    sortOrder: number;
}

/** A stored `comms_net_access` row (lib/db/mappers.ts `toCommsNetAccess`). Advisory. */
export interface CommsNetAccessRecord {
    id: number;
    netId: string;
    mode: CommsAccessMode;
    rule: CommsAccessRule;
}

/**
 * An operation's comms plan read as nets (lib/commsNets.ts `netsFromCommsPlan`). Read only where the
 * operation is already gated. `lines` are the plan entries the net was read from, verbatim and in
 * plan order. Every `op_radio` line collapses into the op's ONE LiveKit net (`room` =
 * `op-radio-<id>`), so that net may carry several; every other net carries exactly one, and its join
 * link still comes from `buildJoinLink`.
 */
export interface CommsPlanNet {
    scope: 'operation';
    operationId: string;
    carrier: CommsCarrier;
    /** The line's provider as written; null for a v1 line (no provider) or an unknown word, read as `other`. */
    provider: CommsProvider | null;
    /** The op's LiveKit room on the `livekit` net; null on every written carrier. */
    room: string | null;
    name: string;
    purpose: string | null;
    label: string | null;
    channel: string | null;
    frequency: string | null;
    callsign: string | null;
    address: string | null;
    port: number | null;
    url: string | null;
    discordChannelId: string | null;
    notes: string | null;
    lines: CommsPlanEntry[];
}

/**
 * The fields a manager writes on a net. `null` clears one. There is no `carrier` and no `scope`: the
 * carrier is immutable and a net never changes what it is bound to. The server applies its per-scope
 * allowlist on top, and `sanitizePublicLinkUrl` to `url`.
 */
export interface CommsNetFields {
    purpose?: string | null;
    frequency?: string | null;
    callsign?: string | null;
    address?: string | null;
    port?: number | null;
    url?: string | null;
    discordChannelId?: string | null;
}

/** comms:create_net — a standing net. A LiveKit net's slug is minted by the server (`slugFromName`); none is accepted. */
export interface CreateCommsNetPayload extends CommsNetFields {
    name: string;
    carrier: CommsCarrier;
}

/** comms:update_net — `patch.name` renames a standing net (a LiveKit one in `radio_channels`); a unit's name is the unit's. */
export interface UpdateCommsNetPayload {
    key: CommsNetKey;
    patch: CommsNetFields & { name?: string };
}

/** comms:reorder_nets — the standing nets, top first; each lands in its own store's `sort_order`. */
export interface ReorderCommsNetsPayload {
    keys: CommsNetKey[];
}

/** comms:delete_net — a standing net; refused 409 NET_IN_USE while it is the start net or a unit links to it. */
export interface DeleteCommsNetPayload {
    key: CommsNetKey;
}

/** comms:set_net_access — replaces ONE list (hear or speak) with `rules`. Advisory: it refuses nobody. */
export interface SetCommsNetAccessPayload {
    key: CommsNetKey;
    mode: CommsAccessMode;
    rules: CommsAccessRule[];
    /**
     * The rule keys (`accessRuleKey`) of the list the editor LOADED for this net and mode. The server
     * refuses the save with a 409 (clientCode `STALE_LIST`) when the stored list differs, so a save never
     * deletes a rule its editor did not see — another manager's edit, or a list that loaded short.
     */
    baseRuleKeys: string[];
}

/**
 * comms:move — one attributed order for 1–25 members. Every target is a TARGET field, never forced to
 * the caller (none is in ACTOR_ID_FIELDS). Per target the server loads them in-org, not removed and
 * not banned, and authorises the room AS THE TARGET (the minter's floor); the outcome follows the
 * target's state (lib/commsVoice.ts moveOutcome). The answer is one `CommsMoveResult` per target, in
 * the order sent. A payload carries one form or the other.
 */
export interface CommsMovePayload {
    targetUserIds?: number[];
    targetUserId?: number;
    /** A `radio-` room: an operation's net is never a move target in 16.0. */
    roomName: string;
    /** Shown quoted on an asked card. Optional; 1–140 characters, the EAM composer's rule (normaliseMoveReason). */
    reason?: string;
}

export interface ActiveRoom {
    roomName: string;
    participantCount: number;
    participants: string[];
    participantNames: string[];
    /** False when the room's participant list could not be read: `participants` /
     *  `participantNames` are then empty and `participantCount` is LiveKit's own count, 0 when it gave none
     *  (a reader draws no number for that 0). */
    participantsComplete: boolean;
    /**
     * The identities in `participants` that are only LISTENING: their token carries `myrsi.listen` =
     * `monitor` (lib/commsVoice.ts LISTEN_ATTR). Absent when the server did not read the marks: then
     * nobody is shown as listening, never a guess either way. A room whose list was not read
     * (`participantsComplete: false`) names nobody here either.
     */
    listening?: string[];
}

// ── Voice: leases, directives and all-stations calls ───────────────
// The vocabularies, limits and clocks, a directive's outcome and the answers each outcome allows, the
// lease set and the landing guards for every answer below live in lib/commsVoice.ts, whose lists
// 016's CHECKs mirror. Rooms are the minter's (lib/commsNets.ts parseRoomRef, the one room parser);
// room names never change. The minter's floor is the enforced rule; stored hear / speak lists advise.
// MyRSI meters no voice.

/**
 * How a member is on a net (016's `comms_voice_leases.listen`): `talk` — the hot net, where
 * push-to-talk speaks (one per member at most); `monitor` — listening only (three at most). The server
 * writes it into the LiveKit token as the participant attribute `myrsi.listen` (lib/commsVoice.ts
 * LISTEN_ATTR), at mint and through radio:set_listen, so nobody listens unseen.
 */
export type VoiceListen = 'talk' | 'monitor';

/** On voice and on duty, the member was moved; on voice but off duty, asked; not on voice, invited. */
export type CommsMoveOutcome = 'moved' | 'asked' | 'invited';

/** 016's `comms_moves.state`. Only a move is undone, and a move is never declined (comms_moves_state_fits_outcome). */
export type CommsMoveState = 'open' | 'accepted' | 'declined' | 'undone' | 'lapsed' | 'withdrawn';

/** radio:answer_move's answers: a moved member keeps it or undoes it; an asked or invited one joins or turns it down. */
export type CommsMoveAnswer = 'accept' | 'decline' | 'undo';

/**
 * What a net row shows and what its Open / Copy buttons use: the nets editor's facts, read through,
 * never copied. `room` is the LiveKit room (server-derived, byte-equal to the minter's), set exactly
 * when the carrier is `livekit`; a written carrier's net has none.
 */
export interface VoiceNetFacts {
    /** The editor's key for a standing or unit net; null for a request's or an operation's net. */
    key: CommsNetKey | null;
    carrier: CommsCarrier;
    room: string | null;
    /** The net's real name: the channel's, the unit's, "Request SR-…", the operation's net's. */
    name: string;
    /** The old guessed name, kept as a note for one pass. */
    legacyName: string | null;
    purpose: string | null;
    frequency: string | null;
    callsign: string | null;
    address: string | null;
    port: number | null;
    url: string | null;
    discordChannelId: string | null;
}

/**
 * One net the member can hear, as the dock lists it (subset `voice_nets`): standing nets (never to a
 * Client), their own unit's net, and the open requests they are the client or crew on. An operation's
 * net is not listed here: the operation page puts its room in the dock's set.
 */
export interface VoiceNet extends VoiceNetFacts {
    scope: Exclude<CommsNetScope, 'operation'>;
    /** On a unit net: its room is `radio-unit-<unitId>`. */
    unitId?: number;
    /** On a request net: its room is `radio-req-<requestId>`. */
    requestId?: string;
}

/**
 * subset `voice_nets` → `{ voiceNets }`. Any authed member, scoped to them by the server: a Client's
 * request nets ride it, so it is deliberately absent from SUBSET_REQUIRED_PERMISSION.
 */
export interface VoiceNets {
    nets: VoiceNet[];
    /** The org's start net (`radioConfig.channelName`) as a room, when it is one of `nets`; else null. */
    startRoom: string | null;
    /** The units the member leads (`units.leader_id`): Move to… and All stations… on their own unit. */
    leadsUnitIds: number[];
}

/**
 * One open order addressed to me (subset `voice_inbox`): the dock's card. The actor's name is read when
 * shown, never stored; a departed actor reads `COMMS_FORMER_MEMBER`.
 */
export interface CommsMoveCard {
    id: string;
    outcome: CommsMoveOutcome;
    /** Where to: a `radio-` room. */
    room: string;
    /** The net's name when the order was given (a snapshot). */
    netName: string;
    actorName: string;
    /** My hot net when the order was given, or null. */
    fromRoom: string | null;
    /** Shown quoted on an asked card. */
    reason: string | null;
    createdAt: string;
    /** The order lapses then ("Until {HH:MM}" on an asked card). */
    expiresAt: string;
}

/** An all-stations call pinned on a net I am on (subset `voice_inbox`), until `expiresAt` (two hours after it was sent). */
export interface NetCallCard {
    id: string;
    room: string;
    netName: string;
    senderName: string;
    body: string;
    createdAt: string;
    expiresAt: string;
}

/** subset `voice_inbox` → `{ voiceInbox }`: my open orders and the live calls on my lease's rooms, at most 20 of each, newest first. */
export interface VoiceInbox {
    moves: CommsMoveCard[];
    calls: NetCallCard[];
}

/**
 * comms:move's answer, one per target in the order sent. A refusal carries no reason: every refusal
 * about a member or the net is ONE sentence (lib/radio.ts MOVE_REFUSED_WORDS), so the answer is no
 * oracle for a ban, a unit or a request's party.
 */
export type CommsMoveResult =
    | { targetUserId: number; outcome: CommsMoveOutcome; moveId: string; expiresAt: string }
    | { targetUserId: number; outcome: 'refused' };

/** radio:answer_move — the caller's own open, unexpired order; `answer` must be one its outcome allows (moveStateAfterAnswer). */
export interface CommsAnswerMovePayload {
    moveId: string;
    answer: CommsMoveAnswer;
}

/** radio:answer_move's answer: the order's state now. */
export interface CommsAnswerMoveResult {
    state: CommsMoveState;
    /** The bot moved them there now (they were in Discord voice). */
    movedInDiscord?: true;
    /** The channel's own address, to join it. */
    joinHref?: string;
}

/** comms:call_reach's net. */
export interface CommsCallReachPayload {
    roomName: string;
}

/** comms:call_reach — how many of this org's members are on the net now (live leases, the sender left out): kit Reach's total. */
export interface CommsCallReach {
    onNet: number;
}

/** comms:call — an all-stations call. `body`: 1–140 characters, the EAM composer's rule (normaliseCallBody). */
export interface CommsCallPayload {
    roomName: string;
    body: string;
}

/** comms:call's answer: the pinned call, and how many it reached (frozen). */
export interface CommsCallResult {
    callId: string;
    reached: number;
}

/**
 * radio:lease — the dock's room set, sent on every change and every 30 s while connected. `talk` is the
 * hot net's room or null; `monitors` up to three more, distinct, none of them the talk room
 * (lib/commsVoice.ts voiceLeaseSetOf). The server authorises every room of a changed set as the caller
 * before it writes. radio:lease_end (`{}`) ends it and is safe from a tab-close beacon.
 */
export interface VoiceLeasePayload {
    talk: string | null;
    monitors: string[];
}

/**
 * radio:lease's answer: when the lease lapses unless it is renewed, and (only when there are any) the rooms of the set the
 * member SENT that they no longer hold: the dock drops those and keeps the rest. Rooms they named, so it is no oracle.
 */
export interface VoiceLeaseResult {
    expiresAt: string;
    lost?: string[];
}

/** radio:set_listen — mark the caller talking or listening on a room they are on. */
export interface VoiceSetListenPayload {
    roomName: string;
    listen: VoiceListen;
}

/** radio:auth — a LiveKit token for a `radio-` room. `listen` (default `talk`) rides the token as `myrsi.listen`. */
export interface VoiceTokenPayload {
    roomName: string;
    listen?: VoiceListen;
}

/** radio:op_auth — a LiveKit token for an operation's room; `listen` as radio:auth. */
export interface VoiceOpTokenPayload {
    operationId: string;
    listen?: VoiceListen;
}

/** The board's row scope: `all` for a `comms:manage` holder who is not a Client, else `hear` (the nets the viewer can hear). */
export type CommsBoardScope = 'all' | 'hear';

/** A row of the Dispatch comms board: a net, and what the board needs to draw and act on it. */
export interface BoardNet extends VoiceNetFacts {
    scope: CommsNetScope;
    unitId?: number;
    requestId?: string;
    /** On a request net: the request's client, so the board can tag their chip "Client". */
    clientUserId?: number;
    /** On an operation's net, listed only while it is live and only to a viewer who can see the operation. */
    operationId?: string;
    operationName?: string;
}

/**
 * comms:board's answer. `livekit` is radio:status's three answers with its rooms filtered to the rows'
 * rooms, so nothing the viewer cannot see is counted. `netsMeta` is null when the reader cannot state
 * its window.
 */
export interface CommsBoardRead {
    scope: CommsBoardScope;
    nets: BoardNet[];
    netsMeta: ListMeta | null;
    livekit: RadioStatusRead;
    /** Who is in the Discord channels bound to the board's Discord nets. */
    discord: DiscordVoiceRead;
}

/**
 * One Discord net on the board, keyed by its `net:<id>`. `joinHref` is `https://discord.com/channels/<guild>/<channel>` or null.
 * `userIds` are linked members; `notLinked` is a count only: never a name or a Discord id.
 */
export interface DiscordBoardNet {
    netKey: CommsNetKey;
    joinHref: string | null;
    userIds: number[];
    notLinked: number;
}

/**
 * The board's Discord answer. `configured: false` while the org's bot is off: MyRSI does not watch the channels, so nothing is claimed.
 * `unavailable`: the worker cannot see Discord now (`lost`) or MyRSI could not read its own record (`unread`); no count and no people,
 * only each net's way in.
 */
export type DiscordVoiceRead =
    | { configured: false }
    | { configured: true; source: 'live'; asOf: string; nets: DiscordBoardNet[] }
    | { configured: true; source: 'unavailable'; checkedAt: string; reason: 'lost' | 'unread'; nets: Array<Pick<DiscordBoardNet, 'netKey' | 'joinHref'>> };

/**
 * Why a voice carrier's status could not be read. A reason CODE: the words are the client's,
 * and they name the carrier. Upstream text never crosses the wire. unreachable — the carrier
 * did not answer in time, or the connection failed refused — the carrier refused our
 * credentials (401 / 403) unreadable — the carrier answered with something we could not read
 * address_refused — the configured address is not a public host (the SSRF guard refused it)
 * settings_unreadable — our own settings / secrets read failed (NOT "unconfigured") over_limit
 * — the carrier listed more rooms / operators than MyRSI checks in one read
 *                         (MyRSI's own bound, so the words must not blame the carrier)
 */
export type CarrierFailure = 'unreachable' | 'refused' | 'unreadable' | 'address_refused' | 'settings_unreadable' | 'over_limit';

/**
 * radio:status (LiveKit),. No frozen reading — when LiveKit cannot be read the answer says so, and no
 * count is shown. Never `{ activeChannels: [] }` for "could not tell". `asOf` / `checkedAt` are the
 * server's ISO instants. The live list is filtered to the rooms this viewer may see (org nets; an op's
 * room only when the viewer can see that op).
 */
export type RadioStatusRead =
    | { configured: false }
    | { configured: true; source: 'live'; asOf: string; activeChannels: ActiveRoom[] }
    | { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure };

/** The same three answers as radio:status. */
export type StarCommsStatusRead =
    | { configured: false }
    | { configured: true; source: 'live'; asOf: string; operationOpen: boolean; nets: StarCommsNet[] }
    | { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure };

export type StarCommsRosterRead =
    | { configured: false }
    | { configured: true; source: 'live'; asOf: string; operators: StarCommsOperator[] }
    | { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure };

/**
 * A windowed list's honesty, computed on the SAME org- and viewer-scoped query as its rows — never
 * an org-wide number for a row-scoped viewer, and never on a list whose rows are dropped after the
 * cap. Exactly these four keys, rebuilt literally (never spread). `saturated` = the window came
 * back full (`returned >= cap`).
 */
export interface ListMeta {
    cap: number;
    returned: number;
    saturated: boolean;
    /** The stamp of the oldest row inside the window (newest-first lists), or null. */
    oldestIncludedAt: string | null;
}

/**
 * The marker gate runs IN the query, so `truncated` is a fact about rows the viewer may see and
 * nothing else. No withheld / hidden / total count of any kind. `queryUsed` is the term actually
 * searched after sanitising; '' means nothing was searched.
 */
export interface IntelSearchResult {
    reports: HydratedIntelligenceReport[];
    truncated: boolean;
    cap: number;
    oldestIncludedAt: string | null;
    queryUsed: string;
}

export interface Location {
    id: number;
    name: string;
    type: LocationType;
    parent_id?: number;
}

export interface BrandingConfig {
    name: string;
    iconUrl: string;
    notificationSoundUrl?: string;
    themeColor?: string;
    loginTitle?: string;
    loginSubtitle?: string;
    /**
     * Foundation 03 — the inactivity threshold. A member on a LIVE shift whose heartbeat is
     * older than this reads as `quiet` to dispatch-class viewers. It switches nobody off
     * (a shift ends on its own clock); the pre-v16 meaning of "auto-off after N minutes"
     * is gone. Default 30, clamped server-side to [5, 720].
     */
    dutyTimeoutMinutes?: number;
    /**
     * How the org uses duty. v16.0 has the two modes that exist; a missing key reads as
     * 'availability' (a new org and an un-asked existing org read the same). 'off' hides
     * the duty surface and keeps the history.
     */
    dutyMode?: DutyMode;
    bootSoundUrl?: string;
    newRequestSoundUrl?: string;
    assignmentSoundUrl?: string;
    eamSoundUrl?: string;
    /**
     * The emergency message's tone, as the org chose it: none (the default), the built-in cycle, or its own file
     * (`eamSoundUrl`). Played once. lib/eamTone.ts reads it; a missing key is read there, never here.
     */
    eamTone?: EamToneChoice;
    radioMicCueUrl?: string;
    radioSquelchUrl?: string;
    /** The terms' text: saved by Branding › Clients and read on its own (`subset=terms_of_service`); the settings bundle leaves it out. */
    termsOfService?: string;
    /** Sent in the text's place by the settings bundle (074): whether the org's terms hold any text. Never saved (the save drops it). */
    termsOfServiceSet?: boolean;
}

export interface PublicPageExternalLink {
    id: string;
    label: string;
    url: string;
    icon?: string;
}

/**
 * The front door's purpose, the org's pick. Not a plan tier. It sits UNDER the page
 * switch: what the mode governs on the page is which sections render (services /
 * testimonials / the answering chip for the purposes that answer work). Unknown words are
 * refused at save.
 */
export type PublicPagePurpose = 'client_services' | 'recruiting' | 'both' | 'presence';
export const PUBLIC_PAGE_PURPOSES: readonly PublicPagePurpose[] = ['client_services', 'recruiting', 'both', 'presence'];
export const DEFAULT_PUBLIC_PAGE_PURPOSE: PublicPagePurpose = 'client_services';
/** The purposes under which the org answers work — services, testimonials, the chip, referral. */
export function publicPurposeAnswersWork(purpose: PublicPagePurpose): boolean {
    return purpose === 'client_services' || purpose === 'both';
}
/** The purposes under which the org recruits — the openings list. */
export function publicPurposeRecruits(purpose: PublicPagePurpose): boolean {
    return purpose === 'recruiting' || purpose === 'both';
}

/** The caps the save validator (lib/db/system.ts) enforces on the new front-door fields. */
/** The focus tags: 12 of 40 characters (lib/brandIdentity.ts). */
export const PUBLIC_PAGE_TAG_MAX = 12;
export const PUBLIC_PAGE_TAG_LENGTH_MAX = 40;
export const PUBLIC_PAGE_FOUNDED_MIN = 2900;
export const PUBLIC_PAGE_FOUNDED_MAX = 3100;

export interface PublicPageConfig {
    enabled: boolean;
    /**
     * Consent to be found on the open web: a page is somewhere to send people you already talk to, a
     * listing is consent to be found by strangers. Its own decision, whether or not the page is on.
     */
    listed?: boolean;
    /** Defaults to 'client_services'. */
    purpose?: PublicPagePurpose;
    /** "Find an org answering now" — off by default, only meaningful where the purpose answers work. */
    referral?: boolean;
    // The identity: saved on Admin console › Branding › Identity alone (admin:update_branding_identity), never through the
    // page's own save, which judges an identity key only to refuse a changed one.
    /** ≤ PUBLIC_PAGE_TAG_MAX, each 1–PUBLIC_PAGE_TAG_LENGTH_MAX chars, case-insensitively unique, no comma, brace, quote or backslash. */
    tags?: string[];
    /** A year in PUBLIC_PAGE_FOUNDED_MIN..MAX, or null (opt-in). */
    founded?: number | null;
    motto?: string;
    /** The About: a Tiptap `minimal` document as a string (legacy: plain text). */
    blurb?: string;
    /** The one banner: the page, other orgs' card, the members' home band, the default share image. */
    heroImageUrl?: string;
    /** RETIRED: the plate draws the logo. Never written again, never drawn; left stored, the GC counts it. */
    profileImageUrl?: string;
    /** Recruiting; null or absent is not said (no chip). Selective reads "Invite only". */
    recruiting?: 'Open' | 'Selective' | 'Closed' | null;
    /** The one Discord invite: the page, the card, and clients unless Clients sets a different one. */
    discordUrl?: string;
    /** The RSI org page: drives the partner code. */
    rsiUrl?: string;
    websiteUrl?: string;
    modules: {
        stats: boolean;
        testimonials: boolean;
        services: boolean;
        links: boolean;
    };
    links: PublicPageExternalLink[];
    featuredTestimonialIds: string[];
}

export interface PublicTestimonial {
    id: string;
    rating: number;
    quote: string;
    serviceType: string;
    ratedAt: string;
}

export interface PublicPageStats {
    /**
     * The median of accepted_at − created_at over the org's COMPLETED requests accepted in
     * the last 90 days; null under five samples (an honest nothing beats a number from three
     * jobs). The number the directory publishes and the storefront reads.
     */
    medianPickupMinutes: number | null;
    totalCompleted: number;
    avgRatingTimes10: number;
    last30Completed: number;
}

/** One opening on the front door (recruiting | both): the posting's title and department, opaque id. */
export interface PublicPageOpening {
    id: string;
    title: string;
    department: string;
    /** Who reads applications, as a position word ("the recruiting officer"), never a name; null when unset. */
    readerLabel: string | null;
}

/**
 * One notice on the front door: the 'Login Screen'-audience announcements, as the login
 * screen shows them. Never the posting member's name (`author`) and never the org's other
 * targets for it (`audience`; the server filters on it, nothing on the door reads it).
 */
export interface PublicPageNotice {
    id: string;
    title: string;
    body: string;
    type: AnnouncementType;
    publishDate: string;
    expiryDate?: string;
}

/**
 * The door with the page OFF: the sign-in door's name, mark and motto, and the notices, and nothing else. Exactly
 * these four keys leave the server (tests/publicPageGates pins them): the sign-in door draws no banner and no plate,
 * so the page's hero and profile image links stay on the server while the page is off.
 */
export interface PublicPageOffProjection {
    enabled: false;
    org: { name: string; iconUrl: string };
    motto: string;
    notices: PublicPageNotice[];
}

/**
 * The org's face as its own signed-in viewers read it: the part of the face its public page draws that the client's pages
 * show, whether or not the page is on: Branding's name and logo, and the page's tagline and banner (no profile row is
 * read). Never the About or the tags: the public page's alone.
 */
export interface OrgFace {
    name: string;
    iconUrl: string;
    motto: string;
    heroImageUrl: string;
}

/**
 * The door with the page ON. Everything here is computed server-side from explicit columns —
 * never the settings blob as stored, nothing about a member, a client, a duty count or a
 * note.
 */
export interface PublicPageProjection {
    enabled: true;
    org: { name: string; iconUrl: string };
    motto: string;
    blurb: string;
    blurbHtml: string;
    heroImageUrl: string;
    modules: { stats: boolean; testimonials: boolean; services: boolean; links: boolean };
    links: PublicPageExternalLink[];
    purpose: PublicPagePurpose;
    /**
     * PREVIEW ONLY: the org's consent-to-be-found bit — no visitor region draws it, so the
     * anonymous projection omits it; the tab reads the switch from the config it holds.
     */
    listed?: boolean;
    /**
     * PREVIEW ONLY: the org's hand-a-client-on policy, already gated on the purpose — the
     * client home reads it from the AUTHED config bundle, never from this projection.
     */
    referral?: boolean;
    tags: string[];
    founded: number | null;
    /** organizations.member_count, the cached column — null when absent. */
    memberCount: number | null;
    /** Recruiting from Branding; null when the org has not said (no chip). */
    recruitment: 'Open' | 'Selective' | 'Closed' | null;
    /**
     * A WORD, never a number: true ⇒ "Answering now", false ⇒ "Nobody on duty right now",
     * null ⇒ no chip. The count stays behind sign-in.
     */
    answering: boolean | null;
    /** recruiting | both only, else []. */
    openings: PublicPageOpening[];
    /** The door offers "Apply without an opening" (recruiting, and the model takes general ones). */
    generalApply: boolean;
    /**
     * v16 Events EA: the open days the org shows on its page (lib/db/events.ts getPublicEventsForOrg): exactly title, start
     * and place, never a unit's event, none while Operations is off; [] when none or the read failed.
     */
    events: Array<{ title: string; startsAt: string; placeLabel: string | null }>;
    /** Only when the org publishes stats (`modules.stats`), else null. */
    stats: PublicPageStats | null;
    notices: PublicPageNotice[];
    /**
     * PREVIEW ONLY: the rows the two lazy cards would fetch from `resource=services` /
     * `resource=testimonials` — which answer 404 while the page is off, so an unpublished page's
     * preview would draw them empty. The anonymous projection never carries them. A service is its
     * name, icon and description: the door paints every icon in the org's accent, so the per-service
     * colour hex is neither selected nor sent.
     */
    services?: PublicPageService[];
    testimonials?: PublicTestimonial[];
}

/** One service on the front door (the preview's inline rows and `resource=services`). */
export interface PublicPageService {
    name: string;
    icon: string;
    description: string;
}

export type PublicPageResponse = PublicPageOffProjection | PublicPageProjection;

export interface TestimonialCandidate {
    id: string;
    rating: number;
    quote: string;
    serviceType: string;
    ratedAt: string;
}

export interface DiscordConfig {
    clientId?: string;
    newRequestChannelId?: string;
    intelChannelId?: string;
    eamChannelId?: string;
    /** Org-wide default channel ID for the optional Operation Announcement
     *  Embed posted from the operation create wizard. Per-op overrides live
     *  on operations.discord_announcement_channel_id. */
    defaultOperationAnnounceChannelId?: string;
    /** Channel for the Blueprint Manager's crafting-request notifications.
     *  Unset falls back to newRequestChannelId, so an org that already routes
     *  service requests somewhere sensible gets this for free. */
    craftingRequestChannelId?: string;
    /** Role pinged alongside the EAM's existing @here. Unset = @here only. */
    eamPingRoleId?: string;
    /** Role pinged when an operation announcement embed is posted. Unset = no ping.
     *  Applies to the initial post only — an EDIT must never re-ping. */
    operationAnnouncePingRoleId?: string;
    /** The channel each kind of notice posts to (lib/alertRoutes.ts NOTICE_ROUTES). Unset = that kind is not posted. */
    noticeWorkChannelId?: string;
    noticeAboutMeChannelId?: string;
    noticeOpsDutyChannelId?: string;
    noticeOrgBusinessChannelId?: string;
    noticeTradeChannelId?: string;
    /** The channel the comms log's mirror posts to; unset, nothing is mirrored. */
    commsLogChannelId?: string;
    /** The category an operation's voice channel is made under; unset, none is made. */
    opChannelCategoryId?: string;
}

/**
 * One channel the org's bot can see — a row of the live guild directory served by
 * `discord:list_guild_channels` / `discord:list_channels_admin` (lib/discord.ts
 * `listGuildChannels`). Read-only: the app never creates, renames or deletes a channel.
 * Declared here (not in lib/discord.ts) so the client can type the RPC reply without
 * importing a module that drags node:fs and the service-role client.
 */
export interface GuildChannelSummary {
    id: string;
    name: string;
    /** Discord channel type: 0=text, 2=voice, 5=announcement, 13=stage. Only 0 and 5 are postable. */
    type: number;
    parentId: string | null;
    position: number;
}

/**
 * The live guild directory as the client receives it. `error === null` is the ONLY
 * truthful "bot connected" signal (bot token + guild id present AND Discord answered
 * 2xx); `discordConfig.clientId` is the OAuth app id and says nothing about the bot.
 */
export interface ListGuildChannelsResult {
    channels: GuildChannelSummary[];
    error: string | null;
    /** Returned when the bot is configured. Used by the client to build
     *  `discord://channels/{guildId}/{channelId}` deep links. */
    guildId: string | null;
    /**
     * The server's display name, read with ONE extra `GET /guilds/{id}` beside the
     * channel list — name only, nothing else of the guild object is kept — and cached
     * with it. `null` whenever the bot is not configured, the channel list itself
     * failed, or the name read failed (never an error of its own). Feeds the setup
     * wizard's `BOT IN "…" · n CHANNELS VISIBLE` line.
     */
    guildName: string | null;
    /** The server's categories, for the Op category picker. Absent when the channel list failed. */
    categories?: Array<{ id: string; name: string }>;
}

/** What the bot's roles hold in the guild (Connections' checklist). Null on the read that carries it means it could not be read, never "no". */
export interface BotChecklist {
    send: boolean;
    react: boolean;
    connect: boolean;
    move: boolean;
    manageChannels: boolean;
}

/**
 * Subset `discord_bot` and the answer to Turn on, off and Check again (admin:config:discord). Never the bot token, never the public key: a screen
 * needs neither. `state` is the worker's word, null with no row.
 */
export interface DiscordBotRead {
    /** The org has a bot token and a guild. False: the portal line, nothing to press. */
    configured: boolean;
    enabled: boolean;
    state: 'connecting' | 'live' | 'unavailable' | 'token_rejected' | 'url_lost' | null;
    keepOpChannels: boolean;
    updatedAt: string | null;
    checklist: BotChecklist | null;
    /** Re-invite the bot. Null until a row names the application. */
    inviteHref: string | null;
}

/** Turn on's answer. `pasteAddress`: Discord refused to set our address itself, so the owner pastes it into General Information and checks again. */
export interface DiscordBotTurnOn extends DiscordBotRead {
    pasteAddress: string | null;
}

/** Turn off's answer. `discordLeft`: the bot is off here, but Discord did not take its commands away; they answer the one sentence until it does. */
export interface DiscordBotTurnOff extends DiscordBotRead {
    discordLeft: boolean;
}

export interface HeroCardConfig {
    backgroundImageUrl: string;
    discordUrl: string;
    organizationUrl: string;
    title: string;
    subtitle: string;
}

export interface WikiHomeConfig {
    welcomeContent?: any;
    featuredPageIds?: string[];
    /** The one onboarding page the home starts from (in-org and readable by its setter); null clears it. */
    startHerePageId?: string | null;
    // When true, the "Recently Updated" panel on the wiki home page is hidden.
    // Defaults to false (panel visible) so existing tenants see no change.
    hideRecentlyUpdated?: boolean;
    /**
     * Set by the read (never stored) when this reader's featured and Start here pages could not be checked, so both keys
     * were left out. Edit home then offers neither, rather than saving "none" over the stored list.
     */
    pagesUnchecked?: true;
}

export interface OpenGraphConfig {
    title: string;
    description: string;
    imageUrl: string;
    themeColor?: string;
    faviconUrl?: string;
    pwaIconUrl?: string;
    keywords?: string;
    twitterCard?: string;
}

/** Per-org custom theme (accent + ground). When disabled/absent, the default theme applies. */
export interface ThemeConfig {
    enabled: boolean;
    /** Base brand accent as a canonical #rrggbb hex; the server derives the full shade ramp. */
    accent?: string;
    /**
     * The ground the org's PUBLIC surfaces sit on: the door, the wizard and the setup. Absent
     * ⇒ dark. The member dashboard follows as its views are re-tokened. Validated to the two
     * literals on write (updateThemeConfig) and on the unauth boot (pickPublicThemeConfig).
     */
    surface?: 'dark' | 'light';
}

export interface RadioConfig {
    channelName: string;
    /** The org's radio switch (tenant-writable, `TENANT_WRITABLE_RADIO_KEYS`). */
    enabled?: boolean;
    /**
     * The org's default push-to-talk key, a `KeyboardEvent.code` (lib/commsVoice.ts PTT_KEY_RE;
     * `DEFAULT_PTT_KEY` when unset). A browser's own choice overrides it.
     */
    pttKey?: string;
    configured?: boolean;
}

/**
 * First-time setup lifecycle — the settings row `setupState`. Written at the CLAIM
 * (startedAt) and DONE / "finish later" (completedAt) steps; the dashboard routes an
 * admin into the setup wizard while `startedAt` is set and `completedAt` is not. A
 * pre-v16 org has no row and never routes. `fresh` records that the org had no members at
 * claim time.
 */
export interface SetupState {
    startedAt: string;
    completedAt?: string;
    /** Numeric in-app user id of whoever finished (or skipped) setup — server-derived. */
    completedBy?: number;
    skipped?: boolean;
    fresh?: boolean;
}

export interface StarCommsConfig {
    /** Star Comms Owner API key (scok_…): decrypted string server-side, masked to
     * { configured, hint } by the portal, and stripped to { configured } before
     * reaching the dashboard client. Never sent raw to any client/public path. */
    apiKey?: unknown;
    /** Per-org shard base URL, e.g. https://shard.example.org. Non-secret, but
     * SSRF-validated on save and stripped from client/public payloads. */
    baseUrl?: string;
    /** Client-facing flag synthesised by stripSecrets — true when key + URL set. */
    configured?: boolean;
}

/** A Star Comms "net" (voice channel) as surfaced to the dashboard. Mapped
 * server-side from the shard /status response; carries NO Discord/operator ids. */
export interface StarCommsNet {
    uid: string;
    /** The net's slot number, which is how the roster names a person's nets; null when the shard gave none. */
    slot: number | null;
    name: string;
    /** People on the net, or null when the shard did not say — never 0 for "did not say". */
    occupancy: number | null;
}

/**
 * A connected operator as surfaced to the dashboard. The Star Comms `userId` (a
 * Discord id) is INTENTIONALLY absent — only the display name + the resolved
 * in-org MyRSI user id cross to the client. The MyRSI `userId` (present only
 * for operators who are members of this org) is how the dashboard targets an
 * operator for assign/move without ever handling a Discord id.
 */
export interface StarCommsOperator {
    name: string;
    /** The nets the shard named by uid, and by slot number. Never mixed: slot 3 is not the net whose uid is "3". */
    nets: string[];
    slots: number[];
    transmitting: boolean;
    /** A bot's connection, not a person's. Never matched to a member. */
    service: boolean;
    /** Resolved MyRSI user id (NOT the Discord id). Absent for non-member operators. */
    userId?: number;
}

export interface AIConfig {
    enabled: boolean;
    model?: string;
    /** Gemini key: decrypted string server-side, masked to { configured, hint } by the portal, stripped before reaching the dashboard client. */
    apiKey?: unknown;
}

export interface HRConfig {
    probationDays?: number;
}

export interface GovernmentsFeatureConfig {
    enabled: boolean;
}

export interface SystemConfig {
    appUrl: string;
    [key: string]: unknown;
}

export interface IntelSharingConfig {
    maxShareableClearance?: number;
}

export interface GovernmentConfig {
    id: string;
    organizationId: string;
    governmentType: GovernmentType;
    name: string;
    description?: string;
    constitutionContent?: any;
    createdAt: string;
    updatedAt: string;
    /** The sections the government shows (022); null or absent is all six (lib/moduleNav.ts governmentTabsOf). */
    tabs?: string[] | null;
    /** off, tribunal or court; null when the row carried no mode word (never "off" for could-not-tell). */
    justiceMode?: 'off' | 'tribunal' | 'court' | null;
    /** "The court hears removal from office". */
    justiceHearsRemoval?: boolean | null;
}

export interface GovernmentBranch {
    id: number;
    organizationId: string;
    name: string;
    branchType: GovernmentBranchType;
    description?: string;
    sortOrder: number;
    icon?: string;
    createdAt: string;
    positions?: GovernmentPosition[];
}

export interface GovernmentPosition {
    id: number;
    organizationId: string;
    branchId?: number;
    branch?: GovernmentBranch;
    name: string;
    description?: string;
    fillMethod: PositionFillMethod;
    termLengthDays?: number;
    maxHolders: number;
    icon?: string;
    sortOrder: number;
    permissionsGranted: string[];
    canProposeLegislation: boolean;
    canVoteLegislation: boolean;
    canVetoLegislation: boolean;
    canCallElections: boolean;
    canIssueOrders?: boolean;
    /** The sixth seat power, a seat that sits on a Justice bench. */
    canJudge?: boolean;
    createdAt: string;
    currentHolders?: GovernmentPositionHolder[];
}

export interface GovernmentPositionHolder {
    id: number;
    organizationId: string;
    positionId: number;
    position?: GovernmentPosition;
    userId: number;
    user?: User;
    appointedById?: number;
    appointedBy?: User;
    electionId?: number;
    startedAt: string;
    /** The recorded end of this term. Absent = open-ended; a seat past it is not live. */
    termEndsAt?: string;
    endedAt?: string;
    endReason?: string;
    createdAt: string;
}

export interface GovernmentElection {
    id: number;
    organizationId: string;
    positionId: number;
    position?: GovernmentPosition;
    title: string;
    description?: string;
    electionType: ElectionType;
    status: ElectionStatus;
    candidacyStart?: string;
    candidacyEnd?: string;
    votingStart?: string;
    votingEnd?: string;
    minCandidates: number;
    maxWinners: number;
    minVoterTurnoutPct?: number;
    minVoteThresholdPct?: number;
    allowRunoff: boolean;
    runoffTopN: number;
    parentElectionId?: number;
    isByElection: boolean;
    remainingTermDays?: number;
    createdById: number;
    createdBy?: User;
    concludedAt?: string;
    conclusionReason?: string;
    certifiedById?: number;
    certifiedAt?: string;
    eligibleVoterCount?: number;
    totalVotesCast?: number;
    // The actuals beside the schedule. Actors are GovActor text.
    candidacyOpenedAt?: string;
    candidacyOpenedBy?: string;
    nominationsClosedAt?: string;
    nominationsClosedBy?: string;
    /** Set when voting opens (the clock or a person); by = GovActor text. */
    votingOpenedAt?: string;
    votingOpenedBy?: string;
    pollsClosedAt?: string;
    pollsClosedBy?: string;
    countedAt?: string;
    countOutcome?: ElectionCountOutcome;
    /** Who cancelled or voided it (GovActor text). */
    endedBy?: string;
    /** Set while the clock refuses to move it on; a person clears it. */
    flagReason?: ElectionFlagReason;
    flaggedAt?: string;
    candidates?: GovernmentElectionCandidate[];
    hasVoted?: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface GovernmentElectionCandidate {
    id: number;
    organizationId: string;
    electionId: number;
    userId: number;
    user?: User;
    platformStatement?: string;
    declaredAt: string;
    withdrawnAt?: string;
    isWinner: boolean;
    voteCount?: number;
    votePercentage?: number;
}

export interface GovernmentLegislation {
    id: number;
    organizationId: string;
    title: string;
    body: any;
    summary?: string;
    status: LegislationStatus;
    authorId: number;
    author?: User;
    sponsorPositionId?: number;
    sponsorPosition?: GovernmentPosition;
    parentLegislationId?: number;
    isConstitutionalAmendment: boolean;
    votingStart?: string;
    votingEnd?: string;
    votesFor: number;
    votesAgainst: number;
    votesAbstain: number;
    passedAt?: string;
    vetoedAt?: string;
    vetoedById?: number;
    vetoedBy?: User;
    vetoReason?: string;
    repealedAt?: string;
    repealedByLegislationId?: number;
    /** Set once when a vote has sat 14 days; the bill is never concluded by the clock. */
    stalledFlaggedAt?: string;
    comments?: GovernmentLegislationComment[];
    votes?: GovernmentLegislationVote[];
    myVote?: string;
    createdAt: string;
    updatedAt: string;
}

export interface GovernmentLegislationComment {
    id: number;
    legislationId: number;
    userId: number;
    user?: User;
    content: string;
    createdAt: string;
}

export interface GovernmentLegislationVote {
    id: number;
    legislationId: number;
    userId: number;
    user?: User;
    positionId: number;
    position?: GovernmentPosition;
    vote: 'for' | 'against' | 'abstain';
    castAt: string;
}

export interface GovernmentMotion {
    id: number;
    organizationId: string;
    title: string;
    description?: any;
    status: MotionStatus;
    createdById: number;
    createdBy?: User;
    restrictedToPositionIds?: number[];
    votingStart?: string;
    votingEnd?: string;
    /** Absent on a SECRET motion until its vote concluded (withheld on the server, never zeroed). */
    votesFor?: number;
    votesAgainst?: number;
    votesAbstain?: number;
    isSecretBallot: boolean;
    concludedAt?: string;
    /** When the vote closes. Absent on a vote started before v16. */
    closesAt?: string;
    /** GovActor text: 'user:<id>' closed it by hand, 'system:<job>' the clock did. */
    concludedBy?: string;
    /** Its close passed while the clock was not watching; a person concludes it. */
    flaggedAt?: string;
    hasVoted?: boolean;
    myVote?: string;
    createdAt: string;
    updatedAt: string;
}

// ── Justice: the words are lib/justice.ts's, each held equal to 029's CHECKs ──

/** A case (government_cases). The in-game attestation is always true (its CHECK), so it is not carried. */
export interface JusticeCase {
    id: string;
    organizationId: string;
    /** "2026-04" (lib/justice.ts caseRef). */
    ref: string;
    refYear: number;
    refSeq: number;
    kind: JusticeCaseKind;
    mode: HearingMode;
    state: JusticeCaseState;
    basis: JusticeBasis;
    referredById: number;
    putterId?: number;
    accusedId?: number;
    otherPartyId?: number;
    orderId?: string;
    electionId?: number;
    holderId?: number;
    hrCaseId?: string;
    conductRecordId?: number;
    appealOfJudgmentId?: string;
    subjectKey: string;
    allegation: string;
    links: CaseLink[];
    hearingClosed: boolean;
    advocateId?: number;
    advocateState?: AdvocateState;
    advocateAnswers: boolean;
    calledId?: number;
    turn: number;
    turnDueAt?: string;
    turnFlaggedAt?: string;
    answerDueAt?: string;
    openedAt: string;
    lapseDueAt: string;
    pausedAt?: string;
    endedAt?: string;
    endReason?: CaseEndReason;
    endNote?: string;
}

/**
 * A bench draw. The case record shows the eligible COUNT and the drawn members only; the eligible ids are an audit
 * record (the export, and a gov:admin outside the case), absent everywhere else.
 */
export interface JusticeCaseDraw {
    id: string;
    caseId: string;
    drawNo: number;
    reason: DrawReason;
    eligibleCount: number;
    eligible?: number[];
    drawn: number[];
    recusedCount: number;
    drawnAt: string;
}

/** A judge's seat on a case (government_case_bench). */
export interface JusticeBenchSeat {
    id: string;
    caseId: string;
    memberId: number;
    positionId: number;
    holderId: number;
    drawId: string;
    seatedAt: string;
    leftAt?: string;
    leftReason?: BenchLeaveReason;
}

/** A hearing statement (government_case_statements); the text may change for 15 minutes only. */
export interface JusticeStatement {
    id: string;
    caseId: string;
    authorId: number;
    role: StatementRole;
    turn: number;
    body: string;
    createdAt: string;
    editedAt?: string;
}

/** A judgment (government_judgments): a draft until entered; a lapse is entered, not proven, with no body. */
export interface JusticeJudgment {
    id: string;
    caseId: string;
    state: JudgmentState;
    version: number;
    finding: JudgmentFinding;
    lapsed: boolean;
    appealOutcome?: AppealOutcome;
    body?: string;
    draftedBy?: number;
    enteredAt?: string;
    appealDueAt?: string;
    replacedByJudgmentId?: string;
    createdAt: string;
    updatedAt: string;
}

/** A judge's signature or signed dissent on one version (government_judgment_signatures). */
export interface JusticeSignature {
    id: string;
    judgmentId: string;
    memberId: number;
    version: number;
    kind: SignatureKind;
    dissent?: string;
    /** The office as signed (a snapshot). */
    officeLabel: string;
    signedAt: string;
}

export interface ServiceTypeConfig {
    id: number;
    name: string;
    icon: string;
    color: string;
    description?: string;
    isActive: boolean;
    /** Per-type Discord channel override (17–19 digit snowflake). When unset,
     *  notifications fall back to discordConfig.newRequestChannelId. */
    discordChannelId?: string;
}

export interface HydratedHRApplication {
    id: string;
    applicantName: string;
    applicantDiscordId: string;
    rsiHandle: string;
    status: ApplicationStatus;
    referralSource?: string;
    notes?: string;
    assignedRecruiterId?: number;
    assignedRecruiter?: User;
    linkedUserId?: number;
    createdAt: string;
    /** LWW ordering key for Phase 4 realtime single-row patches. */
    updatedAt?: string;
    /** The card's outcome (028: accepted, declined, withdrawn, closed, on_hold; null when open), where the read carried it. */
    outcome?: string | null;
    /** The case's kind (028: application, transfer, vetting, conduct), where the read carried it (the staff list). */
    kind?: string | null;
    vettingData?: any;
    interviews: HydratedHRInterview[];
    logs: any[];
}

export interface HydratedHRInterview {
    id: string;
    applicationId: string;
    templateId: number;
    template: HRInterviewTemplate;
    interviewerId: number;
    interviewer: User;
    panelMembers: User[];
    scheduledAt: string;
    completedAt?: string;
    overallNotes?: string;
    finalScore?: number;
    status: string;
    isRecommended?: boolean;
    responses: { questionId: number; responseBody: string; score: number }[];
    applicantName?: string;
    /** LWW ordering key for Phase 4 realtime single-row patches. */
    updatedAt?: string;
}

export interface HRInterviewTemplate {
    id: number;
    name: string;
    description: string;
    questions: HRInterviewQuestion[];
    updatedAt?: string;
}

export interface HRInterviewQuestion {
    id: number;
    templateId: number;
    questionText: string;
    orderIndex: number;
}

export interface JobPosting {
    id: string;
    title: string;
    department: string;
    description: string;
    requirements: string[];
    status: JobPostingStatus;
    createdAt: string;
    updatedAt?: string;
    /** Open to applications, or by nomination. */
    mode?: 'open' | 'nomination';
    /** Null = the position's open count. */
    seats?: number | null;
    closesAt?: string | null;
    commitment?: string | null;
    /** A position word for the reader, never a name. */
    readerLabel?: string | null;
    /** A legacy vacancy may name none; every new one names one. */
    positionId?: number;
    position?: PersonnelPosition;
    /**
     * The bar the vacancy inherits from its position, read live (checked); `requirements` above are the vacancy's own
     * lines, shown and never checked. Absent when it names no position; `unavailable` when it could not be read.
     */
    inheritedRequirements?: ConsoleBlock<import('./lib/structure/requirements.js').PositionBar>;
    /**
     * The viewer against that bar, the same check the stored score uses. Absent when nothing is checked (no position,
     * an unreadable bar, a bar with no parts).
     */
    viewerMatch?: { met: number; of: number; gaps: import('./lib/structure/requirements.js').RequirementGap[] };
}

export interface TransferRequest {
    id: string;
    userId: number;
    currentUnitId?: number;
    targetUnitId: number;
    targetUnit?: OrganizationalUnit;
    reason: string;
    status: TransferRequestStatus;
    adminNotes?: string;
    createdAt: string;
    updatedAt: string;
    user?: User;
}

export interface WikiPage {
    id: string;
    parentPageId: string | null;
    title: string;
    /** Never sent by a read (the tree, the page and the picker address pages by id). */
    slug?: string;
    /** The tree carries no body; the page's own read (`wiki_page`, WikiPageDetail) does, projected for its reader. */
    content?: any;
    classificationLevel: number;
    /**
     * The reader's place, never the stored order (which counts siblings the reader may not read). In their tree, the dense
     * rank of the stored orders of the siblings they see (0, 1, 2 …); listed apart (`elsewhere`), its place in that list by
     * title, after the tree's pages. The page's own read carries none.
     */
    sortOrder: number;
    /**
     * True when an ancestor of the page is one the reader may not read: the page is not in their tree but in one flat list
     * apart, sorted by title (Elsewhere in the wiki).
     */
    elsewhere?: boolean;
    limitingMarkers: LimitingMarker[];
    createdById?: number | null;
    updatedById?: number | null;
    createdBy?: User;
    updatedBy?: User;
    createdAt?: string;
    updatedAt: string;
    /** Readers flagged it out of date (stale_count > 0). */
    flagged?: boolean;
    // When true, the page cannot be re-parented (moved to a different parent
    // in the wiki tree). Sibling reordering is still permitted. Defaults to
    // false; pre-migration DBs return undefined which is treated the same.
    menuStructureLocked?: boolean;
    // The template and its fields, the page's own words, the reading time. Until then they are absent and a page reads
    // as plain.
    template?: WikiTemplate;
    summary?: string | null;
    coverImageUrl?: string | null;
    facts?: WikiFact[];
    doctrineStatus?: WikiDoctrineStatus | null;
    checkedAt?: string | null;
    checkedById?: number | null;
    /** The writer's override; else the words at WIKI_WORDS_PER_MINUTE. */
    readingMinutes?: number | null;
    /** A house rule (the page's own read): Show this in Help, Pin it to a screen, the answers it sits under. */
    showInHelp?: boolean;
    helpScreen?: string | null;
    helpAnswers?: string[];
    /** The start of the page's own words (at most 200 characters), for cards. */
    excerpt?: string;
    wordCount?: number;
}

/**
 * A page as one reader may read it (`wiki_page`): the tree's fields, the body projected for the reader (a link node leaves
 * live, withheld, removed or red: lib/db/wikiLinks.ts), the template fields, people by member id only (MemberChip), the two
 * counts and the viewer's own two marks. Missing, foreign and unreadable are ONE 404 (WIKI_GONE_WORDS).
 */
export interface WikiPageDetail extends Omit<WikiPage, 'sortOrder'> {
    content: unknown;
    createdAt: string;
    /** Who started the page and who last edited it (member ids; null when that member row is gone). */
    startedById: number | null;
    lastEditorId: number | null;
    /** The first three contributors by when they first wrote, and how many there are. */
    contributorIds: number[];
    contributorCount: number;
    helpedCount: number;
    staleCount: number;
    myMarks: { helped: boolean; stale: boolean };
    /** Linked from, its first page (the rest from `wiki_backlinks`), with the withheld count in place. */
    linkedFrom?: WikiBacklinksView;
    /** Linked from's Lessons: lessons linking here whose course the viewer may read by the catalogue rule. */
    linkedFromLessons?: WikiLessonBacklinks;
    /** Linked from's Operations: operations whose order or debrief links here that the viewer reads in full. */
    linkedFromOperations?: WikiOperationBacklinks;
    /** Linked from's Staff notes: members whose staff note links here, each only where the viewer could read that note. */
    linkedFromStaffNotes?: WikiStaffNoteBacklinks;
    /** Why readers flagged it out of date, newest first (at most WIKI_STALE_REASONS_SHOWN), to wiki:edit_page only; never who. */
    staleReasons?: WikiStaleReasonRow[];
    /** An onboarding page's path as this reader reads it (never a step they may not read; their own ticks only). */
    path?: WikiPathView;
}

/** One step of a path: a page the reader may read, linked from the path's body, with the reader's own tick. */
export interface WikiPathStep { id: string; title: string; template: WikiTemplate; minutes: number; done: boolean }
/** A path's steps in the body's order, and whether the reader marked the path complete (their own rows only). */
export interface WikiPathView { steps: WikiPathStep[]; complete: boolean }
/** One of the member's own drafts, as `wiki_drafts` lists it: no body. */
export interface WikiDraftSummary {
    id: string;
    /** The page it drafts, or null for a new page's draft. */
    pageId: string | null;
    /** A new page's parent, withheld (null) when the member may not read it. */
    parentPageId: string | null;
    title: string | null;
    template: WikiTemplate;
    /** The page's `updatedAt` the editor opened on (a page's draft only). */
    baseUpdatedAt: string | null;
    /** The classification its words were read at (045. */
    seen: { level: number; markerIds: number[] } | null;
    savedAt: string;
}
/** A draft with its body, projected for the member and its media signed. */
export interface WikiDraft extends WikiDraftSummary { content: unknown }
/** `wiki_drafts`: the member's own drafts they are shown, newest first; with `id` or `page`, that one with its body. */
export interface WikiDraftsView { drafts: WikiDraftSummary[]; draft?: WikiDraft | null }
/** Who else has a page's editor open (members who may edit and read it), as member ids for MemberChip. */
export interface WikiEditorsView { editorIds: number[] }

/** A page's two counts and the viewer's own two marks (`wiki:mark`, `wiki:unmark`): never who marked. */
export interface WikiMarksView {
    helpedCount: number;
    staleCount: number;
    myMarks: { helped: boolean; stale: boolean };
}

/** Why a reader flagged a page out of date (the reason sheet; skippable). */
export type WikiStaleReason = 'game_changed' | 'not_how_we_do_it' | 'specific';
export interface WikiStaleReasonRow { reason: WikiStaleReason | null; note: string | null }

/** One source of a page's Linked from (a page the viewer may read; other kinds join with their writers). */
export interface WikiBacklink { kind: 'page'; id: string; title: string; template: WikiTemplate; updatedAt: string }
/**
 * A page of Linked from, the most recently updated source first: the sources the viewer may read, and how many pages
 * they may not read link here. `next` is the cursor for `wiki_backlinks`.
 */
export interface WikiBacklinksView { items: WikiBacklink[]; withheld: number; next: string | null }
/**
 * One lesson of Linked from's Lessons group: a lesson holding a live link to the page whose course the viewer may read by
 * the catalogue rule; `required` when one of its links here is a reading card. A lesson of a course they may not read is
 * never sent and never counted.
 */
export interface WikiLessonBacklink { lessonId: number; title: string; courseId: string; courseTitle: string; required: boolean }
/** Linked from's Lessons, at most 20 with `more` the readable rest; Unavailable when it could not be read. */
export type WikiLessonBacklinks = { state: 'ok'; items: WikiLessonBacklink[]; more: number } | { state: 'unavailable' };

/**
 * An operation whose order (`order`) or debrief (`debrief`) links the page, sent only when the viewer reads that
 * operation in full (the Operations module's verdict: viewerCanSeeOperation, a draft and a PIN operation to their staff,
 * deputies and roster); any other is never sent and never counted.
 */
export interface WikiOperationBacklink { operationId: string; name: string; status: string | null; order: boolean; debrief: boolean }
/**
 * Linked from's Operations, at most 20 with `more` the readable rest of the rows read; `cut` when the read met its ceiling
 * with a row left (the list and `more` are then at least these); Unavailable when it could not be read.
 */
export type WikiOperationBacklinks = { state: 'ok'; items: WikiOperationBacklink[]; more: number; cut: boolean } | { state: 'unavailable' };

/**
 * A link in a plain text as one reader is sent it, in a projected link node's four shapes: live `{ kind, id, nid, title,
 * meta }`, red `{ kind: 'page', nid, label }`, removed `{ kind, nid, state: 'removed' }`, withheld `{ kind, nid }`.
 */
export interface WikiTextLink { kind: string; nid?: string; id?: string; title?: string; meta?: string | null; label?: string; state?: 'removed' }
/** A plain text as one reader reads it: its words and its links, in order (lib/wiki/textTokens.ts). */
export type WikiTextSegment = { text: string } | { link: WikiTextLink };
/** An operation's texts that hold links: the order's three and the debrief. */
export type OperationTextField = 'description' | 'situation' | 'roe' | 'aarSummary';
export type OperationTextLinks = Partial<Record<OperationTextField, WikiTextSegment[]>>;
/** The member record's two staff notes, each its own link source (lib/db/staffNoteLinks.ts). */
export type StaffNoteField = 'adminNotes' | 'personnelNotes';
export type StaffNoteLinks = Partial<Record<StaffNoteField, WikiTextSegment[]>>;
/**
 * A member whose admin notes (`admin`) or personnel notes (`personnel`) link the page, each note counted only where the
 * viewer could read it (the roster strip's rule, lib/db/userFilters.ts mayReadStaffNote); any other is never sent and never
 * counted.
 */
export interface WikiStaffNoteBacklink { memberId: number; name: string; admin: boolean; personnel: boolean }
/**
 * Linked from's Staff notes, at most 20 with `more` the readable rest of the rows read; `cut` when the read met its ceiling
 * with a row left (the list and `more` are then at least these); Unavailable when it could not be read.
 */
export type WikiStaffNoteBacklinks = { state: 'ok'; items: WikiStaffNoteBacklink[]; more: number; cut: boolean } | { state: 'unavailable' };

/** One entry of Wanted: red words from pages the viewer may read, how many of those pages, up to three named. */
export interface WikiWantedEntry { label: string; pageCount: number; sources: Array<{ id: string; title: string }> }
export interface WikiWantedView { entries: WikiWantedEntry[]; next: string | null }

/** One block of the Wiki home (`wiki_home`): its data, or Unavailable in words; each block fails alone. */
export type WikiHomeBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };
/**
 * A page as a home block names it (a page the viewer may read). `classified` when it has a level or a caveat: its title
 * and blurb are drawn out of a report's picture; absent otherwise.
 */
export interface WikiHomePageRef { id: string; title: string; template: WikiTemplate; classified?: true }
/**
 * The Wiki home (`wiki_home`), every block over the pages the viewer may read (the gate in SQL), so no block, list, count or
 * `more` depends on a page they may not read. Start here and Featured from the home config (a page they may not read leaves
 * nothing); What people use (the most helped, at most 5); Needs a person (pages flagged out of date, the top of Wanted,
 * reference pages unchecked for 90 days; each at most 5, `more` when there are others); the writers (each member with the
 * count of pages the viewer may read that they wrote, the most recent writer first).
 */
export interface WikiHomeView {
    startHere: WikiHomeBlock<(WikiHomePageRef & { blurb: string }) | null>;
    featured: WikiHomeBlock<Array<WikiHomePageRef & { blurb: string }>>;
    used: WikiHomeBlock<Array<WikiHomePageRef & { helpedCount: number }>>;
    needs: WikiHomeBlock<{
        flagged: Array<WikiHomePageRef & { staleCount: number }>; flaggedMore: boolean;
        wanted: WikiWantedEntry[]; wantedMore: boolean;
        unchecked: Array<WikiHomePageRef & { checkedAt: string | null }>; uncheckedMore: boolean;
    }>;
    writers: WikiHomeBlock<{ writers: Array<{ userId: number; pageCount: number; lastAt: string }>; more: boolean }>;
    /** The welcome words (a Tiptap document, its private media signed for this read), null when none are written. */
    welcome: WikiHomeBlock<unknown>;
}

export interface WikiSearchHit {
    id: string; title: string; template: WikiTemplate; level: number; caveatCodes: string[];
    headingId: string | null; heading: string | null; snippet: string;
}
/** A search's answer: `truncated` when more readable pages match than `cap`; no count of what the viewer may not read. */
export interface WikiSearchResult { pages: WikiSearchHit[]; truncated: boolean; cap: number; queryUsed: string }

/** What a page's delete would touch (`wiki_delete_preview`), behind the page's own gate. */
export interface WikiDeletePreviewView {
    linkedFrom: Array<{ id: string; title: string }>;
    linkedFromMore: number;
    /** Pages linking here the viewer cannot read, a count in its place. */
    withheld: number;
    hasChildren: boolean;
    cut: boolean;
    /** The staff notes linking here as Linked from's Staff notes reads them for this viewer (each note by its rule). */
    staffNotes: WikiStaffNoteBacklinks;
}

/**
 * Who could read a page at a level with these caveats: a count, member ids only to admin:user:manage_clearance, Clients left
 * out, each member's clearance as it reads (the lapse). `readers: null` when it could not count every member (`reason`).
 */
export interface WikiClassifyPreview {
    readers: number | null;
    reason?: 'cut' | 'unavailable';
    memberIds?: number[];
    memberIdsMore?: number;
    /** With a source and a target page: how many readers of the source cannot open the target. */
    cannotOpenTarget?: number;
}

/**
 * Before a lesson's author makes a page required reading, how many of the course's active enrolments cannot read it ("28 of
 * 34 enrolled students cannot read this page"). A count, never names; a warning, never a block. No number when the roster
 * window was cut or a read failed (`reason`), never a smaller one.
 */
export type WikiReadingCheck =
    | { enrolled: number; cannotRead: number }
    | { enrolled: null; cannotRead: null; reason: 'cut' | 'unavailable' };

/**
 * What a LIVE reading card (`wikireading`) carries beside the link's `title` and `meta`, read live for its reader: the
 * template, the doctrine status, the reading minutes (the writer's, else the words at 200 a minute) and the flagged
 * dot. No owner (a page has none). A card its reader may not read is the link's uniform withheld shape.
 */
export interface WikiReadingCardFacts {
    template: string;
    status: string | null;
    minutes: number;
    flagged: boolean;
}

/** One row of a page's infobox (wiki_pages.facts: at most 12; the server rebuilds each pair). */
export interface WikiFact {
    label: string;
    value: string;
}

/** A caveat as bundle v2 carries it: its code beside its name; an import matches the code first, then the name. */
export interface WikiExportCaveat {
    code: string | null;
    name: string;
}

export interface WikiExportPage {
    id: string;
    parentPageId: string | null;
    title: string;
    slug: string;
    content: any;
    classificationLevel: number;
    sortOrder: number;
    /** Bundle v1's caveats, by name (v2 carries `caveats`). */
    markerNames?: string[];
    /** Bundle v2: each caveat's code and name. */
    caveats?: WikiExportCaveat[];
    /** Bundle v2: the page's template (a v1 page imports as plain). */
    template?: WikiTemplate;
}

export interface WikiExportBundle {
    version: 1 | 2;
    exportedAt: string;
    sourceOrg: { id: string; name: string };
    wikiHomeConfig: WikiHomeConfig | null;
    pages: WikiExportPage[];
}

// --- Full-organization data export (server settings → self-hosted import) ---
// Streamable NDJSON: one header line then one `{ kind:'row', t, r }` line per row.
export interface OrgExportHeader {
    kind: 'header';
    version: number;
    exportedAt: string;
    sourceApp: string;
    sourceOrg: {
        name: string;
        slug: string;
        /**
         * Optional-module on/off state (`{ academy: true, marketplace: false, … }`).
         * Module toggles live on `organizations.features`, and that table is never
         * exported, so a destination has no other way to tell which modules the org
         * ran — without this every optional module comes up disabled after an import.
         * Allowlisted `enabled` bits only; see EXPORTED_FEATURE_MODULES.
         */
        features?: Record<string, boolean>;
    };
    /** FK-dependency order the importer must follow (parents before children). */
    tableOrder: string[];
    /** Per-table row counts — completeness check + progress denominator. */
    manifest: Record<string, number>;
}

/** org:export_begin's answer: the header, and the begun export's id, which every page shows and the file never holds. */
export type OrgExportBegun = OrgExportHeader & { exportId: string };

export interface OrgExportPage {
    table: string;
    rows: Record<string, unknown>[];
    /** Offset to request next; only meaningful when done === false. */
    nextOffset: number;
    done: boolean;
}

export type WikiImportMode = 'skip' | 'overwrite' | 'new';

export interface WikiImportResult {
    inserted: number;
    updated: number;
    skipped: number;
    /**
     * Present only when the caller asked for the home layout. False means the pages
     * imported but the home config was rejected and skipped — importWikiPages must not
     * fail an import whose page writes have already committed, so this is how the
     * partial outcome reaches the admin instead of being swallowed.
     */
    homeConfigApplied?: boolean;
    /**
     * Present when pages were reclassified (their level or caveats changed) after the import read them: those pages were
     * left as they were, nothing of them written.
     */
    changedMeanwhile?: number;
}

export interface DiscordRole {
    id: string;
    name: string;
    color: string;
}

/**
 * Foundation 03 — duty as a shift.
 *
 * `DutyMode` is the org's setting; v16.0 ships all four, each a superset of the one before. `DutyShiftWire`
 * is one member's availability row as the `duty` subset returns it — state and presence are computed
 * SERVER-SIDE (lib/duty.ts) so no client ever re-derives them from a timestamp except the Lease's own tick.
 * It never carries the heartbeat timestamp: `presence` is the coarse bucket, present only for dispatch-class
 * viewers, suppressed while tasked.
 */
export type DutyMode = 'off' | 'availability' | 'elements' | 'watches';

/**
 * Who answers a call is an element, a solo (one per live shift) or a crew. Each word mirrors a CHECK on
 * duty_elements or duty_element_members (lib/dutyCrew.ts holds the lists).
 */
export type DutyElementKind = 'solo' | 'crew';
/** A member's seat in an element; the lead is a flag beside it, so the lead may fly. */
export type DutySeat = 'pilot' | 'crew';
/** Why an element stood down: its last member left, its lead, a dispatcher, or the mode was lowered. */
export type DutyStandDownReason = 'empty' | 'lead' | 'dispatch' | 'mode';

export type DutyShiftState = 'available' | 'tasked' | 'lapsed';

export type DutyPresence = 'fresh' | 'quiet';

export type DutyEndedReason = 'off' | 'cleared' | 'expired';

export interface DutyShiftWire {
    id: string;
    userId: number;
    capability: string | null;
    startedAt: string;
    endsAt: string;
    toppedUpAt: string | null;
    endedAt: string | null;
    endedReason: DutyEndedReason | null;
    /** The officer who cleared it, present iff endedReason === 'cleared'. */
    clearedBy: number | null;
    state: DutyShiftState;
    presence?: DutyPresence;
}

/** The `duty` subset (and the slice of the boot bundle the header paints from). */
export interface DutyBoard {
    mode: DutyMode;
    /** THE one on-duty reading: live shifts, one per member; 0 when mode is off. */
    onDutyCount: number;
    /** Live + recently-lapsed rows; stripped to [] for a viewer without user:toggle_duty. */
    shifts: DutyShiftWire[];
    /** The board could not be read: nothing here is a reading (never "nobody on duty"). */
    unknown?: true;
    /** The mode is on but this viewer may not see the shift rows (`shifts` is empty for that reason). */
    shiftsWithheld?: true;
    /**
     * Elements mode and above: who answers a call, crews and solos (one solo per live shift). Absent below Elements.
     * Withheld (`elementsWithheld`, `elements` absent) for a viewer without user:toggle_duty or dispatch class, for a
     * Client by the Client ROLE ID whatever the role holds, and for everyone when the Client role cannot be placed.
     * `elementsUnknown`: the elements could not be read (never "no crews").
     */
    elements?: DutyElementWire[];
    elementsWithheld?: true;
    elementsUnknown?: true;
    /**
     * Watches mode: the viewer's OWN running or next held slot within 24 hours (self only, never another member's), with
     * the holders of the slots that hand over to it and from it on its line; absent when they hold none. Only for a
     * viewer who may read the cover (user:toggle_duty or the keeper's request:dispatch), never a Client by the Client
     * ROLE ID. `myWatchUnknown`: it could not be read (never "no watch").
     */
    myWatch?: DutyMyWatch;
    myWatchUnknown?: true;
}

/** Who holds a slot, as the cover draws it: a member by id (the chip reads the roster), or a former member's label. */
export type DutyWatchHolder = { id: number } | { former: string };

/** One slot that joins the viewer's watch on its line: `holder` null is Nobody yet. */
export interface DutyWatchHandover {
    holder: DutyWatchHolder | null;
}

/** The header's watch line (the board's `myWatch`). `before` / `after` null when no slot joins it there. */
export interface DutyMyWatch {
    id: string;
    capability: string | null;
    startsAt: string;
    endsAt: string;
    before: DutyWatchHandover | null;
    after: DutyWatchHandover | null;
}

/**
 * One slot on the cover. Never the tick's columns (reminded_at, gap_told_at), never a count per member. `gap`: no
 * live holder, or running while its holder is not on duty (Nobody yet). `takeAt`: from when Take is offered (an open
 * slot now, a held one 15 minutes in), null when it is not (covered, yours, or ended).
 */
export interface DutyCoverSlot {
    id: string;
    capability: string | null;
    startsAt: string;
    endsAt: string;
    holder: DutyWatchHolder | null;
    mine: boolean;
    gap: boolean;
    takeAt: string | null;
}

/**
 * `duty_cover` (user:toggle_duty or the keeper's request:dispatch; Client-refused by ROLE ID). Below Watches the mode
 * and nothing else. `unavailable`: it could not be read (never "no gaps"). `gaps` only on a complete read (`meta` not
 * saturated), else null.
 */
export type DutyCover =
    | { mode: Exclude<DutyMode, 'watches'> }
    | { mode: 'watches'; unavailable: true }
    | {
        mode: 'watches';
        unavailable?: undefined;
        timeZone: string;
        week: number;
        startsAt: string;
        endsAt: string;
        slots: DutyCoverSlot[];
        meta: ListMeta;
        gaps: number | null;
    };

/** Which part of duty a `duty_update` says moved (no id, no name): the board, or the cover. */
export type DutyUpdatePart = 'board' | 'cover';

/** One open member of an element, as the board carries it: the member is read through the shift (`shifts`). */
export interface DutyElementMemberWire {
    shiftId: string;
    seat: DutySeat;
    isLead: boolean;
}

/**
 * A crew's net, projected per viewer: its name only when the viewer can hear a standing or unit net of that name
 * (hearableNets), else the words "a net" with `heard: false`. `connected` rides only for a comms board viewer who can
 * hear it: the LiveKit room's count, null when it could not be read.
 */
export interface DutyElementNetWire {
    name: string;
    heard: boolean;
    connected?: number | null;
}

/** The hull an element flies (Fleet on, `fleet:view`): booked until `until`; `hull` null when the viewer may not see it. */
export interface DutyElementHullWire {
    until: string;
    hull: FleetHull | null;
}

export interface DutyElementWire {
    id: string;
    kind: DutyElementKind;
    /** A crew's callsign; a solo has none. */
    callsign: string | null;
    /** A crew's own; a solo's is its shift's (031: a solo stores none). */
    capability: string | null;
    members: DutyElementMemberWire[];
    /** Tasked: a responder row with this element on an active request (a solo: its member is tasked). */
    state: 'free' | 'tasked';
    /** When it stands down if nobody leaves first: its members' latest shift end. */
    standsDownAt: string | null;
    net: DutyElementNetWire | null;
    /** Present only with Fleet on and `fleet:view`; null when it holds no hull. */
    hull?: DutyElementHullWire | null;
}

/** `duty_mode_preview` (admin:config:branding): what lowering the mode would end, counted in SQL. */
export type DutyModePreview =
    | { unavailable: true }
    | { unavailable?: undefined; liveCrews: number; crewMembers: number; slotsNext7Days: number; openGaps: number };

/**
 * Toast severity — picks the visual treatment (accent stripe + icon tint)
 * and the auto-dismiss duration. Five-value vocabulary keeps the visual
 * surface consistent across the app.
 */
export type ToastVariant = 'success' | 'error' | 'warning' | 'info' | 'neutral';

export interface HydratedReputationHistoryEntry {
    id: number;
    userId: number;
    adminUserId: number;
    adminUser: User;
    changeDate: string;
    oldReputation: number;
    newReputation: number;
    reason: string;
}

export interface ApiKey {
    id: string;
    label: string;
    keyPrefix: string;
    createdAt: string;
    lastUsedAt?: string;
}

export interface TrustedIntelFeed {
    id: string;
    label: string;
    url: string;
    apiKey: string;
    lastSyncedAt?: string;
    syncReports: boolean;
    syncWarrants: boolean;
    syncBulletins: boolean;
    inboundMaxClearance: number;
}

export interface UnitPost {
    id: string;
    unitId: number;
    authorId: number;
    author?: User;
    content: string;
    createdAt: string;
    pinned: boolean;
}

// --- The member-facing unit page ---

/** How the viewer stands with the unit (lib/db/system.ts resolveUnitAccess; the feed's gate reads the same rule). */
export type UnitPageAccess = 'lead' | 'member' | 'overseer' | 'open' | 'outsider';

/** The unit's head: what the org chart already shows every member. */
export interface UnitPageHead {
    id: number;
    name: string;
    motto: string | null;
    description: string | null;
    logoUrl: string | null;
    bannerUrl: string | null;
    parentUnitId: number | null;
    isRestricted: boolean;
}

/** One operation the unit ran, through the viewer's own operations gate (the record's legs). */
/** A unit's concluded operation; `classified`: its name is drawn out of a report's picture. */
export interface UnitOperationRow { id: string; name: string; at: string; classified?: true }

/** One line of the lead's view: a member short of the bar of a seat they hold. Advice only: it refuses nothing. */
export interface UnitOwedRow {
    member: MemberChipData;
    position: { id: number; name: string };
    met: number;
    of: number;
    gaps: RequirementGap[];
}

/**
 * The `unit_page?id=` read (lib/db/unitPage.ts). An OUTSIDER of a restricted unit gets the head, the lead and the count:
 * no names, no feed, no hulls, no operations, no availability (every other key absent). Everyone else gets the page;
 * `hulls` rides only with Fleet on and fleet:view, `operations` only with Operations on and operations:view, `owes` only
 * for the lead or a unit manager (the editor's own rule), each absent otherwise. A section that could not be read is `{
 * state: 'unavailable' }`, never empty.
 */
export interface UnitPage {
    unit: UnitPageHead;
    access: UnitPageAccess;
    lead: RecordRead<MemberChipData | null>;
    memberCount: RecordRead<number>;
    members?: RecordRead<MemberChipData[]>;
    membersMeta?: ListMeta | null;
    availability?: { mode: DutyMode; onDuty: number | null; shifts: DutyShiftWire[]; unknown?: true; shiftsWithheld?: true };
    hulls?: RecordRead<FleetHull[]>;
    operations?: RecordRead<{ rows: UnitOperationRow[]; more: boolean }>;
    owes?: RecordRead<UnitOwedRow[]>;
    feed?: RecordRead<UnitPost[]>;
    may?: { post: boolean; moderate: boolean; edit: boolean };
}

export interface ClearanceHistoryEntry {
    id: number;
    userId: number;
    adminId: number;
    adminName: string;
    oldLevelId?: number;
    newLevelId?: number;
    oldLevelName?: string;
    newLevelName?: string;
    changesDescription: string;
    createdAt: string;
}

export interface VettingChecklist {
    rsiProfile: 'pending' | 'clear' | 'flagged';
    orgHistory: 'pending' | 'clear' | 'flagged';
    internalRecord: 'pending' | 'clear' | 'flagged';
    interview: 'pending' | 'clear' | 'flagged';
}

export interface VettingData {
    stage: string;
    checks: VettingChecklist;
    comments: Record<string, string>;
}

export type BulletinDuration = 0 | 15 | 30 | 60 | 120 | 240;

export interface IntelBulletin {
    id: string;
    organizationId: string;
    title: string;
    body: string;
    threatLevel: IntelThreatLevel;
    location: string | null;
    durationMinutes: BulletinDuration;
    expiresAt: string;
    classificationLevel: number;
    limitingMarkers: LimitingMarker[];
    createdById: number;
    createdByUser?: User;
    createdAt: string;
    sharedWithAllies?: boolean;
    sourceOrganizationId?: string | null;
    sourceBulletinId?: string | null;
    sourceOrganizationName?: string | null;
}

export interface WindowConfig {
    id: string;
    title: string;
    component: ReactNode;
    width: number;
    height: number;
    x: number;
    y: number;
    zIndex: number;
}

/**
 * The 16.0 shape `user:get_active_eam` still answers in. The live EAM is `LiveEam` below; nothing
 * new is written in this shape.
 */
export interface EAMData {
    message: string;
    timestamp: string;
}

// ── The emergency action message as a record ──────────────────────────
// A THREAD: its first send is the head (the band, the Discord message, the frozen recipient list);
// a second send within ten minutes is an `update` line; a stand-down is a `stand_down` line that
// rings again. Times are ISO strings. No per-recipient time exists anywhere.

/** A person named on an EAM, read when shown (never stored): a departed member reads as the spine's 'A former member'. */
export interface EamPerson { id: number | null; name: string }

/**
 * Who a thread reached: everyone, or one wing named by its unit, the name read when shown. `unitName`
 * is "A former unit" (lib/eam.ts EAM_FORMER_UNIT) once the unit is gone, and null when the name could
 * not be read now (the tag then says "Wing" alone, never a guessed name).
 */
export type EamReachTag = { kind: 'org' } | { kind: 'wing'; unitName: string | null };

/** One line of a thread. `at` is when the line was written; `rev` the revision it made (the head is 1). */
export interface EamLine { id: string; kind: EamLineKind; rev: number; body: string; templateKey: EamTemplateKey | null; sender: EamPerson; at: string }

/**
 * A thread as one member sees it (`eam_live`, the boot key `liveEams`). Only a member holding a recipient
 * row ever gets one. updatedAt the head's last line (= sentAt until an update or a stand-down); live the
 * server's answer at read time (lib/eam.ts eamIsLive); the client re-checks the clock; lines newest
 * first, at most EAM_LIVE_LINES_MAX; you the viewer's acknowledged revision (null = not acknowledged) and
 * whether they sent the head; acks acknowledged of recipients, the sender excluded; null = could not
 * count (never a guessed 0).
 */
export interface LiveEam {
    id: string;
    rev: number;
    sentAt: string;
    updatedAt: string;
    live: boolean;
    lines: EamLine[];
    stoodDown: { at: string; by: EamPerson; rev: number } | null;
    you: { ackedRev: number | null; sender: boolean };
    acks: { count: number; of: number } | null;
    /**
     * Whether the thread went to everyone or to one wing, for the composer's merge line only (a send
     * merges only into a thread of its own reach). Absent reads as everyone. Nothing on a recipient's
     * screen draws it.
     */
    reach?: EamReachKind;
    /**
     * Read as an allied guest of another org's joint operation (every person `Operation command`, `acks` null). Never a merge
     * or stand-down target in the reader's own composer; the takeover names the joint operation, not their org.
     */
    guest?: true;
}

/**
 * The composer's reach preflight (`broadcast:eam_reach`): counts only, never a member id or a
 * name (counted before, named after), and nothing about who has the app open. recipients people
 * other than the sender a send now would write a row for (the cap applied); overCap eligible
 * past EAM_RECIPIENT_CAP, counted and said; nets LiveKit only ("On a LiveKit net"); unreadable
 * is `unavailable`, never 0; noPushNoNet no push device and not on a net: counted, named only
 * after sending; live the thread a send now would update (the merge line), or null; standDown
 * the org's messages a stand-down may name now (not stood down, inside the window
 *                eam_stand_down accepts), newest first: the Stand down chip shows "while one of the
 *                sender's org's EAMs is live", so a sender who holds no row on one still finds it.
 */
export interface EamReach {
    recipients: number;
    overCap: number;
    push: { people: number; devices: number; configured: boolean };
    nets: { state: 'live'; people: number; complete: boolean; asOf: string } | { state: 'unavailable'; checkedAt: string } | { state: 'not_configured' };
    discord: { state: 'set'; channelName: string | null } | { state: 'not_set' } | { state: 'no_bot' };
    noPushNoNet: number;
    live: { eamId: string; sentAt: string; sender: EamPerson; headline: string; recipients: number } | null;
    standDown: EamStandDownTarget[];
    sentLastHour: number;
    checkedAt: string;
    /**
     * The sender's unit and every unit under it, the same counts for that side. Null (or absent) when
     * the sender sits in no unit: nothing is offered. `unavailable` when the wing could not be counted
     * (never a 0; `unitName` null when even the unit could not be read). `live` is the wing thread a
     * wing send now would update; the top-level `live` is only ever an everyone thread.
     */
    wing?: EamWingReach | null;
    /**
     * Asked from a live operation, the allied guests seated on it a send from it also reaches (counts only, on top of
     * `recipients`); `unavailable` when they could not be counted, never 0. Absent when no operation was named.
     */
    guests?: number | 'unavailable';
}

/** The wing side of the reach: counts only, as the everyone side. */
export type EamWingReach =
    /** `live`: the wing's merge target when it was read though the counts were not (absent: not known). */
    | { state: 'unavailable'; unitName: string | null; live?: EamReach['live'] }
    | {
        state: 'ready';
        unitName: string;
        recipients: number;
        overCap: number;
        push: EamReach['push'];
        nets: EamReach['nets'];
        noPushNoNet: number;
        live: EamReach['live'];
    };

/** A live message a stand-down may name: the thread, its first send and last line (ISO), its first sentence, how many it reached. */
export interface EamStandDownTarget { eamId: string; sentAt: string; updatedAt: string; headline: string; recipients: number; reach?: EamReachTag }

/** What a send did to Discord: the stored outcomes, plus `edited` for a merge. */
export type EamDiscordResult = EamDiscordOutcome | 'edited';

export interface EamSendResult { eamId: string; lineId: string; merged: boolean; replayed: boolean; rev: number; recipients: number; overCap: number; sentLastHour: number; discord: EamDiscordResult }
/** `replayed`: a retry of a stand-down that already happened (same requestId); nothing rang twice. */
export interface EamStandDownResult { eamId: string; rev: number; recipients: number; replayed: boolean; discord: EamDiscordResult }

/** One thread in OPERATE › Broadcasts (`eam_log`, 90 days, newest first). `acknowledged` null = could not count. */
export interface EamLogEntry {
    id: string;
    sentAt: string;
    sender: EamPerson;
    headline: string;
    lines: number;
    recipients: number;
    overCap: number;
    acknowledged: number | null;
    stoodDown: LiveEam['stoodDown'];
    live: boolean;
    discord: EamDiscordResult | null;
    /** everyone, or the wing it went to (the server always says; absent reads as everyone). */
    reach?: EamReachTag;
}
/**
 * `since`: the day the log began, while that is inside its 90 days; null once the log spans its full
 * 90 days, or when that day could not be read.
 */
export interface EamLogPage { entries: EamLogEntry[]; next: string | null; since: string | null }

/**
 * One member who has not acknowledged (`eam_delivery`): states only, no time. `net` is present only
 * for a `radio:manage` holder and only while the thread is live, read live and never stored. The "why"
 * words come from lib/eam.ts eamReasonOf over `push` / `app`.
 */
export interface EamDeliveryRow {
    userId: number;
    name: string;
    state: Exclude<EamDeliveryState, 'acknowledged'>;
    push: EamPushState;
    app: EamAppState;
    net?: { state: 'on'; label: string } | { state: 'off' } | { state: 'unknown' };
}
export interface EamDelivery { eam: EamLogEntry; counts: Record<EamDeliveryState, number>; rows: EamDeliveryRow[]; next: string | null; netsReadable: boolean; asOf: string }
/**
 * One thread whole: every line oldest first (the first send, its updates, the stand-down), each with its sender and
 * time. `total` is the thread's line count (the head's revision); fewer `lines` than that means the read stopped at
 * EAM_THREAD_LINES_MAX and the screen says how many it shows.
 */
export interface EamThread { eamId: string; lines: EamLine[]; total: number }

/**
 * `broadcast:eam`. `requestId` (a uuid) makes a retry a replay; a stale tab's `message` is read as `body` for 16.0.
 * `operationId`: sent from that live operation — a NEW head is linked to it and copied into its log.
 */
export interface EamSendPayload { body: string; templateKey?: EamTemplateKey; pingTarget?: string; requestId: string; operationId?: string; reach?: EamReachKind }
/** `broadcast:eam_stand_down` — never inferred from a message's text. */
export interface EamStandDownPayload { eamId: string; body?: string; requestId: string }
/** `broadcast:eam_ack` — the caller's own row only; the revision only ever rises, never past the thread's. */
export interface EamAckPayload { eamId: string; rev: number }
export interface EamAckResult { ackedRev: number; acks: { count: number; of: number } | null }
/** `broadcast:eam_receipt` — the app's own receipts, upgrade only. */
export interface EamReceiptPayload { eamId: string; state: 'delivered' | 'seen' }

/** The authed boot bundle's EAM keys: present only when the (non-Client) viewer has a live EAM, or its read failed. Never on `main`. */
export interface EamBootKeys { liveEams?: LiveEam[]; liveEamsUnavailable?: true }

/** The `eam_update` realtime payload (base channel): ids only, on a new thread, a merge and a stand-down. */
export interface EamUpdateSignal { eamId: string; rev: number }

/** The service worker's `postMessage` to every window of the origin (lib/eam.ts EAM_SW_MESSAGE). */
export interface EamSwMessage { type: 'myrsi:eam'; eamId: string }

export interface OrgMeta {
    memberCount: number;
    /** The plan facts (this and the next two, and gracePeriodEndsAt) are absent for a Client. */
    pricingTier?: string;
    subscriptionStatus?: string;
    memberLimit?: number | null;
    features?: Record<string, any>;
    /**
     * The org's system Client role id: `isClientTier(currentUser, orgMeta)`
     * (lib/clientTier.ts) compares the viewer's roleId to it to pick the client product —
     * the server's own client boundary (isClientCaller), not the name-derived tier. Null
     * on an org whose system roles could not be resolved.
     */
    clientRoleId?: number | null;
    /**
     * ISO timestamp at which the over-cap grace window expires. When the
     * org reverts to a tier whose member cap is below the current
     * member_count, this is set 14 days into the future. While this is in
     * the future the existing OrgCapEnforcementOverlay shows an admin-only
     * banner instead of the full-screen lockout. After it expires (or if
     * null), the lockout fires immediately. Cleared when the org drops
     * below cap or upgrades back. Null when no over-cap state exists.
     */
    gracePeriodEndsAt?: string | null;
    /**
     * Platform-operator org suspension. Informational here: a suspended org never
     * reaches the authed bundle, because api/query.ts refuses the boot and every
     * subset before any org data is read.
     */
    suspended: boolean;
    /**
     * The post-grace READ-ONLY LOCK, SERVER-derived by lib/db/organizations.ts
     * getOrgEnforcement from the same read the dispatcher gates writes on: the tier
     * has a member cap, memberCount is over it, and gracePeriodEndsAt is null or in
     * the past. The client no longer derives this for itself —
     * OrgCapEnforcementOverlay keys its post-grace states on it, so the lockout
     * screen and the 403 ORG_LOCKED a write receives cannot disagree. While locked,
     * POST /api/services refuses everything except sign-in/out, self-service
     * `user:*`, the ban-notice pair, bulk demote and a single-demotion
     * admin:update_user; GET reads are untouched.
     */
    isLocked: boolean;
    /** The grace deadline the org ran past; null when locked with no grace window ever set, or when not locked. */
    lockedSince: string | null;
}

/** Shape of the marketplace feature subtree in orgMeta.features */
export interface MarketplaceFeatureConfig {
    enabled?: boolean;
    cross_org_visible?: boolean;
    /** Members may see the marketplace but Clients are gated unless this is true/undefined. */
    client_visible?: boolean;
    /** Opt-in (default OFF) for mixed consideration: aUEC + item/commodity barter legs. */
    barter_enabled?: boolean;
}

/** Shape of the blueprint-manager feature subtree in orgMeta.features */
export interface BlueprintFeatureConfig {
    enabled?: boolean;
    /**
     * Members may see the Blueprints module but Clients are gated unless this is
     * true/undefined — mirrors MarketplaceFeatureConfig.client_visible. Note this
     * only hides the module from Clients; what a Client may see WHEN visible (the
     * craftable-item list, never owner identity) is a separate, server-enforced
     * split in lib/db/blueprints.ts.
     */
    client_visible?: boolean;
}

// ============================================================================
// MARKETPLACE & CONTRACTS
// ============================================================================

export type ListingKind = 'item' | 'service';
/**
 * item sell   : seller has the item, posting to sell
 * item buy    : buyer wants the item, posting a want-to-buy
 * service offer: provider can do work
 * service request: requester needs work done
 */
export type ListingType = 'sell' | 'buy' | 'offer' | 'request';
export type ListingVisibility = 'internal' | 'allied' | 'platform';
export type ListingStatus = 'draft' | 'active' | 'paused' | 'closed' | 'expired';
export type PriceType = 'fixed' | 'negotiable' | 'per_unit' | 'hourly';

export interface MarketplaceCategory {
    id: number;
    slug: string;
    name: string;
    parentId: number | null;
    listingKind: ListingKind | 'both';
    icon: string | null;
    sortOrder: number;
    active: boolean;
}

/** A listing's seller as any trader sees them. The trader record is stars, count and tier. */
export interface MarketplaceListingSeller {
    id: number;
    name: string;
    avatarUrl: string;
    rsiHandle: string;
}

export interface MarketplaceListingOrg {
    id: string;
    slug: string;
}

export interface MarketplaceListing {
    id: string;
    organizationId: string;
    /** Null on an org listing (036: the org is the seller; who listed it is listed_by_id). */
    sellerId: number | null;
    seller?: MarketplaceListingSeller;
    organization?: MarketplaceListingOrg;
    kind: ListingKind;
    listingType: ListingType;
    categoryId: number | null;
    category?: Pick<MarketplaceCategory, 'id' | 'slug' | 'name' | 'icon' | 'listingKind'>;
    title: string;
    description: string | null;
    quantity: number | null;
    quantityClaimed: number;
    priceUec: number | null;
    priceType: PriceType;
    location: string | null;
    tags: string[];
    visibility: ListingVisibility;
    status: ListingStatus;
    expiresAt: string | null;
    warehouseStockId: number | null;
    createdAt: string;
    updatedAt: string;
    /** Advertised non-cash barter legs (aUEC stays in priceUec). Empty/absent = cash-only. */
    considerations?: MarketplaceConsideration[];
}

/**
 * One non-cash leg of a mixed consideration (aUEC + items/commodities). The aUEC
 * leg is NOT a consideration row — it lives in the listing/contract price scalar.
 * A leg is free text (label only) OR pinned to a PLATFORM-GLOBAL catalog row
 * (qmCatalogId for items, commodityId for commodities) — never an org-scoped ref.
 */
export interface MarketplaceConsideration {
    id: string;
    componentType: 'item' | 'commodity';
    label: string;
    qmCatalogId: number | null;
    commodityId: number | null;
    quantity: number;
    notes: string | null;
    sortOrder: number;
    /** Resolved platform-catalog display name from the to-one embed, when pinned. */
    catalogName?: string | null;
}

/** Client-supplied shape when authoring/proposing a barter leg. */
export interface MarketplaceConsiderationInput {
    componentType: 'item' | 'commodity';
    label: string;
    qmCatalogId?: number | null;
    commodityId?: number | null;
    quantity: number;
    notes?: string | null;
}

export type ContractStatus = 'proposed' | 'accepted' | 'in_progress' | 'delivered' | 'completed' | 'cancelled';

export interface MarketplaceContract {
    id: string;
    listingId: string | null;
    /** 036: null on an org side, or once that side's member or org is gone (the partner keys SET NULL). */
    sellerId: number | null;
    sellerOrgId: string | null;
    buyerId: number | null;
    buyerOrgId: string | null;
    /** User id of the party who proposed the contract. The OTHER party accepts it. Null on legacy rows. */
    proposedById: number | null;
    kind: ListingKind;
    title: string;
    quantity: number | null;
    agreedPriceUec: number | null;
    termsNote: string | null;
    status: ContractStatus;
    proposedAt: string;
    acceptedAt: string | null;
    deliveredAt: string | null;
    completedAt: string | null;
    cancelledAt: string | null;
    cancelReason: string | null;
    warehouseStockId: number | null;
    createdAt: string;
    updatedAt: string;
    // Hydrated relations (populated where fetched)
    seller?: MarketplaceListingSeller;
    buyer?: MarketplaceListingSeller;
    /** Agreed non-cash barter legs, frozen at propose time (aUEC stays in agreedPriceUec). */
    considerations?: MarketplaceConsideration[];
    /**
     * What a cancel would do now, in the server's words (lib/marketplace.ts cancelOutcomeOf); null when it cannot be
     * cancelled. Set by the one-contract read.
     */
    cancelOutcome?: { outcome: 'release' | 'delivered_stand' | 'unwind'; words: string } | null;
    /**
     * Why the next stage cannot be delivered now (a build's stage while the seller's Blueprints is off: either side may
     * cancel), in the server's words; null when nothing holds it. Set by the one-contract read.
     */
    deliveryBlocked?: { code: 'BUILDS_OFF'; words: string } | null;
}

export interface MarketplaceRating {
    id: number;
    contractId: string;
    /** 036: null once the member is gone; the rated side may be an org (ratee_org_id). */
    raterId: number | null;
    rateeId: number | null;
    raterRole: 'buyer' | 'seller';
    stars: 1 | 2 | 3 | 4 | 5;
    feedback: string | null;
    createdAt: string;
}

/**
 * Reputation tier derived from rating count + average stars. Display-only —
 * stored values are always avgStars + ratingCount + contractsCompleted.
 */
export type MarketplaceRepTier = 'initiate' | 'registered' | 'bonded' | 'guild_master';

// ============================================================================
// BLUEPRINT MANAGER
// ============================================================================

/**
 * A blueprint a member owns, registered to the org. `offersCrafting` is the
 * opt-in that exposes the ITEM (never the owner) to Clients via CraftableItem.
 */
export interface Blueprint {
    id: number;
    ownerId: number;
    /** Optional pin to the shared quartermaster_catalog (platform or org-custom). */
    qmCatalogId: number | null;
    /** Denormalised at write time so the entry renders with Quartermaster off. */
    itemName: string;
    category: string | null;
    notes: string | null;
    offersCrafting: boolean;
    createdAt: string;
    updatedAt: string;
    /** Hydrated where fetched — omitted entirely on Client-facing reads. */
    owner?: MarketplaceListingSeller;
}

/**
 * The Client-facing projection of the registry: a distinct craftable item with
 * NO owner identity attached. Built by a separate query (not a filtered
 * Blueprint) so there is no owner field to forget to strip.
 */
export interface CraftableItem {
    qmCatalogId: number | null;
    itemName: string;
    category: string | null;
    /**
     * False when the VIEWER is the only member offering this item. A request may
     * only be raised against somebody else (createBlueprintRequest refuses a
     * self-request), so the UI renders the item without a request button rather
     * than hiding it — hiding it made a member's own offer look like it had not
     * saved at all.
     */
    requestable: boolean;
    /** True when the viewer is one of the members offering this item. */
    offeredByYou: boolean;
}

/**
 * open      — raised, unclaimed. The only state a crafter may claim from.
 * claimed   — a crafter has taken it (crafter_id set). May be released back to open.
 * ready     — crafter says the item is made and ready to hand over.
 * delivered — crafter says it has been handed over.
 * completed — REQUESTER confirmed receipt. Terminal.
 * cancelled — killed before completion, by the requester or blueprint:manage.
 */
export type BlueprintRequestStatus = 'open' | 'claimed' | 'ready' | 'delivered' | 'completed' | 'cancelled';

export interface BlueprintRequest {
    id: number;
    requesterId: number;
    /** Null until claimed. The first point a requester learns who owns the blueprint. */
    crafterId: number | null;
    /** Provenance only; null if the registry entry was since removed. */
    blueprintId: number | null;
    qmCatalogId: number | null;
    /** Frozen at request time — survives the registry entry changing or vanishing. */
    itemName: string;
    quantity: number;
    materialsNote: string | null;
    offerPriceUec: number | null;
    status: BlueprintRequestStatus;
    claimedAt: string | null;
    readyAt: string | null;
    deliveredAt: string | null;
    completedAt: string | null;
    cancelledAt: string | null;
    cancelReason: string | null;
    createdAt: string;
    updatedAt: string;
    // Hydrated relations (populated where fetched)
    requester?: MarketplaceListingSeller;
    crafter?: MarketplaceListingSeller;
}

// ============================================================================
// FINANCES (ORG TREASURY / BANK LEDGER)
// ============================================================================

export interface FinancesFeatureConfig {
    enabled?: boolean;
}

export type TreasuryAccountType = 'general' | 'reserve' | 'project' | 'ops';

export interface TreasuryAccount {
    id: number;
    organizationId: string;
    name: string;
    type: TreasuryAccountType;
    description: string | null;
    /** The in-game alt this account's aUEC sits in (an RSI handle), or null = not named yet. */
    gameHandle: string | null;
    balanceCached: number;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
}

export type LedgerEntryType = 'deposit' | 'withdrawal' | 'transfer' | 'payout' | 'adjustment';
/** Money a module expects to come in. */
export type LedgerEntryStatus = 'pending' | 'confirmed' | 'rejected' | 'reversed' | 'receivable' | 'collected';

/** Minimal counterparty projection joined in ledger queries. */
export interface LedgerCounterparty {
    id: number;
    name: string;
    avatarUrl: string;
    rsiHandle: string;
}

export interface LedgerEntry {
    id: string;
    organizationId: string;
    accountId: number;
    entryType: LedgerEntryType;
    amount: number;          // signed aUEC integer
    status: LedgerEntryStatus;
    memo: string | null;
    counterpartyUserId: number | null;
    counterparty?: LedgerCounterparty;
    counterpartyText: string | null;
    /** One of the nine, or null = Unsorted. */
    category: LedgerCategory | null;
    /** What produced the entry — the spine's subject pair. Null on hand-written entries. */
    source: LedgerSource | null;
    sourceId: string | null;
    /** The operation it settled (FK ON DELETE SET NULL — a purged op clears it, `sourceId` keeps the id). */
    operationUuid: string | null;
    /**
     * Set on the server when the viewer may not see the op this row belongs to. The op link, the payee and the batch
     * id were removed; the amount and category stay.
     */
    operationWithheld?: boolean;
    /** On the desk, a settlement payout whose line was marked paid by hand before the operation settled. */
    paidByHand?: boolean;
    /** Set on the server: the member took their own request back before an officer decided it. `status` stays `rejected`
     *  (the column's word), no approver is named, and every screen says withdrawn, never declined. */
    withdrawnByMember?: boolean;
    relatedInventoryId: number | null;
    relatedEntryId: string | null;
    transferGroupId: string | null;
    createdByUserId: number;
    createdBy?: LedgerCounterparty;
    approvedByUserId: number | null;
    approvedBy?: LedgerCounterparty;
    approvedAt: string | null;
    notes: string | null;
    createdAt: string;
    updatedAt: string;
}

/** A capped list with its exact size — the desk's pending entries and the receivables (`finances` bundle). */
export interface LedgerEntryPage {
    entries: LedgerEntry[];
    /** Exact count of matching rows; `entries.length < total` means the list was capped. */
    total: number;
}

export interface FinancesOverview {
    accounts: TreasuryAccount[];
    /** Every account's balance, archived ones included (held money never leaves the total). */
    totalBalance: number;
    pendingDepositsCount: number;
    pendingDepositsAmount: number;
    pendingWithdrawalsCount: number;
    pendingWithdrawalsAmount: number;
    thirtyDayNet: number;
    recentEntries: LedgerEntry[];
}

// ---------------------------------------------------------------------------
// The reads behind the treasury screens (api/query.ts subsets finance_ledger, finance_position, finance_my,
// finance_member, finance_books; lib/db/financePosition.ts). Every figure is a FinanceBlock: the value read, or
// `unavailable` — never a zero or an empty list for "could not tell". Every ledger row in them has passed
// lib/db/ledgerRedaction.ts for the reader.
// ---------------------------------------------------------------------------

/** A figure read on its own: its value, or `unavailable` (the read failed, or came back over its cap). */
export type FinanceBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** The ledger's status filter: one status, or `booked` (confirmed or reversed — the rows a balance sums). */
export type LedgerStatusFilter = LedgerEntryStatus | 'booked';
/** The ledger's category filter: one of the nine, or `unsorted`. */
export type LedgerCategoryFilter = LedgerCategory | 'unsorted';

/** Where a ledger page stopped: the last row's sort time (created, or booked in booking order) and id, verbatim. */
export interface LedgerCursor {
    before: string;
    beforeId: string;
    /** Booking order only: the account's balance after the NEXT older entry, carried to the next page. */
    balance?: number;
}

/** `finance_ledger` — one page of the ledger, filtered in SQL. */
export interface LedgerPage {
    /** Newest first, in `order`. A settlement batch or a transfer is never split across pages. */
    entries: LedgerEntry[];
    /** Exactly how many rows match the filter (a head count on the same query). */
    total: number;
    /** The cursor for the next page, or null when the page reaches the end. */
    next: LedgerCursor | null;
    /** The other half of every reversal the page cut in two (the original, or its correction). */
    partners: LedgerEntry[];
    /** `created` (created_at, id) or `booking` (approved_at, id — one account, booked entries, no other filter). */
    order: 'created' | 'booking';
    /** Booking order only, and only when it could be read consistently: the account's balance after each entry, by id. */
    balanceAfter?: Record<string, number>;
    /** Present when the read carried a search (`q`): the text as matched, and how far it reached. */
    search?: LedgerSearchFacts;
}

/** What a ledger search covered (lib/db/ledgerSearch.ts). */
export interface LedgerSearchFacts {
    /** The text, trimmed, as the server matched it. */
    q: string;
    /** Some rows could not be searched (a read failed, or too many members named): never read as a confident "no matches". */
    partial: boolean;
    /** The desk (finance:approve) searched every row whole; anyone else searched what they can see. */
    everything: boolean;
    /** Present only when partial: why, so the screen can offer the next step (a longer search, or Try again). */
    gaps?: LedgerSearchGap[];
}

/**
 * Why a ledger search was partial: `names` it named more members than it searches (a longer search names fewer), `reads` a
 * read failed (it may pass on a second try), `operations` the ledger names more operations than one search judges. None
 * depends on the text of a row the reader may not see.
 */
export type LedgerSearchGap = 'names' | 'reads' | 'operations';

/** One account inside the held figure: every account, archived ones flagged (their money is still held). */
export interface TreasuryHeldAccount {
    id: number;
    name: string;
    type: TreasuryAccountType;
    gameHandle: string | null;
    balance: number;
    isActive: boolean;
}

/**
 * One line of money already promised out (pending withdrawals and payouts). A settlement's payouts are one line per
 * operation; an operation the reader may not see keeps its amount and count and loses its id.
 */
export interface FinanceCommitment {
    entryType: 'withdrawal' | 'payout';
    /** What produced it; null = written by hand on the treasury (a withdrawal request). */
    source: LedgerSource | null;
    /** An operation's payouts: the operation, when the reader may see it (or, for the desk, the id it kept). */
    operationId: string | null;
    /** Its name, only when the reader may see the operation (the op gate, for the desk too); else null. */
    operationName: string | null;
    operationWithheld: boolean;
    /** The operation has since been deleted (its link cleared; its payouts are still owed). */
    operationDeleted: boolean;
    entries: number;
    /** A magnitude (money going out). */
    total: number;
    oldest: string;
}

/** What the booked set moved in one category (the nine, or `unsorted`); magnitudes. */
export interface FinanceRollupLine {
    category: LedgerCategory | 'unsorted';
    moneyIn: number;
    moneyOut: number;
    entries: number;
}

/** One ISO week (its Monday, UTC) of the comb. A week with nothing booked reads zero: the read found none. */
export interface FinanceWeek {
    week: string;
    moneyIn: number;
    moneyOut: number;
    net: number;
    entries: number;
}

/** A sum of rows and how many there were. */
export interface MoneyCount {
    amount: number;
    entries: number;
}

/** `finance_position` (finance:view) — the Treasury and Committed screens' figures. Available = held − committed. */
export interface FinancePosition {
    held: FinanceBlock<{ total: number; accounts: TreasuryHeldAccount[] }>;
    committed: FinanceBlock<{ total: number; lines: FinanceCommitment[] }>;
    /** Held minus committed; unavailable when either is. Never stored. */
    available: FinanceBlock<number>;
    /** Deposits waiting to be matched: how many, their sum, the oldest. */
    depositsWaiting: FinanceBlock<MoneyCount & { oldest: string | null }>;
    /** The last 30 days of the booked set, per category (transfers aside). */
    whereItWent: FinanceBlock<{ since: string; lines: FinanceRollupLine[] }>;
    /** In minus out over the same 30 days (the same read as whereItWent). */
    thirtyDayNet: FinanceBlock<number>;
    /** The last eight ISO weeks, oldest first, the current week last. */
    comb: FinanceBlock<{ weeks: FinanceWeek[] }>;
}

/** One member's money (`finance_my` for oneself, `finance_member` for the desk). */
export interface FinanceMoney {
    /** Pending payouts naming the member: what the org owes them. */
    owedToMe: FinanceBlock<MoneyCount & { latestAt: string | null }>;
    /** Confirmed deposits naming the member, all time. */
    paidIn: FinanceBlock<MoneyCount>;
    /** The member's own pending deposits (claims) and withdrawal requests, each summed as a magnitude. */
    waiting: FinanceBlock<{ claims: MoneyCount; requests: MoneyCount; oldest: string | null }>;
    /** Every entry naming the member or written by them, newest first, 25 a page, with the exact total. */
    entries: FinanceBlock<{ rows: LedgerEntry[]; total: number; next: LedgerCursor | null }>;
}

/** An account a member may record a deposit into or request a withdrawal from (no balance). */
export interface DepositTarget {
    id: number;
    name: string;
    type: TreasuryAccountType;
    gameHandle: string | null;
    /**
     * The viewer's booked deposits on this account: the deposit reference's sequence (lib/depositReference.ts). The dialog
     * mints with it and sends it back as `referenceSeq`, so the reference it showed is the one the server stores.
     */
    referenceSeq: number;
}

/** `finance_my` — the member's own money, readable under either preset (no finance:view needed). */
export interface FinanceMy extends FinanceMoney {
    /** The active accounts, only for a holder of finance:deposit or finance:withdraw_request; null for anyone else. */
    depositTargets: FinanceBlock<DepositTarget[]> | null;
    /** How many members can confirm a deposit (finance:approve holders, an exact head count). */
    confirmers: FinanceBlock<number>;
    /** Whether the Member set reads the ledger (open books): what the Money section's visibility line says. */
    ledgerOpenToMembers: FinanceBlock<boolean>;
    /**
     * Summary only's totals and categories, for a reader under that preset (never a finance:view holder) on the first
     * page of the read. Null for anyone else; unavailable when the preset could not be told.
     */
    booksSummary?: FinanceBlock<FinanceBooksSummary> | null;
    /**
     * The org slug the deposit reference is minted from (lib/depositReference.ts), so the dialog shows the reference
     * before the member pays. Only with depositTargets; null when it could not be read (own reference only).
     */
    referenceSlug: string | null;
}

/**
 * What a member under Summary only reads of the org's money. The org's figures and the category roll-up only: no entry,
 * no name, no account and no operation, and how many entries are not theirs, so the count stays honest.
 */
export interface FinanceBooksSummary {
    held: FinanceBlock<number>;
    committed: FinanceBlock<number>;
    available: FinanceBlock<number>;
    whereItWent: FinancePosition['whereItWent'];
    thirtyDayNet: FinanceBlock<number>;
    comb: FinancePosition['comb'];
    /** Every ledger entry in the org that is not this member's, an exact count. */
    otherEntries: FinanceBlock<number>;
}

/** `finance_desk_member` (finance:approve) — what waits on the desk for one member, filtered in SQL. */
export interface FinanceDeskForMember {
    deskPending: LedgerEntryPage;
    deskPendingMeta: ListMeta;
    deskReceivables: LedgerEntryPage;
    deskReceivablesMeta: ListMeta;
}

/** `finance_treasurers`: who keeps the treasury, capped (`more`: there may be others). */
export interface FinanceTreasurers {
    treasurers: FinanceBlock<{ people: Array<{ id: number; name: string; avatarUrl: string | null }>; more: boolean }>;
}

/** Another permission set that reads the ledger, with how many live members are on it. */
export interface FinanceReadingSet {
    roleId: number;
    name: string;
    members: number;
}

/** `finance_books` (finance:manage) — who sees the money (1m). */
export interface FinanceBooks {
    /** The system Member set: holding finance:view `open_books`; else with the switch on `summary_only`, off `officers_only`. */
    memberSet: FinanceBlock<{ roleId: number; preset: 'open_books' | 'summary_only' | 'officers_only' }>;
    /** Every other set that grants finance:view (the Client set never), with its live members. */
    otherReadingSets: FinanceBlock<FinanceReadingSet[]>;
    /** Exact head counts of who holds each money permission (the gate's answer). */
    holders: {
        view: FinanceBlock<number>;
        deposit: FinanceBlock<number>;
        approve: FinanceBlock<number>;
        manage: FinanceBlock<number>;
    };
    /** The viewer may change the preset (admin:config:roles, through the roles editor). */
    mayChange: boolean;
    /** The account a completed client job's fee lands on (null; none chosen, nothing is booked). */
    serviceFeeAccount: FinanceBlock<number | null>;
}

/** An operation ready to settle (`finances` bundle, finance:manage): Concluded, not settled, visible to the reader. */
export interface ReadyToSettleOp {
    id: string;
    name: string;
    settleReadyAt: string;
    tracksUec: boolean;
    totalUec: number | null;
    totalCosts: number;
    /** A classified operation (lib/operations/classified.ts); its name is drawn out of a report's picture. */
    classified?: true;
}

/** `treasuryReadyOps` — the ready list, oldest first, capped, with its exact size. */
export interface ReadyToSettlePage {
    ops: ReadyToSettleOp[];
    total: number;
}

// ============================================================================
// QUARTERMASTER (ORG INVENTORY / ARMOURY)
// ============================================================================

export interface QuartermasterFeatureConfig {
    enabled?: boolean;
}

export type QmCatalogCategory = 'weapon' | 'armor' | 'component' | 'consumable' | 'misc';
export type QmCatalogSource = 'platform' | 'custom';

export interface QmCatalogItem {
    id: number;
    organizationId: string | null;
    slug: string;
    name: string;
    category: QmCatalogCategory;
    subcategory: string | null;
    attributes: Record<string, any>;
    source: QmCatalogSource;
    thumbnailUrl: string | null;
    wikiUrl: string | null;
    // Richer item info, populated for platform (UEX-sourced) rows; null/false for
    // org-custom rows. Surfaced to tenants for display + armory faceting.
    sizeLabel: string | null;
    companyName: string | null;
    quality: number | null;
    isVehicleItem: boolean;
    gameVersion: string | null;
    color: string | null;
    createdAt: string;
    updatedAt: string;
}

// ---------------------------------------------------------------------------
// Academy (LMS) — courses run as sessions/cohorts, nested curriculum, enrolments
// ---------------------------------------------------------------------------
export type AcademyCourseStatus = 'draft' | 'pending_approval' | 'published' | 'archived';
export type AcademyCourseAccess = 'open' | 'gated';
/** How a course is run: scheduled cohort sessions, evergreen self-paced (enrol anytime), or just an assessment (033). */
export type AcademyCourseDelivery = AcademyDelivery;
export type AcademySessionStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
export type AcademyEnrollmentStatus = 'enrolled' | 'in_progress' | 'completed' | 'withdrawn';
export type AcademyEnrollmentSource = 'self' | 'assigned';
export type AcademyOutcomeVerdict = 'competent' | 'not_yet_competent';
/** A learner's answer to a dated run, and what the run's instructor marked (033; lib/academy.ts). */
export type AcademyEnrollmentRsvp = AcademyRsvp;
export type AcademyEnrollmentAttendance = AcademyAttendance;

/** What a course asks of a learner (033): 017's kinds for a position, advice only. */
export interface AcademyCourseRequirement {
    id: string;
    courseId: string;
    kind: PositionRequirementKind;
    certificationId: number | null;
    specialisationId: number | null;
    tenureDays: number | null;
}

/** "Prepares for": a lesson and a competency of the same course it teaches. */
export interface AcademyLessonOutcomeLink {
    lessonId: number;
    outcomeId: number;
}

/** A member's wish to hear when a course opens (no run) or before a run (033). The member's own. */
export interface AcademyCourseWatch {
    id: string;
    courseId: string;
    sessionId: string | null;
    createdAt: string;
}

/** A member's note on a lesson (033): theirs alone, never read by an instructor or officer, never exported. */
export interface AcademyLessonNote {
    lessonId: number;
    body: string;
    updatedAt: string;
}

/** Minimal user projection joined into academy rows (instructor / student / assessor). */
export interface AcademyUserRef {
    id: number;
    name: string;
    avatarUrl: string;
    rsiHandle: string;
}

/** Certification a course awards on certified completion (minimal projection). */
export interface AcademyCertRef {
    id: number;
    name: string;
    icon: string | null;
    imageUrl: string | null;
}

/** One holder of a certification, for the Learning-Manager reporting view. The
 *  server read stays identity + award-metadata minimal; rank/unit are enriched
 *  on the client from the already-loaded roster. `awardedByName` is null for
 *  system/manual awards with no recorded awarder. */
export interface AcademyCertHolder {
    userId: number;
    name: string;
    avatarUrl: string;
    rsiHandle: string;
    awardedAt: string | null;
    awardedByName: string | null;
}

/** Result of the "students holding a certification" report (academy:manage). */
export interface AcademyCertHoldersReport {
    certification: AcademyCertRef;
    holders: AcademyCertHolder[];
}

export interface AcademyLesson {
    id: number;
    moduleId: number;
    title: string;
    content: string | null;
    videoUrl: string | null;
    sortOrder: number;
    estimatedMinutes: number | null;
}

export interface AcademyModule {
    id: number;
    courseId: string;
    title: string;
    description: string | null;
    sortOrder: number;
    lessons: AcademyLesson[];
}

export interface AcademyOutcome {
    id: number;
    courseId: string;
    title: string;
    description: string | null;
    sortOrder: number;
    required: boolean;
}

export interface AcademyCourse {
    id: string;
    organizationId: string;
    title: string;
    description: string | null;
    icon: string | null;
    imageUrl: string | null;
    status: AcademyCourseStatus;
    access: AcademyCourseAccess;
    /** Cohort (scheduled sessions) or self-paced (evergreen, one implicit session). */
    delivery: AcademyCourseDelivery;
    certificationId: number | null;
    certification: AcademyCertRef | null;
    /** Who it is for (033): a unit and a minimum rank, both advice; hydrated by the course reads. */
    unitId?: number | null;
    minRankId?: number | null;
    requirements?: AcademyCourseRequirement[];
    createdBy: number;
    approvedBy: number | null;
    publishedAt: string | null;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
    /** Assigned curriculum authors (hydrated on detail reads). */
    instructors: AcademyUserRef[];
    /** Nested curriculum (hydrated on detail reads). */
    modules: AcademyModule[];
    outcomes: AcademyOutcome[];
    /** Count of scheduled/active sessions (hydrated on list reads). */
    sessionCount?: number;
    /**
     * Approval history, newest first. Hydrated ONLY for this course's instructors
     * and academy:manage holders — see getCourseDetail's reviewsFor option. It is
     * absent (undefined) on every other read, including the member catalogue, and
     * that default-deny is deliberate: these notes are a manager's written critique
     * of an instructor's work.
     */
    reviews?: AcademyCourseReview[];
}

/** An ask's state; `closed` (033): the run ended, the course was archived or the member left before a decision. */
export type AcademyRequestStatus = AcademyRequestState;

/**
 * A member asking for a place on a session they were not assigned to. Kept out of
 * academy_enrollments deliberately — a "requested" enrolment would consume session
 * capacity and would be visible to six paths that assume every row is a real place.
 */
export interface AcademyEnrollmentRequest {
    id: string;
    organizationId: string;
    sessionId: string;
    studentId: number;
    student: AcademyUserRef | null;
    status: AcademyRequestStatus;
    /** Optional note from the member. Plain text, length-capped server-side. */
    message: string | null;
    decidedBy: number | null;
    decidedByName: string | null;
    decisionReason: string | null;
    decidedAt: string | null;
    createdAt: string;
    /** Context projection for the queues (never a second round trip per row). */
    courseTitle?: string | null;
    sessionTitle?: string | null;
    startsAt?: string | null;
}

/** Rows returned by the Learning-Manager reports (academy:manage). */
export interface AcademyCompletionRow {
    enrollmentId: string;
    studentId: number;
    studentName: string;
    rsiHandle: string;
    courseTitle: string;
    sessionTitle: string;
    completedAt: string | null;
    certifiedByName: string | null;
}

export interface AcademyCourseActivityRow {
    courseId: string;
    courseTitle: string;
    status: AcademyCourseStatus;
    delivery: AcademyCourseDelivery;
    sessions: number;
    enrolled: number;
    inProgress: number;
    completed: number;
    awaitingCertification: number;
}

export interface AcademyCourseActivityReport {
    courses: AcademyCourseActivityRow[];
    totalEnrollments: number;
    /** True when the enrolment scan hit its cap — the numbers below are a floor. */
    truncated: boolean;
}

export interface AcademyTranscriptRow {
    enrollmentId: string;
    courseTitle: string;
    sessionTitle: string;
    status: AcademyEnrollmentStatus;
    enrolledAt: string;
    completedAt: string | null;
    lessonsCompleted: number;
    lessonsTotal: number;
    outcomes: Array<{ title: string; verdict: AcademyOutcomeVerdict | null }>;
}

export interface AcademyTranscript {
    member: AcademyUserRef;
    rows: AcademyTranscriptRow[];
    certifications: Array<{ id: number; name: string; awardedAt: string | null }>;
}

/** One approve/reject decision on a course submission. */
export interface AcademyCourseReview {
    id: number;
    courseId: string;
    decision: 'approved' | 'rejected';
    /** Plain text. Mandatory on a rejection, optional on an approval. */
    note: string | null;
    reviewedBy: number;
    reviewer: AcademyUserRef | null;
    createdAt: string;
}

export interface AcademySession {
    id: string;
    organizationId: string;
    courseId: string;
    /** Course title projection for list rendering. */
    courseTitle: string | null;
    title: string;
    status: AcademySessionStatus;
    startsAt: string | null;
    endsAt: string | null;
    location: string | null;
    capacity: number | null;
    enrollmentOpen: boolean;
    /** True for the hidden auto-managed session that backs a self-paced course. */
    isImplicit: boolean;
    createdBy: number;
    createdAt: string;
    updatedAt: string;
    /** Assigned session instructors (hydrated on detail reads). */
    instructors: AcademyUserRef[];
    /** Current enrolment count (hydrated for capacity display). */
    enrollmentCount: number;
    /** Schedule projection only (getMyAcademySchedule): is the VIEWER on this run? */
    viewerEnrolled?: boolean;
    /** Schedule projection only: the owning course's access mode, so the schedule can
     *  say whether the viewer may join themselves or must be assigned. */
    courseAccess?: AcademyCourseAccess;
}

export interface AcademyLessonProgress {
    id: number;
    enrollmentId: string;
    lessonId: number;
    completedBy: number;
    completedAt: string;
}

export interface AcademyOutcomeResult {
    id: number;
    enrollmentId: string;
    outcomeId: number;
    verdict: AcademyOutcomeVerdict;
    assessedBy: number;
    assessedAt: string;
    /** What it was based on (033): a not yet carries one; a competent may. */
    note?: string | null;
}

export interface AcademyEnrollment {
    id: string;
    organizationId: string;
    sessionId: string;
    studentId: number;
    student: AcademyUserRef | null;
    source: AcademyEnrollmentSource;
    status: AcademyEnrollmentStatus;
    assignedBy: number | null;
    recommendedBy: number | null;
    recommendedAt: string | null;
    certifiedBy: number | null;
    completedAt: string | null;
    /** The award act's own stamp: completed with these null is NOT AWARDED. */
    awardedAt?: string | null;
    awardedBy?: number | null;
    rsvp?: AcademyEnrollmentRsvp | null;
    rsvpAt?: string | null;
    attendance?: AcademyEnrollmentAttendance | null;
    presentMinutes?: number | null;
    attendanceBy?: number | null;
    attendanceAt?: string | null;
    /**
     * The run's roster only: whether a recommendation would be accepted (lib/academy.ts readyToRecommend, the
     * server's own rule on both recommend paths), so the grid's "Recommend N" counts what the server takes.
     */
    readyToRecommend?: boolean;
    enrolledAt: string;
    /** Curriculum + competency detail (hydrated on the student/instructor detail view). */
    lessonProgress: AcademyLessonProgress[];
    outcomeResults: AcademyOutcomeResult[];
    /** Session/course context projection for "My Sessions" rows. */
    sessionTitle?: string | null;
    courseTitle?: string | null;
    /** Owning course id. Resolved by attachEnrollmentContext on the way to courseTitle
     *  and lessonsTotal; surfaced so the catalogue can mark courses you are already in
     *  and a notification can deep-link to the course. No extra query. */
    courseId?: string | null;
    /** Curriculum progress projection (hydrated in the my-academy bundle only). */
    lessonsTotal?: number;
    lessonsCompleted?: number;
}

export type QmLocationType = 'hangar' | 'ship' | 'station' | 'custom';

export interface QmLocation {
    id: number;
    organizationId: string;
    name: string;
    type: QmLocationType;
    parentId: number | null;
    description: string | null;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
    /** The game catalogue location this place is pinned to (null = kept as typed). */
    platformLocationId?: number | null;
    /** The pinned catalogue location's path ("Stanton > Crusader > …"), when pinned. */
    platformPath?: string | null;
    /** Archived places leave every picker; history keeps them. */
    archivedAt?: string | null;
    /** The hull a ship place is; null while none is named, or while the read withholds it (a hull gone Private, retired, or its owner out). */
    userShipId?: number | null;
    /** That hull's own name and its model, the place's one word about it (no owner). */
    hull?: { id: number; name: string | null; model: string | null } | null;
    /** This place names a hull the read could not check, so it is withheld: never "no hull named". Absent otherwise. */
    hullUnread?: boolean;
}

/** What still references a place — an archive is refused while any count is above zero. */
export interface PlaceUsage {
    /** Warehouse stock lines at the place holding or reserving units. */
    stockRows: number;
    /** Quartermaster items at the place (not archived, on hand). */
    qmItems: number;
    /** Quartermaster issuances of items at the place that are requested or out. */
    openIssuances: number;
    /** Warehouse withdrawal requests on stock at the place that are pending or approved. */
    openRequests: number;
    /** Open asks of the members for kit to land at the place. */
    openKitAsks: number;
    /** Open asks of the members on a stock line at the place, empty or not. */
    openStockAsks: number;
}

/**
 * An org place as the `places` subset returns it. `usage` is there only on a read that asked for
 * it (`usage=1`) from a caller holding org:places:manage — the places panel. Every other read
 * leaves it out.
 */
export interface OrgPlace extends QmLocation {
    usage?: PlaceUsage;
}

/** A hull booking. One airframe cannot be held twice in the same window — Postgres refuses it. */
export type FleetBookingHolderKind = 'operation' | 'owner_reserved' | 'element' | 'loan';
/** It ends 'declined' or 'lapsed' (or is withdrawn. */
export type FleetBookingState = 'requested' | 'held' | 'cancelled' | 'released' | 'declined' | 'lapsed';
export interface FleetBooking {
    id: string;
    userShipId: number | null;
    holderKind: FleetBookingHolderKind;
    holderId: string;
    startsAt: string;
    endsAt: string;
    state: FleetBookingState;
    endedAt: string | null;
    endedReason: string | null;
    createdBy: number | null;
    createdAt: string;
}

export type QmCondition = 'pristine' | 'used' | 'damaged' | 'broken';

export interface QmInventoryItem {
    id: number;
    organizationId: string;
    catalogId: number | null;
    catalog?: Pick<QmCatalogItem, 'id' | 'slug' | 'name' | 'category' | 'subcategory' | 'thumbnailUrl' | 'sizeLabel' | 'companyName' | 'isVehicleItem' | 'quality' | 'attributes'>;
    customName: string | null;
    locationId: number | null;
    location?: Pick<QmLocation, 'id' | 'name' | 'type'>;
    condition: QmCondition;
    acquiredAt: string;
    notes: string | null;
    isArchived: boolean;
    // Computed from movements — server-side aggregate (v_qm_inventory_with_qty, summed in SQL)
    quantityOnHand: number;
    quantityOnIssue: number;
    /**
     * Of what is on hand, how much is sold and held for a buyer (036 quantity_held); the armoury reads carry it,
     * absent where a line was not read through them. An issue never takes it (036's issue functions refuse).
     */
    quantityHeld?: number;
    /** When a person last touched this line — its newest movement that is not an era entry. */
    lastCountedAt?: string | null;
    createdAt: string;
    updatedAt: string;
}

/**
 * `era_wipe` / `era_restore` are an era start's and its undo's entries (lib/logistics/rules.ts). `sale` / `sale_reversal` are a
 * Marketplace stage's delivery from the armoury and its reversal (lib/marketplace.ts QM_SALE_REASONS).
 */
export type QmMovementReason = 'initial' | 'issue' | 'return' | 'adjust' | 'loss' | 'destruction' | 'era_wipe' | 'era_restore' | 'sale' | 'sale_reversal' | 'supply' | 'transfer';

export interface QmInventoryMovement {
    id: string;
    organizationId: string;
    inventoryId: number;
    delta: number;
    reason: QmMovementReason;
    actorUserId: number;
    relatedIssuanceId: number | null;
    notes: string | null;
    createdAt: string;
}

/**
 * A quartermaster said no, with the reason the member reads; the kit was out when an era began, no mark on the record.
 * lib/logistics/rules.ts QM_ISSUANCE_STATUSES mirrors 019's CHECK.
 */
export type QmIssuanceStatus = 'requested' | 'active' | 'returned' | 'written_off' | 'declined' | 'wiped';
export type QmOutcome = 'returned_on_time' | 'returned_late' | 'returned_damaged' | 'lost' | 'destroyed_in_action';

/** Minimal user projection for issuance queries. */
export interface QmUserRef {
    id: number;
    name: string;
    avatarUrl: string;
    rsiHandle: string;
}

/** Per-member rollup of open (requested + active) issuances. */
export interface QmMemberRecord {
    user: QmUserRef;
    active: QmIssuance[];
    requested: QmIssuance[];
    overdueCount: number;
    totalQuantity: number;
}

export interface QmIssuance {
    id: number;
    organizationId: string;
    inventoryId: number;
    inventory?: Pick<QmInventoryItem, 'id' | 'customName'> & { catalog?: Pick<QmCatalogItem, 'name' | 'category'> };
    issuedToUserId: number;
    issuedTo?: QmUserRef;
    quantity: number;
    status: QmIssuanceStatus;
    requestedAt: string | null;
    issuedAt: string | null;
    dueBackAt: string | null;
    returnedAt: string | null;
    returnedQuantity: number | null;
    outcome: QmOutcome | null;
    requestedByUserId: number | null;
    requestedBy?: QmUserRef;
    issuedByUserId: number | null;
    issuedBy?: QmUserRef;
    closedByUserId: number | null;
    closedBy?: QmUserRef;
    notes: string | null;
    /** The operation the kit is for — its uuid (operation_uuid; the bigint operation_id is dead). */
    operationId: string | null;
    /**
     * True when the kit names an operation this viewer may not see (or one the gate could not decide): the uuid is
     * withheld (`operationId` null) on the SERVER, as the ledger withholds its op link (lib/db/kitOps.ts).
     */
    operationWithheld?: true;
    /**
     * The line's place, on the Q-Record's rows only (`qm_record`; its gate is already self or qm:manage), never on a queue,
     * overdue or member list. null; the line has no place. Absent: it could not be read, or not this read.
     */
    place?: QmHeldPlace | null;
    /** Why a quartermaster declined it (status `declined` only), and when. */
    declineReason: string | null;
    declinedAt: string | null;
    /** The era whose start closed it as wiped (status `wiped` only). */
    wipedEraId: number | null;
    /** The latest chase, and how many there were. */
    lastChasedAt: string | null;
    chaseCount: number;
    isOverdue: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface QmOverview {
    totalItems: number;
    distinctSkus: number;
    itemsOnIssue: number;
    overdueCount: number;
    pendingRequests: number;
    /** Who holds what is the quartermasters' — empty for a viewer without qm:manage. */
    recentIssuances: QmIssuance[];
}

/** Low-stock summary row of the retired qm:list_low_stock. */
export interface QmLowStockRow {
    inventoryId: number;
    name: string;
    quantityOnHand: number;
    quantityOnIssue: number;
    locationName: string | null;
    catalogId: number | null;
    thumbnailUrl: string | null;
}

// --- Warehouse (Bulk Commodity) Types ---

export type WarehouseCatalogCategory = 'ore' | 'refined' | 'fuel' | 'rmc' | 'munition' | 'consumable' | 'misc';

export interface WarehouseCatalogItem {
    id: number;
    organizationId: string;
    name: string;
    category: WarehouseCatalogCategory;
    qualityLabel: string | null;
    unit: string;
    description: string | null;
    archivedAt: string | null;
    /** The org's own price of one unit, in aUEC; null = not priced. Set by hand only. */
    pricePerUnitUec?: number | null;
    priceSetAt?: string | null;
    /** The platform commodity this line is keyed to, or null (an org line — "Link to the catalogue"). */
    platformCommodityId?: number | null;
    /** What the game catalogue says of a keyed line; null on an org line; absent on a write's echo. */
    catalogue?: WarehouseCatalogueFacts | null;
    createdAt: string;
    updatedAt: string;
}

/** The game catalogue's facts about a commodity line (public catalogue data, UEX). */
export interface WarehouseCatalogueFacts {
    /** The catalogue's own name for the commodity. */
    name: string;
    /** UEX's sell price per unit, aUEC; null when the catalogue has none. A suggestion, never the org's price. */
    sellPerUnitUec: number | null;
    refinable: boolean;
    illegal: boolean;
    /** Volatile in quantum or over time. */
    volatile: boolean;
}

export interface WarehouseLocationRef {
    id: number;
    name: string;
    type: string;
}

export interface WarehouseStock {
    id: number;
    organizationId: string;
    catalogId: number;
    catalog?: WarehouseCatalogItem;
    locationId: number;
    location?: WarehouseLocationRef;
    notes: string | null;
    quantityOnHand: number;
    quantityReserved: number;
    /** The level kept of this line; null = "No level" (never short). */
    minLevel?: number | null;
    /** The newest movement a person made on it (era entries aside); null = never counted. */
    lastCountedAt?: string | null;
    createdAt: string;
    updatedAt: string;
}

/** `era_wipe` / `era_restore` are an era start's and its undo's entries. */
export type WarehouseMovementReason =
    | 'initial' | 'adjust' | 'restock'
    | 'withdraw_sale' | 'withdraw_craft' | 'withdraw_transport' | 'withdraw_other'
    | 'transfer_in' | 'transfer_out'
    | 'loss' | 'destruction'
    | 'era_wipe' | 'era_restore'
    | 'supply';

export interface WarehouseUserRef {
    id: number;
    name: string;
    avatarUrl: string | null;
}

/**
 * Embedded stock summary attached to movements / withdrawal requests so
 * consumers don't need the full warehouseStock context array to look up
 * commodity name, quality, unit, location.
 */
export interface WarehouseStockEmbed {
    id: number;
    catalogId: number;
    catalog?: Pick<WarehouseCatalogItem, 'id' | 'name' | 'category' | 'qualityLabel' | 'unit'>;
    location?: WarehouseLocationRef;
    /** Present on withdrawal-request joins (via v_warehouse_stock_with_qty); omitted on movement joins. */
    quantityOnHand?: number;
}

export interface WarehouseMovement {
    id: string;
    organizationId: string;
    stockId: number;
    delta: number;
    reason: WarehouseMovementReason;
    actorUserId: number;
    actor?: WarehouseUserRef;
    stock?: WarehouseStockEmbed;
    relatedRequestId: string | null;
    relatedMovementId: string | null;
    relatedContractId: string | null;
    notes: string | null;
    createdAt: string;
}

export type WarehouseRequestStatus = 'pending' | 'approved' | 'denied' | 'fulfilled' | 'cancelled';
export type WarehouseReasonCategory = 'sale' | 'craft' | 'transport' | 'other';

export interface WarehouseRequest {
    id: string;
    organizationId: string;
    stockId: number;
    stock?: WarehouseStockEmbed;
    /** Null on an allied org's kit ask: the asker is an org, never a member of ours. */
    requestedByUserId: number | null;
    requestedBy?: WarehouseUserRef;
    /** An allied org's kit ask, whoever reads it (its org may be withheld from the reader). */
    orgAsk?: boolean;
    /**
     * On an allied org's kit ask, the asking org and the label our queue names it by (its name when it asked); both null to
     * a reader that org is withheld from.
     */
    requesterOrgId?: string | null;
    requesterLabel?: string | null;
    requestedQuantity: number;
    reasonCategory: WarehouseReasonCategory;
    reasonNotes: string | null;
    status: WarehouseRequestStatus;
    approvedByUserId: number | null;
    approvedAt: string | null;
    approvedQuantity?: number | null;
    fulfilledMovementId: string | null;
    fulfilledAt: string | null;
    /** Why it was denied (status `denied` only). */
    denialReason: string | null;
    /** On a part approval, why the rest was not approved (never set on a denied request). */
    approvalReason?: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface WarehouseOverview {
    totalStocks: number;
    totalOnHand: number;
    totalReserved: number;
    /** Commodity lines with nothing on hand. Exact. */
    lowStockCount: number;
    openRequestCount: number;
    /** The org's catalogue lines (a head count), so a failed bundle is never read as an empty catalogue. */
    catalogueCount: number;
}

// --- Logistics — the spine's reads. The server shapes every one of them per viewer. ---

/** One line below its level: a kit item at a place, or a commodity line. */
export interface LogisticsShortRow {
    /** The quartermaster_levels row (kit) or the warehouse_stock row (commodity). */
    refId: number;
    placeId: number;
    placeName: string;
    catalogId: number | null;
    itemName: string;
    /** The commodity line's unit ("SCU"); null for kit. */
    unit: string | null;
    held: number;
    minLevel: number;
}

/** `logistics_short?kind=` — worst first; `total` is the exact number of short lines past the cut. */
export interface LogisticsShortList {
    kind: 'kit' | 'commodity';
    rows: LogisticsShortRow[];
    total: number;
    /** Lines of this kind with a level set at all: 0 means "no levels yet", never "every level is met". */
    levelled: number;
    meta: ListMeta;
}

/** A member's Q-Record counts: outcomes, never a score. `back` = on time + late + damaged + written off. */
export interface QmRecordCounts {
    onTime: number;
    late: number;
    damaged: number;
    writtenOff: number;
    /** Closed by an era start: no mark. */
    wiped: number;
    holding: number;
    overdue: number;
}

export interface QmRecordEraCounts extends QmRecordCounts {
    /** The era the kit was issued in (1 = before any era). */
    era: number;
}

/** A read that could not be completed says so — never a zero or an empty list. */
export type LogisticsRead<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** The era as a member reads it (`logistics_era`). */
export interface LogisticsEraSummary {
    id: number;
    number: number;
    name: string;
    startedAt: string;
    reversedAt: string | null;
    /** Until when the start can be undone — present only for a live era that still can be. */
    undoableUntil: string | null;
}

/** What starting an era would do: the confirm's figures, and the start's staleness check (019 logistics_era_counts). */
export interface LogisticsEraFigures {
    /** The number the next era takes. */
    era: number;
    kit_lines: number;
    kit_units: number;
    stock_lines: number;
    stock_units: number;
    /** SCU held over SCU lines only. */
    scu: number;
    issuances: number;
    withdrawals: number;
    listings: number;
}

export interface LogisticsEraState {
    /** The current era: the newest live one, or era 1 (no row). */
    current: { number: number; name: string | null; startedAt: string | null };
    /** Every era the org started, newest first (reversed ones included, marked). */
    eras: LogisticsEraSummary[];
    /**
     * admin:data:era holders only: what a start would do now (send `figures` back as the start's `expected`, as they
     * are) and the phrase that confirms it: the same shape as a STALE_COUNT refusal's data.
     */
    figures?: LogisticsRead<{ figures: LogisticsEraFigures; phrase: string }>;
}

/** A member's own kit (`qm_mine`): no permission needed, Clients refused. */
export interface QmMine {
    /** Out now (active), asked for (requested), and closed in the last 90 days (with their reasons). */
    issuances: LogisticsRead<QmIssuance[]>;
    counts: LogisticsRead<{ lifetime: QmRecordCounts; byEra: QmRecordEraCounts[] }>;
    era: LogisticsRead<LogisticsEraState['current']>;
    /** The unit asks this member filed, newest first, at most ten (a decline's words behind them). */
    unitAsks: LogisticsRead<QmOwnUnitAsk[]>;
}

/** A place as PlaceLabel draws it (a held line's, on the Q-Record). */
export interface QmHeldPlace { name: string; path: string | null }

export type QmUnitAskStatus = 'requested' | 'issued' | 'declined' | 'withdrawn' | 'wiped';

/** One line of a unit's ask: what each member is to get. */
export interface QmUnitAskLine { inventoryId: number; name: string; quantityEach: number }

/** The fields every read of a unit's ask carries. */
export interface QmUnitAskBase {
    id: string;
    unitId: number;
    /** null: the unit could not be named. */
    unitName: string | null;
    reason: string;
    /** As kit reads do: withheld from a viewer who may not see the operation (`operationWithheld`, lib/db/kitOps.ts). */
    operationId: string | null;
    operationWithheld?: true;
    dueBackAt: string | null;
    createdAt: string;
}

/** `qm_mine`: an ask as its asker sees it. */
export interface QmOwnUnitAsk extends QmUnitAskBase {
    status: QmUnitAskStatus;
    declineReason: string | null;
    decidedAt: string | null;
    lines: QmUnitAskLine[];
}

/** `qm_unit_asks`: a line against the shelf. `free` is on hand less held; null figures could not be read. */
export interface QmUnitAskQueueLine extends QmUnitAskLine {
    free: number | null;
    needed: number | null;
    enough: boolean | null;
}

/** `qm_unit_asks` (qm:manage): an open ask on the quartermaster's block. */
export interface QmUnitAskRow extends QmUnitAskBase {
    requestedBy?: QmUserRef;
    /** Live members of the unit now: not actively banned, Clients aside. null: could not be read, or past UNIT_ASK_MEMBERS_MAX. */
    members: number | null;
    /** Who of them the press would issue to: a live kit suspension aside. Each line's `needed` is over these. null: could not be read. */
    issuable: number | null;
    lines: QmUnitAskQueueLine[];
    /** Every line covers everyone the press would issue to. null when any figure is unknown: never "enough" on a guess. */
    enough: boolean | null;
}

export interface QmUnitAskQueue { rows: QmUnitAskRow[]; meta: ListMeta }

/** The two stores' words for one rebuild line, as `logistics_short` names them. */
export type LogisticsSupplyStore = 'kit' | 'commodity';
export type LogisticsSupplyOfferStatus = 'offered' | 'received' | 'declined' | 'withdrawn';

/** One live offer on a supply ask, as a manager of that store reads it. */
export interface LogisticsSupplyOffer {
    id: string;
    askId: string;
    /** Null: the member's row went (the key SET NULLs); a member gone has their live offers closed first. */
    memberId: number | null;
    member?: QmUserRef;
    quantity: number;
    createdAt: string;
}

/** An open line the org asks members to bring (`logistics_supply`). */
export interface LogisticsSupplyAsk {
    id: string;
    store: LogisticsSupplyStore;
    itemName: string;
    /** Kit: the catalogue row and the place it is asked at, as a kit short row's catalogId and placeId. */
    catalogId: number | null;
    /** Commodity: the stock line, as a commodity short row's refId. */
    stockId: number | null;
    placeId: number | null;
    placeName: string | null;
    /** The commodity line's unit ("SCU"); null for kit. */
    unit: string | null;
    quantityWanted: number;
    createdAt: string;
    /** The viewer's own live offer on it. */
    myOffer: { id: string; quantity: number } | null;
    /** A manager of this store only. The key is absent for anyone else: others read only their own. */
    offers?: LogisticsSupplyOffer[];
}

/** One of the viewer's own offers, whatever became of it: a decline's words are read here, behind the notice's link. */
export interface LogisticsSupplyOwnOffer {
    id: string;
    askId: string;
    itemName: string;
    placeName: string | null;
    unit: string | null;
    quantity: number;
    status: LogisticsSupplyOfferStatus;
    declineReason: string | null;
    createdAt: string;
    updatedAt: string;
}

/** One item or commodity at a place, its lines summed; `unit` null for kit. An item and a count, never a member or an issuance. */
export interface StoreHeldLine { name: string; quantity: number; unit: string | null }

/** `op_kit` (qm:manage), one row per member of the host's roster: on issue for this operation or not, and nothing of what they hold. */
export interface OpKitMember { id: number; name: string; avatarUrl: string | null; onIssue: boolean }
export interface OpKit {
    /** The host's live members on the roster, Clients aside, over every page. */
    total: number;
    /** Of those, how many have nothing on issue naming this operation, over every page. */
    unequipped: number;
    /** This page, at most 200: those not on issue first, then by name. */
    rows: OpKitMember[];
    from: number;
    next: number | null;
}

/**
 * `op_local_stock?kind=`, gated as `logistics_short` is. `located: false`: the operation names no catalogue place (free text or nothing).
 * `places`: the org's places pinned there. `more`: lines past the 20 sent.
 */
export type OpLocalStock =
    | { kind: LogisticsSupplyStore; located: false }
    | { kind: LogisticsSupplyStore; located: true; places: number; lines: StoreHeldLine[]; more: number };

/** `logistics_supply?kind=`: gated as `logistics_short` is, kit on qm:view, commodity on warehouse:view, each with its module. */
export interface LogisticsSupplyList {
    kind: LogisticsSupplyStore;
    /** Open asks, oldest first. */
    asks: LogisticsSupplyAsk[];
    meta: ListMeta;
    /** A manager only: the live offers' window across `asks`; saturated means an ask may hold more than it lists. */
    offersMeta?: ListMeta;
    mine: LogisticsSupplyOwnOffer[];
}

/** One withdrawal's load, `warehouse:get_haul`. */
export interface WithdrawalHaulRow {
    requestId: string;
    /** The load: a line in SCU hauls its quantity. Null: any other unit, which no figure turns into SCU, and the row says so; never 0. */
    scu: number | null;
    /** Whole runs of the class, rounded up. Null: the load or the class is not known. */
    runs: number | null;
}

/** `warehouse:get_haul`: counts only. No hull's name, no owner. */
export interface WithdrawalHaul {
    rows: WithdrawalHaulRow[];
    /** The largest cargo class on the register (private hulls left out). `data: null`: no cargo hull there. Absent: Fleet is off. */
    haulClass?: LogisticsRead<{ name: string; capacity: number } | null>;
    /** Flyable hulls of that class. Absent: Fleet is off, or the viewer has no fleet:view. */
    crew?: LogisticsRead<{ flyable: number }>;
}

/** A Q-Record history cursor: strictly older than (issuedAt, id). */
export interface QRecordCursor { before: string; beforeId: number }

/** `qm_record?member=` — self or qm:manage; ONE 404 for everything else. */
export interface QRecord {
    subject: { id: number; name: string; avatarUrl: string | null; joinedAt: string | null };
    counts: LogisticsRead<{ lifetime: QmRecordCounts; byEra: QmRecordEraCounts[] }>;
    holding: LogisticsRead<QmIssuance[]>;
    /** Closed lines, newest issue first; `next` is null only when the history is complete. */
    history: LogisticsRead<{ rows: QmIssuance[]; next: QRecordCursor | null }>;
    eras: LogisticsRead<LogisticsEraSummary[]>;
}

/** The operation a kit request names, as this viewer may see it. */
/**
 * The operation a waiting kit request names: named (the viewer may see it), restricted (the viewer may not), or
 * unknown (it could not be read). `classified`: a named classified operation, its name drawn out of a report's
 * picture.
 */
export type QmQueueOperation =
    | { visible: true; id: string; name: string; scheduledStart: string | null; classified?: true }
    | { visible: false }
    | { visible: 'unknown' };

/** One waiting kit request on the quartermasters' queue (`qm_queue`). */
export interface QmQueueRow {
    issuance: QmIssuance;
    /** The requester's counts (never a score); null when they could not be read. */
    requesterCounts: QmRecordCounts | null;
    /** On hand on the request's own line (one condition) now. */
    onShelf: number | null;
    /** Of those, sold and held for a buyer: an issue never takes them. */
    heldForBuyer?: number;
    /**
     * What is held of the item at the line's place, every condition line summed: the figure the level is kept against
     * (019 logistics_short's rule), so "below level" is heldAtPlace < level. null when it could not be read.
     */
    heldAtPlace: number | null;
    /** The level kept of the item there (null = no level, or not read). */
    level: number | null;
    operation: QmQueueOperation | null;
}

export interface QmQueue { rows: QmQueueRow[]; total: number }
export interface QmOverdueList { rows: QmIssuance[]; total: number }

/** One kit line on the shelf at a place (`qm_shelf?place=`). */
export interface QmShelfLine {
    inventoryId: number;
    catalogId: number | null;
    name: string;
    category: QmCatalogCategory | null;
    subcategory: string | null;
    condition: QmCondition;
    onHand: number;
    onIssue: number;
    lastCountedAt: string | null;
    /** A consumable never shows an "out" count. */
    isConsumable: boolean;
    /**
     * What is held of this item at the place, its condition lines summed (the figure the level is kept against, as on
     * the short list); null when the shelf was cut at its cap.
     */
    heldAtPlace: number | null;
    /** The level kept of this item at the place (shared by its condition lines); null = no level. */
    level: number | null;
}

export interface QmShelf { placeId: number; lines: QmShelfLine[]; meta: ListMeta }

export type LogisticsMovementKind = 'kit' | 'commodity' | 'craft';

/** One ledger line (`logistics_movements`): append-only, never editable. */
export interface LogisticsMovementRow {
    kind: LogisticsMovementKind;
    id: string;
    at: string;
    reason: string;
    /** Units moved (signed); for a craft, the quantity delivered. */
    delta: number | null;
    itemName: string;
    unit: string | null;
    actor: { id: number; name: string } | null;
    /** The member the kit went to or came from (an issue or a return), or the craft's requester; else null. */
    party: { id: number; name: string } | null;
    place: { id: number; name: string } | null;
    /** The era an era entry belongs to. */
    eraId: number | null;
    /** The stock line moved, its quality, the manager's note, and what it answered. */
    lineId?: number | null;
    quality?: string | null;
    note?: string | null;
    source?: 'request' | 'contract' | null;
    /** Kit rows: the armoury line's condition, so a move that changed it says so. */
    condition?: string | null;
}

export interface LogisticsMovementsPage {
    rows: LogisticsMovementRow[];
    /** Older rows may exist past this page: pass `before` and `key` back (the last row's instant and key). */
    next: { before: string; key: string } | null;
    /** The window the page is cut to. */
    windowDays: number;
    /** The kinds this viewer reads (each on its own permission). */
    kinds: LogisticsMovementKind[];
}

export type LogisticsWorkKind =
    | 'kit_issued' | 'kit_returned' | 'kit_written_off' | 'kit_declined' | 'kit_counted'
    | 'stock_moved' | 'withdrawal_decided' | 'craft_delivered';

export interface LogisticsWorkRow { userId: number; name: string; acts: Partial<Record<LogisticsWorkKind, number>> }

/** `logistics_work` — the last 30 days, each feature's part for its managers only. */
export interface LogisticsWork { since: string; rows: LogisticsWorkRow[]; kinds: LogisticsWorkKind[] }

// --- UEX Platform Catalog Types ---
// Editable lookup of UEX item categories. Synced from /2.0/categories at sync
// time; admin can rename via display_name without redeploys.
export interface QmPlatformCategory {
    id: number;
    uexCategoryId: number;
    uexCategoryName: string;
    uexSection: string | null;
    displayName: string;
    sortOrder: number;
    isHidden: boolean;
    createdAt: string;
    updatedAt: string;
}

// QmCatalogItem extended with UEX-sourced fields. Only platform rows
// (source='platform') populate these; custom rows leave them null.
export interface QmPlatformItem {
    id: number;
    organizationId: null;
    slug: string;
    name: string;
    category: QmCatalogCategory;
    subcategory: string | null;
    attributes: Record<string, any>;
    source: 'platform';
    thumbnailUrl: string | null;
    wikiUrl: string | null;
    externalUuid: string | null;
    externalId: number | null;
    isVehicleItem: boolean;
    isCommodity: boolean;
    isHarvestable: boolean;
    screenshotUrl: string | null;
    storeUrl: string | null;
    companyName: string | null;
    vehicleName: string | null;
    quality: number | null;
    sizeLabel: string | null;
    color: string | null;
    color2: string | null;
    gameVersion: string | null;
    platformCategoryId: number | null;
    lastSyncedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface QmPlatformItemWithUsage extends QmPlatformItem {
    usageCount: number;
}

export interface WarehousePlatformCategory {
    id: number;
    slug: string;
    uexKind: string;
    displayName: string;
    sortOrder: number;
    isHidden: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface WarehousePlatformCommodity {
    id: number;
    externalId: number;
    externalUuid: string | null;
    slug: string;
    name: string;
    code: string | null;
    kind: string | null;
    weightScu: number | null;  // numeric — UEX returns fractional SCU (e.g. 1.2)
    priceBuy: number | null;
    priceSell: number | null;
    isAvailable: boolean | null;
    isAvailableLive: boolean | null;
    isVisible: boolean | null;
    isExtractable: boolean | null;
    isMineral: boolean | null;
    isRaw: boolean | null;
    isPure: boolean | null;
    isRefined: boolean | null;
    isRefinable: boolean | null;
    isHarvestable: boolean | null;
    isBuyable: boolean | null;
    isSellable: boolean | null;
    isTemporary: boolean | null;
    isIllegal: boolean | null;
    isVolatileQt: boolean | null;
    isVolatileTime: boolean | null;
    isInert: boolean | null;
    isExplosive: boolean | null;
    isBuggy: boolean | null;
    isFuel: boolean | null;
    wikiUrl: string | null;
    platformCategoryId: number | null;
    uexDateAdded: number | null;
    uexDateModified: number | null;
    lastSyncedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface WarehousePlatformCommodityWithUsage extends WarehousePlatformCommodity {
    usageCount: number;
}

// --- UEX Platform Location Catalog ---
export type PlatformLocationKind =
    | 'star_system' | 'orbit' | 'planet' | 'moon'
    | 'space_station' | 'city' | 'outpost' | 'poi';

export interface PlatformLocationAmenities {
    quantum_marker?: boolean;
    trade_terminal?: boolean;
    habitation?: boolean;
    refinery?: boolean;
    cargo_center?: boolean;
    clinic?: boolean;
    food?: boolean;
    shops?: boolean;
    refuel?: boolean;
    repair?: boolean;
    gravity?: boolean;
    loading_dock?: boolean;
    docking_port?: boolean;
    freight_elevator?: boolean;
}

export interface PlatformLocation {
    id: number;
    kind: PlatformLocationKind;
    externalId: number;
    parentId: number | null;
    starSystemId: number | null;
    name: string;
    nickname: string | null;
    code: string | null;
    path: string | null;
    isAvailableLive: boolean | null;
    isVisible: boolean | null;
    isLandable: boolean | null;
    isArmistice: boolean | null;
    isDecommissioned: boolean | null;
    isInternal: boolean;
    isHidden: boolean;
    padTypes: string | null;
    amenities: PlatformLocationAmenities;
    factionName: string | null;
    jurisdictionName: string | null;
    wikiUrl: string | null;
    uexDateAdded: number | null;
    uexDateModified: number | null;
    lastSyncedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

// Unified shape returned by warehouse:search_catalog — covers both tenant
// warehouse_catalog rows and platform warehouse_platform_commodities rows.
// `id` is the row id within its own table; `source` disambiguates which
// table to insert against when the user picks one.
export interface WarehouseCatalogSearchResult {
    id: number;
    source: 'custom' | 'platform';
    name: string;
    category: string | null;          // 'ore' | 'refined' | ... for custom; UEX kind for platform
    qualityLabel: string | null;       // custom only
    unit: string | null;               // custom only
    archived: boolean;                 // custom only
}

// --- Fleet Manager Types ---
export interface PlatformShip {
    id: number; externalUuid?: string; externalApiId?: number; name: string; manufacturer: string; manufacturerCode?: string;
    role?: string; career?: string; size?: string; crewMin: number; crewMax: number;
    cargoCapacity: number; length?: number; beam?: number; height?: number; mass?: number;
    scmSpeed?: number; maxSpeed?: number; health?: number; shieldHp?: number;
    imageUrl?: string; wikiUrl?: string; pledgeUrl?: string; msrp?: number;
    description?: string; productionStatus?: string;
}

export interface UserShip {
    id: number; userId: number; user?: User; shipId: number; ship?: PlatformShip;
    customName?: string; loadoutNotes?: string; status: ShipStatus; isPrimary: boolean; createdAt: string;
    /** LWW ordering key for Phase 4 realtime single-row patches. */
    updatedAt?: string;
    // Set only when this UserShip was loaded as part of a FleetGroup.assignedShips
    // list — it's the fleet_group_ships junction row id, used for reorder RPCs.
    assignmentId?: number;
}

export interface FleetGroup {
    id: number; name: string; type: FleetGroupType | string; parentId?: number;
    commanderId?: number; commander?: User; description?: string; icon?: string;
    sortOrder: number; children: FleetGroup[]; assignedShips: UserShip[];
    /** LWW ordering key for Phase 4 realtime single-row patches. */
    updatedAt?: string;
}

// --- Fleet register ---

/** A read that could not be made says so: never a zero or an empty list in its place. */
export type FleetBlock<T> = ({ status: 'ok' } & T) | { status: 'unavailable' };

/** The catalogue model a hull is. */
export interface FleetHullModel {
    id: number;
    name: string;
    manufacturer: string;
    role: string | null;
    career: string | null;
    size: string | null;
    crewMin: number | null;
    crewMax: number | null;
    cargoCapacity: number | null;
    imageUrl: string | null;
}

/**
 * A hull as ONE viewer may see it (lib/db/fleetFilters.ts projectHull). A private hull that is not the viewer's never
 * becomes one; `loadoutNotes` is present only for its owner and on a Loan out (or org-owned) hull.
 */
export interface FleetHull {
    id: number;
    /** The member who owns it; null on an org-owned hull (its registering officer is not its owner). */
    ownerId: number | null;
    owner: { id: number; name: string; avatarUrl: string | null } | null;
    orgOwned: boolean;
    mine: boolean;
    ship: FleetHullModel | null;
    name: string | null;
    loadoutNotes?: string | null;
    claimLevel: ClaimLevel;
    condition: HullCondition;
    berthId: number | null;
    coverUntil: string | null;
    coverLti: boolean;
    lentOut: boolean;
    inStorage: boolean;
    isPrimary: boolean;
    capability: CapabilityGroup;
    size: HullSize | null;
    archived: { at: string | null; reason: ArchiveReason | null } | null;
    createdAt: string | null;
}

/** A booking or request on a hull, with its operation's name only when the viewer may read the operation. */
export interface FleetBookingView {
    id: string;
    userShipId: number | null;
    state: FleetBookingState;
    holderKind: FleetBookingHolderKind;
    startsAt: string;
    endsAt: string;
    requestedUntil: string | null;
    /** The operation, when the viewer can read it; else `{ visible: false }` ("Another operation"). */
    operation: { visible: true; id: string; name: string } | { visible: false } | null;
    /** An open request on the viewer's own hull: theirs to answer. */
    mineToAnswer: boolean;
    createdBy: number | null;
}

/** What the org's counts leave out, stated. */
export interface FleetExclusions {
    /** Retired (sold / destroyed) hulls: out of every count. */
    archived: number;
    /** Hulls of members who left, or of Clients (by the Client ROLE ID): out of every count and list. */
    departedOrClient: number;
}

export interface FleetFunnel {
    /** On paper: every live hull of a current member, and every org-owned hull. */
    onPaper: number;
    /** Shared: Visible or better. */
    shared: number;
    keptPrivate: number;
    /** Flyable now: shared, Flyable, not lent, not booked now. */
    flyableNow: number;
    needWork: number;
    bookedNow: number;
    lent: number;
    /** Test 4 is not assessed in v16.0: never a number. */
    crewableTonight: 'not_assessed';
    exclusions: FleetExclusions;
    /**
     * The hulls of THIS viewer's list held by a booking right now, so a list's "clear now" and FLYABLE NOW are one
     * rule. Never an id the viewer's list does not carry (a private hull is never in it).
     */
    bookedNowIds: number[];
}

export interface FleetRegisterView {
    hulls: FleetBlock<{ rows: FleetHull[]; hullsMeta: ListMeta }>;
    funnel: FleetBlock<FleetFunnel>;
    /** Private hulls per capability (counted, never named, never per owner or per berth). */
    privateByCapability: FleetBlock<{ counts: Partial<Record<CapabilityGroup, number>> }>;
    /** The unit the list is narrowed to (`fleet_register&unit=<id>`), named for the filter's chip; absent on the whole register. */
    unit?: { id: number; name: string };
}

/** What the owner may do to one row of My hangar, by the record's own rule (lib/db/fleetReads.ts hullCan). */
export type FleetHangarCan = Pick<FleetHullRecordView['can'], 'setClaim' | 'edit' | 'reportOrMove' | 'retire' | 'markFlyable' | 'setPrivate'>;

/** One hull an ally lent the org that the viewer is named to fly (lib/db/alliances/hullLoans.ts hullsLentToFlyer). */
export interface FleetAllyLentHull { loanId: string; model: string; manufacturer: string | null; dueAt: string | null; overdue: boolean; daysOverdue: number }

export interface FleetHangarView {
    /** `can` by hull id: a row with no entry draws no control (hidden, never greyed). */
    hulls: FleetBlock<{ rows: FleetHull[]; can: Record<string, FleetHangarCan> }>;
    /** The viewer's own hulls out on loan (out of Bring a hull's menu), overdue flagged; each with its acts (loanCan). */
    outOnLoan?: FleetBlock<{ rows: Array<{ userShipId: number; loan: FleetLoanView; can: Pick<FleetHullCan, 'returnLoan' | 'extendLoan' | 'nudgeLoan' | 'nameBorrower'> }> }>;
    /** Hulls lent to the viewer (an issued loan's borrower), each projected as their borrower may see it. */
    lentToYou?: FleetBlock<{ rows: Array<{ hull: FleetHull; loan: FleetLoanView }> }>;
    /** Hulls an ally lent the org that the viewer is named to fly, by model only (never the hull's name, owner or lender). */
    lentByAllies?: FleetBlock<{ rows: FleetAllyLentHull[] }>;
    /** Held bookings and open requests on the member's hulls that have not ended. */
    ahead: FleetBlock<{ rows: FleetBookingView[] }>;
    summary: FleetBlock<{
        registered: number; flyable: number; needsWork: number; private: number; retired: number;
        soonestCoverLapse: { userShipId: number; coverUntil: string } | null;
    }>;
}

export interface FleetHullEventView {
    id: number;
    kind: HullEventKind;
    fromLabel: string | null;
    toLabel: string | null;
    actorId: number | null;
    /** The operation when the viewer can read it; else "Another operation". */
    operation: { visible: true; id: string; name: string } | { visible: false } | null;
    createdAt: string;
}

export interface FleetHullRecordView {
    hull: FleetHull;
    /** The hull's berth (null = Somewhere else); unavailable when it could not be read. */
    berth: FleetBlock<{ berth: { id: number; name: string; site: { name: string; path: string | null } | null } | null }>;
    committed: FleetBlock<{ rows: FleetBookingView[] }>;
    history: FleetBlock<{ rows: FleetHullEventView[]; next: { before: string; beforeId: number } | null }>;
    flownOn: FleetBlock<{ count: number }>;
    /**
     * The open loan, in full to the hull's owner, its borrower and fleet staff; `{ onLoan: true }` to anyone else who may
     * open the hull; null when none is open.
     */
    loan?: FleetBlock<{ loan: FleetLoanView | { onLoan: true } | null }>;
    /** The open repair (its cost to anyone who may open the hull), or null. */
    repair?: FleetBlock<{ repair: FleetRepairBrief | null }>;
    /** The job in hand, only to the member who holds it and may still work it (mayWorkRepair, on the server); absent for anyone else. */
    repairJob?: FleetHeldRepair;
    /** The open insurance claim of a destroyed hull (null: none open; `dueAt` null: no timer, settled by hand). */
    claim?: FleetBlock<{ claim: { openedAt: string; dueAt: string | null } | null }>;
    /**
     * What the org's places naming this hull hold, for a viewer who also holds qm:view with Quartermaster on (else absent). `places`
     * 0: no place names it. `more`: lines past the 20 sent.
     */
    aboard?: FleetBlock<{ places: number; lines: StoreHeldLine[]; more: number }>;
    /** What this viewer may do (server-decided, so a hidden control is never a shown-then-refused one). */
    can: FleetHullCan;
}

/** The record's `can`. */
export interface FleetHullCan {
    setClaim: boolean; edit: boolean; reportOrMove: boolean; retire: boolean; requestBooking: boolean; askClaim: boolean; book: boolean;
    lend?: boolean; returnLoan?: boolean; extendLoan?: boolean; nudgeLoan?: boolean; nameBorrower?: boolean;
    /**
     * Each only with the hull's live repair read and none standing (absent or false: hidden): Flyable by hand
     * (set_condition), the Private rung (set_claim_level), and Report damage (raise_repair: the owner, fleet staff on
     * a shared hull, or the open loan's borrower).
     */
    markFlyable?: boolean; setPrivate?: boolean; raiseRepair?: boolean;
    /** Withdraw the live repair (withdraw_repair): the owner, fleet staff on a shared hull, or its raiser while they may still raise. */
    withdrawRepair?: boolean;
}

/** A loan as its owner, its borrower and fleet staff read it (people by id: MemberChip; a partner by its label). */
export interface FleetLoanView {
    id: string;
    userShipId: number;
    /** issued (a borrower, out at, due) or unrecorded (a carried Lent out marker: "Out since: not recorded"). */
    source: 'issued' | 'unrecorded';
    borrowerId: number | null;
    /** A partner org's label (read from the directory on the server); null for a member's loan. */
    borrowerLabel: string | null;
    /**
     * The flyer the partner's officers named, as the guest label only (callsign or RSI handle, and their org's short
     * code; never a name or an id); null until named, or when it could not be read (the org's label stands).
     */
    guest?: { handle: string; orgCode: string } | null;
    lentById: number | null;
    /** Out since; null when not recorded. */
    issuedAt: string | null;
    dueAt: string | null;
    conditionOut: HullCondition | null;
    note: string | null;
    extendedCount: number;
    nudgedAt: string | null;
    state: 'out' | 'overdue';
    /** Whole days past its due date (0 while not overdue). */
    daysOverdue: number;
}

/** A hull's open repair, as anyone who may open the hull reads it. */
export interface FleetRepairBrief {
    id: string;
    state: 'open' | 'in_hand';
    raisedAt: string;
    report: string;
    fault: string | null;
    estimate: number | null;
    cost: number | null;
    readyBy: string | null;
    /** The account it is paid from (null: none named), to fleet:manage and finance:view only; absent otherwise. */
    account?: { id: number; name: string | null } | null;
    /** The version the repair's writers compare against. */
    version?: number;
}

/** A repair's charge state, read back from its ledger line; 'unknown' when the ledger could not be read. */
export type FleetRepairChargeState = RepairChargeState | 'unknown';

/** One repair on the officers' list (fleet_repairs), its hull projected for the viewer. */
export interface FleetRepairListRow {
    id: string;
    hull: FleetHull;
    state: 'open' | 'in_hand' | 'closed';
    raisedAt: string;
    raisedById: number | null;
    assigneeId: number | null;
    /** Whole days it has waited since it was raised (open only; null otherwise). */
    daysWaited: number | null;
    /** The operation it last flew, named only where this viewer's own operation gate admits them. */
    operation: { visible: true; id: string; name: string } | { visible: false } | null;
    report: string;
    fault: string | null;
    estimate: number | null;
    /** To anyone who may open the hull (the list is fleet staff's). */
    cost: number | null;
    readyBy: string | null;
    closedAt: string | null;
    closedById: number | null;
    /** Logistics' own word for the parts request (pending, approved, denied, fulfilled, …), null when none was asked. */
    parts: { requestId: string; status: string | null } | null;
    /** fleet:manage or finance:view only (absent otherwise): the account named, or the one its charge sits on; `archived`
     *  when it was read archived (a closer with no picker is told so, never a charge the close cannot send). */
    account?: { id: number; name: string | null; archived?: true } | null;
    /** The same readers: a closed repair with a cost above 0, its charge by the source pair; null when it carries none. */
    charge?: FleetRepairChargeState | null;
    version: number;
    /**
     * Send it again: only a charge never sent, to fleet staff. Take (open), assign (live, fleet staff), work (in hand: the
     * record, parts, close) and withdraw (live), each as its writer decides it, take, work and withdraw only with
     * fleet:manage_own; setAccount (fleet staff while Finances is on, on a live job or a closed charge never sent).
     */
    can: { sendCharge: boolean; take: boolean; assign: boolean; work: boolean; withdraw: boolean; setAccount: boolean };
}

/** One repair as its in-hand card and dialogs read it: the list's row without who raised it or the operation it followed. */
export type FleetRepairJobRow = Omit<FleetRepairListRow, 'raisedById' | 'operation'>;

/** The hull record's repair for its holder: the job by the list's own rule (its hull is the record's), and what the close says. */
export interface FleetHeldRepair {
    row: Omit<FleetRepairJobRow, 'hull'>;
    /** Both as FleetRepairsView's: the active accounts only to fleet staff while Finances is on; null when the switch was not read. */
    accounts?: FleetRepairsView['accounts'];
    financesOn: boolean | null;
}

/** The `fleet_repairs` subset (fleet:manage): open oldest first, in hand, closed in the last 30 days. */
export interface FleetRepairsView {
    /** `withheld`: repairs on a hull this viewer may not see (counted, never named). */
    open: FleetBlock<{ rows: FleetRepairListRow[]; withheld: number }>;
    inHand: FleetBlock<{ rows: FleetRepairListRow[]; withheld: number }>;
    closed: FleetBlock<{ rows: FleetRepairListRow[]; withheld: number }>;
    /** The active accounts, only while Finances is on (absent otherwise); unavailable when they could not be read. */
    accounts?: FleetBlock<{ rows: Array<{ id: number; name: string }> }>;
    /** Whether Finances is on, as the close's charge finds it, to every reader of the repairs; null when it could not be read. */
    financesOn: boolean | null;
}

/** One loan on the officers' list (fleet_loans): its hull projected for the viewer, the loan, what they may do. */
export interface FleetLoanListRow {
    hull: FleetHull;
    loan: FleetLoanView;
    can: Pick<FleetHullCan, 'returnLoan' | 'extendLoan' | 'nudgeLoan' | 'nameBorrower'>;
}

/** The `fleet_loans` subset (fleet:manage): open (overdue first, then due soonest) and returned in 30 days. */
export interface FleetLoansView {
    /** `counts` are exact over every open loan; `withheld` the ones on a hull this viewer may not see (counted, never named). */
    open: FleetBlock<{ rows: FleetLoanListRow[]; counts: { out: number; overdue: number }; withheld: number }>;
    returned: FleetBlock<{ rows: Array<{ hull: FleetHull; loan: FleetLoanView & { returnedAt: string; returnedById: number | null; outcome: string } }>; withheld: number }>;
}

export interface FleetBerthView {
    id: number;
    name: string;
    platformLocationId: number | null;
    /** The catalogue site the berth is at (its name and path); null when the berth names no site. */
    site: { name: string; path: string | null } | null;
    maxSize: HullSize;
    capacity: number;
    storageOnly: boolean;
    sortOrder: number;
    /** Live shared hulls on it. */
    occupants: number;
    /** The largest size among those hulls (null: none with a known size). A berth smaller than it warns. */
    largestHeld: HullSize | null;
}

export interface FleetBerthsView {
    berths: FleetBlock<{ rows: FleetBerthView[] }>;
    /** Live hulls with no berth. */
    unplaced: FleetBlock<{ count: number }>;
}

/** When a hull was marked with the condition it has now, and by whom (its newest history line). */
export interface FleetConditionMark {
    at: string;
    actorId: number | null;
}

export interface FleetReadinessRow {
    hull: FleetHull;
    failures: string[];
    clear: boolean;
    /** Test 4: assessed for a hull on the chosen operation, else not assessed with its reason, or unavailable. */
    crew: CrewVerdict;
    coverNote: 'not_recorded' | null;
    ownerGated: boolean;
    /** For a hull that is not flyable: when it was marked so (null: no line names it, or the history was not read). */
    marked?: FleetConditionMark | null;
    clash: { startsAt: string; endsAt: string; operation: { visible: true; id: string; name: string } | { visible: false } | null } | null;
}

export interface FleetReadinessView {
    window: { startsAt: string; endsAt: string };
    rows: FleetBlock<{ rows: FleetReadinessRow[]; assessed: number; clear: number; privateCount: number }>;
}

export interface FleetCalendarView {
    window: { startsAt: string; endsAt: string };
    hulls: FleetBlock<{ rows: FleetHull[] }>;
    /** The held and requested bookings that touch the window, plus each live loan hold on a lent hull that ended before it (overdue). */
    bookings: FleetBlock<{ rows: FleetBookingView[] }>;
}

export interface FleetMaintenanceView {
    conditions: FleetBlock<{ flyable: number; needsWork: number; inRepair: number; destroyed: number }>;
    /**
     * `marks`: when each row was marked (absent for a hull with no such line; never a guessed date). `marksUnread`: the
     * rows whose history was not read (failed or capped), so their date is unknown rather than missing. `can`, each
     * row's Mark flyable by setCondition's own rule (no live repair; unread: hidden).
     */
    needsWork: FleetBlock<{ rows: FleetHull[]; marks?: Array<FleetConditionMark & { userShipId: number }>; marksUnread?: number[]; can?: Record<string, { markFlyable: boolean }> }>;
    cover: FleetBlock<{ lti: number; lapsingSoon: Array<{ hull: FleetHull; told: number }>; lapsed: FleetHull[]; notRecorded: number }>;
    /**
     * Open insurance claims, oldest first: opened, due (null: no timer, "settled by hand"), whole days left. A claim on a hull
     * this viewer may not see is counted in `withheld`, never named. `can.settle`, settleClaim's own rule.
     */
    claims?: FleetBlock<{
        rows: Array<{ hull: FleetHull; openedAt: string; dueAt: string | null; daysLeft: number | null; can: { settle: boolean } }>;
        withheld: number;
        /** The org's newest live era (null; none) beside open claims, Logistics on; absent when not read. Display only. */
        era?: { number: number; name: string; startedAt: string } | null;
    }>;
}

export interface FleetGroupView {
    id: number;
    name: string;
    type: string;
    parentId: number | null;
    commanderId: number | null;
    description: string | null;
    icon: string | null;
    sortOrder: number;
    /** Hulls the viewer may see, in their order (assignment id carried for reorders). */
    hulls: Array<{ assignmentId: number; hull: FleetHull }>;
    /** Placements the viewer may not see (private, or placed before going private): counted, never named. */
    withheld: number;
}

export interface FleetGroupsView {
    groups: FleetBlock<{ rows: FleetGroupView[] }>;
    /** Shared live hulls in no group ("Not in this structure"). */
    unplaced: FleetBlock<{ count: number }>;
}

// --- Alliance System Types ---
export interface OrgDirectoryProfile {
    organizationId: string; displayName: string; description?: string;
    logoUrl?: string; bannerUrl?: string; memberCountDisplay: number;
    focusAreas: string[]; recruitmentStatus: string; isListed: boolean;
    rsiOrgUrl?: string; discordInviteUrl?: string;
    slug?: string;
    acceptsDiplomaticMessages?: boolean;
}

// The v15 alliance and diplomacy shapes (OrgAlliance, the Diplomatic* rows, the five-word health rating) went with the v15
// Alliances screens: the v16 reads type their own answers (lib/allianceReads.ts). The timeline's event words stay.
export type DiplomaticEventType =
    | 'alliance_requested'
    | 'alliance_accepted'
    | 'alliance_declined'
    | 'alliance_canceled'
    | 'alliance_type_changed'
    | 'alliance_dissolved'
    | 'health_set';

/**
 * An act's own read of the row it changed (DataContext): it starts when called, lands the row in its slice and resolves to it
 * (null: this viewer no longer reads it), once the row has landed: a read another act's answer refused is followed by a later one.
 * It REJECTS when the read failed, so the caller can fall back to the list read.
 */
export type ReadEntityNow = (subset: string, id: string | number) => Promise<any>;

export interface DataContextType {
    allUsers: User[];
    users: User[]; // Legacy alias for allUsers
    members: User[];
    ranks: Rank[];
    units: OrganizationalUnit[];
    roles: Role[];
    announcements: Announcement[];
    hydratedServiceRequests: HydratedServiceRequest[];
    activeBulletins: IntelBulletin[];
    operations: HydratedOperation[];
    operationTemplates: OperationTemplate[];
    externalTools: ExternalTool[];
    radioChannels: RadioChannel[];
    locations: Location[];
    orgMeta: OrgMeta | null;
    platformSettings: any;

    // Fleet Manager
    shipCatalog: PlatformShip[];
    userShips: UserShip[];
    fleetGroups: FleetGroup[];

    // Government System
    governmentConfig: GovernmentConfig | null;
    governmentBranches: GovernmentBranch[];
    governmentPositions: GovernmentPosition[];
    governmentPositionHolders: GovernmentPositionHolder[];
    governmentElections: GovernmentElection[];
    governmentsFeatureConfig: GovernmentsFeatureConfig;
    refreshGovernment: () => Promise<void>;

    securityClearances: SecurityClearance[];
    limitingMarkers: LimitingMarker[];
    specializationTags: SpecializationTag[];
    certifications: Certification[];
    commendations: Commendation[];

    brandingConfig: BrandingConfig;
    discordConfig: DiscordConfig;
    heroCardConfig: HeroCardConfig;
    openGraphConfig: OpenGraphConfig;
    radioConfig: RadioConfig;
    aiConfig: AIConfig;
    wikiHomeConfig: WikiHomeConfig;
    hrConfig: HRConfig;
    publicPageConfig: PublicPageConfig;
    serviceTypes: ServiceTypeConfig[];

    hrApplicants: HydratedHRApplication[];
    hrInterviews: HydratedHRInterview[];
    hrJobs: JobPosting[];
    hrTemplates: HRInterviewTemplate[];
    hrTransfers: TransferRequest[];
    wikiPages: WikiPage[];
    /** The tree's list meta as the server measured it; null while not known complete. */
    wikiPagesMeta: ListMeta | null;
    warehouseCatalog: WarehouseCatalogItem[];
    warehouseStock: WarehouseStock[];
    warehouseRequests: WarehouseRequest[];
    hrPositions: PersonnelPosition[];
    setHrJobs: React.Dispatch<React.SetStateAction<JobPosting[]>>;

    syncedDiscordRoles: DiscordRole[];
    rankMappings: Record<string, string>;
    roleMappings: Record<string, string>;

    rpcAction: (action: string, payload: any) => Promise<any>;
    notifyDbConnected: (organizationId?: string, opts?: { recover?: boolean }) => Promise<void>;
    /** A bulk answer lands in its slices. `read` is the place it claimed when it started (beginRead): a row read by id since stands. */
    setStateFromData: (data: any, read?: number) => void;
    /** Claim a place in the order of reads, immediately before a request whose answer goes to setStateFromData. */
    beginRead: () => number;
    /** `onFailed`: told when the read failed (it never rejects); a read a newer one overtook says nothing. */
    refreshRequests: (opts?: { onFailed?: () => void }) => Promise<void>;
    /** `onFailed`: told when the read failed (it never rejects), so a caller can say so rather than show nothing. */
    refreshHR: (opts?: { onFailed?: () => void }) => Promise<void>;
    refreshMainState: () => Promise<void>;
    refreshOperations: () => Promise<void>;
    refreshIntel: () => Promise<void>;
    refreshAnnouncements: () => Promise<void>;
    /** `onFailed`: told when the tree read failed (it never rejects), so the Wiki says Unavailable rather than nothing. */
    refreshWiki: (opts?: { onFailed?: () => void }) => Promise<void>;
    refreshWarehouse: () => Promise<void>;
    refreshFleet: () => Promise<void>;
    ensureFleetLoaded: () => Promise<void>;

    createOperationTemplate: (data: { name: string; description?: string; payload: OperationTemplatePayload }) => Promise<OperationTemplate>;
    updateOperationTemplate: (id: number, updates: { name?: string; description?: string; payload?: OperationTemplatePayload }) => Promise<OperationTemplate>;
    deleteOperationTemplate: (id: number) => Promise<void>;
    extractTemplateFromOperation: (operationId: string) => Promise<OperationTemplatePayload>;
    importOperationTemplate: (data: { name: string; description?: string; payload: OperationTemplatePayload }) => Promise<OperationTemplate>;

    deleteBulletin: (id: string) => Promise<void>;

    addUnit: (data: any) => Promise<void>;
    updateUnit: (data: any) => Promise<void>;
    deleteUnit: (id: number) => Promise<void>;

    addRank: (data: any) => Promise<void>;
    updateRank: (data: any) => Promise<void>;
    deleteRank: (id: number) => Promise<void>;

    addRole: (data: any) => Promise<void>;
    updateRole: (data: any) => Promise<void>;
    deleteRole: (id: number) => Promise<void>;
    getRoleDetails: (id: number) => Promise<RoleDetails>;
    updateRolePermissions: (id: number, perms: string[], baseVersion: string) => Promise<RolePermissionsSaveResult>;

    addServiceType: (data: any) => Promise<void>;
    updateServiceType: (data: any) => Promise<void>;
    deleteServiceType: (id: number) => Promise<void>;

    addExternalTool: (data: any) => Promise<void>;
    updateExternalTool: (data: any) => Promise<void>;
    deleteExternalTool: (id: number) => Promise<void>;
    reorderExternalTool: (id: number, sortOrder: number) => Promise<void>;

    addSpecializationTag: (data: any) => Promise<void>;
    updateSpecializationTag: (data: any) => Promise<void>;
    deleteSpecializationTag: (id: number) => Promise<void>;

    addCertification: (data: any) => Promise<void>;
    updateCertification: (data: any) => Promise<void>;
    deleteCertification: (id: number) => Promise<void>;

    addCommendation: (data: any) => Promise<void>;
    updateCommendation: (data: any) => Promise<void>;
    deleteCommendation: (id: number) => Promise<void>;

    deleteRadioChannel: (id: string) => Promise<void>;

    updateDiscordConfig: (config: any) => Promise<void>;
    updateHeroCardConfig: (config: any) => Promise<void>;
    updateBrandingConfig: (config: any) => Promise<void>;
    updateOpenGraphConfig: (config: any) => Promise<void>;
    updateRadioConfig: (config: any) => Promise<void>;
    updateAIConfig: (config: any) => Promise<void>;
    updateWikiHomeConfig: (config: WikiHomeConfig) => Promise<void>;
    reorderWikiPages: (pages: { id: string; sortOrder: number }[]) => Promise<void>;
    updateSystemConfig: (url: string) => Promise<void>;
    updatePublicPageConfig: (config: Partial<PublicPageConfig>) => Promise<void>;
    listTestimonialCandidates: (params: { search?: string; limit?: number; offset?: number }) => Promise<{ items: TestimonialCandidate[]; total: number }>;
    updateOrgFeatures: (patch: Record<string, any>) => Promise<void>;

    syncDiscordRoles: () => Promise<void>;
    updateRankMapping: (discordRoleId: string, rankId: string, roleId?: string) => Promise<void>;

    fetchUserDetail: (userId: number) => Promise<User | null>;
    /** One row read by its id now and landed in its slice, for the act that changed it; rejects when the read failed. */
    readEntityNow: ReadEntityNow;
    getReputationHistory: (userId: number) => Promise<any>;

    optimisticUpdate: (table: string, id: string | number, data: any, action: 'create' | 'update' | 'delete') => void;
}

// --- Referral Source Display Names ---
const REFERRAL_SOURCE_LABELS: Record<string, string> = {
    'WEBSITE_APPLICATION': 'Application to Join',
    'INTERNAL_CASE': 'Internal Case',
    'INTERNAL_TRANSFER': 'Unit Transfer',
    'INTERNAL_JOB': 'Job Application',
    'SECURITY_VETTING': 'Security Clearance Request',
    'Ad-hoc Interview': 'Ad-hoc Interview',
};

export function formatReferralSource(source: string | undefined | null): string {
    if (!source) return 'General Application';
    if (REFERRAL_SOURCE_LABELS[source]) return REFERRAL_SOURCE_LABELS[source];
    if (source.startsWith('Internal Application:')) return source.replace('Internal Application:', 'Job:').trim();
    return source.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// ---------------------------------------------------------------------------
// Org-level bans
// ---------------------------------------------------------------------------
// A ban is a LOCKOUT scoped to one org, not a removal: the user row and all its
// history survive, and lifting restores access. Distinct from the PLATFORM ban,
// which blocks sign-in to the whole product.

export type BanAppealStatus = 'pending' | 'accepted' | 'rejected';

/**
 * A ban as shown to STAFF in the ban console.
 *
 * Deliberately carries no `discordId`. The ban is anchored on the Discord id
 * server-side so it survives removal and re-invite, but that id is PII with no
 * on-screen purpose — a ban with no linked user row renders as an unlinked
 * account rather than exposing it.
 */
export interface OrgBan {
    id: number;
    /** Null when the ban is anchored on a Discord id with no user row (yet). */
    userId: number | null;
    reason: string;
    /** Null = permanent. Always re-evaluated server-side; never trusted from the client. */
    expiresAt: string | null;
    bannedAt: string;
    bannedById: number | null;
    liftedAt: string | null;
    liftedById: number | null;
    liftReason: string | null;
}

/**
 * A platform-operator notice delivered INTO a tenant dashboard. Arrives as `platformNotices` on the authed boot
 * payload, the `main` refresh, the `settings` subset and the `platform_notices` subset — never on an unauthenticated
 * path. The server has already applied everything (lib/platformNotices.ts noticeDeliversToTenant): the audience
 * (members or clients, by the system Client ROLE ID), the expiry, the kind's own rules and the org's component
 * reach.
 */
export interface PlatformNotice {
    id: string;
    title: string;
    /** The body. On every kind but policy it repeats the still-works line (written for the readers that know no kind). */
    content: string;
    /** The legacy colour word (info · warning · alert), derived from the kind. */
    type: string | null;
    audience: string | null;
    createdAt: string | null;
    expiresAt: string | null;
    kind: PlatformNoticeKind;
    /** The part of MyRSI it is about; null on billing. */
    component: PlatformComponent | null;
    /** What members can still do. On a RESOLVED notice, what happened. */
    stillWorks: string;
    /** The window opens · policy; it takes effect · resolved. */
    startsAt: string | null;
    /** maintenance: the window closes · resolved: when it was resolved. */
    endsAt: string | null;
    /** policy: the full terms, an apex path. */
    policyPath: PolicyPath | null;
    /** The dismissal and acknowledgement version: an edited notice shows again (lib/platformNotices.ts noticeDismissKey). */
    updatedAt: string | null;
}

/** One resolved incident as the changelog lists it, from the `platform_notices` subset. */
export interface PlatformIncidentLine {
    id: string;
    title: string;
    stillWorks: string;
    startsAt: string;
    endsAt: string;
    component: PlatformComponent | null;
}

/** the operator's blast radius for a component, in orgs and members, from `platform:notice_reach`. */
export interface PlatformNoticeReach {
    orgsTotal: number;
    orgsReached: number;
    membersReached: number;
    /** The scan hit its cap: the counts are a floor, not the answer. */
    saturated: boolean;
    asOf: string;
    /** The database the count came from (the composer's PROD / CLONE chip). */
    env: 'prod' | 'clone';
}

/**
 * `platform:create_announcement` — the composer's payload (snake_case, as the update and resolve payloads are). The
 * server judges it with lib/platformNotices.ts parsePlatformNoticeDraft, which also derives what the kind decides.
 */
export interface PlatformNoticeDraft {
    kind: PlatformNoticeKind;
    title: string;
    still_works: string;
    component?: PlatformComponent | null;
    audience?: NoticeAudience | null;
    starts_at?: string | null;
    ends_at?: string | null;
    policy_path?: PolicyPath | null;
    /** A policy's paragraphs (at most three); ignored on every other kind. */
    content?: string | null;
    expires_at?: string | null;
}

/** `platform:resolve_announcement` — Publish resolved on a live incident or degraded notice. Answers `{ id }`. */
export interface PlatformResolvePayload { id: string; title: string; still_works: string }

/** `platform:notice_reach` — who a notice about `component` would reach, for `audience`. Answers PlatformNoticeReach. */
export interface PlatformNoticeReachPayload { component: PlatformComponent; audience: string }

/**
 * The `platform_notices` subset: the slot's notices and the changelog's resolved incidents, and the stamp of the live
 * set they were projected from (the heartbeat's `platform_notices_stamp` over the same rows). The tab records this
 * stamp, not the heartbeat's: a projection read from an older set is then asked for again (lib/db/tenantNotices.ts).
 */
export interface PlatformNoticesSubset { platformNotices: PlatformNotice[]; platformIncidents: PlatformIncidentLine[]; platformNoticesStamp: string }

/**
 * The authed boot's maintenance answer: whether maintenance is on for this context and whether THIS caller passes it,
 * decided on the server (lib/maintenanceAdmin.ts). The client gates on `bypass`, never on a role.
 */
export interface MaintenanceBoot { on: boolean; bypass: boolean }
/**
 * What the boot's key carries (lib/maintenanceWindow.ts): `on` is whether the close covers this context, `phase` and `window`
 * what the strips and the closed page draw. `window` is the public projection, null for a bare close. `message` is never the
 * boot's (its words are the boot's `platformSettings`): an open tab's refused save sets it to the bare close's own words, null
 * when the refusal gave none.
 */
export interface MaintenanceBootAnswer extends MaintenanceBoot { phase: MaintenancePhase; window: PublicMaintenanceWindow | null; message?: string | null }
/** The boot key: present while a window exists or the switch is on. A held caller's boot carries no state beside it. */
export interface MaintenanceBootKeys { maintenance?: MaintenanceBootAnswer }

/**
 * The browser's boot config: `config` on every initial-state answer. The build and nothing else: no Supabase
 * address, no key. tests/bootConfigShape.test.ts holds every branch to exactly this.
 */
export interface ClientBootConfig {
    buildVersion: string;
}

/** `user:heartbeat`'s answer: the force-logout watermark and the live notices' stamp (process-cached; null = none known). */
export interface HeartbeatAnswer { force_logout_timestamp: string | null; platform_notices_stamp: string | null; maintenance_stamp: string | null }

/**
 * One release notice as its reader receives it. The server has already applied the org scope,
 * the audience permission, the Client refusal and the tag's reach (a switched-off module, the
 * org's duty mode) — the client does not filter the list. Owed work comes first. No audience
 * string, org id or key crosses the wire.
 */
export interface ReleaseNotice {
    id: string;
    /** A registered tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS: "duty", "fleet", "external_tools", …) — the UI upper-cases it and derives the icon. */
    module: string;
    title: string;
    /**
     * Counts already rendered in, frozen when the row was written. May mark one phrase between a pair
     * of `**` for the stronger ink: draw it through lib/releaseNotices.ts `releaseBodyRuns`, or show
     * `releaseBodyPlain` — never the raw string.
     */
    body: string;
    /**
     * A view key or a 1c address. Render it only when the view gate (`canOpenView`,
     * lib/viewGates.ts) admits it; never click-then-refuse.
     */
    link: string | null;
    linkLabel: string | null;
    /**
     * True when the row was WRITTEN as owed work — not whether the work is still open, and not
     * whether THIS reader holds a spine row for it (the audience is evaluated at read, against
     * today's permissions and the implication ladder; the spine rows were written once, at the
     * uplift). A UI draws the kit's "Also in your notices until somebody deals with it"
     * (UpliftItem.owed) only when the reader's OWN open action with the same (source, sourceId) is
     * present (PersistentNotificationsContext: kind 'action', resolvedAt null).
     */
    owed: boolean;
    /** The owed work's subject as written (both-or-neither with `owed`); null for news. */
    subject: { source: string; sourceId: string } | null;
    /** When the row was written — a count with no date says so (Law 02). */
    writtenAt: string;
}

/**
 * The reader's release briefing: the notices for ONE release line (`version`, e.g. "16.0"),
 * ordered as they matter, and whether the reader has acknowledged that line. After the ack the
 * same read still answers (Help re-reads it); only the boot bundle stops carrying it.
 */
export interface ReleaseBriefing {
    version: string;
    seen: boolean;
    notices: ReleaseNotice[];
}

/** What the BANNED user is shown about their own ban. Self-scoped, never another's. */
export interface BanNotice {
    banId: number;
    reason: string;
    expiresAt: string | null;
    bannedAt: string;
    /** Who decided: the placer as the roster names them; null when none is recorded. */
    decidedBy: string | null;
    appealStatus: BanAppealStatus | null;
    /** False once an appeal exists — one per ban, enforced by a unique index. */
    canAppeal: boolean;
    /** When the appeal was filed, and when it was decided (null while pending or when there is none). */
    appealedAt: string | null;
    appealDecidedAt: string | null;
    /** A declined appeal's reason, the line the appellant reads; null unless declined. */
    declineReason: string | null;
}

export interface BanAppeal {
    id: number;
    banId: number;
    statement: string;
    status: BanAppealStatus;
    reviewedById: number | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    createdAt: string;
}

// ── The admin console ─────────────────────────────────────
// What lib/db/structure.ts, console.ts, consoleAnalytics.ts and purge.ts answer. Every block is `ok` with its data or
// `unavailable` (a read that failed is never a zero, an empty list or "Live"); a block the viewer may not see is
// ABSENT, never present and empty. Pages, areas and set-up rows are the pure registries' (lib/adminConsole/pages.ts,
// setupDecisions.ts); requirement rows are lib/structure/requirements.ts's.

export type ConsoleBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** A unit as Structure › Units draws it. */
export interface StructureUnitRow {
    id: number;
    name: string;
    parentUnitId: number | null;
    sortOrder: number;
    leaderId: number | null;
    description: string | null;
    isRestricted: boolean;
    /** Live members posted here, Clients aside. */
    members: number;
    /** Positions bound to the unit. */
    positions: number;
}

/** A rank as Structure › Ranks draws it: the ladder is these, most senior first by sortOrder then id. */
export interface StructureRankRow {
    id: number;
    name: string;
    /** The short name; null = none. */
    abbreviation: string | null;
    iconUrl: string | null;
    sortOrder: number;
    /** Live members holding it, Clients aside. */
    holders: number;
    /** Positions whose minimum it is. */
    advises: number;
}

/** A position as Structure › Positions draws it. Every requirement advises. */
export interface StructurePositionRow {
    id: number;
    name: string;
    description: string | null;
    icon: string | null;
    /** Null = "No unit". */
    unitId: number | null;
    /** Null = "Any rank". */
    minRankId: number | null;
    /** WANT: null = "No cap", never zero. Vacancies are WANT less holders; over it reads "Over by N". */
    want: number | null;
    /** Where its vacancies are advertised (none, internal, external, both). */
    advertise: import('./lib/peopleOps.js').PositionAdvertise;
    requirements: import('./lib/structure/requirements.js').PositionRequirement[];
    /** Live members (Clients aside) with an open holding of it, counted once each however many positions they hold. */
    holders: number;
    /**
     * Whether anyone has held it on record: a holder now, or a row in the position history (kept since the history
     * began, which back-filled every holder of that day). False = "Never filled" on record; null = the history could
     * not be read.
     */
    filledOnRecord: boolean | null;
    /** Present only when the viewer may see HR's openings (hr:view, HR on): an open listing names it. */
    listedInHr?: boolean;
}

/** A clearance level as Classification & vetting draws it (2e "holders · live reports"). */
export interface StructureClearanceRow {
    id: number;
    level: number;
    name: string;
    /** Live members (Clients aside) cleared at or above it — who can read a report at this level by clearance. */
    holders: number;
    /**
     * Intel reports filed at exactly this level. Present only for a viewer who reads every level in Intelligence
     * (intel:manage or admin:access) while Intelligence is on — never a count of reports withheld from the viewer.
     */
    reports?: number;
}

/** The `structure` subset: the console's org chart (2a – 2e). */
export interface StructureSubset {
    units: ConsoleBlock<StructureUnitRow[]>;
    ranks: ConsoleBlock<StructureRankRow[]>;
    positions: ConsoleBlock<StructurePositionRow[]>;
    /** Live members with no unit, Clients aside. */
    unassigned: ConsoleBlock<number>;
    /** Whether the position rows carry `listedInHr`. */
    hrListings: 'shown' | 'withheld';
    /** The clearance levels, counted (2e) — present only for a viewer who opens Classification & vetting. */
    classification?: ConsoleBlock<StructureClearanceRow[]>;
}

/** `structure?reads=<kind>:<id>` — what reads one object (generated from the database's keys). */
export interface StructureReads {
    kind: 'unit' | 'rank' | 'position' | 'certification' | 'specialisation';
    id: number;
    readers: Array<{
        table: string;
        column: string;
        effect: 'cascade' | 'unlink' | 'blocks';
        words: string;
        /** Rows pointing at the object now; null = could not be counted. Members count live members only. */
        count: number | null;
    }>;
}

/** admin:preview_position_requirements — what a changed bar would advise (named before the save). */
export interface PositionRequirementsPreview {
    positionId: number;
    /** Live members holding the position now. */
    holders: number;
    /** Of them, those the PROPOSED bar leaves below it — they keep the position. Named up to 50. */
    belowAfter: { count: number; named: Array<{ id: number; name: string }>; more: number };
    /** Live members (Clients aside) who meet the current bar, and who would meet the proposed one. Exact. */
    meeting: { before: number; after: number };
}

/** `console_page_meta?page=` — the page footnote. */
export interface ConsolePageMeta {
    page: import('./lib/adminConsole/pages.js').ConsolePageId;
    /** The permission the footnote names: the first of the page's own the viewer holds. */
    permission: string;
    /** Its words in the permission catalogue; null when the catalogue has none. */
    label: string | null;
    /** How many OTHER people hold it; 'many' past the holder cap. */
    others: ConsoleBlock<number | 'many'>;
}

/**
 * One "needs a human" row on the console home, sorted by consequence then age. The last export is never one (not an
 * action owners are reminded of; the export and its date stay on Data & maintenance).
 */
export type NeedsHumanItem =
    | { kind: 'over_capacity'; members: number; limit: number; writesStopAt: string | null }
    | { kind: 'ban_appeals'; count: number; oldestAt: string | null }
    | { kind: 'zero_holder_permissions'; count: number }
    | { kind: 'terms_unpublished'; clients: number }
    | { kind: 'setup'; answered: number; total: number };
export type NeedsHumanKind = NeedsHumanItem['kind'];

/** The figures each area card may carry (a figure that justifies opening it, or none). */
export interface ConsoleAreaFacts {
    people: { appealsWaiting?: number; membersNoUnit?: number; members?: number; limit?: number | null };
    structure: { emptyUnits?: number; vacantPositions?: number; setsWithOneHolder?: number };
    /** Only for admin:config:features: a viewer there by gov:admin alone is sent no count. */
    modules: { on?: number; of?: number };
    connections: {
        discord?: 'set_up' | 'not_set_up';
        radio?: 'set_up' | 'not_set_up';
        ai?: 'own_key' | 'not_set_up';
        intelFeeds?: number;
        /**
         * For a viewer who opens What's working: MyRSI's incident and degraded notices live for this org's members now; null
         * when they could not be read (never 0 for "could not tell").
         */
        openIncidents?: number | null;
    };
    /** Each figure only for a viewer who opens its page: Public page, Colour, Legal. */
    public: { pageLive?: boolean; customTheme?: boolean; termsPublished?: boolean };
    /** No figure (it is a fact on Data & maintenance alone). */
    platform: Record<string, never>;
}

/** One row of the owner's set-up list as the server reads it. */
export interface SetupRowState {
    key: import('./lib/adminConsole/setupDecisions.js').SetupDecisionKey;
    answered: boolean;
    answeredAt: string | null;
    /** The row's facts (lib/adminConsole/setupDecisions.ts SetupFactsByKey[key]). */
    facts: ConsoleBlock<Record<string, unknown>>;
}

export interface SetupSummary {
    /** The release line (lib/version.ts RELEASE_KEY). */
    release: string;
    rows: SetupRowState[];
    answered: number;
    total: number;
}

/** The `console_home` subset (1b / 1c). */
export interface ConsoleHome {
    /** The pages the viewer can open, in rail order. */
    pages: import('./lib/adminConsole/pages.js').ConsolePageId[];
    /** "{m} of {limit} members · {c} clients" — for the capacity page's readers only. */
    counts?: ConsoleBlock<{ members: number; limit: number | null; clients: number }>;
    needsHuman: { items: NeedsHumanItem[]; unavailable: NeedsHumanKind[] };
    areas: { [A in import('./lib/adminConsole/pages.js').ConsoleAreaId]?: ConsoleBlock<ConsoleAreaFacts[A]> };
    /** The set-up list (admin:config:features holders only). */
    setup?: ConsoleBlock<SetupSummary>;
}

/** A module as the Modules page draws it (1m: what it is, what it is doing now, who a switch reaches). */
export interface ConsoleModuleRow {
    /** The registry key (lib/modules.ts MODULES; the page draws them in that order). */
    key: string;
    on: boolean;
    /** The permission that shows the module; null for one everyone sees, or a connector. */
    viewPermission: string | null;
    /** Live members (Clients aside) who hold it — "hides Warehouse for 61 members"; 'many' past the holder cap. */
    holders: ConsoleBlock<number | 'many'> | null;
    /** What it is doing right now, from its own records (1m "Right now:") — only while it is on, and only where a module has figures. */
    now?: ConsoleBlock<Array<{ count: number; words: string }>>;
}

/** The `console_modules` subset (Modules, 1m). */
export interface ConsoleModules {
    modules: ConsoleModuleRow[];
    /**
     * Duty shifts: who its switch reaches, counted like a module's — the live members (Clients aside) holding the duty
     * control's permission (`user:toggle_duty`; the set-up list's duty row counts the same), 'many' past the holder
     * cap. Never the roster a browser happens to hold.
     */
    duty?: { permission: string; holders: ConsoleBlock<number | 'many'> };
}

export type AnalyticsRange = '7d' | '30d' | '6m';

/** What the requests filed in a range came to (1o's five words): in flight now, or how they closed. */
export interface RequestOutcomes { success: number; active: number; cancelled: number; aborted: number; failedOrRefused: number }

/** The `admin_analytics` subset. */
export interface AdminAnalytics {
    range: AnalyticsRange;
    from: string;
    to: string;
    /** Requests in the range under the board's own scope: the org's, or only the viewer's ('yours'). */
    requests: ConsoleBlock<{
        scope: 'org' | 'yours';
        filed: number;
        closed: number;
        succeeded: number;
        failed: number;
        stoodDown: number;
        /** The requests FILED in the range by what each came to (1o "Mission outcomes"; success rate = success / filed). */
        outcomes: RequestOutcomes;
        /** Per day (7d, 30d) or per month (6m), oldest first; `outcomes` stacks the ones filed in that bucket (1o's activity). */
        activity: Array<{ bucket: string; filed: number; closed: number; outcomes: RequestOutcomes }>;
        byType: Array<{ type: string; count: number }>;
        /** Active service types nobody asked for in the range. */
        typesNotRequested: string[];
    }>;
    /**
     * Operations Active now, and published ones starting in the next 24 hours (1o "2 tonight"): the org's for
     * operations:manage, else the ones the viewer can see. Absent with Operations off.
     */
    operations?: ConsoleBlock<{ scope: 'org' | 'visible'; active: number; startingSoon: number }>;
    /** Clients on the register (admin:view:clients only). */
    clients?: ConsoleBlock<{ registered: number; joinedInRange: number }>;
    /** Open applications (an HR case permission, HR on). */
    applications?: ConsoleBlock<{ open: number }>;
    /** Members who joined, by month, the last six months (Clients aside). */
    memberJoins: ConsoleBlock<Array<{ month: string; joined: number }>>;
}

/** The `admin_data` subset (Platform › Data & maintenance, 1n). */
export interface AdminDataSubset {
    /** When the org was last exported from the server settings. */
    lastExportedAt: ConsoleBlock<string | null>;
    /** The wiki's page count, when the Wiki is on and the viewer works with its tools. */
    wiki?: ConsoleBlock<{ pages: number }>;
}

/** admin:data_purge_preview — the exact count, what goes with it, what stays, and the phrase. */
export interface PurgePreview {
    target: import('./lib/console/purgeTargets.js').PurgeTargetId;
    olderThanDays: number;
    /** Rows whose every date is strictly before this go (the target's `datedBy` says which dates). */
    cutoff: string;
    count: number;
    /** What goes with them, counted; null = not counted (too many, or a read failed). */
    cascade: Array<{ table: string; words: string; count: number | null }>;
    /** What else goes with them, named but not counted (every other table that hangs off them). */
    alsoGoes: string[];
    survives: string[];
    /** Operations only: how many members' records list them (1n "op credits on 389 member records"); null = not counted. */
    members?: number | null;
    phrase: string;
    /** More than one purge may delete (PURGE_MAX_ROWS): the confirm will refuse; pick an older cut-off. */
    overLimit: boolean;
}

/** admin:data_purge — what was confirmed and what was deleted (never more than confirmed). */
export interface PurgeResult {
    target: import('./lib/console/purgeTargets.js').PurgeTargetId;
    olderThanDays: number;
    confirmed: number;
    deleted: number;
}
