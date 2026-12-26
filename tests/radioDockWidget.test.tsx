import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent, screen, within } from '@testing-library/react';
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import type { CommsMoveCard, VoiceNet } from '../types';

// =============================================================================
// The dock as the member sees it (components/ui/RadioWidget.tsx + components/ui/radio/*), mounted over the REAL
// RadioContext with a fake LiveKit. What the drawings and the plan's words put on screen: the three states, the
// stack and its controls, the full radio, the other-carrier net, the answer hint, the latch bar, the move / ask /
// invite cards and the push-to-talk settings — and that the drag on a row and the ▲▼ buttons put the nets in the
// same order.
// =============================================================================

const h = vi.hoisted(() => ({
    user: { id: 7, name: 'Ann', timezone: 'UTC', role: 'Member' as string, roleId: 3 as number },
    orgMeta: { clientRoleId: 9 } as Record<string, unknown>,
    nav: vi.fn<(view: string) => void>(),
    rpc: null as unknown as ReturnType<typeof vi.fn>,
    open: true,
    setOpen: null as unknown as ReturnType<typeof vi.fn>,
    radioConfig: { configured: true, channelName: '' } as Record<string, unknown>,
    nets: null as unknown,
    inbox: { moves: [], calls: [] } as unknown,
    hid: { isSupported: true, isPTTActive: false, pairedDeviceName: null as string | null },
}));

vi.mock('livekit-client', async () => (await import('./fixtures/fakeLiveKit')).fakeLiveKitModule);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ brandingConfig: {}, radioConfig: h.radioConfig, rpcAction: h.rpc, hydratedServiceRequests: [], operations: [], orgMeta: h.orgMeta }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: h.radioConfig }) }));
vi.mock('../contexts/HIDPTTContext', () => ({
    useHIDPTT: () => ({
        ...h.hid, boundButtonLabel: h.hid.pairedDeviceName ? 'Button 3' : null, isBinding: false, bindingPrompt: null, bindingError: null,
        bindGamepad: vi.fn(), bindHID: vi.fn(async () => undefined), cancelBinding: vi.fn(), unpair: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: h.open, setIsRadioOpen: h.setOpen, setActiveView: h.nav }) }));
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
const { default: RadioWidget, DOCK_LINE_OFFSET } = await import('../components/ui/RadioWidget');
const { preloadDockCode } = await import('../components/ui/radio/dockCode');
// The dock's body is code of its own: here, as the idle moment or voice on leaves it.
await preloadDockCode();
const RadioOverlay = (await import('../components/ui/RadioOverlay')).default;
const { takeSnapshot, prepareFrame } = await import('../lib/capture/frameClone');
const { buildNameNet } = await import('../lib/capture/frameNets');
const { useDockToastOffset, DOCK_TOAST_CLEARANCE_PX } = await import('../components/ui/radio/dockMedia');
const { DOCK_WORDS, PTT_PREFS_STORE, MIC_MUTE_STORE } = await import('../lib/voiceDock');
const { MOVE_UNDO_MS } = await import('../lib/commsVoice');

const CMD = 'radio-command';
const LOG = 'radio-logistics';
const TAC = 'radio-tac-3';
const UNIT = 'radio-unit-12';
const RESCUE = 'radio-rescue-1';
const net = (over: Partial<VoiceNet> & Pick<VoiceNet, 'room' | 'name' | 'scope'>): VoiceNet => ({
    key: null, carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null,
    port: null, url: null, discordChannelId: null, ...over,
});
const NETS = {
    nets: [
        net({ key: 'channel:command', room: CMD, name: 'Command', scope: 'standing', purpose: 'Wing leads and dispatch' }),
        net({ key: 'channel:logistics', room: LOG, name: 'Logistics', scope: 'standing' }),
        net({ key: 'channel:tac-3', room: TAC, name: 'Tac 3', scope: 'standing' }),
        net({ key: 'channel:rescue-1', room: RESCUE, name: 'Rescue 1', scope: 'standing' }),
        net({ key: 'unit:12', room: UNIT, name: '2nd Recovery', scope: 'unit', unitId: 12, legacyName: 'SQD-2ND' }),
        net({ key: 'net:0f0f0f0f-0000-4000-8000-0000000000aa', carrier: 'discord_voice', room: null, name: 'Hangar Bay', scope: 'standing', url: 'https://discord.com/channels/1/2' }),
        net({ key: 'net:0f0f0f0f-0000-4000-8000-0000000000bb', carrier: 'teamspeak', room: null, name: 'Old TS', scope: 'standing', url: 'javascript:alert(1)' }),
    ],
    startRoom: CMD,
    leadsUnitIds: [],
};
const MOVE_ID = '1e1e1e1e-0000-4000-8000-000000000001';
const card = (outcome: CommsMoveCard['outcome'], over: Partial<CommsMoveCard> = {}): CommsMoveCard => ({
    id: MOVE_ID, outcome, room: RESCUE, netName: 'Rescue 1', actorName: 'Okafor', fromRoom: CMD, reason: null,
    createdAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: '2030-01-01T21:12:00.000Z', ...over,
});

let radio: ReturnType<typeof useRadio>;
const Probe: React.FC = () => {
    const value = useRadio();
    React.useEffect(() => { radio = value; }, [value]);
    return null;
};
const app = () => <RadioProvider><Probe /><RadioWidget /></RadioProvider>;
const step = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const answers = () => h.rpc.mock.calls.filter(([a]) => a === 'radio:answer_move').map(([, p]) => p);
const rowOf = (name: string) => {
    const row = screen.getAllByTestId('net-row').find((r) => within(r).queryByText(name) !== null);
    if (!row) throw new Error(`no row for ${name}`);
    return row;
};
const order = () => screen.getAllByTestId('net-row').map((r) => r.getAttribute('data-room'));

async function mount() {
    const view = render(app());
    await step();
    return view;
}
/** An order reaches a member on voice the way it does in life: the bell's relay, then the inbox read. */
async function deliver(moves: CommsMoveCard[]) {
    h.inbox = { moves, calls: [] };
    act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update')); });
    await step();
}
async function turnOnWith(...rooms: string[]) {
    for (const [i, room] of rooms.entries()) {
        const name = NETS.nets.find((n) => n.room === room)?.name ?? room;
        await act(async () => { await (i === 0 ? radio.talkOn({ room, name }) : radio.listenTo({ room, name })); });
    }
    await step();
}

beforeEach(() => {
    vi.useFakeTimers();
    lk.reset();
    localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn(() => true);
    h.user = { id: 7, name: 'Ann', timezone: 'UTC', role: 'Member', roleId: 3 };
    h.orgMeta = { clientRoleId: 9 };
    h.nav.mockReset();
    h.open = true;
    h.setOpen = vi.fn();
    h.radioConfig = { configured: true, channelName: '' };
    h.nets = NETS;
    h.inbox = { moves: [], calls: [] };
    h.hid = { isSupported: true, isPTTActive: false, pairedDeviceName: null };
    h.rpc = vi.fn(async (action: string, payload: Record<string, unknown>) => {
        if (action === 'radio:auth') return { livekitToken: payload.roomName, url: 'wss://livekit.test' };
        if (action === 'radio:lease') return { expiresAt: new Date(Date.now() + 75_000).toISOString() };
        if (action === 'radio:answer_move') return { state: payload.answer === 'undo' ? 'undone' : payload.answer === 'decline' ? 'declined' : 'accepted' };
        return {};
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
});

describe('the three states, in words people say', () => {
    it('off: Voice off, how many nets the member can join, Turn on — which joins the org\'s start net', async () => {
        await mount();
        const bar = screen.getByTestId('dock-bar');
        expect(bar).toHaveAttribute('data-state', 'off');
        expect(within(bar).getByText(DOCK_WORDS.voiceOff)).toBeInTheDocument();
        expect(within(bar).getByText(DOCK_WORDS.netsYouCanJoin(5))).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(bar).getByRole('button', { name: DOCK_WORDS.turnOn })); });
        await step();
        expect(radio.talkRoom).toBe(CMD);
        expect(screen.getAllByTestId('net-row')).toHaveLength(1);
    });

    it('on, collapsed: the hot net and its carrier, +n more by name, push-to-talk with the key', async () => {
        await mount();
        await turnOnWith(CMD, LOG, UNIT);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.collapse }));
        const bar = screen.getByTestId('dock-bar');
        expect(bar).toHaveAttribute('data-state', 'on');
        expect(within(bar).getByText('Command')).toBeInTheDocument();
        expect(within(bar).getByText('· LiveKit')).toBeInTheDocument();
        expect(within(bar).getByText(DOCK_WORDS.more(['Logistics', '2nd Recovery']))).toBeInTheDocument();
        expect(within(bar).getByText(DOCK_WORDS.holdToTalk('Right Ctrl'))).toBeInTheDocument();
        // Speaking: the bar says where the key went.
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(screen.getByTestId('dock-bar')).toHaveAttribute('data-state', 'speaking');
        expect(within(screen.getByTestId('dock-bar')).getByText(DOCK_WORDS.talkingOn('Command'))).toBeInTheDocument();
        fireEvent.keyUp(window, { code: 'ControlRight' });
        await step();
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.expand }));
        expect(screen.getByTestId('net-stack')).toBeInTheDocument();
    });

    it('the on-screen Hold to talk keys the hot net while pressed', async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.collapse }));
        const ptt = screen.getByTestId('dock-ptt');
        fireEvent.pointerDown(ptt);
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.pointerUp(ptt);
        await step();
        expect(lk.keyed()).toEqual([]);
    });
});

describe('the stack', () => {
    it('says Your nets, n of 4, which net talks and which listen, each net\'s key, and its controls', async () => {
        await mount();
        await turnOnWith(CMD, LOG, UNIT);
        expect(screen.getByRole('heading', { name: DOCK_WORDS.yourNets })).toBeInTheDocument();
        expect(screen.getByTestId('dock-count')).toHaveTextContent('3 of 4');
        const hot = rowOf('Command');
        expect(hot).toHaveAttribute('data-listen', 'talk');
        expect(within(hot).getByText(DOCK_WORDS.rowTalking)).toBeInTheDocument();
        expect(within(hot).getByText(DOCK_WORDS.key(1))).toBeInTheDocument();
        // The hot net has nothing to make hot or answer.
        expect(within(hot).queryByRole('button', { name: DOCK_WORDS.talkHere })).toBeNull();
        expect(within(hot).queryByTestId('hold-to-answer')).toBeNull();
        const log = rowOf('Logistics');
        expect(log).toHaveAttribute('data-listen', 'monitor');
        expect(within(log).getByText(DOCK_WORDS.rowListening)).toBeInTheDocument();
        expect(within(log).getByText(DOCK_WORDS.key(2))).toBeInTheDocument();
        expect(within(log).getByRole('button', { name: DOCK_WORDS.talkHere })).toBeInTheDocument();
        expect(within(log).getByTestId('hold-to-answer')).toHaveTextContent(DOCK_WORDS.holdToAnswer);
        expect(within(log).getByRole('button', { name: `${DOCK_WORDS.stopListening}: Logistics` })).toBeInTheDocument();
        expect(within(log).getByRole('button', { name: `${DOCK_WORDS.moveUp}: Logistics` })).toBeInTheDocument();
        expect(within(log).getByRole('radiogroup', { name: DOCK_WORDS.placement('Logistics') })).toBeInTheDocument();
        // The first net cannot go up and the last cannot go down: those buttons are out, not greyed.
        expect(within(hot).queryByRole('button', { name: `${DOCK_WORDS.moveUp}: Command` })).toBeNull();
        expect(within(rowOf('2nd Recovery')).queryByRole('button', { name: `${DOCK_WORDS.moveDown}: 2nd Recovery` })).toBeNull();
        // The default key is Right Ctrl, so the answer hint sends the member to Hold to answer.
        expect(screen.getByTestId('answer-hint')).toHaveTextContent(DOCK_WORDS.answerHintModifier('Right Ctrl'));
    });

    it('with a plain key the hint is PTT + a number, naming the hot net', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'hold' }));
        await mount();
        await turnOnWith(CMD, LOG);
        expect(screen.getByTestId('answer-hint')).toHaveTextContent(DOCK_WORDS.answerHint('V', 'Command'));
    });

    it('a lowered net says so, and why, to a screen reader too', async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        act(() => lk.room(CMD).speak('Okafor'));
        await step();
        const log = rowOf('Logistics');
        expect(log).toHaveAttribute('data-lowered', 'true');
        expect(within(log).getByTestId('net-lowered')).toHaveTextContent(DOCK_WORDS.loweredSr);
        expect(within(log).getByTestId('net-lowered')).toHaveTextContent(`${DOCK_WORDS.lowered} · -12 dB`);
    });

    it('the people on a net carry the listening mark', async () => {
        await mount();
        await turnOnWith(CMD);
        act(() => { lk.room(CMD).arrive('3', 'Dispatch', 'monitor'); lk.room(CMD).arrive('4', 'Chen', 'talk'); lk.room(CMD).speak('Chen'); });
        await step();
        const people = within(rowOf('Command')).getByTestId('net-people');
        expect(people).toHaveTextContent('Dispatch');
        expect(people).toHaveTextContent(DOCK_WORDS.listeningSr);
        expect(people).toHaveTextContent(DOCK_WORDS.speakingSr);
    });

    it('a drag on a row and the ▲▼ buttons put the nets in the same order', async () => {
        await mount();
        await turnOnWith(CMD, LOG, UNIT, TAC);
        expect(order()).toEqual([CMD, LOG, UNIT, TAC]);
        // Drag Tac 3 onto the first row.
        fireEvent.dragStart(rowOf('Tac 3'), { dataTransfer: { setData: () => undefined, effectAllowed: '' } });
        fireEvent.dragOver(rowOf('Command'));
        fireEvent.drop(rowOf('Command'));
        await step();
        const dragged = order();
        expect(dragged).toEqual([TAC, CMD, LOG, UNIT]);
        // Back down with ▼ three times, then up again with ▲ three times: the same place the drag put it.
        for (let i = 0; i < 3; i += 1) fireEvent.click(within(rowOf('Tac 3')).getByRole('button', { name: `${DOCK_WORDS.moveDown}: Tac 3` }));
        await step();
        expect(order()).toEqual([CMD, LOG, UNIT, TAC]);
        for (let i = 0; i < 3; i += 1) fireEvent.click(within(rowOf('Tac 3')).getByRole('button', { name: `${DOCK_WORDS.moveUp}: Tac 3` }));
        await step();
        expect(order()).toEqual(dragged);
        expect(within(rowOf('Tac 3')).getByText(DOCK_WORDS.key(1))).toBeInTheDocument();
    });

    it('Talk here makes a listened net hot; Stop listening leaves it; L / C / R places it', async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        fireEvent.click(within(rowOf('Logistics')).getByRole('radio', { name: 'L' }));
        await step();
        expect(radio.nets.find((n) => n.room === LOG)?.pan).toBe('left');
        expect(within(rowOf('Logistics')).getByText(`${DOCK_WORDS.key(2)} · Left`)).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(rowOf('Logistics')).getByRole('button', { name: DOCK_WORDS.talkHere })); });
        await step();
        expect(radio.talkRoom).toBe(LOG);
        fireEvent.click(within(rowOf('Command')).getByRole('button', { name: `${DOCK_WORDS.stopListening}: Command` }));
        await step();
        expect(order()).toEqual([LOG]);
    });

    it('Hold to answer keys that net while held and leaves the hot net hot', async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        const answer = within(rowOf('Logistics')).getByTestId('hold-to-answer');
        fireEvent.pointerDown(answer);
        await step();
        expect(lk.keyed()).toEqual([LOG]);
        expect(radio.talkRoom).toBe(CMD);
        fireEvent.pointerUp(answer);
        await step();
        expect(lk.keyed()).toEqual([]);
    });

    it('adding a net lists what the member may join; a net another product carries says so, with its link only when safe', async () => {
        await mount();
        await turnOnWith(CMD);
        fireEvent.click(screen.getByTestId('add-net'));
        const list = screen.getByTestId('add-net-list');
        const names = within(list).getAllByTestId('joinable-net').map((li) => li.querySelector('span')?.textContent);
        expect(names).toEqual(['Logistics', 'Tac 3', 'Rescue 1', '2nd Recovery', 'Hangar Bay', 'Old TS']);
        const unit = within(list).getAllByTestId('joinable-net')[3];
        expect(unit).toHaveTextContent('Unit net · was SQD-2ND');
        const hangar = within(list).getAllByTestId('joinable-net')[4];
        expect(hangar).toHaveTextContent(DOCK_WORDS.otherCarrier('Discord'));
        expect(within(hangar).getByRole('link', { name: /open/i })).toHaveAttribute('href', 'https://discord.com/channels/1/2');
        const ts = within(list).getAllByTestId('joinable-net')[5];
        expect(ts).toHaveTextContent(DOCK_WORDS.otherCarrier('TeamSpeak'));
        expect(within(ts).queryByRole('link')).toBeNull();
        await act(async () => { fireEvent.click(within(within(list).getAllByTestId('joinable-net')[0]).getByRole('button', { name: DOCK_WORDS.listen })); });
        await step();
        expect(order()).toEqual([CMD, LOG]);
    });

    it('a full radio says it holds 4 nets instead of offering a fifth', async () => {
        await mount();
        await turnOnWith(CMD, LOG, UNIT, TAC);
        expect(screen.queryByTestId('add-net')).toBeNull();
        expect(screen.getByTestId('dock-full')).toHaveTextContent(DOCK_WORDS.full);
    });

    it('without LiveKit the dock says MyRSI cannot carry voice and lists only the nets other products carry', async () => {
        h.radioConfig = { configured: false, channelName: '' };
        await mount();
        expect(screen.getByText(DOCK_WORDS.noLiveKit)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: DOCK_WORDS.turnOn })).toBeNull();
        const names = screen.getAllByTestId('joinable-net').map((li) => li.querySelector('span')?.textContent);
        expect(names).toEqual(['Hangar Bay', 'Old TS']);
    });
});

describe('the mic mute: a 44 px toggle while in a net, the dock says Muted', () => {
    it('the bar: no Mute with voice off; in a net, Mute takes push-to-talk away and says Muted; Unmute brings it back', async () => {
        await mount();
        expect(screen.queryByTestId('dock-mute')).toBeNull();
        await turnOnWith(CMD, LOG);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.collapse }));
        const bar = screen.getByTestId('dock-bar');
        const mute = within(bar).getByRole('button', { name: DOCK_WORDS.mute });
        expect(mute).toHaveAttribute('aria-pressed', 'false');
        expect(mute.className).toContain('size-11');
        fireEvent.click(mute);
        await step();
        expect(within(bar).getByTestId('dock-muted')).toHaveTextContent(DOCK_WORDS.muted);
        expect(within(bar).queryByTestId('dock-ptt')).toBeNull();
        // A toggle keeps its one name and says it is pressed: never "Unmute, pressed".
        const unmute = within(bar).getByRole('button', { name: DOCK_WORDS.mute, pressed: true });
        expect(within(bar).queryByRole('button', { name: DOCK_WORDS.unmute })).toBeNull();
        expect(unmute).toHaveAttribute('title', DOCK_WORDS.unmute);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([]);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        fireEvent.click(unmute);
        await step();
        expect(within(bar).queryByTestId('dock-muted')).toBeNull();
        fireEvent.pointerDown(within(bar).getByTestId('dock-ptt'));
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.pointerUp(within(bar).getByTestId('dock-ptt'));
        await step();
    });

    it('the expanded dock: Mute in its header; muted, the hot row says Muted and Hold to answer and its hint are not drawn', async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        const panel = screen.getByTestId('dock-panel');
        expect(within(rowOf('Logistics')).getByTestId('hold-to-answer')).toBeInTheDocument();
        expect(screen.getByTestId('answer-hint')).toBeInTheDocument();
        fireEvent.click(within(panel).getByRole('button', { name: DOCK_WORDS.mute }));
        await step();
        expect(within(rowOf('Command')).getByText(DOCK_WORDS.muted)).toBeInTheDocument();
        expect(within(rowOf('Logistics')).queryByTestId('hold-to-answer')).toBeNull();
        expect(screen.queryByTestId('answer-hint')).toBeNull();
        expect(within(panel).getByRole('button', { name: DOCK_WORDS.mute })).toHaveAttribute('aria-pressed', 'true');
        expect(within(panel).queryByRole('button', { name: DOCK_WORDS.unmute })).toBeNull();
    });
});

describe("sweep (comms, 2026-11-21): the mute is the browser's, and LiveKit going away mid-net", () => {
    it("another tab muting: this tab's open mic closes, its key sends nothing, and it says Muted; unmuted there, the key works again", async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        // The other tab writes the store; the browser tells this one with a storage event (never the writer).
        act(() => {
            localStorage.setItem(MIC_MUTE_STORE, 'true');
            window.dispatchEvent(new StorageEvent('storage', { key: MIC_MUTE_STORE, newValue: 'true' }));
        });
        await step();
        expect(lk.keyed()).toEqual([]);
        expect(radio.micMuted).toBe(true);
        expect(within(rowOf('Command')).getByText(DOCK_WORDS.muted)).toBeInTheDocument();
        fireEvent.keyUp(window, { code: 'ControlRight' });
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([]);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key: MIC_MUTE_STORE, newValue: 'false' })); });
        await step();
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.keyUp(window, { code: 'ControlRight' });
        await step();
    });

    it('LiveKit unset while the member is on nets: the stack stays, with Turn off and Mute, and no way to add another', async () => {
        const view = await mount();
        await turnOnWith(CMD, LOG);
        h.radioConfig = { configured: false, channelName: '' };
        view.rerender(app());
        await step();
        const panel = screen.getByTestId('dock-panel');
        expect(screen.getByTestId('net-stack')).toBeInTheDocument();
        expect(within(rowOf('Command')).getByText('Command')).toBeInTheDocument();
        expect(screen.getByText(DOCK_WORDS.liveKitGone)).toBeInTheDocument();
        expect(screen.queryByText(DOCK_WORDS.noLiveKit)).toBeNull();
        expect(screen.queryByTestId('add-net')).toBeNull();
        expect(within(panel).getByRole('button', { name: DOCK_WORDS.mute })).toBeInTheDocument();
        fireEvent.click(within(panel).getByRole('button', { name: DOCK_WORDS.turnOff }));
        await step();
        expect(radio.isEnabled).toBe(false);
        // Off, and still unset: the dock is back to the nets other products carry.
        expect(screen.getByText(DOCK_WORDS.noLiveKit)).toBeInTheDocument();
        expect(screen.queryByTestId('net-stack')).toBeNull();
    });
});

describe('latch: a persistent bar while the mic is open', () => {
    it('Mic open on {Hot}, wherever the member is, until Close mic', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        const view = await mount();
        await turnOnWith(CMD, LOG);
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        // The dock shut: the bar is still there.
        h.open = false;
        view.rerender(app());
        await step();
        const bar = screen.getByTestId('latch-bar');
        expect(bar).toHaveTextContent(DOCK_WORDS.micOpenOn('Command'));
        expect(lk.keyed()).toEqual([CMD]);
        fireEvent.click(within(bar).getByRole('button', { name: DOCK_WORDS.closeMic }));
        await step();
        expect(screen.queryByTestId('latch-bar')).toBeNull();
        expect(lk.keyed()).toEqual([]);
    });
});

describe('the cards: moved, asked, invited, a pinned call', () => {
    it('moved: who moved them where, Undo — pressed in time, nothing switches and the answer is undo', async () => {
        await mount();
        await turnOnWith(CMD);
        await deliver([card('moved')]);
        const moved = screen.getByTestId('move-card');
        expect(moved).toHaveAttribute('data-outcome', 'moved');
        expect(moved).toHaveTextContent(DOCK_WORDS.moved('Okafor', 'Rescue 1'));
        expect(within(moved).getByTestId('move-undo-drain')).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(moved).getByRole('button', { name: DOCK_WORDS.undo })); });
        await step(MOVE_UNDO_MS * 2);
        expect(answers()).toEqual([{ moveId: MOVE_ID, answer: 'undo' }]);
        expect(radio.talkRoom).toBe(CMD);
        expect(screen.queryByTestId('move-card')).toBeNull();
    });

    it('moved, left alone: after 3 s the dock is on the new net and says the old one is still in it', async () => {
        await mount();
        await turnOnWith(CMD);
        await deliver([card('moved')]);
        await step(MOVE_UNDO_MS + 50);
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        expect(screen.getByText(DOCK_WORDS.movedOn('Rescue 1', 'Command'))).toBeInTheDocument();
    });

    it('asked: the reason quoted, Join or Stay on the hot net, and until when (24 h, the member\'s zone)', async () => {
        await mount();
        await turnOnWith(CMD);
        await deliver([card('asked', { reason: 'Hostiles at the wreck' })]);
        const asked = screen.getByTestId('move-card');
        expect(asked).toHaveTextContent(DOCK_WORDS.asked('Okafor', 'Rescue 1'));
        expect(asked).toHaveTextContent('“Hostiles at the wreck”');
        expect(asked).toHaveTextContent(DOCK_WORDS.until('21:12'));
        await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: DOCK_WORDS.stayOn('Command') })); });
        await step();
        expect(answers()).toEqual([{ moveId: MOVE_ID, answer: 'decline' }]);
        expect(radio.talkRoom).toBe(CMD);
    });

    it('invited with voice off: Turn on and join turns voice on, joins, and answers accept; Not now declines', async () => {
        h.inbox = { moves: [card('invited')], calls: [] };
        await mount();
        const invited = screen.getByTestId('move-card');
        expect(invited).toHaveTextContent(DOCK_WORDS.invited('Okafor', 'Rescue 1'));
        expect(within(invited).getByRole('button', { name: DOCK_WORDS.notNow })).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(invited).getByRole('button', { name: DOCK_WORDS.turnOnAndJoin })); });
        await step();
        expect(radio.isEnabled).toBe(true);
        expect(radio.talkRoom).toBe(RESCUE);
        expect(answers()).toEqual([{ moveId: MOVE_ID, answer: 'accept' }]);
    });

    it('a pinned call sits on its net\'s row: All stations · sender · time, the text, Got it', async () => {
        h.inbox = {
            moves: [],
            calls: [{ id: '2e2e2e2e-0000-4000-8000-000000000002', room: CMD, netName: 'Command', senderName: 'Okafor', body: 'Hold at Yela, hostiles at the wreck', createdAt: '2026-10-03T21:12:55.000Z', expiresAt: '2030-01-01T00:00:00.000Z' }],
        };
        await mount();
        await turnOnWith(CMD);
        await step(2_000);
        const pin = within(rowOf('Command')).getByTestId('call-pin');
        expect(pin).toHaveTextContent(DOCK_WORDS.call('Okafor', '21:12'));
        expect(pin).toHaveTextContent('Hold at Yela, hostiles at the wreck');
        fireEvent.click(within(pin).getByRole('button', { name: DOCK_WORDS.gotIt }));
        await step();
        expect(screen.queryByTestId('call-pin')).toBeNull();
    });
});

describe('push-to-talk settings', () => {
    it('reachable with voice off: the key, Change → press a key, hold or latch, the org\'s default, the device', async () => {
        await mount();
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.settings }));
        const settings = screen.getByTestId('ptt-settings');
        expect(within(settings).getByTestId('ptt-key')).toHaveTextContent('Right Ctrl');
        expect(settings).toHaveTextContent(DOCK_WORDS.browserOnly('Right Ctrl'));
        expect(within(settings).getByTestId('device-ptt')).toBeInTheDocument();
        fireEvent.click(within(settings).getByRole('button', { name: DOCK_WORDS.change }));
        expect(within(settings).getByTestId('ptt-capture')).toHaveTextContent(DOCK_WORDS.pressKey);
        fireEvent.keyDown(window, { code: 'Digit2' });
        expect(within(settings).getByRole('alert')).toHaveTextContent(DOCK_WORDS.captureDigitRefused);
        fireEvent.keyDown(window, { code: 'KeyV' });
        await step();
        expect(within(settings).getByTestId('ptt-key')).toHaveTextContent('V');
        expect(JSON.parse(localStorage.getItem(PTT_PREFS_STORE) ?? 'null')).toEqual({ key: 'KeyV', mode: 'hold' });
        fireEvent.click(within(settings).getByRole('radio', { name: DOCK_WORDS.latch }));
        expect(JSON.parse(localStorage.getItem(PTT_PREFS_STORE) ?? 'null')).toEqual({ key: 'KeyV', mode: 'latch' });
        fireEvent.click(within(settings).getByRole('button', { name: DOCK_WORDS.useOrgDefault }));
        expect(within(settings).getByTestId('ptt-key')).toHaveTextContent('Right Ctrl');
    });

    it('while a key is being captured, pressing the push-to-talk key does not key the mic', async () => {
        await mount();
        await turnOnWith(CMD);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.settings }));
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.change }));
        fireEvent.keyDown(window, { code: 'ControlRight' });
        await step();
        expect(lk.keyed()).toEqual([]);
    });

    it('a paired device is named, with a light that shows its button is heard', async () => {
        h.hid = { isSupported: true, isPTTActive: true, pairedDeviceName: 'Elgato Pedal' };
        await mount();
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.settings }));
        const device = screen.getByTestId('device-ptt');
        expect(device).toHaveTextContent('Elgato Pedal');
        expect(device).toHaveTextContent('Button 3');
        expect(device).toHaveTextContent('Pressed');
    });
});

// =============================================================================
// Review: what the member could not do, or was told wrongly, on screen. Each one failed before its fix.
// =============================================================================
describe('review: the cards and the words follow the state', () => {
    it('a moved order that waited for voice offers Join once voice is on: it is still the member\'s to answer', async () => {
        h.inbox = { moves: [card('moved')], calls: [] };
        await mount();
        expect(within(screen.getByTestId('move-card')).getByRole('button', { name: DOCK_WORDS.turnOnAndJoin })).toBeInTheDocument();
        // Voice on from the dock's own Turn on, not the card's: the card must not be left with Undo alone.
        await act(async () => { fireEvent.click(within(screen.getByTestId('dock-bar')).getByRole('button', { name: DOCK_WORDS.turnOn })); });
        await step();
        expect(radio.isEnabled).toBe(true);
        const moved = screen.getByTestId('move-card');
        await act(async () => { fireEvent.click(within(moved).getByRole('button', { name: DOCK_WORDS.join('Rescue 1') })); });
        await step();
        expect(radio.talkRoom).toBe(RESCUE);
        expect(answers()).toEqual([{ moveId: MOVE_ID, answer: 'accept' }]);
    });

    it('in latch mode nothing tells the member to hold the key: the hot row and the bar say latch, and the hint sends them to Hold to answer (PTT + n is a hold-mode chord)', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        await mount();
        await turnOnWith(CMD, LOG);
        const hot = rowOf('Command');
        expect(within(hot).getByText(`${DOCK_WORDS.latch} · V`)).toBeInTheDocument();
        expect(within(hot).queryByText(`${DOCK_WORDS.hold} · V`)).toBeNull();
        expect(screen.getByTestId('answer-hint')).toHaveTextContent(DOCK_WORDS.answerHintLatch('Command'));
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.collapse }));
        const bar = screen.getByTestId('dock-bar');
        expect(within(bar).getByText(DOCK_WORDS.latchToTalk('V'))).toBeInTheDocument();
        expect(within(bar).queryByText(DOCK_WORDS.holdToTalk('V'))).toBeNull();
    });

    it('a move that lands while the dock is collapsed to its bar shows the card — who moved you, and Undo — before it switches', async () => {
        await mount();
        await turnOnWith(CMD);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.collapse }));
        expect(screen.queryByTestId('dock-panel')).toBeNull();
        await deliver([card('moved')]);
        const moved = screen.getByTestId('move-card');
        expect(moved).toHaveTextContent(DOCK_WORDS.moved('Okafor', 'Rescue 1'));
        await act(async () => { fireEvent.click(within(moved).getByRole('button', { name: DOCK_WORDS.undo })); });
        await step(MOVE_UNDO_MS * 2);
        expect(answers()).toEqual([{ moveId: MOVE_ID, answer: 'undo' }]);
        expect(radio.talkRoom).toBe(CMD);
        // Answered: the dock goes back to the one line the member chose.
        expect(screen.queryByTestId('dock-panel')).toBeNull();
        expect(screen.getByTestId('dock-bar')).toBeInTheDocument();
    });

    it('a call pinned while the dock is collapsed shows its net\'s row until Got it', async () => {
        await mount();
        await turnOnWith(CMD);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.collapse }));
        h.inbox = {
            moves: [],
            calls: [{ id: '2e2e2e2e-0000-4000-8000-000000000002', room: CMD, netName: 'Command', senderName: 'Okafor', body: 'Hold at Yela', createdAt: '2026-10-03T21:12:55.000Z', expiresAt: '2030-01-01T00:00:00.000Z' }],
        };
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update')); });
        await step();
        const pin = within(rowOf('Command')).getByTestId('call-pin');
        fireEvent.click(within(pin).getByRole('button', { name: DOCK_WORDS.gotIt }));
        await step();
        expect(screen.queryByTestId('dock-panel')).toBeNull();
    });

    it('a move that lands while push-to-talk settings are open is shown above them, with its Undo', async () => {
        await mount();
        await turnOnWith(CMD);
        fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.settings }));
        expect(screen.getByTestId('ptt-settings')).toBeInTheDocument();
        await deliver([card('moved')]);
        expect(screen.getByTestId('ptt-settings')).toBeInTheDocument();
        expect(within(screen.getByTestId('move-card')).getByRole('button', { name: DOCK_WORDS.undo })).toBeInTheDocument();
    });

    it('the toast stack steps left of the open dock only where the dock is a panel: on a phone (a bottom sheet) it stays on screen', () => {
        const media = (narrow: boolean) => ((q: string) => ({
            matches: narrow && q.includes('max-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined,
            addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        const Offset: React.FC<{ open: boolean }> = ({ open }) => <output data-testid="offset">{JSON.stringify(useDockToastOffset(open) ?? null)}</output>;
        const before = window.matchMedia;
        try {
            window.matchMedia = media(false);
            const wide = render(<Offset open />);
            expect(wide.getByTestId('offset')).toHaveTextContent(JSON.stringify({ right: DOCK_TOAST_CLEARANCE_PX }));
            wide.rerender(<Offset open={false} />);
            expect(wide.getByTestId('offset')).toHaveTextContent('null');
            wide.unmount();
            window.matchMedia = media(true);
            const phone = render(<Offset open />);
            // At 390 the old offset (466 px from the right) put every toast off the left edge of the screen.
            expect(phone.getByTestId('offset')).toHaveTextContent('null');
        } finally {
            window.matchMedia = before;
        }
    });

    it('LiveKit\'s refusal hands over a net another carrier still has, and only through a safe link', async () => {
        await mount();
        await turnOnWith(CMD);
        lk.failConnect.add(LOG);
        await act(async () => { await radio.listenTo({ room: LOG, name: 'Logistics' }); });
        await step();
        const notice = screen.getByText(DOCK_WORDS.livekitRefused).closest('[role="status"]') as HTMLElement;
        expect(notice).toHaveTextContent(DOCK_WORDS.alternative('Hangar Bay', 'Discord'));
        expect(within(notice).getByRole('link', { name: /open/i })).toHaveAttribute('href', 'https://discord.com/channels/1/2');
        // The TeamSpeak net's javascript: link is never offered, there or anywhere.
        expect(notice).not.toHaveTextContent('Old TS');
    });
});

// A report's picture judges the page beneath by its reach class, and the dock rides on every page. Its nets, a pinned call,
// an order and its reason reach the member by a unit, a lease or an order addressed to them, so on a UNIFORM screen
// (Warehouse) a triager of equal reach outside the unit read them. Every dock root carries SHAPES_MARK.
describe('the report\'s picture draws the dock as shapes on every screen', () => {
    const BODY = 'Extraction from Kareah at 2100 bring the Hammerhead';
    const REASON = 'you are on medevac for the Pyro run tonight';
    const media = (narrow: boolean) => ((q: string) => ({
        matches: narrow && q.includes('max-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined,
        addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    /** The shell as DashboardApp lays it out (DashboardApp.tsx:936-937): the content area, then the tell and the dock beside it in the app root. */
    const shell = () => (
        <div className="app-root">
            <main data-capture-content=""><p>Warehouse stock</p></main>
            <RadioProvider><Probe /><RadioOverlay /><RadioWidget /></RadioProvider>
        </div>
    );
    const copy = () => prepareFrame(takeSnapshot({ view: 'warehouse', names: buildNameNet([], new Set()) }), { reveal: false, brush: [] }).textContent ?? '';
    const pinnedAndAsked = () => ({
        moves: [card('asked', { reason: REASON })],
        calls: [{ id: '2e2e2e2e-0000-4000-8000-000000000003', room: UNIT, netName: '2nd Recovery', senderName: 'Okafor', body: BODY, createdAt: '2026-10-03T21:12:55.000Z', expiresAt: '2030-01-01T00:00:00.000Z' }],
    });

    it('desktop: the open dock (the unit\'s net, its pinned call, the order and its reason), the latch bar and the TX tell', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        h.inbox = pinnedAndAsked();
        render(shell());
        await step();
        await turnOnWith(CMD, UNIT);
        await step(2_000);
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        const live = document.body.textContent ?? '';
        for (const words of [BODY, REASON, '2nd Recovery', DOCK_WORDS.micOpenOn('Command')]) expect(live, words).toContain(words);
        expect(screen.getByTestId('latch-bar')).toBeInTheDocument();
        expect(screen.getByTestId('radio-overlay')).toHaveTextContent('Command');
        const text = copy();
        for (const words of [BODY, REASON, '2nd Recovery', 'Rescue 1', 'Command', 'Okafor']) expect(text, words).not.toContain(words);
        expect(text).toContain('Warehouse stock');
    });

    it('the latch bar and the tell alone, with the dock shut', async () => {
        localStorage.setItem(PTT_PREFS_STORE, JSON.stringify({ key: 'KeyV', mode: 'latch' }));
        const view = render(shell());
        await step();
        await turnOnWith(CMD);
        fireEvent.keyDown(window, { code: 'KeyV' });
        fireEvent.keyUp(window, { code: 'KeyV' });
        await step();
        h.open = false;
        view.rerender(shell());
        await step();
        expect(screen.getByTestId('latch-bar')).toHaveTextContent(DOCK_WORDS.micOpenOn('Command'));
        expect(screen.queryByTestId('dock')).toBeNull();
        expect(copy()).not.toContain('Command');
    });

    it('narrow: the open sheet (a dialog beside the content area, and its body marked too) with the order and its reason', async () => {
        const before = window.matchMedia;
        window.matchMedia = media(true);
        try {
            h.inbox = pinnedAndAsked();
            render(shell());
            await step();
            await turnOnWith(UNIT);
            await step(2_000);
            const sheet = screen.getByTestId('dock-sheet');
            for (const words of [REASON, BODY, '2nd Recovery']) expect(sheet, words).toHaveTextContent(words);
            const text = copy();
            for (const words of [REASON, BODY, '2nd Recovery', 'Rescue 1']) expect(text, words).not.toContain(words);
        } finally {
            window.matchMedia = before;
        }
    });

    it('narrow: the one-line bar over the page with the sheet shut', async () => {
        const before = window.matchMedia;
        window.matchMedia = media(true);
        try {
            h.open = false;
            render(shell());
            await step();
            await turnOnWith(UNIT);
            expect(screen.getByTestId('dock-line')).toHaveTextContent('2nd Recovery');
            expect(copy()).not.toContain('2nd Recovery');
        } finally {
            window.matchMedia = before;
        }
    });

    // The document's root takes the line's room (--dock-line-h, styles/surfaces.css) by the selector that raises it, so <main> and the
    // board's sheet (portalled out of the shell) pad their foot by that room; the open sheet and a desktop dock ask for none.
    it('narrow: the line asks the page for room while it shows; the open sheet and a desktop dock do not', async () => {
        let raise = '';
        postcss.parse(readFileSync(path.join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8')).walkDecls('--dock-line-h', (d) => {
            const sel = (d.parent as { selector?: string }).selector ?? '';
            if (sel !== ':root') raise = sel;
        });
        expect(raise).toContain(':has(');
        const before = window.matchMedia;
        const rooted = () => <div data-shell-root="" data-testid="shell-root">{shell()}</div>;
        try {
            window.matchMedia = media(true);
            h.open = false;
            const view = render(rooted());
            await step();
            await turnOnWith(UNIT);
            expect(screen.getByTestId('dock-line')).toBeInTheDocument();
            expect(document.documentElement.matches(raise)).toBe(true);
            h.open = true;
            view.rerender(rooted());
            await step();
            expect(screen.queryByTestId('dock-line')).toBeNull();
            expect(document.documentElement.matches(raise)).toBe(false);
            cleanup();
            window.matchMedia = media(false);
            h.open = false;
            render(rooted());
            await step();
            await turnOnWith(UNIT);
            expect(screen.queryByTestId('dock-line')).toBeNull();
            expect(document.documentElement.matches(raise)).toBe(false);
        } finally {
            window.matchMedia = before;
        }
    });

    // The sheet's opener, the line, is not drawn while the sheet is, so the line drawn again takes focus back.
    it('narrow: the sheet closed by its X gives focus back to the line that opened it; a tap that never focused it moves none', async () => {
        const before = window.matchMedia;
        try {
            window.matchMedia = media(true);
            h.open = false;
            h.setOpen = vi.fn((v: boolean) => { h.open = v; });
            const view = render(shell());
            await step();
            await turnOnWith(UNIT);
            const lineOpen = () => within(screen.getByTestId('dock-line')).getByRole('button', { name: DOCK_WORDS.onHot('2nd Recovery') });
            const openAndClose = async (focusFirst: boolean) => {
                if (focusFirst) lineOpen().focus();
                await act(async () => { fireEvent.click(lineOpen()); });
                expect(h.setOpen).toHaveBeenLastCalledWith(true);
                view.rerender(shell());
                await step();
                const sheet = screen.getByRole('dialog', { name: DOCK_WORDS.title });
                await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Close' })); });
                expect(h.setOpen).toHaveBeenLastCalledWith(false);
                view.rerender(shell());
                await step();
                expect(screen.queryByRole('dialog', { name: DOCK_WORDS.title })).toBeNull();
            };
            await openAndClose(true);
            expect(lineOpen()).toHaveFocus();
            lineOpen().blur();
            await openAndClose(false);
            expect(document.activeElement).toBe(document.body);
        } finally {
            window.matchMedia = before;
        }
    });
});

// MEDIUM 3: the room is the line's own height. The line measures itself (a ResizeObserver) and writes its height plus its offset as --dock-line-h on the document's root (where the board's sheet,
// portalled out of the shell, reads it too); <main> pads its foot by that and the home indicator's inset, so the page's foot clears the line's top, `max(offset, inset) + height`, at every inset and
// as the line grows (a second net, an EAM band). The open sheet takes the room back.
describe('the phone\'s dock line asks for its real height', () => {
    const media = (narrow: boolean) => ((q: string) => ({
        matches: narrow && q.includes('max-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined,
        addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    const rooted = () => <div data-shell-root="" data-testid="shell-root"><RadioProvider><Probe /><RadioWidget /></RadioProvider></div>;
    const rem = (v: string) => { const m = /^(\d+(?:\.\d+)?)rem$/.exec(v); if (!m) throw new Error(`not rem: ${v}`); return Number(m[1]) * 16; };

    it('the room is the measured line plus its offset, so the foot clears the line at any inset; it follows the line and goes with it', async () => {
        const before = window.matchMedia;
        const BeforeRO = (window as unknown as { ResizeObserver?: unknown }).ResizeObserver;
        let height = 85;
        const watchers: Array<() => void> = [];
        (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
            cb: () => void;
            constructor(cb: () => void) { this.cb = cb; }
            observe() { watchers.push(this.cb); }
            disconnect() { watchers.splice(watchers.indexOf(this.cb), 1); }
            unobserve() { /* unused */ }
        };
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const px = this.hasAttribute('data-dock-line') ? height : 0;
            return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: px, width: 0, height: px, toJSON: () => ({}) } as DOMRect;
        });
        try {
            window.matchMedia = media(true);
            h.open = false;
            const view = render(rooted());
            await step();
            await turnOnWith(CMD);
            const line = screen.getByTestId('dock-line');
            const root = document.documentElement;
            // The offset the room adds is the line's own, read off its class; over the phone's bottom bar it is lifted by the
            // bar's height (--shell-bottom-nav, the home indicator included), which <main> adds to its foot in its place.
            const pin = [...line.classList].map((c) => /^bottom-\[max\(calc\(([\d.]+rem)\+var\(--shell-bottom-nav,0px\)\),var\(--shell-inset-bottom\)\)\]$/.exec(c)?.[1]).find(Boolean);
            expect(pin).toBe(DOCK_LINE_OFFSET);
            const room = () => {
                const m = /^calc\((\d+)px \+ ([\d.]+rem)\)$/.exec(root.style.getPropertyValue('--dock-line-h'));
                if (!m) throw new Error(`no measured room: ${root.style.getPropertyValue('--dock-line-h')}`);
                return Number(m[1]) + rem(m[2]);
            };
            const clears = () => {
                for (const inset of [0, 12, 20, 34]) {
                    for (const bar of [0, 64 + inset]) {
                        const lineTop = Math.max(rem(pin as string) + bar, inset) + height;
                        expect(room() + Math.max(inset, bar), `inset ${inset}, bar ${bar}px, line ${height}px`).toBeGreaterThanOrEqual(lineTop);
                    }
                }
            };
            clears();
            // A second net (the headphones line) and then an EAM band grow it; the room follows.
            for (const grown of [108, 196]) {
                height = grown;
                act(() => { for (const w of [...watchers]) w(); });
                expect(room()).toBe(grown + rem(DOCK_LINE_OFFSET));
                clears();
            }
            // The sheet opens: the line goes, and its room with it.
            h.open = true;
            view.rerender(rooted());
            await step();
            expect(screen.queryByTestId('dock-line')).toBeNull();
            expect(root.style.getPropertyValue('--dock-line-h')).toBe('');
            expect(watchers).toHaveLength(0);
        } finally {
            rect.mockRestore();
            window.matchMedia = before;
            (window as unknown as { ResizeObserver?: unknown }).ResizeObserver = BeforeRO;
        }
    });
});

describe('The member\'s own comms log, from the dock', () => {
    it('a member: Your comms log closes the dock and opens their lines', async () => {
        await mount();
        fireEvent.click(screen.getByTestId('dock-comms-log'));
        expect(screen.getByTestId('dock-comms-log')).toHaveTextContent(DOCK_WORDS.commsLog);
        expect(h.setOpen).toHaveBeenCalledWith(false);
        expect(h.nav).toHaveBeenCalledWith('comms-log');
    });

    it('a Client (the system Client role id) has no log and no way there', async () => {
        h.user = { id: 7, name: 'Ann', timezone: 'UTC', role: 'Member', roleId: 9 };
        await mount();
        expect(screen.getByTestId('dock-body')).toBeInTheDocument();
        expect(screen.queryByTestId('dock-comms-log')).toBeNull();
    });
});

// One tab of a browser holds voice. The server keeps one set of nets a member (radio:lease replaces it), so two tabs on different
// nets overwrote each other's lease every 30 s. Turning voice on says so on the browser's channel; a tab that had it goes off with
// one line, and ends no lease (its lease_end would wipe the other tab's rows).
describe('two tabs of one member', () => {
    type Listener = ((e: MessageEvent) => void) | null;
    class FakeChannel {
        static open: FakeChannel[] = [];
        static posted: unknown[] = [];
        onmessage: Listener = null;
        constructor(readonly name: string) { FakeChannel.open.push(this); }
        postMessage(data: unknown) { FakeChannel.posted.push({ name: this.name, data }); }
        close() { FakeChannel.open = FakeChannel.open.filter((c) => c !== this); }
    }
    /** Another tab of this browser sends `data` on the channel. */
    const fromAnotherTab = (data: unknown) => act(() => {
        for (const c of FakeChannel.open) c.onmessage?.({ data } as MessageEvent);
    });
    const before = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    beforeEach(() => {
        FakeChannel.open = [];
        FakeChannel.posted = [];
        (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeChannel;
    });
    afterEach(() => { (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = before; });

    it('turning voice on here tells the other tabs', async () => {
        await mount();
        expect(FakeChannel.posted).toEqual([]);
        await turnOnWith(CMD);
        expect(radio.isEnabled).toBe(true);
        expect(FakeChannel.posted).toEqual([{ name: 'myrsi.radio.voice-tab.v1', data: { kind: 'voice-on' } }]);
    });

    it('another tab turning voice on: this one goes off, says why, and ends no lease', async () => {
        await mount();
        await turnOnWith(CMD, LOG);
        await step(2_000);
        expect(h.rpc.mock.calls.some(([a]) => a === 'radio:lease')).toBe(true);
        h.rpc.mockClear();
        await fromAnotherTab({ kind: 'voice-on' });
        await step(2_000);
        expect(radio.isEnabled).toBe(false);
        expect(radio.nets).toEqual([]);
        expect(radio.notices.map((n) => n.text)).toContain(DOCK_WORDS.voiceElsewhere);
        expect(h.rpc.mock.calls.filter(([a]) => a === 'radio:lease_end' || a === 'radio:lease')).toEqual([]);
        // Nor on the way out of the tab.
        act(() => { window.dispatchEvent(new Event('pagehide')); });
        expect(navigator.sendBeacon).not.toHaveBeenCalled();
    });

    it('a message that is not ours, or voice already off, changes nothing', async () => {
        await mount();
        await fromAnotherTab({ kind: 'voice-on' });
        expect(radio.notices).toEqual([]);
        await turnOnWith(CMD);
        await fromAnotherTab({ kind: 'something-else' });
        await fromAnotherTab(null);
        expect(radio.isEnabled).toBe(true);
    });
});
