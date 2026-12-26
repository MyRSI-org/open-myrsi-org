import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// The course builder never loses what was typed. The real CourseWorkspace, its read after each write a real useAcademyRecord reload: the mocked rpc writes
// what lib/db/academy.ts writes (the text trimmed, the cover through sanitizeImageUrl). (1) A field keeps its last keystroke when the read after its save
// comes back trimmed. (2) A lesson body written and not saved is never dropped unasked: a phase tab, Submit for review and Archive it ask while one is,
// the crumb asks while anything is (a body, or the decision bar's note). (3) A cover address typed by hand goes only on Enter or leaving the box, and one
// the server would store as no cover is refused on its line, never sent: the course's cover is kept.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    course: null as unknown,
    reads: 0,
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    replaceAcademy: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
    perms: new Set<string>(['academy:view', 'academy:instruct']),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            if (subset.startsWith('academy_lesson&')) return { academyLesson: { lessonId: 11, content: '<p>Look before you step in.</p>', videoUrl: 'https://youtu.be/scene' } };
            h.reads += 1;
            return structuredClone({ academyCourse: h.course });
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy, replaceAcademy: h.replaceAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, certifications: [], specializationTags: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ rosterState: 'loaded', refreshRoster: async () => {} }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../components/views/academy/LessonRichText', () => ({
    LessonContentEditor: ({ onChange }: { value: string; onChange: (v: string) => void }) => (
        <button type="button" onClick={() => onChange('<p>Look, then step in.</p>')}>Rewrite the body</button>
    ),
    LessonContentView: () => null,
}));

import CourseWorkspace from '../components/views/academy/workspace/CourseWorkspace';
import { COVER_PROBLEM, COVER_RETRY, detailsPatch } from '../components/views/academy/workspace/buildModel';
import { sanitizeImageUrl } from '../lib/imageUrl';

const C = '00000000-0000-4000-8000-0000000000c1';
const OLD_COVER = 'https://cdn.example.com/covers/old.png';
const ok = <T,>(data: T) => ({ state: 'ok', data });
const meta = (n: number, cap = 50) => ({ cap, returned: n, saturated: n >= cap, oldestIncludedAt: null });
const PASS = [
    { key: 'lessons', state: 'pass' }, { key: 'competency', state: 'pass' }, { key: 'instructor', state: 'pass' },
    { key: 'linked', state: 'pass' }, { key: 'certificate', state: 'pass' },
];
function course(more: Record<string, unknown> = {}) {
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
        },
        ...more,
    };
}
type Course = ReturnType<typeof course>;
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading this course' })).toBeNull());
const phaseTab = (name: string) => within(screen.getByRole('tablist', { name: 'Course phases' })).getByRole('tab', { name: new RegExp(`^${name}`) });
const leave = async (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); await act(async () => { fireEvent.blur(el); }); };
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
/** Waits for the course read after a write, and for it to be drawn. */
const readAfter = async (before: number) => {
    await waitFor(() => expect(h.reads).toBeGreaterThan(before));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

/** The server: each update writes what lib/db/academy.ts writes into the course the next read returns. */
function serverWrites() {
    h.rpc.mockImplementation(async (action: string, p?: unknown) => {
        const c = h.course as Course;
        const pl = p as Record<string, unknown>;
        if (action === 'academy:update_course' && typeof pl.title === 'string') c.title = pl.title.trim();
        if (action === 'academy:update_course' && typeof pl.description === 'string') c.description = pl.description.trim() as never;
        if (action === 'academy:update_course' && 'imageUrl' in pl) c.imageUrl = sanitizeImageUrl(pl.imageUrl) as never;
        if (action === 'academy:update_module' && typeof pl.title === 'string') c.outline[0].title = pl.title.trim();
        if (action === 'academy:update_lesson' && typeof pl.title === 'string') c.outline[0].lessons[0].title = pl.title.trim();
        if (action === 'academy:update_outcome' && typeof pl.description === 'string') c.competencies[0].description = pl.description.trim() as never;
        return {};
    });
}

beforeEach(() => {
    h.course = course();
    h.reads = 0;
    h.perms = new Set(['academy:view', 'academy:instruct']);
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.openAcademy.mockReset();
    h.addToast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

describe('a field keeps its last keystroke when the read after its save comes back trimmed', () => {
    it('the course name keeps the space typed last; the next word does not join the last', async () => {
        serverWrites();
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        const name = within(screen.getByTestId('details-fields')).getByRole('textbox', { name: /Name/ });
        await leave(name, 'Medic II ');
        expect(h.rpc).toHaveBeenCalledWith('academy:update_course', { courseId: C, title: 'Medic II' });
        await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Medic II'));
        expect(name).toHaveValue('Medic II ');
        // What it is: the full stop and the space after it stay for the next sentence.
        const what = within(screen.getByTestId('details-fields')).getByRole('textbox', { name: /What it is/ });
        const before = h.reads;
        await leave(what, 'Field care under fire. ');
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_course', { courseId: C, description: 'Field care under fire.' });
        await readAfter(before);
        expect(what).toHaveValue('Field care under fire. ');
    });

    it('a module and a lesson name typed in their rows keep the space typed last', async () => {
        serverWrites();
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        const module = screen.getByRole('textbox', { name: 'Name of module 1' });
        let before = h.reads;
        await leave(module, 'Triage ');
        expect(h.rpc).toHaveBeenCalledWith('academy:update_module', { moduleId: 1, title: 'Triage' });
        await readAfter(before);
        expect(module).toHaveValue('Triage ');
        const lesson = screen.getAllByTestId('outline-name').find((el) => (el as HTMLInputElement).value === 'Reading the scene') as HTMLInputElement;
        before = h.reads;
        await leave(lesson, 'Reading ');
        expect(h.rpc).toHaveBeenCalledWith('academy:update_lesson', { lessonId: 11, title: 'Reading' });
        await readAfter(before);
        expect(lesson).toHaveValue('Reading ');
    });

    it('"How it is judged" keeps the space after a full stop', async () => {
        serverWrites();
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await click(screen.getByRole('button', { name: 'Details of Stabilises a casualty unaided' }));
        const judged = screen.getByRole('textbox', { name: 'How it is judged' });
        const before = h.reads;
        await leave(judged, 'Judged on the practical night. ');
        expect(h.rpc).toHaveBeenCalledWith('academy:update_outcome', { outcomeId: 31, description: 'Judged on the practical night.' });
        await readAfter(before);
        expect(judged).toHaveValue('Judged on the practical night. ');
    });
});

describe('a lesson body written and not saved is never dropped unasked', () => {
    const writeBody = async () => {
        await click(screen.getByRole('button', { name: 'Details of Reading the scene' }));
        await click(await screen.findByRole('button', { name: 'Rewrite the body' }));
        expect(screen.getByTestId('lesson-body-save')).toBeInTheDocument();
    };

    it('a phase tab asks first: Keep it stays on Build with the body; Discard goes to the phase', async () => {
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await writeBody();
        h.confirm.mockImplementationOnce(async () => false);
        await click(phaseTab('Record'));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.openAcademy).not.toHaveBeenCalled();
        expect(screen.getByTestId('lesson-body-save')).toBeInTheDocument();
        await click(phaseTab('Record'));
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'record' } });
    });

    it('with nothing unsaved a phase tab goes at once; the crumb asks over a written body, and goes unasked once it is saved', async () => {
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await click(phaseTab('Run'));
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'run' } });
        h.openAcademy.mockReset();
        await writeBody();
        h.confirm.mockImplementationOnce(async () => false);
        await click(screen.getByText('Courses'));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.openAcademy).not.toHaveBeenCalled();
        await click(screen.getByTestId('lesson-body-save'));
        expect(h.rpc).toHaveBeenCalledWith('academy:update_lesson', { lessonId: 11, content: '<p>Look, then step in.</p>' });
        await waitFor(() => expect(screen.queryByTestId('lesson-body-save')).toBeNull());
        await click(screen.getByText('Courses'));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.openAcademy).toHaveBeenCalledWith('courses');
    });

    it('a written Return note: a phase tab keeps it (the header stays) and goes unasked; the crumb asks', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.course = course({ status: 'pending_approval' });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        const bar = screen.getByTestId('decision-bar');
        await click(within(bar).getByRole('button', { name: 'Return with a note' }));
        fireEvent.change(within(bar).getByTestId('return-note'), { target: { value: 'Split module 2.' } });
        await click(phaseTab('Record'));
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'record' } });
        h.confirm.mockImplementationOnce(async () => false);
        await click(screen.getByText('Courses'));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.openAcademy).not.toHaveBeenCalledWith('courses');
        expect(within(bar).getByTestId('return-note')).toHaveValue('Split module 2.');
    });

    // The acts that take Build out of edit (the opened row is drawn only while it is editable) ask first too.
    const acts = () => h.rpc.mock.calls.map((c) => c[0]);

    it('Submit for review asks first over a written body: Keep it sends nothing and keeps the body; Discard submits', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'academy:submit_course') (h.course as Course).status = 'pending_approval';
            return {};
        });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await writeBody();
        h.confirm.mockImplementationOnce(async () => false);
        await click(screen.getByTestId('submit-course'));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(acts()).toEqual([]);
        expect(screen.getByTestId('lesson-body-save')).toBeInTheDocument();
        const before = h.reads;
        await click(screen.getByTestId('submit-course'));
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(h.rpc).toHaveBeenCalledWith('academy:submit_course', { courseId: C });
        expect(acts()).toEqual(['academy:submit_course']);
        await readAfter(before);
        expect(screen.getByTestId('state-review')).toBeInTheDocument();
        expect(screen.queryByTestId('lesson-body-save')).toBeNull();
    });

    it('with nothing written, Submit for review goes unasked', async () => {
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await click(screen.getByTestId('submit-course'));
        expect(h.confirm).not.toHaveBeenCalled();
        expect(acts()).toEqual(['academy:submit_course']);
    });

    it('Archive it asks first over a written body: Keep it sends nothing and keeps the body and the ask; Discard archives', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.course = course({ status: 'published' });
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'academy:set_course_archived') (h.course as Course).status = 'archived';
            return {};
        });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await writeBody();
        await click(screen.getByTestId('archive'));
        h.confirm.mockImplementationOnce(async () => false);
        await click(within(screen.getByTestId('archive-ask')).getByRole('button', { name: 'Archive it' }));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(acts()).toEqual([]);
        expect(screen.getByTestId('lesson-body-save')).toBeInTheDocument();
        expect(screen.getByTestId('archive-ask')).toBeInTheDocument();
        const before = h.reads;
        await click(within(screen.getByTestId('archive-ask')).getByRole('button', { name: 'Archive it' }));
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(h.rpc).toHaveBeenCalledWith('academy:set_course_archived', { courseId: C, archived: true });
        expect(acts()).toEqual(['academy:set_course_archived']);
        await readAfter(before);
        expect(screen.getByTestId('restore')).toBeInTheDocument();
        expect(screen.queryByTestId('lesson-body-save')).toBeNull();
    });

    it('How it runs cannot take the outline while a body is written: Just an assessment is refused while any lesson exists', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        await writeBody();
        await click(screen.getByTestId('setup-open-delivery'));
        await click(within(screen.getByTestId('delivery-cards')).getByRole('radio', { name: /Just an assessment/ }));
        expect(screen.getByTestId('delivery-problem')).toBeInTheDocument();
        expect(within(screen.getByTestId('delivery-ask')).queryByRole('button', { name: 'Change it' })).toBeNull();
        expect(screen.getByTestId('lesson-body-save')).toBeInTheDocument();
        expect(acts()).toEqual([]);
    });
});

describe('a cover address typed by hand', () => {
    const openPaste = async () => {
        await click(screen.getByTestId('cover-pick'));
        const panel = screen.getByTestId('cover-panel');
        await click(within(panel).getByRole('radio', { name: 'Paste URL' }));
        return { panel, box: within(panel).getByRole('textbox') as HTMLInputElement };
    };

    it('never goes on a pause; one the server would store as no cover is refused on its line, never sent, and the cover is kept', async () => {
        serverWrites();
        h.course = course({ imageUrl: OLD_COVER });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        const { panel, box } = await openPaste();
        fireEvent.change(box, { target: { value: 'https://cdn.example.com/covers/new' } });
        // Past the 800 ms pause a typed field would save on: nothing goes.
        await act(async () => { await new Promise((r) => setTimeout(r, 1000)); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(within(panel).queryByRole('alert')).toBeNull();
        expect(box).toHaveValue('https://cdn.example.com/covers/new');
        // Leaving the box: refused on its line, never sent; the course keeps its cover and the box what was typed.
        await act(async () => { fireEvent.blur(box); });
        await waitFor(() => expect(within(panel).getByRole('alert')).toHaveTextContent(`Not saved. ${COVER_PROBLEM}`));
        expect(h.rpc).not.toHaveBeenCalled();
        expect((h.course as Course).imageUrl).toBe(OLD_COVER);
        expect(box).toHaveValue('https://cdn.example.com/covers/new');
        expect(within(panel).queryByText(/Saved/)).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('an image the server keeps waits past the pause too, then goes once on Enter', async () => {
        serverWrites();
        h.course = course({ imageUrl: OLD_COVER });
        render(<CourseWorkspace id={C} phase="build" />);
        await settle();
        const { panel, box } = await openPaste();
        fireEvent.change(box, { target: { value: 'https://cdn.example.com/covers/new.png' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 1000)); });
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('academy:update_course', { courseId: C, imageUrl: 'https://cdn.example.com/covers/new.png' });
        await waitFor(() => expect((h.course as Course).imageUrl).toBe('https://cdn.example.com/covers/new.png'));
        await waitFor(() => expect(within(panel).getByRole('status')).toHaveTextContent('Saved just now'));
        // Leaving after Enter sends nothing more.
        await act(async () => { fireEvent.blur(box); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('detailsPatch: an empty cover is no cover; an address the server would turn into none is the problem, never a patch', () => {
        expect(detailsPatch(C, 'imageUrl', '')).toEqual({ courseId: C, imageUrl: null });
        expect(detailsPatch(C, 'imageUrl', null)).toEqual({ courseId: C, imageUrl: null });
        expect(detailsPatch(C, 'imageUrl', ' https://cdn.example.com/a.webp ')).toEqual({ courseId: C, imageUrl: 'https://cdn.example.com/a.webp' });
        expect(detailsPatch(C, 'imageUrl', 'https://cdn.example.com/covers/new')).toBe(COVER_PROBLEM);
        expect(detailsPatch(C, 'imageUrl', 'http://cdn.example.com/a.png')).toBe(COVER_PROBLEM);
        // An upload whose preview could not be signed comes back as its bare key: asked again, not told the address is wrong.
        expect(detailsPatch(C, 'imageUrl', 'org/11111111-1111-4111-8111-111111111111/academy/aaaaaaaa-0000-4000-8000-000000000001.webp')).toBe(COVER_RETRY);
    });
});
