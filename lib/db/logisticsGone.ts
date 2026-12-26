/**
 * A member gone, from Logistics.
 *
 * logisticsMemberGone, from every site fleetMemberGone is called from. Each site runs it after the member has left, best-effort
 * (logged; the leaving stands).
 *   1. Their open unit asks close: nobody is left to answer for them, and each owed row resolves (system:member_gone).
 *   2. Their live supply offers close, each owed row resolving the same way. An ask they filed stands: it is the org's.
 *   3. Their claimed crafting requests go back to the open board, owed again to the crafters.
 * Kit they hold stays on their record, and what a store issued them is untouched: a Q-Record outlives its member.
 */
import { closeUnitAsksOfMember } from './qmUnitAsks.js';
import { closeSupplyOffersOfMember } from './logisticsSupply.js';
import { releaseClaimsOf } from './blueprints.js';

export interface LogisticsGoneResult { unitAsksClosed: number; supplyOffersClosed: number }

export async function logisticsMemberGone(organizationId: string, memberId: number): Promise<LogisticsGoneResult> {
    if (!organizationId) throw new Error('logisticsMemberGone: organizationId is required');
    // Each runs whatever the other did, so one failed close never leaves the other's owed rows behind; the first failure is then the site's to log.
    const [asks, offers, claims] = await Promise.allSettled([
        closeUnitAsksOfMember(organizationId, memberId), closeSupplyOffersOfMember(organizationId, memberId), releaseClaimsOf(organizationId, memberId),
    ]);
    if (asks.status === 'rejected') throw asks.reason;
    if (offers.status === 'rejected') throw offers.reason;
    if (claims.status === 'rejected') throw claims.reason;
    return { unitAsksClosed: asks.value.closed.length, supplyOffersClosed: offers.value.offers.length };
}
