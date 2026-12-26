// One ally host whose LiveKit hangs never takes every joint slot at sign-out. The joint nets are listed in host turns, one host
// holds at most two of the six slots at once, and a host whose list failed or ran out of time is not listed again in that read, so
// a healthy host's net is still read and its guest is out.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';
import { timeBudget } from './helpers/timeBudget';

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.unmock('../lib/db/commsCutSignal.js');
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { endSessionVoice, netCheckPlaces } = await import('../lib/commsCut');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const { cache } = await import('../lib/cache');
const { lk, fakeRooms: liveKitFake } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, seedWorld } = W;

const H = 'cccccccc-0000-4000-8000-0000000000c3';
// H's operations sort before ORG's OP_LIVE, so by operation id alone they would be listed first.
const HOP = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OP_ROOM = `op-radio-${OP_LIVE}`;
const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    h.audits = [];
});

function seedHost(nets: number): void {
    h.db.tables.organizations.push(W.org(H));
    h.db.tables.settings.push({ organization_id: H, key: 'radioConfig', value: { channelName: 'dispatch', url: 'wss://h-livekit.example', apiKey: 'h-key', apiSecret: 'h-secret' } });
    h.db.tables.operation_allied_orgs = [{ id: 100, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
    for (let n = 1; n <= nets; n++) {
        h.db.tables.operations.push({ id: HOP(n), organization_id: H, name: `H ${n}`, status: 'Active', owner_id: null, clearance_level: 0 });
        h.db.tables.operation_allied_orgs.push({ id: n, operation_id: HOP(n), organization_id: OTHER, accepted: true });
    }
}

/** Sign OTHER's member out while H's lists run to the time they were given, then fail as the real client's would. */
async function signOutWith(nets: number): Promise<{ stillOn: boolean; hostRooms: string[]; peakHost: number; honestLists: number; out: unknown }> {
    seedHost(nets);
    const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
    lk.seat('org-key', OP_ROOM, guest);
    const real = liveKitFake.listParticipants;
    const hostRooms: string[] = [];
    let inFlight = 0;
    let peakHost = 0;
    liveKitFake.listParticipants = async (url: string, key: string, secret: string, room: string, opts?: { timeoutMs?: number }) => {
        if (key !== 'h-key') return real(url, key, secret, room);
        hostRooms.push(room);
        peakHost = Math.max(peakHost, ++inFlight);
        try {
            await pause(opts?.timeoutMs ?? 60_000);
            throw Object.assign(new Error('LiveKit ListParticipants request failed.'), { failure: 'unreachable' });
        } finally {
            inFlight--;
        }
    };
    try {
        const out = await endSessionVoice(OTHER, M.otherMember, 'session_ended');
        return {
            stillOn: lk.in('org-key', OP_ROOM).includes(guest), hostRooms, peakHost,
            honestLists: lk.listed.filter(l => l.key === 'org-key' && l.room === OP_ROOM).length, out,
        };
    } finally {
        liveKitFake.listParticipants = real;
    }
}

describe('One host whose LiveKit hangs never holds every joint slot at sign-out', () => {
    it('six of H\'s nets sorting before ORG\'s: ORG\'s net is still listed, the guest is named and out', async () => {
        const r = await signOutWith(6);
        expect(r.out).toEqual({ cut: [OP_ROOM], unreached: [], unreadable: [] });
        expect(r.honestLists).toBe(1);
        expect(r.stillOn).toBe(false);
        // At most two of H's lists ran at once, and once they failed none of H's other nets was listed in this read.
        expect(r.peakHost).toBeLessThanOrEqual(2);
        expect(r.hostRooms.length).toBeLessThanOrEqual(2);
        expect(r.hostRooms).toEqual([`op-radio-${HOP(1)}`, `op-radio-${HOP(2)}`].slice(0, r.hostRooms.length));
    }, timeBudget(30_000));

    it('control: five of H\'s nets, as today: the guest is out of ORG\'s net', async () => {
        const r = await signOutWith(5);
        expect(r.out).toEqual({ cut: [OP_ROOM], unreached: [], unreadable: [] });
        expect(r.stillOn).toBe(false);
    }, timeBudget(30_000));
});
