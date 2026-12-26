import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import type { BoardNet, User } from '../types';

// =============================================================================
// Get their attention in a net row's menu, for the holders of comms:hail's door (the move's; comms:manage anyone, a lead
// their own units' members, never themselves, never a request's client), its reach stated before it is sent, and the
// answer's reach said after. Not on an operation's net (016). And the board's way into the comms log, only where the screen
// hands it one.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn<(action: string, payload: unknown) => Promise<unknown>>(),
    toast: vi.fn<(...a: unknown[]) => void>(),
}));

vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc } }));
vi.mock('../components/shared/comms/AllStationsComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));
vi.mock('../components/shared/ui', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../components/shared/ui')>();
    return { ...actual, MemberChip: ({ userId }: { userId: number }) => <span data-testid="member-chip">{`member ${userId}`}</span> };
});

const { parseCommsBoardRead } = await import('../lib/commsVoice');
const { boardRows, hailableFor } = await import('../components/views/operations/dispatch/commsBoardModel');
const { commsBoardView } = await import('../hooks/useCommsBoard');
const CommsBoard = (await import('../components/views/operations/dispatch/CommsBoard')).default;
const { useHail } = await import('../components/views/operations/dispatch/useHail');
const { standingNet, unitNet, opNet, requestNet, room, boardLive } = await import('./fixtures/commsBoardFixture');

const NOW = Date.parse('2026-11-21T10:00:00.000Z');
const OP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REQ = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const COMMAND = standingNet('command', 'Command');
const UNIT3 = unitNet(3, 'Second Squadron');
const OPNET = opNet(OP, 'Op Night Owl');
const REQNET = requestNet(REQ, 'Request SR-4172', 21);
const NETS: BoardNet[] = [COMMAND, UNIT3, OPNET, REQNET];
const member = (id: number, name: string, unit: number | null) => ({ id, name, permissions: [], unit: unit === null ? null : { id: unit } }) as unknown as User;
const USERS = new Map<string, User>([
    ['5', member(5, 'Adeyemi', 4)], ['7', member(7, 'Okonkwo', 3)], ['9', member(9, 'Chen', 3)], ['11', member(11, 'Voss', 4)],
    ['21', member(21, 'A client', null)], ['99', member(99, 'Me', 3)],
]);
const ROOMS = [
    room('radio-command', [5, 99], ['Adeyemi', 'Me']),
    room('radio-unit-3', [9, 7], ['Chen', 'Okonkwo']),
    room(`op-radio-${OP}`, [11], ['Voss']),
    room(`radio-req-${REQ}`, [21], ['A client']),
];
const MANAGER = { manager: true, ledUnitIds: [] as number[], viewerId: 99 };
const LEAD = { manager: false, ledUnitIds: [3], viewerId: 99 };
const NOBODY = { manager: false, ledUnitIds: [] as number[], viewerId: 99 };

/** The board as DispatchCenterView mounts it: the hail is the screen's write (useHail), handed in. */
type BoardProps = React.ComponentProps<typeof CommsBoard>;
const WithHail: React.FC<Omit<BoardProps, 'onHail'> & { hail: boolean }> = ({ hail, ...props }) => {
    const onHail = useHail();
    return <CommsBoard {...props} {...(hail ? { onHail } : {})} />;
};

function draw(powers: typeof MANAGER, onOpenLog?: () => void, hail = true) {
    const read = parseCommsBoardRead(boardLive(NETS, ROOMS, { asOf: new Date(NOW).toISOString() }))!;
    const view = commsBoardView({ status: 'answered', read, receivedAt: NOW } as never, NOW);
    const rows = boardRows(read.nets, { live: true, activeChannels: ROOMS }, USERS);
    render(<WithHail
        hail={hail}
        view={view} refreshing={false} onRefresh={() => undefined} rows={rows} rosterComplete powers={powers}
        showStarComms={false} prefs={{ timezone: 'UTC', dateFormat: 'de_24h' } as never} heldUserId={null} gesture={false} isTarget={() => false}
        dropAllowed={() => false} onMoveHere={() => undefined} onDropOnRow={() => undefined} onPersonGrab={() => undefined}
        onPersonDragStart={() => undefined} onPersonDragEnd={() => undefined} onMoveEveryone={() => undefined} paintsByRoom={new Map()}
        {...(onOpenLog ? { onOpenLog } : {})}
    />);
    return rows;
}

const rowOf = (roomName: string) => document.querySelector(`[data-testid="net-row"][data-room="${roomName}"]`) as HTMLElement;
const openMenu = (roomName: string) => fireEvent.click(within(rowOf(roomName)).getByTestId('net-menu'));
const hailNames = () => [...within(screen.getByTestId('menu-hail')).getAllByRole('menuitem')].map((b) => b.textContent);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.rpc.mockReset();
    // apiService.rpc's real answer: the dispatcher's envelope round the handler's { reached } (api/services.ts).
    h.rpc.mockImplementation(async () => ({ success: true, data: { reached: 1 } }));
    h.toast.mockReset();
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('Get their attention: who may be named', () => {
    it('a comms manager: this net\'s people first, then the other nets\', never themselves, never a request\'s client', () => {
        draw(MANAGER);
        openMenu('radio-command');
        expect(hailNames()).toEqual(['member 5', 'member 9', 'member 7', 'member 11']);
    });

    it('its reach is stated before it is sent', () => {
        draw(MANAGER);
        openMenu('radio-command');
        expect(screen.getByTestId('hail-reach')).toHaveTextContent('Only the one you pick is told, with your name and Command.');
    });

    it('a lead: only their own unit\'s members, wherever they are on the board', () => {
        draw(LEAD);
        openMenu('radio-command');
        expect(hailNames()).toEqual(['member 9', 'member 7']);
    });

    it('a board with no hail handed in offers none (the screen owns the write)', () => {
        draw(LEAD, undefined, false);
        expect(within(rowOf('radio-command')).queryByTestId('net-menu')).toBeNull();
    });

    it('nobody with the door: no menu on the row at all (hidden, never greyed)', () => {
        draw(NOBODY);
        expect(within(rowOf('radio-command')).queryByTestId('net-menu')).toBeNull();
    });

    it('an operation\'s net and a request\'s net take no hail (a move lands on neither)', () => {
        const rows = boardRows(NETS, { live: true, activeChannels: ROOMS }, USERS);
        const op = rows.livekit.find((r) => r.net.room === `op-radio-${OP}`)!;
        expect(hailableFor(op, rows, MANAGER)).toEqual([]);
        const command = rows.livekit.find((r) => r.net.room === 'radio-command')!;
        expect(hailableFor(command, rows, MANAGER).map((u) => u.id)).toEqual([5, 9, 7, 11]);
    });
});

describe('Get their attention: sending it', () => {
    it('one comms:hail naming the member and the net\'s room; the toast says who was told and that nobody else was', async () => {
        draw(MANAGER);
        openMenu('radio-command');
        fireEvent.click(within(screen.getByTestId('menu-hail')).getByText('member 9'));
        await waitFor(() => expect(h.toast).toHaveBeenCalled());
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('comms:hail', { targetUserId: 9, roomName: 'radio-command' });
        expect(h.toast.mock.calls[0][0]).toBe('Chen knows you want them on Command');
        expect(h.toast.mock.calls[0][3]).toMatchObject({ variant: 'success', description: 'Nobody else was told.' });
    });

    it('a refusal is said in the server\'s words; an answer that is not one person is never claimed as sent', async () => {
        h.rpc.mockImplementation(async () => { throw Object.assign(new Error('They can\'t hear that net.'), { code: 'denied' }); });
        draw(MANAGER);
        openMenu('radio-command');
        fireEvent.click(within(screen.getByTestId('menu-hail')).getByText('member 5'));
        await waitFor(() => expect(h.toast).toHaveBeenCalled());
        expect(h.toast.mock.calls[0][0]).toBe('They can\'t hear that net.');
        expect(h.toast.mock.calls[0][3]).toMatchObject({ variant: 'error' });

        cleanup();
        h.toast.mockReset();
        h.rpc.mockImplementation(async () => ({ success: true, data: { reached: 3 } }));
        draw(MANAGER);
        openMenu('radio-command');
        fireEvent.click(within(screen.getByTestId('menu-hail')).getByText('member 5'));
        await waitFor(() => expect(h.toast).toHaveBeenCalled());
        expect(h.toast.mock.calls[0][3]).toMatchObject({ variant: 'warning' });
        expect(String(h.toast.mock.calls[0][0])).not.toMatch(/knows you want them/);
    });
});

describe('the board\'s way into the comms log', () => {
    it('Log opens it where the screen hands the board a way there, and is absent where it does not', () => {
        const open = vi.fn();
        draw(MANAGER, open);
        fireEvent.click(screen.getByTestId('open-comms-log'));
        expect(open).toHaveBeenCalledTimes(1);
        cleanup();
        draw(MANAGER);
        expect(screen.queryByTestId('open-comms-log')).toBeNull();
    });
});
