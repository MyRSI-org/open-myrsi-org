/**
 * Member notification settings: the words, pure and shared. Both programs read this file, so it imports nothing and keeps its
 * types plain. Migration 040 stores what these words name; tests/notificationSettingsSchemaParity holds each list and bound
 * here to the file's CHECKs, tests/notificationPrefsRules holds the rules.
 */

/** The kinds a member may switch: the spine's categories (lib/notificationSpine.ts) but emergency, the floor. */
export type MutableCategory = 'work' | 'about_me' | 'ops_duty' | 'org_business' | 'trade';
export const MUTABLE_CATEGORIES: readonly MutableCategory[] = ['work', 'about_me', 'ops_duty', 'org_business', 'trade'];

/** NULL in a column is the default. */
export type PreferenceSwitch =
    | 'push_work' | 'push_about_me' | 'push_ops_duty' | 'push_org_business' | 'push_trade'
    | 'discord_work' | 'discord_about_me' | 'discord_ops_duty' | 'discord_org_business' | 'discord_trade';
export const PREFERENCE_SWITCHES: readonly PreferenceSwitch[] = [
    'push_work', 'push_about_me', 'push_ops_duty', 'push_org_business', 'push_trade',
    'discord_work', 'discord_about_me', 'discord_ops_duty', 'discord_org_business', 'discord_trade',
];

export interface ChannelDefault { push: boolean; discord: boolean }
export interface CategoryDefaults {
    work: ChannelDefault;
    about_me: ChannelDefault;
    ops_duty: ChannelDefault;
    org_business: ChannelDefault;
    trade: ChannelDefault;
}
/** 29f's drawn defaults: push on for work, about me, operations and duty; off for org business and trade; Discord off. */
export const CATEGORY_DEFAULTS: Readonly<CategoryDefaults> = {
    work: { push: true, discord: false },
    about_me: { push: true, discord: false },
    ops_duty: { push: true, discord: false },
    org_business: { push: false, discord: false },
    trade: { push: false, discord: false },
};

/** Whether a notice of this kind pushes for a member, from their stored switch. NULL or absent reads the drawn default. */
export function effectivePush(stored: boolean | null | undefined, category: MutableCategory): boolean {
    if (stored === true || stored === false) return stored;
    return CATEGORY_DEFAULTS[category].push;
}

// ── The member's own settings, as the notification_settings subset answers them (both programs read these) ──

/** One kind's switches: each value as it reads, and whether it is the default (nothing stored). */
export interface KindSetting {
    category: MutableCategory;
    push: boolean;
    pushIsDefault: boolean;
    discord: boolean;
    discordIsDefault: boolean;
}

/** A quiet window: two minutes after local midnight, different. */
export interface QuietWindow { start: number; end: number }

/**
 * What the notification_settings subset answers. A part whose read failed is ABSENT, never a default: `kinds` and
 * `quietHours` share the preferences read, `timezone` is the member row's. `quietHours` null is "off"; `timezone` null is
 * "no stored zone" (quiet hours then run on UTC). `receivesEmergency` is today's Alerts rule on the role's grants. Each
 * absent when its read fails, and then the screen keeps the Discord column hidden.
 */
export interface NotificationSettings {
    kinds?: KindSetting[];
    quietHours?: QuietWindow | null;
    timezone?: string | null;
    receivesEmergency: boolean;
    discordAvailable?: boolean;
    discordFailedAt?: string | null;
}

// ── Quiet hours: two minutes after local midnight, on the member's wall clock ──

export const QUIET_MINUTE_MIN = 0;
export const QUIET_MINUTE_MAX = 1439;
/** The zone a member with no stored zone, or one this runtime does not know, is held on. */
export const QUIET_HOURS_FALLBACK_ZONE = 'UTC';

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

/** 040's CHECK: both minutes whole, 0 to 1439 and different (both NULL is no window, never a half one). */
export function isQuietWindow(start: number | null | undefined, end: number | null | undefined): boolean {
    return typeof start === 'number' && typeof end === 'number'
        && Number.isInteger(start) && Number.isInteger(end)
        && start >= QUIET_MINUTE_MIN && start <= QUIET_MINUTE_MAX
        && end >= QUIET_MINUTE_MIN && end <= QUIET_MINUTE_MAX
        && start !== end;
}

/** A minute of the day inside [start, end), the window running across midnight when end is the earlier minute. */
function withinWindow(minute: number, start: number, end: number): boolean {
    return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const FORMATTERS_MAX = 1000;

function makeFormatter(zone: string): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat('en-US', {
        timeZone: zone, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
}

/** One formatter per zone; an empty, null or unknown zone reads the clock on UTC. */
function formatterFor(timeZone: string | null | undefined): Intl.DateTimeFormat {
    const zone = typeof timeZone === 'string' && timeZone.trim() !== '' ? timeZone : QUIET_HOURS_FALLBACK_ZONE;
    const hit = FORMATTERS.get(zone);
    if (hit) return hit;
    let made: Intl.DateTimeFormat;
    try {
        made = makeFormatter(zone);
    } catch {
        made = FORMATTERS.get(QUIET_HOURS_FALLBACK_ZONE) ?? makeFormatter(QUIET_HOURS_FALLBACK_ZONE);
    }
    if (FORMATTERS.size >= FORMATTERS_MAX) FORMATTERS.clear();
    FORMATTERS.set(zone, made);
    return made;
}

interface WallClock { minuteOfDay: number; offsetMinutes: number }

function wallClockAt(ms: number, f: Intl.DateTimeFormat): WallClock {
    let year = 1970, month = 1, day = 1, hour = 0, minute = 0, second = 0;
    for (const p of f.formatToParts(ms)) {
        if (p.type === 'year') year = Number(p.value);
        else if (p.type === 'month') month = Number(p.value);
        else if (p.type === 'day') day = Number(p.value);
        else if (p.type === 'hour') hour = Number(p.value) % 24;
        else if (p.type === 'minute') minute = Number(p.value);
        else if (p.type === 'second') second = Number(p.value);
    }
    const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    return { minuteOfDay: hour * 60 + minute, offsetMinutes: Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MINUTE_MS) };
}

/** Whether the member's wall clock, in their zone, reads a minute inside their quiet window at this instant. */
export function inQuietHours(nowMs: number, timeZone: string | null | undefined, start: number | null | undefined, end: number | null | undefined): boolean {
    if (!isQuietWindow(start, end) || !Number.isFinite(nowMs)) return false;
    return withinWindow(wallClockAt(nowMs, formatterFor(timeZone)).minuteOfDay, start as number, end as number);
}

/**
 * When the window the member is in now ends: the first minute after now whose wall clock is outside it (epoch ms), or null
 * when they are not in quiet hours. A night with a daylight-saving change is an hour shorter or longer; a jump that skips the
 * end, or puts the clock back before the start, ends the window at the jump (inQuietHours agrees at every minute, but for a
 * 23 h+ window whose skipped end lands the clock inside the next night's window, which starts at the jump).
 */
export function quietWindowEndsAt(nowMs: number, timeZone: string | null | undefined, start: number | null | undefined, end: number | null | undefined): number | null {
    if (!isQuietWindow(start, end) || !Number.isFinite(nowMs)) return null;
    const from = start as number, to = end as number;
    const f = formatterFor(timeZone);
    let t = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS;
    let wall = wallClockAt(t, f);
    if (!withinWindow(wall.minuteOfDay, from, to)) return null;
    // At most one offset change a night; the bound only stops a zone that changes on every step.
    for (let step = 0; step < 4; step++) {
        const naive = t + ((to - wall.minuteOfDay + DAY_MINUTES) % DAY_MINUTES) * MINUTE_MS;
        if (wallClockAt(naive, f).offsetMinutes === wall.offsetMinutes) return naive;
        // The offset changes on the way: find the first minute at the new offset and read the clock again from there.
        let lo = t, hi = naive;
        while (hi - lo > MINUTE_MS) {
            const mid = lo + Math.floor((hi - lo) / 2 / MINUTE_MS) * MINUTE_MS;
            if (wallClockAt(mid, f).offsetMinutes === wall.offsetMinutes) lo = mid; else hi = mid;
        }
        t = hi;
        const before = wall;
        wall = wallClockAt(t, f);
        // A spring jump that skips the end ends the window there, even when the clock lands inside the next night's (23 h+).
        const jump = wall.offsetMinutes - before.offsetMinutes;
        if (!withinWindow(wall.minuteOfDay, from, to) || (jump > 0 && (wall.minuteOfDay - to + DAY_MINUTES) % DAY_MINUTES <= jump)) return t;
    }
    return null;
}

// ── The weekly digest's words ──

export type DigestState = 'pending' | 'active' | 'stopped';
export const DIGEST_STATES: readonly DigestState[] = ['pending', 'active', 'stopped'];
/** The states that hold the address and its HMAC; a stopped row holds neither. */
export const DIGEST_ADDRESS_STATES: readonly DigestState[] = ['pending', 'active'];

/** Why a stopped row stopped; present exactly when stopped. */
export type DigestStopReason = 'unsubscribed' | 'bounced' | 'complained' | 'unreadable';
export const DIGEST_STOP_REASONS: readonly DigestStopReason[] = ['unsubscribed', 'bounced', 'complained', 'unreadable'];

/** Confirmation emails a row may have been sent in a day (040: confirm_sends 0 to 5). */
export const DIGEST_CONFIRM_SENDS_MAX = 5;
