import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
    ActionButton, FilterBar, MemberChip, MonoLabel, Pager, Provenance, StatusChip, Timeline, TimelineItem, WithheldSummary, useCursorPages, usePageSize,
    type TimelineTone,
} from '../../../shared/ui';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import { ENTITY_ID, ENTITY_VIEWS, UUID_ID } from '../../../../lib/addressable';
import { viewIntent } from '../../../../lib/screenPreload';
import type { PersonnelRecord, RecordCursor, RecordHistorySection } from '../../../../types';
import { EmptyLine } from './RecordSection';
import {
    ENTER_CLASS, HISTORY_FILTERS, HISTORY_KIND_TONE, PAGED_IN_VIEW, buildHistory, enterDelay, eventWords, historyChips, historyInView, historySinceLine,
    monthYear, systemActorWords, type HistoryFilter, type HistoryRow,
} from './recordFormat';
import type { HistoryMoreMap } from './useHistoryPages';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';

/**
 * The history: one stream of what the member did and what was done to their record, every row naming
 * the module it came from. Each part keeps its own honesty: a part the server could not page says how
 * much it shows, a part the viewer may not read is counted as withheld, a part that failed to load
 * says so. An operation or request row opens what it lists when the mount hands an opener for it (the
 * HR self tabs it replaced did); otherwise it is plain text, never a control that does nothing.
 *
 * The history is the Service tab. It wears the kit FilterBar (the kinds as the counted quick row that wraps, the
 * live count) and ends in the kit Pager: Newer / Older over the history's cursor (`useCursorPages`), 25 to a page
 * by default (25 / 50 / 100 remembered on the device). Older shows the next page of what is loaded and, at its end,
 * reads the next server page of the lists that set the horizon (useHistoryPages); Newer steps back to a page
 * already seen, with no read.
 *
 * Fold 3: operations and requests page back from the server (`more` / `onMore`); every other part
 * arrives whole. While a paged list has more on the server, the stream stops at its HORIZON (the
 * newest of the oldest loaded dates among the paged lists in view that still have more), so an older
 * change never sits beside a gap where operations belong. A list is known complete only when its
 * cursor is `null`; an absent cursor key never reads as complete.
 */
export type { HistoryFilter };

/** Opens a row's operation or request by id, through the mount's gated openers; an answer settles once the press has landed or been refused. */
export interface HistoryOpeners {
    operation?: (id: string) => void | Promise<void>;
    request?: (id: string) => void | Promise<void>;
    /** Posts held opens a Government seat's office record (its address; the Government shell decides who may). */
    office?: (id: number) => void;
    /** w6: the record header's unit opens the unit's page (its address, behind the org chart's gate). */
    unit?: (id: number) => void;
    /** The Conduct card opens a judgment ("By judgment 2026-04") and a disputing case (the case-only frame's rule). */
    judgment?: (id: string) => void;
    courtCase?: (id: string) => void;
}

/** The history's heading: Overview's "Full history" and every page move land keyboard focus here. */
export const HISTORY_HEADING_ID = 'record-history-title';

/** Why a peer sees a request count and no rows. */
export const REQUESTS_WITHHELD_HOW = 'Only the member and dispatch see these.';

/** An older page that did not load (its Try again asks for the same page). */
export const OLDER_FAILED = "Couldn't read older entries.";
/** Some part of the history could not be read (its Try again reads the record again). */
export const HISTORY_PART_FAILED = "Some of this history couldn't load.";
/** A page past the end of what the server had (the last page ended exactly on a page's edge). */
export const NO_OLDER = 'No older entries.';

/** The reader's page size for the history, remembered on the device (the kit's `usePageSize` key). */
export const HISTORY_PAGE_SIZE_KEY = 'record-history';

interface HistoryStreamProps {
    /** The record with its loaded pages appended (useHistoryPages). */
    record: PersonnelRecord;
    /** Where each paged list stands; a list absent here is not known complete. */
    more: HistoryMoreMap;
    /** Asks for the next page of the lists named. */
    onMore: (sections: readonly RecordHistorySection[]) => void;
    filter: HistoryFilter;
    onFilter: (f: HistoryFilter) => void;
    prefs: FormatPrefs;
    onRetry: () => void;
    openers?: HistoryOpeners;
    /** The history's place in the panel's staggered entrance. */
    enterIndex?: number;
    /** The record as the server sent it: a new one (a realtime re-read, another member) starts again at page 1. */
    resetKey?: unknown;
}

/** The row's opener, only for an id of the shape its reader takes (a request `SR-…`, an operation uuid). */
function openerFor(row: HistoryRow, openers: HistoryOpeners | undefined): (() => void | Promise<void>) | null {
    if (row.kind === 'requests' && openers?.request && ENTITY_ID.request.re.test(row.id)) {
        const open = openers.request;
        return () => open(row.id);
    }
    if (row.kind === 'operations' && openers?.operation && UUID_ID.re.test(row.id)) {
        const open = openers.operation;
        return () => open(row.id);
    }
    return null;
}

/** A row's node on the timeline: its mark and tone (decoration; the row says what it is in words). */
function nodeOf(row: HistoryRow): { icon: string; tone: TimelineTone; highlight?: boolean } {
    const tone = HISTORY_KIND_TONE[row.kind];
    switch (row.kind) {
        case 'operations': return { icon: 'fa-solid fa-crosshairs', tone };
        case 'requests': return { icon: 'fa-solid fa-life-ring', tone };
        case 'awards': return row.owner === 'academy'
            ? { icon: 'fa-solid fa-certificate', tone }
            : { icon: 'fa-solid fa-medal', tone, highlight: true };
        case 'postings': return { icon: row.key.startsWith('left-') ? 'fa-solid fa-right-from-bracket' : 'fa-solid fa-briefcase', tone };
        case 'changes':
            switch (row.event.kind) {
                case 'rank': return { icon: 'fa-solid fa-angles-up', tone };
                case 'unit': return { icon: 'fa-solid fa-right-left', tone };
                case 'position': return { icon: 'fa-solid fa-id-badge', tone };
                case 'commendation':
                case 'certification': return { icon: 'fa-solid fa-ban', tone: 'risk' };
                case 'away': return { icon: 'fa-solid fa-plane-departure', tone };
                default: return { icon: 'fa-solid fa-pen', tone };
            }
    }
}

/**
 * A pressed row is under way until its record lands or the press is refused: the kit's spinner beside its title (a still glyph
 * under Reduce motion, index.css) and `aria-busy`; a second press on it meanwhile sends nothing more. A row whose record lands
 * leaves the screen with it.
 */
function usePressPending(open: (() => void | Promise<void>) | null): { pending: boolean; press: (() => void) | null } {
    const [pending, setPending] = useState(false);
    const pendingRef = useRef(false);
    const aliveRef = useRef(true);
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);
    const press = useCallback(() => {
        if (open === null || pendingRef.current) return;
        const settled = open();
        if (!settled) return;
        pendingRef.current = true;
        setPending(true);
        const clear = () => {
            pendingRef.current = false;
            if (aliveRef.current) setPending(false);
        };
        settled.then(clear, clear);
    }, [open]);
    return { pending, press: open === null ? null : press };
}

/** One history entry on the timeline (the Service tab's history and Overview's "Latest service" draw the same row). */
export function HistoryEntry({ row, prefs, openers }: { row: HistoryRow; prefs: FormatPrefs; openers?: HistoryOpeners }) {
    const opener = row.kind === 'operations' || row.kind === 'requests' ? openerFor(row, openers) : null;
    const { pending, press } = usePressPending(opener);
    let body: React.ReactNode;
    let status: string | null = null;
    switch (row.kind) {
        case 'operations':
        case 'requests': {
            const open = press;
            // A classified operation's name is drawn out of a report's picture.
            const mark = row.kind === 'operations' && row.classified ? CLASSIFIED_MARK : {};
            status = row.status;
            body = (
                <>
                    {open ? (
                        <button
                            type="button"
                            // The record's code starts as the pointer rests on the row or focus reaches it (code only, never data).
                            {...viewIntent(row.kind === 'operations' ? ENTITY_VIEWS.operation : ENTITY_VIEWS.request)}
                            onClick={open}
                            {...mark}
                            aria-label={`${row.title}, ${formatUserDate(row.at, prefs)}`}
                            aria-busy={pending || undefined}
                            data-pending={pending ? '' : undefined}
                            className={`inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-[13.5px] font-medium underline-offset-2 hover:text-accent hover:underline outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line ${pending ? 'text-accent' : 'text-ink'}`}
                        >
                            <span className="min-w-0 truncate">{row.title}</span>
                            {pending && <i className="fa-solid fa-circle-notch fa-spin flex-none text-[10px] text-accent" aria-hidden="true" />}
                        </button>
                    ) : (
                        <span className="block text-[13.5px] font-medium text-ink truncate" {...mark}>{row.title}</span>
                    )}
                    {row.detail && <MonoLabel size="xs" tone="dim" className="block truncate">{row.detail}</MonoLabel>}
                </>
            );
            break;
        }
        case 'awards':
            body = (
                <>
                    <span className="block text-[13.5px] font-medium text-ink">{row.title}</span>
                    {row.citation && <span className="block mt-0.5 font-serif text-[15px] leading-snug text-ink-2 wrap-break-word">{`“${row.citation}”`}</span>}
                    {row.by && <span className="block text-[12px] text-mute">by <MemberChip person={row.by} density="inline" /></span>}
                </>
            );
            break;
        case 'postings':
            body = (
                <>
                    <span className="block text-[13.5px] font-medium text-ink">{row.title}</span>
                    {row.detail && <span className="block text-[12px] text-mute">{row.detail}</span>}
                </>
            );
            break;
        case 'changes': {
            const { title, detail } = eventWords(row.event);
            const system = systemActorWords(row.event);
            // A rank line carries the reason its maker gave, under the move.
            const reason = row.event.kind === 'rank' ? row.event.reason : undefined;
            body = (
                <>
                    <span className="block text-[13.5px] text-ink-2">
                        <span className="font-medium text-ink">{title}</span>
                        {detail && <span className="text-mute">{` ${detail}`}</span>}
                        {row.event.by ? <span className="text-mute">{' by '}<MemberChip person={row.event.by} density="inline" /></span>
                            : system ? <span className="text-mute">{` ${system}`}</span> : null}
                    </span>
                    {reason && <span className="block mt-0.5 text-[12.5px] text-ink-2 wrap-break-word whitespace-pre-line" data-testid="rank-reason">{reason}</span>}
                </>
            );
            break;
        }
    }
    const node = nodeOf(row);
    // w6 (the service record): a row names no owning module, its status alone.
    return (
        // The timeline lays itself out by its own width (`@container/tl`), inside the file's.
        <TimelineItem
            icon={node.icon}
            tone={node.tone}
            highlight={node.highlight}
            edge
            time={formatUserDate(row.at, prefs)}
            data-history-kind={row.kind}
            aside={status ? <StatusChip word={status} size="sm" dot /> : undefined}
        >
            {body}
        </TimelineItem>
    );
}

/** What the page loader reads of the latest render (the stream as cut now, and where the server lists stand). */
interface LiveHistory {
    /** The filter, size and record this render shows: a loader started under another one stops. */
    reset: unknown;
    cut: HistoryRow[];
    horizonKinds: RecordHistorySection[];
    busy: boolean;
    failed: boolean;
}

export default function HistoryStream({ record, more, onMore, filter, onFilter, prefs, onRetry, openers, enterIndex = 0, resetKey }: HistoryStreamProps) {
    const rows = useMemo(() => buildHistory(record), [record]);
    const { chip, unread, anyUnread, uncounted, anyUncounted, operationsOn } = useMemo(() => historyChips(record, rows), [record, rows]);
    const [size, setSize] = usePageSize(HISTORY_PAGE_SIZE_KEY);
    const headingRef = useRef<HTMLHeadingElement>(null);

    // The paged lists (only a list whose ROWS this viewer reads is in `more`). A cursor is three-state:
    // undefined = not known complete (no key from the server), null = complete, a cursor = more.
    const opsReadable = record.operations?.state === 'ok';
    const reqRows = record.requests.state === 'ok' ? record.requests.data : null;
    const nextOf = (k: RecordHistorySection): RecordCursor | null | undefined => more[k]?.next;
    const statusOf = (k: RecordHistorySection) => more[k]?.status ?? 'idle';
    const opsNext = nextOf('operations');
    const reqNext = nextOf('requests');

    // What this stream cannot show, part by part. A list with a cursor pages to its end (the Pager), so only a list
    // the server sent no cursor for, and counted past what it sent, is capped.
    const opsLoaded = record.operations?.state === 'ok' ? record.operations.data.length : 0;
    const opsCount = record.counts.operations?.state === 'ok' ? record.counts.operations.data : null;
    const opsCapped = opsNext === undefined && opsCount !== null && opsCount > opsLoaded;
    const reqCount = record.counts.requests.state === 'ok' ? record.counts.requests.data : null;
    const reqWithheld = reqRows === null && record.requests.state === 'ok' && reqCount !== null && reqCount > 0 ? reqCount : 0;
    const reqCapped = reqRows !== null && reqNext === undefined && reqCount !== null && reqCount > reqRows.length;
    const eventsCapped = record.eventsMeta?.saturated === true;
    const failed = [record.operations, record.requests, record.positions, record.events].some((r) => r?.state === 'unavailable');
    // Exact only when every paged list the viewer reads says it is complete (null, never absent).
    const pagedComplete = (!opsReadable || opsNext === null) && (reqRows === null || reqNext === null);
    const exact = !opsCapped && reqWithheld === 0 && !reqCapped && !eventsCapped && !failed && pagedComplete;
    const oldest = rows.length > 0 ? rows[rows.length - 1].at : null;

    // A kind with nothing to show is not offered (hidden, never a 0 beside the band's number); one with no count to give
    // (it failed, or only part of it is loaded) stays, without a number. All, and the kind on screen, always stay.
    const filters = HISTORY_FILTERS
        .filter((f) => f.key !== 'operations' || operationsOn)
        .map((f) => ({ key: f.key, label: f.label, count: (f.key === 'all' ? anyUncounted : uncounted[f.key]) ? null : chip[f.key] }))
        .filter((f) => f.key === 'all' || f.key === filter || f.count !== 0);

    const { cut, horizonKinds } = historyInView(rows, more, filter);
    const inView = PAGED_IN_VIEW[filter];
    const busy = inView.some((k) => statusOf(k) === 'loading');
    const failedKinds = inView.filter((k) => statusOf(k) === 'failed');

    // The page loader reads the stream as the LATEST render cut it: an Older past what is loaded asks the server for
    // the lists that set the horizon and waits for the render that lands them (or says they failed).
    // A new filter, page size or record starts again at page 1.
    const reset = useMemo(() => ({ filter, size, resetKey }), [filter, size, resetKey]);
    const liveRef = useRef<LiveHistory>({ reset, cut, horizonKinds, busy, failed: horizonKinds.some((k) => statusOf(k) === 'failed') });
    useLayoutEffect(() => {
        liveRef.current = { reset, cut, horizonKinds, busy, failed: horizonKinds.some((k) => statusOf(k) === 'failed') };
    });
    const onMoreRef = useRef(onMore);
    useLayoutEffect(() => { onMoreRef.current = onMore; });
    const waitersRef = useRef<Array<() => void>>([]);
    useEffect(() => {
        const waiting = waitersRef.current;
        waitersRef.current = [];
        for (const wake of waiting) wake();
    });
    const aliveRef = useRef(true);
    useEffect(() => {
        aliveRef.current = true;
        return () => {
            aliveRef.current = false;
            for (const wake of waitersRef.current) wake();
            waitersRef.current = [];
        };
    }, []);

    const load = useCallback(async (cursor: number | null) => {
        const start = cursor ?? 0;
        let asked = false;
        for (;;) {
            const s = liveRef.current;
            // A page asked for under another filter or record (or a closed history) asks the server for nothing more.
            if (!aliveRef.current || s.reset !== reset) throw new Error('stale');
            const enough = s.cut.length >= start + size;
            const serverMore = s.horizonKinds.length > 0;
            // Page 1 is what the record brought (it never reads more on its own); Older carries on from its last row.
            if (cursor === null && !enough) return { rows: s.cut.slice(0, size), next: serverMore ? s.cut.length : null };
            if (enough || !serverMore) {
                const next = s.cut.length > start + size || serverMore ? start + size : null;
                return { rows: s.cut.slice(start, start + size), next };
            }
            // A failed list is asked again once (Try again, or Older pressed again); failing again is the move's failure.
            if (s.failed && asked) throw new Error(OLDER_FAILED);
            if (!s.busy) {
                onMoreRef.current(s.horizonKinds);
                asked = true;
            }
            await new Promise<void>((wake) => { waitersRef.current.push(wake); });
        }
    }, [size, reset]);

    const pages = useCursorPages<HistoryRow, number>(load, reset);
    // Page 1's first read settles a microtask after mount: until then it is the cut's first page, never an empty flash.
    const firstRead = pages.page === 1 && pages.status === 'loading' && pages.rows.length === 0;
    const rendered = firstRead ? cut.slice(0, size) : pages.rows;
    const reading = pages.status === 'loading' && !firstRead;
    const olderFailed = pages.status === 'error';

    const showsReq = filter === 'all' || filter === 'requests';
    const showsOps = filter === 'all' || filter === 'operations';
    const showsChanges = filter === 'all' || filter === 'changes';
    const loadedOf = (k: RecordHistorySection): number => rows.reduce((n, r) => (r.kind === k ? n + 1 : n), 0);
    const total = (filter === 'all' ? anyUncounted : uncounted[filter]) ? null : chip[filter];
    // A kind that could not be read says so in the failure line; its list is never "Nothing on record yet.".
    const viewUnread = filter === 'all' ? anyUnread : unread[filter];
    // Nothing to page through: no Pager under an empty or failed list (the kit's own rule).
    const pagerShown = rendered.length > 0 || pages.page > 1;

    return (
        <div className="flex min-w-0 flex-col">
        <section id="record-history" aria-labelledby={HISTORY_HEADING_ID} className={`min-w-0 rounded-[13px] border border-line bg-panel ${ENTER_CLASS}`} style={enterDelay(enterIndex)} data-record-section="record-history">
            <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-[18px] pt-[14px] pb-2">
                <i aria-hidden="true" className="fa-solid fa-clock-rotate-left text-[12px] text-accent" />
                {/* Focusable by script only (Overview's "Full history" and every page move land here), never a Tab stop. */}
                <h3 ref={headingRef} id={HISTORY_HEADING_ID} tabIndex={-1} className="rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                    <MonoLabel size="md" tone="accent" weight="bold">Service history</MonoLabel>
                </h3>
                {exact && oldest && (
                    <MonoLabel size="sm" tone="mute" className="tabular-nums">{`Since ${monthYear(oldest, prefs.timezone)}`}</MonoLabel>
                )}
            </header>
            <div className="px-[18px] pb-3">
                <FilterBar
                    label="Filter the history"
                    quick={{ label: 'Filter the history', options: filters, value: filter, onChange: (k: string) => onFilter(k as HistoryFilter), defaultValue: 'all', phoneMenu: 'Show' }}
                    count={{ shown: total, total: anyUncounted ? null : chip.all, noun: 'entries', nounOne: 'entry', order: 'newest first' }}
                />
            </div>
            <div className="px-[18px] pb-[14px]">
                {rendered.length === 0 ? (
                    pages.page > 1 || !viewUnread ? <div className="py-3"><EmptyLine>{pages.page > 1 ? NO_OLDER : 'Nothing on record yet.'}</EmptyLine></div> : null
                ) : (
                    <Timeline label="Service history entries" className="pt-1">
                        {rendered.map((r) => <HistoryEntry key={r.key} row={r} prefs={prefs} openers={openers} />)}
                    </Timeline>
                )}
                {/* The history's status lines. */}
                <div className="mt-2 flex flex-col gap-1" data-history-status="">
                    {showsOps && opsCapped && (
                        <Provenance scope="partial" counted={loadedOf('operations')} of={opsCount} what="operations" whatOne="operation" remedy="" prefs={prefs} />
                    )}
                    {showsReq && reqCapped && reqRows && (
                        <Provenance scope="partial" counted={loadedOf('requests')} of={reqCount} what="requests" whatOne="request" remedy="" prefs={prefs} />
                    )}
                    {(olderFailed || failedKinds.length > 0) && !reading && (
                        <p className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status">
                            <span>{OLDER_FAILED}</span>
                            {/* An Older that failed asks for the same page; a list that failed under another filter, page size or page asks again. */}
                            <ActionButton variant="link" size="sm" onClick={olderFailed ? pages.retry : () => onMore(failedKinds)}>Try again</ActionButton>
                        </p>
                    )}
                    {showsReq && reqWithheld > 0 && (
                        <WithheldSummary
                            withheld={reqWithheld}
                            total={reqWithheld + chip.all}
                            what="entries"
                            reasons={[{ count: reqWithheld, mechanism: 'Outside your access', how: REQUESTS_WITHHELD_HOW }]}
                        />
                    )}
                    {showsChanges && eventsCapped && record.eventsMeta && (
                        <Provenance scope="partial" counted={record.eventsMeta.returned} of={null} limit={record.eventsMeta.cap} what="changes" whatOne="change" oldest={record.eventsMeta.oldestIncludedAt ?? undefined} remedy="" prefs={prefs} />
                    )}
                    {failed && (
                        <p className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status">
                            <span>{HISTORY_PART_FAILED}</span>
                            <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                        </p>
                    )}
                    {showsChanges && record.historySince && (
                        <p className="text-[12px] text-dim">{historySinceLine(record.historySince, prefs.timezone)}</p>
                    )}
                </div>
            </div>
        </section>
            {pagerShown && <Pager
                className="mt-3"
                page={pages.page}
                pages={null}
                hasNext={pages.hasOlder}
                total={null}
                noun="entries"
                nounOne="entry"
                words="time"
                onPage={(to) => (to < pages.page ? pages.newer() : pages.older())}
                busy={reading}
                size={size}
                onSize={setSize}
                focusRef={headingRef}
                label="History pages"
            />}
        </div>
    );
}
