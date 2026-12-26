import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, MonoLabel, Pager, useCursorPages, usePageSize } from '../../../shared/ui';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import apiService from '../../../../services/apiService';
import type { LedgerCursor, LedgerEntry, LedgerPage as LedgerPageData } from '../../../../types';
import { buildLedgerRegister } from '../../../../lib/ledgerSourceLine';
import type { FinancePageProps } from '../registry/types';
import { financeQuery } from '../useFinanceRead';
import { landLedgerPage } from '../shell/land';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { FINANCE_BODY } from '../shell/financePages';
import LedgerFilters from './LedgerFilters';
import { filterChoices } from './filterChoices';
import LedgerRegister, { type RegisterContext } from './LedgerRegister';
import { itemIds, itemKey } from './ledgerWords';
import ReverseDialog from './ReverseDialog';
import MemberMoneyLink from '../money/MemberMoneyLink';
import { downloadLedgerCsv, exportedWords, isLedgerExportResult, ledgerSearchGapWords } from './exportLedger';
import { EMPTY_LEDGER_FILTER, exportPayload, filterFromSeed, ledgerParams, type LedgerFilter } from './ledgerQuery';
import { LEDGER_SEARCH_MAX, parseLedgerSearch } from '../../../../lib/ledger';

/**
 * 1e — the Ledger (archetype A): the register, filtered on the server, counted exactly ("1,482 entries · newest
 * first"), opened in place, exported as the view. Balance after shows in booking order only (one account, Booked,
 * nothing else), as the server walks it.
 *
 * The filters are the kit FilterBar (LedgerFilters), and the register pages with the kit Pager on useCursorPages;
 * Older reads the page after the held one's keyset cursor, Newer steps back to a page already held, 25 entries a page
 * by default (the reader's 25 / 50 / 100, sent as `limit`). It replaces the button that loaded older entries under the
 * newer ones. The count is said once, on the footer ("Page 2 · 71 entries"); the bar carries the order.
 *
 * Realtime stays on page 1: while page 1 is on screen it re-reads in place when the bundle's ledger moves. On a later
 * page the page holds still and offers "New entries arrived" instead, which goes back to page 1, so a row the reader is
 * looking at never jumps away. A stale cursor (409 STALE_CURSOR: the ledger moved under it) drops the held pages and
 * reads page 1 again, never resending the same cursor.
 *
 * The search: one field leading the bar (reference, memo or member), sent a moment after the reader stops typing and
 * carried in the address as `q=` (replaced, never a history entry per letter). The server matches it only within what
 * this reader may see; an empty answer names the text and, outside the desk, says it searched what they can see; a
 * search that could not reach every entry says so once. Past 80 characters it is not sent, and says why.
 */
export default function LedgerPage({ shell }: FinancePageProps) {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [filter, setFilter] = useState<LedgerFilter>(() => ({ ...filterFromSeed(shell.takeLedgerSeed()), q: shell.search }));
    const { setSearch } = shell;
    // What is typed in the search field; sent as `filter.q` once the reader pauses (SEARCH_SETTLE_MS), and only when the
    // server would take it.
    const [draft, setDraft] = useState(() => filter.q ?? '');
    const draftCheck = parseLedgerSearch(draft);
    const draftProblem = 'problem' in draftCheck ? draftCheck.message : null;
    const problemId = useId();
    const [reverse, setReverse] = useState<LedgerEntry | null>(null);
    const [exporting, setExporting] = useState(false);
    const [now] = useState(() => Date.now());
    const [size, setSize] = usePageSize('finance-ledger');
    const headRef = useRef<HTMLHeadingElement>(null);
    // Each landed page's own facts (its total, order, partners, balances), keyed by its rows: the cursor hook holds rows.
    const [meta] = useState(() => new WeakMap<readonly LedgerEntry[], LedgerPageData>());
    // An approver may filter to anyone a page named (the desk reads any member's entries; nobody else may).
    const [named, setNamed] = useState<ReadonlyMap<number, string>>(() => new Map());
    const approver = shell.can.approve;
    // The refresh key page 1 was last read at.
    const [seenKey, setSeenKey] = useState<unknown>(shell.refreshKey);

    const load = useCallback(async (cursor: LedgerCursor | null) => {
        const page = landLedgerPage(await apiService.getStateSubset(financeQuery('finance_ledger', ledgerParams(filter, cursor, size))));
        if (!page) throw new Error('bad page');
        meta.set(page.entries, page);
        if (approver) {
            setNamed((was) => {
                const fresh = page.entries.filter((e) => e.counterparty && was.get(e.counterparty.id) !== e.counterparty.name);
                if (fresh.length === 0) return was;
                const next = new Map(was);
                for (const e of fresh) if (e.counterparty) next.set(e.counterparty.id, e.counterparty.name);
                return next;
            });
        }
        return { rows: page.entries, next: page.next };
    }, [filter, size, meta, approver]);
    const pages = useCursorPages<LedgerEntry, LedgerCursor>(load, `${JSON.stringify(filter)}|${size}`);
    const { reload, refresh } = pages;

    // A seed handed in while the page is already open (the Treasury's account row, then back here).
    const seed = shell.ledgerSeedTick;
    const [seenSeed, setSeenSeed] = useState(seed);
    if (seed !== seenSeed) {
        setSeenSeed(seed);
        const s = shell.takeLedgerSeed();
        if (s) {
            const next = filterFromSeed(s);
            setFilter(next);
            setSeenKey(shell.refreshKey);
            if (next.q !== filter.q) {
                setDraft(next.q ?? '');
                setSearch(next.q);
            }
        }
    }

    const applyFilter = (next: LedgerFilter) => {
        setFilter(next);
        setSeenKey(shell.refreshKey);
        if (next.q !== filter.q) {
            setDraft(next.q ?? '');
            setSearch(next.q);
        }
    };

    // The typed search goes out a moment after the last key (and at once when it is cleared), as a replace of the address.
    // (A realtime move under the page never restarts the wait: the refresh key is read when the search goes out.)
    const refreshKeyRef = useRef<unknown>(shell.refreshKey);
    useLayoutEffect(() => { refreshKeyRef.current = shell.refreshKey; });
    const sendSearch = useCallback((q: string | null) => {
        setFilter((f) => ({ ...f, q }));
        setSeenKey(refreshKeyRef.current);
        setSearch(q);
    }, [setSearch]);
    const typeSearch = (value: string) => {
        setDraft(value);
        const parsed = parseLedgerSearch(value);
        // Emptied: the whole ledger again, at once.
        if ('q' in parsed && parsed.q === null && filter.q !== null) sendSearch(null);
    };
    const draftQ = 'q' in draftCheck ? draftCheck.q : null;
    const filterQ = filter.q;
    useEffect(() => {
        if (draftQ === null || draftQ === filterQ) return undefined;
        const t = window.setTimeout(() => sendSearch(draftQ), SEARCH_SETTLE_MS);
        return () => window.clearTimeout(t);
    }, [draftQ, filterQ, sendSearch]);

    // The address moved under the page (Back, Forward, a link): its search is the page's.
    const [seenSearch, setSeenSearch] = useState(shell.search);
    if (shell.search !== seenSearch) {
        setSeenSearch(shell.search);
        if (shell.search !== filter.q) {
            setFilter({ ...filter, q: shell.search });
            setDraft(shell.search ?? '');
            setSeenKey(shell.refreshKey);
        }
    }

    const page = meta.get(pages.rows) ?? null;

    // STALE_CURSOR: the ledger moved under the cursor. Resending it would get the same 409, so read page 1 again. Only an
    // Older that failed (a page is held) can be one: a 409 on page 1 itself is a failure to show, never a reload loop.
    const staleCursor = pages.status === 'error' && page !== null && (pages.error as { status?: number } | null)?.status === 409;
    // The reload reads the ledger as it is now, so it is the refresh too: no second read of page 1 behind it.
    if (staleCursor && seenKey !== shell.refreshKey) setSeenKey(shell.refreshKey);
    useEffect(() => { if (staleCursor) reload(); }, [staleCursor, reload]);

    // Realtime: on page 1 a moved ledger is re-read in place; on a later page it is the "New entries arrived" line. An
    // Older pressed on page 1 and still out is left alone: the line shows on the page it lands on.
    const olderOut = pages.status === 'loading' && pages.rows.length > 0;
    const [refreshAsks, setRefreshAsks] = useState(0);
    if (pages.page === 1 && !olderOut && !staleCursor && seenKey !== shell.refreshKey) {
        setSeenKey(shell.refreshKey);
        setRefreshAsks((n) => n + 1);
    }
    const stale = pages.page > 1 && seenKey !== shell.refreshKey;
    const refreshRef = useRef(refresh);
    useLayoutEffect(() => { refreshRef.current = refresh; });
    useEffect(() => { if (refreshAsks > 0) refreshRef.current(); }, [refreshAsks]);
    const showNew = () => {
        setSeenKey(shell.refreshKey);
        reload();
    };

    const entries = pages.rows;
    const total = page ? page.total : null;
    // The search this page answered (the server's own words for it), and whether it reached every entry.
    const searched = page?.search ?? null;
    const booking = page?.order === 'booking';
    const items = useMemo(() => buildLedgerRegister(entries, page?.partners ?? []), [entries, page]);
    const firstFailed = pages.status === 'error' && page === null && !staleCursor;
    const olderFailed = pages.status === 'error' && page !== null && !staleCursor;

    // The entry the address names: open it when it is on the page; read it on its own when it is not.
    const addressed = shell.entry;
    const openKey = useMemo(() => {
        if (!addressed) return null;
        const hit = items.find((it) => itemIds(it).includes(addressed));
        return hit ? itemKey(hit) : null;
    }, [addressed, items]);
    const [loose, setLoose] = useState<{ id: string; entry: LedgerEntry | null } | null>(null);
    // On the shell's replace alone (a stable callback), so a parent render never cancels and re-sends this read.
    const { replace } = shell;
    const ready = page !== null;
    useEffect(() => {
        if (!addressed || openKey || !ready || loose?.id === addressed) return undefined;
        let cancelled = false;
        void (async () => {
            let entry: LedgerEntry | null;
            try {
                const raw = await apiService.getStateSubset(financeQuery('finance_ledger_detail', { id: addressed }));
                entry = raw && typeof raw === 'object' && typeof (raw as LedgerEntry).id === 'string' ? raw as LedgerEntry : null;
            } catch {
                entry = null;
            }
            if (cancelled) return;
            setLoose({ id: addressed, entry });
            if (!entry) replace('ledger', null);
        })();
        return () => { cancelled = true; };
    }, [addressed, openKey, ready, loose?.id, replace]);
    const looseEntry = loose && loose.id === addressed && !openKey ? loose.entry : null;

    const toggle = useCallback((key: string | null) => {
        if (key === null) { shell.open('ledger', null); return; }
        const it = items.find((x) => itemKey(x) === key);
        shell.open('ledger', it ? itemIds(it)[0] : null);
    }, [items, shell]);

    const exportView = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            const res = await rpcAction('finance:export_csv', exportPayload(filter, currentUser?.id ?? null));
            if (!isLedgerExportResult(res)) throw new Error('The file did not arrive.');
            downloadLedgerCsv(res);
            addToast('Exported', null, '', { variant: 'success', description: exportedWords(res) });
        } catch (err) {
            addToast('The export did not run', null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setExporting(false);
        }
    };

    const accountMap = useMemo(() => new Map(shell.accounts.map((a) => [a.id, a] as const)), [shell.accounts]);
    const ctx: RegisterContext = {
        operationName: shell.operationName,
        accounts: accountMap,
        format: (iso: string) => fmt(iso),
        day: (iso: string) => fmt.date(iso),
        time: (iso: string) => fmt.time(iso),
        canReverse: shell.can.manage,
        onReverse: setReverse,
        onOpenEntry: (id: string) => shell.open('ledger', id),
        balanceAfter: booking ? page?.balanceAfter ?? {} : undefined,
        showBalance: booking,
        // The text this page answered: marked where a row shows it (the reference, the title, the payee).
        mark: searched?.q ?? null,
    };
    // Clears only the search (the facets stay), at once.
    const clearSearch = () => {
        setDraft('');
        sendSearch(null);
    };
    const people = useMemo(
        () => (approver ? [...named].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) : []),
        [named, approver],
    );
    const choices = useMemo(() => filterChoices(shell.accounts, now, people), [shell.accounts, now, people]);

    // An org with nothing recorded gets no filter bar: there is nothing to filter yet.
    const nothingYet = total === 0 && !filterIsSet(filter);
    const alt = shell.accounts.find((a) => a.isActive && a.gameHandle)?.gameHandle ?? null;
    const order = booking ? 'booking order' : 'newest first';
    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page="ledger">
            <div className={FINANCE_BODY}>
            {!nothingYet && (
                <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line-2 bg-ground/92 px-4 py-3 backdrop-blur-[6px] md:px-6">
                    <LedgerFilters
                        filter={filter}
                        onChange={applyFilter}
                        choices={choices}
                        count={{ shown: total, noun: 'entries', nounOne: 'entry', order, narrowedOnly: true }}
                        search={{
                            value: draft,
                            onChange: typeSearch,
                            placeholder: 'Reference, memo or member',
                            label: 'Search reference, memo or member',
                            maxLength: LEDGER_SEARCH_MAX,
                            invalid: draftProblem !== null,
                            describedBy: problemId,
                        }}
                    />
                    {draftProblem && (
                        <p id={problemId} role="alert" className="basis-full text-[12px] text-risk" data-testid="ledger-search-problem">
                            {draftProblem}
                            {filter.q ? <span className="text-mute">{` Showing entries for “${filter.q}”.`}</span> : null}
                        </p>
                    )}
                    {/* Filtered to one member, their money is one press away (finance:approve; MemberMoneyLink gates). */}
                    {typeof filter.who === 'number' && <MemberMoneyLink id={filter.who} name={named.get(filter.who) ?? ''} />}
                </div>
            )}

            {stale && (
                <div className="flex items-center justify-between gap-3 border-b border-line-2 bg-accent-soft px-4 py-2 md:px-6 animate-rise" data-testid="ledger-new">
                    <span className="text-[12.5px] text-ink">New entries arrived.</span>
                    <ActionButton variant="link" size="sm" onClick={showNew} className="max-md:min-h-11">Show them</ActionButton>
                </div>
            )}

            {looseEntry && (
                <div className="border-b border-line-2 bg-panel-2">
                    <MonoLabel as="p" size="xs" tone="accent" className="px-4 pt-3 md:px-6">Opened from a link</MonoLabel>
                    <LedgerRegister items={[{ kind: 'entry', entry: looseEntry }]} ctx={ctx} openKey={looseEntry.id} onToggle={(k) => { if (k === null) shell.open('ledger', null); }} headerless />
                </div>
            )}

            {!ready && !firstFailed && <div className="px-4 py-6 md:px-6"><BlockSkeleton rows={8} label="Loading the ledger" /></div>}
            {firstFailed && <div className="px-4 py-6 md:px-6"><Unavailable what="the ledger" onRetry={pages.retry} /></div>}
            {ready && (
                total === 0 ? (
                    nothingYet ? (
                        <div className="animate-rise px-4 py-10 md:px-6 md:py-14" data-testid="ledger-empty">
                            <span aria-hidden="true" className="inline-flex size-10 items-center justify-center rounded-xl border border-accent-line bg-accent-soft text-accent">
                                <i className="fa-solid fa-scroll text-[14px]" />
                            </span>
                            <p className="mt-4 max-w-[560px] text-[14px] leading-[1.55] text-ink-2">
                                {alt
                                    ? shell.can.approve
                                        ? <>Nothing recorded yet. When a member sends aUEC to <span className="font-mono font-semibold text-accent">{alt}</span> and records it here, it appears for you to confirm.</>
                                        : <>Nothing recorded yet. Deposits go to <span className="font-mono font-semibold text-accent">{alt}</span>.</>
                                    : 'Nothing recorded yet. When a member records a deposit, it appears here.'}
                            </p>
                            {shell.can.deposit && (
                                <ActionButton variant="primary" size="sm" className="mt-4 max-md:min-h-11" onClick={shell.openDeposit} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />}>
                                    Record a deposit
                                </ActionButton>
                            )}
                        </div>
                    ) : searched ? (
                        <SearchEmpty
                            searched={searched}
                            onClearSearch={clearSearch}
                            onClearAll={filterIsSet({ ...filter, q: null }) ? () => applyFilter(EMPTY_LEDGER_FILTER) : null}
                            onRetry={showNew}
                        />
                    ) : (
                        <div className="px-4 py-10 md:px-6 text-[13px] text-ink-2 animate-rise" data-testid="ledger-empty">
                            Nothing matches these filters.
                            <ActionButton variant="link" size="sm" onClick={() => applyFilter(EMPTY_LEDGER_FILTER)} className="ml-2 max-md:min-h-11">
                                Clear the filters
                            </ActionButton>
                        </div>
                    )
                ) : (
                    <>
                        <h2 ref={headRef} tabIndex={-1} className="sr-only">{`Ledger entries, page ${pages.page.toLocaleString('en-GB')}`}</h2>
                        {searched?.partial && <SearchPartial gaps={searched.gaps} onRetry={showNew} />}
                        {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                        <div key={pages.page} className="animate-rise" data-ledger-page={pages.page}><LedgerRegister items={items} ctx={ctx} openKey={openKey} onToggle={toggle} /></div>
                        {olderFailed && <div className="px-4 pt-4 md:px-6"><Unavailable what="older entries" onRetry={pages.retry} /></div>}
                        <Pager docked
                            page={pages.page}
                            pages={null}
                            hasNext={pages.hasOlder}
                            busy={pages.status === 'loading'}
                            total={total}
                            noun={searched?.partial ? 'found' : 'entries'}
                            nounOne={searched?.partial ? 'found' : 'entry'}
                            words="time"
                            onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                            size={size}
                            onSize={setSize}
                            focusRef={headRef}
                            label="Ledger pages"
                            className="mt-1"
                        />
                    </>
                )
            )}

            {ready && total !== 0 && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 md:px-6">
                    {!booking && filter.account && filter.status !== 'booked' && (
                        <span className="text-[12px] text-mute">Pick Booked to see the balance after each entry.</span>
                    )}
                    {/* A search turns the balance walk off (it needs the whole account): say so where the column went. */}
                    {!booking && filter.account && filter.status === 'booked' && filter.q && !filter.type && !filter.category && filter.who === null && (
                        <span className="text-[12px] text-mute" data-testid="ledger-balance-search-hint">Clear the search to see the balance after each entry.</span>
                    )}
                    <ActionButton
                        variant="ghost"
                        size="sm"
                        className="ml-auto"
                        onClick={() => { void exportView(); }}
                        loading={exporting}
                        icon={<i className="fa-solid fa-file-arrow-down text-[11px]" aria-hidden="true" />}
                    >
                        Export this view
                    </ActionButton>
                </div>
            )}

            {reverse && (
                <ReverseDialog
                    entry={reverse}
                    ctx={ctx}
                    onClose={() => setReverse(null)}
                    onDone={() => { setReverse(null); if (pages.page > 1) showNew(); void shell.refresh(); }}
                />
            )}
            </div>
        </div>
    );
}

const filterIsSet = (f: LedgerFilter) => Object.values(f).some((v) => v !== null);

/** How long the search waits after the last key before it is sent. */
const SEARCH_SETTLE_MS = 300;

/**
 * An empty search, on the same tile as the ledger's other empty state: it names the text, says when it could not reach
 * every entry (never a confident "nothing"), and offers the way out: Clear the search (the facets stay), Clear all
 * filters when any is set, Try again when a read failed.
 */
function SearchEmpty({ searched, onClearSearch, onClearAll, onRetry }: {
    searched: NonNullable<LedgerPageData['search']>;
    onClearSearch: () => void;
    onClearAll: (() => void) | null;
    onRetry: () => void;
}) {
    return (
        <div className="animate-rise px-4 py-10 md:px-6 md:py-14" data-testid="ledger-empty">
            <span aria-hidden="true" className="inline-flex size-10 items-center justify-center rounded-xl border border-line bg-panel-2 text-mute">
                <i className="fa-solid fa-magnifying-glass text-[14px]" />
            </span>
            <p className="mt-4 max-w-[560px] text-[14px] leading-[1.55] text-ink-2" data-testid="ledger-search-empty">
                {'No entries match '}
                <span className="font-semibold text-ink">{`\u201C${searched.q}\u201D`}</span>.
                {searched.partial && <span className="text-warn">{` ${ledgerSearchGapWords(searched.gaps)}`}</span>}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onClearSearch} icon={<i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />}>
                    Clear the search
                </ActionButton>
                {onClearAll && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onClearAll}>Clear all filters</ActionButton>}
                {searched.gaps?.includes('reads') && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onRetry}>Try again</ActionButton>}
            </div>
        </div>
    );
}

/**
 * A search that could not reach every entry, said once over the list in its own band (as "New entries arrived" is),
 * with the next step: a longer search when it named too many members, Try again when a read failed.
 */
function SearchPartial({ gaps, onRetry }: { gaps: NonNullable<LedgerPageData['search']>['gaps']; onRetry: () => void }) {
    return (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-2 bg-warn/[0.06] px-4 py-2 md:px-6 animate-rise" data-testid="ledger-search-partial">
            <i className="fa-solid fa-triangle-exclamation text-[11px] text-warn" aria-hidden="true" />
            <span className="min-w-0 flex-1 text-[12.5px] text-ink">{ledgerSearchGapWords(gaps)}</span>
            {gaps?.includes('reads') && <ActionButton variant="link" size="sm" onClick={onRetry} className="max-md:min-h-11">Try again</ActionButton>}
        </div>
    );
}
