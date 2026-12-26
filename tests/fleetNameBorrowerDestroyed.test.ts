// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// 039 carried every v15 Lent out marker as an unrecorded loan, whatever the hull's condition. Naming the borrower of a
// carried loan on a destroyed hull is refused HULL_DESTROYED in words, as lending it and holding it are, and no borrower
// or calendar hold is written; a flyable hull's carried loan is named as before. The REAL fleetLoans over the fleet loan
// world.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeFleetDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db) });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, _userId: number, permission: string) => permission === 'fleet:manage_own',
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, M, HULL, A, due, refusalOf, openLoans, loanHolds } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Record<string, unknown>;

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
});

describe('name the borrower of a carried loan on a destroyed hull', () => {
    it('refused HULL_DESTROYED in words: no borrower, no hold', async () => {
        const loanId = await W.carry(h.db, M.owner, HULL.mercy);
        hull(HULL.mercy).condition = 'destroyed';
        const refused = await refusalOf(loans.nameBorrower({ organizationId: ORG, actor: A.officer, loanId, borrowerId: M.peer, dueAt: due(5) }));
        expect(refused.code).toBe('HULL_DESTROYED');
        expect(typeof refused.words).toBe('string');
        expect(openLoans(h.db)[0]).toMatchObject({ borrower_user_id: null, due_at: null });
        expect(loanHolds(h.db)).toHaveLength(0);
    });

    it('a flyable hull\'s carried loan is named as before', async () => {
        const loanId = await W.carry(h.db, M.owner, HULL.mercy);
        hull(HULL.mercy).condition = 'flyable';
        await loans.nameBorrower({ organizationId: ORG, actor: A.officer, loanId, borrowerId: M.peer, dueAt: due(5) });
        expect(openLoans(h.db)[0]).toMatchObject({ borrower_user_id: M.peer });
        expect(loanHolds(h.db)).toHaveLength(1);
    });
});
