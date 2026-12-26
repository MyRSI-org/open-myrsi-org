import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { HydratedServiceRequest } from '../types';
import { watchDialogCode } from './helpers/watchDialogCode';
import { boardLive, standingNet } from './fixtures/commsBoardFixture';

// WHY THIS INVARIANT MATTERS
// --------------------------
// The CAD board carries its own handle field into the MDT, and it suggests the subjects on file as the handle is typed.
// Those suggestions are an Intelligence read (`intel_index`), so they are drawn only for a viewer holding intel:view; a
// dispatcher who may only log a sighting (intel:create) reads nothing as they type, and still opens the MDT on the handle
// they entered. The server refuses the read too (intelReadsGate), but the field must not ask: this runs the REAL
// DispatchCenterView, so a field whose gate is dropped or mis-keyed goes red here.

const h = vi.hoisted(() => ({
    // The address's Dispatch tab and the switch the view writes it with.
    dispatchTab: null as string | null,
    switchDispatchTab: vi.fn(),
    permissions: [] as string[],
    requests: [] as unknown[],
    board: null as unknown,
    rpcAction: vi.fn(async (_action: string): Promise<unknown> => ({})),
    getStateSubset: vi.fn(),
}));

vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: h.rpcAction, orgMeta: { features: {} } }),
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [], dutyMode: 'availability', onDutyCount: 0, shifts: [], units: [], myShift: null, shiftFor: () => null }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 99, name: 'Dispatcher', role: 'Dispatcher' },
            hasPermission: (p: string) => permissionSatisfied(h.permissions, p),
        }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ addResponder: vi.fn(async () => {}) }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: vi.fn(), playSound: () => {}, volume: 50, setVolume: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn(), dispatchTab: h.dispatchTab, switchDispatchTab: h.switchDispatchTab }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }),
}));
// The MDT itself is stubbed to the handle it was opened on: this file is about the CAD board's field.
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: (p: { target: string | null }) => <div data-testid="mdt-stub">{p.target ?? ''}</div> }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, rpc: vi.fn() } }));

const DispatchCenterView = (await import('../components/views/operations/DispatchCenterView')).default;

const row = (n: number, handle: string) => ({
    id: `5ab1ec70-0000-4000-8000-${String(n).padStart(12, '0')}`, kind: 'person', handle, word: 'watch', confidence: null, clearsAll: true,
    records: 2, lastAt: null, openAdvisory: false, nextStepAt: null,
});
const field = () => screen.getByRole('combobox', { name: 'Look up an RSI handle in the MDT' });
const intelCalls = () => h.getStateSubset.mock.calls.map((c) => String(c[0])).filter((q) => q.startsWith('intel_'));
const settle = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    h.dispatchTab = null;
    h.requests = [{
        id: 'SR-ABC123', status: 'Submitted', urgency: 'Low', serviceType: 'Escort run', location: 'Port Olisar',
        createdAt: new Date().toISOString(), assignedMembers: [], assignedMemberIds: [], client: null,
    } as unknown as HydratedServiceRequest];
    h.board = boardLive([standingNet('ch1', 'Dispatch')], []);
    h.rpcAction.mockImplementation(async (action: string) => (action === 'comms:board' ? h.board : {}));
    h.getStateSubset.mockImplementation(async () => ({ intelIndex: [row(1, 'Ghost'), row(2, 'GhostLight')], intelIndexNext: null }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the CAD board\'s handle field', () => {
    it('suggests to an intel:view reader through the Index read, and a picked suggestion opens the MDT on that handle', async () => {
        h.permissions = ['request:dispatch', 'intel:view'];
        render(<DispatchCenterView />);
        fireEvent.change(field(), { target: { value: 'gho' } });
        await settle(300);
        expect(intelCalls()).toEqual(['intel_index&q=gho&limit=25']);
        const options = within(screen.getByRole('listbox', { name: 'On file' })).getAllByRole('option');
        expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('Ghost'), expect.stringContaining('GhostLight')]);
        fireEvent.click(options[1]);
        expect(screen.getByTestId('mdt-stub')).toHaveTextContent('GhostLight');
    });

    it('Dispatch opens on the tab the address names; a handle run writes MDT into the address, the CAD clears it', async () => {
        h.permissions = ['request:dispatch', 'intel:create'];
        h.dispatchTab = 'mdt';
        const view = render(<DispatchCenterView />);
        expect(screen.getByTestId('mdt-stub')).toBeInTheDocument();
        view.unmount();
        h.dispatchTab = null;
        render(<DispatchCenterView />);
        expect(screen.queryByTestId('mdt-stub')).toBeNull();
        fireEvent.change(field(), { target: { value: 'Ghost' } });
        fireEvent.submit(field().closest('form') as HTMLFormElement);
        expect(screen.getByTestId('mdt-stub')).toHaveTextContent('Ghost');
        expect(h.switchDispatchTab).toHaveBeenLastCalledWith('mdt');
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('button', { name: /CAD/ }));
        expect(h.switchDispatchTab).toHaveBeenLastCalledWith(null);
    });

    it("Log ad-hoc starts its form's code when it is about to be pressed", () => {
        h.permissions = ['request:dispatch'];
        const started = watchDialogCode();
        render(<DispatchCenterView />);
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Log ad-hoc' }));
        expect(started).toEqual(['ad-hoc']);
    });

    it('a dispatcher with intel:create alone reads nothing as they type, and Enter still opens the MDT on the handle typed', async () => {
        h.permissions = ['request:dispatch', 'intel:create'];
        render(<DispatchCenterView />);
        fireEvent.change(field(), { target: { value: 'gho' } });
        await settle(1000);
        expect(intelCalls()).toEqual([]);
        expect(screen.queryByRole('listbox')).toBeNull();
        fireEvent.change(field(), { target: { value: 'Ghost' } });
        await settle(1000);
        fireEvent.submit(field().closest('form') as HTMLFormElement);
        expect(screen.getByTestId('mdt-stub')).toHaveTextContent('Ghost');
        expect(intelCalls()).toEqual([]);
    });
});
