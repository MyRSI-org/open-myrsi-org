// =============================================================================
// A member gone, an org deleted
// =============================================================================
// marketplaceMemberGone, from every way a member leaves, the same sites as the Academy's and Alliances': the departure
// (lib/db/departure.ts recordDeparture), the deletion (lib/db/users.ts deleteUser), a PERMANENT ban (lib/db/bans.ts
// createBan) and every wire that moves a member to the Client ROLE ID. Each site runs it after the member has left,
// best-effort (logged; the leaving stands). It
//   1. closes the member's own listings as gone (a member listing they sell, draft, active, paused, expired or
//      already closed, one conditional update; the org's listings stand): each is stamped gone_closed_at (037), which
//      a release of stock never reopens (lib/db/marketplace.ts releaseListingStock, as a moderator's close), so a
//      sold-out listing of theirs whose last accept is cancelled later stays closed too, and an expired one is never
//      renewed by anyone else; only their own reopening clears it. A listing already stamped is stamped again
//   2. withdraws every open offer they are a member side of, theirs or on their listing ("They left the org.",
//      claim-first; the other side told, never the member), so nothing waits on someone who cannot answer;
//   3. resolves every owed row about them (notices.ts resolveOwedOnMemberGone: an offer they are a side of, and their
//      own copy of one owed to the org's holders, the other holders keeping theirs; a confirmation they owed as the
//      buyer; their own copy of a report owed to the desk), and every desk row owed on a report naming a listing step 1
//      closed (resolveReportsOnListingsGone; the report stays on the desk to decide).
// A contract in progress stands for the other side to finish or cancel. Every step runs even if the one before failed;
// any failure is thrown at the end so the caller logs it.
//
// Never throws (the delete goes ahead).
//   1. every open offer between the org and another org is withdrawn ("The org stopped trading here."): its rows close
//      where they live, the other org's side is told, nobody in the departing org;
//   2. every owed row in another org naming it closes (resolveOwedOnOrgDeleted: a confirmation another org owed on a
//      contract it sold, and any offer step 1 could not withdraw).
// After the delete, deleteOrganization calls dropMarketplaceOrphans (clock.ts): a contract whose two orgs are both gone
// is deleted (036 marketplace_drop_orphans); the clock is its backstop. The org's own rows go with the cascade; the other
// side's contract survives with the gone side's frozen name.

import { supabase } from '../common.js';
import { requireUuid } from '../../pgrest.js';
import { NOTICE_CONTRACT_COLS, resolveOwedOnMemberGone, resolveOwedOnOrgDeleted, resolveReportsOnListingsGone, withdrawOffer, type NoticeContract } from './notices.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.marketplace.gone' });

/** One page of open offers read (keyset by id). A walk stops (logged) after MAX_PAGES: 10,000 offers. */
const OFFER_PAGE = 200;
const MAX_PAGES = 50;
/** The statuses of a member listing closed as gone: the open ones close, and a closed (sold out) or expired one is stamped
 *  too, so nobody but its owner puts it back on sale. */
const GONE_LISTING_STATUSES = ['draft', 'active', 'paused', 'closed', 'expired'];

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

export interface MarketplaceGoneResult { listingsClosed: number; offersWithdrawn: number; resolved: number }
export interface MarketplaceOrgGoneResult { offersWithdrawn: number; resolved: number }

/**
 * Withdraw every proposed contract matching `filter` (a PostgREST or()) and `include` with `why`, keyset-paged by id.
 * Throws when the offers could not be read; an offer that did not move (an accept or a cancel got there first, or the
 * write failed) is counted in `stuck`.
 */
async function withdrawMatching(
    label: string,
    organizationId: string,
    filter: string,
    include: (c: NoticeContract) => boolean,
    why: 'gone' | 'switched_off',
    opts: Parameters<typeof withdrawOffer>[2],
): Promise<{ withdrawn: number; stuck: number }> {
    let withdrawn = 0;
    let stuck = 0;
    let after: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) { log.warn(`marketplace ${label}: the open offers were not all read`, { organizationId }); break; }
        let q = supabase.from('marketplace_contracts').select(NOTICE_CONTRACT_COLS).eq('status', 'proposed').or(filter);
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(OFFER_PAGE);
        if (error) throw new Error(`${label}: the open offers could not be read`);
        const rows = (data ?? []) as unknown as NoticeContract[];
        for (const row of rows) {
            if (!include(row)) continue;
            if (await withdrawOffer(row, why, opts)) withdrawn++;
            else stuck++;
        }
        if (rows.length < OFFER_PAGE) break;
        after = rows[rows.length - 1].id;
    }
    if (stuck > 0) log.warn(`marketplace ${label}: open offers left standing`, { organizationId, stuck });
    return { withdrawn, stuck };
}

/** Close a leaving member's Marketplace work (see the file comment). `organizationId` is required (fail closed). */
export async function marketplaceMemberGone(organizationId: string, memberId: number): Promise<MarketplaceGoneResult> {
    if (!organizationId) throw new Error('marketplaceMemberGone: organizationId is required');
    if (!isId(memberId)) throw new Error('marketplaceMemberGone: a member id is required');
    const org = requireUuid(organizationId, 'organizationId');
    const result: MarketplaceGoneResult = { listingsClosed: 0, offersWithdrawn: 0, resolved: 0 };
    const failures: unknown[] = [];

    let closedIds: string[] = [];
    try {
        const nowIso = new Date().toISOString();
        const { data, error } = await supabase.from('marketplace_listings')
            .update({ status: 'closed', gone_closed_at: nowIso, updated_at: nowIso })
            .eq('organization_id', org).eq('seller_id', memberId).eq('by_org', false).in('status', GONE_LISTING_STATUSES)
            .select('id');
        if (error) throw new Error('marketplaceMemberGone: the member\'s listings could not be closed');
        closedIds = ((data ?? []) as Array<{ id: string }>).map((l) => l.id);
        result.listingsClosed = closedIds.length;
    } catch (err) { failures.push(err); }

    // A report on the org's desk naming a listing closed as gone stops being owed (the report stays to decide).
    try {
        result.resolved += await resolveReportsOnListingsGone(org, closedIds);
    } catch (err) { failures.push(err); }

    try {
        const memberSide = `and(seller_id.eq.${memberId},seller_org_id.eq.${org},seller_is_org.eq.false),and(buyer_id.eq.${memberId},buyer_org_id.eq.${org},buyer_is_org.eq.false)`;
        const { withdrawn, stuck } = await withdrawMatching('member gone', org, memberSide, () => true, 'gone', { actorUserId: memberId });
        result.offersWithdrawn = withdrawn;
        if (stuck > 0) failures.push(new Error(`marketplaceMemberGone: ${stuck} offer(s) not withdrawn`));
    } catch (err) { failures.push(err); }

    try {
        result.resolved += await resolveOwedOnMemberGone(org, memberId);
    } catch (err) { failures.push(err); }

    if (failures.length > 0) throw new Error(`marketplaceMemberGone: ${failures.length} step(s) failed`, { cause: failures[0] });
    return result;
}

/** Never throws: the delete goes ahead. */
export async function marketplaceOrgGone(departingOrgId: string): Promise<MarketplaceOrgGoneResult> {
    const result: MarketplaceOrgGoneResult = { offersWithdrawn: 0, resolved: 0 };
    let org: string;
    try {
        org = requireUuid(departingOrgId, 'organizationId');
    } catch {
        log.error('marketplace org sweep: not an org id; nothing swept');
        return result;
    }

    try {
        // An offer between the org and another org (an offer inside the org goes with it).
        const across = (c: NoticeContract) => c.seller_org_id !== c.buyer_org_id;
        result.offersWithdrawn = (await withdrawMatching('org deleted', org, `seller_org_id.eq.${org},buyer_org_id.eq.${org}`, across, 'switched_off', { quietOrgIds: [org] })).withdrawn;
    } catch (err) {
        log.error('marketplace org sweep: the offers across orgs could not be withdrawn', { organizationId: org, err });
    }
    try {
        result.resolved = await resolveOwedOnOrgDeleted(org);
    } catch (err) {
        log.error('marketplace org sweep: the owed rows naming the org could not be resolved', { organizationId: org, err });
    }
    return result;
}
