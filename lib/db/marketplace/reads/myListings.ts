// =============================================================================
// `marketplace:my_listings`, the viewer's own member listings (the v15 profile tab's "Active Listings", given a
// home on their own Trading record)
// =============================================================================
// The listings the viewer listed as themselves in their own org, in any state (a paused or closed one included, so the
// owner can find it again), newest first: never another member's, never the org's own, never another org's. The payload
// names no member: the dispatcher's own member id is the only one asked about. At most MY_LISTINGS_CAP rows, and `more`
// says when there are others beyond them, so the card never claims to be the whole list. Strict: a failed read throws.

import { supabase, handleSupabaseError } from '../../common.js';
import { MY_LISTINGS_CAP, type MyListingRow, type MyListingsView } from '../../../marketplaceReads.js';

const MY_LISTING_COLS = 'id, title, status, kind, listing_type, price_uec, price_type, quantity, created_at';

interface MyListingSqlRow {
    id: string;
    title: string;
    status: string;
    kind: string;
    listing_type: string;
    price_uec: number | null;
    price_type: string;
    quantity: number | null;
    created_at: string;
}

export async function readMyListings(organizationId: string, userId: number): Promise<MyListingsView> {
    if (!organizationId) throw new Error('readMyListings: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('readMyListings: userId is required');
    const { data, error } = await supabase.from('marketplace_listings').select(MY_LISTING_COLS)
        .eq('organization_id', organizationId)
        .eq('seller_id', userId)
        .eq('by_org', false)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MY_LISTINGS_CAP + 1);
    handleSupabaseError({ error, message: 'Failed to read your listings' });
    const raw = (data ?? []) as MyListingSqlRow[];
    const rows: MyListingRow[] = raw.slice(0, MY_LISTINGS_CAP).map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        kind: r.kind,
        listingType: r.listing_type,
        priceUec: r.price_uec,
        priceType: r.price_type,
        quantity: r.quantity,
        createdAt: r.created_at,
    }));
    return { rows, more: raw.length > MY_LISTINGS_CAP };
}
