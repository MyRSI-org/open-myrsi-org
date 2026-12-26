/**
 * v16 Events EB: the Events tab's list and an event's page, read lazily (only while the tab or the page is on screen: a hook
 * mounts with its screen), and the four acts. Every write is followed by a re-read: the act announces EVENTS_CHANGED and each
 * mounted list and page re-reads itself in place. So does `event_update` (DataCoreContext relays it as
 * `app:realtime:event-refresh` to an operations:view holder, with the signal's `eventId` when it carried a well-formed one):
 * every list and the calendar on any signal, an event's page only on its own id or a signal that names none. The id only
 * chooses who reads again; the read decides what anyone sees. A read that fails, or does not land its shape, is an error,
 * never an empty list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../services/apiService';
import { useData } from '../contexts/DataContext';
import { useCursorPages, type CursorPages } from '../components/shared/ui/surface/useCursorPages';
import { useRecordPages } from '../components/shared/recordPages';
import type { AlliedEventRow, EventAnswer, EventAudience, EventListFilter, OrgEventDetail, OrgEventRow } from '../lib/events';
import { EVENTS_MONTH_CAP } from '../lib/events';
import {
    eventDetailQuery, eventsMonthQuery, eventsQuery, landAnswerResult, landEventDetail, landEventList, landEventRow, landPostResult, type DiscordOutcome,
} from '../components/views/events/eventsModel';

/** DataCoreContext's relay of `event_update`. */
export const EVENT_REFRESH = 'app:realtime:event-refresh';
/** This tab's own writes: every list and page on screen re-reads. */
export const EVENTS_CHANGED = 'app:events:changed';

const announceChanged = (): void => { window.dispatchEvent(new CustomEvent(EVENTS_CHANGED)); };
/** This tab wrote: every list and page on screen re-reads (an answer's page says it after the write settles, `usePendingAct`). */
export const announceEventsChanged = announceChanged;

/** The event a relayed signal names, or null when it names none (a coalesced call, or a signal without a well-formed id). */
function signalledEventId(e: Event): string | null {
    const id = (e as CustomEvent<{ eventId?: unknown } | undefined>).detail?.eventId;
    return typeof id === 'string' ? id.toLowerCase() : null;
}

/** Hears a write from this tab or a signal from the server, and re-reads. `onlyEvent`: a signal naming another event is not heard. */
function useEventsHeard(onHear: () => void, onlyEvent?: string): void {
    const ref = useRef(onHear);
    useEffect(() => { ref.current = onHear; });
    const only = onlyEvent?.toLowerCase();
    useEffect(() => {
        const hear = (e: Event) => {
            const named = e.type === EVENT_REFRESH ? signalledEventId(e) : null;
            if (only !== undefined && named !== null && named !== only) return;
            ref.current();
        };
        window.addEventListener(EVENT_REFRESH, hear);
        window.addEventListener(EVENTS_CHANGED, hear);
        return () => {
            window.removeEventListener(EVENT_REFRESH, hear);
            window.removeEventListener(EVENTS_CHANGED, hear);
        };
    }, [only]);
}

export interface EventList {
    pages: CursorPages<OrgEventRow>;
    /** "From allies" from the first Upcoming page: the rows, null (could not be read), undefined (no section). */
    allied: AlliedEventRow[] | null | undefined;
}

/** The tab's list under one filter, on the server's cursor (25 a page). */
export function useEventList(filter: EventListFilter): EventList {
    const [allied, setAllied] = useState<{ filter: EventListFilter; rows: AlliedEventRow[] | null | undefined }>({ filter, rows: undefined });
    const load = useCallback(async (cursor: string | null) => {
        const page = landEventList(await apiService.getStateSubset(eventsQuery(filter, cursor)));
        if (!page) throw new Error('events: not the read');
        if (cursor === null) setAllied({ filter, rows: page.allied });
        return { rows: page.rows, next: page.next };
    }, [filter]);
    const pages = useCursorPages<OrgEventRow, string>(load, filter);
    useEventsHeard(() => pages.refresh());
    return { pages, allied: allied.filter === filter && filter === 'upcoming' ? allied.rows : undefined };
}

export type MonthEventsRead =
    | { status: 'loading' }
    /** `capped`: a month answered its 200, so the calendar may not show every event in it. */
    | { status: 'ready'; rows: OrgEventRow[]; capped: boolean }
    | { status: 'error' };

/**
 * The calendar's events: the month read for each UTC month the page touches (eventsModel monthsBetween), merged soonest first.
 * Read only while the calendar is on screen (`enabled`); a re-read keeps the rows on screen until it lands; a month that fails
 * or does not land its shape fails the lot (the calendar says so, never a quiet month).
 */
export function useMonthEvents(months: readonly string[], enabled: boolean): { read: MonthEventsRead; retry: () => void } {
    const key = months.join(',');
    const [state, setState] = useState<{ key: string; read: MonthEventsRead }>({ key: '', read: { status: 'loading' } });
    const [nonce, setNonce] = useState(0);
    const gen = useRef(0);
    useEffect(() => {
        if (!enabled || key === '') return;
        const mine = ++gen.current;
        // A read that throws as it is asked is a failed read too, never an effect that breaks the calendar.
        Promise.resolve().then(() => Promise.all(key.split(',').map((m) => apiService.getStateSubset(eventsMonthQuery(m))))).then(
            (raws: unknown[]) => {
                if (gen.current !== mine) return;
                const byId = new Map<string, OrgEventRow>();
                let capped = false;
                for (const raw of raws) {
                    const page = landEventList(raw);
                    if (!page) {
                        setState({ key, read: { status: 'error' } });
                        return;
                    }
                    if (page.rows.length >= EVENTS_MONTH_CAP) capped = true;
                    for (const row of page.rows) if (row.cancelledAt === null) byId.set(row.id, row);
                }
                const rows = [...byId.values()].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
                setState({ key, read: { status: 'ready', rows, capped } });
            },
            () => { if (gen.current === mine) setState({ key, read: { status: 'error' } }); },
        );
    }, [key, enabled, nonce]);
    const retry = useCallback(() => setNonce((n) => n + 1), []);
    useEventsHeard(retry);
    return { read: enabled && state.key === key ? state.read : { status: 'loading' }, retry };
}

export type EventDetailRead =
    | { status: 'loading' }
    | { status: 'ready'; detail: OrgEventDetail }
    /** The read's ONE 404: missing, another org's, or a unit's event the viewer is not under. */
    | { status: 'missing' }
    | { status: 'error' };

/**
 * One event's page. A re-read keeps the page on screen until it lands; `going` pages the names going on the kit Pager (page
 * 1 is the page's own, a later page the same read past the last name; a new answer starts them again from its first page).
 */
export function useEventDetail(eventId: string): { read: EventDetailRead; retry: () => void; going: CursorPages<number> } {
    const [read, setRead] = useState<EventDetailRead>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    const gen = useRef(0);
    useEffect(() => {
        const mine = ++gen.current;
        apiService.getStateSubset(eventDetailQuery(eventId)).then(
            (raw: unknown) => {
                if (gen.current !== mine) return;
                const detail = landEventDetail(raw);
                setRead(detail ? { status: 'ready', detail } : { status: 'error' });
            },
            (err: unknown) => {
                if (gen.current !== mine) return;
                setRead((err as { status?: number })?.status === 404 ? { status: 'missing' } : { status: 'error' });
            },
        );
    }, [eventId, nonce]);
    const retry = useCallback(() => {
        setNonce((n) => n + 1);
    }, []);
    useEventsHeard(retry, eventId);
    const detail = read.status === 'ready' ? read.detail : null;
    const firstGoing = detail !== null && detail.goingIds !== null ? { rows: detail.goingIds, next: detail.goingNext } : null;
    const going = useRecordPages<number, number>(firstGoing, async (cursor) => {
        const page = landEventDetail(await apiService.getStateSubset(eventDetailQuery(eventId, cursor)));
        if (!page || page.goingIds === null) throw new Error('event_detail: the names going were not read');
        return { rows: page.goingIds, next: page.goingNext };
    }, detail);
    return { read, retry, going };
}

export interface EventPostInput {
    title: string;
    startsAt: string;
    placeLabel: string;
    audience: EventAudience;
    unitId?: number;
    onPublicPage: boolean;
}

export interface EventChangeInput {
    eventId: string;
    title?: string;
    startsAt?: string;
    placeLabel?: string;
    onPublicPage?: boolean;
}

/** A post that landed but whose answer could not be read: the event exists, so the form must not offer the same post again. */
export class EventPostedUnread extends Error {
    constructor() {
        super('The event was posted, but the answer could not be read. Open the Events tab to see it.');
        this.name = 'EventPostedUnread';
    }
}

/** The four acts. Each refused act throws with the server's words; each that lands re-reads every list and page on screen. */
export function useEventActs() {
    const { rpcAction } = useData() as unknown as { rpcAction: (action: string, payload: Record<string, unknown>) => Promise<unknown> };
    const post = useCallback(async (input: EventPostInput): Promise<{ event: OrgEventRow; discord: DiscordOutcome | null }> => {
        const res = landPostResult(await rpcAction('event:post', { ...input }));
        announceChanged();
        if (!res) throw new EventPostedUnread();
        return res;
    }, [rpcAction]);
    const change = useCallback(async (input: EventChangeInput): Promise<OrgEventRow | null> => {
        const row = landEventRow(await rpcAction('event:update', { ...input }));
        announceChanged();
        return row;
    }, [rpcAction]);
    const cancel = useCallback(async (eventId: string): Promise<void> => {
        await rpcAction('event:cancel', { eventId });
        announceChanged();
    }, [rpcAction]);
    /**
     * The answer now standing (null: the same word again took it back), or null when the act's result could not be read. It
     * says nothing itself: the page paints the answer at once and announces (`announceEventsChanged`) once the write settles,
     * so the one read after it lands over the paint.
     */
    const answer = useCallback(async (eventId: string, word: EventAnswer): Promise<{ myAnswer: EventAnswer | null } | null> =>
        landAnswerResult(await rpcAction('event:answer', { eventId, answer: word }), eventId), [rpcAction]);
    return { post, change, cancel, answer };
}
