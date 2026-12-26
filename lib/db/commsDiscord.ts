// =============================================================================
// The gateway worker's rows: comms_discord_links' worker columns and comms_discord_voice
// =============================================================================
// Server only; never in the lib/db.ts barrel. Every writer is the supervisor's, under the held lease (lib/discordGateway/supervisor.ts),
// and every write is conditional on the row still enabled, so a Turn off between the read and the write is never undone. The worker
// moves `state` between connecting, live and unavailable only; token_rejected and url_lost are each entered once (the move IS the claim)
// and stay until Turn on or Check again writes the row afresh (lib/commsBot/link.ts). No Discord id and no token leave this file.

import { supabase } from './common.js';
import { firstPageWhole } from './keysetRead.js';
import { notify } from './notifications.js';
import { logComms, type CommsLogEntry } from './commsLog.js';
import { roomForDiscord } from '../commsNets.js';
import { toGatewayLink, type GatewayLink } from './mappers.js';
import { log as baseLog } from '../log.js';
import { LINK_LOST_BODY, LINK_LOST_TITLE } from '../commsBot/words.js';
import { STALE_MARKED_STATES } from '../discordGateway/linkStates.js';
import type { CommsNetKey, DiscordVoiceRead } from '../../types.js';

const log = baseLog.child({ module: 'lib.db.commsDiscord' });

/** The worker's own states: it never writes over token_rejected or url_lost. */
const WORKER_STATES = ['connecting', 'live', 'unavailable'] as const;
const LINK_PAGE = 500;
const GATEWAY_LINK_SELECT = 'organization_id, application_id, guild_id, state, last_heartbeat_at, told_lost_at, updated_at' as const;

/**
 * Every enabled link, keyset-paged on the org id to an empty page, or a first page holding as many links as its exact count
 * (firstPageWhole: one statement for the whole listing). A failed page throws: the supervisor then starts nothing new.
 */
export async function listEnabledGatewayLinks(): Promise<GatewayLink[]> {
    const out: GatewayLink[] = [];
    let after: string | null = null;
    for (let page = 0; ; page++) {
        let q = supabase.from('comms_discord_links').select(GATEWAY_LINK_SELECT, page === 0 ? { count: 'exact' } : {}).eq('enabled', true).order('organization_id', { ascending: true }).limit(LINK_PAGE);
        if (after !== null) q = q.gt('organization_id', after);
        const { data, error, count } = await q;
        if (error) throw new Error(`listEnabledGatewayLinks: ${error.code ?? 'read failed'}`);
        const rows = data ?? [];
        if (rows.length === 0) return out;
        for (const row of rows) out.push(toGatewayLink(row));
        if (page === 0 && firstPageWhole(rows.length, count)) return out;
        after = rows[rows.length - 1].organization_id;
    }
}

const chunks = <T>(items: readonly T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
};

/** The minute's heartbeat: ONE statement for every live socket (in chunks of 200 ids, so a URL never grows past PostgREST's bound). */
export async function stampGatewayHeartbeats(organizationIds: readonly string[], atIso: string): Promise<void> {
    for (const ids of chunks(organizationIds, 200)) {
        const { error } = await supabase.from('comms_discord_links').update({ last_heartbeat_at: atIso }).eq('enabled', true).in('organization_id', ids);
        if (error) throw new Error(`stampGatewayHeartbeats: ${error.code ?? 'write failed'}`);
    }
}

export interface GatewayStatePatch {
    state?: 'live' | 'unavailable';
    reconnects?: number;
    lastCloseCode?: number | null;
}

/**
 * One org's state, reconnects and last close, written only when they moved. Never over token_rejected or url_lost. Going live clears
 * `told_lost_at`, so the next incident is told once again.
 */
export async function writeGatewayState(organizationId: string, patch: GatewayStatePatch, atIso: string): Promise<void> {
    if (!organizationId) throw new Error('writeGatewayState: organizationId is required');
    const row: { state?: string; reconnects?: number; last_close_code?: number | null; told_lost_at?: null; last_heartbeat_at?: string } = {};
    if (patch.state) row.state = patch.state;
    if (patch.state === 'live') {
        row.told_lost_at = null;
        row.last_heartbeat_at = atIso;
    }
    if (patch.reconnects !== undefined) row.reconnects = Math.max(0, Math.min(patch.reconnects, 2_000_000_000));
    if (patch.lastCloseCode !== undefined) row.last_close_code = patch.lastCloseCode;
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from('comms_discord_links').update(row).eq('organization_id', organizationId).eq('enabled', true).in('state', [...WORKER_STATES]);
    if (error) throw new Error(`writeGatewayState: ${error.code ?? 'write failed'}`);
}

/**
 * token_rejected or url_lost, entered once: the conditional move from one of the worker's own states is the claim, and `told_lost_at` is
 * stamped in the same write. True for the one caller that moved it, which tells the org's people at once.
 */
export async function enterGatewayFault(organizationId: string, state: 'token_rejected' | 'url_lost', atIso: string, closeCode: number | null = null): Promise<boolean> {
    if (!organizationId) throw new Error('enterGatewayFault: organizationId is required');
    const row: { state: string; told_lost_at: string; last_close_code?: number } = { state, told_lost_at: atIso };
    if (closeCode !== null) row.last_close_code = closeCode;
    const { data, error } = await supabase.from('comms_discord_links').update(row)
        .eq('organization_id', organizationId).eq('enabled', true).in('state', [...WORKER_STATES]).select('organization_id');
    if (error) throw new Error(`enterGatewayFault: ${error.code ?? 'write failed'}`);
    return Array.isArray(data) && data.length > 0;
}

/**
 * A link whose worker went stale: unavailable, and who was in its bound channels deleted, never kept as a last reading. Only from
 * connecting or live (STALE_MARKED_STATES, the supervisor's own test of whether to send this), so a fault stays named. The voice rows go
 * whatever the state.
 */
export async function markGatewayStale(organizationIds: readonly string[]): Promise<void> {
    for (const ids of chunks(organizationIds, 200)) {
        const marked = await supabase.from('comms_discord_links').update({ state: 'unavailable' }).eq('enabled', true).in('state', [...STALE_MARKED_STATES]).in('organization_id', ids);
        if (marked.error) throw new Error(`markGatewayStale: ${marked.error.code ?? 'write failed'}`);
        const voice = await supabase.from('comms_discord_voice').delete().in('organization_id', ids);
        if (voice.error) throw new Error(`markGatewayStale: ${voice.error.code ?? 'delete failed'}`);
    }
}

/**
 * The worker stopped seeing these orgs while it still holds the lease (the switch off, shutdown, the guild gone): the board must say
 * Unavailable at once, never a live empty. connecting and live become unavailable; url_lost keeps its name (a fault stays named) and
 * loses its heartbeat instead, which the board reads the same way. The voice rows are the tracker's to delete.
 */
export async function markGatewayUnseen(organizationIds: readonly string[]): Promise<void> {
    for (const ids of chunks(organizationIds, 200)) {
        const moved = await supabase.from('comms_discord_links').update({ state: 'unavailable' }).eq('enabled', true).in('state', ['connecting', 'live']).in('organization_id', ids);
        if (moved.error) throw new Error(`markGatewayUnseen: ${moved.error.code ?? 'write failed'}`);
        const named = await supabase.from('comms_discord_links').update({ last_heartbeat_at: null }).eq('enabled', true).eq('state', 'url_lost').in('organization_id', ids);
        if (named.error) throw new Error(`markGatewayUnseen: ${named.error.code ?? 'write failed'}`);
    }
}

/** The 15-minute claim on a link that is down: `told_lost_at` from NULL, only while enabled and in one of the worker's states. True for the winner. */
export async function claimLinkLost(organizationId: string, atIso: string): Promise<boolean> {
    if (!organizationId) throw new Error('claimLinkLost: organizationId is required');
    const { data, error } = await supabase.from('comms_discord_links').update({ told_lost_at: atIso })
        .eq('organization_id', organizationId).eq('enabled', true).is('told_lost_at', null).in('state', [...WORKER_STATES]).select('organization_id');
    if (error) throw new Error(`claimLinkLost: ${error.code ?? 'write failed'}`);
    return Array.isArray(data) && data.length > 0;
}

export type LinkLostReason = keyof typeof LINK_LOST_BODY;
export const LINK_LOST_TYPE = 'discord_link_lost';
/** Connections, where the bot is checked and turned on again. */
export const LINK_LOST_LINK = '?view=admin&page=connections';

/**
 * Discord link lost, through notify() only: fyi to the holders of admin:config:discord, one generic title, the reason's generic body,
 * Connections as the link. Not owed work, so nothing resolves it. Only a caller that won its claim calls this. Never throws.
 */
export async function notifyLinkLost(organizationId: string, reason: LinkLostReason): Promise<void> {
    if (!organizationId) throw new Error('notifyLinkLost: organizationId is required');
    try {
        await notify({
            organizationId,
            to: { permission: 'admin:config:discord' },
            kind: 'fyi',
            category: 'org_business',
            source: 'comms',
            sourceId: 'discord_link',
            type: LINK_LOST_TYPE,
            title: LINK_LOST_TITLE,
            body: LINK_LOST_BODY[reason],
            link: LINK_LOST_LINK,
            push: { tag: 'discord-link-lost' },
        });
    } catch (e) {
        log.warn('the link lost notice could not be sent', { organizationId, reason, err: e instanceof Error ? e.name : 'unknown' });
    }
}

// ── the operator ─────────────────────────────────

export interface GatewayStatusRow {
    organizationId: string;
    orgName: string | null;
    enabled: boolean;
    state: string;
    lastHeartbeatAt: string | null;
    reconnects: number;
    lastCloseCode: number | null;
}

const STATUS_SELECT = 'organization_id, enabled, state, last_heartbeat_at, reconnects, last_close_code, organizations(name)' as const;
export const GATEWAY_STATUS_PAGE = 100;

/** One row per org that turned the bot on, a page at a time by org id. No token, no key, no Discord id. A failed read throws. */
export async function listGatewayStatus(after: string | null): Promise<{ rows: GatewayStatusRow[]; next: string | null }> {
    let q = supabase.from('comms_discord_links').select(STATUS_SELECT).order('organization_id', { ascending: true }).limit(GATEWAY_STATUS_PAGE);
    if (after) q = q.gt('organization_id', after);
    const { data, error } = await q;
    if (error) throw new Error(`listGatewayStatus: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []).map((r): GatewayStatusRow => {
        const org = (r as { organizations?: { name?: unknown } | null }).organizations;
        return {
            organizationId: r.organization_id,
            orgName: typeof org?.name === 'string' ? org.name : null,
            enabled: r.enabled,
            state: r.state,
            lastHeartbeatAt: r.last_heartbeat_at,
            reconnects: r.reconnects,
            lastCloseCode: r.last_close_code,
        };
    });
    return { rows, next: rows.length === GATEWAY_STATUS_PAGE ? rows[rows.length - 1].organizationId : null };
}

// ── Who is in Discord voice: the worker's rows ──────────────────────────────

const SNOWFLAKE = /^[0-9]{17,20}$/;
const VOICE_PAGE = 1_000;
/** An org's rows are read at most this many pages; past it the read is refused rather than cut. */
const VOICE_PAGES_MAX = 10;
/** The Discord nets of an org with a channel bound: the worker's bindings. */
const DISCORD_NET_SELECT = 'id, discord_channel_id' as const;
const VOICE_MEMBER_SELECT = 'id, discord_id' as const;
const VOICE_ROW_SELECT = 'discord_user_id, channel_id, net_id, user_id' as const;
type VoiceRowDb = { discord_user_id: string; channel_id: string; net_id: string; user_id: number | null };

/** The org's Discord voice nets with a channel bound: channel id to net id. A failed read throws. */
export async function readVoiceBindings(organizationId: string): Promise<Map<string, string>> {
    if (!organizationId) throw new Error('readVoiceBindings: organizationId is required');
    const { data, error } = await supabase.from('comms_nets').select(DISCORD_NET_SELECT)
        .eq('organization_id', organizationId).eq('carrier', 'discord_voice').not('discord_channel_id', 'is', null)
        .order('id', { ascending: true }).limit(VOICE_PAGE);
    if (error) throw new Error(`readVoiceBindings: ${error.code ?? 'read failed'}`);
    const out = new Map<string, string>();
    for (const r of data ?? []) if (typeof r.discord_channel_id === 'string' && SNOWFLAKE.test(r.discord_channel_id)) out.set(r.discord_channel_id, r.id);
    return out;
}

/** Discord ids to member ids: linked, active members of THIS org only (not deleted, not departed). An id two rows share is nobody's. */
export async function resolveVoiceMembers(organizationId: string, discordUserIds: readonly string[]): Promise<Map<string, number>> {
    if (!organizationId) throw new Error('resolveVoiceMembers: organizationId is required');
    const ids = [...new Set(discordUserIds.filter((id) => SNOWFLAKE.test(id)))];
    const out = new Map<string, number>();
    const shared = new Set<string>();
    for (const part of chunks(ids, 200)) {
        const { data, error } = await supabase.from('users').select(VOICE_MEMBER_SELECT)
            .eq('organization_id', organizationId).in('discord_id', part).is('deleted_at', null).is('departed_at', null).limit(VOICE_PAGE);
        if (error) throw new Error(`resolveVoiceMembers: ${error.code ?? 'read failed'}`);
        for (const r of data ?? []) {
            if (typeof r.discord_id !== 'string') continue;
            if (out.has(r.discord_id)) shared.add(r.discord_id);
            out.set(r.discord_id, r.id);
        }
    }
    for (const id of shared) out.delete(id);
    return out;
}

async function readVoiceRows(organizationId: string, netIds: readonly string[] | null): Promise<VoiceRowDb[]> {
    const out: VoiceRowDb[] = [];
    let after: string | null = null;
    for (let page = 0; page < VOICE_PAGES_MAX; page++) {
        let q = supabase.from('comms_discord_voice').select(VOICE_ROW_SELECT).eq('organization_id', organizationId);
        if (netIds !== null) q = q.in('net_id', [...netIds]);
        if (after !== null) q = q.gt('discord_user_id', after);
        const { data, error } = await q.order('discord_user_id', { ascending: true }).limit(VOICE_PAGE);
        if (error) throw new Error(`readVoiceRows: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as VoiceRowDb[];
        out.push(...rows);
        if (rows.length < VOICE_PAGE) return out;
        after = rows[rows.length - 1].discord_user_id;
    }
    throw new Error('readVoiceRows: too many rows');
}

export interface VoiceRowWrite {
    discordUserId: string;
    channelId: string;
    netId: string;
    userId: number | null;
}

/** Who the worker last wrote into a bound channel, by Discord id: the picture a log line is a change FROM. */
export type VoiceLogPicture = ReadonlyMap<string, { channelId: string; userId: number | null }>;

/**
 * The org's rows become exactly `rows`: the gone deleted, the new and the moved upserted, the rest untouched. Once every write landed, a LINKED member's
 * change is the comms log's line: `joined` a bound channel, `left` it, or both for a move between two. Someone not linked writes none. A turn-off or a
 * stale link (clearVoiceRows, markGatewayStale) writes none: those people did not leave, MyRSI stopped seeing them. The change is counted from
 * `logFrom`, the worker's own last picture in this process, never from what the table holds when there is one; `null` (no picture of its own: a
 * takeover, a process's first write) counts from the table, which only a stale mark, a turn-off or the guild gone empties, so a `left` read from it is
 * true. `joined` false writes no `joined`, and still every `left`; it defaults to false for `null`. Left out, from the table.
 */
export async function writeVoiceRows(
    organizationId: string,
    rows: readonly VoiceRowWrite[],
    logFrom?: VoiceLogPicture | null,
    joined: boolean = logFrom !== null,
): Promise<void> {
    if (!organizationId) throw new Error('writeVoiceRows: organizationId is required');
    const want = new Map(rows.filter((r) => SNOWFLAKE.test(r.discordUserId) && SNOWFLAKE.test(r.channelId)).map((r) => [r.discordUserId, r]));
    const have = new Map((await readVoiceRows(organizationId, null)).map((r) => [r.discord_user_id, r]));
    const gone = [...have.keys()].filter((id) => !want.has(id));
    for (const part of chunks(gone, 200)) {
        const { error } = await supabase.from('comms_discord_voice').delete().eq('organization_id', organizationId).in('discord_user_id', part);
        if (error) throw new Error(`writeVoiceRows: ${error.code ?? 'delete failed'}`);
    }
    const changed = [...want.values()].filter((r) => {
        const h = have.get(r.discordUserId);
        return !h || h.channel_id !== r.channelId || h.net_id !== r.netId || (h.user_id ?? null) !== r.userId;
    });
    for (const part of chunks(changed, 500)) {
        const { error } = await supabase.from('comms_discord_voice').upsert(part.map((r) => ({
            organization_id: organizationId,
            discord_user_id: r.discordUserId,
            channel_id: r.channelId,
            net_id: r.netId,
            user_id: r.userId,
        })), { onConflict: 'organization_id,discord_user_id' });
        if (error) throw new Error(`writeVoiceRows: ${error.code ?? 'write failed'}`);
    }
    const before: VoiceLogPicture = logFrom ?? new Map([...have].map(([id, h]) => [id, { channelId: h.channel_id, userId: h.user_id ?? null }]));
    const lines: CommsLogEntry[] = [];
    for (const [id, b] of before) {
        if (!want.has(id) && b.userId !== null) lines.push({ kind: 'left', room: roomForDiscord(b.channelId), subjectId: b.userId });
    }
    for (const r of want.values()) {
        const b = before.get(r.discordUserId);
        if (b && b.userId !== null && b.channelId !== r.channelId) lines.push({ kind: 'left', room: roomForDiscord(b.channelId), subjectId: b.userId });
        if (joined && r.userId !== null && (!b || b.channelId !== r.channelId || b.userId !== r.userId)) lines.push({ kind: 'joined', room: roomForDiscord(r.channelId), subjectId: r.userId });
    }
    if (lines.length > 0) await logComms(organizationId, lines);
}

/** Every voice row of the org, gone. */
export async function clearVoiceRows(organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('clearVoiceRows: organizationId is required');
    const { error } = await supabase.from('comms_discord_voice').delete().eq('organization_id', organizationId);
    if (error) throw new Error(`clearVoiceRows: ${error.code ?? 'delete failed'}`);
}

/** Whether the org's bot is on (`enabled`): the emergency post's buttons and its seeded ✅ ride only while it is. A failed read throws. */
export async function isDiscordBotOn(organizationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('isDiscordBotOn: organizationId is required');
    const { data, error } = await supabase.from('comms_discord_links').select('enabled').eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`isDiscordBotOn: ${error.code ?? 'read failed'}`);
    return data?.enabled === true;
}

// ── The board's Discord answer ───────────────────────────────────────────

/** The worker is seen only while its heartbeat is this fresh (the supervisor's own stale line, STALE_MS). */
export const DISCORD_LIVE_MS = 90_000;
const BOARD_LINK_SELECT = 'enabled, state, last_heartbeat_at, guild_id' as const;
/** States the worker holds a socket in: url_lost stops the commands, not the socket. */
const SEEING_STATES: ReadonlySet<string> = new Set(['live', 'url_lost']);

/** A Discord net the viewer was given as a board row. */
export interface BoardDiscordNet {
    netKey: CommsNetKey;
    netId: string;
    channelId: string | null;
}

const joinHrefOf = (guildId: string, channelId: string | null): string | null =>
    SNOWFLAKE.test(guildId) && channelId !== null && SNOWFLAKE.test(channelId) ? `https://discord.com/channels/${guildId}/${channelId}` : null;

/**
 * The board's Discord answer for the Discord nets the viewer was given as rows (`nets`, already cut by their hear rule). Off: nothing is
 * claimed. Seen (enabled, a socket in live or url_lost, a heartbeat inside 90 s): each net's linked members and a count of the rest, read
 * only for those nets. Anything else is unavailable with no count and no rows read; a failed read of our own record is unavailable too,
 * never a guess.
 */
export async function readBoardDiscord(organizationId: string, nets: readonly BoardDiscordNet[], nowMs: number): Promise<DiscordVoiceRead> {
    if (!organizationId) throw new Error('readBoardDiscord: organizationId is required');
    // No Discord net on this viewer's board: nothing to say, and nothing is read (every poll, every 5 s).
    if (nets.length === 0) return { configured: false };
    const at = new Date(nowMs).toISOString();
    const link = await supabase.from('comms_discord_links').select(BOARD_LINK_SELECT).eq('organization_id', organizationId).maybeSingle();
    if (link.error) {
        log.warn('the board could not read the Discord link', { organizationId, code: link.error.code });
        return { configured: true, source: 'unavailable', checkedAt: at, reason: 'unread', nets: nets.map((n) => ({ netKey: n.netKey, joinHref: null })) };
    }
    const row = link.data;
    if (!row || row.enabled !== true) return { configured: false };
    const ways = nets.map((n) => ({ netKey: n.netKey, joinHref: joinHrefOf(row.guild_id, n.channelId) }));
    const beat = row.last_heartbeat_at === null ? Number.NaN : Date.parse(row.last_heartbeat_at);
    const seen = SEEING_STATES.has(row.state) && Number.isFinite(beat) && nowMs - beat < DISCORD_LIVE_MS;
    if (!seen) return { configured: true, source: 'unavailable', checkedAt: at, reason: 'lost', nets: ways };
    let rows: VoiceRowDb[] = [];
    try {
        if (nets.length > 0) rows = await readVoiceRows(organizationId, nets.map((n) => n.netId));
    } catch (e) {
        log.warn('the board could not read who is in Discord voice', { organizationId, err: e });
        return { configured: true, source: 'unavailable', checkedAt: at, reason: 'unread', nets: ways };
    }
    const byNet = new Map<string, { users: Set<number>; notLinked: number }>();
    for (const r of rows) {
        const slot = byNet.get(r.net_id) ?? { users: new Set<number>(), notLinked: 0 };
        if (typeof r.user_id === 'number') slot.users.add(r.user_id);
        else slot.notLinked++;
        byNet.set(r.net_id, slot);
    }
    return {
        configured: true,
        source: 'live',
        asOf: at,
        // A net with no channel bound is watched by nobody: it carries no reading, so it never reads a live "Nobody on it".
        nets: nets.flatMap((n, i) => {
            if (n.channelId === null || !SNOWFLAKE.test(n.channelId)) return [];
            const slot = byNet.get(n.netId);
            return [{ netKey: n.netKey, joinHref: ways[i].joinHref, userIds: slot ? [...slot.users].sort((a, b) => a - b) : [], notLinked: slot?.notLinked ?? 0 }];
        }),
    };
}


const SIGHT_LINK_SELECT = 'enabled, state, last_heartbeat_at, guild_id, keep_op_channels' as const;

/** On (enabled), seen (the board's own rule; live or url_lost, a heartbeat inside 90 s), its guild. */
export interface DiscordSight {
    on: boolean;
    seen: boolean;
    guildId: string | null;
    keepOpChannels: boolean;
    /** When the worker last said it saw the guild (the status page's time for a lost sight); null when it never has or the bot is off. */
    heartbeatAt: string | null;
}

/** One read of the link. A failed read throws: a move or a channel is never made on a guess about the bot. */
export async function readDiscordSight(organizationId: string, nowMs: number = Date.now()): Promise<DiscordSight> {
    if (!organizationId) throw new Error('readDiscordSight: organizationId is required');
    const { data, error } = await supabase.from('comms_discord_links').select(SIGHT_LINK_SELECT).eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`readDiscordSight: ${error.code ?? 'read failed'}`);
    if (!data || data.enabled !== true) return { on: false, seen: false, guildId: null, keepOpChannels: data?.keep_op_channels === true, heartbeatAt: null };
    const beat = data.last_heartbeat_at === null ? Number.NaN : Date.parse(data.last_heartbeat_at);
    const seen = SEEING_STATES.has(data.state) && Number.isFinite(beat) && nowMs - beat < DISCORD_LIVE_MS;
    return {
        on: true, seen, guildId: SNOWFLAKE.test(data.guild_id) ? data.guild_id : null, keepOpChannels: data.keep_op_channels === true,
        heartbeatAt: Number.isFinite(beat) ? new Date(beat).toISOString() : null,
    };
}

const DISCORD_VOICE_OF_SELECT = 'user_id, discord_user_id, channel_id, net_id' as const;

/** One page of the linked members the worker sees in bound channels (lib/commsCut.ts checkOrgNets 'all'), and the walk's ceiling. */
const LINKED_PAGE = 500;
const LINKED_MAX = 10_000;

/**
 * Every member the worker sees in a bound channel of this org now (a linked Discord account; anyone not linked is no member to judge),
 * paged by member id (`gt` leaves an unlinked row's null id out). A failed read throws: the org-wide cut never takes "could not tell"
 * for nobody.
 */
export async function readLinkedInDiscordVoice(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('readLinkedInDiscordVoice: organizationId is required');
    const ids = new Set<number>();
    let after = 0;
    while (ids.size < LINKED_MAX) {
        const { data, error } = await supabase.from('comms_discord_voice').select('user_id')
            .eq('organization_id', organizationId).gt('user_id', after)
            .order('user_id', { ascending: true }).limit(LINKED_PAGE);
        if (error) throw new Error(`readLinkedInDiscordVoice: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<{ user_id: number | null }>;
        for (const r of rows) if (typeof r.user_id === 'number') ids.add(r.user_id);
        const last = rows[rows.length - 1]?.user_id;
        if (rows.length < LINKED_PAGE || typeof last !== 'number') break;
        after = last;
    }
    return [...ids];
}

/** Who among these members the worker sees in a bound channel now: member id to their Discord id and channel. A failed read throws. */
export async function readMembersInDiscordVoice(organizationId: string, userIds: readonly number[]): Promise<Map<number, { discordUserId: string; channelId: string; netId: string }>> {
    if (!organizationId) throw new Error('readMembersInDiscordVoice: organizationId is required');
    const out = new Map<number, { discordUserId: string; channelId: string; netId: string }>();
    const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
    for (const part of chunks(ids, 200)) {
        const { data, error } = await supabase.from('comms_discord_voice').select(DISCORD_VOICE_OF_SELECT)
            .eq('organization_id', organizationId).in('user_id', part).order('user_id', { ascending: true }).limit(part.length);
        if (error) throw new Error(`readMembersInDiscordVoice: ${error.code ?? 'read failed'}`);
        for (const r of data ?? []) {
            if (typeof r.user_id === 'number' && SNOWFLAKE.test(r.discord_user_id) && SNOWFLAKE.test(r.channel_id)) {
                out.set(r.user_id, { discordUserId: r.discord_user_id, channelId: r.channel_id, netId: r.net_id });
            }
        }
    }
    return out;
}

/** How many people (linked or not) the worker sees in one channel now. A failed read throws. */
/** One read's ceiling for who is in a channel (PostgREST's own); anyone past it is the caller's count's difference. */
const CHANNEL_PEOPLE_CAP = 1000;

/** Who the worker has in one voice channel: the linked members' ids, and how many it holds with no member linked. A failed read throws. */
export async function readDiscordChannelPeople(organizationId: string, channelId: string): Promise<{ userIds: number[]; notLinked: number; count: number }> {
    if (!organizationId) throw new Error('readDiscordChannelPeople: organizationId is required');
    if (!SNOWFLAKE.test(channelId)) return { userIds: [], notLinked: 0, count: 0 };
    // The exact count of the channel's rows rides the same statement (countInDiscordChannel's figure, past the cap
    // included), so the Run tab's read asks once for who is in it and how many.
    const { data, error, count } = await supabase.from('comms_discord_voice').select('user_id', { count: 'exact' })
        .eq('organization_id', organizationId).eq('channel_id', channelId)
        .order('discord_user_id', { ascending: true }).limit(CHANNEL_PEOPLE_CAP);
    if (error) throw new Error(`readDiscordChannelPeople: ${error.code ?? 'read failed'}`);
    const users = new Set<number>();
    let notLinked = 0;
    for (const r of (data ?? []) as Array<{ user_id: number | null }>) {
        if (typeof r.user_id === 'number') users.add(r.user_id);
        else notLinked++;
    }
    return { userIds: [...users].sort((a, b) => a - b), notLinked, count: count ?? 0 };
}

export async function countInDiscordChannel(organizationId: string, channelId: string): Promise<number> {
    if (!organizationId) throw new Error('countInDiscordChannel: organizationId is required');
    if (!SNOWFLAKE.test(channelId)) return 0;
    const { count, error } = await supabase.from('comms_discord_voice').select('discord_user_id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('channel_id', channelId);
    if (error) throw new Error(`countInDiscordChannel: ${error.code ?? 'read failed'}`);
    return count ?? 0;
}
