// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';
import type { BoardNet } from '../types';

// =============================================================================
// A crew's net is a label checked through hearableNets, never a key and never a move.
//   - set: a standing or unit net the LEAD can hear, stored as its name; a net they cannot hear, and an operation's or
//     a request's net even when heard, refused in words with nothing written;
//   - read: the name only to a viewer who hears a net of that name, else "a net"; the connected count only to a comms
//     board viewer (comms:board's permission) who hears it, null when LiveKit could not be read;
//   - a crew stays open to anyone on duty: a joiner who cannot hear its net still joins.
// hearableNets (lib/db/commsHear.ts, pinned by the comms tests) is stood in for per viewer; LiveKit's rooms likewise.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeDutyDb,
    heard: new Map<number, BoardNet[]>(),
    rooms: null as null | Array<{ name: string; numParticipants: number }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/commsHear.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/commsHear')>()),
    hearableNets: async (_org: string, v: { id: number }) => ({ nets: h.heard.get(v.id) ?? [], client: false, manager: false, meta: null, startRoom: null }),
}));
vi.mock('../lib/radio.js', () => ({
    readLiveKitRooms: async () => (h.rooms ? { configured: true, source: 'live', asOf: new Date().toISOString(), rooms: h.rooms, occupancy: async () => [] } : { configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason: 'unreachable' }),
}));

const W = await import('./fixtures/dutyDb');
const { ORG, M, ROLE, PERMS, viewer } = W;
const { cache } = await import('../lib/cache');
const crews = await import('../lib/db/dutyCrews');
const { getDutyBoard } = await import('../lib/db/duty');
const { CREW_WORDS, CREW_NET_UNHEARD } = await import('../lib/dutyCrew');

const net = (over: Partial<BoardNet>): BoardNet => ({
    scope: 'standing', key: 'channel:med', carrier: 'livekit', room: 'radio-med', name: 'MED-NET', legacyName: null, purpose: null,
    frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null, ...over,
} as BoardNet);
const MED = net({});
const OP_NET = net({ scope: 'operation', key: null, room: 'radio-op-1', name: 'Op Net', operationId: 'op-1' });
const REQ_NET = net({ scope: 'request', key: null, room: 'radio-req-1', name: 'Request SR-1', requestId: 'SR-1' });
const crewRow = (id: string) => h.db.tables.duty_elements.find((e) => e.id === id)!;

async function crew(): Promise<string> {
    h.db.startShift(M.lead);
    const { elementId } = await crews.formCrew({ organizationId: ORG, userId: M.lead, callsign: 'Rescue 1' });
    return elementId;
}
const set = (elementId: string, netKey: unknown) => crews.setCrew({ organizationId: ORG, userId: M.lead, elementId, netKey, viewer: viewer(M.lead, PERMS.member) });
const crewOn = async (v: ReturnType<typeof viewer>, elementId: string) => (await getDutyBoard(ORG, v, { clientRoleId: ROLE.client })).elements!.find((e) => e.id === elementId)!;

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    h.heard = new Map();
    h.rooms = null;
    cache.clear();
});

describe('setting the net (the lead)', () => {
    it('a standing net the lead can hear is stored as its name', async () => {
        const elementId = await crew();
        h.heard.set(M.lead, [MED]);
        await set(elementId, 'channel:med');
        expect(crewRow(elementId).net).toBe('MED-NET');
    });

    it('a net the lead cannot hear is refused in words, nothing written', async () => {
        const elementId = await crew();
        h.heard.set(M.lead, []);
        await expect(set(elementId, 'channel:med')).rejects.toThrow(CREW_WORDS.netUnheard);
        expect(crewRow(elementId).net).toBeNull();
    });

    it("an operation's net or a request's net is refused even when the lead hears it", async () => {
        const elementId = await crew();
        h.heard.set(M.lead, [OP_NET, REQ_NET]);
        for (const key of ['operation:op-1', 'request:SR-1']) await expect(set(elementId, key)).rejects.toThrow(CREW_WORDS.netUnheard);
        // By name, too: an op net's name is not a key the lead can pick.
        await expect(set(elementId, 'Op Net')).rejects.toThrow(CREW_WORDS.netUnheard);
        expect(crewRow(elementId).net).toBeNull();
    });

    it('null clears it', async () => {
        const elementId = await crew();
        h.heard.set(M.lead, [MED]);
        await set(elementId, 'channel:med');
        await set(elementId, null);
        expect(crewRow(elementId).net).toBeNull();
    });
});

describe('reading the net (each viewer)', () => {
    it('a joiner who cannot hear it joins all the same, and reads "a net", never its name or a count', async () => {
        const elementId = await crew();
        h.heard.set(M.lead, [MED]);
        await set(elementId, 'channel:med');
        h.db.startShift(M.mate);
        await crews.joinCrew({ organizationId: ORG, userId: M.mate, elementId });
        h.rooms = [{ name: 'radio-med', numParticipants: 4 }];
        const seen = await crewOn(viewer(M.mate, PERMS.dispatcher), elementId);
        expect(seen.members).toHaveLength(2);
        expect(seen.net).toEqual({ name: CREW_NET_UNHEARD, heard: false });
    });

    it('a member who hears it reads the name, but no count without comms:board', async () => {
        const elementId = await crew();
        h.heard.set(M.lead, [MED]);
        await set(elementId, 'channel:med');
        h.rooms = [{ name: 'radio-med', numParticipants: 4 }];
        expect((await crewOn(viewer(M.lead, PERMS.member), elementId)).net).toEqual({ name: 'MED-NET', heard: true });
    });

    it("a comms board viewer who hears it reads the room's count; 0 when the room is not open; null when LiveKit could not be read", async () => {
        const elementId = await crew();
        h.heard.set(M.lead, [MED]);
        await set(elementId, 'channel:med');
        h.heard.set(M.officer, [MED]);
        const officer = viewer(M.officer, PERMS.dispatcher, ROLE.dispatcher);
        h.rooms = [{ name: 'radio-med', numParticipants: 4 }];
        expect((await crewOn(officer, elementId)).net).toEqual({ name: 'MED-NET', heard: true, connected: 4 });
        h.rooms = [];
        expect((await crewOn(officer, elementId)).net).toEqual({ name: 'MED-NET', heard: true, connected: 0 });
        h.rooms = null;
        expect((await crewOn(officer, elementId)).net).toEqual({ name: 'MED-NET', heard: true, connected: null });
    });

});
