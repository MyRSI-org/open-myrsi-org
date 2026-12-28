// =============================================================================
// Every Marketplace notice and every resolve, the one module
// =============================================================================
// Every Marketplace notice goes through notify() from here: source `marketplace`, subject the contract (a listing's own
// notice: the listing), category `trade` for the parties and `work` for the treasury desk, a link to its record
// (marketplaceNoticeLink: the contract, the listing, the Reports desk, the reporter's own reports; the treasury desk's two
// the desk), the ids in metadata. Every word is fixed: no title, amount, reason, name or org ever varies a title, a body or a
// push. The actor is never told of their own act, and a notice never fails the act that caused it: each send and each resolve
// is best-effort and logged.
//
// THE CROSS-ORG RULE. A party in another org is told in THEIR org, from that org's own members (a member side: the member;
// an org side: its holders), and every owed row is resolved in the org it lives in: an offer's in the listing's org (the
// side that answers it), a confirmation's in the buyer's org.
//
// WHO IS TOLD. A member side: that member (a Client may be a party; notify() drops a member who has left; never one with an
// active ban; the confirmation never to one whose side gone closed, memberPartyReachable). An org side:
// the live members of that org whose ROLE holds marketplace:sell_as_org (the permission is never office-grantable),
// never a member on the system Client ROLE ID (usersHoldingPermission leaves it out by id, as sides.ts does), never a
// member with an active ban; for owed work every such holder, for an fyi only those who acted on the contract for the org.
// The desk: the org's finance:approve holders, the same exclusions, less the actor.
//
// The owed types, each written ONLY together with every path that resolves it: marketplace_offer an offer waiting on
// the listing's owner side (the member owner, or the org's holders less the
//                        proposer), in the listing's org, subject the contract. Resolved by the accept (named to the
//                        acceptor), either side's cancel, the listing closed by its owner, a moderator or its last unit
//                        reserved (`system:listing_closed`), taken down (`system:taken_down`), expired or hidden
//                        (resolveListingOffers, the clock's and the desk's), withdrawn (`system:withdrawn`: Marketplace
//                        or org selling off on either side, a member gone, reach lost), either member gone
//                        (resolveOwedOnMemberGone) and the proposer's org deleted (resolveOwedOnOrgDeleted, the org
//                        sweep). A close that is undone (the listing reopened, renewed, or its last accept cancelled)
//                        owes the offers still proposed on it again (oweListingOffersAgain). marketplace_confirm every
//                        stage delivered: the buyer member, or the buyer org's holders less the actor, in the buyer's
//                        org. Resolved by the confirm (named to the confirmer), either side's cancel, the buyer member
//                        gone and the seller's org deleted. marketplace_report a report waiting on the org's desk: the
//                        listing org's marketplace:admin holders (the Client role out by id, banned members out) less the
//                        reporter, in that org, subject the report (`report:<id>`). Only a report the org's own desk
//                        decides is owed (queue `org`; a cross-tenant one goes to the platform). Resolved by the decision
//                        (named to the decider), the escalation to the platform (named to the escalator), the listing
//                        closed as gone (resolveReportsOnListingsGone, `system:gone`), a holder gone (their own copy) and
//                        the org deleted (its rows go with it: the report and its rows live only in the listing's org). A
//                        reported listing is never deleted (LISTING_IN_USE), so no delete outlives an open row. The desk
//                        works while Marketplace is off, so no switch resolves it. Every other type is fyi.
//
// THE ORG'S CHANNELS. An offer and a confirmation owed to those who sell for the org (its marketplace:sell_as_org
// holders) also post their fixed title and link in the org's Trade channel (notify()'s `room`). A member's own trade
// never posts, and nothing else here does.

import { supabase, isClientCallerFailClosed } from '../common.js';
import { notify, resolveNotifications } from '../notifications.js';
import { usersHoldingPermission } from '../permissionHolders.js';
import { filterActivelyBanned } from '../bans.js';
import { requireUuid } from '../../pgrest.js';
import { FINANCE_DESK_LINK } from '../../ledger.js';
import { marketplaceContractLink, marketplaceListingLink, marketplacePageLink } from '../../marketplaceLinks.js';
import { MARKETPLACE_WORDS, OFFER_WITHDRAWN_GONE_WORDS, type ContractSide } from '../../marketplace.js';
import { log as baseLog } from '../../log.js';
import type { NotificationCategory, NotificationKind, ResolvedBy } from '../../notificationSpine.js';
// blueprints is imported lazily (below): it pulls the stores and permission holders, and a static edge from here closed an import
// cycle that reordered module evaluation (a vi.mock in tests/justiceBenchRecusal stopped applying), as lib/db/bans.ts does for its own.

const log = baseLog.child({ module: 'db.marketplace.notices' });

export const MARKETPLACE_SOURCE = 'marketplace' as const;
/** The most people one Marketplace notice is routed to. */
export const MARKETPLACE_NOTIFY_CAP = 500;
/** One page of contracts a resolver or a withdrawal reads (keyset by id). */
const CONTRACT_PAGE = 200;
/** A walk stops (logged) after this many pages: 10,000 contracts. */
const MAX_PAGES = 50;
/** The acts one contract's org side records: a handful per stage, never near this. */
const ACTS_READ_MAX = 200;
/** One member's open Marketplace owed rows read at once when they leave (one page). */
const OWED_READ_MAX = 500;

/**
 * Where a type opens: its contract (on My contracts), its listing (on Listings), the Reports desk, the reporter's
 * own reports (their Trading record), or the treasury desk. Each is a page or a record the shell mounts
 * (tests/marketplaceNoticeLinks.test.ts reads every one back through the client's own parser).
 */
export type MarketplaceNoticeOpens = 'contract' | 'listing' | 'reports' | 'my_reports' | 'treasury_desk';
type Spec = { kind: NotificationKind; category: NotificationCategory; push: boolean; opens: MarketplaceNoticeOpens };

/** How each type is sent. `push: false` is bell only. */
export const MARKETPLACE_NOTICES = {
    marketplace_offer:             { kind: 'action', category: 'trade', push: true,  opens: 'contract' },
    marketplace_confirm:           { kind: 'action', category: 'trade', push: true,  opens: 'contract' },
    marketplace_accepted:          { kind: 'fyi',    category: 'trade', push: true,  opens: 'contract' },
    marketplace_stage_delivered:   { kind: 'fyi',    category: 'trade', push: true,  opens: 'contract' },
    marketplace_completed:         { kind: 'fyi',    category: 'trade', push: true,  opens: 'contract' },
    marketplace_cancelled:         { kind: 'fyi',    category: 'trade', push: true,  opens: 'contract' },
    marketplace_rated:             { kind: 'fyi',    category: 'trade', push: true,  opens: 'contract' },
    marketplace_message:           { kind: 'fyi',    category: 'trade', push: false, opens: 'contract' },
    marketplace_expiring:          { kind: 'fyi',    category: 'trade', push: false, opens: 'listing' },
    marketplace_payment_due:       { kind: 'fyi',    category: 'work',  push: false, opens: 'treasury_desk' },
    marketplace_payment_to_reject: { kind: 'fyi',    category: 'work',  push: false, opens: 'treasury_desk' },
    marketplace_report:            { kind: 'action', category: 'work',  push: false, opens: 'reports' },
    marketplace_report_decided:    { kind: 'fyi',    category: 'trade', push: false, opens: 'my_reports' },
} as const satisfies Record<string, Spec>;
export type MarketplaceNoticeType = keyof typeof MARKETPLACE_NOTICES;

/** The link a notice of `type` about `sourceId` (its contract or listing id; a report's subject) carries. */
export function marketplaceNoticeLink(type: MarketplaceNoticeType, sourceId: string): string {
    switch (MARKETPLACE_NOTICES[type].opens) {
        case 'contract': return marketplaceContractLink(sourceId);
        case 'listing': return marketplaceListingLink(sourceId);
        case 'reports': return marketplacePageLink('reports');
        case 'my_reports': return marketplacePageLink('record');
        case 'treasury_desk': return FINANCE_DESK_LINK;
    }
}

/** The words of every notice. Fixed: nothing a member wrote, no title, amount, name or org. */
export const MARKETPLACE_NOTICE_WORDS = {
    offer: { title: 'An offer to answer', body: 'Someone made an offer on a listing.' },
    confirm: { title: 'Confirm receipt', body: 'Every stage of a contract is delivered. Confirm receipt.' },
    accepted: { title: 'Offer accepted', body: 'The other side accepted your offer.' },
    stage_delivered: { title: 'Stage delivered', body: 'The other side delivered a stage of a contract.' },
    completed: { title: 'Contract complete', body: 'The other side confirmed receipt. You can rate them now.' },
    cancelled: { title: 'Contract cancelled', body: 'The other side cancelled. The reason is on the contract.' },
    withdrawn: { title: 'An offer was withdrawn', body: 'An offer was withdrawn. The contract says why.' },
    rated: { title: 'A rating was left', body: 'The other side rated a contract.' },
    message: { title: 'A new message', body: 'The other side wrote on a contract.' },
    expiring: { title: 'Listing expires soon', body: 'A listing expires within a day. Renew or close it in the Marketplace.' },
    payment_due: { title: 'Sale awaiting payment', body: 'A Marketplace sale is on the treasury desk as money expected.' },
    payment_to_reject: { title: 'A payment to reject', body: 'A cancelled Marketplace contract left a payment waiting. Reject it on the treasury desk.' },
    report: { title: 'Report to review', body: 'A listing or contract was reported. Review it on the Reports desk.' },
    report_decided: { title: 'Your report was decided', body: 'A moderator decided your report. See your reports.' },
} as const;

export const OFFER_TYPE = 'marketplace_offer' as const;
export const CONFIRM_TYPE = 'marketplace_confirm' as const;
export const REPORT_TYPE = 'marketplace_report' as const;
type OwedType = typeof OFFER_TYPE | typeof CONFIRM_TYPE | typeof REPORT_TYPE;

/** Why the system closed an owed row (`system:<reason>`). */
export type MarketplaceCloseReason =
    | 'accepted' | 'confirmed' | 'cancelled' | 'withdrawn' | 'listing_closed' | 'taken_down' | 'expired' | 'hidden'
    | 'gone' | 'org_deleted' | 'decided' | 'escalated';
const system = (reason: MarketplaceCloseReason): ResolvedBy => ({ by: 'system', reason });

/** A withdrawn offer's cancel reason on the contract, in fixed words (never a member's). */
export type WithdrawWhy = 'switched_off' | 'gone' | 'reach_lost';
export const OFFER_WITHDRAWN_WORDS: Record<WithdrawWhy, string> = {
    switched_off: 'The org stopped trading here.',
    gone: OFFER_WITHDRAWN_GONE_WORDS,
    reach_lost: MARKETPLACE_WORDS.NO_LONGER_REACHES.words,
};

// ── The contract as a notice reads it ─────────────────────────────────────────

/** The columns a notice needs of a contract: its sides, its listing's org, its proposer and its status. */
export interface NoticeContract {
    id: string;
    status?: string | null;
    listing_id?: string | null;
    listing_org_id?: string | null;
    seller_id: number | null;
    seller_org_id: string | null;
    seller_is_org?: boolean | null;
    buyer_id: number | null;
    buyer_org_id: string | null;
    buyer_is_org?: boolean | null;
    proposed_by_id?: number | null;
}
export const NOTICE_CONTRACT_COLS = 'id, status, listing_id, listing_org_id, seller_id, seller_org_id, seller_is_org, buyer_id, buyer_org_id, buyer_is_org, proposed_by_id';

/** Who acted: the dispatcher's member, in their own org. */
export interface NoticeActor { userId: number; organizationId: string }

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const isOrgSide = (c: NoticeContract, side: ContractSide): boolean => (side === 'seller' ? c.seller_is_org : c.buyer_is_org) === true;
const orgOf = (c: NoticeContract, side: ContractSide): string | null => (side === 'seller' ? c.seller_org_id : c.buyer_org_id) ?? null;
const memberOf = (c: NoticeContract, side: ContractSide): number | null => (isOrgSide(c, side) ? null : (side === 'seller' ? c.seller_id : c.buyer_id));
export const otherSide = (side: ContractSide): ContractSide => (side === 'seller' ? 'buyer' : 'seller');

/** The member who did it when they belong to the org whose rows close, else the system's reason. */
const byIn = (rowsOrgId: string | null | undefined, actor: NoticeActor | null, reason: MarketplaceCloseReason): ResolvedBy =>
    (actor && actor.organizationId === rowsOrgId && isId(actor.userId) ? { by: 'user', userId: actor.userId } : system(reason));

/**
 * The side that made the offer: the member side whose member proposed it, else the org side that does not own the
 * listing (an org never trades with itself, so two org sides are in two orgs), else the one org side. Null on a row with
 * no proposer recorded.
 */
export function proposerSide(c: NoticeContract): ContractSide | null {
    if (!isId(c.proposed_by_id)) return null;
    for (const side of ['seller', 'buyer'] as const) if (memberOf(c, side) === c.proposed_by_id) return side;
    const orgSides = (['seller', 'buyer'] as const).filter((s) => isOrgSide(c, s));
    if (orgSides.length === 2) return orgSides.find((s) => orgOf(c, s) !== c.listing_org_id) ?? null;
    return orgSides[0] ?? null;
}

// ── Who is told ──────────────────────────────────────────────────────────────

/**
 * `organizationId`'s live members whose ROLE holds marketplace:sell_as_org: the system Client role out by id, banned
 * members out. A failed read is nobody, logged.
 */
export async function sellAsOrgHolders(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('sellAsOrgHolders: organizationId is required');
    try {
        return (await usersHoldingPermission(organizationId, 'marketplace:sell_as_org', { source: 'role', excludeBanned: true, cap: MARKETPLACE_NOTIFY_CAP })).ids;
    } catch (err) {
        log.warn('marketplace: who sells for the org could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/** `organizationId`'s finance:approve holders (the desk's gate): the Client role out by id, banned members out. */
export async function treasuryDesk(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('treasuryDesk: organizationId is required');
    try {
        return (await usersHoldingPermission(organizationId, 'finance:approve', { excludeBanned: true, cap: MARKETPLACE_NOTIFY_CAP })).ids;
    } catch (err) {
        log.warn('marketplace: the treasury desk could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/** The members who acted on the contract for this org side (its acts). A failed read is nobody, logged. */
async function orgSideActors(c: NoticeContract, side: ContractSide, organizationId: string): Promise<number[]> {
    const { data, error } = await supabase.from('marketplace_contract_acts')
        .select('actor_id')
        .eq('contract_id', c.id)
        .eq('organization_id', organizationId)
        .eq('side', side)
        .eq('as_org', true)
        .order('id', { ascending: true })
        .limit(ACTS_READ_MAX);
    if (error) {
        log.warn('marketplace: who acted for the org could not be read; nobody told', { organizationId, contractId: c.id, code: error.code });
        return [];
    }
    return [...new Set(((data ?? []) as Array<{ actor_id: number | null }>).map((r) => r.actor_id).filter(isId))];
}

/**
 * Who hears an fyi about one side, and in which org: its member (never with an active ban), or the members who acted on
 * the contract for its org and still hold the permission (never a Client by role id, never banned, never gone). Null when
 * the side has no org.
 */
export async function sideAudience(c: NoticeContract, side: ContractSide): Promise<{ organizationId: string; ids: number[] } | null> {
    const organizationId = orgOf(c, side);
    if (!organizationId) return null;
    if (!isOrgSide(c, side)) {
        const member = memberOf(c, side);
        return { organizationId, ids: isId(member) && await memberPartyReachable(c, organizationId, member, false) ? [member] : [] };
    }
    const [holders, actors] = await Promise.all([sellAsOrgHolders(organizationId), orgSideActors(c, side, organizationId)]);
    const acted = new Set(actors);
    return { organizationId, ids: holders.filter((id) => acted.has(id)) };
}

// ── The one sender, the one resolver ────────────────────────────────────────

interface Send {
    type: MarketplaceNoticeType;
    words: { readonly title: string; readonly body: string };
    sourceId: string;
    metadata: Record<string, string | number>;
    /** The actor of the act (never told of it), and anyone else who must not be. */
    excludeUserIds?: ReadonlyArray<number | null | undefined>;
    /** Owed to the org's sellers (their list drawn from this permission): also post in the org's Trade channel. */
    room?: 'marketplace:sell_as_org';
}

/** One spine call to `userIds` (deduped, the excluded out) in `organizationId`'s tenant. Best-effort: never throws. */
export async function sendMarketplaceNotice(organizationId: string | null | undefined, userIds: readonly number[], s: Send): Promise<number[]> {
    if (!organizationId) return [];
    const excluded = new Set((s.excludeUserIds ?? []).filter(isId));
    const ids = [...new Set(userIds)].filter((id) => isId(id) && !excluded.has(id)).slice(0, MARKETPLACE_NOTIFY_CAP);
    if (ids.length === 0) return [];
    const spec = MARKETPLACE_NOTICES[s.type];
    try {
        const { recipientIds } = await notify({
            organizationId,
            to: { users: ids },
            kind: spec.kind,
            category: spec.category,
            source: MARKETPLACE_SOURCE,
            sourceId: s.sourceId,
            type: s.type,
            title: s.words.title,
            body: s.words.body,
            link: marketplaceNoticeLink(s.type, s.sourceId),
            metadata: s.metadata,
            push: spec.push ? { tag: `${s.type}-${s.sourceId}`, data: { ...s.metadata } } : false,
            ...(spec.push && s.room ? { room: { group: s.room } } : {}),
        });
        return recipientIds;
    } catch (err) {
        log.warn('a marketplace notice failed', { organizationId, type: s.type, err });
        return [];
    }
}

/** Close one subject's open rows of the named owed types in `organizationId`, every inbox at once. Best-effort. */
const resolveOwed = async (organizationId: string | null | undefined, contractId: string, types: readonly OwedType[], resolvedBy: ResolvedBy): Promise<number> =>
    (await tryResolveOwed(organizationId, contractId, types, resolvedBy)) ?? 0;

/** As above; null where the rows could not be closed. */
async function tryResolveOwed(organizationId: string | null | undefined, contractId: string, types: readonly OwedType[], resolvedBy: ResolvedBy): Promise<number | null> {
    if (!organizationId) return 0;
    try {
        return await resolveNotifications({ organizationId, source: MARKETPLACE_SOURCE, sourceId: contractId, resolvedBy, scope: 'group', types });
    } catch (err) {
        log.warn('a marketplace resolve failed', { organizationId, contractId, types, err });
        return null;
    }
}

/** An fyi about the contract to one side (sideAudience), never the actor. */
async function tellSide(c: NoticeContract, side: ContractSide, type: MarketplaceNoticeType, words: Send['words'], actorUserId: number | null | undefined, extra: Record<string, number> = {}): Promise<number> {
    try {
        const audience = await sideAudience(c, side);
        if (!audience) return 0;
        const told = await sendMarketplaceNotice(audience.organizationId, audience.ids, {
            type, words, sourceId: c.id, metadata: { contractId: c.id, ...extra }, excludeUserIds: [actorUserId],
        });
        return told.length;
    } catch (err) {
        log.warn('a marketplace notice to a side failed', { contractId: c.id, type, err });
        return 0;
    }
}

// ── marketplace_offer: owed by the listing's owner side ──────────────────────

/**
 * An offer arrived (action, trade, push; subject the contract), in the listing's org: the member owner while they are live
 * (memberOwnerLive: the listing not closed as gone, the owner a live member of the org off the system Client ROLE ID), or
 * the org's holders less the proposer. Nobody there to answer it: no row (logged). Returns how many were told.
 */
export async function oweOffer(o: { contractId: string; listingOrgId: string; listingId: string; byOrg: boolean; proposerId: number }): Promise<number> {
    try {
        let to: number[];
        if (o.byOrg) {
            to = await sellAsOrgHolders(o.listingOrgId);
        } else {
            const stamped = await supabase.from('marketplace_listings')
                .select('seller_id, gone_closed_at')
                .eq('id', o.listingId)
                .eq('organization_id', o.listingOrgId)
                .eq('by_org', false)
                .maybeSingle();
            let listing = stamped.data as { seller_id: number | null; gone_closed_at: string | null } | null;
            let error = stamped.error;
            if (error && error.code === '42703') {
                const plain = await supabase.from('marketplace_listings')
                    .select('seller_id')
                    .eq('id', o.listingId)
                    .eq('organization_id', o.listingOrgId)
                    .eq('by_org', false)
                    .maybeSingle();
                const row = plain.data as { seller_id: number | null } | null;
                listing = row ? { seller_id: row.seller_id, gone_closed_at: null } : null;
                error = plain.error;
            }
            if (error) throw error;
            if (!listing || !isId(listing.seller_id) || !(await memberOwnerLive(o.listingOrgId, listing))) {
                log.info('marketplace: an offer on a listing whose owner is not live; owed to nobody', { organizationId: o.listingOrgId, contractId: o.contractId });
                return 0;
            }
            to = [listing.seller_id];
        }
        return await offerOwedTo(o, to, o.byOrg);
    } catch (err) {
        log.warn('marketplace: the offer notice failed', { organizationId: o.listingOrgId, contractId: o.contractId, err });
        return 0;
    }
}

/**
 * The offer's owed rows to `to` (the proposer left out), in the listing's org. Never throws; returns how many were told.
 * `forOrg`: `to` is the org's sellers (an org listing), so the offer also posts in the org's Trade channel.
 */
async function offerOwedTo(o: { contractId: string; listingOrgId: string; proposerId: number }, to: number[], forOrg: boolean): Promise<number> {
    try {
        const told = await sendMarketplaceNotice(o.listingOrgId, to, {
            type: OFFER_TYPE, words: MARKETPLACE_NOTICE_WORDS.offer, sourceId: o.contractId,
            metadata: { contractId: o.contractId }, excludeUserIds: [o.proposerId],
            ...(forOrg ? { room: 'marketplace:sell_as_org' as const } : {}),
        });
        if (told.length === 0) log.warn('marketplace: nobody to answer an offer; owed to nobody', { organizationId: o.listingOrgId, contractId: o.contractId });
        return told.length;
    } catch (err) {
        log.warn('marketplace: the offer notice failed', { organizationId: o.listingOrgId, contractId: o.contractId, err });
        return 0;
    }
}

/** The offer was accepted: every owner inbox clears (named to the acceptor), and the proposer side is told. */
export async function noticeAccepted(c: NoticeContract, actor: NoticeActor, actorSide: ContractSide): Promise<void> {
    await resolveOwed(c.listing_org_id, c.id, [OFFER_TYPE], byIn(c.listing_org_id, actor, 'accepted'));
    await tellSide(c, otherSide(actorSide), 'marketplace_accepted', MARKETPLACE_NOTICE_WORDS.accepted, actor.userId);
}

/**
 * The listing's open offers stop being owed: its owner or a moderator closed it, its last unit was reserved, a moderator
 * took it down or hid it, or it expired (the clock). Every proposed contract on it, in the listing's org. Returns how
 * many rows closed.
 */
export const resolveListingOffers = async (listingOrgId: string, listingId: string, reason: ListingOffersReason): Promise<number> =>
    (await settleListingOffers(listingOrgId, listingId, reason)).closed;

type ListingOffersReason = 'listing_closed' | 'taken_down' | 'expired' | 'hidden';

/** The same, and whether every offer was reached (`whole`). Run again, it closes what is left. */
export async function settleListingOffers(listingOrgId: string, listingId: string, reason: ListingOffersReason): Promise<{ closed: number; whole: boolean }> {
    if (!listingOrgId) throw new Error('settleListingOffers: listingOrgId is required');
    let closed = 0;
    let whole = true;
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = supabase.from('marketplace_contracts')
            .select('id')
            .eq('listing_id', listingId)
            .eq('listing_org_id', listingOrgId)
            .eq('status', 'proposed');
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
        if (error) {
            log.warn("marketplace: a listing's offers could not be read; their rows stay open", { organizationId: listingOrgId, listingId, code: error.code });
            return { closed, whole: false };
        }
        const rows = (data ?? []) as Array<{ id: string }>;
        for (const r of rows) {
            const n = await tryResolveOwed(listingOrgId, r.id, [OFFER_TYPE], system(reason));
            if (n === null) whole = false;
            else closed += n;
        }
        if (rows.length < CONTRACT_PAGE) return { closed, whole };
        after = rows[rows.length - 1].id;
    }
    log.warn("marketplace: a listing's offers were not all read", { organizationId: listingOrgId, listingId });
    return { closed, whole: false };
}

/**
 * After an accept reserved units: when that closed the listing or took the last unit of one an era paused (a reservation
 * closes only a live listing), its other offers stop being owed. Reopening the paused one owes them again.
 */
export async function resolveOffersIfListingClosed(listingOrgId: string | null | undefined, listingId: string | null | undefined): Promise<number> {
    if (!listingOrgId || !listingId) return 0;
    try {
        const { data, error } = await supabase.from('marketplace_listings')
            .select('status, quantity, quantity_claimed')
            .eq('id', listingId)
            .eq('organization_id', listingOrgId)
            .maybeSingle();
        if (error) throw error;
        const l = data as { status?: string; quantity?: number | null; quantity_claimed?: number | null } | null;
        const full = l?.quantity != null && Number(l.quantity_claimed ?? 0) >= l.quantity;
        return l?.status === 'closed' || full ? await resolveListingOffers(listingOrgId, listingId, 'listing_closed') : 0;
    } catch (err) {
        log.warn("marketplace: the listing's state after an accept could not be read; its other offers stay owed", { organizationId: listingOrgId, listingId, err });
        return 0;
    }
}

/**
 * Is a member listing's owner still someone its offers can be owed to? Not when the listing was closed as gone (the stamp
 * stays until the owner reopens it themselves), and not when the owner is not a live member (isLiveMember). A read that
 * fails throws (the caller owes nothing).
 */
async function memberOwnerLive(listingOrgId: string, listing: { seller_id: number | null; gone_closed_at: string | null }): Promise<boolean> {
    if (listing.gone_closed_at || !isId(listing.seller_id)) return false;
    return isLiveMember(listingOrgId, listing.seller_id);
}

/**
 * Is this member live in the org: a row there, not deleted, off the system Client ROLE ID (a departure moves them there; an
 * org whose Client role cannot be placed fails closed), and with no active ban (the ban read the holder audiences use; a
 * permanent ban leaves the users row as it was)? A read that fails throws.
 */
export async function isLiveMember(organizationId: string, userId: number): Promise<boolean> {
    if (!organizationId) throw new Error('isLiveMember: organizationId is required');
    if (!isId(userId)) return false;
    const { data, error } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    const owner = data as { role_id: number | null; deleted_at: string | null } | null;
    if (!owner || owner.deleted_at) return false;
    if (await isClientCallerFailClosed(organizationId, { roleId: owner.role_id })) return false;
    return !(await filterActivelyBanned(organizationId, [userId])).has(userId);
}

/**
 * Has this member left the org the way gone closes their work (gone.ts): no row there, deleted, on the system Client ROLE
 * ID (an org whose Client role cannot be placed fails closed), or under a permanent ban? A temporary ban is not gone (it
 * closes nothing). Read whatever the listing's stamp says, so a listing whose owner left before v16 (no gone run, no stamp)
 * answers the same. A read that fails throws.
 */
export async function isGoneMember(organizationId: string, userId: number | null | undefined): Promise<boolean> {
    if (!organizationId) throw new Error('isGoneMember: organizationId is required');
    if (!isId(userId)) return true;
    const { data, error } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    const member = data as { role_id: number | null; deleted_at: string | null } | null;
    if (!member || member.deleted_at) return true;
    if (await isClientCallerFailClosed(organizationId, { roleId: member.role_id })) return true;
    const { data: bans, error: banErr } = await supabase.from('organization_bans')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('lifted_at', null)
        .is('expires_at', null)
        .limit(1);
    if (banErr) throw banErr;
    return ((bans ?? []) as unknown[]).length > 0;
}

/**
 * Can a member party still be reached about this contract? Never with an active ban (fyi or owed). For owed work (the
 * confirmation) also never once gone has closed their side: deleted, no longer in the org, or departed after the contract
 * was made (a member who departed and then traded as a Client is a party like any Client). A member moved to the Client
 * role stays a party (a Client may be one, and the row keeps no mark of the move). A read that fails throws.
 */
async function memberPartyReachable(c: NoticeContract, organizationId: string, userId: number, owed: boolean): Promise<boolean> {
    if (owed) {
        const { data, error } = await supabase.from('users')
            .select('id, departed_at, deleted_at')
            .eq('id', userId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error) throw error;
        const party = data as { departed_at: string | null; deleted_at: string | null } | null;
        if (!party || party.deleted_at) return false;
        if (party.departed_at) {
            const { data: made, error: madeErr } = await supabase.from('marketplace_contracts')
                .select('created_at')
                .eq('id', c.id)
                .eq('buyer_org_id', organizationId)
                .maybeSingle();
            if (madeErr) throw madeErr;
            const createdAt = (made as { created_at: string | null } | null)?.created_at;
            if (!createdAt || Date.parse(createdAt) <= Date.parse(party.departed_at)) return false;
        }
    }
    return !(await filterActivelyBanned(organizationId, [userId])).has(userId);
}

/**
 * The listing is on sale again after a close that resolved its offers (its owner or a holder reopened or renewed it, a
 * cancel released the units its last accept took, or a refused accept's rollback reopened it): every offer still proposed on it can be accepted again, so it is owed
 * again, in the listing's org, to the owner side oweOffer names (the member owner, or the holders less the proposer). An
 * offer that still has an open row anywhere in the org is left as it is (never owed twice). A member listing whose owner
 * is not live is owed nothing again (memberOwnerLive): closed as gone (037 `gone_closed_at`), or its owner no longer a
 * member of the org, departed, or on the system Client ROLE ID. Best-effort: never throws. Returns how many were told.
 */
export async function oweListingOffersAgain(listingOrgId: string | null | undefined, listingId: string | null | undefined): Promise<number> {
    if (!listingOrgId || !listingId) return 0;
    try {
        const { data: l, error: lErr } = await supabase.from('marketplace_listings')
            .select('id, status, by_org, seller_id, gone_closed_at, review_hidden_at')
            .eq('id', listingId)
            .eq('organization_id', listingOrgId)
            .maybeSingle();
        if (lErr) throw lErr;
        const listing = l as { status: string | null; by_org: boolean | null; seller_id: number | null; gone_closed_at: string | null; review_hidden_at?: string | null } | null;
        // A listing a moderator hid (under review) starts nothing: its offers wait for the decision.
        if (!listing || listing.status !== 'active' || listing.review_hidden_at) return 0;
        if (listing.by_org !== true && !(await memberOwnerLive(listingOrgId, listing))) {
            log.info("marketplace: a reopened listing's owner is not live; its offers are owed to nobody", { organizationId: listingOrgId, listingId });
            return 0;
        }
        // The owner side, read once: the member owner proven live above, or the org's holders.
        const to = listing.by_org === true ? await sellAsOrgHolders(listingOrgId) : (isId(listing.seller_id) ? [listing.seller_id] : []);
        let told = 0;
        let after: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            let q = supabase.from('marketplace_contracts')
                .select('id, proposed_by_id')
                .eq('listing_id', listingId)
                .eq('listing_org_id', listingOrgId)
                .eq('status', 'proposed');
            if (after) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
            if (error) throw error;
            const offers = (data ?? []) as Array<{ id: string; proposed_by_id: number | null }>;
            for (const o of offers) {
                // An exact head count, one offer at a time: a row list could be cut at the response ceiling.
                const { count, error: openErr } = await supabase.from('notifications')
                    .select('id', { count: 'exact', head: true })
                    .eq('organization_id', listingOrgId)
                    .eq('source', MARKETPLACE_SOURCE)
                    .eq('source_id', o.id)
                    .eq('type', OFFER_TYPE)
                    .eq('kind', 'action')
                    .is('resolved_at', null);
                if (openErr || count == null) {
                    log.warn('marketplace: whether an offer is still owed could not be read; it is left as it is', { organizationId: listingOrgId, contractId: o.id, code: openErr?.code });
                    continue;
                }
                if (count > 0) continue;
                told += await offerOwedTo({ contractId: o.id, listingOrgId, proposerId: isId(o.proposed_by_id) ? o.proposed_by_id : 0 }, to, listing.by_org === true);
            }
            if (offers.length < CONTRACT_PAGE) return told;
            after = offers[offers.length - 1].id;
        }
        log.warn("marketplace: a reopened listing's offers were not all read", { organizationId: listingOrgId, listingId });
        return told;
    } catch (err) {
        log.warn("marketplace: a reopened listing's offers could not be owed again", { organizationId: listingOrgId, listingId, err });
        return 0;
    }
}

// ── marketplace_confirm: owed by the buyer side once every stage is delivered ─

/**
 * A stage was delivered. The last one (the contract delivered) owes the buyer side its confirmation (action, trade, push;
 * the buyer member, or the buyer org's holders), in the buyer's org; one before it tells the buyer side (fyi). Never the
 * actor (a member seller is the actor: only the seller side delivers).
 */
export async function noticeStageDelivered(c: NoticeContract, actor: NoticeActor, contractStatus: string | null, stageId: number): Promise<void> {
    if (contractStatus !== 'delivered') {
        await tellSide(c, 'buyer', 'marketplace_stage_delivered', MARKETPLACE_NOTICE_WORDS.stage_delivered, actor.userId, { stageId });
        return;
    }
    const organizationId = c.buyer_org_id;
    if (!organizationId) return;
    try {
        const forOrg = isOrgSide(c, 'buyer');
        const to = forOrg
            ? await sellAsOrgHolders(organizationId)
            : (isId(c.buyer_id) && await memberPartyReachable(c, organizationId, c.buyer_id, true) ? [c.buyer_id] : []);
        const told = await sendMarketplaceNotice(organizationId, to, {
            type: CONFIRM_TYPE, words: MARKETPLACE_NOTICE_WORDS.confirm, sourceId: c.id,
            metadata: { contractId: c.id }, excludeUserIds: [actor.userId],
            ...(forOrg ? { room: 'marketplace:sell_as_org' as const } : {}),
        });
        if (told.length === 0) log.warn('marketplace: nobody to confirm a delivery; owed to nobody', { organizationId, contractId: c.id });
    } catch (err) {
        log.warn('marketplace: the confirmation notice failed', { organizationId, contractId: c.id, err });
    }
}

// ── A temporary ban ended (the clock) ───────────────────────────────────────

/**
 * A member's temporary ban ended (lifted, or run out at its expires_at; the clock finds both). Nothing was owed to them
 * while it was active, so what still waits on them is owed again, in their org, each only when no open row of it is left
 * (never owed twice): every offer still proposed on their active member listings (oweListingOffersAgain, which owes nothing
 * while they are not live), and the confirmation of each delivered contract where they are the member buyer
 * (memberPartyReachable). Best-effort: never throws. Returns how many rows were written.
 */
export async function oweAgainAfterBan(organizationId: string, userId: number): Promise<number> {
    if (!organizationId || !isId(userId)) return 0;
    let told = 0;
    try {
        let after: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            let q = supabase.from('marketplace_listings')
                .select('id')
                .eq('organization_id', organizationId)
                .eq('seller_id', userId)
                .eq('by_org', false)
                .eq('status', 'active');
            if (after) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
            if (error) throw error;
            const rows = (data ?? []) as Array<{ id: string }>;
            for (const r of rows) told += await oweListingOffersAgain(organizationId, r.id);
            if (rows.length < CONTRACT_PAGE) break;
            after = rows[rows.length - 1].id;
        }
    } catch (err) {
        log.warn("marketplace: a member's listings could not be read after a ban ended; their offers stay as they are", { organizationId, userId, err });
    }
    try {
        let after: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            let q = supabase.from('marketplace_contracts')
                .select(NOTICE_CONTRACT_COLS)
                .eq('status', 'delivered')
                .eq('buyer_org_id', organizationId)
                .eq('buyer_id', userId);
            if (after) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
            if (error) throw error;
            const rows = (data ?? []) as unknown as NoticeContract[];
            for (const c of rows) if (!isOrgSide(c, 'buyer')) told += await oweConfirmAgain(c, organizationId, userId);
            if (rows.length < CONTRACT_PAGE) break;
            after = rows[rows.length - 1].id;
        }
    } catch (err) {
        log.warn("marketplace: a member's deliveries could not be read after a ban ended; their confirmations stay as they are", { organizationId, userId, err });
    }
    return told;
}

/** A delivered contract's confirmation owed again to its member buyer, only when no open row of it is left in their org
 *  and they can be reached (memberPartyReachable). Never throws; returns how many were told. */
async function oweConfirmAgain(c: NoticeContract, organizationId: string, userId: number): Promise<number> {
    try {
        const { count, error } = await supabase.from('notifications')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('source', MARKETPLACE_SOURCE)
            .eq('source_id', c.id)
            .eq('type', CONFIRM_TYPE)
            .eq('kind', 'action')
            .is('resolved_at', null);
        if (error || count == null) {
            log.warn('marketplace: whether a confirmation is still owed could not be read; it is left as it is', { organizationId, contractId: c.id, code: error?.code });
            return 0;
        }
        if (count > 0 || !(await memberPartyReachable(c, organizationId, userId, true))) return 0;
        const told = await sendMarketplaceNotice(organizationId, [userId], {
            type: CONFIRM_TYPE, words: MARKETPLACE_NOTICE_WORDS.confirm, sourceId: c.id, metadata: { contractId: c.id },
        });
        return told.length;
    } catch (err) {
        log.warn('marketplace: a confirmation could not be owed again', { organizationId, contractId: c.id, err });
        return 0;
    }
}

/** The buyer side confirmed: every buyer inbox clears (named to the confirmer), and the seller side is told. */
export async function noticeCompleted(c: NoticeContract, actor: NoticeActor): Promise<void> {
    await resolveOwed(c.buyer_org_id, c.id, [CONFIRM_TYPE], byIn(c.buyer_org_id, actor, 'confirmed'));
    // 11-22: a build's owed row on the board ends with the contract (a claimed one's closed at the claim).
    await (await import('../blueprints.js')).resolveContractBuildsOwed(c.seller_is_org ? c.seller_org_id : null, c.id);
    await tellSide(c, 'seller', 'marketplace_completed', MARKETPLACE_NOTICE_WORDS.completed, actor.userId);
}

// ── The other fyi of a contract's life (v15's pushes, 1m) ───────────────────

/** Either side cancelled: the offer and the confirmation stop being owed in their orgs; the other side is told. */
export async function noticeCancelled(c: NoticeContract, actor: NoticeActor, actorSide: ContractSide): Promise<void> {
    await resolveOwed(c.listing_org_id, c.id, [OFFER_TYPE], byIn(c.listing_org_id, actor, 'cancelled'));
    await resolveOwed(c.buyer_org_id, c.id, [CONFIRM_TYPE], byIn(c.buyer_org_id, actor, 'cancelled'));
    await (await import('../blueprints.js')).resolveContractBuildsOwed(c.seller_is_org ? c.seller_org_id : null, c.id);
    await tellSide(c, otherSide(actorSide), 'marketplace_cancelled', MARKETPLACE_NOTICE_WORDS.cancelled, actor.userId);
}

/** A side rated the contract: the rated side is told (never the stars, never the words). */
export async function noticeRated(c: NoticeContract, actor: NoticeActor, actorSide: ContractSide): Promise<void> {
    await tellSide(c, otherSide(actorSide), 'marketplace_rated', MARKETPLACE_NOTICE_WORDS.rated, actor.userId);
}

/**
 * A message on the contract (fyi, trade, bell): the other side, one row per message. The rows exist one by one and the bell
 * folds them when it is read (lib/notificationSpine.ts groupHappened: same source and category within the hour), so a
 * message after the last one was read is still unread. For the thread's writer.
 */
export async function tellMessage(c: NoticeContract, author: NoticeActor, authorSide: ContractSide): Promise<number> {
    try {
        const audience = await sideAudience(c, otherSide(authorSide));
        if (!audience || audience.ids.length === 0) return 0;
        const told = await sendMarketplaceNotice(audience.organizationId, audience.ids, {
            type: 'marketplace_message', words: MARKETPLACE_NOTICE_WORDS.message, sourceId: c.id,
            metadata: { contractId: c.id }, excludeUserIds: [author.userId],
        });
        return told.length;
    } catch (err) {
        log.warn('marketplace: the message notice failed', { contractId: c.id, err });
        return 0;
    }
}

/**
 * A listing expires within a day (fyi, trade, bell; subject the listing): the member owner while a live member
 * (isLiveMember: never one with an active ban, a temporary one included), or the org's holders. The clock's; a read that
 * fails throws (the clock logs it).
 */
export async function tellListingExpiring(l: { id: string; organization_id: string; by_org: boolean; seller_id: number | null }): Promise<number> {
    const to = l.by_org
        ? await sellAsOrgHolders(l.organization_id)
        : (isId(l.seller_id) && await isLiveMember(l.organization_id, l.seller_id) ? [l.seller_id] : []);
    const told = await sendMarketplaceNotice(l.organization_id, to, {
        type: 'marketplace_expiring', words: MARKETPLACE_NOTICE_WORDS.expiring, sourceId: l.id, metadata: { listingId: l.id },
    });
    return told.length;
}

// ── The treasury desk ───────────────────────────────────────────────────────

/**
 * A sale's receivable was written on the seller org's books: the org's finance:approve holders less the actor. Called by
 * money.ts once the line is written.
 */
export async function tellPaymentDue(sellerOrgId: string, contractId: string, stageId: number, actorUserId: number): Promise<number> {
    const told = await sendMarketplaceNotice(sellerOrgId, await treasuryDesk(sellerOrgId), {
        type: 'marketplace_payment_due', words: MARKETPLACE_NOTICE_WORDS.payment_due, sourceId: contractId,
        metadata: { contractId, stageId }, excludeUserIds: [actorUserId],
    });
    return told.length;
}

/**
 * A cancel left a pending withdrawal on this org's books for the desk to reject (the stage waits on the desk): the org's
 * finance:approve holders less `excludeUserId` (the actor; null on the clock's retry), once per contract. "Told" is the
 * contract's own stamp (037 `desk_told_at`), never the bell's row (an fyi its reader may delete, or the retention prune
 * may): the tell claims the stamp first, a conditional update on the contract of a side in this org, and only the claim's
 * winner sends, so two tells (a cancel beside a tick, two replicas) give one notice set, with no name shared by every org.
 * A tell that reached nobody (an empty desk, a desk or a send that failed) hands its own stamp back, so the clock's next
 * retry tells again. Never throws; returns how many were told.
 */
export async function tellPaymentToReject(organizationId: string, contractId: string, excludeUserId: number | null): Promise<number> {
    if (!organizationId) return 0;
    try {
        const org = requireUuid(organizationId, 'organizationId');
        const stamp = new Date().toISOString();
        const { data: won, error } = await supabase.from('marketplace_contracts')
            .update({ desk_told_at: stamp })
            .eq('id', contractId)
            .or(`seller_org_id.eq.${org},buyer_org_id.eq.${org}`)
            .is('desk_told_at', null)
            .select('id');
        if (error) throw error;
        if (((won ?? []) as unknown[]).length === 0) return 0;
        const told = (await sendMarketplaceNotice(org, await treasuryDesk(org), {
            type: 'marketplace_payment_to_reject', words: MARKETPLACE_NOTICE_WORDS.payment_to_reject, sourceId: contractId,
            metadata: { contractId }, excludeUserIds: [excludeUserId],
        })).length;
        if (told === 0) {
            const { error: backErr } = await supabase.from('marketplace_contracts')
                .update({ desk_told_at: null })
                .eq('id', contractId)
                .eq('desk_told_at', stamp);
            if (backErr) log.warn('marketplace: a desk tell that reached nobody could not hand its stamp back', { organizationId: org, contractId, code: backErr.code });
            else log.info('marketplace: the desk tell reached nobody; the next retry tells again', { organizationId: org, contractId });
        }
        return told;
    } catch (err) {
        log.warn('marketplace: the desk was not told of a payment to reject', { organizationId, contractId, err });
        return 0;
    }
}

// ── Withdrawn offers ────────────────────────────────────────────────────────

/**
 * Withdraw one open offer in fixed words (`OFFER_WITHDRAWN_WORDS`): proposed to cancelled, claim-first (an accept or a
 * cancel that got there first wins and nothing happens); its owed rows close in the listing's org (`system:withdrawn`);
 * the proposer side is told, unless its org is one of `quietOrgIds` (an org whose Marketplace just went off), never the
 * actor. Nothing was held while proposed, so nothing is released. No act is recorded: no member acted for a side.
 * Returns whether this call withdrew it.
 */
export async function withdrawOffer(c: NoticeContract, why: WithdrawWhy, opts: { actorUserId?: number | null; quietOrgIds?: readonly string[] } = {}): Promise<boolean> {
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('marketplace_contracts')
        .update({ status: 'cancelled', cancelled_at: now, cancel_reason: OFFER_WITHDRAWN_WORDS[why], updated_at: now })
        .eq('id', c.id)
        .eq('status', 'proposed')
        .select('id');
    if (error) {
        log.warn('marketplace: an offer was not withdrawn', { contractId: c.id, why, code: error.code });
        return false;
    }
    if (!data || (data as unknown[]).length === 0) return false;
    await resolveOwed(c.listing_org_id, c.id, [OFFER_TYPE], system('withdrawn'));
    const side = proposerSide(c);
    const sideOrg = side ? orgOf(c, side) : null;
    if (side && sideOrg && !(opts.quietOrgIds ?? []).includes(sideOrg)) {
        await tellSide(c, side, 'marketplace_cancelled', MARKETPLACE_NOTICE_WORDS.withdrawn, opts.actorUserId);
    }
    return true;
}

/**
 * Marketplace or org selling turned off (or read off: Finances off) for an org: its open offers both ways are withdrawn
 * ("The org stopped trading here.") and their owed rows close wherever they live. Marketplace off: every proposed
 * contract with the org on either side; org selling off: those where the org itself is a side. Live contracts are never
 * touched. Re-run safely on any later save. Returns the counts.
 */
export async function withdrawOffersOnSwitchOff(organizationId: string, what: 'marketplace' | 'org_selling', actorUserId?: number | null): Promise<{ withdrawn: number; failed: number }> {
    const org = requireUuid(organizationId, 'organizationId');
    const filter = what === 'marketplace'
        ? `seller_org_id.eq.${org},buyer_org_id.eq.${org}`
        : `and(seller_is_org.eq.true,seller_org_id.eq.${org}),and(buyer_is_org.eq.true,buyer_org_id.eq.${org})`;
    const quietOrgIds = what === 'marketplace' ? [org] : [];
    let withdrawn = 0;
    let failed = 0;
    // Each pass reads the first page again: a withdrawn offer leaves the filter, one that failed stays (and stops the walk).
    for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await supabase.from('marketplace_contracts')
            .select(NOTICE_CONTRACT_COLS)
            .eq('status', 'proposed')
            .or(filter)
            .order('id', { ascending: true })
            .limit(CONTRACT_PAGE);
        if (error) {
            log.error('marketplace switch-off: the open offers could not be read', { organizationId: org, what, code: error.code });
            return { withdrawn, failed: failed + 1 };
        }
        const rows = (data ?? []) as unknown as NoticeContract[];
        if (rows.length === 0) return { withdrawn, failed };
        let moved = 0;
        for (const row of rows) {
            if (await withdrawOffer(row, 'switched_off', { actorUserId, quietOrgIds })) moved++;
            else failed++;
        }
        withdrawn += moved;
        if (moved === 0) break;
    }
    if (failed > 0) log.error('marketplace switch-off: open offers left standing', { organizationId: org, what, failed });
    return { withdrawn, failed };
}

// ── A member gone, an org deleted (called by gone.ts and the org sweep) ──────

/** Proposed and delivered contracts matching `filter` (a PostgREST or()), keyset by id, each handed to `visit`. */
async function walkOpenContracts(label: string, organizationId: string, filter: string, visit: (c: NoticeContract) => Promise<void>): Promise<void> {
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = supabase.from('marketplace_contracts')
            .select(NOTICE_CONTRACT_COLS)
            .in('status', ['proposed', 'delivered'])
            .or(filter);
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(CONTRACT_PAGE);
        if (error) {
            log.warn(`marketplace: ${label}: the open contracts could not be read; their rows stay open`, { organizationId, code: error.code });
            return;
        }
        const rows = (data ?? []) as unknown as NoticeContract[];
        for (const r of rows) await visit(r);
        if (rows.length < CONTRACT_PAGE) return;
        after = rows[rows.length - 1].id;
    }
    log.warn(`marketplace: ${label}: the open contracts were not all read`, { organizationId });
}

/**
 * A member left (or was banned for good, or moved to the Client role): every owed row about them closes
 * (`system:gone`). An offer where they are a member side (its owner, or its proposer) stops being owed in the listing's
 * org; and every row they owe themselves closes, scope self (a confirmation as the buyer member, an offer as the member
 * owner, their copy of one owed to an org's holders, the other holders keeping theirs). Withdrawing their offers and
 * closing their listings is gone.ts's.
 */
export async function resolveOwedOnMemberGone(organizationId: string, userId: number): Promise<number> {
    const org = requireUuid(organizationId, 'organizationId');
    if (!isId(userId)) return 0;
    let closed = 0;
    await walkOpenContracts('member gone', org, `and(seller_id.eq.${userId},seller_org_id.eq.${org}),and(buyer_id.eq.${userId},buyer_org_id.eq.${org})`, async (c) => {
        if (c.status === 'proposed') closed += await resolveOwed(c.listing_org_id, c.id, [OFFER_TYPE], system('gone'));
    });
    const { data, error } = await supabase.from('notifications')
        .select('source_id')
        .eq('organization_id', org)
        .eq('user_id', userId)
        .eq('source', MARKETPLACE_SOURCE)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .in('type', [OFFER_TYPE, CONFIRM_TYPE, REPORT_TYPE])
        .order('id', { ascending: true })
        .limit(OWED_READ_MAX);
    if (error) {
        log.warn("marketplace: a departed member's own owed rows could not be read; they stay open", { organizationId: org, userId, code: error.code });
        return closed;
    }
    for (const sourceId of new Set(((data ?? []) as Array<{ source_id: string | null }>).map((r) => r.source_id).filter((s): s is string => typeof s === 'string'))) {
        try {
            closed += await resolveNotifications({ organizationId: org, source: MARKETPLACE_SOURCE, sourceId, resolvedBy: system('gone'), scope: 'self', userId, types: [OFFER_TYPE, CONFIRM_TYPE, REPORT_TYPE] });
        } catch (err) {
            log.warn("marketplace: a departed member's owed row was not closed", { organizationId: org, userId, err });
        }
    }
    return closed;
}

/**
 * An org is being deleted (the org sweep, before the delete): every owed row in ANOTHER org naming it closes
 * (`system:org_deleted`): an offer its side made on another org's listing, and a confirmation another org owed on a
 * contract it sold. Its own rows go with it. Withdrawing its offers is the sweep's (withdrawOffer).
 */
export async function resolveOwedOnOrgDeleted(deletedOrgId: string): Promise<number> {
    const org = requireUuid(deletedOrgId, 'deletedOrgId');
    let closed = 0;
    await walkOpenContracts('org deleted', org, `seller_org_id.eq.${org},buyer_org_id.eq.${org}`, async (c) => {
        if (c.status === 'proposed' && c.listing_org_id && c.listing_org_id !== org) {
            closed += await resolveOwed(c.listing_org_id, c.id, [OFFER_TYPE], system('org_deleted'));
        }
        if (c.status === 'delivered' && c.buyer_org_id && c.buyer_org_id !== org) {
            closed += await resolveOwed(c.buyer_org_id, c.id, [CONFIRM_TYPE], system('org_deleted'));
        }
    });
    return closed;
}

// ── marketplace_report: owed by the org's desk ────────

/** A report's subject on the spine: its id, marked so it can never read as a contract's or a listing's uuid. */
export const reportSubject = (reportId: number): string => `report:${reportId}`;
const REPORT_PAGE = 200;
const LISTING_ID_PAGE = 100;

/** `organizationId`'s marketplace:admin holders (the desk's gate): the Client role out by id, banned members out. */
export async function moderationDesk(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('moderationDesk: organizationId is required');
    try {
        return (await usersHoldingPermission(organizationId, 'marketplace:admin', { excludeBanned: true, cap: MARKETPLACE_NOTIFY_CAP })).ids;
    } catch (err) {
        log.warn('marketplace: the report desk could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/**
 * A report reached the org's own desk (action, work, bell; subject the report): the listing org's marketplace:admin
 * holders less the reporter, in that org. A report the platform takes is owed to nobody here. Never throws; returns how
 * many owe it.
 */
export async function oweReport(r: { reportId: number; listingOrgId: string; reporterId: number }): Promise<number> {
    try {
        const told = await sendMarketplaceNotice(r.listingOrgId, await moderationDesk(r.listingOrgId), {
            type: REPORT_TYPE, words: MARKETPLACE_NOTICE_WORDS.report, sourceId: reportSubject(r.reportId),
            metadata: { reportId: r.reportId }, excludeUserIds: [r.reporterId],
        });
        if (told.length === 0) log.warn('marketplace: nobody on the desk to decide a report; owed to nobody', { organizationId: r.listingOrgId, reportId: r.reportId });
        return told.length;
    } catch (err) {
        log.warn('marketplace: the report notice failed', { organizationId: r.listingOrgId, reportId: r.reportId, err });
        return 0;
    }
}

/** A report left the org's desk (decided, or sent to the platform): every desk inbox clears in the listing's org. */
export async function resolveReportOwed(listingOrgId: string, reportId: number, by: NoticeActor | null, reason: 'decided' | 'escalated' | 'gone'): Promise<number> {
    return resolveOwed(listingOrgId, reportSubject(reportId), [REPORT_TYPE], byIn(listingOrgId, by, reason));
}

/**
 * A report was decided: its reporter, in the reporter's own org, never the decider. The words are read on their reports
 * (my_reports), never here. A reporter gone (the key set null) is told nothing. Never throws.
 */
export async function tellReportDecided(r: { reportId: number; reporterOrgId: string | null; reporterId: number | null; actorUserId: number | null }): Promise<number> {
    if (!r.reporterOrgId || !isId(r.reporterId)) return 0;
    const told = await sendMarketplaceNotice(r.reporterOrgId, [r.reporterId], {
        type: 'marketplace_report_decided', words: MARKETPLACE_NOTICE_WORDS.report_decided, sourceId: reportSubject(r.reportId),
        metadata: { reportId: r.reportId }, excludeUserIds: [r.actorUserId],
    });
    return told.length;
}

/**
 * Listings closed as gone (gone.ts): the reports on the org's desk naming them stop being owed (`system:gone`); each report
 * stays on the desk to decide. Best-effort: never throws. Returns how many rows closed.
 */
export async function resolveReportsOnListingsGone(organizationId: string, listingIds: readonly string[]): Promise<number> {
    if (!organizationId) throw new Error('resolveReportsOnListingsGone: organizationId is required');
    let closed = 0;
    for (let i = 0; i < listingIds.length; i += LISTING_ID_PAGE) {
        const ids = listingIds.slice(i, i + LISTING_ID_PAGE);
        let after = 0;
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, error } = await supabase.from('marketplace_reports')
                .select('id')
                .eq('listing_org_id', organizationId)
                .eq('queue', 'org')
                .in('status', ['open', 'reviewing'])
                .in('listing_id', ids)
                .gt('id', after)
                .order('id', { ascending: true })
                .limit(REPORT_PAGE);
            if (error) {
                log.warn('marketplace: the reports on gone listings could not be read; their rows stay open', { organizationId, code: error.code });
                return closed;
            }
            const rows = (data ?? []) as Array<{ id: number }>;
            for (const r of rows) closed += await resolveReportOwed(organizationId, r.id, null, 'gone');
            if (rows.length < REPORT_PAGE) break;
            after = rows[rows.length - 1].id;
        }
    }
    return closed;
}
