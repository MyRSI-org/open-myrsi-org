// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Academy clock's two-hour reminder (lib/db/academy/clock.ts)
// =============================================================================
// The cron lease fails open, so two replicas can run one tick. The reminder is claim-first on
// academy_sessions.reminded_at: two replicas that BOTH read the run as due (forced here: each waits at the Client-role
// placement, between its read and its claim, until the other has read) tell its roster ONCE and log one line. A run
// whose start has passed is never reminded late; a withdrawn learner and a Client are never told. The REAL clock and
// notices module against the row store (tests/fixtures/academyWorld.ts).

const h = vi.hoisted(() => ({
    orgs: [] as string[] | Error,
    rolesPlaced: true,
    barrier: null as null | (() => Promise<void>),
    lines: [] as unknown[],
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/common')>()),
        ...w.commonOverrides(),
        getSystemRoles: async () => {
            if (h.barrier) await h.barrier();
            return h.rolesPlaced ? { client: { id: w.CLIENT_ROLE }, member: { id: w.MEMBER_ROLE } } : {};
        },
    };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/sweeps/orgGate', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/sweeps/orgGate')>()),
    listModuleOrgs: async (moduleKey: string) => {
        expect(moduleKey).toBe('academy');
        if (h.orgs instanceof Error) throw h.orgs;
        return h.orgs;
    },
}));
vi.mock('../lib/db/sweeps/log', () => ({
    recordSweepActions: async (lines: unknown[]) => { h.lines.push(...lines); return { written: lines.length }; },
}));
vi.mock('../lib/db/system.js', () => ({ awardCertification: async () => undefined }));

const { resetAcademyWorld, world, rowsOf, enrolment, ORG, S1, U, COURSE_TITLE } = await import('./fixtures/academyWorld');
const { runAcademyClock } = await import('../lib/db/academy/clock');
const { updateSession } = await import('../lib/db/academy');

const NOW = Date.parse('2026-10-20T12:00:00.000Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const run = () => world.store.tables.academy_sessions[0];

beforeEach(() => {
    resetAcademyWorld();
    h.orgs = [ORG];
    h.rolesPlaced = true;
    h.barrier = null;
    h.lines = [];
    run().starts_at = at(90);
    world.store.tables.academy_enrollments.push(
        enrolment('e1', U.student, { status: 'enrolled', rsvp: 'yes' }),
        enrolment('e2', U.student2, { status: 'in_progress' }),
        enrolment('e3', U.manager, { status: 'withdrawn', rsvp: 'yes' }),
        enrolment('e4', U.client, { status: 'enrolled', rsvp: 'yes' }),
    );
});

/** Both replicas must have read the run as due before either claims it. */
function bothReadFirst(): void {
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.barrier = () => { arrived += 1; if (arrived >= 2) release(); return gate; };
}

describe('two replicas, one notice', () => {
    it('both read the run as due; only the claim\'s winner tells, once, and logs one line', async () => {
        bothReadFirst();
        const [a, b] = await Promise.all([runAcademyClock(NOW), runAcademyClock(NOW)]);
        expect(a.reminded + b.reminded).toBe(1);
        expect(rowsOf('academy_run_soon').map((r) => r.user_id).sort((x, y) => (x as number) - (y as number)))
            .toEqual([U.instructor, U.student, U.student2]);
        expect(run().reminded_at).toBe(new Date(NOW).toISOString());
        expect(h.lines).toEqual([{ organizationId: ORG, job: 'academy_clock', subject: 'academy_sessions', recordId: null, outcome: 'told', count: 1 }]);
    });

    it('a later tick reminds nobody again', async () => {
        await runAcademyClock(NOW);
        await runAcademyClock(NOW + 5 * 60_000);
        expect(rowsOf('academy_run_soon')).toHaveLength(3);
    });
});

describe('never late, never early', () => {
    it('a run whose start has passed unreminded is never reminded (and never stamped)', async () => {
        run().starts_at = at(-1);
        const r = await runAcademyClock(NOW);
        expect(r.reminded).toBe(0);
        expect(rowsOf('academy_run_soon')).toEqual([]);
        expect(run().reminded_at).toBeNull();
    });

    it('the claim repeats the rule: a run whose start moved behind now after the read is not claimed', async () => {
        // Between the read and the claim (the Client-role placement), the run is re-timed to a start already passed.
        h.barrier = async () => { run().starts_at = at(-1); };
        const r = await runAcademyClock(NOW);
        expect(r.reminded).toBe(0);
        expect(run().reminded_at).toBeNull();
        expect(rowsOf('academy_run_soon')).toEqual([]);
    });

    it('runs whose start passed unreminded never crowd a due run out of the batch', async () => {
        const { ACADEMY_CLOCK_BATCH } = await import('../lib/db/academy/clock');
        for (let i = 0; i < ACADEMY_CLOCK_BATCH; i++) {
            world.store.tables.academy_sessions.push({ ...run(), id: `late-${String(i).padStart(3, '0')}`, starts_at: at(-60 - i) });
        }
        const r = await runAcademyClock(NOW);
        expect(r.reminded).toBe(1);
        expect(run().reminded_at).toBe(new Date(NOW).toISOString());
    });

    it('a run more than two hours out waits', async () => {
        run().starts_at = at(121);
        await runAcademyClock(NOW);
        expect(rowsOf('academy_run_soon')).toEqual([]);
        expect(run().reminded_at).toBeNull();
    });

    it('a reminded run moved to a new start is reminded again for it; an edit that keeps the start re-arms nothing', async () => {
        await runAcademyClock(NOW);
        expect(rowsOf('academy_run_soon')).toHaveLength(3);
        // Saved again with the same instant written another way, and a new title: still reminded, nobody told twice.
        await updateSession(ORG, S1, U.manager, true, { title: 'Run one, room B', startsAt: at(90).replace('.000Z', '+00:00') });
        expect(run().reminded_at).toBe(new Date(NOW).toISOString());
        await runAcademyClock(NOW + 5 * 60_000);
        expect(rowsOf('academy_run_soon')).toHaveLength(3);
        // Postponed by a day: the stamps clear, and the next day's window reminds the new start, once.
        run().nudged_at = new Date(NOW).toISOString();
        await updateSession(ORG, S1, U.manager, true, { startsAt: at(90 + 24 * 60) });
        expect(run().reminded_at).toBeNull();
        expect(run().nudged_at).toBeNull();
        const nextDay = await runAcademyClock(NOW + 24 * 60 * 60_000);
        expect(nextDay.reminded).toBe(1);
        expect(rowsOf('academy_run_soon')).toHaveLength(6);
    });

    it('a cancelled run, or a self-paced pool, is never reminded', async () => {
        run().status = 'cancelled';
        world.store.tables.academy_sessions.push({ ...run(), id: 'pool', status: 'scheduled', is_implicit: true });
        await runAcademyClock(NOW);
        expect(rowsOf('academy_run_soon')).toEqual([]);
    });
});

describe('who is told', () => {
    it('never a withdrawn learner and never a Client; the instructors hear the count confirmed', async () => {
        await runAcademyClock(NOW);
        const learners = rowsOf('academy_run_soon').filter((r) => r.category === 'about_me').map((r) => r.user_id);
        expect(learners.sort()).toEqual([U.student, U.student2].sort());
        const staff = rowsOf('academy_run_soon').filter((r) => r.category === 'work');
        expect(staff.map((r) => r.user_id)).toEqual([U.instructor]);
        expect(staff[0].body).toBe(`${COURSE_TITLE} starts within two hours. 1 of 2 confirmed.`);
        expect(learners).not.toContain(U.manager);
        expect(learners).not.toContain(U.client);
    });

    it('an org whose eligibility cannot be read claims nothing', async () => {
        h.orgs = new Error('gate unreadable');
        const r = await runAcademyClock(NOW);
        expect(r.failed).toBe(true);
        expect(run().reminded_at).toBeNull();
    });

    it('an org whose Client role cannot be placed is not claimed this tick (its reminder waits)', async () => {
        h.rolesPlaced = false;
        const r = await runAcademyClock(NOW);
        expect(r.failed).toBe(true);
        expect(run().reminded_at).toBeNull();
        expect(rowsOf('academy_run_soon')).toEqual([]);
    });

    it('an org the gate leaves out (Academy off, suspended, locked) is never read', async () => {
        h.orgs = [];
        await runAcademyClock(NOW);
        expect(world.store.calls.filter((c) => c.table === 'academy_sessions')).toEqual([]);
    });
});
