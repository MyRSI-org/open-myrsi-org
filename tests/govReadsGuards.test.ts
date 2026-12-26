import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb } from './fixtures/govReadsDb';
import { govWorld, ORG, VIEWER, AUTHOR, SENATOR, ago, ahead } from './fixtures/govReadsWorld';

// =============================================================================
// The guards the first suite left unpinned, each proved by a mutant that went green without it.
//   - a Draft bill is its author's alone on EVERY path: an order's related bill, a bill's parent and the word that
//     says it has one.
//   - an open motion's `myVote` is the viewer's own when others voted too;
//   - "N of M have voted" has no M when the electorate count is saturated.
//   - the election record offers the projection only where the projection would answer;
//   - the Overview's "terms ending" meta counts the rows it draws.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govReadsDb').GovReadsDb,
    holders: { count: 4, saturated: false },
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => {
                const b = h.db.client.from(t) as Record<string, (...a: unknown[]) => unknown>;
                const eq = b.eq;
                // The fake has no embeds: the bundle's filter on its embedded comments is not modelled (ignored here).
                b.eq = (c: unknown, v: unknown) => (String(c).includes('.') ? b : eq(c, v));
                return b;
            },
            rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a),
        },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
        placedClientRoleId: async () => 3,
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: async () => ({ count: h.holders.count, saturated: h.holders.saturated }),
}));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(), resolveNotifications: vi.fn(async () => 0) }));

const records = await import('../lib/db/government/reads/records');
const orders = await import('../lib/db/government/reads/orders');
const { readGovOverview } = await import('../lib/db/government/reads/overview');
const { getGovernmentState } = await import('../lib/db/government/structure');

const viewer = (id: number, extra: string[] = []) => ({ id, permissions: ['gov:view', 'gov:participate', ...extra] });
const ORDER_1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const SECRET_DRAFT = 3; // AUTHOR's Draft
const VIEWER_DRAFT = 4;

beforeEach(() => {
    h.db = makeGovReadsDb(govWorld());
    h.holders = { count: 4, saturated: false };
});

describe('a Draft bill is its author\'s alone, on every path', () => {
    it('the government bundle carries no bill and no motion at all, for the author or anyone else', async () => {
        for (const who of [VIEWER, AUTHOR, SENATOR]) {
            const gov = await getGovernmentState(ORG, who) as Record<string, unknown>;
            expect(Object.keys(gov).sort()).toEqual([
                'governmentBranches', 'governmentChamberLayouts', 'governmentConfig', 'governmentElections', 'governmentPositionHolders', 'governmentPositions', 'governmentsConfig',
            ]);
            const bytes = JSON.stringify(gov);
            // Not the author's Draft, not the viewer's own, not a bill or motion title of any status.
            expect(bytes).not.toContain('Secret draft');
            for (const bill of h.db.tables.government_legislation) expect(bytes).not.toContain(`"title":"${String(bill.title)}"`);
            for (const motion of h.db.tables.government_motions) expect(bytes).not.toContain(`"title":"${String(motion.title)}"`);
        }
        // Vacuity: the world has bills and motions (the Draft above among them).
        expect(h.db.tables.government_legislation.some((b) => b.id === VIEWER_DRAFT)).toBe(true);
        expect(h.db.tables.government_motions.length).toBeGreaterThan(0);
    });

    it('an order whose related bill is another member\'s Draft does not name it (the author still sees it)', async () => {
        h.db.tables.government_orders.find((o) => o.id === ORDER_1)!.related_bill_id = SECRET_DRAFT;
        expect((await orders.readOrderRecord(ORG, viewer(VIEWER), ORDER_1))?.order.relatedBill).toBeNull();
        expect((await orders.readOrderRecord(ORG, viewer(AUTHOR), ORDER_1))?.order.relatedBill).toEqual({ id: SECRET_DRAFT, title: 'Secret draft' });
    });

    it('a bill whose parent is another member\'s Draft names no parent and says nothing of one', async () => {
        const bill = h.db.tables.government_legislation.find((b) => b.id === 2)!;
        bill.parent_legislation_id = SECRET_DRAFT;
        bill.parent_action = 'repeals';
        const r = await records.readBillRecord(ORG, viewer(VIEWER), 2);
        expect(r?.parent).toBeNull();
        expect(r?.bill.parentBillId).toBeNull();
        expect(r?.bill.parentAction).toBeNull();
        // The author reads the parent and what the bill does to it.
        const own = await records.readBillRecord(ORG, viewer(AUTHOR), 2);
        expect(own?.parent).toEqual({ id: SECRET_DRAFT, title: 'Secret draft', status: 'Draft', repealedAt: null, repealedByBill: false, repealReason: null });
        expect(own?.bill.parentAction).toBe('repeals');
    });
});

describe('the switch on the structure read (sweep)', () => {
    it('a governmentsConfig row stored with extra keys reaches the reader as exactly { enabled }', async () => {
        h.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true, officeLine: 'on', note: 'kept from v15' } }];
        const gov = await getGovernmentState(ORG, VIEWER) as Record<string, unknown>;
        expect(gov.governmentsConfig).toEqual({ enabled: true });
        h.db.tables.settings = [];
        expect((await getGovernmentState(ORG, VIEWER) as Record<string, unknown>).governmentsConfig).toEqual({ enabled: false });
    });
});

describe('own facts and honest counts', () => {
    it('an open motion\'s myVote is the viewer\'s own when someone else voted too', async () => {
        h.db.tables.government_motion_votes.push({ id: 4, organization_id: ORG, motion_id: 2, user_id: VIEWER, voter_hash: null, vote: 'against', cast_at: ago(0.2) });
        expect((await records.readMotionRecord(ORG, viewer(SENATOR), 2))?.me).toEqual({ hasVoted: true, myVote: 'for' });
        expect((await records.readMotionRecord(ORG, viewer(VIEWER), 2))?.me).toEqual({ hasVoted: true, myVote: 'against' });
    });

    it('"N of M have voted" has no M when the electorate count is saturated', async () => {
        h.holders = { count: 2000, saturated: true };
        expect((await records.readMotionRecord(ORG, viewer(VIEWER), 1))?.voted).toEqual({ state: 'ok', data: { count: 2, of: null } });
        h.holders = { count: 4, saturated: false };
        expect((await records.readMotionRecord(ORG, viewer(VIEWER), 1))?.voted).toEqual({ state: 'ok', data: { count: 2, of: 4 } });
    });

    it('the election record never offers the projection to a non-officer, nor outside Voting', async () => {
        const officer = { id: VIEWER, permissions: ['gov:view', 'gov:electoral_officer'] };
        expect((await records.readElectionRecord(ORG, { id: VIEWER, permissions: ['gov:view'] }, 2))?.me.mayProject).toBe(false);
        expect((await records.readElectionRecord(ORG, officer, 3))?.me.mayProject).toBe(false);
        // Control: the same officer on the Voting election.
        expect((await records.readElectionRecord(ORG, officer, 2))?.me.mayProject).toBe(true);
    });

    it('the Overview\'s terms ending: the meta counts exactly the rows drawn', async () => {
        // A live seat in an abolished office cannot exist (022 refuses the abolition); seeded here, it is drawn and counted.
        h.db.tables.government_position_holders.push({ id: 110, organization_id: ORG, position_id: 30, user_id: AUTHOR, appointed_by_id: null, election_id: null, started_at: ago(20), term_ends_at: ahead(3), ended_at: null, end_reason: null });
        const all = await readGovOverview(ORG);
        if (all.termsEnding.state !== 'ok') throw new Error('terms ending unavailable');
        expect(all.termsEnding.data.meta.returned).toBe(all.termsEnding.data.rows.length);
        expect(all.termsEnding.data.rows.map((r) => r.holderId)).toEqual([110, 100]);
    });
});
