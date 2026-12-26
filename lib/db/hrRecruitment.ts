// The org's pipeline (hr_set_pipeline's one caller), the self-service apply (a Client's join, a member's internal
// move), the recruiter's add and nominate, the stage moves, decline, hold and resume, the accept (the hire), the
// applicant's own withdraw, and what the applicant reads of their application.
//
// Every writer on an existing case passes hrCases' authorizeCase (the permission, the case org-scoped, caseAccess at full
// with write, so the applicant and a recused reader never act on it) and refuses in words (RenderableDenial: 400 shape,
// 403 permission, 404 ONE answer for a case or record the caller cannot reach, 409 state). Every client-supplied id is
// asserted in the org before it is used (vacancy, member, stage, position). Writers answer ids only; each emits the
// `hr_update` (`{ kind: 'case' }`, never an id: lib/db/hrCases.ts caseChanged). Notices go through notify(): generic, a
// personal one bell-only and signalling nobody, the recruiters' signalling their whole audience.
//
// The hire's promote is lib/db/hirePromote.ts, shared with the v15 hire so the two never disagree. A required
// sponsorship's owed ask and its answer are here. What this file does NOT write: interviews (lib/db/hrInterviews.ts),
// onboarding beyond the accepted track (lib/db/hrOnboarding.ts), vetting, transfers (lib/db/transfers.ts) and the
// console's setup beyond the pipeline (lib/db/peopleOpsSetup.ts).

import { supabase, broadcastToOrg, getSystemRoles, isModuleOn } from './common.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { notify, resolveNotifications } from './notifications.js';
import { assertIdsInOrg } from './assertIds.js';
import { assertVacancyInOrg, storedMatchAtApply } from './vacancies.js';
import { readStages, type PipelineStageRow } from './peopleOpsReads/recruitment.js';
import { CLIENT_ADVERTISE, MEMBER_ADVERTISE } from './peopleOpsReads/openings.js';
import { closeHoldingsOf, takeUpPosition } from './positionHoldings.js';
import { recordChange } from './personnelChanges.js';
import { canAddMember } from './organizations.js';
import { carryOutHirePromote, decideHirePromote } from './hirePromote.js';
import {
    authorizeCase, caseChanged, CASE_NOTICE_SOURCE, CASE_WORDS, CLOSED_APPLICATION_FILE_STATUS, ENTRY_MESSAGE_MAX, memberName, resolveCaseOwedWork, SPONSOR_ASK_SOURCE,
    writeLine, type CaseActor,
} from './hrCases.js';
import { isCaseId, readMemberStanding } from './caseAccess.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { hrSelfApplicationLimiter, hrSponsorLookupLimiter } from '../authRateLimit.js';
import { escapeLikePattern } from '../pgrest.js';
import { assertCanGrantClearanceLevel, memberByRsiHandle, updateUser, updateUserClearance } from './users.js';
import { recordGoneDenial } from './recordGone.js';
import { fileAuditLine } from './auditLog.js';
import { probationDaysOf, sponsorCarryOf, type SponsorCarry } from './acceptCarry.js';
import { isValidRsiHandle } from '../rsi.js';
import { isDiscordId } from '../discordConfigKeys.js';
import { cleanDisplayName } from '../displayName.js';
import {
    OUTCOME_REASON_MAX, OUTCOME_SHOWN_MAX, PEOPLE_OPS_CASEWORK_PERMISSION, PIPELINE_PRESETS, isCaseTier,
    pipelineProblem, type CaseSource, type CaseTier, type PipelinePreset, type PipelineProblem, type PipelineStageDraft,
    type SponsorshipMode, type SponsorshipState, type OpeningsModel,
} from '../peopleOps.js';
import { log as baseLog } from '../log.js';
import { securityAudit } from '../audit.js';
import { ApplicationStatus } from '../../types.js';
import { ACCEPT_PLACEMENT_PERMISSIONS, type AcceptFollowUp, type AcceptPlacementPart, type SponsorNotCarried } from '../hireFollowUps.js';

const log = baseLog.child({ module: 'db.hrRecruitment' });

export type { CaseActor } from './hrCases.js';

/** hr:set_pipeline and the console's setup writers. */
export const PIPELINE_PERMISSION = 'hr:admin' as const;
/** The owed notice a required sponsorship asks; raised and resolved here, and resolved by closeCase. */
export { SPONSOR_ASK_SOURCE };
/** The application's own first log line, and the stage lines' action words. */
export const RECRUITMENT_LINE = Object.freeze({
    applied: 'applied', added: 'applicant_added', nominated: 'nominated', stage: 'stage', stagePastShortfall: 'stage_past_shortfall',
    declined: 'declined', held: 'on_hold', resumed: 'resumed', accepted: 'accepted', withdrawn: 'withdrawn', sponsorAnswered: 'sponsor_answered',
} as const);
/** An applicant's name, as the v15 add-prospect form bounded it. */
export const APPLICANT_NAME_MAX = 100;
/** What a v15 filing says it is about (`referral`), and the Discord id it names for someone with no account here. */
export const FILING_REFERRAL_MAX = 200;
export const FILING_DISCORD_ID_MAX = 64;
/** The doors a self filer may say they came through; nomination and walk-in are staff's. */
export const SELF_SOURCES: readonly CaseSource[] = Object.freeze(['discord', 'public_page', 'unknown']);
/** The doors a recruiter records for an applicant they add; a nomination has its own act. */
export const STAFF_SOURCES: readonly CaseSource[] = Object.freeze(['discord', 'public_page', 'walk_in', 'unknown']);

const DAY_MS = 86_400_000;

/** A date as the applicant reads it: "3 Nov 2026". */
export function reapplyWords(iso: string): string {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** The words a refusal says. No word names a member or carries case content. */
export const RECRUITMENT_WORDS = Object.freeze({
    moduleOff: 'People Ops is switched off in this organisation.',
    unreadable: "That couldn't be checked. Nothing was saved. Try again.",
    openingGone: "That opening isn't available.",
    nominationOnly: 'This opening takes nominations only.',
    namedOnly: 'Apply to one of the openings.',
    generalOnly: 'This organisation takes general applications only.',
    alreadyMember: "You're already a member. Apply to an opening instead.",
    alreadyOpen: 'There is already an open application for this.',
    cooldown: (iso: string) => `You can apply again from ${reapplyWords(iso)}.`,
    sponsorRequired: 'This organisation asks for a sponsor. Name the member who sponsors you.',
    sponsorUnknown: "We couldn't find a member with that handle to name as your sponsor.",
    sponsorThrottled: 'Too many sponsor look-ups. Try again later.',
    throttled: 'You have submitted several applications recently. Please wait before filing another.',
    statement: `Write up to ${ENTRY_MESSAGE_MAX.toLocaleString('en-GB')} characters.`,
    source: 'Choose where they came from.',
    filingText: 'That is too long to file. Shorten it and try again.',
    noPipeline: "This organisation's pipeline isn't set up. Ask an admin.",
    notApplication: "That isn't an application.",
    stageGone: "That stage isn't in the pipeline.",
    sameStage: "It's already at that stage.",
    internalScreening: 'An internal move skips screening.',
    onHold: 'This application is on hold. Resume it first.',
    notOnHold: "This application isn't on hold.",
    reasonRequired: `Give a reason (up to ${OUTCOME_REASON_MAX} characters).`,
    shownTooLong: `The line they read is at most ${OUTCOME_SHOWN_MAX} characters.`,
    atCap: (count: number, limit: number) => `The organisation is at its member limit (${count} of ${limit}). Accepting them would add a member.`,
    notHolding: "They don't hold that position.",
    sameAsVacancy: "That's the position they are moving into.",
    placementShape: 'Choose the unit, rank and clearance from their lists.',
    placementInternal: 'An internal move keeps their unit, rank and clearance. Change them on their record.',
    placementNoAccount: 'They have no account yet, so there is no record to place them on. Accept them without a placement.',
    placementUnitRank: "You don't have permission to set a member's unit or rank.",
    placementClearance: "You don't have permission to set a member's clearance.",
    applicantName: `Give the applicant a name (up to ${APPLICANT_NAME_MAX} characters).`,
    handle: "That isn't a valid RSI handle.",
    discordId: 'A Discord id is 17 to 20 digits.',
    handleTaken: "More than one member has that RSI handle, so it can't be matched to one of them.",
    isMember: "They're already a member. Nominate them for an opening instead.",
    notMember: 'Only a member of the organisation can be nominated.',
    selfNomination: "You can't nominate yourself. Apply instead.",
    withdrawElsewhere: 'Withdraw this from its own page.',
    withdrawWithCommand: "It's with command now, so it can't be withdrawn.",
    pipelineStale: 'The pipeline changed while you were editing it. Reload to see it.',
    stageInUse: "A stage with open applications on it can't be removed. Move them first.",
    pipelineLocks: 'The first and last stages stay: rename them, but keep them first and last.',
    pipelineVersion: "That request isn't valid.",
    pipeline: Object.freeze({
        stage_count: 'A pipeline has 2 to 10 stages.',
        name: 'Give each stage a name of up to 40 characters.',
        name_taken: 'Two stages share a name.',
        stage_type: 'The first stage is a review and the last a decision; the ones between are screening, conversation or trial.',
        due_days: 'Typical days are a whole number from 1 to 365.',
        stage_id: "A stage in the list isn't this organisation's.",
    } satisfies Record<PipelineProblem, string>),
} as const);

type Fields = Record<string, unknown>;
const deny = (words: string, httpStatus: number, clientCode: string, fields: Fields, data?: Record<string, unknown>) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.hr_recruitment.denied' : httpStatus === 404 ? 'hr.recruitment.not_found' : 'hr.recruitment.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused',
        clientCode, httpStatus, fields, ...(data ? { data } : {}),
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const nowIso = () => new Date().toISOString();
const rowsOf = <T>(data: unknown): T[] => (Array.isArray(data) ? data as T[] : []);

function assertActor(fn: string, organizationId: string, actor: CaseActor): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
}

/** A statement or an applicant's note: trimmed, null when blank, refused over the entry bound. */
export function statementOf(raw: unknown, fields: Fields): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw deny(RECRUITMENT_WORDS.statement, 400, 'APPLY_INVALID', fields);
    const v = raw.trim();
    if (v.length > ENTRY_MESSAGE_MAX) throw deny(RECRUITMENT_WORDS.statement, 400, 'APPLY_INVALID', fields);
    return v.length > 0 ? v : null;
}

/** One short text of a v15 filing (hr:create_application): absent, or a string within its bound; anything else is refused in words. */
export function filingTextOf(raw: unknown, max: number, fields: Fields): string | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'string' || raw.length > max) throw deny(RECRUITMENT_WORDS.filingText, 400, 'APPLY_INVALID', fields);
    return raw;
}

// ── Reads every writer here shares ──────────────────────────────────────────────

interface RecruitmentSettings {
    sponsorshipMode: SponsorshipMode;
    cooldownDays: number;
    openingsModel: OpeningsModel;
    tier: CaseTier;
}

/** The org's recruitment settings; an org with no hr_settings row reads the column defaults. Strict. */
export async function readRecruitmentSettings(organizationId: string): Promise<RecruitmentSettings> {
    const { data, error } = await supabase.from('hr_settings')
        .select('sponsorship_mode, decline_cooldown_days, openings_model, default_tier_application')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`hrRecruitment: ${error.code ?? 'settings read failed'}`);
    const r = data as { sponsorship_mode?: string; decline_cooldown_days?: number; openings_model?: string; default_tier_application?: string } | null;
    const mode = (['not_required', 'referral', 'recommended', 'required'] as const).find((m) => m === r?.sponsorship_mode) ?? 'not_required';
    const model = (['named', 'named_and_general', 'general'] as const).find((m) => m === r?.openings_model) ?? 'named';
    const days = Number.isInteger(r?.decline_cooldown_days) && (r?.decline_cooldown_days as number) >= 0 && (r?.decline_cooldown_days as number) <= 365
        ? r?.decline_cooldown_days as number : 0;
    // A self-filed kind defaults at most to Restricted (hr_settings_default_tiers_check); anything else reads Routine.
    const tier: CaseTier = r && isCaseTier(r.default_tier_application) && r.default_tier_application !== 'sealed' ? r.default_tier_application : 'routine';
    return { sponsorshipMode: mode, cooldownDays: days, openingsModel: model, tier };
}

/**
 * What an applicant's form needs of the settings, and nothing else (never the cooldown's length or the tier): whether
 * the general path is open, whether openings are, and how a sponsor is asked for. Strict.
 */
export interface ApplyPolicy { general: boolean; named: boolean; sponsorship: SponsorshipMode }
export async function readApplyPolicy(organizationId: string): Promise<ApplyPolicy> {
    if (!organizationId) throw new Error('readApplyPolicy: organizationId is required');
    const s = await readRecruitmentSettings(organizationId);
    return { general: s.openingsModel !== 'named', named: s.openingsModel !== 'general', sponsorship: s.sponsorshipMode };
}

interface VacancyFacts { id: string; status: string | null; mode: string | null; closesAt: string | null; positionId: number | null; advertise: string | null }

/** A vacancy the client named: asserted the org's first (one answer for malformed, missing and another org's). */
async function readVacancy(organizationId: string, raw: unknown): Promise<VacancyFacts> {
    const id = await assertVacancyInOrg(organizationId, raw);
    const { data, error } = await supabase.from('hr_job_postings')
        .select('id, status, mode, closes_at, position_id')
        .eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw new Error(`hrRecruitment: ${error.code ?? 'vacancy read failed'}`);
    const v = data as { id: string; status: string | null; mode: string | null; closes_at: string | null; position_id: number | null } | null;
    if (!v) throw new SecurityDenial(RECRUITMENT_WORDS.openingGone, { auditEvent: 'authz.cross_org.denied', fields: { organizationId } });
    let advertise: string | null = null;
    if (isId(v.position_id)) {
        const { data: p, error: pe } = await supabase.from('personnel_positions').select('advertise')
            .eq('organization_id', organizationId).eq('id', v.position_id).maybeSingle();
        if (pe) throw new Error(`hrRecruitment: ${pe.code ?? 'position read failed'}`);
        advertise = (p as { advertise?: string | null } | null)?.advertise ?? null;
    }
    return { id: v.id, status: v.status, mode: v.mode, closesAt: v.closes_at, positionId: isId(v.position_id) ? v.position_id : null, advertise };
}

/** Open: its status Open and its closing time (if any) still ahead. */
const vacancyOpen = (v: VacancyFacts, nowMs: number) => v.status === 'Open' && (v.closesAt === null || Date.parse(v.closesAt) > nowMs);

/** The org's pipeline, strictly; an org with no stages takes no applications (refused in words). */
async function firstStage(organizationId: string, fields: Fields): Promise<PipelineStageRow> {
    const stages = await readStages(organizationId);
    if (stages.length === 0) throw deny(RECRUITMENT_WORDS.noPipeline, 409, 'NO_PIPELINE', fields);
    return stages[0];
}
const dueAtOf = (stage: PipelineStageRow, fromMs: number): string | null =>
    (stage.dueDays !== null ? new Date(fromMs + stage.dueDays * DAY_MS).toISOString() : null);

/** One open application (no outcome, or on hold) of this applicant on this path: refused in words. */
async function assertNoOpenApplication(
    organizationId: string, who: { linkedUserId: number } | { rsiHandle: string }, vacancyId: string | null, internal: boolean, fields: Fields,
): Promise<void> {
    let q = supabase.from('hr_applications').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('kind', 'application').or('outcome.is.null,outcome.eq.on_hold');
    q = 'linkedUserId' in who ? q.eq('linked_user_id', who.linkedUserId) : q.ilike('rsi_handle', escapeLikePattern(who.rsiHandle)).is('linked_user_id', null);
    q = vacancyId !== null ? q.eq('vacancy_id', vacancyId) : q.is('vacancy_id', null).eq('internal', internal);
    const { count, error } = await q;
    if (error || typeof count !== 'number') throw new Error(`hrRecruitment: ${error?.code ?? 'open applications unreadable'}`);
    if (count > 0) throw deny(RECRUITMENT_WORDS.alreadyOpen, 409, 'APPLICATION_OPEN', fields);
}

/**
 * A declined applicant may apply again on the same path from the date they were given. The path is the opening for an
 * internal move, and joining for everyone else: a Client declined on one opening waits before joining through another.
 */
async function assertNoCooldown(organizationId: string, userId: number, vacancyId: string | null, internal: boolean, nowMs: number, fields: Fields): Promise<void> {
    let q = supabase.from('hr_applications').select('reapply_after')
        .eq('organization_id', organizationId).eq('kind', 'application').eq('linked_user_id', userId)
        .eq('outcome', 'declined').gt('reapply_after', new Date(nowMs).toISOString());
    q = internal && vacancyId !== null ? q.eq('vacancy_id', vacancyId) : q.eq('internal', false);
    const { data, error } = await q.order('reapply_after', { ascending: false }).limit(1);
    if (error) throw new Error(`hrRecruitment: ${error.code ?? 'cooldown unreadable'}`);
    const until = rowsOf<{ reapply_after: string | null }>(data)[0]?.reapply_after;
    if (typeof until === 'string') throw deny(RECRUITMENT_WORDS.cooldown(until), 409, 'APPLY_COOLDOWN', fields, { reapplyAfter: until });
}

/**
 * A member found by exact handle (case aside, as v15's lookup; never a deleted row): the one live member beside a departed
 * row with the same handle, else as found; `ambiguous` when two live members share it. Strict.
 */
async function memberByHandle(organizationId: string, handle: string): Promise<{ row: { id: number; role_id: number | null; departed_at: string | null; name: string | null; display_name: string | null; discord_id: string | null } | null; ambiguous: boolean }> {
    const found = await memberByRsiHandle<{ id: number; role_id: number | null; departed_at: string | null; name: string | null; display_name: string | null; discord_id: string | null }>(
        organizationId, handle, 'id, role_id, departed_at, name, display_name, discord_id');
    if (!found.ok) throw new Error(`hrRecruitment: ${found.code ?? 'handle lookup failed'}`);
    return { row: found.row, ambiguous: found.ambiguous };
}

const SPONSORSHIP_OF: Readonly<Record<Exclude<SponsorshipMode, 'not_required'>, SponsorshipState>> = Object.freeze({
    referral: 'referred', recommended: 'recommended', required: 'asked',
});

/**
 * The sponsor an applicant names, by exact handle, throttled per applicant, ONE answer for every miss (no such handle,
 * two members sharing it, a Client, someone who left, the applicant themselves). Not required: nothing is asked and any
 * handle sent is ignored. Required: a handle is needed.
 */
async function resolveSponsor(
    organizationId: string, applicantId: number, mode: SponsorshipMode, raw: unknown, clientRoleId: number, fields: Fields,
): Promise<{ sponsorUserId: number | null; sponsorship: SponsorshipState }> {
    if (mode === 'not_required') return { sponsorUserId: null, sponsorship: 'none' };
    const handle = trimmed(raw);
    if (handle.length === 0) {
        if (mode === 'required') throw deny(RECRUITMENT_WORDS.sponsorRequired, 400, 'SPONSOR_REQUIRED', fields);
        return { sponsorUserId: null, sponsorship: 'none' };
    }
    if (!hrSponsorLookupLimiter.check(`${organizationId}:${applicantId}`).ok) {
        throw deny(RECRUITMENT_WORDS.sponsorThrottled, 429, 'SPONSOR_THROTTLED', fields);
    }
    const unknown = () => deny(RECRUITMENT_WORDS.sponsorUnknown, 404, 'SPONSOR_UNKNOWN', fields);
    if (!isValidRsiHandle(handle)) throw unknown();
    const found = await memberByHandle(organizationId, handle);
    const s = found.row;
    if (found.ambiguous || !s || s.id === applicantId || s.role_id === clientRoleId || s.departed_at) throw unknown();
    return { sponsorUserId: s.id, sponsorship: SPONSORSHIP_OF[mode] };
}

const notifyLinkFor = (isClient: boolean) => (isClient ? 'account' : 'me');

/** The recruiters' "application received" (fyi, work, push as v15; the permission's whole audience is the signal). */
async function tellRecruiters(organizationId: string, caseId: string, excludeUserIds: number[] = []): Promise<void> {
    try {
        await notify({
            // The literal is lib/peopleOps.ts PEOPLE_OPS_CASEWORK_PERMISSION (tests/notifyPermissionLiterals.test.ts holds it).
            organizationId, to: { permission: 'hr:recruiter' }, kind: 'fyi', category: 'work', type: 'hr_application',
            source: CASE_NOTICE_SOURCE, sourceId: caseId, title: 'A new application', body: 'It is waiting in Recruitment.',
            link: 'people-ops', signal: 'audience', signalAudience: { permission: 'hr:recruiter' },
            ...(excludeUserIds.length > 0 ? { excludeUserIds } : {}),
        });
    } catch (err) {
        log.warn('recruitment: the recruiters could not be told', { organizationId, err });
    }
}

/** A personal fyi (the applicant, a referrer): bell only, signalling nobody. Best-effort. */
async function tellMember(organizationId: string, userId: number, words: { title: string; body: string }, link: string, caseId: string): Promise<void> {
    try {
        await notify({
            organizationId, to: { users: [userId] }, kind: 'fyi', category: 'about_me', type: 'hr_application',
            source: CASE_NOTICE_SOURCE, sourceId: caseId, title: words.title, body: words.body, link, push: false, signal: 'none',
        });
    } catch (err) {
        log.warn('recruitment: a member could not be told', { organizationId, err });
    }
}

export const APPLICANT_NOTICE_WORDS = Object.freeze({
    moved: { title: 'Your application moved', body: 'Open it to see where it stands.' },
    declined: { title: 'Your application was declined', body: 'Open it to read the reply.' },
    accepted: { title: 'Your application was accepted', body: 'Open it to see what happens next.' },
    referred: { title: 'You were named as a referrer', body: 'An applicant named you when they applied.' },
});

export const SPONSOR_ASK_WORDS = Object.freeze({
    ask: { title: 'Sponsor an applicant', body: 'An applicant named you as their sponsor. Open it to answer.' },
    notAsked: "That sponsorship isn't waiting on you.",
    answer: 'Choose accept or decline.',
    lines: { accepted: 'The sponsor accepted.', declined: 'The sponsor declined.' },
});
/** Where the sponsor answers (Needs you lists the owed row). */
const SPONSOR_ASK_LINK = '?view=people-ops&page=needs-you';

/**
 * A required sponsorship: the named sponsor owes an answer. Written together with every path that resolves it: the
 * sponsor's answer (answerSponsorship), the applicant withdrawing, a decline or an accept (resolveApplicationOwedWork) and
 * the case closed (hrCases closeCase). Best-effort and logged: the application stands with `sponsorship = 'asked'` whatever
 * the bell did.
 */
async function askSponsor(organizationId: string, sponsorId: number, caseId: string): Promise<void> {
    try {
        await notify({
            organizationId, to: { users: [sponsorId] }, kind: 'action', category: 'work', type: SPONSOR_ASK_SOURCE,
            source: SPONSOR_ASK_SOURCE, sourceId: caseId, title: SPONSOR_ASK_WORDS.ask.title, body: SPONSOR_ASK_WORDS.ask.body,
            link: SPONSOR_ASK_LINK, push: false, signal: 'none',
        });
    } catch (err) {
        log.warn('recruitment: the sponsor could not be asked', { organizationId, err });
    }
}

export interface AnswerSponsorshipInput { caseId?: unknown; answer?: unknown }

/**
 * hr:answer_sponsorship (any session; checked here): the member a required sponsorship names answers it, once. Anyone
 * else, an application in another org, and a sponsor who has since left or become a Client is ONE 404 (as if nothing
 * waited); an answered or decided application is 409. Compare-and-set on `asked`; one internal line; the ask resolved.
 */
export async function answerSponsorship(organizationId: string, actor: CaseActor, input: AnswerSponsorshipInput): Promise<{ caseId: string; sponsorship: 'accepted' | 'declined' }> {
    assertActor('answerSponsorship', organizationId, actor);
    const fields: Fields = { fn: 'answerSponsorship', organizationId, userId: actor.userId };
    if (input.answer !== 'accept' && input.answer !== 'decline') throw deny(SPONSOR_ASK_WORDS.answer, 400, 'CASE_INVALID', fields);
    const notAsked = () => deny(SPONSOR_ASK_WORDS.notAsked, 404, 'SPONSORSHIP_NOT_ASKED', fields);
    if (typeof input.caseId !== 'string' || !isCaseId(input.caseId)) throw notAsked();
    const { data, error } = await supabase.from('hr_applications')
        .select('id, kind, sensitivity, outcome, sponsor_user_id, sponsorship')
        .eq('organization_id', organizationId).eq('id', input.caseId).maybeSingle();
    if (error) throw new Error(`answerSponsorship: ${error.code ?? 'read failed'}`);
    const c = data as { id: string; kind: string; sensitivity: string; outcome: string | null; sponsor_user_id: number | null; sponsorship: string } | null;
    if (!c || c.kind !== 'application' || c.sponsor_user_id !== actor.userId) throw notAsked();
    const standing = await readMemberStanding(organizationId, actor.userId);
    if (standing.isClient || standing.departed) throw notAsked();
    if (c.sponsorship !== 'asked' || (c.outcome !== null && c.outcome !== 'on_hold')) throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', { ...fields, caseId: c.id });
    const sponsorship = input.answer === 'accept' ? 'accepted' as const : 'declined' as const;
    const { data: done, error: we } = await supabase.from('hr_applications')
        .update({ sponsorship, updated_at: nowIso() })
        .eq('organization_id', organizationId).eq('id', c.id).eq('sponsor_user_id', actor.userId).eq('sponsorship', 'asked').select('id');
    if (we) throw new Error(`answerSponsorship: ${we.code ?? 'write failed'}`);
    if (rowsOf(done).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', { ...fields, caseId: c.id });
    await writeLine(organizationId, c.id, { by: actor.userId, action: RECRUITMENT_LINE.sponsorAnswered, kind: 'system', internal: true, message: SPONSOR_ASK_WORDS.lines[sponsorship] });
    await resolveSponsorAsk(organizationId, c.id, { by: 'user', userId: actor.userId });
    caseChanged(organizationId, c.id, c.sensitivity);
    return { caseId: c.id, sponsorship };
}

/** Close the sponsorship a required sponsor was asked for: answered, withdrawn, decided, closed. */
export async function resolveSponsorAsk(organizationId: string, caseId: string, by: { by: 'user'; userId: number } | { by: 'system'; reason: string }): Promise<void> {
    await resolveNotifications({ organizationId, source: SPONSOR_ASK_SOURCE, sourceId: caseId, resolvedBy: by, scope: 'group', signal: 'none' });
}

/** Every owed row on an application closes with its decision: the case's own, and the sponsor's ask. */
async function resolveApplicationOwedWork(organizationId: string, caseId: string, userId: number): Promise<void> {
    const by = { by: 'user' as const, userId };
    await resolveCaseOwedWork(organizationId, caseId, by);
    await resolveSponsorAsk(organizationId, caseId, by);
}

// ── Apply (self-service; a Client too) ──────────────────────────────────────────

export interface ApplyInput {
    /** An opening; absent or null is the general path, where the org's openings model allows one. */
    vacancyId?: unknown;
    statement?: unknown;
    sponsorHandle?: unknown;
    /** The door a self filer came through: discord, public_page, unknown (the default). */
    source?: unknown;
}

/**
 * hr:apply (any session; a Client by ROLE ID reaches it through the Client belt). A Client applies to join: through an
 * opening advertised externally, or the general path the org's openings model allows. A member applies to an opening: an
 * Internal card. One open application per opening (the general path is its own); a declined applicant waits for their
 * date; a sponsor named by exact handle under the org's mode; the door recorded; the score stored; the org's tier for
 * applications. Throttled per applicant. People Ops off refuses whichever wire it came by.
 *
 * `opts.referral` keeps the v15 screens' word on the row.
 */
export async function applyToOrg(organizationId: string, actor: CaseActor, input: ApplyInput, opts: { referral?: string } = {}): Promise<{ caseId: string }> {
    assertActor('applyToOrg', organizationId, actor);
    const fields: Fields = { fn: 'applyToOrg', organizationId, userId: actor.userId };
    if (!(await isModuleOn(organizationId, 'hr'))) throw deny(RECRUITMENT_WORDS.moduleOff, 403, 'PEOPLE_OPS_OFF', fields);
    const nowMs = Date.now();

    const statement = statementOf(input.statement, fields);
    const sourceSent = input.source === undefined || input.source === null ? 'unknown' : input.source;
    if (!(SELF_SOURCES as readonly unknown[]).includes(sourceSent)) throw deny(RECRUITMENT_WORDS.source, 400, 'APPLY_INVALID', fields);
    const source = sourceSent as CaseSource;

    const [{ data: me, error: meError }, roles, settings] = await Promise.all([
        supabase.from('users').select('id, name, display_name, discord_id, rsi_handle, role_id, deleted_at')
            .eq('organization_id', organizationId).eq('id', actor.userId).maybeSingle(),
        getSystemRoles(organizationId),
        readRecruitmentSettings(organizationId),
    ]);
    if (meError) throw new Error(`applyToOrg: ${meError.code ?? 'applicant read failed'}`);
    const applicant = me as { id: number; name: string | null; display_name: string | null; discord_id: string | null; rsi_handle: string | null; role_id: number | null; deleted_at: string | null } | null;
    if (!applicant || applicant.deleted_at) {
        throw new SecurityDenial(CASE_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.userId } });
    }
    const clientRoleId = roles.client?.id;
    if (!isId(clientRoleId)) throw deny(RECRUITMENT_WORDS.unreadable, 503, 'APPLY_UNREADABLE', fields);
    const isClient = applicant.role_id === clientRoleId;

    // The path: an opening, or the general path.
    const hasVacancy = input.vacancyId !== undefined && input.vacancyId !== null && input.vacancyId !== '';
    let vacancy: VacancyFacts | null = null;
    if (hasVacancy) {
        if (settings.openingsModel === 'general') throw deny(RECRUITMENT_WORDS.generalOnly, 400, 'APPLY_INVALID', fields);
        vacancy = await readVacancy(organizationId, input.vacancyId);
        // Only an opening the applicant's audience reads: a Client the external ones, a member every advertised one and a
        // legacy vacancy naming no position. Any other is the same answer as none.
        const advertisedTo: readonly string[] = isClient ? CLIENT_ADVERTISE : MEMBER_ADVERTISE;
        const advertised = (!isClient && vacancy.positionId === null) || (vacancy.advertise !== null && advertisedTo.includes(vacancy.advertise));
        const reachable = vacancyOpen(vacancy, nowMs) && advertised;
        if (!reachable) throw deny(RECRUITMENT_WORDS.openingGone, 404, 'OPENING_GONE', fields);
        if (vacancy.mode === 'nomination') throw deny(RECRUITMENT_WORDS.nominationOnly, 409, 'OPENING_NOMINATION', fields);
    } else {
        if (settings.openingsModel === 'named') throw deny(RECRUITMENT_WORDS.namedOnly, 400, 'APPLY_INVALID', fields);
        if (!isClient) throw deny(RECRUITMENT_WORDS.alreadyMember, 409, 'APPLY_MEMBER', fields);
    }
    const internal = !isClient;
    const vacancyId = vacancy?.id ?? null;

    await assertNoCooldown(organizationId, applicant.id, vacancyId, internal, nowMs, fields);
    await assertNoOpenApplication(organizationId, { linkedUserId: applicant.id }, vacancyId, internal, fields);
    const sponsor = await resolveSponsor(organizationId, applicant.id, settings.sponsorshipMode, input.sponsorHandle, clientRoleId, fields);
    if (!hrSelfApplicationLimiter.check(`${organizationId}:${applicant.id}`).ok) throw deny(RECRUITMENT_WORDS.throttled, 429, 'APPLY_THROTTLED', fields);

    const [stage, match] = await Promise.all([
        firstStage(organizationId, fields),
        storedMatchAtApply(organizationId, vacancy?.positionId ?? null, applicant.id, nowMs),
    ]);
    const { data, error } = await supabase.from('hr_applications').insert({
        organization_id: organizationId,
        kind: 'application',
        internal,
        stage_id: stage.id,
        stage_entered_at: new Date(nowMs).toISOString(),
        stage_due_at: dueAtOf(stage, nowMs),
        origin: 'self',
        source: internal ? 'member' : source,
        sensitivity: settings.tier,
        vacancy_id: vacancyId,
        linked_user_id: applicant.id,
        applicant_name: trimmed(applicant.display_name) || trimmed(applicant.name) || 'Applicant',
        applicant_discord_id: applicant.discord_id ?? '',
        rsi_handle: applicant.rsi_handle ?? '',
        notes: statement,
        referral_source: opts.referral ?? (internal ? 'INTERNAL_JOB' : 'WEBSITE_APPLICATION'),
        sponsor_user_id: sponsor.sponsorUserId,
        sponsorship: sponsor.sponsorship,
        match_met: match.match_met,
        match_total: match.match_total,
        status: applicationFileStatus(null, stage.stageType),
    }).select('id').single();
    if (error || !data) throw new Error(`applyToOrg: ${error?.code ?? 'write failed'}`);
    const caseId = String((data as { id: string }).id);

    await writeLine(organizationId, caseId, { by: applicant.id, action: RECRUITMENT_LINE.applied, kind: 'system', internal: true, message: 'Application received.' });
    await tellRecruiters(organizationId, caseId);
    if (sponsor.sponsorUserId !== null && (sponsor.sponsorship === 'referred' || sponsor.sponsorship === 'recommended')) {
        await tellMember(organizationId, sponsor.sponsorUserId, APPLICANT_NOTICE_WORDS.referred, 'me', caseId);
    }
    if (sponsor.sponsorUserId !== null && sponsor.sponsorship === 'asked') await askSponsor(organizationId, sponsor.sponsorUserId, caseId);
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}

// ── Add an applicant, nominate (hr:recruiter) ───────────────────────────────────

function assertCasework(fn: string, organizationId: string, actor: CaseActor, permission: string = PEOPLE_OPS_CASEWORK_PERMISSION): Fields {
    assertActor(fn, organizationId, actor);
    const fields: Fields = { fn, organizationId, userId: actor.userId };
    if (!permissionSatisfied(actor.permissions, permission)) throw deny(CASE_WORDS.noPermission, 403, 'CASE_PERMISSION', fields);
    return fields;
}

export interface AddApplicantInput {
    name?: unknown;
    rsiHandle?: unknown;
    discordId?: unknown;
    source?: unknown;
    vacancyId?: unknown;
    statement?: unknown;
}

/** The name a recruiter types for someone with no account, as it is stored. One nobody could see, or too long, is refused. */
export function typedApplicantName(raw: unknown, fields: Fields): string {
    const name = cleanDisplayName(raw);
    if (name.length < 1 || trimmed(raw).length > APPLICANT_NAME_MAX) throw deny(RECRUITMENT_WORDS.applicantName, 400, 'APPLY_INVALID', fields);
    return name;
}

/**
 * hr:add_applicant: a recruiter files someone who is not a member yet, owned by the recruiter. Linked to their account by exact
 * handle when they have one (a Client, or someone who left); a member is refused (nominate them). One open application per
 * opening for the same person.
 */
export async function addApplicant(organizationId: string, actor: CaseActor, input: AddApplicantInput): Promise<{ caseId: string }> {
    const fields = assertCasework('addApplicant', organizationId, actor);
    const nowMs = Date.now();
    const name = typedApplicantName(input.name, fields);
    const handle = trimmed(input.rsiHandle);
    if (!isValidRsiHandle(handle)) throw deny(RECRUITMENT_WORDS.handle, 400, 'APPLY_INVALID', fields);
    if (!(STAFF_SOURCES as readonly unknown[]).includes(input.source)) throw deny(RECRUITMENT_WORDS.source, 400, 'APPLY_INVALID', fields);
    const source = input.source as CaseSource;
    const statement = statementOf(input.statement, fields);
    // A Discord id is kept only when it is one: a typo or a member number would later be matched against real accounts.
    const givenDiscordId = typeof input.discordId === 'string' ? input.discordId.trim() : input.discordId ?? '';
    if (givenDiscordId !== '' && !isDiscordId(givenDiscordId)) throw deny(RECRUITMENT_WORDS.discordId, 400, 'APPLY_INVALID', fields);
    const discordId = givenDiscordId as string;

    const [roles, settings, found] = await Promise.all([getSystemRoles(organizationId), readRecruitmentSettings(organizationId), memberByHandle(organizationId, handle)]);
    const clientRoleId = roles.client?.id;
    if (!isId(clientRoleId)) throw deny(RECRUITMENT_WORDS.unreadable, 503, 'APPLY_UNREADABLE', fields);
    if (found.ambiguous) throw deny(RECRUITMENT_WORDS.handleTaken, 409, 'HANDLE_AMBIGUOUS', fields);
    const linked = found.row;
    if (linked && linked.role_id !== clientRoleId) throw deny(RECRUITMENT_WORDS.isMember, 409, 'APPLY_MEMBER', fields);

    let vacancy: VacancyFacts | null = null;
    if (input.vacancyId !== undefined && input.vacancyId !== null && input.vacancyId !== '') {
        if (settings.openingsModel === 'general') throw deny(RECRUITMENT_WORDS.generalOnly, 400, 'APPLY_INVALID', fields);
        vacancy = await readVacancy(organizationId, input.vacancyId);
        if (!vacancyOpen(vacancy, nowMs)) throw deny(RECRUITMENT_WORDS.openingGone, 404, 'OPENING_GONE', fields);
        if (vacancy.mode === 'nomination') throw deny(RECRUITMENT_WORDS.nominationOnly, 409, 'OPENING_NOMINATION', fields);
    } else if (settings.openingsModel === 'named') {
        throw deny(RECRUITMENT_WORDS.namedOnly, 400, 'APPLY_INVALID', fields);
    }
    const vacancyId = vacancy?.id ?? null;
    await assertNoOpenApplication(organizationId, linked ? { linkedUserId: linked.id } : { rsiHandle: handle }, vacancyId, false, fields);

    const [stage, match] = await Promise.all([
        firstStage(organizationId, fields),
        linked ? storedMatchAtApply(organizationId, vacancy?.positionId ?? null, linked.id, nowMs) : Promise.resolve({ match_met: null, match_total: null }),
    ]);
    const stamp = new Date(nowMs).toISOString();
    const { data, error } = await supabase.from('hr_applications').insert({
        organization_id: organizationId, kind: 'application', internal: false, stage_id: stage.id, stage_entered_at: stamp,
        stage_due_at: dueAtOf(stage, nowMs), origin: 'staff', source, sensitivity: settings.tier, vacancy_id: vacancyId,
        linked_user_id: linked?.id ?? null,
        applicant_name: linked ? (trimmed(linked.display_name) || trimmed(linked.name) || name) : name,
        applicant_discord_id: linked ? (linked.discord_id ?? '') : discordId,
        rsi_handle: handle, notes: statement, referral_source: 'NEW_USER',
        assigned_recruiter_id: actor.userId, claimed_at: stamp, sponsorship: 'none',
        match_met: match.match_met, match_total: match.match_total, status: applicationFileStatus(null, stage.stageType),
    }).select('id').single();
    if (error || !data) throw new Error(`addApplicant: ${error?.code ?? 'write failed'}`);
    const caseId = String((data as { id: string }).id);
    await writeLine(organizationId, caseId, {
        by: actor.userId, action: RECRUITMENT_LINE.added, kind: 'system', internal: true,
        message: `Added by ${await memberName(organizationId, actor.userId)}. Source: ${source.replace('_', ' ')}.`,
    });
    await tellRecruiters(organizationId, caseId, [actor.userId]);
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}

export interface NominateInput { vacancyId?: unknown; memberId?: unknown; statement?: unknown }

/**
 * hr:nominate: a recruiter puts a member forward for an opening, open or by nomination: an Internal card from the source
 * `nomination`, left unclaimed for a free caseworker (the nominator may sit in the member's chain). The member must be
 * live (never a Client, someone who left, or the nominator); one open application per opening.
 */
export async function nominate(organizationId: string, actor: CaseActor, input: NominateInput): Promise<{ caseId: string }> {
    const fields = assertCasework('nominate', organizationId, actor);
    const nowMs = Date.now();
    const [memberId] = await assertIdsInOrg('users', [input.memberId], organizationId, { fn: 'nominate', message: 'That member is not in this organisation.', field: 'memberId' });
    if (!isId(memberId)) throw deny(CASE_WORDS.badInput, 400, 'APPLY_INVALID', fields);
    if (memberId === actor.userId) throw deny(RECRUITMENT_WORDS.selfNomination, 400, 'APPLY_INVALID', fields);
    const statement = statementOf(input.statement, fields);
    const [settings, roles, { data: m, error: mError }] = await Promise.all([
        readRecruitmentSettings(organizationId),
        getSystemRoles(organizationId),
        supabase.from('users').select('id, name, display_name, discord_id, rsi_handle, role_id, departed_at, deleted_at')
            .eq('organization_id', organizationId).eq('id', memberId).maybeSingle(),
    ]);
    if (mError) throw new Error(`nominate: ${mError.code ?? 'member read failed'}`);
    const member = m as { id: number; name: string | null; display_name: string | null; discord_id: string | null; rsi_handle: string | null; role_id: number | null; departed_at: string | null; deleted_at: string | null } | null;
    const clientRoleId = roles.client?.id;
    if (!isId(clientRoleId)) throw deny(RECRUITMENT_WORDS.unreadable, 503, 'APPLY_UNREADABLE', fields);
    if (!member || member.deleted_at || member.departed_at || member.role_id === clientRoleId) throw deny(RECRUITMENT_WORDS.notMember, 409, 'NOMINEE_NOT_MEMBER', fields);
    if (settings.openingsModel === 'general') throw deny(RECRUITMENT_WORDS.generalOnly, 400, 'APPLY_INVALID', fields);
    const vacancy = await readVacancy(organizationId, input.vacancyId);
    if (!vacancyOpen(vacancy, nowMs)) throw deny(RECRUITMENT_WORDS.openingGone, 404, 'OPENING_GONE', fields);
    await assertNoOpenApplication(organizationId, { linkedUserId: member.id }, vacancy.id, true, fields);

    const [stage, match] = await Promise.all([firstStage(organizationId, fields), storedMatchAtApply(organizationId, vacancy.positionId, member.id, nowMs)]);
    const { data, error } = await supabase.from('hr_applications').insert({
        organization_id: organizationId, kind: 'application', internal: true, stage_id: stage.id,
        stage_entered_at: new Date(nowMs).toISOString(), stage_due_at: dueAtOf(stage, nowMs), origin: 'staff', source: 'nomination',
        sensitivity: settings.tier, vacancy_id: vacancy.id, linked_user_id: member.id,
        applicant_name: trimmed(member.display_name) || trimmed(member.name) || 'Member',
        applicant_discord_id: member.discord_id ?? '', rsi_handle: member.rsi_handle ?? '', notes: statement,
        referral_source: 'INTERNAL_JOB', sponsorship: 'none', match_met: match.match_met, match_total: match.match_total,
        status: applicationFileStatus(null, stage.stageType),
    }).select('id').single();
    if (error || !data) throw new Error(`nominate: ${error?.code ?? 'write failed'}`);
    const caseId = String((data as { id: string }).id);
    await writeLine(organizationId, caseId, {
        by: actor.userId, action: RECRUITMENT_LINE.nominated, kind: 'system', internal: true,
        message: `Nominated by ${await memberName(organizationId, actor.userId)}.`,
    });
    await tellRecruiters(organizationId, caseId, [actor.userId]);
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}

// ── The card's own acts: stage moves, decline, hold, resume, accept ─────────────

interface ApplicationRow {
    stage_id: string | null;
    internal: boolean;
    vacancy_id: string | null;
    match_met: number | null;
    match_total: number | null;
    /** The application file's word (below); the accept puts it back when its promote fails. */
    status: ApplicationStatus | null;
    /** The sponsor the applicant named and where that stands; the accept carries them (lib/db/acceptCarry.ts). */
    sponsor_user_id: number | null;
    sponsorship: string | null;
}

// The application file (the v15 view the case page sends accept, decline and interviews to) and the hr subset read the
// card's `status`; the card's own acts write `outcome` and `stage_id` on the same row. Each act below writes the file's word
// in the SAME update as its own columns, so the two never disagree and a write that fails leaves both as they were. An
// outcome first, else the type of the stage the card sits on. The applicant reads this word on their own My applications, so
// no open stage claims an offer: on the decision stage nothing is decided yet, and the card stays Interviewing until an
// outcome is written. A new application is filed with its first stage's word, so the file and the hr subset never read none.
const FILE_STATUS_OF_OUTCOME: Readonly<Record<'accepted' | 'declined' | 'withdrawn' | 'on_hold' | 'closed', ApplicationStatus>> = Object.freeze({
    accepted: ApplicationStatus.Hired, declined: ApplicationStatus.Rejected, withdrawn: ApplicationStatus.Withdrawn, on_hold: ApplicationStatus.OnHold,
    closed: CLOSED_APPLICATION_FILE_STATUS,
});
const FILE_STATUS_OF_STAGE: Readonly<Record<string, ApplicationStatus>> = Object.freeze({
    review: ApplicationStatus.Applied, screening: ApplicationStatus.Screening, conversation: ApplicationStatus.Interviewing,
    trial: ApplicationStatus.Interviewing, decision: ApplicationStatus.Interviewing,
});

/** The application file's status for a card with this outcome, or (none) on a stage of this type; no stage reads Applied. */
export function applicationFileStatus(outcome: keyof typeof FILE_STATUS_OF_OUTCOME | null, stageType: string | null): ApplicationStatus {
    if (outcome !== null) return FILE_STATUS_OF_OUTCOME[outcome];
    return (stageType !== null ? FILE_STATUS_OF_STAGE[stageType] : undefined) ?? ApplicationStatus.Applied;
}

/** The case through authorizeCase (caseAccess full, with write), then its application columns. Refuses a non-application. */
async function authorizeApplication(fn: string, organizationId: string, caseId: unknown, actor: CaseActor) {
    if (typeof caseId !== 'string') throw deny(CASE_WORDS.notFound, 404, 'CASE_NOT_FOUND', { fn, organizationId, userId: actor?.userId });
    const read = await authorizeCase(fn, organizationId, caseId, actor, { anyOf: [PEOPLE_OPS_CASEWORK_PERMISSION], level: 'full', write: true });
    const row = read.caseRow;
    const fields: Fields = { fn, organizationId, userId: actor.userId, caseId: row.id };
    if (row.kind !== 'application') throw deny(RECRUITMENT_WORDS.notApplication, 400, 'NOT_APPLICATION', fields);
    const { data, error } = await supabase.from('hr_applications').select('stage_id, internal, vacancy_id, match_met, match_total, status, sponsor_user_id, sponsorship')
        .eq('organization_id', organizationId).eq('id', row.id).maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'read failed'}`);
    if (!data) throw deny(CASE_WORDS.notFound, 404, 'CASE_NOT_FOUND', fields);
    return { row, app: data as unknown as ApplicationRow, fields };
}

/** A base stage the client sent: the stage it saw, or null; anything else is not a stage id. */
function baseStageOf(raw: unknown, fields: Fields): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw === 'string' && isCaseId(raw)) return raw;
    throw deny(CASE_WORDS.badInput, 400, 'CASE_INVALID', fields);
}

const assertBase = (app: ApplicationRow, base: string | null | undefined, fields: Fields) => {
    if (base !== undefined && base !== app.stage_id) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', fields);
};

export interface MoveStageInput { caseId?: unknown; toStageId?: unknown; baseStageId?: unknown }

/**
 * hr:move_stage: compare-and-set on the stage the mover saw (`baseStageId`, required). An internal card skips
 * screening. An ADVANCE of an applicant short of the opening's bar is allowed, never blocked, and its line says who
 * advanced them past the shortfall.
 */
export async function moveStage(organizationId: string, actor: CaseActor, input: MoveStageInput): Promise<{ caseId: string; stageId: string }> {
    const { row, app, fields } = await authorizeApplication('moveStage', organizationId, input.caseId, actor);
    if (row.outcome === 'on_hold') throw deny(RECRUITMENT_WORDS.onHold, 409, 'APPLICATION_ON_HOLD', fields);
    if (row.outcome !== null) throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', fields);
    const base = baseStageOf(input.baseStageId, fields);
    if (base === undefined) throw deny(CASE_WORDS.badInput, 400, 'CASE_INVALID', fields);
    assertBase(app, base, fields);
    const stages = await readStages(organizationId);
    const to = typeof input.toStageId === 'string' ? stages.find((s) => s.id === input.toStageId) : undefined;
    if (!to) throw deny(RECRUITMENT_WORDS.stageGone, 404, 'STAGE_GONE', fields);
    if (to.id === app.stage_id) throw deny(RECRUITMENT_WORDS.sameStage, 409, 'STAGE_SAME', fields);
    if (app.internal && to.stageType === 'screening') throw deny(RECRUITMENT_WORDS.internalScreening, 409, 'INTERNAL_NO_SCREENING', fields);
    const from = stages.find((s) => s.id === app.stage_id) ?? null;

    const nowMs = Date.now();
    let q = supabase.from('hr_applications')
        .update({
            stage_id: to.id, stage_entered_at: new Date(nowMs).toISOString(), stage_due_at: dueAtOf(to, nowMs), updated_at: new Date(nowMs).toISOString(),
            status: applicationFileStatus(null, to.stageType),
        })
        .eq('organization_id', organizationId).eq('id', row.id).is('outcome', null);
    q = base === null ? q.is('stage_id', null) : q.eq('stage_id', base);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`moveStage: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', fields);

    const advance = from === null || to.position > from.position;
    const short = app.match_total !== null && app.match_met !== null && app.match_met < app.match_total;
    const byName = await memberName(organizationId, actor.userId);
    await writeLine(organizationId, row.id, {
        by: actor.userId, kind: 'stage', internal: true,
        action: advance && short ? RECRUITMENT_LINE.stagePastShortfall : RECRUITMENT_LINE.stage,
        message: advance && short
            ? `Moved to ${to.name} by ${byName}, short of the opening's bar: meets ${app.match_met} of ${app.match_total}.`
            : `Moved to ${to.name} by ${byName}.`,
    });
    if (isId(row.linked_user_id)) {
        const isClient = await isClientMember(organizationId, row.linked_user_id);
        await tellMember(organizationId, row.linked_user_id, APPLICANT_NOTICE_WORDS.moved, notifyLinkFor(isClient), row.id);
    }
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, stageId: to.id };
}

/** Whether the member is on the Client role (for the notice's link only; an unreadable answer reads as a member). */
async function isClientMember(organizationId: string, userId: number): Promise<boolean> {
    try {
        const [roles, { data }] = await Promise.all([
            getSystemRoles(organizationId),
            supabase.from('users').select('role_id').eq('organization_id', organizationId).eq('id', userId).maybeSingle(),
        ]);
        return isId(roles.client?.id) && (data as { role_id?: number | null } | null)?.role_id === roles.client?.id;
    } catch {
        return false;
    }
}

export interface DeclineInput { caseId?: unknown; reason?: unknown; shown?: unknown; baseStageId?: unknown }

/**
 * hr:decline_application: a reason (required, staff-only), the line the applicant may be shown (optional, once), and
 * the cooldown date from the org's setting (none for 0 days: "whenever"). From any open stage, or on hold.
 */
export async function declineApplication(organizationId: string, actor: CaseActor, input: DeclineInput): Promise<{ caseId: string; reapplyAfter: string | null }> {
    const { row, app, fields } = await authorizeApplication('declineApplication', organizationId, input.caseId, actor);
    if (row.outcome !== null && row.outcome !== 'on_hold') throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', fields);
    assertBase(app, baseStageOf(input.baseStageId, fields), fields);
    const reason = trimmed(input.reason);
    if (reason.length < 1 || reason.length > OUTCOME_REASON_MAX) throw deny(RECRUITMENT_WORDS.reasonRequired, 400, 'CASE_INVALID', fields);
    if (input.shown !== undefined && input.shown !== null && typeof input.shown !== 'string') throw deny(RECRUITMENT_WORDS.shownTooLong, 400, 'CASE_INVALID', fields);
    const shown = trimmed(input.shown);
    if (shown.length > OUTCOME_SHOWN_MAX) throw deny(RECRUITMENT_WORDS.shownTooLong, 400, 'CASE_INVALID', fields);
    const settings = await readRecruitmentSettings(organizationId);
    const nowMs = Date.now();
    const reapplyAfter = settings.cooldownDays > 0 ? new Date(nowMs + settings.cooldownDays * DAY_MS).toISOString() : null;

    let q = supabase.from('hr_applications').update({
        outcome: 'declined', outcome_reason: reason, outcome_shown: shown.length > 0 ? shown : null, decided_by: actor.userId,
        decided_at: new Date(nowMs).toISOString(), reapply_after: reapplyAfter, updated_at: new Date(nowMs).toISOString(),
        status: applicationFileStatus('declined', null),
    }).eq('organization_id', organizationId).eq('id', row.id);
    q = row.outcome === null ? q.is('outcome', null) : q.eq('outcome', row.outcome);
    q = app.stage_id === null ? q.is('stage_id', null) : q.eq('stage_id', app.stage_id);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`declineApplication: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', fields);

    await writeLine(organizationId, row.id, {
        by: actor.userId, action: RECRUITMENT_LINE.declined, kind: 'decision', internal: true,
        message: `Declined by ${await memberName(organizationId, actor.userId)}. Reason: ${reason}`,
    });
    await resolveApplicationOwedWork(organizationId, row.id, actor.userId);
    if (isId(row.linked_user_id)) {
        const isClient = await isClientMember(organizationId, row.linked_user_id);
        await tellMember(organizationId, row.linked_user_id, APPLICANT_NOTICE_WORDS.declined, notifyLinkFor(isClient), row.id);
    }
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id, reapplyAfter };
}

export interface HoldInput { caseId?: unknown; reason?: unknown }

/** hr:hold: an open application waits; an optional reason (staff-only). */
export async function holdApplication(organizationId: string, actor: CaseActor, input: HoldInput): Promise<{ caseId: string }> {
    const { row, fields } = await authorizeApplication('holdApplication', organizationId, input.caseId, actor);
    if (row.outcome === 'on_hold') throw deny(RECRUITMENT_WORDS.onHold, 409, 'APPLICATION_ON_HOLD', fields);
    if (row.outcome !== null) throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', fields);
    const reason = trimmed(input.reason);
    if (reason.length > OUTCOME_REASON_MAX) throw deny(RECRUITMENT_WORDS.reasonRequired, 400, 'CASE_INVALID', fields);
    const { data, error } = await supabase.from('hr_applications')
        .update({ outcome: 'on_hold', outcome_reason: reason.length > 0 ? reason : null, updated_at: nowIso(), status: applicationFileStatus('on_hold', null) })
        .eq('organization_id', organizationId).eq('id', row.id).is('outcome', null).select('id');
    if (error) throw new Error(`holdApplication: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', fields);
    const byName = await memberName(organizationId, actor.userId);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: RECRUITMENT_LINE.held, kind: 'stage', internal: true,
        message: reason.length > 0 ? `Put on hold by ${byName}. Reason: ${reason}` : `Put on hold by ${byName}.`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

/** hr:resume: an application on hold goes back to its stage (the application file's word with it: the stage's). */
export async function resumeApplication(organizationId: string, actor: CaseActor, input: { caseId?: unknown }): Promise<{ caseId: string }> {
    const { row, app, fields } = await authorizeApplication('resumeApplication', organizationId, input.caseId, actor);
    if (row.outcome !== 'on_hold') throw deny(RECRUITMENT_WORDS.notOnHold, 409, 'APPLICATION_NOT_HELD', fields);
    const at = app.stage_id === null ? null : (await readStages(organizationId)).find((s) => s.id === app.stage_id) ?? null;
    // On the stage the word was read from (a pipeline change meanwhile answers "changed", never a word for a stage gone).
    let q = supabase.from('hr_applications')
        .update({ outcome: null, outcome_reason: null, updated_at: nowIso(), status: applicationFileStatus(null, at?.stageType ?? null) })
        .eq('organization_id', organizationId).eq('id', row.id).eq('outcome', 'on_hold');
    q = app.stage_id === null ? q.is('stage_id', null) : q.eq('stage_id', app.stage_id);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`resumeApplication: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', fields);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: RECRUITMENT_LINE.resumed, kind: 'stage', internal: true,
        message: `Resumed by ${await memberName(organizationId, actor.userId)}.`,
    });
    caseChanged(organizationId, row.id, row.sensitivity);
    return { caseId: row.id };
}

export interface AcceptInput {
    caseId?: unknown;
    vacatePositionId?: unknown;
    baseStageId?: unknown;
    /** A joining member's placement, each optional, each behind its own permission. */
    unitId?: unknown;
    rankId?: unknown;
    clearanceLevelId?: unknown;
}

/** The position an internal move left, and the question the screen asks about it; never published by the server. */
export interface BackfillPrompt { positionId: number; positionName: string | null; advertise: string | null }
export interface AcceptResult {
    caseId: string;
    /** A Client made a member. */
    promoted: boolean;
    /** A departed member accepted again: the hire cleared the departure stamp (`rejoin`). */
    rejoined: boolean;
    /**
     * The onboarding track the accept opened, STARTED, or null: an internal move, no account yet, or a track that could not
     * be opened (then `notApplied` holds `track`).
     */
    trackId: string | null;
    /** When the probation the accept started ends (ISO: the org's probation length from the accept), or null with no track. */
    probationEndsAt: string | null;
    /** The sponsor named on the application, carried onto the track, or null. */
    sponsorUserId: number | null;
    /** Why a named sponsor was not carried (lib/hireFollowUps.ts SPONSOR_NOT_CARRIED_WORDS), or null: carried, or none named. */
    sponsorNotCarried: SponsorNotCarried | null;
    /** The placement asked for that was set, in order. */
    placed: AcceptPlacementPart[];
    /**
     * The placement asked for that wrote nothing because it was already so (the clearance they already read at): neither
     * placed nor missed, no audit line filed (lib/hireFollowUps.ts acceptUnchangedWords).
     */
    unchanged: AcceptPlacementPart[];
    /** The parts carried out after the decision that did not land, in order (lib/hireFollowUps.ts ACCEPT_FOLLOW_UP_WORDS). */
    notApplied: AcceptFollowUp[];
    backfill: BackfillPrompt | null;
}

const MEMBER_CAP_EXCEEDED = 'MEMBER_CAP_EXCEEDED';

/**
 * The permission each placement part needs ON TOP of hr:recruiter: the ones the console's own writers are gated on
 * (`admin:update_user` for the unit and the rank, `admin:update_user_clearance` for the clearance; api/services.ts). Shared
 * with the Decide facts' clearance ceiling and the screens (lib/hireFollowUps.ts).
 */
export const PLACEMENT_PERMISSIONS = ACCEPT_PLACEMENT_PERMISSIONS;
/** The reason a rank set at the accept carries on the record (066: a move from one rank to another says why). */
export const ACCEPT_RANK_REASON = 'Set when their application was accepted.';
/** The largest id the units, ranks and clearance levels hold (integer columns): past it, no id of theirs. */
const INT4_MAX = 2_147_483_647;

/** The placement judged: the unit, the rank and the clearance LEVEL (the payload's clearance level id). */
interface Placement { unitId: number | null; rankId: number | null; levelId: number | null }
const NO_PLACEMENT: Placement = Object.freeze({ unitId: null, rankId: null, levelId: null });
const anyPlacement = (p: Placement) => p.unitId !== null || p.rankId !== null || p.levelId !== null;

/** A unit or rank the accept would place them in is this org's: the ONE 404 otherwise (as updateUser's own assert). Strict. */
async function assertPlacementInOrg(organizationId: string, table: 'units' | 'ranks', id: number, actor: CaseActor, caseId: string): Promise<void> {
    const { data, error } = await supabase.from(table).select('id').eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw new Error(`acceptApplication: ${error.code ?? 'placement read failed'}`);
    if (!data) throw recordGoneDenial(organizationId, { fn: 'acceptApplication', userId: actor.userId, caseId, table, targetId: id });
}

/**
 * The placement asked for, judged WHOLE before the decision is written: every id a real id (else 400 in words); none on an
 * internal move (it keeps theirs: 400) or for an applicant with no account (409); each part's own permission on top of
 * hr:recruiter, read from the RESOLVED set (a miss: 403 in words, a SecurityDenial); each id in the org (the ONE 404); a
 * clearance no higher than the accepter's own as it reads (updateUserClearance's clamp, the system Admin by role id
 * excepted). Limiting markers stay on the member record.
 */
async function judgePlacement(
    organizationId: string, actor: CaseActor, input: AcceptInput, ctx: { internal: boolean; memberId: number | null; caseId: string }, fields: Fields,
): Promise<Placement> {
    const idOf = (v: unknown): number | null | 'bad' => (v === undefined || v === null ? null : isId(v) && v <= INT4_MAX ? v : 'bad');
    const unitId = idOf(input.unitId);
    const rankId = idOf(input.rankId);
    const levelId = idOf(input.clearanceLevelId);
    if (unitId === 'bad' || rankId === 'bad' || levelId === 'bad') throw deny(RECRUITMENT_WORDS.placementShape, 400, 'CASE_INVALID', fields);
    const placement: Placement = { unitId, rankId, levelId };
    if (!anyPlacement(placement)) return NO_PLACEMENT;
    if (ctx.internal) throw deny(RECRUITMENT_WORDS.placementInternal, 400, 'PLACEMENT_INTERNAL', fields);
    if (ctx.memberId === null) throw deny(RECRUITMENT_WORDS.placementNoAccount, 409, 'PLACEMENT_NO_ACCOUNT', fields);
    if ((unitId !== null || rankId !== null) && !permissionSatisfied(actor.permissions, PLACEMENT_PERMISSIONS.unitRank)) {
        throw deny(RECRUITMENT_WORDS.placementUnitRank, 403, 'PLACEMENT_PERMISSION', fields);
    }
    if (levelId !== null && !permissionSatisfied(actor.permissions, PLACEMENT_PERMISSIONS.clearance)) {
        throw deny(RECRUITMENT_WORDS.placementClearance, 403, 'PLACEMENT_PERMISSION', fields);
    }
    if (unitId !== null) await assertPlacementInOrg(organizationId, 'units', unitId, actor, ctx.caseId);
    if (rankId !== null) await assertPlacementInOrg(organizationId, 'ranks', rankId, actor, ctx.caseId);
    if (levelId !== null) await assertCanGrantClearanceLevel(actor.userId, levelId, organizationId, 'acceptApplication');
    return placement;
}

/**
 * The placement judged above, written after the decision through the console's own writers, so nothing here writes a
 * member's unit, rank or clearance itself: `updateUser` (the in-org asserts again, the record's lines, the Discord push, the
 * comms cut on a unit move) and `updateUserClearance` (the clamp again, the decided vetting case a grant files, the
 * clearance history, the cut; the member's limiting markers kept as they are). Each part that landed files the console's
 * audit line as the console's own save does; one that did not is answered in `notApplied`, never thrown (the decision stands).
 * A clearance they already read at writes nothing (updateUserClearance answers 'none'): it is answered in `unchanged`, never
 * as placed, and files no audit line.
 */
async function applyPlacement(
    organizationId: string, actor: CaseActor, memberId: number, placement: Placement, caseId: string,
): Promise<{ placed: AcceptPlacementPart[]; missed: AcceptFollowUp[]; unchanged: AcceptPlacementPart[] }> {
    const placed: AcceptPlacementPart[] = [];
    const missed: AcceptFollowUp[] = [];
    const unchanged: AcceptPlacementPart[] = [];
    const signer = { kind: 'member' as const, userId: actor.userId };
    const unitRank: Array<'unit' | 'rank'> = [];
    if (placement.unitId !== null) unitRank.push('unit');
    if (placement.rankId !== null) unitRank.push('rank');
    if (unitRank.length > 0) {
        try {
            await updateUser(memberId, {
                ...(placement.unitId !== null ? { unitId: placement.unitId } : {}),
                ...(placement.rankId !== null ? { rankId: placement.rankId, rankReason: ACCEPT_RANK_REASON } : {}),
            }, organizationId, { id: actor.userId, permissions: [...actor.permissions] });
            placed.push(...unitRank);
            await fileAuditLine({ organizationId, actor: signer, action: 'people.member.updated', target: { kind: 'member', id: memberId } });
        } catch (err) {
            missed.push(...unitRank);
            log.warn('accept: the unit or rank was not set', { organizationId, caseId, err });
        }
    }
    if (placement.levelId !== null) {
        try {
            const wrote = await updateUserClearance(memberId, actor.userId, placement.levelId, [], organizationId, '', { markers: 'keep' });
            if (wrote === 'none') {
                unchanged.push('clearance');
            } else {
                placed.push('clearance');
                await fileAuditLine({ organizationId, actor: signer, action: 'people.member.clearance_changed', target: { kind: 'member', id: memberId } });
            }
        } catch (err) {
            missed.push('clearance');
            log.warn('accept: the clearance was not set', { organizationId, caseId, err });
        }
    }
    return { placed, missed, unchanged };
}

/** What the accept starts on a joining member's new track. */
export interface AcceptedTrackStart {
    /** The accepter: started_by, and sponsor_set_by when a sponsor is carried. */
    startedBy: number;
    /** The probation's end: the org's probation length from the accept. */
    endsAt: string;
    /** The sponsor carried (lib/db/acceptCarry.ts sponsorCarryOf), or null. */
    sponsorUserId: number | null;
}

/**
 * A joining member's onboarding track. Shared by the accept and the mounted v15 board's Hired (lib/db/hr.ts). The v16 accept
 * passes `start`: the track opens STARTED at the accept (`started_at` the decision's time, `started_by` the accepter,
 * `ends_at` the org's probation length on) with the carried sponsor in the same insert; the v15 board's opens "accepted, not
 * started" (a human starts it with hr:start_onboarding). After the decision (028's one-open and one-per-case indexes refuse
 * a second; logged), never throws; the track id, or null when it was not opened.
 */
export async function openAcceptedTrack(organizationId: string, memberId: number, caseId: string, acceptedAt: string, start?: AcceptedTrackStart): Promise<string | null> {
    const row: Record<string, unknown> = { organization_id: organizationId, user_id: memberId, case_id: caseId, accepted_at: acceptedAt };
    if (start) {
        row.started_at = acceptedAt;
        row.started_by = start.startedBy;
        row.ends_at = start.endsAt;
        if (start.sponsorUserId !== null) {
            row.sponsor_user_id = start.sponsorUserId;
            row.sponsor_set_by = start.startedBy;
            row.sponsor_set_at = acceptedAt;
        }
    }
    const { data: t, error: te } = await supabase.from('hr_onboarding_tracks').insert(row).select('id').maybeSingle();
    if (te) {
        log.warn('accept: the onboarding track was not opened', { organizationId, caseId, code: te.code });
        return null;
    }
    const trackId = (t as { id?: string } | null)?.id ?? null;
    if (trackId) void broadcastToOrg(organizationId, 'hr_update', { kind: 'onboarding' });
    return trackId;
}

/**
 * hr:accept_application (the hire). Refused before anything is written: a case the accepter cannot act on in full, a decided
 * or held application, a moved base stage, a vacated position the member does not hold, the promote's rule (the hirer's ROLE
 * holds the hire permission), the member cap when the hire makes a Client a member (said with its numbers, and held at this
 * decision: a promote refused by a cap reached meanwhile puts the decision back), and the placement asked for
 * (judgePlacement: shape, kind, each part's permission, each id in the org, the clearance clamp). For a joining member the
 * org's probation length and the named sponsor's carry (lib/db/acceptCarry.ts) are read before too. Then: the decision
 * (compare-and-set on no outcome), the promote, for an internal move the posting and the position left; for a joining member
 * the onboarding track opened STARTED with the named sponsor carried when eligible (member and sponsor told, as
 * hr:assign_sponsor tells them), then the placement through the console's writers; the owed work answered, the applicant
 * told. Every part after the decision that did not land is answered in `notApplied`, never claimed. The backfill is ASKED,
 * never published.
 */
export async function acceptApplication(organizationId: string, actor: CaseActor, input: AcceptInput): Promise<AcceptResult> {
    const { row, app, fields } = await authorizeApplication('acceptApplication', organizationId, input.caseId, actor);
    if (row.outcome === 'on_hold') throw deny(RECRUITMENT_WORDS.onHold, 409, 'APPLICATION_ON_HOLD', fields);
    if (row.outcome !== null) throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', fields);
    assertBase(app, baseStageOf(input.baseStageId, fields), fields);
    const memberId = isId(row.linked_user_id) ? row.linked_user_id : null;
    const internal = app.internal === true;
    const placement = await judgePlacement(organizationId, actor, input, { internal, memberId, caseId: row.id }, fields);

    // An internal move: the opening's position, and the one they leave (asserted held now).
    let positionId: number | null = null;
    let vacate: { positionId: number; positionName: string | null; advertise: string | null } | null = null;
    if (app.internal && app.vacancy_id) {
        const { data: v, error: ve } = await supabase.from('hr_job_postings').select('position_id')
            .eq('organization_id', organizationId).eq('id', app.vacancy_id).maybeSingle();
        if (ve) throw new Error(`acceptApplication: ${ve.code ?? 'vacancy read failed'}`);
        positionId = isId((v as { position_id?: unknown } | null)?.position_id) ? (v as { position_id: number }).position_id : null;
    }
    if (input.vacatePositionId !== undefined && input.vacatePositionId !== null) {
        if (!app.internal || memberId === null) throw deny(CASE_WORDS.badInput, 400, 'CASE_INVALID', fields);
        const pid = input.vacatePositionId;
        if (!isId(pid)) throw deny(CASE_WORDS.badInput, 400, 'CASE_INVALID', fields);
        if (pid === positionId) throw deny(RECRUITMENT_WORDS.sameAsVacancy, 409, 'VACATE_SAME', fields);
        const [{ count, error: he }, { data: p, error: pe }] = await Promise.all([
            supabase.from('user_hr_position_history').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('user_id', memberId).eq('position_id', pid).is('ended_at', null),
            supabase.from('personnel_positions').select('id, name, advertise').eq('organization_id', organizationId).eq('id', pid).maybeSingle(),
        ]);
        if (he || pe || typeof count !== 'number') throw new Error(`acceptApplication: ${(he ?? pe)?.code ?? 'holding unreadable'}`);
        // A client-supplied position id is this org's, or one answer (the read above is org-scoped).
        if (!p) throw new SecurityDenial('That position is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, caseId: row.id } });
        if (count === 0) throw deny(RECRUITMENT_WORDS.notHolding, 409, 'NOT_HOLDING', fields);
        const pr = p as { name?: string | null; advertise?: string | null } | null;
        vacate = { positionId: pid, positionName: pr?.name ?? null, advertise: pr?.advertise ?? null };
    }

    // The promote's one decision, then the cap it would spend, before anything is written. An internal card of someone
    // who has since left or moved to the Client role is refused there (INTERNAL_NOT_MEMBER): it moves nobody.
    const promote = await decideHirePromote(organizationId, row.id, memberId, actor.userId, { internal });
    // A member already here (not a Client, so no promote) is put on probation only by an accepter above them, as
    // hr:open_track judges it (lib/db/hrOnboarding.ts), refused before anything is written.
    if (promote === null && !internal && memberId !== null) {
        const { assertBelowActor } = await import('./hrOnboarding.js');
        await assertBelowActor(organizationId, actor, memberId, fields);
    }
    if (promote) {
        let cap: Awaited<ReturnType<typeof canAddMember>>;
        try {
            cap = await canAddMember(organizationId);
        } catch (err) {
            log.warn('accept: the member cap could not be read', { organizationId, err });
            throw deny(RECRUITMENT_WORDS.unreadable, 503, 'HIRE_CAP_UNREADABLE', fields);
        }
        if (!cap.allowed) {
            throw deny(RECRUITMENT_WORDS.atCap(cap.currentCount, cap.limit ?? cap.currentCount), 409, 'HIRE_AT_CAP', fields,
                { currentCount: cap.currentCount, limit: cap.limit, reason: cap.reason ?? null });
        }
    }
    // A joining member's track: the org's probation length and the named sponsor's carry, read before the decision (strict:
    // a failed read refuses with nothing written), so the answer says what the track holds and never a length guessed.
    const joining = !internal && memberId !== null;
    const probationDays = joining ? await probationDaysOf(organizationId) : 0;
    const sponsor: SponsorCarry | null = internal ? null
        : await sponsorCarryOf(organizationId, { sponsorUserId: app.sponsor_user_id, sponsorship: app.sponsorship }, memberId);

    const decidedAt = nowIso();
    let q = supabase.from('hr_applications')
        .update({ outcome: 'accepted', decided_by: actor.userId, decided_at: decidedAt, updated_at: decidedAt, status: applicationFileStatus('accepted', null) })
        .eq('organization_id', organizationId).eq('id', row.id).is('outcome', null);
    q = app.stage_id === null ? q.is('stage_id', null) : q.eq('stage_id', app.stage_id);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`acceptApplication: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', fields);

    let promoted = false;
    if (promote) {
        try {
            promoted = (await carryOutHirePromote(organizationId, promote, actor.userId)) === 'promoted';
        } catch (err) {
            // Held at the decision: without the promote the decision does not stand.
            const { error: undoError } = await supabase.from('hr_applications')
                .update({ outcome: null, decided_by: null, decided_at: null, updated_at: nowIso(), status: app.status })
                .eq('organization_id', organizationId).eq('id', row.id).eq('outcome', 'accepted').eq('decided_at', decidedAt);
            if (undoError) log.error('accept: the decision could not be put back after a failed promote', { organizationId, caseId: row.id, code: undoError.code });
            const message = err instanceof Error ? err.message : '';
            if (message.startsWith(MEMBER_CAP_EXCEEDED)) {
                let numbers: { currentCount?: number; limit?: number | null } = {};
                try { numbers = JSON.parse(message.slice(message.indexOf('{'))); } catch { /* the words without numbers */ }
                const count = typeof numbers.currentCount === 'number' ? numbers.currentCount : 0;
                throw deny(RECRUITMENT_WORDS.atCap(count, typeof numbers.limit === 'number' ? numbers.limit : count), 409, 'HIRE_AT_CAP', fields,
                    { currentCount: numbers.currentCount ?? null, limit: numbers.limit ?? null });
            }
            throw err;
        }
    }

    const byName = await memberName(organizationId, actor.userId);
    await writeLine(organizationId, row.id, {
        by: actor.userId, action: RECRUITMENT_LINE.accepted, kind: 'decision', internal: true, message: `Accepted by ${byName}.`,
    });

    const notApplied: AcceptFollowUp[] = [];
    // A rejoin whose stamp moved meanwhile ('moved'): the decision stands, but they were not made a member.
    if (promote && !promoted) notApplied.push('member');

    // The posting and the position left; each after the decision, logged, and answered when it did not land.
    if (internal && memberId !== null) {
        try {
            if (positionId !== null) {
                const taken = await takeUpPosition(organizationId, memberId, positionId, { actorUserId: actor.userId, reason: 'Accepted.' });
                if (taken.opened) {
                    await recordChange({ organizationId, userId: memberId, kind: 'position', fromLabel: null, toLabel: taken.label, fromId: null, toId: positionId, actorUserId: actor.userId, source: 'hr_hire' });
                }
            }
            if (vacate) {
                await closeHoldingsOf(organizationId, vacate.positionId, [memberId], 'moved');
                await recordChange({ organizationId, userId: memberId, kind: 'position', fromLabel: vacate.positionName, toLabel: null, fromId: vacate.positionId, toId: null, actorUserId: actor.userId, source: 'hr_hire' });
            }
        } catch (err) {
            notApplied.push('position');
            log.warn('accept: the posting could not be written', { organizationId, caseId: row.id, err });
        }
        void broadcastToOrg(organizationId, 'user_update', { userId: memberId });
    }

    // A joining member: the track opens STARTED with the carried sponsor, then the placement. A member not made (the
    // 'moved' rejoin) gets neither, said in `notApplied`.
    let trackId: string | null = null;
    let probationEndsAt: string | null = null;
    let sponsorUserId: number | null = null;
    let sponsorNotCarried: SponsorNotCarried | null = sponsor && !sponsor.carried ? sponsor.notCarried : null;
    let placed: AcceptPlacementPart[] = [];
    let unchanged: AcceptPlacementPart[] = [];
    if (joining && memberId !== null) {
        const asked: AcceptFollowUp[] = [
            ...(placement.unitId !== null ? ['unit' as const] : []), ...(placement.rankId !== null ? ['rank' as const] : []),
            ...(placement.levelId !== null ? ['clearance' as const] : []),
        ];
        if (promote && !promoted) {
            notApplied.push('track', ...asked);
            if (sponsor?.carried) sponsorNotCarried = 'no_track';
        } else {
            const endsAt = new Date(Date.parse(decidedAt) + probationDays * DAY_MS).toISOString();
            const carried = sponsor?.carried === true ? sponsor.sponsorUserId : null;
            trackId = await openAcceptedTrack(organizationId, memberId, row.id, decidedAt, { startedBy: actor.userId, endsAt, sponsorUserId: carried });
            if (trackId === null) {
                notApplied.push('track');
                if (carried !== null) sponsorNotCarried = 'no_track';
            } else {
                probationEndsAt = endsAt;
                if (carried !== null) {
                    sponsorUserId = carried;
                    const { tellSponsorAssigned } = await import('./hrOnboarding.js');
                    await tellSponsorAssigned(organizationId, trackId, memberId, carried);
                }
            }
            if (anyPlacement(placement)) {
                const done = await applyPlacement(organizationId, actor, memberId, placement, row.id);
                placed = done.placed;
                unchanged = done.unchanged;
                notApplied.push(...done.missed);
            }
        }
    }

    await resolveApplicationOwedWork(organizationId, row.id, actor.userId);
    if (memberId !== null) await tellMember(organizationId, memberId, APPLICANT_NOTICE_WORDS.accepted, 'me', row.id);
    caseChanged(organizationId, row.id, row.sensitivity);
    return {
        caseId: row.id, promoted, rejoined: promoted && typeof promote?.departedAt === 'string', trackId, probationEndsAt,
        sponsorUserId, sponsorNotCarried, placed, unchanged, notApplied, backfill: vacate,
    };
}

// ── The applicant's own: withdraw, and what they read ───────────────────────────

/**
 * hr:withdraw_request (any session; a Client too): the applicant withdraws their own application at any stage, open or on
 * hold; their own transfer goes to the transfer's withdraw; their own clearance request (origin self) while it is still
 * open (withdrawClearanceRequest). Anything that is not theirs is ONE 404 (as if no case existed); a ban appeal is
 * withdrawn from its own page.
 */
export async function withdrawRequest(organizationId: string, actor: CaseActor, input: { caseId?: unknown }): Promise<{ caseId: string }> {
    assertActor('withdrawRequest', organizationId, actor);
    const fields: Fields = { fn: 'withdrawRequest', organizationId, userId: actor.userId };
    const notFound = () => deny(CASE_WORDS.notFound, 404, 'CASE_NOT_FOUND', fields);
    if (typeof input.caseId !== 'string' || !isCaseId(input.caseId)) throw notFound();
    const { data, error } = await supabase.from('hr_applications')
        .select('id, kind, sensitivity, outcome, linked_user_id, subject_user_id, origin')
        .eq('organization_id', organizationId).eq('id', input.caseId).maybeSingle();
    if (error) throw new Error(`withdrawRequest: ${error.code ?? 'read failed'}`);
    const c = data as { id: string; kind: string; sensitivity: string; outcome: string | null; linked_user_id: number | null; subject_user_id: number | null; origin: string | null } | null;
    if (!c) throw notFound();
    if (c.kind === 'transfer') {
        if (c.subject_user_id !== actor.userId && c.linked_user_id !== actor.userId) throw notFound();
        const { withdrawTransfer } = await import('./transfers.js');
        await withdrawTransfer(organizationId, actor, c.id);
        return { caseId: c.id };
    }
    if (c.kind === 'vetting' && c.origin === 'self' && c.subject_user_id === actor.userId) return withdrawClearanceRequest(organizationId, actor, c, fields);
    if (c.kind !== 'application') {
        if (c.subject_user_id === actor.userId && c.origin === 'self') throw deny(RECRUITMENT_WORDS.withdrawElsewhere, 409, 'WITHDRAW_ELSEWHERE', fields);
        throw notFound();
    }
    if (c.linked_user_id !== actor.userId) throw notFound();
    if (c.outcome !== null && c.outcome !== 'on_hold') throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', { ...fields, caseId: c.id });
    const stamp = nowIso();
    let q = supabase.from('hr_applications')
        .update({ outcome: 'withdrawn', decided_by: actor.userId, decided_at: stamp, updated_at: stamp, status: applicationFileStatus('withdrawn', null) })
        .eq('organization_id', organizationId).eq('id', c.id);
    q = c.outcome === null ? q.is('outcome', null) : q.eq('outcome', c.outcome);
    const { data: done, error: we } = await q.select('id');
    if (we) throw new Error(`withdrawRequest: ${we.code ?? 'write failed'}`);
    if (rowsOf(done).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', { ...fields, caseId: c.id });
    await writeLine(organizationId, c.id, { by: actor.userId, action: RECRUITMENT_LINE.withdrawn, kind: 'decision', internal: false, message: 'Withdrawn by the applicant.' });
    await resolveApplicationOwedWork(organizationId, c.id, actor.userId);
    caseChanged(organizationId, c.id, c.sensitivity);
    return { caseId: c.id };
}

/**
 * A member's own clearance request (origin self), withdrawn while it is still open; no outcome (one with command, or
 * decided, is refused 409 in words). Compare-and-set on the open outcome; one line shown to them on the case; the case's
 * owed work resolved through its resolve path (resolveCaseOwedWork, as a decision or a close resolves it); no decided
 * notice (tellRequesterDecided is for a request someone else decided). Their clearance stays; they may ask again.
 */
async function withdrawClearanceRequest(
    organizationId: string, actor: CaseActor, c: { id: string; sensitivity: string; outcome: string | null }, fields: Fields,
): Promise<{ caseId: string }> {
    if (c.outcome === 'referred_command') throw deny(RECRUITMENT_WORDS.withdrawWithCommand, 409, 'CASE_WITH_COMMAND', { ...fields, caseId: c.id });
    if (c.outcome !== null) throw deny(CASE_WORDS.decided, 409, 'CASE_DECIDED', { ...fields, caseId: c.id });
    const stamp = nowIso();
    const { data: done, error } = await supabase.from('hr_applications')
        .update({ outcome: 'withdrawn', decided_by: actor.userId, decided_at: stamp, updated_at: stamp })
        .eq('organization_id', organizationId).eq('id', c.id).eq('kind', 'vetting').is('outcome', null)
        .select('id');
    if (error) throw new Error(`withdrawRequest: ${error.code ?? 'write failed'}`);
    if (rowsOf(done).length === 0) throw deny(CASE_WORDS.changed, 409, 'CASE_CHANGED', { ...fields, caseId: c.id });
    await writeLine(organizationId, c.id, { by: actor.userId, action: RECRUITMENT_LINE.withdrawn, kind: 'decision', internal: false, message: 'Withdrawn by the member.' });
    await resolveCaseOwedWork(organizationId, c.id, { by: 'user', userId: actor.userId });
    caseChanged(organizationId, c.id, c.sensitivity);
    return { caseId: c.id };
}

/** What the applicant reads of their newest application: four things, and the v15 card's three fields. */
export interface MyApplication {
    id: string;
    /** The v15 membership card's word: the stage's own name, or the outcome's. */
    status: string;
    createdAt: string;
    /** 1. Their stage, in the org's own name for it (null when it has none). */
    stage: string | null;
    /** 2. Who holds it (the owner's name), or null while nobody does. */
    holder: string | null;
    /** 3. Their place in the stage's queue: a real number, or null when there is none to give (decided, held, unreadable). */
    queuePlace: number | null;
    /** 4. If declined: the line the decider wrote for them (null when none was written), and the date they may apply again. */
    declinedLine: string | null;
    reapplyAfter: string | null;
    /** The org's stage names in order, for the card's rail. Names only: never a count, a due or a holder. */
    stages: string[];
    /**
     * An open application to join while the org is at its member cap waits on capacity. False for an internal move (it
     * takes no seat) and for a decided one; null when the cap could not be read (the card says nothing).
     */
    waitingOnCapacity: boolean | null;
}

const OUTCOME_WORDS: Readonly<Record<string, string>> = Object.freeze({
    accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn', on_hold: 'On hold', closed: 'Closed',
});

/**
 * hr:my_application (self only; the dispatcher forces the user). Never the notes, the reason meant for staff, the log,
 * the tier, the sponsor, the score or another applicant: the queue place is a count in SQL, and only a number. Null when
 * they have never applied.
 */
export async function readMyApplication(organizationId: string, userId: number): Promise<MyApplication | null> {
    if (!organizationId) throw new Error('readMyApplication: organizationId is required');
    if (!isId(userId)) throw new Error('readMyApplication: the applicant is required');
    const { data, error } = await supabase.from('hr_applications')
        .select('id, stage_id, outcome, outcome_shown, reapply_after, assigned_recruiter_id, stage_entered_at, created_at, internal')
        .eq('organization_id', organizationId).eq('kind', 'application').eq('linked_user_id', userId)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1);
    if (error) throw new Error(`readMyApplication: ${error.code ?? 'read failed'}`);
    const r = rowsOf<{ id: string; stage_id: string | null; outcome: string | null; outcome_shown: string | null; reapply_after: string | null; assigned_recruiter_id: number | null; stage_entered_at: string | null; created_at: string; internal: boolean | null }>(data)[0];
    if (!r) return null;

    const stages = await readStages(organizationId);
    const stage = stages.find((s) => s.id === r.stage_id)?.name ?? null;
    let holder: string | null = null;
    if (isId(r.assigned_recruiter_id)) holder = await memberName(organizationId, r.assigned_recruiter_id);

    let queuePlace: number | null = null;
    if (r.outcome === null && r.stage_id !== null && typeof r.stage_entered_at === 'string') {
        const { count, error: ce } = await supabase.from('hr_applications').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('kind', 'application').eq('stage_id', r.stage_id).is('outcome', null)
            .lt('stage_entered_at', r.stage_entered_at);
        if (!ce && typeof count === 'number') queuePlace = count + 1;
        else log.warn('readMyApplication: the queue could not be counted', { organizationId, code: ce?.code });
    }
    // A join waits while the org cannot add a member; only the answer travels, never the count or the limit.
    let waitingOnCapacity: boolean | null = false;
    if (r.outcome === null && r.internal !== true) {
        try {
            waitingOnCapacity = !(await canAddMember(organizationId)).allowed;
        } catch (err) {
            log.warn('readMyApplication: the member cap could not be read', { organizationId, err });
            waitingOnCapacity = null;
        }
    }
    const declined = r.outcome === 'declined';
    return {
        id: r.id,
        status: r.outcome !== null ? (OUTCOME_WORDS[r.outcome] ?? 'Closed') : (stage ?? 'Applied'),
        createdAt: r.created_at,
        stage,
        holder,
        queuePlace,
        declinedLine: declined ? r.outcome_shown : null,
        reapplyAfter: declined ? r.reapply_after : null,
        stages: stages.map((s) => s.name),
        waitingOnCapacity,
    };
}

// ── The pipeline (hr_set_pipeline's one caller) ─────────────────────────────────

export interface SetPipelineInput {
    /** The stages in order: `{ id?, name, stageType, dueDays? }`; or a preset's name instead. */
    stages?: unknown;
    preset?: unknown;
    /** The pipeline_version the editor read (people_ops_setup): the compare-and-set. */
    baseVersion?: unknown;
}

const PRESET_NAMES = Object.keys(PIPELINE_PRESETS) as PipelinePreset[];

function draftsOf(raw: unknown, fields: Fields): PipelineStageDraft[] {
    if (!Array.isArray(raw) || raw.length > 10) throw deny(RECRUITMENT_WORDS.pipeline.stage_count, 400, 'PIPELINE_INVALID', fields);
    return raw.map((s) => {
        const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
        if (o.id !== undefined && o.id !== null && (typeof o.id !== 'string' || !isCaseId(o.id))) throw deny(RECRUITMENT_WORDS.pipeline.stage_id, 400, 'PIPELINE_INVALID', fields);
        return {
            id: typeof o.id === 'string' ? o.id : null,
            name: typeof o.name === 'string' ? o.name : '',
            stageType: o.stageType as PipelineStageDraft['stageType'],
            dueDays: o.dueDays === undefined || o.dueDays === null ? null : o.dueDays as number,
        };
    });
}

/**
 * hr:set_pipeline (hr:admin): the org's stages, all or nothing, through hr_set_pipeline. The first stage (REVIEW) and the
 * last (DECISION) are locked: they keep their places and may be renamed, never removed or replaced. A preset keeps them
 * too, renamed to the preset's words. A stage holding open applications may be renamed or retyped, not removed
 * (STAGE_IN_USE); a moved base is refused (STALE_PIPELINE). Every refusal is in words; nothing is written on one.
 */
export async function setPipeline(organizationId: string, actor: CaseActor, input: SetPipelineInput): Promise<{ stages: PipelineStageRow[]; version: number }> {
    const fields = assertCasework('setPipeline', organizationId, actor, PIPELINE_PERMISSION);
    const base = input.baseVersion;
    if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 0) throw deny(RECRUITMENT_WORDS.pipelineVersion, 400, 'PIPELINE_INVALID', fields);
    const current = await readStages(organizationId);
    let drafts: PipelineStageDraft[];
    if (input.preset !== undefined) {
        if (!(PRESET_NAMES as unknown[]).includes(input.preset)) throw deny(CASE_WORDS.badInput, 400, 'PIPELINE_INVALID', fields);
        const preset = PIPELINE_PRESETS[input.preset as PipelinePreset];
        drafts = preset.map((s, i) => ({
            ...s,
            id: current.length > 0 && i === 0 ? current[0].id : current.length > 0 && i === preset.length - 1 ? current[current.length - 1].id : null,
        }));
    } else {
        drafts = draftsOf(input.stages, fields);
    }
    if (current.length > 0) {
        const first = drafts[0]?.id;
        const last = drafts[drafts.length - 1]?.id;
        if (first !== current[0].id || last !== current[current.length - 1].id) throw deny(RECRUITMENT_WORDS.pipelineLocks, 400, 'PIPELINE_LOCKED', fields);
    }
    const problem = pipelineProblem(drafts);
    if (problem) throw deny(RECRUITMENT_WORDS.pipeline[problem], 400, 'PIPELINE_INVALID', { ...fields, problem });

    const { data, error } = await supabase.rpc('hr_set_pipeline', {
        p_org: organizationId,
        p_stages: drafts.map((d) => ({ id: d.id ?? null, name: d.name.trim(), stage_type: d.stageType, due_days: d.dueDays ?? null })),
        p_base_version: base,
    });
    if (error) {
        const message = (error as { message?: string }).message ?? '';
        const detail = (error as { details?: string }).details ?? '';
        if (message === 'stale_list') throw deny(RECRUITMENT_WORDS.pipelineStale, 409, 'STALE_PIPELINE', fields);
        if (message === 'stage_in_use') throw deny(RECRUITMENT_WORDS.stageInUse, 409, 'STAGE_IN_USE', fields);
        if (message === 'invalid_pipeline') {
            const words = (RECRUITMENT_WORDS.pipeline as Record<string, string>)[detail] ?? CASE_WORDS.badInput;
            throw deny(words, 400, 'PIPELINE_INVALID', { ...fields, problem: detail });
        }
        throw new Error(`setPipeline: ${(error as { code?: string }).code ?? 'write failed'}`);
    }
    const stages = rowsOf<Record<string, unknown>>(data).map((r) => ({
        id: String(r.id), name: String(r.name ?? ''), stageType: String(r.stage_type ?? ''), position: Number(r.position),
        dueDays: typeof r.due_days === 'number' ? r.due_days : null,
    }));
    // One audit record, as the settings and the checklist write (lib/db/peopleOpsSetup.ts): the org's pipeline changed.
    securityAudit({
        event: 'hr.pipeline.updated', outcome: 'allowed', organizationId, actorUserId: actor.userId,
        stages: stages.length, preset: input.preset !== undefined ? String(input.preset) : null, version: base + 1,
    });
    void broadcastToOrg(organizationId, 'hr_update', { kind: 'pipeline' });
    return { stages, version: base + 1 };
}
