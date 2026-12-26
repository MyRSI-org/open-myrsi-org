import { MUTABLE_CATEGORIES, QUIET_MINUTE_MAX, isQuietWindow } from '../../../../lib/notificationPrefs';
import type { KindSetting, MutableCategory, NotificationSettings, PreferenceSwitch, QuietWindow } from '../../../../lib/notificationPrefs';
import { serverSentence } from './settingsModel';
import { getCommonTimezones } from '../../../../lib/time';

/**
 * What reaches me, the pure half: the words, what the `notification_settings` read may be drawn as, and the quiet
 * window's steps. Reads only the pure settings words and the read's types (lib/notificationPrefs.ts): never server code
 * (tests/clientProgramBoundary.test.ts).
 *
 * Honest: a read that failed, or answered a shape this file refuses, is `null` and the card says Unavailable; a part the
 * read left out (it could not be read on the server) or sent in a shape refused here stays ABSENT, so the card draws it as
 * could-not-tell and never as its default.
 */

export interface KindWords { title: string; line: string }

/** 29f's kinds and their sub-lines, in the screen's order (MUTABLE_CATEGORIES). */
export const KIND_WORDS: Readonly<Record<MutableCategory, KindWords>> = {
    work: { title: 'Work waiting on me', line: 'Approvals, sign-offs, requests, votes I hold' },
    about_me: { title: 'About me', line: 'Commendations, postings, my deposits, my payouts, my certificates' },
    ops_duty: { title: 'Operations and duty', line: "Ops I've joined, readiness calls, my shift" },
    org_business: { title: 'Org business', line: 'Government, alliances, announcements' },
    trade: { title: 'Trade', line: 'Offers, contracts, ratings on my listings' },
};

/** The emergency row: only for members who receive emergency messages, never a switch. */
export const EMERGENCY_WORDS: Readonly<KindWords> = { title: 'Emergency messages', line: 'Emergency messages from your org' };
export const EMERGENCY_DISCORD_WORDS = "Your org's emergency channel";

/** The bell is on for every kind: a word, never a switch. */
export const BELL_WORD = 'Always';

export const SETTINGS_UNAVAILABLE = 'Your notification settings could not be read.';
export const KINDS_UNAVAILABLE = 'What you chose for each kind could not be read.';
export const QUIET_UNAVAILABLE = 'Your quiet hours could not be read.';

export const DISCORD_NOT_CONNECTED = 'Your org has not connected Discord.';
export const DISCORD_SOME_NEVER = 'Some notices never go to Discord.';
export const DISCORD_REFUSED = 'Discord cannot reach you. It refused the last message we sent.';

export const QUIET_EMERGENCY = 'Emergency messages ignore quiet hours.';
export const QUIET_DISCORD = 'Discord is not held.';

/** What your org controls. */
export const ORG_CONTROLS = 'Your org chooses a Discord channel for each kind. It cannot turn anything on for you or see what you chose.';

/** The two ways a member switches per kind (the bell is not one: it is always on). */
export type KindChannel = 'push' | 'discord';
export const CHANNEL_WORD: Readonly<Record<KindChannel, string>> = { push: 'Push', discord: 'Discord' };

/** Each kind's switch per channel (lib/notificationPrefs.ts PREFERENCE_SWITCHES). */
export const KIND_SWITCH: Readonly<Record<KindChannel, Readonly<Record<MutableCategory, PreferenceSwitch>>>> = {
    push: { work: 'push_work', about_me: 'push_about_me', ops_duty: 'push_ops_duty', org_business: 'push_org_business', trade: 'push_trade' },
    discord: { work: 'discord_work', about_me: 'discord_about_me', ops_duty: 'discord_ops_duty', org_business: 'discord_org_business', trade: 'discord_trade' },
};

const isCategory = (v: unknown): v is MutableCategory => MUTABLE_CATEGORIES.some((c) => c === v);
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The five kinds in the screen's order, or undefined for any list that is not exactly them, each with its booleans. */
function landKinds(raw: unknown): KindSetting[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const byCategory = new Map<MutableCategory, KindSetting>();
    for (const k of raw) {
        if (!isRecord(k) || !isCategory(k.category) || byCategory.has(k.category)) return undefined;
        if (typeof k.push !== 'boolean' || typeof k.pushIsDefault !== 'boolean' || typeof k.discord !== 'boolean' || typeof k.discordIsDefault !== 'boolean') return undefined;
        byCategory.set(k.category, { category: k.category, push: k.push, pushIsDefault: k.pushIsDefault, discord: k.discord, discordIsDefault: k.discordIsDefault });
    }
    if (byCategory.size !== MUTABLE_CATEGORIES.length) return undefined;
    return MUTABLE_CATEGORIES.map((c) => byCategory.get(c) as KindSetting);
}

/**
 * The read as the card may draw it, or null (Unavailable) when it is not an object carrying `receivesEmergency`. Each other
 * part is kept only in the shape the server writes; anything else is left out (could not tell), never filled in.
 */
export function landSettings(raw: unknown): NotificationSettings | null {
    if (!isRecord(raw) || typeof raw.receivesEmergency !== 'boolean') return null;
    const out: NotificationSettings = { receivesEmergency: raw.receivesEmergency };
    const kinds = landKinds(raw.kinds);
    if (kinds) out.kinds = kinds;
    if (raw.quietHours === null) out.quietHours = null;
    else if (isRecord(raw.quietHours) && isQuietWindow(raw.quietHours.start as number, raw.quietHours.end as number)) {
        out.quietHours = { start: raw.quietHours.start as number, end: raw.quietHours.end as number };
    }
    if (raw.timezone === null) out.timezone = null;
    else if (typeof raw.timezone === 'string' && raw.timezone.trim() !== '') out.timezone = raw.timezone;
    if (typeof raw.discordAvailable === 'boolean') out.discordAvailable = raw.discordAvailable;
    if (raw.discordFailedAt === null || (typeof raw.discordFailedAt === 'string' && raw.discordFailedAt !== '')) out.discordFailedAt = raw.discordFailedAt;
    return out;
}

/** The Discord column: drawn only while the read says Discord can reach this member. */
export function discordColumnShown(s: NotificationSettings): boolean {
    return s.discordAvailable === true;
}

/** The "not connected" line: only when the read says false, never while it says nothing. */
export function discordNotConnected(s: NotificationSettings): boolean {
    return s.discordAvailable === false;
}

// ── Quiet hours ──

/** From and To move in quarter hours. */
export const QUIET_STEP_MINUTES = 15;
/** Turning quiet hours on starts at 22:00 to 07:00, on the member's own clock. */
export const DEFAULT_QUIET_WINDOW: Readonly<QuietWindow> = { start: 22 * 60, end: 7 * 60 };

/** "22:00": a minute after local midnight on the 24-hour clock. */
export function minuteLabel(minute: number): string {
    const h = Math.floor(minute / 60);
    const m = minute % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * The minutes a From or To may take: every quarter hour, plus the stored minute when it is not on one (a window set
 * elsewhere still reads as itself), and never the other end's minute (a window's two ends differ, 040's CHECK).
 */
export function quietOptions(current: number, other: number): number[] {
    const out: number[] = [];
    for (let m = 0; m <= QUIET_MINUTE_MAX; m += QUIET_STEP_MINUTES) out.push(m);
    if (!out.includes(current)) out.push(current);
    return out.filter((m) => m !== other).sort((a, b) => a - b);
}

/** A zone as Your details names it: its common label ("London (GMT/BST)"), else its IANA name. */
export function zoneName(zone: string): string {
    return getCommonTimezones().find((z) => z.value === zone)?.label ?? zone;
}

/**
 * Where the window's minutes are read: the stored zone; with none stored, UTC (the hold's own fallback) until a change here
 * stores the browser's; with the zone unread, said so (the server still reads its own and stores the browser's only when none
 * is stored).
 */
export function zoneWords(timezone: string | null | undefined, browserZone: string): string {
    if (typeof timezone === 'string') return `in ${zoneName(timezone)}`;
    if (timezone === null) return `in UTC until a change here saves your browser's time zone, ${zoneName(browserZone)}`;
    return 'in your saved time zone, which could not be read';
}

// ── A save that failed ──

/** The words under a switch whose save failed: what stayed as it was, and why. */
export function switchNotSaved(category: MutableCategory, channel: KindChannel, e: unknown): string {
    return `${KIND_WORDS[category].title}: ${CHANNEL_WORD[channel]} was not changed. ${serverSentence(e, 'Try again.')}`;
}

export function quietNotSaved(e: unknown): string {
    return `Quiet hours were not changed. ${serverSentence(e, 'Try again.')}`;
}

/** The answer of notifications:set_quiet_hours, as far as the card reads it. */
export interface QuietHoursSaved { quietHours: QuietWindow | null; timezone: string | null }

export function landQuietSaved(raw: unknown): QuietHoursSaved | null {
    if (!isRecord(raw)) return null;
    const q = raw.quietHours;
    const quietHours = q === null ? null : isRecord(q) && isQuietWindow(q.start as number, q.end as number) ? { start: q.start as number, end: q.end as number } : undefined;
    if (quietHours === undefined) return null;
    const timezone = typeof raw.timezone === 'string' && raw.timezone !== '' ? raw.timezone : null;
    return { quietHours, timezone };
}
