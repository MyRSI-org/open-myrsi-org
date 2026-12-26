// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';
import { capturedPlatformAlerts } from './helpers/platformAlertCapture';

// =============================================================================
// Where a report goes, and escalation one way
// =============================================================================
// A report reaches the org's own desk only when the reporter is in the listing's org (a contract report: when both sides
// are in it too); one that crosses tenants goes to the platform and never reaches an org desk, not in its read and not
// through any desk act (the ONE 404). The desk never names a reporter. A party reports a contract; anyone else gets the
// ONE 404. The desk sends a report to the platform once, in words, and never takes it back. The real writers
// (lib/db/marketplace/moderation.ts, lib/db/marketplace.ts) run on the row-store fake.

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
const R = await import('./fixtures/marketplaceReportWorld');
const mkt = await import('../lib/db/marketplace');
const mod = await import('../lib/db/marketplace/moderation');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER, A_CLIENT, B_MEMBER, B_HOLDER } = W;
const { L_MEMBER_A } = K;
const { A_DESK, A_BANNED } = N;
const DESK = { organizationId: ORG_A, userId: A_DESK };
const as = (userId: number, organizationId = ORG_A) => ({ organizationId, userId });
const gone = { clientCode: 'RECORD_GONE' };

beforeEach(() => {
    h.db.reset();
    R.seedReportWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

const reportOwnListing = async (reporter = A_HOLDER_1) =>
    (await mod.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'scam', details: 'Sold me rocks' }, as(reporter))).reportId;
const reportFromB = async () =>
    (await mod.reportListing({ listingId: L_ORG, reasonCategory: 'misleading', details: 'Not refined' }, as(B_MEMBER, ORG_B))).reportId;

/** Every key and value in a desk read, flattened, so a reporter can be looked for anywhere in it. */
function flat(v: unknown, out: Array<[string, unknown]> = [], key = ''): Array<[string, unknown]> {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Row)) flat(x, out, k);
    else out.push([key, v]);
    return out;
}

describe('a listing report goes by the reporter\'s scope', () => {
    it('our own member reporting our listing: the org\'s desk, owed by its marketplace:admin holders less the reporter', async () => {
        const id = await reportOwnListing();
        expect(R.report(h.db, id)).toMatchObject({ queue: 'org', listing_org_id: ORG_A, reporter_org_id: ORG_A, status: 'open' });
        expect(R.owing(h.db, ORG_A, id)).toEqual([A_DESK]);
        const desk = await mod.reportDesk({}, DESK);
        expect(desk.reports.map((r) => r.reportId)).toEqual([id]);
        expect(desk.reports[0].listing).toMatchObject({ id: L_MEMBER_A, ownerId: A_MEMBER, byOrg: false, waitingReports: 1 });
        // The org's own desk: the platform's Discord alerts hear nothing.
        expect(capturedPlatformAlerts()).toEqual([]);
    });

    it('the desk is owed by marketplace:admin holders only: never the Client role (a custom grant), never a banned holder', async () => {
        R.grant(h.db, 101, 'marketplace:admin');
        R.grant(h.db, 105, 'marketplace:admin');
        const id = await reportOwnListing(A_MEMBER);
        // 105's live traders (11, 12) owe it; 18 is banned, 15 is on the Client role, 16 is gone.
        expect(R.owing(h.db, ORG_A, id)).toEqual([W.A_HOLDER_1, W.A_HOLDER_2, A_DESK]);
        expect(R.owing(h.db, ORG_A, id)).not.toContain(A_BANNED);
        expect(R.owing(h.db, ORG_A, id)).not.toContain(A_CLIENT);
    });




    it('another org\'s desk never reaches ours: B\'s desk reading or acting on our report is the ONE 404', async () => {
        const id = await reportOwnListing();
        const bDesk = as(B_HOLDER, ORG_B);
        expect((await mod.reportDesk({}, bDesk)).reports).toEqual([]);
        await expect(mod.decideReport({ reportId: id, decision: 'leave_up', words: 'Fine.' }, bDesk)).rejects.toMatchObject(gone);
        expect(R.report(h.db, id).status).toBe('open');
    });

    it('the desk never names a reporter: no reporter field, and the reporter\'s id nowhere in the read', async () => {
        const id = await reportOwnListing(A_HOLDER_1);
        const desk = await mod.reportDesk({}, DESK);
        expect(desk.reports[0].reportId).toBe(id);
        expect(desk.reports[0].details).toBe('Sold me rocks');
        for (const [key, value] of flat(desk)) {
            expect(key, 'a reporter field').not.toMatch(/reporter/i);
            expect(value, `${key} names the reporter`).not.toBe(A_HOLDER_1);
            expect(value, `${key} names the reporter's org`).not.toBe(ORG_A);
        }
    });
});

describe('a contract report: a party reports it; the org\'s desk only when both sides are in the org', () => {
    it('a trade between two of our members, reported by one: the org\'s desk', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_1, ORG_A)).id;
        const { reportId, desk } = await mod.reportContract({ contractId: cid, reasonCategory: 'scam' }, as(A_HOLDER_1));
        expect(desk).toBe('org');
        expect(R.report(h.db, reportId)).toMatchObject({ queue: 'org', contract_id: cid, listing_id: null, listing_org_id: ORG_A });
        expect(R.owing(h.db, ORG_A, reportId)).toEqual([A_DESK]);
        const row = (await mod.reportDesk({}, DESK)).reports[0];
        expect(row.contract).toMatchObject({ id: cid, status: 'proposed' });
        expect(row.listing).toBeNull();
    });


    it('anyone not a party, a member of either org included, gets the ONE 404 and nothing is written', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        // A's plain member does not sell for the org; B's holder is not B's side (a member is); a stranger id is nothing.
        await expect(mod.reportContract({ contractId: cid, reasonCategory: 'scam' }, as(A_MEMBER))).rejects.toMatchObject(gone);
        await expect(mod.reportContract({ contractId: cid, reasonCategory: 'scam' }, as(B_HOLDER, ORG_B))).rejects.toMatchObject(gone);
        await expect(mod.reportContract({ contractId: 'cc000000-0000-4000-8000-999999999999', reasonCategory: 'scam' }, as(A_HOLDER_1))).rejects.toMatchObject(gone);
        await expect(mod.reportContract({ contractId: 'not-a-uuid', reasonCategory: 'scam' }, as(A_HOLDER_1))).rejects.toMatchObject(gone);
        expect(h.db.tables.marketplace_reports).toEqual([]);
    });
});

