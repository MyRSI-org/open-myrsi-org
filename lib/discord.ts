
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DiscordRole, type BotChecklist, type GuildChannelSummary, type ListGuildChannelsResult } from '../types.js';
import { supabase, handleSupabaseError, getSystemRoles } from './db/common.js';
import { cache } from './cache.js';

import { getOrgSecret, getOrgSecrets, readBotSecrets } from './secrets.js';
import { DISCORD_SNOWFLAKE_RE, DISCORD_BOT_NOT_CONFIGURED_MESSAGE, isDiscordId } from './discordConfigKeys.js';
import { log as baseLog } from './log.js';
import { holdRoleSync, releaseRoleSync } from './discordRoleHold.js';
import { admitDiscordCall, noteDiscordAnswer, noteDiscordCredential, DISCORD_PLATFORM_SCOPE, type DiscordCallScope } from './discordRestGuard.js';

const log = baseLog.child({ module: 'lib.discord' });

const API_ENDPOINT = 'https://discord.com/api/v10';

/** An address holding something that is not a Discord id. Never carries the value: it is stored data. */
export class DiscordAddressRefused extends Error {
    constructor() {
        super('A saved Discord id is not a Discord id.');
        this.name = 'DiscordAddressRefused';
    }
}

/**
 * The ONLY way an address the bot calls is built from a value, as a tag on the path. Every value must be a Discord id, so nothing
 * stored can add a path, a query or a `.` and steer what the org's bot does (`DELETE .../roles/.` is a kick). A value that is not one
 * throws before any request; every caller answers that as its own failure.
 */
export function discordUrl(strings: TemplateStringsArray, ...ids: unknown[]): string {
    return API_ENDPOINT + strings.reduce((path, part, i) => {
        if (i === 0) return part;
        const id = ids[i - 1];
        if (!isDiscordId(id)) throw new DiscordAddressRefused();
        return path + id + part;
    }, '');
}

/** What a send or an edit answers when the saved channel (or message) is not a Discord id. */
const BAD_CHANNEL_WORDS = 'The saved Discord channel is not a Discord channel id. Choose the channel again.';

// Build the canonical global Discord avatar URL for a user.
// - Always uses the global user avatar (cdn.discordapp.com/avatars/{id}/{hash}),
//   never guild-specific (cdn.discordapp.com/guilds/.../users/.../avatars),
//   because guild avatars disappear when a user leaves or edits their per-server
//   profile and produce broken images in our cached URLs.
// - Falls back to Discord's index-derived default avatar (`embed/avatars/{n}.png`)
//   when the user has no avatar set; these URLs are permanent and never 404.
export function buildGlobalAvatarUrl(discordUser: { id: string; avatar?: string | null; discriminator?: string | null }): string {
    const { id, avatar, discriminator } = discordUser;
    if (avatar) {
        const ext = avatar.startsWith('a_') ? 'gif' : 'png';
        return `https://cdn.discordapp.com/avatars/${id}/${avatar}.${ext}`;
    }
    // No avatar — use Discord's default. Post-username-migration (discriminator === '0'
    // or absent) Discord keys defaults by (snowflake >> 22) % 6; legacy accounts use
    // `parseInt(discriminator) % 5`.
    try {
        if (!discriminator || discriminator === '0') {
            const idx = Number((BigInt(id) >> 22n) % 6n);
            return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
        }
        const idx = parseInt(discriminator, 10) % 5;
        return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
    } catch {
        return 'https://cdn.discordapp.com/embed/avatars/0.png';
    }
}

// Cache the event banner image as base64 data URI (loaded once at startup)
let eventBannerDataUri: string | null = null;
function getEventBannerDataUri(): string | null {
    if (eventBannerDataUri) return eventBannerDataUri;
    try {
        const imagePath = join(process.cwd(), 'dist', 'media', 'discord-event-banner.jpg');
        const imageBuffer = readFileSync(imagePath);
        eventBannerDataUri = `data:image/jpeg;base64,${imageBuffer.toString('base64')}`;
        return eventBannerDataUri;
    } catch {
        // Fallback: try from public dir (dev mode)
        try {
            const imagePath = join(process.cwd(), 'public', 'media', 'discord-event-banner.jpg');
            const imageBuffer = readFileSync(imagePath);
            eventBannerDataUri = `data:image/jpeg;base64,${imageBuffer.toString('base64')}`;
            return eventBannerDataUri;
        } catch {
            log.warn('event banner image not found');
            return null;
        }
    }
}

// ── What Discord answers when it refuses ─────────────────────────────────────────────────
// Its words are free text that can name people, channels and servers: nobody is shown them and no log holds them. A refusal is its
// status and Discord's numeric code, and what a caller may say about it is ours. No Discord id goes into a log either.

/** Discord's numeric code in a refusal's body, or null. */
function refusalCodeOf(body: unknown): number | null {
    const code = (body as { code?: unknown } | null)?.code;
    return typeof code === 'number' && Number.isSafeInteger(code) ? code : null;
}

const refusalCode = async (response: Response): Promise<number | null> => refusalCodeOf(await response.json().catch(() => null));

/** The refusals worth naming, by Discord's documented code. */
const REFUSAL_WORDS: Readonly<Record<number, string>> = Object.freeze({
    10003: 'Discord no longer has that channel.',
    10008: 'Discord no longer has that message.',
    50001: 'The Discord bot cannot see that channel.',
    50013: 'The Discord bot is not allowed to do that there.',
    30038: 'The Discord server has too many scheduled events still to come. Remove one in Discord, then try again.',
    50035: 'Discord could not take what was sent. Check what was entered (its length, its time and its links) and try again.',
});

/** What a refusal means, in our words. */
export function refusalWords(status: number, code: number | null): string {
    if (status === 401) return 'Discord rejected the bot token.';
    if (status === 429) return 'Discord is limiting requests. Try again shortly.';
    if (code !== null && Object.hasOwn(REFUSAL_WORDS, code)) return REFUSAL_WORDS[code];
    if (status >= 500) return `Discord is having issues (HTTP ${status}). Try again shortly.`;
    return `Discord refused the request (HTTP ${status}${code !== null ? `, code ${code}` : ''}).`;
}

// Rate-limited queue for Discord API calls (respects 10 role changes per 10 seconds per guild)
//
// Every queue here is an org's own, keyed on the org beside the server or the channel. An org types its server and channel ids
// itself, so a queue shared by the id alone would let one org's calls hold up another's; and Discord's limits are per bot, which
// is the org's own.
const queueKey = (organizationId: string | null | undefined, discordId: string): string => `${organizationId || 'platform'}:${discordId}`;
const guildRoleQueues = new Map<string, Promise<void>>();
const ROLE_CHANGE_DELAY_MS = 1100; // ~1 second between role changes to stay under rate limits

async function enqueueGuildRoleChange(organizationId: string | undefined, guildId: string, fn: () => Promise<void>): Promise<void> {
    const key = queueKey(organizationId, guildId);
    const prev = guildRoleQueues.get(key) || Promise.resolve();
    const next = prev.then(async () => {
        await fn();
        await new Promise(resolve => setTimeout(resolve, ROLE_CHANGE_DELAY_MS));
    }).catch(err => {
        log.error('queued role change failed', { err });
    });
    guildRoleQueues.set(key, next);
    return next;
}

// Per-channel queue for message + reaction calls. Discord enforces 5 msgs / 5s
// per channel; chaining a post with three reaction PUTs through the same queue
// guarantees we stay under that ceiling even when multiple ops are created
// back-to-back. Returns the awaited result of `fn` so callers can read e.g.
// the new message ID, as soon as `fn` settles: the spacing after it is the
// next call's wait, never the caller's. `organizationId` is whose bot posts (null: the platform's).
const channelPostQueues = new Map<string, Promise<unknown>>();
const CHANNEL_POST_DELAY_MS = 250;

export async function enqueueChannelPost<T>(channelId: string, fn: () => Promise<T>, organizationId: string | null): Promise<T> {
    const key = queueKey(organizationId, channelId);
    const prev = channelPostQueues.get(key) || Promise.resolve();
    const run = prev.then(() => fn());
    // Track the chain without the result type — failures propagate to the
    // current caller via `await run`, but the chain itself just needs a
    // resolved promise to continue from, the spacing after a call that landed included.
    channelPostQueues.set(key, run.then(
        () => new Promise(resolve => setTimeout(resolve, CHANNEL_POST_DELAY_MS)),
        () => undefined,
    ));
    return run;
}

// All Discord API calls go through this wrapper so a hung/black-holing socket can
// never stall a serialized queue (enqueueGuildRoleChange / enqueueChannelPost)
// indefinitely — without a timeout one wedged request blocks every subsequent
// role sync or op announcement for that guild/channel forever, and leaks the
// promise. An AbortController bounds each request; the queues' existing .catch
// then releases the tail so the chain keeps moving.
//
// Every call also passes the platform-wide REST guard: a token Discord rejected, a caller held for its invalid answers, a route
// Discord limited or the platform ceiling answers a refusal of our own (`isHeldAnswer`) and no request leaves. Each real answer
// is told to the guard. `scope` names the org a call is made for when its header cannot (the OAuth exchange); a bot token's org
// is told by lib/secrets.ts when it resolves the token.
export const DISCORD_FETCH_TIMEOUT_MS = 10_000;
export async function discordFetch(input: string, init?: RequestInit, scope?: DiscordCallScope): Promise<Response> {
    // The call holds a slot in the guard's counts from here until its answer is told (a burst is counted in flight).
    const admitted = await admitDiscordCall(input, init, scope);
    if (admitted.held) return admitted.held;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCORD_FETCH_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
    let res: Response;
    try {
        // The timer is NOT cleared at the headers: the body is read under the same bound (the signal aborts a body that
        // stalls, which would otherwise hold its queue slot for undici's 300 s). Once the body is read the abort is a no-op,
        // and the timer is unref'd, so it never holds the process.
        res = await fetch(input, { ...init, signal: controller.signal });
    } catch (err) {
        clearTimeout(timer);
        admitted.slot.release();
        throw err;
    }
    noteDiscordAnswer(input, init, res, scope);
    admitted.slot.release();
    return res;
}

// An org's OAuth client that Discord answered invalid_client (a 401 on Discord's count of invalid requests) is not offered to
// Discord again for OAUTH_INVALID_CLIENT_HOLD_MS: each sign-in in that time throws the same error at once. The hold is keyed on
// the org AND a hash of the client id and secret, so saving the right secret ends it at once. Never the secret itself.
export const OAUTH_INVALID_CLIENT_HOLD_MS = 5 * 60_000;
const oauthClientHolds = new Map<string, number>();
const oauthClientKey = (organizationId: string | undefined, clientId: string, clientSecret: string): string =>
    `${organizationId || 'global'}:${createHash('sha256').update(`${clientId}\u0000${clientSecret}`).digest('hex').slice(0, 32)}`;

/** Test seam: no OAuth client is held. */
export function _resetOAuthClientHolds(): void {
    oauthClientHolds.clear();
}

export async function exchangeCodeForToken(code: string, redirectUri: string, organizationId?: string) {
    const { DISCORD_CLIENT_ID: clientId, DISCORD_CLIENT_SECRET: clientSecret } = await getOrgSecrets(organizationId, ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET']);

    if (!clientId || !clientSecret) {
        log.error('oauth credentials missing', { organizationId: organizationId || 'global', hasClientId: !!clientId, hasClientSecret: !!clientSecret });
        throw new Error("Server configuration error for Discord authentication.");
    }

    const trimmedClientId = clientId.trim();
    const trimmedClientSecret = clientSecret.trim();
    const holdKey = oauthClientKey(organizationId, trimmedClientId, trimmedClientSecret);
    const heldUntil = oauthClientHolds.get(holdKey);
    if (heldUntil !== undefined) {
        if (heldUntil > Date.now()) throw new Error('Discord OAuth failed: invalid_client');
        oauthClientHolds.delete(holdKey);
    }

    const body = new URLSearchParams({
        client_id: trimmedClientId,
        client_secret: trimmedClientSecret,
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: redirectUri,
    }).toString();

    // The exchange carries no credential in a header: its org is named, so a client secret rotated per sign-in still counts
    // toward that org at the REST guard.
    const scope: DiscordCallScope = { organizationId: organizationId || DISCORD_PLATFORM_SCOPE };
    const response = await discordFetch(discordUrl`/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
    }, scope);

    if (!response.ok) {
        // ONLY Discord's short machine code (an OAuth2 enum such as invalid_client / invalid_grant) goes anywhere, the log
        // included: error_description is free text. auth.ts maps the known codes to actionable messages.
        const body: unknown = await response.json().catch(() => null);
        const raw = (body as { error?: unknown } | null)?.error;
        const code = typeof raw === 'string' && /^[a-z_]{1,40}$/.test(raw) ? raw : 'unknown';
        log.error('token exchange failed', { organizationId: organizationId || 'global', status: response.status, code, redirectUri });
        if (code === 'invalid_client') {
            oauthClientHolds.delete(holdKey);
            oauthClientHolds.set(holdKey, Date.now() + OAUTH_INVALID_CLIENT_HOLD_MS);
            while (oauthClientHolds.size > 10_000) {
                const oldest = oauthClientHolds.keys().next().value;
                if (oldest === undefined) break;
                oauthClientHolds.delete(oldest);
            }
        }
        throw new Error(`Discord OAuth failed: ${code}`);
    }
    const granted = await response.json();
    // The access token Discord just minted is proven from the start and is this org's: the member's /users/@me read passes
    // the REST guard's ceiling as a known caller (only its hash is kept).
    const accessToken = (granted as { access_token?: unknown } | null)?.access_token;
    if (typeof accessToken === 'string' && accessToken.trim() !== '') {
        noteDiscordCredential(`Bearer ${accessToken}`, { organizationId: scope.organizationId, minted: true });
    }
    return granted;
}

export async function getDiscordUser(accessToken: string) {
    const response = await discordFetch(discordUrl`/users/@me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
        throw new Error('Failed to fetch Discord user');
    }
    return response.json();
}

// The bulk member sync's reads (admin:sync_all_member_roles, lib/db/memberRolesSync.ts): one queue per org and guild, each read
// MEMBER_READ_SPACING_MS after the last (about 4 a second), and a 429 waited out in its slot (Discord's retry_after, capped) and
// the same read tried again, up to MEMBER_READ_ATTEMPTS, never skipped. The wait holds the queue: the limit is the guild's. A
// single member's sync (admin:sync_user_roles, user:sync_roles) reads through the same queue, with a shorter patience: a person
// is waiting on the answer, so one 429 is waited out (at most SINGLE_MEMBER_READ_MAX_WAIT_MS) and tried once more.
const guildMemberReadQueues = new Map<string, Promise<unknown>>();
export const MEMBER_READ_SPACING_MS = 250;
export const MEMBER_READ_ATTEMPTS = 5;
const MEMBER_READ_MAX_WAIT_MS = 60_000;
export const SINGLE_MEMBER_READ_ATTEMPTS = 2;
export const SINGLE_MEMBER_READ_MAX_WAIT_MS = 10_000;

/** How a paced read waits out Discord's limit: the bulk run's patience, or a single member's. */
type ReadPatience = { attempts: number; maxWaitMs: number };
const RUN_PATIENCE: ReadPatience = { attempts: MEMBER_READ_ATTEMPTS, maxWaitMs: MEMBER_READ_MAX_WAIT_MS };
const SINGLE_PATIENCE: ReadPatience = { attempts: SINGLE_MEMBER_READ_ATTEMPTS, maxWaitMs: SINGLE_MEMBER_READ_MAX_WAIT_MS };

/** How long a 429 asks to wait, in ms: the body's retry_after (seconds), else the Retry-After header, else a second; capped. */
async function retryAfterMs(response: Response, maxWaitMs = MEMBER_READ_MAX_WAIT_MS): Promise<number> {
    const body: unknown = await response.json().catch(() => null);
    const fromBody = body !== null && typeof body === 'object' ? Number((body as { retry_after?: unknown }).retry_after) : NaN;
    const seconds = Number.isFinite(fromBody) && fromBody >= 0 ? fromBody : Number(response.headers.get('retry-after'));
    const ms = Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : 1000;
    return Math.min(Math.max(ms, MEMBER_READ_SPACING_MS), maxWaitMs);
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function pacedMemberRead(guildId: string, organizationId: string | undefined, read: () => Promise<Response>, patience: ReadPatience): Promise<Response> {
    const key = queueKey(organizationId, guildId);
    const prev = guildMemberReadQueues.get(key) ?? Promise.resolve();
    const run = prev.then(async () => {
        for (let attempt = 1; ; attempt++) {
            const response = await read();
            if (response.status !== 429 || attempt >= patience.attempts) return response;
            const waitMs = await retryAfterMs(response, patience.maxWaitMs);
            log.info('discord asked the member sync to wait', { organizationId: organizationId ?? null, waitMs, attempt });
            await pause(waitMs);
        }
    });
    guildMemberReadQueues.set(key, run.then(() => pause(MEMBER_READ_SPACING_MS), () => pause(MEMBER_READ_SPACING_MS)));
    return run;
}

/** Test seam: the member read queues start empty. */
export function _resetMemberReadQueues(): void {
    guildMemberReadQueues.clear();
}

/**
 * Discord rejected the org's bot token (401, or the REST guard's own 401 for a token it already rejected). A run over many
 * members stops at it: every later read would be refused the same way.
 */
export class DiscordTokenRejected extends Error {
    constructor() {
        super('Failed to fetch Discord member');
        this.name = 'DiscordTokenRejected';
    }
}

/**
 * A member as the org's guild holds them, or null when they are not in it. `paced`: through the guild's member read queue, a
 * 429 waited out and tried again: `true` with the bulk run's patience, `'single'` with a single member's. A 429 left after
 * the last attempt is said in our words.
 */
export async function getDiscordMember(discordUserId: string, organizationId?: string, options?: { paced?: boolean | 'single' }) {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);

    if (!botToken || !guildId) {
        throw new Error("Discord Bot Token or Guild ID not configured for member lookup.");
    }

    const url = discordUrl`/guilds/${guildId}/members/${discordUserId}`;
    const read = () => discordFetch(url, { headers: { Authorization: `Bot ${botToken}` } });
    const patience = options?.paced === 'single' ? SINGLE_PATIENCE : options?.paced ? RUN_PATIENCE : null;
    const response = patience ? await pacedMemberRead(guildId, organizationId, read, patience) : await read();

    if (!response.ok) {
        // If user is not in the guild, Discord API returns 404. This is not an error in our flow.
        if (response.status === 404) {
            log.info('a member is not in the org\'s Discord server', { organizationId: organizationId ?? null });
            return null;
        }
        log.error('failed to fetch discord member', { organizationId: organizationId ?? null, status: response.status, code: await refusalCode(response) });
        if (response.status === 429) throw new Error(refusalWords(429, null));
        if (response.status === 401) throw new DiscordTokenRejected();
        throw new Error('Failed to fetch Discord member');
    }

    return response.json();
}

export async function getDiscordUserById(discordUserId: string, organizationId?: string) {
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');

    if (!botToken) {
        throw new Error("Discord Bot Token not configured for user lookup.");
    }

    const response = await discordFetch(discordUrl`/users/${discordUserId}`, {
        headers: { Authorization: `Bot ${botToken}` },
    });

    if (!response.ok) {
        log.error('failed to fetch discord user', { organizationId: organizationId ?? null, status: response.status, code: await refusalCode(response) });
        throw new Error('Failed to fetch Discord user by ID');
    }

    return response.json();
}


export async function getDiscordRoles(organizationId?: string): Promise<DiscordRole[]> {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);

    if (!botToken && !guildId) {
        throw new Error('Discord is not configured. Add the bot token and server ID in the Admin console, under Connections › Discord.');
    }
    if (!botToken) {
        throw new Error('There is no bot token. Add it in the Admin console, under Connections › Discord.');
    }
    if (!guildId) {
        throw new Error('There is no server ID. Add it in the Admin console, under Connections › Discord.');
    }

    if (!isDiscordId(guildId)) throw new Error('The saved Discord server ID is not a Discord id. Correct it in the Admin console, under Connections › Discord.');
    let response: Response;
    try {
        response = await discordFetch(discordUrl`/guilds/${guildId}/roles`, {
            headers: { Authorization: `Bot ${botToken}` },
        });
    } catch (e: any) {
        throw new Error('Could not reach Discord. Try again shortly.', { cause: e });
    }

    if (!response.ok) {
        const code = await refusalCode(response);
        log.error('get guild roles failed', { organizationId: organizationId ?? null, status: response.status, code });

        if (response.status === 401) {
            throw new Error('Discord does not accept the bot token. Reset it in the Discord Developer Portal and save the new one in the Admin console, under Connections › Discord.');
        }
        if (response.status === 403) {
            throw new Error('Discord rejected the request (403 Forbidden). Make sure the bot has been added to your server.');
        }
        if (response.status === 404) {
            throw new Error('Discord could not find the saved server (404 Unknown Guild). Verify the Guild ID and that the bot is a member of that server.');
        }
        if (response.status === 429) {
            throw new Error('Discord rate-limited the request (429). Try again in a moment.');
        }
        if (response.status >= 500) {
            throw new Error(`Discord is having issues (${response.status}). Try again shortly.`);
        }
        throw new Error(`Failed to fetch Discord roles (${response.status}${code !== null ? `, code ${code}` : ''}).`);
    }

    let roles: any;
    try {
        roles = await response.json();
    } catch (e: any) {
        throw new Error('Discord returned an unexpected response. This often indicates a Cloudflare/edge error. Try again shortly.', { cause: e });
    }
    return roles
        .filter((role: any) => !role.managed && role.name !== '@everyone')
        .map((role: any) => ({
            id: role.id,
            name: role.name,
            color: `#${role.color.toString(16).padStart(6, '0')}`,
        }));
}

export async function syncDiscordRoles(organizationId?: string) {
    if (!organizationId) {
        log.warn('sync discord roles skipped: no organization id');
        // We could default to platform global sync if needed, but safer to skip.
        // Or if organizationId is undefined, maybe it implies Platform Admin intent?
        // Current architecture implies Org Context.
        return;
    }

    // Pass organizationId to fetch proper roles
    const roles = await getDiscordRoles(organizationId);

    // Delete only for this Org
    const { error: deleteError } = await supabase.from('synced_discord_roles')
        .delete()
        .eq('organization_id', organizationId);

    handleSupabaseError({ error: deleteError, message: 'Failed to clear old discord roles' });

    if (roles.length > 0) {
        // Map roles to include organization_id
        const mappedRoles = roles.map(r => ({
            organization_id: organizationId,
            id: r.id,
            name: r.name,
            color: r.color
        }));

        const { error: insertError } = await supabase.from('synced_discord_roles').insert(mappedRoles);
        handleSupabaseError({ error: insertError, message: 'Failed to insert new discord roles' });
    }
}

export async function addMemberRole(discordUserId: string, discordRoleId: string, organizationId?: string): Promise<boolean> {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);
    if (!botToken || !guildId) return false;

    let success = false;
    await enqueueGuildRoleChange(organizationId, guildId, async () => {
        const response = await discordFetch(discordUrl`/guilds/${guildId}/members/${discordUserId}/roles/${discordRoleId}`, {
            method: 'PUT',
            headers: { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' },
        });
        if (!response.ok && response.status !== 204) {
            log.error('failed to add role to user', { organizationId: organizationId ?? null, status: response.status, code: await refusalCode(response) });
        } else {
            success = true;
        }
    });
    return success;
}

export async function removeMemberRole(discordUserId: string, discordRoleId: string, organizationId?: string): Promise<boolean> {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);
    if (!botToken || !guildId) return false;

    let success = false;
    await enqueueGuildRoleChange(organizationId, guildId, async () => {
        const response = await discordFetch(discordUrl`/guilds/${guildId}/members/${discordUserId}/roles/${discordRoleId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bot ${botToken}` },
        });
        if (!response.ok && response.status !== 204) {
            log.error('failed to remove role from user', { organizationId: organizationId ?? null, status: response.status, code: await refusalCode(response) });
        } else {
            success = true;
        }
    });
    return success;
}

/**
 * Push platform role/rank changes to Discord.
 * Looks up the reverse mapping (platform rank/role → Discord role) and assigns/removes accordingly.
 * Only called when an admin explicitly changes a user's rank or role on the platform.
 *
 * A set change or a rank change holds the member's Discord sync from here until every call has answered OK
 * (lib/discordRoleHold.ts): until Discord has dropped the old set's or the old rank's role, the sync would read it back and put
 * the member on that set or rank again (the sync writes the rank from the first mapped role it reads). Answers true only when
 * everything there was to send was sent.
 *
 * A Client after the change (the set this push moves them onto, else the set they are on) is never given a Discord role the sync
 * would promote a Client on: one mapped to any other set, or one mapped to a rank (the sync's rank-only promote to Member). A move
 * onto the Client set takes every such role they hold off; a rank change on a Client only takes the old rank's role off. A move
 * off the Client set puts the member's rank's mapped role back on.
 *
 * A member's pushes run one at a time, in the order they were asked for: a later push (a promote undoing a demote) sends nothing
 * until the earlier one has answered, so the earlier one's removals never land after the later one's adds.
 */
export async function pushDiscordRolesForUser(
    userId: number,
    organizationId: string,
    changes: { oldRankId?: number | null; newRankId?: number | null; oldRoleId?: number | null; newRoleId?: number | null }
): Promise<boolean> {
    // Taken before the first await: a sync deciding after the move's write sees the hold.
    const setMoves = changes.newRoleId !== undefined && changes.newRoleId !== changes.oldRoleId;
    const rankMoves = changes.newRankId !== undefined && changes.newRankId !== changes.oldRankId;
    const holds = setMoves || rankMoves;
    if (holds) holdRoleSync(organizationId, userId);
    const key = `${organizationId}:${userId}`;
    const go = () => pushRolesNow(userId, organizationId, changes, setMoves, holds);
    const run = (memberPushQueues.get(key) ?? Promise.resolve(true)).then(go, go);
    memberPushQueues.set(key, run);
    try {
        return await run;
    } finally {
        if (memberPushQueues.get(key) === run) memberPushQueues.delete(key);
    }
}

/** Each member's pushes still to answer, the last asked for: the next waits on it (org and member as the key). */
const memberPushQueues = new Map<string, Promise<boolean>>();

async function pushRolesNow(
    userId: number,
    organizationId: string,
    changes: { oldRankId?: number | null; newRankId?: number | null; oldRoleId?: number | null; newRoleId?: number | null },
    setMoves: boolean,
    holds: boolean,
): Promise<boolean> {
    let ok = false;
    try {
        // Get user's discord ID, rank and set (read when this push's turn comes, after any earlier push for them)
        const { data: user, error: userError } = await supabase.from('users').select('discord_id, rank_id, role_id')
            .eq('id', userId).eq('organization_id', organizationId).maybeSingle();
        if (userError) {
            log.error('could not read the member to push roles for', { organizationId, userId, code: userError.code });
            return false;
        }
        if (!user?.discord_id) {
            ok = true;
            return true;
        }

        // Get all mappings for this org
        const { data: mappings, error: mappingsError } = await supabase.from('rank_mappings')
            .select('discord_role_id, rank_id, role_id')
            .eq('organization_id', organizationId);
        if (mappingsError) {
            log.error('could not read the role mappings to push', { organizationId, userId, code: mappingsError.code });
            return false;
        }
        if (!mappings || mappings.length === 0) {
            ok = true;
            return true;
        }

        const rolesToAdd: string[] = [];
        const rolesToRemove: string[] = [];

        for (const mapping of mappings) {
            // Check rank changes
            if (changes.newRankId !== undefined && mapping.rank_id) {
                if (mapping.rank_id === changes.newRankId && mapping.rank_id !== changes.oldRankId) {
                    rolesToAdd.push(mapping.discord_role_id);
                } else if (mapping.rank_id === changes.oldRankId && mapping.rank_id !== changes.newRankId) {
                    rolesToRemove.push(mapping.discord_role_id);
                }
            }

            // Check platform role changes
            if (changes.newRoleId !== undefined && mapping.role_id) {
                if (mapping.role_id === changes.newRoleId && mapping.role_id !== changes.oldRoleId) {
                    // Only add if not already being added by rank mapping
                    if (!rolesToAdd.includes(mapping.discord_role_id)) {
                        rolesToAdd.push(mapping.discord_role_id);
                    }
                } else if (mapping.role_id === changes.oldRoleId && mapping.role_id !== changes.newRoleId) {
                    // Only remove if not being added by another mapping
                    if (!rolesToAdd.includes(mapping.discord_role_id) && !rolesToRemove.includes(mapping.discord_role_id)) {
                        rolesToRemove.push(mapping.discord_role_id);
                    }
                }
            }
        }

        // The Client set. The sync promotes a Client off it on the first role it reads mapped to another set, or, with none, on any
        // rank-mapped role; so a Client after this change is given no such role (a rank changed on a Client, or in the same save as
        // the demote, only takes the old rank's role off), and a demote takes every such role the member holds off, not only the
        // old set's. Discord's read of the member names what they hold; a read that fails sends every such removal (one for a role
        // not held changes nothing).
        let clientUnplaced = false;
        if (setMoves || rolesToAdd.length > 0) {
            const clientRoleId = (await getSystemRoles(organizationId)).client?.id ?? null;
            if (clientRoleId === null) {
                // The Client set cannot be placed (a failed roles read is not cached): whether they are a Client after this change
                // is unknown, so no role a sync promotes on goes on (a Client role that cannot be placed fails closed). The
                // removals still go; the push answers false, so the hold stays a refused hold.
                clientUnplaced = true;
                const promotingAny = new Set(mappings.filter((m) => m.role_id !== null || m.rank_id !== null).map((m) => m.discord_role_id));
                for (let i = rolesToAdd.length - 1; i >= 0; i--) {
                    if (promotingAny.has(rolesToAdd[i])) rolesToAdd.splice(i, 1);
                }
                log.warn('the Client set could not be placed: no role put on in this push', { organizationId, userId });
            }
            const clientAfter = clientRoleId !== null && (setMoves ? changes.newRoleId : user.role_id) === clientRoleId;
            if (clientAfter) {
                const promoting = new Set(mappings
                    .filter((m) => (m.role_id !== null && m.role_id !== clientRoleId) || m.rank_id !== null)
                    .map((m) => m.discord_role_id));
                // Only the Client set's own mapped role is put on.
                const clientMapped = new Set(mappings.filter((m) => m.role_id === clientRoleId).map((m) => m.discord_role_id));
                for (let i = rolesToAdd.length - 1; i >= 0; i--) {
                    if (promoting.has(rolesToAdd[i]) && !clientMapped.has(rolesToAdd[i])) rolesToAdd.splice(i, 1);
                }
                if (setMoves) {
                    const member: { roles?: unknown } | null | undefined = await getDiscordMember(user.discord_id, organizationId, { paced: true })
                        .catch(() => undefined);
                    const held = member === undefined ? null : new Set(Array.isArray(member?.roles) ? member.roles.map(String) : []);
                    for (const discordRoleId of promoting) {
                        if ((held === null || held.has(discordRoleId)) && !rolesToRemove.includes(discordRoleId)) rolesToRemove.push(discordRoleId);
                    }
                }
            } else if (setMoves && clientRoleId !== null && changes.oldRoleId === clientRoleId) {
                // Back off the Client set: their rank's role, which the demote took off, goes back on.
                const rankId = changes.newRankId !== undefined ? changes.newRankId : user.rank_id;
                for (const mapping of mappings) {
                    if (rankId && mapping.rank_id === rankId && !rolesToAdd.includes(mapping.discord_role_id)) rolesToAdd.push(mapping.discord_role_id);
                }
            }
        }

        // Don't remove a role that we're also adding (conflict resolution: add wins)
        const finalRemoves = rolesToRemove.filter(r => !rolesToAdd.includes(r));

        let sent = true;
        for (const discordRoleId of finalRemoves) {
            if (!(await removeMemberRole(user.discord_id, discordRoleId, organizationId))) sent = false;
        }
        for (const discordRoleId of rolesToAdd) {
            if (!(await addMemberRole(user.discord_id, discordRoleId, organizationId))) sent = false;
        }

        if (rolesToAdd.length > 0 || finalRemoves.length > 0) {
            log.info('pushed role changes for user', { organizationId, userId, added: rolesToAdd.length, removed: finalRemoves.length });
        }
        ok = sent && !clientUnplaced;
        return ok;
    } catch (err) {
        log.error('failed to push roles for user', { userId, err });
        return false;
    } finally {
        if (holds) releaseRoleSync(organizationId, userId, ok);
    }
}

// Posts a message to a Discord channel. Returns the new message ID on success
// so callers can chain reactions / edits / deletes; returns `error` on failure
// (callers that ignore the return — intel & service requests today — see no
// behavioral change).
/**
 * Build the `content` + `allowed_mentions` that actually make Discord notify people.
 *
 * Three things about Discord that this encodes, because each is a silent failure:
 *  - A mention inside an EMBED never notifies anyone. Only `content` pings, which is
 *    why every pinging path here sends a short content line alongside its embed.
 *  - Without `allowed_mentions`, Discord parses mentions out of content by default.
 *    sendDiscordChannelMessage now defaults to suppressing ALL of them, so a ping is
 *    something a caller opts into rather than something arbitrary text can trigger.
 *  - `parse` and an explicit id array must not name the same TYPE, or the API 400s.
 *    `parse: ['everyone']` (which covers @here) alongside `roles: [id]` is legal;
 *    `parse: ['roles']` alongside `roles: [id]` is not.
 *
 * Returns an empty object when nothing should be pinged, so callers can spread it
 * unconditionally.
 */
export function buildMentionContent(opts: { roleId?: string | null; here?: boolean; everyone?: boolean }): {
    content?: string;
    allowed_mentions?: { parse: string[]; roles?: string[] };
} {
    const roleId = opts.roleId && DISCORD_SNOWFLAKE_RE.test(opts.roleId) ? opts.roleId : null;
    // @everyone implies the same allowed_mentions permission as @here ('everyone'
    // covers both), so it SUPERSEDES rather than combines — "@here @everyone" would
    // notify the same people twice in one message. The else-if below is what enforces
    // that; do not also guard 'here' here, which reads as load-bearing and is not.
    const everyone = !!opts.everyone;
    const here = !!opts.here;
    if (!roleId && !here && !everyone) return {};

    const parts: string[] = [];
    if (everyone) parts.push('@everyone');
    else if (here) parts.push('@here');
    if (roleId) parts.push(`<@&${roleId}>`);

    return {
        content: parts.join(' '),
        allowed_mentions: {
            parse: (here || everyone) ? ['everyone'] : [],
            ...(roleId ? { roles: [roleId] } : {}),
        },
    };
}

/** Faults that mean the request never left (no address, refused, no connection made): nothing can have been posted. */
const NEVER_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Whether a send that threw may still have reached Discord: true for the 10 s abort, a dropped connection or any fault
 * not known to come before the request left; false only when no connection was ever made.
 */
export function sendMayHaveLanded(err: unknown): boolean {
    const codeOf = (e: unknown): string | null =>
        e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null;
    const code = codeOf(err) ?? codeOf(err && typeof err === 'object' ? (err as { cause?: unknown }).cause : null);
    return !(code !== null && NEVER_CONNECTED.has(code));
}

/**
 * `messageId` is Discord's id for the message (absent when a 2xx answer would not parse: the message was still made).
 * `error` means it was not made, except with `unconfirmed`: the request may have reached Discord and its answer was lost.
 */
export async function sendDiscordChannelMessage(
    channelId: string,
    content: any,
    organizationId?: string,
): Promise<{ messageId?: string; error?: string; unconfirmed?: true }> {
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (!botToken) {
        log.warn('cannot send message: no bot token found', { organizationId: organizationId || 'global' });
        return { error: 'Discord bot token is not configured.' };
    }
    if (!isDiscordId(channelId)) {
        log.warn('cannot send message: the saved channel is not a Discord id', { organizationId: organizationId || 'global' });
        return { error: BAD_CHANNEL_WORDS };
    }

    // SUPPRESS MENTIONS UNLESS THE CALLER ASKED FOR THEM. Discord's default is to
    // parse @everyone/@here/<@&role> out of `content`, so without this any path that
    // ever puts member-authored text in `content` becomes a mass-ping primitive. A
    // caller that wants to ping passes allowed_mentions explicitly (see
    // buildMentionContent) and that wins — this only fills in the missing case.
    const payload = content && typeof content === 'object' && !Array.isArray(content)
        ? { allowed_mentions: { parse: [] as string[] }, ...(content as Record<string, unknown>) }
        : content;

    try {
        const response = await discordFetch(discordUrl`/channels/${channelId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bot ${botToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const code = await refusalCode(response);
            log.error('failed to send message to channel', { organizationId: organizationId || 'global', status: response.status, code });
            return { error: refusalWords(response.status, code) };
        }
        const message = await response.json().catch(() => ({}));
        return { messageId: message?.id ? String(message.id) : undefined };
    } catch (error: any) {
        log.error('network error sending message to channel', { organizationId: organizationId || 'global', err: error });
        return sendMayHaveLanded(error) ? { error: 'Could not reach the Discord API.', unconfirmed: true } : { error: 'Could not reach the Discord API.' };
    }
}

// ── A member's own Discord (a private message from the org's bot) ──

/** Discord's error code for "Cannot send messages to this user": no server shared with the bot, the bot blocked, or DMs off. */
export const DISCORD_CANNOT_MESSAGE_USER = 50007;
/** Discord's error code for "Unknown Channel": a cached DM channel Discord no longer knows. */
const DISCORD_UNKNOWN_CHANNEL = 10003;

/**
 * What one private message did. `sent`; `closed` (Discord's "cannot send messages to this user": the member left every server
 * the bot shares, blocks it or turned off messages from server members); `rate_limited` (a 429, with the wait Discord asked
 * for, null when it named none); `no_bot` (no token came back for the org); `failed` (nothing was sent); `unconfirmed` (the
 * message may have been sent, its answer lost). `channelId` is the DM channel used or opened, for the caller to cache: it is
 * never logged or returned past the caller.
 */
export type DirectMessageResult =
    | { outcome: 'sent'; channelId: string }
    | { outcome: 'rate_limited'; retryAfterMs: number | null; channelId: string | null }
    | { outcome: 'closed' | 'no_bot' | 'failed' | 'unconfirmed'; channelId: string | null; forget?: true };

/** The words of a private message: the content and its flags only (lib/db/notificationRooms.ts `roomPostOf`). */
export interface DirectMessagePayload { content: string; flags?: number }

type DiscordAnswer = { ok: true; json: Record<string, unknown> } | { ok: false; status: number; code: number | null; retryAfterMs: number | null };

/** A Discord answer read without its words: the status, Discord's numeric code and a 429's wait, nothing else. */
async function readDiscordAnswer(response: Response): Promise<DiscordAnswer> {
    const json = await response.json().catch(() => ({})) as Record<string, unknown>;
    const body = json && typeof json === 'object' ? json : {};
    if (response.ok) return { ok: true, json: body };
    const code = typeof body.code === 'number' ? body.code : null;
    let retryAfterMs: number | null = null;
    if (response.status === 429) {
        const fromBody = typeof body.retry_after === 'number' ? body.retry_after : NaN;
        const fromHeader = Number(response.headers?.get?.('retry-after') ?? NaN);
        const seconds = Number.isFinite(fromBody) ? fromBody : fromHeader;
        retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null;
    }
    return { ok: false, status: response.status, code, retryAfterMs };
}

/**
 * Send one private message from the org's own bot to a member. The bot token is the org's, through getOrgSecret with the org
 * named (never the platform's env: a call without the org throws). The DM channel is opened only when none is cached (or
 * Discord no longer knows the cached one: opened again, once); the message carries the content and flags only, mentions
 * suppressed whatever the words say; every call is discordFetch's (10 s). Nothing here logs or returns a Discord user id, a
 * channel id or the token: a fault is logged with the org, the HTTP status and Discord's numeric code.
 */
export async function sendDiscordDirectMessage(
    organizationId: string,
    discordUserId: string,
    cachedChannelId: string | null,
    payload: DirectMessagePayload,
): Promise<DirectMessageResult> {
    if (!organizationId) throw new Error('sendDiscordDirectMessage: organizationId is required');
    if (typeof discordUserId !== 'string' || !DISCORD_SNOWFLAKE_RE.test(discordUserId)) return { outcome: 'failed', channelId: null };
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (!botToken) return { outcome: 'no_bot', channelId: null };
    const headers = { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' };
    const message = JSON.stringify({
        content: typeof payload?.content === 'string' ? payload.content : '',
        ...(typeof payload?.flags === 'number' ? { flags: payload.flags } : {}),
        allowed_mentions: { parse: [] },
    });
    const refused = (stage: string, answer: { status: number; code: number | null }): void => {
        log.warn('a private message was not sent', { organizationId, stage, status: answer.status, code: answer.code });
    };

    let channelId = typeof cachedChannelId === 'string' && DISCORD_SNOWFLAKE_RE.test(cachedChannelId) ? cachedChannelId : null;
    let opened = false;
    for (;;) {
        if (channelId === null) {
            let answer: DiscordAnswer;
            try {
                answer = await readDiscordAnswer(await discordFetch(discordUrl`/users/@me/channels`, {
                    method: 'POST', headers, body: JSON.stringify({ recipient_id: discordUserId }),
                }));
            } catch (err) {
                // Opening a channel sends nothing, whatever became of the request.
                log.warn('a private message channel could not be opened', { organizationId, err: (err as { name?: string })?.name ?? 'error' });
                return { outcome: 'failed', channelId: null };
            }
            if (!answer.ok) {
                if (answer.status === 429) return { outcome: 'rate_limited', retryAfterMs: answer.retryAfterMs, channelId: null };
                refused('open', answer);
                return { outcome: answer.code === DISCORD_CANNOT_MESSAGE_USER ? 'closed' : 'failed', channelId: null };
            }
            const id = typeof answer.json.id === 'string' ? answer.json.id : '';
            if (!DISCORD_SNOWFLAKE_RE.test(id)) return { outcome: 'failed', channelId: null };
            channelId = id;
            opened = true;
        }
        let answer: DiscordAnswer;
        try {
            answer = await readDiscordAnswer(await discordFetch(discordUrl`/channels/${channelId}/messages`, {
                method: 'POST', headers, body: message,
            }));
        } catch (err) {
            log.warn('a private message may not have been sent', { organizationId, err: (err as { name?: string })?.name ?? 'error' });
            return { outcome: sendMayHaveLanded(err) ? 'unconfirmed' : 'failed', channelId };
        }
        if (answer.ok) return { outcome: 'sent', channelId };
        if (answer.status === 429) return { outcome: 'rate_limited', retryAfterMs: answer.retryAfterMs, channelId };
        if (answer.code === DISCORD_UNKNOWN_CHANNEL) {
            if (!opened) {
                channelId = null;
                continue;
            }
            // Opened again and unknown too: no channel is kept, and the caller forgets the one it held.
            refused('send', answer);
            return { outcome: 'failed', channelId: null, forget: true };
        }
        refused('send', answer);
        return { outcome: answer.code === DISCORD_CANNOT_MESSAGE_USER ? 'closed' : 'failed', channelId };
    }
}

// Edit an existing channel message in place. Used to keep the operation
// announcement embed in sync with the operation row when it's edited —
// preserves Discord-side reactions, unlike a delete+repost.
export async function editDiscordChannelMessage(
    channelId: string,
    messageId: string,
    content: any,
    organizationId?: string,
): Promise<{ ok: boolean; error?: string; gone?: boolean }> {
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (!botToken) return { ok: false, error: 'Discord bot token is not configured.' };
    if (!isDiscordId(channelId) || !isDiscordId(messageId)) return { ok: false, error: BAD_CHANNEL_WORDS };

    try {
        const response = await discordFetch(discordUrl`/channels/${channelId}/messages/${messageId}`, {
            method: 'PATCH',
            headers: {
                Authorization: `Bot ${botToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(content),
        });
        if (!response.ok) {
            const code = await refusalCode(response);
            // 404 = the message was deleted in Discord. Surface as `gone` so
            // callers can decide whether to re-post.
            if (response.status === 404) return { ok: false, gone: true, error: 'Discord message no longer exists.' };
            log.error('failed to edit message in channel', { organizationId: organizationId || 'global', status: response.status, code });
            return { ok: false, error: refusalWords(response.status, code) };
        }
        return { ok: true };
    } catch (error: any) {
        log.error('network error editing message in channel', { organizationId: organizationId || 'global', err: error });
        return { ok: false, error: 'Could not reach the Discord API.' };
    }
}

// Best-effort delete. 404 is treated as success (already gone).
export async function deleteDiscordChannelMessage(
    channelId: string,
    messageId: string,
    organizationId?: string,
): Promise<void> {
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (!botToken) return;
    try {
        const response = await discordFetch(discordUrl`/channels/${channelId}/messages/${messageId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bot ${botToken}` },
        });
        if (!response.ok && response.status !== 404) {
            log.warn('failed to delete message in channel', { organizationId: organizationId || 'global', status: response.status, code: await refusalCode(response) });
        }
    } catch (error: any) {
        log.warn('network error deleting message in channel', { organizationId: organizationId || 'global', err: error });
    }
}

// Add reactions to a message as the bot user. Each emoji is one HTTP request;
// failures are logged but don't abort the rest. Emojis must be URL-encoded for
// the path — the caller passes the raw character.
export async function addMessageReactions(
    channelId: string,
    messageId: string,
    emojis: string[],
    organizationId?: string,
): Promise<void> {
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (!botToken) return;
    for (const emoji of emojis) {
        try {
            const response = await discordFetch(
                `${discordUrl`/channels/${channelId}/messages/${messageId}/reactions`}/${encodeURIComponent(emoji)}/@me`,
                {
                    method: 'PUT',
                    headers: { Authorization: `Bot ${botToken}` },
                },
            );
            if (!response.ok) {
                log.warn('failed to add reaction to message', { organizationId: organizationId || 'global', emoji, status: response.status, code: await refusalCode(response) });
            }
        } catch (error: any) {
            log.warn('network error adding reaction to message', { organizationId: organizationId || 'global', emoji, err: error });
        }
    }
}

// --- Operation Announcement Embed ---

export interface OperationAnnouncementEmbedInput {
    name: string;
    description?: string | null;
    type?: string | null;
    scheduledStart?: string | null;
    scheduledEnd?: string | null;
    clearanceLabel?: string | null;
    unitName?: string | null;
    locationLabel?: string | null;
    operationDeepLink?: string | null;
    branding?: { name?: string; iconUrl?: string };
    // EGRESS GATE: when the operation is RESTRICTED (clearance_level > 0 OR it
    // carries any limiting marker), the embed posts to a GENERAL Discord channel
    // with NO per-recipient clearance/marker filtering — so it must NOT carry the
    // briefing/clearance/location/unit/type. Mirrors notifyDiscordIntelBulletin's
    // restricted branch: post a generic line and let cleared members open the
    // dashboard (where viewerCanSeeOperation gates the detail). A PIN operation is
    // restricted too, and a restricted embed's `name` is the operation's short code,
    // op-xxxxxx.
    restricted?: boolean;
    /**
     * Which moment this embed describes.
     *  'announce' (default) — the operation was created / is on the board.
     *  'starting'           — it begins shortly; posted by the T-minus cron.
     *
     * Deliberately a branch INSIDE this builder rather than a second builder: the
     * restricted->generic egress gate below is the security-critical leg, and a
     * parallel implementation would be a second place for it to be got wrong.
     */
    variant?: 'announce' | 'starting';
    /** The operation's own voice channel (a snowflake). Drawn as Discord's channel link, which names nothing of the op. */
    voiceChannelId?: string | null;
}

/** The embed's Voice field: the channel's link, `<#id>` (Discord draws its name to each reader; it pings nobody). */
function voiceFieldOf(input: OperationAnnouncementEmbedInput): { name: string; value: string; inline: boolean } | null {
    return input.voiceChannelId && BOT_SNOWFLAKE.test(input.voiceChannelId)
        ? { name: 'Voice', value: `<#${input.voiceChannelId}>`, inline: false }
        : null;
}

const OPERATION_ANNOUNCEMENT_REACTIONS = ['✅', '❌', '❓'];

// Exported for the egress-gate test (tests/opsMarkerServerFilter.test.ts): the
// restricted→generic branch is the security-critical leg, so the test renders the
// real embed and asserts a restricted op carries NO briefing/clearance/location/
// unit/type. Not part of the public posting API — callers use the post/edit fns.
export function buildOperationAnnouncementEmbed(input: OperationAnnouncementEmbedInput) {
    const safe = (val: any, fallback = 'N/A', maxLength = 1024) => {
        if (val === null || val === undefined) return fallback;
        const str = String(val).trim();
        if (str.length === 0) return fallback;
        return str.length > maxLength ? str.substring(0, maxLength - 3) + '...' : str;
    };

    const branding = input.branding || {};

    // RESTRICTED → generic embed only. The op's short code (its `name` here), but NO briefing,
    // NO clearance label, NO location, NO unit, NO type, NO schedule ride the
    // general channel (which has no per-recipient clearance filter). Cleared members
    // open the dashboard, where viewerCanSeeOperation gates the detail. The deep
    // link (the org's own tenant dashboard URL) is non-sensitive navigation, so it
    // stays to help cleared members find the op. Mirrors the intel-bulletin fix.
    if (input.restricted) {
        const fields: any[] = [];
        const voice = voiceFieldOf(input);
        if (voice) fields.push(voice);
        if (input.operationDeepLink) {
            fields.push({ name: 'Details', value: `[Open in myRSI](${input.operationDeepLink})`, inline: false });
        }
        return {
            title: input.variant === 'starting'
                ? `⏱️ RESTRICTED OPERATION STARTING SOON: ${safe(input.name, 'Untitled Operation', 256)}`
                : `🛰️ RESTRICTED OPERATION: ${safe(input.name, 'Untitled Operation', 256)}`,
            description: 'A restricted operation was posted. Open the dashboard to view.',
            color: 0x64748b, // slate — matches the classified intel-bulletin generic embed
            fields,
            timestamp: new Date().toISOString(),
            footer: {
                text: `${branding.name || 'Organization'} Operations`,
                ...(branding.iconUrl && branding.iconUrl.startsWith('http') ? { icon_url: branding.iconUrl } : {}),
            },
        };
    }

    const fields: any[] = [];
    if (input.type) fields.push({ name: 'Type', value: safe(input.type, 'N/A', 256), inline: true });
    if (input.clearanceLabel) fields.push({ name: 'Clearance', value: safe(input.clearanceLabel, 'N/A', 256), inline: true });
    if (input.unitName) fields.push({ name: 'Unit', value: safe(input.unitName, 'N/A', 256), inline: true });
    if (input.scheduledStart) {
        // Use Discord's <t:UNIX:F> timestamp formatting so each viewer sees their local time.
        const unix = Math.floor(new Date(input.scheduledStart).getTime() / 1000);
        const value = !Number.isFinite(unix) || unix <= 0
            ? input.scheduledStart
            : input.scheduledEnd
                ? `<t:${unix}:F> → <t:${Math.floor(new Date(input.scheduledEnd).getTime() / 1000)}:t>`
                : `<t:${unix}:F> (<t:${unix}:R>)`;
        fields.push({ name: 'Scheduled', value, inline: false });
    }
    if (input.locationLabel) fields.push({ name: 'Location', value: safe(input.locationLabel, 'N/A', 1024), inline: false });
    const voice = voiceFieldOf(input);
    if (voice) fields.push(voice);
    if (input.operationDeepLink) {
        fields.push({ name: 'Details', value: `[Open in myRSI](${input.operationDeepLink})`, inline: false });
    }

    return {
        title: input.variant === 'starting'
            ? `⏱️ STARTING SOON: ${safe(input.name, 'Untitled Operation', 256)}`
            : `🛰️ OPERATION: ${safe(input.name, 'Untitled Operation', 256)}`,
        description: safe(input.description, 'No briefing provided.', 4000),
        color: 0x6366f1, // indigo-500 — matches the Operations Center accent
        fields,
        timestamp: new Date().toISOString(),
        footer: {
            text: `${branding.name || 'Organization'} Operations`,
            ...(branding.iconUrl && branding.iconUrl.startsWith('http') ? { icon_url: branding.iconUrl } : {}),
        },
    };
}

// Posts the operation announcement embed and chains the standard ✅ ❌ ❓
// reactions through the per-channel queue. Returns the new message ID on
// success. Best-effort: reactions failing individually do not invalidate the
// post; only a failed post propagates `error`.
export async function postOperationAnnouncementEmbed(
    channelId: string,
    input: OperationAnnouncementEmbedInput,
    organizationId: string,
    /** Optional @role ping, read server-side from discordConfig — never from a payload. */
    opts: { pingRoleId?: string | null } = {},
): Promise<{ messageId?: string; error?: string }> {
    const embed = buildOperationAnnouncementEmbed(input);
    const mention = buildMentionContent({ roleId: opts.pingRoleId });
    return enqueueChannelPost(channelId, async () => {
        const sendResult = await sendDiscordChannelMessage(channelId, { ...mention, embeds: [embed] }, organizationId);
        if (!sendResult.messageId) return sendResult;
        // Reactions are appended sequentially under the same enqueue tick — no
        // extra spacing needed since `addMessageReactions` awaits each one and
        // the queue's tail delay covers the next post.
        await addMessageReactions(channelId, sendResult.messageId, OPERATION_ANNOUNCEMENT_REACTIONS, organizationId);
        return sendResult;
    }, organizationId);
}

/**
 * Post the "starting soon" embed.
 *
 * Separate from postOperationAnnouncementEmbed for one reason: NO reaction chain.
 * RSVP belongs on the announcement, where people are deciding whether to attend;
 * three extra rate-limited API calls fifteen minutes before kick-off buy nothing.
 *
 * Still goes through enqueueChannelPost so a burst of operations starting on the
 * same tick cannot 429 the org's bot — which would take down every other feature
 * sharing that token, not just this one.
 */
export async function postOperationStartingEmbed(
    channelId: string,
    input: OperationAnnouncementEmbedInput,
    organizationId: string,
): Promise<{ messageId?: string; error?: string }> {
    const embed = buildOperationAnnouncementEmbed({ ...input, variant: 'starting' });
    return enqueueChannelPost(channelId, () =>
        sendDiscordChannelMessage(channelId, { embeds: [embed] }, organizationId), organizationId);
}

// Edits the embed of an existing operation announcement message in place.
// Preserves Discord-side reactions, which a delete+repost would lose.
export async function editOperationAnnouncementEmbed(
    channelId: string,
    messageId: string,
    input: OperationAnnouncementEmbedInput,
    organizationId: string,
): Promise<{ ok: boolean; error?: string; gone?: boolean }> {
    const embed = buildOperationAnnouncementEmbed(input);
    return editDiscordChannelMessage(channelId, messageId, { embeds: [embed] }, organizationId);
}

// --- Guild Channels (read-only) ---
// Used by the per-operation Comms Plan editor to populate a dropdown of
// available Discord channels. Read-only — we never create, update, or delete
// channels. Cached server-side for GUILD_CHANNELS_TTL_MS per-org to keep the Discord API quiet
// when users repeatedly open the editor.

// The result shape (`GuildChannelSummary`, `ListGuildChannelsResult`) is declared in
// types.ts so the client can type the RPC reply without importing this module;
// re-exported here for the server callers that always imported it from this file.
export type { GuildChannelSummary, ListGuildChannelsResult };

/**
 * How long a guild's directory, its overwrites and its roles are held. A little over the voice minute (voiceState.ts BINDINGS_EVERY_MS,
 * 60 s): the minute's sight read then finds the list it read a minute before, and reads Discord every other minute, rather than missing
 * whenever the timer runs a few ms past a TTL equal to it.
 */
export const GUILD_CHANNELS_TTL_MS = 65_000;

/** The words when the org's own bot settings could not be read. */
export const BOT_SETTINGS_UNREAD_WORDS = 'MyRSI couldn\'t read this org\'s bot settings. Try again in a moment.';

/** The org's bot token and guild id, read at most once for whoever asks within one directory and sight read (readBotSecrets: one settings row). */
type BotSecretsOnce = () => Promise<{ botToken: string | null; guildId: string | null }>;
function botSecretsOnce(organizationId: string): BotSecretsOnce {
    let read: ReturnType<typeof readBotSecrets> | null = null;
    return () => (read ??= readBotSecrets(organizationId));
}

/**
 * ONE extra read beside the channel list, for the setup wizard's `BOT IN "…"` line:
 * the guild's display name. Name only — the rest of the guild object (icon, owner,
 * roles, emojis, features) is discarded unread. Never throws and never produces an
 * error of its own: a non-2xx, a network error or a malformed body all come back as
 * `null`, and the caller caches that null with the channel list for the same TTL, so
 * a flaky name read never costs a second round-trip inside the window.
 */
async function fetchGuildName(guildId: string, botToken: string): Promise<string | null> {
    try {
        const response = await discordFetch(discordUrl`/guilds/${guildId}`, {
            headers: { Authorization: `Bot ${botToken}` },
        });
        if (!response.ok) return null;
        const raw: unknown = await response.json().catch(() => null);
        const name = raw && typeof raw === 'object' ? (raw as { name?: unknown }).name : undefined;
        return typeof name === 'string' && name.trim() ? name.trim() : null;
    } catch {
        return null;
    }
}

/**
 * `spacedByCaller`: server code that already spaces its own forced reads per org (the binder's FRESH_GUILD_READ_MS) is not
 * answered from a directory another forced read cached moments ago, which would not hold a channel made since. A refusal
 * cached for the same token and guild still answers. Never set from a payload.
 */
export async function listGuildChannels(organizationId: string, opts: { forceRefresh?: boolean; spacedByCaller?: boolean } = {}): Promise<ListGuildChannelsResult> {
    if (!organizationId) {
        return { channels: [], error: 'Organization not resolved.', guildId: null, guildName: null };
    }
    return listGuildChannelsWith(organizationId, opts, botSecretsOnce(organizationId));
}

async function listGuildChannelsWith(organizationId: string, opts: { forceRefresh?: boolean; spacedByCaller?: boolean }, secrets: BotSecretsOnce): Promise<ListGuildChannelsResult> {
    const cacheKey = `discord_guild_channels:${organizationId}`;
    const cached = cache.get<ListGuildChannelsResult>(cacheKey);
    if (cached && !opts.forceRefresh) return cached;

    // The token and the guild in ONE read of the org's own discordConfig row (never platform env). A read that failed is not "not
    // configured": it answers words of its own and is not cached, so the next asker reads again.
    let botToken: string | null;
    let guildId: string | null;
    try {
        ({ botToken, guildId } = await secrets());
    } catch (err) {
        log.warn('the org\'s bot settings could not be read', { organizationId, ...errorFactsOf(err) });
        return { channels: [], error: BOT_SETTINGS_UNREAD_WORDS, guildId: null, guildName: null };
    }
    if (!botToken || !guildId) {
        // The SHARED sentinel (lib/discordConfigKeys.ts): the setup wizard's alerts step
        // keys its NOT-CONFIGURED screen on this exact sentence, so it is never re-typed here.
        const result: ListGuildChannelsResult = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
        cache.set(cacheKey, result, GUILD_CHANNELS_TTL_MS);
        cache.set(`${cacheKey}:forced`, '', FORCED_GUILD_READ_MS);
        return result;
    }
    // A forced read never goes around a refusal Discord gave this same token and guild (401, 403, 404; held for the cache's TTL),
    // and is made at most once in FORCED_GUILD_READ_MS per org and pair: inside it the cached directory answers. A token or guild
    // saved since is a different pair, so the wizard's read of a token pasted a moment ago still goes to Discord.
    if (opts.forceRefresh) {
        const pair = guildPairOf(botToken, guildId);
        const refused = cache.get<{ pair: string; result: ListGuildChannelsResult }>(`${cacheKey}:refused`);
        if (refused && refused.pair === pair) return refused.result;
        if (cached && !opts.spacedByCaller && cache.get<string>(`${cacheKey}:forced`) === pair) return cached;
        cache.set(`${cacheKey}:forced`, pair, FORCED_GUILD_READ_MS);
    }
    return readGuildChannels(botToken, guildId, cacheKey, { organizationId });
}

/** The words when which channels the org's members can see could not be told (readOpenGuildChannels null). */
export const GUILD_SIGHT_UNREAD_WORDS = 'MyRSI couldn\'t tell which channels your members can see in Discord. Try again.';

/** The permission overwrites of every text, voice, announcement, stage and category channel; null where they would not parse. */
function overwritesOf(raw: readonly unknown[]): Map<string, ChannelOverwrite[] | null> {
    const out = new Map<string, ChannelOverwrite[] | null>();
    for (const c of raw as Array<{ id?: unknown; type?: unknown; permission_overwrites?: unknown } | null>) {
        if (!c || !isDiscordId(c.id) || typeof c.type !== 'number' || ![0, 2, 4, 5, 13].includes(c.type)) continue;
        if (c.permission_overwrites === undefined || c.permission_overwrites === null) { out.set(c.id, []); continue; }
        if (!Array.isArray(c.permission_overwrites)) { out.set(c.id, null); continue; }
        const list: ChannelOverwrite[] = [];
        let ok = true;
        for (const o of c.permission_overwrites as Array<{ id?: unknown; type?: unknown; allow?: unknown; deny?: unknown } | null>) {
            const type = o?.type === '0' ? 0 : o?.type === '1' ? 1 : o?.type;
            if (!o || !isDiscordId(o.id) || (type !== 0 && type !== 1) || !isBits(o.allow) || !isBits(o.deny)) { ok = false; break; }
            list.push({ id: o.id, type, allow: BigInt(o.allow), deny: BigInt(o.deny) });
        }
        out.set(c.id, ok ? list : null);
    }
    return out;
}

/**
 * Which of the org's guild's channels and categories its members can see in Discord, or `null` when that could not be told (no
 * bot, a failed read, an answer that would not parse: the callers refuse or offer nothing, never a guess). A channel is open
 * when @everyone, or @everyone with one of the Discord roles the org's role map gives its Member role (`rank_mappings`), can
 * View Channel there by Discord's own rule (`permissionsInChannel`). A channel only some roles or members can see (an officers'
 * room) is not: its name is not offered to a picker and no net is bound to it. Cached with the guild's list.
 */
export async function readOpenGuildChannels(organizationId: string): Promise<ReadonlySet<string> | null> {
    if (!organizationId) throw new Error('readOpenGuildChannels: organizationId is required');
    const cacheKey = `discord_guild_channels:${organizationId}`;
    // One settings read for the list and the roles together, and none when both are cached.
    const secrets = botSecretsOnce(organizationId);
    const guild = await listGuildChannelsWith(organizationId, {}, secrets);
    if (guild.error !== null || !guild.guildId) return null;
    const overwrites = cache.get<Map<string, ChannelOverwrite[] | null>>(`${cacheKey}:overwrites`);
    if (!overwrites) return null;
    const guildId = guild.guildId;
    const roles = await readGuildRolePermissions(organizationId, guildId, secrets);
    if (!roles) return null;
    const everyone = roles.get(guildId);
    if (everyone === undefined) return null;
    let memberRoles: string[];
    try {
        memberRoles = await memberDiscordRoleIds(organizationId);
    } catch (err) {
        log.warn('the org\'s member Discord roles could not be read', { organizationId, ...errorFactsOf(err) });
        return null;
    }
    const views = (ow: readonly ChannelOverwrite[], roleId: string | null): boolean => {
        const perms = roleId === null
            ? permissionsInChannel(everyone, [], guildId, [], null, ow)
            : permissionsInChannel(everyone, [roles.get(roleId) ?? 0n], guildId, [roleId], null, ow);
        return (perms & PERM.VIEW_CHANNEL) !== 0n;
    };
    const open = new Set<string>();
    for (const [id, ow] of overwrites) {
        if (ow === null) continue;
        if (views(ow, null) || memberRoles.some((r) => roles.has(r) && views(ow, r))) open.add(id);
    }
    return open;
}

/** The guild's roles' permissions by role id (@everyone's id is the guild's), cached with the list; null when unread. */
async function readGuildRolePermissions(organizationId: string, guildId: string, secrets: BotSecretsOnce): Promise<Map<string, bigint> | null> {
    const key = `discord_guild_roles:${organizationId}:${guildId}`;
    const held = cache.get<Map<string, bigint>>(key);
    if (held) return held;
    let botToken: string | null;
    try {
        ({ botToken } = await secrets());
    } catch (err) {
        log.warn('the org\'s bot settings could not be read', { organizationId, ...errorFactsOf(err) });
        return null;
    }
    if (!botToken) return null;
    try {
        const response = await discordFetch(discordUrl`/guilds/${guildId}/roles`, { headers: { Authorization: `Bot ${botToken}` } });
        if (!response.ok) {
            log.warn('the guild\'s roles could not be read', { organizationId, status: response.status, code: await refusalCode(response) });
            return null;
        }
        const raw: unknown = await response.json();
        if (!Array.isArray(raw)) return null;
        const out = new Map<string, bigint>();
        for (const role of raw as Array<{ id?: unknown; permissions?: unknown } | null>) {
            if (role && isDiscordId(role.id) && isBits(role.permissions)) out.set(role.id, BigInt(role.permissions));
        }
        cache.set(key, out, GUILD_CHANNELS_TTL_MS);
        return out;
    } catch (err) {
        log.warn('the guild\'s roles could not be read', { organizationId, ...errorFactsOf(err) });
        return null;
    }
}

/** The Discord roles the org's role map gives its system Member role (`rank_mappings.role_id`). A failed read throws. */
async function memberDiscordRoleIds(organizationId: string): Promise<string[]> {
    const memberRoleId = (await getSystemRoles(organizationId)).member?.id;
    if (typeof memberRoleId !== 'number') return [];
    const { data, error } = await supabase.from('rank_mappings')
        .select('discord_role_id')
        .eq('organization_id', organizationId)
        .eq('role_id', memberRoleId)
        .order('discord_role_id', { ascending: true })
        .limit(250);
    if (error) throw new Error(`memberDiscordRoleIds: ${error.code ?? 'read failed'}`);
    return ((data ?? []) as Array<{ discord_role_id: string | null }>).map((r) => r.discord_role_id).filter((id): id is string => isDiscordId(id));
}

/** How often one org may force a fresh read of its guild's directory (`discord:list_guild_channels`, `discord:list_channels_admin`). */
export const FORCED_GUILD_READ_MS = 10_000;

/** A token and guild as one opaque value: what a cached refusal was given for. Never the token. */
const guildPairOf = (botToken: string, guildId: string): string =>
    createHash('sha256').update(`${botToken}\u0000${guildId}`).digest('hex').slice(0, 32);

/**
 * The directory of one guild with one bot's token, cached under `cacheKey` (GUILD_CHANNELS_TTL_MS): an org's guild with its own
 * bot (listGuildChannels), or the official server with the platform bot (listOfficialGuildChannels). `fields` names the caller in
 * a log line; a Discord id never does.
 */
/** The guild reads on the wire, per cache key and token-and-guild pair: a second asker joins the read in flight. */
const guildReadsInFlight = new Map<string, Promise<ListGuildChannelsResult>>();

/**
 * One read per guild at a time: every asker of the same directory with the same token, forced or not, while a read is in
 * flight is answered by that read, so a burst of askers costs Discord two calls, never two per asker.
 */
function readGuildChannels(botToken: string, guildId: string, cacheKey: string, fields: { organizationId: string | null }): Promise<ListGuildChannelsResult> {
    const flightKey = `${cacheKey}\u0000${guildPairOf(botToken, guildId)}`;
    const inFlight = guildReadsInFlight.get(flightKey);
    if (inFlight) return inFlight;
    const read = readGuildChannelsNow(botToken, guildId, cacheKey, fields).finally(() => {
        if (guildReadsInFlight.get(flightKey) === read) guildReadsInFlight.delete(flightKey);
    });
    guildReadsInFlight.set(flightKey, read);
    return read;
}

async function readGuildChannelsNow(botToken: string, guildId: string, cacheKey: string, fields: { organizationId: string | null }): Promise<ListGuildChannelsResult> {
    try {
        // The name read runs beside the channel list (same token, same guild) rather
        // than after it, so the wizard's first load pays one round-trip, not two.
        // `guildName` is carried ONLY on a successful result: when the channel list
        // itself fails the org has no usable directory, and a name beside an error
        // would read as "connected" on a screen keyed on `error === null`.
        // The list's BODY is read in its own branch, not after the name read settles: discordFetch bounds the body under
        // the request's 10 s timer, so a body left waiting on a stalled name read would be aborted though Discord had
        // answered the list at once. A 2xx body that is not JSON still throws (into the catch below), as before.
        const [response, guildName] = await Promise.all([
            discordFetch(discordUrl`/guilds/${guildId}/channels`, {
                headers: { Authorization: `Bot ${botToken}` },
            }).then(async (r) => ({
                ok: r.ok,
                status: r.status,
                body: (r.ok ? await r.json() : await r.json().catch(() => ({}))) as unknown,
            })),
            fetchGuildName(guildId, botToken),
        ]);
        if (!response.ok) {
            const code = refusalCodeOf(response.body);
            let message = refusalWords(response.status, code);
            if (response.status === 401) message = 'Discord bot token is invalid or has expired.';
            else if (response.status === 403) message = 'Discord bot lacks the View Channels permission.';
            log.warn('listGuildChannels failed', { ...fields, status: response.status, code });
            const result: ListGuildChannelsResult = { channels: [], error: message, guildId, guildName: null };
            // Only cache config-permanent failures (401 invalid token, 403
            // missing permission, 404 unknown guild). 5xx is a transient
            // Discord-side outage — caching it would lock out the channel
            // picker for the full TTL after Discord recovers.
            const isPermanent = response.status === 401 || response.status === 403 || response.status === 404;
            if (isPermanent) {
                cache.set(cacheKey, result, GUILD_CHANNELS_TTL_MS);
                cache.set(`${cacheKey}:refused`, { pair: guildPairOf(botToken, guildId), result }, GUILD_CHANNELS_TTL_MS);
            }
            return result;
        }
        const raw = response.body;
        // Discord returns a flat list of channels. We keep text (0), voice (2),
        // announcement (5, treated as text), and stage (13). Categories (4) and
        // threads/forums are dropped for the comms-plan use case.
        const KEEP = new Set([0, 2, 5, 13]);
        const channels: GuildChannelSummary[] = (Array.isArray(raw) ? raw : [])
            .filter((c: any) => KEEP.has(c.type))
            .map((c: any) => ({
                id: String(c.id),
                name: String(c.name || ''),
                type: Number(c.type),
                parentId: c.parent_id ? String(c.parent_id) : null,
                position: Number(c.position ?? 0),
            }))
            .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
        // The categories, separately: `channels` is what a post can go to, and a category is never that.
        const categories = (Array.isArray(raw) ? raw : [])
            .filter((c: any) => c.type === 4)
            .map((c: any) => ({ id: String(c.id), name: String(c.name || ''), position: Number(c.position ?? 0) }))
            .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
            .map(({ id, name }) => ({ id, name }));
        const result: ListGuildChannelsResult = { channels, error: null, guildId, guildName, categories };
        cache.set(cacheKey, result, GUILD_CHANNELS_TTL_MS);
        // Each kept channel's and category's permission overwrites, held on the server beside the list for the same TTL and
        // never sent: what readOpenGuildChannels judges visibility on. An entry that would not parse is null (unknown).
        cache.set(`${cacheKey}:overwrites`, overwritesOf(Array.isArray(raw) ? raw : []), GUILD_CHANNELS_TTL_MS);
        return result;
    } catch (err: unknown) {
        // The error's name and code only: a body that would not parse puts Discord's first words in its message.
        log.error('listGuildChannels network error', { ...fields, ...errorFactsOf(err) });
        // Don't cache transient network errors — the next call should retry.
        return { channels: [], error: 'Could not reach the Discord API. Try again in a moment.', guildId, guildName: null };
    }
}

/** What a log line keeps of a thrown error on these paths: its name and code, never its message (it can hold Discord's words). */
function errorFactsOf(err: unknown): { errName: string | null; errCode: string | number | null } {
    const e = (err ?? {}) as { name?: unknown; code?: unknown; cause?: { code?: unknown } | null };
    const code = e.cause?.code ?? e.code;
    return {
        errName: typeof e.name === 'string' ? e.name.slice(0, 64) : null,
        errCode: typeof code === 'string' ? code.slice(0, 64) : typeof code === 'number' ? code : null,
    };
}

/** One permission overwrite on a channel, as Discord stores it. */
export interface ChannelOverwrite { id: string; type: number; allow: bigint; deny: bigint }

/**
 * What a member may do in a channel, by Discord's own rule: the guild's @everyone role and the member's roles, then the
 * channel's overwrites (@everyone's, the roles' together, the member's own). Administrator is everything. `memberId` null and
 * no roles is @everyone alone. Pure.
 */
export function permissionsInChannel(
    everyone: bigint, rolePermissions: readonly bigint[], guildId: string, roleIds: readonly string[], memberId: string | null,
    overwrites: readonly ChannelOverwrite[],
): bigint {
    const ALL = ~0n & ((1n << 64n) - 1n);
    let perms = rolePermissions.reduce((acc, p) => acc | p, everyone);
    if ((perms & PERM.ADMINISTRATOR) !== 0n) return ALL;
    const forEveryone = overwrites.find((o) => o.id === guildId);
    if (forEveryone) perms = (perms & ~forEveryone.deny) | forEveryone.allow;
    let allow = 0n;
    let deny = 0n;
    for (const o of overwrites) {
        if (o.type === 0 && o.id !== guildId && roleIds.includes(o.id)) { allow |= o.allow; deny |= o.deny; }
    }
    perms = (perms & ~deny) | allow;
    const own = memberId === null ? undefined : overwrites.find((o) => o.type === 1 && o.id === memberId);
    if (own) perms = (perms & ~own.deny) | own.allow;
    return perms;
}

const isBits = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{1,20}$/.test(v);

// --- Guild Scheduled Events ---

// Discord 50035 ("Invalid Form Body") keys its `errors` tree by the field it refused. The fields are ours (the body we sent), so
// they are named in our words; Discord's own sentence about each is not passed on.
const EVENT_FIELD_WORDS: Readonly<Record<string, string>> = Object.freeze({
    name: 'the name', description: 'the description', scheduled_start_time: 'the start time', scheduled_end_time: 'the end time',
    entity_metadata: 'the location', channel_id: 'the voice channel', image: 'the picture',
});
function refusedEventWords(body: unknown): string | null {
    const errors = (body as { errors?: unknown } | null)?.errors;
    if (!errors || typeof errors !== 'object') return null;
    const fields = Object.keys(EVENT_FIELD_WORDS).filter((k) => Object.hasOwn(errors, k)).map((k) => EVENT_FIELD_WORDS[k]);
    if (fields.length === 0) return null;
    const list = fields.length === 1 ? fields[0] : `${fields.slice(0, -1).join(', ')} and ${fields[fields.length - 1]}`;
    return `Discord refused the event. Check ${list}.`;
}

export interface CreateGuildEventOptions {
    name: string;
    description?: string;
    scheduledStart: string; // ISO 8601
    scheduledEnd: string;   // ISO 8601
    locationUrl: string;    // External event location (tenant dashboard URL)
    organizationId: string;
    /** The event then happens there (VOICE), not at the dashboard's address. */
    voiceChannelId?: string | null;
}

/**
 * Create a Discord Guild Scheduled Event (type: EXTERNAL).
 * Returns the event ID on success, or null on failure.
 */
export async function createGuildScheduledEvent(options: CreateGuildEventOptions): Promise<{ eventId?: string; error?: string }> {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(options.organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);
    if (!botToken || !guildId) {
        log.warn('cannot create event: bot token or guild id missing', { organizationId: options.organizationId });
        return { error: 'Discord bot token or guild ID is not configured. Check your Discord integration settings.' };
    }

    const body: any = {
        name: options.name,
        privacy_level: 2, // GUILD_ONLY
        scheduled_start_time: options.scheduledStart,
        scheduled_end_time: options.scheduledEnd,
        entity_type: 3, // EXTERNAL
        entity_metadata: {
            location: options.locationUrl,
        },
    };
    if (options.voiceChannelId && BOT_SNOWFLAKE.test(options.voiceChannelId)) {
        body.entity_type = 2; // VOICE: the event opens the operation's channel
        body.channel_id = options.voiceChannelId;
        body.entity_metadata = null;
    }

    if (options.description) {
        // Discord limits event description to 1000 chars
        body.description = options.description.length > 1000
            ? options.description.substring(0, 997) + '...'
            : options.description;
    }

    // Attach banner image if available
    const banner = getEventBannerDataUri();
    if (banner) {
        body.image = banner;
    }

    try {
        const response = await discordFetch(discordUrl`/guilds/${guildId}/scheduled-events`, {
            method: 'POST',
            headers: {
                Authorization: `Bot ${botToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const error: unknown = await response.json().catch(() => null);
            const code = refusalCodeOf(error);
            log.error('failed to create scheduled event', { organizationId: options.organizationId, status: response.status, code });
            if (response.status === 403 || code === 50013) {
                return { error: 'The Discord bot lacks permission to create events. Ensure it has the "Manage Events" permission in your Discord server.' };
            }
            if (response.status === 401) {
                return { error: 'The Discord bot token is invalid or has expired. Re-configure your bot token in Discord settings.' };
            }
            return { error: refusedEventWords(error) ?? refusalWords(response.status, code) };
        }

        const event = await response.json();
        log.info('created scheduled event', { organizationId: options.organizationId });
        return { eventId: event.id };
    } catch (error) {
        log.error('network error creating scheduled event', { organizationId: options.organizationId, err: error });
        return { error: 'Could not reach the Discord API. Check your server\'s network connectivity.' };
    }
}

export interface UpdateGuildEventOptions {
    name?: string;
    description?: string | null;
    scheduledStart?: string;   // ISO 8601
    scheduledEnd?: string;     // ISO 8601
    locationUrl?: string;
    /**
     * The operation's own voice channel the event happens in (VOICE), or null to move it back to an address (EXTERNAL: Discord then
     * asks for `locationUrl` and `scheduledEnd` in the same PATCH). A channel id that is not a snowflake sends nothing.
     */
    voiceChannelId?: string | null;
}

/**
 * PATCH a Discord Guild Scheduled Event. Only fields explicitly set on `options`
 * are sent to Discord — undefined = leave as-is. Returns the same shape as
 * create so callers can bubble a user-visible error when sync fails.
 */
export async function updateGuildScheduledEvent(
    eventId: string,
    organizationId: string,
    options: UpdateGuildEventOptions,
): Promise<{ ok: boolean; error?: string }> {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);
    if (!botToken || !guildId) {
        log.warn('cannot update event: bot token or guild id missing', { organizationId });
        return { ok: false, error: 'Discord bot token or guild ID is not configured.' };
    }

    const body: Record<string, any> = {};
    if (options.name !== undefined) body.name = options.name;
    if (options.scheduledStart !== undefined) body.scheduled_start_time = options.scheduledStart;
    if (options.scheduledEnd !== undefined) body.scheduled_end_time = options.scheduledEnd;
    if (options.description !== undefined) {
        // An empty description is Discord's null (a description is 1 to 1,000 characters): how a classified op's event loses its brief.
        body.description = options.description
            ? (options.description.length > 1000 ? options.description.substring(0, 997) + '...' : options.description)
            : null;
    }
    if (options.locationUrl !== undefined) {
        body.entity_metadata = { location: options.locationUrl };
    }
    if (typeof options.voiceChannelId === 'string' && BOT_SNOWFLAKE.test(options.voiceChannelId)) {
        body.entity_type = 2; // VOICE, as createGuildScheduledEvent makes it
        body.channel_id = options.voiceChannelId;
        body.entity_metadata = null;
    } else if (options.voiceChannelId === null) {
        body.entity_type = 3; // EXTERNAL
        body.channel_id = null;
    }

    if (Object.keys(body).length === 0) return { ok: true };

    try {
        const response = await discordFetch(discordUrl`/guilds/${guildId}/scheduled-events/${eventId}`, {
            method: 'PATCH',
            headers: {
                Authorization: `Bot ${botToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const error: unknown = await response.json().catch(() => null);
            const code = refusalCodeOf(error);
            log.error('failed to update scheduled event', { organizationId, status: response.status, code });
            if (response.status === 404) {
                return { ok: false, error: 'The linked Discord event no longer exists.' };
            }
            if (response.status === 403 || code === 50013) {
                return { ok: false, error: 'The Discord bot lacks permission to edit events.' };
            }
            if (response.status === 401) {
                return { ok: false, error: 'The Discord bot token is invalid or has expired.' };
            }
            return { ok: false, error: refusedEventWords(error) ?? refusalWords(response.status, code) };
        }

        log.info('updated scheduled event', { organizationId });
        return { ok: true };
    } catch (error) {
        log.error('network error updating scheduled event', { organizationId, err: error });
        return { ok: false, error: 'Could not reach the Discord API.' };
    }
}

/**
 * Delete a Discord Guild Scheduled Event.
 */
export async function deleteGuildScheduledEvent(eventId: string, organizationId: string): Promise<void> {
    const { DISCORD_BOT_TOKEN: botToken, DISCORD_GUILD_ID: guildId } = await getOrgSecrets(organizationId, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']);
    if (!botToken || !guildId) return;

    try {
        const response = await discordFetch(discordUrl`/guilds/${guildId}/scheduled-events/${eventId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bot ${botToken}` },
        });

        if (!response.ok && response.status !== 404) {
            log.error('failed to delete scheduled event', { organizationId, status: response.status, code: await refusalCode(response) });
        }
    } catch (error) {
        log.error('network error deleting scheduled event', { organizationId, err: error });
    }
}

// --- The bot's application and its commands ---

/** What `GET /applications/@me` tells us. `verifyKey` is Discord's public key, public by Discord's design. */
export interface BotApplication {
    id: string;
    verifyKey: string;
    /** The bot's own user, for its member row in the guild. */
    botUserId: string;
    interactionsUrl: string | null;
}

/** An answer from Discord: the value, or the HTTP status (null: no answer). Never Discord's words: nothing of its body reaches a log or a caller. */
export type BotCallAnswer<T> = { ok: true; value: T } | { ok: false; status: number | null };

const BOT_SNOWFLAKE = /^[0-9]{17,20}$/;

/** A bounded call with the bot's token (discordFetch's timeout). Anything thrown is dropped here: the token only ever travels in the header. */
async function botCall(botToken: string, path: string, init?: { method: string; body: unknown }): Promise<BotCallAnswer<unknown>> {
    try {
        const res = await discordFetch(`${API_ENDPOINT}${path}`, {
            method: init?.method ?? 'GET',
            headers: {
                Authorization: `Bot ${botToken}`,
                ...(init ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(init ? { body: JSON.stringify(init.body) } : {}),
        });
        if (!res.ok) {
            await res.body?.cancel().catch(() => undefined);
            return { ok: false, status: res.status };
        }
        return { ok: true, value: await res.json().catch(() => null) };
    } catch {
        return { ok: false, status: null };
    }
}

export async function readBotApplication(botToken: string): Promise<BotCallAnswer<BotApplication>> {
    const answer = await botCall(botToken, '/applications/@me');
    if (!answer.ok) return answer;
    const raw = (answer.value ?? {}) as { id?: unknown; verify_key?: unknown; bot?: { id?: unknown } | null; interactions_endpoint_url?: unknown };
    if (typeof raw.id !== 'string' || !BOT_SNOWFLAKE.test(raw.id) || typeof raw.verify_key !== 'string' || !/^[0-9a-f]{64}$/i.test(raw.verify_key)) {
        return { ok: false, status: null };
    }
    const botUserId = typeof raw.bot?.id === 'string' && BOT_SNOWFLAKE.test(raw.bot.id) ? raw.bot.id : raw.id;
    return {
        ok: true,
        value: {
            id: raw.id,
            verifyKey: raw.verify_key.toLowerCase(),
            botUserId,
            interactionsUrl: typeof raw.interactions_endpoint_url === 'string' && raw.interactions_endpoint_url !== '' ? raw.interactions_endpoint_url : null,
        },
    };
}

/**
 * One page of who reacted with `emoji` on a message: user ids and the bot flag, nothing else kept. `after` is a user id. A refusal or a
 * garbled answer is `ok: false`, never a short list read as the whole.
 */
export async function listReactionUsers(
    botToken: string, channelId: string, messageId: string, emoji: string, after: string | null, limit: number,
): Promise<{ ok: true; users: Array<{ id: string; bot: boolean }> } | { ok: false }> {
    if (!BOT_SNOWFLAKE.test(channelId) || !BOT_SNOWFLAKE.test(messageId) || (after !== null && !BOT_SNOWFLAKE.test(after))) return { ok: false };
    const size = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const query = `?limit=${size}${after === null ? '' : `&after=${after}`}`;
    const answer = await botCall(botToken, `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}${query}`);
    if (!answer.ok || !Array.isArray(answer.value)) return { ok: false };
    const users: Array<{ id: string; bot: boolean }> = [];
    for (const u of answer.value as unknown[]) {
        const raw = u as { id?: unknown; bot?: unknown } | null;
        if (!raw || typeof raw.id !== 'string' || !BOT_SNOWFLAKE.test(raw.id)) return { ok: false };
        users.push({ id: raw.id, bot: raw.bot === true });
    }
    return { ok: true, users };
}

/** Sets or clears where Discord sends this application's interactions. Discord pings the address first, and a refusal is a 400. */
export async function setInteractionsEndpoint(botToken: string, url: string | null): Promise<BotCallAnswer<null>> {
    const answer = await botCall(botToken, '/applications/@me', { method: 'PATCH', body: { interactions_endpoint_url: url } });
    return answer.ok ? { ok: true, value: null } : answer;
}

/** Replaces this application's commands on one guild, and only that guild. An empty list takes them all away. */
export async function putGuildCommands(botToken: string, applicationId: string, guildId: string, commands: readonly unknown[]): Promise<BotCallAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(applicationId) || !BOT_SNOWFLAKE.test(guildId)) return { ok: false, status: null };
    const answer = await botCall(botToken, `/applications/${applicationId}/guilds/${guildId}/commands`, { method: 'PUT', body: commands });
    return answer.ok ? { ok: true, value: null } : answer;
}

// Discord's permission bits: the five the checklist asks about, and what the invite must keep. A re-invite REPLACES the bot's managed role, so the
// link names everything the bot already does (view, post, embeds, mentions, history, roles, events) beside what it now needs.
const PERM = {
    ADMINISTRATOR: 1n << 3n,
    MANAGE_CHANNELS: 1n << 4n,
    ADD_REACTIONS: 1n << 6n,
    VIEW_CHANNEL: 1n << 10n,
    SEND_MESSAGES: 1n << 11n,
    EMBED_LINKS: 1n << 14n,
    READ_HISTORY: 1n << 16n,
    MENTION_EVERYONE: 1n << 17n,
    CONNECT: 1n << 20n,
    MOVE_MEMBERS: 1n << 24n,
    MANAGE_ROLES: 1n << 28n,
    MANAGE_EVENTS: 1n << 33n,
} as const;

const INVITE_PERMISSIONS = PERM.MANAGE_CHANNELS | PERM.ADD_REACTIONS | PERM.VIEW_CHANNEL | PERM.SEND_MESSAGES | PERM.EMBED_LINKS | PERM.READ_HISTORY
    | PERM.MENTION_EVERYONE | PERM.CONNECT | PERM.MOVE_MEMBERS | PERM.MANAGE_ROLES | PERM.MANAGE_EVENTS;

/** "Re-invite the bot": the same application into the same guild, with the permission list. The ids are public; nothing here is a secret. */
export function botInviteHref(applicationId: string, guildId: string): string | null {
    if (!BOT_SNOWFLAKE.test(applicationId) || !BOT_SNOWFLAKE.test(guildId)) return null;
    const q = new URLSearchParams({
        client_id: applicationId,
        scope: 'bot applications.commands',
        permissions: INVITE_PERMISSIONS.toString(),
        guild_id: guildId,
        disable_guild_select: 'true',
    });
    return `https://discord.com/oauth2/authorize?${q.toString()}`;
}

/**
 * The checklist: what the bot's roles hold in the guild, read from the guild. Null when it could not be read, which is not a "no". A role's
 * permission is a server-wide fact: a channel can still take it away, and a post or a move that fails says so in its own words.
 */
export async function readBotGuildChecklist(botToken: string, guildId: string, botUserId: string): Promise<BotChecklist | null> {
    if (!BOT_SNOWFLAKE.test(guildId) || !BOT_SNOWFLAKE.test(botUserId)) return null;
    const [member, roles] = await Promise.all([
        botCall(botToken, `/guilds/${guildId}/members/${botUserId}`),
        botCall(botToken, `/guilds/${guildId}/roles`),
    ]);
    if (!member.ok || !roles.ok || !Array.isArray(roles.value)) return null;
    const held = (member.value as { roles?: unknown } | null)?.roles;
    if (!Array.isArray(held)) return null;
    // The @everyone role's id is the guild's, and everyone holds it.
    const holds = new Set<string>([guildId, ...held.filter((r): r is string => typeof r === 'string')]);
    let bits = 0n;
    for (const role of roles.value as Array<{ id?: unknown; permissions?: unknown }>) {
        if (typeof role?.id !== 'string' || !holds.has(role.id) || typeof role.permissions !== 'string' || !/^[0-9]+$/.test(role.permissions)) continue;
        bits |= BigInt(role.permissions);
    }
    const has = (bit: bigint): boolean => (bits & PERM.ADMINISTRATOR) !== 0n || (bits & bit) !== 0n;
    return {
        send: has(PERM.SEND_MESSAGES),
        react: has(PERM.ADD_REACTIONS),
        connect: has(PERM.CONNECT),
        move: has(PERM.MOVE_MEMBERS),
        manageChannels: has(PERM.MANAGE_CHANNELS),
    };
}

// --- Nets in Discord: moves, op channels, the binding's note, all stations ---

/** Discord's own code for a missing permission (the bot lacks Move members or Manage channels). */
export const DISCORD_MISSING_PERMISSIONS = 50013;

/** A bot act's answer: the value, or the HTTP status and Discord's numeric code. Never Discord's words. */
export type BotActAnswer<T> = { ok: true; value: T } | { ok: false; status: number | null; code: number | null };

/** botCall with Discord's numeric error code kept (a 50013 answers in words); nothing else of the body is read. */
async function botAct(botToken: string, path: string, init?: { method: string; body?: unknown }): Promise<BotActAnswer<unknown>> {
    try {
        const res = await discordFetch(`${API_ENDPOINT}${path}`, {
            method: init?.method ?? 'GET',
            headers: {
                Authorization: `Bot ${botToken}`,
                ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        });
        if (!res.ok) {
            const raw: unknown = await res.json().catch(() => null);
            const code = raw && typeof raw === 'object' && typeof (raw as { code?: unknown }).code === 'number' ? (raw as { code: number }).code : null;
            return { ok: false, status: res.status, code };
        }
        if (res.status === 204) return { ok: true, value: null };
        return { ok: true, value: await res.json().catch(() => null) };
    } catch {
        return { ok: false, status: null, code: null };
    }
}

const NO_ANSWER: BotActAnswer<never> = { ok: false, status: null, code: null };

/** Moves a member who is in voice to `channelId`, or disconnects them (`null`). Discord refuses a member not in voice. */
export async function setMemberVoiceChannel(botToken: string, guildId: string, discordUserId: string, channelId: string | null): Promise<BotActAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(guildId) || !BOT_SNOWFLAKE.test(discordUserId) || (channelId !== null && !BOT_SNOWFLAKE.test(channelId))) return NO_ANSWER;
    const answer = await botAct(botToken, `/guilds/${guildId}/members/${discordUserId}`, { method: 'PATCH', body: { channel_id: channelId } });
    return answer.ok ? { ok: true, value: null } : answer;
}

/** A voice channel under `parentId` (a category), named exactly `name`. The caller has already made the name safe to show the guild. */
export async function createGuildVoiceChannel(botToken: string, guildId: string, name: string, parentId: string | null): Promise<BotActAnswer<{ id: string }>> {
    if (!BOT_SNOWFLAKE.test(guildId) || (parentId !== null && !BOT_SNOWFLAKE.test(parentId))) return NO_ANSWER;
    const answer = await botAct(botToken, `/guilds/${guildId}/channels`, {
        method: 'POST',
        body: { name: name.slice(0, 100), type: 2, ...(parentId !== null ? { parent_id: parentId } : {}) },
    });
    if (!answer.ok) return answer;
    const id = (answer.value as { id?: unknown } | null)?.id;
    return typeof id === 'string' && BOT_SNOWFLAKE.test(id) ? { ok: true, value: { id } } : NO_ANSWER;
}

/** Deletes a channel. A channel already gone (404) is done. */
export async function deleteGuildChannel(botToken: string, channelId: string): Promise<BotActAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(channelId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}`, { method: 'DELETE' });
    if (answer.ok || answer.status === 404) return { ok: true, value: null };
    return answer;
}

/** Names a channel again (an operation's channel after an edit that can change its name). */
export async function renameGuildChannel(botToken: string, channelId: string, name: string): Promise<BotActAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(channelId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}`, { method: 'PATCH', body: { name: name.slice(0, 100) } });
    return answer.ok ? { ok: true, value: null } : answer;
}

/** A text channel's topic. Discord's limit is 1,024 characters. */
export async function setChannelTopic(botToken: string, channelId: string, topic: string): Promise<BotActAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(channelId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}`, { method: 'PATCH', body: { topic: topic.slice(0, 1024) } });
    return answer.ok ? { ok: true, value: null } : answer;
}

/** A text channel's topic as Discord shows it now ('' for none), so a topic MyRSI wrote is taken back only while it is still ours. */
export async function readChannelTopic(botToken: string, channelId: string): Promise<BotActAnswer<{ topic: string }>> {
    if (!BOT_SNOWFLAKE.test(channelId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}`);
    if (!answer.ok) return answer;
    const topic = (answer.value as { topic?: unknown } | null)?.topic;
    return topic === null || topic === undefined ? { ok: true, value: { topic: '' } } : typeof topic === 'string' ? { ok: true, value: { topic } } : NO_ANSWER;
}

/** A plain post by the bot that can mention nobody (`allowed_mentions: { parse: [] }`), answering the message id. */
export async function postBotMessage(botToken: string, channelId: string, content: string): Promise<BotActAnswer<{ id: string }>> {
    if (!BOT_SNOWFLAKE.test(channelId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}/messages`, {
        method: 'POST',
        body: { content: content.slice(0, 2000), allowed_mentions: { parse: [] } },
    });
    if (!answer.ok) return answer;
    const id = (answer.value as { id?: unknown } | null)?.id;
    return typeof id === 'string' && BOT_SNOWFLAKE.test(id) ? { ok: true, value: { id } } : NO_ANSWER;
}

/** The bot's own post as Discord shows it now (its text), so an edit can add to what is shown without writing it again. */
export async function readBotMessage(botToken: string, channelId: string, messageId: string): Promise<BotActAnswer<{ content: string }>> {
    if (!BOT_SNOWFLAKE.test(channelId) || !BOT_SNOWFLAKE.test(messageId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}/messages/${messageId}`);
    if (!answer.ok) return answer;
    const content = (answer.value as { content?: unknown } | null)?.content;
    return typeof content === 'string' ? { ok: true, value: { content } } : NO_ANSWER;
}

/** Edits the bot's own post in place, still mentioning nobody. */
export async function editBotMessage(botToken: string, channelId: string, messageId: string, content: string): Promise<BotActAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(channelId) || !BOT_SNOWFLAKE.test(messageId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}/messages/${messageId}`, {
        method: 'PATCH',
        body: { content: content.slice(0, 2000), allowed_mentions: { parse: [] } },
    });
    return answer.ok ? { ok: true, value: null } : answer;
}

/** Deletes the bot's own post. A post already gone (404) is done. */
export async function deleteBotMessage(botToken: string, channelId: string, messageId: string): Promise<BotActAnswer<null>> {
    if (!BOT_SNOWFLAKE.test(channelId) || !BOT_SNOWFLAKE.test(messageId)) return NO_ANSWER;
    const answer = await botAct(botToken, `/channels/${channelId}/messages/${messageId}`, { method: 'DELETE' });
    if (answer.ok || answer.status === 404) return { ok: true, value: null };
    return answer;
}
