import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Who reads what across orgs
// =============================================================================
// The shelf, a listing and an offer on it agree on reach: an allied listing crosses only while its org's allied-trade
// grant to the viewer's org is in force and stops the moment it drops; a platform listing only with the viewer's Trade
// beyond switch; a listing whose org is switched off, suspended or locked is gone from the shelf, the ONE 404 on its
// page and refused as an offer. Another org reads a backed listing's net free figure, never on hand, held or the bay,
// and a foreign member seller as the guest label (callsign, else RSI handle, plus the org code), never a name, an avatar
// or an id. 036's shelf SQL is stood in by tests/fixtures/marketplaceShelfSql.ts.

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
const K7 = await import('./fixtures/marketplaceK7World');
const { readShelf } = await import('../lib/db/marketplace/reads/shelf');
const { readListing } = await import('../lib/db/marketplace/reads/listing');
const { readMyListings } = await import('../lib/db/marketplace/reads/myListings');
const { reportListing } = await import('../lib/db/marketplace/moderation');
const mkt = await import('../lib/db/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_MEMBER, B_MEMBER } = W;
const { L_ALLIED, L_INTERNAL, L_STOCK, L_ARMOURY } = K7;
const GONE = { clientCode: 'RECORD_GONE', httpStatus: 404 };

const orgRow = (id: string): Row => h.db.tables.organizations.find((o) => o.id === id) as Row;
const change = (id: string, edit: (o: Row) => void): void => {
    edit(orgRow(id));
    invalidateFeatureCache(id);
    invalidateOrgEnforcementCache(id);
};
const shelfIds = async (org: string = ORG_B): Promise<string[]> => (await readShelf(org, {})).rows.map((r) => r.id);
const offer = (listingId: string) => mkt.proposeMarketplaceContract({ listingId }, B_MEMBER, ORG_B);
const contractsWritten = (): number => h.db.written('marketplace_contracts', 'insert').length;
// Report resolves a listing the page's way, so it answers exactly as the page and the offer do.
const report = (listingId: string) => reportListing({ listingId, reasonCategory: 'misleading' }, { organizationId: ORG_B, userId: B_MEMBER });
const reportsWritten = (): number => h.db.written('marketplace_reports', 'insert').length;

beforeEach(() => {
    h.db.reset();
    K7.seedK7World(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** Gone everywhere for B: off the shelf, the ONE 404 on its page, an offer refused the same way with nothing written. */
async function goneForB(listingId: string): Promise<void> {
    expect(await shelfIds()).not.toContain(listingId);
    await expect(readListing(ORG_B, listingId)).rejects.toMatchObject(GONE);
    await expect(offer(listingId)).rejects.toMatchObject(GONE);
    expect(contractsWritten()).toBe(0);
    await expect(report(listingId)).rejects.toMatchObject(GONE);
    expect(reportsWritten()).toBe(0);
}

describe('an allied listing crosses only under a trade term in force', () => {
    it('reaches the partner while the listing org\'s grant to it is in force', async () => {
        const row = (await readShelf(ORG_B, {})).rows.find((r) => r.id === L_ALLIED);
        expect(row?.scope).toBe('allied');
        expect((await readListing(ORG_B, L_ALLIED)).scope).toBe('allied');
        await expect(offer(L_ALLIED)).resolves.toBeTruthy();
    });

    it('stops the moment the grant drops: off the shelf, the ONE 404, the offer refused', async () => {
        h.db.tables.alliance_terms[0].state = 'dropped';
        await goneForB(L_ALLIED);
    });

    it('the partner\'s own grant to the listing org carries nothing the other way', async () => {
        h.db.tables.alliance_terms = [K7.termRow({ organization_id: ORG_B, partner_org_id: ORG_A })];
        await goneForB(L_ALLIED);
    });

    it('a term on an alliance that ended carries nothing', async () => {
        h.db.tables.org_alliances[0].status = 'Ended';
        await goneForB(L_ALLIED);
    });

    it('an internal listing never crosses, under any term', async () => {
        await goneForB(L_INTERNAL);
    });
});

describe('a platform listing crosses only with the viewer\'s Trade beyond switch', () => {
    beforeEach(() => { h.db.tables.alliance_terms = []; });

    it('reaches with both orgs trading beyond', async () => {
        expect((await readShelf(ORG_B, {})).rows.find((r) => r.id === L_ORG)?.scope).toBe('platform');
        expect((await readListing(ORG_B, L_ORG)).scope).toBe('platform');
    });

    it('the viewer\'s switch off: gone', async () => {
        change(ORG_B, (o) => { o.features = { marketplace: { enabled: true, cross_org_visible: false } }; });
        await goneForB(L_ORG);
    });

    it('the listing org\'s switch off: gone', async () => {
        change(ORG_A, (o) => { (o.features as { marketplace: Row }).marketplace.cross_org_visible = false; });
        await goneForB(L_ORG);
    });
});

describe('a platform listing reaching us through its org\'s allied-trade grant, our Trade beyond off: shelf, page and offer agree', () => {
    it('on the shelf as allied, its page opens as allied, and the offer on it is written', async () => {
        change(ORG_B, (o) => { o.features = { marketplace: { enabled: true, cross_org_visible: false } }; });
        expect((await readShelf(ORG_B, {})).rows.find((r) => r.id === L_ORG)?.scope).toBe('allied');
        expect((await readListing(ORG_B, L_ORG)).scope).toBe('allied');
        await expect(offer(L_ORG)).resolves.toBeTruthy();
        expect(contractsWritten()).toBe(1);
    });


    it('the grant dropped as well: gone everywhere', async () => {
        change(ORG_B, (o) => { o.features = { marketplace: { enabled: true, cross_org_visible: false } }; });
        h.db.tables.alliance_terms[0].state = 'dropped';
        await goneForB(L_ORG);
    });
});

describe('a listing org switched off, suspended or locked: gone from the shelf, the ONE 404, its offers refused', () => {
    it.each([
        ['switched Marketplace off', (o: Row) => { (o.features as { marketplace: Row }).marketplace.enabled = false; }],
        ['suspended', (o: Row) => { o.suspended_at = '2026-10-20T00:00:00Z'; }],
        ['locked (over its tier\'s cap, no grace)', (o: Row) => { o.pricing_tier = 'small'; o.member_count = 9; }],
    ])('the listing org %s', async (_label, edit) => {
        change(ORG_A, edit);
        for (const id of [L_ORG, L_ALLIED, L_STOCK]) await goneForB(id);
        const page = await readShelf(ORG_B, {});
        expect(page.rows).toEqual([]);
        expect(page.counts).toMatchObject({ total: 0, allied: 0, platform: 0 });
    });

    it('org selling off: its org listings are gone, its members\' still cross', async () => {
        change(ORG_A, (o) => { (o.features as { marketplace: Row }).marketplace.org_selling = false; });
        await goneForB(L_ORG);
        expect(await shelfIds()).toContain(L_ALLIED);
    });

    it('Finances off (the stored org-selling flag kept): org selling reads off, so its org listings are gone everywhere', async () => {
        change(ORG_A, (o) => { (o.features as Record<string, Row>).finances = { enabled: false }; });
        expect((orgRow(ORG_A).features as { marketplace: Row }).marketplace.org_selling).toBe(true);
        for (const id of [L_ORG, L_STOCK, L_ARMOURY]) await goneForB(id);
        const page = await readShelf(ORG_B, {});
        expect(page.rows.map((r) => r.id)).toEqual([L_ALLIED]);
        expect(page.counts).toMatchObject({ total: 1, allied: 1, platform: 0 });
        change(ORG_A, (o) => { delete (o.features as Record<string, Row>).finances; });
        await goneForB(L_ORG); // never set is off: Finances is not on by default
    });

    it.each([
        ['paused', { status: 'paused' }],
        ['hidden under review', { review_hidden_at: '2026-10-20T00:00:00Z' }],
        ['taken down', { moderation_closed_at: '2026-10-20T00:00:00Z' }],
        ['past its expiry', { expires_at: '2026-10-02T00:00:00Z' }],
    ])('a listing %s: off the shelf, the ONE 404 to another org and its offer the same; its own org still reads its page', async (_label, over) => {
        for (const id of [L_ALLIED, L_ORG]) Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === id) as Row, over);
        for (const id of [L_ALLIED, L_ORG]) await goneForB(id);
        expect((await readListing(ORG_A, L_ALLIED)).id).toBe(L_ALLIED);
    });

    it('an offer on an off-shelf listing answers exactly as one on a made-up id', async () => {
        const refusal = (p: Promise<unknown>): Promise<Error> => p.then(() => new Error('not refused'), (e: unknown) => e as Error);
        const madeUp = await refusal(offer('ab000000-0000-4000-8000-0000000000ee'));
        (h.db.tables.marketplace_listings.find((l) => l.id === L_ORG) as Row).status = 'paused';
        const paused = await refusal(offer(L_ORG));
        expect(madeUp).toMatchObject(GONE);
        expect(paused).toMatchObject(GONE);
        expect(paused.message).toBe(madeUp.message);
    });

    it('its own org still reads it on its shelf and its page', async () => {
        change(ORG_A, (o) => { o.suspended_at = '2026-10-20T00:00:00Z'; });
        expect(await shelfIds(ORG_A)).toContain(L_ORG);
        expect((await readListing(ORG_A, L_ORG)).scope).toBe('own');
    });
});

describe('another org reads the net free figure only', () => {
    it('a stock-backed sale: what can be bought, never on hand, held or the bay', async () => {
        const view = await readListing(ORG_B, L_STOCK);
        // 40 on hand less 15 held is 25; the listing still offers 28 of its 30.
        expect(view.free).toBe(25);
        expect(view.stock).toBeNull();
        const wire = JSON.stringify(view);
        for (const leak of ['onHand', 'held', 'bay', 'Bay 31', 'quantity_on_hand', 'quantityClaimed', 'warehouse']) expect(wire).not.toContain(leak);
    });

    it('never above what the listing offers, so a line\'s size never crosses', async () => {
        h.db.tables.v_warehouse_stock_with_qty[0].quantity_on_hand = 10_000;
        expect((await readListing(ORG_B, L_STOCK)).free).toBe(28);
    });

    it('an armoury-backed sale the same', async () => {
        const view = await readListing(ORG_B, L_ARMOURY);
        expect(view.free).toBe(4);
        expect(view.stock).toBeNull();
        expect(JSON.stringify(view)).not.toContain('Armoury rack 2');
    });

    it('a line that cannot be found is no figure, never 0', async () => {
        h.db.tables.v_warehouse_stock_with_qty = [];
        expect((await readListing(ORG_B, L_STOCK)).free).toBeNull();
    });
});

describe('in our own org, the line behind a listing only to a member who may act for the org or holds its view permission', () => {
    const STOCK = { free: 25, stock: { onHand: 40, held: 15, bay: { id: 31, name: 'Bay 31' } } };
    const ARMOURY = { free: 4, stock: { onHand: 7, held: 3, bay: { id: 32, name: 'Armoury rack 2' } } };
    const grant = (roleId: number, name: string): void => { h.db.tables.role_permissions.push({ role_id: roleId, permission_id: 901, permission: { name } }); };
    const netOnly = async (viewer: { userId: number } | null, listingId: string, free: number): Promise<void> => {
        const view = await readListing(ORG_A, listingId, viewer);
        expect(view).toMatchObject({ free, stock: null });
        expect(JSON.stringify(view)).not.toMatch(/Bay 31|Armoury rack 2/);
    };
    const stores = (on: Record<string, Row>): void => change(ORG_A, (o) => { o.features = { ...(o.features as Record<string, Row>), ...on }; });
    // The line's own read needs its store on (Warehouse, Quartermaster).
    beforeEach(() => { stores({ warehouse: { enabled: true }, quartermaster: { enabled: true } }); });

    it('a store switched off leaves its line unread, to everyone: the net free figure only', async () => {
        grant(102, 'warehouse:view');
        grant(102, 'qm:view');
        stores({ warehouse: { enabled: false } });
        await netOnly({ userId: W.A_HOLDER_1 }, L_STOCK, 25);
        await netOnly({ userId: A_MEMBER }, L_STOCK, 25);
        expect(await readListing(ORG_A, L_ARMOURY, { userId: A_MEMBER })).toMatchObject(ARMOURY);
        stores({ warehouse: { enabled: true }, quartermaster: { enabled: false } });
        await netOnly({ userId: W.A_HOLDER_1 }, L_ARMOURY, 4);
        await netOnly({ userId: A_MEMBER }, L_ARMOURY, 4);
        expect(await readListing(ORG_A, L_STOCK, { userId: A_MEMBER })).toMatchObject(STOCK);
        stores({ logistics: { enabled: false } }); // the parent off takes both stores with it
        await netOnly({ userId: W.A_HOLDER_1 }, L_STOCK, 25);
    });

    it('a store switch that could not be read is no line, never a guess', async () => {
        h.db.readErrors.organizations = (cols, eq) => (cols === 'features' && eq.id === ORG_A ? { code: '57014', message: 'timeout' } : null);
        invalidateFeatureCache(ORG_A);
        await netOnly({ userId: W.A_HOLDER_1 }, L_STOCK, 25);
        await netOnly({ userId: W.A_HOLDER_1 }, L_ARMOURY, 4);
    });

    it('a member who may act for the org reads on hand, held and the bay', async () => {
        expect(await readListing(ORG_A, L_STOCK, { userId: W.A_HOLDER_1 })).toMatchObject(STOCK);
        expect(await readListing(ORG_A, L_ARMOURY, { userId: W.A_HOLDER_1 })).toMatchObject(ARMOURY);
    });

    it('a member with the line\'s own view permission reads that line, and only that kind of line', async () => {
        grant(102, 'warehouse:view');
        expect(await readListing(ORG_A, L_STOCK, { userId: A_MEMBER })).toMatchObject(STOCK);
        await netOnly({ userId: A_MEMBER }, L_ARMOURY, 4);
        grant(102, 'qm:view');
        expect(await readListing(ORG_A, L_ARMOURY, { userId: A_MEMBER })).toMatchObject(ARMOURY);
    });

    it('a member with neither, the system Client role (by id, whatever it was granted) and no viewer: the net free figure only', async () => {
        await netOnly({ userId: A_MEMBER }, L_STOCK, 25);
        grant(101, 'warehouse:view');
        grant(101, 'qm:view');
        await netOnly({ userId: W.A_CLIENT }, L_STOCK, 25); // the Client role also holds a custom sell_as_org grant
        await netOnly({ userId: W.A_CLIENT }, L_ARMOURY, 4);
        await netOnly(null, L_STOCK, 25);
    });

    it('the handler reads as the dispatcher\'s member, never without one', async () => {
        const { marketplaceActions } = await import('../api/actions/marketplace');
        const read = (userId: number) => marketplaceActions['marketplace:listing']({ listingId: L_STOCK, organizationId: ORG_A, userId });
        expect(await read(W.A_CLIENT)).toMatchObject({ free: 25, stock: null });
        expect(await read(W.A_HOLDER_1)).toMatchObject(STOCK);
    });

    it("the owner's 11-22 answer: the handler hands the dispatcher's resolved permissions to the seller-record gate", async () => {
        const { marketplaceActions } = await import('../api/actions/marketplace');
        // A_MEMBER's listings off our shelf: his record opens to staff only (a staff view permission), never by the payload.
        for (const l of h.db.tables.marketplace_listings) if (l.id === L_ALLIED || l.id === L_INTERNAL) l.status = 'paused';
        const read = (user?: { permissions: string[] }) => marketplaceActions['marketplace:listing']({ listingId: L_INTERNAL, organizationId: ORG_A, userId: W.A_HOLDER_1, user });
        expect((await read({ permissions: ['hr:view', 'marketplace:view'] })).recordOpens).toBe(true);
        expect((await read({ permissions: ['marketplace:view'] })).recordOpens).toBe(false);
        expect((await read()).recordOpens).toBe(false);
    });
});

describe('An org listing\'s catalogue place is named on its page', () => {
    it('the place it names is the listing\'s place; a typed place stands as typed; none is none', async () => {
        const row = h.db.tables.marketplace_listings.find((l) => l.id === L_ORG) as Row;
        row.platform_location_id = 700;
        expect((await readListing(ORG_A, L_ORG)).location).toBe('Port Olisar');
        row.location = 'Lorville, bay 4';
        expect((await readListing(ORG_A, L_ORG)).location).toBe('Lorville, bay 4');
        row.location = null;
        row.platform_location_id = null;
        expect((await readListing(ORG_A, L_ORG)).location).toBeNull();
    });
});

describe('a foreign seller is the guest label, never a name, an avatar or an id', () => {
    const leaks = ['User 13', 'avatar', 'memberId', 'seller_id', 'sellerId', `"${A_MEMBER}"`];

    it('on the shelf and on the listing: the callsign and the org code', async () => {
        const row = (await readShelf(ORG_B, {})).rows.find((r) => r.id === L_ALLIED);
        const label = { kind: 'guest', label: { handle: K7.CALLSIGN, orgCode: K7.A_CODE } };
        expect(row?.seller).toEqual(label);
        const view = await readListing(ORG_B, L_ALLIED);
        expect(view.seller).toEqual(label);
        for (const wire of [JSON.stringify(row), JSON.stringify(view)]) for (const leak of leaks) expect(wire).not.toContain(leak);
    });

    it('no callsign: the RSI handle', async () => {
        h.db.tables.member_profiles = [];
        const row = (await readShelf(ORG_B, {})).rows.find((r) => r.id === L_ALLIED);
        expect(row?.seller).toEqual({ kind: 'guest', label: { handle: `rsi_${A_MEMBER}`, orgCode: K7.A_CODE } });
    });

    it('a foreign org seller is the org, by its name and code', async () => {
        const row = (await readShelf(ORG_B, {})).rows.find((r) => r.id === L_ORG);
        expect(row?.seller).toEqual({ kind: 'org', own: false, orgId: ORG_A, name: 'Alpha Freight Co', code: K7.A_CODE });
    });

    it('our own org reads its own members as members and itself as itself', async () => {
        const rows = (await readShelf(ORG_A, {})).rows;
        expect(rows.find((r) => r.id === L_ALLIED)?.seller).toEqual({ kind: 'member', memberId: A_MEMBER });
        expect(rows.find((r) => r.id === L_ORG)?.seller).toEqual({ kind: 'org', own: true });
    });
});

describe('the shelf page and its quick rows', () => {
    it('the counts are exact over the same rows, the meta built from the page, the keyset without a gap or a repeat', async () => {
        const all = await readShelf(ORG_B, {});
        expect(all.counts.total).toBe(all.rows.length);
        expect(all.counts.allied + all.counts.platform + all.counts.own).toBe(all.rows.length);
        expect(all.meta).toEqual({ cap: 50, returned: all.rows.length, saturated: false, oldestIncludedAt: all.rows[all.rows.length - 1].createdAt });
        const first = await readShelf(ORG_B, { limit: 2 });
        expect(first.rows).toHaveLength(2);
        expect(first.meta.saturated).toBe(true);
        expect(first.next).not.toBeNull();
        const rest = await readShelf(ORG_B, { after: first.next as { createdAt: string; id: string } });
        expect([...first.rows, ...rest.rows].map((r) => r.id)).toEqual(all.rows.map((r) => r.id));
        expect(rest.next).toBeNull();
    });

    it('From the org and Members split our own exactly, each what its own seller filter lists', async () => {
        const all = await readShelf(ORG_A, {});
        const org = await readShelf(ORG_A, { seller: 'org' });
        const members = await readShelf(ORG_A, { seller: 'members' });
        expect(org.rows.length).toBeGreaterThan(0);
        expect(members.rows.length).toBeGreaterThan(0);
        expect(all.counts.org).toBe(org.rows.length);
        expect(all.counts.members).toBe(members.rows.length);
        expect(all.counts.org + all.counts.members).toBe(all.counts.own);
        // A foreign viewer's own split counts only its own org's listings, never ours.
        const b = await readShelf(ORG_B, {});
        expect(b.counts.org + b.counts.members).toBe(b.counts.own);
        expect(b.counts.org).toBe((await readShelf(ORG_B, { seller: 'org' })).rows.length);
    });

    it('a barter listing says so; a row never names a stock, armoury, blueprint or account id', async () => {
        const rows = (await readShelf(ORG_B, {})).rows;
        expect(rows.find((r) => r.id === L_ALLIED)?.barter).toBe(true);
        expect(rows.find((r) => r.id === L_ORG)?.barter).toBe(false);
        expect(rows.find((r) => r.id === L_STOCK)?.backed).toBe('stock');
        const wire = JSON.stringify(rows);
        for (const key of ['warehouse_stock_id', 'qm_inventory_id', 'blueprint_id', 'account_id', 'organization_id']) expect(wire).not.toContain(key);
    });
});

describe("The viewer's own offer waiting on a listing is named on its page, to them alone", () => {
    it('after an offer: its id to the proposer; none to another member, to no viewer, or once it is no longer waiting', async () => {
        expect((await readListing(ORG_B, L_ORG, { userId: B_MEMBER })).myOffer).toBeNull();
        const made = await offer(L_ORG);
        expect((await readListing(ORG_B, L_ORG, { userId: B_MEMBER })).myOffer).toBe(made.id);
        expect((await readListing(ORG_B, L_ORG, { userId: W.B_HOLDER })).myOffer).toBeNull();
        expect((await readListing(ORG_B, L_ORG)).myOffer).toBeNull();
        const row = h.db.tables.marketplace_contracts.find((c) => c.id === made.id) as Row;
        row.status = 'cancelled';
        expect((await readListing(ORG_B, L_ORG, { userId: B_MEMBER })).myOffer).toBeNull();
    });

    // An offer made for the org is named only to a member who still stands on it (sides.ts standingOn).
    it('an offer made for the org: named to its proposer while they may act for the org; none once they lose the role or move to the Client role', async () => {
        change(ORG_B, (o) => { o.features = { marketplace: { enabled: true, cross_org_visible: true, org_selling: true, default_account_id: W.ACCOUNT_B }, finances: { enabled: true } }; });
        const made = await mkt.proposeMarketplaceContract({ listingId: L_ORG, asOrg: true }, W.B_HOLDER, ORG_B);
        const holder = h.db.tables.users.find((u) => u.id === W.B_HOLDER) as Row;
        expect((await readListing(ORG_B, L_ORG, { userId: W.B_HOLDER })).myOffer).toBe(made.id);
        // The role that held marketplace:sell_as_org taken away: the offer stands for the org, never named to them.
        holder.role_id = 202;
        expect((await readListing(ORG_B, L_ORG, { userId: W.B_HOLDER })).myOffer).toBeNull();
        // Moved to the Client role, which here holds the permission by a custom grant: refused by role id all the same.
        h.db.tables.role_permissions.push({ role_id: 201, permission_id: 900, permission: { name: W.SELL } });
        holder.role_id = 201;
        expect((await readListing(ORG_B, L_ORG, { userId: W.B_HOLDER })).myOffer).toBeNull();
        // Back on a role that holds it: named again (the offer itself never moved).
        holder.role_id = 205;
        expect((await readListing(ORG_B, L_ORG, { userId: W.B_HOLDER })).myOffer).toBe(made.id);
    });

    it('an offer whose sides are both another org is never ours to name', async () => {
        const made = await offer(L_ORG);
        const row = h.db.tables.marketplace_contracts.find((c) => c.id === made.id) as Row;
        row.buyer_org_id = 'cccccccc-0000-4000-8000-00000000000c';
        expect((await readListing(ORG_B, L_ORG, { userId: B_MEMBER })).myOffer).toBeNull();
    });
});

// Edit opens from this read (get_listing is retired), so the fields only the form needs ride along to who may edit the
// listing: a member listing's owner, and an org listing's visibility to a member who may act for the org; to nobody else.
describe("The Edit block goes to who may edit the listing", () => {
    it('an org listing: its visibility alone to who may act for the org; a plain member, the Client role by id, no viewer and another org read none', async () => {
        const org = h.db.tables.marketplace_listings.find((l) => l.id === L_ORG) as Row;
        expect((await readListing(ORG_A, L_ORG, { userId: W.A_HOLDER_1 })).ownerEdit).toEqual({ visibility: org.visibility });
        expect((await readListing(ORG_A, L_ORG, { userId: A_MEMBER })).ownerEdit).toBeNull();
        expect((await readListing(ORG_A, L_ORG, { userId: W.A_CLIENT })).ownerEdit).toBeNull();
        expect((await readListing(ORG_A, L_ORG)).ownerEdit).toBeNull();
        expect((await readListing(ORG_B, L_ORG, { userId: W.B_HOLDER })).ownerEdit).toBeNull();
    });

    it('their own member listing carries its visibility and stock link; another member, no viewer and another org read none', async () => {
        const allied = h.db.tables.marketplace_listings.find((l) => l.id === L_ALLIED) as Row;
        expect((await readListing(ORG_A, L_ALLIED, { userId: A_MEMBER })).ownerEdit)
            .toEqual({ visibility: allied.visibility, warehouseStockId: allied.warehouse_stock_id ?? null });
        expect((await readListing(ORG_A, L_ALLIED, { userId: W.A_HOLDER_1 })).ownerEdit).toBeNull();
        expect((await readListing(ORG_A, L_ALLIED)).ownerEdit).toBeNull();
        expect((await readListing(ORG_B, L_ALLIED, { userId: B_MEMBER })).ownerEdit).toBeNull();
    });
});

// A listing a moderator took down is never put back on sale by either writer: its own org's read says so (takenDown), so the
// page offers no Put back; another org never reads it (the ONE 404), and a listing on sale reads takenDown false to anyone.
describe('takenDown: a moderator take-down, on its own org read', () => {
    it('true on its own org member and org listing once taken down; false on sale, and to an allied reader', async () => {
        expect((await readListing(ORG_A, L_ALLIED, { userId: A_MEMBER })).takenDown).toBe(false);
        expect((await readListing(ORG_B, L_ALLIED, { userId: B_MEMBER })).takenDown).toBe(false);
        for (const id of [L_ALLIED, L_ORG]) Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === id) as Row, { status: 'closed', moderation_closed_at: '2026-10-20T00:00:00Z' });
        expect((await readListing(ORG_A, L_ALLIED, { userId: A_MEMBER })).takenDown).toBe(true);
        expect((await readListing(ORG_A, L_ORG, { userId: W.A_HOLDER_1 })).takenDown).toBe(true);
    });
    it('said only to who could put it back: a peer, a plain member on the org listing, a Client and no viewer read false', async () => {
        for (const id of [L_ALLIED, L_ORG]) Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === id) as Row, { status: 'closed', moderation_closed_at: '2026-10-20T00:00:00Z' });
        // A_HOLDER_2 may act for the org, but the member listing is A_MEMBER's: only its seller puts it back.
        const peer = await readListing(ORG_A, L_ALLIED, { userId: W.A_HOLDER_2 });
        expect(peer.ownerEdit).toBeNull();
        expect(peer.takenDown).toBe(false);
        expect((await readListing(ORG_A, L_ALLIED, { userId: W.A_CLIENT })).takenDown).toBe(false);
        // The org listing: a member who may not act for the org, and the system Client role by id, read false.
        expect((await readListing(ORG_A, L_ORG, { userId: A_MEMBER })).takenDown).toBe(false);
        expect((await readListing(ORG_A, L_ORG, { userId: W.A_CLIENT })).takenDown).toBe(false);
        expect((await readListing(ORG_A, L_ORG)).takenDown).toBe(false);
        expect((await readListing(ORG_A, L_ORG, { userId: W.A_HOLDER_2 })).takenDown).toBe(true);
    });
    // Mutant: let mayActForOrg's could-not-tell through and the whole listing read fails for its own org's holder.
    it('the Client role unplaced: the org listing still reads, its take-down not said (false)', async () => {
        Object.assign(h.db.tables.marketplace_listings.find((l) => l.id === L_ORG) as Row, { status: 'closed', moderation_closed_at: '2026-10-20T00:00:00Z' });
        h.db.tables.roles = h.db.tables.roles.filter((r) => !(r.organization_id === ORG_A && r.name === 'Client'));
        const { cache } = await import('../lib/cache');
        cache.invalidate(`system_roles:${ORG_A}`);
        try {
            const read = await readListing(ORG_A, L_ORG, { userId: W.A_HOLDER_2 });
            expect(read.id).toBe(L_ORG);
            expect(read.takenDown).toBe(false);
            expect(read.ownerEdit).toBeNull();
        } finally {
            cache.invalidate(`system_roles:${ORG_A}`);
        }
    });
});

describe("my_listings is the viewer's own member listings, in any state, and nothing else", () => {
    it("their own, newest first, a paused one included; never the org's, another member's or another org's", async () => {
        const internal = h.db.tables.marketplace_listings.find((l) => l.id === L_INTERNAL) as Row;
        internal.status = 'paused';
        h.db.honourOrder = true;
        const mine = await readMyListings(ORG_A, A_MEMBER);
        expect(mine.rows.map((r) => r.id)).toEqual([L_INTERNAL, L_ALLIED]);
        expect(mine.rows[0]).toMatchObject({ status: 'paused', title: 'Spare scrap' });
        expect(mine.more).toBe(false);
        expect((await readMyListings(ORG_A, W.A_HOLDER_1)).rows).toEqual([]);
        expect((await readMyListings(ORG_B, A_MEMBER)).rows).toEqual([]);
        const wire = JSON.stringify(mine);
        for (const key of ['organization_id', 'seller_id', 'warehouse_stock_id', 'account_id']) expect(wire).not.toContain(key);
    });

    it('past the cap: the newest MY_LISTINGS_CAP and more, never a claim of all', async () => {
        const { MY_LISTINGS_CAP } = await import('../lib/marketplaceReads');
        for (let i = 0; i < MY_LISTINGS_CAP; i++) {
            h.db.tables.marketplace_listings.push({ ...(h.db.tables.marketplace_listings.find((l) => l.id === L_ALLIED) as Row), id: `ab000000-0000-4000-8000-1${String(i).padStart(11, '0')}` });
        }
        const mine = await readMyListings(ORG_A, A_MEMBER);
        expect(mine.rows).toHaveLength(MY_LISTINGS_CAP);
        expect(mine.more).toBe(true);
    });

    it('needs an org and a member', async () => {
        await expect(readMyListings('', A_MEMBER)).rejects.toThrow('organizationId is required');
        await expect(readMyListings(ORG_A, 0)).rejects.toThrow('userId is required');
    });
});
