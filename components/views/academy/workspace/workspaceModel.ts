import { PUBLISH_CHECK_KEYS, courseStage, type CourseStage, type PublishCheck } from '../../../../lib/academy';
import type { AcademyBlock, AcademyCourseRecord, AcademyPage, AcademyPerson, AcademyRunRow } from '../../../../lib/academyReads';
import type { AcademyCoursePhase } from '../../../../lib/addressable';
import type { AcademyCourseStatus, AcademySessionStatus } from '../../../../types';
import { phaseOfStage } from '../courses/coursesModel';
import { landCourse } from '../course/coursePageModel';
import { isListMeta, isPerson } from '../learning/learningModel';

/**
 * The course workspace, the pure half: the record landed with its staff side (`academy_course?id=`: Build's links, checks,
 * settings and review page, Run's runs, Record's counts), where the course is (its stage), which of the three phases
 * opens, and who may do what there. The PHASE gates writes: in review nothing in Build is editable, for authors and
 * managers alike, until a Learning Manager decides; the decision bar is a decider's alone (academy:manage, the map's gate
 * on approve and reject). No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isIdOrNull = (v: unknown): v is number | null => v === null || isId(v);

export type CourseStaff = NonNullable<AcademyCourseRecord['staff']>;
export type ReviewRow = CourseStaff['build']['reviews']['rows'][number];
/** The course record with its staff side; `staff` null when the reader sent none (the viewer is not its staff). */
export type WorkspaceRecord = AcademyCourseRecord & { staffSide: CourseStaff | null };

export function isCheck(v: unknown): v is PublishCheck {
    return isObj(v) && (PUBLISH_CHECK_KEYS as readonly unknown[]).includes(v.key) && (v.state === 'pass' || v.state === 'fail' || v.state === 'not_needed')
        && (v.unlinked === undefined || (Array.isArray(v.unlinked) && v.unlinked.every(isStr)));
}
function isReview(v: unknown): v is ReviewRow {
    return isObj(v) && isId(v.id) && isStr(v.decision) && isStrOrNull(v.note ?? null) && (v.by === null || isPerson(v.by)) && isStr(v.at);
}
export function isRunRow(v: unknown): v is AcademyRunRow {
    return isObj(v) && isStr(v.id) && isStr(v.title) && isStr(v.courseId) && isStr(v.courseTitle) && isStr(v.status)
        && isStrOrNull(v.startsAt ?? null) && isStrOrNull(v.endsAt ?? null) && isStrOrNull(v.location ?? null)
        && (v.capacity === null || isCount(v.capacity)) && isCount(v.taken) && typeof v.held === 'boolean';
}
function isPage<T>(v: unknown, row: (r: unknown) => r is T): v is AcademyPage<T> {
    return isObj(v) && Array.isArray(v.rows) && v.rows.every(row) && isListMeta(v.meta) && (v.next === null || isStr(v.next));
}
type RecordCounts = CourseStaff['record'] extends AcademyBlock<infer T> ? T : never;
function isRecordCounts(v: unknown): v is RecordCounts {
    return isObj(v) && isCount(v.inFlight) && isCount(v.completed) && isCount(v.notAwarded) && isCount(v.withdrawn);
}

/** The staff side in its shape: null when the reader sent none; 'bad' when it sent one that is not its shape. */
export function landStaff(raw: unknown): CourseStaff | null | 'bad' {
    const c = isObj(raw) ? raw.academyCourse : null;
    if (!isObj(c) || c.staff === undefined) return null;
    const s = c.staff;
    if (!isObj(s) || !isObj(s.build)) return 'bad';
    const b = s.build;
    const settings = b.settings;
    if (!Array.isArray(b.links) || !b.links.every((l) => isObj(l) && isId(l.lessonId) && Array.isArray(l.outcomeIds) && l.outcomeIds.every(isId))
        || !Array.isArray(b.checks) || !b.checks.every(isCheck)
        || !isObj(settings) || !isIdOrNull(settings.unitId ?? null) || !isIdOrNull(settings.minRankId ?? null) || !isIdOrNull(settings.certificationId ?? null)
        || !Array.isArray(settings.instructors) || !settings.instructors.every(isPerson)
        || !isPage(b.reviews, isReview) || !isPage(s.runs, isRunRow)) return 'bad';
    // The hidden run's id; absent reads as none (People in flight then says Unavailable when anyone is on it, never empty).
    const hiddenRun = s.hiddenRun ?? null;
    if (!isStrOrNull(hiddenRun)) return 'bad';
    const rec = s.record;
    const record: CourseStaff['record'] = isObj(rec) && rec.state === 'ok' && isRecordCounts(rec.data) ? { state: 'ok', data: rec.data } : { state: 'unavailable' };
    return {
        build: {
            links: b.links as CourseStaff['build']['links'],
            checks: b.checks as PublishCheck[],
            settings: {
                unitId: (settings.unitId ?? null) as number | null, minRankId: (settings.minRankId ?? null) as number | null,
                certificationId: (settings.certificationId ?? null) as number | null, instructors: settings.instructors as AcademyPerson[],
            },
            reviews: b.reviews as CourseStaff['build']['reviews'],
        },
        runs: s.runs as CourseStaff['runs'],
        record,
        hiddenRun,
        // Who may be picked to teach; absent or not a list of ids reads as could not tell (null).
        teachable: Array.isArray(s.teachable) && s.teachable.every(isId) ? s.teachable as number[] : null,
        // Absent or unknown reads as a draft, the words before it.
        restoresTo: s.restoresTo === 'published' ? 'published' : s.restoresTo === 'draft' ? 'draft' : null,
    };
}

/** `academy_course`'s answer as the workspace reads it; null when the record or its staff side is not its shape. */
export function landWorkspace(raw: unknown): WorkspaceRecord | null {
    const record = landCourse(raw);
    if (!record) return null;
    const staff = landStaff(raw);
    if (staff === 'bad') return null;
    return { ...record, staffSide: staff };
}

const COURSE_STATUSES: readonly AcademyCourseStatus[] = ['draft', 'pending_approval', 'published', 'archived'];
const LIVE_RUN = (r: Pick<AcademyRunRow, 'status'>) => r.status === 'scheduled' || r.status === 'in_progress';

/**
 * Where the course is, by the shared rule (lib/academy.ts courseStage): a published course with someone on a run still to
 * finish is running. A self-paced course's one run is hidden from staff lists, so its learners in flight say it.
 */
export function workspaceStage(record: Pick<AcademyCourseRecord, 'id' | 'status' | 'delivery'>, staff: CourseStaff): CourseStage {
    const status = (COURSE_STATUSES as readonly string[]).includes(record.status) ? record.status as AcademyCourseStatus : 'draft';
    const stage = courseStage({ id: record.id, status }, staff.runs.rows.map((r) => ({ courseId: record.id, status: r.status as AcademySessionStatus, enrollmentCount: r.taken })));
    if (stage === 'published' && record.delivery === 'self_paced' && staff.record.state === 'ok' && staff.record.data.inFlight > 0) return 'running';
    return stage;
}

/** Run is locked until the course is published (13e): said in words on its tab and in its body, never greyed. */
export const runLocked = (status: string): boolean => status === 'draft' || status === 'pending_approval';

/** The phase the address names, else the one the course's stage opens on. */
export function openPhase(named: AcademyCoursePhase | undefined, stage: CourseStage): AcademyCoursePhase {
    return named ?? phaseOfStage(stage);
}

/** Build is editable only while the course is a draft or published (in review it is frozen; archived, it is the record). */
export const buildEditable = (status: string): boolean => status === 'draft' || status === 'published';

export interface WorkspaceActor {
    /** academy:manage: the decider on a course in review (approve, return), and a manager's controls. */
    canManage: boolean;
}
/** The decision bar: a course in review, for a decider only. */
export const mayDecide = (status: string, actor: WorkspaceActor): boolean => status === 'pending_approval' && actor.canManage;
/** Submit for review: a draft, for its staff (the reader sent the staff side only to its instructors and managers). */
export const maySubmit = (status: string): boolean => status === 'draft';

/** A review note's most characters (the server's MAX_REVIEW_NOTE). */
export const REVIEW_NOTE_MAX = 1000;

/** The five checks counted for the Build tab and the decision: how many pass (a check not needed passes). */
export function checksPassing(checks: readonly PublishCheck[]): { pass: number; of: number } {
    return { pass: checks.filter((k) => k.state !== 'fail').length, of: checks.length };
}

export function runStateWord(status: string): string {
    switch (status) {
        case 'scheduled': return 'Scheduled';
        case 'in_progress': return 'In progress';
        case 'completed': return 'Completed';
        case 'cancelled': return 'Cancelled';
        default: return 'Unknown';
    }
}

/** The runs of the page split: Run's (scheduled or running) and Record's (finished or cancelled), each in the page's order. */
export function splitRuns(rows: readonly AcademyRunRow[]): { live: AcademyRunRow[]; past: AcademyRunRow[] } {
    return { live: rows.filter(LIVE_RUN), past: rows.filter((r) => !LIVE_RUN(r)) };
}

/** Run it again: a dated run of a published course, for whoever holds it or a Learning Manager (assertCanRunSession). */
export const mayRunAgain = (run: Pick<AcademyRunRow, 'held'>, status: string, actor: WorkspaceActor): boolean =>
    status === 'published' && (run.held || actor.canManage);

/**
 * The decision Build shows while it matters: the latest, when it returned the course and the course is a draft again or
 * back in review; the full history is Record's. Page 1 of the reviews is newest first.
 */
export function latestReviewShown(status: string, rows: readonly ReviewRow[]): ReviewRow | null {
    const latest = rows[0];
    if (!latest || latest.decision !== 'rejected') return null;
    return status === 'draft' || status === 'pending_approval' ? latest : null;
}

export function reviewWords(decision: string): string {
    if (decision === 'approved') return 'Published';
    if (decision === 'rejected') return 'Returned';
    return 'Unknown';
}

/** New run's bound on its name and place. */
export const RUN_TITLE_MAX = 120;
/** The most seats a run is given on the form. */
export const RUN_SEATS_MAX = 1000;

export interface NewRunForm { title: string; startsAt: string; endsAt: string; location: string; capacity: string }
/** What stops New run or Edit run from sending (`toIso` reads a typed time on the reader's clock), in words, by field; none when it may send. */
export function newRunProblems(f: NewRunForm, toIso: (value: string) => string | null): Partial<Record<keyof NewRunForm, string>> {
    const out: Partial<Record<keyof NewRunForm, string>> = {};
    if (f.title.trim() === '') out.title = 'Give the run a name.';
    const starts = toIso(f.startsAt);
    const ends = toIso(f.endsAt);
    if (f.startsAt.trim() !== '' && starts === null) out.startsAt = 'That is not a time.';
    if (f.endsAt.trim() !== '' && ends === null) out.endsAt = 'That is not a time.';
    else if (ends !== null && starts === null) out.endsAt = 'Give it a start first.';
    else if (ends !== null && starts !== null && Date.parse(ends) <= Date.parse(starts)) out.endsAt = 'It ends after it starts.';
    const seats = f.capacity.trim();
    if (seats !== '' && !(/^[0-9]+$/.test(seats) && Number(seats) >= 1 && Number(seats) <= RUN_SEATS_MAX)) {
        out.capacity = `From 1 to ${RUN_SEATS_MAX.toLocaleString('en-GB')}, or leave it empty for no limit.`;
    }
    return out;
}

/** "6 of 12 seats" or "6 on it" for a run with no seat limit. */
export function seatsTakenWords(run: Pick<AcademyRunRow, 'taken' | 'capacity'>): string {
    const taken = run.taken.toLocaleString('en-GB');
    return run.capacity === null ? `${taken} on it` : `${taken} of ${run.capacity.toLocaleString('en-GB')} seats`;
}
