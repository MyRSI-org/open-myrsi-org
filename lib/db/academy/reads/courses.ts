// `academy_courses`: the staff Courses list. Keyset pages of at most ACADEMY_PAGE_MAX, `q` (a title search), the stage quick
// row as a partition with exact counts, an Access facet, sorted by title, stage or last updated. Every filter runs IN SQL, so
// the page carries listMetaOf's meta. "Running" is a published course with someone on a run still to finish (lib/academy.ts
// courseStage): the set of such courses is read exactly first and filters by id, so a stage's rows and its count agree. Whose
// courses: a Learning Manager reads every course; anyone else the published ones (running included) and the courses they
// instruct, the same reach as academy_course's staff side (courseGate.ts isCourseStaff), so the list never names a draft,
// in-review or archived course whose record is the ONE 404 to them. One or-term the page and every count share.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { listMetaOf } from '../../../listMeta.js';
import { containsForOr, quoteFilterValue } from '../../../pgrest.js';
import type { AcademyDelivery, CourseStage } from '../../../academy.js';
import { ACADEMY_PAGE_MAX, type AcademyCourseRow, type AcademyCourseSort, type AcademyCoursesPage } from '../../../academyReads.js';
import {
    FAN_OUT_CAP, certRef, countOf, encodeCursor, holds, keysetAfter, placesTaken, readCertRefs, requireOrg, rowsOf, type AcademyViewer,
} from './common.js';

/** The most running courses the partition filters by id (one URL); more is a read refused in words, never a part. */
export const RUNNING_IDS_MAX = 200;
/** The most courses one instructor's list admits by id beside the published (one URL); more is refused in words. */
export const TAUGHT_IDS_MAX = 200;

const STAGE_STATUS: Readonly<Record<Exclude<CourseStage, 'running'>, string>> = {
    draft: 'draft', review: 'pending_approval', published: 'published', archived: 'archived',
};
const STATUS_STAGE: Readonly<Record<string, CourseStage>> = { draft: 'draft', pending_approval: 'review', published: 'published', archived: 'archived' };

export interface CoursesQuery {
    limit: number;
    stage: CourseStage | null;
    access: 'open' | 'gated' | null;
    q: string | null;
    sort: AcademyCourseSort;
    /** The keyset of the sort: title [title, id]; updated [updated_at, id]; stage [status, title, id]. */
    after: Array<string | number> | null;
}

/** The courses with someone on a run still to finish (scheduled or under way), exactly. */
export async function readRunningCourseIds(organizationId: string): Promise<Set<string>> {
    const live = await readExactly<{ id: string; course_id: string }>('the runs still to finish', FAN_OUT_CAP,
        () => supabase.from('academy_sessions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('status', ['scheduled', 'in_progress']),
        (from, to) => supabase.from('academy_sessions').select('id, course_id')
            .eq('organization_id', organizationId).in('status', ['scheduled', 'in_progress'])
            .order('id', { ascending: true }).range(from, to));
    const taken = await placesTaken(organizationId, live.map((r) => r.id));
    return new Set(live.filter((r) => (taken.get(r.id) ?? 0) > 0).map((r) => r.course_id));
}

/** The courses this member instructs (the instructor table carries no organization_id: the org-scoped page decides). */
async function readTaughtCourseIds(viewerId: number): Promise<string[]> {
    const rows = await readExactly<{ id: number; course_id: string }>('the courses you teach', FAN_OUT_CAP,
        () => supabase.from('academy_course_instructors').select('id', { count: 'exact', head: true }).eq('user_id', viewerId),
        (from, to) => supabase.from('academy_course_instructors').select('id, course_id').eq('user_id', viewerId)
            .order('id', { ascending: true }).range(from, to));
    const ids = [...new Set(rows.map((r) => r.course_id))].sort();
    if (ids.length > TAUGHT_IDS_MAX) throw new Error(`the courses you teach: more than ${TAUGHT_IDS_MAX}`);
    return ids;
}

/**
 * Whose courses (the header): null for a Learning Manager (every course of the org); else the published and, holding
 * academy:instruct, the courses the viewer instructs, as one or-term.
 */
async function coursesScopeOf(viewer: AcademyViewer): Promise<string | null> {
    if (holds(viewer, 'academy:manage')) return null;
    const taught = holds(viewer, 'academy:instruct') ? await readTaughtCourseIds(viewer.userId) : [];
    return taught.length === 0 ? 'status.eq.published' : `status.eq.published,id.in.${idList(taught)}`;
}

/** The course filters every count and the page share beside the org: whose courses, the access facet and the search. */
interface Filterable { eq(c: string, v: string): Filterable; or(f: string): Filterable }
function facets<Q>(q: Q, query: CoursesQuery, scope: string | null): Q {
    let out = q as unknown as Filterable;
    if (scope) out = out.or(scope);
    if (query.access) out = out.eq('access', query.access);
    if (query.q) out = out.or(`title.imatch.${containsForOr(query.q)}`);
    return out as unknown as Q;
}

const idList = (ids: readonly string[]): string => `(${ids.map(quoteFilterValue).join(',')})`;

export async function readAcademyCourses(organizationId: string, viewer: AcademyViewer, query: CoursesQuery): Promise<AcademyCoursesPage> {
    requireOrg('readAcademyCourses', organizationId);
    const limit = Math.min(Math.max(Math.trunc(query.limit) || ACADEMY_PAGE_MAX, 1), ACADEMY_PAGE_MAX);
    const [running, scope] = await Promise.all([readRunningCourseIds(organizationId), coursesScopeOf(viewer)]);
    if (running.size > RUNNING_IDS_MAX) throw new Error(`the running courses: more than ${RUNNING_IDS_MAX}`);
    const runningIds = [...running].sort();

    // The partition's exact counts, under the same scope, access facet and search as the page.
    const head = () => facets(supabase.from('academy_courses').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId), query, scope);
    const [draft, review, publishedAll, archived, runningCount] = await Promise.all([
        countOf('the draft courses', () => head().eq('status', 'draft')),
        countOf('the courses in review', () => head().eq('status', 'pending_approval')),
        countOf('the published courses', () => head().eq('status', 'published')),
        countOf('the archived courses', () => head().eq('status', 'archived')),
        runningIds.length === 0 ? Promise.resolve(0) : countOf('the running courses', () => head().eq('status', 'published').in('id', runningIds)),
    ]);
    const counts: Record<CourseStage, number> = { draft, review, published: publishedAll - runningCount, running: runningCount, archived };

    let page = supabase.from('academy_courses').select('id, title, status, delivery, access, updated_at, certification_id')
        .eq('organization_id', organizationId);
    page = facets(page, query, scope);
    if (query.stage === 'running') {
        if (runningIds.length === 0) return { rows: [], meta: listMetaOf([], limit), next: null, counts };
        page = page.eq('status', 'published').in('id', runningIds);
    } else if (query.stage === 'published') {
        page = page.eq('status', 'published');
        if (runningIds.length > 0) page = page.not('id', 'in', idList(runningIds));
    } else if (query.stage) {
        page = page.eq('status', STAGE_STATUS[query.stage]);
    }
    const a = query.after;
    if (query.sort === 'title') {
        if (a) page = page.or(keysetAfter([{ col: 'title', asc: true, value: a[0] }, { col: 'id', asc: true, value: a[1] }]));
        page = page.order('title', { ascending: true }).order('id', { ascending: true });
    } else if (query.sort === 'updated') {
        if (a) page = page.or(keysetAfter([{ col: 'updated_at', asc: false, value: a[0] }, { col: 'id', asc: false, value: a[1] }]));
        page = page.order('updated_at', { ascending: false }).order('id', { ascending: false });
    } else {
        if (a) page = page.or(keysetAfter([{ col: 'status', asc: true, value: a[0] }, { col: 'title', asc: true, value: a[1] }, { col: 'id', asc: true, value: a[2] }]));
        page = page.order('status', { ascending: true }).order('title', { ascending: true }).order('id', { ascending: true });
    }
    const rows = rowsOf<{ id: string; title: string; status: string; delivery: string; access: string; updated_at: string; certification_id: number | null }>(
        await page.limit(limit + 1), 'the courses');
    const cut = rows.slice(0, limit);
    const certs = await readCertRefs(organizationId, cut.map((c) => c.certification_id));
    const last = cut[cut.length - 1];
    const cursorOf = (c: typeof last) => (query.sort === 'title' ? [c.title, c.id] : query.sort === 'updated' ? [c.updated_at, c.id] : [c.status, c.title, c.id]);
    return {
        rows: cut.map((c): AcademyCourseRow => ({
            id: c.id, title: c.title,
            stage: c.status === 'published' && running.has(c.id) ? 'running' : STATUS_STAGE[c.status] ?? 'draft',
            delivery: c.delivery as AcademyDelivery, access: c.access, updatedAt: c.updated_at,
            award: c.certification_id == null ? null : certRef(certs.get(c.certification_id)),
        })),
        meta: listMetaOf(cut, limit),
        next: rows.length > limit && last ? encodeCursor(cursorOf(last)) : null,
        counts,
    };
}
