// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The run's facts: the answer, attendance, the nudge, Run it again
// =============================================================================
// The member answers for themselves on a dated run still to start; the run's instructors (or a Learning Manager) mark
// attendance with minutes beside present or late only, nudge the silent at most once a day (claim-first on
// `nudged_at`: two presses, one nudge), and run it again (title, place, capacity and live instructors; no date, no
// roster, closed). The implicit run of a self-paced course has no date and takes none of it. The REAL writers against
// the Academy row store.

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
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/db/system.js', () => ({ awardCertification: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, enrolment, rowsOf, ORG, S1, U } = await import('./fixtures/academyWorld');
const { confirmAttendance, setAttendance, nudgeUnconfirmed, cloneSession } = await import('../lib/db/academy/runs');
const { createSession, setSessionStatus, updateSession } = await import('../lib/db/academy');
const { RenderableDenial } = await import('../lib/errors');

const t = () => world.store.tables;
const run = () => t().academy_sessions[0];
const enr = (id: string) => t().academy_enrollments.find((e) => e.id === id)!;

async function refusal(p: Promise<unknown>): Promise<string> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected a refusal in words').toBeInstanceOf(RenderableDenial);
    return (err as InstanceType<typeof RenderableDenial>).clientCode;
}

beforeEach(() => {
    resetAcademyWorld();
    t().academy_enrollments.push(
        enrolment('e1', U.student, { status: 'enrolled', attendance: null }),
        enrolment('e2', U.student2, { status: 'enrolled', attendance: null }),
        enrolment('e-left', 57, { status: 'withdrawn', attendance: null }),
    );
    t().users.push({ id: 57, organization_id: ORG, role_id: 7, name: 'Member 57', deleted_at: null });
});

describe('the answer: the member\'s own, before the run starts', () => {
    it('"I\'ll be there" and "Can\'t make it" are written to their own enrolment, and can change', async () => {
        await confirmAttendance(ORG, S1, U.student, 'yes');
        expect(enr('e1')).toMatchObject({ rsvp: 'yes' });
        expect(typeof enr('e1').rsvp_at).toBe('string');
        await confirmAttendance(ORG, S1, U.student, 'no');
        expect(enr('e1').rsvp).toBe('no');
        expect(enr('e2').rsvp).toBeNull();
        expect(world.notifies).toEqual([]);
    });

    it('a member not on the run, or withdrawn from it, gets the one 404; a missing run the same', async () => {
        expect(await refusal(confirmAttendance(ORG, S1, U.manager, 'yes'))).toBe('RECORD_GONE');
        expect(await refusal(confirmAttendance(ORG, S1, 57, 'yes'))).toBe('RECORD_GONE');
        expect(await refusal(confirmAttendance(ORG, 's-missing', U.student, 'yes'))).toBe('RECORD_GONE');
    });

    it('closed once the run has started, on a cancelled run and on a self-paced course\'s run; a value not offered refused', async () => {
        expect(await refusal(confirmAttendance(ORG, S1, U.student, 'maybe'))).toBe('BAD_VALUE');
        run().status = 'in_progress';
        expect(await refusal(confirmAttendance(ORG, S1, U.student, 'yes'))).toBe('ANSWERS_CLOSED');
        run().status = 'cancelled';
        expect(await refusal(confirmAttendance(ORG, S1, U.student, 'yes'))).toBe('RUN_CANCELLED');
        run().status = 'in_progress';
        run().is_implicit = true;
        expect(await refusal(confirmAttendance(ORG, S1, U.student, 'yes'))).toBe('NO_DATE');
        expect(enr('e1').rsvp).toBeNull();
    });
});

describe('attendance: the run\'s holders mark it', () => {
    it('present, late, absent, excused; minutes beside present or late; null takes a mark back', async () => {
        const out = await setAttendance(ORG, S1, [
            { enrollmentId: 'e1', attendance: 'late', minutes: 45 },
            { enrollmentId: 'e2', attendance: 'excused' },
        ], U.instructor, false);
        expect(out).toEqual({ marked: 2, skipped: 0, own: 0 });
        expect(enr('e1')).toMatchObject({ attendance: 'late', present_minutes: 45, attendance_by: U.instructor });
        expect(enr('e2')).toMatchObject({ attendance: 'excused', present_minutes: null });
        await setAttendance(ORG, S1, [{ enrollmentId: 'e1', attendance: null }], U.instructor, false);
        expect(enr('e1')).toMatchObject({ attendance: null, attendance_at: null, attendance_by: null, present_minutes: null });
    });

    it('minutes beside absent or excused, outside 0 to 1,440, or not whole are refused whole, nothing written', async () => {
        for (const bad of [
            { enrollmentId: 'e1', attendance: 'absent', minutes: 10 },
            { enrollmentId: 'e1', attendance: 'excused', minutes: 0 },
            { enrollmentId: 'e1', attendance: null, minutes: 10 },
            { enrollmentId: 'e1', attendance: 'present', minutes: 1441 },
            { enrollmentId: 'e1', attendance: 'present', minutes: -1 },
            { enrollmentId: 'e1', attendance: 'present', minutes: 12.5 },
        ]) {
            const code = await refusal(setAttendance(ORG, S1, [{ enrollmentId: 'e2', attendance: 'present' }, bad], U.instructor, false));
            expect(code, JSON.stringify(bad)).toBe('MINUTES_BESIDE_PRESENT');
        }
        expect(await refusal(setAttendance(ORG, S1, [{ enrollmentId: 'e1', attendance: 'asleep' }], U.instructor, false))).toBe('BAD_VALUE');
        expect(await refusal(setAttendance(ORG, S1, Array.from({ length: 201 }, (_, i) => ({ enrollmentId: `e-${i}`, attendance: 'present' })), U.instructor, false))).toBe('TOO_MANY');
        expect(enr('e1').attendance).toBeNull();
        expect(enr('e2').attendance).toBeNull();
    });

    it('a withdrawn learner is left unmarked and counted; the implicit run and a cancelled run take none', async () => {
        expect(await setAttendance(ORG, S1, [{ enrollmentId: 'e-left', attendance: 'present' }, { enrollmentId: 'e1', attendance: 'present' }], U.instructor, false))
            .toEqual({ marked: 1, skipped: 1, own: 0 });
        expect(enr('e-left').attendance).toBeNull();
        run().status = 'cancelled';
        expect(await refusal(setAttendance(ORG, S1, [{ enrollmentId: 'e2', attendance: 'present' }], U.instructor, false))).toBe('RUN_CANCELLED');
        run().status = 'in_progress';
        run().is_implicit = true;
        expect(await refusal(setAttendance(ORG, S1, [{ enrollmentId: 'e2', attendance: 'present' }], U.instructor, false))).toBe('NO_DATE');
        expect(enr('e2').attendance).toBeNull();
    });

    it('someone who does not hold the run is refused in words (NOT_YOUR_RUN); a Learning Manager may', async () => {
        expect(await refusal(setAttendance(ORG, S1, [{ enrollmentId: 'e1', attendance: 'present' }], U.student2, false))).toBe('NOT_YOUR_RUN');
        expect(enr('e1').attendance).toBeNull();
        await setAttendance(ORG, S1, [{ enrollmentId: 'e1', attendance: 'present' }], U.manager, true);
        expect(enr('e1').attendance).toBe('present');
    });
});

describe('the nudge: the silent, once a day', () => {
    it('reaches only the learners still on the run who have not answered, never the actor', async () => {
        enr('e2').rsvp = 'no';
        expect(await nudgeUnconfirmed(ORG, S1, U.instructor, false)).toEqual({ nudged: 1 });
        expect(rowsOf('academy_run_nudge', S1).map((r) => r.user_id)).toEqual([U.student]);
        expect(rowsOf('academy_run_nudge', S1)[0]).toMatchObject({ kind: 'fyi', category: 'about_me' });
        expect(typeof run().nudged_at).toBe('string');
    });

    it('never reaches a Client or a member who is gone, silent on the run as they are', async () => {
        t().users.push({ id: 58, organization_id: ORG, role_id: 7, name: 'Member 58', deleted_at: new Date().toISOString() });
        t().academy_enrollments.push(
            enrolment('e-client', U.client, { status: 'enrolled', attendance: null }),
            enrolment('e-gone', 58, { status: 'enrolled', attendance: null }),
        );
        enr('e2').rsvp = 'no';
        expect(await nudgeUnconfirmed(ORG, S1, U.instructor, false)).toEqual({ nudged: 1 });
        expect(rowsOf('academy_run_nudge', S1).map((r) => r.user_id)).toEqual([U.student]);
    });

    it('claim-first: a second nudge within the day is refused (NUDGED) and tells nobody; a day on it nudges again', async () => {
        await nudgeUnconfirmed(ORG, S1, U.instructor, false);
        expect(await refusal(nudgeUnconfirmed(ORG, S1, U.manager, true))).toBe('NUDGED');
        expect(rowsOf('academy_run_nudge', S1)).toHaveLength(2);
        run().nudged_at = new Date(Date.now() - 24 * 60 * 60 * 1000 - 1000).toISOString();
        await nudgeUnconfirmed(ORG, S1, U.instructor, false);
        expect(rowsOf('academy_run_nudge', S1)).toHaveLength(4);
    });

    it('two instructors pressing at once nudge once', async () => {
        const both = await Promise.allSettled([nudgeUnconfirmed(ORG, S1, U.instructor, false), nudgeUnconfirmed(ORG, S1, U.manager, true)]);
        expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(rowsOf('academy_run_nudge', S1)).toHaveLength(2);
    });

    it('only a dated run still to start, and only by its holders', async () => {
        expect(await refusal(nudgeUnconfirmed(ORG, S1, U.student2, false))).toBe('NOT_YOUR_RUN');
        run().status = 'in_progress';
        expect(await refusal(nudgeUnconfirmed(ORG, S1, U.instructor, false))).toBe('ANSWERS_CLOSED');
        expect(world.notifies).toEqual([]);
    });
});

describe('Run it again', () => {
    beforeEach(() => {
        Object.assign(run(), { title: 'Run one', location: 'Port Olisar', capacity: 8, starts_at: '2099-01-01T10:00:00.000Z', ends_at: '2099-01-01T12:00:00.000Z' });
        t().academy_session_instructors.push({ id: 'si-gone', session_id: S1, user_id: 99 }, { id: 'si-client', session_id: S1, user_id: U.client });
    });

    it('copies the title, place, capacity and live instructors; no date, no roster, closed to enrolment', async () => {
        const made = await cloneSession(ORG, S1, U.manager, true);
        expect(made).toMatchObject({ title: 'Run one', location: 'Port Olisar', capacity: 8, startsAt: null, endsAt: null, enrollmentOpen: false, status: 'scheduled' });
        const row = t().academy_sessions.find((s) => s.id === made.id)!;
        expect(row).toMatchObject({ organization_id: ORG, course_id: run().course_id, created_by: U.manager });
        const copied = t().academy_session_instructors.filter((r) => r.session_id === made.id).map((r) => r.user_id).sort();
        expect(copied).toEqual([U.instructor, U.manager].sort());
        expect(t().academy_enrollments.filter((e) => e.session_id === made.id)).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it('refused for a self-paced course\'s run, a course no longer published, and someone who does not hold the run', async () => {
        expect(await refusal(cloneSession(ORG, S1, U.student, false))).toBe('NOT_YOUR_RUN');
        t().academy_courses[0].status = 'archived';
        expect(await refusal(cloneSession(ORG, S1, U.instructor, false))).toBe('COURSE_NOT_RUNNING');
        t().academy_courses[0].status = 'published';
        run().is_implicit = true;
        expect(await refusal(cloneSession(ORG, S1, U.instructor, false))).toBe('NO_DATE');
        expect(t().academy_sessions).toHaveLength(1);
    });
});

describe('Edit run: a run ends after it starts', () => {
    const START = '2026-09-19T18:30:00.000Z';
    const END = '2026-09-19T21:00:00.000Z';
    const edit = (input: Parameters<typeof updateSession>[4]) => updateSession(ORG, S1, U.instructor, false, input);

    it('the time not sent is judged as stored: neither half alone can put the end at or before the start, and nothing is written', async () => {
        Object.assign(run(), { starts_at: START, ends_at: END });
        expect(await refusal(edit({ endsAt: '2026-09-19T18:00:00.000Z' }))).toBe('RUN_ENDS_FIRST');
        expect(await refusal(edit({ endsAt: START }))).toBe('RUN_ENDS_FIRST');
        expect(await refusal(edit({ title: 'Moved', startsAt: '2026-09-19T22:00:00.000Z' }))).toBe('RUN_ENDS_FIRST');
        expect(await refusal(edit({ startsAt: END, endsAt: START }))).toBe('RUN_ENDS_FIRST');
        expect(run()).toMatchObject({ starts_at: START, ends_at: END, title: 'Run one' });
    });

    it('both moved together, either cleared, or a place and seats alone, are saved', async () => {
        Object.assign(run(), { starts_at: START, ends_at: END });
        await edit({ startsAt: '2026-09-26T18:30:00.000Z', endsAt: '2026-09-26T21:00:00.000Z' });
        expect(run()).toMatchObject({ starts_at: '2026-09-26T18:30:00.000Z', ends_at: '2026-09-26T21:00:00.000Z' });
        await edit({ endsAt: null });
        expect(run().ends_at).toBeNull();
        await edit({ location: 'Port Olisar', capacity: 12 });
        expect(run()).toMatchObject({ location: 'Port Olisar', capacity: 12, starts_at: '2026-09-26T18:30:00.000Z' });
    });

    it('a new run is held to it too', async () => {
        const before = t().academy_sessions.length;
        expect(await refusal(createSession(ORG, run().course_id as string, U.instructor, true, { title: 'Run two', startsAt: END, endsAt: START }))).toBe('RUN_ENDS_FIRST');
        expect(t().academy_sessions).toHaveLength(before);
    });
});

describe('a cancelled run tells everyone still on it', () => {
    const told = () => rowsOf('academy_run_cancelled');

    it('the enrolled and the in-progress, once each, by the course alone and in the bell only; never the withdrawn, the finished, a Client or the canceller', async () => {
        t().academy_enrollments[1].status = 'in_progress';
        t().academy_enrollments.push(
            enrolment('e-client', U.client, { status: 'enrolled' }), enrolment('e-self', U.instructor, { status: 'enrolled' }),
            enrolment('e-done', U.manager2, { status: 'completed' }), enrolment('e-other', U.manager, { status: 'enrolled', session_id: 's-other' }),
        );
        await setSessionStatus(ORG, S1, 'cancelled', U.instructor, false);
        expect(told().map((r) => r.user_id).sort()).toEqual([U.student, U.student2]);
        const sent = world.notifies.filter((n) => n.type === 'academy_run_cancelled');
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ kind: 'fyi', category: 'about_me', push: false, sourceId: S1, title: 'Run cancelled', body: 'Your run of Field Medicine was cancelled.' });
    });

    it('starting or finishing a run tells nobody it was cancelled, and a roster that cannot be read never undoes the cancel', async () => {
        await setSessionStatus(ORG, S1, 'in_progress', U.instructor, false);
        expect(told()).toEqual([]);
        world.store.fail = (c) => (c.table === 'academy_enrollments' ? { code: 'XX000', message: 'down' } : null);
        await setSessionStatus(ORG, S1, 'cancelled', U.instructor, false);
        expect(run().status).toBe('cancelled');
        expect(told()).toEqual([]);
    });
});
