import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The armoury as a source
// =============================================================================
// An armoury line is listed only by the org (create_org_listing / update_org_listing), behind qm:manage, the line asserted
// in the caller's org first (another org's line is a cross-org SecurityDenial before anything is written), on a sale only,
// at most on hand less held less the item's level at its place, refused in words past it. Accepted, the contract holds the
// line (036 quantity_held, read on the armoury's reads). Each stage's delivery writes ONE armoury 'sale' (a second
// delivery of the stage writes nothing), and a cancel from delivered answers each with its sale_reversal, chained to the
// stage, once. The real writers run on the row-store fake.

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
const { installArmoury } = await import('./fixtures/marketplaceStageSql');
const mkt = await import('../lib/db/marketplace');
const { createOrgListing, updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { unwindCancelledStage } = await import('../lib/db/marketplace/unwind');
const qm = await import('../lib/db/quartermaster');
const { quartermasterActions } = await import('../api/actions/quartermaster');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { HELD_FOR_BUYER } = await import('../lib/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, SELL } = W;

const KIT = 501;        // A's line: item 61 at Hangar 3, pristine, ten on hand
const KIT_USED = 503;   // the same item at the same place, used, five on hand
const KIT_B = 551;      // B's line
const PLACE = 31;
const holder = { organizationId: ORG_A, userId: A_HOLDER_1, permissions: [SELL, 'qm:manage'] };
const sale = (over: Record<string, unknown> = {}) => ({ kind: 'item', listingType: 'sell', title: 'Arclight pistols', quantity: 4, priceUec: 100, qmInventoryId: KIT, ...over });

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const stages = (cid: string) => K.stagesOf(h.db, cid);
const kitMoves = (pred: (m: Row) => boolean = () => true) => (h.db.tables.quartermaster_inventory_movements ?? []).filter(pred);
const onHand = (inv: number) => kitMoves((m) => m.inventory_id === inv).reduce((n, m) => n + Number(m.delta), 0);
const listingsWritten = () => h.db.writes.filter((w) => w.table === 'marketplace_listings' && w.verb !== 'delete');
const heldOf = async (inv: number) => (await qm.inventoryQuantities(ORG_A, [inv])).get(inv)?.held;

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    installArmoury(h.db);
    h.db.tables.organizations.find((o) => o.id === ORG_A)!.features = {
        ...(h.db.tables.organizations.find((o) => o.id === ORG_A)!.features as Row),
        quartermaster: { enabled: true },
    };
    h.db.tables.quartermaster_locations = [{ id: PLACE, organization_id: ORG_A, name: 'Hangar 3', archived_at: null }];
    h.db.tables.quartermaster_inventory.push(
        { id: KIT, organization_id: ORG_A, catalog_id: 61, custom_name: null, location_id: PLACE, condition: 'pristine', is_archived: false },
        { id: KIT_USED, organization_id: ORG_A, catalog_id: 61, custom_name: null, location_id: PLACE, condition: 'used', is_archived: false },
        { id: KIT_B, organization_id: ORG_B, catalog_id: 61, custom_name: null, location_id: 41, condition: 'pristine', is_archived: false },
    );
    h.db.tables.quartermaster_inventory_movements.push(
        { id: 'k-1', organization_id: ORG_A, inventory_id: KIT, delta: 10, reason: 'initial' },
        { id: 'k-2', organization_id: ORG_A, inventory_id: KIT_USED, delta: 5, reason: 'initial' },
        { id: 'k-3', organization_id: ORG_B, inventory_id: KIT_B, delta: 10, reason: 'initial' },
    );
    h.db.tables.quartermaster_levels = [];
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** A's own listing sells from KIT; a member of A buys `quantity` in the stages given, accepted by a holder. */
async function armourySale(quantity: number, stagePlan?: Array<{ quantity: number; amountUec: number }>): Promise<string> {
    Object.assign(listing(L_ORG), { qm_inventory_id: KIT, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
    const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity, ...(stagePlan ? { stages: stagePlan } : {}) }, A_MEMBER, ORG_A);
    await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A);
    return c.id;
}

describe('an armoury line is listed by the org, behind qm:manage, from its own org', () => {
    it('a holder with qm:manage lists from the line; the listing names it', async () => {
        const l = await createOrgListing(sale(), holder);
        expect(h.db.tables.marketplace_listings.find((r) => r.id === l.id)).toMatchObject({ by_org: true, qm_inventory_id: KIT, warehouse_stock_id: null });
    });

    it('without qm:manage: a SecurityDenial, nothing written', async () => {
        const e = await createOrgListing(sale(), { ...holder, permissions: [SELL] }).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.denied' });
        expect(listingsWritten()).toEqual([]);
    });

    it('another org\'s line is a cross-org SecurityDenial before the permission is asked, on create and on update', async () => {
        for (const perms of [[SELL, 'qm:manage'], [SELL]]) {
            const e = await createOrgListing(sale({ qmInventoryId: KIT_B }), { ...holder, permissions: perms }).catch((x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        const e = await updateOrgListing(L_ORG, { qmInventoryId: KIT_B }, holder).catch((x: unknown) => x);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        expect(listingsWritten()).toEqual([]);
        expect(listing(L_ORG).qm_inventory_id).toBeNull();
    });

    it('a listing that buys, an archived line, and Quartermaster off are refused in words', async () => {
        await expect(createOrgListing(sale({ listingType: 'buy' }), holder)).rejects.toThrow('The armoury sells its kit. A listing that buys cannot name an armoury line.');
        h.db.tables.quartermaster_inventory.find((i) => i.id === KIT)!.is_archived = true;
        await expect(createOrgListing(sale(), holder)).rejects.toThrow('That armoury line is archived. Restore it to sell from it.');
        h.db.tables.quartermaster_inventory.find((i) => i.id === KIT)!.is_archived = false;
        h.db.tables.organizations.find((o) => o.id === ORG_A)!.features = { ...(h.db.tables.organizations.find((o) => o.id === ORG_A)!.features as Row), quartermaster: { enabled: false } };
        invalidateFeatureCache(ORG_A);
        await expect(createOrgListing(sale(), holder)).rejects.toMatchObject({ clientCode: 'QUARTERMASTER_OFF', httpStatus: 409 });
        expect(listingsWritten()).toEqual([]);
    });

    it('one source: a stock-linked listing cannot also name an armoury line', async () => {
        listing(L_ORG).warehouse_stock_id = K.STOCK_A;
        await expect(updateOrgListing(L_ORG, { qmInventoryId: KIT }, holder)).rejects.toThrow('A listing sells from one source');
        expect(listingsWritten()).toEqual([]);
    });
});

describe('a sell listing offers at most what the armoury can spare', () => {
    it('on hand less held: past it refused in words, naming the place and the most', async () => {
        await armourySale(3);
        expect(await heldOf(KIT)).toBe(3);
        const e = await createOrgListing(sale({ quantity: 8 }), holder).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', httpStatus: 409, clientData: { most: 7, place: 'Hangar 3' } });
        expect((e as Error).message).toBe('The armoury at Hangar 3 can list at most 7 of this. 3 is sold and held for buyers.');
        // The create answers the id alone; the row it wrote carries the title.
        const made = await createOrgListing(sale({ quantity: 7 }), holder);
        expect(made).toEqual({ id: expect.any(String) });
        expect(h.db.tables.marketplace_listings.find((l) => l.id === made.id)).toMatchObject({ title: 'Arclight pistols' });
    });

    it('less the item\'s level at its place, counted over every condition line there', async () => {
        h.db.tables.quartermaster_levels = [{ id: 1, organization_id: ORG_A, location_id: PLACE, catalog_id: 61, custom_name: null, min_level: 8 }];
        // The item at another place, and an archived line at this one, are not this place's item.
        h.db.tables.quartermaster_inventory.push(
            { id: 504, organization_id: ORG_A, catalog_id: 61, custom_name: null, location_id: 32, condition: 'pristine', is_archived: false },
            { id: 505, organization_id: ORG_A, catalog_id: 61, custom_name: null, location_id: PLACE, condition: 'damaged', is_archived: true },
        );
        h.db.tables.quartermaster_inventory_movements.push(
            { id: 'k-4', organization_id: ORG_A, inventory_id: 504, delta: 50, reason: 'initial' },
            { id: 'k-5', organization_id: ORG_A, inventory_id: 505, delta: 50, reason: 'initial' },
        );
        // The item holds 15 at Hangar 3 (10 pristine, 5 used); keeping 8 leaves 7 to sell from the pristine line.
        const e = await createOrgListing(sale({ quantity: 8 }), holder).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', clientData: { most: 7 } });
        expect((e as Error).message).toBe('The armoury at Hangar 3 can list at most 7 of this. It keeps 8 back for its level.');
        await expect(createOrgListing(sale({ quantity: 7 }), holder)).resolves.toBeTruthy();
        // A level the line alone could meet still never lets a sale take more than the line holds.
        h.db.tables.quartermaster_levels[0].min_level = 1;
        await expect(createOrgListing(sale({ quantity: 11 }), holder)).rejects.toMatchObject({ clientData: { most: 10 } });
    });

    it('an edit raising the quantity is checked again; so is putting a closed listing back on sale', async () => {
        Object.assign(listing(L_ORG), { qm_inventory_id: KIT, quantity: 4 });
        await expect(updateOrgListing(L_ORG, { quantity: 11 }, holder)).rejects.toMatchObject({ clientCode: 'BELOW_LEVEL' });
        expect(listingsWritten()).toEqual([]);
        listing(L_ORG).status = 'closed';
        h.db.tables.quartermaster_inventory_movements.push({ id: 'k-loss', organization_id: ORG_A, inventory_id: KIT, delta: -8, reason: 'loss' });
        await expect(updateOrgListing(L_ORG, { status: 'active' }, holder)).rejects.toMatchObject({ clientCode: 'BELOW_LEVEL', clientData: { most: 2 } });
        expect(listing(L_ORG).status).toBe('closed');
    });

    it('accept takes a sale on only while the line spares it now: of two listings of one line, the second accept is refused in words', async () => {
        let n = 0; // a listing id is a UUID (an offer resolves it through the listing read, which refuses any other shape)
        h.db.idFor.marketplace_listings = () => `a1000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
        const a = await createOrgListing(sale({ title: 'Pistols A', quantity: 10 }), holder);
        const b = await createOrgListing(sale({ title: 'Pistols B', quantity: 10 }), holder);
        const ca = await mkt.proposeMarketplaceContract({ listingId: a.id, quantity: 10 }, A_MEMBER, ORG_A);
        const cb = await mkt.proposeMarketplaceContract({ listingId: b.id, quantity: 10 }, W.A_NAMED_ADMIN, ORG_A);
        await mkt.acceptMarketplaceContract(ca.id, A_HOLDER_1, ORG_A);
        expect(contract(ca.id).status).toBe('accepted');
        const e = await mkt.acceptMarketplaceContract(cb.id, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', httpStatus: 409, clientData: { most: 0, place: 'Hangar 3' } });
        expect((e as Error).message).toBe('The armoury at Hangar 3 can spare 0 of this now. 10 is sold and held for buyers.');
        expect(contract(cb.id).status).toBe('proposed');
        expect(listing(b.id).quantity_claimed ?? 0).toBe(0);
        expect(await heldOf(KIT)).toBe(10);
    });

    it('045: the accept is the function, under the line\'s lock: the listing\'s org, the line and quantity from the contract, the server\'s stamps', async () => {
        const cid = await armourySale(3);
        expect(h.db.rpcCalls.filter((c) => c.name === 'marketplace_accept_line')).toEqual([{ name: 'marketplace_accept_line', args: {
            p_org: ORG_A, p_contract: cid, p_kind: 'armoury', p_line: KIT, p_qty: 3,
            p_stamps: { accepted_at: expect.any(String), updated_at: expect.any(String) },
        } }]);
        expect(contract(cid)).toMatchObject({ status: 'accepted', qm_inventory_id: KIT });
    });

    it('Quartermaster switched off after the offer: the accept is refused in words, the contract stays proposed, nothing held', async () => {
        Object.assign(listing(L_ORG), { qm_inventory_id: KIT, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3 }, A_MEMBER, ORG_A);
        h.db.tables.organizations.find((o) => o.id === ORG_A)!.features = { ...(h.db.tables.organizations.find((o) => o.id === ORG_A)!.features as Row), quartermaster: { enabled: false } };
        invalidateFeatureCache(ORG_A);
        const e = await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'QUARTERMASTER_OFF', httpStatus: 409 });
        expect(h.db.rpcCalls.filter((x) => x.name === 'marketplace_accept_line')).toEqual([]);
        expect(contract(c.id).status).toBe('proposed');
        expect(contract(c.id).qm_inventory_id ?? null).toBeNull();
        expect(listing(L_ORG).quantity_claimed ?? 0).toBe(0);
    });

    it('045: NOT_SPARE from under the lock is BELOW_LEVEL\'s sentence, the most from the function, what is held read after it', async () => {
        Object.assign(listing(L_ORG), { qm_inventory_id: KIT, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 4 }, A_MEMBER, ORG_A);
        // Another accept of this line commits inside the window: on hand less held is now 2, and the stand-in reads it after the lock.
        h.db.beforeUpdate = { table: 'marketplace_contracts', run: () => { h.db.tables.quartermaster_inventory_movements.push({ id: 'k-out', organization_id: ORG_A, inventory_id: KIT, delta: -8, reason: 'issue' }); } };
        const e = await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', httpStatus: 409, clientData: { most: 2, place: 'Hangar 3' } });
        expect((e as Error).message).toBe('The armoury at Hangar 3 can spare 2 of this now.');
        expect(contract(c.id).status).toBe('proposed');
        expect(listing(L_ORG).quantity_claimed ?? 0).toBe(0);
    });

    it('045: the place could not be read after the refusal: still refused in words, with the most', async () => {
        h.db.rpcHandlers.marketplace_accept_line = () => ({ data: null, error: { code: 'P0001', message: 'NOT_SPARE', details: '3' } });
        Object.assign(listing(L_ORG), { qm_inventory_id: KIT, quantity: 10, price_uec: 100, price_type: 'per_unit', visibility: 'internal' });
        const c = await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 4 }, A_MEMBER, ORG_A);
        h.db.readErrors.v_qm_inventory_with_qty = () => ({ code: '57014', message: 'timeout' });
        const e = await mkt.acceptMarketplaceContract(c.id, A_HOLDER_1, ORG_A).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'BELOW_LEVEL', clientData: { most: 3, place: 'that place' } });
        expect((e as Error).message).toBe('The armoury at that place can spare 3 of this now.');
    });
});

describe('what a sale holds, the armoury never issues (036\'s check, through the app\'s issue paths)', () => {
    const kitIssue = { organizationId: ORG_A, userId: A_HOLDER_2, issuedToUserId: A_MEMBER };

    it('the armoury\'s reads carry the held figure', async () => {
        await armourySale(4);
        const items = await qm.listInventory(ORG_A);
        expect(items.find((i) => i.id === KIT)).toMatchObject({ quantityOnHand: 10, quantityHeld: 4 });
        expect(items.find((i) => i.id === KIT_USED)).toMatchObject({ quantityOnHand: 5, quantityHeld: 0 });
    });

    it('a direct issue taking held kit is refused in words (409), nothing issued; one leaving it issues', async () => {
        await armourySale(8);
        const e = await quartermasterActions['qm:issue_direct']({ ...kitIssue, inventoryId: KIT, quantity: 3 } as never).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'HELD_FOR_BUYER', httpStatus: 409, message: HELD_FOR_BUYER });
        expect(h.db.tables.quartermaster_issuances).toEqual([]);
        await expect(quartermasterActions['qm:issue_direct']({ ...kitIssue, inventoryId: KIT, quantity: 2 } as never)).resolves.toMatchObject({ issuanceId: expect.any(Number) });
        expect(onHand(KIT)).toBe(8);
    });

    it('a bulk issue with one line taking held kit refuses the lot, naming the line', async () => {
        await armourySale(8);
        h.db.tables.quartermaster_inventory.find((i) => i.id === KIT)!.custom_name = 'Arclight';
        const e = await quartermasterActions['qm:issue_bulk']({ ...kitIssue, lines: [{ inventoryId: KIT_USED, quantity: 1 }, { inventoryId: KIT, quantity: 3 }] } as never).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'HELD_FOR_BUYER', httpStatus: 409, message: 'Some of the Arclight is sold and held for a buyer.', clientData: { inventoryId: KIT } });
        expect(h.db.tables.quartermaster_issuances).toEqual([]);
    });

    it('fulfilling a request that would take held kit is refused in words, the request left asked', async () => {
        await armourySale(8);
        h.db.tables.quartermaster_issuances.push({ id: 9101, organization_id: ORG_A, inventory_id: KIT, issued_to_user_id: A_MEMBER, quantity: 3, status: 'requested' });
        const e = await quartermasterActions['qm:fulfil_issuance']({ organizationId: ORG_A, userId: A_HOLDER_2, issuanceId: 9101 } as never).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'HELD_FOR_BUYER', httpStatus: 409, message: HELD_FOR_BUYER });
        expect(h.db.tables.quartermaster_issuances[0].status).toBe('requested');
    });

    it('with nothing held, every issue path works as before', async () => {
        h.db.tables.quartermaster_issuances.push({ id: 9102, organization_id: ORG_A, inventory_id: KIT, issued_to_user_id: A_MEMBER, quantity: 3, status: 'requested' });
        await expect(quartermasterActions['qm:issue_direct']({ ...kitIssue, inventoryId: KIT, quantity: 3 } as never)).resolves.toBeTruthy();
        await expect(quartermasterActions['qm:issue_bulk']({ ...kitIssue, lines: [{ inventoryId: KIT, quantity: 2 }] } as never)).resolves.toBeTruthy();
        await expect(quartermasterActions['qm:fulfil_issuance']({ organizationId: ORG_A, userId: A_HOLDER_2, issuanceId: 9102 } as never)).resolves.toEqual({ applied: true });
        expect(onHand(KIT)).toBe(2);
    });
});

describe('the armoury never goes below zero (076)', () => {
    const kitIssue = { organizationId: ORG_A, userId: A_HOLDER_2, issuedToUserId: A_MEMBER };
    const SHORT = 'There is not enough of this on hand. Restock the line or count it first.';
    const caught = (p: Promise<unknown>) => p.catch((x: unknown) => x);
    const adjust = (delta: number, reason = 'loss') => quartermasterActions['qm:adjust_inventory']({ organizationId: ORG_A, userId: A_HOLDER_2, inventoryId: KIT, delta, reason } as never);

    it('a direct issue past what is on hand is a 409 in words with nothing issued; exactly what is on hand issues', async () => {
        const e = await caught(quartermasterActions['qm:issue_direct']({ ...kitIssue, inventoryId: KIT, quantity: 11 } as never));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'NOT_ENOUGH_ON_HAND', httpStatus: 409, message: SHORT });
        expect(h.db.tables.quartermaster_issuances).toEqual([]);
        await expect(quartermasterActions['qm:issue_direct']({ ...kitIssue, inventoryId: KIT, quantity: 10 } as never)).resolves.toMatchObject({ issuanceId: expect.any(Number) });
        expect(onHand(KIT)).toBe(0);
    });

    it('a kit with one short line issues nothing and says which line', async () => {
        h.db.tables.quartermaster_inventory.find((i) => i.id === KIT_USED)!.custom_name = 'Medkit';
        const lines = [{ inventoryId: KIT, quantity: 1 }, { inventoryId: KIT_USED, quantity: 6 }];
        const e = await caught(quartermasterActions['qm:issue_bulk']({ ...kitIssue, lines } as never));
        expect(e).toMatchObject({
            clientCode: 'NOT_ENOUGH_ON_HAND', httpStatus: 409, clientData: { inventoryId: KIT_USED },
            message: 'There is not enough Medkit on hand. Restock the line or count it first.',
        });
        expect(h.db.tables.quartermaster_issuances).toEqual([]);
    });

    it('a short line whose name cannot be read is still refused in words', async () => {
        const row = h.db.tables.quartermaster_inventory.find((i) => i.id === KIT)!;
        Object.assign(row, { catalog_id: null, custom_name: null });
        const e = await caught(quartermasterActions['qm:issue_bulk']({ ...kitIssue, lines: [{ inventoryId: KIT, quantity: 11 }] } as never));
        expect(e).toMatchObject({ clientCode: 'NOT_ENOUGH_ON_HAND', message: SHORT });
    });

    it('a member may still ask for a line with none left; approving it is refused until it is restocked, and the ask waits', async () => {
        await adjust(-10);
        await expect(quartermasterActions['qm:request_issuance']({ organizationId: ORG_A, userId: A_MEMBER, inventoryId: KIT, quantity: 1 } as never)).resolves.toMatchObject({ status: 'requested' });
        // The fake names a new row by a uuid; an issuance's id is a number.
        const ask = Object.assign(h.db.tables.quartermaster_issuances[0], { id: 9103 });
        const approve = () => quartermasterActions['qm:fulfil_issuance']({ organizationId: ORG_A, userId: A_HOLDER_2, issuanceId: ask.id } as never);
        expect(await caught(approve())).toMatchObject({ clientCode: 'NOT_ENOUGH_ON_HAND', httpStatus: 409, message: SHORT });
        expect(ask.status).toBe('requested');
        await adjust(2, 'adjust');
        await expect(approve()).resolves.toEqual({ applied: true });
    });

    it('a loss past what is on hand is a 409 in words; one down to none is recorded', async () => {
        expect(await caught(adjust(-11))).toMatchObject({ clientCode: 'NOT_ENOUGH_ON_HAND', httpStatus: 409, message: 'Fewer are on hand now than this shows. Close this and open the line again.' });
        expect(onHand(KIT)).toBe(10);
        await adjust(-10);
        expect(onHand(KIT)).toBe(0);
    });
});

describe('each stage\'s delivery is one armoury sale; a cancel\'s unwinding reverses each, chained, once', () => {
    const stagePlan = [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }];

    it('the accept holds the line; each stage writes ONE sale of its load and frees its hold; a second delivery writes nothing', async () => {
        const cid = await armourySale(3, stagePlan);
        expect(contract(cid).qm_inventory_id).toBe(KIT);
        expect(await heldOf(KIT)).toBe(3);
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(kitMoves((m) => m.related_contract_id === cid)).toEqual([
            expect.objectContaining({ organization_id: ORG_A, inventory_id: KIT, delta: -1, reason: 'sale', related_stage_id: s1.id }),
        ]);
        expect(await heldOf(KIT)).toBe(2);
        await expect(mkt.deliverContractStage(cid, s1.id, A_HOLDER_2, ORG_A)).rejects.toMatchObject({ clientCode: 'STAGE_ALREADY_DELIVERED' });
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_2, ORG_A);
        expect(kitMoves((m) => m.related_contract_id === cid).map((m) => [m.related_stage_id, m.delta, m.reason])).toEqual([[s1.id, -1, 'sale'], [s2.id, -2, 'sale']]);
        expect(onHand(KIT)).toBe(7);
        expect(await heldOf(KIT)).toBe(0);
        expect(contract(cid).status).toBe('delivered');
    });

    it('cancelled from delivered: each sale answered by its sale_reversal on the stage and the contract; the retry adds none', async () => {
        const cid = await armourySale(3, stagePlan);
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        const out = await mkt.cancelMarketplaceContract(cid, A_MEMBER, ORG_A, 'The pistols never reached the hangar');
        expect(out.outcome).toBe('unwind');
        const reversals = () => kitMoves((m) => m.related_contract_id === cid && m.reason === 'sale_reversal');
        expect(reversals().map((m) => [m.related_stage_id, m.delta, m.organization_id])).toEqual([[s1.id, 1, ORG_A], [s2.id, 2, ORG_A]]);
        expect(onHand(KIT)).toBe(10);
        await unwindCancelledStage(ORG_A, cid, s1.id, () => A_HOLDER_2);
        expect(reversals()).toHaveLength(2);
        expect(String(reversals()[0].notes)).not.toContain('never reached');
    });

    it('a delivery with too little on hand moves nothing and is refused in words', async () => {
        const cid = await armourySale(3, stagePlan);
        h.db.tables.quartermaster_inventory_movements.push({ id: 'k-lost', organization_id: ORG_A, inventory_id: KIT, delta: -10, reason: 'loss' });
        const [s1] = stages(cid);
        await expect(mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'NOT_ENOUGH_STOCK' });
        expect(kitMoves((m) => m.related_contract_id === cid)).toEqual([]);
    });

    it('B\'s armoury is never touched by A\'s sale', async () => {
        const cid = await armourySale(3, stagePlan);
        for (const s of stages(cid)) await mkt.deliverContractStage(cid, s.id, A_HOLDER_1, ORG_A);
        expect(kitMoves((m) => m.organization_id === ORG_B && m.id !== 'k-3')).toEqual([]);
    });
});
