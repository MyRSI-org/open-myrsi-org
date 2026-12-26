import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// A contract build is owed to the crafters ("New crafting request")
// =============================================================================
// Accepting an offer on a build listing raises one build per stage; each build waiting on the board is owed, as the board's
// own request is, to the members who can take it: blueprint:craft holders, never the build's requester (the accepter), never
// the contract's member buyer, never the Client role (by id) and never a departed member. Written only with every path that
// resolves it: the claim and the cancel (the board's pair, api/actions/blueprints.ts), the take-back, and the contract
// ending (cancelled or completed). A release owes it again (the buyer and the releaser left out) only while the contract is
// taken on. The real writers run on the row-store fake, as tests/marketplaceWorkshop.test.ts drives them.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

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

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const bp = await import('../lib/db/blueprints');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN } = W;
const BP = 301;

const builds = (): Row[] => (h.db.tables.blueprint_requests ?? []) as Row[];
/** The board's owed rows of a build: who holds one open, and how the resolved ones closed. */
const owedRows = (buildId: unknown): Row[] => (h.db.tables.notifications ?? [])
    .filter((n) => n.source === 'blueprint' && n.source_id === String(buildId) && n.kind === 'action');
const openTo = (buildId: unknown): number[] => owedRows(buildId).filter((n) => n.resolved_at == null).map((n) => Number(n.user_id)).sort((a, b) => a - b);
const CRAFT_ID = 905;
const grant = (roleId: number, name: string) => (h.db.tables.role_permissions as Row[]).push({ role_id: roleId, permission_id: CRAFT_ID, permission: { name } });

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    (h.db.tables.permissions as Row[]).push({ id: CRAFT_ID, name: 'blueprint:craft' });
    const org = h.db.tables.organizations.find((o) => o.id === ORG_A)!;
    org.features = { ...(org.features as Row), blueprints: { enabled: true } };
    let buildIds = 400;
    h.db.idFor.blueprint_requests = () => ++buildIds;
    h.db.tables.blueprint_requests = [];
    h.db.tables.notifications = [];
    h.db.tables.quartermaster_inventory_movements = [];
    h.db.tables.blueprints = [{ id: BP, organization_id: ORG_A, owner_id: A_MEMBER, qm_catalog_id: 61, item_name: 'Arclight pistol', offers_crafting: true }];
    // Who can craft: the Traders (11, 12, 16 who left and 18 who is banned), the Member role (13, the buyer), the role named Admin (14) and,
    // by a custom grant, the Client role (15).
    for (const role of [105, 102, 106, 101]) grant(role, 'blueprint:craft');
    for (const o of [ORG_A, ORG_B]) { invalidateFeatureCache(o); invalidateOrgEnforcementCache(o); }
});

/** A's member orders 4 in two stages of 2 from the org's build listing; a holder (11) accepts. */
async function order(): Promise<string> {
    Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!, {
        blueprint_id: BP, lead_time_days: 5, build_capacity: 3, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal',
    });
    const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 4, stages: [{ quantity: 2, amountUec: 200 }, { quantity: 2, amountUec: 200 }] }, A_MEMBER, ORG_A);
    await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
    return c.id;
}

describe('a contract build is owed to the members who can take it', () => {
    it('each build of an accepted order: "New crafting request" to the crafters, never the accepter, the buyer, a Client, one banned or one who left', async () => {
        await order();
        expect(builds()).toHaveLength(2);
        for (const b of builds()) {
            expect(openTo(b.id)).toEqual([A_HOLDER_2, A_NAMED_ADMIN]);
            expect(owedRows(b.id)[0]).toMatchObject({
                organization_id: ORG_A, type: 'request', category: 'work', title: 'New crafting request',
                body: 'A new crafting request is open on the board.', link: `?view=blueprints&request=${b.id}`,
            });
        }
    });

    it('owed once: owing the contract again writes no second row to anyone already owed', async () => {
        const cid = await order();
        const before = (h.db.tables.notifications ?? []).length;
        expect(await bp.oweContractBuilds(ORG_A, cid)).toBe(0);
        expect((h.db.tables.notifications ?? []).length).toBe(before);
    });

    it('a release owes the build again, never to the buyer or the releaser, and nothing once the contract has ended', async () => {
        const cid = await order();
        const [first] = builds();
        // 12 claimed it (the claim closed every row), then released it: back on the board.
        for (const n of owedRows(first.id)) Object.assign(n, { resolved_at: '2026-11-22T00:00:00Z', resolved_by: 'user:12' });
        expect(await bp.oweContractBuilds(ORG_A, cid, { onlyIds: [Number(first.id)], alsoExclude: [A_HOLDER_2] })).toBe(1);
        expect(openTo(first.id)).toEqual([A_NAMED_ADMIN]);
        Object.assign(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!, { status: 'cancelled' });
        for (const n of owedRows(first.id)) Object.assign(n, { resolved_at: '2026-11-22T00:00:00Z', resolved_by: 'system:x' });
        expect(await bp.oweContractBuilds(ORG_A, cid, { onlyIds: [Number(first.id)] })).toBe(0);
        expect(openTo(first.id)).toEqual([]);
    });
});

describe('every path that resolves it', () => {
    it('the contract cancelled: every build\'s rows close for every crafter', async () => {
        const cid = await order();
        await mkt.cancelMarketplaceContract(cid, A_MEMBER, ORG_A, 'Found them elsewhere');
        for (const b of builds()) {
            expect(openTo(b.id)).toEqual([]);
            expect(owedRows(b.id).every((n) => n.resolved_by === 'system:contract_ended')).toBe(true);
        }
    });

    it('a build taken back: its rows close as taken back', async () => {
        const cid = await order();
        const ids = builds().map((b) => Number(b.id));
        // The accept did not go through after all (the contract is not taken on): the take-back withdraws every build.
        Object.assign(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!, { status: 'proposed' });
        const stages = K.stagesOf(h.db, cid).map((s) => ({ id: Number(s.id), quantity: Number(s.quantity) }));
        await bp.takeBackContractBuilds(ORG_A, { contractId: cid, listingId: L_ORG, capacity: 3, requesterId: A_HOLDER_1, item: { qmCatalogId: 61, itemName: 'Arclight pistol' }, stages } as never, ids);
        expect(builds()).toEqual([]);
        for (const id of ids) {
            expect(openTo(id)).toEqual([]);
            expect(owedRows(id).every((n) => n.resolved_by === 'system:taken_back')).toBe(true);
        }
    });

    it('the contract completed: a build left on the board stops being owed', async () => {
        const cid = await order();
        const [first] = builds();
        await bp.resolveContractBuildsOwed(ORG_A, cid);
        expect(openTo(first.id)).toEqual([]);
        // Read in the seller's org only: another org's id resolves nothing there.
        h.db.tables.notifications = [];
        await bp.oweContractBuilds(ORG_A, cid);
        await bp.resolveContractBuildsOwed(ORG_B, cid);
        expect(openTo(first.id)).toEqual([A_HOLDER_2, A_NAMED_ADMIN]);
    });
});
