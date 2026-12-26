import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent, within } from '@testing-library/react';
import React from 'react';
import type { LiveEam } from '../types';

// =============================================================================
// The emergency message heard on a net.
//   - lib/eamNetVoice.ts: every net lowered 12 dB at once, the 1.2 s built-in tone only when the org chose one (to the
//     destination), the line spoken once, the nets back on end, error, Acknowledge, voice off and a 20 s ceiling; no
//     speech means the tone only and the band says so;
//   - the dock (contexts/RadioContext.tsx over a fake LiveKit and Web Audio): only a ringing thread, only with a net up,
//     once per ring key (a merge is silent), a stand-down speaks, stale is silent, a Client hears nothing, one voice per
//     browser by Web Lock; nothing is published on any room and being spoken to acknowledges nothing; Acknowledge in the
//     dock acknowledges at the thread's revision and stops the voice;
//   - the engine (contexts/EamContext.tsx): on a net the takeover does not also ring; a dock saying a ring silences the
//     takeover's tone in another tab.
// =============================================================================

const h = vi.hoisted(() => ({
    user: { id: 7, name: 'Ann', timezone: 'UTC', voiceChannelName: null as string | null, permissions: [] as string[] },
    branding: {} as Record<string, unknown>,
    rpc: null as unknown as ReturnType<typeof vi.fn>,
    radioConfig: { configured: true, channelName: '' } as Record<string, unknown>,
    nets: null as unknown,
    /** The EAM value the dock reads (useEam), or null for the real (inert) one. */
    eam: null as unknown,
}));

vi.mock('livekit-client', async () => (await import('./fixtures/fakeLiveKit')).fakeLiveKitModule);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ brandingConfig: h.branding, radioConfig: h.radioConfig, rpcAction: h.rpc, hydratedServiceRequests: [], operations: [] }),
}));
vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: false, setIsRadioOpen: () => undefined }) }));
vi.mock('../contexts/DataCoreContext', () => ({
    EAM_RELAY_EVENT: 'myrsi:eam-relay', REALTIME_RECONNECTED_EVENT: 'myrsi:realtime-reconnected', useDataCore: () => ({}),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            if (subset === 'voice_nets') return { voiceNets: h.nets };
            if (subset === 'voice_inbox') return { voiceInbox: { moves: [], calls: [] } };
            throw new Error(`unexpected subset ${subset}`);
        },
    },
}));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));
vi.mock('../lib/audio/micLevel', () => ({ attachMicLevelMeter: () => null }));
vi.mock('../contexts/EamContext', async (importOriginal) => {
    const real = await importOriginal<typeof import('../contexts/EamContext')>();
    return { ...real, useEam: () => (h.eam ?? real.useEam()) };
});

const { lk, audio, FakeAudioContext, FakeParam } = await import('./fixtures/fakeLiveKit');
const { RadioProvider, useRadio } = await import('../contexts/RadioContext');
// The carrier's code is here, as it is once the idle pass has warmed it.
await (await import('../lib/audio/livekit')).liveKit.load();
const { default: DockBar } = await import('../components/ui/radio/DockBar');
const { DUCK_GAIN } = await import('../lib/audio/netMix');
const {
    EAM_NET_TONE_MS, EAM_NET_VOICE_CEILING_MS, EAM_NET_VOICE_WORDS, EAM_VOICE_LOCK_PREFIX, eamNetVoiceText, startEamNetVoice,
} = await import('../lib/eamNetVoice');
const { EamEngine, eamNetShouldSay, eamRingKeyOf } = await import('../contexts/EamContext');

const A = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const CMD = 'radio-command';
const LOG = 'radio-logistics';
const NOW = Date.parse('2026-11-18T20:14:00Z');

// ── Fakes ─────────────────────────────────────────────────────────────────────────────────────────
class FakeUtterance {
    text: string;
    volume = 0;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) { this.text = text; }
}
function fakeSpeech() {
    const said: FakeUtterance[] = [];
    const speech = { speak: vi.fn((u: FakeUtterance) => { said.push(u); }), cancel: vi.fn() };
    return { said, speech, pair: { speech: speech as never, Utterance: FakeUtterance as never } };
}
function fakeCtx() {
    const destination = { id: 'destination' };
    const gains: Array<{ connect: ReturnType<typeof vi.fn> }> = [];
    const oscs: Array<{ stop: ReturnType<typeof vi.fn>; steps: number[] }> = [];
    const ctx = {
        currentTime: 0,
        destination,
        createOscillator: () => {
            const o = {
                type: '', steps: [] as number[],
                frequency: { setValueAtTime: (hz: number) => { o.steps.push(hz); } },
                connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(),
            };
            oscs.push(o);
            return o;
        },
        createGain: () => {
            const g = { gain: { setValueAtTime: vi.fn() }, connect: vi.fn() };
            gains.push(g);
            return g;
        },
    };
    return { ctx: ctx as unknown as BaseAudioContext, destination, gains, oscs };
}

const line = (over: Partial<LiveEam['lines'][number]> = {}): LiveEam['lines'][number] => ({
    id: A, kind: 'send', rev: 1, body: 'Break off and RTB. Hostiles at Yela.', templateKey: null,
    sender: { id: 3, name: 'Kael' }, at: new Date(NOW).toISOString(), ...over,
});
function thread(over: Partial<LiveEam> = {}): LiveEam {
    return {
        id: A, rev: 1, sentAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), live: true,
        lines: [line()], stoodDown: null, you: { ackedRev: null, sender: false }, acks: null, ...over,
    };
}

// ── The voice itself ──────────────────────────────────────────────────────────────────────────────
describe('lib/eamNetVoice: lowered at once, the tone only when chosen, the line once, back on every exit', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('the org chose a tone: nets down at once, 1.2 s of three steps to the destination, then the line spoken once, nets back on its end', () => {
        const s = fakeSpeech();
        const c = fakeCtx();
        const duck = vi.fn();
        const onEnd = vi.fn();
        const v = startEamNetVoice({ text: 'Emergency message from Kael. Break off.', tone: true, ctx: c.ctx, speech: s.pair, duck, onEnd });
        expect(duck.mock.calls).toEqual([[true]]);
        expect(c.oscs).toHaveLength(1);
        expect(c.oscs[0].steps).toHaveLength(3);
        expect(c.gains[0].connect).toHaveBeenCalledWith(c.destination);
        expect(s.speech.speak).not.toHaveBeenCalled();
        vi.advanceTimersByTime(EAM_NET_TONE_MS);
        expect(EAM_NET_TONE_MS).toBe(1200);
        expect(s.said.map((u) => u.text)).toEqual(['Emergency message from Kael. Break off.']);
        s.said[0].onend?.();
        expect(duck.mock.calls).toEqual([[true], [false]]);
        expect(onEnd).toHaveBeenCalledWith('ended');
        expect(v.done()).toBe(true);
        vi.advanceTimersByTime(EAM_NET_VOICE_CEILING_MS);
        expect(duck).toHaveBeenCalledTimes(2);
    });

    it('the org chose no tone: no tone at all, the line is still spoken at once', () => {
        const s = fakeSpeech();
        const c = fakeCtx();
        startEamNetVoice({ text: 'x', tone: false, ctx: c.ctx, speech: s.pair, duck: vi.fn() });
        expect(c.oscs).toHaveLength(0);
        expect(s.speech.speak).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an error', (v: { stop: () => void }, u: FakeUtterance) => { void v; u.onerror?.(); }, 'error'],
        ['Acknowledge or voice off (stop)', (v: { stop: () => void }) => { v.stop(); }, 'stopped'],
        ['a lost end (the 20 s ceiling)', () => { vi.advanceTimersByTime(EAM_NET_VOICE_CEILING_MS); }, 'ceiling'],
    ] as const)('%s brings the nets back, and the speech is cut short', (_name, exit, why) => {
        const s = fakeSpeech();
        const duck = vi.fn();
        const onEnd = vi.fn();
        const v = startEamNetVoice({ text: 'x', tone: false, ctx: null, speech: s.pair, duck, onEnd });
        exit(v, s.said[0]);
        expect(duck.mock.calls).toEqual([[true], [false]]);
        expect(onEnd).toHaveBeenCalledWith(why);
        if (why !== 'error') expect(s.speech.cancel).toHaveBeenCalled();
    });

    it('no speech in this browser: the tone only, said as such; with no tone either, the nets are never touched', () => {
        const c = fakeCtx();
        const duck = vi.fn();
        const v = startEamNetVoice({ text: 'x', tone: true, ctx: c.ctx, speech: null, duck });
        expect(v.noSpeech).toBe(true);
        expect(c.oscs).toHaveLength(1);
        vi.advanceTimersByTime(EAM_NET_TONE_MS);
        expect(duck.mock.calls).toEqual([[true], [false]]);
        const none = vi.fn();
        const quiet = startEamNetVoice({ text: 'x', tone: false, ctx: c.ctx, speech: null, duck: none });
        expect(quiet.done()).toBe(true);
        expect(none).not.toHaveBeenCalled();
    });

    it('the words: the newest words with their writer, or who stood it down', () => {
        expect(eamNetVoiceText(thread())).toBe('Emergency message from Kael. Break off and RTB. Hostiles at Yela.');
        const merged = thread({ rev: 2, lines: [line({ kind: 'update', rev: 2, body: 'Regroup on me.', sender: { id: 4, name: 'Mira' } }), line()] });
        expect(eamNetVoiceText(merged)).toBe('Emergency message from Mira. Regroup on me.');
        const stood = thread({
            rev: 2, stoodDown: { at: new Date(NOW + 60_000).toISOString(), by: { id: 3, name: 'Kael' }, rev: 2 },
            lines: [line({ kind: 'stand_down', rev: 2, body: 'Stand down. False alarm.' }), line()],
        });
        expect(eamNetVoiceText(stood)).toBe('Stood down by Kael. Stand down. False alarm.');
    });
});

// ── The dock ──────────────────────────────────────────────────────────────────────────────────────
const NETS = {
    nets: [
        { key: 'channel:command', room: CMD, name: 'Command', scope: 'standing' },
        { key: 'channel:logistics', room: LOG, name: 'Logistics', scope: 'standing' },
    ].map((n) => ({ carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null, ...n })),
    startRoom: CMD,
    leadsUnitIds: [],
};

interface FakeEam {
    active: boolean; live: LiveEam[]; now: number; ackState: Record<string, 'sending' | 'failed'>;
    ack: ReturnType<typeof vi.fn>; retryAck: ReturnType<typeof vi.fn>; setOnNet: ReturnType<typeof vi.fn>; claimVoice: ReturnType<typeof vi.fn>;
}
let eam: FakeEam;
let radio: ReturnType<typeof useRadio>;
let said: FakeUtterance[];
let speech: ReturnType<typeof fakeSpeech>['speech'];
const Probe: React.FC = () => {
    const value = useRadio();
    React.useEffect(() => { radio = value; }, [value]);
    return null;
};
const app = () => <RadioProvider><Probe /><DockBar /></RadioProvider>;
const step = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

async function onNets(...rooms: string[]) {
    const view = render(app());
    await step();
    for (const [i, room] of rooms.entries()) {
        await act(async () => { await (i === 0 ? radio.talkOn({ room, name: room }) : radio.listenTo({ room, name: room })); });
    }
    await step();
    return view;
}
/** The message arrives (or changes): the dock re-reads useEam. */
async function arrive(view: ReturnType<typeof render>, live: LiveEam[]) {
    eam = { ...eam, live, now: Date.now() };
    h.eam = eam;
    view.rerender(app());
    await step();
}
function busOf(room: string) {
    const el = document.createElement('audio');
    const before = audio.ctx.sources.length;
    lk.room(room).emit('trackSubscribed', { sid: `T-${room}-${before}`, kind: 'audio', attach: () => el, detach: () => [el] });
    return audio.ctx.sources[before].out[0] as InstanceType<typeof FakeAudioContext>['gains'][number];
}
const published = () => lk.rooms.reduce((n, r) => n + r.published.length, 0);

describe('the dock says it on the net (28c): lowered, never cut off, never published, never an acknowledgement', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(NOW + 5_000);
        lk.reset();
        audio.reset();
        localStorage.clear();
        (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
        (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn(() => true);
        const s = fakeSpeech();
        said = s.said;
        speech = s.speech;
        (window as unknown as { speechSynthesis?: unknown }).speechSynthesis = s.speech;
        (window as unknown as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
        h.user = { id: 7, name: 'Ann', timezone: 'UTC', voiceChannelName: null, permissions: [] };
        h.branding = {};
        h.nets = NETS;
        h.rpc = vi.fn(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'radio:auth') return { livekitToken: payload.roomName, url: 'wss://livekit.test' };
            if (action === 'radio:lease') return { expiresAt: new Date(Date.now() + 75_000).toISOString() };
            return {};
        });
        eam = {
            active: true, live: [], now: Date.now(), ackState: {},
            ack: vi.fn(async () => undefined), retryAck: vi.fn(), setOnNet: vi.fn(), claimVoice: vi.fn(() => true),
        };
        h.eam = eam;
    });
    afterEach(() => {
        cleanup();
        vi.useRealTimers();
        h.eam = null;
        delete (window as unknown as { AudioContext?: unknown }).AudioContext;
        delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
        delete (window as unknown as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
        delete (navigator as unknown as Record<string, unknown>).locks;
    });

    it('every net drops to ×0.251 at once, the line is spoken once, every net comes back; no track is published, nothing acknowledged', async () => {
        const view = await onNets(CMD, LOG);
        const bus = { [CMD]: busOf(CMD), [LOG]: busOf(LOG) };
        await step();
        const tracks = published();
        expect(eam.setOnNet).toHaveBeenLastCalledWith(true);
        await arrive(view, [thread()]);
        expect(bus[CMD].gain.value).toBe(DUCK_GAIN);
        expect(bus[LOG].gain.value).toBe(DUCK_GAIN);
        expect(said.map((u) => u.text)).toEqual(['Emergency message from Kael. Break off and RTB. Hostiles at Yela.']);
        expect(eam.claimVoice).toHaveBeenCalledWith(eamRingKeyOf(thread()));
        // The dock's band, with Acknowledge.
        expect(within(view.getByTestId('dock-eam')).getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument();
        await act(async () => { said[0].onend?.(); });
        await step();
        expect(bus[CMD].gain.value).toBe(1);
        expect(bus[LOG].gain.value).toBe(1);
        expect(published()).toBe(tracks);
        expect(lk.rooms.every((r) => r.published.every((t) => t.muted))).toBe(true);
        expect(eam.ack).not.toHaveBeenCalled();
        expect(h.rpc.mock.calls.filter(([a]) => String(a).startsWith('broadcast:'))).toEqual([]);
        // Still owed: the band stays until acknowledged.
        expect(view.getByTestId('dock-eam')).toBeInTheDocument();
    });

    it('once per ring key: a merge is silent; a stand-down of an acknowledged one speaks', async () => {
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        await act(async () => { said[0].onend?.(); });
        const merged = thread({ rev: 2, updatedAt: new Date(NOW + 30_000).toISOString(), lines: [line({ kind: 'update', rev: 2, body: 'Regroup on me.' }), line()] });
        await arrive(view, [merged]);
        expect(said).toHaveLength(1);
        const stood = thread({
            rev: 3, you: { ackedRev: 2, sender: false },
            stoodDown: { at: new Date(Date.now()).toISOString(), by: { id: 3, name: 'Kael' }, rev: 3 },
            lines: [line({ kind: 'stand_down', rev: 3, body: 'Stand down.' }), line()],
        });
        await arrive(view, [stood]);
        expect(said.map((u) => u.text)).toEqual([
            'Emergency message from Kael. Break off and RTB. Hostiles at Yela.', 'Stood down by Kael. Stand down.',
        ]);
    });

    it('one message at a time: two due in one read, the newest is said and stays said as the engine hands them back', async () => {
        const view = await onNets(CMD);
        const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const newer = thread({ id: B, sentAt: new Date(NOW + 2_000).toISOString(), updatedAt: new Date(NOW + 2_000).toISOString(),
            lines: [line({ id: B, body: 'Hold position.', sender: { id: 4, name: 'Mira' } })] });
        const older = thread();
        // The engine's live is newest first; claimVoice -> silence -> update (or any receipt) hands a fresh array back.
        await arrive(view, [newer, older]);
        await arrive(view, [newer, older]);
        await arrive(view, [newer, older]);
        expect(said.map((u) => u.text)).toEqual(['Emergency message from Mira. Hold position.']);
        expect(speech.cancel).not.toHaveBeenCalled();
        expect(eam.claimVoice.mock.calls).toEqual([[eamRingKeyOf(newer)]]);
        expect(radio.eamVoice?.eam.id).toBe(B);
        // The older one was passed over for good: the newest ending does not bring it back.
        await act(async () => { said[0].onend?.(); });
        await arrive(view, [newer, older]);
        expect(said).toHaveLength(1);
    });

    it('A stand-down arriving mid-sentence, before any acknowledgement, replaces it; one this dock never read out stays silent', async () => {
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        expect(said).toHaveLength(1); // mid-sentence: no end yet
        const stood = thread({
            rev: 2, you: { ackedRev: null, sender: false },
            stoodDown: { at: new Date(Date.now()).toISOString(), by: { id: 3, name: 'Kael' }, rev: 2 },
            lines: [line({ kind: 'stand_down', rev: 2, body: 'Stand down. False alarm.' }), line()],
        });
        await arrive(view, [stood]);
        await arrive(view, [stood]);
        expect(speech.cancel).toHaveBeenCalledTimes(1);
        expect(said.map((u) => u.text)).toEqual([
            'Emergency message from Kael. Break off and RTB. Hostiles at Yela.', 'Stood down by Kael. Stand down. False alarm.',
        ]);
        expect(eam.claimVoice).toHaveBeenLastCalledWith(eamRingKeyOf(stood));
        expect(radio.eamVoice?.eam.rev).toBe(2);
        // Another tab's lock took the send, so this dock never read it out: its unacknowledged stand-down is not said here.
        const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        eam.claimVoice.mockReturnValueOnce(false);
        await arrive(view, [thread({ id: B, lines: [line({ id: B })] })]);
        expect(said).toHaveLength(2);
        await arrive(view, [thread({
            id: B, rev: 2, stoodDown: { at: new Date(Date.now()).toISOString(), by: { id: 3, name: 'Kael' }, rev: 2 },
            lines: [line({ id: B, kind: 'stand_down', rev: 2, body: 'Stand down.' }), line({ id: B })],
        })]);
        expect(said).toHaveLength(2);
    });

    it('A stand-down of another thread read out earlier never cuts the one being said; it waits, behind a newer send too, then is said once', async () => {
        const view = await onNets(CMD);
        const W = thread();
        await arrive(view, [W]);
        await act(async () => { said[0].onend?.(); }); // read out in full; the member is flying and has not acknowledged it
        await step();
        const E = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const mira = thread({ id: E, sentAt: new Date(NOW + 60_000).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString(),
            lines: [line({ id: E, body: 'All units form up at ARC-L1.', sender: { id: 4, name: 'Mira' } })] });
        await arrive(view, [mira, W]);
        const stood = thread({
            rev: 2, you: { ackedRev: null, sender: false },
            stoodDown: { at: new Date(Date.now()).toISOString(), by: { id: 3, name: 'Kael' }, rev: 2 },
            lines: [line({ kind: 'stand_down', rev: 2, body: 'Stand down.' }), line()],
        });
        await arrive(view, [mira, stood]);
        await arrive(view, [mira, stood]);
        expect(speech.cancel).not.toHaveBeenCalled();
        expect(said.map((u) => u.text)).toEqual([
            'Emergency message from Kael. Break off and RTB. Hostiles at Yela.', 'Emergency message from Mira. All units form up at ARC-L1.',
        ]);
        expect(radio.eamVoice?.eam.id).toBe(E);
        // A newer send still replaces Mira's line, and the held stand-down waits behind it too.
        const N = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
        const rook = thread({ id: N, sentAt: new Date(NOW + 120_000).toISOString(), updatedAt: new Date(NOW + 120_000).toISOString(),
            lines: [line({ id: N, body: 'Hold at OM-3.', sender: { id: 5, name: 'Rook' } })] });
        await arrive(view, [rook, mira, stood]);
        expect(said.map((u) => u.text).slice(2)).toEqual(['Emergency message from Rook. Hold at OM-3.']);
        // The voice ends: now the stand-down, once.
        await act(async () => { said[2].onend?.(); });
        await step();
        expect(said.map((u) => u.text).slice(3)).toEqual(['Stood down by Kael. Stand down.']);
        expect(eam.claimVoice).toHaveBeenLastCalledWith(eamRingKeyOf(stood));
        await act(async () => { said[3].onend?.(); });
        await arrive(view, [rook, mira, stood]);
        expect(said).toHaveLength(4);
    });

    it('an older send first read while a newer one is being said never replaces it, and is passed over for good', async () => {
        const view = await onNets(CMD);
        const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const newer = thread({ id: B, sentAt: new Date(NOW + 2_000).toISOString(), updatedAt: new Date(NOW + 2_000).toISOString(),
            lines: [line({ id: B, body: 'Hold position.', sender: { id: 4, name: 'Mira' } })] });
        await arrive(view, [newer]);
        expect(said).toHaveLength(1); // mid-sentence
        await arrive(view, [newer, thread()]);
        expect(speech.cancel).not.toHaveBeenCalled();
        expect(said.map((u) => u.text)).toEqual(['Emergency message from Mira. Hold position.']);
        expect(radio.eamVoice?.eam.id).toBe(B);
        await act(async () => { said[0].onend?.(); });
        await step();
        await arrive(view, [newer, thread()]);
        expect(said).toHaveLength(1);
    });

    it('a stand-down of a thread read out, landing in the same read as a newer send with no voice running, is said once that send ends', async () => {
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        await act(async () => { said[0].onend?.(); }); // read out in full, not acknowledged
        await step();
        const E = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const mira = thread({ id: E, sentAt: new Date(NOW + 60_000).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString(),
            lines: [line({ id: E, body: 'All units form up at ARC-L1.', sender: { id: 4, name: 'Mira' } })] });
        const stood = thread({
            rev: 2, you: { ackedRev: null, sender: false },
            stoodDown: { at: new Date(Date.now()).toISOString(), by: { id: 3, name: 'Kael' }, rev: 2 },
            lines: [line({ kind: 'stand_down', rev: 2, body: 'Stand down.' }), line()],
        });
        await arrive(view, [mira, stood]);
        expect(said.map((u) => u.text).slice(1)).toEqual(['Emergency message from Mira. All units form up at ARC-L1.']);
        await act(async () => { said[1].onend?.(); });
        await step();
        expect(said.map((u) => u.text).slice(2)).toEqual(['Stood down by Kael. Stand down.']);
        await act(async () => { said[2].onend?.(); });
        await arrive(view, [mira, stood]);
        expect(said).toHaveLength(3);
    });

    it('eamNetShouldSay: a stand-down of a thread read out speaks unacknowledged, never to its writer (acknowledged at its revision) or stale', () => {
        const at = Date.now();
        const stood = (ackedRev: number | null, minutesAgo = 0) => thread({
            rev: 2, you: { ackedRev, sender: false },
            stoodDown: { at: new Date(at - minutesAgo * 60_000).toISOString(), by: { id: 3, name: 'Kael' }, rev: 2 },
        });
        const voiced = new Set([A]);
        expect(eamNetShouldSay(stood(null), at, voiced)).toBe(true);
        expect(eamNetShouldSay(stood(1), at, voiced)).toBe(true);
        expect(eamNetShouldSay(stood(1), at, new Set())).toBe(true); // acknowledged before: it rings anyway
        expect(eamNetShouldSay(stood(null), at, new Set())).toBe(false);
        expect(eamNetShouldSay(stood(2), at, voiced)).toBe(false);
        expect(eamNetShouldSay(stood(null, 11), at, voiced)).toBe(false);
        expect(eamNetShouldSay(thread({ you: { ackedRev: null, sender: true } }), at, voiced)).toBe(false);
    });

    it('stale past ten minutes, the member\'s own, or first seen with no net up: silent', async () => {
        const view = render(app());
        await step();
        await arrive(view, [thread()]);
        await act(async () => { await radio.talkOn({ room: CMD, name: CMD }); });
        await step();
        expect(said).toHaveLength(0);
        const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const old = new Date(Date.now() - 11 * 60_000).toISOString();
        await arrive(view, [thread(), thread({ id: B, sentAt: old, updatedAt: new Date().toISOString(), lines: [line({ id: B, at: old })] })]);
        await arrive(view, [thread({ id: B, you: { ackedRev: null, sender: true }, lines: [line({ id: B })] })]);
        expect(said).toHaveLength(0);
        expect(eam.claimVoice).not.toHaveBeenCalled();
    });

    it('Acknowledge in the dock acknowledges at the thread\'s revision; the acknowledgement landing stops the voice and lifts the nets', async () => {
        const view = await onNets(CMD);
        const bus = busOf(CMD);
        await step();
        await arrive(view, [thread({ rev: 2, lines: [line({ kind: 'update', rev: 2, body: 'Regroup.' }), line()] })]);
        expect(bus.gain.value).toBe(DUCK_GAIN);
        fireEvent.click(within(view.getByTestId('dock-eam')).getByRole('button', { name: 'Acknowledge' }));
        expect(eam.ack).toHaveBeenCalledWith(A, 2);
        await arrive(view, [thread({ rev: 2, you: { ackedRev: 2, sender: false }, lines: [line({ kind: 'update', rev: 2, body: 'Regroup.' }), line()] })]);
        expect(speech.cancel).toHaveBeenCalled();
        expect(bus.gain.value).toBe(1);
        expect(view.queryByTestId('dock-eam')).toBeNull();
    });

    it('voice off stops it and lifts the nets', async () => {
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        expect(radio.eamVoice).not.toBeNull();
        await act(async () => { radio.setIsEnabled(false); });
        await step();
        expect(speech.cancel).toHaveBeenCalled();
        expect(eam.setOnNet).toHaveBeenLastCalledWith(false);
    });

    it('a Client (the provider never attaches): nothing is said', async () => {
        eam = { ...eam, active: false };
        h.eam = eam;
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        expect(said).toHaveLength(0);
        expect(eam.claimVoice).not.toHaveBeenCalled();
    });

    it('one voice per browser: another tab holds this ring\'s lock, or a dock here already said it: nothing is said', async () => {
        const held = new Set<string>([`${EAM_VOICE_LOCK_PREFIX}7:${eamRingKeyOf(thread())}`]);
        Object.defineProperty(navigator, 'locks', {
            configurable: true,
            value: { request: (name: string, _o: unknown, cb: (l: unknown) => unknown) => Promise.resolve(cb(held.has(name) ? null : { name })) },
        });
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        expect(said).toHaveLength(0);
        held.clear();
        eam.claimVoice.mockReturnValue(false);
        const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        await arrive(view, [thread({ id: B, lines: [line({ id: B })] })]);
        expect(eam.claimVoice).toHaveBeenCalledTimes(1);
        expect(said).toHaveLength(0);
    });

    it('the dock plays the 1.2 s tone only when the org chose one', async () => {
        const oscs: unknown[] = [];
        const proto = FakeAudioContext.prototype as unknown as { createOscillator?: () => unknown };
        const param = FakeParam.prototype as unknown as { setValueAtTime?: (v: number) => void };
        param.setValueAtTime = function setValueAtTime(this: { value: number }, v: number) { this.value = v; };
        proto.createOscillator = () => {
            const o = { type: '', frequency: { setValueAtTime: () => undefined }, connect: () => undefined, start: () => undefined, stop: () => undefined, disconnect: () => undefined };
            oscs.push(o);
            return o;
        };
        try {
            const view = await onNets(CMD);
            await arrive(view, [thread()]);
            expect(said).toHaveLength(1);
            expect(oscs).toHaveLength(0);
            cleanup();
            said.length = 0;
            h.branding = { eamTone: 'builtin' };
            const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
            const again = await onNets(CMD);
            await arrive(again, [thread({ id: B, lines: [line({ id: B })] })]);
            expect(oscs).toHaveLength(1);
            // To the dock's output itself, never through its volume (the master gain).
            expect(audio.ctx.gains.at(-1)?.out).toEqual([audio.ctx.destination]);
            expect(said).toHaveLength(0);
            await step(EAM_NET_TONE_MS);
            expect(said).toHaveLength(1);
        } finally {
            delete proto.createOscillator;
            delete param.setValueAtTime;
        }
    });

    it('no speech in this browser: the tone (the org chose one) and the band says so', async () => {
        delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
        h.branding = { eamTone: 'builtin' };
        const view = await onNets(CMD);
        await arrive(view, [thread()]);
        expect(view.getByTestId('eam-band-note')).toHaveTextContent(EAM_NET_VOICE_WORDS.noSpeech);
        expect(said).toHaveLength(0);
    });
});

// ── The engine: the takeover does not also ring ─────────────────────────────────────────────────
describe('the takeover does not also ring what the dock says (EamContext setOnNet, claimVoice)', () => {
    class Hub {
        static all = new Map<string, Set<Hub>>();
        onmessage: ((e: { data: unknown }) => void) | null = null;
        constructor(public name: string) {
            if (!Hub.all.has(name)) Hub.all.set(name, new Set());
            Hub.all.get(name)?.add(this);
        }
        postMessage(data: unknown) {
            for (const o of Hub.all.get(this.name) ?? []) if (o !== this) queueMicrotask(() => o.onmessage?.({ data: structuredClone(data) }));
        }
        close() { Hub.all.get(this.name)?.delete(this); }
    }
    function engine(tones: Array<{ stop: ReturnType<typeof vi.fn> }>) {
        const e = new EamEngine({
            readList: async () => ({ liveEams: [thread()] }),
            readOne: async () => null,
            rpc: async () => ({}),
            startTone: () => {
                const t = { state: () => 'playing' as const, source: () => 'synth' as const, stop: vi.fn(), onChange: () => () => undefined };
                tones.push(t);
                return t;
            },
            now: () => Date.now(),
        });
        e.setToneSource({ kind: 'synth' });
        return e;
    }
    beforeEach(() => {
        vi.stubGlobal('BroadcastChannel', Hub);
        vi.setSystemTime(NOW + 5_000);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        Hub.all.clear();
        vi.useRealTimers();
    });

    it('a tab with a net up never rings the takeover; one without does, and stops when the dock says it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW + 5_000);
        const onNetTones: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
        const otherTones: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
        const dock = engine(onNetTones);
        const other = engine(otherTones);
        dock.setOnNet(true);
        dock.seed({ liveEams: [thread()] });
        other.seed({ liveEams: [thread()] });
        dock.attach(7);
        other.attach(7);
        dock.noteTakeover(A);
        other.noteTakeover(A);
        await Promise.resolve();
        expect(onNetTones).toHaveLength(0);
        expect(otherTones).toHaveLength(1);
        expect(dock.claimVoice(eamRingKeyOf(thread()))).toBe(true);
        await new Promise((r) => setTimeout(r, 0));
        expect(otherTones[0].stop).toHaveBeenCalled();
        // Said once in this browser: a second claim (another dock) is refused.
        expect(other.claimVoice(eamRingKeyOf(thread()))).toBe(false);
        dock.dispose();
        other.dispose();
    });
});
