import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';

// =============================================================================
// Instruction, read from `academy_instruction` alone.
//   - Oldest first: the four kinds of owed work are one queue, each line from when it came to be owed, never the bands'
//     order.
//   - Each line says what it is holding up, and draws its verbs (Give a place, unless the run is full; Decline with a
//     reason, which is required; Open the grid; Nudge the N; Open the draft).
//   - Empty only on a success: "Nothing is waiting on you" only when every band was read; a band that was not is
//     Unavailable in words, and a failed read is Unavailable, never an empty queue.
// =============================================================================

const DAY = 24 * 60 * 60 * 1000;
const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    fail: false,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail) throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone(h.answer);
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied(['academy:view', 'academy:instruct'], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import InstructionPage from '../components/views/academy/instruction/InstructionPage';

const RUN = '00000000-0000-4000-8000-0000000000a1';
const RUN2 = '00000000-0000-4000-8000-0000000000a2';
const COURSE = '00000000-0000-4000-8000-0000000000c1';
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const ask = (requestId: string, at: string, more: Record<string, unknown> = {}) => ({
    requestId, at, learner: person(70, `Learner ${requestId}`), courseId: COURSE, courseTitle: 'Salvage Ops', sessionId: RUN, runTitle: 'Intake 2', seatsLeft: 2, ...more,
});
const ok = <T,>(data: T) => ({ state: 'ok', data });
function answerOf(more: Record<string, unknown> = {}) {
    return {
        academyInstruction: {
            asks: ok([ask('q1', ago(9 * DAY)), ask('q2', ago(1 * DAY), { seatsLeft: 0 })]),
            verdicts: ok([{ sessionId: RUN, runTitle: 'Intake 3', courseId: COURSE, courseTitle: 'SAR II', endedAt: ago(6 * DAY), blocked: [person(71, 'Mira Sovik'), person(72, 'Deke Ruhl')] }]),
            confirmations: ok([{ sessionId: RUN2, runTitle: 'Night lift', courseId: COURSE, courseTitle: 'SAR II', startsAt: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(), silent: 3, of: 14 }]),
            returned: ok([{ courseId: COURSE, title: 'Medic I', returnedAt: ago(2 * DAY) }]),
            ...more,
        },
    };
}
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading what waits on you' })).toBeNull());
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const lines = () => screen.queryAllByTestId('owed-line');
const lineOf = (kind: string, n = 0) => lines().filter((l) => l.getAttribute('data-kind') === kind)[n];

beforeEach(() => {
    h.answer = answerOf();
    h.fail = false;
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.openAcademy.mockReset();
    h.addToast.mockReset();
});

describe('oldest first', () => {
    it('one queue across the four kinds, each from when it came to be owed', async () => {
        render(<InstructionPage />);
        await settle();
        expect(h.reads).toEqual(['academy_instruction']);
        // The 9-day ask, the run that ended 6 days ago, the draft back 2 days, the 1-day ask, then the run whose last day
        // began 20 hours ago: never the bands' order (both asks first).
        expect(lines().map((l) => l.getAttribute('data-kind'))).toEqual(['ask', 'verdicts', 'returned', 'ask', 'confirm']);
        expect(screen.getByTestId('instruction-head')).toHaveTextContent('5 things are waiting on you');
        expect(within(lineOf('ask')).getByTestId('owed-age')).toHaveTextContent('9dWaiting');
        expect(within(lineOf('confirm')).getByTestId('owed-age')).toHaveTextContent(/^[34]hTo start$/);
    });
});

describe('each line\'s block and its verbs', () => {
    it('says what it is holding up', async () => {
        render(<InstructionPage />);
        await settle();
        expect(within(lineOf('ask')).getByTestId('owed-block')).toHaveTextContent('Their place waits on your answer.');
        expect(within(lineOf('ask', 1)).getByTestId('owed-block')).toHaveTextContent('Full: free a place before you give one.');
        expect(within(lineOf('verdicts')).getByTestId('owed-block')).toHaveTextContent('2 members cannot be certified until you give their verdicts.');
        expect(lineOf('verdicts')).toHaveTextContent('Mira Sovik');
        expect(within(lineOf('confirm')).getByTestId('owed-block')).toHaveTextContent('3 have not answered.');
        expect(lineOf('confirm')).toHaveTextContent('11 of 14 confirmed');
        expect(within(lineOf('returned')).getByTestId('owed-block')).toHaveTextContent('It stays a draft until you send it again.');
    });

    it('Give a place on a run with seats, never on a full one; Decline needs its reason', async () => {
        render(<InstructionPage />);
        await settle();
        expect(within(lineOf('ask', 1)).queryByTestId('owed-give')).toBeNull();
        await click(within(lineOf('ask')).getByTestId('owed-give'));
        expect(h.rpc).toHaveBeenCalledWith('academy:decide_enrollment_request', { requestId: 'q1', approve: true });
        h.rpc.mockClear();
        await click(within(lineOf('ask', 1)).getByTestId('owed-decline'));
        // Empty, the platform's required holds the form; blank, the server's words say why.
        fireEvent.change(screen.getByTestId('decline-reason'), { target: { value: '   ' } });
        await click(screen.getByTestId('decline-confirm'));
        expect(screen.getByText('Tell them why. The member reads these words.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(screen.getByTestId('decline-reason'), { target: { value: ' No seats this intake. ' } });
        await click(screen.getByTestId('decline-confirm'));
        expect(h.rpc).toHaveBeenCalledWith('academy:decide_enrollment_request', { requestId: 'q2', approve: false, reason: 'No seats this intake.' });
    });

    it('an ask draws what the member said, and nothing when they said nothing', async () => {
        h.answer = answerOf({ asks: ok([ask('q1', ago(9 * DAY), { message: 'I hold the old certificate' }), ask('q2', ago(1 * DAY), { message: null })]) });
        render(<InstructionPage />);
        await settle();
        expect(within(lineOf('ask')).getByTestId('owed-message')).toHaveTextContent('I hold the old certificate');
        expect(within(lineOf('ask')).getByTestId('owed-message')).toHaveAttribute('data-capture', 'classified');
        expect(within(lineOf('ask', 1)).queryByTestId('owed-message')).toBeNull();
    });

    it('Open the grid, Nudge the 3, Open the draft', async () => {
        render(<InstructionPage />);
        await settle();
        await click(within(lineOf('verdicts')).getByTestId('owed-open-grid'));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'run', id: RUN, tab: 'grid' } });
        expect(within(lineOf('verdicts')).getByTestId('owed-open-grid')).toHaveAttribute('href', `?view=academy&run=${RUN}&tab=grid`);
        await click(within(lineOf('confirm')).getByRole('button', { name: 'Nudge the 3' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:nudge_unconfirmed', { sessionId: RUN2 });
        await click(within(lineOf('returned')).getByTestId('owed-open-draft'));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: COURSE, phase: 'build' } });
    });
});

describe('empty only on a success', () => {
    it('every band read and empty: nothing is waiting', async () => {
        h.answer = answerOf({ asks: ok([]), verdicts: ok([]), confirmations: ok([]), returned: ok([]) });
        render(<InstructionPage />);
        await settle();
        expect(screen.getByTestId('instruction-none')).toHaveTextContent('Nothing is waiting on you.');
        expect(screen.queryByTestId('instruction-band-unavailable')).toBeNull();
    });

    it('a band not read is Unavailable in words, and nothing claims the queue is empty or complete', async () => {
        h.answer = answerOf({ asks: { state: 'unavailable' }, verdicts: ok([]), confirmations: ok([]), returned: ok([]) });
        const { unmount } = render(<InstructionPage />);
        await settle();
        expect(screen.getByTestId('instruction-band-unavailable')).toHaveTextContent("Couldn't read the asks to join.");
        expect(screen.queryByTestId('instruction-none')).toBeNull();
        expect(screen.queryByTestId('instruction-head')).toBeNull();
        unmount();
        // A band in the wrong shape is that band unread, and the rest still count, as "at least".
        h.answer = answerOf({ verdicts: ok([{ sessionId: RUN }]) });
        render(<InstructionPage />);
        await settle();
        expect(screen.getByTestId('instruction-band-unavailable')).toHaveTextContent("Couldn't read the verdicts still to give.");
        expect(screen.getByTestId('instruction-head')).toHaveTextContent('At least 4 things are waiting on you');
    });

    it('a failed read is Unavailable with Try again, never an empty queue', async () => {
        h.fail = true;
        render(<InstructionPage />);
        await waitFor(() => expect(screen.getByTestId('instruction-unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('instruction-none')).toBeNull();
        h.fail = false;
        await click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(lines()).toHaveLength(5));
    });
});

describe('The nudge is not offered inside a day of the last (the server refuses it, NUDGED)', () => {
    const confirmWith = (nudgedAt: string | null) => ok([{
        sessionId: RUN2, runTitle: 'Night lift', courseId: COURSE, courseTitle: 'SAR II', startsAt: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(), silent: 3, of: 14, nudgedAt,
    }]);

    it('nudged two hours ago: no Nudge, Open the run still there; nudged 25 hours ago: Nudge the 3', async () => {
        h.answer = answerOf({ confirmations: confirmWith(ago(2 * 60 * 60 * 1000)) });
        const { unmount } = render(<InstructionPage />);
        await settle();
        expect(within(lineOf('confirm')).queryByTestId('owed-nudge')).toBeNull();
        expect(within(lineOf('confirm')).getByTestId('owed-open-run')).toBeInTheDocument();
        unmount();
        h.answer = answerOf({ confirmations: confirmWith(ago(DAY + 60 * 60 * 1000)) });
        render(<InstructionPage />);
        await settle();
        expect(within(lineOf('confirm')).getByRole('button', { name: 'Nudge the 3' })).toBeInTheDocument();
    });

    it('once pressed, the line read again carries the nudge and the button goes', async () => {
        h.answer = answerOf({ confirmations: confirmWith(null) });
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'academy:nudge_unconfirmed') h.answer = answerOf({ confirmations: confirmWith(new Date().toISOString()) });
            return { nudged: 3 };
        });
        render(<InstructionPage />);
        await settle();
        await click(within(lineOf('confirm')).getByRole('button', { name: 'Nudge the 3' }));
        await waitFor(() => expect(within(lineOf('confirm')).queryByTestId('owed-nudge')).toBeNull());
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });
});
