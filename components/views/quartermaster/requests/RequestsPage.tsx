import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Dial, FilterBar, MemberChip, MonoLabel, Pager, StatusChip, useCursorPages, usePagedRows, usePageSize } from '../../../shared/ui';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import { withViewTransition } from '../../../../lib/motion';
import type { QmIssuance, QmQueueRow, QmRecordCounts, QRecordCursor } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import { PageUnavailable, PanelLoading, PanelUnavailable } from '../../logistics/HubPanel';
import { dayWords, grouped, issuanceItem, quantityItem, recordBack } from '../../logistics/logisticsModel';
import { HISTORY_TERM_MAX, fetchOverdue, fetchQueue, searchRefusal } from '../../logistics/logisticsReads';
import { useRead, useWindowSignals, type ReadState } from '../../logistics/useRead';
import { takeBand } from '../../logistics/storeNav';
import type { QmPageProps } from '../QuartermasterView';
import KitMenu from '../KitMenu';
import { fetchIssuances, fetchKitHistoryPage, fetchQueuePage, fetchUnitAsks, ISSUE_LIST_CAP } from '../qmReads';
import UnitAskBlock, { NEEDS_GRID } from './UnitAskBlock';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import { refusalWords } from '../../../shared/ui/surface/refusalWords';
import {
    ASK_WHY_REASON, QM_PAGE_VIEW, availability, canChase, chasedWords, closedAt, daysOut, daysOver, historyLine, isOverdue, onIssueOrder,
    recordBrief, recordTone, waitWords, waitedDays,
} from '../qmModel';

const QM_SIGNAL = 'app:realtime:qm-armory-refresh';
type Pill = 'needs' | 'onissue' | 'chasing' | 'history';
const PILLS: readonly Pill[] = ['needs', 'onissue', 'chasing', 'history'];
const isPill = (v: string | null): v is Pill => v !== null && (PILLS as readonly string[]).includes(v);
const ISSUE_GRID = '@min-[48rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_17.5rem]';

/**
 * 1g — kit requests: what waits on the quartermaster first, oldest first, each with how long it has waited, the requester's
 * record beside the ask (counts, never a score) and what the shelf can give, so the decision is made on this page. Issue
 * and Decline decide it; the row leaves. Then what is out, what is overdue to chase, and the history. qm:manage throughout
 * (the server's qm_queue / qm_overdue / qm:list_issuances gates). A unit's ask sits above Needs you on its own read, and
 * counts as one thing waiting.
 */
export default function RequestsPage({ can, actions, rev, header, tabs }: QmPageProps) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const { openQuartermaster } = useNavActions();
    const [now] = useState(() => Date.now());
    // The Overview's Overdue and Signed out open this page on their band (handed over once, storeNav.stageBand).
    const [pill, setPill] = useState<Pill | null>(() => {
        const band = takeBand(QM_PAGE_VIEW.requests);
        return isPill(band) ? band : null;
    });
    const [q, setQ] = useState('');
    // History's own search: a server term, so it is read a moment after the last key.
    const [hq, setHq] = useState('');
    // A realtime signal or a reconnect re-reads History's first page in place (a later page stays as read).
    const [historyTick, setHistoryTick] = useState(0);
    const [leaving, setLeaving] = useState<ReadonlySet<number>>(() => new Set());
    // A refused Issue, in the server's words, on its row.
    const [refused, setRefused] = useState<ReadonlyMap<number, string>>(() => new Map());
    const queue = useRead(fetchQueue, can.manage, `q:${rev}`);
    const unitAsks = useRead(fetchUnitAsks, can.manage, `u:${rev}`);
    const overdue = useRead(fetchOverdue, can.manage, `o:${rev}`);
    const active = useRead(() => fetchIssuances(rpcAction, 'active'), can.manage, `a:${rev}`);
    const reloadAll = () => { queue.reload(); unitAsks.reload(); overdue.reload(); active.reload(); setHistoryTick((t) => t + 1); };
    useWindowSignals(reloadAll, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);

    const needs = queue.state.status === 'ok' ? queue.state.data : null;
    const late = overdue.state.status === 'ok' ? overdue.state.data : null;
    const out = active.state.status === 'ok' ? active.state.data : null;
    // A block at its cap holds the oldest only: its length is a floor, so it counts nothing on the pill or the tab.
    const units = unitAsks.state.status === 'ok' && !unitAsks.state.data.meta.saturated ? unitAsks.state.data.rows.length : null;
    // What waits on you, counted only while both reads vouch for it (a floor would read as the whole).
    const waitingNow = needs && units !== null ? needs.total + units : null;
    // Land on what waits on you; with nothing waiting, on what is overdue, else on what is out (the next job). A unit's ask that
    // waits, or a block that could not be read, holds the page on Needs you, where it is drawn.
    const landing: Pill = waitingNow === 0 ? (late && late.total > 0 ? 'chasing' : 'onissue') : 'needs';
    const current: Pill = pill ?? landing;
    const choose = (k: string) => withViewTransition(() => setPill(k as Pill));
    const openRecord = (memberId: number) => openQuartermaster(QM_PAGE_VIEW.record, { holder: memberId });

    const leave = (id: number) => setLeaving((s) => new Set(s).add(id));
    const stay = (id: number) => setLeaving((s) => { const n = new Set(s); n.delete(id); return n; });
    const refuse = (id: number, words: string | null) => setRefused((m) => {
        if (words === null && !m.has(id)) return m;
        const n = new Map(m);
        if (words === null) n.delete(id); else n.set(id, words);
        return n;
    });
    /**
     * Issue paints first (the row leaves) and rolls back on a refusal, said on the row. Lane 7: one read after it, of the
     * list the row left and the one whose count it joins (On issue); the unit asks, Chasing and History follow their own
     * signal (QM_SIGNAL). The row leaving is the answer: no toast, save that someone else had already decided it.
     */
    const fulfil = async (i: QmIssuance) => {
        leave(i.id);
        refuse(i.id, null);
        try {
            const res = await rpcAction('qm:fulfil_issuance', { issuanceId: i.id }) as { applied?: boolean } | null;
            if (res && res.applied === false) addToast('Already decided', null, '', { variant: 'info', description: `${i.issuedTo?.name ?? 'Member'} · ${quantityItem(i.quantity, issuanceItem(i))}` });
            withViewTransition(() => { queue.reload(); active.reload(); });
        } catch (err) {
            stay(i.id);
            refuse(i.id, refusalWords(err, 'Try again.'));
        }
    };
    const chase = async (i: QmIssuance) => {
        try {
            const res = await rpcAction('qm:chase_issuance', { issuanceId: i.id }) as { applied?: boolean } | null;
            if (res && res.applied === false) addToast('Chased already today', null, '', { variant: 'info', description: i.issuedTo?.name });
            else addToast('Reminder sent', null, '', { variant: 'success', description: i.issuedTo?.name });
            overdue.reload();
        } catch (err) {
            addToast("Couldn't send the reminder", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        }
    };

    const activeCount = out ? out.rows.length : null;
    const all = [queue.state, unitAsks.state, overdue.state, active.state];
    const allFailed = all.every((s) => s.status === 'unavailable');

    return (
        <>
            {header(QM_PAGE_VIEW.requests)}
            <LogisticsBody tabs={tabs(QM_PAGE_VIEW.requests, waitingNow !== null ? { [QM_PAGE_VIEW.requests]: { n: waitingNow, urgent: true } } : undefined)}>
                {allFailed ? <PageUnavailable what="the kit requests" onRetry={reloadAll} /> : (
                    <>
                        <FilterBar
                            label="Filter the kit requests"
                            search={current === 'onissue' ? { value: q, onChange: setQ, placeholder: 'Member or item', label: 'Search the kit out' }
                                : current === 'history' ? { value: hq, onChange: setHq, placeholder: 'Member or item', label: 'Search the kit history', maxLength: HISTORY_TERM_MAX }
                                    : undefined}
                            quick={{
                                label: 'Kit',
                                value: current,
                                defaultValue: landing,
                                onChange: choose,
                                tone: (k) => (k === 'needs' ? 'accent' : k === 'chasing' ? 'risk' : 'neutral'),
                                options: [
                                    { key: 'needs', label: 'Needs you', count: waitingNow },
                                    { key: 'onissue', label: 'On issue', count: activeCount === null ? null : activeCount },
                                    { key: 'chasing', label: 'Chasing', count: late ? late.total : null },
                                    { key: 'history', label: 'History', count: null },
                                ],
                            }}
                            onClearAll={() => withViewTransition(() => { setPill(null); setQ(''); setHq(''); })}
                        />
                        {current === 'needs' && (
                            <>
                                <UnitAskBlock state={unitAsks.state} now={now} onRetry={unitAsks.reload} onChanged={reloadAll} />
                                <NeedsYou state={queue.state} units={unitAsks.state.status === 'ok' ? unitAsks.state.data.rows.length : unitAsks.state.status === 'loading' ? 'reading' : 'failed'} now={now} leaving={leaving} refused={refused} onRetry={queue.reload} onIssue={(i) => { void fulfil(i); }}
                                    onDecline={(i, preset) => actions.decline(i, preset)} onRecord={openRecord} />
                            </>
                        )}
                        {current === 'onissue' && <OnIssue state={active.state} q={q} now={now} actions={actions} onRetry={active.reload} onRecord={openRecord} />}
                        {current === 'chasing' && <Chasing state={overdue.state} now={now} actions={actions} onRetry={overdue.reload} onChase={(i) => { void chase(i); }} onRecord={openRecord} />}
                        {current === 'history' && can.manage && <History rpc={rpcAction} term={hq} tick={`${rev}|${historyTick}`} onRecord={openRecord} />}
                    </>
                )}
            </LogisticsBody>
        </>
    );
}

// ── Needs you ────────────────────────────────────────────────────────────────────────────────────────────────────

function NeedsYou({ state, units, now, leaving, refused, onRetry, onIssue, onDecline, onRecord }: {
    state: ReadState<{ rows: QmQueueRow[]; total: number }>;
    /** The block above it: how many open, or what became of its read. "Nothing waiting on you" is said only with it known to be none. */
    units: number | 'reading' | 'failed';
    now: number;
    leaving: ReadonlySet<number>;
    refused: ReadonlyMap<number, string>;
    onRetry: () => void;
    onIssue: (i: QmIssuance) => void;
    onDecline: (i: QmIssuance, preset?: string) => void;
    onRecord: (memberId: number) => void;
}) {
    // The queue pages on the server (`qm_queue&from=`, 50 a page, oldest first): page 1 is the read above; a later page
    // is its own read, read again whenever page 1 is (rows leave and move as asks are decided).
    const [pageNo, setPageNo] = useState(1);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const total = state.status === 'ok' ? state.data.total : 0;
    const pages = Math.max(1, Math.ceil(total / QUEUE_PAGE));
    const at = Math.min(pageNo, pages);
    // Each answer carries the page it is for: while page 3 is read, page 2's asks are never drawn under "Page 3".
    const later = useRead(
        () => fetchQueuePage((at - 1) * QUEUE_PAGE).then((data) => ({ page: at, data }), () => ({ page: at, data: null })),
        state.status === 'ok' && at > 1,
        `${at}:${state.status === 'ok' ? state.at : 0}`,
    );
    const laterState: ReadState<{ rows: QmQueueRow[]; total: number }> = later.state.status !== 'ok' || later.state.data.page !== at
        ? { status: 'loading' }
        : later.state.data.data === null ? { status: 'unavailable', at: later.state.at } : { status: 'ok', data: later.state.data.data, at: later.state.at };
    if (state.status === 'loading') return <Shell><PanelLoading rows={4} label="Loading the kit requests" /></Shell>;
    if (state.status === 'unavailable') return <Shell><PanelUnavailable what="the kit requests" onRetry={onRetry} /></Shell>;
    if (state.data.rows.length === 0 && total === 0) {
        if (typeof units === 'number' && units > 0) return null;
        if (units === 'reading') return <Shell><PanelLoading rows={4} label="Loading the kit requests" /></Shell>;
        return <Shell><p className="px-5 py-5 text-[13px] text-mute">{units === 'failed' ? 'No single member is waiting on you.' : 'Nothing waiting on you.'}</p></Shell>;
    }
    const pageState = at === 1 ? state : laterState;
    const rows = pageState.status === 'ok' ? pageState.data.rows : [];
    const firstLive = rows.find((r) => !leaving.has(r.issuance.id))?.issuance.id ?? null;
    const pager = pages > 1 && (
        <Pager page={at} pages={pages} total={total} noun="asks" nounOne="ask" order="oldest first" focusRef={headingRef} label="Kit request pages"
            busy={at > 1 && laterState.status === 'loading'} onPage={(n) => withViewTransition(() => setPageNo(n))} />
    );
    if (pageState.status !== 'ok') {
        return (
            <Shell testId="needs-you" foot={pager}>
                {pageState.status === 'loading' ? <PanelLoading rows={4} label="Loading the kit requests" /> : <PanelUnavailable what="this page of kit requests" onRetry={later.reload} />}
            </Shell>
        );
    }
    return (
        <Shell testId="needs-you" foot={pager}>
            <h2 ref={headingRef} tabIndex={-1} className="sr-only">{`Kit requests, page ${at}`}</h2>
            <div aria-hidden="true" className={cx('hidden @min-[56rem]:grid gap-4 px-5 py-2.5 border-b border-line-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint', NEEDS_GRID)}>
                <span>Who and what</span><span>Why</span><span>Their record</span><span>Available</span><span className="text-right">Decide</span>
            </div>
            <ul className="divide-y divide-line-2">
                {rows.map((r, i) => (
                    <NeedsRow key={r.issuance.id} row={r} index={i} now={now} leaving={leaving.has(r.issuance.id)} first={r.issuance.id === firstLive}
                        refused={refused.get(r.issuance.id)} onIssue={onIssue} onDecline={onDecline} onRecord={onRecord} />
                ))}
            </ul>
        </Shell>
    );
}

function NeedsRow({ row, index, now, leaving, first, refused, onIssue, onDecline, onRecord }: {
    row: QmQueueRow;
    index: number;
    now: number;
    leaving: boolean;
    first: boolean;
    /** Why the last Issue did not go through, in the server's words. */
    refused?: string;
    onIssue: (i: QmIssuance) => void;
    onDecline: (i: QmIssuance, preset?: string) => void;
    onRecord: (memberId: number) => void;
}) {
    const fmt = useFormatDate();
    const i = row.issuance;
    const waited = waitedDays(i, now);
    const avail = availability(row);
    const op = row.operation;
    const note = i.notes?.trim() || null;
    const noReason = !note && !op;
    const name = i.issuedTo?.name ?? 'A member';
    return (
        <li
            className={cx('lg-rise grid grid-cols-2 gap-x-4 gap-y-3 px-5 py-4 items-center', NEEDS_GRID, leaving && 'sf-leave', first && !leaving && 'bg-accent-soft/40')}
            style={{ '--i': Math.min(index, 12), viewTransitionName: `qm-ask-${i.id}` } as React.CSSProperties}
            data-testid={`ask-${i.id}`}
        >
            <div className="min-w-0 col-span-2 @min-[56rem]:col-span-1">
                <MemberChip userId={i.issuedToUserId} person={{ id: i.issuedToUserId, name }} density="inline" className="text-[14px] font-semibold" />
                <p className="text-[12.5px] text-ink-2 truncate">{quantityItem(i.quantity, issuanceItem(i))}</p>
                <p className={cx('mt-1 font-mono text-[11px] tabular-nums', waited !== null && waited >= 2 ? 'text-warn' : 'text-dim')}>{waitWords(waited)}</p>
            </div>
            <div className="min-w-0 col-span-2 @min-[56rem]:col-span-1 text-[13px]">
                {op && op.visible === true ? (
                    <>
                        <p className="text-ink truncate">Op <span {...(op.classified ? CLASSIFIED_MARK : {})}>{op.name}</span></p>
                        {op.scheduledStart && <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{fmt(op.scheduledStart)}</p>}
                    </>
                ) : op && op.visible === false ? (
                    <p className="text-mute">A restricted operation</p>
                ) : op ? (
                    <p className="flex items-center gap-2 text-mute"><StatusChip word="Unavailable" size="sm" />An operation</p>
                ) : null}
                {note && <p className={cx('text-ink-2 line-clamp-2', op && 'mt-1 text-[12px]')}>{note}</p>}
                {noReason && <p className="text-faint">No reason given</p>}
            </div>
            <div className="min-w-0">
                {row.requesterCounts ? <RecordCell counts={row.requesterCounts} onOpen={() => onRecord(i.issuedToUserId)} name={name} /> : (
                    <p className="flex items-center gap-2 text-[12px] text-mute"><StatusChip word="Unavailable" size="sm" />Record</p>
                )}
            </div>
            <div className="min-w-0 text-[13px]">
                <p className={cx(avail.tone === 'risk' ? 'text-risk' : avail.tone === 'mute' ? 'text-mute' : 'text-ink')}>{avail.words}</p>
                {avail.sub && <p className={cx('text-[12px]', avail.subTone === 'warn' ? 'text-warn' : avail.subTone === 'risk' ? 'text-risk' : 'text-dim')}>{avail.sub}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 @min-[56rem]:justify-end col-span-2 @min-[56rem]:col-span-1 @max-[30rem]:[&>*]:flex-1">
                {avail.canIssue && (
                    <ActionButton variant={first ? 'primary' : 'ghost'} size="sm" onClick={() => onIssue(i)} disabled={leaving} aria-label={`Issue to ${name}`} className={TOOL_BUTTON}>Issue</ActionButton>
                )}
                {noReason
                    ? <ActionButton variant="ghost" size="sm" onClick={() => onDecline(i, ASK_WHY_REASON)} disabled={leaving} aria-label={`Ask ${name} why`} className={TOOL_BUTTON}>Ask why</ActionButton>
                    : <ActionButton variant="ghost" size="sm" onClick={() => onDecline(i)} disabled={leaving} aria-label={`Decline ${name}'s request`} className={TOOL_BUTTON}>Decline</ActionButton>}
            </div>
            {refused && (
                <p role="alert" className="col-span-full flex items-start gap-1.5 text-[12.5px] text-risk">
                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                    <span className="min-w-0 wrap-break-word">Not issued. {refused}</span>
                </p>
            )}
        </li>
    );
}

/** THEIR RECORD: the small ring (back on time of back) and the fact that matters now. Opens their Q-Record. */
function RecordCell({ counts, onOpen, name }: { counts: QmRecordCounts; onOpen: () => void; name: string }) {
    const back = recordBack(counts);
    const brief = recordBrief(counts);
    const tone = recordTone(counts);
    return (
        <button type="button" onClick={onOpen} aria-label={`${name}'s Q-Record: ${brief.lead}${brief.note ? `, ${brief.note}` : ''}`}
            className="group flex items-center gap-3 rounded-md text-left outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
            {back > 0 ? (
                <Dial value={counts.onTime} max={back} size={28} tone={tone === 'neutral' ? 'neutral' : tone} label={`${counts.onTime} of ${back} back on time`} />
            ) : <span aria-hidden="true" className="inline-block size-7 shrink-0 rounded-full border-[3px] border-line" />}
            <span className="min-w-0">
                <span className="block text-[12.5px] text-ink tabular-nums group-hover:underline underline-offset-2">{brief.lead}</span>
                {brief.note && <span className={cx('block text-[12px] tabular-nums', brief.noteTone === 'risk' ? 'text-risk' : brief.noteTone === 'warn' ? 'text-warn' : 'text-dim')}>{brief.note}</span>}
            </span>
        </button>
    );
}

// ── On issue ─────────────────────────────────────────────────────────────────────────────────────────────────────

function OnIssue({ state, q, now, actions, onRetry, onRecord }: {
    state: ReadState<{ rows: QmIssuance[]; cut: boolean }>;
    /** The bar's search: a member or an item. */
    q: string;
    now: number;
    actions: QmPageProps['actions'];
    onRetry: () => void;
    onRecord: (memberId: number) => void;
}) {
    const [per, setPer] = usePageSize('qm.onissue');
    const headingRef = useRef<HTMLHeadingElement>(null);
    // Lines ticked across members and pages, returned together as one qm:return_bulk (at most RETURN_AT_ONCE).
    const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set());
    const rows = useMemo(() => {
        if (state.status !== 'ok') return [];
        const s = q.trim().toLowerCase();
        return state.data.rows
            .filter((i) => !s || (i.issuedTo?.name ?? '').toLowerCase().includes(s) || issuanceItem(i).toLowerCase().includes(s))
            .sort((a, b) => onIssueOrder(a, b, now));
    }, [state, q, now]);
    // Only lines still out count: a line returned since leaves the choice with the read.
    const chosen = useMemo(() => (state.status === 'ok' ? state.data.rows.filter((i) => ticked.has(i.id)).sort((a, b) => onIssueOrder(a, b, now)) : []), [state, ticked, now]);
    const paged = usePagedRows(rows, per, q);
    const full = chosen.length >= RETURN_AT_ONCE;
    const bar = useFocusHome(chosen.length > 0, headingRef);
    const tick = (id: number, on: boolean) => setTicked((t) => {
        if (on === t.has(id) || (on && full)) return t;
        const n = new Set(t);
        if (on) n.add(id); else n.delete(id);
        return n;
    });
    if (state.status === 'loading') return <Shell><PanelLoading rows={4} label="Loading the kit out" /></Shell>;
    if (state.status === 'unavailable') return <Shell><PanelUnavailable what="the kit out" onRetry={onRetry} /></Shell>;
    if (state.data.rows.length === 0) {
        return <Shell><h2 ref={headingRef} tabIndex={-1} className="sr-only">Kit on issue</h2><p className="px-5 py-5 text-[13px] text-mute">No kit is out.</p></Shell>;
    }
    return (
        <Shell testId="on-issue" foot={rows.length > 0 && (
            <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="lines" nounOne="line" focusRef={headingRef} label="Kit out pages"
                size={per} onSize={setPer} onPage={(n) => withViewTransition(() => paged.setPage(n))} />
        )}>
            <h2 ref={headingRef} tabIndex={-1} className="sr-only">Kit on issue</h2>
            {chosen.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-2 bg-well px-5 py-2.5" data-testid="on-issue-chosen" {...bar}>
                    <MonoLabel as="p" size="xs" tone="ink" className="tabular-nums" aria-live="polite">
                        {grouped(chosen.length)} selected{full ? ', the most one return takes' : ''}
                    </MonoLabel>
                    <span className="ml-auto flex items-center gap-1.5">
                        <ActionButton variant="ghost" size="sm" onClick={() => setTicked(new Set())} className={TOOL_BUTTON}>Clear</ActionButton>
                        <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-rotate-left" />} onClick={() => actions.returnMany(null, chosen)} className={TOOL_BUTTON}>Return selected</ActionButton>
                    </span>
                </div>
            )}
            {rows.length === 0 ? <p className="px-5 py-5 text-[13px] text-mute">Nothing matches.</p> : (
                <ul className="divide-y divide-line-2">
                    {paged.rows.map((i, n) => (
                        <IssueRow key={i.id} issuance={i} index={n} now={now} actions={actions} onRecord={onRecord}
                            pick={{ on: ticked.has(i.id), open: !full || ticked.has(i.id), onPick: (on) => tick(i.id, on) }} />
                    ))}
                </ul>
            )}
            {state.data.cut && <p className="border-t border-line-2 px-5 py-3 text-[12px] text-warn">Showing the newest {grouped(ISSUE_LIST_CAP)}.</p>}
        </Shell>
    );
}

/**
 * A bar that leaves while focus is in it (Clear, or a Return selected whose lines the read again drops) hands focus to `home`
 * (the panel's sr-only heading), never to the page. Focus that moved elsewhere first is left where it went.
 */
function useFocusHome(shown: boolean, home: React.RefObject<HTMLElement | null>) {
    const insideRef = useRef(false);
    useLayoutEffect(() => {
        if (shown || !insideRef.current) return;
        insideRef.current = false;
        const at = document.activeElement;
        if (!at || at === document.body) home.current?.focus();
    }, [shown, home]);
    return {
        onFocus: () => { insideRef.current = true; },
        onBlur: (e: React.FocusEvent<HTMLElement>) => {
            const to = e.relatedTarget;
            if (to instanceof Node) { if (!e.currentTarget.contains(to)) insideRef.current = false; return; }
            // Focus went nowhere: a click on the page, or the control leaving with the bar. Only the first leaves the bar standing.
            const from = e.currentTarget;
            window.setTimeout(() => { if (from.isConnected && !from.contains(document.activeElement)) insideRef.current = false; }, 0);
        },
    };
}

function IssueRow({ issuance: i, index, now, actions, onRecord, chase, pick }: {
    issuance: QmIssuance;
    index: number;
    now: number;
    actions: QmPageProps['actions'];
    onRecord: (memberId: number) => void;
    chase?: { can: boolean; onChase: () => void };
    /** On issue's tick for Return selected; `open` is false once the choice holds the most one return takes. */
    pick?: { on: boolean; open: boolean; onPick: (on: boolean) => void };
}) {
    const fmt = useFormatDate();
    const late = isOverdue(i, now);
    const over = daysOver(i, now);
    const out = daysOut(i, now);
    const name = i.issuedTo?.name ?? 'A member';
    const chased = chasedWords(i.chaseCount);
    const due = i.dueBackAt
        ? (late ? `Due ${fmt.date(i.dueBackAt)} · ${dayWords(over)} over` : `Due ${fmt.date(i.dueBackAt)}`)
        : out !== null ? `Out ${dayWords(out)} · no return date` : 'No return date';
    return (
        <li className={cx('lg-rise grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 px-5 py-3.5 items-center', ISSUE_GRID, late && 'bg-risk/5')} style={{ '--i': Math.min(index, 12) } as React.CSSProperties} data-testid={`issue-${i.id}`}>
            <div className="flex min-w-0 items-start gap-3">
                {pick && (
                    // A 44px target on a phone round the box (the box itself stays the control and its name).
                    <label className="flex size-6 shrink-0 cursor-pointer items-center justify-center max-md:-ml-2.5 max-md:-mt-2.5 max-md:size-11">
                        <input type="checkbox" checked={pick.on} disabled={!pick.open} onChange={(e) => pick.onPick(e.target.checked)}
                            className="size-4 accent-accent" aria-label={`Select ${quantityItem(i.quantity, issuanceItem(i))} on issue to ${name}`} />
                    </label>
                )}
                <div className="min-w-0">
                    <MemberChip userId={i.issuedToUserId} person={{ id: i.issuedToUserId, name }} density="inline" className="text-[13.5px] font-semibold" />
                    <button type="button" onClick={() => onRecord(i.issuedToUserId)} className="block font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint hover:text-ink">Q-Record</button>
                </div>
            </div>
            <p className="min-w-0 text-[13px] text-ink truncate col-span-2 @min-[48rem]:col-span-1 max-[48rem]:order-first">{quantityItem(i.quantity, issuanceItem(i))}</p>
            <div className="min-w-0 col-span-2 @min-[48rem]:col-span-1">
                <p className={cx('text-[12.5px]', late ? 'text-risk' : 'text-dim')}>{due}</p>
                {late && <p className="mt-0.5 font-mono text-[10.5px] text-dim">{chased ?? 'Not chased'}</p>}
            </div>
            <div className="flex items-center justify-end gap-1.5 col-span-2 @min-[48rem]:col-span-1">
                {chase && (chase.can
                    ? <ActionButton variant="ghost" size="sm" onClick={chase.onChase} aria-label={`Chase ${name}`} className={TOOL_BUTTON}>Chase</ActionButton>
                    : <MonoLabel size="xs" tone="faint">Chased today</MonoLabel>)}
                <ActionButton variant="ghost" size="sm" onClick={() => actions.returnOne(i)} aria-label={`Record the return from ${name}`} className={TOOL_BUTTON}>Record return</ActionButton>
                <KitMenu issuance={i} actions={actions} />
            </div>
        </li>
    );
}

// ── Chasing ──────────────────────────────────────────────────────────────────────────────────────────────────────

function Chasing({ state, now, actions, onRetry, onChase, onRecord }: {
    state: ReadState<{ rows: QmIssuance[]; total: number }>;
    now: number;
    actions: QmPageProps['actions'];
    onRetry: () => void;
    onChase: (i: QmIssuance) => void;
    onRecord: (memberId: number) => void;
}) {
    if (state.status === 'loading') return <Shell><PanelLoading rows={3} label="Loading the overdue kit" /></Shell>;
    if (state.status === 'unavailable') return <Shell><PanelUnavailable what="the overdue kit" onRetry={onRetry} /></Shell>;
    const { rows, total } = state.data;
    if (rows.length === 0) return <Shell><p className="px-5 py-5 text-[13px] text-mute">Nothing overdue.</p></Shell>;
    // Longest over first: what has waited longest for its reminder.
    const sorted = [...rows].sort((a, b) => daysOver(b, now) - daysOver(a, now) || a.id - b.id);
    return (
        <Shell testId="chasing">
            <ul className="divide-y divide-line-2">
                {sorted.map((i, n) => <IssueRow key={i.id} issuance={i} index={n} now={now} actions={actions} onRecord={onRecord} chase={{ can: canChase(i, now), onChase: () => onChase(i) }} />)}
            </ul>
            {total > rows.length && <p className="border-t border-line-2 px-5 py-3 text-[12px] text-warn">Showing {grouped(rows.length)} of {grouped(total)}.</p>}
        </Shell>
    );
}

// ── History ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * History is the closed issues a page at a time from the server (`qm:list_issuances` paged; newest first, keyset on when
 * each was made, so a page neither repeats nor skips a line), and every older page is a press of Older away. The search is a
 * member's name or handle, or an item, matched on the server across the whole history, not the page. A search the server
 * refuses (it names too many) says why; a read that failed says so and offers Try again.
 */
function History({ rpc, term, tick, onRecord }: {
    rpc: (action: string, payload?: unknown) => Promise<unknown>;
    term: string;
    /** Changes on a realtime signal or a reconnect: page 1 is re-read in place. */
    tick: string;
    onRecord: (memberId: number) => void;
}) {
    const fmt = useFormatDate();
    const [per, setPer] = usePageSize('qm.history');
    const headingRef = useRef<HTMLHeadingElement>(null);
    const sent = useDebouncedValue(term.trim(), HISTORY_SEARCH_WAIT_MS);
    const load = useCallback((cursor: QRecordCursor | null) => fetchKitHistoryPage(rpc, cursor, sent, per), [rpc, sent, per]);
    const pages = useCursorPages<QmIssuance, QRecordCursor>(load, `${sent}|${per}`);
    const { refresh } = pages;
    const seenTickRef = useRef(tick);
    useEffect(() => {
        if (tick === seenTickRef.current) return;
        seenTickRef.current = tick;
        refresh();
    }, [tick, refresh]);
    const refused = pages.status === 'error' ? searchRefusal(pages.error) : null;

    if (refused) return <Shell><p role="alert" className="px-5 py-5 text-[13px] text-risk" data-testid="history-refused">{refused}</p></Shell>;
    if (pages.status === 'error' && pages.rows.length === 0) return <Shell><PanelUnavailable what="the history" onRetry={pages.retry} /></Shell>;
    if (pages.status === 'loading' && pages.rows.length === 0) return <Shell><PanelLoading rows={4} label="Loading the history" /></Shell>;
    if (pages.rows.length === 0 && pages.page === 1) {
        return <Shell><p className="px-5 py-5 text-[13px] text-mute" data-testid="history-empty">{sent ? `No closed kit matches "${sent}".` : 'No closed kit yet.'}</p></Shell>;
    }
    return (
        <Shell testId="history" foot={(
            <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} unsure={pages.unsure} busy={pages.status === 'loading'} noun="lines" nounOne="line" order="newest first"
                words="time" focusRef={headingRef} label="History pages" size={per} onSize={setPer}
                onPage={(n) => withViewTransition(() => (n > pages.page ? pages.older() : pages.newer()))} />
        )}>
            <h2 ref={headingRef} tabIndex={-1} className="sr-only">Kit history</h2>
            <ul key={pages.page} className="divide-y divide-line-2">
                {pages.rows.map((i, n) => {
                    const line = historyLine(i);
                    const name = i.issuedTo?.name ?? 'A member';
                    const signer = i.closedBy?.name ?? i.issuedBy?.name ?? null;
                    return (
                        <li key={i.id} className="lg-rise grid grid-cols-[6.5rem_minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-5 py-3 items-start" style={{ '--i': Math.min(n, 12) } as React.CSSProperties}>
                            <span className="pt-0.5 font-mono text-[11px] text-dim tabular-nums">{fmt.date(closedAt(i))}</span>
                            <div className="min-w-0">
                                <p className="text-[13px] text-ink">
                                    <button type="button" onClick={() => onRecord(i.issuedToUserId)} className="font-semibold hover:underline underline-offset-2">{name}</button>
                                    <span className="text-ink-2"> · {line.what}</span>
                                </p>
                                {(line.detail || line.note) && <p className="text-[12px] text-dim">{[line.detail, line.note ? `"${line.note}"` : null].filter(Boolean).join(' · ')}</p>}
                                {signer && <p className="font-mono text-[10.5px] text-faint">Signed by {signer}</p>}
                            </div>
                            {line.word && <StatusChip word={line.word} size="sm" />}
                        </li>
                    );
                })}
            </ul>
            {pages.status === 'error' && <div className="border-t border-line-2"><PanelUnavailable what="the next page" onRetry={pages.retry} /></div>}
        </Shell>
    );
}

/** How long History's search waits after the last key before it reads (a server term, not a filter of the page). */
const HISTORY_SEARCH_WAIT_MS = 300;

/** One page of the queue (`qm_queue` ≤ 50, the server's page): Needs you pages by it. */
const QUEUE_PAGE = 50;

/** The most lines one `qm:return_bulk` closes (lib/db/quartermaster.ts QM_BULK_LINE_MAX): On issue's Return selected stops there. */
const RETURN_AT_ONCE = 100;

/** A list's panel; its Pager (`foot`) is the kit bar under it, never inside. */
function Shell({ children, testId, foot }: { children: React.ReactNode; testId?: string; foot?: React.ReactNode }) {
    const panel = <section className="@container lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" data-testid={testId}>{children}</section>;
    return foot ? <div className="flex min-w-0 flex-col gap-3">{panel}{foot}</div> : panel;
}
