import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Marketplace categories and a member listing's delete say a gone record is gone.
//   - An edit of a category deleted in another tab is the portal's one 404, never "Failed to save category" (a 500).
//   - A category's delete lets go of the listings on it AND on every category under it before the delete; a delete the key
//     still refuses (23503) is said in words.
//   - A member listing's delete that raced another removed nothing: the gone words, never a delete that worked.
// tests/fixtures/wikiWorld.ts evaluates the writes and their RETURNING; the proxy lands the race and the key's refusal.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    raceListingDelete: false,
    refuseCategoryDelete: false,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            const client = clientOf(h.world) as unknown as Record<string | symbol, unknown>;
            if (k !== 'from') return client[k];
            return (table: string) => {
                const q = (client.from as (t: string) => Record<string, unknown>)(table);
                const del = q.delete as () => Record<string, unknown>;
                q.delete = () => {
                    if (table === 'marketplace_listings' && h.raceListingDelete) h.world.tables.marketplace_listings = [];
                    if (table === 'marketplace_categories' && h.refuseCategoryDelete) {
                        const stub: Record<string, unknown> = {};
                        stub.eq = () => stub;
                        stub.select = () => stub;
                        stub.then = (f: (v: unknown) => unknown) => f({ data: null, error: { code: '23503', message: 'update or delete on table "marketplace_categories" violates foreign key constraint' } });
                        return stub;
                    }
                    return del();
                };
                return q;
            };
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { upsertMarketplaceCategory, deleteMarketplaceCategory, deleteMarketplaceListing } from '../lib/db/marketplace';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { PlatformRefusal } from '../lib/errors';

const ORG = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const LISTING = 'bbbbbbbb-0000-4000-8000-0000000000b1';

beforeEach(() => {
    h.world = makeWorld({
        marketplace_categories: [
            { id: 1, slug: 'ships', name: 'Ships', parent_id: null, listing_kind: 'item', icon: null, sort_order: 0, active: true },
            { id: 2, slug: 'fighters', name: 'Fighters', parent_id: 1, listing_kind: 'item', icon: null, sort_order: 0, active: true },
            { id: 3, slug: 'light-fighters', name: 'Light fighters', parent_id: 2, listing_kind: 'item', icon: null, sort_order: 0, active: true },
            { id: 9, slug: 'other', name: 'Other', parent_id: null, listing_kind: 'item', icon: null, sort_order: 0, active: true },
        ],
        marketplace_listings: [
            { id: LISTING, organization_id: ORG, seller_id: 5, by_org: false, category_id: 3 },
            { id: 'bbbbbbbb-0000-4000-8000-0000000000b2', organization_id: ORG, seller_id: 5, by_org: false, category_id: 1 },
            { id: 'bbbbbbbb-0000-4000-8000-0000000000b3', organization_id: ORG, seller_id: 5, by_org: false, category_id: 9 },
        ],
        marketplace_contracts: [],
        marketplace_reports: [],
    } as Record<string, Row[]>);
    h.raceListingDelete = false;
    h.refuseCategoryDelete = false;
});

const outcome = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => ({
    status: e instanceof PlatformRefusal ? e.httpStatus : (e as { httpStatus?: number }).httpStatus ?? 500,
    words: (e as Error).message,
}));
const categoryOf = (id: string) => h.world.tables.marketplace_listings!.find((r) => r.id === id)?.category_id;

describe('a Marketplace category that is gone', () => {
    it('an edit of a category deleted in another tab: the one 404', async () => {
        expect(await outcome(upsertMarketplaceCategory({ id: 77, slug: 'gone', name: 'Gone' }))).toEqual({ status: 404, words: RECORD_GONE_WORDS });
    });

    it('a live edit: saved as today', async () => {
        expect(await outcome(upsertMarketplaceCategory({ id: 9, slug: 'misc', name: 'Misc' }))).toBe('ok');
        expect(h.world.tables.marketplace_categories!.find((r) => r.id === 9)?.name).toBe('Misc');
    });

    it('a parent whose grandchild holds a listing: every listing under it let go, the parent gone, another category untouched', async () => {
        expect(await outcome(deleteMarketplaceCategory(1))).toBe('ok');
        expect(categoryOf(LISTING)).toBeNull();
        expect(categoryOf('bbbbbbbb-0000-4000-8000-0000000000b2')).toBeNull();
        expect(categoryOf('bbbbbbbb-0000-4000-8000-0000000000b3')).toBe(9);
        expect(h.world.tables.marketplace_categories!.map((r) => r.id)).not.toContain(1);
    });

    it('a delete the key still refuses: said in words', async () => {
        h.refuseCategoryDelete = true;
        expect(await outcome(deleteMarketplaceCategory(9))).toEqual({ status: 409, words: 'This category is still in use, so it was not deleted. Reload and try again.' });
    });
});

describe("a member listing's delete that raced another", () => {
    it('removed nothing: the gone words, never a delete that worked', async () => {
        h.raceListingDelete = true;
        const answer = await outcome(deleteMarketplaceListing(LISTING, ORG, 5, false));
        expect(answer).toMatchObject({ words: RECORD_GONE_WORDS });
    });

    it('a live delete: removed as today', async () => {
        expect(await outcome(deleteMarketplaceListing(LISTING, ORG, 5, false))).toBe('ok');
        expect(categoryOf(LISTING)).toBeUndefined();
    });
});
