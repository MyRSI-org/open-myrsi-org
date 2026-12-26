import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';

// =============================================================================
// The training record, read from `academy_transcript&member=` alone and drawn as the reader sent it.
//   - The four lines per enrolment, in order, each attributed and dated: attendance, each verdict (its note marked), the
//     recommendation, the award (Certified; or Completed, not awarded).
//   - Withdrawn: a withdrawn enrolment says so and draws no verdict; a withdrawn certificate's line, its officer drawn
//     exactly when the reader sent one (the owner glance: nothing hidden, nothing added).
//   - Attendance only where the reader put it: an enrolment without `attendance` draws no attendance line, whatever the
//     viewer; nothing is counted in the browser.
//   - The ONE 404 in its words; a failed read or one not in its shape is Unavailable with Try again.
//   - Print / PDF prints the document alone.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    fail: null as null | number,
    reads: [] as string[],
    openAcademy: vi.fn(),
    perms: new Set<string>(['academy:view', 'academy:manage']),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail !== null) throw Object.assign(new Error('no'), { status: h.fail });
            return structuredClone(h.answer);
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import TrainingRecordPage from '../components/views/academy/transcript/TrainingRecord';
import { enrolmentLines } from '../components/views/academy/transcript/trainingRecordModel';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const act_ = (by: { id: number; name: string; avatarUrl: null } | null, at: string) => ({ by, at });
const RUN = '00000000-0000-4000-8000-0000000000a1';
const COURSE = '00000000-0000-4000-8000-0000000000c1';

const earned = (over: Record<string, unknown> = {}) => ({
    enrollmentId: '00000000-0000-4000-8000-0000000000e1', courseId: COURSE, courseTitle: 'SAR Pilot II', sessionId: RUN, runTitle: 'Intake 4',
    isImplicit: false, status: 'completed', enrolledAt: '2026-09-01T10:00:00Z',
    attendance: { mark: 'late', minutes: 130, at: '2026-09-19T20:00:00Z' },
    verdicts: [
        { outcomeId: 1, title: 'Seals a breach solo', required: true, verdict: 'competent', assessor: person(7, 'K. Varen'), at: '2026-09-19T21:00:00Z', note: 'clean solo seal, second attempt' },
        { outcomeId: 2, title: 'Hot extraction', required: true, verdict: 'not_yet_competent', assessor: person(7, 'K. Varen'), at: '2026-09-18T21:00:00Z', note: null, beforeNotes: true },
    ],
    recommended: act_(person(7, 'K. Varen'), '2026-09-20T09:00:00Z'),
    completed: act_(person(8, 'T. Aldren'), '2026-09-22T09:00:00Z'),
    awarded: act_(person(8, 'T. Aldren'), '2026-09-22T09:00:00Z'),
    ...over,
});
const transcript = (over: Record<string, unknown> = {}) => ({
    academyTranscript: {
        member: person(42, 'Deke Ruhl'),
        certificates: [
            { certificate: { id: 9, name: 'SAR Pilot II' }, awardedAt: '2026-09-22T09:00:00Z', reviewedAt: null, currency: 'current', dueAt: null, awardedBy: person(8, 'T. Aldren') },
            { certificate: { id: 3, name: 'Flight Basics' }, awardedAt: '2025-03-11T09:00:00Z', reviewedAt: null, currency: 'stale', dueAt: '2026-03-11T09:00:00Z', awardedBy: null },
        ],
        withdrawnCertificates: [],
        enrolments: [earned()],
        attendanceEverywhere: true,
        ...over,
    },
});

const mount = async (id = '42') => {
    const r = render(<TrainingRecordPage id={id} />);
    await act(async () => undefined);
    return r;
};
const lines = (scope: HTMLElement = document.body) => within(scope).queryAllByTestId('training-record-line');
const kinds = (scope?: HTMLElement) => lines(scope).map((l) => l.getAttribute('data-kind'));

beforeEach(() => {
    h.answer = transcript();
    h.fail = null;
    h.reads = [];
    h.openAcademy.mockReset();
    h.perms = new Set(['academy:view', 'academy:manage']);
});

describe('the training record reads its own subset', () => {
    it('reads academy_transcript for the member named, and nothing else', async () => {
        await mount('42');
        expect(h.reads).toEqual(['academy_transcript&member=42']);
        expect(screen.getByTestId('training-record')).toBeInTheDocument();
    });
});

describe('the four lines', () => {
    it('an enrolment draws attendance, each verdict, the recommendation and the award, in order, each dated and attributed', async () => {
        await mount();
        const block = screen.getByTestId('training-record-enrolment');
        expect(kinds(block)).toEqual(['attendance', 'verdict', 'verdict', 'recommended', 'awarded']);
        const [att, v1, v2, rec, award] = lines(block);
        expect(att).toHaveTextContent('d(2026-09-19) · Attendance');
        expect(att).toHaveTextContent('Late · present for 2h 10m');
        expect(v1).toHaveTextContent('Competent · Seals a breach solo');
        expect(within(v1).getByTestId('member-chip')).toHaveTextContent('K. Varen');
        // The note is free text that may name people: marked.
        expect(v1.querySelector('q[data-capture="classified"]')).toHaveTextContent('clean solo seal, second attempt');
        expect(v2).toHaveTextContent('Not yet · Hot extraction');
        expect(v2).toHaveTextContent('Assessed before notes were kept.');
        expect(rec).toHaveTextContent('d(2026-09-20) · Recommended');
        expect(within(rec).getByTestId('member-chip')).toHaveTextContent('K. Varen');
        expect(award).toHaveTextContent('d(2026-09-22) · Certified');
        expect(within(award).getByTestId('member-chip')).toHaveTextContent('T. Aldren');
    });

    it('a completion not awarded says so, and a completion signed apart from its later award keeps its own line', () => {
        const notAwarded = enrolmentLines(earned({ awarded: null }) as never);
        expect(notAwarded.map((l) => [l.kind, l.words])).toContainEqual(['completed', 'Completed, not awarded']);
        expect(notAwarded.some((l) => l.kind === 'awarded')).toBe(false);
        const later = enrolmentLines(earned({ awarded: act_(person(9, 'An Awarder'), '2026-10-01T09:00:00Z') }) as never);
        expect(later.slice(-2).map((l) => [l.kind, l.words, l.by?.name])).toEqual([['completed', 'Completed', 'T. Aldren'], ['awarded', 'Certified', 'An Awarder']]);
    });

    it('a competency not assessed is named once, never drawn as a verdict', async () => {
        h.answer = transcript({ enrolments: [earned({ status: 'in_progress', completed: null, awarded: null, recommended: null, verdicts: [
            { outcomeId: 1, title: 'Seals a breach solo', required: true, verdict: null, assessor: null, at: null, note: null },
        ] })] });
        await mount();
        expect(kinds()).toEqual(['attendance']);
        expect(screen.getByTestId('training-record-not-assessed')).toHaveTextContent('Not assessed yet: Seals a breach solo');
    });

    it('certificates carry who issued each and when, and the server\'s currency', async () => {
        await mount();
        const rows = screen.getAllByTestId('training-record-certificate');
        expect(rows[0]).toHaveTextContent('SAR Pilot II');
        expect(rows[0]).toHaveTextContent('d(2026-09-22)');
        expect(within(rows[0]).getByTestId('member-chip')).toHaveTextContent('T. Aldren');
        expect(within(rows[0]).queryByTestId('training-record-currency')).toBeNull();
        expect(within(rows[1]).getByTestId('training-record-currency')).toHaveTextContent('Needs review');
    });
});

describe('withdrawn', () => {
    it('a withdrawn enrolment says Withdrawn and draws no verdict', async () => {
        h.answer = transcript({ enrolments: [earned({ status: 'withdrawn', attendance: undefined, verdicts: [], recommended: null, completed: null, awarded: null })] });
        await mount();
        const block = screen.getByTestId('training-record-enrolment');
        expect(block).toHaveAttribute('data-status', 'withdrawn');
        expect(kinds(block)).toEqual(['withdrawn']);
        expect(screen.queryByTestId('training-record-not-assessed')).toBeNull();
    });

    it('a withdrawn certificate\'s line, its officer drawn exactly when the reader sent one', async () => {
        h.answer = transcript({ withdrawnCertificates: [
            { name: 'Field Medic', at: '2026-10-03T09:00:00Z', by: person(11, 'Officer Hale') },
            { name: 'Dispatch Cert', at: '2026-08-01T09:00:00Z', by: null },
        ] });
        await mount();
        const [first, second] = screen.getAllByTestId('training-record-withdrawn-line');
        expect(first).toHaveTextContent('Field Medic');
        expect(first).toHaveTextContent('Withdrawn d(2026-10-03)');
        expect(within(first).getByTestId('member-chip')).toHaveTextContent('Officer Hale');
        expect(second).toHaveTextContent('Withdrawn d(2026-08-01)');
        expect(within(second).queryByTestId('member-chip')).toBeNull();
    });

    it('nothing withdrawn: no withdrawn section at all', async () => {
        await mount();
        expect(screen.queryByTestId('training-record-withdrawn')).toBeNull();
    });
});

describe('attendance only where the reader put it', () => {
    it('an enrolment the reader sent without attendance draws no attendance line; one with it does', async () => {
        h.perms = new Set(['academy:view', 'academy:instruct']);
        const other = earned({ enrollmentId: '00000000-0000-4000-8000-0000000000e2', courseTitle: 'Medic I', attendance: undefined });
        h.answer = transcript({ enrolments: [earned(), other], attendanceEverywhere: false });
        await mount();
        const [mine, theirs] = screen.getAllByTestId('training-record-enrolment');
        expect(kinds(mine)[0]).toBe('attendance');
        expect(kinds(theirs)).not.toContain('attendance');
        expect(theirs).not.toHaveTextContent(/attendance|not marked|absent/i);
        expect(screen.getByTestId('training-record-attendance-scope')).toHaveTextContent('Attendance on your runs only');
    });

    it('the model adds no attendance line the reader did not send', () => {
        expect(enrolmentLines(earned({ attendance: undefined }) as never).some((l) => l.kind === 'attendance')).toBe(false);
    });

    it('a reader of every run is not told the scope', async () => {
        await mount();
        expect(screen.queryByTestId('training-record-attendance-scope')).toBeNull();
    });
});

describe('the record\'s states', () => {
    it('the ONE 404 says its words', async () => {
        h.fail = 404;
        await mount();
        expect(screen.getByTestId('academy-record-gone')).toHaveTextContent('That is no longer available.');
        expect(screen.queryByTestId('training-record')).toBeNull();
    });

    it('a failed read, or one not in its shape, is Unavailable with Try again; Try again reads again', async () => {
        h.fail = 500;
        await mount();
        const box = screen.getByTestId('academy-record-unavailable');
        expect(box).toHaveTextContent("Couldn't read the training record.");
        h.fail = null;
        await act(async () => { within(box).getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(screen.getByTestId('training-record')).toBeInTheDocument());

        h.answer = { academyTranscript: { member: person(42, 'Deke Ruhl'), certificates: 'nope' } };
        render(<TrainingRecordPage id="43" />);
        await act(async () => undefined);
        expect(screen.getAllByTestId('academy-record-unavailable')).toHaveLength(1);
    });
});

describe('the page and its print', () => {
    it('a Learning Manager has the way back to Records; anyone else no crumb that goes there', async () => {
        const r = await mount();
        await act(async () => { screen.getByRole('button', { name: 'Records' }).click(); });
        expect(h.openAcademy).toHaveBeenCalledWith('records');
        r.unmount();
        h.perms = new Set(['academy:view', 'academy:instruct']);
        await mount();
        expect(screen.queryByRole('button', { name: 'Records' })).toBeNull();
        expect(screen.getAllByText('Training record').length).toBeGreaterThan(0);
    });

    it('Print / PDF prints, and the document is the one thing marked to print, its button marked to go', async () => {
        const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
        await mount();
        const doc = screen.getByTestId('training-record');
        expect(doc).toHaveAttribute('data-print-document');
        expect(document.querySelectorAll('[data-print-document]')).toHaveLength(1);
        const button = screen.getByTestId('training-record-print');
        expect(button).toHaveAttribute('data-print-hide');
        await act(async () => { button.click(); });
        expect(print).toHaveBeenCalledTimes(1);
        print.mockRestore();
    });
});
