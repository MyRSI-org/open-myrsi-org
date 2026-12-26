import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Government's structure guards answer the ONE 404 (recordGoneDenial; 404, "That is no longer available.", one audit record with
// fn, the org and numeric ids only) for another org's branch, a missing one and a value that is no id, never a cross-org record
// or a 500 in old words; reordering offices that names an office of another branch is the same 404 with nothing written; all
// ours reorders as today.
// =============================================================================

const h = vi.hoisted(() => ({
    // rows each table "contains", keyed by table
    rows: {} as Record<string, any[]>,
    updates: [] as Array<{ table: string; row: any; filters: Array<[string, unknown]> }>,
    maxInFlight: 0,
    inFlight: 0,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        let inIds: unknown[] | null = null;
        let pending: any = null;
        const rowsFor = () => {
            const src = h.rows[table] || [];
            return src.filter((r: any) =>
                filters.every(([c, v]) => r?.[c] === v) && (inIds === null || inIds.includes(r.id)));
        };
        const b: any = {
            select: () => b,
            eq: (c: string, v: unknown) => { filters.push([c, v]); return b; },
            is: (c: string, v: unknown) => { filters.push([c, v]); return b; },
            in: (_c: string, v: unknown[]) => { inIds = v; return b; },
            order: () => b, limit: () => b,
            update: (row: any) => { pending = row; return b; },
            maybeSingle: () => Promise.resolve({ data: rowsFor()[0] ?? null, error: null }),
            single: () => Promise.resolve({ data: rowsFor()[0] ?? null, error: null }),
            then: async (onF: any, onR: any) => {
                if (pending) {
                    h.inFlight++; h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
                    await new Promise(r => setTimeout(r, 1));
                    h.inFlight--;
                    h.updates.push({ table, row: pending, filters: [...filters] });
                    return Promise.resolve({ data: null, error: null }).then(onF, onR);
                }
                return Promise.resolve({ data: rowsFor(), count: rowsFor().length, error: null }).then(onF, onR);
            },
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error, message }: any) => { if (error) throw new Error(message); },
        safeFetch: async (_q: any, fb: any) => fb,
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { reorderGovernmentPositions, updateGovernmentPosition } = await import('../lib/db/government/structure');
const { RenderableDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

const ORG = 'org-1';
const OTHER = 'org-2';
const caught = async (p: Promise<unknown>): Promise<InstanceType<typeof RenderableDenial>> => {
    try { await p; } catch (e) { return e as InstanceType<typeof RenderableDenial>; }
    throw new Error('expected a refusal');
};
const isOneGone = (e: InstanceType<typeof RenderableDenial>, fields: Record<string, unknown>) => {
    expect(e).toBeInstanceOf(RenderableDenial);
    expect(e.httpStatus).toBe(404);
    expect(e.message).toBe(RECORD_GONE_WORDS);
    expect(e.auditEvent).toBe('authz.not_found.denied');
    expect(e.auditFields).toEqual({ organizationId: ORG, ...fields });
};

beforeEach(() => {
    h.rows = {
        government_branches: [{ id: 7, organization_id: ORG, archived_at: null }, { id: 8, organization_id: ORG, archived_at: null }, { id: 50, organization_id: OTHER, archived_at: null }],
        government_positions: [
            { id: 1, organization_id: ORG, branch_id: 7, archived_at: null },
            { id: 2, organization_id: ORG, branch_id: 7, archived_at: null },
            { id: 3, organization_id: ORG, branch_id: 8, archived_at: null },
        ],
    };
    h.updates = []; h.maxInFlight = 0; h.inFlight = 0;
});

describe('An office\'s branch that is not ours, or none, is the one 404', () => {
    it('updating an office into another org\'s branch, a missing one, or a value that is no id: the one 404 each, nothing written', async () => {
        isOneGone(await caught(updateGovernmentPosition(1, { branchId: 50 }, ORG)), { fn: 'updateGovernmentPosition', branchId: 50 });
        isOneGone(await caught(updateGovernmentPosition(1, { branchId: 999 }, ORG)), { fn: 'updateGovernmentPosition', branchId: 999 });
        isOneGone(await caught(updateGovernmentPosition(1, { branchId: 'abc' as unknown as number }, ORG)), { fn: 'updateGovernmentPosition' });
        expect(h.updates).toEqual([]);
    });
});

describe('Reordering offices', () => {
    it('naming an office of another branch: the one 404 with the branch, nothing written', async () => {
        isOneGone(await caught(reorderGovernmentPositions(7, [1, 3] as never, ORG, [1, 2])), { fn: 'reorderGovernmentPositions', branchId: 7 });
        expect(h.updates).toEqual([]);
    });

    it('another org\'s branch, or a missing one: the one 404, nothing written', async () => {
        isOneGone(await caught(reorderGovernmentPositions(50, [1, 2] as never, ORG, [1, 2])), { fn: 'reorderGovernmentPositions', branchId: 50 });
        isOneGone(await caught(reorderGovernmentPositions(999, [1, 2] as never, ORG, [1, 2])), { fn: 'reorderGovernmentPositions', branchId: 999 });
        expect(h.updates).toEqual([]);
    });

    it('all ours: reordered as today', async () => {
        await reorderGovernmentPositions(7, [2, 1] as never, ORG, [1, 2]);
        expect(h.updates.map((u) => [u.row.sort_order, u.filters.find(([c]) => c === 'id')?.[1]])).toEqual([[10, 2], [20, 1]]);
    });
});
