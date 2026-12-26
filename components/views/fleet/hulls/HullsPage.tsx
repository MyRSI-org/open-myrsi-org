import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FleetBooking, FleetCalendarView, FleetConditionMark, FleetHull, FleetReadinessRow } from '../../../../types';
import type { FleetGroupBy, FleetListQuery } from '../../../../lib/addressable';
import { FLEET_WINDOW_HOURS } from '../../../../lib/addressable';
import { ActionButton, AgeStain, EmptyNote, Field, FilterBar, MemberChip, Pager, Popover, Select, StatusChip, TextInput, WithheldRow, usePagedRows, usePageSize, type BarFacet } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { KIT_FOCUS } from '../../../shared/ui/surface/filterKit';
import { withViewTransition } from '../../../../lib/motion';
import { nameMark } from '../../../../lib/capture/marks';
import { guestLabelText } from '../../../../lib/guestLabel';
import { isRemembered } from '../../../../hooks/useReadMemory';
import { fleetQuery, useFleetRead } from '../useFleetRead';
import { berthNames, landBerths, landCalendar, landGroups, landMaintenance, landReadiness, landRegister } from '../fleetReads';
import { useFleetTime } from '../fleetTime';
import { useFleetAct } from '../useFleetAct';
import { conditionWord, hullTitle, isoDay } from '../fleetModel';
import { useUpcomingOperations, type UpcomingOperation } from '../useUpcomingOperations';
import { BlockSkeleton, SkeletonBar, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import ClearMeter from '../fleetList/ClearMeter';
import { rowSub, rowTitle, type PlaceTone, type RowState } from '../fleetList/listModel';
import GroupsReading from '../groups/GroupsReading';
import AskHullDialog from '../readiness/AskHullDialog';
import { ageText, daysSince, needsWorkRows } from '../maintenance/maintenanceModel';
import {
    askedForOp, crewLine, crewNotes, crewWindowWords, missingParts, readinessHeadline, requestedInWindow, rowAsk, windowParams, windowReadable, windowWords, type MissingPart, type ReadinessWindowChoice,
} from '../readiness/readinessModel';
import {
    asksBookings, clearFilters, commandMembership, commandRefs, facetCounts, filtering, flatten, groupItems, itemsInWindow, itemsNow, pageSegments, passes, quickOptions, repairOnly,
    sortByMark, sortItems, type HullItem, type PageSegment,
} from './hullsModel';

/**
 * Every hull the viewer may see, in ONE paged list (the v16 All hulls, Readiness and Maintenance pages folded
 * together; hullsModel.ts holds the rules).
 *
 *   The bar      the kit FilterBar: search, then Ready for (fleet staff: now, the next three hours, an operation coming
 *                up, a picked time), Capability, Berth, Maker and Size as round facets, the state quick row with its
 *                counts, the live count, and Group by in the square view slot. Under md the facets fold into the
 *                Filters sheet. Every filter rides the address (`state=`, `op=`, `p=` …), replaced in place. The list
 *                grouped (Capability by default; Berth, Owner, Command group, Nothing), worst first for fleet staff,
 *                the clear ones first once a window is picked, A to Z for everyone else. With a handful of groups each
 *                page carries a few rows of every group; a group that runs on heads its next page "continued" and says
 *                how many more follow. A window leads with how many are clear and names what each hull is missing;
 *                with an operation chosen, fleet staff can request, book or ask for each hull there and then (the
 *                first clear one on the page is its one primary). Asked for only repair states (the old Maintenance),
 *                fleet staff read the oldest mark first, how long each has waited, and Mark flyable. Command grouped
 *                by command group, the same bar and pages, or filtered to one (the Command group facet, `group=`); the
 *                chain of command itself opens from the line above the list: for fleet staff on Setup's Command groups
 *                tab, where it is edited, for everyone else in place, to read. The pager the kit Pager, 25 a page by
 *                default ("Page 1 of 3 · 61 hulls · worst first"). Private never a row. Under Capability or Command
 *                group a withheld line counts them in their group (while no filter is on); never per berth or owner.
 *                The foot carries the total.
 *
 * Every figure is a server read (`fleet_register`; `fleet_readiness` for a window; `fleet_groups` for command groups;
 * `fleet_maintenance` for the repair view): a block that could not be read says so, never a zero. Each control is on
 * its own permission and absent without it. The header's meta states the register's totals.
 */
const NO_QUERY: FleetListQuery = Object.freeze({});

const GROUP_BY: ReadonlyArray<{ value: FleetGroupBy; label: string }> = [
    { value: 'none', label: 'Nothing' },
    { value: 'capability', label: 'Capability' },
    { value: 'berth', label: 'Berth' },
    { value: 'owner', label: 'Owner' },
    { value: 'command', label: 'Command group' },
];

/** The window a query asks for, among the operations the viewer can see coming up; null is now. */
function windowOf(q: FleetListQuery, ops: readonly UpcomingOperation[], nowMs: number): ReadinessWindowChoice | 'unknown-op' | null {
    if (q.op) {
        const o = ops.find((x) => x.id === q.op);
        if (!o || !o.scheduledStart || !o.scheduledEnd || !windowReadable(Date.parse(o.scheduledStart), nowMs)) return 'unknown-op';
        return { kind: 'op', id: o.id, name: o.name, startsAt: o.scheduledStart, endsAt: o.scheduledEnd };
    }
    if (q.at && q.hours) return { kind: 'time', startsAt: q.at, hours: q.hours };
    if (q.ready === 'next') return { kind: 'next' };
    return null;
}

const nextHour = () => new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A datetime-local value for an instant (the reader's own zone), and back. */
const localValue = (iso: string) => {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const grouped = (n: number) => n.toLocaleString('en-GB');

/** The repair view's facts for one row: when it was marked and by whom (null: no line names it), or that it was not read. */
type RepairFacts = { mark: FleetConditionMark | null; unread: boolean; markFlyable: boolean };

export default function HullsPage({ shell }: { shell: FleetShellApi }) {
    const q = shell.query ?? NO_QUERY;
    const setQuery = (next: FleetListQuery) => shell.setQuery?.(next);
    const manage = shell.has('fleet:manage');
    const time = useFleetTime();
    const { act, busy } = useFleetAct();
    const [nowMs] = useState(() => Date.now());
    const todayIso = isoDay(nowMs);
    // Only fleet staff are ever shown an operation here: nobody else loads them.
    const upcoming = useUpcomingOperations(manage);
    const ops = useMemo(() => upcoming.ops.filter((o) => windowReadable(Date.parse(o.scheduledStart as string), nowMs)), [upcoming.ops, nowMs]);
    const [ask, setAsk] = useState<false | null>(false);
    const [tree, setTree] = useState(false);

    // Fleet staff choose a window; everyone else reads the list for now.
    const win = manage ? windowOf(q, ops, nowMs) : null;
    const chosen = win !== null && win !== 'unknown-op' ? win : null;
    const by: FleetGroupBy = q.by ?? 'capability';
    // Going back to a page: the three lists open on their last answers, marked Refreshing; a window's readiness, its bookings
    // and the repair marks (every act's own facts) are always read first.
    const register = useFleetRead('fleet_register', landRegister, undefined, true);
    // Narrowed to one unit's members' hulls (`unit=`, the unit page's "See all in Fleet"): the list is that read's; the
    // register's figures (the header, the foot, the private counts) stay the whole register's.
    const unitScope = q.unit ?? null;
    const unitRegister = useFleetRead(unitScope !== null ? fleetQuery('fleet_register', { unit: unitScope }) : null, landRegister);
    const listRead = unitScope !== null ? unitRegister : register;
    const berths = useFleetRead('fleet_berths', landBerths, undefined, true);
    // The command groups: the Command group facet's choices and counts, and the grouping by them.
    const commandRead = useFleetRead('fleet_groups', landGroups, undefined, true);
    // Nothing of a remembered register is drawn beside a window's rows (they are read first) or in the chain of command.
    const remembered = isRemembered(register.state);
    const refreshing = (!chosen && remembered) || isRemembered(berths.state) || isRemembered(commandRead.state);
    const readinessQuery = chosen ? fleetQuery('fleet_readiness', windowParams(chosen)) : null;
    const readiness = useFleetRead(readinessQuery, landReadiness);
    const rView = readiness.state.status === 'ok' ? readiness.state.data : null;
    const rRows = rView && rView.rows.status === 'ok' ? rView.rows : null;
    const startMs = rView ? Date.parse(rView.window.startsAt) : null;
    const endMs = rView ? Date.parse(rView.window.endsAt) : null;
    const opWin = chosen?.kind === 'op' ? chosen : null;
    // Who is already asked for the operation (seven days hold any window of 24 hours or less).
    const cal = useFleetRead(manage && chosen && startMs !== null ? fleetQuery('fleet_calendar', { from: isoDay(startMs), days: 7 }) : null, landCalendar);
    const calData = cal.state.status === 'ok' ? cal.state.data : null;
    const calBookings = calData && calData.bookings.status === 'ok' ? calData.bookings.rows : null;
    const [askedOver, setAskedOver] = useState<{ base: FleetCalendarView | null; map: ReadonlyMap<number, 'requested' | 'held'> }>(() => ({ base: null, map: new Map() }));
    const asked = askedOver.base === calData ? askedOver.map : null;
    const forOp = useMemo(() => {
        const m = new Map(opWin && calBookings ? askedForOp(calBookings, opWin.id, nowMs) : []);
        if (asked) for (const [k, v] of asked) if (!m.has(k)) m.set(k, v);
        return m;
    }, [opWin, calBookings, asked, nowMs]);
    const requested = useMemo(() => (calBookings && startMs !== null && endMs !== null ? requestedInWindow(calBookings, startMs, endMs, nowMs) : new Set<number>()), [calBookings, startMs, endMs, nowMs]);
    // An operation that has started can no longer be asked for (the server refuses it): its rows offer nothing.
    const opOpen = opWin !== null && Date.parse(opWin.startsAt) > nowMs;

    // Asked for only repair states (the old Maintenance): when each was marked, oldest first, and Mark flyable.
    const repair = manage && !chosen && repairOnly(q);
    const maint = useFleetRead(repair ? 'fleet_maintenance' : null, landMaintenance);
    const maintView = maint.state.status === 'ok' ? maint.state.data : null;
    const repairFacts = useMemo(() => {
        const m = new Map<number, RepairFacts>();
        if (maintView) for (const r of needsWorkRows(maintView.needsWork)) m.set(r.hull.id, { mark: r.mark, unread: r.unread, markFlyable: r.markFlyable });
        return m;
    }, [maintView]);
    const marksUnavailable = repair && (maint.state.status === 'unavailable' || (maintView !== null && maintView.needsWork.status !== 'ok'));

    const view = register.state.status === 'ok' && !(chosen && remembered) ? register.state.data : null;
    const funnel = view && view.funnel.status === 'ok' ? view.funnel : null;
    const berthsView = berths.state.status === 'ok' ? berths.state.data : null;
    const berthRows = berthsView && berthsView.berths.status === 'ok' ? berthsView.berths.rows : null;
    const berthLabels = berths.state.status === 'loading' ? 'loading' as const : berthNames(berthsView);
    const listView = unitScope === null ? view : unitRegister.state.status === 'ok' ? unitRegister.state.data : null;
    const booked = useMemo(() => (listView && listView.funnel.status === 'ok' ? new Set(listView.funnel.bookedNowIds) : null), [listView]);
    const registerRows = listView && listView.hulls.status === 'ok' ? listView.hulls.rows : null;
    const inBerth = by === 'berth';
    const items = useMemo<HullItem[] | null>(() => {
        if (chosen) {
            if (!rRows) return null;
            if (unitScope === null) return itemsInWindow(rRows.rows, berthLabels, { inBerth });
            // A window on one unit: the window's rows of the hulls the unit's list holds (its list unread: no rows, never the org's).
            if (!registerRows) return null;
            const inUnit = new Set(registerRows.map((hl) => hl.id));
            return itemsInWindow(rRows.rows.filter((r) => inUnit.has(r.hull.id)), berthLabels, { inBerth });
        }
        return registerRows ? itemsNow(registerRows, booked, berthLabels, todayIso, { inBerth, now: !remembered }) : null;
    }, [chosen, rRows, registerRows, booked, berthLabels, todayIso, inBerth, remembered, unitScope]);

    const groupsView = commandRead.state.status === 'ok' ? commandRead.state.data : null;
    const command = useMemo(() => (groupsView && groupsView.groups.status === 'ok' ? commandRefs(groupsView.groups.rows) : null), [groupsView]);
    const groupsUnread = commandRead.state.status === 'unavailable' || (groupsView !== null && groupsView.groups.status !== 'ok');
    // Grouped by them, or filtered to one, the list waits for the read (and says so when it failed).
    const needsCommand = by === 'command' || !!q.group;
    const commandFailed = needsCommand && groupsUnread;
    const membership = useMemo(() => (command ? commandMembership(command) : null), [command]);

    const filtered = filtering(q);
    const shown = useMemo(() => {
        if (!items) return null;
        const left = items.filter((it) => passes(it, q, undefined, membership));
        if (repair) {
            const at = new Map<number, { at: string }>();
            for (const [id, f] of repairFacts) if (f.mark) at.set(id, f.mark);
            return sortByMark(left, at);
        }
        return sortItems(left, !manage ? 'az' : chosen ? 'clear' : 'worst');
    }, [items, q, manage, chosen, repair, repairFacts, membership]);
    const order = repair ? 'oldest first' : !manage ? 'A to Z' : chosen ? 'clear first' : 'worst first';
    const privateByCapability = view && view.privateByCapability.status === 'ok' ? view.privateByCapability.counts : null;
    const groups = useMemo(
        () => (shown && (by !== 'command' || command) ? groupItems(shown, by, { berths: berthRows, privateByCapability, filtered, command }) : []),
        [shown, by, berthRows, privateByCapability, filtered, command],
    );
    const [size, setSize] = usePageSize('fleet.hulls');
    const flat = useMemo(() => flatten(groups, size), [groups, size]);
    // Any change but the page itself goes back to page 1.
    const resetKey = JSON.stringify({ ...q, p: undefined });
    const paged = usePagedRows(flat, size, resetKey);
    // The page the address named, applied once the rows have landed (or dropped when they hold none); every move after
    // is written back in place. Remembered rows are shown on it too, and it is applied again when the read lands: the
    // address is never corrected by them.
    const [pendingPage, setPendingPage] = useState<number | null>(q.p ?? null);
    const [pageShown, setPageShown] = useState(false);
    const settled = items !== null && (!needsCommand || command !== null || commandFailed);
    // React's "adjust state while rendering" pattern: no effect, no flash of page 1 first. A filter, the search, the grouping or
    // the size changed before it was applied: it was a page of another list.
    const pagedAs = `${size} ${resetKey}`;
    const [pendingOf, setPendingOf] = useState(pagedAs);
    if (pendingOf !== pagedAs) {
        setPendingOf(pagedAs);
        setPendingPage(null);
    } else if (pendingPage !== null && settled && !(refreshing && pageShown)) {
        if (refreshing) setPageShown(true);
        else setPendingPage(null);
        if (flat.length > 0) paged.setPage(pendingPage);
    }
    useEffect(() => {
        if (pendingPage !== null || flat.length === 0) return;
        const want = paged.page === 1 ? undefined : paged.page;
        if (want !== q.p) shell.setQuery?.({ ...q, p: want });
    }, [paged.page, pendingPage, flat.length, q, shell]);
    const segments = useMemo(() => pageSegments(groups, paged.page, size), [groups, paged.page, size]);
    const headingRef = useRef<HTMLHeadingElement>(null);

    // The header's meta: what the register holds and how much of it is shared (md and up; the foot says it on a phone).
    const setMeta = shell.setMeta;
    const metaText = funnel && !remembered ? `${grouped(funnel.onPaper)} ${funnel.onPaper === 1 ? 'hull' : 'hulls'} · ${grouped(funnel.shared)} shared` : null;
    useEffect(() => { setMeta?.(metaText); }, [setMeta, metaText]);
    useEffect(() => () => setMeta?.(null), [setMeta]);

    const change = (patch: Partial<FleetListQuery>) => {
        const next: FleetListQuery = { ...q, ...patch, p: undefined };
        for (const k of Object.keys(next) as Array<keyof FleetListQuery>) if (next[k] === undefined || next[k] === null || next[k] === '') delete next[k];
        setQuery(next);
    };
    const setWindow = (v: string | null) => withViewTransition(() => {
        setAskedOver({ base: null, map: new Map() });
        if (v === null) change({ ready: undefined, op: undefined, at: undefined, hours: undefined });
        else if (v === 'next') change({ ready: 'next', op: undefined, at: undefined, hours: undefined });
        else if (v === 'time') change({ ready: undefined, op: undefined, at: q.at ?? nextHour(), hours: q.hours ?? 3 });
        else if (v.startsWith('op:')) change({ ready: undefined, op: v.slice(3), at: undefined, hours: undefined });
    });

    const requestFor = (row: FleetReadinessRow) => {
        if (!opWin) return;
        const name = hullTitle(row.hull);
        void act<FleetBooking>(`req-${row.hull.id}`, 'fleet:request_booking', { userShipId: row.hull.id, operationId: opWin.id },
            (res) => (res?.state === 'held' ? `${name} is booked for Op ${opWin.name}.` : `Requested ${name}. Its owner has been asked.`))
            .then((res) => {
                if (!res) return;
                setAskedOver((a) => ({ base: calData, map: new Map(a.base === calData ? a.map : []).set(row.hull.id, res.state === 'held' ? 'held' : 'requested') }));
                cal.reload();
                if (res.state === 'held') readiness.reload();
            });
    };
    const askPledge = (row: FleetReadinessRow) => { void act(`ask-${row.hull.id}`, 'fleet:ask_claim', { userShipId: row.hull.id }, `Asked. ${hullTitle(row.hull)}'s owner has been told.`); };
    const askOf = (it: HullItem) => (manage && it.readiness && (!opWin || opOpen) ? rowAsk(it.readiness, !!opWin) : null);
    // A staff write goes through the dispatcher on fleet:manage_own and the handler on fleet:manage (or the owner).
    const canMark = (h: FleetHull) => repair && h.condition !== 'flyable' && h.condition !== 'destroyed' && shell.has('fleet:manage_own') && (manage || h.mine)
        // And the read's own flag (setCondition's rule: never over a live repair, REPAIR_OPEN).
        && repairFacts.get(h.id)?.markFlyable === true;
    const markFlyable = (h: FleetHull) => {
        void act(`fly-${h.id}`, 'fleet:set_condition', { userShipId: h.id, condition: 'flyable' }, `${hullTitle(h)} is flyable.`).then((r) => { if (r !== null) { register.reload(); if (unitScope !== null) unitRegister.reload(); maint.reload(); } });
    };
    // The one primary on the page: the first clear hull, in the order the page draws it, that can be requested or booked
    // for the operation; in the repair view, the first hull that can be marked flyable.
    const pageItems = segments.flatMap((s) => s.items);
    const lead = opWin && opOpen && manage
        ? pageItems.find((it) => { const a = askOf(it); return it.clear && (a === 'request' || a === 'book') && !forOp.has(it.hull.id); })?.hull.id ?? null
        : repair ? pageItems.find((it) => canMark(it.hull))?.hull.id ?? null : null;

    if ((register.state.status === 'loading' && !chosen) || (unitScope !== null && unitRegister.state.status === 'loading')) return <div className="px-4 py-6 md:px-6"><BlockSkeleton rows={8} label="Loading the hulls" /></div>;

    const showTree = by === 'command' && tree;
    const backToList = (
        <button type="button" onClick={() => withViewTransition(() => setTree(false))} data-testid="hulls-command-list"
            className={cx('inline-flex items-center gap-2 self-start rounded-sm text-[13px] font-medium text-accent hover:underline max-md:min-h-11', KIT_FOCUS)}>
            <i className="fa-solid fa-arrow-left text-[11px]" aria-hidden="true" />
            Back to the list
        </button>
    );
    if (showTree) {
        return (
            <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-4" data-testid="fleet-page-hulls">
                {backToList}
                <div style={{ viewTransitionName: 'fleet-hulls' } as React.CSSProperties}>
                    {remembered
                        ? <BlockSkeleton rows={8} label="Loading the chain of command" className="rounded-xl border border-line bg-panel p-5" />
                        : <GroupsReading shell={shell} hulls={registerRows ? registerRows.filter((hl) => !hl.archived && (hl.orgOwned || hl.claimLevel !== 'private')) : null} booked={booked} onRetryHulls={listRead.reload} />}
                </div>
            </div>
        );
    }

    // ── the bar ──
    const counts = items ? facetCounts(items, q, berthRows, command, membership) : null;
    const facets: BarFacet[] = [];
    if (manage) {
        facets.push({
            key: 'ready', name: 'Ready for', icon: 'fa-clock', anyLabel: 'Now',
            value: q.op ? `op:${q.op}` : q.at ? 'time' : q.ready === 'next' ? 'next' : null,
            options: [
                { value: 'next', label: 'Next 3 hours' },
                ...ops.map((o) => ({ value: `op:${o.id}`, label: `Op ${o.name} · ${time.short(o.scheduledStart as string)}` })),
                ...(q.op && !ops.some((o) => o.id === q.op) ? [{ value: `op:${q.op}`, label: 'An operation' }] : []),
                { value: 'time', label: 'A picked time' },
            ],
            onChange: (v) => setWindow(v === null ? null : String(v)),
        });
    }
    if (counts) {
        facets.push(
            { key: 'cap', name: 'Capability', value: q.cap ?? null, options: counts.cap, anyCount: counts.capAny, onChange: (v) => change({ cap: (v ?? undefined) as FleetListQuery['cap'] }) },
            { key: 'berth', name: 'Berth', icon: 'fa-location-dot', value: q.berth ?? null, options: counts.berth, anyCount: counts.berthAny, onChange: (v) => change({ berth: v === null ? undefined : String(v) }) },
            { key: 'maker', name: 'Maker', value: q.maker ?? null, options: counts.maker, anyCount: counts.makerAny, onChange: (v) => change({ maker: v === null ? undefined : String(v) }) },
            { key: 'size', name: 'Size', value: q.size ?? null, options: counts.size, anyCount: counts.sizeAny, onChange: (v) => change({ size: (v ?? undefined) as FleetListQuery['size'] }) },
        );
        // The command group a hull is placed in (filter to one, or to none), named short so the bar keeps one line at
        // 1440. Absent while the groups are unread and none is set.
        if (counts.group) {
            facets.push({ key: 'group', name: 'Command', value: q.group ?? null, options: counts.group, anyCount: counts.groupAny, onChange: (v) => change({ group: v === null ? undefined : String(v) }) });
        }
    }
    // The unit the list is narrowed to, named by its read (one choice: the chip shows it, its clear and Clear all drop it).
    if (unitScope !== null) {
        facets.push({
            key: 'unit', name: 'Unit', icon: 'fa-sitemap', value: unitScope, anyCount: null,
            options: [{ value: unitScope, label: listView?.unit?.name || 'A unit' }],
            onChange: (v) => change({ unit: v === null ? undefined : Number(v) }),
        });
    }
    // A group the address set while the groups (or the hulls) are unread: the facet stays, named as well as it can be,
    // so its chip and Clear all can still drop it beside "Couldn't read the command groups".
    if (q.group && !(counts && counts.group)) {
        facets.push({
            key: 'group', name: 'Command', value: q.group, anyCount: null,
            options: [{ value: q.group, label: q.group === 'none' ? 'Not in a group' : 'A command group' }],
            onChange: (v) => change({ group: v === null ? undefined : String(v) }),
        });
    }
    const quick = items ? quickOptions(items, q, membership) : null;
    const groupBy = <GroupByMenu value={by} onChange={(v) => withViewTransition(() => { setTree(false); change({ by: v === 'capability' ? undefined : v }); })} />;

    const bar = (
        <FilterBar
            label="Filter hulls"
            search={{ value: q.q ?? '', onChange: (v) => change({ q: v.slice(0, 80) }), placeholder: 'Search hulls, owners, makers' }}
            facets={facets}
            quick={quick ? {
                label: 'Hull state', options: quick, value: q.state ?? 'any', defaultValue: 'any',
                onChange: (k) => withViewTransition(() => change({ state: k === 'any' ? undefined : k })),
                tone: (k) => (k === 'clear' ? 'ok' : k === 'any' ? 'accent' : k === 'booked' || k === 'lent' || k === 'in_storage' ? 'info' : k === 'destroyed' || k === 'cover_lapsed' ? 'risk' : 'warn'),
            } : undefined}
            count={shown && items ? { shown: shown.length, total: items.length, noun: 'hulls', nounOne: 'hull' } : undefined}
            view={groupBy}
            onClearAll={() => setQuery(clearFilters(q))}
            refreshing={refreshing}
        />
    );

    // ── the body ──
    const privateTotal = chosen ? (rRows ? rRows.privateCount : null) : funnel?.keptPrivate ?? null;
    let body: React.ReactNode;
    if (chosen && readiness.state.status === 'loading') {
        body = <BlockSkeleton rows={8} label="Working out readiness" className="rounded-xl border border-line bg-panel p-5" />;
    } else if (chosen && !rRows) {
        body = <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="hulls-window-unavailable"><Unavailable what="readiness for that window" onRetry={readiness.reload} /></div>;
    } else if (!items || !shown || (!chosen && (!listView || listView.hulls.status !== 'ok'))) {
        body = <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="hulls-unavailable"><Unavailable what="the hulls" onRetry={listRead.reload} /></div>;
    } else if (refreshing && shown.length === 0) {
        // Nothing to draw in a remembered answer is no answer: the read is on its way.
        body = <BlockSkeleton rows={8} label="Loading the hulls" className="rounded-xl border border-line bg-panel p-5" />;
    } else if (items.length === 0 && privateTotal === null && unitScope === null) {
        // Nothing listed and the private count unread: "none registered" would be a guess. Under a unit the private count
        // is the org's, never the unit's: an empty unit list is the filter's ("No hull matches"), below.
        body = <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="hulls-figures-unavailable"><Unavailable what="the fleet's figures" onRetry={register.reload} /></div>;
    } else if (items.length === 0 && privateTotal === 0 && unitScope === null) {
        // Signature touch 06: the kit empty with its drawing; Register a hull only for who may register one.
        body = (
            <EmptyNote
                drawing="hangar"
                words="No hulls registered yet."
                data-testid="hulls-empty"
                className="sf-enter rounded-xl border border-line bg-panel"
                action={shell.has('fleet:manage_own') ? <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => shell.open('register')}>Register a hull</ActionButton> : undefined}
            />
        );
    } else if (!chosen && booked === null && asksBookings(q)) {
        // Clear and Booked hang on who is booked right now, which could not be read: never "No hull matches".
        body = <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="hulls-booked-unavailable"><Unavailable what="who is booked right now" onRetry={register.reload} /></div>;
    } else if (commandFailed) {
        body = <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="hulls-command-unavailable"><Unavailable what="the command groups" onRetry={commandRead.reload} /></div>;
    } else if (needsCommand && !command) {
        body = <BlockSkeleton rows={8} label="Loading the command groups" className="rounded-xl border border-line bg-panel p-5" />;
    } else if (shown.length === 0 && filtered) {
        body = (
            <p className="sf-enter flex flex-wrap items-center gap-x-3 rounded-xl border border-line bg-panel px-5 py-5 text-[13.5px] text-mute" data-testid="hulls-no-match">
                No hull matches.
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setQuery(clearFilters(q))}>Clear the filters</ActionButton>
            </p>
        );
    } else {
        const mctx = { todayIso: isoDay(startMs ?? nowMs), short: time.short, time: (iso: string) => time.short(iso).split(', ').pop() ?? '', day: time.day, crewRows: !!rRows?.rows.some((x) => x.crew?.state === 'assessed') };
        body = (
            <div className="flex min-w-0 flex-col">
            <section aria-labelledby="hulls-list-head" aria-busy={refreshing || undefined} className="@container rounded-xl border border-line bg-panel overflow-hidden" data-testid="hulls-list" data-by={by}>
                <h2 id="hulls-list-head" ref={headingRef} tabIndex={-1} className="sr-only">{`Hulls, page ${paged.page} of ${paged.pages}`}</h2>
                {segments.map((seg, si) => (
                    <Segment key={seg.group.key} seg={seg} first={si === 0} head={by !== 'none'} by={by} now={chosen === null && !remembered} mctx={mctx}
                        renderExtra={repair ? (it) => <RepairLine item={it} facts={repairFacts.get(it.hull.id) ?? null} loading={maint.state.status === 'loading'} nowMs={nowMs} time={time} /> : undefined}
                        renderState={(it) => (
                            <StateCell item={it} forOp={forOp} requested={requested} ask={askOf(it)} lead={lead === it.hull.id} busy={busy}
                                onRequest={requestFor} onAsk={askPledge} mark={canMark(it.hull) ? () => markFlyable(it.hull) : null} />
                        )}
                        onOpen={(id) => shell.open(null, id)} />
                ))}
            </section>
            {paged.total > 0 && (
                <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="hulls" nounOne="hull" order={order} onPage={(n) => withViewTransition(() => { setPendingPage(null); paged.setPage(n); })}
                    size={size} onSize={setSize} focusRef={headingRef} label="Hull pages" refreshing={refreshing} />
            )}
            </div>
        );
    }

    // ── the foot: what the list leaves out, said once, and never off a remembered register (it is outside the list's mark) ──
    const waiting = remembered && !chosen;
    const told = waiting ? null : funnel;
    const privateTold = waiting ? null : privateTotal;
    const foot = [
        told ? `Hulls on record: ${grouped(told.onPaper)}` : null,
        privateTold !== null && privateTold > 0 ? `${grouped(privateTold)} kept private, never listed` : null,
        told && told.exclusions.archived + told.exclusions.departedOrClient > 0
            ? `${[told.exclusions.archived > 0 ? `${told.exclusions.archived} retired` : null, told.exclusions.departedOrClient > 0 ? `${told.exclusions.departedOrClient} departed` : null].filter(Boolean).join(' and ')} not counted`
            : null,
    ].filter((x): x is string => !!x);
    const warnings = [
        view && view.funnel.status !== 'ok' ? { key: 'funnel', text: "Couldn't read the fleet's figures.", testId: 'fleet-funnel-unavailable' } : null,
        view && view.privateByCapability.status !== 'ok' ? { key: 'cap', text: "Couldn't count the private hulls by capability.", testId: undefined } : null,
        listView && listView.hulls.status === 'ok' && listView.hulls.hullsMeta.saturated ? { key: 'cap-list', text: `The list shows its first ${grouped(listView.hulls.hullsMeta.returned)} hulls.`, testId: undefined } : null,
    ].filter((x): x is { key: string; text: string; testId: string | undefined } => !!x);

    return (
        <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-4" data-testid="fleet-page-hulls">
            {bar}
            {q.at && q.hours && manage && (
                <div className="grid max-w-md grid-cols-[minmax(0,1fr)_7rem] gap-3" data-testid="hulls-pick-time">
                    <Field label="From">
                        <TextInput type="datetime-local" value={localValue(q.at)} min={localValue(new Date(nowMs - 86_400_000 + 60_000).toISOString())} max={localValue(new Date(nowMs + 60 * 86_400_000).toISOString())}
                            onChange={(e) => { const ms = Date.parse(e.target.value); if (Number.isFinite(ms) && windowReadable(ms, Date.now())) change({ at: new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') }); }} />
                    </Field>
                    <Field label="For">
                        <Select value={String(q.hours)} onChange={(e) => change({ hours: Number(e.target.value) })}>
                            {FLEET_WINDOW_HOURS.map((hr) => <option key={hr} value={String(hr)}>{hr === 1 ? '1 hour' : `${hr} hours`}</option>)}
                        </Select>
                    </Field>
                </div>
            )}
            {win === 'unknown-op' && upcoming.state === 'unavailable' && <Unavailable what="the operations" onRetry={upcoming.retry} />}
            {/* Withheld is not a failure: the viewer is sent no operations, so the address's operation is not read. */}
            {win === 'unknown-op' && upcoming.state === 'withheld' && (
                <p className="text-[12.5px] text-mute" data-testid="hulls-op-withheld">{"You can't see the operations, so the list is read for now."}</p>
            )}
            {win === 'unknown-op' && upcoming.state === 'ok' && (
                <p className="text-[12.5px] text-mute" data-testid="hulls-op-unknown">That operation is not coming up, so the list is read for now.</p>
            )}
            {chosen && rView && rRows && (
                <div className="sf-enter flex flex-col gap-1" data-testid="hulls-window">
                    <p className="text-[17px] md:text-[19px] font-bold leading-[1.3] tracking-[-0.01em] text-ink" data-testid="hulls-window-headline">
                        {readinessHeadline(rRows.clear, rRows.assessed, windowWords(chosen, time.short))}
                    </p>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-mute">
                        <i className="fa-solid fa-clock text-[11px] text-accent" aria-hidden="true" />
                        <span>{`Worked out for ${windowWords(chosen, time.short)}, ${time.span(rView.window.startsAt, rView.window.endsAt)}.`}</span>
                        <button type="button" onClick={readiness.reload} className={cx('font-medium text-accent hover:underline rounded-sm max-md:min-h-11', KIT_FOCUS)}>Work it out again</button>
                    </p>
                    {crewLine(rRows.rows, crewWindowWords(chosen, time.short)) && (
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-mute" data-testid="hulls-crew-line">
                            <i className="fa-solid fa-user-group text-[11px] text-accent" aria-hidden="true" />
                            <span>{crewLine(rRows.rows, crewWindowWords(chosen, time.short))}</span>
                        </p>
                    )}
                </div>
            )}
            {by === 'command' && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-mute" data-testid="hulls-command-line">
                    <i className="fa-solid fa-sitemap text-[11px] text-accent" aria-hidden="true" />
                    <button type="button" onClick={() => (manage ? shell.open('setup', null, { tab: 'groups' }) : withViewTransition(() => setTree(true)))} data-testid="hulls-command-tree"
                        className={cx('font-medium text-accent hover:underline rounded-sm max-md:min-h-11', KIT_FOCUS)}>
                        {manage ? 'Arrange the chain of command' : 'See the chain of command'}
                    </button>
                </p>
            )}
            {marksUnavailable && <div data-testid="hulls-marks-unavailable"><Unavailable what="when each was marked" onRetry={maint.reload} /></div>}
            <div style={{ viewTransitionName: 'fleet-hulls' } as React.CSSProperties}>{body}</div>
            {(foot.length > 0 || warnings.length > 0) && (
                <div aria-busy={waiting || undefined} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[12px] text-faint" data-testid="hulls-foot">
                    <i className="fa-solid fa-lock text-[10px]" aria-hidden="true" />
                    {foot.map((f, i) => <span key={f} className={cx(i < foot.length - 1 && "after:ml-3 after:text-trace after:content-['·']")}>{f}</span>)}
                    {warnings.map((w) => <span key={w.key} className="text-warn" data-testid={w.testId}>{w.text}</span>)}
                    {manage && privateTold !== null && privateTold > 0 && (
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setAsk(null)} data-action="ask-capability">Ask owners to share one</ActionButton>
                    )}
                </div>
            )}
            {ask !== false && (
                <AskHullDialog initial={q.cap ?? null} busy={busy === 'ask-cap'} onClose={() => setAsk(false)}
                    onSend={(capability) => act('ask-cap', 'fleet:ask_claim', { capability }, (res: { sent?: number } | null) => `Asked ${res?.sent ?? 0} ${res?.sent === 1 ? 'owner' : 'owners'}.`).then((r) => r !== null)} />
            )}
        </div>
    );
}

/** Group by, the list's one view control: a square menu, never a pill, that says what it does at every width. */
function GroupByMenu({ value, onChange }: { value: FleetGroupBy; onChange: (v: FleetGroupBy) => void }) {
    const [open, setOpen] = useState(false);
    const word = GROUP_BY.find((g) => g.value === value)?.label ?? 'Capability';
    return (
        <Popover role="menu" label="Group by" placement="bottom-end" open={open} onOpenChange={setOpen} className="w-52"
            trigger={(p) => (
                <button type="button" {...p} className={cx('inline-flex items-center gap-2 rounded-lg border border-line bg-panel px-3 min-h-[34px] max-md:min-h-11 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink transition-colors duration-150', KIT_FOCUS)} data-testid="hulls-group-by">
                    <i className="fa-solid fa-layer-group text-[11px] text-faint" aria-hidden="true" />
                    <span className="text-mute">Group by</span>
                    <span className="font-semibold text-ink">{word}</span>
                    <i className={cx('fa-solid fa-chevron-down text-[8px] opacity-60 transition-transform duration-150', open && 'rotate-180')} aria-hidden="true" />
                </button>
            )}>
            {GROUP_BY.map((g) => (
                <button key={g.value} type="button" role="menuitemradio" aria-checked={g.value === value}
                    className="w-full flex items-center gap-3 rounded-md px-2.5 min-h-8 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink aria-checked:text-ink aria-checked:font-semibold outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                    onClick={() => { onChange(g.value); setOpen(false); }}>
                    <span className="min-w-0 flex-1">{g.label}</span>
                    <i className={cx('fa-solid fa-check w-3 text-[10px] text-accent', g.value === value ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
                </button>
            ))}
        </Popover>
    );
}

type Mctx = Parameters<typeof missingParts>[1];

/** "15 more in Area18 · Hangar A on the next pages": the group's own name, as its head says it. */
function moreWords(more: number, g: PageSegment['group']): string {
    const what = g.key === 'all' ? `${grouped(more)} more ${more === 1 ? 'hull' : 'hulls'}` : `${grouped(more)} more in ${g.label}`;
    return `${what} on the next ${more === 1 ? 'page' : 'pages'}`;
}

/** One group's rows on this page: its head (continued when it began on a page before), the rows, what follows. */
function Segment({ seg, first, head, by, now, mctx, renderState, renderExtra, onOpen }: {
    seg: PageSegment; first: boolean; head: boolean; by: FleetGroupBy; now: boolean; mctx: Mctx;
    renderState: (it: HullItem) => React.ReactNode; renderExtra?: (it: HullItem) => React.ReactNode; onOpen: (id: number) => void;
}) {
    const g = seg.group;
    const clear = g.items.some((it) => it.clear === null) ? null : g.items.filter((it) => it.clear).length;
    const total = g.items.length + g.withheld;
    const headId = `hulls-group-${g.key}`;
    return (
        <div role="group" aria-labelledby={head ? headId : undefined} aria-label={head ? undefined : 'Hulls'} data-hull-group={g.key} data-continued={seg.continued || undefined} className={cx(!first && 'border-t border-line')}>
            {head && (
                <div className="flex items-center gap-x-3 px-4 md:px-5 min-h-[52px] py-1.5 bg-panel-2/50">
                    <i aria-hidden="true" className={cx('fa-solid w-5 text-center text-[14px] text-accent', g.icon)} />
                    <h3 id={headId} className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="truncate text-[15px] font-semibold tracking-[-0.005em] text-ink">{g.label}</span>
                        <span className="shrink-0 text-[12.5px] text-dim tabular-nums">{seg.continued ? 'continued' : `${grouped(total)} ${total === 1 ? 'hull' : 'hulls'}`}</span>
                    </h3>
                    <ClearMeter label={g.label} clear={clear} shown={g.items.length} withheld={g.withheld} now={now} />
                </div>
            )}
            <ul className={cx(head && 'border-t border-line-2')}>
                {seg.items.map((it, i) => <HullRow key={it.hull.id} item={it} index={i} showOwner={by !== 'owner'} mctx={mctx} state={renderState(it)} extra={renderExtra?.(it)} onOpen={() => onOpen(it.hull.id)} />)}
                {seg.more > 0 && (
                    <li className="border-t border-line-2 px-4 sm:pl-[52px] py-2.5 text-[12px] text-dim" data-more={seg.more}>
                        <i className="fa-solid fa-arrow-turn-down mr-2 text-[10px] text-faint" aria-hidden="true" />
                        {moreWords(seg.more, g)}
                    </li>
                )}
                {seg.ends && g.withheld > 0 && (
                    <li className="border-t border-line-2" data-withheld={g.withheld}>
                        <WithheldRow variant="quiet" density="compact" className="sm:pl-[52px]"
                            info={{ reason: `${g.withheld} ${by === 'capability' ? `${g.label.toLowerCase()} ` : ''}${g.withheld === 1 ? 'hull' : 'hulls'} kept private · counted in the ${total}` }} />
                    </li>
                )}
            </ul>
        </div>
    );
}

const PLACE_TONE: Record<PlaceTone, string> = { ink: 'text-ink-2', faint: 'text-faint', neutral: 'text-mute', ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', info: 'text-info' };
const DOT_TONE: Record<PlaceTone, string> = { ink: 'bg-ink-2', faint: 'bg-faint', neutral: 'bg-mute', ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', info: 'bg-info' };

function Place({ place, className }: { place: RowState['place']; className?: string }) {
    if (place.loading) return <span className={className}><SkeletonBar className="h-3 w-24" /></span>;
    if (!place.text) return <span className={className} data-place="" />;
    return (
        <span className={cx('truncate', PLACE_TONE[place.tone], className)} data-place="">
            {place.live && <span aria-hidden="true" className={cx('mr-1.5 inline-block size-1.5 rounded-full align-middle animate-pulse-live', DOT_TONE[place.tone])} data-live="" />}
            {place.text}
        </span>
    );
}

function Missing({ parts }: { parts: MissingPart[] }) {
    return (
        <>
            {parts.map((p) => ('member' in p
                ? <MemberChip key={p.k} userId={p.member} density="inline" link="none" />
                : 'guest' in p
                    ? <span key={p.k} {...nameMark()}>{guestLabelText(p.guest)}</span>
                    : <React.Fragment key={p.k}>{p.text}</React.Fragment>))}
        </>
    );
}

/**
 * A hull's row: its name opens the record (the whole row is the target, a stretched link, with a chevron at its end on
 * hover or focus, always on a screen that cannot hover); the state and, with an operation chosen, the ask sit on top of
 * it. A window adds what the hull is missing. On a narrow list the place takes its own line under the crew, with no
 * separator to lead it.
 */
function HullRow({ item, index, showOwner, mctx, state, extra, onOpen }: { item: HullItem; index: number; showOwner: boolean; mctx: Mctx; state: React.ReactNode; extra?: React.ReactNode; onOpen: () => void }) {
    const t = rowTitle(item.hull);
    const r = item.readiness;
    const missing = r && (!r.clear || crewNotes(r, !!mctx.crewRows)) ? missingParts(r, mctx) : null;
    const tone = item.states.has('destroyed') || item.states.has('cover_lapsed') ? 'bg-risk/[0.035]' : item.states.has('needs_work') || item.states.has('in_repair') ? 'bg-warn/[0.035]' : undefined;
    const hasPlace = !!(item.place.text || item.place.loading);
    return (
        <li className={cx('sf-enter sf-reveal-row relative border-t border-line-2 first:border-t-0 transition-colors duration-150 hover:bg-panel-2', tone)} style={{ '--sf-stagger': `${Math.min(index, 10) * 22}ms` } as React.CSSProperties} data-hull-row={item.hull.id}>
            {/* The state (and an ask) sits beside the hull while there is room, and takes its own line on a phone. */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pl-4 sm:pl-[52px] pr-4 md:pr-5 py-2 min-h-14">
                <span className="min-w-0 flex-1 basis-52">
                    <button type="button" onClick={onOpen}
                        aria-label={[`${t.name}${t.model ? `, ${t.model}` : ''}, ${t.owner}.`, `${item.chip}.`, item.place.text].filter(Boolean).join(' ')}
                        className={cx('block max-w-full truncate text-left text-[13.5px] rounded-sm after:absolute after:inset-0 after:content-[""]', KIT_FOCUS)}>
                        <span className="font-bold tracking-[0.01em] text-ink">{t.name}</span>
                        {t.model && <span className="text-mute"> · {t.model}</span>}
                        {showOwner && <span className="text-dim"> · {t.owner}</span>}
                        {r?.ownerGated && <i className="fa-solid fa-user-lock ml-1.5 text-[10px] text-mute" aria-label="Its owner answers" title="Its owner answers" />}
                    </button>
                    <span className="mt-0.5 block text-[12px] text-dim">{rowSub(item.hull)}</span>
                    {hasPlace && <Place place={item.place} className="@3xl:hidden mt-0.5 block min-w-0 text-[12px]" />}
                    {missing && <span className="mt-0.5 block whitespace-normal text-[12.5px] leading-[1.45] text-ink-2" data-missing=""><Missing parts={missing} /></span>}
                    {extra}
                </span>
                <Place place={item.place} className="hidden @3xl:block w-60 shrink-0 text-right text-[13px]" />
                <span className="relative z-10 ml-auto">{state}</span>
                {/* The icon font sets its own display, so the hiding sits on a wrapper. */}
                <span aria-hidden="true" className="sf-reveal -mr-1 text-[10px] text-faint max-sm:hidden" data-row-open=""><i className="fa-solid fa-chevron-right" /></span>
            </div>
        </li>
    );
}

/** The repair view's line on a row: since when, marked by whom, how long it has waited (and its age stain). */
function RepairLine({ item, facts, loading, nowMs, time }: { item: HullItem; facts: RepairFacts | null; loading: boolean; nowMs: number; time: ReturnType<typeof useFleetTime> }) {
    const h = item.hull;
    if (h.condition === 'flyable') return null;
    if (loading) return <SkeletonBar className="mt-1 h-3 w-40" />;
    const mark = facts?.mark ?? null;
    if (!mark) return <span className="mt-0.5 block text-[12.5px] text-mute" data-mark-unread={facts?.unread || undefined}>{facts?.unread ? 'Date not read.' : 'No date on record.'}</span>;
    const days = daysSince(mark.at, nowMs);
    return (
        <span className="mt-0.5 block" data-repair-line="">
            <span className="block text-[12.5px] leading-[1.45] text-mute">
                {`${conditionWord(h.condition)} since ${time.day(mark.at)}`}
                {mark.actorId !== null && <>, marked by <MemberChip userId={mark.actorId} density="inline" link="none" /></>}
                {h.condition !== 'destroyed' && <span className={days >= 7 ? 'text-warn' : undefined}>{` · waiting ${ageText(days)}`}</span>}
            </span>
            {h.condition !== 'destroyed' && <AgeStain days={days} className="mt-1.5 h-1.5 max-w-xs rounded-full" />}
        </span>
    );
}

/** The state chip, what is already asked, and the ask itself (fleet staff, an operation chosen), or Mark flyable (the repair view). */
function StateCell({ item, forOp, requested, ask, lead, busy, onRequest, onAsk, mark }: {
    item: HullItem; forOp: ReadonlyMap<number, 'requested' | 'held'>; requested: ReadonlySet<number>; ask: ReturnType<typeof rowAsk>; lead: boolean; busy: string | null;
    onRequest: (r: FleetReadinessRow) => void; onAsk: (r: FleetReadinessRow) => void; mark: (() => void) | null;
}) {
    const r = item.readiness;
    const has = forOp.get(item.hull.id) ?? null;
    const what = has === null ? ask : null;
    return (
        <span className="flex flex-wrap items-center justify-end gap-1.5">
            <StatusChip word={item.chip} size="sm" />
            {r && (has === 'requested' || (has === null && requested.has(item.hull.id))) && <StatusChip word="Requested" size="sm" />}
            {r && has === 'held' && !r.failures.includes('booked') && <StatusChip word="Booked" size="sm" />}
            {r && (what === 'request' || what === 'book') ? (
                <ActionButton size="sm" variant={lead ? 'primary' : 'ghost'} className="max-md:min-h-11" loading={busy === `req-${item.hull.id}`} onClick={() => onRequest(r)} data-row-action={what} data-lead={lead || undefined}>
                    {what === 'book' ? 'Book' : 'Request'}
                </ActionButton>
            ) : r && what === 'ask' ? (
                <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" loading={busy === `ask-${item.hull.id}`} onClick={() => onAsk(r)} data-row-action="ask">Ask to pledge</ActionButton>
            ) : mark ? (
                <ActionButton size="sm" variant={lead ? 'primary' : 'ghost'} className="max-md:min-h-11" loading={busy === `fly-${item.hull.id}`} onClick={mark} data-action="mark-flyable" data-lead={lead || undefined}>Mark flyable</ActionButton>
            ) : null}
        </span>
    );
}
