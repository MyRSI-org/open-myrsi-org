import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import type { LiveKitLoader } from '../lib/audio/livekit';

// =============================================================================
// The dock's carrier code loads on its own (contexts/RadioContext.tsx over lib/audio/livekit.ts).
//   - warmed on an idle moment after the boot for a member whose org has voice on, never for one whose org has it off, never on a
//     connection to spare; and at once when the dock opens and on a push-to-talk press;
//   - a key press on a joined net never waits on it;
//   - a join that came first waits for it, its net already in the radio; one left meanwhile makes no room and asks for nothing;
//   - a load that failed on a moved build says reload, and blames no carrier; any other failure says LiveKit is unavailable, hands
//     over the net another carrier has, and leaves no net, no room, no token and no blame on the browser's microphone;
//   - the nets this browser remembers are written only once the code is here: a load that failed leaves them as they were, and voice
//     that came on for the join goes off again, so Turn on brings them back, there or after the reload it asked for.
// The dock's own behaviour with the code here is tests/radioDock.test.tsx.
// =============================================================================

const h = vi.hoisted(() => ({
    user: null as { id: number; name: string; timezone: string; permissions: string[] } | null,
    radioConfig: {} as Record<string, unknown>,
    open: false,
    rpc: null as unknown as ReturnType<typeof vi.fn>,
    nets: null as unknown,
    moves: [] as unknown[],
    kit: null as unknown as LiveKitLoader,
    /** What an import of the carrier's code does. */
    importKit: null as unknown as () => Promise<unknown>,
    imports: 0,
}));

vi.mock('../lib/audio/livekit', async (orig) => ({
    ...(await orig<typeof import('../lib/audio/livekit')>()),
    liveKit: { held: () => h.kit.held(), load: () => h.kit.load(), warm: () => h.kit.warm() },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ brandingConfig: {}, radioConfig: h.radioConfig, rpcAction: h.rpc, hydratedServiceRequests: [], operations: [] }),
}));
vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: h.open, setIsRadioOpen: vi.fn() }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async (subset: string) => (subset === 'voice_nets' ? { voiceNets: h.nets } : { voiceInbox: { moves: h.moves, calls: [] } }) },
}));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));
vi.mock('../lib/audio/micLevel', () => ({ attachMicLevelMeter: () => null }));

const { lk, audio, FakeAudioContext, fakeLiveKitModule } = await import('./fixtures/fakeLiveKit');
const { RadioProvider, useRadio } = await import('../contexts/RadioContext');
const { liveKitLoader } = await import('../lib/audio/livekit');
const { DOCK_STACK_STORE, DOCK_WORDS } = await import('../lib/voiceDock');
const { IDLE_AFTER_MS } = await import('../lib/screenPreload');
const { buildMoved, markBuildMoved } = await import('../lib/buildMoved');

const CMD = 'radio-command';
const LOG = 'radio-logistics';
const TAC = 'radio-tac-3';
/** What this browser remembers: three nets, their order, the hot one and where each is placed. */
const STACK = { order: [LOG, CMD, TAC], talkRoom: CMD, names: { [CMD]: 'Command', [LOG]: 'Logistics', [TAC]: 'Tac 3' }, pans: { [CMD]: 'left', [LOG]: 'right', [TAC]: 'centre' } };
const net = (room: string | null, name: string, over: Record<string, unknown> = {}) => ({
    room, name, scope: 'standing', key: `channel:${name.toLowerCase()}`, carrier: 'livekit', legacyName: null, purpose: null, frequency: null,
    callsign: null, address: null, port: null, url: null, discordChannelId: null, ...over,
});

let radio: ReturnType<typeof useRadio>;
const Probe: React.FC = () => {
    const value = useRadio();
    React.useEffect(() => { radio = value; }, [value]);
    return null;
};
const app = () => <RadioProvider><Probe /></RadioProvider>;
const step = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
/** The idle moment: the boot's settling time, then the idle callback's stand-in (jsdom has none). */
const idle = () => step(IDLE_AFTER_MS + 400);
const asked = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).length;
const said = () => radio.notices.map((n) => n.text);
const here = async () => fakeLiveKitModule;
const missing = async () => undefined;
async function mount() {
    const view = render(app());
    await step();
    return view;
}
const stored = (): unknown => JSON.parse(localStorage.getItem(DOCK_STACK_STORE) ?? 'null');
const remember = () => localStorage.setItem(DOCK_STACK_STORE, JSON.stringify(STACK));
const heldNow = () => ({
    order: radio.nets.map((n) => n.room), talkRoom: radio.talkRoom,
    names: Object.fromEntries(radio.nets.map((n) => [n.room, n.name])), pans: Object.fromEntries(radio.nets.map((n) => [n.room, n.pan])),
});
/** The page, loaded again: a new document has asked for nothing yet, and the server has the code it names. */
async function reload() {
    cleanup();
    lk.reset();
    h.importKit = here;
    h.kit = liveKitLoader((() => h.importKit()) as () => Promise<never>);
    await mount();
}
const connection = (value: unknown) => Object.defineProperty(navigator, 'connection', { value, configurable: true });
const serverRuns = (buildId: string | null) => vi.stubGlobal('fetch', vi.fn(async () => {
    if (buildId === null) throw new TypeError('offline');
    return { ok: true, json: async () => ({ buildId }) };
}));

beforeEach(() => {
    vi.useFakeTimers();
    lk.reset();
    audio.reset();
    localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    (window as unknown as { __BUILD_ID__: unknown }).__BUILD_ID__ = 'one';
    (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn(() => true);
    h.user = { id: 7, name: 'Ann', timezone: 'UTC', permissions: [] };
    h.radioConfig = { configured: true };
    h.open = false;
    h.nets = { nets: [net(CMD, 'Command'), net(LOG, 'Logistics'), net(TAC, 'Tac 3', { key: 'channel:tac-3' }), net(null, 'Hangar Bay', { key: 'net:0f0f0f0f-0000-4000-8000-0000000000bb', carrier: 'discord_voice', url: 'https://discord.com/channels/1/2' })], startRoom: CMD, leadsUnitIds: [] };
    h.moves = [];
    h.imports = 0;
    h.importKit = here;
    h.kit = liveKitLoader((() => { h.imports += 1; return h.importKit(); }) as () => Promise<never>);
    h.rpc = vi.fn(async (action: string, payload: Record<string, unknown>) => (action === 'radio:auth' ? { livekitToken: payload.roomName, url: 'wss://livekit.test' } : {}));
    serverRuns('one');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (navigator as { connection?: unknown }).connection;
});

describe('started before it is needed', () => {
    it("an idle moment after the boot, for a member whose org has voice on", async () => {
        await mount();
        await step(IDLE_AFTER_MS - 1);
        expect(h.imports).toBe(0);
        await idle();
        expect(h.imports).toBe(1);
        expect(h.kit.held()).not.toBeNull();
    });

    it("never for one whose org has it off, nor signed out, nor on a connection to spare", async () => {
        h.radioConfig = { channelName: '' };
        await mount();
        await idle();
        expect(h.imports).toBe(0);
        cleanup();
        h.radioConfig = { configured: true };
        h.user = null;
        await mount();
        await idle();
        expect(h.imports).toBe(0);
        cleanup();
        h.user = { id: 7, name: 'Ann', timezone: 'UTC', permissions: [] };
        for (const c of [{ saveData: true }, { effectiveType: '3g' }, { effectiveType: '2g' }]) {
            connection(c);
            await mount();
            await idle();
            expect(h.imports, JSON.stringify(c)).toBe(0);
            cleanup();
        }
    });

    it('voice turned on for the org in this tab: the idle moment after it', async () => {
        h.radioConfig = { configured: false };
        const view = await mount();
        await idle();
        h.radioConfig = { configured: true };
        view.rerender(app());
        await idle();
        expect(h.imports).toBe(1);
    });

    it('at once when the dock opens, whatever the connection; never when LiveKit is not what carries voice here', async () => {
        connection({ saveData: true });
        const view = await mount();
        h.open = true;
        view.rerender(app());
        await step();
        expect(h.imports).toBe(1);
        cleanup();
        h.kit = liveKitLoader((() => { h.imports += 1; return here(); }) as () => Promise<never>);
        h.imports = 0;
        h.radioConfig = { configured: false };
        await mount();
        expect(h.imports).toBe(0);
    });

    it('a push-to-talk press asks again for what a first try lost', async () => {
        h.importKit = missing;
        connection({ saveData: true });
        await mount();
        await act(async () => { radio.setIsEnabled(true); });
        await step();
        const tried = h.imports;
        expect(tried).toBeGreaterThan(0);
        expect(h.kit.held()).toBeNull();
        h.importKit = here;
        act(() => { radio.pttPress(); });
        await step();
        expect(h.imports).toBe(tried + 1);
        expect(h.kit.held()).not.toBeNull();
    });
});

describe('a key press on a joined net', () => {
    it('never waits on the code: the browser is asked for the microphone in the press itself', async () => {
        lk.refuseMic = true;
        await mount();
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        expect(radio.live[CMD].status).toBe('joined');
        const before = lk.captures;
        lk.refuseMic = false;
        // Anything the press awaited before asking would put this off to a later turn.
        act(() => {
            radio.pttPress();
            expect(lk.captures).toBe(before + 1);
        });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        expect(h.imports).toBe(1);
    });

    it('with the code warmed, turning voice on asks for the microphone in the press itself', async () => {
        await mount();
        await idle();
        act(() => {
            radio.setIsEnabled(true);
            expect(lk.captures).toBe(1);
        });
    });
});

describe('a join that came before the code', () => {
    it('waits for it with its net in the radio, then joins; the token is asked for only after it', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.importKit = () => new Promise((r) => { land = r; });
        await mount();
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        expect(radio.nets.map((n) => [n.room, n.joining])).toEqual([[CMD, true]]);
        expect(asked('radio:auth')).toBe(0);
        land(fakeLiveKitModule);
        await step();
        expect(radio.live[CMD].status).toBe('joined');
        expect(lk.live()).toEqual([CMD]);
        expect(lk.captures).toBe(1);
    });

    it('left while it loads: no room is made, no token is asked for and the radio says nothing', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.importKit = () => new Promise((r) => { land = r; });
        await mount();
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        act(() => { radio.stopListening(CMD); });
        land(fakeLiveKitModule);
        await step();
        expect(lk.rooms).toEqual([]);
        expect(asked('radio:auth')).toBe(0);
        expect(said()).toEqual([]);
    });

    it('left and joined again while it loads: one room, one token', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.importKit = () => new Promise((r) => { land = r; });
        await mount();
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        act(() => { radio.stopListening(CMD); });
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        land(fakeLiveKitModule);
        await step();
        expect(lk.rooms).toHaveLength(1);
        expect(asked('radio:auth')).toBe(1);
        expect(radio.live[CMD].status).toBe('joined');
    });

    it('voice turned off while it loads: the browser is never asked for the microphone', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.importKit = () => new Promise((r) => { land = r; });
        await mount();
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        act(() => { radio.setIsEnabled(false); });
        land(fakeLiveKitModule);
        await step();
        expect(lk.captures).toBe(0);
        expect(lk.rooms).toEqual([]);
        expect(radio.micBlocked).toBe(false);
    });
});

describe('what this browser remembers while the code is on its way', () => {
    const late = () => {
        let land: (v: unknown) => void = () => undefined;
        h.importKit = () => new Promise((r) => { land = r; });
        return () => land(fakeLiveKitModule);
    };
    const start = async () => {
        remember();
        const land = late();
        await mount();
        await act(async () => { void radio.turnOn(); });
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual(STACK.order);
        return land;
    };

    it('what was done meanwhile is remembered when it lands, and not before', async () => {
        const land = await start();
        act(() => { radio.stopListening(TAC); });
        act(() => { radio.moveTo(CMD, 0); });
        expect(stored()).toEqual(STACK);
        land();
        await step();
        expect(lk.live().sort()).toEqual([CMD, LOG].sort());
        expect(stored()).toMatchObject({ order: [CMD, LOG], talkRoom: CMD });
    });

    it('every net left meanwhile: none is remembered, as with any net left', async () => {
        const land = await start();
        for (const room of STACK.order) act(() => { radio.stopListening(room); });
        land();
        await step();
        expect(lk.rooms).toEqual([]);
        expect(stored()).toMatchObject({ order: [], talkRoom: null });
    });

    it('voice off meanwhile, and on again with no net: what was remembered stays', async () => {
        const land = await start();
        act(() => { radio.setIsEnabled(false); });
        act(() => { radio.setIsEnabled(true); });
        land();
        await step();
        expect(lk.rooms).toEqual([]);
        expect(stored()).toEqual(STACK);
    });

    it('a net taken once it is here is remembered at once', async () => {
        await mount();
        await idle();
        await act(async () => { void radio.talkOn({ room: LOG, name: 'Logistics' }); });
        expect(stored()).toMatchObject({ order: [LOG], talkRoom: LOG });
    });
});

// The moved build last: the mark is the tab's for good (lib/buildMoved.ts).
describe('code that did not load', () => {
    const nothingHalfJoined = () => {
        expect(radio.nets).toEqual([]);
        expect(radio.live).toEqual({});
        expect(radio.talkRoom).toBeNull();
        expect(lk.rooms).toEqual([]);
        expect(asked('radio:auth')).toBe(0);
        expect(asked('radio:lease')).toBe(0);
        expect(radio.micBlocked).toBe(false);
        expect(lk.captures).toBe(0);
    };

    it.each([
        ['missing, on the build this tab runs', missing, 'one'],
        ['refused, on the build this tab runs', () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')), 'one'],
        ['missing, with no word from the server', missing, null],
    ] as const)('%s: LiveKit is unavailable, the net Discord has is handed over, and nothing is half joined', async (_name, fails, runs) => {
        h.importKit = fails as () => Promise<unknown>;
        serverRuns(runs);
        await mount();
        await act(async () => { await radio.refreshNets(); });
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.livekitUnavailable]);
        expect(radio.notices[0].alternative).toEqual({ name: 'Hangar Bay', carrier: 'Discord', href: 'https://discord.com/channels/1/2' });
        nothingHalfJoined();
        // The carrier back: the same press joins.
        h.importKit = here;
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        expect(radio.live[CMD].status).toBe('joined');
    });

    it('several nets at once: said once, and none of them is left behind', async () => {
        h.importKit = missing;
        await mount();
        await act(async () => { await Promise.all([radio.talkOn({ room: CMD, name: 'Command' }), radio.listenTo({ room: LOG, name: 'Logistics' })]); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.livekitUnavailable]);
        nothingHalfJoined();
        // The second was no press that turned voice on; the last net to go still turns it off.
        expect(radio.isEnabled).toBe(false);
        expect(stored()).toBeNull();
    });

    it.each([
        ['Turn on', () => radio.turnOn()],
        ["a net's own press", () => radio.talkOn({ room: LOG, name: 'Logistics' })],
    ] as const)('%s: what this browser remembers is as it was, and voice is off again, so Turn on brings it back', async (_name, press) => {
        remember();
        h.importKit = missing;
        await mount();
        await act(async () => { await press(); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.livekitUnavailable]);
        expect(radio.error).toBe(DOCK_WORDS.livekitUnavailable);
        expect(stored()).toEqual(STACK);
        expect(radio.isEnabled).toBe(false);
        nothingHalfJoined();
        h.importKit = here;
        await act(async () => { await radio.turnOn(); });
        await step();
        expect(heldNow()).toEqual(STACK);
        expect(lk.live().sort()).toEqual([CMD, LOG, TAC].sort());
        expect(stored()).toEqual(STACK);
    });

    it('nothing remembered: Turn on on the start net leaves nothing remembered, and is the way back', async () => {
        h.importKit = missing;
        await mount();
        await act(async () => { await radio.turnOn(); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.livekitUnavailable]);
        expect(stored()).toBeNull();
        expect(radio.isEnabled).toBe(false);
        h.importKit = here;
        await act(async () => { await radio.turnOn(); });
        await step();
        expect(radio.live[CMD].status).toBe('joined');
        expect(stored()).toMatchObject({ order: [CMD], talkRoom: CMD });
    });

    it('voice that was on before the press stays on', async () => {
        remember();
        h.importKit = missing;
        await mount();
        // Turned on for a net and off by the member: the next time it comes on is its own.
        await act(async () => { void radio.talkOn({ room: LOG, name: 'Logistics' }); });
        act(() => { radio.setIsEnabled(false); });
        act(() => { radio.setIsEnabled(true); });
        await step();
        await act(async () => { await radio.talkOn({ room: LOG, name: 'Logistics' }); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.livekitUnavailable]);
        expect(radio.isEnabled).toBe(true);
        expect(stored()).toEqual(STACK);
        nothingHalfJoined();
    });

    it('a net the server refused, the code here: not a load that failed, so voice stays on', async () => {
        h.rpc.mockImplementation(async (action: string) => { if (action === 'radio:auth') throw new Error('refused'); return {}; });
        await mount();
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        expect(radio.nets).toEqual([]);
        expect(said()).toHaveLength(1);
        expect(said()).not.toEqual([DOCK_WORDS.livekitUnavailable]);
        expect(radio.isEnabled).toBe(true);
    });

    it('an order accepted with voice off: voice off again, the order still theirs to answer', async () => {
        remember();
        h.importKit = missing;
        h.open = true;
        h.moves = [{
            id: '1e1e1e1e-0000-4000-8000-000000000001', outcome: 'asked', room: LOG, netName: 'Logistics', actorName: 'Okafor', fromRoom: null, reason: null,
            createdAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
        }];
        await mount();
        expect(radio.orders).toHaveLength(1);
        await act(async () => { await radio.answerOrder(radio.orders[0].id, 'accept'); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.livekitUnavailable]);
        expect(radio.isEnabled).toBe(false);
        expect(radio.orders).toHaveLength(1);
        expect(asked('radio:answer_move')).toBe(0);
        expect(stored()).toEqual(STACK);
        nothingHalfJoined();
    });

    it('one net given up while another still waits: voice stays on for it, and it joins', async () => {
        const answers: ((v: unknown) => void)[] = [];
        vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { answers.push(r); })));
        h.importKit = missing;
        await mount();
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        let land: (v: unknown) => void = () => undefined;
        h.importKit = () => new Promise((r) => { land = r; });
        await act(async () => { void radio.listenTo({ room: LOG, name: 'Logistics' }); });
        answers[0]({ ok: true, json: async () => ({ buildId: 'one' }) });
        await step();
        expect(radio.nets.map((n) => n.room)).toEqual([LOG]);
        expect(radio.isEnabled).toBe(true);
        land(fakeLiveKitModule);
        await step();
        expect(radio.live[LOG].status).toBe('joined');
        expect(stored()).toMatchObject({ order: [LOG], talkRoom: LOG });
    });

    it('a press meanwhile brought the code, while the server was asked which build it runs: the net joins', async () => {
        let answer: (v: unknown) => void = () => undefined;
        vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { answer = r; })));
        h.importKit = missing;
        await mount();
        await act(async () => { void radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        h.importKit = here;
        act(() => { radio.pttPress(); });
        await step();
        expect(h.kit.held()).not.toBeNull();
        answer({ ok: true, json: async () => ({ buildId: 'one' }) });
        await step();
        expect(radio.live[CMD].status).toBe('joined');
        expect(said()).toEqual([]);
        expect(stored()).toMatchObject({ order: [CMD], talkRoom: CMD });
    });

    it('missing, and the server runs another build: reload to join, no carrier blamed, none offered, nothing half joined', async () => {
        expect(buildMoved()).toBe(false);
        h.importKit = missing;
        serverRuns('two');
        await mount();
        await act(async () => { await radio.refreshNets(); });
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.newVersion]);
        expect(said().join()).not.toMatch(/LiveKit|Discord/);
        expect(radio.notices[0].alternative).toBeUndefined();
        expect(radio.error).toBe(DOCK_WORDS.newVersion);
        nothingHalfJoined();
    });

    it('a moved build: told to reload, and after the reload Turn on brings back the nets, their order and their places', async () => {
        remember();
        h.importKit = missing;
        serverRuns('two');
        await mount();
        await act(async () => { await radio.turnOn(); });
        await step(5000);
        expect(said()).toEqual([DOCK_WORDS.newVersion]);
        expect(stored()).toEqual(STACK);
        expect(radio.isEnabled).toBe(false);
        await reload();
        await act(async () => { await radio.turnOn(); });
        await step();
        expect(heldNow()).toEqual(STACK);
        expect(stored()).toEqual(STACK);
    });

    it('once the banner knows the build moved, the server is not asked and no idle moment asks for the code', async () => {
        markBuildMoved();
        await mount();
        await idle();
        expect(h.imports).toBe(0);
        h.importKit = missing;
        await act(async () => { await radio.talkOn({ room: CMD, name: 'Command' }); });
        await step();
        expect(said()).toEqual([DOCK_WORDS.newVersion]);
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });
});
