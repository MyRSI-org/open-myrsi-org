import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The course workspace: a staff record (the kit PageBar, crumbs only, Courses › the course, its stage chip), three phases
// Build · Run · Record, the address naming the phase and the course's stage deciding it when the address does not. Run is
// "locked until published", said, never greyed. The phase gates writes: in review nothing is editable and the frozen line
// says so, for authors and managers alike; the decision bar (Publish, Return with a note) is drawn for a decider alone. A
// viewer the reader sends no staff side is not this course's staff: the address becomes the course's page. Run: its runs,
// Run it again for whoever holds the run, New run on a published course. Record: who passed, exact or Unavailable in words.
// A draft opened as a course page by its staff opens the workspace instead of an empty Next intakes card.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    course: null as unknown,
    run: null as unknown,
    fail: null as null | number,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    replaceAcademy: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
    readGate: null as null | Promise<void>,
    perms: new Set<string>(['academy:view', 'academy:instruct']),
    data: {} as Record<string, unknown>,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    refreshRoster: vi.fn(async () => {}),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.readGate) await h.readGate;
            if (h.fail !== null) throw Object.assign(new Error('down'), { status: h.fail });
            // People in flight reads the hidden run itself.
            if (subset.startsWith('academy_run&') && h.run !== null) return structuredClone({ academyRun: h.run });
            return structuredClone({ academyCourse: h.course });
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy, replaceAcademy: h.replaceAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, certifications: [], specializationTags: [], ...h.data }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ rosterState: h.rosterState, refreshRoster: h.refreshRoster }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import CourseWorkspace from '../components/views/academy/workspace/CourseWorkspace';
import CoursePage from '../components/views/academy/course/CoursePage';

const C = '00000000-0000-4000-8000-0000000000c1';
const R1 = '00000000-0000-4000-8000-0000000000a1';
const R2 = '00000000-0000-4000-8000-0000000000a2';
const R3 = '00000000-0000-4000-8000-0000000000a3';
const ok = <T,>(data: T) => ({ state: 'ok', data });
const meta = (n: number, cap = 50) => ({ cap, returned: n, saturated: n >= cap, oldestIncludedAt: null });
const PASS = [
    { key: 'lessons', state: 'pass' }, { key: 'competency', state: 'pass' }, { key: 'instructor', state: 'pass' },
    { key: 'linked', state: 'pass' }, { key: 'certificate', state: 'pass' },
];
const run = (id: string, more: Record<string, unknown> = {}) => ({
    id, title: 'Intake 4', courseId: C, courseTitle: 'Medic I', status: 'scheduled', startsAt: '2099-09-19T14:00:00.000Z', endsAt: null,
    location: 'Port Olisar', capacity: 12, taken: 6, held: true, ...more,
});

function course(more: Record<string, unknown> = {}, staff: Record<string, unknown> = {}) {
    return {
        id: C, title: 'Medic I', description: null, icon: null, imageUrl: null, status: 'draft', delivery: 'cohort', access: 'open',
        duration: { kind: 'summed', minutes: 160 },
        award: ok({ certificate: { id: 9, name: 'Field Medic' }, holders: 41, positions: [] }),
        requirements: { unit: null, minRank: null, items: [], remedies: [] },
        intakes: [], intakesOpen: 0,
        outline: [{ id: 1, title: 'Triage under fire', lessons: [{ id: 11, title: 'Reading the scene', minutes: 12 }] }],
        competencies: [{ id: 31, title: 'Stabilises a casualty unaided', description: null, required: true }],
        taughtBy: ok([]), you: ok({ enrolment: null, asked: [], watching: false, selfPaced: null }),
        staff: {
            build: {
                links: [{ lessonId: 11, outcomeIds: [31] }], checks: PASS,
                settings: { unitId: null, minRankId: null, certificationId: 9, instructors: [{ id: 55, name: 'Kell Varen', avatarUrl: null }] },
                reviews: { rows: [], meta: meta(0, 20), next: null },
            },
            runs: { rows: [], meta: meta(0), next: null },
            record: ok({ inFlight: 0, completed: 0, notAwarded: 0, withdrawn: 0 }),
            ...staff,
        },
        ...more,
    };
}
/** The controls of a role, less the outline's module folds (disclosures, aria-expanded: reading, not editing). */
const editControls = (el: HTMLElement, role: string) => within(el).queryAllByRole(role).filter((b) => !b.hasAttribute('aria-expanded'));
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading this course' })).toBeNull());
const phaseTabs = () => within(screen.getByRole('tablist', { name: 'Course phases' })).getAllByRole('tab');

beforeEach(() => {
    h.course = course();
    h.run = null;
    h.readGate = null;
    h.fail = null;
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.openAcademy.mockReset();
    h.replaceAcademy.mockReset();
    h.addToast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.perms = new Set(['academy:view', 'academy:instruct']);
    h.data = {};
    h.rosterState = 'loaded';
    h.refreshRoster.mockClear();
});

describe('the frame', () => {
    it('a record page: crumbs only (Courses › the course), the stage chip, the facts, who teaches it; three phases', async () => {
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(h.reads).toEqual([`academy_course&id=${C}`]);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Medic I');
        expect(screen.getByText('Courses')).toBeInTheDocument();
        expect(screen.getByTestId('workspace-stage')).toHaveTextContent('Draft');
        expect(screen.getByTestId('workspace-facts')).toHaveTextContent('Cohort');
        expect(screen.getByTestId('workspace-facts')).toHaveTextContent('Anyone can take a seat');
        expect(screen.getByTestId('workspace-facts')).toHaveTextContent('Awards Field Medic');
        expect(screen.getByTestId('workspace-teachers')).toHaveTextContent('Kell Varen');
        expect(phaseTabs().map((t) => t.textContent)).toEqual(['Build5 of 5', 'Runlocked until published', 'Record']);
        await act(async () => { fireEvent.click(screen.getByText('Courses')); });
        expect(h.openAcademy).toHaveBeenCalledWith('courses');
    });

    it('the stage decides the phase when the address names none; the address wins when it does; a tab is the phase\'s address', async () => {
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('course-workspace')).toHaveAttribute('data-phase', 'build');
        h.course = course({ status: 'published' }, { runs: { rows: [run(R1)], meta: meta(1), next: null } });
        const r2 = render(<CourseWorkspace id={C} />);
        await settle();
        expect(r2.container.querySelector('[data-phase]')).toHaveAttribute('data-phase', 'run');
        r2.unmount();
        h.course = course({ status: 'archived' });
        const r3 = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(r3.container.querySelector('[data-phase]')).toHaveAttribute('data-phase', 'build');
        await act(async () => { within(r3.container).getByRole('tab', { name: 'Record' }).click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'record' } });
    });

    it('Run before publishing is locked, in words on its tab and in its body, never greyed', async () => {
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        const runTab = screen.getByRole('tab', { name: /Run/ });
        expect(runTab).not.toBeDisabled();
        expect(runTab).not.toHaveAttribute('aria-disabled', 'true');
        expect(screen.getByTestId('run-locked')).toHaveTextContent('Locked until this course is published.');
        expect(screen.queryByTestId('new-run')).toBeNull();
    });

    it('a viewer the reader sends no staff side is not its staff: the address becomes the course\'s page', async () => {
        const { staff: _staff, ...memberView } = course({ status: 'published' }) as Record<string, unknown>;
        h.course = memberView;
        render(<CourseWorkspace id={C} phase="build" />);
        await waitFor(() => expect(h.replaceAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C } }));
        expect(screen.queryByTestId('course-workspace')).toBeNull();
    });

    it('the ONE 404 says so; a failed read is Unavailable with Try again; a staff side not in its shape is a failed read', async () => {
        h.fail = 404;
        const r = render(<CourseWorkspace id={C} />);
        await waitFor(() => expect(screen.getByTestId('academy-record-gone')).toHaveTextContent('That is no longer available.'));
        r.unmount();
        h.fail = null;
        h.course = course({}, { runs: { rows: [{ id: R1 }], meta: meta(1), next: null } });
        render(<CourseWorkspace id={C} />);
        await waitFor(() => expect(screen.getByTestId('academy-record-unavailable')).toBeInTheDocument());
    });

    it('every card header on the workspace is the accent', async () => {
        render(<CourseWorkspace id={C} />);
        await settle();
        const heads = screen.getAllByRole('heading', { level: 2 });
        expect(heads.length).toBeGreaterThan(0);
        for (const hd of heads) expect(hd.className).toMatch(/\btext-accent\b/);
    });
});

describe('the phase gates writes; the decision is a decider\'s', () => {
    it('a draft that passes its checks offers Submit for review to its staff; one that fails says it is not ready and offers nothing', async () => {
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('state-draft')).toHaveTextContent('Ready to submit');
        await act(async () => { screen.getByTestId('submit-course').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:submit_course', { courseId: C });
        r.unmount();
        h.course = course({}, { build: { ...(course().staff.build), checks: [...PASS.slice(0, 3), { key: 'linked', state: 'fail', unlinked: ['Reading the scene'] }, PASS[4]] } });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('state-draft')).toHaveTextContent('Not ready to submit');
        expect(screen.queryByTestId('submit-course')).toBeNull();
        const failing = screen.getAllByTestId('publish-check').find((c) => c.getAttribute('data-check') === 'linked')!;
        expect(failing).toHaveTextContent('Every lesson must teach a competency (Reading the scene)');
    });

    it('in review, an author: the frozen line, no decision bar, no Submit and no edit control on Build', async () => {
        h.course = course({ status: 'pending_approval' });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('workspace-stage')).toHaveTextContent('In review');
        expect(screen.getByTestId('state-review')).toHaveTextContent('Waiting on a Learning Manager');
        // Sweep: the waiting box's title is in its warn hue, never plain ink.
        expect(within(screen.getByTestId('state-review')).getByTestId('state-title')).toHaveClass('text-warn');
        expect(screen.getByTestId('frozen-line')).toHaveTextContent('Editing is frozen until a Learning Manager decides.');
        expect(screen.queryByTestId('decision-bar')).toBeNull();
        expect(screen.queryByTestId('submit-course')).toBeNull();
        const build = screen.getByTestId('build-phase');
        expect(build).toHaveAttribute('data-editable', 'false');
        expect(editControls(build, 'button')).toEqual([]);
        expect(within(build).queryAllByRole('textbox')).toEqual([]);
    });

    it('in review, a Learning Manager: the frozen line too, and the decision bar: Publish, Return with a note (the note required)', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.course = course({ status: 'pending_approval' });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('frozen-line')).toBeInTheDocument();
        const bar = within(screen.getByTestId('decision-bar'));
        await act(async () => { bar.getByRole('button', { name: 'Publish' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:approve_course', { courseId: C });
        await act(async () => { bar.getByRole('button', { name: 'Return with a note' }).click(); });
        fireEvent.change(screen.getByTestId('return-note'), { target: { value: '   ' } });
        await act(async () => { screen.getByTestId('return-confirm').click(); });
        expect(h.rpc).not.toHaveBeenCalledWith('academy:reject_course', expect.anything());
        expect(screen.getByText('Tell the authors what to change.')).toBeInTheDocument();
        expect(screen.getByTestId('return-note')).toHaveAttribute('data-capture', 'classified');
        fireEvent.change(screen.getByTestId('return-note'), { target: { value: ' Split module 2. ' } });
        await act(async () => { screen.getByTestId('return-confirm').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:reject_course', { courseId: C, note: 'Split module 2.' });
    });

    it('a decider is not drawn Publish while a check fails: the same five refuse both paths', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.course = course({ status: 'pending_approval' }, { build: { ...(course().staff.build), checks: [...PASS.slice(0, 4), { key: 'certificate', state: 'fail' }] } });
        render(<CourseWorkspace id={C} />);
        await settle();
        const bar = within(screen.getByTestId('decision-bar'));
        expect(bar.queryByRole('button', { name: 'Publish' })).toBeNull();
        expect(bar.getByRole('button', { name: 'Return with a note' })).toBeInTheDocument();
    });

    it('a published course draws no decision bar, even for a Learning Manager', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.course = course({ status: 'published' });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.queryByTestId('decision-bar')).toBeNull();
        expect(screen.queryByTestId('state-review')).toBeNull();
        expect(screen.getByTestId('build-phase')).toHaveAttribute('data-editable', 'true');
    });

});

describe('Run and Record', () => {
    it('Run: the runs still to finish, Run it again only for a run the viewer holds, New run on a published course', async () => {
        h.course = course({ status: 'published' }, {
            runs: { rows: [run(R1), run(R2, { title: 'Intake 3', held: false }), run(R3, { title: 'Intake 2', status: 'completed' })], meta: meta(3), next: null },
        });
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        const rows = screen.getAllByTestId('run-row');
        expect(rows.map((r) => within(r).getByRole('button', { name: /Intake/ }).textContent)).toEqual([
            expect.stringContaining('Intake 4'), expect.stringContaining('Intake 3'),
        ]);
        expect(within(rows[0]).getByTestId('run-again')).toBeInTheDocument();
        expect(within(rows[1]).queryByTestId('run-again')).toBeNull();
        expect(rows[0]).toHaveTextContent('6 of 12 seats');
        await act(async () => { within(rows[0]).getByTestId('run-again').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:clone_session', { sessionId: R1 });
        await act(async () => { fireEvent.click(within(rows[1]).getByRole('button', { name: /Intake 3/ })); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'run', id: R2 } });
        expect(screen.getByTestId('new-run')).toBeInTheDocument();
    });

    it('a Learning Manager runs any run again', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.course = course({ status: 'published' }, { runs: { rows: [run(R2, { held: false })], meta: meta(1), next: null } });
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        expect(screen.getByTestId('run-again')).toBeInTheDocument();
    });

    it('New run: a name required, the end after the start, then create_session', async () => {
        h.course = course({ status: 'published' });
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        await act(async () => { screen.getByTestId('new-run').click(); });
        const form = within(screen.getByTestId('new-run-form'));
        fireEvent.change(form.getByRole('textbox', { name: /Name/ }), { target: { value: 'Intake 5' } });
        fireEvent.change(form.getByLabelText('Starts'), { target: { value: '2099-09-19T19:00' } });
        fireEvent.change(form.getByLabelText('Ends'), { target: { value: '2099-09-19T18:00' } });
        await act(async () => { screen.getByTestId('new-run-schedule').click(); });
        expect(screen.getByText('It ends after it starts.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(form.getByLabelText('Ends'), { target: { value: '2099-09-19T21:00' } });
        await act(async () => { screen.getByTestId('new-run-schedule').click(); });
        // The viewer's zone (UTC here), never the device's.
        expect(h.rpc).toHaveBeenCalledWith('academy:create_session', expect.objectContaining({
            courseId: C, title: 'Intake 5', startsAt: new Date('2099-09-19T19:00Z').toISOString(), endsAt: new Date('2099-09-19T21:00Z').toISOString(), capacity: null,
        }));
        // Lane 1: the new run lands in Runs on screen (the course read again), so no "Run scheduled" toast.
        await waitFor(() => expect(h.reads.length).toBeGreaterThan(1));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it("New run reads its times on the clock the run's page shows (the viewer's zone), not the device's", async () => {
        h.fmt.prefs.timezone = 'Asia/Tokyo';
        try {
            h.course = course({ status: 'published' });
            render(<CourseWorkspace id={C} phase="run" />);
            await settle();
            await act(async () => { screen.getByTestId('new-run').click(); });
            const form = within(screen.getByTestId('new-run-form'));
            fireEvent.change(form.getByRole('textbox', { name: /Name/ }), { target: { value: 'Intake 5' } });
            fireEvent.change(form.getByLabelText('Starts'), { target: { value: '2099-09-19T19:00' } });
            await act(async () => { screen.getByTestId('new-run-schedule').click(); });
            expect(h.rpc).toHaveBeenCalledWith('academy:create_session', expect.objectContaining({ startsAt: '2099-09-19T10:00:00.000Z' }));
        } finally {
            h.fmt.prefs.timezone = 'UTC';
        }
    });

    it('a self-paced course has no runs: People in flight reads its hidden run, Assess them its verdict grid', async () => {
        h.course = course({ status: 'published', delivery: 'self_paced' }, { record: ok({ inFlight: 3, completed: 1, notAwarded: 0, withdrawn: 0 }), hiddenRun: R1 });
        h.run = {
            id: R1, title: 'Self-paced', courseId: C, courseTitle: 'Medic I', delivery: 'self_paced', status: 'scheduled', isImplicit: true,
            startsAt: null, endsAt: null, location: null, capacity: null, enrolmentOpen: true, held: true, instructors: [],
            counts: { taken: 3, confirmed: 0, declined: 0, silent: 3, present: 0, late: 0, absent: 0, excused: 0, verdictsRecorded: 0, verdictsTotal: 3 },
            competencies: [], roster: { rows: [], meta: meta(0, 200), next: null },
        };
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        expect(screen.queryByTestId('new-run')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('people-in-flight')).toHaveTextContent('3'));
        expect(h.reads).toContain(`academy_run&id=${R1}`);
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { screen.getByTestId('in-flight-assess').click(); });
        // The grid, from the same read: this course judges nothing, and says so; no v15 body, no second read.
        await waitFor(() => expect(screen.getByTestId('grid-no-competencies')).toBeInTheDocument());
        expect(screen.queryByTestId('v15-roster')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('Record: who passed, exact; Unavailable in words, never a 0, when it could not be read; past runs open their run', async () => {
        h.course = course({ status: 'published' }, {
            runs: { rows: [run(R3, { title: 'Intake 2', status: 'completed' })], meta: meta(1), next: null },
            record: ok({ inFlight: 2, completed: 14, notAwarded: 1, withdrawn: 3 }),
        });
        const r = render(<CourseWorkspace id={C} phase="record" />);
        await settle();
        const counts = screen.getByTestId('record-counts');
        expect(counts).toHaveTextContent('Completed');
        expect(counts).toHaveTextContent('14');
        expect(counts).toHaveTextContent('Not awarded');
        await act(async () => { fireEvent.click(within(screen.getByTestId('past-run')).getByRole('button')); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'run', id: R3 } });
        r.unmount();
        h.course = course({ status: 'published' }, { record: { state: 'unavailable' } });
        render(<CourseWorkspace id={C} phase="record" />);
        await settle();
        expect(screen.queryByTestId('record-counts')).toBeNull();
        expect(screen.getByTestId('record-counts-unavailable')).toHaveTextContent("Couldn't read who passed.");
    });
});

describe('\'s left defect: staff open the workspace', () => {
    it('a draft opened as a course page by its staff becomes its workspace on Build; nothing of the member page is drawn', async () => {
        render(<CoursePage id={C} />);
        await waitFor(() => expect(h.replaceAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'build' } }));
        expect(screen.queryByText('Next intakes')).toBeNull();
        expect(screen.queryByTestId('course-page')).toBeNull();
    });

    it('a published course stays its page for its staff, with the way to the workspace; a member is offered none', async () => {
        h.course = course({ status: 'published' });
        const r = render(<CoursePage id={C} />);
        await waitFor(() => expect(screen.getByTestId('course-page')).toBeInTheDocument());
        expect(h.replaceAcademy).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(screen.getByTestId('course-open-workspace')); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'run' } });
        r.unmount();
        const { staff: _staff, ...memberView } = course({ status: 'published' }) as Record<string, unknown>;
        h.course = memberView;
        render(<CoursePage id={C} />);
        await waitFor(() => expect(screen.getByTestId('course-page')).toBeInTheDocument());
        expect(screen.queryByTestId('course-open-workspace')).toBeNull();
    });
});

describe('Build: the setup card, one line each', () => {
    const MANAGER = ['academy:view', 'academy:manage'];
    const buildOf = () => screen.getByTestId('build-phase');
    const lineOf = (k: string) => screen.getAllByTestId('setup-line').find((l) => l.getAttribute('data-line') === k)!;
    const howItRuns = () => lineOf('delivery');
    const openLine = async (k: string) => { await act(async () => { fireEvent.click(screen.getByTestId(`setup-open-${k}`)); }); };

    it('how it runs opens in place for a manager only; anyone else reads it on its line', async () => {
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('setup-open-delivery')).toBeNull();
        expect(within(howItRuns()).queryAllByRole('radio')).toEqual([]);
        expect(screen.getByTestId('delivery-value')).toHaveTextContent('Together, on a date');
        r.unmount();
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('delivery-cards')).toBeNull();
        await openLine('delivery');
        expect(screen.getByTestId('setup-open-delivery')).toHaveAttribute('aria-expanded', 'true');
        const cards = within(screen.getByTestId('delivery-cards')).getAllByRole('radio');
        expect(cards).toHaveLength(3);
        expect(within(howItRuns()).getByRole('radio', { name: /Together, on a date/ })).toBeChecked();
        expect(screen.queryByTestId('delivery-lock')).toBeNull();
    });

    it('after the first enrolment the line does not open and the lock says why', async () => {
        h.perms = new Set(MANAGER);
        h.course = course({}, { record: ok({ inFlight: 0, completed: 0, notAwarded: 0, withdrawn: 1 }) });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('setup-open-delivery')).toBeNull();
        expect(screen.queryByTestId('delivery-cards')).toBeNull();
        expect(screen.getByTestId('delivery-lock')).toHaveTextContent('People have enrolled, so how this course runs is locked.');
        expect(screen.getByTestId('delivery-value')).toHaveTextContent('Together, on a date');
    });

    it('a change is asked in place under the cards, saying who can get on it stays; the write is the delivery alone; the line closes', async () => {
        h.perms = new Set(MANAGER);
        h.course = course({ access: 'gated' });
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('delivery');
        await act(async () => { fireEvent.click(within(howItRuns()).getByRole('radio', { name: /Alone, any time/ })); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        const ask = screen.getByTestId('delivery-ask');
        expect(within(ask).getByTestId('delivery-access-stays')).toHaveTextContent('Who can get on it stays: We pick who goes on it.');
        await act(async () => { within(ask).getByRole('button', { name: 'Change it' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:set_course_delivery', { courseId: C, delivery: 'self_paced' });
        expect(h.rpc.mock.calls.some(([a]) => a === 'academy:set_course_access')).toBe(false);
        expect(howItRuns()).toHaveAttribute('data-open', 'false');
    });

    it('Keep it as it is takes the choice back without a write', async () => {
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('delivery');
        await act(async () => { fireEvent.click(within(howItRuns()).getByRole('radio', { name: /Alone, any time/ })); });
        await act(async () => { within(screen.getByTestId('delivery-ask')).getByRole('button', { name: 'Keep it as it is' }).click(); });
        expect(screen.queryByTestId('delivery-ask')).toBeNull();
        expect(within(howItRuns()).getByRole('radio', { name: /Together, on a date/ })).toBeChecked();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('an assessment with modules is refused in the ask, in the server\'s words, with nothing to confirm', async () => {
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('delivery');
        await act(async () => { fireEvent.click(within(howItRuns()).getByRole('radio', { name: /Just an assessment/ })); });
        expect(screen.getByTestId('delivery-access-stays')).toHaveTextContent('Who can get on it stays: Anyone can take a seat.');
        expect(screen.getByTestId('delivery-problem')).toHaveTextContent('An assessment has no lessons. Remove the modules first.');
        expect(within(screen.getByTestId('delivery-ask')).queryByRole('button', { name: 'Change it' })).toBeNull();
    });

    it('in review nothing on Build is an edit control and no setup line opens, even for a manager who may also award', async () => {
        h.perms = new Set([...MANAGER, 'admin:award:certification']);
        h.course = course({ status: 'pending_approval' });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('decision-bar')).toBeInTheDocument();
        const build = buildOf();
        for (const role of ['button', 'radio', 'combobox', 'textbox', 'checkbox']) expect(editControls(build, role)).toEqual([]);
        expect(within(build).queryAllByTestId(/^setup-open-/)).toEqual([]);
        expect(build.querySelectorAll('[draggable="true"]')).toHaveLength(0);
        expect(screen.getByTestId('delivery-value')).toBeInTheDocument();
        expect(screen.getByTestId('access-value')).toHaveTextContent('Anyone can take a seat');
        expect(screen.queryByTestId('archive')).toBeNull();
        expect(screen.queryByTestId('details-fields')).toBeNull();
    });

    it('who can get on it: the two answers in place for a manager, a tap saves and closes the line; read on its line for anyone else', async () => {
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('setup-open-access')).toBeNull();
        r.unmount();
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('access');
        await act(async () => { fireEvent.click(within(screen.getByTestId('access-cards')).getByRole('radio', { name: /We pick who goes on it/ })); });
        expect(h.rpc).toHaveBeenCalledWith('academy:set_course_access', { courseId: C, access: 'gated' });
        expect(lineOf('access')).toHaveAttribute('data-open', 'false');
    });

    it('what it awards opens only for a manager who can award; a pick saves', async () => {
        h.data = { certifications: [{ id: 9, name: 'Field Medic' }, { id: 10, name: 'Combat Medic' }] };
        h.perms = new Set(MANAGER);
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('award-value')).toHaveTextContent('Field Medic · 41 members hold it');
        expect(screen.queryByTestId('setup-open-award')).toBeNull();
        r.unmount();
        h.perms = new Set([...MANAGER, 'admin:award:certification']);
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('award');
        await act(async () => { fireEvent.change(screen.getByTestId('award-select'), { target: { value: '' } }); });
        expect(h.rpc).toHaveBeenCalledWith('academy:set_course_certification', { courseId: C, certificationId: null });
    });

    it('Archive is a manager\'s, asked in place under the tape; an archived course is restored', async () => {
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('archive')).toBeNull();
        r.unmount();
        h.perms = new Set(MANAGER);
        const r2 = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('archive-tape')).toBeNull();
        await act(async () => { screen.getByTestId('archive').click(); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        const ask = screen.getByTestId('archive-ask');
        expect(within(ask).getByTestId('archive-tape')).toHaveClass('sf-tape', 'sf-tape-warn');
        expect(ask).toHaveTextContent('It leaves the catalogue and takes no new runs.');
        await act(async () => { within(ask).getByRole('button', { name: 'Archive it' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:set_course_archived', { courseId: C, archived: true });
        r2.unmount();
        h.course = course({ status: 'archived' });
        const r3 = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.getByTestId('closing-line')).toHaveTextContent('Archived. It comes back as a draft.');
        await act(async () => { screen.getByTestId('restore').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:set_course_archived', { courseId: C, archived: false });
        r3.unmount();
        // One archived while published (its checks passing) says it comes back published, as the server restores it.
        h.course = course({ status: 'archived' }, { restoresTo: 'published' });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.getByTestId('closing-line')).toHaveTextContent('Archived. It comes back published.');
    });

    it('a teacher is picked in place from the members off the Client role, by its role id; without that id nobody is offered', async () => {
        h.data = {
            members: [
                { id: 55, name: 'Kell Varen', rsiHandle: 'kell', roleId: 3, avatarUrl: '' },
                { id: 60, name: 'Ana Ward', rsiHandle: 'ana', roleId: 3, avatarUrl: '' },
                { id: 61, name: 'Cole Client', rsiHandle: 'cole', roleId: 9, avatarUrl: '' },
                { id: 62, name: 'Bo Plain', rsiHandle: 'bo', roleId: 3, avatarUrl: '' },
            ],
            orgMeta: { clientRoleId: 9 },
        };
        // Only the academy:instruct holders the record names are offered (Bo holds none).
        h.course = course({}, { teachable: [55, 60] });
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('teachers-value')).toHaveTextContent('1 teacher');
        await openLine('teachers');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getAllByTestId('teacher-candidate').map((c) => c.textContent)).toEqual(['Ana Ward']);
        await act(async () => { screen.getByRole('checkbox', { name: 'Pick Ana Ward' }).click(); });
        await act(async () => { screen.getByTestId('teacher-add-ticked').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:add_course_instructors', { courseId: C, targetUserIds: [60] });
        // Remove asks in place, with whether to take them off this course's runs too; Keep them sends nothing.
        await act(async () => { screen.getByRole('button', { name: 'Remove Kell Varen' }).click(); });
        expect(h.rpc).not.toHaveBeenCalledWith('academy:remove_course_instructor', expect.anything());
        await act(async () => { screen.getByRole('button', { name: 'Keep them' }).click(); });
        expect(h.rpc).not.toHaveBeenCalledWith('academy:remove_course_instructor', expect.anything());
        await act(async () => { screen.getByRole('button', { name: 'Remove Kell Varen' }).click(); });
        await act(async () => { screen.getByTestId('teacher-remove-runs').click(); });
        await act(async () => { screen.getByRole('button', { name: 'Remove' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:remove_course_instructor', { courseId: C, targetUserId: 55, alsoRuns: true });
        r.unmount();
        // A record that could not say who may teach offers every member off the Client role, as before.
        h.course = course();
        const r1 = render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('teachers');
        expect(screen.getAllByTestId('teacher-candidate').map((c) => c.textContent)).toEqual(['Ana Ward', 'Bo Plain']);
        r1.unmount();
        h.data = { ...h.data, orgMeta: null };
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('teachers');
        expect(screen.queryAllByTestId('teacher-candidate')).toEqual([]);
        expect(screen.getByTestId('teacher-list-unavailable')).toHaveTextContent('The member list is unavailable.');
    });

    it('what it asks for: each change in place is a write of the whole set, painted at once; a refusal takes the paint back', async () => {
        h.data = { units: [{ id: 4, name: 'Medical Corps' }], ranks: [{ id: 7, name: 'Corporal' }], certifications: [{ id: 9, name: 'Field Medic' }] };
        // The server keeps what it is sent, so the next read carries it.
        h.rpc.mockImplementation(async (a: string, p?: unknown) => {
            if (a === 'academy:set_course_requirements') {
                const q = p as { unitId: number | null; minRankId: number | null; requirements: unknown[] };
                const base = course();
                h.course = course({ requirements: { unit: q.unitId === 4 ? { id: 4, name: 'Medical Corps' } : null, minRank: null, items: q.requirements, remedies: [] } },
                    { build: { ...base.staff.build, settings: { ...base.staff.build.settings, unitId: q.unitId, minRankId: q.minRankId } } });
            }
            return {};
        });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('requirements-value')).toHaveTextContent('Nothing');
        await openLine('requirements');
        await act(async () => { fireEvent.change(screen.getByTestId('req-unit'), { target: { value: '4' } }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:set_course_requirements', { courseId: C, unitId: 4, minRankId: null, requirements: [] });
        await waitFor(() => expect(screen.getByTestId('requirements-value')).toHaveTextContent('In Medical Corps'));
        await act(async () => { fireEvent.change(screen.getByTestId('req-pick'), { target: { value: '9' } }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:set_course_requirements', { courseId: C, unitId: 4, minRankId: null, requirements: [{ kind: 'certification', certificationId: 9 }] });
        await waitFor(() => expect(screen.getAllByTestId('requirement')).toHaveLength(1));
        fireEvent.change(screen.getByTestId('req-kind'), { target: { value: 'tenure_days' } });
        fireEvent.change(screen.getByTestId('req-days'), { target: { value: '0' } });
        const sent = h.rpc.mock.calls.length;
        await act(async () => { screen.getByTestId('req-add').click(); });
        expect(screen.getByTestId('requirements-form')).toHaveTextContent('A whole number of days from 1 to 3,650.');
        expect(h.rpc.mock.calls.length).toBe(sent);
        fireEvent.change(screen.getByTestId('req-days'), { target: { value: '90' } });
        await act(async () => { screen.getByTestId('req-add').click(); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:set_course_requirements', {
            courseId: C, unitId: 4, minRankId: null, requirements: [{ kind: 'certification', certificationId: 9 }, { kind: 'tenure_days', days: 90 }],
        });
        await waitFor(() => expect(screen.getAllByTestId('requirement')).toHaveLength(2));
        // A refusal: the rank shows as picked while the write is out, then the read's set comes back.
        let refuse!: (e: Error) => void;
        h.rpc.mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
        await act(async () => { fireEvent.change(screen.getByTestId('req-rank'), { target: { value: '7' } }); });
        expect(screen.getByTestId('req-rank')).toHaveValue('7');
        await act(async () => { refuse(new Error('Not allowed.')); });
        expect(screen.getByTestId('req-rank')).toHaveValue('');
        // Lane 1: said under the line, in the server's words; no toast for any change on the line.
        expect(screen.getByTestId('requirements-refusal')).toHaveTextContent('Not allowed.');
        expect(h.addToast).not.toHaveBeenCalled();
    });
});

describe('The course builder in three bands', () => {
    const MANAGER = ['academy:view', 'academy:manage'];

    it('the header reads the course; Build is the outline beside the checks rail and what it proves, then one setup card of five lines, then the closing line', async () => {
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        const build = screen.getByTestId('build-phase');
        for (const gone of ['details-card', 'how-it-runs', 'access-card', 'requirements-card', 'award-card', 'teachers-card', 'archive-card', 'delete-card', 'review-history']) {
            expect(within(build).queryByTestId(gone)).toBeNull();
        }
        const bands = [...build.children].map((el) => el.getAttribute('data-testid'));
        expect(bands).toEqual(['course-outline', 'setup-card', 'closing-line']);
        const rail = screen.getByTestId('outline-rail');
        expect([...rail.children].map((el) => el.getAttribute('data-testid'))).toEqual(['checks-card', 'proves-card']);
        expect(screen.getAllByTestId('setup-line').map((l) => l.getAttribute('data-line'))).toEqual(['delivery', 'access', 'requirements', 'award', 'teachers']);
        // One line is open at a time.
        await act(async () => { fireEvent.click(screen.getByTestId('setup-open-access')); });
        await act(async () => { fireEvent.click(screen.getByTestId('setup-open-teachers')); });
        expect(screen.getAllByTestId('setup-line').filter((l) => l.getAttribute('data-open') === 'true').map((l) => l.getAttribute('data-line'))).toEqual(['teachers']);
        // Esc closes the open line and hands the focus back to it.
        await act(async () => { fireEvent.keyDown(screen.getByTestId('teacher-search'), { key: 'Escape' }); });
        expect(screen.queryByTestId('setup-panel-teachers')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('setup-open-teachers'));
    });

    it('"x of 5 checks pass" is said once, on the checks card; the Build tab keeps a short count from md up; the state box says none', async () => {
        h.course = course({}, { build: { ...(course().staff.build), checks: [...PASS.slice(0, 3), { key: 'linked', state: 'fail', unlinked: ['Reading the scene'] }, PASS[4]] } });
        render(<CourseWorkspace id={C} />);
        await settle();
        const all = screen.getByTestId('course-workspace').textContent ?? '';
        expect(all.match(/checks pass/g)).toHaveLength(1);
        expect(screen.getByTestId('checks-card')).toHaveTextContent('4 of 5 checks pass');
        expect(screen.getByTestId('state-draft')).not.toHaveTextContent(/4 of 5/);
        const tab = phaseTabs()[0];
        expect(tab).toHaveTextContent('Build4 of 5');
        expect(within(tab).getByText('4 of 5')).toHaveClass('max-md:hidden');
    });

    it('a failing check links to where it is fixed: the setup line opens and its control takes the focus', async () => {
        h.perms = new Set([...MANAGER, 'admin:award:certification']);
        h.data = { members: [], orgMeta: { clientRoleId: 9 }, certifications: [{ id: 9, name: 'Field Medic' }] };
        h.course = course({}, { build: { ...(course().staff.build), checks: [PASS[0], PASS[1], { key: 'instructor', state: 'fail' }, PASS[3], { key: 'certificate', state: 'fail' }] } });
        render(<CourseWorkspace id={C} />);
        await settle();
        const fixOf = (k: string) => within(screen.getAllByTestId('publish-check').find((c) => c.getAttribute('data-check') === k)!).getByTestId('check-fix');
        expect(screen.getAllByTestId('check-fix')).toHaveLength(2);
        await act(async () => { fireEvent.click(fixOf('instructor')); });
        expect(screen.getByTestId('setup-panel-teachers')).toBeInTheDocument();
        expect(document.activeElement).toBe(screen.getByTestId('teacher-search'));
        await act(async () => { fireEvent.click(fixOf('certificate')); });
        expect(screen.queryByTestId('setup-panel-teachers')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('award-select'));
    });

    it('a failing outline check focuses the module with no lesson, or the lesson that teaches nothing, unfolding its module', async () => {
        h.course = course({
            outline: [
                { id: 1, title: 'Triage under fire', lessons: [{ id: 11, title: 'Reading the scene', minutes: 12 }] },
                { id: 2, title: 'Extraction', lessons: [{ id: 21, title: 'Dragging a casualty', minutes: 9 }] },
                { id: 3, title: 'Handover', lessons: [] },
            ],
        }, {
            build: {
                ...(course().staff.build), links: [{ lessonId: 11, outcomeIds: [31] }],
                checks: [{ key: 'lessons', state: 'fail' }, PASS[1], PASS[2], { key: 'linked', state: 'fail', unlinked: ['Dragging a casualty'] }, PASS[4]],
            },
        });
        render(<CourseWorkspace id={C} />);
        await settle();
        const fixOf = (k: string) => within(screen.getAllByTestId('publish-check').find((c) => c.getAttribute('data-check') === k)!).getByTestId('check-fix');
        await act(async () => { fireEvent.click(fixOf('lessons')); });
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a lesson to Handover' }));
        // Module 2 starts folded (only the first and an empty one open): its lesson is unfolded, then focused.
        expect(screen.queryByText('Dragging a casualty')).toBeNull();
        await act(async () => { fireEvent.click(fixOf('linked')); });
        const lesson = screen.getAllByTestId('outline-lesson').find((l) => l.getAttribute('data-lesson') === '21')!;
        expect(document.activeElement).toBe(within(lesson).getByTestId('link-add'));
    });

    it('the review history is Record\'s; Build shows the latest return and its note only while it matters', async () => {
        const returned = { id: 3, decision: 'rejected', note: 'Module 2 assumes a medbay.', by: { id: 7, name: 'Tess Aldren', avatarUrl: null }, at: '2026-09-12T10:00:00.000Z' };
        const published = { id: 4, decision: 'approved', note: null, by: { id: 7, name: 'Tess Aldren', avatarUrl: null }, at: '2026-09-14T10:00:00.000Z' };
        const withReviews = (more: Record<string, unknown>, rows: unknown[]) => course(more, { build: { ...(course().staff.build), reviews: { rows, meta: meta(rows.length, 20), next: null } } });
        h.course = withReviews({}, [returned]);
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        const latest = screen.getByTestId('latest-review');
        expect(within(latest).getByTestId('review-decision')).toHaveTextContent('Returned');
        expect(latest.querySelector('[data-capture="classified"]')).toHaveTextContent('Module 2 assumes a medbay.');
        expect(screen.queryByTestId('review-history')).toBeNull();
        r.unmount();
        h.course = withReviews({ status: 'pending_approval' }, [returned]);
        const r2 = render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('latest-review')).toBeInTheDocument();
        r2.unmount();
        h.course = withReviews({ status: 'published' }, [returned]);
        const r3 = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.queryByTestId('latest-review')).toBeNull();
        r3.unmount();
        h.course = withReviews({}, [published, returned]);
        const r4 = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.queryByTestId('latest-review')).toBeNull();
        r4.unmount();
        render(<CourseWorkspace id={C} phase="record" />);
        await settle();
        // The card is drawn a commit before its pager lands page 1 (useCursorPages reads it in an effect).
        const rows = await within(screen.getByTestId('review-history')).findAllByTestId('review-row', {}, { timeout: timeBudget(3_000) });
        expect(rows.map((x) => within(x).getByTestId('review-decision').textContent)).toEqual(['Published', 'Returned']);
        expect(rows[1].querySelector('[data-capture="classified"]')).toHaveTextContent('Module 2 assumes a medbay.');
        expect(rows[1]).toHaveTextContent('Tess Aldren');
    });
});

describe('Details in the header, Delete in the closing line, People in flight, the delivery and archive refusals', () => {
    const MANAGER = ['academy:view', 'academy:manage'];
    const openLine = async (k: string) => { await act(async () => { fireEvent.click(screen.getByTestId(`setup-open-${k}`)); }); };
    const leave = async (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); await act(async () => { fireEvent.blur(el); }); };

    it('its staff change the name and what it is in the header on Build, each saving its own key; a blank name is refused on its line, never sent', async () => {
        render(<CourseWorkspace id={C} />);
        await settle();
        const fields = screen.getByTestId('details-fields');
        expect(screen.queryByTestId('workspace-title')).toBeNull();
        const name = within(fields).getByRole('textbox', { name: /Name/ });
        expect(name).toHaveValue('Medic I');
        await leave(name, '   ');
        expect(h.rpc).not.toHaveBeenCalled();
        await waitFor(() => expect(fields).toHaveTextContent('Give the course a name.'));
        await leave(name, ' Medic II ');
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_course', { courseId: C, title: 'Medic II' });
        await leave(within(fields).getByRole('textbox', { name: /What it is/ }), 'Field care under fire.');
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_course', { courseId: C, description: 'Field care under fire.' });
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('the cover is a small pick beside the name: picked in place, it saves itself', async () => {
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.queryByTestId('cover-panel')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByTestId('cover-pick')); });
        const panel = screen.getByTestId('cover-panel');
        await act(async () => { within(panel).getByRole('radio', { name: 'Paste URL' }).click(); });
        await leave(within(panel).getByRole('textbox'), 'https://cdn.example.org/cover.png');
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_course', { courseId: C, imageUrl: 'https://cdn.example.org/cover.png' });
    });

    it('a published course is edited too; in review, and on Run or Record, the details are read with nothing to edit', async () => {
        h.course = course({ status: 'published', description: 'Field care.' });
        const r = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.getByTestId('details-fields')).toBeInTheDocument();
        expect(screen.queryByTestId('delete-course')).toBeNull();
        r.unmount();
        const r2 = render(<CourseWorkspace id={C} phase="record" />);
        await settle();
        expect(screen.queryByTestId('details-fields')).toBeNull();
        expect(screen.getByTestId('workspace-title')).toHaveTextContent('Medic I');
        r2.unmount();
        h.course = course({ status: 'pending_approval', description: 'Field care.' });
        render(<CourseWorkspace id={C} />);
        await settle();
        expect(screen.getByTestId('details-description')).toHaveTextContent('Field care.');
        expect(screen.queryByTestId('details-fields')).toBeNull();
        expect(screen.queryByTestId('cover-pick')).toBeNull();
        expect(screen.queryByTestId('delete-course')).toBeNull();
    });

    it('Delete is its staff\'s on a draft: asked in place, sent, then back to Courses; a refusal says the server\'s words in the ask', async () => {
        render(<CourseWorkspace id={C} />);
        await settle();
        await act(async () => { screen.getByTestId('delete-course').click(); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        const ask = screen.getByTestId('delete-ask');
        expect(ask).toHaveTextContent('The course, its outline and what it proves go for good. This cannot be undone.');
        h.rpc.mockImplementationOnce(async () => { throw new Error('Only draft or archived courses can be deleted.'); });
        await act(async () => { within(ask).getByRole('button', { name: 'Delete it' }).click(); });
        expect(within(ask).getByRole('alert')).toHaveTextContent('Only draft or archived courses can be deleted.');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(h.openAcademy).not.toHaveBeenCalled();
        await act(async () => { within(ask).getByRole('button', { name: 'Delete it' }).click(); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:delete_course', { courseId: C });
        expect(h.openAcademy).toHaveBeenCalledWith('courses');
        // Deleted: nothing reads the gone course again.
        expect(h.reads).toEqual([`academy_course&id=${C}`]);
    });

    it('an archived course offers Delete to its staff too, saying its runs go with it', async () => {
        h.course = course({ status: 'archived' });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await act(async () => { screen.getByTestId('delete-course').click(); });
        expect(screen.getByTestId('delete-ask')).toHaveTextContent('its runs and who was on them go for good');
    });

    it('People in flight says Unavailable, with Try again (the course read again), when the record names no hidden run while someone is on it', async () => {
        h.course = course({ status: 'published', delivery: 'self_paced' }, { record: ok({ inFlight: 14, completed: 0, notAwarded: 0, withdrawn: 0 }), hiddenRun: null });
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        await waitFor(() => expect(screen.getByTestId('in-flight-unavailable')).toHaveTextContent("Couldn't read the people in flight."));
        expect(screen.queryByTestId('in-flight-none')).toBeNull();
        expect(h.reads).toEqual([`academy_course&id=${C}`]);
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { within(screen.getByTestId('in-flight-unavailable')).getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(h.reads).toEqual([`academy_course&id=${C}`, `academy_course&id=${C}`]));
    });

    it('to self-paced while a dated run is not cancelled: the dialog says DELIVERY_HAS_RUNS\'s words and offers nothing', async () => {
        h.perms = new Set(MANAGER);
        h.course = course({ status: 'published' }, { runs: { rows: [run(R1, { taken: 0 })], meta: meta(1), next: null } });
        const r = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await openLine('delivery');
        await act(async () => { fireEvent.click(within(screen.getByTestId('delivery-cards')).getByRole('radio', { name: /Alone, any time/ })); });
        expect(screen.getByTestId('delivery-problem')).toHaveTextContent("Cancel this course's runs first.");
        expect(within(screen.getByTestId('delivery-ask')).queryByRole('button', { name: 'Change it' })).toBeNull();
        r.unmount();
        // A cancelled run does not stand in the way.
        h.course = course({ status: 'published' }, { runs: { rows: [run(R1, { taken: 0, status: 'cancelled' })], meta: meta(1), next: null } });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await openLine('delivery');
        await act(async () => { fireEvent.click(within(screen.getByTestId('delivery-cards')).getByRole('radio', { name: /Alone, any time/ })); });
        expect(screen.queryByTestId('delivery-problem')).toBeNull();
        expect(within(screen.getByTestId('delivery-ask')).getByRole('button', { name: 'Change it' })).toBeInTheDocument();
    });

    it('Archive says "Finish or cancel its runs first." in place of its button while a run is scheduled or under way', async () => {
        h.perms = new Set(MANAGER);
        h.course = course({ status: 'published' }, { runs: { rows: [run(R1), run(R2, { status: 'completed' })], meta: meta(2), next: null } });
        const r = render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.queryByTestId('archive')).toBeNull();
        expect(screen.queryByTestId('archive-tape')).toBeNull();
        expect(screen.getByTestId('archive-runs-open')).toHaveTextContent('Finish or cancel its runs first.');
        r.unmount();
        h.course = course({ status: 'published' }, { runs: { rows: [run(R2, { status: 'completed' })], meta: meta(1), next: null } });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        expect(screen.getByTestId('archive')).toBeInTheDocument();
        expect(screen.queryByTestId('archive-runs-open')).toBeNull();
    });
});

describe('Add a teacher never says "Nobody matches." over a roster that was not read', () => {
    it('the roster not read: "Couldn\'t read the members." with Try again; read and empty of matches: "Nobody matches."', async () => {
        h.data = { members: [], orgMeta: { clientRoleId: 9 } };
        h.rosterState = 'missing';
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        await act(async () => { fireEvent.click(screen.getByTestId('setup-open-teachers')); });
        const picker = screen.getByTestId('teacher-picker');
        expect(within(picker).getByTestId('teacher-none')).toHaveTextContent("Couldn't read the members.");
        expect(within(picker).queryByText('Nobody matches.')).toBeNull();
        await act(async () => { within(picker).getByRole('button', { name: 'Try again' }).click(); });
        expect(h.refreshRoster).toHaveBeenCalledTimes(1);
        r.unmount();
        h.rosterState = 'loaded';
        render(<CourseWorkspace id={C} />);
        await settle();
        await act(async () => { fireEvent.click(screen.getByTestId('setup-open-teachers')); });
        expect(within(screen.getByTestId('teacher-picker')).getByTestId('teacher-none')).toHaveTextContent('Nobody matches.');
    });
});

describe('The course page holds its course drawn for a report picture (lib/support/drawnRelation.ts)', () => {
    it("held only while a published course's body is on screen: never a draft handed to its workspace, never the 404; leaving releases it", async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        const draft = render(<CoursePage id={C} />);
        await waitFor(() => expect(h.replaceAcademy).toHaveBeenCalled());
        expect(drawnRelationOf('course', C)).toBeNull();
        draft.unmount();
        h.course = course({ status: 'published' });
        const published = render(<CoursePage id={C} />);
        expect(drawnRelationOf('course', C)).toBeNull();
        await waitFor(() => expect(screen.getByTestId('course-page')).toBeInTheDocument());
        // The hold is taken in an effect, one step after the page draws.
        await waitFor(() => expect(drawnRelationOf('course', C)).toEqual({ tie: 'reader', reads: [] }));
        published.unmount();
        expect(drawnRelationOf('course', C)).toBeNull();
        h.fail = 404;
        render(<CoursePage id={C} />);
        await waitFor(() => expect(screen.getByTestId('academy-record-gone')).toBeInTheDocument());
        expect(drawnRelationOf('course', C)).toBeNull();
    });
});

// Every workspace act goes through the kit's usePendingAct. The result paints at once over the course's read and holds until
// the next read; a second act on the same line waits for the one out (no "Wait for the last change" refusal); a refusal takes
// the paint back and is said where the act was made, in the server's words. No toast for any of them. Return with a note opens
// inside the decision bar, not a dialog.
describe('Acts paint at once, refusals in place, no toast', () => {
    const MANAGER = ['academy:view', 'academy:manage'];
    const lineOf = (k: string) => screen.getAllByTestId('setup-line').find((l) => l.getAttribute('data-line') === k)!;
    const openLine = async (k: string) => { await act(async () => { fireEvent.click(screen.getByTestId(`setup-open-${k}`)); }); };
    /** The next write of `action` waits for the test to settle it. */
    const holdNext = (action: string) => {
        const held: { ok?: (v: unknown) => void; no?: (e: unknown) => void } = {};
        const base = h.rpc.getMockImplementation();
        h.rpc.mockImplementation((a: string, p?: unknown) => (a === action
            ? new Promise((ok, no) => { held.ok = ok; held.no = no; })
            : (base ? base(a, p) : Promise.resolve({}))));
        return held;
    };

    it('who can get on it: the line says the new answer at once and closes; a refusal puts the old one back, said under the line', async () => {
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        const held = holdNext('academy:set_course_access');
        await openLine('access');
        await act(async () => { fireEvent.click(within(screen.getByTestId('access-cards')).getByRole('radio', { name: /We pick who goes on it/ })); });
        expect(screen.getByTestId('access-value')).toHaveTextContent('We pick who goes on it');
        expect(lineOf('access')).toHaveAttribute('data-open', 'false');
        await act(async () => { held.no!(new Error('Not allowed.')); });
        expect(screen.getByTestId('access-value')).toHaveTextContent('Anyone can take a seat');
        expect(screen.getByTestId('access-refusal')).toHaveTextContent('Not allowed.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('what it awards: a pick shows on the line at once; a refusal puts the read back, said under the line', async () => {
        h.data = { certifications: [{ id: 9, name: 'Field Medic' }, { id: 10, name: 'Combat Medic' }] };
        h.perms = new Set([...MANAGER, 'admin:award:certification']);
        render(<CourseWorkspace id={C} />);
        await settle();
        const held = holdNext('academy:set_course_certification');
        await openLine('award');
        await act(async () => { fireEvent.change(screen.getByTestId('award-select'), { target: { value: '10' } }); });
        expect(screen.getByTestId('award-value')).toHaveTextContent('Combat Medic');
        expect(lineOf('award')).toHaveAttribute('data-open', 'false');
        await act(async () => { held.no!(new Error('Only a certificate manager may change that.')); });
        expect(screen.getByTestId('award-value')).toHaveTextContent('Field Medic · 41 members hold it');
        expect(screen.getByTestId('award-refusal')).toHaveTextContent('Only a certificate manager may change that.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('who teaches it: a pick and a Remove show at once; the second waits for the first, then goes; a refusal puts the list back', async () => {
        h.data = {
            members: [{ id: 55, name: 'Kell Varen', rsiHandle: 'kell', roleId: 3, avatarUrl: '' }, { id: 60, name: 'Ana Ward', rsiHandle: 'ana', roleId: 3, avatarUrl: '' }],
            orgMeta: { clientRoleId: 9 },
        };
        render(<CourseWorkspace id={C} />);
        await settle();
        const releases: Array<{ ok: (v: unknown) => void; no: (e: unknown) => void }> = [];
        h.rpc.mockImplementation(() => new Promise((ok, no) => { releases.push({ ok, no }); }));
        await openLine('teachers');
        await act(async () => { screen.getByRole('checkbox', { name: 'Pick Ana Ward' }).click(); });
        await act(async () => { screen.getByTestId('teacher-add-ticked').click(); });
        expect(screen.getByTestId('teachers-value')).toHaveTextContent('2 teachers');
        expect(screen.getAllByTestId('teacher').map((t) => t.textContent)).toEqual(['Kell VarenRemove', 'Ana WardRemove']);
        expect(screen.queryAllByTestId('teacher-candidate')).toEqual([]);
        await act(async () => { screen.getByRole('button', { name: 'Remove Kell Varen' }).click(); });
        await act(async () => { screen.getByRole('button', { name: 'Remove' }).click(); });
        // Shown at once, sent only when the add settled: never refused for waiting.
        expect(screen.getByTestId('teachers-value')).toHaveTextContent('1 teacher');
        expect(h.rpc).toHaveBeenCalledTimes(1);
        await act(async () => { releases[0].ok({}); });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:remove_course_instructor', { courseId: C, targetUserId: 55 });
        await act(async () => { releases[1].no(new Error('A course keeps at least one teacher.')); });
        expect(screen.getAllByTestId('teacher').map((t) => t.textContent)).toEqual(['Kell VarenRemove']);
        expect(screen.getByTestId('teachers-refusal')).toHaveTextContent('A course keeps at least one teacher.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Teachers ticked across searches go in ONE add_course_instructors, shown at once; a refusal puts the list and the ticks back', async () => {
        h.data = {
            members: [
                { id: 55, name: 'Kell Varen', rsiHandle: 'kell', roleId: 3, avatarUrl: '' }, { id: 60, name: 'Ana Ward', rsiHandle: 'ana', roleId: 3, avatarUrl: '' },
                { id: 62, name: 'Bo Tamsin', rsiHandle: 'bo', roleId: 3, avatarUrl: '' },
            ],
            orgMeta: { clientRoleId: 9 },
        };
        render(<CourseWorkspace id={C} />);
        await settle();
        let refuse: (e: unknown) => void = () => {};
        h.rpc.mockImplementation((a: string) => (a === 'academy:add_course_instructors' ? new Promise((_ok, no) => { refuse = no; }) : Promise.resolve({})));
        await openLine('teachers');
        const search = async (q: string) => { await act(async () => { fireEvent.change(screen.getByTestId('teacher-search'), { target: { value: q } }); }); };
        await search('Ana');
        await act(async () => { screen.getByRole('checkbox', { name: 'Pick Ana Ward' }).click(); });
        await search('Bo');
        expect(screen.getByRole('checkbox', { name: 'Pick Ana Ward' })).toBeChecked();
        await act(async () => { screen.getByRole('checkbox', { name: 'Pick Bo Tamsin' }).click(); });
        expect(screen.getByTestId('teacher-add-ticked')).toHaveTextContent('Add 2');
        await act(async () => { screen.getByTestId('teacher-add-ticked').click(); });
        expect(h.rpc.mock.calls.filter(([a]) => String(a).startsWith('academy:add_course_instructor'))).toEqual([
            ['academy:add_course_instructors', { courseId: C, targetUserIds: [60, 62] }],
        ]);
        expect(screen.getByTestId('teachers-value')).toHaveTextContent('3 teachers');
        expect(screen.queryByTestId('teacher-add-ticked')).toBeNull();
        await act(async () => { refuse(new Error('Instructor does not belong to this organisation.')); });
        await waitFor(() => expect(screen.getByTestId('teachers-value')).toHaveTextContent('1 teacher'));
        expect(screen.getByTestId('teachers-refusal')).toHaveTextContent('Instructor does not belong to this organisation.');
        expect(screen.getByTestId('teacher-add-ticked')).toHaveTextContent('Add 2');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Add N takes the focus to the search; a tick made while it is out stays, and a refusal puts back only what it sent beside it', async () => {
        h.data = {
            members: [
                { id: 55, name: 'Kell Varen', rsiHandle: 'kell', roleId: 3, avatarUrl: '' }, { id: 60, name: 'Ana Ward', rsiHandle: 'ana', roleId: 3, avatarUrl: '' },
                { id: 62, name: 'Bo Tamsin', rsiHandle: 'bo', roleId: 3, avatarUrl: '' },
            ],
            orgMeta: { clientRoleId: 9 },
        };
        render(<CourseWorkspace id={C} />);
        await settle();
        let refuse: (e: unknown) => void = () => {};
        h.rpc.mockImplementation((a: string) => (a === 'academy:add_course_instructors' ? new Promise((_ok, no) => { refuse = no; }) : Promise.resolve({})));
        await openLine('teachers');
        await act(async () => { screen.getByRole('checkbox', { name: 'Pick Ana Ward' }).click(); });
        const btn = screen.getByTestId('teacher-add-ticked');
        btn.focus();
        await act(async () => { btn.click(); });
        expect(screen.queryByTestId('teacher-add-ticked')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('teacher-search'));
        // While the one call is out, Bo is ticked.
        await act(async () => { screen.getByRole('checkbox', { name: 'Pick Bo Tamsin' }).click(); });
        expect(screen.getByTestId('teacher-add-ticked')).toHaveTextContent('Add 1');
        await act(async () => { refuse(new Error('No.')); });
        await waitFor(() => expect(screen.getByTestId('teachers-refusal')).toHaveTextContent('No.'));
        expect(screen.getByRole('checkbox', { name: 'Pick Ana Ward' })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: 'Pick Bo Tamsin' })).toBeChecked();
        expect(screen.getByTestId('teacher-add-ticked')).toHaveTextContent('Add 2');
    });

    it('At most the server\'s 100 teachers in one go; the 101st takes no tick and Add 100 sends 100', async () => {
        const many = Array.from({ length: 101 }, (_, i) => ({ id: 1000 + i, name: `Teacher ${String(i).padStart(3, '0')}`, rsiHandle: `t${i}`, roleId: 3, avatarUrl: '' }));
        h.data = { members: [{ id: 55, name: 'Kell Varen', rsiHandle: 'kell', roleId: 3, avatarUrl: '' }, ...many], orgMeta: { clientRoleId: 9 } };
        render(<CourseWorkspace id={C} />);
        await settle();
        await openLine('teachers');
        // The first box not yet ticked, 100 times (a plain selector: a role query per press is too slow at this size).
        const picker = screen.getByTestId('teacher-picker');
        for (let i = 0; i < 100; i += 1) fireEvent.click(picker.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:checked)')!);
        const last = screen.getByRole('checkbox', { name: 'Pick Teacher 100' });
        expect(last).not.toBeChecked();
        expect(last).toBeDisabled();
        fireEvent.click(last);
        expect(last).not.toBeChecked();
        expect(screen.getByTestId('teacher-full')).toHaveTextContent('100 at most in one go.');
        expect(screen.getByTestId('teacher-add-ticked')).toHaveTextContent('Add 100');
        await act(async () => { screen.getByTestId('teacher-add-ticked').click(); });
        const sent = h.rpc.mock.calls.filter(([a]) => a === 'academy:add_course_instructors');
        expect(sent).toHaveLength(1);
        const ids = (sent[0][1] as { targetUserIds: number[] }).targetUserIds;
        expect(ids).toHaveLength(100);
        expect(ids).not.toContain(1100);
    }, timeBudget(30_000));

    it('how it runs: the line says the new way as Change it spins; a refusal is said in the ask and the line goes back', async () => {
        h.perms = new Set(MANAGER);
        render(<CourseWorkspace id={C} />);
        await settle();
        const held = holdNext('academy:set_course_delivery');
        await openLine('delivery');
        await act(async () => { fireEvent.click(within(screen.getByTestId('delivery-cards')).getByRole('radio', { name: /Alone, any time/ })); });
        await act(async () => { within(screen.getByTestId('delivery-ask')).getByRole('button', { name: 'Change it' }).click(); });
        expect(screen.getByTestId('delivery-value')).toHaveTextContent('Alone, any time');
        expect(within(screen.getByTestId('delivery-ask')).getByRole('button', { name: /Change it/ })).toHaveAttribute('aria-busy', 'true');
        await act(async () => { held.no!(new Error('Someone has enrolled; how it runs is fixed now.')); });
        expect(within(screen.getByTestId('delivery-ask')).getByRole('alert')).toHaveTextContent('Someone has enrolled; how it runs is fixed now.');
        expect(screen.getByTestId('delivery-value')).toHaveTextContent('Together, on a date');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Archive: the ask spins until the read after it lands; a refusal is said in the ask; Restore\'s beside it', async () => {
        h.perms = new Set(MANAGER);
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        const held = holdNext('academy:set_course_archived');
        await act(async () => { screen.getByTestId('archive').click(); });
        await act(async () => { within(screen.getByTestId('archive-ask')).getByRole('button', { name: /Archive it/ }).click(); });
        expect(within(screen.getByTestId('archive-ask')).getByRole('button', { name: /Archive it/ })).toHaveAttribute('aria-busy', 'true');
        await act(async () => { held.no!(new Error('Finish or cancel its runs first.')); });
        expect(within(screen.getByTestId('archive-ask')).getByRole('alert')).toHaveTextContent('Finish or cancel its runs first.');
        r.unmount();
        h.course = course({ status: 'archived' });
        h.rpc.mockImplementation(async () => { throw new Error('Not allowed.'); });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await act(async () => { screen.getByTestId('restore').click(); });
        await waitFor(() => expect(screen.getByTestId('restore-refusal')).toHaveTextContent('Not allowed.'));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Submit and Publish spin until the read after them lands, never a toast; a refusal is said in the box', async () => {
        const r = render(<CourseWorkspace id={C} />);
        await settle();
        // The read after the write is held: the write went, and Submit still spins (the course has not changed on screen yet).
        let release!: () => void;
        h.readGate = new Promise<void>((ok) => { release = ok; });
        await act(async () => { screen.getByTestId('submit-course').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:submit_course', { courseId: C });
        expect(screen.getByTestId('submit-course')).toHaveAttribute('aria-busy', 'true');
        await act(async () => { release(); });
        await waitFor(() => expect(screen.getByTestId('submit-course')).not.toHaveAttribute('aria-busy'));
        r.unmount();
        h.perms = new Set(MANAGER);
        h.course = course({ status: 'pending_approval' });
        h.rpc.mockImplementation(async () => { throw new Error('A check no longer passes.'); });
        render(<CourseWorkspace id={C} />);
        await settle();
        await act(async () => { screen.getByTestId('decide-publish').click(); });
        await waitFor(() => expect(within(screen.getByTestId('decision-bar')).getByTestId('state-refusal')).toHaveTextContent('A check no longer passes.'));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Return with a note opens inside the decision bar with the cursor in the note; Keep it in review asks before a written note goes', async () => {
        h.perms = new Set(MANAGER);
        h.course = course({ status: 'pending_approval' });
        render(<CourseWorkspace id={C} />);
        await settle();
        const bar = screen.getByTestId('decision-bar');
        await act(async () => { within(bar).getByRole('button', { name: 'Return with a note' }).click(); });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(bar).getByTestId('return-note')).toHaveFocus();
        expect(within(bar).queryByRole('button', { name: 'Return with a note' })).toBeNull();
        // Empty, Esc keeps it in review with no question, and the focus goes back.
        await act(async () => { fireEvent.keyDown(within(bar).getByTestId('return-note'), { key: 'Escape' }); });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(within(bar).queryByTestId('return-note')).toBeNull();
        expect(within(bar).getByRole('button', { name: 'Return with a note' })).toHaveFocus();
        // Written, Keep it in review asks first; kept, the note stays.
        await act(async () => { within(bar).getByRole('button', { name: 'Return with a note' }).click(); });
        fireEvent.change(within(bar).getByTestId('return-note'), { target: { value: 'Split module 2.' } });
        h.confirm.mockImplementationOnce(async () => false);
        await act(async () => { within(bar).getByRole('button', { name: 'Keep it in review' }).click(); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(within(bar).getByTestId('return-note')).toHaveValue('Split module 2.');
        // A refusal is said under the note, in the server's words; no toast.
        h.rpc.mockImplementation(async () => { throw new Error('This course is no longer in review.'); });
        await act(async () => { within(bar).getByTestId('return-confirm').click(); });
        await waitFor(() => expect(within(bar).getByTestId('return-refusal')).toHaveTextContent('This course is no longer in review.'));
        expect(within(bar).getByTestId('return-note')).toHaveValue('Split module 2.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Run it again: no toast (the copy lands in the list); a refusal is said in its row', async () => {
        h.course = course({ status: 'published' }, { runs: { rows: [run(R1)], meta: meta(1), next: null } });
        h.rpc.mockImplementation(async () => { throw new Error('This run cannot be copied.'); });
        render(<CourseWorkspace id={C} phase="run" />);
        await settle();
        await act(async () => { screen.getByTestId('run-again').click(); });
        await waitFor(() => expect(within(screen.getByTestId('run-row')).getByTestId('run-again-refusal')).toHaveTextContent('This run cannot be copied.'));
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
