import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import React from 'react';

// =============================================================================
// =============================================================================
// The REAL composer and the kit Reach, with the comms writers stubbed:
//   - the reach is stated before sending: comms:call_reach's count, "On {Net} now", how long it stays pinned;
//     the send button says "Send to {n}" and there is no confirm step;
//   - nobody on the net: "Nobody" and NO send button (rendered out, never disabled);
//   - no count, no send: a failed count says so and offers to count again;
//   - 140 characters as the database counts them, an edit past it refused whole; a hidden character refused;
//   - a send is comms:call { roomName, body } through callNet, then a toast with what it reached, and it closes;
//     a refusal is shown in the server's words and the composer stays.

const h = vi.hoisted(() => ({
    callReach: vi.fn(async (_room: string): Promise<number> => 3),
    callNet: vi.fn(async (_room: string, _body: string): Promise<unknown> => ({ callId: 'c', reached: 3 })),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1, name: 'Jenk0' } }) }));
vi.mock('../contexts/DataContext', () => ({ useCommsNets: () => ({ callReach: h.callReach, callNet: h.callNet }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: (o: unknown) => h.confirm(o) }) }));

const { default: AllStationsComposer, REACH_RECOUNT_MS } = await import('../components/shared/comms/AllStationsComposer');

const NET = { room: 'radio-req-SR-K3F9QZ', name: 'Rescue 1' };
const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const field = () => screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.callReach.mockReset();
    h.callReach.mockResolvedValue(3);
    h.callNet.mockReset();
    h.callNet.mockResolvedValue({ callId: 'c', reached: 3 });
    h.addToast.mockClear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the reach before the send', () => {
    it('states who is on the net now, how long it stays, and sends to that many — no confirm step', async () => {
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        expect(h.callReach).toHaveBeenCalledWith('radio-req-SR-K3F9QZ');
        expect(screen.getByRole('dialog')).toHaveTextContent('All stations · Rescue 1');
        expect(screen.getByText('Sent as Jenk0')).toBeInTheDocument();
        const reach = screen.getByRole('group', { name: /3 people/ });
        expect(reach).toHaveTextContent('On Rescue 1 now');
        expect(reach).toHaveTextContent('It stays pinned on Rescue 1 for 2 hours.');
        expect(within(reach).getByRole('button', { name: 'Send to 3' })).toBeInTheDocument();
    });

    it('nobody on the net: "Nobody", and no send button at all', async () => {
        h.callReach.mockResolvedValue(0);
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        type('Anyone on?');
        expect(screen.getByText('Nobody')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
        expect(screen.queryByText(/stays pinned/)).toBeNull();
    });

    it('a count that failed: said so, no send, and Count again asks again', async () => {
        h.callReach.mockRejectedValueOnce(new Error('HTTP 503'));
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        expect(screen.getByText("Couldn't count who's on Rescue 1.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Count again' })); });
        await settle();
        expect(h.callReach).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('button', { name: 'Send to 3' })).toBeInTheDocument();
    });

    it('the count is asked again while it is open, and the latest answer is the one shown', async () => {
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        h.callReach.mockResolvedValue(5);
        await act(async () => { vi.advanceTimersByTime(REACH_RECOUNT_MS); });
        await settle();
        expect(h.callReach).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('button', { name: 'Send to 5' })).toBeInTheDocument();
    });

    it('nothing is asked while the tab is hidden; shown again, it is counted afresh and nothing can be sent until it is in', async () => {
        const setVisibility = (v: 'hidden' | 'visible') => {
            Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        };
        try {
            render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
            await settle();
            type('Hold the east approach clear.');
            expect(h.callReach).toHaveBeenCalledTimes(1);
            setVisibility('hidden');
            await act(async () => { vi.advanceTimersByTime(REACH_RECOUNT_MS * 4); });
            await settle();
            expect(h.callReach).toHaveBeenCalledTimes(1);
            let answer: (n: number) => void = () => undefined;
            h.callReach.mockImplementationOnce(() => new Promise<number>((resolve) => { answer = resolve; }));
            setVisibility('visible');
            await settle();
            expect(h.callReach).toHaveBeenCalledTimes(2);
            // The figure from before is not "now": no send on it while the new count is out.
            expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
            await act(async () => { answer(5); });
            await settle();
            expect(screen.getByRole('button', { name: 'Send to 5' })).toBeEnabled();
            await act(async () => { vi.advanceTimersByTime(REACH_RECOUNT_MS); });
            await settle();
            expect(h.callReach).toHaveBeenCalledTimes(3);
        } finally {
            Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        }
    });
});

describe('the message', () => {
    it('an empty message cannot be sent (a state the sender can fix)', async () => {
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        expect(screen.getByRole('button', { name: 'Send to 3' })).toBeDisabled();
    });

    it('past 140 characters the edit is refused whole, never cut; the counter counts as the database does', async () => {
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        type('x'.repeat(139));
        expect(screen.getByTestId('all-stations-counter')).toHaveTextContent('139 / 140');
        type('x'.repeat(141));
        expect(field().value).toHaveLength(139);
        expect(screen.getByText('Keep it to 140 characters.')).toBeInTheDocument();
        type(`${'x'.repeat(138)}🚀`);
        expect(screen.getByTestId('all-stations-counter')).toHaveTextContent('139 / 140');
    });

    it('a hidden character is refused in words, and nothing is sent', async () => {
        render(<AllStationsComposer net={NET} onClose={vi.fn()} />);
        await settle();
        type('Regroup\u0007now');
        expect(screen.getByText('It has a hidden character. Type it again.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Send to 3' })).toBeDisabled();
        expect(h.callNet).not.toHaveBeenCalled();
    });
});

describe('the send', () => {
    it('comms:call through callNet with the words as written (folded), then a toast with what it reached, and it closes', async () => {
        const onClose = vi.fn();
        render(<AllStationsComposer net={NET} onClose={onClose} />);
        await settle();
        type('  Medevac inbound   to pad 2.  ');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send to 3' })); });
        expect(h.callNet).toHaveBeenCalledWith('radio-req-SR-K3F9QZ', 'Medevac inbound to pad 2.');
        expect(h.addToast).toHaveBeenCalledWith('Sent to 3 people on Rescue 1', null, '', { variant: 'success', description: 'It stays pinned on the net for 2 hours.' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a net bound to a Discord channel: the line gains "and posted in #channel"; no channel named, nothing added', async () => {
        h.callNet.mockResolvedValueOnce({ callId: 'c', reached: 3, discordChannelId: '700000000000000011', discordChannelName: 'hangar-bay' });
        render(<AllStationsComposer net={NET} onClose={() => {}} />);
        await settle();
        type('Regroup at the pad.');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send to 3' })); });
        expect(h.addToast).toHaveBeenCalledWith('Sent to 3 people on Rescue 1 and posted in #hangar-bay', null, '', expect.anything());
        const { parseCommsCallResult } = await import('../lib/commsVoice');
        expect(parseCommsCallResult({ callId: '0f7c1d2e-3a4b-4c5d-8e9f-a0b1c2d3e4f5', reached: 0, discordChannelId: 'nope', discordChannelName: 'x' }))
            .toEqual({ callId: '0f7c1d2e-3a4b-4c5d-8e9f-a0b1c2d3e4f5', reached: 0, discordChannelId: null, discordChannelName: null });
    });

    it('a refusal is said in the server\'s words and the composer stays open', async () => {
        h.callNet.mockRejectedValueOnce(Object.assign(new Error("You can't call all stations on that net. (ref: r-9)"), {
            code: 'CALL_REFUSED', body: { message: "You can't call all stations on that net." },
        }));
        const onClose = vi.fn();
        render(<AllStationsComposer net={NET} onClose={onClose} />);
        await settle();
        type('Regroup');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send to 3' })); });
        expect(screen.getByRole('alert')).toHaveTextContent("You can't call all stations on that net.");
        expect(onClose).not.toHaveBeenCalled();
    });

    it('an answer MyRSI sent that the page could not read: the call went, so it says to reload and offers no second send', async () => {
        h.callNet.mockRejectedValueOnce(Object.assign(new Error('MyRSI sent an answer this page could not read. Reload the page.'), { code: 'ANSWER_UNREADABLE' }));
        const onClose = vi.fn();
        render(<AllStationsComposer net={NET} onClose={onClose} />);
        await settle();
        type('Regroup');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send to 3' })); });
        expect(screen.getByTestId('all-stations-went')).toHaveTextContent('MyRSI sent an answer this page could not read. Reload the page.');
        expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        // An edit does not bring the send back, and the count is not asked again.
        type('Regroup now');
        await act(async () => { vi.advanceTimersByTime(REACH_RECOUNT_MS * 2); });
        await settle();
        expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
        expect(h.callReach).toHaveBeenCalledTimes(1);
        expect(h.callNet).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('no net, no composer', () => {
        const { container } = render(<AllStationsComposer net={null} onClose={vi.fn()} />);
        expect(container).toBeEmptyDOMElement();
        expect(h.callReach).not.toHaveBeenCalled();
    });
});

// A call typed and not sent is asked about before Esc, the backdrop or the X drops it.
describe('closing with a call typed asks first', () => {
    const cancelOn = async (d: HTMLElement) => { await act(async () => { fireEvent(d, new Event('cancel', { cancelable: true })); }); };
    it('untouched, Esc closes at once; typed, Esc asks and Keep holds the words', async () => {
        h.confirm.mockClear();
        const first = vi.fn();
        render(<AllStationsComposer net={NET} onClose={first} />);
        await settle();
        await cancelOn(screen.getByRole('dialog'));
        expect(first).toHaveBeenCalledTimes(1);
        expect(h.confirm).not.toHaveBeenCalled();
        cleanup();

        const onClose = vi.fn();
        render(<AllStationsComposer net={NET} onClose={onClose} />);
        await settle();
        type('Form up on the pad');
        h.confirm.mockResolvedValueOnce(false);
        await cancelOn(screen.getByRole('dialog'));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(field()).toHaveValue('Form up on the pad');
    });
});
