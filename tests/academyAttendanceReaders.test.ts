// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member's attendance across runs, on the training record. The member and the service-file readers read every
// run's line; an instructor reads it only on the runs they hold; a Learning Manager, by default, likewise only on
// runs they hold (they can open any run's roster one run at a time, never the member's whole pattern here). Every
// other line of the record they read in full. The REAL reader against the row store.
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

const { readAcademyTranscript } = await import('../lib/db/academy/reads/transcript');
const { world, U, ORG } = await import('./fixtures/academyWorld');
const { seedReads, ID, M, ACADEMY_ALL } = await import('./fixtures/academyReadsHarness');

beforeEach(() => {
    seedReads();
});

/** Which runs' lines carry attendance for this viewer, and the mark on each. */
async function attendanceSeenBy(userId: number, permissions: string[]) {
    const record = await readAcademyTranscript(ORG, { userId, permissions }, U.student);
    expect(record, 'the reader is admitted').not.toBeNull();
    const seen: Record<string, string | null> = {};
    for (const e of record!.enrolments) if (e.attendance) seen[e.sessionId] = e.attendance.mark;
    return { seen, everywhere: record!.attendanceEverywhere, lines: record!.enrolments.length };
}

describe('attendance across runs', () => {
    it('the member reads every run\'s mark', async () => {
        const r = await attendanceSeenBy(U.student, ['academy:view']);
        expect(r.seen).toEqual({ [ID.RU]: 'late', [ID.RU2]: 'present' });
        expect(r.everywhere).toBe(true);
    });

    it('a service-file reader reads every run\'s mark (admin:user:update; an HR case-file rung)', async () => {
        expect((await attendanceSeenBy(M.serviceFile, ['admin:user:update'])).seen).toEqual({ [ID.RU]: 'late', [ID.RU2]: 'present' });
        expect((await attendanceSeenBy(M.hrOfficer, ['hr:manager'])).seen).toEqual({ [ID.RU]: 'late', [ID.RU2]: 'present' });
    });

    it('an instructor reads only the runs they hold, and every other line in full', async () => {
        const r = await attendanceSeenBy(U.instructor, ['academy:view', 'academy:instruct']);
        expect(r.seen).toEqual({ [ID.RU]: 'late' });
        expect(r.everywhere).toBe(false);
        expect(r.lines).toBe(2);
    });

    it('a Learning Manager holding no run reads no mark', async () => {
        const r = await attendanceSeenBy(U.manager, [...ACADEMY_ALL]);
        expect(r.seen).toEqual({});
        expect(r.everywhere).toBe(false);
        expect(r.lines).toBe(2);
    });

    it('a Learning Manager reads the marks of the runs they hold, as an instructor', async () => {
        world.store.tables.academy_session_instructors.push({ id: 105, session_id: ID.RU2, user_id: U.manager2 });
        const r = await attendanceSeenBy(U.manager2, [...ACADEMY_ALL]);
        expect(r.seen).toEqual({ [ID.RU2]: 'present' });
    });

    it('a Learning Manager who also edits members reads every mark (the service-file reader\'s right, not the manager\'s)', async () => {
        const r = await attendanceSeenBy(U.manager, [...ACADEMY_ALL, 'admin:user:update']);
        expect(r.seen).toEqual({ [ID.RU]: 'late', [ID.RU2]: 'present' });
    });
});
