import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent } from '@testing-library/react';
import React from 'react';
import type { BoardNet, CommsMoveResult, DutyShiftWire, HydratedServiceRequest, User } from '../types';
import { boardDown, boardLive, boardUnconfigured, opNet, requestNet, room, standingNet, unitNet, writtenNet } from './fixtures/commsBoardFixture';

// =============================================================================
// =============================================================================
// The REAL Dispatch view and its REAL board poll (comms:board), with the contexts stubbed and fake timers:
//   - rows per carrier, each group with ONE freshness / provenance line (LiveKit: live / as of / unavailable;
//     written down: "MyRSI can't see who's on these nets"); no row carries one of its own;
//   - no zero and no "Nobody on it" without a LIVE reading; the people from the reading, the listening mark
//     (sr "listening"), the request's client tagged;
//   - hide, don't disable: every comms:manage control (the row menu, Move here, a holdable person, Move
//     everyone, Star Comms) is absent for a viewer without it; a unit lead gets the narrower set — their
//     unit's members holdable, All stations on their unit's net only;
//   - the click path and the drag path stage the SAME order, after the 3 s window, as comms:move's list form.
//   - the answer's four sentences in the outcome strip, the paint ending on the answer, and the board read again;
//   - Listen / Talk here drive the dock (they read Listening / Talking once the net is in my radio);
//   - Open / Copy on a net MyRSI does not carry.

const OP = '6a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const W1 = '8b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const W2 = '7a1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const W3 = '5a1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();

const member = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', roleId: 2, isDuty: false, permissions: [], createdAt: '', ...over,
} as unknown as User);
const shift = (id: string, userId: number): DutyShiftWire => ({
    id, userId, state: 'available', capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
} as DutyShiftWire);

const UNIT_5 = { id: 5, name: '2nd Recovery' };
const VIEWER = 99;
const COMMAND = standingNet('command', 'Command', { purpose: 'Command net' });
const OPS = standingNet('ops', 'Ops');
const RESCUE = requestNet('SR-K3F9QZ', 'Rescue 1', 9);
const SECOND = unitNet(5, '2nd Recovery', { legacyName: 'SQD-2ND' });
const THRESHER = opNet(OP, 'OP THRESHER');
const HANGAR = writtenNet(W1, 'discord_voice', 'Hangar Bay', { purpose: 'Hangar coordination', discordChannelId: '112233445566778899' });
const FLIGHT = writtenNet(W2, 'in_game', 'Flight · in-game', { frequency: '122.8', callsign: 'DUSTOFF' });
const WING = writtenNet(W3, 'teamspeak', 'Wing TS', { address: 'ts.example.org', port: 9987 });
const NETS: BoardNet[] = [COMMAND, OPS, HANGAR, FLIGHT, WING, SECOND, RESCUE, THRESHER];
const ROOMS = () => [
    room('radio-command', [2, VIEWER, 3, 10], ['Okonkwo', 'Dispatcher', 'Voss', 'Sato'], { listening: ['10'] }),
    room('radio-req-SR-K3F9QZ', [7, 8, 9], ['Chen', 'Adeyemi', 'Mara Quell']),
    room(`op-radio-${OP}`, [4], ['Rivera']),
];

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    allUsers: [] as User[],
    shifts: [] as DutyShiftWire[],
    units: [] as Array<{ id: number; name: string; leaderId?: number }>,
    usersMeta: null as unknown,
    board: null as unknown,
    rpcAction: vi.fn(async (_action: string): Promise<unknown> => ({})),
    moveManyToNet: vi.fn(async (_ids: readonly number[], _room: string, _opts?: unknown): Promise<unknown> => []),
    callReach: vi.fn(async () => 2),
    callNet: vi.fn(async () => ({ callId: 'x', reached: 2 })),
    addResponder: vi.fn(async () => undefined),
    addToast: vi.fn(),
    dockNets: [] as Array<{ room: string; name: string; listen: 'talk' | 'monitor' }>,
    talkRoom: null as string | null,
    listenTo: vi.fn(async () => undefined),
    talkOn: vi.fn(async () => undefined),
    stopListening: vi.fn(),
    orgMeta: { features: {} } as unknown,
    starCommsConfig: {} as unknown,
    requests: [] as HydratedServiceRequest[],
}));

// The module header reads the view gate (hooks/useJumpTo useViewGateContext), which reads Government's switch.
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: h.requests, rpcAction: h.rpcAction, orgMeta: h.orgMeta }),
    useCommsNets: () => ({ moveManyToNet: h.moveManyToNet, callReach: h.callReach, callNet: h.callNet }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers, usersMeta: h.usersMeta, dutyMode: 'availability', onDutyCount: h.shifts.length, shifts: h.shifts,
        units: h.units, myShift: null, shiftFor: () => null,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: h.starCommsConfig }) }));
vi.mock('../contexts/AuthContext', async () => {
    // The session's hasPermission reads the ladder: radio:manage satisfies comms:manage (its alias).
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({ currentUser: { id: VIEWER, name: 'Dispatcher' }, hasPermission: (p: string) => permissionSatisfied(h.permissions, p) }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ addResponder: h.addResponder }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({
        nets: h.dockNets.map((n) => ({ ...n, pan: 'centre', lowered: false, joining: false })),
        talkRoom: h.talkRoom, listenTo: h.listenTo, talkOn: h.talkOn, stopListening: h.stopListening,
    }),
}));
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));
// The Star Comms panel has its own tests (tests/voiceOccupancyStarComms.test.tsx); here it only has to be there, or not.
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => <div data-testid="starcomms-panel-stub" /> }));

const { default: DispatchCenterView, MEMBER_DRAG_TYPE } = await import('../components/views/operations/DispatchCenterView');
const { ANSWER_UNREADABLE_CODE } = await import('../components/views/tools/commsNetsModel');
const ESCORT = {
    id: 'SR-ABC123', status: 'Submitted', urgency: 'Low', serviceType: 'Escort run', location: 'Olisar', createdAt: new Date().toISOString(),
    assignedMembers: [], assignedMemberIds: [], client: null,
} as unknown as HydratedServiceRequest;
const unitCard = (name: string) => screen.getAllByTestId('unit-card').find((c) => within(c).queryByText(name)) as HTMLElement;

const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const board = () => screen.getByTestId('comms-board');
const rowOf = (name: string) => within(board()).getAllByTestId('net-row').find((r) => within(r).queryByTestId('net-name')?.textContent === name) as HTMLElement;
const rowNames = (group: string) => within(screen.getByTestId(group)).getAllByTestId('net-name').map((n) => n.textContent);
const chipOf = (row: HTMLElement, name: string) => within(row).getAllByText(name)[0].closest('[data-testid^="occupant"]') as HTMLElement;
const dragStart = (el: HTMLElement) => fireEvent.dragStart(el, { dataTransfer: { effectAllowed: 'none' } });
const result = (targetUserId: number, outcome: CommsMoveResult['outcome']): CommsMoveResult => (outcome === 'refused'
    ? { targetUserId, outcome }
    : { targetUserId, outcome, moveId: `0f0f0f0f-0000-4000-8000-0000000000${String(targetUserId).padStart(2, '0')}`, expiresAt: LIVE_END });

const asManager = () => { h.permissions = ['request:dispatch', 'comms:manage', 'operations:view']; };
const asDispatcher = () => { h.permissions = ['request:dispatch']; };

beforeEach(() => {
    vi.useFakeTimers();
    asManager();
    h.allUsers = [
        member(VIEWER, 'Dispatcher'), member(2, 'Okonkwo'), member(3, 'Voss', { unit: UNIT_5 } as Partial<User>), member(4, 'Rivera'),
        member(7, 'Chen', { unit: UNIT_5 } as Partial<User>), member(8, 'Adeyemi'), member(9, 'Mara Quell', { role: 'Client', roleId: 1 } as Partial<User>),
        member(10, 'Sato', { unit: UNIT_5 } as Partial<User>),
    ];
    h.shifts = [shift('s7', 7), shift('s3', 3)];
    h.units = [{ id: 5, name: '2nd Recovery', leaderId: 42 }];
    h.usersMeta = { cap: 10_000, returned: 8, saturated: false, oldestIncludedAt: null };
    h.board = boardLive(NETS, ROOMS());
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => (action === 'comms:board' ? h.board : {}));
    h.moveManyToNet.mockReset();
    h.moveManyToNet.mockImplementation(async (ids) => ids.map((id) => result(id, 'moved')));
    h.callReach.mockClear();
    h.addToast.mockClear();
    h.listenTo.mockClear();
    h.talkOn.mockClear();
    h.stopListening.mockClear();
    h.dockNets = [];
    h.talkRoom = null;
    h.orgMeta = { features: {} };
    h.starCommsConfig = {};
    h.requests = [];
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('rows per carrier, one freshness line per group', () => {
    it('LiveKit and Written down are their own groups, each with exactly one line; no row carries a freshness of its own', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        expect(h.rpcAction).toHaveBeenCalledWith('comms:board', {});
        expect(rowNames('group-livekit')).toEqual(['Command', 'Ops', 'Rescue 1', '2nd Recovery', 'OP THRESHER']);
        expect(rowNames('group-written')).toEqual(['Hangar Bay', 'Flight · in-game', 'Wing TS']);
        const livekit = screen.getByTestId('group-livekit');
        expect(within(livekit).getAllByTestId('comms-freshness')).toHaveLength(1);
        expect(within(livekit).getByTestId('comms-freshness').querySelector('[data-freshness="live"]')).not.toBeNull();
        expect(within(livekit).getByTestId('comms-freshness')).toHaveTextContent('8 on the nets');
        // Pass 1c's "4 NETS BUSY", beside the group its figure belongs to.
        expect(within(livekit).getByTestId('nets-busy')).toHaveTextContent('3 nets busy');
        const written = screen.getByTestId('group-written');
        expect(within(written).getAllByTestId('written-freshness')).toHaveLength(1);
        expect(within(written).getByTestId('written-freshness').querySelector('[data-freshness="unknown"]')).not.toBeNull();
        expect(within(written).getByTestId('written-freshness')).toHaveTextContent("MyRSI can't see who's on these nets");
        for (const row of within(board()).getAllByTestId('net-row')) expect(row.querySelector('[data-freshness]')).toBeNull();
        // The carrier by its product name, everywhere a net is listed.
        expect(within(rowOf('Command')).getByTestId('net-carrier')).toHaveTextContent('LiveKit');
        expect(within(rowOf('Hangar Bay')).getByTestId('net-carrier')).toHaveTextContent('Discord');
        expect(board().textContent).not.toMatch(/we do|our carrier/i);
    });

    it('a manager\'s board lists every net; a dispatcher\'s says it is the nets they can hear', async () => {
        asDispatcher();
        h.board = boardLive([COMMAND], [room('radio-command', [2], ['Okonkwo'])], { scope: 'hear' });
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByTestId('comms-scope')).toHaveTextContent('Nets you can hear');
    });

    it('as of: the line gives this tab\'s receipt time, the people stay, but a zero is a dash and nobody is "Nobody on it"', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        h.rpcAction.mockImplementation(() => new Promise(() => {}));
        await advance(15_001);
        const line = screen.getByTestId('comms-freshness');
        expect(line.querySelector('[data-freshness="as-of"]')).not.toBeNull();
        expect(line).toHaveTextContent('8 on the nets');
        expect(within(rowOf('Command')).getByTestId('row-count')).toHaveTextContent('4');
        const second = rowOf('2nd Recovery');
        expect(within(second).getByTestId('row-count').textContent).toBe('·');
        expect(within(second).queryByTestId('nobody-on-it')).toBeNull();
        expect(board().textContent).not.toMatch(/nobody on it/i);
    });

    it('one net busy is "1 net busy"; a row with anybody on it puts its buttons under the people, a row with nobody beside its line', async () => {
        h.board = boardLive(NETS, [room('radio-command', [2, 3], ['Okonkwo', 'Voss'])]);
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByTestId('nets-busy')).toHaveTextContent('1 net busy');
        expect(within(rowOf('Command')).getByTestId('net-people')).toHaveClass('basis-full');
        expect(within(rowOf('Ops')).getByTestId('net-people')).not.toHaveClass('basis-full');
    });

    it('live: a room LiveKit does not list is a real zero — "0" and "Nobody on it"', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        const second = rowOf('2nd Recovery');
        expect(within(second).getByTestId('row-count')).toHaveTextContent('0');
        expect(within(second).getByTestId('nobody-on-it')).toHaveTextContent('Nobody on it');
    });

    it('LiveKit unavailable: the rows stay, nothing is counted — a dash on every LiveKit row, no people, the Unavailable line', async () => {
        h.board = boardDown([COMMAND, SECOND, FLIGHT], 'unreachable');
        render(<DispatchCenterView />);
        await advance(1);
        const line = within(screen.getByTestId('group-livekit')).getByTestId('comms-unavailable');
        expect(line).toHaveTextContent('LiveKit may be down or having problems right now.');
        for (const name of ['Command', '2nd Recovery']) {
            const row = rowOf(name);
            expect(within(row).getByTestId('row-count').textContent).toBe('·');
            expect(within(within(row).getByTestId('row-count')).getByRole('img', { name: 'not known' })).toBeInTheDocument();
            expect(within(row).queryAllByTestId(/^occupant/)).toEqual([]);
            expect(within(row).queryByTestId('nobody-on-it')).toBeNull();
        }
        expect(screen.queryByTestId('nets-busy')).toBeNull();
        expect(rowNames('group-written')).toEqual(['Flight · in-game']);
    });

    it('LiveKit not set up: one line, no LiveKit rows; written-down nets still listed', async () => {
        h.board = boardUnconfigured([COMMAND, FLIGHT]);
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(screen.getByTestId('group-livekit')).getByText('No voice server. Nobody has set one up.')).toBeInTheDocument();
        expect(within(screen.getByTestId('group-livekit')).queryAllByTestId('net-row')).toEqual([]);
        expect(rowNames('group-written')).toEqual(['Flight · in-game']);
    });

    it('our own call failing: one line in MyRSI\'s words, no rows at all (nothing held over)', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getAllByTestId('net-row').length).toBeGreaterThan(0);
        h.rpcAction.mockImplementation(async () => { throw Object.assign(new Error('HTTP 503'), { status: 503 }); });
        await advance(5_000);
        expect(screen.getByTestId('comms-unavailable')).toHaveTextContent("Couldn't reach MyRSI. Retrying.");
        expect(screen.queryAllByTestId('net-row')).toEqual([]);
        expect(screen.queryAllByTestId('unit-comms')).toEqual([]);
    });
});

describe('who is on a net', () => {
    it('the listening mark is the token\'s: a headphone with "listening" for a listener, nothing for a talker', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        const command = rowOf('Command');
        const sato = chipOf(command, 'Sato');
        const mark = within(sato).getByTestId('listening-mark');
        expect(within(mark).getByText('listening')).toHaveClass('sr-only');
        expect(within(chipOf(command, 'Okonkwo')).queryByTestId('listening-mark')).toBeNull();
    });

    it('the request\'s client is tagged Client; somebody off a complete roster is the dashed claim', async () => {
        h.board = boardLive(NETS, [room('radio-req-SR-K3F9QZ', [7, 9, 404], ['Chen', 'Mara Quell', 'Gone'])]);
        render(<DispatchCenterView />);
        await advance(1);
        const rescue = rowOf('Rescue 1');
        expect(within(chipOf(rescue, 'Mara Quell')).getByText('Client')).toBeInTheDocument();
        const other = within(rescue).getByTestId('occupant-other');
        expect(other).toHaveClass('border-dashed');
        expect(other).toHaveAttribute('title', 'Gone, not on this roster');
    });

    it('a unit card says the net LiveKit has its member on; a manager\'s board says "Not on these nets" for one on none', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        const card = (name: string) => screen.getAllByTestId('unit-card').find((c) => within(c).queryByText(name)) as HTMLElement;
        expect(within(card('Chen')).getByTestId('unit-comms')).toHaveTextContent('Rescue 1');
        expect(within(card('Chen')).getByTestId('unit-comms')).toHaveClass('text-ok');
        expect(within(card('Voss')).getByTestId('unit-comms')).toHaveTextContent('Command');
        h.shifts = [...h.shifts, shift('s8', 8)];
        h.board = boardLive(NETS, [room('radio-command', [2], ['Okonkwo'])]);
        cleanup();
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(card('Adeyemi')).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
        expect(within(card('Adeyemi')).getByTestId('unit-comms')).toHaveClass('text-mute');
    });

    it('a board of the nets the viewer can hear says it too: true of any board, and silent about a net it does not list', async () => {
        asDispatcher();
        h.board = boardLive([COMMAND], [room('radio-command', [3], ['Voss'])], { scope: 'hear' });
        render(<DispatchCenterView />);
        await advance(1);
        const chen = screen.getAllByTestId('unit-card').find((c) => within(c).queryByText('Chen')) as HTMLElement;
        expect(within(chen).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
    });

    it('no such chip while any room\'s list went unread: they may be in it. A name it could place still shows', async () => {
        h.board = boardLive(NETS, [
            room('radio-command', [3], ['Voss']),
            room('radio-ops', [], [], { participantCount: 4, participantsComplete: false }),
        ]);
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(unitCard('Chen')).queryByTestId('unit-comms')).toBeNull();
        expect(screen.queryByText('Not on these nets')).toBeNull();
        expect(within(unitCard('Voss')).getByTestId('unit-comms')).toHaveTextContent('Command');
    });

    it('no such chip without a live reading: LiveKit unavailable, or a reading only as of a time', async () => {
        h.board = boardDown(NETS, 'unreachable');
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(unitCard('Chen')).queryByTestId('unit-comms')).toBeNull();
        cleanup();
        h.board = boardLive(NETS, [room('radio-command', [3], ['Voss'])]);
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(unitCard('Chen')).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
        // The polls stop answering: the reading goes as of its time, and the claim goes with it.
        h.rpcAction.mockImplementation(() => new Promise(() => {}));
        await advance(15_001);
        expect(screen.getByTestId('comms-freshness').querySelector('[data-freshness="as-of"]')).not.toBeNull();
        expect(within(unitCard('Chen')).queryByTestId('unit-comms')).toBeNull();
    });

    describe('the board\'s line when LiveKit is unavailable', () => {
        const LINE = "LiveKit can't be reached, so MyRSI can't confirm who has left a net. It tries again every minute.";

        it.each([['a manager\'s board', 'all'], ['a hear-scoped board', 'hear']] as const)('%s says it, with nobody named, outside the one freshness line', async (_who, scope) => {
            if (scope === 'hear') asDispatcher();
            h.board = boardDown(NETS, 'unreachable', { scope });
            render(<DispatchCenterView />);
            await advance(1);
            const line = within(screen.getByTestId('group-livekit')).getByTestId('comms-cut-unconfirmed');
            expect(line).toHaveTextContent(LINE);
            expect(within(screen.getByTestId('comms-freshness')).queryByTestId('comms-cut-unconfirmed')).toBeNull();
            expect(within(screen.getByTestId('group-livekit')).getAllByTestId('comms-freshness')).toHaveLength(1);
        });

        it('a live reading, an org with no voice server and our own failed call say nothing of the kind', async () => {
            h.board = boardLive(NETS, ROOMS());
            render(<DispatchCenterView />);
            await advance(1);
            expect(screen.queryByTestId('comms-cut-unconfirmed')).toBeNull();
            cleanup();
            h.board = boardUnconfigured(NETS);
            render(<DispatchCenterView />);
            await advance(1);
            expect(screen.queryByTestId('comms-cut-unconfirmed')).toBeNull();
            cleanup();
            h.rpcAction.mockImplementation(async () => { throw new Error('nope'); });
            render(<DispatchCenterView />);
            await advance(1);
            expect(screen.queryByTestId('comms-cut-unconfirmed')).toBeNull();
        });
    });
});

describe('hide, don\'t disable: comms:manage controls', () => {
    it('a manager: the row menu on LiveKit rows, people holdable, Move here while holding, Move everyone', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(rowOf('Command')).getByTestId('net-menu')).toBeInTheDocument();
        expect(within(rowOf('Hangar Bay')).queryByTestId('net-menu')).toBeNull();
        expect(chipOf(rowOf('Command'), 'Okonkwo').tagName).toBe('BUTTON');
        fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
        expect(screen.getByTestId('menu-all-stations')).toBeInTheDocument();
        expect(screen.getByTestId('menu-move-everyone')).toBeInTheDocument();
    });

    it('a dispatcher without comms:manage: no row menu, nobody holdable, no Move here when holding a unit, no Star Comms', async () => {
        asDispatcher();
        h.orgMeta = { features: { starcomms: { enabled: true, provider: 'starcomms' } } };
        h.starCommsConfig = { configured: true };
        h.board = boardLive(NETS, ROOMS(), { scope: 'hear' });
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.queryAllByTestId('net-menu')).toEqual([]);
        expect(screen.queryAllByTestId('occupant-pill')).toEqual([]);
        expect(chipOf(rowOf('Command'), 'Okonkwo').tagName).not.toBe('BUTTON');
        // Holding a unit lights the incidents only: no Move here, no row dims (not part of the gesture).
        fireEvent.click(screen.getAllByTestId('unit-card')[0]);
        expect(screen.queryAllByTestId('move-here')).toEqual([]);
        for (const r of screen.getAllByTestId('net-row')) expect(r.className).not.toContain('opacity-45');
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Pick an incident to crew it');
        expect(screen.getByTestId('assign-strip')).not.toHaveTextContent(/net/);
        expect(screen.queryByTestId('starcomms-panel-stub')).toBeNull();
    });

    it('Star Comms sits on a manager\'s board only with the module on, its provider chosen and its shard set up', async () => {
        h.orgMeta = { features: { starcomms: { enabled: true, provider: 'starcomms' } } };
        h.starCommsConfig = { configured: true };
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.getByTestId('starcomms-panel-stub')).toBeInTheDocument();
        cleanup();
        h.starCommsConfig = { configured: false };
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.queryByTestId('starcomms-panel-stub')).toBeNull();
    });

    it('a unit lead without comms:manage: their unit\'s members holdable and only they; All stations on their unit\'s net only; no Move everyone', async () => {
        asDispatcher();
        h.units = [{ id: 5, name: '2nd Recovery', leaderId: VIEWER }, { id: 6, name: 'Bravo', leaderId: 42 }];
        h.allUsers = [...h.allUsers.filter((u) => u.id !== 4), member(4, 'Rivera', { unit: { id: 6, name: 'Bravo' } } as Partial<User>)];
        h.board = boardLive([COMMAND, SECOND], [
            room('radio-command', [2, 3, 4], ['Okonkwo', 'Voss', 'Rivera']),
            room('radio-unit-5', [10], ['Sato']),
        ], { scope: 'hear' });
        render(<DispatchCenterView />);
        await advance(1);
        expect(chipOf(rowOf('Command'), 'Voss').tagName).toBe('BUTTON');
        expect(chipOf(rowOf('Command'), 'Okonkwo').tagName).not.toBe('BUTTON');
        // A member of a unit somebody else leads is nobody this lead may move.
        expect(chipOf(rowOf('Command'), 'Rivera').tagName).not.toBe('BUTTON');
        // On a net they hear but do not lead, a lead's menu holds only Get their attention (their own unit's members).
        fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
        expect(screen.queryByTestId('menu-all-stations')).toBeNull();
        expect(screen.queryByTestId('menu-move-everyone')).toBeNull();
        expect(screen.getByTestId('menu-hail')).toBeInTheDocument();
        fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
        fireEvent.click(within(rowOf('2nd Recovery')).getByTestId('net-menu'));
        expect(screen.getByTestId('menu-all-stations')).toBeInTheDocument();
        expect(screen.queryByTestId('menu-move-everyone')).toBeNull();
        // Holding their unit's member lights the nets; holding anyone else's does not.
        fireEvent.click(chipOf(rowOf('Command'), 'Voss'));
        expect(screen.getAllByTestId('move-here')).toHaveLength(1);
        expect(within(rowOf('2nd Recovery')).getByTestId('move-here')).toBeInTheDocument();
    });

    it('a lead sitting in a unit they do not lead: no All stations on that unit\'s net', async () => {
        asDispatcher();
        h.units = [{ id: 5, name: '2nd Recovery', leaderId: VIEWER }, { id: 6, name: 'Bravo', leaderId: 42 }];
        h.board = boardLive([unitNet(6, 'Bravo')], [room('radio-unit-6', [4], ['Rivera'])], { scope: 'hear' });
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(rowOf('Bravo')).queryByTestId('net-menu')).toBeNull();
        expect(screen.queryByTestId('menu-all-stations')).toBeNull();
    });

    it('the viewer is never holdable and never offered a move of themselves', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        expect(chipOf(rowOf('Command'), 'Dispatcher').tagName).not.toBe('BUTTON');
    });
});

describe('the move: the click path and the drag path are one order', () => {
    it('a person held by a click, then Move here: painted at once, nothing sent for 3 s, then ONE order in the list form', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Moving Chen');
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Pick a net to move them to');
        // Not their net already, and never an operation's.
        expect(within(rowOf('Rescue 1')).queryByTestId('move-here')).toBeNull();
        expect(within(rowOf('OP THRESHER')).queryByTestId('move-here')).toBeNull();
        expect(rowOf('OP THRESHER').className).toContain('opacity-45');
        // Each target names its net for a screen reader (every target row has a Move here).
        expect(within(rowOf('Command')).getByRole('button', { name: 'Move here: Command' })).toBeInTheDocument();
        // A person off a net is no crew: the incidents take nothing from them.
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Moving Chen to Command');
        expect(within(rowOf('Command')).getByTestId('occupant-painted')).toHaveTextContent('Chen');
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        await advance(2_999);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        await advance(1);
        expect(h.moveManyToNet).toHaveBeenCalledTimes(1);
        expect(h.moveManyToNet).toHaveBeenCalledWith([7], 'radio-command');
    });

    it('the same person dragged onto the same net stages the very same order', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        dragStart(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.drop(rowOf('Command'));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Moving Chen to Command');
        await advance(3_000);
        expect(h.moveManyToNet.mock.calls).toEqual([[[7], 'radio-command']]);
    });

    it('a unit card works both ways too, and the drag of a person onto an incident is ignored', async () => {
        h.requests = [{ id: 'SR-ABC123', status: 'Submitted', urgency: 'Low', serviceType: 'Escort run', location: 'Olisar', createdAt: new Date().toISOString(), assignedMembers: [], assignedMemberIds: [], client: null } as unknown as HydratedServiceRequest];
        render(<DispatchCenterView />);
        await advance(1);
        dragStart(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        const voss = screen.getAllByTestId('unit-card').find((c) => within(c).queryByText('Voss')) as HTMLElement;
        fireEvent.click(voss);
        fireEvent.click(within(rowOf('Ops')).getByTestId('move-here'));
        await advance(3_000);
        dragStart(voss);
        fireEvent.drop(rowOf('Ops'));
        await advance(3_000);
        expect(h.moveManyToNet.mock.calls).toEqual([[[3], 'radio-ops'], [[3], 'radio-ops']]);
    });

    it('a drag let go outside every target ends there: the next thing dropped on a net or an incident stages nothing', async () => {
        h.requests = [ESCORT];
        h.addResponder.mockClear();
        render(<DispatchCenterView />);
        await advance(1);
        const chen = chipOf(rowOf('Rescue 1'), 'Chen');
        dragStart(chen);
        fireEvent.dragEnd(chen);
        // Later, something else (selected text, a link, a file) is dropped on a net, then on an incident.
        fireEvent.drop(rowOf('Command'));
        const voss = unitCard('Voss');
        dragStart(voss);
        fireEvent.dragEnd(voss);
        fireEvent.drop(screen.getByText('Escort run'));
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        await advance(3_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('our drags carry their own type; a drop without it stages nothing even when no dragend came back (the chip went under the drag)', async () => {
        h.requests = [ESCORT];
        h.addResponder.mockClear();
        render(<DispatchCenterView />);
        await advance(1);
        // A browser's DataTransfer: what setData is given, the drag's types list.
        const browserDrag = () => {
            const types: string[] = [];
            return { effectAllowed: 'none', types, setData: vi.fn((type: string) => { types.push(type); }) };
        };
        const chen = browserDrag();
        fireEvent.dragStart(chipOf(rowOf('Rescue 1'), 'Chen'), { dataTransfer: chen });
        expect(chen.setData).toHaveBeenCalledWith(MEMBER_DRAG_TYPE, '7');
        fireEvent.drop(rowOf('Command'), { dataTransfer: { types: ['text/plain'] } });
        fireEvent.dragStart(unitCard('Voss'), { dataTransfer: browserDrag() });
        fireEvent.drop(screen.getByText('Escort run'), { dataTransfer: { types: ['Files'] } });
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
        // One of ours lands as the same order the click path stages.
        fireEvent.dragStart(chipOf(rowOf('Rescue 1'), 'Chen'), { dataTransfer: browserDrag() });
        fireEvent.drop(rowOf('Command'), { dataTransfer: { types: [MEMBER_DRAG_TYPE] } });
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Moving Chen to Command');
        await advance(3_000);
        expect(h.moveManyToNet.mock.calls).toEqual([[[7], 'radio-command']]);
        expect(h.addResponder).not.toHaveBeenCalled();
    });

    it('a browser that will not carry the type still drags: its own drop goes by the record (and dragend still ends it)', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        const refusing = () => ({ effectAllowed: 'none', types: [] as string[], setData: () => { throw new Error('NotSupportedError'); } });
        fireEvent.dragStart(chipOf(rowOf('Rescue 1'), 'Chen'), { dataTransfer: refusing() });
        fireEvent.drop(rowOf('Command'), { dataTransfer: { types: [] } });
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Moving Chen to Command');
        await advance(3_000);
        expect(h.moveManyToNet.mock.calls).toEqual([[[7], 'radio-command']]);
    });

    it('Undo inside the window sends nothing and the paint goes', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        fireEvent.click(within(screen.getByTestId('assigned-strip')).getByRole('button', { name: 'Undo' }));
        expect(within(rowOf('Command')).queryByTestId('occupant-painted')).toBeNull();
        await advance(5_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
    });

    it('a page hide sends the order in its window with keepalive', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        act(() => { window.dispatchEvent(new Event('pagehide')); });
        expect(h.moveManyToNet).toHaveBeenCalledWith([7], 'radio-command', { keepalive: true });
    });

    it('Move everyone here: ONE order for the members the viewer may move — not the viewer, not the request\'s client', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(within(rowOf('Rescue 1')).getByTestId('net-menu'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Command' }));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Moving Chen and Adeyemi to Command');
        await advance(3_000);
        expect(h.moveManyToNet.mock.calls).toEqual([[[7, 8], 'radio-command']]);
    });
});

describe('the answer, said in the outcome strip', () => {
    const answerFor = async (outcome: CommsMoveResult['outcome']) => {
        h.moveManyToNet.mockImplementation(async (ids) => ids.map((id) => result(id, outcome)));
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        await advance(3_000);
        return screen.getByTestId('outcome-strip');
    };

    it.each([
        ['moved', "Moved Chen to Command. They're on duty."],
        ['asked', "Asked Chen to join Command. They're off duty."],
        ['invited', "Invited Chen to Command. They're not on voice."],
        ['refused', "Chen can't join that net, so they were not moved."],
    ] as const)('%s: "%s"', async (outcome, words) => {
        const strip = await answerFor(outcome);
        expect(strip).toHaveAttribute('role', 'status');
        expect(strip).toHaveTextContent(words);
        expect(within(strip).getAllByRole('listitem')).toHaveLength(1);
    });

    it('the paint ends on the answer, and the board is read again at once', async () => {
        await answerFor('moved');
        expect(within(rowOf('Command')).queryByTestId('occupant-painted')).toBeNull();
        expect(h.rpcAction.mock.calls.filter((c) => c[0] === 'comms:board')).toHaveLength(2);
    });

    it('an answer MyRSI sent that this page could not read: who it was for and "reload", never "not moved" (the order went)', async () => {
        h.moveManyToNet.mockRejectedValueOnce(Object.assign(new Error('MyRSI sent an answer this page could not read. Reload the page.'), { code: ANSWER_UNREADABLE_CODE }));
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        await advance(3_000);
        const strip = screen.getByTestId('outcome-strip');
        expect(strip).toHaveTextContent('Chen: MyRSI sent an answer this page could not read. Reload the page.');
        expect(strip.textContent).not.toMatch(/not moved|were not|was not/);
        expect(within(strip).getByRole('listitem')).toHaveAttribute('data-outcome', 'unread');
    });

    it('an order past 25 goes as several: a refusal they share is said once, failures apart each say who, and no line shares a key', async () => {
        const many = Array.from({ length: 30 }, (_, i) => 200 + i);
        h.allUsers = [...h.allUsers, ...many.map((id) => member(id, `M${id}`))];
        h.board = boardLive(NETS, [room('radio-command', many, many.map((id) => `M${id}`))]);
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            h.moveManyToNet.mockImplementation(async () => {
                throw Object.assign(new Error('You can move people only onto a net you can join. (ref: r-1)'), {
                    code: 'MOVE_REFUSED', body: { message: 'You can move people only onto a net you can join.' },
                });
            });
            render(<DispatchCenterView />);
            await advance(1);
            fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
            fireEvent.click(screen.getByRole('menuitem', { name: 'Ops' }));
            await advance(3_000);
            await advance(1);
            expect(h.moveManyToNet.mock.calls.map((c) => c[0].length)).toEqual([25, 5]);
            let strip = screen.getByTestId('outcome-strip');
            expect(within(strip).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['You can move people only onto a net you can join.']);
            fireEvent.click(within(strip).getByRole('button', { name: 'Dismiss' }));
            // Our own call failing for each chunk (a 503: nobody can say whether it went): each line names its own people.
            h.moveManyToNet.mockImplementation(async () => { throw Object.assign(new Error('HTTP 503 (ref: r-2)'), { status: 503, requestId: 'r-2' }); });
            fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
            fireEvent.click(screen.getByRole('menuitem', { name: 'Ops' }));
            await advance(3_000);
            await advance(1);
            strip = screen.getByTestId('outcome-strip');
            const lines = within(strip).getAllByRole('listitem').map((l) => l.textContent);
            expect(lines).toEqual([
                'M200, M201 and 23 more may or may not have been moved. Check the board. (ref: r-2)',
                'M225, M226 and 3 more may or may not have been moved. Check the board. (ref: r-2)',
            ]);
            expect(errors.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([]);
        } finally {
            errors.mockRestore();
        }
    });

    it('a whole order refused is said in the server\'s words, once, and dismissed by its reader', async () => {
        h.moveManyToNet.mockRejectedValueOnce(Object.assign(new Error('You can move people only onto a net you can join. (ref: r-1)'), {
            code: 'MOVE_REFUSED', body: { message: 'You can move people only onto a net you can join.' },
        }));
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        await advance(3_000);
        const strip = screen.getByTestId('outcome-strip');
        expect(strip).toHaveTextContent('You can move people only onto a net you can join.');
        expect(strip).not.toHaveTextContent('ref:');
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(within(strip).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByTestId('outcome-strip')).toBeNull();
    });
});

describe('Listen / Talk here drive the dock', () => {
    it('a net not in my radio: Listen listens, Talk here talks', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        const ops = rowOf('Ops');
        fireEvent.click(within(ops).getByTestId('net-listen'));
        expect(h.listenTo).toHaveBeenCalledWith({ room: 'radio-ops', name: 'Ops' });
        fireEvent.click(within(ops).getByTestId('net-talk'));
        expect(h.talkOn).toHaveBeenCalledWith({ room: 'radio-ops', name: 'Ops' });
        expect(within(ops).getByTestId('net-listen')).toHaveAttribute('aria-pressed', 'false');
    });

    it('in my radio: "Talking" on the hot net (pressed; pressing keeps it as a listened net), "Listening" on a listened one (pressing leaves it)', async () => {
        h.dockNets = [{ room: 'radio-command', name: 'Command', listen: 'talk' }, { room: 'radio-ops', name: 'Ops', listen: 'monitor' }];
        h.talkRoom = 'radio-command';
        render(<DispatchCenterView />);
        await advance(1);
        const talk = within(rowOf('Command')).getByTestId('net-talk');
        expect(talk).toHaveTextContent('Talking');
        expect(talk).toHaveAttribute('aria-pressed', 'true');
        expect(rowOf('Command')).toHaveAttribute('data-mine', 'talk');
        fireEvent.click(talk);
        expect(h.listenTo).toHaveBeenCalledWith({ room: 'radio-command', name: 'Command' });
        const listening = within(rowOf('Ops')).getByTestId('net-listen');
        expect(listening).toHaveTextContent('Listening');
        expect(listening).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(listening);
        expect(h.stopListening).toHaveBeenCalledWith('radio-ops');
    });
});

describe('written down: Open and Copy', () => {
    it('Copy puts the frequency and callsign on the clipboard; Open follows the join link; a Discord net has neither on the board', async () => {
        const writeText = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        render(<DispatchCenterView />);
        await advance(1);
        const flight = rowOf('Flight · in-game');
        expect(within(flight).getByTestId('net-subline')).toHaveTextContent('freq 122.8 · callsign DUSTOFF');
        expect(within(flight).queryByTestId('net-open')).toBeNull();
        await act(async () => { fireEvent.click(within(flight).getByTestId('net-copy')); });
        expect(writeText).toHaveBeenCalledWith('freq 122.8 · callsign DUSTOFF');
        expect(within(flight).getByTestId('net-copy')).toHaveTextContent('Copied');
        expect(within(rowOf('Wing TS')).getByTestId('net-open')).toHaveAttribute('href', 'ts3server://ts.example.org?port=9987');
        expect(within(rowOf('Hangar Bay')).queryByTestId('net-open')).toBeNull();
        expect(within(rowOf('Hangar Bay')).queryByTestId('net-copy')).toBeNull();
        // Written-down rows take no move and have no Listen / Talk.
        expect(within(flight).queryByTestId('net-listen')).toBeNull();
    });
});

describe('all stations from the board', () => {
    it('the menu opens the composer on that net, which states its reach first', async () => {
        render(<DispatchCenterView />);
        await advance(1);
        fireEvent.click(within(rowOf('Rescue 1')).getByTestId('net-menu'));
        await act(async () => { fireEvent.click(screen.getByTestId('menu-all-stations')); });
        expect(screen.getByTestId('all-stations-composer')).toHaveTextContent('All stations · Rescue 1');
        expect(h.callReach).toHaveBeenCalledWith('radio-req-SR-K3F9QZ');
    });
});
