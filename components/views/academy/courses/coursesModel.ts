import { ACADEMY_DELIVERIES, type AcademyDelivery, type CourseStage } from '../../../../lib/academy';
import {
    ACADEMY_COURSE_SORTS, ACADEMY_PAGE_MAX, ACADEMY_STAGES, type AcademyCourseRow, type AcademyCourseSort,
} from '../../../../lib/academyReads';
import type { AcademyCoursePhase } from '../../../../lib/addressable';
import type { ListMeta } from '../../../../types';
import { isListMeta } from '../learning/learningModel';

/**
 * The staff Courses list, the pure half: the filter and the subset query it becomes (`academy_courses`: the title search,
 * the stage partition, the Access facet and the sort, every one in SQL, so the page's meta and the partition's counts
 * hold), the page landed only in its own shape (not the shape is a failed read, never an empty list), and the words a row
 * says. Which phase a course opens on is its stage's (`phaseOfStage`, the workspace's too). No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Each stage as the list and the workspace name it (the chip's word, registered in lib/statusVocabulary.ts). */
export const STAGE_WORDS: Readonly<Record<CourseStage, string>> = Object.freeze({
    draft: 'Draft', review: 'In review', published: 'Published', running: 'Running', archived: 'Archived',
});

/** How a course is taken, in the three ChoiceCards' words (1m): New course, and How it runs on Build. */
export const DELIVERY_CHOICE_WORDS: Readonly<Record<AcademyDelivery, { title: string; sentence: string; icon: string }>> = Object.freeze({
    cohort: { title: 'Together, on a date', sentence: 'An instructor runs intakes, with seats and attendance.', icon: 'fa-people-group' },
    self_paced: { title: 'Alone, any time', sentence: 'No dates. Members join from the catalogue and work through it.', icon: 'fa-person-walking' },
    assessment: { title: 'Just an assessment', sentence: 'No lessons. Somebody who already knows the job is watched once.', icon: 'fa-clipboard-check' },
});

export const ACCESS_CHOICES = ['open', 'gated'] as const;
export type AccessChoice = typeof ACCESS_CHOICES[number];
export const ACCESS_FACET_WORDS: Readonly<Record<AccessChoice, string>> = Object.freeze({ open: 'Anyone can take a seat', gated: 'We pick who goes on it' });

export type StageChoice = 'all' | CourseStage;
export const isStageChoice = (v: unknown): v is StageChoice => v === 'all' || (ACADEMY_STAGES as readonly unknown[]).includes(v);
export const isCourseSort = (v: unknown): v is AcademyCourseSort => (ACADEMY_COURSE_SORTS as readonly unknown[]).includes(v);
export const SORT_WORDS: Readonly<Record<AcademyCourseSort, string>> = Object.freeze({ title: 'A to Z', stage: 'By stage', updated: 'Newest change' });

export interface CoursesFilter { q: string; stage: StageChoice; access: AccessChoice | null; sort: AcademyCourseSort }
export const NO_COURSES_FILTER: CoursesFilter = Object.freeze({ q: '', stage: 'all', access: null, sort: 'title' });
/** Whether anything narrows the list (the sort orders it, it never narrows). */
export const isCoursesFiltered = (f: CoursesFilter): boolean => f.q.trim() !== '' || f.stage !== 'all' || f.access !== null;

/** New course's bounds on the name and the line on what it is. */
export const COURSE_TITLE_MAX = 200;
export const COURSE_DESCRIPTION_MAX = 2000;

/** The page sizes the Pager offers (the server's most is ACADEMY_PAGE_MAX). */
export const COURSES_SIZES: readonly number[] = Object.freeze([25, ACADEMY_PAGE_MAX]);

/** The subset query a filter, a page size and a cursor become. */
export function coursesQuery(f: CoursesFilter, size: number, cursor: string | null): string {
    const parts = [`academy_courses&limit=${Math.min(Math.max(Math.trunc(size) || ACADEMY_PAGE_MAX, 1), ACADEMY_PAGE_MAX)}`];
    const q = f.q.trim();
    if (q !== '') parts.push(`q=${encodeURIComponent(q)}`);
    if (f.stage !== 'all') parts.push(`stage=${f.stage}`);
    if (f.access !== null) parts.push(`access=${f.access}`);
    if (f.sort !== 'title') parts.push(`sort=${f.sort}`);
    if (cursor) parts.push(`after=${encodeURIComponent(cursor)}`);
    return parts.join('&');
}

function isCourseRow(v: unknown): v is AcademyCourseRow {
    return isObj(v) && isStr(v.id) && isStr(v.title) && (ACADEMY_STAGES as readonly unknown[]).includes(v.stage)
        && (ACADEMY_DELIVERIES as readonly unknown[]).includes(v.delivery) && isStr(v.access) && isStr(v.updatedAt)
        && (v.award === null || (isObj(v.award) && isId(v.award.id) && isStr(v.award.name)));
}
function isCounts(v: unknown): v is Record<CourseStage, number> {
    return isObj(v) && ACADEMY_STAGES.every((s) => isCount(v[s]));
}

export interface CoursesPageRead { rows: AcademyCourseRow[]; meta: ListMeta; next: string | null; counts: Record<CourseStage, number> }

/** `academy_courses`'s page; null when the answer is not that shape (a failed read, never an empty list or a 0). */
export function landCoursesPage(raw: unknown): CoursesPageRead | null {
    if (!isObj(raw)) return null;
    const rows = raw.academyCourses;
    if (!Array.isArray(rows) || !rows.every(isCourseRow) || !isListMeta(raw.academyCoursesMeta) || !isCounts(raw.academyCoursesCounts)) return null;
    const next = raw.academyCoursesNext;
    if (next !== null && next !== undefined && !isStr(next)) return null;
    return { rows, meta: raw.academyCoursesMeta, next: isStr(next) && next !== '' ? next : null, counts: raw.academyCoursesCounts };
}

/** How many courses a stage choice holds under the other filters: exact, from the server's partition. */
export function stageTotal(counts: Record<CourseStage, number>, stage: StageChoice): number {
    return stage === 'all' ? ACADEMY_STAGES.reduce((n, s) => n + counts[s], 0) : counts[stage];
}

/** The phase a course opens on (13e: the phase a course is in decides what opens). */
export function phaseOfStage(stage: CourseStage): AcademyCoursePhase {
    if (stage === 'draft' || stage === 'review') return 'build';
    if (stage === 'archived') return 'record';
    return 'run';
}

/** What a row says comes next, by its stage alone (the list reads no outline); a manager is the decider in review. */
export function nextStepWords(row: Pick<AcademyCourseRow, 'stage' | 'delivery'>, canManage: boolean): string {
    switch (row.stage) {
        case 'draft': return 'Finish it and submit it';
        case 'review': return canManage ? 'Read it and decide' : 'With a Learning Manager';
        case 'published': return row.delivery === 'self_paced' ? 'In the catalogue' : 'Schedule a run';
        case 'running': return row.delivery === 'self_paced' ? 'People in flight' : 'A run is on';
        case 'archived': return 'Out of the catalogue';
    }
}
