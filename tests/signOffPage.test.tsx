import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';

// =============================================================================
// Sign-off, read from `academy_signoff` alone.
//   - A Learning Manager without admin:award:certification completes a recommended learner WITHOUT awarding (award
//     false, which the server takes from them) and is told who can issue it; the Completed, not awarded list is not
//     theirs. An awarder certifies and awards (award true) and has Award on each completion not awarded.
//   - "Certify the N selected" sends the selection through certify_enrollments_bulk and shows each row it refused, in the
//     server's words.
//   - Let into the catalogue: a failing check named, Publish only while every check passes, Return with a note.
//   - Each band fails on its own to Unavailable in words; "none" only on a band that was read.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    fail: false,
    reads: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    openAcademy: vi.fn(),
    addToast: vi.fn(),
    perms: new Set<string>(['academy:view', 'academy:manage']),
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
    return { useAuth: () => ({ currentUser: { id: 55 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }), useFormatDate: () => h.fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/views/academy/signoff/AsksToJoin', () => ({ default: () => <div data-testid="v15-asks" /> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import SignOffPage from '../components/views/academy/signoff/SignOffPage';

const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const E2 = '00000000-0000-4000-8000-0000000000e2';
const E3 = '00000000-0000-4000-8000-0000000000e3';
const S = '00000000-0000-4000-8000-0000000000a1';
const meta = (n: number) => ({ cap: 50, returned: n, saturated: false, oldestIncludedAt: null });
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const pass = (key: string) => ({ key, state: 'pass' });
const ok = <T,>(data: T) => ({ state: 'ok', data });
const recommended = (enrollmentId: string, name: string, certificate: { id: number; name: string } | null = { id: 9, name: 'SAR Pilot II' }) => ({
    enrollmentId, learner: person(Number.parseInt(enrollmentId.slice(-2), 16), name), courseId: C1, courseTitle: 'SAR II', sessionId: S, runTitle: 'Intake 4',
    recommended: { by: person(80, 'Kell Varen'), at: '2026-10-20T10:00:00.000Z' }, certificate,
});
function answerOf(canAward: boolean, more: Record<string, unknown> = {}) {
    return {
        academySignoff: {
            curricula: ok({
                rows: [
                    { courseId: C1, title: 'Medic I', submittedAt: '2026-10-20T00:00:00.000Z', authors: [person(81, 'Tess Aldren')], checks: ['lessons', 'competency', 'instructor', 'linked', 'certificate'].map(pass) },
                    { courseId: C2, title: 'Salvage Ops', submittedAt: '2026-10-11T00:00:00.000Z', authors: [], checks: [pass('lessons'), { key: 'linked', state: 'fail', unlinked: ['Cutting'] }] },
                ],
                meta: meta(2),
            }),
            recommended: ok({ rows: [recommended(E1, 'Deke Ruhl'), recommended(E2, 'Ilse Hartt'), recommended(E3, 'Tarn Quill', null)], meta: meta(3) }),
            notAwarded: ok({ rows: [{ enrollmentId: E3, learner: person(90, 'Mira Sovik'), courseId: C1, courseTitle: 'SAR II', certificate: { id: 9, name: 'SAR Pilot II' }, completed: { by: person(81, 'Tess Aldren'), at: '2026-10-01T00:00:00.000Z' } }], canAward }),
            managers: ok({ count: 2 }),
            ...more,
        },
    };
}
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading sign-off' })).toBeNull());
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const rowOf = (name: string) => screen.getAllByTestId('recommended-row').find((r) => r.textContent?.includes(name))!;

beforeEach(() => {
    h.answer = answerOf(false);
    h.fail = false;
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.openAcademy.mockReset();
    h.addToast.mockReset();
    h.perms = new Set(['academy:view', 'academy:manage']);
});

describe('a Learning Manager without the award', () => {
    it('Complete without awarding, and who can issue it; the completion goes NOT AWARDED (award false)', async () => {
        render(<SignOffPage />);
        await settle();
        expect(h.reads).toEqual(['academy_signoff']);
        expect(screen.getByTestId('signoff-head')).toHaveTextContent('2 curricula, 3 certifications');
        expect(screen.getByTestId('signoff-managers')).toHaveTextContent('You are one of 2 people who can decide either.');
        const row = rowOf('Deke Ruhl');
        expect(within(row).getByTestId('issuer-line')).toHaveTextContent('Completes the course without SAR Pilot II. A member with Award Certification issues it.');
        expect(within(row).queryByRole('button', { name: 'Certify and award' })).toBeNull();
        await click(within(row).getByRole('button', { name: 'Complete without awarding' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:certify_and_complete', { enrollmentId: E1, award: false });
        // A course that awards nothing just certifies; no issuer to name.
        expect(within(rowOf('Tarn Quill')).getByRole('button', { name: 'Certify' })).toBeInTheDocument();
        expect(within(rowOf('Tarn Quill')).queryByTestId('issuer-line')).toBeNull();
        // Completed, not awarded is the awarders' list.
        expect(screen.queryByTestId('signoff-not-awarded')).toBeNull();
    });

    it('the bulk completes without awarding too', async () => {
        render(<SignOffPage />);
        await settle();
        await click(within(rowOf('Deke Ruhl')).getByRole('checkbox', { name: 'Select Deke Ruhl' }));
        await click(screen.getByRole('button', { name: 'Complete the 1 selected without awarding' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:certify_enrollments_bulk', { enrollmentIds: [E1], award: false });
    });
});

describe('an awarder', () => {
    beforeEach(() => {
        h.perms = new Set(['academy:view', 'academy:manage', 'admin:award:certification']);
        h.answer = answerOf(true);
    });

    it('Certify and award sends the award; Award on a completion not awarded', async () => {
        render(<SignOffPage />);
        await settle();
        expect(within(rowOf('Deke Ruhl')).queryByTestId('issuer-line')).toBeNull();
        await click(within(rowOf('Deke Ruhl')).getByRole('button', { name: 'Certify and award' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:certify_and_complete', { enrollmentId: E1, award: true });
        const owed = screen.getByTestId('signoff-not-awarded');
        expect(screen.getByRole('heading', { name: 'Completed, not awarded' }).className).toMatch(/\btext-accent\b/);
        await click(within(owed).getByRole('button', { name: 'Award' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:award_completed', { enrollmentId: E3 });
    });

    it('nobody awards their own certificate (owner, 2026-11-22): their own row completes without it, and their own completion has no Award', async () => {
        const base = answerOf(true) as unknown as { academySignoff: Record<string, { state: string; data: { rows: Array<Record<string, unknown>> } }> };
        base.academySignoff.recommended.data.rows[1].learner = person(55, 'Ilse Hartt');
        base.academySignoff.notAwarded.data.rows.push({ enrollmentId: E2, learner: person(55, 'Me Myself'), courseId: C1, courseTitle: 'SAR II', certificate: { id: 9, name: 'SAR Pilot II' }, completed: null });
        h.answer = base;
        render(<SignOffPage />);
        await settle();
        const own = rowOf('Ilse Hartt');
        expect(within(own).queryByRole('button', { name: 'Certify and award' })).toBeNull();
        expect(within(own).getByTestId('self-award-line')).toHaveTextContent('Someone else awards your own certificate.');
        await click(within(own).getByRole('button', { name: 'Complete without awarding' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:certify_and_complete', { enrollmentId: E2, award: false });
        expect(within(rowOf('Deke Ruhl')).getByRole('button', { name: 'Certify and award' })).toBeInTheDocument();
        const owed = screen.getByTestId('signoff-not-awarded');
        const rows = within(owed).getAllByTestId('not-awarded-row');
        const mine = rows.find((r) => r.textContent?.includes('Me Myself')) as HTMLElement;
        const theirs = rows.find((r) => r.textContent?.includes('Mira Sovik')) as HTMLElement;
        expect(within(mine).queryByRole('button', { name: 'Award' })).toBeNull();
        expect(within(theirs).getByRole('button', { name: 'Award' })).toBeInTheDocument();
    });

    it('Certify the N selected: each row the server refused is shown in its words, the rest go', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'academy:certify_enrollments_bulk'
            ? { results: [{ enrollmentId: E1, outcome: 'awarded' }, { enrollmentId: E2, refused: 'ABSENT_NOT_READY', words: 'This learner was marked absent from this run.' }], completed: 1, refused: 1 }
            : {}));
        render(<SignOffPage />);
        await settle();
        expect(screen.queryByTestId('bulk-certify')).toBeNull();
        await click(within(rowOf('Deke Ruhl')).getByRole('checkbox', { name: 'Select Deke Ruhl' }));
        await click(within(rowOf('Ilse Hartt')).getByRole('checkbox', { name: 'Select Ilse Hartt' }));
        await click(screen.getByRole('button', { name: 'Certify the 2 selected' }));
        expect(h.rpc).toHaveBeenCalledWith('academy:certify_enrollments_bulk', { enrollmentIds: [E1, E2], award: true });
        const refusals = await screen.findByTestId('bulk-refusals');
        expect(refusals).toHaveTextContent('1 not certified');
        expect(within(refusals).getAllByTestId('bulk-refusal').map((r) => r.textContent)).toEqual(['Ilse Hartt: This learner was marked absent from this run.']);
        expect(h.addToast).toHaveBeenCalledWith('1 certified · 1 refused', null, '', { variant: 'warning' });
    });
});

describe('let into the catalogue', () => {
    it('a failing check named and no Publish; a passing course publishes; Return needs its note', async () => {
        render(<SignOffPage />);
        await settle();
        const rows = screen.getAllByTestId('curriculum-row');
        expect(within(rows[1]).getByTestId('curriculum-checks')).toHaveTextContent('Cutting');
        expect(within(rows[1]).queryByTestId('curriculum-publish')).toBeNull();
        expect(within(rows[0]).getByTestId('curriculum-checks')).toHaveTextContent('Every check passes.');
        await click(within(rows[0]).getByTestId('curriculum-publish'));
        expect(h.rpc).toHaveBeenCalledWith('academy:approve_course', { courseId: C1 });
        await click(within(rows[1]).getByTestId('curriculum-return'));
        fireEvent.change(screen.getByTestId('return-note'), { target: { value: ' Teach the cutting lesson a competency. ' } });
        await click(screen.getByTestId('return-confirm'));
        expect(h.rpc).toHaveBeenCalledWith('academy:reject_course', { courseId: C2, note: 'Teach the cutting lesson a competency.' });
        await click(within(rows[1]).getByRole('link', { name: 'Read it' }));
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: C2, phase: 'build' } });
    });
});

describe('honest bands', () => {
    it('a band not read is Unavailable in words, never "nobody"; the head claims only what was read', async () => {
        h.answer = answerOf(false, { recommended: { state: 'unavailable' }, managers: { state: 'unavailable' } });
        render(<SignOffPage />);
        await settle();
        expect(within(screen.getByTestId('signoff-recommended')).getByRole('status')).toHaveTextContent("Couldn't read the recommendations.");
        expect(screen.queryByText('Nobody is waiting to be certified.')).toBeNull();
        expect(screen.getByTestId('signoff-head')).toHaveTextContent(/^2 curricula$/);
        expect(screen.queryByTestId('signoff-managers')).toBeNull();
    });

    // Sweep: a band cut at its cap counts only what it drew, so its card says "at least", never a total.
    it('a band cut at its cap says "at least" in its card; a whole band says its count alone', async () => {
        const cut = { ...meta(2), saturated: true };
        const base = answerOf(false).academySignoff;
        h.answer = answerOf(false, {
            curricula: ok({ ...(base.curricula as { data: Record<string, unknown> }).data, meta: cut }),
            recommended: ok({ ...(base.recommended as { data: Record<string, unknown> }).data, meta: { ...meta(3), saturated: true } }),
        });
        const { unmount } = render(<SignOffPage />);
        await settle();
        expect(screen.getByTestId('signoff-curricula')).toHaveTextContent('at least 2');
        expect(screen.getByTestId('signoff-recommended')).toHaveTextContent('at least 3');
        unmount();
        h.answer = answerOf(false);
        render(<SignOffPage />);
        await settle();
        expect(screen.getByTestId('signoff-curricula')).not.toHaveTextContent('at least');
        expect(screen.getByTestId('signoff-recommended')).not.toHaveTextContent('at least');
    });

    it('read and empty: none in words; a failed read is Unavailable with Try again', async () => {
        h.answer = answerOf(false, { curricula: ok({ rows: [], meta: meta(0) }), recommended: ok({ rows: [], meta: meta(0) }) });
        const { unmount } = render(<SignOffPage />);
        await settle();
        expect(screen.getByText('No course is waiting to be let in.')).toBeInTheDocument();
        expect(screen.getByText('Nobody is waiting to be certified.')).toBeInTheDocument();
        unmount();
        h.fail = true;
        render(<SignOffPage />);
        await waitFor(() => expect(screen.getByTestId('signoff-unavailable')).toBeInTheDocument());
        expect(screen.queryByText('Nobody is waiting to be certified.')).toBeNull();
    });
});
