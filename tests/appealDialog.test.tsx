import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';

// =============================================================================
// Appeal on the judgment record (24t lower): the verb for whoever the read says may (`may.appeal`), inside the 14-day
// window by the clock, hidden after (never greyed); a kit dialog through gov:appeal_judgment; NO_BENCH and the other
// refusals in the writer's words with the dialog left open; the appeal's case then opens.
// =============================================================================

const JUDGMENT = '7b8c9d0e-1f2a-4b3c-8d4e-5f6071829304';
const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const APPEAL_CASE = '9d0e1f2a-3b4c-4d5e-8f60-718293a4b5c6';
const DAY = 86_400_000;
const h = vi.hoisted(() => ({
    now: Date.parse('2026-09-20T10:00:00Z'),
    answer: (_q: string): unknown => null,
    rpc: vi.fn(async (_a: string, _p: unknown): Promise<unknown> => ({ data: null })),
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { date: (iso?: string | null) => (iso ? iso.slice(0, 10) : ''), time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 40, name: 'T. Vance' }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(h.now) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: vi.fn(async (q: string) => h.answer(q)), rpc: h.rpc },
}));

import { JudgmentRecordPage } from '../components/views/government/justice/JusticeRecords';

const DUE = '2026-09-29T10:00:00Z';
const record = (over: { judgment?: Record<string, unknown>; appeal?: Record<string, unknown>; may?: Record<string, unknown> } = {}) => ({
    judgment: {
        id: JUDGMENT, caseId: CASE, ref: '2026-04', kind: 'contested_conduct', mode: 'court', finding: 'proven', appealOutcome: null,
        body: 'Proven.', enteredAt: '2026-09-15T10:00:00Z', appealDueAt: DUE, accused: { id: 40, name: 'T. Vance', avatarUrl: null }, otherParty: null,
        ...over.judgment,
    },
    signatures: [],
    actions: [],
    appeal: { lodged: null, replaced: false, replacedBy: null, appealOf: null, ...over.appeal },
    may: { appeal: true, ...over.may },
});
const onOpenCase = vi.fn();
const mount = () => render(<JudgmentRecordPage id={JUDGMENT} icon="fa-landmark" crumbs={[{ label: 'Government' }]} bodyClassName="" onOpenCase={onOpenCase} onOpenJudgment={vi.fn()} />);
const lodge = async (grounds: string) => {
    fireEvent.click(await screen.findByTestId('judgment-appeal-verb'));
    const dialog = screen.getByTestId('appeal-dialog');
    expect(within(dialog).getByTestId('appeal-submit')).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId('appeal-grounds'), { target: { value: grounds } });
    fireEvent.click(within(dialog).getByTestId('appeal-submit'));
    return dialog;
};

beforeEach(() => {
    h.now = Date.parse('2026-09-20T10:00:00Z');
    h.answer = () => record();
    h.rpc.mockReset();
    onOpenCase.mockReset();
});
afterEach(cleanup);

describe('Appeal, inside the window only', () => {
    it('for whoever may: the window in words, then gov:appeal_judgment with the grounds; the appeal case opens', async () => {
        h.rpc.mockResolvedValue({ data: { caseId: APPEAL_CASE, ref: '2026-09', mode: 'court', benchSize: 1 } });
        mount();
        expect(await screen.findByTestId('judgment-appeal-open')).toHaveTextContent('You can appeal until 2026-09-29 · 9 days left.');
        const dialog = await lodge('The second hull withdrew first.');
        expect(within(dialog).getByTestId('appeal-window')).toHaveTextContent('9 days left');
        await waitFor(() => expect(onOpenCase).toHaveBeenCalledWith(APPEAL_CASE));
        expect(h.rpc).toHaveBeenCalledWith('gov:appeal_judgment', { judgmentId: JUDGMENT, grounds: 'The second hull withdrew first.' });
    });

    it('NO_BENCH comes back in its words ("The judgment stands."), the dialog left open; so does a window shut on the server', async () => {
        h.rpc.mockRejectedValueOnce(new Error('Not enough judges without a conflict to hear this case. The judgment stands.'));
        mount();
        const dialog = await lodge('The second hull withdrew first.');
        expect(await within(dialog).findByTestId('appeal-refusal')).toHaveTextContent('Not enough judges without a conflict to hear this case. The judgment stands.');
        expect(screen.getByTestId('appeal-dialog')).toBeInTheDocument();
        h.rpc.mockRejectedValueOnce(new Error('The time to appeal has passed.'));
        fireEvent.click(within(dialog).getByTestId('appeal-submit'));
        await waitFor(() => expect(within(dialog).getByTestId('appeal-refusal')).toHaveTextContent('The time to appeal has passed.'));
        expect(onOpenCase).not.toHaveBeenCalled();
    });

    it('hidden after the window by the clock (even while the read still says may), and hidden for anyone the read does not let', async () => {
        h.now = Date.parse(DUE) + 1;
        mount();
        await screen.findByTestId('judgment-record');
        expect(screen.queryByTestId('judgment-appeal-verb')).toBeNull();
        cleanup();
        h.now = Date.parse(DUE) - 5 * DAY;
        h.answer = () => record({ may: { appeal: false } });
        mount();
        await screen.findByTestId('judgment-record');
        expect(screen.queryByTestId('judgment-appeal-verb')).toBeNull();
    });

    it('never once an appeal is lodged, nor on a replaced judgment', async () => {
        h.answer = () => record({ appeal: { lodged: { caseId: APPEAL_CASE, ref: '2026-09', state: 'hearing' } } });
        mount();
        expect(await screen.findByTestId('judgment-appeal-lodged')).toBeInTheDocument();
        expect(screen.queryByTestId('judgment-appeal-verb')).toBeNull();
        cleanup();
        h.answer = () => record({ appeal: { replaced: true } });
        mount();
        await screen.findByTestId('judgment-replaced');
        expect(screen.queryByTestId('judgment-appeal-verb')).toBeNull();
    });
});
