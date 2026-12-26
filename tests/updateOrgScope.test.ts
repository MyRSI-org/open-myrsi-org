import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * updateUnit/updateRank are by-id updates on enumerable integer ids. They must
 * fail closed without an organizationId and ALWAYS chain the org predicate,
 * matching their delete siblings — never a conditional org filter.
 */

const h = vi.hoisted(() => {
    const eqs: Array<[string, unknown]> = [];
    const chain = {
        update: () => chain,
        eq: (col: string, val: unknown) => { eqs.push([col, val]); return chain; },
        select: () => chain,
        single: () => Promise.resolve({ data: { id: 1 }, error: null }),
        // updateUnit reads its RETURNING row with maybeSingle (zero rows is the one 404, not a 500).
        maybeSingle: () => Promise.resolve({ data: { id: 1 }, error: null }),
        then: (res: (v: { data: unknown; error: null }) => void) => res({ data: { id: 1 }, error: null }),
    };
    return { eqs, supabase: { from: () => chain } };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: () => undefined,
    safeFetch: async () => ({}),
    broadcastToOrg: () => undefined,
    getSystemRoles: async () => ({}),
}));

import { updateUnit, updateRank } from '../lib/db/system';

beforeEach(() => { h.eqs.length = 0; });

describe('updateUnit / updateRank org scoping', () => {
    it('updateUnit throws without an organizationId', async () => {
        await expect(updateUnit({ id: 1, name: 'x' }, undefined)).rejects.toThrow(/organization/i);
    });

    it('updateRank throws without an organizationId', async () => {
        await expect(updateRank({ id: 1, name: 'x' }, undefined)).rejects.toThrow(/organization/i);
    });

    it('updateRank scopes the by-id update by id AND organization_id', async () => {
        await updateRank({ id: 7, name: 'x' }, 'org-1');
        expect(h.eqs).toContainEqual(['id', 7]);
        expect(h.eqs).toContainEqual(['organization_id', 'org-1']);
    });

    it('updateUnit scopes the by-id update by id AND organization_id', async () => {
        await updateUnit({ id: 9, name: 'x' }, 'org-2');
        expect(h.eqs).toContainEqual(['id', 9]);
        expect(h.eqs).toContainEqual(['organization_id', 'org-2']);
    });
});
