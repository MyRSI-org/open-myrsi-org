import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// List something (Marketplace 1d): as Me, and as the org
// =============================================================================
// The org's choices (the org as the seller; from the warehouse, from the armoury, something we build) are hidden without
// marketplace:sell_as_org, from a Client by role id whatever it holds, and while the org does not trade as itself; each
// source only where its writer would take it (the store's manage permission, the store on). A member lists goods on their
// own word or a service, the form saying how the listing will show it; create_listing takes every key by name and never a
// stock link. The org lists through create_org_listing: the stock picked with on hand, held and free, a line below the
// org's own level Blocked and naming it; the account the default unless one is picked. Every org on the platform is
// offered only while the org trades beyond. Refused in words before anything is sent.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    perms: new Set<string>(['marketplace:view', 'marketplace:list', 'marketplace:contract']),
    roleId: 4,
    features: {} as Record<string, unknown>,
    confirm: vi.fn(async (_o?: unknown) => true),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: h.roleId }, hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));

import ListSomethingDialog from '../components/views/marketplace/listings/ListSomethingDialog';
import { memberListingPayload, orgWhatChoices, sellerChoices, warehouseLineOf, whatChoices } from '../components/views/marketplace/listings/listSomethingModel';

const CATS = [
    { id: 1, slug: 'goods', name: 'Goods', parentId: null, listingKind: 'both', icon: null, sortOrder: 0, active: true },
    { id: 2, slug: 'ore', name: 'Ore', parentId: 1, listingKind: 'item', icon: null, sortOrder: 1, active: true },
    { id: 3, slug: 'escort', name: 'Escort', parentId: 1, listingKind: 'service', icon: null, sortOrder: 2, active: true },
];

beforeEach(() => {
    h.rpc.mockReset();
    h.perms = new Set(['marketplace:view', 'marketplace:list', 'marketplace:contract']);
    h.roleId = 4;
    h.features = { marketplace: { enabled: true, org_selling: true, barter_enabled: false, cross_org_visible: false }, finances: { enabled: true } };
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'marketplace:get_categories') return CATS;
        if (action === 'marketplace:create_listing') return { id: '00000000-0000-4000-8000-000000000042' };
        throw new Error(`unexpected ${action}`);
    });
});

const mount = async (onListed = vi.fn()) => {
    render(<ListSomethingDialog open onClose={() => {}} onListed={onListed} />);
    await waitFor(() => expect(screen.getByTestId('list-category').querySelectorAll('option').length).toBeGreaterThan(1));
    return onListed;
};
const ORG_WORDS = /From the warehouse|From the armoury|Something we build|Who is selling|Jim's Rescue/;

describe('the org\'s choices are hidden without the permission', () => {
    it('the rule: the org only for a member who may sell for it, never a Client, only while the org trades as itself', () => {
        const gate = { maySellAsOrg: true, orgSelling: true, isClient: false };
        expect(sellerChoices(gate)).toEqual(['me', 'org']);
        expect(sellerChoices({ ...gate, maySellAsOrg: false })).toEqual(['me']);
        expect(sellerChoices({ ...gate, isClient: true })).toEqual(['me']);
        expect(sellerChoices({ ...gate, orgSelling: false })).toEqual(['me']);
        expect(whatChoices('me')).toEqual(['goods', 'service']);
        expect(whatChoices('org')).toEqual(['stock', 'armoury', 'build', 'service', 'goods']);
        // Each source only where its writer would take it.
        expect(orgWhatChoices({ warehouse: true, armoury: true, build: true })).toEqual(['stock', 'armoury', 'build', 'service', 'goods']);
        expect(orgWhatChoices({ warehouse: true, armoury: false, build: false })).toEqual(['stock', 'service', 'goods']);
        expect(orgWhatChoices({ warehouse: false, armoury: false, build: false })).toEqual(['service', 'goods']);
    });

    it('a member without sell_as_org: Me only; goods on their word or a service; none of the org\'s sources', async () => {
        h.perms.delete('marketplace:sell_as_org');
        await mount();
        const form = screen.getByTestId('list-something');
        expect(form).not.toHaveTextContent(ORG_WORDS);
        expect(screen.getByRole('radio', { name: /Just describe it/ })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /A service/ })).toBeInTheDocument();
        expect(screen.getByTestId('list-backed').querySelector('[data-backed="word"]')).not.toBeNull();
    });

    it('a holder of sell_as_org while the org does not trade as itself (or Finances is off): Me only', async () => {
        h.perms.add('marketplace:sell_as_org');
        h.features = { marketplace: { enabled: true, org_selling: false }, finances: { enabled: true } };
        const first = render(<ListSomethingDialog open onClose={() => {}} onListed={() => {}} />);
        expect(screen.getByTestId('list-something')).not.toHaveTextContent(ORG_WORDS);
        first.unmount();
        h.features = { marketplace: { enabled: true, org_selling: true }, finances: { enabled: false } };
        render(<ListSomethingDialog open onClose={() => {}} onListed={() => {}} />);
        expect(screen.getByTestId('list-something')).not.toHaveTextContent(ORG_WORDS);
    });

    it('a Client holding sell_as_org by a custom grant: Me only, refused by role id', async () => {
        h.perms.add('marketplace:sell_as_org');
        h.roleId = 1;
        await mount();
        expect(screen.getByTestId('list-something')).not.toHaveTextContent(ORG_WORDS);
    });
});

describe('publishing a member listing', () => {
    it('create_listing by name: goods, selling, the category, the title, the quantity and price, never a stock link; the new listing opens', async () => {
        const onListed = await mount();
        fireEvent.change(screen.getByTestId('list-category'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('list-title'), { target: { value: 'Quantanium, refined' } });
        fireEvent.change(screen.getByTestId('list-quantity'), { target: { value: '96' } });
        fireEvent.change(screen.getByTestId('list-price'), { target: { value: '92' } });
        await act(async () => { fireEvent.click(screen.getByTestId('list-publish')); });
        await waitFor(() => expect(onListed).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000042'));
        const [, payload] = h.rpc.mock.calls.find(([a]) => a === 'marketplace:create_listing')!;
        expect(payload).toMatchObject({ kind: 'item', listingType: 'sell', categoryId: 2, title: 'Quantanium, refined', quantity: 96, priceUec: 92, priceType: 'per_unit', visibility: 'internal' });
        expect(payload).not.toHaveProperty('warehouseStockId');
        expect(payload).not.toHaveProperty('considerations');
    });

    it('refused in words before anything is sent: no category', async () => {
        await mount();
        fireEvent.change(screen.getByTestId('list-title'), { target: { value: 'Quantanium' } });
        fireEvent.change(screen.getByTestId('list-price'), { target: { value: '92' } });
        await act(async () => { fireEvent.click(screen.getByTestId('list-publish')); });
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:create_listing', expect.anything());
    });

    it('nobody is offered beyond the org, whatever an older version saved', () => {
        h.features = { marketplace: { enabled: true, cross_org_visible: true }, finances: { enabled: true } };
        render(<ListSomethingDialog open onClose={() => {}} onListed={() => {}} />);
        expect(screen.queryByText('Who can see it')).toBeNull();
        expect(screen.queryByTestId('list-reach')).toBeNull();
        expect(document.body.textContent).not.toMatch(/allies|platform/i);
    });

    it('the part-trade goods ride the payload only while the org takes part-trade', () => {
        const legs = [{ componentType: 'commodity' as const, label: 'Titanium', quantity: 100, notes: null }];
        const draft = { what: 'goods' as const, direction: 'out' as const, title: 'Ore', categoryId: 2, description: '', quantity: 1, price: '10', priceType: 'per_unit' as const, location: '', reach: 'internal' as const, expiry: 'never' as const, legs };
        expect(memberListingPayload(draft, true, 0)).toHaveProperty('considerations', legs);
        expect(memberListingPayload(draft, false, 0)).not.toHaveProperty('considerations');
        expect(memberListingPayload({ ...draft, what: 'service', direction: 'in', priceType: 'hourly' }, false, 0)).toMatchObject({ kind: 'service', listingType: 'request', quantity: null });
    });
});

// ── List something as the org ─────────────────────────────────────────────────────────────
const STOCK = [
    { id: 31, catalog: { name: 'Quantanium (refined)' }, location: { name: 'Bay 3' }, quantityOnHand: 600, quantityReserved: 120, minLevel: null },
    { id: 32, catalog: { name: 'Medical supplies' }, location: { name: 'Bay 1' }, quantityOnHand: 40, quantityReserved: 0, minLevel: 50 },
];
const ACCOUNTS = [
    { id: 5, name: 'Trade account', isActive: true },
    { id: 6, name: 'Operations', isActive: true },
    { id: 7, name: 'Closed', isActive: false },
];
const asOrgHolder = (extra: string[] = []) => {
    for (const p of ['marketplace:sell_as_org', ...extra]) h.perms.add(p);
    h.features = { marketplace: { enabled: true, org_selling: true, default_account_id: 5 }, finances: { enabled: true }, warehouse: { enabled: true }, quartermaster: { enabled: false } };
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'marketplace:get_categories') return CATS;
        if (action === 'warehouse:list_stock') return STOCK;
        if (action === 'finance:list_accounts') return ACCOUNTS;
        if (action === 'marketplace:create_org_listing') return { id: '00000000-0000-4000-8000-000000000077' };
        throw new Error(`unexpected ${action}`);
    });
};
const sellAsOrg = async () => {
    const onListed = await mount();
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Jim's Rescue/ })); });
    return onListed;
};

describe('List something as the org, for sell_as_org while the org trades as itself', () => {
    it('the warehouse line as the server bounds it: free is on hand less held less the level; nothing free is Blocked, naming the level', () => {
        expect(warehouseLineOf(STOCK[0] as never)).toMatchObject({ onHand: 600, held: 120, free: 480, blocked: null });
        expect(warehouseLineOf(STOCK[1] as never)).toMatchObject({ onHand: 40, held: 0, free: 0, blocked: "Below the org's own level of 50" });
        expect(warehouseLineOf({ ...STOCK[0], quantityReserved: 600 } as never).blocked).toBe('Nothing free to list');
    });

    it('a holder sees Who is selling; as the org, only the sources its writers would take from them (the warehouse here, no armoury, no build)', async () => {
        asOrgHolder(['warehouse:manage']);
        await sellAsOrg();
        expect(screen.getByTestId('list-something')).toHaveAttribute('data-seller', 'org');
        // The org's seller card names the org, never "The org".
        expect(screen.getByRole('radio', { name: /Jim's Rescue/ })).toBeChecked();
        expect(screen.queryByRole('radio', { name: /^The org/ })).toBeNull();
        expect(screen.getByRole('radio', { name: /From the warehouse/ })).toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: /From the armoury/ })).toBeNull();
        expect(screen.queryByRole('radio', { name: /Something we build/ })).toBeNull();
        expect(screen.getByRole('radio', { name: /A service/ })).toBeInTheDocument();
    });

    it('A build is titled like a thing made to order, never a refined commodity', async () => {
        asOrgHolder(['blueprint:manage']);
        h.features = { ...h.features, blueprints: { enabled: true } };
        await sellAsOrg();
        await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Something we build/ })); });
        expect(screen.getByTestId('list-title')).toHaveAttribute('placeholder', 'Arclight pistol, built to order');
        await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Just describe it/ })); });
        expect(screen.getByTestId('list-title')).toHaveAttribute('placeholder', 'Quantanium, refined');
    });

    it('without warehouse:manage the warehouse is never offered, though the org side is', async () => {
        asOrgHolder();
        await sellAsOrg();
        expect(screen.queryByRole('radio', { name: /From the warehouse/ })).toBeNull();
        expect(screen.getByRole('radio', { name: /Just describe it/ })).toBeInTheDocument();
    });

    it('pick the stock: on hand, held and free; a line below its level is Blocked with no control; publishing sends create_org_listing by name on the default account', async () => {
        asOrgHolder(['warehouse:manage']);
        const onListed = await sellAsOrg();
        await waitFor(() => expect(screen.getAllByTestId('org-stock-line')).toHaveLength(2));
        const [quant, meds] = screen.getAllByTestId('org-stock-line');
        expect(quant).toHaveTextContent('600 on hand');
        expect(quant).toHaveTextContent('120 held');
        expect(quant).toHaveTextContent('480 free');
        expect(meds).toHaveAttribute('data-blocked', 'yes');
        expect(meds).toHaveTextContent("Below the org's own level of 50");
        expect(meds).toHaveTextContent('Blocked');
        expect(meds.querySelector('input')).toBeNull();
        expect(screen.getByTestId('org-account-default')).toHaveTextContent("the org's default account");
        await act(async () => { fireEvent.click(quant.querySelector('input')!); });
        expect(screen.getByTestId('list-quantity')).toHaveValue(480);
        expect(screen.getByTestId('list-title')).toHaveValue('Quantanium (refined)');
        fireEvent.change(screen.getByTestId('list-category'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('list-price'), { target: { value: '88' } });
        await act(async () => { fireEvent.click(screen.getByTestId('list-publish')); });
        await waitFor(() => expect(onListed).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000077'));
        const [, payload] = h.rpc.mock.calls.find(([a]) => a === 'marketplace:create_org_listing')!;
        expect(payload).toMatchObject({ kind: 'item', listingType: 'sell', warehouseStockId: 31, quantity: 480, categoryId: 2, priceUec: 88, title: 'Quantanium (refined)' });
        expect(payload).not.toHaveProperty('accountId');
        expect(payload).not.toHaveProperty('location');
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:create_listing', expect.anything());
    });

    it('more than the line has free is refused in words before anything is sent', async () => {
        asOrgHolder(['warehouse:manage']);
        await sellAsOrg();
        await waitFor(() => expect(screen.getAllByTestId('org-stock-line')).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getAllByTestId('org-stock-line')[0].querySelector('input')!); });
        fireEvent.change(screen.getByTestId('list-quantity'), { target: { value: '481' } });
        fireEvent.change(screen.getByTestId('list-category'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('list-price'), { target: { value: '88' } });
        await act(async () => { fireEvent.click(screen.getByTestId('list-publish')); });
        expect(screen.getByTestId('list-problem')).toHaveTextContent('At most 480 can be listed from that line.');
        expect(h.rpc).not.toHaveBeenCalledWith('marketplace:create_org_listing', expect.anything());
    });

    it('a member who reads the treasury picks the account, the default pre-filled; another account rides the payload by id', async () => {
        asOrgHolder(['finance:view']);
        await sellAsOrg();
        const pick = await screen.findByTestId('org-account');
        expect(pick).toHaveValue('5');
        expect(Array.from(pick.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['Trade account (the default)', 'Operations']);
        fireEvent.change(pick, { target: { value: '6' } });
        fireEvent.click(screen.getByRole('radio', { name: /A service/ }));
        fireEvent.change(screen.getByTestId('list-category'), { target: { value: '3' } });
        fireEvent.change(screen.getByTestId('list-title'), { target: { value: 'Escort by the hour' } });
        fireEvent.change(screen.getByTestId('list-price'), { target: { value: '500' } });
        await act(async () => { fireEvent.click(screen.getByTestId('list-publish')); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('marketplace:create_org_listing', expect.anything()));
        const [, payload] = h.rpc.mock.calls.find(([a]) => a === 'marketplace:create_org_listing')!;
        expect(payload).toMatchObject({ kind: 'service', listingType: 'offer', accountId: 6, quantity: null });
        expect(payload).not.toHaveProperty('warehouseStockId');
    });
});

// Every field counts toward the discard question, a pick included.
describe('closing with something typed or picked asks the kit question', () => {
    const esc = async () => { await act(async () => { fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); }); };
    const CASES: ReadonlyArray<[string, () => void]> = [
        ['a title', () => { fireEvent.change(screen.getByTestId('list-title'), { target: { value: 'Agricium' } }); }],
        ['the quantity alone', () => { fireEvent.change(screen.getByTestId('list-quantity'), { target: { value: '5' } }); }],
        ['the category alone', () => { fireEvent.change(screen.getByTestId('list-category'), { target: { value: '2' } }); }],
    ];
    it('untouched, Esc closes at once', async () => {
        h.confirm.mockReset();
        const onClose = vi.fn();
        render(<ListSomethingDialog open onClose={onClose} onListed={() => {}} />);
        await waitFor(() => expect(screen.getByTestId('list-category').querySelectorAll('option').length).toBeGreaterThan(1));
        await esc();
        expect(h.confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });
    it.each(CASES)('%s: Esc asks and Keep holds', async (_name, change) => {
        h.confirm.mockReset();
        h.confirm.mockResolvedValueOnce(false);
        const onClose = vi.fn();
        render(<ListSomethingDialog open onClose={onClose} onListed={() => {}} />);
        await waitFor(() => expect(screen.getByTestId('list-category').querySelectorAll('option').length).toBeGreaterThan(1));
        change();
        await esc();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?' }));
        expect(onClose).not.toHaveBeenCalled();
    });
});
