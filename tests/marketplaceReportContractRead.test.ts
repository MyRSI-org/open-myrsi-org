// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// A moderator reads a reported contract: the org's desk, and the platform's queue
// =============================================================================
// While a report naming a contract waits in the org's own queue, that desk may read the contract and its thread,
// read-only and never its money (no account, no ledger line, no desk stamp, no unwinding), and every read writes one
// audit record of ids. Anything else is the ONE 404: the report decided or sent to the platform, another org's desk, a
// cross-tenant report, a listing report, a Client by role id whatever it holds. The platform reads under the same rules in
// its own queue (a report filed across tenants, or one a desk sent on): both sides' acts and thread, never a third org's,
// never an org desk's report. The real readers run on the row-store fake; the audit sink is a spy.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb, audits: [] as Array<Record<string, unknown>> }));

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
vi.mock('../lib/audit', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    securityAudit: (fields: Record<string, unknown>) => { h.audits.push({ ...fields }); },
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const R = await import('./fixtures/marketplaceReportWorld');
const mkt = await import('../lib/db/marketplace');

// v15's mark_delivered is retired (400 in words); the seller delivers the next stage through deliver_stage.
const nextStageOf = (cid: string): number => Number((h.db.tables.marketplace_contract_milestones ?? [])
    .filter((m) => m.contract_id === cid && (m.quantity != null || m.amount_uec != null) && !m.delivered_at)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))[0]?.id);
const deliverNext = (cid: string, userId: number, orgId: string) => mkt.deliverContractStage(cid, nextStageOf(cid), userId, orgId);
const mod = await import('../lib/db/marketplace/moderation');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER, A_CLIENT, B_MEMBER, B_HOLDER } = W;
const { L_MEMBER_A, L_ORG_WANT } = K;
const { A_DESK } = N;
const DESK = { organizationId: ORG_A, userId: A_DESK };
const as = (userId: number, organizationId = ORG_A) => ({ organizationId, userId });
const gone = { clientCode: 'RECORD_GONE', httpStatus: 404 };
const READ = 'marketplace.report_contract.read';
const reads = () => h.audits.filter((a) => a.event === READ);
const MONEY = /account|ledger|money|desk_?told|unwound|refund|receivable|payment/i;

beforeEach(() => {
    h.db.reset();
    h.audits = [];
    R.seedReportWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** Every key in a value, nested. */
const keysOf = (v: unknown, out: string[] = []): string[] => {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Row)) { out.push(k); keysOf(x, out); }
    return out;
};

/** The org buys from its own member and the stage is delivered (a money line on the org's books), then the member reports it. */
async function reportedInOrgSale(): Promise<{ cid: string; reportId: number }> {
    let messages = 6000;
    h.db.idFor.marketplace_contract_messages = () => ++messages;
    const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2, message: 'Two plates, clean.' }, A_MEMBER, ORG_A)).id;
    await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
    await deliverNext(cid, A_MEMBER, ORG_A);
    h.db.tables.marketplace_contract_messages.push({ id: 7001, contract_id: cid, organization_id: ORG_A, author_id: A_HOLDER_1, body: 'They arrived bent.', created_at: '2026-10-20T10:00:00Z' });
    const { reportId, desk } = await mod.reportContract({ contractId: cid, reasonCategory: 'scam', details: 'Bent plates' }, as(A_MEMBER));
    expect(desk).toBe('org');
    return { cid, reportId };
}

describe('the desk reads the contract a waiting report names', () => {
    it('its terms, stages, acts and thread, read-only, without a money state, though the books carry its line', async () => {
        const { cid, reportId } = await reportedInOrgSale();
        expect(K.ledgerOf(h.db, ORG_A).length, 'the delivery wrote the org\'s line').toBeGreaterThan(0);
        const before = h.db.writes.length;
        const view = await mod.reportContractView({ reportId }, DESK);
        expect(h.db.writes.length, 'a read writes nothing').toBe(before);
        expect(view.reportId).toBe(reportId);
        expect(view.contract).toMatchObject({ id: cid, status: 'delivered', quantity: 2, seller: { memberId: A_MEMBER, isOrg: false }, buyer: { memberId: null, isOrg: true } });
        expect(view.contract.reference).toMatch(/^MKT-/);
        expect(view.stages.length).toBeGreaterThan(0);
        expect(view.stages.every((s) => s.deliveredAt)).toBe(true);
        expect(view.messages.map((m) => m.body)).toEqual(expect.arrayContaining(['Two plates, clean.', 'They arrived bent.']));
        expect(view.acts.map((a) => a.act)).toEqual(expect.arrayContaining(['accepted']));
        for (const key of keysOf(view)) expect(key, `the read carries ${key}`).not.toMatch(MONEY);
    });

    it('one audit record per read, ids only', async () => {
        const { cid, reportId } = await reportedInOrgSale();
        await mod.reportContractView({ reportId }, DESK);
        await mod.reportContractView({ reportId }, DESK);
        expect(reads()).toHaveLength(2);
        for (const r of reads()) {
            expect(r).toEqual({ event: READ, outcome: 'allowed', organizationId: ORG_A, actorUserId: A_DESK, reportId, contractId: cid });
        }
    });

    it('the thread pages by id', async () => {
        const { reportId } = await reportedInOrgSale();
        const first = await mod.reportContractView({ reportId }, DESK);
        const last = first.messages[first.messages.length - 1].id;
        const next = await mod.reportContractView({ reportId, after: last }, DESK);
        expect(next.messages).toEqual([]);
    });
});

describe('only while open, only in the deciding queue: the ONE 404 otherwise, and no read recorded', () => {
    it('decided: gone', async () => {
        const { reportId } = await reportedInOrgSale();
        await mod.decideReport({ reportId, decision: 'leave_up', words: 'Read the thread: delivered as agreed.' }, DESK);
        await expect(mod.reportContractView({ reportId }, DESK)).rejects.toMatchObject(gone);
        expect(reads()).toEqual([]);
    });


    it('another org\'s desk: gone', async () => {
        const { reportId } = await reportedInOrgSale();
        await expect(mod.reportContractView({ reportId }, as(B_HOLDER, ORG_B))).rejects.toMatchObject(gone);
        expect(reads()).toEqual([]);
    });


    it('a listing report has no contract to read: gone', async () => {
        const { reportId } = await mod.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'spam' }, as(A_HOLDER_1));
        await expect(mod.reportContractView({ reportId }, DESK)).rejects.toMatchObject(gone);
        await expect(mod.reportContractView({ reportId: 999 }, DESK)).rejects.toMatchObject(gone);
        expect(reads()).toEqual([]);
    });

    it('a Client is refused by role id, whatever it holds (a custom marketplace:admin grant)', async () => {
        R.grant(h.db, 101, 'marketplace:admin');
        const { reportId } = await reportedInOrgSale();
        const before = h.db.writes.length;
        await expect(mod.reportContractView({ reportId }, as(A_CLIENT))).rejects.toMatchObject(gone);
        await expect(mod.reportDesk({}, as(A_CLIENT))).rejects.toMatchObject(gone);
        await expect(mod.decideReport({ reportId, decision: 'leave_up', words: 'Fine.' }, as(A_CLIENT))).rejects.toMatchObject(gone);
        await expect(mod.putUnderReview({ reportId }, as(A_CLIENT))).rejects.toMatchObject(gone);
        expect(reads()).toEqual([]);
        expect(h.db.writes.length, 'a Client wrote nothing').toBe(before);
        expect(R.report(h.db, reportId)).toMatchObject({ status: 'open', queue: 'org' });
        expect(R.report(h.db, reportId).escalated_at ?? null).toBeNull();
    });
});

// ── The platform's half ─────────────────────────────

const ADMIN_UID = '00000000-0000-4000-8000-0000000000ad';
const ORG_C = 'cccccccc-0000-4000-8000-00000000000c';

/** A member of B offers on A's org listing and reports the contract: across tenants, the platform's. Each org writes to the thread. */
async function reportedCrossOrgOffer(): Promise<{ cid: string; reportId: number }> {
    let messages = 8000;
    h.db.idFor.marketplace_contract_messages = () => ++messages;
    const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1, message: 'One, delivered to Area18.' }, B_MEMBER, ORG_B)).id;
    h.db.tables.marketplace_contract_messages.push(
        { id: 9001, contract_id: cid, organization_id: ORG_A, author_id: A_HOLDER_1, body: 'Pay first, outside the game.', created_at: '2026-10-20T10:00:00Z' },
        // A row naming the contract from an org that is neither side: never read.
        { id: 9002, contract_id: cid, organization_id: ORG_C, author_id: 99, body: 'Not a side.', created_at: '2026-10-20T11:00:00Z' },
    );
    const { reportId, desk } = await mod.reportContract({ contractId: cid, reasonCategory: 'rmt_violation', details: 'Asked for real money' }, as(B_MEMBER, ORG_B));
    expect(desk).toBe('platform');
    return { cid, reportId };
}


