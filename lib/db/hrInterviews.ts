// interviews. hr_interviews has no organization_id; an interview is reached ONLY through the case it hangs off, read
// org-scoped, and through caseAccess on that case, on every read and write (an interview that is missing, on another
// org's case or on a case the caller cannot see is ONE 404 in words).
//
// Two ways in. CASEWORK (the scheduler's acts: schedule, change, reassign, cancel, reopen) is authorizeCase at full with
// write. A SEAT (the lead interviewer or a panellist) is the panellist's reach: the seat counts as the case's access list
// for them, so caseAccess still refuses a Client, a departed member, the candidate, a party and a recused panellist.
//
// The panel works in parallel: each panellist saves their OWN answer per question (one row per interview, question and
// scorer, 028's unique index), autosaved one answer at a time with a compare-and-set on the row's `updated_at`; nobody
// writes another's. Completing writes the verdict, the panel's mean score and the sentence onto the case's log
// (internal), compare-and-set on the interview's `updated_at`. Writers answer ids and tokens only.

import { supabase, broadcastToOrg } from './common.js';
import { RenderableDenial } from '../errors.js';
import { caseAccess, type CaseAccess } from '../caseAccess.js';
import { caseAccessRowOf, isCaseId, readCaseAccess, type CaseAccessRead, type CaseActor } from './caseAccess.js';
import { authorizeCase, CASE_WORDS, writeLine } from './hrCases.js';
import { OVERRIDE_RECUSAL_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION } from '../peopleOps.js';
import { userHoldsPermission } from './permissionHolders.js';

export type { CaseActor } from './caseAccess.js';

/** One answer's words, a score's ceiling (0 = not scored, as v15's sheet), the completing sentence's bound. */
export const ANSWER_MAX = 4000;
export const SCORE_MAX = 5;
export const SENTENCE_MAX = 280;
/** A protocol's questions (and an interview's answers) are read whole, under this bound. */
const QUESTIONS_MAX = 200;
const ANSWERS_MAX = 500;
/** An interview's panel is read whole, under this bound. */
export const PANEL_MAX = 100;

export const INTERVIEW_LINE = Object.freeze({ completed: 'interview_completed' } as const);

/** The words a refusal says. No word names a member or carries an answer. */
export const INTERVIEW_WORDS = Object.freeze({
    notFound: "That interview wasn't found.",
    complete: 'This interview is complete.',
    answerChanged: 'Your answer was saved somewhere else. Reload to see it.',
    changed: 'The interview changed while you were on it. Reload to see it.',
    question: "That question isn't on this interview's protocol.",
    score: `A score is a whole number from 0 to ${SCORE_MAX}.`,
    answer: `Write up to ${ANSWER_MAX.toLocaleString('en-GB')} characters.`,
    verdict: 'Choose whether you recommend them.',
    sentence: `Write one sentence for the log (up to ${SENTENCE_MAX} characters).`,
    badInput: "That request isn't valid.",
    panelMax: `A panel seats up to ${PANEL_MAX} people.`,
} as const);

type Fields = Record<string, unknown>;
const deny = (words: string, httpStatus: number, clientCode: string, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.hr_interview.denied' : httpStatus === 404 ? 'hr.interview.not_found' : 'hr.interview.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused',
        clientCode, httpStatus, fields,
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const rowsOf = <T>(data: unknown): T[] => (Array.isArray(data) ? data as T[] : []);

/** The interview's columns the gate and the writers read (never notes, a score or an answer). */
const INTERVIEW_AUTH_SELECT = 'id, application_id, interviewer_id, template_id, scheduled_at, completed_at, status, updated_at';

interface InterviewRow {
    id: string;
    application_id: string | null;
    interviewer_id: number | null;
    template_id: number | null;
    scheduled_at: string | null;
    completed_at: string | null;
    status: string | null;
    updated_at: string;
}

export type InterviewSeat = 'lead' | 'panel';
export interface InterviewReach { interview: InterviewRow; read: CaseAccessRead; seat: InterviewSeat | null }

function assertActor(fn: string, organizationId: string, actor: CaseActor): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
}

/** The interview by id, or null. Strict. */
async function readInterviewRow(fn: string, interviewId: string): Promise<InterviewRow | null> {
    const { data, error } = await supabase.from('hr_interviews').select(INTERVIEW_AUTH_SELECT).eq('id', interviewId).maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'interview read failed'}`);
    return (data as InterviewRow | null) ?? null;
}

/** The member's seat on the interview: its lead, a panellist, or none. Strict. */
async function readSeat(fn: string, interview: InterviewRow, userId: number): Promise<InterviewSeat | null> {
    if (interview.interviewer_id === userId) return 'lead';
    const { data, error } = await supabase.from('hr_interview_panel').select('id')
        .eq('interview_id', interview.id).eq('user_id', userId).limit(1);
    if (error) throw new Error(`${fn}: ${error.code ?? 'panel read failed'}`);
    return rowsOf(data).length > 0 ? 'panel' : null;
}

const SEAT_WHY_WORDS: Readonly<Record<string, string>> = Object.freeze({ party: CASE_WORDS.party, recused: CASE_WORDS.recused });

/**
 * The one gate every interview read and write passes. `casework`: authorizeCase on the interview's case (hr:recruiter
 * through the ladder, full, with write when writing). `seat`: the lead or a panellist, the seat standing in for the
 * case's access list, caseAccess's refusals kept. `seat_or_casework`: a seat if they hold one, else casework.
 */
export async function authorizeInterview(
    fn: string, organizationId: string, interviewId: unknown, actor: CaseActor, how: 'seat' | 'casework' | 'seat_or_casework', write: boolean,
): Promise<InterviewReach> {
    assertActor(fn, organizationId, actor);
    const fields: Fields = { fn, organizationId, userId: actor.userId };
    const notFound = () => deny(INTERVIEW_WORDS.notFound, 404, 'INTERVIEW_NOT_FOUND', fields);
    if (!isCaseId(interviewId)) throw notFound();
    const interview = await readInterviewRow(fn, interviewId);
    if (!interview || !isCaseId(interview.application_id)) throw notFound();
    const caseId = interview.application_id;
    const casework = async (): Promise<InterviewReach> => {
        try {
            const read = await authorizeCase(fn, organizationId, caseId, actor, { anyOf: [PEOPLE_OPS_CASEWORK_PERMISSION], level: 'full', write });
            return { interview, read, seat: null };
        } catch (err) {
            // The case's own 404 says "case"; an interview says its own words, the same ONE answer.
            if ((err as { httpStatus?: number }).httpStatus === 404) throw notFound();
            throw err;
        }
    };
    if (how === 'casework') return casework();
    const read = await readCaseAccess(organizationId, caseId, actor);
    if (!read) throw notFound();
    const seat = await readSeat(fn, interview, actor.userId);
    if (seat) {
        const access = caseAccess({ ...read.viewer, access: { canWrite: true }, brokeGlass: false }, caseAccessRowOf(read.caseRow));
        if (access.level === 'none') throw notFound();
        if (access.level !== 'full' || !access.canWrite) {
            throw deny(SEAT_WHY_WORDS[access.why] ?? CASE_WORDS.noPermission, 403, 'INTERVIEW_ACCESS', { ...fields, interviewId: interview.id });
        }
        return { interview, read, seat };
    }
    if (how === 'seat') throw notFound();
    return casework();
}

/** Who a scheduler named, in the refusal's words: never a name. */
const SEAT_WHO: Readonly<Record<InterviewSeat, string>> = Object.freeze({ lead: 'The lead interviewer', panel: 'Someone on the panel' });

/** Why a named member cannot sit on the interview, in words (no word names them or a recusal's source). */
export function seatRefusalWords(seat: InterviewSeat, why: CaseAccess['why']): string {
    const who = SEAT_WHO[seat];
    switch (why) {
        case 'subject': return `${who} is who this case is about, so they can't sit on its interview.`;
        case 'party': return `${who} is a party to this case, so they can't sit on its interview.`;
        case 'recused': return `${who} is recused from this case, so they can't sit on its interview.`;
        case 'client': case 'departed': return `${who} isn't a member of the org.`;
        default: return `${who} can't sit on this interview.`;
    }
}

/**
 * How the seat's gate (authorizeInterview, `seat`) would answer this member once seated: caseAccess with the seat standing
 * in for the case's access list, their override counted only where they hold hr:case:override_recusal. Null when they
 * would work it (full, with write); else why not. Strict: a read that fails throws, never seats. Null case: the ONE 404.
 */
async function seatRefusalOf(organizationId: string, caseId: string, userId: number): Promise<CaseAccess['why'] | 'missing' | null> {
    const read = await readCaseAccess(organizationId, caseId, { userId, permissions: [] });
    if (!read) return 'missing';
    const row = caseAccessRowOf(read.caseRow);
    const judge = (permissions: readonly string[]) => caseAccess({ ...read.viewer, permissions, access: { canWrite: true }, brokeGlass: false }, row);
    let access = judge([]);
    if (access.why === 'recused' && read.viewer.overrode && await userHoldsPermission(organizationId, userId, OVERRIDE_RECUSAL_PERMISSION)) {
        access = judge([OVERRIDE_RECUSAL_PERMISSION]);
    }
    return access.level === 'full' && access.canWrite ? null : access.why;
}

/**
 * A panel past its ceiling is refused in words (400) before any member is read or judged: past PANEL_MAX an interview could
 * never be opened again (readInterviewSheet), and every seat named costs a strict caseAccess read. Distinct ids are counted.
 */
export function assertPanelWithinBound(fn: string, organizationId: string, panel: unknown, actorUserId?: number): void {
    if (!Array.isArray(panel)) return;
    if (new Set(panel).size > PANEL_MAX) {
        throw deny(INTERVIEW_WORDS.panelMax, 400, 'INTERVIEW_PANEL_TOO_LARGE', { fn, organizationId, userId: actorUserId, seats: panel.length });
    }
}

/**
 * The seats a scheduler names (Schedule, Reschedule, Reassign): every named lead and panellist must be able to work the
 * interview through the seat's gate, judged by readCaseAccess for each. A recused member, a party, the case's subject (an
 * application's candidate), a Client by role id and a departed member are refused in words (409), the lead first, nothing
 * written. Members are asserted in the org by the writer before this runs.
 */
export async function assertSeatsMayWork(
    fn: string, organizationId: string, caseId: unknown, seats: { lead?: unknown; panel?: readonly unknown[] | null }, actorUserId?: number,
): Promise<void> {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    const fields: Fields = { fn, organizationId, userId: actorUserId };
    assertPanelWithinBound(fn, organizationId, seats.panel, actorUserId);
    if (!isCaseId(caseId)) throw deny(CASE_WORDS.notFound, 404, 'CASE_NOT_FOUND', fields);
    const named: Array<{ id: number; seat: InterviewSeat }> = [];
    if (isId(seats.lead)) named.push({ id: seats.lead, seat: 'lead' });
    for (const p of seats.panel ?? []) if (isId(p) && !named.some((n) => n.id === p)) named.push({ id: p, seat: 'panel' });
    const answers = await Promise.all(named.map((n) => seatRefusalOf(organizationId, caseId, n.id)));
    answers.forEach((why, i) => {
        if (why === 'missing') throw deny(CASE_WORDS.notFound, 404, 'CASE_NOT_FOUND', fields);
        if (why !== null) {
            throw deny(seatRefusalWords(named[i].seat, why), 409, 'INTERVIEW_SEAT_REFUSED', { ...fields, caseId, seatUserId: named[i].id });
        }
    });
}

/**
 * The interview's signal: `{ kind: 'interview' }`, never an id. A Routine case's interview is withheld from a recused
 * reader as a Sealed one's is from everyone off its list, and the staff channel cannot tell them apart.
 */
function interviewChanged(organizationId: string, _reach: InterviewReach): void {
    void broadcastToOrg(organizationId, 'hr_update', { kind: 'interview' });
}

/** A token the client sent back: the `updated_at` it read, or null for "nothing saved yet". */
function baseOf(raw: unknown, fields: Fields): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 64 && !Number.isNaN(Date.parse(raw))) return raw;
    throw deny(INTERVIEW_WORDS.badInput, 400, 'INTERVIEW_INVALID', fields);
}

/** A stamp strictly after the one it replaces (two saves inside one millisecond still move the token). */
const stampAfter = (prev: string | null): string => new Date(Math.max(Date.now(), prev ? Date.parse(prev) + 1 : 0)).toISOString();

/** The protocol's question ids (the interview's template; none when it has none). Strict. */
async function questionIdsOf(fn: string, templateId: number | null): Promise<Set<number>> {
    if (!isId(templateId)) return new Set();
    const { data, error } = await supabase.from('hr_interview_questions').select('id')
        .eq('template_id', templateId).order('id', { ascending: true }).limit(QUESTIONS_MAX + 1);
    if (error) throw new Error(`${fn}: ${error.code ?? 'questions read failed'}`);
    const rows = rowsOf<{ id: number }>(data);
    if (rows.length > QUESTIONS_MAX) throw new Error(`${fn}: the protocol is past its ceiling`);
    return new Set(rows.map((r) => r.id));
}

// ── The panel's own answers ─────────────────────────────────────────────────────

export interface SaveAnswerInput { interviewId?: unknown; questionId?: unknown; text?: unknown; score?: unknown; baseUpdatedAt?: unknown }

/**
 * hr:save_interview_answer (a seat): the panellist's own answer to one question, saved as they go. A first save sends no
 * base; every later one sends the `updated_at` its last save answered, and a moved token is refused (409, nothing
 * written), so a second tab or a lost response never overwrites silently. Refused once the interview is complete.
 */
export async function saveInterviewAnswer(organizationId: string, actor: CaseActor, input: SaveAnswerInput): Promise<{ interviewId: string; questionId: number; updatedAt: string }> {
    const fields: Fields = { fn: 'saveInterviewAnswer', organizationId, userId: actor?.userId };
    const reach = await authorizeInterview('saveInterviewAnswer', organizationId, input.interviewId, actor, 'seat', true);
    const iv = reach.interview;
    if (iv.completed_at !== null) throw deny(INTERVIEW_WORDS.complete, 409, 'INTERVIEW_COMPLETE', fields);
    const base = baseOf(input.baseUpdatedAt, fields);
    if (input.text !== undefined && (typeof input.text !== 'string' || input.text.length > ANSWER_MAX)) {
        throw deny(INTERVIEW_WORDS.answer, 400, 'INTERVIEW_INVALID', fields);
    }
    if (input.score !== undefined && input.score !== null
        && !(typeof input.score === 'number' && Number.isInteger(input.score) && input.score >= 0 && input.score <= SCORE_MAX)) {
        throw deny(INTERVIEW_WORDS.score, 400, 'INTERVIEW_INVALID', fields);
    }
    if (input.text === undefined && input.score === undefined) throw deny(INTERVIEW_WORDS.badInput, 400, 'INTERVIEW_INVALID', fields);
    const questionId = input.questionId;
    if (!isId(questionId) || !(await questionIdsOf('saveInterviewAnswer', iv.template_id)).has(questionId)) {
        throw deny(INTERVIEW_WORDS.question, 404, 'INTERVIEW_QUESTION', fields);
    }

    const { data: mine, error } = await supabase.from('hr_interview_responses').select('id, updated_at')
        .eq('interview_id', iv.id).eq('question_id', questionId).eq('scorer_id', actor.userId).maybeSingle();
    if (error) throw new Error(`saveInterviewAnswer: ${error.code ?? 'answer read failed'}`);
    const current = mine as { id: number; updated_at: string } | null;
    const stale = () => deny(INTERVIEW_WORDS.answerChanged, 409, 'ANSWER_STALE', fields);
    const patch: Record<string, unknown> = {};
    if (input.text !== undefined) patch.response_body = input.text;
    if (input.score !== undefined) patch.score = input.score;

    if (current) {
        if (base === null || base !== current.updated_at) throw stale();
        const stamp = stampAfter(base);
        const { data, error: ue } = await supabase.from('hr_interview_responses').update({ ...patch, updated_at: stamp })
            .eq('id', current.id).eq('scorer_id', actor.userId).eq('updated_at', base).select('updated_at');
        if (ue) throw new Error(`saveInterviewAnswer: ${ue.code ?? 'write failed'}`);
        const done = rowsOf<{ updated_at: string }>(data)[0];
        if (!done) throw stale();
        return { interviewId: iv.id, questionId, updatedAt: done.updated_at };
    }
    // Nothing saved yet: a base names a row that is gone (saved over elsewhere), so it is stale too.
    if (base !== null) throw stale();
    const { data, error: ie } = await supabase.from('hr_interview_responses').insert({
        interview_id: iv.id, question_id: questionId, scorer_id: actor.userId,
        response_body: typeof patch.response_body === 'string' ? patch.response_body : '',
        score: patch.score ?? null, updated_at: stampAfter(null),
    }).select('updated_at').single();
    if (ie) {
        // A second tab's first save got there first: 028's unique (interview, question, scorer).
        if (ie.code === '23505') throw stale();
        throw new Error(`saveInterviewAnswer: ${ie.code ?? 'write failed'}`);
    }
    return { interviewId: iv.id, questionId, updatedAt: String((data as { updated_at: string }).updated_at) };
}

// ── Complete ────────────────────────────────────────────────────────────────────

export interface CompleteInput { interviewId?: unknown; recommended?: unknown; sentence?: unknown; baseUpdatedAt?: unknown }

/**
 * hr:complete_interview (a seat): the verdict (recommend or not) and its one sentence, compare-and-set on the interview's
 * `updated_at` and on it not being complete. The score is the panel's mean over every scored answer (v15's rounding),
 * computed here, never sent. The verdict and the sentence go onto the case's log as one internal line.
 */
export async function completeInterview(organizationId: string, actor: CaseActor, input: CompleteInput): Promise<{ interviewId: string; updatedAt: string }> {
    const fields: Fields = { fn: 'completeInterview', organizationId, userId: actor?.userId };
    const reach = await authorizeInterview('completeInterview', organizationId, input.interviewId, actor, 'seat', true);
    const iv = reach.interview;
    if (iv.completed_at !== null) throw deny(INTERVIEW_WORDS.complete, 409, 'INTERVIEW_COMPLETE', fields);
    if (typeof input.recommended !== 'boolean') throw deny(INTERVIEW_WORDS.verdict, 400, 'INTERVIEW_INVALID', fields);
    const sentence = typeof input.sentence === 'string' ? input.sentence.trim() : '';
    if (sentence.length === 0 || sentence.length > SENTENCE_MAX) throw deny(INTERVIEW_WORDS.sentence, 400, 'INTERVIEW_INVALID', fields);
    const base = baseOf(input.baseUpdatedAt, fields);
    if (base === null) throw deny(INTERVIEW_WORDS.badInput, 400, 'INTERVIEW_INVALID', fields);
    if (base !== iv.updated_at) throw deny(INTERVIEW_WORDS.changed, 409, 'INTERVIEW_CHANGED', fields);

    const { data: answers, error } = await supabase.from('hr_interview_responses').select('score')
        .eq('interview_id', iv.id).order('id', { ascending: true }).limit(ANSWERS_MAX + 1);
    if (error) throw new Error(`completeInterview: ${error.code ?? 'answers read failed'}`);
    const scored = rowsOf<{ score: number | null }>(answers);
    if (scored.length > ANSWERS_MAX) throw new Error('completeInterview: too many answers to read whole');
    const scores = scored.map((r) => r.score).filter((s): s is number => typeof s === 'number' && s > 0);
    const finalScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;

    const stamp = stampAfter(base);
    const { data, error: ue } = await supabase.from('hr_interviews').update({
        completed_at: stamp, status: 'Completed', is_recommended: input.recommended, overall_notes: sentence,
        final_score: finalScore, updated_at: stamp,
    }).eq('id', iv.id).eq('updated_at', base).is('completed_at', null).select('updated_at');
    if (ue) throw new Error(`completeInterview: ${ue.code ?? 'write failed'}`);
    const done = rowsOf<{ updated_at: string }>(data)[0];
    if (!done) throw deny(INTERVIEW_WORDS.changed, 409, 'INTERVIEW_CHANGED', fields);
    await writeLine(organizationId, reach.read.caseRow.id, {
        by: actor.userId, action: INTERVIEW_LINE.completed, kind: 'system', internal: true,
        message: `Interview complete: ${input.recommended ? 'recommended' : 'not recommended'}. ${sentence}`,
    });
    interviewChanged(organizationId, reach);
    return { interviewId: iv.id, updatedAt: done.updated_at };
}

// ── The sheet (people_interviews?id=) ───────────────────────────────────────────

export interface InterviewSheet {
    id: string;
    applicationId: string;
    scheduledAt: string | null;
    completedAt: string | null;
    status: string | null;
    /** The interview's compare-and-set token (Complete sends it back). */
    updatedAt: string;
    /** The viewer's seat, or null for a caseworker reading it. */
    seat: InterviewSeat | null;
    protocol: { id: number; name: string } | null;
    /** The lead and the panel (member ids), so Reschedule opens on what is set. */
    interviewerId: number | null;
    panelIds: number[];
    questions: Array<{ id: number; text: string; order: number }>;
    /** A panellist reads their own answers until the interview is complete; a caseworker and a complete sheet read all. */
    answers: Array<{ questionId: number; scorerId: number | null; text: string; score: number | null; updatedAt: string }>;
    verdict: { recommended: boolean | null; sentence: string | null; finalScore: number | null } | null;
}

/**
 * The sheet a panellist works on, or a caseworker reads: the protocol's questions in order and the answers. Through the
 * same gate as the writers: the candidate, a Client, a departed member, a party and a recused panellist never read it.
 */
export async function readInterviewSheet(organizationId: string, actor: CaseActor, interviewId: unknown): Promise<InterviewSheet> {
    const reach = await authorizeInterview('readInterviewSheet', organizationId, interviewId, actor, 'seat_or_casework', false);
    const iv = reach.interview;
    const [template, questions, answers, verdict, panel] = await Promise.all([
        isId(iv.template_id)
            ? supabase.from('hr_interview_templates').select('id, name')
                .eq('organization_id', organizationId).eq('id', iv.template_id).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
        isId(iv.template_id)
            ? supabase.from('hr_interview_questions').select('id, question_text, order_index')
                .eq('template_id', iv.template_id).order('order_index', { ascending: true }).order('id', { ascending: true }).limit(QUESTIONS_MAX + 1)
            : Promise.resolve({ data: [], error: null }),
        (() => {
            let q = supabase.from('hr_interview_responses').select('question_id, scorer_id, response_body, score, updated_at')
                .eq('interview_id', iv.id);
            if (reach.seat !== null && iv.completed_at === null) q = q.eq('scorer_id', actor.userId);
            return q.order('id', { ascending: true }).limit(ANSWERS_MAX + 1);
        })(),
        iv.completed_at !== null
            ? supabase.from('hr_interviews').select('is_recommended, overall_notes, final_score').eq('id', iv.id).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
        supabase.from('hr_interview_panel').select('user_id').eq('interview_id', iv.id).order('id', { ascending: true }).limit(PANEL_MAX + 1),
    ]);
    for (const r of [template, questions, answers, verdict, panel]) {
        if (r.error) throw new Error(`readInterviewSheet: ${(r.error as { code?: string }).code ?? 'read failed'}`);
    }
    const qs = rowsOf<{ id: number; question_text: string; order_index: number }>(questions.data);
    const as = rowsOf<{ question_id: number; scorer_id: number | null; response_body: string | null; score: number | null; updated_at: string }>(answers.data);
    const seats = rowsOf<{ user_id: number | null }>(panel.data).map((r) => r.user_id).filter(isId);
    if (qs.length > QUESTIONS_MAX || as.length > ANSWERS_MAX || seats.length > PANEL_MAX) throw new Error('readInterviewSheet: past its ceiling');
    const t = template.data as { id: number; name: string } | null;
    const v = verdict.data as { is_recommended: boolean | null; overall_notes: string | null; final_score: number | null } | null;
    return {
        id: iv.id,
        applicationId: reach.read.caseRow.id,
        scheduledAt: iv.scheduled_at,
        completedAt: iv.completed_at,
        status: iv.status,
        updatedAt: iv.updated_at,
        seat: reach.seat,
        protocol: t ? { id: t.id, name: t.name } : null,
        interviewerId: isId(iv.interviewer_id) ? iv.interviewer_id : null,
        panelIds: seats.filter((id) => id !== iv.interviewer_id),
        questions: t ? qs.map((q) => ({ id: q.id, text: q.question_text, order: q.order_index })) : [],
        answers: as.map((a) => ({ questionId: a.question_id, scorerId: a.scorer_id, text: a.response_body ?? '', score: a.score, updatedAt: a.updated_at })),
        verdict: v ? { recommended: v.is_recommended, sentence: v.overall_notes, finalScore: v.final_score } : null,
    };
}

// ── The kept v15 names, through the same gate ───────────────────────────────────

/** hr:create_interview: the case it is scheduled on, at full with write (hr:recruiter through caseAccess). */
export async function authorizeInterviewSchedule(organizationId: string, actor: CaseActor, applicationId: unknown): Promise<void> {
    assertActor('authorizeInterviewSchedule', organizationId, actor);
    if (!isCaseId(applicationId)) throw deny(CASE_WORDS.notFound, 404, 'CASE_NOT_FOUND', { fn: 'authorizeInterviewSchedule', organizationId, userId: actor.userId });
    await authorizeCase('authorizeInterviewSchedule', organizationId, applicationId, actor, { anyOf: [PEOPLE_OPS_CASEWORK_PERMISSION], level: 'full', write: true });
}
