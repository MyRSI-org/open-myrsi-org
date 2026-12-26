// The name a net's room carries ON LiveKit. Server only.
//
// The app's room names carry no org: every org is seeded `dispatch`, and channel slugs repeat across orgs. Two orgs whose LiveKit
// settings reach one server (a CNAME, or a community host that gives each org its own subdomain) would otherwise share a room by
// its name, and one org's reboot would close the other's. So the room on LiveKit is the app's room behind a tag of the org whose
// LiveKit carries it (the host's, for an operation's net): one org's token, list, removal or delete never names another org's
// room, whatever names its settings use. The tag is a hash of the org id, never the id itself (a joint operation's allied callers
// read the room's name). Everything the app stores, signals and shows keeps the app's name; only lib/livekitRooms.ts (every
// RoomService call) and the token minters (lib/radio.ts) use this.
import { createHash } from 'node:crypto';

/** Between the tag and the app's room name. Never in a tag (hex) and never needed to read the app's name back. */
const SEPARATOR = '.';

/** The tag of one org's rooms on LiveKit. Throws on a missing org: a room with no org's tag is no org's. */
export function liveKitRoomTag(hostOrgId: string): string {
    if (typeof hostOrgId !== 'string' || hostOrgId === '') throw new Error('liveKitRoomTag: hostOrgId is required');
    return `o${createHash('sha256').update(`myrsi-livekit-room\u0000${hostOrgId}`).digest('hex').slice(0, 20)}`;
}

/** The room on LiveKit for the app's room `room` on `hostOrgId`'s LiveKit. */
export function liveKitRoomName(hostOrgId: string, room: string): string {
    return `${liveKitRoomTag(hostOrgId)}${SEPARATOR}${room}`;
}

/** The app's room a LiveKit room name holds for `hostOrgId`, or null when it is not that org's (another org's, or untagged). */
export function appRoomOf(hostOrgId: string, liveKitName: string): string | null {
    const prefix = `${liveKitRoomTag(hostOrgId)}${SEPARATOR}`;
    if (typeof liveKitName !== 'string' || !liveKitName.startsWith(prefix)) return null;
    const room = liveKitName.slice(prefix.length);
    return room === '' ? null : room;
}
