import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { switchOn } from '../../../../lib/modules';
import type { ShelfCounts, ShelfCursor, ShelfRow } from '../../../../lib/marketplaceReads';
import type { MarketplaceCategory } from '../../../../types';
import { BackedBadge, FilterBar, Pager, RowTable, Segmented, useCursorPages, usePageSize, type Column } from '../../../shared/ui';
import { MarketSkeleton, MarketUnavailable, TraderMark } from '../shared/marketParts';
import { expiryWords, kindWord, listingGlyph, listingTypeWord, priceWords, quantityWords } from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import { usePersistentState } from '../../../../hooks/usePersistentState';
import { compactColumns } from './compactColumns';
import ListSomethingDialog from './ListSomethingDialog';
import {
    BACKED_FACET_WORDS, NO_SHELF_FILTER, SHELF_SIZES, SHELF_SORT_OPTIONS, SHELF_SORT_ORDER_WORDS, isBacked, isListingType, isShelfFiltered, landShelfPage, sellerOptions,
    shelfCategoryOptions, shelfFilterFor, shelfPayload, shelfSearchProblem, shelfTotal, typeOptions, type SellerChoice, type ShelfFilter,
} from './shelfModel';
import { LISTING_BACKED, SHELF_QUERY_MAX } from '../../../../lib/marketplace';

/**
 * Our org's listings, the allied orgs' whose trade term to us is in force, the platform's while we trade beyond. The kit
 * FilterBar (the search first; who is selling as the counted quick row, From the org · Members · Allied · Platform; what kind
 * of listing, the category and its subtree, what backs it and, while the org takes part-trade, Accepts barter as facets;
 * Sorted, newest or ending soon, in the view slot), the kit RowTable (What · Seller · Quantity · Price, the unit over the
 * total · Where · Backed by) and the kit Pager on the server's keyset. Every filter runs in SQL, so the counts are exact and
 * a count is drawn only where the read counted that list (shelfModel.ts). A skeleton before page 1 lands, Unavailable in
 * words with Try again when it could not be read, "none" only on a read that succeeded. A row opens its listing. Detailed or
 * Compact, beside Sorted, is how the same rows are drawn: Compact is one line a listing (compactColumns.tsx), remembered on
 * this device; it is no filter, so Clear all leaves it and nothing is read again.
 */
const SEARCH_DELAY_MS = 300;
const SELLER_ICONS: Readonly<Record<SellerChoice, string | undefined>> = Object.freeze({
    all: undefined, org: 'fa-building', members: 'fa-user', allied: 'fa-handshake-angle', platform: 'fa-globe',
});
const countsBase = (f: ShelfFilter) => `${f.q.trim()}|${f.categoryId ?? ''}|${f.backed ?? ''}|${f.barter}`;
const BARTER_YES = 'yes';

type RowsView = 'detailed' | 'compact';
const ROWS_VIEW_KEY = 'myrsi.marketplace.rows.v1';
const toRowsView = (v: string): RowsView => (v === 'compact' ? 'compact' : 'detailed');
const ROWS_VIEW_STORE = { serialize: (v: RowsView): string => v, deserialize: toRowsView };

export default function ListingsPage({ creating, onCreatingDone }: { creating: boolean; onCreatingDone: () => void }) {
    const { rpcAction, orgMeta } = useData();
    const { openMarketplace } = useNavActions();
    const ownOrgName = useOwnOrgName();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();
    const barterOn = switchOn(orgMeta?.features, 'marketplace', 'barter_enabled');

    const [picked, setPicked] = useState<ShelfFilter>(NO_SHELF_FILTER);
    // The switch going off takes a set Accepts barter with its facet, so no hidden filter narrows the rows.
    const filter = useMemo(() => shelfFilterFor(picked, barterOn), [picked, barterOn]);
    const [typed, setTyped] = useState('');
    const typedProblem = shelfSearchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setPicked((f) => (f.q === typed ? f : { ...f, q: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    // The categories name a row's kind of goods and feed the Category facet; a read that fails leaves the facet out and the
    // rows say the kind instead (the list itself never depends on it).
    const [categories, setCategories] = useState<MarketplaceCategory[] | null>(null);
    useEffect(() => {
        let gone = false;
        rpcAction('marketplace:get_categories', {}).then(
            (rows: unknown) => { if (!gone) setCategories(Array.isArray(rows) ? rows as MarketplaceCategory[] : null); },
            () => { if (!gone) setCategories(null); },
        );
        return () => { gone = true; };
    }, [rpcAction]);
    const categoryName = useMemo(() => new Map((categories ?? []).map((c) => [c.id, c.name] as const)), [categories]);
    const pickable = useMemo(() => shelfCategoryOptions(categories ?? []), [categories]);

    const [rowsView, setRowsView] = usePersistentState<RowsView>(ROWS_VIEW_KEY, 'detailed', ROWS_VIEW_STORE);
    const [size, setSize] = usePageSize('marketplace-listings', SHELF_SIZES);
    const queryKey = `${JSON.stringify(filter)}|${size}`;
    // The counts ride every page, read under the search, the category, the backing and barter (never the chips, the sort,
    // the size or the cursor), so they are this list's only while those are the ones they were read under.
    const base = countsBase(filter);
    const [counted, setCounted] = useState<{ base: string; counts: ShelfCounts } | null>(null);
    const load = useCallback(async (cursor: ShelfCursor | null) => {
        const page = landShelfPage(await rpcAction('marketplace:shelf', shelfPayload(filter, size, cursor)));
        if (!page) throw new Error('marketplace:shelf: not the read');
        setCounted({ base: countsBase(filter), counts: page.counts });
        return { rows: page.rows, next: page.next };
    }, [rpcAction, filter, size]);
    const pages = useCursorPages<ShelfRow, ShelfCursor>(load, queryKey);
    const counts = counted !== null && counted.base === base ? counted.counts : null;

    const rows = pages.rows;
    const failedFirst = pages.status === 'error' && rows.length === 0;
    const filtered = isShelfFiltered(filter);
    const total = shelfTotal(counts, filter);
    const clearAll = () => { setTyped(''); setPicked((f) => ({ ...NO_SHELF_FILTER, sort: f.sort })); };
    const open = (row: ShelfRow) => openMarketplace(null, { record: { kind: 'listing', id: row.id } });

    const compact = rowsView === 'compact';
    const columns: Column<ShelfRow>[] = compact ? compactColumns({ ownOrgName, ending: filter.sort === 'ending' }) : [
        {
            key: 'what', header: 'Listing', width: 'minmax(0,1.6fr)', phone: true, inRegion: false,
            render: (r) => (
                <span className="flex min-w-0 items-center gap-[11px]">
                    <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-well">
                        <i className={`fa-solid ${r.backed === 'build' ? 'fa-hammer' : listingGlyph(r.kind)} text-[11px] ${r.backed === 'build' ? 'text-accent' : 'text-dim'}`} />
                    </span>
                    <span className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-[13px] font-semibold leading-tight text-ink" data-testid="listing-row-title">{r.title}</span>
                        <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono text-[10px] uppercase tracking-[0.04em] text-dim">
                                {`${(r.categoryId !== null ? categoryName.get(r.categoryId) : undefined) ?? kindWord(r.kind)} · ${listingTypeWord(r.listingType)}${filter.sort === 'ending' ? ` · ${expiryWords(r.expiresAt, Date.now())}` : ''}`}
                            </span>
                            <BackedBadge kind={r.backed} className="sm:hidden" />
                        </span>
                        {/* On a phone the Seller column is not drawn: who is selling rides here instead. */}
                        <span className="flex min-w-0 sm:hidden" data-testid="listing-row-seller">
                            <TraderMark face={r.seller} ownOrgName={ownOrgName} link="none" className="max-w-full" />
                        </span>
                    </span>
                </span>
            ),
        },
        { key: 'seller', header: 'Seller', width: 'minmax(0,0.9fr)', inRegion: false, render: (r) => <TraderMark face={r.seller} ownOrgName={ownOrgName} link="none" className="max-w-full" /> },
        {
            // Quantity and Where step aside below xl so the title keeps its width beside the sidebar.
            key: 'quantity', header: 'Quantity', width: '104px', numeric: true, hideBelow: 'xl', inRegion: false,
            render: (r) => <span className={r.quantity === null ? 'text-[11.5px] text-dim' : 'text-ink-2'}>{quantityWords(r.quantity, r.kind)}</span>,
        },
        {
            key: 'price', header: 'Price', width: '132px', numeric: true, phone: true, inRegion: false,
            render: (r) => {
                const p = priceWords(r.priceUec, r.priceType, r.totalUec);
                return (
                    <span className="flex flex-col items-end gap-1" data-testid="listing-row-price">
                        <span className="text-[12.5px] font-semibold text-ink">{p.unit}</span>
                        {p.under && <span className="text-[10px] uppercase tracking-[0.04em] text-dim">{p.under}</span>}
                    </span>
                );
            },
        },
        { key: 'where', header: 'Location', width: 'minmax(0,0.8fr)', hideBelow: 'xl', inRegion: false, render: (r) => <span className={r.location ? 'truncate font-mono text-[11px] text-mute' : 'text-[11.5px] text-dim'}>{r.location ?? 'Not set'}</span> },
        { key: 'backed', header: 'Source', width: '108px', align: 'end', inRegion: false, render: (r) => <BackedBadge kind={r.backed} /> },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="marketplace-listings">
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter listings"
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Title, description or commodity', label: 'Search listings',
                        maxLength: SHELF_QUERY_MAX, invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    quick={{
                        label: 'Seller',
                        options: sellerOptions(counts, filter).map((o) => ({ ...o, icon: SELLER_ICONS[o.key] })),
                        value: filter.seller,
                        defaultValue: 'all',
                        onChange: (k) => setPicked((f) => ({ ...f, seller: (['org', 'members', 'allied', 'platform'] as const).find((s) => s === k) ?? 'all' })),
                        tone: 'accent',
                    }}
                    facets={[
                        {
                            key: 'type', name: 'Type', icon: 'fa-tag', value: filter.type,
                            options: typeOptions(counts, filter),
                            onChange: (v: string | number | null) => setPicked((f) => ({ ...f, type: isListingType(v) ? v : null })),
                        },
                        ...(pickable.length > 0 ? [{
                            key: 'category', name: 'Category', icon: 'fa-layer-group', value: filter.categoryId,
                            options: pickable,
                            onChange: (v: string | number | null) => setPicked((f) => ({ ...f, categoryId: typeof v === 'number' ? v : null })),
                        }] : []),
                        {
                            key: 'backed', name: 'Source', icon: 'fa-warehouse', value: filter.backed,
                            options: LISTING_BACKED.map((b) => ({ value: b, label: BACKED_FACET_WORDS[b] })),
                            onChange: (v: string | number | null) => setPicked((f) => ({ ...f, backed: isBacked(v) ? v : null })),
                        },
                        ...(barterOn ? [{
                            key: 'barter', name: 'Accepts barter', icon: 'fa-right-left', value: filter.barter ? BARTER_YES : null,
                            options: [{ value: BARTER_YES, label: 'Yes' }],
                            onChange: (v: string | number | null) => setPicked((f) => ({ ...f, barter: v === BARTER_YES })),
                        }] : []),
                    ]}
                    count={{ shown: total, noun: 'listings', nounOne: 'listing', order: SHELF_SORT_ORDER_WORDS[filter.sort], narrowedOnly: true }}
                    view={(
                        // Side by side from md; one over the other on a phone, where the two do not fit one line.
                        <div className="flex items-center gap-2.5 max-md:flex-col max-md:items-end">
                            <Segmented
                                size="sm"
                                label="Sort listings"
                                value={filter.sort}
                                onChange={(v) => setPicked((f) => ({ ...f, sort: v === 'ending' ? 'ending' : 'newest' }))}
                                options={SHELF_SORT_OPTIONS}
                            />
                            <Segmented
                                size="sm"
                                label="Row density"
                                value={rowsView}
                                onChange={(v) => setRowsView(toRowsView(v))}
                                options={[{ value: 'detailed', label: 'Detailed' }, { value: 'compact', label: 'Compact' }]}
                            />
                        </div>
                    )}
                    viewLabel="Sorted"
                    onClearAll={clearAll}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="listings-search-problem">{typedProblem}</p>}
            </div>

            {failedFirst && (
                <div className="rounded-[11px] border border-line bg-panel">
                    <MarketUnavailable what="listings" onRetry={pages.retry} data-testid="listings-unavailable" />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><MarketSkeleton rows={5} label="Loading listings" /></div>
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="listings-empty">
                    <i className="fa-solid fa-store text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No results' : 'No listings'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <section aria-labelledby="marketplace-listings-head" className="flex flex-col gap-3" data-testid="listings-list">
                    <h2 id="marketplace-listings-head" ref={headRef} tabIndex={-1} className="sr-only">{`Listings, page ${pages.page}`}</h2>
                    <div key={pages.page} className="animate-rise">
                        <RowTable columns={columns} rows={rows} rowKey={(r) => r.id} caption="Listings" density={compact ? 'compact' : 'house'} onRowClick={open} />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel">
                            <MarketUnavailable what="the next page" onRetry={pages.retry} data-testid="listings-older-unavailable" />
                        </div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={total !== null ? Math.max(1, Math.ceil(total / size)) : null}
                        total={total}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        noun="listings"
                        nounOne="listing"
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        sizes={SHELF_SIZES}
                        focusRef={headRef}
                        label="Listing pages"
                    />
                </section>
            )}

            <ListSomethingDialog open={creating} onClose={onCreatingDone} onListed={(id) => { onCreatingDone(); openMarketplace(null, { record: { kind: 'listing', id } }); }} />
        </div>
    );
}
