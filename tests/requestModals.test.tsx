import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, type HydratedServiceRequest } from '../types';
import { allowedTransitions, ACTIVE_REQUEST_STATUSES, TERMINAL_REQUEST_STATUSES, STAND_DOWN_REASON_MAX } from '../lib/requestStates';

// =============================================================================
// The request modals on the kit Modal
// =============================================================================
// Rendered REAL (tests/setup.ts stubs <dialog>.showModal/close) with the context hooks
// mocked, and every rule proved by driving the form, never by reading the source:
//   - UpdateRequestModal offers ONLY `allowedTransitions(current)` — the same table the
//     server refuses against — and never submits a move outside it, even when the row
//     advanced under the dispatcher while the modal sat open;
//   - a stand-down (Cancelled / Refused / Aborted) demands a reason of 1–500 characters
//     before anything is sent, and the reason travels as the FIFTH argument;
//   - a completion (Success / Failed / GameError) goes through `completeRequest` with the
//     conduct value — the pre-v16 modal collected it and `request:update_status` dropped it;
//   - CompleteRequestModal's outcomes are the three completions plus the one stand-down
//     (Aborted, reason required) — ALL FOUR through `completeRequest` (`request:complete`,
//     the responders' own permission): routing the abort through `updateRequestStatus`
//     (`request:update`, a Dispatcher default) 403'd the Member lead who most needs to
//     turn around;
//   - RateRequestModal: "Not now" only closes; "Don't ask again" writes the
//     server flag through `dismissRatingAsk`; no rating is sent without stars.

const S = ServiceRequestStatus;

const h = vi.hoisted(() => ({
    currentUser: { id: 7, name: 'Dispatcher Seven', role: 'Dispatcher', reputation: 50 } as Record<string, unknown>,
    updateRequestStatus: vi.fn(),
    completeRequest: vi.fn(),
    rateRequest: vi.fn(),
    dismissRatingAsk: vi.fn(),
    triageRequest: vi.fn(),
    adminAcceptAndAssignRequest: vi.fn(),
    refuseRequest: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    intelOpen: [] as boolean[],
    intelHandle: [] as string[],
    intelOnClose: null as null | (() => void),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => true }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        updateRequestStatus: h.updateRequestStatus,
        completeRequest: h.completeRequest,
        rateRequest: h.rateRequest,
        dismissRatingAsk: h.dismissRatingAsk,
        triageRequest: h.triageRequest,
        adminAcceptAndAssignRequest: h.adminAcceptAndAssignRequest,
        refuseRequest: h.refuseRequest,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org' } }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], shiftFor: () => null }),
}));
// The intel report form is a second decision that opens after the debrief closes: Intelligence's own File a report (the
// v15 CreateIntelReportModal is gone). A stub that records its `open` and the handle it is handed is enough to prove the
// chain; tests/debriefFilesReport.test.tsx drives the real form to `intel:file_report`.
vi.mock('../components/views/intel/file/FileReportModal', () => ({
    default: ({ open, onClose, handle }: { open: boolean; onClose: () => void; handle?: string }) => {
        h.intelOpen.push(open);
        h.intelHandle.push(handle ?? '');
        h.intelOnClose = onClose;
        return open ? <div data-testid="intel-report-modal" /> : null;
    },
}));
// The offer sits where Intelligence's header offers File report: the module on for this viewer (lib/moduleNav.ts intelOpen).
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } }, governmentsEnabled: false }),
}));

const UpdateRequestModal = (await import('../components/modals/UpdateRequestModal')).default;
const CompleteRequestModal = (await import('../components/modals/CompleteRequestModal')).default;
const RateRequestModal = (await import('../components/modals/RateRequestModal')).default;
const TriageRequestModal = (await import('../components/modals/TriageRequestModal')).default;

const request = (status: ServiceRequestStatus, over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest => ({
    id: 'SR-A1B2C3',
    clientId: 9,
    serviceType: 'Medical',
    location: 'Port Olisar',
    description: 'Ship down, two aboard',
    status,
    urgency: 'Medium',
    threatLevel: 'None',
    createdAt: '2026-09-20T10:00:00.000Z',
    updatedAt: '2026-09-20T10:00:00.000Z',
    rated: false,
    assignedMembers: [],
    assignedMemberIds: [],
    statusHistory: [],
    ...over,
} as unknown as HydratedServiceRequest);

// Fold 3: "Client conduct" is offered only on a Client's request — the server sends the client's
// score only for a filer on the Client role. The conduct cases run on a Client's request.
const CLIENT_FILED: Partial<HydratedServiceRequest> = { client: { id: 9, reputation: 58 } as unknown as HydratedServiceRequest['client'] };
// A member who filed: the server sends their identity and no score.
const MEMBER_FILED: Partial<HydratedServiceRequest> = { client: { id: 9, name: 'Teammate' } as unknown as HydratedServiceRequest['client'] };
// An ad-hoc request: a walk-in handle, no registered client at all.
const AD_HOC: Partial<HydratedServiceRequest> = { clientId: undefined, client: undefined, unregisteredClientRsiHandle: 'WalkIn_Wally' } as Partial<HydratedServiceRequest>;

const onClose = vi.fn();

const formOf = (): HTMLFormElement => {
    const form = document.querySelector('dialog form');
    if (!(form instanceof HTMLFormElement)) throw new Error('the modal did not render a <form>');
    return form;
};
const optionValues = (select: HTMLElement): string[] =>
    Array.from((select as HTMLSelectElement).options).map(o => o.value).filter(v => v !== '');

beforeEach(() => {
    h.currentUser = { id: 7, name: 'Dispatcher Seven', role: 'Dispatcher', reputation: 50 };
    h.updateRequestStatus.mockReset().mockResolvedValue(undefined);
    h.completeRequest.mockReset().mockResolvedValue(undefined);
    h.rateRequest.mockReset().mockResolvedValue(undefined);
    h.dismissRatingAsk.mockReset().mockResolvedValue(undefined);
    h.triageRequest.mockReset().mockResolvedValue(undefined);
    h.adminAcceptAndAssignRequest.mockReset().mockResolvedValue(undefined);
    h.refuseRequest.mockReset().mockResolvedValue(undefined);
    h.addToast.mockReset();
    h.intelOpen = [];
    h.intelHandle = [];
    h.intelOnClose = null;
    onClose.mockReset();
});
afterEach(cleanup);

// -----------------------------------------------------------------------------
// UpdateRequestModal
// -----------------------------------------------------------------------------

describe('UpdateRequestModal — the menu is allowedTransitions(current) and nothing else', () => {
    const moveSelect = () => screen.getByRole('combobox', { name: 'New status' });

    it.each(ACTIVE_REQUEST_STATUSES.map(s => [s] as const))('from %s the options are exactly the legal moves, in the table\'s order', (status) => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(status)} />);
        expect(optionValues(moveSelect())).toEqual([...allowedTransitions(status)]);
        // The current status is never offered as a "move".
        expect(optionValues(moveSelect())).not.toContain(status);
    });

    it.each(TERMINAL_REQUEST_STATUSES.map(s => [s] as const))('from %s (closed) there is no menu and no submit', (status) => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(status)} />);
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(screen.queryByRole('button', { name: /update status|stand down|complete/i })).toBeNull();
        expect(screen.getByText('This request is closed.')).toBeInTheDocument();
        expect(document.querySelector('dialog form')).toBeNull();
    });

    it('nothing chosen ⇒ nothing sent, even through the form itself', () => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.Submitted)} />);
        expect(screen.getByRole('button', { name: 'Update status' })).toBeDisabled();
        fireEvent.submit(formOf());
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        expect(h.completeRequest).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('a plain move sends (id, status, notes) with no report and no reason', async () => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.Submitted)} />);
        fireEvent.change(moveSelect(), { target: { value: S.Triaged } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: '  Moved to the board  ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
        await waitFor(() => expect(h.updateRequestStatus).toHaveBeenCalledTimes(1));
        expect(h.updateRequestStatus).toHaveBeenCalledWith('SR-A1B2C3', S.Triaged, 'Moved to the board');
        expect(h.completeRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('never submits a move the ladder forbids: the row advanced under the dispatcher while the modal sat open', () => {
        const { rerender } = render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.Submitted)} />);
        fireEvent.change(moveSelect(), { target: { value: S.Triaged } });
        expect(screen.getByRole('button', { name: 'Update status' })).toBeEnabled();

        // Realtime hands the same row back as Accepted: Triaged is no longer a legal move.
        rerender(<UpdateRequestModal isOpen onClose={onClose} request={request(S.Accepted)} />);
        expect(optionValues(moveSelect())).toEqual([...allowedTransitions(S.Accepted)]);
        expect(screen.getByRole('button', { name: 'Update status' })).toBeDisabled();
        fireEvent.submit(formOf());
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        expect(h.completeRequest).not.toHaveBeenCalled();
    });
});

describe('UpdateRequestModal — a stand-down demands a reason and carries it', () => {
    const moveSelect = () => screen.getByRole('combobox', { name: 'New status' });
    const reasonBox = () => screen.getByRole('textbox', { name: 'Reason' });

    it('choosing Cancelled reveals a required Reason; the move is refused until one is typed', () => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.Triaged)} />);
        expect(screen.queryByRole('textbox', { name: 'Reason' })).toBeNull();

        fireEvent.change(moveSelect(), { target: { value: S.Cancelled } });
        expect(reasonBox()).toBeRequired();
        const standDown = screen.getByRole('button', { name: 'Stand down' });
        expect(standDown).toBeDisabled();
        fireEvent.submit(formOf());
        expect(h.updateRequestStatus).not.toHaveBeenCalled();

        // Whitespace is not a reason.
        fireEvent.change(reasonBox(), { target: { value: '   ' } });
        expect(standDown).toBeDisabled();
        fireEvent.submit(formOf());
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
    });

    it('the reason is bounded at 500 characters', () => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.Accepted)} />);
        fireEvent.change(moveSelect(), { target: { value: S.Aborted } });
        fireEvent.change(reasonBox(), { target: { value: 'x'.repeat(STAND_DOWN_REASON_MAX + 1) } });
        expect(screen.getByRole('button', { name: 'Stand down' })).toBeDisabled();
        expect(screen.getByRole('alert')).toHaveTextContent(/up to 500 characters/);
        fireEvent.submit(formOf());
        expect(h.updateRequestStatus).not.toHaveBeenCalled();

        fireEvent.change(reasonBox(), { target: { value: 'x'.repeat(STAND_DOWN_REASON_MAX) } });
        expect(screen.getByRole('button', { name: 'Stand down' })).toBeEnabled();
    });

    it.each([
        [S.Submitted, S.Refused],
        [S.Triaged, S.Cancelled],
        [S.Accepted, S.Aborted],
        [S.InProgress, S.Aborted],
    ])('from %s to %s the reason travels as the fifth argument, trimmed; the report slot stays empty', async (from, to) => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(from)} />);
        fireEvent.change(moveSelect(), { target: { value: to } });
        fireEvent.change(reasonBox(), { target: { value: '  Crew recalled to base  ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Stand down' }));
        await waitFor(() => expect(h.updateRequestStatus).toHaveBeenCalledTimes(1));
        expect(h.updateRequestStatus).toHaveBeenCalledWith('SR-A1B2C3', to, undefined, undefined, 'Crew recalled to base');
        expect(h.completeRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });
});

describe('UpdateRequestModal — a completion goes through completeRequest with the conduct value', () => {
    const moveSelect = () => screen.getByRole('combobox', { name: 'New status' });

    it('choosing Success reveals the outcome fields; nothing about them shows for a plain move', () => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.InProgress, CLIENT_FILED)} />);
        expect(screen.queryByRole('radiogroup', { name: 'Client conduct' })).toBeNull();
        expect(screen.queryByRole('spinbutton', { name: 'UEC earned' })).toBeNull();

        fireEvent.change(moveSelect(), { target: { value: S.Success } });
        expect(screen.getByRole('radiogroup', { name: 'Client conduct' })).toBeInTheDocument();
        expect(screen.getByRole('spinbutton', { name: 'UEC earned' })).toBeInTheDocument();
        // Not a Rescue: no medigel line.
        expect(screen.queryByRole('spinbutton', { name: /medigel/i })).toBeNull();
        expect(screen.getByRole('button', { name: 'Complete' })).toBeEnabled();
    });

    it.each([
        [S.Success, 'Negative', -1],
        [S.Failed, 'Positive', 1],
        [S.GameError, 'Neutral', 0],
    ])('%s with conduct %s reaches completeRequest as clientReputationChange %i — never updateRequestStatus', async (outcome, conduct, delta) => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.InProgress, CLIENT_FILED)} />);
        fireEvent.change(moveSelect(), { target: { value: outcome } });
        fireEvent.change(screen.getByRole('spinbutton', { name: 'UEC earned' }), { target: { value: '500' } });
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Client conduct' })).getByRole('radio', { name: conduct }));
        fireEvent.change(screen.getByRole('textbox', { name: 'After-action notes' }), { target: { value: 'Patient stabilised' } });
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));

        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', {
            outcome,
            notes: 'Patient stabilised',
            uecEarned: 500,
            medigelConsumed: undefined,
            clientReputationChange: delta,
        }, 7);
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('a Rescue carries medigel; the conduct default is neutral (0)', async () => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.InProgress, { serviceType: 'Rescue', ...CLIENT_FILED })} />);
        fireEvent.change(moveSelect(), { target: { value: S.Success } });
        expect(screen.getByRole('radiogroup', { name: 'Client conduct' })).toBeInTheDocument();
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Medigel (L)' }), { target: { value: '2.5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', expect.objectContaining({ outcome: S.Success, medigelConsumed: 2.5, clientReputationChange: 0 }), 7);
    });

    // Fold 3: a member who filed, or an ad-hoc walk-in, has no score on the wire, and the server
    // ignores the nudge for them. The control that does nothing is gone; 0 still travels.
    it.each([
        ['a member who filed (no score)', MEMBER_FILED],
        ['an ad-hoc request (no registered client)', AD_HOC],
    ])('%s: no "Client conduct" on a completion, and clientReputationChange 0 is sent', async (_label, over) => {
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.InProgress, over)} />);
        fireEvent.change(moveSelect(), { target: { value: S.Success } });
        expect(screen.getByRole('spinbutton', { name: 'UEC earned' }), 'vacuity: the completion fields rendered').toBeInTheDocument();
        expect(screen.queryByRole('radiogroup', { name: 'Client conduct' })).toBeNull();
        expect(screen.queryByText('Client conduct')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', expect.objectContaining({ outcome: S.Success, clientReputationChange: 0 }), 7);
    });

    it('a failed send stays open and says so in it (never a toast under its backdrop); nothing is closed on the caller', async () => {
        h.completeRequest.mockRejectedValueOnce(new Error('The server did not answer'));
        render(<UpdateRequestModal isOpen onClose={onClose} request={request(S.InProgress)} />);
        fireEvent.change(moveSelect(), { target: { value: S.Success } });
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        await waitFor(() => expect(within(screen.getByRole('dialog', { name: 'Update status' })).getByRole('alert')).toHaveTextContent('The server did not answer'));
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Complete' })).toBeEnabled();
    });
});

// -----------------------------------------------------------------------------
// CompleteRequestModal
// -----------------------------------------------------------------------------

describe('CompleteRequestModal — three completions and one stand-down', () => {
    const outcomeSelect = () => screen.getByRole('combobox', { name: 'Outcome' });

    it('offers Success / Failed / GameError / Aborted and nothing else', () => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress)} />);
        expect(optionValues(outcomeSelect())).toEqual([S.Success, S.Failed, S.GameError, S.Aborted]);
    });

    it('a completion goes through completeRequest with the payout line and the conduct value', async () => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress, CLIENT_FILED)} />);
        fireEvent.change(outcomeSelect(), { target: { value: S.Failed } });
        fireEvent.change(screen.getByRole('spinbutton', { name: 'UEC earned' }), { target: { value: '1200' } });
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Medigel (L)' }), { target: { value: '0.5' } });
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Client conduct' })).getByRole('radio', { name: 'Negative' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'After-action report' }), { target: { value: 'Client never showed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));

        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', {
            notes: 'Client never showed',
            uecEarned: 1200,
            medigelConsumed: 0.5,
            clientReputationChange: -1,
            outcome: S.Failed,
        }, 7);
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    // Fold 3: no score on the wire (a member who filed, an ad-hoc walk-in) → no conduct control.
    it.each([
        ['a member who filed (no score)', MEMBER_FILED],
        ['an ad-hoc request (no registered client)', AD_HOC],
    ])('%s: no "Client conduct" on a completion, and clientReputationChange 0 is sent', async (_label, over) => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress, over)} />);
        expect(screen.getByRole('spinbutton', { name: 'UEC earned' }), 'vacuity: the completion fields rendered').toBeInTheDocument();
        expect(screen.queryByRole('radiogroup', { name: 'Client conduct' })).toBeNull();
        expect(screen.queryByText('Client conduct')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', expect.objectContaining({ outcome: S.Success, clientReputationChange: 0 }), 7);
    });

    it('a Client\'s request shows "Client conduct" on a completion', () => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress, CLIENT_FILED)} />);
        expect(screen.getByRole('radiogroup', { name: 'Client conduct' })).toBeInTheDocument();
    });

    // A conduct value picked while the control showed never travels once the control is gone: the
    // same row re-read (realtime) without a score — the filer is no longer on the Client role.
    it.each([
        ['CompleteRequestModal', 'complete'],
        ['UpdateRequestModal', 'update'],
    ])('%s: a conduct picked before the score went away sends 0', async (_label, which) => {
        const Modal = which === 'complete' ? CompleteRequestModal : UpdateRequestModal;
        const { rerender } = render(<Modal isOpen onClose={onClose} request={request(S.InProgress, CLIENT_FILED)} />);
        if (which === 'update') fireEvent.change(screen.getByRole('combobox', { name: 'New status' }), { target: { value: S.Success } });
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Client conduct' })).getByRole('radio', { name: 'Negative' }));
        rerender(<Modal isOpen onClose={onClose} request={request(S.InProgress, MEMBER_FILED)} />);
        expect(screen.queryByRole('radiogroup', { name: 'Client conduct' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', expect.objectContaining({ outcome: S.Success, clientReputationChange: 0 }), 7);
    });

    it('Aborted is a stand-down: reason required, and it goes through completeRequest (the responders\' own permission), never updateRequestStatus', async () => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress, CLIENT_FILED)} />);
        fireEvent.change(outcomeSelect(), { target: { value: S.Aborted } });
        const reason = screen.getByRole('textbox', { name: 'Reason' });
        expect(reason).toBeRequired();
        // The payout line is a completion's; a turn-around has none.
        expect(screen.queryByRole('spinbutton', { name: 'UEC earned' })).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Client conduct' })).toBeNull();

        const standDown = screen.getByRole('button', { name: 'Stand down' });
        expect(standDown).toBeDisabled();
        fireEvent.submit(formOf());
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        expect(h.completeRequest).not.toHaveBeenCalled();

        fireEvent.change(reason, { target: { value: 'Hostiles on site, crew pulled out' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'After-action report' }), { target: { value: 'Two Cutlass Blacks' } });
        expect(standDown).toBeEnabled();
        fireEvent.click(standDown);
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        // No payout line, no conduct: a turn-around is an outcome with a reason and nothing else.
        expect(h.completeRequest).toHaveBeenCalledWith('SR-A1B2C3', { outcome: S.Aborted, reason: 'Hostiles on site, crew pulled out', notes: 'Two Cutlass Blacks' }, 7);
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('A tick left behind when its box went (Failed, then Completed) opens no report', async () => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress, AD_HOC)} />);
        fireEvent.change(outcomeSelect(), { target: { value: S.Failed } });
        fireEvent.click(screen.getByRole('checkbox', { name: /intelligence report/i }));
        fireEvent.change(outcomeSelect(), { target: { value: S.Success } });
        expect(screen.queryByRole('checkbox', { name: /intelligence report/i })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('intel-report-modal')).toBeNull();
        expect(h.intelOpen.some(Boolean)).toBe(false);
    });

    it('keeps the intel-report chain: the debrief closes, then the report opens on the client, and closing it closes the caller', async () => {
        render(<CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress, AD_HOC)} />);
        expect(screen.queryByRole('checkbox', { name: /intelligence report/i })).toBeNull();
        fireEvent.change(outcomeSelect(), { target: { value: S.Failed } });
        fireEvent.click(screen.getByRole('checkbox', { name: /intelligence report/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Complete' }));

        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByTestId('intel-report-modal')).toBeInTheDocument());
        expect(h.intelHandle.at(-1)).toBe('WalkIn_Wally');
        // The debrief dialog has closed (never a dialog from a dialog); the caller is not told yet.
        expect((document.querySelector('dialog') as HTMLDialogElement).open).toBe(false);
        expect(onClose).not.toHaveBeenCalled();

        if (!h.intelOnClose) throw new Error('the intel report modal was never handed onClose');
        h.intelOnClose();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });
});

// -----------------------------------------------------------------------------
// RateRequestModal
// -----------------------------------------------------------------------------

describe('RateRequestModal — one ask, two ways out', () => {
    beforeEach(() => {
        h.currentUser = { id: 9, name: 'Client Nine', role: 'Client', reputation: 50 };
    });

    it('"Not now" only closes: nothing is written', () => {
        render(<RateRequestModal isOpen onClose={onClose} request={request(S.Success)} />);
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(h.dismissRatingAsk).not.toHaveBeenCalled();
        expect(h.rateRequest).not.toHaveBeenCalled();
    });

    it('"Don\'t ask again for this job" writes the server flag for THIS request, then closes', async () => {
        render(<RateRequestModal isOpen onClose={onClose} request={request(S.Success)} />);
        fireEvent.click(screen.getByRole('button', { name: "Don't ask again" }));
        await waitFor(() => expect(h.dismissRatingAsk).toHaveBeenCalledTimes(1));
        expect(h.dismissRatingAsk).toHaveBeenCalledWith('SR-A1B2C3');
        expect(h.rateRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('a failed dismissal stays open and says so in it', async () => {
        h.dismissRatingAsk.mockRejectedValueOnce(new Error('No route'));
        render(<RateRequestModal isOpen onClose={onClose} request={request(S.Success)} />);
        fireEvent.click(screen.getByRole('button', { name: "Don't ask again" }));
        await waitFor(() => expect(within(screen.getByRole('dialog', { name: 'Rate request' })).getByRole('alert')).toHaveTextContent('No route'));
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('no stars ⇒ no rating, even through the form; four stars + feedback ⇒ rateRequest(id, 4, feedback)', async () => {
        render(<RateRequestModal isOpen onClose={onClose} request={request(S.Success)} />);
        expect(screen.getByRole('button', { name: 'Submit rating' })).toBeDisabled();
        fireEvent.submit(formOf());
        expect(h.rateRequest).not.toHaveBeenCalled();

        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Rating' })).getByRole('radio', { name: '4 stars' }));
        expect(screen.getByText('Good')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: 'Feedback' }), { target: { value: ' Quick and kind ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Submit rating' }));
        await waitFor(() => expect(h.rateRequest).toHaveBeenCalledTimes(1));
        expect(h.rateRequest).toHaveBeenCalledWith('SR-A1B2C3', 4, 'Quick and kind');
        expect(h.dismissRatingAsk).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('says a rating may be quoted without the name, offers the dismiss, and never calls the reputation "standing"', () => {
        render(<RateRequestModal isOpen onClose={onClose} request={request(S.Success)} />);
        expect(screen.getByRole('button', { name: "Don't ask again" })).toBeInTheDocument();
        expect(document.body.textContent).toContain('may quote it on its public page, without your name.');
        expect(document.body.textContent).not.toMatch(/standing/i);
        expect(document.body.textContent).toContain('Lyra Org');
    });
});

// -----------------------------------------------------------------------------
// TriageRequestModal — the shell moved; the three verbs did not
// -----------------------------------------------------------------------------

describe('TriageRequestModal — the primary follows the assignment, Refuse needs its reason', () => {
    it('with nobody chosen the primary triages to the board with the urgency and notes', async () => {
        render(<TriageRequestModal isOpen onClose={onClose} request={request(S.Submitted)} />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Urgency' }), { target: { value: 'High' } });
        fireEvent.click(screen.getByRole('button', { name: 'Triage' }));
        await waitFor(() => expect(h.triageRequest).toHaveBeenCalledWith('SR-A1B2C3', '', 'High'));
        expect(h.refuseRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('Refuse is a stand-down: refused until the reason is typed, then refuseRequest(id, reason)', async () => {
        render(<TriageRequestModal isOpen onClose={onClose} request={request(S.Submitted)} />);
        const refuse = screen.getByRole('button', { name: 'Refuse' });
        expect(refuse).toBeDisabled();
        fireEvent.change(screen.getByRole('textbox', { name: /^Notes/ }), { target: { value: 'Outside our operating area' } });
        expect(refuse).toBeEnabled();
        fireEvent.click(refuse);
        await waitFor(() => expect(h.refuseRequest).toHaveBeenCalledWith('SR-A1B2C3', 'Outside our operating area'));
        expect(h.triageRequest).not.toHaveBeenCalled();
    });
});

// The discard question is the kit's (useDiscardQuestion), never the browser's own box.
describe('closing with something typed asks the kit question', () => {
    const CASES: ReadonlyArray<[string, () => React.ReactElement]> = [
        ['UpdateRequestModal', () => <UpdateRequestModal isOpen onClose={onClose} request={request(S.InProgress)} />],
        ['CompleteRequestModal', () => <CompleteRequestModal isOpen onClose={onClose} request={request(S.InProgress)} />],
        ['RateRequestModal', () => <RateRequestModal isOpen onClose={onClose} request={request(S.Success, CLIENT_FILED)} />],
        ['TriageRequestModal', () => <TriageRequestModal isOpen onClose={onClose} request={request(S.Submitted)} />],
    ];
    it.each(CASES)('%s: untouched, Esc closes at once; typed, Esc asks and Keep holds the words; Discard closes', async (_name, draw) => {
        const browser = vi.spyOn(window, 'confirm');
        try {
            h.confirm.mockReset();
            const first = render(draw());
            await act(async () => { fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); });
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(h.confirm).not.toHaveBeenCalled();
            first.unmount();
            onClose.mockReset();

            h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
            render(draw());
            const dialog = screen.getByRole('dialog');
            const area = dialog.querySelector('textarea');
            if (!area) throw new Error('no text area');
            fireEvent.change(area, { target: { value: 'Typed note' } });
            await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
            expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard changes?', confirmText: 'Discard' }));
            expect(onClose).not.toHaveBeenCalled();
            expect(area).toHaveValue('Typed note');
            await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(browser).not.toHaveBeenCalled();
        } finally {
            browser.mockRestore();
        }
    });
});
