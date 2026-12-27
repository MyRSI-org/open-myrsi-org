
import { Request, Response } from 'express';
import * as db from '../lib/db.js';
import { DASHBOARD_LIGHT_LIVE, orgGroundOf, themeChromeOf, themeGroundOf } from '../lib/themeGround.js';
import { CLIENT_SAFE_DISCORD_KEYS } from '../lib/discordConfigKeys.js';
import { readBotPanel } from '../lib/commsBot/link.js';
import type { CommsLogQuery } from '../lib/db/commsLog.js';
import { sessionTokenOf } from '../lib/sessionCookie.js';
import { MAINTENANCE_READ_BOUND_MS, passesMaintenance } from '../lib/maintenanceAdmin.js';
import { nobodyIsAdmin } from '../lib/noAdmin.js';
import { closedRefusal, maintenancePhase, maintenanceScopeOf, publicWindow, withinMs, type MaintenanceFacts } from '../lib/maintenanceWindow.js';
import { platformHostOf } from '../lib/platformHost.js';
import { serverKey, THE_ORG_ID, withServerKeys } from '../lib/installation.js';
import { serveFeed, pruneFeedKeyBuckets, _resetFeedKeyLimit, MODULE_OFF_FEED_WORDS, type FeedGateClient } from '../lib/db/feedGate.js';
import { NO_SHARING_AGREEMENT_WORDS } from '../lib/db/feedScope.js';
import { verifyToken, tokenIssuedAt, evaluateSessionRevocation } from '../lib/auth.js';
import { resolveContext, ORG_UNREADABLE_WORDS, type RequestContext } from '../lib/context.js';
import { sessionMember, sessionRevocation, startSessionMember, type SessionMember } from '../lib/live/admit.js';
import { readRequestToken } from './tenantAuth.js';
import type { SubsetRefusal } from '../lib/commsBot/reply.js';
import { stripSensitiveUserFields, stripSensitiveUserFieldsBulk, RequesterContext, type StripContext } from '../lib/db/userFilters.js';
import { projectSelfForReader, projectSelfWithheld, projectStaffNotesForReader } from '../lib/db/staffNoteLinks.js';
import { STAFF_VIEW_PERMS, hasAnyStaffViewPerm } from '../lib/staffPerms.js';
import { permissionSatisfied } from '../lib/permissionImplications.js';
import { operationsConfigOf } from '../lib/operations/phase.js';
import { claimDaysOf } from '../lib/fleet/loans.js';
import { governmentsConfigOf } from '../lib/governmentSwitch.js';
import { redactLedgerEntryForViewer } from '../lib/db/ledgerRedaction.js';
// The treasury's reads. Not in the lib/db.ts barrel: this router is their only door.
import {
    getFinancePosition, getLedgerPage, parseLedgerQuery, parseMoneyCursor, getMyMoney, getMemberMoney, getFinanceBooks, getDeskForMember, getFinanceTreasurers,
    LEDGER_FILTER_OWN_ONLY_WORDS,
} from '../lib/db/financePosition.js';
// The statement and drift reads, outside the barrel as well.
import { getAltEntryCount, getFinanceChecks, getStatement } from '../lib/db/financeStatements.js';
import { readFinancesBundle, readReadyToSettleFor } from '../lib/db/financesBundle.js';
import { isValidRsiHandle } from '../lib/rsiHandle.js';
import { signDocMediaForClient, WIKI_MEDIA, GOVERNMENT_MEDIA, LEGISLATION_MEDIA } from '../lib/orgMediaDocs.js';
import { normalizeHexColor } from '../lib/color.js';
import { manifestIcons, shortcutIcon, shortNameOf } from '../lib/pwaIcons.js';
import { hasOrgLogo } from '../lib/bootSplashMarkup.js';
import { createRateLimiter, ledgerSearchLimiter, govProjectionLimiter, ipLimiterKey } from '../lib/authRateLimit.js';
import { LEDGER_SEARCH_RATE_LIMITED } from '../lib/ledger.js';
import { securityAudit } from '../lib/audit.js';
import { getClientIp } from '../lib/clientIp.js';
import type { User, DiscordConfig, BanNotice, PlatformNotice, ReleaseBriefing, MaintenanceBootAnswer, PlatformNoticesSubset } from '../types.js';
import { DEFAULT_PUBLIC_PAGE_PURPOSE, PUBLIC_PAGE_PURPOSES, publicPurposeAnswersWork } from '../types.js';
import type { PublicPagePurpose } from '../types.js';
import { log as baseLog } from '../lib/log.js';
import { scrubSecretishKeys } from '../lib/secretKeyNames.js';
import { memberSettingsOf } from '../lib/settingsKeys.js';
import { cacheManifest, heldManifest, manifestGeneration } from '../lib/db/publicCaches.js';
import { APP_VERSION, RELEASE_KEY } from '../lib/version.js';
import { RELEASE_LINE_RE } from '../lib/releaseNotices.js';
import { ENTITY_ID, UUID_ID } from '../lib/addressable.js';
import { CURSOR_TIMESTAMP_RE } from '../lib/requestStates.js';
import { isRecordHistorySection, recordCursorProblem } from '../lib/recordHistory.js';
import { isEamId } from '../lib/eam.js';
import { isPttKey } from '../lib/commsVoice.js';
import type { EamBootKeys, ClientBootConfig } from '../types.js';
import { canEnterConsole, canOpenPage, isConsolePageId } from '../lib/adminConsole/pages.js';
// The logistics reads (imported directly, beside the barrel: tests that mock the barrel still reach them).
import { readShortList, SHORT_LIST_MAX } from '../lib/db/stockLevels.js';
import { readSupplyList } from '../lib/db/logisticsSupply.js';
import { readOpKit, readOpLocalStock, storesMayReadOperation } from '../lib/db/opKit.js';
import { readQmMine, readQRecord, landRecordCursor, readQmQueue, readQmShelf } from '../lib/db/qRecord.js';
import { readQmUnitAsks } from '../lib/db/qmUnitAsks.js';
import { withholdKitOps, withholdKitOp, withholdKitRead, withholdOwnUnitAsks, withholdQRecord, withholdOverdue, withholdOverview } from '../lib/db/kitOps.js';
import { readableMovementKinds, landKinds, landMovementsCursor, readMovements } from '../lib/db/logisticsLedger.js';
import { readableWorkKinds, readLogisticsWork } from '../lib/db/logisticsWork.js';
import { readEraState } from '../lib/db/eras.js';
import { readPatchOffer } from '../lib/db/patchDay.js';
import { PATCH_DAY_STORES, patchDayHolderOpens, type PatchDayStore } from '../lib/patchDayReach.js';
import { readOwnSettings } from '../lib/db/notificationPrefs.js';
import { hullHistoryCursorOf } from '../lib/db/fleetHistory.js';
import { readLoans } from '../lib/db/fleetReads.js';
import { readRepairs } from '../lib/db/fleetRepairReads.js';
import { readDiagramLibrary, readDiagram, diagramCursorOf, readDiagramReading, readCommandDiagram, readBerthDiagram, readOperationOrbat, siteIdOf } from '../lib/db/fleetDiagramReads.js';
import { isOperationIdParam, readinessWindow } from '../lib/fleet/readiness.js';
// The Government reads (outside the barrel; every one strict, see lib/governmentReads.ts).
import { readGovOverview, readGovernmentFloor } from '../lib/db/government/reads/overview.js';
import { readOfficeRecord } from '../lib/db/government/reads/office.js';
import { readElectionsPage, readBillsPage, readStatutesPage, readMotionsPage, readElectionCounts, readBillCounts, readStatuteCounts, readMotionCounts } from '../lib/db/government/reads/lists.js';
import { readOrdersPage, readOrderRecord, readOrderCounts } from '../lib/db/government/reads/orders.js';
import { readElectionRecord, readBillRecord, readMotionRecord } from '../lib/db/government/reads/records.js';
import { readElectionProjection } from '../lib/db/government/reads/projection.js';
import { readGovCitizen, readGovChangedForMe } from '../lib/db/government/reads/citizen.js';
import { readMemberSeats } from '../lib/db/government/reads/seats.js';
import { readCasesPage, readJudgmentsPage } from '../lib/db/government/reads/justice/lists.js';
import { readCaseRecord } from '../lib/db/government/reads/justice/caseRecord.js';
import { readMyCases } from '../lib/db/government/reads/justice/mine.js';
import { readMyReports } from '../lib/db/support/mine.js';
import { readSupportReport } from '../lib/db/support/detail.js';
import { readTriageLanes, isSupportLane } from '../lib/db/support/queue.js';
import { readChangelogCredits } from '../lib/db/support/credits.js';
import { readHelpHouseRules } from '../lib/db/support/houseRules.js';
import { isHelpScreenKey } from '../lib/help/houseRules.js';
// The status page's read (out of the barrel).
import { readCapabilityStatus } from '../lib/db/capabilityStatus.js';
import { readJudgmentRecord } from '../lib/db/government/reads/justice/judgmentRecord.js';
import { readJusticeSetup } from '../lib/db/government/reads/justice/setup.js';
import { readPermissionHolders, readMyAccessAsks, readAccessAskQueue } from '../lib/db/accessAsks.js';
import { auditFilterOf, readAuditLog } from '../lib/db/auditLog.js';
import { readGovernmentJustice } from '../lib/db/government/reads/justice/viewer.js';
import { decodeJusticeCursor, isCaseKind, isCaseStage, isJudgmentListFinding, JUSTICE_GONE_WORDS } from '../lib/justiceReads.js';
// Partners: other servers, over the link.
import { partnersFor, readLink } from '../lib/link/reads.js';
import { GONE_SUBSETS } from '../lib/link/gone.js';
import { ALLIANCES_RETIRED_WORDS } from '../lib/alliances.js';
import { isPartnersFor, PARTNERS_FOR, PARTNERS_READ_PERMS } from '../lib/alliancePartners.js';
// The Intelligence reads (lib/db/intel/reads/**, outside the barrel) and their contract.
import { intelReaderOf, type IntelReader } from '../lib/intelReader.js';
import {
    decodeAssociatesCursor, decodeIndexCursor, decodeKeyset, INTEL_GONE_WORDS, isIntelAdvisoryState, isIntelBulletinState, isIntelTaskState, isIntelUuid, parseIndexFilters,
    parseIntelPageSize, RETIRED_INTEL_SUBSET_WORDS, type IntelKeyset,
} from '../lib/intelReads.js';
import { readIntelIndex } from '../lib/db/intel/reads/index.js';
// The Wiki's by-id reads, the picker and the two previews (outside the barrel).
import { getWikiPageDetail, signWikiPageMedia } from '../lib/db/wiki.js';
import { readWikiLinkTargets, readWikiDeletePreview, wikiHomeForReader, WIKI_PICKER_KINDS } from '../lib/db/wikiLinks.js';
import { readWikiClassifyPreview, WIKI_CLASSIFY_CAVEATS_MAX } from '../lib/db/wikiClassify.js';
import { readWikiReadingCheck } from '../lib/db/wikiReading.js';
import { wikiPageIdOf, WIKI_GONE_WORDS } from '../lib/db/wikiGate.js';
import { readWikiWanted, readWikiBacklinks, decodeWantedCursor, readWikiHome } from '../lib/db/wikiHome.js';
import { searchWikiPages } from '../lib/db/wikiSearch.js';
import { readWikiDrafts } from '../lib/db/wikiDrafts.js';
import { readClientWords, CLIENT_WORDS_MAX } from '../lib/db/requestCaution.js';
import { readSubjectFile, readPeek, readSubjectSightFor } from '../lib/db/intel/reads/subject.js';
import { readSubjectRecordsPage, readRecord, readQueuePage, readQueueCount, readMyWaitingQuestions, readMyReportsPage } from '../lib/db/intel/reads/records.js';
import { readAdvisoriesCount, readAdvisoriesPage, readAdvisoryNotes } from '../lib/db/intel/reads/advisories.js';
import { readBulletinsPage } from '../lib/db/intel/reads/bulletins.js';
import { countOpenTasks, readTasksPage, readOpenEyes } from '../lib/db/intel/reads/tasks.js';
import { readSubjectRefs } from '../lib/db/intel/reads/advisories.js';
import { readSources, readFeeds } from '../lib/db/intel/reads/sources.js';
import { readBulletinKeyCeiling } from '../lib/db/intel/reads/bulletinKey.js';
import { readWatchBoard } from '../lib/db/intel/reads/watch.js';
import { readSubjectAssociates } from '../lib/db/intel/reads/associates.js';
import { readPlaceCounts } from '../lib/db/intel/reads/places.js';
import { readOfficeGrantsEditor, readMemberOfficeGrants } from '../lib/db/officeGrantReads.js';
import {
    GOV_GONE_WORDS, ELECTION_LIST_STATUSES, BILL_LIST_STATUSES, STATUTE_LIST_STATUSES, MOTION_LIST_STATUSES,
    parseGovPageSize, parseIdCursor, parseOrderCursor, parseStatusList, parseGovSearch, isGovOrderScope, isGovUuid, GOV_SEARCH_NOT_TEXT,
    GOV_PROJECTION_RATE_LIMITED, type GovernmentFloorCounts,
} from '../lib/governmentReads.js';
import { governmentTemplateOf } from '../lib/governmentTemplates.js';
// The People Ops reads (lib/db/peopleOpsReads/**, also on the barrel).
import {
    readNeedsYou, readCaseworkPage, readPeopleCase, readPeopleCaseDecide, readRecruitment, readMyInterviewRows, readAllInterviewRows, readCaseInterviewRows,
    readOnboarding, readOnboardingTrack, readMyRequests, readPeopleOpsSearch, readPeopleOpsSetup, readMemberCasework, readPeopleOpenings, readBanAppealsPage,
    readBanAppeal, readMemberPlatformBan, readOwedRemovals,
} from '../lib/db/peopleOpsReads/index.js';
import { readApplyPolicy } from '../lib/db/hrRecruitment.js';
import { readInterviewSheet } from '../lib/db/hrInterviews.js';
import { RenderableDenial, SecurityDenial, ApiKeyLookupFailed } from '../lib/errors.js';
import {
    BAN_APPEAL_GONE, INTERVIEW_SCOPES, PEOPLE_CASE_GONE, PEOPLE_MEMBER_GONE, RECRUITMENT_VIEWS, isCaseHandle, isPeopleUuid, parseBanAppealState,
    parseCaseKind, parseCaseSource, parseCaseTier, parseCaseworkCursor, parseCaseworkState, parseCreatedCursor, parseOwnerFacet,
    parseInterviewCursor, parsePeoplePageSize, parseRecruitmentState, type InterviewScope, type RecruitmentView,
} from '../lib/peopleOpsReads.js';
import { openCaseHandle, type CaseHandleKind } from '../lib/caseHandle.js';
import { BAN_APPEAL_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION, PEOPLE_OPS_RETIRED_SUBSET_WORDS } from '../lib/peopleOps.js';
// The Academy's reads (lib/db/academy/reads/**; lib/academyReads.ts is their contract).
import {
    readAcademyLearning, readAcademyCatalogue, readAcademyCourse, readAcademyEnrolment, readAcademyInstruction, readAcademyCourses,
    readAcademyRuns, readAcademyRun, readAcademySignoff, readAcademyRecords, readAcademyTranscript, readOpeningRemedies, decodeCursor,
    readAcademyLesson, type AcademyViewer, type CursorPart,
} from '../lib/db/academy/reads/index.js';
import {
    ACADEMY_COURSE_SORTS, ACADEMY_DUE_STATES, ACADEMY_GONE_WORDS, ACADEMY_PAGE_MAX, ACADEMY_RECORDS_SIDES, ACADEMY_RUN_TABS, ACADEMY_STAGES,
    type AcademyCourseSort, type AcademyDueState, type AcademyRunTab,
} from '../lib/academyReads.js';
import { ACADEMY_DELIVERIES, ACADEMY_RETIRED_WORDS, type AcademyDelivery, type CourseStage } from '../lib/academy.js';
import { PROBATION_VISIBLE_PERMS } from '../lib/personnelVisibility.js';
import { startRead } from '../lib/startRead.js';
import { platformBanned } from '../lib/db/platformBanList.js';
import { dutySettingsOf } from '../lib/duty.js';
import { placeSystemRoleSlots } from '../lib/clientRolePlacement.js';
import { retryReadsFromHere, withFastFailReads } from '../lib/fastFailReads.js';
import { requestHostKey, requestHostOf } from '../lib/requestHost.js';

const log = baseLog.child({ module: 'api.query' });

// =============================================================================
// ORG SUSPENSION on the READ path
// =============================================================================
// `ctx.suspended` (lib/context.ts: organizations.suspended_at, or the vestigial
// subscription_status branch) is the verdict every read handler keys on — it is
// already resolved for the request, so no org data is read to answer it.
//
//   initial-state  → 200 { suspended: true, brandingConfig, themeConfig }   (SUSPENDED_BOOT_KEYS)
//   state / feed   → 403 { suspended: true, notice }
//
// The boot answer is 200 for the same reason the ban notice rides a 200: the client
// boots from initial-state (services/apiService.ts throws on any non-2xx, and
// SessionContext.refreshUser drops the caller to the login form), so a 403 there
// would leave a member of a suspended org looking at a login screen with no
// explanation. The payload is the SAME whether or not a token is presented — the
// token is never even verified — so it discloses nothing about the session, and it
// is strictly narrower than the unauthenticated login payload: public branding and
// the public-safe theme only, no discordConfig, no config, no slug, never the
// reason.
export const SUSPENDED_BOOT_KEYS = ['suspended', 'brandingConfig', 'themeConfig'] as const;
export const ORG_SUSPENDED_NOTICE = 'This organisation is closed. Ask whoever runs this server.';

// =============================================================================
// PLATFORM NOTICES for tenants — reads ONLY
// =============================================================================
// The audience is decided here, per requesting user, on the system Client ROLE ID (isClientCaller — never the
// name-derived tier): a Client gets the 'clients' set, everyone else the 'members' set, and 'all' reaches both. Rides the
// AUTHED boot bundle, `main`, the `settings` subset and the `platform_notices` subset; never the unauthenticated boot,
// never realtime (a tab learns of a change from the heartbeat's notices stamp and re-reads `platform_notices`).
// lib/db/tenantNotices.ts applies the rest: the kind's own rules and the org's component reach. On the boot, `main` and
// `settings` a failed read is an ABSENT key, never an empty list: the boot must not 500 on notices, and `[]` would tell
// an open tab that nothing is live and clear an incident it is showing. The client's setter keeps the slot when the key
// is absent; the subset reads strictly. The FAIL-OPEN form on purpose (platform text, not a denial): when the Client role
// cannot be placed, a holder of a staff view permission reads the members' set, so a broken org's members still see the
// platform's incident notices.
async function tenantNoticeAudienceOf(organizationId: string, currentUser: any): Promise<'members' | 'clients'> {
    return (await db.isClientCallerFailOpen(organizationId, currentUser)) ? 'clients' : 'members';
}
/** This caller's notices, or null when they could not be read (logged): the caller then sends no `platformNotices`. */
async function tenantNoticesFor(organizationId: string, currentUser: any): Promise<PlatformNotice[] | null> {
    try {
        return await db.getActiveTenantNotices(organizationId, await tenantNoticeAudienceOf(organizationId, currentUser));
    } catch (e) {
        log.warn('tenant notices unavailable — the answer carries no platformNotices', { organizationId, err: e });
        return null;
    }
}
/**
 * Put this caller's notices on a body that a settings spread has already filled: the server's answer when it was read,
 * and NO key when it was not, so neither an empty list nor a settings row of that name ever stands in for it.
 */
function placeTenantNotices(body: Record<string, unknown>, platformNotices: PlatformNotice[] | null): void {
    if (platformNotices === null) delete body.platformNotices;
    else body.platformNotices = platformNotices;
}

// =============================================================================
// MAINTENANCE on the boot
// =============================================================================
// While a window exists or the switch is on, the boot says so, decided here on the server (lib/maintenanceAdmin.ts
// passesMaintenance — the same answer the 503 gate gives every other read and every action), as `maintenance: { on, bypass,
// phase, window }`. `window` is the public projection and nothing else. The client's gate reads that answer and never
// `user.role`. In a close, a caller who does not pass gets the boot below and NOTHING read for it beyond the branding, and
// that only if the read succeeds in time (since the window, it is decided from the settings read alone, before
// resolveContext, so the page loads on a database that is moving). Its keys are a subset of the unauthenticated boot's plus
// `maintenance`: no currentUser, no org state, no notices. A caller who passes gets the full bundle with `maintenance: { on:
// true, bypass: true, ... }`. The key is only ever this server's answer.
export const MAINTENANCE_BOOT_KEYS = ['config', 'organizationId', 'slug', 'brandingConfig', 'themeConfig', 'discordConfig', 'platformSettings', 'maintenance'] as const;
export type MaintenanceBootPayload = Record<typeof MAINTENANCE_BOOT_KEYS[number], unknown>;

/** The boot's `maintenance` key. `bypass` is whoever asked passesMaintenance; a held caller is `false`. */
function maintenanceAnswer(facts: MaintenanceFacts | null | undefined, nowMs: number, bypass: boolean): MaintenanceBootAnswer {
    const phase = maintenancePhase(facts, nowMs);
    return { on: phase === 'closed', bypass, phase, window: publicWindow(facts, nowMs) };
}

/**
 * The boot of a caller the close holds on a tenant: public branding, the public theme, the signed-out tenant platform settings.
 * It answers before any identity is read, so it never carries force_logout_timestamp: a held member's requests are refused
 * anyway, and the boot after the close judges their session on the server.
 */
export function maintenanceBootPayload(input: {
    config: unknown;
    organizationId: string | undefined;
    slug: string | undefined;
    settings: { brandingConfig?: unknown; themeConfig?: unknown; discordConfig?: unknown } | null | undefined;
    platformSettings: MaintenanceFacts | null | undefined;
    nowMs?: number;
}): MaintenanceBootPayload {
    return {
        config: input.config,
        organizationId: input.organizationId,
        slug: input.slug,
        brandingConfig: pickPublicBranding(input.settings?.brandingConfig),
        themeConfig: pickPublicThemeConfig(input.settings?.themeConfig),
        discordConfig: publicDiscordConfig(input.settings?.discordConfig),
        platformSettings: pickSignedOutTenantPlatformSettings(input.platformSettings),
        maintenance: maintenanceAnswer(input.platformSettings, input.nowMs ?? Date.now(), false),
    };
}

/**
 * The closed page may name the org: its branding, only if both reads answer in time. Nothing else here is allowed to wait
 * on the database, and a failed read leaves the page without the org line (never a 404, never a hung boot).
 */
async function closedBootBranding(req: Request): Promise<{ organizationId?: string; slug?: string; settings: { brandingConfig?: unknown; themeConfig?: unknown; discordConfig?: unknown } | null }> {
    try {
        return await withinMs((async () => {
            const ctx = await resolveContext(req);
            if (ctx.type !== 'TENANT' || !ctx.organizationId) return { slug: ctx.slug, settings: null };
            const settings = await db.getBootSettings(ctx.organizationId);
            return { organizationId: ctx.organizationId, slug: ctx.slug, settings };
        })(), MAINTENANCE_READ_BOUND_MS);
    } catch (e) {
        log.warn('the closed boot goes without the org branding', { err: e });
        return { settings: null };
    }
}

/** The platform settings blob the boot reads once. */
type BootPlatformSettings = Awaited<ReturnType<typeof db.getPlatformSettings>>;

/**
 * The boot's maintenance decision, from the settings read alone (it never throws; on a failed read it serves the last known
 * window). `held` is the whole boot of a caller the close stops; otherwise `answer` is the key for this context, or null
 * when there is nothing to say here: no window, or a tenants-only window seen from the landing page or the portal.
 * `platformSettings` is the boot's one settings read (handleInitialState).
 */
async function bootMaintenanceFor(req: Request, res: Response, config: ClientBootConfig, platformSettings: BootPlatformSettings): Promise<{ held: Record<string, unknown> } | { answer: MaintenanceBootAnswer | null }> {
    const nowMs = Date.now();
    const phase = maintenancePhase(platformSettings, nowMs);
    if (phase === 'none') return { answer: null };
    const platformHost = platformHostOf(requestHostOf(req));
    if (platformHost && maintenanceScopeOf(platformSettings) !== 'platform_wide') return { answer: null };
    // Nothing to pass before the pause, so no read to find out.
    const token = phase === 'announced' ? null : sessionTokenOf(req.headers);
    const bypass = !!token && await passesMaintenance(token);
    if (phase !== 'closed' || bypass) return { answer: maintenanceAnswer(platformSettings, nowMs, bypass) };

    if (platformHost) {
        // The landing page and the portal read the switch off their public settings (their own walls); a window's close says
        // the same to them. pricingTiers is present because the portal maps over it. No read of its own, no org to name.
        return { held: {
            config,
            platformSettings: pickPublicPlatformSettings({ ...platformSettings, maintenance_mode: true, maintenance_scope: 'platform_wide' }),
            pricingTiers: [],
            maintenance: maintenanceAnswer(platformSettings, nowMs, false),
        } };
    }
    const branding = await closedBootBranding(req);
    return { held: maintenanceBootPayload({
        config, organizationId: branding.organizationId, slug: branding.slug, settings: branding.settings, platformSettings, nowMs,
    }) };
}

// =============================================================================
// RELEASE BRIEFING on the boot bundle — initial-state ONLY
// =============================================================================
// The viewer's release briefing rides the AUTHED boot bundle only while there is something to
// show: the viewer has not acked THIS build's release line AND at least one notice survives the
// reader's filters. A seen member's boot carries no key and reads no notice rows (unseenOnly).
// It is NOT on `main` — `main` is re-pulled on every reconnect / settings_update /
// features_update, and the briefing is static per release (a deploy reaches a tab through the
// build-drift reload, which re-reads the boot). After the ack, Help reads the same notices
// through the `release_notices` subset. The reader never throws for a DB fault; the catch is
// belt and braces — the briefing must never 500 the boot.
async function releaseBriefingForBoot(
    organizationId: string,
    viewer: { id: number; roleId?: number | null; permissions?: string[] },
): Promise<ReleaseBriefing | null> {
    try {
        const briefing = await db.getReleaseBriefing(organizationId, viewer, RELEASE_KEY, { unseenOnly: true });
        return !briefing.seen && briefing.notices.length > 0 ? briefing : null;
    } catch (e) {
        log.warn('release briefing unavailable on the boot bundle', { organizationId, err: e });
        return null;
    }
}

// =============================================================================
// LIVE EMERGENCY MESSAGES on the boot bundle — initial-state ONLY
// =============================================================================
// The releaseBriefing precedent: the key rides the AUTHED boot only when there is something —
// `liveEams` when the (non-Client) viewer holds a recipient row on a live thread — and never on
// `main`. A read that FAILED says so (`liveEamsUnavailable: true`, so the client re-reads) rather
// than booting as if nothing were live (no silent failure dressed as calm). A Client gets neither
// key, whatever happens below: the system Client ROLE ID is checked first (callerIsClient never
// throws), and getLiveEamsFor refuses one again. callerIsClient also answers true when the Client
// role cannot be placed (fail closed: the readers then give nobody a thread), and that is "could
// not tell", not "nothing is live": only a viewer ON the placed Client role gets {}. Never throws.
async function liveEamsForBoot(organizationId: string, viewer: Parameters<typeof db.getLiveEamsFor>[1]): Promise<EamBootKeys> {
    if (await callerIsClient(organizationId, viewer)) {
        const clientRoleId = (await db.getSystemRoles(organizationId).catch(() => null))?.client?.id;
        return typeof clientRoleId === 'number' && viewer.roleId === clientRoleId ? {} : { liveEamsUnavailable: true };
    }
    try {
        const liveEams = await db.getLiveEamsFor(organizationId, viewer);
        return liveEams.length > 0 ? { liveEams } : {};
    } catch (e) {
        log.warn('live emergency messages unavailable on the boot bundle', { organizationId, err: e });
        return { liveEamsUnavailable: true };
    }
}

/**
 * Read a SINGLE-VALUED query param.
 *
 * Express hands back an ARRAY for a duplicated param (`?id=a&id=b`). Read every
 * caller-supplied param through this so a non-string is treated exactly like a missing
 * one, mirroring the `typeof req.query.subset === 'string'` guard handleState already
 * had.
 */
function queryParam(req: Request, name: string): string | undefined {
    const v = req.query[name];
    return typeof v === 'string' ? v : undefined;
}

/** `main`'s parts: none is the whole; `config` is what a settings or module-switch save moves. */
export const MAIN_PARTS = ['config'] as const;
const MAIN_PART_REFUSED = Symbol('refused');
/** The `part` a `main` read asks for: undefined for the whole, MAIN_PART_REFUSED for anything else (an array included). */
function mainPartOf(req: Request): typeof MAIN_PARTS[number] | undefined | typeof MAIN_PART_REFUSED {
    const raw = req.query.part;
    if (raw === undefined) return undefined;
    return typeof raw === 'string' && (MAIN_PARTS as readonly string[]).includes(raw) ? raw as typeof MAIN_PARTS[number] : MAIN_PART_REFUSED;
}

// --- PUBLIC: slug format (shared by ?target=validate-slug and the manifest's ?slug) ---
// Format-invalid slugs are rejected without hitting the DB. Declared here rather than
// next to handleValidateSlug because handleManifest validates against it too — an
// unvalidated slug is an unbounded, unauthenticated cache/lookup key.
const SLUG_REGEX_PUBLIC = /^[a-z0-9]([a-z0-9-]{1,30}[a-z0-9])?$/;

// The ONE timestamp-cursor shape this file accepts is CURSOR_TIMESTAMP_RE
// (lib/requestStates.ts), imported above and shared with lib/db.ts getRequestsPage — the
// feed's `since` (handleFeed) and the requests page's `before` (handleState
// `requests_page`) both read it. Both values end up inside a PostgREST filter, so the
// shape is the boundary: a value that is not this is a 400 before any db call, never a
// silent empty result. The shape is checked and then Date-GATED on both paths; only the
// feed goes on to CANONICALISE its value (see the two cases for why the page must not).
// Do not declare a second, looser regex beside the import — the reader asserts the same
// const and throws, and a local copy is exactly the drift that const exists to prevent.

// Build a RequesterContext from a resolved currentUser for permission-aware
// field stripping. Returns null when there's no authenticated user.
function requesterFromUser(currentUser: any): RequesterContext | null {
    if (!currentUser) return null;
    return {
        id: currentUser.id,
        role: currentUser.role,
        permissions: currentUser.permissions || [],
        // The caller's own office grants, for their own row alone (lib/db/userFilters.ts).
        officePermissions: currentUser.officePermissions,
        officeGrantsUntil: currentUser.officeGrantsUntil,
    };
}

/**
 * The org half of the user strip: the system Client ROLE ID, which decides whose reputation
 * staff may read (a Client subject's, never a member's). A read that fails, or an org with no
 * Client role, answers null, and then no non-self row carries reputation (fail closed).
 */
async function stripContextFor(organizationId: string | undefined): Promise<StripContext> {
    if (!organizationId) return { clientRoleId: null };
    try {
        const roles = await db.getSystemRoles(organizationId);
        const id = roles?.client?.id;
        return { clientRoleId: typeof id === 'number' ? id : null };
    } catch (e) {
        log.warn('the Client role id could not be read — no reputation on non-self rows', { organizationId, err: e });
        return { clientRoleId: null };
    }
}

/**
 * The settings blob and the duty board of one answer (the boot, `main`), each read ONCE and handed down (lib/db.ts
 * SharedReads): the board takes its mode and timeout off the blob, and the answer's `dutyMode` and `onDutyCount` are the
 * board's. The board waits for the Client ROLE ID, which decides whether its crews ride (stripContextFor never rejects). A
 * settings read that fails fails the answer, as it always did. Nothing here outlives the answer.
 */
function settingsAndDuty(organizationId: string, viewer: Parameters<typeof db.getDutyBoard>[1], stripCtx: Promise<StripContext>) {
    // A Client's and a branding editor's read keeps the terms' text; the Client is told by the role id the strip context
    // reads anyway (a wait only while the roles cache is cold, never a statement).
    const settings = startRead(() => db.getMemberSettings(organizationId, { viewer, clientRoleId: stripCtx.then((c) => c.clientRoleId) }));
    const duty = startRead(async () => {
        const [blob, c] = await Promise.all([settings, stripCtx]);
        return db.getDutyBoard(organizationId, viewer, { clientRoleId: c.clientRoleId, settings: dutySettingsOf(blob.brandingConfig) });
    });
    return { settings, duty };
}

/**
 * Is the caller on the org's system Client role (isClientCaller — the ROLE ID, never the derived
 * tier)? Fails closed: a Client role that cannot be placed, or an answer that cannot be read, is a
 * Client (every caller here denies a Client something).
 */
async function callerIsClient(organizationId: string | undefined, currentUser: any): Promise<boolean> {
    try {
        return await db.isClientCaller(organizationId, currentUser);
    } catch (e) {
        log.warn('Client-role check failed — read as a Client', { organizationId, err: e });
        return true;
    }
}

/** personnel_record's ?id= (and nothing looser): a positive integer without a sign, a zero, a space or a 1e3. */
const PERSONNEL_RECORD_ID_RE = /^[1-9][0-9]{0,9}$/;

/**
 * The by-id `*_detail` subsets' `?id=`, by the shape of the column it is compared with: a `uuid`, an `int4` (integer,
 * to 2,147,483,647), an `int8` (bigint, to the safe-integer range) or a service request's `SR-` id. handleState checks
 * it once, after every read gate and before the switch, so no reader ever compares a malformed value with its column:
 * Postgres refused one with a cast error (22P02, 22003) that surfaced as a 500 and an error log. A malformed id names
 * no record of any org, so its 400 tells nothing about one. `event_detail` checks its own id in its reader (a malformed
 * one is the event's ONE 404). A new `*_detail` case joins this map.
 */
export type DetailIdShape = 'uuid' | 'int4' | 'int8' | 'request';
export const DETAIL_SUBSET_ID: Readonly<Record<string, DetailIdShape>> = Object.freeze({
    user_detail: 'int4',
    request_detail: 'request',
    operation_detail: 'uuid',
    warehouse_catalog_detail: 'int8',
    warehouse_stock_detail: 'int8',
    warehouse_requests_detail: 'uuid',
    finance_account_detail: 'int8',
    finance_ledger_detail: 'uuid',
    finance_statement_detail: 'uuid',
    qm_catalog_detail: 'int8',
    qm_location_detail: 'int8',
    qm_issuance_detail: 'int8',
    hr_job_detail: 'uuid',
    hr_transfer_detail: 'uuid',
    hr_template_detail: 'int4',
    hr_position_detail: 'int4',
    user_ship_detail: 'int4',
    fleet_group_detail: 'int4',
});
/** The detail subsets whose reader checks the id's shape itself, before any read. */
export const DETAIL_SUBSET_ID_CHECKED_BY_READER: readonly string[] = Object.freeze(['event_detail']);
const INT4_MAX = 2147483647;

/**
 * The member a `personnel_record` or `user_detail` names, read with the reader and the select its case reads it with, its one statement started beside the ban and
 * acting-user reads (lib/db/users.ts startUserForRecord, startUserDetailRead; the rest of the reader, its log and any statement it leads to, runs only when its case finishes
 * it). Started only for an id with the shape both cases take (int4, PERSONNEL_RECORD_ID_RE), so an id either refuses by shape starts nothing, and no other subset ever does.
 * Awaited only by its own case, after every gate has passed (the platform ban, the org ban, the Client denial, the staff-view check, the id's shape); a refused request
 * returns without awaiting it, its answer dropped unread and its rejection held by startRead (nothing unhandled, nothing of it in the answer, the refusal's words and timing
 * the same whether the member exists or not).
 */
type SubjectBeside =
    | { subset: 'personnel_record'; id: number; read: ReturnType<typeof db.startUserForRecord> }
    | { subset: 'user_detail'; id: number; read: ReturnType<typeof db.startUserDetailRead> };

function startSubjectBeside(subset: string | undefined, rawId: string | undefined, organizationId: string, viewer: Pick<User, 'id' | 'permissions'>): SubjectBeside | null {
    if (subset !== 'personnel_record' && subset !== 'user_detail') return null;
    if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return null;
    const id = Number(rawId);
    if (id > INT4_MAX) return null;
    // The record's subject select is the viewer's (recordPlanFor: the session member's ROLE grants and whether it is their
    // own record, all it may decide on before the acting read resolves); the strip stays the record's authority.
    return subset === 'personnel_record'
        ? { subset, id, read: db.startUserForRecord(id, organizationId, db.recordPlanFor(viewer, id)) }
        : { subset, id, read: db.startUserDetailRead(id, organizationId) };
}

/** Why a detail subset's `?id=` is refused (a 400), or null when it has the shape its column takes. */
export function detailIdProblem(shape: DetailIdShape, raw: string | undefined): 'Missing id parameter' | 'Invalid id parameter' | null {
    if (!raw) return 'Missing id parameter';
    let ok: boolean;
    if (shape === 'uuid') ok = UUID_ID.re.test(raw);
    else if (shape === 'request') ok = ENTITY_ID.request.re.test(raw);
    else ok = /^[1-9][0-9]{0,15}$/.test(raw) && Number(raw) <= (shape === 'int4' ? INT4_MAX : Number.MAX_SAFE_INTEGER);
    return ok ? null : 'Invalid id parameter';
}

/** The query values the Academy's reads take (each a single string, or absent). */
const ACADEMY_QUERY_KEYS: readonly string[] = Object.freeze([
    'id', 'member', 'limit', 'after', 'q', 'delivery', 'stage', 'access', 'sort', 'tab', 'course', 'cert', 'unit', 'due',
    'reviews_before', 'lacking_after', 'due_after', 'side', 'holders_after',
]);
const ACADEMY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An Academy page size: absent is ACADEMY_PAGE_MAX; 1 to ACADEMY_PAGE_MAX written plainly; anything else null (a 400). */
function parseAcademyLimit(raw: string | undefined): number | null {
    if (raw === undefined || raw === '') return ACADEMY_PAGE_MAX;
    if (!/^[1-9][0-9]{0,2}$/.test(raw)) return null;
    const n = Number(raw);
    return n <= ACADEMY_PAGE_MAX ? n : null;
}
/** A value from a closed list: absent is null, one of `allowed` itself, anything else 'bad' (a 400). */
function oneOfOrBad<T extends string>(raw: string | undefined, allowed: readonly T[]): T | null | 'bad' {
    if (raw === undefined || raw === '') return null;
    return (allowed as readonly string[]).includes(raw) ? raw as T : 'bad';
}

// --- READ-PATH AUTHORIZATION --- The GET /api/query state surface historically
// enforced ONLY org membership and never per-resource permissions, so any
// authenticated org member (including a low-privilege Client) could read sensitive
// subsets. Map the sensitive subsets to the same permission strings used by the
// api/services.ts dispatcher and the UI nav gates. Subsets not listed here remain
// readable by any authenticated org member. Exported so
// tests/readPermParity.test.ts can verify it against the canonical permission
// catalog (it was module-private, so no parity test could import it — the
// divergence the in-file comment above documents for `alliances`).
export const SUBSET_REQUIRED_PERMISSION: Record<string, string> = {
    // `warrants`, `warrant_detail`, `intel` and `bulletin_detail` are RETIRED (RETIRED_SUBSETS, below): a stale tab
    // is told in words before any gate. The Intelligence reads are each listed at the end of this map.
    hr: 'hr:view',
    operations: 'operations:view',
    // The centre's Past: older Concluded operations a page at a time, the list's own read and rules
    // (lib/db/opsPast.ts). Every gate `operations` has: this permission, the Client ROLE ID, the Operations switch.
    operations_past: 'operations:view',
    // v16 Events EA: the Events tab and an event's page, on Operations' read.
    events: 'operations:view',
    event_detail: 'operations:view',
    // Patch day: the org's open offer for the card, on the era's own permission (lib/db/patchDay.ts).
    patch_offer: 'admin:data:era',
    // What lowering the duty mode would end (the console's mode setting), on the setting's own write gate.
    duty_mode_preview: 'admin:config:branding',
    // Branding's listing state, the roster's count, the copy behind and the move's notice
    // (lib/db/brandIdentity.ts readBrandingFace), on Identity's own write gate.
    branding_face: 'admin:config:branding',
    // The unit page, on the unit feed's own gate (unit:get_feed). Each section is gated again inside the reader
    // (fleet:view, operations:view, the lead or a unit manager), and a restricted unit is a count to an outsider.
    unit_page: 'user:view:roster',
    // Modules added after the original gate shipped were readable by ANY
    // authenticated org member (incl. Clients) because they were never added to
    // this map — most severely the v15 `alliances` bundle. Gate every subset
    // whose UI nav is permission-gated, matching the *:view strings used by the
    // dispatcher.
    government: 'gov:view',
    // What a restructure would do, by name (every holder, every vote under way): gov:admin's, as the act is.
    gov_restructure_preview: 'gov:admin',
    // Academy ladder (lib/permissionImplications.ts: manage ⊇ instruct ⊇ view). The three records mapped at academy:view
    // keep this gate in front of their reader, which decides the rest (ONE 404). `academy_transcript` is deliberately
    // ABSENT: a service-file reader may hold no academy permission; its reader decides, under the Academy switch and the
    // Client role id.
    academy_learning: 'academy:view',
    academy_catalogue: 'academy:view',
    academy_course: 'academy:view',
    academy_enrolment: 'academy:view',
    academy_run: 'academy:view',
    academy_instruction: 'academy:instruct',
    academy_courses: 'academy:instruct',
    academy_runs: 'academy:instruct',
    academy_signoff: 'academy:manage',
    academy_records: 'academy:manage',
    // The lesson form's read, on its writers' gate (academy:instruct, as update_lesson); the reader admits only the course's
    // editors (assertCanEditCourse) and answers the ONE 404 to anyone else.
    academy_lesson: 'academy:instruct',
    warehouse: 'warehouse:view',
    warehouse_catalog: 'warehouse:view',
    warehouse_stock: 'warehouse:view',
    warehouse_requests: 'warehouse:view',
    fleet: 'fleet:view',
    wiki: 'wiki:view',
    // A page as its reader may read it, the picker's other kinds, and the two previews. Each page id passes the page's read
    // gate first (ONE 404 for missing, foreign and unreadable); the classify preview's handler also requires wiki:add_page
    // or wiki:edit_page. Client-refused by ROLE ID and behind the Wiki switch, like `wiki`.
    wiki_page: 'wiki:view',
    wiki_link_targets: 'wiki:view',
    wiki_delete_preview: 'wiki:delete_page',
    wiki_classify_preview: 'wiki:view',
    // Wanted (labels only from pages the reader may read) and Linked from (the page's read gate first, one 404).
    wiki_wanted: 'wiki:view',
    wiki_backlinks: 'wiki:view',
    // The home's blocks and search by section, each over the pages the reader may read (the gate in SQL).
    wiki_home: 'wiki:view',
    wiki_search: 'wiki:view',
    // The member's own drafts (a draft of a page they may no longer read is withheld).
    wiki_drafts: 'wiki:view',
    // A lesson author's warning before a page becomes required reading (a count only); the handler also asks
    // academy:instruct and assertCanEditCourse, and the page's read gate (ONE 404).
    wiki_reading_check: 'wiki:view',
    // Admin-console data. NOTE these two entries only fail-close a DIRECT
    // `?subset=settings|discord` probe — they are not, on their own, the boundary.
    // The member-facing settings blob deliberately rides `main` / `initial-state`
    // (the client never fetches subset=settings at all), and getState() spreads the
    // Discord state into the same bundles. The sensitive residue is therefore closed
    // where it actually travels: intelSharingConfig by an unconditional delete in
    // stripSecrets, and hrConfig + the Discord rank/role mappings by
    // GATED_BUNDLE_SLICES. Keep those in step with these.
    settings: 'admin:access',
    // The Discord rank/role sync map is Connections › Discord's, on its own permission — a Dispatcher
    // (admin:access) loses a read they never had a screen for.
    discord: 'admin:config:discord',
    // The org's office grant policy (the switch, the released list, its version) — the roles editor owner's.
    // Client-refused (SUBSET_DENIED_TO_CLIENTS).
    office_grant_policy: 'admin:config:roles',
    // The office editor's list (gov:admin, the office writer's own gate) and one member's office grants (the roles
    // editor owner's, admin:config:roles). Both Client-refused (SUBSET_DENIED_TO_CLIENTS).
    gov_office_grants: 'gov:admin',
    member_office_grants: 'admin:config:roles',
    // The open access asks, the role managers' page (People › Access asks). `permission_holders` and
    // `my_access_asks` are absent on purpose (any non-Client member: the allowlist and the session member decide).
    access_asks: 'admin:config:roles',
    // Phase 4 by-id detail subsets — same view perm as their list subset. The
    // detail fetcher additionally replicates the list's clearance/scope filter
    // (e.g. getOperationById applies the operations clearance cap + joint-org
    // visibility), so a user with the view perm still only reads rows the list
    // would have shown them.
    operation_detail: 'operations:view',
    warehouse_catalog_detail: 'warehouse:view',
    warehouse_stock_detail: 'warehouse:view',
    warehouse_requests_detail: 'warehouse:view',
    // Partners (lib/link/reads.ts): who they are and what they show us; their operations on our calendar.
    link_partners: 'alliance:view',
    link_partner_shares: 'alliance:view',
    link_partner_talk: 'alliance:manage',
    link_operations: 'operations:view',
    link_operation: 'operations:view',
    // Finances was historically RPC-only (finance:* actions); these subsets are
    // the Phase-4 query-side surface, gated like the dispatcher's finance:view.
    finances: 'finance:view',
    finances_overview: 'finance:view',
    finance_account_detail: 'finance:view',
    finance_ledger_detail: 'finance:view',
    // The ledger page and the treasury's position read on the ledger's own permission; another member's money is the
    // desk's (finance:approve); who sees the money is the treasurer's (finance:manage). `finance_my` is deliberately
    // ABSENT: the caller's own money needs no finance:view (it is theirs, under either preset) — the server scopes it to
    // the caller and takes no subject from the request. It is Client-denied and Finances-gated below.
    finance_ledger: 'finance:view',
    finance_position: 'finance:view',
    finance_member: 'finance:approve',
    // What waits on the desk for one member. `finance_treasurers` is deliberately ABSENT, as `finance_my` is: any
    // non-Client member's first money screen names who keeps the treasury. Client-denied and Finances-gated below.
    finance_desk_member: 'finance:approve',
    finance_books: 'finance:manage',
    // 16.0.6: the operations ready to settle alone, the bundle's treasurer slice (what `finances:ready_update` re-reads).
    finances_ready: 'finance:manage',
    // The Treasury's statement and drift facts, and one statement by id, wherever the Treasury reads.
    finance_checks: 'finance:view',
    finance_statement_detail: 'finance:view',
    finance_alt_entries: 'finance:view',
    // Quartermaster — likewise RPC-only before Phase 4. Two-stage bundles
    // preserve the view's lazy tabs: 'quartermaster' is the mount load,
    // 'qm_issuances' loads on the Issuances tab. Aggregate side-effect subsets
    // (qm_stock_health / qm_member_records) recompute derived slices that
    // can't be patched by id.
    quartermaster: 'qm:view',
    // Every read that names another member's kit is qm:manage. A member reads their own kit through `qm_mine`
    // and their own Q-Record through `qm_record` (self or qm:manage, in the handler). qm_member_records is
    // deleted.
    qm_issuances: 'qm:manage',
    qm_stock_health: 'qm:view',
    qm_catalog_detail: 'qm:view',
    qm_location_detail: 'qm:view',
    qm_issuance_detail: 'qm:manage',
    qm_queue: 'qm:manage',
    qm_unit_asks: 'qm:manage',
    // Who on an operation's roster has kit on issue; the operation itself through its projection, in the handler.
    op_kit: 'qm:manage',
    qm_overdue: 'qm:manage',
    qm_shelf: 'qm:view',
    // `qm_mine`, `qm_record`, `logistics_short`, `logistics_supply` and `op_local_stock` (each: kit qm:view, commodity warehouse:view), `logistics_movements`,
    // `logistics_work` (each kind on its own permission) and `logistics_era` are gated IN THEIR HANDLERS. HR detail subsets — same gate as the 'hr' bundle.
    // `hr_application_detail` and `hr_interview_detail` are RETIRED (no application or interview rides hr_update by id, so nothing asks for one;
    // RETIRED_SUBSETS).
    hr_job_detail: 'hr:view',
    hr_transfer_detail: 'hr:view',
    hr_template_detail: 'hr:view',
    hr_position_detail: 'hr:view',
    user_ship_detail: 'fleet:view',
    fleet_group_detail: 'fleet:view',
    // The fleet register's reads (lib/db/fleetReads.ts, fleetBerths.ts, fleetReadiness.ts). The member's hangar and the
    // catalogue on the member's own permission; the register and the groups on fleet:view (fleet:manage satisfies it);
    // the three staff pages on fleet:manage. `fleet_hull` and `fleet_berths` are deliberately ABSENT: the hull's gate is
    // "the hull's owner (fleet:manage_own) or a fleet viewer" and the berth list's "a member placing their own hull
    // (fleet:manage_own) or a fleet viewer labelling the register (fleet:view, which fleet:manage satisfies — the staff
    // who edit the berths)", which one string cannot say: the handlers hold them.
    fleet_hangar: 'fleet:manage_own',
    fleet_catalog: 'fleet:manage_own',
    fleet_register: 'fleet:view',
    fleet_groups: 'fleet:view',
    fleet_readiness: 'fleet:manage',
    fleet_calendar: 'fleet:manage',
    fleet_maintenance: 'fleet:manage',
    // The officers' loans list (lib/db/fleetReads.ts readLoans).
    fleet_loans: 'fleet:manage',
    // The officers' repairs list (lib/db/fleetRepairReads.ts readRepairs).
    fleet_repairs: 'fleet:manage',
    // The diagram library and one diagram (lib/db/fleetDiagramReads.ts).
    fleet_diagrams: 'fleet:view',
    fleet_diagram: 'fleet:view',
    // A diagram's readings, the live chain and berth maps, and an operation's ORBAT (the op read in FULL too).
    fleet_diagram_reading: 'fleet:view',
    fleet_command_diagram: 'fleet:view',
    fleet_berth_diagram: 'fleet:view',
    fleet_op_orbat: 'fleet:view',
    // The org's places, with what sits at each. Deliberately NOT in SUBSET_REQUIRED_FEATURE:
    // places are outside both store switches, so a Warehouse-only (or stores-off) org keeps
    // them. qm:view / warehouse:view holders reach it by the ladder.
    places: 'org:places:view',
    // The nets editor's read (OPERATE › Comms › Nets) — every standing and unit net with its
    // advisory hear / speak lists. On the permission every comms:* write sits on: comms:manage, with
    // radio:manage its alias. Deliberately NOT in SUBSET_REQUIRED_FEATURE: comms is not an optional
    // module (lib/modules.ts).
    comms_nets: 'comms:manage',
    // The Discord bot's panel on Connections › Discord: that page's own permission. Discord is no module, so no feature entry;
    // Client-refused below. It carries no token and no key (lib/commsBot/link.ts readBotPanel).
    discord_bot: 'admin:config:discord',
    // `voice_nets` (the dock's nets) and `voice_inbox` (my open orders and the calls pinned on my nets)
    // are deliberately ABSENT, and absent from SUBSET_DENIED_TO_CLIENTS too: any authed member reads
    // them, a Client included — a Client's request net and an invite to it ride them. Neither can be
    // widened by a permission because neither takes a subject from the request; the server scopes both
    // to the caller (lib/db/commsHear.ts listVoiceNets; the minter's floor in bulk; lib/db/
    // commsVoice.ts getVoiceInbox; OPERATE › Broadcasts (the emergency-message log) and one message's
    // "who didn't get it"; on the sender permission (seen is readable only here, only by those who may
    // send one). No module switch gates an EAM, so neither is in SUBSET_REQUIRED_FEATURE. `eam_live` is
    // deliberately absent: its gate is the viewer's own recipient row.
    eam_log: 'admin:broadcast:eam',
    eam_delivery: 'admin:broadcast:eam',
    // One thread whole, for exactly the log's readers (the same permission, Client-refused below).
    eam_thread: 'admin:broadcast:eam',
    // The console's Analytics, on the permission the old landing sat on. The other console subsets are
    // handler-gated on the page registry (lib/adminConsole/pages.ts — any of a page's own permissions,
    // which one string cannot say), so they are not here; all five are Client-refused below.
    admin_analytics: 'admin:access',
    // The Government reads, every one on gov:view. The projection's gate is narrower (an electoral officer who is not a
    // candidate, outside the electorate or has voted) and is the reader's: ONE 404 for everyone else, so a non-officer
    // cannot tell a refusal from a missing election.
    gov_overview: 'gov:view',
    gov_office: 'gov:view',
    gov_elections: 'gov:view',
    gov_bills: 'gov:view',
    gov_statutes: 'gov:view',
    gov_motions: 'gov:view',
    gov_orders: 'gov:view',
    gov_election: 'gov:view',
    gov_bill: 'gov:view',
    gov_motion: 'gov:view',
    gov_order: 'gov:view',
    gov_election_projection: 'gov:view',
    gov_citizen: 'gov:view',
    // One member's live seats (the member record's Posts held): no more than the Overview's structure shows.
    gov_member_seats: 'gov:view',
    // Justice's lists (030, a closed hearing only to those in it) and the mode setting's read. `gov_case` and
    // `gov_judgment` are deliberately ABSENT: their reader decides (gov:view on a hearing not closed, or anyone in the
    // case), ONE 404 otherwise, so a member in a case without gov:view still opens it. `gov_my_cases` is absent too: its
    // reader scopes it to the viewer (the cases they are in, whatever they hold).
    gov_cases: 'gov:view',
    gov_judgments: 'gov:view',
    gov_justice_setup: 'gov:admin',
    // The Intelligence reads (lib/db/intel/reads/**). Advisories read on intel:view (the switch on, the clearance and caveat
    // gate in SQL). The queue is a verifier's; Sources and feeds intel:manage's. Every reader then holds the reader to their
    // clearance and caveats (lib/intelReader.ts; intel:manage alone bypasses).
    intel_index: 'intel:view',
    intel_subject: 'intel:view',
    intel_subject_records: 'intel:view',
    intel_record: 'intel:view',
    intel_peek: 'intel:view',
    intel_advisories: 'intel:view',
    intel_advisory_notes: 'intel:view',
    intel_bulletins: 'intel:view',
    intel_tasks: 'intel:view',
    intel_watch_board: 'intel:view',
    intel_queue: 'intel:verify',
    intel_queue_count: 'intel:verify',
    intel_sources: 'intel:manage',
    intel_feeds: 'intel:manage',
    // The filer's own waiting questions, for the filer who opens no file (intel:create alone).
    intel_my_questions: 'intel:create',
    // The same filer's own filed reports and what came of each (their rows alone, nothing of the file).
    intel_my_reports: 'intel:create',
    // Whether a partner reads our bulletins by a plain feed key, for whoever raises one (the level alone, never a key).
    intel_bulletin_key: 'intel:create',
    // A subject's Associates and a verifier's open asks for eyes, paged (they rode the first open page of intel_tasks,
    // on the same intel:verify).
    intel_subject_associates: 'intel:view',
    intel_eyes: 'intel:verify',
    // By place, the Index's records counted per catalogue place (the Index's gate).
    intel_places: 'intel:view',
    // The People Ops reads (lib/db/peopleOpsReads/**). Casework's own reads on hr:recruiter (the ladder: hr:manager
    // and hr:admin satisfy it), the console's setup on hr:admin. Deliberately ABSENT, each gated in its reader or
    // handler because one string cannot say it: `people_needs_you` (any member; every band their own),
    // `people_casework` (hr:recruiter OR admin:user:ban), `people_case` (caseAccess, ONE 404; the subject's own view),
    // `people_interviews` (mine: any panellist; all: hr:recruiter), `people_my_requests` (self) and `people_openings`.
    people_recruitment: 'hr:recruiter',
    people_onboarding: 'hr:recruiter',
    // AWARDS PENDING on the centre rail. Absent from nothing: denied to Clients and feature-gated beside it.
    ops_awards_pending: 'admin:award:commendation',
    ops_my_commends: 'operations:view',
    people_ops_search: 'hr:recruiter',
    member_casework: 'hr:recruiter',
    people_ops_setup: 'hr:admin',
    // The core ban reads.
    ban_appeals: 'admin:user:ban',
    ban_appeal: 'admin:user:ban',
    member_platform_ban: 'admin:user:ban',
    // The owed "Removal recommended" rows from either source (a People Ops finding, a court judgment), the desk that
    // answers them, for the console's Bans page.
    owed_removals: 'admin:user:ban',
    // The console client register and record's word per client (the request window's rule, lib/db/requestCaution.ts).
    intel_client_words: 'intel:view',
    // Member reports' three lanes (lib/db/support/queue.ts). No module switch: Help is core.
    support_triage: 'support:triage',
    // The help panel's house rules, pages of the org's Wiki (lib/db/support/houseRules.ts, the Wiki's read rule in SQL).
    help_house_rules: 'wiki:view',
    // The org's audit log (058, lib/db/auditLog.ts): Platform › Audit log. No module switch: the console is core.
    audit_log: 'admin:audit:view',
};

/** The People Ops reads behind the People Ops switch (every one but the three core ban reads). */
export const PEOPLE_OPS_SUBSETS: readonly string[] = Object.freeze([
    'people_needs_you', 'people_casework', 'people_case', 'people_recruitment', 'people_interviews', 'people_onboarding',
    'people_my_requests', 'people_ops_search', 'people_ops_setup', 'member_casework', 'people_openings',
]);
/** The core ban reads, Client-denied, outside every module switch. */
export const CORE_BAN_SUBSETS: readonly string[] = Object.freeze(['ban_appeals', 'ban_appeal', 'member_platform_ban', 'owed_removals']);

/** The query values the People Ops reads take (each a single string, or absent). */
const PEOPLE_QUERY_KEYS: readonly string[] = Object.freeze([
    'id', 'limit', 'after', 'before', 'q', 'kind', 'tier', 'owner', 'state', 'view', 'scope', 'vacancy', 'source', 'case',
]);

/** The Intelligence reads, in one list (every one Client-denied and behind the Intelligence switch). */
export const INTEL_SUBSETS: readonly string[] = Object.freeze([
    'intel_index', 'intel_subject', 'intel_subject_records', 'intel_record', 'intel_peek', 'intel_advisories',
    'intel_advisory_notes', 'intel_bulletins', 'intel_tasks', 'intel_watch_board', 'intel_queue', 'intel_queue_count',
    'intel_sources', 'intel_feeds', 'intel_my_questions', 'intel_my_reports', 'intel_subject_associates', 'intel_eyes', 'intel_places',
    'intel_bulletin_key',
]);

/** The query values the Intelligence reads take (each a single string, or absent). */
const INTEL_QUERY_KEYS: readonly string[] = Object.freeze([
    'id', 'limit', 'before', 'after', 'q', 'word', 'kind', 'tag', 'advisory', 'decaying', 'source', 'place', 'state', 'subject',
]);

/**
 * `intel_subject_records`: the subject's chronology under the dossier's ONE 404 (a subject missing, another org's, or one
 * the reader can see nothing about answers null, so the records read never says more than the file would).
 */
async function readSubjectRecordsPageFor(organizationId: string, reader: IntelReader, subjectId: string, page: { before: IntelKeyset | null; limit: number }) {
    const sight = await readSubjectSightFor(organizationId, reader, subjectId);
    if (!sight) return null;
    return readSubjectRecordsPage(organizationId, reader, subjectId, page);
}

/**
 * Subsets that are gone. A stale tab asking for one is told in words (410), after authentication and before any gate,
 * never served [] and never a fall-through to the bundle.
 */
export const RETIRED_SUBSETS: Readonly<Record<string, string>> = Object.freeze({
    warrants: RETIRED_INTEL_SUBSET_WORDS.advisory,
    warrant_detail: RETIRED_INTEL_SUBSET_WORDS.advisory,
    intel: RETIRED_INTEL_SUBSET_WORDS.intel,
    bulletin_detail: RETIRED_INTEL_SUBSET_WORDS.intel,
    // An application is a case and never rides hr_update by id, so its by-id patch read went with the signal.
    hr_application_detail: PEOPLE_OPS_RETIRED_SUBSET_WORDS,
    // An interview's by-id patch read. Reschedule reads the sheet (people_interviews?id=), the case file its interviews
    // (people_interviews?case=), and no interview change carries its id.
    hr_interview_detail: PEOPLE_OPS_RETIRED_SUBSET_WORDS,
    // The v15 member bundle. Learning, the Catalogue, Home's My courses and me › Learning read their own.
    academy_my: ACADEMY_RETIRED_WORDS,
    // The v15 staff bundle (every course, drafts included, and every run to any instructor). The shell's in-review count
    // reads academy_courses' partition, People in flight its hidden run off academy_course's staff side.
    academy: ACADEMY_RETIRED_WORDS,
    // The v15 Alliances bundle and its by-id patch reads. Relations reads alliance_board, the Inbox
    // alliance_inbox and alliance_conversation, the partner record alliance_partner (its notes and record bands).
    alliances: ALLIANCES_RETIRED_WORDS,
    alliance_detail: ALLIANCES_RETIRED_WORDS,
    alliance_note_detail: ALLIANCES_RETIRED_WORDS,
    alliance_health_detail: ALLIANCES_RETIRED_WORDS,
    alliance_conversations: ALLIANCES_RETIRED_WORDS,
    ...GONE_SUBSETS,
});

/**
 * Subsets a CLIENT may never read, whatever permissions their role carries.
 *
 * The read-side half of api/services.ts's CLIENT_DENIED_NAMESPACES — see the
 * reasoning there. Every academy subset sits behind a real academy:* permission
 * (no Client role is seeded with any), and they are listed here anyway: a
 * permission is a row in role_permissions, and the Client role's lock lives only on
 * the tenant write path (updateRolePermissions) — pre-lock drift, the seeder,
 * repairDatabase and direct SQL all bypass it. This is the invariant that says the
 * Academy is not a client-facing surface at all, whatever ended up granted.
 *
 * Exported for tests/academyClientGate.test.ts, which pins it against the
 * dispatcher's namespace list so the two halves cannot drift apart.
 *
 * `places`: the read half of the dispatcher's `org:places:` denial. The subset name
 * is not its namespace's first segment, so the parity test maps it explicitly.
 *
 * The four finance subsets: the read half of the dispatcher's `finance:` denial. Each is
 * already gated on finance:view, which no Client default carries.
 *
 * `comms_nets`: the read half of the dispatcher's `comms:` denial (the parity test maps it by its
 * first segment). A Client's request net is never read here; it rides the request.
 *
 * `personnel_record`: the member record, the read half of the dispatcher's `personnel:` denial. A
 * Client has no record and reads none, their own included (the Client keeps "My account"). It is
 * deliberately NOT in SUBSET_REQUIRED_PERMISSION: the gate is "self, or a staff view permission",
 * which one permission string cannot say (the user_detail precedent). `personnel_history_page` pages
 * the record's older operations and requests under the record's own gates, so it is denied to Clients
 * the same way and sits in neither map either.
 *
 * The three `eam_*` subsets: the read half of the dispatcher's `broadcast:` denial (the parity
 * test maps them to it). An EAM never reaches a Client: the recipient snapshot leaves the Client
 * role out by its ID, the live read refuses one, and this refuses them first.
 *
 * `operations` and `operation_detail`: the read half of the dispatcher's `operation:` denial. The
 * bundle's operations keys are dropped for a Client by projectBundleForViewer.
 */
/**
 * The records whose reader decides (not in SUBSET_REQUIRED_PERMISSION), refused to a Client by the Client ROLE ID like every
 * other entry below, but in the words of their ONE 404: a Client, a stranger and a missing record read the same.
 */
export const SUBSET_CLIENT_GONE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    gov_case: JUSTICE_GONE_WORDS.case,
    gov_judgment: JUSTICE_GONE_WORDS.judgment,
    // The Academy's four reader-decided records (and the lesson form's read).
    academy_course: ACADEMY_GONE_WORDS,
    academy_enrolment: ACADEMY_GONE_WORDS,
    academy_run: ACADEMY_GONE_WORDS,
    academy_transcript: ACADEMY_GONE_WORDS,
    academy_lesson: ACADEMY_GONE_WORDS,
});

/**
 * A record whose module is switched off answers its ONE 404 rather than the switch's 403, because nothing in its gate
 * says the module is the reason.
 */
export const SUBSET_FEATURE_OFF_GONE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    academy_transcript: ACADEMY_GONE_WORDS,
});

export const SUBSET_DENIED_TO_CLIENTS: readonly string[] = [
    'places',
    'finances', 'finances_overview', 'finances_ready', 'finance_account_detail', 'finance_ledger_detail',
    // The five treasury reads — `finance_my` above all, the one with no finance:view gate.
    'finance_ledger', 'finance_position', 'finance_my', 'finance_member', 'finance_books',
    // The desk's filter by member, and who keeps the treasury (refused to a Client by role id).
    'finance_desk_member', 'finance_treasurers',
    'finance_checks', 'finance_statement_detail', 'finance_alt_entries',
    'comms_nets', 'discord_bot',
    // Its readers are scoped inside (a member their own lines), so it is not in SUBSET_REQUIRED_PERMISSION; a Client has no comms page
    // and is refused it by role id.
    'comms_log',
    'personnel_record', 'personnel_history_page',
    // The unit page, the read half of the dispatcher's `unit:` denial. A Client sits in no unit.
    'unit_page',
    'eam_live', 'eam_log', 'eam_delivery', 'eam_thread',
    'operations', 'operations_past', 'operation_detail', 'ops_awards_pending', 'ops_my_commends',
    // v16 Events EA: a Client reaches no event but the public page's (by the Client ROLE ID, the read half of `event:`).
    'events', 'event_detail', 'patch_offer',
    // A Client gets no names and no ask (by the Client ROLE ID; an unplaced Client fails closed).
    'permission_holders', 'my_access_asks', 'access_asks',
    // The admin console's reads — the read half of the console actions (api/services.ts
    // CLIENT_DENIED_ACTIONS). No Client default opens a console page; this is the belt over drift.
    'console_home', 'console_page_meta', 'structure', 'admin_analytics', 'admin_data', 'console_modules',
    // The org's office grant policy, the read half of the two policy actions (CLIENT_DENIED_ACTIONS).
    'office_grant_policy',
    // What offices carry (the office editor's list) and one member's office grants.
    'gov_office_grants', 'member_office_grants',
    // The logistics reads. A Client holds no kit and keeps no stores; the belt over drift.
    'qm_mine', 'qm_record', 'qm_queue', 'qm_unit_asks', 'qm_overdue', 'qm_shelf',
    'logistics_short', 'logistics_supply', 'logistics_movements', 'logistics_work', 'logistics_era',
    'op_kit', 'op_local_stock',
    // The fleet reads, the legacy three included — the read half of the dispatcher's `fleet:` denial. A Client
    // keeps no hangar and reads no register.
    'fleet', 'user_ship_detail', 'fleet_group_detail',
    'fleet_hangar', 'fleet_register', 'fleet_hull', 'fleet_groups', 'fleet_berths', 'fleet_catalog',
    'fleet_readiness', 'fleet_calendar', 'fleet_maintenance',
    'fleet_loans',
    'fleet_repairs',
    'fleet_diagrams', 'fleet_diagram',
    'fleet_diagram_reading', 'fleet_command_diagram', 'fleet_berth_diagram', 'fleet_op_orbat',
    // The government read — the read half of the dispatcher's `gov:` denial. A Client holds no seat, votes in no election
    // and reads no government (by the Client ROLE ID, whatever the role was given).
    'government',
    // Every Government read, the same belt.
    'gov_overview', 'gov_office', 'gov_elections', 'gov_bills', 'gov_statutes', 'gov_motions', 'gov_orders',
    'gov_election', 'gov_bill', 'gov_motion', 'gov_order', 'gov_election_projection', 'gov_citizen', 'gov_member_seats',
    'gov_restructure_preview',
    // Every Justice read. The two records answer a Client with their ONE 404 (SUBSET_CLIENT_GONE_WORDS).
    'gov_cases', 'gov_case', 'gov_judgments', 'gov_judgment', 'gov_justice_setup', 'gov_my_cases',
    // Every Intelligence read (the read half of the dispatcher's `intel:` denial), by the Client ROLE ID.
    'intel_index', 'intel_subject', 'intel_subject_records', 'intel_record', 'intel_peek', 'intel_advisories',
    'intel_advisory_notes', 'intel_bulletins', 'intel_tasks', 'intel_watch_board', 'intel_queue', 'intel_queue_count',
    'intel_sources', 'intel_feeds', 'intel_my_questions', 'intel_my_reports', 'intel_subject_associates', 'intel_eyes', 'intel_places',
    'intel_bulletin_key',
    // Every People Ops read but `people_openings` (the read half of the dispatcher's `hr:` denial: an applicant reads their
    // openings, the reader forcing external, and their own application through hr:my_application), and the three core ban
    // reads.
    'people_needs_you', 'people_casework', 'people_case', 'people_recruitment', 'people_interviews', 'people_onboarding',
    'people_my_requests', 'people_ops_search', 'people_ops_setup', 'member_casework',
    'ban_appeals', 'ban_appeal', 'member_platform_ban', 'owed_removals',
    // The rest of the `hr:` denial's read half (an applicant reads their openings and their own application, above) and
    // of the `qm:` denial's (a Client holds no kit), whatever the role was given. No Client screen asks for one.
    'hr', 'hr_job_detail', 'hr_transfer_detail', 'hr_template_detail', 'hr_position_detail',
    'quartermaster', 'qm_issuances', 'qm_stock_health', 'qm_catalog_detail', 'qm_location_detail', 'qm_issuance_detail',
    // The console's word per client, the same belt.
    'intel_client_words',
    // The duty mode setting's preview (a Client keeps no console), the read half of the `duty:` denial.
    'duty_mode_preview',
    // Branding's face read (a Client keeps no console), the read half of the identity and move acts' denial.
    'branding_face',
    // The watch cover (a Client holds no watch), the same belt; its either-or gate is the handler's.
    'duty_cover',
    // Every Wiki read (the read half of the dispatcher's `wiki:` denial), by the Client ROLE ID.
    'wiki', 'wiki_page', 'wiki_link_targets', 'wiki_delete_preview', 'wiki_classify_preview',
    // Every Academy read, the read half of the dispatcher's `academy:` denial (the four records answer a Client with their
    // ONE 404, SUBSET_CLIENT_GONE_WORDS).
    'academy_learning', 'academy_catalogue', 'academy_course', 'academy_enrolment', 'academy_instruction', 'academy_courses',
    'academy_runs', 'academy_run', 'academy_signoff', 'academy_records', 'academy_transcript',
    // The lesson form's read (a fifth record, its ONE 404 to a Client too).
    'academy_lesson',
    // Wanted and Linked from.
    'wiki_wanted', 'wiki_backlinks',
    // The home and search.
    'wiki_home', 'wiki_search',
    // The member's own drafts.
    'wiki_drafts',
    // The required-reading warning.
    'wiki_reading_check',
    // The partners read (a Client involves no partner in anything); its gate is the reader's.
    'alliance_partners',
    // Partners and their operations.
    'link_partners', 'link_partner_shares', 'link_partner_talk', 'link_operations', 'link_operation',
    // A Client files reports and never triages them, by the role id whatever it holds.
    'support_triage',
    // The org's audit log (058): a console read; a Client reads it nowhere, by the role id whatever the role holds.
    'audit_log',
    // House rules are Wiki pages; a Client reads no Wiki (the dispatcher's wiki: denial), by the role id.
    'help_house_rules',
    // Reported by on the changelog names the org's members; a Client reads no names (the reader refuses too).
    'changelog_credits',
    // support_voice is NOT here; a Client reads What's coming. The status page (any member, no permission, no module switch; a
    // Client by the role id, whatever the role holds).
    'capability_status',
];

// FEATURE FLAG GATE (read path). Maps a state subset to the optional module that
// must be ENABLED for the read to be served. The write path enforces the same in
// api/services.ts (OPTIONAL_FEATURE_NAMESPACES); this closes the read side so a
// module toggled OFF is unreadable too — not just hidden in the UI — even for a
// member who still holds its *:view perm. Applied AFTER the permission gate below.
//
// Value is the feature key: 'government' is special-cased to db.isGovernmentEnabled
// (settings.governmentsConfig); every other value goes through db.isModuleOn
// (organizations.features JSONB read with the registry default — lib/modules.ts; the
// six v16 keys are DEFAULT-ON so an org at `features = {}` keeps them). Keep exhaustive
// — a feature-owned subset missing from here is readable while the module is disabled.
// featureGateParity.test.ts fails if a *:view-gated subset of a gated module is not
// listed. `requests*` / `request_detail` / `dispatch` stay UNGATED on purpose:
// Operations OFF hides ops, never a Client's only entitled flow.
export const SUBSET_REQUIRED_FEATURE: Record<string, string> = {
    academy_lesson: 'academy',
    // Every Academy read (the transcript's off answer is its ONE 404, SUBSET_FEATURE_OFF_GONE_WORDS).
    academy_learning: 'academy',
    academy_catalogue: 'academy',
    academy_course: 'academy',
    academy_enrolment: 'academy',
    academy_instruction: 'academy',
    academy_courses: 'academy',
    academy_runs: 'academy',
    academy_run: 'academy',
    academy_signoff: 'academy',
    academy_records: 'academy',
    academy_transcript: 'academy',
    // Warehouse
    warehouse: 'warehouse',
    warehouse_catalog: 'warehouse',
    warehouse_stock: 'warehouse',
    warehouse_requests: 'warehouse',
    warehouse_catalog_detail: 'warehouse',
    warehouse_stock_detail: 'warehouse',
    warehouse_requests_detail: 'warehouse',
    // Finances
    finances: 'finances',
    finances_overview: 'finances',
    finances_ready: 'finances',
    finance_account_detail: 'finances',
    finance_ledger_detail: 'finances',
    finance_ledger: 'finances',
    finance_position: 'finances',
    finance_my: 'finances',
    finance_member: 'finances',
    finance_desk_member: 'finances',
    finance_treasurers: 'finances',
    finance_books: 'finances',
    finance_checks: 'finances',
    finance_statement_detail: 'finances',
    finance_alt_entries: 'finances',
    // Quartermaster
    quartermaster: 'quartermaster',
    qm_issuances: 'quartermaster',
    qm_stock_health: 'quartermaster',
    qm_catalog_detail: 'quartermaster',
    qm_location_detail: 'quartermaster',
    qm_issuance_detail: 'quartermaster',
    qm_mine: 'quartermaster',
    qm_record: 'quartermaster',
    qm_queue: 'quartermaster',
    qm_unit_asks: 'quartermaster',
    qm_overdue: 'quartermaster',
    qm_shelf: 'quartermaster',
    op_kit: 'quartermaster',
    logistics_short: 'logistics',
    logistics_supply: 'logistics',
    op_local_stock: 'logistics',
    logistics_movements: 'logistics',
    logistics_work: 'logistics',
    logistics_era: 'logistics',
    patch_offer: 'logistics',
    // Government (settings.governmentsConfig, not the features JSONB)
    government: 'government',
    gov_restructure_preview: 'government',
    // --- The six modules that were permission-only (default-ON keys) ---------------
    // Every subset name below is a `case` of handleState's switch — enumerated, not guessed.
    // Operations
    operations: 'operations',
    operations_past: 'operations',
    operation_detail: 'operations',
    ops_awards_pending: 'operations',
    ops_my_commends: 'operations',
    // v16 Events EA: Operations off refuses the events reads too (the write half: OPTIONAL_FEATURE_NAMESPACES 'event:').
    events: 'operations',
    event_detail: 'operations',
    // People Ops (the `hr` switch)
    hr: 'hr',
    hr_job_detail: 'hr',
    hr_transfer_detail: 'hr',
    hr_template_detail: 'hr',
    hr_position_detail: 'hr',
    // Wiki
    wiki: 'wiki',
    wiki_page: 'wiki',
    wiki_link_targets: 'wiki',
    wiki_delete_preview: 'wiki',
    wiki_classify_preview: 'wiki',
    wiki_wanted: 'wiki',
    wiki_backlinks: 'wiki',
    wiki_home: 'wiki',
    wiki_search: 'wiki',
    wiki_drafts: 'wiki',
    wiki_reading_check: 'wiki',
    // House rules (Wiki pages tagged for a screen): the Wiki off, none.
    help_house_rules: 'wiki',
    // Alliances (the v15 bundle and its four by-id reads are RETIRED_SUBSETS, never gated here)
    alliance_partners: 'alliances',
    link_partners: 'alliances',
    link_partner_shares: 'alliances',
    link_partner_talk: 'alliances',
    // Alliances on as well: the reader asks.
    link_operations: 'operations',
    link_operation: 'operations',
    // Fleet
    fleet: 'fleet',
    user_ship_detail: 'fleet',
    fleet_group_detail: 'fleet',
    fleet_hangar: 'fleet',
    fleet_register: 'fleet',
    fleet_hull: 'fleet',
    fleet_groups: 'fleet',
    fleet_berths: 'fleet',
    fleet_catalog: 'fleet',
    fleet_readiness: 'fleet',
    fleet_calendar: 'fleet',
    fleet_maintenance: 'fleet',
    fleet_loans: 'fleet',
    fleet_repairs: 'fleet',
    fleet_diagrams: 'fleet',
    fleet_diagram: 'fleet',
    fleet_diagram_reading: 'fleet',
    fleet_command_diagram: 'fleet',
    fleet_berth_diagram: 'fleet',
    fleet_op_orbat: 'fleet',
    // Intelligence: every read, advisories included (one record set behind one switch).
    intel_index: 'intel',
    intel_subject: 'intel',
    intel_subject_records: 'intel',
    intel_record: 'intel',
    intel_peek: 'intel',
    intel_advisories: 'intel',
    intel_advisory_notes: 'intel',
    intel_bulletins: 'intel',
    intel_tasks: 'intel',
    intel_watch_board: 'intel',
    intel_queue: 'intel',
    intel_queue_count: 'intel',
    intel_sources: 'intel',
    intel_feeds: 'intel',
    intel_my_questions: 'intel',
    intel_my_reports: 'intel',
    intel_bulletin_key: 'intel',
    intel_subject_associates: 'intel',
    intel_eyes: 'intel',
    intel_places: 'intel',
    intel_client_words: 'intel',
    // The Government reads (settings.governmentsConfig, through isGovernmentEnabled).
    gov_overview: 'government',
    gov_office: 'government',
    gov_elections: 'government',
    gov_bills: 'government',
    gov_statutes: 'government',
    gov_motions: 'government',
    gov_orders: 'government',
    gov_election: 'government',
    gov_bill: 'government',
    gov_motion: 'government',
    gov_order: 'government',
    gov_election_projection: 'government',
    gov_citizen: 'government',
    gov_member_seats: 'government',
    // Justice is part of Government: every Justice read is behind its switch.
    gov_cases: 'government',
    gov_case: 'government',
    gov_judgments: 'government',
    gov_judgment: 'government',
    gov_justice_setup: 'government',
    gov_my_cases: 'government',
    // The office editor's list (member_office_grants is admin:config:roles' and says Government is off itself).
    gov_office_grants: 'government',
    // The People Ops reads, `people_openings` included (the three core ban reads are deliberately absent).
    people_needs_you: 'hr',
    people_casework: 'hr',
    people_case: 'hr',
    people_recruitment: 'hr',
    people_interviews: 'hr',
    people_onboarding: 'hr',
    people_my_requests: 'hr',
    people_ops_search: 'hr',
    people_ops_setup: 'hr',
    member_casework: 'hr',
    people_openings: 'hr',
};

/**
 * FEATURE-OFF BUNDLE SLICES. The boot bundle (`initial-state`, the no-subset `default`) and
 * `main` are ONE flat spread of db.getState() / getAllSettings(), which never asks whether a
 * module is on — SUBSET_REQUIRED_FEATURE only gates a NAMED subset read. So a module switched
 * OFF still rode the bundle to every member holding its *:view perm. This is the read-side
 * complement of projectBundleForViewer: each entry names a module and the bundle keys it owns,
 * and stripFeatureOffBundleSlices drops them when db.isModuleOn says the module is off.
 *
 * Only modules that actually put a slice on the bundle are listed (wiki/alliances/fleet are
 * lazy subsets with no bundle slice; wikiHomeConfig is a wiki SETTINGS key that rides `main`).
 * Every key here is ALSO a permission-gated key in GATED_BUNDLE_SLICES — this strip narrows, it
 * never widens (tests/moduleGates.test.ts pins both facts).
 */
export const FEATURE_BUNDLE_SLICES: readonly { feature: string; keys: readonly string[] }[] = Object.freeze([
    { feature: 'operations', keys: ['operations', 'operationsUnread', 'operationsWindow', 'operationTemplates', 'operationTemplatesMeta', 'operationsConfig'] },
    { feature: 'hr', keys: ['hr', 'hrConfig'] },
    // Intelligence puts nothing on the bundle any more (its v15 keys are retired, RETIRED_BUNDLE_KEYS; its reads are
    // lazy subsets behind SUBSET_REQUIRED_FEATURE), so it has no entry here.
    { feature: 'wiki', keys: ['wikiHomeConfig'] },
]);

/**
 * Drop the bundle slices of every module that is OFF for this org. Runs AFTER
 * projectBundleForViewer at both of its call sites. Consults the org only for a module whose
 * keys are actually present (a `warrants` read never asks about Operations); isModuleOn's
 * 5-minute memo makes the remaining lookups one cached read.
 */
async function stripFeatureOffBundleSlices(state: any, organizationId: string | undefined): Promise<void> {
    if (!state || typeof state !== 'object' || !organizationId) return;
    for (const slice of FEATURE_BUNDLE_SLICES) {
        if (!slice.keys.some((k) => k in state)) continue;
        if (await db.isModuleOn(organizationId, slice.feature)) continue;
        for (const k of slice.keys) {
            if (k in state) delete state[k];
        }
    }
}

// Mirror the BOLA permission check in api/services.ts: a direct permission grant, plus the
// intel:view ⇄ intel:view:clearance synonym. No org-owner bypass.
function callerHasSubsetPermission(currentUser: any, _ctx: any, requiredPerm: string): boolean {
    if (!requiredPerm) return true;
    // permissionSatisfied applies the shared implication table
    // (lib/permissionImplications.ts): intel:view:clearance satisfies intel:view, and
    // the academy ladder means manage ⊇ instruct ⊇ view. The intel synonym used to be
    // an inline compare here AND a second inline compare in api/services.ts — two
    // copies of one rule, which is how a gate that permits a write but refuses the
    // read-back gets built.
    return permissionSatisfied(currentUser?.permissions, requiredPerm);
}

// db.getState() (used by the initial-state payload and the default subset)
// bundles warrants/intel/HR regardless of the caller's role, which BYPASSES the
// per-subset gate above. Apply the same permission check to the bundle and drop
// any slice the caller cannot view. Every client consumer guards these keys
// (`data.warrants || []`, `if (data.intelTargetIndex)`, `if (data.hr)`), so
// removing an unpermitted slice degrades gracefully to "no data".
// `perms` is ANY-OF (it was a single `perm` until the Client-tier fix). The org
// reference taxonomy added below has many legitimate readers spread across different
// staff roles, and pinning a slice to ONE permission over-blocks custom roles — an
// "Ops Lead" holding operations:manage but not user:view:roster would lose the member
// picker; a wiki editor without intel:view would lose the classification dropdown.
export const GATED_BUNDLE_SLICES: { perms: string[]; keys: string[] }[] = [
    // The warrant board and the v15 intel boot keys left the bundle (`warrants`, `warrantsMeta`, `intelTargetIndex`,
    // `intelHubStats`, `activeBulletins`). The Intelligence reads ride their own subsets; listed here so that if any ever
    // rides a bundle, it and its meta and cursor go only where its permission goes.
    {
        perms: ['intel:view'],
        keys: [
            'intelIndex', 'intelIndexMeta', 'intelIndexNext', 'intelIndexCounts', 'intelIndexFigures', 'intelIndexAbove',
            'intelSubject', 'intelSubjectRecords', 'intelSubjectRecordsMeta', 'intelSubjectRecordsNext', 'intelRecord', 'intelPeek',
            'intelAdvisories', 'intelAdvisoriesMeta', 'intelAdvisoriesNext', 'intelAdvisoryNotes',
            'intelBulletins', 'intelBulletinsMeta', 'intelBulletinsNext', 'intelTasks', 'intelTasksMeta', 'intelTasksNext',
            'intelWatchBoard', 'intelAdvisoriesCount', 'intelTasksCount',
            'intelAssociates', 'intelAssociatesNext', 'intelAssociatesTotal', 'intelAssociatesWithheld', 'intelAssociatesNamed', 'intelAssociatesNamedMore',
            'intelIndexPlace', 'intelPlaces',
        ],
    },
    { perms: ['intel:verify'], keys: ['intelQueue', 'intelQueueMeta', 'intelQueueNext', 'intelQueueCount', 'intelEyes', 'intelEyesNext'] },
    { perms: ['intel:create'], keys: ['intelMyReports', 'intelMyReportsMeta', 'intelMyReportsNext'] },
    { perms: ['intel:manage'], keys: ['intelSources', 'intelSourcesMeta', 'intelFeeds', 'intelFeedsMeta'] },
    // hrConfig is an HR-domain SETTINGS key, and `main` merges the whole settings
    // blob (`{ ...mainState, ...settings }`), so it reached every authenticated
    // member. Its only consumers (ProbationTab, the case-file probation banner)
    // already sit behind the hr:view sidebar gate.
    { perms: ['hr:view'], keys: ['hr', 'hrConfig'] },
    // The books switch is a settings key `main` would otherwise carry to everyone. Its reader is the server
    // (lib/db/financeBooks.ts), so no client needs it; a treasurer keeps it only so the strip has a holder to name.
    { perms: ['finance:manage'], keys: ['financesConfig'] },
    // operations is clearance-filtered in getOperations() but was not permission-gated on the bundle — a user with
    // a clearanceLevel but no operations:view received the op list in initial-state (UI hides the nav). Gate it
    // consistently with the others. operationsConfig is an operations SETTINGS key (the debrief window): the
    // settings blob rides `main` to every member, so it is gated with the slice it configures. operationsWindow
    // (how far the list reaches, the calendar's Your month) rides only with the list it describes.
    { perms: ['operations:view'], keys: ['operations', 'operationsUnread', 'operationsWindow', 'operationTemplates', 'operationTemplatesMeta', 'operationsConfig'] },
    // getState() spreads getDiscordState() into the initial-state and no-subset bundles, so the `discord:
    // 'admin:access'` SUBSET gate above never applied to the Discord-role → in-app rank/role sync map: "hold
    // Discord role X and the next sync assigns you in-app role Y" was readable by any member, which is a ready-made
    // target list for escalation against whatever assigns Discord roles. admin:config:discord matches the `discord`
    // subset entry and the Discord page's gate — keep the two moving together, or the same two-boundary drift comes
    // back. (It was admin:access, a seeded Dispatcher default, while the only screen that read it sat on
    // admin:config:discord.) discordConfig is NOT listed: stripSecrets allowlist-rebuilds it and the client needs
    // the channel ids. The MAPPING is the escalation target list and stays the Discord page's. The synced role
    // NAMES are also what an emergency sender picks a ping from (components/eam/EamComposer.tsx) —
    // admin:broadcast:eam, which the seeded Dispatcher holds without admin:config:discord — so they ride for either
    // permission.
    { perms: ['admin:config:discord'], keys: ['rankMappings', 'roleMappings'] },
    { perms: ['admin:config:discord', 'admin:broadcast:eam'], keys: ['syncedDiscordRoles'] },

    // --- CLIENT-TIER BOUNDARY -------------------------------------------------
    // Everything above gates a FEATURE slice; each was added in response to its own
    // incident. None of them covered the bundle's CENTRE — the org-config + roster
    // core from getMainState plus the whole settings blob — because that core was
    // classified as infrastructure rather than as data, and so was never given an
    // audience at all. The bundle's audience model was "anonymous vs authenticated
    // member", and a CLIENT (an external customer of the org who only raises service
    // requests) is an authenticated member. So a client received the org's rank
    // structure, unit tree, clearance ladder, caveat vocabulary and comms plan.
    //
    // Gated on STAFF_VIEW_PERMS (any-of) rather than a role/tier test — see
    // lib/staffPerms.ts for why a role test is wrong in BOTH directions here.
    {
        perms: [...STAFF_VIEW_PERMS],
        keys: [
            // Org reference taxonomy. Read by member pickers, org charts, award and
            // qualification modals, the ops/wiki classification dropdowns — every one
            // of which sits behind some staff view perm. A Client renders none of it.
            'ranks', 'units', 'locations', 'specializationTags',
            'certifications', 'commendations', 'radioChannels',
            // securityClearances + limitingMarkers are intel constructs: the clearance
            // ladder and the caveat vocabulary (NOFORN et al). Joined to the roster's
            // per-member clearanceLevel they compose a compartmentalisation map, which
            // is the single worst thing in this payload for an external customer.
            'securityClearances', 'limitingMarkers',
        ],
    },
    // The authorization vocabulary itself, shipped raw (name + admin-authored description + is_system). Only
    // readers are the four admin surfaces: RolesManagementTab, RoleModal, AdminUserDetailView,
    // DiscordSettingsTab. The permission-sets editor (admin:config:roles) and the Discord page's role mapping
    // (admin:config:discord) read it too.
    { perms: ['admin:access', 'admin:user:update_role', 'admin:config:roles', 'admin:config:discord'], keys: ['roles'] },
    // wikiHomeConfig is a wiki-domain SETTINGS key and the settings blob is merged
    // wholesale into `main`, so it reached every member while the `wiki` SUBSET it
    // configures is gated on wiki:view. Exactly the two-boundary drift hrConfig above
    // was patched for.
    { perms: ['wiki:view'], keys: ['wikiHomeConfig', 'wikiPages', 'wikiPagesMeta'] },
    // The Government lists ride their own subsets (each gov:view, Client-denied, Government-gated); listed here so that if
    // any of them ever rides a bundle, it and its meta go only where gov:view goes.
    {
        perms: ['gov:view'],
        keys: [
            'govElections', 'govElectionsMeta', 'govElectionsNext',
            'govBills', 'govBillsMeta', 'govBillsNext',
            'govStatutes', 'govStatutesMeta', 'govStatutesNext',
            'govMotions', 'govMotionsMeta', 'govMotionsNext',
            'govOrders', 'govOrdersMeta', 'govOrdersNext',
            // Each list's exact quick-row and header counts (first page only).
            'govElectionsCounts', 'govBillsCounts', 'govStatutesCounts', 'govMotionsCounts', 'govOrdersCounts',
            // The `government` bundle's own keys (its subset is gov:view already), listed for the same reason. Never
            // `governmentsConfig`: that is the module switch, which rides the settings blob to every member.
            'governmentConfig', 'governmentBranches', 'governmentPositions', 'governmentPositionHolders',
            'governmentElections', 'governmentFloor', 'governmentChamberLayouts',
            // Justice's lists and the bundle's per-viewer Justice keys.
            'govCases', 'govCasesMeta', 'govCasesNext', 'govCasesCounts',
            'govJudgments', 'govJudgmentsMeta', 'govJudgmentsNext', 'govJudgmentsCounts',
            'governmentJustice',
        ],
    },
    // The Academy's reads ride their own subsets; listed so that if any ever rides a bundle, it and its meta, cursor and
    // counts go only where its permission goes. The training record also goes to the service-file readers.
    {
        perms: ['academy:view'],
        keys: ['academyLearning', 'academyCatalogue', 'academyCatalogueMeta', 'academyCatalogueNext', 'academyCourse', 'academyEnrolment', 'academyRun'],
    },
    { perms: ['academy:instruct'], keys: ['academyInstruction', 'academyCourses', 'academyCoursesMeta', 'academyCoursesNext', 'academyCoursesCounts', 'academyRuns', 'academyRunsMeta', 'academyRunsNext'] },
    { perms: ['academy:manage'], keys: ['academySignoff', 'academyRecords'] },
    { perms: ['academy:view', ...PROBATION_VISIBLE_PERMS], keys: ['academyTranscript'] },
];

/**
 * The wiki home's page check, started as soon as the settings are in (the boot, `main`) and used by projectWikiHomeConfig,
 * which still decides whether the home rides at all. It asks nothing for a caller the answer takes the home from: without
 * the key's permissions (GATED_BUNDLE_SLICES), a Client (the ROLE ID), the Wiki off. Null: nothing was asked.
 */
async function checkWikiHomeBeside(organizationId: string, viewer: any, ctx: any, settings: Promise<Record<string, any>>): Promise<{ of: unknown; config: any } | null> {
    const of = (await settings).wikiHomeConfig;
    if (!of) return null;
    const stays = GATED_BUNDLE_SLICES.filter((s) => s.keys.includes('wikiHomeConfig'))
        .every((s) => s.perms.some((p) => callerHasSubsetPermission(viewer, ctx, p)));
    if (!stays || await callerIsClient(organizationId, viewer) || !(await db.isModuleOn(organizationId, 'wiki'))) return null;
    return { of, config: await wikiHomeForReader(organizationId, viewer, of) };
}

/**
 * The wiki home config as `main` and initial-state carry it for this caller: its page keys for THIS reader and no welcome
 * words.
 *
 * MUST run AFTER projectBundleForViewer. That projection removes wikiHomeConfig outright for a caller without wiki:view
 * (GATED_BUNDLE_SLICES), so whatever survives it is permission-gated BY CONSTRUCTION.
 *
 * The welcome words leave this hot path. Signed here, their images expired mid-session (a signature outlived by the
 * bundle that carried it) and every `main` read signed them again. They ride the home's own read now (`wiki_home`'s
 * `welcome` block, lib/db/wikiHome.ts), signed each time the home opens; the save keeps a welcome it is not sent
 * (lib/db/system.ts updateWikiHomeConfig).
 */
async function projectWikiHomeConfig(organizationId: string | undefined, currentUser: any, state: any, beside?: ReturnType<typeof checkWikiHomeBeside>): Promise<void> {
    if (!organizationId || !state?.wikiHomeConfig) return;
    // A featured page this reader may not read leaves no id, and a Start here page they may not read leaves the key out. A
    // failed gate read drops BOTH page keys (fail closed) rather than failing the whole bundle, and says so: Edit home then
    // offers neither, so "none" is never saved over the stored list.
    try {
        // The check started with the settings, when it was made for this very config; else it is made here.
        const started = beside ? await beside : null;
        state.wikiHomeConfig = started && started.of === state.wikiHomeConfig
            ? started.config
            : await wikiHomeForReader(organizationId, currentUser, state.wikiHomeConfig);
    } catch (e) {
        log.warn('wiki home: the featured and Start here pages could not be checked for this reader (dropped)', { organizationId, err: e });
        state.wikiHomeConfig = { ...state.wikiHomeConfig, pagesUnchecked: true };
        delete state.wikiHomeConfig.featuredPageIds;
        delete state.wikiHomeConfig.startHerePageId;
    }
    if ('welcomeContent' in state.wikiHomeConfig) {
        state.wikiHomeConfig = { ...state.wikiHomeConfig };
        delete state.wikiHomeConfig.welcomeContent;
    }
}

/**
 * The retired bundle keys. NO permission carries them: should a settings row or a stale reader ever put one on a bundle,
 * projectBundleForViewer strips it for every caller (lib/db.ts getState deletes them too).
 */
export const RETIRED_BUNDLE_KEYS: readonly string[] = Object.freeze(['warrants', 'warrantsMeta', 'intelTargetIndex', 'intelHubStats', 'activeBulletins']);

/** The bundle keys an operations reader gets and a Client never does (the list's window with it). */
export const OPERATION_BUNDLE_KEYS: readonly string[] = Object.freeze(['operations', 'operationsUnread', 'operationsWindow', 'operationTemplates', 'operationTemplatesMeta', 'operationsConfig']);

/** The People Ops keys of the bundle: what `subset=hr` refuses a Client, the boot and `main` refuse too. */
export const HR_BUNDLE_KEYS: readonly string[] = Object.freeze(['hr', 'hrConfig']);
/** The boot's Discord keys (getDiscordState's lists), and the mapping's alone. */
export const DISCORD_MAPPING_KEYS: readonly string[] = Object.freeze(['rankMappings', 'roleMappings']);
export const DISCORD_BUNDLE_KEYS: readonly string[] = Object.freeze(['syncedDiscordRoles', ...DISCORD_MAPPING_KEYS]);

/**
 * The staff keys of GATED_BUNDLE_SLICES that no Client ever holds, whatever their role carries: the books switch, the
 * authorization vocabulary, the Discord mapping and synced role names, the org's reference taxonomy, and every
 * Intelligence and Government key (both modules refuse a Client by role id). A Client role that drifted onto the
 * permission (the seeder, repair, direct SQL) still loses them: the ROLE ID decides, as for the roster.
 */
export const CLIENT_DENIED_BUNDLE_KEYS: readonly string[] = Object.freeze([
    'financesConfig', 'roles', 'rankMappings', 'roleMappings', 'syncedDiscordRoles',
    'ranks', 'units', 'locations', 'specializationTags', 'certifications', 'commendations', 'radioChannels',
    'securityClearances', 'limitingMarkers',
    // The Wiki's page tree too (every wiki subset is in SUBSET_DENIED_TO_CLIENTS; this holds it on any answer that carries it).
    'wikiPages', 'wikiPagesMeta',
    ...GATED_BUNDLE_SLICES.filter((s) => s.perms.every((p) => p.startsWith('intel:') || p === 'gov:view')).flatMap((s) => s.keys),
]);

/** Each list's sidecar keys and the list they describe (see projectBundleForViewer). */
const LIST_SIDECARS: readonly (readonly [string, string])[] = [
    ['usersMeta', 'users'],
    ['requestsMeta', 'requests'],
    ['requestCounts', 'requests'],
    // How far the operations list reaches (the calendar's Your month) rides only with the list.
    ['operationsWindow', 'operations'],
    // Whether the templates' window held them all rides only with the templates.
    ['operationTemplatesMeta', 'operationTemplates'],
    ['noticesUpMeta', 'announcements'],
    ['noticesPastMeta', 'announcements'],
    // Each Government list's meta and next-page cursor ride only with their list.
    ['govElectionsMeta', 'govElections'], ['govElectionsNext', 'govElections'],
    ['govBillsMeta', 'govBills'], ['govBillsNext', 'govBills'],
    ['govStatutesMeta', 'govStatutes'], ['govStatutesNext', 'govStatutes'],
    ['govMotionsMeta', 'govMotions'], ['govMotionsNext', 'govMotions'],
    ['govOrdersMeta', 'govOrders'], ['govOrdersNext', 'govOrders'],
    // Each Government list's exact counts ride only with their list.
    ['govElectionsCounts', 'govElections'], ['govBillsCounts', 'govBills'], ['govStatutesCounts', 'govStatutes'],
    ['govMotionsCounts', 'govMotions'], ['govOrdersCounts', 'govOrders'],
    // Justice's two lists, each with its meta, cursor and partition counts.
    ['govCasesMeta', 'govCases'], ['govCasesNext', 'govCases'], ['govCasesCounts', 'govCases'],
    ['govJudgmentsMeta', 'govJudgments'], ['govJudgmentsNext', 'govJudgments'], ['govJudgmentsCounts', 'govJudgments'],
    // Each Intelligence list's meta, cursor and counts ride only with their list.
    ['intelIndexMeta', 'intelIndex'], ['intelIndexNext', 'intelIndex'], ['intelIndexCounts', 'intelIndex'],
    ['intelIndexFigures', 'intelIndex'], ['intelIndexAbove', 'intelIndex'], ['intelIndexPlace', 'intelIndex'],
    ['intelSubjectRecordsMeta', 'intelSubjectRecords'], ['intelSubjectRecordsNext', 'intelSubjectRecords'],
    ['intelAdvisoriesMeta', 'intelAdvisories'], ['intelAdvisoriesNext', 'intelAdvisories'],
    ['intelBulletinsMeta', 'intelBulletins'], ['intelBulletinsNext', 'intelBulletins'],
    ['intelTasksMeta', 'intelTasks'], ['intelTasksNext', 'intelTasks'],
    ['intelQueueMeta', 'intelQueue'], ['intelQueueNext', 'intelQueue'],
    ['intelMyReportsMeta', 'intelMyReports'], ['intelMyReportsNext', 'intelMyReports'],
    // The queue's subjects (by id, kind and handle) ride with their list; the asks for eyes' cursor with the asks, and a
    // subject's Associates' cursor and counts with the Associates.
    ['intelQueueSubjects', 'intelQueue'], ['intelEyesNext', 'intelEyes'],
    ['intelAssociatesNext', 'intelAssociates'], ['intelAssociatesTotal', 'intelAssociates'], ['intelAssociatesWithheld', 'intelAssociates'],
    ['intelAssociatesNamed', 'intelAssociates'], ['intelAssociatesNamedMore', 'intelAssociates'],
    ['intelAdvisoriesCount', 'intelAdvisories'], ['intelTasksCount', 'intelTasks'],
    ['intelSourcesMeta', 'intelSources'], ['intelFeedsMeta', 'intelFeeds'],
    // The Wiki tree's meta rides only with the tree.
    ['wikiPagesMeta', 'wikiPages'],
    // The Academy's three lists, each with its meta, cursor and (Courses) partition counts.
    ['academyCatalogueMeta', 'academyCatalogue'], ['academyCatalogueNext', 'academyCatalogue'],
    ['academyCoursesMeta', 'academyCourses'], ['academyCoursesNext', 'academyCourses'], ['academyCoursesCounts', 'academyCourses'],
    ['academyRunsMeta', 'academyRuns'], ['academyRunsNext', 'academyRuns'],
];

/**
 * Reduce the bundle to what THIS caller may see.
 *
 * The single projection point for every route into the full bundle. There are
 * exactly two call sites — handleInitialState and the shared tail of handleState
 * (which also covers the no-subset `default` branch) — so a new route cannot escape
 * it. This consolidation is deliberate: the original divergence was that
 * SUBSET_DENIED_TO_CLIENTS is keyed on `subset`, a value handleInitialState does not
 * have, so the client-tier check existed on only one of the two paths.
 */
/** orgMeta's plan facts: a Client is told only that services are unavailable while the org is locked (isLocked stays). */
export const CLIENT_WITHHELD_ORG_META_KEYS = ['pricingTier', 'subscriptionStatus', 'memberLimit', 'gracePeriodEndsAt'] as const;

/**
 * A Client's answer: orgMeta without the org's plan facts, each service type without its Discord channel, and the Discord
 * settings as the sign-in client id alone. None of it is secret, so a Client role that cannot be placed, or a read that
 * failed, strips nothing (projectBundleForViewer): a staff editor handed a stripped blob could save it back blank.
 */
export function projectClientShapes(state: Record<string, any>): void {
    if (state.orgMeta && typeof state.orgMeta === 'object') {
        const meta = { ...state.orgMeta };
        for (const k of CLIENT_WITHHELD_ORG_META_KEYS) delete meta[k];
        state.orgMeta = meta;
    }
    if (Array.isArray(state.serviceTypes)) {
        state.serviceTypes = state.serviceTypes.map((t: unknown) => {
            if (!t || typeof t !== 'object') return t;
            const rest = { ...(t as Record<string, unknown>) };
            delete rest.discordChannelId;
            return rest;
        });
    }
    if (state.discordConfig && typeof state.discordConfig === 'object') {
        const clientId = (state.discordConfig as { clientId?: unknown }).clientId;
        state.discordConfig = clientId === undefined ? {} : { clientId };
    }
}

/**
 * The bundle slices this viewer's projection takes off, by the projection's own rule (projectBundleForViewer reads this
 * very function, so the two cannot drift): the roster for a caller with no staff view permission or on the system Client
 * ROLE ID; the operations and People Ops keys for a caller without their GATED_BUNDLE_SLICES permission or on the Client
 * ROLE ID. The boot, `main` and the default bundle read none of what it names (lib/db.ts BundleSkips): what would be thrown
 * away is never read. `isClient` is callerIsClient's answer (fail closed: a role that cannot be placed is a Client).
 */
export function bundleSlicesDeniedTo(currentUser: any, isClient: boolean): Required<db.BundleSkips> {
    const lacksKeyPermission = (key: string) => GATED_BUNDLE_SLICES
        .some((s) => s.keys.includes(key) && !s.perms.some((p) => callerHasSubsetPermission(currentUser, null, p)));
    return {
        roster: isClient || !hasAnyStaffViewPerm(currentUser?.permissions),
        operations: isClient || lacksKeyPermission('operations'),
        hr: isClient || lacksKeyPermission('hr'),
        // The Discord slice (the synced role names and the mapping) and the mapping alone, by their keys' permissions; a
        // Client never (CLIENT_DENIED_BUNDLE_KEYS).
        discord: isClient || lacksKeyPermission('syncedDiscordRoles'),
        discordMappings: isClient || lacksKeyPermission('rankMappings') || lacksKeyPermission('roleMappings'),
    };
}

/** The verdict of bundleSlicesDeniedTo for this caller, the Client half read once (callerIsClient: it never rejects). */
async function bundleSkipsFor(organizationId: string | undefined, currentUser: any): Promise<Required<db.BundleSkips> & { isClient: boolean }> {
    const isClient = await callerIsClient(organizationId, currentUser);
    return { ...bundleSlicesDeniedTo(currentUser, isClient), isClient };
}

/**
 * Reduce the bundle to what THIS caller may see (see the note above CLIENT_WITHHELD_ORG_META_KEYS). `known` is the verdict
 * this answer's reads were skipped by (bundleSkipsFor), so the reads and the projection judge one Client answer; without it
 * the projection asks for itself.
 */
export async function projectBundleForViewer(state: any, currentUser: any, ctx: any, known?: { isClient: boolean }): Promise<void> {
    if (!state || typeof state !== 'object') return;

    for (const k of RETIRED_BUNDLE_KEYS) {
        if (k in state) delete state[k];
    }

    for (const slice of GATED_BUNDLE_SLICES) {
        const permitted = slice.perms.some((p) => callerHasSubsetPermission(currentUser, ctx, p));
        if (!permitted) {
            for (const k of slice.keys) {
                if (k in state) delete state[k];
            }
        }
    }

    // The roster. A non-staff caller gets NO `users` key at all — not their own row,
    // not an empty array.
    //
    // That dependency is now gone: SessionContext has a second reconciliation path
    // that refetches the authoritative self record through `user_detail`
    // (self-permitted) on a user_update broadcast, and promoteUserToMember now emits
    // one. The roster is therefore no longer load-bearing for identity, and the slice
    // can go entirely.
    //
    // Deleting the key rather than emptying it is deliberate: every client consumer
    // guards with `|| []`, and an empty array is indistinguishable from "an org with
    // no members", which would make a genuine roster-fetch failure look like valid
    // data. Absent means absent.
    //
    // A caller on the system Client ROLE loses the roster whatever their role holds. The
    // permission test alone let a Client role with a drifted staff grant (the seeder, repair,
    // direct SQL — the Client lock covers the tenant write path only) read every member.
    const isClient = ('users' in state || 'wikiHomeConfig' in state || [...OPERATION_BUNDLE_KEYS, ...HR_BUNDLE_KEYS, ...CLIENT_DENIED_BUNDLE_KEYS].some((k) => k in state))
        && (known ? known.isClient : await callerIsClient(ctx?.organizationId, currentUser));
    // The rule the reads were skipped by, the same function.
    const denied = bundleSlicesDeniedTo(currentUser, isClient);
    if ('users' in state && denied.roster) {
        delete state.users;
    }
    // Belt and braces: what the rule denies goes, whichever key list it rides (the slice loop above already took these).
    if (denied.operations) for (const k of OPERATION_BUNDLE_KEYS) if (k in state) delete state[k];
    if (denied.hr) for (const k of HR_BUNDLE_KEYS) if (k in state) delete state[k];
    if (denied.discord) for (const k of DISCORD_BUNDLE_KEYS) if (k in state) delete state[k];
    if (denied.discordMappings) for (const k of DISCORD_MAPPING_KEYS) if (k in state) delete state[k];
    // A caller on the system Client ROLE loses the operations keys whatever their role holds — the
    // permission gate above alone would let a Client role with a drifted operations:view read the
    // org's board. The ROLE ID decides, as for the roster.
    if (isClient) {
        // The People Ops keys the same way (a drifted hr:view read the templates, the postings and the config at boot).
        for (const k of [...OPERATION_BUNDLE_KEYS, ...HR_BUNDLE_KEYS]) if (k in state) delete state[k];
        // Clients never read the Wiki, so its home config (the welcome document, the featured ids) leaves too,
        // whatever their role holds (every wiki subset is in SUBSET_DENIED_TO_CLIENTS).
        if ('wikiHomeConfig' in state) delete state.wikiHomeConfig;
        for (const k of CLIENT_DENIED_BUNDLE_KEYS) if (k in state) delete state[k];
    }
    // What a Client's screens never read leaves their answer, by the system Client ROLE ID.
    if ('orgMeta' in state || 'serviceTypes' in state || 'discordConfig' in state) {
        const clientRoleId = await db.placedClientRoleId(ctx?.organizationId);
        if (clientRoleId !== null && currentUser?.roleId === clientRoleId) projectClientShapes(state);
    }

    // No sidecar rides without the list it describes, for anyone. This is also what takes
    // `usersMeta` from a non-staff caller — its `returned` IS the org's member count —
    // whether `users` was deleted just above or never arrived (a failed roster read). Any
    // other orphan is a settings row of that name (the blob is spread flat into `main` / the
    // bundle) or a bug, and a client must never read it as the window's honesty. Runs after
    // every deletion above, so a gated list takes its sidecars with it.
    for (const [sidecar, list] of LIST_SIDECARS) {
        if (sidecar in state && !Array.isArray(state[list])) delete state[sidecar];
    }
}

// --- SECURITY: Strip secrets before sending state to the browser ---
// Customer API keys must never reach the client. The portal (org:get_settings)
// has its own authenticated endpoint that returns secrets for the management UI.
// A tenant dashboard consumes only these platform settings (the maintenance gate
// + force-logout baseline). Whitelist them so portal/landing-only fields
// (signups_*, platform_seo_*, support_discord_url, maintenance_scope) never reach
// a tenant browser. Unknown/future keys are dropped by default.
const TENANT_PLATFORM_SETTING_KEYS = ['maintenance_mode', 'maintenance_message', 'force_logout_timestamp'] as const;
export function pickTenantPlatformSettings(ps: any): Record<string, unknown> {
    if (!ps || typeof ps !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const k of TENANT_PLATFORM_SETTING_KEYS) {
        if (ps[k] !== undefined) out[k] = ps[k];
    }
    return out;
}
/**
 * A tenant boot with no member (signed out, revoked, banned, another org's session): the maintenance fields alone. When the
 * platform last signed everyone out is no visitor's to learn; a session it ended is already nulled on the server, so the
 * login screen needs nothing of it.
 */
export function pickSignedOutTenantPlatformSettings(ps: any): Record<string, unknown> {
    const out = pickTenantPlatformSettings(ps);
    delete out.force_logout_timestamp;
    return out;
}

// The UNAUTHENTICATED login/setup boot payload only needs what the LoginView +
// boot splash render. Whitelist those so a tenant-subdomain visitor doesn't get
// the org's operational config (sound URLs, duty timeout, the full Terms-of-
// Service HTML) before signing in. Unknown/future keys are dropped by default.
const PUBLIC_BRANDING_KEYS = ['name', 'iconUrl', 'loginTitle', 'loginSubtitle', 'themeColor', 'bootSoundUrl'] as const;
export function pickPublicBranding(b: any): Record<string, unknown> {
    if (!b || typeof b !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const k of PUBLIC_BRANDING_KEYS) {
        if (b[k] !== undefined) out[k] = b[k];
    }
    return out;
}

// Theme colors are public-safe — but allowlist-rebuild (like pickPublicBranding) so a
// future key added to the stored blob can never ride the unauth boot response. The accent
// is re-validated to canonical #rrggbb; the surface rides ONLY when it is exactly one of
// the two ground literals — the client writes it into a `data-ground` attribute, so a
// caller string must never survive this picker.
export function pickPublicThemeConfig(t: any): { enabled: boolean; accent?: string; surface?: 'dark' | 'light' } {
    const out: { enabled: boolean; accent?: string; surface?: 'dark' | 'light' } = { enabled: t?.enabled === true };
    const accent = normalizeHexColor(t?.accent);
    if (accent) out.accent = accent;
    const surface: unknown = t?.surface;
    if (surface === 'dark' || surface === 'light') out.surface = surface;
    return out;
}

// Login OAuth needs ONLY the Discord client id — never ship the org's internal
// channel ids (newRequest/intel/eam) or other discord config to a visitor.
export function publicDiscordConfig(dc: any): Record<string, unknown> {
    return { clientId: serverKey('DISCORD_CLIENT_ID') ?? dc?.clientId };
}

// The landing/portal boot exposes platform settings to UNAUTHENTICATED visitors.
// Whitelist the public-facing keys (SEO, maintenance, signups, support discord)
// so a future internal/admin platform setting can't leak by default. (Tenants
// get the even-narrower pickTenantPlatformSettings.)
const PUBLIC_PLATFORM_SETTING_KEYS = [
    'maintenance_mode', 'maintenance_message', 'maintenance_scope',
    'signups_enabled', 'signups_closed_message', 'support_discord_url',
    'platform_seo_title', 'platform_seo_description', 'platform_seo_image',
    // News/Roadmap nav visibility (booleans only). The real access gate is the
    // server-side 404 in api/public.ts; these just show/hide the header links.
    'news_enabled', 'roadmap_enabled',
    // Two public help links for the portal Help view (cards hidden when unset; the
    // client passes each through sanitizePublicLinkUrl before it becomes an href).
    'docs_url', 'self_host_url',
] as const;
export function pickPublicPlatformSettings(ps: any): Record<string, unknown> {
    if (!ps || typeof ps !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const k of PUBLIC_PLATFORM_SETTING_KEYS) {
        if (ps[k] !== undefined) out[k] = ps[k];
    }
    return out;
}

/**
 * The public settings of a landing or portal boot. Their walls and the portal's Help chip read `maintenance_mode` beside
 * `maintenance_scope`, and the stored scope is the last bare close's: a tenants-only window closed by hand sets the mode true beside
 * whatever that was. So a close here says the scope the gates decide, and one that leaves these hosts open draws no wall.
 */
function pickPlatformHostSettings(ps: MaintenanceFacts): Record<string, unknown> {
    return pickPublicPlatformSettings(ps.maintenance_mode === true ? { ...ps, maintenance_scope: maintenanceScopeOf(ps) } : ps);
}

export function stripSecrets(state: any): any {
    if (!state) return state;
    const cleaned = { ...state };

    // Discord: only clientId and channel IDs are needed by the frontend.
    // Allowlist rebuild — a NEW discordConfig channel/ID field must be added
    // here or it silently drops on read-back (this is exactly what stranded
    // defaultOperationAnnounceChannelId: it saved to the DB but the strip layer
    // never returned it, so the Admin console field reverted to blank). All of
    // these are non-secret channel IDs, safe to expose to any authed viewer.
    if (cleaned.discordConfig) {
        const src = cleaned.discordConfig as Record<string, unknown>;
        const rebuilt: Record<string, unknown> = {};
        for (const key of CLIENT_SAFE_DISCORD_KEYS) rebuilt[key] = src[key];
        cleaned.discordConfig = rebuilt;
    }

    // AI config: rebuild from an explicit allowlist (parity with discordConfig/
    // radioConfig/publicPageConfig below) so a future secret-ish field added to
    // aiConfig silently drops instead of leaking. Only `enabled` + `model` are
    // client-consumed; `apiKey` (the Gemini secret) and anything else are excluded.
    if (cleaned.aiConfig) {
        const a = cleaned.aiConfig;
        cleaned.aiConfig = {
            enabled: !!a.enabled,
            ...(typeof a.model === 'string' ? { model: a.model } : {}),
        };
    }

    // Radio config: an ALLOWLIST rebuild, parity with discordConfig above. Now exactly the four fields
    // the client reads: the start net, the voice switch, the org's push-to-talk key (only when it is a
    // key code the dock can use) and whether LiveKit is set up — never the URL, the key or the secret.
    if (cleaned.radioConfig) {
        const rc = cleaned.radioConfig as Record<string, unknown>;
        cleaned.radioConfig = {
            channelName: typeof rc.channelName === 'string' ? rc.channelName : '',
            ...(typeof rc.enabled === 'boolean' ? { enabled: rc.enabled } : {}),
            ...(isPttKey(rc.pttKey) ? { pttKey: rc.pttKey } : {}),
            configured: !!(rc.apiKey && rc.apiSecret && rc.url),
        };
    }

    // Star Comms config: strip the Owner API key AND the shard base URL; expose
    // only a `configured` flag. Strict allowlist rebuild (parity with radioConfig)
    // so a future field can't leak. Note getAllSettings is called with
    // decryptSecrets:false on client paths, so apiKey here is the `enc:` ciphertext
    // (still truthy → configured computes correctly) — never the plaintext key.
    if (cleaned.starCommsConfig) {
        const { apiKey, baseUrl } = cleaned.starCommsConfig;
        cleaned.starCommsConfig = { configured: !!(apiKey && baseUrl) };
    }

    // Defense-in-depth (failsafe for the denylist): getAllSettings overlays EVERY
    // settings row into the blob by key, so a FUTURE secret-bearing setting (an
    // smtp_password, a *_webhook_secret, a new *_api_key stored as a scalar value)
    // would ride this authenticated response by default. Drop any top-level STRING
    // value whose key name looks secret-bearing, a Supabase address or key by its name
    // (the keyless browser), and any string that IS a Supabase key by its shape. Restricted to string values so it can
    // never touch the state arrays / *Config objects (users, operations, discordConfig,
    // …) — only scalar secret-named settings. Known configs are allowlist-rebuilt above.
    // Recurses into nested plain objects so a secret tucked inside a config blob that
    // is NOT one of the allowlist-rebuilt ones above (systemConfig / heroCardConfig /
    // openGraphConfig / wikiHomeConfig / governmentsConfig, or a future blob) is
    // dropped too — not only top-level scalars.
    //
    // The regex and the walker live in lib/secretKeyNames.ts because the ORG EXPORTER
    // needs the same net and a second copy of "looks like a secret" is exactly the
    // drift that leaves one of them stale.
    scrubSecretishKeys(cleaned);

    // The operations settings, rebuilt from what the client reads: exactly the debrief window (7-60, so a hand-edited
    // row never shows a window the server would not apply), the seat roles and the hull allowance (041; each left out
    // when stored out of its shape), nothing else of the blob (operationsConfigOf).
    if (cleaned.operationsConfig) {
        cleaned.operationsConfig = operationsConfigOf(cleaned.operationsConfig);
    }

    // Fleet's claim timer (fleet:set_claim_timer), rebuilt from an allowlist: the days (1 to 90, else none), so nothing
    // else a hand-edited row holds rides the bundle.
    if (cleaned.fleetConfig) {
        cleaned.fleetConfig = { claimDays: claimDaysOf((cleaned.fleetConfig as Record<string, unknown>).claimDays) };
    }

    // The Modules row's one key, rebuilt from an allowlist: the role id only (a whole positive number, else unset),
    // so nothing else a hand-edited row holds rides the bundle.
    if (cleaned.alliancesConfig) {
        const id = (cleaned.alliancesConfig as Record<string, unknown>).diplomacyRoleId;
        cleaned.alliancesConfig = { diplomacyRoleId: typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null };
    }

    // Government's switch, rebuilt to its one key (`enabled`, exactly true, else false): a row stored before the
    // writer's allowlist with extra keys never rides the bundle to every member and Client (governmentsConfigOf).
    if (cleaned.governmentsConfig !== undefined) cleaned.governmentsConfig = governmentsConfigOf(cleaned.governmentsConfig);

    // Remove raw geminiKey if present (from getAllSettings)
    delete cleaned.geminiKey;

    // The one-time org admin setup code lives in the settings table (key
    // 'admin_setup_code') and is overlaid into the settings blob by
    // getAllSettings. It must NEVER reach the client — any tenant member who
    // read it could claim the org Admin role.
    delete cleaned.admin_setup_code;

    // systemConfig has no reader in ANY role in the client tree, and it is written by
    // an unfiltered spread (`value: { ...config, appUrl }`) into a type declared with
    // an index signature — so its future contents are open-ended. Pure dead weight on
    // every authenticated response; drop it unconditionally.
    delete cleaned.systemConfig;

    // system_broadcast is live operational tasking ("Requesting armed assistance to
    // Pyro…") riding the settings blob to every authenticated browser, clients
    // included. The in-app consumer fetches it through user:get_system_broadcast,
    // which is now client-denied (api/actions/user.ts), so removing it from the bundle
    // closes the second half of the same hole rather than being cosmetic.
    delete cleaned.system_broadcast;

    // The OLD Emergency Action Message body. So the message rode `main`, `settings` and
    // `initial-state` to every authenticated member, Clients included. Nothing writes that row any
    // more, but the rows already written are left in place, so this delete stays.
    delete cleaned.active_eam;

    // The org's OUTBOUND intel-federation clearance ceiling. Same overlay story as
    // active_eam: getAllSettings puts every settings row into this blob, so
    // `maxShareableClearance` rode `main` / `settings` / `initial-state` to every
    // authenticated member — the very value getPublicFeedData deliberately withholds
    // from key-holding allies. It survived scrubSecretKeys only because that scrub
    // is string-values-only and this one is a NUMBER. Unconditional delete rather
    // than a bundle slice: no permission tier reads it from here, because the Admin
    // console fetches it through the admin:config:api-gated admin:get_intel_sharing_config.
    delete cleaned.intelSharingConfig;

    // Public page config: public-intent by design, but explicitly allowlist here so that
    // adding future fields to PublicPageConfig (e.g. internal moderation flags) will
    // silently drop rather than leak through the authenticated state endpoint.
    if (cleaned.publicPageConfig) {
        const p = cleaned.publicPageConfig;
        const enabled = !!p.enabled;
        const purpose: string = typeof p.purpose === 'string' ? p.purpose : DEFAULT_PUBLIC_PAGE_PURPOSE;
        // The purpose as the projection reads it (lib/db/public.ts purposeOf): a known word, else
        // the default — so the referral gate below is the SAME predicate the wire applies.
        const effectivePurpose: PublicPagePurpose = (PUBLIC_PAGE_PURPOSES as readonly string[]).includes(purpose)
            ? purpose as PublicPagePurpose
            : DEFAULT_PUBLIC_PAGE_PURPOSE;
        cleaned.publicPageConfig = {
            enabled,
            // The two switches, the purpose, referral, tags, founded (types.ts PublicPageConfig).
            // `listed` is its own decision, exactly, whether or not the page is on. `purpose` is
            // passed as stored: the tab's Select and the projection each fall back to the default
            // for an unknown word.
            listed: p.listed === true,
            purpose,
            // Referral follows the purpose EVERYWHERE, exactly as getPublicPageData projects it:
            // the flag is stored as given so a purpose change and back loses nothing, but the
            // client home reads it from THIS bundle, and a recruiting org whose referral was on
            // earlier must not draw "Find an org answering now" while its door says it does not
            // answer work — and while the tab hides the switch to turn it off.
            referral: publicPurposeAnswersWork(effectivePurpose) && p.referral === true,
            tags: Array.isArray(p.tags) ? p.tags.filter((t: unknown): t is string => typeof t === 'string') : [],
            founded: typeof p.founded === 'number' ? p.founded : null,
            motto: typeof p.motto === 'string' ? p.motto : '',
            blurb: typeof p.blurb === 'string' ? p.blurb : '',
            heroImageUrl: typeof p.heroImageUrl === 'string' ? p.heroImageUrl : '',
            // The identity's new fields (Identity edits them, the members' shell and the client invite read them). Never
            // `aboutPlain` (the screens compute it: aboutPlainOf) or `rev`; the retired plate image is dropped.
            recruiting: p.recruiting === 'Open' || p.recruiting === 'Selective' || p.recruiting === 'Closed' ? p.recruiting : null,
            discordUrl: typeof p.discordUrl === 'string' ? p.discordUrl : '',
            rsiUrl: typeof p.rsiUrl === 'string' ? p.rsiUrl : '',
            websiteUrl: typeof p.websiteUrl === 'string' ? p.websiteUrl : '',
            modules: {
                stats: !!p.modules?.stats,
                testimonials: !!p.modules?.testimonials,
                services: !!p.modules?.services,
                links: !!p.modules?.links,
            },
            links: Array.isArray(p.links) ? p.links : [],
            featuredTestimonialIds: Array.isArray(p.featuredTestimonialIds) ? p.featuredTestimonialIds : [],
        };
    }

    return cleaned;
}

// --- SUB-HANDLERS ---

/**
 * `target=config`, retired with the boot's key and address (the keyless browser C): 410 in words, as RETIRED_SUBSETS
 * answers a retired subset. It reads nothing, the environment included, so no key can come back through it.
 */
function handleRetiredConfig(res: Response) {
    return res.status(410).json({ code: 'TARGET_RETIRED', message: 'This address was retired. Reload the page.' });
}

// --- MANIFEST CACHE ---------------------------------------------------------
// The built manifest is held in lib/db/publicCaches.ts (keyed by the resolution input, each entry naming the org it was built
// for), so every Branding save drops that org's entries at once (afterBrandingWrite, lib/db/brandIdentity.ts).
/** Test-only: drop memoised manifests so cases don't bleed into each other. */
export { _resetManifestCache } from '../lib/db/publicCaches.js';

/** A state read's session read, begun in handler() beside the settings read and the org lookup (startSessionMember). */
type StartedSession = ReturnType<typeof startSessionMember>;

/**
 * The session on a read (a subset, the preview, the boot): lib/live/admit.ts's one resolver. `started`: the same read, begun
 * earlier on this request with this request's token, taken here in its place. A read answers as to a visitor when
 * there is no token, it is not ours, its member is gone, or the member could not be read (logged); each read then says that in its
 * own way, never a 500. Whether the session was revoked is judged by the read (sessionRevocation): the boot asks after the ban.
 */
async function readSession(req: Request, what: string, started?: StartedSession): Promise<Extract<SessionMember, { kind: 'member' }> | null> {
    try {
        const session = await (started ? started.take() : sessionMember(readRequestToken(req)));
        return session.kind === 'member' ? session : null;
    } catch (e) {
        log.error('the session on a read could not be resolved', { what, err: e });
        return null;
    }
}

/** An org whose lookup failed: 503 in words, never "no such org" nor "context required". */
function orgUnreadable(res: Response) {
    res.setHeader('Retry-After', '5');
    return res.status(503).json({ message: ORG_UNREADABLE_WORDS, code: 'ORG_UNREADABLE' });
}

/**
 * PWA manifest — public branding only, deliberately edge-cacheable.
 *
 * EXPORTED and called DIRECTLY by the GET /api/manifest route. Calling the
 * sub-handler directly makes the target STRUCTURALLY unforgeable rather than
 * dependent on URL-parsing agreement.
 */
export async function handleManifest(req: Request, res: Response) {
    // Helper to guess mime type
    const getMimeType = (url: string) => {
        if (!url) return 'image/png';
        if (url.startsWith('data:')) {
            const match = url.match(/data:([^;]+);/);
            return match ? match[1] : 'image/png';
        }
        const lower = url.toLowerCase();
        if (lower.endsWith('.svg')) return 'image/svg+xml';
        if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
        if (lower.endsWith('.webp')) return 'image/webp';
        if (lower.endsWith('.ico')) return 'image/x-icon';
        return 'image/png';
    };

    // Build a valid manifest from provided or default values
    const buildManifest = (branding: any = {}, meta: any = {}, theme: unknown = undefined) => {
        const name = branding.name || "Operations Terminal";
        const shortName = shortNameOf(String(name));
        // The org's own icon (its install icon, else its logo), or the house set where it has none or carries a platform stand-in
        // (lib/pwaIcons.ts): the org's is offered as 'any' alone, never as a mask nobody drew it for.
        const ownUrl: unknown = meta.pwaIconUrl || branding.iconUrl;
        const own = typeof ownUrl === 'string' && hasOrgLogo(ownUrl) ? { src: ownUrl, type: getMimeType(ownUrl) } : null;
        // The status bar: the org's own colour where it set one, else the shell's chrome on the org's ground, as the served page's
        // (api/index.ts). The splash an installed app opens on is the org's ground, the one its boot node stands on
        // (lib/themeGround.ts). A manifest is fetched with no member's storage, so it is the org's default; the running app's bar
        // follows the member (lib/ground.ts). Dark while the dashboard's light ground is held (lib/themeGround.ts DASHBOARD_LIGHT_LIVE).
        const ground = DASHBOARD_LIGHT_LIVE ? orgGroundOf(theme) : 'dark';
        const themeColor = normalizeHexColor(meta.themeColor) || normalizeHexColor(branding.themeColor) || themeChromeOf(ground);
        const icons = manifestIcons(own);
        const shortcut = shortcutIcon(own);

        return {
            id: "/",
            name,
            short_name: shortName,
            description: meta.description || "Secure Operations Dashboard",
            start_url: "/?source=pwa",
            display: "standalone",
            background_color: themeGroundOf(ground),
            theme_color: themeColor,
            scope: "/",
            categories: ["productivity", "business", "utilities"],
            icons,
            screenshots: [],
            shortcuts: [
                { name: "Dashboard", url: "/", icons: [shortcut] },
                // The tenant app is addressable by query: `/requests` was a dead path that
                // landed on the dashboard.
                { name: "Service Requests", url: "/?view=requests", icons: [shortcut] }
            ]
        };
    };

    // Always set headers first — even if we fail, the response type is correct
    res.setHeader('Content-Type', 'application/manifest+json');
    // Allow cross-origin manifest fetch (tenant subdomains fetch from TLD)
    res.setHeader('Access-Control-Allow-Origin', '*');

    // Resolve org: prefer explicit slug param (from TLD-based manifest link), fall
    // back to context resolution (from the subdomain host header). VALIDATE the slug
    // first — it is unauthenticated, attacker-controlled, and now also a cache key, so
    // a format-invalid value must never reach the DB or the map. An invalid slug is
    // treated as absent (fall back to the host), which lands on exactly the same
    // default manifest an unknown-but-well-formed slug already produced.
    const slugParam = queryParam(req, 'slug')?.trim().toLowerCase();
    const slug = slugParam && SLUG_REGEX_PUBLIC.test(slugParam) ? slugParam : undefined;
    const cacheKey = slug ? `slug:${slug}` : `host:${requestHostKey(req)}`;
    // The slug form (what every page links, api/index.ts) names its org in the URL, so an edge may keep it. The host form names
    // its org by the request's host alone (lib/requestHost.ts), which a URL-keyed edge cache cannot see: never kept.
    if (slug) {
        res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    } else {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('CDN-Cache-Control', 'no-store');
        res.setHeader('Vary', 'Host');
    }

    const now = Date.now();
    const cached = heldManifest(cacheKey, now);
    if (cached !== undefined) {
        return res.status(200).json(cached);
    }
    const generation = manifestGeneration();

    try {
        let branding = {};
        let meta = {};
        let theme: unknown;

        let orgId: string | undefined;
        try {
            if (slug) {
                // Direct slug lookup — used when manifest is fetched from the TLD.
                // maybeSingle(): an unknown slug is a miss, not an error to log.
                const { data: org, error: orgError } = await db.supabase
                    .from('organizations')
                    .select('id')
                    .eq('id', THE_ORG_ID)
                    .maybeSingle();
                // The path every tenant page links (api/index.ts). A failed lookup is could-not-tell, as on the host: never the
                // platform's manifest served, edge-cached and cached here as this org's.
                if (orgError) {
                    log.warn('manifest org lookup failed', { code: orgError.code });
                    res.setHeader('Cache-Control', 'no-store');
                    return orgUnreadable(res);
                }
                orgId = org?.id;
            } else {
                const ctx = await resolveContext(req);
                // The org lookup failed: could not tell, never the platform's manifest served (and cached) for this org.
                if (ctx.type === 'UNKNOWN' && ctx.unreadable) {
                    res.setHeader('Cache-Control', 'no-store');
                    res.setHeader('Retry-After', '5');
                    return res.status(503).json({ message: ORG_UNREADABLE_WORDS, code: 'ORG_UNREADABLE' });
                }
                orgId = ctx.organizationId;
            }
        } catch (ctxErr) {
            // A lookup that threw could not tell either: the same 503, never the platform's manifest cached as this org's.
            log.warn('manifest context/slug resolution failed', { err: ctxErr });
            res.setHeader('Cache-Control', 'no-store');
            return orgUnreadable(res);
        }

        try {
            let query = db.supabase.from('settings').select('key, value').in('key', ['brandingConfig', 'openGraphConfig', 'themeConfig']);
            if (orgId) {
                query = query.eq('organization_id', orgId);
            } else {
                query = query.is('organization_id', null);
            }

            const { data, error } = await query;
            if (error) {
                log.warn('manifest settings query failed', { code: error.code });
            }
            const settings = (data || []).reduce((acc: any, curr: any) => {
                acc[curr.key] = curr.value;
                return acc;
            }, {});
            branding = settings.brandingConfig || {};
            meta = settings.openGraphConfig || {};
            theme = settings.themeConfig;
        } catch (settingsErr) {
            log.warn('manifest settings fetch failed', { err: settingsErr });
        }

        const manifest = buildManifest(branding, meta, theme);
        // A manifest built across a Branding save is served to this caller but never kept (dropManifest moved the generation).
        if (manifestGeneration() === generation) cacheManifest(cacheKey, manifest, now, orgId ?? null);
        return res.status(200).json(manifest);
    } catch (e) {
        // Absolute fallback — return a valid default manifest no matter what.
        // NOT cached: a transient failure must not pin the default branding for a
        // whole TTL over the org's real manifest.
        log.error('manifest critical failure, returning default manifest', { err: e });
        return res.status(200).json(buildManifest());
    }
}

/**
 * How many Admins have signed in to this org (the boot's setup probe; 0 is the setup screen), or null when that could not be
 * told. A read that ANSWERS an error, or a count that did not come back (a HEAD's refusal can carry neither words nor a
 * count), is the same "could not tell" as a throw (wrong env vars, the database down), and never "no admin yet": a member's
 * boot on a database that is down must not draw the setup screen. Never throws.
 */
async function readAdminCount(ctx: RequestContext): Promise<number | null> {
    const unread = (error: { code?: string } | null) => new Error(`the setup probe could not be read (${error?.code || 'no code'})`);
    const counted = (answer: { count: number | null; error: { code?: string } | null }): number => {
        if (answer.error || typeof answer.count !== 'number') throw unread(answer.error);
        return answer.count;
    };
    try {
        // DYNAMIC ROLE ID LOOKUP for "Admin" role within the organization
        if (ctx.type === 'TENANT' && ctx.organizationId) {
            let adminRole: { id: number } | undefined = (await db.getSystemRoles(ctx.organizationId)).admin;
            if (!adminRole) {
                // getSystemRoles leaves a failed read's error behind: "this org has no Admin role" is asked for strictly
                // before it is believed.
                const { data, error } = await db.supabase.from('roles').select('id, name, is_system')
                    .eq('organization_id', ctx.organizationId).order('id', { ascending: true }).limit(1000);
                if (error) throw unread(error);
                const rows = Array.isArray(data) ? data : [];
                const system = rows.filter((r) => r.is_system === true);
                adminRole = placeSystemRoleSlots(system.length >= 4 ? system : rows).admin;
            }
            if (!adminRole) return 0;
            return counted(await db.supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('role_id', adminRole.id)
                .is('deleted_at', null)
                .eq('organization_id', ctx.organizationId)
                .not('discord_id', 'ilike', 'pending_%'));
        }
        // Legacy/Global fallback: find any admin role by is_system flag
        const { data: globalAdminRole, error } = await db.supabase.from('roles')
            .select('id').eq('is_system', true).order('id', { ascending: false }).limit(1).maybeSingle();
        if (error) throw unread(error);
        if (!globalAdminRole) return 0;
        return counted(await db.supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('role_id', globalAdminRole.id)
            .is('deleted_at', null)
            .not('discord_id', 'ilike', 'pending_%'));
    } catch (e) {
        // A thrown admin check means the DB is unreachable (not a fresh install).
        log.error('initial-state admin check failed — Supabase unreachable. Check SUPABASE_SERVICE_ROLE_KEY (rotated key?) and that the project is running.', { err: e });
        return null;
    }
}

async function handleInitialState(req: Request, res: Response) {
    // The boot config is the build and nothing else (ClientBootConfig; the keyless browser C): no Supabase address, no key.
    // buildVersion: the build this server IS (Shell build row / drift reload prompt). Public and non-sensitive: every
    // browser already loads the bundle it names. The same key rides the `main` subset below, the read every member
    // repeats (reconnect, settings_update / features_update), so a running tab learns of a newer build without polling,
    // and a tab served a cached bundle (service worker) sees the drift on its first paint.
    const clientConfig: ClientBootConfig = { buildVersion: APP_VERSION };
    // The platform admin UID is intentionally NOT sent to the client. Admin-ness is resolved server-side (portal action
    // platform:whoami) and enforced by the isPlatformAdmin() gate on every privileged action; broadcasting the owner's
    // UUID to anonymous visitors served no purpose. ONE platform-settings read for the whole boot: the maintenance gate,
    // the revocation checks and the answer's settings all read this blob. getPlatformSettings never throws and caches only
    // a read that answered, so each further read on a failing database was one more failed read per boot. Its blob carries
    // the last known watermark and window when the read failed (lib/db/platform.ts readPlatformSettings), as
    // getSessionRevocationWatermark's does.
    const bootSettings: BootPlatformSettings = await db.getPlatformSettings();
    // MAINTENANCE (see MAINTENANCE on the boot above), before the context and before anything is read for this caller.
    const bootGate = await bootMaintenanceFor(req, res, clientConfig, bootSettings);
    if ('held' in bootGate) return res.status(200).json(stripSecrets(await nobodyIsAdmin() ? { ...bootGate.held, needsSetup: true } : bootGate.held));
    const bootMaintenance = bootGate.answer;
    const maintenanceKey = bootMaintenance ? { maintenance: bootMaintenance } : {};

    const ctx = await resolveContext(req);

    // Plans belong to the hosted service; the key stays for the screens that expect a list.
    const pricingTiers: never[] = [];

    // The org lookup failed: could not tell, never the claim page. The boot shows its outage page.
    if (ctx.type === 'UNKNOWN' && ctx.unreadable) return orgUnreadable(res);

    // Feature: Claim Domain Logic
    if (ctx.type === 'UNKNOWN') {
        return res.status(200).json({
            config: clientConfig,
            orgNotFound: true,
            slug: ctx.slug,
            platformSettings: pickPublicPlatformSettings(bootSettings),
            pricingTiers,
            ...maintenanceKey,
        });
    }

    // SUSPENDED ORG — before the setup probe, before the token is looked at, before
    // any org data is read. See ORG SUSPENSION on the READ path above for why this
    // is a 200 and why the payload is identical for every caller.
    if (ctx.type === 'TENANT' && ctx.suspended) {
        let brandingConfig: Record<string, unknown> = {};
        // The ORG OFFLINE door still wears the org: the same public-safe picker the unauth
        // login boot uses, nothing else.
        let themeConfig = pickPublicThemeConfig(undefined);
        try {
            const bootSettings = await db.getBootSettings(ctx.organizationId);
            brandingConfig = pickPublicBranding(bootSettings?.brandingConfig);
            themeConfig = pickPublicThemeConfig(bootSettings?.themeConfig);
        } catch (e) {
            log.warn('failed to fetch branding for suspended boot', { err: e });
        }
        return res.status(200).json({ suspended: true, brandingConfig, themeConfig });
    }

    // Is the org set up? The probe starts here and the caller's own row is read beside it: only a token that verifies starts one
    // (the resolver below), so a signed-out visitor costs what the probe costs. It is judged before anything else is started
    // or answered for the caller. readAdminCount never rejects.
    const adminCountRead = startRead(() => readAdminCount(ctx));
    // Answers the boot of a database that is down, or of an org with no Admin yet, as soon as the probe says so (a row that is
    // slow to fail holds no answer back), and says it did.
    const answeredBeforeSetup = startRead(async (): Promise<boolean> => {
        const adminCount = await adminCountRead;
        // Don't fall through to the needsSetup ("fresh install") screen when the DB is
        // actually down — that masks the real cause (broken login, no maintenance mode).
        // Return a distinct error the client surfaces as a clear message. 200 (not 5xx)
        // so apiService.getInitialState() doesn't throw and the client can read `error`.
        if (adminCount === null) {
            res.status(200).json({ config: clientConfig, error: 'DATABASE_UNAVAILABLE' });
            return true;
        }
        if (adminCount > 0) return false;

        let settings;
        try {
            settings = await db.getBootSettings(ctx.organizationId);
        } catch (e) {
            // Fallback for settings if DB is down
            log.warn('failed to fetch settings, using defaults', { err: e });
            settings = {
                brandingConfig: { name: 'Organization', iconUrl: '/icon.svg' },
                discordConfig: {}
            };
        }

        res.status(200).json(stripSecrets({
            config: clientConfig,
            needsSetup: true,
            discordConfig: publicDiscordConfig(settings.discordConfig),
            brandingConfig: pickPublicBranding(settings.brandingConfig),
            themeConfig: pickPublicThemeConfig(settings.themeConfig),
        }));
        return true;
    });

    // Restore the session (sessionMember: the one resolver every door uses). The boot's reads are not retried, so a session
    // read that failed says so (the boot's outage answer), never boots the member signed out. The boot is the one read that
    // asks for the member's FULL record (explicitly): its `currentUser` is their own record.
    let session: Extract<SessionMember<User>, { kind: 'member' }> | null;
    try {
        const found = await sessionMember(readRequestToken(req), 'full');
        session = found.kind === 'member' ? found : null;
    } catch (e) {
        log.error('the session on a read could not be resolved', { what: 'the boot', err: e });
        if (await answeredBeforeSetup) return;
        return res.status(200).json({ config: clientConfig, error: 'DATABASE_UNAVAILABLE' });
    }
    let currentUser = session?.user ?? null;
    // Set only when the authed caller turns out to be banned from this org. It
    // rides the public boot payload so the blocking screen survives a refresh
    // instead of the user being bounced to the login form.
    let bootBanNotice: BanNotice | null = null;
    // The acting user's read, when it was started beside the ban's (below); judged after the isolation check.
    let actingRead: Promise<NonNullable<typeof currentUser>> | null = null;

    if (session) {
            if (await answeredBeforeSetup) return;
            // A session that was ended (by an admin, by a removal, or with everybody's) gets the public answer: still a 200, so the page
            // can start and draw the sign-in.
            // ORG BAN on the BOOT path. Two things have to happen here and they
            // are easy to conflate:
            //
            //  1. The bundle must not be released. Everything below this point
            //     hands a same-org authenticated user the full db.getState() —
            //     roster, intel, warrants, operations — so a ban that is only
            //     enforced on /api/services and the subset reads would still be
            //     handed the whole org on a page refresh.
            //  2. The ban screen must SURVIVE that refresh. Nulling currentUser
            //     (what revocation does) drops the user to the login screen, which
            //     is exactly the wrong answer — they are not logged out, they are
            //     banned. So the boot payload carries `banNotice`, and the client
            //     renders the blocking screen from it.
            //
            // banNotice is the caller's OWN ban, released only against their own
            // cryptographically valid token. Owner is never banned.
            //
            // ORDERING IS LOAD-BEARING: this runs BEFORE the session-revocation
            // check below, not after. Placing a ban stamps tokens_valid_from
            // (ban:place -> revokeUserSessions) precisely so live sessions die — so
            // by the time the banned member reloads, revocation is ALWAYS true for
            // them. Nulling currentUser there first would mean the ban lookup never
            // ran, no banNotice was ever emitted, and the one person the blocking
            // screen exists for would be dropped to the login form instead. Ask the
            // more specific question first.
            //
            // The acting user is read BESIDE the ban, as on a subset read: both start here and are judged in order, the ban
            // first. Never for a session the revocation below drops: the caller's own watermark and the platform's (the
            // settings this boot has read) are asked first, so a revoked or signed-out-everywhere member costs no office read.
            if (currentUser && ctx.type === 'TENANT' && ctx.organizationId
                && currentUser.organizationId === ctx.organizationId) {
                const member = currentUser;
                const memberOrgId = ctx.organizationId;
                // A platform ban is the public boot: its sessions ended as it was placed (lib/db/platformBanList.ts, a held list).
                // Nobody is exempt. One that could not be read is asked once and says so, the boot's outage answer: never the
                // bundle, never the banned screen, never a signed-out boot.
                let barred: boolean;
                try {
                    barred = await platformBanned(member.discordId);
                } catch {
                    log.warn('the platform ban on the boot could not be read', { organizationId: memberOrgId, userId: member.id });
                    return res.status(200).json({ config: clientConfig, error: 'DATABASE_UNAVAILABLE' });
                }
                if (barred) currentUser = null;
                const noticeRead = barred
                    ? null
                    : startRead(() => db.getBanNotice(memberOrgId, member.id, member.discordId));
                if (!barred) {
                    if (!sessionRevocation(session, bootSettings.force_logout_timestamp).revoked) {
                        actingRead = startRead(() => db.resolveActingUser(member));
                    }
                }
                if (noticeRead) {
                    try {
                        // The FULL notice, not just the ban row: BannedView branches on
                        // appealStatus/canAppeal, and a partial object leaves them
                        // undefined, silently killing the entire appeal half of the UI.
                        const notice = await noticeRead;
                        if (notice) {
                            bootBanNotice = notice;
                            currentUser = null;   // drop to the public boot payload below
                        }
                    } catch {
                        // FAIL CLOSED: we could not confirm this user's status, so we must
                        // not release the org bundle, and never label them banned on a read
                        // fault. The read was asked once, so it says so (the boot's outage
                        // answer), never the login screen; the next attempt re-evaluates.
                        log.warn('the org ban on the boot could not be read', { organizationId: memberOrgId, userId: member.id });
                        return res.status(200).json({ config: clientConfig, error: 'DATABASE_UNAVAILABLE' });
                    }
                }
            }

            // Session revocation — AFTER the ban check, for the reason above.
            if (currentUser) {
                // The boot's one settings read: a failed read serves the last known watermark and audits the degradation
                // (readPlatformSettings, the blob getSessionRevocationWatermark reads too). See lib/db/platform.ts.
                const forceLogoutTs = bootSettings.force_logout_timestamp ?? null;
                if (sessionRevocation(session, forceLogoutTs).revoked) {
                    currentUser = null;
                }
            }
    }

    // Again for a caller with no token, or a bad one: no row of theirs was read above. Every other caller has been judged.
    if (await answeredBeforeSetup) return;

    // Both branches below answer from the boot's one settings read.
    const platformSettings = bootSettings;

    // TENANT ISOLATION: only an authenticated member of a RESOLVED tenant may receive
    // full org state. A visitor with no session, a session for a different org, OR any
    // non-tenant context (PORTAL / UNKNOWN / missing organizationId) gets only the public
    // boot data needed to render the login screen (branding + Discord clientId). Without
    // the non-tenant clause, a request to e.g. the server settings (or an old build served
    // from another host) fell through to getState(undefined) below, which runs UNSCOPED
    // under the service-role key and dumps every org's roster, intel, warrants, HR, etc.
    if (ctx.type !== 'TENANT' || !ctx.organizationId || !currentUser || currentUser.organizationId !== ctx.organizationId) {
        if (currentUser) {
            log.warn('user attempted to access foreign org via initial-state', { userId: currentUser.id, userOrganizationId: currentUser.organizationId, targetOrganizationId: ctx.organizationId });
        }
        let bootSettings;
        try {
            bootSettings = await db.getBootSettings(ctx.organizationId);
        } catch (e) {
            log.warn('failed to fetch boot settings, using defaults', { err: e });
            bootSettings = { brandingConfig: { name: 'Organization', iconUrl: '/icon.svg' }, discordConfig: {} };
        }
        return res.status(200).json(stripSecrets({
            config: clientConfig,
            organizationId: ctx.organizationId,
            slug: ctx.slug,
            brandingConfig: pickPublicBranding(bootSettings.brandingConfig),
            discordConfig: publicDiscordConfig(bootSettings.discordConfig),
            // Ship the (public-safe) accent theme so an opted-in org's SSR-themed login
            // screen / public page doesn't snap back to default when the client effect runs
            // unauthenticated. Defaults to { enabled:false } for non-tenant/absent config.
            themeConfig: pickPublicThemeConfig(bootSettings.themeConfig),
            // Tenant login screen only needs the maintenance fields (never when everyone was last signed out);
            // landing/portal get the public-facing platform settings (whitelisted).
            platformSettings: ctx.type === 'TENANT' ? pickSignedOutTenantPlatformSettings(platformSettings) : pickPlatformHostSettings(platformSettings),
            // Tenant login screen doesn't use pricing; only ship it to portal/landing.
            ...(ctx.type !== 'TENANT' ? { pricingTiers } : {}),
            // Present ONLY when the authenticated caller is banned from this org —
            // it is their own ban, and it is what lets the blocking screen survive
            // a page refresh instead of bouncing them to the login form.
            ...(bootBanNotice ? { banNotice: bootBanNotice } : {}),
            // The door shows the strips: the same key as a member's (see MAINTENANCE on the boot above).
            ...maintenanceKey,
        }));
    }

    // The caller's live office grants on top of their role's (the org's switch read uncached; a failed read is role
    // grants only). Resolved ONCE, here, after the isolation check: everything below (the bundle strip, the gated
    // slices, the boot `currentUser`) reads this one answer.
    currentUser = await (actingRead ?? db.resolveActingUser(currentUser));
    // The boot's gate (the window, the org, the session, the ban, the acting member) failed fast above. The bundle's own
    // reads retry as everywhere else: many are safeFetch reads that answer a failure as empty, so one blip failing fast would
    // boot a member into lists that are silently empty, where the retry used to land them.
    retryReadsFromHere();

    try {
        // Reuse the ctx resolved at the start of handleInitialState — no need to
        // resolve context again; the tenant-isolation guard above already proved it
        // is a TENANT context whose org matches the caller's.
        const bootOrgId = ctx.organizationId;
        const bootStripCtx = stripContextFor(bootOrgId);
        const viewer = currentUser;
        const shared = settingsAndDuty(bootOrgId, viewer, bootStripCtx);
        // What waits for nothing but the caller starts beside the lists, and is judged below where it always was: the notices,
        // the briefing, the emergency messages and the caller's own record never reject; the wiki home's page check is held.
        const noticesRead = startRead(() => tenantNoticesFor(bootOrgId, viewer));
        const briefingRead = startRead(() => releaseBriefingForBoot(bootOrgId, viewer));
        const eamRead = startRead(() => liveEamsForBoot(bootOrgId, viewer));
        const selfRead = startRead(() => projectSelfForReader(viewer));
        const wikiHomeRead = startRead(() => checkWikiHomeBeside(bootOrgId, viewer, ctx, shared.settings));
        // The slices the projection below would take off this viewer are never read (one verdict for both).
        const bootSkips = bundleSkipsFor(bootOrgId, viewer);
        const state = await db.getState(bootOrgId, viewer, shared, bootSkips);
        // Operator notices for THIS caller's audience, on the boot bundle.
        const platformNotices = await noticesRead;
        // The duty board on the boot bundle, so the header's own control (and the client chip)
        // paint on first render instead of after a second round trip. Viewer-shaped inside
        // getDutyBoard; AUTHED path only — the unauth branch above ships nothing about duty. The
        // release briefing, only while there is something to show (see releaseBriefingForBoot).
        // Viewer-shaped inside the reader; AUTHED path only. The failure semantics are each one's
        // own: a getDutyBoard rejection still fails the boot into the catch below, and
        // releaseBriefingForBoot never rejects (it answers null). The board is out with getState,
        // on the settings blob this answer reads (settingsAndDuty). The viewer's live emergency
        // messages, the same way (liveEamsForBoot never rejects). The board's crews are withheld
        // from a Client by the Client ROLE ID, so the board waits for the role read the strip makes
        // anyway (stripContextFor never rejects; a Client role it cannot place answers null, and
        // then nobody reads the crews).
        const [duty, releaseBriefing, stripCtx, eamBoot] = await Promise.all([
            shared.duty,
            briefingRead,
            bootStripCtx,
            eamRead,
        ]);

        // Permission-aware strip on the bulk roster — same treatment as the
        // 'main' subset path. currentUser rides its own field and goes through
        // projectSelf at the response (below), the same answer user_detail?id=self
        // gives: personal tabs keep their own personnelNotes / conduct / markers,
        // but not the admins' notes about them or the revocation watermark.
        if (state && Array.isArray((state as any).users)) {
            (state as any).users = stripSensitiveUserFieldsBulk((state as any).users, requesterFromUser(currentUser), stripCtx);
            // Each note the strip left, as this reader's projection (its links built on the server).
            await projectStaffNotesForReader(String(ctx.organizationId ?? ''), currentUser, (state as any).users);
        }
        // getState bundles warrants/intel/HR regardless of role — enforce the
        // per-subset read permissions on the bundled initial-state payload too.
        await projectBundleForViewer(state, currentUser, ctx, await bootSkips);
        // …and drop the slices of any module the org has switched OFF (FEATURE_BUNDLE_SLICES).
        await stripFeatureOffBundleSlices(state, ctx.organizationId);
        // AFTER the projection: only a wiki:view holder still has wikiHomeConfig here.
        await projectWikiHomeConfig(ctx.organizationId, currentUser, state, wikiHomeRead);

        const bootBody: Record<string, unknown> = {
            needsSetup: false,
            // The caller's OWN record — projected, never the raw toUser() object
            // (which carries adminNotes and tokensValidFrom). currentUser itself stays
            // raw above: getState and the notices read it as the server-side identity.
            // Their own notes as their projection (projectSelfForReader).
            currentUser: await selfRead,
            organizationId: ctx.organizationId, // Return resolved org ID
            ...state,
            // The build and nothing else, after the spread: a settings row of that name never stands in for it.
            config: clientConfig,
            // Authenticated tenant dashboard: whitelist platform settings to just what it reads.
            platformSettings: pickTenantPlatformSettings(platformSettings),
            // (platformNotices is placed below, after the literal: the server's answer, or no key at all.)
            // A computed reading, never a stored blob: after the state spread so no settings row stands in.
            duty,
            // Same placement again; PRESENT only while there is something to show, so a client
            // that acked (or has nothing to read) boots with no key at all.
            ...(releaseBriefing ? { releaseBriefing } : {}),
            // `liveEams` only while the viewer has a live EAM; `liveEamsUnavailable` only when that
            // read failed. After the state spread, so no settings row could stand in for either.
            ...eamBoot,
            discordConfig: { clientId: state.discordConfig?.clientId, ...state.discordConfig },
        };
        // Platform notices for this caller's audience, after the state spread so a settings row of that name never
        // overrides it — and no key at all when they could not be read.
        placeTenantNotices(bootBody, platformNotices);
        // `maintenance` is this server's answer, present ONLY while there is a window or a close: a settings
        // row of that name (the blob is spread above) never stands in for it.
        if (bootMaintenance) bootBody.maintenance = bootMaintenance;
        else delete bootBody.maintenance;
        return res.status(200).json(stripSecrets(bootBody));
    } catch (e: any) {
        log.error('failed to fetch full state', { err: e });
        // Return minimal state to prevent frontend crash. Still the PROJECTED self:
        // a degraded boot is no reason to hand back the raw record.
        return res.status(200).json({
            ...(bootMaintenance ? { maintenance: bootMaintenance } : {}),
            config: clientConfig,
            needsSetup: false,
            // No read here, so every note link withheld (never the stored tokens).
            currentUser: projectSelfWithheld(currentUser),
            // Nothing else was read: what a screen would otherwise draw as none, or wait for, says it could not be told.
            duty: { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true },
            operationsUnread: true,
            rosterUnread: true,
            error: "Database Connection Error"
        });
    }
}

/**
 * The gates a viewer's subset read passes, in their order: retired words, the Client denial, the permission (callerHasSubsetPermission),
 * the module switch. handleState calls it, and so does the Discord bot, so the two cannot drift. Answers the refusal, or null when the
 * read may go on. What sits above it stays each caller's own: the suspension and the ban (handleState's own lines; for the bot,
 * lib/commsBot/identity.ts) and the viewer's resolve. A failed read throws, as it did inline.
 */
export async function assertSubsetReadable(ctx: RequestContext, viewer: any, subset: string | undefined): Promise<SubsetRefusal | null> {
    const oid = ctx.organizationId;
    if (!oid) throw new Error('assertSubsetReadable: organizationId is required');
    // A retired subset is answered in words before any gate (a stale tab, never [] or the bundle).
    const retiredWords = typeof subset === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_SUBSETS, subset) ? RETIRED_SUBSETS[subset] : null;
    if (retiredWords) return { status: 410, body: { code: 'SUBSET_RETIRED', message: retiredWords } };

    // CLIENT-TIER SUBSET DENIAL (see SUBSET_DENIED_TO_CLIENTS above). Runs
    // BEFORE the permission gate. That was originally because `academy_my` was
    // gated on nothing at all, and a Client is an authenticated org member —
    // exactly how the org's course catalogue ended up being served to clients.
    // Every academy subset now carries a real permission, but the ordering still
    // matters: the Client role's permission lock covers the tenant write path
    // only, so pre-lock drift or a direct write can still leave a grant in place.
    // A role grant must not be able to undo this denial.
    //
    // The boundary is the system Client ROLE ID (see isClientCaller), NOT the
    // role tier: that tier was name-derived, so a permissionless custom role
    // named "Officer" passed this denial, and a legitimate read-only custom role
    // failed it.
    if (SUBSET_DENIED_TO_CLIENTS.includes(subset as string) && await db.isClientCaller(oid, viewer)) {
        log.warn('subset denied to client', { userId: viewer.id, subset });
        // A reader-decided record answers a Client with its ONE 404, the same bytes a stranger gets.
        const goneWords = typeof subset === 'string' && Object.prototype.hasOwnProperty.call(SUBSET_CLIENT_GONE_WORDS, subset) ? SUBSET_CLIENT_GONE_WORDS[subset] : null;
        if (goneWords) return { status: 404, body: { message: goneWords } };
        return { status: 403, body: { message: 'This area is not available to clients.' } };
    }

    // Per-subset permission gate for sensitive resources (warrants / intel / hr).
    // Org membership alone is not sufficient — a Client-tier member must not be
    // able to read the warrant/KOS list, intel reports, or HR records.
    const requiredPerm = SUBSET_REQUIRED_PERMISSION[subset as string];
    if (requiredPerm && !callerHasSubsetPermission(viewer, ctx, requiredPerm)) {
        log.warn('subset permission denied', { userId: viewer.id, subset, requiredPerm });
        return { status: 403, body: { message: 'Insufficient permissions' } };
    }

    // Feature-flag gate: an optional module toggled OFF is unreadable, mirroring
    // the dispatcher's OPTIONAL_FEATURE_NAMESPACES gate on the write path. Runs
    // after the permission gate so a disabled module 403s even for a member who
    // still holds its *:view perm (oid is a confirmed same-org TENANT above).
    const requiredFeature = SUBSET_REQUIRED_FEATURE[subset as string];
    if (requiredFeature) {
        // isModuleOn, not hasFeature: the registry default (lib/modules.ts) decides what an
        // absent key means — the six default-ON modules must stay readable at `features = {}`.
        const featureOn = requiredFeature === 'government'
            ? await db.isGovernmentEnabled(oid)
            : await db.isModuleOn(oid, requiredFeature);
        if (!featureOn) {
            log.warn('subset feature-disabled', { userId: viewer.id, subset, requiredFeature });
            // A record that answers the module's absence as its ONE 404.
            const offGone = typeof subset === 'string' && Object.prototype.hasOwnProperty.call(SUBSET_FEATURE_OFF_GONE_WORDS, subset) ? SUBSET_FEATURE_OFF_GONE_WORDS[subset] : null;
            if (offGone) return { status: 404, body: { message: offGone } };
            return { status: 403, body: { message: 'This module is not enabled for this organization.' } };
        }
    }

    return null;
}

/** The platform ban, beside every org ban read here: judged as lib/live/admit.ts judges it (the held list, no statement of the read's own). */
async function platformBanRefusal(discordId: string | null | undefined): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
        if (!(await platformBanned(discordId))) return null;
    } catch {
        return { status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE', message: "Couldn't check account status. Try again." } };
    }
    return { status: 401, body: { message: 'Session expired. Please log in again.', force_logout: true } };
}

async function handleState(req: Request, res: Response, startedSession?: StartedSession) {
    // Must be a STRING. `?subset=main&subset=x` makes Express hand back an ARRAY,
    // and both SUBSET_REQUIRED_PERMISSION[subset] and SUBSET_REQUIRED_FEATURE[subset]
    // are exact-key lookups that return undefined for one — so an array skipped
    // BOTH gates and fell through the switch to the full db.getState() bundle.
    const subset = typeof req.query.subset === 'string' ? req.query.subset : undefined;
    if (req.query.subset !== undefined && subset === undefined) {
        return res.status(400).json({ message: 'Invalid subset' });
    }
    try {
        const ctx = await resolveContext(req);
        const oid = ctx.organizationId;

        // SUSPENDED ORG: refused before the token is resolved and before any subset
        // reads — a member whose tab was open when the suspension landed must not
        // keep pulling org state. 403 with a renderable body (never 401, which
        // apiService turns into a hard redirect). The notice is GENERIC by design.
        if (ctx.type === 'TENANT' && ctx.suspended) {
            return res.status(403).json({ suspended: true, notice: ORG_SUSPENDED_NOTICE });
        }

        // Resolve User for Authenticated Subsets (like operations). The read began in handler(), beside the settings read and the
        // org lookup; every refusal above returned without waiting for it, and it is taken here, where it always was.
        const session = await readSession(req, 'a subset', startedSession);
        // Session revocation (per-user watermark): a token issued before the
        // user's tokens_valid_from (admin:revoke_user_sessions / deleteUser) is
        // dead — reject the read exactly as the dispatcher rejects writes. The
        // platform force_logout watermark is already enforced for 'state' at the
        // top of handler().
        if (session && sessionRevocation(session).revoked) {
            return res.status(401).json({ message: 'Session expired. Please log in again.', force_logout: true });
        }
        let currentUser = session?.user ?? null;

        // TENANT ISOLATION + AUTHZ: every state subset returns org-scoped data and runs
        // under the service-role key (RLS is bypassed). Require a resolved TENANT
        // context AND an authenticated same-org user for ALL subsets. Previously this
        // check only ran for ctx.type === 'TENANT', so a non-tenant host (apex / manage
        // / unknown subdomain) resolved to an undefined org and the fetchers below fell
        // back to UNSCOPED cross-tenant reads.
        if (ctx.type === 'UNKNOWN' && ctx.unreadable) return orgUnreadable(res);
        if (ctx.type !== 'TENANT' || !oid) {
            return res.status(403).json({ message: 'Forbidden: Organization context required.' });
        }
        if (!currentUser || currentUser.organizationId !== oid) {
            if (currentUser) {
                log.warn('user attempted to query subset on foreign org', { userId: currentUser.id, userOrganizationId: currentUser.organizationId, subset, targetOrganizationId: ctx.organizationId });
            }
            return res.status(403).json({ message: 'Forbidden: You do not have access to this organization.' });
        }

        // ORG BAN: a ban is a lockout, so it has to cover reads as well as writes. Without this a banned member with a tab
        // already open keeps pulling org state — DataContext.fetchDataSubset swallows read errors into console noise, so
        // the dashboard would simply stay hydrated and usable. Nobody is exempt; a read fault refuses as a retryable fault,
        // never as a ban. The acting user is read beside it: both start here, after the tenant check (a read it refuses
        // costs neither), and are judged in order, the ban first. findActiveBan REJECTS when it cannot tell; startRead
        // holds it until then.
        const member = currentUser;
        const banRead = startRead(() => db.findActiveBan(oid, { userId: member.id, discordId: member.discordId }));
        const actingRead = startRead(() => db.resolveActingUser(member));
        // A member record's subject rides beside them, judged only by its own case once every gate has passed.
        const subjectBeside = startSubjectBeside(subset, queryParam(req, 'id'), oid, member);
        const platformRefused = await platformBanRefusal(member.discordId);
        if (platformRefused) return res.status(platformRefused.status).json(platformRefused.body);
        if (banRead) {
            let activeBan;
            try {
                activeBan = await banRead;
            } catch {
                return res.status(503).json({ code: 'BAN_CHECK_UNAVAILABLE', message: "Couldn't check account status. Try again." });
            }
            if (activeBan) {
                return res.status(403).json({
                    code: 'ORG_BANNED',
                    message: 'You are banned from this organization.',
                    ban: {
                        banId: activeBan.id,
                        reason: activeBan.reason,
                        expiresAt: activeBan.expiresAt,
                        bannedAt: activeBan.bannedAt,
                    },
                });
            }
        }

        // The caller's live office grants on top of their role's, resolved ONCE per read (the org's switch read
        // uncached; a failed read is role grants only). Every gate below and the caller's own row read this answer.
        currentUser = await actingRead;

        // One function, in the same order, and the bot's reads ask it too.
        const subsetRefused = await assertSubsetReadable(ctx, currentUser, subset);
        if (subsetRefused) return res.status(subsetRefused.status).json(subsetRefused.body);

        // A by-id detail subset's id has its column's shape, or the read never starts (DETAIL_SUBSET_ID).
        const detailShape = subset !== undefined && Object.prototype.hasOwnProperty.call(DETAIL_SUBSET_ID, subset) ? DETAIL_SUBSET_ID[subset] : undefined;
        if (detailShape) {
            const problem = detailIdProblem(detailShape, queryParam(req, 'id'));
            if (problem) return res.status(400).json({ message: problem });
        }

        let state;
        // `main` starts the wiki home's page check with its settings; every other answer that carries the home checks it below.
        let wikiHomeRead: ReturnType<typeof checkWikiHomeBeside> | undefined;
        // The verdict `main` and the default bundle skipped their reads by, which the projection below judges by too.
        let stateSkips: ReturnType<typeof bundleSkipsFor> | undefined;
        switch (subset) {
            case 'main': {
                // Fetch the settings blob alongside main so a 'main' refresh carries the config keys (radioConfig,
                // discordConfig, governmentsConfig flags, …). The realtime layer re-pulls 'main' on reconnect (e.g. after a
                // deploy) and on settings_update; getMainState alone omits these, which left radioConfig stuck at its client
                // default ("not configured") until a full reload. Parallel fetch; shared code below decorates discordConfig.
                // The platform notices ride THIS read as well as the boot bundle — `main` is the settings read every member
                // actually makes (on reconnect and on settings_update); the admin-gated `settings` subset is not. A tab that
                // stays open re-reads them through `platform_notices` when the heartbeat's notices stamp moves. The duty board
                // rides `main` too, so the header's own control and the client chip paint from the same fetch the roster does
                // (and repaint on reconnect); `part=config` is the part a settings or module-switch save moves
                // (settings_update, features_update); the same answer without the roster and the reference lists (lib/db.ts
                // getMainConfigState). It is `main` through every gate above and every projection below; only its reader is
                // lighter. Any other part is refused.
                const part = mainPartOf(req);
                if (part === MAIN_PART_REFUSED) return res.status(400).json({ message: 'Invalid part' });
                const mainStripCtxP = stripContextFor(oid);
                const shared = settingsAndDuty(oid, currentUser, mainStripCtxP);
                wikiHomeRead = startRead(() => checkWikiHomeBeside(oid, currentUser, ctx, shared.settings));
                // A viewer the projection takes the roster from (a Client, a member with no staff permission) is read none. The
                // config part reads no roster at all; its verdict still hands the projection its Client answer.
                stateSkips = bundleSkipsFor(oid, currentUser);
                const [mainState, settings, platformNotices, duty] = await Promise.all([
                    part === 'config' ? db.getMainConfigState(oid, shared) : db.getMainState(oid, shared, stateSkips, currentUser),
                    shared.settings,
                    tenantNoticesFor(oid, currentUser),
                    shared.duty,
                ]);
                // The roster's per-member strip (stripSensitiveUserFieldsBulk against this requester) is the shared tail's
                // below, which every answer carrying `users` passes; and absent when they could not be read (`[]` would
                // clear an incident an open tab is showing). buildVersion last as well; the build this server IS (see
                // handleConfig); a settings row named buildVersion can never impersonate it. duty after the settings
                // spread for the same reason; the board is a computed reading, never a stored blob. usersMeta the same,
                // and only WITH the roster; a failed roster read omits `users` and its meta (lib/db.ts getMainState), and
                // a settings row named either must not stand in for them.
                const { usersMeta, ...mainRest } = mainState as typeof mainState & { usersMeta?: unknown; users?: unknown };
                const mainBody: Record<string, unknown> = { ...mainRest, ...memberSettingsOf(settings), duty, buildVersion: APP_VERSION };
                placeTenantNotices(mainBody, platformNotices);
                delete mainBody.usersMeta;
                // `maintenance` is the boot's answer alone (the 503 gate stops a non-bypass
                // caller's `main` outright); a settings row of that name never rides here.
                delete mainBody.maintenance;
                if (Array.isArray(mainRest.users)) {
                    mainBody.users = mainRest.users;
                    if (usersMeta) mainBody.usersMeta = usersMeta;
                } else {
                    delete mainBody.users;
                }
                // The config part says nothing about the roster (never `rosterUnread`, which tells a tab its roster is not current).
                if (part === 'config') delete mainBody.rosterUnread;
                state = mainBody;
                break;
            }
            // Row-scoped server-side: a viewer with no dispatch-board perm gets only their
            // own requests + any they respond to (lib/db.ts REQUEST_BOARD_PERMS). The
            // reader's whole shape rides through as-is — `{ requests, counts, _meta }`:
            // the tab counts are head counts under the SAME viewer scope as the rows and
            // `_meta` says whether the 200-row window saturated, so a Client's counts are
            // their own and the queue's badges stay honest past the cap.
            case 'requests': state = await db.getRequestsState(oid, currentUser); break;
            // The ALL tab's page past the newest-200 window: one page of requests STRICTLY
            // OLDER than the cursor, under the SAME viewer scope and the SAME projection as
            // `requests`. Not in SUBSET_REQUIRED_PERMISSION on purpose: the reader
            // row-scopes, and a Client may read their own; not feature-gated, like
            // `requests`.
            //
            // The cursor is the last row the viewer has — `before` is its `created_at`
            // exactly as the server stated it and `before_id` its id — and both are
            // interpolated into a PostgREST filter, so both are shape-checked HERE, before
            // any db call, and refused with a 400 (the reader asserts the same shapes and
            // throws, which would otherwise surface as a 500). `before` is additionally
            // Date-GATED — a shape-valid but calendar-impossible `2026-13-45` or `+99:99`
            // would otherwise reach Postgres and come back as a 500 'Database Error' —
            // but deliberately NOT canonicalised through Date the way the feed's `since`
            // is: `Date.parse` is a rejection test only, and the value travels VERBATIM,
            // because a Date round-trip drops the microseconds PostgREST emits and would
            // skip a row that ties at the boundary. `limit` is clamped by the reader
            // ([1, REQUEST_PAGE_MAX]; a non-number is the page size).
            case 'requests_page': {
                const before = queryParam(req, 'before');
                const beforeId = queryParam(req, 'before_id');
                if (!before || !CURSOR_TIMESTAMP_RE.test(before) || Number.isNaN(Date.parse(before))
                    || !beforeId || !ENTITY_ID.request.re.test(beforeId)) {
                    return res.status(400).json({ message: 'Invalid cursor' });
                }
                state = await db.getRequestsPage(oid, currentUser, { before, beforeId }, Number(queryParam(req, 'limit')));
                break;
            }
            // `academy_my` and `academy` are retired: RETIRED_SUBSETS answers them in words before any gate.
            case 'user_detail': {
                const userId = queryParam(req, 'id');
                if (!userId) return res.status(400).json({ message: "Missing id parameter" });
                const parsedUserId = parseInt(userId, 10);
                if (!Number.isFinite(parsedUserId)) return res.status(400).json({ message: "Invalid id parameter" });
                // CLIENT-TIER GATE. This subset appears in NONE of the three gate maps,
                // so it was readable by any authenticated org member — a client could
                // walk ?id=1..N and reassemble the roster one row at a time. That also
                // defeats a bundle-only fix: DataContext's realtime roster patcher
                // re-hydrates through exactly this route, so leaving it open would let
                // the projected-away roster stream back in row by row.
                //
                // Self is always allowed: SessionContext hydrates the caller's own
                // record here, and a bare roster-permission gate would break login for
                // every Client. Staff pass on any staff view perm (NOT a role test).
                //
                // A caller on the system Client ROLE reads nobody else's record, whatever their
                // role holds — the permission test alone let a Client role with a drifted staff
                // grant walk the roster. Refused before the lookup is awaited, so an id cannot be
                // probed for existence.
                if (parsedUserId !== currentUser.id
                    && (!hasAnyStaffViewPerm(currentUser?.permissions) || await callerIsClient(oid, currentUser))) {
                    log.warn('user_detail denied to non-staff caller', { userId: currentUser.id, targetUserId: parsedUserId });
                    return res.status(403).json({ message: 'You do not have permission to view this member.' });
                }
                // Org-scope at the query (getUserById now filters by org) so a
                // cross-org id is never read, not just post-filtered.
                //
                // includeDeleted:false — this is the confirming read behind a realtime
                // `user_update {deleted:true}` hint, so a SOFT-deleted member must read
                // as absent (404) or the client re-inserts the ghost it was told to
                // drop. Every other getUserById caller keeps the default (auth/session
                // paths must still resolve a removed member for the ban/appeal flow).
                //
                // The row was started beside the gates (startSubjectBeside) and is first awaited here, past all of them.
                // The away line is read only for a member found: a 404 (the confirming read every staff tab sends when a
                // member is removed) sends no statement it did not send before (the log meter).
                const userDetail = await (subjectBeside?.subset === 'user_detail' && subjectBeside.id === parsedUserId
                    ? subjectBeside.read.finish()
                    : db.getUserById(parsedUserId, oid, false));
                if (!userDetail) {
                    return res.status(404).json({ message: "User not found" });
                }
                // The roster patch reads this row, so it carries the roster's away line (the last day of the spell
                // running today; roster-safe). A failed read leaves it off and says so in the log.
                try {
                    const awayUntil = await db.awayUntilOf(oid, parsedUserId);
                    if (awayUntil) (userDetail as { awayUntil?: string | null }).awayUntil = awayUntil;
                } catch (err) {
                    log.warn('user_detail: the away line could not be read', { targetUserId: parsedUserId, err });
                }
                // Permission-gate sensitive heavy fields. Self always sees
                // their own personnelNotes / conductRecord / limitingMarkers
                // (consumed by personal "My X" tabs). adminNotes is admin-only.
                const filtered = stripSensitiveUserFields(userDetail as any, requesterFromUser(currentUser), await stripContextFor(oid));
                // Each note the strip left, as this reader's projection.
                await projectStaffNotesForReader(oid, currentUser, [filtered]);
                return res.status(200).json(filtered);
            }
            case 'personnel_record': {
                // The member record (lib/db/memberRecord.ts). A Client never reaches here: SUBSET_DENIED_TO_CLIENTS refused them above, by the Client ROLE ID, even for
                // their own id. The id is shape-checked before any read; another member's record needs a staff view permission (the user_detail gate) and is refused
                // before the lookup is awaited (its statement rode beside the gates and is dropped unread). The reader answers null for a missing, cross-org, departed or
                // Client subject: ONE 404, so "not yours" and "not there" read the same.
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) {
                    return res.status(400).json({ message: 'Invalid id parameter' });
                }
                const targetId = Number(rawId);
                if (targetId !== currentUser.id && !hasAnyStaffViewPerm(currentUser?.permissions)) {
                    log.warn('personnel_record denied to non-staff caller', { userId: currentUser.id, targetUserId: targetId });
                    return res.status(403).json({ message: 'You do not have permission to view this member.' });
                }
                // The subject read started beside the gates, which the reader awaits once it has admitted the viewer.
                const subject = subjectBeside?.subset === 'personnel_record' && subjectBeside.id === targetId ? subjectBeside.read.finish : undefined;
                const record = await db.getPersonnelRecord(oid, targetId, currentUser, { ...(await stripContextFor(oid)), subject });
                if (!record) return res.status(404).json({ message: 'Member not found' });
                return res.status(200).json(record);
            }
            case 'personnel_history_page': {
                // One page of a member's older operations or requests, strictly older than the cursor,
                // under the record's OWN gates (lib/db/memberRecord.ts getPersonnelHistoryPage); the
                // same access resolution and the same 404 as `personnel_record` above, then the
                // section's gate. A Client never reaches here (SUBSET_DENIED_TO_CLIENTS). Every value
                // reaches a PostgREST filter, so the id, the section and the cursor are shape-checked
                // before the staff gate and before any read (recordCursorProblem is the ONE cursor
                // check; the reader repeats it and throws). `before` travels verbatim. No `limit`
                // param: a page is RECORD_ROWS_CAP.
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) {
                    return res.status(400).json({ message: 'Invalid id parameter' });
                }
                const section = queryParam(req, 'section');
                const before = queryParam(req, 'before');
                const beforeId = queryParam(req, 'before_id');
                if (!isRecordHistorySection(section) || before === undefined || beforeId === undefined
                    || recordCursorProblem(section, before, beforeId) !== null) {
                    return res.status(400).json({ message: 'Invalid cursor' });
                }
                const targetId = Number(rawId);
                if (targetId !== currentUser.id && !hasAnyStaffViewPerm(currentUser?.permissions)) {
                    log.warn('personnel_history_page denied to non-staff caller', { userId: currentUser.id, targetUserId: targetId });
                    return res.status(403).json({ message: 'You do not have permission to view this member.' });
                }
                const out = await db.getPersonnelHistoryPage(oid, targetId, currentUser, section, { before, beforeId }, await stripContextFor(oid));
                if (out.kind === 'not_found') return res.status(404).json({ message: 'Member not found' });
                if (out.kind === 'withheld') {
                    log.warn('personnel_history_page section withheld', { userId: currentUser.id, targetUserId: targetId, section });
                    return res.status(403).json({ message: 'You do not have permission to view this.' });
                }
                return res.status(200).json(out.page);
            }
            case 'unit_page': {
                // The member-facing unit page (lib/db/unitPage.ts getUnitPage). user:view:roster above (the feed
                // actions' gate) and Client-refused by ROLE ID (SUBSET_DENIED_TO_CLIENTS). The reader resolves the
                // viewer's standing with the unit by the feed's own rule: a restricted unit is a count to an outsider.
                // A missing or cross-org unit is ONE 404. The id is shape-checked before any read.
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) {
                    return res.status(400).json({ message: 'Invalid id parameter' });
                }
                const page = await db.getUnitPage(oid, Number(rawId), currentUser, await stripContextFor(oid));
                if (!page) return res.status(404).json({ message: 'Unit not found' });
                return res.status(200).json(page);
            }
            case 'notifications': {
                // Self-scoped: server-derived userId (currentUser.id, already confirmed same-org above). NOT
                // permission-gated (absent from SUBSET_REQUIRED_PERMISSION) and never client-supplied — a member reads
                // ONLY their own inbox, scoped by org AND user in the db layer. The badge counts ONE thing — owed work,
                // not unread — so the subset carries openActionCount as a third number from the same self scope
                // (kind='action' AND resolved_at IS NULL). The page is the newest 50 rows of ANY kind and a staff inbox
                // crosses that in days, so an open action older than the page was counted on the badge and shown nowhere —
                // the OLDEST owed work vanished first. Every open action (oldest first, capped) is fetched alongside the
                // page and merged AHEAD of it, the page deduped by id, so Needs you is whole and the three subset keys are
                // unchanged. Pass 7: the open actions and their count are ONE statement (getOpenActionsCounted, the list's
                // own exact count; its failure rules are the pair's it replaced).
                const [{ rows: openActions, count: openActionCount }, page, unreadCount] = await Promise.all([
                    db.getOpenActionsCounted(oid, currentUser.id),
                    db.getUserNotifications(oid, currentUser.id, { limit: 50 }),
                    db.getUnreadCount(oid, currentUser.id),
                ]);
                const openIds = new Set(openActions.map((r) => r.id));
                const notifications = [...openActions, ...page.filter((r) => !openIds.has(r.id))];
                return res.status(200).json({ notifications, unreadCount, openActionCount });
            }
            case 'notification_settings': {
                // The member's own notification settings. Self only, like `notifications`: the member is the
                // server-resolved currentUser (same-org confirmed above), never a query value. Any member, a Client too (a
                // member's own record): NOT in SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE or
                // SUBSET_DENIED_TO_CLIENTS. A part that could not be read is ABSENT from the answer, never a default.
                const settings = await readOwnSettings(oid, currentUser);
                return res.status(200).json(settings);
            }
            case 'release_notices': {
                // The viewer's release briefing for THIS build's release line, read lazily (Help
                // re-reads it after the ack; the boot bundle only carries it unseen). Self-scoped
                // like `notifications`: the viewer is the server-resolved currentUser (same-org
                // confirmed above), never anything on the query string. 200 for EVERY authed member,
                // Clients included (`notices: []` — the reader refuses them by the system Client
                // ROLE ID itself): NOT in SUBSET_REQUIRED_PERMISSION (each row carries its own
                // audience permission, evaluated in the reader), NOT in SUBSET_REQUIRED_FEATURE (a
                // notice about an off module is dropped per row), NOT in SUBSET_DENIED_TO_CLIENTS (a
                // 403 here would be the `duty` subset's unhandled rejection, and that list's
                // namespace rule would demand a phantom `release:`). `?version=` (optional) names
                // another release LINE — Help re-reading a past release after the next one shipped.
                // Absent ⇒ this build's line. Present, it must be a release line or it is a 400
                // before any read (the `requests_page` cursor precedent); the reader applies the
                // same per-viewer filters to any line.
                const requestedVersion = queryParam(req, 'version');
                if (requestedVersion !== undefined && !RELEASE_LINE_RE.test(requestedVersion)) {
                    return res.status(400).json({ message: 'Invalid version' });
                }
                const briefing = await db.getReleaseBriefing(oid, currentUser, requestedVersion ?? RELEASE_KEY);
                return res.status(200).json(briefing);
            }
            case 'platform_notices': {
                // The viewer's platform notices and the changelog's resolved incidents (types.ts
                // PlatformNoticesSubset), re-read when the heartbeat's notices stamp moves. The
                // release_notices precedent: 200 for EVERY authed member, Clients included — the audience is
                // chosen HERE on the system Client ROLE ID (isClientCaller), and a Client reads the
                // `clients` set. NOT in SUBSET_REQUIRED_PERMISSION (platform text, not org data: every
                // member is its audience), NOT in SUBSET_REQUIRED_FEATURE (no module owns it), NOT in
                // SUBSET_DENIED_TO_CLIENTS (a Client is an audience of its own). Self-shaped: nothing on the
                // query string is read. STRICT: a failed read is an error (the tab keeps what it has), never
                // an empty slot that says nothing is wrong.
                const audience = await tenantNoticeAudienceOf(oid, currentUser);
                const noticesBody: PlatformNoticesSubset = await db.getPlatformNoticesSubset(oid, audience);
                return res.status(200).json(noticesBody);
            }
            case 'capability_status': {
                // What still works, in capabilities. Any member, so NOT in SUBSET_REQUIRED_PERMISSION, and no module owns it; refused
                // to a Client above by the system Client ROLE ID (SUBSET_DENIED_TO_CLIENTS). Self-shaped: nothing on the query string
                // is read. One answer per org per 30 s (lib/db/capabilityStatus.ts); the unreachable count only to a sender and the
                // part names only to admin:access, projected there for this viewer.
                return res.status(200).json(await readCapabilityStatus(oid, currentUser));
            }
            case 'request_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                // Same row scope as the 'requests' list — a non-board viewer can only
                // fetch their own request by id (read-parity; returns null otherwise).
                state = await db.getRequestDetail(oid, id, currentUser);
                return res.status(200).json(state);
            }
            case 'operation_detail': {
                // Realtime targeted hydration: a single list-shaped operation by id.
                // getOperationById enforces the SAME visibility as getOperations
                // (own-org OR allied joint op, + clearance/owner/manage filter), so
                // a permitted-but-uncleared caller gets null (→ client removes it).
                // An operation the caller's org is invited to and has not accepted is
                // the list's invite card (to its operations:manage holders), null to
                // anyone else — getOperationInviteById, the list's own invite read.
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                state = (await db.getOperationById(id, currentUser)) ?? (await db.getOperationInviteById(id, currentUser));
                return res.status(200).json(state);
            }
            case 'events': {
                // v16 Events EA: the tab (filter=upcoming|past|cancelled, after=<cursor>) or the calendar's month=YYYY-MM,
                // through lib/db/events.ts's read rule in SQL; "From allies" beside the first upcoming page. Strict: a failed
                // read is an error, never []. operations:view, the Operations switch and the Client ROLE ID gated above.
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                try {
                    return res.status(200).json(await db.listEvents(oid, currentUser, {
                        filter: queryParam(req, 'filter'), after: queryParam(req, 'after'), month: queryParam(req, 'month'),
                    }));
                } catch (err) {
                    if (err instanceof RenderableDenial) return res.status(err.httpStatus).json({ message: err.message });
                    throw err;
                }
            }
            case 'event_detail': {
                // v16 Events EA: one event by id (`id`), the same read rule; a miss, another org's or a unit's event the
                // viewer is not under is the ONE 404. `after` pages the names going (a member id).
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                const rawAfter = queryParam(req, 'after');
                if (rawAfter && !/^[1-9]\d{0,15}$/.test(rawAfter)) return res.status(400).json({ message: 'Invalid after parameter' });
                const detail = await db.readEventDetail(oid, currentUser, queryParam(req, 'id'), rawAfter ? Number(rawAfter) : undefined);
                if (!detail) return res.status(404).json({ message: db.EVENT_WORDS.notFound });
                return res.status(200).json(detail);
            }
            case 'warehouse_catalog_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedId = parseInt(id, 10);
                if (!Number.isFinite(parsedId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getWarehouseCatalogItem(oid, parsedId);
                return res.status(200).json(state);
            }
            case 'warehouse_stock_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedId = parseInt(id, 10);
                if (!Number.isFinite(parsedId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getWarehouseStockRow(oid, parsedId);
                return res.status(200).json(state);
            }
            case 'warehouse_requests_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                state = await db.getWithdrawalRequest(oid, id, currentUser);
                return res.status(200).json(state);
            }
            case 'finance_account_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedAccountId = parseInt(id, 10);
                if (!Number.isFinite(parsedAccountId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getTreasuryAccount(oid, parsedAccountId);
                return res.status(200).json(state);
            }
            case 'finance_ledger_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                // The row as THIS viewer may see it, the same pass as the list. A withheld row comes
                // back withheld, never as null (null tells the patcher it was deleted).
                state = await redactLedgerEntryForViewer(oid, await db.getLedgerEntry(oid, id), currentUser);
                return res.status(200).json(state);
            }
            // The reads behind the treasury screens. Each value reaching a filter is shaped first (a 400); the refusals that
            // would otherwise make a page's size an oracle come BEFORE any read (another member's entries outside the desk:
            // 403 in words, one audit; an operation the reader may not see, or an account that is not the org's: ONE 404).
            // Every ledger row in them has passed the per-viewer redaction.
            case 'finance_ledger': {
                const parsed = parseLedgerQuery(req.query as Record<string, unknown>);
                // The search's refusal is said in words (past 80 characters, a control character); the rest name the parameter.
                if ('problem' in parsed) return res.status(400).json({ message: parsed.message ?? `Invalid ${parsed.problem} parameter` });
                // A search is about ten reads of an unsearched page: bounded per member (lib/authRateLimit.ts ledgerSearchLimiter).
                if (parsed.filter.q !== undefined) {
                    const gate = ledgerSearchLimiter.check(`${oid}:${currentUser.id}`);
                    if (!gate.ok) {
                        securityAudit({ event: 'ratelimit.ledger_search.exceeded', outcome: 'rate_limited', organizationId: oid, actorUserId: currentUser.id, subset, retryAfter: gate.retryAfter });
                        res.setHeader('Retry-After', String(gate.retryAfter));
                        return res.status(429).json({ code: 'LEDGER_SEARCH_RATE_LIMITED', message: LEDGER_SEARCH_RATE_LIMITED, retryAfter: gate.retryAfter });
                    }
                }
                const out = await getLedgerPage(oid, currentUser, parsed.filter);
                if (out.kind === 'refused') {
                    securityAudit({
                        event: 'authz.self_scope.denied', outcome: 'denied', organizationId: oid, actorUserId: currentUser.id,
                        subset, targetUserId: typeof parsed.filter.who === 'number' ? parsed.filter.who : null,
                    });
                    return res.status(403).json({ code: out.code, message: LEDGER_FILTER_OWN_ONLY_WORDS });
                }
                if (out.kind === 'not_found') return res.status(404).json({ message: 'Not found' });
                if (out.kind === 'stale') return res.status(409).json({ code: 'STALE_CURSOR', message: 'The ledger changed while you read it. Load it again.' });
                return res.status(200).json(out.page);
            }
            case 'finance_position': {
                return res.status(200).json(await getFinancePosition(oid, currentUser));
            }
            case 'finance_my': {
                // The caller's OWN money: the subject is the session, never the request (no id is read).
                const cursor = parseMoneyCursor(req.query as Record<string, unknown>);
                if ('problem' in cursor) return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await getMyMoney(oid, currentUser, cursor.cursor));
            }
            case 'finance_member': {
                // The desk (finance:approve, above) reading another member's money. Missing, foreign, departed and Client
                // subjects are ONE 404 (getMemberMoney answers null for each).
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const cursor = parseMoneyCursor(req.query as Record<string, unknown>);
                if ('problem' in cursor) return res.status(400).json({ message: 'Invalid cursor' });
                const money = await getMemberMoney(oid, currentUser, Number(rawId), cursor.cursor);
                if (!money) return res.status(404).json({ message: 'Member not found' });
                return res.status(200).json(money);
            }
            case 'finance_desk_member': {
                // The filter is in SQL (lib/db/financePosition.ts). Someone not of this org is ONE 404.
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const desk = await getDeskForMember(oid, currentUser, Number(rawId));
                if (!desk) return res.status(404).json({ message: 'Member not found' });
                return res.status(200).json(desk);
            }
            case 'finance_treasurers': {
                return res.status(200).json(await getFinanceTreasurers(oid));
            }
            case 'finance_books': {
                return res.status(200).json(await getFinanceBooks(oid, currentUser));
            }
            // One statement by id in the org: ONE 404.
            case 'finance_checks': {
                return res.status(200).json(await getFinanceChecks(oid));
            }
            case 'finance_statement_detail': {
                const id = queryParam(req, 'id');
                if (!id || !ACADEMY_UUID_RE.test(id)) return res.status(400).json({ message: 'Invalid id parameter' });
                const statement = await getStatement(oid, id.toLowerCase());
                if (!statement) return res.status(404).json({ message: 'Not found' });
                return res.status(200).json(statement);
            }
            // The booked entries behind one alt's figure, as the statement sheet opens.
            case 'finance_alt_entries': {
                const handle = queryParam(req, 'handle');
                if (!isValidRsiHandle(handle)) return res.status(400).json({ message: 'Invalid handle parameter' });
                const count = await getAltEntryCount(oid, handle.trim());
                if (!count) return res.status(404).json({ message: 'Not found' });
                return res.status(200).json(count);
            }
            case 'qm_catalog_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedId = parseInt(id, 10);
                if (!Number.isFinite(parsedId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getQmCatalogItem(oid, parsedId);
                return res.status(200).json(state);
            }
            case 'qm_location_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedId = parseInt(id, 10);
                if (!Number.isFinite(parsedId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getQmLocation(oid, parsedId);
                return res.status(200).json(state);
            }
            case 'qm_issuance_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedId = parseInt(id, 10);
                if (!Number.isFinite(parsedId)) return res.status(400).json({ message: "Invalid id parameter" });
                // An operation the viewer may not see is withheld from the kit (lib/db/kitOps.ts).
                state = await withholdKitOp(oid, currentUser, await db.getQmIssuance(oid, parsedId));
                return res.status(200).json(state);
            }
            case 'hr_job_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                // Whole for an hr:manager holder; an Open vacancy's narrow row, or null, for anyone else.
                state = await db.getJobPostingDetail(oid, id, currentUser);
                return res.status(200).json(state);
            }
            case 'hr_transfer_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                state = await db.getTransferRequestDetail(oid, id, currentUser);
                return res.status(200).json(state);
            }
            case 'hr_template_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedTemplateId = parseInt(id, 10);
                if (!Number.isFinite(parsedTemplateId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getInterviewTemplateDetail(oid, parsedTemplateId);
                return res.status(200).json(state);
            }
            case 'hr_position_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedPositionId = parseInt(id, 10);
                if (!Number.isFinite(parsedPositionId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getPersonnelPositionDetail(oid, parsedPositionId);
                return res.status(200).json(state);
            }
            case 'user_ship_detail': {
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedShipId = parseInt(id, 10);
                if (!Number.isFinite(parsedShipId)) return res.status(400).json({ message: "Invalid id parameter" });
                // Projected for this viewer (a hull they may not see reads null — the client drops it).
                state = await db.getUserShipById(oid, parsedShipId, currentUser);
                return res.status(200).json(state);
            }
            case 'fleet_group_detail': {
                // Returns the group WITH its assignedShips hydration (junction
                // query) — assign/unassign/reorder-ships events patch by groupId.
                const id = queryParam(req, 'id');
                if (!id) return res.status(400).json({ message: "Missing id parameter" });
                if (!oid) return res.status(200).json(null);
                const parsedGroupId = parseInt(id, 10);
                if (!Number.isFinite(parsedGroupId)) return res.status(400).json({ message: "Invalid id parameter" });
                state = await db.getFleetGroupById(oid, parsedGroupId, currentUser);
                return res.status(200).json(state);
            }
            // ── The fleet register (all Client-denied, all behind the Fleet switch, every block ok | unavailable) ──
            case 'fleet_hangar': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await db.readHangar(oid, currentUser));
            }
            case 'fleet_register': {
                if (!oid) return res.status(200).json(null);
                // `unit=<id>` narrows the list to that unit's members' hulls (the unit page's "See all in Fleet"). The id is
                // shape-checked before any read; who is in a unit is the roster's to tell (the unit page's own gate), and the
                // reader asserts the unit in this org (ONE 404) and refuses an outsider of a restricted unit.
                const rawUnit = queryParam(req, 'unit');
                if (rawUnit === undefined) return res.status(200).json(await db.readRegister(oid, currentUser));
                if (!PERSONNEL_RECORD_ID_RE.test(rawUnit)) return res.status(400).json({ message: 'Invalid unit parameter' });
                if (!permissionSatisfied(currentUser?.permissions ?? [], 'user:view:roster')) return res.status(403).json({ message: 'Insufficient permissions' });
                const scoped = await db.readUnitRegister(oid, currentUser, Number(rawUnit));
                if (scoped.kind === 'gone') return res.status(404).json({ message: 'Unit not found' });
                if (scoped.kind === 'restricted') return res.status(403).json({ message: 'This unit is restricted to its members.' });
                return res.status(200).json(scoped.view);
            }
            case 'fleet_hull': {
                // The hull's owner or a fleet viewer; ONE 404 for missing, another org's, private-not-yours and
                // archived-not-yours (the reader answers null for each). The id and the history cursor are shape-checked
                // before any read.
                if (!oid) return res.status(200).json(null);
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const perms = currentUser?.permissions ?? [];
                if (!permissionSatisfied(perms, 'fleet:manage_own') && !permissionSatisfied(perms, 'fleet:view')) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                const rawBefore = queryParam(req, 'before');
                const rawBeforeId = queryParam(req, 'beforeId');
                const cursor = rawBefore || rawBeforeId ? hullHistoryCursorOf(rawBefore, rawBeforeId) : null;
                if ((rawBefore || rawBeforeId) && !cursor) return res.status(400).json({ message: 'Invalid cursor' });
                const record = await db.readHullRecord(oid, currentUser, Number(rawId), cursor);
                if (!record) return res.status(404).json({ message: 'Ship not found' });
                return res.status(200).json(record);
            }
            case 'fleet_groups': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await db.readGroups(oid, currentUser));
            }
            case 'fleet_berths': {
                if (!oid) return res.status(200).json(null);
                const berthPerms = currentUser?.permissions ?? [];
                if (!permissionSatisfied(berthPerms, 'fleet:manage_own') && !permissionSatisfied(berthPerms, 'fleet:view')) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                return res.status(200).json(await db.readBerths(oid));
            }
            case 'fleet_catalog': {
                return res.status(200).json(await db.readCatalog());
            }
            case 'fleet_readiness': {
                if (!oid) return res.status(200).json(null);
                const window = readinessWindow(queryParam(req, 'from'), queryParam(req, 'hours'), Date.now());
                if (!window) return res.status(400).json({ message: 'Invalid window' });
                // `op=` ties the window to an operation (test 4); absent, crew is not assessed.
                const opRaw = queryParam(req, 'op');
                if (opRaw !== undefined && opRaw !== '' && !isOperationIdParam(opRaw)) return res.status(400).json({ message: 'Invalid operation' });
                return res.status(200).json(await db.readReadiness(oid, currentUser, window, Date.now(), isOperationIdParam(opRaw) ? opRaw : null));
            }
            case 'fleet_calendar': {
                if (!oid) return res.status(200).json(null);
                const days = queryParam(req, 'days');
                if (days !== undefined && days !== String(db.CALENDAR_DAYS)) return res.status(400).json({ message: 'Invalid days parameter' });
                const window = db.calendarWindow(queryParam(req, 'from'), Date.now());
                if (!window) return res.status(400).json({ message: 'Invalid window' });
                return res.status(200).json(await db.readCalendar(oid, currentUser, window));
            }
            case 'fleet_maintenance': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await db.readMaintenance(oid, currentUser));
            }
            case 'fleet_loans': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await readLoans(oid, currentUser));
            }
            case 'fleet_repairs': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await readRepairs(oid, currentUser));
            }
            case 'fleet_diagrams': {
                if (!oid) return res.status(200).json(null);
                const rawCursor = queryParam(req, 'cursor');
                const cursor = rawCursor ? diagramCursorOf(rawCursor) : null;
                if (rawCursor && !cursor) return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await readDiagramLibrary(oid, currentUser, cursor));
            }
            case 'fleet_diagram': {
                // ONE 404 for missing, archived and another org's (the reader answers null for each).
                if (!oid) return res.status(200).json(null);
                const rawDiagramId = queryParam(req, 'id');
                if (!rawDiagramId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawDiagramId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const diagram = await readDiagram(oid, currentUser, rawDiagramId);
                if (!diagram) return res.status(404).json({ message: 'Diagram not found' });
                return res.status(200).json(diagram);
            }
            case 'fleet_diagram_reading': {
                // The same ONE 404 as fleet_diagram (the reading is that read, re-laid).
                if (!oid) return res.status(200).json(null);
                const rawReadingId = queryParam(req, 'id');
                const readingAs = queryParam(req, 'as');
                if (!rawReadingId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawReadingId)) return res.status(400).json({ message: 'Invalid id parameter' });
                if (readingAs !== 'command' && readingAs !== 'berth') return res.status(400).json({ message: 'Invalid as parameter' });
                const reading = await readDiagramReading(oid, currentUser, rawReadingId, readingAs);
                if (!reading) return res.status(404).json({ message: 'Diagram not found' });
                return res.status(200).json(reading);
            }
            case 'fleet_command_diagram': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await readCommandDiagram(oid, currentUser));
            }
            case 'fleet_berth_diagram': {
                if (!oid) return res.status(200).json(null);
                const siteId = siteIdOf(queryParam(req, 'site'));
                if (siteId === null) return res.status(400).json({ message: 'Invalid site parameter' });
                const map = await readBerthDiagram(oid, currentUser, siteId);
                if (!map) return res.status(404).json({ message: 'Berth map not found' });
                return res.status(200).json(map);
            }
            case 'fleet_op_orbat': {
                // Nothing attached and an operation the reader does not read in full are the same 404.
                if (!oid) return res.status(200).json(null);
                const rawOp = queryParam(req, 'op');
                if (!rawOp || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawOp)) return res.status(400).json({ message: 'Invalid op parameter' });
                const orbat = await readOperationOrbat(oid, currentUser, rawOp);
                if (!orbat) return res.status(404).json({ message: 'No ORBAT' });
                return res.status(200).json(orbat);
            }
            case 'announcements': state = await db.getAnnouncementsState(oid, currentUser); break;
            case 'discord': state = await db.getDiscordState(oid); break;
            case 'operations': state = await db.getOperationsState(oid, currentUser); break;
            // The centre's Past: one page of Concluded operations, newest close first, the list's own rows
            // (lib/db/opsPast.ts). Read only when the viewer asks for an older page. A cursor that is not one is the one 400.
            case 'operations_past': {
                if (!oid) return res.status(200).json(null);
                if (currentUser?.organizationId !== oid) throw new Error('operations_past: the viewer is not of this org');
                const limit = db.pastPageSizeOf(req.query.limit);
                if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                const rawAfter = req.query.after;
                if (rawAfter !== undefined && typeof rawAfter !== 'string') return res.status(400).json({ message: db.OPS_PAST_CURSOR_WORDS, code: 'OPS_PAST_CURSOR' });
                const page = await db.readPastOperations(currentUser, { limit, after: rawAfter ? rawAfter : null });
                if ('refused' in page) return res.status(400).json({ message: db.OPS_PAST_CURSOR_WORDS, code: 'OPS_PAST_CURSOR' });
                return res.status(200).json(page);
            }
            // The operations whose debrief waits on nominations, each one the reader opens in full (lib/db/opAwards.ts). A failed read is a 500: the block says Unavailable, never 0.
            case 'ops_awards_pending': {
                if (!oid) return res.status(200).json(null);
                // The award permission never opens Operations by itself: the same line as the award actions (awardPhased).
                if (!permissionSatisfied(currentUser?.permissions, 'operations:view')) {
                    log.warn('subset permission denied', { userId: currentUser.id, subset, requiredPerm: 'operations:view' });
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                return res.status(200).json(await db.readAwardsPending(oid, currentUser));
            }
            // The month's Flew cell: the session member's own awards per operation, nobody else's (lib/db/opAwards.ts). A failed read is a 500: the cell says Unavailable, never 0.
            case 'ops_my_commends': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await db.readMyOperationCommends(oid, currentUser));
            }
            case 'external_tools': state = await db.getExternalToolsState(oid, currentUser); break;
            case 'hr': state = await db.getHRState(oid, currentUser); break;
            // MUST pass currentUser — wiki pages are clearance + limiting-marker filtered
            // per-viewer on the SERVER. The tree carries no bodies, no slugs and no people;
            // its meta rides beside it.
            case 'wiki': {
                const tree = await db.getWikiPages(oid, currentUser);
                state = { wikiPages: tree.pages, wikiPagesMeta: tree.meta };
                break;
            }
            // The page as this reader may read it, or ONE 404 (missing, another org's and unreadable alike). The body is
            // projected for the reader and its private media signed for them (behind the gate, never before).
            case 'wiki_page': {
                const raw = queryParam(req, 'id');
                if (!raw || !wikiPageIdOf(raw)) return res.status(400).json({ message: 'Invalid id parameter' });
                const page = await getWikiPageDetail(oid, currentUser, raw);
                if (!page) return res.status(404).json({ message: WIKI_GONE_WORDS });
                return res.status(200).json({ wikiPage: await signWikiPageMedia(oid, page) });
            }
            // The picker's other kinds (pages come from the tree), each through its kind's own gate.
            case 'wiki_link_targets': {
                for (const k of ['q', 'kinds']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const rawKinds = queryParam(req, 'kinds');
                const kinds = rawKinds ? rawKinds.split(',').map((k) => k.trim()) : [...WIKI_PICKER_KINDS];
                if (kinds.length > WIKI_PICKER_KINDS.length || kinds.some((k) => !(WIKI_PICKER_KINDS as readonly string[]).includes(k))) {
                    return res.status(400).json({ message: 'Invalid kinds' });
                }
                const { targets, narrow } = await readWikiLinkTargets(oid, currentUser, queryParam(req, 'q') ?? '', kinds as typeof WIKI_PICKER_KINDS[number][]);
                // The kinds that showed fewer than the most, whatever stopped them (what is shown alone decides it, never the
                // rows the reader may not read): the picker says "Type more of the name to narrow.", never "no more match".
                return res.status(200).json({ wikiLinkTargets: targets, wikiLinkTargetsNarrow: narrow });
            }
            // What a delete would touch (wiki:delete_page above), behind the page's own read gate: ONE 404 and nothing
            // counted for a page this reader may not read.
            case 'wiki_delete_preview': {
                const raw = queryParam(req, 'id');
                if (!raw || !wikiPageIdOf(raw)) return res.status(400).json({ message: 'Invalid id parameter' });
                const preview = await readWikiDeletePreview(oid, currentUser, raw);
                if (!preview) return res.status(404).json({ message: WIKI_GONE_WORDS });
                return res.status(200).json({ wikiDeletePreview: preview });
            }
            // Wanted: red words from the pages this reader may read, most wanted first, keyset-paged (`after`); a failure
            // throws to the client's Unavailable, never an empty list.
            case 'wiki_wanted': {
                for (const k of ['after', 'limit']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const after = decodeWantedCursor(queryParam(req, 'after'));
                if (after === 'bad') return res.status(400).json({ message: 'Invalid after' });
                return res.status(200).json({ wikiWanted: await readWikiWanted(oid, currentUser, after, queryParam(req, 'limit')) });
            }
            // Linked from, past the page's first: the page's read gate first (ONE 404), then the sources this reader may read,
            // keyset-paged (`after`), with the same withheld count.
            case 'wiki_backlinks': {
                for (const k of ['id', 'after', 'limit']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const raw = queryParam(req, 'id');
                if (!raw || !wikiPageIdOf(raw)) return res.status(400).json({ message: 'Invalid id parameter' });
                const after = decodeKeyset(queryParam(req, 'after'));
                if (after === 'bad') return res.status(400).json({ message: 'Invalid after' });
                const backlinks = await readWikiBacklinks(oid, currentUser, raw, after, queryParam(req, 'limit'));
                if (!backlinks) return res.status(404).json({ message: WIKI_GONE_WORDS });
                return res.status(200).json({ wikiBacklinks: backlinks });
            }
            // The home: Start here, Featured, What people use, Needs a person and the writers, each over the pages this
            // reader may read and each failing alone in words (`{ state: 'unavailable' }`).
            case 'wiki_home': {
                return res.status(200).json({ wikiHome: await readWikiHome(oid, currentUser) });
            }
            // A failure throws to the client's Unavailable.
            case 'wiki_search': {
                for (const k of ['q', 'limit']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                return res.status(200).json({ wikiSearch: await searchWikiPages(oid, currentUser, queryParam(req, 'q') ?? '', { limit: queryParam(req, 'limit') }) });
            }
            // The member's own drafts, newest first, no bodies; with `id` (a draft) or `page` (a page's draft) that one with its
            // body projected for them and its media signed (null when it is not one they are shown). A draft of a page they may no
            // longer read is withheld: not listed, not counted, not opened.
            case 'wiki_drafts': {
                for (const k of ['id', 'page']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const id = queryParam(req, 'id');
                const page = queryParam(req, 'page');
                if (id !== undefined && page !== undefined) return res.status(400).json({ message: 'Invalid id parameter' });
                if (page !== undefined && !wikiPageIdOf(page)) return res.status(400).json({ message: 'Invalid page parameter' });
                if (id !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id.trim().toLowerCase())) return res.status(400).json({ message: 'Invalid id parameter' });
                const drafts = await readWikiDrafts(oid, currentUser, { id, pageId: page });
                if (drafts.draft) drafts.draft = { ...drafts.draft, content: await signDocMediaForClient(oid, drafts.draft.content, WIKI_MEDIA) };
                return res.status(200).json({ wikiDrafts: drafts });
            }
            // Who could read a page at this level with these caveats. A writer's tool: wiki:add_page or wiki:edit_page as
            // well as wiki:view. Before a lesson's author makes a page required reading, how many of the course's active
            // enrolments cannot read it. ONE 404 unless the caller may edit the course and read the page.
            case 'wiki_reading_check': {
                for (const k of ['course', 'page']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const course = queryParam(req, 'course');
                const page = queryParam(req, 'page');
                if (!course || !ACADEMY_UUID_RE.test(course)) return res.status(400).json({ message: 'Invalid course' });
                if (!page || !wikiPageIdOf(page)) return res.status(400).json({ message: 'Invalid page' });
                const answer = await readWikiReadingCheck(oid, currentUser, { courseId: course, pageId: page });
                if (answer.kind === 'gone') return res.status(404).json({ message: WIKI_GONE_WORDS });
                return res.status(200).json({ wikiReadingCheck: answer.check });
            }
            case 'wiki_classify_preview': {
                const perms: readonly string[] = currentUser.permissions ?? [];
                if (!permissionSatisfied(perms, 'wiki:add_page') && !permissionSatisfied(perms, 'wiki:edit_page')) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                // The two pages ride as `from` and `to` (`target` is this endpoint's own parameter).
                for (const k of ['level', 'caveats', 'from', 'to']) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const rawLevel = queryParam(req, 'level') ?? '0';
                if (!/^(0|[1-9][0-9]{0,8})$/.test(rawLevel)) return res.status(400).json({ message: 'Invalid level' });
                const rawCaveats = queryParam(req, 'caveats') ?? '';
                const caveatParts = rawCaveats === '' ? [] : rawCaveats.split(',');
                if (caveatParts.length > WIKI_CLASSIFY_CAVEATS_MAX || caveatParts.some((c) => !/^[1-9][0-9]{0,9}$/.test(c) || !Number.isSafeInteger(Number(c)))) {
                    return res.status(400).json({ message: 'Invalid caveats' });
                }
                const source = queryParam(req, 'from');
                const target = queryParam(req, 'to');
                if ((source !== undefined && source !== '' && !wikiPageIdOf(source)) || (target !== undefined && target !== '' && !wikiPageIdOf(target))) {
                    return res.status(400).json({ message: 'Invalid page' });
                }
                const answer = await readWikiClassifyPreview(oid, currentUser, {
                    level: Number(rawLevel), caveatIds: caveatParts.map(Number), sourcePageId: source || null, targetPageId: target || null,
                });
                if (answer.kind === 'gone') return res.status(404).json({ message: WIKI_GONE_WORDS });
                if (answer.kind === 'bad') return res.status(400).json({ message: answer.message });
                return res.status(200).json({ wikiClassifyPreview: answer.preview });
            }
            case 'duty': {
                // The duty board: DataContext re-pulls this on EVERY duty_update
                // broadcast, which every org member receives on the base channel. It MUST
                // answer 200 for any authed member. apiService only special-cases 401, so
                // a 403 here would become an unhandled promise rejection on every duty
                // flip in the org, continuously, for every logged-in Client — and the
                // Client is exactly who needs the reading: `{ mode, onDutyCount }` is the
                // ONE answer to "is anyone going to see my request?", the same reading the
                // header chip and the request-form warning render. So the subset is NOT in
                // SUBSET_REQUIRED_PERMISSION and NOT in SUBSET_DENIED_TO_CLIENTS.
                //
                // The viewer-shaping happens INSIDE getDutyBoard, not here: `shifts` is [] for a
                // viewer without user:toggle_duty, and the `presence` bucket is present only for
                // dispatch-class perms — never a heartbeat timestamp on any wire row. Replacing the
                // branch here with a permission check would reopen the 403-on-every-flip defect above.
                // The Client role id decides who reads the crews (a Client never does, whatever the
                // role holds; a role the read cannot place withholds them from everyone).
                state = await db.getDutyBoard(oid, currentUser, { clientRoleId: (await stripContextFor(oid)).clientRoleId });
                break;
            }
            case 'duty_mode_preview': {
                // The console's mode setting asks what a downgrade would end. Gated on
                // admin:config:branding (SUBSET_REQUIRED_PERMISSION) and Client-refused by ROLE ID
                // (SUBSET_DENIED_TO_CLIENTS); counts only, `{ unavailable: true }` on failure.
                if (!oid) { state = { unavailable: true }; break; }
                state = await db.getDutyModePreview(oid);
                break;
            }
            case 'branding_face': {
                // Gated on admin:config:branding (SUBSET_REQUIRED_PERMISSION) and Client-refused by ROLE ID
                // (SUBSET_DENIED_TO_CLIENTS). Strict: a failed read answers the subset's error, never a confident empty.
                if (!oid) throw new Error('branding_face: organizationId is required');
                state = await db.readBrandingFace(oid);
                break;
            }
            case 'duty_cover': {
                // The watch cover, one week. Client-refused by ROLE ID above (SUBSET_DENIED_TO_CLIENTS). The gate is
                // user:toggle_duty OR the keeper's request:dispatch, checked HERE as the board's and the record's are
                // (SUBSET_REQUIRED_PERMISSION holds one string per subset; `personnel_record` above is the precedent), so
                // the subset is not in that map. Below Watches the reader answers `{ mode }` and nothing else; `{
                // unavailable: true }` on failure, never "no gaps".
                if (!db.mayReadCover(currentUser?.permissions)) {
                    return res.status(403).json({ message: 'You do not have permission to view the cover.' });
                }
                if (!oid) { state = { mode: 'watches', unavailable: true }; break; }
                state = await db.getDutyCover(oid, currentUser, {
                    week: queryParam(req, 'week'),
                    timeZone: queryParam(req, 'tz'),
                    clientRoleId: (await stripContextFor(oid)).clientRoleId,
                });
                break;
            }
            case 'warehouse': {
                if (!oid) { state = { warehouseCatalog: [], warehouseStock: [], warehouseRequests: [] }; break; }
                const [warehouseCatalog, warehouseStock, warehouseRequests] = await Promise.all([
                    db.listWarehouseCatalog(oid),
                    db.listWarehouseStock(oid),
                    db.listWithdrawalRequests(oid, { status: 'open' }, currentUser),
                ]);
                state = { warehouseCatalog, warehouseStock, warehouseRequests };
                break;
            }
            // Single-slice subsets so realtime broadcasts can refresh ONLY the
            // affected slice instead of the whole warehouse bundle (3× egress
            // amplification per mutation otherwise).
            case 'warehouse_catalog': {
                state = oid ? { warehouseCatalog: await db.listWarehouseCatalog(oid) } : { warehouseCatalog: [] };
                break;
            }
            case 'warehouse_stock': {
                state = oid ? { warehouseStock: await db.listWarehouseStock(oid) } : { warehouseStock: [] };
                break;
            }
            case 'warehouse_requests': {
                state = oid ? { warehouseRequests: await db.listWithdrawalRequests(oid, { status: 'open' }, currentUser) } : { warehouseRequests: [] };
                break;
            }
            // ── The Intelligence reads (lib/db/intel/reads/**). Every one Client-denied by the Client ROLE ID and behind the
            // Intelligence switch (above); every query value shape-checked before a read (a 400, never a silent empty);
            // every reader STRICT (a failure throws to the 500 below). The reader is the caller as resolved once
            // (lib/intelReader.ts): their clearance and caveats, intel:manage alone reading every level, the request board
            // (request:dispatch / triage) alone reading CLEAR, TRUSTED and decision records. The lists ride the shared tail
            // (their metas and cursors are LIST_SIDECARS); a record answers itself, or ONE 404. ──
            case 'intel_index':
            case 'intel_subject':
            case 'intel_subject_records':
            case 'intel_record':
            case 'intel_peek':
            case 'intel_advisories':
            case 'intel_advisory_notes':
            case 'intel_bulletins':
            case 'intel_tasks':
            case 'intel_watch_board':
            case 'intel_queue':
            case 'intel_queue_count':
            case 'intel_sources':
            case 'intel_feeds':
            case 'intel_my_questions':
            case 'intel_my_reports':
            case 'intel_bulletin_key':
            case 'intel_subject_associates':
            case 'intel_eyes':
            case 'intel_places': {
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                // Every value is one string or nothing: a repeated or nested parameter is refused, never read as its first.
                for (const k of INTEL_QUERY_KEYS) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const reader = intelReaderOf(currentUser);
                const permissions: readonly string[] = currentUser.permissions ?? [];
                const now = new Date().toISOString();
                const idOf = (): string | null => {
                    const raw = queryParam(req, 'id');
                    return isIntelUuid(raw) ? raw.toLowerCase() : null;
                };
                const pageSize = parseIntelPageSize(req.query.limit);
                if (pageSize === null) return res.status(400).json({ message: 'Invalid limit' });
                // The filer's page (intel:create): only the reader's own waiting records' questions, never anyone else's.
                if (subset === 'intel_my_questions') {
                    const mine = await readMyWaitingQuestions(oid, reader);
                    return res.status(200).json({ intelMyQuestions: mine.questions, intelMyQuestionsCut: mine.cut });
                }
                if (subset === 'intel_bulletin_key') return res.status(200).json({ intelBulletinKey: { ceiling: await readBulletinKeyCeiling(oid) } });
                if (subset === 'intel_index') {
                    const filters = parseIndexFilters((n) => queryParam(req, n), reader.board);
                    if ('problem' in filters) return res.status(400).json({ message: filters.problem });
                    const after = queryParam(req, 'after') ?? null;
                    if (after !== null && after !== '' && decodeIndexCursor(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                    state = await readIntelIndex(oid, reader, { filters, limit: pageSize, after: after || null });
                    break;
                }
                if (subset === 'intel_subject' || subset === 'intel_peek' || subset === 'intel_record' || subset === 'intel_advisory_notes') {
                    const id = idOf();
                    if (!id) return res.status(400).json({ message: 'Invalid id parameter' });
                    if (subset === 'intel_subject') {
                        // The acting member as the Wiki reads them, for Cited by (read only once the subject opens).
                        const file = await readSubjectFile(oid, reader, id, now, currentUser);
                        return file ? res.status(200).json({ intelSubject: file }) : res.status(404).json({ message: INTEL_GONE_WORDS.subject });
                    }
                    if (subset === 'intel_peek') {
                        const peek = await readPeek(oid, reader, id, now);
                        return peek ? res.status(200).json({ intelPeek: peek }) : res.status(404).json({ message: INTEL_GONE_WORDS.subject });
                    }
                    if (subset === 'intel_record') {
                        const record = await readRecord(oid, reader, permissions, id);
                        return record ? res.status(200).json({ intelRecord: record }) : res.status(404).json({ message: INTEL_GONE_WORDS.record });
                    }
                    const notes = await readAdvisoryNotes(oid, reader, id);
                    return notes ? res.status(200).json({ intelAdvisoryNotes: notes }) : res.status(404).json({ message: INTEL_GONE_WORDS.advisory });
                }
                const before = decodeKeyset(queryParam(req, 'before'));
                if (before === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                // The filer's page (intel:create): the reports the reader filed themselves, and what came of each.
                if (subset === 'intel_my_reports') {
                    const p = await readMyReportsPage(oid, reader, { before, limit: pageSize });
                    state = { intelMyReports: p.rows, intelMyReportsMeta: p.meta, intelMyReportsNext: p.next };
                    break;
                }
                if (subset === 'intel_subject_records') {
                    const id = idOf();
                    if (!id) return res.status(400).json({ message: 'Invalid id parameter' });
                    const page = await readSubjectRecordsPageFor(oid, reader, id, { before, limit: pageSize });
                    if (!page) return res.status(404).json({ message: INTEL_GONE_WORDS.subject });
                    state = { intelSubjectRecords: page.rows, intelSubjectRecordsMeta: page.meta, intelSubjectRecordsNext: page.next };
                    break;
                }
                if (subset === 'intel_advisories') {
                    const advisoryState = queryParam(req, 'state') ?? 'open';
                    if (!isIntelAdvisoryState(advisoryState)) return res.status(400).json({ message: 'Invalid state' });
                    const search = parseGovSearch(queryParam(req, 'q'));
                    if ('problem' in search) return res.status(400).json({ message: search.problem });
                    const rawSubject = queryParam(req, 'subject');
                    if (rawSubject !== undefined && rawSubject !== '' && !isIntelUuid(rawSubject)) return res.status(400).json({ message: 'Invalid subject' });
                    const scope = { state: advisoryState, search: search.q, ...(rawSubject ? { subjectId: rawSubject.toLowerCase() } : {}) };
                    const p = await readAdvisoriesPage(oid, reader, { ...scope, before, limit: pageSize });
                    state = { intelAdvisories: p.rows, intelAdvisoriesMeta: p.meta, intelAdvisoriesNext: p.next };
                    // The header's exact count rides the first page only.
                    if (!before) state = { ...state, intelAdvisoriesCount: await readAdvisoriesCount(oid, reader, scope) };
                    break;
                }
                if (subset === 'intel_bulletins') {
                    const bulletinState = queryParam(req, 'state') ?? 'live';
                    if (!isIntelBulletinState(bulletinState)) return res.status(400).json({ message: 'Invalid state' });
                    const p = await readBulletinsPage(oid, reader, { state: bulletinState, before, limit: pageSize, now });
                    state = { intelBulletins: p.rows, intelBulletinsMeta: p.meta, intelBulletinsNext: p.next };
                    break;
                }
                if (subset === 'intel_tasks') {
                    const taskState = queryParam(req, 'state') ?? 'open';
                    if (!isIntelTaskState(taskState)) return res.status(400).json({ message: 'Invalid state' });
                    const p = await readTasksPage(oid, reader, { state: taskState, before, limit: pageSize });
                    state = { intelTasks: p.rows, intelTasksMeta: p.meta, intelTasksNext: p.next };
                    if (taskState === 'open' && !before) state = { ...state, intelTasksCount: await countOpenTasks(oid, reader) };
                    break;
                }
                // By place, every count under the Index's gates (strict; a failed count is the 500, never 0).
                if (subset === 'intel_places') return res.status(200).json({ intelPlaces: await readPlaceCounts(oid, reader, now) });
                // A verifier's open asks for eyes (on subjects they can read), newest first, paged by `before`.
                if (subset === 'intel_eyes') {
                    const eyes = await readOpenEyes(oid, currentUser, before);
                    state = { intelEyes: eyes.rows, intelEyesNext: eyes.next };
                    break;
                }
                // The watch board's later pages (`before`) are the reader's older pins alone: no officer column is read for them.
                if (subset === 'intel_watch_board') return res.status(200).json({ intelWatchBoard: await readWatchBoard(oid, reader, permissions, now, before) });
                // A subject's Associates, under the file's ONE 404; its own keyset (`after`).
                if (subset === 'intel_subject_associates') {
                    const id = idOf();
                    if (!id) return res.status(400).json({ message: 'Invalid id parameter' });
                    const after = queryParam(req, 'after') ?? null;
                    if (decodeAssociatesCursor(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                    const page = await readSubjectAssociates(oid, reader, id, { after: after || null, limit: pageSize, now });
                    if (!page) return res.status(404).json({ message: INTEL_GONE_WORDS.subject });
                    state = { intelAssociates: page.rows, intelAssociatesNext: page.next, intelAssociatesTotal: page.total, intelAssociatesWithheld: page.withheld,
                        intelAssociatesNamed: page.named, intelAssociatesNamedMore: page.namedMore };
                    break;
                }
                if (subset === 'intel_queue') {
                    // The queue pages oldest first: its cursor is the last row it handed out (`after`).
                    const after = decodeKeyset(queryParam(req, 'after'));
                    if (after === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                    const p = await readQueuePage(oid, reader, after);
                    const subjects = await readSubjectRefs(oid, [...new Set(p.rows.map((r) => r.subjectId).filter((v): v is string => typeof v === 'string'))]);
                    state = { intelQueue: p.rows, intelQueueMeta: p.meta, intelQueueNext: p.next, intelQueueSubjects: [...subjects.values()] };
                    break;
                }
                // An exact count, or null ("Not counted") when it could not be read; never 0 for that.
                if (subset === 'intel_queue_count') return res.status(200).json({ intelQueueCount: await readQueueCount(oid, reader) });
                if (subset === 'intel_sources') {
                    const p = await readSources(oid);
                    state = { intelSources: p.rows, intelSourcesMeta: p.meta };
                    break;
                }
                const feeds = await readFeeds(oid);
                state = { intelFeeds: feeds.rows, intelFeedsMeta: feeds.meta };
                break;
            }
            // The console client register and record's word per client: `ids` is one string of up to CLIENT_WORDS_MAX
            // comma-separated user ids (a 400 otherwise); only this org's Client-role members among them are looked at, their
            // handles read on the server. Gated above (intel:view, the switch, Client-denied).
            case 'intel_client_words': {
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                const raw = req.query.ids;
                const parts = typeof raw === 'string' && raw !== '' ? raw.split(',') : null;
                if (!parts || parts.length > CLIENT_WORDS_MAX || !parts.every((p) => /^[1-9]\d{0,9}$/.test(p) && Number.isSafeInteger(Number(p)))) {
                    return res.status(400).json({ message: 'Invalid ids' });
                }
                state = { intelClientWords: await readClientWords(oid, parts.map(Number), currentUser) };
                break;
            }
            case 'fleet': state = oid ? await db.getFleetState(oid, currentUser) : { shipCatalog: [], userShips: [], fleetGroups: [] }; break;
            case 'alliance_partners': {
                // The partners the caller's org may involve (`for=joint_ops|bulletins`). Client-refused by ROLE ID and
                // behind the Alliances switch above; the gate is the reader's, one of `for`'s permissions
                // (operations:create or :manage; intel:create), checked HERE (SUBSET_REQUIRED_PERMISSION holds one string
                // per subset, `duty_cover` the precedent). Strict: a failed read is the handler's error, never [].
                const forWhat = queryParam(req, 'for');
                if (!isPartnersFor(forWhat)) return res.status(400).json({ message: `Choose which partners: ${PARTNERS_FOR.join(', ')}.` });
                if (!PARTNERS_READ_PERMS[forWhat].some((p) => callerHasSubsetPermission(currentUser, ctx, p))) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                state = { alliancePartners: await partnersFor(forWhat) };
                break;
            }
            case 'link_partners':
            case 'link_partner_shares':
            case 'link_partner_talk':
            case 'link_operations':
            case 'link_operation': {
                // The permission, the switch and the Client role are judged above; whose operation it is, the reader's own rule.
                try {
                    state = await readLink(subset, currentUser, (name) => queryParam(req, name));
                } catch (err) {
                    if (err instanceof RenderableDenial) return res.status(err.httpStatus).json({ message: err.message });
                    throw err;
                }
                break;
            }
            // Finances bundle — mirrors the three RPCs FinancesView previously issued per refresh (overview + accounts +
            // ledger limit 200). Plus the desk's own read — every pending entry, oldest first, with its exact count (the
            // desk used to filter the newest 200 ledger rows, which lost any claim older than them). Only a
            // finance:approve holder, who works the desk, gets it; everyone else gets null and the Requests badge keeps
            // its overview fallback. The desk also gets the receivables (awaiting payment), and a treasurer
            // (finance:manage) the operations ready to settle — only those they may open, the op gate run in SQL, and none
            // while Operations is off (a settlement needs it). Everyone else gets null for both: not theirs, never "none".
            // Every ledger row goes through the per-viewer redaction.
            case 'finances': {
                if (!oid) {
                    state = { financesOverview: null, treasuryAccounts: [], treasuryLedger: [], treasuryPending: null, treasuryReceivables: null, treasuryReadyOps: null };
                    break;
                }
                state = await readFinancesBundle(oid, currentUser);
                break;
            }
            // Single-slice overview recompute: ledger/account patches change the
            // derived aggregates (pending counts, totals, 30-day net) that can't
            // be reconstructed client-side from the patched slices alone.
            case 'finances_overview': {
                state = oid ? { financesOverview: await db.getFinancesOverview(oid, currentUser) } : { financesOverview: null };
                break;
            }
            // 16.0.6: the treasurer's operations ready to settle alone (finance:manage, the gate above), the bundle's
            // `treasuryReadyOps` read by the same function. A `finances:ready_update` re-reads this, never the whole bundle.
            case 'finances_ready': {
                state = { treasuryReadyOps: oid ? await readReadyToSettleFor(oid, currentUser) : null };
                break;
            }
            // Quartermaster mount bundle — overview/catalog/locations/lowStock (mirrors the four RPCs
            // QuartermasterView issued on mount). The threshold low-stock card (qmLowStock) is gone; the short
            // list (qmShort) is the stored levels' answer (019 logistics_short). The overview's latest
            // issuances only for qm:manage.
            case 'quartermaster': {
                if (!oid) { state = { qmOverview: null, qmCatalog: [], qmLocations: [], qmShort: null }; break; }
                const [overview, qmCatalog, qmLocations, qmShort] = await Promise.all([
                    db.getQuartermasterOverview(oid, { withRecent: callerHasSubsetPermission(currentUser, ctx, 'qm:manage') }),
                    db.listCatalog(oid),
                    db.listQmLocations(oid),
                    readShortList(oid, 'kit', 12),
                ]);
                const qmOverview = await withholdOverview(oid, currentUser, overview);
                state = { qmOverview, qmCatalog, qmLocations, qmShort };
                break;
            }
            case 'qm_issuances': {
                state = oid ? { qmIssuances: await withholdKitOps(oid, currentUser, await db.listIssuances(oid, { limit: 200 })) } : { qmIssuances: [] };
                break;
            }
            // Derived aggregates recomputed after inventory/issuance events —
            // qty totals and the low-stock card can't be patched by id.
            case 'qm_stock_health': {
                if (!oid) { state = { qmOverview: null, qmShort: null }; break; }
                const [overview, qmShort] = await Promise.all([
                    db.getQuartermasterOverview(oid, { withRecent: callerHasSubsetPermission(currentUser, ctx, 'qm:manage') }),
                    readShortList(oid, 'kit', 12),
                ]);
                state = { qmOverview: await withholdOverview(oid, currentUser, overview), qmShort };
                break;
            }
            // ── The logistics reads. A Client never reaches here (SUBSET_DENIED_TO_CLIENTS, by
            // the Client ROLE ID); the module gate ran above. ──
            case 'qm_mine': {
                // The caller's OWN kit, counts and era — no permission beyond membership.
                if (!oid) return res.status(200).json(null);
                const mine = await readQmMine(oid, currentUser.id);
                return res.status(200).json({ ...mine, issuances: await withholdKitRead(oid, currentUser, mine.issuances), unitAsks: await withholdOwnUnitAsks(oid, currentUser, mine.unitAsks) });
            }
            case 'qm_record': {
                // Self, or qm:manage. A missing, foreign, departed or Client subject is ONE 404.
                if (!oid) return res.status(200).json(null);
                const rawMember = queryParam(req, 'member');
                if (!rawMember || !/^[1-9]\d{0,15}$/.test(rawMember)) return res.status(400).json({ message: 'Invalid member parameter' });
                const memberId = Number(rawMember);
                const mayRead = memberId === currentUser.id || callerHasSubsetPermission(currentUser, ctx, 'qm:manage');
                if (!mayRead) return res.status(404).json({ message: 'Member not found' });
                const rawBefore = queryParam(req, 'before');
                const rawBeforeId = queryParam(req, 'beforeId');
                const cursor = rawBefore || rawBeforeId ? landRecordCursor(rawBefore, rawBeforeId) : null;
                if ((rawBefore || rawBeforeId) && !cursor) return res.status(400).json({ message: 'Invalid cursor' });
                const record = await readQRecord(oid, memberId, mayRead, cursor);
                if (!record) return res.status(404).json({ message: 'Member not found' });
                return res.status(200).json(await withholdQRecord(oid, currentUser, record));
            }
            case 'qm_queue': {
                if (!oid) return res.status(200).json(null);
                // The next page of the queue from where the list ends (0 = the first.
                const rawFrom = queryParam(req, 'from');
                if (rawFrom && !/^\d{1,5}$/.test(rawFrom)) return res.status(400).json({ message: 'Invalid from parameter' });
                return res.status(200).json(await readQmQueue(oid, currentUser, rawFrom ? Number(rawFrom) : 0));
            }
            case 'qm_unit_asks': {
                // The block above the queue: its own capped read, never rows mixed into qm_queue's pages.
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await readQmUnitAsks(oid, currentUser));
            }
            case 'qm_overdue': {
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await withholdOverdue(oid, currentUser, await db.listOverdueIssuances(oid)));
            }
            case 'qm_shelf': {
                if (!oid) return res.status(200).json(null);
                const rawPlace = queryParam(req, 'place');
                if (!rawPlace || !/^[1-9]\d{0,15}$/.test(rawPlace)) return res.status(400).json({ message: 'Invalid place parameter' });
                const shelf = await readQmShelf(oid, Number(rawPlace));
                if (!shelf) return res.status(404).json({ message: 'Place not found' });
                return res.status(200).json(shelf);
            }
            case 'logistics_short': {
                // Kit on qm:view (and Quartermaster on), commodities on warehouse:view (and Warehouse on).
                if (!oid) return res.status(200).json(null);
                const kind = queryParam(req, 'kind');
                if (kind !== 'kit' && kind !== 'commodity') return res.status(400).json({ message: 'Invalid kind parameter' });
                const [perm, mod] = kind === 'kit' ? ['qm:view', 'quartermaster'] : ['warehouse:view', 'warehouse'];
                if (!callerHasSubsetPermission(currentUser, ctx, perm)) return res.status(403).json({ message: 'You do not have permission to view this.' });
                if (!(await db.isModuleOn(oid, mod))) return res.status(403).json({ message: 'This module is switched off.' });
                return res.status(200).json(await readShortList(oid, kind, SHORT_LIST_MAX));
            }
            case 'logistics_supply': {
                // Gated as logistics_short is, each kind on its permission and its module. A manager of the store also gets the live offers; anyone else only their own.
                if (!oid) return res.status(200).json(null);
                const kind = queryParam(req, 'kind');
                if (kind !== 'kit' && kind !== 'commodity') return res.status(400).json({ message: 'Invalid kind parameter' });
                const [perm, mod, manage] = kind === 'kit' ? ['qm:view', 'quartermaster', 'qm:manage'] : ['warehouse:view', 'warehouse', 'warehouse:manage'];
                if (!callerHasSubsetPermission(currentUser, ctx, perm)) return res.status(403).json({ message: 'You do not have permission to view this.' });
                if (!(await db.isModuleOn(oid, mod))) return res.status(403).json({ message: 'This module is switched off.' });
                return res.status(200).json(await readSupplyList(oid, kind, { id: currentUser.id, manages: callerHasSubsetPermission(currentUser, ctx, manage) }));
            }
            case 'op_kit': {
                // qm:manage, Quartermaster and the Client role gated above. An operation this reader's projection does not admit in full is the ONE 404.
                if (!oid) return res.status(200).json(null);
                const opId = queryParam(req, 'op');
                if (!isOperationIdParam(opId)) return res.status(400).json({ message: 'Invalid op parameter' });
                const rawFrom = queryParam(req, 'from');
                if (rawFrom && !/^\d{1,5}$/.test(rawFrom)) return res.status(400).json({ message: 'Invalid from parameter' });
                if (!(await storesMayReadOperation(oid, currentUser, opId))) return res.status(404).json({ message: 'Operation not found' });
                return res.status(200).json(await readOpKit(oid, opId, rawFrom ? Number(rawFrom) : 0));
            }
            case 'op_local_stock': {
                // Gated as logistics_short is, each kind on its permission and its module; then the operation, the ONE 404.
                if (!oid) return res.status(200).json(null);
                const kind = queryParam(req, 'kind');
                if (kind !== 'kit' && kind !== 'commodity') return res.status(400).json({ message: 'Invalid kind parameter' });
                const opId = queryParam(req, 'op');
                if (!isOperationIdParam(opId)) return res.status(400).json({ message: 'Invalid op parameter' });
                const [perm, mod] = kind === 'kit' ? ['qm:view', 'quartermaster'] : ['warehouse:view', 'warehouse'];
                if (!callerHasSubsetPermission(currentUser, ctx, perm)) return res.status(403).json({ message: 'You do not have permission to view this.' });
                if (!(await db.isModuleOn(oid, mod))) return res.status(403).json({ message: 'This module is switched off.' });
                if (!(await storesMayReadOperation(oid, currentUser, opId))) return res.status(404).json({ message: 'Operation not found' });
                const local = await readOpLocalStock(oid, opId, kind);
                if (!local) return res.status(404).json({ message: 'Operation not found' });
                return res.status(200).json(local);
            }
            case 'logistics_movements': {
                if (!oid) return res.status(200).json(null);
                const readable = await readableMovementKinds(oid, currentUser?.permissions);
                if (readable.length === 0) return res.status(403).json({ message: 'You do not have permission to view this.' });
                const cursor = landMovementsCursor(queryParam(req, 'before'), queryParam(req, 'key'));
                if (cursor === undefined) return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await readMovements(oid, landKinds(queryParam(req, 'kinds'), readable), cursor));
            }
            case 'logistics_work': {
                if (!oid) return res.status(200).json(null);
                const kinds = await readableWorkKinds(oid, currentUser?.permissions);
                if (kinds.length === 0) return res.status(403).json({ message: 'You do not have permission to view this.' });
                return res.status(200).json(await readLogisticsWork(oid, kinds));
            }
            case 'logistics_era': {
                // Any member: the current era and the list; the live figures only for admin:data:era (in the reader).
                if (!oid) return res.status(200).json(null);
                return res.status(200).json(await readEraState(oid, currentUser));
            }
            case 'patch_offer': {
                // v16 Events EA, patch day: the org's open offer (or null) for the card. admin:data:era, the Logistics switch
                // and the Client ROLE ID gated above. Strict: a failed read is an error, never "no offer".
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                // Only an era holder who can open Logistics, i.e. holding the read of a store that is on
                // (lib/patchDayReach.ts); anyone else is refused before the read, as the offer never tells them.
                const patchStores = (await Promise.all(PATCH_DAY_STORES.map(async (key) => ((await db.isModuleOn(oid, key)) ? key : null))))
                    .filter((key): key is PatchDayStore => key !== null);
                if (!patchDayHolderOpens(patchStores, (p) => permissionSatisfied(currentUser?.permissions, p))) {
                    return res.status(403).json({ message: 'You do not have permission to view this.' });
                }
                return res.status(200).json(await readPatchOffer(oid));
            }
            // The org's active places, plus how many are archived. Two extras, each only for a
            // caller who could archive or restore (org:places:manage); anyone else silently
            // gets the plain list: ?archived=1 adds the archived places themselves; ?usage=1
            // adds what still sits at each place (why one cannot be archived yet).
            //                That is an org-wide scan of stock, requests, armory lines, movements
            //                and issuances, so it runs only when the places panel asks — never for
            //                a picker, and never for a member who only views.
            // A GET, so it keeps working under the post-grace lock.
            case 'places': {
                const canManagePlaces = callerHasSubsetPermission(currentUser, ctx, 'org:places:manage');
                const withArchived = queryParam(req, 'archived') === '1' && canManagePlaces;
                const withUsage = queryParam(req, 'usage') === '1' && canManagePlaces;
                const [places, archivedCount] = await Promise.all([
                    db.listPlaces(oid, { includeArchived: withArchived, includeUsage: withUsage }),
                    db.countArchivedPlaces(oid),
                ]);
                state = { places, archivedCount };
                break;
            }
            // The nets editor (lazy; fetched while OPERATE › Comms › Nets is open). comms:manage and
            // Client-refused above. Standing and unit nets only — no operation or request net is
            // listed or counted — so its meta describes the org's own config, not a filter.
            case 'comms_nets': {
                state = { commsNets: await db.listNetsForEditor(oid) };
                break;
            }
            // A failed read of the row is a 500, never "off".
            case 'discord_bot': {
                state = { discordBot: await readBotPanel(oid) };
                break;
            }
            // The dock (see SUBSET_REQUIRED_PERMISSION — deliberately ungated and not Client-denied). Both
            // are the CALLER's and take nothing from the query string: `voice_nets` the nets they can hear
            // (the minter's floor in bulk; a Client only their own open requests'), the start net and the
            // units they lead; `voice_inbox` their own open orders and the calls pinned on the nets of
            // their own live lease. A failed read is a 500, never an empty list.
            case 'voice_nets': {
                // The request's own resolve above folds a failed grant read into role grants only, and the dock leaves
                // whatever a list omits. So this list resolves again, strict (from the role grants): a read that failed is a
                // 500, the dock keeps every net (dropStale(null)), and a net held through an office survives a blip.
                const viewer = await db.resolveActingUser(currentUser, { strict: true });
                state = { voiceNets: await db.listVoiceNets(oid, viewer) };
                break;
            }
            case 'voice_inbox': {
                state = { voiceInbox: await db.getVoiceInbox(oid, currentUser) };
                break;
            }
            // The comms log, a page as THIS viewer may read it (lib/db/commsLog.ts. Deliberately absent from
            // SUBSET_REQUIRED_PERMISSION (the reader decides, like voice_nets); refused to a Client by role id above. Every filter is
            // shape-checked before any read (a 400, never a silent empty); a failed read is a 500, never an empty day. Resolved
            // strict, so a page never draws on role grants alone.
            case 'comms_log': {
                const q: CommsLogQuery = {};
                const net = queryParam(req, 'net');
                if (net !== undefined) {
                    if (!db.isLogRoom(net)) return res.status(400).json({ message: 'Invalid net parameter' });
                    q.net = net;
                }
                const member = queryParam(req, 'member');
                if (member !== undefined) {
                    if (!/^[1-9][0-9]{0,9}$/.test(member) || Number(member) > 2_147_483_647) return res.status(400).json({ message: 'Invalid member parameter' });
                    q.member = Number(member);
                }
                for (const key of ['since', 'until'] as const) {
                    const raw = queryParam(req, key);
                    if (raw === undefined) continue;
                    const ms = Date.parse(raw);
                    if (raw.length > 40 || !Number.isFinite(ms)) return res.status(400).json({ message: `Invalid ${key} parameter` });
                    q[key] = new Date(ms).toISOString();
                }
                const beforeAt = queryParam(req, 'beforeAt');
                const beforeId = queryParam(req, 'beforeId');
                if (beforeAt !== undefined || beforeId !== undefined) {
                    const cursor = db.parseCommsLogCursor(beforeAt, beforeId);
                    if (cursor === null) return res.status(400).json({ message: 'Invalid cursor' });
                    q.before = cursor;
                }
                const viewer = await db.resolveActingUser(currentUser, { strict: true });
                state = { commsLog: await db.getCommsLog(oid, viewer, q) };
                break;
            }
            // The emergency action message (lib/db/eam.ts). All four are Client-refused above by the
            // system Client ROLE ID. Every value reaches a PostgREST filter, so each is
            // shape-checked before any read (a 400, never a silent empty).
            case 'eam_live': {
                // The viewer's own threads: the gate is their own recipient row (no row, no EAM), so this
                // is not in SUBSET_REQUIRED_PERMISSION. No `id`: every live thread they hold a row on.
                // `id` (a uuid): that thread within its 90 days (`live` may be false), or ONE 404 for
                // missing, another org's, not theirs and pruned.
                const rawId = queryParam(req, 'id');
                if (req.query.id === undefined) {
                    return res.status(200).json({ liveEams: await db.getLiveEamsFor(oid, currentUser) });
                }
                if (rawId === undefined || !isEamId(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const eam = await db.getEamFor(oid, currentUser, rawId);
                if (!eam) return res.status(404).json({ message: db.EAM_WORDS.notAvailable });
                return res.status(200).json({ eam });
            }
            case 'eam_log': {
                // OPERATE › Broadcasts (admin:broadcast:eam, above): 90 days, newest first, keyset `before`.
                const before = queryParam(req, 'before');
                if (req.query.before !== undefined && (before === undefined || db.parseEamLogCursor(before) === null)) {
                    return res.status(400).json({ message: 'Invalid cursor' });
                }
                return res.status(200).json(await db.listEamLog(oid, before ?? null));
            }
            case 'eam_delivery': {
                // Who didn't get it (admin:broadcast:eam, above): one thread's members still out, states
                // only; the `net` column only for a radio:manage holder while it is live.
                const rawId = queryParam(req, 'id');
                if (rawId === undefined || !isEamId(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const after = queryParam(req, 'after');
                if (req.query.after !== undefined && (after === undefined || db.parseEamDeliveryCursor(after) === null)) {
                    return res.status(400).json({ message: 'Invalid cursor' });
                }
                const delivery = await db.getEamDelivery(oid, currentUser, rawId, after ?? null);
                if (!delivery) return res.status(404).json({ message: db.EAM_WORDS.notAvailable });
                return res.status(200).json(delivery);
            }
            case 'eam_thread': {
                const rawId = queryParam(req, 'id');
                if (rawId === undefined || !isEamId(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const thread = await db.getEamThread(oid, rawId);
                if (!thread) return res.status(404).json({ message: db.EAM_WORDS.notAvailable });
                return res.status(200).json(thread);
            }
            // ── The Government reads (lib/db/government/reads/**). Every one gov:view, Client-denied by the Client ROLE ID
            // and behind the Government switch (above); every query value shape-checked before a read (a 400, never a
            // silent empty); every reader STRICT (a failure throws to the 500 below or answers its block unavailable).
            // The lists ride the shared tail (their metas are LIST_SIDECARS); the rest return. ──
            case 'gov_overview':
                // The viewer is asked which elections waiting on an officer they stand in, and (by their ROLE id, the
                // delegation rule) which offices they may seat by hand.
                return res.status(200).json(await readGovOverview(oid, { id: currentUser.id, roleId: currentUser.roleId ?? null, permissions: currentUser.permissions ?? [] }));
            case 'gov_member_seats': {
                // A member's live seats in live offices; ONE 404 for an id that is not a member of this org.
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const seats = await readMemberSeats(oid, Number(rawId));
                return seats ? res.status(200).json(seats) : res.status(404).json({ message: 'That member is not here.' });
            }
            case 'gov_citizen': {
                // `part=changed` answers the "changed for me" line alone (the bell's executive-order read); any other part is
                // a 400, never the whole strip.
                const viewer = { id: currentUser.id, permissions: currentUser.permissions ?? [] };
                const part = req.query.part;
                if (part === undefined) return res.status(200).json(await readGovCitizen(oid, viewer));
                if (part !== 'changed') return res.status(400).json({ message: 'Invalid part parameter' });
                return res.status(200).json(await readGovChangedForMe(oid, viewer));
            }
            case 'gov_office':
            case 'gov_election':
            case 'gov_bill':
            case 'gov_motion':
            case 'gov_election_projection': {
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const id = Number(rawId);
                const viewer = { id: currentUser.id, permissions: currentUser.permissions ?? [] };
                if (subset === 'gov_office') {
                    const office = await readOfficeRecord(oid, { ...viewer, roleId: currentUser.roleId ?? null }, id);
                    return office ? res.status(200).json(office) : res.status(404).json({ message: GOV_GONE_WORDS.office });
                }
                if (subset === 'gov_election') {
                    const election = await readElectionRecord(oid, viewer, id);
                    return election ? res.status(200).json(election) : res.status(404).json({ message: GOV_GONE_WORDS.election });
                }
                if (subset === 'gov_election_projection') {
                    // ONE 404 for a non-officer, a candidate, a voter-officer who has not voted, a closed poll and a missing
                    // or foreign election alike. Reading it seals the officer's own ballot (the reader, before it counts).
                    // An exact count of every ballot is heavy: bounded per member, every call counted, the 404 included.
                    const gate = govProjectionLimiter.check(`${oid}:${currentUser.id}`);
                    if (!gate.ok) {
                        securityAudit({ event: 'ratelimit.gov_projection.exceeded', outcome: 'rate_limited', organizationId: oid, actorUserId: currentUser.id, subset, retryAfter: gate.retryAfter });
                        res.setHeader('Retry-After', String(gate.retryAfter));
                        return res.status(429).json({ code: 'GOV_PROJECTION_RATE_LIMITED', message: GOV_PROJECTION_RATE_LIMITED, retryAfter: gate.retryAfter });
                    }
                    const projection = await readElectionProjection(oid, viewer, id);
                    if (!projection) return res.status(404).json({ message: GOV_GONE_WORDS.election });
                    res.setHeader('Cache-Control', 'no-store');
                    return res.status(200).json(projection);
                }
                if (subset === 'gov_bill') {
                    const bill = await readBillRecord(oid, viewer, id);
                    if (!bill) return res.status(404).json({ message: GOV_GONE_WORDS.bill });
                    bill.bill.body = await signDocMediaForClient(oid, bill.bill.body, LEGISLATION_MEDIA);
                    return res.status(200).json(bill);
                }
                const motion = await readMotionRecord(oid, viewer, id);
                if (!motion) return res.status(404).json({ message: GOV_GONE_WORDS.motion });
                if (motion.motion.description) motion.motion.description = await signDocMediaForClient(oid, motion.motion.description, LEGISLATION_MEDIA);
                return res.status(200).json(motion);
            }
            case 'gov_order': {
                const rawId = queryParam(req, 'id');
                if (!isGovUuid(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const order = await readOrderRecord(oid, { id: currentUser.id, permissions: currentUser.permissions ?? [] }, rawId);
                return order ? res.status(200).json(order) : res.status(404).json({ message: GOV_GONE_WORDS.order });
            }
            case 'gov_elections':
            case 'gov_bills':
            case 'gov_statutes':
            case 'gov_motions': {
                const limit = parseGovPageSize(req.query.limit);
                if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                if (req.query.before !== undefined && typeof req.query.before !== 'string') return res.status(400).json({ message: 'Invalid cursor' });
                const before = parseIdCursor(queryParam(req, 'before'));
                if (before === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                if (req.query.status !== undefined && typeof req.query.status !== 'string') return res.status(400).json({ message: 'Invalid status' });
                const allowed = subset === 'gov_elections' ? ELECTION_LIST_STATUSES : subset === 'gov_bills' ? BILL_LIST_STATUSES
                    : subset === 'gov_statutes' ? STATUTE_LIST_STATUSES : MOTION_LIST_STATUSES;
                const statuses = parseStatusList(queryParam(req, 'status'), allowed);
                if (statuses === 'bad') return res.status(400).json({ message: 'Invalid status' });
                const viewer = { id: currentUser.id, permissions: currentUser.permissions ?? [] };
                const page = { limit, before, statuses };
                // Every list's search: shape-checked, refused in words (a 400), never cut or a silent empty; matched IN
                // SQL by the reader.
                if (req.query.q !== undefined && typeof req.query.q !== 'string') return res.status(400).json({ message: GOV_SEARCH_NOT_TEXT });
                const search = parseGovSearch(queryParam(req, 'q'));
                if ('problem' in search) return res.status(400).json({ message: search.problem });
                if (subset === 'gov_elections') {
                    // A title search and one office, each shape-checked (a 400, never a silent empty).
                    if (req.query.office !== undefined && typeof req.query.office !== 'string') return res.status(400).json({ message: 'Invalid office' });
                    const rawOffice = queryParam(req, 'office');
                    if (rawOffice !== undefined && rawOffice !== '' && !PERSONNEL_RECORD_ID_RE.test(rawOffice)) return res.status(400).json({ message: 'Invalid office' });
                    const officeId = rawOffice ? Number(rawOffice) : null;
                    // The quick row's exact counts ride the FIRST page alone (under the same search and office); each is a
                    // head count, null where it could not be read.
                    const [p, counts] = await Promise.all([
                        readElectionsPage(oid, viewer, { ...page, search: search.q, officeId }),
                        before === null ? readElectionCounts(oid, { search: search.q, officeId }) : undefined,
                    ]);
                    state = { govElections: p.rows, govElectionsMeta: p.meta, govElectionsNext: p.next, ...(counts ? { govElectionsCounts: counts } : {}) };
                } else if (subset === 'gov_bills') {
                    const [p, counts] = await Promise.all([
                        readBillsPage(oid, viewer, { ...page, search: search.q }),
                        before === null ? readBillCounts(oid, viewer, search.q) : undefined,
                    ]);
                    state = { govBills: p.rows, govBillsMeta: p.meta, govBillsNext: p.next, ...(counts ? { govBillsCounts: counts } : {}) };
                } else if (subset === 'gov_statutes') {
                    const [p, counts] = await Promise.all([
                        readStatutesPage(oid, viewer, { ...page, search: search.q }),
                        before === null ? readStatuteCounts(oid, search.q) : undefined,
                    ]);
                    state = { govStatutes: p.rows, govStatutesMeta: p.meta, govStatutesNext: p.next, ...(counts ? { govStatutesCounts: counts } : {}) };
                } else {
                    const [p, counts] = await Promise.all([
                        readMotionsPage(oid, viewer, { ...page, search: search.q }),
                        before === null ? readMotionCounts(oid, search.q) : undefined,
                    ]);
                    state = { govMotions: p.rows, govMotionsMeta: p.meta, govMotionsNext: p.next, ...(counts ? { govMotionsCounts: counts } : {}) };
                }
                break;
            }
            case 'gov_orders': {
                if (req.query.scope !== undefined && typeof req.query.scope !== 'string') return res.status(400).json({ message: 'Invalid scope' });
                const scope = queryParam(req, 'scope') ?? 'in_force';
                if (!isGovOrderScope(scope)) return res.status(400).json({ message: 'Invalid scope' });
                const limit = parseGovPageSize(req.query.limit);
                if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                if ((req.query.before !== undefined && typeof req.query.before !== 'string') || (req.query.beforeId !== undefined && typeof req.query.beforeId !== 'string')) {
                    return res.status(400).json({ message: 'Invalid cursor' });
                }
                const cursor = parseOrderCursor(queryParam(req, 'before'), queryParam(req, 'beforeId'));
                if (cursor === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                // A title search, shape-checked and matched IN SQL.
                if (req.query.q !== undefined && typeof req.query.q !== 'string') return res.status(400).json({ message: GOV_SEARCH_NOT_TEXT });
                const orderSearch = parseGovSearch(queryParam(req, 'q'));
                if ('problem' in orderSearch) return res.status(400).json({ message: orderSearch.problem });
                const orderViewer = { id: currentUser.id, permissions: currentUser.permissions ?? [] };
                // The tabs' and the header's exact counts ride the FIRST page alone.
                const [p, orderCounts] = await Promise.all([
                    readOrdersPage(oid, orderViewer, { scope, limit, cursor, search: orderSearch.q }),
                    cursor === null ? readOrderCounts(oid, orderViewer, orderSearch.q) : undefined,
                ]);
                state = { govOrders: p.rows, govOrdersMeta: p.meta, govOrdersNext: p.next, ...(orderCounts ? { govOrdersCounts: orderCounts } : {}) };
                break;
            }
            case 'government': {
                if (!oid) { state = { governmentsConfig: { enabled: false }, governmentConfig: null, governmentBranches: [], governmentPositions: [], governmentPositionHolders: [] }; break; }
                // The viewer's id: hasVoted on elections is computed for them. Bills and motions left the bundle (each
                // page reads its own strict subset); the header's two counts are the floor's head counts. The viewer's
                // Justice keys (involvedOpen, mayRefer), each null when unread, never false.
                const [gov, governmentFloor, governmentJustice]: [any, GovernmentFloorCounts, unknown] = await Promise.all([
                    db.getGovernmentState(oid, currentUser.id),
                    readGovernmentFloor(oid),
                    readGovernmentJustice(oid, { id: currentUser.id, permissions: currentUser.permissions ?? [] })
                        .catch(() => ({ involvedOpen: null, mayRefer: null })),
                ]);
                // Sign private-bucket image keys in the constitution for this gov:view caller (store-key / sign-on-read).
                if (gov?.governmentConfig?.constitutionContent) {
                    gov.governmentConfig.constitutionContent = await signDocMediaForClient(oid, gov.governmentConfig.constitutionContent, GOVERNMENT_MEDIA);
                }
                state = { ...gov, governmentFloor, governmentJustice };
                break;
            }
            // ── Justice's reads (lib/db/government/reads/justice/**), Government-gated and Client-refused (above). The lists run
            // through 030's functions and ride the shared tail with their meta, cursor and counts (LIST_SIDECARS); the records
            // decide their reader, ONE 404 otherwise. ──
            case 'gov_cases':
            case 'gov_judgments': {
                const limit = parseGovPageSize(req.query.limit);
                if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                if (req.query.after !== undefined && typeof req.query.after !== 'string') return res.status(400).json({ message: 'Invalid cursor' });
                const after = queryParam(req, 'after') ?? null;
                if (decodeJusticeCursor(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                if (req.query.q !== undefined && typeof req.query.q !== 'string') return res.status(400).json({ message: GOV_SEARCH_NOT_TEXT });
                const search = parseGovSearch(queryParam(req, 'q'));
                if ('problem' in search) return res.status(400).json({ message: search.problem });
                if (req.query.kind !== undefined && !isCaseKind(req.query.kind)) return res.status(400).json({ message: 'Invalid kind' });
                const kind = isCaseKind(req.query.kind) ? req.query.kind : null;
                const viewer = { id: currentUser.id, permissions: currentUser.permissions ?? [] };
                if (subset === 'gov_cases') {
                    if (req.query.stage !== undefined && !isCaseStage(req.query.stage)) return res.status(400).json({ message: 'Invalid stage' });
                    const stage = isCaseStage(req.query.stage) ? req.query.stage : null;
                    state = { ...await readCasesPage(oid, viewer, { limit, after, q: search.q, stage, kind }) };
                } else {
                    if (req.query.finding !== undefined && !isJudgmentListFinding(req.query.finding)) return res.status(400).json({ message: 'Invalid finding' });
                    const finding = isJudgmentListFinding(req.query.finding) ? req.query.finding : null;
                    state = { ...await readJudgmentsPage(oid, viewer, { limit, after, q: search.q, finding, kind }) };
                }
                break;
            }
            case 'gov_case':
            case 'gov_judgment': {
                // Not in SUBSET_REQUIRED_PERMISSION: the reader decides. Missing, another org's, closed to you and (above) a
                // Client are the same 404 bytes.
                const rawId = queryParam(req, 'id');
                if (!isGovUuid(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const viewer = { id: currentUser.id, permissions: currentUser.permissions ?? [] };
                try {
                    if (subset === 'gov_case') {
                        const record = await readCaseRecord(oid, viewer, rawId);
                        return record ? res.status(200).json(record) : res.status(404).json({ message: JUSTICE_GONE_WORDS.case });
                    }
                    const record = await readJudgmentRecord(oid, viewer, rawId);
                    return record ? res.status(200).json(record) : res.status(404).json({ message: JUSTICE_GONE_WORDS.judgment });
                } catch (err) {
                    // A record whose bench or hearing could not be read answers in the court's words (503), never "Database Error".
                    if (err instanceof RenderableDenial) return res.status(err.httpStatus).json({ message: err.message });
                    throw err;
                }
            }
            case 'gov_my_cases': {
                // Deliberately not in SUBSET_REQUIRED_PERMISSION: the reader is scoped to the viewer, whatever they hold. Only a
                // cursor is asked; the page size is the reader's own.
                if (req.query.after !== undefined && typeof req.query.after !== 'string') return res.status(400).json({ message: 'Invalid cursor' });
                const after = queryParam(req, 'after') ?? null;
                if (decodeJusticeCursor(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await readMyCases(oid, { id: currentUser.id, permissions: currentUser.permissions ?? [] }, { after }));
            }
            case 'support_mine': {
                // My account's Things I've reported (lib/db/support/mine.ts). In none of the three maps above: any member, a Client
                // included, and the reader is scoped to the viewer's own reports whatever they hold.
                if (req.query.after !== undefined && typeof req.query.after !== 'string') return res.status(400).json({ message: 'Invalid cursor' });
                const after = queryParam(req, 'after') ?? null;
                if (decodeKeyset(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await readMyReports(oid, currentUser.id, { after }));
            }
            case 'support_report': {
                // One report (lib/db/support/detail.ts). In none of the three maps: the reader admits the reporter, or a
                // support:triage holder of the org who is not on the system Client role (by its id). Anyone else, and another org's
                // id, reads the ONE not found.
                const rawId = queryParam(req, 'id');
                if (!rawId || !ACADEMY_UUID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const report = await readSupportReport(oid, { id: currentUser.id, roleId: currentUser.roleId, permissions: currentUser.permissions ?? [] }, rawId);
                if (!report) return res.status(404).json({ message: 'Report not found' });
                return res.status(200).json(report);
            }
            case 'support_triage': {
                // Member reports' three lanes (lib/db/support/queue.ts): support:triage and never the Client role id (the maps
                // above). The first page of each; a lane with its cursor.
                if (req.query.after !== undefined && typeof req.query.after !== 'string') return res.status(400).json({ message: 'Invalid cursor' });
                if (req.query.lane !== undefined && typeof req.query.lane !== 'string') return res.status(400).json({ message: 'Invalid lane' });
                const lane = queryParam(req, 'lane') ?? null;
                if (lane !== null && !isSupportLane(lane)) return res.status(400).json({ message: 'Invalid lane' });
                const after = queryParam(req, 'after') ?? null;
                if (decodeKeyset(after) === 'bad' || (after !== null && lane === null)) return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await readTriageLanes(oid, { lane, after }, { id: currentUser.id, roleId: currentUser.roleId, permissions: currentUser.permissions ?? [] }));
            }
            case 'help_house_rules': {
                // The pages pinned to one screen (lib/db/support/houseRules.ts): wiki:view, the Wiki on, never a Client (the maps
                // above); each page through the Wiki's read rule in the query, so an unreadable one is not in the answer.
                const screen = req.query.screen;
                if (!isHelpScreenKey(screen)) return res.status(400).json({ message: 'Invalid screen' });
                return res.status(200).json(await readHelpHouseRules(oid, currentUser, screen));
            }
            case 'changelog_credits':
                // Reported by (lib/db/support/credits.ts): the viewer's own org's opted-in reporters per changelog line, read for the
                // session's member. No permission (every member reads the changelog), never a Client (the map above and the reader).
                return res.status(200).json(await readChangelogCredits(oid, { id: currentUser.id, roleId: currentUser.roleId }));
            case 'org_face':
                // Direction A: the org's face as its public page draws it, for its own signed-in viewers whether or not the page is
                // switched on (lib/db/public.ts readOrgFace: Branding's name and logo, the page's tagline and banner; never the About
                // or the tags, the public page's alone; no profile row is read). Org-public data alone: no permission and no module
                // switch, open to a Client (the client's pages draw it). A failed read is a 500, never a face the org replaced.
                return res.status(200).json({ face: await db.readOrgFace(oid) });
            case 'terms_of_service':
                // The org's Terms of Service, read when Help's Terms for clients opens for a viewer whose settings read left
                // them behind (074's settings_member_value; a Client's and a branding editor's read carries them,
                // termsRideWithSettings). The org's own published words for its clients: no permission and no module switch,
                // open to a Client (the client reads them before filing). '' when the org wrote none; a failed read is a 500,
                // never an empty text.
                return res.status(200).json({ terms: await db.readTermsOfService(oid) });
            case 'gov_justice_setup':
                return res.status(200).json(await readJusticeSetup(oid, { id: currentUser.id, permissions: currentUser.permissions ?? [] }));
            case 'gov_restructure_preview': {
                // The restructure preview (lib/db/government/restructure.ts). gov:admin, the module on, never a Client (the
                // three gate maps above). An unknown template is a 400; a read that fails throws (never a part).
                if (!oid) return res.status(400).json({ message: 'Invalid organization' });
                const templateId = queryParam(req, 'template');
                if (!governmentTemplateOf(templateId)) return res.status(400).json({ message: 'Choose one of the templates.' });
                return res.status(200).json(await db.previewRestructure(oid, { id: currentUser.id, permissions: currentUser.permissions ?? [] }, templateId));
            }
            case 'settings': {
                // Platform notices ride the reads — this one, the boot bundle, `main` and
                // the `platform_notices` subset — and never realtime. Placed after the
                // settings spread so a settings row named platformNotices could never
                // override the operator's set, and absent when they could not be read.
                const [settings, platformNotices] = await Promise.all([
                    db.getMemberSettings(oid, { viewer: currentUser }),
                    tenantNoticesFor(oid, currentUser),
                ]);
                // The placed keys alone (lib/settingsKeys.ts), as on `main` and the boot.
                const settingsBody: Record<string, unknown> = memberSettingsOf(settings);
                placeTenantNotices(settingsBody, platformNotices);
                state = settingsBody;
                break;
            }
            // ── The admin console (lib/db/console.ts, structure.ts, consoleAnalytics.ts) ─────────────
            // Client-refused above (SUBSET_DENIED_TO_CLIENTS). Each is gated HERE on the page registry
            // (lib/adminConsole/pages.ts: any of a page's own permissions, the module where a page has one) — the
            // same gates the console's actions sit on — and none is feature-gated (no module owns the console).
            // Every value on the query string is shape-checked before any read (a 400, never a silent empty).
            // The bodies carry no roster, no settings blob and no secret, so they return directly.
            case 'console_home': {
                const moduleOn = await db.consoleModuleOn(oid);
                if (!canEnterConsole(currentUser?.permissions, moduleOn)) {
                    log.warn('console_home denied', { userId: currentUser.id });
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                return res.status(200).json(await db.getConsoleHome(oid, { id: currentUser.id, roleId: currentUser.roleId ?? null, permissions: currentUser.permissions ?? [] }));
            }
            case 'console_page_meta': {
                const page = queryParam(req, 'page');
                if (!isConsolePageId(page)) return res.status(400).json({ message: 'Invalid page' });
                const meta = await db.getConsolePageMeta(oid, { id: currentUser.id, permissions: currentUser.permissions ?? [] }, page);
                if (!meta) return res.status(403).json({ message: 'Insufficient permissions' });
                return res.status(200).json(meta);
            }
            case 'structure': {
                // `?reads=<kind>:<id>`: what reads one object, on the permission of the page that object is edited
                // on; ONE 404 for an id this org does not hold. Without it, the org chart (2a – 2d) for anyone who
                // can open a Structure page.
                if (req.query.reads !== undefined) {
                    const reads = db.parseReadsParam(queryParam(req, 'reads'));
                    if (!reads) return res.status(400).json({ message: 'Invalid reads parameter' });
                    if (!db.READS_PERMISSION[reads.kind].some((p) => permissionSatisfied(currentUser?.permissions, p))) {
                        return res.status(403).json({ message: 'Insufficient permissions' });
                    }
                    const out = await db.getStructureReads(oid, reads.kind, reads.id);
                    if (!out) return res.status(404).json({ message: 'Not found' });
                    return res.status(200).json(out);
                }
                if (!canOpenPage(currentUser?.permissions, 'structure', await db.consoleModuleOn(oid))) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                return res.status(200).json(await db.getStructure(oid, { permissions: currentUser.permissions ?? [] }));
            }
            case 'admin_analytics': {
                // admin:access, above (SUBSET_REQUIRED_PERMISSION). `range` is 7d, 30d or 6m (30d when absent). The
                // request figures run under the request board's own scope for this viewer.
                const rawRange = queryParam(req, 'range');
                if (req.query.range !== undefined && !db.isAnalyticsRange(rawRange)) return res.status(400).json({ message: 'Invalid range' });
                const range = db.isAnalyticsRange(rawRange) ? rawRange : '30d';
                const scope = await db.viewerRowScope(currentUser, oid);
                return res.status(200).json(await db.getAdminAnalytics(oid, currentUser, range, scope));
            }
            case 'admin_data': {
                if (!canOpenPage(currentUser?.permissions, 'platform.data', await db.consoleModuleOn(oid))) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                // The acting member whole (the wiki count is of the pages they may read).
                return res.status(200).json(await db.getAdminData(oid, currentUser));
            }
            // The Modules page — each module's figures right now and the people its switch reaches.
            case 'console_modules': {
                if (!canOpenPage(currentUser?.permissions, 'modules', await db.consoleModuleOn(oid))) {
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                // Modules also opens for gov:admin; without admin:config:features the page draws only Government's
                // switch, so the read answers Government's row alone (no other module's figures, no duty). Read only
                // Government's row for such a viewer: the other modules' figures are never read to be dropped.
                if (permissionSatisfied(currentUser?.permissions, 'admin:config:features')) return res.status(200).json(await db.getConsoleModules(oid, Date.now(), currentUser));
                const modules = await db.getConsoleModules(oid, Date.now(), currentUser, { only: 'government' });
                return res.status(200).json({ modules: modules.modules.filter((m) => m.key === 'government') });
            }
            // ── All three Client-refused above by the ROLE ID. ──
            // `permission_holders?names=a,b`: any member; every name on HOLDER_NAMEABLE and at most 9 BEFORE any read, else a
            // SecurityDenial (403, one audit record). A name whose read failed is `unavailable`, never nobody.
            case 'permission_holders': {
                if (req.query.names !== undefined && typeof req.query.names !== 'string') return res.status(400).json({ message: 'Invalid names' });
                try {
                    return res.status(200).json(await readPermissionHolders(oid, currentUser.id, queryParam(req, 'names')));
                } catch (err) {
                    if (!(err instanceof SecurityDenial)) throw err;
                    securityAudit({ event: err.auditEvent, outcome: err.outcome, organizationId: oid, actorUserId: currentUser.id, subset });
                    return res.status(403).json({ message: err.message });
                }
            }
            // `my_access_asks`: the session member's own last 20, strict (a failed read is the 500, never "none").
            case 'my_access_asks':
                return res.status(200).json(await readMyAccessAsks(oid, currentUser.id));
            // `access_asks?after=`: open asks, keyset 50 a page with its meta (admin:config:roles above). Strict.
            case 'access_asks': {
                if (req.query.after !== undefined && typeof req.query.after !== 'string') return res.status(400).json({ message: 'Invalid cursor' });
                const after = queryParam(req, 'after') ?? null;
                if (decodeKeyset(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                return res.status(200).json(await readAccessAskQueue(oid, after));
            }
            // `audit_log?after=&area=&actor=`: the org's audit log, newest first, keyset 50 a page with its meta (admin:audit:view
            // above, Client-refused above). Both filters, and the lines this reader is not handed (a ban's without admin:user:ban,
            // AUDIT_LINES_BEHIND), run in SQL. Strict: a failed read is the 500, never an empty log.
            case 'audit_log': {
                for (const k of ['after', 'area', 'actor'] as const) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: 'Invalid filter' });
                }
                const after = queryParam(req, 'after') ?? null;
                if (decodeKeyset(after) === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                const filter = auditFilterOf(queryParam(req, 'area'), queryParam(req, 'actor'));
                if (filter === 'bad') return res.status(400).json({ message: 'Invalid filter' });
                return res.status(200).json(await readAuditLog(oid, after, filter, { permissions: currentUser.permissions }));
            }
            // The org's office grant policy — { grantsEnabled, released, baseVersion } (admin:config:roles above,
            // Client-refused above). Strict: a failed read is the subset's 500, never "off" for "could not tell".
            case 'office_grant_policy':
                return res.status(200).json(await db.getOfficeGrantPolicy(oid));
            // `gov_office_grants` is the office editor's list (gov:admin, behind Government); `member_office_grants?id=`
            // names what reaches ONE member only through an office (admin:config:roles; ONE 404 for anyone who is not a live
            // member here: another org's, departed, or a Client). Both Client-refused above, both strict (a failed read is
            // the 500, never "none").
            case 'gov_office_grants':
                return res.status(200).json(await readOfficeGrantsEditor(oid));
            case 'member_office_grants': {
                const rawId = queryParam(req, 'id');
                if (!rawId || !PERSONNEL_RECORD_ID_RE.test(rawId)) return res.status(400).json({ message: 'Invalid id parameter' });
                const grants = await readMemberOfficeGrants(oid, Number(rawId));
                return grants ? res.status(200).json(grants) : res.status(404).json({ message: 'That member is not here.' });
            }
            // ── The People Ops reads (lib/db/peopleOpsReads/**) and the core ban reads. Every one but `people_openings`
            // Client-denied by the Client ROLE ID, and every one but the ban reads behind the People Ops switch (above);
            // every query value shape-checked before a read (a 400, never a silent empty); every reader STRICT (a failure
            // throws to the 500 below). The reader is the caller as resolved: their id and RESOLVED permissions, never a
            // client value. A record answers itself or ONE 404 in its words. ──
            case 'people_needs_you':
            case 'people_casework':
            case 'people_case':
            case 'people_recruitment':
            case 'people_interviews':
            case 'people_onboarding':
            case 'people_my_requests':
            case 'people_ops_search':
            case 'people_ops_setup':
            case 'member_casework':
            case 'people_openings':
            case 'ban_appeals':
            case 'ban_appeal':
            case 'member_platform_ban':
            case 'owed_removals': {
                for (const k of PEOPLE_QUERY_KEYS) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                const actor = { userId: currentUser.id as number, permissions: (currentUser.permissions ?? []) as string[] };
                const holds = (p: string) => permissionSatisfied(actor.permissions, p);
                const numericIdOf = (): number | null => {
                    const raw = queryParam(req, 'id');
                    return raw && PERSONNEL_RECORD_ID_RE.test(raw) ? Number(raw) : null;
                };
                // A withheld row's handle (lib/caseHandle.ts) opens for this org and this viewer only. The register, the
                // interviews, the appeals, Recruitment and a member's casework send every `next` sealed, readable or not, and
                // take back ONLY a sealed one: a raw `at|id` is a bad cursor (false, a 400) before any read, so no crafted
                // cursor tests a uuid held from elsewhere (a fine's ledger line) against a withheld row's place, by the
                // keyset's (created_at, id) tie-break or by how many rounds a scan that drops withheld rows takes. A handle
                // that does not open (forged, expired, another viewer's or kind's) is a bad cursor too. Absent: page one.
                const viewer = { organizationId: oid, userId: actor.userId };
                const cursorParam = (key: string, kind: CaseHandleKind): string | undefined | false => {
                    const raw = queryParam(req, key);
                    if (raw === undefined || raw === '') return undefined;
                    return isCaseHandle(raw) ? openCaseHandle(viewer, kind, raw) ?? false : false;
                };
                switch (subset) {
                    case 'people_needs_you': {
                        // `view=home`: Home's read (the rail, the widget, the bell), which never draws Open, so the transfers'
                        // Open mark is not read. It only turns the mark off; anything else is a 400.
                        const view = queryParam(req, 'view');
                        if (view !== undefined && view !== 'home') return res.status(400).json({ message: 'Invalid view' });
                        return res.status(200).json({ peopleNeedsYou: await readNeedsYou(oid, actor, Date.now(), { marks: view !== 'home' }) });
                    }
                    case 'people_casework': {
                        // hr:recruiter OR admin:user:ban (the appeals' readers), which one map entry cannot say.
                        if (!holds(PEOPLE_OPS_CASEWORK_PERMISSION) && !holds(BAN_APPEAL_PERMISSION)) {
                            log.warn('subset permission denied', { userId: currentUser.id, subset, requiredPerm: 'hr:recruiter|admin:user:ban' });
                            return res.status(403).json({ message: 'Insufficient permissions' });
                        }
                        const limit = parsePeoplePageSize(req.query.limit);
                        const afterRaw = cursorParam('after', 'casework-cursor');
                        const after = afterRaw === false ? 'bad' : parseCaseworkCursor(afterRaw);
                        const state = parseCaseworkState(queryParam(req, 'state'));
                        const kind = parseCaseKind(queryParam(req, 'kind'));
                        const tier = parseCaseTier(queryParam(req, 'tier'));
                        const owner = parseOwnerFacet(queryParam(req, 'owner'));
                        const search = parseGovSearch(queryParam(req, 'q'));
                        if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                        if (after === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                        if (state === 'bad') return res.status(400).json({ message: 'Invalid state' });
                        if (kind === 'bad') return res.status(400).json({ message: 'Invalid kind' });
                        if (tier === 'bad') return res.status(400).json({ message: 'Invalid tier' });
                        if (owner === 'bad') return res.status(400).json({ message: 'Invalid owner' });
                        if ('problem' in search) return res.status(400).json({ message: search.problem });
                        const p = await readCaseworkPage(oid, actor, { state: state ?? 'open', kind, tier, owner, search: search.q, limit, after });
                        return res.status(200).json({ peopleCasework: p.rows, peopleCaseworkMeta: p.meta, peopleCaseworkNext: p.next, ...(p.unsure ? { peopleCaseworkUnsure: true } : {}) });
                    }
                    case 'people_case': {
                        // The case's id, or a withheld row's handle: opened here for this viewer only (anything it cannot
                        // open is the ONE 404 in words), then caseAccess decides; the withheld view answers only the handle
                        // (by its raw id a case read withheld is the same 404). `view=decide`: the Decide facts alone
                        // (Recruitment's Accept dialog), for a reader in full only (anyone else the same 404), no cursor.
                        const raw = queryParam(req, 'id');
                        const only = queryParam(req, 'view');
                        if (only !== undefined && only !== 'decide') return res.status(400).json({ message: 'Invalid view' });
                        const opened = isCaseHandle(raw) ? openCaseHandle(viewer, 'case', raw) : undefined;
                        if (opened === undefined && !isPeopleUuid(raw)) return res.status(400).json({ message: 'Invalid id parameter' });
                        if (opened === null || (opened !== undefined && !isPeopleUuid(opened))) return res.status(404).json({ message: PEOPLE_CASE_GONE });
                        const id = (opened ?? raw as string).toLowerCase();
                        const before = parseCreatedCursor(queryParam(req, 'before'));
                        if (before === 'bad' || (only === 'decide' && before !== null)) return res.status(400).json({ message: 'Invalid cursor' });
                        if (only === 'decide') {
                            const facts = await readPeopleCaseDecide(oid, actor, id);
                            return facts ? res.status(200).json({ peopleCaseDecide: facts.decide }) : res.status(404).json({ message: PEOPLE_CASE_GONE });
                        }
                        const answer = await readPeopleCase(oid, actor, id, before, Date.now(), opened !== undefined ? 'handle' : 'id');
                        return answer ? res.status(200).json({ peopleCase: answer }) : res.status(404).json({ message: PEOPLE_CASE_GONE });
                    }
                    case 'people_recruitment': {
                        const view = queryParam(req, 'view') ?? 'board';
                        if (!(RECRUITMENT_VIEWS as readonly string[]).includes(view)) return res.status(400).json({ message: 'Invalid view' });
                        const limit = parsePeoplePageSize(req.query.limit);
                        const beforeRaw = cursorParam('before', 'recruitment-cursor');
                        const before = beforeRaw === false ? 'bad' : parseCreatedCursor(beforeRaw);
                        const source = parseCaseSource(queryParam(req, 'source'));
                        const search = parseGovSearch(queryParam(req, 'q'));
                        const vacancy = queryParam(req, 'vacancy');
                        const recruitmentState = parseRecruitmentState(queryParam(req, 'state'));
                        if (recruitmentState === 'bad') return res.status(400).json({ message: 'Invalid state' });
                        if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                        if (before === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                        if (source === 'bad') return res.status(400).json({ message: 'Invalid source' });
                        if ('problem' in search) return res.status(400).json({ message: search.problem });
                        if (vacancy !== undefined && vacancy !== '' && !isPeopleUuid(vacancy)) return res.status(400).json({ message: 'Invalid vacancy' });
                        const r = await readRecruitment(oid, actor, {
                            view: view as RecruitmentView, limit, before, source, search: search.q, vacancyId: vacancy ? vacancy.toLowerCase() : null,
                            state: recruitmentState,
                        });
                        return res.status(200).json({ peopleRecruitment: r.rows, peopleRecruitmentMeta: r.meta, peopleRecruitmentNext: r.next, ...(r.unsure ? { peopleRecruitmentUnsure: true } : {}), peopleStages: r.stages });
                    }
                    case 'people_interviews': {
                        // `?id=` is one interview's sheet (the protocol and its answers), through the writers' own gate:
                        // a seat on its panel or a caseworker, caseAccess on its case (lib/db/hrInterviews.ts).
                        const sheetId = queryParam(req, 'id');
                        if (sheetId !== undefined) {
                            if (!isPeopleUuid(sheetId)) return res.status(400).json({ message: 'Invalid id parameter' });
                            try {
                                return res.status(200).json({ peopleInterview: await readInterviewSheet(oid, actor, sheetId.toLowerCase()) });
                            } catch (err) {
                                if (err instanceof RenderableDenial) return res.status(err.httpStatus).json({ message: err.message });
                                throw err;
                            }
                        }
                        // `?case=` is one case's interviews (its case file), through authorizeCase at full on the case.
                        const caseParam = queryParam(req, 'case');
                        if (caseParam !== undefined) {
                            if (!isPeopleUuid(caseParam)) return res.status(400).json({ message: 'Invalid case parameter' });
                            try {
                                return res.status(200).json({ peopleCaseInterviews: await readCaseInterviewRows(oid, actor, caseParam.toLowerCase()) });
                            } catch (err) {
                                if (err instanceof RenderableDenial) return res.status(err.httpStatus).json({ message: err.message });
                                throw err;
                            }
                        }
                        const scope = queryParam(req, 'scope') ?? 'mine';
                        if (!(INTERVIEW_SCOPES as readonly string[]).includes(scope)) return res.status(400).json({ message: 'Invalid scope' });
                        const limit = parsePeoplePageSize(req.query.limit);
                        const afterRaw = cursorParam('after', 'interviews-cursor');
                        const after = afterRaw === false ? 'bad' : parseInterviewCursor(afterRaw);
                        if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                        if (after === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                        // Mine: any panellist, each row through the seat's gate (readMyInterviewRows). All: the casework permission.
                        if ((scope as InterviewScope) === 'all') {
                            if (!holds(PEOPLE_OPS_CASEWORK_PERMISSION)) return res.status(403).json({ message: 'Insufficient permissions' });
                            const all = await readAllInterviewRows(oid, actor, { limit, after });
                            return res.status(200).json({ peopleInterviews: all.rows, peopleInterviewsNext: all.next });
                        }
                        const mine = await readMyInterviewRows(oid, actor, { limit, after, recusedSeats: true });
                        return res.status(200).json({ peopleInterviews: mine.rows, peopleInterviewsNext: mine.next, ...(mine.unsure ? { peopleInterviewsUnsure: true } : {}) });
                    }
                    case 'people_onboarding': {
                        // `?id=`: one open track by its id (the case file's outcome), the list's gate and projection; none
                        // such (ended, another org's) answers null, and no checklist.
                        const trackId = queryParam(req, 'id');
                        if (trackId !== undefined) {
                            if (!isPeopleUuid(trackId)) return res.status(400).json({ message: 'Invalid id parameter' });
                            const one = await readOnboardingTrack(oid, actor, trackId.toLowerCase());
                            return res.status(200).json({ peopleOnboardingTrack: one?.track ?? null, peopleChecklist: one?.checklist ?? [] });
                        }
                        const limit = parsePeoplePageSize(req.query.limit);
                        const after = parseCreatedCursor(queryParam(req, 'after'));
                        if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                        if (after === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                        const o = await readOnboarding(oid, actor, { limit, after });
                        return res.status(200).json({
                            peopleOnboarding: o.tracks, peopleOnboardingMeta: o.tracksMeta, peopleOnboardingNext: o.tracksNext, peopleChecklist: o.checklist,
                        });
                    }
                    case 'people_my_requests':
                        // Self only: the server takes no subject from the request.
                        return res.status(200).json({ peopleMyRequests: await readMyRequests(oid, actor.userId) });
                    case 'people_ops_search': {
                        const search = parseGovSearch(queryParam(req, 'q'));
                        if ('problem' in search) return res.status(400).json({ message: search.problem });
                        if (!search.q) return res.status(400).json({ message: 'Search for something.' });
                        const found = await readPeopleOpsSearch(oid, actor, search.q);
                        return res.status(200).json({ peopleOpsSearch: found.rows, peopleOpsSearchCut: found.cut });
                    }
                    case 'people_ops_setup':
                        return res.status(200).json({ peopleOpsSetup: await readPeopleOpsSetup(oid) });
                    case 'member_casework': {
                        const memberId = numericIdOf();
                        if (memberId === null) return res.status(400).json({ message: 'Invalid id parameter' });
                        const limit = parsePeoplePageSize(req.query.limit);
                        const beforeRaw = cursorParam('before', 'member-casework-cursor');
                        const before = beforeRaw === false ? 'bad' : parseCreatedCursor(beforeRaw);
                        if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                        if (before === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                        const page = await readMemberCasework(oid, actor, memberId, { limit, before });
                        return page
                            ? res.status(200).json({ memberCasework: page.rows, memberCaseworkMeta: page.meta, memberCaseworkNext: page.next, ...(page.unsure ? { memberCaseworkUnsure: true } : {}) })
                            : res.status(404).json({ message: PEOPLE_MEMBER_GONE });
                    }
                    case 'people_openings': {
                        // The audience is the server's: a Client (by the system Client ROLE ID) reads external openings only,
                        // an hr:view member internal and external, anyone else nothing. A Client role that cannot be placed
                        // fails closed to the narrowest answer, nothing, for every caller.
                        const clientRoleId = await db.placedClientRoleId(oid);
                        const audience = clientRoleId === null ? 'none' : currentUser?.roleId === clientRoleId ? 'client' : holds('hr:view') ? 'member' : 'none';
                        // A member reads themselves against each bar; both audiences read the apply form's policy.
                        const o = await readPeopleOpenings(oid, audience, Date.now(), audience === 'member' ? actor.userId : undefined);
                        const policy = o.audience === 'none' ? null : await readApplyPolicy(oid);
                        // Each certificate gap's remedy (the published course that awards it, its next open intake),
                        // only while the Academy is on and the member holds academy:view; its own band.
                        const remedies = o.audience === 'member' && holds('academy:view') && await db.isModuleOn(oid, 'academy')
                            ? await readOpeningRemedies(oid, o.rows)
                            : undefined;
                        // The one-time advertising prompt, for a member who may set advertising only (never a Client).
                        const advertise = o.audience === 'member' ? await db.readAdvertisingPrompt(oid, actor) : null;
                        return res.status(200).json({
                            peopleOpenings: o.rows, peopleOpeningsMeta: o.meta, peopleOpeningsAudience: o.audience, peopleOpeningsPolicy: policy,
                            ...(remedies ? { peopleOpeningsRemedies: remedies } : {}),
                            ...(advertise ? { peopleOpeningsAdvertise: advertise } : {}),
                        });
                    }
                    case 'ban_appeals': {
                        const limit = parsePeoplePageSize(req.query.limit);
                        const beforeRaw = cursorParam('before', 'appeals-cursor');
                        const before = beforeRaw === false ? 'bad' : parseCreatedCursor(beforeRaw, 'int');
                        const state = parseBanAppealState(queryParam(req, 'state'));
                        if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                        if (before === 'bad') return res.status(400).json({ message: 'Invalid cursor' });
                        if (state === 'bad') return res.status(400).json({ message: 'Invalid state' });
                        const p = await readBanAppealsPage(oid, actor, { state, limit, before });
                        return res.status(200).json({ banAppeals: p.rows, banAppealsMeta: p.meta, banAppealsNext: p.next, ...(p.unsure ? { banAppealsUnsure: true } : {}) });
                    }
                    case 'owed_removals': {
                        // A judgment's row names its reference where this viewer may read its case.
                        const o = await readOwedRemovals(oid, { id: actor.userId, permissions: actor.permissions });
                        return res.status(200).json({ owedRemovals: o.rows, owedRemovalsCut: o.cut });
                    }
                    case 'ban_appeal': {
                        // The appeal's id, or a withheld appeal's handle (opened for this viewer only; else the ONE 404). A
                        // withheld appeal answers only its handle: by its raw id it is the same 404.
                        const raw = queryParam(req, 'id');
                        const opened = isCaseHandle(raw) ? openCaseHandle(viewer, 'appeal', raw) : undefined;
                        if (opened === null || (opened !== undefined && !PERSONNEL_RECORD_ID_RE.test(opened))) return res.status(404).json({ message: BAN_APPEAL_GONE });
                        const appealId = opened !== undefined ? Number(opened) : numericIdOf();
                        if (appealId === null) return res.status(400).json({ message: 'Invalid id parameter' });
                        const record = await readBanAppeal(oid, actor, appealId, opened !== undefined ? 'handle' : 'id');
                        return record ? res.status(200).json({ banAppeal: record }) : res.status(404).json({ message: BAN_APPEAL_GONE });
                    }
                    default: {
                        const memberId = numericIdOf();
                        if (memberId === null) return res.status(400).json({ message: 'Invalid id parameter' });
                        const marker = await readMemberPlatformBan(oid, memberId);
                        return marker ? res.status(200).json({ memberPlatformBan: marker }) : res.status(404).json({ message: PEOPLE_MEMBER_GONE });
                    }
                }
            }
            // ── The Academy's reads (lib/db/academy/reads/**). Every one Client-denied by the Client ROLE ID and behind the
            // Academy switch (above); every query value shape-checked before a read (a 400, never a silent empty); every
            // reader STRICT (a failure throws to the 500 below, or answers its band `unavailable`). The viewer is the caller
            // as resolved, their id and RESOLVED permissions, never a client value. The four records and Records answer
            // themselves or ONE 404 in their words; the rest ride the shared tail with their sidecars. ──
            case 'academy_learning':
            case 'academy_catalogue':
            case 'academy_course':
            case 'academy_enrolment':
            case 'academy_instruction':
            case 'academy_courses':
            case 'academy_runs':
            case 'academy_run':
            case 'academy_signoff':
            case 'academy_records':
            case 'academy_transcript':
            case 'academy_lesson': {
                for (const k of ACADEMY_QUERY_KEYS) {
                    if (req.query[k] !== undefined && typeof req.query[k] !== 'string') return res.status(400).json({ message: `Invalid ${k}` });
                }
                // `reader`, the same acting member as the Wiki's gate reads them (a lesson's links, its required reading).
                const viewer: AcademyViewer = { userId: currentUser.id as number, permissions: (currentUser.permissions ?? []) as string[], reader: currentUser };
                const limit = parseAcademyLimit(queryParam(req, 'limit'));
                if (limit === null) return res.status(400).json({ message: 'Invalid limit' });
                const cursor = (key: string, shape: readonly CursorPart[]): Array<string | number> | null | 'bad' => {
                    const raw = queryParam(req, key);
                    if (raw === undefined || raw === '') return null;
                    return decodeCursor(raw, shape) ?? 'bad';
                };
                const badCursor = () => res.status(400).json({ message: 'Invalid cursor' });
                const gone = () => res.status(404).json({ message: ACADEMY_GONE_WORDS });
                const uuidParam = (key: string): string | null => {
                    const raw = queryParam(req, key);
                    return raw !== undefined && ACADEMY_UUID_RE.test(raw) ? raw.toLowerCase() : null;
                };
                const intParam = (key: string): number | null | 'bad' => {
                    const raw = queryParam(req, key);
                    if (raw === undefined || raw === '') return null;
                    return PERSONNEL_RECORD_ID_RE.test(raw) ? Number(raw) : 'bad';
                };
                switch (subset) {
                    case 'academy_learning':
                        state = { academyLearning: await readAcademyLearning(oid, viewer.userId) };
                        break;
                    case 'academy_catalogue': {
                        const after = cursor('after', ['text', 'uuid']);
                        const search = parseGovSearch(queryParam(req, 'q'));
                        const delivery = oneOfOrBad(queryParam(req, 'delivery'), ACADEMY_DELIVERIES);
                        if (after === 'bad') return badCursor();
                        if ('problem' in search) return res.status(400).json({ message: search.problem });
                        if (delivery === 'bad') return res.status(400).json({ message: 'Invalid delivery' });
                        const page = await readAcademyCatalogue(oid, viewer.userId, { limit, after: after as [string, string] | null, q: search.q, delivery: delivery as AcademyDelivery | null, reader: currentUser });
                        state = { academyCatalogue: page.rows, academyCatalogueMeta: page.meta, academyCatalogueNext: page.next };
                        break;
                    }
                    case 'academy_course': {
                        const id = uuidParam('id');
                        const before = cursor('reviews_before', ['stamp', 'int']);
                        if (id === null) return res.status(400).json({ message: 'Invalid id parameter' });
                        if (before === 'bad') return badCursor();
                        const record = await readAcademyCourse(oid, viewer, id, { reviewsBefore: before as [string, number] | null });
                        return record ? res.status(200).json({ academyCourse: record }) : gone();
                    }
                    case 'academy_enrolment': {
                        const id = uuidParam('id');
                        if (id === null) return res.status(400).json({ message: 'Invalid id parameter' });
                        const record = await readAcademyEnrolment(oid, viewer, id);
                        return record ? res.status(200).json({ academyEnrolment: record }) : gone();
                    }
                    case 'academy_run': {
                        const id = uuidParam('id');
                        const after = cursor('after', ['stamp', 'uuid']);
                        if (id === null) return res.status(400).json({ message: 'Invalid id parameter' });
                        if (after === 'bad') return badCursor();
                        const record = await readAcademyRun(oid, viewer, id, { after: after as [string, string] | null });
                        return record ? res.status(200).json({ academyRun: record }) : gone();
                    }
                    case 'academy_transcript': {
                        const member = intParam('member');
                        if (member === null || member === 'bad') return res.status(400).json({ message: 'Invalid member' });
                        const record = await readAcademyTranscript(oid, viewer, member);
                        return record ? res.status(200).json({ academyTranscript: record }) : gone();
                    }
                    case 'academy_lesson': {
                        // A lesson's id is a positive integer; its reader admits the course's editors alone.
                        const id = intParam('id');
                        if (id === null || id === 'bad') return res.status(400).json({ message: 'Invalid id parameter' });
                        const record = await readAcademyLesson(oid, viewer, id);
                        return record ? res.status(200).json({ academyLesson: record }) : gone();
                    }
                    case 'academy_instruction':
                        state = { academyInstruction: await readAcademyInstruction(oid, viewer) };
                        break;
                    case 'academy_courses': {
                        const stage = oneOfOrBad(queryParam(req, 'stage'), ACADEMY_STAGES);
                        const access = oneOfOrBad(queryParam(req, 'access'), ['open', 'gated'] as const);
                        const sort = oneOfOrBad(queryParam(req, 'sort'), ACADEMY_COURSE_SORTS);
                        const search = parseGovSearch(queryParam(req, 'q'));
                        if (stage === 'bad') return res.status(400).json({ message: 'Invalid stage' });
                        if (access === 'bad') return res.status(400).json({ message: 'Invalid access' });
                        if (sort === 'bad') return res.status(400).json({ message: 'Invalid sort' });
                        if ('problem' in search) return res.status(400).json({ message: search.problem });
                        const by = (sort ?? 'title') as AcademyCourseSort;
                        const after = cursor('after', by === 'title' ? ['text', 'uuid'] : by === 'updated' ? ['stamp', 'uuid'] : ['text', 'text', 'uuid']);
                        if (after === 'bad') return badCursor();
                        const page = await readAcademyCourses(oid, viewer, {
                            limit, stage: stage as CourseStage | null, access: access as 'open' | 'gated' | null, q: search.q, sort: by, after,
                        });
                        state = { academyCourses: page.rows, academyCoursesMeta: page.meta, academyCoursesNext: page.next, academyCoursesCounts: page.counts };
                        break;
                    }
                    case 'academy_runs': {
                        const tab = oneOfOrBad(queryParam(req, 'tab'), ACADEMY_RUN_TABS);
                        const course = queryParam(req, 'course');
                        const after = cursor('after', ['stamp?', 'uuid']);
                        if (tab === 'bad') return res.status(400).json({ message: 'Invalid tab' });
                        if (course !== undefined && course !== '' && !ACADEMY_UUID_RE.test(course)) return res.status(400).json({ message: 'Invalid course' });
                        if (after === 'bad') return badCursor();
                        const page = await readAcademyRuns(oid, viewer, {
                            tab: (tab ?? 'upcoming') as AcademyRunTab, courseId: course ? course.toLowerCase() : null, limit, after: after as [string, string] | null,
                        });
                        state = { academyRuns: page.rows, academyRunsMeta: page.meta, academyRunsNext: page.next };
                        break;
                    }
                    case 'academy_signoff':
                        state = { academySignoff: await readAcademySignoff(oid, viewer) };
                        break;
                    default: {
                        // academy_records
                        const cert = intParam('cert');
                        const unit = intParam('unit');
                        const due = oneOfOrBad(queryParam(req, 'due'), ACADEMY_DUE_STATES);
                        const lackingAfter = cursor('lacking_after', ['text', 'int']);
                        const dueAfter = cursor('due_after', ['stamp', 'int']);
                        const side = oneOfOrBad(queryParam(req, 'side'), ACADEMY_RECORDS_SIDES);
                        const holdersAfter = cursor('holders_after', ['text', 'int']);
                        if (cert === 'bad') return res.status(400).json({ message: 'Invalid cert' });
                        if (unit === 'bad') return res.status(400).json({ message: 'Invalid unit' });
                        if (due === 'bad') return res.status(400).json({ message: 'Invalid due' });
                        if (side === 'bad') return res.status(400).json({ message: 'Invalid side' });
                        if (lackingAfter === 'bad' || dueAfter === 'bad' || holdersAfter === 'bad') return badCursor();
                        const records = await readAcademyRecords(oid, {
                            cert, unitId: unit, due: due as AcademyDueState | null,
                            lackingAfter: lackingAfter as [string, number] | null, dueAfter: dueAfter as [string, number] | null,
                            side: side ?? 'lacks', holdersAfter: holdersAfter as [string, number] | null,
                        });
                        return records ? res.status(200).json({ academyRecords: records }) : gone();
                    }
                }
                break;
            }
            // An UNKNOWN subset is a client bug or a probe — it must not silently
            // serve the full bundle. That fallback bypassed both gate maps (they
            // are exact-key lookups), leaving only stripUnpermittedBundleSlices
            // between an arbitrary string and everything getState() returns. The
            // no-subset boot bundle still resolves here.
            default:
                if (subset) return res.status(400).json({ message: 'Unknown subset' });
                stateSkips = bundleSkipsFor(oid, currentUser);
                state = await db.getState(oid, currentUser, {}, stateSkips);
                break;
        }
        // Permission-aware strip if this state response carries the bulk
        // user roster (handled here in addition to the 'main' case to cover
        // the default fallback that returns full getState()).
        if (state && Array.isArray((state as any).users)) {
            (state as any).users = stripSensitiveUserFieldsBulk((state as any).users, requesterFromUser(currentUser), await stripContextFor(oid));
            // Each note the strip left (`main` and the default bundle), as this reader's projection, once.
            await projectStaffNotesForReader(oid, currentUser, (state as any).users);
        }
        // Defence-in-depth for the `default` (full-bundle) subset: a request for
        // an unknown subset falls through to db.getState(); strip warrants/intel/
        // HR the caller can't view (the named gated subsets already 403'd above).
        await projectBundleForViewer(state, currentUser, ctx, stateSkips ? await stateSkips : undefined);
        // …and the slices of any module the org has switched OFF (`main` carries hrConfig /
        // wikiHomeConfig from the settings blob; the default bundle carries every slice).
        await stripFeatureOffBundleSlices(state, oid);
        // AFTER the projection: only a wiki:view holder still has wikiHomeConfig here.
        await projectWikiHomeConfig(oid, currentUser, state, wikiHomeRead);
        // Only decorate discordConfig when the subset actually loaded it.
        // Subsets like 'main' / 'requests' don't fetch discord settings, and
        // unconditionally writing { clientId: undefined } caused a race where
        // a settings-change broadcast (which refreshes both main + discord)
        // could land main last and clobber the real discordConfig in the
        // dashboard, briefly showing "Discord Bot Not Configured" until reload.
        const responseBody: Record<string, unknown> = { ...(state as Record<string, unknown>) };
        const savedDiscord = (state as { discordConfig?: DiscordConfig } | null)?.discordConfig;
        const stateDiscord = savedDiscord === undefined ? undefined : withServerKeys('discordConfig', savedDiscord, false);
        if (stateDiscord !== undefined) {
            responseBody.discordConfig = {
                clientId: stateDiscord?.clientId,
                ...stateDiscord,
            };
        }
        return res.status(200).json(stripSecrets(responseBody));
    } catch (e: any) {
        log.error('failed to fetch subset', { subset, err: e });
        return res.status(500).json({ message: "Database Error" });
    }
}

// =============================================================================
// INTEL FEDERATION FEED (GET /api/query?target=feed, x-api-key)
//
// This is the platform's SECOND authentication mechanism: a partner org presents a
// long-lived API key instead of a session JWT, and gets back org intel. Everything
// the JWT path grew — a throttle, an audit trail, the maintenance gate, the
// subscription gate — had to be added here explicitly, because none of it keys off
// a session.
// =============================================================================

// Per-KEY cap on feed pulls. The feed is the most expensive read on the platform
// (three capped list queries + chunked marker-association lookups, all on the shared
// service-role pool), so a valid key must not be an unbounded lever. Federation polls
// per feed per sync run — minutes apart — so 20/min is ~100x the real cadence while
// still bounding one partner's cost.
//
// The cap, its limiter and the whole serve path now live in lib/db/feedGate.ts, because
// the same-platform direct-DB branch of syncTrustedFeeds applied NO throttle at all and
// passed `_meta` through wholesale. Per-IP cap on feed ATTEMPTS, checked before the key
// is verified. verifyApiKey is a DB round-trip, so an unbounded guess loop is database
// load as much as it is a brute force. 30/min/IP sits above any plausible federation
// pattern (a partner platform polling several of our orgs from one egress IP) and below
// useful probing throughput. A rejected pull returns 429, which syncTrustedFeeds treats
// as a failed run and therefore does NOT advance its cursor — a throttled partner loses
// nothing.
const FEED_MAX_ATTEMPTS_PER_IP = 30;
/** The feed door's answer when the key could not be checked (503): ours, naming no key. */
export const FEED_KEY_UNCHECKED_ANSWER = 'The feed could not check the key just now. Try again shortly.';
const feedAttemptLimiter = createRateLimiter({ windowMs: 60_000, max: FEED_MAX_ATTEMPTS_PER_IP, maxBuckets: 10_000 });

/** Periodic cleanup of expired feed buckets. Wired to server.ts's cleanup interval. */
export function pruneFeedRateLimitBuckets(now: number = Date.now()): number {
    // Both buckets. Kept under THIS name because server.ts imports it and
    // tests/httpSurfaceHardening.test.ts asserts the literal call appears there.
    return pruneFeedKeyBuckets(now) + feedAttemptLimiter.prune(now);
}

/** Test-only: clear feed limiter state so cases don't bleed into each other. */
export function _resetFeedRateLimits(): void {
    _resetFeedKeyLimit();
    feedAttemptLimiter._reset();
}

// The row cap getPublicFeedData applies to EACH of the three collections. Re-exported
// from feedGate, which is now where the serve path lives;
// tests/httpSurfaceHardening.test.ts pins it against the literal in lib/db/system.ts.
export { FEED_ROW_CAP } from '../lib/db/feedGate.js';

// feedOrgServableStatus — "is the key's org still allowed to serve its feed?" — moved
// to lib/db/feedGate.ts so BOTH feed entry points can use it: the HTTP handler below
// and syncTrustedFeeds' same-platform direct-DB branch, which never reached this file
// and so never passed the check. Its doc comment moved with it; what was left here was
// an orphan floating above an unrelated const.

// The `since` cursor is validated against CURSOR_TIMESTAMP_RE (lib/requestStates.ts, the const
// the requests page and its reader share). PostgREST casts the cursor into a timestamptz
// comparison; a value it cannot cast makes the query error. getPublicFeedData did not check
// `.error` on the three feed queries, so a malformed cursor came back as HTTP 200 with an
// EMPTY feed, indistinguishable from "nothing new since your cursor", and the importer
// advanced last_synced_at past every row in the window. It now throws on a failed list read;
// the cursor is still validated here so a malformed one is a 400 in words. The regex is SHAPE
// ONLY — Date.parse is the real gate below.

async function handleFeed(req: Request, res: Response) {
    const actorIp = getClientIp(req);
    const auditBase = { actorIp, action: 'query:feed' as const };

    // Per-IP attempt cap FIRST — before the key lookup, so a guess loop costs no DB.
    const ipCheck = feedAttemptLimiter.check(`feed-ip:${ipLimiterKey(actorIp)}`);
    if (!ipCheck.ok) {
        securityAudit({ ...auditBase, event: 'feed.rate_limited', outcome: 'rate_limited', scope: 'ip', retryAfter: ipCheck.retryAfter });
        res.setHeader('Retry-After', String(ipCheck.retryAfter));
        return res.status(429).json({ message: 'Too many feed requests. Please try again shortly.', retryAfter: ipCheck.retryAfter });
    }

    // Header may be an array if sent twice — treat a non-string exactly as missing.
    const rawKey = req.headers['x-api-key'];
    const apiKey = typeof rawKey === 'string' ? rawKey : undefined;
    if (!apiKey) {
        securityAudit({ ...auditBase, event: 'feed.auth.denied', outcome: 'denied', reason: 'missing_key' });
        return res.status(401).json({ message: 'Missing API Key' });
    }

    try {
        // NEVER audit the presented key (or a prefix of it) — the audit contract is ids only. The IP + the denial reason
        // are what a forensic pivot needs. A lookup that could not be done is OUR fault, never the key's: 503 in words,
        // the partner's pull fails and tries again; a refused key keeps its 403.
        let keyData: Awaited<ReturnType<typeof db.verifyApiKey>>;
        try {
            keyData = await db.verifyApiKey(apiKey, 'feed');
        } catch (e) {
            if (!(e instanceof ApiKeyLookupFailed)) throw e;
            res.setHeader('Retry-After', '60');
            return res.status(503).json({ message: FEED_KEY_UNCHECKED_ANSWER });
        }
        if (!keyData) {
            securityAudit({ ...auditBase, event: 'feed.auth.denied', outcome: 'denied', reason: 'invalid_key' });
            return res.status(403).json({ message: 'Invalid API Key' });
        }

        // SUSPENDED ORG. The feed derives its org from the KEY, not the host, so
        // ctx.suspended never covers it — ask the same cached verdict the dispatcher
        // gates on. A missing organization_id on the key row is unresolvable and is
        // refused by serveFeed's own fail-closed check; here it simply has nothing to
        // ask about. A failed read is a retryable 503, never a suspension.
        if (keyData.organization_id) {
            let enforcement;
            try {
                enforcement = await db.getOrgEnforcement(keyData.organization_id);
            } catch {
                return res.status(503).json({ message: 'Feed temporarily unavailable.' });
            }
            if (enforcement.suspended) {
                securityAudit({ ...auditBase, event: 'feed.org_suspended.denied', outcome: 'denied', organizationId: keyData.organization_id });
                return res.status(403).json({ suspended: true, notice: ORG_SUSPENDED_NOTICE });
            }
        }

        // Cursor. A present-but-non-string `since` (a duplicated param, i.e. an array)
        // is rejected rather than quietly downgraded to "no cursor" — same rule as
        // `target`/`subset`. An EMPTY string IS treated as absent (no cursor -> full
        // window), which is a superset and therefore safe. A non-empty value that is
        // not an ISO-8601 instant is a 400, never a silent empty feed.
        if (req.query.since !== undefined && typeof req.query.since !== 'string') {
            securityAudit({ ...auditBase, event: 'feed.cursor.invalid', outcome: 'denied', organizationId: keyData.organization_id });
            return res.status(400).json({ message: 'Invalid `since` cursor: expected a single ISO-8601 timestamp.' });
        }
        const sinceRaw = queryParam(req, 'since')?.trim() ?? '';
        let since: string | undefined;
        if (sinceRaw) {
            const ms = CURSOR_TIMESTAMP_RE.test(sinceRaw) ? Date.parse(sinceRaw) : NaN;
            if (!Number.isFinite(ms)) {
                securityAudit({ ...auditBase, event: 'feed.cursor.invalid', outcome: 'denied', organizationId: keyData.organization_id });
                return res.status(400).json({ message: 'Invalid `since` cursor: expected an ISO-8601 timestamp.' });
            }
            // Canonicalise before it reaches the .gt() filter. Sub-millisecond
            // precision is lost, which can only WIDEN the window by microseconds
            // (re-sending a row the importer already dedupes) — never skip one.
            since = new Date(ms).toISOString();
        }

        // Cursor validation stays here: it is an HTTP-transport concern with no direct-DB analogue, and it must
        // run before the pull. The accepted key row (its alliance stamp with it): the scope reads no key again
        // (resolveFeedScopeOfKey).
        const out = await serveFeed(keyData, keyData.organization_id, since, {
            client: db.supabase as unknown as FeedGateClient,
            getFeedData: (s2, org, scope) => db.getPublicFeedData(s2, org, scope),
            onTruncated: ({ organizationId, rowCap }) => log.warn(
                'feed response truncated at the row cap — older rows in this window were dropped; a partner that advances its cursor on this response will skip them permanently',
                { organizationId, rowCap },
            ),
        });

        if (!out.ok) {
            if (out.reason === 'rate_limited') {
                securityAudit({ ...auditBase, event: 'feed.rate_limited', outcome: 'rate_limited', scope: 'key', organizationId: keyData.organization_id, retryAfter: out.retryAfter });
                res.setHeader('Retry-After', String(out.retryAfter));
                return res.status(429).json({ message: 'Too many feed requests. Please try again shortly.', retryAfter: out.retryAfter });
            }
            if (out.reason === 'unavailable') {
                return res.status(503).json({ message: 'Feed temporarily unavailable.' });
            }
            // An alliance key with no live agreement (none, unsigned, withdrawn) serves nothing.
            if (out.reason === 'no_agreement') {
                securityAudit({ ...auditBase, event: 'feed.no_agreement.denied', outcome: 'denied', organizationId: keyData.organization_id });
                return res.status(403).json({ message: NO_SHARING_AGREEMENT_WORDS });
            }
            // The 16.0.6 review: the source org switched off the module this feed shares under (Intelligence, or
            // Alliances for an alliance key): nothing served, in words, audited with the module (ids and a word only).
            if (out.reason === 'module_off') {
                securityAudit({ ...auditBase, event: 'feed.module_off.denied', outcome: 'denied', organizationId: keyData.organization_id, module: out.module });
                return res.status(403).json({ message: MODULE_OFF_FEED_WORDS });
            }
            securityAudit({ ...auditBase, event: 'feed.org_inactive.denied', outcome: 'denied', organizationId: keyData.organization_id });
            return res.status(403).json({ message: 'This feed is not active.' });
        }

        return res.status(200).json({ ...out.payload, fetchedAt: new Date().toISOString() });
    } catch (e) {
        log.error('feed error', { err: e });
        return res.status(500).json({ message: "Internal Error" });
    }
}

// =============================================================================
// PUBLIC PREVIEW
// =============================================================================
// GET /api/query?target=public-preview — the admin tab's preview of the org's front door.
// It is `getPublicPageData(slug, { preview: true })`: the SAME projection the anonymous
// reader serves, with `preview` only lifting the OFF gate, so what the admin sees is
// provably what leaves the server once the switch is on. Nothing is assembled client-side
// from the form. The org is the session's (never a query param); the slug is the org row's,
// as resolveContext matched it. Gated on the tab's own permission; never cached — an
// admin previews what they just saved.
export const PUBLIC_PREVIEW_PERMISSION = 'admin:config:branding';

async function handlePublicPreview(req: Request, res: Response) {
    const ctx = await resolveContext(req);
    if (ctx.type !== 'TENANT' || !ctx.organizationId || !ctx.slug) {
        return res.status(403).json({ message: 'Forbidden: Organization context required.' });
    }
    if (ctx.suspended) {
        return res.status(403).json({ suspended: true, notice: ORG_SUSPENDED_NOTICE });
    }

    // The same session resolution as the state subsets: the token, the per-user revocation
    // watermark, same-org membership, the org ban. A preview is an authed read of org
    // config and gets every gate a subset read gets.
    const session = await readSession(req, 'the public preview');
    if (session && sessionRevocation(session).revoked) {
        return res.status(401).json({ message: 'Session expired. Please log in again.', force_logout: true });
    }
    let currentUser = session?.user ?? null;
    if (!currentUser || currentUser.organizationId !== ctx.organizationId) {
        if (currentUser) {
            log.warn('user attempted a public preview on a foreign org', { userId: currentUser.id, userOrganizationId: currentUser.organizationId, targetOrganizationId: ctx.organizationId });
        }
        return res.status(403).json({ message: 'Forbidden: You do not have access to this organization.' });
    }
    const platformRefused = await platformBanRefusal(currentUser.discordId);
    if (platformRefused) return res.status(platformRefused.status).json(platformRefused.body);
    // Everyone is checked.
    {
        let activeBan;
        try {
            activeBan = await db.findActiveBan(ctx.organizationId, { userId: currentUser.id, discordId: currentUser.discordId });
        } catch {
            return res.status(503).json({ code: 'BAN_CHECK_UNAVAILABLE', message: "Couldn't check account status. Try again." });
        }
        if (activeBan) {
            return res.status(403).json({ code: 'ORG_BANNED', message: 'You are banned from this organization.' });
        }
    }
    // The caller's live office grants on top of their role's (the switch read uncached; failed = role only).
    currentUser = await db.resolveActingUser(currentUser);
    if (!callerHasSubsetPermission(currentUser, ctx, PUBLIC_PREVIEW_PERMISSION)) {
        log.warn('public preview permission denied', { userId: currentUser.id, requiredPerm: PUBLIC_PREVIEW_PERMISSION });
        return res.status(403).json({ message: 'Insufficient permissions' });
    }

    const page = await db.getPublicPageData(ctx.slug, { preview: true });
    if (!page) return res.status(404).json({ message: 'Not found' });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(page);
}

// --- MAIN ROUTER ---

export default async function handler(req: Request, res: Response) {
    if (req.method !== 'GET') return res.status(405).json({ message: 'Method not allowed' });

    // Must be a STRING, for the same reason `subset` must be: `?target=a&target=b`
    // makes Express hand back an ARRAY, which matches no `case` below and no enforcement
    // condition either. Today that lands on the 404, but the whole routing decision then
    // rests on `===` against a value whose type was never checked — so guard it
    // explicitly and answer 400 rather than let a shape-confused request pick a path.
    const target = typeof req.query.target === 'string' ? req.query.target : undefined;
    if (req.query.target !== undefined && target === undefined) {
        return res.status(400).json({ message: 'Invalid target' });
    }

    // Force logout + the maintenance close on authenticated data queries. initial-state is not here: it always answers, so the
    // frontend can boot and draw the closed page or the login (handleInitialState decides its own). `feed` is included: it is org
    // data served over the API-key mechanism, and it sat outside this block entirely — so a maintenance window that stopped every
    // dashboard read left federation happily shipping intel out of the platform. `public-preview` is an authed tenant read like
    // `state` and sits under the same enforcement: the force-logout watermark and a maintenance window cover it. The state read
    // reads the session whatever its org lookup finds (handleState), so with a session cookie its read starts here, beside the
    // settings read and the org lookup, and handleState takes it where it read it before. A refusal before that (the force-logout
    // watermark, the close, a suspended org) answers without waiting for it and never takes it: dropped unread, its rejection held
    // (startSessionMember). Nothing starts for a request that would not have read it: no cookie, another target, or a subset
    // handleState refuses before its read (not one string).
    let startedSession: StartedSession | undefined;
    if (target === 'state' || target === 'feed' || target === 'public-preview') {
        const token = sessionTokenOf(req.headers);
        if (target === 'state' && token && (req.query.subset === undefined || typeof req.query.subset === 'string')) {
            startedSession = startSessionMember(token);
        }
        // The cached settings read never throws, and it keeps the last known watermark and window through a failure.
        const platformSettings = await db.getPlatformSettings();

        // Force logout: the platform admin needs to revoke compromised sessions without taking the entire platform offline.
        if (platformSettings?.force_logout_timestamp && token) {
            const decoded = verifyToken(token);
            if (decoded && evaluateSessionRevocation(tokenIssuedAt(decoded), { forceLogoutTimestamp: platformSettings.force_logout_timestamp }).revoked) {
                return res.status(401).json({ message: 'Session expired. Please log in again.', force_logout: true });
            }
        }

        // The close: a platform-wide one covers everything; a tenants-only one leaves the landing page and the portal.
        // The feed is ALWAYS tenant data whatever host it was addressed to (its org comes from the key, not the Host
        // header), so it blocks under either scope, and it has no session token, so nothing passes for it.
        // A context that cannot be resolved is closed with the rest: a failed org lookup must not step round the close.
        const nowMs = Date.now();
        if (maintenancePhase(platformSettings, nowMs) === 'closed') {
            let outsideTheClose = false;
            if (maintenanceScopeOf(platformSettings) !== 'platform_wide' && target !== 'feed') {
                // The landing page and the portal are told by the host alone (lib/platformHost.ts reads nothing), so a held tab
                // on a tenant is answered at once, never after an org lookup against a database that is moving.
                outsideTheClose = platformHostOf(requestHostOf(req)) !== null;
            }
            // Who passes is one answer, shared with the dispatcher.
            if (!outsideTheClose && !(await passesMaintenance(token))) {
                return res.status(503).json(closedRefusal(platformSettings, nowMs));
            }
        }
    }

    try {
        switch (target) {
            case 'config': return handleRetiredConfig(res);
            case 'manifest': return await handleManifest(req, res);
            // The boot's reads are not retried (fail fast); its bundle's are (retryReadsFromHere).
            case 'initial-state': return await withFastFailReads(() => handleInitialState(req, res));
            case 'state': return await handleState(req, res, startedSession);
            case 'feed': return await handleFeed(req, res);
            case 'public-preview': return await handlePublicPreview(req, res);
            default: return res.status(404).json({ message: 'Unknown query target' });
        }
    } catch (error: any) {
        log.error('error handling query target', { target, err: error });
        // Don't echo raw error.message to the client (it can disclose internals);
        // the real error is logged above.
        return res.status(500).json({ message: 'Internal Server Error' });
    }
}
