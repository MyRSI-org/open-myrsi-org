import React, { useMemo, useState } from 'react';
import type { FleetBooking, FleetBookingView, FleetHull } from '../../../../types';
import { ActionButton, FilterBar, MonoLabel, Pager, StatusChip, WeekGrid, usePagedRows, usePageSize, type BarFacet, type WeekGridBlock, type WeekGridRow } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { withViewTransition } from '../../../../lib/motion';
import { fleetQuery, useFleetRead } from '../useFleetRead';
import { berthNames, landBerths, landCalendar } from '../fleetReads';
import { useFleetTime } from '../fleetTime';
import { useFleetAct } from '../useFleetAct';
import { useOpenOperation } from '../useOpenOperation';
import { hullTitle, opLabel } from '../fleetModel';
import { BlockSkeleton } from '../shell/states';
import { OfficerEmpty, OfficerFrame, OfficerUnavailable } from '../shell/OfficerFrame';
import type { FleetShellApi } from '../shell/FleetShell';
import { BookingDialog, CellDialog } from './BookingDialogs';
import {
    bookingCounts, bookingFiltersOf, bookingPasses, bookingQueryOf, calendarFroms, mayEnd, mergeBookings, rowOrder, rowSub, rowTag, todayIndexOf, waitingRequests, weekBlocks, weekStartOf, weekStates,
    DEFAULT_BOOKING_STATE, NO_BOOKING_FILTERS, WEEK_LIMIT, type BlockModel, type BookingFilters, type BookingStateKey,
} from './bookingsModel';

/**
 * Bookings, the hull calendar every operation books against.
 *
 *   The head      the officer pages' one head (OfficerFrame): BOOKINGS, the week and how many hulls and requests.
 *   The focal     what needs an answer: the requests still waiting on an owner, the soonest to lapse first (a request
 *                 on the viewer's own hull is theirs to answer here). Drawn only when there is one, always on top. The
 *                 bar the kit FilterBar: find, Capability and Berth, and the state row. The page opens on the hulls with
 *                 something in the shown week (booked, requested, reserved or lent); "Every hull" draws the rest, to book
 *                 a free day on any of them. The filters ride the address as Hulls' do (q, cap, berth, has), replaced in
 *                 place. The hulls page 25 at a time (the kit Pager). Under md the waiting card shows its first ask and
 *                 folds the rest behind "N more waiting". The stepper the week's ‹ Week of 5 Oct › sits on the grid it
 *                 moves, under the bar; on a phone the grid's own day stepper walks across weeks, so the week stepper
 *                 shows there only while no grid is drawn. The week every shared hull against the reader's Monday to
 *                 Sunday (the kit's WeekGrid; one day at a time under 640px, where one stepper walks the days across
 *                 weeks): a held booking in the org accent (its operation named through the viewer's gate, a dot that
 *                 pulses while it is happening), a request dashed in the accent, an owner's reservation dashed neutral, a
 *                 lent hull neutral across the week. A block says the operation's name only; its time is in its spoken
 *                 words, its title and its dialog. A hull that needs work is still bookable and says so on its row. A
 *                 declined, lapsed or past-its-answer-by request is off the grid. The week steps a year either way (the
 *                 read's reach); a step past it is absent. A free day (click, Enter or Space) asks for the hull for an
 *                 operation; an org-owned hull, or the officer's own, is booked outright. A block opens the booking:
 *                 when, who asked, Open op, Withdraw or Cancel, or Approve and Decline on one's own hull.
 *
 * The server's `fleet_calendar` read (fleet:manage), once or twice a week (bookingsModel.calendarFroms); a read that
 * failed draws no grid and says so, never an empty week. Private hulls are never rows. Each control is on its own
 * permission and is absent without it.
 */
const NO_HULLS: FleetHull[] = [];
const WEEK_OF = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

export default function BookingsPage({ shell }: { shell: FleetShellApi }) {
    const time = useFleetTime();
    const { act, busy } = useFleetAct();
    const openOp = useOpenOperation();
    const [nowMs] = useState(() => Date.now());
    const [offset, setOffset] = useState(0);
    // The filters live in the address (refresh, Back and a link keep them), replaced in place as Hulls' are.
    const filters = useMemo(() => bookingFiltersOf(shell.query), [shell.query]);
    const setFilters = (next: BookingFilters) => shell.setQuery?.(bookingQueryOf(next));
    const [cell, setCell] = useState<{ hull: FleetHull; day: Date } | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    // The day a phone lands on after stepping across a week's end (the last day going back, the first going on).
    const [entryDay, setEntryDay] = useState<number | undefined>(undefined);

    const weekStart = useMemo(() => weekStartOf(nowMs, offset), [nowMs, offset]);
    const froms = calendarFroms(weekStart);
    const a = useFleetRead(fleetQuery('fleet_calendar', { from: froms[0], days: 7 }), landCalendar);
    const b = useFleetRead(froms[1] ? fleetQuery('fleet_calendar', { from: froms[1], days: 7 }) : null, landCalendar);
    // The berths name the Berth facet's choices; unread, the facet is not drawn.
    const berthsRead = useFleetRead('fleet_berths', landBerths);
    const berthLabels = berthsRead.state.status === 'ok' ? berthNames(berthsRead.state.data) : null;
    const reload = () => { a.reload(); b.reload(); };

    const loading = a.state.status === 'loading' || (froms.length > 1 && b.state.status === 'loading');
    const views = [a.state, ...(froms.length > 1 ? [b.state] : [])].map((s) => (s.status === 'ok' ? s.data : null));
    const ok = views.every((v) => v && v.hulls.status === 'ok' && v.bookings.status === 'ok');
    const firstHulls = ok && views[0] && views[0].hulls.status === 'ok' ? views[0].hulls.rows : null;
    const hulls: FleetHull[] = firstHulls ?? NO_HULLS;
    const bookings = useMemo(
        () => (ok ? mergeBookings(...views.map((v) => (v && v.bookings.status === 'ok' ? v.bookings.rows : []))) : []),
        // The views change identity with each landed read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [ok, a.state, b.state],
    );
    const blocks = useMemo(() => weekBlocks(hulls, bookings, weekStart, nowMs, (iso) => time.short(iso).split(', ').pop() ?? ''), [hulls, bookings, weekStart, nowMs, time]);
    const byId = useMemo(() => new Map(hulls.map((h) => [h.id, h] as const)), [hulls]);
    const states = useMemo(() => weekStates(blocks), [blocks]);
    const ordered = rowOrder(hulls, blocks).filter((h) => bookingPasses(h, filters, states));
    const counts = useMemo(() => bookingCounts(hulls, filters, states, berthLabels), [hulls, filters, states, berthLabels]);
    const patch = (p: Partial<BookingFilters>) => withViewTransition(() => setFilters({ ...filters, ...p }));
    const waiting = waitingRequests(bookings, nowMs);
    const openBooking = open ? bookings.find((x) => x.id === open) ?? null : null;

    const manage = shell.has('fleet:manage');
    const go = (n: number, day?: number) => withViewTransition(() => { setOffset(Math.max(-WEEK_LIMIT, Math.min(WEEK_LIMIT, n))); setEntryDay(day); setOpen(null); });

    const end = (bk: FleetBookingView) => act(`end-${bk.id}`, 'fleet:cancel_booking', { bookingId: bk.id },
        bk.state === 'requested' ? 'Request withdrawn.' : bk.holderKind === 'owner_reserved' ? 'Reservation cancelled.' : 'Booking cancelled.').then((r) => { if (r) reload(); return r !== null; });
    const answer = (bk: FleetBookingView, approve: boolean) => act(`answer-${bk.id}`, 'fleet:answer_booking', { bookingId: bk.id, approve },
        approve ? 'Approved.' : 'Declined.').then((r) => { if (r) reload(); return r !== null; });

    const rows: WeekGridRow[] = ordered.map((h) => ({ key: String(h.id), label: hullTitle(h), name: hullTitle(h), sub: rowSub(h), tag: rowTag(h) ?? undefined }));
    const gridBlocks: WeekGridBlock[] = blocks.map((m: BlockModel) => ({
        key: m.key, row: m.row, startsAt: m.startsAt, endsAt: m.endsAt, label: m.label, words: m.words, state: m.state, live: m.live,
        onOpen: m.booking ? () => setOpen(m.booking?.id ?? null) : undefined,
    }));
    // The hulls page 25 at a time (the reader's own size), so a large fleet is never one long scroll; a page keeps its
    // blocks, and the search or a new week goes back to page 1.
    const [size, setSize] = usePageSize('fleet.bookings');
    const paged = usePagedRows(rows, size, `${JSON.stringify(filters)}|${weekStart.getTime()}`);
    const pageKeys = new Set(paged.rows.map((r) => r.key));
    const pageBlocks = gridBlocks.filter((b) => pageKeys.has(b.row));

    const weekWords = `Week of ${WEEK_OF.format(weekStart)}`;
    // The week is said once, on the stepper over the grid; the head counts the hulls and the asks.
    const summary = ok && hulls.length > 0
        ? [`${hulls.length} shared ${hulls.length === 1 ? 'hull' : 'hulls'}`, waiting.length > 0 ? `${waiting.length} waiting` : null].filter(Boolean).join(' · ')
        : null;
    const gridDrawn = ok && hulls.length > 0 && rows.length > 0;
    const weekHead = (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="bookings-stepper">
            <div className={cx('flex items-center gap-1.5', gridDrawn && 'max-sm:hidden')}>
                {offset > -WEEK_LIMIT ? <NavButton label="Previous week" icon="fa-chevron-left" onClick={() => go(offset - 1)} /> : <span className="size-9 max-md:size-11" aria-hidden="true" />}
                <h2 className="min-w-[9.5rem] text-center text-[17px] font-bold tracking-[-0.01em] text-ink" aria-live="polite" data-testid="bookings-week">{weekWords}</h2>
                {offset < WEEK_LIMIT ? <NavButton label="Next week" icon="fa-chevron-right" onClick={() => go(offset + 1)} /> : <span className="size-9 max-md:size-11" aria-hidden="true" />}
            </div>
            {offset !== 0 && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => go(0)}>Back to this week</ActionButton>}
        </div>
    );

    return (
        <div className="px-4 py-5 md:px-6 md:py-6" data-testid="fleet-page-bookings">
            <OfficerFrame icon="fa-calendar-days" title="Bookings" summary={summary && <span data-testid="bookings-meta">{summary}</span>} testId="bookings-frame" bodyClassName="flex flex-col gap-4">
            {(loading || !ok) && weekHead}
            {loading ? <BlockSkeleton rows={7} label="Loading the week" className="rounded-xl border border-line bg-panel p-5" />
                : !ok ? <OfficerUnavailable what="the bookings" onRetry={reload} testId="bookings-unavailable" />
                    : hulls.length === 0 ? (
                        <OfficerEmpty icon="fa-rocket" line="No hull is shared with the org yet." testId="bookings-empty"
                            action={shell.has('fleet:manage_own') ? { label: 'Register a hull', onClick: () => shell.open('register') }
                                : shell.has('fleet:view') ? { label: 'See all hulls', onClick: () => shell.open('hulls') } : null} />
                    ) : (
                        <>
                            {waiting.length > 0 && (
                                <Waiting rows={waiting} byId={byId} time={time} nowMs={nowMs} busy={busy} meId={shell.meId} has={shell.has}
                                    onOpen={(id) => setOpen(id)} onEnd={(bk) => { void end(bk); }} onAnswer={(bk, yes) => { void answer(bk, yes); }} />
                            )}
                            <BookingsBar filters={filters} counts={counts} shown={rows.length} total={hulls.length} onPatch={patch} onClear={() => withViewTransition(() => setFilters(NO_BOOKING_FILTERS))} />
                            {weekHead}
                            <div key={weekStart.getTime()} className="sf-enter" style={{ viewTransitionName: 'fleet-bookings' } as React.CSSProperties}>
                                {rows.length === 0 ? (
                                    filters.state === 'week' && !filters.q.trim() && !filters.cap && !filters.berth ? (
                                        <p className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-panel px-5 py-5 text-[13.5px] text-mute" data-testid="bookings-quiet">
                                            Nothing is booked, requested or lent this week.
                                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => patch({ state: 'all' })}>Show every hull</ActionButton>
                                        </p>
                                    ) : (
                                        <p className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-panel px-5 py-5 text-[13.5px] text-mute" data-testid="bookings-no-match">
                                            No hull matches.
                                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => withViewTransition(() => setFilters(NO_BOOKING_FILTERS))}>Clear the filters</ActionButton>
                                        </p>
                                    )
                                ) : (
                                <WeekGrid
                                    weekStart={weekStart}
                                    caption={`Hull bookings, ${weekWords.toLowerCase()}`}
                                    rows={paged.rows}
                                    blocks={pageBlocks}
                                    todayIndex={todayIndexOf(weekStart, nowMs)}
                                    initialDay={entryDay}
                                    stepOut={{ back: offset > -WEEK_LIMIT, ahead: offset < WEEK_LIMIT, go: (dir) => go(offset + dir, dir === -1 ? 6 : 0) }}
                                    onCell={manage ? (rowKey, day) => { const h = byId.get(Number(rowKey)); if (h) setCell({ hull: h, day }); } : undefined}
                                />
                                )}
                                {paged.total > size && (
                                    <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="hulls" nounOne="hull" onPage={(n) => withViewTransition(() => paged.setPage(n))}
                                        size={size} onSize={setSize} label="Hull pages" className="mt-3" />
                                )}
                            </div>
                            <Legend />
                        </>
                    )}
            </OfficerFrame>

            {cell && (
                <CellDialog hull={cell.hull} day={cell.day} busy={busy !== null} onClose={() => setCell(null)}
                    onRequest={(operationId) => act<FleetBooking>(`cell-${cell.hull.id}`, 'fleet:request_booking', { userShipId: cell.hull.id, operationId },
                        (res) => (res?.state === 'held' ? `${hullTitle(cell.hull)} is booked.` : `Requested ${hullTitle(cell.hull)}. Its owner has been asked.`))
                        .then((r) => { if (r) reload(); return r !== null; })}
                    onAskPledge={() => act(`ask-${cell.hull.id}`, 'fleet:ask_claim', { userShipId: cell.hull.id }, 'Asked.').then((r) => r !== null)} />
            )}
            {openBooking && (
                <BookingDialog booking={openBooking} hull={openBooking.userShipId !== null ? byId.get(openBooking.userShipId) ?? null : null}
                    can={{ end: mayEnd(openBooking, shell.meId, shell.has), answer: shell.has('fleet:manage_own') }}
                    busy={busy} onClose={() => setOpen(null)} onOpenOp={openOp}
                    onEnd={() => end(openBooking)} onAnswer={(yes) => answer(openBooking, yes)} />
            )}
        </div>
    );
}

/** The bar over the week: find, Capability, Berth and the state row, with the live count. */
function BookingsBar({ filters, counts, shown, total, onPatch, onClear }: {
    filters: BookingFilters;
    counts: ReturnType<typeof bookingCounts>;
    shown: number;
    total: number;
    onPatch: (p: Partial<BookingFilters>) => void;
    onClear: () => void;
}) {
    const facets: BarFacet[] = [
        { key: 'cap', name: 'Capability', value: filters.cap, options: counts.cap, anyCount: counts.capAny, onChange: (v) => onPatch({ cap: (v ?? null) as BookingFilters['cap'] }) },
        ...(counts.berth ? [{ key: 'berth', name: 'Berth', icon: 'fa-location-dot', value: filters.berth, options: counts.berth, anyCount: counts.berthAny, onChange: (v: string | number | null) => onPatch({ berth: v === null ? null : String(v) }) }] : []),
    ];
    return (
        <FilterBar
            label="Filter the week"
            search={{ value: filters.q, onChange: (v) => onPatch({ q: v.slice(0, 80) }), placeholder: 'Find a hull, owner or maker' }}
            facets={facets}
            quick={{
                label: 'What the hull has this week', options: counts.state, value: filters.state, defaultValue: DEFAULT_BOOKING_STATE,
                onChange: (k) => onPatch({ state: k as BookingStateKey }),
                tone: (k) => (k === 'requested' ? 'warn' : k === 'out' ? 'info' : k === 'reserved' ? 'neutral' : 'accent'),
            }}
            count={{ shown, total, noun: 'hulls', nounOne: 'hull', order: 'soonest first' }}
            onClearAll={onClear}
        />
    );
}

function NavButton({ label, icon, onClick }: { label: string; icon: string; onClick: () => void }) {
    return (
        <button type="button" aria-label={label} onClick={onClick}
            className="inline-flex size-9 max-md:size-11 items-center justify-center rounded-lg border border-line text-mute transition-[color,border-color,transform] duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
            <i className={cx('fa-solid text-[11px]', icon)} aria-hidden="true" />
        </button>
    );
}

/** The requests that wait on an owner: the hull, the operation, when, and when it lapses. */
/** The requests that wait on an owner. Under md the first ask shows and the rest fold behind "N more waiting". */
function Waiting({ rows, byId, time, nowMs, busy, meId, has, onOpen, onEnd, onAnswer }: {
    rows: FleetBookingView[];
    byId: Map<number, FleetHull>;
    time: ReturnType<typeof useFleetTime>;
    nowMs: number;
    busy: string | null;
    meId: number | null;
    has: (perm: string) => boolean;
    onOpen: (id: string) => void;
    onEnd: (b: FleetBookingView) => void;
    onAnswer: (b: FleetBookingView, approve: boolean) => void;
}) {
    const [more, setMore] = useState(false);
    const folded = rows.length - 1;
    return (
        <section aria-labelledby="waiting-head" className="sf-enter rounded-xl border border-accent-line bg-linear-to-br from-accent-soft to-panel p-4 md:p-5" data-testid="bookings-waiting">
            <MonoLabel as="h2" id="waiting-head" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">
                {`Waiting on an answer · ${rows.length}`}
            </MonoLabel>
            <ul className="mt-2 flex flex-col divide-y divide-line-2">
                {rows.map((b, i) => {
                    const hull = b.userShipId !== null ? byId.get(b.userShipId) : undefined;
                    const soon = b.requestedUntil ? Date.parse(b.requestedUntil) - nowMs < 24 * 3_600_000 : false;
                    const mine = b.mineToAnswer && has('fleet:manage_own');
                    return (
                        <li key={b.id} className={cx('sf-enter flex flex-wrap items-center gap-x-4 gap-y-2 py-3 last:pb-0', i > 0 && !more && 'max-md:hidden')} data-waiting={b.id}>
                            <i aria-hidden="true" className={cx('fa-solid w-5 text-center text-[14px]', mine ? 'fa-hand text-warn' : 'fa-hourglass-half text-accent')} />
                            <button type="button" onClick={() => onOpen(b.id)} className="min-w-0 flex-1 basis-48 text-left rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                                <span className="block text-[14px] text-ink"><span className="font-bold">{hull ? hullTitle(hull) : 'A hull'}</span><span className="text-ink-2"> · {opLabel(b)}</span></span>
                                <span className="mt-0.5 block text-[12.5px] text-mute">
                                    {time.span(b.startsAt, b.endsAt)}
                                    {b.requestedUntil && <> · <span className={soon ? 'text-warn' : undefined}>{mine ? 'answer by' : 'lapses'} {time.short(b.requestedUntil)}</span></>}
                                </span>
                            </button>
                            <span className="ml-auto flex shrink-0 items-center gap-2">
                                {mine ? (
                                    <>
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `answer-${b.id}`} onClick={() => onAnswer(b, false)}>Decline</ActionButton>
                                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === `answer-${b.id}`} onClick={() => onAnswer(b, true)}>Approve</ActionButton>
                                    </>
                                ) : (
                                    <>
                                        <StatusChip word="Requested" size="sm" />
                                        {mayEnd(b, meId, has) && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `end-${b.id}`} onClick={() => onEnd(b)}>Withdraw</ActionButton>}
                                    </>
                                )}
                            </span>
                        </li>
                    );
                })}
            </ul>
            {folded > 0 && (
                <button type="button" onClick={() => withViewTransition(() => setMore((m) => !m))} aria-expanded={more} data-testid="bookings-waiting-more"
                    className="md:hidden mt-1 inline-flex min-h-11 items-center gap-2 rounded-sm text-[13px] font-medium text-accent outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                    <i className={cx('fa-solid fa-chevron-down text-[10px] transition-transform duration-150', more && 'rotate-180')} aria-hidden="true" />
                    {more ? 'Show the first only' : `${folded} more waiting`}
                </button>
            )}
        </section>
    );
}

/** What the blocks are, each as the grid draws it, with its word. */
function Legend() {
    const items: Array<{ key: string; label: string; swatch: string }> = [
        { key: 'held', label: 'Booked', swatch: 'h-3 rounded-[4px] bg-accent border-transparent' },
        { key: 'requested', label: 'Requested', swatch: 'h-3 rounded-[4px] bg-accent-soft border-dashed border-accent' },
        { key: 'reserved', label: 'Owner reserved', swatch: 'h-3 rounded-[4px] border-dashed border-line-strong' },
        { key: 'loan', label: 'On loan', swatch: 'h-3 rounded-[4px] sf-hatch bg-panel-2 border-line-strong' },
    ];
    return (
        <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1" aria-label="Key">
            {items.map((i) => (
                <li key={i.key} className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-faint">
                    <span aria-hidden="true" className={cx('w-6 border', i.swatch)} />
                    {i.label}
                </li>
            ))}
        </ul>
    );
}
