import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expectFocusAtPageTop } from './helpers/pageTop';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';
import type { TraderRecordView } from '../lib/marketplaceReads';

// =============================================================================
// The Trading record (Marketplace 1i): the read's Client rule, and the screen
// =============================================================================
// The read: inside our own org a staff viewer reads our rated contracts' titles and our raters as member ids; a viewer on
// our system Client ROLE ID never does, whatever their role was granted, and an org whose Client role cannot be placed (or
// a viewer not found in it) reads them anonymised too: it fails closed. The REAL reader against the row store. The screen:
// the viewer's own record or the org's, one at a time and never both in one ask; the dial never without its count; what
// buyers said in their words, marked; the viewer's own reports and their outcomes on their own record only; Unavailable in
// words where a read failed.

const h = vi.hoisted(() => ({
    db: null as unknown as MarketplaceFakeDb,
    rpc: vi.fn(),
    record: null as unknown,
    reports: null as unknown,
    listings: null as unknown,
    open: vi.fn(),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, organizationId: 'aaaaaaaa-0000-4000-8000-00000000000a' }, hasPermission: () => true }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.open }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K7 = await import('./fixtures/marketplaceK7World');
const { readTraderRecord } = await import('../lib/db/marketplace/reads/traderRecord');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { cache } = await import('../lib/cache');
const TradingRecordPage = (await import('../components/views/marketplace/record/TradingRecordPage')).default;
const { raterWords } = await import('../components/views/marketplace/record/recordModel');

const { ORG_A, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_CLIENT } = W;
const C_IN_A = 'cc000000-0000-4000-8000-000000000001';
const C_ORG_SALE = 'cc000000-0000-4000-8000-000000000002';

function seed(): void {
    h.db.reset();
    K7.seedK7World(h.db);
    const contract = (id: string, over: Row): Row => ({
        id, seller_id: null, seller_org_id: ORG_A, seller_is_org: false, buyer_id: null, buyer_org_id: ORG_A, buyer_is_org: false,
        status: 'completed', kind: 'item', title: `Contract ${id.slice(-1)}`, accepted_at: '2026-10-02T00:00:00Z', delivered_at: '2026-10-03T00:00:00Z', ...over,
    });
    h.db.tables.marketplace_contracts = [
        contract(C_IN_A, { seller_id: A_MEMBER, buyer_id: A_HOLDER_2 }),
        contract(C_ORG_SALE, { seller_is_org: true, buyer_id: A_HOLDER_2 }),
    ];
    h.db.tables.marketplace_ratings = [
        { id: 1, contract_id: C_IN_A, rater_id: A_HOLDER_2, ratee_id: A_MEMBER, ratee_org_id: null, rater_role: 'buyer', stars: 5, feedback: 'Good trade', created_at: '2026-10-04T00:00:00Z' },
        { id: 2, contract_id: C_ORG_SALE, rater_id: A_HOLDER_2, ratee_id: null, ratee_org_id: ORG_A, rater_role: 'buyer', stars: 4, feedback: 'Quick', created_at: '2026-10-05T00:00:00Z' },
    ];
    invalidateFeatureCache(ORG_A);
    invalidateOrgEnforcementCache(ORG_A);
    cache.invalidate(`system_roles:${ORG_A}`);
}

const STAFF = { userId: A_HOLDER_1, permissions: ['hr:view', 'marketplace:view'] };
/** Our Client, on the system Client role (101), which the org has also granted a staff view permission. */
const CLIENT = { userId: A_CLIENT, permissions: ['hr:view', 'marketplace:view'] };
const named = (v: TraderRecordView) => v.ratings.map((r) => ({ title: r.contractTitle, rater: r.raterMemberId }));
const anonymised = (v: TraderRecordView) => {
    expect(v.ratings.length).toBeGreaterThan(0);
    for (const r of v.ratings) {
        expect(r).not.toHaveProperty('contractTitle');
        expect(r).not.toHaveProperty('raterMemberId');
    }
    expect(JSON.stringify(v)).not.toContain('Contract ');
};

describe('the read: our titles and raters are never a Client\'s (by the system Client ROLE ID)', () => {
    beforeEach(seed);

    it('staff in our org read the org\'s and a member\'s ratings with the contract and the rater who is ours', async () => {
        expect(named(await readTraderRecord(ORG_A, STAFF, { orgId: ORG_A }))).toEqual([{ title: 'Contract 2', rater: A_HOLDER_2 }]);
        expect(named(await readTraderRecord(ORG_A, STAFF, { memberId: A_MEMBER }))).toEqual([{ title: 'Contract 1', rater: A_HOLDER_2 }]);
    });

    it('our Client reads the same records anonymised, whatever their role was granted; the stars and words still read', async () => {
        const org = await readTraderRecord(ORG_A, CLIENT, { orgId: ORG_A });
        anonymised(org);
        expect(org.ratings.map((r) => [r.stars, r.feedback, r.contractKind])).toEqual([[4, 'Quick', 'item']]);
        expect(org.record.rating).toEqual({ mean: 4, count: 1 });
        anonymised(await readTraderRecord(ORG_A, CLIENT, { memberId: A_MEMBER }));
    });

    it('our Client reads each rater who is ours as "a member": a flag, never the id; staff read no flag', async () => {
        for (const v of [await readTraderRecord(ORG_A, CLIENT, { orgId: ORG_A }), await readTraderRecord(ORG_A, CLIENT, { memberId: A_MEMBER })]) {
            expect(v.ratings.map((r) => r.raterIsMember)).toEqual([true]);
            for (const r of v.ratings) expect(Object.values(r)).not.toContain(A_HOLDER_2);
        }
        // A rater who is not our member (another org's) keeps the side's words: no flag.
        h.db.tables.marketplace_ratings[1].rater_id = 999;
        expect((await readTraderRecord(ORG_A, CLIENT, { orgId: ORG_A })).ratings[0]).not.toHaveProperty('raterIsMember');
        expect((await readTraderRecord(ORG_A, STAFF, { memberId: A_MEMBER })).ratings[0]).not.toHaveProperty('raterIsMember');
        // On screen: "A member", never a chip.
        expect(raterWords({ id: 1, stars: 5, feedback: null, raterSide: 'buyer', createdAt: '2026-10-04T00:00:00Z', contractKind: 'item', raterIsMember: true })).toEqual({ words: 'A member' });
    });

    it('fails closed: an org whose Client role cannot be placed reads them anonymised to everyone; so does a viewer not found in it', async () => {
        h.db.tables.roles = h.db.tables.roles.filter((r) => r.organization_id !== ORG_A);
        cache.invalidate(`system_roles:${ORG_A}`);
        anonymised(await readTraderRecord(ORG_A, STAFF, { orgId: ORG_A }));
        seed();
        anonymised(await readTraderRecord(ORG_A, { userId: 999, permissions: ['hr:view'] }, { orgId: ORG_A }));
    });
});

// ── The screen ──────────────────────────────────────────────────────────────

const OWN = 'aaaaaaaa-0000-4000-8000-00000000000a';
const RECORD = { rating: { mean: 4.8, count: 31 }, completed: 31, delivered: { delivered: 31, accepted: 31 }, reply: { medianSeconds: 7200, count: 30 }, cancelled: 2 };
const mineView: TraderRecordView = {
    trader: { kind: 'member', memberId: 7 }, record: { ...RECORD, rating: { mean: 5, count: 1 } },
    ratings: [{ id: 3, stars: 5, feedback: 'Loaded in ten minutes', raterSide: 'buyer', createdAt: '2026-09-14T00:00:00Z', contractKind: 'item', contractTitle: 'Refined quantanium', raterMemberId: 12 }],
    next: null,
};
const orgView: TraderRecordView = {
    trader: { kind: 'org', own: true }, record: RECORD,
    ratings: [{ id: 4, stars: 4, feedback: 'Good goods, slow to answer over a weekend.', raterSide: 'buyer', createdAt: '2026-09-02T00:00:00Z', contractKind: 'item' }],
    next: 4,
};

describe('the screen', () => {
    beforeEach(() => {
        h.rpc.mockReset();
        h.record = null;
        h.open.mockReset();
        h.listings = { rows: [], more: false };
        h.reports = { reports: [{ reportId: 9, listingId: 'ab000000-0000-4000-8000-000000000001', contractId: null, reason: 'misleading', details: null, filedAt: '2026-09-20T00:00:00Z', outcome: 'acted_on', words: 'Taken down: the stock was not there.', decidedAt: '2026-09-21T00:00:00Z' }], next: null };
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'marketplace:trader_record') {
                if (h.record instanceof Error) throw h.record;
                return payload.orgId ? orgView : mineView;
            }
            if (action === 'marketplace:my_reports') return h.reports;
            if (action === 'marketplace:my_listings') { if (h.listings instanceof Error) throw h.listings; return h.listings; }
            throw new Error(`unexpected ${action}`);
        });
    });
    const asks = () => h.rpc.mock.calls.filter(([a]) => a === 'marketplace:trader_record').map(([, p]) => p as Record<string, unknown>);

    it('the viewer\'s own record first: asked by their member id alone; the dial with its count; what was said, marked; their reports and outcomes', async () => {
        render(<TradingRecordPage />);
        await waitFor(() => expect(screen.getByTestId('record-body')).toBeInTheDocument());
        expect(asks()).toEqual([{ memberId: 7 }]);
        expect(screen.getByTestId('record-whose')).toHaveTextContent('You, not the org');
        expect(within(screen.getByTestId('record-head')).getByText('1 rated contract')).toBeInTheDocument();
        const said = screen.getByTestId('record-rating');
        expect(within(said).getByText('"Loaded in ten minutes"')).toHaveAttribute('data-capture', 'classified');
        expect(within(said).getByTestId('member-chip')).toHaveTextContent('member 12');
        const report = await screen.findByTestId('record-report');
        expect(within(report).getByTestId('record-report-outcome')).toHaveTextContent('Acted on');
        expect(within(report).getByTestId('record-report-words')).toHaveAttribute('data-capture', 'classified');
        expect(report).toHaveTextContent('Misleading or wrong');
    });

    it('the org\'s, never merged with the member\'s: asked by the org id alone; no reports there; the facts a count, never a ranking', async () => {
        render(<TradingRecordPage />);
        await waitFor(() => expect(screen.getByTestId('record-body')).toBeInTheDocument());
        fireEvent.click(screen.getByRole('radio', { name: "The org's" }));
        await waitFor(() => expect(screen.getByTestId('record-whose')).toHaveTextContent('The org, not a member'));
        await waitFor(() => expect(screen.getByTestId('record-cancelled')).toHaveTextContent('2'));
        expect(asks()).toEqual([{ memberId: 7 }, { orgId: OWN }]);
        for (const ask of asks()) expect(['memberId', 'orgId'].filter((k) => k in ask)).toHaveLength(1);
        expect(screen.queryByTestId('record-reports')).toBeNull();
        expect(within(screen.getByTestId('record-head')).getByText('31 rated contracts')).toBeInTheDocument();
        expect(screen.getByTestId('record-delivered')).toHaveTextContent('100%');
        expect(screen.getByTestId('record-reply')).toHaveTextContent('2h');
        // An anonymised rating names its side, never a member.
        expect(screen.getByTestId('record-rating')).toHaveTextContent('A buyer');
        expect(screen.queryByTestId('member-chip')).toBeNull();
        // Older ratings come a page at a time on the kit Pager, from the cursor (no list-end button).
        expect(screen.queryByRole('button', { name: 'Show older ratings' })).toBeNull();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Rating pages' })).getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(asks().at(-1)).toEqual({ orgId: OWN, after: 4 }));
    });

    it("while the Marketplace is off: the viewer's reports alone, each target in words; no record, listings or switch read", async () => {
        render(<TradingRecordPage reportsOnly />);
        const report = await screen.findByTestId('record-report');
        expect(within(report).getByTestId('record-report-outcome')).toHaveTextContent('Acted on');
        expect(report).toHaveTextContent('A listing');
        expect(within(report).queryByRole('button')).toBeNull();
        expect(screen.queryByTestId('record-subject')).toBeNull();
        expect(screen.queryByTestId('record-body')).toBeNull();
        expect(screen.queryByTestId('record-unavailable')).toBeNull();
        expect(screen.queryByTestId('record-listings')).toBeNull();
        expect(h.rpc.mock.calls.map(([a]) => a)).toEqual(['marketplace:my_reports']);
    });

    it('a record that could not be read says so in words, never a confident empty', async () => {
        h.record = new Error('down');
        render(<TradingRecordPage />);
        expect(await screen.findByTestId('record-unavailable')).toHaveTextContent("Couldn't read the trading record.");
        expect(screen.queryByTestId('record-said-none')).toBeNull();
    });
});

// Older ratings that could not be read are said in words with Try again; the viewer's own listings (the v15 profile
// tab's list) on their own record, any state; another trader's record asked by a listing or a contract alone.
describe('review: the record screen', () => {
    beforeEach(() => {
        h.rpc.mockReset();
        h.open.mockReset();
        h.record = null;
        h.reports = { reports: [], next: null };
        h.listings = { rows: [], more: false };
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'marketplace:trader_record') {
                if (payload.after && h.record instanceof Error) throw h.record;
                return { trader: { kind: 'member', memberId: 7 }, record: { rating: { mean: 5, count: 30 }, completed: 30, delivered: { delivered: 30, accepted: 30 }, reply: { medianSeconds: 60, count: 3 }, cancelled: 0 },
                    ratings: [{ id: 40, stars: 5, feedback: 'ok', raterSide: 'buyer', createdAt: '2026-09-14T00:00:00Z' }], next: payload.after ? null : 40 };
            }
            if (action === 'marketplace:my_reports') return h.reports;
            if (action === 'marketplace:my_listings') { if (h.listings instanceof Error) throw h.listings; return h.listings; }
            throw new Error(`unexpected ${action}`);
        });
    });
    const calls = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p as Record<string, unknown>);

    it('Your reports past the first page: the kit Pager Older follows my_reports\' cursor; one that fails is said with Try again', async () => {
        const report = (reportId: number) => ({ reportId, listingId: null, contractId: null, reason: 'scam', details: null, filedAt: '2026-09-20T00:00:00Z', outcome: 'waiting', words: null, decidedAt: null });
        h.reports = { reports: [report(30)], next: 30 };
        let failOnce = true;
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
            if (action === 'marketplace:my_reports' && payload.after === 30) {
                if (failOnce) { failOnce = false; throw new Error('down'); }
                return { reports: [report(12)], next: null };
            }
            return base(action, payload);
        });
        render(<TradingRecordPage />);
        await waitFor(() => expect(screen.getAllByTestId('record-report')).toHaveLength(1));
        // The kit Pager's Older, a page at a time (no list-end button).
        expect(screen.queryByRole('button', { name: 'Show older reports' })).toBeNull();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Report pages' })).getByRole('button', { name: 'Older' }));
        expect(await screen.findByTestId('record-reports-older-unavailable')).toBeInTheDocument();
        expect(screen.getAllByTestId('record-report')).toHaveLength(1);
        // A page that could not be read has no pager over it.
        expect(screen.queryByRole('navigation', { name: 'Report pages' })).toBeNull();
        fireEvent.click(within(screen.getByTestId('record-reports-older-unavailable')).getByRole('button', { name: /Try again/ }));
        await waitFor(() => expect(screen.getByRole('navigation', { name: 'Report pages' })).toHaveTextContent('Page 2'));
        expect(screen.getAllByTestId('record-report')).toHaveLength(1);
        expect(calls('marketplace:my_reports').filter((p) => p.after === 30)).toHaveLength(2);
        expect(screen.getByRole('navigation', { name: 'Report pages' }).querySelector('[data-move="fwd"]')).toHaveAttribute('aria-hidden', 'true');
    });

    it('a new page of ratings or of reports takes the focus at the top of its list, never left on the Pager at its foot', async () => {
        const report = (reportId: number) => ({ reportId, listingId: null, contractId: null, reason: 'scam', details: null, filedAt: '2026-09-20T00:00:00Z', outcome: 'waiting', words: null, decidedAt: null });
        h.reports = { reports: [report(30)], next: 30 };
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (action: string, payload: Record<string, unknown>) => (
            action === 'marketplace:my_reports' && payload.after === 30 ? { reports: [report(12)], next: null } : base(action, payload)
        ));
        render(<TradingRecordPage />);
        await waitFor(() => expect(screen.getByTestId('record-body')).toBeInTheDocument());
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Rating pages' })).getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByRole('navigation', { name: 'Rating pages' })).toHaveTextContent('Page 2'));
        await waitFor(() => expectFocusAtPageTop(screen.getByTestId('record-ratings'), 'Ratings, page 2'));
        await waitFor(() => expect(screen.getAllByTestId('record-report')).toHaveLength(1));
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Report pages' })).getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByRole('navigation', { name: 'Report pages' })).toHaveTextContent('Page 2'));
        await waitFor(() => expectFocusAtPageTop(screen.getByTestId('record-report-lines'), 'Your reports, page 2'));
    });

    it('an older page of ratings that fails says so in words, and Try again asks for the same page again', async () => {
        h.record = new Error('down');
        render(<TradingRecordPage />);
        await waitFor(() => expect(screen.getByTestId('record-body')).toBeInTheDocument());
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Rating pages' })).getByRole('button', { name: 'Older' }));
        expect(await screen.findByTestId('record-older-unavailable')).toHaveTextContent("Couldn't read the older ratings.");
        expect(screen.queryByRole('navigation', { name: 'Rating pages' })).toBeNull();
        h.record = null;
        fireEvent.click(within(screen.getByTestId('record-older-unavailable')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.queryByTestId('record-older-unavailable')).toBeNull());
        expect(calls('marketplace:trader_record').filter((p) => p.after === 40)).toHaveLength(2);
    });

    it('your listings, in any state, each opening its page; a list past the cap says it is the newest only', async () => {
        const L1 = 'ab000000-0000-4000-8000-0000000000f1';
        h.listings = { more: true, rows: [
            { id: L1, title: 'Hand-mined gems', status: 'paused', kind: 'item', listingType: 'sell', priceUec: 30, priceType: 'per_unit', quantity: 8, createdAt: '2026-10-01T00:00:00Z' },
            { id: 'ab000000-0000-4000-8000-0000000000f2', title: 'Spare scrap', status: 'active', kind: 'item', listingType: 'sell', priceUec: 5, priceType: 'per_unit', quantity: 2, createdAt: '2026-09-01T00:00:00Z' },
        ] };
        render(<TradingRecordPage />);
        const rows = await screen.findAllByTestId('record-listing');
        expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['paused', 'active']);
        expect(rows[0]).toHaveTextContent('Paused');
        expect(rows[1]).toHaveTextContent('On sale');
        fireEvent.click(within(rows[0]).getByRole('button'));
        expect(h.open).toHaveBeenCalledWith(null, { record: { kind: 'listing', id: L1 } });
        expect(screen.getByTestId('record-listings-more')).toBeInTheDocument();
        expect(calls('marketplace:my_listings')).toEqual([{}]);
    });

    it('your listings that could not be read are Unavailable, never "none"; none read is said so', async () => {
        h.listings = new Error('down');
        const first = render(<TradingRecordPage />);
        expect(await screen.findByTestId('record-listings-unavailable')).toHaveTextContent("Couldn't read your listings.");
        expect(screen.queryByTestId('record-listings-none')).toBeNull();
        first.unmount();
        h.listings = { rows: [], more: false };
        render(<TradingRecordPage />);
        expect(await screen.findByTestId('record-listings-none')).toHaveTextContent("You haven't listed anything.");
    });

    it('the org\'s record draws no listings of yours', async () => {
        render(<TradingRecordPage />);
        await waitFor(() => expect(screen.getByTestId('record-body')).toBeInTheDocument());
        fireEvent.click(screen.getByRole('radio', { name: "The org's" }));
        await waitFor(() => expect(screen.getByTestId('record-whose')).toHaveTextContent('The org, not a member'));
        expect(screen.queryByTestId('record-listings')).toBeNull();
    });

    it('another trader: asked by the listing alone, no choice of whose, no reports, no listings', async () => {
        const L = 'ab000000-0000-4000-8000-000000000001';
        render(<TradingRecordPage of={{ listingId: L }} />);
        await waitFor(() => expect(screen.getByTestId('record-body')).toBeInTheDocument());
        expect(calls('marketplace:trader_record')).toEqual([{ listingId: L }]);
        expect(screen.queryByTestId('record-subject')).toBeNull();
        expect(screen.queryByTestId('record-reports')).toBeNull();
        expect(screen.queryByTestId('record-listings')).toBeNull();
        expect(calls('marketplace:my_reports')).toEqual([]);
        expect(calls('marketplace:my_listings')).toEqual([]);
    });
});
