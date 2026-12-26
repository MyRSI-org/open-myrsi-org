import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// Admin › Modules' Marketplace row and Marketplace off in the nav.
// =============================================================================
// The row: four switches, each stating what it commits the org to; org selling is never greyed for want of Finances or an
// account: turning it on asks the server, and the server's refusal is said in its words under the switch, which stays off.
// The account picker lists the treasury's active accounts for a viewer who may read them, and saves the default account.
// Marketplace off: the navigation keeps only My contracts and Reports, and only while live work remains (read only while
// it is off), and a party still reaches a live contract the server keeps open. Driven through the real NavigationProvider,
// the real live-work provider and the Marketplace shell; the pages are stand-ins.

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    client: false,
    features: {} as Record<string, Record<string, unknown> | undefined>,
    rpc: vi.fn(),
    updateOrgFeatures: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', roleId: h.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: h.features, clientRoleId: 1 }, rpcAction: h.rpc, isFetching: {} }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ updateOrgFeatures: h.updateOrgFeatures }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../components/views/marketplace/listings/ListingsPage', () => ({ default: () => <div data-testid="body-listings" /> }));
vi.mock('../components/views/marketplace/listings/ListingPage', () => ({ default: ({ id }: { id: string }) => <div data-testid="record-listing" data-id={id} /> }));
vi.mock('../components/views/marketplace/contracts/ContractsPage', () => ({ default: () => <div data-testid="body-contracts" /> }));
vi.mock('../components/views/marketplace/contracts/ContractPage', () => ({ default: ({ id }: { id: string }) => <div data-testid="record-contract" data-id={id} /> }));
vi.mock('../components/views/marketplace/record/TradingRecordPage', () => ({ default: ({ reportsOnly }: { reportsOnly?: boolean }) => <div data-testid="body-record" data-reports-only={String(reportsOnly === true)} /> }));
vi.mock('../components/views/marketplace/record/TraderRecordPage', () => ({ default: () => <div data-testid="record-trader" /> }));
vi.mock('../components/views/marketplace/org/OrgTradesPage', () => ({ default: () => <div data-testid="body-org" /> }));
vi.mock('../components/views/marketplace/desk/ReportDeskPage', () => ({ default: () => <div data-testid="body-reports" /> }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { MarketplaceLiveWorkProvider } from '../contexts/MarketplaceLiveWorkContext';
import { MARKETPLACE_WORDS } from '../lib/marketplace';
import { canOpenView } from '../lib/viewGates';
import { heldOnMarketplace, liveWorkAsks, liveWorkFacts } from '../lib/marketplaceLiveWork';
import { MARKETPLACE_NAV, marketplacePagePermitted, visibleActions } from '../lib/moduleNav';
import type { ViewGateContext } from '../lib/navManifest';

const MarketplaceSwitches = (await import('../components/views/admin/console/modules/MarketplaceSwitches')).default;
const MarketplaceShell = (await import('../components/views/marketplace/shell/MarketplaceShell')).default;

const MEMBER = ['marketplace:view', 'marketplace:list', 'marketplace:contract'];
const OFFICER = [...MEMBER, 'marketplace:sell_as_org', 'marketplace:admin'];
const ADMIN = ['admin:config:features'];
const CONTRACT = 'c0000000-0000-4000-8000-0000000000c1';

beforeEach(() => {
    h.perms = new Set(ADMIN);
    h.client = false;
    h.features = { marketplace: { enabled: true } };
    h.rpc.mockReset();
    h.updateOrgFeatures.mockReset();
    h.addToast.mockReset();
});

// ── The row ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const switchOf = (name: string) => screen.getByRole('switch', { name });
const confirmOn = async () => {
    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Turn on/ })); });
};
const mountRow = () => render(<MarketplaceSwitches features={h.features} canChange />);

describe("Admin › Modules: the Marketplace's switches, each stating what it commits the org to", () => {
    it('draws the two switches in 1l\'s order, then Clients\' access; org selling says it commits org assets', () => {
        mountRow();
        expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
            'Accept part-trade in goods', 'The org can trade as itself', 'Can clients use the marketplace?',
        ]);
        expect(screen.getAllByRole('switch')).toHaveLength(3);
        expect(within(screen.getByRole('region', { name: 'The org can trade as itself' })).getByText(/^This commits org assets\./)).toBeInTheDocument();
    });

    it('without Finances, org selling is offered (never greyed); turning it on asks the server, and its refusal is said in its words', async () => {
        h.updateOrgFeatures.mockRejectedValue(new Error(MARKETPLACE_WORDS.SELLING_NEEDS_FINANCES.words));
        mountRow();
        const sw = switchOf('The org can trade as itself');
        expect(sw).not.toBeDisabled();
        expect(sw).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(sw);
        await confirmOn();
        expect(h.updateOrgFeatures).toHaveBeenCalledWith({ marketplace: { org_selling: true } });
        expect(await screen.findByTestId('switch-refusal-org_selling')).toHaveTextContent(MARKETPLACE_WORDS.SELLING_NEEDS_FINANCES.words);
        expect(switchOf('The org can trade as itself')).toHaveAttribute('aria-checked', 'false');
    });

    it('without an account, the same: the server\'s words, and the row says no account is chosen to a viewer who cannot pick one', async () => {
        h.features = { marketplace: { enabled: true }, finances: { enabled: true } };
        h.updateOrgFeatures.mockRejectedValue(new Error(MARKETPLACE_WORDS.SELLING_NEEDS_ACCOUNT.words));
        mountRow();
        expect(screen.getByTestId('sales-account-line')).toHaveTextContent("No treasury account is chosen for the org's sales.");
        expect(screen.queryByTestId('sales-account-pick')).toBeNull();
        fireEvent.click(switchOf('The org can trade as itself'));
        await confirmOn();
        expect(await screen.findByTestId('switch-refusal-org_selling')).toHaveTextContent(MARKETPLACE_WORDS.SELLING_NEEDS_ACCOUNT.words);
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a viewer who may read the treasury picks the account from the active ones, saved as the default', async () => {
        h.perms = new Set([...ADMIN, 'finance:view']);
        h.features = { marketplace: { enabled: true }, finances: { enabled: true } };
        h.rpc.mockImplementation(async (action: string) => {
            if (action !== 'finance:list_accounts') throw new Error(`unexpected ${action}`);
            return [{ id: 7, name: 'Trade float', isActive: true }, { id: 8, name: 'Old reserve', isActive: false }];
        });
        h.updateOrgFeatures.mockResolvedValue(undefined);
        mountRow();
        const pick = await screen.findByTestId('sales-account-pick');
        expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose an account', 'Trade float']);
        await act(async () => { fireEvent.change(pick, { target: { value: '7' } }); });
        expect(h.updateOrgFeatures).toHaveBeenCalledWith({ marketplace: { default_account_id: 7 } });
    });

    it('org selling shows whether it is in effect: its flag kept while Finances is off reads off, and the row says why', () => {
        h.features = { marketplace: { enabled: true, org_selling: true, default_account_id: 7 } };
        const { unmount } = mountRow();
        expect(switchOf('The org can trade as itself')).toHaveAttribute('aria-checked', 'false');
        expect(screen.getByTestId('org-selling-held')).toHaveTextContent('Finances is off, so the org is not trading as itself.');
        unmount();
        h.features = { marketplace: { enabled: true, org_selling: true, default_account_id: 7 }, finances: { enabled: true } };
        mountRow();
        expect(switchOf('The org can trade as itself')).toHaveAttribute('aria-checked', 'true');
        expect(screen.queryByTestId('org-selling-held')).toBeNull();
    });
});

// ── Marketplace off: only the live work ────────────────────────────────────────────────────────────────────────────

const ctxOf = (marketplace?: ViewGateContext['marketplace']): ViewGateContext => ({
    hasPermission: (p) => h.perms.has(p), isClient: h.client, features: h.features as ViewGateContext['features'], governmentsEnabled: false,
    ...(marketplace ? { marketplace } : {}),
});
const offeredPages = (ctx: ViewGateContext) => MARKETPLACE_NAV.sections.flatMap((s) => s.pages).filter((p) => p.gate(ctx)).map((p) => p.key);

describe('Marketplace off: the navigation keeps My contracts and Reports, only while live work remains', () => {
    beforeEach(() => {
        h.perms = new Set(OFFICER);
        h.features = { marketplace: { enabled: false } };
    });

    it('offers only the pages the live work needs, never one that starts work, and nothing once it is done or not known', () => {
        expect(offeredPages(ctxOf({ liveContracts: true, waitingReports: true }))).toEqual(['contracts', 'reports']);
        expect(canOpenView('marketplace', ctxOf({ liveContracts: true, waitingReports: false }))).toBe(true);
        expect(offeredPages(ctxOf({ liveContracts: true, waitingReports: false }))).toEqual(['contracts']);
        expect(offeredPages(ctxOf({ liveContracts: false, waitingReports: true }))).toEqual(['reports']);
        expect(visibleActions(MARKETPLACE_NAV, ctxOf({ liveContracts: true, waitingReports: true }))).toEqual([]);
        for (const done of [{ liveContracts: false, waitingReports: false }, { liveContracts: null, waitingReports: null }, undefined]) {
            expect(canOpenView('marketplace', ctxOf(done))).toBe(false);
            expect(offeredPages(ctxOf(done))).toEqual([]);
        }
        // On, the facts are not asked and change nothing.
        h.features = { marketplace: { enabled: true } };
        expect(offeredPages(ctxOf())).toEqual(['listings', 'contracts', 'record', 'reports']);
        expect(marketplacePagePermitted('listings', ctxOf({ liveContracts: false, waitingReports: false }))).toBe(true);
    });

    it("a member's own reports are live work: the Trading record stays open while they have one, a Client too", () => {
        const has = (p: string) => OFFICER.includes(p);
        const asks = liveWorkAsks({ off: true, isClient: false, has });
        const own = asks.find((a) => a.kind === 'my_reports')!;
        expect(own).toMatchObject({ action: 'marketplace:my_reports', payload: {} });
        expect(liveWorkFacts([{ ask: own, raw: { reports: [{ reportId: 9 }], next: null } }])).toEqual({ liveContracts: null, waitingReports: null, myReports: true, failed: false });
        expect(liveWorkFacts([{ ask: own, raw: { reports: [], next: null } }]).myReports).toBe(false);
        expect(liveWorkFacts([{ ask: own, raw: null }])).toMatchObject({ myReports: null, failed: true });
        expect(offeredPages(ctxOf({ liveContracts: false, waitingReports: false, myReports: true }))).toEqual(['record']);
        expect(canOpenView('marketplace', ctxOf({ liveContracts: false, waitingReports: false, myReports: true }))).toBe(true);
        expect(offeredPages(ctxOf({ liveContracts: false, waitingReports: false, myReports: false }))).toEqual([]);
        h.client = true;
        h.perms = new Set(['marketplace:view', 'marketplace:contract']);
        h.features = { marketplace: { enabled: true, client_visible: false } };
        expect(liveWorkAsks({ off: true, isClient: true, has: (p) => h.perms.has(p) }).map((a) => a.kind)).toEqual(['contracts', 'my_reports']);
        expect(offeredPages(ctxOf({ liveContracts: false, waitingReports: false, myReports: true }))).toEqual(['record']);
    });

    it("a Client whose access is switched off keeps My contracts while a contract is under way, never the desk", () => {
        h.client = true;
        h.perms = new Set(['marketplace:view', 'marketplace:contract', 'marketplace:admin']);
        h.features = { marketplace: { enabled: true, client_visible: false } };
        expect(offeredPages(ctxOf({ liveContracts: true, waitingReports: true }))).toEqual(['contracts']);
    });

    it('asks only while off, on each read\'s own permission; a failed read says nothing rather than no', () => {
        const has = (p: string) => OFFICER.includes(p);
        expect(liveWorkAsks({ off: false, isClient: false, has })).toEqual([]);
        expect(liveWorkAsks({ off: true, isClient: false, has }).map((a) => [a.action, a.payload])).toEqual([
            ['marketplace:contracts', { scope: 'mine', band: 'live', limit: 1, counts: false }],
            ['marketplace:contracts', { scope: 'org', band: 'live', limit: 1, counts: false }],
            ['marketplace:report_desk', { status: 'waiting' }],
            ['marketplace:my_reports', {}],
        ]);
        expect(liveWorkAsks({ off: true, isClient: true, has }).map((a) => a.payload)).toEqual([{ scope: 'mine', band: 'live', limit: 1, counts: false }, {}]);
        const [mine, org, desk] = liveWorkAsks({ off: true, isClient: false, has });
        const empty = { rows: [], counts: { state: 'ok', data: { live: 0 } } };
        expect(liveWorkFacts([{ ask: mine, raw: empty }, { ask: org, raw: { rows: [], counts: { state: 'ok', data: { live: 2 } } } }, { ask: desk, raw: { reports: [] } }]))
            .toEqual({ liveContracts: true, waitingReports: false, myReports: null, failed: false });
        expect(liveWorkFacts([{ ask: mine, raw: empty }, { ask: org, raw: null }, { ask: desk, raw: null }])).toEqual({ liveContracts: null, waitingReports: null, myReports: null, failed: true });
    });

    it('a read that fails holds a viewer already on the Marketplace (never sent home on a "not known"), though the nav offers nothing', () => {
        const [mine, , desk] = liveWorkAsks({ off: true, isClient: false, has: (p) => OFFICER.includes(p) });
        const facts = liveWorkFacts([{ ask: mine, raw: null }, { ask: desk, raw: { reports: [] } }]);
        expect(facts).toEqual({ liveContracts: null, waitingReports: false, myReports: null, failed: true });
        expect(canOpenView('marketplace', ctxOf(facts))).toBe(false);
        expect(heldOnMarketplace(facts)).toBe(true);
        expect(heldOnMarketplace({ liveContracts: null, waitingReports: null, reading: true })).toBe(true);
        // Every read answered: nothing holds the viewer, and the gate alone decides.
        expect(heldOnMarketplace(liveWorkFacts([{ ask: mine, raw: { rows: [], counts: { state: 'ok', data: { live: 0 } } } }, { ask: desk, raw: { reports: [] } }]))).toBe(false);
        expect(heldOnMarketplace(undefined)).toBe(false);
    });

    const Boot = ({ record }: { record: boolean }) => {
        const nav = useNavigation();
        React.useEffect(() => {
            if (record) nav.openMarketplace(null, { record: { kind: 'contract', id: CONTRACT } });
            else nav.setActiveView('marketplace');
        }, []); // eslint-disable-line react-hooks/exhaustive-deps
        return null;
    };
    const Shell = () => (useNavigation().activeView === 'marketplace' ? <MarketplaceShell /> : null);
    const mountShell = (record: boolean) => render(
        <MarketplaceLiveWorkProvider><NavigationProvider><Boot record={record} /><Shell /></NavigationProvider></MarketplaceLiveWorkProvider>,
    );
    const answer = (live: { mine: number; org: number; reports: number; own?: number }) => h.rpc.mockImplementation(async (action: string, p: { scope?: string }) => {
        if (action === 'marketplace:contracts') {
            const n = p.scope === 'org' ? live.org : live.mine;
            return { rows: [], counts: { state: 'ok', data: { offered: 0, live: n, completed: 0, cancelled: 0 } } };
        }
        if (action === 'marketplace:report_desk') return { reports: Array.from({ length: live.reports }, (_, i) => ({ reportId: i + 1 })), next: null };
        if (action === 'marketplace:my_reports') return { reports: Array.from({ length: live.own ?? 0 }, (_, i) => ({ reportId: i + 1 })), next: null };
        throw new Error(`unexpected ${action}`);
    });

    it('a party reaches a live contract the server keeps open, its page beside My contracts and Reports alone', async () => {
        answer({ mine: 1, org: 0, reports: 1 });
        mountShell(true);
        expect(await screen.findByTestId('record-contract')).toHaveAttribute('data-id', CONTRACT);
        expect(screen.queryByTestId('marketplace-refused')).toBeNull();
        expect(h.rpc.mock.calls.map((c) => c[0]).sort()).toEqual(['marketplace:contracts', 'marketplace:contracts', 'marketplace:my_reports', 'marketplace:report_desk']);
    });

    it('the bare view lands on My contracts with Reports beside it, and Listings is gone', async () => {
        answer({ mine: 0, org: 3, reports: 1 });
        mountShell(false);
        await waitFor(() => expect(document.querySelector('[data-marketplace-page]')?.getAttribute('data-marketplace-page')).toBe('contracts'));
        expect(screen.getByTestId('body-contracts')).toBeInTheDocument();
        expect(screen.queryByText('Listings')).toBeNull();
        expect(screen.getAllByText('Oversight').length).toBeGreaterThan(0);
        expect(screen.queryByText('Trading record')).toBeNull();
    });

    it('a read that fails says Unavailable with Try again, which reads again and opens the live work', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('down'); });
        mountShell(false);
        const unavailable = await screen.findByTestId('marketplace-live-work-unavailable');
        expect(unavailable).toHaveTextContent("Couldn't read your Marketplace work.");
        expect(screen.queryByTestId('marketplace-refused')).toBeNull();
        answer({ mine: 1, org: 0, reports: 0 });
        h.rpc.mockClear();
        await act(async () => { fireEvent.click(within(unavailable).getByRole('button', { name: 'Try again' })); });
        expect(await screen.findByTestId('body-contracts')).toBeInTheDocument();
        expect(h.rpc.mock.calls.map((c) => c[0]).sort()).toEqual(['marketplace:contracts', 'marketplace:contracts', 'marketplace:my_reports', 'marketplace:report_desk']);
    });

    it("a decided report's notice opens the member's own reports while the Marketplace is off", async () => {
        h.perms = new Set(MEMBER);
        answer({ mine: 0, org: 0, reports: 0, own: 1 });
        mountShell(false);
        await waitFor(() => expect(document.querySelector('[data-marketplace-page]')?.getAttribute('data-marketplace-page')).toBe('record'));
        expect(screen.getByTestId('body-record')).toHaveAttribute('data-reports-only', 'true');
        expect(screen.queryByTestId('marketplace-refused')).toBeNull();
        expect(screen.queryByText('Listings')).toBeNull();
    });

    it('with no live work left the Marketplace is refused; nothing is read while it is on', async () => {
        answer({ mine: 0, org: 0, reports: 0 });
        mountShell(false);
        expect(await screen.findByTestId('marketplace-refused')).toBeInTheDocument();
        h.rpc.mockClear();
        h.features = { marketplace: { enabled: true } };
        h.perms = new Set(MEMBER);
        mountShell(false);
        expect(await screen.findByTestId('body-listings')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
    });
});
