import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Quartermaster bulk paths — "non-empty" was the entire validation
// =============================================================================
// The tenant-scope read that follows is built from the DISTINCT ids, so a caller
// sending 200,000 lines that all name ONE in-org inventory row produced a
// single-element .in(), passed every gate, and handed the whole array to a plpgsql
// proc that loops `FOR v_line IN jsonb_array_elements` taking a row lock per
// iteration. The only real ceiling was the 10mb authed body cap — roughly 300k
// lines.
//
// The row lock is on the attacker's OWN org's row, so the harm is not cross-tenant
// writes: it is connection and CPU contention on the service-role pool that every
// tenant shares.
//
// The repo already had the convention — BULK_ACTION_MAX = 100 (lib/db/users.ts),
// MAX_IMPORT_BATCH_SIZE = 100 (lib/db/system.ts). This path just never followed it.

const h = vi.hoisted(() => ({ rpcCalls: [] as any[], inventory: [] as any[], issuances: [] as any[], users: [] as any[] }));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, any]> = [];
        const rowsFor = () => {
            const src = table === 'quartermaster_inventory' ? h.inventory
                : table === 'quartermaster_issuances' ? h.issuances
                : table === 'users' ? h.users : [];
            return src.filter((r: any) => filters.every(([c, v]) => Array.isArray(v) ? v.includes(r?.[c]) : r?.[c] === v));
        };
        const builder: any = {
            select: () => builder,
            eq: (c: string, v: any) => { filters.push([c, v]); return builder; },
            in: (c: string, v: any[]) => { filters.push([c, v]); return builder; },
            is: () => builder,
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => Promise.resolve({ data: rowsFor()[0] ?? null, error: null }),
            single: () => Promise.resolve({ data: rowsFor()[0] ?? null, error: null }),
            then: (onF: any, onR: any) => Promise.resolve({ data: rowsFor(), error: null }).then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: {
            from: (t: string) => makeBuilder(t),
            rpc: (name: string, args: any) => { h.rpcCalls.push({ name, args }); return Promise.resolve({ data: [1], error: null }); },
        },
        handleSupabaseError: ({ error, message }: any) => { if (error) throw new Error(message); },
        safeFetch: async (_q: any, fb: any) => fb,
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { issueDirectBulk, returnIssuanceBulk } = await import('../lib/db/quartermaster');

const ORG = 'org-1';
const ACTOR = 9;

beforeEach(() => {
    h.rpcCalls = [];
    h.inventory = [{ id: 1, organization_id: ORG }];
    h.issuances = [{ id: 1, organization_id: ORG }];
    h.users = [{ id: 2, organization_id: ORG }];
});

const lines = (n: number, inventoryId = 1) => Array.from({ length: n }, () => ({ inventoryId, quantity: 1 }));
const retLines = (n: number, issuanceId = 1) => Array.from({ length: n }, () => ({ issuanceId, returnedQuantity: 1 }));

describe('issueDirectBulk', () => {
    it('REJECTS an oversized kit and never reaches the proc', async () => {
        await expect(issueDirectBulk(ORG, ACTOR, { issuedToUserId: 2, lines: lines(101) } as any))
            .rejects.toThrow(/at most 100 lines/i);
        expect(h.rpcCalls).toEqual([]);
    });

    it('REJECTS the repeat-one-id shape specifically — the org check cannot see it', async () => {
        // 50,000 lines naming ONE in-org row: the .in() is a single element, so
        // every tenant gate passes. This is the exact attack.
        await expect(issueDirectBulk(ORG, ACTOR, { issuedToUserId: 2, lines: lines(50_000, 1) } as any))
            .rejects.toThrow(/at most 100 lines/i);
        expect(h.rpcCalls).toEqual([]);
    });

    it('REJECTS empty and non-array', async () => {
        await expect(issueDirectBulk(ORG, ACTOR, { issuedToUserId: 2, lines: [] } as any))
            .rejects.toThrow(/at least one line/i);
        await expect(issueDirectBulk(ORG, ACTOR, { issuedToUserId: 2, lines: 'nope' } as any))
            .rejects.toThrow(/at least one line/i);
    });

    it('ACCEPTS a kit at the bound', async () => {
        await issueDirectBulk(ORG, ACTOR, { issuedToUserId: 2, lines: lines(100) } as any);
        expect(h.rpcCalls).toHaveLength(1);
        expect(h.rpcCalls[0].name).toBe('qm_issue_bulk');
        expect(h.rpcCalls[0].args.p_lines).toHaveLength(100);
    });

    it('still enforces tenant scope on the inventory ids', async () => {
        h.inventory = [];
        await expect(issueDirectBulk(ORG, ACTOR, { issuedToUserId: 2, lines: lines(1, 42) } as any))
            .rejects.toThrow(/not found in this org/i);
        expect(h.rpcCalls).toEqual([]);
    });
});

describe('returnIssuanceBulk', () => {
    it('REJECTS an oversized return and never reaches the proc', async () => {
        await expect(returnIssuanceBulk(ORG, ACTOR, { lines: retLines(101) } as any))
            .rejects.toThrow('Close at most 100 issuances at once. 101 are chosen.');
        expect(h.rpcCalls).toEqual([]);
    });

    it('REJECTS empty and non-array', async () => {
        await expect(returnIssuanceBulk(ORG, ACTOR, { lines: [] } as any)).rejects.toThrow('Choose at least one issuance to close.');
        await expect(returnIssuanceBulk(ORG, ACTOR, { lines: null } as any)).rejects.toThrow('Choose at least one issuance to close.');
    });

    it('ACCEPTS a return at the bound', async () => {
        await returnIssuanceBulk(ORG, ACTOR, { lines: retLines(100) } as any);
        expect(h.rpcCalls).toHaveLength(1);
    });
});
