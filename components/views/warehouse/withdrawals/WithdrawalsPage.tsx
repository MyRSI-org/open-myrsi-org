import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, AgeStain, Banner, FilterBar, Money, MonoLabel, Pager, PlaceLabel, StatusChip, useCursorPages, usePageSize } from '../../../shared/ui';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import Field, { TextArea, TextInput } from '../../../shared/ui/surface/Field';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { withViewTransition } from '../../../../lib/motion';
import { moduleOn } from '../../../../lib/modules';
import type { WarehouseRequest, WithdrawalHaul } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import LogisticsHeader, { StorePageTabs } from '../../logistics/LogisticsHeader';
import { PageUnavailable, PanelLoading, PanelUnavailable } from '../../logistics/HubPanel';
import { HISTORY_TERM_MAX, LogisticsReadError, searchRefusal } from '../../logistics/logisticsReads';
import { isObj } from '../../logistics/logisticsModel';
import { useRead } from '../../logistics/useRead';
import { daysSince, dayWords } from '../../logistics/logisticsModel';
import type { WarehouseCan } from '../WarehouseView';
import type { WarehouseData } from '../useWarehouseData';
import {
    amount, approvedAmount, decisionLine, grouped, haulCells, memberHead, notApplied, orgAskWords, partAmount, REASON_WORD, WAREHOUSE_PAGE_VIEW, type HaulCell,
    waitingSummary, WITHDRAWAL_WORD, withdrawalFacts,
} from '../warehouseModel';

type Pill = 'pending' | 'approved' | 'mine' | 'history';
const REASON_MAX = 300;
/** An ask waiting this long reads in the warn tone (its stain already shows the wait). */
const LONG_WAIT_DAYS = 2;
/** The row's grid from 40rem: the dot, the ask, a fixed status track and a fixed acts track, so chips line up. */
const ASK_GRID = '@min-[40rem]:grid @min-[40rem]:grid-cols-[auto_minmax(0,1fr)_9.5rem_13.5rem]';

/**
 * 1i — withdrawals: a different queue from kit, because it is a different decision (can we let this go, and does it
 * leave us short). The oldest ask waiting leads as the decision card with what approving it leaves on the shelf and
 * what it is worth; approve all, approve part (an amount and why, clamped on the server), decline with a reason the
 * requester reads, or hand it over at once (v15's one-step fulfil). Approving holds the stock; Mark fulfilled moves it.
 * A member's own asks lead their page; History holds the closed ones.
 */
export default function WithdrawalsPage({ data, can }: { data: WarehouseData; can: WarehouseCan }) {
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { setActiveView } = useNavActions();
    const meId = currentUser?.id ?? null;
    const pending = useMemo(() => [...data.requests].filter((r) => r.status === 'pending').sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [data.requests]);
    const approved = useMemo(() => data.requests.filter((r) => r.status === 'approved'), [data.requests]);
    const mineOpen = useMemo(() => data.requests.filter((r) => r.requestedByUserId === meId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [data.requests, meId]);
    const [pill, setPill] = useState<Pill>(can.manage ? 'pending' : 'mine');
    const [picked, setPicked] = useState<string | null>(null);
    const [now] = useState(() => Date.now());
    const lines = useMemo(() => new Map(data.stock.map((s) => [s.id, s])), [data.stock]);

    // The closed asks are a read of their own (the open list holds pending and approved only), a page at a time from the
    // server: yours under your open ones on Mine (the session's member, on the server), everyone's on History. History's
    // search: a server term, read a moment after the last key.
    const [hq, setHq] = useState('');
    // A decision on this page re-reads the closed asks' first page in place (a later page stays as read).
    const [historyTick, setHistoryTick] = useState(0);

    const reloadAll = useCallback(() => { data.reload(); setHistoryTick((t) => t + 1); }, [data]);
    const summary = waitingSummary(data.requests);
    const focus = pending.find((r) => r.id === picked) ?? pending[0] ?? null;
    const head = memberHead(mineOpen);

    const pills = [
        ...(can.manage ? [
            { key: 'pending', label: 'Needs you', count: pending.length },
            { key: 'approved', label: 'Awaiting collection', count: approved.length },
        ] : []),
        { key: 'mine', label: 'Mine', count: mineOpen.length },
        { key: 'history', label: 'History', count: null },
    ];

    return (
        <>
            <LogisticsHeader
                view="warehouse-withdrawals"
                meta={data.status === 'ok' && can.manage ? (summary.words ?? 'Nothing waiting') : undefined}
                actions={can.request ? <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-boxes-stacked" />} onClick={() => setActiveView(WAREHOUSE_PAGE_VIEW.stock)} className={TOOL_BUTTON}>Ask for stock</ActionButton> : undefined}
            />
            <LogisticsBody tabs={<StorePageTabs view="warehouse-withdrawals" counts={{ 'warehouse-withdrawals': { n: data.status === 'ok' ? summary.count : null, urgent: can.manage } }} />}>
                {data.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading the withdrawals" /></div>}
                {data.status === 'unavailable' && <PageUnavailable what="the withdrawals" onRetry={data.reload} />}
                {data.status === 'ok' && (
                    <>
                        {!can.manage && (
                            <section aria-label="Your asks" className="lg-panel flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-[13px] border border-line bg-panel px-5 py-5 bg-linear-150 from-accent-soft to-transparent to-55%" data-testid="withdrawals-head">
                                <span className={cx('text-[44px] font-bold leading-none tracking-[-0.03em] tabular-nums', head.n > 0 ? 'text-ink' : 'text-mute')}>{grouped(head.n)}</span>
                                <span className="text-[14px] text-ink-2">{head.words}</span>
                            </section>
                        )}
                        <FilterBar
                            label="Filter the withdrawals"
                            search={pill === 'history' ? { value: hq, onChange: setHq, placeholder: 'Member or item', label: 'Search the withdrawal history', maxLength: HISTORY_TERM_MAX } : undefined}
                            quick={{ label: 'Show', options: pills, value: pill, defaultValue: can.manage ? 'pending' : 'mine', onChange: (k) => withViewTransition(() => setPill(k as Pill)), tone: (k) => (k === 'pending' ? 'accent' : 'neutral') }}
                            onClearAll={() => withViewTransition(() => { setPill(can.manage ? 'pending' : 'mine'); setHq(''); })}
                        />
                        {pill === 'pending' && can.manage && (
                            pending.length === 0 ? (
                                <section className="lg-panel flex items-center gap-3 rounded-[13px] border border-line bg-panel px-5 py-5">
                                    <i aria-hidden="true" className="fa-solid fa-circle-check text-ok" />
                                    <p className="text-[14px] text-ink-2">Nothing waiting.{approved.length > 0 ? ` ${grouped(approved.length)} awaiting collection.` : ''}</p>
                                    {approved.length > 0 && <ActionButton variant="link" size="sm" onClick={() => withViewTransition(() => setPill('approved'))} className="ml-auto">Show them</ActionButton>}
                                </section>
                            ) : (
                                <>
                                    {focus && (
                                        <DecisionCard
                                            key={focus.id}
                                            req={focus}
                                            line={lines.get(focus.stockId) ?? null}
                                            now={now}
                                            onDone={() => { setPicked(null); reloadAll(); }}
                                        />
                                    )}
                                    {(pending.length > 1 || approved.length > 0) && (
                                        <RowList label="Also waiting">
                                            {pending.filter((r) => r.id !== focus?.id).map((r) => (
                                                <AskRow key={r.id} req={r} now={now} meId={meId}>
                                                    <ActionButton variant="ghost" size="sm" onClick={() => withViewTransition(() => setPicked(r.id))} className={TOOL_BUTTON}>Decide</ActionButton>
                                                </AskRow>
                                            ))}
                                            {/* 1i: the approved ones sit under the decision, waiting to be collected. */}
                                            {approved.map((r) => <AskRow key={r.id} req={r} now={now} meId={meId}><Decided req={r} can={can} meId={meId} onDone={reloadAll} /></AskRow>)}
                                        </RowList>
                                    )}
                                </>
                            )
                        )}
                        {pill === 'approved' && can.manage && (
                            approved.length === 0
                                ? <p className="rounded-[13px] border border-line bg-panel px-5 py-5 text-[13px] text-mute">Nothing awaiting collection.</p>
                                : (
                                    <RowList label="Awaiting collection">
                                        {approved.map((r) => <AskRow key={r.id} req={r} now={now} meId={meId}><Decided req={r} can={can} meId={meId} onDone={reloadAll} /></AskRow>)}
                                    </RowList>
                                )
                        )}
                        {pill === 'mine' && (
                            <>
                                {mineOpen.length > 0 && (
                                    <RowList label="Your open asks">
                                        {mineOpen.map((r) => (
                                            <AskRow key={r.id} req={r} now={now} meId={meId} showStatus>
                                                <Decided req={r} can={can} meId={meId} onDone={reloadAll} />
                                            </AskRow>
                                        ))}
                                    </RowList>
                                )}
                                <WithdrawalHistory rpc={rpcAction} term="" tick={historyTick} now={now} meId={meId} mine emptyWords={mineOpen.length === 0 ? "You haven't asked for any stock." : null} />
                            </>
                        )}
                        {pill === 'history' && <WithdrawalHistory rpc={rpcAction} term={hq} tick={historyTick} now={now} meId={meId} />}
                    </>
                )}
            </LogisticsBody>
        </>
    );
}

/** A Warehouse History cursor: the last ask's created_at and id (lib/db/historyPage.ts). */
type HistoryCursor = { before: string; beforeId: string };
const isHistoryCursor = (v: unknown): v is HistoryCursor => isObj(v) && typeof v.before === 'string' && typeof v.beforeId === 'string';
/** How long History's search waits after the last key before it reads. */
const HISTORY_SEARCH_WAIT_MS = 300;

/** A page of Warehouse History (`warehouse:list_withdrawals` paged, warehouse:view); the server clamps `size`. `mine`: your own. */
async function fetchHistoryPage(rpc: (action: string, payload?: unknown) => Promise<unknown>, cursor: HistoryCursor | null, term: string, size: number, mine = false) {
    const raw = await rpc('warehouse:list_withdrawals', { paged: true, limit: size, ...(mine ? { mine: true } : {}), ...(term ? { term } : {}), ...(cursor ? { cursor } : {}) });
    if (!isObj(raw) || !Array.isArray(raw.rows) || !(raw.next === null || isHistoryCursor(raw.next))) throw new LogisticsReadError('the history');
    return { rows: raw.rows as WarehouseRequest[], next: raw.next };
}

/**
 * History is every closed ask, a page at a time from the server (newest first, keyset on when each was asked, so a page
 * neither repeats nor skips one), each older page a press of Older away. The search is a member who asked or an item, matched
 * on the server across the whole history. A search the server refuses says why in place. `mine`: Mine's closed asks, the
 * viewer's own (never a window of 200 with no pager), with no search; an empty first page says `emptyWords`, or nothing while
 * the viewer has open asks above it.
 */
function WithdrawalHistory({ rpc, term, tick, now, meId, mine = false, emptyWords = 'Nothing closed yet.' }: {
    rpc: (action: string, payload?: unknown) => Promise<unknown>;
    term: string;
    tick: number;
    now: number;
    meId: number | null;
    mine?: boolean;
    emptyWords?: string | null;
}) {
    const [per, setPer] = usePageSize(mine ? 'warehouse.mine' : 'warehouse.history');
    const headingRef = useRef<HTMLHeadingElement>(null);
    const sent = useDebouncedValue(term.trim(), HISTORY_SEARCH_WAIT_MS);
    const load = useCallback((cursor: HistoryCursor | null) => fetchHistoryPage(rpc, cursor, sent, per, mine), [rpc, sent, per, mine]);
    const pages = useCursorPages<WarehouseRequest, HistoryCursor>(load, `${mine ? 'mine' : 'all'}|${sent}|${per}`);
    const what = mine ? 'your closed asks' : 'the history';
    const { refresh } = pages;
    const seenTickRef = useRef(tick);
    useEffect(() => {
        if (tick === seenTickRef.current) return;
        seenTickRef.current = tick;
        refresh();
    }, [tick, refresh]);
    const refused = pages.status === 'error' ? searchRefusal(pages.error) : null;

    // A refused search, or a first page that read empty: one line in the panel (the refusal in the risk tone, said aloud).
    const emptyFirst = pages.status === 'ready' && pages.rows.length === 0 && pages.page === 1;
    if (emptyFirst && !sent && emptyWords === null) return null;
    const empty = emptyFirst ? (sent ? `No closed ask matches "${sent}".` : emptyWords) : null;
    const note = refused ?? empty;
    if (note !== null) {
        return <p role={refused ? 'alert' : undefined} className={cx('rounded-[13px] border border-line bg-panel px-5 py-5 text-[13px]', refused ? 'text-risk' : 'text-mute')} data-testid={refused ? 'history-refused' : 'history-empty'}>{note}</p>;
    }
    if (pages.rows.length === 0 && pages.page === 1) {
        return (
            <div className="rounded-[13px] border border-line bg-panel">
                {pages.status === 'error' ? <PanelUnavailable what={what} onRetry={pages.retry} /> : <PanelLoading rows={4} label={`Loading ${what}`} />}
            </div>
        );
    }
    return (
        <div className="flex min-w-0 flex-col gap-3" data-testid={mine ? 'withdrawals-mine-closed' : 'withdrawal-history'}>
            <h2 ref={headingRef} tabIndex={-1} className="sr-only">{mine ? 'Your closed asks' : 'Withdrawal history'}</h2>
            <RowList label={mine ? 'Your closed asks' : 'History'} key={pages.page}>
                {pages.rows.map((r) => <AskRow key={r.id} req={r} now={now} meId={meId} showStatus />)}
                {pages.status === 'error' && <li><PanelUnavailable what="the next page" onRetry={pages.retry} /></li>}
            </RowList>
            <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} unsure={pages.unsure} busy={pages.status === 'loading'} noun="asks" nounOne="ask" order="newest first"
                words="time" focusRef={headingRef} label={mine ? 'Your closed asks pages' : 'History pages'} size={per} onSize={setPer}
                onPage={(n) => withViewTransition(() => (n > pages.page ? pages.older() : pages.newer()))} />
        </div>
    );
}

function RowList({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <section aria-label={label} className="lg-panel @container rounded-[13px] border border-line bg-panel overflow-hidden">
            <ul className="divide-y divide-line-2">{children}</ul>
        </section>
    );
}

/** One ask as a row: what, who (left out when it is yours), when and where; its decision line; status and acts in fixed tracks. */
function AskRow({ req, now, meId, showStatus = false, children }: { req: WarehouseRequest; now: number; meId: number | null; showStatus?: boolean; children?: React.ReactNode }) {
    const fmt = useFormatDate();
    const unit = req.stock?.catalog?.unit?.trim() || 'units';
    const waited = req.status === 'pending' ? daysSince(req.createdAt, now) : null;
    const approvedDays = req.status === 'approved' && req.approvedAt ? daysSince(req.approvedAt, now) : null;
    const when = approvedDays !== null
        ? `Approved ${approvedDays === 0 ? 'today' : `${dayWords(approvedDays)} ago`}`
        : waited !== null
            ? (waited === 0 ? 'Asked today' : `Waiting ${dayWords(waited)}`)
            : `Asked ${fmt.date(req.createdAt)}`;
    const long = waited !== null && waited >= LONG_WAIT_DAYS;
    const answer = decisionLine(req);
    const orgAsk = orgAskWords(req);
    const mine = orgAsk === null && req.requestedByUserId === meId;
    return (
        <li className={cx('lg-rise flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5', ASK_GRID)} data-testid={`ask-${req.id}`}>
            <span aria-hidden="true" className={cx('size-2 shrink-0 rounded-full', req.status === 'pending' ? 'bg-warn' : req.status === 'approved' ? 'bg-ok' : 'bg-line-strong')} />
            <div className="min-w-0 flex-1 basis-56">
                <p className="text-[13.5px] text-ink">
                    <span className="font-semibold tabular-nums">{amount(approvedAmount(req), unit)}</span>{' '}
                    <span className="font-semibold">{req.stock?.catalog?.name ?? 'stock'}</span>
                    {!mine && <span className="text-dim" data-org-ask={orgAsk !== null ? '' : undefined}> · {orgAsk ?? req.requestedBy?.name ?? 'A member'}</span>}
                </p>
                <p className="text-[11.5px] text-dim">
                    <span className={cx(long && 'font-medium text-warn')}>{when}</span>
                    {req.stock?.location?.name ? <> · at <PlaceLabel name={req.stock.location.name} variant="inline" /></> : null}
                    {req.reasonCategory ? ` · ${REASON_WORD[req.reasonCategory] ?? req.reasonCategory}` : ''}
                </p>
                {answer && <p className={cx('mt-0.5 text-[12px]', req.status === 'denied' ? 'text-risk' : 'text-ink-2')}>{answer}</p>}
            </div>
            <div className="flex min-w-0 items-center gap-2.5 @max-[40rem]:empty:hidden">
                {showStatus && <StatusChip word={req.status === 'pending' && mine ? 'Pending' : WITHDRAWAL_WORD[req.status]} size="sm" />}
                {waited !== null && !showStatus && <AgeStain days={waited} className="w-16" />}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 @max-[40rem]:empty:hidden">{children}</div>
        </li>
    );
}

/** The acts on an ask already decided (or the requester's own): Mark fulfilled and Decline for a manager, Cancel for its owner. */
function Decided({ req, can, meId, onDone }: { req: WarehouseRequest; can: WarehouseCan; meId: number | null; onDone: () => void }) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [busy, setBusy] = useState(false);
    const [declining, setDeclining] = useState(false);
    const open = req.status === 'pending' || req.status === 'approved';
    const mine = req.requestedByUserId === meId;
    const unit = req.stock?.catalog?.unit?.trim() || 'units';

    const act = async (action: string, payload: Record<string, unknown>, done: string) => {
        setBusy(true);
        try {
            const res = await rpcAction(action, { requestId: req.id, ...payload });
            // Another manager got there first: the server moved nothing, so the toast never claims it did.
            if (notApplied(res)) addToast('Already decided', null, '', { variant: 'info', description: `${req.stock?.catalog?.name ?? 'This ask'} was answered elsewhere.` });
            else addToast(done, null, '', { variant: 'success', description: `${amount(approvedAmount(req), unit)} ${req.stock?.catalog?.name ?? ''}`.trim() });
            onDone();
        } catch (err) {
            addToast("That didn't go through", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(false);
        }
    };
    const fulfil = async () => {
        const onHand = req.stock?.quantityOnHand;
        const enough = typeof onHand !== 'number' || onHand >= approvedAmount(req);
        const ok = await confirm({
            title: 'Mark fulfilled',
            message: enough
                ? `${amount(approvedAmount(req), unit)} of ${req.stock?.catalog?.name ?? 'stock'} leaves ${req.stock?.location?.name ?? 'the shelf'}.`
                : `Only ${amount(onHand ?? 0, unit)} is on the shelf. It will be refused until it is restocked.`,
            confirmText: 'Mark fulfilled',
            variant: enough ? 'info' : 'warning',
        });
        if (ok) await act('warehouse:fulfil_withdrawal', {}, 'Marked fulfilled');
    };
    const cancel = async () => {
        const ok = await confirm({ title: 'Cancel this ask?', message: 'The stock it held goes back on the shelf.', confirmText: 'Cancel the ask', variant: 'warning' });
        if (ok) await act('warehouse:cancel_withdrawal', {}, 'Ask cancelled');
    };

    if (declining) {
        return <DeclineForm busy={busy} onBack={() => setDeclining(false)} onDecline={(reason) => act('warehouse:deny_withdrawal', { denialReason: reason }, 'Declined')} compact />;
    }
    return (
        <>
            {can.manage && req.status === 'approved' && <ActionButton variant="ghost" size="sm" onClick={() => setDeclining(true)} disabled={busy} className={TOOL_BUTTON}>Decline</ActionButton>}
            {can.manage && req.status === 'approved' && <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-check" />} onClick={() => { void fulfil(); }} loading={busy} className={TOOL_BUTTON}>Mark fulfilled</ActionButton>}
            {mine && open && can.request && <ActionButton variant="ghost" size="sm" onClick={() => { void cancel(); }} loading={busy} className={TOOL_BUTTON}>Cancel</ActionButton>}
        </>
    );
}

function DeclineForm({ busy, onBack, onDecline, compact = false }: { busy: boolean; onBack: () => void; onDecline: (reason: string) => void; compact?: boolean }) {
    const [reason, setReason] = useState('');
    const [tried, setTried] = useState(false);
    const t = reason.trim();
    const problem = t.length === 0 ? 'Say why.' : t.length > REASON_MAX ? `At most ${REASON_MAX} characters.` : null;
    return (
        <form
            className={cx('flex flex-col gap-3', compact ? 'basis-full' : 'w-full')}
            onSubmit={(e) => { e.preventDefault(); setTried(true); if (!problem) onDecline(t); }}
            data-testid="decline-form"
        >
            <Field label="Why it is declined" required error={tried && problem ? problem : undefined} hint={`${t.length} / ${REASON_MAX}`}>
                <TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="danger" size="sm" type="submit" loading={busy}>Decline</ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={onBack} disabled={busy}>Back</ActionButton>
            </div>
        </form>
    );
}

/** NEEDS HAULING or ORG CAN CREW: a figure, a shape while it is read, or Unavailable; never 0 for "could not tell". */
function HaulFact({ label, cell, testId, onRetry }: { label: string; cell: HaulCell; testId: string; onRetry?: () => void }) {
    return (
        <div className="min-w-0">
            <dt><MonoLabel size="xs" tone="dim">{label}</MonoLabel></dt>
            <dd className={cx('mt-1 text-[14px] font-semibold tabular-nums', cell.state === 'ok' && (cell.tone === 'risk' ? 'text-risk' : cell.tone === 'mute' ? 'text-mute' : 'text-ink'))} data-testid={testId}>
                {cell.state === 'loading' && <span aria-busy="true" aria-label={`Working out ${label.toLowerCase()}`} className="block h-3.5 w-24 rounded bg-well animate-pulse" />}
                {cell.state === 'ok' && cell.words}
                {cell.state === 'unavailable' && (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <StatusChip word="Unavailable" size="sm" />
                        {onRetry && <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>}
                    </span>
                )}
            </dd>
        </div>
    );
}

/** The decision card (1i): the ask, what approving it leaves, what it is worth, what hauling it takes, and the answers. */
function DecisionCard({ req, line, now, onDone }: { req: WarehouseRequest; line: WarehouseData['stock'][number] | null; now: number; onDone: () => void }) {
    const { hasPermission } = useAuth();
    const { rpcAction, orgMeta } = useData();
    const haul = useRead<WithdrawalHaul>(async () => {
        const res = await rpcAction('warehouse:get_haul', { requestIds: [req.id] }) as WithdrawalHaul | null;
        if (!res || !Array.isArray(res.rows)) throw new Error('haul');
        return res;
    }, true, req.id);
    const { hauling, crew } = haulCells(haul.state, req.id, {
        fleetOn: moduleOn(orgMeta?.features as Parameters<typeof moduleOn>[0], 'fleet'),
        mayCrew: hasPermission('fleet:view'),
    });
    const { addToast, confirm } = useNotification();
    const facts = withdrawalFacts(req, line);
    const [mode, setMode] = useState<'ask' | 'part' | 'decline'>('ask');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [partText, setPartText] = useState(() => (facts.onHand !== null && facts.onHand < req.requestedQuantity ? String(Math.max(facts.onHand, 0)) : ''));
    const [partWhy, setPartWhy] = useState('');
    const name = req.stock?.catalog?.name ?? 'stock';
    const short = facts.onHand !== null && facts.onHand < req.requestedQuantity;
    const waited = daysSince(req.createdAt, now);

    const decide = async (action: string, payload: Record<string, unknown>, done: string) => {
        setBusy(true);
        setError(null);
        try {
            const res = await rpcAction(action, { requestId: req.id, ...payload });
            if (notApplied(res)) addToast('Already decided', null, '', { variant: 'info', description: `${name} was answered elsewhere.` });
            else addToast(done, null, '', { variant: 'success', description: `${amount(req.requestedQuantity, facts.unit)} ${name}` });
            onDone();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not go through.');
        } finally {
            setBusy(false);
        }
    };
    // v15's one step: hand it over now (the server fulfils a pending ask directly and moves the stock).
    const handOver = async () => {
        const ok = await confirm({
            title: 'Approve and mark fulfilled',
            message: `${amount(req.requestedQuantity, facts.unit)} of ${name} leaves ${req.stock?.location?.name ?? 'the shelf'} now.`,
            confirmText: 'Mark fulfilled',
            variant: 'info',
        });
        if (ok) await decide('warehouse:fulfil_withdrawal', {}, 'Marked fulfilled');
    };
    const part = partAmount(partText, req.requestedQuantity);
    const why = partWhy.trim();
    const partProblem = partText === '' ? null : part === null ? `A whole number from 1 to ${grouped(req.requestedQuantity)}.` : part === req.requestedQuantity ? 'That is all of it. Use Approve.' : null;
    const partReady = part !== null && part < req.requestedQuantity && why.length > 0 && why.length <= REASON_MAX;

    return (
        <section aria-label="Needs a decision" className="lg-panel lg-rail rounded-[14px] border border-warn/35 bg-panel overflow-hidden" data-testid="decision-card">
            <div className="grid gap-x-8 gap-y-5 px-5 py-5 md:px-6 md:py-6 bg-linear-150 from-warn/8 to-transparent to-55% @min-[52rem]:grid-cols-[minmax(0,1fr)_15rem]">
                <div className="min-w-0 flex flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                        <h2 className="text-[24px] font-bold leading-tight tracking-[-0.02em] text-ink tabular-nums">{amount(req.requestedQuantity, facts.unit)} {name}</h2>
                        <StatusChip word="Needs a decision" />
                    </div>
                    <p className="text-[13.5px] text-ink-2">
                        {orgAskWords(req) ?? <>Asked by <span className="font-semibold text-ink">{req.requestedBy?.name ?? 'a member'}</span></>}
                        {' · '}{REASON_WORD[req.reasonCategory] ?? req.reasonCategory}
                        {waited !== null && waited > 0 ? <span className={cx(waited >= LONG_WAIT_DAYS && 'font-medium text-warn')}>{` · waiting ${dayWords(waited)}`}</span> : ''}
                        {req.reasonNotes && <span className="italic text-ink-2"> · &ldquo;{req.reasonNotes}&rdquo;</span>}
                    </p>
                    <dl className="mt-1 grid grid-cols-2 gap-x-6 gap-y-3 @min-[40rem]:grid-cols-4">
                        <div className="min-w-0">
                            <dt><MonoLabel size="xs" tone="dim">Leaves you with</MonoLabel></dt>
                            <dd className={cx('mt-1 text-[14px] font-semibold tabular-nums', facts.leaves === null ? 'text-mute' : facts.underLevel ? (facts.leaves < 0 ? 'text-risk' : 'text-warn') : 'text-ink')} data-testid="decision-leaves">
                                {facts.leaves === null ? 'Unknown' : `${facts.leaves < 0 ? '−' : ''}${amount(Math.abs(facts.leaves), facts.unit)}${facts.leaves < 0 ? ' · short' : facts.underLevel ? ' · below level' : ''}`}
                            </dd>
                        </div>
                        <div className="min-w-0">
                            <dt><MonoLabel size="xs" tone="dim">Worth</MonoLabel></dt>
                            <dd className="mt-1 text-[14px] font-semibold">{facts.worth !== null ? <Money amount={facts.worth} size="inline" unit tone="ink" /> : <span className="text-mute">Not priced</span>}</dd>
                        </div>
                        <HaulFact label="Needs hauling" cell={hauling} testId="decision-hauling" onRetry={haul.reload} />
                        {crew && <HaulFact label="Org can crew" cell={crew} testId="decision-crew" />}
                        <div className="min-w-0">
                            <dt><MonoLabel size="xs" tone="dim">On the shelf</MonoLabel></dt>
                            <dd className={cx('mt-1 text-[14px] font-semibold tabular-nums', short ? 'text-warn' : 'text-ink')}>{facts.onHand === null ? <span className="text-mute">Unknown</span> : amount(facts.onHand, facts.unit)}</dd>
                        </div>
                        <div className="min-w-0">
                            <dt><MonoLabel size="xs" tone="dim">At</MonoLabel></dt>
                            <dd className="mt-1 text-[14px] font-semibold text-ink min-w-0"><PlaceLabel name={req.stock?.location?.name ?? 'No place'} variant="inline" /></dd>
                        </div>
                    </dl>
                    {error && <Banner tone="risk" variant="boxed" title="Not decided" role="alert">{error}</Banner>}
                </div>
                <div className="flex flex-col gap-2.5 @min-[52rem]:items-stretch">
                    {mode === 'ask' && (
                        <>
                            {!short && <ActionButton variant="primary" size="md" onClick={() => { void decide('warehouse:approve_withdrawal', {}, 'Approved'); }} loading={busy} className="justify-center">Approve</ActionButton>}
                            <ActionButton variant={short ? 'primary' : 'ghost'} size="md" onClick={() => setMode('part')} disabled={busy} className="justify-center">Approve part of it</ActionButton>
                            <ActionButton variant="ghost" size="md" onClick={() => setMode('decline')} disabled={busy} className="justify-center">Decline with a reason</ActionButton>
                            {!short && <ActionButton variant="link" size="sm" onClick={() => { void handOver(); }} disabled={busy} className="self-center">Approve and mark fulfilled</ActionButton>}
                        </>
                    )}
                    {mode === 'part' && (
                        <form
                            className="flex flex-col gap-3"
                            data-testid="part-form"
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (partReady && part !== null) void decide('warehouse:approve_withdrawal', { approvedQuantity: part, reason: why }, 'Approved in part');
                            }}
                        >
                            <Field label={`Approve, of ${grouped(req.requestedQuantity)} ${facts.unit}`} error={partProblem ?? undefined}>
                                <div className="flex items-center gap-2">
                                    <TextInput
                                        inputMode="numeric"
                                        autoComplete="off"
                                        value={partText === '' ? '' : grouped(Number(partText))}
                                        onChange={(e) => setPartText(e.target.value.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, ''))}
                                        autoFocus
                                        data-testid="part-amount"
                                    />
                                    <span className="shrink-0 font-mono text-[11px] uppercase text-dim">{facts.unit}</span>
                                </div>
                            </Field>
                            <Field label="Why not all of it" hint={why.length > REASON_MAX ? `At most ${REASON_MAX} characters.` : undefined}>
                                <TextArea rows={2} value={partWhy} onChange={(e) => setPartWhy(e.target.value)} data-testid="part-reason" />
                            </Field>
                            <div className="flex flex-wrap gap-2">
                                <ActionButton variant="primary" size="sm" type="submit" loading={busy} disabled={!partReady}>Approve part</ActionButton>
                                <ActionButton variant="ghost" size="sm" onClick={() => setMode('ask')} disabled={busy}>Back</ActionButton>
                            </div>
                        </form>
                    )}
                    {mode === 'decline' && (
                        <DeclineForm busy={busy} onBack={() => setMode('ask')} onDecline={(reason) => { void decide('warehouse:deny_withdrawal', { denialReason: reason }, 'Declined'); }} />
                    )}
                </div>
            </div>
        </section>
    );
}
