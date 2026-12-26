// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The lesson form's read, `academy_lesson?id=`, through the REAL read router and the REAL reader over the row store. It
// replaces v15's academy:get_course (which handed every course's lesson bodies to any academy:instruct holder) for the
// lesson form on Build.
//   - only a viewer who may edit the lesson's course reads it (assertCanEditCourse: one of the course's instructors, or
//     a Learning Manager), its body projected for THAT reader beside its video link.
//   - an instructor of another course, a lesson of another org's course and a missing lesson are the ONE 404, the body
//     never read; a learner (academy:view alone) is refused by the map's academy:instruct before any Academy row is read;
//     a Client, whatever they hold, is the ONE 404 before any Academy row is read; the Academy off is the switch's 403;
//   - the player's lessons read the same columns the same way (LESSON_BODY_SELECT, lessonBodiesFor).
// =============================================================================

const pj = vi.hoisted(() => ({ readers: [] as unknown[] }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', async () => (await import('./fixtures/academyReadsHarness')).dbMock());
vi.mock('../lib/context', async () => (await import('./fixtures/academyReadsHarness')).contextMock());
vi.mock('../lib/auth', async (importOriginal) => (await import('./fixtures/academyReadsHarness')).authMock(await importOriginal<object>()));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/wikiReading', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/wikiReading')>()),
    // The projection marks whom it was made for (the projection itself is wikiLessonLinks.test.ts's).
    projectLessonContents: async (_org: string, reader: { id?: number } | null, rows: ReadonlyArray<{ id: number; content: string | null }>) => {
        pj.readers.push(reader?.id ?? null);
        return new Map(rows.map((r) => [r.id, r.content === null ? null : `for ${reader?.id ?? 'nobody'}: ${r.content}`]));
    },
    requiredReadingMinutes: async () => new Map<number, number>(),
}));

const query = (await import('../api/query')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const { ACADEMY_GONE_WORDS } = await import('../lib/academyReads');
const { LESSON_BODY_SELECT } = await import('../lib/db/academy/reads/lesson');
const { world, U } = await import('./fixtures/academyWorld');
const { seedReads, readAs, academyReads, harness, ID, M, ACADEMY_ALL } = await import('./fixtures/academyReadsHarness');

const as = (id: number, permissions: string[]) => ({ id, permissions });
const INSTRUCT = ['academy:view', 'academy:instruct'];
const ONE_404 = { status: 404, body: { message: ACADEMY_GONE_WORDS } };
const answer = (r: { statusCode: number; body: unknown }) => ({ status: r.statusCode, body: r.body });
const BODY = '<p>Check the airway first.</p>';
/** Whether any read asked for a lesson's body. */
const bodyRead = () => world.store.calls.some((c) => c.table === 'academy_lessons' && (c.columns ?? '').includes('content'));

beforeEach(() => {
    seedReads();
    pj.readers = [];
    const t = world.store.tables;
    t.academy_course_instructors.push({ id: 'ci-cu', course_id: ID.CU, user_id: U.instructor });
    t.academy_modules.push({ id: 71, course_id: ID.CU, title: 'Triage', sort_order: 1 }, { id: 79, course_id: ID.CF, title: 'Theirs', sort_order: 1 });
    t.academy_lessons.push(
        { id: 711, module_id: 71, title: 'Reading the scene', sort_order: 1, estimated_minutes: 8, content: BODY, video_url: 'https://youtu.be/abc' },
        { id: 791, module_id: 79, title: 'Their lesson', sort_order: 1, estimated_minutes: 5, content: '<p>Theirs</p>', video_url: null },
    );
    world.store.calls.length = 0;
});

describe('academy_lesson: the lesson body, to its course\'s editors alone', () => {
    it('an instructor of the course reads the body projected for them, and its video', async () => {
        const res = await readAs(query, as(U.instructor, INSTRUCT), { subset: 'academy_lesson', id: '711' });
        expect(answer(res)).toEqual({ status: 200, body: { academyLesson: { lessonId: 711, content: `for ${U.instructor}: ${BODY}`, videoUrl: 'https://youtu.be/abc' } } });
        expect(pj.readers).toEqual([U.instructor]);
    });

    it('a Learning Manager who teaches none of it reads it too (the writers\' rule)', async () => {
        const res = await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset: 'academy_lesson', id: '711' });
        expect(res.statusCode).toBe(200);
        expect((res.body.academyLesson as { content: string }).content).toBe(`for ${U.manager}: ${BODY}`);
    });

    it('an instructor of another course is the ONE 404, the body never read', async () => {
        const res = await readAs(query, as(M.otherInstructor, INSTRUCT), { subset: 'academy_lesson', id: '711' });
        expect(answer(res)).toEqual(ONE_404);
        expect(bodyRead()).toBe(false);
        expect(pj.readers).toEqual([]);
    });

    it('another org\'s lesson, and a missing one, are the same 404 to a Learning Manager', async () => {
        expect(answer(await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset: 'academy_lesson', id: '791' }))).toEqual(ONE_404);
        expect(answer(await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset: 'academy_lesson', id: '999' }))).toEqual(ONE_404);
        expect(bodyRead()).toBe(false);
    });

    it('a learner (academy:view alone), and the course\'s own instructor without academy:instruct, are refused before any Academy row is read', async () => {
        for (const who of [as(U.student, ['academy:view']), as(U.instructor, ['academy:view'])]) {
            world.store.calls.length = 0;
            const res = await readAs(query, who, { subset: 'academy_lesson', id: '711' });
            expect(answer(res)).toEqual({ status: 403, body: { message: 'Insufficient permissions' } });
            expect(academyReads()).toEqual([]);
        }
    });

    it('a Client holding every academy permission is the ONE 404 before any Academy row is read', async () => {
        const res = await readAs(query, as(U.client, [...ACADEMY_ALL]), { subset: 'academy_lesson', id: '711' });
        expect(answer(res)).toEqual(ONE_404);
        expect(academyReads()).toEqual([]);
    });

    it('the Academy off is the switch\'s 403, nothing read; an id that is not a lesson id is a 400 before a read', async () => {
        harness.academyOn = false;
        expect((await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset: 'academy_lesson', id: '711' })).statusCode).toBe(403);
        expect(academyReads()).toEqual([]);
        harness.academyOn = true;
        for (const id of ['abc', '0', '-3', '7.5', ID.CU]) {
            const res = await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset: 'academy_lesson', id });
            expect(answer(res), id).toEqual({ status: 400, body: { message: 'Invalid id parameter' } });
        }
        expect(academyReads()).toEqual([]);
    });

    it('the player\'s lessons read the same columns (one const), so the two never drift', async () => {
        await readAs(query, as(U.instructor, INSTRUCT), { subset: 'academy_lesson', id: '711' });
        const bodyCols = world.store.calls.filter((c) => c.table === 'academy_lessons' && (c.columns ?? '').includes('content')).map((c) => c.columns);
        expect(bodyCols.length).toBeGreaterThan(0);
        expect(new Set(bodyCols)).toEqual(new Set([LESSON_BODY_SELECT]));
        world.store.calls.length = 0;
        await readAs(query, as(U.student, ['academy:view']), { subset: 'academy_enrolment', id: ID.EU });
        const playerCols = world.store.calls.filter((c) => c.table === 'academy_lessons' && (c.columns ?? '').includes('content')).map((c) => c.columns);
        expect(playerCols.length).toBeGreaterThan(0);
        expect(new Set(playerCols)).toEqual(new Set([LESSON_BODY_SELECT]));
    });
});
