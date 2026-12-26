import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';

// =============================================================================
// The course page a member reads. A requirement never takes the way in away: a member short of one still takes a seat on a
// course anyone may take and still asks on one we pick for (the server's academyRequirementsAdvise); the button follows
// who may take a seat and where the viewer stands, nothing else. Each requirement says met or short, a shortfall with what
// would close it (the course that awards a missing certificate, linked by its address, with its next intake). How long it
// takes says what it could not sum (untimed lessons in words). "Remind me" sits on a course with nothing open. Each band
// fails to Unavailable on its own; the ONE 404 says so.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    course: null as unknown,
    fail: null as null | number,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail !== null) throw Object.assign(new Error('down'), { status: h.fail });
            return structuredClone({ academyCourse: h.course });
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, certifications: [{ id: 5, name: 'Responder Induction' }, { id: 6, name: 'Flight Basics' }], specializationTags: [] }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt, useAuth: () => ({ currentUser: { id: 55 } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import CoursePage from '../components/views/academy/course/CoursePage';
import { academyCourseLink, academyEnrolmentLink } from '../lib/academyLinks';

const C = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const S4 = '00000000-0000-4000-8000-000000000054';
const S5 = '00000000-0000-4000-8000-000000000055';
const E = '00000000-0000-4000-8000-0000000000e1';
const ok = <T,>(data: T) => ({ state: 'ok', data });
const you = (more: Record<string, unknown> = {}) => ok({ enrolment: null, asked: [], watching: false, selfPaced: null, ...more });

function course(more: Record<string, unknown> = {}) {
    return {
        id: C, title: 'Medic I', description: null, icon: null, imageUrl: null, status: 'published', delivery: 'cohort', access: 'open',
        duration: { kind: 'partial', minutes: 130, untimed: 2 },
        award: ok({ certificate: { id: 9, name: 'Field Medic' }, holders: 41, positions: [{ id: 3, name: 'Medic' }] }),
        requirements: {
            unit: null, minRank: null,
            items: [{ kind: 'certification', certificationId: 6 }, { kind: 'certification', certificationId: 5 }, { kind: 'tenure_days', days: 90 }],
            meets: { met: 1, of: 3, gaps: [{ kind: 'certification', certificationId: 5 }, { kind: 'tenure_days', days: 90, served: 80 }] },
            remedies: [{ certificationId: 5, courseId: C2, courseTitle: 'Responder Induction', nextIntake: { sessionId: S5, title: 'Intake 1', startsAt: '2099-09-19T14:00:00.000Z', endsAt: null, location: null, seatsLeft: 4 } }],
        },
        intakes: [
            { sessionId: S4, title: 'Intake 4', startsAt: '2099-09-19T14:00:00.000Z', endsAt: null, location: 'Port Olisar', seatsLeft: 4 },
        ],
        intakesOpen: 1,
        outline: [
            { id: 1, title: 'Triage under fire', lessons: [{ id: 11, title: 'Reading the scene', minutes: 12 }, { id: 12, title: 'Sorting four casualties', minutes: null }, { id: 13, title: 'When to stop', minutes: 18 }] },
            { id: 2, title: 'Bleeding and pressure', lessons: [{ id: 21, title: 'Pressure', minutes: 50 }] },
        ],
        competencies: [{ id: 31, title: 'Stabilises a casualty unaided', description: null, required: true }, { id: 32, title: 'Runs a two-medic scene', description: null, required: false }],
        taughtBy: ok([{ person: { id: 10, name: 'Kell Varen', avatarUrl: null }, runs: 4, certified: 38 }]),
        you: you(),
        ...more,
    };
}

const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading this course' })).toBeNull());
const mount = async () => { render(<CoursePage id={C} />); await settle(); };
const intake = () => screen.getByTestId('intake-row');

beforeEach(() => {
    h.course = course();
    h.fail = null;
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.openAcademy.mockReset();
    h.addToast.mockReset();
});

describe('the way in is never taken away by a requirement', () => {
    it('a member short of two requirements still takes a seat on a course anyone may take', async () => {
        await mount();
        expect(screen.getByTestId('answer-qualify')).toHaveTextContent('You meet 1 of 3');
        const seat = within(intake()).getByRole('button', { name: 'Take a seat' });
        expect(seat).not.toBeDisabled();
        await act(async () => { seat.click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:self_enroll', { sessionId: S4 });
        await waitFor(() => expect(h.reads).toHaveLength(2));
    });

    it('and still asks on a course we pick for; an ask already made says so, with no second button', async () => {
        h.course = course({ access: 'gated' });
        await mount();
        expect(screen.getByTestId('course-access')).toHaveTextContent('We pick who goes on it');
        expect(within(intake()).queryByRole('button', { name: 'Take a seat' })).toBeNull();
        await act(async () => { within(intake()).getByRole('button', { name: 'Ask to join' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:request_enrollment', { sessionId: S4 });
    });

    it('Add a note opens one optional line that goes with the ask; one press still asks with nothing said, and a blank note is not sent', async () => {
        h.course = course({ access: 'gated' });
        await mount();
        expect(screen.queryByTestId('ask-note')).toBeNull();
        await act(async () => { within(intake()).getByRole('button', { name: 'Add a note' }).click(); });
        const note = within(intake()).getByRole('textbox', { name: 'Anything they should know' });
        expect(note).toHaveAttribute('maxlength', '500');
        fireEvent.change(note, { target: { value: '   ' } });
        await act(async () => { within(intake()).getByRole('button', { name: 'Ask to join' }).click(); });
        expect(h.rpc.mock.calls).toEqual([['academy:request_enrollment', { sessionId: S4 }]]);
        fireEvent.change(note, { target: { value: ' I hold the old certificate ' } });
        await act(async () => { fireEvent.submit(note.closest('form') as HTMLFormElement); });
        expect(h.rpc).toHaveBeenLastCalledWith('academy:request_enrollment', { sessionId: S4, message: 'I hold the old certificate' });
    });

    it("a self-paced course we pick for takes a note with the ask too", async () => {
        h.course = course({ access: 'gated', delivery: 'self_paced', intakes: [], intakesOpen: 0, you: you({ selfPaced: { sessionId: S5 } }) });
        await mount();
        const start = within(screen.getByTestId('self-paced-start'));
        await act(async () => { start.getByRole('button', { name: 'Add a note' }).click(); });
        fireEvent.change(start.getByTestId('ask-note'), { target: { value: 'Weekends only' } });
        await act(async () => { start.getByRole('button', { name: 'Ask to join' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:request_enrollment', { sessionId: S5, message: 'Weekends only' });
    });

    it('an ask waiting is drawn as such; a member on the course opens their enrolment instead of a seat', async () => {
        h.course = course({ access: 'gated', you: you({ asked: [S4] }) });
        const a = render(<CoursePage id={C} />);
        await settle();
        expect(intake()).toHaveAttribute('data-offer', 'asked');
        expect(within(intake()).queryAllByRole('button')).toEqual([]);
        // The words lead to Learning, where Your asks can take it back; a plain click opens it in place.
        const asked = within(intake()).getByRole('link', { name: 'You asked to join. See your asks' });
        expect(asked).toHaveAttribute('href', '?view=academy&page=learning');
        await act(async () => { asked.click(); });
        expect(h.openAcademy).toHaveBeenCalledWith('learning');
        a.unmount();
        h.course = course({ you: you({ enrolment: { id: E, sessionId: S4, status: 'in_progress' } }) });
        await mount();
        expect(intake()).toHaveAttribute('data-offer', 'mine');
        expect(within(intake()).queryAllByRole('button')).toEqual([]);
        const open = within(screen.getByTestId('you-on-it')).getByRole('link', { name: 'Open your enrolment' });
        expect(open).toHaveAttribute('href', academyEnrolmentLink(E));
        await act(async () => { open.click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'enrolment', id: E } });
    });
});

describe('the requirement names the record sends', () => {
    // A member with academy:view alone holds no org list of certificates or specialisations: the record names them itself.
    it('the record\'s own names draw each line, before the viewer\'s lists; a names block not in its shape is left out', async () => {
        const base = course();
        h.course = course({ requirements: {
            ...base.requirements, meets: { met: 2, of: 2, gaps: [] }, remedies: [],
            items: [{ kind: 'certification', certificationId: 6 }, { kind: 'specialisation', specialisationId: 7 }],
            names: { certifications: [{ id: 6, name: 'Flight Basics II' }], specialisations: [{ id: 7, name: 'Search' }] },
        } });
        const a = render(<CoursePage id={C} />);
        await settle();
        const label = (l: HTMLElement) => l.querySelector('span.flex-1')?.firstChild?.textContent;
        expect(screen.getAllByTestId('requirement-line').map(label)).toEqual(['Holds Flight Basics II', 'Has Search']);
        a.unmount();
        h.course = course({ requirements: {
            ...base.requirements, meets: { met: 2, of: 2, gaps: [] }, remedies: [],
            items: [{ kind: 'certification', certificationId: 6 }, { kind: 'specialisation', specialisationId: 7 }],
            names: { certifications: [{ id: 6 }], specialisations: 'Search' },
        } });
        render(<CoursePage id={C} />);
        await settle();
        expect(screen.getAllByTestId('requirement-line').map(label)).toEqual(['Holds Flight Basics', 'Has a specialisation']);
    });
});

describe('the three answers and the requirement lines', () => {
    it('each requirement met or short; a missing certificate names the course that awards it, by its address, with its next intake', async () => {
        await mount();
        const lines = screen.getAllByTestId('requirement-line');
        const label = (l: HTMLElement) => l.querySelector('span.flex-1')?.firstChild?.textContent;
        expect(lines.map((l) => [label(l), l.getAttribute('data-state')])).toEqual([
            ['Holds Flight Basics', 'met'],
            ['Holds Responder Induction', 'short'],
            ["3 months' service", 'short'],
        ]);
        expect(within(lines[0]).queryByTestId('requirement-remedy')).toBeNull();
        const remedy = within(lines[1]).getByRole('link', { name: 'Take Responder Induction' });
        expect(remedy).toHaveAttribute('href', academyCourseLink(C2));
        expect(lines[1]).toHaveTextContent('next intake d(2099-09-19)');
        await act(async () => { remedy.click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C2 } });
        expect(within(lines[2]).getByTestId('requirement-remedy').textContent).toMatch(/^You reach it on \d+ \w+ \d{4}\.$/);
    });

    it('how long it takes says what it could not sum: untimed lessons in words, on the course and on each module', async () => {
        await mount();
        expect(screen.getByTestId('answer-time')).toHaveTextContent('At least 2h 10m: 2 lessons have no time given');
        const outline = screen.getByTestId('course-outline');
        expect(within(outline).getByRole('button', { name: /Triage under fire/ })).toHaveTextContent('3 lessons · At least 30m');
        expect(within(outline).getByText('Sorting four casualties').parentElement).toHaveTextContent('No time given');
        expect(screen.getByTestId('answer-award')).toHaveTextContent('Field Medic');
        expect(screen.getByTestId('course-judged')).toHaveTextContent('Competent or not yet. There are no quizzes.');
    });

    it("each lesson's required reading counts toward its time: the lesson lines and the module line (1q)", async () => {
        h.course = course({ outline: [{ id: 1, title: 'Triage under fire', lessons: [
            { id: 11, title: 'Reading the scene', minutes: 8, requiredMinutes: 4 },
            { id: 12, title: 'Sorting four casualties', minutes: null, requiredMinutes: 6 },
            { id: 13, title: 'When to stop', minutes: 15, requiredMinutes: null },
        ] }] });
        await mount();
        const outline = screen.getByTestId('course-outline');
        expect(within(outline).getByRole('button', { name: /Triage under fire/ })).toHaveTextContent('3 lessons · At least 33m');
        expect(within(outline).getByText('Reading the scene').parentElement).toHaveTextContent('12m');
        expect(within(outline).getByText('Sorting four casualties').parentElement).toHaveTextContent('At least 6m');
        expect(within(outline).getByText('When to stop').parentElement).toHaveTextContent('15m');
    });

    it('a course that asks nothing draws no requirement card and says so in the answers', async () => {
        h.course = course({ requirements: { unit: null, minRank: null, items: [], remedies: [] } });
        await mount();
        expect(screen.getByTestId('answer-qualify')).toHaveTextContent('No requirements');
        expect(screen.queryByTestId('course-requirements')).toBeNull();
    });

    it('the title is drawn in full in the page body under its pill, not only as the crumb that truncates', async () => {
        const long = 'Search and Rescue II: night lifts, hull breaches and the long tow home';
        h.course = course({ title: long });
        await mount();
        const body = screen.getByTestId('course-page');
        expect(within(body).getByTestId('course-title')).toHaveTextContent(long);
        expect(within(body).getByText(long)).toBe(within(body).getByTestId('course-title'));
    });
});

describe('Remind me, on a course with nothing open', () => {
    it('no open run: Remind me watches the course; once watching, Don\'t remind me stops it', async () => {
        h.course = course({ intakes: [], intakesOpen: 0 });
        const a = render(<CoursePage id={C} />);
        await settle();
        expect(screen.getByTestId('no-intake')).toHaveTextContent('No intake is open.');
        await act(async () => { within(screen.getByTestId('remind-me')).getByRole('button', { name: 'Remind me' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:watch', { courseId: C, sessionId: null });
        a.unmount();
        h.course = course({ intakes: [], intakesOpen: 0, you: you({ watching: true }) });
        await mount();
        await act(async () => { within(screen.getByTestId('remind-me')).getByRole('button', { name: "Don't remind me" }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:unwatch', { courseId: C, sessionId: null });
    });

    it('not drawn while an intake is open, nor for a member already on the course', async () => {
        const a = render(<CoursePage id={C} />);
        await settle();
        expect(screen.queryByTestId('remind-me')).toBeNull();
        a.unmount();
        h.course = course({ intakes: [], intakesOpen: 0, you: you({ enrolment: { id: E, sessionId: S4, status: 'enrolled' } }) });
        await mount();
        expect(screen.queryByTestId('remind-me')).toBeNull();
    });

    it('a self-paced course: its way in takes a seat on its one hidden run; closed, it offers Remind me', async () => {
        h.course = course({ delivery: 'self_paced', intakes: [], intakesOpen: 0, you: you({ selfPaced: { sessionId: S5 } }) });
        const a = render(<CoursePage id={C} />);
        await settle();
        expect(screen.queryByTestId('remind-me')).toBeNull();
        await act(async () => { within(screen.getByTestId('self-paced-start')).getByRole('button', { name: 'Take a seat' }).click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:self_enroll', { sessionId: S5 });
        a.unmount();
        h.course = course({ delivery: 'self_paced', intakes: [], intakesOpen: 0 });
        await mount();
        expect(screen.getByTestId('remind-me')).toBeInTheDocument();
    });

    // Sweep: a finished cohort run still taking people is theirs, finished: never "You're on it" under "You finished this course."
    it('the cohort run they finished, still open, says they finished it, never that they are on it', async () => {
        h.course = course({ you: you({ enrolment: { id: E, sessionId: S4, status: 'completed' } }) });
        await mount();
        expect(within(screen.getByTestId('you-on-it')).getByText('You finished this course.')).toBeInTheDocument();
        expect(intake()).toHaveAttribute('data-offer', 'finished');
        expect(intake()).toHaveTextContent('You finished it');
        expect(intake()).not.toHaveTextContent(/on it/);
        expect(within(intake()).queryAllByRole('button')).toEqual([]);
    });

    it('a finished self-paced course offers no second seat or ask on its hidden run (the server refuses both); it opens the finished enrolment', async () => {
        for (const access of ['open', 'gated']) {
            h.course = course({
                delivery: 'self_paced', access, intakes: [], intakesOpen: 0,
                you: you({ selfPaced: { sessionId: S5 }, enrolment: { id: E, sessionId: S5, status: 'completed' } }),
            });
            const a = render(<CoursePage id={C} />);
            await settle();
            const way = screen.getByTestId('course-way-in');
            expect(within(way).getByTestId('you-on-it')).toHaveTextContent('You finished this course.');
            expect(screen.queryByTestId('self-paced-start')).toBeNull();
            expect(within(way).queryByRole('button', { name: 'Take a seat' })).toBeNull();
            expect(within(way).queryByRole('button', { name: 'Ask to join' })).toBeNull();
            expect(screen.queryByTestId('remind-me')).toBeNull();
            expect(within(way).getByRole('link', { name: 'Open it' })).toHaveAttribute('href', academyEnrolmentLink(E));
            a.unmount();
        }
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('every read fails to Unavailable in words', () => {
    it('a band that could not be read says so, and the bands beside it still draw; with your place unread no seat is offered', async () => {
        h.course = course({ award: { state: 'unavailable' }, you: { state: 'unavailable' }, taughtBy: { state: 'unavailable' } });
        await mount();
        expect(screen.getByTestId('award-unavailable')).toHaveTextContent("Couldn't read what it awards.");
        expect(screen.getByTestId('way-in-unavailable')).toHaveTextContent("Couldn't read your place on it.");
        expect(screen.getByTestId('taught-unavailable')).toHaveTextContent("Couldn't read who teaches it.");
        expect(screen.queryByRole('button', { name: 'Take a seat' })).toBeNull();
        expect(screen.getByTestId('answer-award')).toHaveTextContent('Unavailable');
        expect(screen.getByTestId('course-outline')).toBeInTheDocument();
    });

    // Sweep: the record read again after a write, failing behind the shown page, keeps the page and says so.
    it('a read again that fails behind the page keeps it and says so, never silently', async () => {
        await mount();
        expect(screen.queryByTestId('record-again-failed')).toBeNull();
        h.fail = 500;
        await act(async () => { within(intake()).getByRole('button', { name: 'Take a seat' }).click(); });
        await waitFor(() => expect(screen.getByTestId('record-again-failed')).toHaveTextContent("Couldn't read this page again."));
        expect(screen.getByTestId('course-page')).toBeInTheDocument();
    });

    it('a failed read is Unavailable with Try again; a malformed answer is the same; the ONE 404 says its words', async () => {
        h.fail = 500;
        const a = render(<CoursePage id={C} />);
        await settle();
        expect(screen.getByTestId('academy-record-unavailable')).toHaveTextContent("Couldn't read this course.");
        h.fail = null;
        await act(async () => { screen.getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(screen.getByTestId('course-page')).toBeInTheDocument());
        a.unmount();
        h.course = { id: C };
        const b = render(<CoursePage id={C} />);
        await settle();
        expect(screen.getByTestId('academy-record-unavailable')).toBeInTheDocument();
        b.unmount();
        h.fail = 404;
        await mount();
        expect(screen.getByTestId('academy-record-gone')).toHaveTextContent('That is no longer available.');
        expect(h.reads.every((r) => r === `academy_course&id=${C}`)).toBe(true);
    });
});
