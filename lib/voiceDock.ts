/**
 * The dock's own rules, as pure functions. contexts/RadioContext.tsx holds the live rooms and calls these
 * for every decision a test should be able to make without a browser.
 *
 *   - THE STACK: up to four nets, in priority order (drag, with ▲▼ as its click twin, and both are the
 *     same move), one of them the hot net. A radio with any net has a hot net: the first net joined is
 *     the one push-to-talk reaches, and when the hot net is left the highest net left is the new one —
 *     the dock states it, so the key always says where it goes.
 *   - THE LEASE SET the dock reports (radio:lease): the hot net as `talk`, the others as `monitors`, joined
 *     rooms only.
 *   - PUSH-TO-TALK: the member's key in this browser or the org's default, hold or latch, and PTT + a
 *     number to answer a listened net without changing the hot net — off when the key is Ctrl, Alt or
 *     Meta, because browsers keep those with a number for switching tabs.
 *   - WHAT THE DOCK SAYS, in one table (DOCK_WORDS), so the dock, its tests and the drawing check read the
 *     same sentences.
 *   - WHAT A BROWSER REMEMBERS (localStorage, read through allowlist rebuilds: anything else is nothing).
 *
 * Plain module, pure imports only.
 */
import type { VoiceLeaseSet } from './commsVoice.js';
import {
    COMMS_VOICE_LIMITS, DEFAULT_PTT_KEY, isCanonicalRoom, isPttKey, isVoicePan, netNameSnapshot,
    type DockNetTarget, type VoicePan,
} from './commsVoice.js';
import type { VoiceListen, VoiceNets } from '../types.js';
import { CARRIER_WORDS, parseRoomRef } from './commsNets.js';
import { safeExternalHref } from './linkUrl.js';

// ── The stack ───────────────────────────────────────────────────────────────────────────────────

/** The dock's nets: their priority order, the hot net, and what the dock calls and places each one. */
export interface DockStack {
    /** Rooms in priority order: a net lowers every net below it while someone talks on it. */
    order: string[];
    /** The net push-to-talk reaches; null only when the radio holds no net. */
    talkRoom: string | null;
    names: Readonly<Record<string, string>>;
    pans: Readonly<Record<string, VoicePan>>;
}

export const EMPTY_STACK: DockStack = Object.freeze({ order: [], talkRoom: null, names: {}, pans: {} }) as DockStack;

/** How many nets the radio holds (said as MyRSI's own limit). */
export const DOCK_NETS_MAX = COMMS_VOICE_LIMITS.netsMax;

export const isFull = (stack: DockStack): boolean => stack.order.length >= DOCK_NETS_MAX;
export const holds = (stack: DockStack, room: string): boolean => stack.order.includes(room);

/** Talking on the hot net; listening on the rest. */
export const listenOfRoom = (stack: DockStack, room: string): VoiceListen => (stack.talkRoom === room ? 'talk' : 'monitor');

export type AddNetResult = { ok: true; stack: DockStack } | { ok: false; reason: 'full' };

/**
 * Add a net to the radio. `talk` makes it the hot net (the old hot net stays, listened to); `monitor` adds it
 * below the others, listened to — unless the radio holds nothing yet, when it becomes the hot net (a radio with
 * a net always has one to talk on). A net already held is not added twice: `talk` makes it hot. Refused when
 * the radio is full.
 */
export function addNet(stack: DockStack, net: DockNetTarget, as: VoiceListen): AddNetResult {
    if (holds(stack, net.room)) {
        return { ok: true, stack: as === 'talk' ? setHot(stack, net.room) : stack };
    }
    if (isFull(stack)) return { ok: false, reason: 'full' };
    const talkRoom = as === 'talk' || stack.talkRoom === null ? net.room : stack.talkRoom;
    return {
        ok: true,
        stack: {
            order: [...stack.order, net.room],
            talkRoom,
            names: { ...stack.names, [net.room]: netNameSnapshot(net.name) },
            pans: { ...stack.pans, [net.room]: stack.pans[net.room] ?? 'centre' },
        },
    };
}

/** Make a held net the hot one; the old hot net is listened to. Its place in the order does not move. */
export function setHot(stack: DockStack, room: string): DockStack {
    if (!holds(stack, room) || stack.talkRoom === room) return stack;
    return { ...stack, talkRoom: room };
}

/**
 * Leave a net. When it was the hot net, the highest net left becomes the hot one (the dock then says so), so a
 * radio with nets always has one to talk on.
 */
export function removeNet(stack: DockStack, room: string): DockStack {
    if (!holds(stack, room)) return stack;
    const order = stack.order.filter((r) => r !== room);
    const names = { ...stack.names };
    const pans = { ...stack.pans };
    delete names[room];
    delete pans[room];
    const talkRoom = stack.talkRoom === room ? (order[0] ?? null) : stack.talkRoom;
    return { order, talkRoom, names, pans };
}

/** Put a held net at `index` in the order — what a drag does. */
export function dropNetAt(stack: DockStack, room: string, index: number): DockStack {
    const from = stack.order.indexOf(room);
    if (from < 0 || !Number.isInteger(index)) return stack;
    const rest = stack.order.filter((r) => r !== room);
    const to = Math.min(Math.max(index, 0), rest.length);
    if (to === from) return stack;
    return { ...stack, order: [...rest.slice(0, to), room, ...rest.slice(to)] };
}

/** Raise (−1) or lower (+1) a net one place — the click twin of a drag, and the same move (dropNetAt). */
export function moveNet(stack: DockStack, room: string, delta: -1 | 1): DockStack {
    const from = stack.order.indexOf(room);
    if (from < 0) return stack;
    return dropNetAt(stack, room, from + delta);
}

/** Place a held net left, centre or right. */
export function placeNet(stack: DockStack, room: string, pan: VoicePan): DockStack {
    if (!holds(stack, room) || !isVoicePan(pan) || stack.pans[room] === pan) return stack;
    return { ...stack, pans: { ...stack.pans, [room]: pan } };
}

/**
 * The held nets called by the names `voice_nets` gives them now (a manager renamed one): the hot net is always stated
 * by its real name. The same stack when nothing changed.
 */
export function renameFrom(stack: DockStack, nets: VoiceNets): DockStack {
    let names: Record<string, string> | null = null;
    for (const n of nets.nets) {
        if (n.room === null || !holds(stack, n.room)) continue;
        const name = netNameSnapshot(n.name);
        if (stack.names[n.room] === name) continue;
        names ??= { ...stack.names };
        names[n.room] = name;
    }
    return names === null ? stack : { ...stack, names };
}

/** A held net's placement (centre when unset). */
export const panOf = (stack: DockStack, room: string): VoicePan => stack.pans[room] ?? 'centre';

/** A held net's name (the room when the dock was never told one). */
export const nameOf = (stack: DockStack, room: string): string => stack.names[room] ?? room;

/**
 * An order's net joins as the hot one ("their old net becomes a monitor rather than vanishing"). A full
 * radio leaves its old hot net to make room, and says which (`left`).
 */
export function joinForOrder(stack: DockStack, net: DockNetTarget): { stack: DockStack; left: string | null } {
    const added = addNet(stack, net, 'talk');
    if (added.ok) return { stack: added.stack, left: null };
    const old = stack.talkRoom ?? stack.order[stack.order.length - 1] ?? null;
    if (old === null) return { stack, left: null };
    const made = addNet(removeNet(stack, old), net, 'talk');
    return made.ok ? { stack: made.stack, left: old } : { stack, left: null };
}

/**
 * The net a key press reaches: the hot net, or — with PTT + n — the nth net in the order. Null when there is
 * none (no net, or no nth net).
 */
export function keyTargetFor(stack: DockStack, digit: number | null): string | null {
    if (digit === null) return stack.talkRoom;
    if (!Number.isInteger(digit) || digit < 1) return null;
    return stack.order[digit - 1] ?? null;
}

/**
 * What the dock reports (radio:lease): the hot net as `talk`, the other nets as `monitors` — only the rooms it is
 * actually in (`joined`), never one still joining or one that failed. An empty set ends the lease.
 */
export function leaseSetOf(stack: DockStack, joined: ReadonlySet<string>): VoiceLeaseSet {
    const talk = stack.talkRoom !== null && joined.has(stack.talkRoom) ? stack.talkRoom : null;
    const monitors = stack.order
        .filter((r) => r !== stack.talkRoom && joined.has(r))
        .slice(0, COMMS_VOICE_LIMITS.monitorsMax);
    return { talk, monitors };
}

/**
 * A held request's net the member can no longer hold: `voice_nets` (read whole — it lists fewer than its cap of the
 * member's open requests) no longer lists it, so they are not its client or responder any more, and the minter would
 * refuse it — and with it the whole lease set. A comms manager may be on ANY open request's net (the board;
 * voice_nets lists only their own), so theirs stays until the request closes.
 */
export function requestNetLost(nets: VoiceNets, room: string, commsManager: boolean): boolean {
    if (commsManager) return false;
    const requests = nets.nets.filter((n) => n.scope === 'request');
    if (requests.length >= COMMS_VOICE_LIMITS.dockRequestsMax) return false;
    return !requests.some((n) => n.room === room);
}

/** A lease set's identity: the same talk room and the same monitors, order aside. */
export const leaseSetKey = (set: VoiceLeaseSet): string => JSON.stringify([set.talk, [...set.monitors].sort()]);
export const isEmptyLeaseSet = (set: VoiceLeaseSet): boolean => set.talk === null && set.monitors.length === 0;

// ── A wing lead's own tools ─────────────────────────
// What the dock offers a unit's LEAD who does not hold comms:manage. Each decides only what is DRAWN — hidden, never
// greyed, for anyone else; comms:move / comms:call re-check every part on the server (the lead's door, the floor as the
// actor and as each target, never a Client).

/**
 * "Move to…" on a member's chip: a member of a unit the viewer leads (voice_nets' `leadsUnitIds`, read off
 * units.leader_id by the server), never the viewer themselves (another tab of theirs on a net is still them).
 */
export function leadMayMove(member: { id: number; unit?: { id?: number } | null } | null | undefined, nets: VoiceNets | null, viewerId: number | null): boolean {
    if (!member || nets === null || member.id === viewerId) return false;
    const unitId = member.unit?.id;
    return typeof unitId === 'number' && nets.leadsUnitIds.includes(unitId);
}

/**
 * "All stations…" on a net row: the lead's own unit's net (`radio-unit-<id>`, an id they lead), and only one they can
 * hear — one voice_nets lists. A led unit the lead does not sit in is refused by the floor, so it is never offered.
 */
export function leadMayCall(room: string, nets: VoiceNets | null): boolean {
    if (nets === null) return false;
    const ref = parseRoomRef(room);
    if (!ref || ref.kind !== 'unit' || !nets.leadsUnitIds.includes(ref.id)) return false;
    return nets.nets.some((n) => n.room === room);
}

/**
 * "Move everyone here (N) to…" on a net row: the people on that net `leadMayMove` lets this lead move. Only the
 * members of units they lead, never themselves; a name the roster does not carry is nobody they can order.
 */
export function leadMovableOn<M extends { id: number; unit?: { id?: number } | null }>(
    identities: readonly string[],
    memberOf: (identity: string) => M | undefined,
    nets: VoiceNets | null,
    viewerId: number | null,
): M[] {
    const out: M[] = [];
    for (const identity of identities) {
        const member = memberOf(identity);
        if (!member || !leadMayMove(member, nets, viewerId)) continue;
        out.push(member);
    }
    return out;
}

/**
 * Where a lead may move someone from the dock: the LiveKit nets they can hear (voice_nets), never the net they are on, and
 * never a request's net: voice_nets lists one because the lead is its party, and the floor judges each target as themselves,
 * so a member who is not that request's client or responder is refused it. For the same reason a unit's net is offered only
 * when every member being moved sits in that unit (the floor gives anyone but a manager their own unit's net alone).
 */
export function leadMoveTargets(nets: VoiceNets | null, fromRoom: string, who?: ReadonlyArray<{ unit?: { id?: number } | null }>): DockNetTarget[] {
    const out: DockNetTarget[] = [];
    for (const n of nets?.nets ?? []) {
        if (n.room === null || n.room === fromRoom || n.scope === 'request') continue;
        const ref = parseRoomRef(n.room);
        if (who && ref?.kind === 'unit' && !who.every((m) => m.unit?.id === ref.id)) continue;
        out.push({ room: n.room, name: n.name });
    }
    return out;
}

// ── Push-to-talk ───────────────────────────────────────────────────────────────

export type PttMode = 'hold' | 'latch';
export const PTT_MODES = ['hold', 'latch'] as const satisfies readonly PttMode[];
export const isPttMode = (v: unknown): v is PttMode => v === 'hold' || v === 'latch';

/** What this browser chose: a key (null = the org's default) and hold or latch. */
export interface PttPrefs {
    key: string | null;
    mode: PttMode;
}
export const DEFAULT_PTT_PREFS: PttPrefs = Object.freeze({ key: null, mode: 'hold' }) as PttPrefs;

/** The key in force: this browser's, else the org's default (radioConfig.pttKey), else Right Ctrl. */
export function effectivePttKey(prefs: PttPrefs, orgKey: unknown): string {
    if (prefs.key !== null && isPttKey(prefs.key)) return prefs.key;
    return orgDefaultPttKey(orgKey);
}

/** The org's default key, or the dock's own when the org set none (or something that is not a key). */
export const orgDefaultPttKey = (orgKey: unknown): string => (isPttKey(orgKey) ? orgKey : DEFAULT_PTT_KEY);

/** The keys browsers keep for themselves with a number (Ctrl/Alt/Meta + 1–8 switch tabs): PTT + n is off. */
const CHORD_BLOCKING_KEYS: ReadonlySet<string> = new Set([
    'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight',
]);
export const isChordBlockedKey = (code: string): boolean => CHORD_BLOCKING_KEYS.has(code);

/** The number a chord key answers: Digit1–Digit4 / Numpad1–Numpad4 → 1–4 (the radio holds four nets). */
export function chordDigit(code: string): number | null {
    const m = /^(?:Digit|Numpad)([1-9])$/.exec(code);
    if (!m) return null;
    const n = Number(m[1]);
    return n <= DOCK_NETS_MAX ? n : null;
}

const SIDE: Readonly<Record<string, string>> = { Left: 'Left', Right: 'Right' };
const NAMED: Readonly<Record<string, string>> = {
    Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Meta', OS: 'Meta',
};

export function pttKeyLabel(code: string): string {
    const mod = /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.exec(code);
    if (mod) return `${SIDE[mod[2]]} ${NAMED[mod[1]]}`;
    const key = /^Key([A-Z])$/.exec(code);
    if (key) return key[1];
    const digit = /^Digit([0-9])$/.exec(code);
    if (digit) return digit[1];
    const pad = /^Numpad(.+)$/.exec(code);
    if (pad) return `Numpad ${pad[1]}`;
    return code.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
}

/**
 * The key in a mono label, written the way the drawings write it: "ControlRight" → "R-Ctrl", "AltLeft" → "L-Alt"; any
 * other key as pttKeyLabel says it. Sentences keep the long form.
 */
export function pttKeyShort(code: string): string {
    const mod = /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.exec(code);
    if (mod) return `${mod[2][0]}-${NAMED[mod[1]]}`;
    return pttKeyLabel(code);
}

/** A key that types something: held in a text field it is typing, not talking. */
export const isPrintableKey = (code: string): boolean =>
    /^(Key[A-Z]|Digit\d|Numpad\d|NumpadDecimal|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash)$/.test(code);

/** True for a field a member types into (a press there is typing, so a printable PTT key is left alone). */
export function isTypingTarget(target: EventTarget | null): boolean {
    if (!target || typeof (target as Element).tagName !== 'string') return false;
    const el = target as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file', 'image'].includes(type);
    }
    return el.isContentEditable === true;
}

/** What capturing a key in settings decided: a key to keep, a refusal in words, or "put it back as it was". */
export type PttCapture = { ok: true; key: string } | { ok: false; reason: string } | { cancel: true };

/** Settings' "Press the key you want": Escape puts it back; 1–4 answer nets, so they are refused. */
export function capturePttKey(code: string): PttCapture {
    if (code === 'Escape') return { cancel: true };
    if (chordDigit(code) !== null) return { ok: false, reason: DOCK_WORDS.captureDigitRefused };
    if (code === 'Tab' || code === 'Enter' || !isPttKey(code)) return { ok: false, reason: DOCK_WORDS.captureRefused };
    return { ok: true, key: code };
}

// ── What a browser remembers ──────────────────────────────────────────────────

export const DOCK_STACK_STORE = 'myrsi.radio.stack.v1';
export const PTT_PREFS_STORE = 'myrsi.radio.ptt.v1';
export const CALLS_SEEN_STORE = 'myrsi.radio.calls-seen.v1';
export const DOCK_EXPANDED_STORE = 'myrsi.radio.expanded.v1';
export const DOCK_VOLUME_STORE = 'myrsi.radio.volume.v1';
/** The mic mute: this browser's, remembered; `true` or nothing. */
export const MIC_MUTE_STORE = 'myrsi.radio.mute.v1';
/**
 * One tab of a browser holds voice. A tab turning voice on says so here (`{ kind: VOICE_ON_MESSAGE }`), and a tab that had it turns
 * it off (DOCK_WORDS.voiceElsewhere): the server keeps one set of nets a member (radio:lease replaces it), so two tabs on different
 * nets would overwrite each other's every 30 s.
 */
export const VOICE_TAB_CHANNEL = 'myrsi.radio.voice-tab.v1';
export const VOICE_ON_MESSAGE = 'voice-on';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A remembered stack, rebuilt: canonical rooms (≤4, each once), names and placements; anything else is nothing. */
export function parseStoredStack(v: unknown): DockStack | null {
    if (!isObj(v) || !Array.isArray(v.order) || v.order.length > DOCK_NETS_MAX) return null;
    const order: string[] = [];
    for (const r of v.order) {
        if (!isCanonicalRoom(r) || order.includes(r)) return null;
        order.push(r);
    }
    const names: Record<string, string> = {};
    const pans: Record<string, VoicePan> = {};
    const rawNames = isObj(v.names) ? v.names : {};
    const rawPans = isObj(v.pans) ? v.pans : {};
    for (const r of order) {
        names[r] = typeof rawNames[r] === 'string' ? netNameSnapshot(rawNames[r]) : r;
        pans[r] = isVoicePan(rawPans[r]) ? rawPans[r] : 'centre';
    }
    const talkRoom = typeof v.talkRoom === 'string' && order.includes(v.talkRoom) ? v.talkRoom : (order[0] ?? null);
    return { order, talkRoom, names, pans };
}

/** This browser's push-to-talk choice, rebuilt (a key that is not one is the org's default). */
export function parsePttPrefs(v: unknown): PttPrefs {
    if (!isObj(v)) return DEFAULT_PTT_PREFS;
    return { key: isPttKey(v.key) ? v.key : null, mode: isPttMode(v.mode) ? v.mode : 'hold' };
}

/** The pinned calls this browser said "Got it" to (ids; at most 100 kept). */
export function parseSeenCalls(v: unknown): string[] {
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)).slice(-100);
}

/** Read a JSON value this browser kept; null when there is none, it is not JSON, or storage is closed. */
export function readStored(key: string): unknown {
    try {
        const raw = window.localStorage.getItem(key);
        return raw === null ? null : JSON.parse(raw);
    } catch {
        return null;
    }
}

/** Keep a JSON value in this browser; storage that refuses (private window, quota) costs nothing. */
export function writeStored(key: string, value: unknown): void {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Per-browser conveniences only: the dock works the same without them.
    }
}

/** A net another carrier holds, handed over beside LiveKit's refusal. */
export interface CarrierAlternative {
    name: string;
    /** The carrier, by name. */
    carrier: string;
    /** Its link, already through safeExternalHref. */
    href: string;
}

/**
 * Pass 1L: "a refusal that hands over the alternative, instead of a retry that will also fail" — the first net
 * (the org's order) another carrier holds with a link that is safe to open. LiveKit's limit does not reach it.
 */
export function carrierAlternative(nets: VoiceNets | null): CarrierAlternative | null {
    for (const n of nets?.nets ?? []) {
        if (n.room !== null || n.carrier === 'livekit') continue;
        const href = safeExternalHref(n.url);
        if (href) return { name: n.name, carrier: CARRIER_WORDS[n.carrier], href };
    }
    return null;
}

/** A refusal's own words, without the support reference the RPC client appends ("… (ref: 1a2b)"). */
export function refusalText(e: unknown, fallback: string): string {
    const raw = e instanceof Error ? e.message : '';
    const words = raw.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim();
    return words || fallback;
}

// ── The words ──────────────────────────────

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const DOCK_WORDS = {
    title: 'Radio',
    voiceOff: 'Voice off',
    netsYouCanJoin: (n: number) => plural(n, 'net you can join', 'nets you can join'),
    turnOn: 'Turn on',
    turnOff: 'Turn off',
    onHot: (hot: string) => `${hot} · LiveKit`,
    more: (names: readonly string[]) => `+${names.length} more: ${names.join(', ')}`,
    holdToTalk: (key: string) => `Hold ${key} to talk`,
    latchToTalk: (key: string) => `Press ${key} to open the mic, and again to close it`,
    tapToTalk: 'Hold to talk',
    talkingOn: (net: string) => `Talking on ${net}`,
    joining: (net: string) => `Joining ${net}…`,
    micOpenOn: (net: string) => `Mic open on ${net}`,
    closeMic: 'Close mic',
    openMic: 'Open mic',
    mute: 'Mute',
    unmute: 'Unmute',
    muted: 'Muted',
    yourNets: 'Your nets',
    netsCount: (n: number) => `${n} of ${DOCK_NETS_MAX} used`,
    /** The add row's room left. */
    netsLeft: (n: number) => `${n} left`,
    rowTalking: 'Talking',
    rowListening: 'Listening',
    rowJoining: 'Joining',
    key: (n: number) => `Key ${n}`,
    lowered: 'Lowered',
    loweredSr: 'Lowered while a net above is talking',
    talkHere: 'Talk here',
    listen: 'Listen',
    holdToAnswer: 'Hold to answer',
    stopListening: 'Stop listening',
    moveUp: 'Move up',
    moveDown: 'Move down',
    placement: (net: string) => `Where ${net} sits`,
    pans: { left: 'L', centre: 'C', right: 'R' } as Readonly<Record<VoicePan, string>>,
    panNames: { left: 'Left', centre: 'Centre', right: 'Right' } as Readonly<Record<VoicePan, string>>,
    quiet: 'Quiet',
    nobodyElse: 'Nobody else on it',
    listeningSr: 'listening',
    speakingSr: 'talking now',
    addNet: 'Add a net to listen to',
    full: `Your radio holds ${DOCK_NETS_MAX} nets. Stop listening to one to add another.`,
    otherCarrier: (carrier: string) => `${carrier} carries this net, so it can't be mixed in here.`,
    open: 'Open',
    answerHint: (key: string, hot: string) => `Hold ${key} and press a net's number to answer it without leaving ${hot}.`,
    answerHintModifier: (key: string) => `Use Hold to answer. ${key} with a number switches browser tabs.`,
    /** Latch mode: the key opens and closes the mic, so a number held with it answers nothing (PTT + n is a hold chord). */
    answerHintLatch: (hot: string) => `Use Hold to answer to talk on a net without leaving ${hot}.`,
    settings: 'Push-to-talk settings',
    /** The member's own lines on the comms log. */
    commsLog: 'Your comms log',
    pttKey: 'Push-to-talk key',
    change: 'Change',
    pressKey: 'Press the key you want',
    cancel: 'Cancel',
    useOrgDefault: 'Use the org\'s default',
    hold: 'Hold',
    latch: 'Latch',
    holdOrLatch: 'Hold or latch',
    browserOnly: (orgKey: string) => `This browser only. Your org's default is ${orgKey}.`,
    captureRefused: 'That key can\'t be used for push-to-talk. Pick another.',
    captureDigitRefused: 'Keys 1 to 4 answer your nets. Pick another key.',
    volume: 'Volume',
    device: 'Device push-to-talk',
    moved: (actor: string, net: string) => `${actor} moved you to ${net}.`,
    undo: 'Undo',
    /** An accepted ask onto a net that lives in Discord. */
    movedInDiscord: (net: string) => `On ${net} in Discord.`,
    joinInDiscord: (net: string) => `Join ${net} in Discord.`,
    movedOn: (net: string, old: string | null) => (old === null ? `On ${net}.` : `On ${net}. ${old} is still in your nets.`),
    movedLeft: (net: string, old: string) => `On ${net}. ${old} was left: your radio holds ${DOCK_NETS_MAX} nets.`,
    asked: (actor: string, net: string) => `${actor} asks you to join ${net}.`,
    join: (net: string) => `Join ${net}`,
    stayOn: (hot: string) => `Stay on ${hot}`,
    stayPut: 'Stay where you are',
    until: (hhmm: string) => `Until ${hhmm}`,
    invited: (actor: string, net: string) => `${actor} invited you to ${net}.`,
    turnOnAndJoin: 'Turn on and join',
    notNow: 'Not now',
    call: (sender: string, hhmm: string) => `All stations · ${sender} · ${hhmm}`,
    callOn: (net: string) => `On ${net}`,
    gotIt: 'Got it',
    livekitRefused: 'LiveKit refused the connection. Your org\'s LiveKit account may be at its limit; an admin can check it.',
    /** The voice code did not load because the build moved under the tab: no carrier is at fault. */
    newVersion: 'A new version is out. Reload the page to join voice.',
    /** The voice code did not load, and nothing says the build moved. */
    livekitUnavailable: 'LiveKit is unavailable right now. Try again, or reload the page.',
    alternative: (net: string, carrier: string) => `${net} is in ${carrier} and still open.`,
    micRefused: 'Your browser didn\'t allow the microphone, so you can listen but not talk. Allow it in the browser to talk.',
    netClosed: (net: string) => `${net} closed, so it left your radio.`,
    netNotYours: (net: string) => `${net} isn't one of your nets any more, so it left your radio.`,
    netElsewhere: (net: string) => `${net} is open in another tab or browser, so it left this one.`,
    voiceElsewhere: 'Voice is on in another tab, so it went off here.',
    netDropped: (net: string) => `${net} dropped. Join it again from your nets.`,
    leaseTrouble: 'Your radio couldn\'t tell dispatch which nets you\'re on. It keeps trying.',
    netsUnreadable: 'Your nets couldn\'t be read.',
    tryAgain: 'Try again',
    noNets: 'There are no nets for you to join yet.',
    noLiveKit: 'LiveKit isn\'t set up, so MyRSI can\'t carry voice. Your org\'s nets are listed with how to reach them.',
    liveKitGone: 'LiveKit is no longer set up. You can stay on these nets or leave them, but you can\'t join another.',
    pickANet: 'Pick a net to talk on.',
    close: 'Close the radio',
    expand: 'Show your nets',
    collapse: 'Hide your nets',
    dismiss: 'Dismiss',
    /** A wing lead's own tools: on a member of a unit they lead, and on that unit's net. */
    moveTo: (name: string) => `Move ${name} to…`,
    moveToMenu: (name: string) => `Move ${name} to`,
    moveNowhere: 'There is no other net you can hear.',
    moveEveryone: (n: number) => `Move everyone here (${n}) to…`,
    moveEveryoneMenu: (net: string) => `Move everyone on ${net} to`,
    /** A move painted on the person from the press until its answer (or the reading after it). */
    movingTo: (net: string) => `Moving to ${net}`,
    dismissAnswer: 'Dismiss the answer',
    allStations: 'All stations…',
} as const;
