import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useMarketplaceLiveWorkRetry } from '../../../../contexts/MarketplaceLiveWorkContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { MARKETPLACE_RECORD_PAGE, MARKETPLACE_VIEW, formatAddress, type MarketplacePage } from '../../../../lib/addressable';
import { MARKETPLACE_NAV, marketplacePageOfDef, visibleActions, visibleSections, type MarketplaceAct } from '../../../../lib/moduleNav';
import { marketplaceOnForViewer } from '../../../../lib/navManifest';
import { ActionButton, ModuleHeader, PageBar, TabStrip, type ModuleSection } from '../../../shared/ui';
import { useScrollResetOn } from '../../../shared/ui/surface/useScrollResetOn';
import PageBody from '../../../shared/ui/surface/PageBody';
import ListingsPage from '../listings/ListingsPage';
import ListingPage from '../listings/ListingPage';
import ContractsPage from '../contracts/ContractsPage';
import ContractPage from '../contracts/ContractPage';
import TradingRecordPage from '../record/TradingRecordPage';
import TraderRecordPage from '../record/TraderRecordPage';
import OrgTradesPage from '../org/OrgTradesPage';
import ReportDeskPage from '../desk/ReportDeskPage';
import { MarketUnavailable } from '../shared/marketParts';
import { marketplaceRecordBuilt, resolveMarketplacePlace } from './marketplaceShellModel';

/**
 * The Marketplace, one view with pages (it left the tab modules). The header is the kit ModuleHeader, as the Academy's: the
 * store, "Marketplace" as the page's h1, and the sections this viewer may open (lib/moduleNav.ts MARKETPLACE_NAV: Market for
 * anyone who may open the view, a Client too; For the org on marketplace:sell_as_org while the org trades as itself;
 * Oversight on marketplace:admin; hidden, never greyed). A section's pages are page tabs; a member has one section, so page
 * tabs only. The one verb is List something, on Listings, for a viewer holding marketplace:list.
 *
 * Every page has an address (`?view=marketplace&page=…`, lib/addressable.ts). The bare view is the viewer's landing
 * (Listings), never written itself: the shell names it, and that write carries the walk-in's push. A page this viewer cannot
 * open and an old tab word are corrected in place: replaced, never pushed. A listing (`&listing=`) is its own record page,
 * its address kept, and so is a contract (`&contract=`, the contract page beside My contracts) and another trader's Trading
 * record (`&seller=` a listing's, `&counterparty=` a contract's other side).
 *
 * No page or record mounts a v15 body.
 */
const MarketplaceShell: React.FC = () => {
    const { marketplacePage, marketplaceRecord, marketplaceAct, openMarketplace, replaceMarketplace, clearMarketplaceAct } = useNavigation();
    const gate = useViewGateContext();
    const retryLiveWork = useMarketplaceLiveWorkRetry();
    const sections = useMemo(() => visibleSections(MARKETPLACE_NAV, gate), [gate]);
    const acts = useMemo(() => visibleActions(MARKETPLACE_NAV, gate), [gate]);
    const named: MarketplacePage | null = marketplaceRecord !== null ? MARKETPLACE_RECORD_PAGE[marketplaceRecord.kind] : marketplacePage;
    const place = resolveMarketplacePlace(sections, named);
    const page = place?.page ?? null;
    // A record whose own page has landed (a listing, a contract) is drawn as that page, its address kept, while the viewer may open its
    // kind's page; any other record opens its kind's page.
    const onRecordPage = marketplaceRecord !== null && page === MARKETPLACE_RECORD_PAGE[marketplaceRecord.kind];
    const recordShown = onRecordPage && marketplaceRecordBuilt(marketplaceRecord);

    // Corrections, replaced in place: the landing named, a page this viewer cannot open, an old word, a record whose page
    // has not landed (its kind's page).
    useEffect(() => {
        if (page === null || recordShown) return;
        if (page !== marketplacePage || marketplaceRecord !== null) replaceMarketplace(page);
    }, [page, recordShown, marketplacePage, marketplaceRecord, replaceMarketplace]);

    // ⌘K's List something: it opens Listings, then the form, only for a viewer who may list; the name goes either way.
    const mayList = acts.some((a) => a.key === 'list');
    const [startCreating, setStartCreating] = useState(false);
    const [seenAct, setSeenAct] = useState<MarketplaceAct | null>(null);
    if (marketplaceAct !== seenAct) {
        setSeenAct(marketplaceAct);
        if (marketplaceAct === 'list' && mayList) setStartCreating(true);
    }
    useEffect(() => { if (marketplaceAct !== null) clearMarketplaceAct(); }, [marketplaceAct, clearMarketplaceAct]);
    const startTaken = useCallback(() => setStartCreating(false), [setStartCreating]);
    if (startCreating && page !== 'listings') setStartCreating(false);
    // The shell's scroller opens each page at its top, and a Back lands where the reader was (the body below is keyed the same).
    const scrollerRef = useRef<HTMLDivElement>(null);
    useScrollResetOn(scrollerRef, page === null ? null : `marketplace/${page}`);

    // While the Marketplace is off for the viewer and its live work is being read, nothing is refused yet.
    if ((place === null || page === null) && gate.marketplace?.reading === true) {
        return <div className="h-full bg-ground" data-testid="marketplace-view" aria-busy="true" />;
    }
    // ...and when a read failed, the viewer is held here (never sent home on a "not known") and offered Try again.
    if ((place === null || page === null) && gate.marketplace?.failed === true) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="marketplace-view">
                <PageBar icon={MARKETPLACE_NAV.icon} crumbs={[{ label: MARKETPLACE_NAV.label }]} />
                <div className="px-4 py-10 sm:px-6">
                    <div className="rounded-[11px] border border-line bg-panel">
                        <MarketUnavailable what="your Marketplace work" onRetry={retryLiveWork ?? undefined} data-testid="marketplace-live-work-unavailable" />
                    </div>
                </div>
            </div>
        );
    }
    if (place === null || page === null) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="marketplace-view">
                <PageBar icon={MARKETPLACE_NAV.icon} crumbs={[{ label: MARKETPLACE_NAV.label }]} />
                <p className="px-4 py-14 sm:px-6 text-[15px] font-semibold text-ink" data-testid="marketplace-refused">{"You don't have access to the Marketplace."}</p>
            </div>
        );
    }

    // A record page: the kit PageBar, crumbs only, drawn by the record's own screen.
    if (recordShown && marketplaceRecord !== null) {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="marketplace-view" data-marketplace-record={marketplaceRecord.kind}>
                {marketplaceRecord.kind === 'listing' && <ListingPage key={marketplaceRecord.id} id={marketplaceRecord.id} />}
                {marketplaceRecord.kind === 'contract' && <ContractPage key={marketplaceRecord.id} id={marketplaceRecord.id} />}
                {(marketplaceRecord.kind === 'seller' || marketplaceRecord.kind === 'counterparty') && (
                    <TraderRecordPage key={`${marketplaceRecord.kind}-${marketplaceRecord.id}`} through={marketplaceRecord.kind} id={marketplaceRecord.id} />
                )}
            </div>
        );
    }

    const pageLabel = place.section.pages.find((p) => marketplacePageOfDef(p) === page)?.label ?? MARKETPLACE_NAV.label;
    const items: ModuleSection[] = sections.map((s) => {
        const first = marketplacePageOfDef(s.pages[0]) ?? 'listings';
        return {
            // A lone section draws no row: the header names it beside the title, so it names the page open.
            key: s.key, label: sections.length === 1 ? pageLabel : s.label, icon: s.icon, purpose: s.purpose,
            current: s.key === place.section.key,
            onSelect: () => openMarketplace(first),
            href: formatAddress('/', { view: MARKETPLACE_VIEW, marketplacePage: first }),
        };
    });
    const pageTabs = place.section.pages.length > 1
        ? place.section.pages.map((p) => ({ key: marketplacePageOfDef(p) ?? 'listings', label: p.label }))
        : null;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="marketplace-view" data-marketplace-page={page}>
            <ModuleHeader
                icon={MARKETPLACE_NAV.icon}
                title={MARKETPLACE_NAV.label}
                sectionsLabel={MARKETPLACE_NAV.label}
                sections={items}
                actions={page === 'listings' && mayList ? (
                    <ActionButton variant="primary" size="md" className="max-md:min-h-11" data-testid="marketplace-list-something" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} onClick={() => setStartCreating(true)}>
                        New listing
                    </ActionButton>
                ) : undefined}
            />

            <div ref={scrollerRef} className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar px-4 py-4 md:px-8 md:py-5" data-shell-scroller="">
                <PageBody gutter={false}>
                    {pageTabs && <TabStrip items={pageTabs} value={page} onChange={(k) => openMarketplace(k as MarketplacePage)} className="mb-5" aria-label={`${place.section.label} pages`} />}
                    <div key={page} className="animate-rise" data-marketplace-mounted={page}>
                        {page === 'listings' && (
                            <ListingsPage creating={startCreating} onCreatingDone={startTaken} />
                        )}
                        {page === 'contracts' && <ContractsPage />}
                        {page === 'record' && <TradingRecordPage reportsOnly={!marketplaceOnForViewer(gate)} />}
                        {page === 'org' && <OrgTradesPage />}
                        {page === 'reports' && <ReportDeskPage />}
                    </div>
                </PageBody>
            </div>
        </div>
    );
};

export default MarketplaceShell;
