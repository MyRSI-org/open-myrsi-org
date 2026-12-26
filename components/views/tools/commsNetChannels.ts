import type { CommsCarrier, CommsNet } from '../../../types';
import type { DiscordChannelChoice, DiscordChannelsRead } from '../../../lib/commsBot/shapes';

/**
 * What the net form's channel picker offers. Pure, so the rules are tested without a render.
 *   - the channels of the kind the net carries: a text channel for a Discord text net, a voice channel for the rest;
 *   - grouped under their Discord categories, in the guild's order, channels with no category first;
 *   - a channel another net carries is not offered (one channel per net, one net per channel). The net's own channel always is;
 *   - a saved channel the bot no longer lists keeps a row of its own, so opening the form never unbinds it silently.
 */

/** A failed picker read, said as such. */
export const CHANNELS_UNREAD = 'MyRSI couldn\'t read your Discord server just now.';

/** While the bot is off the channel is only a way in: MyRSI does not watch it. On, the picker's own rule. Unknown says neither. */
export function channelHint(carrier: CommsCarrier, botOn: boolean | null): string | undefined {
    if (botOn === false) return 'A join link only. MyRSI doesn\'t watch the channel.';
    if (botOn === true && carrier === 'discord_voice') return 'Listed by the bot. One channel per net, one net per channel.';
    if (botOn === true) return 'Listed by the bot. One channel per net.';
    return undefined;
}

export interface ChannelGroup {
    key: string;
    /** The category's name, or null for channels outside any category. */
    label: string | null;
    channels: Array<Pick<DiscordChannelChoice, 'id' | 'name'>>;
}

export interface ChannelOptions {
    groups: ChannelGroup[];
    /** The net's saved channel when the bot no longer lists it, else null. */
    unknown: string | null;
}

export function channelOptions(read: Extract<DiscordChannelsRead, { ok: true }>, net: Pick<CommsNet, 'carrier' | 'key'>, value: string): ChannelOptions {
    const kind: DiscordChannelChoice['kind'] = net.carrier === 'discord_text' ? 'text' : 'voice';
    const own = net.key;
    const offered = read.channels.filter((c) => c.kind === kind && (!c.taken || c.carriedBy === own || c.id === value));
    const categoryName = new Map(read.categories.map((c) => [c.id, c.name]));
    const loose: ChannelGroup = { key: 'none', label: null, channels: [] };
    const byCategory = new Map<string, ChannelGroup>();
    for (const c of offered) {
        const label = c.parentId === null ? undefined : categoryName.get(c.parentId);
        if (label === undefined) {
            loose.channels.push({ id: c.id, name: c.name });
            continue;
        }
        const id = c.parentId as string;
        const g = byCategory.get(id) ?? { key: id, label, channels: [] };
        g.channels.push({ id: c.id, name: c.name });
        byCategory.set(id, g);
    }
    // The guild's category order, as Discord lists them.
    const ordered = read.categories.flatMap((c) => { const g = byCategory.get(c.id); return g ? [g] : []; });
    const groups = loose.channels.length > 0 ? [loose, ...ordered] : ordered;
    const unknown = value !== '' && !read.channels.some((c) => c.id === value) ? value : null;
    return { groups, unknown };
}
