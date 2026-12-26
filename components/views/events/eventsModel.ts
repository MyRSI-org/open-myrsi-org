/**
 * v16 Events EB: the screens' words and the shape checks on the two reads (`events`, `event_detail`) and the four acts' answers.
 * Pure: the hook (hooks/useEvents.ts) and the three screens read it, and the tests hold the words. A read that does not land its
 * shape is a failed read, never a confident empty.
 */
import {
    EVENT_ANSWERS, EVENT_AUDIENCES, EVENT_KINDS, EVENT_LIST_FILTERS,
    type AlliedEventRow, type EventAnswer, type EventAudience, type EventListFilter, type EventWeekAfter, type OrgEventDetail, type OrgEventRow,
} from '../../../lib/events';

export const FILTER_WORDS: Readonly<Record<EventListFilter, string>> = Object.freeze({ upcoming: 'Upcoming', past: 'Past', cancelled: 'Cancelled' });
export const FILTER_NONE: Readonly<Record<EventListFilter, string>> = Object.freeze({
    upcoming: 'Nothing coming up.',
    past: 'Nothing has happened yet.',
    cancelled: 'Nothing cancelled.',
});
export const isEventListFilter = (v: unknown): v is EventListFilter => (EVENT_LIST_FILTERS as readonly unknown[]).includes(v);

/** The three words on the page's buttons; the row's own answer reads the same. */
export const ANSWER_WORDS: Readonly<Record<EventAnswer, string>> = Object.freeze({ going: 'Going', maybe: 'Maybe', cant: "Can't" });
export const NO_ANSWER = 'No reply';

/** Who it is for, as the form offers it (1b). */
export const AUDIENCE_WORDS: Readonly<Record<EventAudience, string>> = Object.freeze({ org: 'Everyone in the org', unit: 'A unit', allies: 'Allies too' });

/** The Discord line's outcome the server answers to the poster (lib/db/notificationRooms.ts AnnouncementOutcome). */
export type DiscordOutcome = 'posted' | 'no_channel' | 'no_bot' | 'failed' | 'unconfirmed';
const DISCORD_OUTCOMES: readonly DiscordOutcome[] = ['posted', 'no_channel', 'no_bot', 'failed', 'unconfirmed'];
export const DISCORD_WORDS: Readonly<Record<DiscordOutcome, string>> = Object.freeze({
    posted: 'Posted to the Org business channel on Discord.',
    no_channel: 'Not posted to Discord: no Org business channel is set.',
    no_bot: 'Not posted to Discord: the bot is not in your server.',
    failed: 'Discord did not take the post.',
    unconfirmed: 'Sent to Discord, but Discord did not confirm it.',
});
/** A unit's event is never posted to Discord; the poster is told so. */
export const DISCORD_UNIT_WORDS = "A unit's event is not posted to Discord.";

/** The link every notice carries (lib/db/events.ts eventLink), and the event page's address. */
export const eventLink = (eventId: string): string => `?view=event-detail&event=${eventId}`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isNumOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));

/** One row of the list or the page's event, or null when it is not one. */
export function landEventRow(raw: unknown): OrgEventRow | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isStr(r.id) || !UUID_RE.test(r.id) || !isStr(r.title) || !isStr(r.startsAt) || !Number.isFinite(Date.parse(r.startsAt))) return null;
    if (!(EVENT_KINDS as readonly unknown[]).includes(r.kind) || !(EVENT_AUDIENCES as readonly unknown[]).includes(r.audience)) return null;
    if (!isStrOrNull(r.placeLabel) || !isNumOrNull(r.unitId) || typeof r.onPublicPage !== 'boolean' || !isNumOrNull(r.postedBy)) return null;
    if (!isStrOrNull(r.cancelledAt) || !isStrOrNull(r.patchLabel)) return null;
    if (r.myAnswer !== null && !(EVENT_ANSWERS as readonly unknown[]).includes(r.myAnswer)) return null;
    return {
        id: r.id.toLowerCase(), kind: r.kind as OrgEventRow['kind'], title: r.title, startsAt: r.startsAt, placeLabel: r.placeLabel,
        audience: r.audience as EventAudience, unitId: r.unitId, onPublicPage: r.onPublicPage, postedBy: r.postedBy,
        postedAt: isStr(r.postedAt) ? r.postedAt : r.startsAt, updatedAt: isStr(r.updatedAt) ? r.updatedAt : r.startsAt,
        cancelledAt: r.cancelledAt, patchLabel: r.patchLabel, myAnswer: (r.myAnswer ?? null) as EventAnswer | null,
    };
}

function landAllied(raw: unknown): AlliedEventRow[] | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || !Array.isArray(raw)) return null;
    const out: AlliedEventRow[] = [];
    for (const a of raw) {
        if (!a || typeof a !== 'object') return null;
        const r = a as Record<string, unknown>;
        if (!isStr(r.orgName) || !isStr(r.title) || !isStr(r.startsAt) || !isStrOrNull(r.placeLabel)) return null;
        // Exactly the four keys an ally's row may carry: nothing else is kept, whatever arrives.
        out.push({ orgName: r.orgName, title: r.title, startsAt: r.startsAt, placeLabel: r.placeLabel });
    }
    return out;
}

export interface LandedEventList {
    rows: OrgEventRow[];
    next: string | null;
    /** "From allies": the rows, null (could not be read), or undefined (Alliances is off here: no section). */
    allied: AlliedEventRow[] | null | undefined;
}

/** The `events` read, or null when it did not land its shape (a failed read). */
export function landEventList(raw: unknown): LandedEventList | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.rows) || !isStrOrNull(r.next ?? null)) return null;
    const rows: OrgEventRow[] = [];
    for (const x of r.rows) {
        const row = landEventRow(x);
        if (!row) return null;
        rows.push(row);
    }
    return { rows, next: (r.next ?? null) as string | null, allied: landAllied(r.allied) };
}

/** The `event_detail` read, or null when it did not land its shape. */
export function landEventDetail(raw: unknown): OrgEventDetail | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const event = landEventRow(r.event);
    if (!event || !isNumOrNull(r.going) || !isNumOrNull(r.maybe) || !isNumOrNull(r.goingNext)) return null;
    if (r.goingIds !== null && !(Array.isArray(r.goingIds) && r.goingIds.every((x) => Number.isSafeInteger(x) && (x as number) > 0))) return null;
    if (typeof r.mayChange !== 'boolean' || typeof r.answersOpen !== 'boolean') return null;
    const weekAfter = landWeekAfter(r.weekAfter);
    return {
        event, going: r.going, maybe: r.maybe, goingIds: r.goingIds as number[] | null, goingNext: r.goingNext,
        // Never offered on a cancelled event, whatever the answer says (the server refuses it, 409).
        mayChange: r.mayChange && event.cancelledAt === null,
        answersOpen: r.answersOpen && event.cancelledAt === null,
        ...(weekAfter !== undefined ? { weekAfter } : {}),
    };
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * A taken patch day's week after: absent stays absent (no section); the two counts as sent, each null when it could not be
 * counted; anything else is two nulls, said Unavailable, never a figure the server did not send and never the page lost.
 */
export function landWeekAfter(raw: unknown): EventWeekAfter | undefined {
    if (raw === undefined) return undefined;
    const r = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    return {
        zeroed: isCount(r.zeroed) ? r.zeroed : null,
        backAtLevel: isCount(r.backAtLevel) ? r.backAtLevel : null,
    };
}

/** The post's answer: the event and the Discord outcome (null: a unit's event). */
export function landPostResult(raw: unknown): { event: OrgEventRow; discord: DiscordOutcome | null } | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const event = landEventRow(r.event);
    if (!event) return null;
    const discord = (DISCORD_OUTCOMES as readonly unknown[]).includes(r.discord) ? r.discord as DiscordOutcome : null;
    return { event, discord };
}

/**
 * An answer act's own result (lib/db/events.ts answerEvent: `{ eventId, myAnswer }`, null when the same word again took it
 * back): the answer now standing on the event asked about, or null when the result is not that.
 */
export function landAnswerResult(raw: unknown, eventId: string): { myAnswer: EventAnswer | null } | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isStr(r.eventId) || r.eventId.toLowerCase() !== eventId.toLowerCase()) return null;
    if (r.myAnswer !== null && !(EVENT_ANSWERS as readonly unknown[]).includes(r.myAnswer)) return null;
    return { myAnswer: r.myAnswer as EventAnswer | null };
}

/** What the poster is told about Discord, in words; none when the answer said nothing it knows. */
export function discordWords(event: Pick<OrgEventRow, 'audience'>, discord: DiscordOutcome | null): string | null {
    if (event.audience === 'unit') return DISCORD_UNIT_WORDS;
    return discord ? DISCORD_WORDS[discord] : null;
}

/** The list's query string for a page (`after` the last row's cursor). */
export const eventsQuery = (filter: EventListFilter, cursor: string | null): string =>
    `events&filter=${filter}${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`;

/** The page's query string (`after` pages the names going). */
export const eventDetailQuery = (eventId: string, goingAfter: number | null = null): string =>
    `event_detail&id=${encodeURIComponent(eventId)}${goingAfter !== null ? `&after=${goingAfter}` : ''}`;

/** A count on a tile: the number, or null when it could not be taken (drawn "Unavailable", never 0). */
export const countWords = (n: number | null): string => (n === null ? 'Unavailable' : n.toLocaleString('en-GB'));

/** The error's own words (a refusal the server said in words), else a plain line. */
export const errWords = (err: unknown): string => (err instanceof Error && err.message ? err.message : "That didn't go through. Try again.");

/** The calendar's month read (`month=YYYY-MM`, a UTC month, every uncancelled event in it the viewer may read, at most 200). */
export const eventsMonthQuery = (month: string): string => `events&month=${encodeURIComponent(month)}`;

/**
 * The UTC months (`YYYY-MM`) an instant window [fromMs, toMs) touches, oldest first: the calendar asks the month read for each, so
 * an evening on the 1st in a zone ahead of UTC (still the last day of the month before in UTC) is on the page. None for no window.
 */
export function monthsBetween(fromMs: number, toMs: number): string[] {
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];
    const from = new Date(fromMs);
    const last = new Date(toMs - 1);
    const out: string[] = [];
    let y = from.getUTCFullYear();
    let m = from.getUTCMonth();
    // A month page touches at most three (a week two, a day two); the bound keeps a bad window from asking for years.
    while ((y < last.getUTCFullYear() || (y === last.getUTCFullYear() && m <= last.getUTCMonth())) && out.length < 3) {
        out.push(`${y}-${String(m + 1).padStart(2, '0')}`);
        m += 1;
        if (m === 12) { m = 0; y += 1; }
    }
    return out;
}

/** An event's word on the calendar: the viewer's own answer, else what it is (a patch day taken, or an event). */
export function calendarEventWord(ev: Pick<OrgEventRow, 'kind' | 'myAnswer'>): string {
    if (ev.myAnswer) return ANSWER_WORDS[ev.myAnswer];
    return ev.kind === 'patch_day' ? 'Patch day' : 'Event';
}

/** The org's open patch offer (`patch_offer`, admin:data:era): the label and when it was offered, or none. */
export interface PatchOffer { eventId: string; patchLabel: string; offeredAt: string }

/** The `patch_offer` read: `{ offer }` (null: no open offer), or undefined when it did not land its shape. */
export function landPatchOffer(raw: unknown): PatchOffer | null | undefined {
    if (!raw || typeof raw !== 'object' || !('offer' in raw)) return undefined;
    const o = (raw as { offer: unknown }).offer;
    if (o === null) return null;
    if (!o || typeof o !== 'object') return undefined;
    const r = o as Record<string, unknown>;
    if (!isStr(r.eventId) || !UUID_RE.test(r.eventId) || !isStr(r.patchLabel) || r.patchLabel.trim() === '' || !isStr(r.offeredAt)) return undefined;
    return { eventId: r.eventId.toLowerCase(), patchLabel: r.patchLabel, offeredAt: r.offeredAt };
}
