import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';

// =============================================================================
// Courses: `academy_courses` on the kit FilterBar (the title search, the stage partition as the counted quick row,
// Access as a facet, the sort as the view control, every one sent to the server, which filters in SQL) and the kit Pager
// on the server's cursor, its total the partition's exact count. A row says its stage and what comes next, and opens its
// workspace on the phase its stage is in. Unavailable on a failed read, "none" only on a read that succeeded. New
// course: the three ways to take a course, chosen before it exists; then its Build.
// =============================================================================

const h = vi.hoisted(() => ({
    reads: [] as string[],
    answer: null as null | ((q: URLSearchParams) => unknown),
    openAcademy: vi.fn(),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    addToast: vi.fn(),
    perms: new Set<string>(['academy:view', 'academy:instruct']),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            const q = new URLSearchParams(subset.slice(subset.indexOf('&') + 1));
            const r = h.answer ? h.answer(q) : null;
            if (r instanceof Error) throw r;
            return structuredClone(r);
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const fmt = Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } });
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));

import CoursesPage from '../components/views/academy/courses/CoursesPage';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, more: Record<string, unknown> = {}) => ({
    id: uuid(n), title: `Course ${n}`, stage: 'draft', delivery: 'cohort', access: 'gated', updatedAt: '2026-10-01T10:00:00.000Z', award: null, ...more,
});
const COUNTS = { draft: 2, review: 1, published: 3, running: 1, archived: 4 };
const page = (rows: unknown[], next: string | null = null, counts: Record<string, number> = COUNTS) => ({
    academyCourses: rows, academyCoursesMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null }, academyCoursesNext: next,
    academyCoursesCounts: counts,
});
const rows = () => screen.queryAllByTestId('course-row-title').map((t) => t.textContent);
const quick = () => within(screen.getByRole('group', { name: 'Stage' }));
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the courses' })).toBeNull());
const mount = (creating = false, onCreatingDone = () => undefined) => render(<CoursesPage creating={creating} onCreatingDone={onCreatingDone} />);

beforeEach(() => {
    h.reads = [];
    h.openAcademy.mockReset();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.addToast.mockReset();
    h.perms = new Set(['academy:view', 'academy:instruct']);
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
    h.answer = () => page([
        row(1, { title: 'Medic I', stage: 'review', award: { id: 9, name: 'Field Medic' } }),
        row(2, { title: 'Solo Flight', stage: 'running', delivery: 'self_paced', access: 'open' }),
        row(3, { title: 'Check Ride', stage: 'archived', delivery: 'assessment' }),
        row(4, { title: 'Gunnery', stage: 'draft' }),
    ]);
});

describe('Courses: the partition, the rows, the Pager', () => {
    it('the stage partition is the counted quick row, every count the server\'s exact one, All their sum', async () => {
        mount();
        await settle();
        const counted = (name: string) => quick().getByRole('button', { name: new RegExp(`^${name}`) }).textContent;
        expect(counted('All')).toContain('11');
        expect(counted('Draft')).toContain('2');
        expect(counted('In review')).toContain('1');
        expect(counted('Published')).toContain('3');
        expect(counted('Running')).toContain('1');
        expect(counted('Archived')).toContain('4');
    });

    it('a stage, the search, Access and the sort go to the server; the Pager totals the stage\'s exact count', async () => {
        mount();
        await settle();
        expect(h.reads[0]).toBe('academy_courses&limit=25');
        await act(async () => { quick().getByRole('button', { name: /^Archived/ }).click(); });
        await settle();
        expect(h.reads.at(-1)).toBe('academy_courses&limit=25&stage=archived');
        // The partition is counted under the search and Access, never the stage, so it holds across stages.
        expect(quick().getByRole('button', { name: /^Draft/ }).textContent).toContain('2');
        expect(screen.getByRole('navigation', { name: 'Course pages' })).toHaveTextContent('4 courses');
        await act(async () => { screen.getByRole('radio', { name: 'Newest change' }).click(); });
        await settle();
        expect(h.reads.at(-1)).toBe('academy_courses&limit=25&stage=archived&sort=updated');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the courses by title' }), { target: { value: 'medic' } });
        await waitFor(() => expect(h.reads.at(-1)).toBe('academy_courses&limit=25&q=medic&stage=archived&sort=updated'));
    });

    it('a row: its stage and what comes next; it opens the workspace on the phase its stage is in', async () => {
        mount();
        await settle();
        expect(rows()).toEqual(['Medic I', 'Solo Flight', 'Check Ride', 'Gunnery']);
        const stages = screen.getAllByTestId('course-row-stage').map((s) => s.textContent);
        expect(stages).toEqual(['In review', 'Running', 'Archived', 'Draft']);
        const next = screen.getAllByTestId('course-row-next').map((s) => s.textContent);
        expect(next).toEqual(['With a Learning Manager', 'People in flight', 'Out of the catalogue', 'Finish it and submit it']);
        const open = async (title: string) => { await act(async () => { fireEvent.click(screen.getByText(title)); }); };
        await open('Medic I');
        expect(h.openAcademy).toHaveBeenLastCalledWith(null, { record: { kind: 'course', id: uuid(1), phase: 'build' } });
        await open('Solo Flight');
        expect(h.openAcademy).toHaveBeenLastCalledWith(null, { record: { kind: 'course', id: uuid(2), phase: 'run' } });
        await open('Check Ride');
        expect(h.openAcademy).toHaveBeenLastCalledWith(null, { record: { kind: 'course', id: uuid(3), phase: 'record' } });
    });

    it('a Learning Manager reads a course in review as theirs to decide', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        mount();
        await settle();
        expect(screen.getAllByTestId('course-row-next')[0]).toHaveTextContent('Read it and decide');
    });

    it('Older reads the next page by the server\'s cursor', async () => {
        const many = { draft: 26, review: 0, published: 0, running: 0, archived: 0 };
        h.answer = (q) => (q.get('after') ? page([row(9, { title: 'Zulu' })], null, many) : page([row(1, { title: 'Alpha' })], 'CUR1', many));
        mount();
        await settle();
        await act(async () => { screen.getByRole('button', { name: /Older|Next/ }).click(); });
        await waitFor(() => expect(rows()).toEqual(['Zulu']));
        expect(h.reads.at(-1)).toBe('academy_courses&limit=25&after=CUR1');
    });
});

describe('Courses: honest results', () => {
    it('a read that failed is Unavailable in words with Try again, never an empty list or a 0', async () => {
        h.answer = () => Object.assign(new Error('down'), { status: 500 });
        mount();
        await waitFor(() => expect(screen.getByTestId('courses-unavailable')).toBeInTheDocument());
        expect(screen.getByTestId('courses-unavailable')).toHaveTextContent("Couldn't read the courses.");
        expect(screen.queryByTestId('courses-empty')).toBeNull();
        expect(quick().getByRole('button', { name: /^Draft/ }).textContent).not.toMatch(/\d/);
    });

    it('an answer not in its shape is a failed read too', async () => {
        h.answer = () => ({ academyCourses: [row(1)], academyCoursesMeta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null }, academyCoursesNext: null });
        mount();
        await waitFor(() => expect(screen.getByTestId('courses-unavailable')).toBeInTheDocument());
    });

    it('none only on a read that succeeded: "No courses yet", or "No courses match" while narrowed', async () => {
        h.answer = () => page([], null, { draft: 0, review: 0, published: 0, running: 0, archived: 0 });
        mount();
        await waitFor(() => expect(screen.getByTestId('courses-empty')).toHaveTextContent('No courses yet.'));
        await act(async () => { quick().getByRole('button', { name: /^Draft/ }).click(); });
        await waitFor(() => expect(screen.getByTestId('courses-empty')).toHaveTextContent('No courses match.'));
    });
});

describe('New course', () => {
    it('the three ways to take it, a name and a choice required, then create_course and its Build', async () => {
        const done = vi.fn();
        h.rpc.mockImplementation(async () => ({ id: uuid(77) }));
        mount(true, done);
        await settle();
        const form = within(screen.getByTestId('new-course'));
        expect(form.getAllByRole('radio').map((r) => r.closest('label')?.textContent ?? '')).toEqual([
            expect.stringContaining('Together, on a date'), expect.stringContaining('Alone, any time'), expect.stringContaining('Just an assessment'),
        ]);
        // Nothing chosen: the form's own required fields stop it; nothing is sent.
        await act(async () => { screen.getByTestId('new-course-create').click(); });
        expect(h.rpc).not.toHaveBeenCalled();
        // Sweep: nothing chosen is said in words at the choice, never left to the browser alone.
        expect(screen.getByTestId('new-course-delivery-problem')).toHaveTextContent('Choose how people take it.');
        // A name of spaces is no name.
        fireEvent.change(form.getByRole('textbox', { name: /Name/ }), { target: { value: '   ' } });
        await act(async () => { form.getByRole('radio', { name: /Just an assessment/ }).click(); });
        await act(async () => { screen.getByTestId('new-course-create').click(); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.getByText('Give the course a name.')).toBeInTheDocument();
        expect(screen.queryByTestId('new-course-delivery-problem')).toBeNull();
        fireEvent.change(form.getByRole('textbox', { name: /Name/ }), { target: { value: '  Check Ride  ' } });
        await act(async () => { screen.getByTestId('new-course-create').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:create_course', { title: 'Check Ride', description: null, delivery: 'assessment' });
        expect(done).toHaveBeenCalled();
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: uuid(77), phase: 'build' } });
    });

    it('a refusal says the server\'s words and keeps the form', async () => {
        const done = vi.fn();
        h.rpc.mockImplementation(async () => { throw new Error('Course title is required.'); });
        mount(true, done);
        await settle();
        const form = within(screen.getByTestId('new-course'));
        fireEvent.change(form.getByRole('textbox', { name: /Name/ }), { target: { value: 'Medic II' } });
        await act(async () => { form.getByRole('radio', { name: /Together, on a date/ }).click(); });
        await act(async () => { screen.getByTestId('new-course-create').click(); });
        // The dialog's own refusal line says it while the form stays open; no error toast.
        expect(await screen.findByText('Course title is required.')).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalledWith('Course title is required.', null, '', { variant: 'error' });
        expect(done).not.toHaveBeenCalled();
        expect(h.openAcademy).not.toHaveBeenCalled();
    });
});
