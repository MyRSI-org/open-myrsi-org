import React, { useEffect, useRef, useState } from 'react';
import { MemberChip, MonoLabel, PlaceLabel, ActionButton, Refreshing, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { canOpenView } from '../../../../lib/viewGates';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { isRemembered } from '../../../../hooks/useReadMemory';
import type { BlueprintRequest, LogisticsMovementsPage, LogisticsShortList, LogisticsWorkRow } from '../../../../types';
import HubPanel, { PageUnavailable, PanelFreshness, PanelLoading, PanelUnavailable } from '../HubPanel';
import ShortMeasure from '../short/ShortMeasure';
import {
    craftBoardMeta, floorCount, isLoss, ledgerWhere, mergeShort, movementLine, NO_PLACE, pairTransfers, quantityItem, shortAct, STORE_WORD, workWords,
    type LogisticsReach, type ShortLine,
} from '../logisticsModel';
import type { ReadState } from '../useRead';
import { CRAFT_WORD } from '../../blueprints/blueprintsModel';
import StoreDoors from './StoreDoors';
import type { Board, HubReads } from './hubReads';

const SHORT_ON_HUB = 4;
const MOVING_ON_HUB = 6;

/**
 * It opens on the store doors (each store's figures and the work waiting there as one button, StoreDoors), then
 * what is below level, what is moving, what is being built and who is doing the work. Each panel is drawn only for
 * a viewer who can read it, with its module on (hidden, never greyed; nothing names a module that is off). When
 * every read fails the page says so once, with one Try again.
 */
export default function OrgHub({ reach, reads, now }: { reach: LogisticsReach; reads: HubReads; now: number }) {
    const { kitShort, stockShort, crafts, board, moving, work } = reads;
    if (reads.made.length > 0 && reads.made.every((s) => s.status === 'unavailable')) {
        return <PageUnavailable what="Logistics" onRetry={reads.reloadAll} />;
    }

    const left: React.ReactNode[] = [];
    const right: React.ReactNode[] = [];
    // The doors rise first; the panels after them in the stagger.
    const order = { n: 3 };
    const nextIndex = () => order.n++;
    if (reach.kitShort || reach.commodityShort) {
        left.push(
            <ShortPanel
                key="short" kit={reach.kitShort ? kitShort.state : null} stock={reach.commodityShort ? stockShort.state : null}
                canRestock={reach.kitQueue} index={nextIndex()} retry={() => { kitShort.reload(); stockShort.reload(); }}
            />,
        );
    }
    if (reach.moving) right.push(<MovingPanel key="moving" state={moving.state} now={now} kitRelay={reach.kitQueue} index={nextIndex()} retry={moving.reload} />);
    if (reach.builds) {
        left.push(<BuildPanel key="build" state={crafts.state} board={reach.craftBoard ? board.state : null} now={now} index={nextIndex()} retry={() => { crafts.reload(); if (reach.craftBoard) board.reload(); }} />);
    }
    // Who's doing the work runs the full width under the two columns, so neither column is left short beside it.
    const wide = reach.work ? <WorkPanel key="work" state={work.state} index={nextIndex()} retry={work.reload} className="lg-hub-wide" /> : null;

    const single = left.length === 0 || right.length === 0;
    return (
        <div className="lg-hub flex flex-col gap-5">
            <StoreDoors reach={reach} reads={reads} now={now} />
            <div className="lg-hub-cols" data-single={single || undefined}>
                {single ? <div className="lg-hub-col">{[...left, ...right]}</div> : (
                    <>
                        <div className="lg-hub-col">{left}</div>
                        <div className="lg-hub-col">{right}</div>
                    </>
                )}
                {wide}
            </div>
        </div>
    );
}

// ── What's short ─────────────────────────────────────────────────────────────────────────────────────────────────

function ShortPanel({ kit, stock, canRestock, index, retry }: {
    kit: ReadState<LogisticsShortList> | null;
    stock: ReadState<LogisticsShortList> | null;
    canRestock: boolean;
    index: number;
    retry: () => void;
}) {
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const reads = [kit, stock].filter((r): r is NonNullable<typeof r> => r !== null);
    const loading = reads.some((r) => r.status === 'loading');
    const refreshing = !loading && reads.some(isRemembered);
    const failed = reads.filter((r) => r.status === 'unavailable').length;
    const okKit = kit?.status === 'ok' ? kit.data : null;
    const okStock = stock?.status === 'ok' ? stock.data : null;
    const lines = mergeShort(okKit?.rows ?? [], okStock?.rows ?? []);
    const total = (okKit?.total ?? 0) + (okStock?.total ?? 0);
    // With one of the two reads down, what loaded is a floor, never the whole.
    const partial = failed > 0;
    const levelled = (okKit?.levelled ?? 0) + (okStock?.levelled ?? 0);
    const shown = lines.slice(0, SHORT_ON_HUB);
    const more = total - shown.length;
    const allFailed = failed === reads.length;
    const canList = canOpenView('logistics-short', gate);
    const clear = !partial && total === 0 && levelled > 0;

    return (
        <HubPanel
            title="What's short"
            icon="fa-arrow-trend-down"
            index={index}
            area={2}
            busy={refreshing}
            right={!loading && !allFailed && (
                <>
                    {refreshing && <Refreshing />}
                    {total > 0
                        ? <span className="font-mono text-[12px] font-bold uppercase tracking-[0.12em] text-risk tabular-nums">{floorCount(total, partial)} below level</span>
                        : clear ? <StatusChip word="Clear" size="sm" /> : null}
                </>
            )}
            footer={!loading && more > 0 && canList ? (
                <button type="button" onClick={() => setActiveView('logistics-short')} className="group inline-flex items-center gap-2 text-ink-2 hover:text-ink font-medium">
                    {floorCount(more, partial)} more below level
                    <i aria-hidden="true" className="fa-solid fa-arrow-right text-[10px] transition-transform group-hover:translate-x-0.5" />
                </button>
            ) : undefined}
        >
            {loading && <PanelLoading label="Loading what's short" />}
            {!loading && allFailed && <PanelUnavailable what="the short list" onRetry={retry} />}
            {!loading && !allFailed && (
                <>
                    {clear && (
                        <p className="flex items-center gap-2.5 px-4 py-4 text-[13px] text-ink-2">
                            <i aria-hidden="true" className="fa-solid fa-circle-check text-ok" /> Every level is met.
                        </p>
                    )}
                    {!partial && total === 0 && levelled === 0 && <p className="px-4 py-4 text-[13px] text-mute">No levels set yet.</p>}
                    {shown.length > 0 && (
                        <ul className="divide-y divide-line-2">
                            {shown.map((line, n) => (
                                <ShortRow
                                    key={`${line.kind}-${line.refId}`}
                                    line={line}
                                    worst={n === 0}
                                    canRestock={canRestock}
                                    onAct={() => setActiveView(line.kind === 'kit' ? 'quartermaster' : canList ? 'logistics-short' : 'warehouse')}
                                />
                            ))}
                        </ul>
                    )}
                    {failed > 0 && <PanelUnavailable what={kit?.status === 'unavailable' ? 'kit levels' : 'commodity levels'} onRetry={retry} />}
                </>
            )}
        </HubPanel>
    );
}

function ShortRow({ line, worst, canRestock, onAct }: { line: ShortLine; worst: boolean; canRestock: boolean; onAct: () => void }) {
    const act = shortAct(line, canRestock);
    return (
        <li className={cx('grid items-center gap-x-4 gap-y-2 px-4 py-3 grid-cols-[minmax(0,1fr)_auto] @min-[34rem]:grid-cols-[minmax(0,1fr)_auto_5.75rem]', worst && 'bg-risk/5')}>
            <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-ink truncate">{line.itemName}</p>
                <p className="text-[11.5px] text-dim truncate">
                    <PlaceLabel name={line.placeName} variant="inline" /> · {line.kind === 'kit' ? 'kit' : 'commodity'} · {STORE_WORD[line.kind === 'kit' ? 'kit' : 'commodity']}
                </p>
            </div>
            <ShortMeasure line={line} barClassName="w-16 @min-[34rem]:w-24" className="col-span-2 row-start-2 @min-[34rem]:col-span-1 @min-[34rem]:row-start-auto" />
            <ActionButton variant={worst ? 'primary' : 'ghost'} size="sm" onClick={onAct} aria-label={`${act}: ${line.itemName}`} className="row-start-1 col-start-2 @min-[34rem]:row-start-auto @min-[34rem]:col-start-auto justify-self-end">{act}</ActionButton>
        </li>
    );
}

// ── What's moving ────────────────────────────────────────────────────────────────────────────────────────────────

function MovingPanel({ state, kitRelay, index, retry, now }: { state: ReadState<LogisticsMovementsPage>; kitRelay: boolean; index: number; retry: () => void; now: number }) {
    const fmt = useFormatDate();
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    // A row that arrives after the first paint washes the accent once (motion reports the change; the row says it).
    const seenRef = useRef<Set<string> | null>(null);
    const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
    const rows = state.status === 'ok' ? pairTransfers(state.data.rows).slice(0, MOVING_ON_HUB) : [];
    // Live only when the relay that reloads this panel feeds every kind in it: the QM relay carries kit alone, so a
    // panel that also holds commodities or crafts says the time it was read.
    const live = kitRelay && state.status === 'ok' && state.data.kinds.every((k) => k === 'kit');
    useEffect(() => {
        if (state.status !== 'ok') return;
        const ids = pairTransfers(state.data.rows).slice(0, MOVING_ON_HUB).map((r) => r.id);
        const prev = seenRef.current;
        seenRef.current = new Set(ids);
        if (!prev) return;
        const arrived = ids.filter((id) => !prev.has(id));
        if (arrived.length === 0) return;
        const on = setTimeout(() => setFresh(new Set(arrived)), 0);
        return () => clearTimeout(on);
    }, [state]);
    // The wash clears on its own clock whatever reloads land meanwhile, so it never sticks.
    useEffect(() => {
        if (fresh.size === 0) return;
        const off = setTimeout(() => setFresh(new Set()), 1200);
        return () => clearTimeout(off);
    }, [fresh]);
    const today = new Date(now).toDateString();
    return (
        <HubPanel
            title="What's moving"
            icon="fa-right-left"
            index={index}
            area={4}
            right={state.status === 'ok' ? <PanelFreshness live={live} at={state.at} prefs={fmt.prefs} /> : null}
            footer={state.status === 'ok' && canOpenView('logistics-movements', gate) ? (
                <button type="button" onClick={() => setActiveView('logistics-movements')} className="group inline-flex items-center gap-2 text-ink-2 hover:text-ink font-medium">
                    Every movement <i aria-hidden="true" className="fa-solid fa-arrow-right text-[10px] transition-transform group-hover:translate-x-0.5" />
                </button>
            ) : undefined}
        >
            {state.status === 'loading' && <PanelLoading rows={4} label="Loading what's moving" />}
            {state.status === 'unavailable' && <PanelUnavailable what="the movements" onRetry={retry} />}
            {state.status === 'ok' && rows.length === 0 && <p className="px-4 py-4 text-[13px] text-mute">Nothing moved in the last 30 days.</p>}
            {state.status === 'ok' && rows.length > 0 && (
                <ul className="divide-y divide-line-2">
                    {rows.map((r) => {
                        const line = movementLine(r);
                        const where = ledgerWhere(r);
                        const at = new Date(r.at);
                        const when = at.toDateString() === today ? fmt.time(r.at) : fmt.date(r.at);
                        return (
                            <li key={r.id} data-fresh={fresh.has(r.id) || undefined} className={cx('flex items-start gap-3 px-4 py-2.5', fresh.has(r.id) && 'lg-row-new')}>
                                <time dateTime={r.at} className="font-mono text-[11px] text-faint tabular-nums w-12 shrink-0 pt-0.5">{when}</time>
                                <span aria-hidden="true" className={cx('mt-1.5 size-1.5 rounded-full shrink-0', isLoss(r) ? 'bg-risk' : 'bg-accent')} />
                                <div className="min-w-0 leading-snug">
                                    <p className="text-[13px] text-ink-2">
                                        {line.who && <span className="font-semibold text-ink">{line.who} </span>}
                                        {line.lead && <span className="font-semibold text-risk">{line.lead}: </span>}
                                        <span>{line.text}</span>
                                    </p>
                                    {/* Each row names its store, then where it happened. */}
                                    <p className="mt-0.5 text-[11.5px] text-dim" data-moving-store={r.kind}>
                                        {STORE_WORD[r.kind]}
                                        {where.pair
                                            ? <> · {where.from ?? NO_PLACE} <span aria-hidden="true">→</span><span className="sr-only">to</span> {where.to ?? NO_PLACE}</>
                                            : where.place && <> · {where.place}</>}
                                    </p>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
        </HubPanel>
    );
}

// ── What's being built ───────────────────────────────────────────────────────────────────────────────────────────

// One word per craft state across Logistics.

function BuildPanel({ state, board, now, index, retry }: {
    state: ReadState<BlueprintRequest[]>;
    board: ReadState<Board> | null;
    now: number;
    index: number;
    retry: () => void;
}) {
    const fmt = useFormatDate();
    const { setActiveView } = useNavActions();
    const under = state.status === 'ok'
        ? state.data.filter((r) => r.status === 'ready' || r.status === 'claimed' || r.status === 'delivered')
            .sort((a, b) => Number(b.status === 'ready') - Number(a.status === 'ready'))
            .slice(0, 3)
        : [];
    const boardOk = board?.status === 'ok' ? board.data : null;
    const open = boardOk ? craftBoardMeta(boardOk.rows, now) : null;
    return (
        <HubPanel title="What's being built" icon="fa-hammer" index={index} area={3} right={state.status === 'ok' ? <PanelFreshness live={false} at={state.at} prefs={fmt.prefs} /> : null}>
            {state.status === 'loading' && <PanelLoading rows={2} label="Loading what's being built" />}
            {state.status === 'unavailable' && <PanelUnavailable what="the crafts" onRetry={retry} />}
            {state.status === 'ok' && (
                <ul className="divide-y divide-line-2">
                    {under.map((r) => (
                        <li key={r.id}>
                            <button type="button" onClick={() => setActiveView('blueprints')} className="w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-well/60 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                                <span className="min-w-0 flex-1">
                                    <span className="block text-[13.5px] font-semibold text-ink truncate">{quantityItem(r.quantity, r.itemName)}</span>
                                    <span className="block text-[11.5px] text-dim truncate">
                                        {r.crafter?.name ?? 'A crafter'}{r.status === 'ready' ? ' · ready to collect' : r.status === 'delivered' ? ' · waiting on the requester' : ''}
                                    </span>
                                </span>
                                <StatusChip word={CRAFT_WORD[r.status]} size="sm" />
                            </button>
                        </li>
                    ))}
                    {open && open.count > 0 && (
                        <li className="flex items-start gap-3 px-4 py-3">
                            <span className="min-w-0 flex-1">
                                <span className="block text-[13.5px] font-semibold text-ink">{floorCount(open.count, boardOk?.capped ?? false)} open, unclaimed</span>
                                {open.meta && <span className="block text-[11.5px] text-dim">{open.meta}</span>}
                            </span>
                            <StatusChip word={CRAFT_WORD.open} size="sm" />
                        </li>
                    )}
                    {under.length === 0 && (!open || open.count === 0) && board?.status !== 'unavailable' && board?.status !== 'loading' && (
                        <li className="px-4 py-4 text-[13px] text-mute">No crafts under way.</li>
                    )}
                </ul>
            )}
            {state.status === 'ok' && board?.status === 'unavailable' && <PanelUnavailable what="the craft board" onRetry={retry} />}
        </HubPanel>
    );
}

// ── Who's doing the work ─────────────────────────────────────────────────────────────────────────────────────────

function WorkPanel({ state, index, retry, className }: { state: ReadState<{ rows: LogisticsWorkRow[] }>; index: number; retry: () => void; className?: string }) {
    // Listed by name, never ranked: each person's own counts, and no bar that would read as a ranking.
    const rows = state.status === 'ok' ? state.data.rows.filter((r) => workWords(r) !== '').sort((a, b) => a.name.localeCompare(b.name)) : [];
    return (
        <HubPanel title="Who's doing the work" icon="fa-people-carry-box" index={index} area={5} className={className} right={<MonoLabel size="xs" tone="faint">30 days</MonoLabel>}>
            {state.status === 'loading' && <PanelLoading rows={3} label="Loading who's doing the work" />}
            {state.status === 'unavailable' && <PanelUnavailable what="the work" onRetry={retry} />}
            {state.status === 'ok' && rows.length === 0 && <p className="px-4 py-4 text-[13px] text-mute">No signed work in 30 days.</p>}
            {state.status === 'ok' && rows.length > 0 && (
                <ul className="grid @min-[30rem]:grid-cols-2 py-1.5">
                    {rows.map((r) => (
                        <li key={r.userId} className="flex items-center gap-3 px-4 py-2 min-w-0">
                            <MemberChip userId={r.userId} person={{ id: r.userId, name: r.name }} density="row" meta={workWords(r)} className="flex-1" />
                        </li>
                    ))}
                </ul>
            )}
        </HubPanel>
    );
}
