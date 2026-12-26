import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../shared/ui/surface/useNow';
import { useActionRequired, OwedItem } from '../../hooks/useActionRequired';
import { usePersistentNotifications } from '../../contexts/PersistentNotificationsContext';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useDataField } from '../../contexts/useDataField';
import { useNavActions } from '../../contexts/useNavActions';
import { isClientTier } from '../../lib/clientTier';
import { NOTIFICATION_POINTER_LINE } from '../../lib/notificationSpine';
import { ActionButton, MonoLabel, OwedRow, Popover, TabStrip, refusalWords } from '../shared/ui';
import { PILL, PILL_BADGE, PILL_ICON, PILL_LABEL } from './shellPill';
import { needsFloorOf, needsStateOf, type NeedsState } from '../views/home/needsState';
import { newestFirst, noticesHeldWhole, noticesIn, urgentFirst } from '../views/needsYou/needsYouGroups';
import { foldIntelReviews } from './bellIntelFold';
import { CLEAR_READ_FALLBACK, clearedWords } from './clearReadWords';
import { CLASSIFIED_MARK } from '../../lib/capture/marks';
import { NEEDS_YOU_HREF, useNeedsYouDoor } from '../views/needsYou/needsYouDoor';
import { NEEDS_YOU_VIEW } from '../../lib/addressable';
import { canOpenView, type ViewGateContext } from '../../lib/viewGates';
import { KIT_FOCUS } from '../shared/ui/surface/filterKit';

type Filter = 'all' | 'needs' | 'unread';

/**
 * Where What reaches me lives: a member's Settings tab on their own surface, a Client's Settings page. Real
 * addresses, so the link opens in a new tab or is copied as itself (lib/addressable.ts).
 */
export const WHAT_REACHES_ME_HREF = '?view=me&tab=settings';
export const WHAT_REACHES_ME_CLIENT_HREF = '?view=profile';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The section header's "OLDEST WAITING 6 DAYS" — whole units, never 0. */
function waitingWord(ms: number): string {
    if (ms < HOUR) {
        const m = Math.max(1, Math.floor(ms / MINUTE));
        return `${m} ${m === 1 ? 'MINUTE' : 'MINUTES'}`;
    }
    if (ms < DAY) {
        const h = Math.floor(ms / HOUR);
        return `${h} ${h === 1 ? 'HOUR' : 'HOURS'}`;
    }
    const d = Math.floor(ms / DAY);
    return `${d} ${d === 1 ? 'DAY' : 'DAYS'}`;
}

const WAITING_ROWS = ['first', 'second', 'third'] as const;

/** w6-needs (the AlertsDropdown board): the panel draws three owed rows, most urgent first, and the three newest notices. */
export const PANEL_ROWS = 3;


/** A row not yet answered for: a panel row's three lines (its kind, its title, its detail) and their height. */
function WaitingRow() {
    const bar = 'relative block overflow-hidden rounded-md bg-well';
    const sweep = <span className="absolute inset-y-0 left-0 w-1/3 bg-linear-to-r from-transparent via-line to-transparent animate-sweep" />;
    return (
        <div aria-hidden="true" data-testid="bell-waiting" className="flex flex-col gap-[9px] px-[18px] py-[13px]">
            <span className={`${bar} h-2 w-1/4`}>{sweep}</span>
            <span className={`${bar} h-3 w-3/5`}>{sweep}</span>
            <span className={`${bar} h-2.5 w-2/5`}>{sweep}</span>
        </div>
    );
}

/** Oldest `at` among the items, in ms since the epoch; null when none parses. */
function oldestAt(items: readonly OwedItem[]): number | null {
    let oldest: number | null = null;
    for (const item of items) {
        const t = new Date(item.at).getTime();
        if (Number.isNaN(t)) continue;
        if (oldest === null || t < oldest) oldest = t;
    }
    return oldest;
}

/**
 * The bell. THE BADGE COUNTS ONE THING: owed work, not unread, in the accent because it is a
 * task and not an alarm. One animation — the badge appearing — and no pulsing bell. No sound,
 * no toasts.
 *
 * The panel is the centre in small: two sections, not one list. "Needs you" is owed work,
 * oldest first, and the whole reason to open the bell; "Happened" is everything else, folded
 * at read time and disposable. Every row is an OwedRow and every row links to the record
 * through the gate (hooks/useOpenNotificationLink.ts). A row one of the three voices speaks
 * (an EAM, a release notice) wears that voice's mark first on its kind line. Under both,
 * always, the pointer line: a notification is a pointer, the record lives in its module.
 *
 * "You're all caught up" and every figure are answers, never a wait: they stand on what Home's rail stands on
 * (`needsStateOf`). Until then a pill wears no count and the panel draws waiting rows, or the failed line with Try again
 * over whatever it already holds. Unread and Happened are the inbox's alone.
 */
export default function HeaderNotificationsBell() {
    const feed = useActionRequired();
    const { needsYou, happened, openActionCount, unreadCount, loaded, readFailed, readAgain } = feed;
    const { notifications, markAllRead, clearableCount, clearRead, markRead } = usePersistentNotifications();
    const fmt = useFormatDate();
    const { currentUser, hasPermission } = useAuth();
    const orgMeta = useDataField('orgMeta');
    const { openMe, setActiveView } = useNavActions();
    const isClient = isClientTier(currentUser, orgMeta);
    // The way to Needs you, for whoever the view gate lets open it. The page names no manifest item, so its gate reads
    // the tier alone (any member; a Client by CLIENT_EXTRA_VIEWS): the facts below past `isClient` are the context's
    // shape, read by no gate this view has.
    const mayOpenNeedsYou = canOpenView(NEEDS_YOU_VIEW, {
        hasPermission,
        isClient,
        features: orgMeta?.features as ViewGateContext['features'],
        governmentsEnabled: false,
    });
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState<Filter>('all');
    // Clear read's run and what it said, inside the panel (never a toast); a fresh opening starts clean.
    const [clearing, setClearing] = useState(false);
    const [clearNote, setClearNote] = useState<{ words: string; refused: boolean } | null>(null);
    // A clear that takes the last read notice takes Clear read with it (the inbox is read again before it answers), and the
    // kit's busy button is inert while it runs: either way the keyboard's place would fall to <body>. When the act settles
    // with focus on Clear read or already fallen, the outcome line takes it; a reader who moved on keeps their place.
    const clearButtonRef = useRef<HTMLElement>(null);
    const clearNoteRef = useRef<HTMLParagraphElement>(null);
    const wasClearingRef = useRef(false);
    useEffect(() => {
        const settled = wasClearingRef.current && !clearing;
        wasClearingRef.current = clearing;
        const noteEl = clearNoteRef.current;
        if (!settled || !noteEl) return;
        const active = document.activeElement;
        const lost = !active || active === document.body;
        if (lost || active === clearButtonRef.current) noteEl.focus();
    }, [clearing]);
    // One clock for the header's "oldest waiting" and every row's age: pinned when the panel
    // opens (an event, never render) and re-read on the shared minute while it stays open.
    const [openedAt, setOpenedAt] = useState(() => Date.now());
    const minute = useNow(MINUTE, open);
    const now = Math.max(openedAt, minute);

    // See all opens the Needs-you page, the panel closed first so the page is what the member sees.
    const closePanel = useCallback(() => setOpen(false), []);
    const openNeedsYou = useNeedsYouDoor(closePanel);

    const handleOpenChange = useCallback((next: boolean) => {
        if (next) {
            setOpenedAt(Date.now());
            setClearNote(null);
        }
        setOpen(next);
    }, []);

    // Nothing typed is lost, so it asks nothing: it clears, the inbox is read again, and the panel says what happened.
    const onClearRead = useCallback(async () => {
        setClearing(true);
        setClearNote(null);
        try {
            setClearNote({ words: clearedWords(await clearRead()), refused: false });
        } catch (e) {
            setClearNote({ words: refusalWords(e, CLEAR_READ_FALLBACK), refused: true });
        } finally {
            setClearing(false);
        }
    }, [clearRead]);

    const needsList = useMemo(() => (filter === 'unread' ? needsYou.filter((i) => i.unread) : needsYou), [filter, needsYou]);
    const happenedList = useMemo(() => (filter === 'unread' ? happened.filter((i) => i.unread) : happened), [filter, happened]);
    // w6-needs: three owed rows (most urgent first, as Home's tiles) and the three newest notices, the rest on the page. Capped
    // only where the viewer may open the page; a viewer the gate refuses it keeps every row here. The feed puts its computed
    // notices (a fresh order, a hostile bulletin) after every spine notice, so the three newest are taken by time, never by place.
    const capped = mayOpenNeedsYou;
    // The Intelligence directions (vignette 05): the reports waiting for review are one row here, counting every notice in it.
    const needsFolded = useMemo(() => foldIntelReviews(needsList, markRead), [needsList, markRead]);
    const needsShown = useMemo(() => (capped ? urgentFirst(needsFolded).slice(0, PANEL_ROWS) : needsFolded), [capped, needsFolded]);
    const happenedShown = useMemo(() => (capped ? newestFirst(happenedList).slice(0, PANEL_ROWS) : happenedList), [capped, happenedList]);
    const showHappened = filter !== 'needs' && happenedList.length > 0;
    const needsState = needsStateOf(feed, needsYou.length);
    const inboxState: NeedsState = loaded ? 'read' : readFailed ? 'failed' : 'reading';
    const state = filter === 'unread' ? inboxState : needsState;
    const empty = needsList.length === 0 && !showHappened;

    const label = openActionCount > 0 ? `Notifications, ${openActionCount} need you` : 'Notifications';
    // The owed figure the Needs you tab, the header and "N more on Needs you" all stand on, so they always agree (3 drawn + N more
    // = the header = the tab): the server's owed count, past the rows the inbox page carried (a floor, "N+", while People Ops did
    // not answer). Under Unread the header and the more line count the unread owed rows held, and only while every owed row is
    // held: the inbox page carries the OLDEST owed rows, so past it the newer ones (the likeliest unread) are not held, and the
    // header draws no figure and the more line no number. A computed row is never unread, so People Ops makes no floor there.
    const owedServer = Math.max(openActionCount, needsYou.length);
    const owedFloor = needsFloorOf(feed, needsYou.length);
    const owedCut = openActionCount > needsYou.length;
    const owedTabFigure = `${owedServer.toLocaleString('en-GB')}${owedFloor ? '+' : ''}`;
    // All is a number only where every row behind it is held: owed work whole and the inbox page not filled (as the page's
    // notice kinds); otherwise none, as on the Needs-you page.
    const allWhole = needsState === 'read' && !owedCut && !owedFloor && noticesHeldWhole(notifications.length);
    const owedWhole: number | null = filter === 'unread' ? (owedCut ? null : needsList.length) : owedServer;
    const moreFloor = filter !== 'unread' && owedFloor;
    const owedMore = capped && state === 'read' && owedWhole !== null ? owedWhole - needsShown.reduce((n, i) => n + noticesIn(i), 0) : 0;
    // Under Unread past the inbox page more may wait unread on Needs you; how many is not known.
    const moreUntold = capped && state === 'read' && owedWhole === null;
    // Nothing held to draw is not "caught up" while the server holds owed work past the page, or (under Unread) counts
    // unread notices none of the rows held is; then more may be waiting, said with the way to it.
    const mayBeWaiting = owedCut || (filter === 'unread' && unreadCount > 0);

    const oldest = oldestAt(needsList);
    const owedFigure = owedWhole === null ? null : `${owedWhole.toLocaleString('en-GB')}${moreFloor ? '+' : ''}`;
    const needsHeader = state !== 'read'
        ? 'NEEDS YOU'
        : ['NEEDS YOU', owedFigure, oldest === null ? null : `OLDEST WAITING ${waitingWord(Math.max(0, now - oldest))}`]
            .filter((part): part is string => part !== null)
            .join(' · ');

    const renderRow = (item: OwedItem) => {
        const shared = {
            role: 'listitem' as const,
            title: item.title,
            detail: item.classified ? <span {...CLASSIFIED_MARK}>{item.detail}</span> : item.detail,
            at: item.at,
            now,
            prefs: fmt.prefs,
            // A row click closes the panel first so the record is what the member sees.
            onOpen: () => { setOpen(false); item.open(); },
            onDelete: item.remove,
            // Who is speaking (EAM · MYRSI · RELEASE), first on the row's kind line.
            voice: item.voice,
        };
        if (item.kind === 'action') return <OwedRow key={item.key} {...shared} kind="action" others={item.others} />;
        if (item.kind === 'resolved') return <OwedRow key={item.key} {...shared} kind="resolved" resolvedBy={item.resolvedBy ?? { name: 'Somebody' }} />;
        // A fold's rows, each opening its own record (the panel closed first, as a row's open).
        const folded = item.folded?.map((r) => ({ key: r.key, title: r.title, at: r.at, unread: r.unread, onOpen: () => { setOpen(false); r.open(); } }));
        return <OwedRow key={item.key} {...shared} kind="fyi" grouped={item.grouped} folded={folded} />;
    };

    return (
        <Popover
            placement="bottom-end"
            label="Notifications"
            open={open}
            onOpenChange={handleOpenChange}
            className="w-[22rem] max-w-[calc(100vw-1rem)] max-h-[70dvh] overflow-y-auto"
            padding="none"
            trigger={(p) => (
                <button
                    type="button"
                    {...p}
                    aria-label={label}
                    className={PILL}
                >
                    <i className={`fa-solid fa-bell ${PILL_ICON}`} aria-hidden="true" />
                    <span className={PILL_LABEL} aria-hidden="true">Alerts</span>
                    {openActionCount > 0 && (
                        <span data-testid="bell-badge" className={`${PILL_BADGE} animate-rise`} aria-hidden="true">
                            {openActionCount > 99 ? '99+' : openActionCount}
                        </span>
                    )}
                </button>
            )}
        >
            <div className="flex items-center justify-between gap-3 px-[18px] pt-4 pb-3">
                <MonoLabel as="h2" size="md" tone="mute">NOTIFICATIONS</MonoLabel>
                <div className="flex items-center gap-3">
                    {unreadCount > 0 && (
                        <ActionButton variant="link" size="sm" onClick={() => { void markAllRead(); }}>Mark all read</ActionButton>
                    )}
                    {/* What reaches the member, chosen on Settings (a plain click opens it in place; the address is real). */}
                    <ActionButton
                        variant="link"
                        size="sm"
                        href={isClient ? WHAT_REACHES_ME_CLIENT_HREF : WHAT_REACHES_ME_HREF}
                        onClick={(e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
                            e.preventDefault();
                            setOpen(false);
                            if (isClient) setActiveView('profile');
                            else openMe('settings');
                        }}
                    >
                        What reaches me
                    </ActionButton>
                </div>
            </div>
            <div className="px-[18px] pb-3">
                <TabStrip
                    variant="pills"
                    aria-label="Show"
                    value={filter}
                    onChange={(key) => setFilter(key as Filter)}
                    items={[
                        { key: 'all', label: 'All', badge: allWhole ? needsYou.length + happened.length : undefined },
                        { key: 'needs', label: 'Needs you', badge: needsState === 'read' ? owedTabFigure : undefined, tone: owedServer > 0 ? 'accent' : undefined },
                        { key: 'unread', label: 'Unread', badge: inboxState === 'read' ? unreadCount : undefined },
                    ]}
                />
            </div>

            {state === 'reading' && (
                <div role="status" aria-label="Reading your notifications" className="border-t border-line-2 divide-y divide-line-2">
                    {WAITING_ROWS.map((key) => <WaitingRow key={key} />)}
                </div>
            )}
            {state === 'failed' && (
                <div role="status" className="flex flex-wrap items-center gap-3 min-h-14 px-[18px] py-[10px] border-t border-line-2">
                    <p className="text-[12.5px] leading-[1.5] text-ink-2">{"Couldn't read what needs you."}</p>
                    <ActionButton variant="ghost" size="sm" onClick={readAgain}>Try again</ActionButton>
                </div>
            )}
            {/* The inbox first, as Home's rail: what the page computed holds no place in the waiting rows. */}
            {inboxState === 'reading' ? null : empty ? state === 'read' && (mayBeWaiting ? (
                <div className="px-[18px] py-8 text-center text-[13px] text-mute" data-testid="bell-may-be-waiting">
                    {mayOpenNeedsYou
                        ? <ActionButton variant="link" size="sm" href={NEEDS_YOU_HREF} onClick={openNeedsYou}>More may be waiting on Needs you</ActionButton>
                        : <p>More may be waiting than this list holds.</p>}
                </div>
            ) : (
                <p className="px-[18px] py-8 text-center text-[13px] text-mute">{"You're all caught up."}</p>
            )) : (
                <>
                    {needsList.length > 0 && (
                        <section aria-label="Needs you">
                            <MonoLabel as="h3" size="sm" tone="faint" className="block px-[18px] pt-2 pb-1 border-t border-line-2">{needsHeader}</MonoLabel>
                            <div role="list" className="divide-y divide-line-2">{needsShown.map(renderRow)}</div>
                            {(owedMore > 0 || moreUntold) && (
                                <div className="px-[18px] pb-2.5 pt-1">
                                    <ActionButton variant="link" size="sm" href={NEEDS_YOU_HREF} onClick={openNeedsYou} data-testid="bell-needs-more">
                                        {moreUntold ? 'More on Needs you' : `${owedMore.toLocaleString('en-GB')}${moreFloor ? '+' : ''} more on Needs you`}
                                    </ActionButton>
                                </div>
                            )}
                        </section>
                    )}
                    {showHappened && (
                        <section aria-label="Happened">
                            <MonoLabel as="h3" size="sm" tone="faint" className="block px-[18px] pt-2 pb-1 border-t border-line-2">{capped ? 'HAPPENED · NEWEST FIRST' : inboxState === 'read' ? `HAPPENED · ${happenedList.length}` : 'HAPPENED'}</MonoLabel>
                            <div role="list" className="divide-y divide-line-2">{happenedShown.map(renderRow)}</div>
                        </section>
                    )}
                </>
            )}

            {(mayOpenNeedsYou || clearableCount > 0) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] py-2.5 border-t border-line-2">
                    {mayOpenNeedsYou && (
                        <ActionButton variant="link" size="sm" href={NEEDS_YOU_HREF} onClick={openNeedsYou} data-testid="bell-needs-you">Open Needs you</ActionButton>
                    )}
                    {/* Only while a read notice is held; owed work and done rows are never cleared. */}
                    {clearableCount > 0 && (
                        <ActionButton ref={clearButtonRef} variant="link" size="sm" className="ml-auto" loading={clearing} onClick={() => { void onClearRead(); }}>Clear read</ActionButton>
                    )}
                </div>
            )}
            {clearNote !== null && (
                <p
                    ref={clearNoteRef}
                    tabIndex={-1}
                    role={clearNote.refused ? 'alert' : 'status'}
                    className={`mx-[18px] mb-2.5 rounded-sm text-[12.5px] leading-[1.5] wrap-break-word ${KIT_FOCUS} ${clearNote.refused ? 'text-risk' : 'text-ink-2'}`}
                >
                    {clearNote.words}
                </p>
            )}
            {/* always, empty or not. */}
            <p className="px-[18px] py-3 text-[12px] leading-[1.4] text-mute border-t border-line-2">{NOTIFICATION_POINTER_LINE}</p>
        </Popover>
    );
}
