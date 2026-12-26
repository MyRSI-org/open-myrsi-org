/**
 * Member notification settings, the server half. Server only.
 *
 * Every helper starts `if (!organizationId) throw`, every read and write is scoped by organization_id AND the member, and
 * the member is always the caller the dispatcher forced (`userId`), never a client value; a member reads and writes only
 * their own settings. The words (the kinds, the ten switches, the defaults, effectivePush, the quiet window) are
 * lib/notificationPrefs.ts.
 *
 * Honest: readPrefsFor throws when it cannot read, so notify() can tell "no choices stored" from "could not tell" (a
 * failed read sends no push: quieter, never louder); readOwnSettings leaves a part it could not read out of its answer,
 * never a default in its place.
 *
 * Never imports the lib/db.ts barrel or lib/db/users.ts at the top: notify() reads this file, and both sit above it.
 */
import { supabase } from './common.js';
import { log } from '../log.js';
import { botTokenIsHere } from '../installation.js';
import { isValidTimezone } from '../time.js';
import { canReceiveEam } from '../eam.js';
import { roleGrantsOf } from '../officeGrants.js';
import { MUTABLE_CATEGORIES, PREFERENCE_SWITCHES, CATEGORY_DEFAULTS, effectivePush, isQuietWindow } from '../notificationPrefs.js';
import type { KindSetting, MutableCategory, NotificationSettings, PreferenceSwitch, QuietWindow } from '../notificationPrefs.js';

/**
 * The columns every reader of a member's choices needs: the member, the ten switches, the window, and the cached DM channel
 * and the last Discord refusal, so notify()'s one read serves the push, quiet hours and the private message. The channel id
 * never leaves the server: readOwnSettings answers without it.
 */
export const PREFS_SELECT = 'user_id, push_work, push_about_me, push_ops_duty, push_org_business, push_trade, discord_work, discord_about_me, discord_ops_duty, discord_org_business, discord_trade, quiet_start, quiet_end, discord_dm_channel_id, discord_failed_at';

/** One member's stored choices, as PREFS_SELECT reads them. NULL in a switch is the default. */
export interface StoredPrefs {
    user_id: number;
    push_work: boolean | null;
    push_about_me: boolean | null;
    push_ops_duty: boolean | null;
    push_org_business: boolean | null;
    push_trade: boolean | null;
    discord_work: boolean | null;
    discord_about_me: boolean | null;
    discord_ops_duty: boolean | null;
    discord_org_business: boolean | null;
    discord_trade: boolean | null;
    quiet_start: number | null;
    quiet_end: number | null;
    /** The bot's DM channel with the member, cached (server only, never answered). */
    discord_dm_channel_id: string | null;
    /** The last time Discord refused a private message to the member. */
    discord_failed_at: string | null;
}

interface CategoryColumns {
    work: PreferenceSwitch;
    about_me: PreferenceSwitch;
    ops_duty: PreferenceSwitch;
    org_business: PreferenceSwitch;
    trade: PreferenceSwitch;
}
const PUSH_COLUMN: Readonly<CategoryColumns> = {
    work: 'push_work', about_me: 'push_about_me', ops_duty: 'push_ops_duty', org_business: 'push_org_business', trade: 'push_trade',
};
const DISCORD_COLUMN: Readonly<CategoryColumns> = {
    work: 'discord_work', about_me: 'discord_about_me', ops_duty: 'discord_ops_duty', org_business: 'discord_org_business', trade: 'discord_trade',
};

/** Members a chunk: postgrest serialises .in() into the request URI. */
const PREFS_CHUNK = 100;

const isMemberId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/** Whether a notice of this kind pushes for this member (no stored row: the default reading). */
export function pushOn(prefs: StoredPrefs | undefined, category: MutableCategory): boolean {
    return effectivePush(prefs ? prefs[PUSH_COLUMN[category]] : null, category);
}

/** Whether a notice of this kind goes to this member's Discord (a stored switch, else the default: off for every kind). */
export function discordOn(prefs: StoredPrefs | undefined, category: MutableCategory): boolean {
    const stored = prefs ? prefs[DISCORD_COLUMN[category]] : null;
    return typeof stored === 'boolean' ? stored : CATEGORY_DEFAULTS[category].discord;
}

/**
 * The stored choices of these members in this org, one read per 100 (a member with no row is absent: every switch the
 * default). Throws when any chunk cannot be read: the caller decides what "could not tell" means, never this reader.
 */
export async function readPrefsFor(organizationId: string, userIds: readonly number[]): Promise<Map<number, StoredPrefs>> {
    if (!organizationId) throw new Error('readPrefsFor: organizationId is required');
    const ids = [...new Set(userIds.filter(isMemberId))];
    const map = new Map<number, StoredPrefs>();
    for (let i = 0; i < ids.length; i += PREFS_CHUNK) {
        const chunk = ids.slice(i, i + PREFS_CHUNK);
        const { data, error } = await supabase.from('notification_preferences')
            .select(PREFS_SELECT)
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .limit(PREFS_CHUNK);
        if (error) throw new Error(`readPrefsFor: the preferences could not be read (${error.code ?? 'no code'})`);
        for (const row of (data ?? []) as unknown as StoredPrefs[]) map.set(row.user_id, row);
    }
    return map;
}

// ── The member's own settings (the notification_settings subset) ──

// The read's shape (KindSetting, QuietWindow, NotificationSettings) lives in the pure words so the browser reads it too.
export type { KindSetting, QuietWindow, NotificationSettings } from '../notificationPrefs.js';

export interface SettingsViewer {
    id: number;
    permissions?: readonly string[] | null;
    officePermissions?: readonly string[] | null;
}

const kindsOf = (row: StoredPrefs | null): KindSetting[] => MUTABLE_CATEGORIES.map((category) => {
    const push = row ? row[PUSH_COLUMN[category]] : null;
    const discord = row ? row[DISCORD_COLUMN[category]] : null;
    return {
        category,
        push: effectivePush(push, category),
        pushIsDefault: push === null,
        discord: discord === null ? CATEGORY_DEFAULTS[category].discord : discord,
        discordIsDefault: discord === null,
    };
});

const windowOf = (row: StoredPrefs | null): QuietWindow | null =>
    row && isQuietWindow(row.quiet_start, row.quiet_end) ? { start: row.quiet_start as number, end: row.quiet_end as number } : null;

interface RowRead { data: unknown; error: { code?: string } | null }

/** A one-row read that rejected is a read that failed, never an answer. */
async function readRow(query: PromiseLike<RowRead>): Promise<RowRead> {
    try {
        return await query;
    } catch {
        return { data: null, error: { code: 'thrown' } };
    }
}

/**
 * Whether the org has a Discord bot connected (a `botToken` stored in its `discordConfig`, encrypted at rest; only its
 * presence is read, never the token). Org-scoped; null when the read fails, never a guess.
 */
export async function readOrgHasBot(organizationId: string): Promise<boolean | null> {
    if (!organizationId) throw new Error('readOrgHasBot: organizationId is required');
    if (botTokenIsHere()) return true;
    // The one field (`->`, its JSON type kept): a value that is no object answers null, as it read none before.
    const read = await readRow(supabase.from('settings').select('botToken:value->botToken')
        .eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle());
    if (read.error) {
        log.warn('readOrgHasBot: the org\'s Discord settings could not be read', { organizationId, code: read.error.code });
        return null;
    }
    const botToken = (read.data as { botToken?: unknown } | null)?.botToken;
    return typeof botToken === 'string' && botToken.trim() !== '';
}

/** The caller's own settings. Self only: `viewer` is the server-resolved session member, never a query value. */
export async function readOwnSettings(organizationId: string, viewer: SettingsViewer): Promise<NotificationSettings> {
    if (!organizationId) throw new Error('readOwnSettings: organizationId is required');
    if (!isMemberId(viewer?.id)) throw new Error('readOwnSettings: the member is required');
    const userId = viewer.id;
    const [prefs, member, hasBot] = await Promise.all([
        readRow(supabase.from('notification_preferences').select(PREFS_SELECT)
            .eq('organization_id', organizationId).eq('user_id', userId).maybeSingle()),
        readRow(supabase.from('users').select('timezone')
            .eq('organization_id', organizationId).eq('id', userId).maybeSingle()),
        readOrgHasBot(organizationId),
    ]);
    const out: NotificationSettings = { receivesEmergency: canReceiveEam(roleGrantsOf(viewer)) };
    if (prefs.error) {
        log.warn('readOwnSettings: the preferences could not be read; left out', { organizationId, userId, code: prefs.error.code });
    } else {
        const row = (prefs.data ?? null) as unknown as StoredPrefs | null;
        out.kinds = kindsOf(row);
        out.quietHours = windowOf(row);
        out.discordFailedAt = typeof row?.discord_failed_at === 'string' ? row.discord_failed_at : null;
    }
    if (hasBot !== null) out.discordAvailable = hasBot;
    const memberRow = member.data as { timezone?: unknown } | null;
    if (member.error || !memberRow) {
        log.warn('readOwnSettings: the stored zone could not be read; left out', { organizationId, userId, code: member.error?.code });
    } else {
        out.timezone = typeof memberRow.timezone === 'string' && memberRow.timezone !== '' ? memberRow.timezone : null;
    }
    return out;
}

// ── The member's own writes (notifications:set_preferences, notifications:set_quiet_hours) ──

/** A refusal the screen shows in words: never a write. */
function refuse(words: string): never {
    throw new Error(words);
}

/**
 * What is wrong with a switch patch, in words, or null when it may be written: a plain object naming at least one of the
 * ten switches and nothing else, each true, false or null. The action answers its words as a 400 (api/actions/badRequest);
 * setOwnPrefs checks again before it writes.
 */
export function preferencePatchProblem(patch: unknown): string | null {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return 'Choose at least one setting to change.';
    const entries = Object.entries(patch as Record<string, unknown>);
    if (entries.length === 0) return 'Choose at least one setting to change.';
    for (const [key, value] of entries) {
        if (!PREFERENCE_SWITCHES.some((s) => s === key)) return 'That is not a notification setting.';
        if (value !== true && value !== false && value !== null) return 'Each setting is on, off or the default.';
    }
    return null;
}

/** What is wrong with a quiet window, in words, or null: null (off), or two different whole minutes, 0 to 1439. */
export function quietWindowProblem(window: unknown): string | null {
    if (window === null) return null;
    const w = (typeof window === 'object' ? window : {}) as { start?: unknown; end?: unknown } | undefined;
    return isQuietWindow(w?.start as number, w?.end as number) ? null : 'Quiet hours need a start and an end, at different times.';
}

/**
 * Set some of the caller's ten switches. Only those ten keys, each true, false or null (null restores the default); any
 * other key, or a value of any other shape, refuses the whole patch before anything is written. An upsert on the member's
 * own row: only the columns named change.
 */
export async function setOwnPrefs(organizationId: string, userId: number, patch: unknown): Promise<{ updated: PreferenceSwitch[] }> {
    if (!organizationId) throw new Error('setOwnPrefs: organizationId is required');
    if (!isMemberId(userId)) throw new Error('setOwnPrefs: the member is required');
    const problem = preferencePatchProblem(patch);
    if (problem !== null) refuse(problem);
    const row: Record<string, unknown> = {};
    const updated: PreferenceSwitch[] = [];
    for (const column of PREFERENCE_SWITCHES) {
        if (!Object.prototype.hasOwnProperty.call(patch, column)) continue;
        row[column] = (patch as Record<string, unknown>)[column];
        updated.push(column);
    }
    const { error } = await supabase.from('notification_preferences')
        .upsert({ ...row, organization_id: organizationId, user_id: userId, updated_at: new Date().toISOString() }, { onConflict: 'organization_id,user_id' });
    if (error) {
        log.error('setOwnPrefs: the write failed', { organizationId, userId, code: error.code });
        refuse('Your notification settings could not be saved. Try again.');
    }
    return { updated };
}

export interface QuietHoursResult {
    quietHours: QuietWindow | null;
    /** The zone the window runs on (null: none stored, so UTC). */
    timezone: string | null;
    /** True when this call stored the browser's zone because none was stored: the screen says so. */
    timezoneSaved: boolean;
}

/**
 * Set or clear the caller's quiet hours. A window is two minutes after local midnight, 0 to 1439 and different
 * (isQuietWindow, 040's CHECK); null turns quiet hours off. Setting a window when the member has no stored zone stores the
 * browser's zone, if isValidTimezone accepts it, through updateUserPreferences (the one writer of users.timezone); with
 * none it runs on UTC until one is saved.
 */
export async function setQuietHours(organizationId: string, userId: number, window: unknown, browserZone?: unknown): Promise<QuietHoursResult> {
    if (!organizationId) throw new Error('setQuietHours: organizationId is required');
    if (!isMemberId(userId)) throw new Error('setQuietHours: the member is required');
    const problem = quietWindowProblem(window);
    if (problem !== null) refuse(problem);
    const w = window as { start: number; end: number } | null;
    const next: QuietWindow | null = w === null ? null : { start: w.start, end: w.end };

    let timezone: string | null = null;
    let timezoneSaved = false;
    if (next !== null) {
        const { data, error } = await supabase.from('users').select('timezone')
            .eq('organization_id', organizationId).eq('id', userId).maybeSingle();
        if (error || !data) {
            log.error('setQuietHours: the stored zone could not be read', { organizationId, userId, code: error?.code });
            refuse('Your quiet hours could not be saved. Try again.');
        }
        const stored = (data as { timezone?: unknown }).timezone;
        timezone = typeof stored === 'string' && stored !== '' ? stored : null;
    }

    const { error } = await supabase.from('notification_preferences').upsert({
        organization_id: organizationId, user_id: userId,
        quiet_start: next?.start ?? null, quiet_end: next?.end ?? null, updated_at: new Date().toISOString(),
    }, { onConflict: 'organization_id,user_id' });
    if (error) {
        log.error('setQuietHours: the write failed', { organizationId, userId, code: error.code });
        refuse('Your quiet hours could not be saved. Try again.');
    }
    // The zone is stored only once the window is: a refused window never leaves the member's zone changed behind it. A
    // zone that cannot be stored leaves the saved window on UTC, and the answer says no zone (never a zone not kept).
    if (next !== null && timezone === null && isValidTimezone(browserZone)) {
        try {
            // Loaded at the call: lib/db/users.ts sits above notify(), which reads this file.
            const { updateUserPreferences } = await import('./users.js');
            await updateUserPreferences(userId, { timezone: browserZone });
            timezone = browserZone;
            timezoneSaved = true;
        } catch (err) {
            log.warn('setQuietHours: the zone could not be stored; the window runs on UTC', { organizationId, userId, code: (err as { code?: unknown }).code });
        }
    }
    return { quietHours: next, timezone, timezoneSaved };
}

// ── A member gone ──

/**
 * A member gone (the departure, a move to the Client role, a permanent ban, the owner's tools, the portal's removal, and
 * deleteUser): their held pushes and their digest row (the address with it) are deleted and the cached Discord DM channel
 * cleared; their choices stay with the kept users row for a member who comes back. `withPreferences` (deleteUser alone)
 * deletes the choices too: users are soft-deleted, so 040's cascade never fires. Every step runs; any failure throws after
 * the rest (each caller says what it does with that).
 */
export async function notificationSettingsMemberGone(organizationId: string, userId: number, opts: { withPreferences?: boolean } = {}): Promise<void> {
    if (!organizationId) throw new Error('notificationSettingsMemberGone: organizationId is required');
    if (!isMemberId(userId)) throw new Error('notificationSettingsMemberGone: a member id is required');
    const steps: Array<[string, () => PromiseLike<{ error: { code?: string } | null }>]> = [
        ['holds', () => supabase.from('notification_push_holds').delete().eq('organization_id', organizationId).eq('user_id', userId)],
        ['digest', () => supabase.from('notification_digest_subscriptions').delete().eq('organization_id', organizationId).eq('user_id', userId)],
        opts.withPreferences
            ? ['preferences', () => supabase.from('notification_preferences').delete().eq('organization_id', organizationId).eq('user_id', userId)]
            : ['dm channel', () => supabase.from('notification_preferences').update({ discord_dm_channel_id: null }).eq('organization_id', organizationId).eq('user_id', userId)],
    ];
    const failed: string[] = [];
    for (const [label, run] of steps) {
        try {
            const { error } = await run();
            if (error) { failed.push(label); log.error(`notificationSettingsMemberGone: ${label} failed`, { organizationId, userId, code: error.code }); }
        } catch (err) {
            failed.push(label);
            log.error(`notificationSettingsMemberGone: ${label} failed`, { organizationId, userId, err });
        }
    }
    if (failed.length > 0) throw new Error(`notificationSettingsMemberGone: ${failed.join(', ')} failed`);
}
