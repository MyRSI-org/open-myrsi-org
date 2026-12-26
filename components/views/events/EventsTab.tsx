import React, { useRef, useState } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { FilterBar, OrgActorMark, Pager, RowTable, SkeletonRows, type Column } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { formatOpDateTimeWithZone } from '../../../lib/time';
import { EVENT_LIST_FILTERS, type AlliedEventRow, type EventListFilter, type OrgEventRow } from '../../../lib/events';
import { useEventList } from '../../../hooks/useEvents';
import CouldntLoad from '../operations/CouldntLoad';
import { ANSWER_WORDS, AUDIENCE_WORDS, FILTER_NONE, FILTER_WORDS, NO_ANSWER, eventLink, isEventListFilter } from './eventsModel';

/** A link that opens in place (a plain click) and still opens a new tab on a modified click. */
const placeClick = (go: () => void) => (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go();
};

/**
 * v16 Events EB: Operations › Events. The kit FilterBar (Upcoming, Past, Cancelled as the quick row, one at a time), "From
 * allies" over the first Upcoming page (the org, the title, the time and the place: no page, no answer, no names), the rows
 * (date, title, place, who for, my answer) each opening the event's page, and the kit Pager on the server's cursor. A failed
 * list says so with Retry, never "nothing"; allies that could not be read say so too.
 */
/** Each allied row with a key of its fields and how many alike rows came before it (two rows can match in every field). */
function keyedApart(rows: readonly AlliedEventRow[]): Array<{ r: AlliedEventRow; key: string }> {
    const seen = new Map<string, number>();
    return rows.map((r) => {
        const base = `${r.orgName}|${r.startsAt}|${r.title}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        return { r, key: `${base}|${n}` };
    });
}

const EVENTS_FILTER_KEY = 'events-tab-filter';
function storedFilter(): EventListFilter {
    try {
        const v = sessionStorage.getItem(EVENTS_FILTER_KEY);
        return isEventListFilter(v) ? v : 'upcoming';
    } catch {
        return 'upcoming';
    }
}

export default function EventsTab() {
    const { viewEvent } = useNavActions();
    const { units = [] } = useData() as unknown as { units?: Array<{ id: number; name: string }> };
    const fmt = useFormatDate();
    const when = (iso: string) => formatOpDateTimeWithZone(iso, fmt.prefs);
    const headRef = useRef<HTMLHeadingElement>(null);
    // The filter outlives a visit to an event's page (Back lands on the same one): a per-viewer convenience in this tab's
    // session storage, read and written inside try (a private window or blocked storage starts on Upcoming).
    const [filter, setFilter] = useState<EventListFilter>(storedFilter);
    const chooseFilter = (f: EventListFilter) => {
        setFilter(f);
        try { sessionStorage.setItem(EVENTS_FILTER_KEY, f); } catch { /* storage blocked: the filter lives for this mount */ }
    };
    const { pages, allied } = useEventList(filter);
    const rows = pages.rows;
    const failedFirst = pages.status === 'error' && rows.length === 0;
    const unitName = (id: number | null) => units.find((u) => u.id === id)?.name ?? null;
    const whoFor = (r: OrgEventRow) => (r.audience === 'unit' ? unitName(r.unitId) ?? AUDIENCE_WORDS.unit : AUDIENCE_WORDS[r.audience]);

    const columns: Column<OrgEventRow>[] = [
        {
            key: 'when', header: 'When', width: '190px', phone: true,
            render: (r) => <span className="font-mono text-[12px] tabular-nums text-ink-2">{when(r.startsAt)}</span>,
        },
        {
            key: 'event', header: 'Event', width: 'minmax(0,2fr)', phone: true,
            render: (r) => (
                <a href={eventLink(r.id)} onClick={placeClick(() => viewEvent(r.id))} data-testid="event-row-open"
                    className="truncate text-[13.5px] font-semibold text-ink hover:text-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line">
                    {r.title}
                </a>
            ),
        },
        { key: 'where', header: 'Where', width: 'minmax(0,1fr)', hideBelow: 'md', render: (r) => <span className="truncate text-[12.5px] text-ink-2">{r.placeLabel ?? ''}</span> },
        { key: 'for', header: 'Who for', width: 'minmax(0,1fr)', hideBelow: 'md', render: (r) => <span className="truncate text-[12.5px] text-ink-2" data-testid="event-row-for">{whoFor(r)}</span> },
        {
            key: 'mine', header: 'My answer', width: '110px', phone: true,
            render: (r) => (
                <span className={r.myAnswer ? 'text-[12.5px] font-medium text-ink' : 'text-[12.5px] text-mute'} data-testid="event-row-answer">
                    {r.myAnswer ? ANSWER_WORDS[r.myAnswer] : NO_ANSWER}
                </span>
            ),
        },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="events-tab">
            <FilterBar
                label="Filter the events"
                quick={{
                    label: 'Events',
                    options: EVENT_LIST_FILTERS.map((f) => ({ key: f, label: FILTER_WORDS[f], count: null })),
                    value: filter,
                    defaultValue: 'upcoming',
                    onChange: (k) => chooseFilter(isEventListFilter(k) ? k : 'upcoming'),
                    tone: 'accent',
                }}
                onClearAll={() => chooseFilter('upcoming')}
            />

            {filter === 'upcoming' && allied !== undefined && (allied === null || allied.length > 0) && <FromAllies rows={allied} when={when} />}

            {failedFirst && (
                <div className="rounded-[11px] border border-line bg-panel px-5 py-4">
                    <CouldntLoad what="the events" onRetry={pages.retry} data-testid="events-unavailable" />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <SkeletonRows rows={5} bar="h-9" label="Loading the events" delay={SKELETON_DELAY_MS} className="rounded-[11px] border border-line bg-panel px-5 py-6" data-testid="events-loading" />
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="events-empty">
                    <i className="fa-solid fa-calendar-day text-[16px] text-faint" aria-hidden="true" />
                    {FILTER_NONE[filter]}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <section aria-labelledby="events-head" className="flex flex-col gap-3" data-testid="events-list">
                    <h2 id="events-head" ref={headRef} tabIndex={-1} className="sr-only">{`${FILTER_WORDS[filter]} events, page ${pages.page}`}</h2>
                    <div key={pages.page} className="animate-rise">
                        <RowTable columns={columns} rows={rows} rowKey={(r) => r.id} caption="Events" />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel px-5 py-4">
                            <CouldntLoad what="the next page" onRetry={pages.retry} data-testid="events-older-unavailable" />
                        </div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={null}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        noun="events"
                        nounOne="event"
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        focusRef={headRef}
                        label="Event pages"
                    />
                </section>
            )}
        </div>
    );
}

/**
 * "From allies": the org (its mark, so a report picture marks the name), the title, the time and the place. Nothing opens and
 * nothing answers.
 */
function FromAllies({ rows, when }: { rows: AlliedEventRow[] | null; when: (iso: string) => string }) {
    return (
        <section aria-labelledby="events-allies-head" className="rounded-[11px] border border-line bg-panel" data-testid="events-allies">
            <h2 id="events-allies-head" className="border-b border-line-2 px-5 py-3 text-[13px] font-semibold text-accent">From allies</h2>
            {rows === null ? (
                <p role="status" className="flex items-center gap-2.5 px-5 py-4 text-[12.5px] text-ink-2" data-testid="events-allies-unavailable">
                    <i className="fa-solid fa-triangle-exclamation text-[11px] text-warn" aria-hidden="true" />
                    {"Events from allies couldn't be loaded."}
                </p>
            ) : (
                <ul className="divide-y divide-line-2">
                    {/* Two allies' rows can match in every field (no id crosses), so a row's key counts the alike ones before it. */}
                    {keyedApart(rows).map(({ r, key }) => (
                        <li key={key} className="grid gap-x-4 gap-y-0.5 px-5 py-3 md:grid-cols-[190px_minmax(0,1.2fr)_minmax(0,2fr)_minmax(0,1fr)]" data-testid="events-allied-row">
                            <span className="font-mono text-[12px] tabular-nums text-ink-2">{when(r.startsAt)}</span>
                            <OrgActorMark name={r.orgName} className="min-w-0" />
                            <span className="truncate text-[13.5px] font-semibold text-ink">{r.title}</span>
                            <span className="truncate text-[12.5px] text-mute">{r.placeLabel ?? ''}</span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
