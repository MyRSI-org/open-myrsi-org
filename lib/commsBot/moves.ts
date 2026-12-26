// =============================================================================
// =============================================================================
// comms:move stays one order through lib/radio.ts moveMembers: the actor's door as for LiveKit (a comms manager, or the lead of every
// target's unit who hears the net themselves), each target judged AS the target against THEIR hearableNets (the same bulk floor the dock
// lists from), the same three outcomes from what the server reads now (the worker's `comms_discord_voice` rows for "on voice"). A `moved`
// member is moved in Discord at once (PATCH the member's voice channel through the bot); one Discord would not move becomes `invited`;
// Discord's 50013 (the bot lacks Move members) withdraws the order and answers in words. The worker not seeing the guild refuses before
// anything is written, never queued (1h). The answers say nothing of who is where beyond the three outcomes LiveKit's give.
//
// A read that failed cuts nobody. An operation's channel is not judged here (its gate is the operation's, and it is used before the
// operation goes live). Nothing here logs a Discord id or the token; every Discord call is bounded (lib/discord.ts discordFetch).

import { supabase } from '../db/common.js';
import { readDiscordSight, readMembersInDiscordVoice } from '../db/commsDiscord.js';
import { hearableNets } from '../db/commsHear.js';
import { resolveActingUser } from '../db/officeGrants.js';
import { getLiveMemberStrict } from '../db/users.js';
import { setMemberVoiceChannel, DISCORD_MISSING_PERMISSIONS } from '../discord.js';
import { netKeyOf, roomForDiscord } from '../commsNets.js';
import { getOrgSecret } from '../secrets.js';
import { securityAudit } from '../audit.js';
import { log as baseLog } from '../log.js';
import type { CommsCutReason } from '../db/commsCutSignal.js';
import type { CommsNetKey } from '../../types.js';

const log = baseLog.child({ module: 'lib.commsBot.moves' });

export const DISCORD_MOVE_WORDS = {
    unseen: 'Discord isn\'t reporting right now, so nothing was moved.',
    noMovePermission: 'The bot can\'t move members in your server. Check Connections.',
} as const;

/** A Discord voice net an order may name: this org's, standing (an operation's channel is joined from the operation). */
export interface DiscordMoveNet {
    netId: string;
    key: CommsNetKey;
    name: string;
    scope: 'standing' | 'operation' | 'other';
}

/** The net carrying `channelId` in this org, or null. A failed read throws. */
export async function resolveDiscordNet(organizationId: string, channelId: string): Promise<DiscordMoveNet | null> {
    if (!organizationId) throw new Error('resolveDiscordNet: organizationId is required');
    const { data, error } = await supabase.from('comms_nets').select('id, scope, name')
        .eq('organization_id', organizationId).eq('carrier', 'discord_voice').eq('discord_channel_id', channelId)
        .order('id', { ascending: true }).limit(1);
    if (error) throw new Error(`resolveDiscordNet: ${error.code ?? 'read failed'}`);
    const row = (data ?? [])[0] as { id: string; scope: string; name: string | null } | undefined;
    if (!row) return null;
    return {
        netId: row.id,
        key: netKeyOf({ kind: 'net', id: row.id }),
        name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name.trim() : 'Discord',
        scope: row.scope === 'standing' ? 'standing' : row.scope === 'operation' ? 'operation' : 'other',
    };
}

/**
 * Whether this member hears the net now: live in this org (not removed, not departed, not banned), their office grants on, the net in
 * their hearableNets (the dock's own list). `false` is a refusal; a read that failed throws (a fault, never a refusal).
 */
export async function hearsDiscordNet(organizationId: string, userId: number, key: CommsNetKey): Promise<boolean> {
    const member = await getLiveMemberStrict(userId, organizationId);
    if (!member) return false;
    const viewer = await resolveActingUser(member, { strict: true });
    const heard = await hearableNets(organizationId, viewer, { for: 'dock' });
    return heard.nets.some((n) => n.key === key);
}

/** Whether the worker is seeing the guild now (on, live or url_lost, a heartbeat inside 90 s), and the guild. A failed read throws. */
export async function discordMoveSight(organizationId: string): Promise<{ seen: boolean; guildId: string | null }> {
    const sight = await readDiscordSight(organizationId);
    return { seen: sight.on && sight.seen && sight.guildId !== null, guildId: sight.guildId };
}

/**
 * The order's `deliver` (lib/db/commsVoice.ts createMoves): each moved member, in Discord, into `channelId`. Answers those Discord did
 * not move (they are invited instead). Throws the words when Discord refuses the bot the permission (50013) before anyone was moved: the
 * order is withdrawn. A 50013 after someone was moved (Move members is judged on each member's own channel too) withdraws nothing: those
 * moved stay moved and are told so by the order, and the refused are invited.
 */
export function discordDeliver(organizationId: string, guildId: string, channelId: string): (movedUserIds: readonly number[]) => Promise<number[]> {
    return async (movedUserIds) => {
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return [...movedUserIds];
        const where = await readMembersInDiscordVoice(organizationId, movedUserIds).catch(() => new Map<number, { discordUserId: string }>());
        const missed: number[] = [];
        let movedAny = false;
        for (const userId of movedUserIds) {
            const at = where.get(userId);
            if (!at) { missed.push(userId); continue; }
            const answer = await setMemberVoiceChannel(token, guildId, at.discordUserId, channelId);
            if (answer.ok) { movedAny = true; continue; }
            if (answer.code === DISCORD_MISSING_PERMISSIONS) {
                log.warn('Discord refused the bot a move: it lacks Move members', { organizationId, movedAny });
                if (!movedAny) throw new Error(DISCORD_MOVE_WORDS.noMovePermission);
            }
            missed.push(userId);
        }
        if (missed.length > 0) log.info('Discord did not move some members: they are invited instead', { organizationId, count: missed.length });
        return missed;
    };
}

/**
 * A member the worker sees in a STANDING Discord net they no longer hear is disconnected there. Never throws. Only while the bot is
 * on and the worker sees the guild; a failed read of who they are or what they hear cuts nobody.
 */
export async function cutOffDiscord(organizationId: string, userId: number, reason: CommsCutReason): Promise<{ cut: string[]; unreached: string[] }> {
    const out = { cut: [] as string[], unreached: [] as string[] };
    try {
        if (!organizationId || !Number.isSafeInteger(userId) || userId <= 0) return out;
        const where = (await readMembersInDiscordVoice(organizationId, [userId])).get(userId);
        if (!where) return out;
        const sight = await discordMoveSight(organizationId);
        if (!sight.seen || sight.guildId === null) return out;
        const { data, error } = await supabase.from('comms_nets').select('id, scope')
            .eq('organization_id', organizationId).eq('id', where.netId).maybeSingle();
        if (error || !data || data.scope !== 'standing') return out;
        if (await hearsDiscordNet(organizationId, userId, netKeyOf({ kind: 'net', id: where.netId }))) return out;
        const room = roomForDiscord(where.channelId);
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        const answer = token ? await setMemberVoiceChannel(token, sight.guildId, where.discordUserId, null) : { ok: false as const, status: null, code: null };
        if (answer.ok) {
            out.cut.push(room);
            securityAudit({ event: 'comms.cut.removed', outcome: 'removed', organizationId, actorUserId: userId, targetUserId: userId, room, reason });
            log.info('comms cut: a member was taken out of a Discord net', { organizationId, userId, reason });
        } else {
            out.unreached.push(room);
            securityAudit({ event: 'comms.cut.unreached', outcome: 'unreached', organizationId, actorUserId: userId, targetUserId: userId, room, reason });
            log.warn('comms cut: Discord did not take the member out', { organizationId, userId, status: answer.status, code: answer.code });
        }
    } catch (e) {
        log.warn('comms cut: the Discord arm could not judge a member', { organizationId: organizationId || null, userId, kind: e instanceof Error ? e.name : typeof e });
    }
    return out;
}
