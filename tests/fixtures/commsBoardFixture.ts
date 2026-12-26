// Builders for `comms:board` answers (types.ts CommsBoardRead) as the server sends them, for the Dispatch
// board's tests. Every net carries all of VoiceNetFacts' keys (the landing guard, lib/commsVoice.ts
// parseCommsBoardRead, refuses a net that does not); rooms are the minter's canonical names.
import type { ActiveRoom, BoardNet, CarrierFailure, CommsBoardScope, CommsCarrier, ListMeta } from '../../types';

type Facts = Omit<BoardNet, 'scope' | 'carrier' | 'room' | 'name'>;

const BLANK: Facts = {
    key: null, legacyName: null, purpose: null, frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null,
};

/** A standing LiveKit net: `channel:<slug>` on `radio-<slug>`. */
export const standingNet = (slug: string, name: string, over: Partial<BoardNet> = {}): BoardNet => ({
    ...BLANK, key: `channel:${slug}`, scope: 'standing', carrier: 'livekit', room: `radio-${slug}`, name, ...over,
});

/** A unit's net: `unit:<id>` on `radio-unit-<id>`. */
export const unitNet = (unitId: number, name: string, over: Partial<BoardNet> = {}): BoardNet => ({
    ...BLANK, key: `unit:${unitId}`, scope: 'unit', carrier: 'livekit', room: `radio-unit-${unitId}`, name, unitId, ...over,
});

/** A request's net on `radio-req-<id>`; listed on the board only while LiveKit has it live. */
export const requestNet = (requestId: string, name: string, clientUserId?: number, over: Partial<BoardNet> = {}): BoardNet => ({
    ...BLANK, scope: 'request', carrier: 'livekit', room: `radio-req-${requestId}`, name, requestId,
    ...(clientUserId !== undefined ? { clientUserId } : {}), ...over,
});

/** An operation's net on `op-radio-<uuid>`. */
export const opNet = (operationId: string, name: string): BoardNet => ({
    ...BLANK, scope: 'operation', carrier: 'livekit', room: `op-radio-${operationId}`, name, operationId, operationName: name,
});

/** A written-down standing net (`net:<uuid>`, no room). */
export const writtenNet = (uuid: string, carrier: Exclude<CommsCarrier, 'livekit'>, name: string, over: Partial<BoardNet> = {}): BoardNet => ({
    ...BLANK, key: `net:${uuid}`, scope: 'standing', carrier, room: null, name, ...over,
});

/** A LiveKit room with everybody's names read. */
export const room = (roomName: string, ids: Array<number | string>, names: string[], over: Partial<ActiveRoom> = {}): ActiveRoom => ({
    roomName, participantCount: ids.length, participants: ids.map(String), participantNames: names, participantsComplete: true, ...over,
});

const META: ListMeta = { cap: 1000, returned: 3, saturated: false, oldestIncludedAt: null };

export interface BoardOptions {
    scope?: CommsBoardScope;
    asOf?: string;
    netsMeta?: ListMeta | null;
}

/** A board answer with a LIVE LiveKit reading. */
export const boardLive = (nets: BoardNet[], rooms: ActiveRoom[], opts: BoardOptions = {}) => ({
    scope: opts.scope ?? 'all',
    nets,
    netsMeta: opts.netsMeta === undefined ? (opts.scope === 'hear' ? null : META) : opts.netsMeta,
    livekit: { configured: true, source: 'live', asOf: opts.asOf ?? new Date().toISOString(), activeChannels: rooms },
});

/** A board answer whose LiveKit could not be read (the rows are listed, nothing is counted). */
export const boardDown = (nets: BoardNet[], reason: CarrierFailure, opts: BoardOptions = {}) => ({
    scope: opts.scope ?? 'all',
    nets,
    netsMeta: opts.scope === 'hear' ? null : META,
    livekit: { configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason },
});

/** A board answer for an org with no LiveKit set up. */
export const boardUnconfigured = (nets: BoardNet[], opts: BoardOptions = {}) => ({
    scope: opts.scope ?? 'all',
    nets,
    netsMeta: opts.scope === 'hear' ? null : META,
    livekit: { configured: false },
});
