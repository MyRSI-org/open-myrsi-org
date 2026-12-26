// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
    DUCK_DB, DUCK_GAIN, PAN_POSITION, busGainFor, createNetChain, loweredRooms, setNetDuck, setNetPan, setParam, volumeGain,
} from '../lib/audio/netMix';
import {
    DOCK_NETS_MAX, DOCK_WORDS, EMPTY_STACK, addNet, capturePttKey, chordDigit, dropNetAt, effectivePttKey, isChordBlockedKey,
    isEmptyLeaseSet, isPrintableKey, isTypingTarget, joinForOrder, keyTargetFor, leaseSetKey, leaseSetOf, listenOfRoom,
    moveNet, orgDefaultPttKey, parsePttPrefs, parseSeenCalls, parseStoredStack, placeNet, pttKeyLabel, refusalText, removeNet,
    setHot, type DockStack, carrierAlternative, pttKeyShort, requestNetLost, leadMayCall, leadMayMove, leadMoveTargets,
} from '../lib/voiceDock';
import { COMMS_VOICE_LIMITS, DEFAULT_PTT_KEY, voiceLeaseSetOf } from '../lib/commsVoice';
import { DOCK_REQUESTS_MAX } from '../lib/db/commsHear';
import type { VoiceNets } from '../types';

// =============================================================================
// The dock's pure rules; the mix (lib/audio/netMix.ts) and the stack, push-to-talk and memory
// (lib/voiceDock.ts). contexts/RadioContext.tsx makes every decision through these; tests/radioDock.test.tsx
// drives the same decisions through the live context with a fake LiveKit.
// =============================================================================

const A = 'radio-command';
const B = 'radio-unit-12';
const C = 'radio-req-SR-K3F9QZ';
const D = 'op-radio-0f0f0f0f-0000-4000-8000-000000000001';
const E = 'radio-logistics';

const stackOf = (...rooms: string[]): DockStack => {
    let s = EMPTY_STACK;
    for (const r of rooms) {
        const out = addNet(s, { room: r, name: r.toUpperCase() }, 'monitor');
        if (!out.ok) throw new Error('full');
        s = out.stack;
    }
    return s;
};

describe('the mix: lowered 12 dB, never muted', () => {
    it('the duck is exactly −12 dB as a gain, and never 0', () => {
        expect(DUCK_DB).toBe(-12);
        expect(DUCK_GAIN).toBe(10 ** (-12 / 20));
        expect(DUCK_GAIN).toBeCloseTo(0.2512, 4);
        expect(DUCK_GAIN).toBeGreaterThan(0);
        expect(busGainFor(true)).toBe(DUCK_GAIN);
        expect(busGainFor(false)).toBe(1);
    });

    it('a net with someone talking lowers every net below it, and none above it', () => {
        const order = [A, B, C, D];
        expect([...loweredRooms(order, new Set())]).toEqual([]);
        expect([...loweredRooms(order, new Set([A]))]).toEqual([B, C, D]);
        expect([...loweredRooms(order, new Set([C]))]).toEqual([D]);
        expect([...loweredRooms(order, new Set([D]))]).toEqual([]);
        // Two talking: still only "below a talking net".
        expect([...loweredRooms(order, new Set([B, D]))]).toEqual([C, D]);
        // A talking room not in the order lowers nothing.
        expect([...loweredRooms(order, new Set([E]))]).toEqual([]);
    });

    it('placement is left · centre · right and the volume maps 0–100 to 0–3', () => {
        expect(PAN_POSITION).toEqual({ left: -1, centre: 0, right: 1 });
        expect(volumeGain(0)).toBe(0);
        expect(volumeGain(50)).toBe(1.5);
        expect(volumeGain(100)).toBe(3);
        expect(volumeGain(250)).toBe(3);
        expect(volumeGain(-5)).toBe(0);
        expect(volumeGain(Number.NaN)).toBe(1.5);
    });

    it('the chain wires bus → panner → out, ducks through the bus and places through the panner', () => {
        const made: { kind: string; to: unknown[] }[] = [];
        const param = () => ({ value: 1, targets: [] as number[], setTargetAtTime(v: number) { this.value = v; this.targets.push(v); }, cancelScheduledValues() { /* none */ } });
        const node = (kind: string, extra: Record<string, unknown>) => {
            const n = { kind, to: [] as unknown[], connect(o: unknown) { n.to.push(o); return o; }, disconnect() { /* none */ }, ...extra };
            made.push(n);
            return n;
        };
        const ctx = {
            currentTime: 2,
            createGain: () => node('gain', { gain: param() }),
            createStereoPanner: () => node('pan', { pan: param() }),
        } as unknown as BaseAudioContext;
        const out = { connect() { /* the master */ } } as unknown as AudioNode;
        const chain = createNetChain(ctx, out, 'left');
        expect(made.map((n) => n.kind)).toEqual(['gain', 'pan']);
        expect(made[0].to).toEqual([made[1]]);
        expect(made[1].to).toEqual([out]);
        expect(chain.input).toBe(chain.bus);
        expect(chain.panner?.pan.value).toBe(-1);
        setNetDuck(chain, true, ctx);
        expect((chain.bus.gain as unknown as { targets: number[] }).targets).toEqual([DUCK_GAIN]);
        setNetDuck(chain, false, ctx);
        expect(chain.bus.gain.value).toBe(1);
        setNetPan(chain, 'right', ctx);
        expect(chain.panner?.pan.value).toBe(1);
        // Without a context to schedule on, the value is set outright.
        const plain = param();
        setParam(plain as unknown as AudioParam, 0.5, null);
        expect(plain.value).toBe(0.5);
        expect(plain.targets).toEqual([]);
    });

    it('a browser without a stereo panner still gets a bus straight to the master', () => {
        const to: unknown[] = [];
        const ctx = { currentTime: 0, createGain: () => ({ gain: { value: 1 }, connect: (o: unknown) => { to.push(o); return o; }, disconnect() { /* none */ } }) } as unknown as BaseAudioContext;
        const out = {} as AudioNode;
        const chain = createNetChain(ctx, out, 'right');
        expect(chain.panner).toBeNull();
        expect(to).toEqual([out]);
        setNetPan(chain, 'left', ctx);
    });
});

describe('the stack: four nets, one hot', () => {
    it('the first net is the hot one; later nets are listened to; the fifth is refused', () => {
        const s = stackOf(A, B, C, D);
        expect(s.order).toEqual([A, B, C, D]);
        expect(s.talkRoom).toBe(A);
        expect([A, B, C, D].map((r) => listenOfRoom(s, r))).toEqual(['talk', 'monitor', 'monitor', 'monitor']);
        expect(DOCK_NETS_MAX).toBe(COMMS_VOICE_LIMITS.netsMax);
        expect(addNet(s, { room: E, name: 'Logistics' }, 'monitor')).toEqual({ ok: false, reason: 'full' });
        expect(addNet(s, { room: E, name: 'Logistics' }, 'talk')).toEqual({ ok: false, reason: 'full' });
    });

    it('talk on a held net makes it hot without moving it; a net is never held twice', () => {
        const s = stackOf(A, B, C);
        const hot = addNet(s, { room: C, name: 'C' }, 'talk');
        expect(hot.ok && hot.stack.talkRoom).toBe(C);
        expect(hot.ok && hot.stack.order).toEqual([A, B, C]);
        const again = addNet(s, { room: B, name: 'B' }, 'monitor');
        expect(again.ok && again.stack).toBe(s);
        expect(setHot(s, E)).toBe(s);
    });

    it('a new net joined to talk on becomes hot and the old hot net stays, listened to', () => {
        const s = stackOf(A, B);
        const out = addNet(s, { room: C, name: 'C' }, 'talk');
        expect(out.ok && out.stack.talkRoom).toBe(C);
        expect(out.ok && listenOfRoom(out.stack, A)).toBe('monitor');
    });

    it('leaving the hot net hands it to the highest net left; leaving the last empties the radio', () => {
        let s = stackOf(A, B, C);
        s = moveNet(s, C, -1); // [A, C, B]
        s = removeNet(s, A);
        expect(s.order).toEqual([C, B]);
        expect(s.talkRoom).toBe(C);
        s = removeNet(removeNet(s, C), B);
        expect(s).toEqual({ order: [], talkRoom: null, names: {}, pans: {} });
        expect(removeNet(s, A)).toBe(s);
    });

    it('the order by the buttons equals the order by a drag, for every start, net and place', () => {
        const base = stackOf(A, B, C, D);
        const perms = (xs: string[]): string[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x) => perms(xs.filter((y) => y !== x)).map((p) => [x, ...p])));
        let checked = 0;
        for (const order of perms([A, B, C, D])) {
            const start: DockStack = { ...base, order };
            for (const room of order) {
                for (let to = 0; to < order.length; to += 1) {
                    const dragged = dropNetAt(start, room, to);
                    let pressed = start;
                    const from = order.indexOf(room);
                    for (let i = 0; i < Math.abs(to - from); i += 1) pressed = moveNet(pressed, room, to < from ? -1 : 1);
                    expect(dragged.order).toEqual(pressed.order);
                    expect(dragged.talkRoom).toBe(start.talkRoom);
                    checked += 1;
                }
            }
        }
        expect(checked).toBe(24 * 4 * 4);
        // The ends hold: ▲ on the first and ▼ on the last change nothing.
        expect(moveNet(base, A, -1)).toBe(base);
        expect(moveNet(base, D, 1)).toBe(base);
        expect(dropNetAt(base, E, 0)).toBe(base);
    });

    it('placement is per net and only for a held net', () => {
        const s = stackOf(A, B);
        const placed = placeNet(s, B, 'left');
        expect(placed.pans[B]).toBe('left');
        expect(placeNet(placed, B, 'left')).toBe(placed);
        expect(placeNet(s, E, 'left')).toBe(s);
        expect(placeNet(s, B, 'up' as never)).toBe(s);
    });

    it('an order joins as the hot net; a full radio leaves the old hot net and says which', () => {
        const three = stackOf(A, B, C);
        const fit = joinForOrder(three, { room: E, name: 'Rescue 1' });
        expect(fit.left).toBeNull();
        expect(fit.stack.talkRoom).toBe(E);
        expect(fit.stack.order).toEqual([A, B, C, E]);
        const full = stackOf(A, B, C, D);
        const out = joinForOrder(full, { room: E, name: 'Rescue 1' });
        expect(out.left).toBe(A);
        expect(out.stack.order).toEqual([B, C, D, E]);
        expect(out.stack.talkRoom).toBe(E);
        // Already held: just made hot.
        const held = joinForOrder(full, { room: C, name: 'C' });
        expect(held.left).toBeNull();
        expect(held.stack.talkRoom).toBe(C);
        expect(held.stack.order).toEqual(full.order);
    });

    it('the key reaches the hot net; PTT + n the nth net', () => {
        const s = moveNet(stackOf(A, B, C), C, -1); // [A, C, B], A hot
        expect(keyTargetFor(s, null)).toBe(A);
        expect(keyTargetFor(s, 1)).toBe(A);
        expect(keyTargetFor(s, 2)).toBe(C);
        expect(keyTargetFor(s, 3)).toBe(B);
        expect(keyTargetFor(s, 4)).toBeNull();
        expect(keyTargetFor(s, 0)).toBeNull();
        expect(keyTargetFor(EMPTY_STACK, null)).toBeNull();
    });

    it('the lease set: the hot net talks, the rest listen, joined rooms only — the shape radio:lease takes', () => {
        const s = stackOf(A, B, C, D);
        const all = leaseSetOf(s, new Set([A, B, C, D]));
        expect(all).toEqual({ talk: A, monitors: [B, C, D] });
        expect(voiceLeaseSetOf(all)).toEqual(all);
        expect(leaseSetOf(s, new Set([B, D]))).toEqual({ talk: null, monitors: [B, D] });
        expect(isEmptyLeaseSet(leaseSetOf(s, new Set()))).toBe(true);
        expect(leaseSetKey({ talk: A, monitors: [C, B] })).toBe(leaseSetKey({ talk: A, monitors: [B, C] }));
        expect(leaseSetKey({ talk: A, monitors: [B] })).not.toBe(leaseSetKey({ talk: B, monitors: [A] }));
    });
});

describe('push-to-talk', () => {
    it('the key in force: this browser, else the org, else Right Ctrl', () => {
        expect(effectivePttKey({ key: 'KeyV', mode: 'hold' }, 'F13')).toBe('KeyV');
        expect(effectivePttKey({ key: null, mode: 'hold' }, 'F13')).toBe('F13');
        expect(effectivePttKey({ key: null, mode: 'hold' }, undefined)).toBe(DEFAULT_PTT_KEY);
        expect(effectivePttKey({ key: 'not a key!', mode: 'hold' }, 'bad key')).toBe(DEFAULT_PTT_KEY);
        expect(orgDefaultPttKey('F13')).toBe('F13');
        expect(orgDefaultPttKey(42)).toBe(DEFAULT_PTT_KEY);
    });

    it('PTT + a number is off for Ctrl, Alt and Meta (browsers keep those with a number), on for any other key', () => {
        for (const k of ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight']) {
            expect(isChordBlockedKey(k), k).toBe(true);
        }
        for (const k of ['ShiftLeft', 'KeyV', 'F13', 'Backquote', 'CapsLock']) expect(isChordBlockedKey(k), k).toBe(false);
    });

    it('the chord keys are 1–4 on the row or the pad', () => {
        expect(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Numpad1', 'Numpad4'].map(chordDigit)).toEqual([1, 2, 3, 4, 1, 4]);
        expect(['Digit0', 'Digit5', 'Digit9', 'KeyA', 'NumpadEnter', ''].map(chordDigit)).toEqual([null, null, null, null, null, null]);
    });

    it('a key in words', () => {
        expect(pttKeyLabel('ControlRight')).toBe('Right Ctrl');
        expect(pttKeyLabel('AltLeft')).toBe('Left Alt');
        expect(pttKeyLabel('ShiftRight')).toBe('Right Shift');
        expect(pttKeyLabel('MetaLeft')).toBe('Left Meta');
        expect(pttKeyLabel('KeyV')).toBe('V');
        expect(pttKeyLabel('Digit7')).toBe('7');
        expect(pttKeyLabel('Numpad0')).toBe('Numpad 0');
        expect(pttKeyLabel('F13')).toBe('F13');
        expect(pttKeyLabel('CapsLock')).toBe('Caps Lock');
    });

    it('capturing a key: Escape puts it back, 1–4 and Tab / Enter are refused in words', () => {
        expect(capturePttKey('Escape')).toEqual({ cancel: true });
        expect(capturePttKey('Digit2')).toEqual({ ok: false, reason: DOCK_WORDS.captureDigitRefused });
        expect(capturePttKey('Tab')).toEqual({ ok: false, reason: DOCK_WORDS.captureRefused });
        expect(capturePttKey('Enter')).toEqual({ ok: false, reason: DOCK_WORDS.captureRefused });
        expect(capturePttKey('')).toEqual({ ok: false, reason: DOCK_WORDS.captureRefused });
        expect(capturePttKey('KeyV')).toEqual({ ok: true, key: 'KeyV' });
        expect(capturePttKey('Digit7')).toEqual({ ok: true, key: 'Digit7' });
    });

    it('a printable key held in a text field is typing', () => {
        const input = document.createElement('input');
        const box = document.createElement('input');
        box.type = 'checkbox';
        const area = document.createElement('textarea');
        const div = document.createElement('div');
        expect([input, area].map(isTypingTarget)).toEqual([true, true]);
        expect([box, div, null].map(isTypingTarget)).toEqual([false, false, false]);
        expect(['KeyV', 'Space', 'Digit1', 'Slash'].every(isPrintableKey)).toBe(true);
        expect(['ControlRight', 'F13', 'CapsLock'].some(isPrintableKey)).toBe(false);
    });
});

describe('what a browser remembers is read through allowlist rebuilds', () => {
    it('a stack: canonical rooms, ≤4, each once, the hot net held; anything else is nothing', () => {
        const ok = parseStoredStack({ order: [A, D], talkRoom: D, names: { [A]: '  Command  ', [D]: 'Op' }, pans: { [A]: 'left', [D]: 'sideways' } });
        expect(ok).toEqual({ order: [A, D], talkRoom: D, names: { [A]: 'Command', [D]: 'Op' }, pans: { [A]: 'left', [D]: 'centre' } });
        expect(parseStoredStack({ order: [A, B], talkRoom: 'radio-nope' })?.talkRoom).toBe(A);
        expect(parseStoredStack({ order: [A, A] })).toBeNull();
        expect(parseStoredStack({ order: [A, B, C, D, E] })).toBeNull();
        expect(parseStoredStack({ order: ['radio-unit-07'] })).toBeNull();
        expect(parseStoredStack({ order: ['javascript:alert(1)'] })).toBeNull();
        expect(parseStoredStack('[]')).toBeNull();
        expect(parseStoredStack(null)).toBeNull();
    });

    it('push-to-talk prefs and the calls said "Got it" to', () => {
        expect(parsePttPrefs({ key: 'KeyV', mode: 'latch' })).toEqual({ key: 'KeyV', mode: 'latch' });
        expect(parsePttPrefs({ key: '<b>', mode: 'shout' })).toEqual({ key: null, mode: 'hold' });
        expect(parsePttPrefs('x')).toEqual({ key: null, mode: 'hold' });
        const id = '0f0f0f0f-0000-4000-8000-000000000001';
        expect(parseSeenCalls([id, 7, 'nope'])).toEqual([id]);
        expect(parseSeenCalls({})).toEqual([]);
    });
});

describe('a refusal in its own words', () => {
    it('drops the support reference the RPC client appends, and falls back when there are no words', () => {
        expect(refusalText(new Error("You can't join that net. (ref: 1a2b3c)"), 'fallback')).toBe("You can't join that net.");
        expect(refusalText(new Error('Plain words'), 'fallback')).toBe('Plain words');
        expect(refusalText(new Error(' (ref: 1a2b)'), 'fallback')).toBe('fallback');
        expect(refusalText('not an error', 'fallback')).toBe('fallback');
    });
});

describe('the words', () => {
    it('say the plan\'s sentences', () => {
        expect(DOCK_WORDS.netsYouCanJoin(1)).toBe('1 net you can join');
        expect(DOCK_WORDS.netsYouCanJoin(4)).toBe('4 nets you can join');
        expect(DOCK_WORDS.onHot('Command')).toBe('Command · LiveKit');
        expect(DOCK_WORDS.more(['Rescue 1', '2nd Recovery'])).toBe('+2 more: Rescue 1, 2nd Recovery');
        expect(DOCK_WORDS.holdToTalk('Right Ctrl')).toBe('Hold Right Ctrl to talk');
        // Pass 1D's header ("3 OF 4 USED") and its add row's room left, without "on this plan".
        expect(DOCK_WORDS.netsCount(3)).toBe('3 of 4 used');
        expect(DOCK_WORDS.netsLeft(1)).toBe('1 left');
        expect(DOCK_WORDS.full).toBe('Your radio holds 4 nets. Stop listening to one to add another.');
        expect(DOCK_WORDS.otherCarrier('Discord')).toBe('Discord carries this net, so it can\'t be mixed in here.');
        expect(DOCK_WORDS.answerHint('V', 'Command')).toBe('Hold V and press a net\'s number to answer it without leaving Command.');
        expect(DOCK_WORDS.answerHintModifier('Right Ctrl')).toBe('Use Hold to answer. Right Ctrl with a number switches browser tabs.');
        expect(DOCK_WORDS.browserOnly('Right Ctrl')).toBe('This browser only. Your org\'s default is Right Ctrl.');
        expect(DOCK_WORDS.moved('Okafor', 'Rescue 1')).toBe('Okafor moved you to Rescue 1.');
        expect(DOCK_WORDS.movedOn('Rescue 1', 'Command')).toBe('On Rescue 1. Command is still in your nets.');
        expect(DOCK_WORDS.movedLeft('Rescue 1', 'Command')).toBe('On Rescue 1. Command was left: your radio holds 4 nets.');
        expect(DOCK_WORDS.asked('Okafor', 'Rescue 1')).toBe('Okafor asks you to join Rescue 1.');
        expect(DOCK_WORDS.invited('Okafor', 'Rescue 1')).toBe('Okafor invited you to Rescue 1.');
        expect(DOCK_WORDS.call('Okafor', '21:12')).toBe('All stations · Okafor · 21:12');
        expect(DOCK_WORDS.livekitRefused).toBe('LiveKit refused the connection. Your org\'s LiveKit account may be at its limit; an admin can check it.');
        // Pass 1L: "Hangar Bay is in Discord and still open."
        expect(DOCK_WORDS.alternative('Hangar Bay', 'Discord')).toBe('Hangar Bay is in Discord and still open.');
    });
});

describe('review: the drawn key, the alternative, and a request net that is no longer the member\'s', () => {
    it('a mono label writes a side key the way the drawings do; every other key as it is said', () => {
        expect(pttKeyShort('ControlRight')).toBe('R-Ctrl');
        expect(pttKeyShort('AltLeft')).toBe('L-Alt');
        expect(pttKeyShort('MetaRight')).toBe('R-Meta');
        expect(pttKeyShort('KeyV')).toBe('V');
        expect(pttKeyShort('F13')).toBe(pttKeyLabel('F13'));
    });

    const voiceNet = (over: Record<string, unknown>) => ({
        key: null, carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null,
        port: null, url: null, discordChannelId: null, scope: 'standing', ...over,
    }) as unknown as VoiceNets['nets'][number];

    it('the alternative is the first net another carrier holds with a safe link — never LiveKit, never an unsafe href', () => {
        const nets = (list: VoiceNets['nets']): VoiceNets => ({ nets: list, startRoom: null, leadsUnitIds: [] });
        expect(carrierAlternative(null)).toBeNull();
        expect(carrierAlternative(nets([voiceNet({ room: A, name: 'Command' })]))).toBeNull();
        expect(carrierAlternative(nets([
            voiceNet({ room: A, name: 'Command' }),
            voiceNet({ room: null, name: 'Old TS', carrier: 'teamspeak', url: 'javascript:alert(1)' }),
            voiceNet({ room: null, name: 'No link', carrier: 'mumble', url: null }),
            voiceNet({ room: null, name: 'Hangar Bay', carrier: 'discord_voice', url: 'https://discord.com/channels/1/2' }),
        ]))).toEqual({ name: 'Hangar Bay', carrier: 'Discord', href: 'https://discord.com/channels/1/2' });
    });

    it('a request net is lost when a whole voice_nets list leaves it out — unless the member is a comms manager, or the list may be cut', () => {
        const req = (id: string) => voiceNet({ room: `radio-req-${id}`, name: `Request ${id}`, scope: 'request', requestId: id });
        const list = (...n: VoiceNets['nets']): VoiceNets => ({ nets: n, startRoom: null, leadsUnitIds: [] });
        expect(requestNetLost(list(req('SR-A'), req('SR-B')), 'radio-req-SR-A', false)).toBe(false);
        expect(requestNetLost(list(req('SR-B')), 'radio-req-SR-A', false)).toBe(true);
        expect(requestNetLost(list(req('SR-B')), 'radio-req-SR-A', true)).toBe(false);
        const cut = Array.from({ length: COMMS_VOICE_LIMITS.dockRequestsMax }, (_, i) => req(`SR-BULK${i}`));
        expect(requestNetLost(list(...cut), 'radio-req-SR-A', false)).toBe(false);
        expect(requestNetLost(list(...cut.slice(1)), 'radio-req-SR-A', false)).toBe(true);
        expect(COMMS_VOICE_LIMITS.dockRequestsMax).toBe(DOCK_REQUESTS_MAX);
    });
});

describe("A wing lead's own tools in the dock", () => {
    const vn = (over: Record<string, unknown>) => ({
        key: null, carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null,
        port: null, url: null, discordChannelId: null, scope: 'standing', ...over,
    }) as unknown as VoiceNets['nets'][number];
    const COMMAND = vn({ room: 'radio-command', name: 'Command' });
    const UNIT_12 = vn({ room: 'radio-unit-12', name: '2nd Recovery', scope: 'unit', unitId: 12 });
    const DISCORD = vn({ room: null, name: 'Hangar Bay', carrier: 'discord_voice' });
    const nets = (leadsUnitIds: number[], ...list: VoiceNets['nets']): VoiceNets => ({ nets: list, startRoom: null, leadsUnitIds });

    it('"Move to…": a member of a unit the viewer leads — never another unit\'s, never one without a unit, never the viewer', () => {
        const led = nets([12], COMMAND, UNIT_12);
        expect(leadMayMove({ id: 9, unit: { id: 12 } }, led, 7)).toBe(true);
        expect(leadMayMove({ id: 4, unit: { id: 13 } }, led, 7)).toBe(false);
        expect(leadMayMove({ id: 5, unit: null }, led, 7)).toBe(false);
        expect(leadMayMove({ id: 5 }, led, 7)).toBe(false);
        expect(leadMayMove({ id: 7, unit: { id: 12 } }, led, 7)).toBe(false);
        expect(leadMayMove(null, led, 7)).toBe(false);
        expect(leadMayMove({ id: 9, unit: { id: 12 } }, nets([], COMMAND, UNIT_12), 7)).toBe(false);
        expect(leadMayMove({ id: 9, unit: { id: 12 } }, null, 7)).toBe(false);
    });

    it('"All stations…": only on the lead\'s own unit\'s net, and only one they can hear (on voice_nets)', () => {
        expect(leadMayCall('radio-unit-12', nets([12], COMMAND, UNIT_12))).toBe(true);
        // A unit they lead but do not sit in is not on their hear list: the floor would refuse it, so it is never offered.
        expect(leadMayCall('radio-unit-12', nets([12], COMMAND))).toBe(false);
        expect(leadMayCall('radio-unit-12', nets([13], COMMAND, UNIT_12))).toBe(false);
        expect(leadMayCall('radio-command', nets([12], COMMAND, UNIT_12))).toBe(false);
        expect(leadMayCall('radio-unit-12', null)).toBe(false);
        expect(leadMayCall('radio-unit-012', nets([12], COMMAND, UNIT_12))).toBe(false);
    });

    it('where to: the LiveKit nets the lead can hear, never the one the member is on, never a net another product carries', () => {
        expect(leadMoveTargets(nets([12], COMMAND, UNIT_12, DISCORD), 'radio-unit-12')).toEqual([{ room: 'radio-command', name: 'Command' }]);
        expect(leadMoveTargets(nets([12], COMMAND, UNIT_12), 'radio-rescue-1')).toEqual([
            { room: 'radio-command', name: 'Command' }, { room: 'radio-unit-12', name: '2nd Recovery' },
        ]);
        expect(leadMoveTargets(null, 'radio-command')).toEqual([]);
    });

    it('a unit\'s net only for members who sit in it: the floor refuses anyone else theirs (sweep-comms verify LOW 2)', () => {
        const unit20Member = { unit: { id: 20 } };
        const unit12Member = { unit: { id: 12 } };
        expect(leadMoveTargets(nets([12, 20], COMMAND, UNIT_12), 'radio-command', [unit20Member])).toEqual([]);
        expect(leadMoveTargets(nets([12, 20], COMMAND, UNIT_12), 'radio-command', [unit12Member])).toEqual([{ room: 'radio-unit-12', name: '2nd Recovery' }]);
        // Everyone on a net: offered only if every one of them sits in that unit.
        expect(leadMoveTargets(nets([12, 20], COMMAND, UNIT_12), 'radio-command', [unit12Member, unit20Member])).toEqual([]);
        expect(leadMoveTargets(nets([12, 20], COMMAND, UNIT_12), 'radio-unit-12', [unit20Member])).toEqual([{ room: 'radio-command', name: 'Command' }]);
    });

    it('their words', () => {
        expect(DOCK_WORDS.moveTo('Chen')).toBe('Move Chen to…');
        expect(DOCK_WORDS.allStations).toBe('All stations…');
    });
});
