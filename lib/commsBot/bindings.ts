// =============================================================================
// A net bound to a Discord channel
// =============================================================================
// comms:update_net and comms:create_net stay the only writers (lib/db/comms.ts); this file is what they ask before and after:
//   before  the channel is one of THIS org's guild's channels (listGuildChannels, the bot's own read; a miss on the minute's cached list
//           reads the guild afresh before it refuses), of the kind the net carries (a text net a text channel, every other net a
//           voice one), one the org's members can see in Discord (readOpenGuildChannels: @everyone or the Member role's mapped
//           Discord roles may View Channel there), and no other net of the org carries it ("That channel already carries Hangar
//           Bay."). A failed Discord read refuses in words, never a guess either way. after a Discord voice net's note: one message
//           in the channel's own chat (a voice channel has no topic), posted on bind, edited on rename, deleted on unbind and on
//           delete. Only while the bot is on; never fails the write; mentions nobody. A Discord text net's channel topic (1g "The
//           channel describes itself"): written on bind and on rename while the bot is on, taken back on unbind and on delete only
//           while it still reads as MyRSI wrote it; never fails the write, a refusal logged. The picker reads
//           `listBindableChannels` through comms:discord_channels (comms:manage, the net form's gate). No Discord user id is read
//           here, and nothing secret reaches a log: the token goes only into lib/discord.ts's header.

import { supabase } from '../db/common.js';
import { isDiscordBotOn, readDiscordSight } from '../db/commsDiscord.js';
import { deleteBotMessage, editBotMessage, listGuildChannels, postBotMessage, readChannelTopic, readOpenGuildChannels, setChannelTopic } from '../discord.js';
import { DISCORD_BOT_NOT_CONFIGURED_MESSAGE, DISCORD_SNOWFLAKE_RE } from '../discordConfigKeys.js';
import { netKeyOf, netRefOfRecord, isCommsCarrier } from '../commsNets.js';
import { getOrgSecret } from '../secrets.js';
import { SecurityDenial } from '../errors.js';
import { cache } from '../cache.js';
import { log as baseLog } from '../log.js';
import { bindingNoteText, bindingTopicText, plainForDiscord } from './words.js';
import { parseRoomRef } from '../commsNets.js';
import type { CommsCarrier, CommsNetKey } from '../../types.js';
import type { DiscordChannelChoice, DiscordChannelsRead } from './shapes.js';

export type { DiscordChannelChoice, DiscordChannelsRead };

const log = baseLog.child({ module: 'lib.commsBot.bindings' });

export const BINDING_WORDS = {
    taken: (net: string): string => `That channel already carries ${net}.`,
    notOurs: 'That channel isn\'t in your Discord server.',
    unread: 'MyRSI couldn\'t read your Discord server just now. Try again.',
    noBot: 'Connect a Discord bot in Connections first.',
    voiceOnly: 'Pick a voice channel for a Discord voice net.',
    textOnly: 'Pick a text channel for a Discord text net.',
    voiceChannel: 'Pick a voice channel for this net.',
    hidden: 'Your members can\'t see that channel in Discord. Pick one they can see.',
} as const;

/** Discord's channel types a net may carry: voice (2) and stage (13); text (0) and announcement (5). */
const VOICE_TYPES: ReadonlySet<number> = new Set([2, 13]);
const TEXT_TYPES: ReadonlySet<number> = new Set([0, 5]);

const BINDING_SELECT = 'id, scope, carrier, name, channel_slug, unit_id, discord_channel_id' as const;
const NOTE_SELECT = 'id, carrier, name, discord_channel_id, discord_note_message_id' as const;
const BOUND_READ_CAP = 1_000;

interface BoundRow {
    id: string;
    scope: string;
    carrier: string;
    name: string | null;
    channel_slug: string | null;
    unit_id: number | null;
    discord_channel_id: string | null;
}

/** The other net's name, as the binder reads it in the editor. An operation's or a request's net is named by its kind only. */
async function nameOfBoundNet(organizationId: string, row: BoundRow): Promise<string> {
    if (row.scope === 'operation') return 'an operation\'s net';
    if (row.scope === 'request') return 'a request\'s net';
    if (typeof row.name === 'string' && row.name.trim() !== '') return row.name.trim();
    const table = row.channel_slug !== null ? 'radio_channels' : row.unit_id !== null ? 'units' : null;
    if (table !== null) {
        const id = row.channel_slug ?? row.unit_id;
        const { data } = await supabase.from(table).select('name').eq('organization_id', organizationId).eq('id', id as string).maybeSingle();
        const name = (data as { name?: unknown } | null)?.name;
        if (typeof name === 'string' && name.trim() !== '') return name.trim();
    }
    return 'another net';
}

/** One fresh read of the guild's channels per org in this window: a save naming unknown ids again and again never spends the bot's token. */
const FRESH_GUILD_READ_MS = 10_000;

/**
 * Refuses a channel this net may not carry, in words, before anything is written. `selfNetId` is the net's own `comms_nets` row (an
 * update re-saving its channel is not "another net"); null for a net not written yet. Throws a SecurityDenial for a channel outside the
 * org's guild, an Error with the binder's words for everything else.
 */
export async function assertChannelBindable(
    organizationId: string,
    channelId: string,
    opts: { carrier: CommsCarrier; selfNetId: string | null },
): Promise<void> {
    if (!organizationId) throw new Error('assertChannelBindable: organizationId is required');
    if (!DISCORD_SNOWFLAKE_RE.test(channelId)) throw new Error('A Discord channel id is 17 to 20 digits.');
    let guild = await listGuildChannels(organizationId);
    if (guild.error !== null) throw new Error(guild.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE ? BINDING_WORDS.noBot : BINDING_WORDS.unread);
    let channel = guild.channels.find((c) => c.id === channelId);
    if (!channel) {
        // The list is cached a minute: a channel made since is not in it. Read the guild afresh before calling it someone else's,
        // once a window per org: past it, the words say try again (never a guess that calls a new channel someone else's).
        const freshKey = `binding_fresh_read:${organizationId}`;
        if (cache.get<true>(freshKey)) throw new Error(BINDING_WORDS.unread);
        cache.set(freshKey, true, FRESH_GUILD_READ_MS);
        // Spaced here (FRESH_GUILD_READ_MS), so the directory another forced read cached a moment ago does not answer it: a
        // channel made since must not read as someone else's.
        guild = await listGuildChannels(organizationId, { forceRefresh: true, spacedByCaller: true });
        if (guild.error !== null) throw new Error(guild.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE ? BINDING_WORDS.noBot : BINDING_WORDS.unread);
        channel = guild.channels.find((c) => c.id === channelId);
    }
    if (!channel) {
        throw new SecurityDenial(BINDING_WORDS.notOurs, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, fn: 'assertChannelBindable' },
        });
    }
    if (opts.carrier === 'discord_voice' && !VOICE_TYPES.has(channel.type)) throw new Error(BINDING_WORDS.voiceOnly);
    if (opts.carrier === 'discord_text' && !TEXT_TYPES.has(channel.type)) throw new Error(BINDING_WORDS.textOnly);
    // Any other net (LiveKit, a written carrier) names a voice channel to join beside it, as the form offers.
    if (opts.carrier !== 'discord_voice' && opts.carrier !== 'discord_text' && !VOICE_TYPES.has(channel.type)) throw new Error(BINDING_WORDS.voiceChannel);
    // A channel only some can see in Discord (an officers' room) carries no net: a bound channel's occupants reach the board.
    const open = await readOpenGuildChannels(organizationId);
    if (open === null) throw new Error(BINDING_WORDS.unread);
    if (!open.has(channel.id)) throw new Error(BINDING_WORDS.hidden);

    let q = supabase.from('comms_nets').select(BINDING_SELECT)
        .eq('organization_id', organizationId)
        .eq('discord_channel_id', channelId);
    if (opts.selfNetId !== null) q = q.neq('id', opts.selfNetId);
    const { data, error } = await q.order('id', { ascending: true }).limit(1);
    if (error) {
        log.warn('the nets bound to a channel could not be read', { organizationId, code: error.code });
        throw new Error(BINDING_WORDS.unread);
    }
    const other = (data ?? [])[0] as BoundRow | undefined;
    if (other) throw new Error(BINDING_WORDS.taken(await nameOfBoundNet(organizationId, other)));
}

/** comms:discord_channels: the guild's channels for the net form's picker, or why they could not be read (never an empty list for that). */
export async function listBindableChannels(organizationId: string): Promise<DiscordChannelsRead> {
    if (!organizationId) throw new Error('listBindableChannels: organizationId is required');
    const guild = await listGuildChannels(organizationId);
    if (guild.error !== null) {
        return guild.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE
            ? { ok: false, reason: 'not_configured', words: BINDING_WORDS.noBot }
            : { ok: false, reason: 'unread', words: BINDING_WORDS.unread };
    }
    const { data, error } = await supabase.from('comms_nets').select(BINDING_SELECT)
        .eq('organization_id', organizationId)
        .not('discord_channel_id', 'is', null)
        .order('id', { ascending: true })
        .limit(BOUND_READ_CAP);
    if (error) {
        log.warn('the bound nets could not be read for the picker', { organizationId, code: error.code });
        return { ok: false, reason: 'unread', words: BINDING_WORDS.unread };
    }
    const carried = new Map<string, CommsNetKey>();
    for (const row of (data ?? []) as BoundRow[]) {
        if (typeof row.discord_channel_id !== 'string' || !isCommsCarrier(row.carrier)) continue;
        // An operation's or a request's net is not edited in the net form: the channel reads taken, with no key to open.
        if (row.scope !== 'standing' && row.scope !== 'unit') continue;
        carried.set(row.discord_channel_id, netKeyOf(netRefOfRecord({ id: row.id, scope: row.scope as 'standing' | 'unit', carrier: row.carrier, channelSlug: row.channel_slug, unitId: row.unit_id })));
    }
    // Only the channels the org's members can see in Discord are offered, and only the categories that are open or hold one of
    // them: a hidden channel's name never reaches the picker. Could not tell is the unread words, never a guess.
    const open = await readOpenGuildChannels(organizationId);
    if (open === null) return { ok: false, reason: 'unread', words: BINDING_WORDS.unread };
    const taken = new Set((data ?? []).map((r) => (r as BoundRow).discord_channel_id));
    const channels: DiscordChannelChoice[] = guild.channels
        .filter((c) => open.has(c.id))
        .filter((c) => VOICE_TYPES.has(c.type) || TEXT_TYPES.has(c.type))
        .map((c) => ({
            id: c.id,
            name: c.name,
            kind: VOICE_TYPES.has(c.type) ? 'voice' as const : 'text' as const,
            parentId: c.parentId,
            taken: taken.has(c.id),
            carriedBy: carried.get(c.id) ?? null,
        }));
    // Whether the bot is on decides the form's words (a join link only while it is off); a failed read claims neither (null).
    const botOn = await isDiscordBotOn(organizationId).catch(() => null);
    const parents = new Set(channels.map((c) => c.parentId).filter((id): id is string => id !== null));
    const categories = (guild.categories ?? []).filter((c) => open.has(c.id) || parents.has(c.id));
    return { ok: true, guildName: guild.guildName, botOn, channels, categories };
}

/** A bound channel's name for the all-stations line ("and posted in #hangar-bay"), from the bot's cached guild read; null when unread. */
export async function boundChannelName(organizationId: string, channelId: string): Promise<string | null> {
    try {
        const guild = await listGuildChannels(organizationId);
        if (guild.error !== null) return null;
        return guild.channels.find((c) => c.id === channelId)?.name ?? null;
    } catch {
        return null;
    }
}

/** The note in a bound voice channel's chat: in the import-free words module, so the net form shows the same sentence. */
export { bindingNoteText };

/** What a binding was before the write, for the note to follow it. */
export interface BindingBefore {
    channelId: string | null;
    noteId: string | null;
    /** The net's name before the write (a text channel's topic names it). */
    name?: string | null;
}

/** The row's channel and note as they stand (null when there is no such row). A failed read is null: the note is best-effort. */
export async function readBindingBefore(organizationId: string, netId: string): Promise<BindingBefore | null> {
    if (!organizationId) throw new Error('readBindingBefore: organizationId is required');
    const { data, error } = await supabase.from('comms_nets').select(NOTE_SELECT).eq('organization_id', organizationId).eq('id', netId).maybeSingle();
    if (error || !data) return null;
    return { channelId: data.discord_channel_id ?? null, noteId: data.discord_note_message_id ?? null, name: data.name ?? null };
}

async function writeNoteId(organizationId: string, netId: string, noteId: string | null): Promise<void> {
    const { error } = await supabase.from('comms_nets').update({ discord_note_message_id: noteId }).eq('organization_id', organizationId).eq('id', netId);
    if (error) log.warn('a bound channel\'s note id was not saved', { organizationId, code: error.code });
}

/**
 * After a Discord voice net's write: the note follows the binding. Never throws and never fails the write. Posting needs the bot on;
 * taking an old note away needs only the token. `before` null is a net just made.
 */
export async function syncBindingNote(organizationId: string, netId: string, before: BindingBefore | null): Promise<void> {
    try {
        const { data, error } = await supabase.from('comms_nets').select(NOTE_SELECT).eq('organization_id', organizationId).eq('id', netId).maybeSingle();
        if (error) throw new Error(error.code ?? 'read failed');
        const prior: BindingBefore = before ?? { channelId: null, noteId: null };
        const net = data as { carrier: string; name: string | null; discord_channel_id: string | null; discord_note_message_id: string | null } | null;
        const nowChannel = net && net.carrier === 'discord_voice' ? net.discord_channel_id : null;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return;
        let noteId = net?.discord_note_message_id ?? prior.noteId;
        if (prior.channelId !== null && prior.noteId !== null && prior.channelId !== nowChannel) {
            await deleteBotMessage(token, prior.channelId, prior.noteId);
            noteId = null;
            if (net) await writeNoteId(organizationId, netId, null);
        }
        if (!net || nowChannel === null) return;
        const sight = await readDiscordSight(organizationId);
        if (!sight.on) return;
        const text = bindingNoteText(net.name ?? 'Discord');
        if (noteId !== null) {
            const edited = await editBotMessage(token, nowChannel, noteId, text);
            if (edited.ok) return;
            if (edited.status !== 404) return;
        }
        const posted = await postBotMessage(token, nowChannel, text);
        if (posted.ok) await writeNoteId(organizationId, netId, posted.value.id);
    } catch (e) {
        log.warn('a bound channel\'s note was not kept', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** A Discord voice net going away: its note goes with it, as far as Discord lets. Never throws. */
export async function dropBindingNote(organizationId: string, before: BindingBefore | null): Promise<void> {
    if (!before || before.channelId === null || before.noteId === null) return;
    try {
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (token) await deleteBotMessage(token, before.channelId, before.noteId);
    } catch (e) {
        log.warn('a bound channel\'s note was not taken away', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** A topic MyRSI wrote on a channel no longer bound: cleared only while it still reads as ours (an edit in Discord since is kept). */
async function takeBackTopic(organizationId: string, token: string, channelId: string, name: string | null | undefined): Promise<void> {
    const read = await readChannelTopic(token, channelId);
    if (!read.ok) {
        if (read.status !== 404) log.warn('a text channel\'s topic could not be read to take it back', { organizationId, status: read.status, code: read.code });
        return;
    }
    if (read.value.topic !== bindingTopicText(name ?? 'Discord')) return;
    const cleared = await setChannelTopic(token, channelId, '');
    if (!cleared.ok) log.warn('a text channel\'s topic was not taken back', { organizationId, status: cleared.status, code: cleared.code });
}

/**
 * After a Discord text net's write: its channel's topic follows the binding and the name. Never throws and never fails the write;
 * a topic Discord refuses (a missing permission, its own two-a-ten-minutes limit on a channel's edits) is logged with its status.
 * Writing needs the bot on; taking an old topic back needs only the token. `before` null is a net just made.
 */
export async function syncBindingTopic(organizationId: string, netId: string, before: BindingBefore | null): Promise<void> {
    try {
        const { data, error } = await supabase.from('comms_nets').select(NOTE_SELECT).eq('organization_id', organizationId).eq('id', netId).maybeSingle();
        if (error) throw new Error(error.code ?? 'read failed');
        const net = data as { carrier: string; name: string | null; discord_channel_id: string | null } | null;
        if (net && net.carrier !== 'discord_text') return;
        const nowChannel = net?.discord_channel_id ?? null;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return;
        if (before !== null && before.channelId !== null && before.channelId !== nowChannel) {
            await takeBackTopic(organizationId, token, before.channelId, before.name);
        }
        if (!net || nowChannel === null) return;
        // Nothing the topic says moved (the same channel, the same name): Discord's edit limit is not spent on it.
        if (before !== null && before.channelId === nowChannel && (before.name ?? null) === net.name) return;
        const sight = await readDiscordSight(organizationId);
        if (!sight.on) return;
        const written = await setChannelTopic(token, nowChannel, bindingTopicText(net.name ?? 'Discord'));
        if (!written.ok) log.warn('a bound text channel\'s topic was not written', { organizationId, status: written.status, code: written.code });
    } catch (e) {
        log.warn('a bound text channel\'s topic was not kept', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** A Discord text net going away: its topic goes with it, while it still reads as ours. Never throws. */
export async function dropBindingTopic(organizationId: string, before: BindingBefore | null): Promise<void> {
    if (!before || before.channelId === null) return;
    try {
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (token) await takeBackTopic(organizationId, token, before.channelId, before.name);
    } catch (e) {
        log.warn('a text channel\'s topic was not taken back', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/**
 * All stations on a net bound to a Discord channel (1j): the call is also posted in that channel, mentioning nobody. A standing or a
 * unit net only: an operation's or a request's call stays in MyRSI (its words can be classified, and the guild includes Clients).
 * Only while the bot is on. Never throws and never fails the call; answers the channel it was posted in, or null.
 */
export async function postCallToBoundChannel(organizationId: string, room: string, body: string): Promise<string | null> {
    try {
        const ref = parseRoomRef(room);
        if (ref === null || (ref.kind !== 'channel' && ref.kind !== 'unit')) return null;
        let q = supabase.from('comms_nets').select('discord_channel_id').eq('organization_id', organizationId);
        q = ref.kind === 'channel' ? q.eq('scope', 'standing').eq('channel_slug', ref.id) : q.eq('scope', 'unit').eq('unit_id', ref.id);
        const { data, error } = await q.maybeSingle();
        if (error) throw new Error(error.code ?? 'read failed');
        const channelId = (data as { discord_channel_id?: unknown } | null)?.discord_channel_id;
        if (typeof channelId !== 'string' || !DISCORD_SNOWFLAKE_RE.test(channelId)) return null;
        const sight = await readDiscordSight(organizationId);
        if (!sight.on) return null;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return null;
        const posted = await postBotMessage(token, channelId, `All stations: ${plainForDiscord(body)}`);
        if (!posted.ok) {
            log.warn('an all-stations call was not posted in its Discord channel', { organizationId, status: posted.status, code: posted.code });
            return null;
        }
        return channelId;
    } catch (e) {
        log.warn('an all-stations call could not be posted in Discord', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return null;
    }
}
