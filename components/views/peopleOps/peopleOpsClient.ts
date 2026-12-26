import apiService from '../../../services/apiService';
import { answerDataOf } from '../../../services/rpcAnswer';
import { pickListMeta } from '../../../lib/listMeta';
import { CASE_SOURCES, type CaseKind, type CaseSource } from '../../../lib/peopleOps';
import type {
    CaseListRow, CaseRegisterEntry, CaseworkState, PeopleInterviewRow, RecruitmentState,
} from '../../../lib/peopleOpsReads';
import { type InterviewEdit } from '../../../lib/peopleOpsReads';
import type { ListMeta } from '../../../types';
import { landDecideOnly, landPeopleCase, type CaseRead } from './caseFile/caseFileModel';
import { landMyApplications, landOpenings, type MyApplicationsView, type OpeningsRead } from './openings/openingsModel';
import { landOnboarding, landOnboardingTrack, type OnboardingRead } from './onboarding/onboardingModel';
import { DECIDE_UNREADABLE, type CaseDecideFacts } from '../../../lib/hireFollowUps';
import {
    landCaseEntry, landInterview, landInterviewEntry, type InterviewEntry,
} from './needsYouRead';

// The needs-you read and the row landings it shares live in ./needsYouRead.ts; this client re-exports them.
export {
    landCaseEntry, landClearanceGrantFacts, landNeedsYou, landTransferFacts, readNeedsYou, NEEDS_YOU_HOME_SUBSET,
    type InterviewEntry, type NeedsYouBandView, type NeedsYouRead,
} from './needsYouRead';

/**
 * How the People Ops screens talk to the server. Every row is landed through an allowlist here (never a spread), so a field the server did not mean to send is never drawn, and a withheld row carries its
 * place and age only (and, for the one viewer the override would lift, its `recusal`. A read that fails throws: the screen says so and offers Try again. A refused one carries the server's words.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const id = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

export interface CaseworkFilter {
    state: CaseworkState;
    kind: CaseKind | null;
}
export interface CaseworkPage { rows: CaseRegisterEntry[]; meta: ListMeta | null; next: string | null; unsure?: boolean }

/** The register's query (`people_casework`): the state, the kind facet, the page size and the cursor. */
export function caseworkQuery(f: CaseworkFilter, limit: number, after: string | null): string {
    const parts = ['people_casework', `state=${f.state}`, `limit=${limit}`];
    if (f.kind) parts.push(`kind=${f.kind}`);
    if (after) parts.push(`after=${encodeURIComponent(after)}`);
    return parts.join('&');
}

/** `people_casework`, landed. Throws when the answer is not one. */
export function landCaseworkPage(data: unknown): CaseworkPage {
    if (!isObj(data) || !Array.isArray(data.peopleCasework)) throw new Error('people_casework unreadable');
    return {
        rows: data.peopleCasework.map(landCaseEntry).filter((r): r is CaseRegisterEntry => r !== null),
        meta: pickListMeta(data.peopleCaseworkMeta),
        next: str(data.peopleCaseworkNext),
        unsure: data.peopleCaseworkUnsure === true,
    };
}

export async function readCaseworkPage(f: CaseworkFilter, limit: number, after: string | null): Promise<CaseworkPage> {
    return landCaseworkPage(await apiService.getStateSubset(caseworkQuery(f, limit, after)));
}

/** `people_case?id=`: one case as this viewer may read it, the log paged by `before`. Throws on a 404 (its status rides) or an answer that is not one. */
export async function readPeopleCase(caseId: string, before: string | null): Promise<CaseRead> {
    const parts = ['people_case', `id=${encodeURIComponent(caseId)}`];
    if (before) parts.push(`before=${encodeURIComponent(before)}`);
    return landPeopleCase(await apiService.getStateSubset(parts.join('&')));
}

/**
 * The Decide box's facts for an application, alone (`people_case?view=decide`: the case's gates, no log and no access list):
 * what the Recruitment page's Accept dialog says about the org's onboarding, the sponsor and the clearance it may offer.
 * Null when the read carries none; throws when it could not be read, so the dialog says so with Try again.
 */
export async function readDecideFacts(caseId: string): Promise<CaseDecideFacts | null> {
    const facts = landDecideOnly(await apiService.getStateSubset(`people_case&id=${encodeURIComponent(caseId)}&view=decide`));
    if (facts === DECIDE_UNREADABLE) throw new Error('people_case decide unreadable');
    return facts;
}

/**
 * The one onboarding track an accepted application opened, by the id its case read carries (`people_onboarding?id=`,
 * hr:recruiter), with how many items the org's checklist holds. Null when it is no longer open; throws when it cannot be read.
 */
export async function readOnboardingTrack(trackId: string): Promise<{ track: OnboardingRead['tracks'][number]; checklist: number } | null> {
    return landOnboardingTrack(await apiService.getStateSubset(`people_onboarding&id=${encodeURIComponent(trackId)}`));
}

/** How many cases about a member the subject card reads at most; past it the figure is a floor ("25+"). */
export const PRIOR_CASES_PAGE = 25;

/**
 * The subject card's prior cases: `member_casework?id=`, the cases about the member this viewer may read (readable rows
 * only: nothing counts a withheld one), those opened before this case. `more`: a further page exists, so the count is a
 * floor. Throws when the answer is not one (the card says it could not read, never a confident 0).
 */
export async function readPriorCases(memberId: number, caseId: string, openedAt: string): Promise<{ count: number; more: boolean }> {
    const data = await apiService.getStateSubset(`member_casework&id=${memberId}&limit=${PRIOR_CASES_PAGE}`);
    if (!isObj(data) || !Array.isArray(data.memberCasework)) throw new Error('member_casework unreadable');
    const opened = Date.parse(openedAt);
    const self = caseId.toLowerCase();
    const prior = data.memberCasework.filter((r) => isObj(r) && typeof r.id === 'string' && r.id.toLowerCase() !== self
        && typeof r.createdAt === 'string' && Date.parse(r.createdAt) < opened);
    return { count: prior.length, more: str(data.memberCaseworkNext) !== null || data.memberCaseworkUnsure === true };
}

// ── Recruitment and interviews ─────────────────────────

/** Where a card came from, as the card read sends it; null for a word it does not know. */
const sourceOf = (v: unknown): CaseSource | null => ((CASE_SOURCES as readonly unknown[]).includes(v) ? v as CaseSource : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The org lifted a ban on this applicant before: when and why, and the ban's own reason only where the server sent it (an
 * `admin:user:ban` holder). The card read does not carry it yet: a card that does is landed and drawn.
 */
export interface PriorBanView { liftedAt: string; liftReason: string | null; reason: string | null }
export interface RecruitmentCardView {
    source: CaseSource | null;
    vacancyId: string | null;
    matchMet: number | null;
    matchTotal: number | null;
    sponsorship: string | null;
    stageEnteredAt: string | null;
    priorBan: PriorBanView | null;
}
export type RecruitmentRowView = CaseListRow & { card: RecruitmentCardView | null };
export interface PipelineStageView { id: string; name: string; stageType: string; position: number; dueDays: number | null }
export interface RecruitmentRead { rows: RecruitmentRowView[]; next: string | null; unsure?: boolean; stages: PipelineStageView[] }
/** `state`: the List's State facet (open, held or decided), null for every application; the board reads the open ones. */
export interface RecruitmentFilter { view: 'board' | 'list'; q: string; vacancyId: string | null; source: CaseSource | null; state: RecruitmentState | null }

function landPriorBan(raw: unknown): PriorBanView | null {
    if (!isObj(raw) || typeof raw.liftedAt !== 'string') return null;
    return { liftedAt: raw.liftedAt, liftReason: str(raw.liftReason), reason: str(raw.reason) };
}

function landCard(raw: unknown): RecruitmentCardView | null {
    if (!isObj(raw)) return null;
    return {
        source: sourceOf(raw.source), vacancyId: str(raw.vacancyId), matchMet: num(raw.matchMet), matchTotal: num(raw.matchTotal),
        sponsorship: str(raw.sponsorship), stageEnteredAt: str(raw.stageEnteredAt), priorBan: landPriorBan(raw.priorBan),
    };
}

function landStage(raw: unknown): PipelineStageView | null {
    if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string' || typeof raw.position !== 'number') return null;
    return { id: raw.id, name: raw.name, stageType: str(raw.stageType) ?? '', position: raw.position, dueDays: num(raw.dueDays) };
}

/** `people_recruitment`, landed: readable rows only (the read sends no withheld row), each with its card at full. */
export function landRecruitment(data: unknown): RecruitmentRead {
    if (!isObj(data) || !Array.isArray(data.peopleRecruitment) || !Array.isArray(data.peopleStages)) throw new Error('people_recruitment unreadable');
    const rows: RecruitmentRowView[] = [];
    for (const raw of data.peopleRecruitment) {
        const entry = landCaseEntry(raw);
        if (!entry || entry.withheld || entry.kind !== 'application') continue;
        rows.push({ ...entry, card: isObj(raw) && entry.level === 'full' ? landCard(raw.card) : null });
    }
    const stages = data.peopleStages.map(landStage).filter((s): s is PipelineStageView => s !== null).sort((a, b) => a.position - b.position);
    return { rows, next: str(data.peopleRecruitmentNext), unsure: data.peopleRecruitmentUnsure === true, stages };
}

export function recruitmentQuery(f: RecruitmentFilter, limit: number, before: string | null): string {
    const parts = ['people_recruitment', `view=${f.view}`];
    if (f.view === 'list') parts.push(`limit=${limit}`);
    if (f.q.trim()) parts.push(`q=${encodeURIComponent(f.q.trim())}`);
    if (f.vacancyId) parts.push(`vacancy=${encodeURIComponent(f.vacancyId)}`);
    if (f.source) parts.push(`source=${f.source}`);
    if (f.state) parts.push(`state=${f.state}`);
    if (before) parts.push(`before=${encodeURIComponent(before)}`);
    return parts.join('&');
}

export async function readRecruitment(f: RecruitmentFilter, limit: number, before: string | null): Promise<RecruitmentRead> {
    return landRecruitment(await apiService.getStateSubset(recruitmentQuery(f, limit, before)));
}

/**
 * An application's card, for its own case file: looked for by the applicant's name or handle on the List's Any (every
 * application, so a decided file, or one decided since it was read, is placed too), a page at a time. `row` null: not on
 * the pages read. `read` is the List's reader (readRecruitment).
 */
export async function findApplicationCard(
    f: { id: string; subjectName: string; subjectHandle: string | null },
    read: (f: RecruitmentFilter, limit: number, before: string | null) => Promise<RecruitmentRead>,
): Promise<{ stages: PipelineStageView[]; row: RecruitmentRowView | null }> {
    const q = (f.subjectName || f.subjectHandle || '').trim();
    let before: string | null = null;
    for (let page = 0; page < 5; page += 1) {
        const got = await read({ view: 'list', q, vacancyId: null, source: null, state: null }, 100, before);
        const row = got.rows.find((r) => r.id === f.id) ?? null;
        if (row || got.next === null) return { stages: got.stages, row };
        before = got.next;
    }
    return { stages: [], row: null };
}

export interface InterviewsRead { rows: InterviewEntry[]; next: string | null; unsure?: boolean }

/** `people_interviews?scope=`, landed. Throws when the answer is not one. */
export function landInterviews(data: unknown): InterviewsRead {
    if (!isObj(data) || !Array.isArray(data.peopleInterviews)) throw new Error('people_interviews unreadable');
    return { rows: data.peopleInterviews.map(landInterviewEntry).filter((r): r is InterviewEntry => r !== null), next: str(data.peopleInterviewsNext), unsure: data.peopleInterviewsUnsure === true };
}

export async function readInterviews(scope: 'mine' | 'all', limit: number, after: string | null): Promise<InterviewsRead> {
    const parts = ['people_interviews', `scope=${scope}`, `limit=${limit}`];
    if (after) parts.push(`after=${encodeURIComponent(after)}`);
    return landInterviews(await apiService.getStateSubset(parts.join('&')));
}

/** `people_interviews?case=` (one case's interviews, its case file), landed. Throws on a refusal (its words ride) or a non-answer. */
export function landCaseInterviews(data: unknown): PeopleInterviewRow[] {
    if (!isObj(data) || !Array.isArray(data.peopleCaseInterviews)) throw new Error('people_interviews case unreadable');
    return data.peopleCaseInterviews.map(landInterview).filter((r): r is PeopleInterviewRow => r !== null);
}

export async function readCaseInterviews(caseId: string): Promise<PeopleInterviewRow[]> {
    return landCaseInterviews(await apiService.getStateSubset(`people_interviews&case=${encodeURIComponent(caseId)}`));
}

/** Reschedule's prefill: the sheet's protocol, lead, panel and slot. */
export async function readInterviewEdit(interviewId: string, candidateName: string): Promise<InterviewEdit> {
    const sheet = await readInterviewSheet(interviewId);
    return {
        id: sheet.id, candidateName, templateId: sheet.protocol?.id ?? null, interviewerId: sheet.interviewerId,
        panelIds: sheet.panelIds, scheduledAt: sheet.scheduledAt,
    };
}

export interface InterviewAnswerView { questionId: number; scorerId: number | null; text: string; score: number | null; updatedAt: string }
export interface InterviewSheetView {
    id: string;
    applicationId: string;
    scheduledAt: string | null;
    completedAt: string | null;
    /** The interview's compare-and-set token (Complete sends it back). */
    updatedAt: string;
    seat: 'lead' | 'panel' | null;
    protocol: { id: number; name: string } | null;
    /** The lead and the panel (member ids): Reschedule opens on them. */
    interviewerId: number | null;
    panelIds: number[];
    questions: Array<{ id: number; text: string; order: number }>;
    answers: InterviewAnswerView[];
    verdict: { recommended: boolean | null; sentence: string | null; finalScore: number | null } | null;
}

/** `people_interviews?id=` (the sheet), landed through an allowlist. Throws on a refusal (its words ride) or a non-answer. */
export function landInterviewSheet(data: unknown): InterviewSheetView {
    const s = isObj(data) ? data.peopleInterview : null;
    if (!isObj(s) || typeof s.id !== 'string' || typeof s.updatedAt !== 'string') throw new Error('people_interviews sheet unreadable');
    const questions = Array.isArray(s.questions)
        ? s.questions.filter(isObj).filter((q) => id(q.id) !== null && typeof q.text === 'string')
            .map((q) => ({ id: q.id as number, text: q.text as string, order: num(q.order) ?? 0 }))
        : [];
    const answers: InterviewAnswerView[] = Array.isArray(s.answers)
        ? s.answers.filter(isObj).filter((a) => id(a.questionId) !== null && typeof a.updatedAt === 'string')
            .map((a) => ({ questionId: a.questionId as number, scorerId: id(a.scorerId), text: str(a.text) ?? '', score: num(a.score), updatedAt: a.updatedAt as string }))
        : [];
    const p = isObj(s.protocol) && id(s.protocol.id) !== null ? { id: s.protocol.id as number, name: str(s.protocol.name) ?? '' } : null;
    const v = isObj(s.verdict)
        ? { recommended: typeof s.verdict.recommended === 'boolean' ? s.verdict.recommended : null, sentence: str(s.verdict.sentence), finalScore: num(s.verdict.finalScore) }
        : null;
    return {
        id: s.id, applicationId: str(s.applicationId) ?? '', scheduledAt: str(s.scheduledAt), completedAt: str(s.completedAt),
        updatedAt: s.updatedAt, seat: s.seat === 'lead' || s.seat === 'panel' ? s.seat : null, protocol: p,
        interviewerId: id(s.interviewerId),
        panelIds: Array.isArray(s.panelIds) ? s.panelIds.filter((x): x is number => id(x) !== null) : [],
        questions, answers, verdict: v,
    };
}

export async function readInterviewSheet(interviewId: string): Promise<InterviewSheetView> {
    return landInterviewSheet(await apiService.getStateSubset(`people_interviews&id=${encodeURIComponent(interviewId)}`));
}

/** The org's decline cooldown in days (`people_ops_setup`, hr:admin's read). Throws when it cannot be read. */
export async function readDeclineCooldownDays(): Promise<number | null> {
    const data = await apiService.getStateSubset('people_ops_setup');
    const s = isObj(data) && isObj(data.peopleOpsSetup) && isObj(data.peopleOpsSetup.settings) ? data.peopleOpsSetup.settings : null;
    const d = s ? num(s.declineCooldownDays) : null;
    return d !== null && Number.isInteger(d) && d >= 0 ? d : null;
}

/** The server's refusal code (a RenderableDenial's `code`), or null. */
export function codeOf(err: unknown): string | null {
    const c = err instanceof Error ? (err as Error & { code?: unknown }).code : null;
    return typeof c === 'string' ? c : null;
}

/** `people_onboarding`: the open tracks oldest first, a page at a time, with the org's checklist. */
export async function readOnboardingPage(limit: number, after: string | null): Promise<OnboardingRead> {
    const parts = ['people_onboarding', `limit=${limit}`];
    if (after) parts.push(`after=${encodeURIComponent(after)}`);
    return landOnboarding(await apiService.getStateSubset(parts.join('&')));
}

/** The record's Casework block: `member_casework?id=`, the cases about a member this viewer may read. */
export async function readMemberCasework(memberId: number, limit: number, before: string | null): Promise<{ rows: CaseListRow[]; next: string | null; unsure?: boolean }> {
    const parts = ['member_casework', `id=${memberId}`, `limit=${limit}`];
    if (before) parts.push(`before=${encodeURIComponent(before)}`);
    const data = await apiService.getStateSubset(parts.join('&'));
    if (!isObj(data) || !Array.isArray(data.memberCasework)) throw new Error('member_casework unreadable');
    return {
        rows: data.memberCasework.map(landCaseEntry).filter((r): r is CaseListRow => r !== null && !r.withheld),
        next: str(data.memberCaseworkNext),
        unsure: data.memberCaseworkUnsure === true,
    };
}

/** The org-side marker of a platform ban: `member_platform_ban?id=` (admin:user:ban). Throws on a failed read. */
export interface PlatformBanMarker { banned: boolean; bannedAt: string | null; reason: string | null }
export async function readMemberPlatformBan(memberId: number): Promise<PlatformBanMarker> {
    const data = await apiService.getStateSubset(`member_platform_ban&id=${memberId}`);
    const m = isObj(data) ? data.memberPlatformBan : null;
    if (!isObj(m) || typeof m.banned !== 'boolean') throw new Error('member_platform_ban unreadable');
    return { banned: m.banned, bannedAt: str(m.bannedAt), reason: str(m.reason) };
}

/** One People Ops write: the dispatcher's whole reply, its answer read through answerDataOf. The server's own words come back on the error. */
export function peopleOpsAct(action: string, payload: Record<string, unknown>): Promise<unknown> {
    return apiService.rpc(action, payload) as Promise<unknown>;
}

/** What a write answered: the dispatcher sends `{ success: true, data }`, and peopleOpsAct hands back that whole body. */
export { answerDataOf };

/** How many members hold an HR officer permission (the case-file pickers' own read); null when it could not be read. */
export async function readOfficerCount(): Promise<number | null> {
    try {
        const rows = answerDataOf(await apiService.rpc('hr:get_eligible_officers', { scope: 'officer' }));
        return Array.isArray(rows) ? rows.length : null;
    } catch {
        return null;
    }
}

/** Who may own a case (hr:get_eligible_officers, scope officer), landed as { id, name }. Throws when it could not be read. */
export async function readCaseOfficers(): Promise<Array<{ id: number; name: string }>> {
    const rows = answerDataOf(await apiService.rpc('hr:get_eligible_officers', { scope: 'officer' }));
    if (!Array.isArray(rows)) throw new Error('hr:get_eligible_officers unreadable');
    return rows.flatMap((r: unknown) => (isObj(r) && typeof r.id === 'number' && Number.isSafeInteger(r.id) && r.id > 0 && typeof r.name === 'string'
        ? [{ id: r.id, name: r.name }] : []));
}

/** Who may lead an interview (hr:get_eligible_officers, scope interviewer), landed as { id, name }. Throws when it could not be read. */
export async function readInterviewers(): Promise<Array<{ id: number; name: string }>> {
    const rows = answerDataOf(await apiService.rpc('hr:get_eligible_officers', { scope: 'interviewer' }));
    if (!Array.isArray(rows)) throw new Error('hr:get_eligible_officers unreadable');
    return rows.flatMap((r: unknown) => (isObj(r) && typeof r.id === 'number' && Number.isSafeInteger(r.id) && r.id > 0 && typeof r.name === 'string'
        ? [{ id: r.id, name: r.name }] : []));
}

/**
 * The treasury accounts a fine may name (finance:list_accounts), the active ones landed as { id, name }. An answer that is no
 * list is none, as the finding dialog takes a failed read.
 */
export async function readFineAccounts(): Promise<Array<{ id: number; name: string }>> {
    const rows = answerDataOf(await apiService.rpc('finance:list_accounts', {}));
    return (Array.isArray(rows) ? rows : []).flatMap((r: unknown) => (isObj(r) && typeof r.id === 'number' && Number.isInteger(r.id) && r.id > 0
        && typeof r.name === 'string' && r.isActive !== false && !r.archivedAt ? [{ id: r.id, name: r.name }] : []));
}

/** The server's words for a refused write, or ours when it said none we can show. */
export function wordsOf(err: unknown, fallback: string): string {
    const m = err instanceof Error ? err.message : '';
    return m && !/^Failed to fetch|^RPC action/.test(m) ? m : fallback;
}

// ── Openings and the applicant ─────────────────────────────────────────────

/** people_openings: the audience is the server's (a member, a Client, or nobody); each row landed through an allowlist. */
export async function readOpenings(): Promise<OpeningsRead> {
    return landOpenings(await apiService.getStateSubset('people_openings'));
}

/** people_my_requests (self only): the viewer's own applications, as an Openings card reads them. */
export async function readMyApplications(): Promise<MyApplicationsView> {
    return landMyApplications(await apiService.getStateSubset('people_my_requests'));
}
