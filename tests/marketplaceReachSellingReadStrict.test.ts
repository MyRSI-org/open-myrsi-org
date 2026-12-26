// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The clock's reach test reads the proposing org's selling STRICTLY (lib/db/marketplace/clock.ts offerReaches)
// =============================================================================
// An offer made for an org loses its reach when that org no longer sells as itself, so the clock reads the org's
// switches again for it. That read must fail closed: a features read that fails throws and the offer waits for a tick
// that can read it, never "not selling" (which would withdraw a live offer). A settings save clears the features cache
// mid-tick, so the selling read is a real read, and that re-read fails. The save is modelled at the selling read itself
// (the cache cleared just before it, its read failing once); everything else is the real code on the row-store fake.

const h = vi.hoisted(() => ({
    db: null as unknown as MarketplaceFakeDb,
    /** While set, the clock's selling read meets a settings save: the cache is cleared and the re-read fails once. */
    saveAtSellingRead: false,
    failNextFeaturesOf: null as string | null,
}));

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
vi.mock('../lib/db/marketplace/sides.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/marketplace/sides')>();
    const { invalidateFeatureCache } = await import('../lib/db/common');
    return {
        ...real,
        orgSellingOn: async (organizationId: string, read?: { strict?: boolean }) => {
            if (h.saveAtSellingRead) {
                invalidateFeatureCache(organizationId);
                h.failNextFeaturesOf = organizationId;
            }
            return real.orgSellingOn(organizationId, read);
        },
    };
});

const W = await import('./fixtures/marketplaceFakeDb');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const { runMarketplaceClock } = await import('../lib/db/marketplace/clock');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, B_HOLDER } = W;
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const resetCaches = () => { for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); } };

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    h.saveAtSellingRead = false;
    h.failNextFeaturesOf = null;
    h.db.readErrors.organizations = (cols, eq) => {
        if (cols !== 'features' || h.failNextFeaturesOf !== String(eq.id)) return null;
        h.failNextFeaturesOf = null;
        return TIMEOUT;
    };
    resetCaches();
});

describe('reach lost: the proposing org\'s selling is read strictly', () => {
    it('a settings save clears the cache mid-tick and the re-read fails: the org offer waits, never read as "not selling"; the next tick that reads it judges it', async () => {
        const forOrg = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1, asOrg: true }, B_HOLDER, ORG_B)).id;
        // B still trades beyond, but stopped selling as itself: only the selling read can withdraw the offer.
        const b = h.db.tables.organizations.find((o) => o.id === ORG_B)!;
        const features = b.features as Record<string, Record<string, unknown>>;
        b.features = { ...features, marketplace: { ...features.marketplace, cross_org_visible: true, org_selling: false } };
        resetCaches();

        h.saveAtSellingRead = true;
        await runMarketplaceClock();
        h.saveAtSellingRead = false;
        expect(contract(forOrg).status, 'a failed re-read withdrew a live offer').toBe('proposed');
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_B, forOrg)).toEqual([]);

        resetCaches();
        await runMarketplaceClock();
        expect(contract(forOrg).status).toBe('cancelled');
    });
});
