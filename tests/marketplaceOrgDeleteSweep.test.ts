// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// An org deleted (lib/db/system.ts deleteOrganization -> lib/db/marketplace/gone.ts marketplaceOrgGone, then
// dropMarketplaceOrphans)
// =============================================================================
// Every open offer between the departing org and another org is withdrawn ("The org stopped trading here."), its rows
// closed where they live and the other org's side told, nobody in the departing org; every owed row in another org naming
// it closes. AFTER the delete, the contracts whose two orgs are both gone are dropped (036 marketplace_drop_orphans,
// bounded at 100); a failed drop never fails the delete. The REAL deleteOrganization against the row-store fake, which
// does not cascade.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb, partnerRefuses: false, partnerCalls: [] as string[] }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));
vi.mock('../lib/db/alliances/gone', () => ({
    allianceOrgGone: async (org: string) => {
        h.partnerCalls.push(org);
        if (h.partnerRefuses) throw new Error('a partner key could not be withdrawn');
        return {};
    },
    allianceMemberGone: async () => ({}),
}));
vi.mock('../lib/storage', () => ({ purgeOrgMediaPrefix: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const { deleteOrganization } = await import('../lib/db/system');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_NAMED_ADMIN, A_NAMED_MEMBER, B_MEMBER, B_HOLDER } = W;
const { L_MEMBER_A } = K;
const { B_HOLDER_2 } = N;
const OFFER = 'marketplace_offer';
const CONFIRM = 'marketplace_confirm';
const L_MEMBER_B = 'ab000000-0000-4000-8000-0000000000b1';
const STOPPED = 'The org stopped trading here.';

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const openIn = (type: string, org: string, cid: string) => N.noticeRows(h.db, { type, org, contractId: cid, open: true }).map((n) => Number(n.user_id)).sort((a, b) => a - b);
const resolvedBy = (type: string, org: string, cid: string) => [...new Set(N.noticeRows(h.db, { type, org, contractId: cid }).map((n) => n.resolved_by ?? null))];
const orgExists = (org: string) => h.db.tables.organizations.some((o) => o.id === org);
const orphanCalls = () => h.db.rpcCalls.filter((c) => c.name === 'marketplace_drop_orphans');

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    // B's member sells on the platform too.
    h.db.tables.marketplace_listings.push({ ...listing(L_MEMBER_A), id: L_MEMBER_B, organization_id: ORG_B, seller_id: B_MEMBER, visibility: 'platform' });
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
    h.partnerRefuses = false;
    h.partnerCalls = [];
});

/** B's holder offers on A's org listing; A's member offers on B's member listing; B's holder offers inside B. */
async function offersBothWays(): Promise<{ bOnA: string; aOnB: string; insideB: string }> {
    const bOnA = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, B_HOLDER, ORG_B)).id;
    const aOnB = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_B, quantity: 1 }, A_NAMED_ADMIN, ORG_A)).id;
    const insideB = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_B, quantity: 1 }, B_HOLDER_2, ORG_B)).id;
    return { bOnA, aOnB, insideB };
}

describe('before the delete: the departing org\'s offers with other orgs', () => {
    it('each is withdrawn in fixed words and its rows close where they live; the other org is told; nobody in the departing org', async () => {
        const { bOnA, aOnB, insideB } = await offersBothWays();
        expect(openIn(OFFER, ORG_A, bOnA)).toEqual([A_HOLDER_1, A_HOLDER_2, A_NAMED_MEMBER]);
        const bRowsBefore = N.noticeRows(h.db, { org: ORG_B }).length;
        await deleteOrganization(ORG_B);
        expect(orgExists(ORG_B)).toBe(false);
        // Its offer on A's listing: withdrawn, A's rows closed.
        expect(contract(bOnA)).toMatchObject({ status: 'cancelled', cancel_reason: STOPPED });
        expect(openIn(OFFER, ORG_A, bOnA)).toEqual([]);
        expect(resolvedBy(OFFER, ORG_A, bOnA)).toEqual(['system:withdrawn']);
        // A's offer on its listing: withdrawn, A's proposer told in A.
        expect(contract(aOnB)).toMatchObject({ status: 'cancelled', cancel_reason: STOPPED });
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_A, aOnB)).toEqual([A_NAMED_ADMIN]);
        // Nobody in the departing org is told anything; its own offer inside it goes with the cascade, untouched.
        expect(N.noticeRows(h.db, { org: ORG_B }).length).toBe(bRowsBefore);
        expect(contract(insideB).status).toBe('proposed');
    });

    it('a confirmation another org owed on a contract the departing org sold closes (system:org_deleted); the contract stands', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2, stages: [{ quantity: 2, amountUec: 200 }] }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        const [s] = K.stagesOf(h.db, cid);
        await mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A);
        expect(openIn(CONFIRM, ORG_B, cid)).toEqual([B_MEMBER]);
        await deleteOrganization(ORG_A);
        expect(openIn(CONFIRM, ORG_B, cid)).toEqual([]);
        expect(resolvedBy(CONFIRM, ORG_B, cid)).toEqual(['system:org_deleted']);
        expect(contract(cid).status).toBe('delivered');
    });
});

describe('the order', () => {
    it('the partner sweep, then the marketplace sweep, then the delete, then the orphans (bounded at 100)', async () => {
        const { bOnA } = await offersBothWays();
        let orgAtDrop: boolean | null = null;
        h.db.rpcHandlers.marketplace_drop_orphans = () => { orgAtDrop = orgExists(ORG_B); return { data: 0, error: null }; };
        await deleteOrganization(ORG_B);
        expect(h.partnerCalls).toEqual([ORG_B]);
        const at = (pred: (w: { table: string; verb: string; row: Record<string, unknown> }) => boolean) => h.db.writes.findIndex(pred);
        const withdrew = at((w) => w.table === 'marketplace_contracts' && w.verb === 'update' && w.row.cancel_reason === STOPPED);
        const deleted = at((w) => w.table === 'organizations' && w.verb === 'delete');
        expect(withdrew).toBeGreaterThanOrEqual(0);
        expect(deleted).toBeGreaterThan(withdrew);
        expect(contract(bOnA).status).toBe('cancelled');
        expect(orphanCalls().map((c) => c.args)).toEqual([{ p_limit: 100 }]);
        expect(orgAtDrop).toBe(false);
    });

    it('Nothing is withdrawn, nothing dropped, the org stays', async () => {
        const { bOnA } = await offersBothWays();
        h.partnerRefuses = true;
        await expect(deleteOrganization(ORG_B)).rejects.toThrow(/partner key/);
        expect(orgExists(ORG_B)).toBe(true);
        expect(contract(bOnA).status).toBe('proposed');
        expect(openIn(OFFER, ORG_A, bOnA)).toEqual([A_HOLDER_1, A_HOLDER_2, A_NAMED_MEMBER]);
        expect(orphanCalls()).toEqual([]);
    });

    it('a failed orphan drop never fails the delete', async () => {
        h.db.rpcHandlers.marketplace_drop_orphans = () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
        await expect(deleteOrganization(ORG_B)).resolves.toEqual({ success: true });
        expect(orgExists(ORG_B)).toBe(false);
    });
});
