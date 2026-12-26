// =============================================================================
// Every Academy notice and every resolve, the one module
// =============================================================================
// Every Academy notice goes through notify() from here: source `academy`, generic words with a link built by
// lib/academyLinks.ts (each type opens its record, or the page its owed work is done on), category `about_me` for the
// learner and `work` for staff. No note, reason, message, amount or member's name in a body or a push: the course
// title is the only word that varies, and a count where staff need one. The actor is never told of their own act;
// nothing goes to a withdrawn learner; nothing goes to a member who is gone or on the system Client ROLE ID (send()
// re-reads every named audience, so a departed author, or a member moved to the Client role with an ask still open,
// hears nothing); a notice never fails the act that caused it (each send and each resolve is best-effort and logged).
//
// The owed types, each written ONLY together with every path that resolves it: academy_request an ask for a place;
// owed by the run's and the course's instructors who can decide it (live.
//                        never a Client, holding academy:instruct, the gate on deciding; none: academy:manage), subject
//                        the request. Resolved by the decision (decideEnrollmentRequest), the member withdrawing it
//                        (withdrawEnrollmentRequest), the run finishing or cancelled (setSessionStatus), the course
//                        deleted (deleteCourse), the course archived (setCourseArchived) and the member gone (gone.ts).
//                        An ask closed undecided tells its member `academy_request_closed`. academy_recommended a
//                        learner recommended for certification; owed by academy:manage less the recommender, subject the
//                        enrolment, one per enrolment on the single and the bulk path alike. Resolved by certify and
//                        complete, both withdraws, the course deleted, the course archived and the member gone.
//                        academy_course_review a course submitted for review; owed by academy:manage less the submitter,
//                        subject the course. Written on submit (submitCourseForApproval) and resolved by approve and
//                        return (the decider), archive and delete (`system:closed`), and no other way: a course in
//                        review is frozen. academy_award_owed a completion NOT AWARDED; owed by the holders of
//                        admin:award:certification less the completer, subject the enrolment. Written only by certify
//                        and complete without the award, single and bulk. Resolved by any award of the certificate to
//                        the member, which resolves the row and then stamps the enrolment (lib/db/certCurrency.ts
//                        settleOwedAwards): the Academy's award_completed and a later academy award, Admin's single and
//                        bulk award; by the certificate deleted, the course's certificate relinked or cleared and the
//                        course deleted (deleteCourse), each `system:closed` before the change; by the completion
//                        withdrawn, single and bulk (`system:withdrawn`, before the flip and again after it; oweAward
//                        reads the enrolment again after its write, stillOwed); and by the member gone. Two owed types
//                        can ride one enrolment (recommended, then award owed), so every resolve here names its type.

import { supabase, getSystemRoles, handleSupabaseError } from '../common.js';
import { notify, resolveNotifications } from '../notifications.js';
import { usersHoldingPermission, userHoldsPermission, HOLDER_CAP_MAX } from '../permissionHolders.js';
import { chunksOf } from '../exactReads.js';
import { runChunked, REORDER_CONCURRENCY } from '../reorder.js';
import { log as baseLog } from '../../log.js';
import type { NotificationCategory, NotificationKind, ResolvedBy } from '../../notificationSpine.js';
import { academyCourseLink, academyEnrolmentLink, academyPageLink, academyRunLink, memberAwardLink } from '../../academyLinks.js';

const log = baseLog.child({ module: 'db.academy.notices' });

export const ACADEMY_SOURCE = 'academy' as const;
/**
 * Where each notice opens (lib/academyLinks.ts; every link one the address parser reads back to a mounted page or record,
 * tests/academyNoticeLinks.test.ts). A notice about a course opens the course page (its way in), an author's its Build; one
 * about an enrolment opens the player; owed work opens the page it is done on (an ask on Instruction, or on Sign-off when it
 * falls to the Learning Managers; a recommendation on Sign-off, and an award owed on Sign-off for a Learning Manager or, for
 * an awarder who cannot open Sign-off, on the learner's record where the award is given); an answer still to give or an ask's
 * outcome opens Learning (its dates and its asks); a run's reminder to its instructors opens the run.
 */
export const ACADEMY_NOTICE_LINKS = {
    course: (courseId: string) => academyCourseLink(courseId),
    build: (courseId: string) => academyCourseLink(courseId, 'build'),
    enrolment: (enrollmentId: string) => academyEnrolmentLink(enrollmentId),
    run: (sessionId: string) => academyRunLink(sessionId),
    learning: () => academyPageLink('learning'),
    instruction: () => academyPageLink('instruction'),
    signoff: () => academyPageLink('signoff'),
    awardOnRecord: (memberId: number) => memberAwardLink(memberId),
} as const;

/** The most people one Academy notice is routed to. */
export const ACADEMY_NOTIFY_CAP = 500;
/** Rows per keyset page on the module's own reads here (well under PostgREST's 1,000-row cut). */
const PAGE = 500;
/** Runaway backstop on a keyset loop: 40 pages of 500. */
const MAX_PAGES = 40;

/** How each type is sent. `push: false` is bell only. */
export const ACADEMY_NOTICES = {
    academy_enrolled:          { kind: 'fyi',    category: 'about_me', push: false },
    academy_request:           { kind: 'action', category: 'work',     push: false },
    academy_request_approved:  { kind: 'fyi',    category: 'about_me', push: false },
    academy_request_denied:    { kind: 'fyi',    category: 'about_me', push: false },
    academy_request_closed:    { kind: 'fyi',    category: 'about_me', push: false },
    academy_recommended:       { kind: 'action', category: 'work',     push: false },
    academy_completed:         { kind: 'fyi',    category: 'about_me', push: true },
    academy_course_approved:   { kind: 'fyi',    category: 'about_me', push: false },
    academy_course_rejected:   { kind: 'fyi',    category: 'work',     push: false },
    academy_run_soon:          { kind: 'fyi',    category: 'about_me', push: true },
    academy_award_owed:        { kind: 'action', category: 'work',     push: false },
    academy_course_review:     { kind: 'action', category: 'work',     push: false },
    academy_intake_open:       { kind: 'fyi',    category: 'about_me', push: false },
    academy_run_nudge:         { kind: 'fyi',    category: 'about_me', push: false },
    academy_run_cancelled:     { kind: 'fyi',    category: 'about_me', push: false },
    academy_not_yet:           { kind: 'fyi',    category: 'about_me', push: false },
    academy_completed_unawarded: { kind: 'fyi',  category: 'about_me', push: false },
} as const satisfies Record<string, { kind: NotificationKind; category: NotificationCategory; push: boolean }>;
export type AcademyNoticeType = keyof typeof ACADEMY_NOTICES;

/** The words of every type. Only the course title (and, for staff, a count) varies; never a name, note or reason. */
export const ACADEMY_NOTICE_WORDS = {
    academy_enrolled: { title: 'Enrolled in a course', body: (course: string) => `You're enrolled in ${course}.` },
    academy_request: { title: 'Someone asked to join a course', body: (course: string) => `A member has asked for a place on ${course}.` },
    academy_request_approved: { title: 'You have a place', body: (course: string) => `You have been given a place on ${course}.` },
    academy_request_denied: { title: 'Request declined', body: (course: string) => `Your request for a place on ${course} was declined.` },
    academy_request_closed: { title: 'Request closed', body: (course: string) => `Your request for a place on ${course} was closed before a decision.` },
    academy_recommended: { title: 'Ready for certification', body: (course: string) => `A student has been recommended for certification in ${course}.` },
    academy_completed: {
        title: 'Course completed',
        body: (course: string, certificate: string | null) => certificate
            ? `You've completed ${course} and earned the ${certificate} certification.`
            : `You've completed ${course}.`,
    },
    academy_course_approved: {
        title: 'Course approved',
        body: (course: string, hasNote: boolean) => `${course} has been approved and published.${hasNote ? ' Your reviewer left a note.' : ''}`,
    },
    academy_course_rejected: { title: 'Course returned for revision', body: (course: string) => `${course} was returned to draft with reviewer feedback.` },
    academy_run_soon: {
        title: 'Starting soon',
        learner: (course: string) => `${course} starts within two hours.`,
        instructor: (course: string, confirmed: number, roster: number) => `${course} starts within two hours. ${confirmed} of ${roster} confirmed.`,
    },
    academy_award_owed: { title: 'A certificate to award', body: (course: string) => `A completion in ${course} is waiting for its certificate.` },
    academy_course_review: { title: 'A course to review', body: (course: string) => `${course} is waiting for review.` },
    academy_intake_open: { title: 'Enrolment is open', body: (course: string) => `${course} is taking enrolments.` },
    academy_run_nudge: { title: 'Will you be there?', body: (course: string) => `Say whether you'll be at ${course}.` },
    academy_run_cancelled: { title: 'Run cancelled', body: (course: string) => `Your run of ${course} was cancelled.` },
    // The competency's title, never the note: the learner reads what it was based on in the app.
    academy_not_yet: { title: 'A verdict is in', body: (competency: string) => `A verdict on ${competency} is in. Open your course to read it.` },
    // Completed without the award: who can issue it is on the screen, never a name here.
    academy_completed_unawarded: { title: 'Course completed', body: (course: string) => `You've completed ${course}. Its certificate is still to be issued.` },
} as const;

/** Why an ask closed undecided, an owed row ended by the system, or the member left: `system:closed`. */
export const ACADEMY_CLOSED: ResolvedBy = { by: 'system', reason: 'closed' };

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

interface Send {
    type: AcademyNoticeType;
    title: string;
    body: string;
    sourceId: string;
    metadata: Record<string, unknown>;
    /** Where it opens (ACADEMY_NOTICE_LINKS). */
    link: string;
    /** Overrides the type's category (the run reminder's staff half). */
    category?: NotificationCategory;
    excludeUserIds?: number[];
    /**
     * The ids are already the gate's answer (a permission-holder lookup, or a list this module ran through
     * liveNonClients itself): live and never a Client, so send() does not read them again. Only this module sets it.
     */
    vetted?: true;
}

/**
 * One spine call to `userIds` (deduped), less anyone gone or on the system Client ROLE ID (notify() keeps Clients in a
 * `{ users }` audience, so the filter is here, once, for every Academy notice). Best-effort: a failure is logged and
 * never thrown. Returns who was told.
 */
async function send(organizationId: string, userIds: readonly number[], s: Send): Promise<number[]> {
    const want = [...new Set(userIds)].filter(isId);
    if (want.length === 0) return [];
    const spec = ACADEMY_NOTICES[s.type];
    try {
        const ids = (s.vetted ? want : await liveNonClients(organizationId, want)).slice(0, ACADEMY_NOTIFY_CAP);
        if (ids.length === 0) return [];
        const { recipientIds } = await notify({
            organizationId,
            to: { users: ids },
            kind: spec.kind,
            category: s.category ?? spec.category,
            source: ACADEMY_SOURCE,
            sourceId: s.sourceId,
            type: s.type,
            title: s.title,
            body: s.body,
            link: s.link,
            metadata: s.metadata,
            ...(spec.push ? {} : { push: false as const }),
            ...(s.excludeUserIds && s.excludeUserIds.length > 0 ? { excludeUserIds: s.excludeUserIds } : {}),
        });
        return recipientIds;
    } catch (err) {
        log.warn('an academy notice failed', { organizationId, type: s.type, err });
        return [];
    }
}

/** Resolve one subject's open rows of the named owed types, every inbox at once (group). Best-effort: logged. */
async function resolve(organizationId: string, sourceId: string, types: readonly AcademyNoticeType[], resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: ACADEMY_SOURCE, sourceId, resolvedBy, scope: 'group', types });
    } catch (err) {
        log.warn('an academy resolve failed', { organizationId, sourceId, types, err });
        return 0;
    }
}

// ── Who is told ──────────────────────────────────────────────────────────────

/** A run's course and its title, org-scoped; null when either is gone. */
export async function courseOfSession(organizationId: string, sessionId: string): Promise<{ courseId: string; courseTitle: string } | null> {
    if (!organizationId) throw new Error('courseOfSession: organizationId is required');
    const { data: sess } = await supabase.from('academy_sessions').select('course_id').eq('id', sessionId).eq('organization_id', organizationId).maybeSingle();
    if (!sess) return null;
    const { data: course } = await supabase.from('academy_courses').select('title').eq('id', sess.course_id).eq('organization_id', organizationId).maybeSingle();
    if (!course) return null;
    return { courseId: sess.course_id, courseTitle: course.title };
}

/** The org's Learning Managers (academy:manage, the gate's answer: the system Client role out). A failed read is nobody, logged. */
export async function academyManagers(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('academyManagers: organizationId is required');
    try {
        const { ids } = await usersHoldingPermission(organizationId, 'academy:manage', { cap: ACADEMY_NOTIFY_CAP });
        return ids;
    } catch (err) {
        log.warn('academy: the Learning Managers could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/**
 * Of `ids`, the live members of the org who are not on the system Client ROLE ID, ascending. A Client role that cannot
 * be placed, or a failed read, is nobody (fail closed, logged).
 */
export async function liveNonClients(organizationId: string, ids: readonly number[]): Promise<number[]> {
    if (!organizationId) throw new Error('liveNonClients: organizationId is required');
    const want = [...new Set(ids)].filter(isId);
    if (want.length === 0) return [];
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (!isId(clientRoleId)) {
        log.warn('academy: the Client role could not be placed; nobody told by name', { organizationId });
        return [];
    }
    const out: number[] = [];
    for (const chunk of chunksOf(want)) {
        const { data, error } = await supabase.from('users').select('id, role_id')
            .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) {
            log.warn('academy: the members to tell could not be read', { organizationId, code: error.code });
            return [];
        }
        for (const u of (data ?? []) as Array<{ id: number; role_id: number | null }>) if (u.role_id !== clientRoleId) out.push(u.id);
    }
    return out.sort((a, b) => a - b);
}

/** A run's instructors and its course's, as stored (capped; the run and course already asserted in-org by the caller). */
export async function runInstructorIds(sessionId: string, courseId: string): Promise<number[]> {
    const [sessionInstr, courseInstr] = await Promise.all([
        supabase.from('academy_session_instructors').select('user_id').eq('session_id', sessionId).order('user_id', { ascending: true }).limit(ACADEMY_NOTIFY_CAP),
        supabase.from('academy_course_instructors').select('user_id').eq('course_id', courseId).order('user_id', { ascending: true }).limit(ACADEMY_NOTIFY_CAP),
    ]);
    if (sessionInstr.error || courseInstr.error) log.warn('academy: a run\'s instructors could not all be read', { sessionId });
    return [...new Set([
        ...((sessionInstr.data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id),
        ...((courseInstr.data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id),
    ])];
}

// ── Enrolled, decided, completed, course decisions (fyi) ─────────────────────

/** Members newly on a run (about_me; subject the run). */
export async function tellEnrolled(organizationId: string, studentIds: readonly number[], sessionId: string): Promise<void> {
    const ctx = await courseOfSession(organizationId, sessionId);
    if (!ctx) return;
    const w = ACADEMY_NOTICE_WORDS.academy_enrolled;
    await send(organizationId, studentIds, {
        type: 'academy_enrolled', title: w.title, body: w.body(ctx.courseTitle), sourceId: sessionId,
        metadata: { courseId: ctx.courseId, sessionId }, link: ACADEMY_NOTICE_LINKS.course(ctx.courseId),
    });
}

/** The member hears their ask was decided (about_me; subject the ask). The decline's reason is never in it. */
export async function tellAskDecided(organizationId: string, a: { requestId: string; sessionId: string; studentId: number; approved: boolean }): Promise<void> {
    const ctx = await courseOfSession(organizationId, a.sessionId);
    if (!ctx) return;
    const type = a.approved ? 'academy_request_approved' : 'academy_request_denied';
    const w = ACADEMY_NOTICE_WORDS[type];
    await send(organizationId, [a.studentId], {
        type, title: w.title, body: w.body(ctx.courseTitle), sourceId: a.requestId,
        metadata: { courseId: ctx.courseId, sessionId: a.sessionId },
        // A place opens the course (its way in reads "Open your enrolment"); a decline opens Learning, where its words are.
        link: a.approved ? ACADEMY_NOTICE_LINKS.course(ctx.courseId) : ACADEMY_NOTICE_LINKS.learning(),
    });
}

/** The learner completed (about_me, push; subject the enrolment). */
export async function tellCompleted(organizationId: string, a: { enrollmentId: string; sessionId: string; studentId: number; certificateName: string | null; certificationId: number | null }): Promise<void> {
    const ctx = await courseOfSession(organizationId, a.sessionId);
    const w = ACADEMY_NOTICE_WORDS.academy_completed;
    await send(organizationId, [a.studentId], {
        type: 'academy_completed', title: w.title, body: w.body(ctx?.courseTitle || 'your course', a.certificateName), sourceId: a.enrollmentId,
        metadata: { courseId: ctx?.courseId ?? null, sessionId: a.sessionId, enrollmentId: a.enrollmentId, certId: a.certificationId },
        link: ACADEMY_NOTICE_LINKS.enrolment(a.enrollmentId),
    });
}

/** A course's authors hear the review's decision (subject the course), the reviewer left out. The note is never in it. */
export async function tellCourseDecision(organizationId: string, a: { courseId: string; courseTitle: string; decision: 'approved' | 'rejected'; hasNote: boolean; actorUserId: number }): Promise<void> {
    const { data } = await supabase.from('academy_course_instructors').select('user_id').eq('course_id', a.courseId)
        .order('user_id', { ascending: true }).limit(ACADEMY_NOTIFY_CAP);
    const authors = ((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id);
    if (authors.length === 0) return;
    const common = { sourceId: a.courseId, metadata: { courseId: a.courseId }, link: ACADEMY_NOTICE_LINKS.build(a.courseId), excludeUserIds: [a.actorUserId] };
    if (a.decision === 'approved') {
        const w = ACADEMY_NOTICE_WORDS.academy_course_approved;
        await send(organizationId, authors, { type: 'academy_course_approved', title: w.title, body: w.body(a.courseTitle, a.hasNote), ...common });
    } else {
        const w = ACADEMY_NOTICE_WORDS.academy_course_rejected;
        await send(organizationId, authors, { type: 'academy_course_rejected', title: w.title, body: w.body(a.courseTitle), ...common });
    }
}

// ── academy_request: the ask, owed by the run's instructors ──────────────────

/**
 * Of `candidates`, those who hold academy:instruct (the gate on deciding an ask and on its queue; academy:manage implies
 * it), ascending. A saturated holder list asks after the rest one by one rather than reading them as "no"; a failed read
 * is nobody (logged), so the ask falls to the Learning Managers.
 */
async function canDecideAsks(organizationId: string, candidates: readonly number[]): Promise<number[]> {
    if (candidates.length === 0) return [];
    try {
        const { ids, saturated } = await usersHoldingPermission(organizationId, 'academy:instruct', { cap: HOLDER_CAP_MAX });
        const held = new Set(ids);
        const out = candidates.filter((id) => held.has(id));
        if (saturated) {
            for (const id of candidates) {
                if (!held.has(id) && await userHoldsPermission(organizationId, id, 'academy:instruct')) out.push(id);
            }
        }
        return out.sort((x, y) => x - y);
    } catch (err) {
        log.warn('academy: who can decide an ask could not be read; it goes to the Learning Managers', { organizationId, err });
        return [];
    }
}

/**
 * An ask for a place is owed work (action, work, bell; subject the request) to the run's and the course's instructors who
 * are live, not Clients and hold academy:instruct (an instructor whose role lost it cannot decide it), or, when there
 * are none, the Learning Managers. The asker is never owed their own ask.
 */
export async function oweAsk(organizationId: string, a: { requestId: string; sessionId: string; studentId: number }): Promise<void> {
    const ctx = await courseOfSession(organizationId, a.sessionId);
    if (!ctx) return;
    const live = (await liveNonClients(organizationId, await runInstructorIds(a.sessionId, ctx.courseId)))
        .filter((id) => id !== a.studentId);
    const instructors = await canDecideAsks(organizationId, live);
    const to = instructors.length > 0 ? instructors : await academyManagers(organizationId);
    const w = ACADEMY_NOTICE_WORDS.academy_request;
    await send(organizationId, to, {
        type: 'academy_request', title: w.title, body: w.body(ctx.courseTitle), sourceId: a.requestId,
        metadata: { courseId: ctx.courseId, sessionId: a.sessionId, requestId: a.requestId },
        // Decided on Instruction by the run's instructors; when it falls to the Learning Managers, on Sign-off's asks.
        link: instructors.length > 0 ? ACADEMY_NOTICE_LINKS.instruction() : ACADEMY_NOTICE_LINKS.signoff(),
        excludeUserIds: [a.studentId],
        vetted: true,
    });
}

/** Every inbox owed this ask clears at once. */
export const resolveAsk = (organizationId: string, requestId: string, resolvedBy: ResolvedBy): Promise<number> =>
    resolve(organizationId, requestId, ['academy_request'], resolvedBy);

/** A pending ask, as the close reads it. */
export interface AskRow { id: string; session_id: string; student_id: number }

/** The pending asks on these runs, or of this member, keyset-paged on id to an EMPTY page. Throws on a failed read. */
export async function readPendingAsks(organizationId: string, of: { sessionIds: readonly string[] } | { studentId: number }): Promise<AskRow[]> {
    if (!organizationId) throw new Error('readPendingAsks: organizationId is required');
    const groups: Array<readonly string[] | null> = 'sessionIds' in of ? chunksOf(of.sessionIds) : [null];
    const out: AskRow[] = [];
    for (const sessionIds of groups) {
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= MAX_PAGES) throw new Error('readPendingAsks: the listing did not end');
            let q = supabase.from('academy_enrollment_requests').select('id, session_id, student_id')
                .eq('organization_id', organizationId).eq('status', 'pending');
            q = sessionIds ? q.in('session_id', [...sessionIds]) : q.eq('student_id', (of as { studentId: number }).studentId);
            if (cursor !== null) q = q.gt('id', cursor);
            const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
            handleSupabaseError({ error, message: 'Failed to read the open requests' });
            const rows = (data ?? []) as AskRow[];
            if (rows.length === 0) break;
            out.push(...rows);
            cursor = rows[rows.length - 1].id;
        }
    }
    return out;
}

/**
 * Asks closed undecided (the run finished or cancelled, the course deleted, the member gone): each one's owed rows
 * resolve `system:closed`, and its member is told `academy_request_closed` unless `tell` is false (the member left).
 */
export async function settleClosedAsks(organizationId: string, rows: readonly AskRow[], tell: boolean, titles?: ReadonlyMap<string, string>): Promise<void> {
    if (rows.length === 0) return;
    const ctxBySession = new Map<string, { courseId: string | null; courseTitle: string } | null>();
    for (const [sessionId, courseTitle] of titles ?? []) ctxBySession.set(sessionId, { courseId: null, courseTitle });
    await runChunked(rows, REORDER_CONCURRENCY, async (r) => {
        await resolveAsk(organizationId, r.id, ACADEMY_CLOSED);
        if (tell) await tellAskClosed(organizationId, r, ctxBySession);
    });
}

/** The member hears their ask closed undecided (about_me; subject the ask). `cache` shares the course lookups of a batch. */
export async function tellAskClosed(
    organizationId: string, r: AskRow,
    cache: Map<string, { courseId: string | null; courseTitle: string } | null> = new Map(),
): Promise<void> {
    if (!cache.has(r.session_id)) cache.set(r.session_id, await courseOfSession(organizationId, r.session_id).catch(() => null));
    const ctx = cache.get(r.session_id);
    if (!ctx) return;
    const w = ACADEMY_NOTICE_WORDS.academy_request_closed;
    await send(organizationId, [r.student_id], {
        type: 'academy_request_closed', title: w.title, body: w.body(ctx.courseTitle), sourceId: r.id,
        metadata: { courseId: ctx.courseId, sessionId: r.session_id }, link: ACADEMY_NOTICE_LINKS.learning(),
    });
}

/**
 * Close every pending ask on these runs, or of this member: claim-first (`pending` to `closed`, guarded on `pending`,
 * so a decision racing it wins or loses whole), then settle the ones this call closed. Returns how many it closed.
 */
export async function closePendingAsks(organizationId: string, of: { sessionIds: readonly string[] } | { studentId: number }, tell: boolean): Promise<number> {
    const pending = await readPendingAsks(organizationId, of);
    const closed: AskRow[] = [];
    for (const chunk of chunksOf(pending.map((r) => r.id))) {
        const { data, error } = await supabase.from('academy_enrollment_requests')
            .update({ status: 'closed', decided_at: new Date().toISOString() })
            .eq('organization_id', organizationId).in('id', chunk).eq('status', 'pending')
            .select('id, session_id, student_id');
        handleSupabaseError({ error, message: 'Failed to close the open requests' });
        closed.push(...((data ?? []) as AskRow[]));
    }
    await settleClosedAsks(organizationId, closed, tell);
    return closed.length;
}

/**
 * The asks to join this run of these members, who are on it now (Add members put them on, or they were on it already):
 * claim-first (`pending` to `approved`, decided by the actor, guarded on `pending`, so a decision racing it wins or
 * loses whole), then each ask this call claimed resolves its owed rows, named to the actor, as an approval does. Nobody
 * is told: a member put on hears `academy_enrolled` once. Throws on a failed write. Returns how many it closed.
 */
export async function approveAsksOnRun(organizationId: string, sessionId: string, studentIds: readonly number[], actorUserId: number): Promise<number> {
    if (!organizationId) throw new Error('approveAsksOnRun: organizationId is required');
    const claimed: string[] = [];
    for (const chunk of chunksOf(studentIds)) {
        const { data, error } = await supabase.from('academy_enrollment_requests')
            .update({ status: 'approved', decided_by: actorUserId, decided_at: new Date().toISOString() })
            .eq('organization_id', organizationId).eq('session_id', sessionId).in('student_id', chunk).eq('status', 'pending')
            .select('id');
        handleSupabaseError({ error, message: 'Failed to close the open requests' });
        claimed.push(...((data ?? []) as Array<{ id: string }>).map((r) => r.id));
    }
    await runChunked(claimed, REORDER_CONCURRENCY, (id) => resolveAsk(organizationId, id, { by: 'user', userId: actorUserId }));
    return claimed.length;
}

// ── academy_recommended: owed by the Learning Managers ───────────────────────

/**
 * Each enrolment recommended is owed to academy:manage less the recommender (action, work, bell; subject the enrolment),
 * one row per enrolment, so certifying one clears exactly that one.
 */
export async function oweRecommendations(organizationId: string, a: { sessionId: string; enrollmentIds: readonly string[]; actorUserId: number }): Promise<void> {
    if (a.enrollmentIds.length === 0) return;
    const [ctx, managers] = await Promise.all([courseOfSession(organizationId, a.sessionId), academyManagers(organizationId)]);
    if (!ctx || managers.length === 0) return;
    const w = ACADEMY_NOTICE_WORDS.academy_recommended;
    await runChunked([...new Set(a.enrollmentIds)], REORDER_CONCURRENCY, (enrollmentId) => send(organizationId, managers, {
        type: 'academy_recommended', title: w.title, body: w.body(ctx.courseTitle), sourceId: enrollmentId,
        metadata: { courseId: ctx.courseId, sessionId: a.sessionId, enrollmentId }, link: ACADEMY_NOTICE_LINKS.signoff(),
        excludeUserIds: [a.actorUserId],
        vetted: true,
    }));
}

/** The recommendation's owed rows for this enrolment clear for every manager at once. */
export const resolveRecommended = (organizationId: string, enrollmentId: string, resolvedBy: ResolvedBy): Promise<number> =>
    resolve(organizationId, enrollmentId, ['academy_recommended'], resolvedBy);

// ── academy_award_owed: completed NOT AWARDED ──────────────────────────

/**
 * A completion NOT AWARDED is owed to the holders of admin:award:certification (the gate on awarding it; the system
 * Client role out) less the completer (action, work, bell; subject the enrolment), and its learner hears they completed
 * with the certificate still to be issued (fyi, about_me, bell). Called only by certify and complete without the award,
 * single and bulk, beside every path that resolves it (the header). With nobody else able to award it no row is written
 * (logged): the enrolment still reads NOT AWARDED, and any award of the certificate settles it. A Learning Manager's row
 * opens Sign-off; any other awarder's (the seeded Dispatcher holds the award and only academy:view) opens the learner's
 * record on Manage, where they award it (a failed read of the managers puts every awarder on the record, logged).
 */
export async function oweAward(organizationId: string, a: { enrollmentId: string; sessionId: string; studentId: number; actorUserId: number }): Promise<void> {
    const ctx = await courseOfSession(organizationId, a.sessionId);
    if (!ctx) return;
    let awarders: number[] = [];
    try {
        awarders = (await usersHoldingPermission(organizationId, 'admin:award:certification', { cap: ACADEMY_NOTIFY_CAP })).ids;
    } catch (err) {
        log.warn('academy: who can award a certificate could not be read', { organizationId, enrollmentId: a.enrollmentId, err });
    }
    // Neither the completer nor the learner (nobody awards their own certificate).
    const to = awarders.filter((id) => id !== a.actorUserId && id !== a.studentId);
    if (to.length === 0) log.warn('academy: nobody else can award this certificate; no award owed was written', { organizationId, enrollmentId: a.enrollmentId });
    const owed = ACADEMY_NOTICE_WORDS.academy_award_owed;
    const managers = new Set(to.length > 0 ? await academyManagers(organizationId) : []);
    const owedRow: Omit<Send, 'link'> = {
        type: 'academy_award_owed', title: owed.title, body: owed.body(ctx.courseTitle), sourceId: a.enrollmentId,
        metadata: { courseId: ctx.courseId, sessionId: a.sessionId, enrollmentId: a.enrollmentId },
        excludeUserIds: [...new Set([a.actorUserId, a.studentId])],
        vetted: true,
    };
    const owedTo = [
        ...(await send(organizationId, to.filter((id) => managers.has(id)), { ...owedRow, link: ACADEMY_NOTICE_LINKS.signoff() })),
        ...(await send(organizationId, to.filter((id) => !managers.has(id)), { ...owedRow, link: ACADEMY_NOTICE_LINKS.awardOnRecord(a.studentId) })),
    ];
    if (owedTo.length > 0 && !(await stillOwed(organizationId, a.enrollmentId))) return;
    if (a.studentId === a.actorUserId) return;
    const told = ACADEMY_NOTICE_WORDS.academy_completed_unawarded;
    await send(organizationId, [a.studentId], {
        type: 'academy_completed_unawarded', title: told.title, body: told.body(ctx.courseTitle), sourceId: a.enrollmentId,
        metadata: { courseId: ctx.courseId, sessionId: a.sessionId, enrollmentId: a.enrollmentId }, link: ACADEMY_NOTICE_LINKS.enrolment(a.enrollmentId),
    });
}

/**
 * The enrolment read again once its owed row is written: a withdraw resolves before and after its flip, but this row can
 * land after both, so a completion withdrawn (or gone with its course, or stamped) since the claim has the row closed here
 * (`system:withdrawn`, else `system:closed`) and false comes back. A failed read keeps it (logged): true.
 */
async function stillOwed(organizationId: string, enrollmentId: string): Promise<boolean> {
    const { data, error } = await supabase.from('academy_enrollments').select('status, awarded_at')
        .eq('id', enrollmentId).eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('academy: a completion owed its award could not be read again', { organizationId, enrollmentId, err: error });
        return true;
    }
    const row = data as { status: string; awarded_at: string | null } | null;
    if (row && row.status === 'completed' && row.awarded_at === null) return true;
    await resolveAwardOwedOf(organizationId, [enrollmentId], row?.status === 'withdrawn' ? { by: 'system', reason: 'withdrawn' } : ACADEMY_CLOSED);
    return false;
}

/**
 * The owed award's rows for these enrolments clear. Best-effort (a failure is logged and counts 0): the member gone, whose
 * enrolments stay NOT AWARDED. A path that stamps an enrolment or unlinks its certificate resolves first, with
 * resolveAwardOwedEach.
 */
export async function resolveAwardOwedOf(organizationId: string, enrollmentIds: readonly string[], resolvedBy: ResolvedBy): Promise<number> {
    const counts = await runChunked([...new Set(enrollmentIds)], REORDER_CONCURRENCY, (id) => resolve(organizationId, id, ['academy_award_owed'], resolvedBy));
    return counts.reduce((n, c) => n + c, 0);
}

/**
 * The owed award's rows for these enrolments clear, each told apart: `settled` the enrolments whose resolve went through
 * (one with no open row goes through too: resolve matches open rows only), `failed` those whose resolve threw (logged; its
 * row stays open). Every finder of this type reads `awarded_at` NULL (`owedAwards`), so an enrolment may be stamped, or its
 * certificate deleted, only once its row is resolved: the award paths stamp only `settled` (lib/db/certCurrency.ts) and
 * the certificate delete is refused on any `failed` (lib/db/structure.ts). A failed one is found again by the next award
 * of it, the delete retried, or the member gone.
 */
export async function resolveAwardOwedEach(organizationId: string, enrollmentIds: readonly string[], resolvedBy: ResolvedBy): Promise<{ settled: string[]; failed: string[]; resolved: number }> {
    if (!organizationId) throw new Error('resolveAwardOwedEach: organizationId is required');
    const out = await runChunked([...new Set(enrollmentIds)], REORDER_CONCURRENCY, async (id) => {
        try {
            return { id, n: await resolveNotifications({ organizationId, source: ACADEMY_SOURCE, sourceId: id, resolvedBy, scope: 'group', types: ['academy_award_owed'] }) };
        } catch (err) {
            log.warn('an academy resolve failed', { organizationId, sourceId: id, types: ['academy_award_owed'], err });
            return { id, n: null };
        }
    });
    return {
        settled: out.filter((r) => r.n !== null).map((r) => r.id),
        failed: out.filter((r) => r.n === null).map((r) => r.id),
        resolved: out.reduce((n, r) => n + (r.n ?? 0), 0),
    };
}

/** The runs of the courses that award `certificationId`, org-scoped (none when no course awards it). A failed read throws. */
async function runsAwarding(organizationId: string, certificationId: number): Promise<string[]> {
    const { data: courses, error: cErr } = await supabase.from('academy_courses').select('id')
        .eq('organization_id', organizationId).eq('certification_id', certificationId)
        .order('id', { ascending: true }).limit(PAGE);
    handleSupabaseError({ error: cErr, message: 'Failed to read the courses awarding that certificate' });
    return runsOfCourses(organizationId, ((courses ?? []) as Array<{ id: string }>).map((c) => c.id));
}

/** The runs of these courses, org-scoped. A failed read throws. */
async function runsOfCourses(organizationId: string, courseIds: readonly string[]): Promise<string[]> {
    const sessionIds: string[] = [];
    for (const chunk of chunksOf(courseIds)) {
        const { data: sessions, error: sErr } = await supabase.from('academy_sessions').select('id')
            .eq('organization_id', organizationId).in('course_id', chunk).order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error: sErr, message: "Failed to read the courses' runs" });
        sessionIds.push(...((sessions ?? []) as Array<{ id: string }>).map((s) => s.id));
    }
    return sessionIds;
}

/** One enrolment completed NOT AWARDED, and whose it is. */
export interface OwedAward { id: string; studentId: number }

/**
 * The enrolments still owing an award (completed NOT AWARDED: `awarded_at` NULL), narrowed to the members named, to the
 * courses awarding one certificate (or to one course), or both (never neither: that is every owed award in the org).
 * Keyset-paged to an EMPTY page; a failed read throws.
 */
export async function owedAwards(organizationId: string, about: { memberIds?: readonly number[]; certificationId?: number; courseId?: string }): Promise<OwedAward[]> {
    if (!organizationId) throw new Error('owedAwards: organizationId is required');
    if (about.memberIds === undefined && about.certificationId === undefined && about.courseId === undefined) throw new Error('owedAwards: a member, a certificate or a course is required');
    const members = about.memberIds === undefined ? null : [...new Set(about.memberIds)];
    if (members !== null && members.length === 0) return [];
    let sessionIds: string[] | null = null;
    if (about.courseId !== undefined || about.certificationId !== undefined) {
        sessionIds = about.courseId !== undefined
            ? await runsOfCourses(organizationId, [about.courseId])
            : await runsAwarding(organizationId, about.certificationId as number);
        if (sessionIds.length === 0) return [];
    }
    const owed: OwedAward[] = [];
    for (const group of sessionIds ? chunksOf(sessionIds) : [null]) {
        for (const who of members ? chunksOf(members) : [null]) {
            let cursor: string | null = null;
            for (let page = 0; ; page++) {
                if (page >= MAX_PAGES) throw new Error('owedAwards: the listing did not end');
                let q = supabase.from('academy_enrollments').select('id, student_id')
                    .eq('organization_id', organizationId).eq('status', 'completed').is('awarded_at', null);
                if (who) q = q.in('student_id', [...who]);
                if (group) q = q.in('session_id', [...group]);
                if (cursor !== null) q = q.gt('id', cursor);
                const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
                handleSupabaseError({ error, message: 'Failed to read the awards still owed' });
                const rows = (data ?? []) as Array<{ id: string; student_id: number }>;
                if (rows.length === 0) break;
                owed.push(...rows.map((r) => ({ id: r.id, studentId: r.student_id })));
                cursor = rows[rows.length - 1].id;
            }
        }
    }
    return owed;
}

/**
 * Every award still owed about a member, or only those of courses awarding one certificate, resolved (`owedAwards`).
 * Callers: the member gone. The award paths resolve first and stamp only what resolved (resolveAwardOwedEach).
 */
export async function resolveAwardOwed(organizationId: string, about: { memberId: number; certificationId?: number }, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveAwardOwed: organizationId is required');
    const owed = await owedAwards(organizationId, { memberIds: [about.memberId], certificationId: about.certificationId });
    return resolveAwardOwedOf(organizationId, owed.map((o) => o.id), resolvedBy);
}

// ── academy_course_review: owed by the Learning Managers ────────────────

/**
 * A course submitted for review is owed to academy:manage less the submitter (action, work, bell; subject the course).
 * Written only by submitCourseForApproval, beside every path that resolves it (approve, return, archive, delete).
 */
export async function oweCourseReview(organizationId: string, a: { courseId: string; courseTitle: string; actorUserId: number }): Promise<void> {
    const managers = await academyManagers(organizationId);
    if (managers.length === 0) return;
    const w = ACADEMY_NOTICE_WORDS.academy_course_review;
    await send(organizationId, managers, {
        type: 'academy_course_review', title: w.title, body: w.body(a.courseTitle), sourceId: a.courseId,
        metadata: { courseId: a.courseId }, link: ACADEMY_NOTICE_LINKS.build(a.courseId),
        excludeUserIds: [a.actorUserId],
        vetted: true,
    });
}

/** The review's owed rows for this course clear for every manager at once. */
export const resolveCourseReview = (organizationId: string, courseId: string, resolvedBy: ResolvedBy): Promise<number> =>
    resolve(organizationId, courseId, ['academy_course_review'], resolvedBy);

// ── academy_intake_open: a watch fires ──────────────────────────────────

/**
 * The members whose watch on this course (or this run) was consumed hear that it is taking enrolments (about_me, bell;
 * subject the run). The actor who opened it is not told of their own act. `userIds` are the watches this call claimed.
 */
export async function tellIntakeOpen(organizationId: string, a: { courseId: string; courseTitle: string; sessionId: string; userIds: readonly number[]; actorUserId: number }): Promise<number> {
    const w = ACADEMY_NOTICE_WORDS.academy_intake_open;
    const told = await send(organizationId, a.userIds.filter((id) => id !== a.actorUserId), {
        type: 'academy_intake_open', title: w.title, body: w.body(a.courseTitle), sourceId: a.sessionId,
        metadata: { courseId: a.courseId, sessionId: a.sessionId }, link: ACADEMY_NOTICE_LINKS.course(a.courseId),
    });
    return told.length;
}

// ── academy_run_nudge, academy_run_cancelled and academy_not_yet: the run side ─────────────────

/**
 * A run's learners who have not answered hear that their instructor asked (about_me, bell; subject the run). The nudge's
 * claim (`nudged_at`, once a day) is the caller's; the actor is never told of their own act. Returns who was told.
 */
export async function tellRunNudge(organizationId: string, a: { sessionId: string; courseId: string; courseTitle: string; learners: readonly number[]; actorUserId: number }): Promise<number> {
    const w = ACADEMY_NOTICE_WORDS.academy_run_nudge;
    const told = await send(organizationId, a.learners.filter((id) => id !== a.actorUserId), {
        type: 'academy_run_nudge', title: w.title, body: w.body(a.courseTitle), sourceId: a.sessionId,
        metadata: { courseId: a.courseId, sessionId: a.sessionId }, link: ACADEMY_NOTICE_LINKS.learning(),
    });
    return told.length;
}

/**
 * A run was cancelled: everyone still on it (enrolled or in progress) hears so (about_me, bell; subject the run), the
 * canceller left out. Its pending asks are closePendingAsks' to tell. Read keyset to an EMPTY page and told page by page
 * (a page is at most what one send() reaches). A failed read throws; the caller logs it.
 */
export async function tellRunCancelled(organizationId: string, a: { sessionId: string; actorUserId: number }): Promise<void> {
    const ctx = await courseOfSession(organizationId, a.sessionId);
    if (!ctx) return;
    const w = ACADEMY_NOTICE_WORDS.academy_run_cancelled;
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('tellRunCancelled: the listing did not end');
        let q = supabase.from('academy_enrollments').select('id, student_id')
            .eq('organization_id', organizationId).eq('session_id', a.sessionId).in('status', ['enrolled', 'in_progress']);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read who is on the run' });
        const rows = (data ?? []) as Array<{ id: string; student_id: number }>;
        if (rows.length === 0) return;
        await send(organizationId, rows.map((r) => r.student_id).filter((id) => id !== a.actorUserId), {
            type: 'academy_run_cancelled', title: w.title, body: w.body(ctx.courseTitle), sourceId: a.sessionId,
            metadata: { courseId: ctx.courseId, sessionId: a.sessionId }, link: ACADEMY_NOTICE_LINKS.learning(),
        });
        cursor = rows[rows.length - 1].id;
    }
}

/**
 * The learner hears a not yet was recorded (about_me, bell; subject the enrolment), naming the competency and never the
 * note, which they read on their enrolment. The assessor is never told of their own act.
 */
export async function tellNotYet(organizationId: string, a: { enrollmentId: string; sessionId: string; courseId: string; studentId: number; competency: string; actorUserId: number }): Promise<void> {
    if (a.studentId === a.actorUserId) return;
    const w = ACADEMY_NOTICE_WORDS.academy_not_yet;
    await send(organizationId, [a.studentId], {
        type: 'academy_not_yet', title: w.title, body: w.body(a.competency), sourceId: a.enrollmentId,
        metadata: { courseId: a.courseId, sessionId: a.sessionId, enrollmentId: a.enrollmentId }, link: ACADEMY_NOTICE_LINKS.enrolment(a.enrollmentId),
    });
}

// ── academy_run_soon: the clock's reminder ───────────────────────────────────

/**
 * A run starting within two hours (the clock's winner only): its learners (about_me, push) and its instructors (work,
 * push, with the count confirmed). Subject the run. Returns how many were told.
 */
export async function tellRunSoon(organizationId: string, r: {
    sessionId: string; courseId: string; courseTitle: string;
    learners: readonly number[]; instructors: readonly number[]; confirmed: number;
}): Promise<number> {
    const w = ACADEMY_NOTICE_WORDS.academy_run_soon;
    const learners = [...new Set(r.learners)];
    const staff = [...new Set(r.instructors)].filter((id) => !learners.includes(id));
    const metadata = { courseId: r.courseId, sessionId: r.sessionId };
    const toldLearners = await send(organizationId, learners, {
        type: 'academy_run_soon', title: w.title, body: w.learner(r.courseTitle), sourceId: r.sessionId, metadata, link: ACADEMY_NOTICE_LINKS.learning(),
    });
    const toldStaff = await send(organizationId, staff, {
        type: 'academy_run_soon', title: w.title, body: w.instructor(r.courseTitle, r.confirmed, learners.length),
        sourceId: r.sessionId, metadata, link: ACADEMY_NOTICE_LINKS.run(r.sessionId), category: 'work',
    });
    return toldLearners.length + toldStaff.length;
}
