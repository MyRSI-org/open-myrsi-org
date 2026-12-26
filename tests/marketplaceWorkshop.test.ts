import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The workshop as a source
// =============================================================================
// A blueprint is listed only by the org (create_org_listing / update_org_listing), behind blueprint:manage, the blueprint
// in the caller's org first, a sale of an item, while Blueprints is on and the blueprint is offered for crafting, with its
// lead time and capacity. Accepting an offer on it raises one build per stage in the listing's org (the accepting member
// its requester, the contract and stage named) and holds no crate; past the listing's capacity of open builds it is
// refused in words and keeps nothing. A build's handover delivers its stage, writing no stock movement, and the stage's
// money follows as any goods sale's. While the seller's Blueprints is off a build's stage cannot be delivered: refused in
// words, the contract says so, and either side may cancel. The real writers run on the row-store fake; 036's stage
// functions stand in (tests/fixtures/marketplaceStageSql.ts.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({
    sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined,
    sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined,
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const mkt = await import('../lib/db/marketplace');
const { createOrgListing, updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const bp = await import('../lib/db/blueprints');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { MARKETPLACE_WORDS } = await import('../lib/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, ACCOUNT_A, SELL } = W;

const BP = 301;        // A's blueprint, offered for crafting by A's member
const BP_HELD = 302;   // A's blueprint its owner does not offer
const BP_B = 351;      // B's blueprint
const holder = { organizationId: ORG_A, userId: A_HOLDER_1, permissions: [SELL, 'blueprint:manage'] };
const build = (over: Record<string, unknown> = {}) => ({
    kind: 'item', listingType: 'sell', title: 'Arclight pistols, made to order', quantity: 6, priceUec: 100,
    blueprintId: BP, leadTimeDays: 5, buildCapacity: 3, ...over,
});

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const stages = (cid: string) => K.stagesOf(h.db, cid);
const builds = (pred: (b: Row) => boolean = () => true) => (h.db.tables.blueprint_requests ?? []).filter(pred);
const buildOf = (stageId: unknown) => builds((b) => b.marketplace_stage_id === stageId)[0];
const listingsWritten = () => h.db.writes.filter((w) => w.table === 'marketplace_listings' && w.verb !== 'delete');
const stockMoves = () => [...(h.db.tables.warehouse_movements ?? []), ...(h.db.tables.quartermaster_inventory_movements ?? [])];
const setBlueprints = (enabled: boolean) => {
    const org = h.db.tables.organizations.find((o) => o.id === ORG_A)!;
    org.features = { ...(org.features as Row), blueprints: { enabled } };
    invalidateFeatureCache(ORG_A);
};
/** The crafter takes the build and has it ready (blueprint:claim_request, blueprint:mark_ready), as the fake's rows. */
const readyBy = (stageId: unknown, crafterId: number) => Object.assign(buildOf(stageId), { status: 'ready', crafter_id: crafterId });

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    setBlueprints(true);
    let buildIds = 400;
    h.db.idFor.blueprint_requests = () => ++buildIds;
    h.db.tables.blueprint_requests = [];
    h.db.tables.quartermaster_inventory_movements = [];
    h.db.tables.blueprints = [
        { id: BP, organization_id: ORG_A, owner_id: A_MEMBER, qm_catalog_id: 61, item_name: 'Arclight pistol', offers_crafting: true },
        { id: BP_HELD, organization_id: ORG_A, owner_id: A_MEMBER, qm_catalog_id: 62, item_name: 'Karna rifle', offers_crafting: false },
        { id: BP_B, organization_id: ORG_B, owner_id: 21, qm_catalog_id: 61, item_name: 'Arclight pistol', offers_crafting: true },
    ];
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** A's own listing is a build of BP; a member of A orders `quantity` in the stages given; a holder accepts. */
async function order(quantity: number, plan?: Array<{ quantity: number | null; amountUec: number }>, accept = true, buyer = A_MEMBER): Promise<string> {
    Object.assign(listing(L_ORG), { blueprint_id: BP, lead_time_days: 5, build_capacity: 3, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
    const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity, ...(plan ? { stages: plan } : {}) }, buyer, ORG_A);
    if (accept) await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
    return c.id;
}

describe('a blueprint is listed by the org, behind blueprint:manage, while it is offered for crafting', () => {
    it('a holder with blueprint:manage lists a build with its lead time, capacity and what the buyer supplies', async () => {
        const l = await createOrgListing(build({ buyerSuppliesNote: '  Bring your own titanium  ' }), holder);
        expect(h.db.tables.marketplace_listings.find((r) => r.id === l.id)).toMatchObject({
            by_org: true, blueprint_id: BP, lead_time_days: 5, build_capacity: 3, buyer_supplies_note: 'Bring your own titanium',
            warehouse_stock_id: null, qm_inventory_id: null,
        });
    });

    it('without blueprint:manage: a SecurityDenial, nothing written', async () => {
        const e = await createOrgListing(build(), { ...holder, permissions: [SELL] }).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.denied' });
        expect(listingsWritten()).toEqual([]);
    });

    it('not a sale of an item, not offered for crafting, Blueprints off, or past one build\'s size: refused in words', async () => {
        await expect(createOrgListing(build({ listingType: 'buy' }), holder)).rejects.toThrow('A build is made to order and sold. A listing that buys cannot name a blueprint.');
        await expect(createOrgListing(build({ kind: 'service', quantity: null }), holder)).rejects.toThrow('A build is an item listing.');
        await expect(createOrgListing(build({ blueprintId: BP_HELD }), holder)).rejects.toThrow('That blueprint is not offered for crafting. Its owner offers it in Blueprints.');
        await expect(createOrgListing(build({ quantity: 10001 }), holder)).rejects.toThrow('A build is listed at most 10000 at a time.');
        setBlueprints(false);
        await expect(createOrgListing(build(), holder)).rejects.toMatchObject({ clientCode: 'BLUEPRINTS_OFF', httpStatus: 409 });
        expect(listingsWritten()).toEqual([]);
    });

    it('its terms are stated within their bounds, and never without a build', async () => {
        await expect(createOrgListing(build({ leadTimeDays: undefined }), holder)).rejects.toThrow('A build states its lead time: 1 to 90 days.');
        await expect(createOrgListing(build({ leadTimeDays: 91 }), holder)).rejects.toThrow('A build states its lead time: 1 to 90 days.');
        await expect(createOrgListing(build({ buildCapacity: 21 }), holder)).rejects.toThrow('A build states how many it can make at once: 1 to 20.');
        await expect(createOrgListing(build({ buyerSuppliesNote: 'x'.repeat(201) }), holder)).rejects.toThrow('What the buyer supplies is at most 200 characters.');
        await expect(createOrgListing(build({ blueprintId: undefined }), holder)).rejects.toThrow('Lead time, capacity and what the buyer supplies belong to a build. Choose its blueprint.');
        expect(listingsWritten()).toEqual([]);
    });

    it('an edit: dropping the blueprint takes its terms with it; a closed build goes back on sale only while it is offered', async () => {
        Object.assign(listing(L_ORG), { blueprint_id: BP, lead_time_days: 5, build_capacity: 3, buyer_supplies_note: 'Titanium' });
        await updateOrgListing(L_ORG, { blueprintId: null }, holder);
        expect(listing(L_ORG)).toMatchObject({ blueprint_id: null, lead_time_days: null, build_capacity: null, buyer_supplies_note: null });

        Object.assign(listing(L_ORG), { blueprint_id: BP, lead_time_days: 5, build_capacity: 3, status: 'closed' });
        h.db.tables.blueprints.find((b) => b.id === BP)!.offers_crafting = false;
        await expect(updateOrgListing(L_ORG, { status: 'active' }, holder)).rejects.toThrow('That blueprint is not offered for crafting.');
        expect(listing(L_ORG).status).toBe('closed');
    });

    it('two edits of different terms crossing both stand: each writes its own column alone', async () => {
        const { marketplaceActions } = await import('../api/actions/marketplace');
        const update = (marketplaceActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_org_listing'];
        const edit = (patch: Record<string, unknown>) => update({ organizationId: ORG_A, userId: A_HOLDER_1, user: { permissions: holder.permissions }, listingId: L_ORG, ...patch });
        Object.assign(listing(L_ORG), { blueprint_id: BP, lead_time_days: 3, build_capacity: 2, buyer_supplies_note: 'Titanium' });
        await Promise.all([edit({ leadTimeDays: 10 }), edit({ buildCapacity: 4 }), edit({ buyerSuppliesNote: 'Tin' })]);
        expect(listing(L_ORG)).toMatchObject({ lead_time_days: 10, build_capacity: 4, buyer_supplies_note: 'Tin' });
    });

    it('an edit of one of a build\'s terms keeps the other two (the listing page sends each alone)', async () => {
        const { marketplaceActions } = await import('../api/actions/marketplace');
        const update = (marketplaceActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_org_listing'];
        const edit = (patch: Record<string, unknown>) => update({ organizationId: ORG_A, userId: A_HOLDER_1, user: { permissions: holder.permissions }, listingId: L_ORG, ...patch });
        Object.assign(listing(L_ORG), { blueprint_id: BP, lead_time_days: 3, build_capacity: 2, buyer_supplies_note: 'Titanium' });
        await edit({ leadTimeDays: 10 });
        expect(listing(L_ORG)).toMatchObject({ blueprint_id: BP, lead_time_days: 10, build_capacity: 2, buyer_supplies_note: 'Titanium' });
        await edit({ buildCapacity: 4 });
        await edit({ buyerSuppliesNote: null });
        expect(listing(L_ORG)).toMatchObject({ blueprint_id: BP, lead_time_days: 10, build_capacity: 4, buyer_supplies_note: null });
    });

    it('an edit: one source (a stock-linked listing names no blueprint), and a quantity past one build\'s size is refused', async () => {
        listing(L_ORG).warehouse_stock_id = K.STOCK_A;
        await expect(updateOrgListing(L_ORG, { blueprintId: BP, leadTimeDays: 5, buildCapacity: 3 }, holder)).rejects.toThrow('A listing sells from one source');
        Object.assign(listing(L_ORG), { warehouse_stock_id: null, blueprint_id: BP, lead_time_days: 5, build_capacity: 3 });
        await expect(updateOrgListing(L_ORG, { quantity: 10001 }, holder)).rejects.toThrow('A build is listed at most 10000 at a time.');
        expect(listingsWritten()).toEqual([]);
    });

    it('the action passes a build\'s terms by name', async () => {
        const { marketplaceActions } = await import('../api/actions/marketplace');
        const create = (marketplaceActions as unknown as Record<string, (p: unknown) => Promise<{ id: string }>>)['marketplace:create_org_listing'];
        const l = await create({ organizationId: ORG_A, userId: A_HOLDER_1, user: { permissions: holder.permissions }, ...build({ buyerSuppliesNote: 'Titanium' }) });
        expect(h.db.tables.marketplace_listings.find((r) => r.id === l.id)).toMatchObject({ blueprint_id: BP, lead_time_days: 5, build_capacity: 3, buyer_supplies_note: 'Titanium' });
    });
});

describe('accepting an offer on a build raises its builds and holds no crate', () => {
    it('one build per stage in the listing\'s org: the accepting member its requester, the contract and stage named', async () => {
        const cid = await order(4, [{ quantity: 1, amountUec: 100 }, { quantity: 3, amountUec: 300 }]);
        const [s1, s2] = stages(cid);
        expect(builds().map((b) => [b.organization_id, b.requester_id, b.crafter_id, b.status, b.marketplace_contract_id, b.marketplace_stage_id, b.quantity, b.item_name, b.qm_catalog_id]))
            .toEqual([
                [ORG_A, A_HOLDER_1, null, 'open', cid, s1.id, 1, 'Arclight pistol', 61],
                [ORG_A, A_HOLDER_1, null, 'open', cid, s2.id, 3, 'Arclight pistol', 61],
            ]);
        // Built, not taken off a shelf: the contract names its blueprint and no stock, and nothing moved.
        expect(contract(cid)).toMatchObject({ status: 'accepted', blueprint_id: BP });
        expect([contract(cid).warehouse_stock_id ?? null, contract(cid).qm_inventory_id ?? null]).toEqual([null, null]);
        expect(stockMoves()).toEqual([]);
    });

    it('past the listing\'s capacity of open builds: refused in words, the offer left as it was and none of its builds kept', async () => {
        const first = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }]);
        const second = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], false);
        const e = await mkt.acceptMarketplaceContract(second, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'AT_CAPACITY', httpStatus: 409, message: MARKETPLACE_WORDS.AT_CAPACITY.words });
        expect(contract(second).status).toBe('proposed');
        expect(builds().map((b) => b.marketplace_contract_id)).toEqual([first, first]);
        expect(listing(L_ORG).quantity_claimed).toBe(2);
        // A build handed over frees its place: the same offer now fits (3 open of 3).
        buildOf(stages(first)[0].id).status = 'delivered';
        await mkt.acceptMarketplaceContract(second, A_HOLDER_1, ORG_A);
        expect(contract(second).status).toBe('accepted');
        expect(builds((b) => b.marketplace_contract_id === second)).toHaveLength(2);
    });

    it('an accept that does not go through keeps none of its builds', async () => {
        const first = await order(6, undefined, false);
        const second = await order(6, undefined, false, A_NAMED_ADMIN);
        await mkt.acceptMarketplaceContract(first, A_HOLDER_1, ORG_A);
        await expect(mkt.acceptMarketplaceContract(second, A_HOLDER_1, ORG_A)).rejects.toThrow('Only 4 unit(s) remaining.');
        expect(builds().map((b) => b.marketplace_contract_id)).toEqual([first]);
        expect(builds((b) => b.marketplace_contract_id === second)).toEqual([]);
        expect(contract(second).status).toBe('proposed');
    });

    it('a blueprint no longer offered, or a stage with no part of the order, is refused in words before anything is kept', async () => {
        const proposed = await order(2, undefined, false);
        h.db.tables.blueprints.find((b) => b.id === BP)!.offers_crafting = false;
        await expect(mkt.acceptMarketplaceContract(proposed, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'BUILD_NOT_OFFERED' });
        expect(builds()).toEqual([]);
        expect(contract(proposed).status).toBe('proposed');
        await expect(order(4, [{ quantity: 4, amountUec: 300 }, { quantity: null, amountUec: 100 }], false, A_NAMED_ADMIN))
            .rejects.toMatchObject({ clientCode: 'BUILD_STAGE_NEEDS_LOAD', httpStatus: 400 });
        // A stage written without a load before this rule (no propose today makes one) is refused at accept too.
        h.db.tables.blueprints.find((b) => b.id === BP)!.offers_crafting = true;
        stages(proposed)[0].quantity = null;
        await expect(mkt.acceptMarketplaceContract(proposed, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'BUILD_STAGE_NEEDS_LOAD' });
        expect(builds()).toEqual([]);
    });

    it('only this listing\'s live contracts hold its places: another listing\'s builds and a cancelled contract\'s do not', async () => {
        const L_OTHER = 'ab000000-0000-4000-8000-0000000000b9';
        h.db.tables.marketplace_listings.push(W.orgListingRow({ id: L_OTHER, blueprint_id: BP, lead_time_days: 5, build_capacity: 3 }));
        h.db.tables.marketplace_contracts.push(
            { id: 'cc000000-0000-4000-8000-0000000000f1', listing_id: L_OTHER, listing_org_id: ORG_A, status: 'accepted' },
            { id: 'cc000000-0000-4000-8000-0000000000f2', listing_id: L_ORG, listing_org_id: ORG_A, status: 'cancelled' },
        );
        for (const [i, c] of [[1, 'f1'], [2, 'f1'], [3, 'f1'], [4, 'f2'], [5, 'f2'], [6, 'f2']] as const) {
            h.db.tables.blueprint_requests.push({ id: 300 + i, organization_id: ORG_A, status: 'open', marketplace_contract_id: `cc000000-0000-4000-8000-0000000000${c}`, marketplace_stage_id: 800 + i });
        }
        const cid = await order(3, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }]);
        expect(contract(cid).status).toBe('accepted');
        expect(builds((b) => b.marketplace_contract_id === cid)).toHaveLength(3);
    });

    it('a stage that already has its build (an accept that died part way) keeps it: no second build', async () => {
        const cid = await order(2, undefined, false);
        const [s1] = stages(cid);
        h.db.tables.blueprint_requests.push({ id: 399, organization_id: ORG_A, requester_id: A_HOLDER_1, status: 'open', marketplace_contract_id: cid, marketplace_stage_id: s1.id, quantity: 2 });
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(builds((b) => b.marketplace_contract_id === cid).map((b) => b.id)).toEqual([399]);
    });

    it('an accept that loses the contract to another write keeps none of its builds', async () => {
        const cid = await order(2, undefined, false);
        h.db.beforeUpdate = { table: 'marketplace_contracts', run: () => { contract(cid).status = 'cancelled'; } };
        await expect(mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A)).rejects.toThrow('This contract changed while you were working on it.');
        expect(builds()).toEqual([]);
    });

    it('a build a crafter claimed in the moment between is cancelled in words, not left on the board', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], false);
        h.db.beforeUpdate = {
            table: 'marketplace_contracts',
            run: () => {
                contract(cid).status = 'cancelled';
                Object.assign(builds((b) => b.marketplace_contract_id === cid)[0], { status: 'claimed', crafter_id: A_HOLDER_2 });
            },
        };
        await expect(mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A)).rejects.toThrow('This contract changed while you were working on it.');
        expect(builds().map((b) => [b.status, b.crafter_id, b.cancel_reason])).toEqual([['cancelled', A_HOLDER_2, 'The trade was not taken on.']]);
    });

    it('a stage whose only build was cancelled is given a new one on accept', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], false);
        const [s1, s2] = stages(cid);
        h.db.tables.blueprint_requests.push({ id: 399, organization_id: ORG_A, requester_id: A_HOLDER_1, status: 'cancelled', marketplace_contract_id: cid, marketplace_stage_id: s1.id, quantity: 1 });
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        const standing = builds((b) => b.marketplace_contract_id === cid && b.status !== 'cancelled');
        expect(standing.map((b) => b.marketplace_stage_id)).toEqual([s1.id, s2.id]);
        expect(standing.map((b) => b.id)).not.toContain(399);
    });

    it('a double click: the click that raised the builds and lost leaves them to the click that won', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], false);
        // Hold the first accept at its reservation read (the first listing read after it wrote its builds), run the second
        // accept to the end (it reads the first's builds and raises none), then let the first go on: it loses at its CAS.
        let armed = false;
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        let blocked!: () => void;
        const isBlocked = new Promise<void>((r) => { blocked = r; });
        h.db.insertGuards.blueprint_requests = () => { armed = true; return null; };
        const client = h.db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> };
        const from = client.from;
        client.from = (table: string) => {
            const q = from(table);
            if (armed && table === 'marketplace_listings') {
                armed = false;
                blocked();
                const [then, ms, s] = [q.then.bind(q), q.maybeSingle.bind(q), q.single.bind(q)];
                q.then = (res: unknown, rej: unknown) => gate.then(() => then(res, rej));
                q.maybeSingle = async () => { await gate; return ms(); };
                q.single = async () => { await gate; return s(); };
            }
            return q;
        };
        try {
            const first = mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A).then(() => null, (e: unknown) => e);
            await isBlocked;
            const firstBuilds = builds((b) => b.marketplace_contract_id === cid).map((b) => b.id);
            expect(firstBuilds).toHaveLength(2);
            await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
            release();
            expect(await first).toMatchObject({ message: 'This contract changed while you were working on it. Refresh and try again.' });
            expect(contract(cid).status).toBe('accepted');
            expect(builds((b) => b.marketplace_contract_id === cid).map((b) => [b.id, b.status])).toEqual(firstBuilds.map((id) => [id, 'open']));
            expect(listing(L_ORG).quantity_claimed).toBe(2);
        } finally {
            client.from = from;
        }
    });

    it('a take-back by another click that lands before this accept\'s CAS: the accept gives each stage its build again', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], false);
        const [s1, s2] = stages(cid);
        // The other click's builds, which this accept reads and relies on; that click loses and takes them back.
        h.db.tables.blueprint_requests.push(
            { id: 397, organization_id: ORG_A, requester_id: A_HOLDER_1, status: 'open', crafter_id: null, marketplace_contract_id: cid, marketplace_stage_id: s1.id, quantity: 1 },
            { id: 398, organization_id: ORG_A, requester_id: A_HOLDER_1, status: 'open', crafter_id: null, marketplace_contract_id: cid, marketplace_stage_id: s2.id, quantity: 1 },
        );
        h.db.beforeUpdate = {
            table: 'marketplace_contracts',
            run: () => { h.db.tables.blueprint_requests = builds((b) => b.marketplace_contract_id !== cid); },
        };
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(contract(cid).status).toBe('accepted');
        expect(builds((b) => b.marketplace_contract_id === cid).map((b) => [b.marketplace_stage_id, b.status])).toEqual([[s1.id, 'open'], [s2.id, 'open']]);
    });

    it('a take-back on a contract taken on goes only for a second build of a stage; one that finds it taken on as it ends raises the missing', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }]);
        const [s1, s2] = stages(cid);
        const input = {
            contractId: cid, listingId: L_ORG, capacity: 3, requesterId: A_HOLDER_1,
            item: { qmCatalogId: 61, itemName: 'Arclight pistol' }, stages: [{ id: s1.id as number, quantity: 1 }, { id: s2.id as number, quantity: 1 }],
        };
        const [b1, b2] = [buildOf(s1.id).id as number, buildOf(s2.id).id as number];
        // A losing click that raised a second build of s1: that one goes, and the builds the stages rely on stay.
        h.db.tables.blueprint_requests.push({ id: 450, organization_id: ORG_A, requester_id: A_HOLDER_1, status: 'open', crafter_id: null, marketplace_contract_id: cid, marketplace_stage_id: s1.id, quantity: 1 });
        await bp.takeBackContractBuilds(ORG_A, input, [450]);
        await bp.takeBackContractBuilds(ORG_A, input, [b1, b2]);
        expect(builds((b) => b.marketplace_contract_id === cid).map((b) => b.id)).toEqual([b1, b2]);
        // A click that read the contract still proposed takes back all of its own; taken on by the time that ends, each stage
        // is given its build again.
        contract(cid).status = 'proposed';
        Object.assign(buildOf(s2.id), { status: 'claimed', crafter_id: A_HOLDER_2 });
        h.db.beforeUpdate = { table: 'blueprint_requests', run: () => { contract(cid).status = 'accepted'; } };
        await bp.takeBackContractBuilds(ORG_A, input, [b1, b2]);
        expect(builds((b) => b.marketplace_contract_id === cid).map((b) => [b.marketplace_stage_id, b.status])).toEqual([
            [s2.id, 'cancelled'], [s1.id, 'open'], [s2.id, 'open'],
        ]);
    });
});

describe('a build\'s handover delivers its stage, and the money follows', () => {
    it('before the handover the seller\'s delivery is refused in words; the crafter\'s handover delivers it, moving no stock', async () => {
        const cid = await order(4, [{ quantity: 1, amountUec: 100 }, { quantity: 3, amountUec: 300 }]);
        const [s1, s2] = stages(cid);
        await expect(mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'BUILD_NOT_READY' });
        expect(s1.delivered_at ?? null).toBeNull();

        readyBy(s1.id, A_HOLDER_2);
        const out = await bp.markBlueprintRequestDelivered(buildOf(s1.id).id as number, A_HOLDER_2, ORG_A);
        expect(out).toMatchObject({ status: 'delivered', stage: { delivered: true, stageId: s1.id, status: 'in_progress', money: { state: 'written' } } });
        expect(s1.delivered_at).toBeTruthy();
        expect(s2.delivered_at ?? null).toBeNull();
        expect(contract(cid).status).toBe('in_progress');
        // The org seller's act, the crafter named as who acted.
        expect(h.db.tables.marketplace_contract_acts.filter((a) => a.act === 'stage_delivered'))
            .toEqual([expect.objectContaining({ actor_id: A_HOLDER_2, side: 'seller', as_org: true, stage_id: s1.id })]);

        readyBy(s2.id, A_HOLDER_2);
        await bp.markBlueprintRequestDelivered(buildOf(s2.id).id as number, A_HOLDER_2, ORG_A);
        expect(contract(cid).status).toBe('delivered');
        expect(stockMoves()).toEqual([]);
    });

    it('the stage\'s money: a receivable on the listing\'s account at each handover, as any goods sale', async () => {
        const cid = await order(4, [{ quantity: 1, amountUec: 100 }, { quantity: 3, amountUec: 300 }]);
        const [s1] = stages(cid);
        expect(K.ledgerOf(h.db)).toEqual([]);
        readyBy(s1.id, A_HOLDER_2);
        await bp.markBlueprintRequestDelivered(buildOf(s1.id).id as number, A_HOLDER_2, ORG_A);
        expect(K.ledgerOf(h.db)).toEqual([expect.objectContaining({
            organization_id: ORG_A, account_id: ACCOUNT_A, status: 'receivable', category: 'cargo_sale', amount: 100,
            source: 'marketplace', source_id: `contract:${cid}:stage:${s1.id}`,
        })]);
    });

    it('a build handed over on a contract no longer live stands; its stage is not delivered and that is said', async () => {
        const cid = await order(2);
        const [s1] = stages(cid);
        await mkt.cancelMarketplaceContract(cid, A_MEMBER, ORG_A, 'Found them elsewhere');
        readyBy(s1.id, A_HOLDER_2);
        const out = await bp.markBlueprintRequestDelivered(buildOf(s1.id).id as number, A_HOLDER_2, ORG_A);
        expect(out).toMatchObject({ status: 'delivered', stage: { delivered: false, code: 'CONTRACT_NOT_LIVE', words: MARKETPLACE_WORDS.CONTRACT_NOT_LIVE.words } });
        expect(buildOf(s1.id).status).toBe('delivered');
        expect(s1.delivered_at ?? null).toBeNull();
        expect(K.ledgerOf(h.db)).toEqual([]);
    });

    const stageActs = () => h.db.tables.marketplace_contract_acts.filter((a) => a.act === 'stage_delivered');

    it('the contract\'s buyer never builds its order: the claim is refused, and a build they hold is not handed over', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], true, A_NAMED_ADMIN);
        const [s1, s2] = stages(cid);
        const e = await bp.claimBlueprintRequest(buildOf(s1.id).id as number, A_NAMED_ADMIN, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.ownership.denied', message: 'You are buying this order, so you cannot build it.' });
        expect(buildOf(s1.id)).toMatchObject({ status: 'open', crafter_id: null });
        // Any other member may take it.
        await expect(bp.claimBlueprintRequest(buildOf(s2.id).id as number, A_HOLDER_2, ORG_A)).resolves.toMatchObject({ status: 'claimed' });
        // A build the buyer holds (claimed before this rule) is not handed over: the build stays ready, the stage undelivered.
        readyBy(s1.id, A_NAMED_ADMIN);
        await expect(bp.markBlueprintRequestDelivered(buildOf(s1.id).id as number, A_NAMED_ADMIN, ORG_A)).rejects.toBeInstanceOf(SecurityDenial);
        expect(buildOf(s1.id).status).toBe('ready');
        expect(s1.delivered_at ?? null).toBeNull();
        expect(stageActs()).toEqual([]);
        expect(K.ledgerOf(h.db)).toEqual([]);
    });

    it('a Client never builds an order the org sells, refused by the Client role id', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }]);
        const [s1] = stages(cid);
        const e = await bp.claimBlueprintRequest(buildOf(s1.id).id as number, W.A_CLIENT, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.role.denied' });
        expect(buildOf(s1.id)).toMatchObject({ status: 'open', crafter_id: null });
        readyBy(s1.id, W.A_CLIENT);
        await expect(bp.markBlueprintRequestDelivered(buildOf(s1.id).id as number, W.A_CLIENT, ORG_A)).rejects.toMatchObject({ auditEvent: 'authz.role.denied' });
        expect(buildOf(s1.id).status).toBe('ready');
        expect(stageActs()).toEqual([]);
    });

    it('the stage\'s delivery is never the buyer\'s or a Client\'s, whoever calls it', async () => {
        const cid = await order(2, [{ quantity: 1, amountUec: 100 }, { quantity: 1, amountUec: 100 }], true, A_NAMED_ADMIN);
        const [s1, s2] = stages(cid);
        Object.assign(buildOf(s1.id), { status: 'delivered', crafter_id: A_NAMED_ADMIN });
        Object.assign(buildOf(s2.id), { status: 'delivered', crafter_id: W.A_CLIENT });
        expect(await mkt.deliverBuildStage(ORG_A, cid, s1.id as number, A_NAMED_ADMIN)).toMatchObject({ delivered: false, stageId: s1.id });
        expect(await mkt.deliverBuildStage(ORG_A, cid, s2.id as number, W.A_CLIENT)).toMatchObject({ delivered: false, stageId: s2.id });
        expect([s1.delivered_at ?? null, s2.delivered_at ?? null]).toEqual([null, null]);
        expect(stageActs()).toEqual([]);
        expect(K.ledgerOf(h.db)).toEqual([]);
        // The crafter who may: delivered.
        expect(await mkt.deliverBuildStage(ORG_A, cid, s1.id as number, A_HOLDER_2)).toMatchObject({ delivered: true });
    });
});

describe('The handover reads the contract as its own org seller\'s, and as nobody else\'s', () => {
    it('another org\'s handover, or a contract whose seller is no longer the org, delivers nothing', async () => {
        const cid = await order(1, [{ quantity: 1, amountUec: 100 }]);
        const [s1] = stages(cid);
        Object.assign(buildOf(s1.id), { status: 'delivered', crafter_id: A_HOLDER_2 });
        // Another org names this contract: not its sale (seller_org_id), the ONE 404 in words, nothing moved.
        expect(await mkt.deliverBuildStage(W.ORG_B, cid, s1.id as number, W.B_HOLDER)).toMatchObject({ delivered: false, stageId: s1.id, code: 'RECORD_GONE' });
        // The org's own handover of a contract it no longer sells as itself (seller_is_org): the same.
        const k = h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
        k.seller_is_org = false;
        expect(await mkt.deliverBuildStage(ORG_A, cid, s1.id as number, A_HOLDER_2)).toMatchObject({ delivered: false, stageId: s1.id, code: 'RECORD_GONE' });
        expect(s1.delivered_at ?? null).toBeNull();
        expect(h.db.tables.marketplace_contract_acts.filter((a) => a.act === 'stage_delivered')).toEqual([]);
        expect(K.ledgerOf(h.db)).toEqual([]);
        // The control: the org's own sale, handed over by its crafter, delivers.
        k.seller_is_org = true;
        expect(await mkt.deliverBuildStage(ORG_A, cid, s1.id as number, A_HOLDER_2)).toMatchObject({ delivered: true });
    });
});

describe('the seller\'s Blueprints off: a build\'s stage cannot be delivered, the contract says so, either side may cancel', () => {
    it('refused in words, nothing delivered or written; the contract carries why; back on, it delivers', async () => {
        const cid = await order(2);
        const [s1] = stages(cid);
        buildOf(s1.id).status = 'delivered';
        setBlueprints(false);
        for (const deliver of [() => mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A)]) {
            const e = await deliver().catch((x: unknown) => x);
            expect(e).toMatchObject({ clientCode: 'BUILDS_OFF', httpStatus: 409, message: MARKETPLACE_WORDS.BUILDS_OFF.words });
        }
        expect(s1.delivered_at ?? null).toBeNull();
        expect(K.ledgerOf(h.db)).toEqual([]);

        setBlueprints(true);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(contract(cid).status).toBe('delivered');
    });

    it('either side cancels: the buyer, and a holder for the org seller', async () => {
        const one = await order(1);
        const two = await order(1);
        setBlueprints(false);
        expect(await mkt.cancelMarketplaceContract(one, A_MEMBER, ORG_A, 'Cannot wait for it')).toMatchObject({ outcome: 'release' });
        expect(await mkt.cancelMarketplaceContract(two, A_HOLDER_2, ORG_A, 'Our workshop is closed')).toMatchObject({ outcome: 'release' });
        expect([contract(one).status, contract(two).status]).toEqual(['cancelled', 'cancelled']);
    });
});
