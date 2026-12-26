import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';

// =============================================================================
// Learning: the resume lesson named with its length, who teaches it and the two tracks; the dates band (a dated run's two
// answers, posting confirm_attendance and reading again; none once it has started; a watched intake and its stop); your
// asks with the instructor's words (the free-text marking); what you hold; each band Unavailable on its own, never a 0 or a
// confident empty; the read that failed whole says so with Try again. The page reads `academy_learning` and nothing else.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => iso, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    learning: null as unknown,
    fail: false,
    hold: null as null | Promise<void>,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    openMe: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.hold) await h.hold;
            if (h.fail) throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone({ academyLearning: h.learning });
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy, openMe: h.openMe }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => h.fmt,
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import LearningPage from '../components/views/academy/learning/LearningPage';

const E = '00000000-0000-4000-8000-0000000000e1';
const C = '00000000-0000-4000-8000-0000000000c1';
const S = '00000000-0000-4000-8000-000000000051';
const S2 = '00000000-0000-4000-8000-000000000052';
const meta = { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null };
const ok = <T,>(data: T) => ({ state: 'ok', data });

function world() {
    return {
        resume: ok({
            enrollmentId: E, courseId: C, courseTitle: 'Search and Rescue II',
            lesson: { id: 712, title: 'Stabilising a hull breach', minutes: 12 }, lessonsDone: 9, lessonsTotal: 14,
            judged: { done: 0, total: 3 }, instructors: { people: [{ id: 10, name: 'Kell Varen', avatarUrl: null }], more: false },
        }),
        dates: ok({
            runs: [
                { sessionId: S, enrollmentId: E, courseId: C, courseTitle: 'SAR II', runTitle: 'Practical night lift', startsAt: '2099-10-19T19:30:00.000Z', endsAt: null, location: 'Port Olisar', status: 'scheduled', answer: null },
                { sessionId: S2, enrollmentId: '00000000-0000-4000-8000-0000000000e2', courseId: C, courseTitle: 'Medic I', runTitle: 'Intake 3', startsAt: '2026-10-01T10:00:00.000Z', endsAt: null, location: null, status: 'in_progress', answer: 'yes' },
            ],
            watches: [{ courseId: C, courseTitle: 'Medic I', sessionId: null, runTitle: null }],
        }),
        asks: ok({
            rows: [
                { id: 'a1', sessionId: S, courseId: C, courseTitle: 'Salvage Ops', runTitle: 'Intake 2', status: 'pending', reason: null, askedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(), decidedAt: null },
                { id: 'a2', sessionId: S, courseId: C, courseTitle: 'Command School', runTitle: 'Intake 1', status: 'denied', reason: "Full this intake. I'll put you on the next one.", askedAt: '2026-09-01T00:00:00.000Z', decidedAt: '2026-09-02T00:00:00.000Z' },
            ],
            meta: { ...meta, returned: 2 },
        }),
        held: ok([
            { certificate: { id: 1, name: 'Flight Basics' }, awardedAt: '2026-03-04T00:00:00.000Z', reviewedAt: null, currency: 'no_interval', dueAt: null },
            { certificate: { id: 2, name: 'Dispatch Cert' }, awardedAt: '2025-10-04T00:00:00.000Z', reviewedAt: null, currency: 'stale', dueAt: '2026-10-04T00:00:00.000Z' },
        ]),
        counts: ok({ finished: 4, withdrawn: 1 }),
    };
}

const mount = async () => {
    const r = render(<LearningPage />);
    await waitFor(() => expect(screen.queryByRole('status', { name: /Loading/ })).toBeNull());
    return r;
};
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };

beforeEach(() => {
    h.learning = world();
    h.fail = false;
    h.hold = null;
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.openAcademy.mockReset();
    h.openMe.mockReset();
    h.addToast.mockReset();
});

describe('Learning: pick up where you stopped', () => {
    it('names the course and the lesson with its length, who teaches it and both tracks; it reads academy_learning only', async () => {
        await mount();
        const card = screen.getByTestId('resume-card');
        expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent('Search and Rescue II · Stabilising a hull breach');
        expect(card).toHaveTextContent('12m lesson');
        expect(within(card).getByTestId('resume-instructors')).toHaveTextContent('Kell Varen');
        // Two claims, two meters, never one bar.
        expect(within(card).getByRole('meter', { name: 'Read' })).toHaveAttribute('aria-valuetext', '9 of 14 lessons ticked');
        expect(within(card).getByRole('meter', { name: 'Judged' })).toHaveAttribute('aria-valuetext', '0 of 3 competencies judged');
        expect(h.reads).toEqual(['academy_learning']);
    });

    it('Resume opens the enrolment, Course outline the course', async () => {
        await mount();
        await click(screen.getByRole('button', { name: 'Resume lesson' }));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'enrolment', id: E } });
        await click(screen.getByRole('button', { name: 'Course outline' }));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C } });
    });

    // Sweep: with every lesson ticked the button opens the enrolment, so it says so, never "Open the course".
    it('every lesson ticked: says so, and the button that opens the enrolment is named for it', async () => {
        const w = world();
        h.learning = { ...w, resume: ok({ ...(w.resume.data as Record<string, unknown>), lesson: null, lessonsDone: 14 }) };
        await mount();
        const card = screen.getByTestId('resume-card');
        expect(within(card).getByTestId('resume-all-ticked')).toHaveTextContent('Every lesson is ticked');
        expect(within(card).queryByRole('button', { name: 'Open the course' })).toBeNull();
        await click(within(card).getByRole('button', { name: 'Open your enrolment' }));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'enrolment', id: E } });
    });

    it('no course in flight: one line and the way to the catalogue, only on a read that succeeded', async () => {
        h.learning = { ...world(), resume: ok(null) };
        await mount();
        expect(screen.getByTestId('resume-none')).toHaveTextContent("You're not on a course.");
        await click(screen.getByRole('button', { name: 'Browse the catalogue' }));
        expect(h.openAcademy).toHaveBeenCalledWith('catalogue');
    });
});

describe('Learning: on your calendar', () => {
    it('a dated run not answered offers both answers; an answer posts confirm_attendance and reads again', async () => {
        await mount();
        const [lift, running] = screen.getAllByTestId('calendar-run');
        expect(lift).toHaveTextContent('Not answered yet');
        await click(within(lift).getByRole('button', { name: "I'll be there" }));
        expect(h.rpc).toHaveBeenCalledWith('academy:confirm_attendance', { sessionId: S, answer: 'yes' });
        await waitFor(() => expect(h.reads).toEqual(['academy_learning', 'academy_learning']));
        // A run that has started takes no answer: the control is not drawn (hidden, never greyed).
        expect(running).toHaveTextContent('Running now');
        expect(within(running).queryByRole('button', { name: "I'll be there" })).toBeNull();
        expect(within(running).queryByRole('button', { name: "Can't make it" })).toBeNull();
    });

    it('an answer given is pressed; a watched intake says its reminder and Don\'t remind me stops it', async () => {
        const w = world();
        (w.dates.data.runs[0] as { answer: string | null }).answer = 'no';
        h.learning = w;
        await mount();
        const lift = screen.getAllByTestId('calendar-run')[0];
        expect(within(lift).getByRole('button', { name: "Can't make it" })).toHaveAttribute('aria-pressed', 'true');
        expect(within(lift).getByRole('button', { name: "I'll be there" })).toHaveAttribute('aria-pressed', 'false');
        const watch = screen.getByTestId('calendar-watch');
        expect(watch).toHaveTextContent('Medic I');
        await click(within(watch).getByRole('button', { name: "Don't remind me" }));
        expect(h.rpc).toHaveBeenCalledWith('academy:unwatch', { courseId: C, sessionId: null });
    });

    it('a refused answer says the server\'s words and changes nothing', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('This run has started, so answers are closed.'); });
        await mount();
        await click(within(screen.getAllByTestId('calendar-run')[0]).getByRole('button', { name: "Can't make it" }));
        expect(h.addToast).toHaveBeenCalledWith('This run has started, so answers are closed.', null, '', { variant: 'error' });
        expect(h.reads).toEqual(['academy_learning']);
    });
});

describe('Learning: asks, what you hold, finished', () => {
    it('asks with their words: a decline carries the instructor\'s reason as marked free text; a pending ask says how long ago', async () => {
        await mount();
        const [waiting, declined] = screen.getAllByTestId('ask-row');
        expect(waiting).toHaveTextContent('Salvage Ops · Intake 2');
        expect(waiting).toHaveTextContent('Asked 9 days ago');
        expect(declined).toHaveTextContent('Declined');
        const reason = within(declined).getByTestId('ask-reason');
        expect(reason).toHaveTextContent("Full this intake. I'll put you on the next one.");
        expect(reason).toHaveAttribute('data-capture', 'classified');
    });

    it('A pending ask has Withdraw ask, asked once in place; Withdraw it sends its own id and reads again; a decided one has none', async () => {
        await mount();
        const [waiting, declined] = screen.getAllByTestId('ask-row');
        expect(within(declined).queryByTestId('ask-withdraw')).toBeNull();
        await click(within(waiting).getByTestId('ask-withdraw'));
        expect(h.rpc).not.toHaveBeenCalled();
        const ask = within(waiting).getByRole('group', { name: 'Withdraw this ask?' });
        await click(within(ask).getByRole('button', { name: 'Keep it' }));
        expect(within(waiting).queryByRole('group')).toBeNull();
        await click(within(waiting).getByTestId('ask-withdraw'));
        const reads = h.reads.length;
        await click(within(within(waiting).getByRole('group')).getByRole('button', { name: 'Withdraw it' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:withdraw_enrollment_request', { requestId: 'a1' });
        await waitFor(() => expect(h.reads.length).toBe(reads + 1));
        expect(h.reads[h.reads.length - 1]).toBe('academy_learning');
    });

    it('A refused withdrawal is said in the row in the server\'s words, never a toast, and nothing is read again', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('That request has already been decided.'); });
        await mount();
        const [waiting] = screen.getAllByTestId('ask-row');
        await click(within(waiting).getByTestId('ask-withdraw'));
        const reads = h.reads.length;
        await click(within(within(waiting).getByRole('group')).getByRole('button', { name: 'Withdraw it' }));
        expect(within(waiting).getByRole('group')).toHaveTextContent('That request has already been decided.');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(h.reads.length).toBe(reads);
    });

    it('Once withdrawn the row says Withdrawn at once, offers nothing more and holds the focus, while the read is out and after it fails', async () => {
        await mount();
        const [waiting] = screen.getAllByTestId('ask-row');
        await click(within(waiting).getByTestId('ask-withdraw'));
        let open: () => void = () => {};
        h.hold = new Promise<void>((r) => { open = r; });
        h.fail = true;
        await click(within(within(waiting).getByRole('group')).getByRole('button', { name: 'Withdraw it' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:withdraw_enrollment_request', { requestId: 'a1' });
        // The read after it is still out.
        const row = screen.getAllByTestId('ask-row')[0];
        expect(row).toHaveAttribute('data-ask-state', 'withdrawn');
        expect(row).toHaveTextContent('Withdrawn');
        expect(within(row).queryByTestId('ask-withdraw')).toBeNull();
        expect(within(row).queryByRole('group')).toBeNull();
        expect(document.activeElement).toBe(row);
        // The read fails: the row still says what happened and offers no second Withdraw.
        h.hold = null;
        await act(async () => { open(); });
        await waitFor(() => expect(screen.getByTestId('learning-again-failed')).toBeInTheDocument());
        const after = screen.getAllByTestId('ask-row')[0];
        expect(after).toHaveAttribute('data-ask-state', 'withdrawn');
        expect(within(after).queryByTestId('ask-withdraw')).toBeNull();
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('what you hold says Needs review on a stale certificate; the training record opens your own; finished keeps the withdrawn aside', async () => {
        await mount();
        const rows = screen.getAllByTestId('held-row');
        expect(rows[0]).toHaveTextContent('Flight Basics');
        expect(rows[0]).toHaveTextContent('Mar 2026');
        expect(rows[1]).toHaveTextContent('Needs review');
        await click(screen.getByRole('button', { name: 'Your training record' }));
        expect(h.openMe).toHaveBeenCalledWith('learning');
        expect(screen.getByTestId('finished-rule')).toHaveTextContent('Finished · 4');
        expect(screen.getByTestId('finished-rule')).toHaveTextContent('1 withdrawn');
    });
});

describe('Learning: honest results', () => {
    it('each band fails to Unavailable on its own, never a 0 or an empty line; a band not in its shape is Unavailable too', async () => {
        h.learning = { ...world(), asks: { state: 'unavailable' }, counts: { state: 'unavailable' }, resume: ok({ enrollmentId: E }) };
        await mount();
        expect(screen.getByTestId('resume-unavailable')).toHaveTextContent("Couldn't read where you stopped.");
        expect(screen.getByTestId('asks-unavailable')).toHaveTextContent("Couldn't read your asks.");
        expect(screen.getByTestId('counts-unavailable')).toBeInTheDocument();
        expect(screen.queryByText(/Finished · 0/)).toBeNull();
        expect(screen.queryByText("You haven't asked to join anything.")).toBeNull();
        // The bands beside them still read.
        expect(screen.getAllByTestId('calendar-run')).toHaveLength(2);
        expect(screen.getAllByTestId('held-row')).toHaveLength(2);
    });

    it('a read that failed whole is Unavailable with Try again, and Try again reads again', async () => {
        h.fail = true;
        await mount();
        expect(screen.getByTestId('learning-unavailable')).toHaveTextContent("Couldn't read your learning.");
        expect(screen.queryByTestId('calendar-empty')).toBeNull();
        h.fail = false;
        await click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.getByTestId('resume-card')).toBeInTheDocument());
        expect(h.reads).toEqual(['academy_learning', 'academy_learning']);
    });

    // Sweep: a read again behind a shown page that fails keeps the page and says so, never silently; the next good read
    // takes the line away.
    it('a read again that fails behind the page says so; the page stays, and a good read clears the line', async () => {
        await mount();
        expect(screen.queryByTestId('learning-again-failed')).toBeNull();
        h.fail = true;
        const [lift] = screen.getAllByTestId('calendar-run');
        await click(within(lift).getByRole('button', { name: "I'll be there" }));
        await waitFor(() => expect(screen.getByTestId('learning-again-failed')).toHaveTextContent("Couldn't read your learning again."));
        expect(screen.getByTestId('resume-card')).toBeInTheDocument();
        h.fail = false;
        await click(within(screen.getAllByTestId('calendar-run')[0]).getByRole('button', { name: "I'll be there" }));
        await waitFor(() => expect(screen.queryByTestId('learning-again-failed')).toBeNull());
    });

    it('an empty calendar says so only on a read that succeeded', async () => {
        h.learning = { ...world(), dates: ok({ runs: [], watches: [] }) };
        await mount();
        expect(screen.getByTestId('calendar-empty')).toHaveTextContent('Nothing on your calendar.');
    });
});
