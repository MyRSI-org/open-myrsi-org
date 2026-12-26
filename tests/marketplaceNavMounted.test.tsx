import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within } from '@testing-library/react';

// =============================================================================
// The vision rule on the Marketplace's one navigation: every entry opens a mounted body, and every v15 tab stays reachable.
// Driven through the real NavigationProvider and the Marketplace shell.
// =============================================================================

const { gate } = vi.hoisted(() => ({ gate: { perms: new Set<string>(), client: false, clientsSee: true, selling: false } }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...gate.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: { marketplace: { enabled: true, client_visible: gate.clientsSee, org_selling: gate.selling }, finances: { enabled: true } }, clientRoleId: 1 },
        isFetching: {},
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../components/views/marketplace/listings/ListingsPage', () => ({
    default: ({ creating }: { creating: boolean }) => <div data-testid="body-listings" data-creating={creating ? 'yes' : 'no'} />,
}));
vi.mock('../components/views/marketplace/listings/ListingPage', () => ({
    default: ({ id }: { id: string }) => <div data-testid="record-listing" data-id={id} />,
}));
vi.mock('../components/views/marketplace/contracts/ContractsPage', () => ({ default: () => <div data-testid="body-contracts" /> }));
vi.mock('../components/views/marketplace/contracts/ContractPage', () => ({
    default: ({ id }: { id: string }) => <div data-testid="record-contract" data-id={id} />,
}));
vi.mock('../components/views/marketplace/record/TradingRecordPage', () => ({ default: () => <div data-testid="body-record" /> }));
vi.mock('../components/views/marketplace/org/OrgTradesPage', () => ({ default: () => <div data-testid="body-org" /> }));
vi.mock('../components/views/marketplace/desk/ReportDeskPage', () => ({ default: () => <div data-testid="body-reports" /> }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { LEGACY_MARKETPLACE_TABS, MARKETPLACE_PAGES, type MarketplacePage } from '../lib/addressable';
import { MARKETPLACE_PAGES_MOUNTED } from '../lib/moduleNav';
import { MARKETPLACE_PAGES_BUILT, marketplaceRecordBuilt } from '../components/views/marketplace/shell/marketplaceShellModel';

const MarketplaceShell = (await import('../components/views/marketplace/shell/MarketplaceShell')).default;

function Probe() {
    const nav = useNavigation();
    return <div>{MARKETPLACE_PAGES.map((p) => <button key={p} type="button" onClick={() => nav.openMarketplace(p)}>{`open-${p}`}</button>)}</div>;
}
function Shell() {
    const { activeView } = useNavigation();
    return activeView === 'marketplace' ? <MarketplaceShell /> : null;
}
function Boot() {
    const nav = useNavigation();
    React.useEffect(() => { nav.setActiveView('marketplace'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
}
const mount = () => render(<NavigationProvider><Boot /><Probe /><Shell /></NavigationProvider>);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const shownPage = () => document.querySelector('[data-marketplace-page]')?.getAttribute('data-marketplace-page');
const bodies = () => Array.from(document.querySelectorAll('[data-testid^="body-"]')).map((b) => b.getAttribute('data-testid')!.slice('body-'.length));
const sectionRow = () => document.querySelector('[data-module-sections]') as HTMLElement | null;
const pageTabs = () => within(screen.getByRole('tablist', { name: 'Market pages' })).getAllByRole('tab').map((t) => t.textContent?.trim());

const MEMBER = ['marketplace:view', 'marketplace:list', 'marketplace:contract'];
const OFFICER = [...MEMBER, 'marketplace:sell_as_org', 'marketplace:admin'];

beforeEach(() => {
    gate.perms = new Set(MEMBER);
    gate.client = false;
    gate.clientsSee = true;
    gate.selling = false;
});

describe('the model: no page offered without a body, no v15 tab without a page', () => {
    it('every v15 tab reads as exactly one page, which mounts it or its v16 screen; the navigation offers exactly the pages with a body', () => {
        // v15's bodies are retired, so every v15 tab reads as a page whose v16 screen has landed.
        for (const [tab, page] of Object.entries(LEGACY_MARKETPLACE_TABS)) expect(MARKETPLACE_PAGES_BUILT.has(page), tab).toBe(true);
        // The three Market pages are built (the board's, contracts' and profile's places); a listing and a contract are
        // each their own record page. No page mounts a v15 body any more.
        expect([...MARKETPLACE_PAGES_BUILT].sort()).toEqual(['contracts', 'listings', 'org', 'record', 'reports']);
        expect(marketplaceRecordBuilt({ kind: 'listing', id: 'x' })).toBe(true);
        expect(marketplaceRecordBuilt({ kind: 'contract', id: 'x' })).toBe(true);
        for (const page of MARKETPLACE_PAGES) expect(MARKETPLACE_PAGES_MOUNTED.has(page), page).toBe(MARKETPLACE_PAGES_BUILT.has(page));
    });
});

describe('every entry opens a mounted body', () => {
    it('for each hat, each page it may open draws its v15 body or its v16 screen, and every v15 tab is reached', async () => {
        const seen = new Set<string>();
        const tabOf = (page: MarketplacePage) => Object.entries(LEGACY_MARKETPLACE_TABS).find(([, p]) => p === page)?.[0];
        for (const [perms, client] of [[MEMBER, false], [['marketplace:view', 'marketplace:contract'], true], [OFFICER, false]] as Array<[string[], boolean]>) {
            gate.perms = new Set(perms);
            gate.client = client;
            gate.selling = true;
            const r = mount();
            for (const page of ['listings', 'contracts', 'record'] as MarketplacePage[]) {
                await click(screen.getByText(`open-${page}`));
                expect(shownPage(), `${perms.join(',')} ${page}`).toBe(page);
                const drawn = bodies();
                expect(drawn, `${perms.join(',')} ${page}`).toEqual([page]);
                // A v15 tab is reached by its v15 body, or by the v16 screen of the page it became.
                const tab = tabOf(page);
                if (drawn.length === 1 && tab !== undefined && (drawn[0] === tab || drawn[0] === page)) seen.add(tab);
            }
            // Org trades and Reports open their screens for an officer while the org sells; a member and a Client are
            // not offered them, so asking lands on Listings with its body.
            for (const page of ['org', 'reports'] as MarketplacePage[]) {
                await click(screen.getByText(`open-${page}`));
                const offered = perms === OFFICER && !client;
                expect(shownPage(), `${perms.join(',')} ${page}`).toBe(offered ? page : 'listings');
                expect(bodies()).toEqual([offered ? page : 'listings']);
            }
            r.unmount();
        }
        expect([...seen].sort()).toEqual(Object.keys(LEGACY_MARKETPLACE_TABS).sort());
    });

    it('a member: one section, so no section row, its three pages as page tabs; the landing is Listings, nothing greyed', async () => {
        mount();
        await act(async () => undefined);
        expect(screen.getByRole('heading', { level: 1, name: 'Marketplace' })).toBeInTheDocument();
        expect(sectionRow()).toBeNull();
        expect(pageTabs()).toEqual(['Listings', 'My contracts', 'Trading record']);
        expect(shownPage()).toBe('listings');
        expect(bodies()).toEqual(['listings']);
        expect(document.querySelector('[role="tablist"] [disabled], [role="tablist"] [aria-disabled="true"]')).toBeNull();
        // The scroller carries the house gutter; inside it the body keeps to the one module cap.
        const capped = (document.querySelector('[data-shell-scroller]') as HTMLElement).firstElementChild as HTMLElement;
        expect(capped).toHaveAttribute('data-page-body', 'default');
        expect(capped).toHaveClass('mx-auto', 'max-w-[1480px]');
        expect(document.querySelector('[data-shell-scroller]')).toHaveClass('px-4', 'md:px-8');
    });

    it('List something is Listings\' one verb, for a viewer who may list; it opens the form on Listings; without marketplace:list it is not drawn', async () => {
        mount();
        await act(async () => undefined);
        expect(screen.getByTestId('body-listings')).toHaveAttribute('data-creating', 'no');
        await click(screen.getByRole('button', { name: /List something/ }));
        expect(screen.getByTestId('body-listings')).toHaveAttribute('data-creating', 'yes');
        await click(screen.getByRole('tab', { name: 'My contracts' }));
        expect(screen.queryByRole('button', { name: /List something/ })).toBeNull();
        expect(bodies()).toEqual(['contracts']);
    });

    it('a viewer without marketplace:list or marketplace:contract: no List something, no My contracts tab; asking for it lands on Listings', async () => {
        gate.perms = new Set(['marketplace:view']);
        mount();
        await act(async () => undefined);
        expect(screen.queryByRole('button', { name: /List something/ })).toBeNull();
        expect(screen.getByTestId('body-listings')).toHaveAttribute('data-creating', 'no');
        expect(pageTabs()).toEqual(['Listings', 'Trading record']);
        await click(screen.getByText('open-contracts'));
        expect(shownPage()).toBe('listings');
    });

    it('a Client while the org hides the Marketplace from Clients is refused, and no body is mounted', async () => {
        gate.perms = new Set(OFFICER);
        gate.client = true;
        gate.clientsSee = false;
        mount();
        await act(async () => undefined);
        expect(screen.getByTestId('marketplace-refused')).toBeInTheDocument();
        expect(bodies()).toEqual([]);
    });
});
