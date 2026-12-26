import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOpsFake, type OpsFake } from './fixtures/opsPostgrestFake';
import { SecurityDenial } from '../lib/errors';

// =============================================================================
// assertQmOperationInOrg compares the operation id as a uuid
// =============================================================================
// operations.id is a uuid. The assert used to take the id as a number and put it in the filter,
// which Postgres refuses (22P02) before reading a row, so every issuance that named an operation
// died here with "Failed to validate operation". The fake models the uuid column the same way: a
// filter value that is not a uuid resolves 22P02.

const h = vi.hoisted(() => ({ fake: null as unknown as OpsFake }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        channel: () => h.fake.client.channel(),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (error) throw new Error(message);
    },
}));

const { assertQmOperationInOrg } = await import('../lib/db/quartermaster');

const ORG = 'org-a';
const OTHER = 'org-b';
const OURS = '0c0c0c0c-0000-4000-8000-000000000001';
const THEIRS = '0c0c0c0c-0000-4000-8000-000000000002';

beforeEach(() => {
    h.fake = makeOpsFake({
        operations: [
            { id: OURS, organization_id: ORG, status: 'Active' },
            { id: THEIRS, organization_id: OTHER, status: 'Active' },
        ],
    });
});

const opReads = () => h.fake.state.calls.filter((c) => c.table === 'operations');

describe('assertQmOperationInOrg', () => {
    it("passes this org's operation, named by its uuid, with one org-scoped read", async () => {
        await expect(assertQmOperationInOrg(ORG, OURS)).resolves.toBeUndefined();
        expect(opReads()).toHaveLength(1);
        expect(opReads()[0].filters).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: OURS },
            { op: 'eq', col: 'organization_id', val: ORG },
        ]));
    });

    it("refuses another org's operation", async () => {
        const err = await assertQmOperationInOrg(ORG, THEIRS).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).message).toBe('Operation does not belong to this organization.');
        expect((err as SecurityDenial).auditFields).toEqual({ organizationId: ORG, operationId: THEIRS });
    });

    it.each([
        ['a number (the old shape)', 7],
        ['a numeric string', '7'],
        ['a filter-shaped string', `${OURS},organization_id.eq.${OTHER}`],
        ['an object', { id: OURS }],
    ])('refuses %s without reading, and audits no client text', async (_label, id) => {
        const err = await assertQmOperationInOrg(ORG, id).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).message).toBe('Operation does not belong to this organization.');
        expect((err as SecurityDenial).auditFields).toEqual({ organizationId: ORG, operationId: null });
        expect(opReads()).toHaveLength(0);
    });

    it('no operation named: nothing to check', async () => {
        await expect(assertQmOperationInOrg(ORG, null)).resolves.toBeUndefined();
        await expect(assertQmOperationInOrg(ORG, undefined)).resolves.toBeUndefined();
        expect(opReads()).toHaveLength(0);
    });

    it('fails closed without an org', async () => {
        await expect(assertQmOperationInOrg(undefined as unknown as string, OURS)).rejects.toThrow('organizationId is required');
        expect(opReads()).toHaveLength(0);
    });
});
