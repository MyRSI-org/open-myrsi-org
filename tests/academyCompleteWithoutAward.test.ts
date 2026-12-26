// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// sign-off: certify and complete with or without the award
// =============================================================================
// `award: true` (or absent: v15's certify) without admin:award:certification is a SecurityDenial, single and bulk, with
// nothing written. With it the certificate is awarded first (a new holding, or a renewal of one held) and the
// completion carries the stamp (awarded_at / awarded_by). No stamp, no holding, the award owed to whoever else can give
// it and the learner told it is still to come. The bulk certify de-duplicates its ids, asserts every one in-org first
// and reports each row. The REAL writers (lib/db/academy/verdicts.ts, lib/db/system.ts awardCertification,
// lib/db/certCurrency.ts) against the Academy row store (tests/fixtures/academyWorld.ts).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, rowsOf, openOwed, enrolment, ORG, C1, U } = await import('./fixtures/academyWorld');
const { certifyAndComplete } = await import('../lib/db/academy');
const { certifyEnrollmentsBulk, awardCompleted } = await import('../lib/db/academy/verdicts');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');

const table = (t: string) => world.store.tables[t];
const enr = (id: string) => table('academy_enrollments').find((e) => e.id === id)!;
const course = () => table('academy_courses')[0];
const holdings = () => table('user_certifications');

beforeEach(() => {
    resetAcademyWorld();
    course().certification_id = 5;
    world.store.tables.user_certifications = [];
    world.awarders = [U.manager, U.manager2];
    table('academy_enrollments').push(enrolment('e1', U.student), enrolment('e2', U.student2));
});

/** The escalation denial, and that it is that and nothing else. */
async function deniedEscalation(p: Promise<unknown>): Promise<void> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecurityDenial);
    expect(err).not.toBeInstanceOf(RenderableDenial);
    expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.escalation.denied');
}

/** Nothing was written: the enrolments as seeded, no holding, no notice. */
function nothingWritten(...ids: string[]): void {
    for (const id of ids) expect(enr(id)).toMatchObject({ status: 'in_progress', awarded_at: null });
    expect(holdings()).toEqual([]);
    expect(table('notifications')).toEqual([]);
}

/** A refusal in words: its code. */
async function refusal(p: Promise<unknown>): Promise<string> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RenderableDenial);
    return (err as InstanceType<typeof RenderableDenial>).clientCode;
}

describe('the award gate: award true without admin:award:certification is a SecurityDenial, single and bulk', () => {
    it('single, award true: denied, nothing written', async () => {
        await deniedEscalation(certifyAndComplete(ORG, 'e1', U.manager, false, true));
        nothingWritten('e1');
    });

    it('single, award absent (v15\'s certify, which awards): denied the same way', async () => {
        await deniedEscalation(certifyAndComplete(ORG, 'e1', U.manager, false));
        nothingWritten('e1');
    });

    it('bulk, award true: the one denial before any row, nothing written for any of them', async () => {
        await deniedEscalation(certifyEnrollmentsBulk(ORG, ['e1', 'e2'], true, U.manager, false));
        nothingWritten('e1', 'e2');
    });

    it('a course awarding nothing completes either way: nothing to award, nothing owed, no permission asked', async () => {
        course().certification_id = null;
        await certifyAndComplete(ORG, 'e1', U.manager, false, true);
        expect(enr('e1')).toMatchObject({ status: 'completed', certified_by: U.manager, awarded_at: null });
        expect(rowsOf('academy_award_owed')).toEqual([]);
        expect(rowsOf('academy_completed', 'e1').map((r) => r.user_id)).toEqual([U.student]);
    });

    it('`award` must be a boolean when given (and the bulk must say)', async () => {
        expect(await refusal(certifyAndComplete(ORG, 'e1', U.manager, true, 'yes'))).toBe('BAD_VALUE');
        expect(await refusal(certifyEnrollmentsBulk(ORG, ['e1'], undefined, U.manager, true))).toBe('BAD_VALUE');
        nothingWritten('e1');
    });
});

describe('award false: completed NOT AWARDED, no stamp, and the award owed', () => {
    it('completes with no stamp and no holding; owed to the awarders less the completer; the learner told it is still to come', async () => {
        await certifyAndComplete(ORG, 'e1', U.manager, false, false);
        expect(enr('e1')).toMatchObject({ status: 'completed', certified_by: U.manager, awarded_at: null });
        expect(enr('e1').completed_at).toEqual(expect.any(String));
        expect(enr('e1').awarded_by ?? null).toBeNull();
        expect(holdings()).toEqual([]);
        expect(openOwed('academy_award_owed', 'e1').map((r) => r.user_id)).toEqual([U.manager2]);
        expect(rowsOf('academy_completed_unawarded', 'e1').map((r) => [r.user_id, r.kind])).toEqual([[U.student, 'fyi']]);
        expect(rowsOf('academy_completed', 'e1')).toEqual([]);
    });

    it('a manager who could award may still choose not to: the same, and they are not owed their own choice', async () => {
        await certifyAndComplete(ORG, 'e1', U.manager, true, false);
        expect(enr('e1')).toMatchObject({ status: 'completed', awarded_at: null });
        expect(holdings()).toEqual([]);
        expect(openOwed('academy_award_owed', 'e1').map((r) => r.user_id)).toEqual([U.manager2]);
    });

    it('a repeat owes nothing more; two managers racing complete it and owe it once', async () => {
        await Promise.all([
            certifyAndComplete(ORG, 'e1', U.manager, false, false),
            certifyAndComplete(ORG, 'e1', U.manager2, false, false),
        ]);
        await certifyAndComplete(ORG, 'e1', U.manager, false, false);
        expect(enr('e1').status).toBe('completed');
        expect(rowsOf('academy_completed_unawarded', 'e1')).toHaveLength(1);
        expect(rowsOf('academy_award_owed', 'e1')).toHaveLength(1);
    });
});

describe('award true: awarded first, then completed with the stamp', () => {
    it('a new holding, the completion stamped, nothing owed, the learner told of the certificate', async () => {
        await certifyAndComplete(ORG, 'e1', U.manager2, true, true);
        expect(holdings()).toHaveLength(1);
        expect(holdings()[0]).toMatchObject({ user_id: U.student, certification_id: 5, awarded_by: U.manager2 });
        expect(enr('e1')).toMatchObject({ status: 'completed', certified_by: U.manager2, awarded_by: U.manager2 });
        expect(enr('e1').awarded_at).toEqual(expect.any(String));
        expect(rowsOf('academy_award_owed')).toEqual([]);
        expect(rowsOf('academy_completed', 'e1').map((r) => r.user_id)).toEqual([U.student]);
    });

    it('a certificate the learner already holds is renewed and the completion stamped (it used to skip the award)', async () => {
        holdings().push({ user_id: U.student, certification_id: 5, awarded_at: '2024-01-01T00:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null });
        await certifyAndComplete(ORG, 'e1', U.manager2, true, true);
        expect(holdings()).toHaveLength(1);
        expect(holdings()[0]).toMatchObject({ awarded_by: U.manager, reviewed_by: U.manager2 });
        expect(holdings()[0].reviewed_at).toEqual(expect.any(String));
        expect(enr('e1')).toMatchObject({ status: 'completed', awarded_by: U.manager2 });
    });

    it('a failed award completes nothing (the certificate gone from the org: the award refuses first)', async () => {
        course().certification_id = 99;
        await expect(certifyAndComplete(ORG, 'e1', U.manager2, true, true)).rejects.toBeInstanceOf(SecurityDenial);
        nothingWritten('e1');
    });
});

describe('the one rule: readyToRecommend, a prior recommendation not needed', () => {
    it('a learner short of a required competency, or marked absent, is refused in words, nothing written', async () => {
        table('academy_outcomes').push({ id: 41, course_id: C1, title: 'Stop a bleed', required: true, sort_order: 1 });
        expect(await refusal(certifyAndComplete(ORG, 'e1', U.manager2, true, true))).toBe('NOT_RECOMMENDABLE');
        table('academy_outcome_results').push({ id: 'v1', enrollment_id: 'e1', outcome_id: 41, verdict: 'competent' });
        enr('e1').attendance = 'absent';
        expect(await refusal(certifyAndComplete(ORG, 'e1', U.manager2, true, true))).toBe('ABSENT_NOT_READY');
        nothingWritten('e1');
        enr('e1').attendance = 'present';
        await certifyAndComplete(ORG, 'e1', U.manager2, true, true);
        expect(enr('e1').status).toBe('completed');
    });

    it('a withdrawn enrolment is the one 404', async () => {
        enr('e1').status = 'withdrawn';
        expect(await refusal(certifyAndComplete(ORG, 'e1', U.manager2, true, true))).toBe('RECORD_GONE');
    });
});

describe('certify_enrollments_bulk: de-duplicated, in-org first, one result per row', () => {
    it('each row through the single path: repeats taken once, a refused row reported in words, the rest carried on', async () => {
        table('academy_enrollments').push(
            enrolment('e3', 57, { attendance: 'absent' }),
            enrolment('e4', 58, { status: 'completed', awarded_at: null }),
            enrolment('e5', 59, { status: 'withdrawn' }),
        );
        const res = await certifyEnrollmentsBulk(ORG, ['e1', 'e1', 'e2', 'e3', 'e4', 'e5', 'e2'], false, U.manager, false);
        expect(res.results).toEqual([
            { enrollmentId: 'e1', outcome: 'not_awarded' },
            { enrollmentId: 'e2', outcome: 'not_awarded' },
            { enrollmentId: 'e3', refused: 'ABSENT_NOT_READY', words: 'This learner was marked absent from this run.' },
            { enrollmentId: 'e4', outcome: 'already' },
            { enrollmentId: 'e5', refused: 'RECORD_GONE', words: 'That is no longer available.' },
        ]);
        expect(res).toMatchObject({ completed: 2, refused: 2 });
        for (const id of ['e1', 'e2']) {
            expect(enr(id)).toMatchObject({ status: 'completed', awarded_at: null });
            expect(openOwed('academy_award_owed', id).map((r) => r.user_id)).toEqual([U.manager2]);
        }
        expect(enr('e3').status).toBe('in_progress');
        expect(rowsOf('academy_award_owed')).toHaveLength(2);
    });

    it('with the award, by an awarder: each awarded and stamped', async () => {
        const res = await certifyEnrollmentsBulk(ORG, ['e1', 'e2'], true, U.manager2, true);
        expect(res.results.map((r) => ('outcome' in r ? r.outcome : r.refused))).toEqual(['awarded', 'awarded']);
        expect(holdings().map((h) => h.user_id).sort()).toEqual([U.student, U.student2]);
        for (const id of ['e1', 'e2']) expect(enr(id)).toMatchObject({ status: 'completed', awarded_by: U.manager2 });
    });

    it('one foreign or missing id refuses them all, nothing written', async () => {
        table('academy_enrollments').push({ ...enrolment('e-theirs', U.student), organization_id: 'org-other' });
        const err = await certifyEnrollmentsBulk(ORG, ['e1', 'e-theirs'], false, U.manager, false).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        await expect(certifyEnrollmentsBulk(ORG, ['e1', 'e-nowhere'], false, U.manager, false)).rejects.toBeInstanceOf(SecurityDenial);
        nothingWritten('e1');
    });

    it('at most 50, counted after the repeats are taken out', async () => {
        const many = Array.from({ length: 51 }, (_, i) => `x${i}`);
        expect(await refusal(certifyEnrollmentsBulk(ORG, many, false, U.manager, false))).toBe('TOO_MANY');
        const res = await certifyEnrollmentsBulk(ORG, Array.from({ length: 60 }, () => 'e1'), false, U.manager, false);
        expect(res.results).toEqual([{ enrollmentId: 'e1', outcome: 'not_awarded' }]);
    });
});

describe('award_completed: a completion NOT AWARDED given its certificate later', () => {
    beforeEach(async () => {
        await certifyAndComplete(ORG, 'e1', U.manager, false, false);
        expect(openOwed('academy_award_owed', 'e1')).toHaveLength(1);
    });

    it('needs admin:award:certification: the escalation denial, nothing awarded', async () => {
        await deniedEscalation(awardCompleted(ORG, 'e1', U.manager, false));
        expect(holdings()).toEqual([]);
        expect(openOwed('academy_award_owed', 'e1')).toHaveLength(1);
    });

    it('refused in words on anything but a completion of a course awarding a certificate', async () => {
        expect(await refusal(awardCompleted(ORG, 'e2', U.manager2, true))).toBe('NOTHING_TO_AWARD');
        course().certification_id = null;
        expect(await refusal(awardCompleted(ORG, 'e1', U.manager2, true))).toBe('NOTHING_TO_AWARD');
        expect(holdings()).toEqual([]);
    });

    it('awards it, resolves the owed row named to the awarder, then stamps it; the learner told; a repeat writes nothing', async () => {
        expect(await awardCompleted(ORG, 'e1', U.manager2, true)).toEqual({ marked: true });
        expect(holdings()).toHaveLength(1);
        expect(holdings()[0]).toMatchObject({ user_id: U.student, certification_id: 5, awarded_by: U.manager2 });
        expect(holdings()[0].reviewed_at ?? null).toBeNull();
        expect(enr('e1')).toMatchObject({ awarded_by: U.manager2 });
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
        expect(rowsOf('academy_award_owed', 'e1')[0].resolved_by).toBe(`user:${U.manager2}`);
        expect(rowsOf('academy_completed', 'e1').map((r) => r.user_id)).toEqual([U.student]);
        expect(await awardCompleted(ORG, 'e1', U.manager, true)).toEqual({ marked: true });
        expect(holdings()[0].reviewed_at ?? null).toBeNull();
        expect(rowsOf('academy_completed', 'e1')).toHaveLength(1);
    });
});

// Nobody awards a certificate to themselves, on any award path, and the learner is never sent the owed task to award their
// own (its resolve paths unchanged).
describe('a learner who can award never awards their own certificate', () => {
    beforeEach(() => { world.awarders = [U.manager, U.manager2, U.student]; });

    it('certify with the award on their own enrolment: refused in words, nothing written', async () => {
        expect(await refusal(certifyAndComplete(ORG, 'e1', U.student, true, true))).toBe('SELF_AWARD');
        nothingWritten('e1');
    });

    it('bulk with the award: their own row refused in words, the rest awarded', async () => {
        const res = await certifyEnrollmentsBulk(ORG, ['e1', 'e2'], true, U.student, true);
        expect(res.results).toEqual([
            { enrollmentId: 'e1', refused: 'SELF_AWARD', words: 'Someone else awards your own certificate.' },
            { enrollmentId: 'e2', outcome: 'awarded' },
        ]);
        expect(enr('e1')).toMatchObject({ status: 'in_progress', awarded_at: null });
        expect(holdings().map((x) => x.user_id)).toEqual([U.student2]);
    });

    it('completed without the award: owed to the awarders less the completer and the learner; award_completed by the learner refused', async () => {
        await certifyAndComplete(ORG, 'e1', U.manager, false, false);
        expect(openOwed('academy_award_owed', 'e1').map((r) => r.user_id)).toEqual([U.manager2]);
        expect(await refusal(awardCompleted(ORG, 'e1', U.student, true))).toBe('SELF_AWARD');
        expect(holdings()).toEqual([]);
        expect(openOwed('academy_award_owed', 'e1').map((r) => r.user_id)).toEqual([U.manager2]);
        // Its resolve path unchanged: another awarder's award settles it.
        expect(await awardCompleted(ORG, 'e1', U.manager2, true)).toEqual({ marked: true });
        expect(openOwed('academy_award_owed', 'e1')).toEqual([]);
    });

    it('the record award, single and bulk: refused for oneself in words, nothing written', async () => {
        const { awardCertification, bulkAwardCertification } = await import('../lib/db/system');
        expect(await refusal(awardCertification(U.manager, 5, U.manager, ORG))).toBe('SELF_AWARD');
        expect(await refusal(bulkAwardCertification([U.student, U.manager], 5, U.manager, ORG))).toBe('SELF_AWARD');
        expect(holdings()).toEqual([]);
    });

    // "20" matched member 20 at the write (the row store compares as PostgREST casts) but slipped past the strict self
    // compare, so an awarder held their own certificate. A member is a whole number or nothing is read: refused in words,
    // 400, on the handlers and in the writers, single and bulk.
    it('the record award with the member sent as a numeric string: refused in words, nothing written, single and bulk', async () => {
        const { awardCertification, bulkAwardCertification } = await import('../lib/db/system');
        const { BadRequest } = await import('../api/actions/badRequest');
        const { adminActions } = await import('../api/actions/admin');
        const asWire = (id: number) => String(id) as unknown as number;
        for (const target of [U.manager, U.student]) {
            await expect(awardCertification(asWire(target), 5, U.manager, ORG)).rejects.toThrow(BadRequest);
            await expect(bulkAwardCertification([U.student2, asWire(target)], 5, U.manager, ORG)).rejects.toThrow(BadRequest);
            const payload = { certificationId: 5, userId: U.manager, organizationId: ORG };
            expect(() => adminActions['admin:award_certification']({ ...payload, targetUserId: asWire(target) })).toThrow(BadRequest);
            expect(() => adminActions['admin:bulk_grant_certification']({ ...payload, targetUserIds: [asWire(target)] })).toThrow(BadRequest);
        }
        expect(holdings()).toEqual([]);
        // The number is still awarded: the refusal is the string, not the member.
        await awardCertification(U.student, 5, U.manager, ORG);
        expect(holdings().map((x) => x.user_id)).toEqual([U.student]);
    });
});
