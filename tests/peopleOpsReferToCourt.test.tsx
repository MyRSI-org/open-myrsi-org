import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// Shown only where the server would allow it. The rail asks for the forecast (gov:preview_case, basis hr) only for a
// caseworker who may write an open conduct case at a stage the court takes it from, while Justice may be on, and offers
// the verb ONLY on that forecast; a thrown refusal hides it. The referral goes through gov:refer_case, refusals in its
// words.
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
import { ReferToCourtSlot } from '../components/views/government/justice/CourtSlots';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const COURT_CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const ON = { governmentsEnabled: true, isClient: false, government: { justice: { mayRefer: true } } };
const FORECAST = '4 judges can sit; a bench of 3 will be drawn at random.';
const CASEWORK = ['hr:recruiter'];

function fullRead(file: Record<string, unknown> = {}, canWrite = true) {
    return landPeopleCase({ peopleCase: {
        view: 'full', canWrite,
        caseFile: {
            id: CASE_ID, kind: 'conduct', sensitivity: 'routine', subjectName: 'Ilya Brandt', subjectHandle: null, subjectUserId: 20,
            applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: 'statement_taken',
            courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
            allegation: 'Pressured a probationary member to fly an unsafe salvage run.', createdAt: new Date(NOW - 86_400_000).toISOString(), stageDueAt: null,
            ...file,
        },
        entries: [], entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null,
    } });
}

const onOpened = vi.fn();
function show({ file = {}, canWrite = true, held = CASEWORK, gate = ON }: { file?: Record<string, unknown>; canWrite?: boolean; held?: string[]; gate?: Record<string, unknown> } = {}) {
    const read = fullRead(file, canWrite);
    const can = (p: string) => held.includes(p);
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can, load: vi.fn(async () => read), act: vi.fn(async () => ({})),
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [], ranks: [], units: [], finances: true, government: true,
        caseRailActions: (f, w) => <ReferToCourtSlot file={f} canWrite={w} can={can} gate={gate} onOpened={onOpened} />,
    };
    render(<CaseFileView {...props} />);
}
const previews = () => h.rpc.mock.calls.filter(([a]) => a === 'gov:preview_case');
const loaded = () => screen.findByText('Pressured a probationary member to fly an unsafe salvage run.');

beforeEach(() => {
    h.rpc.mockReset();
    onOpened.mockReset();
    h.rpc.mockImplementation(async (action: string) => (action === 'gov:preview_case'
        ? { data: { forecast: FORECAST, refusal: null } }
        : { data: { caseId: COURT_CASE, ref: '2026-08', mode: 'tribunal', benchSize: 3 } }));
});
afterEach(cleanup);

describe('Refer to the court, shown only where the server would allow it', () => {
    it("a caseworker on an open conduct case: the server's forecast, then gov:refer_case with what the court hears and the attestation", async () => {
        show();
        const slot = await screen.findByTestId('case-refer-court');
        expect(previews()).toEqual([['gov:preview_case', { basis: 'hr', hrCaseId: CASE_ID }]]);
        expect(within(slot).getByTestId('case-refer-forecast')).toHaveTextContent(FORECAST);
        fireEvent.click(within(slot).getByTestId('case-refer-verb'));
        const dialog = screen.getByTestId('refer-court-dialog');
        expect(within(dialog).getByTestId('refer-court-submit')).toBeDisabled();
        fireEvent.change(within(dialog).getByTestId('refer-court-allegation'), { target: { value: 'Ordered an unsafe run.' } });
        expect(within(dialog).getByTestId('refer-court-submit')).toBeDisabled();
        fireEvent.click(within(dialog).getByTestId('refer-court-in-game'));
        fireEvent.click(within(dialog).getByTestId('refer-court-submit'));
        await waitFor(() => expect(onOpened).toHaveBeenCalledWith(COURT_CASE));
        expect(h.rpc).toHaveBeenCalledWith('gov:refer_case', { basis: 'hr', hrCaseId: CASE_ID, allegation: 'Ordered an unsafe run.', inGame: true });
    });

    it('no casework, no write, not conduct, already with the court, decided, or Justice off: no verb and nothing asked', async () => {
        const cases: Array<Parameters<typeof show>[0]> = [
            { held: [] },
            { canWrite: false },
            { file: { kind: 'transfer' } },
            { file: { ladderStage: 'with_court' } },
            { file: { ladderStage: 'submitted' } },
            { file: { outcome: 'upheld', ladderStage: 'finding' } },
            { gate: { ...ON, government: { justice: { mayRefer: false } } } },
            { gate: { ...ON, governmentsEnabled: false } },
        ];
        for (const c of cases) {
            show(c);
            await loaded();
            expect(screen.queryByTestId('case-refer-court')).toBeNull();
            cleanup();
        }
        expect(previews()).toHaveLength(0);
    });

    it('the server refusing by throwing (a recused officer, say) hides it; a bench that cannot sit is said in its words with no verb', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('Only People Ops, an office-holder or a party can refer this case.'); });
        show();
        await waitFor(() => expect(previews()).toHaveLength(1));
        expect(screen.queryByTestId('case-refer-court')).toBeNull();
        cleanup();
        h.rpc.mockImplementation(async () => ({ data: { forecast: null, refusal: { code: 'NO_BENCH', words: 'Not enough judges without a conflict to hear this case. It stays with People Ops.' } } }));
        show();
        expect(await screen.findByTestId('case-refer-refusal')).toHaveTextContent('It stays with People Ops.');
        expect(screen.queryByTestId('case-refer-verb')).toBeNull();
    });

    it("a refusal on the click comes back in the writer's words, the dialog left open", async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:preview_case') return { data: { forecast: FORECAST, refusal: null } };
            throw new Error('This member already has a case being heard.');
        });
        show();
        fireEvent.click(await screen.findByTestId('case-refer-verb'));
        fireEvent.change(screen.getByTestId('refer-court-allegation'), { target: { value: 'Ordered an unsafe run.' } });
        fireEvent.click(screen.getByTestId('refer-court-in-game'));
        fireEvent.click(screen.getByTestId('refer-court-submit'));
        expect(await screen.findByTestId('refer-court-refusal')).toHaveTextContent('This member already has a case being heard.');
        expect(screen.getByTestId('refer-court-dialog')).toBeInTheDocument();
        expect(onOpened).not.toHaveBeenCalled();
    });
});
