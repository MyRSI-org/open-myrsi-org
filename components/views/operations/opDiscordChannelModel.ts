import type { OpDiscordChannel, OpDiscordChannelRead, OpDiscordChannelRemoved } from '../../../lib/commsBot/shapes';

/**
 * The operation's own Discord voice channel on the op page. Pure, so its rules are tested without a render. The server
 * (operation:get_discord_channel) decides what exists; these decide what is drawn from it.
 */

/** "1 person" / "3 people": the debrief's offer counts what goes with the channel. */
export const peopleCount = (n: number): string => (n === 1 ? '1 person' : `${n} people`);

/** The debrief's offer, with its count (1g: the app proposes, the human disposes). */
export function removeOfferWords(inChannel: number): string {
    if (inChannel === 0) return 'Remove the Discord channel? Nobody is in it.';
    return `Remove the Discord channel? ${peopleCount(inChannel)} ${inChannel === 1 ? 'is' : 'are'} in it.`;
}

/**
 * The offer is drawn only for the host's staff holding operations:manage, only when the server offers it (concluded, made by MyRSI,
 * the org keeps no op channels, the bot on) and only with a live count: a removal is refused without one, so it is never offered blind.
 */
export function showsRemoveOffer(channel: OpDiscordChannel | null, mayManage: boolean): channel is OpDiscordChannel & { inChannel: number } {
    return mayManage && channel !== null && channel.offerRemove && channel.ours && channel.inChannel !== null;
}

/** The Comms tab offers Make only where the server says it may and to the staff who may press it. */
export function showsMake(read: OpDiscordChannelRead, mayManage: boolean): boolean {
    return mayManage && read.channel === null && read.makeable === true;
}

/** A removal's answer: gone, refused in words, or refused because the count moved (the offer is drawn again with the new count). */
export function removeOutcome(answer: OpDiscordChannelRemoved): { kind: 'gone' } | { kind: 'refused'; words: string; inChannel: number | null } {
    if (answer.ok) return { kind: 'gone' };
    return { kind: 'refused', words: answer.words, inChannel: typeof answer.inChannel === 'number' ? answer.inChannel : null };
}

/** The answer read back, or null when it is not the contract (an unreadable answer is said as a failed read, never as "none"). */
export function parseOpChannelRead(v: unknown): OpDiscordChannelRead | null {
    if (typeof v !== 'object' || v === null || !('channel' in v)) return null;
    const r = v as { channel: unknown; makeable?: unknown };
    if (r.channel === null) return { channel: null, makeable: r.makeable === true };
    const c = r.channel as Partial<OpDiscordChannel> | null;
    if (typeof c !== 'object' || c === null || typeof c.channelId !== 'string') return null;
    const people = c.people && Array.isArray(c.people.userIds) && typeof c.people.notLinked === 'number'
        ? { userIds: c.people.userIds.filter((id): id is number => Number.isSafeInteger(id)), notLinked: c.people.notLinked }
        : null;
    return {
        channel: {
            channelId: c.channelId,
            joinHref: typeof c.joinHref === 'string' && c.joinHref.startsWith('https://discord.com/') ? c.joinHref : null,
            ours: c.ours === true,
            inChannel: typeof c.inChannel === 'number' && Number.isSafeInteger(c.inChannel) && c.inChannel >= 0 ? c.inChannel : null,
            people,
            offerRemove: c.offerRemove === true,
            watched: c.watched === true,
        },
    };
}
