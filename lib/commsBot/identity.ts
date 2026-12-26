import type { User } from '../../types.js';
import { contextForOrg, type RequestContext } from '../context.js';
import { findActiveBan, findUserByDiscordId, isClientCallerFailClosed, isDiscordIdBannedStrict, resolveActingUser } from '../db.js';
import { securityAudit } from '../audit.js';
import { DiscordIdHeldTwice } from '../db/discordIdOnce.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'lib.commsBot.identity' });

/**
 * Who a command's caller is. The Discord id comes from the signed `member.user.id`, never an option, and no Discord role is ever read as
 * authority. Every refusal is the ONE sentence (BOT_REFUSAL) at the route, so a stranger, a departed member, a banned one and a Client cannot be
 * told apart, and a failed read refuses the same way.
 *
 * A session revoke does not stop a command: a command carries no session. Departure, a ban, a suspension and the role are the boundary (a stolen
 * Discord account is the same risk as sign-in, which is Discord).
 */

export type BotRefusalReason = 'org_unknown' | 'suspended' | 'no_row' | 'two_rows' | 'departed' | 'platform_ban' | 'org_ban' | 'client' | 'read_failed';

export type BotCaller =
    | {
        ok: true;
        ctx: RequestContext;
        /** The member row as the finder answered it, the shape the dispatcher takes: dispatchAsMember resolves it once, itself. */
        member: User;
        /** The same member resolved (office grants included, read strictly), for a read: what the app would show them. */
        viewer: User;
    }
    | { ok: false; reason: BotRefusalReason };

const DISCORD_ID = /^[0-9]{17,20}$/;

async function judge(organizationId: string, discordUserId: string): Promise<BotCaller> {
    // The suspended org first, before any read of a member, as handleState refuses it. The context is built from the id: this route has no Host of the org's.
    const ctx = await contextForOrg(organizationId);
    if (ctx.type !== 'TENANT' || ctx.organizationId !== organizationId) return { ok: false, reason: 'org_unknown' };
    if (ctx.suspended) return { ok: false, reason: 'suspended' };

    if (!DISCORD_ID.test(discordUserId)) return { ok: false, reason: 'no_row' };
    // One live row (065's unique index): two are refused, never one of them picked.
    let member: Awaited<ReturnType<typeof findUserByDiscordId>>;
    try {
        member = await findUserByDiscordId(discordUserId, organizationId, false, { oneLiveRow: true });
    } catch (e) {
        if (e instanceof DiscordIdHeldTwice) return { ok: false, reason: 'two_rows' };
        throw e;
    }
    if (!member || member.organizationId !== organizationId) return { ok: false, reason: 'no_row' };
    // The finder checks deleted_at alone, and an anonymised departed member's row keeps its discord_id.
    if (member.departedAt) return { ok: false, reason: 'departed' };

    if (await isDiscordIdBannedStrict(discordUserId)) return { ok: false, reason: 'platform_ban' };
    if (await findActiveBan(organizationId, { userId: member.id, discordId: discordUserId })) return { ok: false, reason: 'org_ban' };
    // By the system Client ROLE ID, an unplaced Client role refusing everyone.
    if (await isClientCallerFailClosed(organizationId, member)) return { ok: false, reason: 'client' };

    // Strict: a failed office read refuses, where a browser's read falls to role grants, so a command never answers on a set the app would not show.
    const viewer = await resolveActingUser(member, { strict: true });
    return { ok: true, ctx, member, viewer };
}

/**
 * Never throws. A refusal writes one audit record, the org and the reason, never the Discord id. `auditUnlinked: false` (the ✅ catch-up,
 * which walks everyone who reacted, up to 300 a message) writes none for someone with no member row: nobody asked anything of MyRSI.
 */
export async function resolveBotCaller(organizationId: string, discordUserId: string, opts: { auditUnlinked?: boolean } = {}): Promise<BotCaller> {
    let answer: BotCaller;
    try {
        answer = await judge(organizationId, discordUserId);
    } catch {
        log.warn('the bot could not read who a caller is: refused', { organizationId });
        answer = { ok: false, reason: 'read_failed' };
    }
    if (!answer.ok && (answer.reason !== 'no_row' || opts.auditUnlinked !== false)) {
        securityAudit({ event: 'comms.bot.refused', outcome: 'denied', organizationId, reason: answer.reason });
    }
    return answer;
}
