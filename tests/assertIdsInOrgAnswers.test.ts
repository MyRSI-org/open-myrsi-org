import { describe, it, expect, beforeEach, vi } from 'vitest';

// A list of client-sent ids through one real caller (fleet's group reorder, lib/db/fleet.ts reorderFleetGroups): another
// org's id and an id that exists nowhere both answer the ONE 404 (recordGoneDenial: its words, 404, one audit record of ids
// only); a read that failed is a plain failure in our words, never a denial and never audited; all ours writes as today.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    updates: [] as Array<{ table: string; row: unknown; filters: Array<[string, unknown]> }>,
    failRead: false,
    reads: 0,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        let inIds: unknown[] | null = null;
        let pending: unknown = null;
        const rowsFor = () => (h.rows[table] || [])
            .filter((r) => filters.every(([c, v]) => r[c] === v) && (inIds === null || inIds.includes(r.id)));
        const b: Record<string, unknown> = {
            select: () => b,
            eq: (c: string, v: unknown) => { filters.push([c, v]); return b; },
            in: (_c: string, v: unknown[]) => { inIds = v; return b; },
            update: (row: unknown) => { pending = row; return b; },
            then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => {
                if (pending) {
                    h.updates.push({ table, row: pending, filters: [...filters] });
                    return Promise.resolve({ data: null, error: null }).then(onF, onR);
                }
                h.reads += 1;
                if (h.failRead) return Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(onF, onR);
                return Promise.resolve({ data: rowsFor(), error: null }).then(onF, onR);
            },
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { reorderFleetGroups } = await import('../lib/db/fleet');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');
const { assertIdsInOrg } = await import('../lib/db/assertIds');

const ORG = 'org-a';
const OTHER = 'org-b';

async function caught(p: Promise<unknown>): Promise<unknown> {
    try { await p; } catch (e) { return e; }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    h.updates = [];
    h.failRead = false;
    h.reads = 0;
    h.rows = { fleet_groups: [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }, { id: 9, organization_id: OTHER }] };
});

describe('a list of ids naming a record that is not ours answers the one 404', () => {
    it("another org's id: 404, the words, one audit record of ids only, nothing written", async () => {
        const e = await caught(reorderFleetGroups([1, 9], ORG));
        expect(e).toBeInstanceOf(RenderableDenial);
        const d = e as InstanceType<typeof RenderableDenial>;
        expect(d.httpStatus).toBe(404);
        expect(d.message).toBe(RECORD_GONE_WORDS);
        expect(d.auditEvent).toBe('authz.not_found.denied');
        expect(d.auditFields).toEqual({ organizationId: ORG, fn: 'reorderFleetGroups', fleetGroupId: 9 });
        expect(h.updates).toEqual([]);
    });

    it('an id that exists nowhere: the same answer, word for word', async () => {
        const e = await caught(reorderFleetGroups([1, 77], ORG)) as InstanceType<typeof RenderableDenial>;
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.httpStatus).toBe(404);
        expect(e.message).toBe(RECORD_GONE_WORDS);
        expect(e.auditFields).toEqual({ organizationId: ORG, fn: 'reorderFleetGroups', fleetGroupId: 77 });
        expect(h.updates).toEqual([]);
    });

    it('the read failing: a plain failure in our words, no denial, no audit record, nothing written', async () => {
        h.failRead = true;
        const e = await caught(reorderFleetGroups([1, 2], ORG)) as Error;
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(e.message).toBe('Could not check those records. Try again.');
        expect(e.message).not.toMatch(/statement|timeout|57014/);
        expect(h.updates).toEqual([]);
    });

    it('An id past an integer column\'s range is no id; the one 404 with no value in the record, no read', async () => {
        const e = await caught(assertIdsInOrg('users', [2_147_483_648], ORG, { fn: 'probe', message: 'x', field: 'userId' })) as InstanceType<typeof RenderableDenial>;
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.httpStatus).toBe(404);
        expect(e.message).toBe(RECORD_GONE_WORDS);
        expect(e.auditFields).toEqual({ organizationId: ORG, fn: 'probe' });
        const f = await caught(reorderFleetGroups([1, 2_147_483_648], ORG)) as InstanceType<typeof RenderableDenial>;
        expect(f.httpStatus).toBe(404);
        expect(f.auditFields).toEqual({ organizationId: ORG, fn: 'reorderFleetGroups' });
        expect(h.reads).toBe(0);
        expect(h.updates).toEqual([]);
        // The largest integer id is still read, and one of a bigint table past it is too.
        h.rows.users = [{ id: 2_147_483_647, organization_id: ORG }];
        await expect(assertIdsInOrg('users', [2_147_483_647], ORG, { fn: 'probe', message: 'x', field: 'userId' })).resolves.toEqual([2_147_483_647]);
        h.rows.government_branches = [{ id: 2_147_483_648, organization_id: ORG }];
        await expect(assertIdsInOrg('government_branches', [2_147_483_648], ORG, { fn: 'probe', message: 'x', field: 'branchId' })).resolves.toEqual([2_147_483_648]);
    });

    it('all ours: written as today', async () => {
        await reorderFleetGroups([2, 1], ORG);
        expect(h.updates.map((u) => [u.row, u.filters])).toEqual([
            [{ sort_order: 10 }, [['id', 2], ['organization_id', ORG]]],
            [{ sort_order: 20 }, [['id', 1], ['organization_id', ORG]]],
        ]);
    });
});
