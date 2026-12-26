import type { Request, Response } from 'express';
import { createRateLimiter } from '../lib/authRateLimit.js';
import { getClientIp } from '../lib/clientIp.js';
import { BOT_AUTOCOMPLETES, BOT_COMMANDS, BOT_COMPONENTS, type BotCall, type BotComponent, type DiscordInteraction } from '../lib/commsBot/commands.js';
import { claimInteraction } from '../lib/commsBot/claims.js';
import { resolveBotCaller } from '../lib/commsBot/identity.js';
import { readInteractionLink } from '../lib/commsBot/link.js';
import {
    autocompleteAnswer, deferredReply, deferredUpdate, finishInteraction, pongAnswer, wordsAnswer, type BotChoice, type BotReply,
} from '../lib/commsBot/reply.js';
import { verifyInteractionSignature } from '../lib/commsBot/verify.js';
import { BOT_CLOSED, BOT_REFUSAL, BOT_SOMETHING_WRONG, BOT_TOO_FAST } from '../lib/commsBot/words.js';
import { getPlatformSettings, lastKnownMaintenanceSettings } from '../lib/db.js';
import type { BotInteractionLink } from '../lib/db/mappers.js';
import { log as baseLog } from '../lib/log.js';
import { maintenancePhase, type MaintenanceFacts } from '../lib/maintenanceWindow.js';
import { assertSubsetReadable } from './query.js';
import { dispatchBotAction, perUserActionLimiter } from './services.js';

const log = baseLog.child({ module: 'api.discordInteractions' });

/**
 * POST /api/discord/interactions/:orgId, the bot's front door. In order: the org id is a uuid; the link, from memory; the signature over the raw bytes, before anything is trusted (the door's limiter reads only
 * the body's application_id, to count); PING; the application and the guild; the replay guard; the closed phase; autocomplete inside its 2.5 s; everything else answered deferred and ephemeral at once, then
 * finished through the webhook by work detached from this response.
 *
 * A bad signature is a 401 with a counter and no audit row: Discord probes with bad ones on purpose, and removes the URL if one is not refused. Nothing
 * logged here holds the raw body, the interaction token or a Discord id.
 */

const INTERACTION = { PING: 1, COMMAND: 2, COMPONENT: 3, AUTOCOMPLETE: 4 } as const;
const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SNOWFLAKE = /^[0-9]{17,20}$/;

/** Discord's own deadline is 3 s. The cached settings read is bounded at 3 s itself, so a slow one is answered from what this process last knew. */
const SETTINGS_BOUND_MS = 1_000;
export const AUTOCOMPLETE_BOUND_MS = 2_500;
/**
 * The key an org with no link is checked against, so its refusal costs the same ed25519 check a linked org's bad signature does and the time of a 401
 * does not tell which orgs turned the bot on. RFC 8032's first test key, a real point so the check runs whole; what it answers is ignored.
 */
const NO_LINK_KEY = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
/** Well past the signature's 5 minute window, so nothing within it can run twice. */
const SEEN_TTL_MS = 15 * 60_000;
const SEEN_MAX = 50_000;
/**
 * Each Discord user of an org, before anyone knows who they are: an unlinked caller's command still cost the member reads and an audit
 * line, and Discord's own pace was the only bound. Commands and buttons; a linked member also meets the dispatcher's own throttle. Kept
 * in memory with no Discord id logged.
 */
export const BOT_CALLER_LIMIT = 60;
export const botCallerLimiter = createRateLimiter({ windowMs: 60_000, max: BOT_CALLER_LIMIT, maxBuckets: 20_000 });
/**
 * Autocompletes have a bound of their own, the 120 a minute a member's autocomplete bucket holds (botAutocompleteLimiter), here before
 * anyone is known: Discord sends one per keystroke (a /move is about nine), so they never spend the commands' 60. Past it a caller's
 * choices are empty until the minute turns.
 */
export const BOT_CHOICES_LIMIT = 120;
export const botChoicesLimiter = createRateLimiter({ windowMs: 60_000, max: BOT_CHOICES_LIMIT, maxBuckets: 20_000 });

let badSignatures = 0;
const seenInteractions = new Map<string, number>();

/** The route's counter: signatures refused since this process started. A probe from Discord lands here, so it is a count and never a row. */
export const interactionRouteCounters = () => ({ badSignatures });

/** Test-only. */
export function _resetInteractionRoute(): void {
    badSignatures = 0;
    seenInteractions.clear();
    botCallerLimiter._reset();
    botChoicesLimiter._reset();
}

/**
 * True the first time an id is seen inside the window. Keyed only on ids behind a good signature, so an outsider cannot fill it. The
 * process's own memory, the first and cheap check: the stored claim holds across a restart.
 */
function firstSighting(id: string, nowMs: number): boolean {
    for (const [seen, expires] of seenInteractions) {
        if (expires > nowMs && seenInteractions.size < SEEN_MAX) break;
        seenInteractions.delete(seen);
    }
    if (seenInteractions.has(id)) return false;
    seenInteractions.set(id, nowMs + SEEN_TTL_MS);
    return true;
}

async function settingsWithinBound(): Promise<MaintenanceFacts> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<MaintenanceFacts>((resolve) => {
        timer = setTimeout(() => resolve(lastKnownMaintenanceSettings()), SETTINGS_BOUND_MS);
    });
    try {
        return await Promise.race([getPlatformSettings(), late]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The work after a deferred answer: nothing awaits it and nothing can catch it later, so it is held here, so that neither a throw nor a rejection can
 * ever reach the process. The log line is fixed words: a thrown error can carry the webhook's URL and its token.
 */
export function runDetached(work: () => Promise<void>): void {
    void Promise.resolve().then(work).catch((e: unknown) => {
        const upstreamStatus = (e as { upstreamStatus?: unknown } | null)?.upstreamStatus;
        log.warn('a bot interaction could not finish', { upstreamStatus: typeof upstreamStatus === 'number' ? upstreamStatus : null });
    });
}

function callOf(interaction: DiscordInteraction, organizationId: string, link: BotInteractionLink, caller: Extract<Awaited<ReturnType<typeof resolveBotCaller>>, { ok: true }>, actorIp: string | undefined): BotCall {
    return {
        interaction,
        organizationId,
        link,
        ctx: caller.ctx,
        member: caller.member,
        viewer: caller.viewer,
        dispatch: (action, payload) => dispatchBotAction({ ctx: caller.ctx, user: caller.member, action, payload, actorIp }),
        assertReadable: (subset) => assertSubsetReadable(caller.ctx, caller.viewer, subset),
        spendThrottle: () => perUserActionLimiter.check(`u:${caller.member.id}`).ok,
    };
}

const discordIdOf = (interaction: DiscordInteraction): string => {
    const id = interaction.member?.user?.id;
    return typeof id === 'string' ? id : '';
};

/** What a button's `custom_id` names. Its own property only: the id is a member's input. */
function componentOf(interaction: DiscordInteraction): BotComponent | null {
    const customId = interaction.data?.custom_id;
    if (typeof customId !== 'string') return null;
    const name = customId.split(':', 1)[0];
    return Object.hasOwn(BOT_COMPONENTS, name) ? BOT_COMPONENTS[name] : null;
}

/** The command or button's reply, once the caller is known. One refusal for all, and an opaque failure in fixed words. */
async function replyFor(interaction: DiscordInteraction, organizationId: string, link: BotInteractionLink, actorIp: string | undefined): Promise<BotReply> {
    const caller = await resolveBotCaller(organizationId, discordIdOf(interaction));
    if (!caller.ok) return { content: BOT_REFUSAL };
    const name = interaction.data?.name;
    const run = interaction.type === INTERACTION.COMPONENT
        ? componentOf(interaction)?.run
        : (typeof name === 'string' && Object.hasOwn(BOT_COMMANDS, name) ? BOT_COMMANDS[name] : undefined);
    if (!run) return { content: BOT_REFUSAL };
    try {
        return await run(callOf(interaction, organizationId, link, caller, actorIp));
    } catch {
        log.warn('a bot command failed', { organizationId, interactionType: interaction.type });
        return { content: BOT_SOMETHING_WRONG };
    }
}

/** Inside 2.5 s or empty, whatever the reason: a member typing never reads an error here. */
async function choicesFor(interaction: DiscordInteraction, organizationId: string, link: BotInteractionLink, actorIp: string | undefined): Promise<readonly BotChoice[]> {
    const name = interaction.data?.name;
    if (typeof name !== 'string' || !Object.hasOwn(BOT_AUTOCOMPLETES, name)) return [];
    const run = BOT_AUTOCOMPLETES[name];
    const work = (async () => {
        const caller = await resolveBotCaller(organizationId, discordIdOf(interaction));
        return caller.ok ? run(callOf(interaction, organizationId, link, caller, actorIp)) : [];
    })().catch(() => []);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<readonly BotChoice[]>((resolve) => {
        timer = setTimeout(() => resolve([]), AUTOCOMPLETE_BOUND_MS);
    });
    try {
        return await Promise.race([work, late]);
    } finally {
        clearTimeout(timer);
    }
}

function parseInteraction(rawBody: Buffer): DiscordInteraction | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
        return null;
    }
    const i = parsed as Partial<DiscordInteraction> | null;
    if (!i || typeof i !== 'object' || typeof i.type !== 'number') return null;
    return i as DiscordInteraction;
}

export default async function handler(req: Request, res: Response) {
    const organizationId = String(req.params.orgId ?? '').toLowerCase();
    const refuseSignature = () => {
        badSignatures++;
        return res.status(401).json({ message: 'invalid request signature' });
    };
    if (!ORG_ID.test(organizationId)) return refuseSignature();

    let link: BotInteractionLink | null;
    try {
        link = await readInteractionLink(organizationId);
    } catch {
        log.warn('the bot link could not be read', { organizationId });
        return res.status(503).json({ message: 'Try again shortly.' });
    }
    // No link answers as a bad signature does, after the same check against a key nobody holds: an outsider cannot tell which orgs turned the bot
    // on, by the answer or by its time. The link itself came from memory (lib/commsBot/link.ts), for a linked org and an unlinked one alike.
    const nowMs = Date.now();
    const signed = verifyInteractionSignature({
        publicKey: link?.publicKey ?? NO_LINK_KEY,
        signature: req.headers['x-signature-ed25519'],
        timestamp: req.headers['x-signature-timestamp'],
        rawBody: req.body,
        nowMs,
    });
    if (!signed || !link) return refuseSignature();

    // Only now is the body trusted. The limiter read nothing of it but its application_id, to pick the door a refusal is counted at.
    const interaction = parseInteraction(req.body as Buffer);
    if (!interaction) return res.status(400).json({ message: 'malformed interaction' });

    if (interaction.type === INTERACTION.PING) return res.status(200).json(pongAnswer());

    const isChoices = interaction.type === INTERACTION.AUTOCOMPLETE;
    const refuseInWords = (words: string) => res.status(200).json(isChoices ? autocompleteAnswer([]) : wordsAnswer(words));

    // A DM has no guild, and another application or server is not the one this org linked.
    if (interaction.application_id !== link.applicationId || interaction.guild_id !== link.guildId) return refuseInWords(BOT_REFUSAL);
    if (typeof interaction.id !== 'string' || !SNOWFLAKE.test(interaction.id) || typeof interaction.token !== 'string' || interaction.token.length === 0) {
        return res.status(400).json({ message: 'malformed interaction' });
    }

    const component = interaction.type === INTERACTION.COMPONENT ? componentOf(interaction) : null;

    // The maintenance close, from the settings read alone, under either scope: this route is tenant surface, as the dispatcher is. A command
    // carries no session, so nobody passes it. The pause is the dispatcher's own gate, so it runs on every action below. Judged before the claim:
    // an interaction refused in the close ran nothing and wrote nothing, so a later replay runs at most once, and a store that cannot be reached in
    // the close never turns the close words into a fault.
    if (maintenancePhase(await settingsWithinBound(), nowMs) === 'closed') return refuseInWords(BOT_CLOSED);

    // Commands and buttons alone are claimed: an autocomplete only reads, so its replay is harmless and it writes no claim row.
    if (!isChoices) {
        // A replay is answered as the first was and starts nothing: it cannot run a command twice, and a retry by Discord itself gets the first run's finish.
        const answerReplay = () => res.status(200).json(component?.defer === 'update' ? deferredUpdate() : deferredReply());
        if (!firstSighting(interaction.id, nowMs)) return answerReplay();
        // The stored claim, so a replay after a restart inside the 5 minutes is one too. A claim that cannot be written refuses (fail
        // closed), and the id leaves the memory so that only the store decides a retry.
        const claim = await claimInteraction(organizationId, interaction.id, nowMs);
        if (claim === 'replay') return answerReplay();
        if (claim === 'failed') {
            seenInteractions.delete(interaction.id);
            return refuseInWords(BOT_SOMETHING_WRONG);
        }
    }

    if (!link.enabled) return refuseInWords(BOT_REFUSAL);

    const limiter = isChoices ? botChoicesLimiter : botCallerLimiter;
    if (!limiter.check(`${organizationId}:${discordIdOf(interaction)}`, nowMs).ok) return refuseInWords(BOT_TOO_FAST);

    const actorIp = getClientIp(req);
    if (isChoices) return res.status(200).json(autocompleteAnswer(await choicesFor(interaction, organizationId, link, actorIp)));

    if (interaction.type !== INTERACTION.COMMAND && interaction.type !== INTERACTION.COMPONENT) return refuseInWords(BOT_REFUSAL);

    // Answered before any gate, then everything else runs apart from this response.
    res.status(200).json(component?.defer === 'update' ? deferredUpdate() : deferredReply());
    const answered = link;
    runDetached(async () => {
        const reply = await replyFor(interaction, organizationId, answered, actorIp);
        await finishInteraction(answered.applicationId, interaction.token, reply);
    });
    return undefined;
}
