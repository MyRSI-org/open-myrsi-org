import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// Their upheld finding, inside 14 days of decided_at, while Justice is on, and only on the server's own forecast
// (gov:preview_case, the finding named by its People Ops case). Before the click the member is told that judgments are
// published. The dispute goes through gov:refer_case; a refusal comes back in its words.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload: unknown): Promise<unknown> => ({ data: null })),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: () => '', prefs: {} }),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase } from '../components/views/peopleOps/caseFile/caseFileModel';
import { DisputeSlot } from '../components/views/government/justice/CourtSlots';
import { JUDGMENTS_PUBLISHED_WORDS } from '../lib/justice';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const COURT_CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const ON = { governmentsEnabled: true, isClient: false, government: { justice: { mayRefer: true } } };
const FORECAST = '3 judges can sit; a bench of 3 will be drawn at random.';

function subjectRead(file: Record<string, unknown> = {}) {
    return landPeopleCase({ peopleCase: {
        view: 'subject', responseState: 'answered', entries: [], entriesNext: null,
        caseFile: {
            id: CASE_ID, kind: 'conduct', ladderStage: 'finding', outcome: 'upheld', outcomeShown: 'Upheld: a warning is on your record.',
            complainantUserId: null, complainantWithheld: true, allegation: 'Griefing at the outpost.', createdAt: new Date(NOW - 20 * DAY).toISOString(),
            stageDueAt: null, decidedAt: new Date(NOW - 3 * DAY).toISOString(), ...file,
        },
    } });
}

const onOpened = vi.fn();
function show(file: Record<string, unknown> = {}, gate: Record<string, unknown> = ON) {
    const read = subjectRead(file);
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 20, can: () => false, load: vi.fn(async () => read), act: vi.fn(async () => ({})),
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [], ranks: [], units: [], finances: true, government: true,
        findingActions: (f) => ('view' in f && f.view === 'subject' ? <DisputeSlot finding={f} nowMs={NOW} gate={gate} onOpened={onOpened} /> : null),
    };
    render(<CaseFileView {...props} />);
}
const previews = () => h.rpc.mock.calls.filter(([a]) => a === 'gov:preview_case');
const answerPreview = (answer: unknown) => {
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'gov:preview_case') {
            if (answer instanceof Error) throw answer;
            return { data: answer };
        }
        return { data: { caseId: COURT_CASE, ref: '2026-07', mode: 'tribunal', benchSize: 3 } };
    });
};

beforeEach(() => {
    h.rpc.mockReset();
    onOpened.mockReset();
    answerPreview({ forecast: FORECAST, refusal: null });
});
afterEach(cleanup);

describe('the subject disputes their upheld finding', () => {
    it("inside 14 days, Justice on: the server's forecast, the line before the click, and gov:refer_case naming the finding", async () => {
        show();
        const slot = await screen.findByTestId('case-dispute');
        expect(previews()).toEqual([['gov:preview_case', { basis: 'subject', hrCaseId: CASE_ID }]]);
        expect(slot).toHaveTextContent('11 days left');
        fireEvent.click(within(slot).getByTestId('case-dispute-verb'));
        const dialog = screen.getByTestId('dispute-dialog');
        expect(within(dialog).getByTestId('dispute-published')).toHaveTextContent(JUDGMENTS_PUBLISHED_WORDS);
        expect(within(dialog).getByTestId('dispute-forecast')).toHaveTextContent(FORECAST);
        // The attestation first: the court hears conduct in the game only.
        expect(within(dialog).getByTestId('dispute-submit')).toBeDisabled();
        fireEvent.click(within(dialog).getByTestId('dispute-in-game'));
        fireEvent.click(within(dialog).getByTestId('dispute-submit'));
        await waitFor(() => expect(onOpened).toHaveBeenCalledWith(COURT_CASE));
        expect(h.rpc).toHaveBeenCalledWith('gov:refer_case', { basis: 'subject', hrCaseId: CASE_ID, inGame: true });
    });

    it('day 14 still offers it; day 15 offers nothing and asks the server nothing', async () => {
        show({ decidedAt: new Date(NOW - 14 * DAY).toISOString() });
        expect(await screen.findByTestId('case-dispute-verb')).toBeInTheDocument();
        cleanup();
        h.rpc.mockClear();
        show({ decidedAt: new Date(NOW - 15 * DAY).toISOString() });
        await screen.findByTestId('case-subject-view');
        expect(screen.queryByTestId('case-dispute')).toBeNull();
        expect(previews()).toHaveLength(0);
    });

    it('Justice off (the mode, or Government) or a Client: no Dispute, nothing asked', async () => {
        for (const gate of [
            { ...ON, government: { justice: { mayRefer: false } } },
            { ...ON, governmentsEnabled: false },
            { ...ON, isClient: true },
        ]) {
            show({}, gate);
            await screen.findByTestId('case-subject-view');
            expect(screen.queryByTestId('case-dispute')).toBeNull();
            cleanup();
        }
        expect(previews()).toHaveLength(0);
        // The server says Off (the bundle not read yet): hidden.
        answerPreview(new Error("Justice is off. New cases can't be raised."));
        show({}, { ...ON, government: {} });
        await waitFor(() => expect(previews()).toHaveLength(1));
        expect(screen.queryByTestId('case-dispute')).toBeNull();
    });

    it('only an upheld finding: not upheld, or still open, offers nothing', async () => {
        show({ outcome: 'not_upheld' });
        await screen.findByTestId('case-subject-view');
        expect(screen.queryByTestId('case-dispute')).toBeNull();
        cleanup();
        show({ outcome: null, decidedAt: null });
        await screen.findByTestId('case-subject-view');
        expect(screen.queryByTestId('case-dispute')).toBeNull();
        expect(previews()).toHaveLength(0);
    });

    it("a bench that cannot sit is said in the preview's words, with no verb; a refusal on the click in the writer's, the dialog left open", async () => {
        answerPreview({ forecast: null, refusal: { code: 'NO_BENCH', words: "Not enough judges without a conflict to hear this case. It can't be heard." } });
        show();
        expect(await screen.findByTestId('case-dispute-refusal')).toHaveTextContent("Not enough judges without a conflict to hear this case. It can't be heard.");
        expect(screen.queryByTestId('case-dispute-verb')).toBeNull();
        cleanup();
        answerPreview({ forecast: FORECAST, refusal: null });
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:preview_case') return { data: { forecast: FORECAST, refusal: null } };
            throw new Error('This finding has already been disputed.');
        });
        show();
        fireEvent.click(await screen.findByTestId('case-dispute-verb'));
        fireEvent.click(screen.getByTestId('dispute-in-game'));
        fireEvent.click(screen.getByTestId('dispute-submit'));
        expect(await screen.findByTestId('dispute-refusal')).toHaveTextContent('This finding has already been disputed.');
        expect(screen.getByTestId('dispute-dialog')).toBeInTheDocument();
        expect(onOpened).not.toHaveBeenCalled();
    });
});
