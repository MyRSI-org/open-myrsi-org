import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, renderHook, screen, within, waitFor, act, cleanup, fireEvent } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Runs, the run and people in flight.
//   - The run is a record page read from `academy_run` alone; its one-way door, Finish, wears the warn tape and its
//     sentence, under way and in its dialog, and only Finish it sends the move.
//   - Attendance saves per tap: each tap one `academy:set_attendance` of that learner alone, shown at once and put back
//     on a refusal; Mark everyone present marks only the unmarked.
//   - No count from another run: a roster line says this run's answer, mark and lessons, nothing else.
//   - Every control, the "Accepting new people" Switch among them, is for whoever passes the run's gate (academy:instruct
//     and, by assertCanRunSession, a Learning Manager or a holder: the reader's `held`), hidden otherwise; People in flight
//     too. A self-paced course's hidden run is never drawn as a run. Every read fails to Unavailable in words.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answers: {} as Record<string, unknown>,
    fail: null as null | number,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    replaceAcademy: vi.fn(),
    addToast: vi.fn(),
    perms: new Set<string>(['academy:view', 'academy:instruct']),
    members: [] as Array<{ id: number; name: string; roleId: number }>,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    refreshRoster: vi.fn(async () => {}),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail !== null) throw Object.assign(new Error('down'), { status: h.fail });
            const key = Object.keys(h.answers).find((k) => subset.startsWith(k));
            return structuredClone(key ? h.answers[key] : {});
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy, replaceAcademy: h.replaceAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: h.rpc, isFetching: {}, orgMeta: { clientRoleId: 1 },
        members: h.members,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ rosterState: h.rosterState, refreshRoster: h.refreshRoster }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import RunRecord from '../components/views/academy/runs/RunRecord';
import RunsPage from '../components/views/academy/runs/RunsPage';
import PeopleInFlight from '../components/views/academy/runs/PeopleInFlight';
import { ASSIGN_MAX, landRun, mayRunSession } from '../components/views/academy/runs/runModel';
import { useMemberTicks } from '../components/views/academy/workspace/useMemberTicks';

const R = '00000000-0000-4000-8000-0000000000a1';
const R2 = '00000000-0000-4000-8000-0000000000a2';
const C = '00000000-0000-4000-8000-0000000000c1';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const E2 = '00000000-0000-4000-8000-0000000000e2';
const E3 = '00000000-0000-4000-8000-0000000000e3';
const meta = (n: number, cap = 200) => ({ cap, returned: n, saturated: n >= cap, oldestIncludedAt: null });
const line = (enrollmentId: string, name: string, more: Record<string, unknown> = {}) => ({
    enrollmentId, learner: { id: Number.parseInt(enrollmentId.slice(-2), 16), name, avatarUrl: null }, status: 'in_progress',
    answer: 'yes', attendance: null, presentMinutes: null, lessonsDone: 9, lessonsTotal: 14, verdicts: [], readyToRecommend: false,
    recommendedAt: null, lastActivityAt: '2026-10-01T00:00:00.000Z', ...more,
});
function runOf(more: Record<string, unknown> = {}, rows: unknown[] = [line(E1, 'Mira Sovik'), line(E2, 'Deke Ruhl', { attendance: 'late' }), line(E3, 'Tarn Quill', { answer: null })]) {
    return {
        id: R, title: 'Intake 4', courseId: C, courseTitle: 'SAR II', delivery: 'cohort', status: 'in_progress', isImplicit: false,
        startsAt: '2026-09-19T18:30:00.000Z', endsAt: '2026-09-19T21:00:00.000Z', location: 'Port Olisar', capacity: 16, enrolmentOpen: true, held: true, instructors: [],
        counts: { taken: 14, confirmed: 11, declined: 0, silent: 3, present: 9, late: 2, absent: 1, excused: 1, verdictsRecorded: 18, verdictsTotal: 42 },
        competencies: [{ id: 31, title: 'Hoist', required: true }, { id: 32, title: 'Brief', required: true }, { id: 33, title: 'Log', required: true }],
        roster: { rows, meta: meta(rows.length), next: null },
        ...more,
    };
}
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading this run' })).toBeNull());
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const rowOf = (name: string) => screen.getAllByTestId('roster-row').find((r) => r.textContent?.includes(name))!;

beforeEach(() => {
    h.answers = { academy_run: { academyRun: runOf() } };
    h.members = [{ id: 70, name: 'Ilse Hartt', roleId: 2 }, { id: 71, name: 'Client Carr', roleId: 1 }];
    h.rosterState = 'loaded';
    h.refreshRoster.mockClear();
    h.fail = null;
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.openAcademy.mockReset();
    h.replaceAcademy.mockReset();
    h.addToast.mockReset();
    h.perms = new Set(['academy:view', 'academy:instruct']);
});

describe('the run: a record read from academy_run alone', () => {
    it('crumbs only (Runs › the run), its course, date and place; the phase strip; this run\'s four figures', async () => {
        render(<RunRecord id={R} />);
        await settle();
        expect(h.reads).toEqual([`academy_run&id=${R}`]);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Intake 4');
        expect(screen.getByTestId('run-facts')).toHaveTextContent('SAR II');
        expect(screen.getByTestId('run-facts')).toHaveTextContent('Port Olisar');
        expect(screen.getByRole('list', { name: 'Where the run is' })).toBeInTheDocument();
        expect(screen.getByTestId('figure-confirmed')).toHaveTextContent('11');
        expect(screen.getByTestId('figure-confirmed')).toHaveTextContent('3 not answered');
        expect(screen.getByTestId('figure-present')).toHaveTextContent('2 late · 1 excused');
    });

    it('card headers in the accent: the roster and the grid', async () => {
        const { unmount } = render(<RunRecord id={R} />);
        await settle();
        const accent = (name: string) => {
            const el = screen.getByRole('heading', { name, level: 2 });
            expect(el.className).toMatch(/\btext-accent\b/);
            expect(el.className).not.toMatch(/\btext-(ink|ink-2|mute|dim|faint)\b/);
        };
        accent('Roster');
        unmount();
        render(<RunRecord id={R} tab="grid" />);
        await settle();
        accent('Verdicts');
        // The Grid tab is the verdict grid, read from the same academy_run (builder 2); the v15 body is gone.
        expect(screen.getByTestId('verdict-grid')).toBeInTheDocument();
        expect(screen.queryByTestId('v15-roster')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a failed read is Unavailable in words with Try again, never a zero; the ONE 404 says its words', async () => {
        h.fail = 500;
        const { unmount } = render(<RunRecord id={R} />);
        await waitFor(() => expect(screen.getByTestId('academy-record-unavailable')).toHaveTextContent("Couldn't read this run."));
        expect(screen.queryByTestId('run-figures')).toBeNull();
        unmount();
        h.fail = 404;
        render(<RunRecord id={R} />);
        await waitFor(() => expect(screen.getByTestId('academy-record-gone')).toHaveTextContent('That is no longer available.'));
    });

    it('an answer not in its shape is Unavailable, never an empty roster', async () => {
        h.answers = { academy_run: { academyRun: { ...runOf(), counts: { taken: 3 } } } };
        render(<RunRecord id={R} />);
        await waitFor(() => expect(screen.getByTestId('academy-record-unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('roster-none')).toBeNull();
    });

    it('a self-paced course\'s hidden run is never drawn as a run: the address becomes its course\'s Run phase', async () => {
        h.answers = { academy_run: { academyRun: runOf({ isImplicit: true, delivery: 'self_paced', status: 'scheduled' }) } };
        render(<RunRecord id={R} />);
        await waitFor(() => expect(h.replaceAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C, phase: 'run' } }));
        expect(screen.queryByTestId('run-record')).toBeNull();
    });
});

describe('the one-way door wears the tape', () => {
    it('under way: the tape and its sentence over Finish; Finish opens the dialog with the tape, and only Finish it sends', async () => {
        render(<RunRecord id={R} />);
        await settle();
        expect(screen.getByTestId('finish-tape')).toHaveClass('sf-tape', 'sf-tape-warn');
        expect(screen.getByTestId('finish-words')).toHaveTextContent('Finishing a run is permanent. Finish it when the verdicts are in, not when the evening ends.');
        await click(screen.getByTestId('run-finish'));
        expect(h.rpc).not.toHaveBeenCalled();
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByTestId('finish-dialog-tape')).toHaveClass('sf-tape-warn');
        expect(dialog).toHaveTextContent('24 verdicts are still to give.');
        await click(within(dialog).getByTestId('run-finish-confirm'));
        expect(h.rpc).toHaveBeenCalledWith('academy:set_session_status', { sessionId: R, status: 'completed' });
    });

    it('a scheduled run starts, with no tape; a finished run has no move at all', async () => {
        h.answers = { academy_run: { academyRun: runOf({ status: 'scheduled' }) } };
        const { unmount } = render(<RunRecord id={R} />);
        await settle();
        expect(screen.queryByTestId('finish-tape')).toBeNull();
        await click(screen.getByTestId('run-start'));
        expect(h.rpc).toHaveBeenCalledWith('academy:set_session_status', { sessionId: R, status: 'in_progress' });
        unmount();
        h.answers = { academy_run: { academyRun: runOf({ status: 'completed' }) } };
        render(<RunRecord id={R} />);
        await settle();
        expect(screen.queryByTestId('run-moves')).toBeNull();
        expect(screen.queryByTestId('run-edit')).toBeNull();
        expect(screen.queryByTestId('enrolment-switch')).toBeNull();
    });

    it('Cancel run says everyone on it is told before it asks', async () => {
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('run-cancel'));
        expect(screen.getByRole('dialog')).toHaveTextContent('Everyone on it is told.');
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('Edit run', () => {
    const open = async (more: Record<string, unknown> = {}) => {
        h.answers = { academy_run: { academyRun: runOf(more) } };
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('run-edit'));
        return within(screen.getByTestId('edit-run-form'));
    };
    const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
    const save = () => click(screen.getByTestId('edit-run-save'));

    it("a run with no date (Run it again's copy) is given one: only the changed keys go, then the run is read again", async () => {
        const form = await open({ status: 'scheduled', startsAt: null, endsAt: null });
        expect(form.getByRole('textbox', { name: 'Name' })).toHaveValue('Intake 4');
        type(form.getByLabelText('Starts'), '2099-09-19T18:30');
        await save();
        expect(h.rpc.mock.calls).toEqual([['academy:update_session', { sessionId: R, startsAt: '2099-09-19T18:30:00.000Z' }]]);
        await waitFor(() => expect(h.reads).toHaveLength(2));
        expect(screen.queryByTestId('edit-run-form')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it("the times are shown and read on the page's own clock (the viewer's zone), while it is under way too", async () => {
        h.fmt.prefs.timezone = 'Asia/Tokyo';
        try {
            const form = await open();
            expect(form.getByLabelText('Starts')).toHaveValue('2026-09-20T03:30');
            type(form.getByLabelText('Starts'), '2026-09-20T04:00');
            type(form.getByLabelText('Seats'), '');
            type(form.getByLabelText('Where'), 'Levski');
            await save();
            expect(h.rpc.mock.calls).toEqual([['academy:update_session', { sessionId: R, startsAt: '2026-09-19T19:00:00.000Z', location: 'Levski', capacity: null }]]);
        } finally {
            h.fmt.prefs.timezone = 'UTC';
        }
    });

    it('a blank name or an end before the start is said on its field and nothing goes; nothing changed sends nothing', async () => {
        const form = await open();
        type(form.getByLabelText('Ends'), '2026-09-19T18:00');
        await save();
        expect(screen.getByText('It ends after it starts.')).toBeInTheDocument();
        type(form.getByLabelText('Ends'), '2026-09-19T21:00');
        type(form.getByRole('textbox', { name: 'Name' }), '   ');
        await save();
        expect(screen.getByText('Give the run a name.')).toBeInTheDocument();
        type(form.getByRole('textbox', { name: 'Name' }), 'Intake 4');
        await save();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.queryByTestId('edit-run-form')).toBeNull();
    });

    it("a refusal stays in the dialog in the server's words, with what was typed", async () => {
        h.rpc.mockImplementation(async () => { throw new Error('A run ends after it starts.'); });
        const form = await open();
        type(form.getByLabelText('Where'), 'Levski');
        await save();
        expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('A run ends after it starts.');
        expect(form.getByLabelText('Where')).toHaveValue('Levski');
        expect(h.reads).toHaveLength(1);
    });
});

describe('attendance saves per tap', () => {
    it('one tap is one write of that learner alone, shown at once', async () => {
        let release: () => void = () => {};
        h.rpc.mockImplementation(() => new Promise((r) => { release = () => r({ marked: 1, skipped: 0 }); }));
        render(<RunRecord id={R} />);
        await settle();
        const marks = within(rowOf('Mira Sovik')).getByRole('radiogroup', { name: 'Attendance for Mira Sovik' });
        await click(within(marks).getByRole('radio', { name: 'Late' }));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('academy:set_attendance', { sessionId: R, entries: [{ enrollmentId: E1, attendance: 'late' }] });
        expect(within(marks).getByRole('radio', { name: 'Late' })).toHaveAttribute('aria-checked', 'true');
        await act(async () => { release(); });
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a refused tap is put back and says why', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('This run was cancelled.'); });
        render(<RunRecord id={R} />);
        await settle();
        const marks = within(rowOf('Mira Sovik')).getByRole('radiogroup');
        await click(within(marks).getByRole('radio', { name: 'Present' }));
        await waitFor(() => expect(within(marks).getByRole('radio', { name: 'Present' })).toHaveAttribute('aria-checked', 'false'));
        expect(h.addToast).toHaveBeenCalledWith('This run was cancelled.', null, '', { variant: 'error' });
    });

    it('Mark everyone present marks the unmarked only; a mark already tapped stays', async () => {
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-all-present'));
        expect(h.rpc).toHaveBeenCalledWith('academy:set_attendance', {
            sessionId: R, entries: [{ enrollmentId: E1, attendance: 'present' }, { enrollmentId: E3, attendance: 'present' }],
        });
    });

    // An instructor's own mark is someone else's (lib/academy.ts isHeldOwn); the viewer is member 55.
    it('an instructor\'s own line reads back and is not marked present with the rest; a Learning Manager\'s is', async () => {
        const OWN = '00000000-0000-4000-8000-000000000037';
        h.answers = { academy_run: { academyRun: runOf({}, [line(OWN, 'Kell Varen'), line(E1, 'Mira Sovik')]) } };
        h.rpc.mockImplementation(async () => ({ marked: 1, skipped: 0, own: 0 }));
        const { unmount } = render(<RunRecord id={R} />);
        await settle();
        expect(within(rowOf('Kell Varen')).queryByRole('radiogroup')).toBeNull();
        expect(within(rowOf('Kell Varen')).getByTestId('roster-attendance')).toHaveTextContent('Not marked');
        expect(within(rowOf('Kell Varen')).getByTestId('roster-own')).toHaveTextContent('Someone else marks your attendance.');
        expect(within(rowOf('Kell Varen')).getByRole('checkbox', { name: 'Select Kell Varen' })).toBeInTheDocument();
        await click(screen.getByTestId('roster-all-present'));
        expect(h.rpc).toHaveBeenCalledWith('academy:set_attendance', { sessionId: R, entries: [{ enrollmentId: E1, attendance: 'present' }] });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('1 marked present · yours left for someone else', null, '', { variant: 'success' }));
        unmount();
        h.perms = new Set(['academy:view', 'academy:manage']);
        render(<RunRecord id={R} />);
        await settle();
        expect(within(rowOf('Kell Varen')).getByRole('radiogroup')).toBeInTheDocument();
        expect(screen.queryByTestId('roster-own')).toBeNull();
        h.rpc.mockClear();
        await click(screen.getByTestId('roster-all-present'));
        expect(h.rpc).toHaveBeenCalledWith('academy:set_attendance', { sessionId: R, entries: [{ enrollmentId: OWN, attendance: 'present' }, { enrollmentId: E1, attendance: 'present' }] });
    });

    it('attendance opens once the run has started: a scheduled run shows the answers and no marks', async () => {
        h.answers = { academy_run: { academyRun: runOf({ status: 'scheduled' }) } };
        render(<RunRecord id={R} />);
        await settle();
        expect(screen.queryAllByRole('radiogroup')).toHaveLength(0);
        expect(screen.queryByTestId('roster-all-present')).toBeNull();
        // The nudge reaches the silent of a run still to start.
        await click(screen.getByTestId('roster-nudge'));
        expect(h.rpc).toHaveBeenCalledWith('academy:nudge_unconfirmed', { sessionId: R });
    });
});

describe('no count from another run', () => {
    it('a roster line is this run\'s answer, mark and lessons, and nothing else', async () => {
        render(<RunRecord id={R} />);
        await settle();
        const tarn = rowOf('Tarn Quill');
        expect(within(tarn).getByTestId('roster-answer')).toHaveTextContent('Not answered');
        expect(within(tarn).getByTestId('roster-lessons')).toHaveTextContent('9 of 14');
        expect(tarn.textContent).toBe('Tarn QuillNot answeredPresentLateAbsentExcused9 of 14');
        expect(screen.getByTestId('run-record').textContent).not.toMatch(/miss|show rate|%/i);
    });
});

describe('the Switch and every control: whoever passes the run\'s gate, hidden otherwise', () => {
    it('the gate is academy:instruct and (a Learning Manager or a holder), read from the server\'s held', () => {
        expect(mayRunSession({ canInstruct: true, canManage: false }, true)).toBe(true);
        expect(mayRunSession({ canInstruct: true, canManage: true }, false)).toBe(true);
        expect(mayRunSession({ canInstruct: true, canManage: false }, false)).toBe(false);
        expect(mayRunSession({ canInstruct: false, canManage: false }, true)).toBe(false);
    });

    it('a holder switches it: the switch sends update_session with the value asked for', async () => {
        h.answers = { academy_run: { academyRun: runOf({ enrolmentOpen: false }) } };
        render(<RunRecord id={R} />);
        await settle();
        const sw = within(screen.getByTestId('enrolment-switch')).getByRole('switch', { name: 'Accepting new people' });
        expect(sw).toHaveAttribute('aria-checked', 'false');
        await click(sw);
        expect(h.rpc).toHaveBeenCalledWith('academy:update_session', { sessionId: R, enrollmentOpen: true });
    });

    it('a Learning Manager who does not hold the run has it too', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.answers = { academy_run: { academyRun: runOf({ held: false }) } };
        render(<RunRecord id={R} />);
        await settle();
        expect(screen.getByTestId('enrolment-switch')).toBeInTheDocument();
        expect(screen.getByTestId('run-finish')).toBeInTheDocument();
    });

    it('anyone else: no Switch, no move, no tool, no selection; the marks read back as words', async () => {
        h.answers = { academy_run: { academyRun: runOf({ held: false }) } };
        render(<RunRecord id={R} />);
        await settle();
        for (const id of ['enrolment-switch', 'run-moves', 'run-edit', 'roster-tools', 'finish-tape']) expect(screen.queryByTestId(id), id).toBeNull();
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(screen.queryAllByRole('radiogroup')).toHaveLength(0);
        expect(within(rowOf('Deke Ruhl')).getByTestId('roster-attendance')).toHaveTextContent('Late');
    });

    it('Add members offers members off the Client role by its ROLE ID; Withdraw selected asks first', async () => {
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        const picker = screen.getByTestId('member-picker');
        expect(within(picker).getAllByTestId('member-candidate').map((c) => c.textContent)).toEqual(['Ilse Hartt']);
        await click(within(picker).getByRole('checkbox', { name: 'Pick Ilse Hartt' }));
        await click(screen.getByTestId('member-add-ticked'));
        expect(h.rpc).toHaveBeenCalledWith('academy:assign_students', { sessionId: R, studentIds: [70] });
        await click(screen.getByRole('button', { name: 'Done' }));
        h.rpc.mockClear();
        await click(within(rowOf('Tarn Quill')).getByRole('checkbox', { name: 'Select Tarn Quill' }));
        await click(screen.getByTestId('roster-withdraw'));
        expect(h.rpc).not.toHaveBeenCalled();
        await click(screen.getByTestId('roster-withdraw-confirm'));
        expect(h.rpc).toHaveBeenCalledWith('academy:withdraw_enrollments_bulk', { sessionId: R, enrollmentIds: [E3] });
    });
});

describe('Add members ticks many and puts them on in ONE call', () => {
    const search = async (q: string) => { await act(async () => { fireEvent.change(screen.getByTestId('member-search'), { target: { value: q } }); }); };
    const runReads = () => h.reads.filter((r) => r.startsWith('academy_run')).length;
    beforeEach(() => {
        h.members = [
            { id: 70, name: 'Ilse Hartt', roleId: 2 }, { id: 72, name: 'Mara Voss', roleId: 2 }, { id: 73, name: 'Ilka Brand', roleId: 2 },
            { id: 71, name: 'Client Carr', roleId: 1 },
        ];
    });

    it('ticks kept across searches, drawn first; Add N sends every tick in one assign_students; the server\'s count said; one read; ticks cleared', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:assign_students' ? 2 : {}));
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        expect(screen.queryByTestId('member-add-ticked')).toBeNull();
        await search('Mara');
        await click(screen.getByRole('checkbox', { name: 'Pick Mara Voss' }));
        await search('Ilka');
        // The tick made under "Mara" stays, in sight, ticked, first.
        expect(screen.getAllByTestId('member-candidate').map((c) => [c.textContent, c.getAttribute('data-ticked')])).toEqual([['Mara Voss', 'true'], ['Ilka Brand', 'false']]);
        await click(screen.getByRole('checkbox', { name: 'Pick Ilka Brand' }));
        expect(screen.getByTestId('member-add-ticked')).toHaveTextContent('Add 2');
        const before = runReads();
        await click(screen.getByTestId('member-add-ticked'));
        expect(h.rpc.mock.calls.filter(([a]) => a === 'academy:assign_students')).toEqual([['academy:assign_students', { sessionId: R, studentIds: [72, 73] }]]);
        expect(h.addToast).toHaveBeenCalledWith('2 added', null, '', { variant: 'success' });
        await waitFor(() => expect(runReads()).toBe(before + 1));
        expect(screen.queryByTestId('member-add-ticked')).toBeNull();
        expect(screen.getAllByRole('checkbox', { name: /^Pick / }).every((c) => !(c as HTMLInputElement).checked)).toBe(true);
    });

    it('the server put nobody on (they were already on it): "Already on the run", never "added"', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:assign_students' ? 0 : {}));
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        await click(screen.getByRole('checkbox', { name: 'Pick Ilse Hartt' }));
        await click(screen.getByTestId('member-add-ticked'));
        expect(h.addToast).toHaveBeenCalledWith('Already on the run', null, '', { variant: 'success' });
    });

    it('The server put fewer on than were ticked; "N of M added", never a bare "N added"', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:assign_students' ? 1 : {}));
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        await click(screen.getByRole('checkbox', { name: 'Pick Mara Voss' }));
        await click(screen.getByRole('checkbox', { name: 'Pick Ilka Brand' }));
        await click(screen.getByTestId('member-add-ticked'));
        expect(h.rpc.mock.calls.filter(([a]) => a === 'academy:assign_students')).toEqual([['academy:assign_students', { sessionId: R, studentIds: [72, 73] }]]);
        expect(h.addToast).toHaveBeenCalledWith('1 of 2 added', null, '', { variant: 'success' });
        expect(h.addToast).not.toHaveBeenCalledWith('1 added', null, '', { variant: 'success' });
    });

    it('a refusal keeps the ticks (said in the server\'s words), and a Client is never offered', async () => {
        h.rpc.mockImplementation(async (a: string) => { if (a === 'academy:assign_students') throw new Error('The run is full.'); return {}; });
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        expect(screen.queryByRole('checkbox', { name: 'Pick Client Carr' })).toBeNull();
        await click(screen.getByRole('checkbox', { name: 'Pick Mara Voss' }));
        await click(screen.getByTestId('member-add-ticked'));
        expect(h.addToast).toHaveBeenCalledWith('The run is full.', null, '', { variant: 'error' });
        expect(screen.getByRole('checkbox', { name: 'Pick Mara Voss' })).toBeChecked();
        expect(screen.getByTestId('member-add-ticked')).toHaveTextContent('Add 1');
    });

    it('the ticks: at most max; a send settles only what it sent (drop on success, merge back first on a refusal), never a tick made since', () => {
        const { result } = renderHook(() => useMemberTicks(2));
        const p = (id: number) => ({ id, name: `M${id}`, avatarUrl: null });
        act(() => { result.current.toggle(p(1)); });
        act(() => { result.current.toggle(p(2)); });
        act(() => { result.current.toggle(p(3)); });
        expect([...result.current.ticked.keys()]).toEqual([1, 2]);
        const sent = result.current.next;
        act(() => { result.current.drop(sent.map((x) => x.id)); });
        act(() => { result.current.toggle(p(3)); });
        act(() => { result.current.drop([1, 2]); });
        expect([...result.current.ticked.keys()]).toEqual([3]);
        act(() => { result.current.merge(sent); });
        // Merged back over the newer tick, the oldest first; one send still takes at most max.
        expect([...result.current.ticked.keys()]).toEqual([1, 2, 3]);
        expect(result.current.next.map((x) => x.id)).toEqual([1, 2]);
    });

    it('at most the server\'s 200 in one go: the 201st member takes no tick, the picker says so, and Add 200 sends 200', async () => {
        expect(ASSIGN_MAX).toBe(200);
        h.members = Array.from({ length: 201 }, (_, i) => ({ id: 1000 + i, name: `Member ${String(i).padStart(3, '0')}`, roleId: 2 }));
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:assign_students' ? 200 : {}));
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        // The first box not yet ticked, 200 times (a plain selector: a role query per press is too slow at this size).
        const picker = screen.getByTestId('member-picker');
        for (let i = 0; i < 200; i += 1) fireEvent.click(picker.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:checked)')!);
        const last = screen.getByRole('checkbox', { name: 'Pick Member 200' });
        expect(last).not.toBeChecked();
        expect(last).toBeDisabled();
        fireEvent.click(last);
        expect(last).not.toBeChecked();
        expect(screen.getByTestId('member-full')).toHaveTextContent('200 at most in one go.');
        expect(screen.getByTestId('member-add-ticked')).toHaveTextContent('Add 200');
        await click(screen.getByTestId('member-add-ticked'));
        const sent = h.rpc.mock.calls.filter(([a]) => a === 'academy:assign_students');
        expect(sent).toHaveLength(1);
        const ids = (sent[0][1] as { studentIds: number[] }).studentIds;
        expect(ids).toHaveLength(200);
        expect(ids).not.toContain(1200);
    }, timeBudget(30_000));

    it('a tick made while Add N is out stays ticked and unsent; the focus goes to the search as Add N goes', async () => {
        h.members = [{ id: 70, name: 'Ilse Hartt', roleId: 2 }, { id: 72, name: 'Mara Voss', roleId: 2 }];
        let release: () => void = () => {};
        h.rpc.mockImplementation((a: string) => (a === 'academy:assign_students' ? new Promise((r) => { release = () => r(1); }) : Promise.resolve({})));
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        await click(screen.getByRole('checkbox', { name: 'Pick Ilse Hartt' }));
        const btn = screen.getByTestId('member-add-ticked');
        btn.focus();
        await click(btn);
        await click(screen.getByRole('checkbox', { name: 'Pick Mara Voss' }));
        await act(async () => { release(); });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('1 added', null, '', { variant: 'success' }));
        expect(h.rpc.mock.calls.filter(([a]) => a === 'academy:assign_students')).toEqual([['academy:assign_students', { sessionId: R, studentIds: [70] }]]);
        expect(screen.getByRole('checkbox', { name: 'Pick Mara Voss' })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: 'Pick Ilse Hartt' })).not.toBeChecked();
        expect(screen.getByTestId('member-add-ticked')).toHaveTextContent('Add 1');
        expect(document.activeElement).toBe(screen.getByTestId('member-search'));
    });
});

describe('The run\'s own instructors, for whoever may work the run', () => {
    const KELL = { id: 90, name: 'Kell Varen', avatarUrl: null };
    beforeEach(() => {
        h.answers = { academy_run: { academyRun: runOf({ instructors: [KELL] }) } };
        h.members = [{ id: 90, name: 'Kell Varen', roleId: 2 }, { id: 70, name: 'Ilse Hartt', roleId: 2 }, { id: 71, name: 'Client Carr', roleId: 1 }];
    });

    it('each through MemberChip with Remove; Add an instructor offers members off the Client role, not already on it; each act its own', async () => {
        render(<RunRecord id={R} />);
        await settle();
        const card = screen.getByTestId('run-instructors');
        expect(within(card).getAllByTestId('run-instructor').map((r) => r.textContent)).toEqual(['Kell VarenRemove']);
        expect(within(card).getByTestId('member-chip')).toHaveTextContent('Kell Varen');
        await click(within(card).getByTestId('run-instructors-add'));
        expect(within(card).getAllByTestId('instructor-candidate').map((c) => c.textContent)).toEqual(['Ilse HarttAdd']);
        await click(within(card).getByRole('button', { name: 'Add Ilse Hartt' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:add_session_instructor', { sessionId: R, targetUserId: 70 });
        await click(within(card).getByRole('button', { name: 'Remove Kell Varen' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('academy:remove_session_instructor', { sessionId: R, targetUserId: 90 }));
    });

    it('a Remove shows at once; a refusal puts the line back with the server\'s words under it, no toast', async () => {
        let refuse: (e: unknown) => void = () => {};
        h.rpc.mockImplementation((a: string) => (a === 'academy:remove_session_instructor' ? new Promise((_ok, no) => { refuse = no; }) : Promise.resolve({})));
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByRole('button', { name: 'Remove Kell Varen' }));
        expect(screen.queryAllByTestId('run-instructor')).toEqual([]);
        expect(screen.getByTestId('run-instructors-none')).toBeInTheDocument();
        await act(async () => { refuse(new Error('You are not an instructor of this session.')); });
        await waitFor(() => expect(screen.getAllByTestId('run-instructor').map((r) => r.textContent)).toEqual(['Kell VarenRemove']));
        expect(screen.getByTestId('run-instructors-refusal')).toHaveTextContent('You are not an instructor of this session.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('as a row goes the focus takes the next row\'s Remove, then Add an instructor; an Add takes it to the search', async () => {
        const ILSE = { id: 70, name: 'Ilse Hartt', avatarUrl: null };
        h.answers = { academy_run: { academyRun: runOf({ instructors: [KELL, ILSE] }) } };
        h.members = [...h.members, { id: 72, name: 'Mara Voss', roleId: 2 }];
        h.rpc.mockImplementation(() => new Promise(() => {}));
        render(<RunRecord id={R} />);
        await settle();
        const kell = screen.getByRole('button', { name: 'Remove Kell Varen' });
        kell.focus();
        await click(kell);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Ilse Hartt' }));
        await click(screen.getByRole('button', { name: 'Remove Ilse Hartt' }));
        expect(document.activeElement).toBe(screen.getByTestId('run-instructors-add'));
        await click(screen.getByTestId('run-instructors-add'));
        const add = screen.getByRole('button', { name: 'Add Mara Voss' });
        add.focus();
        await click(add);
        expect(screen.queryByRole('button', { name: 'Add Mara Voss' })).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('instructor-search'));
    });

    it('Remove on the viewer\'s own line is asked in place first (they may lose the run); Keep me on sends nothing; a Learning Manager is not asked', async () => {
        const ME = { id: 55, name: 'Me Myself', avatarUrl: null };
        h.answers = { academy_run: { academyRun: runOf({ instructors: [ME, KELL] }) } };
        const r = render(<RunRecord id={R} />);
        await settle();
        const mine = screen.getByRole('button', { name: 'Remove Me Myself' });
        mine.focus();
        await click(mine);
        expect(h.rpc).not.toHaveBeenCalled();
        const ask = screen.getByRole('group', { name: 'Remove yourself?' });
        expect(ask).toHaveTextContent('Unless you teach its course, you can no longer open this run.');
        await click(within(ask).getByRole('button', { name: 'Keep me on' }));
        expect(screen.queryByRole('group', { name: 'Remove yourself?' })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Me Myself' }));
        expect(h.rpc).not.toHaveBeenCalled();
        // Another's line is never asked.
        await click(screen.getByRole('button', { name: 'Remove Kell Varen' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:remove_session_instructor', { sessionId: R, targetUserId: 90 });
        h.rpc.mockClear();
        await click(screen.getByRole('button', { name: 'Remove Me Myself' }));
        await click(within(screen.getByRole('group', { name: 'Remove yourself?' })).getByRole('button', { name: 'Remove me' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('academy:remove_session_instructor', { sessionId: R, targetUserId: 55 }));
        r.unmount();
        h.rpc.mockClear();
        h.perms = new Set(['academy:view', 'academy:instruct', 'academy:manage']);
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByRole('button', { name: 'Remove Me Myself' }));
        expect(screen.queryByRole('group', { name: 'Remove yourself?' })).toBeNull();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('academy:remove_session_instructor', { sessionId: R, targetUserId: 55 }));
    });

    it('hidden for anyone who may not work the run (not held, not a Learning Manager)', async () => {
        h.answers = { academy_run: { academyRun: runOf({ held: false, instructors: [KELL] }) } };
        render(<RunRecord id={R} />);
        await settle();
        expect(screen.queryByTestId('run-instructors')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove Kell Varen' })).toBeNull();
    });

    it('an answer without its instructors is not a run (Unavailable), never one with none', () => {
        const raw = { academyRun: runOf() } as { academyRun: Record<string, unknown> };
        expect(landRun(raw)).not.toBeNull();
        delete raw.academyRun.instructors;
        expect(landRun(raw)).toBeNull();
    });
});

describe('people in flight (a self-paced course\'s hidden run)', () => {
    const staff = { record: { state: 'ok', data: { inFlight: 2, completed: 0, notAwarded: 0, withdrawn: 0 } }, hiddenRun: R2 } as never;
    beforeEach(() => {
        h.answers = {
            academy_run: { academyRun: runOf({ id: R2, isImplicit: true, delivery: 'self_paced', status: 'scheduled', counts: { ...runOf().counts, taken: 2 } }, [
                line(E1, 'Tarn Quill', { lessonsDone: 0, lessonsTotal: 11, lastActivityAt: null }), line(E2, 'Ilse Hartt', { lessonsDone: 11, lessonsTotal: 11, status: 'completed' }),
            ]) },
        };
    });

    it('reads the hidden run through academy_run: each learner, their lessons and how long since a tick', async () => {
        render(<PeopleInFlight staff={staff} canManage={false} reload={() => {}} />);
        await waitFor(() => expect(screen.getAllByTestId('in-flight-row')).toHaveLength(2));
        expect(h.reads).toEqual([`academy_run&id=${R2}`]);
        expect(screen.getByRole('heading', { name: 'People in flight' }).className).toMatch(/\btext-accent\b/);
        expect(screen.getAllByTestId('in-flight-row')[0]).toHaveTextContent('0 of 11');
        expect(screen.getAllByTestId('in-flight-stall').map((s) => s.textContent)).toEqual(['Nothing ticked yet', 'Completed']);
    });

    it('the Switch for a holder, and it sends update_session; hidden for an instructor the run says does not hold it', async () => {
        const { unmount } = render(<PeopleInFlight staff={staff} canManage={false} reload={() => {}} />);
        const sw = await screen.findByRole('switch', { name: 'Accepting new people' });
        await click(sw);
        expect(h.rpc).toHaveBeenCalledWith('academy:update_session', { sessionId: R2, enrollmentOpen: false });
        unmount();
        const a = h.answers.academy_run as { academyRun: Record<string, unknown> };
        a.academyRun.held = false;
        render(<PeopleInFlight staff={staff} canManage={false} reload={() => {}} />);
        await waitFor(() => expect(screen.getAllByTestId('in-flight-row')).toHaveLength(2));
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.queryByTestId('in-flight-assess')).toBeNull();
    });

    it('a Learning Manager has it whether or not they hold the run', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        (h.answers.academy_run as { academyRun: Record<string, unknown> }).academyRun.held = false;
        render(<PeopleInFlight staff={staff} canManage reload={() => {}} />);
        expect(await screen.findByRole('switch', { name: 'Accepting new people' })).toBeInTheDocument();
    });

    it('a failed read is Unavailable in words, never "Nobody is on it"', async () => {
        h.fail = 500;
        render(<PeopleInFlight staff={staff} canManage={false} reload={() => {}} />);
        await waitFor(() => expect(screen.getByTestId('in-flight-unavailable')).toHaveTextContent("Couldn't read the people in flight."));
        expect(screen.queryByTestId('in-flight-none')).toBeNull();
    });
});

describe('Runs: one tab at a time, a run opens for whoever may open it', () => {
    const row = (id: string, held: boolean, title: string) => ({
        id, title, courseId: C, courseTitle: 'SAR II', status: 'scheduled', startsAt: '2026-09-19T18:30:00.000Z', endsAt: null,
        location: null, capacity: 16, taken: 14, held,
    });
    beforeEach(() => {
        h.answers = {
            academy_runs: { academyRuns: [row(R, true, 'Intake 4'), row(R2, false, 'Intake 5')], academyRunsMeta: meta(2, 25), academyRunsNext: null },
            academy_courses: { academyCourses: [{ id: C, title: 'SAR II' }] },
        };
    });

    it('a held run opens; another is its date and seats as text, never a link to the 404', async () => {
        render(<RunsPage />);
        await waitFor(() => expect(screen.getAllByTestId('run-row-seats')).toHaveLength(2));
        expect(h.reads).toContain('academy_runs&limit=25&tab=upcoming');
        expect(screen.getAllByTestId('run-row-open').map((a) => a.textContent)).toEqual(['Intake 4']);
        expect(screen.getByTestId('run-row-title')).toHaveTextContent('Intake 5');
        await click(screen.getByTestId('run-row-open'));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'run', id: R } });
    });

    it('a Learning Manager opens every run', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        render(<RunsPage />);
        await waitFor(() => expect(screen.getAllByTestId('run-row-open')).toHaveLength(2));
    });

    it('another tab reads its own page; none only on a read that succeeded; a failure is Unavailable', async () => {
        render(<RunsPage />);
        await waitFor(() => expect(screen.getAllByTestId('run-row-seats')).toHaveLength(2));
        h.answers.academy_runs = { academyRuns: [], academyRunsMeta: meta(0, 25), academyRunsNext: null };
        await click(screen.getByRole('button', { name: /Finished/ }));
        await waitFor(() => expect(screen.getByTestId('runs-empty')).toHaveTextContent('No run has finished.'));
        expect(h.reads).toContain('academy_runs&limit=25&tab=finished');
        h.fail = 500;
        await click(screen.getByRole('button', { name: /Cancelled/ }));
        await waitFor(() => expect(screen.getByTestId('runs-unavailable')).toHaveTextContent("Couldn't read the runs."));
        expect(screen.queryByTestId('runs-empty')).toBeNull();
    });
});

describe('The nudge is not offered inside a day of the last (the server refuses it, NUDGED)', () => {
    const HOUR = 60 * 60 * 1000;
    const scheduled = (nudgedAt: string | null) => ({ academy_run: { academyRun: runOf({ status: 'scheduled', nudgedAt }) } });

    it('nudged two hours ago: no Message the roster; nudged 25 hours ago: there', async () => {
        h.answers = scheduled(new Date(Date.now() - 2 * HOUR).toISOString());
        const { unmount } = render(<RunRecord id={R} />);
        await settle();
        expect(screen.getByTestId('roster-tools')).toBeInTheDocument();
        expect(screen.queryByTestId('roster-nudge')).toBeNull();
        unmount();
        h.answers = scheduled(new Date(Date.now() - 25 * HOUR).toISOString());
        render(<RunRecord id={R} />);
        await settle();
        expect(screen.getByTestId('roster-nudge')).toBeInTheDocument();
    });

    it('once pressed, the run read again carries the nudge and the button goes', async () => {
        h.answers = scheduled(null);
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'academy:nudge_unconfirmed') h.answers = scheduled(new Date().toISOString());
            return { nudged: 3 };
        });
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-nudge'));
        await waitFor(() => expect(screen.queryByTestId('roster-nudge')).toBeNull());
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });
});

describe('A roster page moves only when its read lands', () => {
    const pageRows = (tag: 'a' | 'b', n: number, label: string) =>
        Array.from({ length: n }, (_, i) => line(`00000000-0000-4000-8000-0000000000${tag}${i}`, `${label} page learner ${i + 1}`));
    const pagedRun = (rows: unknown[], next: string | null) =>
        ({ academyRun: { ...runOf({ counts: { ...runOf().counts, taken: 250 } }, rows), roster: { rows, meta: meta(rows.length), next } } });
    const ONE = pagedRun(pageRows('a', 3, 'First'), 'CURSOR2');
    const TWO = pagedRun(pageRows('b', 2, 'Second'), null);
    const pager = () => screen.getByRole('navigation', { name: 'Roster pages' });
    const fwd = () => pager().querySelector('[data-move="fwd"]') as HTMLElement;
    /** Answer the run read by its cursor: page 2's through `two`. */
    const readsBy = async (two: () => Promise<unknown>) => {
        const api = (await import('../services/apiService')).default as { getStateSubset: (s: string) => Promise<unknown> };
        return vi.spyOn(api, 'getStateSubset').mockImplementation((s: string) => {
            h.reads.push(s);
            return s.includes('&after=CURSOR2') ? two() : Promise.resolve(structuredClone(ONE));
        });
    };

    it('a failed page read keeps page 1 under its own number and says so; Try again reads it and moves', async () => {
        let fails = true;
        const spy = await readsBy(async () => {
            if (fails) throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone(TWO);
        });
        try {
            render(<RunRecord id={R} />);
            await settle();
            expect(screen.getAllByTestId('roster-row')).toHaveLength(3);
            expect(pager()).toHaveTextContent(/Page 1 of 2/i);
            await click(fwd());
            await waitFor(() => expect(screen.getByTestId('roster-page-unavailable')).toHaveTextContent("Couldn't read that page."));
            // A page move that failed is the pager's to say, never the record's line as well.
            expect(screen.queryByTestId('record-again-failed')).toBeNull();
            expect(h.reads.some((q) => q.includes('&after=CURSOR2'))).toBe(true);
            // The rows are page 1's and the pager says page 1, never page 2 over page 1's learners.
            expect(screen.getAllByTestId('roster-row')).toHaveLength(3);
            expect(screen.getByText('First page learner 1')).toBeInTheDocument();
            expect(pager()).toHaveTextContent(/Page 1 of 2/i);
            fails = false;
            await click(within(screen.getByTestId('roster-page-unavailable')).getByRole('button', { name: 'Try again' }));
            await waitFor(() => expect(screen.getAllByTestId('roster-row')).toHaveLength(2));
            expect(screen.getByText('Second page learner 1')).toBeInTheDocument();
            expect(pager()).toHaveTextContent(/Page 2 of 2/i);
            expect(screen.queryByTestId('roster-page-unavailable')).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });

    /** Answer each page by its cursor, either page made to fail on its own. */
    const readsFailing = async (down: { one: boolean; two: boolean }) => {
        const api = (await import('../services/apiService')).default as { getStateSubset: (s: string) => Promise<unknown> };
        return vi.spyOn(api, 'getStateSubset').mockImplementation((s: string) => {
            h.reads.push(s);
            const two = s.includes('&after=CURSOR2');
            if (two ? down.two : down.one) return Promise.reject(Object.assign(new Error('down'), { status: 500 }));
            return Promise.resolve(structuredClone(two ? TWO : ONE));
        });
    };
    const flip = () => click(within(screen.getByTestId('enrolment-switch')).getByRole('switch', { name: 'Accepting new people' }));

    // Review fix: past page 1 every read carries page 2's cursor, the read again after a write among them.
    it('on page 2, a write whose read again fails keeps page 2 and says so; a good read again takes the line away', async () => {
        const down = { one: false, two: false };
        const spy = await readsFailing(down);
        try {
            render(<RunRecord id={R} />);
            await settle();
            await click(fwd());
            await waitFor(() => expect(pager()).toHaveTextContent(/Page 2 of 2/i));
            down.two = true;
            await flip();
            await waitFor(() => expect(screen.getByTestId('record-again-failed')).toHaveTextContent("Couldn't read this page again."));
            // Page 2 kept under its own number; the pager has nothing to say about a page it did not move to.
            expect(screen.getAllByTestId('roster-row')).toHaveLength(2);
            expect(screen.getByText('Second page learner 1')).toBeInTheDocument();
            expect(pager()).toHaveTextContent(/Page 2 of 2/i);
            expect(screen.queryByTestId('roster-page-unavailable')).toBeNull();
            down.two = false;
            await flip();
            await waitFor(() => expect(screen.queryByTestId('record-again-failed')).toBeNull());
            expect(pager()).toHaveTextContent(/Page 2 of 2/i);
        } finally {
            spy.mockRestore();
        }
    });

    it('a line said on page 1 goes once page 2 lands, a fresh read of the run', async () => {
        const down = { one: false, two: false };
        const spy = await readsFailing(down);
        try {
            render(<RunRecord id={R} />);
            await settle();
            down.one = true;
            await flip();
            await waitFor(() => expect(screen.getByTestId('record-again-failed')).toBeInTheDocument());
            await click(fwd());
            await waitFor(() => expect(pager()).toHaveTextContent(/Page 2 of 2/i));
            expect(screen.getByText('Second page learner 1')).toBeInTheDocument();
            expect(screen.queryByTestId('record-again-failed')).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });

    it('while the next page is read, the page on screen keeps its number', async () => {
        let land: () => void = () => {};
        const spy = await readsBy(() => new Promise((r) => { land = () => r(structuredClone(TWO)); }));
        try {
            render(<RunRecord id={R} />);
            await settle();
            await click(fwd());
            expect(pager()).toHaveTextContent(/Page 1 of 2/i);
            expect(pager()).toHaveTextContent(/Loading/);
            expect(screen.getAllByTestId('roster-row')).toHaveLength(3);
            await act(async () => { land(); });
            await waitFor(() => expect(pager()).toHaveTextContent(/Page 2 of 2/i));
            expect(screen.getAllByTestId('roster-row')).toHaveLength(2);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('One learner\'s taps are saved one after another, ending on the last', () => {
    // The row store: what the server holds for Mira Sovik, read back by every academy_run read.
    let held: string | null = null;
    const answer = () => { h.answers = { academy_run: { academyRun: runOf({}, [line(E1, 'Mira Sovik', { attendance: held }), line(E2, 'Deke Ruhl')]) } }; };
    const writes: Array<{ attendance: string; done: () => void }> = [];
    beforeEach(() => {
        held = null;
        writes.length = 0;
        answer();
        h.rpc.mockImplementation((a: string, p?: unknown) => {
            if (a !== 'academy:set_attendance') return Promise.resolve({});
            const attendance = (p as { entries: Array<{ attendance: string }> }).entries[0].attendance;
            return new Promise((resolve) => { writes.push({ attendance, done: () => { held = attendance; answer(); resolve({ marked: 1, skipped: 0 }); } }); });
        });
    });
    const radio = (name: string) => within(within(rowOf('Mira Sovik')).getByRole('radiogroup')).getByRole('radio', { name });

    it('a second tap waits for the first write; the server ends on the last tap and the screen shows it', async () => {
        render(<RunRecord id={R} />);
        await settle();
        await click(radio('Late'));
        await click(radio('Excused'));
        expect(writes.map((w) => w.attendance)).toEqual(['late']);
        expect(radio('Excused')).toHaveAttribute('aria-checked', 'true');
        await act(async () => { writes[0].done(); });
        await waitFor(() => expect(writes.map((w) => w.attendance)).toEqual(['late', 'excused']));
        await act(async () => { writes[1].done(); });
        expect(held).toBe('excused');
        await waitFor(() => expect(h.reads.filter((q) => q.startsWith('academy_run&')).length).toBeGreaterThanOrEqual(2));
        expect(radio('Excused')).toHaveAttribute('aria-checked', 'true');
        expect(radio('Late')).toHaveAttribute('aria-checked', 'false');
    });

    it('arrowing Present to Excused saves twice at most, the last Excused; only the latest tap waits', async () => {
        render(<RunRecord id={R} />);
        await settle();
        const arrow = (name: string) => act(async () => { radio(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        await arrow('Present');
        await arrow('Late');
        await arrow('Absent');
        expect(writes.map((w) => w.attendance)).toEqual(['late']);
        await act(async () => { writes[0].done(); });
        await waitFor(() => expect(writes.map((w) => w.attendance)).toEqual(['late', 'excused']));
        await act(async () => { writes[1].done(); });
        expect(held).toBe('excused');
    });

    it('once its write settles, the screen shows what the server holds, not the tap', async () => {
        render(<RunRecord id={R} />);
        await settle();
        await click(radio('Late'));
        // Another holder marked Absent after this write: the read that follows carries Absent.
        await act(async () => { writes[0].done(); held = 'absent'; answer(); });
        await waitFor(() => expect(radio('Absent')).toHaveAttribute('aria-checked', 'true'));
        expect(radio('Late')).toHaveAttribute('aria-checked', 'false');
    });
});

describe('Add members never says "Nobody matches." over a roster that was not read', () => {
    it('the roster read came back without the roster: "Couldn\'t read the members." with Try again, which reads it again', async () => {
        h.members = [];
        h.rosterState = 'missing';
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        const picker = screen.getByTestId('member-picker');
        expect(within(picker).getByTestId('member-none')).toHaveTextContent("Couldn't read the members.");
        expect(within(picker).queryByText('Nobody matches.')).toBeNull();
        await click(within(picker).getByRole('button', { name: 'Try again' }));
        expect(h.refreshRoster).toHaveBeenCalledTimes(1);
    });

    it('…still being read: no claim at all; read and empty of matches: "Nobody matches."', async () => {
        h.members = [];
        h.rosterState = 'pending';
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        expect(within(screen.getByTestId('member-picker')).getByRole('status', { name: 'Reading the members' })).toBeInTheDocument();
        expect(screen.queryByText('Nobody matches.')).toBeNull();
        cleanup();
        h.rosterState = 'loaded';
        render(<RunRecord id={R} />);
        await settle();
        await click(screen.getByTestId('roster-add'));
        expect(within(screen.getByTestId('member-picker')).getByTestId('member-none')).toHaveTextContent('Nobody matches.');
    });
});
