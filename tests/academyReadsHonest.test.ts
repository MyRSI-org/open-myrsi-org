// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { holdersCsv, lackingCsv, currencyCsv, dueCsv, workingCsv } from '../lib/academyCsv';
import type { AcademyResume } from '../lib/academyReads';

// =============================================================================
// The Academy's reads are honest. The REAL readers against the row store.
//   - A band that could not be read is `unavailable`, never 0, [] or a confident empty, and the bands beside it still read.
//   - A count is exact: read past PostgREST's row cut by pages against a head count, or absent.
//   - A meta is listMetaOf's four keys on the SAME query as the rows, and only where the filter runs in SQL.
//   - A function's answer that is not a count is not drawn as one.
//   - Each Records band's CSV goes through the shared writer that defuses formulas, with no per-member rate column.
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

const reads = await import('../lib/db/academy/reads/index');
const { readAcademyRecords } = await import('../lib/db/academy/reads/records');
const { world, U, ORG } = await import('./fixtures/academyWorld');
const { seedReads, ID, M, ACADEMY_ALL } = await import('./fixtures/academyReadsHarness');

const boom = { code: 'XX000', message: 'the database is down' };
const viewer = (userId: number, permissions: string[]) => ({ userId, permissions });

beforeEach(() => {
    seedReads();
});

describe('a band that could not be read says so, and only that band', () => {
    it('Learning: a failed count is unavailable, never 0; the other bands read', async () => {
        world.store.fail = (c) => (c.table === 'academy_enrollments' && c.head && c.preds.some((p) => p.col === 'status' && p.val === 'completed') ? boom : null);
        const l = await reads.readAcademyLearning(ORG, U.student);
        expect(l.counts).toEqual({ state: 'unavailable' });
        expect(l.resume.state).toBe('ok');
        expect(l.dates.state).toBe('ok');
        expect(l.asks.state).toBe('ok');
        expect(l.held.state).toBe('ok');
    });

    it('Learning: the counts, when read, are exact', async () => {
        world.store.tables.academy_enrollments.push(
            { id: '00000000-0000-4000-8000-0000000000d1', organization_id: ORG, session_id: ID.RU, student_id: U.student, status: 'completed' },
            { id: '00000000-0000-4000-8000-0000000000d2', organization_id: ORG, session_id: ID.RU2, student_id: U.student, status: 'withdrawn' },
        );
        expect((await reads.readAcademyLearning(ORG, U.student)).counts).toEqual({ state: 'ok', data: { finished: 1, withdrawn: 1 } });
    });

    it('Learning: the resume line names the lesson, counts both tracks and names who teaches the run', async () => {
        const t = world.store.tables;
        t.academy_modules.push({ id: 71, course_id: ID.CU, title: 'Triage', sort_order: 1 });
        t.academy_lessons.push(
            { id: 711, module_id: 71, title: 'Reading a scene', sort_order: 1, estimated_minutes: 20 },
            { id: 712, module_id: 71, title: 'Stabilising a breach', sort_order: 2, estimated_minutes: 12 },
        );
        t.academy_lesson_progress = [{ id: 1, enrollment_id: ID.EU2, lesson_id: 711, completed_at: '2026-09-06T00:00:00.000Z' }];
        t.academy_outcomes.push(
            { id: 81, course_id: ID.CU, title: 'Splint a limb', required: true, sort_order: 1 },
            { id: 82, course_id: ID.CU, title: 'Seal a breach', required: true, sort_order: 2 },
        );
        t.academy_outcome_results.push({ id: 1, enrollment_id: ID.EU2, outcome_id: 81, verdict: 'not_yet_competent', assessed_by: M.otherInstructor, assessed_at: '2026-09-10T12:00:00.000Z', note: 'Again' });
        const l = await reads.readAcademyLearning(ORG, U.student);
        expect(l.resume.state).toBe('ok');
        const r = (l.resume as { state: 'ok'; data: AcademyResume }).data;
        // The most recent active enrolment (run two), its first unticked lesson by name and length.
        expect([r.enrollmentId, r.lesson, r.lessonsDone, r.lessonsTotal]).toEqual([ID.EU2, { id: 712, title: 'Stabilising a breach', minutes: 12 }, 1, 2]);
        // Judged counts a verdict of either word, never the lessons ticked.
        expect(r.judged).toEqual({ done: 1, total: 2 });
        expect(r.instructors).toEqual({ people: [{ id: M.otherInstructor, name: `Member ${M.otherInstructor}`, avatarUrl: null }], more: false });
    });

    it('Learning: a run with no instructor of its own names the course\'s; a failed instructor read is the band unavailable, never nobody', async () => {
        const t = world.store.tables;
        t.academy_session_instructors = t.academy_session_instructors.filter((r) => r.session_id !== ID.RU2);
        t.academy_course_instructors.push({ id: 'ci-1', course_id: ID.CU, user_id: U.instructor });
        const r = ((await reads.readAcademyLearning(ORG, U.student)).resume as { state: 'ok'; data: AcademyResume }).data;
        expect(r.instructors.people.map((p) => p.id)).toEqual([U.instructor]);
        expect(r.judged).toEqual({ done: 0, total: 0 });
        world.store.fail = (c) => (c.table === 'academy_course_instructors' ? boom : null);
        const l = await reads.readAcademyLearning(ORG, U.student);
        expect(l.resume).toEqual({ state: 'unavailable' });
        expect(l.dates.state).toBe('ok');
    });

    it('Instruction: when the runs you hold cannot be read, every band is unavailable, never "nothing owed"', async () => {
        world.store.fail = (c) => (c.table === 'academy_session_instructors' ? boom : null);
        const i = await reads.readAcademyInstruction(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']));
        expect(i).toEqual({ asks: { state: 'unavailable' }, verdicts: { state: 'unavailable' }, confirmations: { state: 'unavailable' }, returned: { state: 'unavailable' } });
    });

    it('Instruction: a finished run with a learner short of a verdict names them (no meta: the filter is not SQL)', async () => {
        world.store.tables.academy_outcomes.push({ id: 41, course_id: ID.CU, title: 'Splint a limb', required: true, sort_order: 10 });
        const i = await reads.readAcademyInstruction(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']));
        expect(i.verdicts.state).toBe('ok');
        const owed = (i.verdicts as { state: 'ok'; data: Array<{ sessionId: string; blocked: Array<{ id: number }> }> }).data;
        expect(owed.map((o) => [o.sessionId, o.blocked.map((p) => p.id)])).toEqual([[ID.RU, [U.student]]]);
        expect(Object.keys(i)).not.toContain('meta');
    });

    it('Instruction: an ask carries what the learner said, or null when they said nothing', async () => {
        const row = { organization_id: ORG, session_id: ID.RU, status: 'pending' };
        world.store.tables.academy_enrollment_requests.push(
            { ...row, id: 'ask-1', student_id: U.student, message: 'I hold the old certificate', created_at: '2026-09-01T00:00:00.000Z' },
            { ...row, id: 'ask-2', student_id: U.student2, message: null, created_at: '2026-09-02T00:00:00.000Z' },
        );
        const { asks } = await reads.readAcademyInstruction(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']));
        const lines = (asks as { state: 'ok'; data: Array<{ requestId: string; message: string | null }> }).data;
        expect(lines.filter((l) => l.requestId.startsWith('ask-')).map((l) => [l.requestId, l.message])).toEqual([['ask-1', 'I hold the old certificate'], ['ask-2', null]]);
    });

    it('Sign-off: "You are one of N" is unavailable when the managers cannot be counted; the queue still reads', async () => {
        world.holdersFail = true;
        const s = await reads.readAcademySignoff(ORG, viewer(U.manager, [...ACADEMY_ALL]));
        expect(s.managers).toEqual({ state: 'unavailable' });
        expect(s.recommended.state).toBe('ok');
        expect(s.notAwarded.state).toBe('ok');
    });

    it('Records: a function that fails is its band unavailable; one that answers a non-count is unavailable too', async () => {
        world.rpcAnswers = {
            academy_cert_currency: () => ({ data: null, error: boom }),
            academy_records_working: () => ({ data: { completedLast90: null, completedPrior90: 1, finishedNotSignedOff: 0, showMarked: 0, showPresentOrLate: 0, quietCourses: 0 }, error: null }),
        };
        const r = await readAcademyRecords(ORG, { cert: null, unitId: null, lackingAfter: null, due: null, dueAfter: null });
        expect(r?.currency).toEqual({ state: 'unavailable' });
        expect(r?.working).toEqual({ state: 'unavailable' });
        expect(r?.holders.state).toBe('ok');
    });
});

describe('counts are exact past the server\'s row cut', () => {
    it('a run\'s counts read every learner, however short the server cuts a page', async () => {
        const t = world.store.tables;
        for (let i = 0; i < 5; i++) {
            t.users.push({ id: 600 + i, organization_id: ORG, role_id: 7, name: `Learner ${i}`, deleted_at: null });
            t.academy_enrollments.push({
                id: `00000000-0000-4000-8000-00000000f00${i}`, organization_id: ORG, session_id: ID.RU, student_id: 600 + i,
                status: 'in_progress', enrolled_at: `2026-08-2${i}T00:00:00.000Z`, rsvp: i < 2 ? 'yes' : null, attendance: i === 0 ? 'absent' : 'present',
            });
        }
        world.store.maxRows = 2;
        const run = await reads.readAcademyRun(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']), ID.RU, { after: null });
        // The learner 55 (late, answered yes) and the five.
        expect(run?.counts).toMatchObject({ taken: 6, confirmed: 3, silent: 3, present: 4, late: 1, absent: 1 });
    });

    it('a run list\'s places taken are exact past the cut', async () => {
        const t = world.store.tables;
        for (let i = 0; i < 4; i++) {
            t.academy_enrollments.push({ id: `00000000-0000-4000-8000-00000000e10${i}`, organization_id: ORG, session_id: ID.RU, student_id: 700 + i, status: 'enrolled' });
        }
        world.store.maxRows = 2;
        const page = await reads.readAcademyRuns(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']), { tab: 'finished', courseId: null, limit: 50, after: null });
        expect(page.rows.find((r) => r.id === ID.RU)?.taken).toBe(5);
    });
});

describe('metas are listMetaOf\'s, on the rows they describe', () => {
    it('the runs list: four keys, the page\'s own cap and count', async () => {
        const page = await reads.readAcademyRuns(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']), { tab: 'finished', courseId: null, limit: 1, after: null });
        expect(page.meta).toEqual({ cap: 1, returned: 1, saturated: true, oldestIncludedAt: null });
        expect(page.rows.map((r) => r.id)).toEqual([ID.RU2]);
        const next = await reads.readAcademyRuns(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']), { tab: 'finished', courseId: null, limit: 1, after: JSON.parse(Buffer.from(page.next!, 'base64url').toString()) });
        expect(next.rows.map((r) => r.id)).toEqual([ID.RU]);
        expect(next.meta).toEqual({ cap: 1, returned: 1, saturated: true, oldestIncludedAt: null });
    });

    it('the courses list: its partition counts are exact and agree with its rows', async () => {
        const page = await reads.readAcademyCourses(ORG, viewer(U.manager, [...ACADEMY_ALL]), { limit: 50, stage: null, access: null, q: null, sort: 'title', after: null });
        expect(page.counts).toEqual({ draft: 1, review: 0, published: 1, running: 0, archived: 0 });
        expect(page.meta).toEqual({ cap: 50, returned: 2, saturated: false, oldestIncludedAt: null });
        world.store.tables.academy_sessions.push({ id: '00000000-0000-4000-8000-000000000054', organization_id: ORG, course_id: ID.CU, title: 'Run four', status: 'scheduled', is_implicit: false, starts_at: '2099-03-01T00:00:00.000Z' });
        world.store.tables.academy_enrollments.push({ id: '00000000-0000-4000-8000-0000000000d9', organization_id: ORG, session_id: '00000000-0000-4000-8000-000000000054', student_id: M.plain, status: 'enrolled' });
        const running = await reads.readAcademyCourses(ORG, viewer(U.manager, [...ACADEMY_ALL]), { limit: 50, stage: 'running', access: null, q: null, sort: 'title', after: null });
        expect(running.counts).toEqual({ draft: 1, review: 0, published: 0, running: 1, archived: 0 });
        expect(running.rows.map((r) => [r.id, r.stage])).toEqual([[ID.CU, 'running']]);
        const published = await reads.readAcademyCourses(ORG, viewer(U.manager, [...ACADEMY_ALL]), { limit: 50, stage: 'published', access: null, q: null, sort: 'title', after: null });
        expect(published.rows).toEqual([]);
    });

    it('what the learner was told: newest first, at most 50, and its meta says when there may be more', async () => {
        const notice = (i: number, sourceId: string, more: Record<string, unknown> = {}) => ({
            id: 7000 + i, organization_id: ORG, user_id: U.student, type: 'academy_nudge', title: `Notice ${i}`, source: 'academy', source_id: sourceId,
            created_at: `2026-09-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`, ...more,
        });
        const t = world.store.tables;
        t.notifications.push(notice(0, ID.EU), notice(1, ID.RU), notice(2, ID.EU2), notice(3, ID.EU, { user_id: M.plain }));
        const few = (await reads.readAcademyEnrolment(ORG, viewer(U.student, ['academy:view']), ID.EU))!.mine!;
        expect(few.told.map((n) => n.id)).toEqual([7001, 7000]);
        expect(few.toldMeta).toEqual({ cap: 50, returned: 2, saturated: false, oldestIncludedAt: few.told[1].at });
        for (let i = 4; i < 55; i++) t.notifications.push(notice(i, ID.EU));
        const many = (await reads.readAcademyEnrolment(ORG, viewer(U.student, ['academy:view']), ID.EU))!.mine!;
        expect(many.told).toHaveLength(50);
        expect(many.told[0].id).toBe(7054);
        expect(many.toldMeta).toEqual({ cap: 50, returned: 50, saturated: true, oldestIncludedAt: many.told[49].at });
    });

    it('a course page names its next five open intakes and how many are open in all (exact)', async () => {
        const t = world.store.tables;
        const intake = (i: number, more: Record<string, unknown> = {}) => ({
            id: `00000000-0000-4000-8000-0000000009${i}0`, organization_id: ORG, course_id: ID.CU, title: `Intake ${i}`, status: 'scheduled',
            capacity: 10, enrollment_open: true, is_implicit: false, starts_at: `2099-0${i + 1}-01T10:00:00.000Z`, ends_at: null, location: null, ...more,
        });
        for (let i = 0; i < 6; i++) t.academy_sessions.push(intake(i));
        t.academy_sessions.push(intake(6, { enrollment_open: false }), intake(7, { status: 'cancelled' }));
        const course = (await reads.readAcademyCourse(ORG, viewer(M.plain, ['academy:view']), ID.CU))!;
        expect(course.intakes.map((i) => i.title)).toEqual(['Intake 0', 'Intake 1', 'Intake 2', 'Intake 3', 'Intake 4']);
        expect(course.intakesOpen).toBe(6);
        t.academy_sessions.splice(t.academy_sessions.findIndex((s) => s.title === 'Intake 5'), 1);
        expect((await reads.readAcademyCourse(ORG, viewer(M.plain, ['academy:view']), ID.CU))!.intakesOpen).toBe(5);
        const draft = (await reads.readAcademyCourse(ORG, viewer(U.manager, [...ACADEMY_ALL]), ID.CD))!;
        expect([draft.intakes, draft.intakesOpen]).toEqual([[], 0]);
    });

    // Sweep: the record names what its requirements ask for, for a reader with academy:view alone; this org's rows only.
    it('a course page names its required certificates and specialisations from this org\'s rows, never another org\'s', async () => {
        const t = world.store.tables;
        const req = (id: string, more: Record<string, unknown>) => ({ id, organization_id: ORG, course_id: ID.CU, kind: 'certification', certification_id: null, specialisation_id: null, tenure_days: null, ...more });
        t.academy_course_requirements.push(
            req('00000000-0000-4000-8000-000000000ra1', { certification_id: 5 }),
            req('00000000-0000-4000-8000-000000000ra2', { kind: 'specialisation', specialisation_id: 6 }),
            req('00000000-0000-4000-8000-000000000ra3', { certification_id: 8 }),
            req('00000000-0000-4000-8000-000000000ra4', { kind: 'specialisation', specialisation_id: 9 }),
        );
        t.certifications.push({ id: 8, organization_id: 'org-elsewhere', name: 'Not ours' });
        t.specialization_tags.push({ id: 9, organization_id: 'org-elsewhere', name: 'Not ours' });
        const course = (await reads.readAcademyCourse(ORG, viewer(M.plain, ['academy:view']), ID.CU))!;
        expect(course.requirements.names).toEqual({ certifications: [{ id: 5, name: 'Medic' }], specialisations: [{ id: 6, name: 'Search' }] });
        expect(JSON.stringify(course)).not.toContain('Not ours');
    });

    it('a course page says where the viewer stands from their own rows alone; a failed read is that band unavailable', async () => {
        const t = world.store.tables;
        t.academy_enrollment_requests.push(
            { id: 'ask-plain', organization_id: ORG, session_id: ID.RU, student_id: M.plain, status: 'pending' },
            { id: 'ask-done', organization_id: ORG, session_id: ID.RU2, student_id: M.plain, status: 'denied' },
            { id: 'ask-them', organization_id: ORG, session_id: ID.RU2, student_id: U.student, status: 'pending' },
        );
        t.academy_course_watches.push({ id: 'w1', organization_id: ORG, course_id: ID.CU, session_id: null, user_id: M.plain });
        // The learner's newest enrolment that is not withdrawn; another member's rows say nothing about this viewer.
        const learner = (await reads.readAcademyCourse(ORG, viewer(U.student, ['academy:view']), ID.CU))!;
        expect(learner.you).toEqual({ state: 'ok', data: { enrolment: { id: ID.EU2, sessionId: ID.RU2, status: 'in_progress' }, asked: [ID.RU2], watching: false, selfPaced: null } });
        const plain = (await reads.readAcademyCourse(ORG, viewer(M.plain, ['academy:view']), ID.CU))!;
        expect(plain.you).toEqual({ state: 'ok', data: { enrolment: null, asked: [ID.RU], watching: true, selfPaced: null } });
        t.academy_enrollments.find((e) => e.id === ID.EU2)!.status = 'withdrawn';
        expect((await reads.readAcademyCourse(ORG, viewer(U.student, ['academy:view']), ID.CU))!.you)
            .toMatchObject({ state: 'ok', data: { enrolment: { id: ID.EU, sessionId: ID.RU } } });
        // A self-paced course's one hidden run, while it takes people, is the way in.
        t.academy_courses.find((c) => c.id === ID.CU)!.delivery = 'self_paced';
        t.academy_sessions.push({ id: '00000000-0000-4000-8000-0000000005a0', organization_id: ORG, course_id: ID.CU, title: 'Self-paced', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: true, starts_at: null, ends_at: null });
        expect((await reads.readAcademyCourse(ORG, viewer(M.plain, ['academy:view']), ID.CU))!.you)
            .toMatchObject({ state: 'ok', data: { selfPaced: { sessionId: '00000000-0000-4000-8000-0000000005a0' } } });
        world.store.fail = (c) => (c.table === 'academy_course_watches' ? boom : null);
        const failed = (await reads.readAcademyCourse(ORG, viewer(M.plain, ['academy:view']), ID.CU))!;
        expect(failed.you).toEqual({ state: 'unavailable' });
        expect(failed.taughtBy.state).toBe('ok');
    });

    it('an enrolment carries each lesson\'s body and video link for the player', async () => {
        const t = world.store.tables;
        t.academy_modules.push({ id: 71, course_id: ID.CU, title: 'Triage', sort_order: 1 });
        t.academy_lessons.push(
            { id: 711, module_id: 71, title: 'Reading the scene', sort_order: 1, estimated_minutes: 12, content: '<p>Seal, stabilise, assess.</p>', video_url: 'https://www.youtube.com/watch?v=abc' },
            { id: 712, module_id: 71, title: 'Sorting four casualties', sort_order: 2, estimated_minutes: null, content: null, video_url: null },
        );
        const e = (await reads.readAcademyEnrolment(ORG, viewer(U.student, ['academy:view']), ID.EU))!;
        expect(e.lessons.map((l) => [l.id, l.content, l.videoUrl])).toEqual([
            [711, '<p>Seal, stabilise, assess.</p>', 'https://www.youtube.com/watch?v=abc'],
            [712, null, null],
        ]);
    });
});

describe('the CSV of each band', () => {
    it('defuses a formula in every cell and carries no per-member rate column', () => {
        const evil = '=HYPERLINK("http://x","y")';
        const docs = [
            holdersCsv({ of: 3, rows: [{ certificate: { id: 1, name: evil }, holders: 2 }] }),
            lackingCsv({ certificationId: 1, rows: [{ member: { id: 1, name: evil, avatarUrl: null }, unitId: null, asksPosition: true }], meta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null }, next: null }, evil),
            currencyCsv([{ certificate: { id: 1, name: evil }, refreshMonths: 12, holders: 1, dueSoon: 0, lapsed: 1, earliestDue: null }]),
            dueCsv({ certificationId: 1, state: 'due', rows: [{ member: { id: 1, name: evil, avatarUrl: null }, awardedAt: '2026-01-01', reviewedAt: null, dueAt: '2027-01-01', lapsed: false }], next: null }, evil),
            workingCsv({ completedLast90: 1, completedPrior90: 0, finishedNotSignedOff: 0, finishedOldestAt: null, showMarked: 0, showPresentOrLate: 0, quietCourses: 0 }),
        ];
        for (const doc of docs) {
            expect(doc).not.toMatch(/(^|,)"=/m);
            expect(doc.split('\r\n')[0].toLowerCase()).not.toMatch(/rate|%/);
        }
        expect(docs[1]).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    });
});

describe('The run says whether its reader holds it (the run\'s controls are a Learning Manager\'s or a holder\'s)', () => {
    it('its instructor holds it; a Learning Manager who does not is admitted with held false, and holds it once on it', async () => {
        const instr = await reads.readAcademyRun(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']), ID.RU, { after: null });
        expect(instr?.held).toBe(true);
        const manager = viewer(U.manager, ['academy:view', 'academy:instruct', 'academy:manage']);
        expect((await reads.readAcademyRun(ORG, manager, ID.RU, { after: null }))?.held).toBe(false);
        world.store.tables.academy_session_instructors.push({ id: 190, session_id: ID.RU, user_id: U.manager });
        expect((await reads.readAcademyRun(ORG, manager, ID.RU, { after: null }))?.held).toBe(true);
    });

    it('an instructor of another run is still the ONE 404 (null), held or not never sent', async () => {
        expect(await reads.readAcademyRun(ORG, viewer(U.instructor, ['academy:view', 'academy:instruct']), ID.RU2, { after: null })).toBeNull();
    });
});

describe('The run and its confirmation line say when the silent were last nudged (refused inside a day)', () => {
    const instructor = () => viewer(U.instructor, ['academy:view', 'academy:instruct']);
    const ru = () => world.store.tables.academy_sessions.find((s) => s.id === ID.RU) as Record<string, unknown>;

    it('the run: its nudged_at, or null when never', async () => {
        expect((await reads.readAcademyRun(ORG, instructor(), ID.RU, { after: null }))?.nudgedAt).toBeNull();
        ru().nudged_at = '2026-09-01T08:00:00.000Z';
        expect((await reads.readAcademyRun(ORG, instructor(), ID.RU, { after: null }))?.nudgedAt).toBe('2026-09-01T08:00:00.000Z');
    });

    it('Instruction: a held run starting within the day with someone silent carries its last nudge', async () => {
        const now = Date.parse('2026-09-01T06:00:00.000Z');
        ru().status = 'scheduled';
        (world.store.tables.academy_enrollments.find((e) => e.id === ID.EU) as Record<string, unknown>).rsvp = null;
        expect((await reads.readAcademyInstruction(ORG, instructor(), now)).confirmations)
            .toEqual({ state: 'ok', data: [expect.objectContaining({ sessionId: ID.RU, silent: 1, of: 1, nudgedAt: null })] });
        ru().nudged_at = '2026-09-01T05:00:00.000Z';
        expect((await reads.readAcademyInstruction(ORG, instructor(), now)).confirmations)
            .toEqual({ state: 'ok', data: [expect.objectContaining({ sessionId: ID.RU, nudgedAt: '2026-09-01T05:00:00.000Z' })] });
    });
});

describe('The run carries its OWN instructors by name, never its course\'s, and a failed read of them is no record', () => {
    const instructor = () => viewer(U.instructor, ['academy:view', 'academy:instruct']);

    it('each of the run\'s own instructors through the members read, a departed one marked former; a course teacher is not listed', async () => {
        const t = world.store.tables;
        t.academy_course_instructors.push({ id: 191, course_id: ID.CU, user_id: M.serviceFile });
        t.users.push({ id: 880, organization_id: ORG, role_id: 7, name: 'Gone Member', deleted_at: '2026-10-01T00:00:00.000Z' });
        t.academy_session_instructors.push({ id: 192, session_id: ID.RU, user_id: M.otherInstructor }, { id: 193, session_id: ID.RU, user_id: 880 });
        const run = await reads.readAcademyRun(ORG, instructor(), ID.RU, { after: null });
        expect(run?.instructors.map((p) => p.id)).toEqual([U.instructor, M.otherInstructor, 880].sort((a, b) => a - b));
        expect(run?.instructors.find((p) => p.id === M.otherInstructor)).toEqual({ id: M.otherInstructor, name: `Member ${M.otherInstructor}`, avatarUrl: null });
        expect(run?.instructors.find((p) => p.id === 880)?.former).toBe(true);
        expect(run?.instructors.some((p) => p.id === M.serviceFile)).toBe(false);
        // Another run's instructor is never this run's.
        expect((await reads.readAcademyRun(ORG, viewer(M.otherInstructor, ['academy:view', 'academy:instruct']), ID.RU2, { after: null }))?.instructors.map((p) => p.id)).toEqual([M.otherInstructor]);
    });

    it('the run\'s instructors could not be read: the record throws (Unavailable on screen), never a run with none', async () => {
        // Only the list's read fails (no user_id filter); whether the reader holds the run is still answered.
        world.store.fail = (c) => (c.table === 'academy_session_instructors' && !c.preds.some((p) => p.col === 'user_id') ? boom : null);
        await expect(reads.readAcademyRun(ORG, instructor(), ID.RU, { after: null })).rejects.toThrow();
    });
});
