import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// An era pauses the armoury's listings too
// =============================================================================
// What the app adds is the way back: a listing the era paused goes back on sale only within what the armoury can spare
// after the wipe (on hand less held less the item's level), and only while Quartermaster is on, as a stock-linked one does
// for the warehouse (tests/logisticsReviewFixes.test.ts 02). The era's figures, the listings among them, pass through the
// app unchanged (tests/logisticsReviewFixes.test.ts 04).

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
const { installArmoury } = await import('./fixtures/marketplaceStageSql');
const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, L_ORG, A_HOLDER_1, SELL } = W;
const KIT = 501;
const holder = { organizationId: ORG_A, userId: A_HOLDER_1, permissions: [SELL, 'qm:manage'] };
const listing = () => h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!;
const features = (quartermaster: boolean) => {
    const org = h.db.tables.organizations.find((o) => o.id === ORG_A)!;
    org.features = { ...(org.features as Row), quartermaster: { enabled: quartermaster } };
    invalidateFeatureCache(ORG_A);
};

beforeEach(() => {
    h.db.reset();
    K.seedK2World(h.db);
    installArmoury(h.db);
    features(true);
    invalidateOrgEnforcementCache(ORG_A);
    h.db.tables.quartermaster_locations = [{ id: 31, organization_id: ORG_A, name: 'Hangar 3', archived_at: null }];
    h.db.tables.quartermaster_levels = [];
    h.db.tables.quartermaster_inventory.push({ id: KIT, organization_id: ORG_A, catalog_id: 61, custom_name: null, location_id: 31, condition: 'pristine', is_archived: false });
    // Ten on hand, then the era's wipe took them to nothing and paused the listing that sells from the line.
    h.db.tables.quartermaster_inventory_movements.push(
        { id: 'k-1', organization_id: ORG_A, inventory_id: KIT, delta: 10, reason: 'initial' },
        { id: 'k-wipe', organization_id: ORG_A, inventory_id: KIT, delta: -10, reason: 'era_wipe' },
    );
    Object.assign(listing(), { qm_inventory_id: KIT, quantity: 4, status: 'paused' });
});

describe('an armoury listing the era paused goes back on sale only within what the armoury can spare', () => {
    it('a bare { status: active } is refused in words while the wiped line holds nothing; restocked, it goes back', async () => {
        await expect(updateOrgListing(L_ORG, { status: 'active' }, holder)).rejects.toMatchObject({ clientCode: 'BELOW_LEVEL', httpStatus: 409, clientData: { most: 0 } });
        expect(listing().status).toBe('paused');
        h.db.tables.quartermaster_inventory_movements.push({ id: 'k-2', organization_id: ORG_A, inventory_id: KIT, delta: 6, reason: 'adjust' });
        h.db.tables.quartermaster_levels = [{ id: 1, organization_id: ORG_A, location_id: 31, catalog_id: 61, custom_name: null, min_level: 3 }];
        // Six back on the shelf, three kept for the level: four is still too many.
        await expect(updateOrgListing(L_ORG, { status: 'active' }, holder)).rejects.toMatchObject({ clientData: { most: 3 } });
        expect(listing().status).toBe('paused');
        h.db.tables.quartermaster_levels = [];
        await updateOrgListing(L_ORG, { status: 'active' }, holder);
        expect(listing().status).toBe('active');
    });

    it('Quartermaster off: it stays paused, refused in words', async () => {
        h.db.tables.quartermaster_inventory_movements.push({ id: 'k-2', organization_id: ORG_A, inventory_id: KIT, delta: 10, reason: 'adjust' });
        features(false);
        await expect(updateOrgListing(L_ORG, { status: 'active' }, holder)).rejects.toMatchObject({ clientCode: 'QUARTERMASTER_OFF', httpStatus: 409 });
        expect(listing().status).toBe('paused');
    });
});
