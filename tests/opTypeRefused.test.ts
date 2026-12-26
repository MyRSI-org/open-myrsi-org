import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake } from './fixtures/m02Fake';

// =============================================================================
// The Operations sweep: an operation's type is one of the six the database holds. A type outside them ("Mining", say)
// is refused in words before anything is written, on the create and on the order's edit, never the database's 500
// "Failed to create operation".
// =============================================================================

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

const WORDS = 'Pick PvP, PvE, Mixed, Non-Combat, Training or Social for the type.';
const writes = () => h.fake.calls.filter((c) => c.verb !== 'select');
const base = { userId: 1, organizationId: ORG, name: 'OP LANTERN', type: 'PvE', description: 'Sweep.', clearanceLevel: 0 };

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    h.fake = makeM02Fake({
        operations: [{ id: OP, organization_id: ORG, is_joint: false, status: 'Planning', type: 'PvE', payout_mode: 'equal', settled_at: null }],
    });
});

describe('operation:create', () => {
    it.each([['Mining'], ['pve'], [''], [7], [undefined]])('refuses the type %j in words, before anything is inserted', async (type) => {
        await expect(ops.createOperation({ ...base, type } as never)).rejects.toThrow(WORDS);
        expect(writes()).toEqual([]);
        expect(ops.OPERATION_TYPE_REFUSED_WORDS).toBe(WORDS);
    });

    it.each([['PvP'], ['Non-Combat'], ['Social']])('writes the type %s', async (type) => {
        await ops.createOperation({ ...base, type });
        const insert = writes().find((c) => c.table === 'operations' && c.verb === 'insert');
        expect(insert?.rows?.[0]).toMatchObject({ type });
    });
});

describe('operation:update (the order)', () => {
    it('refuses a type outside the six in words and writes nothing', async () => {
        await expect(ops.updateOperationDetails(OP, { type: 'Mining' } as never, 1, ORG)).rejects.toThrow(WORDS);
        expect(writes()).toEqual([]);
        expect(h.fake.tables.operations[0].type).toBe('PvE');
    });

    it('writes one of the six', async () => {
        await ops.updateOperationDetails(OP, { type: 'Training' } as never, 1, ORG);
        expect(h.fake.tables.operations[0].type).toBe('Training');
    });
});
