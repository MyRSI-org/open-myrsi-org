/**
 * The single source of truth for which `discordConfig` keys are tenant-writable and
 * which are safe to hand a client.
 *
 * WHY THIS FILE EXISTS. A new `discordConfig` key has to be declared in three places
 * that had no connection to each other, and missing any one of them fails SILENTLY,
 * in three different ways:
 *
 *   1. `updateDiscordSettings` (lib/db/system.ts) — the write allowlist. Missing ⇒
 *      the save is silently discarded and the field never persists.
 *   2. `stripSecrets` (api/query.ts) — the read-back allowlist rebuild. Missing ⇒ the
 *      value saves correctly but never reaches the client, so the admin console field
 *      reverts to blank and it looks like the save failed. The comment there records
 *      that this exact failure already shipped once, for
 *      `defaultOperationAnnounceChannelId`.
 *   3. `transformSettingsRow` — the org export. Missing ⇒ the setting is
 *      silently dropped from an export and lost on re-import.
 *
 * Those three lists had already drifted before this file existed: the exporter was
 * missing `defaultOperationAnnounceChannelId`, so an org export/import silently lost
 * it. Deriving all three from here fixes that drift and stops the next one.
 *
 * `tests/discordConfigKeyParity.test.ts` pins the three sites to these constants.
 *
 * ADDING A KEY: add it to `TENANT_WRITABLE_DISCORD_KEYS` and to the `DiscordConfig`
 * type in types.ts. Nothing else. A key that is a SECRET (a token, a client secret)
 * does NOT belong here.
 */

/**
 * Channel/role ids the tenant dashboard's Discord settings tab may write.
 *
 * Deliberately excludes `clientId`, `guildId`, `botToken` and `clientSecret`: those
 * are owner-portal identity/credentials, and letting a tenant admin write them would
 * repoint the org's whole Discord integration.
 */
export const TENANT_WRITABLE_DISCORD_KEYS = [
    'newRequestChannelId',
    'intelChannelId',
    'eamChannelId',
    'defaultOperationAnnounceChannelId',
    'craftingRequestChannelId',
    'eamPingRoleId',
    'operationAnnouncePingRoleId',
    // The org's channel for each kind of notice (lib/alertRoutes.ts NOTICE_ROUTES; posted by
    // lib/db/notificationRooms.ts). The org chooses a channel per kind and nothing else.
    'noticeWorkChannelId',
    'noticeAboutMeChannelId',
    'noticeOpsDutyChannelId',
    'noticeOrgBusinessChannelId',
    'noticeTradeChannelId',
    // The comms log's mirror channel, then the category an operation's channel is made under.
    'commsLogChannelId',
    'opChannelCategoryId',
] as const;

export type TenantWritableDiscordKey = typeof TENANT_WRITABLE_DISCORD_KEYS[number];

/**
 * What may be returned to an authed client, and what rides an org export.
 *
 * `clientId` is the public OAuth application id — non-secret by construction (it is
 * in the OAuth URL every user visits) and needed by the login button, but NOT
 * tenant-writable. Everything else here is a channel or role id: non-secret, but
 * only meaningful to someone already inside the org.
 */
export const CLIENT_SAFE_DISCORD_KEYS = [
    'clientId',
    ...TENANT_WRITABLE_DISCORD_KEYS,
] as const;

export type ClientSafeDiscordKey = typeof CLIENT_SAFE_DISCORD_KEYS[number];

/**
 * The ONE sentence the server answers when an org has no bot token / guild id
 * (`lib/discord.ts listGuildChannels` → `{ channels: [], error: <this>, guildId: null }`).
 * The setup wizard's alerts step keys its NOT-CONFIGURED state on it — a different screen
 * from "the list did not come back" — so the server and the client MUST share the literal:
 * two copies drifted green once. Lives here because this module is dependency-free and
 * imported by both programs; never re-type the sentence anywhere.
 */
export const DISCORD_BOT_NOT_CONFIGURED_MESSAGE = 'Discord bot is not configured for this organization.';

/**
 * A Discord snowflake: 17-19 digits. Same shape the per-service-type channel
 * override already validates with (api/actions/admin.ts).
 */
export const DISCORD_SNOWFLAKE_RE = /^\d{17,19}$/;

/** The shape of a Discord id in an ADDRESS the bot calls (a guild, member, role, channel, message or event): digits alone. */
const DISCORD_ID_RE = /^[0-9]{17,20}$/;
export function isDiscordId(v: unknown): v is string {
    return typeof v === 'string' && DISCORD_ID_RE.test(v);
}

/**
 * The Discord ids of a config the OWNER PORTAL writes: the server and the application beside the tenant's own keys. Checked at the
 * write (updateDiscordSettings) and before an org is created on one (org:create), so a bad id is refused before anything is made.
 * Answers every id the config sends as it is to be STORED, judged as the tenant's save judges its own (sameDiscordValue): an
 * unchanged id (the same shape and the same value) trimmed where it is an id and a legacy value as it is, so a stored value from
 * before the rule never blocks another field; a changed one (a one-item list or a number included) refused unless it is an id,
 * else trimmed (null is a clear). An address takes digits alone, so a padded id stored as it was pasted would be a save that says
 * saved and a bot that never calls.
 */
export const PORTAL_DISCORD_ID_KEYS: readonly string[] = ['guildId', 'clientId', ...TENANT_WRITABLE_DISCORD_KEYS];
export function assertDiscordConfigIds(config: Record<string, unknown> | null | undefined, stored: Record<string, unknown> = {}): Record<string, unknown> {
    const ids: Record<string, unknown> = {};
    for (const key of PORTAL_DISCORD_ID_KEYS) {
        if (!config || !Object.hasOwn(config, key)) continue;
        const field = key === 'guildId' ? 'the server' : key === 'clientId' ? 'the application' : key;
        ids[key] = sameDiscordValue(config[key], stored[key]) ? keptDiscordValue(config[key], field) : normaliseDiscordSnowflake(config[key], field);
    }
    return ids;
}

/**
 * Whether a Discord id arrives as stored: both empty, or the same shape holding the same value. (A padded id sent beside the
 * same id stored trimmed is a change, and the change stores it trimmed: either way the id is stored as one.) A list or a number
 * never compares equal to a stored string, so it is judged as the change it is.
 */
export function sameDiscordValue(incoming: unknown, stored: unknown): boolean {
    const empty = (v: unknown) => v == null || v === '';
    if (empty(incoming) || empty(stored)) return empty(incoming) && empty(stored);
    if (typeof incoming !== typeof stored || Array.isArray(incoming) !== Array.isArray(stored)) return false;
    return typeof incoming === 'object' ? JSON.stringify(incoming) === JSON.stringify(stored) : incoming === stored;
}

/** An unchanged Discord id: stored trimmed where it is an id; a legacy value (from before the check) as it is. */
export function keptDiscordValue(incoming: unknown, field: string): unknown {
    if (typeof incoming !== 'string' || incoming.trim() === '') return incoming;
    try { return normaliseDiscordSnowflake(incoming, field); } catch { return incoming; }
}

/**
 * Normalise one tenant-supplied channel/role id.
 *
 * Returns `null` for empty (an explicit "clear this setting"), the trimmed string
 * when it is a valid snowflake, and THROWS otherwise — because these values are
 * interpolated straight into Discord API paths (`/channels/${id}/messages`) and into
 * mention markup, and a silently-stored junk value surfaces later as "the bot doesn't
 * post" with nothing in the logs.
 *
 * Only applied to values actually present in the payload, so saving one field never
 * fails because a DIFFERENT field holds legacy junk from before this validation.
 */
export function normaliseDiscordSnowflake(value: unknown, fieldName: string): string | null {
    if (value == null) return null;
    // A string alone: a JSON number this long has already lost its last digits, so it is some other id.
    const str = typeof value === 'string' ? value.trim() : null;
    if (str === '') return null;
    if (str === null || !DISCORD_SNOWFLAKE_RE.test(str)) {
        throw new Error(`Invalid Discord ID for ${fieldName}. Must be a 17-19 digit numeric ID (or empty to clear).`);
    }
    return str;
}
