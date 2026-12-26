// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// This org's course, and published or theirs to staff (a Learning Manager, or one of its instructors holding
// academy:instruct). It must answer exactly as the course record does (readAcademyCourse, the ONE 404 otherwise), so a triager
// is shown a course page's picture only when their own page of it would open. The REAL readers against the row store.
// =============================================================================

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

const { courseReadableBy } = await import('../lib/db/academy/reads/courseGate');
const { readAcademyCourse } = await import('../lib/db/academy/reads/course');
const { world, U, ORG } = await import('./fixtures/academyWorld');
const { seedReads, ID, M, ACADEMY_ALL } = await import('./fixtures/academyReadsHarness');

const viewer = (userId: number, permissions: string[]) => ({ userId, permissions });
const VIEW = ['academy:view'];
const INSTRUCT = ['academy:view', 'academy:instruct'];

beforeEach(() => {
    seedReads();
    // The draft's own instructor (a course instructor holding academy:instruct is its staff).
    (world.store.tables.academy_course_instructors as Array<Record<string, unknown>>).push({ id: 'ci-cd', course_id: ID.CD, user_id: M.otherInstructor });
});

describe("courseReadableBy: the course read's own gate", () => {
    it('a published course to any reader; a draft only to its instructors (academy:instruct) and a Learning Manager', async () => {
        expect(await courseReadableBy(ORG, viewer(M.plain, VIEW), ID.CU)).toBe(true);
        expect(await courseReadableBy(ORG, viewer(M.plain, VIEW), ID.CD)).toBe(false);
        expect(await courseReadableBy(ORG, viewer(U.instructor, INSTRUCT), ID.CD)).toBe(false);
        expect(await courseReadableBy(ORG, viewer(M.otherInstructor, INSTRUCT), ID.CD)).toBe(true);
        expect(await courseReadableBy(ORG, viewer(M.otherInstructor, VIEW), ID.CD)).toBe(false);
        expect(await courseReadableBy(ORG, viewer(U.manager, [...ACADEMY_ALL]), ID.CD)).toBe(true);
    });
    it("another org's course and a made-up id: nobody, a Learning Manager included", async () => {
        expect(await courseReadableBy(ORG, viewer(U.manager, [...ACADEMY_ALL]), ID.CF)).toBe(false);
        expect(await courseReadableBy(ORG, viewer(U.manager, [...ACADEMY_ALL]), '12345678-1234-4234-8234-123456789012')).toBe(false);
        expect(await courseReadableBy(ORG, viewer(U.manager, [...ACADEMY_ALL]), 'not-an-id')).toBe(false);
    });
    it('answers as the course record opens, for every reader and course', async () => {
        const readers = [viewer(M.plain, VIEW), viewer(U.instructor, INSTRUCT), viewer(M.otherInstructor, INSTRUCT), viewer(U.manager, [...ACADEMY_ALL])];
        for (const who of readers) {
            for (const id of [ID.CU, ID.CD, ID.CF]) {
                const page = (await readAcademyCourse(ORG, who, id)) !== null;
                expect(await courseReadableBy(ORG, who, id), `${who.userId} ${id}`).toBe(page);
            }
        }
    });
    it('a failed read throws, never a guessed answer; without an org it refuses', async () => {
        world.store.fail = (c) => (c.table === 'academy_courses' ? { code: 'XX000', message: 'down' } : null);
        await expect(courseReadableBy(ORG, viewer(M.plain, VIEW), ID.CU)).rejects.toThrow();
        // The instructor leg too: a draft's instructor whose seat cannot be read is a failure, never "not staff".
        world.store.fail = (c) => (c.table === 'academy_course_instructors' ? { code: 'XX000', message: 'down' } : null);
        await expect(courseReadableBy(ORG, viewer(M.otherInstructor, INSTRUCT), ID.CD)).rejects.toThrow();
        world.store.fail = () => null;
        await expect(courseReadableBy('', viewer(M.plain, VIEW), ID.CU)).rejects.toThrow(/organizationId|required/);
    });
});
