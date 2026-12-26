/**
 * The org's notice channels.
 *
 * An org chooses a Discord channel for each kind of notice (lib/alertRoutes.ts NOTICE_ROUTES, the five
 * `notice*ChannelId` keys of `discordConfig`). A Discord channel is a third party with no permission model of ours,
 * so what crosses is the notice's fixed title and an absolute link into the app, nobody mentioned (`roomPostOf`, the
 * one builder of a post's body). Nothing here reads a notice's body, metadata or recipients: a caller hands over the
 * title, the link and where it came from.
 *
 * Two senders, both through the channel's queue (`enqueueChannelPost`, 5 posts / 5 s per channel) and
 * `sendDiscordChannelMessage` (mentions suppressed, `discordFetch` at 10 s), each answering what happened, honestly:
 *   - `postNoticeToRoom`: a notice to a group, called from notify() for a call that names its room. At most once an hour per
 *     source and kind, the notice type standing in for a call with no source. The throttle is per process, in a bounded map:
 *     two processes may each post once.
 *
 * Server only. Never imports the lib/db.ts barrel, so the org's address is read here (`readOrgAppUrl`).
 */
import { supabase } from './common.js';
import { log as baseLog } from '../log.js';
import { enqueueChannelPost, sendDiscordChannelMessage } from '../discord.js';
import { getOrgSecret } from '../secrets.js';
import { botTokenIsHere, publicAddress } from '../installation.js';
import { DISCORD_SNOWFLAKE_RE } from '../discordConfigKeys.js';
import { noticeRouteFor, type NoticeRouteCategory } from '../alertRoutes.js';
import { isNotificationLink } from '../notificationSpine.js';

const log = baseLog.child({ module: 'db.notificationRooms' });

/**
 * What a notice post did: `throttled` only for a notice (an announcement is never throttled). `unconfirmed`: the request
 * may have reached Discord and its answer was lost, so the hour is kept (it may be in the channel).
 */
export type RoomOutcome = 'posted' | 'throttled' | 'no_channel' | 'no_bot' | 'failed' | 'unconfirmed';
/** What an announcement post did. `unconfirmed`: the request may have reached Discord, its answer was lost. */
export type AnnouncementOutcome = 'posted' | 'no_channel' | 'no_bot' | 'failed' | 'unconfirmed';

// ── The body ──────────────────────────────────────────────────────────────────────────────────────

/** The Discord message flag that keeps a link from unfurling into a preview card: the post is the title and the link. */
const SUPPRESS_EMBEDS = 1 << 2;
/** A title is one short line: a fixed module title fits with room to spare, and nothing longer reaches a room. */
export const ROOM_TITLE_MAX = 200;

/**
 * One line shown as written: Discord markdown, a mention's markup (`<@…>`, `<@&…>`, `<#…>`) and a leading heading,
 * quote or list marker are escaped, so a title formats nothing and draws no mention (and none pings: `parse: []`).
 * A web address in the words is shown, never linked: every `://` gets a zero-width space after its colon, which
 * Discord does not autolink (SUPPRESS_EMBEDS stops only the preview card), so the post's one live link is the org's.
 */
const plainTitle = (title: string): string => {
    // eslint-disable-next-line no-control-regex -- control characters are exactly what a one-line title drops
    const line = title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    const clipped = line.length > ROOM_TITLE_MAX ? `${line.slice(0, ROOM_TITLE_MAX - 1).trimEnd()}…` : line;
    // A leading "1. " (any number) is an ordered list to Discord: its dot is escaped as the other leading markers are.
    return clipped.replace(/[\\*_~`|<[\]]/g, '\\$&').replace(/^([#>-])/, '\\$1').replace(/^(\d+)\.(?=\s)/, '$1\\.')
        .replace(/:(?=\/\/)/g, ':\u200B');
};

/** An absolute https link with no whitespace, or nothing. */
const HTTPS_LINK_RE = /^https?:\/\/[^\s/?#]+[^\s]*$/i;

export interface RoomPost {
    content: string;
    allowed_mentions: { parse: string[] };
    flags: number;
}

/**
 * The one builder of a post's body: the title, then the absolute link when there is one. Mentions are suppressed
 * (an empty `parse`, whatever the words say) and the link does not unfurl. A link that is not absolute https is
 * left out, never guessed.
 */
export function roomPostOf(title: string, link: string | null): RoomPost {
    const words = plainTitle(typeof title === 'string' ? title : '');
    const url = typeof link === 'string' && HTTPS_LINK_RE.test(link.trim()) ? link.trim() : null;
    return {
        content: url ? `${words}\n${url}` : words,
        allowed_mentions: { parse: [] },
        flags: SUPPRESS_EMBEDS,
    };
}

/**
 * A notice's link (a view key or a 1c address, lib/notificationSpine.ts `isNotificationLink`) made absolute on the
 * org's address, the way the push opens it (`/?view=<key>` or `/<address>`). Null when either is missing or the link
 * is not a notice link.
 */
export function absoluteNoticeLink(appUrl: string | null, link: string | null | undefined): string | null {
    if (!appUrl || !isNotificationLink(link)) return null;
    return `${appUrl}/${link.startsWith('?') ? link : `?view=${link}`}`;
}

// ── The org's address ─────────────────────────────────────────────────────────────────────────────

/**
 * The address for a link into the app: APP_URL, else the one saved in the settings (lib/appUrl.ts says which are none). Null on
 * a read error or with neither: a post then carries no link, never a guessed one.
 */
export async function readOrgAppUrl(organizationId: string): Promise<string | null> {
    if (!organizationId) throw new Error('readOrgAppUrl: organizationId is required');
    try {
        const own = publicAddress();
        if (own) return own;
        const setting = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'systemConfig').maybeSingle();
        if (setting.error) {
            log.warn('the org address could not be read; the post carries no link', { organizationId, code: setting.error.code });
            return null;
        }
        const value = (setting.data as { value?: unknown } | null)?.value;
        const appUrl = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).appUrl : undefined;
        return publicAddress(appUrl);
    } catch (err) {
        log.warn('the org address could not be read; the post carries no link', { organizationId, err });
        return null;
    }
}

// ── The channel ───────────────────────────────────────────────────────────────────────────────────

export type ChannelRead = { read: true; channelId: string | null; hasBot: boolean } | { read: false };

/**
 * The org's channel for one kind, org-scoped; a value that is not a snowflake is no channel. The same row says whether
 * the org has a bot (a `botToken` stored, encrypted at rest; only its presence is read here).
 */
export async function readNoticeChannel(organizationId: string, category: string): Promise<ChannelRead> {
    const route = noticeRouteFor(category);
    if (!route || route.configKey === null) return { read: true, channelId: null, hasBot: false };
    // The kind's channel and the bot's presence, the two fields alone (`->`, each its JSON type kept); a value that is no object
    // answers null for both, as it read none before.
    const { data, error } = await supabase.from('settings')
        .select(`channel:value->${route.configKey}, botToken:value->botToken`).eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (error) {
        log.warn('the org\'s Discord settings could not be read', { organizationId, code: error.code });
        return { read: false };
    }
    const row = (data as { channel?: unknown; botToken?: unknown } | null) ?? {};
    const raw = row.channel;
    const id = typeof raw === 'string' ? raw.trim() : '';
    const botToken = row.botToken;
    return { read: true, channelId: DISCORD_SNOWFLAKE_RE.test(id) ? id : null, hasBot: botTokenIsHere() || (typeof botToken === 'string' && botToken.trim() !== '') };
}

// ── The throttle ──────────────────────────────────────────────────────────

export const ROOM_THROTTLE_MS = 60 * 60 * 1000;
export const ROOM_THROTTLE_MAX_KEYS = 5_000;

/**
 * Once an hour per key, in a bounded map. A key is claimed BEFORE the post (two calls in the same tick post once)
 * and released when nothing was posted, so a missing bot or a failure never silences the next hour. Past the bound,
 * the expired keys go first, then the oldest: memory stays bounded, at worst one key posts twice in an hour.
 */
export class RoomThrottle {
    private readonly at = new Map<string, number>();
    constructor(private readonly windowMs: number = ROOM_THROTTLE_MS, private readonly maxKeys: number = ROOM_THROTTLE_MAX_KEYS) {}

    get size(): number {
        return this.at.size;
    }

    /** True when the key may post now (and is claimed); false while its hour runs. */
    claim(key: string, nowMs: number): boolean {
        const last = this.at.get(key);
        if (last !== undefined && nowMs - last < this.windowMs) return false;
        this.at.delete(key);
        if (this.at.size >= this.maxKeys) {
            for (const [k, t] of this.at) if (nowMs - t >= this.windowMs) this.at.delete(k);
            while (this.at.size >= this.maxKeys) {
                const oldest = this.at.keys().next();
                if (oldest.done) break;
                this.at.delete(oldest.value);
            }
        }
        this.at.set(key, nowMs);
        return true;
    }

    /** Give a claim back (nothing was posted), only if it is still the claim made at `claimedAt`. */
    release(key: string, claimedAt: number): void {
        if (this.at.get(key) === claimedAt) this.at.delete(key);
    }
}

const roomThrottle = new RoomThrottle();

/** The throttle's key: the org, the kind, and the source, else the notice type (same source and kind). */
export function roomThrottleKey(organizationId: string, category: string, source: string | null | undefined, type: string): string {
    const from = typeof source === 'string' && source.trim() !== '' ? `source:${source.trim()}` : `type:${type}`;
    return `${organizationId}|${category}|${from}`;
}

// ── The sends ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Post one body into the org's channel through its queue, after the bot is known. `no_bot` is the stored row's answer
 * (no `botToken`); a token that is stored but does not come back (`getOrgSecret` answers null on its own read error or
 * a token that will not decrypt) is `failed`, never `no_bot`. Any 2xx is `posted` (with or without a message id in a
 * body that parsed); a send that may have reached Discord before its answer was lost is `unconfirmed`, never `failed`.
 */
async function sendToRoom(organizationId: string, channelId: string, hasBot: boolean, title: string, link: string | null): Promise<'posted' | 'no_bot' | 'failed' | 'unconfirmed'> {
    if (!hasBot) return 'no_bot';
    const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (!token) return 'failed';
    const url = isNotificationLink(link) ? absoluteNoticeLink(await readOrgAppUrl(organizationId), link) : null;
    const body = roomPostOf(title, url);
    const res = await enqueueChannelPost(channelId, () => sendDiscordChannelMessage(channelId, body, organizationId), organizationId);
    if (!res.error) return 'posted';
    return res.unconfirmed ? 'unconfirmed' : 'failed';
}

export interface RoomNotice {
    /** The notice's fixed title: the only words that reach the room. */
    title: string;
    /** The notice's link (a view key or a 1c address); made absolute on the org's address, or left out. */
    link: string | null;
    /** The notice's source (a module noun): with the kind, the throttle's key. */
    source?: string | null;
    /** The notice type: the throttle's key when the call has no source. */
    type: string;
}

/**
 * Post a notice's title and link in the org's channel for its kind, at most once an hour per source and kind.
 * Fire-and-forget for its caller (a failed post loses nothing: the bell has every row); the outcome is said, never
 * thrown: `no_channel` (none set for the kind, or the kind has none), `throttled`, `no_bot` (no token stored),
 * `failed` (the settings, a stored token that does not come back, or the post), `unconfirmed` (the post may have
 * reached the channel, its answer lost), `posted`. The hour is given back only when nothing was posted (`no_bot`,
 * `failed`); `posted` and `unconfirmed` keep it, so a lost answer never posts twice in the hour.
 */
export async function postNoticeToRoom(organizationId: string, category: NoticeRouteCategory, notice: RoomNotice): Promise<RoomOutcome> {
    if (!organizationId) throw new Error('postNoticeToRoom: organizationId is required');
    let claim: { key: string; at: number } | null = null;
    try {
        const channel = await readNoticeChannel(organizationId, category);
        if (!channel.read) return 'failed';
        if (channel.channelId === null) return 'no_channel';
        const key = roomThrottleKey(organizationId, category, notice.source, notice.type);
        const at = Date.now();
        if (!roomThrottle.claim(key, at)) return 'throttled';
        claim = { key, at };
        const sent = await sendToRoom(organizationId, channel.channelId, channel.hasBot, notice.title, notice.link);
        if (sent === 'no_bot' || sent === 'failed') roomThrottle.release(key, at);
        if (sent === 'failed') log.warn('a notice was not posted to its channel', { organizationId, category });
        if (sent === 'unconfirmed') log.warn('a notice may have been posted to its channel; its answer was lost', { organizationId, category });
        return sent;
    } catch (err) {
        if (claim) roomThrottle.release(claim.key, claim.at);
        log.warn('a notice was not posted to its channel', { organizationId, category, err });
        return 'failed';
    }
}

export interface RoomAnnouncement {
    /** The announcement's line, built and pinned by its module. */
    line: string;
    /** A link into the app (a view key or a 1c address); made absolute on the org's address, or left out. */
    link: string | null;
}

/**
 * The line and its link in the org's channel for the kind, never throttled. `posted` | `no_channel` | `no_bot` |
 * `failed` | `unconfirmed`; never posted twice), and gives it back on the others.
 */
export async function postAnnouncementToRoom(organizationId: string, category: NoticeRouteCategory, announcement: RoomAnnouncement): Promise<AnnouncementOutcome> {
    if (!organizationId) throw new Error('postAnnouncementToRoom: organizationId is required');
    try {
        const channel = await readNoticeChannel(organizationId, category);
        if (!channel.read) return 'failed';
        if (channel.channelId === null) return 'no_channel';
        const outcome = await sendToRoom(organizationId, channel.channelId, channel.hasBot, announcement.line, announcement.link);
        if (outcome === 'failed' || outcome === 'unconfirmed') log.warn('an announcement was not confirmed in its channel', { organizationId, category, outcome });
        return outcome;
    } catch (err) {
        log.warn('an announcement was not posted to its channel', { organizationId, category, err });
        return 'failed';
    }
}
