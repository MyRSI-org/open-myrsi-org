import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake } from './fixtures/m02Fake';

// =============================================================================
// The four split words, and an officer may pick each of them
// =============================================================================
// 041 lets operations.payout_mode hold `role` (By role weight).
//   - operation:set_payout_mode (lib/db/ops.ts setOperationPayoutMode), before it reads the operation;
//   - operation:create (createOperation's intake), before anything is inserted.
// Taking `role` out of SETTABLE_PAYOUT_MODES again turns the role writes red.

const h = vi.hoisted(() => ({ fake: null as unknown as M02Fake }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args?: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async () => ({ id: 1, name: 'Cmdr', organizationId: ORG }),
}));

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const OP = '10000000-0000-4000-8000-000000000001';
const ops = await import('../lib/db/ops');
const { cache } = await import('../lib/cache');
const { OPERATION_PAYOUT_MODES, SETTABLE_PAYOUT_MODES, payoutModeRefusedWords } = await import('../lib/operations/payoutModes');

const WORDS = 'Pick Even, By time, By role weight or Custom for how the take is split.';
const writes = () => h.fake.calls.filter((c) => c.verb !== 'select');
const reads = () => h.fake.calls.filter((c) => c.verb === 'select');

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    h.fake = makeM02Fake({
        operations: [{ id: OP, organization_id: ORG, is_joint: false, status: 'Planning', payout_mode: 'equal', settled_at: null }],
    });
});

describe('the database knows four words; an officer may pick all four', () => {
    it('By role weight is a word the column holds and one an officer may pick, in the pass\'s order', () => {
        expect(OPERATION_PAYOUT_MODES).toEqual(['equal', 'weighted', 'role', 'custom']);
        expect(SETTABLE_PAYOUT_MODES).toEqual(['equal', 'weighted', 'role', 'custom']);
        expect(payoutModeRefusedWords()).toBe(WORDS);
    });
});

describe('operation:set_payout_mode', () => {
    it.each([['by_rank'], ['Role'], [''], [7], [null], [{ mode: 'role' }]])('refuses %j in words, before it reads or writes anything', async (mode) => {
        await expect(ops.setOperationPayoutMode(OP, mode, 1, ORG)).rejects.toThrow(WORDS);
        expect(reads()).toEqual([]);
        expect(writes()).toEqual([]);
    });

    it.each([['equal'], ['weighted'], ['role'], ['custom']])('writes %s, pinned to the host org', async (mode) => {
        await ops.setOperationPayoutMode(OP, mode, 1, ORG);
        const update = writes().find((c) => c.table === 'operations' && c.verb === 'update');
        expect(update?.patch).toEqual({ payout_mode: mode });
        expect(update?.filters).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
        expect(h.fake.tables.operations[0].payout_mode).toBe(mode);
    });
});

describe('operation:create', () => {
    const base = { userId: 1, organizationId: ORG, name: 'OP LANTERN', type: 'PvE', description: 'Sweep.', clearanceLevel: 0 };

    it.each([['everyone-gets-a-ship'], ['ROLE'], [3]])('refuses the split %j in words, before anything is inserted', async (payoutMode) => {
        await expect(ops.createOperation({ ...base, payoutMode })).rejects.toThrow(WORDS);
        expect(writes()).toEqual([]);
    });

    it('writes a split an officer may pick (By role weight too), and no split leaves the column to its default', async () => {
        await ops.createOperation({ ...base, payoutMode: 'custom' });
        await ops.createOperation({ ...base, payoutMode: 'role' });
        await ops.createOperation({ ...base });
        const inserts = writes().filter((c) => c.table === 'operations' && c.verb === 'insert');
        expect(inserts).toHaveLength(3);
        expect(inserts[0].rows?.[0]).toMatchObject({ payout_mode: 'custom' });
        expect(inserts[1].rows?.[0]).toMatchObject({ payout_mode: 'role' });
        expect(inserts[2].rows?.[0]).not.toHaveProperty('payout_mode');
    });
});
