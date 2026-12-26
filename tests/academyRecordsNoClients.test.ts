// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Records' bands leave Clients out by the system Client ROLE ID. Band 1 counts the live non-Client members and their
// holdings (a Client or a departed member holding the certificate counts for nothing); its "who lacks it" page is an
// anti-join with the Client role filtered in SQL; bands 2 and 3 hand the database functions the Client role's id. A
// Client role that cannot be placed is every band `unavailable`, never "no Clients" and never a count. The REAL reader
// against the row store.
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

const { readAcademyRecords } = await import('../lib/db/academy/reads/records');
const { world, U, ORG, CLIENT_ROLE } = await import('./fixtures/academyWorld');
const { seedReads } = await import('./fixtures/academyReadsHarness');

const MEDIC = 5;
const PILOT = 6;
const DEPARTED = 70;
const rpcArgs: Record<string, Record<string, unknown>> = {};

beforeEach(() => {
    seedReads();
    const t = world.store.tables;
    t.users.push({ id: DEPARTED, organization_id: ORG, role_id: 7, name: 'Former member 3', deleted_at: '2026-10-01T00:00:00.000Z' });
    t.certifications.push({ id: PILOT, organization_id: ORG, name: 'Pilot', refresh_months: 12, refresh_set_at: '2026-01-01T00:00:00.000Z' });
    t.user_certifications = [
        { user_id: U.student, certification_id: MEDIC, awarded_at: '2026-01-01T00:00:00.000Z' },
        { user_id: U.client, certification_id: MEDIC, awarded_at: '2026-01-01T00:00:00.000Z' },
        { user_id: DEPARTED, certification_id: MEDIC, awarded_at: '2026-01-01T00:00:00.000Z' },
        { user_id: U.student2, certification_id: PILOT, awarded_at: '2026-01-01T00:00:00.000Z' },
    ];
    for (const k of Object.keys(rpcArgs)) delete rpcArgs[k];
    world.rpcAnswers = {
        academy_cert_currency: (args) => { rpcArgs.currency = args; return { data: [{ certification_id: PILOT, refresh_months: 12, holders: 1, due_soon: 0, lapsed: 1, earliest_due: '2027-01-01T00:00:00.000Z' }], error: null }; },
        academy_cert_due_page: (args) => { rpcArgs.due = args; return { data: [{ member_id: U.student2, awarded_at: '2026-01-01T00:00:00.000Z', reviewed_at: null, due_at: '2027-01-01T00:00:00.000Z', lapsed: false }], error: null }; },
        academy_records_working: (args) => {
            rpcArgs.working = args;
            return { data: { completedLast90: 3, completedPrior90: 1, finishedNotSignedOff: 0, finishedOldestAt: null, showMarked: 4, showPresentOrLate: 3, quietCourses: 0 }, error: null };
        },
    };
});

const all = { cert: null, unitId: null, lackingAfter: null, due: null, dueAfter: null } as const;

describe('Records leaves Clients out by the Client role id', () => {
    it('band 1: holders of live non-Client members; a Client or a departed holder counts for nothing', async () => {
        const r = await readAcademyRecords(ORG, all);
        expect(r?.holders.state).toBe('ok');
        const band = (r!.holders as { state: 'ok'; data: { of: number; rows: Array<{ certificate: { id: number }; holders: number }> } }).data;
        // Live, off the Client role: 10, 11, 20, 21, 30, 31, 55, 56 (the Client 60 and the departed 70 are not members here).
        expect(band.of).toBe(8);
        expect(band.rows.find((x) => x.certificate.id === MEDIC)?.holders).toBe(1);
        expect(band.rows.find((x) => x.certificate.id === PILOT)?.holders).toBe(1);
    });

    it('band 1\'s "who lacks it": an anti-join on the holder\'s key, live members, the Client role filtered in SQL', async () => {
        world.store.calls.length = 0;
        const r = await readAcademyRecords(ORG, { ...all, cert: MEDIC });
        expect(r?.lacking?.state).toBe('ok');
        const page = world.store.calls.find((c) => c.table === 'users' && (c.columns ?? '').includes('held:user_certifications'))!;
        expect(page.columns).toContain('held:user_certifications!user_certifications_user_id_fkey(certification_id)');
        expect(page.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'is', col: 'deleted_at', val: null },
            { op: 'eq', col: 'held.certification_id', val: MEDIC },
            { op: 'is', col: 'held', val: null },
        ]));
        expect(page.ors).toContain(`role_id.is.null,role_id.neq.${CLIENT_ROLE}`);
        expect(page.limit).toBe(51);
    });

    it('band 1\'s "who holds it" (v15 Certification Holders): the members the count counts, an !inner embed on the holder\'s key, live, the Client role filtered in SQL', async () => {
        world.store.calls.length = 0;
        const r = await readAcademyRecords(ORG, { ...all, cert: MEDIC, side: 'holds' });
        expect(r?.holding?.state).toBe('ok');
        expect(r?.lacking).toBeUndefined();
        const page = world.store.calls.find((c) => c.table === 'users' && (c.columns ?? '').includes('held:user_certifications'))!;
        expect(page.columns).toContain('held:user_certifications!user_certifications_user_id_fkey!inner(awarded_at, awarded_by)');
        expect(page.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'is', col: 'deleted_at', val: null },
            { op: 'eq', col: 'held.certification_id', val: MEDIC },
        ]));
        expect(page.preds).not.toContainEqual({ op: 'is', col: 'held', val: null });
        expect(page.ors).toContain(`role_id.is.null,role_id.neq.${CLIENT_ROLE}`);
        expect(page.limit).toBe(51);
    });

    it('the bands\' remedies: read with no `cert`, this org\'s published course that awards each certificate and its next open intake', async () => {
        const t = world.store.tables;
        const course = '00000000-0000-4000-8000-0000000000a7';
        const theirs = '00000000-0000-4000-8000-0000000000af';
        t.academy_courses.push(
            { id: course, organization_id: ORG, title: 'Medic I', status: 'published', certification_id: MEDIC },
            { id: theirs, organization_id: 'org-academy-other', title: 'Their medic', status: 'published', certification_id: MEDIC },
        );
        t.academy_sessions.push({ id: '00000000-0000-4000-8000-0000000005a7', organization_id: ORG, course_id: course, title: 'Intake 4', status: 'scheduled', capacity: null, enrollment_open: true, is_implicit: false, starts_at: '2099-02-01T10:00:00.000Z', ends_at: null, location: null });
        const r = await readAcademyRecords(ORG, all);
        expect(r?.remedies?.state).toBe('ok');
        const remedies = (r!.remedies as { state: 'ok'; data: Record<string, { courseId: string; courseTitle: string; nextIntake: { title: string } | null }> }).data;
        expect(remedies[String(MEDIC)]).toMatchObject({ courseId: course, courseTitle: 'Medic I', nextIntake: { title: 'Intake 4' } });
        expect(remedies[String(PILOT)]).toBeUndefined();
        // A page of one certificate never reads them again.
        expect((await readAcademyRecords(ORG, { ...all, cert: MEDIC }))?.remedies).toBeUndefined();
    });

    it('bands 2 and 3: the database functions are handed this org and its Client role id', async () => {
        const r = await readAcademyRecords(ORG, { ...all, cert: PILOT, due: 'due' });
        expect(r?.currency.state).toBe('ok');
        expect(r?.due?.state).toBe('ok');
        expect(r?.working.state).toBe('ok');
        for (const k of ['currency', 'due', 'working']) {
            expect(rpcArgs[k], k).toMatchObject({ p_org: ORG, p_client_role: CLIENT_ROLE });
        }
        expect(rpcArgs.due).toMatchObject({ p_cert: PILOT, p_state: 'due', p_limit: 50 });
    });

    it('a Client role that cannot be placed: every band unavailable, no count, no function asked', async () => {
        world.clientRoleUnplaced = true;
        const r = await readAcademyRecords(ORG, { ...all, cert: PILOT, due: 'all' });
        expect(r).toEqual({
            holders: { state: 'unavailable' }, lacking: { state: 'unavailable' }, currency: { state: 'unavailable' },
            due: { state: 'unavailable' }, working: { state: 'unavailable' },
        });
        expect(Object.keys(rpcArgs)).toEqual([]);
    });

    it('a certificate of another org, or none, is the ONE 404 (null)', async () => {
        world.store.tables.certifications.push({ id: 99, organization_id: 'org-academy-other', name: 'Theirs' });
        expect(await readAcademyRecords(ORG, { ...all, cert: 99 })).toBeNull();
        expect(await readAcademyRecords(ORG, { ...all, cert: 4242 })).toBeNull();
    });
});
