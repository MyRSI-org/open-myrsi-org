import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// The dialogs that still raised an error toast for a failure inside them say it inside them now. Each is driven to its
// act with the server (or the context call) refusing: it stays open, its alert line carries the server's words, no
// failure toast is raised (it would sit under the backdrop, inert, until the dialog closed), and the next try clears the
// words while it goes. A refusal whose words are the wire's (a proxy's page) says the dialog's own words.
// =============================================================================

const REFUSED = 'Refused by the server for this test.';

const h = vi.hoisted(() => {
    const held: { gate: Promise<void> | null } = { gate: null };
    const refuse = async (..._args: unknown[]): Promise<never> => { if (held.gate) await held.gate; throw new Error('Refused by the server for this test.'); };
    return {
        held,
        refuse,
        rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => undefined),
        addToast: vi.fn(),
        fmt: Object.assign((d: unknown) => String(d), { date: (d: unknown) => String(d), prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
        confirm: vi.fn(async (_o?: unknown) => true),
        triageRequest: vi.fn(refuse),
        adminAcceptAndAssignRequest: vi.fn(refuse),
        refuseRequest: vi.fn(refuse),
        rateRequest: vi.fn(refuse),
        dismissRatingAsk: vi.fn(refuse),
        completeRequest: vi.fn(refuse),
        updateRequestStatus: vi.fn(refuse),
    };
});

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => []), getStateSubset: vi.fn(async () => null) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        triageRequest: h.triageRequest, adminAcceptAndAssignRequest: h.adminAcceptAndAssignRequest, refuseRequest: h.refuseRequest,
        rateRequest: h.rateRequest, dismissRatingAsk: h.dismissRatingAsk, completeRequest: h.completeRequest, updateRequestStatus: h.updateRequestStatus,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [], shiftFor: () => null, dutyMode: 'availability' }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: { features: {} } }) }));
vi.mock('../contexts/useNavActions', () => ({ useNavActions: () => ({ openAcademy: vi.fn(), setActiveView: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => false, orgMeta: { features: {} } }) }));

const { default: TriageRequestModal } = await import('../components/modals/TriageRequestModal');
const { default: RateRequestModal } = await import('../components/modals/RateRequestModal');
const { default: CompleteRequestModal } = await import('../components/modals/CompleteRequestModal');
const { default: ReportListingDialog } = await import('../components/views/marketplace/listings/ReportListingDialog');
const { default: NewRunDialog } = await import('../components/views/academy/workspace/NewRunDialog');
const { default: NewCourseDialog } = await import('../components/views/academy/courses/NewCourseDialog');
const { default: HealthCheck } = await import('../components/views/admin/console/home/HealthCheck');

const request = {
    id: 'SR-A1B2C3', serviceType: 'Medical', location: 'Lorville', status: 'In-Progress', urgency: 'Medium',
    assignedMembers: [], assignedMemberIds: [], leadResponderId: undefined, clientId: 9,
} as never;

const press = async (dialog: HTMLElement, name: string | RegExp) => {
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name })); });
};
const submitForm = async (dialog: HTMLElement) => {
    await act(async () => { fireEvent.submit(dialog.querySelector('form') as HTMLFormElement); });
};

type Case = [name: string, title: string, draw: (close: () => void) => ReactNode, drive: (dialog: HTMLElement) => Promise<void>];

const CASES: ReadonlyArray<Case> = [
    ['TriageRequestModal (triage)', 'Triage', (close) => <TriageRequestModal isOpen onClose={close} request={request} />,
        async (d) => { await submitForm(d); }],
    ['TriageRequestModal (refuse)', 'Triage', (close) => <TriageRequestModal isOpen onClose={close} request={request} />,
        async (d) => { fireEvent.change(within(d).getByRole('textbox'), { target: { value: 'Out of range' } }); await press(d, 'Refuse'); }],
    ['RateRequestModal (rate)', 'How was your experience?', (close) => <RateRequestModal isOpen onClose={close} request={request} />,
        async (d) => { fireEvent.click(within(d).getByRole('radio', { name: '4 stars' })); await submitForm(d); }],
    ['RateRequestModal (dismiss)', 'How was your experience?', (close) => <RateRequestModal isOpen onClose={close} request={request} />,
        async (d) => { await press(d, "Don't ask again for this job"); }],
    ['CompleteRequestModal', 'Complete the request', (close) => <CompleteRequestModal isOpen onClose={close} request={request} />,
        async (d) => { await submitForm(d); }],
    ['ReportListingDialog', 'Report this listing', (close) => <ReportListingDialog target={{ kind: 'listing', id: 'L-1' }} title="Agricium" open onClose={close} />,
        async (d) => { fireEvent.change(within(d).getByTestId('report-reason'), { target: { value: within(d).getAllByRole('option')[1].getAttribute('value') } }); await submitForm(d); }],
    ['NewRunDialog', 'New run', (close) => <NewRunDialog open courseId="C-1" onClose={close} onCreated={() => undefined} />,
        async (d) => { fireEvent.change(within(d).getByRole('textbox', { name: /Name/ }), { target: { value: 'Intake 5' } }); await submitForm(d); }],
    ['NewCourseDialog', 'New course', (close) => <NewCourseDialog open onClose={close} />,
        async (d) => { fireEvent.change(within(d).getByRole('textbox', { name: /Name/ }), { target: { value: 'Medic I' } }); fireEvent.click(within(d).getAllByRole('radio')[0]); await submitForm(d); }],
];

beforeEach(() => {
    h.held.gate = null;
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'admin:db:check') return [{ check: 'Permission sets', status: 'WARNING', count: 2, action: 'Repairable' }];
        if (h.held.gate) await h.held.gate;
        throw new Error(REFUSED);
    });
    for (const f of [h.triageRequest, h.adminAcceptAndAssignRequest, h.refuseRequest, h.rateRequest, h.dismissRatingAsk, h.completeRequest, h.updateRequestStatus]) {
        f.mockReset();
        f.mockImplementation(h.refuse);
    }
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

const failureToasts = () => h.addToast.mock.calls.filter((c) => (c[3] as { variant?: string } | undefined)?.variant === 'error');

describe('a refused act is said inside the dialog, never in a toast under its backdrop', () => {
    it.each(CASES)('%s: it stays open and its alert line carries the server\'s words', async (_name, title, draw, drive) => {
        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = screen.getByRole('dialog', { name: title });
        await drive(dialog);
        await waitFor(() => expect(within(dialog).getAllByRole('alert').some((a) => a.textContent?.includes(REFUSED))).toBe(true));
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog).toHaveAttribute('open');
        expect(failureToasts()).toEqual([]);
    });

    it('HealthCheck: a repair that does not run is said in the check, which stays open', async () => {
        const onClose = vi.fn();
        render(<HealthCheck onClose={onClose} />);
        const dialog = screen.getByRole('dialog', { name: 'Health check' });
        await within(dialog).findByRole('button', { name: 'Repair' });
        await press(dialog, 'Repair');
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(REFUSED));
        expect(onClose).not.toHaveBeenCalled();
        expect(failureToasts()).toEqual([]);
    });

    it('the next try clears the last refusal while it goes', async () => {
        render(<TriageRequestModal isOpen onClose={() => undefined} request={request} />);
        const dialog = screen.getByRole('dialog', { name: 'Triage' });
        await submitForm(dialog);
        expect(within(dialog).getByRole('alert')).toHaveTextContent(REFUSED);
        h.triageRequest.mockImplementation(() => new Promise(() => undefined));
        await submitForm(dialog);
        expect(within(dialog).queryByRole('alert')).toBeNull();
    });

    it('while its act runs the dialog is held: Esc keeps it, so the refusal that lands later is said in it', async () => {
        let land: () => void = () => undefined;
        h.held.gate = new Promise<void>((resolve) => { land = resolve; });
        const onClose = vi.fn();
        render(<CompleteRequestModal isOpen onClose={onClose} request={request} />);
        const dialog = screen.getByRole('dialog', { name: 'Complete the request' });
        await submitForm(dialog);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => { land(); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(REFUSED));
    });

    it('a failure of the wire (a proxy\'s page) says the dialog\'s own words, never the wire\'s', async () => {
        h.rateRequest.mockImplementation(async () => { throw new Error('RPC action request:rate failed: HTTP 502 <html>'); });
        render(<RateRequestModal isOpen onClose={() => undefined} request={request} />);
        const dialog = screen.getByRole('dialog', { name: 'How was your experience?' });
        fireEvent.click(within(dialog).getByRole('radio', { name: '2 stars' }));
        await submitForm(dialog);
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Your rating was not sent. Try again.'));
        expect(within(dialog).getByRole('alert').textContent).not.toContain('HTTP 502');
    });
});
