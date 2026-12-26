// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// The Alliances seam: the partner variant carries only `partnerOrgId`; no caller text reaches `borrower_label`; over a
// member loan's life the partner columns move only through fleet_lend (every other write to fleet_loans is the nudge's
// two columns).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
    hangar: new Set<number>(),
}));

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
    notify: async (input: Record<string, unknown>) => { h.notified.push(input); return { recipientIds: [], notificationIds: [] }; },
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, M, HULL, A, HANGAR, due, openLoans } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const { fleetActions } = await import('../api/actions/fleet');

const PARTNER_FIELDS = ['borrower_org_id', 'borrower_guest_user_id', 'borrower_label', 'alliance_term_id'];

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
});

// A partner borrower is now the hull-loan term's (tests/allianceHullLoans.test.ts holds the term, the label read from
// the directory and the refusals). What stays here is the variant's shape.
describe('a partner borrower', () => {
    it('off the wire carries its org id and nothing else', () => {
        expect(loans.loanBorrowerOf({ partnerOrgId: OTHER.toUpperCase(), borrowerId: 7, borrowerLabel: 'Anyone at all' } as never)).toEqual({ kind: 'partner', partnerOrgId: OTHER });
        expect(Object.keys(loans.loanBorrowerOf({ partnerOrgId: OTHER }) as object).sort()).toEqual(['kind', 'partnerOrgId']);
        expect(loans.loanBorrowerOf({ partnerOrgId: 'not a uuid' })).toBeNull();
    });
});

describe('no caller text reaches borrower_label; the partner columns move only through fleet_lend', () => {
    it('a member lend sent with partner fields writes none of them', async () => {
        await fleetActions['fleet:lend']({
            userId: M.peer, user: A.peer, organizationId: ORG, userShipId: HULL.workhorse, borrowerId: M.owner, dueAt: due(3),
            borrowerLabel: 'Typed by the caller', partnerLabel: 'Typed by the caller', allianceTermId: '99999999-9999-4999-8999-999999999999',
        } as never);
        const call = h.db.calls.find((c) => c.table === 'rpc:fleet_lend');
        expect(call?.patch).toMatchObject({ p_partner_org: null, p_partner_label: null, p_term: null, p_borrower: M.owner });
        for (const f of PARTNER_FIELDS) expect(openLoans(h.db)[0][f]).toBeNull();
        expect(JSON.stringify(h.db.tables.fleet_loans)).not.toContain('Typed by the caller');
    });

    it('over a loan’s whole life, every write to fleet_loans outside the functions is the nudge’s two columns', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(3) });
        await loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(5) });
        await loans.nudgeLoan({ organizationId: ORG, actor: A.peer, loanId });
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'needs_work', note: 'Scorched hull plating' });
        const carried = await W.carry(h.db, A.owner.id, HULL.albatross);
        await loans.nameBorrower({ organizationId: ORG, actor: A.owner, loanId: carried, borrowerId: M.peer, dueAt: due(2) });
        await loans.returnLoan({ organizationId: ORG, actor: A.owner, loanId: carried, outcome: 'as_left' });
        const direct = h.db.writes('fleet_loans');
        expect(direct.every((c) => c.verb === 'update' && Object.keys(c.patch ?? {}).every((k) => k === 'nudged_at' || k === 'nudge_count'))).toBe(true);
        expect(direct).toHaveLength(1);
        for (const l of h.db.tables.fleet_loans) for (const f of PARTNER_FIELDS) expect(l[f]).toBeNull();
    });
});
