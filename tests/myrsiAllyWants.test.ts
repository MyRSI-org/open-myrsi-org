// Which records of an ally's list are asked for, and when again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const w = vi.hoisted(() => ({ fake: null as unknown, blocked: false, list: { reports: [] as string[], warrants: [] as string[], bulletins: [] as string[] } }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); w.fake = fake;
    return { supabase: fake.supabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/common.js', async (real) => ({ ...(await real<object>()), moduleSwitchOf: async () => true }));
vi.mock('../lib/db/intelSources.js', async (real) => ({ ...(await real<object>()), feedHoldsBlock: async () => w.blocked }));
vi.mock('../lib/link/held.js', async (real) => ({ ...(await real<object>()), heldFrom: async () => ({ keys: new Set() }), deletedHere: async () => new Set() }));
vi.mock('../lib/link/withdrawn.js', async (real) => ({ ...(await real<object>()), closedAsWithdrawn: async () => ({ reports: new Set(), warrants: new Set(), bulletins: new Set() }) }));
vi.mock('../lib/myrsiAlly/store.js', async (real) => ({ ...(await real<object>()), theirList: async () => w.list }));
import { forgetAllyIntel, wantedRecords } from '../lib/myrsiAlly/intel';
import { KEPT_SIZE } from '../lib/link/projection';
import { forgetAllyOps, OP_KINDS, wantedOps } from '../lib/myrsiAlly/ops';
import type { AllyRow } from '../lib/myrsiAlly/store';

const A = 'a0000000-0000-4000-8000-0000000000a1', R = 'c0000000-0000-4000-8000-0000000000c1';
const ally = (inbound: number) => ({ id: A, status: 'Active', held_why: null, their_share: { reports: true }, inbound_max_clearance: inbound }) as unknown as AllyRow;
const asked = async (inbound = 1) => (await wantedRecords([ally(inbound)])).get(A)?.reports ?? [];
beforeEach(() => { (w.fake as FakePostgrest).reset(); forgetAllyIntel(); forgetAllyOps(); w.blocked = false; w.list = { reports: [R], warrants: [], bulletins: [] }; });

describe('what an ally lists and is not here', () => {
    it('is asked for once in a while, not with every call', async () => {
        expect(await asked()).toEqual([R]);
        expect(await asked()).toEqual([]);
    });
    it('and at once when a higher level is accepted', async () => {
        await asked(1);
        expect(await asked(2)).toEqual([R]);
        expect(await asked(2)).toEqual([]);
    });
    it('not while the ally is blocked as a source, and again once it is not, though its list is the same', async () => {
        w.blocked = true;
        expect(await asked()).toEqual([]);
        w.blocked = false;
        expect(await asked()).toEqual([R]);
    });
});

describe('an operation of an ally', () => {
    const OP = 'd0000000-0000-4000-8000-0000000000d1', ORG = '00000000-0000-4000-8000-000000000001';
    const host = { ...ally(0), channels: { operations: true }, their_share: { reports: true, operations: true } } as unknown as AllyRow;
    const list = (...ops: Array<{ op: string; version: number }>) => OP_KINDS.ops.file(host, { kind: 'ops', pair: A, ops } as never);
    const plan = (version: number) => OP_KINDS.op.file(host, { kind: 'op', pair: A, op: OP, version, snapshot: { name: 'Run', status: 'Scheduled' } } as never);
    it('taken back and shared again as it was is asked for at once', async () => {
        (w.fake as FakePostgrest).tables.alliance_peers = [{ id: A, organization_id: ORG, status: 'Active', channels: { operations: true } }];
        (w.fake as FakePostgrest).tables.mirrored_operations = [{ id: OP, organization_id: ORG, host_peer_id: A, version: 0, accepted: false, revoked_at: '2949-01-01', wanted_version: 0, snapshot: null }];
        await list({ op: OP, version: 7 });
        expect((await wantedOps([host])).get(A)).toEqual([OP]);
        expect((await wantedOps([host])).get(A)).toBeUndefined();
        await plan(7);
        await list();
        await list({ op: OP, version: 7 });
        expect((await wantedOps([host])).get(A)).toEqual([OP]);
    });
    it('our answer and our people wait while joint operations are off here or there, and are not lost', async () => {
        const off = { ...host, channels: { operations: false } } as AllyRow, offThere = { ...host, their_share: { reports: true, operations: false } } as unknown as AllyRow, mark = { ref: OP, payload: { yes: true } } as never;
        (w.fake as FakePostgrest).tables.mirrored_operations = [{ id: OP, organization_id: ORG, host_peer_id: A, version: 7, accepted: true, revoked_at: null, snapshot: { [KEPT_SIZE]: 10, name: 'Run', type: 'Mixed', status: 'Scheduled', clearanceLevel: 0, limitingMarkers: [] } }];
        for (const side of [off, offThere]) expect([await OP_KINDS.op_answer.collect(side, mark, 9_999), await OP_KINDS.op_people.collect(side, mark, 9_999)]).toEqual(['off', 'off']);
        expect([await OP_KINDS.op_answer.collect(host, mark, 9_999), await OP_KINDS.op_people.collect(host, mark, 9_999)]).toEqual([{ op: OP, yes: true }, { op: OP, people: [] }]);
    });
});
