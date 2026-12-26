import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';
import type { ShelfCounts, ShelfRow } from '../lib/marketplaceReads';

// =============================================================================
// Search titles, descriptions, commodities; Category with its subtree; Accepts barter only while the org takes part-trade; Sorted
// newest or ending soon. Driven from both ends: the bar's keys reach the action's parser and the reader as 045's keys, on the SQL's
// stand-in (tests/fixtures/marketplaceShelfSql.ts), and the screen asks for what its controls say.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as MarketplaceFakeDb,
    rpc: vi.fn(),
    openMarketplace: vi.fn(),
    features: {} as Record<string, unknown>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.openMarketplace }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: 4 }, hasPermission: () => true }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K7 = await import('./fixtures/marketplaceK7World');
const { readShelf } = await import('../lib/db/marketplace/reads/shelf');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { marketplaceActions } = await import('../api/actions/marketplace');
const { default: ListingsPage } = await import('../components/views/marketplace/listings/ListingsPage');
const { shelfCategoryOptions, landShelfPage, NO_SHELF_FILTER, shelfPayload } = await import('../components/views/marketplace/listings/shelfModel');

const { ORG_A, ORG_B, L_ORG } = W;
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

const listing = (id: string, over: Row): Row => ({
    ...(h.db.tables.marketplace_listings.find((l) => l.id === L_ORG) as Row), id, title: `Listing ${id.slice(-2)}`, status: 'active', visibility: 'internal', tags: [], category_id: null, expires_at: null, ...over,
});

const shelfAction = (p: Record<string, unknown>) => (marketplaceActions as unknown as Record<string, (x: Record<string, unknown>) => Promise<{ rows: ShelfRow[]; next: unknown; meta: { oldestIncludedAt: string | null } }>>)['marketplace:shelf']({ organizationId: ORG_A, ...p });
const lastPageFilters = () => [...h.db.rpcCalls].reverse().find((c) => c.name === 'marketplace_shelf_page')?.args;
const countCalls = () => h.db.rpcCalls.filter((c) => c.name === 'marketplace_shelf_counts').map((c) => c.args.p_filters as Row);

describe('the keys reach the read', () => {
    const ids = { soon: UUID(11), later: UUID(12), undated: UUID(13), barter: UUID(14) };
    beforeEach(() => {
        h.db.reset();
        K7.seedK7World(h.db);
        h.db.tables.alliance_terms = [];
        for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
        h.db.tables.marketplace_categories = [{ id: 10, parent_id: null }, { id: 12, parent_id: 10 }, { id: 20, parent_id: null }];
        h.db.tables.marketplace_listings = [
            listing(ids.soon, { expires_at: iso(DAY), category_id: 12, created_at: '2026-10-01T00:00:00.000Z', tags: ['salvage'] }),
            listing(ids.later, { expires_at: iso(5 * DAY), category_id: 20, created_at: '2026-10-03T00:00:00.000Z' }),
            listing(ids.undated, { expires_at: null, category_id: 10, created_at: '2026-10-04T00:00:00.000Z' }),
            listing(ids.barter, { expires_at: iso(3 * DAY), created_at: '2026-10-02T00:00:00.000Z' }),
        ];
        h.db.tables.marketplace_listing_considerations = [{ id: 1, listing_id: ids.barter, component_type: 'item', label: 'Medpens', quantity: 4, notes: null, sort_order: 0 }];
        h.db.rpcCalls.length = 0;
    });

    it('Accepts barter asks 045\'s key, on the page and on the counts, and leaves only the listings that name goods', async () => {
        const page = await shelfAction({ barter: true });
        expect(page.rows.map((r) => r.id)).toEqual([ids.barter]);
        expect((lastPageFilters()?.p_filters as Row).barter).toBe(true);
        for (const f of countCalls()) expect(f.barter).toBe(true);
    });

    it('Category reads its whole subtree', async () => {
        expect((await shelfAction({ categoryId: 10 })).rows.map((r) => r.id).sort()).toEqual([ids.soon, ids.undated].sort());
        expect((await shelfAction({ categoryId: 12 })).rows.map((r) => r.id)).toEqual([ids.soon]);
    });

    it('the search reads a tag', async () => {
        expect((await shelfAction({ q: 'SALVAGE' })).rows.map((r) => r.id)).toEqual([ids.soon]);
    });

    it('Ending soon: soonest first, undated last, the keyset across pages following the sort, the counts unsorted, no recency meta', async () => {
        const seen: string[] = [];
        let after: unknown;
        for (let n = 0; n < 5; n++) {
            const page = await shelfAction({ sort: 'ending', limit: 1, ...(after ? { after } : {}) });
            seen.push(...page.rows.map((r) => r.id));
            expect(page.meta.oldestIncludedAt).toBeNull();
            for (const f of countCalls()) expect(f).not.toHaveProperty('sort');
            after = page.next;
            if (!after) break;
        }
        expect(seen).toEqual([ids.soon, ids.barter, ids.later, ids.undated]);
    });

    it('Newest stays the page it always was: no sort key sent, its cursor and its meta as ever', async () => {
        const page = await shelfAction({ sort: 'newest', limit: 2 });
        expect(page.rows.map((r) => r.id)).toEqual([ids.undated, ids.later]);
        expect(lastPageFilters()?.p_filters).not.toHaveProperty('sort');
        expect(Object.keys(page.next as object).sort()).toEqual(['createdAt', 'id']);
        expect(page.meta.oldestIncludedAt).not.toBeNull();
        const second = await shelfAction({ sort: 'newest', limit: 2, after: page.next });
        expect(second.rows.map((r) => r.id)).toEqual([ids.barter, ids.soon]);
    });

    it.each([
        ['a sort it does not know', { sort: 'cheapest' }],
        ['barter that is no boolean', { barter: 'yes' }],
        ['an ending cursor with no expiresAt', { sort: 'ending', after: { id: UUID(1) } }],
        ['an ending cursor with a time that is none', { sort: 'ending', after: { expiresAt: 'soon', id: UUID(1) } }],
        ['a newest cursor from an ending page', { after: { expiresAt: null, id: UUID(1) } }],
        ['a cursor with an id that is none', { sort: 'ending', after: { expiresAt: null, id: 'x' } }],
    ])('the action refuses %s before anything is read', async (_what, p) => {
        await expect(shelfAction(p)).rejects.toThrow();
        expect(h.db.rpcCalls).toEqual([]);
    });

    it('the undated rows\' keyset is a null time, and the reader hands it on as one', async () => {
        await readShelf(ORG_A, { sort: 'ending', limit: 5, after: { expiresAt: null, id: UUID(99) } });
        expect(lastPageFilters()?.p_after).toEqual({ expires_at: null, id: UUID(99) });
    });
});

// ── The screen ─────────────────────────────────────────────────────────────────────────────────────────────────────

const COUNTS: ShelfCounts = { total: 3, own: 3, org: 1, members: 2, allied: 0, platform: 0, sell: 3, buy: 0, offer: 0, request: 0 };
const row = (id: string, over: Partial<ShelfRow> = {}): ShelfRow => ({
    id, title: `Row ${id.slice(-2)}`, scope: 'own', kind: 'item', listingType: 'sell', seller: { kind: 'member', memberId: 3 }, quantity: 1, priceUec: 88, priceType: 'per_unit',
    totalUec: 88, categoryId: null, placeId: null, location: null, tags: [], backed: 'word', barter: false, expiresAt: null, createdAt: '2026-10-24T10:00:00Z', ...over,
});
const page = (rows: ShelfRow[], next: unknown = null) => ({ rows, next, counts: COUNTS, meta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null } });
const CATEGORIES = [
    { id: 10, slug: 'ships', name: 'Ships', parentId: null, listingKind: 'item', icon: null, sortOrder: 1, active: true },
    { id: 12, slug: 'fighters', name: 'Fighters', parentId: 10, listingKind: 'item', icon: null, sortOrder: 2, active: true },
    { id: 30, slug: 'gone', name: 'Retired', parentId: 10, listingKind: 'item', icon: null, sortOrder: 3, active: false },
    { id: 20, slug: 'goods', name: 'Goods', parentId: null, listingKind: 'item', icon: null, sortOrder: 4, active: true },
];
const shelfCalls = () => h.rpc.mock.calls.filter(([a]) => a === 'marketplace:shelf').map(([, p]) => p as Record<string, unknown>);
const lastCall = () => shelfCalls()[shelfCalls().length - 1];
const mount = async () => {
    const r = render(<ListingsPage creating={false} onCreatingDone={() => {}} />);
    await screen.findByTestId('listings-list');
    return r;
};
const facet = (name: string) => screen.queryByRole('button', { name: new RegExp(`^${name}`, 'i') });
const pick = async (name: string, choice: string | RegExp) => {
    const before = shelfCalls().length;
    fireEvent.click(facet(name)!);
    fireEvent.click(await screen.findByRole('menuitemradio', { name: choice }));
    await waitFor(() => expect(shelfCalls().length).toBeGreaterThan(before));
};

describe('the bar on the screen', () => {
    beforeEach(() => {
        h.rpc.mockReset();
        h.features = { marketplace: { enabled: true, barter_enabled: true, cross_org_visible: false }, finances: { enabled: true } };
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:get_categories') return CATEGORIES;
            if (action === 'marketplace:shelf') return page([row(UUID(1)), row(UUID(2), { expiresAt: iso(5 * DAY) })]);
            throw new Error(`unexpected ${action}`);
        });
        try { localStorage.clear(); } catch { /* none */ }
    });

    it('the search says what it reads, as 23b draws it', async () => {
        await mount();
        expect(screen.getByRole('searchbox', { name: 'Search the listings' })).toHaveAttribute('placeholder', 'Search titles, descriptions, commodities');
    });

    it('Accepts barter is offered while the org takes part-trade and asks for it; off, it is not drawn at all', async () => {
        await mount();
        expect(lastCall()).not.toHaveProperty('barter');
        await pick('Accepts barter', 'Yes');
        expect(lastCall().barter).toBe(true);
    });

    it('nothing accepting barter says none match, never that nothing is listed', async () => {
        h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
            if (action === 'marketplace:get_categories') return CATEGORIES;
            return page(p.barter ? [] : [row(UUID(1))]);
        });
        await mount();
        await pick('Accepts barter', 'Yes');
        expect(await screen.findByTestId('listings-empty')).toHaveTextContent('No listings match.');
    });

    it('with no part-trade, no Accepts barter: hidden, never greyed', async () => {
        h.features = { marketplace: { enabled: true, barter_enabled: false }, finances: { enabled: true } };
        await mount();
        expect(facet('Accepts barter')).toBeNull();
        expect(screen.queryByText(/barter/i)).toBeNull();
    });

    it('the switch going off takes a set Accepts barter with it: no hidden filter narrows the rows', async () => {
        const r = await mount();
        await pick('Accepts barter', 'Yes');
        expect(lastCall().barter).toBe(true);
        h.features = { marketplace: { enabled: true, barter_enabled: false }, finances: { enabled: true } };
        await act(async () => { r.rerender(<ListingsPage creating={false} onCreatingDone={() => {}} />); });
        await waitFor(() => expect(lastCall()).not.toHaveProperty('barter'));
        expect(facet('Accepts barter')).toBeNull();
    });

    it('Category offers a top one, which reads its subtree, and those under it by whose they are; never a retired one', async () => {
        expect(shelfCategoryOptions(CATEGORIES as never)).toEqual([
            { value: 10, label: 'Ships' }, { value: 12, label: 'Ships · Fighters' }, { value: 20, label: 'Goods' },
        ]);
        await mount();
        await pick('Category', 'Ships');
        expect(lastCall().categoryId).toBe(10);
    });

    it('Sorted sits in the view slot: Ending soon asks for it, says so, and each row says when it ends; Newest asks for nothing', async () => {
        await mount();
        expect(lastCall()).not.toHaveProperty('sort');
        expect(screen.getByText('Newest first')).toBeInTheDocument();
        const slot = document.querySelector('[data-filter-view]') as HTMLElement;
        expect(within(slot).getByText('Sorted')).toBeInTheDocument();
        fireEvent.click(within(slot).getByRole('radio', { name: 'Ending soon' }));
        await waitFor(() => expect(lastCall().sort).toBe('ending'));
        expect(await screen.findByText('Ending soonest first')).toBeInTheDocument();
        const [undated, dated] = screen.getAllByRole('row').slice(1);
        expect(undated).toHaveTextContent('No expiry');
        expect(dated).toHaveTextContent(/Expires in/);
        fireEvent.click(within(slot).getByRole('radio', { name: 'Newest' }));
        await waitFor(() => expect(lastCall()).not.toHaveProperty('sort'));
        expect(screen.queryByText(/No expiry/)).toBeNull();
    });

    it('a count read under another barter is not drawn while the new read is out', async () => {
        let land: (v: unknown) => void = () => {};
        h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
            if (action === 'marketplace:get_categories') return CATEGORIES;
            if (!p.barter) return page([row(UUID(1))]);
            return new Promise((resolve) => { land = resolve; });
        });
        await mount();
        const counted = () => within(screen.getByRole('group', { name: 'Who is selling' })).getAllByRole('button')[0].textContent;
        expect(counted()).toMatch(/3/);
        await pick('Accepts barter', 'Yes');
        expect(counted()).not.toMatch(/\d/);
        await act(async () => { land(page([])); });
        expect(counted()).toMatch(/3/);
    });

    it('the next page of Ending soon hands the ending keyset back, a null time included', async () => {
        const cursor = { expiresAt: null, id: UUID(9) };
        h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
            if (action === 'marketplace:get_categories') return CATEGORIES;
            return { ...(p.after ? page([row(UUID(3))]) : page([row(UUID(1))], cursor)), counts: { ...COUNTS, total: 60 } };
        });
        await mount();
        fireEvent.click(within(document.querySelector('[data-filter-view]') as HTMLElement).getByRole('radio', { name: 'Ending soon' }));
        await waitFor(() => expect(lastCall().sort).toBe('ending'));
        fireEvent.click(await screen.findByRole('button', { name: /next/i }));
        await waitFor(() => expect(lastCall().after).toEqual(cursor));
        expect(lastCall().sort).toBe('ending');
    });

    it('Clear all takes the filters and leaves the sort', async () => {
        await mount();
        await pick('Accepts barter', 'Yes');
        fireEvent.click(within(document.querySelector('[data-filter-view]') as HTMLElement).getByRole('radio', { name: 'Ending soon' }));
        await waitFor(() => expect(lastCall().sort).toBe('ending'));
        fireEvent.click(screen.getAllByRole('button', { name: /clear all/i })[0]);
        await waitFor(() => expect(lastCall()).not.toHaveProperty('barter'));
        expect(lastCall().sort).toBe('ending');
    });

    it('an answer whose cursor is neither keyset is no page; either keyset is', () => {
        const ok = (next: unknown) => landShelfPage({ ...page([]), next });
        expect(ok({ createdAt: '2026-10-24T10:00:00Z', id: UUID(1) })).not.toBeNull();
        expect(ok({ expiresAt: '2026-10-24T10:00:00Z', id: UUID(1) })).not.toBeNull();
        expect(ok({ expiresAt: null, id: UUID(1) })).not.toBeNull();
        expect(ok({ id: UUID(1) })).toBeNull();
        expect(ok({ expiresAt: 3, id: UUID(1) })).toBeNull();
    });

    it('the payload names only what is set', () => {
        expect(shelfPayload(NO_SHELF_FILTER, 25, null)).toEqual({ limit: 25 });
        expect(shelfPayload({ ...NO_SHELF_FILTER, barter: true, sort: 'ending', categoryId: 10 }, 25, null)).toEqual({ limit: 25, barter: true, sort: 'ending', categoryId: 10 });
    });
});
