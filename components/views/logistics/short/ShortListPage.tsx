import React, { useMemo, useRef, useState } from 'react';
import { ActionButton, FilterBar, Pager, PlaceLabel, Segmented, StatusChip, usePagedRows, usePageSize } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { withViewTransition } from '../../../../lib/motion';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import { moduleOn } from '../../../../lib/modules';
import { downloadCsv } from '../../../../lib/csv';
import { LogisticsBody } from '../LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from '../LogisticsHeader';
import HubPanel, { PanelLoading, PanelUnavailable } from '../HubPanel';
import { askQuantity, asksByLine, asksOffList, buyLines, grouped, lineAskKey, mergeShort, shortAct, shortCsv, SUPPLY_NAMESPACE, type ShortLine } from '../logisticsModel';
import type { LogisticsSupplyAsk, LogisticsSupplyStore } from '../../../../types';
import ShortMeasure from './ShortMeasure';
import SupplyOffers from './SupplyOffers';
import { fetchShort, fetchSupply } from '../logisticsReads';
import { useRead, useWindowSignals } from '../useRead';

const QM_SIGNAL = 'app:realtime:qm-armory-refresh';
/** An offer owes a manager a row and a close tells them nothing else: the notice relay is how the offers re-read on a commodity line. */
const MY_NOTICES = 'app:realtime:notification-update';

/**
 * Below level: every line held under the level the org set, kit and commodities in one list, worst first; the same list reads as the
 * rebuild list after an era. Kit on qm:view, commodities on warehouse:view, each with its module on; a line with no level is never
 * here. One list read two ways, each line bought or asked of members; a store's manager makes that choice and answers the offers in
 * place, and the buy list takes the lines to buy.
 */
export default function ShortListPage({ embedded = false }: { embedded?: boolean }) {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { setActiveView } = useNavActions();
    const features = orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined;
    const readKit = hasPermission('qm:view') && moduleOn(features, 'quartermaster');
    const readStock = hasPermission('warehouse:view') && moduleOn(features, 'warehouse');
    const canRestock = hasPermission('qm:manage') && moduleOn(features, 'quartermaster');
    const canAskStock = hasPermission('warehouse:manage') && moduleOn(features, 'warehouse');
    const manages = (store: LogisticsSupplyStore): boolean => (store === 'kit' ? canRestock : canAskStock);
    const kit = useRead(() => fetchShort('kit'), readKit);
    const stock = useRead(() => fetchShort('commodity'), readStock);
    const kitSupply = useRead(() => fetchSupply('kit'), readKit);
    const stockSupply = useRead(() => fetchSupply('commodity'), readStock);
    const reloadSupply = () => { kitSupply.reload(); stockSupply.reload(); };
    const reloadAll = () => { kit.reload(); stock.reload(); reloadSupply(); };
    useWindowSignals(reloadAll, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    useWindowSignals(reloadSupply, [MY_NOTICES]);
    const [kind, setKind] = useState<'all' | 'kit' | 'commodity'>('all');
    const [search, setSearch] = useState('');
    const [per, setPer] = usePageSize('logistics.short');
    const listRef = useRef<HTMLHeadingElement>(null);

    const reads = [readKit ? kit.state : null, readStock ? stock.state : null, readKit ? kitSupply.state : null, readStock ? stockSupply.state : null].filter((r): r is NonNullable<typeof r> => r !== null);
    const loading = reads.some((r) => r.status === 'loading');
    const kitData = kit.state.status === 'ok' && readKit ? kit.state.data : null;
    const stockData = stock.state.status === 'ok' && readStock ? stock.state.data : null;
    const lines = useMemo(() => mergeShort(kitData?.rows ?? [], stockData?.rows ?? []), [kitData, stockData]);
    const kitList = kitSupply.state.status === 'ok' && readKit ? kitSupply.state.data : null;
    const stockList = stockSupply.state.status === 'ok' && readStock ? stockSupply.state.data : null;
    // Not read, not known: the choice and the buy list wait on an answer, never a guess that nothing is asked.
    const askKnown = (store: LogisticsSupplyStore): boolean => (store === 'kit' ? kitList !== null : stockList !== null);
    const failedKitAsks = readKit && kitSupply.state.status === 'unavailable';
    const failedStockAsks = readStock && stockSupply.state.status === 'unavailable';
    const asks = useMemo(() => [...(kitList?.asks ?? []), ...(stockList?.asks ?? [])], [kitList, stockList]);
    const asked = useMemo(() => asksByLine(asks), [asks]);
    const toBuy = useMemo(() => buyLines(lines, asked), [lines, asked]);
    const offList = asksOffList(asks, lines).filter((a) => manages(a.store));
    const asksCut = (kitList?.meta.saturated ?? false) || (stockList?.meta.saturated ?? false)
        || (kitList?.offersMeta?.saturated ?? false) || (stockList?.offersMeta?.saturated ?? false);
    const q = search.trim().toLowerCase();
    const shown = lines.filter((l) => (kind === 'all' || l.kind === kind) && (!q || l.itemName.toLowerCase().includes(q) || (l.placeName ?? '').toLowerCase().includes(q)));
    const paged = usePagedRows(shown, per, `${kind}|${q}`);
    const total = (kitData?.total ?? 0) + (stockData?.total ?? 0);
    const levelled = (kitData?.levelled ?? 0) + (stockData?.levelled ?? 0);
    const cut = (kitData?.meta.saturated ?? false) || (stockData?.meta.saturated ?? false);
    const failedKit = readKit && kit.state.status === 'unavailable';
    const failedStock = readStock && stock.state.status === 'unavailable';
    const anyFailed = failedKit || failedStock;
    const both = readKit && readStock;

    if (!readKit && !readStock) return null;

    const askOf = (l: ShortLine): LogisticsSupplyAsk | null => { const k = lineAskKey(l); return k === null ? null : asked.get(k) ?? null; };

    const exportCsv = () => {
        const left = lines.length - toBuy.length;
        const window = `Below level, to buy, ${new Date().toISOString().slice(0, 10)}${cut ? `, from the first ${grouped(lines.length)} of ${grouped(total)}` : ''}${left > 0 ? `, ${grouped(left)} already requested from members left out` : ''}`;
        downloadCsv('below-level.csv', shortCsv(toBuy, window));
    };
    // The buy list is the page's action: in the header, or in the list's own head where the list sits inside another page.
    const buyList = !loading && toBuy.length > 0 && !failedKitAsks && !failedStockAsks
        ? <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-download" />} onClick={exportCsv}>Buy list</ActionButton>
        : undefined;

    const body = (
        <>
            {loading && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading stock levels" /></div>}
            {!loading && (
                <>
                    {lines.length > 0 && (
                        <FilterBar
                            label="Filter stock below level"
                            search={{ value: search, onChange: setSearch, placeholder: 'Item or place', label: 'Search stock below level' }}
                            quick={both ? {
                                label: 'Show', value: kind, defaultValue: 'all', onChange: (k) => withViewTransition(() => setKind(k as typeof kind)),
                                options: [
                                    { key: 'all', label: 'Everything', count: anyFailed ? null : total },
                                    { key: 'kit', label: 'Kit', count: kitData ? kitData.total : null },
                                    { key: 'commodity', label: 'Commodities', count: stockData ? stockData.total : null },
                                ],
                            } : undefined}
                            count={paged.pages > 1 || shown.length !== lines.length ? { shown: shown.length, total: lines.length, noun: 'lines', nounOne: 'line', order: 'worst first' } : undefined}
                            onClearAll={() => withViewTransition(() => { setKind('all'); setSearch(''); })}
                        />
                    )}
                    <div className="flex min-w-0 flex-col">
                    <section aria-label="Below level" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden">
                        <div className="flex flex-wrap items-end justify-between gap-4 px-5 py-5 bg-linear-150 from-risk/7 to-transparent to-60%">
                            <div className="flex items-baseline gap-3">
                                {anyFailed && total === 0 ? <StatusChip word="Unavailable" /> : (
                                    <>
                                        {/* With one read down, what loaded is a floor, never the whole. */}
                                        {anyFailed && <span className="text-[14px] text-ink-2">At least</span>}
                                        <span className={cx('text-[44px] font-bold leading-none tracking-[-0.03em] tabular-nums', total > 0 ? 'text-risk' : levelled > 0 ? 'text-ok' : 'text-mute')}>{grouped(total)}</span>
                                        <span className="text-[14px] text-ink-2">{total === 1 ? 'line below its level' : 'lines below their level'}</span>
                                    </>
                                )}
                            </div>
                            {embedded && buyList}
                        </div>
                        {cut && <p className="px-5 pb-3 text-[12px] text-warn">Showing the lowest {grouped(lines.length)} of {grouped(total)}.</p>}
                        {anyFailed && <PanelUnavailable what={failedKit && failedStock ? 'short list' : failedKit ? 'kit levels' : 'commodity levels'} onRetry={() => { kit.reload(); stock.reload(); }} />}
                        {(failedKitAsks || failedStockAsks) && <PanelUnavailable what="supply requests" onRetry={reloadSupply} />}
                        {asksCut && <p className="px-5 pb-3 text-[12px] text-warn">Showing the oldest supply requests only. An item may already be requested.</p>}
                        {shown.length === 0 && lines.length > 0 && <p className="px-5 py-5 border-t border-line-2 text-[13px] text-mute">No results</p>}
                        {lines.length === 0 && !anyFailed && (levelled > 0 ? (
                            <p className="flex items-center gap-2.5 px-5 py-5 border-t border-line-2 text-[13px] text-ink-2">
                                <i aria-hidden="true" className="fa-solid fa-circle-check text-ok" /> All levels met.
                            </p>
                        ) : <p className="px-5 py-5 border-t border-line-2 text-[13px] text-mute">No stock levels set</p>)}
                        {shown.length > 0 && <h2 ref={listRef} tabIndex={-1} className="sr-only">Items below level</h2>}
                        {shown.length > 0 && (
                            <ul className="border-t border-line-2 divide-y divide-line-2">
                                {paged.rows.map((l, i) => (
                                    <Line
                                        key={`${l.kind}-${l.refId}`}
                                        line={l}
                                        worst={paged.page === 1 && i === 0}
                                        act={l.kind === 'commodity' ? 'Open' : shortAct(l, canRestock)}
                                        onAct={() => setActiveView(l.kind === 'kit' ? 'quartermaster' : 'warehouse')}
                                        ask={askOf(l)}
                                        known={askKnown(l.kind)}
                                        manages={manages(l.kind)}
                                        onChanged={reloadAll}
                                    />
                                ))}
                            </ul>
                        )}
                    </section>
                    {shown.length > 0 && (
                        <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="lines" nounOne="line" order="worst first" focusRef={listRef} label="Below level pages"
                            size={per} onSize={setPer} onPage={(n) => withViewTransition(() => paged.setPage(n))} />
                    )}
                    </div>
                    {offList.length > 0 && <OffListAsks asks={offList} onChanged={reloadAll} />}
                </>
            )}
        </>
    );
    return embedded ? body : <><LogisticsHeader view="logistics-short" actions={buyList} /><LogisticsBody tabs={<StorePageTabs view="logistics-short" />}>{body}</LogisticsBody></>;
}

/** One close of an ask: told first when it ends offers, since each member is told in turn. Answers false when the manager thought better of it. */
function useCloseAsk(onChanged: () => void) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    return async (ask: LogisticsSupplyAsk, title: string): Promise<boolean> => {
        const live = ask.offers?.length ?? 0;
        if (live > 0) {
            const ok = await confirm({
                title,
                message: `${grouped(live)} ${live === 1 ? 'offer is' : 'offers are'} declined and the members notified.`,
                confirmText: 'Close request',
                variant: 'warning',
            });
            if (!ok) return false;
        }
        try {
            await rpcAction(`${SUPPLY_NAMESPACE[ask.store]}:close_supply`, { askId: ask.id });
            onChanged();
            return true;
        } catch (err) {
            addToast("Request not closed", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
            onChanged();
            return false;
        }
    };
}

/** Buy | Request from members, a store's manager only. The choice is the server's: an open ask is Request from members, none is Buy. */
function LinePlan({ line, ask, onChanged }: { line: ShortLine; ask: LogisticsSupplyAsk | null; onChanged: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const closeAsk = useCloseAsk(onChanged);
    // The press stands on screen until the re-read answers it (a press the server refuses goes back at once).
    const [pending, setPending] = useState<{ value: 'buy' | 'ask'; from: string | null } | null>(null);
    const current = ask?.id ?? null;
    if (pending && pending.from !== current) setPending(null);
    const busy = pending !== null && pending.from === current;
    const shown = busy ? pending.value : ask ? 'ask' : 'buy';

    const choose = async (value: string) => {
        if (busy || value === shown) return;
        if (value === 'ask') {
            setPending({ value: 'ask', from: current });
            try {
                await rpcAction(`${SUPPLY_NAMESPACE[line.kind]}:ask_supply`, line.kind === 'kit'
                    ? { catalogId: line.catalogId, placeId: line.placeId, quantity: askQuantity(line) }
                    : { stockId: line.refId, quantity: askQuantity(line) });
            } catch (err) {
                addToast("Supply request not sent", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
                setPending(null);
            }
            onChanged();
            return;
        }
        if (!ask) return;
        setPending({ value: 'buy', from: current });
        const closed = await closeAsk(ask, `Close supply request for ${line.itemName}?`);
        if (!closed) setPending(null);
    };

    return (
        <Segmented
            size="sm"
            label={`${line.itemName}: buy or request from members`}
            value={shown}
            onChange={(v) => { void choose(v); }}
            options={[{ value: 'buy', label: 'Buy' }, { value: 'ask', label: 'Request from members' }]}
            aria-busy={busy || undefined}
            className="justify-self-start max-md:[&>button]:min-h-10"
        />
    );
}

function Line({ line, worst, act, onAct, ask, known, manages, onChanged }: { line: ShortLine; worst: boolean; act: string; onAct: () => void; ask: LogisticsSupplyAsk | null; known: boolean; manages: boolean; onChanged: () => void }) {
    const gap = Math.max(0, line.minLevel - line.held);
    // A kit level under a custom name has no catalogue row to ask for: it is only ever bought.
    const plan = manages && known && lineAskKey(line) !== null;
    // The name column is capped so the measure sits beside the name, and the act closes the row.
    return (
        <li className={cx('grid gap-x-5 gap-y-2 px-5 py-3 items-center transition-colors hover:bg-well/40 grid-cols-[minmax(0,1fr)_auto] @min-[48rem]:grid-cols-[minmax(0,18rem)_minmax(12rem,auto)_minmax(0,1fr)_auto_6rem]', worst && 'bg-risk/5')} data-testid={`short-line-${line.kind}-${line.refId}`}>
            <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-ink truncate">{line.itemName}</p>
                <p className="text-[11.5px] text-dim truncate">{line.kind === 'kit' ? 'Kit' : 'Commodity'} · <PlaceLabel name={line.placeName} variant="inline" />{ask && !manages ? ' · requested from members' : ''}</p>
            </div>
            <ShortMeasure line={line} barClassName="w-28" className="col-span-2 @min-[48rem]:col-span-1 order-3 @min-[48rem]:order-none" />
            <span className="hidden @min-[48rem]:block font-mono text-[11px] text-dim tabular-nums whitespace-nowrap">short {grouped(gap)}{line.unit ? ` ${line.unit}` : ''}</span>
            <div className="col-span-2 @min-[48rem]:col-span-1 order-4 @min-[48rem]:order-none min-w-0">
                {plan && <LinePlan line={line} ask={ask} onChanged={onChanged} />}
            </div>
            <ActionButton variant={worst ? 'primary' : 'ghost'} size="sm" onClick={onAct} aria-label={`${act}: ${line.itemName}`} className="justify-self-end">{act}</ActionButton>
            {plan && ask && <div className="col-span-full order-5"><SupplyOffers ask={ask} onDone={onChanged} /></div>}
        </li>
    );
}

/** Asks with no line on this list (met since, or past its cut). Their offers still owe an answer, so a manager still answers them here. */
function OffListAsks({ asks, onChanged }: { asks: readonly LogisticsSupplyAsk[]; onChanged: () => void }) {
    const closeAsk = useCloseAsk(onChanged);
    return (
        <HubPanel title="Supply requests">
            <ul className="divide-y divide-line-2">
                {asks.map((a) => (
                    <li key={a.id} className="flex flex-col gap-2 px-4 py-3" data-testid={`off-list-ask-${a.id}`}>
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                            <div className="min-w-0">
                                <p className="text-[13.5px] font-semibold text-ink truncate">{a.itemName}</p>
                                <p className="text-[11.5px] text-dim truncate">
                                    {a.store === 'kit' ? 'Kit' : 'Commodity'}{a.placeName ? <> · <PlaceLabel name={a.placeName} variant="inline" /></> : null}
                                </p>
                            </div>
                            <ActionButton variant="ghost" size="sm" onClick={() => { void closeAsk(a, `Close supply request for ${a.itemName}?`); }} aria-label={`Close request: ${a.itemName}`}>Close request</ActionButton>
                        </div>
                        <SupplyOffers ask={a} onDone={onChanged} />
                    </li>
                ))}
            </ul>
        </HubPanel>
    );
}
