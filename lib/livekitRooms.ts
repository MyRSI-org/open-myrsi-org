/**
 * SSRF-safe LiveKit RoomService client.
 *
 * WHY THIS EXISTS, rather than livekit-server-sdk's RoomServiceClient.
 *
 * `radioConfig.url` is ORG-SUPPLIED and is dialed server-side. Https + public FQDN
 * only, DNS-resolve and reject any private/reserved address, PIN the socket to the
 * vetted IP (closing the DNS-rebind TOCTOU), refuse 3xx redirects, and bound time
 * and bytes. The SDK owns its own `fetch` and offers no hook for any of that — it
 * rewrites ws->http, follows redirects by default, and cannot be told which socket
 * to open. So the transport is ours; only the JWT signing is still the SDK's
 * (AccessToken), which is pure crypto and safe to reuse.
 *
 * It is also the reflection fix. On a non-2xx, non-JSON response the SDK puts the
 * upstream RESPONSE BODY into the thrown error's `message`, and a TwirpError
 * matches no branch of isOpaqueServerError — so api/services.ts forwarded that body
 * to the caller verbatim. That is what turned a blind SSRF into a READ PRIMITIVE
 * against anything the server can reach. Nothing here ever puts an upstream body,
 * header or status text into a thrown message or a log field.
 *
 * The wire format is Twirp's JSON mode, matching the SDK exactly:
 *   POST {origin}/twirp/livekit.RoomService/{Method}
 *   Content-Type: application/json;charset=UTF-8
 *   Authorization: Bearer <AccessToken JWT carrying the method's grant>
 *
 * Region failover is deliberately NOT reimplemented. The SDK's failover discovers
 * regions from the upstream's own /settings/regions response and then dials them —
 * i.e. it lets the remote host choose the next address we connect to, which is the
 * one behaviour least compatible with an SSRF guard.
 */
import { AccessToken } from 'livekit-server-sdk';
import { appRoomOf, liveKitRoomName, liveKitRoomTag } from './livekitRoomName.js';
import type { VideoGrant } from 'livekit-server-sdk';
import { safeShardFetch } from './ssrfGuard.js';
import { carrierFailureOfTransport } from './carrierConfig.js';
import { listenOf } from './commsVoice.js';
import { feedJsonWithinBounds } from './intelFeedImport.js';
import type { CarrierFailure, VoiceListen } from '../types.js';

/**
 * Only the fields lib/radio.ts actually reads. `numParticipants` is null when the answer carried no count this reads
 * (roomCountOf): unknown, never 0. A reader that would skip an empty room lists it instead.
 */
export interface LiveKitRoom { name: string; numParticipants: number | null }
/**
 * `listen`: the participant's `myrsi.listen` attribute when it is `talk` or `monitor` — the mark the SERVER sets at mint and
 * through UpdateParticipant. Absent for anything else: then that participant is listed neither way. No other attribute is kept.
 * `joinedAtMs`: when LiveKit says they joined, ms since the epoch (joinedAtMsOf), for the platform sign-out's watermark
 * (lib/commsCut.ts); absent when it gave no time this reads.
 */
export interface LiveKitParticipant { identity: string; name?: string; listen?: VoiceListen; joinedAtMs?: number }

/** The default deadline for a RoomService call. Status reads pass a shorter one (lib/radio.ts). */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The most a RoomService answer may hold before it is parsed (its containers and separators, and how deep it nests: Star Comms'
 * own bound, `feedJsonWithinBounds`). The server is the org's own choice and every org's answers are parsed in one process, so an
 * answer padded with empty containers is refused unparsed. A real room list of the full megabyte holds about 65,000. Any other
 * answer is one room's, and a status read makes up to fifty of them: a member with their one microphone track is about 72 with every
 * field written out, so its bound is a net of about 550.
 */
const LIVEKIT_ROOM_LIST_ELEMENTS_MAX = 100_000;
const LIVEKIT_ANSWER_ELEMENTS_MAX = 40_000;
const LIVEKIT_JSON_DEPTH_MAX = 16;

/**
 * Raised for every upstream failure. Carries the HTTP status for our own branching
 * (a 404 means "room already gone") and NOTHING from the response body.
 *
 * That holds whether or not the dispatcher ever looks at this error.
 *
 * The numeric `status` is a second line of defence, not the first, and it does not
 * cover every case: lib/errors.ts isOpaqueServerError treats an error carrying a
 * numeric `status` as opaque, so a relayed non-2xx would have its message replaced if
 * it escaped a handler — but the TRANSPORT-failure throw passes `undefined` (there is
 * no HTTP status when the request never completed) and is therefore NOT opaque by that
 * rule. An earlier version of this comment claimed the rule covered all of them. It is
 * harmless that it does not, precisely because of the paragraph above; it would not be
 * harmless to add upstream text to any of these messages on the strength of it.
 *
 * `failure` is the reason code a status read reports (types.ts CarrierFailure).
 *   - the request never completed → our guard's code (carrierFailureOfTransport): a refused
 *     address is `address_refused`, an oversized answer `unreadable`, anything else `unreachable`;
 *   - 401 / 403 → `refused` (LiveKit turned down the org's key);
 *   - any other non-2xx, or a body that is not the shape the method returns → `unreadable`.
 */
export class LiveKitUpstreamError extends Error {
    readonly status?: number;
    readonly failure: CarrierFailure;
    constructor(message: string, failure: CarrierFailure, status?: number, cause?: unknown) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'LiveKitUpstreamError';
        this.status = status;
        this.failure = failure;
    }
}

function failureOfStatus(status: number): CarrierFailure {
    return status === 401 || status === 403 ? 'refused' : 'unreadable';
}

function unreadable(method: string, status: number): LiveKitUpstreamError {
    return new LiveKitUpstreamError(`LiveKit ${method} returned an unreadable response.`, 'unreadable', status);
}

function asObject(v: unknown): Record<string, unknown> | null {
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A proto3 uint32 as a JSON writer puts it: a number, or its decimal text. Null when it is neither. */
function asCount(v: unknown): number | null {
    const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** The two spellings a Twirp JSON writer gives a room's head count: the proto's own name, and its camelCase twin. */
const ROOM_COUNT_KEYS = ['num_participants', 'numParticipants'] as const;

/**
 * A room's head count, under either spelling. `undefined`: a count is there and is not a whole number, so the answer is
 * unreadable. `null`: no count under either spelling, or two that disagree: unknown. Proto3 omits a zero, so an empty room
 * often reads unknown; a caller lists it rather than take it as empty.
 */
export function roomCountOf(room: Record<string, unknown>): number | null | undefined {
    const seen: number[] = [];
    for (const key of ROOM_COUNT_KEYS) {
        const v = room[key];
        if (v === undefined || v === null) continue;
        const n = asCount(v);
        if (n === null) return undefined;
        seen.push(n);
    }
    if (seen.length === 0) return null;
    return seen.every((n) => n === seen[0]) ? seen[0] : null;
}

/** Null otherwise. */
function asPositiveInt64(v: unknown): number | null {
    const n = typeof v === 'string' && /^\d{1,16}$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * When a participant joined, in ms (the platform sign-out spares a join after its watermark): `joined_at_ms`, else
 * `joined_at` (seconds), under the proto's own name or its camelCase twin. Null when none reads as a positive whole number: a time
 * this cannot read never makes the list unreadable, and every caller takes it as unknown.
 */
export function joinedAtMsOf(p: Record<string, unknown>): number | null {
    for (const key of ['joined_at_ms', 'joinedAtMs'] as const) {
        const ms = asPositiveInt64(p[key]);
        if (ms !== null) return ms;
    }
    for (const key of ['joined_at', 'joinedAt'] as const) {
        const s = asPositiveInt64(p[key]);
        if (s !== null && Number.isSafeInteger(s * 1000)) return s * 1000;
    }
    return null;
}

/** LiveKit hosts are configured as wss://; the Twirp API is the https twin. */
function httpsOrigin(rawUrl: string): string {
    return rawUrl.trim().replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
}

async function twirp<T>(
    rawUrl: string,
    apiKey: string,
    apiSecret: string,
    method: string,
    grant: VideoGrant,
    body: Record<string, unknown>,
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
    const at = new AccessToken(apiKey, apiSecret, { ttl: '10m' });
    at.addGrant(grant);
    const jwt = await at.toJwt();

    const origin = httpsOrigin(rawUrl).replace(/\/+$/, '');
    let res;
    try {
        res = await safeShardFetch(`${origin}/twirp/livekit.RoomService/${method}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json;charset=UTF-8',
                Authorization: `Bearer ${jwt}`,
            },
            body: JSON.stringify(body),
            timeoutMs,
            // 1 MiB. A room list for one org is kilobytes; this only exists so a
            // hostile or wedged endpoint cannot stream at us indefinitely.
            maxBytes: 1_000_000,
            // A self-hosted LiveKit legitimately answers on 7880/8443. The
            // host/address check is what carries the boundary, not the port, and the
            // bearer is the org's OWN key — so aiming it at a public non-443 port
            // buys an attacker nothing they could not do directly.
            allowAnyHttpsPort: true,
        });
    } catch (e) {
        // safeShardFetch's own refusals (blocked address, redirect, timeout, size).
        // Its messages are ours, not the upstream's, but they are still infrastructure
        // detail — so the cause is logged by the caller and a fixed message is thrown.
        throw new LiveKitUpstreamError(`LiveKit ${method} request failed.`, carrierFailureOfTransport(e), undefined, e);
    }

    if (res.status < 200 || res.status >= 300) {
        // The body is NEVER read into the message. This single line is the reflection
        // fix: the SDK put `await response.text()` here.
        throw new LiveKitUpstreamError(`LiveKit ${method} returned ${res.status}.`, failureOfStatus(res.status), res.status);
    }
    const elementsMax = method === 'ListRooms' ? LIVEKIT_ROOM_LIST_ELEMENTS_MAX : LIVEKIT_ANSWER_ELEMENTS_MAX;
    if (!feedJsonWithinBounds(res.body, elementsMax, LIVEKIT_JSON_DEPTH_MAX)) throw unreadable(method, res.status);
    try {
        return JSON.parse(res.body) as T;
    } catch {
        throw unreadable(method, res.status);
    }
}

/**
 * Every method names the app's room and the org whose LiveKit carries it (`hostOrgId`); the room on LiveKit is that org's
 * tagged name (lib/livekitRoomName.ts), so no call reaches another org's room on a shared server. A room list answers only the
 * org's own rooms, by the app's names.
 */
export interface RoomScope {
    hostOrgId: string;
    timeoutMs?: number;
}

const onLiveKit = (scope: RoomScope, room: string): string => liveKitRoomName(scope.hostOrgId, room);

export async function createRoom(
    rawUrl: string, apiKey: string, apiSecret: string,
    options: { name: string; hostOrgId: string; emptyTimeout?: number; departureTimeout?: number; maxParticipants?: number },
): Promise<void> {
    const { hostOrgId, ...rest } = options;
    await twirp(rawUrl, apiKey, apiSecret, 'CreateRoom', { roomCreate: true }, { ...rest, name: liveKitRoomName(hostOrgId, options.name) });
}

/**
 * Every room on the server. A body that is not a room list — not an object, `rooms` not a list, a
 * room that is not an object, a name that is not text, a count that is not a whole number — throws
 * `unreadable` rather than being read as "no rooms" or "nobody on it". Proto3 JSON omits empty
 * lists, so a missing `rooms` is no rooms; a count missing under both spellings is unknown (null), never 0.
 */
export async function listRooms(
    rawUrl: string, apiKey: string, apiSecret: string, opts: RoomScope,
): Promise<LiveKitRoom[]> {
    liveKitRoomTag(opts.hostOrgId);
    const data = await twirp<unknown>(
        rawUrl, apiKey, apiSecret, 'ListRooms', { roomList: true }, { names: [] }, opts.timeoutMs,
    );
    const body = asObject(data);
    const rooms = body?.rooms ?? [];
    if (!body || !Array.isArray(rooms)) throw unreadable('ListRooms', 200);
    const out: LiveKitRoom[] = [];
    for (const raw of rooms as unknown[]) {
        const r = asObject(raw);
        const name = r?.name ?? '';
        const numParticipants = r ? roomCountOf(r) : undefined;
        if (!r || typeof name !== 'string' || numParticipants === undefined) throw unreadable('ListRooms', 200);
        // Only this org's rooms, by the app's names; another org's on a shared server is not listed.
        const room = appRoomOf(opts.hostOrgId, name);
        if (room !== null) out.push({ name: room, numParticipants });
    }
    return out;
}

/** Everyone in one room. The same shape rules as listRooms. */
export async function listParticipants(
    rawUrl: string, apiKey: string, apiSecret: string, room: string, opts: RoomScope,
): Promise<LiveKitParticipant[]> {
    const name = onLiveKit(opts, room);
    const data = await twirp<unknown>(
        rawUrl, apiKey, apiSecret, 'ListParticipants', { roomAdmin: true, room: name }, { room: name }, opts.timeoutMs,
    );
    const body = asObject(data);
    const participants = body?.participants ?? [];
    if (!body || !Array.isArray(participants)) throw unreadable('ListParticipants', 200);
    return participants.map((raw: unknown) => {
        const p = asObject(raw);
        const identity = p?.identity ?? '';
        const name = p?.name;
        const attributes = p?.attributes;
        if (!p || typeof identity !== 'string' || (name !== undefined && typeof name !== 'string')) {
            throw unreadable('ListParticipants', 200);
        }
        // Proto3 JSON omits an empty map; anything present must be one, or the answer is not a participant list.
        if (attributes !== undefined && attributes !== null && asObject(attributes) === null) {
            throw unreadable('ListParticipants', 200);
        }
        const out: LiveKitParticipant = name === undefined ? { identity } : { identity, name };
        const listen = listenOf(attributes);
        if (listen !== null) out.listen = listen;
        const joinedAtMs = joinedAtMsOf(p);
        if (joinedAtMs !== null) out.joinedAtMs = joinedAtMs;
        return out;
    });
}

/**
 * Set one participant's attributes (Twirp UpdateParticipant; a `roomAdmin` grant for THAT room only).
 * LiveKit changes only the attributes named. The caller names the identity, and lib/radio.ts only ever
 * names the authenticated member's own (radio:set_listen). The answer must be a participant object, or
 * it is unreadable; a 404 (not in that room) keeps its status for the caller to word.
 */
export async function updateParticipant(
    rawUrl: string, apiKey: string, apiSecret: string, room: string, identity: string,
    update: { attributes: Record<string, string> }, opts: RoomScope,
): Promise<void> {
    const name = onLiveKit(opts, room);
    const data = await twirp<unknown>(
        rawUrl, apiKey, apiSecret, 'UpdateParticipant', { roomAdmin: true, room: name },
        { room: name, identity, attributes: update.attributes }, opts.timeoutMs,
    );
    if (!asObject(data)) throw unreadable('UpdateParticipant', 200);
}

/**
 * Take one participant out of one room now (Twirp RemoveParticipant; a `roomAdmin` grant for THAT room only). `removed`
 * when LiveKit took them out, `absent` on a 404 (not in that room, or no such room): already gone is the outcome wanted, so
 * it is success, kept apart only so a caller holding a second identity can try it. Anything else throws the same fixed
 * messages as every other method. LiveKit has no revocation: a removed participant can walk back in on a token still alive.
 */
export async function removeParticipant(
    rawUrl: string, apiKey: string, apiSecret: string, room: string, identity: string, opts: RoomScope,
): Promise<'removed' | 'absent'> {
    const name = onLiveKit(opts, room);
    try {
        await twirp<unknown>(rawUrl, apiKey, apiSecret, 'RemoveParticipant', { roomAdmin: true, room: name }, { room: name, identity }, opts.timeoutMs);
        return 'removed';
    } catch (e) {
        if (e instanceof LiveKitUpstreamError && e.status === 404) return 'absent';
        throw e;
    }
}

export async function deleteRoom(rawUrl: string, apiKey: string, apiSecret: string, room: string, opts: RoomScope): Promise<void> {
    await twirp(rawUrl, apiKey, apiSecret, 'DeleteRoom', { roomCreate: true }, { room: onLiveKit(opts, room) });
}
