// =============================================================================
// An operation's own Discord voice channel
// =============================================================================
// Made on publish when the bot is on and the org named an op category, never blocking or failing the publish: a failure is one
// sentence, and the op's Comms tab offers Retry. The channel is a `comms_nets` row (scope operation, `discord_channel_ours`) and a
// comms-plan entry; the announcement's embed and the scheduled event point at it. The name guild members include Clients and members
// off a PIN operation's roster, so an operation with a clearance or a marker, or a
//             PIN one, is `op-<first 6 of its id>`; anything else is `textForOutsiders(name)`. Decided by operationIsCoded, which
//             fails closed (a read that failed is coded). An edit that can change it (the name, the clearance, the markers) names the
//             channel again (`renameOpChannel`), only a channel MyRSI made, and only when the name differs. The row's name is written
//             only after Discord took the rename, so it is the name the guild sees. PIN a PIN operation's net is its roster's and a
//             voice channel is open to the guild, so a PIN operation has no Discord channel: none is made, Make is not offered, and an
//             edit that makes an operation PIN takes away the channel MyRSI made (`dropOpChannelForPin`, Keep op channels or not).
//             Pointing the announcement's Voice line and the scheduled event point at the channel only through `opChannelIdForEmbed`:
//             never for a PIN operation, and for a coded one only while the row's name is the code (a rename that did not land points
//             nowhere). Removal on conclude nothing is deleted. The debrief offers "Remove the Discord channel? 3 people are in it."
//             (the count is the worker's live reading, never a guess); `remove` deletes it only if it is OURS (MyRSI made it) and the
//             count the person was shown has not moved. `keep_op_channels` hides the offer. A channel MyRSI did not make is never
//             deleted. An operation deleted or unpublished before it ran takes its channel with it (`dropOpChannelBeforeRun`), unless
//             Keep op channels is on. Once two makes at once (publish and a Retry) each make a channel: the oldest row stands and a
//             later make takes its own channel and row away again, answering the one that stands (`settleOpChannelRace`). Every
//             Discord call is bounded (lib/discord.ts discordFetch); the token is read through getOrgSecret per act and goes only into
//             the header. No log line carries a Discord id or the operation's name.

import { supabase } from '../db/common.js';
import { countInDiscordChannel, readDiscordChannelPeople, readDiscordSight } from '../db/commsDiscord.js';
import { operationIsCoded, readOperationCoded, readOperationPin } from '../db/ops.js';
import { createGuildVoiceChannel, deleteGuildChannel, listGuildChannels, renameGuildChannel, DISCORD_MISSING_PERMISSIONS } from '../discord.js';
import { getOrgSecret } from '../secrets.js';
import { SecurityDenial } from '../errors.js';
import { textForOutsiders } from '../wiki/textTokens.js';
import { log as baseLog } from '../log.js';
import { COMMS_PLAN_MAX } from '../operation-template-validate.js';
import { OperationStatus, type CommsPlanEntry } from '../../types.js';
import type { OpDiscordChannel, OpDiscordChannelRemoved } from './shapes.js';

export type { OpDiscordChannel };

const log = baseLog.child({ module: 'lib.commsBot.opChannels' });

export const OP_CHANNEL_WORDS = {
    failed: 'The Discord channel couldn\'t be made. Retry it from the Comms tab.',
    missingPermission: 'The bot can\'t make channels in your server. Check Connections.',
    botOff: 'Turn the Discord bot on first.',
    noCategory: 'Pick an op category in Connections first.',
    notPublished: 'Publish the operation first.',
    none: 'This operation has no Discord channel.',
    notOurs: 'MyRSI didn\'t make that channel, so it stays.',
    kept: 'Keep op channels is on in Connections, so the channel stays.',
    countMoved: 'The number of people in the channel changed. Look again before removing it.',
    unseen: 'Discord isn\'t reporting right now, so the channel was not removed.',
    unread: 'MyRSI couldn\'t read Discord just now. Try again.',
    notConcluded: 'An operation\'s channel is removed after it concludes.',
    renameFailed: 'The Discord channel couldn\'t be renamed. Check Connections.',
    renameBotOff: 'The Discord channel keeps its old name until the Discord bot is on.',
    pin: 'A PIN operation\'s net is in MyRSI only, so it has no Discord channel.',
    pinNotRemoved: 'The Discord channel couldn\'t be taken away. Check Connections.',
    pinUnread: 'MyRSI couldn\'t check the Discord channel just now. Save again.',
} as const;

const SNOWFLAKE = /^[0-9]{17,20}$/;
/** The comms-plan entry this file writes, by its id (never a second one). */
export const OP_CHANNEL_PLAN_ID = 'discord-op-channel';
const OP_NET_SELECT = 'id, name, discord_channel_id, discord_channel_ours' as const;
const NAME_MAX = 60;

/** The channel's name as the guild will see it. A restricted operation never sends its name. */
export function opChannelName(op: { id: string; name: string | null }, restricted: boolean): string {
    const short = `op-${op.id.replace(/[^0-9a-f]/gi, '').slice(0, 6).toLowerCase()}`;
    if (restricted) return short;
    const plain = (textForOutsiders(op.name ?? '') ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
    return plain === '' ? short : plain;
}

/**
 * The org's op category (discordConfig.opChannelCategoryId), or null. A failed read throws: "no category" is a claim. The one field
 * is read (`->`, its JSON type kept), never the rest of the blob.
 */
export async function readOpCategory(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('settings').select('category:value->opChannelCategoryId').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (error) throw new Error(`readOpCategory: ${error.code ?? 'read failed'}`);
    const id = (data as { category?: unknown } | null)?.category;
    return typeof id === 'string' && SNOWFLAKE.test(id) ? id : null;
}

interface OpNetRow { id: string; name: string | null; discord_channel_id: string | null; discord_channel_ours: boolean }

/** The name the row holds, as compared with a channel name (the row keeps NAME_MAX). */
const rowName = (name: string): string => name.slice(0, NAME_MAX);

/**
 * Whether the announcement and the event may point at this channel row: never for a PIN operation (or one whose PIN read failed), and
 * for a coded operation (or one whose coded read failed) only while the row's name is the code, which it holds only once Discord took it.
 */
function postsMayPointAt(net: OpNetRow, operationId: string, pin: boolean | null, coded: boolean | null): boolean {
    if (!net.discord_channel_id || pin !== false) return false;
    if (coded === false) return true;
    return net.name === rowName(opChannelName({ id: operationId, name: null }, true));
}

/** Rename the row's channel in Discord and then the row (only after Discord took it). Answers whether Discord took it. */
async function renameNet(organizationId: string, operationId: string, net: OpNetRow, name: string, token: string): Promise<boolean> {
    const answer = await renameGuildChannel(token, net.discord_channel_id ?? '', name);
    if (!answer.ok) {
        log.warn('an op channel was not renamed', { organizationId, operationId, status: answer.status, code: answer.code });
        return false;
    }
    const { error: rowError } = await supabase.from('comms_nets').update({ name: rowName(name) }).eq('organization_id', organizationId).eq('id', net.id);
    if (rowError) log.warn('a renamed op channel\'s row kept its old name', { organizationId, operationId, code: rowError.code });
    else net.name = rowName(name);
    return true;
}

/**
 * The operation's Discord channel row in the host org, or null. A failed read throws. The OLDEST (created_at, then id): the row
 * settleOpChannelRace keeps when two makes raced, so every reader (the embed, the event, a rename, Remove) names the one that stands.
 */
async function readOpNet(organizationId: string, operationId: string): Promise<OpNetRow | null> {
    const { data, error } = await supabase.from('comms_nets').select(OP_NET_SELECT)
        .eq('organization_id', organizationId).eq('scope', 'operation').eq('operation_id', operationId).eq('carrier', 'discord_voice')
        .not('discord_channel_id', 'is', null)
        .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1);
    if (error) throw new Error(`readOpNet: ${error.code ?? 'read failed'}`);
    return ((data ?? [])[0] as OpNetRow | undefined) ?? null;
}

/** The comms-plan entry, added once (a full plan keeps its 20 and the channel still stands on the row). Best-effort. */
async function addPlanEntry(organizationId: string, operationId: string, channelId: string, label: string): Promise<void> {
    try {
        const { data, error } = await supabase.from('operations').select('comms_plan').eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
        if (error || !data) return;
        const plan = Array.isArray(data.comms_plan) ? (data.comms_plan as CommsPlanEntry[]) : [];
        if (plan.some((e) => e?.id === OP_CHANNEL_PLAN_ID) || plan.length >= COMMS_PLAN_MAX) return;
        const entry: CommsPlanEntry = { id: OP_CHANNEL_PLAN_ID, provider: 'discord_voice', label, discordChannelId: channelId };
        const { error: writeError } = await supabase.from('operations').update({ comms_plan: [...plan, entry] }).eq('id', operationId).eq('organization_id', organizationId);
        if (writeError) log.warn('the op channel\'s plan entry was not written', { organizationId, operationId, code: writeError.code });
    } catch (e) {
        log.warn('the op channel\'s plan entry was not written', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

async function dropPlanEntry(organizationId: string, operationId: string): Promise<void> {
    try {
        const { data, error } = await supabase.from('operations').select('comms_plan').eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
        if (error || !data || !Array.isArray(data.comms_plan)) return;
        const plan = data.comms_plan as CommsPlanEntry[];
        if (!plan.some((e) => e?.id === OP_CHANNEL_PLAN_ID)) return;
        const { error: writeError } = await supabase.from('operations').update({ comms_plan: plan.filter((e) => e?.id !== OP_CHANNEL_PLAN_ID) }).eq('id', operationId).eq('organization_id', organizationId);
        if (writeError) log.warn('the op channel\'s plan entry was not taken away', { organizationId, operationId, code: writeError.code });
    } catch (e) {
        log.warn('the op channel\'s plan entry was not taken away', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** What making a channel came to. `skipped`: the bot is off, no category is named, or the operation is PIN (publish says nothing then). */
export type OpChannelMade =
    | { ok: true; channelId: string; made: boolean }
    | { ok: false; skipped: 'off' | 'no_category' | 'pin' }
    | { ok: false; words: string };

/**
 * Make the operation's channel, once. `organizationId` is the HOST org (the guard's `hostOrgId`). Never throws: a refusal or a failure
 * is words. Idempotent: an operation that has its channel answers it (`made: false`), named again first when its name is stale, and a
 * coded operation's channel only once it is named the code. A PIN operation gets none (`skipped: 'pin'`).
 */
export async function makeOpChannel(organizationId: string, operationId: string, actorId: number | null): Promise<OpChannelMade> {
    try {
        if (!organizationId) throw new Error('makeOpChannel: organizationId is required');
        const sight = await readDiscordSight(organizationId);
        if (!sight.on || sight.guildId === null) return { ok: false, skipped: 'off' };
        const category = await readOpCategory(organizationId);
        if (category === null) return { ok: false, skipped: 'no_category' };

        const { data: op, error } = await supabase.from('operations').select('id, name, is_special').eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw new Error(`makeOpChannel: ${error.code ?? 'read failed'}`);
        if (!op) {
            throw new SecurityDenial('Operation not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, operationId, fn: 'makeOpChannel' } });
        }
        // Roster only: a voice channel is open to the guild, Clients and members off the roster included.
        if (op.is_special === true) return { ok: false, skipped: 'pin' };
        const coded = await operationIsCoded(operationId, organizationId);
        const name = opChannelName({ id: String(op.id), name: typeof op.name === 'string' ? op.name : null }, coded);

        const existing = await readOpNet(organizationId, operationId);
        if (existing?.discord_channel_id) {
            if (existing.discord_channel_ours === true && existing.name !== rowName(name)) {
                const renameToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
                if (renameToken) await renameNet(organizationId, operationId, existing, name, renameToken);
            }
            if (!postsMayPointAt(existing, operationId, false, coded)) return { ok: false, words: OP_CHANNEL_WORDS.renameFailed };
            return { ok: true, channelId: existing.discord_channel_id, made: false };
        }

        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return { ok: false, words: OP_CHANNEL_WORDS.botOff };
        // The category was picked from this guild; checked again, since the guild can change under it.
        const guild = await listGuildChannels(organizationId);
        if (guild.error !== null) return { ok: false, words: OP_CHANNEL_WORDS.failed };
        if (!(guild.categories ?? []).some((c) => c.id === category)) return { ok: false, words: OP_CHANNEL_WORDS.noCategory };

        const made = await createGuildVoiceChannel(token, sight.guildId, name, category);
        if (!made.ok) {
            log.warn('an op channel was not made', { organizationId, operationId, status: made.status, code: made.code });
            return { ok: false, words: made.code === DISCORD_MISSING_PERMISSIONS ? OP_CHANNEL_WORDS.missingPermission : OP_CHANNEL_WORDS.failed };
        }
        const channelId = made.value.id;
        const { error: insertError } = await supabase.from('comms_nets').insert({
            organization_id: organizationId,
            scope: 'operation',
            carrier: 'discord_voice',
            operation_id: operationId,
            name: name.slice(0, NAME_MAX),
            discord_channel_id: channelId,
            discord_channel_ours: true,
            created_by: actorId,
        });
        if (insertError) {
            // A channel with no row would be one MyRSI made and could never take away: it goes again.
            log.warn('an op channel\'s row was not written: the channel is taken away', { organizationId, operationId, code: insertError.code });
            await deleteGuildChannel(token, channelId);
            return { ok: false, words: OP_CHANNEL_WORDS.failed };
        }
        const standing = await settleOpChannelRace(organizationId, operationId, channelId, token);
        if (standing !== channelId) return { ok: true, channelId: standing, made: false };
        await addPlanEntry(organizationId, operationId, channelId, name);
        return { ok: true, channelId, made: true };
    } catch (e) {
        if (e instanceof SecurityDenial) throw e;
        log.warn('an op channel could not be made', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return { ok: false, words: OP_CHANNEL_WORDS.failed };
    }
}

/**
 * An edit that can change the channel's name (the name, the clearance, the markers, PIN): the channel MyRSI made for the operation is
 * named again by publish's rule. A coded read that failed codes it only for an edit that could have coded it (`access`); a rename alone
 * then leaves it as it stands, so an open operation's channel is never renamed op-xxxxxx by a blip. A channel that already holds the
 * name is not sent again (Discord allows two renames a channel in ten minutes). Never a channel MyRSI did not make; while the bot is off
 * nothing is sent and the words say the name waits (the posts stop pointing at a coded operation's channel meanwhile, opChannelIdForEmbed).
 * Never throws: answers words when a read or Discord failed, null otherwise.
 */
export async function renameOpChannel(organizationId: string, operationId: string, access: boolean): Promise<string | null> {
    try {
        if (!organizationId) throw new Error('renameOpChannel: organizationId is required');
        const net = await readOpNet(organizationId, operationId);
        if (!net?.discord_channel_id || net.discord_channel_ours !== true) return null;
        const { data: op, error } = await supabase.from('operations').select('id, name').eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw new Error(`renameOpChannel: ${error.code ?? 'read failed'}`);
        if (!op) return null;
        const coded = await readOperationCoded(operationId, organizationId);
        if (coded === null && !access) return null;
        const name = opChannelName({ id: String(op.id), name: typeof op.name === 'string' ? op.name : null }, coded ?? true);
        if (net.name === rowName(name)) return null;
        if (!(await readDiscordSight(organizationId)).on) return OP_CHANNEL_WORDS.renameBotOff;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return OP_CHANNEL_WORDS.renameFailed;
        return (await renameNet(organizationId, operationId, net, name, token)) ? null : OP_CHANNEL_WORDS.renameFailed;
    } catch (e) {
        log.warn('an op channel could not be renamed', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return OP_CHANNEL_WORDS.renameFailed;
    }
}

/**
 * Two makes at once (publish and a Retry, two Retries) each passed the "has it a channel" read and made one. Every make reads the op's
 * own rows after its insert: the oldest (created_at, then id) stands, and a make whose row is not it deletes its channel and its row and
 * answers the one that stands. A read that failed keeps this make's channel (never a guess that deletes). Answers the channel that stands.
 */
async function settleOpChannelRace(organizationId: string, operationId: string, channelId: string, token: string): Promise<string> {
    const { data, error } = await supabase.from('comms_nets').select('id, discord_channel_id')
        .eq('organization_id', organizationId).eq('scope', 'operation').eq('operation_id', operationId).eq('carrier', 'discord_voice')
        .eq('discord_channel_ours', true).not('discord_channel_id', 'is', null)
        .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(10);
    if (error) {
        log.warn('the op channel rows could not be read after a make', { organizationId, operationId, code: error.code });
        return channelId;
    }
    const first = ((data ?? [])[0] as { discord_channel_id: string | null } | undefined)?.discord_channel_id ?? null;
    if (first === null || first === channelId) return channelId;
    log.info('two makes of one op channel: the later one is taken away', { organizationId, operationId });
    const gone = await deleteGuildChannel(token, channelId);
    if (!gone.ok) {
        // Its row stays, so the channel is still one MyRSI made and can take away (the debrief's Remove, or this op's delete).
        log.warn('a second op channel was not taken away', { organizationId, operationId, status: gone.status, code: gone.code });
        return first;
    }
    const { error: dropError } = await supabase.from('comms_nets').delete()
        .eq('organization_id', organizationId).eq('operation_id', operationId).eq('discord_channel_id', channelId).eq('discord_channel_ours', true);
    if (dropError) log.warn('a second op channel\'s row stayed', { organizationId, operationId, code: dropError.code });
    return first;
}

/**
 * An operation deleted or unpublished before it ran: its channels MyRSI made go, with their rows and the plan entry, so no guild keeps a
 * channel for an operation that is no longer announced (the row would cascade with a deleted op and leave a channel nobody could take
 * away). Only while the bot is on, never with Keep op channels on, never a channel MyRSI did not make. Never throws: the delete or the
 * unpublish stands whatever Discord says. Answers whether Discord took a channel away (an unpublish then points what it posted and made
 * at what stands).
 */
export async function dropOpChannelBeforeRun(organizationId: string, operationId: string): Promise<boolean> {
    let taken = false;
    try {
        if (!organizationId) throw new Error('dropOpChannelBeforeRun: organizationId is required');
        const { data, error } = await supabase.from('comms_nets').select('id, discord_channel_id')
            .eq('organization_id', organizationId).eq('scope', 'operation').eq('operation_id', operationId).eq('carrier', 'discord_voice')
            .eq('discord_channel_ours', true).not('discord_channel_id', 'is', null)
            .order('created_at', { ascending: true }).limit(10);
        if (error) throw new Error(`dropOpChannelBeforeRun: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<{ id: string; discord_channel_id: string }>;
        if (rows.length === 0) return false;
        const sight = await readDiscordSight(organizationId);
        if (!sight.on || sight.keepOpChannels) return false;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return false;
        for (const row of rows) {
            const gone = await deleteGuildChannel(token, row.discord_channel_id);
            if (!gone.ok) {
                log.warn('an op channel was not taken away with its operation', { organizationId, operationId, status: gone.status, code: gone.code });
                continue;
            }
            taken = true;
            const { error: dropError } = await supabase.from('comms_nets').delete().eq('id', row.id).eq('organization_id', organizationId).eq('discord_channel_ours', true);
            if (dropError) log.warn('a taken-away op channel\'s row stayed', { organizationId, operationId, code: dropError.code });
        }
        await dropPlanEntry(organizationId, operationId);
    } catch (e) {
        log.warn('an op channel could not be taken away with its operation', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
    }
    return taken;
}

/**
 * An edit made the operation PIN: its net is its roster's now, and the channel MyRSI made is open to the guild, so it goes, with its rows
 * and the plan entry, whatever Keep op channels says and whether the bot is switched on or off (the bot's token is enough; Discord
 * disconnects whoever is in it). Never a channel MyRSI did not make. Never throws: answers words when a channel could not be taken away
 * (its row stays, so a later save tries again), null otherwise.
 */
export async function dropOpChannelForPin(organizationId: string, operationId: string): Promise<string | null> {
    try {
        if (!organizationId) throw new Error('dropOpChannelForPin: organizationId is required');
        const { data, error } = await supabase.from('comms_nets').select('id, discord_channel_id, discord_channel_ours')
            .eq('organization_id', organizationId).eq('scope', 'operation').eq('operation_id', operationId).eq('carrier', 'discord_voice')
            .eq('discord_channel_ours', true).not('discord_channel_id', 'is', null)
            .order('created_at', { ascending: true }).limit(10);
        if (error) throw new Error(`dropOpChannelForPin: ${error.code ?? 'read failed'}`);
        const rows = ((data ?? []) as Array<{ id: string; discord_channel_id: string; discord_channel_ours: boolean }>).filter((r) => r.discord_channel_ours === true);
        if (rows.length === 0) return null;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return OP_CHANNEL_WORDS.pinNotRemoved;
        let kept = false;
        for (const row of rows) {
            const gone = await deleteGuildChannel(token, row.discord_channel_id);
            if (!gone.ok) {
                kept = true;
                log.warn('a PIN operation\'s channel was not taken away', { organizationId, operationId, status: gone.status, code: gone.code });
                continue;
            }
            const { error: dropError } = await supabase.from('comms_nets').delete().eq('id', row.id).eq('organization_id', organizationId).eq('discord_channel_ours', true);
            if (dropError) log.warn('a PIN operation\'s taken-away channel row stayed', { organizationId, operationId, code: dropError.code });
        }
        if (!kept) await dropPlanEntry(organizationId, operationId);
        return kept ? OP_CHANNEL_WORDS.pinNotRemoved : null;
    } catch (e) {
        log.warn('a PIN operation\'s channel could not be taken away', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return OP_CHANNEL_WORDS.pinNotRemoved;
    }
}

/**
 * An edit that could make the operation PIN, whose PIN read failed: nothing is deleted on a guess, and nothing is renamed (a PIN
 * operation's channel renamed op-xxxxxx would look settled while the guild can still join it). Answers words while MyRSI made a channel
 * for it, or when that read failed too, so the officer saves again; null when there is none. Never throws.
 */
export async function opChannelUnchecked(organizationId: string, operationId: string): Promise<string | null> {
    try {
        if (!organizationId) throw new Error('opChannelUnchecked: organizationId is required');
        const { data, error } = await supabase.from('comms_nets').select('id')
            .eq('organization_id', organizationId).eq('scope', 'operation').eq('operation_id', operationId).eq('carrier', 'discord_voice')
            .eq('discord_channel_ours', true).not('discord_channel_id', 'is', null)
            .limit(1);
        if (error) throw new Error(`opChannelUnchecked: ${error.code ?? 'read failed'}`);
        return (data ?? []).length > 0 ? OP_CHANNEL_WORDS.pinUnread : null;
    } catch (e) {
        log.warn('an op channel could not be checked after a failed PIN read', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return OP_CHANNEL_WORDS.pinUnread;
    }
}

/**
 * Whether the Comms tab may offer Make (Retry after a failed publish, a repeating op's instance): a published, unconcluded operation of
 * an org whose bot is on with an op category named, never a PIN one (`pin`, the projection's isSpecial). A failed read offers nothing
 * (never a button that can only refuse). Never throws.
 */
export async function opChannelMakeable(organizationId: string, status: string | null, pin: boolean): Promise<boolean> {
    try {
        if (!organizationId || pin) return false;
        if (status !== OperationStatus.Scheduled && status !== OperationStatus.Active) return false;
        const sight = await readDiscordSight(organizationId);
        if (!sight.on || sight.guildId === null) return false;
        return (await readOpCategory(organizationId)) !== null;
    } catch {
        return false;
    }
}

/**
 * The op's channel for its announcement's Voice line and its scheduled event (every render: publish, an edit, a repost, the T-minus
 * post), or null: never for a PIN operation, and for a coded one only while the channel is named the code (postsMayPointAt). A failed
 * read draws no line, as the embed does for a unit or a place it could not read. Never throws.
 */
export async function opChannelIdForEmbed(organizationId: string, operationId: string): Promise<string | null> {
    try {
        if (!organizationId) throw new Error('opChannelIdForEmbed: organizationId is required');
        const net = await readOpNet(organizationId, operationId);
        if (!net?.discord_channel_id) return null;
        const pin = await readOperationPin(operationId, organizationId);
        const coded = pin === false ? await readOperationCoded(operationId, organizationId) : null;
        return postsMayPointAt(net, operationId, pin, coded) ? net.discord_channel_id : null;
    } catch (e) {
        log.warn('the op channel could not be read for the announcement', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return null;
    }
}

/**
 * The op's channel as the op page reads it (under the op gate, which the caller has run), or null when it has none (shapes.ts).
 * `known`: this org's channel row for the operation as the caller's own cheap read found it (readOpChannelRow, the same org), so it
 * is not read again; absent, it is read here.
 */
export async function readOpChannel(organizationId: string, operationId: string, status: string | null, known?: OpChannelRow): Promise<OpDiscordChannel | null> {
    if (!organizationId) throw new Error('readOpChannel: organizationId is required');
    const net = known ?? await readOpNet(organizationId, operationId);
    if (!net || net.discord_channel_id === null) return null;
    const sight = await readDiscordSight(organizationId);
    // Who is in it, for the Run tab beside the ORBAT: members by id, anyone not linked as a count, and how many in all. Only from
    // a seen worker.
    const seen = sight.seen ? await readDiscordChannelPeople(organizationId, net.discord_channel_id) : null;
    const inChannel = seen ? seen.count : null;
    const people = seen ? { userIds: seen.userIds, notLinked: seen.notLinked } : null;
    const joinHref = sight.guildId !== null ? `https://discord.com/channels/${sight.guildId}/${net.discord_channel_id}` : null;
    return {
        channelId: net.discord_channel_id,
        joinHref,
        ours: net.discord_channel_ours === true,
        inChannel,
        people,
        offerRemove: status === OperationStatus.Concluded && net.discord_channel_ours === true && !sight.keepOpChannels && sight.on,
        watched: sight.on,
    };
}

/** This org's Discord channel row for an operation, opaque to the caller: handed back to readOpChannel so it is not read twice. */
export type OpChannelRow = OpNetRow;

/**
 * This operation's Discord channel row in this org, or null when it has none, by one narrow read (no Discord read, no operation
 * read). The op page asks this before its gate, so an org with no channel (no bot) pays nothing per viewer, and hands the row on to
 * readOpChannel once the gate has passed. A failed read throws.
 */
export async function readOpChannelRow(organizationId: string, operationId: string): Promise<OpChannelRow | null> {
    if (!organizationId) throw new Error('readOpChannelRow: organizationId is required');
    return readOpNet(organizationId, operationId);
}

export type OpChannelRemoved = OpDiscordChannelRemoved;

/**
 * The debrief's Remove: only a concluded operation's channel, only one MyRSI made, only while the count the person was shown still
 * stands (a moved count answers the new one, so the offer can be drawn again). Never throws.
 */
export async function removeOpChannel(organizationId: string, operationId: string, status: string | null, expectedCount: unknown): Promise<OpChannelRemoved> {
    try {
        if (!organizationId) throw new Error('removeOpChannel: organizationId is required');
        if (status !== OperationStatus.Concluded) return { ok: false, words: OP_CHANNEL_WORDS.notConcluded };
        const net = await readOpNet(organizationId, operationId);
        if (!net || net.discord_channel_id === null) return { ok: false, words: OP_CHANNEL_WORDS.none };
        if (net.discord_channel_ours !== true) return { ok: false, words: OP_CHANNEL_WORDS.notOurs };
        const sight = await readDiscordSight(organizationId);
        if (!sight.on) return { ok: false, words: OP_CHANNEL_WORDS.botOff };
        if (sight.keepOpChannels) return { ok: false, words: OP_CHANNEL_WORDS.kept };
        if (!sight.seen) return { ok: false, words: OP_CHANNEL_WORDS.unseen };
        const count = await countInDiscordChannel(organizationId, net.discord_channel_id);
        if (typeof expectedCount !== 'number' || !Number.isSafeInteger(expectedCount) || expectedCount !== count) {
            return { ok: false, words: OP_CHANNEL_WORDS.countMoved, inChannel: count };
        }
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return { ok: false, words: OP_CHANNEL_WORDS.botOff };
        const gone = await deleteGuildChannel(token, net.discord_channel_id);
        if (!gone.ok) {
            log.warn('an op channel was not removed', { organizationId, operationId, status: gone.status, code: gone.code });
            return { ok: false, words: gone.code === DISCORD_MISSING_PERMISSIONS ? OP_CHANNEL_WORDS.missingPermission : OP_CHANNEL_WORDS.unread };
        }
        // The row goes with the channel; the voice rows on it cascade (049's FK).
        const { error } = await supabase.from('comms_nets').delete().eq('id', net.id).eq('organization_id', organizationId).eq('discord_channel_ours', true);
        if (error) log.warn('a removed op channel\'s row stayed', { organizationId, operationId, code: error.code });
        await dropPlanEntry(organizationId, operationId);
        return { ok: true };
    } catch (e) {
        log.warn('an op channel could not be removed', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return { ok: false, words: OP_CHANNEL_WORDS.unread };
    }
}
