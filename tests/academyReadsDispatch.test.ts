// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Academy's reads through the REAL read router and the REAL readers.
//   - The four reader-decided records (course, enrolment, run, training record) answer ONE 404, the same status and the
//     same words, to a Client (by the Client ROLE ID, whatever they hold), to a stranger in this org, and for another
//     org's record; the reader they admit reads it.
//   - The three mapped at academy:view refuse a caller without it (403) before the reader runs: no Academy row read.
//   - The training record is not mapped (a service-file reader may hold no academy permission), and with the Academy off
//     it is the same 404.
//   - Every Academy read is Client-denied and behind the Academy switch, before any Academy row is read.
//   - Every query value is shape-checked first (a 400, never a silent empty); a list's meta and cursor ride with it.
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
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', async () => (await import('./fixtures/academyReadsHarness')).dbMock());
vi.mock('../lib/context', async () => (await import('./fixtures/academyReadsHarness')).contextMock());
vi.mock('../lib/auth', async (importOriginal) => (await import('./fixtures/academyReadsHarness')).authMock(await importOriginal<object>()));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
// People Ops' openings, read by their own (tested) reader; here only the Academy's remedy beside them is under test.
const openings = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../lib/db/peopleOpsReads/index', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readPeopleOpenings: async () => ({ audience: 'member', rows: openings.rows, meta: null }),
}));
// The private bucket's signing, recorded (lib/orgMediaScalar.ts decides what is signed; this answers as Storage would).
const signing = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock('../lib/storage', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    signOrgMediaUrls: async (_org: string, keys: string[]) => { signing.keys.push(...keys); return new Map(keys.map((k) => [k, `https://store.test/sign/${k}`])); },
}));
vi.mock('../lib/db/hrRecruitment', async (importOriginal) => ({ ...(await importOriginal<object>()), readApplyPolicy: async () => null }));

const query = (await import('../api/query')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const { ACADEMY_SUBSETS, ACADEMY_GONE_WORDS } = await import('../lib/academyReads');
const { world, U, ORG } = await import('./fixtures/academyWorld');
const { seedReads, readAs, academyReads, harness, ID, M, ACADEMY_ALL } = await import('./fixtures/academyReadsHarness');

const VIEW = ['academy:view'];
const as = (id: number, permissions: string[]) => ({ id, permissions });
const ONE_404 = { status: 404, body: { message: ACADEMY_GONE_WORDS } };
const answer = (r: { statusCode: number; body: unknown }) => ({ status: r.statusCode, body: r.body });

beforeEach(() => {
    seedReads();
});

/** Each record: the request, its admitted reader, and the stranger in this org it refuses. */
const RECORDS = [
    { subset: 'academy_course', q: { id: ID.CD }, foreign: { id: ID.CF }, reader: as(U.manager, ['academy:view', 'academy:manage']), stranger: as(M.plain, ACADEMY_ALL.slice(0, 2)), key: 'academyCourse' },
    { subset: 'academy_enrolment', q: { id: ID.EU }, foreign: { id: ID.EF }, reader: as(U.student, VIEW), stranger: as(M.otherInstructor, ['academy:view', 'academy:instruct']), key: 'academyEnrolment' },
    { subset: 'academy_run', q: { id: ID.RU }, foreign: { id: ID.RF }, reader: as(U.instructor, ['academy:view', 'academy:instruct']), stranger: as(M.otherInstructor, ['academy:view', 'academy:instruct']), key: 'academyRun' },
    { subset: 'academy_transcript', q: { member: String(U.student) }, foreign: { member: String(M.foreign) }, reader: as(U.student, VIEW), stranger: as(M.plain, VIEW), key: 'academyTranscript' },
] as const;

describe('the four reader-decided records answer ONE 404', () => {
    for (const r of RECORDS) {
        it(`${r.subset}: its reader reads it`, async () => {
            const res = await readAs(query, r.reader, { subset: r.subset, ...r.q });
            expect(res.statusCode).toBe(200);
            expect(res.body[r.key]).toBeTruthy();
        });

        it(`${r.subset}: a Client holding every academy permission, a stranger, and another org's record get the same 404`, async () => {
            const client = answer(await readAs(query, as(U.client, [...ACADEMY_ALL, 'admin:user:update']), { subset: r.subset, ...r.q }));
            const stranger = answer(await readAs(query, r.stranger, { subset: r.subset, ...r.q }));
            const foreign = answer(await readAs(query, as(U.manager, ['academy:view', 'academy:instruct', 'academy:manage', 'admin:user:update']), { subset: r.subset, ...r.foreign }));
            expect(client).toEqual(ONE_404);
            expect(stranger).toEqual(ONE_404);
            expect(foreign).toEqual(ONE_404);
        });
    }

    it('a missing record is the same 404', async () => {
        const res = await readAs(query, as(U.manager, ['academy:view', 'academy:manage']), { subset: 'academy_course', id: '00000000-0000-4000-8000-0000000000ff' });
        expect(answer(res)).toEqual(ONE_404);
    });

    it('a published course is any academy:view holder\'s, without its staff side', async () => {
        const res = await readAs(query, as(M.plain, VIEW), { subset: 'academy_course', id: ID.CU });
        expect(res.statusCode).toBe(200);
        const course = res.body.academyCourse as Record<string, unknown>;
        expect(course.title).toBe('Field Medicine');
        expect(course.staff).toBeUndefined();
    });

    it('an instructor of the course reads its staff side; a Learning Manager reads a draft', async () => {
        world.store.tables.academy_course_instructors.push({ id: 7, course_id: ID.CU, user_id: U.instructor });
        const res = await readAs(query, as(U.instructor, ['academy:view', 'academy:instruct']), { subset: 'academy_course', id: ID.CU });
        expect((res.body.academyCourse as Record<string, unknown>).staff).toBeTruthy();
        const draft = await readAs(query, as(U.manager, ['academy:view', 'academy:instruct', 'academy:manage']), { subset: 'academy_course', id: ID.CD });
        expect((draft.body.academyCourse as Record<string, unknown>).status).toBe('draft');
    });

    it('a course instructor without academy:instruct reads the published page, never its staff side or a draft', async () => {
        world.store.tables.academy_course_instructors.push({ id: 7, course_id: ID.CU, user_id: M.plain }, { id: 8, course_id: ID.CD, user_id: M.plain });
        const res = await readAs(query, as(M.plain, VIEW), { subset: 'academy_course', id: ID.CU });
        expect((res.body.academyCourse as Record<string, unknown>).staff).toBeUndefined();
        expect(answer(await readAs(query, as(M.plain, VIEW), { subset: 'academy_course', id: ID.CD }))).toEqual(ONE_404);
    });

    it('an enrolment: the learner alone reads their notes and what they were told; a withdrawn one shows no verdicts', async () => {
        const t = world.store.tables;
        t.academy_outcomes.push({ id: 41, course_id: ID.CU, title: 'Splint a limb', required: true, sort_order: 10 });
        t.academy_outcome_results.push({ id: 901, enrollment_id: ID.EU, outcome_id: 41, verdict: 'competent', assessed_by: U.instructor, assessed_at: '2026-09-01T12:00:00.000Z', note: null });
        const own = (await readAs(query, as(U.student, VIEW), { subset: 'academy_enrolment', id: ID.EU })).body.academyEnrolment as Record<string, unknown>;
        expect(own.mine).toEqual({ notes: [], told: [], toldMeta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null } });
        expect((own.competencies as Array<{ verdict: string }>).map((c) => c.verdict)).toEqual(['competent']);
        const theirs = (await readAs(query, as(U.instructor, ['academy:view', 'academy:instruct']), { subset: 'academy_enrolment', id: ID.EU })).body.academyEnrolment as Record<string, unknown>;
        expect(theirs.mine).toBeUndefined();
        t.academy_enrollments.find((e) => e.id === ID.EU)!.status = 'withdrawn';
        const gone = (await readAs(query, as(U.student, VIEW), { subset: 'academy_enrolment', id: ID.EU })).body.academyEnrolment as Record<string, unknown>;
        expect(gone.competencies).toEqual([]);
    });
});

describe('the staff Courses list names only the courses whose record its reader opens', () => {
    const INSTRUCT = ['academy:view', 'academy:instruct'];
    const CR = '00000000-0000-4000-8000-0000000000c3';
    const CA = '00000000-0000-4000-8000-0000000000c4';
    beforeEach(() => {
        world.store.tables.academy_courses.push(
            { id: CR, organization_id: ORG, title: 'In Review', status: 'pending_approval', access: 'open', delivery: 'cohort', certification_id: null, created_by: U.manager, unit_id: null, min_rank_id: null, updated_at: '2026-10-04T00:00:00.000Z' },
            { id: CA, organization_id: ORG, title: 'Old Course', status: 'archived', access: 'open', delivery: 'cohort', certification_id: null, created_by: U.manager, unit_id: null, min_rank_id: null, updated_at: '2026-10-05T00:00:00.000Z' },
        );
    });

    /** The list and the record side by side: every listed course opens (200); unsearched, every course of the org it leaves out is the ONE 404. */
    async function sideBySide(user: { id: number; permissions: string[] }, q: Record<string, string> = {}): Promise<{ listed: string[]; counts: Record<string, number> }> {
        const list = await readAs(query, user, { subset: 'academy_courses', ...q });
        expect(list.statusCode).toBe(200);
        const listed = (list.body.academyCourses as Array<{ id: string }>).map((c) => c.id);
        for (const c of world.store.tables.academy_courses.filter((r) => r.organization_id === ORG)) {
            const open = answer(await readAs(query, user, { subset: 'academy_course', id: String(c.id) }));
            if (listed.includes(String(c.id))) expect(open.status).toBe(200);
            else if (!q.q) expect(open).toEqual(ONE_404);
        }
        return { listed, counts: list.body.academyCoursesCounts as Record<string, number> };
    }

    it('an instructor on no course: the published only, and no draft, review or archived course in the counts either', async () => {
        const { listed, counts } = await sideBySide(as(M.otherInstructor, INSTRUCT));
        expect(listed).toEqual([ID.CU]);
        expect(counts).toEqual({ draft: 0, review: 0, published: 1, running: 0, archived: 0 });
        expect((await sideBySide(as(M.otherInstructor, INSTRUCT), { q: 'Course' })).listed).toEqual([]);
        expect((await readAs(query, as(M.otherInstructor, INSTRUCT), { subset: 'academy_courses', stage: 'draft' })).body.academyCourses).toEqual([]);
    });

    it('an instructor of a draft and an archived course: those two beside the published, and nothing else', async () => {
        world.store.tables.academy_course_instructors.push({ id: 7, course_id: ID.CD, user_id: M.otherInstructor }, { id: 8, course_id: CA, user_id: M.otherInstructor });
        const { listed, counts } = await sideBySide(as(M.otherInstructor, INSTRUCT));
        expect([...listed].sort()).toEqual([ID.CU, ID.CD, CA].sort());
        expect(counts).toEqual({ draft: 1, review: 0, published: 1, running: 0, archived: 1 });
        expect((await sideBySide(as(M.otherInstructor, INSTRUCT), { q: 'Course' })).listed).toEqual([ID.CD, CA]);
    });

    it('a Learning Manager: every course of the org', async () => {
        const { listed, counts } = await sideBySide(as(U.manager, ACADEMY_ALL));
        expect([...listed].sort()).toEqual([ID.CU, ID.CD, CR, CA].sort());
        expect(counts).toEqual({ draft: 1, review: 1, published: 1, running: 0, archived: 1 });
    });
});

describe('the three mapped at academy:view refuse a caller without it before the reader', () => {
    for (const r of RECORDS.filter((x) => x.subset !== 'academy_transcript')) {
        it(`${r.subset}: 403, no Academy row read`, async () => {
            world.store.calls.length = 0;
            const res = await readAs(query, as(U.student, []), { subset: r.subset, ...r.q });
            expect(res.statusCode).toBe(403);
            expect(res.body).toEqual({ message: 'Insufficient permissions' });
            expect(academyReads()).toEqual([]);
        });
    }

    it('the training record is not mapped: a service-file reader with no academy permission reads it', async () => {
        const res = await readAs(query, as(M.serviceFile, ['admin:user:update']), { subset: 'academy_transcript', member: String(U.student) });
        expect(res.statusCode).toBe(200);
    });
});

describe('the Academy switch and the Client role', () => {
    it('the training record with the Academy off is the ONE 404, nothing read', async () => {
        harness.academyOn = false;
        world.store.calls.length = 0;
        const res = await readAs(query, as(U.student, VIEW), { subset: 'academy_transcript', member: String(U.student) });
        expect(answer(res)).toEqual(ONE_404);
        expect(academyReads()).toEqual([]);
    });

    it('every other Academy read with the Academy off is the switch\'s 403, nothing read', async () => {
        harness.academyOn = false;
        for (const subset of ACADEMY_SUBSETS.filter((s) => s !== 'academy_transcript')) {
            world.store.calls.length = 0;
            const res = await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset, id: ID.CU });
            expect(res.statusCode, subset).toBe(403);
            expect(academyReads(), subset).toEqual([]);
        }
    });

    it('every Academy read refuses a Client before any Academy row is read', async () => {
        for (const subset of ACADEMY_SUBSETS) {
            world.store.calls.length = 0;
            const res = await readAs(query, as(U.client, [...ACADEMY_ALL]), { subset, id: ID.CU, member: String(U.student) });
            expect([403, 404], subset).toContain(res.statusCode);
            expect(academyReads(), subset).toEqual([]);
        }
    });
});

describe('query values are checked before a read; lists ride with their meta', () => {
    it.each([
        ['academy_catalogue', { limit: '51' }, 'Invalid limit'],
        ['academy_catalogue', { after: 'not-a-cursor!' }, 'Invalid cursor'],
        ['academy_catalogue', { delivery: 'evening' }, 'Invalid delivery'],
        ['academy_courses', { stage: 'live' }, 'Invalid stage'],
        ['academy_courses', { sort: 'size' }, 'Invalid sort'],
        ['academy_runs', { tab: 'soon' }, 'Invalid tab'],
        ['academy_runs', { course: 'c1' }, 'Invalid course'],
        ['academy_course', { id: 'c1' }, 'Invalid id parameter'],
        ['academy_transcript', { member: '-3' }, 'Invalid member'],
        ['academy_records', { due: 'soon' }, 'Invalid due'],
        ['academy_records', { cert: '5', side: 'both' }, 'Invalid side'],
        ['academy_records', { cert: '5', side: 'holds', holders_after: 'not-a-cursor!' }, 'Invalid cursor'],
    ])('%s %j → 400', async (subset, q, words) => {
        world.store.calls.length = 0;
        const res = await readAs(query, as(U.manager, [...ACADEMY_ALL]), { subset, ...q });
        expect(answer(res)).toEqual({ status: 400, body: { message: words } });
        expect(academyReads()).toEqual([]);
    });

    it('the catalogue rides with its meta and cursor; a page past it continues where it stopped', async () => {
        for (let i = 0; i < 3; i++) {
            world.store.tables.academy_courses.push({ id: `00000000-0000-4000-8000-00000000a0${i}0`, organization_id: 'org-academy-a1', title: `Course ${i}`, status: 'published', access: 'open', delivery: 'self_paced', certification_id: null, unit_id: null, min_rank_id: null });
        }
        const first = await readAs(query, as(M.plain, VIEW), { subset: 'academy_catalogue', limit: '2' });
        expect(first.statusCode).toBe(200);
        expect((first.body.academyCatalogue as Array<{ title: string }>).map((c) => c.title)).toEqual(['Course 0', 'Course 1']);
        expect(first.body.academyCatalogueMeta).toEqual({ cap: 2, returned: 2, saturated: true, oldestIncludedAt: null });
        const next = await readAs(query, as(M.plain, VIEW), { subset: 'academy_catalogue', limit: '2', after: first.body.academyCatalogueNext as string });
        expect((next.body.academyCatalogue as Array<{ title: string }>).map((c) => c.title)).toEqual(['Course 2', 'Field Medicine']);
        expect(next.body.academyCatalogueNext).toBeNull();
    });
});

describe('people_openings: the remedy of each certificate gap', () => {
    const MEDIC = 5;
    beforeEach(() => {
        openings.rows = [{ id: 'v1', title: 'Medic lead', viewerMatch: { met: 0, of: 1, gaps: [{ kind: 'certification', certificationId: MEDIC }] } }];
        world.store.tables.academy_courses.find((c) => c.id === ID.CU)!.certification_id = MEDIC;
        world.store.tables.academy_sessions.push({ id: '00000000-0000-4000-8000-000000000055', organization_id: 'org-academy-a1', course_id: ID.CU, title: 'Next intake', status: 'scheduled', capacity: 8, enrollment_open: true, is_implicit: false, starts_at: '2099-04-01T10:00:00.000Z' });
    });
    const openingsAs = (permissions: string[]) => readAs(query, as(M.plain, permissions), { subset: 'people_openings' });

    it('names the published course that awards it and its next open intake, to an academy:view holder with the Academy on', async () => {
        const res = await openingsAs(['hr:view', 'academy:view']);
        expect(res.statusCode).toBe(200);
        expect(res.body.peopleOpeningsRemedies).toEqual({ state: 'ok', data: { [MEDIC]: {
            certificationId: MEDIC, courseId: ID.CU, courseTitle: 'Field Medicine',
            nextIntake: { sessionId: '00000000-0000-4000-8000-000000000055', title: 'Next intake', startsAt: '2099-04-01T10:00:00.000Z', endsAt: null, location: null, seatsLeft: 8 },
        } } });
    });

    it('is absent without academy:view, and with the Academy off', async () => {
        expect('peopleOpeningsRemedies' in (await openingsAs(['hr:view'])).body).toBe(false);
        harness.academyOn = false;
        expect('peopleOpeningsRemedies' in (await openingsAs(['hr:view', 'academy:view'])).body).toBe(false);
    });

    it('a remedy that cannot be read is its own band: the openings still answer', async () => {
        world.store.fail = (c) => (c.table === 'academy_courses' ? { code: 'XX000', message: 'down' } : null);
        const res = await openingsAs(['hr:view', 'academy:view']);
        expect(res.statusCode).toBe(200);
        expect(res.body.peopleOpenings).toHaveLength(1);
        expect(res.body.peopleOpeningsRemedies).toEqual({ state: 'unavailable' });
    });
});

// The v15 staff bundle (`academy`) is retired; People in flight finds a self-paced course's hidden run on the course record's
// staff side instead: the newest, whatever its state (a closed one still has people in flight), and only to its staff.
describe('academy_course: the hidden run rides the staff side', () => {
    const OLD = '00000000-0000-4000-8000-0000000000e1';
    const NEW = '00000000-0000-4000-8000-0000000000e2';
    const hidden = (id: string, status: string, createdAt: string) => ({
        id, organization_id: ORG, course_id: ID.CU, title: 'Self-paced', status, capacity: null, enrollment_open: false, is_implicit: true,
        starts_at: null, ends_at: null, location: null, created_at: createdAt,
    });
    const staffOf = async (permissions: string[], id: number = U.manager) =>
        (await readAs(query, as(id, permissions), { subset: 'academy_course', id: ID.CU })).body.academyCourse as { staff?: { hiddenRun: string | null } };

    it('a self-paced course: its newest hidden run, closed or not, to a Learning Manager; none to a member', async () => {
        world.store.tables.academy_courses.find((c) => c.id === ID.CU)!.delivery = 'self_paced';
        world.store.tables.academy_sessions.push(hidden(OLD, 'completed', '2026-01-01T00:00:00.000Z'), hidden(NEW, 'scheduled', '2026-06-01T00:00:00.000Z'));
        expect((await staffOf(['academy:view', 'academy:manage'])).staff?.hiddenRun).toBe(NEW);
        expect((await staffOf(VIEW, M.plain)).staff).toBeUndefined();
    });

    it('a dated course carries none', async () => {
        world.store.tables.academy_courses.find((c) => c.id === ID.CU)!.delivery = 'cohort';
        world.store.tables.academy_sessions.push(hidden(NEW, 'scheduled', '2026-06-01T00:00:00.000Z'));
        expect((await staffOf(['academy:view', 'academy:manage'])).staff?.hiddenRun).toBeNull();
    });
});

// Drop the signing from the catalogue or the course record and a cover of ours goes out as a bare key (no picture), or, stored
// as a key of another folder, is signed for every catalogue reader.
describe('A course cover of ours is read signed; another folder never; an address passes', () => {
    it('the catalogue and the course record sign the academy key only', async () => {
        signing.keys = [];
        const own = `org/${ORG}/academy/aaaaaaaa-0000-4000-8000-000000000001.webp`;
        const wiki = `org/${ORG}/wiki/aaaaaaaa-0000-4000-8000-000000000002.webp`;
        const legacy = 'https://proj.supabase.co/storage/v1/object/public/org-public-media/x/academy/old.webp';
        const t = world.store.tables.academy_courses;
        t.find((c) => c.id === ID.CU)!.image_url = own;
        t.push({ id: '00000000-0000-4000-8000-00000000b001', organization_id: ORG, title: 'Smuggled', status: 'published', access: 'open', delivery: 'self_paced', certification_id: null, unit_id: null, min_rank_id: null, image_url: wiki });
        t.push({ id: '00000000-0000-4000-8000-00000000b002', organization_id: ORG, title: 'Older', status: 'published', access: 'open', delivery: 'self_paced', certification_id: null, unit_id: null, min_rank_id: null, image_url: legacy });
        const cat = await readAs(query, as(M.plain, VIEW), { subset: 'academy_catalogue' });
        const cover = new Map((cat.body.academyCatalogue as Array<{ title: string; imageUrl: string | null }>).map((c) => [c.title, c.imageUrl]));
        expect(cover.get('Field Medicine')).toBe(`https://store.test/sign/${own}`);
        expect(cover.get('Smuggled')).toBeNull();
        expect(cover.get('Older')).toBe(legacy);
        const page = await readAs(query, as(M.plain, VIEW), { subset: 'academy_course', id: ID.CU });
        expect((page.body.academyCourse as { imageUrl: string | null }).imageUrl).toBe(`https://store.test/sign/${own}`);
        expect(signing.keys).not.toContain(wiki);
    });
});
