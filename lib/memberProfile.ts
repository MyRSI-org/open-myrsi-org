/**
 * The member's offered profile and the record's change vocabulary.
 *
 * Pure: no lib/db import, safe in both tsconfigs.
 *
 * The profile's law: every field starts empty and hidden, and for everyone but the member
 * themselves a hidden field and an empty one project to the SAME bytes. The member's IANA timezone
 * never leaves the server; the wire carries a label like `UTC+1` and nothing else.
 */
import type { MemberProfileView, OwnMemberProfile, WeekDayState } from '../types.js';

// ── Callsign (2–24, org-unique case-insensitive, reserved words refused, no hide switch) ─────

export const CALLSIGN_MIN = 2;
export const CALLSIGN_MAX = 24;

/**
 * Letters and digits, with space . _ ' - allowed inside; a letter or digit at both ends. 012's CHECK
 * carries the same pattern. A single character matches this pattern: CALLSIGN_MIN is what refuses it.
 */
export const CALLSIGN_RE = /^[A-Za-z0-9]([A-Za-z0-9 ._'-]*[A-Za-z0-9])?$/;

/**
 * Words a member may not take as a callsign: the app's own voices and the words that would pass for
 * staff or the system in a mention or a radio call. Compared case-insensitively with every separator
 * the pattern allows (space . _ ' -) removed, so "A.d-min" is "admin".
 */
export const RESERVED_CALLSIGNS = [
    'admin', 'administrator', 'system', 'moderator', 'mod', 'staff', 'support', 'dispatch', 'dispatcher',
    'hr', 'everyone', 'here', 'all', 'all stations', 'null', 'undefined', 'none', 'unknown', 'hidden',
    'myrsi', 'discord', 'client', 'owner', 'root', 'deleted user', 'former member', 'mayday',
] as const;

export const CALLSIGN_SHAPE_PROBLEM = '2 to 24 letters or numbers.';
export const CALLSIGN_RESERVED_PROBLEM = 'That word is reserved.';

const CALLSIGN_SEPARATORS = /[\s._'-]/g;
const reservedKey = (v: string): string => v.trim().toLowerCase().replace(CALLSIGN_SEPARATORS, '');
const RESERVED_KEYS: ReadonlySet<string> = new Set(RESERVED_CALLSIGNS.map(reservedKey));

export function isReservedCallsign(v: string): boolean {
    return typeof v === 'string' && RESERVED_KEYS.has(reservedKey(v));
}

/**
 * The one sentence a refused callsign gets, or null when it may be stored. It judges the value
 * exactly as it would be stored (no trimming), so trim before calling: the editor and the writer
 * both do. Uniqueness is the database's (a 23505 on the org's lower(callsign) index).
 */
export function callsignProblem(v: string): string | null {
    if (typeof v !== 'string') return CALLSIGN_SHAPE_PROBLEM;
    if (v.length < CALLSIGN_MIN || v.length > CALLSIGN_MAX) return CALLSIGN_SHAPE_PROBLEM;
    if (!CALLSIGN_RE.test(v)) return CALLSIGN_SHAPE_PROBLEM;
    if (RESERVED_KEYS.has(reservedKey(v))) return CALLSIGN_RESERVED_PROBLEM;
    return null;
}

// ── Intro and the usual week ─────────────────────────────────────────────────────────────────────

/** A stored profile text is never empty: blank is stored as NULL (012's CHECK: length >= 1). */
export const PROFILE_TEXT_MIN = 1;
/** One line (pass [#1c] "ONE LINE"). Over-length is refused, never truncated. */
export const INTRO_MAX = 160;
/** The free note under the week strip ("Evenings, most weekends"). */
export const WEEK_NOTE_MAX = 40;

export const WEEK_DAY_COUNT = 7;
/** The 14-bit field's bound, and 012's CHECK (`week_days BETWEEN 1 AND 16383`). */
export const WEEK_DAYS_MAX = 0x3fff;

const isDayState = (v: unknown): v is WeekDayState => v === 0 || v === 1 || v === 2;

/**
 * Seven days, Monday first, as 2 bits a day: Monday = bits 0-1 … Sunday = bits 12-13; 0 none,
 * 1 usually, 2 sometimes. A week with no day marked is NULL (never 0). Anything but seven 0/1/2
 * entries is a programming error and throws.
 */
export function encodeWeek(days: readonly WeekDayState[]): number | null {
    if (!Array.isArray(days) || days.length !== WEEK_DAY_COUNT || !days.every(isDayState)) {
        throw new RangeError('encodeWeek: seven days of 0, 1 or 2');
    }
    let n = 0;
    for (let i = 0; i < WEEK_DAY_COUNT; i++) n |= days[i] << (i * 2);
    return n === 0 ? null : n;
}

const NO_DAYS = (): WeekDayState[] => [0, 0, 0, 0, 0, 0, 0];

/**
 * The seven day states of a stored value. NULL, a non-integer, a value outside 0..WEEK_DAYS_MAX, or
 * any day holding the unused state 3 decodes to seven 0s: an unreadable week shows no days.
 */
export function decodeWeek(n: number | null): WeekDayState[] {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > WEEK_DAYS_MAX) return NO_DAYS();
    const days: WeekDayState[] = [];
    for (let i = 0; i < WEEK_DAY_COUNT; i++) {
        const d = (n >> (i * 2)) & 3;
        if (!isDayState(d)) return NO_DAYS();
        days.push(d);
    }
    return days;
}

/** A value the writer may store: 1..WEEK_DAYS_MAX with no day at state 3 (NULL is "no days"). */
export function isWeekDays(n: unknown): n is number {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > WEEK_DAYS_MAX) return false;
    for (let i = 0; i < WEEK_DAY_COUNT; i++) if (((n >> (i * 2)) & 3) === 3) return false;
    return true;
}

// ── Languages and craft (027's CHECKs mirror these: memberProfileSchemaParity) ──────

/** At most this many languages; an empty list is stored as NULL (027: cardinality BETWEEN 1 AND 8). */
export const LANGUAGES_MAX = 8;
/** One language: 1 to this many characters, trimmed (027: `[^[:space:]]([^\n]{0,30}[^[:space:]])?`). */
export const LANGUAGE_MAX = 32;
/** The member's craft: one line, at most this long (027's CHECK, the intro's shape). */
export const CRAFT_MAX = 120;

export const LANGUAGES_TOO_MANY_PROBLEM = `List at most ${LANGUAGES_MAX} languages.`;
export const LANGUAGE_TOO_LONG_PROBLEM = `Keep each language to ${LANGUAGE_MAX} characters.`;
export const LANGUAGE_REPEATED_PROBLEM = 'List each language once.';

// ── Away and leave ──────────────────────────────

/** The longest spell, in days, first and last day included (027: ends_on - starts_on < 365). */
export const AWAY_MAX_DAYS = 365;
/** How far ahead a spell may start, in days: a declared absence, not a calendar. */
export const AWAY_START_AHEAD_MAX_DAYS = 365;

const DAY_MS = 86_400_000;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar day as 027 stores it ('YYYY-MM-DD', a real date), or null. */
export function isoDay(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const m = ISO_DAY_RE.exec(v);
    if (!m) return null;
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!Number.isFinite(t)) return null;
    return new Date(t).toISOString().slice(0, 10) === v ? v : null;
}

/** The UTC day of `now` ('YYYY-MM-DD'): the server's one "today" for every away rule. */
export const utcDayOf = (now: Date | number): string => new Date(typeof now === 'number' ? now : now.getTime()).toISOString().slice(0, 10);

/** Days from `a` to `b` (both ISO days). */
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

export const AWAY_DATES_PROBLEM = 'Choose the first and last day away.';
export const AWAY_ORDER_PROBLEM = 'The last day is before the first.';
export const AWAY_TOO_LONG_PROBLEM = `An away spell is at most ${AWAY_MAX_DAYS} days.`;
export const AWAY_PAST_PROBLEM = 'The last day has already passed.';
export const AWAY_START_PAST_PROBLEM = 'Start today or later.';
export const AWAY_START_FAR_PROBLEM = `Start within ${AWAY_START_AHEAD_MAX_DAYS} days.`;

/**
 * The one sentence a declared spell gets, or null when it may be stored. `today` is the server's UTC day; a start one
 * day before it is accepted (a member west of UTC whose evening is already tomorrow's date there). The span bound is
 * 027's CHECK. `keptStart` is the stored first day of the member's open spell: a change that keeps it (a running spell
 * extended or cut short) is not refused for a start already behind them. Any other past start still is.
 */
export function awayProblem(startsOn: unknown, endsOn: unknown, today: string, keptStart: string | null = null): string | null {
    const s = isoDay(startsOn);
    const e = isoDay(endsOn);
    if (s === null || e === null) return AWAY_DATES_PROBLEM;
    if (e < s) return AWAY_ORDER_PROBLEM;
    if (daysBetween(s, e) >= AWAY_MAX_DAYS) return AWAY_TOO_LONG_PROBLEM;
    if (daysBetween(today, e) < 0) return AWAY_PAST_PROBLEM;
    if (daysBetween(today, s) < -1 && s !== keptStart) return AWAY_START_PAST_PROBLEM;
    if (daysBetween(today, s) > AWAY_START_AHEAD_MAX_DAYS) return AWAY_START_FAR_PROBLEM;
    return null;
}

/** Is a spell running on `today`: started, not past its last day, not ended early. */
export function awayOn(row: { starts_on: string; ends_on: string; ended_at: string | null }, today: string): boolean {
    return row.ended_at === null && row.starts_on <= today && row.ends_on >= today;
}

// ── The timezone offset (derived on the server from users.timezone; the zone never ships) ──────

const OFFSET_LIMIT_MINUTES = 18 * 60;

/**
 * "UTC", "UTC+1", "UTC-3:30", "UTC+5:45" for the zone at `now`, or null when there is no zone, the
 * zone is not one Intl knows, or `now` is not a date. Never throws, and never returns the zone.
 */
export function utcOffsetLabel(timeZone: string | null | undefined, now: Date): string | null {
    // An absent zone must not fall through to Intl, which would answer with the SERVER's zone.
    if (typeof timeZone !== 'string' || timeZone.trim() === '') return null;
    try {
        const t = now instanceof Date ? now.getTime() : NaN;
        if (!Number.isFinite(t)) return null;
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric', month: 'numeric', day: 'numeric',
            hour: 'numeric', minute: 'numeric', second: 'numeric',
        }).formatToParts(now);
        const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
        const hour = part('hour') % 24;
        const wall = Date.UTC(part('year'), part('month') - 1, part('day'), hour, part('minute'), part('second'));
        const minutes = Math.round((wall - Math.floor(t / 1000) * 1000) / 60_000);
        if (!Number.isFinite(minutes) || Math.abs(minutes) > OFFSET_LIMIT_MINUTES) return null;
        if (minutes === 0) return 'UTC';
        const abs = Math.abs(minutes);
        const h = Math.floor(abs / 60);
        const m = abs % 60;
        return `UTC${minutes > 0 ? '+' : '-'}${h}${m === 0 ? '' : `:${String(m).padStart(2, '0')}`}`;
    } catch {
        return null;
    }
}

// ── The projection (the record read and the editor's "See it as others do" share it) ────────────

/** The member_profiles columns the projection reads (lib/db/mappers.ts toMemberProfileRow builds it). */
export interface MemberProfileRow {
    callsign: string | null;
    intro: string | null;
    intro_shown: boolean;
    week_days: number | null;
    week_note: string | null;
    week_shown: boolean;
    tz_shown: boolean;
    languages?: string[] | null;
    languages_shown?: boolean;
    craft?: string | null;
    craft_shown?: boolean;
}

export interface ProjectProfileOptions {
    /** The viewer IS the member. Only the member sees the switches and the raw values. */
    self: boolean;
    /** The member's app timezone (users.timezone, IANA). Read on the server; only its offset label ships. */
    timezone: string | null;
    now: Date;
}

const hasText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/**
 * What any viewer other than the member may see: the callsign whenever it is set (it has no hide
 * switch), and each other field only when its switch is on AND it holds something. A switch is on
 * only when it is exactly `true`. Keys are written in one fixed order, so equal content is equal bytes.
 */
function othersView(row: MemberProfileRow, timezone: string | null, now: Date): MemberProfileView {
    const view: MemberProfileView = {};
    if (hasText(row.callsign)) view.callsign = row.callsign;
    if (row.intro_shown === true && hasText(row.intro)) view.intro = row.intro;
    if (row.week_shown === true) {
        const days = decodeWeek(row.week_days);
        const note = hasText(row.week_note) ? row.week_note : null;
        if (note !== null) view.week = { days, note };
        else if (days.some((d) => d !== 0)) view.week = { days };
    }
    if (row.tz_shown === true) {
        const offset = utcOffsetLabel(timezone, now);
        if (offset !== null) view.utcOffset = offset;
    }
    if (row.languages_shown === true) {
        const languages = languagesOf(row.languages);
        if (languages.length > 0) view.languages = languages;
    }
    if (row.craft_shown === true && hasText(row.craft)) view.craft = row.craft;
    return view;
}

/** The stored list, entries that are text only (a malformed entry is dropped, never shown as a gap). */
function languagesOf(v: unknown): string[] {
    return Array.isArray(v) ? v.filter(hasText) : [];
}

/**
 * The profile as one viewer may read it.
 *
 * - Anyone but the member: the fields others may see, or `null` when that is nothing. A missing row,
 *   a row with every field empty, and a row with every field hidden all project to `null` — one
 *   answer, so "hid it" and "never filled it in" are the same bytes on the wire.
 * - The member: an OwnMemberProfile. Its view keys (callsign, intro, week, utcOffset) are EXACTLY what
 *   others see (so "See it as others do" is those keys); the switches, `hasTimezone` (the member has
 *   a zone Intl can read) and the stored values (`raw`) ride beside them. A missing row is the empty,
 *   all-hidden profile. The IANA zone is in neither answer.
 */
export function projectProfile(row: MemberProfileRow | null, opts: ProjectProfileOptions & { self: true }): OwnMemberProfile;
export function projectProfile(row: MemberProfileRow | null, opts: ProjectProfileOptions & { self: false }): MemberProfileView | null;
export function projectProfile(row: MemberProfileRow | null, opts: ProjectProfileOptions): MemberProfileView | OwnMemberProfile | null;
export function projectProfile(row: MemberProfileRow | null, opts: ProjectProfileOptions): MemberProfileView | OwnMemberProfile | null {
    const { self, timezone, now } = opts;
    if (self !== true) {
        if (!row) return null;
        const view = othersView(row, timezone, now);
        return Object.keys(view).length === 0 ? null : view;
    }
    const own: OwnMemberProfile = {
        ...(row ? othersView(row, timezone, now) : {}),
        introShown: row?.intro_shown === true,
        weekShown: row?.week_shown === true,
        tzShown: row?.tz_shown === true,
        languagesShown: row?.languages_shown === true,
        craftShown: row?.craft_shown === true,
        hasTimezone: utcOffsetLabel(timezone, now) !== null,
        raw: {
            intro: row?.intro ?? null,
            weekDays: row?.week_days ?? null,
            weekNote: row?.week_note ?? null,
            languages: row ? languagesOf(row.languages) : [],
            craft: row?.craft ?? null,
        },
    };
    return own;
}

// ── The record's change vocabulary (member_record_events; 012's CHECK lists equal these) ────────

/**
 * What a line records. `commendation` is a WITHDRAWN award: `from_label` its name, `to_label` null;
 * the award row itself is deleted. An award is never a line: it has its own table, with its author
 * on it.
 */
export const RECORD_EVENT_KINDS = ['rank', 'unit', 'position', 'profile', 'commendation', 'away'] as const;
/** `certification`, a WITHDRAWN certificate (`from_label` its name, `to_label` null), as a withdrawn commendation is. */
export const RECORD_EVENT_KINDS_033 = ['certification'] as const;
/**
 * `departure` (one line when a departure is recorded; both labels null). `conduct_withdrawn` (a conduct entry withdrawn:
 * `from_label` its type, `to_label` null). `rejoin` (a departed member accepted again: the hire cleared the stamp; both
 * labels null; tells nobody). `certification` (033: a certificate withdrawn; `from_label` its name, `to_label` null; told as
 * a commendation is).
 */
export const RECORD_EVENT_WRITTEN_KINDS = [...RECORD_EVENT_KINDS, 'departure', 'conduct_withdrawn', 'rejoin', ...RECORD_EVENT_KINDS_033] as const;
export type RecordEventKind = typeof RECORD_EVENT_WRITTEN_KINDS[number];

/** Only on a `position` event: which seat moved. */
export const RECORD_EVENT_SEATS = ['primary', 'secondary'] as const;
export type RecordEventSeat = typeof RECORD_EVENT_SEATS[number];

/** Only on a `profile` event, and required there: the FIELD that changed, never the words removed. */
export const RECORD_EVENT_FIELDS = ['callsign', 'intro', 'week_note', 'name', 'avatar', 'job_title', 'tenure_start', 'probation'] as const;
export type RecordEventField = typeof RECORD_EVENT_FIELDS[number];

/** The write path that made the change. `self` (027) is the member's own act: their away, set or ended. */
export const RECORD_EVENT_SOURCES = ['admin', 'bulk', 'hr_transfer', 'hr_hire', 'discord_sync', 'profile_clear', 'self'] as const;
export type RecordEventSource = typeof RECORD_EVENT_SOURCES[number];

/** The actor when no person made the change (a row names a person, a system actor, or both). */
export const RECORD_EVENT_SYSTEM_ACTORS = ['discord_roles', 'hr_transfer', 'hr_hire'] as const;
export type RecordEventSystemActor = typeof RECORD_EVENT_SYSTEM_ACTORS[number];

/** The fields an officer may clear from somebody else's profile (clear only, never set). */
export const PROFILE_CLEAR_FIELDS = ['callsign', 'intro', 'week_note'] as const;
export type ProfileClearField = typeof PROFILE_CLEAR_FIELDS[number];

/** A from / to label is a SNAPSHOT of a rank, unit or seat name (no FK): at most this long (012's CHECK). */
export const RECORD_EVENT_LABEL_MAX = 120;

/** A rank change's reason: required on the member's file, at most this many characters. */
export const RANK_REASON_MAX = 500;
export const RANK_REASON_MISSING_WORDS = 'Give a reason for the rank change.';
export const RANK_REASON_LONG_WORDS = `Keep the reason to ${RANK_REASON_MAX} characters.`;
/** The line under Manage's reason field: who reads it (lib/db/memberRecord.ts withholdReason). */
export const RANK_REASON_READERS = 'Only the member and the officers who keep conduct records can read this.';

/**
 * A rank change's reason as 066 stores it: trimmed, NUL and unpaired surrogates dropped (Postgres text cannot hold them).
 * 'missing' when blank or not text; 'long' past RANK_REASON_MAX characters, counted as `char_length` counts them.
 */
export function rankReasonOf(v: unknown): { ok: true; reason: string } | { ok: false; why: 'missing' | 'long' } {
    if (typeof v !== 'string') return { ok: false, why: 'missing' };
    const kept = Array.from(v.split(String.fromCharCode(0)).join('')).filter((ch) => {
        const c = ch.charCodeAt(0);
        return !(ch.length === 1 && c >= 0xd800 && c <= 0xdfff);
    });
    const chars = Array.from(kept.join('').trim());
    if (chars.length === 0) return { ok: false, why: 'missing' };
    if (chars.length > RANK_REASON_MAX) return { ok: false, why: 'long' };
    return { ok: true, reason: chars.join('') };
}

const oneOf = <T extends string>(list: readonly T[]) =>
    (v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

export const isRecordEventKind = oneOf(RECORD_EVENT_WRITTEN_KINDS);
export const isRecordEventSeat = oneOf(RECORD_EVENT_SEATS);
export const isRecordEventField = oneOf(RECORD_EVENT_FIELDS);
export const isRecordEventSource = oneOf(RECORD_EVENT_SOURCES);
export const isRecordEventSystemActor = oneOf(RECORD_EVENT_SYSTEM_ACTORS);
export const isProfileClearField = oneOf(PROFILE_CLEAR_FIELDS);
