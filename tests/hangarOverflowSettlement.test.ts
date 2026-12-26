import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Hangar ceiling — the check-then-act window
// =============================================================================
// tests/fleetWriteCaps.test.ts pins the ceiling itself. This file pins the thing
// the ceiling did NOT do: hold under concurrency.
//
// assertHangarHeadroom counts, awaits, and only then inserts. Nothing sits
// between those two statements — no transaction, no DB constraint, no advisory
// lock — so every request in flight at once reads the same pre-insert count and
// every one of them passes. The per-user throttle does not help: 150/min is a
// RATE limit, not a concurrency limit, and nothing stops those 150 being
// simultaneous. Ten in-flight requests of 100 ids each, fired from a hangar of
// 999, land 1,999 rows against a limit of 1,000 — and repeating that reaches
// exactly the original defect (saturate the USER_SHIP_LIMIT read window, ordered
// created_at DESC, and every other member's ships fall out of the org fleet view).
//
// The settlement is COMPENSATING, not preventive, because there is no constraint
// to make it preventive: user_ships has no uniqueness on (user_id, ship_id) by
// design. So: re-count after the insert and trim the newest rows back to the
// ceiling. Two bounds keep that safe, and both are asserted below —
//   * never remove more rows than THIS request added (otherwise lowering
//     USER_HANGAR_LIMIT one day mass-deletes members' legitimate hangars), and
//   * newest-first (the rows that exist only because of the race, and — userId
//     being dispatcher-forced — always the caller's own).

let nextId = 1;

const h = vi.hoisted(() => ({
    rows: [] as Array<{ id: number; user_id: number; organization_id: string; ship_id: number; created_at: number }>,
    /** Scripted head-count answers, shift()ed in order. Empty ⇒ count the store. */
    countScript: [] as number[],
    deletes: [] as Array<{ ids: number[]; filters: Array<[string, unknown]> }>,
    selectFilters: [] as Array<[string, unknown]>,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        let headCount = false;
        let inIds: number[] = [];
        let limit: number | undefined;
        let verb: 'select' | 'insert' | 'delete' = 'select';
        const orders: Array<[string, boolean]> = [];

        const matches = (r: Record<string, unknown>) =>
            filters.every(([c, v]) => r[c] === v) && (inIds.length === 0 || inIds.includes(r.id as number));

        // The fake APPLIES the recorded .order() calls rather than assuming the
        // direction. Hardcoding newest-first here made the direction untestable:
        // flipping the production query to ascending changed nothing the fake
        // returned, so the "removes the NEWEST rows" test passed over a mutation
        // that deletes a member's oldest ships instead. Same class as every other
        // fake that pins intent rather than behaviour.
        const ordered = () => h.rows.filter(matches).slice().sort((a, b) => {
            for (const [col, asc] of orders) {
                const av = a[col as 'id' | 'created_at'], bv = b[col as 'id' | 'created_at'];
                if (av !== bv) return asc ? av - bv : bv - av;
            }
            return 0;
        });

        const builder: Record<string, unknown> = {
            select: (_c?: string, opts?: { head?: boolean; count?: string }) => {
                if (opts?.head && opts?.count) headCount = true;
                return builder;
            },
            eq: (c: string, v: unknown) => { filters.push([c, v]); return builder; },
            in: (_c: string, v: number[]) => { inIds = v; return builder; },
            is: () => builder,
            not: () => builder,
            order: (c: string, opts?: { ascending?: boolean }) => {
                orders.push([c, opts?.ascending !== false]);
                return builder;
            },
            limit: (n: number) => { limit = n; return builder; },
            single: () => Promise.resolve({ data: { id: nextId }, error: null }),
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
            insert: (rows: unknown) => {
                verb = 'insert';
                const arr = (Array.isArray(rows) ? rows : [rows]) as Array<Record<string, unknown>>;
                const stamp = nextId;
                for (const r of arr) {
                    h.rows.push({
                        id: nextId++,
                        user_id: r.user_id as number,
                        organization_id: r.organization_id as string,
                        ship_id: r.ship_id as number,
                        created_at: stamp,
                    });
                }
                const res = Promise.resolve({ data: null, error: null }) as unknown as Record<string, unknown>;
                (res as { select: unknown }).select = () => ({ single: () => Promise.resolve({ data: { id: nextId - 1 }, error: null }) });
                return res;
            },
            delete: () => { verb = 'delete'; return builder; },
            then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => {
                if (table !== 'user_ships') return Promise.resolve({ data: [], error: null }).then(onF, onR);
                if (verb === 'delete') {
                    const doomed = h.rows.filter(matches).map(r => r.id);
                    h.deletes.push({ ids: doomed, filters: [...filters] });
                    h.rows = h.rows.filter(r => !doomed.includes(r.id));
                    return Promise.resolve({ data: null, error: null }).then(onF, onR);
                }
                if (headCount) {
                    const scripted = h.countScript.shift();
                    const count = scripted === undefined ? h.rows.filter(matches).length : scripted;
                    return Promise.resolve({ data: null, count, error: null }).then(onF, onR);
                }
                h.selectFilters = [...filters];
                return Promise.resolve({ data: ordered().slice(0, limit), error: null }).then(onF, onR);
            },
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db'); },
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { addUserShips, addUserShip } = await import('../lib/db/fleet');

const ORG = 'org-1';
const USER = 5;
const LIMIT = 1000;

/** Seed `n` pre-existing ships for USER, oldest first. */
function seed(n: number) {
    for (let i = 0; i < n; i++) {
        h.rows.push({ id: nextId, user_id: USER, organization_id: ORG, ship_id: 1, created_at: nextId });
        nextId++;
    }
}
const mine = () => h.rows.filter(r => r.user_id === USER && r.organization_id === ORG);

beforeEach(() => {
    nextId = 1;
    h.rows = [];
    h.countScript = [];
    h.deletes = [];
    h.selectFilters = [];
});

describe('the post-insert settlement closes the check-then-act window', () => {
    it('trims back to the ceiling when a concurrent caller landed rows in the window', async () => {
        // The scripted counts ARE the race: the headroom check sees 900 (so the
        // request is legal and inserts), and by the time the settlement re-counts,
        // a parallel request has landed its own 900 rows.
        seed(900);
        h.countScript = [900, 1900];

        await addUserShips(USER, new Array(100).fill(7), ORG);

        expect(h.deletes).toHaveLength(1);
        expect(h.deletes[0].ids).toHaveLength(100);
        expect(mine()).toHaveLength(900);
    });

    it('removes the NEWEST rows — never a member\'s older hangar', async () => {
        seed(900);
        h.countScript = [900, 1010];
        const before = mine().map(r => r.id);

        await addUserShips(USER, new Array(100).fill(7), ORG);

        // 1010 - 1000 = 10 over, so exactly the 10 most recent go.
        expect(h.deletes[0].ids).toHaveLength(10);
        // Every original row survives; only just-inserted ids were removed. An
        // ascending order here would delete the member's TEN OLDEST ships — the
        // ones they have held longest — which is worse than not trimming at all.
        expect(h.deletes[0].ids.every(id => !before.includes(id))).toBe(true);
        expect(mine().map(r => r.id)).toEqual(expect.arrayContaining(before));
    });

    it('NEVER removes more than this request added', async () => {
        // The day USER_HANGAR_LIMIT is lowered, every existing member is over it.
        // An unbounded trim would silently delete hundreds of legitimate rows on
        // the next single add. The bound is `added`, not the raw overflow.
        seed(5000);
        h.countScript = [1, 5001];

        await addUserShips(USER, [7, 7, 7], ORG);

        expect(h.deletes[0].ids).toHaveLength(3);
        expect(mine()).toHaveLength(5000);
    });

    it('applies to the SINGLE-ship path too, bounded at one row', async () => {
        seed(1000);
        h.countScript = [999, 1001];

        await addUserShip(USER, 7, null, null, ORG);

        expect(h.deletes[0].ids).toHaveLength(1);
        expect(mine()).toHaveLength(1000);
    });

    it('does nothing at all on the ordinary path', async () => {
        // A settlement that fires when it should not is a data-loss bug, so the
        // no-op case is asserted as hard as the trimming case: under the ceiling,
        // no DELETE is issued and every inserted row survives.
        seed(10);
        await addUserShips(USER, new Array(5).fill(7), ORG);

        expect(h.deletes).toEqual([]);
        expect(mine()).toHaveLength(15);
    });

    it('is scoped to the caller and their org on both the read and the delete', async () => {
        // The service-role client bypasses RLS, so an unscoped trim would reach
        // into other members.
        seed(900);
        h.countScript = [900, 1900];
        await addUserShips(USER, new Array(100).fill(7), ORG);

        expect(h.selectFilters).toContainEqual(['user_id', USER]);
        expect(h.selectFilters).toContainEqual(['organization_id', ORG]);
        expect(h.deletes[0].filters).toContainEqual(['user_id', USER]);
        expect(h.deletes[0].filters).toContainEqual(['organization_id', ORG]);
    });

    it('holds the ceiling under genuinely interleaved requests', async () => {
        // No scripting: two real calls, awaiting the same store. Both clear the
        // headroom check on the same pre-insert count — which is the defect — and
        // the settlements bring the total back to the ceiling.
        seed(900);
        await Promise.all([
            addUserShips(USER, new Array(100).fill(7), ORG),
            addUserShips(USER, new Array(100).fill(8), ORG),
        ]);

        expect(mine().length).toBeLessThanOrEqual(LIMIT);
        // And it does not over-correct: each caller may remove at most what it
        // added, so the floor is the pre-existing hangar.
        expect(mine().length).toBeGreaterThanOrEqual(900);
    });

    it('the pre-insert ceiling still rejects outright — settlement is the net, not the gate', async () => {
        seed(995);
        await expect(addUserShips(USER, new Array(10).fill(7), ORG)).rejects.toThrow(/hangar limit/i);
        expect(mine()).toHaveLength(995);
        expect(h.deletes).toEqual([]);
    });
});
