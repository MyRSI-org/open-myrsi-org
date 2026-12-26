// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Who a Marketplace notice reaches
// =============================================================================
// Every holder audience (marketplace:sell_as_org for the org sides, finance:approve for the treasury desk) leaves out the
// system Client ROLE ID whatever a custom grant gives it, a member with an active ban, a member who has left, and the actor
// of the act; it reaches a holder through their role's grants, never a role's name. An fyi to an org side reaches the
// members who acted on the contract for it; owed work reaches every holder. The real holder walk
// (usersHoldingPermission) and the real notify() run on the row-store fake.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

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

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');

// v15's mark_delivered is retired (400 in words); the seller delivers the next stage through deliver_stage.
const nextStageOf = (cid: string): number => Number((h.db.tables.marketplace_contract_milestones ?? [])
    .filter((m) => m.contract_id === cid && (m.quantity != null || m.amount_uec != null) && !m.delivered_at)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))[0]?.id);
const deliverNext = (cid: string, userId: number, orgId: string) => mkt.deliverContractStage(cid, nextStageOf(cid), userId, orgId);
const { unwindCancelledStage } = await import('../lib/db/marketplace/unwind');
const { runMarketplaceClock } = await import('../lib/db/marketplace/clock');
const notices = await import('../lib/db/marketplace/notices');
const REJECT = 'marketplace_payment_to_reject';
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { deleteNotification } = await import('../lib/db/notifications');
const { effectiveOfficeGrants } = await import('../lib/officeGrants');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_CLIENT, A_GONE, A_NAMED_MEMBER, B_MEMBER, B_HOLDER } = W;
const { L_ORG_WANT } = K;
const { A_BANNED, A_DESK, B_HOLDER_2, APPROVE } = N;
const NEVER = [A_CLIENT, A_GONE, A_BANNED];

const stages = (cid: string) => K.stagesOf(h.db, cid);

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

describe('the org side\'s holders (marketplace:sell_as_org)', () => {
    it('an offer on the org listing: the role\'s holders, a role merely NAMED Member included; never the Client role, banned, gone or the proposer', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        const told = N.toldIn(h.db, 'marketplace_offer', ORG_A, cid);
        expect(told).toEqual([A_HOLDER_1, A_NAMED_MEMBER]);
        for (const id of [...NEVER, A_HOLDER_2]) expect(told).not.toContain(id);
    });

    it('the confirmation owed by the org buying from its own member: its holders, never the Client role, banned, gone, the actor or the seller', async () => {
        // A holder sells to the org as a member: they are the actor and the other side, so never told for the org.
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_HOLDER_2, ORG_A)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await deliverNext(cid, A_HOLDER_2, ORG_A);
        const told = N.toldIn(h.db, 'marketplace_confirm', ORG_A, cid);
        expect(told).toEqual([A_HOLDER_1, A_NAMED_MEMBER]);
        for (const id of [...NEVER, A_HOLDER_2]) expect(told).not.toContain(id);
    });

    it('an fyi to an org side reaches the members who acted for it, not every holder; owed work reaches every holder', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, asOrg: true, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_HOLDER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_accepted', ORG_B, cid)).toEqual([B_HOLDER]);
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_stage_delivered', ORG_B, cid)).toEqual([B_HOLDER]);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_confirm', ORG_B, cid)).toEqual([B_HOLDER, B_HOLDER_2]);
    });

    it('a holder moved to the Client role is told nothing more, even for the side they acted on', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1, asOrg: true }, B_HOLDER, ORG_B)).id;
        h.db.tables.users.find((u) => u.id === B_HOLDER)!.role_id = 201;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_accepted', ORG_B, cid)).toEqual([]);
    });
});

describe('the actor is never told of their own act', () => {
    it('accept, deliver, confirm, cancel and rate each tell only the other side', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await mkt.deliverContractStage(cid, stages(cid)[0].id, A_HOLDER_1, ORG_A);
        await mkt.confirmContractReceived(cid, B_MEMBER, ORG_B);
        // A's side acted through A_HOLDER_1 (accept, deliver): the completion tells them, never the confirming buyer.
        expect(N.toldIn(h.db, 'marketplace_completed', ORG_A, cid)).toEqual([A_HOLDER_1]);
        expect(N.noticeRows(h.db, { org: ORG_B, contractId: cid }).map((n) => n.type).sort()).toEqual(['marketplace_accepted', 'marketplace_confirm']);
        await mkt.rateMarketplaceContract(cid, 5, 'Fast', B_MEMBER, ORG_B);
        expect(N.toldIn(h.db, 'marketplace_rated', ORG_A, cid)).toEqual([A_HOLDER_1]);
        expect(N.toldIn(h.db, 'marketplace_rated', ORG_B, cid)).toEqual([]);
        await mkt.rateMarketplaceContract(cid, 4, null, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_rated', ORG_B, cid)).toEqual([B_MEMBER]);
        expect(N.toldIn(h.db, 'marketplace_rated', ORG_A, cid)).toEqual([A_HOLDER_1]);
    });

    it('a cancel tells the other side only', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, 'No hull space');
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_B, cid)).toEqual([B_MEMBER]);
        expect(N.toldIn(h.db, 'marketplace_cancelled', ORG_A, cid)).toEqual([]);
    });
});

describe('the treasury desk (finance:approve)', () => {
    it('a sale\'s money expected: the seller org\'s desk less the actor; never the Client role or banned', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await mkt.deliverContractStage(cid, stages(cid)[0].id, A_HOLDER_1, ORG_A);
        expect(N.toldIn(h.db, 'marketplace_payment_due', ORG_A, cid)).toEqual([A_HOLDER_2, A_DESK]);
        expect(N.noticeRows(h.db, { type: 'marketplace_payment_due', org: ORG_B })).toEqual([]);
    });

    it('nothing written, nobody told: member to member, or Finances off', async () => {
        const off = (await mkt.proposeMarketplaceContract({ listingId: K.L_MEMBER_A, quantity: 1 }, A_HOLDER_1, ORG_A)).id;
        await mkt.acceptMarketplaceContract(off, A_MEMBER, ORG_A);
        await deliverNext(off, A_MEMBER, ORG_A);
        expect(N.noticeRows(h.db, { type: 'marketplace_payment_due' })).toEqual([]);
    });

    it('a cancel leaves a pending withdrawal for the desk to reject: the desk less the canceller is told, once', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await deliverNext(cid, A_MEMBER, ORG_A);
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, 'The plating was the wrong grade');
        expect(out.stages.map((s) => s.state)).toEqual(['waiting_desk']);
        expect(N.toldIn(h.db, 'marketplace_payment_to_reject', ORG_A, cid)).toEqual([A_HOLDER_2, A_DESK]);
        // The clock's retry meets the same wait: the desk is not told twice.
        await unwindCancelledStage(ORG_A, cid, stages(cid)[0].id, (org) => (org === ORG_A ? A_HOLDER_2 : null));
        expect(N.toldIn(h.db, 'marketplace_payment_to_reject', ORG_A, cid)).toEqual([A_HOLDER_2, A_DESK]);
    });
});

describe('the treasury desk told by the clock (nobody acted)', () => {
    /** B buys for the org from A's org listing in two stages; A delivers both; B receives the first (a pending withdrawal on
     *  B's books); A cancels from delivered: A's books unwind, B's wait for the clock, and nobody in B has been told. */
    async function crossOrgPendingWithdrawal(): Promise<string> {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, asOrg: true, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_HOLDER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        await mkt.receiveContractStage(cid, s1.id, B_HOLDER, ORG_B);
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, 'The second load never arrived');
        expect(out.stages.map((s) => s.state)).toEqual(['waiting_other_org', 'waiting_other_org']);
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([]);
        return cid;
    }

    it('the whole desk is told, the holder the clock acts through included', async () => {
        const cid = await crossOrgPendingWithdrawal();
        await runMarketplaceClock();
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([B_HOLDER, B_HOLDER_2]);
    });

    it('a desk of one, who is also the org\'s trader, is told (once), not never', async () => {
        h.db.tables.users.find((u) => u.id === B_HOLDER_2)!.role_id = 202;
        const cid = await crossOrgPendingWithdrawal();
        for (let tick = 0; tick < 3; tick++) await runMarketplaceClock();
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([B_HOLDER]);
    });

    it('two replicas on one tick (the lease fails open) tell each desk member once', async () => {
        const cid = await crossOrgPendingWithdrawal();
        await Promise.all([runMarketplaceClock(), runMarketplaceClock()]);
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([B_HOLDER, B_HOLDER_2]);
    });

    // ── "told" is the contract's own stamp, claimed first; never the bell's row, never one global name ──

    it('the desk told once per contract: its rows dismissed (or pruned), the stage still waiting, nobody is told again', async () => {
        let nid = 9000;
        h.db.idFor.notifications = () => ++nid;
        const cid = await crossOrgPendingWithdrawal();
        await runMarketplaceClock();
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([B_HOLDER, B_HOLDER_2]);
        // B_HOLDER dismisses theirs through the bell's own delete; the retention prune takes the other.
        const [first, second] = N.noticeRows(h.db, { type: REJECT, org: ORG_B, contractId: cid });
        await deleteNotification(ORG_B, Number(first.user_id), Number(first.id));
        h.db.tables.notifications = h.db.tables.notifications.filter((n) => n.id !== second.id);
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([]);
        for (let tick = 0; tick < 2; tick++) await runMarketplaceClock();
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        expect(N.toldIn(h.db, REJECT, ORG_B, cid), 'told again after the desk dismissed it').toEqual([]);
    });

    it('two tells racing on one contract give one notice set: only the stamp\'s winner tells', async () => {
        const cid = await crossOrgPendingWithdrawal();
        const told = await Promise.all([notices.tellPaymentToReject(ORG_B, cid, null), notices.tellPaymentToReject(ORG_B, cid, null)]);
        expect(told.sort()).toEqual([0, 2]);
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([B_HOLDER, B_HOLDER_2]);
        expect(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!.desk_told_at).toEqual(expect.any(String));
    });

    it('a contract already stamped tells nobody, whatever the bell holds: the stamp is the claim', async () => {
        const cid = await crossOrgPendingWithdrawal();
        h.db.tables.marketplace_contracts.find((c) => c.id === cid)!.desk_told_at = '2026-10-24T00:00:00.000Z';
        await runMarketplaceClock();
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([]);
    });

    it('a cancel\'s tell that reached nobody hands its stamp back; with no sell_as_org ROLE holder left the clock still tells the whole desk, once, and the stage waits', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_MEMBER, ORG_A)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        await deliverNext(cid, A_MEMBER, ORG_A);
        h.db.insertGuards.notifications = (row) => (row.type === REJECT ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const out = await mkt.cancelMarketplaceContract(cid, A_HOLDER_1, ORG_A, 'The plating was the wrong grade');
        delete h.db.insertGuards.notifications;
        expect(out.stages.map((s) => s.state)).toEqual(['waiting_desk']);
        expect(N.toldIn(h.db, REJECT, ORG_A, cid)).toEqual([]);
        expect(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!.desk_told_at ?? null).toBeNull();
        // Every ROLE grant of marketplace:sell_as_org in A goes: nobody for the clock to act through.
        h.db.tables.role_permissions = h.db.tables.role_permissions.filter((g) => (g.permission as { name: string }).name !== 'marketplace:sell_as_org' || !['105', '107', '101'].includes(String(g.role_id)));
        for (let tick = 0; tick < 3; tick++) await runMarketplaceClock();
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        expect(N.toldIn(h.db, REJECT, ORG_A, cid), 'the whole desk, the canceller included (nobody acted)').toEqual([A_HOLDER_1, A_HOLDER_2, A_DESK]);
    });

    /** Every ROLE grant of marketplace:sell_as_org in A goes: nobody for the clock to act through there. */
    const noTraderInA = () => {
        h.db.tables.role_permissions = h.db.tables.role_permissions.filter((g) => (g.permission as { name: string }).name !== 'marketplace:sell_as_org' || !['105', '107', '101'].includes(String(g.role_id)));
    };

    it('a waiting money-in line tells nobody: with nobody to act through, the desk is told only of a pending withdrawal', async () => {
        // A sells from its org listing to a member of B in two stages and delivers both (two receivables on A's books); B's
        // member cancels from delivered, so A's books wait for the clock, and A has nobody left to act through.
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        const [s1, s2] = stages(cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_1, ORG_A);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_1, ORG_A);
        const out = await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, 'The second load never arrived');
        expect(out.stages.map((s) => s.state)).toEqual(['waiting_other_org', 'waiting_other_org']);
        const linesA = h.db.tables.treasury_ledger_entries.filter((e) => e.organization_id === ORG_A);
        expect(linesA.map((e) => [e.status, Number(e.amount) > 0])).toEqual([['receivable', true], ['receivable', true]]);
        noTraderInA();
        for (let tick = 0; tick < 2; tick++) await runMarketplaceClock();
        expect(stages(cid).map((s) => s.unwound_at ?? null)).toEqual([null, null]);
        expect(N.toldIn(h.db, REJECT, ORG_A, cid)).toEqual([]);
        expect(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!.desk_told_at ?? null).toBeNull();
    });

    it("a frozen payer org's desk is never told by the clock: a suspended org is not one the tick may act for", async () => {
        const cid = await crossOrgPendingWithdrawal();
        h.db.tables.organizations.find((o) => o.id === ORG_B)!.suspended_at = '2026-10-24T00:00:00Z';
        invalidateOrgEnforcementCache(ORG_B);
        for (let tick = 0; tick < 2; tick++) await runMarketplaceClock();
        expect(stages(cid)[0].unwound_at ?? null).toBeNull();
        expect(N.toldIn(h.db, REJECT, ORG_B, cid)).toEqual([]);
        expect(h.db.tables.marketplace_contracts.find((c) => c.id === cid)!.desk_told_at ?? null).toBeNull();
    });

    it('the clock\'s stand-in is a ROLE holder: marketplace:sell_as_org is never conferred by an office, released or not', () => {
        expect(effectiveOfficeGrants(['marketplace:sell_as_org', APPROVE], ['marketplace:sell_as_org', APPROVE])).toEqual([APPROVE]);
    });
});
