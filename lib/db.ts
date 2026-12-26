
import { supabase, handleSupabaseError, getSystemRoles, isClientCaller, isClientCallerFailClosed, placedClientRoleId, hasFeature, getOrgFeatures, invalidateFeatureCache, isGovernmentEnabled, invalidateGovernmentEnabledCache, isModuleOn, broadcastToOrg } from './db/common.js';
import { toUser, toRank, toUnit, toAnnouncement, toServiceRequest, toRequestSearchRow, toSpecializationTag, toCertificationRef, toCommendation, toServiceTypeConfig, type RequestSearchRow } from './db/mappers.js';

import * as users from './db/users.js';
import { getDutyReading } from './db/duty.js';
import { stripSensitiveUserFieldsBulk } from './db/userFilters.js';
import { canReadRequestBoard, canViewRequestFeedback, readsOnlyOwnRequests, readsRequest, requestReaderStanding, type RequestViewer } from './db/requestScope.js';
import * as ops from './db/ops.js';
import type { OperationsWindow } from './operations/listWindow.js';
import { listOperationTemplates } from './db/operation-templates.js';
import * as intel from './db/intel.js';
import * as hr from './db/hr.js';
import * as system from './db/system.js';
import { getOrgEnforcement } from './db/organizations.js';
import { log as baseLog } from './log.js';
import { startRead } from './startRead.js';
import { BOOT_LISTS, MAIN_LISTS, ORG_LISTS, orgList, readOrgLists, vacancyListKey, type OrgListKey, type OrgListsRead } from './db/orgLists.js';
import { readsWholeVacancies } from './db/hrFilters.js';
import { publicAddress, resolvedAddress, withServerKeys } from './installation.js';
import { ENTITY_ID } from './addressable.js';
import { escapeLikePattern } from './pgrest.js';
import { matchWords, rowsOrThrow } from './db/search/text.js';
import { hasReputation } from './reputation.js';
import { ACTIVE_REQUEST_STATUSES, TERMINAL_REQUEST_STATUSES, COMPLETED_STATUSES, REQUEST_PAGE_SIZE, REQUEST_PAGE_MAX, CURSOR_TIMESTAMP_RE, startOfTodayUtc, type RequestCounts, type RequestPageCursor } from './requestStates.js';
import { readToolAudience, toolAudienceWords, toolVisibleTo } from './toolAudience.js';
import { ServiceRequestStatus, type ClientHistory, type DutyBoard, type ExternalTool, type HydratedServiceRequest, type ListMeta, type RequestHistoryEntry, type User } from '../types.js';
import { listMetaOf } from './listMeta.js';
import { NOTICE_PAST_CAP, NOTICE_UP_CAP, noticeAudiencesOf, noticeAudiencesOfTier } from './orgNotices.js';
import { roleGrantsOf } from './officeGrants.js';
// The request caution check. Outside the barrel (never re-exported from here).
import { readClientHasHistory, readDetailCaution, readWindowAssessments, type CautionViewer } from './db/requestCaution.js';
import { withholdUnseenOperationLinks } from './db/opLinkVisibility.js';
import { readCautionPartner } from './db/alliances/reads/cautionPartner.js';
import { readAwayUntil } from './db/absences.js';
import { priorityPartnersNow } from './db/alliances/priority.js';
import { permissionSatisfied } from './permissionImplications.js';
import { memberSettingsOf } from './settingsKeys.js';
import { requestFeeStateOf } from './db/requestFee.js';

const log = baseLog.child({ module: 'db.barrel' });

// Re-export everything from modules
export { supabase, handleSupabaseError, getSystemRoles, isClientCaller, isClientCallerFailClosed, hasFeature, getOrgFeatures, invalidateFeatureCache, isGovernmentEnabled, invalidateGovernmentEnabledCache, isModuleOn, broadcastToOrg };
export { isClientCallerFailOpen, placedClientRoleId } from './db/common.js';
export * from './db/users.js';
export * from './db/duty.js';
// crews, the board's elements and what a membership's end leaves behind.
export * from './db/dutyCrews.js';
// Watches (the rota, claims, the gap) and the cover read.
export * from './db/dutyWatches.js';
export * from './db/dutyCover.js';
export * from './db/requests.js';
export * from './db/ops.js';
// The centre's Past: every Concluded operation the viewer reads, a page at a time.
export * from './db/opsPast.js';
export * from './db/operation-templates.js';
export * from './db/intel.js';
export * from './db/hr.js';
export * from './db/system.js';
// Branding's one identity (the save, the move's Undo and Done, the `branding_face` read).
export { readBrandingFace, saveBrandIdentity, undoBrandingMove, dismissBrandingMove } from './db/brandIdentity.js';
export * from './db/secretRotation.js';
export * from './db/platform.js';
export * from './db/wiki.js';
export * from './db/seeder.js';
export * from './db/organizations.js';
export * from './db/fleet.js';
export * from './db/fleetBookings.js';
// The fleet register: its writers, the booking requests, berths and the reads (the projection, the history and the
// notices stay behind them: lib/db/fleetFilters.ts, fleetHistory.ts, fleetNotices.ts).
export * from './db/fleetRegister.js';
export * from './db/fleetRequests.js';
export * from './db/fleetBerths.js';
export * from './db/fleetReads.js';
export * from './db/fleetReadiness.js';
// The RUN co-owner grants (the dispatcher's deputy bypass reads hasLiveRunGrant).
export * from './db/opGrants.js';
export * from './db/opAwards.js';
export * from './db/alliances.js';
export * from './db/diplomacy.js';
export * from './db/government.js';
export * from './db/marketplace.js';
export * from './db/finances.js';
export * from './db/quartermaster.js';
export * from './db/places.js';
// v16 Events EA.
export * from './db/events.js';
export * from './db/eventAllies.js';
export * from './db/eventsPublic.js';
export * from './db/eventsGone.js';
export * from './db/warehouse.js';
// The logistics spine.
export * from './db/stockLevels.js';
export * from './db/eras.js';
export * from './db/qRecord.js';
export * from './db/logisticsLedger.js';
export * from './db/logisticsWork.js';
export * from './db/locations.js';
export * from './db/public.js';
export * from './db/notifications.js';
export * from './db/academy.js';
// A move to the Client role closes Academy work (the portal's platform:set_user_role reaches it here).
export { academyMemberGone } from './db/academy/gone.js';
// The build side's actions (requirements, lesson links, the delivery change, watches).
export { setCourseRequirements, linkLessonOutcome, setCourseDelivery, watchCourse, unwatchCourse } from './db/academy/build.js';
// The run side's actions (the answer, attendance, the nudge, Run it again; the column and Clear).
export { confirmAttendance, setAttendance, nudgeUnconfirmed, cloneSession } from './db/academy/runs.js';
export { saveLessonNote, deleteLessonNote } from './db/academy/notes.js';
export { assessOutcomesBulk, clearOutcomes, certifyEnrollmentsBulk, awardCompleted } from './db/academy/verdicts.js';
export * from './db/blueprints.js';
export * from './db/bans.js';
export * from './db/permissionHolders.js';
// Office grants, live: the acting user's resolution, the office half of "who holds P", and the policy.
export * from './db/officeGrants.js';
export * from './db/officeGrantPolicy.js';
export * from './db/tenantNotices.js';
export * from './db/releaseNotices.js';
export * from './db/rolesEditor.js';
export * from './db/comms.js';
// The floor in bulk (voice_nets, the unit-lead door) and the voice records (voice_inbox, answers).
// lib/db/commsBoard.ts is deliberately NOT here: it reads LiveKit through lib/radio.ts, which reaches the
// barrel through lib/secrets.ts — api/actions/comms.ts imports it directly.
export * from './db/commsHear.js';
export * from './db/commsVoice.js';
// The comms log's writer and readers (no LiveKit read, so it may sit in the barrel).
export * from './db/commsLog.js';
export * from './db/memberRecord.js';
export * from './db/memberProfiles.js';
export * from './db/absences.js';
export * from './db/unitPage.js';
export * from './db/personnelChanges.js';
// Recording a departure, and the owed work it raises and resolves.
export * from './db/departure.js';
export * from './db/departureNotices.js';
export * from './db/eam.js';
// The admin console's server.
export * from './db/structure.js';
export * from './db/structureMeets.js';
export * from './db/purge.js';
export * from './db/console.js';
export * from './db/consoleAnalytics.js';
// The People Ops reads (one file per reader).
export * from './db/peopleOpsReads/index.js';

// --- STATE AGGREGATION ---

// ---------------------------------------------------------------------------
// LIST CAPS
//
// The readers below back the `main` subset and the boot bundle: the payload EVERY
// authenticated member receives on dashboard load and re-fetches on every
// user_update / settings_update / features_update realtime signal. That makes them
// the most-executed list reads in the product, and every one of them ran unbounded
// on the shared, RLS-bypassing service-role pool.
//
// A cap here is a BACKSTOP against a runaway scan, NOT a page size — none of these
// lists has a paging UI, so a truncated result is a WRONG ANSWER (a member missing
// from the mention picker, a rank_id that resolves to no rank, a Discord role that
// renders as unmapped), not merely a short list. Two consequences, both deliberate:
//   1. every cap is sized an order of magnitude above the largest org the product
//      can plausibly hold, so truncation should never occur in practice; and
//   2. saturation is LOGGED (warnIfSaturated) rather than swallowed, because a
//      silent cap is indistinguishable from a small org.
// Each capped query also carries a TOTAL order (a trailing unique `id`), so the
// window that survives the cap is deterministic and repeatable rather than an
// arbitrary subset that reshuffles between fetches.
// ---------------------------------------------------------------------------

// The whole-roster cap (ROSTER_CAP) lives beside its keyset-paged reader, readRosterWindow in
// lib/db/users.ts: the roster is the one list here that is PAGED past PostgREST's 1,000-row
// response ceiling rather than cut by it.

// The org's reference lists carry their caps in ORG_LISTS (lib/db/orgLists.ts).

/** Admin-curated external tool links. Real orgs configure a handful; 500 is a backstop. */
const EXTERNAL_TOOL_CAP = 500;

/** Newest N service requests (unchanged bound — see getRequestsState). */
const REQUEST_LIST_CAP = 200;

/**
 * One log line when a capped list came back FULL, i.e. the payload is incomplete.
 *
 * Fields carry only the org id, the list name and counts — never row content or any
 * identifier beyond the org.
 */
function warnIfSaturated(list: string, rows: unknown[] | null | undefined, cap: number, organizationId: string): void {
    const returned = rows?.length ?? 0;
    if (returned < cap) return;
    log.warn('list cap saturated — payload is TRUNCATED', { list, cap, returned, organizationId });
}

/**
 * The reads one answer (the boot, `main`) makes once and hands down, so nothing under it reads the same row again. Each is
 * that answer's own promise, never kept past it.
 */
export interface SharedReads {
    /** The org's settings blob, its secrets still sealed. */
    settings?: Promise<system.SettingsBlob>;
    /** The duty board of this answer's viewer. */
    duty?: Promise<DutyBoard>;
    /** The org's reference lists, all in one statement (null: each is read alone). */
    lists?: Promise<OrgListsRead | null>;
}

/**
 * A reference list's slice: its key only when its read answered. A list whose combined read and the one read alone both
 * failed is off the answer, never `[]`, so a tab keeps the one it holds and draws no org as having none.
 */
function listSlice<K extends string, R, T>(key: K, read: { data: R[] | null; error: unknown }, map: (row: R) => T, organizationId: string): Partial<Record<K, T[]>> {
    if (read.error || !read.data) {
        log.warn('a reference list could not be read; its key is omitted', { organizationId, list: key });
        return {};
    }
    return { [key]: read.data.map(map) } as Record<K, T[]>;
}
const asRead = <T>(row: T): T => row;

/**
 * THE one on-duty reading for this answer: the board's own count when it read one (the same rule, so it is the same figure).
 * A board that could not be read lends nothing: the reading is then taken by itself; `unknown` when it could not be either.
 */
async function dutyReadingFor(organizationId: string, duty: Promise<DutyBoard> | undefined): Promise<Awaited<ReturnType<typeof getDutyReading>>> {
    const board = duty ? await duty.catch(() => null) : null;
    return board && !board.unknown ? { mode: board.mode, onDutyCount: board.onDutyCount } : getDutyReading(organizationId);
}

/** The org's plan, its module switches and the suspend / lock verdict, as `main` and its config part carry them (`orgMeta`). */
export interface OrgMetaRead {
    memberCount: number; pricingTier: string; subscriptionStatus: string; memberLimit: number | null;
    features: Record<string, any>; gracePeriodEndsAt: string | null;
    suspended: boolean; isLocked: boolean; lockedSince: string | null;
    clientRoleId: number | null;
}

/**
 * `orgMeta`, ONE reading for `main` and for its config part (getMainConfigState), so the two cannot drift. The org's row rides
 * the combined lists statement when the answer made one (`listsRead`), else it is read alone; the verdict is the cached
 * enforcement snapshot. A failed read of either leaves it null (the client keeps the one it holds), never an invented lock.
 */
async function orgMetaOf(organizationId: string, listsRead: Promise<OrgListsRead | null> | null, enforcementRead: Promise<Awaited<ReturnType<typeof getOrgEnforcement>>>): Promise<OrgMetaRead | null> {
    let orgMeta: OrgMetaRead | null = null;
    // The combined read carries the row's own fields; without it the row is read alone.
    // member_count / over_cap_grace_until are NOT read here any more — they come from
    // the getOrgEnforcement snapshot below.
    const carried = (await listsRead)?.org;
    const { data: orgRow, error: orgRowError } = carried ? { data: carried, error: null } : await supabase
        .from('organizations')
        .select('pricing_tier, subscription_status, features')
        .eq('id', organizationId)
        .single();
    // Log loudly when this fails — silent failures here strand the
    // client with no orgMeta, which manifests as features/toggles that
    // appear to "do nothing" (server saves, but the client never gets
    // the refreshed payload back). Most common cause: a deploy that
    // references a new column before its migration has been run.
    if (orgRowError) {
        log.error('orgmeta fetch failed', { organizationId, err: orgRowError });
    }
    if (orgRow) {
        // The suspend / post-grace-lock verdict is SERVER-derived, from the same
        // cached read the dispatcher gates writes on (getOrgEnforcement), so the
        // overlay the client shows and the 403 the client gets can never disagree.
        // A failed enforcement read leaves orgMeta null — the existing "no orgMeta"
        // degradation — rather than inventing a lock (or a clean bill) from a blip;
        // the write gate itself refuses independently (503) on the same failure.
        let enforcement;
        try {
            enforcement = await enforcementRead;
        } catch (e) {
            log.error('orgmeta enforcement read failed', { organizationId, err: e });
        }
        if (enforcement) {
            // The system Client role id: the browser picks WHICH app to render from
            // the same fact the server's client boundary reads (isClientCaller), never
            // from the name-derived tier — a member on a permission-light custom role
            // derives to the Client tier and must still get the member shell. Cached
            // with the other system roles.
            const sysRoles = await getSystemRoles(organizationId);
            // memberCount / memberLimit / gracePeriodEndsAt come from the SAME
            // snapshot as isLocked, so the overlay's "N / cap" and its lock state
            // are always one coherent verdict, never a fresh count beside a cached
            // lock (or vice versa) inside the 15s enforcement TTL.
            orgMeta = {
                clientRoleId: sysRoles?.client?.id ?? null,
                memberCount: enforcement.memberCount,
                pricingTier: orgRow.pricing_tier || 'free',
                subscriptionStatus: orgRow.subscription_status || 'active',
                memberLimit: enforcement.memberLimit,
                features: orgRow.features || {},
                gracePeriodEndsAt: enforcement.graceUntil,
                suspended: enforcement.suspended,
                isLocked: enforcement.locked,
                lockedSince: enforcement.lockedSince,
            };
        }
    }
    return orgMeta;
}

/** The duty reading's slice of an answer (`dutyMode`, `onDutyCount`): off the answer when it could not be taken. */
async function dutySliceOf(dutyRead: Promise<Awaited<ReturnType<typeof getDutyReading>>>) {
    const reading = await dutyRead;
    return reading.unknown ? {} : { dutyMode: reading.mode, onDutyCount: reading.onDutyCount } as const;
}

/**
 * `main`'s config part: what a settings or module-switch save moves, and nothing of the roster or the reference lists.
 * `settings_update` and `features_update` read this instead of the whole of `main`: the org's row (its plan and switches, one
 * statement), the cached verdict and system roles, and the duty reading; the settings blob, the duty board and the notices
 * are api/query.ts's, as for `main`. No `users`, no `usersMeta`, no `rosterUnread` and no list key ride, so the client keeps
 * the roster and the lists it holds (contexts/MembersContext.tsx isRosterRead). A save that moves a roster embed or a list (a
 * rank, a unit, a role) signals `reference_update` or `user_update`, which read the whole.
 */
export async function getMainConfigState(organizationId?: string, shared: Pick<SharedReads, 'duty'> = {}) {
    if (!organizationId) throw new Error('getMainConfigState: organizationId is required');
    const dutyRead = startRead(() => dutyReadingFor(organizationId, shared.duty));
    const enforcementRead = startRead(() => getOrgEnforcement(organizationId));
    const orgMeta = await orgMetaOf(organizationId, null, enforcementRead);
    return { ...(await dutySliceOf(dutyRead)), orgMeta };
}

/**
 * Which of a bundle's slices this viewer's projection takes off (api/query.ts bundleSlicesDeniedTo, the projection's own
 * rule), so they are never read: the roster (`users`, `usersMeta`), the operations list and its templates, the People Ops
 * slice. A slice not named is read. A promise, so a read that does not wait for the verdict starts at once. Pass 7: the
 * boot's Discord slice the same way, `discord` (the synced role names and the mapping: a Client, or neither
 * admin:config:discord nor admin:broadcast:eam) and `discordMappings` (the mapping alone: no admin:config:discord). A
 * skipped slice's lists leave the boot's combined lists read with its reader (getState), so none is ever read alone.
 */
export interface BundleSkips { roster?: boolean; operations?: boolean; hr?: boolean; discord?: boolean; discordMappings?: boolean }

/**
 * The boot's combined lists for this verdict: BOOT_LISTS less the lists of each slice it skips (their readers are skipped too),
 * the vacancies whole only for a viewer who reads them whole (the Open ones' narrow rows otherwise, the list getHRState takes
 * from this read).
 */
export function bootListsFor(s: BundleSkips, wholeVacancies = false): OrgListKey[] {
    const off = new Set<OrgListKey>([
        ...(s.hr ? HR_SLICE_LISTS : []),
        ...(s.discord ? ['synced_discord_roles', 'rank_mappings'] as const : []),
        ...(s.discordMappings ? ['rank_mappings'] as const : []),
    ]);
    return BOOT_LISTS.filter((k) => !off.has(k)).map((k) => (k === 'hr_job_postings' ? vacancyListKey(wholeVacancies) : k));
}
/** The People Ops slice's lists (getHRState reads them; nothing else in the boot does). */
const HR_SLICE_LISTS: readonly OrgListKey[] = ['personnel_positions', 'hr_interview_templates', 'hr_job_postings'];

export async function getMainState(organizationId?: string, shared: Pick<SharedReads, 'duty' | 'lists'> = {}, skip: BundleSkips | Promise<BundleSkips> = {}, viewer?: User | null) {
    // Fail closed: under the service-role key a missing org id silently drops the
    // .eq('organization_id') filters below and returns every tenant's data.
    if (!organizationId) throw new Error('getMainState: organizationId is required');
    // Use the lite query for bulk roster fetch — heavy nested fields
    // (limiting_markers, certifications, commendations, conductRecord) are only
    // read in admin/personal detail views and award modals, which lazy-load via
    // the user_detail query target (see api/query.ts) and DataContext.fetchUserDetail.
    // Cuts main-subset payload by ~60% on orgs with active personnel records.
    //
    // The roster is read by readRosterWindow (lib/db/users.ts): keyset-paged past PostgREST's 1,000-row response ceiling
    // up to ROSTER_CAP, with its own honest meta. The eleven reference lists and the org's own row are ONE statement
    // (lib/db/orgLists.ts), the boot's shared with its other lists; each list is read alone, under its own rule, when
    // that statement could not answer.

    // Who is away today, by member, beside the roster. A failed read is logged and leaves the roster without the away
    // line (null below), never a failed boot and never a roster that claims nobody is away. A viewer whose projection
    // takes the roster off (a Client, a member with no staff permission) is read no roster.
    const rosterWanted = Promise.resolve(skip).then((s) => !s.roster);
    const awayRead = rosterWanted.then((wanted) => wanted ? readAwayUntil(organizationId) : null).catch((err: unknown) => {
        log.warn('away read failed; the roster ships without the away line', { organizationId, err });
        return null;
    });
    // The duty reading and the suspend / lock verdict (cached) are out with the lists; each is judged where it is used.
    const dutyRead = startRead(() => dutyReadingFor(organizationId, shared.duty));
    const enforcementRead = startRead(() => getOrgEnforcement(organizationId));
    // The roster reads what its viewer (the strip's requester below and in api/query.ts) may be sent, and the viewer's own row
    // takes what only they read from their own record (lib/db/users.ts rosterPlanFor). No viewer: the widest select.
    const rosterPlan = users.rosterPlanFor(organizationId, viewer);
    // The combined lists read carries the roster's roles' grants when this answer reads a roster (no statement of their own).
    const listsRead = shared.lists ?? rosterWanted.then((wanted) => readOrgLists(organizationId, MAIN_LISTS, { rosterGrants: wanted }));
    const [
        roster,
        ranks,
        units,
        roles,
        locations,
        specializations,
        certifications,
        commendations,
        radioChannels,
        serviceTypes,
        securityClearances,
        limitingMarkers
    ] = await Promise.all([
        rosterWanted.then((wanted) => wanted ? users.readRosterWindow(organizationId, { grants: listsRead.then((l) => l?.rosterRoleGrants), plan: rosterPlan }) : null),
        orgList(organizationId, 'ranks', listsRead),
        orgList(organizationId, 'units', listsRead),
        orgList(organizationId, 'roles', listsRead),
        orgList(organizationId, 'locations', listsRead),
        orgList(organizationId, 'specialization_tags', listsRead),
        orgList(organizationId, 'certifications', listsRead),
        orgList(organizationId, 'commendations', listsRead),
        orgList(organizationId, 'radio_channels', listsRead),
        // Read as the other lists are: a failed read leaves its key off, never an empty list. system.getServiceTypes and its
        // siblings stay lenient for their other callers.
        orgList(organizationId, 'service_types', listsRead),
        orgList(organizationId, 'security_clearances', listsRead),
        orgList(organizationId, 'security_limiting_markers', listsRead)
    ]);
    // A cap that fires silently is the failure mode this whole block exists to avoid:
    // a truncated reference list looks like "that rank was deleted" rather than an error.
    // Report the moment any of these comes back full — it means the payload is INCOMPLETE.
    // (The roster warns from readRosterWindow, and says so on the wire as usersMeta.)
    warnIfSaturated('ranks', ranks.data, ORG_LISTS.ranks.cap, organizationId);
    warnIfSaturated('units', units.data, ORG_LISTS.units.cap, organizationId);
    warnIfSaturated('roles', roles.data, ORG_LISTS.roles.cap, organizationId);
    warnIfSaturated('locations', locations.data, ORG_LISTS.locations.cap, organizationId);
    warnIfSaturated('specialization_tags', specializations.data, ORG_LISTS.specialization_tags.cap, organizationId);
    warnIfSaturated('certifications', certifications.data, ORG_LISTS.certifications.cap, organizationId);
    warnIfSaturated('commendations', commendations.data, ORG_LISTS.commendations.cap, organizationId);
    warnIfSaturated('radio_channels', radioChannels.data, ORG_LISTS.radio_channels.cap, organizationId);
    // Fetch org metadata (member count, pricing tier, subscription status, feature flags, over-cap grace)
    const orgMeta = await orgMetaOf(organizationId, listsRead, enforcementRead);

    // The roster rides WITH its meta or not at all. Never a 500 of the boot. Each member away today
    // carries the last day of the spell (awayUntil), a roster-safe field.
    const awayUntil = await awayRead;
    const withAway = <U extends { id: number }>(u: U): U => {
        const until = awayUntil?.get(u.id);
        return until ? { ...u, awayUntil: until } : u;
    };
    // A roster not read leaves no key at all: the projection would have taken `users` off, and nothing failed.
    const rosterSlice = roster === null
        ? {}
        : roster.failed
        ? { rosterUnread: true as const }
        : { users: users.ownRowFromViewer(roster.rows.map(toUser).filter(Boolean) as User[], viewer, rosterPlan).map(withAway), usersMeta: roster.meta };

    // THE one on-duty reading, so a caller with no roster entitlement can still answer "is
    // anyone on duty?" — the only thing the Client request flow asks of `users`. Without
    // it, projecting the roster away would silently take request creation offline for
    // every Client, which is their ONLY entitled flow. `dutyMode` rides beside it because
    // mode off changes the words ("the org does not run shifts"), not just the number.
    //
    // Shared with the `duty` subset (api/query.ts → getDutyBoard) so the two cannot drift. A reading that could not be taken
    // is omitted: the board beside it says `unknown`, and an absent key keeps what the tab holds.
    const dutySlice = await dutySliceOf(dutyRead);

    return {
        ...rosterSlice,
        ...dutySlice,
        ...listSlice('ranks', ranks, toRank, organizationId),
        ...listSlice('units', units, toUnit, organizationId),
        ...listSlice('roles', roles, asRead, organizationId),
        ...listSlice('locations', locations, asRead, organizationId),
        ...listSlice('specializationTags', specializations, toSpecializationTag, organizationId),
        ...listSlice('certifications', certifications, toCertificationRef, organizationId),
        ...listSlice('commendations', commendations, toCommendation, organizationId),
        ...listSlice('radioChannels', radioChannels, asRead, organizationId),
        ...listSlice('serviceTypes', serviceTypes, toServiceTypeConfig, organizationId),
        ...listSlice('securityClearances', securityClearances, asRead, organizationId),
        ...listSlice('limitingMarkers', limitingMarkers, (m) => ({ id: m.id, name: m.name, code: m.code, description: m.description, syncRestricted: m.sync_restricted || false }), organizationId),
        orgMeta
    };
}

// Hydrated service-request select: the base columns toServiceRequest reads plus
// its embeds. Typed `: string` so the typed client infers loosely and the embed
// mapper needs no cast. organization_id/notes/discord_message_id intentionally omitted.
//
// Door / queued_reason / stood_down_reason / operation_id and the four stamps ride the same
// select. The responders embed carries no role_id / rank_id: nothing rendered them (`rank`
// was never populated), and the client projection reduces responders to an identity anyway.
//
// The CLIENT embed reads `role_id` only to decide whether its `reputation` rides:
// projectClientReputation keeps the score for a filer on the org's system Client ROLE ID and
// strips `roleId` from every row, so the role id never leaves the server.
const SERVICE_REQUEST_SELECT: string = `
    id, client_id, unregistered_client_rsi_handle, service_type, location, description, status, urgency, threat_level, lead_responder_id, created_at, updated_at, uec_earned, medigel_consumed, client_rating, client_feedback, rated, party_info, secondary_client_handles,
    door, queued_reason, stood_down_reason, operation_id, triaged_at, accepted_at, closed_at, rating_dismissed_at,
    partner_org_id,
    client:users!service_requests_client_id_fkey(id, name, avatar_url, rsi_handle, reputation, role_id, created_at),
    request_responders(
        element_id, crew_callsign,
        user:users!request_responders_user_id_fkey(id, name, avatar_url, rsi_handle)
    ),
    statusHistory:status_history(
        status, updated_at, note, client_visible,
        updated_by:users!status_history_updated_by_fkey(id, name, avatar_url)
    )
`;

// The viewer shape these two readers need (db.getUserById → toUser). The scope
// predicates live in ./db/requestScope.js so lib/db/intel.ts's dossier slice can reuse
// them without an import cycle — see that file for why the perm list is shared.
export type { RequestViewer } from './db/requestScope.js';

/**
 * Blank the free-text client feedback for a viewer without `request:view:feedback`.
 *
 * SERVICE_REQUEST_SELECT carries client_feedback because Dispatchers legitimately read
 * it on the same fetch, so the column stays in the select and the field is dropped from
 * the MAPPED output instead. Applied identically by the list and the by-id reader (the
 * read-parity rule this file already follows for the row scope) so the detail fetcher
 * cannot be used to read a field the list hid.
 *
 * `clientRating` is deliberately untouched — the request detail, the dispatch console's rows and
 * the Client's own request screens read the numeric rating with no perm check, so only the
 * free-text column moves.
 *
 * The one other reader is the request's own client: the words are theirs, written with their own
 * rating, and they read them back on their own request only. The test is the row's `clientId`
 * against the viewer's server-derived id, so another Client, a member without the perm, or a
 * responder on the row still read nothing.
 */
function scopeRequestFeedback<T extends { clientFeedback?: string; clientId?: number | null }>(req: T, canView: boolean, viewerId: unknown): T {
    if (canView || req.clientFeedback === undefined) return req;
    if (typeof viewerId === 'number' && Number.isInteger(viewerId) && req.clientId === viewerId) return req;
    return { ...req, clientFeedback: undefined };
}

/**
 * The wire identity of a member on a client's request — who is coming, nothing about
 * them. Typed as User because the request shape says User; the three fields are the
 * whole object on the wire (JSON drops nothing else because nothing else is set).
 */
function toWireIdentity(u: User): User {
    return { id: u.id, name: u.name, avatarUrl: u.avatarUrl } as User;
}

/**
 * "The client thread shows movements, not internals"; as a SERVER fact, not a component
 * gate. For a viewer who does not work the board (a Client on their own request, a
 * responder without a board perm).
 *
 *   - history keeps only the rows written to be shown (`client_visible`): transitions and
 *     notes addressed "to the client". An internal note is ABSENT — not blurred, not
 *     counted — so its text never reaches the browser at all;
 *   - the member behind each movement, the responders and the lead reduce to { id,
 *     name, avatarUrl }: "never … a rank, a roster, or anyone's duty state by name" —
 *     no rsiHandle, no roleId / rankId, no reputation.
 *   - the client history and the window's client history flag are staff readings about the
 *     client and never travel to the client (the readers only compute them for board
 *     viewers, and this projection drops them again so a future caller cannot forget). The
 *     caution check is decorated AFTER this projection under its own gate
 *     (lib/db/requestCaution.ts: intel:view, never the requester or a Client), so a
 *     responder holding intel:view keeps theirs.
 *
 * Applied identically by getRequestsState and getRequestDetail (read parity, like the row
 * scope and scopeRequestFeedback): a detail fetcher that returns a note the list hid is a
 * slower leak. A board viewer's row is returned untouched.
 */
export function projectRequestForViewer(req: HydratedServiceRequest, viewer: RequestViewer, clientRoleId?: number | null): HydratedServiceRequest {
    if (canReadRequestBoard(viewer, clientRoleId ?? null)) return seesResponderElements(viewer, clientRoleId) ? req : withoutResponderElements(req);
    const history: RequestHistoryEntry[] = (req.statusHistory || [])
        .filter(h => h.clientVisible === true)
        .map(h => ({ ...h, updatedBy: h.updatedBy ? toWireIdentity(h.updatedBy) : undefined }));
    const rest: HydratedServiceRequest = { ...req };
    // The client's history with the org is the board's reading about them — a client never
    // reads a count of themselves, and a responder without a board perm reads no more than
    // the client does.
    delete rest.clientHistory;
    delete rest.clientHasHistory;
    // The operation a crew attached is the org's own linkage; the client's thread does not
    // show it and a Client cannot open it.
    delete rest.operationId;
    // The element and callsign a crew was tasked under are the board's (tests/requestClientProjection).
    delete rest.responderElements;
    return {
        ...rest,
        assignedMembers: (req.assignedMembers || []).map(toWireIdentity),
        leadResponder: req.leadResponder ? toWireIdentity(req.leadResponder) : undefined,
        statusHistory: history,
    };
}

/**
 * A request's element ids and callsigns ride only to a board viewer who is not on the org's Client ROLE ID, whatever that
 * role holds; the Client role not placed (null, or a caller that passed none) sends nobody's (fail closed). The board's
 * crews are withheld from a Client the same way (lib/db/dutyCrews.ts seesElements).
 */
function seesResponderElements(viewer: RequestViewer, clientRoleId: number | null | undefined): boolean {
    if (typeof clientRoleId !== 'number') return false;
    const roleId = (viewer as { roleId?: number | null } | null | undefined)?.roleId;
    return roleId !== clientRoleId;
}

function withoutResponderElements(req: HydratedServiceRequest): HydratedServiceRequest {
    if (req.responderElements === undefined) return req;
    const rest = { ...req };
    delete rest.responderElements;
    return rest;
}

/**
 * The band's score rides a request only when the filer is on the org's system Client ROLE ID (never
 * the derived tier). A member who filed has no score on the wire, an unknown Client role (`null`)
 * sends nobody's, and the embed's `roleId`, read only to decide this, never leaves.
 */
export function projectClientReputation(req: HydratedServiceRequest, clientRoleId: number | null): HydratedServiceRequest {
    if (!req.client) return req;
    const { reputation, roleId, ...identity } = req.client;
    const keep = clientRoleId !== null && roleId === clientRoleId && hasReputation(reputation);
    return { ...req, client: (keep ? { ...identity, reputation } : identity) as User };
}

/**
 * The org's system Client ROLE ID for projectClientReputation, or null when it cannot be read
 * (cached with the other system roles). A failed read is logged and fails closed: no score rides.
 */
async function requestClientRoleId(organizationId: string): Promise<number | null> {
    try {
        const id = (await getSystemRoles(organizationId))?.client?.id;
        return typeof id === 'number' ? id : null;
    } catch (err) {
        log.warn('the Client role id could not be read — no client score on requests', { organizationId, err });
        return null;
    }
}

// Cap the responder-scope prefetch: it feeds an `id.in.(…)` filter, so an
// unbounded list would build an unbounded filter string.
//
// 200 is NOT a free parameter — each id costs ~37 bytes in the PostgREST request URL,
// so this cap is already ~7.4KB of query string and raising it materially risks the
// proxy's URI limit (a 414 would break the board outright, which is worse than a short
// scope). Bounding it properly means restructuring the two-step into a join, which the
// `or(client_id, id.in(…))` union prevents — so instead the truncation is made LOUD.
const RESPONDER_SCOPE_CAP = 200;
// A request id is `SR-` + six base-36 characters (generateRequestId, lib/db/requests.ts),
// NOT a uuid. The filter below used to test a uuid shape, so the responder widening
// resolved to [] for every non-board viewer in production — the same wrong assumption
// 1c fixed for addresses; this reads the one shape declared there. Fail-closed by
// construction: an id that matches neither is dropped, never interpolated.
const REQUEST_ID_RE = ENTITY_ID.request.re;

/** PostgREST/Postgres "column does not exist" — tolerated only for the deploy window
 *  between shipping a column-reading change and running its migration. */
function isMissingColumnError(e: { code?: string } | null): boolean {
    return e?.code === '42703';
}

/**
 * Request ids the viewer is assigned to as a responder. Not org-scoped on its own — the
 * caller's query is, so a foreign id simply matches nothing. `saturated` is true when the
 * cap was reached: the scope may then be missing older assignments, and the window built
 * on it must not claim to be whole. It is the viewer's OWN scope, so the bit says nothing
 * about anyone else's rows.
 */
async function responderRequestIds(viewerId: number): Promise<{ ids: string[]; saturated: boolean }> {
    // RECENCY-ORDERED. request_responders was a bare (request_id, user_id) junction with
    // no timestamp, so the only total order available was `request_id` — deterministic,
    // but arbitrary with respect to AGE. `request_id` stays as the tiebreak, keeping the
    // order total.
    const primary = await supabase.from('request_responders')
        .select('request_id')
        .eq('user_id', viewerId)
        .order('created_at', { ascending: false })
        .order('request_id', { ascending: true })
        .limit(RESPONDER_SCOPE_CAP);

    let data = primary.data;
    let error = primary.error;

    if (error && isMissingColumnError(error)) {
        // DEPLOY-WINDOW FALLBACK ONLY — see the same pattern in verifyApiKey. If this
        // code lands before the migration, fall back to the previous ordering (which is
        // exactly today's behaviour) rather than failing the board outright.
        log.warn('request_responders.created_at absent — responder scope falls back to id order; run v16-upgrade.sql');
        const legacy = await supabase.from('request_responders')
            .select('request_id')
            .eq('user_id', viewerId)
            .order('request_id', { ascending: true })
            .limit(RESPONDER_SCOPE_CAP);
        data = legacy.data;
        error = legacy.error;
    }

    handleSupabaseError({ error, message: 'Failed to resolve responder scope' });
    const saturated = (data?.length ?? 0) >= RESPONDER_SCOPE_CAP;
    if (saturated) {
        log.warn('responder scope cap saturated — scoped request board may omit assignments', {
            cap: RESPONDER_SCOPE_CAP, userId: viewerId,
        });
    }
    const ids = (data || [])
        .map(r => r.request_id)
        .filter((v): v is string => typeof v === 'string' && REQUEST_ID_RE.test(v));
    return { ids, saturated };
}

/**
 * The honesty of the requests window: the shared ListMeta (types.ts) — `saturated` true when the
 * window came back full OR the viewer's own responder scope hit its cap (the rows are then not
 * the whole scope either way); `oldestIncludedAt` the `created_at` of the oldest row inside the
 * window, or null when it is empty — plus the cursor's second half.
 */
export interface RequestListMeta extends ListMeta {
    /**
     * The id of that same oldest row, or null when the window is empty. Together with
     * `oldestIncludedAt` it is the ALL tab's FIRST page cursor (getRequestsPage): the
     * stamp alone is not a total order, so the client needs the tiebreak too.
     */
    oldestIncludedId: string | null;
}

const ZERO_COUNTS: RequestCounts = { open: 0, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 0 };

/**
 * Each tab's own predicates, beyond the org and the viewer's scope: named once, for the one read of seven aliased counts and
 * for a count read alone.
 */
type TabPredicate = readonly ['eq', string, string] | readonly ['in', string, readonly string[]] | readonly ['null' | 'notNull', string] | readonly ['gte', string, string];
function tabPredicates(now: number): Record<keyof RequestCounts, readonly TabPredicate[]> {
    return {
        open: [['in', 'status', ACTIVE_REQUEST_STATUSES]],
        // FILED vs QUEUED is a facet of Submitted, never an enum value.
        needs_triage: [['eq', 'status', ServiceRequestStatus.Submitted], ['null', 'queued_reason']],
        queued: [['eq', 'status', ServiceRequestStatus.Submitted], ['notNull', 'queued_reason']],
        accepted: [['eq', 'status', ServiceRequestStatus.Accepted]],
        en_route: [['eq', 'status', ServiceRequestStatus.InProgress]],
        // "Today" is the same UTC day for every member of the org; the stamp is
        // closed_at, never updated_at, which a rating or a party edit also bumps.
        closed_today: [['in', 'status', TERMINAL_REQUEST_STATUSES], ['gte', 'closed_at', new Date(startOfTodayUtc(now)).toISOString()]],
        // The whole scope: the only count with no state predicate at all.
        all: [],
    };
}

/** What a count's filters need of a builder. */
interface CountFilters {
    eq(col: string, v: string): this;
    in(col: string, vs: readonly string[]): this;
    is(col: string, v: null): this;
    not(col: string, op: 'is', v: null): this;
    gte(col: string, v: string): this;
}

function applyTabPredicates<Q>(query: Q, predicates: readonly TabPredicate[], prefix = ''): Q {
    let q = query as unknown as CountFilters;
    for (const p of predicates) {
        const col = `${prefix}${p[1]}`;
        if (p[0] === 'eq') q = q.eq(col, p[2]);
        else if (p[0] === 'in') q = q.in(col, p[2]);
        else if (p[0] === 'gte') q = q.gte(col, p[2]);
        else q = p[0] === 'null' ? q.is(col, null) : q.not(col, 'is', null);
    }
    return q as unknown as Q;
}

const COUNT_TABS = Object.keys(ZERO_COUNTS) as (keyof RequestCounts)[];
/** A tab's alias in the one read (never the bare word: `all` and `open` mean things elsewhere). */
const countAlias = (tab: keyof RequestCounts) => `n_${tab}`;
const TAB_COUNTS_SELECT: string = COUNT_TABS.map((tab) => `${countAlias(tab)}:service_requests(count)`).join(', ');
/** The one read says the viewer's scope seven times in its URL: past this length (encoded) the counts are read one by one. */
const COUNT_SCOPE_URL_MAX = 700;

/** The seven counts in one statement, or null when it could not answer every one of them. */
async function countTabsAtOnce(organizationId: string, orFilter: string | null, now: number): Promise<RequestCounts | null> {
    if (orFilter && encodeURIComponent(orFilter).length > COUNT_SCOPE_URL_MAX) return null;
    try {
        const predicates = tabPredicates(now);
        let query = supabase.from('organizations').select(TAB_COUNTS_SELECT).eq('id', organizationId);
        for (const tab of COUNT_TABS) {
            query = applyTabPredicates(query, predicates[tab], `${countAlias(tab)}.`);
            if (orFilter) query = query.or(orFilter, { referencedTable: countAlias(tab) });
        }
        // No inner retries: a failed combined read answers at once, and its fallback (each count read alone) is the retry.
        const { data, error } = await query.retry(false).maybeSingle();
        if (!error && data) {
            const counts: RequestCounts = { ...ZERO_COUNTS };
            for (const tab of COUNT_TABS) {
                const n = (data as unknown as Record<string, Array<{ count?: unknown }> | undefined>)[countAlias(tab)]?.[0]?.count;
                if (typeof n !== 'number') throw new Error('a count did not come back');
                counts[tab] = n;
            }
            return counts;
        }
    } catch {
        // The warn below says it; each count read alone says its own failure.
    }
    log.warn('the request tab counts could not be read in one statement; each is read alone', { organizationId });
    return null;
}

/**
 * The seven tab counts under the SAME scope as the list — the viewer's `.or()` for a row-scoped viewer, the org for a board
 * viewer — so a Client's tab counts are their own and never the org's total. One statement: the org's row with a count per
 * tab, each alias under its own predicates (tabPredicates). When that read cannot answer, seven HEAD counts of the same
 * predicates.
 *
 * Null is "could not tell": a count that could not be read either way is never 0, and the queue then counts the rows it holds
 * (RequestsContext lands only a whole set). The list still arrives: a badge, not the queue.
 *
 * `all` is the seventh: every row in the scope with NO state predicate — the ALL tab's
 * badge and the total the queue's paged tail counts towards ("Rows 1–N of total").
 */
async function countRequestTabs(organizationId: string, orFilter: string | null, now: number): Promise<RequestCounts | null> {
    const atOnce = await countTabsAtOnce(organizationId, orFilter, now);
    if (atOnce) return atOnce;
    const predicates = tabPredicates(now);
    const counts: RequestCounts = { ...ZERO_COUNTS };
    const read = await Promise.all(COUNT_TABS.map(async (tab) => {
        try {
            const scoped = supabase.from('service_requests')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId);
            const { count, error } = await applyTabPredicates(orFilter ? scoped.or(orFilter) : scoped, predicates[tab]);
            if (!error && typeof count === 'number') {
                counts[tab] = count;
                return true;
            }
            log.warn('request tab count failed: the counts are not known', { organizationId, tab, code: error?.code });
        } catch (err) {
            log.warn('request tab count threw: the counts are not known', { organizationId, tab, err });
        }
        return false;
    }));
    return read.every(Boolean) ? counts : null;
}

export interface RequestsState {
    requests: HydratedServiceRequest[];
    /** Null: the counts could not be read (never 0). */
    counts: RequestCounts | null;
    _meta: RequestListMeta;
}

/**
 * The viewer's row scope, resolved ONCE and shared by the window (getRequestsState), its
 * seven counts and every page past it (getRequestsPage) — read parity: a page that ran
 * under a wider scope than the window would be a slower route to the org's board.
 *
 *   - a board viewer's scope is the org: `orFilter` null;
 *   - a non-board viewer is row-scoped to their own requests plus any they respond
 *     to, as ONE `.or()` string the list and every count apply (a count under a
 *     wider scope than the rows would tell a row-scoped viewer how busy the org is).
 *   - null = fail CLOSED, decided BEFORE any query is built: a non-board viewer with no
 *     resolvable identity gets no rows, never the whole org's board.
 * Its request figures run under this same scope, so a row-scoped viewer's numbers are their
 * own and say so.
 */
export async function viewerRowScope(viewer: RequestViewer, organizationId: string): Promise<{ isBoardViewer: boolean; orFilter: string | null; scopeSaturated: boolean } | null> {
    if (!organizationId) throw new Error('viewerRowScope: organizationId is required');
    // The Client role id decides first (requestScope.ts canReadRequestBoard): a Client is row-scoped whatever their role holds.
    const clientRoleId = await requestClientRoleId(organizationId);
    const standing = requestReaderStanding(viewer, clientRoleId);
    const isBoardViewer = standing.board;
    if (isBoardViewer) return { isBoardViewer, orFilter: null, scopeSaturated: false };
    const viewerId = viewer?.id;
    if (typeof viewerId !== 'number') return null;
    // A Client reads only what they asked for: no crew seat opens a request to them (readsOnlyOwnRequests, the by-id read's
    // statement and readsRequest's rule alike).
    if (readsOnlyOwnRequests(standing)) return { isBoardViewer, orFilter: `client_id.eq.${viewerId}`, scopeSaturated: false };
    const { ids, saturated: scopeSaturated } = await responderRequestIds(viewerId);
    const orParts = [`client_id.eq.${viewerId}`];
    if (ids.length > 0) orParts.push(`id.in.(${ids.join(',')})`);
    return { isBoardViewer, orFilter: orParts.join(','), scopeSaturated };
}

/**
 * The one projection chain for a request row on its way to a viewer; applied identically
 * by the window, the page and (in its own order, around the caution match) the by-id
 * reader.
 */
function projectRows(data: unknown[] | null, viewer: RequestViewer, clientRoleId: number | null): HydratedServiceRequest[] {
    const canSeeFeedback = canViewRequestFeedback(viewer, clientRoleId);
    return ((data || []) as unknown as Parameters<typeof toServiceRequest>[0][])
        .map(toServiceRequest)
        .map(r => scopeRequestFeedback(r, canSeeFeedback, viewer?.id))
        .map(r => projectClientReputation(r, clientRoleId))
        .map(r => projectRequestForViewer(r, viewer, clientRoleId));
}

/** The handle a request names its client by: the member's, else the one the walk-in gave. */
const requestClientHandle = (r: Pick<HydratedServiceRequest, 'client' | 'unregisteredClientRsiHandle'>): string =>
    (r.client?.rsiHandle || r.unregisteredClientRsiHandle || '').trim();

/**
 * Decorate the window's rows with the viewer's `assessment` (an intel:view holder, never on their own request, never a
 * Client) and `clientHasHistory` (a board reader, a registered client). lib/db/requestCaution.ts holds both rules; neither
 * read can fail the window (a failure reads not checked / null there).
 */
async function decorateWindowRows(organizationId: string, requests: HydratedServiceRequest[], viewer: RequestViewer, whole: boolean): Promise<void> {
    if (requests.length === 0 || !viewer) return;
    const v = viewer as CautionViewer;
    try {
        const [assessments, history] = await Promise.all([
            readWindowAssessments(organizationId, requests.map((r) => ({ id: r.id, clientId: r.clientId ?? null, handle: requestClientHandle(r) })), v),
            readClientHasHistory(organizationId, requests.map((r) => ({ id: r.id, clientId: r.clientId ?? null, status: r.status })), v, whole),
        ]);
        for (const r of requests) {
            const a = assessments.get(r.id);
            if (a !== undefined) r.assessment = a;
            if (history.has(r.id)) r.clientHasHistory = history.get(r.id) ?? null;
        }
    } catch (err) {
        log.warn('window caution check failed: served without it', { organizationId, err });
    }
}

/**
 * `partnerPriority` on each row stamped at filing (`partner_org_id`) whose partner our org grants partner priority to
 * NOW, read at this moment (a dropped or ended term stops the chip and the order at once; the stamp alone never does).
 * Only for a request:dispatch viewer off the Client ROLE ID (the Client role not placed shows none); the stamp itself
 * never leaves (the mapper drops it). The window, the page and the by-id reader alike (read parity); a failed read
 * serves the rows without it. Nothing of the partner's is read (lib/db/alliances/priority.ts).
 */
async function decoratePartnerPriority(organizationId: string, rows: unknown[], requests: HydratedServiceRequest[], viewer: RequestViewer, clientRoleId: number | null): Promise<void> {
    markPartnerPriority(requests, await readPartnerPriority(organizationId, rows, viewer, clientRoleId));
}

function markPartnerPriority(requests: HydratedServiceRequest[], inForce: ReadonlySet<string>): void {
    for (const r of requests) if (inForce.has(r.id)) r.partnerPriority = true;
}

/** The ids among these rows whose filed partner holds priority now, for this viewer (decoratePartnerPriority). Never throws. */
async function readPartnerPriority(organizationId: string, rows: unknown[], viewer: RequestViewer, clientRoleId: number | null): Promise<Set<string>> {
    const held = new Set<string>();
    if (typeof clientRoleId !== 'number' || !viewer) return held;
    if ((viewer as { roleId?: number | null }).roleId === clientRoleId || !permissionSatisfied(viewer.permissions, 'request:dispatch')) return held;
    const stamped = new Map<string, string>();
    for (const raw of rows as Array<{ id?: unknown; partner_org_id?: unknown }>) {
        if (typeof raw?.id === 'string' && typeof raw.partner_org_id === 'string') stamped.set(raw.id, raw.partner_org_id);
    }
    if (stamped.size === 0) return held;
    try {
        const inForce = await priorityPartnersNow(organizationId);
        for (const [id, partner] of stamped) if (inForce.has(partner)) held.add(id);
    } catch (err) {
        log.warn('partner priority could not be read: served without it', { organizationId, err });
    }
    return held;
}

/** The cursor a newest-first list's LAST row makes, or null when the list is empty. */
function cursorAfter(rows: unknown[]): RequestPageCursor | null {
    const last = rows.length > 0 ? rows[rows.length - 1] as { id?: unknown; created_at?: unknown } : null;
    if (!last || typeof last.created_at !== 'string' || typeof last.id !== 'string') return null;
    return { before: last.created_at, beforeId: last.id };
}

/**
 * The queue: the newest REQUEST_LIST_CAP rows in the viewer's scope, the seven tab counts
 * under that same scope, and `_meta` saying whether the window is the whole story.
 * `now` is injectable so "closed today" is a fixed fact under test (timed things take now).
 */
export async function getRequestsState(organizationId?: string, viewer?: RequestViewer, now: number = Date.now()): Promise<RequestsState> {
    if (!organizationId) throw new Error('getRequestsState: organizationId is required');

    // Row scope for non-board viewers. Fail CLOSED and BEFORE the query is built: no
    // resolvable viewer identity => no rows, rather than the whole org's board.
    const scope = await viewerRowScope(viewer, organizationId);
    if (!scope) {
        return {
            requests: [],
            counts: { ...ZERO_COUNTS },
            _meta: { cap: REQUEST_LIST_CAP, returned: 0, saturated: false, oldestIncludedAt: null, oldestIncludedId: null },
        };
    }
    const { orFilter, scopeSaturated } = scope;

    // Optimized selection to prevent timeouts on large datasets
    let query = supabase.from('service_requests')
        .select(SERVICE_REQUEST_SELECT)
        .eq('organization_id', organizationId);
    if (orFilter) query = query.or(orFilter);

    // Cap unchanged (newest 200 — this one IS a recency window the board is designed
    // around, not a truncation bug). `created_at` alone is not a total order though:
    // two requests created in the same millisecond can swap places between fetches, so
    // the row that falls off the 200 boundary would be arbitrary. `id` breaks the tie.
    const [{ data, error }, counts, clientRoleId] = await Promise.all([
        query
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(REQUEST_LIST_CAP),
        countRequestTabs(organizationId, orFilter, now),
        requestClientRoleId(organizationId),
    ]);

    handleSupabaseError({ error, message: 'Failed to get requests' });
    const rows = data || [];
    const requests = projectRows(rows, viewer, clientRoleId);
    // Partner priority is asked beside the rest and marked after it, as it always was.
    const priority = startRead(() => readPartnerPriority(organizationId, rows, viewer, clientRoleId));
    // Neither reads what the other writes on a row.
    await Promise.all([
        withholdUnseenOperationLinks(organizationId, requests, viewer),
        decorateWindowRows(organizationId, requests, viewer, rows.length < REQUEST_LIST_CAP && !scopeSaturated),
    ]);
    markPartnerPriority(requests, await priority);
    // The window is newest-first, so its last row is the oldest the viewer was shown —
    // and, with its id, the cursor the ALL tab pages on from (getRequestsPage).
    const oldest = cursorAfter(rows);
    return {
        requests,
        counts,
        _meta: {
            cap: REQUEST_LIST_CAP,
            returned: rows.length,
            // A responder whose own scope hit RESPONDER_SCOPE_CAP holds a short window that is
            // still not their whole board.
            saturated: rows.length >= REQUEST_LIST_CAP || scopeSaturated,
            oldestIncludedAt: oldest?.before ?? null,
            oldestIncludedId: oldest?.beforeId ?? null,
        },
    };
}

/**
 * The columns `search:global` matches a request on. Each reaches every viewer of the row: the id, the service, the place,
 * the description and a walk-in's handle. Never the feedback (request:view:feedback's), the history or the party.
 */
export const REQUEST_SEARCH_COLUMNS: readonly string[] = Object.freeze(['id', 'service_type', 'location', 'description', 'unregistered_client_rsi_handle']);
const REQUEST_SEARCH_MAX = 100;

/**
 * What search's hit and the recents' row are drawn from (toRequestSearchRow); the matched columns, the status and the two
 * stamps, the client's handle and who crews it (the hit's "mine"). Each is a field the window's projection sends every reader of
 * the row unchanged, so the lean read answers as the window would, field for field (tests/requestReadsLean.test.ts). Never the
 * history, the feedback, the party, the people's names and faces, or the operation link: no hit shows one, so no link check is
 * read either. A select of its own, so the window's (SERVICE_REQUEST_SELECT) never grows for search.
 */
export const REQUEST_SEARCH_SELECT: string = `
    id, client_id, unregistered_client_rsi_handle, service_type, location, description, status, created_at, updated_at,
    client:users!service_requests_client_id_fkey(rsi_handle),
    request_responders(user_id)
`;

const toSearchRows = (rows: unknown[]): RequestSearchRow[] =>
    (rows as Parameters<typeof toRequestSearchRow>[0][]).map(toRequestSearchRow);

/**
 * The requests in the viewer's scope (the board, or their own and those they respond to: viewerRowScope, resolved before any
 * query) holding every word, newest first, at most `limit`, through REQUEST_SEARCH_SELECT (the window's fields a hit shows).
 * The scope is in the SQL before the cut, so a row the viewer may not read takes no place. `scopeSaturated`: the viewer's own
 * responder scope was cut (the group reads RECENT RECORDS ONLY). A failure throws with its code alone: the PostgREST message
 * can quote the filter, and the filter holds the words.
 */
export async function searchRequestRows(
    organizationId: string, viewer: RequestViewer, words: readonly string[], limit: number,
    window: { since: string | null; before: string | null; involves?: number | null } = { since: null, before: null },
): Promise<{ requests: RequestSearchRow[]; scopeSaturated: boolean }> {
    if (!organizationId) throw new Error('searchRequestRows: organizationId is required');
    const scope = await viewerRowScope(viewer, organizationId);
    if (!scope) return { requests: [], scopeSaturated: false };
    let query = supabase.from('service_requests').select(REQUEST_SEARCH_SELECT).eq('organization_id', organizationId);
    if (scope.orFilter) query = query.or(scope.orFilter);
    query = matchWords(query, REQUEST_SEARCH_COLUMNS, words);
    if (window.since) query = query.gte('created_at', window.since);
    if (window.before) query = query.lt('created_at', window.before);
    // The member who filed it, the party every viewer of the row is shown (projectRequestForViewer keeps it).
    if (typeof window.involves === 'number') query = query.eq('client_id', window.involves);
    const res = await query.order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(Math.min(Math.max(Math.trunc(limit) || 1, 1), REQUEST_SEARCH_MAX));
    return { requests: toSearchRows(rowsOrThrow<unknown>(res, 'the requests searched')), scopeSaturated: scope.scopeSaturated };
}

/**
 * These requests as the viewer's own scope reads them (viewerRowScope, REQUEST_SEARCH_SELECT), for the recents' re-check: a
 * request outside the scope, another org's or none at all is simply absent. A failure throws with its code alone.
 */
export async function readRequestRowsById(organizationId: string, viewer: RequestViewer, ids: readonly string[]): Promise<RequestSearchRow[]> {
    if (!organizationId) throw new Error('readRequestRowsById: organizationId is required');
    const wanted = [...new Set(ids)].filter((id) => typeof id === 'string' && REQUEST_ID_RE.test(id));
    if (wanted.length === 0) return [];
    const scope = await viewerRowScope(viewer, organizationId);
    if (!scope) return [];
    let query = supabase.from('service_requests').select(REQUEST_SEARCH_SELECT).eq('organization_id', organizationId);
    if (scope.orFilter) query = query.or(scope.orFilter);
    const res = await query.in('id', wanted).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(wanted.length);
    return toSearchRows(rowsOrThrow<unknown>(res, 'the requests re-checked'));
}

// The cursor's timestamp shape is CURSOR_TIMESTAMP_RE (lib/requestStates.ts) — the ONE
// const both this reader (throws) and the HTTP edge in api/query.ts (answers 400) assert,
// so the injection boundary cannot drift between them. The value is interpolated VERBATIM
// into the keyset filter below; see the const's comment for why it is shape-checked and
// Date-GATED but never Date-canonicalised.

/** The honesty of one page past the window. */
export interface RequestPageMeta {
    /** The page size actually applied — the caller's ask, clamped to [1, REQUEST_PAGE_MAX]. */
    limit: number;
    returned: number;
    /** The page came back full, so there may be more; a short page is the end of the scope. */
    hasMore: boolean;
    /** The page's LAST row as the next cursor (its `created_at` verbatim, its id), or null when the page is empty. */
    next: RequestPageCursor | null;
}

export interface RequestsPage {
    requests: HydratedServiceRequest[];
    _meta: RequestPageMeta;
}

/**
 * One page of requests STRICTLY OLDER than the cursor, newest first — how the ALL tab
 * reaches past the newest-200 window. Read parity with getRequestsState in every part; the
 * same fail-closed scope (viewerRowScope. What differs is only the window.
 *
 * Keyset, not offset: the cursor is the last row the viewer has (`created_at`, `id`) and
 * the page is everything before it in the SAME total order the window uses
 * (`created_at desc, id desc`) — `created_at < before OR (created_at = before AND id <
 * beforeId)` — so a row inserted while they read never shifts the boundary and a tie on
 * the stamp is broken the same way both sides of it. The keyset rides as a SECOND `.or()`
 * beside the viewer's scope `.or()` (PostgREST ANDs repeated filters).
 *
 * Both cursor halves are shape-checked BEFORE a query is built and thrown on, because
 * they are interpolated into a filter string (fail closed). `before` is additionally
 * Date-GATED: a shape-valid but calendar-impossible stamp (`2026-13-45`, `+99:99`) is
 * refused here rather than sent to Postgres, where the cast error would surface as a
 * 500. A gate, never a canonicaliser — the value still travels verbatim (a Date
 * round-trip drops PostgREST's microseconds and skips a row that ties at the boundary).
 * `limit` is clamped here and never trusted: a non-number is the page size, and nothing
 * over REQUEST_PAGE_MAX reaches the pool.
 */
export async function getRequestsPage(
    organizationId: string | undefined,
    viewer: RequestViewer,
    cursor: RequestPageCursor,
    limit?: number,
): Promise<RequestsPage> {
    if (!organizationId) throw new Error('getRequestsPage: organizationId is required');
    const before = cursor?.before;
    const beforeId = cursor?.beforeId;
    if (typeof before !== 'string' || !CURSOR_TIMESTAMP_RE.test(before) || Number.isNaN(Date.parse(before))
        || typeof beforeId !== 'string' || !REQUEST_ID_RE.test(beforeId)) {
        throw new Error('getRequestsPage: invalid cursor');
    }
    // Stored upper-case and compared as text, so the tiebreak is normalised UP the way
    // the addressable id is (lib/addressable.ts) — a lower-case echo would sort past
    // every real id.
    const tiebreak = ENTITY_ID.request.normalise(beforeId);
    const pageSize = Math.min(Math.max(Math.trunc(Number(limit)) || REQUEST_PAGE_SIZE, 1), REQUEST_PAGE_MAX);

    const scope = await viewerRowScope(viewer, organizationId);
    if (!scope) {
        return { requests: [], _meta: { limit: pageSize, returned: 0, hasMore: false, next: null } };
    }

    let query = supabase.from('service_requests')
        .select(SERVICE_REQUEST_SELECT)
        .eq('organization_id', organizationId);
    if (scope.orFilter) query = query.or(scope.orFilter);
    query = query.or(`created_at.lt.${before},and(created_at.eq.${before},id.lt.${tiebreak})`);

    const [{ data, error }, clientRoleId] = await Promise.all([
        query
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(pageSize),
        requestClientRoleId(organizationId),
    ]);
    handleSupabaseError({ error, message: 'Failed to get requests page' });

    const rows = data || [];
    const requests = projectRows(rows, viewer, clientRoleId);
    // The link check and partner priority together: neither reads what the other writes on a row.
    await Promise.all([
        withholdUnseenOperationLinks(organizationId, requests, viewer),
        decoratePartnerPriority(organizationId, rows, requests, viewer, clientRoleId),
    ]);
    return {
        requests,
        _meta: {
            limit: pageSize,
            returned: rows.length,
            hasMore: rows.length >= pageSize,
            next: cursorAfter(rows),
        },
    };
}

/**
 * getRequestDetail's viewer: the board-scope shape plus the clearance fields the caution
 * match reads. db.getUserById → toUser carries both, so api/query.ts passes currentUser
 * unchanged; a bare { id, permissions } (the tests) still satisfies it.
 */
export type RequestDetailViewer =
    | (NonNullable<RequestViewer> & Partial<Pick<intel.IntelViewerCtx, 'clearanceLevel' | 'limitingMarkers'>>)
    | null
    | undefined;

/**
 * Who a client-history read is about: a registered client by id, else a walk-in by the
 * handle they typed — the same identity the detail view keys its rows on, so the server's
 * count and the window's interim count agree on WHO is being counted.
 */
export type ClientHistorySubject = { clientId: number } | { handle: string };

/**
 * The mean rating is over the NEWEST N ratings the client gave, never an unbounded scan; a
 * client with more rated jobs than this has a mean that is, for any reading the detail
 * makes of it, indistinguishable from the whole.
 */
const CLIENT_RATING_SAMPLE_CAP = 500;

/**
 * The client's history with THIS org, counted by the SERVER over every request the org holds
 * for them, never the newest-200 window the board carries. Four reads, every one org-scoped
 * AND on the subject: three head counts (all / completed / any OTHER close, which is what
 * makes the band not NEW — lib/reputation reputationBand) and one capped list of the ratings
 * they gave. The handle is an EXACT identity, never a pattern; unescaped, a `%` would count
 * every walk-in in the org.
 *
 * `clientRating` is deliberately not perm-gated (see scopeRequestFeedback), so no perm applies
 * here either; WHO may read the result is getRequestDetail's guard (board viewer, never the
 * owner), and projectRequestForViewer drops it for anyone else. Throws on a failed read — the
 * caller serves the detail without the key rather than with a zero that would read as "new".
 */
export async function getClientHistory(organizationId: string | undefined, subject: ClientHistorySubject, requestId: string): Promise<ClientHistory> {
    if (!organizationId) throw new Error('getClientHistory: organizationId is required');
    // One head-count builder per question, each carrying the org scope + the subject.
    const head = () => {
        const q = supabase.from('service_requests')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId);
        return 'clientId' in subject
            ? q.eq('client_id', subject.clientId)
            : q.ilike('unregistered_client_rsi_handle', escapeLikePattern(subject.handle));
    };
    // The newest CLIENT_RATING_SAMPLE_CAP ratings the client gave (a rating is 1–5; 0/null is
    // "not rated" and never enters the mean).
    const ratingsBase = supabase.from('service_requests')
        .select('client_rating')
        .eq('organization_id', organizationId)
        .gt('client_rating', 0)
        .order('created_at', { ascending: false })
        .limit(CLIENT_RATING_SAMPLE_CAP);
    const ratingsQuery = 'clientId' in subject
        ? ratingsBase.eq('client_id', subject.clientId)
        : ratingsBase.ilike('unregistered_client_rsi_handle', escapeLikePattern(subject.handle));

    const [all, completed, otherCloses, ratings] = await Promise.all([
        head(),
        head().in('status', COMPLETED_STATUSES),
        // "History" is a close of ANOTHER request of theirs: this one closing does not make them a returning client.
        head().in('status', TERMINAL_REQUEST_STATUSES).neq('id', requestId),
        ratingsQuery,
    ]);
    handleSupabaseError({ error: all.error, message: 'Failed to count client requests' });
    handleSupabaseError({ error: completed.error, message: 'Failed to count client completions' });
    handleSupabaseError({ error: otherCloses.error, message: 'Failed to count client history' });
    handleSupabaseError({ error: ratings.error, message: 'Failed to read client ratings' });

    const given = (Array.isArray(ratings.data) ? ratings.data : [])
        .map((r) => (r as { client_rating?: unknown }).client_rating)
        .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
    const ratedYou = given.length > 0
        ? Math.round((given.reduce((a, b) => a + b, 0) / given.length) * 10) / 10
        : null;
    return {
        requests: all.count ?? 0,
        completed: completed.count ?? 0,
        ratedYou,
        hasHistory: (otherCloses.count ?? 0) > 0,
    };
}

/**
 * One request by id, as this viewer reads it (`subset=request_detail`, every by-id patch of the window).
 *
 * The Client role id decides first (cached with the system roles), then the row; a viewer the requester rule alone opens
 * requests to (readsOnlyOwnRequests; a Client, or a Client role that cannot be placed) asks for it with their own id in the
 * statement (`client_id`), so another's request matches no row and nothing is built or sent; the answer is the missing one
 * either way. The ONE rule (readsRequest) still judges the row read.
 *
 * Everything after the row starts together, one round trip (the operation link check, the client's history, the caution
 * check, its partner line, the fee and partner priority), each failing alone as it always did; the keys land in the order
 * they always did.
 */
export async function getRequestDetail(organizationId: string | undefined, requestId: string, viewer?: RequestDetailViewer) {
    if (!organizationId) throw new Error('getRequestDetail: organizationId is required');

    // Same row scope as the list above, replicated so the by-id fetcher can't be used
    // to read a row the list would have hidden (read-parity). Returns null — the same
    // shape as "not found" — so the two are indistinguishable to a prober. The Client role id decides first.
    const clientRoleId = await requestClientRoleId(organizationId);
    const standing = requestReaderStanding(viewer, clientRoleId);
    const isBoardViewer = standing.board;
    const ownOnly = readsOnlyOwnRequests(standing);
    const viewerId = viewer?.id;
    if (ownOnly && typeof viewerId !== 'number') return null;
    let query = supabase.from('service_requests')
        .select(SERVICE_REQUEST_SELECT)
        .eq('id', requestId)
        .eq('organization_id', organizationId);
    if (ownOnly) query = query.eq('client_id', viewerId as number);
    const { data, error } = await query.single();

    if (error) {
        // Return null if not found (deleted, or not this viewer's own)
        if (error.code === 'PGRST116') return null;
        throw error;
    }

    if (!isBoardViewer) {
        const row = data as unknown as {
            client_id?: number | null;
            request_responders?: { user?: { id?: number } | null }[] | null;
        };
        // The ONE rule (requestScope.ts readsRequest, the live relay's addressing too): the requester; else a crew seat, and a
        // Client reads only what they asked for (a crew seat, one left on a closed request, opens nothing to them).
        const facts = {
            requesterId: typeof row.client_id === 'number' ? row.client_id : null,
            responderIds: (Array.isArray(row.request_responders) ? row.request_responders : [])
                .map(r => r?.user?.id).filter((id): id is number => typeof id === 'number'),
        };
        if (!readsRequest(standing, facts)) return null;
    }

    // The list's chain, in the list's order (read parity): feedback, the client's score,.
    const mapped = projectRequestForViewer(
        projectClientReputation(
            scopeRequestFeedback(
                toServiceRequest(data as unknown as Parameters<typeof toServiceRequest>[0]),
                canViewRequestFeedback(viewer, clientRoleId),
                viewer?.id,
            ),
            clientRoleId,
        ),
        viewer,
        clientRoleId,
    );

    const isOwner = typeof viewerId === 'number' && mapped.clientId === viewerId;
    const viewerRole = (viewer as { roleId?: number | null } | null | undefined)?.roleId;

    // The client's history with this org (getClientHistory) — a reading about the client for
    // the people working the board, so never the OWNER's even when they hold board perms (a
    // member who filed their own request). Its subject is the registered client by id, else
    // the walk-in by handle; a request with neither has no history to count. A failure is
    // logged and leaves only this key absent (the detail still returns).
    const walkIn = (mapped.unregisteredClientRsiHandle || '').trim();
    const historySubject: ClientHistorySubject | null = !isBoardViewer || isOwner ? null
        : typeof mapped.clientId === 'number' ? { clientId: mapped.clientId }
            : walkIn ? { handle: walkIn } : null;
    // The caution check replaces v15's caution match. `riskVerdict` is the rail's and
    // `assessment` the window's word (read parity: a realtime patch of a window row through this
    // read keeps its word); both under lib/db/requestCaution.ts's gate (intel:view, Intelligence
    // on, never the requester or a Client), read once for both, and unable to fail the detail (a
    // failure reads not checked).
    const cautionAsked = !isOwner && !!viewer;
    const ref = { clientId: mapped.clientId ?? null, handle: requestClientHandle(mapped) };
    const v = viewer as CautionViewer;
    const stampedPartner = (data as { partner_org_id?: unknown }).partner_org_id;
    // A completed job's fee on the treasury desk, to a finance:view holder who is not its client (never a Client, by role id)
    // while Finances is on. A failed read says it could not tell, never "not booked".
    const feeAsked = !isOwner && !!viewer && clientRoleId !== null && viewerRole !== clientRoleId && COMPLETED_STATUSES.includes(mapped.status)
        && (mapped.uecEarned ?? 0) > 0 && permissionSatisfied(viewer.permissions ?? [], 'finance:view');

    const [, clientHistory, caution, partnerLine, fee, priority] = await Promise.all([
        // The list's rule (read parity); an operation this viewer may not see is no link of theirs.
        withholdUnseenOperationLinks(organizationId, [mapped], viewer),
        historySubject
            ? getClientHistory(organizationId, historySubject, mapped.id).catch((err: unknown) => {
                log.warn('client history failed — detail served without it', { organizationId, requestId, err });
                return undefined;
            })
            : undefined,
        cautionAsked
            ? readDetailCaution(organizationId, { id: mapped.id, ...ref }, v).catch((err: unknown) => {
                log.warn('caution check failed — detail served without it', { organizationId, requestId, code: (err as { code?: unknown } | null)?.code ?? null });
                return undefined;
            })
            : undefined,
        // The card's partner line, under the same gate and the Alliances switch, read on its own so a failed verdict never takes it
        // with it; a failed read inside it is `not_checked` (lib/db/alliances/reads/cautionPartner.ts).
        cautionAsked
            ? readCautionPartner(organizationId, { ...ref, partnerOrgId: typeof stampedPartner === 'string' ? stampedPartner : null }, v).catch((err: unknown) => {
                log.warn('caution partner line failed; detail served without it', { organizationId, requestId, code: (err as { code?: unknown } | null)?.code ?? null });
                return undefined;
            })
            : undefined,
        feeAsked
            ? requestFeeStateOf(organizationId, mapped.id).catch((err: unknown) => {
                log.warn('the fee read failed; detail served saying so', { organizationId, requestId, code: (err as { code?: unknown } | null)?.code ?? null });
                return 'unknown' as const;
            })
            : undefined,
        readPartnerPriority(organizationId, [data], viewer, clientRoleId),
    ]);

    if (clientHistory) mapped.clientHistory = clientHistory;
    // `clientHasHistory` rides it for a registered client, null when the read failed, never
    // for a viewer on the Client role.
    if (isBoardViewer && !isOwner && typeof mapped.clientId === 'number' && clientRoleId !== null && viewerRole !== clientRoleId) {
        mapped.clientHasHistory = mapped.clientHistory ? mapped.clientHistory.hasHistory : null;
    }
    if (caution?.verdict) mapped.riskVerdict = caution.verdict;
    if (caution?.assessment !== undefined) mapped.assessment = caution.assessment;
    if (partnerLine) mapped.cautionPartner = partnerLine;
    if (fee) mapped.feeOnDesk = fee;
    markPartnerPriority([mapped], priority);
    return mapped;
}

const ANNOUNCEMENT_COLS = 'id, organization_id, publish_date, title, body, author, type, audience, expiry_date';

type AnnouncementRow = { id: string; publish_date?: string | null; expiry_date?: string | null; audience?: unknown };
const announcementTime = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

// viewer is the authed caller (db.getUserById → toUser shape; reads `.permissions`
// and `.roleId`). When ABSENT the rows are returned UNFILTERED — preserving the
// public SSR path (api/index.ts) which calls this with no viewer and applies its
// own 'Login Screen' filter. The server filter is defense-in-depth ON TOP of the
// client filter.
//
// AUDIENCE: the one rule the homes use: Members' notices reach Dispatchers and Admins,
// Admins' reach admin:access holders only, and a viewer holding no member permission gets the
// Client audience alone. It runs IN SQL (`audience && words`), so each window's cap and its
// meta are this viewer's.
//
// MANAGE BYPASS: a viewer holding 'admin:config:notices' (the announcements
// management permission) receives the UNFILTERED set — the Broadcasts desk shares
// this data source and must see every audience's notices to manage them. This
// mirrors the intel:manage / operations:manage bypass; it only RESTORES management
// visibility. Non-managers stay audience-filtered, and so does a member on the system
// Client role whatever that role has drifted to hold.
//
// TWO WINDOWS: every notice UP now (no expiry, or one still ahead), newest posted
// first, to NOTICE_UP_CAP — before, the read was the newest 100 by posting date,
// so a long-running notice behind 100 newer ones was gone from every home — plus
// the NOTICE_PAST_CAP that came down last. Each says whether it was cut.
export async function getAnnouncementsState(organizationId?: string, viewer?: { role?: string; roleId?: number | null; permissions?: string[]; officePermissions?: string[] } | null) {
    if (!organizationId) throw new Error('getAnnouncementsState: organizationId is required');
    // A Client is placed by the system Client ROLE ID (never a permission or a name) and reads the
    // Client audience alone, whatever its role has drifted to hold. A role read that throws, or an
    // org whose Client role cannot be placed, counts as a Client. The role is placed FIRST: a
    // Client never takes the manage bypass, even when its role has drifted to hold
    // admin:config:notices.
    let onClientRole = false;
    if (viewer) {
        onClientRole = await isClientCaller(organizationId, viewer).catch(() => true);
    }
    const canManage = !onClientRole && !!viewer?.permissions?.includes('admin:config:notices');
    // A viewer who is not a manager reads only their audience words; a viewer with no
    // permission list reads the Client audience (fail closed, never unfiltered).
    const words: readonly string[] | null = viewer && !canManage
        ? (onClientRole ? noticeAudiencesOfTier('Client') : noticeAudiencesOf(roleGrantsOf(viewer)))
        : null;
    const nowIso = new Date().toISOString();
    // Org filter inline (the guard above already fails closed) + `id` as the total-order
    // tie-breaker: publish_date is a date-precision column, so same-day notices are NOT
    // uniquely ordered by it and the cap boundary would otherwise cut an arbitrary one.
    const windowRead = (up: boolean) => {
        let q = supabase.from('announcements').select(ANNOUNCEMENT_COLS).eq('organization_id', organizationId);
        if (words) q = q.overlaps('audience', [...words]);
        return up
            ? q.or(`expiry_date.is.null,expiry_date.gt."${nowIso}"`)
                .order('publish_date', { ascending: false })
                .order('id', { ascending: false })
                .limit(NOTICE_UP_CAP)
            : q.lte('expiry_date', nowIso)
                .order('expiry_date', { ascending: false })
                .order('id', { ascending: false })
                .limit(NOTICE_PAST_CAP);
    };
    const [upRes, pastRes] = await Promise.all([windowRead(true), windowRead(false)]);
    handleSupabaseError({ error: upRes.error, message: 'Failed to get announcements' });
    handleSupabaseError({ error: pastRes.error, message: 'Failed to get announcements' });
    const upRows = (upRes.data || []) as AnnouncementRow[];
    const pastRows = (pastRes.data || []) as AnnouncementRow[];
    const noticesUpMeta = listMetaOf(upRows, NOTICE_UP_CAP, (r) => r.publish_date);
    const noticesPastMeta = listMetaOf(pastRows, NOTICE_PAST_CAP, (r) => r.expiry_date);
    // One list, newest posted first (the order the homes have always drawn), each row once.
    const seen = new Set<string>();
    const rows = [...upRows, ...pastRows].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
    rows.sort((a, z) => announcementTime(z.publish_date) - announcementTime(a.publish_date) || (z.id > a.id ? 1 : z.id < a.id ? -1 : 0));
    let announcements = rows.map((r) => toAnnouncement(r as Parameters<typeof toAnnouncement>[0]));
    if (words) {
        // The SQL filter decided; this is a tripwire that never lets a row it missed through.
        const before = announcements.length;
        const reader = words;
        announcements = announcements.filter(a => Array.isArray(a.audience) && reader.some((w) => a.audience.includes(w)));
        if (announcements.length !== before) log.warn('announcement audience filter dropped rows the SQL kept', { organizationId, dropped: before - announcements.length });
    }
    // A Client reads every notice signed by the org (the client home never draws the poster), so the poster's name
    // never crosses the wire to them. The system Client ROLE ID decides, never the role name. A role read that fails,
    // or a Client role that cannot be placed, strips it too (fail closed, the placing above).
    const stripPoster = onClientRole;
    if (stripPoster) {
        announcements = announcements.map(a => ({ ...a, author: '' }));
    }
    // The past window is a recency window (an org past 100 notices sits at its cap for
    // ever, so it does not log); more notices up than the up window holds is rare and
    // actionable, so that one logs as well as saying so to the client.
    if (noticesUpMeta.saturated) {
        log.warn('more notices are up than the read holds', { cap: NOTICE_UP_CAP, organizationId });
    }
    return { announcements, noticesUpMeta, noticesPastMeta };
}

/**
 * `config: false` for the boot bundle, whose `discordConfig` is the settings blob's (it carries one always): the row is not read
 * again. `mappings: false` for a boot whose projection takes the mapping off (BundleSkips.discordMappings): neither
 * `rankMappings` nor `roleMappings` is read or answered.
 */
export async function getDiscordState(organizationId?: string, opts: { config?: boolean; mappings?: boolean; lists?: Promise<OrgListsRead | null> } = {}) {
    if (!organizationId) throw new Error('getDiscordState: organizationId is required');
    const readConfig = async (): Promise<{ data: { value?: any } | null }> => supabase.from('settings').select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'discordConfig')
        .maybeSingle();

    const [config, roles, mappings] = await Promise.all([
        opts.config === false ? null : readConfig(),
        orgList(organizationId, 'synced_discord_roles', opts.lists),
        opts.mappings === false ? null : orgList(organizationId, 'rank_mappings', opts.lists),
    ]);
    warnIfSaturated('synced_discord_roles', roles.data, ORG_LISTS.synced_discord_roles.cap, organizationId);
    if (mappings) warnIfSaturated('rank_mappings', mappings.data, ORG_LISTS.rank_mappings.cap, organizationId);
    const rankMappings: Record<string, string> = {};
    const roleMappings: Record<string, string> = {};
    (mappings?.data || []).forEach((m: any) => {
        if (m.rank_id) rankMappings[m.discord_role_id] = m.rank_id.toString();
        if (m.role_id) roleMappings[m.discord_role_id] = m.role_id.toString();
    });
    return {
        ...(config ? { discordConfig: withServerKeys('discordConfig', config.data?.value || {}, false) } : {}),
        ...listSlice('syncedDiscordRoles', roles, asRead, organizationId),
        ...(!mappings || mappings.error || !mappings.data ? {} : { rankMappings, roleMappings }),
    };
}

export async function getOrgTenantUrl(organizationId: string): Promise<string> {
    // Checked as it is read, not only as it is saved: this is the start of every link sent to Discord (lib/appUrl.ts).
    // This server's own address first (APP_URL), as in 15.x: a saved one may be from before a move.
    const own = publicAddress();
    if (own) return own;
    const { data: setting } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'systemConfig').maybeSingle();
    return resolvedAddress(setting?.value?.appUrl).url;
}

/**
 * The operations slice of the boot bundle and the `operations` subset. The two reads are isolated: a
 * failed template read must not erase the board. A failed operations read OMITS the `operations` key
 * — never `[]`, which is "this org has no operations" — and says so (`operationsUnread`), and the
 * client draws "Couldn't load operations." (OperationsContext `operationsUnavailable`). A failed
 * template read omits `operationTemplates` the same way: the list beside it without it is a template
 * read that failed. The org's operations settings (`operationsConfig`, the debrief window) ride
 * beside it.
 */
export async function getOperationsState(organizationId?: string, user?: any) {
    if (!user) return { operations: [], operationTemplates: [] };
    // How far the list reaches (lib/operations/listWindow.ts): it rides only with the list, null when the read could not
    // say or this viewer is not told (ops.ts windowFor: it never describes an operation the viewer may not read).
    const reach: { window?: OperationsWindow | null } = {};
    const [operationsRes, templatesRes] = await Promise.allSettled([
        ops.getOperations(user, reach),
        organizationId ? listOperationTemplates(organizationId) : Promise.resolve(null),
    ]);
    // The templates ride with their window's meta: "N templates" only where the read held them all.
    const templates = templatesRes.status === 'fulfilled'
        ? { operationTemplates: templatesRes.value?.templates ?? [], ...(templatesRes.value ? { operationTemplatesMeta: templatesRes.value.meta } : {}) }
        : {};
    if (operationsRes.status === 'rejected') {
        log.error('getoperations rejected; the operations key is omitted', { organizationId, err: operationsRes.reason });
    }
    if (templatesRes.status === 'rejected') {
        log.error('listoperationtemplates rejected; the operationTemplates key is omitted', { organizationId, err: templatesRes.reason });
    }
    return operationsRes.status === 'fulfilled'
        ? { operations: operationsRes.value, operationsWindow: reach.window ?? null, ...templates }
        : { operationsUnread: true as const, ...templates };
}

// The links this viewer may read (lib/toolAudience.ts): a viewer is required, so no viewer means no rows; a Client by the
// system Client ROLE ID gets none; a holder of admin:config:tools gets every row, because Console › Links shares this read.
// Each row carries its audience in words, from the catalogue: a viewer only ever reads the words of a permission on a link
// they may see. An org whose Client role cannot be placed (none, two, renamed), or whose roles read failed on a cache miss,
// cannot tell a Client from a member, so nobody gets a row and the answer says so: `externalToolsUnread` and NO list key,
// never `externalTools: []`, so a could-not-tell is not a real empty and a list held on screen stays. placedClientRoleId is
// the one read behind isClientCaller: null for each of those (getSystemRoles leaves a failed read's error behind, and never
// caches an unplaced Client, so the next read asks again).
export type ExternalToolsState =
    | { externalTools: ExternalTool[]; externalToolsUnread?: undefined }
    | { externalToolsUnread: true; externalTools?: undefined };

export async function getExternalToolsState(organizationId?: string, viewer?: { roleId?: number | null; permissions?: string[] } | null): Promise<ExternalToolsState> {
    if (!organizationId) throw new Error('getExternalToolsState: organizationId is required');
    if (!viewer) return { externalTools: [] };
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) return { externalToolsUnread: true };
    if (viewer.roleId === clientRoleId) return { externalTools: [] };
    // Order: category (alpha, NULLs last) → sort_order ascending → title alpha → id as
    // the unique tie-breaker (title is not unique). This MIRRORS the JS sort below, so
    // the rows the cap keeps are the first N in display order rather than an arbitrary
    // subset; the JS pass stays because it also maps NULL category → the "General"
    // group and must remain the authority on the final order.
    const { data, error } = await supabase.from('external_tools')
        .select('id, title, description, url, icon, audience, category, sort_order')
        .eq('organization_id', organizationId)
        .order('category', { ascending: true, nullsFirst: false })
        .order('sort_order', { ascending: true })
        .order('title', { ascending: true })
        .order('id', { ascending: true })
        .limit(EXTERNAL_TOOL_CAP);
    handleSupabaseError({ error, message: 'Failed to get tools' });
    warnIfSaturated('external_tools', data, EXTERNAL_TOOL_CAP, organizationId);
    const rows = (data || []).map((r: any) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        url: r.url,
        icon: r.icon,
        audience: r.audience,
        // category and sort_order are added. Pre-migration rows return undefined here
        // and degrade gracefully — the UI renders them under the "General" group at
        // the end with sort_order 0.
        category: r.category || undefined,
        sortOrder: typeof r.sort_order === 'number' ? r.sort_order : 0,
    }));
    rows.sort((a, b) => {
        const ca = a.category || '￿'; // uncategorised drops to the end
        const cb = b.category || '￿';
        if (ca !== cb) return ca.localeCompare(cb);
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.title.localeCompare(b.title);
    });
    const visible = rows.filter(r => toolVisibleTo(r.audience, { permissions: viewer.permissions, isClient: false }));
    const named = [...new Set(visible.flatMap((r) => {
        const audience = readToolAudience(r.audience);
        return audience.kind === 'permission' ? [audience.permission] : [];
    }))];
    const described = new Map<string, string | null>();
    if (named.length > 0) {
        const { data: perms, error: permsError } = await supabase.from('permissions').select('name, description').in('name', named).limit(named.length);
        // The words are a courtesy over the permission's name, never the gate: a failed read says the name.
        if (permsError) log.warn('external tools: the audience words could not be read', { organizationId, code: permsError.code });
        for (const p of (perms ?? []) as Array<{ name: string; description: string | null }>) described.set(p.name, p.description);
    }
    const externalTools: ExternalTool[] = visible.map(r => ({ ...r, audienceWords: toolAudienceWords(r.audience, name => described.get(name)) }));
    return { externalTools };
}

/** The operations slice a viewer the projection takes it from is never read for: no key. */
const NO_OPERATIONS_SLICE: { operations?: undefined; operationsUnread?: undefined } = Object.freeze({});

export async function getState(organizationId?: string, currentUser?: any, shared: SharedReads = {}, skip: BundleSkips | Promise<BundleSkips> = {}) {
    if (!organizationId) throw new Error('getState: organizationId is required');
    // No Intelligence on the bundle (the warrant board and the v15 intel keys left it; Intelligence reads its own lazy,
    // clearance-gated subsets, lib/db/intel/reads/**). The reference lists every viewer's bundle carries are one statement,
    // shared by the slices below (lib/db/orgLists.ts). The slices this viewer's projection takes off are never read (each
    // waits for the verdict; nothing else does). The combined lists read carries the roster's roles' grants when the roster
    // is read.
    const skips = Promise.resolve(skip);
    // A skipped slice's lists leave the combined read with their reader (bootListsFor), so none is read alone.
    const lists = shared.lists ?? skips.then((s) => readOrgLists(organizationId, bootListsFor(s, readsWholeVacancies(currentUser)), { rosterGrants: !s.roster }));
    const [main, reqs, anns, discord, operations, tools, settings, hrState] = await Promise.all([
        getMainState(organizationId, { ...shared, lists }, skips, currentUser),
        // The boot bundle is one flat spread: the requests window's counts and cap ride under
        // their own names, never as a generic `counts` / `_meta` another subset could shadow.
        getRequestsState(organizationId, currentUser).then((r) => ({ requests: r.requests, requestCounts: r.counts, requestsMeta: r._meta })),
        getAnnouncementsState(organizationId, currentUser),
        skips.then((s) => s.discord ? {} : getDiscordState(organizationId, { config: false, mappings: !s.discordMappings, lists })),
        skips.then<Awaited<ReturnType<typeof getOperationsState>> | typeof NO_OPERATIONS_SLICE>((s) => s.operations ? NO_OPERATIONS_SLICE : getOperationsState(organizationId, currentUser)),
        getExternalToolsState(organizationId, currentUser), shared.settings ?? system.getMemberSettings(organizationId, { viewer: currentUser }),
        // The hr slice degrades on its own: a failed read leaves `hr` off the bundle (the client keeps what it holds and
        // `subset=hr` answers for itself), never the whole boot.
        skips.then((s) => s.hr ? null : hr.getHRState(organizationId, currentUser, lists)).catch((e: unknown) => {
            log.warn('getState: the hr slice could not be read', { organizationId, err: e });
            return null;
        }),
    ]);
    // The computed sidecars are pulled out of their slices and assigned AFTER the settings
    // spread: the settings blob is one flat spread of stored rows, so a row named `usersMeta` /
    // `requestsMeta` / `requestCounts` must never stand in for the server's own reading. Each
    // rides only with its list: `usersMeta` only when `users` does (a failed roster read omits
    // both), and no generic `_meta` / `counts` is ever on the bundle — the client lands the named
    // keys first and a generic one would shadow the requests window.
    const { usersMeta, ...mainRest } = main;
    const { requestsMeta, requestCounts, ...reqsRest } = reqs;
    const { noticesUpMeta, noticesPastMeta, ...annsRest } = anns;
    // The settings blob rides as its placed keys alone (lib/settingsKeys.ts): a row nobody placed never reaches a member.
    const combined: any = { ...mainRest, ...reqsRest, ...annsRest, ...discord, ...operations, ...tools, ...memberSettingsOf(settings), ...(hrState ?? {}) };
    // A settings row named `hr` never stands in for a slice that could not be read.
    if (!hrState) delete combined.hr;
    // A settings row named like a retired intel key never rides either.
    for (const k of ['usersMeta', 'warrantsMeta', 'requestsMeta', 'requestCounts', 'noticesUpMeta', 'noticesPastMeta', '_meta', 'counts',
        'warrants', 'intelTargetIndex', 'intelHubStats', 'activeBulletins']) delete combined[k];
    if (Array.isArray(mainRest.users)) {
        combined.users = mainRest.users;
        if (usersMeta) combined.usersMeta = usersMeta;
    } else {
        delete combined.users;
    }
    combined.requestsMeta = requestsMeta;
    combined.requestCounts = requestCounts;
    // The notices ride with their two windows' honesty (a settings row of either name never stands in).
    combined.announcements = annsRest.announcements;
    combined.noticesUpMeta = noticesUpMeta;
    combined.noticesPastMeta = noticesPastMeta;
    // The links, or their could-not-tell, from the read alone (a settings row of either name never stands in).
    delete combined.externalTools;
    delete combined.externalToolsUnread;
    if (tools.externalToolsUnread) combined.externalToolsUnread = true;
    else combined.externalTools = tools.externalTools;
    // The operations read's own could-not-tell, the same.
    delete combined.operationsUnread;
    if ('operationsUnread' in operations) combined.operationsUnread = true;
    // Structural defense-in-depth: getMainState selects sensitive user columns
    // (admin_notes / personnel_notes / rsi_verification_code / discord_id via
    // USER_BASE_COLS). Strip the bulk roster HERE — against the caller as requester —
    // so a future consumer of getState() can't forget the api/query.ts strip and leak
    // them. The api/query.ts strips remain (idempotent allowlist rebuild); a null
    // requester (no currentUser) yields roster-safe-only, the safe default.
    if (Array.isArray(combined.users)) {
        // The caller's own office grants ride their own roster row (and only theirs), so the self row and the
        // caller's record never disagree (lib/db/userFilters.ts).
        const requester = currentUser
            ? { id: currentUser.id, role: currentUser.role, permissions: currentUser.permissions || [], officePermissions: currentUser.officePermissions, officeGrantsUntil: currentUser.officeGrantsUntil }
            : null;
        // A Client subject keeps its reputation on the roster (reputation is a client object)
        // and a member subject never does. The strip decides that on the Client ROLE ID, so it
        // needs it here; unknown (the read failed) is null, which keeps no reputation for
        // anyone but self — fail closed.
        const clientRoleId: number | null = await getSystemRoles(organizationId)
            .then((roles) => roles?.client?.id ?? null, () => null);
        combined.users = stripSensitiveUserFieldsBulk(combined.users, requester, { clientRoleId });
    }
    return combined;
}
