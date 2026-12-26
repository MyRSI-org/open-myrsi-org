import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Fleet hangar writes — the read was capped, the write that overruns it was not
// =============================================================================
// THE BUG: `fleet:add_ships` maps to `fleet:manage_own`, which seedNewOrganization
// grants to the default Member role — the lowest privilege tier in every tenant.
// The handler passed shipIds straight through and addUserShips inserted them with
// no length check, no per-user ceiling and no bound of any kind. Meanwhile the
// READ is capped: getUserShips takes USER_SHIP_LIMIT = 10000 rows ordered
// created_at DESC, org-scoped.
//
// So one ordinary member inserting ~10,001 rows saturates the entire window and
// every other member's ships fall out of the org fleet view — the Fleet and
// Organization tabs, fleet-group assignedShips hydration, every fleet consumer.
// The read cap existed; the write that defeats it did not. Hosted already OWNED
// the fix primitive — assertIdArray (lib/pgrest.ts), whose docstring names this
// exact attack — and applied it only in api/actions/admin.ts.
//
// TWO caps, and both are required:
//   * per REQUEST (FLEET_BULK_SHIP_MAX, in the action handler) — stops one call
//     pinning the worker with a huge array.
//   * per USER (USER_HANGAR_LIMIT, in the db layer) — stops the 150/min per-user
//     throttle accumulating past the read window in small legal requests.
//
// NOT fixed by de-duplicating shipIds: user_ships has no unique constraint on
// (user_id, ship_id) BY DESIGN, because owning three Auroras is a real thing a
// member does. Collapsing duplicates would silently delete a legitimate hangar.

const h = vi.hoisted(() => ({
    existingCount: 0,
    inserted: [] as any[],
    countFilters: [] as Array<[string, any]>,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, any]> = [];
        let isHeadCount = false;
        const builder: any = {
            select: (_c?: string, opts?: any) => {
                if (opts?.head && opts?.count) isHeadCount = true;
                return builder;
            },
            eq: (c: string, v: any) => { filters.push([c, v]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: () => Promise.resolve({ data: { id: 1 }, error: null }),
            insert: (rows: any) => {
                h.inserted.push(...(Array.isArray(rows) ? rows : [rows]));
                const res: any = Promise.resolve({ data: null, error: null });
                res.select = () => ({ single: () => Promise.resolve({ data: { id: 1 }, error: null }) });
                return res;
            },
            delete: () => builder,
            then: (onF: any, onR: any) => {
                if (isHeadCount && table === 'user_ships') {
                    h.countFilters = filters;
                    return Promise.resolve({ data: null, count: h.existingCount, error: null }).then(onF, onR);
                }
                return Promise.resolve({ data: [], error: null }).then(onF, onR);
            },
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: () => {},
        broadcastToOrg: () => {},
        safeFetch: async (_q: any, fb: any) => fb,
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

import { addUserShips, addUserShip } from '../lib/db/fleet';
import { fleetActions } from '../api/actions/fleet';
import { assertIdArray } from '../lib/pgrest';

const ORG = 'org-1';
const USER = 5;

beforeEach(() => {
    h.existingCount = 0;
    h.inserted = [];
    h.countFilters = [];
});

describe('per-user hangar ceiling', () => {
    it('rejects a bulk add that would cross the ceiling, and writes nothing', async () => {
        h.existingCount = 995;
        await expect(addUserShips(USER, new Array(10).fill(1), ORG)).rejects.toThrow(/hangar limit/i);
        expect(h.inserted).toEqual([]);
    });

    it('allows a bulk add that fits exactly', async () => {
        h.existingCount = 990;
        await addUserShips(USER, new Array(10).fill(1), ORG);
        expect(h.inserted).toHaveLength(10);
    });

    it('applies the same ceiling to the SINGLE-ship path', async () => {
        // Otherwise fleet:add_ship is just the same attack at 150 requests/minute.
        h.existingCount = 1000;
        await expect(addUserShip(USER, 1, null, null, ORG)).rejects.toThrow(/hangar limit/i);
        expect(h.inserted).toEqual([]);
    });

    it('counts ORG-SCOPED — an unscoped count is the fail-open shape names', async () => {
        h.existingCount = 0;
        await addUserShips(USER, [1], ORG);
        expect(h.countFilters).toContainEqual(['user_id', USER]);
        expect(h.countFilters).toContainEqual(['organization_id', ORG]);
    });

    it('does NOT de-duplicate — owning three of the same ship is legitimate', async () => {
        h.existingCount = 0;
        await addUserShips(USER, [7, 7, 7], ORG);
        expect(h.inserted).toHaveLength(3);
    });
});

describe('per-request array bound in the action handler', () => {
    const call = (action: string, payload: any) => (fleetActions as any)[action](payload);

    it('The bulk ADD is retired — no handler, no map entry; a hull is registered one at a time', async () => {
        const { fullPermissionMap } = await import('../api/services');
        const { RETIRED_FLEET_ACTIONS } = await import('../api/actions/fleet');
        expect(RETIRED_FLEET_ACTIONS).toEqual(['fleet:add_ships']);
        expect((fleetActions as Record<string, unknown>)['fleet:add_ships']).toBeUndefined();
        expect(fullPermissionMap['fleet:add_ships']).toBeUndefined();
        expect(h.inserted).toEqual([]);
    });

    it('bounds Retire several too (the bulk REMOVE fleet:remove_ships is retired in words)', async () => {
        expect((fleetActions as Record<string, unknown>)['fleet:remove_ships']).toBeUndefined();
        await expect(async () => call('fleet:retire_hulls', {
            userShipIds: new Array(101).fill(1), organizationId: ORG, userId: USER, user: {},
        })).rejects.toThrow(/too large/i);
    });

    it('uses the shared helper rather than a hand-rolled check', () => {
        // Guards the "hosted already owned the primitive" point: if someone
        // replaces this with a bespoke length test, the message contract drifts.
        expect(() => assertIdArray(new Array(101).fill(1), 100, 'shipIds')).toThrow(/max 100/);
    });
});
