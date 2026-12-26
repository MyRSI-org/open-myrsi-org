import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';

// =============================================================================
// The verdict grid, on the run's Grid tab and under People in flight's Assess them.
//   - A cell: Competent sends one assess_outcome; a not yet is sent only with its note (the server refuses one without).
//   - A column skips the absent: All competent and Clear act only on the learners marked present or late on a dated
//     run, the rest counted and left; their cells read back, hatched where nobody has judged them.
//   - N is the server's: "Recommend N for certification" counts and sends the lines the reader flags readyToRecommend,
//     never a count the browser makes of the verdicts.
//   - Every control is for whoever passes the run's gate (mayRunSession), hidden otherwise.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answers: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    addToast: vi.fn(),
    perms: new Set<string>(['academy:view', 'academy:instruct']),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            const key = Object.keys(h.answers).find((k) => subset.startsWith(k));
            return structuredClone(key ? h.answers[key] : {});
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: vi.fn(), replaceAcademy: vi.fn() }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55, name: 'Kell Varen' }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, isFetching: {}, orgMeta: { clientRoleId: 1 }, members: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import RunRecord from '../components/views/academy/runs/RunRecord';
import PeopleInFlight from '../components/views/academy/runs/PeopleInFlight';

const R = '00000000-0000-4000-8000-0000000000a1';
const C = '00000000-0000-4000-8000-0000000000c1';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const E2 = '00000000-0000-4000-8000-0000000000e2';
const E3 = '00000000-0000-4000-8000-0000000000e3';
const E4 = '00000000-0000-4000-8000-0000000000e4';
const HOIST = 31;
const BRIEF = 32;
const meta = (n: number) => ({ cap: 200, returned: n, saturated: false, oldestIncludedAt: null });
const line = (enrollmentId: string, name: string, more: Record<string, unknown> = {}) => ({
    enrollmentId, learner: { id: Number.parseInt(enrollmentId.slice(-2), 16), name, avatarUrl: null }, status: 'in_progress',
    answer: 'yes', attendance: 'present', presentMinutes: null, lessonsDone: 9, lessonsTotal: 14, verdicts: [], readyToRecommend: false,
    recommendedAt: null, lastActivityAt: null, ...more,
});
const ROWS = () => [
    line(E1, 'Mira Sovik'),
    line(E2, 'Deke Ruhl', { attendance: 'late', verdicts: [{ outcomeId: HOIST, verdict: 'competent' }] }),
    line(E3, 'Tarn Quill', { attendance: 'absent' }),
    line(E4, 'Ilse Hartt', { attendance: null }),
];
function runOf(more: Record<string, unknown> = {}, rows: unknown[] = ROWS()) {
    return {
        id: R, title: 'Intake 4', courseId: C, courseTitle: 'SAR II', delivery: 'cohort', status: 'in_progress', isImplicit: false,
        startsAt: '2026-09-19T18:30:00.000Z', endsAt: '2026-09-19T21:00:00.000Z', location: 'Port Olisar', capacity: 16, enrolmentOpen: true, held: true, instructors: [],
        counts: { taken: 4, confirmed: 4, declined: 0, silent: 0, present: 1, late: 1, absent: 1, excused: 0, verdictsRecorded: 1, verdictsTotal: 8 },
        competencies: [{ id: HOIST, title: 'Hoist', required: true }, { id: BRIEF, title: 'Brief', required: true }],
        roster: { rows, meta: meta(rows.length), next: null },
        ...more,
    };
}
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const grid = async () => { render(<RunRecord id={R} tab="grid" />); return screen.findByTestId('verdict-grid'); };
const rowOf = (name: string) => screen.getAllByTestId('grid-row').find((r) => r.textContent?.includes(name))!;
const cellOf = (name: string, comp: string) => within(rowOf(name)).getByRole('radiogroup', { name: `${comp}, ${name}` });
const columnOf = (comp: string) => screen.getAllByTestId('grid-column').find((c) => c.textContent?.startsWith(comp))!;

beforeEach(() => {
    h.answers = { academy_run: { academyRun: runOf() } };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.addToast.mockReset();
    h.perms = new Set(['academy:view', 'academy:instruct']);
});

describe('a cell', () => {
    it('Competent is one assess_outcome of that learner on that competency, then the run is read again and the cell signs its line', async () => {
        await grid();
        const reads = h.reads.length;
        await click(within(cellOf('Mira Sovik', 'Hoist')).getByRole('radio', { name: 'Competent' }));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('academy:assess_outcome', { enrollmentId: E1, outcomeId: HOIST, verdict: 'competent' });
        await waitFor(() => expect(h.reads.length).toBeGreaterThan(reads));
        const signed = screen.getByTestId('grid-signed-line');
        expect(signed).toHaveTextContent('What the last cell wrote');
        expect(signed).toHaveTextContent('Competent · Hoist · Mira Sovik · judged by');
        expect(signed).toHaveTextContent('Kell Varen');
    });

    it('a not yet is sent only with its note: blank is refused in words and nothing goes; the note goes with it', async () => {
        await grid();
        await click(within(cellOf('Mira Sovik', 'Brief')).getByRole('radio', { name: 'Not yet' }));
        const cell = cellOf('Mira Sovik', 'Brief').parentElement!;
        await click(within(cell).getByRole('button', { name: 'Save not yet' }));
        expect(within(cell).getByRole('alert')).toHaveTextContent('Say what it was based on. A not yet needs a note.');
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(within(cell).getByRole('textbox'), { target: { value: '  missed the hand signals  ' } });
        await click(within(cell).getByRole('button', { name: 'Save not yet' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:assess_outcome', { enrollmentId: E1, outcomeId: BRIEF, verdict: 'not_yet_competent', note: 'missed the hand signals' });
        await waitFor(() => expect(screen.getByTestId('grid-signed-line')).toHaveTextContent('“missed the hand signals”'));
    });

    it('a refusal puts the cell back and says the server\'s words', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('This learner was recommended. Their verdicts stand.'); });
        await grid();
        await click(within(cellOf('Mira Sovik', 'Hoist')).getByRole('radio', { name: 'Competent' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('This learner was recommended. Their verdicts stand.', null, '', { variant: 'error' }));
        expect(within(cellOf('Mira Sovik', 'Hoist')).getByRole('radio', { name: 'Competent' })).toHaveAttribute('aria-checked', 'false');
        expect(screen.queryByTestId('grid-signed-line')).toBeNull();
    });
});

describe('a column skips the absent', () => {
    it('only a learner marked present or late is a control; the absent and the unmarked read back, hatched NOT ASSESSED', async () => {
        await grid();
        expect(within(rowOf('Mira Sovik')).getAllByRole('radiogroup', { name: /, Mira Sovik$/ })).toHaveLength(2);
        expect(within(rowOf('Deke Ruhl')).getAllByRole('radiogroup', { name: /, Deke Ruhl$/ })).toHaveLength(2);
        for (const name of ['Tarn Quill', 'Ilse Hartt']) {
            expect(within(rowOf(name)).queryAllByRole('radiogroup', { name: new RegExp(`, ${name}$`) })).toHaveLength(0);
            expect(within(rowOf(name)).getAllByRole('img', { name: /not assessed$/ })).toHaveLength(2);
        }
    });

    it('All competent sends the column\'s controls not already competent, and says how many were left', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:assess_outcomes_bulk' ? { assessed: 1, notPresent: 0, standing: 0 } : {}));
        await grid();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'All competent on Hoist' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:assess_outcomes_bulk', { sessionId: R, outcomeId: HOIST, verdict: 'competent', enrollmentIds: [E1] });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('1 judged competent on Hoist · 2 not there, left as they were', null, '', { variant: 'success' }));
    });

    // Sweep: a bulk act whose answer carries no count says what was sent, never the browser's own count of it.
    it('an answer with no count: All competent and Clear say what was sent, with no number of ours', async () => {
        h.rpc.mockImplementation(async () => ({}));
        await grid();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'All competent on Hoist' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('All competent on Hoist sent. The grid is read again.', null, '', { variant: 'success' }));
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'Clear Hoist' }));
        await click(screen.getByTestId('column-clear-confirm'));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Verdicts on Hoist cleared. The grid is read again.', null, '', { variant: 'success' }));
        for (const [words] of h.addToast.mock.calls) expect(String(words)).not.toMatch(/[0-9]/);
    });

    it('Clear takes back only the column\'s controls that hold a verdict, after a confirm', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:clear_outcomes' ? { cleared: 1 } : {}));
        await grid();
        expect(within(columnOf('Brief')).queryByRole('button', { name: 'Clear Brief' })).toBeNull();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'Clear Hoist' }));
        expect(h.rpc).not.toHaveBeenCalled();
        await click(screen.getByTestId('column-clear-confirm'));
        expect(h.rpc).toHaveBeenCalledWith('academy:clear_outcomes', { sessionId: R, outcomeId: HOIST, enrollmentIds: [E2] });
    });

    it('a refused Clear is said in its dialog, which stays open (never a toast under its backdrop); a new Clear opens without it', async () => {
        h.rpc.mockImplementation(async (a: string) => { if (a === 'academy:clear_outcomes') throw new Error('This learner was recommended. Their verdicts stand.'); return {}; });
        await grid();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'Clear Hoist' }));
        await click(screen.getByTestId('column-clear-confirm'));
        const dialog = screen.getByRole('dialog', { name: 'Clear Hoist' });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('This learner was recommended. Their verdicts stand.'));
        expect(h.addToast).not.toHaveBeenCalled();
        await click(within(dialog).getByRole('button', { name: 'Keep them' }));
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'Clear Hoist' }));
        expect(within(screen.getByRole('dialog', { name: 'Clear Hoist' })).queryByRole('alert')).toBeNull();
    });

    it('on a self-paced run (People in flight) there is no night: every learner still on it is judged', async () => {
        h.answers = { academy_run: { academyRun: runOf({ isImplicit: true, delivery: 'self_paced', startsAt: null, endsAt: null }, [line(E1, 'Mira Sovik', { attendance: null }), line(E3, 'Tarn Quill', { attendance: null })]) } };
        const staff = { record: { state: 'ok', data: { inFlight: 2, completed: 0, notAwarded: 0, withdrawn: 0 } }, hiddenRun: R } as never;
        render(<PeopleInFlight staff={staff} canManage={false} reload={() => {}} />);
        await click(await screen.findByTestId('in-flight-assess'));
        expect(within(screen.getByTestId('in-flight-assessment')).getByTestId('verdict-grid')).toBeInTheDocument();
        expect(screen.queryByRole('radiogroup', { name: /^Attendance for/ })).toBeNull();
        expect(screen.getAllByRole('radiogroup', { name: /, (Mira Sovik|Tarn Quill)$/ })).toHaveLength(4);
        expect(h.rpc).not.toHaveBeenCalledWith('academy:get_session', expect.anything());
    });
});

describe('N from the server\'s rule', () => {
    it('Recommend counts and sends the lines the reader flags ready, never the browser\'s count of competent verdicts', async () => {
        const both = [{ outcomeId: HOIST, verdict: 'competent' }, { outcomeId: BRIEF, verdict: 'competent' }];
        h.answers = { academy_run: { academyRun: runOf({}, [
            line(E1, 'Mira Sovik', { verdicts: both, readyToRecommend: false }),
            line(E2, 'Deke Ruhl', { attendance: 'late', verdicts: both, readyToRecommend: true }),
            line(E3, 'Tarn Quill', { attendance: 'absent' }),
        ]) } };
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:recommend_enrollments_bulk' ? { recommended: 1, skipped: 0 } : {}));
        await grid();
        expect(screen.getByTestId('grid-ready-words')).toHaveTextContent('1 of 3 is ready to recommend.');
        expect(within(rowOf('Deke Ruhl')).getByTestId('grid-ready')).toHaveTextContent('Ready');
        expect(within(rowOf('Mira Sovik')).getByTestId('grid-ready')).toHaveTextContent('Not ready');
        expect(within(rowOf('Tarn Quill')).getByTestId('grid-ready')).toHaveTextContent('Absent from this run');
        await click(screen.getByRole('button', { name: 'Recommend 1 for certification' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:recommend_enrollments_bulk', { sessionId: R, enrollmentIds: [E2] });
    });

    it('nobody ready: the sentence says so and no Recommend is drawn', async () => {
        await grid();
        expect(screen.getByTestId('grid-ready-words')).toHaveTextContent('0 of 4 are ready to recommend.');
        expect(screen.queryByTestId('grid-recommend-button')).toBeNull();
        expect(within(rowOf('Mira Sovik')).getByTestId('grid-ready')).toHaveTextContent('2 required competencies outstanding');
        expect(within(rowOf('Deke Ruhl')).getByTestId('grid-ready')).toHaveTextContent('One required competency outstanding');
    });
});

describe('the run\'s gate', () => {
    it('an instructor the run says does not hold it reads the grid back: no cell control, no column tool, no Recommend', async () => {
        h.answers = { academy_run: { academyRun: runOf({ held: false }, ROWS().map((l) => ({ ...l, readyToRecommend: true }))) } };
        await grid();
        expect(screen.queryAllByRole('radiogroup', { name: /, (Mira Sovik|Deke Ruhl)$/ })).toHaveLength(0);
        expect(screen.queryByTestId('column-all-competent')).toBeNull();
        expect(screen.queryByTestId('column-clear')).toBeNull();
        expect(screen.queryByTestId('grid-recommend-button')).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: /^Attendance for/ })).toBeNull();
    });

    it('a Learning Manager works it whether or not they hold it, attendance tapped on the row', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        h.answers = { academy_run: { academyRun: runOf({ held: false }) } };
        await grid();
        expect(screen.getAllByTestId('column-all-competent').length).toBeGreaterThan(0);
        await click(within(screen.getByRole('radiogroup', { name: 'Attendance for Tarn Quill' })).getByRole('radio', { name: 'Present' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:set_attendance', { sessionId: R, entries: [{ enrollmentId: E3, attendance: 'present' }] });
    });
});

// An instructor's own line is someone else's to judge (lib/academy.ts isHeldOwn); the viewer is member 55.
describe('the viewer\'s own line', () => {
    const OWN = '00000000-0000-4000-8000-000000000037';
    const both = [{ outcomeId: HOIST, verdict: 'competent' }, { outcomeId: BRIEF, verdict: 'competent' }];
    const drawn = (own: Record<string, unknown>, others = ROWS()) => { h.answers = { academy_run: { academyRun: runOf({}, [line(OWN, 'Kell Varen', own), ...others]) } }; };

    it('an instructor\'s reads back, says who assesses them, and no column sends it', async () => {
        drawn({ verdicts: [{ outcomeId: BRIEF, verdict: 'competent' }] });
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:assess_outcomes_bulk' ? { assessed: 1, notPresent: 0, standing: 0, own: 0 } : {}));
        await grid();
        expect(within(rowOf('Kell Varen')).queryAllByRole('radiogroup')).toHaveLength(0);
        expect(within(rowOf('Kell Varen')).getByTestId('grid-own')).toHaveTextContent('Someone else assesses you.');
        expect(screen.getAllByTestId('grid-own')).toHaveLength(1);
        expect(within(rowOf('Kell Varen')).getByTestId('grid-attendance')).toHaveTextContent('Present');
        // Brief's only verdict is the viewer's own: nothing there to clear.
        expect(within(columnOf('Brief')).queryByTestId('column-clear')).toBeNull();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'All competent on Hoist' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:assess_outcomes_bulk', { sessionId: R, outcomeId: HOIST, verdict: 'competent', enrollmentIds: [E1] });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('1 judged competent on Hoist · 2 not there, left as they were · yours left for someone else', null, '', { variant: 'success' }));
    });

    it('Clear leaves their verdict and says so', async () => {
        drawn({ verdicts: both });
        await grid();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'Clear Hoist' }));
        expect(screen.getByRole('dialog', { name: 'Clear Hoist' })).toHaveTextContent('1 verdict goes, with its note. Yours stays.');
        await click(screen.getByTestId('column-clear-confirm'));
        expect(h.rpc).toHaveBeenCalledWith('academy:clear_outcomes', { sessionId: R, outcomeId: HOIST, enrollmentIds: [E2] });
    });

    it('with nothing outstanding it says who recommends them, and they are in no count', async () => {
        drawn({ verdicts: both });
        await grid();
        expect(within(rowOf('Kell Varen')).getByTestId('grid-ready')).toHaveTextContent('Someone else recommends you for certification.');
        expect(screen.getByTestId('grid-ready-words')).toHaveTextContent('0 of 5 are ready to recommend.');
    });

    it('a Learning Manager\'s own line is worked as any other', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        drawn({ verdicts: [] }, []);
        await grid();
        expect(screen.queryByTestId('grid-own')).toBeNull();
        expect(screen.getByRole('radiogroup', { name: 'Attendance for Kell Varen' })).toBeInTheDocument();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'All competent on Hoist' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:assess_outcomes_bulk', { sessionId: R, outcomeId: HOIST, verdict: 'competent', enrollmentIds: [OWN] });
    });

    it('People in flight: Assess them is not offered to an instructor who is the only learner on it; a Learning Manager has it', async () => {
        const only = runOf({ isImplicit: true, delivery: 'self_paced', startsAt: null, endsAt: null }, [line(OWN, 'Kell Varen', { attendance: null })]);
        only.counts.taken = 1;
        h.answers = { academy_run: { academyRun: only } };
        const staff = { record: { state: 'ok', data: { inFlight: 1, completed: 0, notAwarded: 0, withdrawn: 0 } }, hiddenRun: R } as never;
        const { unmount } = render(<PeopleInFlight staff={staff} canManage={false} reload={() => {}} />);
        expect(await screen.findByTestId('in-flight-row')).toHaveTextContent('Kell Varen');
        expect(screen.queryByTestId('in-flight-assess')).toBeNull();
        unmount();
        h.perms = new Set(['academy:view', 'academy:manage']);
        render(<PeopleInFlight staff={staff} canManage reload={() => {}} />);
        expect(await screen.findByTestId('in-flight-assess')).toBeInTheDocument();
    });
});

// Clear says its failure in its dialog, so while it runs Keep them waits (a dialog shut mid-act would lose the refusal that
// lands after) and Esc keeps it.
describe('the Clear dialog while its act runs', () => {
    it('Keep them waits and Esc keeps it, so the refusal that lands is said in it', async () => {
        let land: () => void = () => undefined;
        const gate = new Promise<void>((r) => { land = r; });
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'academy:clear_outcomes') { await gate; throw new Error('This learner was recommended. Their verdicts stand.'); }
            return {};
        });
        await grid();
        await click(within(columnOf('Hoist')).getByRole('button', { name: 'Clear Hoist' }));
        await click(screen.getByTestId('column-clear-confirm'));
        const dialog = screen.getByRole('dialog', { name: 'Clear Hoist' });
        const keep = within(dialog).getByRole('button', { name: 'Keep them' });
        expect(keep).toBeDisabled();
        await click(keep);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(screen.getByRole('dialog', { name: 'Clear Hoist' })).toBe(dialog);
        await act(async () => { land(); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('This learner was recommended. Their verdicts stand.'));
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
