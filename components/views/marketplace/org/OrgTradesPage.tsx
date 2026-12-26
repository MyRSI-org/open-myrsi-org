import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import type { ContractCursor, ContractRow, ListingCursor, OrgListingRow, OrgOffer, OrgTradesBand } from '../../../../lib/marketplaceReads';
import { ActionButton, AgeStain, BackedBadge, MemberChip, Pager, QueueRow, RowTable, useCursorPages, usePageSize, type Column } from '../../../shared/ui';
import { switchOn } from '../../../../lib/modules';
import ListingSaleDialog from '../listings/ListingSaleDialog';
import { cx } from '../../../shared/ui/surface/cx';
import type { CursorPages } from '../../../shared/ui/surface/useCursorPages';
import ContractRail from '../contracts/ContractRail';
import { rowStanding } from '../contracts/contractModel';
import { MarketSkeleton, MarketUnavailable, TraderMark } from '../shared/marketParts';
import { kindWord, listingTypeWord, priceWords, uec } from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import {
    BAND_WORDS, ORG_TRADES_SIZES, bandCount, blocksWords, daysWaiting, landOrgTrades, listingStateOf, oldestWords,
    orgTradesPayload, remainingWords, rowSaleActs, waitedWords, waitingOnWords, type OrgTradesCounts, type StateTone,
} from './orgTradesModel';

/**
 * Never the Client role, which the dispatcher refuses by role id and the navigation never offers). The org's desk as three
 * queues, the kit QueueRow each, with the server's exact count (Unavailable in words where it could not be read, never 0):
 * Offers waiting, the oldest's age as the kit AgeStain; Contracts in flight; the org's listings. A queue opens its band below,
 * read alone (one band at a time, minimal hydration) and paged on its own keyset with the kit Pager: the offers OLDEST first,
 * each with how long it waited, whom it waits on and what accepting it would claim; the contracts with the rail; the listings
 * in every state, with what each still offers. A row opens its contract or its listing; a listing's row also takes it off sale
 * or puts it back on sale (back on sale only while the org trades as itself; neither on a listing a moderator took down). The
 * queues are a skeleton only before the first answer: once a band's read has failed with no counts yet, each says Unavailable
 * and can still be opened, so one failed band never locks the other two.
 */
export default function OrgTradesPage() {
    const [band, setBand] = useState<OrgTradesBand>('offers');
    const [counts, setCounts] = useState<OrgTradesCounts | null>(null);
    const [failed, setFailed] = useState(false);
    const markFailed = useCallback(() => setFailed(true), []);
    const [oldest, setOldest] = useState<{ at: string | null } | null>(null);
    const [now] = useState(() => Date.now());
    const takeOldest = useCallback((at: string | null) => setOldest({ at }), []);

    const queues: { band: OrgTradesBand; icon: string; tone: 'warn' | 'accent' | 'neutral' }[] = [
        { band: 'offers', icon: 'fa-hourglass-half', tone: 'warn' },
        { band: 'in_flight', icon: 'fa-truck-ramp-box', tone: 'accent' },
        { band: 'listings', icon: 'fa-tags', tone: 'neutral' },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="marketplace-org-trades" data-org-band={band}>
            <section aria-label="The org's queues" className="overflow-hidden rounded-[11px] border border-line bg-panel divide-y divide-line-2" data-testid="org-queues">
                {counts === null && !failed ? <MarketSkeleton rows={3} label="Counting the org's trades" /> : queues.map((q) => {
                    const n = counts !== null ? bandCount(counts, q.band) : null;
                    const offers = q.band === 'offers';
                    const oldestAt = offers && oldest !== null ? oldest.at : null;
                    return (
                        <QueueRow
                            key={q.band}
                            count={n}
                            title={BAND_WORDS[q.band].title}
                            meta={offers ? oldestWords(oldestAt, now) ?? undefined : undefined}
                            tone={q.tone}
                            hot={band === q.band}
                            age={offers && oldestAt !== null ? daysWaiting(oldestAt, now) : null}
                            aria-pressed={band === q.band}
                            data-testid={`org-queue-${q.band}`}
                            onClick={() => setBand(q.band)}
                        />
                    );
                })}
            </section>

            {band === 'offers' && <OffersBand now={now} onCounts={setCounts} onOldest={takeOldest} onFailed={markFailed} />}
            {band === 'in_flight' && <InFlightBand onCounts={setCounts} onFailed={markFailed} />}
            {band === 'listings' && <ListingsBand onCounts={setCounts} onFailed={markFailed} />}
        </div>
    );
}

/**
 * One band's list: the skeleton before page 1, Unavailable in words, "none" only on a read that succeeded, the Pager. A
 * read that failed is told to the page (`onFailed`), so the queues stop waiting on counts that are not coming.
 */
function BandList<R>({ band, pages, columns, rowKey, onRow, total, size, onSize, empty, onFailed }: {
    band: OrgTradesBand;
    pages: CursorPages<R>;
    columns: Column<R>[];
    rowKey: (r: R) => string;
    onRow: (r: R) => void;
    total: number | null;
    size: number;
    onSize: (n: number) => void;
    empty: string;
    onFailed: () => void;
}) {
    const headRef = useRef<HTMLHeadingElement>(null);
    useEffect(() => { if (pages.status === 'error') onFailed(); }, [pages.status, onFailed]);
    const words = BAND_WORDS[band];
    const rows = pages.rows;
    return (
        <section aria-labelledby={`org-band-${band}`} className="flex flex-col gap-3" data-testid={`org-band-${band}`}>
            <h2 id={`org-band-${band}`} ref={headRef} tabIndex={-1} className="flex items-baseline gap-3 font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent">
                <span>{words.title}</span>
                <span className="font-normal normal-case tracking-normal text-[11px] text-faint">{words.order}</span>
            </h2>
            {pages.status === 'error' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><MarketUnavailable what={words.title.toLowerCase()} onRetry={pages.retry} data-testid={`org-band-${band}-unavailable`} /></div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><MarketSkeleton rows={4} label={`Loading ${words.title.toLowerCase()}`} /></div>
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid={`org-band-${band}-empty`}>{empty}</p>
            )}
            {(rows.length > 0 || pages.page > 1) && (
                <>
                    <div key={pages.page} className="animate-rise">
                        <RowTable columns={columns} rows={rows} rowKey={rowKey} caption={words.title} onRowClick={onRow} />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel"><MarketUnavailable what={pages.rereadFailed ? 'this page again' : 'the next page'} onRetry={pages.retry} data-testid={`org-band-${band}-page-unavailable`} /></div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={total !== null ? Math.max(1, Math.ceil(total / size)) : null}
                        total={total}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        noun={words.noun}
                        nounOne={words.nounOne}
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={onSize}
                        sizes={ORG_TRADES_SIZES}
                        focusRef={headRef}
                        label={`${words.title} pages`}
                    />
                </>
            )}
        </section>
    );
}

const contractWhat = (r: ContractRow, ownOrgName: string) => (
    <span className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-[13px] font-semibold leading-tight text-ink" data-testid="org-row-title">{r.title}</span>
        <span className="truncate font-mono text-[10px] uppercase tracking-[0.04em] text-dim">{`${r.reference} · ${kindWord(r.kind)} · ${rowStanding(r)}`}</span>
        <span className="flex min-w-0 md:hidden"><TraderMark face={r.counterparty} ownOrgName={ownOrgName} link="none" className="max-w-full" /></span>
    </span>
);
const withColumn = <R extends ContractRow>(ownOrgName: string): Column<R> => ({
    key: 'with', header: 'With', width: 'minmax(0,0.9fr)', hideBelow: 'md', inRegion: false,
    render: (r) => <TraderMark face={r.counterparty} ownOrgName={ownOrgName} link="none" className="max-w-full" />,
});
const totalColumn = <R extends ContractRow>(): Column<R> => ({
    key: 'total', header: 'Total', width: '112px', numeric: true, hideBelow: 'lg', inRegion: false,
    render: (r) => <span className={r.totalUec === null ? 'text-[11.5px] text-dim' : 'text-ink-2'}>{r.totalUec !== null ? uec(r.totalUec) : 'No aUEC'}</span>,
});

function OffersBand({ now, onCounts, onOldest, onFailed }: { now: number; onCounts: (c: OrgTradesCounts) => void; onOldest: (at: string | null) => void; onFailed: () => void }) {
    const { rpcAction } = useData();
    const { openMarketplace } = useNavActions();
    const ownOrgName = useOwnOrgName();
    const [size, setSize] = usePageSize('marketplace-org-offers', ORG_TRADES_SIZES);
    const [total, setTotal] = useState<number | null>(null);
    const load = useCallback(async (cursor: ContractCursor | null) => {
        const page = landOrgTrades(await rpcAction('marketplace:org_trades', orgTradesPayload('offers', size, cursor)), 'offers');
        if (!page) throw new Error('marketplace:org_trades: not the read');
        onCounts(page.counts);
        setTotal(bandCount(page.counts, 'offers'));
        // Oldest first: page 1's first row is the oldest offer waiting.
        if (cursor === null) onOldest(page.rows[0]?.proposedAt ?? null);
        return { rows: page.rows, next: page.next };
    }, [rpcAction, size, onCounts, onOldest]);
    const pages = useCursorPages<OrgOffer, ContractCursor>(load, `offers|${size}`);
    const columns: Column<OrgOffer>[] = [
        { key: 'what', header: 'Offer', width: 'minmax(0,1.4fr)', phone: true, inRegion: false, render: (r) => contractWhat(r, ownOrgName) },
        withColumn<OrgOffer>(ownOrgName),
        {
            key: 'waiting', header: 'Waiting', width: 'minmax(0,1fr)', phone: true, inRegion: false,
            render: (r) => {
                const who = waitingOnWords(r);
                return (
                    <span className="flex min-w-0 flex-col gap-1" data-testid="org-offer-waiting" data-waiting-on={r.waitingOn ?? 'unknown'} data-age-days={daysWaiting(r.proposedAt, now)}>
                        <span className="truncate text-[12px] text-ink-2">{[waitedWords(r.proposedAt, now), who].filter(Boolean).join(' · ')}</span>
                        <AgeStain days={daysWaiting(r.proposedAt, now)} className="w-20" />
                    </span>
                );
            },
        },
        { key: 'blocks', header: 'What it blocks', width: 'minmax(0,1fr)', hideBelow: 'md', inRegion: false, render: (r) => <span className="truncate text-[12px] text-mute" data-testid="org-offer-blocks">{blocksWords(r)}</span> },
        totalColumn<OrgOffer>(),
    ];
    return (
        <BandList<OrgOffer>
            band="offers"
            pages={pages}
            columns={columns}
            rowKey={(r) => r.id}
            onRow={(r) => openMarketplace(null, { record: { kind: 'contract', id: r.id } })}
            total={total}
            size={size}
            onSize={setSize}
            empty="No offers wait on the org."
            onFailed={onFailed}
        />
    );
}

function InFlightBand({ onCounts, onFailed }: { onCounts: (c: OrgTradesCounts) => void; onFailed: () => void }) {
    const { rpcAction } = useData();
    const { openMarketplace } = useNavActions();
    const ownOrgName = useOwnOrgName();
    const [size, setSize] = usePageSize('marketplace-org-in-flight', ORG_TRADES_SIZES);
    const [total, setTotal] = useState<number | null>(null);
    const load = useCallback(async (cursor: ContractCursor | null) => {
        const page = landOrgTrades(await rpcAction('marketplace:org_trades', orgTradesPayload('in_flight', size, cursor)), 'in_flight');
        if (!page) throw new Error('marketplace:org_trades: not the read');
        onCounts(page.counts);
        setTotal(bandCount(page.counts, 'in_flight'));
        return { rows: page.rows, next: page.next };
    }, [rpcAction, size, onCounts]);
    const pages = useCursorPages<ContractRow, ContractCursor>(load, `in_flight|${size}`);
    const columns: Column<ContractRow>[] = [
        { key: 'what', header: 'Contract', width: 'minmax(0,1.4fr)', phone: true, inRegion: false, render: (r) => contractWhat(r, ownOrgName) },
        withColumn<ContractRow>(ownOrgName),
        { key: 'rail', header: 'Where it stands', width: 'minmax(0,1.5fr)', phone: true, inRegion: false, render: (r) => <ContractRail rail={r.rail} compact className="w-full" /> },
        totalColumn<ContractRow>(),
    ];
    return (
        <BandList<ContractRow>
            band="in_flight"
            pages={pages}
            columns={columns}
            rowKey={(r) => r.id}
            onRow={(r) => openMarketplace(null, { record: { kind: 'contract', id: r.id } })}
            total={total}
            size={size}
            onSize={setSize}
            empty="No contracts are in flight for the org."
            onFailed={onFailed}
        />
    );
}

const STATE_TONE: Readonly<Record<StateTone, string>> = Object.freeze({ ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', mute: 'text-dim' });

function ListingsBand({ onCounts, onFailed }: { onCounts: (c: OrgTradesCounts) => void; onFailed: () => void }) {
    const { rpcAction, orgMeta } = useData();
    const orgSelling = switchOn(orgMeta?.features, 'marketplace', 'org_selling');
    const [sale, setSale] = useState<{ row: OrgListingRow; read: OrgListingRow; mode: 'off' | 'on' } | null>(null);
    // A row's status after its act, shown at once over the row as read before it (`read`, that very object); the page on screen
    // is read again in place, whichever page it is, and the row that read brings is drawn as the server has it.
    const [moved, setMoved] = useState<Readonly<Record<string, { status: string; read: OrgListingRow }>>>({});
    const rowOf = (r: OrgListingRow): OrgListingRow => {
        const m = moved[r.id];
        return m && m.read === r ? { ...r, status: m.status } : r;
    };
    const { openMarketplace } = useNavActions();
    const [size, setSize] = usePageSize('marketplace-org-listings', ORG_TRADES_SIZES);
    const [total, setTotal] = useState<number | null>(null);
    const load = useCallback(async (cursor: ListingCursor | null) => {
        const page = landOrgTrades(await rpcAction('marketplace:org_trades', orgTradesPayload('listings', size, cursor)), 'listings');
        if (!page) throw new Error('marketplace:org_trades: not the read');
        onCounts(page.counts);
        setTotal(bandCount(page.counts, 'listings'));
        return { rows: page.rows, next: page.next };
    }, [rpcAction, size, onCounts]);
    const pages = useCursorPages<OrgListingRow, ListingCursor>(load, `listings|${size}`);
    const columns: Column<OrgListingRow>[] = [
        {
            key: 'what', header: 'Listing', width: 'minmax(0,1.5fr)', phone: true, inRegion: false,
            render: (raw) => {
                const r = rowOf(raw);
                const state = listingStateOf(r);
                return (
                    <span className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-[13px] font-semibold leading-tight text-ink" data-testid="org-listing-title">{r.title}</span>
                        <span className="flex min-w-0 items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em]">
                            <span className={cx('shrink-0 font-semibold', STATE_TONE[state.tone])} data-testid="org-listing-state">{state.word}</span>
                            <span className="truncate text-dim">{`${kindWord(r.kind)} · ${listingTypeWord(r.listingType)}`}</span>
                        </span>
                    </span>
                );
            },
        },
        { key: 'backed', header: 'Backed by', width: '108px', hideBelow: 'md', inRegion: false, render: (r) => <BackedBadge kind={r.backed} /> },
        { key: 'left', header: 'Still offered', width: '120px', numeric: true, phone: true, inRegion: false, render: (r) => <span className={r.quantity === null ? 'text-[11.5px] text-dim' : 'text-ink-2'} data-testid="org-listing-left">{remainingWords(r)}</span> },
        {
            key: 'price', header: 'Price', width: '132px', numeric: true, hideBelow: 'lg', inRegion: false,
            render: (r) => {
                const p = priceWords(r.priceUec, r.priceType, r.totalUec);
                return (
                    <span className="flex flex-col items-end">
                        <span className="text-ink-2">{p.unit}</span>
                        {p.under && <span className="text-[10.5px] text-dim">{p.under}</span>}
                    </span>
                );
            },
        },
        {
            key: 'by', header: 'Listed by', width: 'minmax(0,0.8fr)', hideBelow: 'xl', inRegion: false,
            render: (r) => (r.listedBy !== null
                ? <MemberChip userId={r.listedBy} density="inline" link="none" className="max-w-full" />
                : <span className="text-[11.5px] text-dim">A former member</span>),
        },
        {
            key: 'sale', header: <span className="sr-only">On sale</span>, width: '150px', align: 'end', hideBelow: 'md',
            render: (raw) => {
                const r = rowOf(raw);
                const can = rowSaleActs(r, orgSelling);
                if (can.takeOff) return <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setSale({ row: r, read: raw, mode: 'off' })} data-testid="org-listing-take-off">Take off sale</ActionButton>;
                if (can.putBack) return <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setSale({ row: r, read: raw, mode: 'on' })} data-testid="org-listing-put-back">Put back on sale</ActionButton>;
                return null;
            },
        },
    ];
    return (
        <>
        <BandList<OrgListingRow>
            band="listings"
            pages={pages}
            columns={columns}
            rowKey={(r) => r.id}
            onRow={(r) => openMarketplace(null, { record: { kind: 'listing', id: r.id } })}
            total={total}
            size={size}
            onSize={setSize}
            empty="The org has listed nothing yet."
            onFailed={onFailed}
        />
        {sale && (
            <ListingSaleDialog
                key={`${sale.row.id}|${sale.mode}`}
                mode={sale.mode}
                title={sale.row.title}
                expiresAt={sale.row.expiresAt}
                open
                onClose={() => setSale(null)}
                send={(patch) => rpcAction('marketplace:update_org_listing', { listingId: sale.row.id, ...patch })}
                onDone={() => {
                    setMoved((m) => ({ ...m, [sale.row.id]: { status: sale.mode === 'off' ? 'closed' : 'active', read: sale.read } }));
                    setSale(null);
                    pages.refresh(true);
                }}
            />
        )}
        </>
    );
}
