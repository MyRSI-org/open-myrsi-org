import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, Banner, EmptyNote, FilterBar, MonoLabel, Pager, Segmented, usePagedRows, usePageSize } from '../../../shared/ui';
import { MetaFacts, TabModuleHeader } from '../../../shared/nav/TabModuleNav';
import { useTabModule } from '../../../../hooks/useTabModule';
import { cx } from '../../../shared/ui/surface/cx';
import { Skeleton } from '../../../shared/ui/surface/Skeleton';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useIsFetching } from '../../../../contexts/useIsFetching';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { useNow } from '../../../../hooks/useNow';
import {
    LANE_ORDER, LANE_WORDS, draftProgress, isInviteToAnswer, isPendingInvite, isWithheld, laneBoard, laneSpanWords, listChecklistGaps, overlapsOf, zonedParts, zoneLabel,
    CHECKLIST_SHORT_WORDS, type LaneClock, type LaneKey,
} from '../../../../lib/operations/lanes';
import { notReadyWords } from '../../../../lib/operations/checklist';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { stageCreateStart } from '../create/createModel';
import { inServerWords } from '../plan/inPlaceWrite';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { MOVE_CONFIRM, MOVE_TO, type CommandMove } from '../shell/shellModel';
import LaneRow, { FOCUS } from './LaneRow';
import { LiveNowCard, NextUpCard } from './PinnedCards';
import CentreRail from './CentreRail';
import CalendarAnswerPanel from './CalendarAnswerPanel';
import apiService from '../../../../services/apiService';
import { landOnAwards } from '../debrief/debriefClient';
import CalendarView, { CalendarNav } from './CalendarView';
import { CalendarCtlProvider, type CalendarCtl } from './calendarCtl';
import { calendarWindowOf } from './calendarEvents';
import { useMonthEvents } from '../../../../hooks/useEvents';
import JoinCodeDialog from './JoinCodeDialog';
import {
    centreSeriesRows, dayKeyOf, dayWords, foldSeries, headOpName, isCalendarScale, laneCounts, listRows, minuteClock, movedWindow, opCaptureMark, opMatches, pageLanes, pastRows,
    type CalendarScale, type CentreAnswer, type CentreShow, type DayCursor, type LaneItem, type ListItem, type RowCta,
} from './centreModel';
import { usePastOperations } from './usePastOperations';
import { landOnSeriesEdit } from '../plan/orderWrite';
import OpsList from './OpsList';
import { WikiReaderEnvContext } from '../../wiki/reader/wikiReaderEnv';
import { useWikiTextEnv } from '../../wiki/reader/wikiTextEnv';
import { OPS_BAR_AT, useHeadingRef } from '../opsLists';
import { templateCountOf } from '../templates/templateCount';

type CentreMode = 'list' | 'lanes' | 'calendar';
const MODE_KEY = 'myrsi.operations.centre.mode';

/**
 * The last view used is the one you get; a per-viewer convenience, never shared state. Stored as 'list', 'lanes' or
 * the calendar's scale ('month' before the week and day returned, so an old choice still reads). With nothing stored
 * the List is the view; a stored Lanes or calendar still opens as before.
 */
function readMode(): { mode: CentreMode; scale: CalendarScale } {
    try {
        const v = window.localStorage.getItem(MODE_KEY);
        if (isCalendarScale(v)) return { mode: 'calendar', scale: v };
        return { mode: v === 'lanes' ? 'lanes' : 'list', scale: 'month' };
    } catch {
        return { mode: 'list', scale: 'month' };
    }
}
function writeMode(mode: CentreMode, scale: CalendarScale): void {
    try {
        window.localStorage.setItem(MODE_KEY, mode === 'calendar' ? scale : mode);
    } catch {
        // Private mode or blocked storage: the choice simply is not remembered.
    }
}

// A lane's head is its card's header: the accent (the card-header rule), Live now in the ok tone as the state it names.
const LANE_TONE: Readonly<Record<LaneKey, 'ok' | 'accent'>> = Object.freeze({
    live: 'ok', tonight: 'accent', week: 'accent', later: 'accent', planning: 'accent', closed: 'accent',
});

export interface OperationsCentreProps {
    /** A PIN operation to ask the code for on arrival (an address or a notice landed on its stub). */
    codeFor?: HydratedOperation | null;
}

/**
 * The Operations Centre: what is happening and when the viewer is needed, answered on arrival. Lanes
 * by status and the viewer's clock, the viewer's own commitment pinned, the month one switch away. A
 * failed read is said, never drawn as an empty board; a PIN operation off the viewer's roster shows
 * when it runs and nothing else.
 */
export default function OperationsCentre({ codeFor = null }: OperationsCentreProps) {
    const { currentUser, hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { refreshOperations, rpcAction } = useData();
    const { operations, operationsUnavailable, operationsLoaded, operationsWindow, operationTemplates, operationTemplatesRead, operationTemplatesMeta, updateOperationStatus, updateOperationDetails, readOperationNow } = useOperations();
    const { setActiveView, viewOperationDetails, openOperations, viewEvent } = useNavActions();
    // What a link chip in a briefing may open.
    const textEnv = useWikiTextEnv();
    const { confirm } = useNotification();

    const [initial] = useState(readMode);
    const [mode, setMode] = useState<CentreMode>(initial.mode);
    const [scale, setScale] = useState<CalendarScale>(initial.scale);
    // The quick row's choice: every lane, one lane, or (the List's alone) Past.
    const [laneShow, setLaneShow] = useState<CentreShow>('all');
    const chooseMode = (m: string) => {
        const next: CentreMode = m === 'calendar' ? 'calendar' : m === 'lanes' ? 'lanes' : 'list';
        setMode(next);
        writeMode(next, scale);
        // Past is the List's alone: the lanes and the calendar open on every lane.
        if (next !== 'list') setLaneShow((s) => (s === 'past' ? 'all' : s));
    };
    const chooseScale = (s: string) => {
        const next: CalendarScale = isCalendarScale(s) ? s : 'month';
        setScale(next);
        writeMode('calendar', next);
    };
    const [search, setSearch] = useState('');
    const term = useDebouncedValue(search, 200).trim().toLowerCase();
    const [codeOp, setCodeOp] = useState<HydratedOperation | null>(codeFor);
    const [retrying, setRetrying] = useState(false);

    // Arriving before any read has landed the list says nothing yet: the read is asked for once, and the
    // board shows its skeleton while it runs. Only a LANDED list may be "No operations yet." A read that
    // failed on the way lands nothing (fetchDataSubset logs and swallows it, so the refresh still
    // resolves): that is "Couldn't read operations.", the same as a read the server said failed.
    const [attemptDone, setAttemptDone] = useState(false);
    const askedRef = useRef(false);
    useEffect(() => {
        if (operationsLoaded || operationsUnavailable || askedRef.current) return;
        askedRef.current = true;
        void Promise.resolve(refreshOperations()).catch(() => undefined).finally(() => setAttemptDone(true));
    }, [operationsLoaded, operationsUnavailable, refreshOperations]);
    const fetching = useIsFetching('operations');
    const failed = operationsUnavailable || (!operationsLoaded && operations.length === 0 && attemptDone && !fetching);
    const settled = failed || operationsLoaded || operations.length > 0;

    // The clock moves the lanes (a minute is the grain of everything here but the mission clock).
    const now = useNow(30_000).getTime();
    const timeZone = fmt.prefs.timezone ?? null;
    const clock: LaneClock = useMemo(() => ({ now, timeZone }), [now, timeZone]);
    const zone = zoneLabel(timeZone, now);
    const todayParts = zonedParts(now, timeZone);
    const today: DayCursor = useMemo(() => ({ year: todayParts.year, month: todayParts.month, day: todayParts.day }), [todayParts.year, todayParts.month, todayParts.day]);
    const [cursor, setCursor] = useState<DayCursor>(today);
    // v16 Events EB: the org's events on the calendar, read only while it is on screen, through the server's month read (its
    // read rule decides what is sent); a page drawn in a zone ahead of or behind UTC asks for every UTC month it touches.
    const eventWindow = useMemo(() => calendarWindowOf(scale, cursor, timeZone), [scale, cursor, timeZone]);
    const monthEvents = useMonthEvents(eventWindow.months, mode === 'calendar' && hasPermission('operations:view'));
    // Each view draws a row on its own day only, so a row of a month the page merely touches is never drawn. Null while the
    // read is in flight or failed: no view then says its page is empty.
    const calendarEvents = useMemo(() => (monthEvents.read.status === 'ready' ? monthEvents.read.rows : null), [monthEvents.read]);

    // A joint invite the org has not answered is the rail's (and the month's dashed invite), never a lane:
    // the host refuses the viewer every read and write of it until the org accepts.
    const myOrg = currentUser?.organizationId ?? null;
    const boardOps = useMemo(() => operations.filter((op) => !isPendingInvite(op, myOrg)), [operations, myOrg]);

    const visible = useMemo(() => (term ? boardOps.filter((op) => opMatches(op, term)) : boardOps), [boardOps, term]);
    // A series is one row in the lanes and the list, its next instance saying N left; the calendar still shows each (boardOps).
    const seriesRows = useMemo(() => centreSeriesRows(boardOps, clock), [boardOps, clock]);
    const board = useMemo(() => foldSeries(laneBoard(visible, clock), seriesRows), [visible, clock, seriesRows]);
    const overlaps = useMemo(() => overlapsOf(boardOps), [boardOps]);
    // The kit filter bar and page footer: the search, the lanes as the quick row (counted under the search; a lane is
    // offered while it holds anything), the Lanes and Calendar switch in the view slot, and the Pager across the lanes, 25
    // operations a page, a lane's head said again ("continued") where it runs on. Past: the List's every Concluded
    // operation, the board's own closed ones first and older pages read only when Older is pressed past what is held
    // (usePastOperations). Its rows are the list's, from the same read rules.
    const past = usePastOperations();
    const showingPast = mode === 'list' && laneShow === 'past';
    const lanesShow = laneShow === 'past' ? 'all' : laneShow;
    const pastAll = useMemo(() => pastRows(boardOps, past.rows), [boardOps, past.rows]);
    const pastShown = useMemo(() => (term ? pastAll.filter((op) => opMatches(op, term)) : pastAll), [pastAll, term]);
    const pastCanRead = past.end === 'unknown' || past.end === 'more';
    const fullBoard = useMemo(() => foldSeries(laneBoard(boardOps, clock), seriesRows), [boardOps, clock, seriesRows]);
    const counts = useMemo(() => laneCounts(board), [board]);
    const fullCounts = useMemo(() => laneCounts(fullBoard), [fullBoard]);
    const [pageSize, setPageSize] = usePageSize('ops.centre');
    const pages = useMemo(() => pageLanes(board, lanesShow), [board, lanesShow]);
    // The List pages every row (one per operation the lanes count); the Lanes page This week and Later (PAGED_LANES).
    const list = mode === 'list';
    const listItems = useMemo<ListItem[]>(
        () => (showingPast ? pastShown.map((op) => ({ lane: 'past' as const, op })) : listRows(board, lanesShow)),
        [showingPast, pastShown, board, lanesShow],
    );
    const pagedSource: readonly ListItem[] = list ? listItems : pages.items;
    const paged = usePagedRows(pagedSource, pageSize, `${mode}|${term}|${laneShow}`);
    // Only the Lanes draw segments, and they page only their own items (pages.items), so each row there is a lane's.
    const segments = useMemo(() => (list ? [] : pages.segmentsOf(paged.rows as readonly LaneItem[], paged.page)), [list, pages, paged.rows, paged.page]);
    const headRef = useHeadingRef('centre-lanes');

    const canCreate = hasPermission('operations:create');
    // The board's section beside Events (lib/moduleNav.ts OPERATIONS_NAV): the header's gate is the view's.
    const { sections: opsSections, here: opsHere } = useTabModule('operations', 'board', 'board');
    // The header's facts: what is live now (the state mark, in the ok tone) and what is scheduled, from a landed list
    // only, counting only the operations the viewer can read (a withheld one says nothing about itself).
    const opsFacts = useMemo(() => {
        if (!operationsLoaded) return null;
        const folded = new Set(seriesRows.flatMap((r) => r.folded));
        const readable = boardOps.filter((op) => !isWithheld(op) && !folded.has(op.id));
        return {
            live: readable.filter((op) => op.status === OperationStatus.Active).length,
            scheduled: readable.filter((op) => op.status === OperationStatus.Scheduled).length,
        };
    }, [boardOps, operationsLoaded, seriesRows]);
    const canManage = hasPermission('operations:manage');
    // The month draws an unanswered invite only for those who may answer it (operations:manage, the rail's card).
    const monthInvites = useMemo(
        () => (canManage ? operations.filter((op) => isInviteToAnswer(op, myOrg)) : []),
        [canManage, operations, myOrg],
    );

    const open = useCallback((op: HydratedOperation) => {
        if (isWithheld(op)) {
            setCodeOp(op);
            return;
        }
        // No tab in the address: the shell opens the one the status implies and follows it.
        viewOperationDetails(op);
    }, [viewOperationDetails]);
    // EDIT on the rail: the next instance's order, the switch on The series.
    const editSeries = useCallback((next: HydratedOperation) => {
        landOnSeriesEdit(next.id);
        viewOperationDetails(next);
    }, [viewOperationDetails]);
    // A refusal from the centre's own writes (an answer on a row, a drop on the calendar), in words, until dismissed. The
    // operation it names carries its own mark, so a classified one's name is drawn out of a report's picture.
    const [refusal, setRefusal] = useState<{ op: HydratedOperation | null; words: string } | null>(null);
    // REVIEW NOMINATIONS opens that debrief at its awards. An operation outside the list's window is read by id, as an address is.
    const canReviewAwards = hasPermission('admin:award:commendation');
    const reviewAwards = useCallback(async (operationId: string) => {
        landOnAwards(operationId);
        const listed = operations.find((op) => op.id === operationId);
        if (listed) {
            viewOperationDetails(listed, 'debrief');
            return;
        }
        const row: unknown = await apiService.getOperation(operationId).catch(() => null);
        if (row && typeof row === 'object' && (row as { id?: unknown }).id === operationId) viewOperationDetails(row as HydratedOperation, 'debrief');
        else setRefusal({ op: null, words: 'That operation could not be opened.' });
    }, [operations, viewOperationDetails]);
    // An answer shows on its row at once and stands until ITS row's read after the write, whatever another row's read lands first;
    // a refusal takes it back in the server's words.
    const answers = usePendingAct<CentreAnswer>({ slice: operations, send: inServerWords(rpcAction), settlesOn: 'read' });
    const answer = async (op: HydratedOperation, intent: CentreAnswer) => {
        if (answers.pending.get(op.id) === intent) return;
        setRefusal(null);
        const res = await answers.act({
            key: op.id, paint: intent, action: 'operation:set_intent', payload: { operationId: op.id, intent },
            reconcile: () => readOperationNow(op.id),
        });
        if (!res.ok) setRefusal({ op, words: res.words });
    };
    const onCta = (op: HydratedOperation, cta: RowCta, intent?: 'in' | 'maybe') => {
        if (cta.kind === 'code') setCodeOp(op);
        else if (cta.kind === 'answer' && intent) void answer(op, intent);
        // On the roster without a seat: the seats are in Admin & Logistics.
        else if (cta.kind === 'in') viewOperationDetails(op, 'admin');
        else viewOperationDetails(op);
    };

    // ── The calendar's controls (the header's moves and the order's time, held to the same rules on the server) ──
    const [dragging, setDragging] = useState<string | null>(null);
    const statusMove = useCallback(async (op: HydratedOperation, m: CommandMove): Promise<string | null> => {
        const gaps = m.purpose ? listChecklistGaps(op, m.purpose) : [];
        if (m.purpose && gaps.length > 0) return notReadyWords(m.purpose, gaps);
        const ask = MOVE_CONFIRM[m.move];
        if (ask && !(await confirm({ ...ask, variant: 'warning' }))) return '';
        try {
            await updateOperationStatus(op.id, MOVE_TO[m.move]);
            return null;
        } catch (e) {
            return opRefusalOf(e).message;
        }
    }, [confirm, updateOperationStatus]);
    const moveTo = useCallback(async (op: HydratedOperation, startIso: string, ask: boolean): Promise<string | null> => {
        const next = movedWindow(op, startIso);
        if (!next) return 'Give a date and a 24-hour time, like 20:00.';
        if (ask) {
            const p = zonedParts(Date.parse(next.scheduledStart), timeZone);
            const at = `${dayWords({ year: p.year, month: p.month, day: p.day })} ${minuteClock(p.hour * 60 + p.minute)}`;
            const ok = await confirm({ title: `Move ${headOpName(op.name)}?`, message: `It moves to ${at}. Everyone sees the new time.`, confirmText: 'Move it', variant: 'warning' });
            if (!ok) return '';
        }
        setRefusal(null);
        try {
            await updateOperationDetails(op.id, next);
            return null;
        } catch (e) {
            const words = opRefusalOf(e).message;
            // A drop has nowhere of its own to say it: the centre says it.
            if (ask) setRefusal({ op, words });
            return words;
        }
    }, [confirm, timeZone, updateOperationDetails]);
    const retry = async () => {
        setRetrying(true);
        try {
            await refreshOperations();
        } finally {
            setRetrying(false);
        }
    };

    const anything = boardOps.length > 0;
    const calendar = mode === 'calendar';
    const calendarMonth = useMemo(() => ({ year: cursor.year, month: cursor.month }), [cursor.year, cursor.month]);
    // The pinned cards lead page 1: the live one you are on with every lane or Live now, the next one with every lane.
    const pinLive = paged.page === 1 && (laneShow === 'all' || laneShow === 'live') ? board.liveMine : null;
    const pinNext = paged.page === 1 && laneShow === 'all' ? board.nextMine : null;
    const narrowed = term !== '' || laneShow !== 'all';
    // The lanes are counted only once the list was read and is current.
    const listed = settled && !failed;
    const shownCount = lanesShow === 'all' ? counts.all : counts[lanesShow];
    const clearAll = () => { setSearch(''); setLaneShow('all'); };
    // Past counts only what it holds, and claims no whole it was not told: exact once the server vouched for the end; "N+"
    // while a further operation is proved and no search narrows it; otherwise no number.
    const pastCount = past.end === 'end' ? pastShown.length : past.end === 'more' && !term ? pastShown.length : null;
    const laneOptions = [
        { key: 'all', label: 'All', count: counts.all },
        ...LANE_ORDER.filter((k) => fullCounts[k] > 0 || laneShow === k).map((k) => ({ key: k, label: LANE_WORDS[k], count: counts[k] })),
        ...(list ? [{ key: 'past', label: 'Past', count: pastCount, more: past.end === 'more' && !term }] : []),
    ];
    // Older past what Past holds reads the next page, and the list lands where its first new row is.
    const pastIds = useMemo(() => new Set(pastAll.map((op) => op.id)), [pastAll]);
    const readOlder = () => {
        const landing = Math.floor(pastShown.length / pageSize) + 1;
        void past.older(pastIds, pageSize).then((added) => { if (added > 0) paged.setPage(landing); });
    };
    const pastPage = (to: number) => {
        if (to <= paged.pages) paged.setPage(to);
        else if (pastCanRead) readOlder();
    };
    const modeSwitch = (
        <Segmented
            label="Operations view"
            size="sm"
            value={mode}
            onChange={chooseMode}
            options={[
                // Three words beside the search on a phone: the glyphs step aside there (a glyph sets its own display,
                // so its wrapper is what hides).
                { value: 'list', label: 'List', icon: <span className="max-sm:hidden"><i className="fa-solid fa-list" /></span> },
                { value: 'lanes', label: 'Lanes', icon: <span className="max-sm:hidden"><i className="fa-solid fa-layer-group" /></span> },
                { value: 'calendar', label: 'Calendar', icon: <span className="max-sm:hidden"><i className="fa-regular fa-calendar" /></span> },
            ]}
        />
    );

    const newAt = useCallback((day: DayCursor, minute: number | null) => {
        stageCreateStart({ date: dayKeyOf(day), time: minute === null ? '' : minuteClock(minute) });
        setActiveView('operation-new');
    }, [setActiveView]);
    const showDay = useCallback((day: DayCursor) => {
        setCursor(day);
        setScale('day');
        writeMode('calendar', 'day');
    }, []);
    const ctl: CalendarCtl = useMemo(() => ({
        me: currentUser ? { id: currentUser.id, organizationId: currentUser.organizationId ?? null } : null,
        nowMs: now,
        timeZone,
        canCreate,
        onOpen: open,
        onStatus: statusMove,
        onMoveTo: moveTo,
        onNewAt: newAt,
        onDay: showDay,
        onOpenEvent: viewEvent,
        dragging,
        setDragging,
    }), [currentUser, now, timeZone, canCreate, open, statusMove, moveTo, newAt, showDay, viewEvent, dragging]);

    return (
        <div className="h-full flex flex-col min-h-0 bg-ground" data-testid="operations-centre">
            {/* The module's one header (lib/moduleNav.ts OPERATIONS_NAV
                   and Events, v16 Events EB) with the page's actions; the view's own controls (the Lanes and Calendar
                   switch, the calendar's scale and dates, the zone, the search) are the content's toolbar under it (1a, 1j).  */}
            <TabModuleHeader
                module="operations"
                sections={opsSections}
                here={opsHere}
                onTab={(k) => openOperations(k === 'events' ? 'events' : null)}
                meta={opsFacts && (opsFacts.live > 0 || opsFacts.scheduled > 0) ? (
                    <MetaFacts parts={[
                        opsFacts.live > 0 && { text: `${opsFacts.live.toLocaleString('en-GB')} live now`, tone: 'ok' },
                        opsFacts.scheduled > 0 && `${opsFacts.scheduled.toLocaleString('en-GB')} scheduled`,
                    ]} />
                ) : undefined}
                actions={(!calendar || canCreate) ? <>
                    {!calendar && (
                        <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-clipboard-list" />} onClick={() => setActiveView('operation-templates')} aria-label="Templates">
                            <span className="hidden md:inline">Templates</span>
                        </ActionButton>
                    )}
                    {canCreate && (
                        <ActionButton size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setActiveView('operation-new')}>
                            New operation
                        </ActionButton>
                    )}
                </> : undefined}
            />
            <div className="shrink-0 border-b border-line-2 bg-chrome/60 px-4 md:px-8 py-2.5 min-h-12 flex flex-wrap items-center gap-x-3.5 gap-y-2" data-testid="centre-toolbar">
                {/* Lanes: the kit filter bar (search first, the lanes as its quick row, the zone with the count, the
                    Lanes and Calendar switch in its view slot). Calendar: the scale, the dates and the zone, the same
                    switch at the right. */}
                {!calendar && (
                    <FilterBar
                        label="Filter operations"
                        className="flex-1"
                        search={{ value: search, onChange: setSearch, placeholder: 'Ops, commanders, briefing', label: 'Search operations' }}
                        // Counted only over a list that was read: a failed re-read keeps the old list on screen behind
                        // "Couldn't read operations.", and its lanes are not counted as if they were current. The List
                        // always offers the row: it carries Past, the way to every operation that has closed.
                        quick={listed && (list || counts.all > OPS_BAR_AT || laneShow !== 'all' || fullCounts.all > OPS_BAR_AT) ? {
                            label: 'Lane',
                            options: laneOptions,
                            value: laneShow,
                            onChange: (k) => setLaneShow(k as CentreShow),
                            defaultValue: 'all',
                            tone: (k) => (k === 'live' ? 'ok' : 'accent'),
                            // Seven pills would stand three rows tall on a phone: there they are one Lane menu.
                            phoneMenu: 'Lane',
                        } : undefined}
                        count={listed && showingPast
                            ? (past.end === 'end'
                                ? { shown: pastShown.length, total: pastAll.length, noun: 'operations', nounOne: 'operation', order: `Times in ${zone}`, narrowedOnly: true }
                                : { shown: null, noun: 'operations', order: `Times in ${zone}` })
                            : listed
                                ? { shown: shownCount, total: fullCounts.all, noun: 'operations', nounOne: 'operation', order: `Times in ${zone}`, narrowedOnly: true }
                                : { shown: null, noun: 'operations', order: `Times in ${zone}` }}
                        view={modeSwitch}
                        viewBesideSearch
                        onClearAll={clearAll}
                    />
                )}
                {calendar && (
                    <Segmented
                        label="Calendar scale"
                        size="sm"
                        value={scale}
                        onChange={chooseScale}
                        options={[
                            { value: 'month', label: 'Month' },
                            { value: 'week', label: 'Week' },
                            { value: 'day', label: 'Day' },
                        ]}
                    />
                )}
                {calendar && <CalendarNav cursor={cursor} scale={scale} today={today} onChange={setCursor} />}
                {/* The viewer's zone is named in the bar at every width: with the count on the lanes, here
                       on the calendar (below xl the zone alone).  */}
                {calendar && (
                    <MonoLabel size="xs" tone="faint" title={`Times in ${zone}`} data-testid="centre-zone"><span className="hidden xl:inline">Times in </span>{zone}</MonoLabel>
                )}
                {calendar && <span className="flex-1" aria-hidden="true" />}
                {calendar && modeSwitch}
            </div>

            {/* The scroll area is the container the rail asks (beside the lanes from 62rem, under them below). */}
            <div className="@container flex-1 min-h-0 overflow-y-auto">
                <div className="min-h-full flex flex-col @min-[62rem]:flex-row">
                    <div className="@container flex-1 min-w-0 px-4 md:px-[22px] py-5 flex flex-col gap-[18px]" data-testid="centre-main">
                        {refusal && (
                            <Banner tone="risk" variant="boxed" data-testid="centre-refusal" className="motion-safe:animate-rise" icon={<i className="fa-solid fa-circle-exclamation" />}
                                title={<>{refusal.op && <><span {...opCaptureMark(refusal.op)}>{headOpName(refusal.op.name)}</span>: </>}{refusal.words}</>}
                                action={(
                                    <button type="button" onClick={() => setRefusal(null)} aria-label="Dismiss" className={cx('grid size-6 shrink-0 place-items-center rounded-md text-dim hover:text-ink', FOCUS)}>
                                        <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                    </button>
                                )} />
                        )}
                        {failed ? (
                            <Banner tone="risk" variant="boxed" data-testid="centre-failed" icon={<i className="fa-solid fa-triangle-exclamation" />}
                                title={<>Couldn&apos;t read operations.</>}
                                action={<ActionButton variant="link" size="sm" loading={retrying} onClick={() => { void retry(); }}>Try again</ActionButton>} />
                        ) : !settled || (!anything && fetching) ? (
                            <CentreSkeleton />
                        ) : calendar ? (
                            <div key={`calendar-${scale}`} className="motion-safe:animate-rise">
                                {monthEvents.read.status === 'error' && (
                                    <p role="status" className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-dim" data-testid="calendar-events-failed">
                                        <i className="fa-solid fa-triangle-exclamation text-[11px] text-warn" aria-hidden="true" />
                                        <span>Events couldn&apos;t be loaded.</span>
                                        <ActionButton variant="link" size="sm" onClick={monthEvents.retry}>Try again</ActionButton>
                                    </p>
                                )}
                                {monthEvents.read.status === 'ready' && monthEvents.read.capped && (
                                    <p role="status" className="mb-3 text-[12.5px] text-dim" data-testid="calendar-events-capped">
                                        More events this month than the calendar shows. The Events tab lists them all.
                                    </p>
                                )}
                                <CalendarCtlProvider value={ctl}>
                                    <CalendarView scale={scale} cursor={cursor} today={today} ops={boardOps} invites={monthInvites} events={calendarEvents} eventsWhole={!(monthEvents.read.status === 'ready' && monthEvents.read.capped)} clock={clock} />
                                </CalendarCtlProvider>
                            </div>
                        ) : showingPast ? (
                            <div key={`past-${paged.page}`} className="flex flex-col gap-[18px] motion-safe:animate-rise" data-testid="centre-past">
                                <h2 id="centre-lanes" className="sr-only">Past operations</h2>
                                {pastShown.length === 0 ? (
                                    <p className="text-[13px] text-dim" data-testid="centre-past-none">
                                        {past.end === 'end'
                                            ? (term ? <>No past operation matches &ldquo;{search.trim()}&rdquo;.</> : 'No past operations.')
                                            : past.end === 'unsure' ? null
                                                : term ? <>Nothing read so far matches &ldquo;{search.trim()}&rdquo;.</>
                                                    : 'No closed operations read yet.'}
                                    </p>
                                ) : (
                                    <WikiReaderEnvContext value={textEnv}><OpsList rows={paged.rows} clock={clock} overlaps={overlaps} onOpen={open} onCta={onCta} given={answers.pending} /></WikiReaderEnvContext>
                                )}
                                {past.failed && (
                                    <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-dim" data-testid="centre-past-failed">
                                        <i className="fa-solid fa-triangle-exclamation text-[11px] text-warn" aria-hidden="true" />
                                        <span>Couldn&apos;t read older operations.</span>
                                        <ActionButton variant="link" size="sm" loading={past.busy} onClick={readOlder}>Try again</ActionButton>
                                    </p>
                                )}
                                {past.end === 'end' && paged.page === paged.pages && pastShown.length > 0 && (
                                    <p role="status" className="text-[12.5px] text-dim" data-testid="centre-past-end">
                                        {term ? <>That is every past operation matching &ldquo;{search.trim()}&rdquo;.</> : 'That is every past operation.'}
                                    </p>
                                )}
                                <Pager
                                    page={paged.page}
                                    pages={past.end === 'end' ? paged.pages : null}
                                    total={past.end === 'end' ? pastShown.length : null}
                                    hasNext={paged.page < paged.pages || pastCanRead}
                                    unsure={past.end === 'unsure'}
                                    busy={past.busy}
                                    words="time"
                                    noun="operations"
                                    nounOne="operation"
                                    onPage={pastPage}
                                    size={pageSize}
                                    onSize={setPageSize}
                                    focusRef={headRef}
                                    label="Past operations pages"
                                />
                            </div>
                        ) : !anything ? (
                            // Signature touch 06: the kit empty with its drawing; New operation only for who may plan one.
                            <div className="rounded-[13px] border border-dashed border-line-strong py-4" data-testid="centre-empty">
                                <EmptyNote
                                    drawing="radar"
                                    words="No operations yet."
                                    action={canCreate ? (
                                        <ActionButton size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setActiveView('operation-new')}>New operation</ActionButton>
                                    ) : undefined}
                                />
                            </div>
                        ) : list ? (
                            <div key={`list-${paged.page}`} className="flex flex-col gap-[18px] motion-safe:animate-rise" data-testid="centre-list">
                                <h2 id="centre-lanes" className="sr-only">Operations</h2>
                                {listItems.length === 0 && narrowed ? (
                                    <p className="text-[13px] text-dim" data-testid="centre-no-match">
                                        {term ? <>Nothing matches &ldquo;{search.trim()}&rdquo;.</> : 'Nothing in this lane now.'}
                                    </p>
                                ) : (
                                    <WikiReaderEnvContext value={textEnv}><OpsList rows={paged.rows} clock={clock} overlaps={overlaps} onOpen={open} onCta={onCta} given={answers.pending} /></WikiReaderEnvContext>
                                )}
                                {shownCount > 0 && (
                                    <Pager
                                        page={paged.page}
                                        pages={paged.pages}
                                        total={shownCount}
                                        noun="operations"
                                        nounOne="operation"
                                        onPage={paged.setPage}
                                        size={pageSize}
                                        onSize={setPageSize}
                                        focusRef={headRef}
                                        label="Operations pages"
                                    />
                                )}
                            </div>
                        ) : (
                            <div key={`lanes-${paged.page}`} className="flex flex-col gap-[18px] motion-safe:animate-rise">
                                <h2 id="centre-lanes" className="sr-only">Operations by lane</h2>
                                {pinLive && <LiveNowCard op={pinLive} onEnter={(op) => viewOperationDetails(op)} />}
                                {pinNext && <NextUpCard op={pinNext} clock={clock} onOpen={(op) => viewOperationDetails(op)} onClaim={(op) => viewOperationDetails(op, 'admin')} />}
                                {segments.length === 0 && !pinLive && narrowed && (
                                    <p className="text-[13px] text-dim" data-testid="centre-no-match">
                                        {term ? <>Nothing matches &ldquo;{search.trim()}&rdquo;.</> : 'Nothing in this lane now.'}
                                    </p>
                                )}
                                {segments.map((s) => (
                                    <LaneSection
                                        key={s.lane}
                                        lane={s.lane}
                                        ops={s.ops}
                                        all={board.lanes[s.lane]}
                                        continued={s.continued}
                                        ends={s.ends}
                                        clock={clock}
                                        zone={zone}
                                        overlaps={overlaps}
                                        canCreate={canCreate}
                                        templateCount={operationTemplatesRead === 'ok' ? templateCountOf(operationTemplates.length, operationTemplatesMeta) : null}
                                        onOpen={open}
                                        onCta={onCta}
                                        onNew={() => setActiveView('operation-new')}
                                        given={answers.pending}
                                    />
                                ))}
                                {shownCount > 0 && (
                                    <Pager
                                        page={paged.page}
                                        pages={paged.pages}
                                        total={shownCount}
                                        noun="operations"
                                        nounOne="operation"
                                        onPage={paged.setPage}
                                        size={pageSize}
                                        onSize={setPageSize}
                                        focusRef={headRef}
                                        label="Operations pages"
                                    />
                                )}
                            </div>
                        )}
                    </div>
                    {/* The rail: beside the lanes on a wide view, under them otherwise (1440 / 1024 / 390). */}
                    {settled && !failed && (
                        <div className="shrink-0 border-t border-line-2 bg-chrome/60 px-4 md:px-[18px] py-5 @min-[62rem]:w-[300px] @min-[62rem]:border-t-0 @min-[62rem]:border-l">
                            <CentreRail
                                ops={operations}
                                clock={clock}
                                orgId={currentUser?.organizationId ?? null}
                                onOpen={open}
                                onReviewAwards={canReviewAwards ? (id) => { void reviewAwards(id); } : undefined}
                                seriesRows={seriesRows}
                                onEditSeries={canManage ? editSeries : undefined}
                                lead={calendar ? (
                                    <CalendarAnswerPanel
                                        ops={boardOps}
                                        clock={clock}
                                        month={calendarMonth}
                                        orgId={myOrg}
                                        window={operationsWindow}
                                        given={answers.pending}
                                        onAnswer={(op, intent) => { void answer(op, intent); }}
                                        onOpen={open}
                                    />
                                ) : undefined}
                            />
                        </div>
                    )}
                </div>
            </div>

            {codeOp && <JoinCodeDialog key={codeOp.id} operation={codeOp} open onClose={() => { setCodeOp(null); if (codeFor) setActiveView('operations'); }} />}
        </div>
    );
}

interface LaneSectionProps {
    lane: LaneKey;
    /** The lane's operations on this page. */
    ops: HydratedOperation[];
    /** The whole lane (its count and span are the lane's, whatever page this is). */
    all: HydratedOperation[];
    /** The lane began on an earlier page: its head says "continued". */
    continued: boolean;
    /** The lane ends on this page: a draft lane's "new from a template" card is drawn here. */
    ends: boolean;
    clock: LaneClock;
    zone: string;
    overlaps: Map<string, HydratedOperation[]>;
    canCreate: boolean;
    /** Null while the templates have not landed: no figure. */
    /** The templates held, "N+" where their read was cut (templateCountOf); null when they could not be read. */
    templateCount: string | null;
    onOpen: (op: HydratedOperation) => void;
    onCta: (op: HydratedOperation, cta: RowCta, intent?: 'in' | 'maybe') => void;
    onNew: () => void;
    /** The answers just given, by operation (paintedCta). */
    given: ReadonlyMap<string, CentreAnswer>;
}

/** A lane: its word, its count and span, then its rows (or, for drafts, the draft cards). */
function LaneSection({ lane, ops, all, continued, ends, clock, zone, overlaps, canCreate, templateCount, onOpen, onCta, onNew, given }: LaneSectionProps) {
    const span = lane === 'tonight' || lane === 'live' ? laneSpanWords(all, clock.timeZone) : null;
    const meta = lane === 'planning'
        ? `${all.length} draft${all.length === 1 ? '' : 's'}${all.every((op) => !op.scheduledStart) ? ' · no date set' : ''}`
        : lane === 'closed'
            ? `${all.length} · debrief open`
            : `${all.length} op${all.length === 1 ? '' : 's'}${span ? ` · ${span} ${zone}` : ''}`;
    const headingId = `lane-${lane}`;
    return (
        <section aria-labelledby={headingId} className="flex flex-col gap-2" data-testid={`lane-${lane}`}>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-0.5">
                <MonoLabel as="h2" id={headingId} size="md" weight="bold" tone={LANE_TONE[lane]} className="tracking-[0.18em]">{LANE_WORDS[lane]}</MonoLabel>
                <MonoLabel size="xs" tone="faint" className="tracking-[0.08em]">{continued ? `continued · ${meta}` : meta}</MonoLabel>
                <span className="flex-1 h-px bg-line-2" aria-hidden="true" />
            </div>
            {lane === 'planning' ? (
                <div className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(210px,1fr))]">
                    {ops.map((op) => <DraftCard key={op.id} op={op} onOpen={onOpen} />)}
                    {canCreate && ends && <NewFromTemplate count={templateCount} onNew={onNew} />}
                </div>
            ) : (
                <div className="rounded-[11px] border border-line bg-panel overflow-hidden">
                    {ops.map((op) => (
                        <LaneRow
                            key={op.id}
                            op={op}
                            lane={lane}
                            now={clock.now}
                            timeZone={clock.timeZone}
                            overlaps={overlaps.get(op.id)?.[0] ?? null}
                            onOpen={onOpen}
                            onCta={onCta}
                            given={given.get(op.id)}
                        />
                    ))}
                </div>
            )}
        </section>
    );
}

/** A draft and how far it is from publishing. */
function DraftCard({ op, onOpen }: { op: HydratedOperation; onOpen: (op: HydratedOperation) => void }) {
    const { pct, missing } = draftProgress(op);
    return (
        <button
            type="button"
            onClick={() => onOpen(op)}
            data-testid="draft-card"
            {...opCaptureMark(op)}
            className={cx('text-left rounded-[11px] border border-line bg-panel px-[15px] py-[13px] hover:border-accent-line transition-colors', FOCUS)}
        >
            <span className="flex items-center gap-2">
                <i className="fa-solid fa-compass-drafting text-[11px] text-mute" aria-hidden="true" />
                <MonoLabel size="xs" tone="mute" weight="bold" className="tracking-[0.14em]">Draft · {pct}% complete</MonoLabel>
            </span>
            <span className="block mt-2.5 text-[13.5px] font-semibold leading-snug text-ink">{op.name}</span>
            <span className="block mt-3 h-1 rounded-full bg-well overflow-hidden" aria-hidden="true">
                <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
            </span>
            <span className="block mt-2.5 font-mono text-[10px] leading-snug uppercase text-faint">
                {missing.length ? `Missing: ${missing.map((k) => CHECKLIST_SHORT_WORDS[k]).join(' · ')}` : 'Ready to publish'}
            </span>
        </button>
    );
}

/** The dashed "Start from a template" card (1a): the create page, template first. */
function NewFromTemplate({ count, onNew }: { count: string | null; onNew: () => void }) {
    return (
        <button
            type="button"
            onClick={onNew}
            className={cx('min-h-[104px] rounded-[11px] border border-dashed border-line-strong flex flex-col items-center justify-center gap-2 px-4 py-3 hover:border-accent-line transition-colors', FOCUS)}
        >
            <i className="fa-solid fa-plus text-[14px] text-dim" aria-hidden="true" />
            <span className="text-[12px] font-semibold text-mute">Start from a template</span>
            {count !== null && <MonoLabel size="xs" tone="faint">{count} saved</MonoLabel>}
        </button>
    );
}

function CentreSkeleton() {
    return (
        <div role="status" aria-busy="true" aria-label="Loading operations" className="flex flex-col gap-2" data-testid="centre-loading">
            <Skeleton className="h-3 w-40" />
            <div className="rounded-[11px] border border-line bg-panel">
                {[0, 1, 2].map((i) => (
                    <div key={i} className="h-14 px-4 flex items-center gap-3 border-b border-line-2 last:border-b-0" aria-hidden="true">
                        <Skeleton className="size-4" sweepDelay={i * 150} />
                        <Skeleton className="h-3 w-1/3" sweepDelay={i * 150} />
                        <span className="flex-1" />
                        <Skeleton className="h-3 w-24" sweepDelay={i * 150} />
                    </div>
                ))}
            </div>
        </div>
    );
}
