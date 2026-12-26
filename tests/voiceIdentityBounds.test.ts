// A numeric identity past users.id's range on an operation's net (a hostile host's LiveKit can put one there) is an unnamed
// participant, never sent to the database, so radio status still reads that room. The EAM nets read's half (only in-range ids
// reach eam_reach_counts' p_on_net): tests/eamNetLabelsDraft.test.ts.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    sentPastRange: 0,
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
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { getRadioStatus } = await import('../lib/radio');
const { opNetIdentitiesForReader } = await import('../lib/db/opGuests');
const { getUserById } = await import('../lib/db/users');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, M, seedWorld } = W;

const INT4_MAX = 2_147_483_647;
const OP_ROOM = `op-radio-${OP_LIVE}`;
const FOREIGN = ['3000000000', '9999999999999999'];
const originalFrom = (h.db.client as unknown as { from: unknown }).from;

/** As Postgres: a users read naming an id past the integer range is refused (22003), whatever else it names. */
function usersReadsRefusePastRange(): void {
    const client = h.db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> };
    client.from = (table: string) => {
        const b = (originalFrom as (t: string) => Record<string, (...a: unknown[]) => unknown>).call(h.db.client, table);
        if (table !== 'users') return b;
        let pastRange = false;
        const realIn = b.in;
        b.in = (col: unknown, v: unknown) => {
            if (col === 'id' && Array.isArray(v) && v.some((x) => Number(x) > INT4_MAX)) pastRange = true;
            return realIn(col, v);
        };
        const realThen = b.then;
        b.then = (resolve: unknown, reject: unknown) => {
            if (pastRange) {
                h.sentPastRange++;
                return Promise.resolve({ data: null, error: { code: '22003', message: 'value "3000000000" is out of range for type integer' } })
                    .then(resolve as (v: unknown) => unknown, reject as (e: unknown) => unknown);
            }
            return realThen(resolve, reject);
        };
        return b;
    };
}

beforeEach(() => {
    (h.db.client as unknown as { from: unknown }).from = originalFrom;
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    h.sentPastRange = 0;
    usersReadsRefusePastRange();
});

describe('An identity past users.id\'s range on an operation net', () => {
    it('the identity reader names the member, leaves the others as they came, and sends no id past the range', async () => {
        const [read] = await opNetIdentitiesForReader(ORG, [{ operationId: OP_LIVE, identities: [String(M.onDuty), ...FOREIGN] }]);
        expect(read).toEqual([String(M.onDuty), ...FOREIGN]);
        expect(h.sentPastRange).toBe(0);
    });

    it('radio status reads the room: the member named, the others unnamed, no throw', async () => {
        lk.seat('org-key', OP_ROOM, String(M.onDuty), ...FOREIGN);
        const viewer = await getUserById(M.dispatcher, ORG);
        const read = await getRadioStatus(ORG, viewer!);
        if (!('source' in read) || read.source !== 'live') throw new Error(`expected a live read, got ${JSON.stringify(read)}`);
        const room = read.activeChannels.find((r) => r.roomName === OP_ROOM);
        expect(room?.participants).toEqual([String(M.onDuty), ...FOREIGN]);
        expect(h.sentPastRange).toBe(0);
    });
});
