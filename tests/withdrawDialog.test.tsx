import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';

// =============================================================================
// Your verdicts reset, because they were about a cohort you left). Nothing is sent until Withdraw; Stay on it sends
// nothing; Withdraw sends this enrolment's id and nothing else (the server forces who is asking).
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => iso, { date: (iso: string) => iso, time: (iso: string) => iso, prefs: {} }),
    auth: { currentUser: { id: 55 } },
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    addToast: vi.fn(),
    openAcademy: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async () => ({
            academyEnrolment: {
                id: 'e-1', status: 'in_progress', source: 'self', enrolledAt: '2026-09-12T09:02:00.000Z',
                learner: { id: 55, name: 'Mira Sovik', avatarUrl: null },
                course: { id: 'c-1', title: 'Medic I', delivery: 'self_paced', certificate: null },
                run: { id: 'r-1', title: 'Self-paced', status: 'scheduled', isImplicit: true, startsAt: null, endsAt: null },
                answer: null, attendance: null, presentMinutes: null, lessons: [], competencies: [],
                recommended: null, completed: null, awarded: null, notAwarded: null,
                mine: { notes: [], told: [], toldMeta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null } },
            },
        }),
    },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => h.auth, useFormatDate: () => h.fmt }));

import WithdrawDialog from '../components/views/academy/player/WithdrawDialog';
import EnrolmentPlayer from '../components/views/academy/player/EnrolmentPlayer';
import { WITHDRAW_WORDS } from '../components/views/academy/player/playerModel';

const D123 = 'Rejoining this run, or a self-paced course, keeps your ticks and your record: what you finished and how you were marked.';

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.addToast.mockReset();
});

describe('the withdraw dialog', () => {
    it('says \'s words before the click, under the course\'s name', () => {
        render(<WithdrawDialog open courseTitle="Search and Rescue II" busy={false} onCancel={() => undefined} onConfirm={() => undefined} />);
        expect(WITHDRAW_WORDS).toBe(D123);
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveTextContent('Withdraw from Search and Rescue II?');
        expect(within(dialog).getByTestId('withdraw-words')).toHaveTextContent(D123);
    });

    it('Stay on it closes and sends nothing; Withdraw is the only send', async () => {
        const cancel = vi.fn();
        const confirm = vi.fn();
        render(<WithdrawDialog open courseTitle="Medic I" busy={false} onCancel={cancel} onConfirm={confirm} />);
        await act(async () => { screen.getByRole('button', { name: 'Stay on it' }).click(); });
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(confirm).not.toHaveBeenCalled();
        await act(async () => { screen.getByTestId('withdraw-confirm').click(); });
        expect(confirm).toHaveBeenCalledTimes(1);
    });
});

describe('from the player: If you leave', () => {
    it('Withdraw opens the dialog with the words, and only its confirm sends this enrolment\'s id', async () => {
        render(<EnrolmentPlayer id="e-1" />);
        const leave = await screen.findByTestId('leave-card');
        expect(leave).toHaveTextContent(D123);
        await act(async () => { within(leave).getByRole('button', { name: 'Withdraw' }).click(); });
        expect(h.rpc).not.toHaveBeenCalled();
        expect(within(screen.getByRole('dialog')).getByTestId('withdraw-words')).toHaveTextContent(D123);
        await act(async () => { screen.getByTestId('withdraw-confirm').click(); });
        expect(h.rpc).toHaveBeenCalledWith('academy:withdraw_enrollment', { enrollmentId: 'e-1' });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("You've withdrawn.", null, '', { variant: 'success' }));
    });
});
