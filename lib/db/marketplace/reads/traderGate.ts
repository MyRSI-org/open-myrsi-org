// =============================================================================
// The trading record's relatedness gate
// =============================================================================
// A record resolves only when the viewer could meet the trader. In our own org: oneself, a viewer holding a staff view
// permission, a member with an active listing on our shelf, or one the viewer traded with as the two member sides. Another
// org: an org listing of its own that reaches us (listingLiveFor), or an org-side contract with our org. Another org's
// member is never related here (their record is reached by a listing or a contract only, ./traderRecord.ts subjectOf). One
// gate, two readers: the record itself (./traderRecord.ts) and a listing saying whether its seller's record opens, so the
// link and the page it opens never disagree. Strict.

import { supabase, handleSupabaseError } from '../../common.js';
import { hasAnyStaffViewPerm } from '../../../staffPerms.js';
import { requireIntId, requireUuid } from '../../../pgrest.js';
import { listingLiveFor, type ListingReachRow } from '../sides.js';
import type { TraderRef } from './traders.js';

/** How many of a trader's live listings the gate looks through for one that reaches us. */
const REACH_PROBE = 50;

/** Who asks: the dispatcher's own member id and resolved permissions (never the payload's). */
export interface TraderViewer {
    userId: number;
    permissions?: string[];
}

const LISTING_REACH_COLS = 'id, organization_id, visibility, by_org, expires_at';
type ReachProbeRow = ListingReachRow & { expires_at: string | null };

/** Any of these live listings reaches the viewer's org (the accept's own test, strict). */
async function anyReaches(rows: ReachProbeRow[], viewerOrgId: string): Promise<boolean> {
    const now = Date.now();
    for (const row of rows) {
        if (row.expires_at !== null && Date.parse(row.expires_at) <= now) continue;
        if ((await listingLiveFor(row, viewerOrgId, { strict: true })) === 'live') return true;
    }
    return false;
}

/** The trader's own live listings (in their own org): a member's, or the org's own. */
async function liveListingsOf(ref: TraderRef): Promise<ReachProbeRow[]> {
    let q = supabase.from('marketplace_listings').select(LISTING_REACH_COLS)
        .eq('organization_id', ref.orgId).eq('status', 'active').is('review_hidden_at', null).is('moderation_closed_at', null);
    q = ref.isOrg ? q.eq('by_org', true) : q.eq('by_org', false).eq('seller_id', ref.memberId as number);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(REACH_PROBE);
    handleSupabaseError({ error, message: 'Failed to read the trading record' });
    // Past its expiry a listing is off every shelf (reads/listing.ts onShelf): no storefront, in our org or across.
    const now = Date.now();
    return ((data ?? []) as ReachProbeRow[]).filter((r) => r.expires_at === null || Date.parse(r.expires_at) > now);
}

/** A contract matching `filter` exists (one id read). */
async function anyContract(filter: string): Promise<boolean> {
    const { data, error } = await supabase.from('marketplace_contracts').select('id').or(filter).limit(1);
    handleSupabaseError({ error, message: 'Failed to read the trading record' });
    return ((data ?? []) as unknown[]).length > 0;
}

/** May this viewer read this trader's record (above)? A failed read throws. */
export async function relatedTrader(viewerOrgId: string, viewer: TraderViewer, ref: TraderRef): Promise<boolean> {
    const v = requireUuid(viewerOrgId, 'organizationId');
    if (ref.isOrg) {
        if (ref.orgId === viewerOrgId) return true;
        const o = requireUuid(ref.orgId, 'orgId');
        if (await anyReaches(await liveListingsOf(ref), viewerOrgId)) return true;
        return anyContract(`and(seller_is_org.eq.true,seller_org_id.eq.${o},buyer_org_id.eq.${v}),and(buyer_is_org.eq.true,buyer_org_id.eq.${o},seller_org_id.eq.${v})`);
    }
    const m = requireIntId(ref.memberId, 'memberId');
    // A member is asked for by id in our own org only (subjectOf); another org's member only by a listing or a contract.
    if (ref.orgId !== viewerOrgId) return false;
    if (ref.memberId === viewer.userId || hasAnyStaffViewPerm(viewer.permissions)) return true;
    // The storefront case: an active listing of theirs on our own shelf.
    if ((await liveListingsOf(ref)).length > 0) return true;
    // Else a party to a contract with them, the two member sides.
    const u = requireIntId(viewer.userId, 'userId');
    return anyContract(`and(seller_id.eq.${m},buyer_id.eq.${u}),and(seller_id.eq.${u},buyer_id.eq.${m})`);
}
