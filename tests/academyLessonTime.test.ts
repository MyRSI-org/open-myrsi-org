// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { courseDuration } from '../lib/academy';
import type { WikiViewerCtx } from '../lib/db/wikiGate';

// =============================================================================
// Required reading counts toward the LESSON's time, not the course total alone. The REAL course and enrolment readers
// against the row store, each lesson carrying its required minutes for THIS reader beside the author's, so the course
// page's module lines and the player's header and rail add up to the course's "Time to get through". requiredReadingMinutes
// itself (the pages a reader may read, each once a lesson) is pinned in wikiLessonLinks.test.ts; here it answers per
// reader, and the reader it is asked for is the viewer's own.
// =============================================================================

const rr = vi.hoisted(() => ({ readers: [] as unknown[] }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/wikiReading', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/wikiReading')>()),
    // The bodies as sent (projection is wikiLessonLinks.test.ts's).
    projectLessonContents: async (_org: string, _reader: unknown, rows: ReadonlyArray<{ id: number; content: string | null }>) => new Map(rows.map((r) => [r.id, r.content])),
    requiredReadingMinutes: async (_org: string, reader: unknown, ids: readonly number[]) => {
        rr.readers.push(reader);
        const out = new Map<number, number>();
        if (reader) for (const id of ids) { if (id === 711) out.set(id, 4); if (id === 712) out.set(id, 6); }
        return out;
    },
}));

const reads = await import('../lib/db/academy/reads/index');
const { world, U, ORG } = await import('./fixtures/academyWorld');
const { seedReads, ID, M } = await import('./fixtures/academyReadsHarness');

const READER = { userId: 0, organizationId: ORG } as unknown as WikiViewerCtx;
const viewer = (userId: number, reader: WikiViewerCtx | null) => ({ userId, permissions: ['academy:view'], reader });
const timed = (lessons: ReadonlyArray<{ id: number; minutes: number | null; requiredMinutes: number | null }>) => lessons.map((l) => [l.id, l.minutes, l.requiredMinutes]);

beforeEach(() => {
    seedReads();
    rr.readers = [];
    const t = world.store.tables;
    t.academy_modules.push({ id: 71, course_id: ID.CU, title: 'Triage', sort_order: 1 });
    t.academy_lessons.push(
        { id: 711, module_id: 71, title: 'Reading the scene', sort_order: 1, estimated_minutes: 8, content: null, video_url: null },
        { id: 712, module_id: 71, title: 'Sorting four casualties', sort_order: 2, estimated_minutes: null, content: null, video_url: null },
        { id: 713, module_id: 71, title: 'When to stop', sort_order: 3, estimated_minutes: 15, content: null, video_url: null },
    );
});

describe("a lesson's required reading counts toward the lesson's time (1q)", () => {
    it("the course record: each outline lesson carries its reading for this reader, and the lessons add up to the course's time", async () => {
        const course = (await reads.readAcademyCourse(ORG, viewer(M.plain, READER), ID.CU))!;
        const lessons = course.outline.find((m) => m.id === 71)!.lessons;
        expect(timed(lessons)).toEqual([[711, 8, 4], [712, null, 6], [713, 15, null]]);
        expect(rr.readers).toEqual([READER]);
        // One screen's numbers agree: the outline's lessons, summed the one way, are the course's "Time to get through".
        const all = course.outline.flatMap((m) => m.lessons).map((l) => ({ estimatedMinutes: l.minutes, requiredMinutes: l.requiredMinutes }));
        expect(courseDuration('cohort', all)).toEqual(course.duration);
        expect(course.duration).toEqual({ kind: 'partial', minutes: 33, untimed: 1 });
    });

    it('the course record without a reader: no lesson carries reading (null, never a guessed 0)', async () => {
        const course = (await reads.readAcademyCourse(ORG, viewer(M.plain, null), ID.CU))!;
        expect(timed(course.outline.find((m) => m.id === 71)!.lessons)).toEqual([[711, 8, null], [712, null, null], [713, 15, null]]);
    });

    it("the enrolment record: the player's lessons carry the same reading, for the viewer's own reader", async () => {
        const e = (await reads.readAcademyEnrolment(ORG, viewer(U.student, READER), ID.EU))!;
        expect(timed(e.lessons)).toEqual([[711, 8, 4], [712, null, 6], [713, 15, null]]);
        expect(rr.readers).toEqual([READER]);
        const none = (await reads.readAcademyEnrolment(ORG, viewer(U.student, null), ID.EU))!;
        expect(timed(none.lessons)).toEqual([[711, 8, null], [712, null, null], [713, 15, null]]);
    });
});
