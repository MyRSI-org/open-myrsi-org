/**
 * One audio chain per net, lowered by priority and placed in the stereo field.
 *
 * Every incoming voice track on a net runs into that net's chain:
 *
 *     track element → MediaElementSource ─┐
 *     track element → MediaElementSource ─┼→ bus (GainNode: 1, or −12 dB) → panner (StereoPanner) → master → speakers
 *     …                                    ┘
 *
 * The master gain is the dock's volume (0–100 → 0–3, the old dock's 300 % boost); a net's bus is its duck; its
 * panner is where it sits (left · centre · right). The order of the nets is their priority: while anyone is
 * talking on a net, every net BELOW it is lowered by 12 dB — never muted, so the call the listening existed
 * for is heard behind, not lost. Nothing here mutes, and no figure here is ever 0.
 *
 * The math is pure and the node wiring takes the AudioContext it is given, so both run under a fake context in
 * tests (tests/radioDock.test.tsx) exactly as they run in a browser.
 */
import type { VoicePan } from '../commsVoice.js';

/** A net with someone talking above it is lowered by 12 dB. */
export const DUCK_DB = -12;

/** −12 dB as a linear gain: 10^(−12 ÷ 20) ≈ 0.2512. Never 0 — a mute is explicitly not built. */
export const DUCK_GAIN = 10 ** (DUCK_DB / 20);

/** How fast a duck lands and lifts: setTargetAtTime's time constant, in seconds (quick, and no click). */
export const DUCK_TIME_CONSTANT_S = 0.05;

/** Where each placement sits in the stereo field: hard left, the middle, hard right. */
export const PAN_POSITION: Readonly<Record<VoicePan, number>> = { left: -1, centre: 0, right: 1 };

/** The dock's volume control's range, and the gain its top end gives. */
export const VOLUME_MAX = 100;
export const VOLUME_TOP_GAIN = 3;

/**
 * The nets that are lowered: every net with a net ABOVE it (earlier in `order`) on which someone is talking.
 * `speaking` holds the nets with an active REMOTE speaker; the member's own voice lowers nothing.
 */
export function loweredRooms(order: readonly string[], speaking: ReadonlySet<string>): Set<string> {
    const out = new Set<string>();
    let above = false;
    for (const room of order) {
        if (above) out.add(room);
        if (speaking.has(room)) above = true;
    }
    return out;
}

/** A net's bus gain: 1, or the duck. Never 0. */
export const busGainFor = (lowered: boolean): number => (lowered ? DUCK_GAIN : 1);

/** The master gain for the dock's volume (0–100, clamped; anything else is the middle). */
export function volumeGain(volume: number): number {
    const v = Number.isFinite(volume) ? Math.min(Math.max(volume, 0), VOLUME_MAX) : VOLUME_MAX / 2;
    return (v / VOLUME_MAX) * VOLUME_TOP_GAIN;
}

/**
 * Set an AudioParam toward `value`: a short glide where the param can glide (no click when a net ducks), and
 * the plain value otherwise. The scheduled target is the value — read back by the tests through the param.
 */
export function setParam(param: AudioParam, value: number, ctx: Pick<BaseAudioContext, 'currentTime'> | null): void {
    if (ctx && typeof param.setTargetAtTime === 'function') {
        const t = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
        if (typeof param.cancelScheduledValues === 'function') param.cancelScheduledValues(t);
        param.setTargetAtTime(value, t, DUCK_TIME_CONSTANT_S);
        return;
    }
    param.value = value;
}

/** One net's chain. `input` is where its tracks connect; `panner` is null where the browser has none. */
export interface NetChain {
    input: AudioNode;
    bus: GainNode;
    panner: StereoPannerNode | null;
}

/** Build a net's chain into `out` (the master gain), placed at `pan`, at full level. */
export function createNetChain(ctx: BaseAudioContext, out: AudioNode, pan: VoicePan): NetChain {
    const bus = ctx.createGain();
    bus.gain.value = 1;
    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === 'function') {
        panner = ctx.createStereoPanner();
        panner.pan.value = PAN_POSITION[pan];
        bus.connect(panner);
        panner.connect(out);
    } else {
        bus.connect(out);
    }
    return { input: bus, bus, panner };
}

/** Lower or lift a net. */
export function setNetDuck(chain: NetChain, lowered: boolean, ctx: Pick<BaseAudioContext, 'currentTime'> | null): void {
    setParam(chain.bus.gain, busGainFor(lowered), ctx);
}

/** Place a net left, centre or right. */
export function setNetPan(chain: NetChain, pan: VoicePan, ctx: Pick<BaseAudioContext, 'currentTime'> | null): void {
    if (chain.panner) setParam(chain.panner.pan, PAN_POSITION[pan], ctx);
}

/** Take a net's chain apart (its tracks' sources are disconnected by their owner first). */
export function disposeNetChain(chain: NetChain): void {
    try { chain.bus.disconnect(); } catch { /* already apart */ }
    try { chain.panner?.disconnect(); } catch { /* already apart */ }
}
