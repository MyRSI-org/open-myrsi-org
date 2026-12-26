
import * as db from '../../lib/db.js';
import * as cases from '../../lib/db/hrCases.js';
import * as transfers from '../../lib/db/transfers.js';
import * as vetting from '../../lib/db/vetting.js';
import * as banAppeals from '../../lib/db/banAppealCases.js';
import * as recruitment from '../../lib/db/hrRecruitment.js';
import * as interviews from '../../lib/db/hrInterviews.js';
import * as onboarding from '../../lib/db/hrOnboarding.js';
import * as setup from '../../lib/db/peopleOpsSetup.js';
import { caseTargetOf } from '../../lib/caseHandle.js';
import type { User } from '../../types.js';

// --- Payload shapes ---
// Every mutating payload carries the actor's organizationId (injected
// server-side). Application/interview/job ids are uuid strings; user,
// recruiter, template and position ids are numbers.

interface OrgScopedPayload {
    organizationId: string;
}

interface CreateApplicationPayload extends OrgScopedPayload {
    rsiHandle: string;
    name: string;
    referral?: string;
    notes?: string;
    discordId?: string;
    userId?: number;
    assignedRecruiterId?: number | null;
}

interface UpdateApplicationDataPayload extends OrgScopedPayload {
    id: string;
    data: Record<string, unknown>;
    /** The record as the file read it; a save without it is refused (updateApplicationData). */
    base?: unknown;
}

interface CreateInterviewPayload extends OrgScopedPayload {
    applicationId: string;
    templateId: number;
    interviewerId: number;
    scheduledAt: string;
    panelMemberIds?: number[];
    userId?: number;
}

// Fields the db update path reads off an interview `updates` object.
interface InterviewUpdates {
    templateId?: number;
    interviewerId?: number;
    scheduledAt?: string;
    panelMemberIds?: number[];
}

interface UpdateInterviewPayload extends OrgScopedPayload {
    interviewId: string;
    updates: InterviewUpdates;
    userId: number;
}

interface UpdateInterviewInterviewerPayload extends OrgScopedPayload {
    interviewId: string;
    newInterviewerId: number;
    userId: number;
}

interface DeleteInterviewPayload extends OrgScopedPayload {
    interviewId: string;
    userId: number;
}

interface ReopenInterviewPayload extends OrgScopedPayload {
    interviewId: string;
    userId: number;
}

interface CreateJobPayload extends OrgScopedPayload {
    title: string;
    department: string;
    description?: string;
    requirements?: string[];
    status?: string;
    userId?: number;
    positionId?: number;
}

interface UpdateJobPayload extends CreateJobPayload {
    id: string;
}

interface UpdateJobStatusPayload extends OrgScopedPayload {
    id: string;
    status: string;
}

interface DeleteJobPayload extends OrgScopedPayload {
    id: string;
}

interface MyApplicationPayload extends OrgScopedPayload {
    userId: number;
}

interface RequestTransferPayload extends OrgScopedPayload {
    userId: number;
    currentUnitId: number | null;
    targetUnitId: number;
    reason: string;
}

interface CreateTemplatePayload extends OrgScopedPayload {
    name: string;
    description?: string;
    /** v15 strings, or the console's { id?, text } (a kept question keeps its id). */
    questions?: Array<string | { id?: unknown; text?: unknown }>;
    /** The protocol's updated_at as read: the compare-and-set, compared when sent. */
    baseVersion?: unknown;
    userId?: number;
}

interface UpdateTemplatePayload extends CreateTemplatePayload {
    id: number;
}

interface DeleteTemplatePayload extends OrgScopedPayload {
    id: number;
    baseVersion?: unknown;
    userId?: number;
}

interface GetApplicationDataPayload extends OrgScopedPayload {
    applicationId: string;
}

// `scope` is client-supplied but is a KEY into a server-side table of permission
// sets, never a permission name itself — an unrecognised value fails closed in the
// db layer rather than widening to everybody.
interface EligibleOfficersPayload extends OrgScopedPayload {
    scope: string;
}

// --- The case writers (lib/db/hrCases.ts) --- `user` is the dispatcher-injected acting user (api/services.ts payload.user):
// its RESOLVED permission set is what every writer re-checks, never a client value. Every other field is the client's,
// and the writer validates it (shape, in-org, caseAccess and recusal). A member a writer acts ON is `memberId` /
// `toUserId` / `subjectUserId`, never `userId` (the dispatcher forces that one to the caller).
interface CasePayload extends OrgScopedPayload {
    user: User;
    caseId: string;
}
interface OpenCasePayload extends OrgScopedPayload, cases.OpenCaseInput {
    user: User;
}
interface ReassignCasePayload extends CasePayload { toUserId: unknown }
interface AddEntryPayload extends CasePayload, cases.CaseEntryInput {}
interface EditEntryPayload extends CasePayload, cases.CaseEntryEdit { entryId: unknown }
interface RaiseSensitivityPayload extends CasePayload, cases.RaiseInput {}
interface AddToAccessPayload extends CasePayload { memberId: unknown; canWrite: unknown; reason?: unknown }
interface RemoveFromAccessPayload extends CasePayload { memberId: unknown; reason?: unknown }
interface CaseReasonPayload extends CasePayload { reason?: unknown }
interface AskResponsePayload extends CasePayload { dueDays?: unknown }
interface RespondPayload extends CasePayload { message: unknown }
interface ExtendDuePayload extends CasePayload { days: unknown }
interface MoveCaseStagePayload extends CasePayload, cases.StageMoveInput {}
interface FindingPayload extends CasePayload, cases.FindingInput {}
interface TransferAnswerPayload extends CasePayload { answer: unknown; reason?: unknown; /** A lead's Needs you row: the stage it showed. */ stage?: unknown }
interface ProposeTransferPayload extends OrgScopedPayload { user: User; memberId: unknown; toUnitId: unknown; reason: unknown }
interface RequestClearancePayload extends OrgScopedPayload { user: User; levelId: unknown; reason: unknown }
interface OpenVettingPayload extends OrgScopedPayload, vetting.OpenVettingInput { user: User }
interface DecideVettingPayload extends CasePayload { decision: unknown; levelId?: unknown; reason?: unknown }
interface ReferBanAppealPayload extends CasePayload { note: unknown }
// Recruitment (lib/db/hrRecruitment.ts). Every field but `user` and `organizationId` is the client's and validated there.
interface ApplyPayload extends OrgScopedPayload, recruitment.ApplyInput { user: User }
interface AddApplicantPayload extends OrgScopedPayload, recruitment.AddApplicantInput { user: User }
interface NominatePayload extends OrgScopedPayload, recruitment.NominateInput { user: User }
interface MoveStagePayload extends OrgScopedPayload, recruitment.MoveStageInput { user: User }
interface DeclinePayload extends OrgScopedPayload, recruitment.DeclineInput { user: User }
interface HoldPayload extends OrgScopedPayload, recruitment.HoldInput { user: User }
interface AcceptPayload extends OrgScopedPayload, recruitment.AcceptInput { user: User }
interface SetPipelinePayload extends OrgScopedPayload, recruitment.SetPipelineInput { user: User }
interface AnswerSponsorshipPayload extends OrgScopedPayload, recruitment.AnswerSponsorshipInput { user: User }
interface SaveAnswerPayload extends OrgScopedPayload, interviews.SaveAnswerInput { user: User }
interface CompleteInterviewPayload extends OrgScopedPayload, interviews.CompleteInput { user: User }
interface TrackPayload extends OrgScopedPayload { user: User; trackId?: unknown }
interface OpenTrackPayload extends OrgScopedPayload { user: User; memberId?: unknown }
interface AssignSponsorPayload extends TrackPayload { sponsorUserId?: unknown }
interface TickPayload extends TrackPayload { itemId?: unknown; ticked?: unknown }
interface SponsorWordPayload extends TrackPayload { text?: unknown }
interface VerdictPayload extends OrgScopedPayload, onboarding.VerdictInput { user: User }
interface UpdateSettingsPayload extends OrgScopedPayload, setup.UpdateSettingsInput { user: User }
interface SetChecklistPayload extends OrgScopedPayload, setup.SetChecklistInput { user: User }

const caseActor = (user: User): cases.CaseActor => ({ userId: user?.id, permissions: user?.permissions ?? [] });

// The kept v15 names act by id on 028's case table. Each passes legacyCaseReach first: caseAccess full (and canWrite to
// write) on every case, a plain application too (its applicant and a recused reader read and write none of its file), else
// ONE 404; no case id rides hr_update. The names keep answering on the cases their caller reads in full. Two remain (a
// vetting case's checks, VettingChecks): hr:get_application_data and hr:update_application_data. The v15 application
// file's own names retired with it (api/services.ts RETIRED_ACTION_WORDS).
const reach = (organizationId: string, id: unknown, user: User, mode: 'read' | 'write') =>
    cases.legacyCaseReach(organizationId, id, caseActor(user), mode);
type WithUser = { user: User };

// 'hr:get_state' REMOVED. It was a third delivery path for the full HR bundle,
// duplicating GET /api/query?target=state&subset=hr, with no caller anywhere in
// the repo — and unlike the query path it had no requester to project against, so
// it would have had to return either everything or nothing. Deleting it removes
// the path rather than gating it. Its fullPermissionMap entry went with it,
// keeping permissionMapCoverage.test.ts green in both directions.
export const hrActions = {
    // Backs the case-file officer picker and the interview panel picker. Returns only
    // { id, name }: the pickers used to derive these lists from `m.permissions` on
    // every roster row, which is why every member's permission array had to ship to
    // every staff caller. Answering the question server-side is what lets that field
    // leave ROSTER_SAFE_FIELDS.
    'hr:get_eligible_officers': ({ scope, organizationId }: EligibleOfficersPayload) =>
        db.getEligibleHROfficers(organizationId, scope),
    'hr:create_application': (payload: CreateApplicationPayload) => db.createHRApplication(payload, payload.organizationId),
    'hr:update_application_data': async ({ id, data, base, organizationId, user }: UpdateApplicationDataPayload & WithUser) => {
        await reach(organizationId, id, user, 'write');
        return db.updateApplicationData(id, data, organizationId, base);
    },
    // Every interview name reaches its interview through its case and caseAccess (lib/db/hrInterviews.ts): the scheduler's
    // acts at full with write on the case; an answer saved (hr:save_interview_answer) by a seat on the panel or a
    // caseworker, the saver's own answer only. A miss is ONE 404, whatever the reason.
    'hr:create_interview': async (payload: CreateInterviewPayload & WithUser) => {
        await interviews.authorizeInterviewSchedule(payload.organizationId, caseActor(payload.user), payload.applicationId);
        return db.createHRInterview(payload);
    },
    'hr:update_interview': async ({ interviewId, updates, userId, organizationId, user }: UpdateInterviewPayload & WithUser) => {
        await interviews.authorizeInterview('hr:update_interview', organizationId, interviewId, caseActor(user), 'casework', true);
        return db.updateHRInterview(interviewId, updates, userId, organizationId);
    },
    'hr:update_interview_interviewer': async ({ interviewId, newInterviewerId, userId, organizationId, user }: UpdateInterviewInterviewerPayload & WithUser) => {
        await interviews.authorizeInterview('hr:update_interview_interviewer', organizationId, interviewId, caseActor(user), 'casework', true);
        return db.updateInterviewInterviewer(interviewId, newInterviewerId, userId, organizationId);
    },
    'hr:delete_interview': async ({ interviewId, userId, organizationId, user }: DeleteInterviewPayload & WithUser) => {
        await interviews.authorizeInterview('hr:delete_interview', organizationId, interviewId, caseActor(user), 'casework', true);
        return db.deleteHRInterview(interviewId, userId, organizationId);
    },
    'hr:reopen_interview': async ({ interviewId, userId, organizationId, user }: ReopenInterviewPayload & WithUser) => {
        await interviews.authorizeInterview('hr:reopen_interview', organizationId, interviewId, caseActor(user), 'casework', true);
        return db.reopenHRInterview(interviewId, userId, organizationId);
    },
    // The panel's own answers, saved one at a time (compare-and-set on the row's updated_at), and the verdict (on the
    // interview's). Any session at the map; the writer lets a seat on the panel only.
    'hr:save_interview_answer': ({ organizationId, user, interviewId, questionId, text, score, baseUpdatedAt }: SaveAnswerPayload) =>
        interviews.saveInterviewAnswer(organizationId, caseActor(user), { interviewId, questionId, text, score, baseUpdatedAt }),
    'hr:complete_interview': ({ organizationId, user, interviewId, recommended, sentence, baseUpdatedAt }: CompleteInterviewPayload) =>
        interviews.completeInterview(organizationId, caseActor(user), { interviewId, recommended, sentence, baseUpdatedAt }),
    'hr:create_job': (payload: CreateJobPayload) => db.createJobPosting(payload),
    'hr:update_job': (payload: UpdateJobPayload) => db.updateJobPosting(payload, payload.organizationId),
    'hr:update_job_status': (payload: UpdateJobStatusPayload) => db.updateJobPostingStatus(payload, payload.organizationId),
    'hr:delete_job': ({ id, organizationId }: DeleteJobPayload) => db.deleteJobPosting(id, organizationId),
    // The client product's membership card (Clients 4a): the caller's own newest application, self-scoped — userId
    // is the dispatcher-forced actor, never a target. The four things the applicant reads (stage, holder, queue
    // place, the decline line), beside the card's three v15 fields; never notes or another applicant.
    'hr:my_application': ({ userId, organizationId }: MyApplicationPayload) => recruitment.readMyApplication(organizationId, userId),
    // recruitment. hr:apply and hr:withdraw_request are any session (a Client through the belt); the rest are
    // hr:recruiter at the map (set_pipeline hr:admin), each re-checked in its writer with caseAccess on the case.
    'hr:apply': ({ organizationId, user, vacancyId, statement, sponsorHandle, source }: ApplyPayload) =>
        recruitment.applyToOrg(organizationId, caseActor(user), { vacancyId, statement, sponsorHandle, source }),
    'hr:withdraw_request': ({ organizationId, user, caseId }: CasePayload) => recruitment.withdrawRequest(organizationId, caseActor(user), { caseId }),
    'hr:add_applicant': ({ organizationId, user, name, rsiHandle, discordId, source, vacancyId, statement }: AddApplicantPayload) =>
        recruitment.addApplicant(organizationId, caseActor(user), { name, rsiHandle, discordId, source, vacancyId, statement }),
    'hr:nominate': ({ organizationId, user, vacancyId, memberId, statement }: NominatePayload) =>
        recruitment.nominate(organizationId, caseActor(user), { vacancyId, memberId, statement }),
    'hr:move_stage': ({ organizationId, user, caseId, toStageId, baseStageId }: MoveStagePayload) =>
        recruitment.moveStage(organizationId, caseActor(user), { caseId, toStageId, baseStageId }),
    'hr:decline_application': ({ organizationId, user, caseId, reason, shown, baseStageId }: DeclinePayload) =>
        recruitment.declineApplication(organizationId, caseActor(user), { caseId, reason, shown, baseStageId }),
    'hr:hold': ({ organizationId, user, caseId, reason }: HoldPayload) => recruitment.holdApplication(organizationId, caseActor(user), { caseId, reason }),
    'hr:resume': ({ organizationId, user, caseId }: HoldPayload) => recruitment.resumeApplication(organizationId, caseActor(user), { caseId }),
    // The placement (unit, rank, clearance) is a joining member's, each part behind its own permission, judged whole before
    // the decision is written (lib/db/hrRecruitment.ts judgePlacement).
    'hr:accept_application': ({ organizationId, user, caseId, vacatePositionId, baseStageId, unitId, rankId, clearanceLevelId }: AcceptPayload) =>
        recruitment.acceptApplication(organizationId, caseActor(user), { caseId, vacatePositionId, baseStageId, unitId, rankId, clearanceLevelId }),
    'hr:set_pipeline': ({ organizationId, user, stages, preset, baseVersion }: SetPipelinePayload) =>
        recruitment.setPipeline(organizationId, caseActor(user), { stages, preset, baseVersion }),
    // A required sponsorship's answer: any session at the map; the writer lets the named sponsor only (else ONE 404).
    'hr:answer_sponsorship': ({ organizationId, user, caseId, answer }: AnswerSponsorshipPayload) =>
        recruitment.answerSponsorship(organizationId, caseActor(user), { caseId, answer }),
    // Onboarding (lib/db/hrOnboarding.ts), hr:manager re-checked in each writer; a tick is hr:manager or the sponsor.
    'hr:start_onboarding': ({ organizationId, user, trackId }: TrackPayload) => onboarding.startOnboarding(organizationId, caseActor(user), { trackId }),
    // A track opened by hand for a member already here (not a hire's).
    'hr:open_track': ({ organizationId, user, memberId }: OpenTrackPayload) => onboarding.openTrack(organizationId, caseActor(user), { memberId }),
    'hr:assign_sponsor': ({ organizationId, user, trackId, sponsorUserId }: AssignSponsorPayload) =>
        onboarding.assignSponsor(organizationId, caseActor(user), { trackId, sponsorUserId }),
    'hr:tick_checklist': ({ organizationId, user, trackId, itemId, ticked }: TickPayload) =>
        onboarding.tickChecklist(organizationId, caseActor(user), { trackId, itemId, ticked }),
    // The sponsor's word: the track's own sponsor only, checked in the writer.
    'hr:write_sponsor_word': ({ organizationId, user, trackId, text }: SponsorWordPayload) =>
        onboarding.writeSponsorWord(organizationId, caseActor(user), { trackId, text }),
    'hr:probation_verdict': ({ organizationId, user, trackId, verdict, reason }: VerdictPayload) =>
        onboarding.probationVerdict(organizationId, caseActor(user), { trackId, verdict, reason }),
    // The console's People setup (lib/db/peopleOpsSetup.ts), hr:admin, one compare-and-set on hr_settings.version.
    'hr:update_settings': ({ organizationId, user, baseVersion, sponsorshipMode, declineCooldownDays, openingsModel, probationDays, caseSlaDays, defaultTiers, recusalScope }: UpdateSettingsPayload) =>
        setup.updatePeopleOpsSettings(organizationId, caseActor(user), { baseVersion, sponsorshipMode, declineCooldownDays, openingsModel, probationDays, caseSlaDays, defaultTiers, recusalScope }),
    'hr:set_checklist': ({ organizationId, user, baseVersion, items }: SetChecklistPayload) =>
        setup.setOnboardingChecklist(organizationId, caseActor(user), { baseVersion, items }),
    // The member's own request opens the transfer case and its request in ONE server write (origin self); the client's
    // currentUnitId is never read (the member's unit is read live). lib/db/transfers.ts.
    'hr:request_transfer': ({ organizationId, user, targetUnitId, reason }: RequestTransferPayload & WithUser) =>
        transfers.requestTransfer(organizationId, caseActor(user), { toUnitId: targetUnitId, reason }),
    // The transfer's stages. The lead's own stage and a proposal are any session at the map, checked in the writer (the
    // stage's live lead; the member's unit lead or hr:manager); withdraw is whoever opened it.
    'hr:answer_transfer_stage': ({ organizationId, user, caseId, answer, reason, stage }: TransferAnswerPayload) =>
        transfers.answerTransferStage(organizationId, caseActor(user), { caseId, answer, reason, stage }),
    'hr:answer_transfer_for_lead': ({ organizationId, user, caseId, answer, reason }: TransferAnswerPayload) =>
        transfers.answerTransferForLead(organizationId, caseActor(user), { caseId, answer, reason }),
    'hr:post_transfer': ({ organizationId, user, caseId }: CasePayload) => transfers.postTransfer(organizationId, caseActor(user), caseId),
    'hr:propose_transfer': ({ organizationId, user, memberId, toUnitId, reason }: ProposeTransferPayload) =>
        transfers.proposeTransfer(organizationId, caseActor(user), { memberId, toUnitId, reason }),
    'hr:withdraw_transfer': ({ organizationId, user, caseId }: CasePayload) => transfers.withdrawTransfer(organizationId, caseActor(user), caseId),
    // Vetting (lib/db/vetting.ts). The member's own request is ONE write (a self-filed vetting case); the decision writes
    // the clearance only for a decider who writes clearances, else the grant is owed to them.
    'hr:request_clearance': ({ organizationId, user, levelId, reason }: RequestClearancePayload) =>
        vetting.requestClearance(organizationId, caseActor(user), { levelId, reason }),
    // A caseworker opens a vetting case about a member from Casework's Open a case.
    'hr:open_vetting': ({ organizationId, user, subjectUserId, levelId, reason }: OpenVettingPayload) =>
        vetting.openVetting(organizationId, caseActor(user), { subjectUserId, levelId, reason }),
    'hr:decide_vetting': ({ organizationId, user, caseId, decision, levelId, reason }: DecideVettingPayload) =>
        vetting.decideVetting(organizationId, caseActor(user), { caseId, decision, levelId, reason }),
    // An HR reviewer without admin:user:ban reviews a ban appeal and refers it to the ban desk.
    'hr:refer_ban_appeal': ({ organizationId, user, caseId, note }: ReferBanAppealPayload) =>
        banAppeals.referBanAppeal(organizationId, caseActor(user), { caseId, note }),
    'hr:create_template': (payload: CreateTemplatePayload) => db.createInterviewTemplate(payload, payload.organizationId),
    'hr:update_template': (payload: UpdateTemplatePayload) => db.updateInterviewTemplate(payload, payload.organizationId),
    'hr:delete_template': ({ id, organizationId, baseVersion, userId }: DeleteTemplatePayload) => db.deleteInterviewTemplate(id, organizationId, { baseVersion, userId }),
    'hr:get_application_data': async ({ applicationId, organizationId, user }: GetApplicationDataPayload & WithUser) => {
        await reach(organizationId, applicationId, user, 'read');
        return db.getHRApplicationVettingData(applicationId, organizationId);
    },
    // The case writers. Each answers ids only; a refusal is a RenderableDenial in words (400, 403, 404, 409). The three a
    // case read below "full" offers (claim, break glass, the override) take a withheld row's handle as well as an id:
    // caseTargetOf (lib/caseHandle.ts) opens it for this member only (else the ONE 404), and caseAccess then decides; a case
    // the member reads withheld is acted on only by its handle (by its raw id it is the ONE 404).
    'hr:claim_case': ({ organizationId, user, caseId }: CasePayload) => {
        const t = caseTargetOf(organizationId, user?.id, caseId);
        return cases.claimCase(organizationId, t.caseId as string, caseActor(user), t.by);
    },
    'hr:reassign_case': ({ organizationId, user, caseId, toUserId }: ReassignCasePayload) =>
        cases.reassignCase(organizationId, caseId, caseActor(user), toUserId),
    'hr:open_case': ({ organizationId, user, kind, subjectUserId, complainantUserId, complainantWithheld, tier, statement }: OpenCasePayload) =>
        cases.openCase(organizationId, caseActor(user), { kind, subjectUserId, complainantUserId, complainantWithheld, tier, statement }),
    'hr:add_entry': ({ organizationId, user, caseId, kind, message, internal, statementByUserId, namedUserIds, link }: AddEntryPayload) =>
        cases.addCaseEntry(organizationId, caseId, caseActor(user), { kind, message, internal, statementByUserId, namedUserIds, link }),
    'hr:edit_entry': ({ organizationId, user, caseId, entryId, message, internal, namedUserIds }: EditEntryPayload) =>
        cases.editCaseEntry(organizationId, caseId, entryId, caseActor(user), { message, internal, namedUserIds }),
    'hr:raise_sensitivity': ({ organizationId, user, caseId, tier, reason, keepUserIds }: RaiseSensitivityPayload) =>
        cases.raiseCaseSensitivity(organizationId, caseId, caseActor(user), { tier, reason, keepUserIds }),
    'hr:add_to_access': ({ organizationId, user, caseId, memberId, canWrite, reason }: AddToAccessPayload) =>
        cases.addToCaseAccess(organizationId, caseId, caseActor(user), { userId: memberId, canWrite, reason }),
    // Off the access list (casework, full access and write in the writer, as adding).
    'hr:remove_from_access': ({ organizationId, user, caseId, memberId, reason }: RemoveFromAccessPayload) =>
        cases.removeFromCaseAccess(organizationId, caseId, caseActor(user), { userId: memberId, reason }),
    'hr:break_glass': ({ organizationId, user, caseId, reason }: CaseReasonPayload) => {
        const t = caseTargetOf(organizationId, user?.id, caseId);
        return cases.breakGlass(organizationId, t.caseId as string, caseActor(user), reason, t.by);
    },
    'hr:override_recusal': ({ organizationId, user, caseId, reason }: CaseReasonPayload) => {
        const t = caseTargetOf(organizationId, user?.id, caseId);
        return cases.overrideRecusal(organizationId, t.caseId as string, caseActor(user), reason, t.by);
    },
    'hr:refer_to_command': ({ organizationId, user, caseId, reason }: CaseReasonPayload) =>
        cases.referToCommand(organizationId, caseId, caseActor(user), reason),
    'hr:ask_response': ({ organizationId, user, caseId, dueDays }: AskResponsePayload) =>
        cases.askCaseResponse(organizationId, caseId, caseActor(user), dueDays),
    // Any session at the map; the writer answers anyone but the asked subject as if no case existed (ONE 404).
    'hr:respond_to_case': ({ organizationId, user, caseId, message }: RespondPayload) =>
        cases.respondToCase(organizationId, caseId, caseActor(user), message),
    'hr:chase': ({ organizationId, user, caseId }: CasePayload) => cases.chaseCaseResponse(organizationId, caseId, caseActor(user)),
    'hr:extend_due': ({ organizationId, user, caseId, days }: ExtendDuePayload) =>
        cases.extendCaseDue(organizationId, caseId, caseActor(user), days),
    // A vetting or conduct case one stage on or back (hr:recruiter, then caseAccess in the writer).
    'hr:move_case_stage': ({ organizationId, user, caseId, from, to, note }: MoveCaseStagePayload) =>
        cases.moveCaseStage(organizationId, caseId, caseActor(user), { from, to, note }),
    'hr:proceed_without': ({ organizationId, user, caseId }: CasePayload) => cases.proceedWithoutResponse(organizationId, caseId, caseActor(user)),
    'hr:close_case': ({ organizationId, user, caseId, reason }: CaseReasonPayload) =>
        cases.closeCase(organizationId, caseId, caseActor(user), reason),
    // The finding (hr:recruiter at the gate; with sanctions hr:manager, checked in the writer).
    'hr:record_finding': ({ organizationId, user, caseId, outcome, reason, shown, baseStage, sanctions }: FindingPayload) =>
        cases.recordFinding(organizationId, caseId, caseActor(user), { outcome, reason, shown, baseStage, sanctions }),
};
