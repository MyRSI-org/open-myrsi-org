// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Two orgs whose LiveKit settings reach ONE server (a CNAME, or a community host that gives each org its own subdomain) never
// share a room. The app's room names carry no org (`radio-dispatch` is seeded in every org), so the room on LiveKit is the app's
// name behind a tag of the org whose LiveKit carries it (lib/livekitRoomName.ts), applied by every RoomService call
// (lib/livekitRooms.ts) and every token. Driven through the real lib/livekitRooms.ts against one fake LiveKit server behind
// safeShardFetch, which holds every room by the name it was given on the wire.
// =============================================================================

const server = vi.hoisted(() => ({
    rooms: new Map<string, string[]>(),
    deleted: [] as string[],
    removed: [] as Array<{ room: string; identity: string }>,
}));

vi.mock('../lib/ssrfGuard.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/ssrfGuard.js')>()),
    safeShardFetch: async (url: string, opts: { body?: string }) => {
        const method = url.split('/').pop();
        const body = JSON.parse(opts.body ?? '{}') as { name?: string; room?: string; identity?: string };
        const ok = (value: unknown) => ({ status: 200, body: JSON.stringify(value) });
        switch (method) {
            case 'CreateRoom':
                if (!server.rooms.has(body.name as string)) server.rooms.set(body.name as string, []);
                return ok({ name: body.name });
            case 'ListRooms':
                return ok({ rooms: [...server.rooms].map(([name, people]) => ({ name, numParticipants: people.length })) });
            case 'ListParticipants': {
                const people = server.rooms.get(body.room as string);
                if (!people) return { status: 404, body: '{}' };
                return ok({ participants: people.map((identity) => ({ identity })) });
            }
            case 'RemoveParticipant': {
                const people = server.rooms.get(body.room as string) ?? [];
                const at = people.indexOf(body.identity as string);
                if (at < 0) return { status: 404, body: '{}' };
                people.splice(at, 1);
                server.removed.push({ room: body.room as string, identity: body.identity as string });
                return ok({});
            }
            case 'DeleteRoom':
                server.deleted.push(body.room as string);
                server.rooms.delete(body.room as string);
                return ok({});
            default:
                throw new Error(`unexpected ${method}`);
        }
    },
}));

const lk = await import('../lib/livekitRooms');
const { liveKitRoomName, appRoomOf, liveKitRoomTag } = await import('../lib/livekitRoomName');

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
// Two names for one server: A's settings and B's (a subdomain under the same wildcard).
const A_URL = 'wss://voice.community.example';
const B_URL = 'wss://orgb.voice.community.example';
const SECRET = 'a-secret-long-enough-to-sign-with';

beforeEach(() => {
    server.rooms = new Map();
    server.deleted = [];
    server.removed = [];
});

describe('the room on LiveKit is the app\'s room behind its org\'s tag', () => {
    it('one app room is a different LiveKit room in each org; a name reads back only for its own org', () => {
        expect(liveKitRoomName(A, 'radio-dispatch')).not.toBe(liveKitRoomName(B, 'radio-dispatch'));
        expect(appRoomOf(A, liveKitRoomName(A, 'radio-dispatch'))).toBe('radio-dispatch');
        expect(appRoomOf(B, liveKitRoomName(A, 'radio-dispatch'))).toBeNull();
        expect(appRoomOf(A, 'radio-dispatch')).toBeNull();
        // The tag is a hash, never the org id itself (an allied caller on a joint operation reads the room's name).
        expect(liveKitRoomTag(A)).not.toContain(A);
        expect(liveKitRoomName(A, 'radio-dispatch')).not.toContain(A);
        expect(() => liveKitRoomName('', 'radio-dispatch')).toThrow();
    });
});

describe('two orgs on one LiveKit server share nothing', () => {
    it('each org\'s dispatch is its own room; each lists only its own, by the app\'s name', async () => {
        await lk.createRoom(A_URL, 'key-a', SECRET, { name: 'radio-dispatch', hostOrgId: A });
        await lk.createRoom(B_URL, 'key-b', SECRET, { name: 'radio-dispatch', hostOrgId: B });
        expect(server.rooms.size).toBe(2);
        server.rooms.get(liveKitRoomName(A, 'radio-dispatch'))?.push('7');
        expect(await lk.listRooms(A_URL, 'key-a', SECRET, { hostOrgId: A })).toEqual([{ name: 'radio-dispatch', numParticipants: 1 }]);
        expect(await lk.listRooms(B_URL, 'key-b', SECRET, { hostOrgId: B })).toEqual([{ name: 'radio-dispatch', numParticipants: 0 }]);
        expect(await lk.listParticipants(B_URL, 'key-b', SECRET, 'radio-dispatch', { hostOrgId: B })).toEqual([]);
    });

    it('B\'s reboot (its own rooms, deleted) leaves A\'s dispatch standing, and B removes nobody from A\'s room', async () => {
        await lk.createRoom(A_URL, 'key-a', SECRET, { name: 'radio-dispatch', hostOrgId: A });
        server.rooms.get(liveKitRoomName(A, 'radio-dispatch'))?.push('7');
        for (const room of await lk.listRooms(B_URL, 'key-b', SECRET, { hostOrgId: B })) {
            await lk.deleteRoom(B_URL, 'key-b', SECRET, room.name, { hostOrgId: B });
        }
        await lk.deleteRoom(B_URL, 'key-b', SECRET, 'radio-dispatch', { hostOrgId: B });
        expect(server.rooms.has(liveKitRoomName(A, 'radio-dispatch'))).toBe(true);
        expect(server.deleted).toEqual([liveKitRoomName(B, 'radio-dispatch')]);
        expect(await lk.removeParticipant(B_URL, 'key-b', SECRET, 'radio-dispatch', '7', { hostOrgId: B })).toBe('absent');
        expect(server.rooms.get(liveKitRoomName(A, 'radio-dispatch'))).toEqual(['7']);
        expect(await lk.removeParticipant(A_URL, 'key-a', SECRET, 'radio-dispatch', '7', { hostOrgId: A })).toBe('removed');
    });

    it('a call that names no org is refused before anything is sent', async () => {
        await expect(lk.listRooms(A_URL, 'key-a', SECRET, { hostOrgId: '' })).rejects.toThrow();
        await expect(lk.deleteRoom(A_URL, 'key-a', SECRET, 'radio-dispatch', { hostOrgId: '' })).rejects.toThrow();
        expect(server.deleted).toEqual([]);
    });
});
