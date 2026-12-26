import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, Fact, FilterBar, LevelBar, MonoLabel, Money, Pager, PlaceLabel, Popover, StatusChip, usePagedRows, usePageSize, type BarFacet } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import { withViewTransition } from '../../../../lib/motion';
import { compactAuec, formatAuec } from '../../../../lib/money';
import type { LogisticsMovementsPage, OrgPlace, WarehouseCatalogCategory, WarehouseStock } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from '../../logistics/LogisticsHeader';
import { PageUnavailable, PanelLoading } from '../../logistics/HubPanel';
import { fetchMovements } from '../../logistics/logisticsReads';
import { useRead, useWindowSignals, type ReadState } from '../../logistics/useRead';
import type { WarehouseActions, WarehouseCan } from '../WarehouseView';
import type { WarehouseData } from '../useWarehouseData';
import {
    available, catalogueWords, grouped, isBelowLevel, isFlagged, levelInput, lineValue, placeCounts, sortStock, stockSub, stockSummary, unitOf,
    WAREHOUSE_PAGE_VIEW, weekMoved,
} from '../warehouseModel';
import { stockExportCsv, type StockExportRow } from '../stockExportCsv';
import RowNumberEditor, { ROW_EDITOR } from '../../logistics/RowNumberEditor';
import AutoField from '../../../shared/ui/surface/AutoField';
import { STOCK_NOTES_MAX } from '../../../../lib/logistics/rules';
import CatalogueItemEditor from '../catalogue/CatalogueItemEditor';

const CATEGORY_LABEL: Record<WarehouseCatalogCategory, string> = {
    ore: 'Ore', refined: 'Refined', fuel: 'Fuel', rmc: 'RMC', munition: 'Munition', consumable: 'Consumable', misc: 'Misc',
};
const CSV_PAGE = 200;
/** The ledger's page size (lib/db/logisticsLedger.ts MOVEMENTS_PAGE): a first page this long may be cut. */
const LEDGER_PAGE = 50;
/**
 * One table from 48rem (the catalogue's facts ride under the name until 64rem gives them a column), cards below. The
 * acts track is fixed, so a row with no Withdraw keeps every column where the others have it.
 */
const ROW_GRID = '@min-[48rem]:grid-cols-[minmax(0,1.5fr)_minmax(8.5rem,0.8fr)_minmax(0,1fr)_7rem_8.5rem] @min-[64rem]:grid-cols-[minmax(0,1.45fr)_minmax(9.5rem,0.8fr)_minmax(0,1fr)_minmax(0,1.05fr)_7.5rem_8.5rem]';
const WIDE_ONLY = 'hidden @min-[64rem]:block';

type Look = 'all' | 'flagged' | 'below';

/**
 * 1h — commodity stock: what the org holds, against the level it set, where, what the catalogue says of it and what it
 * is worth at the org's own price. The four figures lead (held, priced, moved this week, then what needs a look: a
 * flagged holding on a risk wash, else what is below level; either one filters the table to itself); the table reads
 * worst first. A cut read marks every figure as a floor. Kit lives in Quartermaster.
 */
export default function StockPage({ data, can, actions, places, waiting }: {
    data: WarehouseData;
    can: WarehouseCan;
    actions: WarehouseActions;
    places: readonly OrgPlace[];
    waiting: number | null;
}) {
    const [place, setPlace] = useState<number | null>(null);
    const [category, setCategory] = useState<WarehouseCatalogCategory | null>(null);
    const [search, setSearch] = useState('');
    const [look, setLook] = useState<Look>('all');
    const [now] = useState(() => Date.now());
    // The commodity the address names (a search's stock row): a facet of its own while the stock read holds it; an id the
    // read does not hold opens the page as it is and corrects the address.
    const nav = useNavigation();
    const storeItem = nav.storeItem ?? null;
    const itemId = storeItem !== null && /^[1-9]\d{0,9}$/.test(storeItem) ? Number(storeItem) : null;
    const itemName = itemId !== null ? data.stock.find((s) => s.catalogId === itemId)?.catalog?.name ?? null : null;
    useEffect(() => {
        if (storeItem !== null && data.status === 'ok' && itemName === null) nav.replaceStoreItem('warehouse', null);
    }, [storeItem, data.status, itemName, nav]);
    // The week's movement, from the ledger's first page (commodities, warehouse:view): its own read, its own failure. It
    // starts with the page's own reads, and an Unavailable page asks nothing of it until Try again.
    const moved = useRead(() => fetchMovements(['commodity'], null), data.status !== 'unavailable');
    useWindowSignals(moved.reload, [REALTIME_RECONNECTED_EVENT]);

    const summary = useMemo(() => stockSummary(data.stock), [data.stock]);
    const counts = useMemo(() => placeCounts(data.stock), [data.stock]);
    const paths = useMemo(() => new Map(places.map((p) => [p.id, p.platformPath ?? null])), [places]);
    const q = search.trim().toLowerCase();
    // Each facet's counts are the rows it would leave with every OTHER filter as it is.
    const passes = (s: WarehouseStock, skip?: 'place' | 'category' | 'item') => {
        if (skip !== 'item' && itemName !== null && s.catalogId !== itemId) return false;
        if (look === 'flagged' && !isFlagged(s)) return false;
        if (look === 'below' && !isBelowLevel(s)) return false;
        if (skip !== 'place' && place !== null && s.locationId !== place) return false;
        if (skip !== 'category' && category !== null && s.catalog?.category !== category) return false;
        if (q && !(s.catalog?.name ?? '').toLowerCase().includes(q) && !(s.catalog?.qualityLabel ?? '').toLowerCase().includes(q)) return false;
        return true;
    };
    const shown = sortStock(data.stock.filter((s) => passes(s)));
    const [per, setPer] = usePageSize('warehouse.stock');
    const paged = usePagedRows(shown, per, `${look}|${place}|${category}|${q}|${itemName === null ? '' : itemId}`);
    const listRef = useRef<HTMLHeadingElement>(null);
    const exporter = useStockExport();

    const floor = data.stockCut ? '+' : '';
    const meta = data.status === 'ok'
        ? `${grouped(summary.places)}${floor} ${summary.places === 1 && !floor ? 'place' : 'places'} · ${grouped(summary.heldScu)}${floor} SCU held`
        : undefined;
    const firstRun = data.status === 'ok' && data.catalog.length === 0 && data.stock.length === 0;
    const pickLook = (l: Look) => withViewTransition(() => setLook((cur) => (cur === l ? 'all' : l)));
    const clearAll = () => withViewTransition(() => { setPlace(null); setCategory(null); setSearch(''); setLook('all'); if (storeItem !== null) nav.openStoreItem('warehouse', null); });

    const facets: BarFacet[] = [
        ...(itemId !== null && itemName !== null ? [{
            key: 'item', name: 'Commodity', icon: 'fa-cube', anyLabel: 'Every commodity', value: itemId,
            anyCount: data.stock.filter((s) => passes(s, 'item')).length,
            options: [{ value: itemId, label: itemName, count: data.stock.filter((s) => s.catalogId === itemId && passes(s, 'item')).length }],
            onChange: (v: string | number | null) => { if (v === null) withViewTransition(() => nav.openStoreItem('warehouse', null)); },
        }] : []),
        ...(counts.size > 1 || place !== null ? [{
            key: 'place', name: 'Place', icon: 'fa-location-dot', anyLabel: 'Every place', value: place,
            anyCount: data.stock.filter((s) => passes(s, 'place')).length,
            options: [...counts.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))
                .map(([id, c]) => ({ value: id, label: c.name, count: data.stock.filter((s) => s.locationId === id && passes(s, 'place')).length })),
            onChange: (v: string | number | null) => withViewTransition(() => setPlace(v === null ? null : Number(v))),
        }] : []),
        {
            key: 'category', name: 'Category', anyLabel: 'Every category', value: category,
            anyCount: data.stock.filter((s) => passes(s, 'category')).length,
            options: (Object.keys(CATEGORY_LABEL) as WarehouseCatalogCategory[])
                .map((c) => ({ value: c, label: CATEGORY_LABEL[c], count: data.stock.filter((s) => s.catalog?.category === c && passes(s, 'category')).length })),
            onChange: (v: string | number | null) => withViewTransition(() => setCategory(v === null ? null : v as WarehouseCatalogCategory)),
        },
    ];

    return (
        <>
            <LogisticsHeader
                view="warehouse"
                meta={meta}
                more={data.status === 'ok' && !firstRun && data.stock.length > 0 && !exporter.progress
                    ? [{ key: 'csv', label: 'Export CSV', icon: 'fa-download', onSelect: exporter.run }]
                    : undefined}
                actions={data.status === 'ok' && !firstRun && (can.manage || exporter.progress) ? (
                    <>
                        {exporter.progress && (
                            <ActionButton variant="ghost" size="sm" onClick={exporter.cancel} icon={<i className="fa-solid fa-ban" />} className={TOOL_BUTTON}>
                                Cancel the export{exporter.progress.total > 0 ? ` ${grouped(exporter.progress.fetched)} / ${grouped(exporter.progress.total)}` : ''}
                            </ActionButton>
                        )}
                        {can.manage && <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={actions.createStock} className={TOOL_BUTTON}>Add stock</ActionButton>}
                    </>
                ) : undefined}
            />
            <LogisticsBody tabs={<StorePageTabs view="warehouse" counts={{ 'warehouse-withdrawals': { n: waiting, urgent: can.manage } }} />}>
                {data.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={6} label="Loading the stock" /></div>}
                {data.status === 'unavailable' && <PageUnavailable what="the warehouse" onRetry={data.reload} />}
                {firstRun && <FirstRun can={can} actions={actions} />}
                {data.status === 'ok' && !firstRun && (
                    <>
                        <Figures summary={summary} moved={moved.state} now={now} cut={data.stockCut} look={look} onLook={pickLook} />
                        <FilterBar
                            label="Filter the stock"
                            search={{ value: search, onChange: setSearch, placeholder: 'Search commodities' }}
                            facets={facets}
                            count={paged.pages > 1 || shown.length !== data.stock.length ? { shown: shown.length, total: data.stock.length, noun: 'lines', nounOne: 'line', order: 'worst first' } : undefined}
                            onClearAll={clearAll}
                        />
                        <div className="flex min-w-0 flex-col">
                        <section aria-label="Stock" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" data-testid="stock-table">
                            <h2 ref={listRef} tabIndex={-1} className="sr-only">Stock</h2>
                            <div aria-hidden="true" className={cx('hidden @min-[48rem]:grid gap-4 px-5 py-2.5 border-b border-line-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint', ROW_GRID)}>
                                <span>Commodity</span><span>Held</span><span>Where</span><span className={WIDE_ONLY}>From the catalogue</span><span className="text-right">Value</span><span />
                            </div>
                            {data.stock.length === 0 ? (
                                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5">
                                    <p className="text-[13px] text-mute">No stock held yet.</p>
                                    {can.manage && <ActionButton variant="ghost" size="sm" onClick={actions.createStock}>Add stock</ActionButton>}
                                </div>
                            ) : shown.length === 0 ? (
                                <div className="flex flex-wrap items-center gap-3 px-5 py-5">
                                    <p className="text-[13px] text-mute">Nothing matches.</p>
                                    <ActionButton variant="link" size="sm" onClick={clearAll}>Show every line</ActionButton>
                                </div>
                            ) : (
                                <ul className="divide-y divide-line-2">
                                    {paged.rows.map((s, i) => (
                                        <StockRow key={s.id} stock={s} index={i} path={paths.get(s.locationId) ?? null} can={can} actions={actions} onSaved={data.reload} requests={data.requests} />
                                    ))}
                                </ul>
                            )}
                            {data.stockCut && data.overview && (
                                <p className="border-t border-line-2 px-5 py-3 text-[12px] text-warn">Showing {grouped(data.stock.length)} of {grouped(data.overview.totalStocks)} lines.</p>
                            )}
                        </section>
                        {shown.length > 0 && (
                            <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="lines" nounOne="line" order="worst first" focusRef={listRef}
                                size={per} onSize={setPer} label="Stock pages"
                                onPage={(n) => withViewTransition(() => paged.setPage(n))} />
                        )}
                        </div>
                    </>
                )}
            </LogisticsBody>
        </>
    );
}

/** A figure's cell in the strip (the kit Fact): the panel under it, the strip's hairline between cells. */
const STOCK_FIGURE = '@container bg-panel px-5 py-4 md:px-6 md:py-5';

function Figures({ summary, moved, now, cut, look, onLook }: {
    summary: ReturnType<typeof stockSummary>;
    moved: ReadState<LogisticsMovementsPage>;
    now: number;
    cut: boolean;
    look: Look;
    onLook: (l: Look) => void;
}) {
    const floor = cut ? '+' : '';
    const week = moved.status === 'ok' ? weekMoved(moved.data.rows, now, LEDGER_PAGE) : null;
    const value = `${formatAuec(summary.value) ?? ''}${floor} aUEC`;
    return (
        <section aria-label="The stock in figures" data-testid="stock-figures" className="lg-panel grid grid-cols-2 @min-[44rem]:grid-cols-4 gap-px overflow-hidden rounded-[13px] border border-line bg-line">
            <Fact
                size="lg"
                label="Held"
                figure={<>{grouped(summary.heldScu)}{floor}<span className="ml-1.5 text-[13px] font-medium text-dim">SCU</span></>}
                sub={`across ${grouped(summary.commodities)}${floor} ${summary.commodities === 1 && !floor ? 'commodity' : 'commodities'}`}
                className={cx(STOCK_FIGURE, 'bg-linear-150 from-accent-soft to-panel to-70%')}
            />
            <Fact
                size="lg"
                className={STOCK_FIGURE}
                label="Priced by the org"
                figure={summary.priced > 0 ? (
                    <span className="text-accent" title={value}>
                        {/* The exact figure where the cell holds it; the legend form (its title exact) where it does not. */}
                        <span className="@min-[17rem]:hidden">{compactAuec(summary.value)}{floor}</span>
                        <span className="hidden @min-[17rem]:inline">{formatAuec(summary.value)}{floor}</span>
                        <span className="ml-1.5 text-[13px] font-medium text-dim">aUEC</span>
                    </span>
                ) : <span className="text-mute">Not priced</span>}
                sub={`${grouped(summary.priced)} of ${grouped(summary.commodities)}${floor} have a price set`}
                data-testid="stock-priced"
            />
            <Fact
                size="lg"
                className={STOCK_FIGURE}
                label="Moved this week"
                figure={moved.status === 'unavailable'
                    ? <StatusChip word="Unavailable" size="sm" />
                    : week === null ? <span aria-hidden="true" className="inline-block h-6 w-20 rounded bg-well animate-pulse" />
                        : <>{grouped(week.scu)}{week.partial ? '+' : ''}<span className="ml-1.5 text-[13px] font-medium text-dim">SCU</span></>}
                sub={week ? `${grouped(week.movements)}${week.partial ? '+' : ''} ${week.movements === 1 ? 'movement' : 'movements'}, ${grouped(week.people)} ${week.people === 1 ? 'person' : 'people'}` : undefined}
            />
            {summary.flagged > 0 ? (
                <LookFigure
                    pressed={look === 'flagged'}
                    onClick={() => onLook('flagged')}
                    tone="risk"
                    label="Flagged"
                    value={`${grouped(summary.flagged)}${floor}`}
                    sub={summary.flagged === 1 && !floor ? 'holding something the catalogue marks illegal' : 'holding what the catalogue marks illegal'}
                />
            ) : summary.levelled > 0 ? (
                summary.belowLevel > 0 ? (
                    <LookFigure
                        pressed={look === 'below'}
                        onClick={() => onLook('below')}
                        tone="warn"
                        label="Below level"
                        value={`${grouped(summary.belowLevel)}${floor}`}
                        sub={`of ${grouped(summary.levelled)}${floor} lines with a level`}
                    />
                ) : <Fact size="lg" className={STOCK_FIGURE} label="Below level" figure={<span className="text-ok">0{floor}</span>} sub="Every level met" />
            ) : <Fact size="lg" className={STOCK_FIGURE} label="Levels" figure={<span className="text-mute">None</span>} sub="No levels set yet" />}
        </section>
    );
}

/** The figure that needs a look (1h): its status wash, and a press that filters the table to it. */
function LookFigure({ pressed, onClick, tone, label, value, sub }: { pressed: boolean; onClick: () => void; tone: 'risk' | 'warn'; label: string; value: string; sub: string }) {
    return (
        <button
            type="button"
            aria-pressed={pressed}
            onClick={onClick}
            data-testid="stock-look"
            className={cx(
                'group min-w-0 px-5 py-4 md:px-6 md:py-5 text-left transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                tone === 'risk' ? 'bg-risk/8 hover:bg-risk/12 aria-pressed:bg-risk/15' : 'bg-warn/8 hover:bg-warn/12 aria-pressed:bg-warn/15',
                pressed && (tone === 'risk' ? 'shadow-[inset_0_-2px_0_var(--sf-risk)]' : 'shadow-[inset_0_-2px_0_var(--sf-warn)]'),
            )}
        >
            <MonoLabel as="div" size="md" tone={tone}>{label}</MonoLabel>
            <div className={cx('mt-3 text-[26px] font-bold leading-none tracking-[-0.02em] tabular-nums', tone === 'risk' ? 'text-risk' : 'text-warn')}>{value}</div>
            <div className="mt-2 font-mono text-[11px] text-ink-2">
                {sub}
                <span className="ml-1.5 text-dim group-hover:text-ink">{pressed ? '· Show all' : '· Show them'}</span>
            </div>
        </button>
    );
}

function StockRow({ stock: s, index, path, can, actions, onSaved, requests }: {
    stock: WarehouseStock;
    index: number;
    path: string | null;
    can: WarehouseCan;
    actions: WarehouseActions;
    /** The read again, after the level saved. */
    onSaved: () => void;
    requests: WarehouseData['requests'];
}) {
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    // Lane 7: the level edits in the opened row (on Enter or leaving it), never a dialog with Save.
    const [levelOpen, setLevelOpen] = useState(false);
    const onLevel = () => withViewTransition(() => setLevelOpen(true));
    // The line's note edits in the opened row too, saving itself.
    const [noteOpen, setNoteOpen] = useState(false);
    const saveNote = async (notes: string) => {
        const res = await rpcAction('warehouse:set_note', { stockId: s.id, notes });
        onSaved();
        return res;
    };
    // Lane 7: Edit commodity opens the commodity in this row, as the catalogue's row does.
    const [commodityOpen, setCommodityOpen] = useState(false);
    const { setActiveView } = useNavActions();
    const unit = unitOf(s);
    const facts = s.catalog?.catalogue ?? null;
    const keyed = s.catalog?.platformCommodityId != null;
    const flagged = isFlagged(s);
    const value = lineValue(s);
    const short = isBelowLevel(s);
    const fromAsks = requests.filter((r) => r.stockId === s.id && (r.status === 'pending' || r.status === 'approved')).reduce((n, r) => n + (r.approvedQuantity ?? r.requestedQuantity), 0);
    const fromContracts = Math.max(0, s.quantityReserved - fromAsks);
    const reservedTitle = [fromAsks > 0 ? `${grouped(fromAsks)} for withdrawals` : null, fromContracts > 0 ? `${grouped(fromContracts)} for marketplace contracts` : null].filter(Boolean).join(' · ');
    const sub = stockSub(s, s.catalog?.category ? CATEGORY_LABEL[s.catalog.category] : null);
    const menu = can.manage || (can.admin && s.catalog);
    const catalogue = facts ? (
        <>
            {facts.sellPerUnitUec !== null && <p className="text-ink-2">Sells <Money amount={facts.sellPerUnitUec} size="inline" tone="ink" />/{unit}</p>}
            <p className={facts.illegal ? 'font-medium text-risk' : 'text-dim'}>{catalogueWords(facts)}</p>
        </>
    ) : (
        <p className="text-dim">
            {keyed ? 'In the catalogue' : 'Org line'}
            {!keyed && can.admin && (
                <> · <ActionButton variant="link" size="sm" onClick={() => setActiveView(WAREHOUSE_PAGE_VIEW.catalogue)}>Link to the catalogue</ActionButton></>
            )}
        </p>
    );
    return (
        <li
            className={cx('lg-rise grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 px-5 py-3.5 items-center transition-colors hover:bg-well/40', ROW_GRID, flagged && 'bg-risk/5')}
            style={{ '--i': Math.min(index, 12) } as React.CSSProperties}
            data-testid={`stock-row-${s.id}`}
        >
            <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                    <p className="text-[13.5px] font-semibold text-ink truncate">{s.catalog?.name ?? 'A commodity'}</p>
                    <Chip tone="neutral" size="sm">{keyed ? 'Game' : 'Org'}</Chip>
                    {flagged && <i aria-hidden="true" className="fa-solid fa-triangle-exclamation text-[11px] text-risk" />}
                </div>
                {flagged
                    ? <p className="text-[11.5px] font-medium text-risk">The catalogue marks this illegal.</p>
                    : sub && <p className="text-[11.5px] text-dim truncate">{sub}</p>}
                {/* Between 48 and 64rem the catalogue's facts ride under the name. */}
                <div className="hidden @min-[48rem]:block @min-[64rem]:hidden mt-1 text-[11.5px]">{catalogue}</div>
            </div>
            <div className="min-w-0 justify-self-end @min-[48rem]:justify-self-stretch" data-testid="stock-held">
                {s.minLevel != null ? (
                    <LevelBar held={s.quantityOnHand} level={s.minLevel} unit={unit} words="below" />
                ) : (
                    <p className="text-[15px] font-bold text-ink tabular-nums whitespace-nowrap">{grouped(s.quantityOnHand)} <span className="text-[11px] font-medium text-dim">{unit}</span></p>
                )}
                <p className="mt-0.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-faint whitespace-nowrap">
                    {s.quantityReserved > 0
                        ? <span title={reservedTitle || undefined} className="text-warn">{grouped(s.quantityReserved)} reserved</span>
                        : s.minLevel == null ? 'No level' : short ? 'Below level' : null}
                </p>
            </div>
            <div className="min-w-0 col-span-2 @min-[48rem]:col-span-1">
                <PlaceLabel name={s.location?.name ?? 'No place'} path={path} />
                <p className="font-mono text-[10.5px] text-faint">{s.lastCountedAt ? `Counted ${fmt.date(s.lastCountedAt)}` : <StatusChip word="Not counted" size="sm" />}</p>
            </div>
            <div className="min-w-0 text-[12.5px] @min-[48rem]:hidden @min-[64rem]:block">{catalogue}</div>
            <div className="text-right" data-testid="stock-value">
                {value !== null ? <Money amount={value} size="row" tone="accent" /> : <span className="text-[12px] text-faint">Not priced</span>}
            </div>
            <div className="flex items-center justify-end gap-1.5 col-span-2 @min-[48rem]:col-span-1">
                {can.request && available(s) > 0 && (
                    <ActionButton variant="ghost" size="sm" onClick={() => actions.withdraw(s)} aria-label={`Withdraw ${s.catalog?.name ?? 'this'}`} className={TOOL_BUTTON}>Withdraw</ActionButton>
                )}
                {menu && <RowMenu stock={s} can={can} actions={actions} onLevel={onLevel} onNote={() => withViewTransition(() => setNoteOpen(true))} onCommodity={() => withViewTransition(() => setCommodityOpen(true))} />}
            </div>
            {s.notes && !(noteOpen && can.manage) && <p className="col-span-full text-[12.5px] text-mute whitespace-pre-wrap wrap-break-word" data-testid="stock-note">{s.notes}</p>}
            {noteOpen && can.manage && (
                <div className="col-span-full">
                    <div className={ROW_EDITOR} role="group" aria-label={`Note on ${s.catalog?.name ?? 'this line'}`} data-testid="edit-note">
                        <AutoField kind="area" label="Note" record={s.id} value={s.notes ?? ''} rows={2} maxLength={STOCK_NOTES_MAX} send={saveNote}
                            hint="Everyone who can see this stock can read it. Leave it empty for no note." />
                        <div><ActionButton variant="ghost" size="sm" onClick={() => withViewTransition(() => setNoteOpen(false))} className={TOOL_BUTTON}>Close</ActionButton></div>
                    </div>
                </div>
            )}
            {levelOpen && can.manage && (
                <div className="col-span-full">
                    <RowNumberEditor
                        name={`Level of ${s.catalog?.name ?? 'this line'}`}
                        label={`Keep at least (${unit})`}
                        record={s.id}
                        value={s.minLevel ?? null}
                        format={grouped}
                        parse={levelInput}
                        invalidWords="A whole number from 1 to 100,000,000."
                        hint={`Holding ${grouped(s.quantityOnHand)} ${unit} now.`}
                        placeholder="No level"
                        send={(minLevel) => rpcAction('warehouse:set_level', { stockId: s.id, minLevel })}
                        onSaved={onSaved}
                        clearLabel="No level"
                        onClose={() => withViewTransition(() => setLevelOpen(false))}
                        testId="set-level"
                        inputTestId="level-input"
                    />
                </div>
            )}
            {commodityOpen && can.admin && s.catalog && (
                <div className="col-span-full">
                    <CatalogueItemEditor item={s.catalog} onChanged={onSaved} onClose={() => withViewTransition(() => setCommodityOpen(false))} />
                </div>
            )}
        </li>
    );
}

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function RowMenu({ stock: s, can, actions, onLevel, onNote, onCommodity }: { stock: WarehouseStock; can: WarehouseCan; actions: WarehouseActions; onLevel: () => void; onNote: () => void; onCommodity: () => void }) {
    const [open, setOpen] = useState(false);
    const go = (fn: () => void) => () => { setOpen(false); fn(); };
    const empty = s.quantityOnHand === 0 && s.quantityReserved === 0;
    return (
        <Popover
            role="menu"
            label={`${s.catalog?.name ?? 'Line'} actions`}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button type="button" {...p} aria-label={`More for ${s.catalog?.name ?? 'this line'}`} className="inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg border border-line bg-ghost text-mute transition-colors duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            {can.manage && <button type="button" role="menuitem" className={ITEM} onClick={go(() => actions.adjust(s))}><i aria-hidden="true" className="fa-solid fa-sliders w-3.5 text-[11px] text-dim" />Count or adjust</button>}
            {can.manage && s.quantityOnHand > 0 && <button type="button" role="menuitem" className={ITEM} onClick={go(() => actions.transfer(s))}><i aria-hidden="true" className="fa-solid fa-right-left w-3.5 text-[11px] text-dim" />Transfer</button>}
            {can.manage && <button type="button" role="menuitem" className={ITEM} onClick={go(onLevel)}><i aria-hidden="true" className="fa-solid fa-gauge w-3.5 text-[11px] text-dim" />{s.minLevel != null ? 'Change the level' : 'Set a level'}</button>}
            {can.manage && <button type="button" role="menuitem" className={ITEM} onClick={go(onNote)}><i aria-hidden="true" className="fa-solid fa-note-sticky w-3.5 text-[11px] text-dim" />{s.notes ? 'Edit note' : 'Add a note'}</button>}
            {can.admin && s.catalog && <button type="button" role="menuitem" className={ITEM} onClick={go(onCommodity)}><i aria-hidden="true" className="fa-solid fa-pen w-3.5 text-[11px] text-dim" />Edit commodity</button>}
            {can.manage && empty && <button type="button" role="menuitem" className={cx(ITEM, 'text-risk hover:text-risk')} onClick={go(() => actions.deleteStock(s))}><i aria-hidden="true" className="fa-solid fa-trash w-3.5 text-[11px]" />Delete line</button>}
        </Popover>
    );
}

function FirstRun({ can, actions }: { can: WarehouseCan; actions: WarehouseActions }) {
    return (
        <section aria-label="No stock yet" className="lg-panel rounded-[13px] border border-line bg-panel px-6 py-8 flex flex-wrap items-center gap-x-6 gap-y-4 bg-linear-150 from-accent-soft to-transparent to-60%">
            <i aria-hidden="true" className="fa-solid fa-boxes-stacked text-[28px] text-accent" />
            <div className="min-w-0 flex-1">
                <p className="text-[17px] font-semibold text-ink">Nothing in the warehouse yet.</p>
                {!can.admin && !can.manage && <p className="mt-1 text-[13px] text-mute">A warehouse manager adds the first line.</p>}
            </div>
            {can.admin && <ActionButton variant="primary" size="md" icon={<i className="fa-solid fa-plus" />} onClick={actions.addCommodity}>Add a commodity</ActionButton>}
            {!can.admin && can.manage && <ActionButton variant="primary" size="md" icon={<i className="fa-solid fa-plus" />} onClick={actions.createStock}>Add stock</ActionButton>}
        </section>
    );
}

/**
 * The stock CSV, paged (`warehouse:export_csv`), with its progress and a Cancel; the file says how many rows it holds. A
 * header act (a phone's More menu); while it runs the header shows its Cancel instead.
 */
function useStockExport(): { run: () => void; cancel: () => void; progress: { fetched: number; total: number } | null } {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [progress, setProgress] = useState<{ fetched: number; total: number } | null>(null);
    const cancelRef = useRef(false);
    const run = async () => {
        cancelRef.current = false;
        setProgress({ fetched: 0, total: 0 });
        const rows: StockExportRow[] = [];
        let filename: string | null = null;
        let offset = 0;
        try {
            for (;;) {
                if (cancelRef.current) break;
                const page = await rpcAction('warehouse:export_csv', { offset, limit: CSV_PAGE }) as { rows?: StockExportRow[]; total?: number; nextOffset?: number | null; filename?: string } | null;
                if (!page || !Array.isArray(page.rows)) throw new Error('The export came back empty.');
                if (offset === 0) filename = page.filename || null;
                rows.push(...page.rows);
                setProgress({ fetched: rows.length, total: page.total ?? rows.length });
                if (page.nextOffset == null) break;
                offset = page.nextOffset;
            }
            if (cancelRef.current) {
                addToast('Export cancelled', null, '', { variant: 'info', description: `${grouped(rows.length)} rows read before the cancel.` });
                return;
            }
            const blob = new Blob([stockExportCsv(rows)], { type: 'text/csv;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename || `warehouse-${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            addToast('Stock exported', null, '', { variant: 'success', description: `${grouped(rows.length)} ${rows.length === 1 ? 'line' : 'lines'}.` });
        } catch (err) {
            addToast("The export didn't run", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setProgress(null);
        }
    };
    return { run: () => { if (!progress) void run(); }, cancel: () => { cancelRef.current = true; }, progress };
}
