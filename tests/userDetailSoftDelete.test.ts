import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// getUserById — a SOFT-deleted member must read as ABSENT on the detail path,
// and a failed read must never be reported as an absent one.
// =============================================================================
// Users are never hard-deleted: deleteUser stamps deleted_at (+ tokens_valid_from)
// and broadcasts `user_update { userId, deleted: true }`.
//
// patchEntityById (contexts/DataContext.tsx) now treats that `deleted` flag as an
// untrusted HINT and confirms it with the permission-gated user_detail read before
// removing anything — which is correct, and is what makes THIS function's contract
// load-bearing. getUserById does not filter deleted_at, so the confirming read
// handed back the soft-deleted row, api/query.ts answered 200, and every connected
// client re-inserted the 'Deleted User' ghost the broadcast existed to remove. The
// member stayed in the roster and in every assignment/dispatch picker until a full
// refetch. (broadcastUserUpdate's own comment in lib/db/users.ts predicted exactly
// this failure.)
//
// The fix is deliberately NARROW — includeDeleted defaults TRUE so the auth/session
// callers keep resolving removed members for the ban/appeal screens; only the
// user_detail read opts out.
//
// The second contract pinned here: getUserById used to `return null` on ANY query
// error, and api/query.ts turns null into a 404 which the client reads as proof the
// row is gone. A statement timeout could therefore delete a LIVE member from every
// client's local state. Only PGRST116 (.single()'s zero-rows code) means absent;
// anything else must throw so the client fails safe into a full refetch.

const h = vi.hoisted(() => {
    type Filter = { op: 'eq' | 'is'; col: string; val: unknown };
    type Result = { data: Record<string, unknown> | null; error: { code?: string; message: string } | null };
    const state = {
        // One entry per .single() the function issues, in order.
        queries: [] as Array<{ table: string; filters: Filter[] }>,
        results: [] as Result[],
    };

    function makeBuilder(table: string) {
        const filters: Filter[] = [];
        const builder: Record<string, unknown> = {
            select: () => builder,
            eq: (col: string, val: unknown) => { filters.push({ op: 'eq', col, val }); return builder; },
            is: (col: string, val: unknown) => { filters.push({ op: 'is', col, val }); return builder; },
            single: async () => {
                state.queries.push({ table, filters: [...filters] });
                return state.results.shift() ?? { data: null, error: { code: 'PGRST116', message: 'no rows' } };
            },
        };
        return builder;
    }

    const supabaseStub = { from: (table: string) => makeBuilder(table) };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    // Mirrors the real helper: throws when handed an error. The no-op stub used by
    // sibling suites would hide the whole point of the propagation test below.
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (error) throw new Error(message);
    },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: () => undefined,
    sendPushToStaff: () => undefined,
    sendPushToCommand: () => undefined,
}));

import { getUserById } from '../lib/db/users';

const ORG = 'org-caller';
const LIVE_ROW = { id: 7, name: 'Nova', deleted_at: null };

const hasDeletedFilter = (filters: Array<{ op: string; col: string; val: unknown }>) =>
    filters.some(f => f.op === 'is' && f.col === 'deleted_at' && f.val === null);

beforeEach(() => {
    h.state.queries.length = 0;
    h.state.results.length = 0;
});

describe('getUserById — deleted_at scoping', () => {
    it('DEFAULT (includeDeleted omitted) does NOT filter deleted_at — the auth/ban paths still resolve a removed member', () => {
        h.state.results.push({ data: LIVE_ROW, error: null });

        return getUserById(7, ORG).then(() => {
            expect(h.state.queries).toHaveLength(1);
            expect(h.state.queries[0].table).toBe('users');
            expect(
                hasDeletedFilter(h.state.queries[0].filters),
                'the default must stay include-deleted, or the ban/appeal flow loses the user it needs to show',
            ).toBe(false);
            // ...while org scoping is untouched.
            expect(h.state.queries[0].filters).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        });
    });

    it('includeDeleted:false filters deleted_at on the PRIMARY query', async () => {
        h.state.results.push({ data: LIVE_ROW, error: null });

        await getUserById(7, ORG, false);

        expect(hasDeletedFilter(h.state.queries[0].filters)).toBe(true);
    });

    it('includeDeleted:false filters deleted_at on the FALLBACK query too', async () => {
        // Primary fails the way it does in production — the role:roles!inner join
        // yielding no row, or a migration-lag column error — and the lighter list
        // query takes over. The filter has to be on BOTH or the ghost returns by the
        // back door on exactly the accounts most likely to be mid-migration.
        h.state.results.push({ data: null, error: { code: '42P01', message: 'relation missing' } });
        h.state.results.push({ data: LIVE_ROW, error: null });

        await getUserById(7, ORG, false);

        expect(h.state.queries).toHaveLength(2);
        expect(hasDeletedFilter(h.state.queries[1].filters), 'fallback query lost the deleted_at filter').toBe(true);
    });

    it('THE GHOST CASE: a soft-deleted member reads as absent, so the confirming delete-hint read can remove them', async () => {
        // Both queries return zero rows because the deleted_at filter excluded the
        // soft-deleted row — which is exactly what the DB does with the filter applied.
        h.state.results.push({ data: null, error: { code: 'PGRST116', message: 'no rows' } });
        h.state.results.push({ data: null, error: { code: 'PGRST116', message: 'no rows' } });

        await expect(getUserById(7, ORG, false)).resolves.toBeNull();
    });
});

describe('getUserById — "absent" must not be conflated with "the read failed"', () => {
    it('returns null when the row is genuinely missing (PGRST116 on the fallback)', async () => {
        h.state.results.push({ data: null, error: { code: 'PGRST116', message: 'no rows' } });
        h.state.results.push({ data: null, error: { code: 'PGRST116', message: 'no rows' } });

        await expect(getUserById(7, ORG)).resolves.toBeNull();
    });

    it('THROWS on a real query failure instead of reporting the user as absent', async () => {
        // Pre-fix this returned null → api/query.ts 404 → apiService normalises 404 to
        // null → patchEntityById removes the member. A statement timeout during a
        // routine duty-flag update would silently drop a LIVE member from the roster of
        // every connected client. Throwing makes it a 500, so the client's catch does a
        // full 'main' refetch instead.
        h.state.results.push({ data: null, error: { code: '57014', message: 'statement timeout' } });
        h.state.results.push({ data: null, error: { code: '57014', message: 'statement timeout' } });

        await expect(getUserById(7, ORG)).rejects.toThrow(/Failed to load user/i);
    });
});
