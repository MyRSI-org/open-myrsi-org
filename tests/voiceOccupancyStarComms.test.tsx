import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent } from '@testing-library/react';
import React from 'react';
import type { CarrierFailure, StarCommsNet, StarCommsOperator } from '../types';
import { SKELETON_DELAY_MS } from '../components/shared/ui/surface/useShownAfter';

// =============================================================================
// The Star Comms nets panel is honest about the shard
// =============================================================================
// Rendered standalone — the fix is the panel's, so it holds for both mounts. Real panel, real polling hook, fake timers.
//   - status or roster unavailable (the shard, its settings, our own call) ⇒ ONE line naming
//     Star Comms; no nets, no counts, no "No active nets", no "Frequency clear", no operator
//     count, and no operation toggle / ACARS (their Open/Closed would be a claim) — and never a
//     blank panel;
//   - a reading is always "as of" (Star Comms is polled; never the Live chip), with the operator count in the line, and its time is the OLDER of the
//     two answers as THIS tab received them (so the age never compares the shard's or the server's clock with this tab's); a net whose occupancy the
//     shard did not give reads "—" ("not known"), never 0; and as an "as of" reading never claims an empty net, the shard's own 0 reads "—" too and no
//     net says "Frequency clear" (LiveKit's rule — a zero and "Nobody on it" only from a LIVE reading).
//   - a failure after a reading replaces it (no freeze);
//   - 401 / 403 on either read ⇒ the panel is gone and polling stops;
//   - the refresh is never disabled by a poll: focus stays, the icon spins, a click queues;
//   - it pauses while the tab is hidden and asks again when it is visible.

const NOW_ISO = () => new Date().toISOString();
const net = (uid: string, name: string, occupancy: number | null): StarCommsNet => ({ uid, slot: null, name, occupancy });
const op = (name: string, nets: string[], userId?: number): StarCommsOperator => ({ name, nets, slots: [], transmitting: false, service: false, ...(userId ? { userId } : {}) });
const statusLive = (nets: StarCommsNet[], operationOpen = true, asOf = NOW_ISO()) => ({ configured: true, source: 'live', asOf, operationOpen, nets });
const rosterLive = (operators: StarCommsOperator[]) => ({ configured: true, source: 'live', asOf: NOW_ISO(), operators });
const down = (reason: CarrierFailure) => ({ configured: true, source: 'unavailable', checkedAt: NOW_ISO(), reason });
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

type Answer = unknown | Error | (() => Promise<unknown>);
const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    /** The viewer holds comms:manage (the panel's controls are a manager's). */
    manager: true,
    rpcAction: vi.fn(),
    addToast: vi.fn(),
    confirmed: false,
}));

// The server's own projections run in the shard-to-screen suite; its database client never does.
vi.mock('../lib/supabaseServer', () => ({ supabase: {}, handleSupabaseError: () => undefined }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: (p: string) => h.manager && p === 'comms:manage' }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => h.confirmed }) }));

const { projectStatus, projectRoster } = await import('../lib/starcomms');
const StarCommsNetsPanel = (await import('../components/views/tools/StarCommsNetsPanel')).default;

const answer = (action: 'starcomms:status' | 'starcomms:roster', a: Answer) => { h.answers[action] = a; };
function deferredAnswer() {
    let resolve: (v: unknown) => void = () => undefined;
    const promise = new Promise<unknown>((r) => { resolve = r; });
    return { promise, resolve };
}
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const panel = () => screen.queryByTestId('starcomms-panel');
const callsTo = (action: string) => h.rpcAction.mock.calls.filter((c) => c[0] === action).length;
const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

/** Nothing on the panel claims a net, a count or a control that needs a reading. */
const expectNoReadingClaims = () => {
    const p = panel() as HTMLElement;
    expect(p).not.toBeNull();
    expect(within(p).queryAllByTestId('starcomms-net')).toEqual([]);
    expect(within(p).queryByText(/no active nets/i)).toBeNull();
    expect(within(p).queryByText(/frequency clear/i)).toBeNull();
    expect(within(p).queryByText(/\boperators?\b|\bOPS\b/)).toBeNull();
    expect(within(p).queryByTestId('starcomms-operation')).toBeNull();
    expect(within(p).queryByTitle('Broadcast ACARS alert')).toBeNull();
    expect(p.querySelector('[data-status="Live"]')).toBeNull();
};

beforeEach(() => {
    vi.useFakeTimers();
    h.answers = {};
    h.manager = true;
    h.confirmed = false;
    h.addToast.mockReset();
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        const a = h.answers[action];
        if (typeof a === 'function') return (a as () => Promise<unknown>)();
        if (a instanceof Error) throw a;
        return a;
    });
});
afterEach(() => {
    cleanup();
    delete (document as unknown as { visibilityState?: string }).visibilityState;
    vi.useRealTimers();
});

describe('Star Comms unavailable', () => {
    it('the shard down ⇒ one line naming Star Comms, and nothing that needs a reading', async () => {
        answer('starcomms:status', down('unreachable'));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1)]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        const line = screen.getByTestId('starcomms-unavailable');
        expect(line).toHaveAttribute('role', 'status');
        expect(line).toHaveAttribute('data-carrier-unavailable');
        expect(line.querySelector('[data-status="Unavailable"]')).not.toBeNull();
        expect(line).toHaveTextContent('Star Comms may be down or having problems right now.');
        expectNoReadingClaims();
        // Named operators from the roster are not drawn beside nets nobody could read.
        expect(screen.queryByText('Ann')).toBeNull();
    });

    it.each([
        ['address_refused', /MyRSI can't use the saved Star Comms Shard Base URL\. An admin can change it in the Admin console, under Connections\.$/],
        ['settings_unreadable', /MyRSI couldn't read the saved Star Comms settings\.$/],
        ['refused', /Star Comms rejected the saved Owner API Key\. An admin can update it in the Admin console, under Connections\.$/],
    ] as [CarrierFailure, RegExp][])('%s ⇒ its own words', async (reason, words) => {
        answer('starcomms:status', down(reason));
        answer('starcomms:roster', down(reason));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(screen.getByTestId('starcomms-unavailable')).toHaveTextContent(words);
        expectNoReadingClaims();
    });

    it('the roster over MyRSI\'s own ceiling ⇒ says so, and never that Star Comms may be down', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 2)]));
        answer('starcomms:roster', down('over_limit'));
        render(<StarCommsNetsPanel />);
        await advance(1);
        const line = screen.getByTestId('starcomms-unavailable');
        expect(line).toHaveTextContent(/Star Comms lists more operators than MyRSI can check at once\.$/);
        expect(line).not.toHaveTextContent(/down|problem/i);
        // (The sentence itself says "operators", so the shared check's word match cannot run here.)
        const p = panel() as HTMLElement;
        expect(within(p).queryAllByTestId('starcomms-net')).toEqual([]);
        expect(within(p).queryByTestId('starcomms-freshness')?.querySelector('[data-freshness]') ?? null).toBeNull();
        expect(within(p).queryByTestId('starcomms-operation')).toBeNull();
        expect(within(p).queryByTitle('Broadcast ACARS alert')).toBeNull();
        expect(within(p).queryByText(/no active nets|frequency clear/i)).toBeNull();
    });

    it('the roster call failing while status answered ⇒ unavailable in MyRSI\'s words, never blank', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 2)]));
        answer('starcomms:roster', httpError(500));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(screen.getByTestId('starcomms-unavailable')).toHaveTextContent("Couldn't reach MyRSI. Retrying.");
        expectNoReadingClaims();
    });

    it('a failure after a reading replaces it: no nets, counts or controls are held over', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 2)]));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1), op('Bob', ['n1'], 2)]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(screen.getAllByTestId('starcomms-net')).toHaveLength(1);
        answer('starcomms:status', down('unreachable'));
        await advance(8_000);
        expect(screen.getByTestId('starcomms-unavailable')).toBeInTheDocument();
        expectNoReadingClaims();
    });
});

describe('a reading', () => {
    it('is "as of" with the operator count — never the Live chip; the operation controls show', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 2), net('n2', 'Wing', null), net('n3', 'Spare', 0)]));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1), op('Bob', ['n1'], 2)]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        const line = screen.getByTestId('starcomms-freshness');
        expect(line.querySelector('[data-freshness="as-of"]')).not.toBeNull();
        expect(line.querySelector('[data-status="Live"]')).toBeNull();
        expect(line).toHaveTextContent('2 operators');
        expect(screen.getByTestId('starcomms-operation')).toHaveTextContent('Open');
        expect(screen.getByTitle('Broadcast ACARS alert')).toBeInTheDocument();
        const [command, wing, spare] = screen.getAllByTestId('starcomms-net');
        expect(within(command).getByTestId('net-occupancy')).toHaveTextContent('2 ●');
        expect(within(command).getByText('Ann')).toBeInTheDocument();
        // The shard did not say how many are on Wing: a dash, never 0, and no "clear".
        expect(within(wing).getByTestId('net-occupancy')).toHaveTextContent('· ●');
        expect(within(within(wing).getByTestId('net-occupancy')).getByRole('img', { name: 'not known' })).toBeInTheDocument();
        expect(within(wing).queryByText(/frequency clear/i)).toBeNull();
        // The shard's own 0 is an "as of" zero: a dash too, and no "clear".
        expect(within(spare).getByTestId('net-occupancy')).toHaveTextContent('· ●');
        expect(within(spare).queryByText(/frequency clear/i)).toBeNull();
    });

    it('A reading is always "as of", so a net the shard counts at 0 is a dash — never "0" or "Frequency clear" (LiveKit\'s rule)', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 2), net('n3', 'Spare', 0)]));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1), op('Bob', ['n1'], 2)]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        const [command, spare] = screen.getAllByTestId('starcomms-net');
        expect(within(command).getByTestId('net-occupancy')).toHaveTextContent('2 ●');
        expect(within(spare).getByTestId('net-occupancy')).toHaveTextContent('· ●');
        expect(within(within(spare).getByTestId('net-occupancy')).getByRole('img', { name: 'not known' })).toBeInTheDocument();
        expect(screen.queryByText(/frequency clear/i)).toBeNull();
    });

    it('"as of" is the older receipt on this tab\'s clock, and ages from it — not from the shard\'s time', async () => {
        const statusAt = Date.now() + 1;
        const roster = deferredAnswer();
        // The server's clock is three minutes ahead of this tab's.
        answer('starcomms:status', statusLive([net('n1', 'Command', 1)], true, new Date(statusAt + 3 * 60_000).toISOString()));
        answer('starcomms:roster', () => roster.promise);
        render(<StarCommsNetsPanel />);
        await advance(1);
        await advance(5_000);
        await act(async () => { roster.resolve(rosterLive([op('Ann', ['n1'], 1)])); });
        const line = screen.getByTestId('starcomms-freshness');
        expect(line.querySelector('[data-freshness="as-of"]')).not.toBeNull();
        // The status answer, received first, is the older of the two.
        expect(line.querySelector('time')).toHaveAttribute('dateTime', new Date(statusAt).toISOString());
        expect(line).toHaveTextContent('just now');
        expect(line).not.toHaveTextContent(/in \d+m/);
    });

    it('no nets and no operators, read, is "No active nets"', async () => {
        answer('starcomms:status', statusLive([]));
        answer('starcomms:roster', rosterLive([]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(screen.getByText('No active nets')).toBeInTheDocument();
        expect(screen.getByTestId('starcomms-freshness')).toHaveTextContent('0 operators');
    });

    it('before both answers: the Checking Star Comms wait, no nets, no controls', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 1)]));
        answer('starcomms:roster', () => new Promise(() => {}));
        render(<StarCommsNetsPanel />);
        await advance(SKELETON_DELAY_MS);
        expect(screen.getByRole('status', { name: 'Checking Star Comms' })).toBeInTheDocument();
        expectNoReadingClaims();
    });

    it('not set up names the portal\'s two fields and who fills them, with no refresh', async () => {
        answer('starcomms:status', { configured: false });
        answer('starcomms:roster', { configured: false });
        render(<StarCommsNetsPanel />);
        await advance(1);
        // `{ configured: false }` is a missing Shard Base URL OR a missing Owner API Key: the line
        // claims neither one, and uses the names the unavailable lines use.
        expect(screen.getByText("Star Comms isn't set up. An admin can add the Shard Base URL and Owner API Key in the Admin console, under Connections.")).toBeInTheDocument();
        expect(screen.queryByText(/shard key/i)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Refresh Star Comms' })).toBeNull();
        expectNoReadingClaims();
    });

    it('a poll never takes the refresh away: it stays enabled and focused, spins, and a click queues one ask of each read', async () => {
        answer('starcomms:status', statusLive([]));
        answer('starcomms:roster', rosterLive([]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        const button = screen.getByRole('button', { name: 'Refresh Star Comms' });
        button.focus();
        const status = deferredAnswer();
        answer('starcomms:status', () => status.promise);
        await advance(8_000);
        expect(callsTo('starcomms:status')).toBe(2);
        expect(callsTo('starcomms:roster')).toBe(2);
        // The status poll hangs: the button is still there for the keyboard user resting on it.
        expect(button).not.toBeDisabled();
        expect(button).toHaveFocus();
        expect(button.querySelector('i')).toHaveClass('animate-spin');
        await act(async () => { fireEvent.click(button); });
        // The roster was idle, so it asks now; the status read asks the moment its poll settles.
        expect(callsTo('starcomms:roster')).toBe(3);
        expect(callsTo('starcomms:status')).toBe(2);
        answer('starcomms:status', statusLive([]));
        await act(async () => { status.resolve(statusLive([])); });
        expect(callsTo('starcomms:status')).toBe(3);
        expect(button).toHaveFocus();
    });
});

describe('hide, don\'t disable: the controls are a comms manager\'s', () => {
    it('without comms:manage: no Open / Closed toggle and no ACARS — the operation\'s state as a word — and nobody can be moved', async () => {
        h.manager = false;
        answer('starcomms:status', statusLive([net('n1', 'Command', 1)], true));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1)]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(screen.queryByTestId('starcomms-operation')).toBeNull();
        expect(screen.queryByTitle('Broadcast ACARS alert')).toBeNull();
        expect(screen.getByText('Operation Open')).toBeInTheDocument();
        const ann = screen.getByTestId('starcomms-operator');
        expect(ann).toHaveTextContent('Ann');
        expect(ann.tagName).not.toBe('BUTTON');
        expect(ann).not.toHaveAttribute('title');
        expect(screen.queryByRole('button', { name: /Ann/ })).toBeNull();
    });

    it('with it: the controls, and a member\'s chip opens the move menu', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 1), net('n2', 'Wing', 0)], true));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1)]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(screen.getByTestId('starcomms-operation')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Ann/ }));
        expect(screen.getByText('Move to net')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Wing' })).toBeInTheDocument();
    });
});

describe('refusals and the hidden tab', () => {
    it.each([403, 401])('%i on the status read ⇒ the panel is gone and that read stops polling', async (status) => {
        answer('starcomms:status', httpError(status));
        answer('starcomms:roster', rosterLive([]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(panel()).toBeNull();
        await advance(60_000);
        expect(callsTo('starcomms:status')).toBe(1);
    });

    it('pauses while the tab is hidden and asks again the moment it is visible', async () => {
        answer('starcomms:status', statusLive([]));
        answer('starcomms:roster', rosterLive([]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        expect(callsTo('starcomms:status')).toBe(1);
        setVisibility('hidden');
        await advance(60_000);
        expect(callsTo('starcomms:status')).toBe(1);
        setVisibility('visible');
        await advance(1);
        expect(callsTo('starcomms:status')).toBe(2);
        expect(callsTo('starcomms:roster')).toBe(2);
        await advance(8_000);
        expect(callsTo('starcomms:status')).toBe(3);
    });
});

// ACARS says its failure in its dialog, so while it sends Cancel waits (a dialog shut mid-act would lose the refusal that
// lands after) and Esc keeps it.
describe('the ACARS dialog while it sends', () => {
    it('Cancel waits and Esc keeps it, so the refusal that lands is said in it', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 1)]));
        answer('starcomms:roster', rosterLive([op('Ann', ['n1'], 1)]));
        let land: () => void = () => undefined;
        const gate = new Promise<void>((r) => { land = r; });
        h.answers['starcomms:acars'] = async () => { await gate; throw new Error('Star Comms refused the broadcast.'); };
        render(<StarCommsNetsPanel />);
        await advance(1);
        fireEvent.click(screen.getByTitle('Broadcast ACARS alert'));
        const dialog = screen.getByRole('dialog', { name: 'ACARS broadcast' });
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Form up on Command.' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send' })); });
        const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
        expect(cancel).toBeDisabled();
        await act(async () => { fireEvent.click(cancel); });
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(screen.getByRole('dialog', { name: 'ACARS broadcast' })).toBe(dialog);
        await act(async () => { land(); });
        await act(async () => { await Promise.resolve(); });
        expect(within(dialog).getByRole('alert')).toHaveTextContent('Star Comms refused the broadcast.');
    });
});

// The fault the made-up string nets of the suites above hid: a real roster names nets by SLOT NUMBER and a real status gives each
// net a slot and a uid. The shard's own shapes (its published client's src/types/status.ts), through the server's projections,
// the wire, the browser's parsers and the panel.
describe('from the shard\'s own answer to the screen', () => {
    const rawStatus = {
        ok: true, guildId: 'g', operationOpen: true,
        nets: [
            { id: 1, uid: 'net_command', netUid: 'net_command', name: 'Command', occupancy: 2, transmitting: [] },
            { id: 2, uid: 'net_wing', netUid: 'net_wing', name: 'Wing', occupancy: 2, transmitting: [] },
            // A net whose uid is the digits of another net's slot.
            { id: 9, uid: '1', netUid: '1', name: 'Odd', occupancy: 0, transmitting: [] },
        ],
    };
    const person = (userId: string, displayName: string, nets: number[], more = {}) => ({ userId, displayName, nets, transport: 'udp', transmitting: false, since: NOW_ISO(), service: false, ...more });
    const wire = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
    const show = async (operators: unknown[]) => {
        const ids: Record<string, number> = { d1: 1, d2: 2, d3: 3, bot: 9 };
        answer('starcomms:status', wire({ configured: true, source: 'live', asOf: NOW_ISO(), ...projectStatus(rawStatus) }));
        answer('starcomms:roster', wire({ configured: true, source: 'live', asOf: NOW_ISO(), operators: projectRoster({ operators }, (id) => ids[id]) }));
        render(<StarCommsNetsPanel />);
        await advance(1);
        return screen.getAllByTestId('starcomms-net');
    };
    const names = (el: HTMLElement) => within(el).queryAllByTestId('starcomms-operator').map((n) => n.textContent);
    const other = () => screen.queryByText('Other / unassigned')?.closest('div.border-dashed') as HTMLElement | null;

    it('names sit under their nets, one on two nets is under both, and nobody is left in Other', async () => {
        const [command, wing, odd] = await show([person('d1', 'Ann', [1]), person('d2', 'Bob', [1, 2])]);
        expect(names(command)).toEqual(['Ann', 'Bob']);
        expect(names(wing)).toEqual(['Bob']);
        expect(names(odd)).toEqual([]);
        expect(screen.queryByText('Other / unassigned')).toBeNull();
    });

    it('two people of one name are two in Other, somebody on two unlisted nets is one', async () => {
        await show([person('x1', 'Rook', []), person('x2', 'Rook', []), person('d3', 'Cy', [40, 41])]);
        expect(names(other() as HTMLElement)).toEqual(['Rook', 'Rook', 'Cy']);
        expect(within(other() as HTMLElement).getByText('3 ●')).toBeInTheDocument();
    });

    it('a bot is drawn as one: not counted, not movable', async () => {
        const [command] = await show([person('d1', 'Ann', [1]), person('bot', 'Relay', [1], { service: true })]);
        expect(screen.getByTestId('starcomms-freshness')).toHaveTextContent('1 operator');
        expect(within(command).getByRole('img', { name: 'Bot' })).toBeInTheDocument();
        expect(within(command).queryByRole('button', { name: /Relay/ })).toBeNull();
    });

    it('a move names the net they leave; the answer decides what is said', async () => {
        await show([person('d1', 'Ann', [1])]);
        const move = async (result: unknown) => {
            h.addToast.mockClear();
            h.answers['starcomms:assign'] = result;
            fireEvent.click(screen.getByRole('button', { name: /Ann/ }));
            expect(screen.getByText('Move to net')).toBeInTheDocument();
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Wing' })); });
            return h.addToast.mock.calls[0] as [string, null, string, { variant: string; description?: string }];
        };
        expect((await move({ success: true, oldNet: 'left' }))[0]).toBe('Moved Ann to Wing');
        expect(h.rpcAction).toHaveBeenCalledWith('starcomms:assign', { targetUserId: 1, netUid: 'net_wing', fromNetUid: 'net_command', action: 'move' });
        const both = await move({ success: true, oldNet: 'refused' });
        expect(both[0]).toBe('Ann is on Wing');
        expect(both[3]).toMatchObject({ variant: 'warning', description: expect.stringContaining('did not take them off Command.') });
        expect((await move({ success: true, oldNet: 'unconfirmed' }))[3].description).toContain('did not confirm taking them off Command');
        expect((await move(new Error('Star Comms refused this.')))[0]).toBe('Ann was not moved');
        // It may have landed: never "was not moved".
        expect((await move(Object.assign(new Error('It may have gone through.'), { code: 'STARCOMMS_UNCONFIRMED' })))[0]).toBe('Star Comms did not answer');
        const dropped = await move(new Error('Failed to fetch'));
        expect(dropped[0]).toBe('MyRSI did not answer');
        expect(dropped[3].description).toContain('may have gone through');
    });

    it('somebody already on the new net is only taken off the old one', async () => {
        const [command] = await show([person('d1', 'Ann', [1, 2])]);
        h.answers['starcomms:assign'] = { success: true };
        fireEvent.click(within(command).getByRole('button', { name: /Ann/ }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Wing' })); });
        expect(h.rpcAction).toHaveBeenCalledWith('starcomms:assign', { targetUserId: 1, netUid: 'net_command', action: 'unassign' });
        expect(callsTo('starcomms:assign')).toBe(1);
        expect(h.addToast.mock.calls[0][0]).toBe('Moved Ann to Wing');
    });

    it('a move that got no answer reads the board again', async () => {
        await show([person('d1', 'Ann', [1])]);
        h.answers['starcomms:assign'] = Object.assign(new Error('x'), { code: 'STARCOMMS_UNCONFIRMED' });
        fireEvent.click(screen.getByRole('button', { name: /Ann/ }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Wing' })); });
        expect(callsTo('starcomms:roster')).toBe(1);
        await advance(600);
        expect(callsTo('starcomms:roster')).toBe(2);
        expect(callsTo('starcomms:status')).toBe(2);
    });

    it('a bot in Other is drawn and not counted', async () => {
        await show([person('x1', 'Rook', []), person('bot', 'Relay', [], { service: true })]);
        expect(names(other() as HTMLElement)).toEqual(['Rook', 'Relay']);
        expect(within(other() as HTMLElement).getByText('1 ●')).toBeInTheDocument();
        cleanup();
        await show([person('bot', 'Relay', [], { service: true })]);
        expect(within(other() as HTMLElement).queryByText(/●/)).toBeNull();
    });

    it('from Other there is no listed net to leave, so it adds and says so', async () => {
        await show([person('d1', 'Ann', [])]);
        h.answers['starcomms:assign'] = { success: true };
        fireEvent.click(screen.getByRole('button', { name: /Ann/ }));
        expect(screen.queryByText('Move to net')).toBeNull();
        expect(screen.getByText('Add to net')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Wing' })); });
        expect(h.rpcAction).toHaveBeenCalledWith('starcomms:assign', { targetUserId: 1, netUid: 'net_wing', action: 'assign' });
        expect(h.addToast.mock.calls[0][0]).toBe('Added Ann to Wing');
    });
});

describe('a key that reads the nets and not the roster', () => {
    it('names the missing scope, never a rejected key', async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 2)]));
        answer('starcomms:roster', down('refused'));
        render(<StarCommsNetsPanel />);
        await advance(1);
        const line = screen.getByTestId('starcomms-unavailable');
        expect(line).toHaveTextContent('read:roster');
        expect(line).not.toHaveTextContent('rejected');
        expectNoReadingClaims();
    });
});

describe('the ACARS dialog', () => {
    const openDialog = async () => {
        answer('starcomms:status', statusLive([net('n1', 'Command', 1)]));
        answer('starcomms:roster', rosterLive([]));
        render(<StarCommsNetsPanel />);
        await advance(1);
        fireEvent.click(screen.getByTitle('Broadcast ACARS alert'));
        return screen.getByRole('dialog', { name: 'ACARS broadcast' });
    };

    it('starts on Non-emergency, sends the type picked, and holds the message to 280', async () => {
        const dialog = await openDialog();
        expect(within(dialog).getByRole('radio', { name: 'Non-emergency' })).toBeChecked();
        expect(within(dialog).getByRole('textbox')).toHaveAttribute('maxLength', '280');
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Critical' }));
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Form up.' } });
        h.answers['starcomms:acars'] = { success: true };
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send' })); });
        expect(h.rpcAction).toHaveBeenCalledWith('starcomms:acars', { text: 'Form up.', alertType: 'critical' });
    });

    it('a pick left behind by Cancel does not come back with the next alert', async () => {
        const dialog = await openDialog();
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Critical' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        fireEvent.click(screen.getByTitle('Broadcast ACARS alert'));
        expect(within(screen.getByRole('dialog', { name: 'ACARS broadcast' })).getByRole('radio', { name: 'Non-emergency' })).toBeChecked();
    });

    it('our own call dropping is never "was not sent"', async () => {
        const dialog = await openDialog();
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Form up.' } });
        h.answers['starcomms:acars'] = new Error('RPC action starcomms:acars failed: HTTP 502');
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send' })); });
        expect(within(dialog).getByRole('alert')).toHaveTextContent('may already be out');
        expect(within(dialog).getByRole('alert')).not.toHaveTextContent('not sent');
    });
});

describe('opening and closing the operation', () => {
    it.each([
        [{ success: true }, 'Operation closed'],
        [new Error('Star Comms refused this.'), 'The operation was not closed'],
        [Object.assign(new Error('It may have gone through.'), { code: 'STARCOMMS_UNCONFIRMED' }), 'Star Comms did not answer'],
        [new Error('Failed to fetch'), 'MyRSI did not answer'],
    ])('%s reads "%s"', async (result, title) => {
        h.confirmed = true;
        answer('starcomms:status', statusLive([net('n1', 'Command', 1)]));
        answer('starcomms:roster', rosterLive([]));
        h.answers['starcomms:operation'] = result;
        render(<StarCommsNetsPanel />);
        await advance(1);
        await act(async () => { fireEvent.click(screen.getByTestId('starcomms-operation')); });
        expect(h.rpcAction).toHaveBeenCalledWith('starcomms:operation', { open: false });
        expect(h.addToast.mock.calls[0][0]).toBe(title);
    });
});
