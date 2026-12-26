// =============================================================================
// `marketplace:trader_record`
// =============================================================================
// One member's record or one org's, never merged: a member's is their member-side contracts and the ratings of them
// (ratee_id), an org's its org-side contracts and the ratings of the org (ratee_org_id). Never a ranking and never a
// computed label about a person: the mean with its count, contracts completed, delivered of accepted, the median
// reply and the cancellations, then the ratings received, newest first, a keyset page at a time.
//
// The relatedness gate: a record resolves only when the viewer could meet the trader. In our own org: oneself, a viewer holding a staff
// view permission, a member with an active listing on our shelf, or one the viewer traded with as the two member sides. Another org: an
// org listing of its own that reaches us (listingLiveFor), or an org-side contract with our org. `memberId` names a member of OUR org
// only: no face the server sends carries another org's member id, so another org's id (or none) is the ONE 404, never a label tied to an
// id. Another org's member is reached two ways only, each travelling as the guest label and never an id: `listingId`, the seller of a
// listing the viewer can see (./listing.ts visibleListing), and `contractId`, the other side of a contract the viewer stands on
// (./contracts.ts partyContract: their member side, or an org side they may act for). Our own org's listing is visible in any state, so
// `listingId` relates its seller only while it is on a shelf; off one (draft, paused, closed, hidden, taken down, expired) the gate
// above decides, exactly as `memberId` would.
//
// A viewer outside the trader's org reads the ratings anonymised: no rater, no contract id or title. So does a viewer on our
// own system Client ROLE ID: our rated contracts' titles and our raters' member ids are never a Client's, whatever its role
// was granted; an org whose Client role cannot be placed, or a viewer not found in it, reads them anonymised too (fails
// closed); our Client reads a rater who is our member as "a member". Strict throughout.

import { supabase, handleSupabaseError, isClientCallerFailClosed } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { requireUuid } from '../../../pgrest.js';
import { otherSideOf, recordGone } from '../sides.js';
import { TRADER_RATINGS_PAGE, type TraderRating, type TraderRecordView } from '../../../marketplaceReads.js';
import { faceOf, readTraderSummary, type TraderRef } from './traders.js';
import { listingRelatesSeller, listingSellerOf, visibleListing } from './listing.js';
import { partyContract, sideRefOf } from './contracts.js';
import { relatedTrader, type TraderViewer } from './traderGate.js';

export type { TraderViewer } from './traderGate.js';

/** A page of ratings holds at most this many. */
const RATINGS_PAGE_MAX = 50;

export interface TraderQuery {
    memberId?: number;
    orgId?: string;
    listingId?: string;
    contractId?: string;
    after?: number;
    limit?: number;
}

interface RatingRow {
    id: number;
    contract_id: string;
    rater_id: number | null;
    rater_role: string;
    stars: number;
    feedback: string | null;
    created_at: string;
}

/** Which trader is asked for: exactly one of a member of ours, an org, a listing's seller or a contract's other side. */
async function subjectOf(viewerOrgId: string, viewer: TraderViewer, query: TraderQuery): Promise<{ ref: TraderRef; seen: boolean }> {
    const asked = [query.memberId, query.orgId, query.listingId, query.contractId].filter((v) => v !== undefined).length;
    if (asked !== 1) throw new Error('readTraderRecord: name exactly one member, org, listing or contract');
    if (query.listingId !== undefined) {
        const { row, scope } = await visibleListing(viewerOrgId, query.listingId);
        const ref = listingSellerOf(row);
        if (!ref) throw recordGone(viewerOrgId, { listingId: row.id });
        // Our own org's listing is visible in any state, but off a shelf it is no storefront: the gate decides, as by id.
        // The listing read says the same through the same two rules (listing.ts recordOpens).
        return { ref, seen: listingRelatesSeller(row, scope, Date.now()) };
    }
    if (query.contractId !== undefined) {
        // A party meets the other side: their record resolves by that alone (the contract is the relation).
        const { row, standing } = await partyContract(viewerOrgId, viewer.userId, query.contractId);
        const ref = sideRefOf(row, otherSideOf(row, standing.side).side);
        if (!ref || (!ref.isOrg && ref.memberId === null)) throw recordGone(viewerOrgId, { contractId: row.id });
        return { ref, seen: true };
    }
    if (query.orgId !== undefined) {
        let orgId: string;
        try { orgId = requireUuid(query.orgId, 'orgId'); } catch { throw recordGone(viewerOrgId, {}); }
        const { data, error } = await supabase.from('organizations').select('id').eq('id', orgId).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the trading record' });
        if (!data) throw recordGone(viewerOrgId, { orgId });
        return { ref: { orgId, memberId: null, isOrg: true }, seen: false };
    }
    // A member of OUR org only, read in our org: another org's member id is the ONE 404 a made-up one gets.
    const memberId = query.memberId as number;
    if (!Number.isSafeInteger(memberId) || memberId <= 0) throw recordGone(viewerOrgId, {});
    const { data, error } = await supabase.from('users').select('id').eq('id', memberId).eq('organization_id', viewerOrgId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the trading record' });
    if (!data) throw recordGone(viewerOrgId, { memberId });
    return { ref: { orgId: viewerOrgId, memberId, isOrg: false }, seen: false };
}

/** The ratings received, newest first, from below `after` (a rating id). */
async function ratingsPage(ref: TraderRef, after: number | undefined, limit: number): Promise<RatingRow[]> {
    let q = supabase.from('marketplace_ratings').select('id, contract_id, rater_id, rater_role, stars, feedback, created_at');
    q = ref.isOrg ? q.eq('ratee_org_id', ref.orgId) : q.eq('ratee_id', ref.memberId as number);
    if (after !== undefined) q = q.lt('id', after);
    const { data, error } = await q.order('id', { ascending: false }).limit(limit + 1);
    handleSupabaseError({ error, message: 'Failed to read the trading record' });
    return ((data ?? []) as RatingRow[]).sort((a, b) => b.id - a.id);
}

/** The rated contracts' kind (and, for the trader's own org, title). */
async function contractsOf(ids: string[], withTitle: boolean): Promise<Map<string, { kind: string | null; title: string | null }>> {
    const out = new Map<string, { kind: string | null; title: string | null }>();
    const cols: string = withTitle ? 'id, kind, title' : 'id, kind';
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('marketplace_contracts').select(cols).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the trading record' });
        for (const c of (data ?? []) as unknown as Array<{ id: string; kind: string | null; title?: string | null }>) out.set(c.id, { kind: c.kind, title: c.title ?? null });
    }
    return out;
}

/** Which raters are members of our own org (read in our org). */
async function ourMembers(viewerOrgId: string, ids: number[]): Promise<Set<number>> {
    const out = new Set<number>();
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('users').select('id').eq('organization_id', viewerOrgId).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the trading record' });
        for (const u of (data ?? []) as Array<{ id: number }>) out.add(u.id);
    }
    return out;
}

/**
 * Is the viewer on our org's system Client ROLE ID? Their role is read in our org (never the payload's); a viewer not found
 * there, or an org whose Client role cannot be placed, answers yes (fails closed). A failed read throws.
 */
async function viewerIsClient(viewerOrgId: string, userId: number): Promise<boolean> {
    const { data, error } = await supabase.from('users').select('role_id').eq('id', userId).eq('organization_id', viewerOrgId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the trading record' });
    const row = data as { role_id: number | null } | null;
    if (!row) return true;
    return isClientCallerFailClosed(viewerOrgId, { roleId: row.role_id });
}

/** `marketplace:trader_record` for the viewer. Strict: a failed read throws; an unrelated trader is the ONE 404. */
export async function readTraderRecord(organizationId: string, viewer: TraderViewer, query: TraderQuery): Promise<TraderRecordView> {
    if (!organizationId) throw new Error('readTraderRecord: organizationId is required');
    const { ref, seen } = await subjectOf(organizationId, viewer, query);
    if (!seen && !(await relatedTrader(organizationId, viewer, ref))) {
        throw recordGone(organizationId, ref.isOrg ? { orgId: ref.orgId } : { memberId: ref.memberId });
    }
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? TRADER_RATINGS_PAGE), 1), RATINGS_PAGE_MAX);
    // The titles and our raters are named only inside the trader's org, and never to our Client (by role id): our Client
    // reads each of our raters as "a member", never an id.
    const ownOrg = ref.orgId === organizationId;
    const client = ownOrg && await viewerIsClient(organizationId, viewer.userId);
    const inOrg = ownOrg && !client;
    const [trader, record, page] = await Promise.all([
        faceOf(organizationId, ref),
        readTraderSummary(ref.isOrg ? { orgId: ref.orgId } : { memberId: ref.memberId as number }),
        ratingsPage(ref, query.after, limit),
    ]);
    const shown = page.slice(0, limit);
    const contracts = await contractsOf([...new Set(shown.map((r) => r.contract_id))], inOrg);
    const members = ownOrg
        ? await ourMembers(organizationId, [...new Set(shown.map((r) => r.rater_id).filter((id): id is number => id !== null))])
        : new Set<number>();
    const ratings: TraderRating[] = shown.map((r) => {
        const contract = contracts.get(r.contract_id);
        const base: TraderRating = { id: r.id, stars: r.stars, feedback: r.feedback, raterSide: r.rater_role, createdAt: r.created_at, contractKind: contract?.kind ?? null };
        if (client) return r.rater_id !== null && members.has(r.rater_id) ? { ...base, raterIsMember: true } : base;
        if (!inOrg) return base;
        return { ...base, contractTitle: contract?.title ?? null, raterMemberId: r.rater_id !== null && members.has(r.rater_id) ? r.rater_id : null };
    });
    return { trader, record, ratings, next: page.length > limit ? shown[shown.length - 1].id : null };
}
