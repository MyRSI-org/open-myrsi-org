import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// The Marketplace's addresses: `?view=marketplace&page=listings|contracts|record|org|reports`, a record by its own param and
// no page (`listing=<uuid>`, `contract=<uuid>`). lib/marketplaceLinks.ts writes exactly what lib/addressable.ts reads (the
// bytes are held equal). v15's tab ids, in `tab=` or `page=`, and the old `marketplace-listing` view key read as their new
// place and the entry is REPLACED, never history, never a 404. Driven through the real NavigationProvider, AddressableRecords
// and the Marketplace shell; the v15 body is a stand-in that says what it was handed.
// =============================================================================

const { addToast, gate, fmt } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), on: true, client: false },
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...gate.perms], p) }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { marketplace: { enabled: gate.on, client_visible: true } }, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
// Listings and a listing are v16 screens; stand-ins that say what they were handed.
vi.mock('../components/views/marketplace/listings/ListingsPage', () => ({
    default: ({ creating }: { creating: boolean }) => <div data-testid="body-listings" data-creating={creating ? 'yes' : 'no'} />,
}));
vi.mock('../components/views/marketplace/listings/ListingPage', () => ({
    default: ({ id }: { id: string }) => <div data-testid="record-listing" data-id={id} />,
}));
// My contracts, a contract and the Trading record are v16 screens too.
vi.mock('../components/views/marketplace/contracts/ContractsPage', () => ({ default: () => <div data-testid="body-contracts" /> }));
vi.mock('../components/views/marketplace/contracts/ContractPage', () => ({
    default: ({ id }: { id: string }) => <div data-testid="record-contract" data-id={id} />,
}));
vi.mock('../components/views/marketplace/record/TradingRecordPage', () => ({
    default: ({ of }: { of?: unknown }) => <div data-testid="body-record" data-of={of ? JSON.stringify(of) : ''} />,
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { LEGACY_MARKETPLACE_TABS, MARKETPLACE_PAGES, formatAddress, linkTargetView, parseAddress } from '../lib/addressable';
import { MARKETPLACE_VIEW_LINK, marketplaceContractLink, marketplaceListingLink, marketplacePageLink } from '../lib/marketplaceLinks';

const MarketplaceShell = (await import('../components/views/marketplace/shell/MarketplaceShell')).default;

const U = '0b8e6c1a-2f4d-4c7b-9a1e-5d3f2b1c0a99';
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const MEMBER = ['marketplace:view', 'marketplace:list', 'marketplace:contract'];

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.marketplacePage ?? ''}:${nav.marketplaceRecord?.kind ?? ''}`}</span>
            <button type="button" onClick={() => nav.setActiveView('marketplace')}>go-marketplace</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            <button type="button" onClick={() => nav.openMarketplace('listings', { act: 'list' })}>act-list</button>
            <button type="button" onClick={() => openLink('?view=marketplace&page=contracts')}>link-contracts</button>
            <button type="button" onClick={() => openLink('?view=marketplace&tab=profile')}>link-old-profile</button>
        </div>
    );
}
function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'marketplace' ? <MarketplaceShell /> : null;
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /><Shell /></NavigationProvider>);
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
const back = async () => { await act(async () => { window.history.back(); }); };

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(MEMBER);
    gate.on = true;
    gate.client = false;
});

describe('lib/addressable: the Marketplace\'s pages and records', () => {
    it('every page round-trips; the bare view names no page (the landing)', () => {
        for (const page of MARKETPLACE_PAGES) {
            const a = parseAddress(`?view=marketplace&page=${page}`);
            expect(a, page).toEqual({ view: 'marketplace', marketplacePage: page });
            expect(formatAddress('/', a)).toBe(`/?view=marketplace&page=${page}`);
        }
        expect(parseAddress('?view=marketplace')).toEqual({ view: 'marketplace' });
        expect(formatAddress('/', { view: 'marketplace' })).toBe('/?view=marketplace');
    });

    it('a listing and a contract round-trip by their own param, on their kind\'s page, and name no page; a bad id is dropped', () => {
        expect(parseAddress(`?view=marketplace&listing=${U.toUpperCase()}`)).toEqual({ view: 'marketplace', marketplacePage: 'listings', marketplaceRecord: { kind: 'listing', id: U } });
        expect(parseAddress(`?view=marketplace&contract=${U}`)).toEqual({ view: 'marketplace', marketplacePage: 'contracts', marketplaceRecord: { kind: 'contract', id: U } });
        expect(formatAddress('/', { view: 'marketplace', marketplacePage: 'contracts', marketplaceRecord: { kind: 'contract', id: U } })).toBe(`/?view=marketplace&contract=${U}`);
        // A page riding on a record is written back without it.
        expect(parseAddress(`?view=marketplace&page=reports&contract=${U}`)).toMatchObject({ marketplacePage: 'contracts', marketplaceLegacy: true });
        // One record per address: a listing before a contract. A bad id is no record; the page it names stands.
        expect(parseAddress(`?view=marketplace&contract=${U}&listing=${U}`).marketplaceRecord?.kind).toBe('listing');
        expect(parseAddress('?view=marketplace&page=record&listing=../etc')).toEqual({ view: 'marketplace', marketplacePage: 'record' });
        // Never written for another view, and never a record on its own.
        expect(formatAddress('/', { view: 'dashboard', marketplaceRecord: { kind: 'listing', id: U } })).toBe('/?view=dashboard');
    });

    it('Another trader\'s record is named by the listing or the contract it was met through, never a member id', () => {
        expect(parseAddress(`?view=marketplace&seller=${U}`)).toEqual({ view: 'marketplace', marketplacePage: 'record', marketplaceRecord: { kind: 'seller', id: U } });
        expect(parseAddress(`?view=marketplace&counterparty=${U}`)).toEqual({ view: 'marketplace', marketplacePage: 'record', marketplaceRecord: { kind: 'counterparty', id: U } });
        expect(formatAddress('/', { view: 'marketplace', marketplaceRecord: { kind: 'seller', id: U } })).toBe(`/?view=marketplace&seller=${U}`);
        expect(formatAddress('/', { view: 'marketplace', marketplaceRecord: { kind: 'counterparty', id: U } })).toBe(`/?view=marketplace&counterparty=${U}`);
        expect(parseAddress('?view=marketplace&seller=7')).toEqual({ view: 'marketplace' });
    });

    it('v15\'s tab ids, in `tab=` or `page=`, and the old listing view key read as their new place and are marked to be replaced', () => {
        for (const [tab, page] of Object.entries(LEGACY_MARKETPLACE_TABS)) {
            expect(parseAddress(`?view=marketplace&tab=${tab}`), tab).toEqual({ view: 'marketplace', marketplacePage: page, marketplaceLegacy: true });
        }
        expect(parseAddress('?view=marketplace&page=board')).toEqual({ view: 'marketplace', marketplacePage: 'listings', marketplaceLegacy: true });
        expect(parseAddress('?view=marketplace&page=profile')).toEqual({ view: 'marketplace', marketplacePage: 'record', marketplaceLegacy: true });
        // `contracts` is a page as well as an old tab: as a page it is no correction.
        expect(parseAddress('?view=marketplace&page=contracts')).toEqual({ view: 'marketplace', marketplacePage: 'contracts' });
        // A word that is no page is no page: written back as the bare view (the landing).
        expect(parseAddress('?view=marketplace&page=bazaar')).toEqual({ view: 'marketplace', marketplaceLegacy: true });
        expect(parseAddress('?view=marketplace-listing')).toEqual({ view: 'marketplace', marketplacePage: 'listings', marketplaceLegacy: true });
        expect(parseAddress(`?view=marketplace-listing&listing=${U}`)).toEqual({ view: 'marketplace', marketplacePage: 'listings', marketplaceRecord: { kind: 'listing', id: U }, marketplaceLegacy: true });
        for (const link of ['?view=marketplace-listing', `?view=marketplace&contract=${U}`, '?view=marketplace&tab=board']) expect(linkTargetView(link, 3), link).toBe('marketplace');
    });
});

describe('lib/marketplaceLinks: the one builder writes exactly what the parser reads', () => {
    it('every link round-trips, byte for byte', () => {
        const links = [...MARKETPLACE_PAGES.map((p) => marketplacePageLink(p)), marketplaceListingLink(U), marketplaceContractLink(U.toUpperCase())];
        for (const link of links) expect(formatAddress('', parseAddress(link)), link).toBe(link);
        expect(marketplaceContractLink(U.toUpperCase())).toBe(`?view=marketplace&contract=${U}`);
    });

    it('a bad id or page is the bare view (the landing)', () => {
        expect(marketplaceListingLink('42')).toBe(MARKETPLACE_VIEW_LINK);
        expect(marketplaceContractLink('')).toBe(MARKETPLACE_VIEW_LINK);
        expect(marketplacePageLink('bazaar' as never)).toBe(MARKETPLACE_VIEW_LINK);
    });
});

describe('the boot and the shell', () => {
    it('`?view=marketplace&tab=board` lands on Listings and the entry is REPLACED, never a new one', async () => {
        setUrl('/?view=marketplace&tab=board');
        const before = window.history.length;
        mount();
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(screen.getByTestId('body-listings')).toBeInTheDocument();
        expect(window.history.length).toBe(before);
    });

    it('the old listing view key lands on Listings in place', async () => {
        setUrl('/?view=marketplace-listing');
        const before = window.history.length;
        mount();
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(window.history.length).toBe(before);
    });

    it('the bare view lands on Listings, written in place (no extra entry)', async () => {
        setUrl('/?view=marketplace');
        const before = window.history.length;
        mount();
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(window.history.length).toBe(before);
    });

    it('a page the viewer cannot open is corrected to Listings in place', async () => {
        setUrl('/?view=marketplace&page=reports');
        mount();
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(screen.getByTestId('body-listings')).toBeInTheDocument();
    });

    it('A contract is its own record page; the address keeps the contract, nothing is corrected, and My contracts is not drawn under it', async () => {
        setUrl(`/?view=marketplace&contract=${U}`);
        const before = window.history.length;
        mount();
        await waitFor(() => expect(screen.getByTestId('record-contract')).toHaveAttribute('data-id', U));
        expect(here()).toBe(`/?view=marketplace&contract=${U}`);
        expect(screen.queryByTestId('body-contracts')).toBeNull();
        expect(document.querySelector('[data-marketplace-record="contract"]')).not.toBeNull();
        expect(window.history.length).toBe(before);
    });

    it('a contract for a viewer who may not open My contracts opens Listings, and nothing is handed on', async () => {
        gate.perms = new Set(['marketplace:view']);
        setUrl(`/?view=marketplace&contract=${U}`);
        mount();
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(screen.getByTestId('body-listings')).toBeInTheDocument();
        expect(screen.queryByTestId('record-listing')).toBeNull();
        expect(screen.queryByTestId('record-contract')).toBeNull();
    });

    it('A listing\'s seller and a contract\'s other side are each their record page, asked by that listing or contract', async () => {
        setUrl(`/?view=marketplace&seller=${U}`);
        const first = mount();
        await waitFor(() => expect(screen.getByTestId('trader-record-page')).toHaveAttribute('data-trader-through', 'seller'));
        expect(screen.getByTestId('body-record')).toHaveAttribute('data-of', JSON.stringify({ listingId: U }));
        expect(here()).toBe(`/?view=marketplace&seller=${U}`);
        expect(document.querySelector('[data-marketplace-record="seller"]')).not.toBeNull();
        first.unmount();
        setUrl(`/?view=marketplace&counterparty=${U}`);
        mount();
        await waitFor(() => expect(screen.getByTestId('body-record')).toHaveAttribute('data-of', JSON.stringify({ contractId: U })));
        expect(here()).toBe(`/?view=marketplace&counterparty=${U}`);
    });

    it('A listing is its own record page; the address keeps the listing, nothing is corrected, and Listings is not drawn under it', async () => {
        setUrl(`/?view=marketplace&listing=${U}`);
        const before = window.history.length;
        mount();
        await waitFor(() => expect(screen.getByTestId('record-listing')).toHaveAttribute('data-id', U));
        expect(here()).toBe(`/?view=marketplace&listing=${U}`);
        expect(screen.queryByTestId('body-listings')).toBeNull();
        expect(document.querySelector('[data-marketplace-record="listing"]')).not.toBeNull();
        expect(window.history.length).toBe(before);
    });

    it('A listing for a viewer who may not open the Marketplace opens nothing of it', async () => {
        gate.on = false;
        setUrl(`/?view=marketplace&listing=${U}`);
        mount();
        await act(async () => undefined);
        expect(screen.queryByTestId('record-listing')).toBeNull();
    });
});

describe('moving, Back and the old ways in', () => {
    it('walking in is ONE entry at the landing; Back leaves the Marketplace', async () => {
        mount();
        await click('go-dashboard');
        const before = window.history.length;
        await click('go-marketplace');
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(window.history.length).toBe(before + 1);
        await back();
        await waitFor(() => expect(where()?.startsWith('dashboard')).toBe(true));
    });

    it('a bell row naming a page opens it; one naming an old tab opens its new page', async () => {
        mount();
        await click('link-contracts');
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=contracts'));
        await click('link-old-profile');
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=record'));
        expect(screen.getByTestId('body-record')).toBeInTheDocument();
    });

    it('⌘K\'s List something opens Listings, then the form; the address never carries it', async () => {
        mount();
        await click('act-list');
        await waitFor(() => expect(screen.getByTestId('body-listings')).toHaveAttribute('data-creating', 'yes'));
        expect(here()).toBe('/?view=marketplace&page=listings');
    });

    it('a viewer who may not list is never handed the form', async () => {
        gate.perms = new Set(['marketplace:view', 'marketplace:contract']);
        mount();
        await click('act-list');
        await waitFor(() => expect(here()).toBe('/?view=marketplace&page=listings'));
        expect(screen.getByTestId('body-listings')).toHaveAttribute('data-creating', 'no');
    });
});
