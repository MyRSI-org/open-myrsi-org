// =============================================================================
// The ✅ on an emergency message: a reaction is an acknowledgement, through the one dispatcher
// =============================================================================
// Only ✅ (Discord's own emoji, no custom one), only on a message our bot wrote, only by a person (never a bot, never ours): everything else
// is dropped BEFORE any read. unlinked, departed, banned, a Client by role id and a failed read all do nothing), and `broadcast:eam_ack` runs
// through dispatchAsMember at the head's current revision. A refusal does nothing: a reaction has no reply. Removing a reaction never
// un-acknowledges (the socket forwards no remove event at all). A ✅ a RESUME replays (left while the socket was down, `replayed`) is the
// catch-up's case: when it was left is not known, so it acknowledges the first revision only, never an update. After a FRESH identify (never
// a resume, which replays what was missed), each head under 2 h old and not stood down has up to three pages of `GET reactions/✅` walked
// through the same path, so a ✅ left while the socket was down still counts. When it was left is not known, so the catch-up acknowledges the
// first revision only: a ✅ left before an update never acknowledges the update. Acknowledging twice is a no-op, so the catch-up is
// idempotent. Nothing here logs a Discord id.

import type { GatewayDispatch, GatewayHooks, GatewaySession } from './socket.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'lib.discordGateway.reactions' });

export const ACK_EMOJI = '✅';
/** Heads older than this are not caught up: the button stays for them. */
export const CATCH_UP_MAX_AGE_MS = 2 * 60 * 60_000;
export const CATCH_UP_PAGES = 3;
export const CATCH_UP_PAGE_SIZE = 100;
/** The revision a caught-up ✅ acknowledges: when it was left is not known. */
export const CATCH_UP_REV = 1;

const SNOWFLAKE = /^[0-9]{17,20}$/;
const isSnowflake = (v: unknown): v is string => typeof v === 'string' && SNOWFLAKE.test(v);
const errName = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** An emergency message's head, as a reaction finds it. */
export interface ReactionHead {
    eamId: string;
    currentRev: number;
}

export interface CatchUpHead {
    eamId: string;
    channelId: string;
    messageId: string;
}

export type ReactionPage = { ok: true; users: Array<{ id: string; bot: boolean }> } | { ok: false };

export interface ReactionDeps {
    /** The head whose post is this message, in this org; null for anything else. A failed read throws. */
    findHead(organizationId: string, messageId: string): Promise<ReactionHead | null>;
    /**
     * Lane A's identify path, then broadcast:eam_ack through dispatchAsMember. A refusal is nothing. Never throws. `catchUp`: found by the
     * walk after a fresh identify, so someone with no member row writes no refusal record (they asked nothing).
     */
    acknowledge(organizationId: string, discordUserId: string, eamId: string, rev: number, opts?: { catchUp?: boolean }): Promise<void>;
    /** Heads under 2 h old, not stood down, with a post. A failed read throws. */
    catchUpHeads(organizationId: string, nowMs: number): Promise<CatchUpHead[]>;
    /** One page of who reacted ✅, after `after` (a user id) or from the start. */
    reactionPage(organizationId: string, channelId: string, messageId: string, after: string | null): Promise<ReactionPage>;
    now(): number;
}

export interface ReactionHandler {
    hooks(organizationId: string): Required<Pick<GatewayHooks, 'onSession' | 'onDispatch' | 'onDown'>>;
    /** For tests: the catch-up a fresh session started, settled. */
    settled(organizationId: string): Promise<void>;
}

/** The first gate, on Discord's payload alone: ✅ by a person on our bot's message. Null drops it before any read. */
export function reactionOf(data: Readonly<Record<string, unknown>>, botUserId: string | null): { userId: string; messageId: string } | null {
    if (!isSnowflake(botUserId)) return null;
    const emoji = data.emoji as { id?: unknown; name?: unknown } | null | undefined;
    if (!emoji || emoji.name !== ACK_EMOJI || (emoji.id !== null && emoji.id !== undefined)) return null;
    if (data.message_author_id !== botUserId) return null;
    const userId = data.user_id;
    const messageId = data.message_id;
    if (!isSnowflake(userId) || !isSnowflake(messageId) || userId === botUserId) return null;
    const user = (data.member as { user?: { bot?: unknown } } | null | undefined)?.user;
    if (user?.bot === true) return null;
    return { userId, messageId };
}

export function createReactionHandler(deps: ReactionDeps): ReactionHandler {
    const bots = new Map<string, string>();
    const catchUps = new Map<string, Promise<void>>();
    const generations = new Map<string, number>();

    async function onReaction(organizationId: string, data: Readonly<Record<string, unknown>>, replayed: boolean): Promise<void> {
        const reaction = reactionOf(data, bots.get(organizationId) ?? null);
        if (reaction === null) return;
        const head = await deps.findHead(organizationId, reaction.messageId);
        if (head === null) return;
        await deps.acknowledge(organizationId, reaction.userId, head.eamId, replayed ? CATCH_UP_REV : head.currentRev);
    }

    async function catchUp(organizationId: string, botUserId: string, generation: number): Promise<void> {
        const heads = await deps.catchUpHeads(organizationId, deps.now());
        for (const head of heads) {
            let after: string | null = null;
            for (let page = 0; page < CATCH_UP_PAGES; page++) {
                if (generations.get(organizationId) !== generation) return;
                const read = await deps.reactionPage(organizationId, head.channelId, head.messageId, after);
                if (!read.ok) break;
                for (const user of read.users) {
                    if (generations.get(organizationId) !== generation) return;
                    if (!isSnowflake(user.id) || user.bot || user.id === botUserId) continue;
                    await deps.acknowledge(organizationId, user.id, head.eamId, CATCH_UP_REV, { catchUp: true });
                }
                if (read.users.length < CATCH_UP_PAGE_SIZE) break;
                after = read.users[read.users.length - 1].id;
            }
        }
    }

    return {
        hooks(organizationId: string) {
            return {
                onSession(session: GatewaySession, botUserId: string | null) {
                    if (isSnowflake(botUserId)) bots.set(organizationId, botUserId);
                    if (session !== 'fresh' || !isSnowflake(botUserId)) return;
                    const generation = (generations.get(organizationId) ?? 0) + 1;
                    generations.set(organizationId, generation);
                    const run = catchUp(organizationId, botUserId, generation).catch((e) => {
                        log.warn('the reaction catch-up failed', { organizationId, err: errName(e) });
                    });
                    catchUps.set(organizationId, run);
                },
                async onDispatch(event: GatewayDispatch) {
                    if (event.name !== 'MESSAGE_REACTION_ADD') return;
                    try {
                        await onReaction(organizationId, event.data, event.replayed === true);
                    } catch (e) {
                        log.warn('a reaction could not be counted', { organizationId, err: errName(e) });
                    }
                },
                onDown() {
                    bots.delete(organizationId);
                    generations.set(organizationId, (generations.get(organizationId) ?? 0) + 1);
                },
            };
        },
        settled(organizationId: string) {
            return catchUps.get(organizationId) ?? Promise.resolve();
        },
    };
}
