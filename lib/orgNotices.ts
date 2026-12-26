import { AnnouncementType, type Announcement } from '../types.js';
import { formatUserDate, formatUserDateTime, formatUserTime, type FormatPrefs } from './time.js';
import { permissionSatisfied } from './permissionImplications.js';
import { roleGrantsOf } from './officeGrants.js';

/**
 * The org's notices (the `announcements` table): the rules the card, the composer and the homes share. Pure, so the
 * server's caps and the readers' audience rule are one set of words for every screen that draws a notice.
 *
 * The voices stay apart: a notice is quiet and signed. It never pulses, never wears the alert hue and never carries
 * the emergency message's mark; `Danger` reads "Urgent", a red edge and a chip.
 */

/** The headline's cap, the server's (`lib/db/system.ts` addAnnouncement / updateAnnouncement strip to it). */
export const NOTICE_TITLE_MAX = 200;
/** The message's hard cap, the server's. */
export const NOTICE_BODY_MAX = 8000;
/** Where the composer's count turns: past it a notice is long for a home card (a soft line, never a refusal). */
export const NOTICE_BODY_SOFT = 2000;

/**
 * The server's read of the org's notices (lib/db.ts getAnnouncementsState): every notice up now, newest posted first,
 * to this many (an org past it is told so: `noticesUpMeta`), plus this many of the ones that came down, the latest to
 * come down first (`noticesPastMeta`). Before it was the newest 100 by posting date, so a long-running notice behind
 * 100 newer ones was gone from every home.
 */
export const NOTICE_UP_CAP = 200;
export const NOTICE_PAST_CAP = 100;

export type NoticeTone = 'warn' | 'risk';

/** How a stored kind reads: Information is the plain notice (no chip, no edge). */
export const NOTICE_KINDS: ReadonlyArray<{ type: AnnouncementType; word: string; tone: NoticeTone | null }> = [
    { type: AnnouncementType.Information, word: 'Notice', tone: null },
    { type: AnnouncementType.Warning, word: 'Warning', tone: 'warn' },
    { type: AnnouncementType.Danger, word: 'Urgent', tone: 'risk' },
];

export function noticeKind(type: AnnouncementType | string | undefined): { word: string; tone: NoticeTone | null } {
    const hit = NOTICE_KINDS.find((k) => k.type === type);
    return hit ? { word: hit.word, tone: hit.tone } : { word: 'Notice', tone: null };
}

/** The four audiences the composer offers, as stored. A stored word outside these (an old 'Dispatcher') is kept on edit. */
export const NOTICE_AUDIENCES = ['Member', 'Client', 'Admin', 'Login Screen'] as const;
export type NoticeAudience = (typeof NOTICE_AUDIENCES)[number];
export const LOGIN_SCREEN_AUDIENCE: NoticeAudience = 'Login Screen';

/**
 * The permissions each stored audience word stands for. The words name the tiers the roster derives from the same
 * grants (lib/db/mappers.ts inferUserRoleTier; tests/orgNotice.test.tsx holds the two equal): Admin is admin:access,
 * Dispatcher request:dispatch or request:triage, Member request:accept or user:toggle_duty, and a reader holding none
 * of them is a Client. The gate reads the permissions, never the derived `role`.
 */
export const NOTICE_ADMIN_PERMS: readonly string[] = ['admin:access'];
export const NOTICE_DISPATCHER_PERMS: readonly string[] = ['request:dispatch', 'request:triage'];
export const NOTICE_MEMBER_PERMS: readonly string[] = ['request:accept', 'user:toggle_duty'];

/**
 * The audience words a reader at each tier receives. Members' notices reach Dispatchers (members with more
 * permissions) and, Admins too; Admins' notices reach Admins only. A Client gets the Client audience and nothing
 * else, and no other reader gets it.
 */
const TIER_AUDIENCES: Readonly<Record<string, readonly string[]>> = {
    Admin: ['Admin', 'Member'],
    Dispatcher: ['Dispatcher', 'Member'],
    Member: ['Member'],
    Client: ['Client'],
};

/** The audience words a roster subject receives, from the tier the server derived for them (a count, never a gate). */
export function noticeAudiencesOfTier(tier: string | null | undefined): readonly string[] {
    return (tier && TIER_AUDIENCES[tier]) || [];
}

/** The audience words a signed-in reader receives, from the permissions they hold. No permission list, no notices. */
export function noticeAudiencesOf(permissions: readonly string[] | null | undefined): readonly string[] {
    if (!Array.isArray(permissions)) return [];
    const holds = (set: readonly string[]) => set.some((p) => permissionSatisfied(permissions, p));
    if (holds(NOTICE_ADMIN_PERMS)) return TIER_AUDIENCES.Admin;
    if (holds(NOTICE_DISPATCHER_PERMS)) return TIER_AUDIENCES.Dispatcher;
    if (holds(NOTICE_MEMBER_PERMS)) return TIER_AUDIENCES.Member;
    return TIER_AUDIENCES.Client;
}

const reaches = (audience: readonly string[] | null | undefined, words: readonly string[]): boolean =>
    Array.isArray(audience) && words.some((w) => audience.includes(w));

/** Whether a signed-in reader holding `permissions` sees a notice addressed to `audience`. */
export function noticeReachesReader(audience: readonly string[] | null | undefined, permissions: readonly string[] | null | undefined): boolean {
    return reaches(audience, noticeAudiencesOf(permissions));
}

/**
 * The mark a home puts on a notice that reaches its reader only as an Admin ("Admins only"), so an officer can tell
 * it from what every member reads beside it. Null for every other notice and every other reader.
 */
export function noticeAudienceTag(audience: readonly string[] | null | undefined, permissions: readonly string[] | null | undefined): string | null {
    if (!Array.isArray(audience)) return null;
    const through = noticeAudiencesOf(permissions).filter((w) => audience.includes(w));
    return through.length === 1 && through[0] === 'Admin' ? 'Admins only' : null;
}

/** Whether a roster subject on `tier` sees a notice addressed to `audience` (the composer's head count). */
export function noticeReachesTier(audience: readonly string[] | null | undefined, tier: string | null | undefined): boolean {
    return reaches(audience, noticeAudiencesOfTier(tier));
}

/**
 * The notices a signed-in reader's home shows: up at `nowMs` and addressed to them, in the order given. The words come from
 * the reader's ROLE grants: an office's grants (`officePermissions`) never move a reader into another audience, so the home,
 * the server's read and the composer's head count agree.
 */
export function noticesForReader(
    list: ReadonlyArray<Announcement | null | undefined>,
    reader: { permissions?: readonly string[] | null; officePermissions?: readonly string[] | null } | null | undefined,
    nowMs: number,
): Announcement[] {
    if (!Array.isArray(reader?.permissions)) return [];
    const words = noticeAudiencesOf(roleGrantsOf(reader));
    if (words.length === 0) return [];
    return list.filter((a): a is Announcement => {
        if (!a) return false;
        if (a.expiryDate && Date.parse(a.expiryDate) < nowMs) return false;
        return reaches(a.audience, words);
    });
}

/** "Comes down": never, a day from the save, or a picked time. */
export type ComesDown = 'never' | 'day' | 'date';
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The stored expiry for a choice, read at the moment of the save: null for Never (the column is cleared). */
export function expiryFor(choice: ComesDown, pickedIso: string | null, nowMs: number = Date.now()): string | null {
    if (choice === 'never') return null;
    if (choice === 'day') return new Date(nowMs + DAY_MS).toISOString();
    return pickedIso;
}

/** The choice an existing notice opens on: a set expiry is a picked date (its own time, kept). */
export const comesDownOf = (expiryDate: string | null | undefined): ComesDown => (expiryDate ? 'date' : 'never');

const dayKey = (ms: number, timeZone: string | undefined): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

const zoneOf = (prefs?: FormatPrefs): string | undefined => {
    const tz = prefs?.timezone ? String(prefs.timezone).trim() || undefined : undefined;
    try { dayKey(0, tz); return tz; } catch { return undefined; }
};

// The two presets that read as words (the default and the US one) read a notice's dates the way people say them:
// "3 Oct" (the US "Oct 3"), the year only when it is not this year, and "6:00 pm" with no leading zero. The ISO and
// German presets were picked for their numbers and keep them.
const SPOKEN: Record<string, { locale: string; hour12: boolean } | undefined> = {
    compact_12h: { locale: 'en-GB', hour12: true },
    us_12h: { locale: 'en-US', hour12: true },
};
const spokenOf = (prefs?: FormatPrefs) => SPOKEN[String(prefs?.dateFormat || 'compact_12h')];

/** A notice's date in the reader's words: "3 Oct" this year, "28 Dec 2025" another. */
export function noticeDateWords(iso: string, nowMs: number, prefs?: FormatPrefs): string {
    const spoken = spokenOf(prefs);
    const t = Date.parse(iso);
    if (!spoken || !Number.isFinite(t)) return formatUserDate(iso, prefs);
    const timeZone = zoneOf(prefs);
    const sameYear = dayKey(t, timeZone).slice(0, 4) === dayKey(nowMs, timeZone).slice(0, 4);
    return new Intl.DateTimeFormat(spoken.locale, { timeZone, day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
        .format(t).replace(/\bSept\b/, 'Sep');
}

/** A notice's time in the reader's 12 or 24 hour clock: "6:00 pm", "18:00". */
export function noticeTimeWords(iso: string, prefs?: FormatPrefs): string {
    const spoken = spokenOf(prefs);
    const t = Date.parse(iso);
    if (!spoken || !Number.isFinite(t)) return formatUserTime(iso, prefs);
    return new Intl.DateTimeFormat(spoken.locale, { timeZone: zoneOf(prefs), hour: 'numeric', minute: '2-digit', hour12: spoken.hour12 }).format(t);
}

/**
 * When a notice comes down, in the reader's format: "today 6:00 pm" the same day, the weekday and time within the
 * week ("Fri 18:00"), otherwise the date and time ("11 Oct, 10:00 pm"). A time already passed is the date and time.
 */
export function untilWords(iso: string, nowMs: number, prefs?: FormatPrefs): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const timeZone = zoneOf(prefs);
    const time = noticeTimeWords(iso, prefs);
    if (t <= nowMs || t - nowMs >= 6 * DAY_MS) return spokenOf(prefs) ? `${noticeDateWords(iso, nowMs, prefs)}, ${time}` : formatUserDateTime(iso, prefs);
    if (dayKey(t, timeZone) === dayKey(nowMs, timeZone)) return `today ${time}`;
    const weekday = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(t);
    return `${weekday} ${time}`;
}

/** A notice up this long is said on the desk ("Up 3 weeks"); past NOTICE_STALE_DAYS it reads in the warn tone. */
export const NOTICE_AGE_SHOWN_DAYS = 14;
export const NOTICE_STALE_DAYS = 90;

/**
 * How long a notice has been up, for whoever runs the notices (the Broadcasts desk): null under two weeks, then weeks
 * ("Up 3 weeks"), months ("Up 7 months") and years ("Up 1 year"). `stale` past 90 days: a notice still on every home
 * since then is the one most likely to need taking down.
 */
export function upForWords(publishIso: string | null | undefined, nowMs: number): { words: string; stale: boolean } | null {
    const t = publishIso ? Date.parse(publishIso) : NaN;
    if (!Number.isFinite(t)) return null;
    const days = Math.floor((nowMs - t) / DAY_MS);
    if (days < NOTICE_AGE_SHOWN_DAYS) return null;
    const unit = (n: number, one: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : `${one}s`}`;
    const words = days < 60 ? unit(Math.floor(days / 7), 'week')
        : days < 365 ? unit(Math.round(days / 30.44), 'month')
            : unit(Math.floor(days / 365), 'year');
    return { words: `Up ${words}`, stale: days > NOTICE_STALE_DAYS };
}

/** "1 person" / "118 people". */
export const peopleWords = (n: number): string => `${n.toLocaleString('en-GB')} ${n === 1 ? 'person' : 'people'}`;

export interface NoticeReach {
    /** People the notice reaches in the app, or null when the roster was not read in full (never a partial count). */
    people: number | null;
    signIn: boolean;
    /**
     * True when the notice will not show on the poster's own home (noticeReachesReader on their permissions): a
     * Client-only or sign-in-only notice, or an Admins' notice posted by someone without admin:access. An Admin posting
     * to Members sees it, so this is false for them.
     */
    notYours?: boolean;
}

/** The composer's footer line: who it shows to, and that nobody is pinged. */
export function reachSentence({ people, signIn, notYours = false }: NoticeReach, picked: boolean): string {
    if (!picked) return 'Pick who sees it. Nobody is pinged.';
    const app = people === null
        ? 'Shows to the people you picked the next time they open the app'
        : people > 0 ? `Shows to ${peopleWords(people)} the next time they open the app` : null;
    const yours = notYours ? ' Not on your own home.' : '';
    if (app && signIn) return `${app}, and on your sign-in screen.${yours} Nobody is pinged.`;
    if (app) return `${app}.${yours} Nobody is pinged.`;
    if (signIn) return `Shows on your sign-in screen.${yours} Nobody is pinged.`;
    return 'Nobody holds that role yet. Nobody is pinged.';
}

/** At most this many audience words on one notice, each at most this long (a role name). */
export const NOTICE_AUDIENCE_MAX = 16;
export const NOTICE_AUDIENCE_WORD_MAX = 64;

const NOTICE_TYPES: ReadonlySet<string> = new Set(Object.values(AnnouncementType));

/**
 * The server's check on a notice's kind and audience before it is stored: the kind is one the card knows, the audience
 * a short list of role words (the four the composer offers, or a stored role name such as an old 'Dispatcher'), trimmed
 * and without repeats. `undefined` (an update that does not touch the field) passes as undefined; anything else that is
 * not a known kind or a list of words is refused.
 */
export function cleanNoticeKindAndAudience(type: unknown, audience: unknown): { type?: AnnouncementType; audience?: string[] } {
    if (type !== undefined && (typeof type !== 'string' || !NOTICE_TYPES.has(type))) throw new Error('That notice kind is not one the app knows.');
    if (audience === undefined) return { type: type as AnnouncementType | undefined };
    if (!Array.isArray(audience) || audience.length > NOTICE_AUDIENCE_MAX) throw new Error('A notice is shown to a short list of roles.');
    const words: string[] = [];
    for (const raw of audience) {
        if (typeof raw !== 'string') throw new Error('A notice is shown to a short list of roles.');
        const word = raw.trim();
        if (!word || word.length > NOTICE_AUDIENCE_WORD_MAX) throw new Error('A notice is shown to a short list of roles.');
        if (!words.includes(word)) words.push(word);
    }
    return { type: type as AnnouncementType | undefined, audience: words };
}

/** The stored audience words as the Broadcasts desk names them (an old 'Dispatcher' too); anything else as stored. */
const AUDIENCE_WORDS: Record<string, string> = {
    Member: 'Members',
    Client: 'Clients',
    Admin: 'Admins',
    'Login Screen': 'Sign-in screen',
    Dispatcher: 'Dispatchers',
};
export const audienceWord = (audience: string): string => AUDIENCE_WORDS[audience] ?? audience;

/** Whether a notice is up at `nowMs`: no expiry, or one still ahead (a notice whose time has come is down, as the card says). */
export const noticeIsUp = (a: Pick<Announcement, 'expiryDate'>, nowMs: number): boolean =>
    !a.expiryDate || !(Date.parse(a.expiryDate) <= nowMs);

const timeOf = (iso: string | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

/**
 * The Broadcasts desk's two lists: the notices up now, newest posted first, and the ones that came down, the latest to
 * come down first. Every notice lands in exactly one.
 */
export function splitNotices(list: ReadonlyArray<Announcement | null | undefined>, nowMs: number): { up: Announcement[]; past: Announcement[] } {
    const up: Announcement[] = [];
    const past: Announcement[] = [];
    for (const a of list) {
        if (!a) continue;
        (noticeIsUp(a, nowMs) ? up : past).push(a);
    }
    up.sort((x, y) => timeOf(y.publishDate) - timeOf(x.publishDate));
    past.sort((x, y) => timeOf(y.expiryDate) - timeOf(x.expiryDate));
    return { up, past };
}
