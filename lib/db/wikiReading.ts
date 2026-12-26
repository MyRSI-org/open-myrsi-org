// =============================================================================
// Academy's required reading
// =============================================================================
// A lesson is a link SOURCE (`from_kind` lesson). Its body is the `lesson` sanitiser profile's (lib/tiptapValidate.ts): the
// lesson's own nodes, the inline link node and the reading card (`wikireading`, a top-level block naming one page).
//
//   - planLessonLinks: the save path's walk (planWikiLinks as the writer, the lesson its source) and the rows, each card's
//     written `required`; lib/db/academy.ts writes them with writeLinksFrom once the lesson row is written, and a lesson,
//     module or course delete clears them (clearLinksFrom / clearLinksFromEach) before its cascade.
//   - projectLessonContents: every lesson body a reader is sent, through projectDocsForReader (a withheld target is the
//     uniform `{ kind, nid }`, never its title or id); a LIVE card carries its page's facts read live (title, template,
//     doctrine status, reading minutes, the flagged dot; no owner), else it reads withheld.
//   - requiredReadingMinutes: each lesson's required pages' minutes over the pages its reader may read (courseDuration).
//   - readWikiReadingCheck (`wiki_reading_check`): the author's warning, a count only.
//   - tellCourseAuthorsOfFlaggedPage: inside the out-of-date claim (wikiMarks.ts afterWikiPageFlagged), an fyi to the
//     authors of the courses whose lessons require the page. Owes nothing (no resolve path); never touches a certificate.
import { getSystemRoles, isModuleOn } from './common.js';
import { SecurityDenial } from '../errors.js';
import { readRosterCountWindow } from './users.js';
import { notify } from './notifications.js';
import { rolesHoldingPermission, userHoldsPermission } from './permissionHolders.js';
import { getActorClearance } from './actorClearance.js';
import { selectFrom, rowsOf, oneOf, type PgQuery } from './intel/reads/common.js';
import { gateWikiPages, wikiPageIdOf, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { planWikiLinks, projectDocsForReader, resolveRefs, wikiRefIdOf, wikiRefKey, type WikiLinkRowWrite } from './wikiLinks.js';
import { stepMinutesOf } from './wikiPaths.js';
import { assertCanEditCourse } from './academy/guards.js';
import { collectWikiLinkNodes, mapWikiLinks, linkNodeTypeOf, WIKI_READING_NODE } from '../wiki/linkNode.js';
import { tryParseTiptapJson } from '../tiptapValidate.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { log as baseLog } from '../log.js';
import type { WikiLessonBacklink, WikiLessonBacklinks, WikiReadingCardFacts, WikiReadingCheck } from '../../types.js';

const log = baseLog.child({ module: 'db.wikiReading' });

/** Ids a query names at once. */
const CHUNK = 200;
/** Link rows one read pages through (a course's lessons, a page's requirers): past it the read refuses (never a cut sum). */
const LINK_ROWS_MAX = 20_000;
const LINK_ROWS_PAGE = 1000;
/** Enrolled students whose wiki:view is asked one at a time (not on a role that holds it): past it the warning is cut. */
const SOLO_CHECKS_MAX = 50;
/** Members a held-caveat read asks about at once, and caveats with them (one response under PostgREST's 1,000). */
const MEMBER_CHUNK = 200;
const CAVEAT_CHUNK = 5;

/** The enrolments the warning counts: still on the course (enrolled or under way). */
export const WIKI_READING_ACTIVE_ENROLMENTS = ['enrolled', 'in_progress'] as const;
/** The fyi (1q): generic, the page's address carries the rest; no title, course or name. */
export const WIKI_READING_FLAGGED_TYPE = 'wiki_reading_flagged';
export const WIKI_READING_FLAGGED_WORDS = {
    title: 'A required page was flagged',
    body: 'A wiki page one of your courses requires was flagged out of date.',
} as const;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const levelOf = (v: unknown): number => Math.max(0, Math.floor(Number(v) || 0));

function* chunks<T>(list: readonly T[], size = CHUNK): Generator<T[]> {
    for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

/** A stored or sent lesson body as a document, else null (no body, or legacy plain text, which holds no link node). */
const docOf = (raw: unknown): Record<string, unknown> | null =>
    (typeof raw === 'string' ? tryParseTiptapJson(raw) : raw && typeof raw === 'object' ? raw as Record<string, unknown> : null);

// ── The save path ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A lesson body already through the `lesson` sanitiser (a JSON string), walked as planWikiLinks walks a page's (the writer
 * resolves every new target through its kind's gate; a kept node keeps its row; foreign, missing and unreadable save the
 * same), the lesson its source (`lessonId` null on a create: nothing is kept). Each reading card's row is `required`.
 */
export async function planLessonLinks(
    organizationId: string, writer: WikiViewerCtx | null | undefined, content: string | null, stored: string | null, lessonId: number | null,
): Promise<{ content: string | null; rows: WikiLinkRowWrite[] }> {
    if (!organizationId) throw new Error('planLessonLinks: organizationId is required');
    const doc = docOf(content);
    if (!doc) return { content, rows: [] };
    const plan = await planWikiLinks(organizationId, writer, doc, docOf(stored), lessonId === null ? null : { fromKind: 'lesson', fromId: String(lessonId) });
    const cards = new Set(collectWikiLinkNodes(plan.doc).filter((n) => n.type === WIKI_READING_NODE).map((n) => n.attrs.nid));
    return { content: JSON.stringify(plan.doc), rows: plan.rows.map((r) => ({ ...r, required: cards.has(r.nid) })) };
}

// ── The read side ───────────────────────────────────────────────────────────────────────────────────────────────────

type CardFactsRow = { id: string; template: string | null; doctrine_status: string | null; reading_minutes: number | null; word_count: number | null; stale_count: number | null };

/** The live facts of these pages as this reader may read them (the gate in SQL). Strict: a failed read throws. */
async function readCardFacts(organizationId: string, reader: WikiViewerCtx, pageIds: readonly string[]): Promise<Map<string, WikiReadingCardFacts>> {
    const out = new Map<string, WikiReadingCardFacts>();
    for (const chunk of chunks([...new Set(pageIds)])) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, template, doctrine_status, reading_minutes, word_count, stale_count, ${WIKI_UNHELD_EMBED}`)
            .eq('organization_id', organizationId).in('id', chunk), reader);
        for (const p of rowsOf<CardFactsRow>(await q, 'the required pages')) {
            out.set(p.id, {
                template: p.template ?? 'plain', status: p.doctrine_status ?? null,
                minutes: stepMinutesOf(p.reading_minutes, p.word_count), flagged: (p.stale_count ?? 0) > 0,
            });
        }
    }
    return out;
}

/**
 * Lesson bodies as this reader may read them (the player, a course's build, v15's readers): each through
 * projectDocsForReader with its own link rows; a live reading card gains its page's facts (WikiReadingCardFacts), and a
 * card whose facts could not be read for this reader (gone since) leaves withheld. A body that is not a document is sent
 * as stored. No reader: every link withheld.
 */
export async function projectLessonContents(
    organizationId: string, reader: WikiViewerCtx | null | undefined, lessons: ReadonlyArray<{ id: number; content: string | null }>,
): Promise<Map<number, string | null>> {
    if (!organizationId) throw new Error('projectLessonContents: organizationId is required');
    const out = new Map<number, string | null>(lessons.map((l) => [l.id, l.content]));
    const items = lessons.flatMap((l) => {
        const doc = docOf(l.content);
        return doc ? [{ lessonId: l.id, doc, source: { fromKind: 'lesson' as const, fromId: String(l.id) } }] : [];
    });
    if (items.length === 0 || items.every((it) => collectWikiLinkNodes(it.doc).length === 0)) return out;
    const projected = await projectDocsForReader(organizationId, reader, items);
    const liveCards = projected.flatMap((d) => collectWikiLinkNodes(d).filter((n) => n.type === WIKI_READING_NODE && n.attrs.id !== undefined).map((n) => n.attrs.id as string));
    const facts = reader && liveCards.length > 0 ? await readCardFacts(organizationId, reader, liveCards) : new Map<string, WikiReadingCardFacts>();
    projected.forEach((d, n) => {
        const withFacts = mapWikiLinks(d, (_a, node) => {
            const attrs = node.attrs as Record<string, unknown>;
            if (linkNodeTypeOf(node) !== WIKI_READING_NODE || typeof attrs.id !== 'string') return node;
            const f = facts.get(attrs.id);
            return f
                ? { type: WIKI_READING_NODE, attrs: { ...attrs, ...f } }
                : { type: WIKI_READING_NODE, attrs: { kind: 'page', ...(typeof attrs.nid === 'string' ? { nid: attrs.nid } : {}) } };
        });
        out.set(items[n].lessonId, JSON.stringify(withFacts));
    });
    return out;
}

/** The live required rows (lesson → page) of these lessons, paged by id to an empty page. Strict. */
async function readRequiredRows(organizationId: string, lessonIds: readonly number[]): Promise<Array<{ from_id: string; to_id: string }>> {
    const out: Array<{ from_id: string; to_id: string }> = [];
    for (const chunk of chunks([...new Set(lessonIds.filter(isId))].map(String))) {
        let after: number | null = null;
        for (;;) {
            let q: PgQuery = selectFrom('wiki_page_links', 'id, from_id, to_id').eq('organization_id', organizationId).eq('from_kind', 'lesson')
                .eq('required', true).eq('to_kind', 'page').eq('removed', false).in('from_id', chunk);
            if (after !== null) q = q.gt('id', after);
            const page = rowsOf<{ id: number; from_id: string; to_id: string | null }>(await q.order('id', { ascending: true }).limit(LINK_ROWS_PAGE), 'the required reading');
            if (page.length === 0) break;
            for (const r of page) if (r.to_id !== null) out.push({ from_id: r.from_id, to_id: r.to_id });
            if (out.length > LINK_ROWS_MAX) throw new Error('the required reading: more rows than one read takes');
            after = page[page.length - 1].id;
        }
    }
    return out;
}

/**
 * Each lesson's required reading in minutes: the pages its cards name that THIS reader may read (each kind's own gate:
 * wiki:view, the Wiki on, the read rule; a Client none), each once a lesson, at the page's minutes (the writer's, else its
 * words at 200 a minute). A page the reader may not read adds nothing (no trace of it). Strict: a failed read throws.
 */
export async function requiredReadingMinutes(organizationId: string, reader: WikiViewerCtx | null | undefined, lessonIds: readonly number[]): Promise<Map<number, number>> {
    if (!organizationId) throw new Error('requiredReadingMinutes: organizationId is required');
    const out = new Map<number, number>();
    if (!reader || lessonIds.length === 0) return out;
    const rows = await readRequiredRows(organizationId, lessonIds);
    if (rows.length === 0) return out;
    const live = await resolveRefs(organizationId, reader, rows.map((r) => ({ kind: 'page' as const, id: r.to_id })));
    const readable = [...new Set(rows.map((r) => wikiPageIdOf(r.to_id)).filter((id): id is string => id !== null && live.has(wikiRefKey('page', id))))];
    const facts = readable.length > 0 ? await readCardFacts(organizationId, reader, readable) : new Map<string, WikiReadingCardFacts>();
    const seen = new Set<string>();
    for (const r of rows) {
        const lesson = Number(r.from_id);
        const page = wikiPageIdOf(r.to_id);
        const f = page ? facts.get(page) : undefined;
        if (!isId(lesson) || !page || !f || seen.has(`${lesson}:${page}`)) continue;
        seen.add(`${lesson}:${page}`);
        out.set(lesson, (out.get(lesson) ?? 0) + f.minutes);
    }
    return out;
}

// ── Linked from's Lessons (the page's own read, `wiki_page`) ────────────────────────────────────────────────────────

/** Linked from's Lessons shown, at most; `more` counts the readable rest. */
export const WIKI_LESSON_BACKLINKS_SHOWN = 20;

/**
 * Linked from's Lessons on a page (1q: required reading "shows in the page's backlinks"): the lessons holding a live link to
 * it (a reading card or an inline link) whose course THIS reader may read by the catalogue rule (Academy's course kind gate
 * through resolveRefs: academy:view, published, this org, the Academy on, never a Client). A lesson of a course they may not
 * read is dropped uncounted. `required` when any of its links here is a card. Sorted by course, then lesson; at most
 * WIKI_LESSON_BACKLINKS_SHOWN, `more` the readable rest (every row is read, so it is exact). The page's own gate is its
 * caller's (getWikiPageDetail). A failed read is the group's Unavailable (logged), never an empty group.
 */
export async function readLessonBacklinks(organizationId: string, viewer: WikiViewerCtx | null | undefined, pageId: string): Promise<WikiLessonBacklinks> {
    if (!organizationId) throw new Error('readLessonBacklinks: organizationId is required');
    if (!viewer) return { state: 'ok', items: [], more: 0 };
    try {
        const rows = await readAll<{ id: number; from_id: string; required: boolean | null }>('the lessons linking the page',
            () => selectFrom('wiki_page_links', 'id, from_id, required').eq('organization_id', organizationId).eq('from_kind', 'lesson')
                .eq('to_kind', 'page').eq('to_id', pageId).eq('removed', false));
        const required = new Map<number, boolean>();
        for (const r of rows) {
            const id = Number(r.from_id);
            if (isId(id)) required.set(id, (required.get(id) ?? false) || r.required === true);
        }
        if (required.size === 0) return { state: 'ok', items: [], more: 0 };
        const lessons: Array<{ id: number; title: string; module_id: number }> = [];
        for (const chunk of chunks([...required.keys()])) {
            lessons.push(...rowsOf<{ id: number; title: string; module_id: number }>(await selectFrom('academy_lessons', 'id, title, module_id')
                .in('id', chunk).limit(CHUNK), 'the linking lessons'));
        }
        const courseOf = new Map<number, string>();
        for (const chunk of chunks([...new Set(lessons.map((l) => l.module_id))])) {
            for (const m of rowsOf<{ id: number; course_id: string }>(await selectFrom('academy_modules', 'id, course_id').in('id', chunk).limit(CHUNK), 'the linking lessons\' modules')) {
                const course = wikiRefIdOf('course', m.course_id);
                if (course) courseOf.set(m.id, course);
            }
        }
        const courses = await resolveRefs(organizationId, viewer, [...new Set(courseOf.values())].map((id) => ({ kind: 'course' as const, id })));
        const items: WikiLessonBacklink[] = lessons.flatMap((l) => {
            const courseId = courseOf.get(l.module_id);
            const course = courseId ? courses.get(wikiRefKey('course', courseId)) : undefined;
            return courseId && course ? [{ lessonId: l.id, title: l.title, courseId, courseTitle: course.title, required: required.get(l.id) === true }] : [];
        }).sort((a, b) => a.courseTitle.localeCompare(b.courseTitle, 'en-GB') || a.title.localeCompare(b.title, 'en-GB') || a.lessonId - b.lessonId);
        return { state: 'ok', items: items.slice(0, WIKI_LESSON_BACKLINKS_SHOWN), more: Math.max(0, items.length - WIKI_LESSON_BACKLINKS_SHOWN) };
    } catch (err) {
        log.warn('wiki: the lessons linking a page could not be read', { organizationId, err: err });
        return { state: 'unavailable' };
    }
}

// ── The author's warning (`wiki_reading_check`) ──────────────────────────────────────────────────────────────────────

export type WikiReadingCheckAnswer = { kind: 'gone' } | { kind: 'ok'; check: WikiReadingCheck };

const noNumber = (reason: 'cut' | 'unavailable'): WikiReadingCheckAnswer => ({ kind: 'ok', check: { enrolled: null, cannotRead: null, reason } });

/** Every row of a list read, keyset-paged by id to an EMPTY page (a short page never ends it); a failed page throws. */
async function readAll<T extends { id: string | number }>(what: string, build: () => PgQuery): Promise<T[]> {
    const out: T[] = [];
    let after: string | number | null = null;
    for (;;) {
        let q = build();
        if (after !== null) q = q.gt('id', after);
        const page = rowsOf<T>(await q.order('id', { ascending: true }).limit(LINK_ROWS_PAGE), what);
        if (page.length === 0) break;
        out.push(...page);
        if (out.length > LINK_ROWS_MAX) throw new Error(`${what}: more rows than one read takes`);
        after = page[page.length - 1].id;
    }
    return out;
}

/**
 * Before a lesson's author makes a page required reading (1q): how many of the course's ACTIVE enrolments (enrolled or under
 * way, WIKI_READING_ACTIVE_ENROLMENTS) cannot read it. ONE 404 (`gone`) unless the caller may edit the course (academy:instruct,
 * then assertCanEditCourse: a Learning Manager or one of its instructors; the Academy on) AND may read the page (its read
 * gate); nothing is counted first. The students are counted over the roster's own window (each clearance AS IT READS, the
 * 12-month lapse applied there), Clients (the system Client ROLE ID) and departed members out; a student reads the page when
 * they hold wiki:view, their level is at least the page's and they hold every caveat on it. A count only, never names; a cut
 * window, or a read that failed, answers no number (`reason`), never a smaller one.
 */
export async function readWikiReadingCheck(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, input: { courseId: unknown; pageId: unknown },
): Promise<WikiReadingCheckAnswer> {
    if (!organizationId) throw new Error('readWikiReadingCheck: organizationId is required');
    const courseId = typeof input.courseId === 'string' ? input.courseId.trim().toLowerCase() : '';
    const pageId = wikiPageIdOf(input.pageId);
    if (!viewer || !isId(viewer.id) || !UUID_RE.test(courseId) || !pageId) return { kind: 'gone' };
    const perms = (viewer.permissions ?? []) as string[];
    if (!permissionSatisfied(perms, 'academy:instruct') || !(await isModuleOn(organizationId, 'academy'))) return { kind: 'gone' };
    try {
        await assertCanEditCourse(organizationId, courseId, viewer.id, permissionSatisfied(perms, 'academy:manage'));
    } catch (err) {
        if (err instanceof SecurityDenial) return { kind: 'gone' };
        throw err;
    }
    const page = oneOf<{ id: string; classification_level: number | null; wiki_page_limiting_markers: Array<{ marker_id: number }> | null }>(await gateWikiPages(
        selectFrom('wiki_pages', `id, classification_level, wiki_page_limiting_markers(marker_id), ${WIKI_UNHELD_EMBED}`)
            .eq('id', pageId).eq('organization_id', organizationId), viewer).maybeSingle(), 'the page');
    if (!page) return { kind: 'gone' };
    const level = levelOf(page.classification_level);
    const caveats = [...new Set((page.wiki_page_limiting_markers ?? []).map((m) => Number(m.marker_id)))];

    // The course's active enrolments, every run (a self-paced course's hidden one too).
    let studentIds: number[];
    try {
        const runs = await readAll<{ id: string }>('the course\'s runs',
            () => selectFrom('academy_sessions', 'id').eq('organization_id', organizationId).eq('course_id', courseId));
        const enrolments: Array<{ student_id: number }> = [];
        for (const chunk of chunks(runs.map((r) => r.id))) {
            enrolments.push(...await readAll<{ id: string; student_id: number }>('the course\'s enrolments',
                () => selectFrom('academy_enrollments', 'id, student_id').eq('organization_id', organizationId).in('session_id', chunk)
                    .in('status', [...WIKI_READING_ACTIVE_ENROLMENTS])));
        }
        studentIds = [...new Set(enrolments.map((e) => e.student_id).filter(isId))];
    } catch (err) {
        log.error('wiki reading check: the enrolments could not be read, so no count', { organizationId, err });
        return noNumber('unavailable');
    }

    // The roster window, as it reads, Clients out.
    const [roster, roles] = await Promise.all([readRosterCountWindow(organizationId), getSystemRoles(organizationId).catch(() => null)]);
    if (roster.failed) return noNumber('unavailable');
    if (roster.meta.saturated) return noNumber('cut');
    const clientRoleId = roles?.client?.id ?? null;
    if (clientRoleId === null) {
        log.warn('wiki reading check: the Client role cannot be placed, so no count', { organizationId });
        return noNumber('unavailable');
    }
    const enrolled = new Set(studentIds);
    type Student = { id: number; roleId: number | null; level: number; held: Set<number> };
    const students: Student[] = roster.rows
        .filter((u) => isId(u.id) && enrolled.has(u.id) && u.role_id !== clientRoleId)
        .map((u) => ({ id: u.id, roleId: u.role_id ?? null, level: levelOf(u.clearance_level?.level), held: new Set<number>() }));
    if (students.length === 0) return { kind: 'ok', check: { enrolled: 0, cannotRead: 0 } };

    try {
        // The caveats each student holds, among the page's.
        if (caveats.length > 0) {
            const byId = new Map(students.map((s) => [s.id, s]));
            for (let i = 0; i < students.length; i += MEMBER_CHUNK) {
                const ids = students.slice(i, i + MEMBER_CHUNK).map((s) => s.id);
                for (let j = 0; j < caveats.length; j += CAVEAT_CHUNK) {
                    const some = caveats.slice(j, j + CAVEAT_CHUNK);
                    const held = rowsOf<{ user_id: number; marker_id: number }>(await selectFrom('user_limiting_markers', 'user_id, marker_id')
                        .in('user_id', ids).in('marker_id', some).order('user_id', { ascending: true }).limit(MEMBER_CHUNK * some.length), 'the held caveats');
                    for (const h of held) byId.get(h.user_id)?.held.add(h.marker_id);
                }
            }
        }
        // wiki:view, the gate's answer: a student on a role holding it holds it; anyone else is asked alone (an office grant).
        const viewRoles = new Set((await rolesHoldingPermission(organizationId, 'wiki:view')).roleIds);
        const solo = students.filter((s) => s.roleId === null || !viewRoles.has(s.roleId));
        if (solo.length > SOLO_CHECKS_MAX) return noNumber('cut');
        const soloHolds = new Set<number>();
        for (const s of solo) if (await userHoldsPermission(organizationId, s.id, 'wiki:view')) soloHolds.add(s.id);
        const reads = (s: Student): boolean => (soloHolds.has(s.id) || (s.roleId !== null && viewRoles.has(s.roleId)))
            && s.level >= level && caveats.every((c) => s.held.has(c));
        return { kind: 'ok', check: { enrolled: students.length, cannotRead: students.filter((s) => !reads(s)).length } };
    } catch (err) {
        log.error('wiki reading check: a student could not be checked, so no count', { organizationId, err });
        return noNumber('unavailable');
    }
}

// ── The flagged page's word to course authors (1q, the staleness chain) ─────────────────────────────────────────────

/**
 * The authors to tell (1q, step 3): the instructors of the courses whose lessons hold a live required row to the page, each
 * once, never the flagger; each only while a live member of the org, not on the system Client ROLE ID (a Client role that
 * cannot be placed: nobody), able to edit the course (academy:instruct: an instructor's writes ask it, assertCanEditCourse
 * the rest) and reading the page (wiki:view, their clearance as it reads and every caveat on it held). The Academy off:
 * nobody. A member who cannot be checked is not told (logged).
 */
export async function readingFlaggedAudience(organizationId: string, pageId: string, flaggerId: number | null): Promise<number[]> {
    if (!organizationId) throw new Error('readingFlaggedAudience: organizationId is required');
    if (!(await isModuleOn(organizationId, 'academy'))) return [];
    const rows = await readAll<{ id: number; from_id: string }>('the lessons requiring the page',
        () => selectFrom('wiki_page_links', 'id, from_id').eq('organization_id', organizationId).eq('from_kind', 'lesson').eq('required', true)
            .eq('to_kind', 'page').eq('to_id', pageId).eq('removed', false));
    const lessonIds = [...new Set(rows.map((r) => Number(r.from_id)).filter(isId))];
    if (lessonIds.length === 0) return [];
    const moduleIds = new Set<number>();
    for (const chunk of chunks(lessonIds)) {
        for (const l of rowsOf<{ module_id: number }>(await selectFrom('academy_lessons', 'id, module_id').in('id', chunk).limit(CHUNK), 'the lessons')) moduleIds.add(l.module_id);
    }
    const courseIds = new Set<string>();
    for (const chunk of chunks([...moduleIds])) {
        for (const m of rowsOf<{ course_id: string }>(await selectFrom('academy_modules', 'id, course_id').in('id', chunk).limit(CHUNK), 'the modules')) courseIds.add(m.course_id);
    }
    // The courses this org holds (a lesson row names no org of its own: the course's is the boundary).
    const courses: string[] = [];
    for (const chunk of chunks([...courseIds])) {
        for (const c of rowsOf<{ id: string }>(await selectFrom('academy_courses', 'id').eq('organization_id', organizationId).in('id', chunk).limit(CHUNK), 'the courses')) courses.push(c.id);
    }
    if (courses.length === 0) return [];
    const authors = new Set<number>();
    for (const chunk of chunks(courses)) {
        const found = await readAll<{ id: number; user_id: number }>('the courses\' authors',
            () => selectFrom('academy_course_instructors', 'id, user_id').in('course_id', chunk));
        for (const a of found) if (isId(a.user_id) && a.user_id !== flaggerId) authors.add(a.user_id);
    }
    if (authors.size === 0) return [];
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (!isId(clientRoleId)) {
        log.warn('wiki: the Client role could not be placed; no course author told of a flagged page', { organizationId });
        return [];
    }
    const page = oneOf<{ classification_level: number | null; wiki_page_limiting_markers: Array<{ marker_id: number }> | null }>(await selectFrom('wiki_pages',
        'classification_level, wiki_page_limiting_markers(marker_id)').eq('id', pageId).eq('organization_id', organizationId).maybeSingle(), 'the page');
    if (!page) return [];
    const level = levelOf(page.classification_level);
    const caveats = (page.wiki_page_limiting_markers ?? []).map((m) => Number(m.marker_id));
    const live: Array<{ id: number; role_id: number | null }> = [];
    for (const chunk of chunks([...authors])) {
        live.push(...rowsOf<{ id: number; role_id: number | null }>(await selectFrom('users', 'id, role_id')
            .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null).limit(CHUNK), 'the authors to tell'));
    }
    const out: number[] = [];
    for (const u of live) {
        if (!isId(u.id) || u.role_id === clientRoleId) continue;
        try {
            if (!(await userHoldsPermission(organizationId, u.id, 'academy:instruct'))) continue;
            if (!(await userHoldsPermission(organizationId, u.id, 'wiki:view'))) continue;
            const clearance = await getActorClearance(u.id, organizationId);
            if (!clearance || clearance.level < level || caveats.some((m) => !clearance.markerIds.has(m))) continue;
            out.push(u.id);
        } catch (err) {
            log.warn('wiki: a course author to tell of a flagged page could not be checked; not told', { organizationId, err });
        }
    }
    return out.sort((a, b) => a - b);
}

/**
 * Inside a won out-of-date claim (wikiMarks.ts afterWikiPageFlagged), so once a flagged spell: the fyi to the course authors
 * (readingFlaggedAudience), one row each however many of their courses require the page; generic words and the page's
 * address (`?view=wiki&page=<id>`, wikiMarks.ts wikiPageLink's shape). It owes nothing, so nothing resolves it, and nothing
 * else is written: no certificate, enrolment or course is touched (1q: the flag reaches a human who decides).
 */
export async function tellCourseAuthorsOfFlaggedPage(organizationId: string, pageId: string, flaggerId: number | null): Promise<void> {
    if (!organizationId) throw new Error('tellCourseAuthorsOfFlaggedPage: organizationId is required');
    const to = await readingFlaggedAudience(organizationId, pageId, flaggerId);
    if (to.length === 0) return;
    await notify({
        organizationId, to: { users: to }, kind: 'fyi', category: 'work', source: 'wiki_page', sourceId: pageId,
        type: WIKI_READING_FLAGGED_TYPE, title: WIKI_READING_FLAGGED_WORDS.title, body: WIKI_READING_FLAGGED_WORDS.body,
        link: `?view=wiki&page=${pageId}`,
    });
}
