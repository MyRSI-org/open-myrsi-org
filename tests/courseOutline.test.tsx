import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act, fireEvent } from '@testing-library/react';

// =============================================================================
// The outline beside what it proves. A drag or an arrow (the buttons, or the arrow keys on the handle) posts the WHOLE
// intended order in one call, for modules, the lessons of a module and the competencies; the order shows at once and
// goes back when the write fails. A competency nothing teaches says "nothing teaches this yet"; a lesson that teaches
// nothing says "no competency". A lesson's links are its Prepares for chips. A new lesson is sent with what it prepares
// for. Every control is drawn only while Build is editable.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    // The lesson form reads its body through `academy_lesson` (its editors' read), never academy:get_course.
    subset: vi.fn(async (_s: string): Promise<unknown> => ({ academyLesson: { lessonId: 11, content: '<p>Look before you step in.</p>', videoUrl: 'https://youtu.be/scene' } })),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.subset } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../components/views/academy/LessonRichText', () => ({
    LessonContentEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
        <div data-testid="body-editor" data-value={value}><button type="button" onClick={() => onChange('<p>Look, then step in.</p>')}>Rewrite the body</button></div>
    ),
    LessonContentView: () => null,
}));

import CourseOutline from '../components/views/academy/workspace/CourseOutline';
import type { CourseStaff, WorkspaceRecord } from '../components/views/academy/workspace/workspaceModel';
import { ACADEMY_WORDS } from '../lib/academy';

const C = '00000000-0000-4000-8000-0000000000c1';
const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };

function fixture(more: Partial<WorkspaceRecord> = {}): { record: WorkspaceRecord; staff: CourseStaff } {
    const staff = {
        build: {
            links: [{ lessonId: 11, outcomeIds: [31] }, { lessonId: 12, outcomeIds: [31, 32] }, { lessonId: 13, outcomeIds: [] }],
            checks: [], settings: { unitId: null, minRankId: null, certificationId: null, instructors: [] },
            reviews: { rows: [], meta, next: null },
        },
        runs: { rows: [], meta, next: null },
        record: ok({ inFlight: 0, completed: 0, notAwarded: 0, withdrawn: 0 }),
    } as unknown as CourseStaff;
    const record = {
        id: C, title: 'Medic I', description: null, icon: null, imageUrl: null, status: 'draft', delivery: 'cohort', access: 'open',
        duration: { kind: 'summed', minutes: 45 }, award: ok(null),
        requirements: { unit: null, minRank: null, items: [], remedies: [] }, intakes: [], intakesOpen: 0,
        outline: [
            { id: 1, title: 'Triage under fire', lessons: [
                { id: 11, title: 'Reading the scene', minutes: 12 }, { id: 12, title: 'Sorting four casualties', minutes: 18 }, { id: 13, title: 'When to stop treating', minutes: 15 },
            ] },
            { id: 2, title: 'Bleeding and pressure', lessons: [] },
            { id: 3, title: 'Moving a casualty', lessons: [] },
        ],
        competencies: [
            { id: 31, title: 'Stabilises a casualty unaided', description: 'Judged on the practical night.', required: true },
            { id: 32, title: 'Calls a correct evac decision', description: null, required: true },
            { id: 33, title: 'Runs a two-medic scene', description: null, required: false },
        ],
        taughtBy: ok([]), you: ok({ enrolment: null, asked: [], watching: false, selfPaced: null }),
        staffSide: staff,
        ...more,
    } as unknown as WorkspaceRecord;
    return { record, staff };
}

const reload = vi.fn();
function draw(opts: { editable?: boolean; more?: Partial<WorkspaceRecord>; rail?: React.ReactNode } = {}) {
    const { record, staff } = fixture(opts.more);
    return render(<CourseOutline record={record} staff={staff} editable={opts.editable ?? true} reload={reload} rail={opts.rail} />);
}
const moduleOrder = () => screen.getAllByTestId('outline-module').map((m) => Number(m.getAttribute('data-module')));
const lessonOrder = () => screen.getAllByTestId('outline-lesson').map((m) => Number(m.getAttribute('data-lesson')));
const competencyOrder = () => screen.getAllByTestId('competency').map((m) => Number(m.getAttribute('data-competency')));
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.subset.mockReset();
    h.subset.mockImplementation(async () => ({ academyLesson: { lessonId: 11, content: '<p>Look before you step in.</p>', videoUrl: 'https://youtu.be/scene' } }));
    h.addToast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    reload.mockReset();
});

describe('the order: drag and arrows post the whole order', () => {
    it('modules: an arrow, the arrow keys on the handle and a drag each post every module in its new place', async () => {
        draw();
        expect(moduleOrder()).toEqual([1, 2, 3]);
        await click(screen.getByRole('button', { name: 'Move Triage under fire down' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_modules', { courseId: C, orderedIds: [2, 1, 3] });
        expect(moduleOrder()).toEqual([2, 1, 3]);
        await act(async () => { fireEvent.keyDown(screen.getByRole('button', { name: 'Move Moving a casualty' }), { key: 'ArrowUp' }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_modules', { courseId: C, orderedIds: [2, 3, 1] });
        const header = (id: number) => screen.getAllByTestId('outline-module').find((m) => m.getAttribute('data-module') === String(id))!.querySelector('[draggable="true"]')!;
        await act(async () => {
            fireEvent.dragStart(header(1));
            fireEvent.dragOver(header(2));
            fireEvent.drop(header(2));
        });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_modules', { courseId: C, orderedIds: [1, 2, 3] });
        expect(h.rpc).toHaveBeenCalledTimes(3);
    });

    it('lessons: within their module, by arrow and by drag; a lesson\'s drag never moves its module', async () => {
        draw();
        await click(screen.getByRole('button', { name: 'Move Sorting four casualties up' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_lessons', { moduleId: 1, orderedIds: [12, 11, 13] });
        expect(lessonOrder()).toEqual([12, 11, 13]);
        const row = (id: number) => screen.getAllByTestId('outline-lesson').find((l) => l.getAttribute('data-lesson') === String(id))!;
        await act(async () => {
            fireEvent.dragStart(row(13));
            fireEvent.dragOver(row(12));
            fireEvent.drop(row(12));
        });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_lessons', { moduleId: 1, orderedIds: [13, 12, 11] });
        expect(h.rpc.mock.calls.map((c) => c[0])).toEqual(['academy:reorder_lessons', 'academy:reorder_lessons']);
    });

    it('competencies: the arrows post their whole order too', async () => {
        draw();
        await click(screen.getByRole('button', { name: 'Move Runs a two-medic scene up' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_outcomes', { courseId: C, orderedIds: [31, 33, 32] });
        expect(competencyOrder()).toEqual([31, 33, 32]);
    });

    it('an arrow with nowhere to go is not drawn; a failed write puts the order back and says why', async () => {
        draw();
        expect(screen.queryByRole('button', { name: 'Move Triage under fire up' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Move Moving a casualty down' })).toBeNull();
        h.rpc.mockImplementation(async () => { throw new Error(ACADEMY_WORDS.COURSE_IN_REVIEW.words); });
        await click(screen.getByRole('button', { name: 'Move Bleeding and pressure up' }));
        expect(moduleOrder()).toEqual([1, 2, 3]);
        // Lane 1: said under the list's head, in the server's words; no toast.
        expect(within(screen.getByTestId('outline-card')).getByTestId('order-refusal')).toHaveTextContent(ACADEMY_WORDS.COURSE_IN_REVIEW.words);
        expect(h.addToast).not.toHaveBeenCalled();
    });
});

describe('what it proves, and the links', () => {
    it('each competency says how many lessons cover it, "nothing teaches this yet" where none does; a lesson teaching nothing says so', () => {
        draw();
        const cover = (id: number) => within(screen.getAllByTestId('competency').find((c) => c.getAttribute('data-competency') === String(id))!).getByTestId('coverage');
        expect(cover(31)).toHaveTextContent('2 lessons cover this');
        expect(cover(32)).toHaveTextContent('1 lesson covers this');
        expect(cover(33)).toHaveTextContent('nothing teaches this yet');
        const lesson13 = screen.getAllByTestId('outline-lesson').find((l) => l.getAttribute('data-lesson') === '13')!;
        expect(within(lesson13).getByTestId('lesson-unlinked')).toHaveTextContent('no competency');
        const lesson12 = screen.getAllByTestId('outline-lesson').find((l) => l.getAttribute('data-lesson') === '12')!;
        expect(within(lesson12).getAllByTestId('prepares-chip').map((c) => c.textContent)).toEqual(['Stabilises a casualty unaided', 'Calls a correct evac decision']);
    });

    it('a chip unlinks and "+ add" links, each one write', async () => {
        draw();
        await click(screen.getByRole('button', { name: 'Stop Reading the scene preparing for Stabilises a casualty unaided' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:link_lesson_outcome', { lessonId: 11, outcomeId: 31, linked: false });
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Add what When to stop treating prepares for' }), { target: { value: '33' } }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:link_lesson_outcome', { lessonId: 13, outcomeId: 33, linked: true });
    });
});

// A name is typed where it shows; a lesson or a competency opens under its row; each field sends its own key alone through its
// update action; a lesson's body keeps its Save and the discard question; Add puts a blank row in place; Delete is asked in
// the row.
const lessonRow = (id: number) => screen.getAllByTestId('outline-lesson').find((l) => l.getAttribute('data-lesson') === String(id))!;
const moduleRow = (id: number) => screen.getAllByTestId('outline-module').find((m) => m.getAttribute('data-module') === String(id))!;
const competencyRow = (id: number) => screen.getAllByTestId('competency').find((c) => c.getAttribute('data-competency') === String(id))!;
const lineOf = (field: HTMLElement) => field.parentElement!;
const openLesson = async (title: string) => { await click(screen.getByRole('button', { name: `Details of ${title}` })); };

describe('the rows edit in place', () => {
    it('a module renames in its row: typed, then left, it sends its name alone; no dialog, no Save, no toast', async () => {
        draw();
        const name = screen.getByRole('textbox', { name: 'Name of module 1' });
        expect(name).toHaveValue('Triage under fire');
        fireEvent.change(name, { target: { value: 'Triage under fire, part one' } });
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(name); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_module', { moduleId: 1, title: 'Triage under fire, part one' });
        expect(reload).toHaveBeenCalled();
        expect(within(lineOf(name)).getByRole('status')).toHaveTextContent('Saved just now');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a name saves as typed after the pause: nothing at 799 ms, its own key at 800', async () => {
        vi.useFakeTimers();
        try {
            draw();
            const name = screen.getByRole('textbox', { name: 'Name of competency 3' });
            fireEvent.change(name, { target: { value: 'Runs a three-medic scene' } });
            await act(async () => { vi.advanceTimersByTime(799); });
            expect(h.rpc).not.toHaveBeenCalled();
            await act(async () => { vi.advanceTimersByTime(1); });
            expect(h.rpc).toHaveBeenCalledWith('academy:update_outcome', { outcomeId: 33, title: 'Runs a three-medic scene' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('a blank name is refused on its line and never sent', async () => {
        draw();
        const name = screen.getByRole('textbox', { name: 'Name of lesson 1 in module 1' });
        fireEvent.change(name, { target: { value: '   ' } });
        await act(async () => { fireEvent.keyDown(name, { key: 'Enter' }); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(within(lineOf(name)).getByRole('alert')).toHaveTextContent('Not saved. Give the lesson a name.');
    });

    it('a row with the cursor in its name does not drag; left, it drags again', () => {
        draw();
        const name = screen.getByRole('textbox', { name: 'Name of lesson 1 in module 1' });
        expect(lessonRow(11)).toHaveAttribute('draggable', 'true');
        fireEvent.focus(name);
        expect(lessonRow(11)).not.toHaveAttribute('draggable');
        fireEvent.blur(name);
        expect(lessonRow(11)).toHaveAttribute('draggable', 'true');
    });
});

describe('a lesson opened in its row', () => {
    it('opens on its chevron, reads academy_lesson, and its video and minutes each send their own key; Esc closes it', async () => {
        draw();
        const chevron = screen.getByRole('button', { name: 'Details of Reading the scene' });
        expect(chevron).toHaveAttribute('aria-expanded', 'false');
        await click(chevron);
        expect(chevron).toHaveAttribute('aria-expanded', 'true');
        expect(h.subset).toHaveBeenCalledWith('academy_lesson&id=11');
        expect(h.rpc).not.toHaveBeenCalledWith('academy:get_course', expect.anything());
        const details = within(lessonRow(11)).getByTestId('lesson-details');
        const video = await within(details).findByRole('textbox', { name: 'Video' });
        expect(video).toHaveValue('https://youtu.be/scene');
        expect(within(details).getByTestId('body-editor')).toHaveAttribute('data-value', '<p>Look before you step in.</p>');
        fireEvent.change(video, { target: { value: '  https://vimeo.com/42  ' } });
        await act(async () => { fireEvent.blur(video); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_lesson', { lessonId: 11, videoUrl: 'https://vimeo.com/42' });
        const minutes = within(details).getByTestId('lesson-minutes');
        fireEvent.change(minutes, { target: { value: '20' } });
        await act(async () => { fireEvent.keyDown(minutes, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_lesson', { lessonId: 11, estimatedMinutes: 20 });
        expect(screen.queryByRole('dialog')).toBeNull();
        await act(async () => { fireEvent.keyDown(details, { key: 'Escape' }); });
        expect(within(lessonRow(11)).queryByTestId('lesson-details')).toBeNull();
    });

    it('minutes that are not a whole number say so and send nothing; emptied, they go as none', async () => {
        draw();
        await openLesson('Reading the scene');
        const minutes = within(lessonRow(11)).getByTestId('lesson-minutes');
        fireEvent.change(minutes, { target: { value: '1.5' } });
        await act(async () => { fireEvent.blur(minutes); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(lessonRow(11)).toHaveTextContent('A whole number of minutes from 1 to 1,440, or leave it empty.');
        fireEvent.change(minutes, { target: { value: '' } });
        await act(async () => { fireEvent.blur(minutes); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_lesson', { lessonId: 11, estimatedMinutes: null });
    });

    it('a body that cannot be read, or another lesson\'s, is said in the row with Try again; the minutes stay editable', async () => {
        h.subset.mockImplementation(async () => ({ academyLesson: { lessonId: 12, content: '<p>Not this one.</p>', videoUrl: null } }));
        draw();
        await openLesson('Reading the scene');
        expect(await within(lessonRow(11)).findByTestId('lesson-body-unavailable')).toHaveTextContent('The lesson’s body and video are unavailable.');
        expect(screen.queryByTestId('body-editor')).toBeNull();
        expect(within(lessonRow(11)).queryByRole('textbox', { name: 'Video' })).toBeNull();
        const minutes = within(lessonRow(11)).getByTestId('lesson-minutes');
        fireEvent.change(minutes, { target: { value: '30' } });
        await act(async () => { fireEvent.keyDown(minutes, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_lesson', { lessonId: 11, estimatedMinutes: 30 });
        h.subset.mockImplementation(async () => ({ academyLesson: { lessonId: 11, content: '<p>Look before you step in.</p>', videoUrl: null } }));
        await click(within(lessonRow(11)).getByRole('button', { name: 'Try again' }));
        expect(await within(lessonRow(11)).findByTestId('body-editor')).toBeInTheDocument();
    });

    it('the body keeps its Save (a document): writing sends nothing, Save sends the body alone', async () => {
        draw();
        await openLesson('Reading the scene');
        await screen.findByTestId('body-editor');
        expect(screen.queryByTestId('lesson-body-save')).toBeNull();
        await click(screen.getByRole('button', { name: 'Rewrite the body' }));
        expect(h.rpc).not.toHaveBeenCalled();
        await click(screen.getByTestId('lesson-body-save'));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_lesson', { lessonId: 11, content: '<p>Look, then step in.</p>' });
        expect(screen.queryByTestId('lesson-body-save')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
        // Saved, it closes without a question.
        await openLesson('Reading the scene');
        expect(h.confirm).not.toHaveBeenCalled();
        expect(within(lessonRow(11)).queryByTestId('lesson-details')).toBeNull();
    });

    it('closing the row, or folding its module, with a body written and not saved asks the discard question first', async () => {
        draw();
        await openLesson('Reading the scene');
        await click(await screen.findByRole('button', { name: 'Rewrite the body' }));
        h.confirm.mockImplementationOnce(async () => false);
        await openLesson('Reading the scene');
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Discard your changes?' }));
        expect(within(lessonRow(11)).getByTestId('lesson-details')).toBeInTheDocument();
        h.confirm.mockImplementationOnce(async () => false);
        await click(within(moduleRow(1)).getByRole('button', { name: 'Lessons in Triage under fire' }));
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(moduleRow(1)).toHaveAttribute('data-open', 'true');
        h.confirm.mockImplementationOnce(async () => true);
        await act(async () => { fireEvent.keyDown(within(lessonRow(11)).getByTestId('lesson-details'), { key: 'Escape' }); });
        expect(h.confirm).toHaveBeenCalledTimes(3);
        expect(within(lessonRow(11)).queryByTestId('lesson-details')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('a competency opened in its row', () => {
    it('how it is judged saves itself with its key alone; Required flips at once, goes back on a refusal and says why in the row', async () => {
        draw();
        await click(screen.getByRole('button', { name: 'Details of Stabilises a casualty unaided' }));
        const row = competencyRow(31);
        const judged = within(row).getByRole('textbox', { name: 'How it is judged' });
        expect(judged).toHaveValue('Judged on the practical night.');
        fireEvent.change(judged, { target: { value: '  On a live scene.  ' } });
        await act(async () => { fireEvent.blur(judged); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_outcome', { outcomeId: 31, description: 'On a live scene.' });
        let refuse: (e: unknown) => void = () => undefined;
        h.rpc.mockImplementationOnce(() => new Promise((_ok, no) => { refuse = no; }));
        const sw = within(row).getByRole('switch', { name: 'Required to pass' });
        expect(sw).toHaveAttribute('aria-checked', 'true');
        await click(sw);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:update_outcome', { outcomeId: 31, required: false });
        expect(within(row).getByTestId('required-tag')).toHaveTextContent('Optional');
        await act(async () => { refuse(new Error(ACADEMY_WORDS.COURSE_IN_REVIEW.words)); });
        expect(within(row).getByTestId('required-tag')).toHaveTextContent('Required');
        expect(within(row).getByTestId('required-refusal')).toHaveTextContent(ACADEMY_WORDS.COURSE_IN_REVIEW.words);
        expect(h.addToast).not.toHaveBeenCalled();
    });
});

describe('Add puts a blank row in place', () => {
    it('Add module: a blank row with the cursor in it; Enter makes it with its name; it stands until the next read', async () => {
        const { record, staff } = fixture();
        const view = render(<CourseOutline record={record} staff={staff} editable reload={reload} />);
        await click(screen.getByTestId('add-module'));
        const input = screen.getByRole('textbox', { name: 'Name of the new module' });
        expect(input).toHaveFocus();
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.change(input, { target: { value: 'Night practice' } });
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('academy:create_module', { courseId: C, title: 'Night practice' });
        expect(reload).toHaveBeenCalled();
        expect(screen.getByTestId('draft-module')).toHaveTextContent('Night practice');
        const next = { ...record, outline: [...record.outline, { id: 4, title: 'Night practice', lessons: [] }] } as WorkspaceRecord;
        view.rerender(<CourseOutline record={next} staff={staff} editable reload={reload} />);
        expect(screen.queryByTestId('draft-module')).toBeNull();
        expect(moduleOrder()).toEqual([1, 2, 3, 4]);
    });

    it('a new lesson is made in its module with what it prepares for, picked in the row before it exists', async () => {
        draw();
        await click(screen.getByRole('button', { name: 'Add a lesson to Triage under fire' }));
        const input = screen.getByRole('textbox', { name: 'Name of the new lesson' });
        expect(input).toHaveFocus();
        fireEvent.change(input, { target: { value: 'Tourniquets' } });
        const chip = within(screen.getByTestId('draft-prepares')).getByRole('button', { name: 'Calls a correct evac decision' });
        await act(async () => { fireEvent.mouseDown(chip); fireEvent.click(chip); });
        expect(chip).toHaveAttribute('aria-pressed', 'true');
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenCalledWith('academy:create_lesson', { moduleId: 1, title: 'Tourniquets', outcomeIds: [32] });
    });

    it('leaving a named new row makes it; an empty one left goes without a write; Esc drops a typed one', async () => {
        draw();
        await click(screen.getByRole('button', { name: 'Add a lesson to Bleeding and pressure' }));
        const lesson = screen.getByRole('textbox', { name: 'Name of the new lesson' });
        fireEvent.change(lesson, { target: { value: 'Pressure points' } });
        await act(async () => { fireEvent.blur(lesson); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:create_lesson', { moduleId: 2, title: 'Pressure points', outcomeIds: [] });
        h.rpc.mockClear();
        await click(screen.getByTestId('add-competency'));
        await act(async () => { fireEvent.blur(screen.getByRole('textbox', { name: 'Name of the new competency' })); });
        expect(screen.queryByTestId('draft-competency')).toBeNull();
        await click(screen.getByTestId('add-competency'));
        const comp = screen.getByRole('textbox', { name: 'Name of the new competency' });
        fireEvent.change(comp, { target: { value: 'Calls the medevac' } });
        await act(async () => { fireEvent.keyDown(comp, { key: 'Escape' }); });
        expect(screen.queryByTestId('draft-competency')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a refused new row stays in place with the server\'s words and Try again; no toast', async () => {
        draw();
        h.rpc.mockImplementationOnce(async () => { throw new Error(ACADEMY_WORDS.COURSE_IN_REVIEW.words); });
        await click(screen.getByTestId('add-competency'));
        const comp = screen.getByRole('textbox', { name: 'Name of the new competency' });
        fireEvent.change(comp, { target: { value: 'Calls the medevac' } });
        await act(async () => { fireEvent.keyDown(comp, { key: 'Enter' }); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:create_outcome', { courseId: C, title: 'Calls the medevac' });
        const draft = screen.getByTestId('draft-competency');
        expect(within(draft).getByRole('alert')).toHaveTextContent(`Not saved. ${ACADEMY_WORDS.COURSE_IN_REVIEW.words}`);
        expect(comp).toHaveValue('Calls the medevac');
        expect(h.addToast).not.toHaveBeenCalled();
        await click(within(draft).getByRole('button', { name: 'Try again' }));
        expect(h.rpc).toHaveBeenCalledTimes(2);
    });
});

describe('Delete is asked in the row', () => {
    it('a module: Keep it puts the line back, a refusal is said in the ask, Yes deletes; never a dialog', async () => {
        draw();
        await click(within(moduleRow(2)).getByRole('button', { name: 'Delete this module' }));
        const ask = within(moduleRow(2)).getByRole('group', { name: 'Delete it?' });
        expect(ask).not.toHaveTextContent('Its lessons go too.');
        await click(within(ask).getByRole('button', { name: 'Keep it' }));
        expect(within(moduleRow(2)).queryByRole('group', { name: 'Delete it?' })).toBeNull();
        expect(within(moduleRow(2)).getByRole('button', { name: 'Delete this module' })).toHaveFocus();
        await click(within(moduleRow(1)).getByRole('button', { name: 'Delete this module' }));
        const ask1 = within(moduleRow(1)).getByRole('group', { name: 'Delete it?' });
        expect(ask1).toHaveTextContent('Its lessons go too.');
        h.rpc.mockImplementationOnce(async () => { throw new Error(ACADEMY_WORDS.COURSE_IN_REVIEW.words); });
        await click(within(ask1).getByRole('button', { name: 'Yes' }));
        expect(within(ask1).getByRole('alert')).toHaveTextContent(ACADEMY_WORDS.COURSE_IN_REVIEW.words);
        await click(within(ask1).getByRole('button', { name: 'Yes' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:delete_module', { moduleId: 1 });
        expect(moduleRow(1)).toHaveAttribute('hidden');
        expect(h.confirm).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a lesson and a competency are deleted from their opened rows', async () => {
        draw();
        await openLesson('Reading the scene');
        await click(within(lessonRow(11)).getByRole('button', { name: 'Delete this lesson' }));
        await click(within(within(lessonRow(11)).getByRole('group', { name: 'Delete it?' })).getByRole('button', { name: 'Yes' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:delete_lesson', { lessonId: 11 });
        await click(screen.getByRole('button', { name: 'Details of Runs a two-medic scene' }));
        await click(within(competencyRow(33)).getByRole('button', { name: 'Delete this competency' }));
        const ask = within(competencyRow(33)).getByRole('group', { name: 'Delete it?' });
        expect(ask).toHaveTextContent('Its verdicts go too.');
        await click(within(ask).getByRole('button', { name: 'Yes' }));
        expect(h.rpc).toHaveBeenLastCalledWith('academy:delete_outcome', { outcomeId: 33 });
        expect(h.confirm).not.toHaveBeenCalled();
    });
});

describe('the phase gate and the manager\'s part', () => {
    it('not editable: the order, the chips and the coverage show, and no control is drawn', () => {
        draw({ editable: false });
        const outline = screen.getByTestId('course-outline');
        // Folding a module is reading, not editing: the folds are disclosures (aria-expanded), and nothing else is a button.
        expect(within(outline).queryAllByRole('button').filter((b) => !b.hasAttribute('aria-expanded'))).toEqual([]);
        expect(within(outline).getAllByTestId('module-fold').every((b) => b.hasAttribute('aria-expanded'))).toBe(true);
        expect(within(outline).queryAllByRole('combobox')).toEqual([]);
        expect(within(outline).queryAllByRole('textbox')).toEqual([]);
        expect(screen.queryAllByTestId('row-open')).toEqual([]);
        expect(screen.queryAllByTestId('move-controls')).toEqual([]);
        expect(outline.querySelectorAll('[draggable="true"]')).toHaveLength(0);
        expect(screen.getAllByTestId('coverage')).toHaveLength(3);
    });

    it('The rail sits above What it proves, beside the outline; no "Make this assessment-only" (How it runs is the one way)', () => {
        draw({ rail: <div data-testid="the-rail" /> });
        const rail = screen.getByTestId('outline-rail');
        expect(rail.firstElementChild).toBe(screen.getByTestId('the-rail'));
        expect(within(rail).getByTestId('proves-card')).toBeInTheDocument();
        expect(within(rail).queryByTestId('outline-card')).toBeNull();
        expect(screen.getByTestId('outline-card')).toBeInTheDocument();
        expect(screen.queryByTestId('make-assessment')).toBeNull();
        expect(screen.queryByRole('button', { name: /assessment/i })).toBeNull();
    });

    it('an assessment has no outline: What it proves alone, without lesson coverage', () => {
        draw({ more: { delivery: 'assessment', outline: [] } as Partial<WorkspaceRecord> });
        expect(screen.queryByTestId('outline-card')).toBeNull();
        expect(screen.getByTestId('proves-card')).toBeInTheDocument();
        expect(screen.queryAllByTestId('coverage')).toEqual([]);
    });
});

describe('The queued move, the folds, the line and the row shape', () => {
    it('a second move made while the first order is saving waits and goes when it settles; the outline never jumps back', async () => {
        const releases: Array<(v: unknown) => void> = [];
        h.rpc.mockImplementation(() => new Promise((r) => { releases.push(r); }));
        draw();
        const handle = () => screen.getByRole('button', { name: 'Move Triage under fire' });
        await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowDown' }); });
        await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowDown' }); });
        // One write in flight, the second move shown at once and held.
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_modules', { courseId: C, orderedIds: [2, 1, 3] });
        expect(moduleOrder()).toEqual([2, 3, 1]);
        await act(async () => { releases[0]({}); });
        // The first settled: the newest whole order goes, and the outline still shows it.
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:reorder_modules', { courseId: C, orderedIds: [2, 3, 1] });
        expect(moduleOrder()).toEqual([2, 3, 1]);
        await act(async () => { releases[1]({}); });
        expect(moduleOrder()).toEqual([2, 3, 1]);
        // Lane 1: the order on screen is the answer; no "Order saved" toast. The record is read again once the last write landed.
        expect(h.addToast).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalled();
    });

    it('lessons queue the same way: three quick moves send two writes, the last the newest order', async () => {
        const releases: Array<(v: unknown) => void> = [];
        h.rpc.mockImplementation(() => new Promise((r) => { releases.push(r); }));
        draw();
        const handle = () => screen.getByRole('button', { name: 'Move When to stop treating' });
        await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowUp' }); });
        await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowUp' }); });
        expect(lessonOrder()).toEqual([13, 11, 12]);
        await act(async () => { releases[0]({}); });
        expect(h.rpc.mock.calls.map((c) => c[1])).toEqual([{ moduleId: 1, orderedIds: [11, 13, 12] }, { moduleId: 1, orderedIds: [13, 11, 12] }]);
        await act(async () => { releases[1]({}); });
        expect(lessonOrder()).toEqual([13, 11, 12]);
    });

    it('a refused move drops the move queued behind it, draws the record\'s order back and says why', async () => {
        const settles: Array<{ ok: (v: unknown) => void; no: (e: unknown) => void }> = [];
        h.rpc.mockImplementation(() => new Promise((ok, no) => { settles.push({ ok, no }); }));
        draw();
        const handle = () => screen.getByRole('button', { name: 'Move Triage under fire' });
        await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowDown' }); });
        await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowDown' }); });
        await act(async () => { settles[0].no(new Error(ACADEMY_WORDS.COURSE_IN_REVIEW.words)); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(moduleOrder()).toEqual([1, 2, 3]);
        expect(within(screen.getByTestId('outline-card')).getByTestId('order-refusal')).toHaveTextContent(ACADEMY_WORDS.COURSE_IN_REVIEW.words);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('modules fold (1i): the first and any with no lessons open; a fold shows and hides its lessons', async () => {
        const outline = [
            { id: 1, title: 'Triage under fire', lessons: [{ id: 11, title: 'Reading the scene', minutes: 12 }] },
            { id: 2, title: 'Bleeding and pressure', lessons: [{ id: 21, title: 'Pressure points', minutes: 20 }] },
            { id: 3, title: 'Moving a casualty', lessons: [] },
        ];
        draw({ more: { outline } as Partial<WorkspaceRecord> });
        const mod = (id: number) => screen.getAllByTestId('outline-module').find((m) => m.getAttribute('data-module') === String(id))!;
        expect([1, 2, 3].map((id) => mod(id).getAttribute('data-open'))).toEqual(['true', 'false', 'true']);
        expect(lessonOrder()).toEqual([11]);
        const fold2 = within(mod(2)).getByRole('button', { name: 'Lessons in Bleeding and pressure' });
        expect(fold2).toHaveAttribute('aria-expanded', 'false');
        await click(fold2);
        expect(fold2).toHaveAttribute('aria-expanded', 'true');
        expect(lessonOrder()).toEqual([11, 21]);
        await click(within(mod(1)).getByRole('button', { name: 'Lessons in Triage under fire' }));
        expect(lessonOrder()).toEqual([21]);
    });

    it('the outline\'s line gives modules, lessons and the time they add up to; Add module heads the card', () => {
        draw();
        expect(screen.getByTestId('outline-words')).toHaveTextContent('3 modules · 3 lessons · 45m');
        const card = screen.getByTestId('outline-card');
        const buttons = within(card).getAllByRole('button');
        expect(within(card).getByTestId('add-module')).toBe(buttons[0]);
    });

    it('the move controls keep a fixed slot: an arrow with nowhere to go leaves its space, so every row has three', () => {
        draw();
        for (const controls of screen.getAllByTestId('move-controls')) expect(controls.children).toHaveLength(3);
        // The first module's own controls (its header's, ahead of its lessons'): no up, so one empty slot.
        const header = screen.getAllByTestId('outline-module')[0].querySelector<HTMLElement>('[data-testid="move-controls"]')!;
        expect(within(header).getAllByTestId('move-slot')).toHaveLength(1);
        expect(within(header).queryByRole('button', { name: 'Move Triage under fire up' })).toBeNull();
    });
});

// The plan's Academy R rows); a link or an unlink paints its chip at once (the kit's usePendingAct), the coverage with it;
// two chips in a row both go (no "Wait for the last change"); a refusal takes the chip back and is said under the lesson's
// chips. No toast.
describe('(3/3): the links paint at once', () => {
    it('an unlinked chip goes at once and the coverage with it; a second unlink while the first is out goes too', async () => {
        const releases: Array<(v: unknown) => void> = [];
        h.rpc.mockImplementation(() => new Promise((r) => { releases.push(r); }));
        draw();
        const cover = (id: number) => within(competencyRow(id)).getByTestId('coverage');
        expect(cover(31)).toHaveTextContent('2 lessons cover this');
        await click(within(lessonRow(12)).getByRole('button', { name: 'Stop Sorting four casualties preparing for Stabilises a casualty unaided' }));
        expect(within(lessonRow(12)).getAllByTestId('prepares-chip').map((c) => c.textContent)).toEqual(['Calls a correct evac decision']);
        expect(cover(31)).toHaveTextContent('1 lesson covers this');
        await click(within(lessonRow(12)).getByRole('button', { name: 'Stop Sorting four casualties preparing for Calls a correct evac decision' }));
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(h.rpc).toHaveBeenLastCalledWith('academy:link_lesson_outcome', { lessonId: 12, outcomeId: 32, linked: false });
        expect(within(lessonRow(12)).getByTestId('lesson-unlinked')).toHaveTextContent('no competency');
        expect(cover(32)).toHaveTextContent('nothing teaches this yet');
        await act(async () => { releases.forEach((r) => r({})); });
        expect(reload).toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a linked chip shows at once; a refusal takes it back and says why under the lesson\'s chips', async () => {
        let refuse!: (e: Error) => void;
        h.rpc.mockImplementation(() => new Promise((_ok, no) => { refuse = no; }));
        draw();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Add what When to stop treating prepares for' }), { target: { value: '33' } }); });
        expect(within(lessonRow(13)).getAllByTestId('prepares-chip').map((c) => c.textContent)).toEqual(['Runs a two-medic scene']);
        expect(within(lessonRow(13)).queryByTestId('lesson-unlinked')).toBeNull();
        await act(async () => { refuse(new Error(ACADEMY_WORDS.COURSE_IN_REVIEW.words)); });
        expect(within(lessonRow(13)).queryAllByTestId('prepares-chip')).toEqual([]);
        expect(within(lessonRow(13)).getByTestId('link-refusal')).toHaveTextContent(ACADEMY_WORDS.COURSE_IN_REVIEW.words);
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
