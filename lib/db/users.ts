
import { randomBytes } from 'node:crypto';
import { parseHomeLayout, type HomeLayout } from '../homeLayout.js';
import { User, ClearanceHistoryEntry, PositionHistoryEntry, type ListMeta, type PersonnelChange, type HeartbeatAnswer, type StaffNoteField } from '../../types.js';
import { assertStaffNotesText, planStaffNoteSave, writeStaffNotes, STAFF_NOTE_COLUMN, type StaffNoteSavePlan } from './staffNoteLinks.js';
import { supabase, handleSupabaseError, broadcastToOrg, getSystemRoles, type SystemRoles } from './common.js';
import { assertIdsInOrg } from './assertIds.js';
import { matchWords, pgCodeOf, rowsOrThrow } from './search/text.js';
import type { Tables } from './rows.js';
import { toUser, toReputationHistoryEntry } from './mappers.js';
import { toLiveRecheckUser, toSessionUser, type LiveRecheckUser, type SessionUser } from '../sessionUser.js';
import { lapseClearanceRows } from './clearanceLapse.js';
import { startRead } from '../startRead.js';
import { grantLevelAsRead, holdsSystemAdminRole } from './clearanceGrant.js';
import { clearanceGrantable } from '../hireFollowUps.js';
import { CLEARANCE_REVIEWED_LEVEL, CLIENT_CLEARANCE_WORDS, mayHaveLapsed } from '../clearanceLapse.js';
import { getAllSettings } from './system.js';
import { getDiscordMember, pushDiscordRolesForUser, getDiscordUserById, buildGlobalAvatarUrl } from '../discord.js';
import { roleSyncHeld } from '../discordRoleHold.js';
import { updateOrgMemberCount, promoteCapOf, promoteClientCapped, isMemberCapExceeded } from './organizations.js';
import { getPlatformSettings, getSessionRevocationWatermark } from './platform.js';
import { maintenancePhase, maintenanceStamp } from '../maintenanceWindow.js';
// One-way: lib/db/tenantNotices.ts never imports this module.
import { getPlatformNoticesStamp } from './tenantNotices.js';
import { withdrawCraftingOffers } from './blueprints.js';
// One-way: duty.ts never imports this module (it carries its own assertUserInOrg), so
// the removal path can close a shift without a cycle.
import { endShift } from './duty.js';
// A move to the Client role leaves the crew (dutyCrews never imports this module).
import { leaveCrewOnDemote } from './dutyCrews.js';
// Leaving (a delete, a move to the Client role) opens the member's watches.
import { releaseWatchesOnLeaving } from './dutyWatches.js';
import { isValidTimezone, isValidDateFormat } from '../time.js';
import { cleanDisplayName } from '../displayName.js';
import { isAllowedPushEndpoint, pushKeysOf, pushExpiryOf, pushDeviceLabelOf } from '../pushEndpoint.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { sanitizeMemberAvatarUrl } from '../imageUrl.js';
import { SecurityDenial, RenderableDenial, clientRoleUnplacedDenial, refusedDenial, ACTOR_UNKNOWN_WORDS, WroteThenFailed } from '../errors.js';
import { auditId, recordGoneDenial, RECORD_GONE_WORDS } from './recordGone.js';
import { noteSessionsEnded, SESSIONS_ENDED_KEPT_MS } from '../endedSessions.js';
import { securityAudit } from '../audit.js';
import { sessionRevokeLimiter } from '../authRateLimit.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { mayActOnOwnRecord, OWN_RECORD_WORDS } from '../ownRecord.js';
import { isRetiredPermission, retiredRefusal } from '../retiredPermissions.js';
import { RECORD_EVENT_LABEL_MAX, RANK_REASON_LONG_WORDS, RANK_REASON_MISSING_WORDS, rankReasonOf, type RecordEventField } from '../memberProfile.js';
// The record's change history + its notices (best-effort, never throws; one call per save or bulk
// batch, so a batch is one insert and one notice), the member's offered profile (removed on
// departure), and "who holds a permission".
import { recordChanges, RECORD_CHANGES_MAX } from './personnelChanges.js';
import { HOLDINGS_EMBED, OPEN_HOLDINGS_ONLY, closeAllHoldingsOf, parsePositionIds, positionLabelsInOrg, setHeldPositions, takeUpPositionMany, type HoldingChange } from './positionHoldings.js';
import { deleteProfile } from './memberProfiles.js';
import { DiscordIdHeldTwice, isDiscordIdTaken } from './discordIdOnce.js';
import { readKeyset, ascending, idKey } from './keysetRead.js';
import { ROLE_GRANTS_LIST, ROSTER_ROLE_GRANTS_SELECT, ROSTER_ROLES_CAP } from './roleGrantsSelect.js';
import { usersHoldingPermission, userHoldsPermission } from './permissionHolders.js';
import { mayReadClearanceLevel, mayReadDiscordId, mayReadOwnOnly, mayReadReputation, mayReadStaffNote } from './userFilters.js';
import { mayReadProbation } from '../personnelVisibility.js';
import type { DeleteSelfCheck } from '../deleteSelfCheck.js';
// One-way: government/internal.ts never imports this module.
import { vacateAllPositions } from './government/internal.js';
import { releaseBillVotesOf } from './government/notices.js';
import { onMemberGone, onMemberMadeClient } from './government/justice/lifecycle.js';
import { cancelOwnerHullBookings } from './fleetBookings.js';
// One-way: departureNotices.ts never imports this module.
import { endOwnTracksOf, resolveOwedDeparture, sponsorLeftHook } from './departureNotices.js';
import { withdrawOwedSanctionsOf } from './sanctionNotices.js';
import { releaseCasesOf } from './hrCases.js';
import { academyMemberGone } from './academy/gone.js';
import { notificationSettingsMemberGone } from './notificationPrefs.js';
import { dropPushSubscriptions, filterActivelyBanned } from './bans.js';
import { eventsMemberGone } from './eventsGone.js';
import { accessAsksMemberGone, settleAccessAsksAfterChange } from './accessAsks.js';
import { allianceMemberGone, relabelDeletedSenderMessages } from './alliances/gone.js';
import { marketplaceMemberGone } from './marketplace/gone.js';
import { fleetMemberGone } from './fleetGone.js';
import { logisticsMemberGone } from './logisticsGone.js';
import { fileGrantedVettingCase, owedGrantLevelOf, settleRecordGrant, vettingReasonOf, withdrawRecordGrant, type RecordGrant } from './vetting.js';
import { clearanceGrantOwed, resolveClearanceGrant, resolveClearanceOwedWork } from './clearanceNotices.js';
import { signalCutOff, signalSessionEnded } from './commsCutSignal.js';
import { formerMemberLabel } from '../memberChip.js';
import { DELETED_ACCOUNT_CLEARS } from '../peopleOps.js';
import { escapeLikePattern } from '../pgrest.js';
import { withShortLease } from './shortLease.js';
import { verifyRsiHandle } from '../rsi.js';
import { rsiHandleOf } from '../rsiHandle.js';
import { RADIO_ROOM_PREFIX } from '../commsNets.js';
import { log as baseLog } from '../log.js';
import { ROSTER_CAP } from '../rosterCap.js';
import { liveHub } from '../live/hub.js';
import { instantMicros, sameInstant } from '../instant.js';

const log = baseLog.child({ module: 'db.users' });

// ---------------------------------------------------------------------------
// Every list read here is bounded AND deterministically ordered — a `.limit()`
// without an `.order()` returns an arbitrary slice. Caps are sized at ~10x the
// largest plausible real value so they can never truncate a live org's data;
// they exist to bound the worst case on the shared service-role pool, not to
// paginate the UI.
// ---------------------------------------------------------------------------

// Whole-roster reads. Deliberately huge: this is a backstop, not a page size,
// and truncating the roster would silently hide members. The capped reads that
// use it are one- or two-column projections (id/is_duty/user_id), so even the
// full 10k rows is a small payload — and no tenant on this platform is anywhere
// near 10,000 members.
const ROSTER_SCAN_LIMIT = 10000;

// Roster reads that use the HEAVY multi-embed USER_SELECT_QUERY (role +
// permissions + rank + unit + positions + clearance + markers + achievements +
// conduct). Those cost far more per row, and every caller of this cap is already
// narrowed to a small subset (e.g. the org's Admin-role holders), so it is sized
// for that subset rather than the whole roster.
const HEAVY_USER_LIST_LIMIT = 500;

// Append-only per-user history/audit trails (clearance, reputation, position,
// ratings). Newest-first, so the cap trims the oldest tail.
const HISTORY_LIST_LIMIT = 500;

// Per-org reference/config tables read by the sync paths (rank/role mappings).
const REF_LIST_LIMIT = 500;

// The global permission catalogue and the per-role grants that join to it. The
// catalogue is a fixed, code-defined list (~95 entries in GLOBAL_PERMISSIONS,
// lib/db/system.ts); roleTier() derives an actor's privilege tier from a role's
// full grant set, so a truncated read could UNDER-report a role's tier and let a
// privilege check pass that should fail. 1000 is >10x the catalogue.
const PERMISSION_CATALOG_LIMIT = 1000;

// Privilege TIERS, as resolved by roleTier()/tierOfRole() below: a role is placed
// by IDENTITY when it is one of the org's four system roles (Client < Member <
// Dispatcher < Admin, resolved through getSystemRoles so a RENAMED system role
// still lands in the right slot) and, only for custom roles, by its permission
// grants. Named because the escalation guards now compare against them instead of
// `actor.role === 'Admin'`.
//
// `actor.role` is NOT a permission fact: inferUserRoleTier (lib/db/mappers.ts)
// maps any role whose NAME is admin/administrator/commander/director to
// UserRole.Admin before a single permission is consulted, and role names are free
// text (addRole applies no reserved-name check). A role literally called
// "Commander" therefore used to clear both guards in this file — the same defect
// class already fixed in lib/db/userFilters.ts. roleTier() never looks at a name,
// so it cannot be spoofed that way, and it does NOT widen to Dispatcher: the
// Dispatcher system role is matched by id and pinned at tier 3 even though
// DISPATCHER_DEFAULT_PERMS grants it `admin:access`.
const CLIENT_ROLE_TIER = 1;
/** Exported so lib/maintenanceAdmin.ts compares against the SAME constant rather than
 *  a hand-copied 4 — the two decide the same question (is this caller an org Admin?)
 *  and a divergence would silently widen or narrow the maintenance bypass. */
export const ADMIN_ROLE_TIER = 4;

/**
 * The guard's tier for a CUSTOM role, from its grants. The ONE copy of the rule: tierOfRole,
 * roleTier and the roles editor (lib/db/rolesEditor.ts) all read it, so the tier a save is
 * checked against is the tier the next assignment will read. None of the four inputs is an
 * implication-ladder key (lib/permissionImplications.ts), so a literal includes is the gate's
 * answer here. Pure.
 */
export function tierOfGrants(grants: readonly string[]): number {
    if (grants.includes('admin:access')) return ADMIN_ROLE_TIER;
    if (grants.some((n) => n === 'request:dispatch' || n === 'request:triage')) return 3;
    if (grants.some((n) => n === 'request:accept' || n === 'user:toggle_duty')) return 2;
    return CLIENT_ROLE_TIER;
}

/**
 * A role's guard tier given its grants: one of the four system roles by its SLOT (so a rename
 * can neither dodge nor forge it), any other role by tierOfGrants. Pure — the caller supplies
 * the grants, which is how the roles editor asks "what tier WOULD this role be" about a
 * proposed set before anything is written.
 */
export function tierForRole(roleId: number | null | undefined, grants: readonly string[], sysRoles: SystemRoles): number {
    // Fail CLOSED on a missing role id — `sysIds.indexOf(undefined)` would otherwise match an
    // unresolved system-role slot and return its tier.
    if (!roleId) return CLIENT_ROLE_TIER;
    const sysIds = [sysRoles.client?.id, sysRoles.member?.id, sysRoles.dispatcher?.id, sysRoles.admin?.id];
    const idx = sysIds.indexOf(roleId);
    if (idx >= 0) return idx + 1;
    return tierOfGrants(grants);
}

async function broadcastUserUpdate(userId?: number, organizationId?: string, deleted?: boolean) {
    // `deleted` flags a soft-delete so the client's id-ful user_update handler
    // REMOVES the roster row instead of re-fetching it (getUserById doesn't filter
    // deleted_at, so without this flag a 'Former member' ghost lingers in allUsers).
    broadcastToOrg(organizationId, 'user_update', deleted ? { userId, deleted: true } : { userId });
}

// Lightweight query for list/roster views. Excludes the heavy nested arrays
// (limiting_markers, full certifications, full commendations, conductRecord)
// which are only read in admin/personal detail views — those views lazy-load
// via the user_detail query target.
//
// What we KEEP and why:
//  - specializations: DispatchModal and AddResponderModal display the first
//    2 spec tags inline as soon as the modal opens. Smallest of the joins.
//  - certifications/commendations as ID-only stubs: bulk-award modals
//    (AwardCertificationModal, AwardSingleCertificationModal) filter members
//    who already hold a cert/commendation. They only need the template IDs
//    for that filter — display of names/dates happens in detail views which
//    lazy-load full data. Projecting only the ID column keeps payload tiny
//    while preserving the existing UX.
//
// What we DROP and why:
//  - limitingMarkers: only read in admin clearance UI and the security-vetting
//    view, both of which lazy-load full user data.
//  - conductRecord: largest free-text contributor; only displayed in the
//    admin detail view's Conduct tab and personal MyConductTab (which reads
//    from currentUser, hydrated separately and full).
// The base users columns toUser reads (no wildcard). DROPPED vs the old `*`:
// auth_user_id (not read by toUser nor any raw consumer — tsc-verified) and the
// operational columns last_active_at/discord_synced_at/avatar_refreshed_at (read via
// dedicated queries). deleted_at is kept (read raw by findUserByDiscordId). The 3 FK
// columns (rank_id/unit_id/clearance_level_id) are kept as belt-and-suspenders; the two
// position slots are retired (028 nulled them); a member's positions ride
// HOLDINGS_EMBED, their holdings, and toUser keeps the open ones (heldPositionsOf).
// home_layout is deliberately NOT here; it is a self-only preference read by the self
// row alone (the boot bundle's currentUser and user_detail?id=self, both getUserById →
// USER_SELECT_QUERY), so it rides the by-id detail query below and never the roster
// list; the widest users read would otherwise select every member's arrangement only to
// strip it for all but self.
const USER_BASE_COLS = 'id, organization_id, created_at, discord_id, name, avatar_url, rsi_handle, reputation, role_id, rank_id, unit_id, clearance_level_id, job_title, is_duty, admin_notes, personnel_notes, voice_channel_name, deleted_at, rsi_handle_pending, rsi_verification_code, probation_start, probation_end, display_name, timezone, date_format, is_affiliate, is_vip, tenure_start_date, tokens_valid_from, departed_at, clearance_reviewed_at';

// The member's callsign rides every users read that feeds the roster or a self record, through a
// to-one embed of their offered profile (member_profiles, 1:1 on user_id). ONLY the callsign: it
// has no hide switch, so it is roster-safe; the intro, the week and the switches are read by the
// record alone (lib/db/memberRecord.ts). The FK is named because member_profiles has TWO FKs to
// users (user_id, updated_by). Migration 012 must be applied BEFORE this deploys: this embed is in
// the login's select. A missed step degrades, it does not lock everyone out: every read that
// carries the embed retries ONCE without it on a relation-missing error (withProfileEmbed below),
// so the member signs in with no callsign, and the sign-in fallback in getUserById /
// getUserByAuthId never carries it at all.
const PROFILE_CALLSIGN_EMBED = 'profile:member_profiles!member_profiles_user_id_fkey(callsign)';

// A role's grants, as every member read that carries them embeds them (one definition, lib/db/roleGrantsSelect.ts: the
// embed below, and the roster's own read of them once per role, ROSTER_ROLE_GRANTS_SELECT).
/** The role's own columns, which every member read carries. `!inner`: a member with no role is no member any read returns. */
const ROLE_OWN_COLS = 'id, name, description';
/** The role with its grants on the member's row (the session, the detail and the list selects). */
const ROLE_GRANTS_EMBED = `role:roles!inner(${ROLE_OWN_COLS}, ${ROLE_GRANTS_LIST})`;
/**
 * The roster's role on each row WITHOUT its grants. A role's grants are the same for every member holding it (126 names
 * for the seeded Member), so carrying them on every row was about half of each roster page's bytes from the database and
 * 90% of its time. The roster reads them once per role (ROSTER_ROLE_GRANTS_SELECT) and sets them on each row as this
 * embed would have (attachRosterRoleGrants), so toUser, the strip and the wire see what they saw.
 */
const ROSTER_ROLE_EMBED = `role:roles!inner(${ROLE_OWN_COLS})`;
export { ROSTER_ROLE_GRANTS_SELECT };

// The detail select's parts the lean session select, the list select and the roster share, word for word (one definition:
// none can drift).
const RANK_EMBED = 'rank:ranks(id, name, icon_url, sort_order)';
/**
 * The member's unit, its id and name. Every reader of a member's unit reads those two (User['unit'] is MemberUnit, so a reader
 * of more fails to compile); the rest of the unit is the unit's own (the `units` list, the unit's page). It was 12 columns on
 * every users read: on a 40-member roster about 26.6 KB of the 77.7 KB body (tests/egressRoster.test.ts).
 */
const MEMBER_UNIT_EMBED = 'unit:units!unit_id(id, name)';
const CLEARANCE_EMBED = 'clearance_level:security_clearances(id, level, name, description)';
/** The list select's three record embeds: ids and the specialisation tags alone (the record reads the rest). */
const LIST_SPECIALIZATIONS_EMBED = 'specializations:user_specializations(specialization:specialization_tags(id, name, description, icon, image_url))';
const LIST_CERTIFICATIONS_EMBED = 'certifications:user_certifications!user_id(certification:certifications(id))';
const LIST_COMMENDATIONS_EMBED = 'commendations:user_commendations!user_id(commendation:commendations(id))';

/** The list select's embeds after the role, the same for every list read (the roster's, rosterSelectOf, the clearance by its gate). */
const USER_LIST_AFTER_ROLE = `
    ${RANK_EMBED},
    ${MEMBER_UNIT_EMBED},
    ${HOLDINGS_EMBED},
    ${CLEARANCE_EMBED},
    ${LIST_SPECIALIZATIONS_EMBED},
    ${LIST_CERTIFICATIONS_EMBED},
    ${LIST_COMMENDATIONS_EMBED}
`;

/** The list select without the v16 profile embed (the auth fallback's, and the retry's). Its role carries its grants. */
const USER_LIST_SELECT_BASE = `
    ${USER_BASE_COLS},
    ${ROLE_GRANTS_EMBED},${USER_LIST_AFTER_ROLE}`;

export const USER_LIST_SELECT_QUERY = `${USER_LIST_SELECT_BASE},
    ${PROFILE_CALLSIGN_EMBED}
`;

// =============================================================================
// The roster selects what its viewer may see.
//
// The roster used to read every users column the list select reads for every member, and the strip (lib/db/userFilters.ts
// stripSensitiveUserFields, the allowlist authority) then dropped what the viewer may not read. So other members' Discord ids,
// staff notes, probation dates, clearances, reputations and RSI verification codes left the database for viewers who are never
// sent them. Now each gated column joins the roster's select only when the strip's OWN rule keeps it on ANOTHER member's row
// for this viewer (ROSTER_GATE_RULES below, the functions the strip itself asks), and the two columns no roster row ever
// carries to anyone are not read at all (`deleted_at`, null under the roster's own filter; `tokens_valid_from`, the
// revocation watermark, which the strip sends nobody). The strip still runs on every row and stays the authority.
//
// The viewer's OWN row is the one row the strip keeps more on (their Discord id, notes, probation, clearance, reputation, and
// the self-only settings), and the browser reads that row (SessionContext spreads the roster's self row over currentUser and
// compares its voice net, reputation and clearance). The viewer's own record is already read in full on every request (the
// session's member: every users column and the clearance as it reads, lib/sessionUser.ts), so those fields are taken from it
// for that one row (ownRowFromViewer): the same values, from the same row, read in the same request. A viewer record that
// cannot stand in for its row (no record, another org's, or one missing any of those fields) is read the widest select,
// as before.
// =============================================================================

/** The roster's gated fields, each kept by the strip under its own rule. `ownOnly`: the five a member alone reads of themself. */
type RosterGate = 'discordId' | 'reputation' | 'adminNotes' | 'personnelNotes' | 'probation' | 'clearance' | 'ownOnly';

type Perms = readonly string[] | null | undefined;
const ROSTER_GATE_RULES: Readonly<Record<RosterGate, { fields: readonly (keyof User)[]; mayRead: (isSelf: boolean, perms: Perms) => boolean }>> = {
    discordId: { fields: ['discordId'], mayRead: mayReadDiscordId },
    // A Client subject's, to CLIENT_REPUTATION_PERMS (the strip asks per row whether the subject is a Client; the select reads
    // the column for every row when some subject could be one, and the strip keeps it on a Client's row alone).
    reputation: { fields: ['reputation'], mayRead: (isSelf, perms) => mayReadReputation(isSelf, perms, true) },
    adminNotes: { fields: ['adminNotes'], mayRead: (isSelf, perms) => mayReadStaffNote('adminNotes', isSelf, perms) },
    personnelNotes: { fields: ['personnelNotes'], mayRead: (isSelf, perms) => mayReadStaffNote('personnelNotes', isSelf, perms) },
    probation: { fields: ['probationStart', 'probationEnd'], mayRead: mayReadProbation },
    clearance: { fields: ['clearanceLevel'], mayRead: mayReadClearanceLevel },
    ownOnly: { fields: ['voiceChannelName', 'timezone', 'dateFormat', 'rsiVerificationCode', 'rsiHandlePending'], mayRead: (isSelf) => mayReadOwnOnly(isSelf) },
};
const ROSTER_GATES = Object.keys(ROSTER_GATE_RULES) as RosterGate[];

/**
 * The roster's users columns, in USER_BASE_COLS' order, each with its gate (null: every row carries it for every viewer).
 * The clearance's gate also takes its embed (CLEARANCE_EMBED) and the stamp its lapse reads.
 */
export const ROSTER_COLUMNS: ReadonlyArray<readonly [string, RosterGate | null]> = Object.freeze([
    ['id', null], ['organization_id', null], ['created_at', null], ['discord_id', 'discordId'], ['name', null], ['avatar_url', null],
    ['rsi_handle', null], ['reputation', 'reputation'], ['role_id', null], ['rank_id', null], ['unit_id', null],
    ['clearance_level_id', 'clearance'], ['is_duty', null], ['admin_notes', 'adminNotes'],
    ['personnel_notes', 'personnelNotes'], ['voice_channel_name', 'ownOnly'], ['rsi_handle_pending', 'ownOnly'],
    ['rsi_verification_code', 'ownOnly'], ['probation_start', 'probation'], ['probation_end', 'probation'], ['display_name', null],
    ['timezone', 'ownOnly'], ['date_format', 'ownOnly'], ['is_affiliate', null], ['is_vip', null], ['tenure_start_date', null],
    ['departed_at', null], ['clearance_reviewed_at', 'clearance'],
] as const);

/** The USER_BASE_COLS no roster row carries to anyone, so the roster never reads them. */
export const ROSTER_NEVER_READ: readonly string[] = Object.freeze(['job_title', 'deleted_at', 'tokens_valid_from']);

/** What the roster reads for one viewer: its select, the same less the callsign embed (the retry), and its own row's fields. */
export interface RosterPlan {
    readonly select: string;
    readonly base: string;
    /** The User fields the viewer's own row takes from the viewer's record (ownRowFromViewer); empty for the widest select. */
    readonly ownRowFromViewer: readonly (keyof User)[];
}

const rosterSelects = new Map<string, { select: string; base: string }>();

/** The roster's select reading these gates' columns: the always columns, the role without its grants, the list's embeds. */
function rosterSelectOf(read: ReadonlySet<RosterGate>): { select: string; base: string } {
    const key = ROSTER_GATES.filter((g) => read.has(g)).join(',');
    const known = rosterSelects.get(key);
    if (known) return known;
    const cols = ROSTER_COLUMNS.filter(([, gate]) => gate === null || read.has(gate)).map(([col]) => col).join(', ');
    const embeds = [RANK_EMBED, MEMBER_UNIT_EMBED, HOLDINGS_EMBED, ...(read.has('clearance') ? [CLEARANCE_EMBED] : []),
        LIST_SPECIALIZATIONS_EMBED, LIST_CERTIFICATIONS_EMBED, LIST_COMMENDATIONS_EMBED];
    const base = `
    ${cols},
    ${ROSTER_ROLE_EMBED},
    ${embeds.join(',\n    ')}
`;
    const out = { select: `${base},
    ${PROFILE_CALLSIGN_EMBED}
`, base };
    rosterSelects.set(key, out);
    return out;
}

/** The widest roster: every gated column, nothing taken from a viewer (a reader that names no plan, and a viewer that cannot stand in). */
const ROSTER_WIDEST: RosterPlan = Object.freeze({ ...rosterSelectOf(new Set(ROSTER_GATES)), ownRowFromViewer: Object.freeze([]) });

/** The fields a viewer record must carry to stand in for its own roster row (every field the strip may keep for self). */
const OWN_ROW_FIELDS: readonly (keyof User)[] = Object.freeze(ROSTER_GATES.flatMap((g) => ROSTER_GATE_RULES[g].fields));

/** The viewer's record stands in for its own row: a member of this org whose record carries every field its row may keep. */
function standsInForOwnRow(organizationId: string, viewer: User | null | undefined): viewer is User {
    if (!viewer || typeof viewer !== 'object') return false;
    if (!Number.isSafeInteger(viewer.id) || viewer.id <= 0 || viewer.organizationId !== organizationId) return false;
    return OWN_ROW_FIELDS.every((f) => Object.prototype.hasOwnProperty.call(viewer, f));
}

/**
 * What the roster reads for this viewer (the session's member, the record the strip's requester is built from: `permissions`
 * as api/query.ts requesterFromUser takes them). A gate's columns are read when the strip keeps its fields on another
 * member's row for this viewer; a gate the strip keeps for self alone is taken from the viewer's record for their own row. No
 * viewer, or one that cannot stand in for its row, is the widest select (every gated column), as before.
 */
export function rosterPlanFor(organizationId: string, viewer?: User | null): RosterPlan {
    if (!standsInForOwnRow(organizationId, viewer)) return ROSTER_WIDEST;
    const perms = viewer.permissions ?? [];
    const read = new Set(ROSTER_GATES.filter((g) => ROSTER_GATE_RULES[g].mayRead(false, perms)));
    const ownRowFromViewer = ROSTER_GATES
        .filter((g) => !read.has(g) && ROSTER_GATE_RULES[g].mayRead(true, perms))
        .flatMap((g) => ROSTER_GATE_RULES[g].fields);
    return { ...rosterSelectOf(read), ownRowFromViewer };
}

/**
 * The viewer's own roster row with the fields its plan did not read, from the viewer's record (rosterPlanFor), as toUser maps
 * them from the row: a clearance the record holds as undefined (lapsed to none) is the row's null. Every other row as read.
 */
export function ownRowFromViewer(rows: User[], viewer: User | null | undefined, plan: RosterPlan): User[] {
    if (!viewer || plan.ownRowFromViewer.length === 0) return rows;
    return rows.map((u) => {
        if (u.id !== viewer.id) return u;
        const own: Partial<Record<keyof User, unknown>> = {};
        for (const f of plan.ownRowFromViewer) own[f] = f === 'clearanceLevel' ? (viewer.clearanceLevel ?? null) : viewer[f];
        return { ...u, ...own } as User;
    });
}

/** The roster's widest select (no viewer, or one that cannot stand in for its own row). */
export const ROSTER_SELECT = ROSTER_WIDEST.select;
/** The widest select without the v16 profile embed (readRosterWindow's retry). */
export const ROSTER_SELECT_BASE = ROSTER_WIDEST.base;

// Full query for detail views (includes all nested relations). home_layout rides ONLY here — the self read (see
// USER_BASE_COLS); toUser maps its absence to `homeLayout: undefined`, and userFilters keeps it for self alone. The awarders
// and conduct authors carry display_name so the record names them the way every other surface does (toUser prefers the
// override); nothing else about them. Each certificate holding carries its review date and its certificate's refresh interval,
// so toUser marks one past its interval `needsReview` (the record's Awards tab; the member keeps it). The detail select's
// parts the lean session select shares are defined above with the list select's (RANK_EMBED and the rest).
const MARKERS_EMBED = 'limiting_markers:user_limiting_markers(marker:security_limiting_markers(id, name, code, description, sync_restricted))';
/** The detail select's record embeds (specialisations, certificates, commendations, the conduct record), the record's plan's too. */
const RECORD_RECORD_EMBEDS = `specializations:user_specializations(specialization:specialization_tags(id, name, description, icon, image_url)),
    certifications:user_certifications!user_id(awarded_at, reviewed_at, awardedBy:users!awarded_by(id, name, display_name, avatar_url, deleted_at), certification:certifications(id, name, description, icon, image_url, refresh_months, refresh_set_at)),
    commendations:user_commendations!user_id(id, awarded_at, reason, awardedBy:users!awarded_by(id, name, display_name, avatar_url, deleted_at), commendation:commendations(id, name, description, icon, image_url)),
    conductRecord:conduct_records!user_id(id, type, reason, created_at, withdrawn_at, enteredBy:users!entered_by_id(id, name, display_name, avatar_url))`;

/** The detail select without the v16 profile embed (the relation-missing retry's). */
const USER_SELECT_BASE = `
    ${USER_BASE_COLS}, home_layout,
    ${ROLE_GRANTS_EMBED},
    ${RANK_EMBED},
    ${MEMBER_UNIT_EMBED},
    ${HOLDINGS_EMBED},
    ${CLEARANCE_EMBED},
    ${MARKERS_EMBED},
    ${RECORD_RECORD_EMBEDS}
`;

export const USER_SELECT_QUERY = `${USER_SELECT_BASE},
    ${PROFILE_CALLSIGN_EMBED}
`;

/**
 * The member record's subject select for this viewer (getPersonnelRecord's read, started beside the gates: api/query.ts
 * startSubjectBeside). The strip (lib/db/userFilters.ts) stays the authority over what the record shows; a column leaves the
 * select only where the strip could not keep its field for this viewer whatever their offices grant.
 *   - admin_notes and discord_id unless the viewer's ROLE grants admin:user:update (discord_id kept for the member), and the
 *     markers unless it grants admin:user:manage_clearance (kept for the member). Both are NEVER_OFFICE_GRANTABLE
 *     (lib/officeGrants.ts) and nothing implies them, so the session member's role grants, read before the acting read
 *     resolves, decide them as the strip's acting set does;
 *   - the member's own fields, for anyone else: home_layout, date_format, voice_channel_name, the RSI verification pair and
 *     tokens_valid_from (the strip sends them to the member alone, or to no one). Not timezone: another viewer's profile
 *     reads its offset (lib/memberProfile.ts othersView).
 * The personnel notes, the conduct record and probation stay read (office-grantable). Same filters and statement
 * (recordSubjectRow); the widest plan is USER_SELECT_QUERY itself. tests/personnelRecordPeerSelect.test.ts.
 */
export interface RecordPlan { select: string; base: string }
const RECORD_WIDEST: RecordPlan = { select: USER_SELECT_QUERY, base: USER_SELECT_BASE };
/** The users columns only the member reads of their own record. */
export const RECORD_SELF_ONLY_COLS: readonly string[] = Object.freeze(['date_format', 'voice_channel_name', 'rsi_verification_code', 'rsi_handle_pending', 'tokens_valid_from']);

export function recordPlanFor(viewer: Pick<User, 'id' | 'permissions'> | null | undefined, targetId: number): RecordPlan {
    if (!viewer) return RECORD_WIDEST;
    const isSelf = viewer.id === targetId;
    const roleHolds = (p: string) => Array.isArray(viewer.permissions) && viewer.permissions.includes(p);
    const editor = roleHolds('admin:user:update');
    const markers = isSelf || roleHolds('admin:user:manage_clearance');
    if (isSelf && editor && markers) return RECORD_WIDEST;
    const drop = new Set<string>(isSelf ? [] : RECORD_SELF_ONLY_COLS);
    if (!editor) drop.add('admin_notes');
    if (!editor && !isSelf) drop.add('discord_id');
    const cols = USER_BASE_COLS.split(', ').filter((c) => !drop.has(c)).join(', ');
    const base = `
    ${cols}${isSelf ? ', home_layout' : ''},
    ${ROLE_GRANTS_EMBED},
    ${RANK_EMBED},
    ${MEMBER_UNIT_EMBED},
    ${HOLDINGS_EMBED},
    ${CLEARANCE_EMBED},${markers ? `
    ${MARKERS_EMBED},` : ''}
    ${RECORD_RECORD_EMBEDS}
`;
    return { select: `${base},
    ${PROFILE_CALLSIGN_EMBED}
`, base };
}

// The member as the gates read them (lib/sessionUser.ts): the detail select less the record's own embeds (specialisations,
// certificates, commendations, the conduct record) and the self-only home_layout. Every users column and every embed a
// gate reads is kept, in the detail select's own words. tests/sessionLeanRead.test.ts derives the difference from the two
// strings and proves it feeds SESSION_READ_OMITS alone.
/** The member columns and the gates' embeds, with no role: the live relay's re-judging reads the role's grants once per role. */
const USER_SESSION_MEMBER_COLS = `
    ${USER_BASE_COLS},
    ${RANK_EMBED},
    ${MEMBER_UNIT_EMBED},
    ${HOLDINGS_EMBED},
    ${CLEARANCE_EMBED},
    ${MARKERS_EMBED}
`;

/** The lean session select without the v16 profile embed (the relation-missing retry's). */
const USER_SESSION_SELECT_BASE = `${USER_SESSION_MEMBER_COLS},
    ${ROLE_GRANTS_EMBED}
`;

export const USER_SESSION_SELECT_QUERY = `${USER_SESSION_SELECT_BASE},
    ${PROFILE_CALLSIGN_EMBED}
`;

/**
 * The users columns re-judging leaves out of the lean select: each feeds only LIVE_RECHECK_OMITS (lib/sessionUser.ts), which no
 * gate reads (tests/liveRecheckLean.test.ts derives the fields from these columns and proves it).
 */
export const LIVE_RECHECK_DROPPED_COLS = Object.freeze([
    'admin_notes', 'personnel_notes', 'rsi_verification_code', 'rsi_handle_pending', 'voice_channel_name',
    'probation_start', 'probation_end', 'job_title', 'reputation', 'is_vip', 'is_affiliate',
] as const);
const LIVE_RECHECK_COLS = USER_BASE_COLS.split(', ').filter((c) => !(LIVE_RECHECK_DROPPED_COLS as readonly string[]).includes(c)).join(', ');
/** Re-judging's member columns and the gates' embeds, with no role: the lean select's own words less LIVE_RECHECK_DROPPED_COLS. */
const USER_LIVE_RECHECK_MEMBER_COLS = `
    ${LIVE_RECHECK_COLS},
    ${RANK_EMBED},
    ${MEMBER_UNIT_EMBED},
    ${HOLDINGS_EMBED},
    ${CLEARANCE_EMBED},
    ${MARKERS_EMBED}
`;

/** Re-judging's members select for a chunk read with its roles apart (getMembersForLiveRecheck), the role read once per role. */
export const USER_LIVE_RECHECK_QUERY = `${USER_LIVE_RECHECK_MEMBER_COLS},
    ${PROFILE_CALLSIGN_EMBED}
`;
const USER_LIVE_RECHECK_BASE = USER_LIVE_RECHECK_MEMBER_COLS;

/** Re-judging's members select for a smaller chunk: the same, each member's role embedded as the session select embeds it. */
const USER_LIVE_RECHECK_ROLE_BASE = `${USER_LIVE_RECHECK_MEMBER_COLS},
    ${ROLE_GRANTS_EMBED}
`;
export const USER_LIVE_RECHECK_ROLE_QUERY = `${USER_LIVE_RECHECK_ROLE_BASE},
    ${PROFILE_CALLSIGN_EMBED}
`;

/** The role's own columns and grants as the session select embeds them (ROLE_GRANTS_EMBED's inside, word for word). */
export const ROLE_GRANTS_SELECT = ROLE_GRANTS_EMBED.slice(ROLE_GRANTS_EMBED.indexOf('(') + 1, -1);

/** The error PostgREST / Postgres answer when the member_profiles relation is not there. */
type ReadError = { code?: string; message?: string } | null | undefined;

/**
 * v16-upgrade.sql has not run, or PostgREST's schema cache has not picked it up: the embed names a relation
 * that does not exist (PGRST200 "Could not find a relationship", 42P01 undefined table).
 */
export function isProfileRelationMissing(error: ReadError): boolean {
    if (!error) return false;
    if (error.code === 'PGRST200' || error.code === '42P01') return true;
    return typeof error.message === 'string' && error.message.includes('Could not find a relationship');
}

let profileEmbedMissingLogged = false;

/** Logged once per process: the first miss is the signal, a line per request would bury it. */
function noteProfileEmbedMissing(where: string, error: ReadError): void {
    if (profileEmbedMissingLogged) return;
    profileEmbedMissingLogged = true;
    log.error('member_profiles is unreachable — users are read without their callsign; apply migration 012', { where, code: error?.code });
}

/**
 * Run a users read (or a write that returns its row) with the callsign embed, and once more WITHOUT
 * it when the member_profiles relation is missing: sign-in and the roster degrade to "no callsign"
 * instead of failing for everyone. PostgREST resolves an embed before it runs the statement, and a
 * 42P01 fails the whole statement, so a retried write never ran the first time.
 */
async function withProfileEmbed<R extends { error: ReadError }>(
    where: string,
    run: (select: string) => PromiseLike<R>,
    withEmbed: string,
    withoutEmbed: string,
): Promise<R> {
    return profileEmbedRetry(where, await run(withEmbed), run, withoutEmbed);
}

/**
 * withProfileEmbed's second half, from what the embedded read answered: that answer, or (the relation missing) the note and
 * the callsign-less retry. Apart so a read started early sends its first statement alone and runs this only when finished
 * (startUserDetailRead, startUserForRecord): a refused request sends no retry and writes no line.
 */
async function profileEmbedRetry<R extends { error: ReadError }>(
    where: string,
    first: R,
    run: (select: string) => PromiseLike<R>,
    withoutEmbed: string,
): Promise<R> {
    if (!isProfileRelationMissing(first.error)) return first;
    noteProfileEmbedMissing(where, first.error);
    return run(withoutEmbed);
}

/**
 * Whole-roster cap (getMainState.users — the boot bundle and `main`).
 *
 * No tier value can bound this: `pricing_tiers.max_members` tops out at 3,000 for the largest
 * METERED tier (`pro`) and `enterprise` is explicitly uncapped (max_members NULL — see
 * getTierLimits), so this is a judgement call. 10,000 is >3x the largest metered org and far
 * beyond any real Star Citizen org's active, account-holding roster.
 *
 * The roster is the backing array for member pickers, mention autocomplete, the org chart, the
 * Personnel directory, the duty board and every `users.find(u => u.id === …)` in the client — a member
 * dropped here is invisible product-wide. If a real org ever saturates this, the fix is server-side
 * paging/search for those consumers, NOT a bigger number; `usersMeta.saturated` and the warn are the
 * signal to go do that work.
 */
export { ROSTER_CAP };

/**
 * One response's worth. PostgREST cuts every response at max-rows (1,000 by default) with no
 * error, so a single `.limit(ROSTER_CAP)` silently returned the first 1,000 members of a bigger
 * org. The reader below pages by keyset instead, and never trusts a short page to be the end —
 * an operator can set max-rows lower (the lib/db/permissionHolders.ts rule).
 */
const ROSTER_PAGE_SIZE = 1_000;

/**
 * Round-trip backstop. ROSTER_CAP / ROSTER_MAX_PAGES = 100 rows a page is the lowest max-rows the
 * roster still reads whole under; below that the read stops here and says so (`saturated`).
 */
const ROSTER_MAX_PAGES = 100;

/** A roster row as the lite select returns it — what toUser maps. */
export type RosterRow = NonNullable<Parameters<typeof toUser>[0]>;

/**
 * Where the roster takes its roles' grants from: the rows the answer's combined org-lists read carried under
 * ROSTER_GRANTS_ALIAS, when it asked for them. Anything but a list (not asked, the combined read failed) is read alone.
 */
export interface RosterWindowOptions {
    grants?: Promise<unknown>;
    /** What to read for the viewer (rosterPlanFor); the widest select when absent. The caller finishes the viewer's own row (ownRowFromViewer). */
    plan?: RosterPlan;
}

/** The roster, or the fact that it could not be read. Never `[]` for a failure. */
export type RosterWindow =
    | { failed: false; rows: RosterRow[]; meta: ListMeta }
    | { failed: true };

/** One roster page as a reader asks for it: the org's live members after `afterId`, id-ascending, at most `size` (the count on page 1). */
type RosterPageRead = (withCount: boolean, afterId: number | null, size: number) => PromiseLike<{ data: unknown; error: { code?: string } | null; count?: number | null }>;

/**
 * The roster's keyset paging (readRosterWindow, readRosterCountWindow): pages until it holds min(count, ROSTER_CAP) rows or a
 * page comes back EMPTY (never on a short page), bounded by ROSTER_MAX_PAGES; any page error, or a page with no numeric id,
 * is `{ failed: true }` (logged here). `saturated` as readRosterWindow's meta says it.
 */
async function pageRosterRows(organizationId: string, readPage: RosterPageRead): Promise<{ failed: true } | { failed: false; rows: RosterRow[]; saturated: boolean }> {
    const rows: RosterRow[] = [];
    let total: number | null = null;
    let lastId: number | null = null;
    let pages = 0;
    let stoppedShort = false;
    try {
        for (;;) {
            const target = total !== null ? Math.min(total, ROSTER_CAP) : ROSTER_CAP;
            if (rows.length >= target) break;
            if (pages >= ROSTER_MAX_PAGES) { stoppedShort = true; break; }
            const size = Math.min(ROSTER_PAGE_SIZE, ROSTER_CAP - rows.length);
            const first = pages === 0;
            const { data, error, count } = await readPage(first, lastId, size);
            pages++;
            if (error) {
                log.error('roster page read failed — the roster is omitted', { organizationId, page: pages, code: error.code });
                return { failed: true };
            }
            if (first) total = typeof count === 'number' ? count : null;
            const page = ((data || []) as unknown as RosterRow[]).slice(0, size);
            if (page.length === 0) break;
            const lastRowId = (page[page.length - 1] as { id?: unknown }).id;
            if (typeof lastRowId !== 'number') {
                log.error('roster page carried no numeric id — the roster is omitted', { organizationId, page: pages });
                return { failed: true };
            }
            rows.push(...page);
            lastId = lastRowId;
        }
    } catch (err) {
        log.error('roster read threw — the roster is omitted', { organizationId, page: pages + 1, err });
        return { failed: true };
    }
    const saturated = stoppedShort || (total !== null ? total > ROSTER_CAP : rows.length >= ROSTER_CAP);
    return { failed: false, rows, saturated };
}

/**
 * The org's live roster (not deleted), id-ascending, up to ROSTER_CAP, keyset-paged.
 *
 *   - page 1 asks for the exact count beside the rows, so an org of ≤ 1,000 members is ONE round trip;
 *   - each later page is `id > last id seen`, so a member deleted between pages shifts nothing
 *     (an offset would skip the next member) and nobody is read twice;
 *   - it stops when it holds min(count, ROSTER_CAP) rows or a page comes back EMPTY — never on a
 *     short page; with no count it pages until empty, bounded by ROSTER_CAP;
 *   - any page error is `{ failed: true }` (logged here): the caller omits the roster and its meta
 *     rather than shipping a list that looks like a small org.
 *
 * `meta.saturated` is true when members exist past the cap (count > ROSTER_CAP; with no count,
 * the read filling the cap) or the page backstop stopped the read. `oldestIncludedAt` is null —
 * the roster has no recency order. Not `readExactly` (lib/db/uplift/reads.ts): that refuses a
 * roster that moves mid-read, which on a live org is a flaky boot.
 */
export async function readRosterWindow(organizationId: string | undefined, opts: RosterWindowOptions = {}): Promise<RosterWindow> {
    if (!organizationId) throw new Error('readRosterWindow: organizationId is required');
    // One page: the org's live members after `afterId`, id-ascending, at most `size`. Only the first page asks for the
    // exact count. Once one page finds the profile relation missing, the rest of this read goes without it. The roster's
    // select carries each role without its grants; the org's roles' grants are read once, beside page 1: carried by the
    // answer's combined org-lists read when it asked for them (no statement of their own), else read here.
    const plan = opts.plan ?? ROSTER_WIDEST;
    let select = plan.select;
    const grantsRead = rosterGrantsFrom(organizationId, opts.grants);
    const readPageAs = (sel: string, withCount: boolean, afterId: number | null, size: number) => {
        let q = supabase.from('users')
            .select(sel, withCount ? { count: 'exact' } : undefined)
            .is('deleted_at', null)
            .eq('organization_id', organizationId)
            .is(OPEN_HOLDINGS_ONLY, null);
        if (afterId !== null) q = q.gt('id', afterId);
        return q.order('id', { ascending: true }).limit(size);
    };
    const readPage = async (withCount: boolean, afterId: number | null, size: number) => {
        let res = await readPageAs(select, withCount, afterId, size);
        if (select === plan.select && isProfileRelationMissing(res.error)) {
            noteProfileEmbedMissing('roster', res.error);
            select = plan.base;
            res = await readPageAs(select, withCount, afterId, size);
        }
        return res;
    };
    const paged = await pageRosterRows(organizationId, readPage);
    if (paged.failed) return { failed: true };
    const { rows, saturated } = paged;
    // Each row's role with its grants, as the list select's embed set it. A grants read that failed fails the roster; a role
    // that is not this org's grants nothing, and its members keep their rows (attachRosterRoleGrants).
    let withGrants: RosterRow[] | null;
    try {
        withGrants = await attachRosterRoleGrants(organizationId, rows, await grantsRead);
    } catch (err) {
        log.error('roster role grants read threw — the roster is omitted', { organizationId, err });
        return { failed: true };
    }
    if (!withGrants) return { failed: true };
    // Every member's clearance as it reads (the 12-month lapse), before any caller maps a row.
    let asRead: RosterRow[];
    try {
        asRead = await lapseClearanceRows(withGrants);
    } catch (err) {
        log.error('roster clearance read threw — the roster is omitted', { organizationId, err });
        return { failed: true };
    }
    if (saturated) {
        log.warn('list cap saturated — payload is TRUNCATED', { list: 'users', cap: ROSTER_CAP, returned: rows.length, organizationId });
    }
    return {
        failed: false,
        rows: asRead,
        meta: { cap: ROSTER_CAP, returned: rows.length, saturated, oldestIncludedAt: null },
    };
}

/**
 * The roster as a COUNT reads it (the wiki's reader counts, lib/db/wikiClassify.ts and lib/db/wikiReading.ts): each live
 * member's id, org, role id and clearance as it reads (the lapse needs its review date), under the roster's own row set
 * (`role:roles!inner`: a member with no role is no member any read returns), filters, paging, cap and meta. Never the role's
 * grants (no count reads them, so their read is gone: one statement fewer per count), the record's embeds or the callsign.
 */
export const ROSTER_COUNT_SELECT = 'id, organization_id, role_id, clearance_reviewed_at, role:roles!inner(id), clearance_level:security_clearances(id, level, name, description)';

/** A roster row as the count reads it (ROSTER_COUNT_SELECT), each clearance as it reads. */
export type RosterCountRow = { id: number; organization_id: string; role_id: number | null; clearance_reviewed_at: string | null; clearance_level?: { id?: number; level?: number | null; name?: string; description?: string | null } | null };

/** The count's roster, or the fact that it could not be read. Never `[]` for a failure. */
export type RosterCountWindow =
    | { failed: false; rows: RosterCountRow[]; meta: ListMeta }
    | { failed: true };

/**
 * readRosterWindow's window for a count (ROSTER_COUNT_SELECT): the same members, pages, cap and meta, each clearance lapsed as
 * it reads, and no grants read. A page that fails, or a clearance read that throws, is `{ failed: true }`.
 */
export async function readRosterCountWindow(organizationId: string | undefined): Promise<RosterCountWindow> {
    if (!organizationId) throw new Error('readRosterCountWindow: organizationId is required');
    const readPage: RosterPageRead = (withCount, afterId, size) => {
        let q = supabase.from('users')
            .select(ROSTER_COUNT_SELECT, withCount ? { count: 'exact' } : undefined)
            .is('deleted_at', null)
            .eq('organization_id', organizationId);
        if (afterId !== null) q = q.gt('id', afterId);
        return q.order('id', { ascending: true }).limit(size);
    };
    const paged = await pageRosterRows(organizationId, readPage);
    if (paged.failed) return { failed: true };
    const { rows, saturated } = paged;
    let asRead: RosterRow[];
    try {
        asRead = await lapseClearanceRows(rows);
    } catch (err) {
        log.error('roster count clearance read threw — no count', { organizationId, err });
        return { failed: true };
    }
    if (saturated) log.warn('list cap saturated — payload is TRUNCATED', { list: 'users', cap: ROSTER_CAP, returned: rows.length, organizationId });
    return {
        failed: false,
        rows: asRead as unknown as RosterCountRow[],
        meta: { cap: ROSTER_CAP, returned: rows.length, saturated, oldestIncludedAt: null },
    };
}

/** One role's grants as the roster reads them (ROSTER_ROLE_GRANTS_SELECT). */
type RosterRoleGrants = NonNullable<NonNullable<RosterRow['role']>['role_permissions']>;

/** The roster's roles read: each role's grants by its id, or null when the read failed (never thrown, so it may start early). */
type RosterGrantsRead = Map<number, RosterRoleGrants> | null;

/**
 * The role rows of ROSTER_ROLE_GRANTS_SELECT, into a map; an answer that is no list is null. A row whose `grants` is not a
 * list answers nothing for its role: a member on it is then read by id, and refused with the roster if still unanswered.
 */
function grantsByRoleOf(rows: unknown): RosterGrantsRead {
    if (!Array.isArray(rows)) return null;
    const out = new Map<number, RosterRoleGrants>();
    for (const row of rows as Array<{ id?: unknown; grants?: unknown }>) {
        if (typeof row?.id === 'number' && Array.isArray(row.grants)) out.set(row.id, row.grants as RosterRoleGrants);
    }
    return out;
}

/** The grants the combined read carried, when it is a list; else the roster's own read of them. Never rejects. */
async function rosterGrantsFrom(organizationId: string, carried: Promise<unknown> | undefined): Promise<RosterGrantsRead> {
    const rows = carried ? await carried.catch(() => undefined) : undefined;
    return Array.isArray(rows) ? grantsByRoleOf(rows) : readRosterRoleGrants(organizationId);
}

/**
 * The org's roles' grants, once for the whole roster, this org's alone (`organization_id`), id-ascending, at most
 * ROSTER_ROLES_CAP. Null when the read failed or threw (logged here, the org's id and the code alone). Never rejects.
 */
async function readRosterRoleGrants(organizationId: string): Promise<RosterGrantsRead> {
    try {
        const { data, error } = await supabase.from('roles').select(ROSTER_ROLE_GRANTS_SELECT)
            .eq('organization_id', organizationId)
            .order('id', { ascending: true })
            .limit(ROSTER_ROLES_CAP);
        if (error) {
            log.error('roster role grants read failed — the roster is omitted', { organizationId, code: pgCodeOf(error) });
            return null;
        }
        const read = grantsByRoleOf(data);
        if (!read) log.error('roster role grants read answered no list — the roster is omitted', { organizationId });
        return read;
    } catch (err) {
        log.error('roster role grants read threw — the roster is omitted', { organizationId, err });
        return null;
    }
}

/**
 * Each roster row's role with its grants, as USER_LIST_SELECT_QUERY's embed sets them (`role.role_permissions`), so toUser
 * reads what it always read. A role the org read did not answer (past its cap, or made while the roster was read) is read by
 * id, this org's alone. Any failed read, or a role answered with no list of grants, is null: the roster is omitted. A role that
 * read answers no row for is not this org's (another org's, left by the February 2026 bug): its members keep their rows with NO
 * grants, never the other org's, so one bad row cannot hide the whole roster and an admin can give them a role again.
 */
async function attachRosterRoleGrants(organizationId: string, rows: RosterRow[], read: RosterGrantsRead): Promise<RosterRow[] | null> {
    if (!read) return null;
    // The role the row's `roles!inner` embed answered (its id is the row's role_id, the key the embed resolves by).
    const roleIdOf = (r: RosterRow): number | null => {
        const id = (r.role as { id?: unknown } | null | undefined)?.id ?? r.role_id;
        return typeof id === 'number' ? id : null;
    };
    const missing = [...new Set(rows.map(roleIdOf).filter((id): id is number => id !== null && !read.has(id)))];
    const notThisOrgs = new Set<number>();
    for (let i = 0; i < missing.length; i += ROSTER_ROLES_CAP) {
        const chunk = missing.slice(i, i + ROSTER_ROLES_CAP);
        const { data, error } = await supabase.from('roles').select(ROSTER_ROLE_GRANTS_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        const more = error ? null : grantsByRoleOf(data);
        if (!more) {
            log.error('roster role grants read by id failed — the roster is omitted', { organizationId, code: pgCodeOf(error) });
            return null;
        }
        for (const [id, grants] of more) read.set(id, grants);
        const answered = new Set((data as unknown as Array<{ id?: unknown }>).map((role) => role?.id));
        for (const id of chunk) if (!answered.has(id)) notThisOrgs.add(id);
    }
    for (const id of notThisOrgs) {
        log.error('members hold a role that is not this org\'s — shown with no permissions', {
            organizationId, roleId: id, members: rows.filter((r) => roleIdOf(r) === id).length,
        });
    }
    const out: RosterRow[] = [];
    for (const r of rows) {
        const id = roleIdOf(r);
        const grants = id === null ? undefined : notThisOrgs.has(id) ? [] : read.get(id);
        if (!grants) {
            log.error('a roster row\'s role was not answered by the grants read — the roster is omitted', { organizationId, roleId: id });
            return null;
        }
        out.push({ ...r, role: { ...(r.role ?? {}), role_permissions: grants } } as RosterRow);
    }
    return out;
}

/** A users row as it reads (the 12-month clearance lapse, lib/db/clearanceLapse.ts), then mapped. */
async function toUserAsRead(row: unknown): Promise<ReturnType<typeof toUser>> {
    if (!row) return toUser(row as Parameters<typeof toUser>[0]);
    const [asRead] = await lapseClearanceRows([row as RosterRow]);
    return toUser(asRead as Parameters<typeof toUser>[0]);
}

/**
 * The columns `search:global` matches a member on: the names and the RSI handle, each on every roster row
 * (ROSTER_SAFE_FIELDS). Never the notes, the Discord id or the conduct record.
 */
export const MEMBER_SEARCH_COLUMNS: readonly string[] = Object.freeze(['name', 'display_name', 'rsi_handle']);
/** The most names a search reads to rank (the ceiling of one response). */
export const MEMBER_SEARCH_SCAN = 1_000;

export interface MemberSearchRow { id: number; name: string | null; display_name: string | null; rsi_handle: string | null; created_at: string | null }

/**
 * The first phase: the live members (neither deleted nor departed: the record answers ONE 404 for those) off the system
 * Client role, holding every word in a name or the handle, by id, at most MEMBER_SEARCH_SCAN, with only what the ladder
 * ranks on. A failure throws with its code alone (the message can quote the filter).
 */
export async function searchMemberNames(organizationId: string, clientRoleId: number, words: readonly string[]): Promise<MemberSearchRow[]> {
    if (!organizationId) throw new Error('searchMemberNames: organizationId is required');
    const live = supabase.from('users').select('id, name, display_name, rsi_handle, created_at')
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .is('departed_at', null)
        .neq('role_id', clientRoleId)
        .order('id', { ascending: true })
        .limit(MEMBER_SEARCH_SCAN);
    return rowsOrThrow<MemberSearchRow>(await matchWords(live, MEMBER_SEARCH_COLUMNS, words), 'the members searched');
}

/**
 * The re-check's first phase: which of these ids are members a search would name (live, off the system Client role, in this
 * org), by the same rule as searchMemberNames, with no word. A failure throws with its code alone.
 */
export async function readLiveMemberIds(organizationId: string, clientRoleId: number, ids: readonly number[]): Promise<number[]> {
    if (!organizationId) throw new Error('readLiveMemberIds: organizationId is required');
    const wanted = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (wanted.length === 0) return [];
    const res = await supabase.from('users').select('id')
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .is('departed_at', null)
        .neq('role_id', clientRoleId)
        .in('id', wanted)
        .order('id', { ascending: true })
        .limit(wanted.length);
    return rowsOrThrow<{ id: number }>(res, 'the members re-checked').map((r) => r.id);
}

/**
 * The second phase: these members as the roster reads them (its select, the profile fallback, the clearance as it reads),
 * live only, in this org. Unstripped: the caller strips for its viewer (stripSensitiveUserFieldsBulk).
 */
export async function readRosterMembers(organizationId: string, ids: readonly number[]): Promise<User[]> {
    if (!organizationId) throw new Error('readRosterMembers: organizationId is required');
    const wanted = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (wanted.length === 0) return [];
    const res = await withProfileEmbed('search', (select) => supabase.from('users').select(select)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .is(OPEN_HOLDINGS_ONLY, null)
        .in('id', wanted)
        .order('id', { ascending: true })
        .limit(wanted.length), USER_LIST_SELECT_QUERY, USER_LIST_SELECT_BASE);
    const rows = rowsOrThrow<RosterRow>(res, 'the members found');
    return (await lapseClearanceRows(rows)).map((r) => toUser(r as Parameters<typeof toUser>[0])).filter((u): u is User => !!u);
}

/**
 * `oneLiveRow`: the live rows only, two read so that two are seen, and two throw DiscordIdHeldTwice: the bot never acts as one of
 * two members who share an identity. 065's unique index makes two impossible.
 */
export async function findUserByDiscordId(discordId: string, organizationId: string, includeDeleted = false, opts: { oneLiveRow?: boolean } = {}) {
    // One identity may be a member of many orgs: without the org this answers with another org's member.
    if (!organizationId) throw new Error('findUserByDiscordId: organizationId is required');
    if (opts.oneLiveRow) return theOneLiveRow(discordId, organizationId);
    const lookup = (select: string) => {
        let query = supabase.from('users').select(select).eq('discord_id', discordId).eq('organization_id', organizationId).is(OPEN_HOLDINGS_ONLY, null);

        if (!includeDeleted) {
            query = query.is('deleted_at', null);
        }
        // One row answers: a live row before a deleted one, then the newest. A deleted and a live row for one identity
        // (a member who left and came back) must never read as two rows, which maybeSingle answers as nobody.
        return query.order('deleted_at', { ascending: false, nullsFirst: true }).order('id', { ascending: false }).limit(1).maybeSingle();
    };
    // The login's own read: a missing member_profiles relation must not stop anyone signing in.
    const { data, error } = await withProfileEmbed('findUserByDiscordId', lookup, USER_SELECT_QUERY, USER_SELECT_BASE);
    // Warn but don't error if just not found (handleSupabaseError throws)
    if (error && error.code !== 'PGRST116') handleSupabaseError({ error, message: 'Failed to find user' });

    // Data might be null
    if (!data) return null;

    const user = await toUserAsRead(data);
    const deletedAt = (data as unknown as { deleted_at?: string | null }).deleted_at;
    if (user && deletedAt) {
        (user as User & { deletedAt?: string | null }).deletedAt = deletedAt;
    }
    return user;
}

async function theOneLiveRow(discordId: string, organizationId: string) {
    const { data, error } = await withProfileEmbed('findUserByDiscordId', (select) => supabase.from('users').select(select)
        .eq('discord_id', discordId).eq('organization_id', organizationId).is(OPEN_HOLDINGS_ONLY, null).is('deleted_at', null)
        .order('id', { ascending: true }).limit(2), USER_SELECT_QUERY, USER_SELECT_BASE);
    if (error) handleSupabaseError({ error, message: 'Failed to find user' });
    const rows = (data ?? []) as unknown[];
    if (rows.length > 1) throw new DiscordIdHeldTwice();
    return rows.length === 0 ? null : toUserAsRead(rows[0]);
}

/**
 * What a session token says of its member beside the number (lib/auth.ts AuthToken.memberCreatedAt): the row's own creation
 * time. A read handed one finds the member only when the row carries both, the times compared as instants, so a token never
 * opens the younger member a restored database handed its number to. A token signed before tokens carried the time hands
 * `bornBy` instead, its issue time (lib/auth.ts tokenMemberBinding): the member is the row created no later than that, and a
 * newcomer's row is made after any restore, so after the token. A binding that is not a time, or a row whose raw created_at is
 * missing, finds nobody (the mapper's stand-in time is never compared).
 *
 * `heldByAnother` is the read's answer back to the session read (lib/live/admit.ts sessionMember): set when the number IS held,
 * by a row the token was not signed for, so a token after a restore is told from a member who is gone without a second read.
 */
export interface SessionBinding { memberCreatedAt?: unknown; bornBy?: unknown; heldByAnother?: boolean }
/** The row the session names: created at exactly this time, or (a token without one) no later than its issue time. */
type SessionRow = { exact: string } | { by: string; byMicros: number };
const sessionRowOf = (session: SessionBinding): SessionRow | null => {
    if (session.memberCreatedAt !== undefined) {
        return instantMicros(session.memberCreatedAt) === null ? null : { exact: session.memberCreatedAt as string };
    }
    const byMicros = instantMicros(session.bornBy);
    return byMicros === null ? null : { by: session.bornBy as string, byMicros };
};
/** Whether a users row read by number is the one the session was signed for: its raw created_at, never the mapped one. */
const rowIsSessions = (row: unknown, session: SessionBinding): boolean => {
    const wanted = sessionRowOf(session);
    const createdAt: unknown = (row as { created_at?: unknown } | null)?.created_at;
    if (wanted === null) return false;
    if ('exact' in wanted) return sameInstant(createdAt, wanted.exact);
    const bornAt = instantMicros(createdAt);
    return bornAt !== null && bornAt <= wanted.byMicros;
};

/**
 * The one member fact the maintenance pass reads (lib/maintenanceAdmin.ts): the role of a LIVE member row. A self
 * lookup by a verified token's member: its number and, through `session`, the row's creation time it was signed for. Null
 * when the row is gone, deleted, departed or not the token's; a read error throws, and the caller holds. A narrow read on
 * purpose: every held member's boot and poll asks.
 */
export async function liveMemberRoleId(userId: number, session: SessionBinding): Promise<number | null> {
    const wanted = sessionRowOf(session);
    if (wanted === null) return null;
    const byNumber = supabase.from('users').select('role_id').eq('id', userId);
    const bound = 'exact' in wanted ? byNumber.eq('created_at', wanted.exact) : byNumber.lte('created_at', wanted.by);
    const { data, error } = await bound.is('deleted_at', null).is('departed_at', null).maybeSingle();
    if (error) throw new Error(`liveMemberRoleId: ${error.code ?? 'read failed'}`);
    const roleId: unknown = (data as { role_id?: unknown } | null)?.role_id;
    return typeof roleId === 'number' ? roleId : null;
}

/**
 * Which select a by-number read of a member uses. 'full' (the default): the detail select, the member's whole record, for
 * every caller that shows or reads the record (the boot's own record through sessionMember's explicit 'full', user_detail,
 * the record, the sign-in). 'session': the lean select (lib/sessionUser.ts), for the request's own member read alone
 * (sessionMember): the gates read every field it keeps and none it leaves.
 */
export type MemberReadProjection = 'full' | 'session';

export async function getUserById(userId: number, organizationId: string | undefined, includeDeleted: boolean, session: SessionBinding | undefined, projection: 'session', heldUntil?: PromiseLike<unknown>): Promise<SessionUser | null | undefined>;
export async function getUserById(userId: number, organizationId?: string, includeDeleted?: boolean, session?: SessionBinding, projection?: 'full'): Promise<User | null | undefined>;
export async function getUserById(userId: number, organizationId?: string, includeDeleted = true, session?: SessionBinding, projection: MemberReadProjection = 'full', heldUntil?: PromiseLike<unknown>): Promise<User | SessionUser | null | undefined> {
    // When organizationId is supplied, scope the lookup to that tenant. Callers
    // that fetch ANOTHER user by an id from request input MUST pass it — the
    // server uses the service-role key (RLS bypassed), so this is the only
    // boundary preventing a cross-org read of a user's full profile (admin_notes,
    // personnel_notes, RSI codes). Self/identity lookups (by a verified-JWT id)
    // may omit it. Mirrors getUserByAuthId / findUserByDiscordId.
    //
    // includeDeleted DEFAULTS TRUE to preserve every existing caller: users are
    // SOFT-deleted (deleted_at + a tokens_valid_from bump), and the auth/session
    // paths deliberately still resolve a removed member so the ban/appeal screens
    // can render. Pass false from any read that must treat a removed member as
    // GONE — notably the user_detail by-id read, which is the confirming fetch
    // behind a realtime `user_update {deleted:true}` hint: if a soft-deleted row
    // comes back 200 there, the client re-inserts the 'Former member' ghost the
    // delete was meant to remove (see broadcastUserUpdate above).
    //
    // `session`: the session read (lib/live/admit.ts sessionMember) hands the token's binding, and only the row signed for
    // finds the member (SessionBinding). Every other caller omits it.
    if (session && sessionRowOf(session) === null) return null;
    const lean = projection === 'session';
    if (heldUntil) {
        // `heldUntil` (the session read begun early, lib/live/admit.ts startSessionMember): the first statement is sent now and
        // NOTHING else happens until `heldUntil` settles: the callsign retry, the fallback and its log lines, the binding judged,
        // the clearance lapse's reads. A door that refuses first never lets it go, so that one statement is all it costs: its
        // answer dropped unread, its rejection held (startRead), nothing logged. Every other caller omits it.
        const byId = userByIdQuery(userId, organizationId, includeDeleted);
        const sent = startRead(async () => await byId(lean ? USER_SESSION_SELECT_QUERY : USER_SELECT_QUERY));
        await heldUntil;
        const first = await profileEmbedRetry('getUserById', await sent, byId, lean ? USER_SESSION_SELECT_BASE : USER_SELECT_BASE);
        return userByIdFrom(first, userId, organizationId, includeDeleted, session, lean);
    }
    return userByIdFrom(await userByIdStatement(userId, organizationId, includeDeleted, lean), userId, organizationId, includeDeleted, session, lean);
}

/** getUserById's statement: the member by number, in the select it is handed. */
function userByIdQuery(userId: number, organizationId: string | undefined, includeDeleted: boolean) {
    return (select: string) => {
        let query = supabase.from('users').select(select).eq('id', userId).is(OPEN_HOLDINGS_ONLY, null);
        if (organizationId) query = query.eq('organization_id', organizationId);
        if (!includeDeleted) query = query.is('deleted_at', null);
        return query.single();
    };
}

/** getUserById's first statement: the member by number, in the select its projection names (and its callsign-less retry). */
function userByIdStatement(userId: number, organizationId: string | undefined, includeDeleted: boolean, lean: boolean) {
    const byId = userByIdQuery(userId, organizationId, includeDeleted);
    // The session resolver: a missing member_profiles relation retries without the callsign
    // rather than failing every request of every signed-in member.
    return lean
        ? withProfileEmbed('getUserById', byId, USER_SESSION_SELECT_QUERY, USER_SESSION_SELECT_BASE)
        : withProfileEmbed('getUserById', byId, USER_SELECT_QUERY, USER_SELECT_BASE);
}

/** The rest of getUserById, from what its first statement answered: the row as read, or the fallback, its log and the absent. */
async function userByIdFrom(
    first: Awaited<ReturnType<typeof userByIdStatement>>,
    userId: number, organizationId: string | undefined, includeDeleted: boolean, session: SessionBinding | undefined, lean: boolean,
): Promise<User | SessionUser | null | undefined> {
    /** The row read by number, as the member, when it is the session's (or no session was handed). */
    const asRead = async (row: unknown) => {
        if (session && !rowIsSessions(row, session)) {
            session.heldByAnother = true;
            return null;
        }
        const user = await toUserAsRead(row);
        return lean ? toSessionUser(user) : user;
    };
    const { data, error } = first;
    if (!error) return asRead(data);
    // Full user query failed (possibly due to missing FK/table from a new migration, or
    // the role:roles!inner join yielding no row). Try the lighter list query as a
    // fallback to avoid breaking auth. It carries NO v16 relation: a fallback that named
    // member_profiles would fail for the very reason it exists to survive.
    log.warn('full user query failed, trying fallback', { userId, err: error });
    let fbQuery = supabase.from('users').select(USER_LIST_SELECT_BASE).eq('id', userId).is(OPEN_HOLDINGS_ONLY, null);
    if (organizationId) fbQuery = fbQuery.eq('organization_id', organizationId);
    if (!includeDeleted) fbQuery = fbQuery.is('deleted_at', null);
    const { data: fallback, error: fbErr } = await fbQuery.single();
    if (!fbErr && fallback) return asRead(fallback);
    // DISTINGUISH "no such row" FROM "the read failed". Returning null for both let a
    // transient Postgres error masquerade as a deletion: api/query.ts turns null into
    // a 404, and the client's confirming fetch treats a 404 as proof the row is gone
    // and drops the member from local state. PGRST116 is .single()'s zero-rows code —
    // the only truthful "absent". Anything else propagates and fails safe (500 →
    // apiService throws → the caller's catch does a full refetch instead of a delete).
    if (fbErr && fbErr.code !== 'PGRST116') {
        handleSupabaseError({ error: fbErr, message: 'Failed to load user' });
    }
    return null;
}

/**
 * user_detail's member read (getUserById(userId, organizationId, false), the full select) in two halves. Its one statement
 * starts now, beside the handler's gates; `finish`, called only past them, runs the rest exactly as getUserById does (the
 * callsign-less retry and its note when member_profiles is missing, the row as read with its clearance lapse, or the fallback
 * statement and its log, or the absent). Never finished, the statement is dropped unread and its rejection held: a refused
 * request sends that one statement and nothing it would lead to.
 */
export function startUserDetailRead(userId: number, organizationId: string): { finish: () => Promise<User | null | undefined> } {
    if (!organizationId) throw new Error('startUserDetailRead: organizationId is required');
    const byId = userByIdQuery(userId, organizationId, false);
    const statement = startRead(async () => byId(USER_SELECT_QUERY));
    return {
        finish: async () => userByIdFrom(
            await profileEmbedRetry('getUserById', await statement, byId, USER_SELECT_BASE),
            userId, organizationId, false, undefined, false,
        ) as Promise<User | null | undefined>,
    };
}

/** One read of the live relay's re-judging holds at most this many members. */
export const LIVE_RECHECK_MEMBER_CHUNK = 200;

/**
 * From this many members a chunk of re-judging reads its roles' grants apart, once per role; below it each member's row
 * carries its role as the session read's does. Each read is a request the database logs: a few members' role embeds cost less
 * than a second request, a chunk of many members' far more (the embed is the role's every grant, about 3 KB, once per member).
 */
export const LIVE_RECHECK_ROLES_APART_AT = 10;

/**
 * The live relay's re-judging (lib/live/recheck.ts): these members of this org, each as the gates read them, in one read per
 * LIVE_RECHECK_MEMBER_CHUNK ids, never a read per stream. A chunk of LIVE_RECHECK_ROLES_APART_AT members or more is read with
 * no role embed, and its roles' grants beside it ONCE per role, fresh in that chunk and never kept; that roles read is this
 * org's (`organization_id`), and a member whose role it does not answer is left out, as the session select's `roles!inner`
 * leaves them out. A smaller chunk is read in one statement, its role embedded. When the lean select fails it falls back to
 * the list select as getUserById does (the deploy-order case), so re-judging reads whoever the door admits. Org-scoped and
 * fail closed; a read that fails both ways, or a roles read that fails, THROWS (the pass holds: "could not tell" never ends a
 * stream). A member absent from the answer is no longer this org's.
 */
export async function getMembersForLiveRecheck(organizationId: string, userIds: readonly number[]): Promise<Map<number, LiveRecheckUser>> {
    if (!organizationId) throw new Error('getMembersForLiveRecheck: organizationId is required');
    const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
    const out = new Map<number, LiveRecheckUser>();
    for (let i = 0; i < ids.length; i += LIVE_RECHECK_MEMBER_CHUNK) {
        const chunk = ids.slice(i, i + LIVE_RECHECK_MEMBER_CHUNK);
        const rolesApart = chunk.length >= LIVE_RECHECK_ROLES_APART_AT;
        const members = (select: string) => supabase.from('users').select(select)
            .eq('organization_id', organizationId)
            .is('deleted_at', null)
            .is(OPEN_HOLDINGS_ONLY, null)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        const res = rolesApart
            ? await withProfileEmbed('getMembersForLiveRecheck', members, USER_LIVE_RECHECK_QUERY, USER_LIVE_RECHECK_BASE)
            : await withProfileEmbed('getMembersForLiveRecheck', members, USER_LIVE_RECHECK_ROLE_QUERY, USER_LIVE_RECHECK_ROLE_BASE);
        let rows: RosterRow[];
        if (res.error) {
            log.warn('live re-judging members read failed, trying fallback', { organizationId, code: pgCodeOf(res.error) });
            // The list select carries its own role embed (roles!inner), as getUserById's fallback does.
            rows = rowsOrThrow<RosterRow>(await members(USER_LIST_SELECT_BASE), 'the members re-judged');
        } else {
            const read = rowsOrThrow<RosterRow>(res, 'the members re-judged');
            rows = rolesApart ? await withRoleGrants(organizationId, read) : read;
        }
        for (const r of await lapseClearanceRows(rows)) {
            const u = toLiveRecheckUser(toUser(r as Parameters<typeof toUser>[0]));
            if (u && u.organizationId === organizationId) out.set(u.id, u);
        }
    }
    return out;
}

/**
 * The chunk's roles, read once per role, this org's alone, in the session select's own words (ROLE_GRANTS_SELECT), each set on
 * its members as the embed would have set it. A member whose role is not answered is left out (`roles!inner`'s rule). A
 * failed read throws. At most one row per member in the chunk, so far under the server's 1,000-row ceiling.
 */
async function withRoleGrants(organizationId: string, rows: RosterRow[]): Promise<RosterRow[]> {
    const roleIds = [...new Set(rows.map((r) => (r as { role_id?: unknown }).role_id).filter((id): id is number => Number.isSafeInteger(id) && (id as number) > 0))];
    if (roleIds.length === 0) return [];
    const res = await supabase.from('roles').select(ROLE_GRANTS_SELECT)
        .eq('organization_id', organizationId)
        .in('id', roleIds)
        .order('id', { ascending: true })
        .limit(roleIds.length);
    const roles = new Map<number, unknown>();
    for (const role of rowsOrThrow<{ id?: unknown }>(res, 'the roles re-judged')) {
        if (typeof role?.id === 'number') roles.set(role.id, role);
    }
    const out: RosterRow[] = [];
    for (const r of rows) {
        const role = roles.get((r as { role_id?: unknown }).role_id as number);
        if (role) out.push({ ...r, role } as RosterRow);
    }
    return out;
}

/**
 * The member record's subject read (lib/db/memberRecord.ts): the SAME USER_SELECT_QUERY as
 * user_detail's getUserById (read parity), org-scoped (fail closed), a live member only (departed ⇒
 * null, like user_detail's includeDeleted:false). No fallback query: that one exists to keep
 * sign-in alive, and a record that cannot be read fully is a failed read, which throws.
 *
 * It also hands back each commendation's AWARD row id (user_commendations.id), in toUser's order:
 * toUser maps a commendation to its catalogue entry and drops the award id, and the award id is what
 * admin:revoke_commendation takes. Index i of `commendationAwardIds` is `user.commendations[i]`.
 */
export async function getUserForRecord(userId: number, organizationId: string): Promise<RecordMember | null> {
    if (!organizationId) throw new Error('getUserForRecord: organizationId is required');
    return recordMemberFrom(await recordMemberStatement(userId, organizationId));
}

/** The record's subject: the member, and each commendation's award row id in toUser's order. */
export interface RecordMember { user: User; commendationAwardIds: ReadonlyArray<number | null> }

/**
 * The record's subject filters, the ONE 404's in SQL: this member, in this org, not deleted, and holding a role (the detail
 * select's `role:roles!inner` embed). The record's read (recordMemberStatement) and the history page's narrow one
 * (getRecordSubjectAccessRow) take the three filters from recordSubjectRow and each names the inner role embed, so a page's
 * "not found" set is the record's (tests/personnelRecordWaves.test.ts holds the two statements' filters equal).
 */
const RECORD_SUBJECT_ROLE = 'role:roles!inner(id)';
/** The history page's subject select (getRecordSubjectAccessRow): the id, the role id, and the role embed that filters. */
export const RECORD_SUBJECT_ACCESS_SELECT = `id, role_id, ${RECORD_SUBJECT_ROLE}`;

/**
 * The record's subject row, the ONE 404's filters in SQL (this member, in this org, not deleted), in the select handed: the
 * one place they are written, for the record's read (recordMemberQuery) and the history page's (getRecordSubjectAccessRow).
 * `openHoldingsOnly` is the record's filter on its holdings embed (no row filter; the page's select has no holdings).
 */
function recordSubjectRow(userId: number, organizationId: string, select: string, openHoldingsOnly: boolean) {
    let query = supabase.from('users').select(select).eq('id', userId).eq('organization_id', organizationId).is('deleted_at', null);
    if (openHoldingsOnly) query = query.is(OPEN_HOLDINGS_ONLY, null);
    return query.maybeSingle();
}

/** getUserForRecord's statement, in the select it is handed. */
function recordMemberQuery(userId: number, organizationId: string) {
    return (select: string) => recordSubjectRow(userId, organizationId, select, true);
}

/** getUserForRecord's one statement (and its callsign-less retry). */
function recordMemberStatement(userId: number, organizationId: string) {
    return withProfileEmbed('getUserForRecord', recordMemberQuery(userId, organizationId), USER_SELECT_QUERY, USER_SELECT_BASE);
}

/**
 * The record's subject as the history page's access check reads it, the id and the role id (the Client-subject test) under the
 * record's own filters and its role embed, and nothing the page does not read. Null when the record's read would find no row.
 * The record itself keeps getUserForRecord, the user_detail select.
 */
export async function getRecordSubjectAccessRow(userId: number, organizationId: string): Promise<{ id: number; roleId: number } | null> {
    if (!organizationId) throw new Error('getRecordSubjectAccessRow: organizationId is required');
    const { data, error } = await recordSubjectRow(userId, organizationId, RECORD_SUBJECT_ACCESS_SELECT, false);
    handleSupabaseError({ error, message: 'Failed to load member' });
    if (!data) return null;
    const row = data as unknown as { id: number; role_id: number | null };
    // toUser's own reading of the column (roleId: role_id || 0), so the Client test is the record's.
    return { id: row.id, roleId: row.role_id || 0 };
}

/**
 * getUserForRecord in two halves. Its one statement starts now, beside the handler's gates; `finish`, called only past them, runs the rest exactly as getUserForRecord does (the callsign-less
 * retry and its note when member_profiles is missing, a failed read's log and throw, the clearance lapse, the mapping). Never finished, the statement is dropped unread and its rejection held:
 * a refused request sends that one statement and nothing it would lead to. `plan` is the viewer's select; the widest by default.
 */
export function startUserForRecord(userId: number, organizationId: string, plan: RecordPlan = RECORD_WIDEST): { finish: () => Promise<RecordMember | null> } {
    if (!organizationId) throw new Error('startUserForRecord: organizationId is required');
    const byId = recordMemberQuery(userId, organizationId);
    const statement = startRead(async () => byId(plan.select));
    return { finish: async () => recordMemberFrom(await profileEmbedRetry('getUserForRecord', await statement, byId, plan.base)) };
}

/** The rest of getUserForRecord, from what its statement answered. */
async function recordMemberFrom({ data, error }: Awaited<ReturnType<typeof recordMemberStatement>>): Promise<RecordMember | null> {
    handleSupabaseError({ error, message: 'Failed to load member' });
    if (!data) return null;
    const user = await toUserAsRead(data);
    if (!user) return null;
    const raw = (data as { commendations?: unknown }).commendations;
    const commendationAwardIds = Array.isArray(raw)
        ? raw.map((c: { id?: unknown } | null) => (typeof c?.id === 'number' && Number.isSafeInteger(c.id) ? c.id : null))
        : [];
    return { user, commendationAwardIds };
}

/**
 * The member as a voice RE-CHECK reads them (lib/radio.ts judgeRoom, the Discord net's hear check): the lean session select as
 * the session read reads them, in this org, a live member only (removed: null), and NOTHING folded. getUserById's fallback
 * carries no role embed, so a read that blipped would read as a member with no permissions, and the clearance lapse reads a
 * failed floor as the strictest: right for a sign-in or a mint, a false cut here. A read that fails throws, so "could not
 * read" is never "lost".
 */
export async function getLiveMemberStrict(userId: number, organizationId: string): Promise<SessionUser | null> {
    if (!organizationId) throw new Error('getLiveMemberStrict: organizationId is required');
    const { data, error } = await withProfileEmbed('getLiveMemberStrict', (select) => supabase.from('users')
        .select(select)
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .is(OPEN_HOLDINGS_ONLY, null)
        .maybeSingle(), USER_SESSION_SELECT_QUERY, USER_SESSION_SELECT_BASE);
    if (error) throw new Error('getLiveMemberStrict: the member could not be read');
    if (!data) return null;
    const [asRead] = await lapseClearanceRows([data as unknown as RosterRow], Date.now(), { strict: true });
    return toSessionUser(toUser(asRead as Parameters<typeof toUser>[0])) ?? null;
}

export async function getUserByAuthId(authId: string, organizationId?: string) {
    // When organizationId is supplied, scope the lookup to that tenant. This is
    // a defense-in-depth guard against cross-org collisions on `auth_user_id`
    // — there's no DB unique constraint, so two tenant `users` rows could in
    // theory share the same Supabase auth UUID (e.g. from a botched migration
    // or a portal account joining multiple tenants). Without scoping,
    // `.maybeSingle()` would return one row arbitrarily; the tenant isolation
    // check downstream in services.ts would then either pass (wrong row, same
    // org by chance) or 403. Scoping makes the lookup deterministic.
    const byAuthId = (select: string) => {
        let query = supabase.from('users').select(select).eq('auth_user_id', authId).is(OPEN_HOLDINGS_ONLY, null);
        if (organizationId) query = query.eq('organization_id', organizationId);
        return query.maybeSingle();
    };
    const { data, error } = await withProfileEmbed('getUserByAuthId', byAuthId, USER_SELECT_QUERY, USER_SELECT_BASE);
    if (!error) return toUserAsRead(data);
    log.warn('full user query failed, trying fallback', { authId, err: error });
    // No v16 relation in the fallback: see getUserById.
    let fallbackQuery = supabase.from('users').select(USER_LIST_SELECT_BASE).eq('auth_user_id', authId).is(OPEN_HOLDINGS_ONLY, null);
    if (organizationId) fallbackQuery = fallbackQuery.eq('organization_id', organizationId);
    const { data: fallback, error: fbErr } = await fallbackQuery.maybeSingle();
    if (!fbErr && fallback) return toUserAsRead(fallback);
    return null;
}

export async function getAdmins(organizationId?: string) {
    // Fail-closed: the org-scoped user query below is fail-open (no else on the
    // organization_id predicate), so an undefined org would otherwise return
    // admins across EVERY tenant. The global-role fallback below is only a
    // fallback for resolving the Admin role id within a known org, never a
    // licence to read cross-tenant rows.
    if (!organizationId) throw new Error('getAdmins: organizationId is required');
    let adminRoleId: number | null = null;
    if (organizationId) {
        const sysRoles = await getSystemRoles(organizationId);
        if (sysRoles.admin) adminRoleId = sysRoles.admin.id;
    }
    // No fallback: an org whose Admin role cannot be placed has no admins to name here.
    if (!adminRoleId) return [];
    const roleId = adminRoleId;
    const admins = (select: string) => {
        let query = supabase.from('users').select(select).eq('role_id', roleId).is('deleted_at', null).is(OPEN_HOLDINGS_ONLY, null);
        if (organizationId) query = query.eq('organization_id', organizationId);
        // USER_SELECT_QUERY is the heavy multi-embed projection, so cap it. Already
        // narrowed to a single role (the org's Admin holders) — 500 is far beyond
        // any real org's admin count.
        return query.order('id', { ascending: true }).limit(HEAVY_USER_LIST_LIMIT);
    };

    const { data, error } = await withProfileEmbed('getAdmins', admins, USER_SELECT_QUERY, USER_SELECT_BASE);
    handleSupabaseError({ error, message: 'Failed to find admins' });
    return (await lapseClearanceRows((data || []) as unknown as RosterRow[])).map(toUser).filter(Boolean) as User[];
}

const SIGN_IN_CLOCK_SLACK_MS = 5 * 60 * 1000;
const ALREADY_AN_ACCOUNT_WORDS = 'You already have an account in this organisation. Sign in with Discord again.';

/** Said where a new account has no role to be given (getSystemRoles cannot tell a missing one from a failed read). */
const ROLES_NOT_READY_WORDS = "This organisation's roles are not ready. Try again in a moment. If it goes on, ask whoever runs this server to check its log.";

/** `signedInAtMs`: when the sign-in that makes this account began (the RSI token's issue). */
export async function createUser(userData: { discordId: string, name: string, avatarUrl: string, rsiHandle: string, isAdmin: boolean, organizationId: string, signedInAtMs?: number, proveWith?: string }) {
    if (!userData.organizationId) throw new Error('createUser: organizationId is required');
    // Defence in depth, and FIRST so a malformed handle costs no queries. The only caller today
    // (auth:create_user) already proves control of this handle by finding a server-issued nonce in the target's
    // RSI bio, and verifyRsiHandle rejects a malformed one before that — but the value is written here and then
    // used immediately as an .ilike() pattern to claim pending ad-hoc requests, so the shape check belongs at
    // the write rather than only in whichever caller happens to exist. Nothing legitimate is refused: anything
    // reaching here already passed the identical predicate upstream. Stored as it was checked: trimmed, so the
    // row and the claim below match the handle RSI answered for.
    const rsiHandle = rsiHandleOf(userData.rsiHandle);
    if (rsiHandle === null) {
        throw new Error('That is not a valid RSI handle. Handles are letters, numbers, underscores and hyphens.');
    }

    // One account a sign-in, whatever this process remembers of its token: a row this identity was given since it signed in, a deleted
    // one included, ends it. The next sign-in brings that account back, never a clean second row beside it. Five minutes' slack covers
    // the two clocks; the sign-in itself found no row. The live unique index decides a race.
    if (userData.signedInAtMs !== undefined) {
        const { data: already, error: alreadyError } = await supabase.from('users').select('id')
            .eq('organization_id', userData.organizationId).eq('discord_id', userData.discordId)
            .gte('created_at', new Date(userData.signedInAtMs - SIGN_IN_CLOCK_SLACK_MS).toISOString()).limit(1);
        if (alreadyError) handleSupabaseError({ error: alreadyError, message: 'Failed to check for an existing account' });
        if (already && already.length > 0) throw new Error(ALREADY_AN_ACCOUNT_WORDS);
    }

    // 1. Determine role via system role helper (is_system flag + ID order)
    const sysRoles = await getSystemRoles(userData.organizationId);

    let roleId: number;
    if (userData.isAdmin) {
        if (!sysRoles.admin) throw new Error(ROLES_NOT_READY_WORDS);
        roleId = sysRoles.admin.id;
    } else {
        if (!sysRoles.client) throw new Error(ROLES_NOT_READY_WORDS);
        roleId = sysRoles.client.id;
    }

    // Default clearance (Level 1), ORG-SCOPED.
    //
    // It failed WEIRD. security_clearances carries UNIQUE (organization_id, level) and
    // every seeded org gets a level-1 'Official' row, so `.eq('level',
    // 1).maybeSingle()` matched N rows, PostgREST returned PGRST116, the discarded
    // `error` swallowed it, and clearanceId came out NULL. lib/db/actorClearance.ts
    // treats a missing clearance row as level 0, so every user created since the
    // platform had a second tenant landed with no clearance at all. With the org scope
    // the unique index makes at-most-one the schema-guaranteed answer, so maybeSingle
    // is now the right primitive rather than a coin flip.
    //
    // The error is logged rather than discarded: the NULL fallback is deliberate (a
    // FK error on a not-yet-seeded org would be worse) but it must not be silent.
    const { data: defaultClearance, error: clearanceError } = await supabase.from('security_clearances')
        .select('id')
        .eq('organization_id', userData.organizationId)
        .eq('level', 1)
        .maybeSingle();
    if (clearanceError) {
        log.warn('default clearance lookup failed — new user gets NULL clearance', {
            organizationId: userData.organizationId, err: clearanceError,
        });
    }
    const clearanceId = defaultClearance ? defaultClearance.id : null;

    const newRow = {
        discord_id: userData.discordId,
        organization_id: userData.organizationId,
        // A name nobody could see is no name: the handle RSI answered for stands in.
        name: cleanDisplayName(userData.name) || rsiHandle,
        // What Discord said at the sign-in (the signed rsiCodeToken's copy, auth:finalize_setup), and only on Discord's
        // CDN: anything else is none, and the UI draws the default.
        avatar_url: sanitizeMemberAvatarUrl(userData.avatarUrl),
        rsi_handle: rsiHandle,
        role_id: roleId,
        reputation: 50,
        clearance_level_id: clearanceId,
        // Not proven yet: the handle waits on its own code, as a change of handle does, and holds nobody else from proving it.
        ...(userData.proveWith ? { rsi_handle_pending: rsiHandle, rsi_verification_code: userData.proveWith, rsi_verified: false } : {}),
    };
    // A first sign-in's write: a missing member_profiles relation retries without the callsign.
    const { data, error } = await withProfileEmbed('createUser',
        (select) => supabase.from('users').insert(newRow).select(select).single(), USER_SELECT_QUERY, USER_SELECT_BASE);
    // 065: a live row this identity was given in the meantime (a second sign-in racing this one) is refused by the database. Words,
    // and the code alone in the log: the error's detail quotes the Discord id.
    if (isDiscordIdTaken(error)) {
        log.warn('a second account for one identity in one org was refused', { organizationId: userData.organizationId, code: '23505' });
        throw new Error(ALREADY_AN_ACCOUNT_WORDS);
    }

    // If creation successful, link any past ad-hoc requests.
    // Org-scoped + escaped for the same reason as verifyRsiUpdate below: this
    // UPDATE otherwise reaches every tenant's rows, and an unescaped handle is a
    // LIKE pattern rather than a name.
    const createdId = (data as unknown as { id?: number } | null)?.id;
    if (!error && typeof createdId === 'number' && !userData.proveWith) {
        await supabase.from('service_requests')
            .update({ client_id: createdId })
            .eq('organization_id', userData.organizationId)
            .ilike('unregistered_client_rsi_handle', escapeLikePattern(rsiHandle))
            .is('client_id', null);

        // Update org member count (always recalculate for multi-tenant accuracy)
        try {
            await updateOrgMemberCount(userData.organizationId);
        } catch (err) {
            log.error('member count update failed after user creation', { err });
        }

        await broadcastUserUpdate(createdId, userData.organizationId);
    }

    handleSupabaseError({ error, message: 'Failed to create user' });
    return toUserAsRead(data);
}

// Reactivation (un-delete on re-login) only ever refreshes profile basics. Hard-
// allowlist the writable columns so this by-id update can NEVER be a vector for
// role / permission / org / reputation escalation, even if a future caller passes
// a wider `updates` blob. Previously the whole Partial was spread in verbatim.
const REACTIVATE_FIELDS = ['name', 'avatar_url'] as const;

/** A name with no character a reader could see (lib/displayName.ts). */
export const UNSEEN_NAME_WORDS = 'Give a name people can see.';

/** The end reason a deletion (and a return) writes on an open holding: a deletion is a departure (lib/db/departure.ts). */
const LEFT_END_REASON = 'departed';

/**
 * A returning account: the same row comes back as a CLIENT with nothing the org granted restored — the system Client ROLE
 * ID, no rank, unit or clearance, every open holding closed, no duty or voice room (Government seats were ended at
 * deletion). Reputation, the record and any ban follow the identity. The Client role is read first and a role that cannot be
 * placed fails closed (the login retries), never a return on the old role. Holdings close BEFORE the row is un-deleted, so a
 * failure leaves the account deleted and the next sign-in tries again.
 */
export async function reactivateUser(userId: number, updates: Partial<Tables<'users'>>, organizationId?: string) {
    // The login path always threads the org through.
    if (!organizationId) throw new Error('reactivateUser: organizationId is required');
    const clientRoleId = (await getSystemRoles(organizationId)).client?.id;
    if (typeof clientRoleId !== 'number' || !Number.isSafeInteger(clientRoleId) || clientRoleId <= 0) {
        throw new Error('Unable to restore your account right now. Please try again.');
    }
    await closeAllHoldingsOf(organizationId, userId, LEFT_END_REASON);
    // They return as a Client, so they lead and crew no open request (a removal before deleteUser cleared crews left them on).
    // Best-effort: the sign-in goes on.
    try {
        const { leaveRequestCrewsOnDemote } = await import('./requests.js');
        await leaveRequestCrewsOnDemote(organizationId, userId);
    } catch (err) {
        log.error('leaving request crews failed on a return as a Client', { organizationId, userId, code: (err as { code?: unknown } | null)?.code });
    }
    const safe: Record<string, unknown> = {
        deleted_at: null,
        role_id: clientRoleId, rank_id: null, unit_id: null, clearance_level_id: null, clearance_reviewed_at: null,
        is_duty: false, voice_channel_name: null,
    };
    for (const f of REACTIVATE_FIELDS) {
        if (f in updates) safe[f] = (updates as Record<string, unknown>)[f];
    }
    if ('avatar_url' in safe) {
        const avatar = sanitizeMemberAvatarUrl(safe.avatar_url);
        if (avatar) safe.avatar_url = avatar; else delete safe.avatar_url;
    }
    if ('name' in safe) {
        const name = cleanDisplayName(safe.name);
        if (name) safe.name = name; else delete safe.name;
    }
    const { data, error } = await withProfileEmbed('reactivateUser', (select) => supabase.from('users')
        .update(safe)
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .select(select)
        .single(), USER_SELECT_QUERY, USER_SELECT_BASE);

    // 065: a live row this identity holds already (one made since the sign-in read) keeps the deleted one deleted. Words, the code
    // alone in the log.
    if (isDiscordIdTaken(error)) {
        log.warn('a returning account was refused: the identity holds a live row', { organizationId, code: '23505' });
        throw new Error(ALREADY_AN_ACCOUNT_WORDS);
    }
    handleSupabaseError({ error, message: 'Failed to reactivate user' });
    return toUserAsRead(data);
}

/**
 * Privilege-escalation guard for any code path that mutates a user's role_id.
 *
 * Rules (any failure throws):
 *   1. Actor must hold `admin:user:update_role`.
 *      The action `admin:update_user` is gated on `admin:user:update`, which is
 *      a strictly weaker permission used for editing rank/unit/notes — the
 *      role select on the frontend is gated separately. Without this check the
 *      backend silently honoured a `roleId` field on the same payload, letting
 *      anyone with `admin:user:update` (e.g. a custom HR Manager role) promote
 *      themselves or others to Admin.
 *      This rule USED TO read "…or be the system Admin", implemented as
 *      `actor.role === 'Admin'` — a role-NAME compare (see the CLIENT/ADMIN_ROLE_TIER
 *      note above) that let a role called "Commander" promote anyone. The org's
 *      Admin role genuinely holds `admin:user:update_role` (it is in
 *      GLOBAL_PERMISSIONS, and seedNewOrganization/repairDatabase assign the Admin
 *      role the entire permissions table), so requiring the permission outright
 *      takes nothing away from a real admin.
 *   2. Target role must belong to the same org (cross-tenant isolation).
 *   3. The system Admin role can only ever be assigned by an Admin-TIER actor
 *      (roleTier, not a role name).
 *   4. Actor cannot assign a role whose effective tier exceeds their own —
 *      including custom roles whose permissions imply a higher tier (e.g. a
 *      custom role granting `admin:access`).
 *   5. An actor not on the system Admin role gives only a set whose every permission
 *      their own ROLE holds exactly (assertSetGrantsHeld, the roles editor's
 *      not_held rule); the tier reads four names, so it alone let a set carrying
 *      hr:admin or finance:admin through.
 */
export async function assertCanAssignRole(actor: Partial<User> | null | undefined, newRoleId: number, organizationId: string) {
    if (!actor || !actor.id) {
        throw refusedDenial(ACTOR_UNKNOWN_WORDS, {
            auditEvent: 'authz.denied',
            fields: { organizationId, newRoleId: auditId(newRoleId) },
        });
    }
    if (!organizationId) throw new Error('assertCanAssignRole: organizationId is required');

    const actorPerms: string[] = Array.isArray(actor.permissions) ? actor.permissions : [];
    if (!actorPerms.includes('admin:user:update_role')) {
        throw refusedDenial("You are missing admin:user:update_role, so you can't change members' roles.", {
            auditEvent: 'authz.role_escalation.denied',
            fields: { actorUserId: actor.id, organizationId, targetRoleId: newRoleId },
        });
    }

    const { data: targetRole, error: tErr } = await supabase.from('roles')
        .select('id, name, is_system, organization_id')
        .eq('id', newRoleId)
        .maybeSingle();
    // No 'Nothing was changed': a bulk run says this under sends that went through.
    handleSupabaseError({ error: tErr, message: "Couldn't check the permission set. Try again." });
    // Security stage 1 (LOW 7): another org's role and a missing one are answered alike, the ONE 404 (recordGoneDenial).
    if (!targetRole || (targetRole.organization_id && targetRole.organization_id !== organizationId)) {
        throw recordGoneDenial(organizationId, { actorUserId: actor.id ?? null, targetRoleId: auditId(newRoleId) });
    }

    const sysRoles = await getSystemRoles(organizationId);

    // Tier resolution: system roles map to 1..4 by Client/Member/Dispatcher/Admin
    // order; custom roles are inferred from permissions, mirroring toUser() in
    // mappers.ts so a renamed/custom role can't sneak past by being unranked.
    const sysIds = [sysRoles.client?.id, sysRoles.member?.id, sysRoles.dispatcher?.id, sysRoles.admin?.id];
    const tierOfRole = async (roleId: number | null | undefined): Promise<number> => {
        // Fail CLOSED on a missing role id. Without this, `sysIds.indexOf(undefined)`
        // matches whichever system-role slot getSystemRoles could not resolve and
        // hands back that slot's tier — up to Admin.
        if (!roleId) return CLIENT_ROLE_TIER;
        const idx = sysIds.indexOf(roleId);
        if (idx >= 0) return idx + 1;
        // Strict: a failed read refuses.
        return tierOfGrants(await grantNamesOfRole(roleId));
    };

    const targetTier = await tierOfRole(targetRole.id);
    const actorTier = await tierOfRole(actor.roleId);

    // Was `!isActorAdmin` — a role-NAME compare, which this now replaces with role
    // IDENTITY: the actor must hold the org's system Admin role (matched by id, so a
    // rename can neither dodge nor forge it).
    //
    // Deliberately NOT `actorTier >= ADMIN_ROLE_TIER`. roleTier awards tier 4 to ANY
    // custom role carrying admin:access — and admin:access is in DISPATCHER_DEFAULT_PERMS,
    // so a role cloned from the dispatcher grant set would reach it. Worse, that would be
    // a WIDENING: inferUserRoleTier short-circuits on NAME before consulting permissions,
    // so a custom role named "officer"/"dispatcher"/"member"/"recruit"/"client" holding
    // admin:access resolved BELOW Admin under the old name compare and was correctly
    // held by this guard. Tier stays right for the RELATIVE comparison below; identity
    // is what the absolute Admin escape has to key on.
    const actorHoldsAdminRole = !!sysRoles.admin && !!actor.roleId && actor.roleId === sysRoles.admin.id;
    if (sysRoles.admin && targetRole.id === sysRoles.admin.id && !actorHoldsAdminRole) {
        throw refusedDenial('Only Admins can assign the Admin role.', {
            auditEvent: 'authz.role_escalation.denied',
            fields: { actorUserId: actor.id, organizationId, targetRoleId: newRoleId },
        });
    }

    if (targetTier > actorTier) {
        throw refusedDenial("You can't give a role with higher privileges than your own.", {
            auditEvent: 'authz.role_escalation.denied',
            fields: { actorUserId: actor.id, organizationId, targetRoleId: newRoleId, targetTier, actorTier },
        });
    }

    // The roles editor's not_held rule, applied to the set GIVEN.
    await assertSetGrantsHeld({ id: actor.id, roleId: actor.roleId ?? null }, targetRole.id, organizationId);
}

/** How many of the set's permissions the not-held refusal names before "and N more". */
const SET_NOT_HELD_SHOWN = 5;

/**
 * The names of a set's grants that an actor's ROLE does not hold exactly (the roles editor's not_held rule, checkRoleEscalation
 * (a), applied to giving a whole set). Exactly, never through the implication ladder and never the resolved set: an office
 * grant gives nobody a set. A retired permission gates nothing and is left out. Pure.
 */
export function setGrantsNotHeld(setGrants: readonly string[], actorRoleGrants: readonly string[]): string[] {
    const held = new Set(actorRoleGrants);
    return [...new Set(setGrants)].filter((p) => !isRetiredPermission(p) && !held.has(p)).sort();
}

/**
 * The roles editor's not_held rule on every wire that GIVES a member a permission set (assertCanAssignRole, so the record's
 * role picker, the bulk demote, the bulk promote, the bulk set, the promote and the Discord role-mapping write; the hire's
 * promote, lib/db/hirePromote.ts; and the Discord sync, judgeMappedRoleMove). A member who is not on the org's system Admin
 * ROLE ID may give a set only when every permission it holds is held EXACTLY by their own ROLE: the tier alone reads four
 * names, so a tier-1 set carrying hr:admin or finance:admin passed it. The system Client set is the floor (locked in the roles
 * editor, and the departure moves anyone onto it), so giving it is never judged here. `actor.roleId` given is the actor's role
 * as the dispatcher read it; null or absent reads it from the database in the org. A failed read refuses.
 */
export async function assertSetGrantsHeld(
    actor: { id?: number | null; roleId?: number | null },
    setRoleId: number,
    organizationId: string,
): Promise<void> {
    if (!organizationId) throw new Error('assertSetGrantsHeld: organizationId is required');
    const actorId = actor?.id;
    if (typeof actorId !== 'number' || !Number.isSafeInteger(actorId) || actorId <= 0) {
        throw refusedDenial(ACTOR_UNKNOWN_WORDS, { auditEvent: 'authz.denied', fields: { organizationId } });
    }
    let actorRoleId = typeof actor.roleId === 'number' ? actor.roleId : null;
    if (actorRoleId === null) {
        const { data, error } = await supabase.from('users').select('id, role_id')
            .eq('id', actorId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
        handleSupabaseError({ error, message: ROLE_CHANGE_UNREADABLE_WORDS });
        actorRoleId = (data as { role_id: number | null } | null)?.role_id ?? null;
    }
    const sysRoles = await getSystemRoles(organizationId);
    if (sysRoles.admin && actorRoleId !== null && actorRoleId === sysRoles.admin.id) return;
    if (sysRoles.client && setRoleId === sysRoles.client.id) return;
    const setGrants = await grantNamesOfRole(setRoleId);
    const actorGrants = actorRoleId === null ? [] : await grantNamesOfRole(actorRoleId);
    const notHeld = setGrantsNotHeld(setGrants, actorGrants);
    if (notHeld.length === 0) return;
    const shown = notHeld.slice(0, SET_NOT_HELD_SHOWN);
    const labels = await readPermissionLabels(shown);
    const more = notHeld.length - shown.length;
    throw refusedDenial(`${SET_NOT_HELD_WORDS} ${shown.map((p) => labels.get(p) ?? p).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`, {
        auditEvent: 'authz.role_escalation.denied',
        clientCode: 'ROLE_SET_NOT_HELD',
        fields: { actorUserId: actorId, organizationId, targetRoleId: auditId(setRoleId), escalatingCount: notHeld.length },
    });
}

/** The start of the refusal when a set given holds permissions the giver's own role does not (403). */
export const SET_NOT_HELD_WORDS = "You can't give a permission set that holds permissions your own role doesn't have:";

/** The person's role is at or above the actor's own tier. */
export const ROLE_CHANGE_TIER_WORDS = "You can't change the role of someone at or above your own level.";
/** Said when the roles behind a role change cannot be read (nothing is written by that call). */
export const ROLE_CHANGE_UNREADABLE_WORDS = "Couldn't check the roles involved. Try again.";
/** A departed member's role moves only to Client until their rejoin clears the stamp (409, in words). */
export const ROLE_CHANGE_DEPARTED_WORDS = 'They left the organisation, so their role stays Client until they rejoin.';
/** A deleted account's role moves only to Client (409, in words). */
export const ROLE_CHANGE_DELETED_WORDS = 'That account was deleted.';
/** admin:update_user's write matched no row: the role moved since it was judged, or the member left (409). */
export const UPDATE_USER_RACED_WORDS = 'Their record changed while you were editing. Nothing was saved. Reload and try again.';
/** The capped promote landed, then the role moved again before the rest of the save could be written (409). */
export const UPDATE_USER_REST_UNSAVED_WORDS = 'They were promoted, but their role changed again before your other changes were saved. Reload and try again.';
function updateRacedDenial(words: string, organizationId: string, actor: Partial<User> | undefined, targetUserId: number): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'authz.role_change.refused', outcome: 'refused', clientCode: 'USER_CHANGED', httpStatus: 409,
        fields: { organizationId, actorUserId: actor?.id ?? null, targetUserId },
    });
}
/** One read of the actor and the targets' roles, per chunk (the bulk writers cap at 100). */
const ROLE_CHANGE_READ_CHUNK = 200;

/** A custom role's grant names, strictly (a failed read throws): two flat reads, never an embed. */
async function grantNamesOfRole(roleId: number): Promise<string[]> {
    const { data, error } = await supabase.from('role_permissions')
        .select('permission_id')
        .eq('role_id', roleId)
        .order('permission_id', { ascending: true })
        // Bounded by the catalogue; a truncated grant set would UNDER-report the tier.
        .limit(PERMISSION_CATALOG_LIMIT);
    handleSupabaseError({ error, message: ROLE_CHANGE_UNREADABLE_WORDS });
    const ids = ((data ?? []) as Array<{ permission_id: number }>).map((r) => r.permission_id);
    if (ids.length === 0) return [];
    const { data: perms, error: permError } = await supabase.from('permissions')
        .select('id, name')
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(PERMISSION_CATALOG_LIMIT);
    handleSupabaseError({ error: permError, message: ROLE_CHANGE_UNREADABLE_WORDS });
    return ((perms ?? []) as Array<{ name: string | null }>).map((p) => p.name).filter((n): n is string => typeof n === 'string');
}

/**
 * The roles editor's tier rule, applied to PEOPLE. A member who is not on the org's system Admin ROLE ID may not change the role of anyone at or above
 * their own tier, themselves included. The ONE guard on every wire that moves a person's role: `admin:update_user`'s role (the record's role picker),
 * `admin:bulk_demote_to_client` (the record's Demote and the bulk demote), `admin:bulk_promote_users`, `admin:bulk_set_role`, `admin:promote_user`, the
 * HR hire's promote (`hr:accept_application`, through lib/db/hirePromote.ts) and the departure (`personnel:record_departure`). It sits beside
 * `assertCanAssignRole`, which judges the role GIVEN; this judges the person it is taken from.
 *
 * Both roles are read from the database in the org (an actor object is never trusted for its role); tiers are
 * `tierForRole`'s (the system slots by id, a custom role by its grants). A target outside the org is a SecurityDenial; a
 * failed read refuses (nothing is written). Targets already on `opts.toRoleId` move nowhere and are not judged. A
 * departed member or a deleted account moves only to the Client role, for everyone, the system Admin included (409 in
 * words): a move off Client would hand back access while the row still reads as departed. The departure itself
 * (`opts.departure`) answers those two in its own words. The ONE way back is the hire: a departed member (never a deleted
 * account) accepted again passes this check, and the hire clears the stamp in the same act, before the promote; the tier
 * rule still judges them. `opts.standing` judges the tier alone, for an act on a member's standing that moves no role (a
 * manager's sign-out everywhere, revokeSessionsAsManager): a departed member or a deleted account is judged like anyone
 * else. `opts.peers` lets a target at the actor's own tier pass (only one strictly above refuses): onboarding's acts on a
 * track already open (Start, Extend, Part ways), where a Member-tier hirer runs the probation of the peer their hire
 * made. Answers the role each judged target is on now, for the writer's compare-and-set.
 */
export async function assertCanChangeRoleOf(
    actor: { id?: number | null } | null | undefined,
    target: number | readonly number[],
    organizationId: string,
    opts: { toRoleId?: number | null; departure?: boolean; rejoin?: boolean; peers?: boolean; standing?: boolean } = {},
): Promise<Map<number, number | null>> {
    if (!organizationId) throw new Error('assertCanChangeRoleOf: organizationId is required');
    const actorId = actor?.id;
    if (typeof actorId !== 'number' || !Number.isSafeInteger(actorId) || actorId <= 0) {
        throw refusedDenial(ACTOR_UNKNOWN_WORDS, {
            auditEvent: 'authz.denied',
            fields: { organizationId },
        });
    }
    const targets = [...new Set(typeof target === 'number' ? [target] : [...target])];
    if (targets.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)) {
        throw new Error('assertCanChangeRoleOf: member ids are required');
    }
    const judged = new Map<number, number | null>();
    if (targets.length === 0) return judged;

    const roleOf = new Map<number, number | null>();
    const gone = new Map<number, 'departed' | 'deleted'>();
    const wanted = [...new Set([actorId, ...targets])];
    for (let i = 0; i < wanted.length; i += ROLE_CHANGE_READ_CHUNK) {
        const chunk = wanted.slice(i, i + ROLE_CHANGE_READ_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, role_id, departed_at, deleted_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        handleSupabaseError({ error, message: ROLE_CHANGE_UNREADABLE_WORDS });
        for (const r of (data ?? []) as Array<{ id: number; role_id: number | null; departed_at?: string | null; deleted_at?: string | null }>) {
            roleOf.set(r.id, r.role_id ?? null);
            if (r.deleted_at) gone.set(r.id, 'deleted');
            else if (r.departed_at) gone.set(r.id, 'departed');
        }
    }
    const missing = wanted.filter((id) => !roleOf.has(id));
    if (missing.length > 0) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, actorUserId: actorId, targetUserIds: missing },
        });
    }

    const toRoleId = opts.toRoleId ?? null;
    for (const id of targets) {
        const current = roleOf.get(id) ?? null;
        if (toRoleId === null || current !== toRoleId) judged.set(id, current);
    }
    if (judged.size === 0) return judged;

    const sysRoles = await getSystemRoles(organizationId);
    // Before the Admin escape: nobody moves a departed member or a deleted account off Client (an unreadable Client
    // role refuses them too).
    const toClient = toRoleId !== null && toRoleId === sysRoles.client?.id;
    const stuck = opts.departure || opts.standing || toClient ? []
        : [...judged.keys()].filter((id) => gone.has(id) && !(opts.rejoin === true && gone.get(id) === 'departed'));
    if (stuck.length > 0) {
        const deleted = stuck.some((id) => gone.get(id) === 'deleted');
        throw new RenderableDenial(deleted ? ROLE_CHANGE_DELETED_WORDS : ROLE_CHANGE_DEPARTED_WORDS, {
            auditEvent: 'authz.role_change.refused',
            outcome: 'refused',
            clientCode: deleted ? 'ROLE_CHANGE_DELETED' : 'ROLE_CHANGE_DEPARTED',
            httpStatus: 409,
            fields: { organizationId, actorUserId: actorId, targetUserIds: stuck },
        });
    }
    const actorRoleId = roleOf.get(actorId) ?? null;
    // The Admin escape is IDENTITY, never tier (tier 4 is reachable by any custom role carrying admin:access, a seeded
    // Dispatcher default): only the holder of the org's system Admin role changes anyone's role.
    if (sysRoles.admin && actorRoleId !== null && actorRoleId === sysRoles.admin.id) return judged;

    const systemIds = new Set([sysRoles.client?.id, sysRoles.member?.id, sysRoles.dispatcher?.id, sysRoles.admin?.id].filter((v): v is number => typeof v === 'number'));
    const grants = new Map<number, string[]>();
    for (const roleId of new Set([actorRoleId, ...judged.values()])) {
        if (roleId !== null && !systemIds.has(roleId)) grants.set(roleId, await grantNamesOfRole(roleId));
    }
    const tierOf = (roleId: number | null): number => tierForRole(roleId, roleId === null ? [] : grants.get(roleId) ?? [], sysRoles);
    const actorTier = tierOf(actorRoleId);
    const refused = [...judged.entries()]
        .filter(([, roleId]) => (opts.peers === true ? tierOf(roleId) > actorTier : tierOf(roleId) >= actorTier))
        .map(([id]) => id);
    if (refused.length > 0) {
        throw new RenderableDenial(ROLE_CHANGE_TIER_WORDS, {
            auditEvent: 'authz.role_change.denied',
            clientCode: 'ROLE_CHANGE_TIER',
            httpStatus: 403,
            fields: { organizationId, actorUserId: actorId, targetUserIds: refused, actorTier },
        });
    }
    return judged;
}

/**
 * Resolve a role's effective privilege tier (1=Client … 4=Admin). System roles
 * map by Client/Member/Dispatcher/Admin order; custom/renamed roles are inferred
 * from their permissions, mirroring toUser() in mappers.ts so an unranked role
 * can't sneak past a tier check.
 */
export async function roleTier(roleId: number | null | undefined, organizationId: string): Promise<number> {
    // Fail CLOSED on a missing role id — `sysIds.indexOf(undefined)` would
    // otherwise match an unresolved system-role slot and return its tier.
    if (!roleId) return CLIENT_ROLE_TIER;
    const sysRoles = await getSystemRoles(organizationId);
    const sysIds = [sysRoles.client?.id, sysRoles.member?.id, sysRoles.dispatcher?.id, sysRoles.admin?.id];
    const idx = sysIds.indexOf(roleId);
    if (idx >= 0) return idx + 1;
    const { data: rolePerms } = await supabase.from('role_permissions')
        .select('permission:permissions(name)')
        .eq('role_id', roleId)
        // See tierOfRole above; sized above the whole catalogue because a
        // truncated grant set would UNDER-report this role's privilege tier.
        .order('permission_id', { ascending: true })
        .limit(PERMISSION_CATALOG_LIMIT);
    const names = ((rolePerms || []) as Array<{ permission?: { name?: string } | { name?: string }[] | null }>)
        .map((rp) => (Array.isArray(rp.permission) ? rp.permission[0]?.name : rp.permission?.name))
        .filter((n): n is string => typeof n === 'string');
    return tierOfGrants(names);
}

/**
 * The Discord sync's own tier (syncUserRoles: it only ever raises a member): the four system sets by slot, any other set as
 * Member. Pure. Shared with the rank edit's guard (assertRankEditMovesNoRole), which asks whether a sync WOULD move a member.
 */
function syncTierOf(roleId: number | null | undefined, sysRoles: SystemRoles): number {
    if (!roleId) return 0;
    if (sysRoles.admin?.id === roleId) return ADMIN_ROLE_TIER;
    if (sysRoles.dispatcher?.id === roleId) return 3;
    if (sysRoles.member?.id === roleId) return 2;
    if (sysRoles.client?.id === roleId) return CLIENT_ROLE_TIER;
    return 2; // custom / unknown role: Member-tier
}

/** Would the member's Discord sync move them from `current` onto `mapped`? (Off the Client set to any other, or strictly up.) */
function syncWouldMove(current: number | null, mapped: number, sysRoles: SystemRoles): boolean {
    if (current === null || !sysRoles.client) return false;
    if (current === sysRoles.client.id) return mapped !== sysRoles.client.id;
    return syncTierOf(mapped, sysRoles) > syncTierOf(current, sysRoles);
}

/** A rank whose Discord role hands out a set at or above the actor's own level (403, in words). */
export const RANK_CARRIES_SET_WORDS = "This rank's Discord role hands out a permission set at or above your own level, so you can't give it.";
/** The start of the refusal when a set a rank's Discord role hands out holds permissions the giver's own role does not (403). */
export const RANK_SET_NOT_HELD_WORDS = "This rank's Discord role hands out a permission set that holds permissions your own role doesn't have:";
/** A rank editor without admin:user:update_role giving a rank whose Discord role would move the member's set (403). */
export const RANK_MOVES_SET_WORDS = "This rank's Discord role would move them onto another permission set, so giving it needs admin:user:update_role.";

/**
 * A rank given is a set given when the rank's Discord role hands one out. The push puts that Discord role on the member and
 * their own sync then reads it back as the set (`syncUserRoles`), so a rank edit is judged as the role move it carries,
 * before anything is written.
 *   - the system Admin by role id passes (no set lies above that role, and an Admin may give any set);
 *   - anyone else is refused when a set the rank's Discord role hands out is at or above their own tier (`tierForRole`, both
 *     read from the database in the org), whoever the member is, themselves included: the Discord role stays on the member,
 *     so a later demotion would sync straight back to it;
 *   - anyone else is also refused, on the same terms, when such a set (other than the system Client set) holds a
 *     permission their own ROLE does not hold exactly (`assertSetGrantsHeld`'s not_held rule): the sync judges the
 *     mapping's writer, so without this a rank would carry a set its giver could not give by the role picker.
 *   - an actor whose ROLE does not hold `admin:user:update_role` (a rank-only editor, `admin:user:update`) is also refused
 *     when the member's sync would move them onto such a set now (off the Client set, or up), which mirrors
 *     `admin:update_rank_mapping`'s refusal of a rank-only editor touching a set mapping.
 * A rank whose Discord role hands out no set is a rank and nothing else. A failed read refuses (nothing is written).
 */
export async function assertRankEditMovesNoRole(
    actor: Partial<User> | undefined,
    targetUserId: number,
    rankId: number,
    targetRoleId: number | null,
    organizationId: string,
): Promise<void> {
    if (!organizationId) throw new Error('assertRankEditMovesNoRole: organizationId is required');
    // Judged on the id the database would write. A numeric string is that id (PostgREST coerces it); anything else is no
    // rank, refused, never judged as "no mapping".
    const sent: unknown = rankId;
    const rankAsId = typeof sent === 'string' && /^[1-9][0-9]{0,15}$/.test(sent) ? Number(sent) : sent;
    if (typeof rankAsId !== 'number' || !Number.isSafeInteger(rankAsId) || rankAsId <= 0) throw new BadRequest(BULK_VALUE_ID_WORDS);
    rankId = rankAsId;
    const { data: maps, error: mapError } = await supabase.from('rank_mappings').select('role_id')
        .eq('organization_id', organizationId)
        .eq('rank_id', rankId)
        // One row per mapped Discord role; an admin-curated handful per org.
        .order('discord_role_id', { ascending: true })
        .limit(REF_LIST_LIMIT);
    handleSupabaseError({ error: mapError, message: ROLE_CHANGE_UNREADABLE_WORDS });
    const sets = [...new Set(((maps ?? []) as Array<{ role_id: number | null }>).map((m) => m.role_id).filter((v): v is number => typeof v === 'number'))];
    if (sets.length === 0) return;

    const actorId = actorIdOf(actor);
    if (actorId === null) throw refusedDenial(ACTOR_UNKNOWN_WORDS, { auditEvent: 'authz.denied', fields: { organizationId } });
    const { data: actorRow, error: actorError } = await supabase.from('users').select('id, role_id')
        .eq('id', actorId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
    handleSupabaseError({ error: actorError, message: ROLE_CHANGE_UNREADABLE_WORDS });
    if (!actorRow) {
        throw new SecurityDenial('User not found in this organization', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, actorUserId: actorId } });
    }
    const actorRoleId = (actorRow as { role_id: number | null }).role_id ?? null;
    const sysRoles = await getSystemRoles(organizationId);
    if (sysRoles.admin && actorRoleId !== null && actorRoleId === sysRoles.admin.id) return;

    const systemIds = new Set([sysRoles.client?.id, sysRoles.member?.id, sysRoles.dispatcher?.id, sysRoles.admin?.id].filter((v): v is number => typeof v === 'number'));
    const grants = new Map<number, string[]>();
    for (const roleId of new Set([actorRoleId, ...sets])) {
        if (roleId !== null && !systemIds.has(roleId)) grants.set(roleId, await grantNamesOfRole(roleId));
    }
    const tierOf = (roleId: number | null): number => tierForRole(roleId, roleId === null ? [] : grants.get(roleId) ?? [], sysRoles);
    const actorTier = tierOf(actorRoleId);
    const fields = { organizationId, actorUserId: actorId, targetUserId: auditId(targetUserId), rankId: auditId(rankId), actorTier };
    if (sets.some((set) => tierOf(set) >= actorTier)) {
        throw refusedDenial(RANK_CARRIES_SET_WORDS, { auditEvent: 'authz.role_escalation.denied', clientCode: 'RANK_CARRIES_SET', fields });
    }
    // And no set the rank's Discord role hands out holds a permission the actor's own ROLE does not hold exactly
    // (assertSetGrantsHeld's rule). Whoever the member is and whether or not their sync moves them now, as the tier rule above:
    // the Discord role stays on the member, and the sync judges the mapping's writer, never the rank's giver. The system Client
    // set is the floor and is never judged.
    const actorGrants = actorRoleId === null ? [] : grants.get(actorRoleId) ?? await grantNamesOfRole(actorRoleId);
    const notHeld = new Set<string>();
    for (const set of sets) {
        if (sysRoles.client && set === sysRoles.client.id) continue;
        for (const p of setGrantsNotHeld(grants.get(set) ?? await grantNamesOfRole(set), actorGrants)) notHeld.add(p);
    }
    if (notHeld.size > 0) {
        const all = [...notHeld].sort();
        const shown = all.slice(0, SET_NOT_HELD_SHOWN);
        const labels = await readPermissionLabels(shown);
        const more = all.length - shown.length;
        throw refusedDenial(`${RANK_SET_NOT_HELD_WORDS} ${shown.map((p) => labels.get(p) ?? p).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`, {
            auditEvent: 'authz.role_escalation.denied',
            clientCode: 'ROLE_SET_NOT_HELD',
            fields: { ...fields, escalatingCount: all.length },
        });
    }
    if (sets.some((set) => syncWouldMove(targetRoleId, set, sysRoles))
        && !permissionSatisfied(actorGrants, 'admin:user:update_role')) {
        throw refusedDenial(RANK_MOVES_SET_WORDS, { auditEvent: 'authz.role_escalation.denied', clientCode: 'RANK_MOVES_SET', fields });
    }
}

/** Why the Discord sync left a member's set where it was although a mapped Discord role named another (logged, never shown). */
export type MappedMoveRefusal = 'no_writer' | 'writer_is_member' | 'writer_cannot';

/**
 * The Discord sync is a judged role-moving wire. A set a mapping hands out is the act of the member who wrote that mapping
 * (`rank_mappings.written_by`, recorded by `admin:update_rank_mapping`), so a sync moves a member onto it only when that
 * writer could make the same move themselves now.
 *   - never the writer themselves (`writer_is_member`);
 *   - the writer is a live, unbanned member of the org on a set other than the Client's, whose ROLE holds
 *     `admin:user:update_role` (the system Admin role by id always does); the set given is the org's, never the Admin
 *     set unless the writer is on the system Admin role, never above the writer's tier, never holding a permission the
 *     writer's ROLE does not hold exactly; and the member moved sits below the writer's tier, the system Admin by id
 *     excepted (`writer_cannot`). Every role and grant is read from the database in the org; tiers are `tierForRole`'s.
 *   - a row with no recorded writer moves a Client onto the Member set when the row itself hands out the Member set (the
 *     set-mapping write has asked for `admin:user:update_role` and the tier rule on the set since before 16.0.6), and
 *     nobody anywhere else: no promotion above Member, and the rank-only Client promote never (`no_writer`). Saving the
 *     mapping again records its writer.
 * Answers null when the move may be made. A refusal is an answer (the sync logs it and leaves the set, the rest of the sync
 * goes on); a read that fails throws (nothing of the sync is written).
 */
export async function judgeMappedRoleMove(args: {
    organizationId: string; targetUserId: number; toRoleId: number; writtenBy: number | null; viaSet: boolean; fromClient: boolean;
}): Promise<MappedMoveRefusal | null> {
    const { organizationId, targetUserId, toRoleId, writtenBy, viaSet, fromClient } = args;
    if (!organizationId) throw new Error('judgeMappedRoleMove: organizationId is required');
    const sysRoles = await getSystemRoles(organizationId);
    if (writtenBy === null || !Number.isSafeInteger(writtenBy) || writtenBy <= 0) {
        return viaSet && fromClient && !!sysRoles.member && toRoleId === sysRoles.member.id ? null : 'no_writer';
    }
    if (writtenBy === targetUserId) return 'writer_is_member';
    const { data: writer, error } = await supabase.from('users').select('id, role_id, departed_at')
        .eq('id', writtenBy).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
    handleSupabaseError({ error, message: ROLE_CHANGE_UNREADABLE_WORDS });
    const writerRow = writer as { id: number; role_id: number | null; departed_at: string | null } | null;
    const writerRoleId = writerRow?.role_id ?? null;
    if (!writerRow || writerRow.departed_at || writerRoleId === null || !sysRoles.client || writerRoleId === sysRoles.client.id) return 'writer_cannot';
    if ((await filterActivelyBanned(organizationId, [writtenBy])).has(writtenBy)) return 'writer_cannot';
    const writerIsAdmin = !!sysRoles.admin && writerRoleId === sysRoles.admin.id;
    if (!writerIsAdmin) {
        const { data: set, error: setError } = await supabase.from('roles').select('id')
            .eq('id', toRoleId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: setError, message: ROLE_CHANGE_UNREADABLE_WORDS });
        if (!set || (sysRoles.admin && toRoleId === sysRoles.admin.id)) return 'writer_cannot';
        const writerGrants = await grantNamesOfRole(writerRoleId);
        if (!permissionSatisfied(writerGrants, 'admin:user:update_role')) return 'writer_cannot';
        // The Client set is the floor (assertSetGrantsHeld); a system set's tier is its slot (tierForRole reads it by id).
        const setGrants = toRoleId === sysRoles.client.id ? [] : await grantNamesOfRole(toRoleId);
        if (tierForRole(toRoleId, setGrants, sysRoles) > tierForRole(writerRoleId, writerGrants, sysRoles)) return 'writer_cannot';
        // And nothing in the set the writer's own ROLE does not hold exactly (assertSetGrantsHeld's rule).
        if (setGrantsNotHeld(setGrants, writerGrants).length > 0) return 'writer_cannot';
    }
    try {
        await assertCanChangeRoleOf({ id: writtenBy }, targetUserId, organizationId, { toRoleId });
    } catch (err) {
        if (err instanceof SecurityDenial) return 'writer_cannot';
        throw err;
    }
    return null;
}

/** The escalation guard's answer about one proposed role-permission save. */
export type RoleEscalationVerdict =
    | { refused: false }
    | { refused: true; reason: 'not_held'; permissions: string[] }
    | { refused: true; reason: 'retired'; permissions: string[] }
    | { refused: true; reason: 'tier'; currentTier: number; proposedTier: number; actorTier: number };

/**
 * Privilege-escalation rule for WRITING a role's permission set (admin:update_role_permissions),
 * rebuilt for. Pure: the roles editor pre-computes it for its preview, and
 * assertCanManageRolePermissions below throws on it for the save — one rule, both answers.
 *
 * For an actor who does not hold the org's system Admin role:
 *   (a) No amplification, over the grants the save ADDS only — a grant the role already has is
 *       not the actor's doing, so re-saving a role that holds something the actor lacks is
 *       not an escalation (the old rule checked every retained grant too). Each added
 *       grant must be held EXACTLY by the actor's ROLE grants — never the resolved set, so
 *       an office grant can never be laundered into a permanent role grant. Exactly, NOT
 *       through the implication ladder: some sites still read a ladder key with a bare
 *       includes (the roster's clearance visibility asks `intel:view` literally,
 *       lib/db/userFilters.ts), so an editor holding only `intel:view:clearance` could
 *       otherwise hand out `intel:view` and with it a capability their own role does not
 *       have. (b) Tier ceiling, on BOTH the role's current tier and the tier it would have
 *       after the save: each must sit below the actor's own. The old rule read the current
 *       tier only, so an editor on the Dispatcher system role (tier 3, which holds
 *       admin:access by default) could add admin:access to a tier-2 custom role and make
 *       it tier 4. A SYSTEM role's proposed tier is the higher of its slot and its grants:
 *       the slot alone kept the Member role at tier 2 whatever it was given, so the same
 *       editor could put admin:access, request:dispatch or request:triage on every Member
 *       at once.
 *
 * The escape is role IDENTITY: the actor must hold the org's system Admin role, matched by id.
 * NOT a tier — tierForRole awards tier 4 to any custom role carrying admin:access (which
 * DISPATCHER_DEFAULT_PERMS grants), so keying the escape on tier would hand exactly that role
 * full control of role config. And never `actor.role`, which is a derived label.
 */
export function checkRoleEscalation(input: {
    actorRoleId: number | null | undefined;
    actorRoleGrants: readonly string[];
    roleId: number;
    currentGrants: readonly string[];
    proposedGrants: readonly string[];
    sysRoles: SystemRoles;
}): RoleEscalationVerdict {
    const { actorRoleId, actorRoleGrants, roleId, currentGrants, proposedGrants, sysRoles } = input;
    const current = new Set(currentGrants);
    const added = [...new Set(proposedGrants)].filter((p) => !current.has(p));
    // A retired permission (lib/retiredPermissions.ts) is never ADDED to a role, by anyone, the system Admin role
    // included: it gates nothing, and a role that already holds one keeps it untouched for a rollback.
    const retired = added.filter((p) => isRetiredPermission(p));
    if (retired.length > 0) return { refused: true, reason: 'retired', permissions: retired };
    if (sysRoles.admin && actorRoleId && actorRoleId === sysRoles.admin.id) return { refused: false };

    const notHeld = added.filter((p) => !actorRoleGrants.includes(p));
    if (notHeld.length > 0) return { refused: true, reason: 'not_held', permissions: notHeld };

    const actorTier = tierForRole(actorRoleId, actorRoleGrants, sysRoles);
    const currentTier = tierForRole(roleId, currentGrants, sysRoles);
    // For a custom role both sides are tierOfGrants, so the max changes nothing; for a system
    // role it lifts the slot to what the proposed grants would make it.
    const proposedTier = Math.max(tierForRole(roleId, proposedGrants, sysRoles), tierOfGrants(proposedGrants));
    if (currentTier >= actorTier || proposedTier >= actorTier) {
        return { refused: true, reason: 'tier', currentTier, proposedTier, actorTier };
    }
    return { refused: false };
}

/**
 * A role's grant names, read org-scoped: a role outside the org reads as holding nothing, which
 * is the fail-closed answer for both sides of the guard (an out-of-org actor role holds nothing
 * to grant; an out-of-org target has no grants, so every proposed name counts as added).
 */
async function readRoleGrantNames(roleId: number | null | undefined, organizationId: string): Promise<string[]> {
    if (!organizationId) throw new Error('readRoleGrantNames: organizationId is required');
    if (!roleId) return [];
    const { data: role, error: roleErr } = await supabase.from('roles')
        .select('id').eq('id', roleId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: roleErr, message: 'Could not check the role.' });
    if (!role) return [];
    const { data: rows, error } = await supabase.from('role_permissions')
        .select('permission:permissions(name)')
        .eq('role_id', roleId)
        // Bounded by the global permission catalogue; sized above it because a
        // truncated grant set would under-report both the actor's grants and the tier.
        .order('permission_id', { ascending: true })
        .limit(PERMISSION_CATALOG_LIMIT);
    handleSupabaseError({ error, message: 'Could not check the role.' });
    return ((rows || []) as Array<{ permission?: { name?: string } | { name?: string }[] | null }>)
        .map((rp) => (Array.isArray(rp.permission) ? rp.permission[0]?.name : rp.permission?.name))
        .filter((n): n is string => typeof n === 'string');
}

/** The words a retired add is refused with (lib/retiredPermissions.ts: shared with the operator's role write). */
export { retiredRefusal };

/** How many refused permissions the not-held refusal names before "and N more". */
const NOT_HELD_SHOWN = 5;

/**
 * Privilege-escalation guard for WRITING a role's permission set — checkRoleEscalation above,
 * thrown as an audited SecurityDenial. The roles editor's save passes the grant sets it already
 * read (`loaded`), so the guard judges exactly the matrix the zero-holder rule judged; without
 * them the guard reads both sets itself, org-scoped.
 *
 * The Admin escape used to be `actor.role === 'Admin'` — a role-NAME compare (see the
 * CLIENT/ADMIN_ROLE_TIER note above), so a role called "Commander" or "Director"
 * holding nothing but admin:config:roles skipped BOTH checks and could grant itself
 * every permission in the catalogue. It is role IDENTITY now (see checkRoleEscalation).
 */
export async function assertCanManageRolePermissions(
    actor: Partial<User> | null | undefined,
    roleId: number,
    permissionNames: readonly string[],
    organizationId: string,
    loaded?: {
        currentGrants: readonly string[];
        actorRoleGrants: readonly string[];
        /** name → the catalogue label the editor shows, for the refusal's wording. */
        labels?: ReadonlyMap<string, string>;
    },
) {
    if (!actor || !actor.id) {
        throw refusedDenial(ACTOR_UNKNOWN_WORDS, {
            auditEvent: 'authz.denied',
            fields: { organizationId, roleId },
        });
    }
    if (!organizationId) throw new Error('assertCanManageRolePermissions: organizationId is required');

    // Adding a retired permission is refused for everyone, the system Admin role included (checkRoleEscalation). The
    // role's current grants are read only when the proposal names one, so the Admin escape stays one read.
    if (permissionNames.some((p) => isRetiredPermission(p))) {
        const held = new Set(loaded ? loaded.currentGrants : await readRoleGrantNames(roleId, organizationId));
        const added = permissionNames.filter((p) => isRetiredPermission(p) && !held.has(p));
        if (added.length > 0) {
            throw new SecurityDenial(retiredRefusal(added), {
                auditEvent: 'authz.role_escalation.denied',
                fields: { actorUserId: actor.id, organizationId, targetRoleId: roleId, retiredCount: added.length },
            });
        }
    }

    // IDENTITY, not tier — see the note above. Only the holder of the org's system
    // Admin role skips (a) and (b) outright.
    const sysRoles = await getSystemRoles(organizationId);
    if (sysRoles.admin && actor.roleId && actor.roleId === sysRoles.admin.id) return;

    const currentGrants = loaded ? loaded.currentGrants : await readRoleGrantNames(roleId, organizationId);
    const actorRoleGrants = loaded ? loaded.actorRoleGrants : await readRoleGrantNames(actor.roleId, organizationId);
    const verdict = checkRoleEscalation({
        actorRoleId: actor.roleId, actorRoleGrants, roleId, currentGrants, proposedGrants: permissionNames, sysRoles,
    });
    if (!verdict.refused) return;
    if (verdict.reason === 'retired') {
        throw new SecurityDenial(retiredRefusal(verdict.permissions), {
            auditEvent: 'authz.role_escalation.denied',
            fields: { actorUserId: actor.id, organizationId, targetRoleId: roleId, retiredCount: verdict.permissions.length },
        });
    }
    if (verdict.reason === 'not_held') {
        const shown = verdict.permissions.slice(0, NOT_HELD_SHOWN);
        const labels = loaded?.labels ?? await readPermissionLabels(shown);
        const more = verdict.permissions.length - shown.length;
        throw new SecurityDenial(`You can't grant a permission you don't have: ${shown.map((p) => labels.get(p) ?? p).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`, {
            auditEvent: 'authz.role_escalation.denied',
            fields: { actorUserId: actor.id, organizationId, targetRoleId: roleId, escalatingCount: verdict.permissions.length },
        });
    }
    const { currentTier, proposedTier, actorTier } = verdict;
    throw new SecurityDenial('You can\'t change a permission set at your level or above.', {
        auditEvent: 'authz.role_escalation.denied',
        fields: { actorUserId: actor.id, organizationId, targetRoleId: roleId, targetTier: currentTier, proposedTier, actorTier },
    });
}

/**
 * The catalogue labels for a refusal's wording, when the caller did not bring them. The
 * catalogue is global (no organization_id). A failed read words the refusal with the names
 * instead: the refusal itself must never fail on its wording.
 */
async function readPermissionLabels(names: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const out = new Map<string, string>();
    if (names.length === 0) return out;
    const { data, error } = await supabase.from('permissions')
        .select('name, description')
        .in('name', [...names])
        .order('id', { ascending: true })
        .limit(names.length);
    if (error) {
        log.warn('permission labels unavailable for a refusal', { err: error });
        return out;
    }
    for (const row of (data ?? []) as Array<{ name: string | null; description: string | null }>) {
        if (row.name && row.description) out.set(row.name, row.description);
    }
    return out;
}

/**
 * Editable user fields accepted by {@link updateUser}, in the camelCase shape
 * the RPC layer forwards. All optional; only present keys are written. The
 * index signature keeps it assignable from the loosely-typed admin payloads
 * (which carry `[key: string]: unknown`) while preserving precise types for
 * the fields this function actually consumes.
 */
interface UpdateUserInput {
    name?: string;
    avatarUrl?: string;
    roleId?: number;
    rankId?: number | null;
    unitId?: number | null;
    clearanceLevelId?: number | null;
    /** Every position the member should hold (their holdings); absent leaves them as they are. */
    positionIds?: unknown;
    adminNotes?: string | null;
    personnelNotes?: string | null;
    voiceChannelName?: string | null;
    jobTitle?: string | null;
    tenureStartDate?: string | null;
    /** 066: why the rank changes; required when the save moves the rank, 1 to 500 characters. */
    rankReason?: unknown;
    [key: string]: unknown;
}

// Confirm a client-supplied reference id (a unit / rank / position / clearance
// row the caller is about to graft onto a user) belongs to the caller's org
// before we write it. The service-role client bypasses RLS, so without this an
// admin could assign ANOTHER org's unit/rank/position — or, for
// clearance_level_id, a foreign clearance level that gates intel/warrant
// visibility. Mirrors the bulk path (bulkAssignUsersScalar): a null id = "clear"
// (allowed); the row is read scoped to the caller's org, so one of another org, of
// no org or of none at all is a miss and denied. The check never leans on the
// column being NOT NULL.
async function assertRefInOrg(
    table: 'units' | 'ranks' | 'personnel_positions' | 'security_clearances',
    id: number | null | undefined,
    organizationId: string,
    fnName: string,
): Promise<void> {
    if (id == null) return;
    const { data: ref, error } = await supabase.from(table).select('id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`${fnName}: the ${table} reference could not be checked`);
    if (!ref) throw recordGoneDenial(organizationId, { fn: fnName, table, targetId: auditId(id) });
}

// Confirm every supplied limiting-marker id belongs to the caller's org before we
// attach it to a user (user_limiting_markers).
//
// Delegates to the shared assertIdsInOrg (lib/db/assertIds.ts). Callers MUST
// persist the returned array.
async function assertMarkersInOrg(markerIds: Array<unknown> | null | undefined, organizationId: string, fnName: string): Promise<number[]> {
    return assertIdsInOrg('security_limiting_markers', markerIds, organizationId, {
        fn: fnName,
        message: 'One or more limiting markers are not valid for this organization.',
        field: 'markerId',
    });
}

// Bounded by the org's own marker catalogue (a handful of compartments), sized
// far above it — under-reporting the actor's held markers would DENY a
// legitimate grant, so the cap must not be able to truncate.
const HELD_MARKER_SCAN_LIMIT = 500;

/**
 * What a marker Replace wrote: the markers put on and taken off; `removalFailed` when the removals failed AND the additions could
 * not be taken back off either, so they stayed.
 */
type MarkerReplace = { changed: boolean; added: number[]; dropped: number[]; removalFailed: boolean };

/**
 * This member's limiting markers become exactly `wanted` (already asserted in-org), written as the DIFF: a marker they keep
 * is never off the table, so a renewal reading in between does not judge them off an operation's net. The additions first,
 * then the removals: a failed read or a failed addition throws with nothing written, the member's markers as they were. A
 * removal that fails takes the additions back off and throws, the markers as they were: never both sets on a failure, which
 * would leave them the marker the officer took off beside the new one. Only when that clean-up fails too does it answer
 * `removalFailed` (something changed, said so). `changed` is false when they already held exactly `wanted`.
 */
async function replaceUserMarkers(userId: number, wanted: readonly number[]): Promise<MarkerReplace> {
    const { data: heldRows, error: readError } = await supabase.from('user_limiting_markers')
        .select('marker_id')
        .eq('user_id', userId)
        .order('marker_id', { ascending: true })
        .limit(HELD_MARKER_SCAN_LIMIT);
    handleSupabaseError({ error: readError, message: 'Failed to read old markers' });
    const heldIds = (heldRows || []).map((r: { marker_id: number }) => r.marker_id);
    const droppedIds = heldIds.filter((id: number) => !wanted.includes(id));
    const addedIds = wanted.filter((id) => !heldIds.includes(id));
    if (addedIds.length > 0) {
        const { error } = await supabase.from('user_limiting_markers').insert(addedIds.map((mid) => ({ user_id: userId, marker_id: mid })));
        handleSupabaseError({ error, message: 'Failed to insert new markers' });
    }
    if (droppedIds.length > 0) {
        const { error } = await supabase.from('user_limiting_markers').delete().eq('user_id', userId).in('marker_id', droppedIds);
        if (error) {
            if (addedIds.length > 0) {
                const { error: undoError } = await supabase.from('user_limiting_markers').delete().eq('user_id', userId).in('marker_id', addedIds);
                if (undoError) {
                    log.error('clearance markers added, the old ones not cleared, the new ones not taken back', { userId, code: error.code, undoCode: undoError.code });
                    return { changed: true, added: addedIds, dropped: droppedIds, removalFailed: true };
                }
            }
            handleSupabaseError({ error, message: 'Failed to clear old markers' });
        }
    }
    return { changed: droppedIds.length > 0 || addedIds.length > 0, added: addedIds, dropped: droppedIds, removalFailed: false };
}

/** The history line's words for a marker Replace whose removals failed after its additions landed (ids only). */
const partlyReplacedWords = (r: MarkerReplace): string => `Markers added: [${r.added.join(', ')}], not taken off: [${r.dropped.join(', ')}] `;

/** The single clearance save's markers could not all be written; `levelSaved` when its level was. */
export const clearanceMarkersUnsavedWords = (levelSaved: boolean): string =>
    `${levelSaved ? 'The level was saved, but the' : 'The'} markers could not all be saved. Check them and try again.`;

/**
 * Add `picked` (already asserted in-org) to this member's markers, writing only the ones they do not hold. Answers the
 * markers added (empty when they held every one). Throws on a failed read or write. The read is bounded by `picked`
 * ((user_id, marker_id) is the key), so no member's answer is cut.
 */
async function addUserMarkers(userId: number, picked: readonly number[]): Promise<number[]> {
    if (picked.length === 0) return [];
    const { data: heldRows, error: readError } = await supabase.from('user_limiting_markers')
        .select('marker_id')
        .eq('user_id', userId)
        .in('marker_id', [...picked])
        .order('marker_id', { ascending: true })
        .limit(HELD_MARKER_SCAN_LIMIT);
    handleSupabaseError({ error: readError, message: 'Failed to read held markers' });
    const heldIds = (heldRows || []).map((r: { marker_id: number }) => r.marker_id);
    const addedIds = picked.filter((id) => !heldIds.includes(id));
    if (addedIds.length === 0) return [];
    // Conflict-do-nothing: a marker added meanwhile is a no-op, never a failed send.
    const { error } = await supabase.from('user_limiting_markers')
        .upsert(addedIds.map((mid) => ({ user_id: userId, marker_id: mid })), { onConflict: 'user_id,marker_id', ignoreDuplicates: true });
    handleSupabaseError({ error, message: 'Failed to add markers' });
    return addedIds;
}

/**
 * Clamp on the clearance GRANT path: you may not hand out a clearance level above
 * your own, nor attach a limiting marker you do not hold yourself.
 *
 * This is the third of three privilege-delegation doors and was the only unclamped
 * one. Role PERMISSIONS are clamped by assertCanManageRolePermissions and role
 * ASSIGNMENT by assertCanAssignRole; clearance was not, so a member on a custom
 * role holding only `admin:user:manage_clearance` — a delegatable catalogue
 * permission an admin might reasonably grant to a personnel clerk — could POST
 * their OWN id as targetUserId (the dispatcher forces actor-identity fields but
 * deliberately NOT target-identity ones), award themselves the org's highest
 * clearance and every compartment marker, and read all classified intel and wiki
 * content. MEMBER_DEFAULT_PERMS already grants intel:view / wiki:view /
 * operations:view / warrant:view to everyone, and viewerCanSeeWikiPage has no
 * permission bypass at all, so clearance is the ONLY gate that self-elevation had
 * to defeat.
 *
 * Three deliberate design points:
 *
 *  1. The escape is the org's system Admin role matched by IDENTITY (role id
 *     via getSystemRoles), exactly as assertCanAssignRole does it. NOT roleTier
 *     — tier 4 is reachable by any custom role carrying `admin:access`, which
 *     is a seeded DISPATCHER default, so a tier check here would be a widening
 *     wearing a narrowing's clothes. And NOT a domain permission such as
 *     intel:manage, which would quietly make an intel permission confer
 *     personnel authority.
 *
 *  2. That escape is load-bearing at provisioning, not a convenience.
 *     `users.clearance_level_id` is nullable with no default, so a brand-new org's
 *     Admin sits at no clearance at all. Without the bypass the clamp would refuse
 *     the Admin's first grant and brick the clearance module on every fresh install.
 *
 *  3. CLEARING is always allowed. A null/0 level and an empty marker list are
 *     revocation, and an actor must never be blocked from taking away a clearance
 *     they could not have granted — otherwise the clamp becomes a ratchet that
 *     traps an over-grant in place.
 */
async function assertCanGrantClearance(
    actorId: number,
    levelId: number | null | undefined,
    markerIds: number[],
    organizationId: string,
    fnName: string,
): Promise<void> {
    const grantingLevel = levelId != null && levelId !== 0;
    const grantingMarkers = Array.isArray(markerIds) && markerIds.length > 0;
    // Pure revocation — nothing to clamp. See design point 3.
    if (!grantingLevel && !grantingMarkers) return;

    const { data: actor } = await supabase.from('users')
        .select('id, role_id, clearance_level_id, clearance_reviewed_at')
        .eq('id', actorId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // Fail CLOSED: an actor we cannot resolve in this org grants nothing.
    if (!actor) {
        throw new SecurityDenial('You do not have permission to grant that clearance.', {
            auditEvent: 'authz.clearance_grant.denied',
            fields: { fn: fnName, organizationId, actorUserId: actorId, reason: 'actor_not_in_org' },
        });
    }

    // The rule lives in lib/db/clearanceGrant.ts, which also says it ahead (clearanceGrantCeiling) for a screen's list.
    if (await holdsSystemAdminRole(organizationId, actor.role_id)) return;

    if (grantingLevel) {
        // Compare the numeric `level`, never the surrogate id — ids are insertion
        // order and say nothing about rank. Both rows are read org-scoped in one
        // query; assertRefInOrg has already proven levelId is in-org.
        const wanted = [levelId as number];
        if (actor.clearance_level_id) wanted.push(actor.clearance_level_id);
        const { data: rows } = await supabase.from('security_clearances')
            .select('id, level')
            .eq('organization_id', organizationId)
            .in('id', wanted)
            // Exactly the ids asked for (at most two), so this cannot truncate.
            .order('id', { ascending: true })
            .limit(2);
        const byId = new Map((rows || []).map(r => [r.id, r.level]));
        const requestedLevel = byId.get(levelId as number);
        if (requestedLevel == null) {
            throw new SecurityDenial('You do not have permission to grant that clearance.', {
                auditEvent: 'authz.clearance_grant.denied',
                fields: { fn: fnName, organizationId, actorUserId: actorId, reason: 'level_not_resolved' },
            });
        }
        // No clearance row of their own = level 0. See design point 2 for why that
        // is safe: the only actor legitimately in that state is a fresh org's
        // Admin, who took the identity bypass above.
        const storedLevel = actor.clearance_level_id ? (byId.get(actor.clearance_level_id) ?? 0) : 0;
        // The actor grants only up to their clearance as it READS.
        const actorLevel = await grantLevelAsRead(organizationId, storedLevel, actor.clearance_reviewed_at ?? null);
        if (!clearanceGrantable(requestedLevel, actorLevel)) {
            throw new SecurityDenial('You cannot grant a clearance level above your own.', {
                auditEvent: 'authz.clearance_grant.denied',
                fields: { fn: fnName, organizationId, actorUserId: actorId, requestedLevel, actorLevel },
            });
        }
    }

    if (grantingMarkers) {
        const { data: held } = await supabase.from('user_limiting_markers')
            .select('marker_id')
            .eq('user_id', actorId)
            .order('marker_id', { ascending: true })
            .limit(HELD_MARKER_SCAN_LIMIT);
        const heldSet = new Set((held || []).map(r => r.marker_id));
        const missing = markerIds.filter(m => !heldSet.has(m));
        if (missing.length > 0) {
            throw new SecurityDenial('You cannot grant a limiting marker you do not hold.', {
                auditEvent: 'authz.clearance_grant.denied',
                fields: { fn: fnName, organizationId, actorUserId: actorId, missingMarkerCount: missing.length },
            });
        }
    }
}

// ---------------------------------------------------------------------------
// The record's change history, from the writers in this file.
// ---------------------------------------------------------------------------
// Every writer here that changes a member's rank, unit or position (or, for updateUser, one of the
// record fields an officer sets) hands lib/db/personnelChanges.ts recordChanges one PersonnelChange
// per field that ACTUALLY changed, in ONE call per save / bulk batch (one insert, one notice for the
// members, one for the leads), after its own write succeeded. Labels are snapshots of the rank /
// unit / seat NAME at the time (no FK, so a later rename or delete keeps the words), read in-org and
// clamped to RECORD_EVENT_LABEL_MAX. A record-field ('profile') line carries the field and no words.
// recordChanges is best-effort and never throws.

/** updateUser's refusal when the member's row could not be read before the write. */
export const UPDATE_USER_UNREADABLE_MESSAGE = "Couldn't save this member. Try again.";

/** The columns updateUser reads before it writes: the old values its history lines compare against. */
const UPDATE_USER_BEFORE_COLS = 'role_id, rank_id, unit_id, name, avatar_url, job_title, tenure_start_date, organization_id';

type UpdateUserBefore = Pick<Tables<'users'>,
    'role_id' | 'rank_id' | 'unit_id' | 'name' | 'avatar_url'
    | 'job_title' | 'tenure_start_date' | 'organization_id'>;

/** Keys of updateUser's input whose old value the pre-read is for (positions are holdings: setHeldPositions reads them). */
const UPDATE_USER_TRACKED_KEYS = [
    'roleId', 'rankId', 'unitId',
    'name', 'avatarUrl', 'jobTitle', 'tenureStartDate',
] as const;

function updateTouchesTrackedField(updates: UpdateUserInput): boolean {
    return UPDATE_USER_TRACKED_KEYS.some((k) => updates[k] !== undefined && (k !== 'roleId' || !!updates.roleId));
}

/** A snapshot label: trimmed, clamped to the CHECK's length in code points; blank ⇒ null. */
function recordLabel(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (t === '') return null;
    const points = Array.from(t);
    return points.length > RECORD_EVENT_LABEL_MAX ? points.slice(0, RECORD_EVENT_LABEL_MAX).join('') : t;
}

type LabelTable = 'ranks' | 'units' | 'personnel_positions';

/** Names of `ids` in `table`, read in THIS org. A failed read answers an empty map (labels null). */
async function namesInOrg(table: LabelTable, ids: ReadonlyArray<number | null | undefined>, organizationId: string): Promise<Map<number, string>> {
    const want = [...new Set(ids.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))];
    const out = new Map<number, string>();
    if (want.length === 0) return out;
    try {
        const { data, error } = await supabase.from(table)
            .select('id, name')
            .eq('organization_id', organizationId)
            .in('id', want)
            .order('id', { ascending: true })
            .limit(want.length);
        if (error) {
            log.warn('record labels: name read failed — the lines keep null labels', { organizationId, table, code: error.code });
            return out;
        }
        for (const row of (data || []) as Array<{ id: number; name: string | null }>) {
            const name = recordLabel(row.name);
            if (name !== null) out.set(row.id, name);
        }
    } catch (err) {
        log.warn('record labels: name read threw — the lines keep null labels', { organizationId, table, err });
    }
    return out;
}

const labelOf = (names: Map<number, string>, id: number | null | undefined): string | null =>
    typeof id === 'number' ? (names.get(id) ?? null) : null;

/** Hand a save's or a batch's changes over in one call. Never throws (neither does recordChanges). */
async function recordOnFile(changes: readonly PersonnelChange[]): Promise<void> {
    if (changes.length === 0) return;
    try {
        await recordChanges(changes);
    } catch (err) {
        // recordChanges' contract is never-throw; this is the belt for a regression in it.
        log.error('recordChanges threw — the history lines and their notice were lost', { organizationId: changes[0].organizationId, count: changes.length, err });
    }
}

/** Two stored dates/instants name the same moment (a date column comes back 'YYYY-MM-DD'). */
function sameMoment(a: string | null | undefined, b: string | null | undefined): boolean {
    const x = a || null;
    const y = b || null;
    if (x === y) return true;
    if (x === null || y === null) return false;
    const ta = Date.parse(x);
    const tb = Date.parse(y);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta === tb) return true;
    // A bare date against an instant on that date (the client sent a full ISO for a date column).
    const bare = /^\d{4}-\d{2}-\d{2}$/;
    if (bare.test(x) && y.startsWith(x)) return true;
    if (bare.test(y) && x.startsWith(y)) return true;
    return false;
}

/**
 * updateUser's history: one PersonnelChange per field whose stored value changed, compared against the
 * pre-read `before` (null when the save touched no tracked field) and the values updateUser actually
 * wrote (`dbUpdates`), and one per position taken up or left, all in ONE batch. No actor id, no line:
 * the table requires a person or a system actor, and this path has no system actor.
 */
async function recordUpdateUserChanges(
    organizationId: string,
    userId: number,
    before: UpdateUserBefore | null,
    dbUpdates: Partial<Tables<'users'>>,
    actor: Partial<User> | undefined,
    moves: HoldingChange,
    rankReason?: string,
): Promise<void> {
    if (before === null && moves.opened.length === 0 && moves.closed.length === 0) return;
    const actorUserId = actorIdOf(actor);
    if (actorUserId === null) {
        log.warn('updateUser: no actor id — the change is not on the record', { organizationId, targetUserId: userId });
        return;
    }
    const base = { organizationId, userId, actorUserId, source: 'admin' as const };
    const changed = <K extends keyof Tables<'users'>>(col: K): boolean =>
        before !== null && col in dbUpdates && (dbUpdates[col] ?? null) !== (before[col as keyof UpdateUserBefore] ?? null);

    const rankTo = changed('rank_id') ? (dbUpdates.rank_id ?? null) : undefined;
    const unitTo = changed('unit_id') ? (dbUpdates.unit_id ?? null) : undefined;

    const [rankNames, unitNames] = await Promise.all([
        rankTo !== undefined ? namesInOrg('ranks', [before?.rank_id, rankTo], organizationId) : Promise.resolve(new Map<number, string>()),
        unitTo !== undefined ? namesInOrg('units', [before?.unit_id, unitTo], organizationId) : Promise.resolve(new Map<number, string>()),
    ]);

    const changes: PersonnelChange[] = [];
    if (rankTo !== undefined) {
        changes.push({ ...base, kind: 'rank', fromLabel: labelOf(rankNames, before?.rank_id), toLabel: labelOf(rankNames, rankTo), fromId: before?.rank_id ?? null, toId: rankTo, reason: rankReason ?? null });
    }
    if (unitTo !== undefined) {
        changes.push({
            ...base, kind: 'unit',
            fromLabel: labelOf(unitNames, before?.unit_id), toLabel: labelOf(unitNames, unitTo),
            unitMove: { fromUnitId: before?.unit_id ?? null, toUnitId: unitTo },
        });
    }
    changes.push(...holdingChangeLines(organizationId, userId, moves, actorUserId));
    // The record fields an officer sets on someone else's file (a change to your file names who
    // made it). The FIELD only — never the words or the picture (lib/memberProfile.ts).
    const fields: RecordEventField[] = [];
    if (before !== null) {
        if (changed('name')) fields.push('name');
        if (changed('avatar_url')) fields.push('avatar');
        if (changed('job_title')) fields.push('job_title');
        if ('tenure_start_date' in dbUpdates && !sameMoment(dbUpdates.tenure_start_date, before.tenure_start_date)) fields.push('tenure_start');
    }
    for (const field of fields) {
        changes.push({ ...base, kind: 'profile', field, fromLabel: null, toLabel: null });
    }
    await recordOnFile(changes);
}

/**
 * The record's lines for a holdings change: one per position left (to none) and one per position taken up (from none),
 * each with the position's name as it stood (the snapshot). They ride the save's ONE batch (updateUser).
 */
function holdingChangeLines(organizationId: string, userId: number, moves: HoldingChange, actorUserId: number): PersonnelChange[] {
    const base = { organizationId, userId, actorUserId, source: 'admin' as const, kind: 'position' as const };
    return [
        ...moves.closed.map((m) => ({ ...base, fromLabel: recordLabel(m.label), toLabel: null, fromId: m.positionId, toId: null })),
        ...moves.opened.map((m) => ({ ...base, fromLabel: null, toLabel: recordLabel(m.label), fromId: null, toId: m.positionId })),
    ];
}

const actorIdOf = (actor: Partial<User> | undefined): number | null =>
    typeof actor?.id === 'number' && Number.isSafeInteger(actor.id) && actor.id > 0 ? actor.id : null;

/**
 * Server-only options for updateUser: a parameter of its own, never read from `updates` (which the dispatcher builds from the
 * payload). `carriedOut`: a rank move the app makes for a People Ops finding (lib/db/sanctions.ts carryOut; a judgment's
 * demotion is always owed, never carried out). No reason is asked and none is written: words would name the sanction the
 * Conduct card withholds (066 verify HIGH). A reason is read only by the member and the Conduct card's readers (memberRecord.ts
 * withholdReason), so to everyone else the line reads like any other move by the decider; a conduct reader, who knows of the
 * sanction, sees it without words.
 */
export interface UpdateUserOptions {
    carriedOut?: true;
}

const ownRecordDenial = (words: string, clientCode: 'OWN_NOTES' | 'OWN_RANK', organizationId: string, userId: number) =>
    refusedDenial(words, { auditEvent: 'personnel.own_record.refused', clientCode, fields: { organizationId, userId } });

/**
 * lib/ownRecord.ts: the staff notes about the member saving are someone else's to change (an admin's excepted). Judged on the
 * note as stored, so a save that sends one back unchanged still lands; a personnel note its writer may not read is ignored
 * below, never judged. Before anything is written; a failed read refuses the save.
 */
async function assertOwnNotesUnchanged(organizationId: string, userId: number, updates: UpdateUserInput, actor: Partial<User>): Promise<void> {
    const admin = updates.adminNotes !== undefined;
    const personnel = updates.personnelNotes !== undefined && permissionSatisfied(actor.permissions, 'user:manage:personnel_notes');
    if (!admin && !personnel) return;
    const { data, error } = await supabase.from('users').select('admin_notes, personnel_notes')
        .eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: UPDATE_USER_UNREADABLE_MESSAGE });
    const stored = data as { admin_notes: string | null; personnel_notes: string | null } | null;
    const now = { adminNotes: stored?.admin_notes, personnelNotes: stored?.personnel_notes };
    const sent: Partial<Record<'adminNotes' | 'personnelNotes', string | null>> = {};
    if (admin) sent.adminNotes = updates.adminNotes ?? null;
    if (personnel) sent.personnelNotes = updates.personnelNotes ?? null;
    // A note's links are read back with their labels: put in the stored form first, as the save itself would.
    const planned = await planStaffNoteSave(organizationId, actor, userId, sent, now);
    if ((['adminNotes', 'personnelNotes'] as const).some((f) => f in sent && ((f in planned.texts ? planned.texts[f] : sent[f]) || '') !== (now[f] || ''))) {
        throw ownRecordDenial(OWN_RECORD_WORDS.notes, 'OWN_NOTES', organizationId, userId);
    }
}

export async function updateUser(userId: number, updates: UpdateUserInput, organizationId?: string, actor?: Partial<User>, opts?: UpdateUserOptions) {
    // BOLA guard: caller must supply the session's organization_id so the UPDATE
    // cannot cross tenants via a forged targetUserId. The services.ts dispatcher
    // injects this for every tenant request; missing = caller bug.
    if (!organizationId) throw new Error('updateUser: organizationId is required');
    // A staff note is text or null, refused in words otherwise BEFORE anything is written (an array would reach the
    // column as its JSON text with no walk of its `[[` links).
    assertStaffNotesText(updates);
    // A permission set, rank or unit is a whole id (null clears a rank or unit), refused before anything is read: the
    // database takes "5" as 5, while every rule keyed on the number (the move to Client among them) would pass it by.
    for (const id of [updates.roleId, updates.rankId, updates.unitId]) if (id !== undefined) assertBulkValueId(id);
    const refusesOwn = actor !== undefined && actorIdOf(actor) === Number(userId) && !mayActOnOwnRecord(actor.permissions);
    if (refusesOwn) await assertOwnNotesUnchanged(organizationId, userId, updates, actor);

    // Privilege-escalation guard: any caller mutating role_id must identify the actor so we can verify they're
    // allowed to assign that specific role. And the member whose role moves must sit below the actor's own tier
    // (the system Admin by role id excepted). `roleJudged` is the role they were judged on, so the write below
    // moves them only from it.
    let roleJudged: number | null | undefined;
    if (updates.roleId) {
        if (!actor) throw new Error('updateUser: actor required when changing roleId');
        await assertCanAssignRole(actor, updates.roleId, organizationId);
        const judged = await assertCanChangeRoleOf(actor, userId, organizationId, { toRoleId: updates.roleId });
        if (judged.has(userId)) roleJudged = judged.get(userId) ?? null;
    }

    // BOLA: validate every client-supplied reference FK is in the caller's org
    // before grafting it onto the user. The bulk assignment paths already do this;
    // the single-user path did not. clearance_level_id especially gates classified
    // visibility, so a foreign id would manipulate what the user can read.
    if (updates.rankId) await assertRefInOrg('ranks', updates.rankId, organizationId, 'updateUser');
    if (updates.unitId) await assertRefInOrg('units', updates.unitId, organizationId, 'updateUser');
    // Positions are holdings. The list is refused in words when malformed and every id asserted in the org BEFORE
    // anything is written; the holdings are written after the row (setHeldPositions asserts the member too).
    const wantedPositions = updates.positionIds !== undefined ? parsePositionIds(updates.positionIds) : undefined;
    if (wantedPositions !== undefined) await positionLabelsInOrg(organizationId, wantedPositions, userId);
    if (updates.clearanceLevelId) await assertRefInOrg('security_clearances', updates.clearanceLevelId, organizationId, 'updateUser');

    // The row as it stands, org-scoped: the old role/rank/position for the member-count check, the
    // Discord sync and the HR position history, and every field the record's history attributes, so
    // only a key whose value actually CHANGES is recorded (the staff rail sends rank, unit and both
    // seats on every save). A failed read REFUSES the save: writing without it would drop every
    // history line and its notice with no trace, and skip the member-cap check keyed on the old
    // role.
    let before: UpdateUserBefore | null = null;
    if (updateTouchesTrackedField(updates)) {
        const { data: userData, error: beforeError } = await supabase.from('users')
            .select(UPDATE_USER_BEFORE_COLS)
            .eq('id', userId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: beforeError, message: UPDATE_USER_UNREADABLE_MESSAGE });
        before = (userData as UpdateUserBefore | null) ?? null;
    }
    const oldRoleId: number | null = before?.role_id || null;
    const oldRankId: number | null = before?.rank_id || null;
    const userOrgId: string | null = before?.organization_id || null;

    // 066: a save that moves the member from one rank to another says why, refused in words before anything is written. Judged
    // on the row as read (the staff rail sends the rank on every save; an unchanged rank asks for nothing). A first rank (a
    // hire's) or a rank cleared (the move to Client) may say why and is not refused without; a reason past the bound always is.
    // A reason with no rank move is ignored. A move the app carries out (opts.carriedOut) asks for none and keeps none.
    let rankReason: string | undefined;
    const rankTo = updates.rankId !== undefined ? (updates.rankId || null) : undefined;
    // lib/ownRecord.ts: the actor's own rank is someone else's to change (an admin's excepted).
    if (refusesOwn && opts?.carriedOut !== true && before !== null && rankTo !== undefined && rankTo !== (before.rank_id ?? null)) {
        throw ownRecordDenial(OWN_RECORD_WORDS.rank, 'OWN_RANK', organizationId, userId);
    }
    if (opts?.carriedOut !== true && before !== null && rankTo !== undefined && rankTo !== (before.rank_id ?? null)) {
        const required = (before.rank_id ?? null) !== null && rankTo !== null;
        const r = rankReasonOf(updates.rankReason);
        if (r.ok) rankReason = r.reason;
        else if (r.why === 'long' || required) throw new BadRequest(r.why === 'long' ? RANK_REASON_LONG_WORDS : RANK_REASON_MISSING_WORDS);
    }
    // A rank whose Discord role hands out a permission set is a role move through the push and the member's own sync, judged
    // as one before anything is written (every rank writer comes through here; the record, the hire's placement, a
    // carried-out demotion).
    if (before !== null && rankTo !== undefined && rankTo !== null && rankTo !== (before.rank_id ?? null)) {
        await assertRankEditMovesNoRole(actor, userId, rankTo, before.role_id ?? null, organizationId);
    }

    const dbUpdates: Partial<Tables<'users'>> = {};
    if (updates.name) {
        const name = cleanDisplayName(updates.name);
        if (!name) throw new BadRequest(UNSEEN_NAME_WORDS);
        dbUpdates.name = name;
    }
    // A member's avatar is Discord's: an address off Discord's CDN is not written, and the one held stays (a record saved
    // whole sends the avatar it read back, so a refusal here would stop every save of that member).
    if (updates.avatarUrl) {
        const avatar = sanitizeMemberAvatarUrl(updates.avatarUrl);
        if (avatar) dbUpdates.avatar_url = avatar;
    }
    // rsi_handle is intentionally NOT written here, exactly like clearance below.
    // The handle is an IDENTITY claim, not a profile field: it is what ties a member
    // row to a Star Citizen account, what pending ad-hoc client requests are
    // reconciled against (createUser and verifyRsiUpdate both .ilike() it), and what
    // HR case files and prospect records are matched on. Writing it reassigns who the
    // row IS.
    //
    // The only supported path is initiateRsiHandleUpdate -> verifyRsiUpdate, which
    // validates the shape, mints a CSPRNG verification code, and requires that code to
    // appear in the target's PUBLIC RSI bio — proof of control by the person who owns
    // the account. This line bypassed all of it: an arbitrary string, on the weaker
    // admin:user:update perm, with no shape validation, no proof, no uniqueness check
    // and no audit record, letting any holder point any member's row at any handle
    // silently. No client surface ever sent the field — every admin view renders the
    // handle read-only — so removing it takes no working flow with it.
    //
    // An ADMIN OVERRIDE for genuine handle transfers is a deliberate follow-up: it
    // belongs behind its own permission with an audit row, alongside the uniqueness
    // check, not smuggled in on the generic profile-update path.
    if (updates.rankId !== undefined) dbUpdates.rank_id = updates.rankId || null;
    if (updates.unitId !== undefined) dbUpdates.unit_id = updates.unitId || null;
    // Clearance is intentionally NOT written here. It is set ONLY via
    // updateUserClearance, which is gated on admin:user:manage_clearance and writes
    // the clearance_history audit row. admin:update_user requires only the weaker
    // admin:user:update perm, so honouring clearanceLevelId on this path was a
    // privilege-escalation vector (a holder of the weaker perm could self-elevate
    // classified visibility). The assertRefInOrg above remains as a cross-org guard
    // for any direct caller that still passes the field.

    // A move off the Client role (its system ROLE ID, never a name) spends a seat, so it goes through the capped promote: the
    // live count and the role write are one step under the org's member-cap lock, and the cap or a failed rpc refuses before
    // anything else is written. The rest of the row is written after it, from the new role. A Client role that cannot be placed
    // refuses any role move (the cap and the demote cleanup both hang on it), before a write.
    let cappedPromote = false;
    let clientRoleId: number | null = null;
    if (updates.roleId) {
        if (oldRoleId !== null && oldRoleId !== updates.roleId) {
            clientRoleId = (await getSystemRoles(organizationId)).client?.id ?? null;
            if (clientRoleId === null) throw clientRoleUnplacedDenial({ organizationId, targetUserId: userId });
            if (oldRoleId === clientRoleId && updates.roleId !== clientRoleId) {
                // Judged on another role than the one read here, the save is refused (as the write's CAS would).
                if (roleJudged !== undefined && roleJudged !== clientRoleId) throw updateRacedDenial(UPDATE_USER_RACED_WORDS, organizationId, actor, userId);
                const { status } = await promoteClientCapped(organizationId, userId, clientRoleId, updates.roleId, await promoteCapOf(organizationId));
                if (status !== 'promoted' && status !== 'already_member') throw updateRacedDenial(UPDATE_USER_RACED_WORDS, organizationId, actor, userId);
                cappedPromote = true;
            }
        }
        if (!cappedPromote) dbUpdates.role_id = updates.roleId;
    }
    if (updates.adminNotes !== undefined) dbUpdates.admin_notes = updates.adminNotes;
    // Personnel notes are written ONLY by an actor who may read them. The action sits on
    // admin:user:update, but reading the notes needs user:manage:personnel_notes: an editor holding
    // the first and not the second was handed the stripped value (''), and every save they made
    // sent it back and wiped the member's notes. Such a key is ignored, never refused, so that
    // editor's other changes still save.
    if (updates.personnelNotes !== undefined) {
        if (permissionSatisfied(actor?.permissions, 'user:manage:personnel_notes')) {
            dbUpdates.personnel_notes = updates.personnelNotes;
        } else {
            log.info('updateUser: personnel notes ignored — the actor may not read them', { organizationId, targetUserId: userId, actorUserId: actor?.id });
        }
    }
    // A staff note this save writes is walked for its `[[` links as the actor (lib/db/staffNoteLinks.ts) when it, or the
    // note it replaces, holds a token; such a note is written WITH its rows (writeStaffNotes, 052), after the row's other
    // columns. A failed read refuses the save.
    let notePlan: StaffNoteSavePlan | null = null;
    const sentNotes: Partial<Record<StaffNoteField, string | null>> = {};
    if ('admin_notes' in dbUpdates) sentNotes.adminNotes = dbUpdates.admin_notes ?? null;
    if ('personnel_notes' in dbUpdates) sentNotes.personnelNotes = dbUpdates.personnel_notes ?? null;
    if (Object.keys(sentNotes).length > 0) {
        const { data: noteRow, error: noteError } = await supabase.from('users').select('admin_notes, personnel_notes')
            .eq('id', userId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: noteError, message: UPDATE_USER_UNREADABLE_MESSAGE });
        const stored = noteRow as { admin_notes: string | null; personnel_notes: string | null } | null;
        const planned = await planStaffNoteSave(organizationId, actor, userId, sentNotes, { adminNotes: stored?.admin_notes, personnelNotes: stored?.personnel_notes });
        if ('adminNotes' in planned.texts) dbUpdates.admin_notes = planned.texts.adminNotes ?? null;
        if ('personnelNotes' in planned.texts) dbUpdates.personnel_notes = planned.texts.personnelNotes ?? null;
        notePlan = planned;
    }
    if (updates.voiceChannelName !== undefined) dbUpdates.voice_channel_name = updates.voiceChannelName || null;
    if (updates.jobTitle !== undefined) dbUpdates.job_title = updates.jobTitle || null;
    // users.probation_start / _end are retired (probation's one source is the onboarding track). Empty-string clears the override;
    // any non-null/non-empty value sets it.
    if (updates.tenureStartDate !== undefined) dbUpdates.tenure_start_date = updates.tenureStartDate || null;

    // Nothing left to write (e.g. only personnel notes, from an actor who may not write them):
    // no write, no broadcast, no history.
    if (Object.keys(dbUpdates).length === 0 && wantedPositions === undefined && !cappedPromote) return;

    let data: { organization_id: string } | null = cappedPromote ? { organization_id: organizationId } : null;
    let restRefused = false;
    // A walked note leaves the row's write: it goes with its rows below, so no failure leaves it without them.
    const rowPatch: Record<string, unknown> = { ...dbUpdates };
    for (const field of Object.keys(notePlan?.rows ?? {}) as StaffNoteField[]) delete rowPatch[STAFF_NOTE_COLUMN[field]];
    if (Object.keys(rowPatch).length > 0) {
        let write = supabase.from('users').update(rowPatch)
            .eq('id', userId)
            .eq('organization_id', organizationId);
        // A role moved since the tier judgment matches no row (the save is refused, not applied). After the capped
        // promote the row is on the new role.
        if (cappedPromote) write = write.eq('role_id', updates.roleId as number);
        else if (roleJudged !== undefined) write = roleJudged === null ? write.is('role_id', null) : write.eq('role_id', roleJudged);
        const res = await write.select('organization_id').maybeSingle();
        handleSupabaseError({ error: res.error, message: 'Failed to update user' });
        // A miss is the row moved under the save: refused in words (409), nothing written. After the capped promote the
        // promote has landed: it alone is counted, signalled and broadcast below, then the rest is refused in words.
        if (res.data) data = res.data;
        else if (cappedPromote) restRefused = true;
        else throw updateRacedDenial(UPDATE_USER_RACED_WORDS, organizationId, actor, userId);
    }
    if (restRefused) {
        for (const key of Object.keys(dbUpdates) as Array<keyof typeof dbUpdates>) delete dbUpdates[key];
        notePlan = null;
    }
    // Bi-directional Discord sync: rank and set changes go to Discord, asked for straight after the write and before the next
    // await, so the push's hold (taken before its first await) covers every step below: a member's sync answering in between
    // sees the hold and leaves the move alone, and two admins' pushes are chained in the order their writes landed.
    // The rest refused after a landed promote: the role is the later writer's now, and its own path syncs Discord.
    const effectiveOrgId = organizationId || data?.organization_id || userOrgId;
    const rankChanged = updates.rankId !== undefined && updates.rankId !== oldRankId;
    const roleChanged = updates.roleId && updates.roleId !== oldRoleId;
    if (!restRefused && effectiveOrgId && (rankChanged || roleChanged)) {
        pushDiscordRolesForUser(userId, effectiveOrgId, {
            oldRankId,
            newRankId: updates.rankId !== undefined ? (updates.rankId || null) : oldRankId,
            oldRoleId,
            newRoleId: updates.roleId || oldRoleId,
        }).catch(err => log.error('discord background push failed', { userId, err }));
    }
    // Each walked note and its rows as one write; the member must be this org's (NOT_IN_ORG, a SecurityDenial).
    if (notePlan && Object.keys(notePlan.rows).length > 0) {
        await writeStaffNotes(organizationId, userId, notePlan);
        data ??= { organization_id: organizationId };
    }

    // Update member count if role changed (always recalculate for multi-tenant accuracy)
    if (updates.roleId && oldRoleId !== null && updates.roleId !== oldRoleId && data) {
        try {
            await updateOrgMemberCount(data.organization_id);
        } catch (err) {
            log.error('member count update failed after role change', { err });
        }
        // Moved to the Client role (by its system ROLE ID, the one placed before the write), their own onboarding
        // track ends.
        try {
            const org = data.organization_id;
            if (clientRoleId !== null && clientRoleId === updates.roleId) {
                await endTracksAfterDemote(org, userId, actor?.id);
                await leaveCrewAfterDemote(org, userId);
                await releaseWatchesOnLeaving(org, userId);
                await closeAcademyWorkAfterDemote(org, userId);
                await forgetNotificationSettingsAfterDemote(org, userId);
                await closeAllianceWorkAfterDemote(org, userId);
                await closeMarketplaceWorkAfterDemote(org, userId);
                await onMemberMadeClient(org, userId);
            }
        } catch (err) {
            log.error('the demote cleanup failed after a role change', { organizationId: data.organization_id, userId, err });
        }
        // An ask the move answered closes now (granted, the member told); the access_asks clock is the guarantee.
        await settleAccessAsksAfterChange(data.organization_id);
    }

    // The member's positions become exactly the list sent: each one not held is opened (who assigned it, the name
    // now), each held one not in it is closed. One record line per position taken up or left.
    let moves: HoldingChange = { opened: [], closed: [] };
    if (wantedPositions !== undefined && !restRefused) {
        moves = await setHeldPositions(organizationId, userId, wantedPositions, { actorUserId: actorIdOf(actor), endReason: 'unassigned' });
    }

    // The record's history — one line per field that changed, naming the actor, the positions' lines in the
    // same batch. After the write, best-effort (recordChange never throws).
    await recordUpdateUserChanges(organizationId, userId, before, dbUpdates, actor, moves, rankReason);

    await broadcastUserUpdate(userId, organizationId || data?.organization_id);

    // A role or a unit that moved can take a net away, at once. The write above matched, or it threw.
    if (data && roleChanged) signalCutOff(organizationId, userId, 'role_change');
    else if (data && 'unit_id' in dbUpdates && dbUpdates.unit_id !== before?.unit_id) signalCutOff(organizationId, userId, 'unit_move');
    // The rest refused after a landed promote: the role is the later writer's now, and its own path syncs Discord.
    if (restRefused) throw updateRacedDenial(UPDATE_USER_REST_UNSAVED_WORDS, organizationId, actor, userId);
}

/** A room name as long as any the radio gate derives (`radio-req-` + a request id, `radio-` + a 200-character slug). */
const VOICE_ROOM_MAX = 250;

/**
 * The writer of `users.voice_channel_name` for the radio paths, all in lib/radio.ts: the lease's
 * write-through of its talk room and a stale 16.0 dock's self-report (user:set_radio_channel), each
 * passing a room the radio gate has ALREADY granted to this member, or null. It writes that one column
 * and nothing else, on this org's live row (a removed member is not written).
 *
 * The column is kept for a rollback only — no v16 reader follows it, and it left managers' roster view
 * — so nobody needs to hear that it moved.
 *
 * An UPDATE that matched no row is not a success: it is refused as a SecurityDenial (a user id
 * outside this org, or a removed member). The room must be a `radio-` room: this is not a
 * writer of arbitrary strings, whoever calls it.
 */
export async function setVoiceChannel(organizationId: string, userId: number, room: string | null): Promise<void> {
    if (!organizationId) throw new Error('setVoiceChannel: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('setVoiceChannel: a member id is required');
    if (room !== null && !(typeof room === 'string' && room.startsWith(RADIO_ROOM_PREFIX)
        && room.length > RADIO_ROOM_PREFIX.length && room.length <= VOICE_ROOM_MAX)) {
        throw new Error('setVoiceChannel: not a radio room');
    }
    const { data, error } = await supabase.from('users')
        .update({ voice_channel_name: room })
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .select('id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to update the radio channel' });
    if (!data) {
        throw new SecurityDenial('That member was not found.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId },
        });
    }
}

/**
 * A member's seats from the unified view (HR + Government, newest first), org-scoped (fail closed);
 * the record (lib/db/memberRecord.ts) is its reader and decides who may see them. `government:
 * false` keeps the Government rows out IN SQL, before the cap: the record shows them only while the
 * module is on for the org and the viewer holds gov:view, and a filter after the cap would leave a
 * short list that looks complete.
 */
export async function getUserPositionHistory(userId: number, organizationId?: string, opts?: { government?: boolean }): Promise<PositionHistoryEntry[]> {
    // BOLA guard: every call must supply the caller's session org so the
    // unified-view query is tenant-scoped. Matching the pattern used elsewhere
    // in this file (updateUser, updateUserClearance).
    if (!organizationId) throw new Error('getUserPositionHistory: organizationId is required');
    // The HR half is read from the holdings themselves, never the view: the view joins the position, so a holding whose
    // position was deleted (unlinked, 028's SET NULL) would vanish from the record. Such a row keeps its snapshot
    // label. The Government half stays on the view (its own table; an allowlist, never `.neq`). Any error THROWS, the
    // missing view (42P01) included: an empty list for a read that never happened would say "no positions held"; the
    // record reader wraps this section and says it could not be read.
    const hrRead = supabase
        .from('user_hr_position_history')
        .select('id, organization_id, user_id, position_id, position_label, started_at, ended_at, end_reason, position:personnel_positions(name, description, icon)')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('started_at', { ascending: false })
        .limit(HISTORY_LIST_LIMIT); // Cap the append-only history scan.
    const govRead = opts?.government === false ? null : supabase
        .from('user_position_history_unified')
        .select('kind, id, organization_id, user_id, position_id, position_name, position_description, position_icon, started_at, ended_at, end_reason')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .eq('kind', 'government')
        .order('started_at', { ascending: false })
        .limit(HISTORY_LIST_LIMIT);
    const [hr, gov] = await Promise.all([hrRead, govRead]);
    handleSupabaseError({ error: hr.error, message: 'Failed to load position history' });
    if (gov) handleSupabaseError({ error: gov.error, message: 'Failed to load position history' });
    type HoldingHistoryRow = {
        id: number; organization_id: string; user_id: number; position_id: number | null; position_label: string | null;
        started_at: string; ended_at: string | null; end_reason: string | null;
        position?: { name?: string | null; description?: string | null; icon?: string | null } | null;
    };
    type GovernmentHistoryRow = {
        kind: string; id: number; organization_id: string; user_id: number; position_id: number;
        position_name: string; position_description: string | null; position_icon: string | null;
        started_at: string; ended_at: string | null; end_reason: string | null;
    };
    const out: PositionHistoryEntry[] = ((hr.data || []) as unknown as HoldingHistoryRow[]).map((row) => ({
        kind: 'hr' as const,
        id: row.id,
        organizationId: row.organization_id,
        userId: row.user_id,
        positionId: row.position_id,
        // The name when held (the snapshot).
        positionName: (typeof row.position_label === 'string' && row.position_label !== '' ? row.position_label : row.position?.name) || 'A deleted position',
        positionDescription: row.position?.description || undefined,
        positionIcon: row.position?.icon || undefined,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        endReason: row.end_reason,
    }));
    for (const row of ((gov?.data || []) as unknown as GovernmentHistoryRow[])) {
        out.push({
            kind: 'government',
            id: row.id,
            organizationId: row.organization_id,
            userId: row.user_id,
            positionId: row.position_id,
            positionName: row.position_name,
            positionDescription: row.position_description || undefined,
            positionIcon: row.position_icon || undefined,
            startedAt: row.started_at,
            endedAt: row.ended_at,
            endReason: row.end_reason,
        });
    }
    out.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return out.slice(0, HISTORY_LIST_LIMIT);
}

export { CLIENT_CLEARANCE_WORDS };

/**
 * A Client never holds clearance level 4 or above (CLEARANCE_REVIEWED_LEVEL), so a GRANT of such a level to a member on the
 * system Client role (by ROLE ID; a departed member sits on it too) is refused in words, 409, before anything is written,
 * on every path that sets a member's level (updateUserClearance, bulkUpdateUserClearances, writeVettedClearance). A Client
 * role that cannot be placed fails closed (503 in words). Strict: a failed read throws.
 */
async function assertNoClientAtReviewedLevel(organizationId: string, userIds: readonly number[], levelId: number, fields: Record<string, unknown>): Promise<void> {
    if (userIds.length === 0) return;
    const { data: level, error } = await supabase.from('security_clearances').select('level')
        .eq('id', levelId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the clearance level' });
    if (!level || Number((level as { level?: unknown }).level) < CLEARANCE_REVIEWED_LEVEL) return;
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof clientRoleId !== 'number') throw clientRoleUnplacedDenial({ organizationId, ...fields });
    const { data: clients, error: clientError } = await supabase.from('users').select('id')
        .eq('organization_id', organizationId)
        .eq('role_id', clientRoleId)
        .in('id', [...userIds])
        .limit(userIds.length);
    handleSupabaseError({ error: clientError, message: 'Failed to read the members' });
    if ((clients ?? []).length > 0) {
        throw new RenderableDenial(CLIENT_CLEARANCE_WORDS, {
            auditEvent: 'clearance.client_level.refused', outcome: 'refused', clientCode: 'CLEARANCE_CLIENT_LEVEL', httpStatus: 409,
            fields: { organizationId, ...fields },
        });
    }
}

/** The clamp alone, for a grant decided elsewhere (lib/db/vetting.ts decideVetting): no markers, the level only. */
export async function assertCanGrantClearanceLevel(actorId: number, levelId: number, organizationId: string, fnName: string): Promise<void> {
    if (!organizationId) throw new Error(`${fnName}: organizationId is required`);
    await assertRefInOrg('security_clearances', levelId, organizationId, fnName);
    await assertCanGrantClearance(actorId, levelId, [], organizationId, fnName);
}

/**
 * A grant a vetting case already decided (lib/db/vetting.ts decideVetting, its decider holding admin:user:manage_clearance,
 * the clamp already passed): the level and the review stamp, the clearance_history row, the member's owed clearance work
 * answered (the clearance changed). Server-internal; never dispatchable. Throws on a failed write.
 */
export async function writeVettedClearance(organizationId: string, userId: number, levelId: number, deciderId: number): Promise<void> {
    if (!organizationId) throw new Error('writeVettedClearance: organizationId is required');
    const { data: user, error: readError } = await supabase.from('users').select('clearance_level_id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Failed to read the member' });
    if (!user) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, adminId: deciderId },
        });
    }
    await assertRefInOrg('security_clearances', levelId, organizationId, 'writeVettedClearance');
    await assertNoClientAtReviewedLevel(organizationId, [userId], levelId, { fn: 'writeVettedClearance', adminId: deciderId, targetUserId: userId });
    const { error } = await supabase.from('users').update({ clearance_level_id: levelId, clearance_reviewed_at: new Date().toISOString() })
        .eq('id', userId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update clearance level' });
    signalCutOff(organizationId, userId, 'clearance');
    const { error: histError } = await supabase.from('clearance_history').insert({
        organization_id: organizationId,
        user_id: userId,
        admin_id: deciderId,
        old_level_id: user.clearance_level_id,
        new_level_id: levelId,
        changes_description: 'Granted by a vetting case.',
    });
    handleSupabaseError({ error: histError, message: 'Failed to write clearance history' });
    await settleClearanceOwed(organizationId, userId, deciderId);
    await broadcastUserUpdate(userId, organizationId);
}

/** The member's owed clearance work answered after a change of clearance. Never throws: logged (the change stands). */
async function settleClearanceOwed(organizationId: string, userId: number, by: number): Promise<void> {
    try {
        await resolveClearanceOwedWork(organizationId, userId, { by: 'user', userId: by });
    } catch (err) {
        log.error('owed clearance work was not answered after a clearance change', { organizationId, userId, err });
    }
}

/**
 * The member's level AS IT READS now (the 12-month lapse applied, lib/db/clearanceLapse.ts): its id, or null for none. Every
 * screen pre-fills this one, so a level write is judged against it, never against the stored level. Reads nothing until a
 * lapse is possible; a failed read of the stored rung throws (no write on a guess).
 */
async function levelIdAsRead(organizationId: string, heldId: number | null, reviewedAt: string | null | undefined): Promise<number | null> {
    if (heldId === null || !mayHaveLapsed(CLEARANCE_REVIEWED_LEVEL, reviewedAt, Date.now())) return heldId;
    const { data, error } = await supabase.from('security_clearances').select('id, level')
        .eq('id', heldId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the clearance level' });
    if (!data) return heldId;
    const [row] = await lapseClearanceRows([{ organization_id: organizationId, clearance_level: { id: data.id, level: data.level }, clearance_reviewed_at: reviewedAt ?? null }]);
    const read = row.clearance_level as { id?: unknown } | null;
    return read && typeof read.id === 'number' ? read.id : null;
}

/**
 * What a level write is, judged against the level the member READS (levelIdAsRead). A GRANT writes a level other than
 * that one (a raise, a lowering, or the held level of a lapsed clearance, which renews it), or that one again with a
 * reason (a renewal on the record): it files a vetting case decided in the same act and stamps clearance_reviewed_at. A
 * REMOVAL (no level while one reads) files nothing and clears the stamp. No level sent, or the level read sent again
 * with no reason (a marker edit), is no level change.
 */
function levelWriteOf(readLevelId: number | null, levelId: number | null | undefined, reason: string): 'grant' | 'removal' | 'none' {
    if (levelId === undefined) return 'none';
    const next = levelId || null;
    if (next === null) return readLevelId !== null ? 'removal' : 'none';
    return next !== readLevelId || reason.length > 0 ? 'grant' : 'none';
}

/** The stored level after a write of this kind. */
const levelAfter = (write: 'grant' | 'removal' | 'none', oldLevelId: number | null, levelId: number | null | undefined): number | null =>
    (write === 'grant' ? (levelId as number) : write === 'removal' ? null : oldLevelId);

/**
 * Server-only options for updateUserClearance (a parameter of its own, never read from the payload). `markers: 'keep'`: the
 * level only, the member's limiting markers left exactly as they are (the v16 accept's placement, lib/db/hrRecruitment.ts:
 * markers stay on the member record); with no level change it writes nothing at all.
 */
export interface UpdateUserClearanceOptions {
    markers?: 'keep';
}

/**
 * What a clearance save wrote to the member's LEVEL (levelWriteOf): a grant, a removal, or none (the level they read kept;
 * the markers may still have been written, unless `markers: 'keep'`, when 'none' means nothing at all was written).
 */
export type ClearanceLevelWrite = 'grant' | 'removal' | 'none';

export async function updateUserClearance(userId: number, adminId: number, levelId: number | null | undefined, markerIds: number[], organizationId?: string, reason?: unknown, opts: UpdateUserClearanceOptions = {}): Promise<ClearanceLevelWrite> {
    // BOLA guard: target must be in caller's org.
    if (!organizationId) throw new Error('updateUserClearance: organizationId is required');
    const keepMarkers = opts.markers === 'keep';

    // 1. Get old data for history (also verifies target is in caller's org)
    const { data: user } = await supabase.from('users').select('clearance_level_id, clearance_reviewed_at').eq('id', userId).eq('organization_id', organizationId).single();
    if (!user) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, adminId },
        });
    }
    const oldLevelId = user.clearance_level_id;

    // BOLA: clearance level + markers gate classified visibility; validate both
    // belong to this org before granting them (a foreign id manipulates what the
    // user can read, and a foreign marker leaks its name/code via embeds).
    if (levelId) await assertRefInOrg('security_clearances', levelId, organizationId, 'updateUserClearance');
    // Everything below writes validMarkerIds, NOT the caller's markerIds — the raw
    // array is what used to carry an unchecked numeric-string id into the int4 column.
    const validMarkerIds = keepMarkers ? [] : await assertMarkersInOrg(markerIds, organizationId, 'updateUserClearance');

    // Escalation clamp — AFTER the in-org asserts (so we compare resolved, in-org
    // values) and BEFORE any write. adminId is dispatcher-forced, so it is the
    // authed actor and cannot be spoofed from the payload.
    await assertCanGrantClearance(adminId, levelId, validMarkerIds, organizationId, 'updateUserClearance');
    const why = vettingReasonOf(reason, { fn: 'updateUserClearance', organizationId, userId: adminId });
    const write = levelWriteOf(await levelIdAsRead(organizationId, oldLevelId, user.clearance_reviewed_at), levelId, why);
    const newLevelId = levelAfter(write, oldLevelId, levelId);
    if (write === 'grant') await assertNoClientAtReviewedLevel(organizationId, [userId], levelId as number, { fn: 'updateUserClearance', adminId, targetUserId: userId });
    // The level only, and it does not move: nothing to write, no history line.
    if (keepMarkers && write === 'none') return 'none';

    // 2. Update Level (filtered by org to match the lookup), only on a level change. A grant files its decided vetting case
    // FIRST (refused for the granter's own clearance), and the case is removed again when the level write fails; a grant
    // stamps the review, a removal clears it.
    if (write !== 'none') {
        const filed = write === 'grant' ? await fileGrantedVettingCase(organizationId, { memberId: userId, levelId: levelId as number, deciderId: adminId, reason: why }) : null;
        const patch = { clearance_level_id: newLevelId, clearance_reviewed_at: write === 'grant' ? new Date().toISOString() : null };
        const { error: userError } = await supabase.from('users').update(patch)
            .eq('id', userId)
            .eq('organization_id', organizationId);
        if (userError && filed) await withdrawRecordGrant(organizationId, filed);
        handleSupabaseError({ error: userError, message: 'Failed to update clearance level' });
        if (filed) await settleRecordGrant(organizationId, filed);
    }

    // 3. Update Markers. A failed write leaves them as they were (or, with additions landed, says which were not taken
    // off); a level already written keeps its cut, its history line and its owed work below, then the save says so in words.
    let markers: MarkerReplace | null = keepMarkers ? { changed: false, added: [], dropped: [], removalFailed: false } : null;
    if (!keepMarkers) {
        try {
            markers = await replaceUserMarkers(userId, validMarkerIds);
        } catch (err) {
            log.error('updateUserClearance marker write failed', { organizationId, userId, err });
            if (write === 'none') throw new Error(clearanceMarkersUnsavedWords(false), { cause: err });
        }
    }
    const markersSaved = markers !== null && !markers.removalFailed;

    // A level or a marker gone can take an operation's net, at once.
    signalCutOff(organizationId, userId, 'clearance');

    // 4. Log History
    //
    // organization_id is REQUIRED (NOT NULL) and was missing, so this insert
    // failed 23502 every time — and because the error was never checked, the
    // clearance-change audit trail was silently never written at all. It compiled
    // because lib/supabaseServer.ts creates the client without the <Database>
    // generic, so no query in the data layer is type-checked against the schema.
    const historyWords = `${write !== 'none' ? 'Updated Clearance Level. ' : ''}${keepMarkers ? 'Markers not changed' : markersSaved ? `Markers set to: [${validMarkerIds.join(', ')}]`
        : markers ? partlyReplacedWords(markers).trimEnd() : 'Markers not changed'}`;
    const { error: histError } = await supabase.from('clearance_history').insert({
        organization_id: organizationId,
        user_id: userId,
        admin_id: adminId,
        old_level_id: oldLevelId,
        new_level_id: newLevelId,
        changes_description: historyWords,
    });
    handleSupabaseError({ error: histError, message: 'Failed to write clearance history' });
    if (write !== 'none') await settleClearanceOwed(organizationId, userId, adminId);
    await broadcastUserUpdate(userId, organizationId);
    // Something landed (a level, or additions that could not be taken back off): the words, and the console's line still filed.
    if (!markersSaved) throw new WroteThenFailed(clearanceMarkersUnsavedWords(write !== 'none'));
    return write;
}

/** What a Set on an owed clearance grant's row says when it cannot set it (writeOwedClearance). */
export const OWED_CLEARANCE_WORDS = Object.freeze({
    notOwed: 'No clearance is owed for them now.',
    noLevel: "The granted level couldn't be found. Set it on their record.",
    changed: 'The level owed has changed. Look again.',
});

/**
 * `admin:write_owed_clearance` (admin:user:manage_clearance, the clearance desk): set exactly the level an owed
 * `clearance_grant` names for one member (owedGrantLevelOf: the newest granted vetting's), through updateUserClearance itself
 * (its in-org guard, escalation clamp, Client check, history line, the owed case's line, never a second granted case) with the
 * markers kept. `levelId` is the level the row showed: one that no longer matches is refused (409), never a level the writer did
 * not see. The member already holding it as it reads: nothing is written and the grant's owed row is closed (their review stays).
 * No grant owed, or one whose level cannot be found: refused in words (404, 409). Never admin:update_user.
 */
export async function writeOwedClearance(organizationId: string, actorId: number, memberId: number, levelId: unknown): Promise<{ wrote: 'set' | 'held'; changed: 0 | 1 }> {
    if (!organizationId) throw new Error('writeOwedClearance: organizationId is required');
    const fields = { fn: 'writeOwedClearance', organizationId, userId: actorId, targetUserId: memberId };
    const owed = await owedGrantLevelOf(organizationId, memberId);
    if (owed === null) {
        if (!(await clearanceGrantOwed(organizationId, memberId))) {
            throw refusedDenial(OWED_CLEARANCE_WORDS.notOwed, { auditEvent: 'authz.clearance.not_owed', fields, httpStatus: 404, clientCode: 'CLEARANCE_NOT_OWED' });
        }
        throw refusedDenial(OWED_CLEARANCE_WORDS.noLevel, { auditEvent: 'authz.clearance.owed_level_unknown', fields, httpStatus: 409, clientCode: 'CLEARANCE_LEVEL_UNKNOWN' });
    }
    if (levelId !== owed.id) {
        throw refusedDenial(OWED_CLEARANCE_WORDS.changed, { auditEvent: 'authz.clearance.owed_changed', fields, httpStatus: 409, clientCode: 'CLEARANCE_OWED_CHANGED' });
    }
    const wrote = await updateUserClearance(memberId, actorId, owed.id, [], organizationId, '', { markers: 'keep' });
    if (wrote !== 'none') return { wrote: 'set', changed: 1 };
    await resolveClearanceGrant(organizationId, memberId, { by: 'user', userId: actorId });
    // Nothing written (`changed: 0`): the console's audit log files no line (lib/db/auditLog.ts).
    return { wrote: 'held', changed: 0 };
}

// #17: bulk version of updateUserClearance. Loops the same per-user contract
// (level update + marker write + clearance_history audit row) so the audit
// grain stays one-row-per-user. Differences vs the single-user path:
//   - levelId === undefined leaves the level alone (single-user always sets it)
//   - markerMode='add' uses ON CONFLICT DO NOTHING instead of delete-then-insert
//   - cross-org user IDs in the payload are skipped, not thrown — partial
//     success is returned so the UI can toast "Updated X of Y"
//   - one broadcastUserUpdate at the end (with bulk:true marker), not per user
export async function bulkUpdateUserClearances(
    targetUserIds: number[],
    adminId: number,
    levelId: number | null | undefined,
    markerIds: number[],
    markerMode: 'replace' | 'add',
    organizationId?: string,
    reason?: unknown,
    opts: { check?: boolean } = {},
): Promise<{ updated: number; total: number; changed?: number; checked?: true }> {
    if (!organizationId) throw new Error('bulkUpdateUserClearances: organizationId is required');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0 };
    }
    if (markerMode !== 'replace' && markerMode !== 'add') {
        throw new Error('bulkUpdateUserClearances: markerMode must be "replace" or "add"');
    }

    // BOLA: same level + marker in-org validation as the single-user path. Done
    // once up front (the values are shared across the batch) so a foreign id fails
    // the whole call rather than per-user.
    if (levelId) await assertRefInOrg('security_clearances', levelId, organizationId, 'bulkUpdateUserClearances');
    // As on the single-user path, every write below uses validMarkerIds — the
    // pre-loop position is deliberate: a foreign id aborts the batch before any
    // user row is touched.
    const validMarkerIds = await assertMarkersInOrg(markerIds, organizationId, 'bulkUpdateUserClearances');

    // Escalation clamp, once up front like the in-org asserts above: the level and
    // markers are shared across the whole batch, so a grant the actor is not
    // entitled to make must abort before any user row is touched rather than
    // being applied to some users and skipped for others.
    await assertCanGrantClearance(adminId, levelId, validMarkerIds, organizationId, 'bulkUpdateUserClearances');
    const why = vettingReasonOf(reason, { fn: 'bulkUpdateUserClearances', organizationId, userId: adminId });
    // The officer takes the Client out of the selection.
    if (levelId) await assertNoClientAtReviewedLevel(organizationId, targetUserIds.filter((id) => Number.isInteger(id) && id > 0), levelId, { fn: 'bulkUpdateUserClearances', adminId });
    // True judges the send by every whole-batch refusal above and writes nothing, so the roster's Set clearance checks
    // every send before its first write (a Client in the fifth hundred no longer stops it after four).
    if (opts.check === true) return { updated: 0, total: targetUserIds.length, checked: true };

    let updated = 0;
    /** Whose level or markers this batch wrote, each of whom may have lost an operation's net. */
    const written: number[] = [];

    for (const userId of targetUserIds) {
        try {
            // BOLA guard per user — skip rather than throw so a malicious or
            // mistaken cross-org id in the array doesn't abort the whole batch.
            const { data: user } = await supabase
                .from('users')
                .select('clearance_level_id, clearance_reviewed_at')
                .eq('id', userId)
                .eq('organization_id', organizationId)
                .single();
            if (!user) {
                log.warn('bulkUpdateUserClearances skipping user not in org', { userId, organizationId });
                continue;
            }
            const oldLevelId = user.clearance_level_id;

            // 1. Level update (skip when undefined; null = clear). As on the single path: a grant files ONE decided vetting
            // case for this member first and stamps the review; a removal clears the stamp. The level the member reads
            // decides it, as on the single path.
            const write = levelId === undefined ? 'none' : levelWriteOf(await levelIdAsRead(organizationId, oldLevelId, user.clearance_reviewed_at), levelId, why);
            const newLevelForHistory = levelAfter(write, oldLevelId, levelId);
            // A grant of the granter's own clearance is refused by fileGrantedVettingCase: that member is skipped below.
            if (write !== 'none') {
                let filed: RecordGrant | null = null;
                if (write === 'grant') {
                    try {
                        filed = await fileGrantedVettingCase(organizationId, { memberId: userId, levelId: levelId as number, deciderId: adminId, reason: why });
                    } catch (err) {
                        log.error('bulkUpdateUserClearances vetting case not filed; member skipped', { userId, err });
                        continue;
                    }
                }
                const patch = { clearance_level_id: newLevelForHistory, clearance_reviewed_at: write === 'grant' ? new Date().toISOString() : null };
                const { error: userError } = await supabase
                    .from('users')
                    .update(patch)
                    .eq('id', userId)
                    .eq('organization_id', organizationId);
                if (userError) {
                    if (filed) await withdrawRecordGrant(organizationId, filed);
                    log.error('bulkUpdateUserClearances level update failed', { userId, err: userError });
                    continue;
                }
                if (filed) await settleRecordGrant(organizationId, filed);
            }

            // 2. Marker write (branched by mode). A failed one no longer skips a member whose level was written: the
            // level's history line, its cut signal and its owed work still follow; only the count leaves them out.
            const levelChanged = write !== 'none';
            // Each member's held markers are read before their write: Replace with exactly the set they hold, or Add of only
            // markers they hold, changes nothing. A member whose level is not changed either is not updated (no count, no
            // line, no cut), so "Updated N of M" counts only the members something happened to.
            let markersChanged = false;
            let markersFailed = false;
            let addedIds: number[] = [];
            /** A Replace whose additions landed and whose removals did not: changed (line and cut), not counted. */
            let partly: MarkerReplace | null = null;
            try {
                if (markerMode === 'replace') {
                    const replaced = await replaceUserMarkers(userId, validMarkerIds);
                    markersChanged = replaced.changed;
                    if (replaced.removalFailed) partly = replaced;
                } else {
                    addedIds = await addUserMarkers(userId, validMarkerIds);
                    markersChanged = addedIds.length > 0;
                }
            } catch (err) {
                log.error('bulkUpdateUserClearances marker write failed', { userId, err });
                markersFailed = true;
            }
            // Nothing written for this member: no line, no cut (a refused write sends nothing, tests/commsCutSites.test.ts).
            if (!levelChanged && !markersChanged) continue;
            written.push(userId);

            // 3. Audit row — one per user, same shape as single-user path so
            // getClearanceHistory(userId) returns identical rendering.
            const markerWords = markersFailed ? 'Markers not changed '
                : partly ? partlyReplacedWords(partly)
                : !markersChanged ? ''
                    : markerMode === 'replace' ? `Markers set to: [${validMarkerIds.join(', ')}] ` : `Markers added: [${addedIds.join(', ')}] `;
            const description = `${levelChanged ? 'Updated Clearance Level. ' : ''}${markerWords}(bulk).`;
            // organization_id is NOT NULL — see the note on the single-user path.
            const { error: histError } = await supabase.from('clearance_history').insert({
                organization_id: organizationId,
                user_id: userId,
                admin_id: adminId,
                old_level_id: oldLevelId,
                new_level_id: newLevelForHistory,
                changes_description: description,
            });
            handleSupabaseError({ error: histError, message: 'Failed to write clearance history' });
            if (write !== 'none') await settleClearanceOwed(organizationId, userId, adminId);

            if (!markersFailed && !partly) updated++;
        } catch (err) {
            log.error('bulkUpdateUserClearances unexpected error', { userId, err });
        }
    }

    // A level or a marker gone can take an operation's net, at once.
    signalCutOff(organizationId, written, 'clearance');
    // Single broadcast for the whole batch — DataContext's user_update listener
    // refreshes the main subset which carries every affected user in one call.
    await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: updated });

    // A member written to but not counted (a level that landed beside a failed marker write, additions that could not be taken
    // back off) is still a change: `changed` then says how many members were written to, and the console's line counts them.
    return written.length === updated ? { updated, total: targetUserIds.length } : { updated, total: targetUserIds.length, changed: written.length };
}

/**
 * Demote each of `targetUserIds` to the org's Client role. Used by the
 * over-cap grace banner's "Bulk Demote" tool to bring an org back under
 * its tier's member cap and clear the grace window. Per-user errors are
 * caught and counted as `skipped` rather than aborting the batch — the
 * UI surfaces the partial-success counts to the admin.
 *
 * A member who is not on the system Admin role may demote only members below their own tier, never a
 * peer, an officer above them or an Admin (the lateral takeover path the relaunch closes; the roles
 * editor's tier rule, applied to people). Also reached with one id from a member record's "Demote to
 * client" (its Manage tab, ManagePanel).
 */
// Defensive upper bound on a single bulk call. Clients chunk at 25; 100 is
// headroom for direct API consumers and a circuit breaker against accidental
// 10k-target requests slamming the DB.
const BULK_ACTION_MAX = 100;

function assertBulkSize(targetUserIds: number[], fnName: string): void {
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) return;
    if (targetUserIds.length > BULK_ACTION_MAX) {
        throw new Error(`${fnName}: bulk action capped at ${BULK_ACTION_MAX} users per call (got ${targetUserIds.length}).`);
    }
}

/** A member moved to the Client role: their own open onboarding track ends (endOwnTracksOf). Best-effort: logged. */
async function endTracksAfterDemote(organizationId: string, userId: number, by: number | undefined): Promise<void> {
    try {
        await endOwnTracksOf(organizationId, userId, 'demoted', typeof by === 'number' ? { by: 'user', userId: by } : { by: 'system', reason: 'demoted' });
    } catch (err) {
        log.error('ending the onboarding track failed after a demote', { organizationId, userId, err });
    }
}

/**
 * A member moved to the Client role leaves their crew (duty_leave_crew, back to a solo; their shift is left as it is,
 * and the read-time rule keeps a Client's solo off every board), and the leads and crews of the org's open requests
 * (leaveRequestCrewsOnDemote). Best-effort: logged.
 */
async function leaveCrewAfterDemote(organizationId: string, userId: number): Promise<void> {
    try {
        await leaveCrewOnDemote(organizationId, userId);
    } catch (err) {
        log.error('leaving the crew failed after a demote', { organizationId, userId, err });
    }
    // Loaded here, not at the top: requests.ts reaches this module (through reputationMoves), as dutyCrews loads it.
    try {
        const { leaveRequestCrewsOnDemote } = await import('./requests.js');
        await leaveRequestCrewsOnDemote(organizationId, userId);
    } catch (err) {
        log.error('leaving request crews failed after a demote', { organizationId, userId, code: (err as { code?: unknown } | null)?.code });
    }
}

/** A member moved to the Client role is gone from the Academy (lib/db/academy/gone.ts). Best-effort: logged. */
async function closeAcademyWorkAfterDemote(organizationId: string, userId: number): Promise<void> {
    try {
        await academyMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Academy work failed after a demote', { organizationId, userId, err });
    }
}

/** A member moved to the Client role leaves no held push or digest address (lib/db/notificationPrefs.ts). Best-effort: logged. */
async function forgetNotificationSettingsAfterDemote(organizationId: string, userId: number): Promise<void> {
    try {
        await notificationSettingsMemberGone(organizationId, userId);
    } catch (err) {
        log.error('forgetting notification settings failed after a demote', { organizationId, userId, err });
    }
    // v16 Events EA: and their event answers (lib/db/eventsGone.ts). Best-effort: logged.
    try {
        await eventsMemberGone(organizationId, userId);
    } catch (err) {
        log.error('removing event answers failed after a demote', { organizationId, userId, err });
    }
    // And their access asks (lib/db/accessAsks.ts). Best-effort: logged.
    try {
        await accessAsksMemberGone(organizationId, userId);
    } catch (err) {
        log.error('removing access asks failed after a demote', { organizationId, userId, err });
    }
}

/** A member moved to the Client role is gone from Alliances (lib/db/alliances/gone.ts). Best-effort: logged. */
async function closeAllianceWorkAfterDemote(organizationId: string, userId: number): Promise<void> {
    try {
        await allianceMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Alliances work failed after a demote', { organizationId, userId, err });
    }
}

/** A member moved to the Client role is gone from the Marketplace (lib/db/marketplace/gone.ts). Best-effort: logged. */
async function closeMarketplaceWorkAfterDemote(organizationId: string, userId: number): Promise<void> {
    try {
        await marketplaceMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Marketplace work failed after a demote', { organizationId, userId, err });
    }
    // And from Fleet (lib/db/fleetGone.ts), the same wires. Best-effort: logged.
    try {
        await fleetMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Fleet work failed after a demote', { organizationId, userId, err });
    }
    // And their open unit kit asks (lib/db/logisticsGone.ts), the same wires. Best-effort: logged.
    try {
        await logisticsMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Logistics work failed after a demote', { organizationId, userId, err });
    }
}

export async function bulkDemoteUsersToClient(
    targetUserIds: number[],
    organizationId: string,
    actor: Partial<User>,
): Promise<{ updated: number; total: number; skipped: number }> {
    if (!organizationId) throw new Error('bulkDemoteUsersToClient: organizationId is required');
    assertBulkSize(targetUserIds, 'bulkDemoteUsersToClient');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0 };
    }

    const systemRoles = await getSystemRoles(organizationId);
    if (!systemRoles.client) {
        throw new Error('bulkDemoteUsersToClient: no Client system role configured for this org');
    }
    const clientRoleId = systemRoles.client.id;
    const ids = await bulkMemberIdsOf(targetUserIds, organizationId, 'bulkDemoteUsersToClient');

    // Hoisted role-assignment check — tier hierarchy and permission gate
    // are constant across the batch since the target role is fixed.
    await assertCanAssignRole(actor, clientRoleId, organizationId);
    // Every member demoted must sit below the actor's own tier (the system Admin by role id excepted). One refused
    // member refuses the batch before anything is written; each write moves a member only from the role judged.
    const judged = await assertCanChangeRoleOf(actor, ids, organizationId, { toRoleId: clientRoleId });

    let updated = 0;
    let skipped = 0;

    for (const userId of ids) {
        try {
            const { data: user } = await supabase
                .from('users')
                .select('role_id')
                .eq('id', userId)
                .eq('organization_id', organizationId)
                .maybeSingle();
            if (!user) {
                log.warn('bulkDemoteUsersToClient skipping user not in org', { userId, organizationId });
                skipped++;
                continue;
            }
            if (user.role_id === clientRoleId) {
                skipped++;
                continue;
            }
            // Moved since the tier judgment: not this batch's to demote.
            if (!judged.has(userId) || (user.role_id ?? null) !== judged.get(userId)) {
                skipped++;
                continue;
            }
            const { data: moved, error } = await supabase
                .from('users')
                .update({ role_id: clientRoleId })
                .eq('id', userId)
                .eq('organization_id', organizationId)
                .eq('role_id', user.role_id)
                .select('id');
            if (error) {
                log.warn('bulkDemoteUsersToClient update failed', { userId, err: error });
                skipped++;
                continue;
            }
            // A compare-and-set that matched no row moved nobody, and is not counted as moved.
            if (((moved ?? []) as unknown[]).length === 0) {
                skipped++;
                continue;
            }
            updated++;
            // A Client holds only their own request's net, from this moment.
            signalCutOff(organizationId, userId, 'role_change');
            // Discord as the record's Role picker does: every Discord role they hold that the sync promotes a Client on (the old
            // set's, any other set's, a rank's) off, the Client set's on, under the hold (lib/discordRoleHold.ts), so the member's
            // own sync does not promote them back off Client (lib/discord.ts pushDiscordRolesForUser).
            pushDiscordRolesForUser(userId, organizationId, { oldRoleId: user.role_id, newRoleId: clientRoleId })
                .catch((err) => log.error('discord background push failed', { userId, err }));
            // Their own onboarding track ends with the demote (nobody may act on a Client's track).
            await endTracksAfterDemote(organizationId, userId, actor.id);
            await leaveCrewAfterDemote(organizationId, userId);
            await releaseWatchesOnLeaving(organizationId, userId);
            await closeAcademyWorkAfterDemote(organizationId, userId);
            await forgetNotificationSettingsAfterDemote(organizationId, userId);
            await closeAllianceWorkAfterDemote(organizationId, userId);
            await closeMarketplaceWorkAfterDemote(organizationId, userId);
            // A judge made a Client leaves the bench (lib/db/government/justice/lifecycle.ts).
            await onMemberMadeClient(organizationId, userId);
        } catch (err) {
            log.warn('bulkDemoteUsersToClient skipped user', { userId, err });
            skipped++;
        }
    }

    // Single member-count recompute for the batch. This also re-evaluates the
    // over-cap grace window — important for the Demote flow since pulling an
    // org back under cap should clear any active grace timestamp.
    if (updated > 0) {
        try { await updateOrgMemberCount(organizationId); } catch (e) { log.error('bulkDemoteUsersToClient updateOrgMemberCount failed', { err: e }); }
        // The signal only when someone moved.
        await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: updated });
    }

    return { updated, total: ids.length, skipped };
}

/**
 * Promote N selected CLIENTS to the org's Member role, respecting the tier's member cap. Users
 * beyond headroom are counted as `capExceeded` rather than silently failing or aborting the
 * batch — the UI surfaces the count to the admin so they know who got skipped.
 *
 * Promotion moves a CLIENT to Member, and nothing else — promoteUserToMember's rule, which this
 * bulk path missed: it set ANY target not already on the Member role to Member, so an Admin or a
 * Dispatcher in the selection was "promoted" DOWN — a register read before another officer moved
 * them, or a call naming staff directly. A target that is not on the system Client ROLE ID is
 * skipped, never written; the write itself is a compare-and-set on the Client role
 * (`.eq('role_id', clientRoleId)`), so a role changed between the read and the write is skipped
 * too. Without the Client role's id no target can be told to be a client, so nothing is promoted.
 *
 * Hoisted check + live cap math + single member-count recompute, mirroring
 * bulkDemoteUsersToClient.
 */
export async function bulkPromoteUsersToMember(
    targetUserIds: number[],
    organizationId: string,
    actor: Partial<User>,
): Promise<{ updated: number; total: number; skipped: number; capExceeded: number }> {
    if (!organizationId) throw new Error('bulkPromoteUsersToMember: organizationId is required');
    assertBulkSize(targetUserIds, 'bulkPromoteUsersToMember');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0, capExceeded: 0 };
    }

    const systemRoles = await getSystemRoles(organizationId);
    if (!systemRoles.member) {
        throw new Error('bulkPromoteUsersToMember: no Member system role configured for this org');
    }
    if (!systemRoles.client) {
        throw new Error('bulkPromoteUsersToMember: no Client system role configured for this org');
    }
    const memberRoleId = systemRoles.member.id;
    const clientRoleId = systemRoles.client.id;

    await assertCanAssignRole(actor, memberRoleId, organizationId);
    // A Client is promoted only by someone above the Client tier (the system Admin by role id excepted); one refused
    // member refuses the batch before anything is written. The write's CAS on the Client role stays.
    await assertCanChangeRoleOf(actor, targetUserIds, organizationId, { toRoleId: memberRoleId });

    // The cap, judged as every promote's is (promoteCapOf): the tier's limit, and a paid tier whose subscription is not usable
    // promotes nobody unless tier_override is set (each counted over capacity; the batch read only pricing_tier and skipped
    // that). Each promote is the capped promote: counted live and written under the org's member-cap lock, so the batch, a
    // hire and another batch at the same moment cannot pass the cap between them. Earlier-listed users first.
    let cap: Awaited<ReturnType<typeof promoteCapOf>>;
    try {
        cap = await promoteCapOf(organizationId);
    } catch (err) {
        if (!isMemberCapExceeded(err)) throw err;
        return { updated: 0, total: targetUserIds.length, skipped: 0, capExceeded: targetUserIds.length };
    }

    let updated = 0;
    let skipped = 0;
    let capExceeded = 0;

    for (const userId of targetUserIds) {
        try {
            // Only a client is promoted (the rpc's compare-and-set on the Client role): staff, a custom set, a member
            // already on the Member role or someone not in this org is skipped, never moved.
            const { status } = await promoteClientCapped(organizationId, userId, clientRoleId, memberRoleId, cap);
            if (status === 'promoted') {
                updated++;
                // Discord as admin:promote_user does: the Client set's mapped role off, the Member set's and their rank's on
                // (the demote took the rank's off).
                pushDiscordRolesForUser(userId, organizationId, { oldRoleId: clientRoleId, newRoleId: memberRoleId })
                    .catch((err) => log.error('discord background push failed', { userId, err }));
            } else skipped++;
        } catch (err) {
            if (isMemberCapExceeded(err)) { capExceeded++; continue; }
            log.warn('bulkPromoteUsersToMember skipped user', { userId, err });
            skipped++;
        }
    }

    if (updated > 0) {
        try { await updateOrgMemberCount(organizationId); } catch (e) { log.error('bulkPromoteUsersToMember updateOrgMemberCount failed', { err: e }); }
    }
    await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: updated });

    return { updated, total: targetUserIds.length, skipped, capExceeded };
}

/** admin:bulk_set_role's refusals, in words: the whole batch, before anything is written. */
export const BULK_SET_ROLE_TO_CLIENT_WORDS = 'To make members clients, use Demote to client.';
export const BULK_SET_ROLE_FROM_CLIENT_WORDS = 'Some of them are clients. Clients become members through Promote to member.';
/** A member on no set at all is no client, and is told apart from one. */
export const BULK_SET_ROLE_NO_SET_WORDS = 'Some of them have no permission set yet. Give each of them one from their own record.';

/**
 * A bulk role act's member ids, judged before anything else: each a whole number naming a member of this org, or the ONE
 * 404 for the batch (`assertIdsInOrg`: another org's id, an id that names nobody and a value that is no id are answered
 * alike); a repeated id counted once. The writers persist and count this array, never the caller's.
 */
async function bulkMemberIdsOf(targetUserIds: readonly unknown[], organizationId: string, fn: string): Promise<number[]> {
    return assertIdsInOrg('users', [...targetUserIds], organizationId, { fn, message: RECORD_GONE_WORDS, field: 'targetUserId' });
}

/**
 * Move many members to another MEMBER permission set at once (admin:bulk_set_role, on admin:user:update_role). Member sets only: onto the
 * system Client ROLE ID is the demote (bulkDemoteUsersToClient) and off it the promote (bulkPromoteUsersToMember), which keep the member cap
 * and the demote's clean-up; the Client set given is refused (400), and a target on it or on no set at all is refused (409, each in its own
 * words), the whole batch either way. At most BULK_ACTION_MAX a call; the ids judged first (bulkMemberIdsOf: the ONE 404 for a non-id or
 * another org's, a repeat counted once). assertCanAssignRole judges the set given (the permission, the set in the org or the ONE 404, the Admin
 * set by its holder only, never above the actor's tier); assertCanChangeRoleOf every member it is taken from (in the org, neither departed nor
 * deleted, below the actor's tier): one refused member refuses the batch before anything is written. Each write is a compare-and-set on the set
 * judged, so a member moved meanwhile is skipped, never moved twice; each member moved is cut (their nets are judged again), its Discord role
 * mapping is pushed (as the record's Role picker does, so the member's own sync does not move them back), access asks the move answered settle
 * once, and the batch sends one count-only user_update when someone moved. A move between member sets changes no member count. With `check`
 * every judgment runs and nothing is written, signalled or audited (updated 0): the roster's dialog checks every send before the first write,
 * so a refusal of a later send never leaves the earlier ones moved.
 */
export async function bulkSetUsersRole(
    targetUserIds: number[],
    roleId: number,
    organizationId: string,
    actor: Partial<User>,
    opts: { check?: boolean } = {},
): Promise<{ updated: number; total: number; skipped: number; checked?: true }> {
    if (!organizationId) throw new Error('bulkSetUsersRole: organizationId is required');
    assertBulkSize(targetUserIds, 'bulkSetUsersRole');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0 };
    }
    if (typeof roleId !== 'number' || !Number.isSafeInteger(roleId) || roleId <= 0) throw new Error('bulkSetUsersRole: a role id is required');
    const ids = await bulkMemberIdsOf(targetUserIds, organizationId, 'bulkSetUsersRole');

    const fields = { organizationId, actorUserId: actor?.id ?? null };
    const clientRoleId = (await getSystemRoles(organizationId)).client?.id;
    // Without the Client role's id no member can be told from a client: nothing moves.
    if (typeof clientRoleId !== 'number') throw clientRoleUnplacedDenial(fields);
    if (roleId === clientRoleId) {
        throw new RenderableDenial(BULK_SET_ROLE_TO_CLIENT_WORDS, {
            auditEvent: 'authz.role_change.refused', outcome: 'refused', clientCode: 'SET_ROLE_CLIENT', httpStatus: 400, fields,
        });
    }

    await assertCanAssignRole(actor, roleId, organizationId);
    // Targets already on the set are not judged and move nowhere.
    const judged = await assertCanChangeRoleOf(actor, ids, organizationId, { toRoleId: roleId });
    const clients = [...judged.entries()].filter(([, from]) => from === clientRoleId).map(([id]) => id);
    if (clients.length > 0) {
        throw new RenderableDenial(BULK_SET_ROLE_FROM_CLIENT_WORDS, {
            auditEvent: 'authz.role_change.refused', outcome: 'refused', clientCode: 'SET_ROLE_FROM_CLIENT', httpStatus: 409,
            fields: { ...fields, targetUserIds: clients },
        });
    }
    // A member on no set at all is refused in words of its own: not a client, and not a set to move them from.
    const noSet = [...judged.entries()].filter(([, from]) => from === null).map(([id]) => id);
    if (noSet.length > 0) {
        throw new RenderableDenial(BULK_SET_ROLE_NO_SET_WORDS, {
            auditEvent: 'authz.role_change.refused', outcome: 'refused', clientCode: 'SET_ROLE_NO_SET', httpStatus: 409,
            fields: { ...fields, targetUserIds: noSet },
        });
    }
    // Judged and passed: a check writes nothing (its updated 0 files no audit line).
    if (opts.check === true) return { updated: 0, total: ids.length, skipped: 0, checked: true };

    let updated = 0;
    for (const [userId, fromRoleId] of judged) {
        try {
            const { data: moved, error } = await supabase
                .from('users')
                .update({ role_id: roleId })
                .eq('id', userId)
                .eq('organization_id', organizationId)
                // Moved since the judgment: not this batch's to move.
                .eq('role_id', fromRoleId as number)
                .select('id');
            if (error) {
                log.warn('bulkSetUsersRole update failed', { organizationId, userId, code: error.code });
                continue;
            }
            if (((moved ?? []) as unknown[]).length === 0) continue;
            updated++;
            // Another set can take a net away, at once.
            signalCutOff(organizationId, userId, 'role_change');
            // Discord: the old set's mapped role off, the new one's on, as updateUser does; else the member's own sync, which
            // never lowers, would move them back onto a higher mapped set.
            pushDiscordRolesForUser(userId, organizationId, { oldRoleId: fromRoleId, newRoleId: roleId })
                .catch((err) => log.error('discord background push failed', { userId, err }));
        } catch (err) {
            log.warn('bulkSetUsersRole skipped user', { organizationId, userId, err });
        }
    }

    // An ask the move answered closes now (the access_asks clock is the guarantee). The signal only when someone
    // moved (a send that moved nobody has nothing for any tab to read again).
    if (updated > 0) {
        await settleAccessAsksAfterChange(organizationId);
        await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: updated });
    }

    return { updated, total: ids.length, skipped: ids.length - updated };
}

/**
 * Set the is_affiliate or is_vip flag to a fixed value on a batch of users.
 * Replaces the per-user toggle for bulk: an explicit setter avoids the
 * "mixed-state selection produces inconsistent outcomes" footgun.
 *
 * Per-user guards: BOLA via org-scoped predicate; Client-tier-only (matches
 * the single-user toggle's behaviour); skip no-op writes (already at value).
 */
async function bulkSetUsersClientFlag(
    targetUserIds: number[],
    flag: 'is_affiliate' | 'is_vip',
    value: boolean,
    organizationId: string,
): Promise<{ updated: number; total: number; skipped: number }> {
    if (!organizationId) throw new Error('bulkSetUsersClientFlag: organizationId is required');
    assertBulkSize(targetUserIds, 'bulkSetUsersClientFlag');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0 };
    }

    const systemRoles = await getSystemRoles(organizationId);
    const clientRoleId = systemRoles.client?.id;
    if (!clientRoleId) {
        throw new Error('bulkSetUsersClientFlag: no Client system role configured for this org');
    }

    let updated = 0;
    let skipped = 0;

    for (const userId of targetUserIds) {
        try {
            const { data: user } = await supabase
                .from('users')
                .select(`role_id, ${flag}`)
                .eq('id', userId)
                .eq('organization_id', organizationId)
                .maybeSingle();
            if (!user) { skipped++; continue; }
            const userRow = user as { role_id: number | null; is_affiliate?: boolean | null; is_vip?: boolean | null };
            if (userRow.role_id !== clientRoleId) { skipped++; continue; }   // Client-only guard
            if (userRow[flag] === value) { skipped++; continue; }              // no-op
            const { error } = await supabase
                .from('users')
                .update({ [flag]: value })
                .eq('id', userId)
                .eq('organization_id', organizationId);
            if (error) { skipped++; continue; }
            updated++;
        } catch (err) {
            log.warn('bulkSetUsersClientFlag skipped user', { userId, err });
            skipped++;
        }
    }

    await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: updated });
    return { updated, total: targetUserIds.length, skipped };
}

export async function bulkSetUsersAffiliate(targetUserIds: number[], value: boolean, organizationId: string) {
    return bulkSetUsersClientFlag(targetUserIds, 'is_affiliate', value, organizationId);
}

export async function bulkSetUsersVip(targetUserIds: number[], value: boolean, organizationId: string) {
    return bulkSetUsersClientFlag(targetUserIds, 'is_vip', value, organizationId);
}

/**
 * Internal helper for assign-unit/rank/position bulk actions. Validates
 * the assigned id belongs to the org once at the top, then loops a
 * direct UPDATE per user. Skips updateOrgMemberCount — these don't
 * change tier — so a 100-user batch is just one validation query and
 * 100 small writes.
 *
 * Every member it actually moved gets a line on their record, attributed to `actorUserId` (the
 * dispatcher-forced caller) with source 'bulk'. The lines are handed over AFTER the loop,
 * together, once every write has landed. Without an actor id nothing is recorded (the table
 * requires one) and the gap is logged.
 */
async function bulkAssignUsersScalar(
    targetUserIds: number[],
    column: 'unit_id' | 'rank_id',
    valueId: number | null,
    validateTable: 'units' | 'ranks' | null,
    organizationId: string,
    fnName: string,
    actorUserId?: number,
    /** Run after the batch's history with the members it moved and what each held before (best-effort work that follows). */
    afterMoved?: (moved: ReadonlyArray<{ userId: number; oldVal: number | null }>) => Promise<void>,
    /** 066, ranks only: the reason each rank line carries. Without one, a member holding another rank is not moved. */
    rankReason?: string,
    /**
     * The set each member was judged on (bulkAssignUsersRank). A member not judged, or whose set changed since, is not
     * moved: the write is a compare-and-set on the set judged.
     */
    judgedRoleOf?: ReadonlyMap<number, number | null>,
): Promise<{ updated: number; total: number; skipped: number }> {
    if (!organizationId) throw new Error(`${fnName}: organizationId is required`);
    assertBulkSize(targetUserIds, fnName);
    assertBulkValueId(valueId);
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
        return { updated: 0, total: 0, skipped: 0 };
    }

    // Validate the assigned id belongs to this org (or is null = clear).
    // Read scoped to the org: a row of another org, of no org or of none at all is a miss, denied.
    if (valueId != null && validateTable) {
        const { data: ref, error: refError } = await supabase
            .from(validateTable)
            .select('id')
            .eq('id', valueId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (refError) throw new Error(`${fnName}: the ${validateTable} reference could not be checked`);
        if (!ref) throw recordGoneDenial(organizationId, { fn: fnName, column, targetId: auditId(valueId) });
    }

    let updated = 0;
    let skipped = 0;
    /** The members actually moved, with the value each one held before. */
    const moved: Array<{ userId: number; oldVal: number | null }> = [];

    for (const userId of targetUserIds) {
        try {
            const { data: user } = await supabase
                .from('users')
                .select(column)
                .eq('id', userId)
                .eq('organization_id', organizationId)
                .maybeSingle();
            if (!user) { skipped++; continue; }
            const oldVal = (user as Record<typeof column, number | null>)[column];
            if (oldVal === valueId) { skipped++; continue; }    // no-op
            // 066: from one rank to another says why. bulkAssignUsersRank refuses in words first; this holds the rule for a
            // member who took a rank since it read them.
            if (column === 'rank_id' && rankReason === undefined && valueId !== null && oldVal != null) { skipped++; continue; }
            // A member the rank was not judged for (no set read for them) is not moved.
            if (judgedRoleOf && !judgedRoleOf.has(userId)) { skipped++; continue; }
            let write = supabase
                .from('users')
                .update({ [column]: valueId })
                .eq('id', userId)
                .eq('organization_id', organizationId);
            if (judgedRoleOf) {
                const judged = judgedRoleOf.get(userId) ?? null;
                write = judged === null ? write.is('role_id', null) : write.eq('role_id', judged);
            }
            if (judgedRoleOf) {
                const { data: wrote, error } = await write.select('id');
                if (error || (wrote ?? []).length === 0) { skipped++; continue; }
            } else {
                const { error } = await write;
                if (error) { skipped++; continue; }
            }
            moved.push({ userId, oldVal: oldVal ?? null });
            updated++;
        } catch (err) {
            log.warn('bulkAssignUsersScalar skipped user', { fnName, userId, err });
            skipped++;
        }
    }

    if (moved.length > 0) await recordBulkMoves(organizationId, column, valueId, moved, actorUserId, fnName, rankReason);
    if (moved.length > 0 && afterMoved) await afterMoved(moved);
    // Each member moved out of a unit loses its net, at once, and keeps every other.
    if (column === 'unit_id') signalCutOff(organizationId, moved.map((m) => m.userId), 'unit_move');

    await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: updated });
    return { updated, total: targetUserIds.length, skipped };
}

/** A bulk unit or rank sent as anything but a whole id (or none, to clear). */
export const BULK_VALUE_ID_WORDS = 'Choose one from the list.';

/**
 * The unit or rank a bulk move sets is a whole positive id or null, refused in words before anything is read. The database
 * coerces a numeric string to the id, so a string would be written as the rank while every judgment keyed on a number (the
 * rank's set) passed it by.
 */
function assertBulkValueId(valueId: unknown): asserts valueId is number | null {
    if (valueId === null) return;
    if (typeof valueId !== 'number' || !Number.isSafeInteger(valueId) || valueId <= 0) throw new BadRequest(BULK_VALUE_ID_WORDS);
}

/** bulkAssignUsersScalar's history: one line per member moved, labels read once for the batch. */
async function recordBulkMoves(
    organizationId: string,
    column: 'unit_id' | 'rank_id',
    valueId: number | null,
    moved: ReadonlyArray<{ userId: number; oldVal: number | null }>,
    actorUserId: number | undefined,
    fnName: string,
    rankReason?: string,
): Promise<void> {
    if (typeof actorUserId !== 'number' || !Number.isSafeInteger(actorUserId) || actorUserId <= 0) {
        log.warn('bulk change not on the record — no actor id', { fnName, organizationId, moved: moved.length });
        return;
    }
    const table: LabelTable = column === 'unit_id' ? 'units' : 'ranks';
    const names = await namesInOrg(table, [valueId, ...moved.map((m) => m.oldVal)], organizationId);
    const toLabel = labelOf(names, valueId);
    const changes: PersonnelChange[] = moved.map(({ userId, oldVal }) => {
        // The ids ride too: "no change" is judged on them (two ranks may share a name; a failed name read).
        const base = { organizationId, userId, actorUserId, source: 'bulk' as const, fromLabel: labelOf(names, oldVal), toLabel, fromId: oldVal, toId: valueId };
        if (column === 'unit_id') return { ...base, kind: 'unit', unitMove: { fromUnitId: oldVal, toUnitId: valueId } };
        return { ...base, kind: 'rank', ...(rankReason !== undefined ? { reason: rankReason } : {}) };
    });
    await recordOnFile(changes);
}

// `actorUserId` is the dispatcher-forced caller: it attributes the record lines. Optional in the
// signature only so a caller that has not threaded it yet still type-checks; without it the move
// happens and no line is written (logged).
export async function bulkAssignUsersUnit(targetUserIds: number[], unitId: number | null, organizationId: string, actorUserId?: number) {
    return bulkAssignUsersScalar(targetUserIds, 'unit_id', unitId, 'units', organizationId, 'bulkAssignUsersUnit', actorUserId);
}

/** bulkAssignUsersRank's refusal of a value that is no member id. */
export const BULK_MEMBER_IDS_WORDS = 'Choose the members again.';
/** bulkAssignUsersRank's refusal when the members' ranks could not be read (nothing is moved). */
export const BULK_RANKS_UNREADABLE_WORDS = "Couldn't load the members' ranks. Try again.";

export async function bulkAssignUsersRank(memberIds: readonly unknown[], rankId: number | null, organizationId: string, actorUserId?: number, rankReason?: unknown, opts: { refuseOwn?: boolean } = {}) {
    if (!organizationId) throw new Error('bulkAssignUsersRank: organizationId is required');
    // The ids are numbers before anything is judged on them: Postgres reads "0_57" as 57, which no compare here would.
    if (memberIds !== undefined && memberIds !== null && !Array.isArray(memberIds)) throw new BadRequest(BULK_MEMBER_IDS_WORDS);
    const targetUserIds = (memberIds ?? []).map((raw) => {
        const id = typeof raw === 'string' && /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : raw;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new BadRequest(BULK_MEMBER_IDS_WORDS);
        return id;
    });
    // 066, as updateUser: a batch that moves any member from one rank to another says why, refused in words before anything
    // is written (judged on the members as read, in the org). A first rank or a rank cleared may carry one; a reason past the
    // bound is always refused. Each rank line the batch writes carries it.
    const r = rankReasonOf(rankReason);
    let reason: string | undefined;
    if (r.ok) reason = r.reason;
    else if (r.why === 'long') throw new BadRequest(RANK_REASON_LONG_WORDS);
    /** The set each member was judged on, keyed by member; the write is a compare-and-set on it. */
    let judgedRoleOf: Map<number, number | null> | undefined;
    // The rank is a whole id or null before any judgment, so no shape of it reaches the write unjudged.
    assertBulkValueId(rankId);
    // lib/ownRecord.ts, as updateUser: a batch that would move the actor's own rank is refused whole, a rank cleared included.
    if (opts.refuseOwn && actorUserId !== undefined && targetUserIds.includes(actorUserId)) {
        const { data: own, error: ownError } = await supabase.from('users').select('rank_id')
            .eq('id', actorUserId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: ownError, message: BULK_RANKS_UNREADABLE_WORDS });
        if (((own as { rank_id: number | null } | null)?.rank_id ?? null) !== rankId) {
            throw ownRecordDenial(OWN_RECORD_WORDS.rank, 'OWN_RANK', organizationId, actorUserId);
        }
    }
    if (rankId !== null && targetUserIds.length > 0) {
        assertBulkSize(targetUserIds, 'bulkAssignUsersRank');
        const { data: held, error: heldError } = await supabase.from('users').select('id, rank_id, role_id')
            .eq('organization_id', organizationId).in('id', targetUserIds).limit(BULK_ACTION_MAX);
        handleSupabaseError({ error: heldError, message: BULK_RANKS_UNREADABLE_WORDS });
        const rows = (held ?? []) as Array<{ id: number; rank_id: number | null; role_id: number | null }>;
        if (!r.ok && rows.some((u) => u.rank_id != null && u.rank_id !== rankId)) {
            throw new BadRequest(RANK_REASON_MISSING_WORDS);
        }
        // A rank whose Discord role hands out a set is judged as that role move, for every member the batch would move,
        // before anything is written. One refusal refuses the batch (as the demote does). A later push (a Client promoted to
        // Member re-adds the rank's Discord roles) and the member's own sync would otherwise carry the set a rank-only editor
        // could not give. Judged once per set the members hold (the judgment reads only that and the actor); with no actor id
        // a rank that hands out a set is refused there.
        judgedRoleOf = new Map();
        const judgedSets = new Set<number | null>();
        for (const u of rows) {
            if (u.rank_id === rankId) continue;
            const roleId = u.role_id ?? null;
            judgedRoleOf.set(u.id, roleId);
            if (judgedSets.has(roleId)) continue;
            judgedSets.add(roleId);
            await assertRankEditMovesNoRole({ id: actorUserId }, u.id, rankId, roleId, organizationId);
        }
    }
    // As the single rank writer (admin:update_user), a bulk rank change answers each moved member's open demotion, or
    // rank owed back, to that rank. Best-effort and logged inside: the move already happened.
    const answerOwed = typeof rankId === 'number' && typeof actorUserId === 'number'
        ? async (moved: ReadonlyArray<{ userId: number; oldVal: number | null }>) => {
            const { answerMatchingSanctions } = await import('./sanctions.js');
            for (const { userId: targetUserId, oldVal } of moved) {
                // The rank each held before is kept on the demotion answered (an undo owes it back by name).
                await answerMatchingSanctions(organizationId, actorUserId, { kind: 'rank_demotion', targetUserId, toRankId: rankId, fromRankId: oldVal });
                await answerMatchingSanctions(organizationId, actorUserId, { kind: 'rank_restore', targetUserId, toRankId: rankId });
            }
        }
        : undefined;
    return bulkAssignUsersScalar(targetUserIds, 'rank_id', rankId, 'ranks', organizationId, 'bulkAssignUsersRank', actorUserId, answerOwed, reason, judgedRoleOf);
}

/** bulk_assign_position's refusal of a missing position (it adds one; it never clears). */
export const BULK_POSITION_REQUIRED_WORDS = 'Choose a position.';

/**
 * Each selected member takes up `positionId` (a holding opened, with who assigned it and the name now); every other
 * position they hold stays. A member already holding it, or not in the org, is skipped. One record line per member who
 * took it up, attributed to `actorUserId` with source 'bulk'.
 */
export async function bulkAssignUsersPosition(targetUserIds: number[], positionId: number | null, organizationId: string, actorUserId?: number) {
    if (!organizationId) throw new Error('bulkAssignUsersPosition: organizationId is required');
    assertBulkSize(targetUserIds, 'bulkAssignUsersPosition');
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) return { updated: 0, total: 0, skipped: 0 };
    if (typeof positionId !== 'number' || !Number.isSafeInteger(positionId) || positionId <= 0) throw new Error(BULK_POSITION_REQUIRED_WORDS);
    const actor = typeof actorUserId === 'number' && Number.isSafeInteger(actorUserId) && actorUserId > 0 ? actorUserId : null;
    const { opened, label } = await takeUpPositionMany(organizationId, targetUserIds, positionId, { actorUserId: actor });
    if (opened.length > 0) {
        if (actor === null) {
            log.warn('bulk change not on the record — no actor id', { fnName: 'bulkAssignUsersPosition', organizationId, moved: opened.length });
        } else {
            await recordOnFile(opened.map((userId) => ({
                organizationId, userId, actorUserId: actor, source: 'bulk' as const, kind: 'position' as const,
                fromLabel: null, toLabel: recordLabel(label), fromId: null, toId: positionId,
            })));
        }
    }
    await broadcastToOrg(organizationId, 'user_update', { bulk: true, count: opened.length });
    return { updated: opened.length, total: targetUserIds.length, skipped: targetUserIds.length - opened.length };
}

/**
 * A member's clearance changes, newest first, org-scoped (fail closed). A failed read throws — never
 * an empty history.
 */
export async function getClearanceHistory(userId: number, organizationId?: string): Promise<ClearanceHistoryEntry[]> {
    if (!organizationId) throw new Error('getClearanceHistory: organizationId is required');
    const { data, error } = await supabase.from('clearance_history')
        .select('id, user_id, admin_id, old_level_id, new_level_id, changes_description, created_at, admin:users!clearance_history_admin_id_fkey(name), oldLevel:security_clearances!clearance_history_old_level_id_fkey(name), newLevel:security_clearances!clearance_history_new_level_id_fkey(name)')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(HISTORY_LIST_LIMIT); // Cap the append-only history scan.
    handleSupabaseError({ error, message: 'Failed to load clearance history' });

    type NameEmbed = { name?: string | null } | { name?: string | null }[] | null | undefined;
    type ClearanceHistoryRow = Tables<'clearance_history'> & {
        admin?: NameEmbed;
        oldLevel?: NameEmbed;
        newLevel?: NameEmbed;
    };
    const embedName = (e: NameEmbed): string | undefined =>
        (Array.isArray(e) ? e[0]?.name : e?.name) ?? undefined;
    return ((data || []) as unknown as ClearanceHistoryRow[]).map((entry) => ({
        id: entry.id,
        userId: entry.user_id as number,
        adminId: entry.admin_id as number,
        adminName: embedName(entry.admin) || 'Unknown',
        oldLevelId: entry.old_level_id ?? undefined,
        newLevelId: entry.new_level_id ?? undefined,
        oldLevelName: embedName(entry.oldLevel),
        newLevelName: embedName(entry.newLevel),
        changesDescription: entry.changes_description as string,
        createdAt: entry.created_at
    }));
}

/** How many times a deletion re-reads the org's top number after a concurrent deletion took the next one. */
const FORMER_NO_ATTEMPTS = 5;
const isPositiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/**
 * The member's `former_member_no`: the one they carry (assigned ONCE: a returner deleted again keeps it, so the label is
 * stable), else the org's next, max + 1. Never users.id. Two deletions racing for one number meet 028's partial UNIQUE
 * (organization_id, former_member_no): the loser's 23505 re-reads the top and takes the next. The write is guarded on
 * `former_member_no IS NULL`, so a number is never replaced; if a concurrent deletion of the same member numbered them
 * first, theirs stands. Strict: a failed read or write throws.
 */
async function assignFormerMemberNo(organizationId: string, userId: number, held: unknown): Promise<number> {
    if (isPositiveInt(held)) return held;
    for (let attempt = 0; attempt < FORMER_NO_ATTEMPTS; attempt++) {
        const { data: top, error: topError } = await supabase.from('users')
            .select('former_member_no')
            .eq('organization_id', organizationId)
            .gt('former_member_no', 0)
            .order('former_member_no', { ascending: false })
            .limit(1)
            .maybeSingle();
        handleSupabaseError({ error: topError, message: 'Failed to delete user' });
        const topNo = (top as { former_member_no?: number | null } | null)?.former_member_no;
        const next = (isPositiveInt(topNo) ? topNo : 0) + 1;
        const { data: set, error } = await supabase.from('users')
            .update({ former_member_no: next })
            .eq('id', userId)
            .eq('organization_id', organizationId)
            .is('former_member_no', null)
            .select('former_member_no');
        if ((error as { code?: string } | null)?.code === '23505') continue;
        handleSupabaseError({ error, message: 'Failed to delete user' });
        if (((set ?? []) as unknown[]).length === 1) return next;
        const { data: mine, error: mineError } = await supabase.from('users')
            .select('former_member_no')
            .eq('id', userId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: mineError, message: 'Failed to delete user' });
        const theirs = (mine as { former_member_no?: number | null } | null)?.former_member_no;
        if (isPositiveInt(theirs)) return theirs;
        throw new Error('Failed to delete user');
    }
    throw new Error("Couldn't finish deleting the account. Try again.");
}

/**
 * The member's applications (the case files they are the applicant on, linked by account or filed under their Discord
 * id) lose the name, handle and Discord id they were filed with; the applicant reads as the label. In the org only.
 * Strict.
 */
async function anonymiseApplicationsOf(organizationId: string, userId: number, discordId: unknown, label: string): Promise<void> {
    const words = { applicant_name: label, rsi_handle: '', applicant_discord_id: '' };
    const { error } = await supabase.from('hr_applications').update(words)
        .eq('organization_id', organizationId)
        .eq('linked_user_id', userId);
    handleSupabaseError({ error, message: 'Failed to delete user' });
    // A Discord id is digits only (lib/db/bans.ts's rule), so nothing else can ride into the filter.
    if (typeof discordId === 'string' && /^\d{5,25}$/.test(discordId)) {
        const { error: byIdError } = await supabase.from('hr_applications').update(words)
            .eq('organization_id', organizationId)
            .eq('applicant_discord_id', discordId);
        handleSupabaseError({ error: byIdError, message: 'Failed to delete user' });
    }
}

/** Every ban on the member (by account or identity) records the deletion's date; the ban stands on the identity. */
async function stampBansSubjectDeleted(organizationId: string, userId: number, discordId: unknown, atIso: string): Promise<void> {
    const q = supabase.from('organization_bans').update({ subject_deleted_at: atIso }).eq('organization_id', organizationId);
    const { error } = typeof discordId === 'string' && /^\d{5,25}$/.test(discordId)
        ? await q.or(`user_id.eq.${userId},discord_id.eq.${discordId}`)
        : await q.eq('user_id', userId);
    handleSupabaseError({ error, message: 'Failed to record the deletion on a ban' });
}

export async function deleteUser(userId: number, organizationId?: string) {
    // BOLA guard: target must be in caller's org.
    if (!organizationId) throw new Error('deleteUser: organizationId is required');

    // Verify target is in caller's org and fetch for member count update
    const { data: userData } = await supabase.from('users').select('organization_id, discord_id, former_member_no').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    if (!userData) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId },
        });
    }
    const orgId = userData.organization_id;
    const discordId = (userData as { discord_id?: string | null }).discord_id ?? null;

    // The member's self-authored profile goes with the account — callsign, intro, usual week and
    // its switches — so the callsign is free again and a returning member's profile starts empty.
    // FIRST and fatal: the leave copy says the profile is removed, so a failure here stops the
    // removal rather than leaving the words behind.
    await deleteProfile(organizationId, userId);

    // The org's number for them, then their applications anonymised under the label. Both fatal and BEFORE the account
    // is deleted (and its session revoked), so a failure stops the removal and a retry finishes it.
    const formerNo = await assignFormerMemberNo(organizationId, userId, (userData as { former_member_no?: unknown }).former_member_no);
    const label = formerMemberLabel(organizationId, { id: userId, organizationId, formerMemberNo: formerNo });
    await anonymiseApplicationsOf(organizationId, userId, discordId, label);

    // Their notification settings go with the account, the choices too (users are soft-deleted, so 040's cascade never
    // fires): held pushes, the digest row and its address, the preferences row, and every device's push subscription
    // (all of them, the bans' dropPushSubscriptions: keyed on the member id alone, the table holds no org, and this
    // member was found in its org above). Fatal and BEFORE the row is marked, so no address outlives the account; a
    // retry finishes it.
    try {
        await notificationSettingsMemberGone(organizationId, userId, { withPreferences: true });
        await dropPushSubscriptions(userId);
    } catch (err) {
        log.error('forgetting notification settings failed; the account was not deleted', { organizationId, userId, err });
        throw new Error('Their notification settings could not be removed, so the account was not deleted. Try again.', { cause: err });
    }

    // Anonymise the display identity. What is KEPT is the row and its discord_id: the Discord id is the relink key (a
    // returning member's sign-in reactivates this same row, so their records and reputation reattach) and bans key on it
    // (lib/db/bans.ts reads no handle). The name becomes the org's stable label, "Former member N", so every embed of it
    // reads that. display_name is cleared too: toUser prefers it over `name`, so without this every historical embed kept
    // showing the departed member's chosen name. The RSI handle goes as well: a member who comes back adds their handle
    // again. `rsi_handle` is NOT NULL, so it is emptied, not nulled; a handle change in flight (the pending handle and its
    // code) goes with it: DELETED_ACCOUNT_CLEARS, the set the uplift step personnel.deleted_handles cleared for accounts
    // deleted before v16. The handle lookups (ad-hoc requests, HR applications, dossiers) skip deleted rows, so a handle
    // never links new work either. Their own time zone and date format go too: both nullable with no default, so none (a
    // returning member reads in their browser's own zone and the app's format until they choose again). The unit ends here
    // as a departure's does. tokens_valid_from is stamped so the removed user's still-valid stateless session token (7-day
    // life) is rejected immediately — getUserById does NOT filter deleted_at, so without this a removed/banned member would
    // retain full authenticated access until their token expired.
    const deletedAt = new Date().toISOString();
    const { error } = await supabase.from('users').update({
        deleted_at: deletedAt,
        tokens_valid_from: deletedAt,
        name: label,
        ...DELETED_ACCOUNT_CLEARS,
        timezone: null,
        date_format: null,
        avatar_url: 'https://cdn.discordapp.com/embed/avatars/0.png',
        unit_id: null,
        voice_channel_name: null,
        is_duty: false
    }).eq('id', userId).eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete user' });
    noteSessionsEnded(userId, deletedAt);

    // Their staff notes' link rows stay with the notes on the kept row, so a returning member's links read and save whole
    // (cleared, every token would read withheld and the next save would drop it). Linked from reads no removed member's
    // note (deleted_at).

    // Every watch they hold that has not ended is opened, each within 7 days owed (never throws).
    await releaseWatchesOnLeaving(organizationId, userId);

    // A removed member holds no shift; the live row (if any) is closed as 'off'; the
    // system's decision, not the clock's. Best-effort like the offers below: the row is
    // already gone from the roster, and the reading excludes deleted members regardless
    // (lib/db/duty.ts), so a failure here is a stale row, not a live ghost.
    try {
        await endShift({ organizationId, userId });
    } catch (err) {
        log.error('closing duty shift failed after user deletion', { organizationId, userId, err });
    }
    // A removed member leads and crews no open request: a returning sign-in lands on the Client role (reactivateUser), and a
    // Client still on a crew would read that request as its responder. Best-effort like its siblings.
    try {
        const { leaveRequestCrewsOnDemote } = await import('./requests.js');
        await leaveRequestCrewsOnDemote(organizationId, userId);
    } catch (err) {
        log.error('leaving request crews failed after user deletion', { organizationId, userId, code: (err as { code?: unknown } | null)?.code });
    }

    // A member who has left holds no office: their open seats end with the GENERIC reason 'org_left'.
    // Without this a deleted member kept filling the seat under their deleted name, and a reactivated
    // one got the office back silently. Best-effort like its siblings: the removal itself must still
    // succeed. Nothing catches a miss later: the 16.0 uplift step (government.vacate_departed) ran
    // once for members who left BEFORE v16, so a seat this fails to end stays held until an admin
    // removes the holder.
    try {
        await vacateAllPositions(userId, organizationId, 'org_left');
    } catch (err) {
        log.error('vacating government positions failed after user deletion', { organizationId, userId, err });
    }
    // No seat left that votes on bills, so no bill vote owed (never throws: a reactivated member must not come back to
    // a vote they can no longer cast).
    await releaseBillVotesOf(organizationId, [userId]);
    // Their open court cases end "Ended: the member left" and the benches they sat on redraw (never throws).
    await onMemberGone(organizationId, userId);

    // The rest of what a departure ends, each through its own site and best-effort like its siblings: the member's
    // positions (open holdings closed as history rows, never deleted), their voice leases, and for every open
    // onboarding track they sponsor an owed "Assign a sponsor".
    try {
        await closeAllHoldingsOf(organizationId, userId, LEFT_END_REASON);
    } catch (err) {
        log.error('closing position holdings failed after user deletion', { organizationId, userId, err });
    }
    // Off every net at once, out of LiveKit's rooms too (never awaited, never throws).
    signalCutOff(organizationId, userId, 'removed');
    try {
        await sponsorLeftHook(organizationId, userId, { by: 'system', reason: 'member_deleted' });
    } catch (err) {
        log.error('raising sponsor-needed failed after user deletion', { organizationId, userId, err });
    }
    // Their open cases go back to nobody (the unclaimed band), as a departure's do.
    try {
        await releaseCasesOf(organizationId, userId);
    } catch (err) {
        log.error('releasing open cases failed after user deletion', { organizationId, userId, err });
    }
    // Any ban on them records the deletion (the console reads that the subject deleted their account, and when).
    try {
        await stampBansSubjectDeleted(organizationId, userId, discordId, deletedAt);
    } catch (err) {
        log.error('recording the deletion on a ban failed', { organizationId, userId, err });
    }

    // A departure owed for them (Part ways without the permission) is answered: nobody can record it now.
    // Best-effort like its siblings.
    try {
        await resolveOwedDeparture(organizationId, userId, { by: 'system', reason: 'member_deleted' });
    } catch (err) {
        log.error('resolving an owed departure failed after user deletion', { organizationId, userId, err });
    }
    // Their owed clearance review and owed grant are answered: nobody reviews or writes a deleted account's clearance.
    try {
        await resolveClearanceOwedWork(organizationId, userId, { by: 'system', reason: 'member_deleted' });
    } catch (err) {
        log.error('resolving owed clearance work failed after user deletion', { organizationId, userId, err });
    }
    // The sanctions owed about them are withdrawn (the target left), their notices closed.
    try {
        await withdrawOwedSanctionsOf(organizationId, userId, { by: 'system', reason: 'member_deleted' });
    } catch (err) {
        log.error('withdrawing owed sanctions failed after user deletion', { organizationId, userId, err });
    }
    // Their active enrolments are withdrawn, their asks closed, every Academy row owed about them resolved.
    try {
        await academyMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Academy work failed after user deletion', { organizationId, userId, err });
    }
    // v16 Events EA: their event answers go (lib/db/eventsGone.ts). Best-effort: the reads never count a member gone.
    try {
        await eventsMemberGone(organizationId, userId);
    } catch (err) {
        log.error('removing event answers failed after user deletion', { organizationId, userId, err });
    }
    // Their access asks go, the reasons and words with them (lib/db/accessAsks.ts). Best-effort: logged.
    try {
        await accessAsksMemberGone(organizationId, userId);
    } catch (err) {
        log.error('removing access asks failed after user deletion', { organizationId, userId, err });
    }
    // Their conversation claims released (each claimed message owed again), their Alliances rows resolved.
    try {
        await allianceMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Alliances work failed after user deletion', { organizationId, userId, err });
    }
    // Legal review: the name stored on every message they sent to an ally becomes the label, our copy and the partner's copy
    // of the same message, found by the sender's ids (lib/db/alliances/gone.ts). Best-effort like its siblings. An operation
    // alert's stored sender name is NOT replaced: the row holds no sender id, and a name is no key.
    try {
        await relabelDeletedSenderMessages(organizationId, userId, label);
    } catch (err) {
        log.error('relabelling messages to allies failed after user deletion', { organizationId, userId, err });
    }
    // Their listings closed, their open offers withdrawn, every Marketplace row owed about them resolved.
    try {
        await marketplaceMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Marketplace work failed after user deletion', { organizationId, userId, err });
    }
    // The owners of hulls they hold on loan told; their own loans' owed work owed to fleet staff.
    try {
        await fleetMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Fleet work failed after user deletion', { organizationId, userId, err });
    }
    // Their open unit kit asks close, each owed row resolved (lib/db/logisticsGone.ts).
    try {
        await logisticsMemberGone(organizationId, userId);
    } catch (err) {
        log.error('closing Logistics work failed after user deletion', { organizationId, userId, err });
    }
    // Their reports stay as a member who left; every owed row about one still with the org resolves.
    try {
        const { supportMemberGone } = await import('./support/gone.js');
        await supportMemberGone(organizationId, userId);
    } catch (err) {
        log.error('resolving member report work failed after user deletion', { organizationId, userId, err });
    }

    // A member who leaves takes their hulls out of every booking still ahead ('owner_left'). The
    // hulls stay (this is a soft delete). Best-effort like the vacate: a hold this misses ends at
    // its own end time, and the removal itself must still succeed.
    try {
        await cancelOwnerHullBookings(organizationId, userId);
    } catch (err) {
        log.error('cancelling hull bookings failed after user deletion', { organizationId, userId, err });
    }

    // Withdraw anything the departing member was still OFFERING to other members
    // or Clients. Their Blueprint Manager entries survive (org history), but
    // `offers_crafting` is a live consent flag that keeps their items on the
    // Client-visible craftable list and keeps admitting crafting requests they
    // can no longer fulfil. Best-effort: the module is optional and the removal
    // itself must still succeed.
    try {
        await withdrawCraftingOffers(userId, organizationId);
    } catch (err) {
        log.error('withdrawing crafting offers failed after user deletion', { organizationId, userId, err });
    }

    // Update member count after deletion (always recalculate for multi-tenant accuracy)
    if (orgId) {
        try {
            await updateOrgMemberCount(orgId);
        } catch (err) {
            log.error('member count update failed after user deletion', { err });
        }
    }

    await broadcastUserUpdate(userId, organizationId || orgId, true);
}

/** The permission the delete dialog warns about: after its last holder leaves, nobody in the org can manage roles. */
const ROLES_ADMIN_PERMISSION = 'admin:config:roles';

/**
 * user:delete_self — the member leaves the org. `userId` is the dispatcher-forced caller.
 *
 * NEVER refused: the last person who can manage roles may leave too. The dialog warns them first
 * (checkDeleteSelf below), and the org owner gives the role to someone else from the server settings
 * (Members → the member's role). No holder read runs on this path, so a slow or failed read can never
 * stand between a member and their deletion, and there is no check-then-delete race to lock. Then
 * deleteUser.
 */
export async function deleteSelf(organizationId: string, userId: number): Promise<void> {
    if (!organizationId) throw new Error('deleteSelf: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('deleteSelf: a member id is required');
    await deleteUser(userId, organizationId);
}

/**
 * user:check_delete_self — what the delete dialog says before the member confirms. Self only:
 * `userId` and `organizationId` are dispatcher-forced, so the only person it can be asked about is
 * the caller. Advice, not a gate: it never throws on a holder read.
 *
 * A caller who does not hold admin:config:roles gets 'not_last' after ONE self read, and the holder
 * list is never read for them, so it tells a non-holder nothing about who holds it. For a holder,
 * "who counts" is the old guard's: the gate's own answer (lib/db/permissionHolders.ts — the
 * implication ladder, live members, the Client ROLE ID excluded), banned holders excluded, the caller
 * excluded. Anyone else in sight → 'not_last'; nobody on a complete answer → 'last'; nobody on a
 * capped (saturated) answer → 'unknown', since a cut list is not proof; any failed read → logged and
 * 'unknown' (a failure is never "someone else can"). ROLE holders only, as every last-holder rule
 * counts (admin:config:roles is never office-grantable; this keeps it so).
 */
export async function checkDeleteSelf(organizationId: string, userId: number): Promise<DeleteSelfCheck> {
    if (!organizationId) throw new Error('checkDeleteSelf: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('checkDeleteSelf: a member id is required');
    try {
        if (!(await userHoldsPermission(organizationId, userId, ROLES_ADMIN_PERMISSION, { source: 'role' }))) return { rolesAdmin: 'not_last' };
        const others = await usersHoldingPermission(organizationId, ROLES_ADMIN_PERMISSION, {
            excludeBanned: true,
            excludeUserIds: [userId],
            source: 'role',
        });
        if (others.ids.length > 0 && !(await (await import('../adminRole.js')).isOnlyAdmin(userId, others.ids))) return { rolesAdmin: 'not_last' };
        return { rolesAdmin: others.saturated ? 'unknown' : 'last' };
    } catch (err) {
        log.warn('checkDeleteSelf: the roles-admin holder read failed; answered unknown', { organizationId, userId, err });
        return { rolesAdmin: 'unknown' };
    }
}

/**
 * Per-user session revocation. Stamps `tokens_valid_from = now()` so every
 * stateless session token the target currently holds (all issued before now)
 * is rejected at the dispatcher on its next request, forcing a re-login. This
 * is the per-user analogue of the platform-wide `force_logout_timestamp`; use
 * it to kill a compromised member's sessions WITHOUT deleting the account (a
 * role-strip wouldn't help — perms are re-read per request, but a stolen token
 * keeps authenticating as the user until it expires).
 *
 * BOLA-guarded: the target must belong to the caller's org. Does not require
 * the user to be active — revoking a soft-deleted user is a valid no-harm op.
 */
export async function revokeUserSessions(targetUserId: number, organizationId?: string, liveReason: 'signed_out' | 'revoked' = 'revoked') {
    if (!organizationId) throw new Error('revokeUserSessions: organizationId is required');
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) throw new Error('revokeUserSessions: invalid targetUserId');

    const endedAt = new Date().toISOString();
    const { data, error } = await supabase
        .from('users')
        .update({ tokens_valid_from: endedAt })
        .eq('id', targetUserId)
        .eq('organization_id', organizationId)
        .select('id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to revoke user sessions' });
    if (!data) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId },
        });
    }
    noteSessionsEnded(targetUserId, endedAt);

    // The member's live streams close at once: every session they hold was issued before the stamp. `signed_out` for
    // their own sign-out, `revoked` for a manager's.
    liveHub.endMemberStreams(organizationId, targetUserId, liveReason);
    // And their voice: every seat ends and LiveKit takes them out of every room, whatever their right.
    signalSessionEnded(organizationId, targetUserId);

    // Nudge clients to refetch; the target's own next request 401s with force_logout.
    await broadcastUserUpdate(targetUserId, organizationId);
}

/** A manager may not end the sessions of someone at or above their own level (403, in words). */
export const REVOKE_SESSIONS_TIER_WORDS = "You can't sign out someone at or above your own level.";
/** A member's sessions were ended by a manager less than a minute ago (429, in words). */
export const REVOKE_SESSIONS_COOLDOWN_WORDS = 'Their sessions were ended less than a minute ago. Try again in a minute.';

/**
 * A manager's "sign out everywhere" (`admin:revoke_user_sessions`, admin:user:update_role). A member not on the system Admin ROLE ID may not end the sessions of anyone at or above their own
 * tier, the system Admin among them; refused 403 in words, nothing written). The actor's own sessions are theirs to end. One revoke of a member per manager per minute
 * (`sessionRevokeLimiter`, keyed on the org, the actor and the member; 429 in words), so a held loop cannot keep anyone signed out, and one manager's revoke never holds another's (the
 * Admin's among them) for the minute. Each revoke files one security audit record (ids only), and drops their push devices (their own sessions' end keeps theirs). `actorId` is the
 * dispatcher's forced caller; `targetUserId` is not forced and is judged in the org.
 */
export async function revokeSessionsAsManager(args: { organizationId: string; actorId: number; targetUserId: unknown }): Promise<void> {
    const { organizationId, actorId } = args;
    if (!organizationId) throw new Error('revokeSessionsAsManager: organizationId is required');
    const targetUserId = args.targetUserId;
    if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
        throw new BadRequest('Choose a member.');
    }
    if (targetUserId !== actorId) {
        try {
            await assertCanChangeRoleOf({ id: actorId }, targetUserId, organizationId, { standing: true });
        } catch (err) {
            if (err instanceof RenderableDenial && err.clientCode === 'ROLE_CHANGE_TIER') {
                throw new RenderableDenial(REVOKE_SESSIONS_TIER_WORDS, {
                    auditEvent: 'authz.sessions_revoke.denied', clientCode: 'REVOKE_SESSIONS_TIER', httpStatus: 403,
                    fields: { organizationId, actorUserId: actorId, targetUserId },
                });
            }
            throw err;
        }
        if (!sessionRevokeLimiter.check(`${organizationId}:${actorId}:${targetUserId}`).ok) {
            throw new RenderableDenial(REVOKE_SESSIONS_COOLDOWN_WORDS, {
                auditEvent: 'authz.sessions_revoke.rate_limited', outcome: 'rate_limited', clientCode: 'REVOKE_SESSIONS_COOLDOWN', httpStatus: 429,
                fields: { organizationId, actorUserId: actorId, targetUserId },
            });
        }
    }
    await revokeUserSessions(targetUserId, organizationId);
    // Their alerts stop with their sessions: a push goes to a device, not to a session, so a lost phone would go on ringing.
    // Here alone, never in revokeUserSessions: an ordinary sign-out drops its own device and leaves the member's others. The
    // sessions have ended whatever happens to the devices.
    if (targetUserId !== actorId) {
        try {
            await dropPushSubscriptions(targetUserId);
        } catch (err) {
            log.error('push devices were kept after a session revocation', { organizationId, targetUserId, err });
        }
    }
    securityAudit({ event: 'authz.sessions.revoked', outcome: 'allowed', organizationId, actorUserId: actorId, targetUserId });
}

/** The most marks one start reads; past it the rest are heard at the members' own doors. */
const ENDED_SESSIONS_READ_CAP = 10_000;
let endedSessionsLearned = false;

/**
 * Once a process, at its start: whose sessions ended while one of them could still verify (the last seven days), told to the
 * request allowance (lib/endedSessions.ts), which a restart would otherwise leave knowing none. Every org's, ids and times only,
 * kept in this process and answered to nobody. A close holds it; asked each minute until it has been read. Never throws: a mark
 * not yet read is heard at its member's next door.
 */
export async function learnEndedSessions(): Promise<void> {
    if (endedSessionsLearned) return;
    try {
        if (maintenancePhase(await getPlatformSettings(), Date.now()) === 'closed') return;
        const since = new Date(Date.now() - SESSIONS_ENDED_KEPT_MS).toISOString();
        const { rows, saturated } = await readKeyset<{ id: number; tokens_valid_from: string | null }, number>({
            what: 'users whose sessions ended',
            cap: ENDED_SESSIONS_READ_CAP,
            keyOf: idKey,
            compare: ascending,
            page: (after, size, withCount) => {
                let query = supabase.from('users').select('id, tokens_valid_from', withCount ? { count: 'exact' } : undefined).gt('tokens_valid_from', since);
                if (after !== null) query = query.gt('id', after);
                return query.order('id', { ascending: true }).limit(size);
            },
        });
        for (const row of rows) noteSessionsEnded(row.id, row.tokens_valid_from);
        endedSessionsLearned = true;
        if (saturated) log.warn('more sessions ended this week than a start reads', { cap: ENDED_SESSIONS_READ_CAP });
    } catch (err) {
        log.warn('reading the ended sessions failed; each is heard at its member\'s next door', { err });
    }
}

// Visual flags for Client users only. Both columns share the same toggle contract via _toggleClientFlag — the helper
// enforces the Client-role check against the org's system roles, so direct API callers can't flag staff or other roles.
export async function toggleUserAffiliateStatus(userId: number, organizationId?: string) {
    return _toggleClientFlag('is_affiliate', userId, organizationId);
}
export async function toggleUserVipStatus(userId: number, organizationId?: string) {
    return _toggleClientFlag('is_vip', userId, organizationId);
}
async function _toggleClientFlag(column: 'is_affiliate' | 'is_vip', userId: number, organizationId?: string) {
    if (!organizationId) throw new Error(`${column}: organizationId is required`);

    // BOLA guard: target must be in caller's org.
    const { data: user } = await supabase
        .from('users')
        .select(`id, role_id, ${column}`)
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!user) {
        const err: Error & { code?: string } = new Error('User not found in organization.');
        err.code = 'USER_NOT_FOUND';
        throw err;
    }
    const userRow = user as { id: number; role_id: number | null; is_affiliate?: boolean | null; is_vip?: boolean | null };

    // Client-only enforcement: target must hold the org's Client system role.
    const systemRoles = await getSystemRoles(organizationId);
    if (!systemRoles.client || userRow.role_id !== systemRoles.client.id) {
        const err: Error & { code?: string } = new Error('Affiliate / VIP flags can only be set on Client users.');
        err.code = 'NOT_A_CLIENT';
        throw err;
    }

    const next = !userRow[column];
    const { error } = await supabase.from('users').update({ [column]: next })
        .eq('id', userId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: `Failed to toggle ${column}` });

    broadcastToOrg(organizationId, 'user_update', { userId });
    return column === 'is_affiliate' ? { isAffiliate: next } : { isVip: next };
}

// Duty is a shift, not a flag (Foundation 03): the member's own on/off/top-up and the
// officer's attributed clear live in lib/db/duty.ts, which dual-writes `is_duty` here as a
// derived read. Nothing in this file flips the flag except deleteUser (via endShift) —
// there is no "force on duty" under any permission.

export async function updateUserHeartbeat(userId: number): Promise<HeartbeatAnswer> {
    // Heartbeat writes go to user_presence, NOT users. user_presence is intentionally excluded from the supabase_realtime
    // publication so this write does not fan out to every connected client. The write answers the row's avatar_refreshed_at
    // (one request): a fresh stamp, the case on almost every beat, needs no further read, so a beat costs this one request
    // instead of three (16.0.6). A failed write tells nothing, so the refresh reads the stamp itself as before.
    const { data: presence, error } = await supabase.from('user_presence')
        .update({ last_active_at: new Date().toISOString() })
        .eq('user_id', userId)
        .select('avatar_refreshed_at');
    if (error) log.warn('heartbeat update failed', { err: error });
    const stamp: AvatarStamp = error ? { read: false } : { read: true, refreshedAt: presenceStampOf(presence) };

    // Fire-and-forget lazy avatar refresh. Rate-limited to once per 24h per user
    // so this doesn't hammer Discord's bot API under normal heartbeat frequency.
    if (!avatarStampFresh(stamp)) {
        refreshAvatarIfStale(userId, stamp).catch((err) => {
            log.warn('avatar lazy refresh failed', { userId, err });
        });
    }

    // The client's own force-logout check (contexts/ActivityContext.tsx) reads this off the
    // heartbeat response. Go through getSessionRevocationWatermark rather than a direct
    // read: it is process-cached (this runs on every heartbeat, per user), and on a failed
    // read it serves the last known watermark instead of silently returning null. The same
    // defect this branch closes on the server legs.
    const { timestamp } = await getSessionRevocationWatermark();
    // The live platform notices' stamp, the same process-cached platform value pattern as the
    // watermark — one string, nothing per org or per member. A tab whose stamp moved re-reads its own
    // `platform_notices` projection. Never throws: a failed read answers the last stamp this process
    // knew (no change, so nobody re-reads into the failure).
    const platformNoticesStamp = await getPlatformNoticesStamp();
    // The maintenance window's stamp: the same cached settings read, so it costs nothing per member. A tab whose stamp
    // moved re-reads /api/status and swaps its strip. Kept through a failed read with the window.
    const maintenance_stamp = maintenanceStamp(await getPlatformSettings(), Date.now());
    return { force_logout_timestamp: timestamp, platform_notices_stamp: platformNoticesStamp, maintenance_stamp };
}

// Persist a freshly-resolved avatar URL for a user. Used by the OAuth callback
// when a user logs in and their current Discord avatar hash differs from what
// we have cached. avatar_url stays on users (legitimate fanout when it
// actually changes); avatar_refreshed_at lives on user_presence.
export async function refreshUserAvatar(userId: number, avatarUrl: string): Promise<void> {
    // Only Discord's CDN: the caller built it from Discord's answer, and the check is the same for every writer.
    const avatar = sanitizeMemberAvatarUrl(avatarUrl);
    if (!avatar) return;
    const { error } = await supabase.from('users')
        .update({ avatar_url: avatar })
        .eq('id', userId);
    if (error) throw error;
    await supabase.from('user_presence')
        .update({ avatar_refreshed_at: new Date().toISOString() })
        .eq('user_id', userId);
}

const AVATAR_REFRESH_STALE_MS = 24 * 60 * 60 * 1000;

// Pulls the user's current global Discord avatar via the org's bot token and
// updates the cached URL if it has drifted. Silently no-ops when:
//   - the cache is fresh (< 24h since last refresh),
//   - the user has no discord_id,
//   - no org bot token is configured,
//   - Discord returns 404 (bot no longer shares a guild with the user), or
//   - the resolved URL matches what we already have.
// The global avatarFallback handler in lib/avatarFallback.ts covers the UI in
// the meantime, so refresh failures never surface as broken images.
/**
 * The presence row's avatar_refreshed_at as the heartbeat's write answered it: `read` false when the write failed (the refresh
 * reads it itself), `refreshedAt` null or absent when the row holds none (or there is no row), which is stale.
 */
type AvatarStamp = { read: false } | { read: true; refreshedAt: string | null };

/** The stamp off the write's answer: the one row's value, null with no row. */
function presenceStampOf(rows: unknown): string | null {
    const row = Array.isArray(rows) ? (rows[0] as { avatar_refreshed_at?: unknown } | undefined) : undefined;
    return typeof row?.avatar_refreshed_at === 'string' ? row.avatar_refreshed_at : null;
}

/**
 * True when the avatar was refreshed under AVATAR_REFRESH_STALE_MS ago: the ONE rule both the heartbeat (which then reads
 * nothing more) and the refresh (which then calls Discord for nothing) go by. A stamp not read, absent or unreadable is stale.
 */
function avatarStampFresh(stamp: AvatarStamp, now: number = Date.now()): boolean {
    if (!stamp.read || !stamp.refreshedAt) return false;
    const last = new Date(stamp.refreshedAt).getTime();
    return Number.isFinite(last) && now - last < AVATAR_REFRESH_STALE_MS;
}

async function refreshAvatarIfStale(userId: number, known: AvatarStamp = { read: false }): Promise<void> {
    // Judged on the stamp the heartbeat's write answered when it has one, before the member read: a fresh one reads nothing.
    if (avatarStampFresh(known)) return;
    const { data: row, error } = await supabase.from('users')
        .select('id, organization_id, discord_id, avatar_url')
        .eq('id', userId)
        .maybeSingle();
    if (error || !row || !row.discord_id) return;

    if (!known.read) {
        const { data: presenceRow } = await supabase.from('user_presence')
            .select('avatar_refreshed_at')
            .eq('user_id', userId)
            .maybeSingle();
        const refreshedAt = presenceRow?.avatar_refreshed_at as string | null | undefined;
        if (avatarStampFresh({ read: true, refreshedAt: refreshedAt ?? null })) return;
    }

    let discordUser: { id?: string; avatar?: string | null; discriminator?: string | null } | undefined;
    try {
        discordUser = await getDiscordUserById(row.discord_id, row.organization_id);
    } catch {
        // Bot token not configured, or bot no longer shares a guild with the user.
        // Stamp the timestamp so we don't retry every heartbeat — next attempt in 24h.
        await supabase.from('user_presence')
            .update({ avatar_refreshed_at: new Date().toISOString() })
            .eq('user_id', userId);
        return;
    }
    if (!discordUser?.id) return;

    const freshUrl = sanitizeMemberAvatarUrl(buildGlobalAvatarUrl(discordUser as { id: string; avatar?: string | null; discriminator?: string | null }));
    if (freshUrl && freshUrl !== row.avatar_url) {
        await supabase.from('users').update({ avatar_url: freshUrl }).eq('id', userId);
    }
    await supabase.from('user_presence')
        .update({ avatar_refreshed_at: new Date().toISOString() })
        .eq('user_id', userId);
}

/** Said when another live member of the org holds the handle (never who). */
export const RSI_HANDLE_TAKEN_WORDS = 'Another member of this organisation already has that RSI handle.';
/** Said when the one-at-a-time hold on a handle could not be had. */
export const RSI_HANDLE_BUSY_WORDS = "That RSI handle couldn't be checked just now. Try again in a moment.";

/**
 * An RSI handle is one LIVE member's in an org (not deleted and not departed; a member who left and comes back on a new Discord
 * account is never refused their own handle), compared case-insensitively on the trimmed handle (`rsiHandleOf` trims; the match
 * is the escaped ILIKE every handle lookup uses). The by-handle lookups read the same rule (`memberByRsiHandle`): a live member
 * beside a departed row is that member, and only two live members are ambiguous, which this check refuses to make. Another holder
 * is refused 409 in words that never name them; a failed read refuses. `userId` is the member themselves (null at sign-up, before
 * there is a row). There is no unique index (that is a migration): handles already held twice stay as they are.
 */
async function assertRsiHandleFree(organizationId: string, userId: number | null, handle: string): Promise<void> {
    const { data, error } = await supabase.from('users')
        .select('id')
        .eq('organization_id', organizationId)
        .ilike('rsi_handle', escapeLikePattern(handle))
        .is('deleted_at', null)
        .is('departed_at', null)
        .order('id', { ascending: true })
        .limit(2);
    handleSupabaseError({ error, message: "Couldn't check the RSI handle. Try again." });
    if (((data ?? []) as Array<{ id: number }>).some((r) => r.id !== userId)) {
        throw new RenderableDenial(RSI_HANDLE_TAKEN_WORDS, {
            auditEvent: 'user.rsi_handle.taken', outcome: 'refused', clientCode: 'RSI_HANDLE_TAKEN', httpStatus: 409,
            fields: { organizationId, userId },
        });
    }
}

/** What a by-handle lookup found: the one member, nobody, or `ambiguous`; a read that failed is `ok: false` with its code. */
export type HandleLookup<T> = { ok: true; row: T | null; ambiguous: boolean } | { ok: false; code: string | null };

/**
 * The member an RSI handle names in an org, behind every by-handle lookup (an ad-hoc request's client, the v15 filing, a
 * staff application, a sponsor). Not deleted; the trimmed handle matched case-insensitively (the escaped ILIKE). `columns` is
 * the caller's explicit, minimal list. A handle is one LIVE member's (assertRsiHandleFree), so a member who left and came
 * back on a new account shares it with their departed row: exactly one live row is the member, and only two or more live rows
 * are ambiguous. With no live row the departed rows answer as before this rule: one is that member (each caller judges a
 * departed row as it did), two are ambiguous. A failed read is never "nobody": `ok: false`.
 */
export async function memberByRsiHandle<T extends { id: number }>(organizationId: string, handle: string, columns: string): Promise<HandleLookup<T>> {
    if (!organizationId) throw new Error('memberByRsiHandle: organizationId is required');
    // maybeSingle: one row is the member, none is nobody, and more than one is PostgREST's PGRST116, read as ambiguous.
    const read = async (liveOnly: boolean): Promise<HandleLookup<T>> => {
        let q = supabase.from('users').select(columns)
            .eq('organization_id', organizationId)
            .ilike('rsi_handle', escapeLikePattern(handle.trim()))
            .is('deleted_at', null);
        if (liveOnly) q = q.is('departed_at', null);
        const { data, error } = await q.maybeSingle();
        if (error) {
            const code = (error as { code?: string }).code ?? null;
            return code === 'PGRST116' ? { ok: true, row: null, ambiguous: true } : { ok: false, code };
        }
        return { ok: true, row: (data as unknown as T | null) ?? null, ambiguous: false };
    };
    const live = await read(true);
    if (!live.ok || live.ambiguous || live.row !== null) return live;
    return read(false);
}

/**
 * `work` (the write that takes `handle`) runs only once no other live member of the org holds it, under one hold per org
 * and handle, so two writers of the same handle (a profile verify, a sign-up) cannot both pass. A hold that cannot be had
 * is refused in words (503) and `work` never runs. Answers what `work` answers; a refusal or a throw from it passes up.
 */
export async function withRsiHandleHeld<T>(organizationId: string, userId: number | null, handle: string, work: () => Promise<T>): Promise<T> {
    if (!organizationId) throw new Error('withRsiHandleHeld: organizationId is required');
    const h = handle.trim();
    const held = await withShortLease(`rsi-handle:${organizationId}:${h.toLowerCase()}`, async () => {
        await assertRsiHandleFree(organizationId, userId, h);
        return work();
    }, { tries: 12, waitMs: 150 });
    if (!held.held) {
        throw new RenderableDenial(RSI_HANDLE_BUSY_WORDS, {
            auditEvent: 'user.rsi_handle.busy', outcome: 'refused', clientCode: 'RSI_HANDLE_BUSY', httpStatus: 503,
            fields: userId === null ? { organizationId } : { organizationId, userId },
        });
    }
    return held.value;
}

export async function initiateRsiHandleUpdate(userId: number, newHandle: string, organizationId?: string) {
    if (!organizationId) throw new Error('initiateRsiHandleUpdate: organizationId is required');
    // Reject a non-handle before it is ever stored. rsi_handle_pending feeds an
    // .ilike() identity lookup on confirmation, so a value like '%' must never
    // reach the column in the first place — defence in depth behind the escape
    // and the RSI check in verifyRsiUpdate.
    const handle = rsiHandleOf(newHandle);
    if (handle === null) {
        throw new Error('That is not a valid RSI handle. Handles are letters, numbers, underscores and hyphens.');
    }
    await assertRsiHandleFree(organizationId, userId, handle);
    // Scope branding to the caller's org so the verification-code prefix is
    // derived from the TENANT's name. A bare getAllSettings() resolves PLATFORM
    // branding ('OPERATIONS'), which produced the wrong prefix for every tenant.
    const { brandingConfig } = await getAllSettings(organizationId, { decryptSecrets: false });
    // Whitelabel prefix based on org name
    const prefix = brandingConfig.name ? brandingConfig.name.substring(0, 6).toUpperCase().replace(/[^A-Z]/g, '') : 'ORG';
    // From the system's own random source: the code proves who holds an RSI account and is kept from other members, and what
    // Math.random gives next can be worked out from a few codes. Eight characters, short enough to type into an RSI bio.
    const code = `${prefix}-${randomBytes(4).toString('hex').toUpperCase()}`;

    const { error } = await supabase.from('users').update({
        rsi_handle_pending: handle,
        rsi_verification_code: code
    }).eq('id', userId).eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to initiate RSI handle update' });
    return { code };
}

/**
 * The caller's OWN pending handle change, or null when none is in flight.
 *
 * Read by the non-committing probe `user:check_rsi_update`. Self-only by
 * construction — `userId` is the dispatcher-forced actor — and org-scoped (fail
 * closed) like verifyRsiUpdate. Both columns are in the SELF-ONLY set
 * stripSensitiveUserFields withholds from other members; this reader never returns
 * them for anyone but the actor.
 */
export async function getRsiPendingVerification(userId: number, organizationId?: string): Promise<{ handle: string; code: string } | null> {
    if (!organizationId) throw new Error('getRsiPendingVerification: organizationId is required');
    const { data: user, error } = await supabase.from('users')
        .select('rsi_handle_pending, rsi_verification_code')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to fetch user verification data' });
    if (!user || !user.rsi_handle_pending || !user.rsi_verification_code) return null;
    return { handle: user.rsi_handle_pending, code: user.rsi_verification_code };
}

export async function verifyRsiUpdate(userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('verifyRsiUpdate: organizationId is required');
    const { data: user, error: fetchError } = await supabase.from('users')
        .select('rsi_handle_pending, rsi_verification_code')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .single();

    if (fetchError) {
        handleSupabaseError({ error: fetchError, message: 'Failed to fetch user verification data' });
        return;
    }

    if (!user || !user.rsi_handle_pending || !user.rsi_verification_code) {
        throw new Error("No pending verification found.");
    }

    // THE ACTUAL VERIFICATION. This was missing: the function read the pending
    // handle and its code and then promoted the handle without ever checking
    // that the code is on that citizen's RSI profile — so any authed user could
    // rename themselves to any handle, including another citizen's. The handle
    // is the in-game identity that intel target lookups, warrant targets and
    // ad-hoc request linking all key on, so an unverified change is
    // impersonation, and it fed the unscoped claim query below.
    const verified = await verifyRsiHandle(user.rsi_handle_pending, user.rsi_verification_code);
    if (!verified) {
        securityAudit({
            event: 'auth.rsi_verify.failed',
            outcome: 'denied',
            actorUserId: userId,
            organizationId,
        });
        throw new Error('Verification failed. Ensure the code is saved in your RSI bio and try again.');
    }

    // The handle is checked free and written under one hold per org and handle, so two members verifying the same
    // handle at once cannot both take it (no unique index holds it). A hold that cannot be had refuses in words.
    const pending = user.rsi_handle_pending;
    const { error: updateError } = await withRsiHandleHeld(organizationId, userId, pending, async () => {
        const { error } = await supabase.from('users').update({
            rsi_handle: pending,
            rsi_handle_pending: null,
            rsi_verification_code: null
        }).eq('id', userId).eq('organization_id', organizationId);
        return { error };
    });

    if (!updateError) {
        // Link any past requests that match the new handle.
        //
        // ORG-SCOPED + ESCAPED. Previously neither: under the RLS-bypassing
        // service-role key this UPDATE claimed matching rows in EVERY tenant,
        // and the unescaped .ilike() meant a pending handle of '%' matched every
        // unclaimed ad-hoc request on the platform in a single call.
        await supabase.from('service_requests')
            .update({ client_id: userId })
            .eq('organization_id', organizationId)
            .ilike('unregistered_client_rsi_handle', escapeLikePattern(user.rsi_handle_pending))
            .is('client_id', null);
    }

    if (updateError) {
        handleSupabaseError({ error: updateError, message: 'Failed to update RSI handle' });
    }
}

export async function cancelRsiUpdate(userId: number) {
    const { error } = await supabase.from('users').update({
        rsi_handle_pending: null,
        rsi_verification_code: null
    }).eq('id', userId);
    handleSupabaseError({ error, message: 'Failed to cancel RSI update' });
}

/**
 * Set or clear the user's custom display name. `null` / empty string = clear
 * (the app then falls back to the Discord-sourced name via the toUser() mapper).
 * This column is user-owned and intentionally NOT touched by syncUserRoles.
 */
export async function updateUserDisplayName(userId: number, displayName: string | null | undefined) {
    const asked = typeof displayName === 'string' && displayName.trim() !== '';
    const shown = cleanDisplayName(displayName);
    // Asked for and nothing of it can be seen: said, never saved as "cleared".
    if (asked && !shown) throw new Error(UNSEEN_NAME_WORDS);
    if (shown.length > 32) throw new Error('Display name must be 32 characters or fewer.');
    const { error } = await supabase.from('users')
        .update({ display_name: shown || null })
        .eq('id', userId);
    handleSupabaseError({ error, message: 'Failed to update display name' });
}

/**
 * Set the user's timezone and/or date format preset. Either may be `null` to
 * clear the override (the client then falls back to the browser's zone and
 * the `compact_12h` preset). Validates strictly — invalid values are rejected
 * rather than silently coerced.
 *
 * `preferences` is an explicit subset: only the keys present are written, so
 * the timezone and date_format columns can be updated independently.
 */
export async function updateUserPreferences(
    userId: number,
    preferences: { timezone?: string | null; dateFormat?: string | null },
) {
    const update: Record<string, string | null> = {};

    if (Object.prototype.hasOwnProperty.call(preferences, 'timezone')) {
        const tz = preferences.timezone;
        if (tz === null || tz === '' || typeof tz === 'undefined') {
            update.timezone = null;
        } else if (typeof tz === 'string' && isValidTimezone(tz)) {
            update.timezone = tz;
        } else {
            throw new Error('Invalid timezone. Provide a valid IANA name (e.g. Europe/London) or null to reset.');
        }
    }

    if (Object.prototype.hasOwnProperty.call(preferences, 'dateFormat')) {
        const fmt = preferences.dateFormat;
        if (fmt === null || fmt === '' || typeof fmt === 'undefined') {
            update.date_format = null;
        } else if (isValidDateFormat(fmt)) {
            update.date_format = fmt;
        } else {
            throw new Error('Invalid date format. Use compact_12h, iso_24h, us_12h, or null to reset.');
        }
    }

    if (Object.keys(update).length === 0) return;

    const { error } = await supabase.from('users').update(update).eq('id', userId);
    handleSupabaseError({ error, message: 'Failed to update preferences' });
}

/**
 * Write the member's home arrangement (module 01 "persists per member"). SELF ONLY: `userId` is
 * the actor (forced by the dispatcher), and the row is org-scoped as well. The blob is never
 * stored as sent: it goes through the ONE parser (lib/homeLayout.ts) and the CANONICAL object is
 * written — an unknown widget key is dropped, a repeated key keeps its first placement, nothing
 * but key + size survives. An input that is not a layout at all is refused, not coerced. `null`
 * clears the arrangement back to the default.
 */
export async function updateUserHomeLayout(userId: number, organizationId: string | undefined, input: unknown): Promise<HomeLayout | null> {
    if (!organizationId) throw new Error('updateUserHomeLayout: organizationId is required');
    let layout: HomeLayout | null = null;
    if (input !== null && input !== undefined) {
        layout = parseHomeLayout(input);
        if (!layout) throw new Error('Invalid home layout.');
    }
    const { error } = await supabase.from('users')
        .update({ home_layout: layout })
        .eq('id', userId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to save the home arrangement' });
    return layout;
}

/** The most specialisations one member lists, and the words for a save past it. */
export const MEMBER_SPECIALIZATIONS_MAX = 100;
export const MEMBER_SPECIALIZATIONS_WORDS = `Choose up to ${MEMBER_SPECIALIZATIONS_MAX} specialisations.`;

/**
 * `user:update_specializations`: the member's whole list (userId is the dispatcher-forced actor). The list is bounded as sent,
 * before anything is read, and each id is written once, so what is written is never longer than the org's own tags it names.
 */
export async function updateUserSpecializations(userId: number, specializationIds: unknown, organizationId?: string) {
    if (!organizationId) throw new Error('updateUserSpecializations: organizationId is required');
    if (!Array.isArray(specializationIds) || specializationIds.length > MEMBER_SPECIALIZATIONS_MAX) throw new BadRequest(MEMBER_SPECIALIZATIONS_WORDS);
    if (!specializationIds.every((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) throw new BadRequest(BULK_VALUE_ID_WORDS);
    const ids = [...new Set(specializationIds)];
    if (ids.length > 0) {
        // BOLA: specialization_tags is org-scoped and is read back via the user `specializations` embed (member list + profile
        // detail), so attaching a foreign tag would leak that tenant's tag name/description/icon to the whole org (and is an
        // enumeration oracle over tag ids). Every id is in the caller's org before the write (mirrors the intel marker check).
        const { data: valid, error } = await supabase.from('specialization_tags')
            .select('id').in('id', ids).eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to check the specializations' });
        if (!valid || valid.length !== ids.length) {
            throw new SecurityDenial('One or more specializations do not belong to this organization.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, userId },
            });
        }
        // Added first and the rest taken off after, so a write that fails never leaves the member with none.
        const { error: addError } = await supabase.from('user_specializations').upsert(
            ids.map((id) => ({ user_id: userId, specialization_id: id })),
            { onConflict: 'user_id,specialization_id', ignoreDuplicates: true },
        );
        handleSupabaseError({ error: addError, message: 'Failed to add specializations' });
    }
    let drop = supabase.from('user_specializations').delete().eq('user_id', userId);
    if (ids.length > 0) drop = drop.not('specialization_id', 'in', `(${ids.join(',')})`);
    const { error: dropError } = await drop;
    handleSupabaseError({ error: dropError, message: 'Failed to clear specializations' });
}

export async function adminAdjustUserReputation(userId: number, newReputation: number, adminId: number, reason: string, organizationId?: string) {
    // BOLA guard: target must be in caller's org.
    if (!organizationId) throw new Error('adminAdjustUserReputation: organizationId is required');

    // Verify user belongs to this organization before adjusting
    const { data: user } = await supabase.from('users').select('id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    if (!user) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, adminId },
        });
    }

    const { error } = await supabase.rpc('admin_adjust_reputation', {
        user_id_in: userId,
        new_reputation_in: newReputation,
        admin_id_in: adminId,
        reason_in: reason
    });
    handleSupabaseError({ error, message: 'Failed to adjust reputation' });
}

export const REPUTATION_HISTORY_UNREADABLE_MESSAGE = "Couldn't load the reputation history. Try again.";

/**
 * The org's system Client ROLE ID, or null when it cannot be told. Reputation is a CLIENT object:
 * the staff actions on it act only on a subject on this role, decided by the role ID, never the
 * derived tier; an unknown id refuses.
 */
async function clientRoleIdFor(organizationId: string): Promise<number | null> {
    const id = (await getSystemRoles(organizationId))?.client?.id;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function getReputationHistoryForUser(userId: number, organizationId?: string) {
    // BOLA guard: reputation_history rows have no organization_id of their own,
    // so confirm the TARGET user belongs to the caller's org before returning
    // any history — otherwise a member of org A could read org B's user history
    // by passing a foreign userId.
    if (!organizationId) throw new Error('getReputationHistoryForUser: organizationId is required');
    const { data: target, error: targetError } = await supabase.from('users').select('id, role_id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: targetError, message: REPUTATION_HISTORY_UNREADABLE_MESSAGE });
    if (!target) return [];
    // A member's reputation is off the wire, and the newest row's new_reputation IS that number
    // — so a member subject has no history here. An unknown Client role id refuses rather than
    // guess which subject this is.
    const clientRoleId = await clientRoleIdFor(organizationId);
    if (clientRoleId === null) throw new Error(REPUTATION_HISTORY_UNREADABLE_MESSAGE);
    if (target.role_id !== clientRoleId) return [];
    const { data, error } = await supabase.from('reputation_history')
        .select('id, user_id, admin_user_id, change_date, old_reputation, new_reputation, reason, adminUser:users!reputation_history_admin_user_id_fkey(id, name, avatar_url)')
        .eq('user_id', userId)
        .order('change_date', { ascending: false })
        .limit(HISTORY_LIST_LIMIT); // Cap the append-only history scan.
    handleSupabaseError({ error, message: 'Failed to get reputation history' });
    return ((data || []) as unknown as Parameters<typeof toReputationHistoryEntry>[0][]).map(toReputationHistoryEntry);
}

/**
 * The promote (admin:promote_user) GIVES the Member set, so it is judged as every other set given is
 * (assertCanAssignRole; the permission, the tier and the not_held rule), as the bulk promote has always been.
 */
export async function assertCanGiveMemberSet(actor: Partial<User> | null | undefined, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('assertCanGiveMemberSet: organizationId is required');
    const member = (await getSystemRoles(organizationId)).member;
    if (!member) throw new Error('Cannot promote user: Member role not found');
    await assertCanAssignRole(actor, member.id, organizationId);
}

export async function promoteUserToMember(userId: number, organizationId?: string) {
    // BOLA guard: target must be in caller's org.
    if (!organizationId) throw new Error('promoteUserToMember: organizationId is required');

    // Verify target is in caller's org and fetch current role
    const { data: userData } = await supabase.from('users').select('role_id').eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    if (!userData) {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId },
        });
    }
    const oldRoleId: number | null = userData.role_id || null;
    const orgId = organizationId;

    // Look up the Member role via system role helper
    const sysRoles = await getSystemRoles(orgId);
    if (!sysRoles.member) throw new Error('Cannot promote user: Member role not found');
    const memberRoleId = sysRoles.member.id;

    // Promotion moves a CLIENT to Member, and nothing else. A target already on the Member role
    // is done (a re-approved application); anyone else — a staff role, a custom role, no role —
    // is refused. Both keyed on the system role IDs, never a name.
    if (oldRoleId !== null && oldRoleId === memberRoleId) return;
    if (!sysRoles.client || oldRoleId === null || oldRoleId !== sysRoles.client.id) {
        throw new Error('Only a client can be promoted to member.');
    }

    // The member cap, held under concurrency: the live count and the role write are one step under the org's member-cap
    // lock, so two promotes at limit-1 cannot both pass (the hire's, the console's, the v15 Hired). At the cap it
    // throws MEMBER_CAP_EXCEEDED with canAddMember's JSON; a failed rpc refuses. Either way nobody moved.
    const { status } = await promoteClientCapped(orgId, userId, sysRoles.client.id, memberRoleId, await promoteCapOf(orgId));
    if (status === 'already_member') return;
    if (status === 'not_client') throw new Error('Only a client can be promoted to member.');
    if (status === 'not_found') {
        throw new SecurityDenial('User not found in this organization', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId },
        });
    }

    // Update member count after promotion (the tier and the over-cap grace; the rpc refreshed the count itself)
    if (orgId) {
        try {
            await updateOrgMemberCount(orgId);
        } catch (err) {
            log.error('member count update failed after promotion', { err });
        }
    }

    // Tell the promoted user's own browser. This function had NO broadcast, while
    // every sibling role-writing path (updateUser, the bulk promote/demote pair,
    // updateUserClearance) has one — so the promotion that matters most was the one
    // that emitted nothing. It is reached from admin:promote_user AND from HR
    // application approval (lib/db/hr.ts), i.e. it is the normal way a Client becomes
    // a Member.
    //
    // Load-bearing as of the zero-roster change: a Client is no longer sent a roster,
    // so SessionContext's roster-driven reconciliation cannot fire for them and this
    // broadcast is the ONLY thing that refreshes their role, permissions and nav.
    // Without it a promoted Client sits in the client-tier UI until a hard reload.
    // Id-only payload, as per the realtime contract — the recipient fetches the row
    // back through the permission-gated user_detail path.
    await broadcastUserUpdate(userId, orgId);

    // Bi-directional Discord sync
    if (orgId && oldRoleId !== memberRoleId) {
        pushDiscordRolesForUser(userId, orgId, {
            oldRoleId,
            newRoleId: memberRoleId,
        }).catch(err => log.error('discord background push failed', { userId, err }));
    }
}

// Cooldown duration for user-initiated sync (1 hour)
const SYNC_COOLDOWN_MS = 60 * 60 * 1000;

/** What syncUserRoles answers for a member Discord does not find in the org's server. */
export const SYNC_NOT_IN_SERVER = 'User not in Discord server';

/**
 * A rank the Discord roles moved, held back for one batched record call (syncAllMemberRoles): the ids
 * only; the names are read once for the whole batch when it is flushed.
 */
export interface DiscordRankMove { organizationId: string; userId: number; fromId: number | null; toId: number }

/** One mapping row as the sync reads it. */
interface SyncMappingRow { discord_role_id: string; rank_id: number | null; role_id: number | null; written_by: number | null }

/**
 * The org's Discord role mappings for the sync, each with its writer.
 * 42703) the rows are read without it and every one counts as having no writer: the sync's fail-safe reading of an unjudged
 * row (judgeMappedRoleMove), never a refused sync. Any other failed read throws.
 */
async function readSyncMappings(organizationId: string): Promise<SyncMappingRow[]> {
    const read = (cols: string) => supabase.from('rank_mappings').select(cols)
        .eq('organization_id', organizationId)
        // One row per mapped Discord role; an admin-curated handful per org.
        .order('discord_role_id', { ascending: true })
        .limit(REF_LIST_LIMIT);
    const withWriter = await read('discord_role_id, rank_id, role_id, written_by');
    if (!withWriter.error) return (withWriter.data ?? []) as unknown as SyncMappingRow[];
    if (pgCodeOf(withWriter.error) !== '42703') {
        handleSupabaseError({ error: withWriter.error, message: 'Failed to fetch rank mappings' });
    }
    log.warn('sync reading the role mappings without their writers (071 not applied): no mapping is judged, so none promotes above Member', { organizationId });
    const legacy = await read('discord_role_id, rank_id, role_id');
    handleSupabaseError({ error: legacy.error, message: 'Failed to fetch rank mappings' });
    return ((legacy.data ?? []) as unknown as Array<Omit<SyncMappingRow, 'written_by'>>).map((r) => ({ ...r, written_by: null }));
}

/** lib/ownRecord.ts for a sync, which carries no acting member: read from the member's role. A read that fails is a no. */
async function roleMayActOnOwnRecord(userId: number, roleId: number | null): Promise<boolean> {
    if (roleId === null) return false;
    try {
        return mayActOnOwnRecord(await grantNamesOfRole(roleId));
    } catch (err) {
        log.warn('sync could not read whether the member may set their own rank', { userId, roleId, err });
        return false;
    }
}

export async function syncUserRoles(userId: number, organizationId?: string, options?: { bypassCooldown?: boolean; collect?: DiscordRankMove[]; paced?: boolean }) {
    // BOLA guard — FAIL CLOSED: admin:sync_user_roles forwards a client targetUserId,
    // and organizationId is an OPTIONAL parameter here, so a caller that omits it (an
    // internal path such as the bulk resync below, or a future action) would resolve
    // the target by id alone. The dispatcher always forces payload.organizationId onto
    // a request, so no HTTP caller can arrive with none — but scoping "only when"
    // supplied made this helper's own contract fail OPEN under the RLS-bypassing
    // service-role key. Require org and ALWAYS scope the fetch + update by it (matches
    // syncAllMemberRoles and the orgScopeReadFailClosed suite).
    if (!organizationId) throw new Error('syncUserRoles: organizationId is required');
    const { data: user, error: fetchError } = await supabase.from('users')
        .select('discord_id, organization_id, role_id, rank_id, discord_synced_at, departed_at, deleted_at')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: fetchError, message: 'Failed to fetch user for sync' });
    // A deleted account is not synced at all (its name is "Former member N", never the Discord one again). Missing, another
    // org's or deleted: the ONE 404 (a failed read stays the plain failure above).
    if (!user || user.deleted_at) throw recordGoneDenial(organizationId, { targetUserId: auditId(userId) });
    // A departed member keeps the Client role whatever their Discord roles say, until their rejoin clears the stamp.
    const departed = !!user.departed_at;

    // Server-side cooldown enforcement (unless bypassed by admin)
    if (!options?.bypassCooldown && user.discord_synced_at) {
        const elapsed = Date.now() - new Date(user.discord_synced_at).getTime();
        if (elapsed < SYNC_COOLDOWN_MS) {
            const remainingMin = Math.ceil((SYNC_COOLDOWN_MS - elapsed) / 60000);
            return `SYNC_COOLDOWN:${remainingMin}`;
        }
    }

    // Use provided organizationId or fall back to user's org
    const orgId = organizationId || user.organization_id;

    // Every read goes through the guild's paced queue (lib/discord.ts): spaced, a 429 waited out and tried again; the bulk run
    // with its patience, a single member's sync (an admin's, the member's own) with a person's.
    const discordMember = await getDiscordMember(user.discord_id, orgId, { paced: options?.paced ? true : 'single' });
    if (!discordMember) return SYNC_NOT_IN_SERVER;

    // The org's mappings, each with who wrote it (every role move below is judged as that writer's own act).
    const mappings = await readSyncMappings(orgId);

    const rankMappingDict: Record<string, { rankId: number; writtenBy: number | null }> = {};
    const roleMappingDict: Record<string, { roleId: number; writtenBy: number | null }> = {};
    mappings.forEach((curr) => {
        if (curr.rank_id) rankMappingDict[curr.discord_role_id] = { rankId: curr.rank_id, writtenBy: curr.written_by };
        if (curr.role_id) roleMappingDict[curr.discord_role_id] = { roleId: curr.role_id, writtenBy: curr.written_by };
    });

    let foundRankId: number | null = null;
    let foundRankWriter: number | null = null;
    let foundRoleId: number | null = null;
    let foundRoleWriter: number | null = null;
    // Check if roles property exists (it should, but safeguard)
    if (discordMember.roles && Array.isArray(discordMember.roles)) {
        for (const roleId of discordMember.roles) {
            if (!foundRankId && rankMappingDict[roleId]) {
                foundRankId = rankMappingDict[roleId].rankId;
                foundRankWriter = rankMappingDict[roleId].writtenBy;
            }
            if (!foundRoleId && roleMappingDict[roleId]) {
                foundRoleId = roleMappingDict[roleId].roleId;
                foundRoleWriter = roleMappingDict[roleId].writtenBy;
            }
            if (foundRankId && foundRoleId) break;
        }
    }

    // DB update payload (snake_case Row columns) plus a transient `_capExceeded`
    // marker that is stripped before the actual UPDATE is issued.
    const updates: Partial<Tables<'users'>> & { _capExceeded?: boolean } = {};
    // A set or rank change on the platform that has not reached Discord yet (or that Discord refused): the roles read back may
    // be the old set's or the old rank's, so the set and the rank given stay.
    const held = roleSyncHeld(orgId, userId);
    // lib/ownRecord.ts: a mapping the member wrote never moves their own rank, an admin's excepted (the rank's counterpart of
    // judgeMappedRoleMove's "never the writer themselves"). The rest of the row syncs.
    if (foundRankId && !held) {
        if (foundRankId !== (user.rank_id ?? null) && foundRankWriter === Number(userId) && !(await roleMayActOnOwnRecord(userId, user.role_id ?? null))) {
            log.info('sync leaving the rank, the member wrote its mapping themselves', { userId, rankId: foundRankId });
        } else {
            updates.rank_id = foundRankId;
        }
    }

    // Apply mapped platform role if found.
    //
    // DO NOT DOWNGRADE. Discord sync is allowed to promote a user up the
    // Client → Member → Dispatcher → Admin ladder, but it must never move
    // someone DOWN. Previously an Admin whose Discord roles happened to map
    // only to "Member" would be silently downgraded to Member on bulk sync —
    // that's how an org once ended up with zero admins.
    //
    // Tier map (syncTierOf): Client=1, Member=2, Dispatcher=3, Admin=4. Non-system /
    // custom roles default to tier 2 (Member-equivalent) for comparison —
    // conservative enough to stop accidental downgrades against unfamiliar
    // roles, permissive enough to still let sync promote a custom-roled user
    // to Dispatcher or Admin if their Discord roles warrant it.
    //
    // JUDGED: every move is the mapping writer's act, refused unless that writer could make it themselves
    // (judgeMappedRoleMove: never the writer, never above their tier or onto a person at or above it, the system Admin by id
    // excepted; a row with no writer moves a Client onto the Member set only). A refused move leaves the set; the rest syncs.
    let promoteFromClient: { clientRoleId: number; toRoleId: number } | null = null;
    const judged = async (toRoleId: number, writtenBy: number | null, viaSet: boolean, fromClient: boolean): Promise<boolean> => {
        const refusal = await judgeMappedRoleMove({ organizationId: orgId, targetUserId: userId, toRoleId, writtenBy, viaSet, fromClient });
        if (refusal !== null) log.info('sync leaving the role, the mapping\'s writer could not make this move', { userId, roleId: toRoleId, refusal });
        return refusal === null;
    };
    if (departed) {
        if (foundRoleId || foundRankId) log.info('sync leaving a departed member on their role', { userId });
    } else if (held) {
        if (foundRoleId || foundRankId) log.info('sync leaving the role and rank, a change is still reaching Discord', { userId });
    } else if (foundRoleId) {
        if (user.role_id) {
            const sysRoles = await getSystemRoles(orgId);
            const currentTier = syncTierOf(user.role_id, sysRoles);
            const mappedTier = syncTierOf(foundRoleId, sysRoles);
            const isClientRole = sysRoles.client && user.role_id === sysRoles.client.id;

            if (!sysRoles.client) {
                // Fails closed: with no Client role to place, a Client cannot be told from a member, so a move here could
                // skip the member cap. The role stays; the rest of the sync goes on (the next sign-in tries again).
                log.warn('sync leaving the role, the Client role could not be placed', { organizationId: orgId, userId });
            } else if (isClientRole) {
                // Promoting off Client — always allowed if mapped tier > Client, subject to member cap: the capped
                // promote below (a mapping onto the Client role itself moves nobody).
                if (foundRoleId !== sysRoles.client?.id && await judged(foundRoleId, foundRoleWriter, true, true)) {
                    promoteFromClient = { clientRoleId: user.role_id, toRoleId: foundRoleId };
                }
            } else if (mappedTier > currentTier) {
                // Strict upgrade for Member+ users, judged.
                if (await judged(foundRoleId, foundRoleWriter, true, false)) {
                    updates.role_id = foundRoleId;
                    log.info('sync promoting user tier', { userId, fromTier: currentTier, toTier: mappedTier, roleId: foundRoleId });
                }
            } else {
                // Mapped tier ≤ current tier — preserve the higher role.
                log.info('sync preserving role, skipping discord override', { userId, currentTier, mappedTier });
            }
        }
    } else if (foundRankId && !foundRoleId) {
        // Legacy behavior: auto-promote Client to Member when rank is mapped but no role mapping exists. Judged: only when
        // the rank row's writer holds admin:user:update_role and could make that promote themselves; a row with no
        // recorded writer promotes nobody.
        if (user.role_id) {
            const sysRoles = await getSystemRoles(orgId);
            const isClientRole = sysRoles.client && user.role_id === sysRoles.client.id;

            if (isClientRole && sysRoles.member && await judged(sysRoles.member.id, foundRankWriter, false, true)) {
                promoteFromClient = { clientRoleId: user.role_id, toRoleId: sysRoles.member.id };
            }
        }
    }

    // The move off the Client role spends a seat: the capped promote, counted live and written under the org's member-cap
    // lock, before the rest of the row. At the cap the sync goes on without the role (SYNC_CAP_EXCEEDED); a failed rpc
    // refuses the sync (nothing promoted, nothing written).
    let promotedByCap = false;
    if (promoteFromClient) {
        try {
            const { status } = await promoteClientCapped(orgId, userId, promoteFromClient.clientRoleId, promoteFromClient.toRoleId, await promoteCapOf(orgId));
            promotedByCap = status === 'promoted';
            if (promotedByCap) log.info('sync promoting user off the client role via discord mapping', { userId, roleId: promoteFromClient.toRoleId });
        } catch (err) {
            if (!isMemberCapExceeded(err)) throw err;
            log.info('sync skipping role assignment, member cap exceeded', { userId });
            updates._capExceeded = true;
        }
    }

    // Avatar and Name Update Logic
    if (discordMember.user) {
        // Use Nickname if set, otherwise Global Name, otherwise Username
        const seen = [discordMember.nick, discordMember.user.global_name, discordMember.user.username].map((n) => cleanDisplayName(n)).find((n) => n !== '');
        if (seen) updates.name = seen;

        // Always use the user's *global* Discord avatar — never the guild-specific
        // per-server avatar. Guild avatars disappear when a user leaves the guild
        // or edits their per-server profile, leaving our cached URL pointing at a
        // 404. The global avatar URL is stable for the lifetime of the avatar hash.
        const avatar = sanitizeMemberAvatarUrl(buildGlobalAvatarUrl(discordMember.user));
        if (avatar) updates.avatar_url = avatar;
    }

    const rolePromoted = !!updates.role_id || promotedByCap;
    const capExceeded = !!updates._capExceeded;
    delete updates._capExceeded;

    // Stamp sync timestamp
    updates.discord_synced_at = new Date().toISOString();

    // orgId is guaranteed (entry guard throws on missing organizationId), so scope
    // the role-mutating update unconditionally — no fail-open branch on the write.
    const { error: updateError } = await supabase.from('users').update(updates)
        .eq('id', userId).eq('organization_id', orgId);
    handleSupabaseError({ error: updateError, message: 'Failed to update synced user' });
    // The sync only promotes, but a higher role is not a superset of a lower one.
    if (rolePromoted) signalCutOff(orgId, userId, 'role_change');

    // A rank the Discord roles changed goes on the record, attributed to the system actor "Discord roles". The name and
    // picture this sync refreshes are the member's own Discord identity and are not recorded. Best-effort, after the
    // write. A bulk sync (`collect`) hands the move back instead, so the whole run is ONE record call per batch — one
    // insert, one notice — never one per member. Only a rank this sync WROTE is recorded: a held member's rank is left,
    // so Discord's stale role is no move.
    const oldSyncRankId: number | null = user.rank_id ?? null;
    const writtenRankId: number | null = updates.rank_id ?? null;
    if (writtenRankId !== null && writtenRankId !== oldSyncRankId) {
        const move: DiscordRankMove = { organizationId: orgId, userId, fromId: oldSyncRankId, toId: writtenRankId };
        if (options?.collect) options.collect.push(move);
        else await recordDiscordRankMoves([move]);
    }

    // avatar_refreshed_at lives on user_presence — written separately so it
    // does not end up on the realtime-published users row.
    if (discordMember.user) {
        await supabase.from('user_presence')
            .update({ avatar_refreshed_at: new Date().toISOString() })
            .eq('user_id', userId);
    }

    // Update member count if role was promoted
    if (rolePromoted && orgId) {
        try {
            await updateOrgMemberCount(orgId);
        } catch (err) {
            log.error('member count update failed after sync promotion', { err });
        }
    }

    if (capExceeded) {
        return "SYNC_CAP_EXCEEDED";
    }
    return "Identity & Roles Synced";
}

/**
 * The bulk Discord sync records its rank moves every this-many: a process that dies part-way loses
 * at most this many history lines, never a whole run. Read with the record's own cap at the call
 * (recordChanges refuses a batch over RECORD_CHANGES_MAX), never above it.
 */
const DISCORD_SYNC_FLUSH_EVERY = 200;

/** How one member's sync ended, as the bulk run counts it. */
export type MemberSyncOutcome = 'done' | 'failed' | 'not_in_server';

/** What the bulk run tells its caller as it goes (lib/db/memberRolesSync.ts keeps the counts the status read answers). */
export interface MemberSyncHooks {
    /** Once, after the roster read: how many members the run syncs, and whether the roster held more than one run takes. */
    onTotal?: (total: number, cut: boolean) => void;
    onMember?: (outcome: MemberSyncOutcome) => void;
    /** Asked before each member: false stops the run there (Stop, or the run's lease lost). */
    keepGoing?: () => Promise<boolean>;
}

/**
 * Every live member's name, picture, rank and role from Discord (admin:sync_all_member_roles starts it as a server run,
 * lib/db/memberRolesSync.ts, which holds one run per org). Each member's read goes through the guild's paced queue
 * (lib/discord.ts getDiscordMember `paced`). Answers whether it was stopped before the last member. A roster that cannot be
 * read throws (the run says it failed, never done).
 */
export async function syncAllMemberRoles(organizationId?: string, hooks: MemberSyncHooks = {}): Promise<{ stopped: boolean }> {
    // Fail-closed: an undefined org would iterate and re-sync EVERY tenant's members in one call. The sole caller
    // (the server run behind admin:sync_all_member_roles) is admin-gated and the dispatcher injects the caller's org.
    if (!organizationId) throw new Error('syncAllMemberRoles: organizationId is required');

    // A deleted account and a departed member are never synced in bulk (syncUserRoles would move neither's role).
    // Two-column roster projection, capped + ordered. This drives a per-user Discord round-trip below, so the cap
    // doubles as a ceiling on the fan-out of one run (and the lease holds one run per org). keyset-paged; one
    // `.limit(10_000)` was answered with 1,000 members, so a large org's later members were never synced while the
    // run reported done.
    const read = await readKeyset<{ id: number; organization_id: string }, number>({
        what: 'users discord sync', cap: ROSTER_SCAN_LIMIT, keyOf: (r) => idKey<number>(r), compare: ascending,
        page: (after, size, withCount) => {
            let q = supabase.from('users')
                .select('id, organization_id', withCount ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId)
                .is('deleted_at', null)
                .is('departed_at', null);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        },
    });
    if (read.saturated) log.warn('bulk discord sync: more members than one run syncs', { organizationId, cap: ROSTER_SCAN_LIMIT });
    const users = read.rows;
    hooks.onTotal?.(users.length, read.saturated);
    let stopped = false;
    if (users.length > 0) {
        // The rank moves are collected across the run and recorded in batches of
        // DISCORD_SYNC_FLUSH_EVERY: one insert, one member notify per batch — never N. A batch is
        // flushed as it fills (a long Discord loop that dies part-way keeps what it already did) and
        // the rest at the end, whatever happened.
        const pending: DiscordRankMove[] = [];
        const flushEvery = Math.min(DISCORD_SYNC_FLUSH_EVERY, RECORD_CHANGES_MAX);
        try {
            for (const u of users) {
                if (hooks.keepGoing && !(await hooks.keepGoing())) {
                    stopped = true;
                    break;
                }
                let outcome: MemberSyncOutcome;
                try {
                    const said = await syncUserRoles(u.id, u.organization_id, { bypassCooldown: true, collect: pending, paced: true });
                    outcome = said === SYNC_NOT_IN_SERVER ? 'not_in_server' : 'done';
                } catch (err) {
                    outcome = 'failed';
                    log.error('sync user failed', { userId: u.id, err: err instanceof Error ? err.name : 'unknown' });
                    // Discord rejected the org's bot token (lib/discord.ts, DiscordTokenRejected): every later read would be
                    // refused alike, so the run ends here as failed rather than reading each remaining member.
                    if (err instanceof Error && err.name === 'DiscordTokenRejected') {
                        hooks.onMember?.(outcome);
                        throw err;
                    }
                }
                hooks.onMember?.(outcome);
                if (pending.length >= flushEvery) await recordDiscordRankMoves(pending.splice(0, flushEvery));
            }
        } finally {
            if (pending.length > 0) await recordDiscordRankMoves(pending.splice(0));
        }
    }
    return { stopped };
}

/**
 * The Discord sync's rank moves on the record, attributed to the system actor "Discord roles": the
 * rank names read ONCE, in-org, for the batch, then one recordChanges call. Never throws.
 */
async function recordDiscordRankMoves(moves: readonly DiscordRankMove[]): Promise<void> {
    if (moves.length === 0) return;
    const organizationId = moves[0].organizationId;
    const names = await namesInOrg('ranks', moves.flatMap((m) => [m.fromId, m.toId]), organizationId);
    await recordOnFile(moves.map((m): PersonnelChange => ({
        organizationId: m.organizationId, userId: m.userId, kind: 'rank',
        fromLabel: labelOf(names, m.fromId), toLabel: labelOf(names, m.toId),
        fromId: m.fromId, toId: m.toId,
        actorUserId: null, actorSystem: 'discord_roles', source: 'discord_sync',
    })));
}

export async function savePushSubscription(
    userId: number,
    subscription: { endpoint: string; keys: { p256dh: string; auth: string }; expirationTime?: number | null },
    label?: unknown,
) {
    // SSRF guard: the endpoint is attacker-controlled and later becomes the target
    // of a server-side outbound request (web-push). Reject anything that isn't a
    // public HTTPS push-service host before it is ever stored or dialed.
    if (!isAllowedPushEndpoint(subscription?.endpoint)) {
        throw new BadRequest('Invalid push subscription endpoint');
    }
    // The keys and the expiry by shape and size (lib/pushEndpoint.ts): the row and the blob are built from these values
    // alone, so an object, an oversized string or an injected field inside either never lands.
    const keys = pushKeysOf(subscription.keys);
    if (!keys) throw new BadRequest('Invalid push subscription keys');
    const expirationTime = pushExpiryOf(subscription.expirationTime);
    if (expirationTime === undefined) throw new BadRequest('Invalid push subscription expiry');

    // ONE ATOMIC UPSERT ON THE ENDPOINT, not a DELETE followed by an INSERT.
    //
    // `push_subscriptions.endpoint` is UNIQUE, so the old delete-then-insert was a
    // hand-rolled upsert with two problems. The first was a WINDOW: if the insert
    // failed after the delete committed, the member silently lost push entirely, and
    // nothing retried.
    //
    // The second was that the DELETE carried no org or user predicate at all, under
    // the RLS-bypassing service-role client. Anyone who learned another member's
    // endpoint could delete their registration outright.
    //
    // THE ENDPOINT IS DELIBERATELY THE SCOPE, and this is the part a future reader
    // must not "fix": a push endpoint identifies a BROWSER, not a person. A shared
    // machine, a handed-over laptop, or a member of two tenants all legitimately move
    // one endpoint between users, and the row must move with it. Scoping the write to
    // `user_id` would leave the previous owner's row in place — so they would keep
    // receiving notifications on a device that is no longer theirs — and the insert
    // would then fail on the unique constraint anyway. The upsert keeps that
    // behaviour and makes it atomic.
    //
    // What was genuinely missing is a RECORD of it. An endpoint changing owner is the
    // security-interesting event here, so it is read first and audited below.
    const { data: priorOwner } = await supabase.from('push_subscriptions')
        .select('user_id')
        .eq('endpoint', subscription.endpoint)
        .maybeSingle();

    // REBUILD the stored blob; never persist the argument.
    //
    // So each device registration wrote the complete toUser() object into
    // push_subscriptions.subscription (jsonb): adminNotes, personnelNotes,
    // conductRecord, permissions, discordId, rsiVerificationCode, limitingMarkers,
    // clearanceLevel — a full personnel record, duplicated per device, in a table whose
    // purpose is three strings.
    //
    // The web-push library needs exactly endpoint + keys, which is what it gets. The
    // action layer now destructures at the boundary as well, so this is belt and
    // braces rather than the only guard — a wide object cannot reach here, and could
    // not be stored if it did.
    const stored: Record<string, unknown> = {
        endpoint: subscription.endpoint,
        keys: { p256dh: keys.p256dh, auth: keys.auth },
    };
    if (expirationTime !== null) stored.expirationTime = expirationTime;

    const { error } = await supabase.from('push_subscriptions').upsert({
        user_id: userId,
        endpoint: subscription.endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        subscription: stored,
        // The device's name for the member's own list, in its closed shape or none (pushDeviceLabelOf).
        user_agent: pushDeviceLabelOf(label),
    }, { onConflict: 'endpoint' });
    handleSupabaseError({ error, message: 'Failed to save push subscription' });

    // Not a denial — the re-registration is legitimate and has already happened — but
    // it is the one moment a device's notification stream changes hands, and it was
    // previously invisible.
    if (priorOwner && priorOwner.user_id !== userId) {
        securityAudit({
            event: 'push.endpoint.reassigned',
            outcome: 'allowed',
            actorUserId: userId,
            previousUserId: priorOwner.user_id,
        });
    }
    await evictExcessPushSubscriptions(userId);
}

/**
 * How many push endpoints one member may hold.
 *
 * Nothing bounded this. The endpoint is host-checked (isAllowedPushEndpoint) but
 * its PATH is arbitrary, so a member on a valid session could register unlimited
 * distinct rows — and sendPushToUsers/sendPushToRoles fan out one outbound HTTPS
 * request PER ROW. One member with ten thousand rows turns every org-wide
 * notification into ten thousand requests from the shared worker: an amplifier
 * pointed at the org's own notification volume, and at the push service, from a
 * member-tier write.
 *
 * The fan-out query itself is deliberately NOT capped — truncating it would
 * silently drop real recipients — so the bound belongs on the write, where the
 * cost is created. Twenty is well above real device counts (phone, tablet,
 * laptop, work machine, and a browser profile or two).
 */
const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 20;

/**
 * How many of a member's rows the eviction scan reads. Comfortably above the
 * ceiling so one registration converges a member who was already far over it — the
 * rows written before this cap existed. A member somehow holding more than this
 * converges across successive registrations rather than in one call, which is the
 * right trade against an unbounded scan.
 */
const PUSH_SUBSCRIPTION_SCAN_LIMIT = 500;

/**
 * Evict a member's OLDEST endpoints back to the ceiling.
 *
 * Eviction rather than refusal, because the caller is a browser registering the
 * device in front of the user: refusing the 21st would break push on their newest
 * device while a stale endpoint from a wiped phone kept its slot. Dead endpoints
 * are also pruned lazily on 404/410 by lib/push.ts, so the oldest row is very
 * often already dead.
 */
async function evictExcessPushSubscriptions(userId: number): Promise<void> {
    const { data } = await supabase.from('push_subscriptions')
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(PUSH_SUBSCRIPTION_SCAN_LIMIT);
    const rows = (data || []) as Array<{ id: string }>;
    const doomed = rows.slice(MAX_PUSH_SUBSCRIPTIONS_PER_USER).map(r => r.id);
    if (doomed.length === 0) return;

    const { error } = await supabase.from('push_subscriptions')
        .delete()
        .in('id', doomed)
        .eq('user_id', userId);
    handleSupabaseError({ error, message: 'Failed to prune push subscriptions' });
    log.warn('evicted push subscriptions over the per-user ceiling', {
        userId, removed: doomed.length, limit: MAX_PUSH_SUBSCRIPTIONS_PER_USER,
    });
}

/**
 * A member's own push device, as Me › Settings › Alerts lists it: an opaque id (the row's uuid), the name the browser
 * gave at registration (or none), when it was added, and whether it is the browser asking. Never the endpoint, never
 * the keys. "Last used" is not drawn: nothing records a delivery per device.
 */
export interface OwnPushDevice { id: string; label: string | null; addedAt: string; current: boolean }

export const PUSH_DEVICE_WORDS = Object.freeze({
    unread: 'Couldn\'t load devices. Try again.',
    gone: 'That device is no longer on your account.',
    failed: 'That device could not be removed. Try again.',
    offService: 'One of your devices has an alert address we do not send to, so no test was sent. Remove it from the list, then turn alerts on again on that device.',
});

/**
 * Send a test (`user:test_push`) is refused in words while the caller has a device stored on a host that is not a push
 * service's (isAllowedPushEndpoint): a row saved before the hosts were held, never dialled (the send skips it too). A read
 * that fails is refused as unread, never a test sent on a guess.
 */
export async function assertOwnPushDevicesOnService(userId: number): Promise<void> {
    const { data, error } = await supabase.from('push_subscriptions')
        .select('endpoint')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(MAX_PUSH_SUBSCRIPTIONS_PER_USER);
    if (error) throw new BadRequest(PUSH_DEVICE_WORDS.unread);
    if (((data ?? []) as Array<{ endpoint: unknown }>).some((r) => !isAllowedPushEndpoint(r.endpoint))) throw new BadRequest(PUSH_DEVICE_WORDS.offService);
}

const PUSH_DEVICE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The caller's own devices (`user:list_push_devices`; `userId` is dispatcher-forced), newest first, at most the
 * per-member ceiling (the eviction holds every member there). `currentEndpoint` is the asking browser's own endpoint,
 * read to mark its row and never echoed. A failed read throws in words, never an empty list.
 */
export async function listOwnPushDevices(userId: number, currentEndpoint?: unknown): Promise<{ devices: OwnPushDevice[] }> {
    const { data, error } = await supabase.from('push_subscriptions')
        .select('id, endpoint, user_agent, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MAX_PUSH_SUBSCRIPTIONS_PER_USER);
    handleSupabaseError({ error, message: PUSH_DEVICE_WORDS.unread });
    const mine = isAllowedPushEndpoint(currentEndpoint) ? currentEndpoint as string : null;
    const rows = (data ?? []) as Array<{ id: string; endpoint: string | null; user_agent: string | null; created_at: string }>;
    return {
        devices: rows.map((r) => ({
            id: r.id,
            label: pushDeviceLabelOf(r.user_agent),
            addedAt: r.created_at,
            current: mine !== null && r.endpoint === mine,
        })),
    };
}

/**
 * Remove one of the caller's own devices (`user:remove_push_device`): the row goes, so nothing more is pushed to it.
 * Scoped to the caller's id in the same DELETE, so another member's id, a malformed one and a removed one all answer
 * alike, in words (400), and touch nothing.
 */
export async function removeOwnPushDevice(userId: number, deviceId: unknown): Promise<{ removed: true }> {
    if (typeof deviceId !== 'string' || !PUSH_DEVICE_ID_RE.test(deviceId)) throw new BadRequest(PUSH_DEVICE_WORDS.gone);
    const { data, error } = await supabase.from('push_subscriptions')
        .delete()
        .eq('id', deviceId)
        .eq('user_id', userId)
        .select('id');
    handleSupabaseError({ error, message: PUSH_DEVICE_WORDS.failed });
    if (((data ?? []) as unknown[]).length === 0) throw new BadRequest(PUSH_DEVICE_WORDS.gone);
    return { removed: true };
}

/**
 * Signing out turns this device's push off: the caller's row for the endpoint the browser sent goes, scoped to the
 * caller, so an endpoint that is someone else's is untouched. Never throws: the sign-out stands whatever happens
 * here (and the browser unsubscribes too, so a row left behind is pruned at the next push's 410).
 */
export async function dropPushEndpointOnSignOut(userId: number, endpoint: unknown): Promise<void> {
    if (!isAllowedPushEndpoint(endpoint)) return;
    try {
        const { error } = await supabase.from('push_subscriptions')
            .delete()
            .eq('endpoint', endpoint as string)
            .eq('user_id', userId);
        if (error) log.warn("sign-out: this device's push could not be turned off", { userId, code: error.code });
    } catch (err) {
        log.warn("sign-out: this device's push could not be turned off", { userId, err });
    }
}
