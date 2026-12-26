// =============================================================================
// verdicts
// =============================================================================
// A verdict is an instructor's judgement of one learner on one competency. A not yet carries a note saying what it was
// based on (033's CHECK refuses one without, this refuses first, in words); a competent may carry one. A changed
// verdict replaces the earlier one under the new assessor's name. The column judges one competency for many learners at
// once, but on a dated run only those marked present or late: the absent, the excused and the unmarked are counted and
// left. Clear takes a column's verdicts back. Once a learner is recommended, or has completed, their verdicts stand:
// neither a verdict nor a Clear touches them (CANT_CLEAR, COMPLETED_STANDS).
//
// One rule decides who may be recommended: lib/academy.ts `readyToRecommend`, read here by `recommendReadiness` for
// the recommend path (lib/db/academy.ts) and the run's roster, so the grid's "Recommend N" is what the server takes.
// A withdrawn enrolment's verdicts are never read by it, by the roster or by the record; they stay in the table, and
// stand again, when the learner rejoins (069's academy_claim_seat_keep).
//
// Who may: the run's or its course's instructors, or a Learning Manager (assertHoldsRun; NOT_YOUR_RUN in words). Every
// id from the wire is asserted in this org before it is used: the run, the competency (of the run's course) and each
// enrolment (on this run); one foreign id refuses the whole batch with nothing written. Never their own enrolment
// (lib/academy.ts `isHeldOwn`; a Learning Manager is not held): one verdict is refused in words (SELF_ASSESS), a column
// or a Clear leaves it out and says so (`own`), and is refused when it names nobody else.
//
// Sign-off, a Learning Manager's: certify and complete takes the same rule (readyToRecommend, a prior recommendation
// not needed). With the award (admin:award:certification, else the escalation denial, single and bulk) the certificate
// is awarded first, a new holding or a renewal of one held, which settles every completion of the member's still owed
// it (resolved, then stamped: lib/db/certCurrency.ts), and the completion is written with its stamp (awarded_at,
// awarded_by). Without it the completion is NOT AWARDED (no stamp) and the award is owed to those who can give it
// (notices.ts oweAward), until any award of the certificate to the member settles it (award_completed here).

import { supabase, handleSupabaseError } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import {
    readyToRecommend, isHeldOwn, RUN_BATCH_MAX, CERTIFY_BATCH_MAX, VERDICT_NOTE_MAX, ACADEMY_WORDS, type AcademyAttendance, type AcademyRefusal,
} from '../../academy.js';
import type { AcademyEnrollmentStatus, AcademyOutcomeVerdict } from '../../../types.js';
import {
    loadEnrollmentInOrg, loadSessionInOrg, loadCourseInOrg, outcomeCourseInOrg, holdsRun, assertHoldsRun, academyRefusal, recordGone, wireId,
    type EnrollmentGuard,
} from './guards.js';
import { signalAcademy } from './signal.js';
import { tellNotYet, tellCompleted, resolveRecommended, oweAward } from './notices.js';
import { awardCertification } from '../system.js';
import { chunksOf } from '../exactReads.js';
import { runChunked, REORDER_CONCURRENCY } from '../reorder.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.academy.verdicts' });

/** Rows per read here, well under PostgREST's 1,000-row cut. */
const PAGE = 500;
const ACTIVE: readonly string[] = ['enrolled', 'in_progress'];
/** On a dated run the column assesses only these. */
const THERE: readonly string[] = ['present', 'late'];

function req(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return organizationId;
}

// ── The recommend rule, read once for every path ─────────────────────────────

/** What `readyToRecommend` reads of one enrolment (its verdicts are read here). */
export interface RecommendRow { id: string; status: string; recommendedAt: string | null; attendance: string | null }

/** The course's required competencies (the course asserted in-org by the caller). A failed read throws. */
async function requiredOutcomeIds(courseId: string): Promise<number[]> {
    const { data, error } = await supabase.from('academy_outcomes').select('id, required')
        .eq('course_id', courseId).order('id', { ascending: true }).limit(PAGE);
    handleSupabaseError({ error, message: 'Failed to read the course\'s competencies' });
    return ((data ?? []) as Array<{ id: number; required: boolean | null }>).filter((o) => o.required !== false).map((o) => o.id);
}

/**
 * Which of `rows` (enrolments of one course's run, asserted in-org by the caller) a recommendation would be accepted for:
 * lib/academy.ts `readyToRecommend`, the one rule. Verdicts are read only for a row that could be ready (on the run, not
 * recommended, not marked absent), so a withdrawn enrolment's verdicts are never read; each read is the competent
 * verdicts on required competencies of at most PAGE / required rows, so it is never cut. A failed read throws.
 */
export async function recommendReadiness(courseId: string, rows: readonly RecommendRow[]): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    if (rows.length === 0) return out;
    const required = await requiredOutcomeIds(courseId);
    const candidates = rows.filter((r) => ACTIVE.includes(r.status) && r.recommendedAt === null && r.attendance !== 'absent').map((r) => r.id);
    const isCandidate = new Set(candidates);
    const competent = new Map<string, Array<{ outcomeId: number; verdict: AcademyOutcomeVerdict }>>();
    if (required.length > 0) {
        for (const chunk of chunksOf(candidates, Math.max(1, Math.min(100, Math.floor(PAGE / required.length))))) {
            const { data, error } = await supabase.from('academy_outcome_results').select('enrollment_id, outcome_id')
                .in('enrollment_id', chunk).in('outcome_id', required).eq('verdict', 'competent')
                .order('enrollment_id', { ascending: true }).limit(PAGE);
            handleSupabaseError({ error, message: 'Failed to read the verdicts' });
            for (const v of (data ?? []) as Array<{ enrollment_id: string; outcome_id: number }>) {
                const list = competent.get(v.enrollment_id) ?? [];
                list.push({ outcomeId: v.outcome_id, verdict: 'competent' });
                competent.set(v.enrollment_id, list);
            }
        }
    }
    for (const r of rows) {
        out.set(r.id, readyToRecommend({
            status: r.status as AcademyEnrollmentStatus,
            recommendedAt: r.recommendedAt,
            attendance: (r.attendance ?? null) as AcademyAttendance | null,
            verdicts: isCandidate.has(r.id) ? competent.get(r.id) ?? [] : [],
        }, required));
    }
    return out;
}

// ── What a verdict says ──────────────────────────────────────────────────────

/** A verdict from the wire, refused unless one of the two. */
function verdictOf(organizationId: string, raw: unknown): AcademyOutcomeVerdict {
    if (raw === 'competent' || raw === 'not_yet_competent') return raw;
    throw academyRefusal(organizationId, 'BAD_VALUE', {});
}

/**
 * A verdict's note from the wire: null when none is given (absent, empty or blank); a string kept as typed less its
 * outer whitespace (JavaScript's trim() set, which is NOTE_BLANK_CLASS, so what is left passes 033's CHECK), at most
 * VERDICT_NOTE_MAX characters (refused in words, never cut). A not yet with none is refused (NOT_YET_NEEDS_NOTE).
 */
function noteFor(organizationId: string, verdict: AcademyOutcomeVerdict, raw: unknown): string | null {
    if (raw !== undefined && raw !== null && typeof raw !== 'string') throw academyRefusal(organizationId, 'BAD_VALUE', {});
    const note = typeof raw === 'string' ? raw.trim() : '';
    if ([...note].length > VERDICT_NOTE_MAX) throw academyRefusal(organizationId, 'NOTE_TOO_LONG', {});
    if (verdict === 'not_yet_competent' && note === '') throw academyRefusal(organizationId, 'NOT_YET_NEEDS_NOTE', {});
    return note === '' ? null : note;
}

/** Enrolment ids from the wire: a list of non-empty strings, each once, at most RUN_BATCH_MAX (refused, never cut). */
function enrolmentIdsOf(organizationId: string, raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string' || id.length === 0)) throw academyRefusal(organizationId, 'BAD_VALUE', {});
    const ids = [...new Set(raw as string[])];
    if (ids.length > RUN_BATCH_MAX) throw academyRefusal(organizationId, 'TOO_MANY', {}, `Too many at once: at most ${RUN_BATCH_MAX}.`);
    return ids;
}

/** A competency's title, read through its course's org (the caller asserted it); '' when it cannot be read. */
async function competencyTitle(outcomeId: number): Promise<string> {
    const { data } = await supabase.from('academy_outcomes').select('title').eq('id', outcomeId).maybeSingle();
    return (data as { title?: string } | null)?.title ?? '';
}

/** The competency, asserted in this org and on the run's course (a foreign or another course's one: the opaque denial). */
async function outcomeOfRun(organizationId: string, rawOutcomeId: unknown, courseId: string, fields: Record<string, string | number>): Promise<number> {
    const outcomeId = wireId(organizationId, 'outcomeId', rawOutcomeId);
    const outcomeCourse = await outcomeCourseInOrg(organizationId, outcomeId);
    if (outcomeCourse !== courseId) {
        throw new SecurityDenial('Outcome does not belong to this enrolment.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, outcomeId, ...fields } });
    }
    return outcomeId;
}

/** What a column or a Clear reads of each enrolment it names, all asserted on this run in this org. */
interface RunRow { id: string; student_id: number; status: string; recommended_at: string | null; attendance: string | null }

/** Each named enrolment on this run, in this org; one that is not (foreign, missing, another run's) refuses them all. */
async function rowsOnRun(organizationId: string, sessionId: string, ids: readonly string[]): Promise<RunRow[]> {
    const rows: RunRow[] = [];
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('academy_enrollments').select('id, student_id, status, recommended_at, attendance')
            .eq('organization_id', organizationId).eq('session_id', sessionId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the learners' });
        rows.push(...((data ?? []) as RunRow[]));
    }
    const found = new Set(rows.map((r) => r.id));
    const stranger = ids.find((id) => !found.has(id));
    if (stranger !== undefined) {
        throw new SecurityDenial('Enrolment does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, sessionId, enrollmentId: stranger } });
    }
    return rows;
}

/** A learner's verdicts stand once recommended or completed: the refusal for one, or null when they can still change. */
function standing(organizationId: string, r: { status: string; recommended_at: string | null; id: string }) {
    if (r.recommended_at !== null) return academyRefusal(organizationId, 'CANT_CLEAR', { enrollmentId: r.id });
    if (r.status === 'completed') return academyRefusal(organizationId, 'COMPLETED_STANDS', { enrollmentId: r.id });
    return null;
}

/** The rows a column or a Clear may touch: all but the actor's own held one. SELF_ASSESS when it names nobody else. */
function notOwn(organizationId: string, sessionId: string, rows: readonly RunRow[], actorUserId: number, canManage: boolean): RunRow[] {
    const others = rows.filter((r) => !isHeldOwn(r.student_id, actorUserId, canManage));
    if (others.length === 0) throw academyRefusal(organizationId, 'SELF_ASSESS', { sessionId, userId: actorUserId });
    return others;
}

/** Each not yet just recorded tells its learner, best-effort (a notice never fails the act). */
async function tellEachNotYet(organizationId: string, a: { sessionId: string; courseId: string; outcomeId: number; rows: ReadonlyArray<{ id: string; studentId: number }>; actorUserId: number }): Promise<void> {
    if (a.rows.length === 0) return;
    const competency = await competencyTitle(a.outcomeId).catch(() => '');
    if (!competency) { log.warn('academy: a not yet\'s competency could not be named; nobody told', { organizationId, outcomeId: a.outcomeId }); return; }
    await runChunked(a.rows, REORDER_CONCURRENCY, (r) => tellNotYet(organizationId, {
        enrollmentId: r.id, sessionId: a.sessionId, courseId: a.courseId, studentId: r.studentId, competency, actorUserId: a.actorUserId,
    }));
}

// ── One verdict ──────────────────────────────────────────────────────────────

/**
 * One learner judged on one competency (`academy:assess_outcome`). Refused in words: a not yet with no note, a note over
 * 1,000 characters, the actor's own enrolment (SELF_ASSESS, a Learning Manager's excepted), a learner recommended or
 * completed (their verdicts stand), a withdrawn enrolment (the one 404).
 */
export async function assessOutcome(
    organizationId: string, enrollmentId: string, rawOutcomeId: number, rawVerdict: AcademyOutcomeVerdict,
    actorUserId: number, canManage: boolean, rawNote?: unknown,
): Promise<void> {
    const org = req(organizationId, 'assessOutcome');
    const verdict = verdictOf(org, rawVerdict);
    const note = noteFor(org, verdict, rawNote);
    const outcomeId = wireId(org, 'outcomeId', rawOutcomeId);
    const [enr, courseId] = await Promise.all([loadEnrollmentInOrg(org, enrollmentId), outcomeCourseInOrg(org, outcomeId)]);
    const session = await loadSessionInOrg(org, enr.sessionId);
    if (session.courseId !== courseId) throw new SecurityDenial('Outcome does not belong to this enrolment.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, enrollmentId, outcomeId } });
    if (!canManage && !(await holdsRun(enr.sessionId, courseId, actorUserId))) {
        throw academyRefusal(org, 'NOT_YOUR_RUN', { enrollmentId, outcomeId, userId: actorUserId });
    }
    if (isHeldOwn(enr.studentId, actorUserId, canManage)) throw academyRefusal(org, 'SELF_ASSESS', { enrollmentId, outcomeId, userId: actorUserId });
    if (enr.status === 'withdrawn') throw recordGone(org, { enrollmentId });
    const stands = standing(org, { id: enrollmentId, status: enr.status, recommended_at: enr.recommendedAt });
    if (stands) throw stands;
    // Single upsert on the (enrolment, outcome) unique key: a changed verdict replaces the earlier one, its note with it.
    const { error } = await supabase.from('academy_outcome_results').upsert(
        { enrollment_id: enrollmentId, outcome_id: outcomeId, verdict, note, assessed_by: actorUserId, assessed_at: new Date().toISOString() },
        { onConflict: 'enrollment_id,outcome_id' },
    );
    handleSupabaseError({ error, message: 'Failed to assess outcome' });
    signalAcademy(org, { kind: 'enrolment', enrollmentId, sessionId: enr.sessionId });
    if (verdict === 'not_yet_competent') {
        await tellEachNotYet(org, { sessionId: enr.sessionId, courseId, outcomeId, rows: [{ id: enrollmentId, studentId: enr.studentId }], actorUserId });
    }
}

// ── The column ───────────────────────────────────────────────────────────────

export interface ColumnInput { sessionId: string; outcomeId: unknown; verdict: unknown; note?: unknown; enrollmentIds: unknown }

/**
 * One competency judged for many learners of one run (`academy:assess_outcomes_bulk`, at most 200). On a dated run only
 * the learners marked present or late are assessed; the rest are counted (`notPresent`) and left. A learner
 * recommended, completed or withdrawn is counted (`standing`) and left. The actor's own is left out and counted alone
 * (`own`). A not yet needs its note, one for the column.
 */
export async function assessOutcomesBulk(organizationId: string, input: ColumnInput, actorUserId: number, canManage: boolean): Promise<{ assessed: number; notPresent: number; standing: number; own: number }> {
    const org = req(organizationId, 'assessOutcomesBulk');
    const verdict = verdictOf(org, input.verdict);
    const note = noteFor(org, verdict, input.note);
    const ids = enrolmentIdsOf(org, input.enrollmentIds);
    const session = await assertHoldsRun(org, input.sessionId, actorUserId, canManage);
    const outcomeId = await outcomeOfRun(org, input.outcomeId, session.courseId, { sessionId: input.sessionId });
    if (ids.length === 0) return { assessed: 0, notPresent: 0, standing: 0, own: 0 };
    const rows = notOwn(org, input.sessionId, await rowsOnRun(org, input.sessionId, ids), actorUserId, canManage);
    const open = rows.filter((r) => ACTIVE.includes(r.status) && r.recommended_at === null);
    const there = session.isImplicit ? open : open.filter((r) => r.attendance !== null && THERE.includes(r.attendance));
    const assessedAt = new Date().toISOString();
    for (const chunk of chunksOf(there)) {
        const { error } = await supabase.from('academy_outcome_results').upsert(
            chunk.map((r) => ({ enrollment_id: r.id, outcome_id: outcomeId, verdict, note, assessed_by: actorUserId, assessed_at: assessedAt })),
            { onConflict: 'enrollment_id,outcome_id' },
        );
        handleSupabaseError({ error, message: 'Failed to assess the column' });
    }
    signalAcademy(org, { kind: 'run', sessionId: input.sessionId });
    if (verdict === 'not_yet_competent') {
        await tellEachNotYet(org, { sessionId: input.sessionId, courseId: session.courseId, outcomeId, rows: there.map((r) => ({ id: r.id, studentId: r.student_id })), actorUserId });
    }
    return { assessed: there.length, notPresent: open.length - there.length, standing: rows.length - open.length, own: ids.length - rows.length };
}

// ── Clear ────────────────────────────────────────────────────────────────────

export interface ClearInput { sessionId: string; outcomeId: unknown; enrollmentIds: unknown }

/**
 * A column's verdicts taken back for the named learners of one run (`academy:clear_outcomes`, at most 200). Refused,
 * nothing cleared, when any of them is recommended (CANT_CLEAR) or completed (COMPLETED_STANDS); a withdrawn one is
 * left (its verdicts are read nowhere while it is withdrawn, and stand when it rejoins). The actor's own is left out
 * first, whatever its state (`own`). Returns how many verdicts went.
 */
export async function clearOutcomes(organizationId: string, input: ClearInput, actorUserId: number, canManage: boolean): Promise<{ cleared: number; own: number }> {
    const org = req(organizationId, 'clearOutcomes');
    const ids = enrolmentIdsOf(org, input.enrollmentIds);
    const session = await assertHoldsRun(org, input.sessionId, actorUserId, canManage);
    const outcomeId = await outcomeOfRun(org, input.outcomeId, session.courseId, { sessionId: input.sessionId });
    if (ids.length === 0) return { cleared: 0, own: 0 };
    const rows = notOwn(org, input.sessionId, await rowsOnRun(org, input.sessionId, ids), actorUserId, canManage);
    for (const r of rows) {
        const stands = standing(org, r);
        if (stands) throw stands;
    }
    const clearable = rows.filter((r) => ACTIVE.includes(r.status)).map((r) => r.id);
    let cleared = 0;
    for (const chunk of chunksOf(clearable)) {
        const { data, error } = await supabase.from('academy_outcome_results').delete()
            .eq('outcome_id', outcomeId).in('enrollment_id', chunk).select('id');
        handleSupabaseError({ error, message: 'Failed to clear the verdicts' });
        cleared += (data ?? []).length;
    }
    signalAcademy(org, { kind: 'run', sessionId: input.sessionId });
    return { cleared, own: ids.length - rows.length };
}

// ── Sign-off: certify and complete, the bulk certify, a completion awarded later ──

/** What certifying one enrolment did: awarded, completed NOT AWARDED, completed (its course awards nothing), or nothing (already completed). */
export type CertifyOutcome = 'awarded' | 'not_awarded' | 'completed' | 'already';

/** One row of the bulk certify: what it did, or why it was refused (in words). */
export type CertifyRowResult = { enrollmentId: string; outcome: CertifyOutcome } | { enrollmentId: string; refused: AcademyRefusal; words: string };

/** `award` from the wire: a boolean, or absent where `absent` gives its meaning (the single path: v15's certify awards). */
function awardOf(organizationId: string, raw: unknown, absent: boolean | null): boolean {
    if (raw === true || raw === false) return raw;
    if (raw === undefined && absent !== null) return absent;
    throw academyRefusal(organizationId, 'BAD_VALUE', {});
}

/** Awarding a course's certificate without admin:award:certification: the escalation denial (one audit record). */
function awardDenied(organizationId: string, fields: Record<string, string | number>): SecurityDenial {
    return new SecurityDenial('Awarding this course’s certification requires the Award Certification permission.', {
        auditEvent: 'authz.escalation.denied', fields: { organizationId, ...fields },
    });
}

/** One enrolment as sign-off reads it: the enrolment, its course and the certificate the course awards. */
interface SignOff { enr: EnrollmentGuard; courseId: string; certificationId: number | null }

/** The enrolment, its run and its course, each asserted in this org (a foreign or missing id is the opaque denial). */
async function signOffOf(organizationId: string, enrollmentId: string): Promise<SignOff> {
    const enr = await loadEnrollmentInOrg(organizationId, enrollmentId);
    const session = await loadSessionInOrg(organizationId, enr.sessionId);
    const course = await loadCourseInOrg(organizationId, session.courseId);
    return { enr, courseId: course.id, certificationId: course.certificationId };
}

interface SignOffRow { id: string; session_id: string; student_id: number; status: string; recommended_at: string | null; attendance: string | null }

/** Each named enrolment, its run and its course, in this org, in the order named; one that is not refuses them all. */
async function signOffsOf(organizationId: string, ids: readonly string[]): Promise<SignOff[]> {
    const deny = (enrollmentId: string) => new SecurityDenial('Enrolment does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, enrollmentId } });
    const { data: enrRows, error } = await supabase.from('academy_enrollments').select('id, session_id, student_id, status, recommended_at, attendance')
        .eq('organization_id', organizationId).in('id', [...ids]).order('id', { ascending: true }).limit(ids.length);
    handleSupabaseError({ error, message: 'Failed to read the enrolments' });
    const enrs = new Map(((enrRows ?? []) as SignOffRow[]).map((e) => [e.id, e]));
    const stranger = ids.find((id) => !enrs.has(id));
    if (stranger !== undefined) throw deny(stranger);
    const sessionIds = [...new Set([...enrs.values()].map((e) => e.session_id))];
    const { data: sessRows, error: sErr } = await supabase.from('academy_sessions').select('id, course_id')
        .eq('organization_id', organizationId).in('id', sessionIds).order('id', { ascending: true }).limit(sessionIds.length);
    handleSupabaseError({ error: sErr, message: 'Failed to read the runs' });
    const courseOf = new Map(((sessRows ?? []) as Array<{ id: string; course_id: string }>).map((s) => [s.id, s.course_id]));
    const courseIds = [...new Set(courseOf.values())];
    const certOf = new Map<string, number | null>();
    if (courseIds.length > 0) {
        const { data: courseRows, error: cErr } = await supabase.from('academy_courses').select('id, certification_id')
            .eq('organization_id', organizationId).in('id', courseIds).order('id', { ascending: true }).limit(courseIds.length);
        handleSupabaseError({ error: cErr, message: 'Failed to read the courses' });
        for (const c of (courseRows ?? []) as Array<{ id: string; certification_id: number | null }>) certOf.set(c.id, c.certification_id ?? null);
    }
    return ids.map((id) => {
        const e = enrs.get(id) as SignOffRow;
        const courseId = courseOf.get(e.session_id);
        if (courseId === undefined || !certOf.has(courseId)) throw deny(id);
        return {
            enr: { id: e.id, sessionId: e.session_id, studentId: e.student_id, status: e.status, recommendedAt: e.recommended_at ?? null, attendance: e.attendance ?? null },
            courseId, certificationId: certOf.get(courseId) ?? null,
        };
    });
}

/** A certificate's name, read in this org; null when it cannot be read. */
async function certificateName(organizationId: string, certificationId: number): Promise<string | null> {
    const { data } = await supabase.from('certifications').select('name').eq('id', certificationId).eq('organization_id', organizationId).maybeSingle();
    return (data as { name?: string } | null)?.name ?? null;
}

/**
 * Certify and complete one enrolment (the award gate is the caller's). A withdrawn one is the one 404; a completed one
 * writes nothing; one `readyToRecommend` would not take is refused in words. With the award the certificate is awarded
 * FIRST (a failed award completes nothing): a new holding or a renewal, settling the member's other completions still
 * owed it, and the completion carries the stamp. This enrolment was active, so no award was owed on it and the stamp
 * hides no open row. The completion is claim-first on an active status, so two managers racing complete it, owe it and
 * tell it once.
 */
async function certifyOne(organizationId: string, s: SignOff, adminId: number, award: boolean): Promise<CertifyOutcome> {
    const { enr } = s;
    const enrollmentId = enr.id;
    if (enr.status === 'withdrawn') throw recordGone(organizationId, { enrollmentId });
    if (enr.status === 'completed') {
        await resolveRecommended(organizationId, enrollmentId, { by: 'user', userId: adminId });
        signalAcademy(organizationId, { kind: 'enrolment', enrollmentId, sessionId: enr.sessionId });
        return 'already';
    }
    const ready = await recommendReadiness(s.courseId, [{ id: enrollmentId, status: enr.status, recommendedAt: null, attendance: enr.attendance }]);
    if (ready.get(enrollmentId) !== true) {
        throw academyRefusal(organizationId, enr.attendance === 'absent' ? 'ABSENT_NOT_READY' : 'NOT_RECOMMENDABLE', { enrollmentId });
    }
    const cert = s.certificationId;
    const awarding = cert !== null && award;
    if (awarding) {
        await awardCertification(enr.studentId, cert, adminId, organizationId);
        log.info('academy certification awarded', { organizationId, studentId: enr.studentId, certId: cert, awardedBy: adminId, enrollmentId });
    }
    const now = new Date().toISOString();
    const { data: claimed, error } = await supabase.from('academy_enrollments')
        .update({ status: 'completed', certified_by: adminId, completed_at: now, ...(awarding ? { awarded_at: now, awarded_by: adminId } : {}) })
        .eq('id', enrollmentId).eq('organization_id', organizationId).in('status', [...ACTIVE])
        .select('id');
    handleSupabaseError({ error, message: 'Failed to complete enrolment' });
    // The recommendation's work is done (by this call, or by the one that beat it), named to this manager.
    await resolveRecommended(organizationId, enrollmentId, { by: 'user', userId: adminId });
    signalAcademy(organizationId, { kind: 'enrolment', enrollmentId, sessionId: enr.sessionId });
    if (((claimed ?? []) as unknown[]).length === 0) return 'already';
    if (cert !== null && !award) {
        await oweAward(organizationId, { enrollmentId, sessionId: enr.sessionId, studentId: enr.studentId, actorUserId: adminId });
        return 'not_awarded';
    }
    const certName = cert !== null ? await certificateName(organizationId, cert) : null;
    await tellCompleted(organizationId, { enrollmentId, sessionId: enr.sessionId, studentId: enr.studentId, certificateName: certName, certificationId: cert });
    return awarding ? 'awarded' : 'completed';
}

/**
 * `academy:certify_and_complete { enrollmentId, award }` (academy:manage). `award` true, or absent (v15's certify),
 * awards the course's certificate and needs admin:award:certification (else the escalation denial, nothing written);
 * false completes it NOT AWARDED and owes the award. A course awarding nothing just completes.
 */
export async function certifyAndComplete(organizationId: string, enrollmentId: string, adminId: number, canAward: boolean, rawAward?: unknown): Promise<void> {
    const org = req(organizationId, 'certifyAndComplete');
    const award = awardOf(org, rawAward, true);
    const s = await signOffOf(org, enrollmentId);
    if (award && s.certificationId !== null && !canAward) throw awardDenied(org, { enrollmentId, certId: s.certificationId });
    await certifyOne(org, s, adminId, award);
}

/**
 * `academy:certify_enrollments_bulk { enrollmentIds, award }` (academy:manage; "Certify the N selected"): the ids
 * de-duplicated, at most CERTIFY_BATCH_MAX, every one asserted in this org first (one foreign or missing id refuses them
 * all, nothing written); then the award gate over all of them (the award asked for on any course awarding a certificate
 * without admin:award:certification: the one escalation denial, nothing written); then each row through the single
 * path, one result per row in the order named, a row refused in words reported and the rest carried on.
 */
export async function certifyEnrollmentsBulk(
    organizationId: string, rawIds: unknown, rawAward: unknown, adminId: number, canAward: boolean,
): Promise<{ results: CertifyRowResult[]; completed: number; refused: number }> {
    const org = req(organizationId, 'certifyEnrollmentsBulk');
    const award = awardOf(org, rawAward, null);
    if (!Array.isArray(rawIds) || rawIds.some((id) => typeof id !== 'string' || id.length === 0)) throw academyRefusal(org, 'BAD_VALUE', {});
    const ids = [...new Set(rawIds as string[])];
    if (ids.length > CERTIFY_BATCH_MAX) throw academyRefusal(org, 'TOO_MANY', {}, `Too many at once: at most ${CERTIFY_BATCH_MAX}.`);
    if (ids.length === 0) return { results: [], completed: 0, refused: 0 };
    const rows = await signOffsOf(org, ids);
    if (award && !canAward && rows.some((r) => r.certificationId !== null)) throw awardDenied(org, { count: ids.length });
    const results: CertifyRowResult[] = [];
    for (const s of rows) {
        const enrollmentId = s.enr.id;
        try {
            results.push({ enrollmentId, outcome: await certifyOne(org, s, adminId, award) });
        } catch (err) {
            if (err instanceof RenderableDenial && err.clientCode in ACADEMY_WORDS) {
                results.push({ enrollmentId, refused: err.clientCode as AcademyRefusal, words: err.message });
            } else if (err instanceof SecurityDenial) {
                throw err;
            } else {
                log.warn('academy: one enrolment of a bulk certify failed', { organizationId: org, enrollmentId, err });
                results.push({ enrollmentId, refused: 'CERTIFY_FAILED', words: ACADEMY_WORDS.CERTIFY_FAILED.words });
            }
        }
    }
    const refused = results.filter((r) => 'refused' in r).length;
    const completed = results.filter((r) => 'outcome' in r && r.outcome !== 'already').length;
    return { results, completed, refused };
}

/**
 * `academy:award_completed { enrollmentId }` (academy:manage, and admin:award:certification here: the escalation
 * denial without it): a completion NOT AWARDED is given its certificate. The award (a new holding, or a renewal of one
 * held) settles every completion of the member's still owed it, this one among them: its owed row resolved, named to
 * the awarder, then the stamp (lib/db/certCurrency.ts settleOwedAwards). One already stamped writes nothing. Refused in
 * words on anything but a completion of a course awarding a certificate. `marked` is whether this completion now reads
 * awarded (a resolve that failed leaves it NOT AWARDED with its row open, for the next award to settle). The learner is
 * told, naming the certificate, when this call marked it.
 */
export async function awardCompleted(organizationId: string, enrollmentId: string, actorUserId: number, canAward: boolean): Promise<{ marked: boolean }> {
    const org = req(organizationId, 'awardCompleted');
    if (!canAward) throw awardDenied(org, { enrollmentId });
    const s = await signOffOf(org, enrollmentId);
    const cert = s.certificationId;
    if (s.enr.status !== 'completed' || cert === null) throw academyRefusal(org, 'NOTHING_TO_AWARD', { enrollmentId });
    const stamped = async (): Promise<boolean> => {
        const { data, error } = await supabase.from('academy_enrollments').select('awarded_at').eq('id', enrollmentId).eq('organization_id', org).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the completion' });
        return !!(data as { awarded_at?: string | null } | null)?.awarded_at;
    };
    if (await stamped()) return { marked: true };
    await awardCertification(s.enr.studentId, cert, actorUserId, org);
    const marked = await stamped();
    signalAcademy(org, { kind: 'enrolment', enrollmentId, sessionId: s.enr.sessionId });
    if (marked) {
        await tellCompleted(org, { enrollmentId, sessionId: s.enr.sessionId, studentId: s.enr.studentId, certificateName: await certificateName(org, cert), certificationId: cert });
    }
    return { marked };
}
