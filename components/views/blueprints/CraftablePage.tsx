import React, { useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, FilterBar, Pager, Refreshing, usePagedRows, usePageSize } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useData } from '../../../contexts/DataContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { REALTIME_RECONNECTED_EVENT } from '../../../contexts/DataCoreContext';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { withViewTransition } from '../../../lib/motion';
import type { CraftableItem } from '../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../logistics/LogisticsFrame';
import { PageUnavailable, PanelLoading } from '../logistics/HubPanel';
import { isRemembered } from '../../../hooks/useReadMemory';
import { useRead, useWindowSignals } from '../logistics/useRead';
import { BLUEPRINT_PAGE_VIEW, BLUEPRINT_SIGNAL, type BlueprintCan } from './blueprintsModel';
import { RequestCraftDialog } from './BlueprintDialogs';
import type { BlueprintsChrome } from './BlueprintsView';

const UNCATEGORISED = 'uncategorised';
const LIST_CAP = 500;

/**
 * Craftable: what the org will make, never who makes it (the only Blueprints surface a Client sees; the server sends no
 * owner). The figure on offer leads, the kit FilterBar narrows it (the search, then Category as a round facet), and
 * each item is one row with its one act, 25 a page. An item only the viewer offers shows as theirs with no request
 * button: a request against yourself is refused. Register a blueprint is the header's (BlueprintsView).
 */
export default function CraftablePage({ can, chrome, onRequested }: { can: BlueprintCan; chrome: BlueprintsChrome; onRequested?: () => void }) {
    const { rpcAction } = useData();
    const { setActiveView } = useNavActions();
    const [search, setSearch] = useState('');
    const q = useDebouncedValue(search.trim(), 250);
    const read = useRead<CraftableItem[]>(async () => {
        const rows = await rpcAction('blueprint:list_craftable', { strict: true, search: q || undefined, limit: LIST_CAP });
        if (!Array.isArray(rows)) throw new Error('craftable');
        return rows as CraftableItem[];
    }, true, `${q}:${chrome.rev}`, { query: 'blueprint_craftable', params: q });
    useWindowSignals(read.reload, [BLUEPRINT_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    // The list as it was when last read (going back to it): Refreshing, and nothing is asked for off it. The figure above it waits
    // for the read, and so does the list once a search is typed: it was never that search's answer.
    const refreshing = isRemembered(read.state);
    const unsearched = refreshing && q !== '';
    const [category, setCategory] = useState<string | null>(null);
    const [asking, setAsking] = useState<CraftableItem | null>(null);
    const [per, setPer] = usePageSize('blueprints.craftable');
    const listRef = useRef<HTMLHeadingElement>(null);
    const items = useMemo(() => (read.state.status === 'ok' && !unsearched ? read.state.data : []), [read.state, unsearched]);
    const categories = useMemo(() => {
        const m = new Map<string, number>();
        for (const i of items) m.set(i.category || UNCATEGORISED, (m.get(i.category || UNCATEGORISED) ?? 0) + 1);
        return [...m.entries()].sort((a, b) => (a[0] === UNCATEGORISED ? 1 : b[0] === UNCATEGORISED ? -1 : a[0].localeCompare(b[0])));
    }, [items]);
    const shown = category === null ? items : items.filter((i) => (i.category || UNCATEGORISED) === category);
    const paged = usePagedRows(shown, per, `${category}|${q}`);
    const cut = items.length >= LIST_CAP;
    const yours = items.filter((i) => i.offeredByYou).length;

    return (
        <>
            {chrome.header()}
            <LogisticsBody tabs={chrome.tabs}>
                {read.state.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={4} label="Loading what can be crafted" /></div>}
                {read.state.status === 'unavailable' && <PageUnavailable what="what can be crafted" onRetry={read.reload} />}
                {read.state.status === 'ok' && (
                    <>
                        <section aria-label="On offer" aria-busy={refreshing || undefined} className="lg-panel flex flex-wrap items-end justify-between gap-x-6 gap-y-4 rounded-[13px] border border-line bg-panel px-5 py-5 bg-linear-150 from-accent-soft to-transparent to-55%">
                            {refreshing ? <span aria-hidden="true" className="block h-11 w-24 rounded-lg bg-well animate-pulse" /> : <div className="flex items-baseline gap-3 min-w-0">
                                <span className={cx('text-[44px] font-bold leading-none tracking-[-0.03em] tabular-nums', items.length > 0 ? 'text-ink' : 'text-mute')} data-testid="craftable-headline">{items.length.toLocaleString('en-GB')}{cut ? '+' : ''}</span>
                                <span className="text-[14px] text-ink-2">{q ? 'match' : 'on offer'}{yours > 0 ? ` · ${yours.toLocaleString('en-GB')} yours` : ''}</span>
                            </div>}
                        </section>
                        <FilterBar
                            label="Filter what can be crafted"
                            search={{ value: search, onChange: setSearch, placeholder: 'Search items', label: 'Search what can be crafted' }}
                            facets={categories.length > 1 || category !== null ? [{
                                key: 'category', name: 'Category', anyLabel: 'Everything', anyCount: unsearched ? null : items.length, value: category,
                                options: categories.map(([k, n]) => ({ value: k, label: k === UNCATEGORISED ? 'Uncategorised' : k, count: n })),
                                onChange: (v: string | number | null) => withViewTransition(() => setCategory(v === null ? null : String(v))),
                            }] : []}
                            count={paged.pages > 1 || shown.length !== items.length ? { shown: shown.length, total: items.length, noun: 'items', nounOne: 'item' } : undefined}
                            onClearAll={() => withViewTransition(() => { setSearch(''); setCategory(null); })}
                            refreshing={refreshing}
                        />
                        {unsearched ? <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={4} label="Loading what can be crafted" /></div> : items.length === 0 ? (
                            <section className="lg-panel flex flex-wrap items-center gap-3 rounded-[13px] border border-line bg-panel px-5 py-5">
                                <i aria-hidden="true" className="fa-solid fa-hammer text-[16px] text-accent" />
                                <p className="text-[13.5px] text-ink-2">{q ? 'Nothing matches.' : 'Nothing on offer yet.'}</p>
                            </section>
                        ) : (
                            <>
                                <div className="flex min-w-0 flex-col">
                                <section aria-label="Craftable items" aria-busy={refreshing || undefined} className="lg-panel @container rounded-[13px] border border-line bg-panel overflow-hidden">
                                    <h2 ref={listRef} tabIndex={-1} className="sr-only">Craftable items</h2>
                                    {/* The cut is the answer's: off a remembered one it sits in the region marked busy, with the mark. */}
                                    {cut && (
                                        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-2 px-5 py-2.5 text-[12px] text-warn" data-testid="craftable-cut">
                                            The first {LIST_CAP.toLocaleString('en-GB')} items are shown.
                                            {refreshing && <Refreshing />}
                                        </p>
                                    )}
                                    <ul className="grid grid-cols-1 @min-[52rem]:grid-cols-2 [&>li]:border-b [&>li]:border-line-2 @min-[52rem]:[&>li:nth-child(odd)]:border-r -mb-px">
                                        {paged.rows.map((item, i) => (
                                            <li key={item.qmCatalogId != null ? `c${item.qmCatalogId}` : `n${item.itemName}`} className="lg-rise flex min-h-[60px] items-center gap-3 px-5 py-3 transition-colors hover:bg-well/40" style={{ '--i': Math.min(i, 12) } as React.CSSProperties} data-testid="craftable-item">
                                                <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent"><i className="fa-solid fa-hammer text-[12px]" /></span>
                                                <div className="min-w-0 flex-1">
                                                    <h3 className="text-[13.5px] font-semibold text-ink break-words">{item.itemName}</h3>
                                                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10.5px] uppercase tracking-[0.1em] text-dim">
                                                        <span className="min-w-0 break-words">{item.category || 'Uncategorised'}</span>
                                                        {/* A phone: the chip rides under the name, so the name keeps the row's width. */}
                                                        {item.offeredByYou && <span className="@min-[36rem]:hidden"><Chip tone="accent" size="sm">Your offer</Chip></span>}
                                                    </p>
                                                </div>
                                                {item.offeredByYou && <span className="hidden @min-[36rem]:inline-flex shrink-0"><Chip tone="accent" size="sm">Your offer</Chip></span>}
                                                {can.request && !refreshing && item.requestable && <ActionButton variant="ghost" size="sm" onClick={() => setAsking(item)} className={cx(TOOL_BUTTON, 'shrink-0')}>Request a craft</ActionButton>}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                                <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="items" nounOne="item" focusRef={listRef} label="Craftable pages"
                                    size={per} onSize={setPer} onPage={(n) => withViewTransition(() => paged.setPage(n))} refreshing={refreshing} />
                                </div>
                            </>
                        )}
                    </>
                )}
            </LogisticsBody>
            {asking && <RequestCraftDialog item={asking} onClose={() => setAsking(null)} onSaved={() => { if (onRequested) onRequested(); else setActiveView(BLUEPRINT_PAGE_VIEW.requests); }} />}
        </>
    );
}
