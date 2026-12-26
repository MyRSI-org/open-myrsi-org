import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent, cleanup } from '@testing-library/react';

// =============================================================================
// The player. Two tracks never merged: what you ticked and what an instructor judged are two meters with their own words.
// How this ends names its three steps and where each stands: you read it, an instructor judges it (a not yet said), a
// Learning Manager certifies it. What you were told shows on your own enrolment only, and so do the learner's controls
// (ticks, My notes, Withdraw); anyone else the reader admits reads it. Mark complete and continue ticks the lesson and
// moves on; My notes saves your note on the lesson. Each failure is Unavailable in words; the ONE 404 says its words.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    enrolment: null as unknown,
    fail: null as null | number,
    answer: null as null | (() => Promise<unknown>),
    reads: [] as string[],
    me: 55,
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.answer) return h.answer();
            if (h.fail !== null) throw Object.assign(new Error('down'), { status: h.fail });
            return structuredClone({ academyEnrolment: h.enrolment });
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt, useAuth: () => ({ currentUser: { id: h.me } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import EnrolmentPlayer from '../components/views/academy/player/EnrolmentPlayer';
import { endingLadder, landEnrolment } from '../components/views/academy/player/playerModel';

const E = '00000000-0000-4000-8000-0000000000e1';
const C = '00000000-0000-4000-8000-0000000000c1';
const R = '00000000-0000-4000-8000-000000000051';
const meta = (n: number) => ({ cap: 50, returned: n, saturated: false, oldestIncludedAt: null });
const kell = { id: 10, name: 'Kell Varen', avatarUrl: null };
const tess = { id: 20, name: 'Tess Aldren', avatarUrl: null };
const lesson = (id: number, title: string, moduleId: number, tickedAt: string | null, more: Record<string, unknown> = {}) => ({
    moduleId, moduleTitle: moduleId === 1 ? 'Stabilising' : 'Recovery', id, title, minutes: 15, tickedAt, content: null, videoUrl: null, ...more,
});

function enrolment(more: Record<string, unknown> = {}) {
    return {
        id: E, status: 'in_progress', source: 'self', enrolledAt: '2026-09-12T09:02:00.000Z',
        learner: { id: 55, name: 'Mira Sovik', avatarUrl: null },
        course: { id: C, title: 'Search and Rescue II', delivery: 'cohort', certificate: { id: 9, name: 'SAR Pilot II' } },
        run: { id: R, title: 'Intake 4', status: 'scheduled', isImplicit: false, startsAt: '2099-09-19T19:30:00.000Z', endsAt: null },
        answer: 'yes', attendance: null, presentMinutes: null,
        lessons: [
            lesson(1, 'Patch kits and their limits', 1, '2026-09-13T00:00:00.000Z'),
            lesson(2, 'Stabilising a hull breach', 1, null, { content: null }),
            lesson(3, 'Towing a dead hull', 2, null),
        ],
        competencies: [
            { outcomeId: 31, title: 'Pilots a recovery approach', required: true, verdict: 'competent', assessor: kell, at: '2026-09-19T21:00:00.000Z', note: null },
            { outcomeId: 32, title: 'Seals a breach solo', required: true, verdict: 'not_yet_competent', assessor: kell, at: '2026-09-19T21:14:00.000Z', note: 're-run the drill on the night lift' },
            { outcomeId: 33, title: 'Runs comms during a lift', required: false, verdict: null, assessor: null, at: null, note: null },
        ],
        recommended: null, completed: null, awarded: null, notAwarded: null,
        mine: {
            notes: [{ lessonId: 2, body: 'Seal first.', updatedAt: '2026-09-14T10:00:00.000Z' }],
            told: [
                { id: 3, type: 'academy_not_yet', title: 'Not yet competent: Seals a breach solo', at: '2026-09-19T21:14:00.000Z' },
                { id: 1, type: 'academy_added', title: 'You were added to SAR II, intake 4.', at: '2026-09-12T09:02:00.000Z' },
            ],
            toldMeta: meta(2),
        },
        ...more,
    };
}

const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading this enrolment' })).toBeNull());
const mount = async () => { const r = render(<EnrolmentPlayer id={E} />); await settle(); return r; };
const steps = () => screen.getAllByTestId('ending-step').map((s) => [s.getAttribute('data-step'), s.getAttribute('data-state')]);

beforeEach(() => {
    h.enrolment = enrolment();
    h.fail = null;
    h.answer = null;
    h.reads = [];
    h.me = 55;
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.openAcademy.mockReset();
    h.addToast.mockReset();
});

describe('two tracks, never merged', () => {
    it('Read and Judged are two meters, each its own count and verb; a full Read says nothing about Judged', async () => {
        const a = await mount();
        const meters = screen.getAllByRole('meter');
        expect(meters.map((m) => [m.getAttribute('aria-label'), m.getAttribute('aria-valuetext')])).toEqual([
            ['Read', '1 of 3 lessons ticked'],
            ['Judged', '2 of 3 competencies judged'],
        ]);
        a.unmount();
        h.enrolment = enrolment({ lessons: [lesson(1, 'One', 1, '2026-09-13T00:00:00.000Z')], competencies: [{ outcomeId: 31, title: 'Pilots', required: true, verdict: null, assessor: null, at: null, note: null }] });
        await mount();
        expect(screen.getAllByRole('meter').map((m) => m.getAttribute('aria-valuetext'))).toEqual(['1 of 1 lesson ticked', '0 of 1 competency judged']);
        expect(steps()).toEqual([['read', 'done'], ['judged', 'waiting'], ['certified', 'waiting']]);
    });
});

describe('how this ends: three steps, named', () => {
    it('you read it, an instructor judges it (a not yet said), a Learning Manager certifies it', async () => {
        await mount();
        const ladder = screen.getByTestId('ending-ladder');
        expect(steps()).toEqual([['read', 'now'], ['judged', 'warn'], ['certified', 'waiting']]);
        expect(ladder).toHaveTextContent('You work through the lessons');
        expect(ladder).toHaveTextContent('An instructor judges the competencies');
        expect(ladder).toHaveTextContent('2 of 3 competencies judged · 1 not yet');
        expect(ladder).toHaveTextContent('A Learning Manager certifies you');
        expect(ladder).toHaveTextContent('That puts SAR Pilot II on your record');
        const notYet = screen.getAllByTestId('player-competency').find((c) => c.getAttribute('data-verdict') === 'not_yet_competent')!;
        expect(within(notYet).getByText('re-run the drill on the night lift')).toHaveAttribute('data-capture', 'classified');
    });

    it('an award is the last step done, by its signer; a completion that awarded nothing says so and names who can issue it', () => {
        const awarded = landEnrolment({ academyEnrolment: enrolment({ status: 'completed', awarded: { by: tess, at: '2026-09-22T14:08:00.000Z' }, completed: { by: tess, at: '2026-09-22T14:08:00.000Z' } }) })!;
        expect(endingLadder(awarded)[2]).toMatchObject({ state: 'done', words: 'SAR Pilot II is on your record', act: { by: tess } });
        const notAwarded = landEnrolment({ academyEnrolment: enrolment({
            status: 'completed', completed: { by: { id: 21, name: 'T. Rensh', avatarUrl: null }, at: '2026-09-12T10:15:00.000Z' },
            notAwarded: { issuers: { state: 'ok', data: { people: [tess], more: true } } },
        }) })!;
        expect(endingLadder(notAwarded)[2]).toMatchObject({ state: 'warn', words: 'Completed, not awarded', issuers: { state: 'ok', data: { people: [tess], more: true } } });
        const recommended = landEnrolment({ academyEnrolment: enrolment({ recommended: { by: kell, at: '2026-09-20T10:00:00.000Z' } }) })!;
        expect(endingLadder(recommended)[2]).toMatchObject({ state: 'now', words: 'Recommended, with a Learning Manager', act: { by: kell } });
    });

    it('drawn: the issuers of a NOT AWARDED completion, by MemberChip, and "and others"', async () => {
        h.enrolment = enrolment({ status: 'completed', completed: { by: kell, at: '2026-09-12T10:15:00.000Z' }, notAwarded: { issuers: { state: 'ok', data: { people: [tess], more: true } } } });
        await mount();
        const issuers = screen.getByTestId('ending-issuers');
        expect(issuers).toHaveTextContent('Tess Aldren');
        expect(issuers).toHaveTextContent(/and others\s*can issue it/);
    });
});

describe('the told list and the learner\'s controls, only on your own enrolment', () => {
    it('your own: what you were told, newest first; ticks, My notes and Withdraw', async () => {
        await mount();
        expect(screen.getByTestId('course-player')).toHaveAttribute('data-own', 'yes');
        expect(screen.getAllByTestId('told-row').map((r) => r.textContent)).toEqual([
            'at(2026-09-19T21:14:00.000Z)Not yet competent: Seals a breach solo',
            'at(2026-09-12T09:02:00.000Z)You were added to SAR II, intake 4.',
        ]);
        expect(screen.getByTestId('my-notes')).toBeInTheDocument();
        expect(screen.getByTestId('leave-card')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Mark complete and continue' })).toBeInTheDocument();
    });

    it('someone else\'s, read by an instructor: no told list, no ticks, no notes, no Withdraw, even if a told list came back', async () => {
        h.me = 10;
        await mount();
        expect(screen.getByTestId('course-player')).toHaveAttribute('data-own', 'no');
        expect(screen.queryByTestId('told-list')).toBeNull();
        expect(screen.queryByTestId('my-notes')).toBeNull();
        expect(screen.queryByTestId('leave-card')).toBeNull();
        expect(screen.queryByRole('button', { name: /Mark complete/ })).toBeNull();
        expect(screen.getByTestId('ending-ladder')).toBeInTheDocument();
    });

    it('your own without your side of it (the server sent no `mine`): no told list either', async () => {
        const { mine: _mine, ...rest } = enrolment();
        h.enrolment = rest;
        await mount();
        expect(screen.queryByTestId('told-list')).toBeNull();
    });

    it('a finished or withdrawn enrolment draws no ticks and no Withdraw; withdrawn shows no verdicts', async () => {
        h.enrolment = enrolment({ status: 'withdrawn', competencies: [] });
        await mount();
        expect(screen.queryByRole('button', { name: /Mark complete/ })).toBeNull();
        expect(screen.queryByTestId('leave-card')).toBeNull();
        expect(screen.queryByTestId('my-notes')).toBeNull();
        expect(screen.getByTestId('player-competencies')).toHaveTextContent('No verdicts while you are withdrawn.');
    });

    // Sweep: a withdrawn learner's note is theirs to read, never to change: drawn read-only, no control.
    it('withdrawn: the note on this lesson is drawn read-only, with no field, Save or Delete; a lesson with none draws nothing', async () => {
        h.enrolment = enrolment({ status: 'withdrawn', competencies: [] });
        await mount();
        const kept = screen.getByTestId('my-notes-kept');
        expect(kept).toHaveTextContent('Seal first.');
        expect(within(kept).queryByRole('textbox')).toBeNull();
        expect(within(kept).queryAllByRole('button')).toEqual([]);
        const { mine } = enrolment();
        h.enrolment = enrolment({ status: 'withdrawn', competencies: [], mine: { ...mine, notes: [] } });
        cleanup();
        await mount();
        expect(screen.queryByTestId('my-notes-kept')).toBeNull();
    });
});

describe('the lesson and My notes', () => {
    it('opens on the first lesson not ticked; Mark complete and continue ticks it and moves to the next', async () => {
        await mount();
        expect(screen.getByRole('heading', { name: 'Stabilising a hull breach' })).toBeInTheDocument();
        await act(async () => { screen.getByRole('button', { name: 'Mark complete and continue' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:mark_lesson', { enrollmentId: E, lessonId: 2, completed: true });
        await waitFor(() => expect(screen.getByRole('heading', { name: 'Towing a dead hull' })).toBeInTheDocument());
    });

    it('the lesson comes before the outline in the page (Resume opens on it below lg); a lesson picked off screen brings the pane up', async () => {
        const proto = HTMLElement.prototype as unknown as { scrollIntoView?: unknown };
        const had = proto.scrollIntoView;
        const scrolled: Array<[unknown, unknown]> = [];
        proto.scrollIntoView = function (this: unknown, opts: unknown) { scrolled.push([this, opts]); };
        try {
            await mount();
            const column = screen.getByTestId('player-lesson-column');
            expect(within(column).getByTestId('player-lesson-pane')).toBeInTheDocument();
            for (const el of [screen.getByTestId('player-lessons'), screen.getByTestId('player-competencies'), screen.getAllByTestId('ending-step')[0]]) {
                expect(column.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            }
            // Its top already in view: picking a lesson leaves the page where it is.
            const rect = vi.spyOn(column, 'getBoundingClientRect').mockReturnValue({ top: 120 } as DOMRect);
            fireEvent.click(screen.getAllByTestId('player-lesson')[0]);
            expect(scrolled).toEqual([]);
            expect(screen.getByRole('heading', { name: 'Patch kits and their limits' })).toBeInTheDocument();
            // Off screen (a phone reading the list, the pane 1,302px down): the pane's top comes into view.
            rect.mockReturnValue({ top: 1302 } as DOMRect);
            fireEvent.click(screen.getAllByTestId('player-lesson')[2]);
            expect(scrolled).toHaveLength(1);
            expect(scrolled[0][0]).toBe(column);
            expect(scrolled[0][1]).toMatchObject({ block: 'start' });
            expect(screen.getByRole('heading', { name: 'Towing a dead hull' })).toBeInTheDocument();
        } finally {
            if (had === undefined) delete proto.scrollIntoView; else proto.scrollIntoView = had;
        }
    });

    it('My notes: the saved note shows; a change saves your note on this lesson; Delete removes it', async () => {
        await mount();
        const notes = screen.getByTestId('my-notes');
        const box = within(notes).getByRole('textbox');
        expect(box).toHaveValue('Seal first.');
        expect(within(notes).queryByRole('button', { name: 'Save note' })).toBeNull();
        fireEvent.change(box, { target: { value: '  Seal first, then stabilise.  ' } });
        await act(async () => { within(notes).getByRole('button', { name: 'Save note' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:save_lesson_note', { lessonId: 2, body: 'Seal first, then stabilise.' });
        await act(async () => { within(screen.getByTestId('my-notes')).getByRole('button', { name: 'Delete note' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:delete_lesson_note', { lessonId: 2 });
    });

    it('a lesson\'s video is an allowlisted embed only; its body carries the free-text marking', async () => {
        h.enrolment = enrolment({ lessons: [lesson(2, 'Stabilising a hull breach', 1, null, { videoUrl: 'https://www.youtube.com/watch?v=abc123' })] });
        const a = await mount();
        expect(screen.getByTitle('Stabilising a hull breach')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/abc123');
        expect(screen.getByTestId('player-lesson-pane').querySelector('[data-capture="classified"]')).not.toBeNull();
        a.unmount();
        h.enrolment = enrolment({ lessons: [lesson(2, 'Stabilising a hull breach', 1, null, { videoUrl: 'https://evil.example/x' })] });
        await mount();
        expect(document.querySelector('iframe')).toBeNull();
    });
});

describe('every read fails to Unavailable in words', () => {
    it('a failed read is Unavailable with Try again; the ONE 404 says its words; it reads academy_enrolment and nothing else', async () => {
        h.fail = 500;
        const a = await mount();
        expect(screen.getByTestId('academy-record-unavailable')).toHaveTextContent("Couldn't read this enrolment.");
        a.unmount();
        h.fail = 404;
        await mount();
        expect(screen.getByTestId('academy-record-gone')).toHaveTextContent('That is no longer available.');
        expect(new Set(h.reads)).toEqual(new Set([`academy_enrolment&id=${E}`]));
    });
});

// =============================================================================
// The next lesson opens at once, its tick stands from the press and comes back on a refusal. What is judged is the record's; a
// double click ticks one lesson.
// =============================================================================
describe('a tick paints, then settles', () => {
    const held = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
    const ticks = () => screen.getAllByTestId('player-lesson').map((l) => l.getAttribute('data-ticked'));
    const title = () => document.getElementById('player-lesson-title')?.textContent;
    const meters = () => screen.getAllByRole('meter').map((m) => m.getAttribute('aria-valuetext'));

    it('Mark complete and continue: the next lesson and the tick from the press; Judged does not move', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' }));
        expect(title()).toBe('Towing a dead hull');
        expect(ticks()).toEqual(['yes', 'yes', 'no']);
        expect(meters()).toEqual(['2 of 3 lessons ticked', '2 of 3 competencies judged']);
        // The answer frees nothing more: the read behind it is still out, and the tick stands.
        const reads = h.reads.length;
        await act(async () => { gate.yes({}); });
        expect(h.reads.length).toBe(reads + 1);
        expect(h.rpc).toHaveBeenCalledWith('academy:mark_lesson', { enrollmentId: E, lessonId: 2, completed: true });
        // That read (here: without the tick) is the record's word.
        expect(ticks()).toEqual(['yes', 'no', 'no']);
        expect(title()).toBe('Towing a dead hull');
    });

    it('a refusal takes the tick back, in words, and puts the member back on the lesson they ticked', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' }));
        expect(title()).toBe('Towing a dead hull');
        await act(async () => { gate.no(new Error('This enrolment has ended. (ref: 0f9e8d7c-1a2b-4c3d-9e8f-001122334455)')); });
        expect(ticks()).toEqual(['yes', 'no', 'no']);
        expect(meters()[0]).toBe('1 of 3 lessons ticked');
        expect(title()).toBe('Stabilising a hull breach');
        expect(h.addToast.mock.calls.at(-1)![0]).toBe('This enrolment has ended.');
    });

    it('a refusal that lands after the member has moved on leaves them where they went', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' }));
        fireEvent.click(screen.getAllByTestId('player-lesson')[0]);
        expect(title()).toBe('Patch kits and their limits');
        await act(async () => { gate.no(new Error('This enrolment has ended.')); });
        expect(title()).toBe('Patch kits and their limits');
    });

    const note = () => (within(screen.getByTestId('my-notes')).getByRole('textbox') as HTMLTextAreaElement);

    it('the note typed on a lesson and not saved is there again when the tick is refused', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        await mount();
        fireEvent.change(note(), { target: { value: 'Seal first, then vent.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' }));
        expect(title()).toBe('Towing a dead hull');
        expect(note().value).toBe('');
        await act(async () => { gate.no(new Error('This enrolment has ended.')); });
        expect(title()).toBe('Stabilising a hull breach');
        expect(note().value).toBe('Seal first, then vent.');
    });

    it('with the tick accepted, opening the lesson again shows the unsaved note; a saved one drops the draft', async () => {
        await mount();
        fireEvent.change(note(), { target: { value: 'Seal first, then vent.' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' })); });
        await waitFor(() => expect(title()).toBe('Towing a dead hull'));
        fireEvent.click(screen.getAllByTestId('player-lesson')[1]);
        expect(title()).toBe('Stabilising a hull breach');
        expect(note().value).toBe('Seal first, then vent.');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save note' })); });
        expect(h.rpc).toHaveBeenCalledWith('academy:save_lesson_note', { lessonId: 2, body: 'Seal first, then vent.' });
        fireEvent.click(screen.getAllByTestId('player-lesson')[2]);
        fireEvent.click(screen.getAllByTestId('player-lesson')[1]);
        // The record read after the save still holds the old note here: the draft is gone, so the record's note is shown.
        await waitFor(() => expect(note().value).toBe('Seal first.'));
    });

    it('Typing more while the save is out, the save standing: away and back, the later text is there', async () => {
        const gate = held();
        await mount();
        fireEvent.change(note(), { target: { value: 'Seal first, then vent.' } });
        h.rpc.mockImplementation(() => gate.p);
        fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
        fireEvent.change(note(), { target: { value: 'Seal first, then vent. Check the seals twice.' } });
        await act(async () => { gate.yes({}); });
        fireEvent.click(screen.getAllByTestId('player-lesson')[2]);
        fireEvent.click(screen.getAllByTestId('player-lesson')[1]);
        expect(title()).toBe('Stabilising a hull breach');
        expect(note().value).toBe('Seal first, then vent. Check the seals twice.');
    });

    it('a double click ticks one lesson: the next one\'s button stands under the second press', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        h.enrolment = enrolment({ lessons: [lesson(1, 'One', 1, null), lesson(2, 'Two', 1, null), lesson(3, 'Three', 2, null)] });
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' })); });
        expect(ticks()).toEqual(['yes', 'no', 'no']);
        expect(title()).toBe('Two');
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('a read that began before an answer never lands after it, not even in the moment before the next one starts', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const lessons = (two: string | null, three: string | null) => ({ academyEnrolment: enrolment({ lessons: [lesson(1, 'One', 1, '2026-09-13T00:00:00.000Z'), lesson(2, 'Two', 1, two), lesson(3, 'Three', 2, three)] }) });
            const acts = [held(), held()]; const reads = [held(), held()];
            const out = [...acts]; const answers = [...reads];
            h.rpc.mockImplementation(() => out.shift()!.p);
            h.enrolment = lessons(null, null).academyEnrolment;
            await mount();
            h.answer = () => answers.shift()!.p;
            fireEvent.click(screen.getByRole('button', { name: 'Mark complete and continue' }));
            await act(async () => { acts[0].yes({}); });
            act(() => { vi.advanceTimersByTime(600); });
            fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
            await act(async () => undefined);
            expect(ticks()).toEqual(['yes', 'yes', 'yes']);
            // The second answer, then the first act's read (begun before it, so without the second tick), before anything commits.
            await act(async () => {
                acts[1].yes({});
                for (let i = 0; i < 20; i++) await Promise.resolve();
                reads[0].yes(structuredClone(lessons('2026-09-14T00:00:00.000Z', null)));
                for (let i = 0; i < 20; i++) await Promise.resolve();
            });
            expect(ticks()).toEqual(['yes', 'yes', 'yes']);
            await act(async () => { reads[1].yes(structuredClone(lessons('2026-09-14T00:00:00.000Z', '2026-09-14T00:01:00.000Z'))); });
            expect(ticks()).toEqual(['yes', 'yes', 'yes']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('Mark complete, then Untick: each shows at once, and the second waits for the first', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const gates = [held(), held()];
            const out = [...gates];
            h.rpc.mockImplementation(() => out.shift()!.p);
            await mount();
            fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
            expect(ticks()).toEqual(['yes', 'yes', 'no']);
            act(() => { vi.advanceTimersByTime(600); });
            fireEvent.click(screen.getByRole('button', { name: 'Untick' }));
            expect(ticks()).toEqual(['yes', 'no', 'no']);
            await act(async () => undefined);
            expect(h.rpc).toHaveBeenCalledTimes(1);
            await act(async () => { gates[0].yes({}); });
            expect(h.rpc).toHaveBeenCalledTimes(2);
            expect(ticks()).toEqual(['yes', 'no', 'no']);
            await act(async () => { gates[1].yes({}); });
        } finally {
            vi.useRealTimers();
        }
    });
});
