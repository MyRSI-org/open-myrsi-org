import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { OperationLiveStatus, type HydratedOperation } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';
import { lastLookKey } from '../components/views/operations/run/runModel';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { liveBodyOf } from '../components/views/operations/run/runModel';
import { closed, iso, MIN, NOW, participant, thresher, T_START } from './fixtures/opShellFixtures';

// =============================================================================
// Live
// =============================================================================
// One strip for everyone on a live operation (clock, op status, phase, the op net, and for anyone on the roster,
// seated or not, their own status and Ready), the board as the body, then the panels for who is looking: the wall for
// the staff and the RUN deputies, the HUD for anyone on the roster (a seat is optional now), and for someone not on
// the operation yet, what they missed and the open seats above the board. Closed, it reads back.

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    dutyMode: 'off' as 'off' | 'on',
    shifts: {} as Record<number, unknown>,
    myShift: null as unknown,
    rpc: vi.fn(async (_action?: string, _payload?: unknown) => null as unknown),
    confirm: vi.fn(async () => true),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ starCommsConfig: null, radioConfig: null }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops, useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ dutyMode: h.dutyMode, shiftFor: (id: number) => h.shifts[id] ?? null, myShift: h.myShift, members: [] }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: ({ layout }: { layout?: string }) => <div data-testid="op-radio-mock" data-layout={layout ?? 'card'} /> }));
vi.mock('../components/eam/EamComposer', () => ({ default: ({ open, operationId }: { open: boolean; operationId?: string }) => (open ? <div data-testid="eam-composer" data-op={operationId} /> : null) }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => <div data-testid="ledger-payout" /> }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: ({ canManage }: { canManage: boolean }) => <div data-testid="tactical-board" data-manage={canManage ? 'yes' : 'no'} /> }));
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: ({ mode }: { mode: string }) => <div data-testid="seat-board" data-mode={mode} /> }));

const { default: RunPhase } = await import('../components/views/operations/run/RunPhase');

const MEMBER = { staff: false, deputy: false, onRoster: true };
const OFF = { staff: false, deputy: false, onRoster: false };
const STAFF = { staff: true, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: true };

beforeEach(() => {
    h.perms = new Set(['operations:view']);
    h.dutyMode = 'off';
    h.shifts = {};
    h.myShift = null;
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => null);
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    const ok = () => vi.fn(async () => undefined);
    h.ops = {
        readOperationNow: ok(), nudge: vi.fn(async (_op: string, ids: number[]) => ({ nudged: ids })),
        resetOperationReadiness: ok(), setElementStatus: ok(), advancePhase: ok(), updateOperationStatus: ok(),
        addOperationTimelineEntry: ok(), issueOrder: ok(),
    };
    try { window.localStorage.clear(); } catch { /* none */ }
});
afterEach(() => { cleanup(); });

function run(op: HydratedOperation, meId: number) {
    const onGoTo = vi.fn();
    render(<RunPhase operation={op} abilities={abilitiesOf(op, { id: meId, organizationId: 'org-1' })} timeZone="UTC" onGoTo={onGoTo} />);
    return { onGoTo };
}
const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the role picks the body', () => {
    it('the staff and the deputies get the wall; anyone on the roster the HUD, seated or not; only someone off it the join card', () => {
        run(thresher({ viewer: STAFF }), 1);
        expect(screen.getByTestId('commander-wall')).toBeInTheDocument();
        expect(screen.queryByTestId('member-hud')).toBeNull();
        cleanup();
        run(thresher({ viewer: DEPUTY }), 10);
        expect(screen.getByTestId('commander-wall')).toBeInTheDocument();
        cleanup();
        run(thresher({ viewer: MEMBER }), 2);
        expect(screen.getByTestId('member-hud')).toHaveAttribute('data-seated');
        cleanup();
        // Tam (10) is on the roster without a seat. He gets the HUD, never "Joining 42 minutes late".
        run(thresher({ viewer: MEMBER }), 10);
        expect(screen.getByTestId('member-hud')).not.toHaveAttribute('data-seated');
        expect(screen.queryByTestId('late-join')).toBeNull();
        cleanup();
        run(thresher({ viewer: OFF }), 12);
        expect(screen.getByTestId('late-join')).toBeInTheDocument();
        expect(screen.queryByTestId('member-hud')).toBeNull();
    });

    it('liveBodyOf: the rule on its own', () => {
        expect(liveBodyOf({ runStaff: true, onRoster: false })).toBe('wall');
        expect(liveBodyOf({ runStaff: true, onRoster: true })).toBe('wall');
        expect(liveBodyOf({ runStaff: false, onRoster: true })).toBe('hud');
        expect(liveBodyOf({ runStaff: false, onRoster: false })).toBe('join');
    });

    // Direction B: the old wall / HUD switch is gone. A run staff member on the roster reads their own job at the top of the
    // Desk's middle column, beside the wall's readiness and log; off the roster, the wall alone.
    it('a run staff member on the roster reads their own job on the Desk, seated or not; off the roster, the wall alone', () => {
        run(thresher({ viewer: STAFF }), 2);
        const desk = screen.getByTestId('commander-wall');
        expect(within(desk).getByTestId('hud-job-text')).toHaveTextContent('Screen the salvage hull to Port Olisar.');
        expect(within(desk).getByTestId('wall-readiness')).toBeInTheDocument();
        expect(within(desk.querySelector('[data-desk-col="job"]') as HTMLElement).getByTestId('hud-job')).toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: 'Your HUD' })).toBeNull();
        cleanup();
        // Rhea (1) is on the roster without a seat: her job too.
        run(thresher({ viewer: STAFF }), 1);
        expect(screen.getByTestId('hud-job')).toBeInTheDocument();
        cleanup();
        run(thresher({ viewer: { staff: true, deputy: false, onRoster: false } }), 4);
        expect(screen.queryByTestId('hud-job')).toBeNull();
        expect(screen.getByTestId('wall-readiness')).toBeInTheDocument();
    });

    it('after close: the board as it was left (nobody draws) and the log as it ran, and the way to the debrief', async () => {
        const { onGoTo } = run(closed({ viewer: STAFF }), 1);
        expect(screen.getByTestId('run-closed')).toBeInTheDocument();
        expect(await screen.findByTestId('tactical-board')).toHaveAttribute('data-manage', 'no');
        expect(screen.getByTestId('wall-log')).toHaveTextContent('Stay inside 2km, call contacts.');
        expect(screen.queryByTestId('log-post')).toBeNull();
        expect(screen.queryByTestId('live-strip')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Open the debrief/ }));
        expect(onGoTo).toHaveBeenCalledWith('debrief');
    });
});

describe('the strip: what everyone on a live operation reads first', () => {
    it('the clock, the phase and the op net for everyone, even off the roster', () => {
        run(thresher({ viewer: OFF }), 12);
        const strip = screen.getByTestId('live-strip');
        expect(within(strip).getByTestId('live-clock')).toBeInTheDocument();
        expect(within(strip).getByTestId('live-phase')).toHaveTextContent('Phase 2 of 4');
        expect(within(strip).getByTestId('live-phase')).toHaveTextContent('Escort leg to Olisar');
        expect(within(strip).getByTestId('op-radio-mock')).toHaveAttribute('data-layout', 'bar');
        expect(within(strip).getByTestId('live-op-status')).toHaveTextContent('Op status · Engaged');
        // Not on the roster: no status or ready of their own; nobody but run staff advances.
        expect(within(strip).queryByTestId('live-mine')).toBeNull();
        expect(within(strip).queryByTestId('live-advance')).toBeNull();
    });

    it('your status and Ready for anyone on the roster, seated or not; each writes', async () => {
        const op = thresher({ viewer: MEMBER });
        run(op, 10);
        const mine = screen.getByTestId('live-mine');
        const group = within(mine).getByRole('radiogroup', { name: 'Your status' });
        expect(within(group).getAllByRole('radio')).toHaveLength(6);
        fireEvent.click(within(group).getByRole('radio', { name: 'Holding' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_participant_live_status', { operationId: op.id, liveStatus: 'Holding' }));
        await waitFor(() => expect(h.ops.readOperationNow).toHaveBeenCalledWith(op.id));
        const ready = screen.getByTestId('live-ready');
        expect(ready).toHaveAttribute('aria-pressed', 'false');
        expect(ready).toHaveTextContent('I’m ready');
        fireEvent.click(ready);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:toggle_ready', { operationId: op.id }));
        cleanup();
        run(op, 3);
        expect(screen.getByTestId('live-ready')).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('live-ready')).toHaveTextContent('You’re ready');
    });

    it('the run staff set the op status and advance the phase; a member reads them', async () => {
        const op = thresher({ viewer: DEPUTY });
        run(op, 10);
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Operation status' })).getByRole('radio', { name: 'Holding' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_live_status', { operationId: op.id, liveStatus: 'Holding' }));
        fireEvent.click(screen.getByTestId('live-advance'));
        expect(screen.getByTestId('live-advance')).toHaveTextContent('Advance to 3');
        await waitFor(() => expect(h.ops.advancePhase).toHaveBeenCalledWith(op.id));
        cleanup();
        run(thresher({ viewer: MEMBER }), 2);
        expect(screen.queryByRole('radiogroup', { name: 'Operation status' })).toBeNull();
        expect(screen.queryByTestId('live-advance')).toBeNull();
    });
});

// Direction B with the owner's changes: the board is secondary. The Desk is the default and holds no board; the Board is its
// own view, one press away, with every gate it had.
describe('the Desk, and the Board one press away', () => {
    const showBoard = () => fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Board' }));

    it('the Desk is the default for everyone, with no board on it and nothing of the board loaded', () => {
        for (const [viewer, me] of [[STAFF, 1], [DEPUTY, 10], [MEMBER, 2], [OFF, 12]] as const) {
            run(thresher({ viewer }), me);
            expect(screen.getByTestId('run-phase')).toHaveAttribute('data-show', 'desk');
            expect(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Desk' })).toHaveAttribute('aria-checked', 'true');
            expect(screen.queryByTestId('board-host-live')).toBeNull();
            expect(screen.queryByTestId('tactical-board')).toBeNull();
            // The board's home on Live is the switch.
            expect(document.querySelector('[data-op-home="board"]')).not.toBeNull();
            cleanup();
        }
    });

    const desk = () => screen.getByTestId('run-phase').querySelector('[data-desk]') as HTMLElement;

    it('the switch shows the board in the Desk\'s place: the staff and a deputy draw on it; a member and someone off the roster read it', async () => {
        for (const [viewer, me, manage] of [[STAFF, 1, 'yes'], [DEPUTY, 10, 'yes'], [MEMBER, 2, 'no'], [OFF, 12, 'no']] as const) {
            run(thresher({ viewer }), me);
            showBoard();
            expect(await screen.findByTestId('tactical-board')).toHaveAttribute('data-manage', manage);
            // The Desk is kept, out of sight; the board is the one home of the board while it shows.
            expect(desk()).not.toBeVisible();
            const board = screen.getByTestId('board-host-live');
            expect(follows(screen.getByTestId('live-strip'), board)).toBe(true);
            expect(document.querySelectorAll('[data-op-home="board"]')).toHaveLength(1);
            // Back to the Desk: the board is gone (it holds its own stream, never off screen).
            fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Desk' }));
            expect(screen.queryByTestId('board-host-live')).toBeNull();
            expect(desk()).toBeVisible();
            cleanup();
        }
    });

    // A mark moved while the Desk showed reaches nobody another way, so the Board asks for the detail as it opens.
    it('showing the Board reads the detail again first, so its marks and the count are current', () => {
        const asked: string[] = [];
        const hear = (e: Event) => asked.push((e as CustomEvent<{ operationId: string }>).detail.operationId);
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, hear);
        try {
            const op = thresher({ viewer: MEMBER });
            run(op, 2);
            expect(asked).toEqual([]);
            showBoard();
            expect(asked).toEqual([op.id]);
            fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Desk' }));
            expect(asked).toEqual([op.id]);
        } finally {
            window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, hear);
        }
    });

    // The Desk stays mounted while the Board or a panel fills the view.
    it('a line half typed in the log survives the Board and a panel, and so does the log\'s filter', () => {
        run(thresher({ viewer: DEPUTY }), 10);
        const box = () => within(screen.getByTestId('log-post')).getByRole('textbox');
        fireEvent.change(box(), { target: { value: 'Contact bearing 040, two light fighters' } });
        fireEvent.click(within(screen.getByTestId('wall-log')).getByRole('button', { name: 'Orders 2' }));
        showBoard();
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Desk' }));
        expect(box()).toHaveValue('Contact bearing 040, two light fighters');
        fireEvent.click(screen.getByTestId('wall-seat'));
        fireEvent.click(within(screen.getByTestId('seat-drawer')).getByRole('button', { name: 'Done' }));
        expect(box()).toHaveValue('Contact bearing 040, two light fighters');
        expect(within(screen.getByTestId('wall-log')).getByRole('button', { name: 'Orders 2' })).toHaveAttribute('aria-pressed', 'true');
    });

    // The fit holds only where the Desk has two columns, and inside it each column scrolls as one.
    it('the fit and the second column turn on together (one column is never fitted), and each column scrolls as one', () => {
        run(thresher({ viewer: STAFF }), 1);
        const FIT = '@min-[51rem]/live:lg:[@media(min-height:40rem)]:';
        const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);
        expect(classes(screen.getByTestId('run-phase-frame'))).toContain('@container/live');
        // Every class that lets Live's column shrink to the screen carries the two-column condition, and the 40rem height.
        for (const el of [screen.getByTestId('run-phase'), screen.getByTestId('live-view'), desk()]) {
            const fitted = classes(el).filter((c) => /min-h-0|flex-1|grid-rows/.test(c) && c.includes('[@media'));
            expect(fitted.length).toBeGreaterThan(0);
            for (const c of fitted) expect(c.startsWith(FIT)).toBe(true);
        }
        expect(classes(desk())).toContain('@min-[51rem]/live:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]');
        // Each column scrolls as one; nothing inside it is a scroll box of its own.
        for (const col of ['watch', 'rest', 'job', 'log']) {
            expect(classes(desk().querySelector(`[data-desk-col="${col}"]`))).toContain(`${FIT}overflow-y-auto`);
        }
        const inner = Array.from(desk().querySelectorAll('[data-desk-col] *')).filter((el) => /overflow-y-auto|max-h-/.test(el.getAttribute('class') ?? ''));
        expect(inner.filter((el) => !el.closest('[role="dialog"]') && !el.matches('[data-desk-col]'))).toEqual([]);
    });

    it('the switch counts the board\'s marks, and says nothing when it has none or they could not be read', () => {
        run(thresher({ viewer: MEMBER, boardElements: [{ id: 1 }, { id: 2 }, { id: 3 }] } as Partial<HydratedOperation>), 2);
        expect(screen.getByTestId('live-board-marks')).toHaveTextContent('3 marks');
        cleanup();
        run(thresher({ viewer: MEMBER, boardElements: [] } as Partial<HydratedOperation>), 2);
        expect(screen.queryByTestId('live-board-marks')).toBeNull();
        cleanup();
        run(thresher({ viewer: MEMBER, boardElements: [{ id: 1 }], boardElementsUnavailable: true } as Partial<HydratedOperation>), 2);
        expect(screen.queryByTestId('live-board-marks')).toBeNull();
    });
});

describe('the Command bar and the You bar (direction B)', () => {
    it('the Command bar is the run staff\'s: the staff and a live deputy, never a plain participant or someone off the roster', () => {
        for (const [viewer, me, shows] of [[STAFF, 1, true], [DEPUTY, 10, true], [MEMBER, 2, false], [OFF, 12, false]] as const) {
            run(thresher({ viewer }), me);
            if (shows) {
                const bar = screen.getByTestId('command-bar');
                expect(within(bar).getByTestId('live-advance')).toBeInTheDocument();
                expect(within(bar).getByRole('radiogroup', { name: 'Operation status' })).toBeInTheDocument();
                expect(within(bar).getByRole('button', { name: 'Issue an order' })).toBeInTheDocument();
                expect(within(bar).getByRole('button', { name: 'Broadcast' })).toBeInTheDocument();
                expect(within(bar).getByTestId('wall-seat')).toBeInTheDocument();
                // It comes first, above the strip.
                expect(follows(bar, screen.getByTestId('live-strip'))).toBe(true);
            } else {
                expect(screen.queryByTestId('command-bar')).toBeNull();
                expect(screen.queryByRole('button', { name: 'Issue an order' })).toBeNull();
                expect(screen.queryByRole('button', { name: 'Broadcast' })).toBeNull();
            }
            cleanup();
        }
    });

    it('Close is the Command bar\'s when the shell hands it in, beside the phase', () => {
        const op = thresher({ viewer: DEPUTY });
        render(<RunPhase operation={op} abilities={abilitiesOf(op, { id: 10, organizationId: 'org-1' })} timeZone="UTC" onGoTo={vi.fn()} close={<button type="button">Close</button>} />);
        expect(within(screen.getByTestId('command-close')).getByRole('button', { name: 'Close' })).toBeInTheDocument();
        expect(within(screen.getByTestId('command-bar')).getByTestId('command-close')).toBeInTheDocument();
    });

    it('the You bar is for anyone on the roster, seated or not; someone off it gets the join card and no You bar', () => {
        for (const [viewer, me] of [[MEMBER, 2], [MEMBER, 10], [STAFF, 1], [DEPUTY, 10]] as const) {
            run(thresher({ viewer }), me);
            const you = screen.getByTestId('you-bar');
            expect(within(you).getByTestId('live-ready')).toBeInTheDocument();
            expect(within(you).getByRole('radiogroup', { name: 'Your status' })).toBeInTheDocument();
            expect(within(you).getByTestId('op-radio-mock')).toHaveAttribute('data-layout', 'bar');
            // It comes last, after the view.
            expect(follows(screen.getByTestId('live-view'), you)).toBe(true);
            cleanup();
        }
        run(thresher({ viewer: OFF }), 12);
        expect(screen.queryByTestId('you-bar')).toBeNull();
        expect(screen.queryByTestId('live-ready')).toBeNull();
        expect(screen.getByTestId('late-join')).toBeInTheDocument();
        // Off the roster the op net stays in the strip.
        expect(within(screen.getByTestId('live-strip')).getByTestId('op-radio-mock')).toBeInTheDocument();
    });

    it('your seat and Stand down sit in the You bar; Stand down asks, then gives the seat up', async () => {
        h.ops.releaseSeat = vi.fn(async () => ({ left: true }));
        const op = thresher({ viewer: MEMBER });
        run(op, 2);
        const you = screen.getByTestId('you-bar');
        expect(within(you).getByTestId('you-seat')).toHaveTextContent('Vanduul-Bait · Seat 1 · Pilot');
        expect(within(you).queryByTestId('you-take-seat')).toBeNull();
        fireEvent.click(within(you).getByTestId('you-stand-down'));
        await waitFor(() => expect(h.ops.releaseSeat).toHaveBeenCalledWith(op.id));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stand down?' }));
    });

    it('Issue an order opens its dialog from the Command bar and files the order under its heading', async () => {
        const op = thresher({ viewer: DEPUTY });
        run(op, 10);
        fireEvent.click(screen.getByTestId('command-order'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: /The order/ }), { target: { value: 'Break left, all elements.' } });
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Under' }), { target: { value: 'command' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Issue the order' }));
        await waitFor(() => expect(h.ops.issueOrder).toHaveBeenCalledWith(op.id, 'command', 'Break left, all elements.'));
        expect(await screen.findByText('Order logged.')).toBeInTheDocument();
    });
});

describe('the member HUD (1c)', () => {
    it('your job right now: your open task in the open phase, read and never ticked here', () => {
        run(thresher({ viewer: MEMBER }), 2);
        const job = screen.getByTestId('hud-job');
        expect(screen.getByTestId('hud-job-text')).toHaveAttribute('data-source', 'task');
        expect(screen.getByTestId('hud-job-text')).toHaveTextContent('Screen the salvage hull to Port Olisar.');
        expect(within(job).queryByRole('checkbox')).toBeNull();
        // The rules of engagement moved to the strip, for everyone (direction B).
        expect(job).not.toHaveTextContent('Return fire only.');
        expect(screen.getByTestId('live-roe')).toHaveTextContent('ROE');
        expect(screen.getByTestId('live-roe')).toHaveTextContent('Return fire only.');
        expect(screen.queryByRole('radio', { name: 'The wall' })).toBeNull();
        expect(screen.getByTestId('hud-last-order')).toHaveTextContent('“Stay inside 2km, call contacts.”');
    });

    it('without a task it is the open phase\'s words; with nothing written it says so, inventing nothing', () => {
        run(thresher({ viewer: MEMBER }), 3);
        expect(screen.getByTestId('hud-job-text')).toHaveTextContent('Hold the screen around the hull.');
        cleanup();
        run(thresher({ viewer: MEMBER, phases: [], tasks: [], description: '' }), 3);
        expect(screen.getByTestId('hud-job-text')).toHaveTextContent('Command hasn’t written a job yet.');
    });

    it('the tiles: seat, net, phase, commander, element', () => {
        run(thresher({ viewer: MEMBER }), 2);
        expect(screen.getByTestId('tile-seat')).toHaveTextContent('Seat 1 · Pilot');
        expect(screen.getByTestId('tile-net')).toHaveTextContent('OPS-THRESHER');
        expect(screen.getByTestId('tile-phase')).toHaveTextContent('2 of 4');
        expect(screen.getByTestId('tile-commander')).toHaveTextContent('Rhea Voss');
        expect(screen.getByTestId('tile-element')).toHaveTextContent('Vanduul-Bait');
        expect(screen.queryByTestId('tile-shift')).toBeNull();
        expect(screen.queryByTestId('you-take-seat')).toBeNull();
    });

    // Direction B: Take a seat moved from the HUD's seat tile to the You bar; the seat board opens in the Desk's place.
    it('on the roster without a seat: No seat, and the You bar\'s Take a seat opens the seat board (it closes once seated)', () => {
        const op = thresher({ viewer: MEMBER });
        const { rerender } = render(<RunPhase operation={op} abilities={abilitiesOf(op, { id: 10, organizationId: 'org-1' })} timeZone="UTC" onGoTo={vi.fn()} />);
        expect(screen.getByTestId('tile-seat')).toHaveTextContent('No seat');
        expect(within(screen.getByTestId('tile-seat')).queryByRole('button')).toBeNull();
        expect(within(screen.getByTestId('you-bar')).getByTestId('you-seat')).toHaveTextContent('No seat');
        fireEvent.click(screen.getByTestId('you-take-seat'));
        expect(screen.getByTestId('member-hud')).not.toBeVisible();
        expect(within(screen.getByTestId('seat-drawer')).getByTestId('seat-board')).toHaveAttribute('data-mode', 'live');
        // A panel of Live, not a dialog over it: its heading takes the focus.
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('heading', { name: 'Take a seat' })).toHaveFocus();
        // The detail read lands with Tam in Nightjar's open seat: the drawer has done its job.
        const seated = thresher({
            viewer: MEMBER,
            shipSlots: (op.shipSlots ?? []).map((s) => (s.id === 23 ? { ...s, assignments: [{ id: 999, operationId: 'op', slotId: 23, userId: 10, status: 'assigned', createdAt: iso(NOW) }] } : s)),
        } as Partial<HydratedOperation>);
        rerender(<RunPhase operation={seated} abilities={abilitiesOf(seated, { id: 10, organizationId: 'org-1' })} timeZone="UTC" onGoTo={vi.fn()} />);
        expect(screen.queryByTestId('seat-drawer')).toBeNull();
        expect(screen.getByTestId('tile-seat')).toHaveTextContent('Seat 3 · Turret');
    });

    it('seats the detail could not read: the HUD and the wall say so, never "No seat"', () => {
        const blind = thresher({ viewer: MEMBER, seatsUnavailable: true, shipSlots: [] } as Partial<HydratedOperation>);
        run(blind, 3);
        expect(screen.getByTestId('tile-seat')).toHaveTextContent('Couldn’t read');
        expect(screen.getByTestId('tile-seat')).not.toHaveTextContent('No seat');
        expect(screen.getByTestId('tile-element')).toHaveTextContent('Couldn’t read');
        expect(screen.queryByTestId('you-take-seat')).toBeNull();
        expect(screen.getByTestId('you-seat')).toHaveTextContent('Seat unknown');
        cleanup();
        run(thresher({ viewer: STAFF, seatsUnavailable: true, shipSlots: [] } as Partial<HydratedOperation>), 1);
        for (const row of screen.getAllByTestId('readiness-row')) expect(row).not.toHaveTextContent('No seat');
    });

    it('a lapsed shift reads as such, and the seat is held', () => {
        h.dutyMode = 'on';
        h.myShift = { id: 's', userId: 3, startedAt: iso(NOW - 200 * MIN), endsAt: iso(NOW - 6 * MIN), endedAt: null, state: 'lapsed' };
        run(thresher({ viewer: MEMBER }), 3);
        expect(screen.getByTestId('tile-shift')).toHaveTextContent('Lapsed · seat held');
        expect(screen.getByTestId('tile-seat')).toHaveTextContent('Seat 2 · Turret');
    });

    // A run staff member on the roster had What changed behind the old Your HUD; the ops log keeps its "N new".
    it('a run staff member on the roster keeps what is new since they last looked on the ops log; off the roster, nothing is marked', () => {
        window.localStorage.setItem(lastLookKey(thresher().id), String(T_START + 30 * MIN));
        run(thresher({ viewer: STAFF }), 2);
        expect(screen.getByTestId('wall-log-new')).toHaveTextContent('3 new');
        expect(screen.getByTestId('wall-log').querySelectorAll('[data-fresh]').length).toBeGreaterThan(0);
        cleanup();
        run(thresher({ viewer: { staff: true, deputy: false, onRoster: false } }), 4);
        expect(screen.queryByTestId('wall-log-new')).toBeNull();
        expect(screen.getByTestId('wall-log').querySelectorAll('[data-fresh]')).toHaveLength(0);
    });

    // HudCrew draws nothing then, so the Desk draws no first column for it.
    it('a member with no crew and no formation has no empty first column', () => {
        run(thresher({ viewer: MEMBER, shipSlots: [] } as Partial<HydratedOperation>), 10);
        expect(document.querySelector('[data-desk-col="watch"]')).toBeNull();
        expect(screen.getByTestId('member-hud').className.split(/\s+/)).toContain('@min-[63rem]/live:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]');
        cleanup();
        run(thresher({ viewer: MEMBER }), 10);
        expect(document.querySelector('[data-desk-col="watch"]')).not.toBeNull();
    });

    it('what changed since you last looked: the new lines marked, the money left out', () => {
        window.localStorage.setItem(lastLookKey(thresher().id), String(T_START + 30 * MIN));
        run(thresher({ viewer: MEMBER }), 2);
        const changed = screen.getByTestId('what-changed');
        expect(screen.getByTestId('what-changed-new')).toHaveTextContent('3 new');
        expect(changed).not.toHaveTextContent('1000 aUEC');
        expect(changed.querySelectorAll('[data-fresh]')).toHaveLength(3);
    });

    it('your crew and the formation at a glance; the formation for an unseated member too', () => {
        run(thresher({ viewer: MEMBER }), 2);
        const crew = screen.getByTestId('hud-crew');
        expect(crew).toHaveTextContent('Your crew · Vanduul-Bait');
        expect(crew).toHaveTextContent('You · Seat 1 · Pilot');
        expect(crew).toHaveTextContent('Mira Sovik');
        expect(crew).toHaveTextContent('Seat 3 · Turret · open');
        const formation = screen.getByTestId('hud-formation');
        expect(formation).toHaveTextContent('Vanduul-Bait');
        expect(formation).toHaveTextContent('2 aboard · 2 ready');
        expect(formation).toHaveTextContent('Nightjar');
        expect(formation).toHaveTextContent('No status');
        cleanup();
        run(thresher({ viewer: MEMBER }), 10);
        expect(screen.queryByTestId('hud-crew')).toBeNull();
        expect(screen.getByTestId('hud-formation')).toHaveTextContent('Vanduul-Bait');
        expect(screen.getByTestId('what-changed')).toBeInTheDocument();
    });
});

describe('the commander wall (1d)', () => {
    it('readiness worst first: not ready, then ready, seated or not; a nudge on every row but the ready', async () => {
        const op = thresher({ viewer: STAFF });
        run(op, 1);
        const rows = screen.getAllByTestId('readiness-row');
        expect(rows.map((r) => r.getAttribute('data-word'))).toEqual(['Not ready', 'Not ready', 'Not ready', 'Ready', 'Ready', 'Ready']);
        // Tam (10) has no seat: his row says so where a seat would be, and he is not ready like anyone else.
        expect(rows[2]).toHaveTextContent('Tam Corrin');
        expect(rows[2]).toHaveTextContent('No seat');
        expect(within(screen.getByTestId('wall-readiness')).getByText('50%')).toBeInTheDocument();
        expect(within(rows[4]).queryByRole('button', { name: /^Nudge/ })).toBeNull();
        fireEvent.click(within(rows[0]).getByRole('button', { name: 'Nudge Lena Brandt' }));
        await waitFor(() => expect(h.ops.nudge).toHaveBeenCalledWith(op.id, [9]));
        expect(await screen.findByText('Nudged Lena Brandt.')).toBeInTheDocument();
    });

    it('with duty on, a lapsed shift reads Lapsed and keeps its seat', () => {
        h.dutyMode = 'on';
        h.shifts = { 7: { id: 's', userId: 7, startedAt: iso(NOW - 200 * MIN), endsAt: iso(NOW - 6 * MIN), endedAt: null, state: 'lapsed' } };
        run(thresher({ viewer: STAFF }), 1);
        const lapsed = screen.getAllByTestId('readiness-row').find((r) => r.getAttribute('data-word') === 'Lapsed') as HTMLElement;
        expect(lapsed).toHaveTextContent('Odis Vane');
        expect(lapsed).toHaveTextContent('Shift ran out 6 min ago · seat held');
        expect(lapsed).toHaveTextContent('Nightjar · Seat 2 · Turret');
    });

    it('nudging everyone not ready says how many first, then nudges them, never the viewer', async () => {
        const op = thresher({ viewer: STAFF, participants: [participant(1), participant(9), participant(7), participant(10), participant(2, { isReady: true })] });
        run(op, 1);
        const mine = screen.getAllByTestId('readiness-row').find((r) => r.textContent?.includes('Rhea Voss')) as HTMLElement;
        expect(mine.getAttribute('data-word')).toBe('Not ready');
        expect(within(mine).queryByRole('button', { name: /^Nudge/ })).toBeNull();
        fireEvent.click(screen.getByTestId('nudge-all'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Nudge 3' }));
        await waitFor(() => expect(h.ops.nudge).toHaveBeenCalledWith(op.id, [9, 7, 10]));
    });

    it('with only the viewer not ready there is nobody to nudge: no "Nudge everyone"', () => {
        const op = thresher({ viewer: STAFF, participants: [participant(1), participant(2, { isReady: true }), participant(3, { isReady: true })] });
        run(op, 1);
        expect(screen.getByTestId('wall-readiness')).toHaveTextContent('1 not ready');
        expect(screen.queryByTestId('nudge-all')).toBeNull();
    });

    it('a broadcast states its reach (the roster minus who declined) and is sent by its own call', async () => {
        const op = thresher({ viewer: DEPUTY, participants: [participant(1), participant(2, { isReady: true }), participant(3, { rsvpStatus: 'Declined' })] });
        run(op, 10);
        fireEvent.click(screen.getByRole('button', { name: 'Broadcast' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Two contacts on the six' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Send to 2' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:broadcast_alert', { operationId: op.id, message: 'Two contacts on the six' }));
    });

    it('the emergency message is there only for those who may send one, and it carries the op', () => {
        run(thresher({ viewer: STAFF }), 1);
        expect(screen.queryByTestId('wall-eam')).toBeNull();
        cleanup();
        h.perms.add('admin:broadcast:eam');
        const op = thresher({ viewer: STAFF });
        run(op, 1);
        fireEvent.click(screen.getByTestId('wall-eam'));
        expect(screen.getByTestId('eam-composer')).toHaveAttribute('data-op', op.id);
    });

    it('each element\'s live status; pressing an element\'s status again clears it', async () => {
        const op = thresher({ viewer: STAFF });
        run(op, 1);
        const nightjar = screen.getByRole('radiogroup', { name: 'Nightjar: status' });
        fireEvent.click(within(nightjar).getByRole('radio', { name: 'Regrouping' }));
        await waitFor(() => expect(h.ops.setElementStatus).toHaveBeenCalledWith(op.id, 30, 'Regrouping'));
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Vanduul-Bait: status' })).getByRole('radio', { name: 'Engaged' }));
        await waitFor(() => expect(h.ops.setElementStatus).toHaveBeenCalledWith(op.id, 20, null));
    });

    it('the phases are listed in the Desk\'s middle column; no Close of the wall\'s own (the shell hands its one in)', () => {
        run(thresher({ viewer: DEPUTY }), 10);
        const phases = screen.getByTestId('wall-phases');
        expect(phases.closest('[data-desk-col="job"]')).not.toBeNull();
        expect(screen.queryByTestId('command-close')).toBeNull();
        expect(within(phases).getAllByRole('listitem')).toHaveLength(4);
        expect(phases).toHaveTextContent('Running');
        expect(screen.queryByRole('button', { name: 'Close the operation' })).toBeNull();
        expect(within(phases).queryByRole('button')).toBeNull();
    });

    it('Seat someone opens the seat board for a late arrival, as a panel of the wall that Done closes', () => {
        run(thresher({ viewer: DEPUTY }), 10);
        fireEvent.click(screen.getByTestId('wall-seat'));
        expect(screen.queryByRole('dialog')).toBeNull();
        const drawer = screen.getByRole('region', { name: 'Seat someone' });
        expect(within(drawer).getByTestId('seat-board')).toHaveAttribute('data-mode', 'live');
        fireEvent.click(within(drawer).getByRole('button', { name: 'Done' }));
        expect(screen.queryByRole('region', { name: 'Seat someone' })).toBeNull();
    });

    // Direction B: the order is the Command bar's (its dialog, below); the log's box logs a line.
    it('the log filters to the orders; the wall logs a line, and its box issues no order', async () => {
        const op = thresher({ viewer: STAFF });
        run(op, 1);
        const log = screen.getByTestId('wall-log');
        fireEvent.click(within(log).getByRole('button', { name: 'Orders 2' }));
        expect(log.querySelectorAll('li[data-kind]')).toHaveLength(2);
        expect(log).not.toHaveTextContent('Waypoint 3 reached.');
        const post = within(log).getByTestId('log-post');
        expect(within(post).queryByRole('combobox')).toBeNull();
        expect(within(post).queryByRole('button', { name: 'Issue an order' })).toBeNull();
        fireEvent.change(within(post).getByRole('textbox'), { target: { value: 'Break left, all elements.' } });
        fireEvent.click(within(post).getByRole('button', { name: 'Log' }));
        await waitFor(() => expect(h.ops.addOperationTimelineEntry).toHaveBeenCalledWith(op.id, 'Break left, all elements.'));
        expect(h.ops.issueOrder).not.toHaveBeenCalled();
    });

    it('the ledger rides the Command bar only on an op that tracks aUEC, and opens in the Desk\'s place', () => {
        run(thresher({ viewer: DEPUTY }), 10);
        expect(document.querySelector('[data-op-home="ledger"]')).not.toBeNull();
        const opener = screen.getByRole('button', { name: 'Open the ledger' });
        opener.focus();
        fireEvent.click(opener);
        expect(within(screen.getByTestId('live-ledger')).getByTestId('ledger-payout')).toBeInTheDocument();
        expect(screen.getByTestId('commander-wall')).not.toBeVisible();
        // The switch says neither while a panel fills the view.
        for (const r of within(screen.getByRole('radiogroup', { name: 'Show' })).getAllByRole('radio')) expect(r).toHaveAttribute('aria-checked', 'false');
        const done = within(screen.getByTestId('live-ledger')).getByRole('button', { name: 'Done' });
        done.focus();
        fireEvent.click(done);
        expect(screen.getByTestId('commander-wall')).toBeVisible();
        // Done hands the focus back to what opened it.
        expect(screen.getByTestId('command-ledger')).toHaveFocus();
        cleanup();
        run(thresher({ viewer: STAFF, tracksUec: false }), 1);
        expect(document.querySelector('[data-op-home="ledger"]')).toBeNull();
    });
});

// What is pressed on the strip shows at the press and stands until the read after the write.
describe('the strip paints, then settles', () => {
    const strip = (op: HydratedOperation, meId = 10) => <RunPhase operation={op} abilities={abilitiesOf(op, { id: meId, organizationId: 'org-1' })} timeZone="UTC" onGoTo={vi.fn()} />;
    const held = () => { let land!: () => void; const p = new Promise<void>((res) => { land = () => res(); }); return { p, land: () => land() }; };
    const ready = () => screen.getByTestId('live-ready');
    const mineOf = (name: string) => within(screen.getByRole('radiogroup', { name: 'Your status' })).getByRole('radio', { name });

    it('Ready: at once, and a second press is held until the answer AND the read after it; two fast taps send one act', async () => {
        const op = thresher({ viewer: MEMBER });
        const answer = held();
        const read = held();
        h.rpc.mockImplementation(async (a) => { if (a === 'operation:toggle_ready') await answer.p; return null; });
        h.ops.readOperationNow = vi.fn(() => read.p);
        const toggles = () => h.rpc.mock.calls.filter((c: unknown[]) => c[0] === 'operation:toggle_ready').length;
        render(strip(op));
        act(() => { ready().click(); ready().click(); });
        expect(ready()).toHaveAttribute('aria-pressed', 'true');
        expect(ready()).toBeDisabled();
        fireEvent.click(ready());
        await act(async () => { await Promise.resolve(); });
        expect(toggles()).toBe(1);
        await act(async () => { answer.land(); await Promise.resolve(); await Promise.resolve(); });
        // The server has answered; the row is still the old read's, so the press stays held and painted.
        expect(ready()).toHaveAttribute('aria-pressed', 'true');
        expect(ready()).toBeDisabled();
        await act(async () => { read.land(); await Promise.resolve(); });
        await waitFor(() => expect(ready()).not.toBeDisabled());
        expect(toggles()).toBe(1);
    });

    it('your status, then Ready: the status\'s row read landing first never takes Ready back', async () => {
        const op = thresher({ viewer: MEMBER });
        const reads: Array<() => void> = [];
        h.ops.readOperationNow = vi.fn(() => new Promise<void>((res) => { reads.push(() => res()); }));
        const { rerender } = render(strip(op));
        await act(async () => { fireEvent.click(mineOf('Holding')); });
        await act(async () => { fireEvent.click(ready()); });
        expect(reads).toHaveLength(2);
        // The status's read: asked for before Ready was written.
        const holding = op.participants.map((p) => (p.userId === 10 ? { ...p, liveStatus: OperationLiveStatus.Holding } : p));
        await act(async () => { rerender(strip({ ...op, participants: holding })); reads[0]!(); await Promise.resolve(); });
        expect(ready()).toHaveAttribute('aria-pressed', 'true');
        expect(mineOf('Holding')).toHaveAttribute('aria-checked', 'true');
        await act(async () => { rerender(strip({ ...op, participants: holding.map((p) => (p.userId === 10 ? { ...p, isReady: true } : p)) })); reads[1]!(); await Promise.resolve(); });
        expect(ready()).toHaveAttribute('aria-pressed', 'true');
        await waitFor(() => expect(ready()).not.toBeDisabled());
    });

    it('a read that fails never leaves Ready held', async () => {
        h.ops.readOperationNow = vi.fn(async () => undefined);
        render(strip(thresher({ viewer: MEMBER })));
        await act(async () => { fireEvent.click(ready()); });
        await waitFor(() => expect(ready()).not.toBeDisabled());
    });

    it('a refused Ready goes back and says the server\'s words', async () => {
        h.rpc.mockImplementation(async (a) => { if (a === 'operation:toggle_ready') throw new Error('The operation has closed.'); return null; });
        render(strip(thresher({ viewer: MEMBER })));
        await act(async () => { fireEvent.click(ready()); });
        expect(ready()).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByTestId('you-bar')).toHaveTextContent('The operation has closed.');
        await waitFor(() => expect(ready()).not.toBeDisabled());
    });

    it('your status: at once, through a detail read that lands first, until the row\'s own read; never past it', async () => {
        const op = thresher({ viewer: { ...MEMBER } });
        const { rerender } = render(strip(op));
        await act(async () => { fireEvent.click(mineOf('Holding')); });
        expect(mineOf('Holding')).toHaveAttribute('aria-checked', 'true');
        expect(mineOf('Holding')).not.toBeDisabled();
        rerender(strip({ ...op, viewer: { ...MEMBER } }));
        expect(mineOf('Holding')).toHaveAttribute('aria-checked', 'true');
        rerender(strip({ ...op, participants: op.participants.map((p) => (p.userId === 10 ? { ...p, liveStatus: OperationLiveStatus.Engaged } : p)) }));
        expect(mineOf('Engaged')).toHaveAttribute('aria-checked', 'true');
        expect(mineOf('Holding')).toHaveAttribute('aria-checked', 'false');
    });

    it('the op status: at once, through a list row that lands first, until the detail read', async () => {
        const op = thresher({ viewer: { ...STAFF } });
        const { rerender } = render(strip(op, 1));
        const word = (name: string) => within(screen.getByRole('radiogroup', { name: 'Operation status' })).getByRole('radio', { name });
        await act(async () => { fireEvent.click(word('Holding')); });
        expect(word('Holding')).toHaveAttribute('aria-checked', 'true');
        rerender(strip({ ...op, participants: [...op.participants] }, 1));
        expect(word('Holding')).toHaveAttribute('aria-checked', 'true');
        rerender(strip({ ...op, viewer: { ...STAFF }, liveStatus: OperationLiveStatus.Engaged }, 1));
        expect(word('Engaged')).toHaveAttribute('aria-checked', 'true');
    });

    it('a press belongs to its operation: the next one opened is never drawn with it', async () => {
        const answer = held();
        h.rpc.mockImplementation(async (a) => { if (a === 'operation:update_participant_live_status') await answer.p; return null; });
        const op = thresher({ viewer: { ...MEMBER } });
        const { rerender } = render(strip(op));
        act(() => { mineOf('Holding').click(); });
        expect(mineOf('Holding')).toHaveAttribute('aria-checked', 'true');
        rerender(strip({ ...op, id: '99999999-0000-4000-8000-000000000001', participants: [...op.participants] }));
        expect(mineOf('Holding')).toHaveAttribute('aria-checked', 'false');
        await act(async () => { answer.land(); await Promise.resolve(); });
    });

    it('the phase advance is not painted: the old phase stands and its button waits until the server has answered', async () => {
        const answer = held();
        h.ops.advancePhase = vi.fn(() => answer.p);
        render(strip(thresher({ viewer: STAFF }), 1));
        const press = () => screen.getByTestId('live-advance');
        fireEvent.click(press());
        fireEvent.click(press());
        expect(h.ops.advancePhase).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('live-phase')).toHaveTextContent('Phase 2 of 4');
        await act(async () => { answer.land(); await Promise.resolve(); });
    });
});

describe('the 390 layout (1e; direction B on a phone)', () => {
    // jsdom draws no layout: the frames are the owner's to look at. What the DOM holds is the phone's reading order and its looks:
    // the Command bar under the tabs, the strip, the job, the tiles and what changed, then the crew, and the You bar a compact strip.
    const had = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    const phone = () => Object.defineProperty(window, 'matchMedia', {
        configurable: true, writable: true,
        value: (q: string) => ({ matches: q === '(max-width: 39.99rem)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined }),
    });
    afterEach(() => {
        if (had) Object.defineProperty(window, 'matchMedia', had);
        else delete (window as { matchMedia?: unknown }).matchMedia;
    });

    it('a member: the job, the tiles and what changed before the crew; the You bar is the compact strip with Ready, status and the net', () => {
        phone();
        h.dutyMode = 'on';
        h.myShift = { id: 's', userId: 2, startedAt: iso(NOW - 60 * MIN), endsAt: iso(NOW + 120 * MIN), endedAt: null, state: 'available' };
        run(thresher({ viewer: MEMBER }), 2);
        const job = screen.getByTestId('hud-job-text');
        const tiles = screen.getByTestId('hud-tiles');
        const changed = screen.getByTestId('what-changed');
        const watch = document.querySelector('[data-desk-col="watch"]') as HTMLElement;
        expect(follows(job, tiles) && follows(tiles, changed)).toBe(true);
        // The crew column sits last on a phone (1e), by order.
        expect(watch.className.split(/\s+/)).toContain('@max-[48rem]:order-last');
        expect(tiles.children).toHaveLength(6);
        expect(tiles.className.split(/\s+/)).toContain('grid-cols-2');
        const you = screen.getByTestId('you-bar');
        expect(you).toHaveAttribute('data-look', 'compact');
        expect(you.className.split(/\s+/)).toEqual(expect.arrayContaining(['sticky', 'bottom-0']));
        expect(within(you).getByTestId('live-ready')).toBeInTheDocument();
        expect(within(you).getByTestId('you-status-open')).toBeInTheDocument();
        expect(within(you).getByTestId('op-radio-mock')).toHaveAttribute('data-layout', 'compact');
        // The rest is one tap away.
        expect(within(you).queryByTestId('you-seat')).toBeNull();
        fireEvent.click(within(you).getByTestId('you-more'));
        expect(screen.getByTestId('you-seat')).toHaveTextContent('Seat 1 · Pilot');
    });

    it('the run staff: the Command bar wraps under the tabs, its op status one tap away', () => {
        phone();
        const op = thresher({ viewer: STAFF });
        run(op, 1);
        const bar = screen.getByTestId('command-bar');
        expect(bar).toHaveAttribute('data-look', 'compact');
        expect(within(bar).queryByRole('radiogroup', { name: 'Operation status' })).toBeNull();
        fireEvent.click(within(bar).getByTestId('command-op-status-open'));
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Operation status' })).getByRole('radio', { name: 'Holding' }));
        return waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_live_status', { operationId: op.id, liveStatus: 'Holding' }));
    });
});

describe('the join card (1e), for someone not on the operation', () => {
    it('how late, what was missed (the last three orders, broadcasts and phase moves), and the open seats', () => {
        const { onGoTo } = run(thresher({ viewer: OFF }), 12);
        expect(screen.getByTestId('late-minutes')).toHaveTextContent('Joining 42 minutes late');
        const missed = within(screen.getByTestId('what-you-missed')).getAllByRole('listitem').map((li) => li.textContent ?? '');
        expect(missed).toHaveLength(3);
        expect(missed[0]).toContain('opened Escort leg to Olisar');
        expect(missed[1]).toContain('Stay inside 2km, call contacts.');
        expect(missed[2]).toContain('Two contacts on the hull’s six');
        expect(missed[2]).not.toContain('Operations Alert:');
        expect(screen.getByTestId('seat-board')).toHaveAttribute('data-mode', 'live');
        expect(screen.getByTestId('late-join-how')).toHaveTextContent('Take an open seat to fly, or say I\'m in to join without one.');
        fireEvent.click(screen.getByRole('button', { name: /Read the full order/ }));
        expect(onGoTo).toHaveBeenCalledWith('mission');
    });
});

// ── The ops log and What changed on the kit filter bar and page footer ─────────────
describe('the ops log and What changed on the kit filter bar and page footer', () => {
    /** `n` plain lines, a minute apart from `from`, newest last (the log's own order). */
    const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({
        id: 5000 + from + i, operationId: 'op', entryType: 'NOTE', logEntry: `Line ${from + i + 1}`, createdAt: iso(T_START + (from + i) * MIN),
        author: { id: 2, name: 'Kael Drexler' },
    }));
    const mount = (op: HydratedOperation, meId: number) => {
        const view = (o: HydratedOperation) => <RunPhase operation={o} abilities={abilitiesOf(o, { id: meId, organizationId: 'org-1' })} timeZone="UTC" onGoTo={vi.fn()} />;
        const r = render(view(op));
        return { again: (o: HydratedOperation) => r.rerender(view(o)) };
    };
    const lines = (box: HTMLElement) => Array.from(box.querySelectorAll('li[data-kind]')).map((li) => li.textContent?.match(/Line \d+/)?.[0]);

    it('the wall: the counted quick row, a search past twelve lines, 25 a page with Newer and Older, and no scroll box of its own', () => {
        mount(thresher({ viewer: STAFF, log: many(30) as never }), 1);
        const log = screen.getByTestId('wall-log');
        expect(within(log).getByRole('button', { name: 'All 30' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(log).getByRole('button', { name: 'Orders 0' })).toBeInTheDocument();
        expect(lines(log)).toHaveLength(25);
        expect(lines(log)[0]).toBe('Line 30');
        // The list and the card are no scroll box of their own: fitted to the screen, the Desk's column scrolls as one.
        expect((log.querySelector('ol') as HTMLElement).className).not.toMatch(/overflow|max-h/);
        expect(log.className).not.toMatch(/overflow|max-h/);
        expect((log.closest('[data-desk-col="log"]') as HTMLElement).className).toMatch(/overflow-y-auto/);
        const pager = within(log).getByRole('navigation', { name: 'Ops log pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('30 lines');
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        expect(lines(log)).toEqual(['Line 5', 'Line 4', 'Line 3', 'Line 2', 'Line 1']);
        fireEvent.change(within(log).getByRole('searchbox', { name: 'Search the ops log' }), { target: { value: 'line 7' } });
        expect(lines(log)).toEqual(['Line 7']);
        expect(within(log).getByRole('search', { name: 'Filter the ops log' })).toHaveTextContent('1 of 30');
    });

    it('a later page holds still while lines arrive, and "New lines arrived" brings the reader back to page 1', () => {
        const op = thresher({ viewer: STAFF, log: many(30) as never });
        const { again } = mount(op, 1);
        const log = screen.getByTestId('wall-log');
        fireEvent.click(within(log).getByRole('button', { name: /Older/ }));
        const held = lines(log);
        again({ ...op, log: [...many(30), ...many(2, 30)] } as unknown as HydratedOperation);
        expect(lines(log)).toEqual(held);
        expect(within(log).getByRole('navigation', { name: 'Ops log pages' })).toHaveTextContent('Page 2 of 2');
        expect(within(log).getByTestId('log-new')).toHaveTextContent('2 new lines arrived.');
        fireEvent.click(within(within(log).getByTestId('log-new')).getByRole('button', { name: 'Show them' }));
        expect(lines(log)[0]).toBe('Line 32');
        expect(within(log).queryByTestId('log-new')).toBeNull();
    });

    it('page 1 is live: a new line lands on top at once, and no "New lines" is offered', () => {
        const op = thresher({ viewer: STAFF, log: many(30) as never });
        const { again } = mount(op, 1);
        again({ ...op, log: [...many(31)] } as unknown as HydratedOperation);
        const log = screen.getByTestId('wall-log');
        expect(lines(log)[0]).toBe('Line 31');
        expect(within(log).queryByTestId('log-new')).toBeNull();
    });

    it('the HUD\'s What changed is a glance of six, then "All 30 lines" opens the paged log in place, which holds a later page the same way', () => {
        const op = thresher({ viewer: MEMBER, log: many(30) as never });
        const { again } = mount(op, 2);
        const changed = screen.getByTestId('what-changed');
        expect(lines(changed)).toEqual(['Line 30', 'Line 29', 'Line 28', 'Line 27', 'Line 26', 'Line 25']);
        expect(within(changed).queryByRole('navigation', { name: 'What changed pages' })).toBeNull();
        // The post box follows the glance, a short reach under the member's job.
        expect(within(changed).getByTestId('log-post')).toBeInTheDocument();
        fireEvent.click(within(changed).getByRole('button', { name: 'All 30 lines' }));
        expect(lines(changed)).toHaveLength(25);
        fireEvent.click(within(changed).getByRole('button', { name: /Older/ }));
        const held = lines(changed);
        again({ ...op, log: [...many(31)] } as unknown as HydratedOperation);
        expect(lines(changed)).toEqual(held);
        expect(within(changed).getByTestId('log-new')).toHaveTextContent('A new line arrived.');
    });

    it('the wall\'s post box sits under the bar, next to the newest line; a post on a held page goes back to page 1', async () => {
        const op = thresher({ viewer: STAFF, log: many(30) as never });
        const { again } = mount(op, 1);
        const log = screen.getByTestId('wall-log');
        const post = within(log).getByTestId('log-post');
        const list = log.querySelector('ol') as HTMLElement;
        expect(post.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        fireEvent.click(within(log).getByRole('button', { name: /Older/ }));
        expect(within(log).getByRole('navigation', { name: 'Ops log pages' })).toHaveTextContent('Page 2 of 2');
        fireEvent.change(within(post).getAllByRole('textbox')[0], { target: { value: 'Line 31' } });
        fireEvent.click(within(post).getByRole('button', { name: 'Log' }));
        await waitFor(() => expect(h.ops.addOperationTimelineEntry).toHaveBeenCalledWith(op.id, 'Line 31'));
        again({ ...op, log: [...many(31)] } as unknown as HydratedOperation);
        await waitFor(() => expect(lines(log)[0]).toBe('Line 31'));
        expect(within(log).getByRole('navigation', { name: 'Ops log pages' })).toHaveTextContent('Page 1 of 2');
    });

    it('while a later page is held, every count on the card is the held page\'s; the order rides the Pager', () => {
        const op = thresher({ viewer: STAFF, log: many(30) as never });
        const { again } = mount(op, 1);
        const log = screen.getByTestId('wall-log');
        expect(within(log).getByRole('navigation', { name: 'Ops log pages' })).toHaveTextContent('newest first');
        fireEvent.click(within(log).getByRole('button', { name: /Older/ }));
        again({ ...op, log: [...many(30), ...many(2, 30)] } as unknown as HydratedOperation);
        expect(within(log).getByRole('button', { name: 'All 30' })).toBeInTheDocument();
        expect(within(log).getByRole('navigation', { name: 'Ops log pages' })).toHaveTextContent('30 lines');
        expect(within(log).getByTestId('log-new')).toHaveTextContent('2 new lines arrived.');
        fireEvent.click(within(within(log).getByTestId('log-new')).getByRole('button', { name: 'Show them' }));
        expect(within(log).getByRole('button', { name: 'All 32' })).toBeInTheDocument();
    });

    it('the log search finds an order by the heading it is drawn under', () => {
        const order = { id: 7001, operationId: 'op', entryType: 'ORDER', section: 'execution', logEntry: 'Hold the screen.', createdAt: iso(T_START + 40 * MIN), author: { id: 1, name: 'Rhea Voss' } };
        mount(thresher({ viewer: STAFF, log: [...many(13), order] as never }), 1);
        const log = screen.getByTestId('wall-log');
        expect(within(log).getByRole('searchbox', { name: 'Search the ops log' })).toHaveAttribute('placeholder', 'Search the log');
        fireEvent.change(within(log).getByRole('searchbox', { name: 'Search the ops log' }), { target: { value: 'execution' } });
        expect(log.querySelectorAll('li[data-kind]')).toHaveLength(1);
        expect(log).toHaveTextContent('Hold the screen.');
    });

    it('the wall\'s readiness pages with the kit Pager, worst first, 25 a page', () => {
        const crowd = Array.from({ length: 28 }, (_, i) => participant(200 + i, i < 3 ? { isReady: true } : {}));
        mount(thresher({ viewer: STAFF, participants: crowd as never }), 1);
        const ready = screen.getByTestId('wall-readiness');
        expect(within(ready).getAllByTestId('readiness-row')).toHaveLength(25);
        for (const row of within(ready).getAllByTestId('readiness-row')) expect(row).toHaveAttribute('data-word', 'Not ready');
        const pager = within(ready).getByRole('navigation', { name: 'Readiness pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('28 members');
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        expect(within(ready).getAllByTestId('readiness-row').map((r) => r.getAttribute('data-word'))).toEqual(['Ready', 'Ready', 'Ready']);
    });
});

// Every card's header is the org's accent; grey only with a reason. The strip's "Your status" is a field label beside
// its buttons, not a card's header.
const greyHeads = (root: HTMLElement, except: readonly string[] = []) => Array.from(root.querySelectorAll('h2.font-mono, h3.font-mono, h4.font-mono'))
    .filter((el) => !except.some((w) => (el.textContent ?? '').startsWith(w)))
    .filter((el) => !/\btext-accent\b/.test(el.className))
    .map((el) => el.textContent);

describe('the card headers on Live are the accent', () => {
    it('the wall (staff): the Command bar, You, readiness, elements, phases, the log, and the board on its view', () => {
        run(thresher({ viewer: STAFF, tracksUec: true }), 1);
        const live = screen.getByTestId('run-phase');
        expect(within(live).getByRole('heading', { name: 'Command' }).className).toMatch(/\btext-accent\b/);
        expect(within(live).getByRole('heading', { name: 'You' }).className).toMatch(/\btext-accent\b/);
        expect(within(live).getByRole('heading', { name: 'Readiness · worst first' }).className).toMatch(/\btext-accent\b/);
        expect(greyHeads(live, ['Your status'])).toEqual([]);
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Board' }));
        expect(within(live).getByRole('heading', { name: 'Tactical board' }).className).toMatch(/\btext-accent\b/);
        expect(greyHeads(live, ['Your status'])).toEqual([]);
    });

    it('the HUD (a member): the crew, the formation, what changed', () => {
        run(thresher({ viewer: MEMBER }), 2);
        const live = screen.getByTestId('run-phase');
        expect(within(live).getByRole('heading', { name: 'Formation at a glance' }).className).toMatch(/\btext-accent\b/);
        expect(greyHeads(live, ['Your status'])).toEqual([]);
    });
});
