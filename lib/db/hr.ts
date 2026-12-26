
import {
    HydratedHRApplication, ApplicationStatus, HRInterviewTemplate,
    JobPosting, HydratedHRInterview, PersonnelPosition,
} from '../../types.js';
import type { Tables } from './rows.js';
import { JOB_SELECT, OPEN_VACANCY_SELECT, OPEN_VACANCY_STATUS, POSITION_COLS, TEMPLATE_COLS, orgList, vacancyListKey, type OrgListsRead } from './orgLists.js';
import { supabase, handleSupabaseError, safeFetch, broadcastToOrg, getSystemRoles, isModuleOn } from './common.js';
import { readStages } from './peopleOpsReads/recruitment.js';
import { rowsOrThrow } from './search/text.js';
import { assertIdsInOrg } from './assertIds.js';
import { SecurityDenial, RenderableDenial, callerWordsOf } from '../errors.js';
import { securityAudit } from '../audit.js';
import { carryOutHirePromote, decideHirePromote, type HirePromote } from './hirePromote.js';
import { officeHoldersOf } from './officeGrants.js';
import { readKeyset, ascending, idKey, type KeysetPageAnswer } from './keysetRead.js';
import { memberByRsiHandle } from './users.js';
import { rsiHandleOf } from '../rsiHandle.js';
import { canReadHRCaseFiles, hrSelfScopeId, readsWholeVacancies, type HRRequester } from './hrFilters.js';
import { CASE_AUTH_SELECT, readMemberStanding, type CaseAuthRow } from './caseAccess.js';
import { startRead } from '../startRead.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { readCaseAccessMany, subjectOf } from './peopleOpsReads/access.js';
import { CASE_WORDS, caseNotFoundDenial, ownerOfFiledCase, resolveCaseOwedWork } from './hrCases.js';
import { PANEL_MAX, assertPanelWithinBound, assertSeatsMayWork } from './hrInterviews.js';
import {
    FILING_DISCORD_ID_MAX, FILING_REFERRAL_MAX, filingTextOf, openAcceptedTrack, readRecruitmentSettings, RECRUITMENT_WORDS, resolveSponsorAsk, statementOf, typedApplicantName,
} from './hrRecruitment.js';
import { hrSelfApplicationLimiter } from '../authRateLimit.js';
import { canAddMember } from './organizations.js';
import type { HireFollowUp, HireFollowUpsAnswer } from '../hireFollowUps.js';
import { grantsHold } from '../permissionHolders.js';
import { resolvePermissions } from '../permissionResolver.js';

// Confirm every interviewer/panel user id belongs to the caller's org before linking
// it to an interview. These ids are client-supplied (the dispatcher forces none of
// them), so without this an org-A recruiter could assign an org-B user, who would
// then see org-A applicant PII on their interview list.
//
// Delegates to the shared assertIdsInOrg (lib/db/assertIds.ts). Callers MUST
// persist the returned array.
async function assertHRUsersInOrg(userIds: Array<unknown> | null | undefined, organizationId: string): Promise<number[]> {
    return assertIdsInOrg('users', userIds, organizationId, {
        fn: 'assertHRUsersInOrg',
        message: 'Assigned interviewer/panel member does not belong to this organization.',
        field: 'userId',
    });
}

// BOLA guard: a client-supplied units.id must belong to the caller's org before
// it is persisted onto a transfer request (or written onto a user on approval).
// Without this an org-A member could supply an org-B unit id, leaking that org's
// full unit row via the TRANSFER_SELECT targetUnit embed (resolved by FK, not
// org-filtered) and binding a real user to it on approval.
async function assertUnitInOrg(organizationId: string, unitId: number): Promise<void> {
    if (!organizationId) throw new Error('assertUnitInOrg: organizationId is required');
    const { data } = await supabase.from('units').select('id').eq('id', unitId).eq('organization_id', organizationId).maybeSingle();
    if (!data) {
        throw new SecurityDenial('You do not have access to that resource.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId },
        });
    }
}

// BOLA guard: a client-supplied hr_interview_templates.id must belong to the
// caller's org before it is persisted onto an interview — otherwise another
// org's template name/description leaks via an interview's template embed.
async function assertTemplateInOrg(organizationId: string, templateId: number): Promise<void> {
    if (!organizationId) throw new Error('assertTemplateInOrg: organizationId is required');
    const { data } = await supabase.from('hr_interview_templates').select('id').eq('id', templateId).eq('organization_id', organizationId).maybeSingle();
    if (!data) {
        throw new SecurityDenial('You do not have access to that resource.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId },
        });
    }
}

// BOLA guard: a client-supplied personnel_positions.id must belong to the
// caller's org before it is persisted onto a job posting — otherwise another
// org's position row leaks via JOB_SELECT (and is later written onto a user on
// job approval).
async function assertPositionInOrg(organizationId: string, positionId: number): Promise<void> {
    if (!organizationId) throw new Error('assertPositionInOrg: organizationId is required');
    const { data } = await supabase.from('personnel_positions').select('id').eq('id', positionId).eq('organization_id', organizationId).maybeSingle();
    if (!data) {
        throw new SecurityDenial('You do not have access to that resource.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId },
        });
    }
}
import { toHydratedApplication, toHRInterviewTemplate, toJobPosting, toHydratedInterview, toMiniUser, toTransferRequest, toPersonnelPosition } from './mappers.js';
import { takeUpPosition } from './positionHoldings.js';
import { assertVacancyInOrg, assertNoApplicationNames, withInheritedRequirements } from './vacancies.js';
import { parseVacancyFields, VACANCY_NEEDS_POSITION } from '../vacancies.js';
import { recordChange } from './personnelChanges.js';
import { sendPushToUsers, sendPushToPermission } from '../push.js';
import { notify } from './notifications.js';
// Every push in this file now writes a durable row through the wrapper, so each
// payload carries a `notice` naming its category and subject. All fyi.
import type { PushNotice } from '../notificationSpine.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.hr' });

// ---------------------------------------------------------------------------
// The bundle fetchers here already cap (applications 200, interviews 100, transfers
// 100, logs 200); the templates, the positions and the vacancies carry theirs in
// ORG_LISTS (orgLists.ts). Every capped query also carries a deterministic .order() —
// a limit without one is an arbitrary slice.
// ---------------------------------------------------------------------------

// The non-null embeds row type accepted by toHydratedInterview, augmented with
// the joins these queries add (applicant_name via application, panel members).
type InterviewMapperRow = NonNullable<Parameters<typeof toHydratedInterview>[0]>;
type InterviewQueryRow = Omit<InterviewMapperRow, 'responses'> & {
    id: string;
    scheduled_at?: string | null;
    // organization_id is read SERVER-SIDE ONLY (the org boundary: hr_interviews has none of its own); toHydratedInterview
    // maps applicantName and nothing else off this embed.
    application?: { applicant_name?: string | null; organization_id?: string | null } | null;
};

/** The viewer's own standing (readMemberStanding), shared by the lists of one answer. */
type MemberStanding = () => ReturnType<typeof readMemberStanding>;

/**
 * Of these cases, the ones the viewer reads at caseAccess `full`, decided for the whole page at once (readCaseAccessMany:
 * standing, the viewer's rows and each case's computed recusal), so a recused reader, a party and the case's own people read
 * nothing of them. Strict: a failed read throws (never a confident short list). The hr bundle's case list keeps only these,
 * as the case file would. A case whose subject (caseAccess's: the subject, else the linked member) is not a member of the org
 * is read by no one here: a v15 application's linked_user_id carries no org-pair key, so a legacy row can name another org's
 * user, and caseAccess cannot place its recusal (readUnitOf refuses the whole page). It is left out on its own; the rest of
 * the page still answers.
 */
async function fullCaseIds(organizationId: string, viewerId: number, permissions: readonly string[], ids: readonly string[], standing?: MemberStanding): Promise<Set<string>> {
    const caseIds = [...new Set(ids)];
    if (caseIds.length === 0) return new Set();
    const { data, error } = await supabase.from('hr_applications').select(CASE_AUTH_SELECT)
        .eq('organization_id', organizationId).in('id', caseIds).limit(caseIds.length);
    if (error) throw new Error(`fullCaseIds: ${error.code ?? 'case read failed'}`);
    const rows = (data ?? []) as unknown as CaseAuthRow[];
    const members = await membersAmong(organizationId, rows.map(subjectOf).filter((s): s is number => s !== null));
    return fullAmong(organizationId, viewerId, permissions, rows, (id) => members.has(id), standing);
}

/** fullCaseIds' judgement over cases already read: `isMember` says whether a case's subject is a member of the org. */
async function fullAmong(
    organizationId: string, viewerId: number, permissions: readonly string[], rows: readonly CaseAuthRow[], isMember: (userId: number) => boolean, standing?: MemberStanding,
): Promise<Set<string>> {
    const placed = rows.filter((r) => { const s = subjectOf(r); return s === null || isMember(s); });
    // Asked for only when a case is left to judge, as readCaseAccessMany asks for its own.
    const known = placed.length > 0 ? await standing?.() : undefined;
    const access = await readCaseAccessMany(organizationId, { userId: viewerId, permissions }, placed, known);
    return new Set(placed.map((r) => r.id).filter((id) => access.get(id)?.level === 'full'));
}

/** Of these ids, the members of the org (a user row in it: readUnitOf's own test, lib/db/recusal.ts). Strict: a failed read throws. */
async function membersAmong(organizationId: string, ids: readonly number[]): Promise<Set<number>> {
    const want = [...new Set(ids)];
    if (want.length === 0) return new Set();
    const { data, error } = await supabase.from('users').select('id')
        .eq('organization_id', organizationId).in('id', want).order('id', { ascending: true }).limit(want.length);
    if (error) throw new Error(`membersAmong: ${error.code ?? 'member read failed'}`);
    return new Set(((data ?? []) as Array<{ id: number }>).map((r) => r.id));
}

// Local payload shapes mirroring the strictly-typed callers in api/actions/hr.ts.
// Defined here (rather than imported) to avoid a circular dependency, since
// api/actions/hr.ts imports this module.
interface CreateHRApplicationPayload {
    rsiHandle: string;
    name?: string;
    referral?: string;
    notes?: string;
    discordId?: string;
    userId?: number;
    assignedRecruiterId?: number | null;
    organizationId?: string;
    /** Dispatcher-injected actor (api/services.ts PAYLOAD INJECTION) — never client-set. */
    user?: { rsiHandle?: string | null; permissions?: string[] } | null;
}
interface CreateHRInterviewPayload {
    organizationId: string;
    applicationId: string;
    templateId: number;
    interviewerId: number;
    scheduledAt: string;
    panelMemberIds?: number[];
    userId?: number;
}
interface UpdateHRInterviewPayload {
    templateId?: number;
    interviewerId?: number;
    scheduledAt?: string;
    panelMemberIds?: number[];
}
interface JobPostingPayload {
    id?: string;
    title?: string;
    department?: string;
    description?: string;
    requirements?: string[];
    status?: string;
    userId?: number;
    positionId?: number | null;
    organizationId?: string;
    /** The vacancy's own facts (028); each changes only when sent. */
    mode?: unknown;
    seats?: unknown;
    closesAt?: unknown;
    commitment?: unknown;
    readerLabel?: unknown;
}
interface JobStatusPayload {
    id: string;
    status: string;
}
interface InterviewTemplatePayload {
    id?: number;
    name: string;
    description?: string;
    /** v15 sends strings (every question new); the console sends { id?, text } so a kept question keeps its id. */
    questions?: Array<string | { id?: unknown; text?: unknown }>;
    /** The protocol's updated_at as read (the compare-and-set); compared when sent. */
    baseVersion?: unknown;
    /** Dispatcher-forced actor (ACTOR_ID_FIELDS), for the audit record. */
    userId?: number;
}

// Phase 4: hr_update carries a discriminated id-only payload
// ({ jobId } / { transferId } / { templateId } / { positionId }, each optionally +
// deleted:true) so clients patch the single changed row instead of refetching the
// whole HR bundle. An application is a case, and an interview hangs off one: neither rides by id.
// NEVER put row data here — the org channel bypasses per-user filtering, and
// hr_applications.vetting_data is the most sensitive PII in the schema.
function broadcastHRUpdate(organizationId?: string, payload: Record<string, unknown> = {}) {
    broadcastToOrg(organizationId, 'hr_update', payload);
}

/**
 * The kept v15 writers below act on 028's case table, and a case is withheld from its recused readers at any tier, which
 * the staff channel cannot tell apart. So no application change carries its id: every one sends the id-less `{ kind:
 * 'case' }` (a full gated hr refetch), as the case writers do (lib/db/hrCases.ts caseChanged). v15's `{ applicationId }`
 * and the `hr_application_detail` read it drove are retired.
 */
const applicationSignal = (): Record<string, unknown> => ({ kind: 'case' });

/**
 * The kept v15 interview writers (schedule, change, reassign, delete, reopen) send what the v16 ones send
 * (lib/db/hrInterviews.ts interviewChanged): `{ kind: 'interview' }`, never an id. An interview is withheld from its case's
 * recused readers, which the staff channel cannot tell apart; the open pages re-read through their own gated reads.
 */
const interviewSignal = (): Record<string, unknown> => ({ kind: 'interview' });

// Helper to notify HR staff within a specific organization. `notice` names the row's
// category + subject; the body must be GENERIC — it fans to every HR staffer AND rides
// a web-push off the permission boundary, so the applicant's name and the job title
// stay behind the hr:view-gated case file.
async function notifyHRStaff(title: string, body: string, data: Record<string, unknown>, organizationId: string | undefined, notice: PushNotice) {
    // The audience below is org-scoped by construction, and this guard still refuses
    // before anything runs.
    if (!organizationId) throw new Error('notifyHRStaff: organizationId is required');

    // "HR staff" is `{ permission: 'hr:recruiter' }` — the people the hr:recruiter gate
    // lets through (lib/db/permissionHolders.ts usersHoldingPermission): the ladder puts
    // hr:manager and hr:admin above it, the walk is this org's roles first, deleted
    // members and the system Client role are out, and there is no system-Admin top-up.
    // Best-effort: the wrapper writes a row per recipient before it pushes, and a
    // notification failure must never fail the application that triggered it.
    try {
        await sendPushToPermission('hr:recruiter', {
            title,
            body,
            tag: 'hr-alert',
            data,
            notice,
        }, organizationId);
    } catch (err) {
        log.warn('notifyHRStaff: notification failed', { organizationId, err });
    }
}

// Application select (list + by-id detail) — vetting_data DELIBERATELY EXCLUDED
// (background-check PII; lazy-loaded per-applicant via hr:get_application_data).
// updated_at is the LWW key for Phase 4 realtime patches. Shared so the by-id
// fetcher keeps read-parity with the list. kind: the application file is drawn only on an application
// (applicationFileVerdict), and a conduct case opened in v16 has no referral source to tell it by.
const APPLICATION_SELECT = `
            id, applicant_name, applicant_discord_id, rsi_handle, status, kind, referral_source, notes, assigned_recruiter_id, linked_user_id, created_at, updated_at,
            assignedRecruiter:users!hr_applications_assigned_recruiter_id_fkey(id, name, avatar_url, role_id, discord_id, rsi_handle)
        `;

// The case table also holds ban appeals and Restricted or Sealed cases now, which only caseAccess may open
// (lib/db/caseAccess.ts). Everything the v15 screens file is Routine (the column's default), so they lose nothing;
// without this the bundle hands every HR reader a ban appeal and every tier.
const V15_CASE_KINDS: string[] = ['application', 'transfer', 'vetting', 'conduct'];
const V15_CASE_TIER = 'routine';

// Optimized: Remove interviews join (fetched separately)
export async function getHRApplications(organizationId?: string): Promise<HydratedHRApplication[]> {
    if (!organizationId) throw new Error('getHRApplications: organizationId is required');

    // vetting_data intentionally excluded — the bulk list never ships the whole
    // pool's background-check PII (lazy-loaded per-applicant via hr:get_application_data).
    const data = await safeFetch(staffCasesQuery(organizationId, APPLICATION_SELECT), [], 'Failed to get applicants');
    return staffCasesOf(data as unknown as Parameters<typeof toHydratedApplication>[0][]);
}

/** The staff case list's rows (the newest 200 Routine cases of v15's kinds), with the columns asked for. */
const staffCasesQuery = <S extends string>(organizationId: string, select: S) =>
    supabase.from('hr_applications')
        .select(select)
        .eq('sensitivity', V15_CASE_TIER)
        .in('kind', V15_CASE_KINDS)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(200);

function staffCasesOf(data: Parameters<typeof toHydratedApplication>[0][]): HydratedHRApplication[] {
    // Map applications without logs/interviews initially. Also drop vettingData
    // (background-check verdicts + free-text adjudication — the most sensitive
    // applicant PII) from the bulk list: the UI renders it for ONE applicant at a
    // time, so the case file's vetting checks (VettingChecks) lazy-load it via
    // hr:get_application_data rather than every recruiter's browser receiving the
    // whole pool's vetting.
    const apps = data.map(toHydratedApplication);
    for (const a of apps) a.vettingData = undefined;
    return apps;
}

/** The list with what judges each case (CASE_AUTH_SELECT) and whether its subject is a member of the org (membersAmong). */
export const JUDGED_CASES_SELECT = `${APPLICATION_SELECT}, sensitivity, subject_user_id, complainant_user_id, complainant_withheld, outcome, ladder_stage, court_from_stage, ban_id, stage_due_at, case_subject:users!hr_applications_subject_fkey(id, organization_id), case_linked:users!hr_applications_linked_user_id_fkey(id, organization_id)`;
type JudgedCaseRow = Parameters<typeof toHydratedApplication>[0] & CaseAuthRow & {
    case_subject?: { id: number; organization_id: string | null } | null;
    case_linked?: { id: number; organization_id: string | null } | null;
};

// The hr bundle's staff case list, read as the interview list beside it is: only the cases this reader reads at caseAccess
// `full` (fullCaseIds), so a recused caseworker, the case's subject and a party get nothing of the case. A reader who cannot
// be placed reads none; a failed access read throws.
async function getReadableHRApplications(organizationId: string, requester: HRRequester | undefined, standing?: MemberStanding): Promise<HydratedHRApplication[]> {
    const viewerId = hrSelfScopeId(requester);
    if (viewerId === undefined) return [];
    // The list, the columns that judge it and its subjects' org are one read. A read that fails, or a database that cannot embed
    // it, is the pieces, each with its own rule (the list through safeFetch, the case read strict).
    const { data, error } = await staffCasesQuery(organizationId, JUDGED_CASES_SELECT as string);
    const judged = !error && Array.isArray(data) ? data as unknown as JudgedCaseRow[] : null;
    if (judged && judged.every((r) => r.case_subject !== undefined && r.case_linked !== undefined)) {
        const members = new Set<number>();
        for (const r of judged) for (const u of [r.case_subject, r.case_linked]) if (u && u.organization_id === organizationId) members.add(u.id);
        const read = await fullAmong(organizationId, viewerId, requester?.permissions ?? [], judged, (id) => members.has(id), standing);
        return staffCasesOf(judged).filter((a) => read.has(a.id));
    }
    const apps = await getHRApplications(organizationId);
    const full = await fullCaseIds(organizationId, viewerId, requester?.permissions ?? [], apps.map((a) => a.id), standing);
    return apps.filter((a) => full.has(a.id));
}

// Lazy-load the vetting data for a single application (org-scoped). Backs
// hr:get_application_data — the bulk getHRApplications list no longer ships it.
export async function getHRApplicationVettingData(applicationId: string, organizationId?: string) {
    if (!organizationId) throw new Error('getHRApplicationVettingData: organizationId is required');
    // A failed read throws, never answers "nothing stored": the file seeds its checks from this answer and saves them.
    const { data, error } = await supabase.from('hr_applications').select('vetting_data')
        .eq('id', applicationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read application data' });
    return data?.vetting_data ?? null;
}

export async function getHRApplicationLogs(applicationId: string, organizationId?: string) {
    if (!organizationId) throw new Error('getHRApplicationLogs: organizationId is required');

    // hr_application_logs has no organization_id column — verify the parent
    // application belongs to the caller's org before returning any logs.
    const { count } = await supabase.from('hr_applications').select('id', { count: 'exact', head: true })
        .eq('id', applicationId)
        .eq('organization_id', organizationId);
    if (!count) {
        throw new SecurityDenial('Application not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, applicationId },
        });
    }

    // The writer embed names its key. The read is strict: a failure reaches the file as "couldn't be read", never as an empty
    // log, so it does not go through safeFetch.
    const { data: logRows, error: logsError } = await supabase.from('hr_application_logs')
        .select('id, application_id, user_id, action_type, message, created_at, user:users!hr_application_logs_user_id_fkey(id, name, avatar_url, role_id, discord_id, rsi_handle)')
        .eq('application_id', applicationId)
        .order('created_at', { ascending: false })
        // Bound the append-only audit trail (matches the limit caps on the other
        // HR list fetchers); a long-lived case file would otherwise grow unbounded.
        .limit(200);
    handleSupabaseError({ error: logsError, message: 'getHRApplicationLogs: the log read failed' });

    type HRApplicationLogRow = Tables<'hr_application_logs'> & { user?: Parameters<typeof toMiniUser>[0] };
    const logsData = (logRows ?? []) as unknown as HRApplicationLogRow[];

    return logsData.map((l) => ({
        id: l.id,
        applicationId: l.application_id,
        userId: l.user_id,
        actionType: l.action_type,
        message: l.message,
        createdAt: l.created_at,
        user: toMiniUser(l.user) || undefined
    }));
}

/** A self filer asking for a conduct case (403): casework opens one. */
export const SELF_CONDUCT_REFUSED_WORDS = 'A conduct case is opened by People Ops, not filed here.';

/** A case file's words when the applicant's handle cannot be resolved to one member or to nobody. */
export const HR_HANDLE_UNCHECKED_MESSAGE = "The applicant's RSI handle couldn't be checked. Try again.";
export const HR_HANDLE_AMBIGUOUS_MESSAGE = "More than one member has that RSI handle, so it can't be matched to one of them.";

/**
 * The kind from the referral source, an internal application, the first rung of the other kinds' ladders, and the
 * member as the subject.
 */
export function caseShapeOfReferral(referral: string | null | undefined, linkedUserId: number | null): {
    kind: 'application' | 'transfer' | 'vetting' | 'conduct';
    internal: boolean;
    ladder_stage: 'losing_unit' | 'requested' | 'reported' | null;
    subject_user_id: number | null;
} {
    switch (referral) {
        case 'INTERNAL_TRANSFER': return { kind: 'transfer', internal: false, ladder_stage: 'losing_unit', subject_user_id: linkedUserId };
        case 'SECURITY_VETTING': return { kind: 'vetting', internal: false, ladder_stage: 'requested', subject_user_id: linkedUserId };
        case 'INTERNAL_CASE': return { kind: 'conduct', internal: false, ladder_stage: 'reported', subject_user_id: linkedUserId };
        default: {
            const r = referral ?? '';
            const internal = r === 'INTERNAL_JOB' || r.startsWith('Internal Application:') || r.startsWith('Job:');
            return { kind: 'application', internal, ladder_stage: null, subject_user_id: null };
        }
    }
}

export async function createHRApplication(payload: CreateHRApplicationPayload, organizationId?: string) {
    // 1. Check if RSI Handle belongs to a registered user within this org.
    //
    // EXACT identity match. This lookup decides `linked_user_id`, which later
    // drives promoteUserToMember and the position/rank change on approval — so a
    // widened match is a confused deputy: a member could plant an application
    // pointing at someone else, and the recruiter who approves it mutates the
    // wrong account. It also returns that user's discord_id, a permission-gated
    // field, making an unescaped pattern an existence-and-PII oracle for any
    // authenticated member (both entry points are gated on user:manage:self).
    // Checked trimmed, so matched and stored trimmed.
    const checkedHandle = rsiHandleOf(payload.rsiHandle);
    if (checkedHandle === null) {
        throw new Error('That is not a valid RSI handle.');
    }
    payload = { ...payload, rsiHandle: checkedHandle };
    // Fail CLOSED — the `if (organizationId)` shape let this resolve a same-handle
    // user in ANOTHER tenant, which is both a cross-tenant discord_id oracle and a
    // cross-tenant linked_user_id. The comment above says "within this org"; now it
    // is enforced.
    if (!organizationId) throw new Error('createHRApplication: organizationId is required');
    // Any member reaches this door (a Client is refused at the dispatcher) and every recruiter's list reads what it stores, so each text is held to its bound first,
    // before the throttle spends (hr:apply's own rule for the statement).
    const bounded = { organizationId, userId: payload.userId };
    const notes = statementOf(payload.notes, bounded);
    payload = {
        ...payload,
        referral: filingTextOf(payload.referral, FILING_REFERRAL_MAX, bounded),
        discordId: filingTextOf(payload.discordId, FILING_DISCORD_ID_MAX, bounded),
    };

    // SELF-SCOPE. The entry point is gated on the user:manage:self pseudo-perm, i.e. "any valid session"
    // — so without this ANY member could file for ANY roster handle. That is two defects at once: the
    // lookup below returns that user's discord_id (a permission-gated field, blanked by
    // stripSensitiveUserFields on every read path) and rsiHandle is in ROSTER_SAFE_FIELDS, so the pair is
    // a per-handle Discord-ID oracle over the whole roster; and the row it writes carries linked_user_id,
    // which drives promoteUserToMember on approval — the confused deputy the comment above names.
    //
    // Recruiter tier may file for anyone (AddProspectModal / AddCaseFileModal /
    // ScheduleInterviewModal — already behind exactly this triple at ATSTab.tsx:62).
    // Everyone else may only file for their OWN handle, which is what the three
    // self-service callers already send (ClientApplyModal, RequestClearanceModal,
    // CreateTransferModal all pass currentUser.rsiHandle).
    const actorPerms = payload.user?.permissions;
    const isRecruiter = Array.isArray(actorPerms)
        && ['hr:recruiter', 'hr:manager', 'hr:admin'].some(p => actorPerms.includes(p));
    if (!isRecruiter) {
        const own = payload.user?.rsiHandle;
        if (typeof own !== 'string' || own.toLowerCase() !== payload.rsiHandle.toLowerCase()) {
            throw new SecurityDenial('You can only file an application for your own RSI handle.', {
                auditEvent: 'authz.self_scope.denied',
                fields: { organizationId, userId: payload.userId },
            });
        }
        // A conduct case is opened by casework (hr:open_case), never by a self filer, so this any-session wire (a
        // Client reaches it) writes no case about anyone. Refused before the throttle spends.
        if (payload.referral === 'INTERNAL_CASE') {
            throw new RenderableDenial(SELF_CONDUCT_REFUSED_WORDS, {
                auditEvent: 'authz.hr_case.denied', clientCode: 'CASE_PERMISSION', httpStatus: 403,
                fields: { organizationId, userId: payload.userId },
            });
        }
        // Self-service submissions are throttled; recruiter tooling is not.
        //
        // Both entry points sit on user:manage:self ("any valid session"), and each
        // call writes an application row, an application-log entry AND a push
        // notification to every HR staffer in the org. Unbounded, one member could
        // bury the recruiting queue and spam every recruiter's device — the
        // self-scope guard above stops them filing for OTHER handles but not for
        // their own, repeatedly. Filing twenty case files in an afternoon IS the
        // recruiter's job, so the cap sits inside this branch.
        const { ok } = hrSelfApplicationLimiter.check(`${organizationId}:${payload.userId}`);
        if (!ok) {
            throw new Error('You have submitted several applications recently. Please wait before filing another.');
        }
    }

    // Live members only: a departed member's handle (one kept from before v16) never links a new case file, copies their
    // Discord id, or lets an approval promote the deleted account. rsiHandleOf above already refuses a blank handle. The
    // one live member beside a departed row with the same handle is the applicant. A lookup that failed, or that matched
    // two live members (rsi_handle has no unique index), is not "nobody": the case file would be filed unlinked, so it is
    // refused in words.
    const found = await memberByRsiHandle<{ id: number; discord_id: string; name: string; role_id: number | null }>(
        organizationId, payload.rsiHandle, 'id, discord_id, name, role_id');
    if (!found.ok) {
        log.warn('createHRApplication: the applicant handle lookup failed', { organizationId, code: found.code });
        throw new Error(HR_HANDLE_UNCHECKED_MESSAGE);
    }
    if (found.ambiguous) throw new Error(HR_HANDLE_AMBIGUOUS_MESSAGE);
    const existingUser = found.row;

    const linkedUserId = existingUser ? existingUser.id : null;
    const applicantDiscordId = existingUser ? existingUser.discord_id : (payload.discordId || 'Unknown');
    // A registered member's own name; anyone else's as it was typed (one rule with hr:add_applicant), or the handle when none was.
    const noName = payload.name === undefined || payload.name === null || (typeof payload.name === 'string' && payload.name.trim() === '');
    let applicantName: string;
    if (existingUser) applicantName = existingUser.name;
    else if (noName) applicantName = checkedHandle;
    else applicantName = typedApplicantName(payload.name, { organizationId, userId: payload.userId });

    // BOLA: a client-supplied recruiter must be in this org (the userId fallback is
    // the dispatcher-forced actor, already in-org, so only the explicit value needs
    // checking). Without it a foreign user is bound + surfaced via the embed.
    if (payload.assignedRecruiterId != null && organizationId) {
        await assertHRUsersInOrg([payload.assignedRecruiterId], organizationId);
    }

    // A self filer who is not placed as a member (a Client by ROLE ID, or a caller the Client role cannot be placed for)
    // files an APPLICATION and nothing else: the referral never makes it a transfer, vetting or conduct case. People Ops
    // being off refuses a self filing here too, as hr:apply is refused at the dispatcher.
    let shape = caseShapeOfReferral(payload.referral, linkedUserId);
    if (!isRecruiter) {
        const sysRoles = await getSystemRoles(organizationId);
        const clientRoleId = sysRoles.client?.id;
        const self = existingUser && existingUser.id === payload.userId ? existingUser as { id: number; role_id?: number | null } : null;
        const placedMember = !!self && typeof clientRoleId === 'number' && self.role_id !== clientRoleId;
        if (!placedMember) {
            shape = { kind: 'application', internal: false, ladder_stage: null, subject_user_id: null };
            if (self && typeof clientRoleId === 'number' && self.role_id === clientRoleId && !(await isModuleOn(organizationId, 'hr'))) {
                throw new RenderableDenial('People Ops is switched off in this organisation.', {
                    auditEvent: 'authz.hr_recruitment.denied', clientCode: 'PEOPLE_OPS_OFF', httpStatus: 403, fields: { organizationId, userId: payload.userId },
                });
            }
        }
    }

    // v15's transfer modal files its case with a second call, after hr:request_transfer, which now opens the transfer
    // case itself (lib/db/transfers.ts). That second call answers the member's open transfer, never a twin. A transfer is
    // filed here by its member alone: anyone else moves a member by proposing it on their record (hr:propose_transfer,
    // where an open transfer is named only to an opener who may see it), so this door never answers another member's open
    // transfer (a Sealed one included). Refused in the same words whoever the handle names.
    if (shape.kind === 'transfer') {
        const { openSelfTransferOf, TRANSFER_WORDS } = await import('./transfers.js');
        if (linkedUserId === null || linkedUserId !== payload.userId) {
            throw new RenderableDenial(TRANSFER_WORDS.proposeOnRecord, {
                auditEvent: 'hr.transfer.refused', outcome: 'refused', clientCode: 'TRANSFER_PROPOSE', httpStatus: 409,
                fields: { organizationId, userId: payload.userId },
            });
        }
        const open = await openSelfTransferOf(organizationId, linkedUserId);
        if (open) return { id: open };
    }

    // An application starts on the org's first stage (best-effort: an unread pipeline files it with none), and says who
    // opened it, so the v16 board and the filer's own requests list it beside every hr:apply.
    let firstStage: { id: string; dueDays: number | null } | null = null;
    if (shape.kind === 'application') {
        try {
            firstStage = (await readStages(organizationId))[0] ?? null;
        } catch (err) {
            log.warn('createHRApplication: the pipeline could not be read; filed with no stage', { organizationId, err });
        }
    }
    const filedAt = Date.now();

    // The owner by the case owner rule (lib/db/hrCases.ts ownerOfFiledCase), as every other door that names one: a recruiter
    // filer owns the case only when they do casework and are free of it (never its subject or applicant, never recused by the
    // chain), else it opens unowned; a member they name is refused in words. A self filer never owns their own filing.
    let assignedRecruiterId: number | null = null;
    if (isRecruiter) {
        const named = payload.assignedRecruiterId !== undefined;
        const candidate = named ? payload.assignedRecruiterId : payload.userId;
        if (typeof candidate === 'number') {
            assignedRecruiterId = await ownerOfFiledCase(organizationId, { kind: shape.kind, subjectUserId: shape.subject_user_id, linkedUserId },
                candidate, named, payload.userId);
        }
    }

    const { data, error } = await supabase.from('hr_applications').insert({
        applicant_name: applicantName,
        applicant_discord_id: applicantDiscordId,
        organization_id: organizationId,
        rsi_handle: payload.rsiHandle,
        // A filing narrowed to an application keeps the v15 screens' application word, never the referral it asked for.
        referral_source: shape.kind === 'application' && caseShapeOfReferral(payload.referral, null).kind !== 'application'
            ? 'WEBSITE_APPLICATION' : payload.referral,
        notes,
        linked_user_id: linkedUserId,
        assigned_recruiter_id: assignedRecruiterId,
        origin: isRecruiter ? 'staff' : 'self',
        ...(firstStage ? {
            stage_id: firstStage.id,
            stage_entered_at: new Date(filedAt).toISOString(),
            stage_due_at: firstStage.dueDays !== null ? new Date(filedAt + firstStage.dueDays * 86_400_000).toISOString() : null,
        } : {}),
        ...shape
        // The ONLY field any consumer reads off this result is `id`
        // (ScheduleInterviewModal newApp.id; every other caller discards it), and a wider
        // returning clause echoed applicant_discord_id straight back to the caller. The
        // case-file body rehydrates through the hr:view-gated `hr` subset that
        // broadcastHRUpdate below already triggers.
    }).select('id').single();

    handleSupabaseError({ error, message: 'Failed to file application' });

    if (data) {
        // Log creation
        await addApplicationLogAfter(data.id, 'STATUS_CHANGE', 'Application received.', payload.userId || null, organizationId); // payload.userId passed from RPC if available

        // Notify HR Staff — generic body (the applicant's name + referral fanned to the
        // whole HR group is case-file content; it lives behind the gated read). Subject:
        // the application. Pickup is owed work, but its resolve path (assign / status
        // change) is the HR module session's pair, not this one.
        await notifyHRStaff(
            'New Case File',
            'A new application is waiting for pickup.',
            { url: '/hr', applicationId: data.id },
            organizationId,
            { category: 'work', source: 'hr', sourceId: data.id, link: 'hr' },
        );
    }

    await broadcastHRUpdate(organizationId, applicationSignal());
    return data;
}

// The hire's promote rule lives in lib/db/hirePromote.ts, shared with the v16 accept (lib/db/hrRecruitment.ts) so the two
// wires can never disagree. tests/officeGrantsRoleOnly.test.ts holds the v15 wire to it.
export { HIRE_PERMISSION, HIRE_NEEDS_ROLE_WORDS, HIRE_ROLES_UNREADABLE_WORDS } from './hirePromote.js';

/**
 * The v15 hire's promote decision (lib/db/hirePromote.ts decideHirePromote): read the application's applicant, then the
 * shared rule. Nothing is written before it answers.
 */
async function decideV15HirePromote(applicationId: string, hirerId: number | undefined, organizationId: string): Promise<HirePromote | null> {
    const { data: app, error } = await supabase.from('hr_applications').select('linked_user_id, internal')
        .eq('id', applicationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to update application' });
    const a = app as { linked_user_id?: number | null; internal?: boolean | null } | null;
    return decideHirePromote(organizationId, applicationId, a?.linked_user_id, hirerId, { internal: a?.internal === true });
}

/** The three decisions and on hold; any other status is none. */
const V15_APPLICATION_OUTCOME: Readonly<Partial<Record<ApplicationStatus, 'accepted' | 'declined' | 'withdrawn' | 'on_hold'>>> = Object.freeze({
    [ApplicationStatus.Hired]: 'accepted', [ApplicationStatus.Rejected]: 'declined', [ApplicationStatus.Withdrawn]: 'withdrawn',
    [ApplicationStatus.OnHold]: 'on_hold',
});

/**
 * Whether the application holds the decision one call wrote, read from the row after the write's answer was lost (its outcome,
 * and the decided_at and decided_by it stamped: decided_at is written as sent, while updated_at is the touch trigger's own).
 * Read twice, as an adjustment is (finances.ts adjustmentAsItStands); a read that fails both times is no proof, so false.
 */
async function decisionStands(organizationId: string, id: string, wrote: { outcome: string; decidedAt: string; decidedBy: number | null }): Promise<boolean> {
    const read = () => supabase.from('hr_applications').select('outcome, decided_at, decided_by')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    let { data, error } = await read();
    if (error) ({ data, error } = await read());
    if (error) {
        log.warn('application status: what the decision came to could not be read', { organizationId, applicationId: id, code: error.code ?? null });
        return false;
    }
    const row = data as { outcome?: string | null; decided_at?: string | null; decided_by?: number | null } | null;
    const at = row?.decided_at ? Date.parse(row.decided_at) : Number.NaN;
    return !!row && row.outcome === wrote.outcome && Number.isFinite(at) && at === Date.parse(wrote.decidedAt)
        && (row.decided_by ?? null) === wrote.decidedBy;
}

export async function updateApplicationStatus(id: string, status: ApplicationStatus, notes?: string, userId?: number, organizationId?: string): Promise<HireFollowUpsAnswer> {
    if (!organizationId) throw new Error('updateApplicationStatus: organizationId is required');

    const { data: cur, error: ce } = await supabase.from('hr_applications').select('kind, outcome, linked_user_id, referral_source, vacancy_id, internal')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: ce, message: 'Failed to update application' });
    const card = cur as { kind?: string | null; outcome?: string | null; linked_user_id?: number | null; referral_source?: string | null; vacancy_id?: string | null; internal?: boolean | null } | null;
    const was = card?.outcome ?? null;
    const target = card?.kind === 'application' ? V15_APPLICATION_OUTCOME[status] ?? null : undefined;
    // A decision (Hired, Rejected, Withdrawn, On Hold) over an application already decided (withdrawn, closed, declined,
    // accepted) is refused in words, and a hire over a held one as the v16 accept refuses it: before the promote is decided
    // and before anything is written, so the Client promote never runs for it.
    const refused = (words: string, clientCode: string) => new RenderableDenial(words, {
        auditEvent: 'hr.recruitment.refused', outcome: 'refused', clientCode, httpStatus: 409,
        fields: { organizationId, applicationId: id, actorUserId: userId ?? null },
    });
    if (typeof target === 'string' && was !== null && was !== 'on_hold') throw refused(CASE_WORDS.decided, 'CASE_DECIDED');
    if (target === 'accepted' && was === 'on_hold') throw refused(RECRUITMENT_WORDS.onHold, 'APPLICATION_ON_HOLD');

    // A job application's hire takes up its own posting's position (jobPositionOf: its vacancy, else its owned twin), read
    // here before anything is written (a failed read writes nothing) and taken below only by the decision this call writes.
    const hireMemberId = typeof card?.linked_user_id === 'number' && card.linked_user_id > 0 ? card.linked_user_id : null;
    const hirePosition = target === 'accepted' && hireMemberId !== null
        ? await jobPositionOf(organizationId, id, hireMemberId, card?.referral_source ?? null, card?.vacancy_id ?? null)
        : null;

    // A hire that would make a Client a Member needs the hire permission from the hirer's ROLE. Refused before any
    // write (the status, the promote, the probation and the log line all wait on it).
    const promote = status === ApplicationStatus.Hired ? await decideV15HirePromote(id, userId, organizationId) : null;
    const promoteUserId = promote?.memberId ?? null;
    // A member already here (not a Client, so no promote) is put on probation only by a hirer above them, as hr:open_track and the
    // v16 accept judge it (lib/db/hrOnboarding.ts), refused before any write.
    if (target === 'accepted' && was === null && promote === null && hireMemberId !== null && card?.internal !== true) {
        const { assertBelowActor } = await import('./hrOnboarding.js');
        await assertBelowActor(organizationId, { userId: typeof userId === 'number' ? userId : 0 }, hireMemberId,
            { fn: 'updateApplicationStatus', organizationId, applicationId: id, userId: userId ?? null });
    }
    // As the v16 accept holds it: a hire that makes a Client a member checks the member cap it would spend before
    // anything is written (the file's hire promotes on the server only, here), refused in words with the cap's numbers.
    if (promote) {
        let cap: Awaited<ReturnType<typeof canAddMember>>;
        try {
            cap = await canAddMember(organizationId);
        } catch (err) {
            log.warn('hire: the member cap could not be read', { organizationId, applicationId: id, err });
            throw new RenderableDenial(RECRUITMENT_WORDS.unreadable, {
                auditEvent: 'hr.recruitment.refused', outcome: 'refused', clientCode: 'HIRE_CAP_UNREADABLE', httpStatus: 503,
                fields: { organizationId, applicationId: id, actorUserId: userId ?? null },
            });
        }
        if (!cap.allowed) {
            throw new RenderableDenial(RECRUITMENT_WORDS.atCap(cap.currentCount, cap.limit ?? cap.currentCount), {
                auditEvent: 'hr.recruitment.refused', outcome: 'refused', clientCode: 'HIRE_AT_CAP', httpStatus: 409,
                fields: { organizationId, applicationId: id, actorUserId: userId ?? null },
                data: { currentCount: cap.currentCount, limit: cap.limit, reason: cap.reason ?? null, tier: cap.tier, ...(cap.nextTier ? { nextTier: cap.nextTier } : {}) },
            });
        }
    }

    // The `notes` payload here is a log/rationale message (decision rationale,
    // system-override reason, etc.), NOT an update to hr_applications.notes —
    // that column holds the immutable initial statement / report rendered as
    // "Initial Statement / Report" in the case file UI. Writing the rationale
    // here would clobber the original report. The log entry below captures the
    // rationale; the column is left alone.
    const updates: Partial<Tables<'hr_applications'>> = { status, updated_at: new Date().toISOString() };

    // An outcome is written only over none or on hold (a decision already made stands, refused above); a status off hold
    // clears on hold.
    let decided: 'accepted' | 'declined' | 'withdrawn' | null = null;
    if (target !== undefined && (was === null || was === 'on_hold') && target !== was) {
        const stamp = updates.updated_at as string;
        if (target === 'on_hold') {
            Object.assign(updates, { outcome: 'on_hold' });
        } else if (target === null) {
            if (was === 'on_hold') Object.assign(updates, { outcome: null });
        } else {
            decided = target;
            Object.assign(updates, { outcome: target, decided_by: typeof userId === 'number' ? userId : null, decided_at: stamp });
            if (target === 'declined') {
                const { cooldownDays } = await readRecruitmentSettings(organizationId);
                Object.assign(updates, { outcome_shown: null, reapply_after: cooldownDays > 0 ? new Date(Date.parse(stamp) + cooldownDays * 86_400_000).toISOString() : null });
            }
        }
    }

    let write = supabase.from('hr_applications').update(updates)
        .eq('id', id)
        .eq('organization_id', organizationId);
    // Every write on an application is a compare-and-set on the outcome read (a decision made meanwhile is never written
    // over, and nothing after this runs for it: no promote, no track, no log line).
    const onOutcome = target !== undefined;
    if (onOutcome) write = was === null ? write.is('outcome', null) : write.eq('outcome', was);
    const answer = await write.select('id');
    let wrote = (answer.data ?? []) as unknown[];
    // A decision whose answer was lost short of the database (no SQLSTATE: a failed fetch, a reset socket) may have committed,
    // and a retry is refused as decided, so nothing after it would ever run. The row says, as an adjustment's apply is read
    // (finances.ts adjustmentAsItStands) and a transfer's move: one holding this call's own decision stamp stands, and its
    // follow-ups run. Anything else fails as before.
    if (answer.error && decided !== null && !/^[0-9A-Z]{5}$/.test(String(answer.error.code ?? ''))
        && await decisionStands(organizationId, id, { outcome: decided, decidedAt: String(updates.decided_at), decidedBy: updates.decided_by ?? null })) {
        log.warn('application status: the decision landed though its answer was lost', { organizationId, applicationId: id, code: answer.error.code ?? null });
        wrote = [{ id }];
    } else {
        handleSupabaseError({ error: answer.error, message: 'Failed to update application' });
    }
    if (wrote.length === 0) {
        if (onOutcome) {
            throw new RenderableDenial(CASE_WORDS.changed, {
                auditEvent: 'hr.recruitment.refused', outcome: 'refused', clientCode: 'CASE_CHANGED', httpStatus: 409,
                fields: { organizationId, applicationId: id, actorUserId: userId ?? null },
            });
        }
        // Nothing written: the case is gone since the gate read it (legacyCaseReach). The gate's own 404, before any step that
        // follows a write; never a cross-org denial, since the gate found it this org's.
        throw caseNotFoundDenial({ fn: 'updateApplicationStatus', organizationId, userId: userId ?? null, caseId: id });
    }

    // From here the write stands (a decision is written): every step after it is best-effort and logged, never answered as a
    // failed decision, so a hire whose resolve, promote, track, position or log line fails answers 200 with the rest applied.
    // The answer names the hire's parts that did not land (the promote, the track, the position), so the file can say which
    // to do by hand (lib/hireFollowUps.ts).
    const notApplied: HireFollowUp[] = [];
    const after =async (step: string, run: () => Promise<unknown>): Promise<void> => {
        try {
            await run();
        } catch (err) {
            log.warn(`application status: ${step} failed after the write`, { organizationId, applicationId: id, err });
        }
    };
    if (decided) {
        const by = typeof userId === 'number' ? { by: 'user' as const, userId } : { by: 'system' as const, reason: 'decided' };
        await after('the owed work resolve', () => resolveCaseOwedWork(organizationId, id, by));
        await after('the sponsor ask resolve', () => resolveSponsorAsk(organizationId, id, by));
    }

    // Auto-promote Client to Member when a recruitment application is hired
    if (status === ApplicationStatus.Hired) {
        const { data: app, error: appError } = await supabase.from('hr_applications').select('linked_user_id, referral_source, organization_id, internal')
            .eq('id', id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (appError) log.warn('hire: the application could not be read again, so no promote, track or position', { organizationId, applicationId: id, code: appError.code });
        // What this hire owes after its decision, judged from the read before the write; each that does not land is answered
        // (a failed re-read runs none of them).
        const memberDue = promote !== null && (!onOutcome || decided === 'accepted');
        const trackDue = decided === 'accepted' && hireMemberId !== null
            && (app ? (app as { internal?: boolean | null }).internal : card?.internal) !== true;
        const positionDue = decided === 'accepted' && hirePosition !== null;
        const landed = new Set<HireFollowUp>();

        if (app?.linked_user_id) {
            const orgId = organizationId || app.organization_id;

            // Auto-promote Client to Member on hire, regardless of referral source. Manually-added prospects come in with
            // referral_source values like 'NEW_USER' or 'REFERRAL' rather than 'WEBSITE_APPLICATION', but a hired Client
            // should always become a Member — otherwise their probation entry is invisible in the dashboard's probation list
            // (which filters out Clients) and they remain unable to act as a member of the org. No-op for users who are
            // already Member-or-higher (job applicants etc). Only the member decideHirePromote named (the hirer's role was
            // checked for exactly them), and only while they are still on the Client role (a narrowing re-check; it can skip a
            // promote, never add one). Carried out by the shared rule (a departed member's rejoin clears the stamp before the
            // promote).
            let promoted = false;
            if (orgId && promote && promoteUserId === app.linked_user_id && (!onOutcome || decided === 'accepted')) {
                try {
                    promoted = (await carryOutHirePromote(orgId, promote, typeof userId === 'number' ? userId : null)) === 'promoted';
                    // 'moved': they left the Client role meanwhile, so this hire had nobody to promote.
                    landed.add('member');
                } catch (e) {
                    log.warn('hire auto-promote to member failed', { applicationId: id, userId: app.linked_user_id, err: e });
                }
            }

            // The board's hire opens the joining member's onboarding track "accepted, not started", the same track the
            // accept opens (lib/db/hrRecruitment.ts openAcceptedTrack), so a member hired here is on the Onboarding page.
            // Only on the decision itself (an outcome written now), never an internal move, and only for a member: a
            // promote that did not happen leaves a Client, who has no track.
            if (decided === 'accepted' && (app as { internal?: boolean | null }).internal !== true && (promote === null || promoted)) {
                const memberId = app.linked_user_id;
                await after('the onboarding track', async () => {
                    if (await openAcceptedTrack(organizationId, memberId, id, String(updates.decided_at ?? updates.updated_at)) !== null) landed.add('track');
                });
            }

            // Probation has ONE source, the onboarding track (its length from People Ops' setup,
            // lib/db/hrOnboarding.ts). v15's stamp of users.probation_start / _end from hrConfig.probationDays is gone.
        }

        // The job's position, only by the decision written above (its compare-and-set), for the member it was read for.
        // Best-effort after the decision, as the v16 accept takes it: the hire stands, so a failure is logged, never answered
        // as a failed decision.
        if (decided === 'accepted' && hirePosition !== null && hireMemberId !== null && app?.linked_user_id === hireMemberId) {
            try {
                await takeUpJobPosition(organizationId, hireMemberId, hirePosition, userId);
                landed.add('position');
            } catch (err) {
                log.warn('hire: the job position could not be taken up', { organizationId, applicationId: id, err });
            }
        }
        if (memberDue && !landed.has('member')) notApplied.push('member');
        if (trackDue && !landed.has('track')) notApplied.push('track');
        if (positionDue && !landed.has('position')) notApplied.push('position');
    }

    if (userId) {
        // Combine status + notes into a single log entry when both arrive together
        // (the common path: the v15 application file, retired, sent notes alongside
        // a status flip). Logging two separate entries with a generic "Recruiter
        // notes updated." duplicates the timeline and hides the actual decision
        // rationale that the recruiter typed.
        const trimmedNote = typeof notes === 'string' ? notes.trim() : '';
        const noteSnippet = trimmedNote.length > 280 ? `${trimmedNote.slice(0, 277)}...` : trimmedNote;

        if (status && trimmedNote) {
            await after('the log line', () => addApplicationLog(id, 'STATUS_CHANGE', `Status updated to ${status} · ${noteSnippet}`, userId, organizationId));
        } else if (status) {
            await after('the log line', () => addApplicationLog(id, 'STATUS_CHANGE', `Status updated to ${status}`, userId, organizationId));
        } else if (notes !== undefined && trimmedNote) {
            await after('the log line', () => addApplicationLog(id, 'NOTE', `Recruiter note: ${noteSnippet}`, userId, organizationId));
        }
        // If notes is an empty string with no status change, skip the log entirely —
        // there's nothing meaningful to record.
    }
    await broadcastHRUpdate(organizationId, applicationSignal());
    // If a hire occurred, user data changed (role, probation) — broadcast user_update so all clients refresh
    if (status === ApplicationStatus.Hired) {
        broadcastToOrg(organizationId, 'user_update', {});
    }
    return { notApplied };
}

/** The key the clearance ask writes into vetting_data (lib/db/vetting.ts): the level the member asked for. */
const ASKED_LEVEL_KEY = 'requestedClearanceId';
/** The key a vetting grant writes (lib/db/vetting.ts decideVetting): the level granted, read by the owed grant. */
const GRANTED_LEVEL_KEY = 'grantedClearanceId';
/** The outcomes a record is still saved under: none yet, on hold (an application held is still open), or referred to command. */
const isOpenOutcome = (outcome: unknown): boolean => outcome === null || outcome === undefined || outcome === 'on_hold' || outcome === 'referred_command';

const isPlainRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The words a save is refused in when the record changed after the file read it (nothing is written). */
export const VETTING_CHANGED_WORDS = 'Someone else saved these checks after you opened the file. Open it again to see their changes.';
/** The words a save is refused in when it does not say what it read: a page built before the record was read (nothing is written). */
export const VETTING_PAGE_OLD_WORDS = 'This page is out of date. Reload it, then save again.';
/** The words a save is refused in when the file is no longer there to write (nothing is written). */
export const VETTING_GONE_WORDS = 'That is no longer available.';
/** The words a save is refused in when the case is decided, withdrawn or closed: its record is kept as it was decided. */
export const VETTING_DECIDED_WORDS = 'This case is decided, so its checks can no longer be changed.';

/** One value as stored and as read are the same value; a missing value and null are the same. */
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** How many times a save reads the record again when another write landed between its read and its write. */
const VETTING_SAVE_TRIES = 3;

/**
 * The row's new updated_at: later than the one read, so a save that read the row before this write never matches it again
 * (the touch trigger, where present, writes its own now(), which is later too).
 */
const stampAfter = (readAt: string | null): string => {
    const read = readAt ? Date.parse(readAt) : NaN;
    return new Date(Number.isFinite(read) ? Math.max(Date.now(), read + 1) : Date.now()).toISOString();
};

/**
 * Saves a vetting record. `base` is the record as the file read it (hr:get_application_data). A value sent that equals the
 * value read is not a change and is not written; one that differs is written only where the stored value is still the one
 * read (one level down for an object, the checks and the comments). Where any is not, the save is refused whole in words
 * (VETTING_CHANGED_WORDS, 409) and nothing is written, so a file left open never writes back a check someone else changed.
 * A save with no base is a page that never read the record (one built before this change seeds every check as pending), so
 * it is refused (VETTING_PAGE_OLD_WORDS, 409) rather than written over what is stored.
 * The write is a compare-and-set on the row's updated_at as this save read it (the record itself would go in the request's
 * URL, which a long set of comments outgrows). Where another write landed in between, it matches no row and the save reads
 * again and judges its values against that read, so two saves at once both land or one is refused, and none is lost.
 */
export async function updateApplicationData(id: string, data: Record<string, unknown>, organizationId?: string, base?: unknown) {
    if (!organizationId) throw new Error('updateApplicationData: organizationId is required');
    const refused = (words: string, clientCode: string, httpStatus = 409) => new RenderableDenial(words, {
        auditEvent: 'hr.vetting.refused', outcome: 'refused', clientCode, httpStatus,
        fields: { organizationId, applicationId: id },
    });
    if (!isPlainRecord(base)) throw refused(VETTING_PAGE_OLD_WORDS, 'PAGE_OUT_OF_DATE');

    // The level a vetting case asked for is the ask's (hr:request_clearance), never this blob's. Whatever is sent under its key is
    // dropped and the stored one kept, so a grant of "the level asked" grants what the member asked for. The level granted is the
    // decision's alone (decideVetting writes it; the owed grant reads it), never this save's, so it is dropped too.
    const sent: Record<string, unknown> = data && typeof data === 'object' && !Array.isArray(data) ? { ...data } : {};
    delete sent[ASKED_LEVEL_KEY];
    delete sent[GRANTED_LEVEL_KEY];
    for (let attempt = 0; attempt < VETTING_SAVE_TRIES; attempt++) {
        const { data: stored, error: readError } = await supabase.from('hr_applications').select('vetting_data, updated_at, outcome')
            .eq('id', id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: readError, message: 'Failed to update application data' });
        const row = stored as { vetting_data?: unknown; updated_at?: string | null; outcome?: string | null } | null;
        // The file is gone (or was never this org's): said so first, never as someone else's change.
        if (!row) throw refused(VETTING_GONE_WORDS, 'RECORD_GONE', 404);
        // A decided, withdrawn or closed case keeps its record as it was decided (the card hides Save; this is the server's word).
        if (!isOpenOutcome(row.outcome)) throw refused(VETTING_DECIDED_WORDS, 'VETTING_DECIDED');
        const before = row?.vetting_data;
        const held: Record<string, unknown> = isPlainRecord(before) ? before : {};
        const next: Record<string, unknown> = { ...held };
        let changed = false;
        let stale = false;
        /** True where `value` is a change from the value read and the stored value is still the one read. */
        const writes = (value: unknown, read: unknown, now: unknown): boolean => {
            if (sameValue(value, read)) return false;
            // Already stored as sent (a second file, or a double click, saving the same value): nothing to write, no clash.
            if (sameValue(value, now)) return false;
            if (!sameValue(now, read)) { stale = true; return false; }
            changed = true;
            return true;
        };
        for (const [key, value] of Object.entries(sent)) {
            const now = held[key];
            const read = base[key];
            if (!isPlainRecord(value)) {
                if (writes(value, read, now)) next[key] = value;
                continue;
            }
            const readPart = isPlainRecord(read) ? read : {};
            const nowPart = isPlainRecord(now) ? now : {};
            const part: Record<string, unknown> = { ...nowPart };
            let partChanged = false;
            for (const [k, v] of Object.entries(value)) {
                if (writes(v, readPart[k], nowPart[k])) { part[k] = v; partChanged = true; }
            }
            if (partChanged) next[key] = part;
        }
        if (stale) throw refused(VETTING_CHANGED_WORDS, 'VETTING_CHANGED');
        if (!changed) return;

        const readAt = row?.updated_at ?? null;
        const write = supabase.from('hr_applications').update({ vetting_data: next, updated_at: stampAfter(readAt) })
            .eq('id', id)
            .eq('organization_id', organizationId)
            // Still open as read: a decision landing in between matches no row, and the next read refuses it.
            .or('outcome.is.null,outcome.eq.on_hold,outcome.eq.referred_command');
        const { data: written, error } = await (readAt === null ? write.is('updated_at', null) : write.eq('updated_at', readAt)).select('id');
        handleSupabaseError({ error, message: 'Failed to update application data' });
        if ((written ?? []).length > 0) {
            // id-only — the by-id patch row excludes vetting_data, so this patch is a
            // harmless near-no-op; the actual vetting payload reloads on demand via
            // hr:get_application_data.
            await broadcastHRUpdate(organizationId, applicationSignal());
            return;
        }
        // No row of ours to write: the file is gone (or was never this org's).
        if (!row) throw refused(VETTING_GONE_WORDS, 'RECORD_GONE', 404);
    }
    // Written over on every try: refused whole rather than read a fourth time.
    throw refused(VETTING_CHANGED_WORDS, 'VETTING_CHANGED');
}

/** The v15 job sources: applyForJob writes 'Internal Application: <title>'; 'Job: <title>' and INTERNAL_JOB are older. */
const JOB_SOURCE_PREFIXES = ['Internal Application:', 'Job:'] as const;
/** How many of the member's other applications the job cascade reads; at the cap it cannot tell, so it takes nothing. */
const JOB_CLAIMANT_CAP = 200;

/** The posting title a v15 job source names ('Internal Application: Marine' is 'Marine'), or null. */
function jobTitleOf(source: string | null | undefined): string | null {
    const src = source ?? '';
    const prefix = JOB_SOURCE_PREFIXES.find((p) => src.startsWith(p));
    if (!prefix) return null;
    return src.slice(prefix.length).replace(/^ /, '') || null;
}

/**
 * The one hr_job_applications row an internal application owns, or null. That table carries no organization_id and no
 * link to the application, so the row is found by the member AND the posting: the application's vacancy (the org's by
 * its foreign key), else the one posting of the org its source names. Exactly one Pending row of that member on that
 * posting, or none: a source naming no posting or two, two Pending rows on one posting, or another application of the
 * member on the same posting (its vacancy, or a job source naming its title: hr:create_application stores any referral
 * text, so a filing can name a posting applyForJob's real application already holds) deletes nothing. An orphan row is
 * kept rather than another application's taken. Throws on a failed read.
 */
async function ownedJobApplicationId(organizationId: string, applicationId: string, memberId: number, source: string | null, vacancyId: string | null, failWords = 'Failed to delete application'): Promise<string | null> {
    if (source !== 'INTERNAL_JOB' && !JOB_SOURCE_PREFIXES.some((p) => (source ?? '').startsWith(p))) return null;
    let jobId = typeof vacancyId === 'string' && vacancyId ? vacancyId : null;
    let title = jobTitleOf(source);
    if (!jobId) {
        if (!title) return null;
        const { data, error } = await supabase.from('hr_job_postings').select('id')
            .eq('organization_id', organizationId)
            .eq('title', title)
            .order('id', { ascending: true })
            .limit(2);
        handleSupabaseError({ error, message: failWords });
        const postings = (data ?? []) as Array<{ id: string }>;
        if (postings.length !== 1) return null;
        jobId = postings[0].id;
    } else {
        // The vacancy's own title, so another application naming it only by source is seen as a claimant.
        const { data, error } = await supabase.from('hr_job_postings').select('title')
            .eq('id', jobId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: failWords });
        const stored = (data as { title?: unknown } | null)?.title;
        title = typeof stored === 'string' && stored ? stored : null;
    }
    // Another application of the member in the org on the same posting claims the same row: which one owns it cannot be
    // told, so nothing is taken (deleting a duplicate filing must never strand the live application's approval).
    const { data: others, error: othersError } = await supabase.from('hr_applications').select('referral_source, vacancy_id')
        .eq('organization_id', organizationId)
        .eq('linked_user_id', memberId)
        .neq('id', applicationId)
        .order('id', { ascending: true })
        .limit(JOB_CLAIMANT_CAP);
    handleSupabaseError({ error: othersError, message: failWords });
    const claimants = (others ?? []) as Array<{ referral_source: string | null; vacancy_id: string | null }>;
    if (claimants.length >= JOB_CLAIMANT_CAP) return null;
    if (claimants.some((o) => (o.vacancy_id ? o.vacancy_id === jobId : title !== null && jobTitleOf(o.referral_source) === title))) return null;
    const { data: rows, error: rowsError } = await supabase.from('hr_job_applications').select('id')
        .eq('applicant_id', memberId)
        .eq('job_id', jobId)
        .eq('status', 'Pending')
        .order('id', { ascending: true })
        .limit(2);
    handleSupabaseError({ error: rowsError, message: failWords });
    const owned = (rows ?? []) as Array<{ id: string }>;
    return owned.length === 1 ? owned[0].id : null;
}

const JOB_HIRE_FAIL = 'Failed to read the job application';

/**
 * The position a job application's hire takes up, or null: its own vacancy's (a posting of this org), else the posting of
 * the one v15 twin it owns (ownedJobApplicationId). Never another application's posting and never the member's newest job
 * application. Null for an application that is not a job one, or a posting with no position. Throws on a failed read.
 */
async function jobPositionOf(organizationId: string, applicationId: string, memberId: number, source: string | null, vacancyId: string | null): Promise<number | null> {
    if (source !== 'INTERNAL_JOB' && !JOB_SOURCE_PREFIXES.some((p) => (source ?? '').startsWith(p))) return null;
    let postingId: string | null = typeof vacancyId === 'string' && vacancyId ? vacancyId : null;
    if (!postingId) {
        const twin = await ownedJobApplicationId(organizationId, applicationId, memberId, source, null, JOB_HIRE_FAIL);
        if (!twin) return null;
        const { data, error } = await supabase.from('hr_job_applications').select('job_id')
            .eq('id', twin)
            .eq('applicant_id', memberId)
            .maybeSingle();
        handleSupabaseError({ error, message: JOB_HIRE_FAIL });
        const jobId = (data as { job_id?: unknown } | null)?.job_id;
        postingId = typeof jobId === 'string' && jobId ? jobId : null;
        if (!postingId) return null;
    }
    const { data: job, error: jobError } = await supabase.from('hr_job_postings').select('position_id')
        .eq('id', postingId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: jobError, message: JOB_HIRE_FAIL });
    const positionId = (job as { position_id?: unknown } | null)?.position_id;
    return typeof positionId === 'number' && Number.isInteger(positionId) && positionId > 0 ? positionId : null;
}

/**
 * The hired member takes up the job's position (a holding: who approved it, why, the name now); a member already
 * holding it changes nothing. The record's history line snapshots the position's name and tells the member
 * (lib/db/personnelChanges.ts), with the approving officer as its actor (the system actor `hr_hire` only with none).
 */
async function takeUpJobPosition(organizationId: string, memberId: number, positionId: number, actorUserId: number | undefined | null): Promise<void> {
    const actor = typeof actorUserId === 'number' && actorUserId > 0 ? actorUserId : null;
    const taken = await takeUpPosition(organizationId, memberId, positionId, { actorUserId: actor, reason: 'Hired.' });
    if (!taken.opened) return;
    await recordChange({
        organizationId,
        userId: memberId,
        kind: 'position',
        fromLabel: null,
        toLabel: taken.label,
        fromId: null,
        toId: positionId,
        actorUserId: actor,
        ...(actor === null ? { actorSystem: 'hr_hire' as const } : {}),
        source: 'hr_hire',
    });
}

export async function deleteHRApplication(id: string, organizationId?: string) {
    if (!organizationId) throw new Error('deleteHRApplication: organizationId is required');

    // 1. Fetch application details to identify linked records for cleanup
    const { data: app, error: appError } = await supabase.from('hr_applications').select('linked_user_id, referral_source, vacancy_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (appError || !app) {
        throw new SecurityDenial('Application not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, applicationId: id },
        });
    }

    // Captured so a legacy (caseless) transfer deletion can be broadcast id-fully below (the transfers slice would
    // otherwise keep the deleted row: hr_transfer_requests left the postgres_changes fallback in Phase 4).
    let deletedTransferIds: string[] = [];
    if (app.referral_source === 'INTERNAL_TRANSFER') {
        // v16: a transfer case's own request goes with it, by case_id in the org, and nothing else. Never by the member: a
        // member can have a sanction transfer open beside their own (lib/db/transfers.ts openTransferCase), and that case
        // keeps its request. A failed delete stops here (the FK would leave the request with no case). Its change rides the
        // case's { kind: 'case' } below, never its id.
        const { data: caseRequests, error: caseReqError } = await supabase.from('hr_transfer_requests')
            .delete()
            .eq('organization_id', organizationId)
            .eq('case_id', id)
            .select('id');
        handleSupabaseError({ error: caseReqError, message: 'Failed to delete application' });
        // A v15 request with no case is matched only as caseless, by the member, still Pending, in the org.
        if (((caseRequests ?? []) as unknown[]).length === 0 && app.linked_user_id) {
            const { data: legacy, error: legacyError } = await supabase.from('hr_transfer_requests')
                .delete()
                .eq('organization_id', organizationId)
                .is('case_id', null)
                .eq('user_id', app.linked_user_id)
                .eq('status', 'Pending')
                .select('id');
            handleSupabaseError({ error: legacyError, message: 'Failed to delete application' });
            deletedTransferIds = ((legacy ?? []) as Array<{ id: string }>).map((t) => t.id);
        }
    }
    // v15's job application twin goes with it: only the one row this application owns, never the member's others. A failed
    // read or delete stops here, before the application goes.
    if (app.linked_user_id) {
        const twin = await ownedJobApplicationId(organizationId, id, app.linked_user_id, app.referral_source, app.vacancy_id);
        if (twin) {
            const { error: jobError } = await supabase.from('hr_job_applications')
                .delete()
                .eq('id', twin)
                .eq('applicant_id', app.linked_user_id)
                .eq('status', 'Pending');
            handleSupabaseError({ error: jobError, message: 'Failed to delete application' });
        }
    }

    // The case's owed rows close first (its own and a required sponsor's ask); once the row is gone nothing else can
    // answer them (hr:answer_sponsorship on a deleted case is a 404).
    const gone = { by: 'system' as const, reason: 'deleted' };
    await resolveCaseOwedWork(organizationId, id, gone);
    await resolveSponsorAsk(organizationId, id, gone);

    // 2. Delete the application itself
    const { error } = await supabase.from('hr_applications').delete()
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete application' });
    await broadcastHRUpdate(organizationId, applicationSignal());
    // Cascade: pending transfers removed above (usually 0–1 rows).
    for (const transferId of deletedTransferIds) {
        await broadcastHRUpdate(organizationId, { transferId, deleted: true });
    }
}

export async function assignRecruiter(id: string, recruiterId: number, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('assignRecruiter: organizationId is required');

    // BOLA: the recruiter must be a member of THIS org before we bind + push-notify
    // them — otherwise a foreign user is assigned and their name/avatar/discord_id
    // leaks back through the assignedRecruiter embed (APPLICATION_SELECT).
    await assertHRUsersInOrg([recruiterId], organizationId);

    const { error } = await supabase.from('hr_applications').update({ assigned_recruiter_id: recruiterId })
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to assign recruiter' });

    const { data: recruiter } = await supabase.from('users').select('name').eq('id', recruiterId).eq('organization_id', organizationId).single();
    await addApplicationLogAfter(id, 'ASSIGNMENT', `Assigned to ${recruiter?.name || 'recruiter'}`, userId, organizationId);

    // Through notify(), as the case writers' own "given to you" (lib/db/hrCases.ts reassignCase): generic words naming
    // who gave it, never the case by any part of its id; bell only; a personal notice signals nobody. Nobody is told of
    // a case they gave themselves. Best-effort.
    if (recruiterId !== userId) {
        try {
            const { data: giver } = await supabase.from('users').select('name, display_name')
                .eq('id', userId).eq('organization_id', organizationId).maybeSingle();
            const g = giver as { name?: string | null; display_name?: string | null } | null;
            const byName = g?.display_name?.trim() || g?.name?.trim() || 'a member';
            await notify({
                organizationId, to: { users: [recruiterId] }, kind: 'fyi', category: 'work', type: 'hr_case_given',
                source: 'hr_case', sourceId: id, title: 'A case was given to you', body: `By ${byName}`,
                link: `?view=people-ops&case=${id}`, push: false, signal: 'none',
            });
        } catch (err) {
            log.warn('assignRecruiter: the notice failed', { organizationId, applicationId: id, err });
        }
    }
    await broadcastHRUpdate(organizationId, applicationSignal());
}

export async function addApplicationLog(applicationId: string, actionType: string, message: string, userId: number | null, organizationId?: string) {
    if (!userId) return;
    if (!organizationId) throw new Error('addApplicationLog: organizationId is required');

    // hr_application_logs has no organization_id column — verify the parent
    // application belongs to the caller's org before inserting the log.
    const { count, error: countError } = await supabase.from('hr_applications').select('id', { count: 'exact', head: true })
        .eq('id', applicationId)
        .eq('organization_id', organizationId);
    // A read that failed is a failure, never a cross-org denial (no false authz.cross_org.denied audit).
    handleSupabaseError({ error: countError, message: 'Failed to add the log entry' });
    if (!count) {
        throw new SecurityDenial('Application not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, applicationId },
        });
    }

    // A refused or failed insert is the officer's act refused in our words, never a success with no line on the file.
    const { error } = await supabase.from('hr_application_logs').insert({
        organization_id: organizationId,
        application_id: applicationId,
        user_id: userId,
        action_type: actionType,
        message: message
    });
    handleSupabaseError({ error, message: 'Failed to add the log entry' });
}

// The file's own line after an act that has already committed (a filing, an assignment, an interview's change): best-effort,
// so the act answers as done and its notices and signal follow. A line that did not land is logged by its code alone with
// the application's id. A direct addApplicationLog stays strict (it was the retired hr:add_log's writer, where the note was the act).
async function addApplicationLogAfter(applicationId: string, actionType: string, message: string, userId: number | null, organizationId?: string): Promise<void> {
    try {
        await addApplicationLog(applicationId, actionType, message, userId, organizationId);
    } catch (err) {
        const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code
            : err instanceof Error ? err.name : typeof err;
        log.warn('application log line: not written after the act', { organizationId, applicationId, code });
    }
}

// Without the questions join.
export async function getHRInterviewTemplates(organizationId?: string, lists?: Promise<OrgListsRead | null>): Promise<HRInterviewTemplate[]> {
    if (!organizationId) throw new Error('getHRInterviewTemplates: organizationId is required');

    const { data, error } = await orgList(organizationId, 'hr_interview_templates', lists);
    if (error) {
        if (error.code === '42P01') return [];
        handleSupabaseError({ error, message: 'Failed to get templates' });
    }
    // Map with empty questions initially to save bandwidth
    return (data || []).map(t => toHRInterviewTemplate({ ...t, questions: [] }));
}

// Realtime by-id detail fetcher (Phase 4 targeted hydration). Matches the
// LIST shape (questions stay empty — the on-demand expansion path is
// people_interviews and people_ops_setup, which carry them). Null on genuine
// not-found; THROWS on any other error.
export async function getInterviewTemplateDetail(organizationId: string, templateId: number): Promise<HRInterviewTemplate | null> {
    if (!organizationId) throw new Error('getInterviewTemplateDetail: organizationId is required');
    const { data, error } = await supabase.from('hr_interview_templates')
        .select(TEMPLATE_COLS)
        .eq('id', templateId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    return data ? toHRInterviewTemplate({ ...data, questions: [] }) : null;
}

export async function createHRInterview(payload: CreateHRInterviewPayload) {
    if (!payload.organizationId) throw new Error('createHRInterview: organizationId is required');

    // Implicit Check: application_id MUST belong to org.
    const { count } = await supabase.from('hr_applications').select('id', { count: 'exact', head: true }).eq('id', payload.applicationId).eq('organization_id', payload.organizationId);
    if (!count) {
        throw new SecurityDenial('Application not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId: payload.organizationId, applicationId: payload.applicationId },
        });
    }
    // A panel past its ceiling is refused in words before a member is read (lib/db/hrInterviews.ts PANEL_MAX).
    assertPanelWithinBound('createHRInterview', payload.organizationId, payload.panelMemberIds, payload.userId);
    await assertHRUsersInOrg([payload.interviewerId], payload.organizationId);
    // The panel is inserted from the VALIDATED set below, never from the raw payload.
    const panelMemberIds = await assertHRUsersInOrg(payload.panelMemberIds, payload.organizationId);
    if (payload.templateId != null) await assertTemplateInOrg(payload.organizationId, payload.templateId);
    // Every seat named must be able to work it (the seat's gate, judged per member): never a recused member, a party, the
    // candidate or subject, a Client or someone who left.
    await assertSeatsMayWork('createHRInterview', payload.organizationId, payload.applicationId, { lead: payload.interviewerId, panel: panelMemberIds }, payload.userId);

    const { data, error } = await supabase.from('hr_interviews').insert({ application_id: payload.applicationId, template_id: payload.templateId, interviewer_id: payload.interviewerId, scheduled_at: payload.scheduledAt }).select('id, application_id, template_id, interviewer_id, scheduled_at, completed_at, overall_notes, final_score, status, is_recommended').single();
    handleSupabaseError({ error, message: 'Failed to create interview' });
    if (!data) throw new Error('Failed to create interview: no row returned');

    // Insert panel members if provided
    if (panelMemberIds.length > 0 && data) {
        await supabase.from('hr_interview_panel').insert(
            panelMemberIds.map(uid => ({ interview_id: data.id, user_id: uid }))
        );
    }

    if (payload.userId) {
        await addApplicationLogAfter(payload.applicationId, 'INTERVIEW', 'Interview scheduled.', payload.userId, payload.organizationId);
    }

    // Notify lead interviewer and panel members
    const notifyIds = [payload.interviewerId, ...panelMemberIds].filter(Boolean);
    if (notifyIds.length > 0) {
        // Subject: the interview (work — the panel owes attendance). Fire-and-forget as
        // before, but now caught: the wrapper writes rows and may reject.
        void sendPushToUsers(notifyIds, {
            title: 'Interview Scheduled',
            // No time in the words: the server's clock is not the reader's. The interview shows it on theirs.
            body: 'You are on a new interview. Open People Ops to see when it is.',
            tag: 'interview',
            data: { url: '/hr', interviewId: data.id },
            notice: { category: 'work', source: 'hr', sourceId: data.id, link: 'hr' },
        }, payload.organizationId).catch((err: unknown) => log.warn('createHRInterview: notification failed', { organizationId: payload.organizationId, err }));
    }

    await broadcastHRUpdate(payload.organizationId, interviewSignal());
    return data;
}

/** The minute an interview is set for: Reschedule sends the time to the minute, moved or not. */
const interviewMinute = (at: string | null | undefined): number => Math.floor(Date.parse(at ?? '') / 60_000);

/** Everyone seated on an interview whose time moved is told, but for `skip`: who moved it, and a new lead told in their own notice. */
async function tellSeatsItMoved(organizationId: string, interviewId: string, leadId: number | null, panel: number[] | null, skip: ReadonlyArray<number | undefined>): Promise<void> {
    let seats = panel;
    if (seats === null) {
        const { data, error } = await supabase.from('hr_interview_panel').select('user_id').eq('interview_id', interviewId)
            .order('id', { ascending: true }).limit(PANEL_MAX);
        // The lead is still told.
        if (error) log.warn('updateHRInterview: the panel could not be read, so only the lead is told', { organizationId, interviewId, code: error.code });
        seats = (data ?? []).map((r) => r.user_id).filter((id): id is number => typeof id === 'number');
    }
    const ids = [...new Set([...(leadId === null ? [] : [leadId]), ...seats])].filter((id) => !skip.includes(id));
    if (ids.length === 0) return;
    await sendPushToUsers(ids, {
        title: 'Interview moved',
        body: 'An interview you are on has a new time. Open People Ops to see when it is.',
        tag: 'interview',
        data: { url: '/hr', interviewId },
        notice: { category: 'work', source: 'hr', sourceId: interviewId, link: 'hr' },
    }, organizationId);
}

export async function updateHRInterview(interviewId: string, payload: UpdateHRInterviewPayload, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('updateHRInterview: organizationId is required');

    // Verify org ownership via application relation
    const { data: int } = await supabase.from('hr_interviews').select('application:hr_applications(organization_id)').eq('id', interviewId).single();
    if (!int || (int.application as { organization_id?: string } | null)?.organization_id !== organizationId) {
        throw new SecurityDenial('Interview not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, interviewId: interviewId, userId },
        });
    }

    const { data: interview } = await supabase.from('hr_interviews').select('application_id, interviewer_id, scheduled_at').eq('id', interviewId).single();
    if (!interview) throw new Error("Interview not found.");

    // A re-assigned interviewer / panel must also belong to the caller's org; a panel past its ceiling is refused first.
    assertPanelWithinBound('updateHRInterview', organizationId, payload.panelMemberIds, userId);
    await assertHRUsersInOrg([payload.interviewerId], organizationId);
    const validPanelMemberIds = await assertHRUsersInOrg(payload.panelMemberIds, organizationId);
    if (payload.templateId != null) await assertTemplateInOrg(organizationId, payload.templateId);
    // Reschedule: the lead and the panel it names, each through the seat's gate on the interview's case.
    await assertSeatsMayWork('updateHRInterview', organizationId, interview.application_id, {
        lead: payload.interviewerId,
        panel: payload.panelMemberIds !== undefined ? validPanelMemberIds : [],
    }, userId);

    const updates: Partial<Tables<'hr_interviews'>> = {};
    if (payload.templateId !== undefined) updates.template_id = payload.templateId;
    if (payload.interviewerId !== undefined) updates.interviewer_id = payload.interviewerId;
    if (payload.scheduledAt !== undefined) updates.scheduled_at = payload.scheduledAt;

    const { error } = await supabase.from('hr_interviews').update(updates).eq('id', interviewId);
    handleSupabaseError({ error, message: 'Failed to update interview' });

    // Update panel members if provided
    if (payload.panelMemberIds !== undefined) {
        // Replace all panel members: delete existing, insert new
        await supabase.from('hr_interview_panel').delete().eq('interview_id', interviewId);
        if (validPanelMemberIds.length > 0) {
            await supabase.from('hr_interview_panel').insert(
                validPanelMemberIds.map(uid => ({ interview_id: interviewId, user_id: uid }))
            );
        }
    }

    // Log the update
    const changes: string[] = [];
    const moved = !!payload.scheduledAt && interviewMinute(payload.scheduledAt) !== interviewMinute(interview.scheduled_at);
    const newLead = !!payload.interviewerId && payload.interviewerId !== interview.interviewer_id;
    if (moved) changes.push('rescheduled');
    if (newLead) changes.push('lead interviewer reassigned');
    if (payload.templateId) changes.push('protocol changed');
    if (payload.panelMemberIds !== undefined) changes.push('panel updated');

    if (changes.length > 0 && userId) {
        await addApplicationLogAfter(interview.application_id, 'INTERVIEW', `Interview updated: ${changes.join(', ')}.`, userId, organizationId);
    }

    // Notify new lead interviewer if changed
    if (newLead && payload.interviewerId) {
        // Subject: the interview (work). Fire-and-forget, caught.
        void sendPushToUsers([payload.interviewerId], {
            title: 'Interview Assigned',
            body: `An interview has been ${moved ? 'rescheduled and ' : ''}assigned to you.`,
            tag: 'interview',
            data: { url: '/hr', interviewId },
            notice: { category: 'work', source: 'hr', sourceId: interviewId, link: 'hr' },
        }, organizationId).catch((err: unknown) => log.warn('updateHRInterview: notification failed', { organizationId, err }));
    }
    if (moved) {
        void tellSeatsItMoved(organizationId, interviewId, newLead ? null : interview.interviewer_id,
            payload.panelMemberIds !== undefined ? validPanelMemberIds : null, [userId, newLead ? payload.interviewerId : undefined])
            .catch((err: unknown) => log.warn('updateHRInterview: the moved notice failed', { organizationId, err }));
    }

    await broadcastHRUpdate(organizationId, interviewSignal());
}

export async function updateInterviewInterviewer(interviewId: string, newInterviewerId: number, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('updateInterviewInterviewer: organizationId is required');

    // Check ownership via application relation
    const { data: int } = await supabase.from('hr_interviews').select('application:hr_applications(organization_id)').eq('id', interviewId).single();
    if (!int || (int.application as { organization_id?: string } | null)?.organization_id !== organizationId) {
        throw new SecurityDenial('Interview not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, interviewId: interviewId, userId, newInterviewerId },
        });
    }

    // The re-assigned interviewer must belong to the caller's org (parity with
    // create/updateHRInterview) — else a cross-org user gets the push + has their
    // profile surfaced in this org's interviewer embed.
    await assertHRUsersInOrg([newInterviewerId], organizationId);

    const { data: interview } = await supabase.from('hr_interviews').select('application_id').eq('id', interviewId).single();
    // Reassign: the new lead through the seat's gate on the interview's case.
    await assertSeatsMayWork('updateInterviewInterviewer', organizationId, interview?.application_id, { lead: newInterviewerId }, userId);
    const { error } = await supabase.from('hr_interviews').update({ interviewer_id: newInterviewerId }).eq('id', interviewId);
    handleSupabaseError({ error, message: 'Failed to reassign interview' });

    if (interview && userId) {
        const { data: user } = await supabase.from('users').select('name').eq('id', newInterviewerId).eq('organization_id', organizationId).single();
        await addApplicationLogAfter(interview.application_id, 'INTERVIEW', `Interview reassigned to ${user?.name}`, userId, organizationId);

        // Subject: the interview (work). Fire-and-forget, caught.
        void sendPushToUsers([newInterviewerId], {
            title: 'Interview Assigned',
            body: `An interview has been reassigned to you.`,
            tag: 'interview',
            data: { url: '/hr', interviewId: interviewId },
            notice: { category: 'work', source: 'hr', sourceId: interviewId, link: 'hr' },
        }, organizationId).catch((err: unknown) => log.warn('updateInterviewInterviewer: notification failed', { organizationId, err }));
    }
    // Previously emitted NOTHING — and hr_interviews has no organization_id,
    // so the org-filtered postgres_changes subscription could never fire for
    // it either: reassignments were permanently stale on remote clients.
    await broadcastHRUpdate(organizationId, interviewSignal());
}

export async function deleteHRInterview(interviewId: string, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('deleteHRInterview: organizationId is required');

    const { data: int } = await supabase.from('hr_interviews').select('application:hr_applications(organization_id)').eq('id', interviewId).single();
    if (!int || (int.application as { organization_id?: string } | null)?.organization_id !== organizationId) {
        throw new SecurityDenial('Interview not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, interviewId: interviewId, userId },
        });
    }

    const { data: interview } = await supabase.from('hr_interviews').select('application_id').eq('id', interviewId).single();
    const { error } = await supabase.from('hr_interviews').delete().eq('id', interviewId);
    handleSupabaseError({ error, message: 'Failed to delete interview' });

    if (interview && userId) {
        await addApplicationLogAfter(interview.application_id, 'INTERVIEW', `Interview cancelled/deleted.`, userId, organizationId);
    }
    await broadcastHRUpdate(organizationId, interviewSignal());
}

export async function reopenHRInterview(interviewId: string, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('reopenHRInterview: organizationId is required');

    const { data: int } = await supabase.from('hr_interviews').select('application:hr_applications(organization_id)').eq('id', interviewId).single();
    if (!int || (int.application as { organization_id?: string } | null)?.organization_id !== organizationId) {
        throw new SecurityDenial('Interview not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, interviewId: interviewId, userId },
        });
    }

    const { data: interview } = await supabase.from('hr_interviews').select('application_id').eq('id', interviewId).single();

    const { error } = await supabase.from('hr_interviews').update({
        status: 'Scheduled',
        completed_at: null
    }).eq('id', interviewId);
    handleSupabaseError({ error, message: 'Failed to reopen interview' });

    if (interview && userId) {
        await addApplicationLogAfter(interview.application_id, 'INTERVIEW', `Interview reopened for editing.`, userId, organizationId);
    }
    await broadcastHRUpdate(organizationId, interviewSignal());
}

/** A vacancy as a viewer without hr:manager reads it (OPEN_VACANCY_SELECT): an Open one's id, title, status, updated time. */
export type OpenVacancyRef = Pick<JobPosting, 'id' | 'title' | 'status' | 'updatedAt'>;
type OpenVacancyRow = { id: string; title: string; status: string; updated_at: string | null };
const toOpenVacancyRef = (row: OpenVacancyRow): OpenVacancyRef => ({
    id: row.id,
    title: row.title,
    status: row.status as unknown as JobPosting['status'],
    updatedAt: row.updated_at ?? undefined,
});

/**
 * The org's vacancies for this reader. An hr:manager holder (readsWholeVacancies) reads them whole, each with the bar it
 * inherits from its position; anyone else reads the Open ones' narrow rows: no Draft, Closed or Filled vacancy, no brief and
 * no bar, so no position-bar read either. Not told: the narrow rows (fail closed).
 */
export async function getJobPostings(organizationId?: string, lists?: Promise<OrgListsRead | null>, wholeVacancies = false): Promise<JobPosting[] | OpenVacancyRef[]> {
    if (!organizationId) throw new Error('getJobPostings: organizationId is required');

    // Strict, as its two configuration siblings: a failed vacancy read fails the hr answer whole, never "no vacancies".
    const { data, error } = await orgList(organizationId, vacancyListKey(wholeVacancies), lists);
    if (error) {
        if (error.code === '42P01') return [];
        handleSupabaseError({ error, message: 'Failed to fetch job gazette' });
    }
    if (!wholeVacancies) return ((data ?? []) as unknown as OpenVacancyRow[]).map(toOpenVacancyRef);
    // Each vacancy carries the bar it inherits from its position, read live.
    return withInheritedRequirements(organizationId, ((data ?? []) as unknown as Parameters<typeof toJobPosting>[0][]).map(d => toJobPosting(d)));
}

// Realtime by-id detail fetcher (Phase 4 targeted hydration). The list's select and scope for this reader (read-parity):
// JOB_SELECT and the bar for an hr:manager holder; for anyone else OPEN_VACANCY_SELECT and only an Open vacancy, so a Draft,
// Closed or Filled one answers null, which the browser takes as the row leaving its list. Null on genuine not-found; THROWS
// on any other error.
export async function getJobPostingDetail(organizationId: string, jobId: string, requester?: HRRequester): Promise<JobPosting | OpenVacancyRef | null> {
    if (!organizationId) throw new Error('getJobPostingDetail: organizationId is required');
    if (!readsWholeVacancies(requester)) {
        const { data, error } = await supabase.from('hr_job_postings')
            .select(OPEN_VACANCY_SELECT)
            .eq('id', jobId)
            .eq('organization_id', organizationId)
            .eq('status', OPEN_VACANCY_STATUS)
            .maybeSingle();
        if (error) throw error;
        return data ? toOpenVacancyRef(data as unknown as OpenVacancyRow) : null;
    }
    const { data, error } = await supabase.from('hr_job_postings')
        .select(JOB_SELECT)
        .eq('id', jobId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const [job] = await withInheritedRequirements(organizationId, [toJobPosting(data as unknown as Parameters<typeof toJobPosting>[0])]);
    return job;
}

/**
 * A NEW vacancy names a position (asserted this org's first) and inherits its requirements from it; the text lines
 * sent are the vacancy's own, shown and never checked. Legacy vacancies with no position stay as they are (028 keeps
 * position_id nullable).
 */
export async function createJobPosting(payload: JobPostingPayload) {
    const { organizationId } = payload;
    if (!organizationId) throw new Error('createJobPosting: organizationId is required');
    if (payload.positionId == null) throw new BadRequest(VACANCY_NEEDS_POSITION);
    // BOLA: a client-supplied position id must belong to this org before it is
    // bound to the posting (and later held by the hire, updateApplicationStatus).
    await assertPositionInOrg(organizationId, payload.positionId);
    const facts = vacancyFactsOf(payload);

    const { data, error } = await supabase.from('hr_job_postings').insert({
        title: payload.title,
        department: payload.department,
        description: payload.description,
        requirements: payload.requirements,
        status: payload.status || 'Open',
        created_by_id: payload.userId,
        organization_id: organizationId,
        position_id: payload.positionId,
        ...facts,
    }).select(JOB_SELECT).single();
    handleSupabaseError({ error, message: 'Failed to create job posting' });
    if (!data) throw new Error('Failed to create job posting: no row returned');
    await broadcastHRUpdate(organizationId, { jobId: data.id });
    const [job] = await withInheritedRequirements(organizationId, [toJobPosting(data as unknown as Parameters<typeof toJobPosting>[0])]);
    return job;
}

/** A vacancy's fields that cannot be saved are the sender's to fix: 400 in words, never a 500. */
function vacancyFactsOf(payload: JobPostingPayload): ReturnType<typeof parseVacancyFields> {
    try {
        return parseVacancyFields(payload, Date.now());
    } catch (e) {
        throw new BadRequest(callerWordsOf(e, 'That vacancy could not be saved.'));
    }
}

/** hr:update_job — only what is sent changes; a vacancy's position may be set or changed, never cleared. */
export async function updateJobPosting(payload: JobPostingPayload, organizationId?: string) {
    if (!organizationId) throw new Error('updateJobPosting: organizationId is required');
    const id = await assertVacancyInOrg(organizationId, payload.id);
    if (payload.positionId === null) throw new BadRequest(VACANCY_NEEDS_POSITION);

    // BOLA: a client-supplied position id must belong to this org before it is
    // bound to the posting (and later held by the hire, updateApplicationStatus).
    if (payload.positionId !== undefined) await assertPositionInOrg(organizationId, payload.positionId);
    const facts = vacancyFactsOf(payload);

    const { error } = await supabase.from('hr_job_postings').update({ title: payload.title, department: payload.department, description: payload.description, requirements: payload.requirements, status: payload.status, position_id: payload.positionId, ...facts })
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update job posting' });
    await broadcastHRUpdate(organizationId, { jobId: id });
}

export async function updateJobPostingStatus(payload: JobStatusPayload, organizationId?: string) {
    if (!organizationId) throw new Error('updateJobPostingStatus: organizationId is required');
    const id = await assertVacancyInOrg(organizationId, payload.id);

    const { error } = await supabase.from('hr_job_postings').update({ status: payload.status })
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update job status' });
    await broadcastHRUpdate(organizationId, { jobId: id });
}

/** hr:delete_job — kept for a vacancy no application names; otherwise 409 in words (close it instead). */
export async function deleteJobPosting(rawId: string, organizationId?: string) {
    if (!organizationId) throw new Error('deleteJobPosting: organizationId is required');
    const id = await assertVacancyInOrg(organizationId, rawId);
    await assertNoApplicationNames(organizationId, id);

    const { error } = await supabase.from('hr_job_postings').delete()
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete job posting' });
    await broadcastHRUpdate(organizationId, { jobId: id, deleted: true });
}

/** No action reaches this since 16.0.6 (hr:apply files instead). */
export async function applyForJob(payload: { jobId: string, userId: number, statement: string, organizationId?: string }) {
    // Scope the posting lookup to the CALLER's org (fail closed). Previously this
    // read the posting by id alone and then trusted job.organization_id to scope
    // everything downstream — so the dispatcher-forced payload.organizationId was
    // never consulted, and a posting id from another tenant took a different path
    // ("User not found or access denied") from one that does not exist at all
    // ("Job not found"). That two-state response is a cross-tenant existence oracle
    // for job-posting ids. Both misses now collapse to one denial.
    const { organizationId } = payload;
    if (!organizationId) throw new Error('applyForJob: organizationId is required');
    const { data: job } = await supabase.from('hr_job_postings')
        .select('title, position_id, organization_id')
        .eq('id', payload.jobId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!job) {
        throw new SecurityDenial('That job posting is not available.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, jobId: payload.jobId },
        });
    }

    // 2. Get User Details (org-scoped — same org the posting was just proven to be in)
    const { data: user, error: userError } = await supabase.from('users').select('id, name, discord_id, rsi_handle').eq('id', payload.userId).eq('organization_id', job.organization_id).single();
    if (userError || !user) {
        throw new SecurityDenial('User not found or access denied', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId: job.organization_id, targetUserId: payload.userId, jobId: payload.jobId },
        });
    }

    // 3. Create Job Application Record
    const { error: jobAppError } = await supabase.from('hr_job_applications').insert({
        job_id: payload.jobId,
        applicant_id: payload.userId,
        statement: payload.statement,
    });
    if (jobAppError) handleSupabaseError({ error: jobAppError, message: 'Failed to submit job application' });

    // 4. Create HR Application (ATS Entry) to ensure it appears in the ATS Console
    // We link it to the registered user and note the job in the source.
    const { data: app, error: hrAppError } = await supabase.from('hr_applications').insert({
        applicant_name: user.name,
        applicant_discord_id: user.discord_id,
        rsi_handle: user.rsi_handle,
        status: 'Applied',
        referral_source: `Internal Application: ${job.title}`,
        kind: 'application',
        internal: true,
        notes: payload.statement,
        linked_user_id: user.id,
        organization_id: job.organization_id // CRITICAL FIX: Add organization_id
    }).select('id').single();

    if (hrAppError) handleSupabaseError({ error: hrAppError, message: 'Failed to create ATS record' });

    // Notify HR — generic body (member name + job title stay behind the gated case
    // file). Subject: the ATS application, when the insert handed one back.
    await notifyHRStaff(
        'Job Application',
        'A new application for a posted job is waiting.',
        { url: '/hr', applicationId: app?.id },
        job.organization_id,
        app?.id
            ? { category: 'work', source: 'hr', sourceId: app.id, link: 'hr' }
            : { category: 'work', link: 'hr' },
    );

    // The slice that visibly changes in the ATS console is the applicants list.
    await broadcastHRUpdate(job.organization_id, applicationSignal());
}

/** The words a job approval over an application that is not hired is refused in (nothing is written). */
export const JOB_NOT_HIRED_WORDS = 'Only a hired job application takes up its position.';

/**
 * v15's second half of a job hire, kept for an older file. The hire itself takes the position (updateApplicationStatus,
 * inside its compare-and-set), so this name writes nothing: it answers on an accepted application and is refused in words
 * otherwise. Taking the position here would put a member back on one an admin later took them off, at any time after the
 * hire and under a lower grant than that removal needs.
 */
export async function processJobApproval(applicationId: string, organizationId?: string, actorUserId?: number): Promise<void> {
    if (!organizationId) throw new Error('processJobApproval: organizationId is required');

    const { data, error } = await supabase.from('hr_applications').select('kind, outcome, linked_user_id')
        .eq('id', applicationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: JOB_HIRE_FAIL });
    const app = data as { kind?: string | null; outcome?: string | null; linked_user_id?: number | null } | null;
    const memberId = typeof app?.linked_user_id === 'number' && app.linked_user_id > 0 ? app.linked_user_id : null;
    if (!app || app.kind !== 'application' || app.outcome !== 'accepted' || memberId === null) {
        throw new RenderableDenial(JOB_NOT_HIRED_WORDS, {
            auditEvent: 'hr.recruitment.refused', outcome: 'refused', clientCode: 'JOB_NOT_HIRED', httpStatus: 409,
            fields: { organizationId, applicationId, actorUserId: actorUserId ?? null },
        });
    }
}

// Transfer select (getHRState bundle + realtime by-id detail) — shared for read-parity. hr_transfer_requests is
// the one HR table that always had updated_at + a mapper exposing it. `case_id` is the transfer's case: the staff
// reads judge it through caseAccess (readableTransferRows); toTransferRequest never sends it.
const TRANSFER_SELECT = 'id, organization_id, case_id, user_id, current_unit_id, target_unit_id, reason, status, admin_notes, created_at, updated_at, user:users!hr_transfer_requests_user_id_fkey(id, name, avatar_url, role_id, discord_id, rsi_handle), targetUnit:units!hr_transfer_requests_target_unit_id_fkey(id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted)';

// Realtime by-id detail fetcher (Phase 4 targeted hydration). Same
// TRANSFER_SELECT + org scope as the getHRState bundle query. Null on genuine
// not-found (deleted → client removes locally); THROWS on any other error.
export async function getTransferRequestDetail(organizationId: string, transferId: string, requester: HRRequester | undefined) {
    if (!organizationId) throw new Error('getTransferRequestDetail: organizationId is required');
    // Same column narrowing. TRANSFER_SELF_SELECT drops admin_notes — the staff
    // annotation on the caller's own transfer — while keeping user_id for the gate.
    const isStaff = canReadHRCaseFiles(requester);
    const { data, error } = await supabase.from('hr_transfer_requests')
        .select(isStaff ? TRANSFER_SELECT : TRANSFER_SELF_SELECT)
        .eq('id', transferId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    // A case-file holder reads it as the bundle's staff list does: at caseAccess full on its case, or as their own.
    if (isStaff) {
        const [readable] = await readableTransferRows(organizationId, requester, [data as unknown as StaffTransferRow]);
        return readable ? toTransferRequest(readable) : null;
    }
    const transfer = toTransferRequest(data as unknown as Parameters<typeof toTransferRequest>[0]);
    // Self-service scope, same rule as the bundle: your own transfer only.
    // admin_notes rides TRANSFER_SELECT, so an ungated by-id read here would
    // hand back the staff annotation on anyone's transfer.
    const userId = hrSelfScopeId(requester);
    if (userId === undefined || transfer.userId !== userId) return null;
    return transfer;
}

type StaffTransferRow = Parameters<typeof toTransferRequest>[0] & { case_id?: string | null };

/**
 * The staff transfer rows a case-file holder may read: a transfer's case only at caseAccess `full` (readCaseAccessMany
 * over the page, through fullCaseIds), never one they are recused from, a party to or the subject of; a request with no
 * case (v15, before cases) as before. The holder's own transfer is theirs as its member, on the self projection (no staff
 * note, no member embed), as My transfers reads it. Strict: a failed read throws.
 */
async function readableTransferRows(organizationId: string, requester: HRRequester | undefined, rows: StaffTransferRow[], shared?: MemberStanding): Promise<StaffTransferRow[]> {
    const viewerId = hrSelfScopeId(requester);
    if (viewerId === undefined) return [];
    const own = (r: StaffTransferRow): StaffTransferRow => ({ ...r, admin_notes: undefined, user: undefined });
    // A Client (by ROLE ID) or a departed member reads no one else's transfer, a request with no case included.
    const standing = await (shared?.() ?? readMemberStanding(organizationId, viewerId));
    if (standing.isClient || standing.departed) return rows.filter((r) => r.user_id === viewerId).map(own);
    const caseIds = rows.filter((r) => r.user_id !== viewerId).map((r) => r.case_id).filter((id): id is string => typeof id === 'string');
    const full = await fullCaseIds(organizationId, viewerId, requester?.permissions ?? [], caseIds, async () => standing);
    return rows
        .filter((r) => r.user_id === viewerId || typeof r.case_id !== 'string' || full.has(r.case_id))
        .map((r) => (r.user_id === viewerId ? own(r) : r));
}

/** The bundle's staff transfer list (100 newest), held as readableTransferRows holds it. Strict. */
async function getReadableTransfers(organizationId: string, requester: HRRequester | undefined, standing?: MemberStanding): Promise<ReturnType<typeof toTransferRequest>[]> {
    const { data, error } = await supabase.from('hr_transfer_requests')
        .select(TRANSFER_SELECT)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(100);
    if (error) throw new Error(`getReadableTransfers: ${error.code ?? 'read failed'}`);
    return (await readableTransferRows(organizationId, requester, (data ?? []) as unknown as StaffTransferRow[], standing)).map(toTransferRequest);
}

// Backs hr:request_transfer (previously a bare insert inline in the action
// handler, with no id capture and no broadcast).
export async function createTransferRequest(payload: { userId: number; currentUnitId?: number | null; targetUnitId: number; reason: string; organizationId?: string }) {
    if (!payload.organizationId) throw new Error('createTransferRequest: organizationId is required');

    // BOLA: both client-supplied unit ids must belong to this org before they are
    // persisted — otherwise an org-A member can supply an org-B units.id, which
    // leaks that org's full unit row via the TRANSFER_SELECT targetUnit embed and,
    // on approval, gets written onto a real user's unit_id.
    if (payload.targetUnitId != null) await assertUnitInOrg(payload.organizationId, payload.targetUnitId);
    if (payload.currentUnitId != null) await assertUnitInOrg(payload.organizationId, payload.currentUnitId);

    const { data, error } = await supabase.from('hr_transfer_requests').insert({
        user_id: payload.userId,
        current_unit_id: payload.currentUnitId,
        target_unit_id: payload.targetUnitId,
        reason: payload.reason,
        organization_id: payload.organizationId // Ensure org ID tracked for query performance
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to submit transfer request' });
    await broadcastHRUpdate(payload.organizationId, { transferId: data?.id });
}

// The console's Interview protocols (hr:admin at the map). A kept question keeps its id (the panel's answers hang off it,
// lib/db/hrInterviews.ts): a question sent with its id is renamed or moved, one without is new, one left out is removed,
// refused in words while an answer names it (v15 deleted and reinserted every question, unchecked). `baseVersion` (the
// protocol's updated_at, as people_ops_setup reads it) is compared when sent; a moved one is 409 STALE_PROTOCOL with nothing
// written. Every accepted write emits ONE audit record (ids and counts only).
export const PROTOCOL_NAME_MAX = 80;
export const PROTOCOL_DESCRIPTION_MAX = 500;
export const PROTOCOL_QUESTION_MAX = 500;
export const PROTOCOL_QUESTIONS_MAX = 50;
export const PROTOCOL_WORDS = Object.freeze({
    name: `Give the protocol a name of up to ${PROTOCOL_NAME_MAX} characters.`,
    description: `A description is at most ${PROTOCOL_DESCRIPTION_MAX} characters.`,
    question: `Write each question in up to ${PROTOCOL_QUESTION_MAX} characters.`,
    questions: `A protocol has at most ${PROTOCOL_QUESTIONS_MAX} questions.`,
    questionGone: "A question in the list isn't on this protocol.",
    answered: "A question with answers can't be removed. Keep it, or make a new protocol.",
    inUse: 'Interviews use this protocol, so it stays. Make a new one instead.',
    stale: 'This protocol changed while you were editing it. Reload to see it.',
    notFound: 'Template not found in this organization',
} as const);

const protocolDeny = (words: string, httpStatus: number, clientCode: string, fields: Record<string, unknown>) =>
    new RenderableDenial(words, { auditEvent: 'hr.protocol.refused', outcome: 'refused', clientCode, httpStatus, fields });

/** `bare`: sent as a string (the mounted v15 editor), so it names no question; an update matches it to one by its text. */
type ProtocolDraftQuestion = { id: number | null; text: string; bare: boolean };

/** The protocol's name, description and questions as sent, checked before anything is read or written. */
function protocolDraftOf(payload: InterviewTemplatePayload, fields: Record<string, unknown>): { name: string; description: string | null; questions: ProtocolDraftQuestion[] } {
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (name.length === 0 || name.length > PROTOCOL_NAME_MAX) throw protocolDeny(PROTOCOL_WORDS.name, 400, 'PROTOCOL_INVALID', fields);
    const description = typeof payload.description === 'string' && payload.description.trim().length > 0 ? payload.description.trim() : null;
    if (description !== null && description.length > PROTOCOL_DESCRIPTION_MAX) throw protocolDeny(PROTOCOL_WORDS.description, 400, 'PROTOCOL_INVALID', fields);
    const raw = payload.questions ?? [];
    if (!Array.isArray(raw) || raw.length > PROTOCOL_QUESTIONS_MAX) throw protocolDeny(PROTOCOL_WORDS.questions, 400, 'PROTOCOL_INVALID', fields);
    const questions = raw.map((q) => {
        const o = (typeof q === 'string' ? { text: q } : (q && typeof q === 'object' ? q : {})) as { id?: unknown; text?: unknown };
        const text = typeof o.text === 'string' ? o.text.trim() : '';
        if (text.length === 0 || text.length > PROTOCOL_QUESTION_MAX) throw protocolDeny(PROTOCOL_WORDS.question, 400, 'PROTOCOL_INVALID', fields);
        if (o.id !== undefined && o.id !== null && !(typeof o.id === 'number' && Number.isSafeInteger(o.id) && o.id > 0)) {
            throw protocolDeny(PROTOCOL_WORDS.questionGone, 400, 'PROTOCOL_INVALID', fields);
        }
        return { id: typeof o.id === 'number' ? o.id : null, text, bare: typeof q === 'string' };
    });
    return { name, description, questions };
}

export async function createInterviewTemplate(payload: InterviewTemplatePayload, organizationId?: string) {
    // Fail closed: a NULL-org template is invisible to every org-scoped list yet
    // occupies the shared serial id space the by-id asserts resolve against.
    if (!organizationId) throw new Error('createInterviewTemplate: organizationId is required');
    const fields = { fn: 'createInterviewTemplate', organizationId, userId: payload.userId };
    const draft = protocolDraftOf(payload, fields);
    if (draft.questions.some((q) => q.id !== null)) throw protocolDeny(PROTOCOL_WORDS.questionGone, 400, 'PROTOCOL_INVALID', fields);
    const { data: template, error } = await supabase.from('hr_interview_templates').insert({ name: draft.name, description: draft.description, organization_id: organizationId }).select(TEMPLATE_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create template' });
    if (!template) throw new Error('Failed to create template: no row returned');
    let questions: Array<{ id: number; template_id: number; question_text: string; order_index: number }> = [];
    if (draft.questions.length > 0) {
        const { data: qs, error: qe } = await supabase.from('hr_interview_questions')
            .insert(draft.questions.map((q, i) => ({ template_id: template.id, question_text: q.text, order_index: i + 1 })))
            .select('id, template_id, question_text, order_index');
        handleSupabaseError({ error: qe, message: 'Failed to create template' });
        questions = (qs ?? []) as typeof questions;
    }
    securityAudit({ event: 'hr.protocol.created', outcome: 'allowed', organizationId, actorUserId: payload.userId ?? null, templateId: template.id, questions: questions.length });
    // Templates previously had NO realtime path at all (no broadcast AND the
    // table is absent from the postgres_changes map) — remote template lists
    // were permanently stale until reload.
    await broadcastHRUpdate(organizationId, { templateId: template.id });
    return toHRInterviewTemplate({ ...template, questions });
}

/** The protocol in the org (else the cross-org denial, as before), and its stamp. */
async function readProtocolForWrite(fn: string, id: unknown, organizationId: string): Promise<{ id: number; updated_at: string }> {
    const valid = typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
    const row = valid
        ? await supabase.from('hr_interview_templates').select('id, updated_at').eq('id', id).eq('organization_id', organizationId).maybeSingle()
        : { data: null, error: null };
    if (row.error) throw new Error(`${fn}: ${row.error.code ?? 'read failed'}`);
    if (!row.data) {
        throw new SecurityDenial(PROTOCOL_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, templateId: valid ? id : null } });
    }
    return row.data as { id: number; updated_at: string };
}

/** A sent base must equal the protocol's stamp; none sent is the v15 tab. */
function protocolBase(raw: unknown, current: string, fields: Record<string, unknown>): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string' || raw !== current) throw protocolDeny(PROTOCOL_WORDS.stale, 409, 'STALE_PROTOCOL', fields);
    return raw;
}

export async function updateInterviewTemplate(payload: InterviewTemplatePayload, organizationId?: string) {
    if (!organizationId) throw new Error('updateInterviewTemplate: organizationId is required');
    const fields = { fn: 'updateInterviewTemplate', organizationId, userId: payload.userId };
    const draft = protocolDraftOf(payload, fields);
    // Verify ownership before touching child questions.
    const tpl = await readProtocolForWrite('updateInterviewTemplate', payload.id, organizationId);
    const base = protocolBase(payload.baseVersion, tpl.updated_at, fields);

    const { data: cur, error: ce } = await supabase.from('hr_interview_questions').select('id, question_text, order_index')
        .eq('template_id', tpl.id).order('id', { ascending: true }).limit(1000);
    if (ce) throw new Error(`updateInterviewTemplate: ${ce.code ?? 'questions read failed'}`);
    const current = (cur ?? []) as Array<{ id: number; question_text: string; order_index: number }>;
    if (current.length >= 1000) throw new Error('updateInterviewTemplate: the protocol is past its ceiling');
    const currentIds = new Set(current.map((c) => c.id));
    const kept = new Set<number>();
    for (const d of draft.questions) {
        if (d.id === null) continue;
        if (!currentIds.has(d.id) || kept.has(d.id)) throw protocolDeny(PROTOCOL_WORDS.questionGone, 400, 'PROTOCOL_INVALID', fields);
        kept.add(d.id);
    }
    // The mounted v15 editor sends its questions as bare strings, never an id: each is the current question with the same
    // text (the first not yet matched, in the protocol's order), so a rename, or the same questions resent, keeps every
    // question and its answers. Only a question whose text was not resent is removed (and refused while answered).
    const inOrder = [...current].sort((a, b) => a.order_index - b.order_index || a.id - b.id);
    for (const d of draft.questions) {
        if (!d.bare) continue;
        const match = inOrder.find((c) => !kept.has(c.id) && c.question_text.trim() === d.text);
        if (!match) continue;
        d.id = match.id;
        kept.add(match.id);
    }
    const removed = current.filter((c) => !kept.has(c.id)).map((c) => c.id);
    if (removed.length > 0) {
        const { count, error: ae } = await supabase.from('hr_interview_responses').select('id', { count: 'exact', head: true }).in('question_id', removed);
        if (ae || typeof count !== 'number') throw new Error(`updateInterviewTemplate: ${ae?.code ?? 'answers unreadable'}`);
        if (count > 0) throw protocolDeny(PROTOCOL_WORDS.answered, 409, 'PROTOCOL_ANSWERED', fields);
    }

    const stamp = new Date(Math.max(Date.now(), Date.parse(tpl.updated_at) + 1)).toISOString();
    let q = supabase.from('hr_interview_templates').update({ name: draft.name, description: draft.description, updated_at: stamp })
        .eq('id', tpl.id)
        .eq('organization_id', organizationId);
    if (base !== null) q = q.eq('updated_at', base);
    const { data: done, error } = await q.select('updated_at');
    handleSupabaseError({ error, message: 'Failed to update template' });
    const updated = ((done ?? []) as Array<{ updated_at: string }>)[0];
    if (!updated) throw protocolDeny(PROTOCOL_WORDS.stale, 409, 'STALE_PROTOCOL', fields);

    if (removed.length > 0) {
        const { error: de } = await supabase.from('hr_interview_questions').delete().eq('template_id', tpl.id).in('id', removed);
        handleSupabaseError({ error: de, message: 'Failed to update template' });
    }
    const was = new Map(current.map((c) => [c.id, c]));
    for (const [i, d] of draft.questions.entries()) {
        if (d.id === null) continue;
        const prev = was.get(d.id);
        if (prev && prev.question_text === d.text && prev.order_index === i + 1) continue;
        const { error: ue } = await supabase.from('hr_interview_questions').update({ question_text: d.text, order_index: i + 1 }).eq('template_id', tpl.id).eq('id', d.id);
        handleSupabaseError({ error: ue, message: 'Failed to update template' });
    }
    const added = draft.questions.map((d, i) => ({ d, order: i + 1 })).filter(({ d }) => d.id === null);
    if (added.length > 0) {
        const { error: ie } = await supabase.from('hr_interview_questions').insert(added.map(({ d, order }) => ({ template_id: tpl.id, question_text: d.text, order_index: order })));
        handleSupabaseError({ error: ie, message: 'Failed to update template' });
    }
    securityAudit({ event: 'hr.protocol.updated', outcome: 'allowed', organizationId, actorUserId: payload.userId ?? null, templateId: tpl.id, added: added.length, removed: removed.length });
    await broadcastHRUpdate(organizationId, { templateId: tpl.id });
    return { id: tpl.id, updatedAt: String(updated.updated_at) };
}

export async function deleteInterviewTemplate(id: number, organizationId?: string, opts: { baseVersion?: unknown; userId?: number } = {}) {
    if (!organizationId) throw new Error('deleteInterviewTemplate: organizationId is required');
    const fields = { fn: 'deleteInterviewTemplate', organizationId, userId: opts.userId };
    const tpl = await readProtocolForWrite('deleteInterviewTemplate', id, organizationId);
    protocolBase(opts.baseVersion, tpl.updated_at, fields);
    // An interview names its protocol (hr_interviews.template_id): a used protocol stays, refused in words.
    const { count, error: ue } = await supabase.from('hr_interviews').select('id', { count: 'exact', head: true }).eq('template_id', tpl.id);
    if (ue || typeof count !== 'number') throw new Error(`deleteInterviewTemplate: ${ue?.code ?? 'interviews unreadable'}`);
    if (count > 0) throw protocolDeny(PROTOCOL_WORDS.inUse, 409, 'PROTOCOL_IN_USE', fields);
    const { error: qe } = await supabase.from('hr_interview_questions').delete().eq('template_id', tpl.id);
    handleSupabaseError({ error: qe, message: 'Failed to delete template' });
    const { error } = await supabase.from('hr_interview_templates').delete()
        .eq('id', tpl.id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete template' });
    securityAudit({ event: 'hr.protocol.deleted', outcome: 'allowed', organizationId, actorUserId: opts.userId ?? null, templateId: tpl.id });
    await broadcastHRUpdate(organizationId, { templateId: tpl.id, deleted: true });
}

// --- POSITION MANAGEMENT ---

export async function getPersonnelPositions(organizationId?: string, lists?: Promise<OrgListsRead | null>): Promise<PersonnelPosition[]> {
    if (!organizationId) throw new Error('getPersonnelPositions: organizationId is required');

    const { data, error } = await orgList(organizationId, 'personnel_positions', lists);
    if (error) {
        // Safe check for table existence issues during upgrade
        if (error.code === '42P01') return [];
        handleSupabaseError({ error, message: 'Failed to get positions' });
    }
    return (data || []).map(toPersonnelPosition);
}

// Realtime by-id detail fetcher (Phase 4 targeted hydration). Same
// POSITION_COLS + org scope as the list. Null on genuine not-found; THROWS on
// any other error.
export async function getPersonnelPositionDetail(organizationId: string, positionId: number): Promise<PersonnelPosition | null> {
    if (!organizationId) throw new Error('getPersonnelPositionDetail: organizationId is required');
    const { data, error } = await supabase.from('personnel_positions')
        .select(POSITION_COLS)
        .eq('id', positionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    return data ? toPersonnelPosition(data) : null;
}

// A member has a handful of their own applications/interviews/transfers, not
// hundreds. Kept well below the recruiter-list caps so the self-service branch
// can never become a bulk read by another name.
const HR_SELF_SERVICE_LIMIT = 50;

// -- Self-service column lists ----------------------------------------------
// Scoping the ROWS to the caller is not sufficient on its own, because some of
// the recruiter-grade columns are precisely the ones you must not hand to the
// person the row is about:
//
//   * `notes` on an application is the recruiter's free text.
//     AddCaseFileModal files internal-affairs cases as applications
//     (referral_source = 'INTERNAL_CASE') against a member BY RSI HANDLE,
//     and createHRApplication resolves linked_user_id from that handle.
//   * `overall_notes`, `final_score`, `is_recommended` and `responses[].score`
//     on an interview are the panel's private assessment of the interviewee.
//
// None of these is rendered by the self-service tabs (MyApplicationsTab shows
// referral source, status, recruiter and date; MyTransfersTab shows reason and
// status. The recruiter branch keeps the full SELECTs unchanged.
/**
 * The referral_source value AddCaseFileModal stamps on an internal-affairs case.
 *
 * A case file is not an application the member made — it is an investigation
 * record ABOUT them, and it reaches the self-service branch because
 * createHRApplication resolves linked_user_id from the RSI HANDLE the case is
 * filed against. Narrowing the columns hides the report body, but the ROW itself
 * still tips the subject off: MyApplicationsTab renders referral source, status,
 * assigned recruiter and date for an application they never submitted.
 *
 * That one is self-submitted (RequestClearanceModal), so it is the member's
 * own clearance request and its status is exactly what the self-service tab
 * exists to show.
 */
const CASE_FILE_REFERRAL = 'INTERNAL_CASE';

/**
 * PostgREST filter: keep everything that is not an internal-affairs case file.
 *
 * `.not('referral_source', 'eq', …)` alone would be wrong — SQL three-valued
 * logic makes `NULL <> 'INTERNAL_CASE'` NULL, so every row with no referral
 * source would vanish from the member's own tab too. The null leg is required.
 * Both operands are module constants, so nothing is interpolated from a caller.
 */
const NOT_A_CASE_FILE = `referral_source.is.null,referral_source.neq.${CASE_FILE_REFERRAL}`;

const APPLICATION_SELF_SELECT = `
            id, status, referral_source, linked_user_id, created_at, updated_at,
            assignedRecruiter:users!hr_applications_assigned_recruiter_id_fkey(id, name, avatar_url)
        `;

// The member's own applications' interviews (My applications): when, which protocol, who leads. organization_id is the
// org boundary on the !inner embed (hr_interviews has none of its own), read server-side only: toHydratedInterview takes
// applicantName alone off it. Never an answer, a score or a note.
const INTERVIEW_SELF_SELECT = `
            id, application_id, template_id, interviewer_id, scheduled_at, completed_at, status, updated_at,
            template:hr_interview_templates!hr_interviews_template_id_fkey(id, organization_id, name, description),
            interviewer:users!hr_interviews_interviewer_id_fkey(id, name, avatar_url),
            application:hr_applications!hr_interviews_application_id_fkey!inner(applicant_name, organization_id)
        `;

const TRANSFER_SELF_SELECT = 'id, organization_id, user_id, current_unit_id, target_unit_id, reason, status, created_at, updated_at, targetUnit:units!hr_transfer_requests_target_unit_id_fkey(id, organization_id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted)';

/**
 * The caller's OWN applications, on APPLICATION_SELF_SELECT — deliberately NOT the
 * recruiter list's APPLICATION_SELECT.
 *
 * The self projection is five columns and omits applicant_name, rsi_handle, notes,
 * vetting_data and the recruiter fields — that narrowing is the point, and a reader
 * trusting the old comment would have "restored parity" by widening it.
 *
 * This is a narrowed QUERY rather than a filter over getHRApplications' result
 * on purpose: that list caps at 200 rows ordered created_at DESC, so in a busy
 * org a member's own application falls outside the window and post-filtering
 * would silently show them nothing.
 */
export async function getOwnHRApplications(organizationId: string, userId: number): Promise<HydratedHRApplication[]> {
    const query = supabase.from('hr_applications')
        .select(APPLICATION_SELF_SELECT)
        .eq('organization_id', organizationId)
        .eq('linked_user_id', userId)
        .eq('sensitivity', V15_CASE_TIER)
        .in('kind', V15_CASE_KINDS)
        // An internal-affairs case file is not one of "my applications". See
        // CASE_FILE_REFERRAL. Excluded in the QUERY rather than after the fetch,
        // for the same reason the self scope is: this read is capped.
        .or(NOT_A_CASE_FILE)
        .order('created_at', { ascending: false })
        .limit(HR_SELF_SERVICE_LIMIT);
    // Strict: a read that fails throws, so My applications says it could not tell rather than "No applications yet".
    const { data, error } = await query;
    if (error) throw new Error(`getOwnHRApplications: ${error.code ?? 'read failed'}`);
    const apps = ((data ?? []) as unknown as Parameters<typeof toHydratedApplication>[0][]).map(toHydratedApplication);
    // Same withholding as the recruiter list — vetting data is lazy-loaded per
    // applicant behind hr:recruiter and never rides a bulk read.
    for (const a of apps) a.vettingData = undefined;
    return apps;
}

/**
 * The caller's OWN newest application, as the client product's My account shows it. A
 * Client holds no `hr:view`, so the `hr` subset never reaches them; this is the self-scoped
 * read behind `hr:my_application` (perm `user:manage:self`): the same narrowed query and
 * the same case-file exclusion as getOwnHRApplications, reduced to the three fields the
 * card renders. Null when they have never applied.
 */
export async function getMyApplication(organizationId: string, userId: number): Promise<{ id: string; status: string; createdAt: string } | null> {
    if (!organizationId) throw new Error('getMyApplication: organizationId is required');
    const [newest] = await getOwnHRApplications(organizationId, userId);
    if (!newest) return null;
    return { id: newest.id, status: newest.status, createdAt: newest.createdAt };
}

/**
 * The interviews on the caller's OWN applications (My applications), on the self projection: the ids come from
 * getOwnHRApplications, which leaves case files out, so a hearing about the member never rides here. The interviewer leg
 * (the v15 My interviews tab's) is gone; a seat reads its interviews on people_interviews?scope=mine, through the seat's
 * gate. Org-scoped on the !inner embed, kept on it again in JS (fail closed).
 */
async function getOwnHRInterviews(organizationId: string, ownApplicationIds: string[]): Promise<HydratedHRInterview[]> {
    if (ownApplicationIds.length === 0) return [];
    const query = supabase.from('hr_interviews')
        .select(INTERVIEW_SELF_SELECT)
        .eq('application.organization_id', organizationId)
        .in('application_id', ownApplicationIds)
        .order('scheduled_at', { ascending: false, nullsFirst: true })
        .order('id', { ascending: false })
        .limit(HR_SELF_SERVICE_LIMIT);
    // Strict, as the applications it hangs off.
    const { data, error } = await query;
    if (error) throw new Error(`getOwnHRInterviews: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as unknown as InterviewQueryRow[];
    return rows.filter((r) => r.application?.organization_id === organizationId).map((d) => ({
        ...toHydratedInterview({ ...d, panel: [] }),
        applicantName: d.application?.applicant_name || 'Unknown'
    }));
}

/** One interview on the caller's own application as the week draws it: when, which protocol, who leads. */
export interface WeekOwnInterview { id: string; scheduledAt: string; protocol: string | null; leadId: number | null }

/**
 * The week: the interviews on the caller's OWN applications whose slot falls in the week, on the self projection's columns
 * (INTERVIEW_SELF_SELECT) and getOwnHRApplications' rule in SQL on the !inner embed (their own link, the v15 case tier and
 * kinds, never a case file about them), the org kept on the embed again in JS (fail closed). The earliest first, at cap+1.
 * Never the panel's assessment: the row is when, which protocol and who leads. Strict: a failed read throws its code alone.
 */
export async function readWeekOwnInterviews(organizationId: string, userId: number, ask: { from: string; to: string; cap: number }): Promise<{ rows: WeekOwnInterview[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekOwnInterviews: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('readWeekOwnInterviews: the viewer is required');
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    type Row = { id: string; scheduled_at: string | null; interviewer_id: number | null; template?: { organization_id?: string | null; name?: string | null } | null; application?: { organization_id?: string | null } | null };
    const rows = rowsOrThrow<Row>(await supabase.from('hr_interviews')
        .select(INTERVIEW_SELF_SELECT)
        .eq('application.organization_id', organizationId)
        .eq('application.linked_user_id', userId)
        .eq('application.sensitivity', V15_CASE_TIER)
        .in('application.kind', V15_CASE_KINDS)
        .or(NOT_A_CASE_FILE, { referencedTable: 'application' })
        .gte('scheduled_at', ask.from)
        .lt('scheduled_at', ask.to)
        .order('scheduled_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(cap + 1), 'your interviews');
    const out: WeekOwnInterview[] = [];
    for (const r of rows.slice(0, cap)) {
        if (r.application?.organization_id !== organizationId || typeof r.scheduled_at !== 'string') continue;
        const t = r.template && r.template.organization_id === organizationId && typeof r.template.name === 'string' && r.template.name.trim() !== '' ? r.template.name.trim() : null;
        out.push({ id: String(r.id), scheduledAt: r.scheduled_at, protocol: t, leadId: Number.isSafeInteger(r.interviewer_id) && (r.interviewer_id as number) > 0 ? r.interviewer_id : null });
    }
    return { rows: out, more: rows.length > cap };
}

/**
 * The caller's OWN transfer requests, on TRANSFER_SELF_SELECT — the narrowed
 * projection, NOT the staff TRANSFER_SELECT.
 *
 * Same correction as getOwnHRApplications above: the self projection deliberately
 * drops admin_notes and the users embed carrying discord_id/rsi_handle. The old
 * comment claimed the staff select, which is the opposite of what it does.
 */
async function getOwnTransferRequests(organizationId: string, userId: number) {
    const query = supabase.from('hr_transfer_requests')
        .select(TRANSFER_SELF_SELECT)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(HR_SELF_SERVICE_LIMIT);
    // Strict: a read that fails throws, so My transfers says it could not tell rather than "No transfers yet".
    const { data, error } = await query;
    if (error) throw new Error(`getOwnTransferRequests: ${error.code ?? 'read failed'}`);
    return data ?? [];
}

/**
 * The HR bundle, projected for the caller.
 *
 * `hr:view` is a MEMBER default (self-service career management), so it does not
 * entitle the holder to other members' case files. A caller without one of
 * HR_CASE_FILE_PERMS gets ONLY their own applications, interviews and transfers. A
 * holder gets the cases they read at caseAccess `full`, never one they are recused
 * from, a party to or the subject of, plus their own applications and those
 * applications' interviews on the member's self projection (as an hr:view member
 * reads them). No other interview rides the bundle.
 *
 * Fails CLOSED on an unidentified caller: no requester, or no usable numeric id,
 * yields the empty self-service projection rather than the recruiter bundle.
 * `requester` is optional for call-site compatibility, and omitting it therefore
 * returns the EMPTY projection, never the full one.
 *
 * Interview templates and personnel positions are unchanged for both branches —
 * they are org configuration, carry no applicant PII, and the member-facing
 * surfaces render them. Job postings (vacancies) go whole only to an hr:manager
 * holder: anyone else, a caseworker below manager included, gets the Open ones'
 * id, title, status and updated time, all People Ops draws of them (its open
 * list and read key); Draft, Closed and Filled vacancies and every brief stay
 * with the readers of Manage vacancies.
 *
 * The sweep: the case read is strict (a recusal that could not be read is never "not recused"), and its failure leaves
 * `applicants` OFF the answer, never an empty list: the client keeps what it holds for an absent key (HRContext), and the
 * configuration still answers. A holder's staff `transfers` are held at caseAccess `full` the same way (readableTransferRows) and
 * are left off alone when their read fails. A failed configuration read still fails the whole.
 */
export async function getHRState(organizationId: string | undefined, requester: HRRequester | undefined, lists?: Promise<OrgListsRead | null>): Promise<{ hr: HRStateSlice }> {
    if (!organizationId) throw new Error('getHRState: organizationId is required');

    type TransferRow = Parameters<typeof toTransferRequest>[0];

    // Config slices are identical on both branches; fetch them once either way.
    const configReads = Promise.all([
        getHRInterviewTemplates(organizationId, lists),
        getJobPostings(organizationId, lists, readsWholeVacancies(requester)),
        getPersonnelPositions(organizationId, lists),
    ]);

    if (!canReadHRCaseFiles(requester)) {
        const userId = hrSelfScopeId(requester);
        if (userId === undefined) {
            const [templates, jobs, positions] = await configReads;
            return { hr: { applicants: [], interviews: [], templates, jobs, transfers: [], positions } };
        }
        // Their own lists start beside the config. Applications before interviews: their ids are the interviews' scope. Either
        // read failing leaves its key off (and the interviews with the applications), never an empty list: My applications and
        // My transfers then say they could not tell.
        const ownCases = startRead(async () => {
            const applicants = await caseReadOrNone(organizationId, () => getOwnHRApplications(organizationId, userId));
            const interviews = applicants === null ? null : await caseReadOrNone(organizationId, () => getOwnHRInterviews(organizationId, applicants.map(a => a.id)));
            return { applicants, interviews };
        });
        const ownTransfers = startRead(() => caseReadOrNone(organizationId, () => getOwnTransferRequests(organizationId, userId)));
        const [templates, jobs, positions] = await configReads;
        const [{ applicants, interviews }, transfers] = await Promise.all([ownCases, ownTransfers]);
        return {
            hr: {
                ...(applicants === null ? {} : { applicants }),
                ...(interviews === null ? {} : { interviews }),
                templates,
                jobs,
                ...(transfers === null ? {} : { transfers: (transfers as unknown as TransferRow[]).map(toTransferRequest) }),
                positions,
            },
        };
    }

    const viewerId = hrSelfScopeId(requester);
    // The reader's own standing, read once for this answer and started with its lists: the transfers always ask it (a failure
    // is both lists').
    const standingRead = viewerId === undefined ? undefined : startRead(() => readMemberStanding(organizationId, viewerId));
    const standing: MemberStanding | undefined = standingRead && (() => standingRead);
    // The interviews a holder reads here are their own applications' (My applications), as any member's: the case file
    // reads a case's interviews on people_interviews?case=, Reschedule the sheet, through caseAccess.
    const readableCases = caseReadOrNone(organizationId, () => getReadableHRApplications(organizationId, requester, standing));
    const ownAndInterviews = (async (): Promise<{ own: HydratedHRApplication[] | null; interviews: HydratedHRInterview[] | null }> => {
        if (viewerId === undefined) return { own: [], interviews: [] };
        const own = await caseReadOrNone(organizationId, () => getOwnHRApplications(organizationId, viewerId));
        if (own === null) return { own: null, interviews: null };
        return { own, interviews: await caseReadOrNone(organizationId, () => getOwnHRInterviews(organizationId, own.map((a) => a.id))) };
    })();
    const [readable, { own, interviews }, transfers, [templates, jobs, positions]] = await Promise.all([
        readableCases,
        ownAndInterviews,
        caseReadOrNone(organizationId, () => getReadableTransfers(organizationId, requester, standing)),
        configReads,
    ]);
    // A holder's own applications ride on the member's self projection (My applications), never on the case list's: the
    // case list never holds them (caseAccess reads a member none of their own), and the id check keeps the two apart regardless.
    // A case list that could not be read sends no applicants at all: the holder's own beside nothing would read as the whole.
    const applicants = readable === null || own === null ? null : (() => {
        const listed = new Set(readable.map((a) => a.id));
        return [...readable, ...own.filter((a) => !listed.has(a.id))]
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    })();

    return {
        hr: {
            ...(applicants === null ? {} : { applicants }),
            ...(transfers === null ? {} : { transfers }),
            ...(interviews === null ? {} : { interviews }),
            templates, jobs, positions,
        },
    };
}

/**
 * The hr answer as it leaves (getHRState): `applicants`, `interviews` (the reader's own applications') and a holder's
 * `transfers` are each absent when their read failed (the reader's own applications failing takes `applicants` and
 * `interviews` off together), never an empty list.
 */
export interface HRStateSlice {
    applicants?: Awaited<ReturnType<typeof getOwnHRApplications>>;
    interviews?: HydratedHRInterview[];
    templates: Awaited<ReturnType<typeof getHRInterviewTemplates>>;
    jobs: JobPosting[] | OpenVacancyRef[];
    transfers?: ReturnType<typeof toTransferRequest>[];
    positions: Awaited<ReturnType<typeof getPersonnelPositions>>;
}

/** A strict case read for the hr answer: its rows, or null (logged) when it failed, so the rest of the answer still stands. */
async function caseReadOrNone<T>(organizationId: string, read: () => Promise<T>): Promise<T | null> {
    try {
        return await read();
    } catch (err) {
        log.warn('getHRState: a case read failed; its slice is left off the answer', { organizationId, err: err });
        return null;
    }
}
// ---------------------------------------------------------------------------
// Eligible HR officers / interviewers
// ---------------------------------------------------------------------------

/**
 * The two capability sets the HR pickers ask about, keyed server-side.
 *
 * The permission NAMES stay here rather than travelling to the browser. The
 * pickers used to compute these lists client-side from `m.permissions` on every
 * roster row, which meant shipping every member's full permission array to every
 * staff caller just so two dropdowns could filter it — an escalation target map
 * (who holds admin:access) as the price of a "who can interview?" question.
 *
 * Two scopes, not one union: the officer picker (case-file assignment) has always
 * included hr:manager and the interviewer picker has not. Collapsing them would
 * silently start offering managers as interviewers, which is a product decision
 * this refactor has no business making.
 */
// A Map, NOT an object literal. `scope` is client-supplied, and a plain object
// resolves inherited keys: HR_ELIGIBILITY_SCOPES['constructor'] / ['__proto__'] /
// ['toString'] all return truthy values off Object.prototype, so an `if (!wanted)`
// guard over an object would NOT fire for exactly the strings someone probing this
// parameter would send. It could not widen the permission set (none of those values
// is an array), but it skipped the denial + audit record and reached
// `wanted.includes(...)` as a TypeError — a 500 an unauthenticated-to-the-guard
// caller could trigger at will, and silence in the audit trail where it matters most.
// Map.get has no prototype chain.
const HR_ELIGIBILITY_SCOPES = new Map<string, readonly string[]>([
    ['officer', ['hr:recruiter', 'hr:admin', 'hr:manager']],
    ['interviewer', ['hr:recruiter', 'hr:admin']],
]);

// Same ceiling as the roster scan in users.ts: a two-column projection, so the cap
// is about bounding a pathological org rather than paging.
const HR_ELIGIBILITY_SCAN_LIMIT = 10000;

/**
 * Members of `organizationId` whose role grants any permission in the requested
 * scope. Returns ONLY { id, name } — the minimum the two `<option>` lists render.
 *
 * `name` is the effective display name (display_name override, else the
 * Discord-sourced name), matching toUser so the pickers show what the roster used
 * to show.
 */
export async function getEligibleHROfficers(
    organizationId: string | undefined,
    scope: string,
): Promise<Array<{ id: number; name: string; avatarUrl: string }>> {
    if (!organizationId) throw new Error('getEligibleHROfficers: organizationId is required');
    // Fail CLOSED on an unrecognised scope: an unknown string must not fall through
    // to "everybody" (or to the wider officer set). The typeof check keeps a non-string
    // payload (number, object, array) out of Map.get rather than letting it miss quietly.
    const wanted = typeof scope === 'string' ? HR_ELIGIBILITY_SCOPES.get(scope) : undefined;
    if (!wanted) throw new SecurityDenial('Unknown eligibility scope.', {
        auditEvent: 'authz.invalid_scope.denied',
        fields: { organizationId },
    });

    // Nested PostgREST join shape isn't captured by the generated row types;
    // describe exactly the fields dereferenced below.
    type EligibilityRow = {
        id: number;
        name: string | null;
        display_name: string | null;
        avatar_url: string | null;
        role?: { role_permissions?: Array<{ permission?: { name?: string | null } | null }> | null } | null;
    };
    // Keyset-paged in id order, then by name here (one `.limit(10_000)` was answered with 1,000 members, so every
    // officer past the 1,000th name was missing from the pickers).
    const read = await readKeyset<EligibilityRow, number>({
        what: 'users HR eligibility', cap: HR_ELIGIBILITY_SCAN_LIMIT, keyOf: (r) => idKey<number>(r), compare: ascending,
        page: (after, size, withCount) => {
            let q = supabase.from('users')
                .select('id, name, display_name, avatar_url, role:roles(role_permissions(permission:permissions(name)))', withCount ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId)
                .is('deleted_at', null);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size) as unknown as PromiseLike<KeysetPageAnswer<EligibilityRow>>;
        },
    });
    if (read.saturated) log.warn('eligible HR officers: more members than the scan reads; the pickers are partial', { organizationId, cap: HR_ELIGIBILITY_SCAN_LIMIT });
    const rows = read.rows.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id - b.id);

    // The permission arrays are read here and DISCARDED — only id + name leave the
    // server. Filtering client-side is what this function exists to stop.
    //
    // The member's set is the resolver's answer over their role grants, and "holds the
    // scope" is the shared role rule with the scope's EXACT list (`{ anyOf }`), never the
    // ladder: under the ladder hr:manager would satisfy the interviewer scope's
    // hr:recruiter, which is the widening the two-scope split above refuses.
    const scopeMatch = { anyOf: wanted };
    // The gate admits a member an office gives one of the scope's permissions, so the pickers offer them too (the office
    // half of "who holds", the same exact list, never a Client). A read of it that fails leaves the role holders,
    // logged: a picker that lists fewer, never an error and never a wider list.
    const office = await officeHoldersOf(organizationId, 'hr:recruiter', scopeMatch, HR_ELIGIBILITY_SCAN_LIMIT);
    if (office.state === 'unread') log.warn('eligible HR officers: the office holders could not be read (role holders only)', { organizationId });
    const byOffice = new Set(office.state === 'ok' ? office.members.map((m) => m.id) : []);
    return rows
        .filter((u) => byOffice.has(u.id) || grantsHold(
            resolvePermissions({ roleGrants: (u.role?.role_permissions || []).map((rp) => rp.permission?.name) }),
            'hr:recruiter',
            scopeMatch,
        ))
        .map((u) => ({
            id: u.id,
            name: (u.display_name && u.display_name.trim()) ? u.display_name.trim() : (u.name || 'Unknown'),
            // Same fallback as toUser, so a panel chip never renders a broken image.
            avatarUrl: u.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png',
        }));
}
