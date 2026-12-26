/**
 *   - the vocabularies, EXACTLY 016's CHECK lists, and the limits those CHECKs use.
 *   - the clocks: a lease's life and its renewal, each directive's, the undo window, the pinned call's;
 *   - the LiveKit participant attribute that marks a listener.
 *   - a directive's outcome and the answers each outcome allows (016's state CHECKs).
 *   - the text rules: a move's reason and a call's body are the EAM composer's (lib/eam.ts), a net's
 *     name is a snapshot cut to 016's bound;
 *   - the rooms a lease, a move or a call may name (lib/commsNets.ts parseRoomRef, the one parser), the
 *     lease set the dock reports, and the push-to-talk key's shape;
 *   - the landing guards the dock and the board read the server's answers through: allowlist rebuilds,
 *     so anything that is not exactly the contract is refused (null), never read as empty.
 *
 * What is ENFORCED stays where it was: the minter's floor (lib/radio.ts) decides who may join a room;
 * stored hear / speak lists advise. MyRSI meters no voice.
 *
 * Plain module (pure imports only), so both tsconfigs compile it.
 */
import type {
    BoardNet, CommsAnswerMoveResult, CommsBoardRead, CommsBoardScope, DiscordBoardNet, DiscordVoiceRead, CommsCallReach, CommsCallResult,
    CommsMoveAnswer, CommsMoveCard, CommsMoveOutcome, CommsMoveResult, CommsMoveState, CommsNetKey,
    CommsNetScope, NetCallCard, VoiceInbox, VoiceLeaseResult, VoiceListen, VoiceNet, VoiceNetFacts, VoiceNets,
} from '../types.js';
import { normaliseEamBody, type EamBodyRefusal } from './eam.js';
import {
    discordChannelOfRoom, isCommsCarrier, isCommsScope, parseNetKey, parseRoomRef, roomForOperation, roomForRef, roomForRequest, roomForUnit, roomOfRef,
    type RoomRef,
} from './commsNets.js';
import { pickListMeta } from './listMeta.js';
import type { CommsCallDiscordPost } from './commsBot/shapes.js';
import { parseRadioStatusRead } from './occupancy.js';


/** `comms_voice_leases.listen`: the hot net, or a net listened to. */
export const VOICE_LISTENS = ['talk', 'monitor'] as const satisfies readonly VoiceListen[];

/** `comms_moves.outcome`: on voice and on duty ⇒ moved; on voice, off duty ⇒ asked; not on voice ⇒ invited. */
export const COMMS_MOVE_OUTCOMES = ['moved', 'asked', 'invited'] as const satisfies readonly CommsMoveOutcome[];

/** `comms_moves.state`. */
export const COMMS_MOVE_STATES = ['open', 'accepted', 'declined', 'undone', 'lapsed', 'withdrawn'] as const satisfies readonly CommsMoveState[];

/** radio:answer_move's answers. */
export const COMMS_MOVE_ANSWERS = ['accept', 'decline', 'undo'] as const satisfies readonly CommsMoveAnswer[];

/** comms:board's row scopes. */
export const COMMS_BOARD_SCOPES = ['all', 'hear'] as const satisfies readonly CommsBoardScope[];

const inList = <T extends string>(list: readonly T[], v: unknown): v is T =>
    typeof v === 'string' && (list as readonly string[]).includes(v);

export const isVoiceListen = (v: unknown): v is VoiceListen => inList(VOICE_LISTENS, v);
export const isCommsMoveOutcome = (v: unknown): v is CommsMoveOutcome => inList(COMMS_MOVE_OUTCOMES, v);
export const isCommsMoveState = (v: unknown): v is CommsMoveState => inList(COMMS_MOVE_STATES, v);
export const isCommsMoveAnswer = (v: unknown): v is CommsMoveAnswer => inList(COMMS_MOVE_ANSWERS, v);
export const isCommsBoardScope = (v: unknown): v is CommsBoardScope => inList(COMMS_BOARD_SCOPES, v);

// ── The limits 016's CHECKs and the code share (one number, two places) ───────────────────────────

export const COMMS_VOICE_LIMITS = {
    /** `char_length(room) <= 250` on every room column. The longest room the minter makes is 210 (`radio-req-` + 200). */
    roomMax: 250,
    /** `char_length(btrim(net_name)) BETWEEN 1 AND 100`: a net's name as it was when sent (netNameSnapshot). */
    netNameMax: 100,
    /** A move's reason: the EAM composer's bound (lib/eam.ts EAM_BODY_MAX), 016's comms_moves_reason_shape. */
    reasonMax: 140,
    /** An all-stations call: the EAM composer's bound, 016's comms_net_calls_body_shape. */
    callBodyMax: 140,
    /** One order names 1–25 members. */
    moveTargetsMax: 25,
    /** The dock holds four nets: one hot and three listening (MyRSI's own limit). */
    netsMax: 4,
    /** At most three listened nets (`monitor` leases) per member. */
    monitorsMax: 3,
    /** The dock's inbox: at most 20 open orders and 20 live calls. */
    inboxMax: 20,
    /**
     * `voice_nets` lists at most this many of the member's open requests (newest first; lib/db/commsHear.ts). The
     * dock reads a shorter list as whole: a request net it does not list is not the member's any more.
     */
    dockRequestsMax: 50,
} as const;

// ── The clocks (constants, never org settings) ───────────────────────────────────────────────────

/** A lease lives 75 s from its last renewal. */
export const VOICE_LEASE_TTL_MS = 75_000;
/** The dock renews its lease every 30 s while connected (not the activity heartbeat, which skips an alt-tabbed pilot). */
export const VOICE_LEASE_RENEW_MS = 30_000;
/** How long each directive stays open: a move 2 minutes, an ask 10, an invite 30. */
export const MOVE_TTL_MS: Readonly<Record<CommsMoveOutcome, number>> = { moved: 120_000, asked: 600_000, invited: 1_800_000 };
/** A moved member's Undo; the board's pending window is the same three seconds. */
export const MOVE_UNDO_MS = 3_000;
/** An all-stations call stays pinned on its net for two hours. */
export const NET_CALL_PIN_MS = 7_200_000;
/** Moves and calls are kept 90 days; leases are deleted when they lapse. */
export const COMMS_RECORD_RETENTION_DAYS = 90;
/** An invite's push lives as long as the invite. */
export const MOVE_INVITE_PUSH_TTL_S = 1_800;

// ── The permission (016 inserts it; repairDatabase keeps the same labels in GLOBAL_PERMISSIONS) ────

/** `comms:manage`, with `radio:manage` as its alias (lib/permissionImplications.ts): nobody's access changes. */
export const COMMS_MANAGE_PERMISSION = { name: 'comms:manage', description: 'Manage comms', category: 'Communications' } as const;

/** The name a departed actor or sender reads by (the member row is gone). */
export const COMMS_FORMER_MEMBER = 'A former member';

/**
 * The link every voice notice carries (a move, an ask, an invite, an all-stations call): not a view but the dock.
 * hooks/useOpenNotificationLink.ts opens the radio for it, and components/layout/AddressableRecords.tsx for its push
 * url (`/?view=radio`), instead of navigating anywhere.
 */
export const RADIO_LINK = 'radio';

// ── The listening mark: a LiveKit participant attribute the SERVER sets ──────────────────────

/** The attribute key, set at mint (radio:auth / radio:op_auth with `listen`) and through radio:set_listen. */
export const LISTEN_ATTR = 'myrsi.listen';

/** A token's attributes for `listen`. */
export const listenAttributes = (listen: VoiceListen): Record<string, string> => ({ [LISTEN_ATTR]: listen });

/**
 * A participant's mark, from its attributes: `talk` or `monitor`, or null when it carries neither:
 * then that participant is listed neither way.
 */
export function listenOf(attributes: unknown): VoiceListen | null {
    if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return null;
    const v = (attributes as Record<string, unknown>)[LISTEN_ATTR];
    return isVoiceListen(v) ? v : null;
}

// ── A directive ────────────────────────────────────────────────────────────────────────

/** What the server reads about a target when an order is given. */
export interface MoveTargetState {
    /** A live lease in this org (the dock reported within its 75 s). */
    onVoice: boolean;
    /** A live duty shift (`ended_at IS NULL AND ends_at > now`) in an org whose duty mode is not off. */
    onDuty: boolean;
}

/** The order's honest outcome: on voice and on duty ⇒ moved; on voice, off duty ⇒ asked; not on voice ⇒ invited. */
export function moveOutcome({ onVoice, onDuty }: MoveTargetState): CommsMoveOutcome {
    if (onVoice !== true) return 'invited';
    return onDuty === true ? 'moved' : 'asked';
}

/** 016's comms_moves_state_fits_outcome: only a move is undone, and a move is never declined. */
export function moveStateFitsOutcome(outcome: CommsMoveOutcome, state: CommsMoveState): boolean {
    return (state !== 'undone' || outcome === 'moved') && (state !== 'declined' || outcome !== 'moved');
}

const ANSWERED: Readonly<Record<CommsMoveAnswer, CommsMoveState>> = { accept: 'accepted', decline: 'declined', undo: 'undone' };

/**
 * The state an OPEN order takes when its member answers, or null when 016 would refuse it (an ask or an
 * invite is never undone; a move is never declined). The sweep's `lapsed` and a newer order's
 * `withdrawn` are not answers.
 */
export function moveStateAfterAnswer(outcome: CommsMoveOutcome, answer: CommsMoveAnswer): CommsMoveState | null {
    const state = ANSWERED[answer];
    return state !== undefined && moveStateFitsOutcome(outcome, state) ? state : null;
}

/** The answers a card offers: a move is kept or undone; an ask or an invite is joined or turned down. */
export const MOVE_ANSWERS_FOR: Readonly<Record<CommsMoveOutcome, readonly CommsMoveAnswer[]>> = {
    moved: ['accept', 'undo'],
    asked: ['accept', 'decline'],
    invited: ['accept', 'decline'],
};

/** An order its member can still answer: open, and not past its expiry at `nowMs`. */
export function isMoveAnswerable(move: { state: CommsMoveState; expiresAt: string }, nowMs: number): boolean {
    const expires = Date.parse(move.expiresAt);
    return move.state === 'open' && Number.isFinite(expires) && expires > nowMs;
}

// ── The texts ────────────────────────────────────────────────────────────────────────────────────

/**
 * A move's reason: optional. Absent, null or only white space is no reason (null); anything else is the
 * EAM composer's rule (lib/eam.ts normaliseEamBody: white space folded, the ends trimmed, a hidden
 * character refused, over 140 refused, never cut). 016's comms_moves_reason_shape admits every result.
 */
export function normaliseMoveReason(raw: unknown):
    | { ok: true; reason: string | null }
    | { ok: false; refusal: EamBodyRefusal } {
    if (raw === undefined || raw === null) return { ok: true, reason: null };
    if (typeof raw === 'string' && raw.trim() === '') return { ok: true, reason: null };
    const n = normaliseEamBody(raw);
    return n.ok ? { ok: true, reason: n.body } : { ok: false, refusal: n.reason };
}

/** An all-stations call's body: exactly the EAM composer's rule. 016's comms_net_calls_body_shape admits every result. */
export function normaliseCallBody(raw: unknown):
    | { ok: true; body: string }
    | { ok: false; refusal: EamBodyRefusal } {
    const n = normaliseEamBody(raw);
    return n.ok ? { ok: true, body: n.body } : { ok: false, refusal: n.reason };
}

/** The name a net with nothing printable in its name is stored by. */
export const NET_NAME_FALLBACK = 'Net';

// eslint-disable-next-line no-control-regex -- control characters are exactly what this folds away
const NAME_FOLD_RE = /[\s\u0000-\u001f\u007f-\u009f]+/gu;
/** A lone surrogate: not a character, and not storable as UTF-8. */
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/gu;

/**
 * A net's name as 016 stores it on a move or a call: a lone surrogate dropped, every run of white
 * space and control characters folded to one space, the ends trimmed, and cut to 100 characters
 * counted as `char_length` counts them (code points). Never empty (`NET_NAME_FALLBACK`), so
 * comms_*_net_name_length always admits it.
 */
export function netNameSnapshot(name: unknown): string {
    const folded = (typeof name === 'string' ? name : '').replace(LONE_SURROGATE_RE, '').replace(NAME_FOLD_RE, ' ').trim();
    const clipped = [...folded].slice(0, COMMS_VOICE_LIMITS.netNameMax).join('').trim();
    return clipped === '' ? NET_NAME_FALLBACK : clipped;
}

// ── Rooms ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A room a lease, a move or a call may name: one the minters make (parseRoomRef), spelled as they spell
 * it (an operation's uuid in lower case), within 016's bound. Shape only: the server still authorises it
 * as the member (the floor) and resolves it in-org.
 */
export function isCanonicalRoom(room: unknown): room is string {
    if (typeof room !== 'string' || [...room].length > COMMS_VOICE_LIMITS.roomMax) return false;
    const ref = parseRoomRef(room);
    return ref !== null && roomOfRef(ref) === room;
}

/** A room a move may name: a canonical `radio-` room. An operation's net is joined from the operation. */
export function isMoveRoom(room: unknown): room is string {
    return isCanonicalRoom(room) && parseRoomRef(room)?.kind !== 'operation';
}

// ── The lease set the dock reports (radio:lease) ─────────────────────────────────────────────────

export interface VoiceLeaseSet {
    talk: string | null;
    monitors: string[];
}

/**
 * radio:lease's payload as a set, or null: `talk` a canonical room or null (present either way);
 * `monitors` at most three canonical rooms, distinct, none of them the talk room. An empty set (no talk,
 * no monitors) is "on no net". The server authorises every room of a changed set as the caller.
 */
export function voiceLeaseSetOf(v: unknown): VoiceLeaseSet | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const { talk, monitors } = v as Record<string, unknown>;
    if (talk !== null && !isCanonicalRoom(talk)) return null;
    if (!Array.isArray(monitors) || monitors.length > COMMS_VOICE_LIMITS.monitorsMax) return null;
    const seen = new Set<string>(talk === null ? [] : [talk]);
    const out: string[] = [];
    for (const m of monitors) {
        if (!isCanonicalRoom(m) || seen.has(m)) return null;
        seen.add(m);
        out.push(m);
    }
    return { talk, monitors: out };
}

/**
 * True when two sets hold the same talk room and the same listened rooms, order aside: a renewal, not a change
 * (radio:lease then renews without authorising again). Compared as SETS, both ways: a room repeated on either side
 * never lets two different sets read as one (`['radio-a', 'radio-a']` is not `['radio-a', 'radio-b']`).
 */
export function sameLeaseSet(a: VoiceLeaseSet, b: VoiceLeaseSet): boolean {
    if (a.talk !== b.talk) return false;
    const mine = new Set(a.monitors);
    const theirs = new Set(b.monitors);
    return mine.size === theirs.size && [...theirs].every((m) => mine.has(m));
}

// ── Push-to-talk (the key is the member's, not hard-coded) ──────────────────────────────

export const DEFAULT_PTT_KEY = 'ControlRight';
/** A `KeyboardEvent.code`: a letter, then 1–23 letters or digits. */
export const PTT_KEY_RE = /^[A-Za-z][A-Za-z0-9]{1,23}$/;
export const isPttKey = (v: unknown): v is string => typeof v === 'string' && PTT_KEY_RE.test(v);

// ── The dock's set, as RadioContext holds it ─────

/** Where a net sits in the ears. */
export type VoicePan = 'left' | 'centre' | 'right';
export const VOICE_PANS = ['left', 'centre', 'right'] as const satisfies readonly VoicePan[];
export const isVoicePan = (v: unknown): v is VoicePan => inList(VOICE_PANS, v);

/** What the board and the operation page hand the dock: a LiveKit net's room and its name. */
export interface DockNetTarget {
    room: string;
    name: string;
}

/** One net in my radio (RadioContext `nets`, in priority order, the hot net first). */
export interface DockNet {
    room: string;
    name: string;
    listen: VoiceListen;
    pan: VoicePan;
    /** Lowered 12 dB while a net above it has someone speaking. */
    lowered: boolean;
    /** Still joining: no audio yet. */
    joining: boolean;
}

// ── The landing guards (allowlist rebuilds; a half-read list is refused whole) ────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStamp = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';
const INT4_MAX = 2_147_483_647;
const isRowId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= INT4_MAX;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const isPort = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65_535);
/** No list the board or the dock reads is longer than PostgREST's 1,000-row cut (listCapCeiling). */
const NETS_LANDING_MAX = 1_000;

function rebuildAll<T>(v: unknown, one: (x: unknown) => T | null, max: number): T[] | null {
    if (!Array.isArray(v) || v.length > max) return null;
    const out: T[] = [];
    for (const x of v) {
        const r = one(x);
        if (r === null) return null;
        out.push(r);
    }
    return out;
}

const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;
const roomsOf = (nets: readonly { room: string | null }[]): string[] =>
    nets.map((n) => n.room).filter((r): r is string => r !== null);

/** The room kind each scope's LiveKit room must parse to. */
const ROOM_KIND: Readonly<Record<CommsNetScope, RoomRef['kind']>> = {
    standing: 'channel', unit: 'unit', request: 'request', operation: 'operation',
};

/**
 * A net's facts, rebuilt; null unless the room is set exactly for a LiveKit net and parses to the scope's kind, and
 * a key, when there is one, names THIS net: `channel:<slug>` is `radio-<slug>`, `unit:<id>` is `radio-unit-<id>`,
 * `net:<uuid>` a written carrier's net with no room (lib/commsNets.ts roomForRef; netRefOfRecord makes the key).
 */
function netFactsOf(o: Obj, scope: CommsNetScope): VoiceNetFacts | null {
    const { key, carrier, room, name, legacyName, purpose, frequency, callsign, address, port, url, discordChannelId } = o;
    const ref = typeof key === 'string' ? parseNetKey(key) : null;
    if (key !== null && ref === null) return null;
    if ((scope === 'request' || scope === 'operation') && key !== null) return null;
    if (!isCommsCarrier(carrier) || !isText(name)) return null;
    if (room !== null && !isCanonicalRoom(room)) return null;
    if ((carrier === 'livekit') !== (room !== null)) return null;
    if (room !== null && parseRoomRef(room)?.kind !== ROOM_KIND[scope]) return null;
    if (ref !== null && roomForRef(ref) !== room) return null;
    if (![legacyName, purpose, frequency, callsign, address, url, discordChannelId].every(isNullableString) || !isPort(port)) return null;
    return {
        key: key as CommsNetKey | null,
        carrier,
        room,
        name,
        legacyName: legacyName as string | null,
        purpose: purpose as string | null,
        frequency: frequency as string | null,
        callsign: callsign as string | null,
        address: address as string | null,
        port,
        url: url as string | null,
        discordChannelId: discordChannelId as string | null,
    };
}

/**
 * A unit's or a request's subject, held to its room; null when it is missing or names another room. Both are LiveKit
 * nets with a room, always (011's comms_nets_binding: a unit's net is `radio-unit-<id>`, a request's `radio-req-<id>`).
 */
function subjectOk(o: Obj, scope: CommsNetScope, room: string | null): { unitId?: number; requestId?: string } | null {
    if (scope === 'unit') {
        if (!isRowId(o.unitId) || room === null || room !== roomForUnit(o.unitId)) return null;
        return { unitId: o.unitId };
    }
    if (scope === 'request') {
        if (typeof o.requestId !== 'string' || room === null || room !== roomForRequest(o.requestId)) return null;
        return { requestId: o.requestId };
    }
    return {};
}

function parseVoiceNet(v: unknown): VoiceNet | null {
    if (!isObj(v) || !isCommsScope(v.scope) || v.scope === 'operation') return null;
    const scope = v.scope;
    const facts = netFactsOf(v, scope);
    if (facts === null) return null;
    const subject = subjectOk(v, scope, facts.room);
    if (subject === null) return null;
    const net: VoiceNet = { ...facts, scope };
    if (subject.unitId !== undefined) net.unitId = subject.unitId;
    if (subject.requestId !== undefined) net.requestId = subject.requestId;
    return net;
}

/**
 * subset `voice_nets` landed, or null. Every net rebuilt (or the whole list refused), no two on one room,
 * the start room one of them or null, the led units positive ids.
 */
export function parseVoiceNets(v: unknown): VoiceNets | null {
    if (!isObj(v)) return null;
    const nets = rebuildAll(v.nets, parseVoiceNet, NETS_LANDING_MAX);
    if (nets === null || !distinct(roomsOf(nets))) return null;
    const { startRoom, leadsUnitIds } = v;
    if (startRoom !== null && (typeof startRoom !== 'string' || !nets.some((n) => n.room === startRoom))) return null;
    if (!Array.isArray(leadsUnitIds) || !leadsUnitIds.every(isRowId)) return null;
    return { nets, startRoom: startRoom as string | null, leadsUnitIds: [...new Set(leadsUnitIds as number[])] };
}

function parseMoveCard(v: unknown): CommsMoveCard | null {
    if (!isObj(v)) return null;
    const { id, outcome, room, netName, actorName, fromRoom, reason, createdAt, expiresAt } = v;
    // An ask onto a Discord net (`discord-voice-<channel>`, from one or from nowhere) is the one Discord order a dock shows.
    const discordAsk = outcome === 'asked' && discordChannelOfRoom(room) !== null;
    if (typeof room !== 'string' || !isUuid(id) || !isCommsMoveOutcome(outcome) || !(isMoveRoom(room) || discordAsk) || !isText(netName) || !isText(actorName)) return null;
    if (fromRoom !== null && (typeof fromRoom !== 'string' || !(discordAsk ? discordChannelOfRoom(fromRoom) !== null : isCanonicalRoom(fromRoom)))) return null;
    if (reason !== null && !isText(reason)) return null;
    if (!isStamp(createdAt) || !isStamp(expiresAt)) return null;
    return { id, outcome, room, netName, actorName, fromRoom, reason, createdAt, expiresAt };
}

function parseCallCard(v: unknown): NetCallCard | null {
    if (!isObj(v)) return null;
    const { id, room, netName, senderName, body, createdAt, expiresAt } = v;
    if (!isUuid(id) || !isCanonicalRoom(room) || !isText(netName) || !isText(senderName) || !isText(body)) return null;
    if (!isStamp(createdAt) || !isStamp(expiresAt)) return null;
    return { id, room, netName, senderName, body, createdAt, expiresAt };
}

/** subset `voice_inbox` landed, or null: at most 20 orders (moves only to `radio-` rooms) and 20 calls, each id once. */
export function parseVoiceInbox(v: unknown): VoiceInbox | null {
    if (!isObj(v)) return null;
    const moves = rebuildAll(v.moves, parseMoveCard, COMMS_VOICE_LIMITS.inboxMax);
    const calls = rebuildAll(v.calls, parseCallCard, COMMS_VOICE_LIMITS.inboxMax);
    if (moves === null || calls === null) return null;
    if (!distinct(moves.map((m) => m.id.toLowerCase())) || !distinct(calls.map((c) => c.id.toLowerCase()))) return null;
    return { moves, calls };
}

function parseBoardNet(v: unknown): BoardNet | null {
    if (!isObj(v) || !isCommsScope(v.scope)) return null;
    const scope = v.scope;
    const facts = netFactsOf(v, scope);
    if (facts === null) return null;
    const net: BoardNet = { ...facts, scope };
    if (scope === 'operation') {
        const { operationId, operationName } = v;
        if (!isUuid(operationId) || facts.room !== roomForOperation(operationId) || !isText(operationName)) return null;
        net.operationId = operationId;
        net.operationName = operationName;
        return net;
    }
    const subject = subjectOk(v, scope, facts.room);
    if (subject === null) return null;
    if (subject.unitId !== undefined) net.unitId = subject.unitId;
    if (subject.requestId !== undefined) {
        net.requestId = subject.requestId;
        if (v.clientUserId !== undefined) {
            if (!isRowId(v.clientUserId)) return null;
            net.clientUserId = v.clientUserId;
        }
    }
    return net;
}

/** A Discord channel's address, exactly: `https://discord.com/channels/<guild>/<channel>`. */
export const DISCORD_JOIN_HREF_RE = /^https:\/\/discord\.com\/channels\/[0-9]{17,20}\/[0-9]{17,20}$/;
const isJoinHref = (v: unknown): v is string | null => v === null || (typeof v === 'string' && DISCORD_JOIN_HREF_RE.test(v));

/**
 * The board's Discord answer, or null. Each net is one of the board's own Discord rows, once; a live net's members are row ids, once each,
 * and the rest a count; an unavailable answer carries no count and no people, whatever was sent.
 */
export function parseDiscordVoiceRead(v: unknown, rowKeys: ReadonlySet<string>): DiscordVoiceRead | null {
    if (v === undefined) return { configured: false };
    if (!isObj(v)) return null;
    if (v.configured === false) return { configured: false };
    if (v.configured !== true || !Array.isArray(v.nets) || v.nets.length > NETS_LANDING_MAX) return null;
    const seen = new Set<string>();
    const ways: Array<Pick<DiscordBoardNet, 'netKey' | 'joinHref'>> = [];
    for (const n of v.nets as unknown[]) {
        if (!isObj(n) || typeof n.netKey !== 'string' || !rowKeys.has(n.netKey) || seen.has(n.netKey) || !isJoinHref(n.joinHref)) return null;
        seen.add(n.netKey);
        ways.push({ netKey: n.netKey as CommsNetKey, joinHref: n.joinHref });
    }
    if (v.source === 'unavailable') {
        if (!isStamp(v.checkedAt) || (v.reason !== 'lost' && v.reason !== 'unread')) return null;
        return { configured: true, source: 'unavailable', checkedAt: v.checkedAt, reason: v.reason, nets: ways };
    }
    if (v.source !== 'live' || !isStamp(v.asOf)) return null;
    const nets: DiscordBoardNet[] = [];
    for (let i = 0; i < ways.length; i++) {
        const n = (v.nets as Obj[])[i];
        const { userIds, notLinked } = n;
        if (!Array.isArray(userIds) || userIds.length > NETS_LANDING_MAX || !userIds.every(isRowId) || !distinct(userIds.map(String)) || !isCount(notLinked)) return null;
        nets.push({ ...ways[i], userIds: [...(userIds as number[])], notLinked });
    }
    return { configured: true, source: 'live', asOf: v.asOf, nets };
}

/**
 * comms:board's answer landed, or null. The rows rebuilt (no two on one room); `netsMeta` through
 * pickListMeta; `livekit` through parseRadioStatusRead (a malformed one refuses the whole answer). A
 * live reading keeps only the rooms that are rows here, so the board never counts a room the server
 * did not list for this viewer.
 */
export function parseCommsBoardRead(v: unknown): CommsBoardRead | null {
    if (!isObj(v) || !isCommsBoardScope(v.scope)) return null;
    const nets = rebuildAll(v.nets, parseBoardNet, NETS_LANDING_MAX);
    if (nets === null || !distinct(roomsOf(nets))) return null;
    const read = parseRadioStatusRead(v.livekit);
    if (read === null) return null;
    const rows = new Set(roomsOf(nets));
    const livekit = read.configured && read.source === 'live'
        ? { configured: true as const, source: 'live' as const, asOf: read.asOf, activeChannels: read.activeChannels.filter((r) => rows.has(r.roomName)) }
        : read;
    // Discord's answer names only the board's own Discord rows.
    const discord = parseDiscordVoiceRead(v.discord, new Set(nets.flatMap((n) => (n.carrier === 'discord_voice' && n.key !== null ? [n.key] : []))));
    if (discord === null) return null;
    return { scope: v.scope, nets, netsMeta: v.netsMeta === undefined || v.netsMeta === null ? null : pickListMeta(v.netsMeta), livekit, discord };
}

function parseMoveResult(v: unknown): CommsMoveResult | null {
    if (!isObj(v)) return null;
    const { targetUserId, outcome, moveId, expiresAt } = v;
    if (!isRowId(targetUserId)) return null;
    if (outcome === 'refused') return { targetUserId, outcome: 'refused' };
    if (!isCommsMoveOutcome(outcome) || !isUuid(moveId) || !isStamp(expiresAt)) return null;
    return { targetUserId, outcome, moveId, expiresAt };
}

/**
 * comms:move's answer landed, or null: 1–25 results, one per target, each target once, and each order its own row
 * (a `comms_moves` id names one member's order, so two results never share one, whatever its case).
 */
export function parseMoveResults(v: unknown): CommsMoveResult[] | null {
    const out = rebuildAll(v, parseMoveResult, COMMS_VOICE_LIMITS.moveTargetsMax);
    if (out === null || out.length === 0) return null;
    if (!distinct(out.map((r) => String(r.targetUserId)))) return null;
    return distinct(out.flatMap((r) => (r.outcome === 'refused' ? [] : [r.moveId.toLowerCase()]))) ? out : null;
}

/** comms:call_reach's answer landed, or null. */
export function parseCommsCallReach(v: unknown): CommsCallReach | null {
    return isObj(v) && isCount(v.onNet) ? { onNet: v.onNet } : null;
}

/** A Discord channel id (a snowflake): 17 to 20 digits. */
const DISCORD_CHANNEL_ID_SHAPE = /^\d{17,20}$/;

/** comms:call's answer landed, or null. */
export function parseCommsCallResult(v: unknown): (CommsCallResult & CommsCallDiscordPost) | null {
    if (!isObj(v) || !isUuid(v.callId) || !isCount(v.reached)) return null;
    // The Discord channel the call was also posted in. Anything but a channel id is no post; a name only beside one.
    const discordChannelId = typeof v.discordChannelId === 'string' && DISCORD_CHANNEL_ID_SHAPE.test(v.discordChannelId) ? v.discordChannelId : null;
    const discordChannelName = discordChannelId !== null && typeof v.discordChannelName === 'string' && v.discordChannelName.trim() !== ''
        ? v.discordChannelName.trim().slice(0, 100)
        : null;
    return { callId: v.callId, reached: v.reached, discordChannelId, discordChannelName };
}

/** radio:answer_move's answer landed, or null: an answer always ends an open order. */
export function parseCommsAnswerMoveResult(v: unknown): CommsAnswerMoveResult | null {
    if (!isObj(v) || !isCommsMoveState(v.state) || v.state === 'open') return null;
    const out: CommsAnswerMoveResult = { state: v.state };
    // An accepted Discord order says whether the bot moved them, or hands the channel's own address (Discord's, nothing else).
    if (v.movedInDiscord === true) out.movedInDiscord = true;
    else if (typeof v.joinHref === 'string' && /^https:\/\/discord\.com\/channels\/[0-9]{17,20}\/[0-9]{17,20}$/.test(v.joinHref)) out.joinHref = v.joinHref;
    return out;
}

/** radio:lease's answer landed, or null. */
export function parseVoiceLeaseResult(v: unknown): VoiceLeaseResult | null {
    if (!isObj(v) || !isStamp(v.expiresAt)) return null;
    // `lost` is present only when something was. Anything but a list of room names is not the contract.
    if (v.lost === undefined) return { expiresAt: v.expiresAt };
    if (!Array.isArray(v.lost) || !v.lost.every(isCanonicalRoom)) return null;
    return { expiresAt: v.expiresAt, lost: [...v.lost] };
}
