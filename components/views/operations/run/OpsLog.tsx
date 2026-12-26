import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { HydratedOperation, OperationLogEntry } from '../../../../types';
import { ActionButton, FilterBar, MonoLabel, Pager, TextInput, usePageSize } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useOperations } from '../../../../contexts/OperationsContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { clock24 } from '../../../../lib/operations/lanes';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { announceDetailChanged } from '../debrief/debriefClient';
import { spanWords } from '../shell/shellModel';
import { ORDER_SECTION_WORDS } from '../plan/planModel';
import { changedLines, filterLog, lastLookKey, logFilterCounts, logKindOf, newSince, searchLog, type LogFilter } from './runModel';
import { LineAuthor, LineWords } from './LogWho';
import { OPS_GLANCE, OPS_SEARCH_AT, useHeadingRef, useHeldPages, type HeldPages } from '../opsLists';

/**
 * "New lines arrived." over a log held on a later page (the Finances Ledger's "New entries arrived"): the reader stays
 * where they are until they ask, and Show them goes back to page 1, live.
 */
function NewLines({ paged }: { paged: HeldPages<unknown, OperationLogEntry> }) {
    if (paged.page === 1 || paged.arrived === 0) return null;
    return (
        <div className="flex items-center justify-between gap-3 border-b border-line-2 bg-accent-soft px-4 py-2 motion-safe:animate-rise" data-testid="log-new" role="status">
            <span className="text-[12.5px] text-ink">{paged.arrived === 1 ? 'A new line arrived.' : `${paged.arrived} new lines arrived.`}</span>
            <ActionButton variant="link" size="sm" onClick={paged.showNew} className="max-md:min-h-11">Show them</ActionButton>
        </div>
    );
}

/**
 * One line of the log: when (24-hour, the reader's zone), its kind as a glyph and a word, who, what. The HUD's
 * "What changed" gives each line two rows and a glyph tile; the wall's log is `dense`, one line a row with the
 * kind and the author trailing it in mono, so a commander reads more of it at once.
 */
function LogLine({ line, timeZone, fresh, dense = false }: { line: OperationLogEntry; timeZone?: string | null; fresh: boolean; dense?: boolean }) {
    const kind = logKindOf(line.entryType);
    const at = Date.parse(line.createdAt);
    const loud = line.entryType === 'ORDER' || line.entryType === 'ALERT' || line.entryType === 'EAM';
    if (dense) {
        return (
            <li className={cx('grid grid-cols-[40px_minmax(0,1fr)] items-baseline gap-x-3 px-4 py-2.5 border-b border-line-2 last:border-b-0', fresh && 'bg-panel-2')} data-kind={line.entryType} data-fresh={fresh ? '' : undefined}>
                <span className={cx('font-mono text-[10.5px] tabular-nums', fresh ? 'text-accent' : 'text-dim')}>{Number.isFinite(at) ? clock24(at, timeZone) : '--:--'}</span>
                <span className="min-w-0 break-words text-[13px] leading-snug">
                    <i className={cx('fa-solid mr-2 text-[10px]', kind.icon, loud ? 'text-ink-2' : 'text-faint')} aria-hidden="true" />
                    {fresh && <span className="sr-only">New: </span>}<span className={loud ? 'font-semibold text-ink' : 'text-ink-2'}><LineWords line={line} /></span>
                    <span className="ml-2 whitespace-nowrap font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint">
                        {kind.word}{line.section ? ` · ${ORDER_SECTION_WORDS[line.section]}` : ''}{line.author && <> · <LineAuthor author={line.author} /></>}
                    </span>
                </span>
            </li>
        );
    }
    return (
        <li className={cx('grid grid-cols-[44px_28px_minmax(0,1fr)] items-start gap-x-3 px-4 py-3 border-b border-line-2 last:border-b-0 motion-safe:transition-colors duration-300', fresh && 'bg-panel-2')} data-kind={line.entryType} data-fresh={fresh ? '' : undefined}>
            <span className={cx('pt-[3px] font-mono text-[10.5px] tabular-nums', fresh ? 'text-accent' : 'text-dim')}>{Number.isFinite(at) ? clock24(at, timeZone) : '--:--'}</span>
            <span className={cx('grid size-7 place-items-center rounded-lg border', loud ? 'border-line-strong bg-well text-ink' : 'border-line bg-panel text-mute')} aria-hidden="true">
                <i className={cx('fa-solid text-[11px]', kind.icon)} />
            </span>
            <span className="min-w-0">
                <span className={cx('block break-words text-[13px] leading-snug', loud ? 'font-semibold text-ink' : 'text-ink-2')}>
                    {fresh && <span className="sr-only">New: </span>}<LineWords line={line} />
                </span>
                <span className="mt-1 block font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint">
                    {kind.word}{line.section ? ` · ${ORDER_SECTION_WORDS[line.section]}` : ''}{line.author && <> · <LineAuthor author={line.author} /></>}
                </span>
            </span>
        </li>
    );
}

/**
 * Post a line to the log (operation:timeline_add): anyone on the roster, or the staff, until it closes. `onPosted`
 * runs once a line is in (the log goes back to its live page 1, so the writer sees their own line). An order is the Command
 * bar's (Issue an order, direction B), never this box's.
 */
function PostBox({ operationId, placeholder, onPosted, top = false }: {
    operationId: string;
    placeholder: string;
    onPosted?: () => void;
    /** Drawn under the bar, next to the newest line (the wall), rather than at the card's foot (the HUD). */
    top?: boolean;
}) {
    const { addOperationTimelineEntry } = useOperations();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = async () => {
        const body = text.trim();
        if (!body) { setError('Write something to log.'); return; }
        setBusy(true);
        setError(null);
        try {
            await addOperationTimelineEntry(operationId, body);
            setText('');
            onPosted?.();
            announceDetailChanged(operationId);
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <form className={cx('shrink-0 px-4 py-3', top ? 'border-b border-line-2 bg-panel-2/40' : 'border-t border-line-2')} onSubmit={(e) => { e.preventDefault(); void send(); }} data-testid="log-post">
            <div className="flex items-center gap-2">
                <TextInput
                    value={text}
                    onChange={(e) => { setText(e.target.value); setError(null); }}
                    placeholder={placeholder}
                    aria-label={placeholder}
                    maxLength={OPERATION_TEXT_LIMITS.note}
                    autoComplete="off"
                    className="min-w-0 flex-1"
                />
                <ActionButton type="submit" variant="ghost" size="sm" loading={busy}>{top ? 'Log' : 'Post'}</ActionButton>
            </div>
            {error && <p role="alert" className="mt-2 text-[12px] text-risk">{error}</p>}
        </form>
    );
}

/** The page's operation without its detail read (the log is the detail's alone): never "Nothing logged yet". */
export const LOG_UNAVAILABLE_WORDS = "The log couldn't be read.";

/**
 * The commander wall's ops log: every line, or the orders, or the status changes (the kit filter bar's quick row, counted), a
 * search once it runs past twelve lines, and the kit Pager, Newer and Older: one page scroll, no box of its own. Page 1 is
 * live; a later page holds still while lines arrive and offers "New lines arrived", and every count on the card reads what
 * that page reads. The staff and the deputies log an entry in the box under the bar, next to the newest line (newest first);
 * their orders are the Command bar's. Posting takes the reader to page 1. With `markNew` (a run staff member on the roster:
 * their HUD's What changed, before direction B) the lines logged since they last looked are marked and counted, the look kept
 * as What changed keeps it.
 */
export function WallLog({ operation, timeZone, canPost, markNew = false }: { operation: HydratedOperation; timeZone?: string | null; canPost: boolean; markNew?: boolean }) {
    const lastLook = useLastLook(operation.id, markNew);
    const isFresh = (l: OperationLogEntry) => lastLook !== null && Date.parse(l.createdAt) > lastLook;
    const fresh = useMemo(() => newSince(changedLines(operation.log), lastLook), [operation.log, lastLook]);
    const [filter, setFilter] = useState<LogFilter>('all');
    const [term, setTerm] = useState('');
    const [size, setSize] = usePageSize('ops.log');
    const derive = useCallback((log: HydratedOperation['log'] | null | undefined) => searchLog(filterLog(log, filter), term), [filter, term]);
    const paged = useHeldPages(operation.log, derive, size, `${filter}|${term.trim().toLowerCase()}`);
    const total = useMemo(() => changedLines(paged.source).length, [paged.source]);
    const counts = useMemo(() => logFilterCounts(paged.source, term), [paged.source, term]);
    const headRef = useHeadingRef('wall-log');
    const clearAll = () => { setFilter('all'); setTerm(''); };
    return (
        <section aria-labelledby="wall-log" data-op-home="ops-log" className="flex flex-1 flex-col rounded-[13px] border border-line bg-panel" data-testid="wall-log">
            <div className="flex shrink-0 flex-col gap-2.5 px-4 py-3 border-b border-line-2">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <MonoLabel as="h3" id="wall-log" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Ops log</MonoLabel>
                    <span className="flex-1" aria-hidden="true" />
                    {fresh > 0 && <span className={NEW_BADGE} data-testid="wall-log-new">{fresh} new</span>}
                </span>
                <FilterBar
                    label="Filter the ops log"
                    search={total > OPS_SEARCH_AT || term !== '' ? { value: term, onChange: setTerm, placeholder: 'Search the log', label: 'Search the ops log' } : undefined}
                    quick={{
                        label: 'Show',
                        options: [
                            { key: 'all', label: 'All', count: counts.all },
                            { key: 'orders', label: 'Orders', count: counts.orders },
                            { key: 'status', label: 'Status', count: counts.status },
                        ],
                        value: filter,
                        onChange: (k) => setFilter(k as LogFilter),
                        defaultValue: 'all',
                    }}
                    count={{ shown: paged.total, total, noun: 'lines', nounOne: 'line', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
            </div>
            {canPost && <PostBox operationId={operation.id} placeholder="Log an entry…" onPosted={paged.showNew} top />}
            <NewLines paged={paged} />
            {paged.total === 0 ? (
                <p className="px-4 py-6 text-[12.5px] text-dim">
                    {operation.logUnavailable ? LOG_UNAVAILABLE_WORDS : term.trim() !== '' ? 'Nothing logged matches.' : filter !== 'all' ? 'Nothing logged of that kind.' : 'Nothing logged yet.'}
                </p>
            ) : (
                <>
                    <ol key={paged.page} className="motion-safe:animate-rise" aria-label="Ops log, newest first">
                        {paged.rows.map((l) => <LogLine key={l.id} line={l} timeZone={timeZone} fresh={isFresh(l)} dense />)}
                    </ol>
                    <Pager docked
                        page={paged.page}
                        pages={paged.pages}
                        total={paged.total}
                        noun="lines"
                        nounOne="line"
                        order="newest first"
                        words="time"
                        onPage={paged.setPage}
                        size={size}
                        onSize={setSize}
                        focusRef={headRef}
                        label="Ops log pages"
                        className="rounded-b-[13px]"
                    />
                </>
            )}
        </section>
    );
}

function readLastLook(operationId: string): number | null {
    try {
        const raw = window.localStorage.getItem(lastLookKey(operationId));
        const n = raw === null ? NaN : Number(raw);
        return Number.isFinite(n) ? n : null;
    } catch {
        return null;
    }
}

function writeLastLook(operationId: string, at: number): void {
    try { window.localStorage.setItem(lastLookKey(operationId), String(at)); } catch { /* storage refused: the next look shows nothing as new */ }
}

/**
 * When the viewer last looked at this operation's log (kept in this browser), read once on mount. The look is recorded when the
 * log is left or the tab is hidden, so a line that arrives while reading stays new until then. Off, nothing is read or written.
 */
function useLastLook(operationId: string, on: boolean): number | null {
    const [lastLook] = useState<number | null>(() => (on ? readLastLook(operationId) : null));
    useEffect(() => {
        if (!on) return undefined;
        const record = () => writeLastLook(operationId, Date.now());
        const onHide = () => { if (document.visibilityState === 'hidden') record(); };
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('pagehide', record);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('pagehide', record);
            record();
        };
    }, [operationId, on]);
    return lastLook;
}

const NEW_BADGE = 'rounded-md border border-accent-line bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-accent';

/**
 * The HUD's "What changed": the log since the member last looked (kept in this browser), the new lines marked,
 * newest first. The look is recorded when the HUD is left or the tab is hidden, so a line that arrives while reading
 * stays new until then. A glance: six lines, or every new one, then "All N lines" opens the whole log in place,
 * paged with the kit Pager, Newer and Older: page 1 is live, a later page holds still while lines arrive and offers
 * "New lines arrived". Posting takes the reader back to page 1.
 */
export function WhatChanged({ operation, timeZone, nowMs, canPost }: { operation: HydratedOperation; timeZone?: string | null; nowMs: number; canPost: boolean }) {
    const lastLook = useLastLook(operation.id, true);
    const [all, setAll] = useState(false);
    const [size, setSize] = usePageSize('ops.whatChanged');
    const paged = useHeldPages(operation.log, changedLines, size, 'all');
    const lines = useMemo(() => changedLines(operation.log), [operation.log]);
    // New is a line logged after the last look, judged on the line itself (a held page keeps its marks).
    const isFresh = (l: OperationLogEntry) => lastLook !== null && Date.parse(l.createdAt) > lastLook;
    const fresh = newSince(lines, lastLook);
    const glance = lines.slice(0, Math.max(OPS_GLANCE, fresh));
    const headRef = useHeadingRef('what-changed');
    const open = () => {
        setAll(true);
        // The heading takes the focus, so a keyboard reader carries on from the top of the whole log.
        requestAnimationFrame(() => headRef.current?.focus());
    };
    const shown = all ? paged.rows : glance;
    return (
        <section aria-labelledby="what-changed" data-op-home="ops-log" className="flex flex-1 flex-col rounded-[13px] border border-line bg-panel" data-testid="what-changed">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 border-b border-line-2">
                <MonoLabel as="h3" id="what-changed" tabIndex={-1} size="xs" weight="bold" tone="accent" className="tracking-[0.16em] outline-hidden">What changed</MonoLabel>
                {lastLook !== null && <MonoLabel size="xs" tone="faint" className="tracking-[0.08em]">since you last looked · {spanWords(nowMs - lastLook)}</MonoLabel>}
                <span className="flex-1" aria-hidden="true" />
                {fresh > 0 && <span className={NEW_BADGE} data-testid="what-changed-new">{fresh} new</span>}
            </div>
            {all && <NewLines paged={paged} />}
            {lines.length === 0 ? (
                <p className="px-4 py-6 text-[12.5px] text-dim">{operation.logUnavailable ? LOG_UNAVAILABLE_WORDS : 'Nothing logged yet.'}</p>
            ) : (
                <ol key={all ? paged.page : 'glance'} className={cx(all && 'motion-safe:animate-rise')} aria-label="What changed, newest first">
                    {shown.map((l) => <LogLine key={l.id} line={l} timeZone={timeZone} fresh={isFresh(l)} />)}
                </ol>
            )}
            {!all && lines.length > glance.length && (
                <div className="border-t border-line-2 px-4 py-2.5">
                    <ActionButton variant="link" size="sm" onClick={open} data-testid="what-changed-all">All {lines.length} lines</ActionButton>
                </div>
            )}
            {all && lines.length > 0 && (
                <Pager docked
                    page={paged.page}
                    pages={paged.pages}
                    total={paged.total}
                    noun="lines"
                    nounOne="line"
                    words="time"
                    onPage={paged.setPage}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="What changed pages"
                />
            )}
            <span className="flex-1" aria-hidden="true" />
            {canPost && <PostBox operationId={operation.id} placeholder="Post to the ops log…" onPosted={paged.showNew} />}
        </section>
    );
}
