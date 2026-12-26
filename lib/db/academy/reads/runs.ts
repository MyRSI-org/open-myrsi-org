// `academy_runs` and `academy_run`.
//   - academy_runs (academy:instruct): every dated run's date and seats (its roster only its holders), keyset by
//     starts_at, one tab at a time (Upcoming, Running, Finished, Cancelled), a Course facet, never an implicit run. The
//     filter is SQL, so the page carries listMetaOf's meta.
//   - academy_run (academy:view in the map; the reader decides): the run's or its course's instructors (holding
//     academy:instruct), or a Learning Manager; ONE 404 for everyone else (null here). Phase, seats, confirmed and
//     silent, present, late, absent and excused, verdicts recorded of total, all exact; the roster paged at
//     ACADEMY_ROSTER_PAGE with each learner's answer, attendance, lessons, verdicts and readyToRecommend (the server's
//     own rule, never on the viewer's own line unless a Learning Manager, as the recommend leaves it out:
//     lib/academy.ts isHeldOwn); THIS run's attendance only. A withdrawn learner is off the roster and every count. A
//     self-paced course's implicit run reads as people in flight: each line's last tick, the page ordered by stall.
//     The run's own instructors by name, never its course's.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { listMetaOf } from '../../../listMeta.js';
import { quoteFilterValue } from '../../../pgrest.js';
import { isHeldOwn, readyToRecommend, type AcademyAttendance, type AcademyDelivery, type AcademyRsvp } from '../../../academy.js';
import type { AcademyOutcomeVerdict } from '../../../../types.js';
import {
    ACADEMY_PAGE_MAX, ACADEMY_ROSTER_PAGE, type AcademyPage, type AcademyRosterLine, type AcademyRunRecord, type AcademyRunRow, type AcademyRunTab,
} from '../../../academyReads.js';
import { holdsRun } from '../guards.js';
import {
    FAN_OUT_CAP, encodeCursor, fanOut, holds, isUuid, oneOf, personOf, placesTaken, readCoursesById, readOutlines, readPeople,
    readTeachable, readTicks, requireOrg, rowsOf, type AcademyViewer, type FanOutQuery,
    weekRunWindow, weekRunOverlapOr, runInWeek, weekRunRowOf, isId, type WeekRunRow,
} from './common.js';
import { chunksOf } from '../../exactReads.js';
import { rowsOrThrow } from '../../search/text.js';

export const RUN_COLS = 'id, course_id, title, status, starts_at, ends_at, location, capacity, is_implicit, enrollment_open';
export interface RunRow {
    id: string; course_id: string; title: string; status: string; starts_at: string | null; ends_at: string | null;
    location: string | null; capacity: number | null; is_implicit: boolean; enrollment_open: boolean;
}
/** One run's record: the list's columns, and when its silent were last nudged (refused inside a day of it, so not offered). */
export const RUN_RECORD_COLS = `${RUN_COLS}, nudged_at` as const;
interface RunRecordRow extends RunRow { nudged_at: string | null }

const TAB_STATUS: Readonly<Record<AcademyRunTab, { status: string; asc: boolean }>> = {
    upcoming: { status: 'scheduled', asc: true },
    running: { status: 'in_progress', asc: true },
    finished: { status: 'completed', asc: false },
    cancelled: { status: 'cancelled', asc: false },
};

/**
 * The ids of these runs the viewer holds: one of its instructors, or one of its course's. `sequenced`: the two reads one after
 * the other (the week's lane holds one statement at a time, lib/db/week/registry.ts).
 */
export async function heldRunIds(
    viewerId: number, runs: ReadonlyArray<{ id: string; course_id: string }>, opts: { sequenced?: boolean } = {},
): Promise<Set<string>> {
    if (runs.length === 0) return new Set();
    const bySessionRead = () => fanOut<{ id: number; session_id: string }>('the runs you hold', runs.map((r) => r.id), 'id, session_id',
        (chunk, cols, head) => supabase.from('academy_session_instructors').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('user_id', viewerId).in('session_id', chunk) as unknown as FanOutQuery, ['id']);
    const byCourseRead = () => fanOut<{ id: number; course_id: string }>('the courses you teach', runs.map((r) => r.course_id), 'id, course_id',
        (chunk, cols, head) => supabase.from('academy_course_instructors').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('user_id', viewerId).in('course_id', chunk) as unknown as FanOutQuery, ['id']);
    const [bySession, byCourse] = opts.sequenced
        ? [await bySessionRead(), await byCourseRead()]
        : await Promise.all([bySessionRead(), byCourseRead()]);
    const sessions = new Set(bySession.map((r) => r.session_id));
    const courses = new Set(byCourse.map((r) => r.course_id));
    return new Set(runs.filter((r) => sessions.has(r.id) || courses.has(r.course_id)).map((r) => r.id));
}

/** Runs as a list names them: the course, the places taken (exact) and whether the viewer holds each. */
export async function runRowsOf(organizationId: string, viewerId: number, runs: readonly RunRow[]): Promise<AcademyRunRow[]> {
    const [courses, taken, held] = await Promise.all([
        readCoursesById(organizationId, runs.map((r) => r.course_id)),
        placesTaken(organizationId, runs.map((r) => r.id)),
        heldRunIds(viewerId, runs),
    ]);
    return runs.map((r) => ({
        id: r.id, title: r.title, courseId: r.course_id, courseTitle: courses.get(r.course_id)?.title ?? '', status: r.status,
        startsAt: r.starts_at ?? null, endsAt: r.ends_at ?? null, location: r.location ?? null, capacity: r.capacity ?? null,
        taken: taken.get(r.id) ?? 0, held: held.has(r.id),
    }));
}

export interface RunsQuery {
    tab: AcademyRunTab;
    courseId: string | null;
    limit: number;
    /** The last row's start ('' when it has none) and id. */
    after: [string, string] | null;
}

/** After (start, id) in the tab's direction; a run with no date sorts last in both. */
function runKeyset(after: [string, string], asc: boolean): string {
    const [start, id] = after;
    const idCmp = `id.${asc ? 'gt' : 'lt'}.${quoteFilterValue(id)}`;
    if (start === '') return `and(starts_at.is.null,${idCmp})`;
    const s = quoteFilterValue(start);
    return `starts_at.${asc ? 'gt' : 'lt'}.${s},and(starts_at.eq.${s},${idCmp}),starts_at.is.null`;
}

export async function readAcademyRuns(organizationId: string, viewer: AcademyViewer, q: RunsQuery): Promise<AcademyPage<AcademyRunRow>> {
    requireOrg('readAcademyRuns', organizationId);
    const limit = Math.min(Math.max(Math.trunc(q.limit) || ACADEMY_PAGE_MAX, 1), ACADEMY_PAGE_MAX);
    const tab = TAB_STATUS[q.tab];
    let query = supabase.from('academy_sessions').select(RUN_COLS)
        .eq('organization_id', organizationId).eq('is_implicit', false).eq('status', tab.status);
    if (q.courseId) query = query.eq('course_id', q.courseId);
    if (q.after) query = query.or(runKeyset(q.after, tab.asc));
    const rows = rowsOf<RunRow>(await query
        .order('starts_at', { ascending: tab.asc, nullsFirst: false })
        .order('id', { ascending: tab.asc })
        .limit(limit + 1), 'the runs');
    const cut = rows.slice(0, limit);
    const last = cut[cut.length - 1];
    return {
        rows: await runRowsOf(organizationId, viewer.userId, cut),
        meta: listMetaOf(cut, limit),
        next: rows.length > limit && last ? encodeCursor([last.starts_at ?? '', last.id]) : null,
    };
}

// ── One run ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface RosterRow {
    id: string; student_id: number; status: string; rsvp: string | null; attendance: string | null; present_minutes: number | null;
    recommended_at: string | null; enrolled_at: string;
}

/** Whether the viewer may open this run: a Learning Manager, or an instructor (academy:instruct) who holds it. */
export async function mayOpenRun(viewer: AcademyViewer, run: { id: string; course_id: string }): Promise<boolean> {
    if (holds(viewer, 'academy:manage')) return true;
    return holds(viewer, 'academy:instruct') && await holdsRun(run.id, run.course_id, viewer.userId);
}

export async function readAcademyRun(
    organizationId: string, viewer: AcademyViewer, sessionId: string, opts: { after: [string, string] | null },
): Promise<AcademyRunRecord | null> {
    requireOrg('readAcademyRun', organizationId);
    if (!isUuid(sessionId)) return null;
    const run = oneOf<RunRecordRow>(await supabase.from('academy_sessions').select(RUN_RECORD_COLS)
        .eq('organization_id', organizationId).eq('id', sessionId).maybeSingle(), 'the run');
    if (!run) return null;
    // Whether the viewer holds it rides the record, as it rides a Runs row (the run's writers pass a Learning Manager
    // or a holder, assertCanRunSession); a Learning Manager who does not hold it is admitted with `held` false.
    const held = await holdsRun(run.id, run.course_id, viewer.userId);
    if (!holds(viewer, 'academy:manage') && !(holds(viewer, 'academy:instruct') && held)) return null;
    const course = oneOf<{ id: string; title: string; delivery: string }>(await supabase.from('academy_courses').select('id, title, delivery')
        .eq('organization_id', organizationId).eq('id', run.course_id).maybeSingle(), 'the run\'s course');
    if (!course) throw new Error('the run\'s course: not in this organisation');

    const [outcomes, outlines, everyone, ownInstructors] = await Promise.all([
        supabase.from('academy_outcomes').select('id, title, required').eq('course_id', course.id)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(1_000)
            .then((r) => rowsOf<{ id: number; title: string; required: boolean | null }>(r, 'the competencies')),
        readOutlines([course.id]),
        // Every learner still on the run, exactly: the counts are over the whole run, never the page.
        readExactly<{ id: string; rsvp: string | null; attendance: string | null }>('the run\'s learners', FAN_OUT_CAP,
            () => supabase.from('academy_enrollments').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('session_id', run.id).neq('status', 'withdrawn'),
            (from, to) => supabase.from('academy_enrollments').select('id, rsvp, attendance')
                .eq('organization_id', organizationId).eq('session_id', run.id).neq('status', 'withdrawn')
                .order('id', { ascending: true }).range(from, to)),
        // The run's own instructors, a child of the run this org's read already placed. Past one page, it throws (never a
        // list cut short).
        supabase.from('academy_session_instructors').select('user_id').eq('session_id', run.id)
            .order('user_id', { ascending: true }).limit(1_000)
            .then((r) => rowsOf<{ user_id: number }>(r, 'the run\'s instructors')),
    ]);
    if (outcomes.length >= 1_000) throw new Error('the competencies: more than one page');
    if (ownInstructors.length >= 1_000) throw new Error('the run\'s instructors: more than one page');
    const required = outcomes.filter((o) => o.required !== false).map((o) => o.id);
    const requiredSet = new Set(required);
    const recordedRows = await fanOut<{ id: number; enrollment_id: string; outcome_id: number }>('the verdicts recorded', everyone.map((e) => e.id),
        'id, enrollment_id, outcome_id',
        (chunk, cols, head) => supabase.from('academy_outcome_results').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('enrollment_id', chunk) as unknown as FanOutQuery, ['id']);
    const tally = (pick: (e: { rsvp: string | null; attendance: string | null }) => boolean) => everyone.filter(pick).length;

    // The page: (enrolled_at, id) ascending.
    let page = supabase.from('academy_enrollments')
        .select('id, student_id, status, rsvp, attendance, present_minutes, recommended_at, enrolled_at')
        .eq('organization_id', organizationId).eq('session_id', run.id).neq('status', 'withdrawn');
    if (opts.after) {
        const [at, id] = opts.after.map(quoteFilterValue);
        page = page.or(`enrolled_at.gt.${at},and(enrolled_at.eq.${at},id.gt.${id})`);
    }
    const rows = rowsOf<RosterRow>(await page.order('enrolled_at', { ascending: true }).order('id', { ascending: true })
        .limit(ACADEMY_ROSTER_PAGE + 1), 'the roster');
    const cut = rows.slice(0, ACADEMY_ROSTER_PAGE);
    const ids = cut.map((e) => e.id);
    const [people, verdicts, ticks, instructorPeople] = await Promise.all([
        readPeople(organizationId, cut.map((e) => e.student_id)),
        fanOut<{ id: number; enrollment_id: string; outcome_id: number; verdict: string }>('the roster\'s verdicts', ids, 'id, enrollment_id, outcome_id, verdict',
            (chunk, cols, head) => supabase.from('academy_outcome_results').select(cols, head ? { count: 'exact', head: true } : undefined)
                .in('enrollment_id', chunk) as unknown as FanOutQuery, ['id']),
        readTicks(ids),
        readPeople(organizationId, ownInstructors.map((i) => i.user_id)),
    ]);
    const lessonIds = new Set((outlines.get(course.id)?.modules ?? []).flatMap((m) => m.lessons.map((l) => l.id)));
    const lines = cut.map((e): AcademyRosterLine => {
        const own = verdicts.filter((v) => v.enrollment_id === e.id).map((v) => ({ outcomeId: v.outcome_id, verdict: v.verdict as AcademyOutcomeVerdict }));
        const done = ticks.filter((t) => t.enrollment_id === e.id && lessonIds.has(t.lesson_id));
        const last = done.reduce<string | null>((m, t) => (m === null || t.completed_at > m ? t.completed_at : m), null);
        const attendance = (e.attendance ?? null) as AcademyAttendance | null;
        return {
            enrollmentId: e.id, learner: personOf(people, e.student_id) ?? { id: e.student_id, name: '', avatarUrl: null },
            status: e.status, answer: (e.rsvp === 'yes' || e.rsvp === 'no' ? e.rsvp : null) as AcademyRsvp | null, attendance,
            presentMinutes: e.present_minutes ?? null, lessonsDone: done.length, lessonsTotal: lessonIds.size, verdicts: own,
            readyToRecommend: !isHeldOwn(e.student_id, viewer.userId, holds(viewer, 'academy:manage')) && readyToRecommend({ status: e.status as never, recommendedAt: e.recommended_at ?? null, attendance, verdicts: own }, required),
            recommendedAt: e.recommended_at ?? null, lastActivityAt: last,
        };
    });
    // People in flight (an implicit run): the most stalled first, within the page.
    if (run.is_implicit) lines.sort((a, b) => String(a.lastActivityAt ?? '').localeCompare(String(b.lastActivityAt ?? '')));
    const lastRow = cut[cut.length - 1];
    return {
        id: run.id, title: run.title, courseId: course.id, courseTitle: course.title, delivery: course.delivery as AcademyDelivery,
        status: run.status, isImplicit: run.is_implicit === true, startsAt: run.starts_at ?? null, endsAt: run.ends_at ?? null,
        location: run.location ?? null, capacity: run.capacity ?? null, enrolmentOpen: run.enrollment_open !== false, held,
        nudgedAt: run.nudged_at ?? null,
        instructors: ownInstructors.flatMap((i) => { const p = personOf(instructorPeople, i.user_id); return p ? [p] : []; }),
        teachable: await readTeachable(organizationId),
        counts: {
            taken: everyone.length,
            confirmed: tally((e) => e.rsvp === 'yes'), declined: tally((e) => e.rsvp === 'no'), silent: tally((e) => e.rsvp === null),
            present: tally((e) => e.attendance === 'present'), late: tally((e) => e.attendance === 'late'),
            absent: tally((e) => e.attendance === 'absent'), excused: tally((e) => e.attendance === 'excused'),
            verdictsRecorded: recordedRows.filter((r) => requiredSet.has(r.outcome_id)).length,
            verdictsTotal: everyone.length * required.length,
        },
        competencies: outcomes.map((o) => ({ id: o.id, title: o.title, required: o.required !== false })),
        roster: {
            rows: lines,
            meta: listMetaOf(cut, ACADEMY_ROSTER_PAGE, (e) => e.enrolled_at),
            next: rows.length > ACADEMY_ROSTER_PAGE && lastRow ? encodeCursor([lastRow.enrolled_at, lastRow.id]) : null,
        },
    };
}

// ── The week: the runs list inside one week ──────────────────

/** The instructor rows of one member a week's read holds (the runs and courses they hold); past it the read throws. */
export const WEEK_HELD_CAP = 1_000;

type WeekRunSqlRow = RunRow;

/** The runs list's own rule windowed (never implicit, any tab), at cap+1, `narrow` adding the held filter before the cut. */
async function weekRunsWhere(organizationId: string, w: { from: string; to: string }, cap: number, narrow?: { col: 'id' | 'course_id'; ids: readonly string[] }): Promise<WeekRunSqlRow[]> {
    let q = supabase.from('academy_sessions').select(RUN_COLS)
        .eq('organization_id', organizationId).eq('is_implicit', false)
        .not('starts_at', 'is', null).lt('starts_at', w.to).or(weekRunOverlapOr(w.from));
    if (narrow) q = q.in(narrow.col, [...narrow.ids]);
    return rowsOrThrow<WeekRunSqlRow>(await q.order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(cap + 1), "the week's runs");
}

async function weekRunRows(organizationId: string, runs: readonly WeekRunSqlRow[], fromMs: number, toMs: number): Promise<Array<WeekRunRow & { coursePublished: boolean }>> {
    const kept = runs.filter((r) => r.is_implicit === false && runInWeek(r, fromMs, toMs));
    if (kept.length === 0) return [];
    const courses = await readCoursesById(organizationId, kept.map((r) => r.course_id));
    return kept.map((r) => ({ ...weekRunRowOf(r, courses.get(r.course_id)?.title ?? ''), coursePublished: courses.get(r.course_id)?.status === 'published' }));
}

const byRunStart = (a: { starts_at: string | null; id: string }, b: { starts_at: string | null; id: string }): number =>
    String(a.starts_at).localeCompare(String(b.starts_at)) || a.id.localeCompare(b.id);

/** A run of The org's week, with what its link needs: whether the viewer may open the run, and whether its course is published. */
export type WeekOrgRunRow = WeekRunRow & { opensRun: boolean; coursePublished: boolean };

/**
 * The org for academy:instruct: every dated run the runs list shows this reader (never an implicit run, any tab),
 * overlapping the week, in SQL, at cap+1. `opensRun` is readAcademyRun's own gate for each row kept (a Learning Manager, or
 * academy:instruct and the run held: heldRunIds, its two reads one after the other), so a row links its run only where the
 * record opens; `coursePublished` says whether the Catalogue's course page opens for someone who does not staff it.
 */
export async function readWeekRuns(
    organizationId: string, viewer: AcademyViewer, ask: { from: string; to: string; cap: number },
): Promise<{ rows: WeekOrgRunRow[]; more: boolean }> {
    requireOrg('readWeekRuns', organizationId);
    if (!isId(viewer.userId)) throw new Error('readWeekRuns: a viewer is required');
    const w = weekRunWindow(ask);
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    const rows = await weekRunsWhere(organizationId, w, cap);
    const kept = await weekRunRows(organizationId, rows.slice(0, cap), w.fromMs, w.toMs);
    const manage = holds(viewer, 'academy:manage');
    const held = manage || !holds(viewer, 'academy:instruct') ? new Set<string>()
        : await heldRunIds(viewer.userId, kept.map((r) => ({ id: r.id, course_id: r.courseId })), { sequenced: true });
    return { rows: kept.map((r) => ({ ...r, opensRun: manage || held.has(r.id) })), more: rows.length > cap };
}

/**
 * Mine: the runs the viewer holds (heldRunIds' reach: an instructor of the run, or of its course), overlapping the week: their
 * instructor rows first (exact, WEEK_HELD_CAP), then the runs list's rule narrowed to those runs and courses in SQL, each chunk
 * at cap+1, one statement at a time. A run they do not hold never takes a place.
 */
export async function readWeekHeldRuns(organizationId: string, viewerId: number, ask: { from: string; to: string; cap: number }): Promise<{ rows: WeekRunRow[]; more: boolean }> {
    requireOrg('readWeekHeldRuns', organizationId);
    if (!isId(viewerId)) throw new Error('readWeekHeldRuns: a viewer is required');
    const w = weekRunWindow(ask);
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    const sessions = await readExactly<{ id: number; session_id: string }>('the runs you hold', WEEK_HELD_CAP,
        () => supabase.from('academy_session_instructors').select('id', { count: 'exact', head: true }).eq('user_id', viewerId),
        (from, to) => supabase.from('academy_session_instructors').select('id, session_id').eq('user_id', viewerId).order('id', { ascending: true }).range(from, to));
    const courses = await readExactly<{ id: number; course_id: string }>('the courses you teach', WEEK_HELD_CAP,
        () => supabase.from('academy_course_instructors').select('id', { count: 'exact', head: true }).eq('user_id', viewerId),
        (from, to) => supabase.from('academy_course_instructors').select('id, course_id').eq('user_id', viewerId).order('id', { ascending: true }).range(from, to));
    const found = new Map<string, WeekRunSqlRow>();
    let more = false;
    for (const [col, ids] of [['id', sessions.map((s) => s.session_id)], ['course_id', courses.map((c) => c.course_id)]] as const) {
        for (const chunk of chunksOf([...new Set(ids)])) {
            if (chunk.length === 0) continue;
            const rows = await weekRunsWhere(organizationId, w, cap, { col, ids: chunk });
            if (rows.length > cap) more = true;
            for (const r of rows.slice(0, cap)) found.set(r.id, r);
        }
    }
    const merged = [...found.values()].sort(byRunStart);
    if (merged.length > cap) more = true;
    return { rows: await weekRunRows(organizationId, merged.slice(0, cap), w.fromMs, w.toMs), more };
}
