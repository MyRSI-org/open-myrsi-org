import React, { useEffect, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Banner, FigureCard, MemberChip, PageBar, SkeletonRows, type CursorPages } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import CursorPager from '../../shared/CursorPager';
import Popover from '../../shared/ui/surface/Popover';
import { MENU_ITEM } from '../../shared/ui/surface/ModuleHeader';
import { cx } from '../../shared/ui/surface/cx';
import { formatOpDateTimeWithZone, fromZonedDatetimeValue, toZonedDatetimeValue } from '../../../lib/time';
import { eventCalendarFile, eventCalendarFileName } from '../../../lib/opCalendarFile';
import { EVENT_ANSWERS, type EventAnswer, type EventWeekAfter, type OrgEventDetail } from '../../../lib/events';
import { isClientTier } from '../../../lib/clientTier';
import { canOpenView, type ViewGateContext } from '../../../lib/viewGates';
import { announceEventsChanged, useEventActs, useEventDetail } from '../../../hooks/useEvents';
import { usePendingAct } from '../../shared/ui/surface/usePendingAct';
import { saveCalendarFile } from '../operations/shell/addToCalendar';
import CouldntLoad from '../operations/CouldntLoad';
import EventFields, { type EventDraft } from './EventFields';
import { ANSWER_WORDS, AUDIENCE_WORDS, countWords, errWords, eventLink } from './eventsModel';
import { holdDrawnRelation } from '../../../lib/support/drawnRelation';
import { READER_DRAWN_TIE } from '../../../lib/support/screenReach';

/** The viewer's answer is one row: a second press waits for the first, and a refusal takes back what waited on it. */
const ANSWER_KEY = 'answer';

/** Said where the event would be when the read's ONE 404 answered. */
export const EVENT_MISSING = "This event isn't here, or it is outside what you can see.";

/**
 * v16 Events EB: an event's page (`?view=event-detail&event=<uuid>`). Going, Maybe, Can't (the same word again takes the
 * answer back); the tiles GOING, MAYBE and NO REPLY NOT COUNTED through FigureCard, a count the server could not take reading
 * Unavailable; the names going as MemberChips; a Can't is the giver's alone (the server never counts or names one). Add to
 * calendar gives a file (lib/opCalendarFile.ts eventCalendarFile). More: Change and Cancel, only for whoever the server says
 * may (the author or operations:manage) and never on a cancelled event.
 */
export default function EventPage({ eventId }: { eventId: string }) {
    const { openOperations } = useNavActions();
    const { read, retry, going } = useEventDetail(eventId);
    // The event is drawn while its read is on screen; a report's picture records it only then (loading, a miss and a
    // failed read draw no event).
    const drawn = read.status === 'ready';
    useEffect(() => (drawn ? holdDrawnRelation('event', eventId, { tie: READER_DRAWN_TIE, reads: [] }) : undefined), [eventId, drawn]);
    const crumbsTo = [
        { label: 'Operations', onClick: () => openOperations(null), hideNarrow: true },
        { label: 'Events', onClick: () => openOperations('events') },
    ];
    if (read.status !== 'ready') {
        return (
            <div className="h-full flex flex-col min-h-0 bg-ground" data-testid="event-page">
                <PageBar icon="fa-calendar-day" crumbs={[...crumbsTo, { label: 'Event' }]} />
                <div className="px-4 py-6 md:px-8">
                    {read.status === 'loading' && <SkeletonRows rows={4} bar="h-11 rounded-[8px]" label="Loading the event" delay={SKELETON_DELAY_MS} data-testid="event-loading" />}
                    {read.status === 'missing' && <p className="text-[14px] text-ink-2" data-testid="event-missing">{EVENT_MISSING}</p>}
                    {read.status === 'error' && <CouldntLoad what="the event" onRetry={retry} data-testid="event-unavailable" />}
                </div>
            </div>
        );
    }
    return <EventLoaded detail={read.detail} crumbsTo={crumbsTo} retry={retry} going={going} />;
}

function EventLoaded({ detail, crumbsTo, retry, going }: {
    detail: OrgEventDetail;
    crumbsTo: Array<{ label: string; onClick: () => void; hideNarrow?: boolean }>;
    retry: () => void;
    /** The names going on the kit Pager (page 1 is `detail.goingIds`). */
    going: CursorPages<number>;
}) {
    const { hasPermission } = useAuth();
    const { units = [] } = useData() as unknown as { units?: Array<{ id: number; name: string }> };
    const { addToast, confirm } = useNotification();
    const fmt = useFormatDate();
    const { answer, cancel, change } = useEventActs();
    const ev = detail.event;
    // The word lights the moment it is pressed (the same word again goes dark; the server's take-back) and holds until the
    // read after the write lands (a new `detail.event`); a second press waits for the first and is read against the lit word;
    // a refusal puts the answer back and says the server's words under the three.
    const { act: answerAct, shown: shownAnswer, refusals: answerRefusals } = usePendingAct<EventAnswer | null>({
        slice: detail.event,
        send: (_action, payload) => answer(String(payload.eventId), payload.answer as EventAnswer),
    });
    const myAnswer = shownAnswer(ANSWER_KEY, ev.myAnswer);
    const answerRefused = answerRefusals.get(ANSWER_KEY) ?? null;
    const [editing, setEditing] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);
    // A new page of the names going takes the focus at their heading (the kit Pager's focusRef).
    const goingHeadRef = useRef<HTMLHeadingElement | null>(null);
    const cancelled = ev.cancelledAt !== null;
    const whoFor = ev.audience === 'unit' ? units.find((u) => u.id === ev.unitId)?.name ?? AUDIENCE_WORDS.unit : AUDIENCE_WORDS[ev.audience];

    const give = (word: EventAnswer) => {
        void answerAct({ key: ANSWER_KEY, paint: myAnswer === word ? null : word, action: 'event:answer', payload: { eventId: ev.id, answer: word }, reconcile: announceEventsChanged });
    };
    const doCancel = async () => {
        setMoreOpen(false);
        const ok = await confirm({ title: 'Cancel this event?', message: 'Those who said Going or Maybe are told. It stays under Cancelled.', confirmText: 'Cancel the event', cancelText: 'Keep it', variant: 'danger' });
        if (!ok) return;
        try {
            await cancel(ev.id);
            addToast('Event cancelled.', null, '', { variant: 'success' });
        } catch (err) {
            addToast(errWords(err), null, '', { variant: 'error' });
        }
    };
    const addToCalendar = () => {
        const link = new URL(eventLink(ev.id), `${window.location.origin}/`).href;
        if (!saveCalendarFile(eventCalendarFile(ev, link, Date.now()), eventCalendarFileName(ev.title))) addToast("There's no time on this event to add.", null, '', { variant: 'warning' });
    };

    return (
        <div className="h-full flex flex-col min-h-0 bg-ground" data-testid="event-page">
            <PageBar
                icon="fa-calendar-day"
                crumbs={[...crumbsTo, { label: ev.title }]}
                actions={<>
                    {!cancelled && (
                        <ActionButton variant="ghost" size="sm" icon={<i className="fa-regular fa-calendar-plus" />} onClick={addToCalendar} data-testid="event-calendar">
                            Add to calendar
                        </ActionButton>
                    )}
                    {detail.mayChange && !cancelled && (
                        <Popover
                            role="menu"
                            label="More"
                            placement="bottom-end"
                            open={moreOpen}
                            onOpenChange={setMoreOpen}
                            trigger={(p) => (
                                <button type="button" {...p} data-testid="event-more"
                                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-line bg-ghost px-3 text-[12.5px] font-medium text-ink-2 hover:border-line-strong hover:text-ink md:min-h-8 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                                    <i aria-hidden="true" className="fa-solid fa-ellipsis text-[11px]" />
                                    More
                                </button>
                            )}
                        >
                            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { setMoreOpen(false); setEditing(true); }} data-testid="event-change">
                                <i aria-hidden="true" className="fa-solid fa-pen w-3.5 text-[11px] text-dim" />Change
                            </button>
                            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => void doCancel()} data-testid="event-cancel">
                                <i aria-hidden="true" className="fa-solid fa-ban w-3.5 text-[11px] text-dim" />Cancel
                            </button>
                        </Popover>
                    )}
                </>}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-4 py-6 md:px-8">
                    {cancelled && (
                        <Banner tone="risk" variant="boxed" data-testid="event-cancelled" role="status"
                            title="Cancelled" />
                    )}
                    <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-[max-content_minmax(0,1fr)]">
                        <dt className="text-mute">When</dt>
                        <dd className="font-mono tabular-nums text-ink" data-testid="event-when-words">{formatOpDateTimeWithZone(ev.startsAt, fmt.prefs)}</dd>
                        <dt className="text-mute">Where</dt>
                        <dd className="text-ink">{ev.placeLabel ?? ''}</dd>
                        <dt className="text-mute">Who for</dt>
                        <dd className="text-ink" data-testid="event-for">{whoFor}{ev.onPublicPage ? ' · on our public page' : ''}</dd>
                        {ev.postedBy !== null && <>
                            <dt className="text-mute">Posted by</dt>
                            <dd><MemberChip userId={ev.postedBy} density="inline" /></dd>
                        </>}
                    </dl>

                    {editing && !cancelled && detail.mayChange && (
                        <ChangeForm ev={detail.event} canPublic={hasPermission('admin:config:branding') && ev.audience !== 'unit'} canPickPlace={hasPermission('org:places:view')}
                            onDone={() => setEditing(false)} change={change} />
                    )}

                    {detail.answersOpen && (
                        <div role="group" aria-label="Your answer" className="flex flex-wrap gap-2" data-testid="event-answers">
                            {EVENT_ANSWERS.map((w) => {
                                const on = myAnswer === w;
                                return (
                                    <button key={w} type="button" aria-pressed={on} onClick={() => give(w)}
                                        className={cx('inline-flex min-h-11 min-w-[88px] items-center justify-center gap-2 rounded-lg border px-4 text-[13.5px] font-semibold transition-colors md:min-h-10',
                                            on ? 'border-accent-line bg-accent-soft text-accent' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink',
                                            'focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line')}
                                        data-testid={`event-answer-${w}`}>
                                        {on && <i aria-hidden="true" className="fa-solid fa-check text-[11px]" />}
                                        {ANSWER_WORDS[w]}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    {answerRefused && !cancelled && <p role="alert" className="text-[12.5px] text-risk" data-testid="event-answer-refused">{answerRefused}</p>}
                    {!detail.answersOpen && !cancelled && (
                        <p className="text-[12.5px] text-mute" data-testid="event-answers-closed">
                            {myAnswer ? `Answers are closed. You said ${ANSWER_WORDS[myAnswer]}.` : 'Answers are closed.'}
                        </p>
                    )}

                    {ev.kind === 'patch_day' && detail.weekAfter && <WeekAfter figures={detail.weekAfter} />}

                    <div className="grid grid-cols-3 gap-3" data-testid="event-tiles">
                        <Tally label="Going" n={detail.going} tone="ok" testId="event-going" />
                        <Tally label="Maybe" n={detail.maybe} tone="warn" testId="event-maybe" />
                        <FigureCard label="No reply" figure={<span className="block text-[13.5px] font-semibold leading-[34px] text-faint">Not counted</span>} data-testid="event-noreply" />
                    </div>

                    <section aria-labelledby="event-going-head" className="flex flex-col gap-3" data-testid="event-going-names">
                        <h2 id="event-going-head" ref={goingHeadRef} className="text-[13px] font-semibold text-accent">Who is going</h2>
                        {detail.goingIds === null ? (
                            <CouldntLoad what="the names going" onRetry={retry} data-testid="event-names-unavailable" />
                        ) : detail.goingIds.length === 0 ? (
                            <p className="text-[12.5px] text-mute" data-testid="event-names-none">Nobody yet.</p>
                        ) : (
                            <ul key={going.page} className="flex flex-wrap gap-2">
                                {going.rows.map((id) => <li key={id}><MemberChip userId={id} density="inline" /></li>)}
                            </ul>
                        )}
                        {detail.goingIds !== null && going.status === 'error' && <CouldntLoad what="more names" onRetry={going.retry} data-testid="event-names-more-unavailable" />}
                        {detail.goingIds !== null && <CursorPager pages={going} noun="names" nounOne="name" words="pages" label="Pages of names going" focusRef={goingHeadRef} />}
                    </section>
                </div>
            </div>
        </div>
    );
}

/**
 * The week after a taken patch day: two counts every reader of the page sees (the lines the era zeroed, the levels back at level
 * now) and the rebuild list's link only for whoever may open it (Logistics › Below level's own gate: kit on qm:view, commodities on
 * warehouse:view, each with its store on). A count the server could not take reads Unavailable.
 */
function WeekAfter({ figures }: { figures: EventWeekAfter }) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { setActiveView } = useNavActions();
    const features = orgMeta?.features as ViewGateContext['features'];
    // Government is not read by the list's gate.
    const mayOpenList = canOpenView('logistics-short', { hasPermission, isClient: isClientTier(currentUser, orgMeta), features, governmentsEnabled: false });
    return (
        <section aria-labelledby="event-week-after-head" className="flex flex-col gap-3" data-testid="event-week-after">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h2 id="event-week-after-head" className="text-[13px] font-semibold text-accent">The week after</h2>
                {mayOpenList && (
                    <ActionButton variant="link" size="sm" onClick={() => setActiveView('logistics-short')} data-testid="event-rebuild-list">
                        Open the rebuild list
                    </ActionButton>
                )}
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Tally label="Zeroed by the era" n={figures.zeroed} tone="warn" testId="event-week-zeroed" />
                <Tally label="Back at level" n={figures.backAtLevel} tone="ok" testId="event-week-back" />
            </div>
        </section>
    );
}

/** A head count, or Unavailable in words when the server could not take it (never 0). */
function Tally({ label, n, tone, testId }: { label: string; n: number | null; tone: 'ok' | 'warn'; testId: string }) {
    return n === null
        ? <FigureCard label={label} figure={<span className="block text-[13.5px] font-semibold leading-[34px] text-faint">{countWords(null)}</span>} data-testid={testId} />
        : <FigureCard label={label} count={n} tone={tone} data-testid={testId} />;
}

/** Change (1b's fields less the audience): only what moved is sent, so an unchanged start is never re-judged. */
function ChangeForm({ ev, canPublic, canPickPlace, onDone, change }: {
    ev: OrgEventDetail['event'];
    canPublic: boolean;
    canPickPlace: boolean;
    onDone: () => void;
    change: ReturnType<typeof useEventActs>['change'];
}) {
    const fmt = useFormatDate();
    const { addToast } = useNotification();
    const [draft, setDraft] = useState<EventDraft>(() => ({
        title: ev.title, when: toZonedDatetimeValue(ev.startsAt, fmt.prefs), place: ev.placeLabel ?? '', onPublicPage: ev.onPublicPage,
    }));
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        const startsAt = fromZonedDatetimeValue(draft.when, fmt.prefs);
        const title = draft.title.trim();
        const place = draft.place.trim();
        if (!title || !place || !startsAt) {
            setRefusal('Say what it is, when and where.');
            return;
        }
        const patch = {
            ...(title !== ev.title ? { title } : {}),
            ...(Date.parse(startsAt) !== Date.parse(ev.startsAt) ? { startsAt } : {}),
            ...(place !== (ev.placeLabel ?? '') ? { placeLabel: place } : {}),
            ...(canPublic && draft.onPublicPage !== ev.onPublicPage ? { onPublicPage: draft.onPublicPage } : {}),
        };
        if (Object.keys(patch).length === 0) {
            onDone();
            return;
        }
        setBusy(true);
        setRefusal(null);
        try {
            await change({ eventId: ev.id, ...patch });
            addToast('Event changed.', null, '', { variant: 'success' });
            onDone();
        } catch (err) {
            setRefusal(errWords(err));
            setBusy(false);
        }
    };
    return (
        <form onSubmit={save} noValidate aria-label="Change the event" className="flex flex-col gap-4 rounded-[11px] border border-line bg-panel px-5 py-4" data-testid="event-change-form">
            <h2 className="text-[13px] font-semibold text-accent">Change the event</h2>
            <EventFields draft={draft} onDraft={setDraft} canPickPlace={canPickPlace} showPublic={canPublic} />
            {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="event-change-refusal">{refusal}</p>}
            <div className="flex flex-wrap items-center gap-3">
                <ActionButton type="submit" loading={busy} data-testid="event-change-save">Save</ActionButton>
                <ActionButton type="button" variant="ghost" onClick={onDone}>Keep it as it was</ActionButton>
            </div>
        </form>
    );
}
