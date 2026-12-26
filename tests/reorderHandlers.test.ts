import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * The handler half. reorderCaps.test.ts pins the primitives; these prove the four
 * handlers actually USE them — a cap nothing calls is not a cap.
 */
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

const { reorderFleetGroups, reorderGroupShips } = await import('../lib/db/fleet');
const { reorderGovernmentBranches, reorderGovernmentPositions } = await import('../lib/db/government/structure');
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const OTHER = 'org-2';
const denial = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { return e as any; }
    return null;
};
const mkRows = (table: string, ids: number[], extra: Record<string, unknown> = {}) => {
    h.rows[table] = ids.map(id => ({ id, organization_id: ORG, archived_at: null, ...extra }));
};
/** The government reorders take the order the client loaded; here, the live order the rows hold now. */
const liveBase = (table: string, branchId?: number | null) => (h.rows[table] || [])
    .filter((r: any) => r.organization_id === ORG && r.archived_at == null && (branchId === undefined || r.branch_id === branchId))
    .map((r: any) => r.id);

beforeEach(() => {
    h.rows = {}; h.updates = []; h.maxInFlight = 0; h.inFlight = 0;
    mkRows('fleet_groups', [1, 2, 3, 7]);   // 7 is the group the ship-reorder cases target
    mkRows('government_branches', [1, 2, 3, 7]);   // 7 is the branch the position cases target
    mkRows('government_positions', [1, 2, 3], { branch_id: 7 });
    mkRows('fleet_group_ships', [1, 2, 3], { fleet_group_id: 7 });
});

const CASES: Array<[string, (ids: unknown, org: string) => Promise<unknown>, string]> = [
    ['reorderFleetGroups', (ids, org) => reorderFleetGroups(ids as never, org), 'fleet_groups'],
    ['reorderGovernmentBranches', (ids, org) => reorderGovernmentBranches(ids as never, org, liveBase('government_branches')), 'government_branches'],
    ['reorderGovernmentPositions', (ids, org) => reorderGovernmentPositions(7, ids as never, org, liveBase('government_positions', 7)), 'government_positions'],
    ['reorderGroupShips', (ids, org) => reorderGroupShips(7, ids as never, org), 'fleet_group_ships'],
];

describe.each(CASES)('holds %s', (name, call, table) => {
    it('refuses an over-long list rather than fanning out one UPDATE per element', async () => {
        // fleet_group_ships carries a deliberately larger bound, so overshoot it.
        const n = table === 'fleet_group_ships' ? 1001 : 201;
        const err = await denial(() => call(Array.from({ length: n }, (_, i) => i + 1), ORG));
        expect(err).toBeInstanceOf(Error);
        expect(String(err.message)).toMatch(/cannot reorder more than/);
        expect(h.updates, 'nothing may be written when the list is refused').toEqual([]);
    });

    it('refuses duplicates and non-ids', async () => {
        for (const bad of [[1, 1, 2], ['1', 2], [1, -2]]) {
            h.updates = [];
            const err = await denial(() => call(bad, ORG));
            expect(err, `${JSON.stringify(bad)} must be refused`).toBeInstanceOf(Error);
            expect(h.updates).toEqual([]);
        }
    });

    it('refuses a non-array payload', async () => {
        for (const bad of [undefined, null, 'x', 7, {}]) {
            h.updates = [];
            expect(await denial(() => call(bad, ORG))).toBeInstanceOf(Error);
            expect(h.updates).toEqual([]);
        }
    });

    it('fails CLOSED with no organizationId', async () => {
        const err = await denial(() => call([1, 2], ''));
        expect(String(err.message)).toMatch(/organizationId is required/);
        expect(h.updates).toEqual([]);
    });

    it('DENIES an id that is not a member, instead of silently partial-writing it', async () => {
        // The scoped UPDATE would simply no-op on a foreign id, leaving the caller's
        // order applied to some rows and not others, with no error.
        const err = await denial(() => call([1, 2, 999], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.updates, 'a denial must happen BEFORE any write').toEqual([]);
    });

    it('applies a legitimate reorder, one UPDATE per id, in order', async () => {
        // A government reorder names every live sibling (a partial order is refused STALE_LIST).
        if (table === 'government_branches') mkRows(table, [1, 2, 3]);
        await call([3, 1, 2], ORG);
        expect(h.updates).toHaveLength(3);
        expect(h.updates.map(u => u.row.sort_order)).toEqual([10, 20, 30]);
    });

    it('bounds concurrency — an unbounded Promise.all is the DoS', async () => {
        const n = table === 'fleet_group_ships' ? 60 : 60;
        mkRows(table, Array.from({ length: n }, (_, i) => i + 1),
            table === 'government_positions' ? { branch_id: 7 } : table === 'fleet_group_ships' ? { fleet_group_id: 7 } : {});
        await call(Array.from({ length: n }, (_, i) => i + 1), ORG);
        expect(h.updates).toHaveLength(n);
        expect(h.maxInFlight, 'fan-out must stay bounded regardless of list length').toBeLessThanOrEqual(8);
    });
});

describe('cross-org membership is proven, not assumed', () => {
    it('reorderFleetGroups denies another org\'s group ids', async () => {
        h.rows['fleet_groups'] = [{ id: 1, organization_id: OTHER }];
        expect(await denial(() => reorderFleetGroups([1] as never, ORG))).toBeInstanceOf(SecurityDenial);
        expect(h.updates).toEqual([]);
    });

    it('reorderGroupShips denies a group that is not in the caller org', async () => {
        h.rows['fleet_groups'] = [{ id: 7, organization_id: OTHER }];
        const err = await denial(() => reorderGroupShips(7, [1] as never, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.updates).toEqual([]);
    });

    it('reorderGovernmentPositions denies assignments from a DIFFERENT branch', async () => {
        // The SELECT predicate must match the UPDATE's exactly, or a position could
        // be reordered across branches while the scoped write silently no-ops.
        mkRows('government_positions', [1, 2], { branch_id: 99 });
        const err = await denial(() => reorderGovernmentPositions(7, [1, 2] as never, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.updates).toEqual([]);
    });

    it('reorderGovernmentPositions treats a non-id branchId as the unassigned pool', async () => {
        // `!== null` used to accept undefined/NaN as a real branch id.
        mkRows('government_positions', [1, 2], { branch_id: null });
        await reorderGovernmentPositions(undefined as never, [1, 2] as never, ORG, liveBase('government_positions', null));
        expect(h.updates).toHaveLength(2);
        expect(h.updates[0].filters).toContainEqual(['branch_id', null]);
    });
});
