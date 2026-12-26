// =============================================================================
// The run side
// =============================================================================
// A dated run (never a self-paced course's implicit one, which has no date: NO_DATE) carries four facts beside each
// learner: their answer ("I'll be there" / "Can't make it", the member's own, while the run is still to start), and the
// attendance its instructors mark (present, late, absent, excused; minutes there beside present or late only, from 0 to
// 1,440, 033's CHECK refused first in words). The nudge asks the learners who have not answered, at most once a day
// (claim-first on `nudged_at`; the clock's reminder covers the rest, and confirming is not owed work). Run it again
// copies a run's title, place, capacity and live instructors into a new run with no date and no roster, closed to
// enrolment until a date is set and its switch turned on.
//
// Who may: the member answers for themselves (the dispatcher-forced userId); everything else is the run's or its
// course's instructors', or a Learning Manager's (assertHoldsRun; NOT_YOUR_RUN in words). Every id from the wire is
// asserted in this org before it is used, and one foreign enrolment refuses a whole attendance batch, nothing written.
// An instructor never marks their own attendance (lib/academy.ts `isHeldOwn`; a Learning Manager is not held).

import { supabase, handleSupabaseError } from '../common.js';
import { SecurityDenial } from '../../errors.js';
import {
    ACADEMY_RSVP, ACADEMY_ATTENDANCE, MINUTES_ATTENDANCE, PRESENT_MINUTES_MIN, PRESENT_MINUTES_MAX, NUDGE_SPACING_MS,
    RUN_BATCH_MAX, isHeldOwn, type AcademyRsvp, type AcademyAttendance,
} from '../../academy.js';
import type { AcademySession } from '../../../types.js';
import { assertHoldsRun, loadCourseInOrg, academyRefusal, recordGone, type SessionGuard } from './guards.js';
import { signalAcademy } from './signal.js';
import { tellRunNudge, liveNonClients } from './notices.js';
import { toAcademySession } from '../mappers.js';
import { chunksOf } from '../exactReads.js';
import { runChunked, REORDER_CONCURRENCY } from '../reorder.js';

/** Rows per keyset page here, well under PostgREST's 1,000-row cut. */
const PAGE = 500;
/** Runaway backstop on a keyset loop. */
const MAX_PAGES = 40;
const ACTIVE = ['enrolled', 'in_progress'];
/** A run's columns for Run it again's copy (the new run's read-back is the session list's). */
const SESSION_COLS = 'id, organization_id, course_id, title, status, starts_at, ends_at, location, capacity, enrollment_open, is_implicit, created_by, created_at, updated_at';

function req(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return organizationId;
}

/** A dated run still to happen: refused in words for the implicit run, a cancelled one, or one already started or over. */
function assertStillToStart(organizationId: string, session: { isImplicit: boolean; status: string }, sessionId: string): void {
    if (session.isImplicit) throw academyRefusal(organizationId, 'NO_DATE', { sessionId });
    if (session.status === 'cancelled') throw academyRefusal(organizationId, 'RUN_CANCELLED', { sessionId });
    if (session.status !== 'scheduled') throw academyRefusal(organizationId, 'ANSWERS_CLOSED', { sessionId });
}

// ── The member's answer ──────────────────────────────────────────────────────

/**
 * The member answers for themselves (`academy:confirm_attendance`): "I'll be there" (yes) or "Can't make it" (no), on a
 * dated run still to start that they are on. A run that is missing, in another org, or not theirs is the ONE 404. The
 * answer can change until the run starts; it tells nobody (the reminder counts the yeses).
 */
export async function confirmAttendance(organizationId: string, sessionId: string, userId: number, rawAnswer: unknown): Promise<{ answer: AcademyRsvp }> {
    const org = req(organizationId, 'confirmAttendance');
    if (typeof rawAnswer !== 'string' || !(ACADEMY_RSVP as readonly string[]).includes(rawAnswer)) throw academyRefusal(org, 'BAD_VALUE', { sessionId });
    const answer = rawAnswer as AcademyRsvp;
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw recordGone(org, {});
    // Theirs first, so a run they are not on says nothing about itself (the one 404), whatever state it is in.
    const { data: mine, error: mineError } = await supabase.from('academy_enrollments').select('id')
        .eq('organization_id', org).eq('session_id', sessionId).eq('student_id', userId).in('status', ACTIVE).maybeSingle();
    handleSupabaseError({ error: mineError, message: 'Failed to read the run' });
    if (!mine) throw recordGone(org, { sessionId });
    const { data: run, error } = await supabase.from('academy_sessions').select('id, status, is_implicit')
        .eq('id', sessionId).eq('organization_id', org).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the run' });
    if (!run) throw recordGone(org, { sessionId });
    assertStillToStart(org, { isImplicit: run.is_implicit === true, status: run.status }, sessionId);
    const { data: answered, error: writeError } = await supabase.from('academy_enrollments')
        .update({ rsvp: answer, rsvp_at: new Date().toISOString() })
        .eq('organization_id', org).eq('session_id', sessionId).eq('student_id', userId).in('status', ACTIVE)
        .select('id');
    handleSupabaseError({ error: writeError, message: 'Failed to save your answer' });
    if (((answered ?? []) as unknown[]).length === 0) throw recordGone(org, { sessionId });
    signalAcademy(org, { kind: 'run', sessionId });
    return { answer };
}

// ── Attendance ───────────────────────────────────────────────────────────────

/** One learner's mark: a word (or null to take it back), and minutes there beside present or late only. */
interface AttendanceEntry { enrollmentId: string; attendance: AcademyAttendance | null; minutes: number | null }

/** The entries from the wire, each checked; refused whole, in words, on the first that is not right (never cut). */
function entriesOf(organizationId: string, sessionId: string, raw: unknown): AttendanceEntry[] {
    if (!Array.isArray(raw)) throw academyRefusal(organizationId, 'BAD_VALUE', { sessionId });
    if (raw.length > RUN_BATCH_MAX) throw academyRefusal(organizationId, 'TOO_MANY', { sessionId }, `Too many at once: at most ${RUN_BATCH_MAX}.`);
    const seen = new Set<string>();
    return raw.map((e: unknown) => {
        const o = (e ?? {}) as { enrollmentId?: unknown; attendance?: unknown; minutes?: unknown };
        if (typeof o.enrollmentId !== 'string' || o.enrollmentId.length === 0 || seen.has(o.enrollmentId)) throw academyRefusal(organizationId, 'BAD_VALUE', { sessionId });
        seen.add(o.enrollmentId);
        const attendance = o.attendance === null || o.attendance === undefined ? null : o.attendance;
        if (attendance !== null && (typeof attendance !== 'string' || !(ACADEMY_ATTENDANCE as readonly string[]).includes(attendance))) {
            throw academyRefusal(organizationId, 'BAD_VALUE', { sessionId });
        }
        const minutes = o.minutes === null || o.minutes === undefined ? null : o.minutes;
        if (minutes !== null) {
            const fits = typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= PRESENT_MINUTES_MIN && minutes <= PRESENT_MINUTES_MAX;
            if (!fits || attendance === null || !MINUTES_ATTENDANCE.includes(attendance as AcademyAttendance)) {
                throw academyRefusal(organizationId, 'MINUTES_BESIDE_PRESENT', { sessionId });
            }
        }
        return { enrollmentId: o.enrollmentId, attendance: attendance as AcademyAttendance | null, minutes: minutes as number | null };
    });
}

/**
 * The run's instructors mark attendance (`academy:set_attendance`, at most 200 entries): present, late, absent or
 * excused, with minutes beside present or late; null takes a mark back. Every enrolment is asserted on this run in this
 * org first (one that is not refuses them all, nothing written); a withdrawn learner is left unmarked and counted. The
 * actor's own is left out and counted alone (`own`), and refused in words (SELF_ATTENDANCE) when nobody else is named.
 * Refused on the implicit run (NO_DATE) and a cancelled one. This run's facts only: it reads nothing of others.
 */
export async function setAttendance(organizationId: string, sessionId: string, rawEntries: unknown, actorUserId: number, canManage: boolean): Promise<{ marked: number; skipped: number; own: number }> {
    const org = req(organizationId, 'setAttendance');
    const entries = entriesOf(org, sessionId, rawEntries);
    const session = await assertHoldsRun(org, sessionId, actorUserId, canManage);
    if (session.isImplicit) throw academyRefusal(org, 'NO_DATE', { sessionId });
    if (session.status === 'cancelled') throw academyRefusal(org, 'RUN_CANCELLED', { sessionId });
    if (entries.length === 0) return { marked: 0, skipped: 0, own: 0 };
    const status = new Map<string, string>();
    const heldOwn = new Set<string>();
    for (const chunk of chunksOf(entries.map((e) => e.enrollmentId))) {
        const { data, error } = await supabase.from('academy_enrollments').select('id, student_id, status')
            .eq('organization_id', org).eq('session_id', sessionId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the learners' });
        for (const r of (data ?? []) as Array<{ id: string; student_id: number; status: string }>) {
            status.set(r.id, r.status);
            if (isHeldOwn(r.student_id, actorUserId, canManage)) heldOwn.add(r.id);
        }
    }
    const stranger = entries.find((e) => !status.has(e.enrollmentId));
    if (stranger) {
        throw new SecurityDenial('Enrolment does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, sessionId, enrollmentId: stranger.enrollmentId } });
    }
    const others = entries.filter((e) => !heldOwn.has(e.enrollmentId));
    if (others.length === 0) throw academyRefusal(org, 'SELF_ATTENDANCE', { sessionId, userId: actorUserId });
    const markable = others.filter((e) => status.get(e.enrollmentId) !== 'withdrawn');
    const at = new Date().toISOString();
    const written = await runChunked(markable, REORDER_CONCURRENCY, async (e) => {
        const { data, error } = await supabase.from('academy_enrollments').update(e.attendance === null
            ? { attendance: null, attendance_at: null, attendance_by: null, present_minutes: null }
            : { attendance: e.attendance, attendance_at: at, attendance_by: actorUserId, present_minutes: e.minutes })
            .eq('id', e.enrollmentId).eq('organization_id', org).eq('session_id', sessionId).neq('status', 'withdrawn')
            .select('id');
        handleSupabaseError({ error, message: 'Failed to mark attendance' });
        return ((data ?? []) as unknown[]).length;
    });
    const marked = written.reduce((n, c) => n + c, 0);
    signalAcademy(org, { kind: 'run', sessionId });
    return { marked, skipped: others.length - marked, own: entries.length - others.length };
}

// ── The nudge ────────────────────────────────────────────────────────────────

/** The run's learners still on it who have not answered, keyset-paged on id to an EMPTY page. A failed read throws. */
async function silentLearners(organizationId: string, sessionId: string): Promise<number[]> {
    const out: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('silentLearners: the listing did not end');
        let q = supabase.from('academy_enrollments').select('id, student_id')
            .eq('organization_id', organizationId).eq('session_id', sessionId).in('status', ACTIVE).is('rsvp', null);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read who has not answered' });
        const rows = (data ?? []) as Array<{ id: string; student_id: number }>;
        if (rows.length === 0) break;
        out.push(...rows.map((r) => r.student_id));
        cursor = rows[rows.length - 1].id;
    }
    return out;
}

/**
 * The run's instructors ask the learners who have not answered (`academy:nudge_unconfirmed`), at most once a day per
 * run: claim-first on `nudged_at` (null, or older than a day), so two instructors pressing at once nudge once and the
 * second is refused (NUDGED). A dated run still to start only. Returns how many were told (live, never a Client).
 */
export async function nudgeUnconfirmed(organizationId: string, sessionId: string, actorUserId: number, canManage: boolean): Promise<{ nudged: number }> {
    const org = req(organizationId, 'nudgeUnconfirmed');
    const session = await assertHoldsRun(org, sessionId, actorUserId, canManage);
    assertStillToStart(org, session, sessionId);
    const now = Date.now();
    const { data: claimed, error } = await supabase.from('academy_sessions')
        .update({ nudged_at: new Date(now).toISOString() })
        .eq('id', sessionId).eq('organization_id', org).eq('status', 'scheduled')
        .or(`nudged_at.is.null,nudged_at.lt."${new Date(now - NUDGE_SPACING_MS).toISOString()}"`)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to nudge' });
    if (((claimed ?? []) as unknown[]).length === 0) throw academyRefusal(org, 'NUDGED', { sessionId });
    const [course, learners] = await Promise.all([loadCourseInOrg(org, session.courseId), silentLearners(org, sessionId)]);
    const nudged = await tellRunNudge(org, { sessionId, courseId: course.id, courseTitle: course.title, learners, actorUserId });
    signalAcademy(org, { kind: 'run', sessionId });
    return { nudged };
}

// ── Run it again ─────────────────────────────────────────────────────────────

/**
 * A new run of the same course (`academy:clone_session`): this run's title, place and capacity, and its instructors who
 * are still live members and not Clients, with the actor among them; no date, no roster, closed to enrolment (an
 * instructor sets the date and switches it on, which tells the watchers). The course must still be published and run on
 * dates (a self-paced course has no dated runs: NO_DATE).
 */
export async function cloneSession(organizationId: string, sessionId: string, actorUserId: number, canManage: boolean): Promise<AcademySession> {
    const org = req(organizationId, 'cloneSession');
    const source: SessionGuard = await assertHoldsRun(org, sessionId, actorUserId, canManage);
    if (source.isImplicit) throw academyRefusal(org, 'NO_DATE', { sessionId });
    const course = await loadCourseInOrg(org, source.courseId);
    if (course.status !== 'published') throw academyRefusal(org, 'COURSE_NOT_RUNNING', { sessionId });
    if (course.delivery === 'self_paced') throw academyRefusal(org, 'NO_DATE', { sessionId });
    const { data: from, error: readError } = await supabase.from('academy_sessions').select('title, location, capacity')
        .eq('id', sessionId).eq('organization_id', org).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Failed to read the run' });
    if (!from) throw recordGone(org, { sessionId });
    const { data: instr, error: instrError } = await supabase.from('academy_session_instructors').select('user_id')
        .eq('session_id', sessionId).order('user_id', { ascending: true }).limit(PAGE);
    handleSupabaseError({ error: instrError, message: 'Failed to read the run\'s instructors' });
    const keep = await liveNonClients(org, ((instr ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
    const { data: made, error } = await supabase.from('academy_sessions').insert({
        organization_id: org, course_id: source.courseId, title: from.title, status: 'scheduled',
        starts_at: null, ends_at: null, location: from.location ?? null, capacity: from.capacity ?? null,
        enrollment_open: false, created_by: actorUserId,
    }).select(SESSION_COLS).single();
    handleSupabaseError({ error, message: 'Failed to run it again' });
    if (!made) throw new Error('Failed to run it again');
    const instructors = [...new Set([...keep, actorUserId])];
    const { error: copyError } = await supabase.from('academy_session_instructors').insert(
        instructors.map((userId) => ({ session_id: made.id, user_id: userId, assigned_by: actorUserId })),
    );
    if (copyError && copyError.code !== '23505') handleSupabaseError({ error: copyError, message: 'Failed to copy the run\'s instructors' });
    signalAcademy(org, { kind: 'run', sessionId: made.id });
    return toAcademySession(made);
}
