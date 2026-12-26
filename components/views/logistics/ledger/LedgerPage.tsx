import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, EraMark, FilterBar, Pager, StatusChip, useCursorPages, type BarFacet } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import { downloadCsv } from '../../../../lib/csv';
import { withViewTransition } from '../../../../lib/motion';
import type { LogisticsEraSummary, LogisticsMovementKind, LogisticsMovementRow, LogisticsMovementsPage } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from '../LogisticsHeader';
import { PanelLoading, PanelUnavailable } from '../HubPanel';
import {
    isEraEntry, isLoss, KIND_WORD, ledgerFilterOptions, ledgerWhere, movementAmount, movementsCsv, movementWhat, movementWho,
    matchesLine, matchesReason, NO_PLACE, pairTransfers, SOURCE_WORD, type LedgerLine,
} from '../logisticsModel';
import { fetchEra, fetchMovements } from '../logisticsReads';
import type { PageCounts } from '../storeNav';
import { useRead, useWindowSignals } from '../useRead';

const QM_SIGNAL = 'app:realtime:qm-armory-refresh';
type Filter = 'all' | LogisticsMovementKind | 'losses';
const KIND_LABEL: Record<LogisticsMovementKind, string> = { kit: 'Kit', commodity: 'Commodities', craft: 'Crafts' };
const GRID = '@min-[56rem]:grid-cols-[7.5rem_7rem_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,0.9fr)]';
const GRID_ONE_KIND = '@min-[56rem]:grid-cols-[7.5rem_minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,0.9fr)]';
const COMMODITY_ONLY: LogisticsMovementKind[] = ['commodity'];

export interface LedgerPageProps {
    /**
     * `warehouse`: Warehouse › Ledger (`warehouse-movements`), the same ledger read for commodities alone, with the
     * Reason and Line filters Warehouse's old Movements tab had, under Warehouse's page tabs.
     */
    scope?: 'logistics' | 'warehouse';
    /** The store's page-tab counts (Warehouse: the withdrawals waiting), so the tabs read the same on every page. */
    counts?: PageCounts;
}

type Cursor = NonNullable<LogisticsMovementsPage['next']>;

/**
 * 1k — the movements ledger: kit, commodities and crafts in one reading, newest first, each kind on its own
 * permission. Nothing here is editable: a mistake is corrected by a new entry where it was made. The first page is the
 * last 30 days; the kit Pager (Newer / Older over useCursorPages: a page already read comes back as it was) goes
 * further back. The filters are the kit FilterBar: Show as the quick row, Reason and Line as round facets over the
 * page on screen. A live change says "New movements" and offers the newest page, never pulling the reader off the page
 * they are on. The CSV (a header action) is every page read so far, filtered, and says how far back in its first row.
 */
export default function LedgerPage({ scope = 'logistics', counts }: LedgerPageProps) {
    const fmt = useFormatDate();
    const warehouse = scope === 'warehouse';
    const view = warehouse ? 'warehouse-movements' : 'logistics-movements';
    const [filter, setFilter] = useState<Filter>('all');
    const [reason, setReason] = useState<string | null>(null);
    const [line, setLine] = useState<string | null>(null);
    const kindsAsked = useMemo<LogisticsMovementKind[] | null>(
        () => (warehouse ? COMMODITY_ONLY : filter === 'all' || filter === 'losses' ? null : [filter]),
        [filter, warehouse],
    );
    // The kinds this viewer reads, from an unfiltered answer: a filtered answer names only the kind it was asked for,
    // so the pills are kept from the first one and never shrink to the pick.
    const [readable, setReadable] = useState<LogisticsMovementKind[]>([]);
    const [windowDays, setWindowDays] = useState(30);
    const [now] = useState(() => Date.now());
    const eras = useRead(fetchEra, true);
    const headingRef = useRef<HTMLHeadingElement>(null);

    const load = useCallback(async (cursor: Cursor | null) => {
        const page = await fetchMovements(kindsAsked, cursor);
        if (cursor === null) {
            if (kindsAsked === null) setReadable(page.kinds);
            setWindowDays(page.windowDays);
        }
        return { rows: page.rows, next: page.next };
    }, [kindsAsked]);
    const pages = useCursorPages<LogisticsMovementRow, Cursor>(load, kindsAsked === null ? 'all' : kindsAsked.join(','));

    // A live change (a write here or elsewhere) is offered, never forced: the newest page is read quietly and, when its
    // newest line is not the one page 1 opened on, a line says so with a way to see them. A check that fails says so
    // quietly with a way to try again (a dead feed is never silent), and draws nothing wrong.
    const firstId = pages.page === 1 && pages.status === 'ready' ? pages.rows[0]?.id ?? null : null;
    const [seen, setSeen] = useState<{ first: string | null; arrived: boolean }>({ first: null, arrived: false });
    const [probeFailed, setProbeFailed] = useState(false);
    if (firstId !== null && firstId !== seen.first) setSeen({ first: firstId, arrived: false });
    const seenFirst = firstId ?? seen.first;
    const probe = () => {
        fetchMovements(kindsAsked, null).then(
            (p) => {
                setProbeFailed(false);
                const top = p.rows[0]?.id ?? null;
                if (top !== null && top !== seenFirst) setSeen((s) => ({ ...s, arrived: true }));
            },
            () => setProbeFailed(true),
        );
    };
    useWindowSignals(probe, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    const showNewest = () => withViewTransition(() => { setSeen((s) => ({ ...s, arrived: false })); setProbeFailed(false); pages.reload(); });

    const rows = useMemo(() => pairTransfers([...pages.rows]), [pages.rows]);
    // The Reason and Line filters belong to commodities: they show on Warehouse › Ledger and when the roof's ledger is
    // narrowed to commodities.
    const stockFilters = warehouse || filter === 'commodity';
    const options = useMemo(() => ledgerFilterOptions(rows), [rows]);
    const keep = (r: LedgerLine) => {
        if (filter === 'losses' && !isLoss(r)) return false;
        if (stockFilters && reason !== null && !matchesReason(r, reason)) return false;
        if (stockFilters && line !== null && !matchesLine(r, line)) return false;
        return true;
    };
    const shown = rows.filter(keep);
    const eraNumber = useMemo(() => {
        const m = new Map<number, LogisticsEraSummary>();
        if (eras.state.status === 'ok') for (const e of eras.state.data.eras) m.set(e.id, e);
        return m;
    }, [eras.state]);
    // The page's own dates: page 1 is the window the server reads; a later page says its own span, never "since" (which
    // would read as everything since, when only this page is shown).
    const oldest = rows[rows.length - 1]?.at ?? null;
    const newest = rows[0]?.at ?? null;
    const pageSpan = oldest && newest
        ? (fmt.date(oldest) === fmt.date(newest) ? fmt.date(oldest) : `${fmt.date(oldest)} to ${fmt.date(newest)}`)
        : null;
    const reach = pages.page > 1 && pageSpan ? `Page ${pages.page} · ${pageSpan}` : `Last ${windowDays} days`;
    const span = pages.page > 1 ? 'on this page' : `in the last ${windowDays} days`;
    const narrowed = (stockFilters && (reason !== null || line !== null)) || filter === 'losses';
    // The rows on screen: a read that has answered, or the page being left while the next one is read.
    const ready = pages.status === 'ready' || pages.rows.length > 0;

    // A new Show reads page 1 again (useCursorPages' reset); the facets belong to the page they came from.
    const pick = (f: string) => withViewTransition(() => { setFilter(f as Filter); setReason(null); setLine(null); });
    const clearAll = () => withViewTransition(() => { setFilter('all'); setReason(null); setLine(null); });
    // The CSV is every page read under this Show (as Show older once loaded them into one list), filtered, and its first
    // row says how far back that reaches.
    const exportCsv = () => {
        const read = pairTransfers([...pages.readRows]).filter(keep);
        const back = pages.readRows[pages.readRows.length - 1]?.at ?? null;
        const parts = [
            pages.readPages > 1 && back ? `Movements, pages 1 to ${pages.readPages}, back to ${fmt.date(back)}` : `Movements, last ${windowDays} days`,
        ];
        if (pages.readPages < 2 && pages.hasOlder) parts.push('older ones on the next pages');
        if (filter === 'losses') parts.push('losses only');
        if (stockFilters && reason !== null) parts.push(`reason ${options.reasons.find((o) => o.key === reason)?.label ?? reason}`);
        if (stockFilters && line !== null) parts.push(`line ${options.lines.find((o) => o.key === line)?.label ?? line}`);
        downloadCsv(warehouse ? 'warehouse-movements.csv' : 'movements.csv', movementsCsv(read, parts.join(', ')));
    };

    const quick = [
        { key: 'all', label: 'Everything', count: null },
        ...(!warehouse && readable.length > 1 ? readable.map((k) => ({ key: k, label: KIND_LABEL[k], count: null })) : []),
        { key: 'losses', label: 'Losses only', count: null },
    ];
    const facet = (key: string, name: string, anyLabel: string, value: string | null, opts: { key: string; label: string }[], set: (v: string | null) => void): BarFacet => ({
        key, name, anyLabel, value, options: opts.map((o) => ({ value: o.key, label: o.label })),
        onChange: (v: string | number | null) => withViewTransition(() => set(v === null ? null : String(v))),
    });
    const facets: BarFacet[] = stockFilters && ready ? [
        ...(options.reasons.length > 1 || reason !== null ? [facet('reason', 'Reason', 'Every reason', reason, options.reasons, setReason)] : []),
        ...(options.lines.length > 1 || line !== null ? [facet('line', 'Line', 'Every line', line, options.lines, setLine)] : []),
    ] : [];

    return (
        <>
            <LogisticsHeader
                view={view}
                meta={reach}
                actions={ready && shown.length > 0
                    ? <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-download" />} onClick={exportCsv} className={TOOL_BUTTON}>Export CSV</ActionButton>
                    : undefined}
            />
            <LogisticsBody tabs={<StorePageTabs view={view} counts={counts} />}>
                <FilterBar
                    label="Filter the movements"
                    quick={{ label: 'Show', options: quick, value: filter, defaultValue: 'all', onChange: pick, tone: (k) => (k === 'losses' ? 'risk' : 'accent') }}
                    facets={facets}
                    onClearAll={clearAll}
                />
                {seen.arrived && (
                    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-accent-line bg-accent-soft px-4 py-2.5">
                        <p className="text-[12.5px] text-ink">New movements.</p>
                        <ActionButton variant="link" size="sm" onClick={showNewest}>Show the newest</ActionButton>
                    </div>
                )}
                {probeFailed && !seen.arrived && (
                    <p role="status" className="flex flex-wrap items-center gap-2 text-[12px] text-mute" data-testid="ledger-stale">
                        <StatusChip word="Unavailable" size="sm" /> Couldn&apos;t check for new movements.
                        <ActionButton variant="link" size="sm" onClick={probe}>Try again</ActionButton>
                    </p>
                )}
                {pages.status === 'loading' && pages.rows.length === 0 && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={6} label="Loading the movements" /></div>}
                {pages.status === 'error' && <div className="rounded-[13px] border border-line bg-panel"><PanelUnavailable what={pages.page > 1 || pages.rows.length > 0 ? 'the older movements' : 'the movements'} onRetry={pages.retry} /></div>}
                {ready && (
                    <div className="flex min-w-0 flex-col">
                    <section aria-label="Movements" className="lg-panel lg-ledger rounded-[13px] border border-line bg-panel overflow-hidden">
                        <h2 ref={headingRef} tabIndex={-1} className="sr-only">{`Movements, page ${pages.page}`}</h2>
                        <div aria-hidden="true" className={cx('hidden @min-[56rem]:grid gap-4 px-5 py-2.5 border-b border-line-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint', warehouse ? GRID_ONE_KIND : GRID)}>
                            <span>When</span>{!warehouse && <span>Kind</span>}<span>What happened</span><span>Who</span><span>Where</span>
                        </div>
                        {shown.length === 0 && (
                            <p className="px-5 py-5 text-[13px] text-mute">
                                {narrowed ? (filter === 'losses' && !(reason !== null || line !== null) ? `No losses ${span}.` : `Nothing matches ${span}.`) : `Nothing moved ${span}.`}
                            </p>
                        )}
                        <ul className="divide-y divide-line-2">
                            {shown.map((r) => <LedgerRow key={r.id} now={now} row={r} showKind={!warehouse} era={r.eraId !== null ? eraNumber.get(r.eraId)?.number ?? null : null} />)}
                        </ul>
                    </section>
                    <Pager className="mt-3"
                        page={pages.page}
                        pages={pages.hasOlder ? null : pages.page}
                        hasNext={pages.hasOlder}
                        words="time"
                        noun="movements"
                        nounOne="movement"
                        order="newest first"
                        busy={pages.status === 'loading'}
                        focusRef={headingRef}
                        label="Movement pages"
                        onPage={(n) => withViewTransition(() => (n > pages.page ? pages.older() : pages.newer()))}
                    />
                    </div>
                )}
            </LogisticsBody>
        </>
    );
}

function LedgerRow({ row: r, era, now, showKind }: { row: LedgerLine; era: number | null; now: number; showKind: boolean }) {
    const fmt = useFormatDate();
    const who = movementWho(r);
    const where = ledgerWhere(r);
    const loss = isLoss(r);
    const today = new Date(r.at).toDateString() === new Date(now).toDateString();
    const detail = [r.quality ?? null, r.note ?? null].filter(Boolean) as string[];
    // A withdrawal's verb already says it answered a request; a sale's contract is the source worth a chip.
    const contract = r.source === 'contract';
    return (
        <li className={cx('grid gap-x-4 gap-y-1 px-5 py-3 items-center transition-colors hover:bg-well/50 grid-cols-[minmax(0,1fr)_auto]', showKind ? GRID : GRID_ONE_KIND, loss && 'bg-risk/5')}>
            <time dateTime={r.at} className="font-mono text-[11px] uppercase text-dim tabular-nums order-2 @min-[56rem]:order-none text-right @min-[56rem]:text-left">
                {today ? `Today ${fmt.time(r.at)}` : fmt(r.at)}
            </time>
            {/* One kind on the page (Warehouse › Movements): no Kind column; an era's mark rides with what happened. */}
            {showKind && (
                <span className="order-3 @min-[56rem]:order-none flex items-center gap-2">
                    <Chip tone="neutral" size="sm">{KIND_WORD[r.kind]}</Chip>
                    {isEraEntry(r) && era !== null && <EraMark number={era} />}
                </span>
            )}
            <span className="order-1 @min-[56rem]:order-none min-w-0 text-[13px] text-ink">
                {!showKind && isEraEntry(r) && era !== null && <span className="mr-2 inline-flex align-middle"><EraMark number={era} /></span>}
                {loss ? <><span className="font-semibold text-risk">{r.reason === 'loss' ? 'Loss' : 'Destroyed'}</span><span className="text-ink-2"> · {movementAmount(r)}</span></> : movementWhat(r)}
                {(detail.length > 0 || contract) && (
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-dim">
                        {contract && <Chip tone="neutral" size="sm">{SOURCE_WORD.contract}</Chip>}
                        {detail.length > 0 && <span className="min-w-0 truncate" title={detail.join(' · ')}>{detail.join(' · ')}</span>}
                    </span>
                )}
            </span>
            <span className="order-4 @min-[56rem]:order-none min-w-0 text-[12.5px] text-ink-2 truncate">
                {who.from ?? 'Nobody recorded'}{who.to ? <> <i aria-hidden="true" className="fa-solid fa-arrow-right-long text-[10px] text-faint mx-1" /><span className="sr-only">to </span>{who.to}</> : null}
            </span>
            <span className="order-5 @min-[56rem]:order-none min-w-0 text-[12.5px] text-dim truncate">
                {/* A joined move names both ends, either of which may be no place; a regrade in place names its one place. */}
                {where.pair ? (
                    <>
                        {where.from ?? <span className="text-faint">{NO_PLACE}</span>}
                        {' '}<i aria-hidden="true" className="fa-solid fa-arrow-right-long text-[10px] text-faint mx-1" /><span className="sr-only">to </span>
                        {where.to ?? <span className="text-faint">{NO_PLACE}</span>}
                    </>
                ) : where.place ?? <span className="text-faint">{NO_PLACE}</span>}
            </span>
        </li>
    );
}
