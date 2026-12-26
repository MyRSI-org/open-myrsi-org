// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { getWikiPages, getWikiPageDetail, readWikiExportPages } from '../lib/db/wiki';
import { unitTree, readWeekEvents } from '../lib/db/events';
import { readWeekOperations } from '../lib/db/opSearch';
import { readWeekUnit, readWeekUnitMembers } from '../lib/db/week/scope';
import { readWeekOwed } from '../lib/db/week/owed';
import { runWeek } from '../lib/db/week/run';
import { readOpenActionsStrict } from '../lib/db/notifications';
import { readOwnWeekDays } from '../lib/db/memberProfiles';
import { resolveRefs, assertLinkTargets, projectDocsForReader, wikiPageReadable, readableWikiPageIds, readWikiDeletePreview, readWikiLinkTargets } from '../lib/db/wikiLinks';
import { readWikiClassifyPreview } from '../lib/db/wikiClassify';
import { readWikiWanted, readWikiBacklinks } from '../lib/db/wikiHome';
import {
    markWikiPage, unmarkWikiPage, markWikiPageChecked, staleNoticeAudience, readStaleReasons, wikiStaleOnDelete, wikiStaleOnReclassify, wikiStaleOnFailedOpen,
} from '../lib/db/wikiMarks';
import { readWikiPath, setWikiPathStep } from '../lib/db/wikiPaths';
import { readWikiDrafts, saveWikiDraft, discardWikiDraft, readWikiEditors, heartbeatWikiEdit, endWikiEdit } from '../lib/db/wikiDrafts';
import {
    listApiKeys, getTrustedFeeds, getSecurityClearances, getLimitingMarkers,
    getServiceTypes, getIntelSharingConfig,
} from '../lib/db/system';
import {
    getHRApplications, getJobPostings, getHRInterviewTemplates, getPersonnelPositions,
} from '../lib/db/hr';
import { getAdmins, syncAllMemberRoles, readRosterWindow, readRosterCountWindow } from '../lib/db/users';
import { readCarrierConfig } from '../lib/carrierConfig';
import { contextForOrg, contextAndEnforcementForOrg } from '../lib/context';
import { getOrgEnforcement, orgEnforcementFromRow } from '../lib/db/organizations';
import { readRequestFacts } from '../lib/db/opSignal';
import { getRadioStatus, moveMembers, reportOwnVoiceChannel, readLiveKitRooms, leaseVoice, endVoiceLease, setListen, callReach, callNet, authorizeRoomForUser } from '../lib/radio';
import { hearableNets, listVoiceNets, ledUnitIds, commsUnitLeadCovers, netNameOfRoom } from '../lib/db/commsHear';
import {
    readLiveLeaseSet, renewLeases, replaceLeases, endLeases, unitsOfMembers, createMoves, answerMove, countOnNet, createNetCall, getVoiceInbox,
} from '../lib/db/commsVoice';
import { getCommsBoard } from '../lib/db/commsBoard';
import { setVoiceChannel } from '../lib/db/users';
import { listNetsForEditor, createStandingNet, updateNet, reorderStandingNets, deleteStandingNet, setNetAccess, checkStartNet } from '../lib/db/comms';
import { deriveCommsCensus, probeCommsTables, commsCensusStep } from '../lib/db/uplift/steps/comms';
import { signalOperatorRemovedStep } from '../lib/db/uplift/steps/eamNotes';
import { getStarCommsStatus, getStarCommsRoster, setStarCommsOperation } from '../lib/starcomms';
import { getDutyReading, getDutyBoard, assertUserInOrg, reconcileDutyFlags, reconcileDutyMode, getDutyModePreview, readWeekShift } from '../lib/db/duty';
import { assertElementInOrg, elementIdsOfShifts, afterMembershipsEnded, readBoardElements, dissolveCrewsForMode, leaveCrewOnDemote, standDownCrewByOfficer } from '../lib/db/dutyCrews';
import { heldElementBookings, assertHullInOrg, extendElementBooking } from '../lib/db/fleetBookings';
import { listOverdueIssuances, assertQmOperationInOrg } from '../lib/db/quartermaster';
import { listPendingLedgerEntries, listReceivables, transferFunds } from '../lib/db/finances';
import { postLedgerEntry, markReceivablePaid, withdrawReceivable, closeFinanceWork } from '../lib/db/ledgerSpine';
import { readSettlementInputs, getSettlementPreview, settleOperation, resolvePayoutsOwedIfDone } from '../lib/db/settlement';
import { readSplitBasis, readSplitSettings } from '../lib/db/splitBasis';
import { redactLedgerForViewer, redactLedgerEntryForViewer, assertLedgerFilterForViewer } from '../lib/db/ledgerRedaction';
import { getReleaseBriefing, ackRelease } from '../lib/db/releaseNotices';
import { isModuleSwitchOn } from '../lib/db/common';
import { mayActForOrg, orgSellingOn, orgDefaultAccountId, orgTradeState } from '../lib/db/marketplace/sides';
import { createOrgListing, updateOrgListing } from '../lib/db/marketplace/orgListings';
import { readShelf } from '../lib/db/marketplace/reads/shelf';
import { readListing, visibleListing } from '../lib/db/marketplace/reads/listing';
import { readTraderRecord } from '../lib/db/marketplace/reads/traderRecord';
import { facesFor } from '../lib/db/marketplace/reads/traders';
import { readContracts, partyContract } from '../lib/db/marketplace/reads/contracts';
import { readContractPage } from '../lib/db/marketplace/reads/contractPage';
import { readThread } from '../lib/db/marketplace/reads/thread';
import { readOrgTrades } from '../lib/db/marketplace/reads/orgTrades';
import { readGuestLabels } from '../lib/db/guestLabels';
import { projectOperationsForReader, guestIdsForReader, resolveGuestKeys, withGuestTargets, assertGuestNotClient, opNetSharing, opNetPresenceFor, opNetIdentitiesForReader, guestKeysInAnswer } from '../lib/db/opGuests';
import { writeReleaseNotices, readStoredNotices, countOwedRows, toReleaseNoticeRow, clientRoleHoldsPermission } from '../lib/db/uplift/notices';
import { dutyStep } from '../lib/db/uplift/steps/duty';
import { assertWatchInOrg, releaseWatchesOf, oweWatchGaps, tellWatchGap, resolveWatchGap, settleEndedWatches, liveShiftHolders, readHolders, addWatches, repeatWatchWeek, removeWatch, claimWatch, dropWatch } from '../lib/db/dutyWatches';
import { getDutyCover, readMyWatch, readWeekDutyMode, readWeekWatches } from '../lib/db/dutyCover';
import { readWeekElections, readWeekBills, readWeekMotions, readWeekTerms, readWeekOwedVotes } from '../lib/db/government/reads/lists';
import { readWeekEras } from '../lib/db/eras';
import { readWeekHangarBookings, readWeekLoansOut, readWeekLentToYou, readWeekLoans, weekBookingsOn, lentToYouRows, readWeekWindowBookings, weekBookingsAmong } from '../lib/db/fleetReads';
import { readWeekCalendarBookings } from '../lib/db/fleetReadiness';
import { readLiveHullsByIds } from '../lib/db/fleetFilters';
import { readWeekLearningRuns, readWeekIntakes } from '../lib/db/academy/reads/common';
import { readWeekRuns, readWeekHeldRuns } from '../lib/db/academy/reads/runs';
import { readWeekMyInterviews, readWeekAllInterviews } from '../lib/db/peopleOpsReads/interviews';
import { readWeekOrgOnboarding } from '../lib/db/peopleOpsReads/onboarding';
import { readWeekOwnInterviews } from '../lib/db/hr';
import { readWeekOnboarding } from '../lib/db/memberRecord';
import { readWeekMilestones } from '../lib/db/marketplace/reads/contracts';
import { releaseWatchesOnLeaving } from '../lib/db/dutyWatches';
import { awayWatchCount, readAwaySpellsOf } from '../lib/db/absences';
import { fileSupportReport } from '../lib/db/support/file';
import { readMyReports, mergedStates } from '../lib/db/support/mine';
import { readSupportReport } from '../lib/db/support/detail';
import { readTriageLanes } from '../lib/db/support/queue';
import { assertReportInOrg } from '../lib/db/support/triage';
import { triageHolders, oweReport } from '../lib/db/support/notices';
import { supportMemberGone } from '../lib/db/support/gone';
import type { UpliftDb } from '../lib/db/uplift/types';
import { usersHoldingPermission, userHoldsPermission, rolesHoldingPermission, liveMembersOnRoles } from '../lib/db/permissionHolders';
import {
    sendEam, standDownEam, eamReach, eamAudienceRoles, resolveEamPing, getLiveEamsFor, getEamFor, ackEam, recordEamReceipt,
    listEamLog, getEamDelivery, getEamThread, recordEamPushOutcomes,
} from '../lib/db/eam';
import { readOrgAppUrl, postNoticeToRoom, postAnnouncementToRoom } from '../lib/db/notificationRooms';
import { messageMembersByDiscord } from '../lib/db/notificationDm';
import { sendDiscordDirectMessage } from '../lib/discord';
import { loadGrantMatrix, getRoleDetails, getRolesOverview, previewRolePermissions, testRoleChange, updateRolePermissions } from '../lib/db/rolesEditor';
import { getActiveTenantNotices, getResolvedIncidents, getPlatformNoticesSubset, readNoticeOrgFacts } from '../lib/db/tenantNotices';
import { vacateAllPositions } from '../lib/db/government/internal';
import { createGovernmentPosition, updateGovernmentPosition } from '../lib/db/government/structure';
import { countEmergencySenders, censusOffices } from '../lib/db/uplift/steps/roles';
import { departedSeatIds, endDepartedSeats } from '../lib/db/uplift/steps/government';
import { listPlaces, listActivePlaces, countArchivedPlaces, getPlace, assertPlaceLive, createPlace, updatePlace, archivePlace, restorePlace } from '../lib/db/places';
import { createFleetBooking, cancelFleetBooking, releaseFleetBooking, releaseOperationBookings, cancelHullBookings, cancelOwnerHullBookings } from '../lib/db/fleetBookings';
import { updateUserShip, removeUserShip, getFleetState, getUserShipById, getFleetGroupById, assignShipToGroup } from '../lib/db/fleet';
import { readOrgHulls, readMemberHulls, readHull } from '../lib/db/fleetFilters';
import { registerHull, setClaimLevel, updateHull, setCondition, moveBerth, setCover, setMarkers, retireHull, removeHulls } from '../lib/db/fleetRegister';
import { requestBooking, answerBooking, askClaim } from '../lib/db/fleetRequests';
import { createBerth, updateBerth, deleteBerth, readBerths } from '../lib/db/fleetBerths';
import { readHangar, readRegister, readHullRecord, readGroups, readBookings, readWindowBookings, readEndedLoanHolds } from '../lib/db/fleetReads';
import { readReadiness, readCalendar, readMaintenance } from '../lib/db/fleetReadiness';
import { readHullHistory } from '../lib/db/fleetHistory';
import { issueLoan, returnLoan, extendLoan, nudgeLoan, nameBorrower, assertLoanInOrg, assertBorrowerInOrg, endLoanBeforeRemoval } from '../lib/db/fleetLoans';
import { readOpenLoan, readOpenLoansOf, readHullsByIds, loadHullForWrite } from '../lib/db/fleetFilters';
import { readLoans } from '../lib/db/fleetReads';
import { assertHullLoanTerm, readLendPartners, readPartnerHulls, nameFlyer } from '../lib/db/alliances/hullLoans';
import { tellPartnerLoan, tellFlyerNamed } from '../lib/db/alliances/notices';
import { readClaimDays, openInsuranceClaim } from '../lib/db/fleetInsurance';
import { raiseRepair, takeRepair, assignRepair, updateRepair, askRepairParts, closeRepair, withdrawRepair, assertRepairInOrg, assertRepairAssignee, writeRepair, withdrawRepairBeforeRemoval, returnGoneAssigneeRepairs, hasLiveRepair } from '../lib/db/fleetRepairs';
import { setRepairAccount, closeRepairAndCharge, sendRepairCharge, readRepairCharges, readAccountNames, readActiveAccounts } from '../lib/db/fleetMoney';
import { readRepairs } from '../lib/db/fleetRepairReads';
import { assertNoLoanBar } from '../lib/db/fleetBookings';
import {
    createDiagram, renameDiagram, archiveDiagram, saveTemplate, addElement, updateElement, removeElement, placeNode, moveNode, clearNode, setNodeWant,
    assertDiagramInOrg, assertElementInDiagram, assertNodeInOrg, assertDiagramGroupInOrg, clearHullFromDiagrams, operationReadInFull,
    attachDiagram, bookDiagram, diagramHeartbeat, endDiagramEdit, readDiagramEditors,
} from '../lib/db/fleetDiagrams';
import { readDiagramLibrary, readDiagram, projectedOperations, assessDiagram } from '../lib/db/fleetDiagramReads';
import { liveSuspensionEndsAt } from '../lib/db/sanctions';
import { deleteWarehouseStock, deleteWarehouseCatalogItem } from '../lib/db/warehouse';
import { derivePlacePins, writePlacePins, placePinsStep } from '../lib/db/uplift/steps/places';
import { deriveCommodityMatches, commodityMatchesStep } from '../lib/db/uplift/steps/commodities';
import { tickElections, readClockRow, countStandingCandidates, standingCandidateUserIds, countElection, tellOwedForElection, conflictedCandidateUserIds } from '../lib/db/government/electionClock';
import {
    getElectionsState, createElection, updateElection, advanceElection, declareCandidacy, withdrawCandidacy, castElectionVote,
    callByElection, cancelElection, voidElection, certifyElection, listOpenElectionIdsForPosition, closeElectionWork,
} from '../lib/db/government/elections';
import { unseatableWinners, readLiveSeats, permanentlyBannedAmong } from '../lib/db/government/internal';
import { tickMotions, tickBills, tickOrders, tickTerms, unvotedChamber } from '../lib/db/government/govClock';
import { probeDue } from '../lib/db/government/dueProbe';
import { tickJustice } from '../lib/db/government/justice/clock';
import { readGovernmentFloor } from '../lib/db/government/reads/overview';
import { readGovChangedForMe } from '../lib/db/government/reads/citizen';
import { concludeLegislationVote, vetoLegislation, startMotionVote, closeMotion, cancelMotion, withdrawMotion } from '../lib/db/government/legislation';
import { touchGovernmentClock, pauseGovernmentClock, closeGovernmentNoticesOnSwitchOff } from '../lib/db/sweeps/watch';
import { countPastWindows, pastWindowsStep } from '../lib/db/uplift/steps/governmentWindows';
import { reactivateUser, deleteSelf, checkDeleteSelf, getUserForRecord, getClearanceHistory, getReputationHistoryForUser } from '../lib/db/users';
import { getPersonnelRecord, getPersonnelHistoryPage } from '../lib/db/memberRecord';
import { updateMyProfile, clearProfileField, deleteProfile } from '../lib/db/memberProfiles';
import { assertUnitDetailsEditor, updateUnitDetails, awardCommendation, revokeCommendation, bulkAwardCommendation, assertUnitAccess, getUnitLeaderId } from '../lib/db/system';
import type { User } from '../types';
import type { GovTick } from '../lib/sweeps';
import {
    getCourseDetail, getSessionDetail, getCatalogCourse,
    reportCertificationHolders, getMyAcademySchedule, reportCompletions, reportCourseActivity, reportMemberTranscript, listEnrollmentRequests, getMyEnrollmentRequests,
} from '../lib/db/academy';
import { courseOfSession, academyManagers, liveNonClients, readPendingAsks, closePendingAsks, approveAsksOnRun, resolveAwardOwed } from '../lib/db/academy/notices';
import { academyMemberGone } from '../lib/db/academy/gone';
import { readPrefsFor, readOwnSettings, setOwnPrefs, setQuietHours, notificationSettingsMemberGone, readOrgHasBot } from '../lib/db/notificationPrefs';
import { allianceSignHolders, allianceManageHolders, liveNonClientsOf } from '../lib/db/alliances/notices';
import {
    readDiplomacyRoleId, messageAudience, ourConversationIdsWith, conversationStillHeld,
    assertConversationInOrg, claimConversation, handConversation, markReadBy, assertMayWrite,
} from '../lib/db/alliances/inbox';
import { nudgeAllianceRequest } from '../lib/db/alliances/requests';
import { tellReadingDue, tellTermsChanged } from '../lib/db/alliances/notices';
import * as terms from '../lib/db/alliances/terms';
import { allianceMemberGone, allianceOrgGone } from '../lib/db/alliances/gone';
import { deleteConversation, deleteDiplomaticMessage, markConversationRead, sendDiplomaticMessage } from '../lib/db/diplomacy';
import * as l8Caution from '../lib/db/alliances/reads/cautionPartner';
import * as l8Common from '../lib/db/alliances/reads/common';
import * as l8Sight from '../lib/db/alliances/reads/intelSight';
import {
    readAcademyLearning, readAcademyCatalogue, readAcademyCourse, readAcademyEnrolment, readAcademyInstruction, readAcademyCourses,
    readAcademyRuns, readAcademyRun, readAcademySignoff, readAcademyRecords, readAcademyTranscript, readOpeningRemedies,
} from '../lib/db/academy/reads/index';

/** A handle that throws if any query is ever built — the org guard must fire before it. */
const noDb = { from: () => { throw new Error('no DB in this test'); } } as unknown as UpliftDb;

const ISO = '2026-09-23T00:00:00.000Z';
/** A Government tick for an org that is not there. */
const noOrgTick = (job: GovTick['job'] = 'government_windows'): GovTick => ({
    organizationId: undefined as unknown as string, job, nowIso: ISO, watchingSince: ISO, firstWatchedAt: ISO, deadlineMs: 0, log: () => {},
});

// Regression guard for the cross-tenant FAIL-OPEN class.
//
// The server uses the Supabase service-role key (RLS bypassed), so app-level
// org scoping is the only boundary. These org-scoped READ helpers historically
// used `if (organizationId) query = query.eq('organization_id', ...)` with no
// else, so an undefined org dropped the filter and returned EVERY tenant's rows.
// That shape caused the original warrant/intel leak and the getAllSettings boot
// leak. Each must now THROW on a missing org (the guard runs before any DB call,
// so no live Supabase is needed). Mirrors deleteOrgScoping.test.ts.
describe('org-scoped readers require organizationId (fail closed)', () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['listApiKeys', () => listApiKeys(undefined)],
        // The live minute pass's one org-row read and the rule it shares with the dispatcher's enforcement read.
        ['contextForOrg', () => contextForOrg(undefined as unknown as string)],
        ['contextAndEnforcementForOrg', () => contextAndEnforcementForOrg(undefined as unknown as string)],
        ['getOrgEnforcement', () => getOrgEnforcement(undefined as unknown as string)],
        // A request signal's addressees are read in the signal's org alone.
        ['readRequestFacts', () => readRequestFacts(undefined as unknown as string, 'SR-1')],
        ['orgEnforcementFromRow', () => orgEnforcementFromRow(undefined as unknown as string, { suspended_at: null, over_cap_grace_until: null, member_count: 1, pricing_tier: 'free' })],
        ['getTrustedFeeds', () => getTrustedFeeds(undefined)],
        ['getSecurityClearances', () => getSecurityClearances(undefined)],
        ['getLimitingMarkers', () => getLimitingMarkers(undefined)],
        ['getServiceTypes', () => getServiceTypes(undefined)],
        ['getIntelSharingConfig', () => getIntelSharingConfig(undefined)],
        ['getHRApplications', () => getHRApplications(undefined)],
        ['getJobPostings', () => getJobPostings(undefined)],
        ['getHRInterviewTemplates', () => getHRInterviewTemplates(undefined)],
        ['getPersonnelPositions', () => getPersonnelPositions(undefined)],
        ['getAdmins', () => getAdmins(undefined)],
        ['syncAllMemberRoles', () => syncAllMemberRoles(undefined)],
        ['listOverdueIssuances', () => listOverdueIssuances(undefined)],
        // The week: My unit's tree and members, the owed tag, the declared week, the read itself.
        ['unitTree', () => unitTree(undefined as unknown as string, 1)],
        ['readWeekUnit', () => readWeekUnit(undefined as unknown as string, { id: 1, permissions: ['user:view:roster'] })],
        ['readWeekUnitMembers', () => readWeekUnitMembers(undefined as unknown as string, 1, { id: 1, name: 'A', unitIds: [1] }, 9)],
        ['readWeekOwed', () => readWeekOwed(undefined as unknown as string, 1, new Set(['operation']))],
        ['readOpenActionsStrict', () => readOpenActionsStrict(undefined as unknown as string, 1)],
        ['readOwnWeekDays', () => readOwnWeekDays(undefined as unknown as string, 1)],
        ['readWeekOperations', () => readWeekOperations(undefined as unknown as string, { id: 1 } as never, { scope: 'org', from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200, unitIds: null, clientRoleId: 9 })],
        ['readWeekEvents', () => readWeekEvents(undefined as unknown as string, { id: 1 }, { scope: 'org', from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200, unitIds: null, clientRoleId: 9 })],
        ['runWeek', () => runWeek({ organizationId: undefined as unknown as string, viewer: { id: 1 } as never, scope: 'mine', window: { zone: 'UTC', from: '', to: '', startsMs: 0, endsMs: 0 }, zoneSource: 'utc', kinds: null, also: [], maps: {} as never })],
        ['getCourseDetail', () => getCourseDetail(undefined as unknown as string, 'c1')],
        ['getSessionDetail', () => getSessionDetail(undefined as unknown as string, 's1', 1, true, true)],
        ['getCatalogCourse', () => getCatalogCourse(undefined as unknown as string, 'c1')],
        ['reportCertificationHolders', () => reportCertificationHolders(undefined as unknown as string, 1)],
        // This list is HAND-MAINTAINED — it cannot detect a new reader on its own,
        // so every academy read added must be added here in the same change.
        ['getMyAcademySchedule', () => getMyAcademySchedule(undefined as unknown as string, 1)],
        ['reportCompletions', () => reportCompletions(undefined as unknown as string)],
        ['reportCourseActivity', () => reportCourseActivity(undefined as unknown as string)],
        ['reportMemberTranscript', () => reportMemberTranscript(undefined as unknown as string, 1)],
        ['listEnrollmentRequests', () => listEnrollmentRequests(undefined as unknown as string)],
        ['getMyEnrollmentRequests', () => getMyEnrollmentRequests(undefined as unknown as string, 1)],
        // The notices module's readers and the leaving close (lib/db/academy/notices.ts, gone.ts).
        ['courseOfSession', () => courseOfSession(undefined as unknown as string, 's1')],
        ['academyManagers', () => academyManagers(undefined as unknown as string)],
        ['liveNonClients', () => liveNonClients(undefined as unknown as string, [1])],
        ['readPendingAsks', () => readPendingAsks(undefined as unknown as string, { studentId: 1 })],
        ['closePendingAsks', () => closePendingAsks(undefined as unknown as string, { studentId: 1 }, false)],
        ['approveAsksOnRun', () => approveAsksOnRun(undefined as unknown as string, 's1', [1], 1)],
        ['resolveAwardOwed', () => resolveAwardOwed(undefined as unknown as string, { memberId: 1 }, { by: 'system', reason: 'closed' })],
        ['academyMemberGone', () => academyMemberGone(undefined as unknown as string, 1)],
        // The member's own notification settings (lib/db/notificationPrefs.ts).
        ['readPrefsFor', () => readPrefsFor(undefined as unknown as string, [1])],
        ['readOwnSettings', () => readOwnSettings(undefined as unknown as string, { id: 1 })],
        ['setOwnPrefs', () => setOwnPrefs(undefined as unknown as string, 1, { push_trade: false })],
        ['setQuietHours', () => setQuietHours(undefined as unknown as string, 1, null)],
        ['notificationSettingsMemberGone', () => notificationSettingsMemberGone(undefined as unknown as string, 1)],
        // A member's own Discord (the org's bot, its private messages).
        ['readOrgHasBot', () => readOrgHasBot(undefined as unknown as string)],
        ['messageMembersByDiscord', () => messageMembersByDiscord(undefined as unknown as string, 'work', { title: 'T', link: null, source: null, type: 't' }, [1], new Map())],
        ['sendDiscordDirectMessage', () => sendDiscordDirectMessage(undefined as unknown as string, '100000000000000001', null, { content: 'T' })],
        // The Alliances notices' and inbox's readers, the nudge and the two inbox deletes (lib/db/alliances/*, diplomacy.ts).
        ['allianceSignHolders', () => allianceSignHolders(undefined as unknown as string)],
        ['allianceManageHolders', () => allianceManageHolders(undefined as unknown as string)],
        ['liveNonClientsOf', () => liveNonClientsOf(undefined as unknown as string, [1])],
        ['readDiplomacyRoleId', () => readDiplomacyRoleId(undefined as unknown as string)],
        ['messageAudience', () => messageAudience(undefined as unknown as string, 'c1')],
        ['ourConversationIdsWith', () => ourConversationIdsWith(undefined as unknown as string, 'p1')],
        ['conversationStillHeld', () => conversationStillHeld(undefined as unknown as string, 'c1')],
        ['nudgeAllianceRequest', () => nudgeAllianceRequest('a1', undefined as unknown as string)],
        ['deleteConversation', () => deleteConversation(undefined as unknown as string, 'c1')],
        ['deleteDiplomaticMessage', () => deleteDiplomaticMessage('m1', undefined as unknown as string)],
        // The clock's per-org tick, the reading-due notice, a member gone and an org gone.
        ['tellReadingDue', () => tellReadingDue(undefined as unknown as string, { readingId: 'r1', setByUserId: 1 })],
        ['allianceMemberGone', () => allianceMemberGone(undefined as unknown as string, 1)],
        ['allianceOrgGone', () => allianceOrgGone(undefined as unknown as string)],
        // The inbox's writers and the cold limit, our reading.
        ['assertConversationInOrg', () => assertConversationInOrg(undefined as unknown as string, 'c1')],
        ['claimConversation', () => claimConversation(undefined as unknown as string, 'c1', 1)],
        ['handConversation', () => handConversation(undefined as unknown as string, 'c1', 2, 1)],
        ['markReadBy', () => markReadBy(undefined as unknown as string, 'c1', 1)],
        ['assertMayWrite', () => assertMayWrite(undefined as unknown as string, 'p1')],
        ['markConversationRead', () => markConversationRead(undefined as unknown as string, 'c1', 1)],
        ['sendDiplomaticMessage', () => sendDiplomaticMessage(undefined as unknown as string, 'p1', 1, 'x', 'hello')],
        // Terms' writers and readers (lib/db/alliances/terms.ts, notices.ts).
        ...(() => {
            const none = undefined as unknown as string;
            const p = '00000000-0000-4000-8000-000000000002';
            return [
                ['proposeTerm', () => terms.proposeTerm(none, { partnerOrgId: p, kind: 'written', body: 'x' }, 1)],
                ['acceptTerm', () => terms.acceptTerm(none, p, 1)],
                ['declineTerm', () => terms.declineTerm(none, p, 1)],
                ['dropTerm', () => terms.dropTerm(none, p, 1)],
                ['withdrawWrittenTerm', () => terms.withdrawWrittenTerm(none, p, 1)],
                ['termContextOf', () => terms.termContextOf(none)],
                ['assertScopeInOrg', () => terms.assertScopeInOrg(none, { pageIds: [p] })],
                ['termInForce', () => terms.termInForce(none, p, 'joint_ops')],
                ['partnersWithTerm', () => terms.partnersWithTerm(none, 'joint_ops', 'granted')],
                ['partnersWithTermBoth', () => terms.partnersWithTermBoth(none, 'joint_ops')],
                ['alliesLiveAmong', () => terms.alliesLiveAmong(none, [p])],
                ['proposedTermIdsFrom', () => terms.proposedTermIdsFrom(none, p)],
                ['tellTermsChanged', () => tellTermsChanged(none, { termId: p, allianceId: p, partnerOrgId: p, outcome: 'accepted', actorUserId: 1 })],
            ] as Array<[string, () => Promise<unknown>]>;
        })(),
        // The Academy's eleven reads and the openings' remedy.
        ...(() => {
            const none = undefined as unknown as string;
            const v = { userId: 1, permissions: ['academy:manage'] };
            const id = '00000000-0000-4000-8000-000000000001';
            return [
                ['readAcademyLearning', () => readAcademyLearning(none, 1)],
                ['readAcademyCatalogue', () => readAcademyCatalogue(none, 1, { limit: 10, after: null, q: null, delivery: null })],
                ['readAcademyCourse', () => readAcademyCourse(none, v, id)],
                ['readAcademyEnrolment', () => readAcademyEnrolment(none, v, id)],
                ['readAcademyInstruction', () => readAcademyInstruction(none, v)],
                ['readAcademyCourses', () => readAcademyCourses(none, v, { limit: 10, stage: null, access: null, q: null, sort: 'title', after: null })],
                ['readAcademyRuns', () => readAcademyRuns(none, v, { tab: 'upcoming', courseId: null, limit: 10, after: null })],
                ['readAcademyRun', () => readAcademyRun(none, v, id, { after: null })],
                ['readAcademySignoff', () => readAcademySignoff(none, v)],
                ['readAcademyRecords', () => readAcademyRecords(none, { cert: null, unitId: null, lackingAfter: null, due: null, dueAfter: null })],
                ['readAcademyTranscript', () => readAcademyTranscript(none, v, 1)],
                ['readOpeningRemedies', () => readOpeningRemedies(none, [])],
            ] as Array<[string, () => Promise<unknown>]>;
        })(),
        // These prove a missing org still throws rather than reading as an empty roster.
        ['getDutyReading', () => getDutyReading(undefined as unknown as string)],
        ['getDutyBoard', () => getDutyBoard(undefined as unknown as string, { permissions: [] })],
        ['assertUserInOrg', () => assertUserInOrg(undefined as unknown as string, 1)],
        ['reconcileDutyFlags', () => reconcileDutyFlags(undefined as unknown as string)],
        // The crew readers, the board's elements, the mode flip and its preview, the element hull. A missing org
        // must throw before any read (the service-role key would read or write every tenant's crews).
        ['reconcileDutyMode', () => reconcileDutyMode(undefined as unknown as string)],
        ['getDutyModePreview', () => getDutyModePreview(undefined as unknown as string)],
        ['assertElementInOrg', () => assertElementInOrg(undefined as unknown as string, 'c0c0c0c0-0000-4000-8000-000000000001')],
        ['elementIdsOfShifts', () => elementIdsOfShifts(undefined as unknown as string, ['s1'])],
        ['afterMembershipsEnded', () => afterMembershipsEnded(undefined as unknown as string, ['c0c0c0c0-0000-4000-8000-000000000001'], new Date().toISOString())],
        ['readBoardElements', () => readBoardElements(undefined as unknown as string, { id: 1, permissions: [] }, [{ id: 's1', user_id: 1, capability: null, ends_at: new Date().toISOString() }], new Set(), 1)],
        ['dissolveCrewsForMode', () => dissolveCrewsForMode(undefined as unknown as string)],
        ['leaveCrewOnDemote', () => leaveCrewOnDemote(undefined as unknown as string, 1)],
        ['standDownCrewByOfficer', () => standDownCrewByOfficer({ organizationId: undefined as unknown as string, elementId: 'x', actorId: 1 })],
        ['heldElementBookings', () => heldElementBookings(undefined as unknown as string, ['c0c0c0c0-0000-4000-8000-000000000001'])],
        ['assertHullInOrg', () => assertHullInOrg(undefined as unknown as string, 1, 1)],
        // The cover reader, the board's own watch, the release on away and leaving, the gap and its resolves, and every
        // watch writer: a missing org throws before any read or write.
        ['getDutyCover', () => getDutyCover(undefined as unknown as string, { id: 1, permissions: ['user:toggle_duty'] }, { clientRoleId: 1 })],
        ['readMyWatch', () => readMyWatch(undefined as unknown as string, 1, 1)],
        // The week's duty kinds: the mode, the slots, the viewer's own shift.
        ['readWeekDutyMode', () => readWeekDutyMode(undefined as unknown as string)],
        ['readWeekWatches', () => readWeekWatches(undefined as unknown as string, 1, { scope: 'org', from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200, unitIds: null, clientRoleId: 9 })],
        ['readWeekShift', () => readWeekShift(undefined as unknown as string, 1, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', nowMs: 0 })],
        // The week's Government and era legs.
        ['readWeekElections', () => readWeekElections(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekBills', () => readWeekBills(undefined as unknown as string, { id: 1, permissions: [] }, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200, ids: null })],
        ['readWeekMotions', () => readWeekMotions(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200, ids: null })],
        ['readWeekTerms', () => readWeekTerms(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200, nowMs: 0, userId: null })],
        ['readWeekOwedVotes', () => readWeekOwedVotes(undefined as unknown as string, 1)],
        ['readWeekEras', () => readWeekEras(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekHangarBookings', () => readWeekHangarBookings(undefined as unknown as string, { id: 1, permissions: [] } as never, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', clientRoleId: 9 })],
        ['readWeekCalendarBookings', () => readWeekCalendarBookings(undefined as unknown as string, { id: 1, permissions: [] } as never, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', clientRoleId: 9 })],
        ['weekBookingsOn', () => weekBookingsOn(undefined as unknown as string, { id: 1, permissions: [] } as never, [{ id: 1, mine: true } as never], { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z' })],
        // The org's bookings read the window first: the window's read, the hulls it names, the shared tail.
        ['readWeekWindowBookings', () => readWeekWindowBookings(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z' })],
        ['readLiveHullsByIds', () => readLiveHullsByIds(undefined as unknown as string, [1])],
        ['weekBookingsAmong', () => weekBookingsAmong(undefined as unknown as string, { id: 1, permissions: [] } as never, [{ id: 1, mine: true } as never], [{ id: 'b', user_ship_id: 1, holder_kind: 'element', holder_id: 'h', starts_at: '2026-11-24T00:00:00.000Z', ends_at: '2026-11-24T01:00:00.000Z', state: 'held', requested_until: null, created_by: 1 }])],
        ['readWeekLoansOut', () => readWeekLoansOut(undefined as unknown as string, { id: 1, permissions: [] } as never, { clientRoleId: 9, nowMs: 0 })],
        ['readWeekLentToYou', () => readWeekLentToYou(undefined as unknown as string, { id: 1, permissions: [] } as never, { clientRoleId: 9, nowMs: 0 })],
        ['lentToYouRows', () => lentToYouRows(undefined as unknown as string, { id: 1, permissions: [] } as never, 9, false, 0)],
        ['readWeekLoans', () => readWeekLoans(undefined as unknown as string, { id: 1, permissions: [] } as never, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', carry: true, clientRoleId: 9, nowMs: 0 })],
        ['readWeekLearningRuns', () => readWeekLearningRuns(undefined as unknown as string, 1, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z' })],
        ['readWeekIntakes', () => readWeekIntakes(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekRuns', () => readWeekRuns(undefined as unknown as string, { userId: 1, permissions: ['academy:instruct'] }, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekHeldRuns', () => readWeekHeldRuns(undefined as unknown as string, 1, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekMyInterviews', () => readWeekMyInterviews(undefined as unknown as string, { userId: 1, permissions: [] }, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekAllInterviews', () => readWeekAllInterviews(undefined as unknown as string, { userId: 1, permissions: [] }, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekOwnInterviews', () => readWeekOwnInterviews(undefined as unknown as string, 1, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekOrgOnboarding', () => readWeekOrgOnboarding(undefined as unknown as string, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekOnboarding', () => readWeekOnboarding(undefined as unknown as string, 1, ['admin:user:update', 'operations:view'], 9, { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['readWeekMilestones', () => readWeekMilestones(undefined as unknown as string, 1, 'mine', { from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', cap: 200 })],
        ['releaseWatchesOf', () => releaseWatchesOf(undefined as unknown as string, 1, Date.now(), null, 'left')],
        ['releaseWatchesOnLeaving', () => releaseWatchesOnLeaving(undefined as unknown as string, 1)],
        ['awayWatchCount', () => awayWatchCount(undefined as unknown as string, 1, { startsOn: '2026-10-20', endsOn: '2026-10-21' })],
        ['readAwaySpellsOf', () => readAwaySpellsOf(undefined as unknown as string, [1])],
        ['assertWatchInOrg', () => assertWatchInOrg(undefined as unknown as string, 'e1e1e1e1-0000-4000-8000-000000000001')],
        ['oweWatchGaps', () => oweWatchGaps(undefined as unknown as string, [])],
        ['tellWatchGap', () => tellWatchGap(undefined as unknown as string, { id: 'e1e1e1e1-0000-4000-8000-000000000001', starts_at: '2026-10-20T10:00:00.000Z' })],
        ['resolveWatchGap', () => resolveWatchGap(undefined as unknown as string, 'e1e1e1e1-0000-4000-8000-000000000001', { by: 'system', reason: 'expired' })],
        ['settleEndedWatches', () => settleEndedWatches(undefined as unknown as string)],
        ['liveShiftHolders', () => liveShiftHolders(undefined as unknown as string, [1])],
        ['readHolders', () => readHolders(undefined as unknown as string, [1], 1)],
        ['addWatches', () => addWatches({ organizationId: undefined as unknown as string, createdBy: 1 })],
        ['repeatWatchWeek', () => repeatWatchWeek({ organizationId: undefined as unknown as string, createdBy: 1 })],
        ['removeWatch', () => removeWatch({ organizationId: undefined as unknown as string, removedBy: 1, watchId: 'x' })],
        ['claimWatch', () => claimWatch({ organizationId: undefined as unknown as string, userId: 1, watchId: 'x' })],
        ['dropWatch', () => dropWatch({ organizationId: undefined as unknown as string, userId: 1, watchId: 'x' })],
        ['extendElementBooking', () => extendElementBooking(undefined as unknown as string, 'c0c0c0c0-0000-4000-8000-000000000001', new Date().toISOString())],
        // The reader degrades EVERY DB fault to an empty briefing (the boot must never 500 on
        // it), so its org guard MUST sit outside that catch — this proves a missing org still
        // throws rather than reading as "no notices". ackRelease is the self write beside it:
        // an unscoped UPDATE would mark every tenant's member with this id as having read the
        // release.
        ['getReleaseBriefing', () => getReleaseBriefing(undefined as unknown as string, { id: 1, permissions: [] })],
        ['ackRelease', () => ackRelease(1, undefined)],
        // The one-shot deploy script writes and reads release_notices and counts notifications
        // per org; an unscoped write or count would stamp or read every tenant. The handle is a
        // stub that throws if reached: the guard must fire first.
        ['writeReleaseNotices', () => writeReleaseNotices(noDb, undefined as unknown as string, '16.0', [])],
        ['readStoredNotices', () => readStoredNotices(noDb, undefined as unknown as string, '16.0', [])],
        ['countOwedRows', () => countOwedRows(noDb, undefined as unknown as string, 'fleet', 'x')],
        ['clientRoleHoldsPermission', () => clientRoleHoldsPermission(noDb, undefined as unknown as string, 'fleet:manage')],
        ['toReleaseNoticeRow', async () => toReleaseNoticeRow(undefined as unknown as string, '16.0', {
            module: 'duty', key: 'k', audiencePermission: null, title: 't', body: 'b',
        })],
        ['duty.shift_clock plan', () => dutyStep.plan({ org: { id: undefined as unknown as string, slug: 's', name: 'n', suspended: false }, db: noDb })],
        // Each reads or writes across every tenant's roles/grants/members under the service-role
        // key: an unscoped read or write would answer for (or change) every org.
        ['usersHoldingPermission', () => usersHoldingPermission(undefined as unknown as string, 'request:accept')],
        ['userHoldsPermission', () => userHoldsPermission(undefined as unknown as string, 1, 'request:accept')],
        ['loadGrantMatrix', () => loadGrantMatrix(undefined as unknown as string)],
        ['getRoleDetails', () => getRoleDetails(1)],
        ['getRolesOverview', () => getRolesOverview()],
        ['previewRolePermissions', () => previewRolePermissions({ organizationId: undefined as unknown as string, roleId: 1, permissionNames: [], actor: { id: 1 } })],
        ['testRoleChange', () => testRoleChange({ organizationId: undefined as unknown as string, roleId: 1, permissionNames: [], targetUserId: 1 })],
        ['updateRolePermissions', () => updateRolePermissions(1, [], undefined, { actor: { id: 1 }, baseVersion: 'x' })],
        ['vacateAllPositions', () => vacateAllPositions(42, undefined as unknown as string, 'org_left')],
        ['createGovernmentPosition', () => createGovernmentPosition({ name: 'x' }, undefined as unknown as string)],
        ['updateGovernmentPosition', () => updateGovernmentPosition(1, { permissionsGranted: [] }, undefined as unknown as string)],
        ['countEmergencySenders', () => countEmergencySenders(noDb, undefined as unknown as string, 0)],
        ['censusOffices', () => censusOffices(noDb, undefined as unknown as string)],
        ['departedSeatIds', () => departedSeatIds(noDb, undefined as unknown as string)],
        ['endDepartedSeats', () => endDepartedSeats(noDb, undefined as unknown as string, [1], '2026-09-23T00:00:00.000Z')],
        // places, fleet bookings, the hull removals that now cancel bookings first, the two
        // deletes that now refuse on a held reference, and the two catalogue-key steps.
        ['listPlaces', () => listPlaces(undefined as unknown as string)],
        ['listActivePlaces', () => listActivePlaces(undefined as unknown as string)],
        ['countArchivedPlaces', () => countArchivedPlaces(undefined as unknown as string)],
        ['getPlace', () => getPlace(undefined as unknown as string, 1)],
        ['assertPlaceLive', () => assertPlaceLive(undefined as unknown as string, 1)],
        ['createPlace', () => createPlace(undefined as unknown as string, { name: 'x' } as Parameters<typeof createPlace>[1])],
        ['updatePlace', () => updatePlace(undefined as unknown as string, { placeId: 1 } as Parameters<typeof updatePlace>[1])],
        ['archivePlace', () => archivePlace(undefined as unknown as string, 1, 1)],
        ['restorePlace', () => restorePlace(undefined as unknown as string, 1)],
        ['createFleetBooking', () => createFleetBooking({ organizationId: undefined as unknown as string, userShipId: 1, holderKind: 'owner_reserved', startsAt: 'x', endsAt: 'y', actor: { id: 1 } })],
        ['cancelFleetBooking', () => cancelFleetBooking({ organizationId: undefined as unknown as string, bookingId: 'b', actor: { id: 1 } })],
        ['releaseFleetBooking', () => releaseFleetBooking({ organizationId: undefined as unknown as string, bookingId: 'b', actor: { id: 1 } })],
        ['releaseOperationBookings', () => releaseOperationBookings(undefined as unknown as string, 'op', 'operation_concluded', 1)],
        ['cancelHullBookings', () => cancelHullBookings(undefined as unknown as string, [1], 'hull_removed', 1)],
        ['cancelOwnerHullBookings', () => cancelOwnerHullBookings(undefined as unknown as string, 1)],
        ['updateUserShip', () => updateUserShip(1, {}, undefined as unknown as string, { id: 1 })],
        ['removeUserShip', () => removeUserShip(1, undefined as unknown as string, { id: 1 })],
        // Every fleet register reader and writer fails closed on a missing org.
        ['getFleetState', () => getFleetState(undefined as unknown as string, { id: 1 })],
        ['getUserShipById', () => getUserShipById(undefined as unknown as string, 1, { id: 1 })],
        ['getFleetGroupById', () => getFleetGroupById(undefined as unknown as string, 1, { id: 1 })],
        ['assignShipToGroup', () => assignShipToGroup(1, 1, undefined as unknown as string, { id: 1 })],
        ['readOrgHulls', () => readOrgHulls(undefined as unknown as string)],
        ['readMemberHulls', () => readMemberHulls(undefined as unknown as string, 1)],
        ['readHull', () => readHull(undefined as unknown as string, 1)],
        ['readHullHistory', () => readHullHistory(undefined as unknown as string, 1, null)],
        ['registerHull', () => registerHull({ organizationId: undefined as unknown as string, actor: { id: 1 }, shipId: 1 })],
        ['setClaimLevel', () => setClaimLevel({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, level: 'visible' })],
        ['updateHull', () => updateHull({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, updates: { isPrimary: true } })],
        ['setCondition', () => setCondition({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, condition: 'flyable' })],
        ['moveBerth', () => moveBerth({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, berthId: null })],
        ['setCover', () => setCover({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, lti: true })],
        ['setMarkers', () => setMarkers({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, lentOut: true })],
        ['retireHull', () => retireHull({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, reason: 'sold', confirmName: 'x' })],
        ['removeHulls', () => removeHulls(undefined as unknown as string, { id: 1 }, [1])],
        ['requestBooking', () => requestBooking({ organizationId: undefined as unknown as string, userShipId: 1, operationId: 'x', actor: { id: 1, permissions: ['fleet:manage'] } })],
        ['answerBooking', () => answerBooking({ organizationId: undefined as unknown as string, bookingId: 'x', approve: true, actor: { id: 1 } })],
        ['askClaim', () => askClaim({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, userShipId: 1 })],
        ['createBerth', () => createBerth({ organizationId: undefined as unknown as string, actorId: 1, name: 'x', maxSize: 'small', capacity: 1 })],
        ['updateBerth', () => updateBerth({ organizationId: undefined as unknown as string, actorId: 1, berthId: 1 })],
        ['deleteBerth', () => deleteBerth({ organizationId: undefined as unknown as string, actorId: 1, berthId: 1, expectedHulls: 0 })],
        ['readBerths', () => readBerths(undefined as unknown as string)],
        ['readHangar', () => readHangar(undefined as unknown as string, { id: 1 })],
        ['readRegister', () => readRegister(undefined as unknown as string, { id: 1 })],
        ['readHullRecord', () => readHullRecord(undefined as unknown as string, { id: 1 }, 1, null)],
        ['readGroups', () => readGroups(undefined as unknown as string, { id: 1 })],
        ['readWindowBookings', () => readWindowBookings(undefined as unknown as string, [1], { startsAt: '2026-11-23T00:00:00.000Z', endsAt: '2026-11-30T00:00:00.000Z' })],
        ['readEndedLoanHolds', () => readEndedLoanHolds(undefined as unknown as string, [1], '2026-11-23T00:00:00.000Z')],
        ['readBookings', () => readBookings(undefined as unknown as string, { hullIds: null, states: ['held'], endsAfter: '2026-01-01T00:00:00Z' })],
        ['readReadiness', () => readReadiness(undefined as unknown as string, { id: 1 }, { startMs: 0, endMs: 1 })],
        ['readCalendar', () => readCalendar(undefined as unknown as string, { id: 1 }, { startMs: 0, endMs: 1 })],
        ['readMaintenance', () => readMaintenance(undefined as unknown as string, { id: 1 })],
        // Every loan writer and reader, the claim's opener and the borrower's suspension read.
        ['issueLoan', () => issueLoan({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, borrower: { kind: 'member', userId: 2 }, dueAt: 'x' })],
        ['returnLoan', () => returnLoan({ organizationId: undefined as unknown as string, actor: { id: 1 }, loanId: 'x', outcome: 'as_left' })],
        ['extendLoan', () => extendLoan({ organizationId: undefined as unknown as string, actor: { id: 1 }, loanId: 'x', dueAt: 'x' })],
        ['nudgeLoan', () => nudgeLoan({ organizationId: undefined as unknown as string, actor: { id: 1 }, loanId: 'x' })],
        ['nameBorrower', () => nameBorrower({ organizationId: undefined as unknown as string, actor: { id: 1 }, loanId: 'x', borrowerId: 2, dueAt: 'x' })],
        ['assertLoanInOrg', () => assertLoanInOrg(undefined as unknown as string, { id: 1 }, 'x')],
        ['assertBorrowerInOrg', () => assertBorrowerInOrg(undefined as unknown as string, 1, 2)],
        ['endLoanBeforeRemoval', () => endLoanBeforeRemoval(undefined as unknown as string, 1, { id: 1 }, null)],
        ['readOpenLoan', () => readOpenLoan(undefined as unknown as string, 1)],
        ['readOpenLoansOf', () => readOpenLoansOf(undefined as unknown as string, [1])],
        ['readHullsByIds', () => readHullsByIds(undefined as unknown as string, [1])],
        ['loadHullForWrite', () => loadHullForWrite(undefined as unknown as string, { id: 1 }, 1)],
        ['readLoans', () => readLoans(undefined as unknown as string, { id: 1 })],
        // Hull loans to an ally.
        ['assertHullLoanTerm', () => assertHullLoanTerm(undefined as unknown as string, '22222222-2222-4222-8222-222222222222', null)],
        ['readLendPartners', () => readLendPartners(undefined as unknown as string, { id: 1 }, 1)],
        ['readPartnerHulls', () => readPartnerHulls(undefined as unknown as string, null, '22222222-2222-4222-8222-222222222222')],
        ['nameFlyer', () => nameFlyer(undefined as unknown as string, { loanId: 'x', memberId: 1 }, 1)],
        ['tellPartnerLoan', () => tellPartnerLoan(undefined as unknown as string, 'x', 'out')],
        ['tellFlyerNamed', () => tellFlyerNamed(undefined as unknown as string, { loanId: 'x', flyerId: 1, actorUserId: 2 })],
        ['readClaimDays', () => readClaimDays(undefined as unknown as string)],
        ['openInsuranceClaim', () => openInsuranceClaim(undefined as unknown as string, { userShipId: 1, actorId: 1, claimDays: null })],
        // Every repair writer, its asserts and its seams.
        ['raiseRepair', () => raiseRepair({ organizationId: undefined as unknown as string, actor: { id: 1 }, userShipId: 1, report: 'x' })],
        ['takeRepair', () => takeRepair({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x' })],
        ['assignRepair', () => assignRepair({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x', assigneeId: 2 })],
        ['updateRepair', () => updateRepair({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x', cost: 1, expectedVersion: 0 })],
        ['askRepairParts', () => askRepairParts({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x', stockId: 1, quantity: 1 })],
        ['closeRepair', () => closeRepair({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x', expectedVersion: 0 })],
        ['withdrawRepair', () => withdrawRepair({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x' })],
        ['assertRepairInOrg', () => assertRepairInOrg(undefined as unknown as string, { id: 1 }, 'x')],
        ['assertRepairAssignee', () => assertRepairAssignee(undefined as unknown as string, 1, 2)],
        ['writeRepair', () => writeRepair(undefined as unknown as string, { row: { id: 1 } as never, raisedBy: 1, report: 'x', loanId: null, namesUserId: null, operationId: null })],
        ['withdrawRepairBeforeRemoval', () => withdrawRepairBeforeRemoval(undefined as unknown as string, 1, { id: 1 })],
        ['returnGoneAssigneeRepairs', () => returnGoneAssigneeRepairs(undefined as unknown as string, 1)],
        ['hasLiveRepair', () => hasLiveRepair(undefined as unknown as string, 1)],
        // The charge's writers and the repairs reads.
        ['setRepairAccount', () => setRepairAccount({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x', accountId: 1 })],
        ['closeRepairAndCharge', () => closeRepairAndCharge({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x', expectedVersion: 0 })],
        ['sendRepairCharge', () => sendRepairCharge({ organizationId: undefined as unknown as string, actor: { id: 1 }, repairId: 'x' })],
        ['readRepairCharges', () => readRepairCharges(undefined as unknown as string, ['x'])],
        ['readAccountNames', () => readAccountNames(undefined as unknown as string, [1])],
        ['readActiveAccounts', () => readActiveAccounts(undefined as unknown as string)],
        ['readRepairs', () => readRepairs(undefined as unknown as string, { id: 1 })],
        ['assertNoLoanBar', () => assertNoLoanBar(undefined as unknown as string, { id: 1, condition: 'flyable' }, 1)],
        ['liveSuspensionEndsAt', () => liveSuspensionEndsAt(undefined as unknown as string, 1, 'hull_loan')],
        // Every diagram writer and assert, retire's clear and the operation read behind create-from-operation.
        ['createDiagram', () => createDiagram({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, name: 'x', kind: 'task', from: 'blank' })],
        ['renameDiagram', () => renameDiagram({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x', name: 'x' })],
        ['archiveDiagram', () => archiveDiagram({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x' })],
        ['saveTemplate', () => saveTemplate({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x' })],
        ['addElement', () => addElement({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x', name: 'x', col: 0, row: 0, cols: 1, rows: 1 })],
        ['updateElement', () => updateElement({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, elementId: 'x' })],
        ['removeElement', () => removeElement({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, elementId: 'x' })],
        ['placeNode', () => placeNode({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x', col: 0, row: 0, wantSize: 'small' })],
        ['moveNode', () => moveNode({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, nodeId: 'x', col: 0, row: 0, expectedAt: { col: 0, row: 0 } })],
        ['clearNode', () => clearNode({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, nodeId: 'x' })],
        ['setNodeWant', () => setNodeWant({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, nodeId: 'x', wantSize: 'small' })],
        ['assertDiagramInOrg', () => assertDiagramInOrg(undefined as unknown as string, { id: 1 }, 'x')],
        ['assertElementInDiagram', () => assertElementInDiagram(undefined as unknown as string, { id: 1 }, 'x', 'x')],
        ['assertNodeInOrg', () => assertNodeInOrg(undefined as unknown as string, { id: 1 }, 'x')],
        ['assertDiagramGroupInOrg', () => assertDiagramGroupInOrg(undefined as unknown as string, 1, 1)],
        ['clearHullFromDiagrams', () => clearHullFromDiagrams(undefined as unknown as string, 1)],
        ['operationReadInFull', () => operationReadInFull(undefined as unknown as string, { id: 1, permissions: ['operations:manage'] }, 'x')],
        // attach, Book all, presence and the reads.
        ['attachDiagram', () => attachDiagram({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x', operationId: null })],
        ['bookDiagram', () => bookDiagram({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x' })],
        ['diagramHeartbeat', () => diagramHeartbeat({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x' })],
        ['endDiagramEdit', () => endDiagramEdit({ organizationId: undefined as unknown as string, actor: { id: 1, permissions: ['fleet:manage'] }, diagramId: 'x' })],
        ['readDiagramEditors', () => readDiagramEditors(undefined as unknown as string, 'x', 1)],
        ['readDiagramLibrary', () => readDiagramLibrary(undefined as unknown as string, { id: 1, permissions: ['fleet:view'] })],
        ['readDiagram', () => readDiagram(undefined as unknown as string, { id: 1, permissions: ['fleet:view'] }, 'x')],
        ['projectedOperations', () => projectedOperations(undefined as unknown as string, { id: 1, permissions: ['operations:view'] }, ['x'])],
        ['assessDiagram', () => assessDiagram(undefined as unknown as string, 'x', 'x', { start: 0, end: 1 }, 0)],
        ['deleteWarehouseStock', () => deleteWarehouseStock(undefined as unknown as string, 1)],
        ['deleteWarehouseCatalogItem', () => deleteWarehouseCatalogItem(undefined as unknown as string, 1)],
        ['derivePlacePins', () => derivePlacePins(noDb, undefined as unknown as string)],
        ['writePlacePins', () => writePlacePins(noDb, undefined as unknown as string, [])],
        ['deriveCommodityMatches', () => deriveCommodityMatches(noDb, undefined as unknown as string)],
        ['quartermaster.place_pins plan', () => placePinsStep.plan({ org: { id: undefined as unknown as string, slug: 's', name: 'n', suspended: false }, db: noDb })],
        ['warehouse.commodity_matches plan', () => commodityMatchesStep.plan({ org: { id: undefined as unknown as string, slug: 's', name: 'n', suspended: false }, db: noDb })],
        // The Government clock (elections, motions, bills, orders, terms), the watch row, the human
        // acts that now carry the count/seat split, and the report-only uplift step.
        ['tickElections', () => tickElections(noOrgTick())],
        ['readClockRow', () => readClockRow(undefined as unknown as string, 1)],
        ['countStandingCandidates', () => countStandingCandidates(undefined as unknown as string, 1)],
        ['standingCandidateUserIds', () => standingCandidateUserIds(undefined as unknown as string, 1)],
        ['countElection', () => countElection({ organizationId: undefined as unknown as string, nowIso: ISO, actor: 'system:government_windows', mode: 'clock' }, 1, ISO)],
        ['tellOwedForElection', () => tellOwedForElection(undefined as unknown as string, 1, ISO, 'user:1')],
        ['getElectionsState', () => getElectionsState(undefined as unknown as string)],
        ['createElection', () => createElection({} as Parameters<typeof createElection>[0], undefined as unknown as string, {})],
        ['updateElection', () => updateElection(1, {}, undefined as unknown as string)],
        ['advanceElection', () => advanceElection(1, undefined as unknown as string, 1)],
        ['declareCandidacy', () => declareCandidacy(1, 1, null, undefined as unknown as string)],
        ['withdrawCandidacy', () => withdrawCandidacy(1, 1, undefined as unknown as string)],
        ['castElectionVote', () => castElectionVote(1, 1, [], undefined as unknown as string)],
        ['callByElection', () => callByElection({} as Parameters<typeof callByElection>[0], undefined as unknown as string, {})],
        ['cancelElection', () => cancelElection(1, 1, 'r', undefined as unknown as string)],
        ['voidElection', () => voidElection(1, 1, 'r', undefined as unknown as string)],
        ['certifyElection', () => certifyElection(1, 1, undefined as unknown as string)],
        ['listOpenElectionIdsForPosition', () => listOpenElectionIdsForPosition(1, undefined as unknown as string)],
        ['closeElectionWork', () => closeElectionWork(undefined as unknown as string, [1])],
        ['unseatableWinners', () => unseatableWinners(undefined as unknown as string, [1])],
        ['readLiveSeats', () => readLiveSeats(undefined as unknown as string, 1, 0)],
        ['permanentlyBannedAmong', () => permanentlyBannedAmong(undefined as unknown as string, [1])],
        ['conflictedCandidateUserIds', () => conflictedCandidateUserIds(undefined as unknown as string, 1, null)],
        ['tickMotions', () => tickMotions(noOrgTick())],
        ['tickJustice', () => tickJustice(noOrgTick())],
        ['tickBills', () => tickBills(noOrgTick())],
        ['tickOrders', () => tickOrders(noOrgTick())],
        ['tickTerms', () => tickTerms(noOrgTick('government_terms'))],
        ['unvotedChamber', () => unvotedChamber(undefined as unknown as string, 1, ISO)],
        // The bundle's floor counts and the bell's order line.
        ['readGovernmentFloor', () => readGovernmentFloor(undefined as unknown as string)],
        ['readGovChangedForMe', () => readGovChangedForMe(undefined as unknown as string, { id: 1, permissions: ['gov:view'] })],
        ['concludeLegislationVote', () => concludeLegislationVote(1, undefined as unknown as string)],
        ['vetoLegislation', () => vetoLegislation(1, 1, 'r', undefined as unknown as string)],
        ['startMotionVote', () => startMotionVote(1, undefined as unknown as string)],
        ['closeMotion', () => closeMotion(undefined as unknown as string, 1, 'user:1')],
        ['cancelMotion', () => cancelMotion(1, undefined as unknown as string)],
        ['withdrawMotion', () => withdrawMotion(1, undefined as unknown as string, 1)],
        ['touchGovernmentClock', () => touchGovernmentClock(undefined as unknown as string, ISO)],
        // 16.0.6: the Government clock's due probe, and the touch handed its up-front row.
        ['probeDue', () => probeDue('government_elections', undefined as unknown as string, [[{ col: 'status', op: 'eq', val: 'Draft' }]])],
        ['touchGovernmentClock (up-front row)', () => touchGovernmentClock(undefined as unknown as string, ISO, { row: null })],
        ['pauseGovernmentClock', () => pauseGovernmentClock(undefined as unknown as string)],
        ['closeGovernmentNoticesOnSwitchOff', () => closeGovernmentNoticesOnSwitchOff(undefined as unknown as string)],
        ['countPastWindows', () => countPastWindows(noDb, undefined as unknown as string, 0)],
        ['government.past_windows plan', () => pastWindowsStep.plan({ org: { id: undefined as unknown as string, slug: 's', name: 'n', suspended: false }, db: noDb })],
        ['reactivateUser', () => reactivateUser(1, {}, undefined)],
        // The treasury spine: the desk and receivable pages, transfers, the internal writer and the
        // receivable acts, the owed-work close, settlement (read, preview, write, resolve), and the QM
        // op assert that now takes the op's uuid.
        ['listPendingLedgerEntries', () => listPendingLedgerEntries(undefined as unknown as string)],
        ['listReceivables', () => listReceivables(undefined as unknown as string)],
        ['transferFunds', () => transferFunds(undefined as unknown as string, 7, { fromAccountId: 1, toAccountId: 2, amount: 1, reason: 'r', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })],
        ['postLedgerEntry', () => postLedgerEntry({ organizationId: undefined as unknown as string, actorUserId: 7, source: 'fleet', sourceId: 'x:1', direction: 'in', amount: 1, category: 'contract', accountId: 1 })],
        ['markReceivablePaid', () => markReceivablePaid(undefined as unknown as string, 7, 'x')],
        ['withdrawReceivable', () => withdrawReceivable(undefined as unknown as string, 7, 'x', 'r')],
        ['closeFinanceWork', () => closeFinanceWork(undefined as unknown as string)],
        ['readSettlementInputs', () => readSettlementInputs(undefined as unknown as string, 'x', { id: 1, permissions: ['finance:manage'] })],
        ['getSettlementPreview', () => getSettlementPreview(undefined as unknown as string, 'x', null, { id: 1, permissions: ['finance:manage'] })],
        ['settleOperation', () => settleOperation(undefined as unknown as string, 'x', 1, 'v', { id: 1, permissions: ['finance:manage'] })],
        ['resolvePayoutsOwedIfDone', () => resolvePayoutsOwedIfDone(undefined as unknown as string, 'x', { by: 'system', reason: 'closed' })],
        // The split's basis and the settings it reads.
        ['readSplitBasis', () => readSplitBasis(undefined as unknown as string, { id: 'x', status: null, payoutMode: 'equal', settledAt: null, splitBasis: null, closedHulls: null, activeStartTime: null, activeEndTime: null, closedSpans: null, debriefLocksAt: null }, [])],
        ['readSplitSettings', () => readSplitSettings(undefined as unknown as string)],
        ['assertQmOperationInOrg', () => assertQmOperationInOrg(undefined as unknown as string, '0c0c0c0c-0000-4000-8000-000000000001')],
        ['redactLedgerForViewer', () => redactLedgerForViewer(undefined as unknown as string, [], { id: 1, permissions: [] })],
        ['redactLedgerEntryForViewer', () => redactLedgerEntryForViewer(undefined as unknown as string, null, { id: 1, permissions: [] })],
        ['assertLedgerFilterForViewer', async () => assertLedgerFilterForViewer(undefined as unknown as string, { id: 1, permissions: [] }, 2)],
        // The paged roster, the carrier config read and the three voice status readers.
        ['readRosterWindow', () => readRosterWindow(undefined)],
        ['readRosterCountWindow', () => readRosterCountWindow(undefined)],
        ['readCarrierConfig', () => readCarrierConfig(undefined as unknown as string, 'livekit')],
        ['getRadioStatus', () => getRadioStatus(undefined, { id: 1, permissions: ['radio:manage'] })],
        ['getStarCommsStatus', () => getStarCommsStatus(undefined)],
        ['getStarCommsRoster', () => getStarCommsRoster(undefined)],
        ['loadShard (via setStarCommsOperation)', () => setStarCommsOperation(undefined, true)],
        // The nets editor's reader and writers, the move, the self-report, the voice-channel writer, the census.
        ['listNetsForEditor', () => listNetsForEditor(undefined as unknown as string)],
        ['createStandingNet', () => createStandingNet(undefined as unknown as string, 1, { name: 'x', carrier: 'livekit' })],
        ['updateNet', () => updateNet(undefined as unknown as string, 1, 'channel:x', { purpose: 'x' })],
        ['reorderStandingNets', () => reorderStandingNets(undefined as unknown as string, ['channel:x'])],
        ['deleteStandingNet', () => deleteStandingNet(undefined as unknown as string, 'channel:x')],
        ['setNetAccess', () => setNetAccess(undefined as unknown as string, 1, 'channel:x', 'hear', [])],
        ['checkStartNet', () => checkStartNet(undefined as unknown as string, 'tac-1')],
        // The order, the lease, the listening mark, the call, the floor for one room, the LiveKit read.
        ['moveMembers', () => moveMembers('', 1, { targetUserIds: [2], roomName: 'radio-dispatch', reason: null })],
        ['leaseVoice', () => leaseVoice('', 1, { talk: 'radio-dispatch', monitors: [] })],
        ['endVoiceLease', () => endVoiceLease('', 1)],
        ['setListen', () => setListen('', 1, 'radio-dispatch', 'talk')],
        ['callReach', () => callReach('', 1, 'radio-dispatch')],
        ['callNet', () => callNet('', 1, 'radio-dispatch', 'x')],
        ['authorizeRoomForUser', () => authorizeRoomForUser('', 1, 'radio-dispatch')],
        ['readLiveKitRooms', () => readLiveKitRooms('')],
        // The floor in bulk, the dock's reads, the voice records, the board.
        ['hearableNets', () => hearableNets('', { id: 1, permissions: [] }, { for: 'dock' })],
        ['listVoiceNets', () => listVoiceNets('', { id: 1, permissions: [] })],
        ['ledUnitIds', () => ledUnitIds('', 1)],
        ['commsUnitLeadCovers', () => commsUnitLeadCovers('', 1, 'comms:move', { targetUserIds: [2] })],
        ['netNameOfRoom', () => netNameOfRoom('', 'radio-dispatch')],
        ['readLiveLeaseSet', () => readLiveLeaseSet('', 1)],
        ['renewLeases', () => renewLeases('', 1, new Date().toISOString())],
        ['replaceLeases', () => replaceLeases('', 1, { talk: 'radio-dispatch', monitors: [] }, new Date().toISOString())],
        ['endLeases', () => endLeases('', 1)],
        ['unitsOfMembers', () => unitsOfMembers('', [1])],
        ['createMoves', () => createMoves('', { actorId: 1, room: 'radio-dispatch', netName: 'x', reason: null, targetUserIds: [2] })],
        ['answerMove', () => answerMove('', 1, '0f0f0f0f-0000-4000-8000-000000000001', 'accept')],
        ['countOnNet', () => countOnNet('', 'radio-dispatch', 1)],
        ['createNetCall', () => createNetCall('', { senderId: 1, room: 'radio-dispatch', netName: 'x', body: 'x' })],
        ['getVoiceInbox', () => getVoiceInbox('', { id: 1 })],
        ['getCommsBoard', () => getCommsBoard('', { id: 1, permissions: ['comms:manage'] })],
        ['reportOwnVoiceChannel', () => reportOwnVoiceChannel(undefined, 1, null)],
        ['setVoiceChannel', () => setVoiceChannel('', 1, null)],
        ['deriveCommsCensus', () => deriveCommsCensus(noDb, undefined as unknown as string)],
        ['probeCommsTables', () => probeCommsTables(noDb, undefined as unknown as string)],
        ['comms.net_census plan', () => commsCensusStep.plan({ org: { id: undefined as unknown as string, slug: 's', name: 'n', suspended: false }, db: noDb })],
        // The record read, the profile writes, departure, and the unit / commendation writers.
        ['getPersonnelRecord', () => getPersonnelRecord('', 1, { id: 1, permissions: [] } as unknown as User)],
        ['updateMyProfile', () => updateMyProfile('', 1, {})],
        ['clearProfileField', () => clearProfileField('', { targetUserId: 2, field: 'intro', clearedBy: 1 })],
        ['deleteProfile', () => deleteProfile('', 1)],
        ['deleteSelf', () => deleteSelf('', 1)],
        ['getUserForRecord', () => getUserForRecord(1, '')],
        ['getClearanceHistory', () => getClearanceHistory(1)],
        ['assertUnitDetailsEditor', () => assertUnitDetailsEditor(1, { id: 1, permissions: [] }, undefined as unknown as string)],
        ['updateUnitDetails', () => updateUnitDetails(undefined as unknown as string, 1, {}, { id: 1, permissions: [] })],
        ['awardCommendation', () => awardCommendation(1, 1, 'x', 1, undefined)],
        ['revokeCommendation', () => revokeCommendation(1, undefined, 1)],
        ['bulkAwardCommendation', () => bulkAwardCommendation([1], 1, 'x', 1, undefined as unknown as string)],
        ['assertUnitAccess', () => assertUnitAccess(1, 1, undefined)],
        ['getReputationHistoryForUser', () => getReputationHistoryForUser(1, undefined)],
        // The history page reader, the delete dialog's roles check, the unit lead lookup.
        ['getPersonnelHistoryPage', () => getPersonnelHistoryPage('', 1, { id: 1, permissions: [] } as unknown as User, 'operations',
            { before: '2026-01-01T00:00:00+00:00', beforeId: '00000000-0000-4000-8000-000000000001' })],
        ['checkDeleteSelf', () => checkDeleteSelf('', 1)],
        ['getUnitLeaderId', () => getUnitLeaderId(1, undefined as unknown as string)],
        // The emergency action message (lib/db/eam.ts), the role walk under its recipient snapshot, and
        // the paged member read the role audiences now use. Every one reads or writes the two EAM tables
        // or the roster under the service-role key: without its org, an unscoped read would answer for
        // every tenant. (pruneOldEams is the platform sweep: cross-org by design.)
        ['sendEam', () => sendEam('', { id: 1 }, { body: 'x' })],
        ['standDownEam', () => standDownEam('', { id: 1 }, { eamId: '00000000-0000-4000-8000-000000000001' })],
        ['eamReach', () => eamReach('', { id: 1 })],
        ['eamAudienceRoles', () => eamAudienceRoles('')],
        ['resolveEamPing', () => resolveEamPing('none', '')],
        ['getLiveEamsFor', () => getLiveEamsFor('', { id: 1 })],
        ['getEamFor', () => getEamFor('', { id: 1 }, '00000000-0000-4000-8000-000000000001')],
        ['ackEam', () => ackEam('', 1, { eamId: '00000000-0000-4000-8000-000000000001', rev: 1 })],
        ['recordEamReceipt', () => recordEamReceipt('', 1, { eamId: '00000000-0000-4000-8000-000000000001', state: 'seen' })],
        ['listEamLog', () => listEamLog('', null)],
        ['getEamDelivery', () => getEamDelivery('', { id: 1 }, '00000000-0000-4000-8000-000000000001', null)],
        ['getEamThread', () => getEamThread('', '00000000-0000-4000-8000-000000000001')],
        ['recordEamPushOutcomes', () => recordEamPushOutcomes('', '00000000-0000-4000-8000-000000000001', { byUser: new Map(), unreadUserIds: [] })],
        // The org's notice channels.
        ['readOrgAppUrl', () => readOrgAppUrl('')],
        ['postNoticeToRoom', () => postNoticeToRoom('', 'work', { title: 'T', link: null, source: 'finance', type: 't' })],
        ['postAnnouncementToRoom', () => postAnnouncementToRoom('', 'about_me', { line: 'L', link: null })],
        ['rolesHoldingPermission', () => rolesHoldingPermission('', 'user:receive:eam')],
        ['liveMembersOnRoles', () => liveMembersOnRoles('', [1])],
        ['comms.signal_operator_removed plan', () => signalOperatorRemovedStep.plan({ org: { id: undefined as unknown as string, slug: 's', name: 'n', suspended: false }, db: noDb })],
        // The platform notices one org reads (lib/db/tenantNotices.ts). The notices are one global read, but each
        // org's projection reads THAT org's settings paths and module switches to decide a component's reach, so
        // without its org the facts read would answer for whichever tenant's rows came back. The boot reader turns
        // every read fault into an empty slot, so its guard must sit outside that catch.
        ['getActiveTenantNotices', () => getActiveTenantNotices('', 'members')],
        ['getResolvedIncidents', () => getResolvedIncidents('', 'members')],
        ['getPlatformNoticesSubset', () => getPlatformNoticesSubset('', 'clients')],
        ['readNoticeOrgFacts', () => readNoticeOrgFacts('')],
        // The Wiki's reads, the projection, the link resolvers and the two previews.
        ['getWikiPages', () => getWikiPages('')],
        ['getWikiPageDetail', () => getWikiPageDetail('', { id: 1 }, '5a000000-0000-4000-8000-000000000001')],
        ['readWikiExportPages', () => readWikiExportPages('', { id: 1 })],
        ['resolveRefs', () => resolveRefs('', { id: 1 }, [{ kind: 'page', id: '5a000000-0000-4000-8000-000000000001' }])],
        ['assertLinkTargets', () => assertLinkTargets('', [{ kind: 'page', id: '5a000000-0000-4000-8000-000000000001' }])],
        ['projectDocsForReader', () => projectDocsForReader('', { id: 1 }, [])],
        ['wikiPageReadable', () => wikiPageReadable('', { id: 1 }, '5a000000-0000-4000-8000-000000000001')],
        ['readableWikiPageIds', () => readableWikiPageIds('', { id: 1 }, [])],
        ['readWikiDeletePreview', () => readWikiDeletePreview('', { id: 1 }, '5a000000-0000-4000-8000-000000000001')],
        ['readWikiLinkTargets', () => readWikiLinkTargets('', { id: 1 }, 'a')],
        ['readWikiClassifyPreview', () => readWikiClassifyPreview('', { id: 1 }, { level: 0, caveatIds: [] })],
        // Wanted, Linked from, the marks and the out-of-date notice's readers and resolves.
        ['readWikiWanted', () => readWikiWanted('', { id: 1 })],
        ['readWikiBacklinks', () => readWikiBacklinks('', { id: 1 }, '5a000000-0000-4000-8000-000000000001')],
        ['markWikiPage', () => markWikiPage('', { id: 1 }, 1, { pageId: '5a000000-0000-4000-8000-000000000001', kind: 'helped' })],
        ['unmarkWikiPage', () => unmarkWikiPage('', { id: 1 }, 1, { pageId: '5a000000-0000-4000-8000-000000000001', kind: 'helped' })],
        ['markWikiPageChecked', () => markWikiPageChecked('', { id: 1 }, 1, { pageId: '5a000000-0000-4000-8000-000000000001' })],
        ['staleNoticeAudience', () => staleNoticeAudience('', '5a000000-0000-4000-8000-000000000001', 1)],
        ['readStaleReasons', () => readStaleReasons('', '5a000000-0000-4000-8000-000000000001')],
        ['wikiStaleOnDelete', () => wikiStaleOnDelete('', '5a000000-0000-4000-8000-000000000001')],
        ['wikiStaleOnReclassify', () => wikiStaleOnReclassify('', '5a000000-0000-4000-8000-000000000001')],
        ['wikiStaleOnFailedOpen', () => wikiStaleOnFailedOpen('', 1, '5a000000-0000-4000-8000-000000000001')],
        // paths, drafts and presence.
        ['readWikiPath', () => readWikiPath('', { id: 1 }, '5a000000-0000-4000-8000-000000000001', { type: 'doc', content: [] })],
        ['setWikiPathStep', () => setWikiPathStep('', { id: 1 }, 1, { pathPageId: '5a000000-0000-4000-8000-000000000001', stepPageId: '5a000000-0000-4000-8000-000000000002', done: true })],
        ['readWikiDrafts', () => readWikiDrafts('', { id: 1 })],
        ['saveWikiDraft', () => saveWikiDraft('', { id: 1 }, 1, { title: 'x' })],
        ['discardWikiDraft', () => discardWikiDraft('', { id: 1 }, 1, { pageId: '5a000000-0000-4000-8000-000000000001' })],
        ['readWikiEditors', () => readWikiEditors('', { id: 1 }, '5a000000-0000-4000-8000-000000000001')],
        ['heartbeatWikiEdit', () => heartbeatWikiEdit('', { id: 1 }, 1, { pageId: '5a000000-0000-4000-8000-000000000001' })],
        ['endWikiEdit', () => endWikiEdit('', { id: 1 }, 1, { pageId: '5a000000-0000-4000-8000-000000000001' })],
        // filing, My reports and one report.
        ['fileSupportReport', () => fileSupportReport('', { id: 1 }, 'bug', { words: 'x' })],
        ['readMyReports', () => readMyReports('', 1, { after: null })],
        ['mergedStates', () => mergedStates('', new Map([['a', 'b']]))],
        ['readSupportReport', () => readSupportReport('', { id: 1 }, '5a000000-0000-4000-8000-000000000001')],
        // The lanes, the org's writes, going direct, the owed row and a reporter gone.
        ['readTriageLanes', () => readTriageLanes('', { lane: null, after: null }, { id: 1 })],
        ['assertReportInOrg', () => assertReportInOrg('', '5a000000-0000-4000-8000-000000000001')],
        ['triageHolders', () => triageHolders('', [])],
        ['oweReport', () => oweReport('', '5a000000-0000-4000-8000-000000000001', 1)],
        ['supportMemberGone', () => supportMemberGone('', 1)],
        // The switch reader, the side readers and the org listing writers.
        ['isModuleSwitchOn', () => isModuleSwitchOn('', 'marketplace', 'org_selling')],
        ['mayActForOrg', () => mayActForOrg('', 1)],
        ['orgSellingOn', () => orgSellingOn('')],
        ['orgDefaultAccountId', () => orgDefaultAccountId('')],
        ['orgTradeState', () => orgTradeState('')],
        ['createOrgListing', () => createOrgListing({ title: 'x' }, { organizationId: '', userId: 1 })],
        ['updateOrgListing', () => updateOrgListing('5a000000-0000-4000-8000-000000000001', { title: 'x' }, { organizationId: '', userId: 1 })],
        // The reads and the guest labels they name.
        ['readShelf', () => readShelf('', {})],
        ['readListing', () => readListing('', '5a000000-0000-4000-8000-000000000001')],
        ['visibleListing', () => visibleListing('', '5a000000-0000-4000-8000-000000000001')],
        ['readTraderRecord', () => readTraderRecord('', { userId: 1 }, { memberId: 2 })],
        ['facesFor', () => facesFor('', [])],
        ['readGuestLabels', () => readGuestLabels('', [])],
        ['readContracts', () => readContracts('', 1, { scope: 'mine' })],
        ['partyContract', () => partyContract('', 1, '5a000000-0000-4000-8000-000000000001')],
        ['readContractPage', () => readContractPage('', 1, '5a000000-0000-4000-8000-000000000001')],
        ['readThread', () => readThread('', 1, '5a000000-0000-4000-8000-000000000001')],
        ['readOrgTrades', () => readOrgTrades('', 1)],
        // The guest projection, the guest keys, the guest Client check and the op net's name.
        ['projectOperationsForReader', () => projectOperationsForReader({ id: 1, organizationId: '' }, [])],
        ['guestIdsForReader', () => guestIdsForReader('5a000000-0000-4000-8000-000000000001', '', [1])],
        ['resolveGuestKeys', () => resolveGuestKeys('5a000000-0000-4000-8000-000000000001', '', [-5])],
        ['withGuestTargets', () => withGuestTargets('5a000000-0000-4000-8000-000000000001', '', 'org-ally', { targetUserId: -5 })],
        ['withGuestTargets (no caller org)', () => withGuestTargets('5a000000-0000-4000-8000-000000000001', 'org-1', '', { targetUserId: 5 })],
        ['assertGuestNotClient', () => assertGuestNotClient('', 'org-ally', { id: 1, roleId: 2 }, '5a000000-0000-4000-8000-000000000001')],
        ['opNetSharing', () => opNetSharing('5a000000-0000-4000-8000-000000000001', '', 'org-ally')],
        ['opNetPresenceFor', () => opNetPresenceFor('5a000000-0000-4000-8000-000000000001', '', 'org-ally', 1, 'x')],
        ['opNetIdentitiesForReader', () => opNetIdentitiesForReader('', [{ operationId: '5a000000-0000-4000-8000-000000000001', identities: ['1'] }])],
        ['guestKeysInAnswer', () => guestKeysInAnswer({ userId: 4 }, '5a000000-0000-4000-8000-000000000001', '')],
        // The Alliances reads (lib/db/alliances/reads/: the board, a partner, a request, the terms, the strip, the caution
        // partner line) and their shared pieces.
        ...(() => {
            const none = undefined as unknown as string;
            const p = '00000000-0000-4000-8000-000000000002';
            const v = { id: 1, permissions: ['alliance:view', 'intel:view'] };
            const r = { id: 1, level: 0, held: [], bypass: false, board: false };
            const b = { feedIds: [], orgIds: [] };
            const named = [{ orgId: p, name: 'X', code: 'X' }];
            return [
                ['readCautionPartner', () => l8Caution.readCautionPartner(none, { handle: 'x', partnerOrgId: p }, v)],
                ['livePairsOf', () => l8Common.livePairsOf(none)],
                ['pairWith', () => l8Common.pairWith(none, p)],
                ['readingsOf', () => l8Common.readingsOf(none, [p])],
                ['memberLinesOf', () => l8Common.memberLinesOf(none, [p])],
                ['flowsOf', () => l8Common.flowsOf(none, [])],
                ['lastContactOf', () => l8Common.lastContactOf(none, [p])],
                ['repliedSince', () => l8Common.repliedSince(none, new Map())],
                ['readsIntelligence', () => l8Common.readsIntelligence(none, v)],
                ['partnerSubjects', () => l8Sight.partnerSubjects(none, named)],
                ['readPartnerSight', () => l8Sight.readPartnerSight(none, r, named)],
                ['flyingForSubjects', () => l8Sight.flyingForSubjects(none, r, b, named)],
                ['countOpenAdvisories', () => l8Sight.countOpenAdvisories(none, r, b, [p])],
                ['countExtRecords', () => l8Sight.countExtRecords(none, r, b, [p])],
                ['openAdvisoriesFor', () => l8Sight.openAdvisoriesFor(none, r, { subjectsOf: new Map(), withheld: new Set(), blocked: b }, named)],
                ['clearedAffiliationsOf', () => l8Sight.clearedAffiliationsOf(none, r, p)],
                // sharing, its ledger CSV, the inbox and a conversation.
            ] as Array<[string, () => Promise<unknown>]>;
        })(),
    ];

    for (const [name, fn] of cases) {
        it(`${name} rejects without organizationId`, async () => {
            await expect(fn()).rejects.toThrow(/organizationId is required/);
        });
    }
});
