import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react';
import { OperationLiveStatus, OperationStatus, type HydratedOperation } from '../types';
import { roomForOperation } from '../lib/commsNets';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { lantern, thresher } from './fixtures/opShellFixtures';

// =============================================================================
// The shell across a status move and a second actor
// =============================================================================
// What the single-component tests could not see, because each holds the component still while the
// operation moves under it:
//  - OperationsContext moves the LIST row's status optimistically. The shell follows the status, so a
//    go-live or a close that the server then REFUSES used to flip the tab (unmounting the button that
//    holds the refusal) and flip back with nothing said. The shell now follows the DETAIL's status, which
//    moves only when the server's answer is read back.
//  - The wall sets the op's status with a bare RPC (no list refresh): the detail read carries the new
//    status, so without the socket the picker must still show the commander's own change.
//  - The op net is dropped from the dock's room set when the operation leaves Active WHILE THE PAGE IS
//    OPEN. The panel itself is unmounted by that very move (Live changes body, the shell changes tab),
//    so the drop has to live in the shell.
//  - A PIN operation that asks for its code again is read again once the code is entered.

const h = vi.hoisted(() => ({
    me: { id: 1, name: 'Rhea Voss', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage']),
    detail: null as unknown,
    rpc: vi.fn(),
    confirm: vi.fn(async () => true),
    ops: {} as Record<string, unknown>,
    getOperation: vi.fn(),
    radio: {
        nets: [] as Array<{ room: string; name: string; joining?: boolean }>,
        talkRoom: null as string | null,
        stopListening: vi.fn(),
        talkOn: vi.fn(async () => undefined),
        listenTo: vi.fn(async () => undefined),
        disconnect: vi.fn(),
        setRadioEnabled: vi.fn(),
    },
}));

// The operations LIST as OperationsContext holds it: a store, so a write (or a realtime patch) re-renders.
const list = vi.hoisted(() => {
    let rows: unknown[] = [];
    const subs = new Set<() => void>();
    return {
        get: () => rows,
        set: (next: unknown[]) => { rows = next; subs.forEach((f) => f()); },
        sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    };
});

const nav = vi.hoisted(() => {
    let tab: string | null = null;
    const subs = new Set<() => void>();
    return {
        get: () => tab,
        set: (t: string | null) => { tab = t; subs.forEach((f) => f()); },
        reset: () => { tab = null; },
        sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    };
});

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`, time: (s?: string | null) => `t(${s ?? ''})`, prefs: { timezone: 'UTC' } });
    return { useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} }, refreshOperations: vi.fn(async () => undefined), ensureFleetLoaded: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', async () => {
    const R = await import('react');
    return {
        useOperations: () => {
            const operations = R.useSyncExternalStore(list.sub, list.get, list.get);
            return { ...h.ops, operations };
        },
        useOperationsConfig: () => ({ debriefLockDays: 14 }),
    };
});
vi.mock('../contexts/NavigationContext', async () => {
    const R = await import('react');
    return {
        useNavigation: () => {
            const operationTab = R.useSyncExternalStore(nav.sub, nav.get, nav.get);
            return { operationTab, setOperationTab: (t: string | null) => nav.set(t), replaceOperationTab: (t: string | null) => nav.set(t), viewOperationDetails: vi.fn(), viewMemberProfile: vi.fn() };
        },
    };
});
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], securityClearances: [], limitingMarkers: [], units: [], dutyMode: 'off', shiftFor: () => null, myShift: null, memberById: new Map() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: null, radioConfig: { configured: true }, starCommsConfig: null }) }));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({
        nets: h.radio.nets, talkRoom: h.radio.talkRoom, error: null, stopListening: h.radio.stopListening, talkOn: h.radio.talkOn,
        listenTo: h.radio.listenTo, disconnect: h.radio.disconnect, setRadioEnabled: h.radio.setRadioEnabled,
    }),
}));
vi.mock('../services/apiService', () => ({ default: { getOperation: (...a: unknown[]) => h.getOperation(...a) } }));
// The parts other slices own (and test): drawn as marks here. OpRadioPanel is the REAL one.
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: ({ mode }: { mode: string }) => <div data-testid="seat-board" data-mode={mode} /> }));
vi.mock('../components/views/operations/debrief/DebriefPhase', () => ({ default: () => <div data-testid="debrief-phase" /> }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => <div data-testid="ledger-payout" /> }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: () => <div data-testid="tactical-board" /> }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));

const { default: OperationDetailView } = await import('../components/views/operations/OperationDetailView');

const MEMBER = { staff: false, deputy: false, onRoster: true };
const STAFF = { staff: true, deputy: false, onRoster: true };
const ok = () => vi.fn(async () => undefined);

beforeEach(() => {
    nav.reset();
    list.set([]);
    h.me = { id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
    h.perms = new Set(['operations:view', 'operations:manage']);
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.getOperation.mockReset();
    h.radio.nets = [];
    h.radio.talkRoom = null;
    for (const f of [h.radio.stopListening, h.radio.talkOn, h.radio.listenTo, h.radio.disconnect, h.radio.setRadioEnabled]) f.mockClear();
    h.ops = {
        updateOperationDetails: ok(), updateOperationStatus: ok(), issueOrder: ok(), addOperationTimelineEntry: ok(), leaveOperation: ok(),
        removeOperationParticipant: ok(), grantRun: ok(), revokeRun: ok(), nudge: vi.fn(async () => ({ nudged: [] })), resetOperationReadiness: ok(),
        setElementStatus: ok(), advancePhase: ok(), toggleParticipantReady: ok(), updateParticipantLiveStatus: ok(), joinOperation: ok(),
        addOperationParticipant: ok(), updateOperationParticipant: ok(), extractTemplateFromOperation: vi.fn(async () => ({})), createOperationTemplate: ok(),
        releaseSeat: vi.fn(async () => ({ left: true })),
    };
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'operation:get_details') return h.detail;
        if (action === 'discord:list_guild_channels') return { channels: [] };
        return null;
    });
});
afterEach(() => {
    // The dock is never shut from the op page.
    expect(h.radio.disconnect).not.toHaveBeenCalled();
    expect(h.radio.setRadioEnabled).not.toHaveBeenCalled();
    cleanup();
});

/** Open the shell on `op` as the list row AND the detail read, and wait for the read to land. */
async function open(op: HydratedOperation) {
    h.detail = op;
    list.set([op]);
    const utils = render(<OperationDetailView operation={op} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
    return utils;
}

const shown = () => screen.getByTestId('operation-detail').getAttribute('data-tab');
/** OperationsContext's optimistic status move: the list row changes before the server answers. */
const optimistic = (id: string, status: OperationStatus) =>
    list.set(list.get().map((o) => ((o as HydratedOperation).id === id ? { ...(o as HydratedOperation), status } : o)));

describe('a status move the server refuses (the list row moved first)', () => {
    it('go live, refused: the commander stays on the order and reads the refusal under the header\'s control', async () => {
        const op = lantern({ viewer: STAFF });
        h.ops.updateOperationStatus = vi.fn(async (id: string, status: OperationStatus) => {
            optimistic(id, status);
            // OperationsContext re-reads the list after a refusal; the read lands after the refusal does.
            setTimeout(() => optimistic(id, OperationStatus.Scheduled), 0);
            throw new Error('Not ready to go live: no seat.');
        });
        await open(op);
        expect(shown()).toBe('situation');
        fireEvent.click(screen.getByTestId('op-move'));
        expect(await screen.findByTestId('op-command-refusal')).toHaveTextContent('Not ready to go live: no seat.');
        expect(shown()).toBe('situation');
    });

    // Direction B: on Live, Close moves from the header into the Command bar; every other tab keeps it in the header.
    it('on Live, Close sits in the Command bar and not the header; the order tabs keep it in the header', async () => {
        await open(thresher({ viewer: STAFF }));
        expect(shown()).toBe('live');
        expect(await screen.findByTestId('commander-wall')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Close the operation' })).toBeNull();
        expect(screen.getAllByTestId('op-move')).toHaveLength(1);
        expect(within(screen.getByTestId('command-bar')).getByTestId('op-move')).toHaveTextContent('Close');
        expect(within(screen.getByTestId('op-header')).queryByTestId('op-command-control')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: /Situation/ }));
        await waitFor(() => expect(shown()).toBe('situation'));
        expect(within(screen.getByTestId('op-header')).getByTestId('op-move')).toHaveTextContent('Close');
        expect(screen.queryByTestId('command-bar')).toBeNull();
    });

    it('on Live, a roster member\'s seat and Stand down are the You bar\'s, not the header\'s intent row', async () => {
        h.me = { id: 2, name: 'Kael Drexler', organizationId: 'org-1' };
        await open(thresher({ viewer: MEMBER }));
        expect(shown()).toBe('live');
        expect(screen.queryByTestId('op-intent-row')).toBeNull();
        expect(within(screen.getByTestId('you-bar')).getByTestId('you-stand-down')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: /Situation/ }));
        await waitFor(() => expect(shown()).toBe('situation'));
        expect(within(screen.getByTestId('op-intent-row')).getByTestId('intent-bar')).toHaveAttribute('data-intent', 'in');
    });

    it('close from the header, refused: the commander stays on Live and reads the refusal there', async () => {
        const op = thresher({ viewer: STAFF });
        h.ops.updateOperationStatus = vi.fn(async (id: string, status: OperationStatus) => {
            optimistic(id, status);
            setTimeout(() => optimistic(id, OperationStatus.Active), 0);
            throw new Error('Only the host org can change that.');
        });
        await open(op);
        fireEvent.click(screen.getByTestId('op-move'));
        expect(await screen.findByTestId('op-command-refusal')).toHaveTextContent('Only the host org can change that.');
        expect(shown()).toBe('live');
        expect(screen.getByTestId('op-move')).toHaveTextContent('Close');
    });

    it('a move the server takes: the shell follows the operation once the detail says so', async () => {
        const op = lantern({ viewer: STAFF });
        h.ops.updateOperationStatus = vi.fn(async (id: string, status: OperationStatus) => {
            optimistic(id, status);
            h.detail = { ...op, status, activeStartTime: '2026-09-15T17:50:00.000Z' };
        });
        await open(op);
        fireEvent.click(screen.getByTestId('op-move'));
        await waitFor(() => expect(shown()).toBe('live'));
        expect(screen.getByTestId('commander-wall')).toBeInTheDocument();
        // The header's control follows too: Close, now.
        expect(screen.getByTestId('op-move')).toHaveTextContent('Close');
    });
});

describe('the wall without the socket', () => {
    it('the op status the commander sets is the one the picker shows (the detail read carries it)', async () => {
        const op = thresher({ viewer: STAFF, liveStatus: OperationLiveStatus.Engaged });
        await open(op);
        h.rpc.mockImplementation(async (action: string, payload: { liveStatus?: string }) => {
            if (action === 'operation:update_live_status') { h.detail = { ...op, liveStatus: payload.liveStatus }; return null; }
            if (action === 'operation:get_details') return h.detail;
            return null;
        });
        const bar = screen.getByRole('radiogroup', { name: 'Operation status' });
        expect(within(bar).getByRole('radio', { name: 'Engaged' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(bar).getByRole('radio', { name: 'Holding' }));
        await waitFor(() => expect(within(screen.getByRole('radiogroup', { name: 'Operation status' })).getByRole('radio', { name: 'Holding' })).toHaveAttribute('aria-checked', 'true'));
    });
});

describe('the op net, when the operation leaves Active with the page open', () => {
    const ROOM = roomForOperation(thresher().id);

    it('a member on the HUD: the op net goes from the set — only it — when the operation closes', async () => {
        h.me = { id: 2, name: 'Kael Drexler', organizationId: 'org-1' };
        h.radio.nets = [{ room: 'radio-ops', name: 'Ops' }, { room: ROOM, name: 'OPS-THRESHER' }];
        h.radio.talkRoom = 'radio-ops';
        const op = thresher({ viewer: MEMBER });
        await open(op);
        expect(screen.getByTestId('op-radio')).toBeInTheDocument();
        // Command closes it: the realtime relay moves the list row and asks for the detail again.
        const closedOp = { ...op, status: OperationStatus.Concluded, activeEndTime: '2026-09-15T17:50:00.000Z' };
        h.detail = closedOp;
        act(() => { list.set([closedOp]); });
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: op.id } })); });
        await waitFor(() => expect(h.radio.stopListening).toHaveBeenCalledWith(ROOM));
        expect(h.radio.stopListening).toHaveBeenCalledTimes(1);
    });

    it('the commander closes it from the header: the op net goes too', async () => {
        h.radio.nets = [{ room: ROOM, name: 'OPS-THRESHER' }];
        h.radio.talkRoom = ROOM;
        const op = thresher({ viewer: STAFF });
        h.ops.updateOperationStatus = vi.fn(async (id: string, status: OperationStatus) => {
            optimistic(id, status);
            h.detail = { ...op, status, activeEndTime: '2026-09-15T17:50:00.000Z' };
        });
        await open(op);
        fireEvent.click(screen.getByTestId('op-move'));
        await waitFor(() => expect(h.radio.stopListening).toHaveBeenCalledWith(ROOM));
        expect(h.radio.stopListening).toHaveBeenCalledTimes(1);
    });

    it('a net the member was never on is not touched, and nothing is dropped while it stays live', async () => {
        h.me = { id: 2, name: 'Kael Drexler', organizationId: 'org-1' };
        h.radio.nets = [{ room: 'radio-ops', name: 'Ops' }];
        h.radio.talkRoom = 'radio-ops';
        const op = thresher({ viewer: MEMBER });
        await open(op);
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: op.id } })); });
        await waitFor(() => expect(h.rpc.mock.calls.filter(([a]) => a === 'operation:get_details').length).toBe(2));
        const closedOp = { ...op, status: OperationStatus.Concluded };
        h.detail = closedOp;
        act(() => { list.set([closedOp]); });
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: op.id } })); });
        await waitFor(() => expect(shown()).toBe('debrief'));
        expect(h.radio.stopListening).not.toHaveBeenCalled();
    });
});

describe('a PIN operation that asks for its code again', () => {
    it('is read again once the code puts the viewer back on the roster', async () => {
        const op = lantern({ viewer: MEMBER, isSpecial: true });
        h.detail = { id: op.id, status: op.status, type: op.type, isSpecial: true, withheld: 'code' };
        list.set([op]);
        // The code is right: the viewer is back on the roster, and the detail now reads in full.
        h.ops.joinOperation = vi.fn(async () => { h.detail = op; });
        h.getOperation.mockResolvedValue(op);
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Enter the code' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '4242' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Open it' })); });
        expect(await screen.findByTestId('op-tab-body-situation')).toBeInTheDocument();
        expect(screen.queryByTestId('op-unavailable')).toBeNull();
    });
});
