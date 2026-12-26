import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent } from '@testing-library/react';
import React from 'react';
import type { BoardNet, CommsMoveResult, User } from '../types';
import { boardLive, opNet, requestNet, room, standingNet, writtenNet } from './fixtures/commsBoardFixture';

// =============================================================================
// The comms board on OPERATE › Comms for a comms manager without Dispatch
// =============================================================================
// The REAL RadioControlView, its REAL board (CommsManagerBoard over useCommsBoardActs, the hook Dispatch's board runs on)
// and its REAL poll (comms:board), the contexts stubbed and fake timers:
//   - comms:manage (radio:manage its alias) without request:dispatch, off the system Client ROLE ID: the board beside the
//     nets, every net (the manager's scope), a move through the window as ONE comms:move order, its answer and a refusal
//     said in place, All stations, Get their attention and Star Comms;
//   - never drawn, and never read, for whom the server's door refuses or who has it on Dispatch: a request:dispatch holder,
//     a Client, a viewer whose Client role cannot be placed, anyone without comms:manage. Hidden, never greyed.
// The Dispatch console's board is the same hook and is held by its own suites, unchanged (tests/commsBoard.test.tsx).

const VIEWER = 99;
const CLIENT_ROLE = 1;
const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const OP = '6a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const W1 = '8b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const COMMAND = standingNet('command', 'Command');
const OPS = standingNet('ops', 'Ops');
const RESCUE = requestNet('SR-K3F9QZ', 'Rescue 1', 9);
const THRESHER = opNet(OP, 'OP THRESHER');
const HANGAR = writtenNet(W1, 'discord_voice', 'Hangar Bay', { discordChannelId: '112233445566778899' });
const NETS: BoardNet[] = [COMMAND, OPS, HANGAR, RESCUE, THRESHER];
const ROOMS = () => [
    room('radio-command', [2, VIEWER], ['Okonkwo', 'Manager']),
    room('radio-req-SR-K3F9QZ', [7, 9], ['Chen', 'Mara Quell']),
];

const member = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', roleId: 2, isDuty: false, permissions: [], createdAt: '', ...over,
} as unknown as User);

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    viewerRoleId: 2 as number,
    orgMeta: {} as { clientRoleId?: number | null; features?: Record<string, unknown> },
    starCommsConfig: {} as unknown,
    allUsers: [] as User[],
    board: null as unknown,
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({})),
    moveManyToNet: vi.fn(async (_ids: readonly number[], _room: string, _opts?: unknown): Promise<unknown> => []),
    callReach: vi.fn(async () => 2),
    callNet: vi.fn(async () => ({ callId: 'x', reached: 2 })),
    // apiService.rpc answers the dispatcher's envelope round the handler's { reached } (api/services.ts), never the bare answer.
    hailRpc: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({ success: true, data: { reached: 1 } })),
    addToast: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpcAction, orgMeta: h.orgMeta }),
    useCommsNets: () => ({ moveManyToNet: h.moveManyToNet, callReach: h.callReach, callNet: h.callNet }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: h.allUsers, usersMeta: { cap: 10_000, returned: h.allUsers.length, saturated: false, oldestIncludedAt: null }, units: [] }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: h.starCommsConfig }) }));
vi.mock('../contexts/AuthContext', async () => {
    // The session's hasPermission reads the ladder: radio:manage satisfies comms:manage (its alias).
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({ currentUser: { id: VIEWER, name: 'Manager', roleId: h.viewerRoleId }, hasPermission: (p: string) => permissionSatisfied(h.permissions, p) }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(async () => undefined), talkOn: vi.fn(async () => undefined), stopListening: vi.fn() }),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: h.hailRpc } }));
// The Nets section and the Star Comms panel have their own tests; here they only have to be there, or not.
vi.mock('../components/views/tools/CommsNetsEditor', () => ({ default: () => <div data-testid="nets-editor-stub">NETS-EDITOR</div> }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => <div data-testid="starcomms-panel-stub" /> }));

const RadioControlView = (await import('../components/views/tools/RadioControlView')).default;
const { screenReachOf } = await import('../lib/support/screenReach');
type Reach = ReturnType<typeof screenReachOf>;
/** How tightly a report picture's class holds it (lib/support/screenReach.ts): uniform 0, one permission or relation 1, reporter-only 2. */
const tightness = (reach: Reach): number => (reach === 'uniform' ? 0 : reach === 'reporterOnly' ? 2 : 1);

const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const boardReads = () => h.rpcAction.mock.calls.filter((c) => c[0] === 'comms:board').length;
const board = () => screen.getByTestId('comms-board');
const rowOf = (name: string) => within(board()).getAllByTestId('net-row').find((r) => within(r).queryByTestId('net-name')?.textContent === name) as HTMLElement;
const chipOf = (row: HTMLElement, name: string) => within(row).getAllByText(name)[0].closest('[data-testid^="occupant"]') as HTMLElement;
const result = (targetUserId: number, outcome: CommsMoveResult['outcome']): CommsMoveResult => (outcome === 'refused'
    ? { targetUserId, outcome }
    : { targetUserId, outcome, moveId: `0f0f0f0f-0000-4000-8000-0000000000${String(targetUserId).padStart(2, '0')}`, expiresAt: LIVE_END });

/** Held by a click, Move here on Command, the window run out: the order has gone. */
const moveChenToCommand = async () => {
    fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
    fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
    await advance(3_000);
};

beforeEach(() => {
    vi.useFakeTimers();
    h.permissions = ['comms:manage'];
    h.viewerRoleId = 2;
    h.orgMeta = { clientRoleId: CLIENT_ROLE, features: {} };
    h.starCommsConfig = {};
    h.allUsers = [member(VIEWER, 'Manager'), member(2, 'Okonkwo'), member(7, 'Chen'), member(9, 'Mara Quell', { role: 'Client', roleId: CLIENT_ROLE } as Partial<User>)];
    h.board = boardLive(NETS, ROOMS());
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => (action === 'comms:board' ? h.board : {}));
    h.moveManyToNet.mockReset();
    h.moveManyToNet.mockImplementation(async (ids) => ids.map((id) => result(id, 'moved')));
    h.callReach.mockClear();
    h.hailRpc.mockClear();
    h.addToast.mockClear();
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('a comms manager without Dispatch runs the board on OPERATE › Comms', () => {
    it('comms:manage alone, off the Client role: the comms board beside the nets, read through comms:board, every net', async () => {
        render(<RadioControlView />);
        await advance(1);
        expect(boardReads()).toBe(1);
        expect(within(screen.getByTestId('comms-board-here')).getByTestId('comms-board')).toBeInTheDocument();
        expect(within(board()).getByRole('heading', { name: 'Comms board' })).toBeInTheDocument();
        expect(screen.getByTestId('nets-editor-stub')).toBeInTheDocument();
        // The manager's scope: every net, a request's net they are no party to among them, and no "Nets you can hear".
        expect(within(board()).getAllByTestId('net-name').map((n) => n.textContent)).toEqual(expect.arrayContaining(['Command', 'Ops', 'Rescue 1', 'OP THRESHER', 'Hangar Bay']));
        expect(screen.queryByTestId('comms-scope')).toBeNull();
        // The board is read again on its poll while the page is open.
        await advance(5_000);
        expect(boardReads()).toBeGreaterThan(1);
    });

    it('a report picture of Comms is held no looser than one of Dispatch while the board, an operation\'s net on it, is drawn here', async () => {
        render(<RadioControlView />);
        await advance(1);
        expect(within(screen.getByTestId('comms-board-here')).getByTestId('comms-board')).toBeInTheDocument();
        expect(rowOf('OP THRESHER')).toBeDefined();
        expect(tightness(screenReachOf('radio-control'))).toBeGreaterThanOrEqual(tightness(screenReachOf('dispatch')));
        expect(screenReachOf('radio-control')).toBe('reporterOnly');
    });

    it('the board sits above the nets below xl and beside them from xl, in a fixed track the nets editor fits beside', async () => {
        render(<RadioControlView />);
        await advance(1);
        const classesOf = (el: HTMLElement) => el.className.split(/\s+/).filter(Boolean);
        const layout = screen.getByTestId('comms-board-layout');
        const boardPanel = screen.getByTestId('comms-board-here');
        const nets = screen.getByTestId('comms-board-nets');
        expect(within(nets).getByTestId('nets-editor-stub')).toBeInTheDocument();
        // One column up to xl, the board first: no track or placement at sm, md or lg (at lg it squeezed the nets to ~200 px).
        expect(classesOf(layout)).toContain('grid-cols-1');
        for (const el of [layout, boardPanel, nets]) expect(classesOf(el).filter((c) => /^(sm|md|lg):(grid-cols|col-|row-)/.test(c))).toEqual([]);
        expect(boardPanel.compareDocumentPosition(nets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // From xl: the nets elastic, the board a fixed track that leaves the Standing table its 484 px row floor (RowTable: Net 5,
        // Carrier 8.25, Purpose 5, Order 7.5, gutters and gaps 4.5 rem) at 1280 beside the open 288 px sidebar, the page's two
        // 32 px gutters, the 24 px gap and a scrollbar.
        const track = /^xl:grid-cols-\[minmax\(0,1fr\)_(\d+)px\]$/.exec(classesOf(layout).find((c) => c.startsWith('xl:grid-cols-')) ?? '');
        expect(track).not.toBeNull();
        const boardPx = Number(track![1]);
        expect(1280 - 288 - 64 - 24 - 16 - boardPx).toBeGreaterThanOrEqual(30.25 * 16);
        expect(boardPx).toBeGreaterThanOrEqual(330);
        expect(classesOf(boardPanel)).toEqual(expect.arrayContaining(['xl:col-start-2', 'xl:row-start-1']));
        expect(classesOf(nets)).toEqual(expect.arrayContaining(['xl:col-start-1', 'xl:row-start-1']));
    });

    it('radio:manage alone (comms:manage\'s alias) has it too', async () => {
        h.permissions = ['radio:manage'];
        render(<RadioControlView />);
        await advance(1);
        expect(screen.getByTestId('comms-board')).toBeInTheDocument();
        expect(boardReads()).toBe(1);
    });

    it('a move: held by a click, Move here, painted in its window, then ONE comms:move order and its answer in the strip', async () => {
        render(<RadioControlView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Moving Chen');
        expect(screen.getByTestId('assign-strip')).toHaveTextContent('Pick a net to move them to');
        // Not their net already, and never an operation's.
        expect(within(rowOf('Rescue 1')).queryByTestId('move-here')).toBeNull();
        expect(within(rowOf('OP THRESHER')).queryByTestId('move-here')).toBeNull();
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        expect(screen.getByTestId('assigned-strip')).toHaveTextContent('Moving Chen to Command');
        expect(within(rowOf('Command')).getByTestId('occupant-painted')).toHaveTextContent('Chen');
        await advance(2_999);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        await advance(1);
        expect(h.moveManyToNet.mock.calls).toEqual([[[7], 'radio-command']]);
        await advance(0);
        expect(screen.getByTestId('outcome-strip')).toHaveTextContent("Moved Chen to Command. They're on duty.");
        expect(screen.queryByTestId('assigned-strip')).toBeNull();
    });

    it('Undo inside the window sends nothing', async () => {
        render(<RadioControlView />);
        await advance(1);
        fireEvent.click(chipOf(rowOf('Rescue 1'), 'Chen'));
        fireEvent.click(within(rowOf('Command')).getByTestId('move-here'));
        fireEvent.click(within(screen.getByTestId('assigned-strip')).getByRole('button', { name: 'Undo' }));
        await advance(5_000);
        expect(h.moveManyToNet).not.toHaveBeenCalled();
        expect(screen.queryByTestId('outcome-strip')).toBeNull();
    });

    it('a refusal is said in place, in the server\'s words, and dismissed by its reader', async () => {
        h.moveManyToNet.mockRejectedValueOnce(Object.assign(new Error('You can move people only onto a net you can join. (ref: r-1)'), {
            code: 'MOVE_REFUSED', body: { message: 'You can move people only onto a net you can join.' },
        }));
        render(<RadioControlView />);
        await advance(1);
        await moveChenToCommand();
        const strip = screen.getByTestId('outcome-strip');
        expect(strip).toHaveTextContent('You can move people only onto a net you can join.');
        expect(strip).not.toHaveTextContent('ref:');
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(within(strip).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByTestId('outcome-strip')).toBeNull();
    });

    it('a person the server would not move is said by name in the strip, never claimed as moved', async () => {
        h.moveManyToNet.mockImplementation(async (ids) => ids.map((id) => result(id, 'refused')));
        render(<RadioControlView />);
        await advance(1);
        await moveChenToCommand();
        expect(screen.getByTestId('outcome-strip')).toHaveTextContent("Chen can't join that net, so they were not moved.");
        expect(screen.getByTestId('outcome-strip')).not.toHaveTextContent(/Moved Chen/);
    });

    it('All stations: the row menu opens the composer on that net, which counts its reach first', async () => {
        render(<RadioControlView />);
        await advance(1);
        fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
        await act(async () => { fireEvent.click(screen.getByTestId('menu-all-stations')); });
        expect(screen.getByTestId('all-stations-composer')).toHaveTextContent('All stations · Command');
        expect(h.callReach).toHaveBeenCalledWith('radio-command');
    });

    it('Get their attention: one comms:hail naming the member and the net', async () => {
        render(<RadioControlView />);
        await advance(1);
        fireEvent.click(within(rowOf('Command')).getByTestId('net-menu'));
        await act(async () => { fireEvent.click(within(screen.getByTestId('menu-hail')).getByText('Chen')); });
        expect(h.hailRpc.mock.calls).toEqual([['comms:hail', { targetUserId: 7, roomName: 'radio-command' }]]);
        expect(h.addToast.mock.calls[0][0]).toBe('Chen knows you want them on Command');
    });

    it('Star Comms sits on the board with the module on, its provider chosen and its shard set up', async () => {
        h.orgMeta = { clientRoleId: CLIENT_ROLE, features: { starcomms: { enabled: true, provider: 'starcomms' } } };
        h.starCommsConfig = { configured: true };
        render(<RadioControlView />);
        await advance(1);
        expect(within(board()).getByTestId('starcomms-panel-stub')).toBeInTheDocument();
    });
});

describe('never drawn or read for whom the door refuses; a Dispatch holder keeps it on Dispatch', () => {
    it.each([
        ['a comms manager with request:dispatch (the board is on Dispatch)', () => { h.permissions = ['comms:manage', 'request:dispatch']; }],
        ['a Client holding comms:manage', () => { h.viewerRoleId = CLIENT_ROLE; }],
        ['a viewer whose Client role cannot be placed', () => { h.orgMeta = { clientRoleId: null, features: {} }; }],
        ['a boot that carried no Client role at all', () => { h.orgMeta = { features: {} }; }],
        ['a member without comms:manage', () => { h.permissions = ['radio:status']; }],
    ])('%s: no board, no comms:board read, the nets as before', async (_label, arrange) => {
        arrange();
        render(<RadioControlView />);
        await advance(60_000);
        expect(screen.queryByTestId('comms-board')).toBeNull();
        expect(screen.queryByTestId('comms-board-here')).toBeNull();
        expect(boardReads()).toBe(0);
        expect(screen.getByTestId('nets-editor-stub')).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Move here|All stations|Comms board/);
    });
});
