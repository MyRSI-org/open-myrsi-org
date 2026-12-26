/**
 * Voice occupancy on the client (the honest-results foundation).
 *
 * Three reads answer "who is on the nets": `radio:status` (LiveKit), `starcomms:status` and
 * `starcomms:roster` (the org's Star Comms shard). Each answers one of three things — not set up,
 * a live reading with the server's `asOf`, or unavailable with a reason CODE and the time the
 * server checked. This module is the one place that turns an answer into what a screen may claim.
 *
 *   - `occupancyFreshness` decides live vs "as of" from the CLIENT's receipt time (never
 *     `now − asOf`, which compares two clocks) against a per-feature threshold passed in — a
 *     constant below, never an org setting (BUILD-ORDER row H "thresholds as props");
 *   - the three parsers are the landing guard AND an allowlist rebuild: anything that is not
 *     exactly one of the three answers is refused (null), never read as "empty";
 *   - `unavailableSentence` holds the words, which name the carrier.
 *   - `peopleOnTheNets` is the one "{n} on the nets" figure, so two screens never give two numbers.
 *
 * Plain module (types only), so both tsconfigs compile it.
 */
import type {
    ActiveRoom,
    CarrierFailure,
    RadioStatusRead,
    StarCommsNet,
    StarCommsOperator,
    StarCommsRosterRead,
    StarCommsStatusRead,
} from '../types.js';

// -- Cadence and thresholds (constants, never org settings) ---------------------------------

/** Dispatch's comms column asks LiveKit every five seconds (canvas 1g "LIVE · 5S"). */
export const DISPATCH_POLL_MS = 5_000;
export const DISPATCH_STALE_MS = 15_000;
/** Star Comms is polled every eight seconds while the tab is visible. */
export const STAR_COMMS_POLL_MS = 8_000;
/** Star Comms never claims "live": it is polled, so it always reads "as of" (Comms 1d, "counts up visibly"). */
export const STAR_COMMS_STALE_MS = null;

// -- Shapes ---------------------------------------------------------------------------------

export type VoiceCarrier = 'livekit' | 'starcomms';

/** Our own call failed: `rpc_failed` = network / 5xx / 429 / any non-auth refusal; `rpc_unreadable` = an answer that is none of the three. */
export type VoiceClientFailure = 'rpc_failed' | 'rpc_unreadable';

export type VoiceRead = RadioStatusRead | StarCommsStatusRead | StarCommsRosterRead;
export type LiveRead<R extends VoiceRead> = Extract<R, { source: 'live' }>;

export type OccupancyFreshness =
    | { state: 'unconfigured' }
    | { state: 'live'; at: string }
    | { state: 'as-of'; at: string }
    | { state: 'unavailable'; reason: CarrierFailure; checkedAt: string };

/** What the polling hook holds: nothing yet, the latest answer with the time THIS tab received it, our own failure, or a refusal. */
export type VoiceHookState<R extends VoiceRead> =
    | { status: 'idle' }
    | { status: 'answered'; read: R; receivedAt: number }
    | { status: 'failed'; failure: VoiceClientFailure }
    | { status: 'denied' };

/**
 * What a screen renders. Only `reading` carries figures; `unavailable` carries words and nothing else.
 * A reading carries two times: `at`, the server's `asOf`, and `receivedAt`, when THIS tab received it.
 * An "as of" line prints `receivedAt`: its clock and its age are then the same clock that decided
 * live vs "as of", so a tab whose clock is off from MyRSI's never reads "in 3m" or "0m ago".
 */
export type VoiceView<R extends VoiceRead> =
    | { kind: 'hidden' }
    | { kind: 'loading' }
    | { kind: 'unconfigured' }
    | { kind: 'reading'; freshness: 'live' | 'as-of'; at: string; receivedAt: number; read: LiveRead<R> }
    | { kind: 'unavailable'; code: CarrierFailure | VoiceClientFailure; sentence: string };

// -- The decision ---------------------------------------------------------------------------

/**
 * Live vs "as of" vs unavailable for one answer. `receivedAt` and `now` are both this tab's
 * clock, so a skewed client never flips the state; `asOf` is only DISPLAYED. A live answer
 * received no more than `staleAfterMs` ago is live; older (the tab was throttled, the polls are
 * lagging) it is "as of" its reading time. `staleAfterMs: null` means the carrier never claims
 * live (Star Comms). An unavailable answer is never live and never "as of": it has no figures.
 */
export function occupancyFreshness(
    read: VoiceRead,
    { receivedAt, now, staleAfterMs }: { receivedAt: number; now: number; staleAfterMs: number | null },
): OccupancyFreshness {
    if (read.configured === false) return { state: 'unconfigured' };
    if (read.source !== 'live') return { state: 'unavailable', reason: read.reason, checkedAt: read.checkedAt };
    const age = now - receivedAt;
    const fresh = staleAfterMs !== null && Number.isFinite(age) && age <= staleAfterMs;
    return fresh ? { state: 'live', at: read.asOf } : { state: 'as-of', at: read.asOf };
}

/** The hook's state as the screen's view. Our own failure is unavailable too, in MyRSI's words. */
export function voiceView<R extends VoiceRead>(
    state: VoiceHookState<R>,
    { carrier, now, staleAfterMs }: { carrier: VoiceCarrier; now: number; staleAfterMs: number | null },
): VoiceView<R> {
    switch (state.status) {
        case 'idle':
            return { kind: 'loading' };
        case 'denied':
            return { kind: 'hidden' };
        case 'failed':
            return { kind: 'unavailable', code: state.failure, sentence: unavailableSentence(carrier, state.failure) };
        case 'answered': {
            const f = occupancyFreshness(state.read, { receivedAt: state.receivedAt, now, staleAfterMs });
            if (f.state === 'unconfigured') return { kind: 'unconfigured' };
            if (f.state === 'unavailable') return { kind: 'unavailable', code: f.reason, sentence: unavailableSentence(carrier, f.reason) };
            return { kind: 'reading', freshness: f.state, at: f.at, receivedAt: state.receivedAt, read: state.read as LiveRead<R> };
        }
    }
}

/**
 * "{n} on the nets": everybody in every room of a LiveKit reading — channel, unit, request and
 * operation rooms alike — each person once. The server has already dropped the rooms this viewer
 * may not see, so nothing hidden is counted. It starts from LiveKit's `participantCount`, never the
 * names we could draw, then takes off the repeats it can PROVE: one identity is one person (every
 * token is minted with `identity: userId`), so somebody in k rooms whose participant lists were read
 * in full (`participantsComplete`) is counted k − 1 times too often — a member on a channel through
 * the radio and in an op's room at once. A room whose list was not read proves nothing and keeps its
 * count. Dispatch's comms board and Drop everyone's confirm (OPERATE › Comms) both print this, so the same words
 * never carry two numbers.
 */
export function peopleOnTheNets(read: Pick<LiveRead<RadioStatusRead>, 'activeChannels'>): number {
    let n = 0;
    const roomsHolding = new Map<string, number>();
    for (const room of read.activeChannels) {
        n += room.participantCount;
        if (!room.participantsComplete) continue;
        for (const identity of new Set(room.participants)) roomsHolding.set(identity, (roomsHolding.get(identity) ?? 0) + 1);
    }
    for (const k of roomsHolding.values()) n -= k - 1;
    return n;
}

/** The server's time on an answer (`asOf` or `checkedAt`) in ms, or null for "not set up". */
export function readStamp(read: VoiceRead): number | null {
    if (read.configured === false) return null;
    const ms = Date.parse(read.source === 'live' ? read.asOf : read.checkedAt);
    return Number.isFinite(ms) ? ms : null;
}

// -- The words ------------------------------------------------------------------------------

/**
 * Every sentence, spelled out per carrier so each one can be read as it appears. The remedies name the fields
 * the server settings' Integrations tab shows, without the form's input hints ("(WSS)", "(HTTPS)",
 * "(scok_)"), which read as jargon to the dispatcher and suggest a wrong scheme where MyRSI's own address
 * guard refused: LiveKit's "Server URL", "API Key" and "API Secret"; Star Comms' "Shard Base URL" and "Owner
 * API Key". `settings_unreadable` carries no remedy: the portal's save decrypts the stored row before it
 * merges (lib/db/system.ts, updateRadioConfig / updateStarCommsConfig), so a re-save throws on the same
 * decrypt failure and the fix is the platform's, not the owner's. `over_limit` is MyRSI's own ceiling (rooms
 * for LiveKit, operators for the Star Comms roster), so its words never suggest the carrier is down.
 */
const SENTENCE: Record<CarrierFailure | VoiceClientFailure, Record<VoiceCarrier, string>> = {
    unreachable: {
        livekit: 'LiveKit may be down or having problems right now.',
        starcomms: 'Star Comms may be down or having problems right now.',
    },
    unreadable: {
        livekit: 'LiveKit may be down or having problems right now.',
        starcomms: 'Star Comms may be down or having problems right now.',
    },
    refused: {
        livekit: 'LiveKit rejected the saved API Key or API Secret. An admin can update them in the Admin console, under Connections.',
        starcomms: 'Star Comms rejected the saved Owner API Key. An admin can update it in the Admin console, under Connections.',
    },
    address_refused: {
        livekit: "MyRSI can't use the saved LiveKit Server URL. An admin can change it in the Admin console, under Connections.",
        starcomms: "MyRSI can't use the saved Star Comms Shard Base URL. An admin can change it in the Admin console, under Connections.",
    },
    settings_unreadable: {
        livekit: "MyRSI couldn't read the saved LiveKit settings.",
        starcomms: "MyRSI couldn't read the saved Star Comms settings.",
    },
    over_limit: {
        livekit: 'LiveKit lists more rooms than MyRSI can check at once.',
        starcomms: 'Star Comms lists more operators than MyRSI can check at once.',
    },
    rpc_failed: {
        livekit: "Couldn't reach MyRSI. Retrying.",
        starcomms: "Couldn't reach MyRSI. Retrying.",
    },
    rpc_unreadable: {
        livekit: 'MyRSI has been updated. Reload the page.',
        starcomms: 'MyRSI has been updated. Reload the page.',
    },
};

/** The one line beside the Unavailable chip. Names the carrier, or MyRSI for our own failures; never a count. */
export function unavailableSentence(carrier: VoiceCarrier, code: CarrierFailure | VoiceClientFailure): string {
    return SENTENCE[code][carrier];
}

// -- The landing guards (allowlist rebuilds) ------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStamp = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isCarrierFailure = (v: unknown): v is CarrierFailure =>
    typeof v === 'string' && v !== 'rpc_failed' && v !== 'rpc_unreadable' && Object.prototype.hasOwnProperty.call(SENTENCE, v);

type Unavailable = { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure };

/** The shared two of the three answers; `undefined` means "a live answer — the caller parses it". */
function parseEnvelope(v: unknown): { configured: false } | Unavailable | null | undefined {
    if (!isObj(v)) return null;
    if (v.configured === false) return { configured: false };
    if (v.configured !== true) return null;
    if (v.source === 'unavailable') {
        return isStamp(v.checkedAt) && isCarrierFailure(v.reason)
            ? { configured: true, source: 'unavailable', checkedAt: v.checkedAt, reason: v.reason }
            : null;
    }
    if (v.source !== 'live' || !isStamp(v.asOf)) return null;
    return undefined;
}

/** Each element rebuilt, or the whole list refused: a half-read list would claim fewer than were there. */
function rebuildAll<T>(v: unknown, one: (x: unknown) => T | null): T[] | null {
    if (!Array.isArray(v)) return null;
    const out: T[] = [];
    for (const x of v) {
        const r = one(x);
        if (r === null) return null;
        out.push(r);
    }
    return out;
}

/**
 * A room, rebuilt. `listening` (the identities only listening, from the token's `myrsi.listen`)
 * rides only when the server sent it, and then as a list of strings or the whole answer is refused.
 * Each identity is kept once, and only when it is one of `participants`: a listening mark names
 * somebody on the net or nobody. Absent stays absent, so nobody is drawn as listening on a guess.
 */
const parseRoom = (v: unknown): ActiveRoom | null => {
    if (!isObj(v) || typeof v.roomName !== 'string' || v.roomName === '' || !isCount(v.participantCount)) return null;
    if (!isStrings(v.participants) || !isStrings(v.participantNames) || typeof v.participantsComplete !== 'boolean') return null;
    const listening = v.listening;
    if (listening !== undefined && !isStrings(listening)) return null;
    const room: ActiveRoom = {
        roomName: v.roomName,
        participantCount: v.participantCount,
        participants: [...v.participants],
        participantNames: [...v.participantNames],
        participantsComplete: v.participantsComplete,
    };
    if (listening !== undefined) {
        const onTheNet = new Set(room.participants);
        room.listening = [...new Set(listening)].filter((identity) => onTheNet.has(identity));
    }
    return room;
};

const isSlot = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** A net's occupancy is a count or null ("the shard did not say"); anything else reads as not known, never 0. */
const parseNet = (v: unknown): StarCommsNet | null => {
    if (!isObj(v) || typeof v.uid !== 'string' || v.uid === '' || typeof v.name !== 'string') return null;
    return { uid: v.uid, slot: isSlot(v.slot) ? v.slot : null, name: v.name, occupancy: isCount(v.occupancy) ? v.occupancy : null };
};

const parseOperator = (v: unknown): StarCommsOperator | null => {
    if (!isObj(v) || typeof v.name !== 'string' || !isStrings(v.nets) || typeof v.transmitting !== 'boolean') return null;
    const op: StarCommsOperator = {
        name: v.name, nets: [...v.nets], slots: Array.isArray(v.slots) ? v.slots.filter(isSlot) : [],
        transmitting: v.transmitting, service: v.service === true,
    };
    if (typeof v.userId === 'number' && Number.isSafeInteger(v.userId)) op.userId = v.userId;
    return op;
};

export function parseRadioStatusRead(v: unknown): RadioStatusRead | null {
    const env = parseEnvelope(v);
    if (env !== undefined) return env;
    const o = v as Obj;
    const rooms = rebuildAll(o.activeChannels, parseRoom);
    return rooms === null ? null : { configured: true, source: 'live', asOf: o.asOf as string, activeChannels: rooms };
}

export function parseStarCommsStatusRead(v: unknown): StarCommsStatusRead | null {
    const env = parseEnvelope(v);
    if (env !== undefined) return env;
    const o = v as Obj;
    const nets = rebuildAll(o.nets, parseNet);
    if (nets === null || typeof o.operationOpen !== 'boolean') return null;
    return { configured: true, source: 'live', asOf: o.asOf as string, operationOpen: o.operationOpen, nets };
}

export function parseStarCommsRosterRead(v: unknown): StarCommsRosterRead | null {
    const env = parseEnvelope(v);
    if (env !== undefined) return env;
    const o = v as Obj;
    const operators = rebuildAll(o.operators, parseOperator);
    return operators === null ? null : { configured: true, source: 'live', asOf: o.asOf as string, operators };
}
