import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// One org writes only its own stock and its own books
// =============================================================================
// v15's seller-side restock of a wanted listing's bay crossed tenants when the seller was foreign. Now every stage act
// runs 036's function with the CALLER's org as p_org (the session's, never another side's), the function writes only
// p_org's stock (stood in here by tests/fixtures/marketplaceStageSql.ts), and the money is posted only on the acting
// org's own ledger (lib/db/marketplace/money.ts). A foreign seller's delivery on our wanted listing leaves our bay and
// our books alone until our own Received.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined }));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');
const { stageMoneyAt } = await import('../lib/db/marketplace/money');
const { marketplaceActions } = await import('../api/actions/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, B_MEMBER, B_HOLDER } = W;
const { L_ORG_WANT, STOCK_A } = K;

const stages = (cid: string) => K.stagesOf(h.db, cid);
const ledger = (org?: string) => K.ledgerOf(h.db, org);
const moves = (org?: string) => (h.db.tables.warehouse_movements ?? []).filter((m) => !org || m.organization_id === org);
const stageCalls = () => h.db.rpcCalls.filter((c) => c.name.startsWith('marketplace_') && c.name.endsWith('_stage'));

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

async function agreed(listingId: string, by: [number, string], acceptBy: [number, string], extra: Record<string, unknown> = {}): Promise<string> {
    const c = await mkt.proposeMarketplaceContract({ listingId, ...extra }, by[0], by[1]);
    await mkt.acceptMarketplaceContract(c.id, acceptBy[0], acceptBy[1]);
    return c.id;
}

describe('a foreign seller on our wanted listing', () => {
    it('their delivery runs in their org and leaves our bay and our books alone; our Received restocks our own bay and writes our line', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 3 });
        const [s] = stages(cid);
        // Through the handler, as the dispatcher calls it: the org is the session's.
        await marketplaceActions['marketplace:deliver_stage']({ contractId: cid, stageId: s.id as number, userId: B_MEMBER, organizationId: ORG_B });
        expect(stageCalls().map((c) => [c.name, c.args.p_org])).toEqual([['marketplace_deliver_stage', ORG_B]]);
        expect(moves()).toEqual([]);
        expect(ledger()).toEqual([]);

        await marketplaceActions['marketplace:receive_stage']({ contractId: cid, stageId: s.id as number, userId: A_HOLDER_2, organizationId: ORG_A });
        expect(stageCalls().map((c) => [c.name, c.args.p_org])).toEqual([['marketplace_deliver_stage', ORG_B], ['marketplace_receive_stage', ORG_A]]);
        expect(moves()).toEqual([expect.objectContaining({ organization_id: ORG_A, stock_id: STOCK_A, delta: 3, reason: 'restock' })]);
        expect(ledger().map((e) => e.organization_id)).toEqual([ORG_A]);
        expect(moves(ORG_B)).toEqual([]);
        expect(ledger(ORG_B)).toEqual([]);
    });

    it('their org cannot receive for us, and our holder cannot deliver for them: the ONE 404 or a refusal, no stage function run', async () => {
        const cid = await agreed(L_ORG_WANT, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [s] = stages(cid);
        await expect(mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ auditEvent: 'authz.ownership.denied' });
        await expect(mkt.receiveContractStage(cid, s.id, B_HOLDER, ORG_B)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(stageCalls()).toEqual([]);
        expect(moves()).toEqual([]);
        expect(ledger()).toEqual([]);
    });
});

describe('our org selling our own stock to another org', () => {
    it('our delivery takes from our bay only; their receipt writes nothing of ours and nothing in their bay', async () => {
        h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!.warehouse_stock_id = STOCK_A;
        h.db.tables.warehouse_movements.push({ id: 'seed', organization_id: ORG_A, stock_id: STOCK_A, delta: 10, reason: 'restock' });
        const cid = await agreed(L_ORG, [B_HOLDER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 2, asOrg: true });
        const [s] = stages(cid);
        await mkt.deliverContractStage(cid, s.id, A_HOLDER_2, ORG_A);
        await mkt.receiveContractStage(cid, s.id, B_HOLDER, ORG_B);
        expect(stageCalls().map((c) => c.args.p_org)).toEqual([ORG_A, ORG_B]);
        expect(moves().filter((m) => m.id !== 'seed')).toEqual([expect.objectContaining({ organization_id: ORG_A, stock_id: STOCK_A, delta: -2, reason: 'withdraw_sale' })]);
        expect(moves(ORG_B)).toEqual([]);
        // Each org's line on its own books: A's receivable at the delivery, B's withdrawal at its Received.
        expect(ledger(ORG_A).map((e) => e.status)).toEqual(['receivable']);
        expect(ledger(ORG_B).map((e) => e.status)).toEqual(['pending']);
    });
});

describe('the money is written on the acting org\'s own books only', () => {
    it('a line asked for by another org than the books it belongs to is refused, nothing written', async () => {
        const cid = await agreed(L_ORG, [B_MEMBER, ORG_B], [A_HOLDER_1, ORG_A], { quantity: 1 });
        const [s] = stages(cid);
        s.delivered_at = new Date().toISOString();
        // The seller org's receivable, asked for as if by B: A's books are not B's to write, whoever is named.
        const r = await stageMoneyAt(cid, { id: Number(s.id), amount_uec: 100 }, 'delivered', A_HOLDER_1, ORG_B);
        expect(r.state).toBe('not_written');
        expect(ledger()).toEqual([]);
    });
});
