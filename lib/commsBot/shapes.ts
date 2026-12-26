// =============================================================================
// import-free, so the browser program may read it
// =============================================================================

/**
 * One channel the net form's picker may offer (comms:discord_channels). `taken`: some net of the org carries it; `carriedBy` is that net's
 * editor key when it is a standing or unit net (an operation's channel reads taken with no key to open).
 */
export interface DiscordChannelChoice {
    id: string;
    name: string;
    kind: 'voice' | 'text';
    parentId: string | null;
    taken: boolean;
    carriedBy: `channel:${string}` | `unit:${number}` | `net:${string}` | null;
}

/** comms:discord_channels: the guild's channels, or why they could not be read. */
export type DiscordChannelsRead =
    | { ok: true; guildName: string | null; botOn: boolean | null; channels: DiscordChannelChoice[]; categories: Array<{ id: string; name: string }> }
    | { ok: false; reason: 'not_configured' | 'unread'; words: string };

/**
 * `operation:get_discord_channel` (operations:view, the op's projection; an ally's reader gets null): the operation's own channel, or
 * null when it has none. `inChannel` is the worker's live
 * count, null when Discord is not seen (never a zero it cannot vouch for). `offerRemove`: concluded, made by MyRSI, the org keeps no op
 * channels, the bot on (the debrief's "Remove the Discord channel? 3 people are in it.").
 */
export interface OpDiscordChannel {
    channelId: string;
    joinHref: string | null;
    ours: boolean;
    inChannel: number | null;
    /** Who is in it (the Run tab beside the ORBAT): members by id, the unlinked as a count; null when Discord is not seen. */
    people: { userIds: number[]; notLinked: number } | null;
    offerRemove: boolean;
    /** The org's bot is on, so who is in the channel can change while you look (the Run tab polls only then). */
    watched: boolean;
}

/** The answers: `operation:get_discord_channel`, then `operation:discord_channel`'s make (Retry, a repeating op's Make) and remove. */
export type OpDiscordChannelRead = {
    channel: OpDiscordChannel | null;
    /** With no channel: the operations:manage holder may Make one now (bot on, a category named, published and not concluded). */
    makeable?: boolean;
};
export type OpDiscordChannelMade = { ok: true; channelId: string };
/** A refused remove keeps its words; a count that moved carries the new count, so the offer can be drawn again. */
export type OpDiscordChannelRemoved = { ok: true } | { ok: false; words: string; inChannel?: number };

/**
 * comms:net_discord_roles (admin:config:discord with comms:manage; 1g "Who may hear it"): each role on the net's stored hear list,
 * in its order, with the Discord roles the org's role map grants it. `synced`: the Discord role is on the guild's role list as last
 * synced (its name and colour from there); a mapped role that is not has no name. Names only: no Discord id reaches the browser.
 */
export interface NetDiscordRole {
    name: string | null;
    color: string | null;
    synced: boolean;
}
export interface NetDiscordRolesRead {
    roles: Array<{ roleId: number; discord: NetDiscordRole[] }>;
}

/** The answer as the browser lands it: rebuilt field by field, anything else null (a failure, never an empty answer). */
export function parseNetDiscordRoles(v: unknown): NetDiscordRolesRead | null {
    const roles = (v as { roles?: unknown } | null)?.roles;
    if (!Array.isArray(roles)) return null;
    const out: NetDiscordRolesRead['roles'] = [];
    for (const r of roles) {
        const roleId = (r as { roleId?: unknown } | null)?.roleId;
        const discord = (r as { discord?: unknown } | null)?.discord;
        if (typeof roleId !== 'number' || !Number.isInteger(roleId) || !Array.isArray(discord)) return null;
        const granted: NetDiscordRole[] = [];
        for (const d of discord) {
            const o = d as { name?: unknown; color?: unknown; synced?: unknown } | null;
            if (o === null || typeof o !== 'object' || typeof o.synced !== 'boolean') return null;
            const name = typeof o.name === 'string' && o.synced ? o.name : null;
            const color = typeof o.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.color) && o.synced ? o.color : null;
            granted.push({ name, color, synced: o.synced && name !== null });
        }
        out.push({ roleId, discord: granted });
    }
    return { roles: out };
}

/** comms:call's answer gains the Discord channel the call was also posted in (a net bound to one, the bot on), or null. */
export interface CommsCallDiscordPost {
    discordChannelId: string | null;
    /** The channel's name for "and posted in #name", null when the bot's guild read could not name it. */
    discordChannelName: string | null;
}
