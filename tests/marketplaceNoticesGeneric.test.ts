// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The words of every Marketplace notice are fixed
// =============================================================================
// No title, amount, reason, reference, member or org name ever reaches a bell row or a push: the cancel reason and every
// figure are read on the contract. Every type is driven through the real writers once, and every row and every push they
// leave is read back. Every message is its own row; the bell folds them when it is read.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb, pushes: [] as Array<{ ids: number[]; payload: Record<string, unknown> }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async (ids: number[], payload: Record<string, unknown>) => {
        h.pushes.push({ ids: [...ids], payload });
        return { byUser: new Map(), unreadUserIds: [] };
    }),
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
const notices = await import('../lib/db/marketplace/notices');
const moderation = await import('../lib/db/marketplace/moderation');
const { updateOrgFeatures, invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { groupHappened } = await import('../lib/notificationSpine');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER, B_MEMBER, B_HOLDER } = W;
const { L_ORG_SVC, L_ORG_WANT, L_MEMBER_A } = K;
const REASON = 'The pilot was rude and the cargo smelt of fish';
// A reporter's words and a decider's never reach a notice either.
const REPORTED = 'He sells fake hull plating';
const DECIDED = 'Looked at it: the plating is real';
const FORBIDDEN = ['Refined quantanium', 'Escort run', 'Wanted: hull plating', 'Spare scrap', REASON, REPORTED, DECIDED, 'scam', 'Alpha Freight', 'Bravo Haulage', 'User ', 'MKT-', 'aUEC', '—'];
const ID_KEYS = new Set(['contractId', 'listingId', 'stageId', 'reportId', 'recipients']);

const stages = (cid: string) => K.stagesOf(h.db, cid);
/** The Marketplace's own rows and pushes (the treasury spine's own notices about its lines are its contract's). */
const ours = () => N.noticeRows(h.db).filter((n) => n.source === 'marketplace');
const ourPushes = () => h.pushes.filter((p) => String(p.payload.tag ?? '').startsWith('marketplace_'));
const contractRow = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)! as unknown as Parameters<typeof notices.tellMessage>[0];

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    N.seedNoticeWorld(h.db);
    // Trade pushes nobody on the drawn default; every member here turned it on, so the trade pushes are there to read.
    h.db.tables.notification_preferences = (h.db.tables.users ?? []).map((u) => ({ organization_id: u.organization_id, user_id: u.id, push_trade: true }));
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** Every type, once, through the writers (the clock's and the thread's senders through their exports). */
async function everyNotice(): Promise<void> {
    // An offer, accepted, delivered in two stages (the desk hears of the money expected), confirmed and rated.
    const sale = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_MEMBER, ORG_B)).id;
    await mkt.acceptMarketplaceContract(sale, A_HOLDER_1, ORG_A);
    for (const s of stages(sale)) await mkt.deliverContractStage(sale, s.id, A_HOLDER_1, ORG_A);
    await mkt.confirmContractReceived(sale, B_MEMBER, ORG_B);
    await mkt.rateMarketplaceContract(sale, 5, 'Fast and tidy', B_MEMBER, ORG_B);
    // A message on it, from the buyer.
    await notices.tellMessage(contractRow(sale), { userId: B_MEMBER, organizationId: ORG_B }, 'buyer');
    // A service accepted, then cancelled by the buyer with a reason.
    const svc = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_SVC }, B_MEMBER, ORG_B)).id;
    await mkt.acceptMarketplaceContract(svc, A_HOLDER_1, ORG_A);
    await mkt.cancelMarketplaceContract(svc, B_MEMBER, ORG_B, REASON);
    // The org buys from its own member, then cancels: the desk has a payment to reject.
    const own = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_MEMBER, ORG_A)).id;
    await mkt.acceptMarketplaceContract(own, A_HOLDER_1, ORG_A);
    await deliverNext(own, A_MEMBER, ORG_A);
    await mkt.cancelMarketplaceContract(own, A_HOLDER_1, ORG_A, REASON);
    // An offer made for B, withdrawn when B stops selling as itself.
    await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1, asOrg: true }, B_HOLDER, ORG_B);
    await updateOrgFeatures({ marketplace: { org_selling: false } }, ORG_B, W.B_MEMBER);
    // A listing about to expire (the clock's sender).
    const l = h.db.tables.marketplace_listings.find((x) => x.id === L_MEMBER_A)!;
    await notices.tellListingExpiring({ id: String(l.id), organization_id: String(l.organization_id), by_org: false, seller_id: Number(l.seller_id) });
    // A member reports a listing of their own org (the desk owes it), and the desk decides it (the reporter is told).
    (await import('./fixtures/marketplaceReportWorld')).installReportTable(h.db);
    const { reportId } = await moderation.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'scam', details: REPORTED }, { organizationId: ORG_A, userId: A_HOLDER_1 });
    await moderation.decideReport({ reportId, decision: 'leave_up', words: DECIDED }, { organizationId: ORG_A, userId: N.A_DESK });
}

describe('every notice speaks in fixed words', () => {
    it('every type is written, and every title and body is one of the fixed sentences, with no figure, title, reason or name', async () => {
        await everyNotice();
        const rows = ours();
        expect([...new Set(rows.map((n) => n.type))].sort()).toEqual(Object.keys(notices.MARKETPLACE_NOTICES).sort());
        const fixed = Object.values(notices.MARKETPLACE_NOTICE_WORDS);
        for (const n of rows) {
            const said = `${n.title} ${n.body ?? ''}`;
            expect(fixed, `${n.type} said "${said}"`).toContainEqual({ title: n.title, body: n.body });
            expect(said, `${n.type} carries a figure`).not.toMatch(/\d/);
            for (const word of FORBIDDEN) expect(said, `${n.type} carries "${word}"`).not.toContain(word);
            for (const key of Object.keys((n.metadata ?? {}) as Row)) expect(ID_KEYS.has(key), `${n.type} metadata ${key}`).toBe(true);
            expect(n.source).toBe('marketplace');
        }
    });

    it('every push says exactly what its row says, and carries ids only', async () => {
        await everyNotice();
        expect(ourPushes().length).toBeGreaterThan(0);
        const fixed = Object.values(notices.MARKETPLACE_NOTICE_WORDS);
        for (const p of ourPushes()) {
            expect(fixed).toContainEqual({ title: p.payload.title, body: p.payload.body });
            const data = (p.payload.data ?? {}) as Row;
            for (const key of Object.keys(data)) expect(key === 'url' || ID_KEYS.has(key), `push data ${key}`).toBe(true);
            expect(JSON.stringify(p.payload)).not.toContain(REASON);
        }
    });

    it('the parties\' rows are trade and open the Marketplace; the desk\'s are work and open the desk; bell-only types never push', async () => {
        await everyNotice();
        for (const n of ours()) {
            const spec = notices.MARKETPLACE_NOTICES[n.type as keyof typeof notices.MARKETPLACE_NOTICES];
            expect(n.category).toBe(spec.category);
            expect(n.link).toBe(notices.marketplaceNoticeLink(n.type as keyof typeof notices.MARKETPLACE_NOTICES, String(n.source_id)));
            expect(n.kind).toBe(spec.kind);
        }
        const pushedTitles = new Set(ourPushes().map((p) => p.payload.title));
        for (const w of [notices.MARKETPLACE_NOTICE_WORDS.message, notices.MARKETPLACE_NOTICE_WORDS.payment_due, notices.MARKETPLACE_NOTICE_WORDS.payment_to_reject, notices.MARKETPLACE_NOTICE_WORDS.expiring]) {
            expect(pushedTitles.has(w.title)).toBe(false);
        }
        expect(pushedTitles.has(notices.MARKETPLACE_NOTICE_WORDS.offer.title)).toBe(true);
    });
});

describe('every message is a row; the bell folds them when it is read', () => {
    it('two messages within the hour are two rows, one line in the bell; a message after the first was read is unread', async () => {
        const one = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(one, A_HOLDER_1, ORG_A);
        const author = { userId: A_HOLDER_1, organizationId: ORG_A };
        expect(await notices.tellMessage(contractRow(one), author, 'seller')).toBe(1);
        // The member opens the bell: the first message is read.
        for (const n of N.noticeRows(h.db, { type: 'marketplace_message', contractId: one })) n.read_at = new Date().toISOString();
        expect(await notices.tellMessage(contractRow(one), author, 'seller')).toBe(1);
        const mine = N.noticeRows(h.db, { type: 'marketplace_message', contractId: one }).filter((n) => n.user_id === B_MEMBER);
        expect(mine.length).toBe(2);
        expect(mine.filter((n) => n.read_at == null).length).toBe(1);
        const groups = groupHappened(mine.map((n) => ({
            id: Number(String(n.id).replace(/\D/g, '')), kind: n.kind as 'fyi', category: n.category as 'trade', source: String(n.source),
            sourceId: String(n.source_id), resolvedAt: null, createdAt: String(n.created_at),
        })));
        expect(groups.map((g) => g.count)).toEqual([2]);
        // Never the author.
        expect(N.toldIn(h.db, 'marketplace_message', ORG_A, one)).toEqual([]);
    });
});
