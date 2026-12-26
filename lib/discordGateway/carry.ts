// =============================================================================
// What the socket carries: one GatewayHooks per org, made of voiceState.ts and reactions.ts over the real store
// =============================================================================
// Built once, by the supervisor's own first use (supervisor.ts gatewaySupervisor), unless a test set its own hooks. Each hook runs
// inside the socket's try/catch, so neither half can take the socket or the other half. The store and the dispatcher are reached
// through dynamic imports, so lib/discordGateway/ keeps no static edge into api/ or Express.

import type { GatewayDispatch, GatewayHooks, GatewaySession, GatewayStopReason } from './socket.js';
import { createVoiceTracker, type VoiceTracker } from './voiceState.js';
import { createReactionHandler, ACK_EMOJI, CATCH_UP_PAGE_SIZE, type ReactionHandler, type ReactionPage } from './reactions.js';

/** The two halves, one hook set: each event goes to both, each half takes only its own. What the org can see is the voice half's. */
export function combineHooks(
    voice: VoiceTracker,
    reactions: ReactionHandler,
): (organizationId: string, onSight?: (seeing: boolean) => void, isUp?: () => boolean, onRows?: () => void) => GatewayHooks {
    return (organizationId, onSight, isUp, onRows) => {
        const v = voice.hooks(organizationId, onSight, isUp, onRows);
        const r = reactions.hooks(organizationId);
        return {
            onSession: async (session: GatewaySession, botUserId: string | null) => {
                await v.onSession(session, botUserId);
                await r.onSession(session, botUserId);
            },
            onDispatch: async (event: GatewayDispatch) => {
                if (event.name === 'MESSAGE_REACTION_ADD') await r.onDispatch(event);
                else await v.onDispatch(event);
            },
            onDown: async (why: GatewayStopReason) => {
                await r.onDown(why);
                await v.onDown(why);
            },
            seeing: () => v.seeing(),
            rowsTouched: () => v.rowsTouched(),
        };
    };
}

/**
 * The bound channels the worker carries: only those the org's members can see in Discord now. A bind judges the channel once
 * (assertChannelBindable); a net bound before that rule, or a channel made private since, would keep putting an officers' room's
 * occupants on the board, so the minute's bindings read is judged again here with the same rule (`readOpenGuildChannels`, cached
 * with the guild's list). When the sight cannot be told this throws, and the tracker keeps the bindings it last judged (none on a
 * session's first read: nothing is written until it can tell).
 */
export async function readCarriedBindings(
    organizationId: string,
    readBound: (organizationId: string) => Promise<ReadonlyMap<string, string>>,
    readOpen: (organizationId: string) => Promise<ReadonlySet<string> | null>,
): Promise<ReadonlyMap<string, string>> {
    const bound = await readBound(organizationId);
    if (bound.size === 0) return bound;
    const open = await readOpen(organizationId);
    if (open === null) throw new Error('readCarriedBindings: channel sight unread');
    return new Map([...bound].filter(([channelId]) => open.has(channelId)));
}

/** The real hooks: the store, the secret read, Discord's reactions and the one dispatcher. */
export async function realGatewayHooks(): Promise<(organizationId: string, onSight?: (seeing: boolean) => void, isUp?: () => boolean, onRows?: () => void) => GatewayHooks> {
    const [store, eam, secrets, discord] = await Promise.all([
        import('../db/commsDiscord.js'),
        import('../db/eam.js'),
        import('../secrets.js'),
        import('../discord.js'),
    ]);
    const voice = createVoiceTracker({
        readBindings: (org) => readCarriedBindings(org, store.readVoiceBindings, discord.readOpenGuildChannels),
        resolveMembers: (org, ids) => store.resolveVoiceMembers(org, ids),
        writeRows: (org, rows, logFrom, joined) => store.writeVoiceRows(org, rows, logFrom, joined),
        clearRows: (org) => store.clearVoiceRows(org),
    });
    const reactions = createReactionHandler({
        findHead: (org, messageId) => eam.findEamHeadByDiscordMessage(org, messageId),
        acknowledge: async (org, discordUserId, eamId, rev, opts) => {
            const [{ resolveBotCaller }, { dispatchBotAction }] = await Promise.all([
                import('../commsBot/identity.js'),
                import('../../api/services.js'),
            ]);
            try {
                const caller = await resolveBotCaller(org, discordUserId, { auditUnlinked: opts?.catchUp !== true });
                if (!caller.ok) return;
                // A refusal (not theirs, gone, the close, the pause) answers nobody: a reaction has no reply.
                await dispatchBotAction({ ctx: caller.ctx, user: caller.member, action: 'broadcast:eam_ack', payload: { eamId, rev }, actorIp: undefined });
            } catch {
                // Never thrown: the dispatcher answers on its recorder, and identity never throws.
            }
        },
        catchUpHeads: (org, nowMs) => eam.listReactionCatchUpHeads(org, nowMs),
        reactionPage: async (org, channelId, messageId, after): Promise<ReactionPage> => {
            const token = await secrets.getOrgSecret(org, 'DISCORD_BOT_TOKEN');
            if (!token) return { ok: false };
            return discord.listReactionUsers(token, channelId, messageId, ACK_EMOJI, after, CATCH_UP_PAGE_SIZE);
        },
        now: () => Date.now(),
    });
    return combineHooks(voice, reactions);
}
