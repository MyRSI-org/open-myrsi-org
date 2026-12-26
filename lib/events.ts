// v16 Events: the vocabulary 047's CHECKs hold, one constant for each word and bound. A word in the code and not the CHECK is a
// 23514 on a member's first post; a word in the CHECK and not the code is a state no screen draws.

/** What a row is: an event a member posted, or a patch day the operator offered. */
export const EVENT_KINDS = ['event', 'patch_day'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Who it is for: the org, one unit and the units under it, or the org with allies too. */
export const EVENT_AUDIENCES = ['org', 'unit', 'allies'] as const;
export type EventAudience = (typeof EVENT_AUDIENCES)[number];

/** A member's one answer. A Can't is seen only by the member who gave it. */
export const EVENT_ANSWERS = ['going', 'maybe', 'cant'] as const;
export type EventAnswer = (typeof EVENT_ANSWERS)[number];

/** Where a patch day's offer stands; a patch day always has one, an event never. */
export const PATCH_OFFER_STATES = ['offered', 'declined', 'taken', 'superseded', 'withdrawn'] as const;
export type PatchOfferState = (typeof PATCH_OFFER_STATES)[number];

/** The shortest title, place or patch label the database takes, in characters. */
export const EVENT_TEXT_MIN = 1;
export const EVENT_TITLE_MAX = 120;
export const EVENT_PLACE_MAX = 120;
export const PATCH_LABEL_MAX = 40;

// ── EA: the reads' shapes and the server's bounds, import-free so the screens (EB) share them ──────────

/** An answer closes this long after the start. */
export const EVENT_ANSWER_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The furthest ahead an event may be posted. */
export const EVENT_POST_HORIZON_MS = 2 * 365 * 24 * 60 * 60 * 1000;
/** The tab's page, the calendar's month, the names going, the allied rows and the door's rows. */
export const EVENTS_PAGE = 25;
export const EVENTS_MONTH_CAP = 200;
export const EVENT_GOING_NAMES_PAGE = 100;
export const ALLIED_EVENTS_CAP = 20;
export const PUBLIC_EVENTS_CAP = 12;

/** The tab's three filters. */
export const EVENT_LIST_FILTERS = ['upcoming', 'past', 'cancelled'] as const;
export type EventListFilter = (typeof EVENT_LIST_FILTERS)[number];

/** One row of the tab and the calendar: the event, and the viewer's own answer (null: none given). */
export interface OrgEventRow {
    id: string;
    kind: EventKind;
    title: string;
    startsAt: string;
    placeLabel: string | null;
    audience: EventAudience;
    unitId: number | null;
    onPublicPage: boolean;
    postedBy: number | null;
    postedAt: string;
    updatedAt: string;
    cancelledAt: string | null;
    patchLabel: string | null;
    myAnswer: EventAnswer | null;
}

/** A row "From allies": exactly the org, title, time and place. No id, no names, no answers. */
export interface AlliedEventRow {
    orgName: string;
    title: string;
    startsAt: string;
    placeLabel: string | null;
}

/** The door's row: exactly these three keys. */
export interface PublicEventRow {
    title: string;
    startsAt: string;
    placeLabel: string | null;
}

/**
 * The week after a taken patch day (its page only, every reader of the page): two exact counts and nothing else. `zeroed`: the
 * lines the era emptied (its `era_wipe` rows in the stores switched on); `backAtLevel`: the levels met now in those stores. Each
 * null when it could not be counted.
 */
export interface EventWeekAfter {
    zeroed: number | null;
    backAtLevel: number | null;
}

/** The event page: the row, two exact counts (null when the count could not be taken, never 0), the names going. */
export interface OrgEventDetail {
    event: OrgEventRow;
    going: number | null;
    maybe: number | null;
    goingIds: number[] | null;
    goingNext: number | null;
    mayChange: boolean;
    answersOpen: boolean;
    /** Only on a taken patch day while its era is the org's newest, with a store on; absent otherwise. */
    weekAfter?: EventWeekAfter;
}

/** True while a member may still answer: not cancelled, and until 24 h after the start. */
export function answersOpenAt(startsAt: string, cancelledAt: string | null, nowMs: number): boolean {
    if (cancelledAt !== null) return false;
    const start = Date.parse(startsAt);
    return Number.isFinite(start) && nowMs <= start + EVENT_ANSWER_WINDOW_MS;
}
