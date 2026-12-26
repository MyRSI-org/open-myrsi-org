import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import React from 'react';
import type { CommsMoveCard, NetCallCard, VoiceNet } from '../types';

// =============================================================================
// The dock, executed for real (contexts/RadioContext.tsx) over a fake LiveKit (tests/fixtures/ fakeLiveKit.ts;
// every Room it makes, every mic track published into one) and a fake Web Audio graph.
//   - four rooms held at once, one hot; a fifth refused in words;
//   - the duck: a net below a talking net is lowered exactly −12 dB (×0.251), never 0;
//   - the order by buttons equals the order by drag;
//   - PTT keys the hot room only; PTT + n keys the nth without changing the hot net; a Ctrl / Alt / Meta key
//     turns the chord off; latch opens and closes.
//   - leases on every change and every 30 s, ended on close and on the tab's way out;
//   - a closed net leaves the set before the next renewal, whichever way it closed.
//   - an operation's net joins beside the others — nothing shuts the dock;
//   - a move switches after 3 s, Undo stops it and answers `undo`; an ask and an invite never switch by themselves;
//   - the member's stored voice_channel_name drives nothing (the "remote control" follow is retired).
// =============================================================================

const h = vi.hoisted(() => ({
    user: { id: 7, name: 'Ann', timezone: 'UTC', voiceChannelName: null as string | null, permissions: [] as string[] },
    branding: {} as Record<string, unknown>,
    /** Every sound the dock played, by url. */
    sounds: [] as string[],
    rpc: null as unknown as ReturnType<typeof vi.fn>,
    requests: [] as Array<{ id: string; status: string }>,
    ops: [] as Array<{ id: string; status: string }>,
    device: false,
    open: false,
    setOpen: null as unknown as ReturnType<typeof vi.fn>,
    radioConfig: { configured: true, channelName: '' } as Record<string, unknown>,
    nets: null as unknown,
    inbox: { moves: [], calls: [] } as unknown,
    /** voice_nets reads made, and a gate a test can hold them on. */
    netsReads: 0,
    netsGate: Promise.resolve() as Promise<void>,
    /** voice_nets answering 500: the server could not tell. */
    netsFail: false,
    leaseFails: 0,
    /** A room the server refuses a token for, with these words. */
    refuseRoom: null as string | null,
    refuseWords: '',
    /** A room whose token request is held open (the server slow to answer). */
    slowRoom: null as string | null,
    slowGate: Promise.resolve() as Promise<void>,
}));

vi.mock('livekit-client', async () => (await import('./fixtures/fakeLiveKit')).fakeLiveKitModule);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        brandingConfig: h.branding, radioConfig: h.radioConfig, rpcAction: h.rpc,
        hydratedServiceRequests: h.requests, operations: h.ops,
    }),
}));
vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: h.device }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: h.open, setIsRadioOpen: h.setOpen }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            if (subset === 'voice_nets') {
                h.netsReads += 1;
                await h.netsGate;
                if (h.netsFail) throw new Error('MyRSI couldn\'t read the nets just now. Try again.');
                return { voiceNets: h.nets };
            }
            if (subset === 'voice_inbox') return { voiceInbox: h.inbox };
            throw new Error(`unexpected subset ${subset}`);
        },
    },
}));
vi.mock('../lib/audioCache', () => ({ playCachedSound: (url: string) => { h.sounds.push(url); } }));
vi.mock('../lib/audio/micLevel', () => ({ attachMicLevelMeter: () => null }));

const { lk, audio, FakeAudioContext, DisconnectReason } = await import('./fixtures/fakeLiveKit');
const { RadioProvider, useRadio, LEASE_SETTLE_MS, NETS_RELAY_COOLDOWN_MS } = await import('../contexts/RadioContext');
// The carrier's code is here, as it is once the idle pass has warmed it.
await (await import('../lib/audio/livekit')).liveKit.load();
const { DUCK_GAIN } = await import('../lib/audio/netMix');
const { DOCK_WORDS, PTT_PREFS_STORE, DOCK_STACK_STORE, MIC_MUTE_STORE } = await import('../lib/voiceDock');
const { VOICE_LEASE_RENEW_MS, MOVE_UNDO_MS, parseVoiceNets, parseVoiceInbox } = await import('../lib/commsVoice');

// ── The nets ─────────────────────────────────────────────────────────────────────────────────────
const CMD = 'radio-command';
const LOG = 'radio-logistics';
const UNIT = 'radio-unit-12';
const REQ = 'radio-req-SR-K3F9QZ';
const OP_ID = '0f0f0f0f-0000-4000-8000-000000000001';
const OP = `op-radio-${OP_ID}`;
const TAC = 'radio-tac-3';
const RESCUE = 'radio-rescue-1';

const net = (over: Partial<VoiceNet> & Pick<VoiceNet, 'room' | 'name' | 'scope'>): VoiceNet => ({
    key: null, carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null,
    port: null, url: null, discordChannelId: null, ...over,
});
const NETS = {
    nets: [
        net({ key: 'channel:command', room: CMD, name: 'Command', scope: 'standing' }),
        net({ key: 'channel:logistics', room: LOG, name: 'Logistics', scope: 'standing' }),
        net({ key: 'channel:tac-3', room: TAC, name: 'Tac 3', scope: 'standing' }),
        net({ key: 'channel:rescue-1', room: RESCUE, name: 'Rescue 1', scope: 'standing' }),
        net({ key: 'unit:12', room: UNIT, name: '2nd Recovery', scope: 'unit', unitId: 12 }),
        net({ room: REQ, name: 'Request SR-K3F9QZ', scope: 'request', requestId: 'SR-K3F9QZ' }),
    ],
    startRoom: CMD,
    leadsUnitIds: [],
};

const MOVE_ID = '1e1e1e1e-0000-4000-8000-000000000001';
const card = (outcome: CommsMoveCard['outcome'], over: Partial<CommsMoveCard> = {}): CommsMoveCard => ({
    id: MOVE_ID, outcome, room: RESCUE, netName: 'Rescue 1', actorName: 'Okafor', fromRoom: CMD, reason: null,
    createdAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(), ...over,
});

// ── Harness ──────────────────────────────────────────────────────────────────────────────────────
let radio: ReturnType<typeof useRadio>;
const Probe: React.FC = () => {
    const value = useRadio();
    React.useEffect(() => { radio = value; }, [value]);
    return null;
};
const app = () => <RadioProvider><Probe /></RadioProvider>;
const step = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const calls = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p as Record<string, unknown>);
const leases = () => calls('radio:lease').map((p) => ({ talk: p.talk, monitors: [...(p.monitors as string[])].sort() }));

async function mount() {
    const view = render(app());
    await step();
    return view;
}
/** Voice on with these nets: the first hot, the rest listened to, each joined. */
async function hold(...rooms: string[]) {
    for (const [i, room] of rooms.entries()) {
        const name = NETS.nets.find((n) => n.room === room)?.name ?? room;
        await act(async () => { await (i === 0 ? radio.talkOn({ room, name }) : radio.listenTo({ room, name })); });
    }
    await step();
}
/** Listen to one more net (never the hot one, unless the radio was empty). */
async function listen(room: string) {
    const name = NETS.nets.find((n) => n.room === room)?.name ?? room;
    await act(async () => { await radio.listenTo({ room, name }); });
    await step();
}
/** A remote voice on a net: the room's bus is the one its track's source feeds. */
function busOf(room: string) {
    const ctx = audio.ctx;
    const el = document.createElement('audio');
    const before = ctx.sources.length;
    lk.room(room).emit('trackSubscribed', { sid: `T-${room}-${before}`, kind: 'audio', attach: () => el, detach: () => [el] });
    const source = ctx.sources[before];
    if (!source) throw new Error(`no source for ${room}`);
    return source.out[0] as InstanceType<typeof FakeAudioContext>['gains'][number];
}

beforeEach(() => {
    vi.useFakeTimers();
    lk.reset();
    audio.reset();
    localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn(() => true);
    h.user = { id: 7, name: 'Ann', timezone: 'UTC', voiceChannelName: null, permissions: [] };
    h.branding = {};
    h.sounds = [];
    h.requests = [];
    h.ops = [];
    h.device = false;
    h.open = false;
    h.setOpen = vi.fn();
    h.radioConfig = { configured: true, channelName: '' };
    h.nets = NETS;
    h.inbox = { moves: [], calls: [] };
    h.netsReads = 0;
    h.netsGate = Promise.resolve();
    h.netsFail = false;
    h.leaseFails = 0;
    h.slowRoom = null;
    h.slowGate = Promise.resolve();
    h.refuseRoom = null;
    h.refuseWords = '';
    h.rpc = vi.fn(async (action: string, payload: Record<string, unknown>) => {
        switch (action) {
            case 'radio:auth':
                if (payload.roomName === h.refuseRoom) throw new Error(h.refuseWords);
                if (payload.roomName === h.slowRoom) await h.slowGate;
                return { livekitToken: payload.roomName, url: 'wss://livekit.test' };
            case 'radio:op_auth': return { livekitToken: `op-radio-${String(payload.operationId)}`, url: 'wss://livekit.test', roomName: `op-radio-${String(payload.operationId)}` };
            case 'radio:lease':
                if (h.leaseFails > 0) {
                    h.leaseFails -= 1;
                    throw new Error('You can\'t join that net.');
                }
                return { expiresAt: new Date(Date.now() + 75_000).toISOString() };
            case 'radio:lease_end': return { ended: true };
            case 'radio:set_listen': return { listen: payload.listen };
            case 'radio:answer_move': return { state: payload.answer === 'undo' ? 'undone' : payload.answer === 'decline' ? 'declined' : 'accepted' };
            default: return {};
        }
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
});

describe('the fixtures are the contract\'s shapes', () => {
    it('voice_nets and voice_inbox land through the real guards', () => {
        expect(parseVoiceNets(NETS)).not.toBeNull();
        expect(parseVoiceInbox({ moves: [card('moved')], calls: [] })).not.toBeNull();
    });
});

describe('hear several nets, talk on one', () => {
    it('four rooms at once, one hot: a token each, marked talk or listening; a fifth is refused in words', async () => {
        await mount();
        await hold(CMD, LOG, UNIT, OP);
        expect(lk.live().sort()).toEqual([CMD, LOG, OP, UNIT].sort());
        expect(radio.nets.map((n) => [n.room, n.listen, n.joining])).toEqual([
            [CMD, 'talk', false], [LOG, 'monitor', false], [UNIT, 'monitor', false], [OP, 'monitor', false],
        ]);
        expect(radio.talkRoom).toBe(CMD);
        expect(calls('radio:auth').map((p) => [p.roomName, p.listen])).toEqual([[CMD, 'talk'], [LOG, 'monitor'], [UNIT, 'monitor']]);
        // The operation's net through its own minter (the op gate), beside the dock's other nets.
        expect(calls('radio:op_auth')).toEqual([{ operationId: OP_ID, listen: 'monitor' }]);
        await act(async () => { await radio.listenTo({ room: TAC, name: 'Tac 3' }); });
        expect(radio.error).toBe(DOCK_WORDS.full);
        expect(lk.live()).not.toContain(TAC);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.full);
    });

    it('the first net is hot even when listened to; Talk here swaps, saying both sides (radio:set_listen twice)', async () => {
        await mount();
        await act(async () => { await radio.listenTo({ room: LOG, name: 'Logistics' }); });
        await step();
        expect(radio.talkRoom).toBe(LOG);
        await listen(CMD);
        expect(radio.talkRoom).toBe(LOG);
        h.rpc.mockClear();
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        expect(radio.talkRoom).toBe(CMD);
        expect(calls('radio:set_listen')).toEqual([{ roomName: LOG, listen: 'monitor' }, { roomName: CMD, listen: 'talk' }]);
        expect(calls('radio:auth')).toEqual([]);
    });

    it('leaving the hot net hands the key to the highest net left, and says so on it', async () => {
        await mount();
        await hold(CMD, LOG, UNIT);
        h.rpc.mockClear();
        act(() => radio.stopListening(CMD));
        await step();
        expect(radio.talkRoom).toBe(LOG);
        expect(lk.live().sort()).toEqual([LOG, UNIT]);
        expect(calls('radio:set_listen')).toEqual([{ roomName: LOG, listen: 'talk' }]);
    });

    it('a join the server refuses is said in its words (no support reference) and joins nothing', async () => {
        await mount();
        await hold(CMD);
        h.refuseRoom = LOG;
        h.refuseWords = 'You can\'t join that net. (ref: 1a2b3c)';
        await act(async () => { await radio.listenTo({ room: LOG, name: 'Logistics' }); });
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(radio.notices.map((n) => n.text)).toContain('Logistics: You can\'t join that net.');
        expect(lk.live()).toEqual([CMD]);
    });

    it('a refused join names LiveKit\'s refusal and leaves the rest of the radio as it was', async () => {
        await mount();
        await hold(CMD);
        lk.failConnect.add(LOG);
        await act(async () => { await radio.listenTo({ room: LOG, name: 'Logistics' }); });
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.livekitRefused);
        expect(lk.live()).toEqual([CMD]);
    });
});

describe('lowered 12 dB below a talking net, never muted', () => {
    it('someone talking on a net lowers every net below it to exactly ×0.251, and lifts it again', async () => {
        await mount();
        await hold(CMD, LOG, UNIT, REQ);
        const bus = { [CMD]: busOf(CMD), [LOG]: busOf(LOG), [UNIT]: busOf(UNIT), [REQ]: busOf(REQ) };
        act(() => lk.room(LOG).speak('Chen'));
        await step();
        expect(radio.nets.map((n) => n.lowered)).toEqual([false, false, true, true]);
        expect(bus[CMD].gain.value).toBe(1);
        expect(bus[LOG].gain.value).toBe(1);
        expect(bus[UNIT].gain.value).toBe(DUCK_GAIN);
        expect(bus[REQ].gain.value).toBe(DUCK_GAIN);
        expect(DUCK_GAIN).toBeCloseTo(0.251, 3);
        // Never 0, whatever has been said on which net.
        act(() => lk.room(CMD).speak('Okafor'));
        await step();
        expect(radio.nets.map((n) => n.lowered)).toEqual([false, true, true, true]);
        for (const g of Object.values(bus)) expect(Math.min(...g.gain.targets, g.gain.value)).toBeGreaterThan(0);
        act(() => { lk.room(CMD).speak(); lk.room(LOG).speak(); });
        await step();
        expect(radio.nets.every((n) => !n.lowered)).toBe(true);
        expect(Object.values(bus).map((g) => g.gain.value)).toEqual([1, 1, 1, 1]);
        // The talker is marked on the net's people.
        act(() => { lk.room(UNIT).arrive('9', 'Chen', 'talk'); lk.room(UNIT).speak('Chen'); });
        await step();
        expect(radio.live[UNIT].people).toEqual([{ identity: '9', name: 'Chen', listening: false, speaking: true }]);
    });

    it('the priority follows the order: a net moved above the talking one is no longer lowered', async () => {
        await mount();
        await hold(CMD, LOG, UNIT);
        act(() => lk.room(LOG).speak('Chen'));
        await step();
        expect(radio.nets.find((n) => n.room === UNIT)?.lowered).toBe(true);
        act(() => radio.move(UNIT, -1));
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, UNIT, LOG]);
        expect(radio.nets.find((n) => n.room === UNIT)?.lowered).toBe(false);
    });

    it('placement is per net and lands on its panner', async () => {
        await mount();
        await hold(CMD, LOG);
        act(() => radio.setPan(LOG, 'left'));
        await step();
        expect(radio.nets.find((n) => n.room === LOG)?.pan).toBe('left');
        const bus = busOf(LOG);
        const panner = bus.out[0] as { pan: { value: number } };
        expect(panner.pan.value).toBe(-1);
    });

    it('a listener is shown listening to everyone on the net', async () => {
        await mount();
        await hold(CMD);
        act(() => { lk.room(CMD).arrive('3', 'Dispatch', 'monitor'); lk.room(CMD).arrive('4', 'Okafor', 'talk'); lk.room(CMD).arrive('5', 'Old Tab'); });
        await step();
        expect(radio.live[CMD].people.map((p) => [p.name, p.listening])).toEqual([['Dispatch', true], ['Okafor', false], ['Old Tab', false]]);
    });
});

describe('the order by buttons equals the order by drag', () => {
    it('every drag lands where the same number of ▲▼ presses lands', async () => {
        await mount();
        await hold(CMD, LOG, UNIT, REQ);
        const start = radio.nets.map((n) => n.room);
        act(() => radio.moveTo(REQ, 0));
        await step();
        const dragged = radio.nets.map((n) => n.room);
        act(() => radio.moveTo(REQ, 3));
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual(start);
        for (let i = 0; i < 3; i += 1) act(() => radio.move(REQ, -1));
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual(dragged);
        expect(dragged).toEqual([REQ, CMD, LOG, UNIT]);
        expect(radio.talkRoom).toBe(CMD);
    });
});

describe('push-to-talk: the hot net, PTT + n, the modifier rule, latch', () => {
    it('the key opens the mic on the hot net only, and closes it on release', async () => {
        await mount();
        await hold(CMD, LOG, UNIT);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        expect(radio.isTransmitting).toBe(true);
        expect(radio.transmitRoom).toBe(CMD);
        expect(lk.captures).toBe(1);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([]);
        expect(radio.isTransmitting).toBe(false);
        // Keyed again: the same published clone is unmuted, not a second capture.
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        expect(lk.room(CMD).published).toHaveLength(1);
        expect(lk.captures).toBe(1);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        await step();
    });

    it('PTT + 2 answers the second net without changing the hot net; releasing the number goes back to it', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'hold' }));
        await mount();
        await hold(CMD, LOG, UNIT);
        fireEvent.keyDown(window, { code: 'KeyV' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyDown(window, { code: 'Digit2' });
        await step();
        expect(lk.keyed()).toEqual([LOG]);
        expect(radio.transmitRoom).toBe(LOG);
        expect(radio.talkRoom).toBe(CMD);
        fireEvent.keyDown(window, { code: 'Numpad3' });
        await step();
        expect(lk.keyed()).toEqual([UNIT]);
        fireEvent.keyUp(window, { code: 'Numpad3' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        expect(lk.keyed()).toEqual([]);
        expect(radio.talkRoom).toBe(CMD);
    });

    it('a number with no key held, or held with a Ctrl / Alt / Meta key, answers nothing', async () => {
        await mount();
        await hold(CMD, LOG);
        fireEvent.keyDown(window, { code: 'Digit2' });
        await step();
        expect(lk.keyed()).toEqual([]);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        fireEvent.keyDown(window, { code: 'Digit2' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyUp(window, { code: 'Digit2' });
        fireEvent.keyUp(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([]);
    });

    it('Hold to answer keys a listened net and leaves the hot net hot', async () => {
        await mount();
        await hold(CMD, LOG);
        act(() => radio.answerHold(LOG, true));
        await step();
        expect(lk.keyed()).toEqual([LOG]);
        expect(radio.talkRoom).toBe(CMD);
        act(() => radio.answerHold(LOG, false));
        await step();
        expect(lk.keyed()).toEqual([]);
    });

    it('a key held while the window loses focus closes the mic (no stuck transmit)', async () => {
        await mount();
        await hold(CMD);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.blur(window);
        await step();
        expect(lk.keyed()).toEqual([]);
    });

    it('latch: one press opens the mic, the next closes it; Close mic closes it too', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        await mount();
        await hold(CMD, LOG);
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        expect(radio.latched).toBe(true);
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        expect(radio.latched).toBe(false);
        expect(lk.keyed()).toEqual([]);
        act(() => radio.pttPress());
        await step();
        expect(radio.latched).toBe(true);
        act(() => radio.closeMic());
        await step();
        expect(radio.latched).toBe(false);
        expect(lk.keyed()).toEqual([]);
    });

    it('a mic the browser refuses: no open mic is claimed, latch included, and the dock says why', async () => {
        lk.refuseMic = true;
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        await mount();
        await hold(CMD);
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        expect(radio.isTransmitting).toBe(false);
        expect(radio.latched).toBe(false);
        expect(radio.micBlocked).toBe(true);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.micRefused);
        expect(lk.keyed()).toEqual([]);
    });

    it('a device button keys the hot net while it is held', async () => {
        const view = await mount();
        await hold(CMD, LOG);
        h.device = true;
        view.rerender(app());
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        h.device = false;
        view.rerender(app());
        await step();
        expect(lk.keyed()).toEqual([]);
    });

    it('the org\'s default key, unless this browser chose another', async () => {
        h.radioConfig = { configured: true, channelName: '', pttKey: 'F13' };
        await mount();
        expect(radio.pttKey).toBe('F13');
        expect(radio.orgPttKey).toBe('F13');
        act(() => radio.setPttPrefs({ key: 'KeyV', mode: 'hold' }));
        await step();
        expect(radio.pttKey).toBe('KeyV');
        expect(JSON.parse(localStorage.getItem(PTT_PREFS_STORE) ?? 'null')).toEqual({ key: 'KeyV', mode: 'hold' });
    });
});

describe('the mic mute: nothing transmits while muted, every net still heard', () => {
    it('muted: the key, Hold to talk, Hold to answer and a device publish no audio, and nothing claims an open mic', async () => {
        const view = await mount();
        await hold(CMD, LOG);
        act(() => radio.setMicMuted(true));
        await step();
        expect(radio.micMuted).toBe(true);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        act(() => radio.pttPress());
        await step();
        act(() => radio.answerHold(LOG, true));
        await step();
        h.device = true;
        view.rerender(app());
        await step();
        expect(lk.room(CMD).published).toEqual([]);
        expect(lk.room(LOG).published).toEqual([]);
        expect(lk.keyed()).toEqual([]);
        expect(radio.isTransmitting).toBe(false);
        // Still in both nets, hearing them: the mute is the mic's alone.
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, LOG]);
        expect(radio.talkRoom).toBe(CMD);
    });

    it('latch while muted opens nothing: no latch, no open-mic bar', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        await mount();
        await hold(CMD);
        act(() => radio.setMicMuted(true));
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        expect(radio.latched).toBe(false);
        expect(lk.keyed()).toEqual([]);
        expect(lk.room(CMD).published).toEqual([]);
    });

    it('muting with the mic open closes it at once (a held key, and a latch); unmute lets the key work again', async () => {
        await mount();
        await hold(CMD);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        act(() => radio.setMicMuted(true));
        await step();
        expect(lk.keyed()).toEqual([]);
        expect(radio.isTransmitting).toBe(false);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        act(() => radio.setMicMuted(false));
        await step();
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        await step();

        act(() => radio.setPttPrefs({ key: 'KeyV', mode: 'latch' }));
        act(() => radio.pttPress());
        await step();
        expect(radio.latched).toBe(true);
        expect(lk.keyed()).toEqual([CMD]);
        act(() => radio.setMicMuted(true));
        await step();
        expect(radio.latched).toBe(false);
        expect(lk.keyed()).toEqual([]);
    });

    it('remembered by this browser: a fresh dock comes back muted, and Unmute is remembered too', async () => {
        const first = await mount();
        act(() => radio.setMicMuted(true));
        await step();
        expect(JSON.parse(localStorage.getItem(MIC_MUTE_STORE) ?? 'null')).toBe(true);
        first.unmount();
        await mount();
        expect(radio.micMuted).toBe(true);
        act(() => radio.setMicMuted(false));
        await step();
        expect(JSON.parse(localStorage.getItem(MIC_MUTE_STORE) ?? 'null')).toBe(false);
    });

    it('with the browser\'s storage refused, the dock starts unmuted and the mute still works for the visit', async () => {
        const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        try {
            await mount();
            expect(radio.micMuted).toBe(false);
            await hold(CMD);
            act(() => radio.setMicMuted(true));
            await step();
            expect(radio.micMuted).toBe(true);
            fireEvent.keyDown(window, { code: 'ControlRight' });
            await step();
            expect(lk.keyed()).toEqual([]);
            fireEvent.keyUp(window, { code: 'ControlRight' });
        } finally {
            get.mockRestore();
            set.mockRestore();
        }
    });
});

describe('the lease', () => {
    it('is sent on every change, renewed every 30 s, and ended when voice goes off', async () => {
        await mount();
        await hold(CMD);
        await step(LEASE_SETTLE_MS);
        expect(leases()).toEqual([{ talk: CMD, monitors: [] }]);
        await listen(LOG);
        await step(LEASE_SETTLE_MS);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [LOG] });
        const before = leases().length;
        await step(VOICE_LEASE_RENEW_MS);
        expect(leases().length).toBe(before + 1);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [LOG] });
        await step(VOICE_LEASE_RENEW_MS);
        expect(leases().length).toBe(before + 2);
        act(() => radio.setIsEnabled(false));
        await step(LEASE_SETTLE_MS);
        expect(calls('radio:lease_end')).toHaveLength(1);
        expect(lk.live()).toEqual([]);
        const after = leases().length;
        await step(VOICE_LEASE_RENEW_MS * 2);
        expect(leases().length).toBe(after);
    });

    it('a net still joining is not reported; it joins the report once it is in', async () => {
        await mount();
        await hold(CMD);
        await step(LEASE_SETTLE_MS);
        let release: () => void = () => undefined;
        h.slowRoom = LOG;
        h.slowGate = new Promise<void>((r) => { release = r; });
        let pending: Promise<void> = Promise.resolve();
        await act(async () => { pending = radio.listenTo({ room: LOG, name: 'Logistics' }); });
        await step(VOICE_LEASE_RENEW_MS);
        expect(radio.nets.find((n) => n.room === LOG)?.joining).toBe(true);
        expect(leases().every((l) => !l.monitors.includes(LOG))).toBe(true);
        await act(async () => { release(); await pending; });
        await step(LEASE_SETTLE_MS);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [LOG] });
    });

    it('a burst of changes is one report; nothing is sent before a room is joined', async () => {
        await mount();
        await hold(CMD, LOG, UNIT);
        await step(LEASE_SETTLE_MS);
        expect(leases()).toEqual([{ talk: CMD, monitors: [LOG, UNIT].sort() }]);
    });

    it('the tab\'s way out ends the lease with a beacon and leaves every room', async () => {
        await mount();
        await hold(CMD, LOG);
        await step(LEASE_SETTLE_MS);
        window.dispatchEvent(new Event('pagehide'));
        const beacon = navigator.sendBeacon as unknown as ReturnType<typeof vi.fn>;
        expect(beacon).toHaveBeenCalledTimes(1);
        const [url, blob] = beacon.mock.calls[0] as [string, Blob];
        expect(url).toBe('/api/services');
        expect(JSON.parse(await blob.text())).toEqual({ action: 'radio:lease_end', payload: {} });
        expect(lk.live()).toEqual([]);
    });
});

describe('the cut reaches the dock: one line, no reason, and never a rejoin', () => {
    /** The next `radio:lease` answers this `lost`, as the server does; every other one as usual. */
    function loseOnNextLease(lost: unknown) {
        const usual = h.rpc.getMockImplementation() as (action: string, payload: Record<string, unknown>) => Promise<unknown>;
        let spent = false;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'radio:lease' && !spent) {
                spent = true;
                return { expiresAt: new Date(Date.now() + 75_000).toISOString(), lost };
            }
            return usual(action, payload);
        });
    }
    const tokensFor = (room: string) => h.rpc.mock.calls.filter(([a, p]) => (a === 'radio:auth' && (p as { roomName?: unknown }).roomName === room)
        || (a === 'radio:op_auth' && room === `op-radio-${String((p as { operationId?: unknown }).operationId)}`)).length;
    const words = () => radio.notices.map((n) => ({ tone: n.tone, text: n.text }));

    it.each([
        ['a unit net', UNIT, '2nd Recovery'],
        ['a standing net', LOG, 'Logistics'],
        ['a request\'s net', REQ, 'Request SR-K3F9QZ'],
        ['an operation\'s net, which no list can correct', OP, OP],
    ])('%s the renewal names: it leaves with the one line, the rest keep talking, and the set is reported at once', async (_what, room, name) => {
        await mount();
        await hold(CMD, room);
        await step(LEASE_SETTLE_MS);
        const tokens = tokensFor(room);
        loseOnNextLease([room]);
        await step(VOICE_LEASE_RENEW_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(lk.live()).toEqual([CMD]);
        expect(radio.talkRoom).toBe(CMD);
        expect(words()).toEqual([{ tone: 'info', text: DOCK_WORDS.netNotYours(name) }]);
        await step(LEASE_SETTLE_MS);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
        // Time passes, renewals run: it stays gone, and nothing asks for its token again.
        await step(VOICE_LEASE_RENEW_MS * 2);
        expect(tokensFor(room)).toBe(tokens);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
    });

    it('the hot net lost: the highest net left takes over, as when a member leaves it themselves', async () => {
        await mount();
        await hold(UNIT, CMD);
        await step(LEASE_SETTLE_MS);
        loseOnNextLease([UNIT]);
        await step(VOICE_LEASE_RENEW_MS);
        expect(radio.talkRoom).toBe(CMD);
        await step(LEASE_SETTLE_MS);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
    });

    it('the only net lost: the lease ends, nothing is left to renew', async () => {
        await mount();
        await hold(UNIT);
        await step(LEASE_SETTLE_MS);
        loseOnNextLease([UNIT]);
        await step(VOICE_LEASE_RENEW_MS);
        expect(radio.nets).toEqual([]);
        await step(LEASE_SETTLE_MS);
        expect(calls('radio:lease_end')).toHaveLength(1);
    });

    it('a lost room the dock no longer holds says nothing, and an answer off the contract drops nothing', async () => {
        await mount();
        await hold(CMD, LOG);
        await step(LEASE_SETTLE_MS);
        loseOnNextLease([UNIT]);
        await step(VOICE_LEASE_RENEW_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, LOG]);
        expect(radio.notices).toEqual([]);
        loseOnNextLease('radio-logistics');
        await step(VOICE_LEASE_RENEW_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, LOG]);
        expect(radio.notices).toEqual([]);
    });

    it('LiveKit removing the member: the same line in info, out of the stack, and no rejoin however long it waits', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step(LEASE_SETTLE_MS);
        const tokens = tokensFor(UNIT);
        const rooms = lk.rooms.length;
        act(() => lk.room(UNIT).serverClose(DisconnectReason.PARTICIPANT_REMOVED));
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(words()).toEqual([{ tone: 'info', text: DOCK_WORDS.netNotYours('2nd Recovery') }]);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
        await step(VOICE_LEASE_RENEW_MS * 3);
        expect(tokensFor(UNIT)).toBe(tokens);
        expect(lk.rooms.length).toBe(rooms);
        expect(JSON.parse(String(localStorage.getItem(DOCK_STACK_STORE))).order).toEqual([CMD]);
    });

    it('removed and then named by the renewal: the member hears the line once', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step(LEASE_SETTLE_MS);
        act(() => lk.room(UNIT).serverClose(DisconnectReason.PARTICIPANT_REMOVED));
        loseOnNextLease([UNIT]);
        await step(VOICE_LEASE_RENEW_MS);
        expect(words()).toEqual([{ tone: 'info', text: DOCK_WORDS.netNotYours('2nd Recovery') }]);
    });

    it('named by the renewal and then disconnected by the leaving: no second line, and never "dropped"', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step(LEASE_SETTLE_MS);
        loseOnNextLease([UNIT]);
        await step(VOICE_LEASE_RENEW_MS);
        await step(LEASE_SETTLE_MS);
        expect(words()).toEqual([{ tone: 'info', text: DOCK_WORDS.netNotYours('2nd Recovery') }]);
    });

    it('a connection that merely drops still says so in warn: only a removal is the cut', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step(LEASE_SETTLE_MS);
        act(() => lk.room(UNIT).serverClose(DisconnectReason.UNKNOWN_REASON));
        expect(words()).toEqual([{ tone: 'warn', text: DOCK_WORDS.netDropped('2nd Recovery') }]);
    });
});

describe('a closed net leaves the set before the next renewal', () => {
    async function heldAndReported(...rooms: string[]) {
        await mount();
        await hold(...rooms);
        await step(LEASE_SETTLE_MS);
    }

    it('LiveKit deleting the room (request closed, operation concluded): out of the set, said, reported at once', async () => {
        await heldAndReported(CMD, REQ, OP);
        act(() => lk.room(REQ).serverClose(DisconnectReason.ROOM_DELETED));
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, OP]);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [OP] });
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.netClosed('Request SR-K3F9QZ'));
        await step(VOICE_LEASE_RENEW_MS);
        expect(leases().slice(-2).every((l) => !l.monitors.includes(REQ) && l.talk !== REQ)).toBe(true);
    });

    it('the request closing (its row moves out of the open set) drops its net even with LiveKit still up', async () => {
        const view = await mount();
        await hold(CMD, REQ);
        await step(LEASE_SETTLE_MS);
        h.requests = [{ id: 'SR-K3F9QZ', status: 'Success' }];
        view.rerender(app());
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(lk.live()).toEqual([CMD]);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
    });

    it('the operation leaving Active drops its net', async () => {
        const view = await mount();
        await hold(CMD, OP);
        await step(LEASE_SETTLE_MS);
        h.ops = [{ id: OP_ID.toUpperCase(), status: 'Active' }];
        view.rerender(app());
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, OP]);
        h.ops = [{ id: OP_ID, status: 'Concluded' }];
        view.rerender(app());
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
    });

    it('a net voice_nets no longer lists (moved out of the unit) leaves on the user-update relay', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step(LEASE_SETTLE_MS);
        h.nets = { ...NETS, nets: NETS.nets.filter((n) => n.room !== UNIT) };
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:user-update')); });
        await step(LEASE_SETTLE_MS);
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.netNotYours('2nd Recovery'));
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
    });

    it('a refused lease reads the nets again, drops what can no longer be held, and reports at once', async () => {
        await mount();
        await hold(CMD, UNIT);
        h.nets = { ...NETS, nets: NETS.nets.filter((n) => n.room !== UNIT) };
        h.leaseFails = 1;
        await step(LEASE_SETTLE_MS);
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
        expect(radio.leaseTrouble).toBe(false);
    });

    it('a refused lease and a nets read the server could not answer (a blip): the dock keeps every net and says nothing was lost', async () => {
        await mount();
        await hold(CMD, UNIT);
        h.netsFail = true;
        h.leaseFails = 1;
        await step(LEASE_SETTLE_MS);
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room).sort()).toEqual([CMD, UNIT].sort());
        expect(radio.notices.map((n: { text: string }) => n.text)).not.toContain(DOCK_WORDS.netNotYours('Command'));
        expect(lk.live().sort()).toEqual([CMD, UNIT].sort());
    });
});

describe('nothing shuts the dock, and the stored net drives nothing', () => {
    it('an operation\'s net joins beside the nets already held', async () => {
        await mount();
        await hold(CMD, LOG);
        await act(async () => { await radio.talkOn({ room: OP, name: 'Op Thunder' }); });
        await step();
        expect(radio.isEnabled).toBe(true);
        expect(lk.live().sort()).toEqual([CMD, LOG, OP].sort());
        expect(radio.talkRoom).toBe(OP);
    });

    it('a record naming a net (voice_channel_name, written through for rollback only) joins nothing', async () => {
        const view = await mount();
        act(() => radio.setIsEnabled(true));
        await step();
        h.user = { ...h.user, voiceChannelName: LOG };
        view.rerender(app());
        await step(5_000);
        expect(lk.rooms).toEqual([]);
        expect(calls('radio:auth')).toEqual([]);
    });

    it('turning voice on rejoins this browser\'s nets, else the member\'s open request\'s net, else the org\'s start net', async () => {
        localStorage.setItem(DOCK_STACK_STORE, JSON.stringify({ order: [LOG, UNIT, 'radio-gone'], talkRoom: UNIT, names: {}, pans: { [LOG]: 'right' } }));
        await mount();
        await act(async () => { await radio.turnOn(); });
        await step();
        // radio-gone is not listed (not the member's any more), so it is not rejoined.
        expect(radio.nets.map((n) => [n.room, n.name, n.listen, n.pan])).toEqual([
            [LOG, 'Logistics', 'monitor', 'right'], [UNIT, '2nd Recovery', 'talk', 'centre'],
        ]);
        cleanup();
        localStorage.clear();
        lk.reset();
        await mount();
        await act(async () => { await radio.turnOn(); });
        await step();
        expect(radio.nets.map((n) => [n.room, n.listen])).toEqual([[REQ, 'talk']]);
        cleanup();
        lk.reset();
        h.nets = { ...NETS, nets: NETS.nets.filter((n) => n.scope !== 'request') };
        await mount();
        await act(async () => { await radio.turnOn(); });
        await step();
        expect(radio.nets.map((n) => [n.room, n.listen])).toEqual([[CMD, 'talk']]);
    });
});

describe('orders: a move switches after 3 s, Undo stops it; an ask or an invite never switches by itself', () => {
    it('moved: the dock opens; nothing changes for 3 s; then the move\'s net is hot and the old one is listened to', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        await hold(CMD);
        expect(h.setOpen).toHaveBeenCalledWith(true);
        expect(radio.orders.map((o) => o.outcome)).toEqual(['moved']);
        expect(radio.orders[0].switchesAt).not.toBeNull();
        await step(MOVE_UNDO_MS - 100);
        expect(radio.talkRoom).toBe(CMD);
        expect(calls('radio:answer_move')).toEqual([]);
        await step(200);
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        expect(radio.nets.map((n) => [n.room, n.listen])).toEqual([[CMD, 'monitor'], [RESCUE, 'talk']]);
        expect(calls('radio:answer_move')).toEqual([{ moveId: MOVE_ID, answer: 'accept' }]);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.movedOn('Rescue 1', 'Command'));
        // A move never touches the mic or the volume.
        expect(lk.keyed()).toEqual([]);
        expect(radio.volume).toBe(50);
    });

    it('moved, then Undo inside the 3 s: nothing switches, and the answer is `undo`', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        await hold(CMD);
        await step(1_000);
        await act(async () => { await radio.answerOrder(MOVE_ID, 'undo'); });
        await step(MOVE_UNDO_MS * 2);
        expect(radio.talkRoom).toBe(CMD);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(calls('radio:answer_move')).toEqual([{ moveId: MOVE_ID, answer: 'undo' }]);
        expect(radio.orders).toEqual([]);
    });

    it('a move whose net cannot be joined is not answered "accept": it stays the member\'s to answer', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        lk.failConnect.add(RESCUE);
        await mount();
        await hold(CMD);
        await step(MOVE_UNDO_MS + 100);
        await step();
        expect(radio.talkRoom).toBe(CMD);
        // The key went back to Command, and LiveKit is told so (its mark had been set to listening for the move).
        expect(calls('radio:set_listen').slice(-2)).toEqual([{ roomName: CMD, listen: 'monitor' }, { roomName: CMD, listen: 'talk' }]);
        expect(calls('radio:answer_move')).toEqual([]);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.livekitRefused);
        expect(radio.orders.map((o) => [o.id, o.switchesAt])).toEqual([[MOVE_ID, null]]);
        await act(async () => { await radio.answerOrder(MOVE_ID, 'undo'); });
        expect(calls('radio:answer_move')).toEqual([{ moveId: MOVE_ID, answer: 'undo' }]);
    });

    it('a full radio leaves its old hot net for the move, and says which', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        await hold(CMD, LOG, UNIT, REQ);
        await step(MOVE_UNDO_MS + 100);
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual([LOG, UNIT, REQ, RESCUE]);
        expect(radio.talkRoom).toBe(RESCUE);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.movedLeft('Rescue 1', 'Command'));
    });

    it.each(['asked', 'invited'] as const)('%s: no switch however long it waits; Join answers accept, the other button decline', async (outcome) => {
        h.inbox = { moves: [card(outcome, { reason: 'Hostiles at the wreck' })], calls: [] };
        await mount();
        await hold(CMD);
        await step(60_000);
        expect(radio.talkRoom).toBe(CMD);
        expect(calls('radio:answer_move')).toEqual([]);
        expect(radio.orders.map((o) => [o.outcome, o.switchesAt])).toEqual([[outcome, null]]);
        await act(async () => { await radio.answerOrder(MOVE_ID, 'accept'); });
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        expect(calls('radio:answer_move')).toEqual([{ moveId: MOVE_ID, answer: 'accept' }]);
    });

    it('An ask onto a Discord net is accepted without joining LiveKit; the bot moved them, or the dock hands the link', async () => {
        const DISCORD_ROOM = 'discord-voice-700000000000000001';
        const JOIN = 'https://discord.com/channels/900000000000000001/700000000000000001';
        h.inbox = { moves: [card('asked', { room: DISCORD_ROOM, fromRoom: null, netName: 'Hangar Bay' })], calls: [] };
        const answer = h.rpc.getMockImplementation()! as (action: string, payload: Record<string, unknown>) => Promise<unknown>;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) =>
            (action === 'radio:answer_move' ? { state: 'accepted', joinHref: JOIN } : answer(action, payload)));
        await mount();
        await hold(CMD);
        expect(radio.orders.map((o) => o.room)).toEqual([DISCORD_ROOM]);
        await act(async () => { await radio.answerOrder(MOVE_ID, 'accept'); });
        await step();
        expect(calls('radio:answer_move')).toEqual([{ moveId: MOVE_ID, answer: 'accept' }]);
        expect(calls('radio:auth').map((p) => p.roomName)).not.toContain(DISCORD_ROOM);
        expect(radio.talkRoom).toBe(CMD);
        const told = radio.notices.find((n) => n.text === DOCK_WORDS.joinInDiscord('Hangar Bay'));
        expect(told?.alternative).toEqual({ name: 'Hangar Bay', carrier: 'Discord', href: JOIN });
    });

    it('an accept the server refuses keeps the card while the ask stays open, never hidden until it lapses', async () => {
        const DISCORD_ROOM = 'discord-voice-700000000000000001';
        h.inbox = { moves: [card('asked', { room: DISCORD_ROOM, fromRoom: null, netName: 'Hangar Bay' })], calls: [] };
        const answer = h.rpc.getMockImplementation()! as (action: string, payload: Record<string, unknown>) => Promise<unknown>;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'radio:answer_move') throw new Error('That net is not open to you right now.');
            return answer(action, payload);
        });
        await mount();
        await hold(CMD);
        await act(async () => { await radio.answerOrder(MOVE_ID, 'accept'); });
        await step();
        expect(calls('radio:answer_move')).toEqual([{ moveId: MOVE_ID, answer: 'accept' }]);
        expect(radio.orders.map((o) => o.room)).toEqual([DISCORD_ROOM]);
    });

    it('an ask opens the dock; an invite waits for the bell', async () => {
        h.inbox = { moves: [card('invited')], calls: [] };
        await mount();
        await hold(CMD);
        expect(h.setOpen).not.toHaveBeenCalled();
        cleanup();
        h.inbox = { moves: [card('asked')], calls: [] };
        await mount();
        await hold(CMD);
        expect(h.setOpen).toHaveBeenCalledWith(true);
    });

    it('a moved order that lands with voice off waits for the member', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        h.open = true;
        await mount();
        expect(radio.orders.map((o) => o.switchesAt)).toEqual([null]);
        await step(MOVE_UNDO_MS * 3);
        expect(radio.isEnabled).toBe(false);
        expect(calls('radio:answer_move')).toEqual([]);
        // Voice turned on later, the inbox read again: it stays the member's to answer, never switching by itself.
        await hold(CMD);
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update')); });
        await step(MOVE_UNDO_MS * 3);
        expect(radio.talkRoom).toBe(CMD);
        expect(calls('radio:answer_move')).toEqual([]);
        expect(radio.orders.map((o) => o.switchesAt)).toEqual([null]);
    });

    it('a pinned call shows until "Got it", and this browser remembers it', async () => {
        const call: NetCallCard = { id: '2e2e2e2e-0000-4000-8000-000000000002', room: CMD, netName: 'Command', senderName: 'Okafor', body: 'Hold at Yela.', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7_200_000).toISOString() };
        h.inbox = { moves: [], calls: [call] };
        await mount();
        await hold(CMD);
        expect(radio.calls.map((c) => c.id)).toEqual([call.id]);
        act(() => radio.dismissCall(call.id));
        await step();
        expect(radio.calls).toEqual([]);
        cleanup();
        await mount();
        await hold(CMD);
        expect(radio.calls).toEqual([]);
    });
});

// =============================================================================
// Review: the multi-actor and mode cases the words did not spell out. Each one failed before its fix.
// =============================================================================
describe('review: a move is the member\'s, never the timer\'s, once voice is off', () => {
    it('voice turned off inside the Undo window: nothing switches, voice stays off, the mic is not asked for again', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        await hold(CMD);
        expect(radio.orders[0].switchesAt).not.toBeNull();
        const captures = lk.captures;
        await step(1_000);
        act(() => radio.setIsEnabled(false));
        await step(MOVE_UNDO_MS * 2);
        expect(radio.isEnabled).toBe(false);
        expect(lk.live()).toEqual([]);
        expect(lk.captures).toBe(captures);
        expect(calls('radio:auth').map((p) => p.roomName)).not.toContain(RESCUE);
        expect(calls('radio:answer_move')).toEqual([]);
        // Still the member's to answer; it no longer switches by itself.
        expect(radio.orders.map((o) => [o.id, o.switchesAt])).toEqual([[MOVE_ID, null]]);
    });

    it('a move lands with a cue in the ear and the card; an ask does not cue', async () => {
        h.branding = { assignmentSoundUrl: '/sounds/assigned.mp3' };
        h.inbox = { moves: [card('asked')], calls: [] };
        await mount();
        await hold(CMD);
        expect(h.sounds).not.toContain('/sounds/assigned.mp3');
        cleanup();
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        await hold(CMD);
        expect(h.sounds.filter((s) => s === '/sounds/assigned.mp3')).toHaveLength(1);
        // Read again (the bell's relay): the same order does not cue twice.
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update')); });
        await step();
        expect(h.sounds.filter((s) => s === '/sounds/assigned.mp3')).toHaveLength(1);
    });
});

describe('review: latch keeps saying the truth about the mic', () => {
    beforeEach(() => { localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' })); });
    const press = async () => { fireEvent.keyDown(window, { code: 'KeyV' }); fireEvent.keyUp(window, { code: 'KeyV' }); await step(); };

    it('latched, a net answered with Hold to answer: on release the mic is back on the latched net', async () => {
        await mount();
        await hold(CMD, LOG);
        await press();
        expect(lk.keyed()).toEqual([CMD]);
        act(() => radio.answerHold(LOG, true));
        await step();
        expect(lk.keyed()).toEqual([LOG]);
        expect(radio.talkRoom).toBe(CMD);
        act(() => radio.answerHold(LOG, false));
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        expect(radio.transmitRoom).toBe(CMD);
        expect(radio.latched).toBe(true);
        // One press closes it, as always.
        await press();
        expect(lk.keyed()).toEqual([]);
        expect(radio.latched).toBe(false);
    });

    it('a move that leaves the latched net (a full radio) closes the latch with the mic: nothing claims an open mic, and the mic never follows to the new net', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        await hold(CMD, LOG, UNIT, REQ);
        await press();
        expect(lk.keyed()).toEqual([CMD]);
        await step(MOVE_UNDO_MS + 100);
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        expect(lk.keyed()).toEqual([]);
        expect(radio.latched).toBe(false);
        // The next press opens the mic on the new hot net (it is not swallowed closing a latch that was gone).
        await press();
        expect(lk.keyed()).toEqual([RESCUE]);
    });
});

describe('review: PTT + a number never leaves the mic where the member did not point it', () => {
    it('PTT + the number of a net still joining answers nothing, and the hot net is not keyed meanwhile', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'hold' }));
        await mount();
        await hold(CMD);
        let release: () => void = () => undefined;
        h.slowRoom = LOG;
        h.slowGate = new Promise<void>((r) => { release = r; });
        let pending: Promise<void> = Promise.resolve();
        await act(async () => { pending = radio.listenTo({ room: LOG, name: 'Logistics' }); });
        await step();
        expect(radio.nets.find((n) => n.room === LOG)?.joining).toBe(true);
        fireEvent.keyDown(window, { code: 'KeyV' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyDown(window, { code: 'Digit2' });
        await step();
        expect(lk.keyed()).toEqual([]);
        expect(radio.transmitRoom).toBeNull();
        fireEvent.keyUp(window, { code: 'Digit2' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        await act(async () => { release(); await pending; });
    });
});

describe('review: no capture outlives its net', () => {
    it('a mic still being published when voice goes off is stopped with it, and nothing blames the browser', async () => {
        await mount();
        await hold(CMD);
        let release: () => void = () => undefined;
        lk.publishGate = new Promise<void>((r) => { release = r; });
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        act(() => radio.setIsEnabled(false));
        await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
        await step();
        expect(lk.cloned.length).toBe(1);
        expect(lk.cloned.every((t) => t.stopped)).toBe(true);
        expect(radio.notices.map((n) => n.text)).not.toContain(DOCK_WORDS.micRefused);
    });

    it('voice turned off while the browser is still asking for the mic: the capture it hands over afterwards is let go at once', async () => {
        await mount();
        let allow: () => void = () => undefined;
        lk.captureGate = new Promise<void>((r) => { allow = r; });
        act(() => radio.setIsEnabled(true));
        await step();
        act(() => radio.setIsEnabled(false));
        await act(async () => { allow(); await vi.advanceTimersByTimeAsync(0); });
        await step();
        expect(lk.captured.length).toBe(1);
        expect(lk.captured.every((t) => t.stopped)).toBe(true);
        expect(radio.micBlocked).toBe(false);
        // Voice on again: a fresh capture, kept while voice is on.
        lk.captureGate = null;
        act(() => radio.setIsEnabled(true));
        await step();
        expect(lk.captured.length).toBe(2);
        expect(lk.captured[1].stopped).toBe(false);
    });

    it('a publish LiveKit refuses because the net was left says nothing about the browser\'s mic', async () => {
        await mount();
        await hold(CMD, LOG);
        let release: () => void = () => undefined;
        lk.publishGate = new Promise<void>((r) => { release = r; });
        lk.publishRejects = true;
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        act(() => radio.setIsEnabled(false));
        await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
        await step();
        expect(lk.cloned.every((t) => t.stopped)).toBe(true);
        expect(radio.notices.map((n) => n.text)).not.toContain(DOCK_WORDS.micRefused);
    });
});

describe('review: a page the browser kept comes back with voice off (no ghost lease)', () => {
    it('restored from the back-forward cache, the dock is off: it never renews a lease for the rooms it left on the way out', async () => {
        await mount();
        await hold(CMD, LOG);
        await step(LEASE_SETTLE_MS);
        const hide = new Event('pagehide');
        Object.defineProperty(hide, 'persisted', { value: true });
        window.dispatchEvent(hide);
        expect(lk.live()).toEqual([]);
        expect(navigator.sendBeacon).toHaveBeenCalledTimes(1);
        const show = new Event('pageshow');
        Object.defineProperty(show, 'persisted', { value: true });
        act(() => { window.dispatchEvent(show); });
        const before = leases().length;
        await step(VOICE_LEASE_RENEW_MS * 2);
        expect(leases().length).toBe(before);
        expect(radio.isEnabled).toBe(false);
        expect(radio.nets).toEqual([]);
        // This browser's nets are still remembered: Turn on rejoins them.
        expect(JSON.parse(localStorage.getItem(DOCK_STACK_STORE) ?? 'null')?.order).toEqual([CMD, LOG]);
    });
});

describe('review: a burst of relays costs two voice_nets reads, not one per relay', () => {
    it('ten relays while a read is out make ONE more read, and that later read is the one that lands', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step();
        const start = h.netsReads;
        let open: () => void = () => undefined;
        h.netsGate = new Promise<void>((r) => { open = r; });
        act(() => { for (let i = 0; i < 10; i += 1) window.dispatchEvent(new CustomEvent('app:realtime:reference-update')); });
        await step();
        expect(h.netsReads - start).toBe(1);
        // What the server says changes after the burst began: the queued read, made after it, is the one kept.
        h.nets = { ...NETS, nets: NETS.nets.filter((n) => n.room !== UNIT) };
        await act(async () => { open(); await vi.advanceTimersByTimeAsync(0); });
        await step(LEASE_SETTLE_MS);
        expect(h.netsReads - start).toBe(2);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
    });
});

describe('The org\'s requests read voice_nets at most once in ten seconds, a crew change naming the member at once', () => {
    const updates = (n: number, gapMs: number, fire: () => void) => async () => {
        for (let i = 0; i < n; i += 1) { act(fire); await step(gapMs); }
    };
    const requestUpdate = () => { window.dispatchEvent(new CustomEvent('app:realtime:request-update', { detail: { requestId: 'SR-OTHER1' } })); };
    const crew = (userId: number) => () => {
        window.dispatchEvent(new CustomEvent('app:realtime:responder-change', { detail: { requestId: 'SR-OTHER1', userId, action: 'assigned' } }));
    };

    it('60 request updates in a minute are 7 reads, not 60', async () => {
        await mount();
        await hold(CMD);
        await step();
        const start = h.netsReads;
        await updates(60, 1_000, requestUpdate)();
        await step(NETS_RELAY_COOLDOWN_MS);
        expect(h.netsReads - start).toBe(7);
    });

    it('sixty crew changes about other members are 7 too, on the one window the request updates spend', async () => {
        await mount();
        await hold(CMD);
        await step();
        const start = h.netsReads;
        await updates(60, 1_000, () => { requestUpdate(); crew(4_000)(); })();
        await step(NETS_RELAY_COOLDOWN_MS);
        expect(h.netsReads - start).toBe(7);
    });

    it('the last of a burst is never lost: one trailing read, and it sees what the server says then', async () => {
        await mount();
        await hold(CMD, UNIT);
        await step();
        const start = h.netsReads;
        act(requestUpdate);
        await step();
        expect(h.netsReads - start).toBe(1);
        h.nets = { ...NETS, nets: NETS.nets.filter((n) => n.room !== UNIT) };
        act(requestUpdate);
        await step(NETS_RELAY_COOLDOWN_MS / 2);
        expect(h.netsReads - start).toBe(1);
        await step(NETS_RELAY_COOLDOWN_MS / 2 + LEASE_SETTLE_MS);
        expect(h.netsReads - start).toBe(2);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
    });

    it('a crew change naming the member reads at once, inside a window another\'s update spent', async () => {
        await mount();
        await hold(CMD);
        await step();
        act(requestUpdate);
        await step(1_000);
        const start = h.netsReads;
        act(crew(h.user.id));
        await step();
        expect(h.netsReads - start).toBe(1);
    });

    it('the profile\'s and the reference tables\' relays are as they were: a read each', async () => {
        await mount();
        await hold(CMD);
        await step();
        act(requestUpdate);
        await step(1_000);
        const start = h.netsReads;
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:user-update')); });
        await step();
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:reference-update')); });
        await step();
        expect(h.netsReads - start).toBe(2);
    });

    it('voice off drops the read still owed: nothing is read for a dock that is closed', async () => {
        await mount();
        await hold(CMD);
        await step();
        act(requestUpdate);
        await step();
        act(requestUpdate);
        act(() => radio.setIsEnabled(false));
        await step();
        const start = h.netsReads;
        await step(NETS_RELAY_COOLDOWN_MS * 2);
        expect(h.netsReads).toBe(start);
    });
});

describe('review: Turn on never lays this browser\'s nets over a net that joined while it was reading', () => {
    it('a move that switched the dock during a slow voice_nets read stays hot, and no LiveKit room is left out of the radio', async () => {
        localStorage.setItem(DOCK_STACK_STORE, JSON.stringify({ order: [LOG], talkRoom: LOG, names: {}, pans: {} }));
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        let open: () => void = () => undefined;
        h.netsGate = new Promise<void>((r) => { open = r; });
        let pending: Promise<void> = Promise.resolve();
        await act(async () => { pending = radio.turnOn(); });
        // The inbox read armed the move as voice came on; it switches while voice_nets is still out.
        await step(MOVE_UNDO_MS + 100);
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        await act(async () => { open(); await pending; });
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        // Every room the dock is in is a net it shows (nothing heard that cannot be seen or left).
        expect(lk.live().sort()).toEqual(radio.nets.map((n) => n.room).sort());
    });
});

describe('review: the hot net is always stated by the name it has now', () => {
    it('a net renamed by a manager while the member is on it is called by its new name on the next voice_nets read', async () => {
        await mount();
        await hold(CMD, LOG);
        expect(radio.nets.map((n) => n.name)).toEqual(['Command', 'Logistics']);
        h.nets = { ...NETS, nets: NETS.nets.map((n) => (n.room === CMD ? { ...n, name: 'Command Wing' } : n)) };
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:reference-update')); });
        await step();
        expect(radio.nets.map((n) => n.name)).toEqual(['Command Wing', 'Logistics']);
        expect(lk.live().sort()).toEqual([CMD, LOG].sort());
    });
});

describe('review: a request net that is no longer the member\'s leaves before it can refuse the lease', () => {
    const withoutReq = () => ({ ...NETS, nets: NETS.nets.filter((n) => n.room !== REQ) });

    it('taken off an open request (not a comms manager): the net leaves on the relay, said, and the lease is reported without it', async () => {
        h.requests = [{ id: 'SR-K3F9QZ', status: 'In-Progress' }];
        await mount();
        await hold(CMD, REQ);
        await step(LEASE_SETTLE_MS);
        h.nets = withoutReq();
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:responder-change')); });
        await step(LEASE_SETTLE_MS);
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD]);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.netNotYours('Request SR-K3F9QZ'));
        expect(leases().at(-1)).toEqual({ talk: CMD, monitors: [] });
    });

    it('a comms manager keeps a request net voice_nets does not list: the minter lets them on any open request\'s net', async () => {
        h.user = { ...h.user, permissions: ['comms:manage'] };
        h.requests = [{ id: 'SR-K3F9QZ', status: 'In-Progress' }];
        await mount();
        await hold(CMD, REQ);
        await step(LEASE_SETTLE_MS);
        h.nets = withoutReq();
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:responder-change')); });
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, REQ]);
    });

    it('nor when voice_nets may have cut it: 50 of the member\'s open requests are listed, so one missing proves nothing', async () => {
        h.requests = [{ id: 'SR-K3F9QZ', status: 'In-Progress' }];
        await mount();
        await hold(CMD, REQ);
        await step(LEASE_SETTLE_MS);
        const fifty = Array.from({ length: 50 }, (_, i) => net({ room: `radio-req-SR-BULK${i}`, name: `Request SR-BULK${i}`, scope: 'request', requestId: `SR-BULK${i}` }));
        h.nets = { ...NETS, nets: [...withoutReq().nets, ...fifty] };
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:responder-change')); });
        await step(LEASE_SETTLE_MS);
        expect(radio.nets.map((n) => n.room)).toEqual([CMD, REQ]);
    });
});
