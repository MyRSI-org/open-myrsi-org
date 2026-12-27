import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Reports (Marketplace 1k, "Reported listings"): the org's desk, driven through the REAL desk writers and readers
// (lib/db/marketplace/moderation.ts) on the row store
// =============================================================================
// A count of the reports waiting on a listing, never a reporter; every decision but Under review needs words the reporter
// reads, and its send renders only once they are written (hidden, never greyed); Under review only while open; Send to the
// platform once, said as one way, after which the report leaves the desk; a contract report opens its contract and its
// conversation read-only, never a money state; a decided report shows its words; a read that fails says so in words.

const h = vi.hoisted(() => ({
    db: null as unknown as MarketplaceFakeDb, rpc: vi.fn(), open: vi.fn(), toast: vi.fn(),
    /** The boot bundle's features as the viewer's browser holds them (the Marketplace on unless a test turns it off). */
    orgMeta: { features: { marketplace: { enabled: true } } as Record<string, { enabled?: boolean }> },
    viewer: { id: 0, permissions: [] as string[] },
}));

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
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.viewer.permissions.includes(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.open }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const R = await import('./fixtures/marketplaceReportWorld');
const mkt = await import('../lib/db/marketplace');
const mod = await import('../lib/db/marketplace/moderation');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const ReportDeskPage = (await import('../components/views/marketplace/desk/ReportDeskPage')).default;

const { ORG_A, ORG_B, A_HOLDER_1, A_HOLDER_2, A_MEMBER } = W;
const { L_MEMBER_A } = K;
const DESK = { organizationId: ORG_A, userId: N.A_DESK };
const as = (userId: number) => ({ organizationId: ORG_A, userId });

beforeEach(() => {
    h.viewer = { id: N.A_DESK, permissions: ['marketplace:admin'] };
    h.orgMeta = { features: { marketplace: { enabled: true } } };
    h.db.reset();
    R.seedReportWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
    h.rpc.mockReset();
    h.toast.mockReset();
    h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
        switch (action) {
            case 'marketplace:report_desk': return mod.reportDesk({ status: p.status, after: p.after }, DESK);
            case 'marketplace:put_under_review': return mod.putUnderReview({ reportId: p.reportId }, DESK);
            case 'marketplace:decide_report': return mod.decideReport({ reportId: p.reportId, decision: p.decision, words: p.words, categoryId: p.categoryId }, DESK);
            case 'marketplace:report_contract_view': return mod.reportContractView({ reportId: p.reportId, after: p.after }, DESK);
            case 'marketplace:get_categories': return [{ id: R.CATEGORY_LIVE, name: 'Ores', parentId: 1, active: true }];
            default: throw new Error(`unexpected ${action}`);
        }
    });
});

/** Two of our own members report the same member listing: two reports on the desk, each naming the listing's count. */
async function twoReports(): Promise<[number, number]> {
    const a = await mod.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'scam', details: 'Sold me rocks' }, as(A_HOLDER_1));
    const b = await mod.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'misleading', details: 'Not what it says' }, as(A_HOLDER_2));
    return [a.reportId, b.reportId];
}
const rowOf = (id: number) => screen.getAllByTestId('report-row').find((r) => r.getAttribute('data-report-id') === String(id))!;
const desk = async () => {
    render(<ReportDeskPage />);
    await waitFor(() => expect(screen.queryAllByTestId('report-row').length).toBeGreaterThan(0));
};
const listingRow = (): Row => h.db.tables.marketplace_listings.find((l) => l.id === L_MEMBER_A) as Row;

describe('the desk: a count of reports on the listing, never who reported it', () => {
    it("on the viewer's own listing Leave up and Fix it are someone else's (lib/ownRecord.ts); an admin has them", async () => {
        const [a] = await twoReports();
        listingRow().seller_id = N.A_DESK;
        const offered = async () => {
            const { unmount } = render(<ReportDeskPage />);
            await waitFor(() => expect(screen.queryAllByTestId('report-row').length).toBeGreaterThan(0));
            const words = within(rowOf(a)).getAllByRole('button').map((b) => b.textContent);
            unmount();
            return ['Keep listing', 'Remove listing', 'Change category', 'Under review'].filter((w) => words.includes(w));
        };
        expect(await offered()).toEqual(['Remove listing', 'Under review']);
        h.viewer.permissions.push('admin:config:roles');
        expect(await offered()).toEqual(['Keep listing', 'Remove listing', 'Change category', 'Under review']);
    });

    it("each report's listing, its owner, how many wait on it, the reason and the reporter's words (marked); no reporter anywhere", async () => {
        const [a] = await twoReports();
        await desk();
        expect(screen.getByTestId('report-desk')).toHaveTextContent('Reported listings');
        expect(screen.getByRole('heading', { name: 'Reported listings' }).className).toMatch(/\btext-accent\b/);
        expect(screen.getAllByTestId('report-row')).toHaveLength(2);
        const row = rowOf(a);
        expect(within(row).getByTestId('report-listing')).toHaveTextContent('Spare scrap');
        expect(within(row).getByTestId('member-chip')).toHaveTextContent(`member ${A_MEMBER}`);
        expect(within(row).getByTestId('report-count')).toHaveTextContent('2 reports');
        expect(within(row).getByTestId('report-reason')).toHaveTextContent('Scam or fraud');
        expect(within(row).getByTestId('report-details')).toHaveAttribute('data-capture', 'classified');
        expect(within(row).getByTestId('report-details')).toHaveTextContent('Sold me rocks');
        const page = screen.getByTestId('marketplace-report-desk');
        expect(page).not.toHaveTextContent(`member ${A_HOLDER_1}`);
        expect(page).not.toHaveTextContent(`member ${A_HOLDER_2}`);
        // The acts its writers accept on a waiting listing report, and nothing else.
        expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining(['Keep listing', 'Remove listing', 'Change category', 'Under review']));
    });

    it('a desk that could not be read says so in words, never a confident empty', async () => {
        h.rpc.mockRejectedValueOnce(new Error('boom'));
        render(<ReportDeskPage />);
        expect(await screen.findByTestId('report-desk-unavailable')).toHaveTextContent("Couldn't load reports");
        expect(screen.queryByTestId('report-desk-empty')).toBeNull();
    });
});

describe('every decision needs words the reporter reads', () => {
    it('Take down: no send until words are written (blank is not words); then decided in those words and the listing taken down', async () => {
        const [a] = await twoReports();
        await desk();
        await act(async () => { fireEvent.click(within(rowOf(a)).getByTestId('report-act-take_down')); });
        const panel = within(rowOf(a)).getByTestId('report-decide');
        expect(panel).toHaveTextContent("Closes the listing. Its owner can't reopen it.");
        expect(within(panel).queryByTestId('report-send')).toBeNull();
        fireEvent.change(within(panel).getByTestId('report-words'), { target: { value: '   ' } });
        expect(within(panel).queryByTestId('report-send')).toBeNull();
        fireEvent.change(within(panel).getByTestId('report-words'), { target: { value: 'A scam: no such ship exists.' } });
        await act(async () => { fireEvent.click(within(panel).getByTestId('report-send')); });
        await waitFor(() => expect(R.report(h.db, a)).toMatchObject({ status: 'actioned', decision_words: 'A scam: no such ship exists.' }));
        expect(listingRow().moderation_closed_at).toBeTruthy();
        await waitFor(() => expect(screen.getAllByTestId('report-row').map((r) => Number(r.getAttribute('data-report-id')))).not.toContain(a));
    });

    it('Under review is offered only while open: it hides the listing, and is not offered again', async () => {
        const [a] = await twoReports();
        await desk();
        await act(async () => { fireEvent.click(within(rowOf(a)).getByTestId('report-act-review')); });
        expect(within(rowOf(a)).queryByTestId('report-words')).toBeNull();
        await act(async () => { fireEvent.click(within(rowOf(a)).getByTestId('report-send')); });
        await waitFor(() => expect(rowOf(a)).toHaveAttribute('data-report-status', 'reviewing'));
        expect(listingRow().review_hidden_at).toBeTruthy();
        expect(within(rowOf(a)).getByTestId('report-under-review')).toBeInTheDocument();
        expect(within(rowOf(a)).queryByTestId('report-act-review')).toBeNull();
    });

    it('a decided report shows its words, marked, and offers nothing', async () => {
        const [a] = await twoReports();
        await mod.decideReport({ reportId: a, decision: 'leave_up', words: 'A legitimate listing at an unusual price.' }, DESK);
        render(<ReportDeskPage />);
        await waitFor(() => expect(screen.queryAllByTestId('report-row').length).toBe(1));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Decided/ })); });
        await waitFor(() => expect(screen.getByTestId('marketplace-report-desk')).toHaveAttribute('data-desk-filter', 'decided'));
        await waitFor(() => expect(screen.getByTestId('report-decision-words')).toBeInTheDocument());
        expect(screen.getByTestId('report-decision-words')).toHaveTextContent('A legitimate listing at an unusual price.');
        expect(screen.getByTestId('report-decision-words')).toHaveAttribute('data-capture', 'classified');
        expect(screen.queryByTestId('report-acts')).toBeNull();
    });
});

describe('A decided row and the Marketplace off', () => {
    it('a decided report with nothing left waiting on its listing draws no count (never "0 reports")', async () => {
        const [a, b] = await twoReports();
        await mod.decideReport({ reportId: a, decision: 'leave_up', words: 'A legitimate listing at an unusual price.' }, DESK);
        await mod.decideReport({ reportId: b, decision: 'leave_up', words: 'Same listing, same answer.' }, DESK);
        render(<ReportDeskPage />);
        await waitFor(() => expect(screen.getByTestId('marketplace-report-desk')).toBeInTheDocument());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Decided/ })); });
        await waitFor(() => expect(screen.getAllByTestId('report-row')).toHaveLength(2));
        expect(screen.queryAllByTestId('report-count')).toEqual([]);
        expect(screen.getByTestId('marketplace-report-desk')).not.toHaveTextContent('0 reports');
    });

    it('while the Marketplace is off a listing title is words, not a link that leads home', async () => {
        h.open.mockReset();
        h.orgMeta = { features: { marketplace: { enabled: false } } };
        const [a] = await twoReports();
        await desk();
        const title = within(rowOf(a)).getByTestId('report-listing');
        expect(title).toHaveTextContent('Spare scrap');
        expect(title.tagName).not.toBe('BUTTON');
        fireEvent.click(title);
        expect(h.open).not.toHaveBeenCalled();
    });
});


describe('a contract report opens its contract and conversation read-only', () => {
    it('View contract: the terms, both sides, the conversation marked; no money state; its closes, never Take down', async () => {
        const made = await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, message: 'Is it still there?' }, A_HOLDER_1, ORG_A);
        const filed = await mod.reportContract({ contractId: made.id, reasonCategory: 'scam', details: 'Never answered' }, as(A_HOLDER_1));
        await desk();
        const row = rowOf(filed.reportId);
        expect(within(row).getByTestId('report-contract')).toBeInTheDocument();
        const acts = within(row).getAllByRole('button').map((b) => b.textContent);
        expect(acts).toEqual(expect.arrayContaining(['Close without action', 'Close as actioned']));
        expect(acts).not.toContain('Remove listing');
        await act(async () => { fireEvent.click(within(row).getByTestId('report-read-contract')); });
        const view = await screen.findByTestId('reported-contract');
        expect(screen.getByRole('dialog')).toHaveTextContent('Read-only');
        expect(view).toHaveTextContent('Seller');
        expect(view).toHaveTextContent(`member ${A_MEMBER}`);
        expect(view).toHaveTextContent(`member ${A_HOLDER_1}`);
        const message = within(view).getAllByTestId('reported-message')[0];
        expect(message).toHaveTextContent('Is it still there?');
        expect(message.querySelector('[data-capture="classified"]')).not.toBeNull();
        expect(view).not.toHaveTextContent(/Payment|treasury|Retry|account/i);
        expect(within(view).queryAllByRole('textbox')).toHaveLength(0);
    });
});

describe('Fix it: the categories said honestly, and none while the Marketplace is off', () => {
    it('a categories read that fails says Unavailable with Try again in the Category field, never a list of one', async () => {
        const [a] = await twoReports();
        const fallback = h.rpc.getMockImplementation()!;
        let down = true;
        h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
            if (action === 'marketplace:get_categories' && down) throw new Error('Marketplace is switched off.');
            return fallback(action, p);
        });
        await desk();
        await act(async () => { fireEvent.click(within(rowOf(a)).getByTestId('report-act-fix')); });
        const panel = within(rowOf(a)).getByTestId('report-decide');
        expect(await within(panel).findByTestId('report-category-unavailable')).toHaveTextContent("Couldn't load the categories");
        expect(within(panel).queryByTestId('report-category')).toBeNull();
        down = false;
        await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Try again' })); });
        const select = await within(panel).findByTestId('report-category');
        await waitFor(() => expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['No change', 'Ores']));
        expect(h.rpc.mock.calls.filter(([x]) => x === 'marketplace:get_categories')).toHaveLength(2);
    });

    it('while the Marketplace is off a fix draws no Category field, never asks for the categories, and still decides', async () => {
        h.orgMeta = { features: { marketplace: { enabled: false } } };
        const [a] = await twoReports();
        await desk();
        await act(async () => { fireEvent.click(within(rowOf(a)).getByTestId('report-act-fix')); });
        const panel = within(rowOf(a)).getByTestId('report-decide');
        expect(within(panel).queryByTestId('report-category')).toBeNull();
        expect(within(panel).queryByTestId('report-category-unavailable')).toBeNull();
        expect(within(panel).getByTestId('report-act-says')).toHaveTextContent(/^The listing is shown again\.$/);
        fireEvent.change(within(panel).getByTestId('report-words'), { target: { value: 'Moved to the right shelf.' } });
        await act(async () => { fireEvent.click(within(panel).getByTestId('report-send')); });
        await waitFor(() => expect(R.report(h.db, a)).toMatchObject({ decision_words: 'Moved to the right shelf.' }));
        expect(h.rpc.mock.calls.some(([x]) => x === 'marketplace:get_categories')).toBe(false);
        expect(h.rpc).toHaveBeenCalledWith('marketplace:decide_report', expect.objectContaining({ reportId: a, decision: 'fix' }));
    });
});

describe('1k: the columns, the decisions in the row, Take down and the reason toned', () => {
    it('heads Listing, Reason, Waiting and Decision; the decisions as buttons, Take down in the risk tone; the rest as links', async () => {
        const [a, b] = await twoReports();
        await desk();
        expect(Array.from(screen.getByTestId('report-desk-heads').children).map((c) => c.textContent)).toEqual(['Listing', 'Reason', 'Age', 'Decision']);
        const acts = within(rowOf(a)).getByTestId('report-acts');
        // The acts are a cell of the row's grid (1k's Decision column), not a line under it.
        expect(acts.parentElement).toBe(within(rowOf(a)).getByTestId('report-reason').parentElement!.parentElement);
        const variant = (act: string) => within(acts).getByTestId(`report-act-${act}`).getAttribute('data-variant');
        expect(['leave_up', 'take_down', 'fix', 'review'].map(variant)).toEqual(['ghost', 'danger', 'ghost', 'link']);
        expect(within(acts).getByTestId('report-act-take_down').className).toMatch(/\btext-risk\b/);
        expect(within(rowOf(a)).getByTestId('report-reason')).toHaveAttribute('data-tone', 'risk');
        expect(within(rowOf(a)).getByTestId('report-reason').className).toMatch(/\btext-risk\b/);
        expect(within(rowOf(b)).getByTestId('report-reason')).toHaveAttribute('data-tone', 'mute');
    });
});
