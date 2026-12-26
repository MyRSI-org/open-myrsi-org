import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent, screen, within } from '@testing-library/react';
import React from 'react';
import type { VoiceNet } from '../types';

// =============================================================================
// Phase 1 follow-ups
// =============================================================================
// The dock over the REAL RadioContext and a fake LiveKit (tests/radioDockWidget.test.tsx's harness). A wing lead:
//   - sees "Move to…" on the chip of anyone in a unit they lead — and on nobody else's (another unit's member,
//     a name not on the roster, the lead's own other tab) — and moving them is ONE order onto a net the lead
//     can hear, its answer said in the board's own sentences.
//   - sees "Move everyone here (N) to…" on a net row for only the members of units they lead, never themselves, as one
//     order per 25 in the board's sentences (a lead without Dispatch had no such control anywhere).
//   - everyone else (a member who leads no unit) sees none of them: hidden, never greyed.

const h = vi.hoisted(() => ({
    user: { id: 7, name: 'Ann', timezone: 'UTC', role: 'Member' as string },
    rpc: null as unknown as ReturnType<typeof vi.fn>,
    open: true,
    setOpen: null as unknown as ReturnType<typeof vi.fn>,
    radioConfig: { configured: true, channelName: '' } as Record<string, unknown>,
    nets: null as unknown,
    inbox: { moves: [], calls: [] } as unknown,
    members: [] as Array<{ id: number; name: string; unit?: { id: number } }>,
    moveManyToNet: null as unknown as ReturnType<typeof vi.fn>,
    callReach: null as unknown as ReturnType<typeof vi.fn>,
    callNet: null as unknown as ReturnType<typeof vi.fn>,
    addToast: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('livekit-client', async () => (await import('./fixtures/fakeLiveKit')).fakeLiveKitModule);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ brandingConfig: {}, radioConfig: h.radioConfig, rpcAction: h.rpc, hydratedServiceRequests: [], operations: [] }),
    // Slice 3's comms writers: the order (the board's list form) and the all-stations call.
    useCommsNets: () => ({ moveManyToNet: h.moveManyToNet, callReach: h.callReach, callNet: h.callNet }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: h.members }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: h.radioConfig }) }));
vi.mock('../contexts/HIDPTTContext', () => ({
    useHIDPTT: () => ({
        isSupported: false, isPTTActive: false, pairedDeviceName: null, boundButtonLabel: null, isBinding: false, bindingPrompt: null, bindingError: null,
        bindGamepad: vi.fn(), bindHID: vi.fn(async () => undefined), cancelBinding: vi.fn(), unpair: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: h.open, setIsRadioOpen: h.setOpen }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => (subset === 'voice_nets' ? { voiceNets: h.nets } : { voiceInbox: h.inbox }),
    },
}));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));
vi.mock('../lib/audio/micLevel', () => ({ attachMicLevelMeter: () => null }));

const { lk, FakeAudioContext } = await import('./fixtures/fakeLiveKit');
const { RadioProvider, useRadio } = await import('../contexts/RadioContext');
// The carrier's code is here, as it is once the idle pass has warmed it.
await (await import('../lib/audio/livekit')).liveKit.load();
const RadioWidget = (await import('../components/ui/RadioWidget')).default;
const { preloadDockCode } = await import('../components/ui/radio/dockCode');
await preloadDockCode();

const CMD = 'radio-command';
const RESCUE = 'radio-rescue-1';
const UNIT = 'radio-unit-12';
const OTHER_UNIT = 'radio-unit-13';
const net = (over: Partial<VoiceNet> & Pick<VoiceNet, 'room' | 'name' | 'scope'>): VoiceNet => ({
    key: null, carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null,
    port: null, url: null, discordChannelId: null, ...over,
});
const NETS = {
    nets: [
        net({ key: 'channel:command', room: CMD, name: 'Command', scope: 'standing' }),
        net({ key: 'channel:rescue-1', room: RESCUE, name: 'Rescue 1', scope: 'standing' }),
        net({ key: 'unit:12', room: UNIT, name: '2nd Recovery', scope: 'unit', unitId: 12 }),
        net({ key: 'unit:13', room: OTHER_UNIT, name: 'Wing Blue', scope: 'unit', unitId: 13 }),
        net({ key: 'net:0f0f0f0f-0000-4000-8000-0000000000aa', carrier: 'discord_voice', room: null, name: 'Hangar Bay', scope: 'standing', url: 'https://discord.com/channels/1/2' }),
    ],
    startRoom: CMD,
    leadsUnitIds: [12],
};
/** The roster: Chen in the unit Ann leads, Okafor in another, Ann herself. */
const MEMBERS = [{ id: 9, name: 'Chen', unit: { id: 12 } }, { id: 4, name: 'Okafor', unit: { id: 13 } }, { id: 7, name: 'Ann', unit: { id: 12 } }];

let radio: ReturnType<typeof useRadio>;
const Probe: React.FC = () => {
    const value = useRadio();
    React.useEffect(() => { radio = value; }, [value]);
    return null;
};
const step = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const rowOf = (room: string) => {
    const row = screen.getAllByTestId('net-row').find((r) => r.getAttribute('data-room') === room);
    if (!row) throw new Error(`no row for ${room}`);
    return row;
};
/** The answer said on a row after a move made from it (the dock's moves say nothing in a toast). */
const answerOn = (room: string) => within(rowOf(room)).getByTestId('move-answer');
async function mountOn(...rooms: string[]) {
    render(<RadioProvider><Probe /><RadioWidget /></RadioProvider>);
    await step();
    for (const [i, room] of rooms.entries()) {
        const name = NETS.nets.find((n) => n.room === room)?.name ?? room;
        await act(async () => { await (i === 0 ? radio.talkOn({ room, name }) : radio.listenTo({ room, name })); });
    }
    await step();
}
/** Chen (in Ann's unit), Okafor (another unit's) and Ann's own other tab are on her unit's net. */
const peopleArrive = () => act(() => {
    lk.room(UNIT).arrive('9', 'Chen', 'talk');
    lk.room(UNIT).arrive('4', 'Okafor', 'talk');
    lk.room(UNIT).arrive('7', 'Ann', 'monitor');
});

beforeEach(() => {
    vi.useFakeTimers();
    lk.reset();
    localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn(() => true);
    h.user = { id: 7, name: 'Ann', timezone: 'UTC', role: 'Member' };
    h.open = true;
    h.setOpen = vi.fn();
    h.radioConfig = { configured: true, channelName: '' };
    h.nets = NETS;
    h.inbox = { moves: [], calls: [] };
    h.members = MEMBERS;
    h.moveManyToNet = vi.fn(async (ids: number[]) => ids.map((targetUserId) => ({ targetUserId, outcome: 'moved', moveId: '0f0f0f0f-0000-4000-8000-0000000000ab', expiresAt: '2030-01-01T00:00:00.000Z' })));
    h.callReach = vi.fn(async () => 2);
    h.callNet = vi.fn(async () => ({ reached: 2 }));
    h.addToast = vi.fn();
    h.rpc = vi.fn(async (action: string, payload: Record<string, unknown>) => {
        if (action === 'radio:auth') return { livekitToken: payload.roomName, url: 'wss://livekit.test' };
        if (action === 'radio:lease') return { expiresAt: new Date(Date.now() + 75_000).toISOString() };
        return {};
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
});

describe('a wing lead\'s "Move to…" (on the chip of anyone in a unit they lead)', () => {
    it('is on Chen\'s chip (Ann leads his unit) — not on Okafor\'s (another unit), nor on Ann\'s own other tab', async () => {
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        const row = rowOf(UNIT);
        expect(within(row).getByRole('button', { name: 'Move Chen to…' })).toBeInTheDocument();
        expect(within(row).queryByRole('button', { name: /Move Okafor/ })).toBeNull();
        expect(within(row).queryByRole('button', { name: /Move Ann/ })).toBeNull();
        // The others are still named, as people (never a greyed control).
        expect(within(row).getByText('Okafor')).toBeInTheDocument();
    });

    it('offers the nets the lead can hear but the one Chen is on, and sends ONE order, said in the board\'s words', async () => {
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        fireEvent.click(within(rowOf(UNIT)).getByRole('button', { name: 'Move Chen to…' }));
        await step();
        const menu = screen.getByRole('menu', { name: 'Move Chen to' });
        const offered = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
        // Never Wing Blue: Chen sits in unit 12, and the floor gives anyone but a manager their own unit's net alone (sweep-comms verify LOW 2).
        expect(offered).toEqual(['Command', 'Rescue 1']);
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rescue 1' })); });
        expect(h.moveManyToNet).toHaveBeenCalledTimes(1);
        expect(h.moveManyToNet).toHaveBeenCalledWith([9], RESCUE);
        expect(answerOn(UNIT)).toHaveTextContent("Moved Chen to Rescue 1. They're on duty.");
    });

    it('an order nobody answered may or may not have gone — said so, never "not moved", and never sent to a board the lead may not open', async () => {
        // A wing lead is a member without comms:manage; the Dispatch board is request:dispatch's (lib/navManifest.ts), which
        // a default Member does not hold. So the dock says what is known and points nowhere it cannot go.
        h.moveManyToNet
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockRejectedValueOnce(Object.assign(new Error('Something went wrong. (ref: r-7)'), { status: 500, requestId: 'r-7' }));
        await mountOn(UNIT);
        peopleArrive();
        await step();
        const moveChen = async (to: string) => {
            fireEvent.click(within(rowOf(UNIT)).getByRole('button', { name: 'Move Chen to…' }));
            await step();
            const menu = screen.getByRole('menu', { name: 'Move Chen to' });
            await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: to })); });
        };
        await moveChen('Command');
        expect(answerOn(UNIT)).toHaveTextContent("Couldn't reach MyRSI, so Chen may or may not have been moved.");
        await moveChen('Rescue 1');
        expect(answerOn(UNIT)).toHaveTextContent('Chen may or may not have been moved. (ref: r-7)');
        expect(answerOn(UNIT).textContent).not.toMatch(/not moved/);
        expect(answerOn(UNIT).textContent).not.toMatch(/board/i);
        expect(h.addToast).not.toHaveBeenCalled();
    });
});

describe('the dock\'s moves are painted at once', () => {
    const pickFor = async (who: string, to: string) => {
        fireEvent.click(within(rowOf(UNIT)).getByRole('button', { name: `Move ${who} to…` }));
        await step();
        await act(async () => { fireEvent.click(within(screen.getByRole('menu', { name: `Move ${who} to` })).getByRole('menuitem', { name: to })); });
    };
    const deferred = () => {
        let resolve: (v: unknown) => void = () => undefined;
        let reject: (e: unknown) => void = () => undefined;
        const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
        return { promise, resolve, reject };
    };
    const moved = (ids: number[]) => ids.map((targetUserId) => ({ targetUserId, outcome: 'moved', moveId: '0f0f0f0f-0000-4000-8000-0000000000ab', expiresAt: '2030-01-01T00:00:00.000Z' }));

    it('Chen shows moving to the net at once, before the answer, with no "Move to…" on him while it is out', async () => {
        const answer = deferred();
        h.moveManyToNet.mockImplementationOnce(() => answer.promise);
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        await pickFor('Chen', 'Rescue 1');
        const moving = within(rowOf(UNIT)).getByTestId('person-moving');
        expect(moving).toHaveTextContent('Chen');
        expect(moving).toHaveTextContent('Moving to Rescue 1');
        expect(within(rowOf(UNIT)).queryByRole('button', { name: 'Move Chen to…' })).toBeNull();
        expect(within(rowOf(UNIT)).queryByTestId('move-answer')).toBeNull();
        await act(async () => { answer.resolve(moved([9])); });
        expect(answerOn(UNIT)).toHaveTextContent("Moved Chen to Rescue 1. They're on duty.");
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a move made keeps its paint until LiveKit\'s reading moves him: then he is on the net he went to, unmarked', async () => {
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        await pickFor('Chen', 'Command');
        // A speaking light is not a reading of where people are: the paint holds.
        act(() => { lk.room(UNIT).speak('Okafor'); });
        await step();
        expect(within(rowOf(UNIT)).getByTestId('person-moving')).toHaveTextContent('Chen');
        act(() => { lk.room(UNIT).depart('9'); lk.room(CMD).arrive('9', 'Chen', 'talk'); });
        await step();
        expect(within(rowOf(UNIT)).getByTestId('net-people')).not.toHaveTextContent('Chen');
        expect(within(rowOf(CMD)).getByTestId('net-people')).toHaveTextContent('Chen');
        expect(screen.queryByTestId('person-moving')).toBeNull();
    });

    it('a move made that LiveKit never shows lets go of its paint after the grace', async () => {
        const { DOCK_MOVE_GRACE_MS } = await import('../components/ui/radio/useDockMoves');
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        await pickFor('Chen', 'Rescue 1');
        await step(DOCK_MOVE_GRACE_MS - 500);
        expect(within(rowOf(UNIT)).getByTestId('person-moving')).toHaveTextContent('Chen');
        await step(600);
        expect(within(rowOf(UNIT)).queryByTestId('person-moving')).toBeNull();
        expect(within(rowOf(UNIT)).getByRole('button', { name: 'Move Chen to…' })).toBeInTheDocument();
    });

    it('an ask lets go of the paint at the answer, which says he was asked', async () => {
        h.moveManyToNet.mockImplementationOnce(async () => [{ targetUserId: 9, outcome: 'asked', moveId: '0f0f0f0f-0000-4000-8000-0000000000ab', expiresAt: '2030-01-01T00:00:00.000Z' }]);
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        await pickFor('Chen', 'Rescue 1');
        await step();
        expect(within(rowOf(UNIT)).queryByTestId('person-moving')).toBeNull();
        expect(answerOn(UNIT)).toHaveTextContent("Asked Chen to join Rescue 1. They're off duty.");
        expect(answerOn(UNIT)).toHaveAttribute('role', 'status');
    });

    it('a second person moved from the same row goes at once, and the first one refused leaves the second painted', async () => {
        h.members = [...MEMBERS, { id: 11, name: 'Adeyemi', unit: { id: 12 } }];
        const first = deferred();
        const second = deferred();
        h.moveManyToNet.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
        await mountOn(UNIT, CMD);
        peopleArrive();
        act(() => { lk.room(UNIT).arrive('11', 'Adeyemi', 'talk'); });
        await step();
        await pickFor('Chen', 'Rescue 1');
        await pickFor('Adeyemi', 'Rescue 1');
        expect(h.moveManyToNet).toHaveBeenCalledTimes(2);
        expect(within(rowOf(UNIT)).getAllByTestId('person-moving')).toHaveLength(2);
        await act(async () => { first.reject(Object.assign(new Error('Chen is not in a unit you lead.'), { status: 403 })); });
        const still = within(rowOf(UNIT)).getAllByTestId('person-moving');
        expect(still).toHaveLength(1);
        expect(still[0]).toHaveTextContent('Adeyemi');
        expect(answerOn(UNIT)).toHaveTextContent('Chen was not moved. Chen is not in a unit you lead.');
    });

    it("a move answered while another from the row is out adds its lines: the first one's refusal stays said", async () => {
        h.members = [...MEMBERS, { id: 11, name: 'Adeyemi', unit: { id: 12 } }];
        const first = deferred();
        const second = deferred();
        h.moveManyToNet.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
        await mountOn(UNIT, CMD);
        peopleArrive();
        act(() => { lk.room(UNIT).arrive('11', 'Adeyemi', 'talk'); });
        await step();
        await pickFor('Chen', 'Rescue 1');
        await pickFor('Adeyemi', 'Rescue 1');
        await act(async () => { first.reject(Object.assign(new Error('Chen is not in a unit you lead.'), { status: 403 })); });
        await act(async () => { second.resolve(moved([11])); });
        await step();
        expect(answerOn(UNIT)).toHaveTextContent('Chen was not moved. Chen is not in a unit you lead.');
        expect(answerOn(UNIT)).toHaveTextContent("Moved Adeyemi to Rescue 1. They're on duty.");
        expect(h.addToast).not.toHaveBeenCalled();
        // Both answered: the next move from the row starts its answer afresh.
        await pickFor('Chen', 'Command');
        await step();
        expect(answerOn(UNIT)).toHaveTextContent("Moved Chen to Command. They're on duty.");
        expect(answerOn(UNIT)).not.toHaveTextContent('Adeyemi');
        expect(answerOn(UNIT)).not.toHaveTextContent('not moved');
    });

    it("a move refused after the dock body has gone (Push-to-talk settings open) is said by a toast, in the server's words", async () => {
        const answer = deferred();
        h.moveManyToNet.mockImplementationOnce(() => answer.promise);
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        await pickFor('Chen', 'Rescue 1');
        fireEvent.click(screen.getByRole('button', { name: 'Push-to-talk settings' }));
        await step();
        expect(screen.queryByTestId('net-stack')).toBeNull();
        await act(async () => { answer.reject(Object.assign(new Error('You can move only the members of a unit you lead.'), { status: 403 })); });
        await step();
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('Chen was not moved. You can move only the members of a unit you lead.', null, '', { variant: 'error' });
    });

    it('a move that may not have gone, answered with the stack hidden, is said by a toast; one made is not', async () => {
        const lost = deferred();
        const made = deferred();
        h.members = [...MEMBERS, { id: 11, name: 'Adeyemi', unit: { id: 12 } }];
        h.moveManyToNet.mockImplementationOnce(() => lost.promise).mockImplementationOnce(() => made.promise);
        await mountOn(UNIT, CMD);
        peopleArrive();
        act(() => { lk.room(UNIT).arrive('11', 'Adeyemi', 'talk'); });
        await step();
        await pickFor('Chen', 'Rescue 1');
        await pickFor('Adeyemi', 'Rescue 1');
        fireEvent.click(screen.getByRole('button', { name: 'Hide your nets' }));
        await step();
        expect(screen.queryByTestId('net-stack')).toBeNull();
        await act(async () => { made.resolve(moved([11])); });
        await step();
        expect(h.addToast).not.toHaveBeenCalled();
        await act(async () => { lost.reject(new TypeError('Failed to fetch')); });
        await step();
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith("Couldn't reach MyRSI, so Chen may or may not have been moved.", null, '', { variant: 'error' });
    });

    it('a refused order takes the paint back and says the server\'s words on the row, never in a toast; Dismiss clears it', async () => {
        h.moveManyToNet.mockRejectedValueOnce(Object.assign(new Error('You can move only the members of a unit you lead.'), { status: 403 }));
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        await pickFor('Chen', 'Rescue 1');
        await step();
        expect(within(rowOf(UNIT)).queryByTestId('person-moving')).toBeNull();
        expect(within(rowOf(UNIT)).getByRole('button', { name: 'Move Chen to…' })).toBeInTheDocument();
        expect(answerOn(UNIT)).toHaveTextContent('Chen was not moved. You can move only the members of a unit you lead.');
        expect(answerOn(UNIT)).toHaveAttribute('role', 'alert');
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(within(rowOf(UNIT)).getByRole('button', { name: 'Dismiss the answer' }));
        expect(within(rowOf(UNIT)).queryByTestId('move-answer')).toBeNull();
    });
});

describe('a wing lead\'s "All stations…" (on their unit\'s net row, a net they can hear)', () => {
    it('is on 2nd Recovery (Ann leads unit 12) and opens the composer for it; not on Command or another unit\'s net', async () => {
        await mountOn(UNIT, CMD, OTHER_UNIT);
        expect(within(rowOf(UNIT)).getByRole('button', { name: 'All stations…' })).toBeInTheDocument();
        expect(within(rowOf(CMD)).queryByRole('button', { name: 'All stations…' })).toBeNull();
        expect(within(rowOf(OTHER_UNIT)).queryByRole('button', { name: 'All stations…' })).toBeNull();
        await act(async () => { fireEvent.click(within(rowOf(UNIT)).getByRole('button', { name: 'All stations…' })); });
        await step();
        const composer = screen.getByTestId('all-stations-composer');
        expect(composer).toHaveTextContent('All stations · 2nd Recovery');
        expect(h.callReach).toHaveBeenCalledWith(UNIT);
    });
});

describe('a wing lead\'s "Move everyone here (N) to…"', () => {
    const everyone = (room: string) => within(rowOf(room)).queryByTestId('lead-move-everyone');
    const crowd = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 100 + i, name: `Pilot ${i + 1}`, unit: { id: 12 } }));

    it('counts only the people in units they lead: not another unit\'s, never themselves', async () => {
        await mountOn(UNIT, CMD);
        peopleArrive();
        act(() => { lk.room(UNIT).arrive('999', 'Guest'); });
        await step();
        expect(everyone(UNIT)).toHaveTextContent('Move everyone here (1) to…');
    });

    it('counts everyone on the net, not the four names the row has room for', async () => {
        h.members = [...MEMBERS, ...crowd(6)];
        await mountOn(UNIT);
        act(() => { for (const m of crowd(6)) lk.room(UNIT).arrive(String(m.id), m.name, 'talk'); });
        await step();
        expect(everyone(UNIT)).toHaveTextContent('Move everyone here (6) to…');
    });

    it('offers the nets the lead can hear but this one, and a pick is ONE order said in the board\'s words', async () => {
        h.members = [...MEMBERS, { id: 11, name: 'Adeyemi', unit: { id: 12 } }];
        await mountOn(UNIT, CMD);
        peopleArrive();
        act(() => { lk.room(UNIT).arrive('11', 'Adeyemi', 'talk'); });
        await step();
        fireEvent.click(everyone(UNIT) as HTMLElement);
        await step();
        const menu = screen.getByRole('menu', { name: 'Move everyone on 2nd Recovery to' });
        expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Command', 'Rescue 1']);
        h.moveManyToNet.mockImplementationOnce(async () => [
            { targetUserId: 9, outcome: 'moved', moveId: '0f0f0f0f-0000-4000-8000-0000000000ab', expiresAt: '2030-01-01T00:00:00.000Z' },
            { targetUserId: 11, outcome: 'refused' },
        ]);
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rescue 1' })); });
        expect(h.moveManyToNet).toHaveBeenCalledTimes(1);
        expect(h.moveManyToNet).toHaveBeenCalledWith([11, 9], RESCUE);
        expect(answerOn(UNIT)).toHaveTextContent("Moved Chen to Rescue 1. They're on duty.");
        expect(answerOn(UNIT)).toHaveTextContent("Adeyemi can't join that net, so they were not moved.");
    });

    it('past 25: one order per 25, in order, and one answer for all of them', async () => {
        h.members = [...MEMBERS, ...crowd(27)];
        await mountOn(UNIT);
        act(() => { for (const m of crowd(27)) lk.room(UNIT).arrive(String(m.id), m.name, 'talk'); });
        await step();
        expect(everyone(UNIT)).toHaveTextContent('Move everyone here (27) to…');
        fireEvent.click(everyone(UNIT) as HTMLElement);
        await step();
        await act(async () => { fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Command' })); });
        const sizes = h.moveManyToNet.mock.calls.map(([ids]) => (ids as number[]).length);
        expect(sizes).toEqual([25, 2]);
        expect(h.moveManyToNet.mock.calls.flatMap(([ids]) => ids as number[]).sort((a, b) => a - b)).toEqual(crowd(27).map((m) => m.id));
        expect(within(answerOn(UNIT)).getAllByRole('listitem')).toHaveLength(1);
        expect(answerOn(UNIT)).toHaveTextContent("Moved Pilot 1, Pilot 10 and 25 more to Command. They're on duty.");
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a chunk nobody answered is said so and the next still goes, and it never points at a board the lead may not open', async () => {
        h.members = [...MEMBERS, ...crowd(27)];
        h.moveManyToNet.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await mountOn(UNIT);
        act(() => { for (const m of crowd(27)) lk.room(UNIT).arrive(String(m.id), m.name, 'talk'); });
        await step();
        fireEvent.click(everyone(UNIT) as HTMLElement);
        await step();
        await act(async () => { fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Command' })); });
        expect(h.moveManyToNet).toHaveBeenCalledTimes(2);
        expect(answerOn(UNIT)).toHaveTextContent("Moved Pilot 8 and Pilot 9 to Command. They're on duty.");
        expect(answerOn(UNIT)).toHaveTextContent("Couldn't reach MyRSI, so Pilot 1, Pilot 10 and 23 more may or may not have been moved.");
        expect(answerOn(UNIT).textContent).not.toMatch(/board/i);
        expect(answerOn(UNIT)).toHaveAttribute('role', 'alert');
    });

    it('is on a listened net as well as the hot one', async () => {
        await mountOn(CMD, UNIT);
        peopleArrive();
        await step();
        expect(everyone(UNIT)).toHaveTextContent('Move everyone here (1) to…');
        expect(everyone(CMD)).toBeNull();
    });

    it('hidden when N is 0: only another unit\'s member and the lead on the net, or nobody', async () => {
        await mountOn(UNIT, CMD);
        expect(everyone(UNIT)).toBeNull();
        act(() => { lk.room(UNIT).arrive('4', 'Okafor', 'talk'); lk.room(UNIT).arrive('7', 'Ann', 'monitor'); });
        await step();
        expect(everyone(UNIT)).toBeNull();
    });

    it('hidden when there is no other net to move them to', async () => {
        h.nets = { ...NETS, nets: NETS.nets.filter((n) => n.room === UNIT), startRoom: UNIT };
        await mountOn(UNIT);
        peopleArrive();
        await step();
        expect(everyone(UNIT)).toBeNull();
    });
});

describe('everyone else: hidden, never greyed', () => {
    it('a member who leads no unit sees no "Move to…" and no "All stations…"', async () => {
        h.nets = { ...NETS, leadsUnitIds: [] };
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        expect(screen.queryByRole('button', { name: /^Move .* to…$/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'All stations…' })).toBeNull();
        expect(screen.queryByTestId('lead-move-everyone')).toBeNull();
        expect(within(rowOf(UNIT)).getByText('Chen')).toBeInTheDocument();
    });
});

describe('sweep (comms, 2026-11-21): a request\'s net is never a place a lead sends anyone', () => {
    // voice_nets lists a request's net because the lead is its party; each target is judged as themselves, so a member who
    // is not that request's client or responder is refused it. Offering it was a menu item that could only fail.
    const REQ = 'radio-req-SR-00042';
    const withRequest = () => ({ ...NETS, nets: [...NETS.nets, net({ key: null, room: REQ, name: 'SR-00042', scope: 'request', requestId: 'SR-00042' })] });

    it('"Move to…" lists the nets the lead hears but the request\'s', async () => {
        h.nets = withRequest();
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        fireEvent.click(within(rowOf(UNIT)).getByRole('button', { name: 'Move Chen to…' }));
        await step();
        expect(within(screen.getByRole('menu', { name: 'Move Chen to' })).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Command', 'Rescue 1']);
    });

    it('"Move everyone here" lists them too, without the request\'s', async () => {
        h.nets = withRequest();
        await mountOn(UNIT, CMD);
        peopleArrive();
        await step();
        fireEvent.click(within(rowOf(UNIT)).getByTestId('lead-move-everyone'));
        await step();
        expect(within(screen.getByRole('menu', { name: 'Move everyone on 2nd Recovery to' })).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Command', 'Rescue 1']);
    });
});
