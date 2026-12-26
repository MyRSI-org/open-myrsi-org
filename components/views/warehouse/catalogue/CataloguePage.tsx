import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, Chip, FilterBar, Money, Pager, Popover, usePagedRows, usePageSize, type BarFacet } from '../../../shared/ui';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { withViewTransition } from '../../../../lib/motion';
import { formatAuec, parseAuecInput } from '../../../../lib/money';
import type { WarehouseCatalogCategory, WarehouseCatalogItem, WarehouseCatalogSearchResult } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON, TOOL_FIELD } from '../../logistics/LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from '../../logistics/LogisticsHeader';
import { platformFacet } from '../../logistics/platformFacet';
import { PageUnavailable, PanelLoading } from '../../logistics/HubPanel';
import RowNumberEditor, { ROW_EDITOR, type RowNumberParse } from '../../logistics/RowNumberEditor';
import CatalogueItemEditor from './CatalogueItemEditor';
import type { WarehouseActions, WarehouseCan } from '../WarehouseView';
import type { WarehouseData } from '../useWarehouseData';
import { catalogueWords, grouped } from '../warehouseModel';

const CATEGORY_LABEL: Record<WarehouseCatalogCategory, string> = {
    ore: 'Ore', refined: 'Refined', fuel: 'Fuel', rmc: 'RMC', munition: 'Munition', consumable: 'Consumable', misc: 'Misc',
};
/** The acts track is fixed (the one inline act and the menu), so every row's columns sit where the others' do. */
const ROW_GRID = '@min-[60rem]:grid-cols-[minmax(0,1.4fr)_7rem_5rem_minmax(0,1.3fr)_minmax(9rem,0.8fr)_12.5rem]';

type Editing = 'price' | 'link' | 'item' | null;

/**
 * Warehouse › Catalogue: the org's commodity lines. A line keyed to the game catalogue reads its facts from there; an
 * org line keeps working and can be linked by hand (warehouse:admin, never automatically). Each line's price is the
 * org's own, set by hand; the catalogue's sell price is offered as a starting point. Linking is the one act drawn on
 * an unlinked row; price, the link and the edit live in the row menu.
 */
export default function CataloguePage({ data, can, actions, waiting }: { data: WarehouseData; can: WarehouseCan; actions: WarehouseActions; waiting: number | null }) {
    const [search, setSearch] = useState('');
    const [archived, setArchived] = useState(false);
    const [platform, setPlatform] = useState(false);
    const [unpriced, setUnpriced] = useState(false);
    const [category, setCategory] = useState<WarehouseCatalogCategory | null>(null);
    const q = search.trim().toLowerCase();
    const live = data.catalog.filter((c) => !c.archivedAt);
    const pass = (c: WarehouseCatalogItem, skipCategory = false) => (archived || !c.archivedAt) && (!unpriced || c.pricePerUnitUec == null)
        && (skipCategory || category === null || c.category === category)
        && (!q || c.name.toLowerCase().includes(q) || (c.qualityLabel ?? '').toLowerCase().includes(q));
    const shown = data.catalog.filter((c) => pass(c)).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    const [per, setPer] = usePageSize('warehouse.catalogue');
    const paged = usePagedRows(shown, per, `${archived}|${unpriced}|${category}|${q}`);
    const listRef = useRef<HTMLHeadingElement>(null);
    const clearAll = () => withViewTransition(() => { setSearch(''); setArchived(false); setUnpriced(false); setCategory(null); setPlatform(false); });
    const facets: BarFacet[] = [
        {
            key: 'category', name: 'Category', anyLabel: 'Every category', value: category,
            anyCount: data.catalog.filter((c) => pass(c, true)).length,
            options: (Object.keys(CATEGORY_LABEL) as WarehouseCatalogCategory[]).map((k) => ({ value: k, label: CATEGORY_LABEL[k], count: data.catalog.filter((c) => c.category === k && pass(c, true)).length })),
            onChange: (v: string | number | null) => withViewTransition(() => setCategory(v === null ? null : v as WarehouseCatalogCategory)),
        },
        ...(data.catalog.length > live.length || archived ? [{
            key: 'archived', name: 'Archived', anyLabel: 'Hidden', value: archived ? 'shown' : null,
            options: [{ value: 'shown', label: 'Shown', count: data.catalog.length - live.length }],
            onChange: (v: string | number | null) => withViewTransition(() => setArchived(v !== null)),
        }] : []),
    ];
    const linked = live.filter((c) => c.platformCommodityId != null).length;
    const priced = live.filter((c) => c.pricePerUnitUec != null).length;
    const notPriced = live.length - priced;
    const archivedCount = data.catalog.length - live.length;

    return (
        <>
            <LogisticsHeader
                view="warehouse-catalogue"
                more={data.status === 'ok' ? [{ key: 'io', label: 'Import or export', icon: 'fa-arrows-rotate', onSelect: actions.importExport }] : undefined}
                actions={data.status === 'ok' && can.admin
                    ? <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={actions.addCommodity} className={TOOL_BUTTON}>Add a commodity</ActionButton>
                    : undefined}
            />
            <LogisticsBody tabs={<StorePageTabs view="warehouse-catalogue" counts={{ 'warehouse-withdrawals': { n: waiting, urgent: can.manage } }} />}>
                {data.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading the catalogue" /></div>}
                {data.status === 'unavailable' && <PageUnavailable what="the catalogue" onRetry={data.reload} />}
                {data.status === 'ok' && (
                    <>
                        <section aria-label="The catalogue in figures" className="lg-panel grid grid-cols-1 @min-[34rem]:grid-cols-3 gap-px overflow-hidden rounded-[13px] border border-line bg-line" data-testid="catalogue-figures">
                            <div className="min-w-0 bg-panel px-5 py-4 bg-linear-150 from-accent-soft to-panel to-70%">
                                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-dim truncate">Lines</p>
                                <p className="mt-2 text-[26px] font-bold leading-none tabular-nums text-ink">{grouped(live.length)}</p>
                                {archivedCount > 0 && <p className="mt-1.5 font-mono text-[11px] text-dim truncate">{grouped(archivedCount)} archived</p>}
                            </div>
                            <div className="min-w-0 bg-panel px-5 py-4">
                                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-dim truncate">Linked to the catalogue</p>
                                <p className="mt-2 text-[26px] font-bold leading-none tabular-nums text-ink">{grouped(linked)}</p>
                                {live.length > linked && <p className="mt-1.5 font-mono text-[11px] text-dim truncate">{grouped(live.length - linked)} org {live.length - linked === 1 ? 'line' : 'lines'}</p>}
                            </div>
                            {notPriced > 0 ? (
                                <button
                                    type="button"
                                    aria-pressed={unpriced}
                                    onClick={() => withViewTransition(() => setUnpriced((u) => !u))}
                                    className={cx('group min-w-0 px-5 py-4 text-left transition-colors duration-150 bg-warn/8 hover:bg-warn/12 aria-pressed:bg-warn/15 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', unpriced && 'shadow-[inset_0_-2px_0_var(--sf-warn)]')}
                                    data-testid="catalogue-unpriced"
                                >
                                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-dim truncate">Priced by the org</p>
                                    <p className="mt-2 text-[26px] font-bold leading-none tabular-nums text-ink">{grouped(priced)}</p>
                                    <p className="mt-1.5 font-mono text-[11px] text-warn truncate">{grouped(notPriced)} not priced<span className="ml-1.5 text-dim group-hover:text-ink">{unpriced ? '· Show all' : '· Show them'}</span></p>
                                </button>
                            ) : (
                                <div className="min-w-0 bg-panel px-5 py-4">
                                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-dim truncate">Priced by the org</p>
                                    <p className="mt-2 text-[26px] font-bold leading-none tabular-nums text-ink">{grouped(priced)}</p>
                                    {live.length > 0 && <p className="mt-1.5 font-mono text-[11px] text-ok truncate">Every line priced</p>}
                                </div>
                            )}
                        </section>
                        <FilterBar
                            label="Filter the catalogue"
                            search={{ value: search, onChange: setSearch, placeholder: 'Search by name or quality' }}
                            facets={[...facets, platformFacet(platform, setPlatform)]}
                            count={paged.pages > 1 || shown.length !== (archived ? data.catalog.length : live.length) ? { shown: shown.length, total: archived ? data.catalog.length : live.length, noun: 'lines', nounOne: 'line', order: 'by category' } : undefined}
                            onClearAll={clearAll}
                        />
                        <div className="flex min-w-0 flex-col">
                        <section aria-label="Commodity lines" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" data-testid="catalogue-table">
                            <h2 ref={listRef} tabIndex={-1} className="sr-only">Commodity lines</h2>
                            <div aria-hidden="true" className={cx('hidden @min-[60rem]:grid gap-4 px-5 py-2.5 border-b border-line-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint', ROW_GRID)}>
                                <span>Commodity</span><span>Category</span><span>Unit</span><span>Catalogue</span><span>Org price</span><span />
                            </div>
                            {data.catalog.length === 0 ? (
                                <p className="px-5 py-5 text-[13px] text-mute">No commodities yet.</p>
                            ) : shown.length === 0 ? (
                                <div className="flex flex-wrap items-center gap-3 px-5 py-5">
                                    <p className="text-[13px] text-mute">Nothing matches.</p>
                                    <ActionButton variant="link" size="sm" onClick={clearAll}>Clear all</ActionButton>
                                </div>
                            ) : (
                                <ul className="divide-y divide-line-2">
                                    {paged.rows.map((c, i) => <CatalogueRow key={c.id} item={c} index={i} can={can} actions={actions} onChanged={data.reload} />)}
                                </ul>
                            )}
                        </section>
                        {shown.length > 0 && (
                            <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="lines" nounOne="line" order="by category" focusRef={listRef}
                                size={per} onSize={setPer} label="Catalogue pages" onPage={(n) => withViewTransition(() => paged.setPage(n))} />
                        )}
                        </div>
                        {platform && q.length > 1 && <PlatformResults query={q} />}
                    </>
                )}
            </LogisticsBody>
        </>
    );
}

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function CatalogueRow({ item: c, index, can, actions, onChanged }: { item: WarehouseCatalogItem; index: number; can: WarehouseCan; actions: WarehouseActions; onChanged: () => void }) {
    const keyed = c.platformCommodityId != null;
    const [editing, setEditing] = useState<Editing>(null);
    const edit = (e: Editing) => withViewTransition(() => setEditing(e));
    return (
        <li
            className={cx('lg-rise grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 px-5 py-3 items-center transition-colors hover:bg-well/40', ROW_GRID, c.archivedAt && 'opacity-60')}
            style={{ '--i': Math.min(index, 12) } as React.CSSProperties}
            data-testid={`catalogue-row-${c.id}`}
        >
            <div className="min-w-0 col-span-2 @min-[60rem]:col-span-1">
                <p className="text-[13.5px] font-semibold text-ink break-words">{c.name}</p>
                <p className="text-[11.5px] text-dim break-words">
                    <span className="@min-[60rem]:hidden">{[CATEGORY_LABEL[c.category], c.unit].join(' · ')}{c.qualityLabel || c.archivedAt ? ' · ' : ''}</span>
                    {[c.qualityLabel, c.archivedAt ? 'Archived' : null].filter(Boolean).join(' · ')}
                </p>
            </div>
            <span className="hidden @min-[60rem]:block text-[12.5px] text-ink-2">{CATEGORY_LABEL[c.category]}</span>
            <span className="hidden @min-[60rem]:block font-mono text-[12px] text-dim">{c.unit}</span>
            <div className="min-w-0 text-[12.5px] col-span-2 @min-[60rem]:col-span-1">
                {keyed ? (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <Chip tone="neutral" size="sm">Game</Chip>
                        {c.catalogue && c.catalogue.name !== c.name && <span className="text-ink-2 truncate">{c.catalogue.name}</span>}
                        {c.catalogue && <span className={cx('text-[11.5px]', c.catalogue.illegal ? 'font-medium text-risk' : 'text-dim')}>{catalogueWords(c.catalogue)}</span>}
                    </span>
                ) : (
                    <span className="flex items-center gap-2"><Chip tone="neutral" size="sm">Org</Chip><span className="text-dim">Not linked</span></span>
                )}
            </div>
            <div className="min-w-0 text-[13px]">
                {c.pricePerUnitUec != null
                    ? <span><Money amount={c.pricePerUnitUec} size="row" tone="accent" /><span className="text-[11px] text-dim"> /{c.unit}</span></span>
                    : <span className="text-[12px] text-warn">Not priced</span>}
            </div>
            <div className="flex items-center justify-end gap-1.5 @min-[60rem]:col-span-1">
                {can.admin && !keyed && editing !== 'link' && (
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-link" />} onClick={() => edit('link')} className={TOOL_BUTTON}>Link to the catalogue</ActionButton>
                )}
                {can.admin && <CatalogueMenu item={c} onEdit={edit} actions={actions} onChanged={onChanged} />}
            </div>
            {editing === 'price' && <div className="col-span-full"><PriceEditor item={c} onClose={() => edit(null)} onChanged={onChanged} /></div>}
            {editing === 'link' && <div className="col-span-full"><LinkEditor item={c} onClose={() => edit(null)} onChanged={onChanged} /></div>}
            {editing === 'item' && <div className="col-span-full"><CatalogueItemEditor item={c} onClose={() => edit(null)} onChanged={onChanged} /></div>}
        </li>
    );
}

/** The row's menu (the Stock page's pattern): Price, the link, Edit. warehouse:admin only; the server gates each again. */
function CatalogueMenu({ item: c, onEdit, actions, onChanged }: { item: WarehouseCatalogItem; onEdit: (e: Editing) => void; actions: WarehouseActions; onChanged: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [open, setOpen] = useState(false);
    const keyed = c.platformCommodityId != null;
    const go = (fn: () => void) => () => { setOpen(false); fn(); };
    const unlink = async () => {
        try {
            await rpcAction('warehouse:link_commodity', { catalogId: c.id, platformCommodityId: null });
            addToast('Unlinked', null, '', { variant: 'success', description: c.name });
            onChanged();
        } catch (err) {
            addToast("Couldn't change the link", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        }
    };
    return (
        <Popover
            role="menu"
            label={`${c.name} actions`}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button type="button" {...p} aria-label={`More for ${c.name}`} className="inline-flex size-[34px] max-md:size-11 shrink-0 items-center justify-center rounded-lg border border-line bg-ghost text-mute transition-colors duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            <button type="button" role="menuitem" className={ITEM} onClick={go(() => onEdit('price'))}><i aria-hidden="true" className="fa-solid fa-tag w-3.5 text-[11px] text-dim" />{c.pricePerUnitUec != null ? 'Change the price' : 'Set a price'}</button>
            {keyed && <button type="button" role="menuitem" className={ITEM} onClick={go(() => onEdit('link'))}><i aria-hidden="true" className="fa-solid fa-link w-3.5 text-[11px] text-dim" />Change the link</button>}
            {keyed && <button type="button" role="menuitem" className={ITEM} onClick={go(() => { void unlink(); })}><i aria-hidden="true" className="fa-solid fa-link-slash w-3.5 text-[11px] text-dim" />Unlink</button>}
            <button type="button" role="menuitem" className={ITEM} onClick={go(() => onEdit('item'))}><i aria-hidden="true" className="fa-solid fa-pen w-3.5 text-[11px] text-dim" />Edit</button>
        </Popover>
    );
}

const EDITOR = ROW_EDITOR;

/**
 * The price per unit (warehouse:set_price), edited in the opened row: saved on Enter or leaving the field once it
 * parses, emptied or Clear for none; the catalogue's sell price one press away.
 */
function PriceEditor({ item: c, onClose, onChanged }: { item: WarehouseCatalogItem; onClose: () => void; onChanged: () => void }) {
    const { rpcAction } = useData();
    const suggestion = c.catalogue?.sellPerUnitUec ?? null;
    return (
        <RowNumberEditor
            name={`Price of ${c.name}`}
            label={`aUEC per ${c.unit}`}
            record={c.id}
            value={c.pricePerUnitUec ?? null}
            format={(n) => formatAuec(n) ?? String(n)}
            parse={priceInput}
            invalidWords="A whole number of aUEC."
            send={(price) => rpcAction('warehouse:set_price', { catalogId: c.id, price })}
            onSaved={onChanged}
            clearLabel="Clear"
            onClose={onClose}
            testId="price-editor"
            footer={suggestion === null ? undefined : (put) => (
                <p className="text-[12px] text-dim">
                    The catalogue sells at <Money amount={suggestion} size="inline" tone="ink" />.{' '}
                    <ActionButton variant="link" size="sm" onClick={() => put(suggestion)}>Use it</ActionButton>
                </p>
            )}
        />
    );
}

/** A price as typed: empty is none; otherwise a whole number of aUEC. */
const priceInput: RowNumberParse = (text) => {
    if (text.trim() === '') return { ok: true, value: null };
    const v = parseAuecInput(text);
    return v === null ? { ok: false } : { ok: true, value: v };
};

/** Link the line to a platform commodity (warehouse:link_commodity). Manual only. */
function LinkEditor({ item: c, onClose, onChanged }: { item: WarehouseCatalogItem; onClose: () => void; onChanged: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [query, setQuery] = useState(c.platformCommodityId == null ? c.name : '');
    const debounced = useDebouncedValue(query.trim(), 300);
    const [results, setResults] = useState<WarehouseCatalogSearchResult[] | null | 'failed'>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (debounced.length < 2) return;
        let live = true;
        rpcAction('warehouse:search_catalog', { query: debounced, source: 'platform', limit: 8 }).then(
            (rows: unknown) => { if (live) setResults(Array.isArray(rows) ? rows as WarehouseCatalogSearchResult[] : 'failed'); },
            () => { if (live) setResults('failed'); },
        );
        return () => { live = false; };
    }, [debounced, rpcAction]);
    const link = async (platformCommodityId: number) => {
        setBusy(true);
        try {
            await rpcAction('warehouse:link_commodity', { catalogId: c.id, platformCommodityId });
            addToast('Linked to the catalogue', null, '', { variant: 'success', description: c.name });
            onClose();
            onChanged();
        } catch (err) {
            addToast("Couldn't change the link", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className={EDITOR} role="group" aria-label={`Link ${c.name} to the catalogue`} data-testid="link-editor">
            <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-0 flex-1 basis-56 md:max-w-80">
                    <Field label="Find the commodity">
                        <TextInput type="search" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus className={TOOL_FIELD} />
                    </Field>
                </div>
                <ActionButton variant="ghost" size="sm" onClick={onClose} disabled={busy} className={TOOL_BUTTON}>Close</ActionButton>
            </div>
            {results === 'failed' && <p className="text-[12px] text-warn">Couldn&apos;t search the catalogue.</p>}
            {Array.isArray(results) && results.length === 0 && <p className="text-[12px] text-mute">No match.</p>}
            {Array.isArray(results) && results.length > 0 && (
                <ul className="max-h-56 overflow-y-auto rounded-lg border border-line bg-panel divide-y divide-line-2">
                    {results.map((r) => (
                        <li key={r.id}>
                            <button type="button" disabled={busy} onClick={() => { void link(r.id); }} className={cx('flex w-full items-center justify-between gap-2 px-3 min-h-10 max-md:min-h-11 text-left text-[12.5px] hover:bg-well outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line', r.id === c.platformCommodityId ? 'text-accent' : 'text-ink-2')}>
                                <span className="truncate">{r.name}</span>
                                {r.category && <span className="font-mono text-[10.5px] text-faint">{r.category}</span>}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** The game catalogue's matches for the search (read-only here; a line is linked from its row). */
function PlatformResults({ query }: { query: string }) {
    const { rpcAction } = useData();
    const debounced = useDebouncedValue(query, 300);
    const [state, setState] = useState<{ q: string; rows: WarehouseCatalogSearchResult[] | 'failed' } | null>(null);
    useEffect(() => {
        let live = true;
        rpcAction('warehouse:search_catalog', { query: debounced, source: 'platform', limit: 100 }).then(
            (rows: unknown) => { if (live) setState({ q: debounced, rows: Array.isArray(rows) ? rows as WarehouseCatalogSearchResult[] : 'failed' }); },
            () => { if (live) setState({ q: debounced, rows: 'failed' }); },
        );
        return () => { live = false; };
    }, [debounced, rpcAction]);
    return (
        <section aria-label="The game catalogue" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden">
            <p className="flex items-center gap-2 border-b border-line-2 px-5 py-2.5 font-mono text-[10px] uppercase tracking-[0.14em] text-faint">
                <i aria-hidden="true" className="fa-solid fa-globe" /> The game catalogue
            </p>
            {state === null || state.q !== debounced ? <PanelLoading rows={3} label="Searching the catalogue" />
                : state.rows === 'failed' ? <p className="px-5 py-4 text-[12.5px] text-warn">Couldn&apos;t search the catalogue.</p>
                    : state.rows.length === 0 ? <p className="px-5 py-4 text-[13px] text-mute">No match.</p>
                        : (
                            <ul className="divide-y divide-line-2">
                                {state.rows.map((r) => (
                                    <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-[13px]">
                                        <span className="text-ink-2 truncate">{r.name}</span>
                                        {r.category && <span className="font-mono text-[10.5px] text-faint">{r.category}</span>}
                                    </li>
                                ))}
                            </ul>
                        )}
        </section>
    );
}
