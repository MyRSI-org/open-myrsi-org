import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor, within } from '@testing-library/react';
import { ServiceRequestStatus, type HydratedServiceRequest } from '../types';

// =============================================================================
// The debrief's intelligence report is Intelligence's own File a report, opened on the client's handle and sent as
// `intel:file_report` (the canonical filing, its gate intel:create as the alias's), never the v15 CreateIntelReportModal and its
// stale-tab alias `intel:create_report`. The offer is drawn only where Intelligence's header offers File report: the module open
// to the viewer and intel:create (hidden otherwise, never greyed). The real debrief and the real form; the contexts and the
// Intelligence client are fakes.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['intel:view', 'intel:create', 'request:complete']),
    intelOn: true,
    completeRequest: vi.fn(),
    act: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'Lead Seven', role: 'Member' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ completeRequest: h.completeRequest }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({
        hasPermission: (p: string) => h.perms.has(p), isClient: false, governmentsEnabled: false,
        features: { intel: { enabled: h.intelOn } },
    }),
}));
vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async () => ({ intelIndex: [], intelIndexNext: null }),
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({
        reader: { id: 7, level: 1, held: [], bypass: false, board: false },
        ladder: [{ level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }],
        markers: [],
        can: (p: string) => h.perms.has(p),
    }),
}));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({ default: () => <div data-testid="catalogue-search" /> }));

const CompleteRequestModal = (await import('../components/modals/CompleteRequestModal')).default;

const request = (over: Partial<HydratedServiceRequest> = {}) => ({
    id: 'SR-A1B2C3', serviceType: 'Medical', location: 'Port Olisar', description: 'Ship down', status: ServiceRequestStatus.InProgress,
    urgency: 'Medium', threatLevel: 'None', createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z', rated: false,
    assignedMembers: [], assignedMemberIds: [], statusHistory: [],
    clientId: undefined, client: undefined, unregisteredClientRsiHandle: 'WalkIn_Wally', ...over,
} as unknown as HydratedServiceRequest);

const outcome = () => screen.getByRole('combobox', { name: /Outcome/ });
const reportBox = () => screen.queryByRole('checkbox', { name: /intelligence report/i });
const esc = async (dialog: HTMLElement) => { await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); }); };

beforeEach(() => {
    h.perms = new Set(['intel:view', 'intel:create', 'request:complete']);
    h.intelOn = true;
    h.completeRequest.mockReset().mockResolvedValue(undefined);
    h.act.mockReset().mockResolvedValue({ id: 'r1', subjectId: 's1' });
    h.confirm.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

describe("the debrief's intelligence report", () => {
    it('opens File a report on the client, and files it through intel:file_report, never the alias', async () => {
        const onClose = vi.fn();
        render(<CompleteRequestModal isOpen onClose={onClose} request={request()} />);
        fireEvent.change(outcome(), { target: { value: ServiceRequestStatus.Failed } });
        fireEvent.click(reportBox() as HTMLElement);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Complete' })); });
        await waitFor(() => expect(h.completeRequest).toHaveBeenCalledTimes(1));

        const form = await screen.findByTestId('intel-file-modal');
        expect(within(form).getByTestId('intel-file-handle')).toHaveValue('WalkIn_Wally');
        expect(screen.queryByLabelText(/Target handle or tag/)).toBeNull();
        fireEvent.change(within(form).getByTestId('intel-file-what'), { target: { value: 'Ambushed the crew at the pad.' } });
        fireEvent.click(within(form).getByRole('radio', { name: /witnessed it/i }));
        await act(async () => { fireEvent.click(within(form).getByTestId('intel-file-submit')); });

        expect(h.act).toHaveBeenCalledTimes(1);
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({
            handle: 'WalkIn_Wally', subjectKind: 'person', what: 'Ambushed the crew at the pad.', sureness: 'first_hand',
        }));
        expect(h.act.mock.calls.map(([a]) => a)).not.toContain('intel:create_report');
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('opens untouched on the handle it was handed: Esc asks nothing and closes the debrief; a changed handle asks', async () => {
        const onClose = vi.fn();
        render(<CompleteRequestModal isOpen onClose={onClose} request={request()} />);
        fireEvent.change(outcome(), { target: { value: ServiceRequestStatus.Failed } });
        fireEvent.click(reportBox() as HTMLElement);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Complete' })); });
        const form = await screen.findByTestId('intel-file-modal');
        h.confirm.mockClear();
        fireEvent.change(within(form).getByTestId('intel-file-handle'), { target: { value: 'Someone_Else' } });
        h.confirm.mockImplementationOnce(async () => false);
        await esc(form);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.change(within(form).getByTestId('intel-file-handle'), { target: { value: 'WalkIn_Wally' } });
        await esc(form);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(h.act).not.toHaveBeenCalled();
    });

    it('is not offered to a member who may not file (intel:create), hidden, never greyed', () => {
        h.perms = new Set(['intel:view', 'request:complete']);
        render(<CompleteRequestModal isOpen onClose={vi.fn()} request={request()} />);
        fireEvent.change(outcome(), { target: { value: ServiceRequestStatus.Failed } });
        expect(reportBox()).toBeNull();
    });

    it('is not offered while Intelligence is off for the org', () => {
        h.intelOn = false;
        render(<CompleteRequestModal isOpen onClose={vi.fn()} request={request()} />);
        fireEvent.change(outcome(), { target: { value: ServiceRequestStatus.Failed } });
        expect(reportBox()).toBeNull();
    });
});
