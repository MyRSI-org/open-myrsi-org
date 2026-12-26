import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import React from 'react';
import type { CarrierFailure } from '../types';
import { boardDown, boardLive, boardUnconfigured, room, standingNet, unitNet } from './fixtures/commsBoardFixture';
import { expectPageScrolls } from './helpers/pageScroll';

// =============================================================================
// OPERATE › Comms after the console
// =============================================================================
// The live picture moved to the Dispatch board (tests/commsBoard.test.tsx, tests/voiceOccupancyDispatch.test.tsx).
// What this page is now, executed against the REAL view:
//   - the nets editor and nothing live: no console, no rows of people, no occupancy figures, and NO LiveKit read
//     while it is open (radio:status has no new caller; the page polls nothing), for a viewer whose board is on
//     Dispatch.
//   - the kit module header: the glyph, the title, its two acts, and no chip or sentence over it;
//   - Drop everyone ("Reboot Net" renamed and demoted, 19d): for a comms manager only (radio:manage its alias), hidden otherwise. Its confirm names how
//     many are connected ONLY from a LIVE reading taken as it opens — the board's own read, asked only by a viewer it admits (Dispatch, or a comms
//     manager off the Client role) — and otherwise says what it does with no number (never a guessed or stale count). Confirmed, it is radio:reboot;
//     cancelled, nothing is sent.

const DISPATCH = standingNet('ch1', 'Command');

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({})),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o: unknown) => true),
    board: null as unknown,
    orgMeta: undefined as unknown,
}));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 99, name: 'Dispatcher' }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }) };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
// The Nets section has its own tests (tests/commsNetsEditor.test.tsx); here it only has to be there.
vi.mock('../components/views/tools/CommsNetsEditor', () => ({ default: () => <div data-testid="nets-editor-stub">NETS-EDITOR</div> }));
// The board a comms manager without Dispatch has here has its own tests (tests/commsBoardOnComms.test.tsx).
vi.mock('../components/views/tools/CommsManagerBoard', () => ({ default: ({ children }: { children: React.ReactNode }) => <div data-testid="manager-board-stub">{children}</div> }));

const RadioControlView = (await import('../components/views/tools/RadioControlView')).default;

const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };
const actions = () => h.rpcAction.mock.calls.map((c) => c[0]);
const drop = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Drop everyone/ })); }); await settle(); };
const confirmMessage = () => (h.confirm.mock.calls.at(-1)?.[0] as { message: string } | undefined)?.message;

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.perms = new Set(['comms:manage', 'request:dispatch']);
    h.orgMeta = undefined;
    // A room the board does not list is not counted (the board's landing keeps only its rows' rooms).
    h.board = boardLive([DISPATCH, unitNet(3, 'Alpha')], [room('radio-ch1', ['1', '2'], ['Ann', 'Bob']), room('radio-unit-3', ['3'], ['Cid']), room('radio-elsewhere', ['4'], ['Dee'])]);
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'comms:board') return h.board;
        if (action === 'radio:reboot') return { success: true, count: 2 };
        return {};
    });
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.addToast.mockClear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the page is the nets, and nothing live', () => {
    it('the editor under the kit header, and no console: no rows, no figures, and nothing read from LiveKit while it is open', async () => {
        render(<RadioControlView />);
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(screen.getByTestId('nets-editor-stub')).toBeInTheDocument();
        const bar = document.querySelector('[data-module-header]') as HTMLElement;
        expect(within(bar).getByRole('heading', { level: 1, name: 'Comms' })).toBeInTheDocument();
        expect(bar.querySelector('[data-module-glyph]')).not.toBeNull();
        // No chip, and no sentence that explains the page.
        expect(document.body.textContent).not.toMatch(/MODULE|Set up the nets/);
        expectPageScrolls(bar.parentElement as Element, screen.getByTestId('nets-editor-stub'));
        expect(actions()).toEqual([]);
        expect(screen.queryAllByTestId('row-count')).toEqual([]);
        expect(screen.queryByRole('tab', { name: /console/i })).toBeNull();
        expect(document.body.textContent).not.toMatch(/Operators Online|Frequency Clear|Hide empty|on the nets|Monitoring/);
    });
});

describe('Drop everyone', () => {
    it('is busy from the press until the question is answered and the drop is done: one press, one ask', async () => {
        let answer: (v: boolean) => void = () => undefined;
        h.confirm.mockImplementationOnce(() => new Promise<boolean>((r) => { answer = r; }));
        render(<RadioControlView />);
        const button = () => screen.getByRole('button', { name: /Drop everyone/ });
        expect(button()).not.toHaveAttribute('aria-busy');
        await drop();
        expect(button()).toHaveAttribute('aria-busy', 'true');
        fireEvent.click(button());
        await settle();
        expect(h.confirm).toHaveBeenCalledTimes(1);
        await act(async () => { answer(false); });
        await settle();
        expect(button()).not.toHaveAttribute('aria-busy');
        expect(actions()).not.toContain('radio:reboot');
    });

    it('a live reading: the confirm names how many are on the org\'s LiveKit nets now; confirmed, it is radio:reboot', async () => {
        render(<RadioControlView />);
        await drop();
        expect(actions()).toEqual(['comms:board', 'radio:reboot']);
        expect(h.confirm).toHaveBeenCalledWith({
            title: 'Drop everyone and clear all nets?',
            message: "Everyone on the org's LiveKit nets is disconnected (3 now). Use it for stuck sessions.",
            confirmText: 'Drop everyone',
            variant: 'danger',
        });
        expect(h.addToast).toHaveBeenCalledWith('Everyone was dropped', null, '', { variant: 'success', description: '2 nets were cleared.' });
    });

    it.each([
        ['LiveKit unavailable', () => boardDown([DISPATCH], 'unreachable' as CarrierFailure)],
        ['LiveKit not set up', () => boardUnconfigured([DISPATCH])],
        ['an answer that is not the board\'s', () => ({ activeChannels: [] })],
    ])('%s: no number in the confirm', async (_label, answer) => {
        h.board = answer();
        render(<RadioControlView />);
        await drop();
        expect(confirmMessage()).toBe("Everyone on the org's LiveKit nets is disconnected. Use it for stuck sessions.");
        expect(confirmMessage()).not.toMatch(/\d/);
    });

    it('the read failing: no number, and the drop still offered', async () => {
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'comms:board') throw Object.assign(new Error('HTTP 503'), { status: 503 });
            return { success: true, count: 1 };
        });
        render(<RadioControlView />);
        await drop();
        expect(confirmMessage()).toBe("Everyone on the org's LiveKit nets is disconnected. Use it for stuck sessions.");
        expect(actions()).toEqual(['comms:board', 'radio:reboot']);
        expect(h.addToast).toHaveBeenCalledWith('Everyone was dropped', null, '', { variant: 'success', description: '1 net was cleared.' });
    });

    it('a comms manager without Dispatch, off the Client role: the board is theirs here, so the number is its live reading', async () => {
        h.perms = new Set(['comms:manage']);
        h.orgMeta = { clientRoleId: 1 };
        render(<RadioControlView />);
        expect(screen.getByTestId('manager-board-stub')).toBeInTheDocument();
        await drop();
        expect(actions()).toEqual(['comms:board', 'radio:reboot']);
        expect(confirmMessage()).toBe("Everyone on the org's LiveKit nets is disconnected (3 now). Use it for stuck sessions.");
    });

    it('one the board\'s door refuses (no Dispatch, the Client role not carried): never asked (no refusal for a number), and no number', async () => {
        h.perms = new Set(['comms:manage']);
        render(<RadioControlView />);
        expect(screen.queryByTestId('manager-board-stub')).toBeNull();
        await drop();
        expect(actions()).toEqual(['radio:reboot']);
        expect(confirmMessage()).not.toMatch(/now\)/);
    });

    it('cancelled: nothing is sent', async () => {
        h.confirm.mockResolvedValue(false);
        render(<RadioControlView />);
        await drop();
        expect(actions()).toEqual(['comms:board']);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('refused: said, and nothing claims anybody was dropped', async () => {
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'comms:board') return h.board;
            throw Object.assign(new Error('Too fast (ref: r-1)'), { code: 'RATE_LIMITED', body: { message: 'Too fast' } });
        });
        render(<RadioControlView />);
        await drop();
        expect(h.addToast).toHaveBeenCalledWith('Nobody was dropped', null, '', { variant: 'error', description: 'Too fast' });
    });

    it('radio:manage alone (comms:manage\'s alias) still has it; without either it is not on the page', async () => {
        h.perms = new Set(['radio:manage']);
        render(<RadioControlView />);
        expect(screen.getByRole('button', { name: /Drop everyone/ })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['request:dispatch']);
        render(<RadioControlView />);
        expect(screen.queryByRole('button', { name: /Drop everyone/ })).toBeNull();
        expect(document.body.textContent).not.toMatch(/Drop everyone|Reboot/);
    });
});
