import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { usePersistentNotifications } from '../../../contexts/PersistentNotificationsContext';
import { useActionRequired, type OwedItem } from '../../../hooks/useActionRequired';
import { useIsClient } from '../../../hooks/useIsClient';
import { useNow } from '../../shared/ui/surface/useNow';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { KIT_FOCUS } from '../../shared/ui/surface/filterKit';
import { NOTIFICATION_POINTER_LINE } from '../../../lib/notificationSpine';
import {
    ActionButton, Banner, Chip, FilterBar, ModuleHeader, MonoLabel, OwedRow, Pager, Panel, refusalWords, usePagedRows, usePageSize,
} from '../../shared/ui';
import { WHAT_REACHES_ME_CLIENT_HREF, WHAT_REACHES_ME_HREF } from '../../layout/HeaderNotificationsBell';
import { CLEAR_READ_FALLBACK, clearedWords } from '../../layout/clearReadWords';
import { needsFloorOf, needsStateOf, type NeedsState } from '../home/needsState';
import { ctaWordOf, tileOf } from '../home/owedDress';
import type { ModuleSection } from '../../shared/ui';
import {
    AGE_LABELS, iconOfKind, needsYouGroups, noticesHeldWhole, raisedByDay, type NeedsAge, type NeedsFilter, type NeedsGroup,
} from './needsYouGroups';

/**
 * Needs you at scale. The page grows with kinds, not items. It stands on the ONE feed the bell and Home already read
 * (`useActionRequired`) and the inbox's own acts, and asks nothing new of the server: no From a person, no notice count per
 * kind past what the inbox page holds.
 *
 * Owed work sits above the notices, each grouped by kind (needsYouGroups.ts), each group drawing its three most urgent rows
 * and See all N, which opens that group alone, paged with the kit Pager. A group's number is drawn only where the rows held
 * are the whole: owed work while the server counts no more than the feed holds and People Ops answered; notices while the
 * inbox page ran out before it filled. Otherwise no number: never a floor dressed as a count.
 *
 * Filters: the bell's tabs, a search over the titles held, and over owed work a Kind and an Age. Rows the spine holds can be
 * chosen and marked read together; Clear read (notifications:clear_read) is offered on the notices alone, never on owed work,
 * and owed work is never removed here. Quiet by intent: one accent per card (its name), the counts plain, the week a grey
 * strip, and "All caught up" said once in a quiet card.
 *
 * Honest states, on the bell's own rules: until the inbox has answered the page draws waiting rows and no figure; a first
 * read that failed says so with Try again; "nothing" is said only once People Ops has answered too (`needsStateOf`). Under
 * every list, the pointer line.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A group card's heading, the section index's jump target. */
const groupHeadId = (key: string): string => `needs-group-${key}`;

/** The three most urgent rows a group draws before See all. */
export const GROUP_PREVIEW = 3;

/** "4 days", "3 hours", "12 minutes": whole units, never 0. */
function ageWords(ms: number): string {
    if (ms < HOUR) {
        const m = Math.max(1, Math.floor(ms / MINUTE));
        return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
    }
    if (ms < DAY) {
        const h = Math.floor(ms / HOUR);
        return `${h} ${h === 1 ? 'hour' : 'hours'}`;
    }
    const d = Math.floor(ms / DAY);
    return `${d} ${d === 1 ? 'day' : 'days'}`;
}

/** The oldest parseable `at` among the items, in ms since the epoch; null when none parses. */
function oldestAt(items: readonly OwedItem[]): number | null {
    let oldest: number | null = null;
    for (const item of items) {
        const t = Date.parse(item.at);
        if (Number.isNaN(t)) continue;
        if (oldest === null || t < oldest) oldest = t;
    }
    return oldest;
}

const grouped = (n: number): string => n.toLocaleString('en-GB');

const WAITING_ROWS = ['first', 'second', 'third', 'fourth'] as const;

/** A row not yet answered for, at an owed row's height, so the answer takes its place. */
function WaitingRow() {
    const bar = 'relative block overflow-hidden rounded-md bg-well';
    const sweep = <span className="absolute inset-y-0 left-0 w-1/3 bg-linear-to-r from-transparent via-line to-transparent animate-sweep" />;
    return (
        <div aria-hidden="true" data-testid="needs-page-waiting" className="flex items-center gap-3.5 min-h-14 px-[18px] py-[10px]">
            <span className="size-[26px] flex-none rounded-[7px] bg-well" />
            <span className="flex flex-col gap-[7px] min-w-0 flex-1">
                <span className={`${bar} h-2 w-1/4`}>{sweep}</span>
                <span className={`${bar} h-3 w-3/5`}>{sweep}</span>
            </span>
        </div>
    );
}

const DAY_WORDS = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY_LONG = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The week as a quiet grey strip: owed work held, by the day it was raised. Drawn only where the held rows are the whole. */
function RaisedStrip({ items, now }: { items: readonly OwedItem[]; now: number }) {
    const days = raisedByDay(items, now);
    const peak = Math.max(1, ...days.map((d) => d.count));
    const said = days.map((d, i) => `${i === 6 ? 'today' : DAY_LONG.format(d.day)} ${d.count}`).join(', ');
    return (
        <div data-testid="needs-page-week" className="flex items-end gap-4 px-1">
            <MonoLabel size="xs" tone="mute" className="pb-[18px]">Raised this week</MonoLabel>
            <div role="img" aria-label={`Owed work raised this week, by day: ${said}`} className="flex flex-1 items-end gap-2 sm:gap-3">
                {days.map((d, i) => (
                    <div key={d.day} className="flex min-w-0 flex-1 flex-col items-center gap-1.5" aria-hidden="true">
                        <span className="flex h-8 w-full items-end">
                            <span className="block w-full rounded-sm bg-line-strong" style={{ height: d.count === 0 ? '2px' : `${Math.max(12, Math.round((d.count / peak) * 100))}%` }} />
                        </span>
                        <span className="truncate font-mono text-[10.5px] text-faint">{i === 6 ? 'Today' : DAY_WORDS.format(d.day)}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

interface GroupCardProps {
    group: NeedsGroup;
    /** The rows held are the group's whole: its number and See all N are drawn. */
    countable: boolean;
    open: boolean;
    onOpen: (key: string | null) => void;
    renderRow: (item: OwedItem) => React.ReactNode;
    size: number;
    onSize: (n: number) => void;
    note: string | null;
    /** What the open kind's pages go back to page 1 on besides its opening: the search, which keeps the kind open. */
    search: string;
}

/**
 * One kind's card: its name in the accent, its number plain, its three most urgent rows; See all opens it paged. The number,
 * See all N and the Pager's total count what the group holds (a fold's every notice); the pages walk its rows.
 */
function GroupCard({ group, countable, open, onOpen, renderRow, size, onSize, note, search }: GroupCardProps) {
    const headRef = useRef<HTMLHeadingElement>(null);
    // See all and Show fewer each take themselves away: the keyboard's place goes to the other, never to <body>.
    const allRef = useRef<HTMLElement>(null);
    const fewerRef = useRef<HTMLElement>(null);
    const focusNextRef = useRef<'all' | 'fewer' | null>(null);
    useEffect(() => {
        const next = focusNextRef.current;
        focusNextRef.current = null;
        if (next === 'fewer') fewerRef.current?.focus();
        else if (next === 'all') allRef.current?.focus();
    }, [open]);
    // A search narrows the open kind in place, so it starts the kind's pages again: never a later page of the new list.
    const paged = usePagedRows(group.items, size, open ? JSON.stringify([group.key, search]) : null);
    const n = group.count;
    const more = group.items.length > GROUP_PREVIEW;
    const rows = open && more ? paged.rows : group.items.slice(0, GROUP_PREVIEW);
    const noun = group.section === 'owed' ? 'items' : 'notices';
    const nounOne = group.section === 'owed' ? 'item' : 'notice';
    return (
        <div>
            <Panel
                as="section"
                aria-label={group.label}
                data-group={group.key}
                data-open={open && more ? '' : undefined}
                padding="none"
                header={(
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <h3 ref={headRef} id={groupHeadId(group.key)} tabIndex={-1} className="scroll-mt-4 rounded-sm outline-none">
                            <MonoLabel size="lg" tone="accent">{group.label}</MonoLabel>
                        </h3>
                        {countable && <span className="font-mono text-[12px] text-mute" data-testid="needs-group-count">{grouped(n)}</span>}
                        <span className="flex-1" />
                        {note !== null && <MonoLabel size="xs" tone="mute">{note}</MonoLabel>}
                        {open && more && (
                            <ActionButton ref={fewerRef} variant="link" size="sm" aria-expanded onClick={() => { focusNextRef.current = 'all'; onOpen(null); }}>Show fewer</ActionButton>
                        )}
                    </div>
                )}
                footer={more && !open ? (
                    <ActionButton ref={allRef} variant="link" size="sm" aria-expanded={false} onClick={() => { focusNextRef.current = 'fewer'; onOpen(group.key); }} data-testid="needs-group-all">
                        {countable ? `See all ${grouped(n)}` : 'See the rest'}
                    </ActionButton>
                ) : undefined}
            >
                <div role="list" className="divide-y divide-line-2">{rows.map(renderRow)}</div>
            </Panel>
            {open && more && (
                <Pager
                    className="mt-3"
                    page={paged.page}
                    pages={countable ? paged.pages : null}
                    total={countable ? n : null}
                    hasNext={paged.page < paged.pages}
                    unsure={!countable && paged.page >= paged.pages}
                    noun={noun}
                    nounOne={nounOne}
                    onPage={paged.setPage}
                    size={size}
                    onSize={onSize}
                    focusRef={headRef}
                    label={`${group.label} pages`}
                />
            )}
        </div>
    );
}

export default function NeedsYouPage() {
    const feed = useActionRequired();
    const { needsYou, happened, openActionCount, unreadCount, loaded, readFailed, readAgain } = feed;
    const { notifications, markAllRead, markRead, clearableCount, clearRead } = usePersistentNotifications();
    const { openMe, setActiveView } = useNavActions();
    const isClient = useIsClient();
    const fmt = useFormatDate();
    // One clock for every row's age, the header's oldest wait, the age filter and the week: a minute's ticker.
    const now = useNow();
    const [filter, setFilter] = useState<NeedsFilter>('all');
    const [search, setSearch] = useState('');
    const [kind, setKind] = useState<string | null>(null);
    const [age, setAge] = useState<NeedsAge>('any');
    const [openGroup, setOpenGroup] = useState<string | null>(null);
    const [size, setSize] = usePageSize('needs-you');
    // Rows chosen for Mark read, by the feed's key; a row the feed no longer holds simply drops out.
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
    const [marking, setMarking] = useState(false);
    const [markRefusal, setMarkRefusal] = useState<string | null>(null);
    const [clearing, setClearing] = useState(false);
    const [clearNote, setClearNote] = useState<{ words: string; refused: boolean } | null>(null);

    const needsState = needsStateOf(feed, needsYou.length);
    const inboxState: NeedsState = loaded ? 'read' : readFailed ? 'failed' : 'reading';
    const state = filter === 'unread' ? inboxState : needsState;
    // Rows are held but People Ops did not answer: its work is not among them (a floor, never the whole).
    const partial = needsFloorOf(feed, needsYou.length);
    // The server counts more owed rows than the inbox page carried: the page shows the oldest of them.
    const cut = needsState === 'read' && openActionCount > needsYou.length;
    // A number only where the rows held are the whole.
    const owedWhole = needsState === 'read' && !cut && !partial;
    const noticesWhole = inboxState === 'read' && noticesHeldWhole(notifications.length);

    const { owed, notices, owedKinds, shown, total } = useMemo(
        () => needsYouGroups(needsYou, happened, { filter, search, kind, age, now }),
        [needsYou, happened, filter, search, kind, age, now],
    );
    const searching = search.trim() !== '';
    const narrowed = searching || kind !== null || age !== 'any' || filter === 'unread';
    // Needs you, a kind or an age leave the notices out (needsYouGroups): those filters are owed work's alone.
    const noticesOn = filter !== 'needs' && kind === null && age === 'any';

    const held = useMemo(() => [...needsYou, ...happened], [needsYou, happened]);
    // Only the rows the filters show are chosen (a row chosen, then hidden by a search or a filter, is not marked), and a notice
    // the inbox holds as read is not sent again (an unread fold holds read notices too).
    const inView = useMemo(() => new Set([...owed, ...notices].flatMap((g) => g.items.map((i) => i.key))), [owed, notices]);
    const chosenItems = useMemo(() => held.filter((i) => chosen.has(i.key) && inView.has(i.key)), [held, chosen, inView]);
    const chosenUnreadIds = useMemo(() => chosenItems.filter((i) => i.unread).flatMap((i) => i.notificationIds), [chosenItems]);

    // Mark read, Cancel and Clear read each take themselves away (the chosen bar goes; Clear read goes with the last read notice):
    // when the act settles with the keyboard's place fallen to <body>, it goes where the work was. A reader who moved on keeps theirs.
    const afterChoiceRef = useRef<string | null>(null);
    const barShown = chosenItems.length > 0;
    useEffect(() => {
        if (barShown) return;
        const target = afterChoiceRef.current;
        afterChoiceRef.current = null;
        if (target === null) return;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        // The card the first chosen row was in; else the first heading still drawn.
        for (const id of [target, 'needs-owed', 'needs-notices', 'needs-empty']) {
            const el = document.getElementById(id);
            if (el) {
                el.focus();
                return;
            }
        }
    }, [barShown]);
    const refusalRef = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
        if (markRefusal === null) return;
        const active = document.activeElement;
        if (!active || active === document.body) refusalRef.current?.focus();
    }, [markRefusal]);
    const clearButtonRef = useRef<HTMLElement>(null);
    const clearNoteRef = useRef<HTMLParagraphElement>(null);
    const wasClearingRef = useRef(false);
    useEffect(() => {
        const settled = wasClearingRef.current && !clearing;
        wasClearingRef.current = clearing;
        const noteEl = clearNoteRef.current;
        if (!settled || !noteEl) return;
        const active = document.activeElement;
        if (!active || active === document.body || active === clearButtonRef.current) noteEl.focus();
    }, [clearing]);

    const choose = useCallback((key: string, on: boolean) => {
        setMarkRefusal(null);
        setChosen((prev) => {
            const next = new Set(prev);
            if (on) next.add(key);
            else next.delete(key);
            return next;
        });
    }, []);

    const onMarkRead = useCallback(async () => {
        setMarking(true);
        setMarkRefusal(null);
        try {
            // A notice the inbox holds as read is not sent again (an unread fold holds read notices too).
            const readHeld = new Set(notifications.filter((n) => n.readAt).map((n) => n.id));
            await markRead(chosenUnreadIds.filter((id) => !readHeld.has(id)));
            setChosen(new Set());
        } catch (e) {
            afterChoiceRef.current = null;
            setMarkRefusal(refusalWords(e, "Couldn't mark them read. Try again."));
        } finally {
            setMarking(false);
        }
    }, [markRead, chosenUnreadIds, notifications]);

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

    const oldest = oldestAt(needsYou);
    const meta = needsState === 'read'
        ? [
            openActionCount === 0 ? 'Nothing waiting' : partial ? `At least ${openActionCount} waiting` : `${openActionCount} waiting`,
            inboxState === 'read' && unreadCount > 0 ? `${unreadCount} unread` : null,
            oldest !== null ? `Oldest waiting ${ageWords(Math.max(0, now - oldest))}` : null,
        ].filter(Boolean).join(' · ')
        : needsState === 'failed' ? 'Not counted' : undefined;

    const renderRow = (item: OwedItem) => {
        const shared = {
            title: item.title,
            detail: item.classified ? <span {...CLASSIFIED_MARK}>{item.detail}</span> : item.detail,
            at: item.at,
            now,
            prefs: fmt.prefs,
            onOpen: item.open,
            tile: tileOf(item.category),
            // Who is speaking (EAM · MYRSI · RELEASE), first on the row's kind line.
            voice: item.voice,
        };
        // Owed work is never removed from here: it clears when somebody does it.
        const row = item.kind === 'action'
            ? <OwedRow {...shared} kind="action" others={item.others} cta={{ label: ctaWordOf(item.category), hot: item.critical === true }} />
            : item.kind === 'resolved'
                ? <OwedRow {...shared} onDelete={item.remove} kind="resolved" resolvedBy={item.resolvedBy ?? { name: 'Somebody' }} />
                : <OwedRow {...shared} onDelete={item.remove} kind="fyi" grouped={item.grouped} folded={item.folded?.map((r) => ({ key: r.key, title: r.title, at: r.at, unread: r.unread, onOpen: r.open }))} />;
        // Only a row the inbox holds can be marked read: a computed row has no notice behind it.
        const choosable = item.notificationIds.length > 0;
        return (
            <div key={item.key} role="listitem" className="flex items-stretch" data-row={item.key}>
                {choosable ? (
                    <label className="flex w-11 flex-none cursor-pointer items-center justify-end pl-2" data-choose="">
                        <input
                            type="checkbox"
                            checked={chosen.has(item.key)}
                            onChange={(e) => choose(item.key, e.target.checked)}
                            aria-label={`Choose ${item.title}`}
                            className="size-4 cursor-pointer accent-accent"
                        />
                    </label>
                ) : <span aria-hidden="true" className="w-11 flex-none" />}
                <div className="min-w-0 flex-1">{row}</div>
            </div>
        );
    };

    const owedNote = (g: NeedsGroup): string | null => {
        const first = oldestAt(g.items);
        return first === null ? null : `Oldest ${ageWords(Math.max(0, now - first))}`;
    };
    const noticeNote = (g: NeedsGroup): string | null => {
        if (g.done) return 'Latest only';
        return g.unread > 0 && noticesWhole ? `${grouped(g.unread)} unread` : null;
    };

    /** Where the keyboard goes once the chosen bar is gone: the card the first chosen row (in the page's order) was in. */
    const landingOfChoice = (): string => {
        const g = [...owed, ...notices].find((x) => x.items.some((i) => chosen.has(i.key)));
        return g ? groupHeadId(g.key) : '';
    };

    const card = (g: NeedsGroup, countable: boolean, note: string | null) => (
        <GroupCard
            key={g.key}
            group={g}
            countable={countable}
            open={openGroup === g.key}
            onOpen={setOpenGroup}
            renderRow={renderRow}
            size={size}
            onSize={setSize}
            note={note}
            search={search}
        />
    );

    // The groups drawn as the header's sections, a jump to each card (its heading takes the focus). Owed kinds carry their number
    // only where owed work is whole; a hairline before the notices.
    const sections: ModuleSection[] = [...owed, ...notices].map((g, i) => ({
        key: g.key,
        label: g.label,
        icon: iconOfKind(g.kind),
        count: g.section === 'owed' && owedWhole ? g.count : null,
        purpose: g.section === 'owed' ? 'Owed work' : g.done ? 'The latest done' : 'Notices',
        startsGroup: i === owed.length && i > 0,
        onSelect: () => {
            // After the sheet (if it was the way here) has closed and handed its focus back.
            window.setTimeout(() => {
                const head = document.getElementById(groupHeadId(g.key));
                head?.scrollIntoView?.({ block: 'start' });
                head?.focus({ preventScroll: true });
            }, 0);
        },
    }));

    const actions = (
        <>
            {inboxState === 'read' && unreadCount > 0 && (
                <ActionButton variant="ghost" size="sm" onClick={() => { void markAllRead(); }}>Mark all read</ActionButton>
            )}
            <ActionButton
                variant="link"
                size="sm"
                href={isClient ? WHAT_REACHES_ME_CLIENT_HREF : WHAT_REACHES_ME_HREF}
                onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
                    e.preventDefault();
                    if (isClient) setActiveView('profile');
                    else openMe('settings');
                }}
            >
                What reaches me
            </ActionButton>
        </>
    );

    const caughtUp = needsState === 'read' && openActionCount === 0 && needsYou.length === 0 && filter !== 'unread';
    const owedSection = filter !== 'unread' || owed.length > 0;
    const showWeek = owedWhole && needsYou.length > 0 && filter === 'all' && !narrowed;

    return (
        <div className="h-full flex flex-col overflow-hidden" data-testid="needs-you-page">
            <ModuleHeader
                icon="fa-bell-concierge"
                title="Needs you"
                badge={needsState === 'read' && openActionCount > 0
                    ? <Chip tone="accent" size="sm" data-testid="needs-page-count">{partial ? `${openActionCount}+` : String(openActionCount)}</Chip>
                    : undefined}
                meta={meta}
                actions={actions}
                sections={state === 'read' ? sections : []}
                sectionsLabel="Needs you"
            />
            <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
                <div className="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8">
                    <FilterBar
                        label="Filter what needs you"
                        search={{ value: search, onChange: setSearch, placeholder: 'Search titles' }}
                        facets={[
                            ...(owedKinds.length > 0 ? [{
                                key: 'kind',
                                name: 'Kind',
                                value: kind,
                                options: owedKinds.map((k) => ({ value: k.key, label: k.label, count: owedWhole ? k.held : null })),
                                onChange: (v: string | null) => { setKind(v); setOpenGroup(null); },
                            }] : []),
                            {
                                key: 'age',
                                name: 'Age',
                                value: age === 'any' ? null : age,
                                anyLabel: 'Any time',
                                options: (Object.keys(AGE_LABELS) as Exclude<NeedsAge, 'any'>[]).map((a) => ({ value: a, label: AGE_LABELS[a] })),
                                onChange: (v: string | null) => { setAge((v ?? 'any') as NeedsAge); setOpenGroup(null); },
                            },
                        ]}
                        quick={{
                            label: 'Show',
                            value: filter,
                            defaultValue: 'all',
                            onChange: (key) => { setFilter(key as NeedsFilter); setOpenGroup(null); },
                            options: [
                                { key: 'all', label: 'All', count: null },
                                { key: 'needs', label: 'Needs you', count: needsState === 'read' && !partial ? openActionCount : null },
                                { key: 'unread', label: 'Unread', count: inboxState === 'read' ? unreadCount : null },
                            ],
                        }}
                        count={state === 'read' && narrowed ? { shown, total, noun: 'items', nounOne: 'item' } : undefined}
                        onClearAll={() => { setFilter('all'); setSearch(''); setKind(null); setAge('any'); setOpenGroup(null); }}
                    />

                    {state === 'failed' && (
                        <Banner tone="warn" variant="boxed"
                            title={"Couldn't read what needs you."}
                            action={<ActionButton variant="ghost" size="sm" onClick={readAgain}>Try again</ActionButton>} />
                    )}
                    {partial && filter !== 'unread' && (
                        <Banner tone="warn" variant="boxed" role="status"
                            title={"People Ops didn't answer, so its work isn't listed."}
                            action={<ActionButton variant="ghost" size="sm" onClick={readAgain}>Try again</ActionButton>} />
                    )}

                    {inboxState === 'reading' ? (
                        <Panel as="section" padding="none" aria-label="Reading what needs you">
                            <div role="status" aria-label="Reading what needs you" className="divide-y divide-line-2">
                                {WAITING_ROWS.map((key) => <WaitingRow key={key} />)}
                            </div>
                        </Panel>
                    ) : (
                        <>
                            {owedSection && (
                                <section aria-labelledby="needs-owed" className="space-y-3" data-section="owed">
                                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1">
                                        <h2 id="needs-owed" tabIndex={-1} className="rounded-sm text-[15px] font-semibold text-ink outline-none">Owed work</h2>
                                        <span className="flex-1" />
                                        {owed.length > 0 && <MonoLabel size="xs" tone="mute">Most urgent first</MonoLabel>}
                                    </div>
                                    {showWeek && <RaisedStrip items={needsYou} now={now} />}
                                    {cut && !narrowed && (
                                        <p className="px-1 text-[12.5px] text-mute" data-testid="needs-page-cut">
                                            {`Showing the oldest ${grouped(needsYou.length)} of ${grouped(openActionCount)}.`}
                                        </p>
                                    )}
                                    {caughtUp ? (
                                        <Panel padding="lg" data-testid="needs-page-caught-up">
                                            <div className="flex flex-col items-center gap-1.5 py-4 text-center">
                                                <i className="fa-solid fa-check text-[15px] text-mute" aria-hidden="true" />
                                                <p className="text-[13.5px] font-medium text-ink">All caught up</p>
                                                <p className="text-[13px] text-mute">Nothing is waiting on you.</p>
                                            </div>
                                        </Panel>
                                    ) : owed.length === 0 && state === 'read' ? (
                                        <p className="px-1 text-[13px] text-mute" data-testid="needs-page-nothing-owed">
                                            {narrowed ? 'No owed work matches these filters.' : 'Nothing is waiting on you.'}
                                        </p>
                                    ) : (
                                        owed.map((g) => card(g, owedWhole, owedNote(g)))
                                    )}
                                </section>
                            )}

                            {/* A clear that takes the last notices keeps the heading and says what it did. */}
                            {(notices.length > 0 || (noticesOn && (clearing || clearNote !== null))) && (
                                <section aria-labelledby="needs-notices" className="space-y-3" data-section="notices">
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
                                        <h2 id="needs-notices" tabIndex={-1} className="rounded-sm text-[15px] font-semibold text-ink outline-none">Notices</h2>
                                        <span className="flex-1" />
                                        {notices.length > 0 && <MonoLabel size="xs" tone="mute">Unread first</MonoLabel>}
                                        {/* Clear read takes read notices alone: never owed work, never a done row. */}
                                        {clearableCount > 0 && (
                                            <ActionButton ref={clearButtonRef} variant="link" size="sm" loading={clearing} onClick={() => { void onClearRead(); }} data-testid="needs-clear-read">
                                                Clear read
                                            </ActionButton>
                                        )}
                                    </div>
                                    {clearNote !== null && (
                                        <p
                                            ref={clearNoteRef}
                                            tabIndex={-1}
                                            role={clearNote.refused ? 'alert' : 'status'}
                                            className={`mx-1 rounded-sm text-[12.5px] ${KIT_FOCUS} ${clearNote.refused ? 'text-risk' : 'text-ink-2'}`}
                                        >
                                            {clearNote.words}
                                        </p>
                                    )}
                                    {notices.map((g) => card(g, !g.done && noticesWhole, noticeNote(g)))}
                                </section>
                            )}

                            {owed.length === 0 && notices.length === 0 && !caughtUp && state === 'read' && narrowed && filter === 'unread' && (
                                <p id="needs-empty" tabIndex={-1} className="py-8 text-center text-[13px] text-mute outline-none" data-testid="needs-page-empty">
                                    {/* One source for unread, the server's count the tab shows; none held is not "nothing" while it counts some. */}
                                    {searching ? 'Nothing here matches that search.'
                                        : unreadCount > 0 ? `${grouped(unreadCount)} unread past what this page holds.` : 'Nothing unread.'}
                                </p>
                            )}
                        </>
                    )}

                    {chosenItems.length > 0 && (
                        <Panel
                            as="div"
                            role="region"
                            aria-label="Chosen rows"
                            padding="sm"
                            className="sticky bottom-[max(0.75rem,var(--bar-inset-bottom))] z-10 shadow-lg"
                            data-testid="needs-chosen"
                        >
                            <div className="flex flex-wrap items-center gap-3">
                                <span className="text-[13px] text-ink-2">{`${grouped(chosenItems.length)} chosen`}</span>
                                <span className="flex-1" />
                                {chosenUnreadIds.length > 0 && (
                                    <ActionButton variant="primary" size="sm" loading={marking} onClick={() => { afterChoiceRef.current = landingOfChoice(); void onMarkRead(); }}>Mark read</ActionButton>
                                )}
                                <ActionButton variant="ghost" size="sm" onClick={() => { afterChoiceRef.current = landingOfChoice(); setChosen(new Set()); setMarkRefusal(null); }}>Cancel</ActionButton>
                            </div>
                            {markRefusal !== null && <p ref={refusalRef} tabIndex={-1} role="alert" className={`mt-2 rounded-sm text-[12.5px] text-risk ${KIT_FOCUS}`}>{markRefusal}</p>}
                        </Panel>
                    )}

                    {/* always, empty or not. */}
                    <p className="text-[12px] leading-[1.4] text-mute">{NOTIFICATION_POINTER_LINE}</p>
                </div>
            </div>
        </div>
    );
}
