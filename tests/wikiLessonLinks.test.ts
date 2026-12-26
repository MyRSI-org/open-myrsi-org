import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A lesson is a Wiki link source. Pinned over the fake world.
//   - the save path: the `lesson` profile and planWikiLinks as the writer, the rows written with writeLinksFrom; a reading
//     card's row is `required`, an inline link's is not; a card the writer may not see saves as red words (no oracle);
//   - the round trip: a withheld card comes back by its nid and stays required; its nid sent as an inline link is dropped;
//   - the deletes: a lesson's clears its rows, a module's and a course's leave no row of their lessons;
//   - the read side: every body a reader is sent is projected (a withheld card is `{ kind, nid }`, no title or id); a live
//     card reads its page live (title, template, doctrine status, minutes, the flagged dot); the required minutes count
//     only pages the reader may read, and courseDuration adds them.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, PLANTED, MARK, COURSE } from './fixtures/wikiWorldSeed';
import { createLesson, updateLesson, deleteLesson, deleteModule, deleteCourse, getCourseDetail } from '../lib/db/academy';
import { projectLessonContents, requiredReadingMinutes } from '../lib/db/wikiReading';
import { courseDuration } from '../lib/academy';
import { WIKI_READING_NODE, WIKI_LINK_NODE } from '../lib/wiki/linkNode';

const MODULE = 401;
const MODULE_2 = 402;
let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, {}));
    Object.assign(h.world.tables.academy_courses.find((c) => c.id === COURSE.draft)!, { delivery: 'cohort', access: 'open', certification_id: null, created_by: U.high });
    h.world.tables.academy_course_instructors = [{ id: 1, course_id: COURSE.draft, user_id: U.high, assigned_by: U.high, created_at: '2026-01-01T00:00:00Z' }];
    h.world.tables.academy_modules = [
        { id: MODULE, course_id: COURSE.draft, title: 'One', description: null, sort_order: 10, created_at: '2026-01-01T00:00:00Z' },
        { id: MODULE_2, course_id: COURSE.draft, title: 'Two', description: null, sort_order: 20, created_at: '2026-01-01T00:00:00Z' },
    ];
    h.world.tables.academy_lessons = [];
});

const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
const LOW = () => viewer(org, { id: U.high, clearanceLevel: { level: 1 } });
const t = (text: string) => ({ type: 'text', text });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const card = (attrs: Record<string, unknown>) => ({ type: WIKI_READING_NODE, attrs: { kind: 'page', ...attrs } });
const inline = (attrs: Record<string, unknown>) => ({ type: WIKI_LINK_NODE, attrs: { kind: 'page', ...attrs } });
const body = (...blocks: unknown[]) => JSON.stringify({ type: 'doc', content: blocks });

const lessons = () => h.world.tables.academy_lessons;
const rowsOf = (lessonId: unknown) => (h.world.tables.wiki_page_links as Row[]).filter((l) => l.from_kind === 'lesson' && l.from_id === String(lessonId));
const nodes = (content: unknown) => {
    const out: Array<{ type: string; attrs: Record<string, unknown> }> = [];
    const visit = (n: unknown) => {
        if (!n || typeof n !== 'object') return;
        const o = n as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
        if ((o.type === WIKI_READING_NODE || o.type === WIKI_LINK_NODE) && o.attrs) out.push({ type: o.type, attrs: o.attrs });
        for (const c of o.content ?? []) visit(c);
    };
    visit(typeof content === 'string' ? JSON.parse(content) : content);
    return out;
};
const add = async (content: string, who = HIGH(), moduleId = MODULE) => {
    await createLesson(org, moduleId, U.high, false, { title: `Lesson ${lessons().length + 1}`, content, sortOrder: 10 + lessons().length }, who);
    return lessons()[lessons().length - 1];
};

describe('the save path: the lesson profile, its rows, the card required', () => {
    it("a reading card's row is required, an inline link's is not; the stored card keeps only { kind, id, nid }", async () => {
        const lesson = await add(body(para(t('Read this')), card({ id: P.open, label: 'Open page', title: 'x' }), para(inline({ id: P.l3, label: 'Doctrine' }))));
        const stored = nodes(lesson.content);
        expect(stored.map((n) => n.type)).toEqual([WIKI_READING_NODE, WIKI_LINK_NODE]);
        expect(stored[0].attrs).toEqual({ kind: 'page', id: P.open, nid: expect.any(String) });
        const rows = rowsOf(lesson.id);
        expect(rows.map((r) => [r.to_id, r.required])).toEqual([[P.open, true], [P.l3, false]]);
        expect(rows.every((r) => r.organization_id === org && r.from_page_id === null)).toBe(true);
    });

    it('a card the writer may not see saves as their words, a red row still required; foreign and missing the same', async () => {
        const lesson = await add(body(card({ id: P.l3, label: 'Words' }), card({ id: P.foreign, label: 'Words' }), card({ id: P.missing, label: 'Words' })), LOW());
        expect(nodes(lesson.content).map((n) => n.attrs)).toEqual([
            { kind: 'page', nid: expect.any(String), label: 'Words' }, { kind: 'page', nid: expect.any(String), label: 'Words' }, { kind: 'page', nid: expect.any(String), label: 'Words' },
        ]);
        expect(rowsOf(lesson.id).map((r) => [r.to_id, r.label, r.required])).toEqual([[null, 'Words', true], [null, 'Words', true], [null, 'Words', true]]);
    });

    it('the round trip: a withheld card comes back by its nid, still required; its nid sent as an inline link is dropped', async () => {
        const lesson = await add(body(card({ id: P.l3 }), card({ id: P.open })));
        const [l3, open] = nodes(lesson.content);
        await updateLesson(org, lesson.id as number, U.high, false, { content: body(card({ nid: l3.attrs.nid }), para(inline({ nid: open.attrs.nid }))) }, LOW());
        expect(nodes(lessons()[0].content).map((n) => [n.type, n.attrs.id])).toEqual([[WIKI_READING_NODE, P.l3]]);
        expect(rowsOf(lesson.id).map((r) => [r.nid, r.to_id, r.required])).toEqual([[l3.attrs.nid, P.l3, true]]);
    });

    it('a body saved with no content leaves no rows', async () => {
        const lesson = await add(body(card({ id: P.open })));
        await updateLesson(org, lesson.id as number, U.high, false, { content: null }, HIGH());
        expect(rowsOf(lesson.id)).toEqual([]);
    });
});

describe('the deletes leave no row', () => {
    it("a lesson's delete clears its rows and no other lesson's", async () => {
        const a = await add(body(card({ id: P.open })));
        const b = await add(body(card({ id: P.open })));
        await deleteLesson(org, a.id as number, U.high, false);
        expect(rowsOf(a.id)).toEqual([]);
        expect(rowsOf(b.id)).toHaveLength(1);
    });

    it("a module's delete clears its lessons' rows; a course's leaves none of its lessons'", async () => {
        const a = await add(body(card({ id: P.open })));
        const b = await add(body(card({ id: P.open })), HIGH(), MODULE_2);
        await deleteModule(org, MODULE, U.high, false);
        expect(rowsOf(a.id)).toEqual([]);
        expect(rowsOf(b.id)).toHaveLength(1);
        await deleteCourse(org, COURSE.draft, U.high, false);
        expect(rowsOf(b.id)).toEqual([]);
        expect((h.world.tables.wiki_page_links as Row[]).filter((l) => l.from_kind === 'lesson')).toEqual([]);
    });
});

describe('the read side: projected for the reader, a card read live', () => {
    it('a live card carries its page read live (title, template, status, minutes, the flagged dot), never an owner', async () => {
        Object.assign(h.world.tables.wiki_pages.find((p) => p.id === P.open)!, { doctrine_status: 'current', reading_minutes: 7, stale_count: 2 });
        const lesson = await add(body(card({ id: P.open })));
        const out = await projectLessonContents(org, HIGH(), [{ id: lesson.id as number, content: lesson.content as string }]);
        expect(nodes(out.get(lesson.id as number))[0].attrs).toEqual({
            kind: 'page', id: P.open, nid: expect.any(String), title: 'Open page', meta: 'doctrine',
            template: 'doctrine', status: 'current', minutes: 7, flagged: true,
        });
    });

    it('a card the reader may not read is the uniform withheld shape: no title, no id; no reader, every card withheld', async () => {
        const lesson = await add(body(card({ id: P.l3 }), card({ id: P.alpha })));
        const low = await projectLessonContents(org, LOW(), [{ id: lesson.id as number, content: lesson.content as string }]);
        const text = String(low.get(lesson.id as number));
        expect(nodes(text).map((n) => Object.keys(n.attrs).sort())).toEqual([['kind', 'nid'], ['kind', 'nid']]);
        for (const planted of [PLANTED.l3Title, PLANTED.alphaTitle, P.l3, P.alpha]) expect(text).not.toContain(planted);
        const none = await projectLessonContents(org, null, [{ id: lesson.id as number, content: lesson.content as string }]);
        expect(nodes(none.get(lesson.id as number)).every((n) => n.attrs.id === undefined)).toBe(true);
    });

    it("the build's and v15's course read (getCourseDetail) sends each body projected for its reader", async () => {
        await add(body(card({ id: P.l3 })));
        const course = await getCourseDetail(org, COURSE.draft, undefined, LOW());
        const text = JSON.stringify(course.modules);
        expect(text).not.toContain(P.l3);
        expect(text).not.toContain(PLANTED.l3Title);
        expect(JSON.stringify((await getCourseDetail(org, COURSE.draft, undefined, HIGH())).modules)).toContain(PLANTED.l3Title);
    });

    it('the required minutes count only the cards a reader may read, each page once a lesson; an inline link adds none', async () => {
        Object.assign(h.world.tables.wiki_pages.find((p) => p.id === P.open)!, { reading_minutes: 7 });
        Object.assign(h.world.tables.wiki_pages.find((p) => p.id === P.l3)!, { word_count: 900 });
        const lesson = await add(body(card({ id: P.open }), card({ id: P.l3 }), card({ id: P.open }), para(inline({ id: P.open }))));
        expect(await requiredReadingMinutes(org, HIGH(), [lesson.id as number])).toEqual(new Map([[lesson.id, 12]]));
        expect(await requiredReadingMinutes(org, LOW(), [lesson.id as number])).toEqual(new Map([[lesson.id, 7]]));
        expect(await requiredReadingMinutes(org, null, [lesson.id as number])).toEqual(new Map());
        // A reader cleared for both who holds no wiki:view reads neither card, so none counts (the kind's own gate).
        const noView = viewer(org, { id: U.high, clearanceLevel: { level: 3 }, permissions: ['academy:view'] });
        expect(await requiredReadingMinutes(org, noView, [lesson.id as number])).toEqual(new Map());
    });

    it("courseDuration adds each lesson's required minutes; an untimed lesson with reading makes the sum a floor", () => {
        expect(courseDuration('cohort', [{ estimatedMinutes: 10, requiredMinutes: 12 }, { estimatedMinutes: 5 }])).toEqual({ kind: 'summed', minutes: 27 });
        expect(courseDuration('cohort', [{ estimatedMinutes: null, requiredMinutes: 4 }])).toEqual({ kind: 'partial', minutes: 4, untimed: 1 });
        expect(courseDuration('cohort', [{ estimatedMinutes: null, requiredMinutes: 0 }])).toEqual({ kind: 'unknown', untimed: 1 });
    });
});
