// The server's LiveKit RoomService as a world: `vi.mock('./lib/livekitRooms.js', async () => (await
// import('./fixtures/fakeLiveKitRooms')).fakeRooms)`. A project is its API key: two orgs handed the same key share a
// project, so a room name can be another org's, which is exactly what a net check must never touch. Nothing here dials
// anything. What a test reads: who is in each room now, every removal asked for and every one that landed.

export interface FakePerson { identity: string; name?: string; listen?: 'talk' | 'monitor'; joinedAtMs?: number }

const roomKey = (key: string, room: string): string => `${key}|${room}`;

export const lk = {
    /** `${apiKey}|${room}` → who is in it. A room with nobody listed but present here still exists. */
    rooms: new Map<string, FakePerson[]>(),
    /** API keys whose LiveKit answers nothing. */
    down: new Set<string>(),
    /** API keys whose LiveKit lists but will not remove. */
    wontRemove: new Set<string>(),
    /** Every RemoveParticipant asked for, landed or not. */
    tried: [] as Array<{ key: string; room: string; identity: string }>,
    /** Every removal that landed. */
    removed: [] as Array<{ key: string; room: string; identity: string }>,
    deleted: [] as Array<{ key: string; room: string }>,
    /** Removals in flight now, and the most there ever were. */
    inFlight: 0,
    peakInFlight: 0,
    /** Run at each ListRooms: a test moves its clock here, or holds a removal open. */
    onListRooms: null as null | ((key: string) => void),
    removeGate: null as null | Promise<void>,
    /** API keys whose removals wait on their own gate (one LiveKit that hangs, the others not). */
    removeGateFor: new Map<string, Promise<void>>(),
    /** What ListRooms says of each room's count: its people, 0 whatever, or no count at all (null). */
    countAs: 'people' as 'people' | 'zero' | 'none',
    /** Every ListParticipants asked for, by room. */
    listed: [] as Array<{ key: string; room: string }>,
    /** The order ListRooms gives the rooms in (null: as seated). LiveKit promises none. */
    orderRooms: null as null | ((names: string[]) => string[]),
    /** How many ListParticipants answer after each ListRooms (null: all); the rest fail, as a slow LiveKit's would. */
    listLimit: null as null | number,
    listsSinceListRooms: 0,
    /** `${apiKey}|${room}` → how many more of that room's ListParticipants fail (one room LiveKit will not list for a while). */
    failLists: new Map<string, number>(),
    reset(): void {
        this.rooms = new Map();
        this.down = new Set();
        this.wontRemove = new Set();
        this.tried = [];
        this.removed = [];
        this.deleted = [];
        this.inFlight = 0;
        this.peakInFlight = 0;
        this.onListRooms = null;
        this.removeGate = null;
        this.removeGateFor = new Map();
        this.countAs = 'people';
        this.listed = [];
        this.orderRooms = null;
        this.listLimit = null;
        this.listsSinceListRooms = 0;
        this.failLists = new Map();
    },
    /** Put these people in this room on this project. */
    seat(key: string, room: string, ...identities: Array<string | FakePerson>): void {
        const people = identities.map((p) => (typeof p === 'string' ? { identity: p } : p));
        this.rooms.set(roomKey(key, room), [...(this.rooms.get(roomKey(key, room)) ?? []), ...people]);
    },
    /** Who LiveKit says is in this room now. */
    in(key: string, room: string): string[] {
        return (this.rooms.get(roomKey(key, room)) ?? []).map((p) => p.identity);
    },
};

const unreachable = (method: string): Error => Object.assign(new Error(`LiveKit ${method} request failed.`), { failure: 'unreachable' });

export const fakeRooms = {
    createRoom: async (): Promise<void> => undefined,
    updateParticipant: async (): Promise<void> => undefined,
    listRooms: async (_url: string, key: string): Promise<Array<{ name: string; numParticipants: number | null }>> => {
        lk.onListRooms?.(key);
        lk.listsSinceListRooms = 0;
        if (lk.down.has(key)) throw unreachable('ListRooms');
        const out: Array<{ name: string; numParticipants: number | null }> = [];
        for (const [k, people] of lk.rooms) {
            const at = k.indexOf('|');
            const count = lk.countAs === 'zero' ? 0 : lk.countAs === 'none' ? null : people.length;
            if (k.slice(0, at) === key) out.push({ name: k.slice(at + 1), numParticipants: count });
        }
        if (!lk.orderRooms) return out;
        const byName = new Map(out.map((r) => [r.name, r]));
        return lk.orderRooms(out.map((r) => r.name)).flatMap((name) => byName.get(name) ?? []);
    },
    listParticipants: async (_url: string, key: string, _secret: string, room: string): Promise<FakePerson[]> => {
        lk.listed.push({ key, room });
        if (lk.down.has(key)) throw unreachable('ListParticipants');
        if (lk.listLimit !== null && ++lk.listsSinceListRooms > lk.listLimit) throw unreachable('ListParticipants');
        const failing = lk.failLists.get(roomKey(key, room)) ?? 0;
        if (failing > 0) {
            lk.failLists.set(roomKey(key, room), failing - 1);
            throw unreachable('ListParticipants');
        }
        const people = lk.rooms.get(roomKey(key, room));
        if (!people) throw Object.assign(new Error('LiveKit ListParticipants returned 404.'), { status: 404 });
        return [...people];
    },
    removeParticipant: async (_url: string, key: string, _secret: string, room: string, identity: string): Promise<'removed' | 'absent'> => {
        lk.tried.push({ key, room, identity });
        lk.inFlight++;
        lk.peakInFlight = Math.max(lk.peakInFlight, lk.inFlight);
        try {
            if (lk.removeGate) await lk.removeGate;
            const gate = lk.removeGateFor.get(key);
            if (gate) await gate;
            if (lk.down.has(key) || lk.wontRemove.has(key)) throw unreachable('RemoveParticipant');
            const people = lk.rooms.get(roomKey(key, room)) ?? [];
            const at = people.findIndex((p) => p.identity === identity);
            if (at < 0) return 'absent';
            people.splice(at, 1);
            lk.removed.push({ key, room, identity });
            return 'removed';
        } finally {
            lk.inFlight--;
        }
    },
    deleteRoom: async (_url: string, key: string, _secret: string, room: string): Promise<void> => {
        lk.deleted.push({ key, room });
    },
};
