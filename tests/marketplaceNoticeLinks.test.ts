// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Every Marketplace notice opens its record
// =============================================================================
// Now each opens the thing it is about: a contract's notice its contract (on My contracts), a listing's its listing (on
// Listings), the desk's owed report the Reports desk, a decided report the reporter's own reports (their Trading record),
// the treasury's two the treasury desk. Every type is driven through the real writers once, and each row's link is read
// back through the client's own address parser to a page or a record the Marketplace shell mounts, and written back to
// the same bytes.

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
const notices = await import('../lib/db/marketplace/notices');
const moderation = await import('../lib/db/marketplace/moderation');
const { updateOrgFeatures, invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { parseAddress, formatAddress } = await import('../lib/addressable');
const { FINANCE_DESK_LINK } = await import('../lib/ledger');
const { MARKETPLACE_PAGES_MOUNTED } = await import('../lib/moduleNav');
const { MARKETPLACE_PAGES_BUILT, MARKETPLACE_RECORDS_BUILT } = await import('../components/views/marketplace/shell/marketplaceShellModel');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER, B_MEMBER, B_HOLDER } = W;
const { L_ORG_SVC, L_ORG_WANT, L_MEMBER_A } = K;
type NoticeType = keyof typeof notices.MARKETPLACE_NOTICES;
const TYPES = Object.keys(notices.MARKETPLACE_NOTICES) as NoticeType[];
const UUID = 'c0ffee00-0000-4000-8000-0000000000c1';

const stages = (cid: string) => K.stagesOf(h.db, cid);
const ours = () => N.noticeRows(h.db).filter((n) => n.source === 'marketplace');
const contractRow = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)! as unknown as Parameters<typeof notices.tellMessage>[0];

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

/** Every type, once, through the writers (the clock's and the thread's senders through their exports). */
async function everyNotice(): Promise<void> {
    const sale = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_MEMBER, ORG_B)).id;
    await mkt.acceptMarketplaceContract(sale, A_HOLDER_1, ORG_A);
    for (const s of stages(sale)) await mkt.deliverContractStage(sale, s.id, A_HOLDER_1, ORG_A);
    await mkt.confirmContractReceived(sale, B_MEMBER, ORG_B);
    await mkt.rateMarketplaceContract(sale, 5, 'Fast and tidy', B_MEMBER, ORG_B);
    await notices.tellMessage(contractRow(sale), { userId: B_MEMBER, organizationId: ORG_B }, 'buyer');
    const svc = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_SVC }, B_MEMBER, ORG_B)).id;
    await mkt.acceptMarketplaceContract(svc, A_HOLDER_1, ORG_A);
    await mkt.cancelMarketplaceContract(svc, B_MEMBER, ORG_B, 'Changed our plans');
    const own = (await mkt.proposeMarketplaceContract({ listingId: L_ORG_WANT, quantity: 2 }, A_MEMBER, ORG_A)).id;
    await mkt.acceptMarketplaceContract(own, A_HOLDER_1, ORG_A);
    await mkt.deliverContractStage(own, stages(own)[0].id, A_MEMBER, ORG_A);
    await mkt.cancelMarketplaceContract(own, A_HOLDER_1, ORG_A, 'Changed our plans');
    await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1, asOrg: true }, B_HOLDER, ORG_B);
    await updateOrgFeatures({ marketplace: { org_selling: false } }, ORG_B, W.B_MEMBER);
    const l = h.db.tables.marketplace_listings.find((x) => x.id === L_MEMBER_A)!;
    await notices.tellListingExpiring({ id: String(l.id), organization_id: String(l.organization_id), by_org: false, seller_id: Number(l.seller_id) });
    (await import('./fixtures/marketplaceReportWorld')).installReportTable(h.db);
    const { reportId } = await moderation.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'scam', details: 'Fake plating' }, { organizationId: ORG_A, userId: A_HOLDER_1 });
    await moderation.decideReport({ reportId, decision: 'leave_up', words: 'Looked at it: it is real' }, { organizationId: ORG_A, userId: N.A_DESK });
}

/**
 * Where a link lands: the treasury desk, a Marketplace record whose own page has landed, or a Marketplace page that is
 * built and offered. Anything else (the bare view, an unparsed record, a page with no body) fails here.
 */
function landing(link: string): { desk: true } | { record: { kind: string; id: string } } | { page: string } {
    expect(isNotificationLink(link), link).toBe(true);
    if (link === FINANCE_DESK_LINK) return { desk: true };
    const a = parseAddress(link);
    expect(a.view, link).toBe('marketplace');
    expect(formatAddress('/', a), link).toBe(`/${link}`);
    if (a.marketplaceRecord) {
        expect(MARKETPLACE_RECORDS_BUILT.has(a.marketplaceRecord.kind), link).toBe(true);
        return { record: a.marketplaceRecord };
    }
    expect(a.marketplacePage, `${link} names neither a record nor a page`).toBeDefined();
    expect(MARKETPLACE_PAGES_BUILT.has(a.marketplacePage!), link).toBe(true);
    expect(MARKETPLACE_PAGES_MOUNTED.has(a.marketplacePage!), link).toBe(true);
    return { page: a.marketplacePage! };
}

describe('each type opens the one place it is about', () => {
    it.each(TYPES)('%s: never the bare view; a record by its own id, or a page the shell mounts', (type) => {
        const subject = type === 'marketplace_report' || type === 'marketplace_report_decided' ? 'report:7' : UUID;
        const link = notices.marketplaceNoticeLink(type, subject);
        expect(link).not.toBe('marketplace');
        const opens = notices.MARKETPLACE_NOTICES[type].opens;
        const at = landing(link);
        if (opens === 'contract') expect(at).toEqual({ record: { kind: 'contract', id: UUID } });
        else if (opens === 'listing') expect(at).toEqual({ record: { kind: 'listing', id: UUID } });
        else if (opens === 'reports') expect(at).toEqual({ page: 'reports' });
        else if (opens === 'my_reports') expect(at).toEqual({ page: 'record' });
        else expect(at).toEqual({ desk: true });
    });
});

describe('the rows the writers leave', () => {
    it('every type is written, and each row opens its own subject: the contract, the listing, the desk or the reports', async () => {
        await everyNotice();
        const rows = ours();
        expect([...new Set(rows.map((n) => n.type))].sort()).toEqual([...TYPES].sort());
        for (const n of rows) {
            const type = n.type as NoticeType;
            const link = String(n.link);
            expect(link, `${type}`).toBe(notices.marketplaceNoticeLink(type, String(n.source_id)));
            const at = landing(link);
            const opens = notices.MARKETPLACE_NOTICES[type].opens;
            if (opens === 'contract') expect(at, type).toEqual({ record: { kind: 'contract', id: String(n.source_id) } });
            if (opens === 'listing') expect(at, type).toEqual({ record: { kind: 'listing', id: String(n.source_id) } });
            if (opens === 'contract' || opens === 'listing') {
                const table = opens === 'contract' ? h.db.tables.marketplace_contracts : h.db.tables.marketplace_listings;
                expect(table.some((r) => r.id === n.source_id), `${type} opens a record that exists`).toBe(true);
            }
        }
    });
});
