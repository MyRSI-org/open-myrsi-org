
import * as db from '../../lib/db.js';
import { RenderableDenial, SecurityDenial } from '../../lib/errors.js';
import { securityAudit } from '../../lib/audit.js';
import { log as baseLog } from '../../lib/log.js';
import { answerMatchingSanctions, answerSanctionAction, assertSanctionAnswerable } from '../../lib/db/sanctions.js';
import { withdrawOwedSanctionsOf } from '../../lib/db/sanctionNotices.js';
import { resolveClearanceOwedWork } from '../../lib/db/clearanceNotices.js';
// Direct import, never via the lib/db.js barrel: tests that mock the barrel must still see the real case writers.
import {
    addBanAppealNote, decideBanAppeal, resolveAppealOwedOfBan, submitBanAppeal, type DecideBanAppealResult,
} from '../../lib/db/banAppealCases.js';
import type { OrgBan, BanAppeal, BanNotice } from '../../types.js';

const log = baseLog.child({ module: 'actions.bans' });

// ----------------------------------------------------------------------------
// Org-level bans.
// ----------------------------------------------------------------------------
// The `ban:` namespace splits cleanly in two, and the split is the security
// model:
//
//   STAFF actions (place / lift / list, and the appeal's decision and note) are
//   gated on `admin:user:ban` through fullPermissionMap like any other
//   privileged write. An appeal is a ban_appeal case
//   (lib/db/banAppealCases.ts), so its decision and note also pass caseAccess
//   and recusal (the placer is recused), with People Ops on or off.
//
//   SELF actions (`ban:my_notice`, `ban:submit_appeal`) are the ONLY things a
//   banned member may still reach — they are on the dispatcher's
//   BAN_EXEMPT_ACTIONS list. Both are therefore written to be safe in the hands
//   of someone the org has already decided to lock out: they take no target,
//   derive everything from the dispatcher-forced actor identity, and return
//   nothing about the org beyond that person's own ban.

interface ActorPayload {
    organizationId: string;
    userId: number;
    /** The dispatcher's authenticated member: `permissions` is the RESOLVED set. */
    user?: { discordId?: string; permissions?: string[] };
}

interface PlaceBanPayload extends ActorPayload {
    targetUserId: number;
    reason: string;
    /** ISO instant, or absent/null for a permanent ban. */
    expiresAt?: string | null;
    /** The owed removal from the org this ban carries out. */
    sanctionId?: unknown;
}

interface LiftBanPayload extends ActorPayload {
    banId: number;
    liftReason?: string;
}

interface ListBansPayload extends ActorPayload {
    includeLifted?: boolean;
    limit?: number;
}

interface SubmitAppealPayload extends ActorPayload {
    statement: string;
}

interface DecideAppealPayload extends ActorPayload {
    appealId: unknown;
    decision: unknown;
    reason?: unknown;
}

interface AppealNotePayload extends ActorPayload {
    appealId: unknown;
    message: unknown;
}

/** An owed org removal is carried out by a PERMANENT ban; a temporary one is a lockout (refused, in words). */
export const TEMPORARY_REMOVAL_WORDS = 'An owed removal is carried out by a permanent ban. Make this ban permanent, or place it on its own.';

const caseActorOf = (p: ActorPayload) => ({ userId: p.userId, permissions: p.user?.permissions ?? [] });

export const banActions = {
    /**
     * Place a ban. `targetUserId` is a TARGET-identity field, so the dispatcher
     * does NOT force it — every guard below runs against the resolved row, not
     * against anything the caller asserted.
     */
    'ban:place': async ({ organizationId, userId, targetUserId, reason, expiresAt, sanctionId }: PlaceBanPayload): Promise<OrgBan> => {
        const target = await db.loadBanTarget(organizationId, targetUserId);

        // Self-ban would lock the actor out of the very action that undoes it.
        if (target.id === userId) {
            throw new SecurityDenial('You cannot ban yourself.', {
                auditEvent: 'authz.org_ban.self_denied',
                fields: { organizationId, userId },
            });
        }

        const lifters = await db.getBanReviewerIds(organizationId);

        // PEERS DO NOT BAN PEERS. Anyone who holds admin:user:ban is out of reach
        // of this action — you cannot ban someone who could ban you back.
        //
        // Without it the rule is "first mover wins": two admins in a disagreement
        // race each other, and whoever clicks first silently wins, because the
        // loser is instantly locked out of the very action that would undo it.
        //
        // This also protects the org owner, which is what the original guard was
        // for. That guard compared users.auth_user_id against
        // organizations.owner_id and could never fire — NOTHING in this codebase
        // ever writes users.auth_user_id, and owner_id is a portal identity with no
        // link to a tenant member row. Owner protection now falls out of the same
        // rule instead: the Admin role carries every permission (seedDefaults /
        // repairDatabase sync it), so the owner holds admin:user:ban and is a peer.
        if (lifters.includes(target.id)) {
            throw new SecurityDenial(
                'Members who can manage bans cannot be banned. Remove that permission from them first.',
                {
                    auditEvent: 'authz.org_ban.peer_denied',
                    fields: { organizationId, targetUserId: target.id },
                },
            );
        }

        // RECOVERABILITY BACKSTOP. The peer rule above makes this unreachable in
        // the normal case, but state can predate it: someone banned BEFORE they
        // were granted the permission, or a role change that hands the permission
        // to a role whose members are already banned. If every holder is locked
        // out, nobody can reach ban:lift and the org is stuck — so refuse.
        //
        // Fails closed: filterActivelyBanned throws rather than guess, and an org
        // with no resolvable holder at all is refused rather than waved through.
        const alreadyBanned = await db.filterActivelyBanned(organizationId, lifters);
        const remainingLifters = lifters.filter(id => !alreadyBanned.has(id));
        if (remainingLifters.length === 0) {
            throw new SecurityDenial(
                'This would leave nobody able to lift bans in this organization. Grant the ban permission to another member first.',
                {
                    auditEvent: 'authz.org_ban.last_lifter_denied',
                    fields: { organizationId, targetUserId: target.id },
                },
            );
        }

        // A ban carrying `sanctionId` answers that owed removal; the row is asserted before the ban is written (in the
        // org, open, a removal about this member, not about the actor). Only a PERMANENT ban carries one out; a
        // temporary ban with a sanctionId is refused in words before anything is written (a lockout is not a removal,
        // and leaving the row owed beside a ban that claimed it would read as done).
        if (sanctionId !== undefined && expiresAt != null && expiresAt !== '') {
            throw new RenderableDenial(TEMPORARY_REMOVAL_WORDS, {
                auditEvent: 'ban.place.refused', outcome: 'refused', clientCode: 'BAN_TEMPORARY_REMOVAL', httpStatus: 409,
                fields: { organizationId, userId, targetUserId: target.id },
            });
        }
        const owed = sanctionId === undefined ? null
            : await assertSanctionAnswerable(organizationId, sanctionId, userId, { kinds: ['org_removal'], targetUserId: target.id });

        const ban = await db.createBan(
            organizationId,
            { userId: target.id, discordId: target.discordId, reason, expiresAt },
            userId,
        );

        // NO SESSION REVOCATION HERE, deliberately.
        //
        // Stamping tokens_valid_from looked like it made the ban immediate. It did
        // not — the ban gate reads organization_bans on EVERY request with no
        // caching, so the lockout is already immediate without it. What revocation
        // actually did was break the feature: the dispatcher's revocation check
        // runs ~100 lines ABOVE the ban gate and 401s unconditionally, with no
        // exemption list. Every token a banned member holds predates their ban by
        // definition, so they were 401'd before reaching the gate that consults
        // BAN_EXEMPT_ACTIONS — making ban:my_notice and ban:submit_appeal
        // unreachable and the entire appeal flow dead. Re-logging in did not
        // rescue them either: the OAuth callback used to refuse a banned identity
        // outright, before signing anything (it now hands back an appeal session —
        // see issueBanAppealSession in api/actions/auth.ts).
        //
        // The ban row is the boundary. Leave their token alone so the two actions
        // they are still entitled to actually work.

        // Web push IS dropped, because it is the one channel the gate cannot
        // reach: a push is a server-initiated send to a device endpoint, not a
        // request we get to refuse. Without this a banned member keeps receiving
        // operation alerts and request updates — org operational content — on
        // their phone indefinitely. Best-effort; the ban stands regardless.
        try {
            await db.dropPushSubscriptions(target.id);
        } catch (err) {
            log.error('failed to drop push subscriptions after ban', { organizationId, targetUserId: target.id, err });
        }

        // The owed removal it carries out is done; a permanent ban without one answers every open removal of the member
        // (any act that does the same thing). Best-effort: the ban stands regardless.
        try {
            // Keyed on the ban AS STORED: a lockout answers no removal.
            if (ban.expiresAt == null) {
                if (owed) await answerSanctionAction(organizationId, owed.id, userId, 'done');
                else await answerMatchingSanctions(organizationId, userId, { kind: 'org_removal', targetUserId: target.id });
            }
        } catch (err) {
            log.error('failed to answer the owed removal after ban', { organizationId, targetUserId: target.id, err });
        }

        // A PERMANENT ban ends the member's government seats. A temporary ban is a
        // lockout, not a removal: lifting it restores access, so the seat waits for them
        // (the ban gate stops them acting from it meanwhile). Keyed on the ban AS
        // STORED, not the request's expiresAt. The reason is the generic 'removed',
        // never 'banned': hr:view holders read position history. Best-effort; the ban
        // stands regardless.
        if (ban.expiresAt == null) {
            try {
                await db.vacateAllPositions(target.id, organizationId, 'removed');
            } catch (err) {
                log.error('failed to vacate government positions after ban', { organizationId, targetUserId: target.id, err });
            }
            // With no seat that votes on bills they owe no bill vote; a lifted ban must not bring back a vote they
            // can no longer cast (a badge nobody could clear). Best-effort, like the vacate.
            try {
                await db.releaseBillVotesOf(organizationId, [target.id]);
            } catch (err) {
                log.error('failed to release owed bill votes after ban', { organizationId, targetUserId: target.id, err });
            }
            // Banned for good is gone: their open court cases end and the benches they sat on redraw.
            try {
                await db.onMemberGone(organizationId, target.id);
            } catch (err) {
                log.error('failed to end court cases after ban', { organizationId, targetUserId: target.id, err });
            }
            // A departure owed for them (Part ways without the permission) is answered: banned for good is gone.
            try {
                await db.resolveOwedDeparture(organizationId, target.id, { by: 'user', userId });
            } catch (err) {
                log.error('failed to resolve an owed departure after ban', { organizationId, targetUserId: target.id, err });
            }
            // Banned for good is gone: their owed clearance review and owed grant are answered.
            try {
                await resolveClearanceOwedWork(organizationId, target.id, { by: 'user', userId });
            } catch (err) {
                log.error('failed to resolve owed clearance work after ban', { organizationId, targetUserId: target.id, err });
            }
            // Banned for good is gone: the sanctions still owed about them are withdrawn.
            try {
                await withdrawOwedSanctionsOf(organizationId, target.id, { by: 'user', userId });
            } catch (err) {
                log.error('failed to withdraw owed sanctions after ban', { organizationId, targetUserId: target.id, err });
            }
        }

        securityAudit({
            event: 'authz.org_ban.placed',
            outcome: 'allowed',
            organizationId,
            actorUserId: userId,
            targetUserId: target.id,
            banId: ban.id,
            temporary: ban.expiresAt != null,
        });
        return ban;
    },

    'ban:lift': async ({ organizationId, userId, banId, liftReason }: LiftBanPayload): Promise<OrgBan> => {
        const ban = await db.liftBan(organizationId, banId, userId, liftReason);
        // A ban a replacing appeal owes a review of (a ban_review row) is answered by the lift.
        if (ban.userId !== null) await answerMatchingSanctions(organizationId, userId, { kind: 'ban_review', targetUserId: ban.userId });
        securityAudit({
            event: 'authz.org_ban.lifted',
            outcome: 'allowed',
            organizationId,
            actorUserId: userId,
            targetUserId: ban.userId,
            banId: ban.id,
        });
        // The ban lifted, its appeal owes nothing (the case closes on people_ops_daily's next tick). Best-effort.
        try {
            await resolveAppealOwedOfBan(organizationId, ban.id, { by: 'user', userId });
        } catch (err) {
            log.warn('the lifted ban\'s appeal owed work was not resolved', { organizationId, banId: ban.id, err });
        }
        return ban;
    },

    'ban:list': ({ organizationId, includeLifted, limit }: ListBansPayload): Promise<OrgBan[]> =>
        db.listBans(organizationId, { includeLifted, limit }),

    // The appeal's decision and note, on its case. ban:review_appeal and ban:list_appeals are retired
    // (RETIRED_ACTION_WORDS); the list is the core `ban_appeals` read.
    'ban:decide_appeal': (p: DecideAppealPayload): Promise<DecideBanAppealResult> =>
        decideBanAppeal(p.organizationId, caseActorOf(p), { appealId: p.appealId, decision: p.decision, reason: p.reason }),

    'ban:add_appeal_note': (p: AppealNotePayload): Promise<{ entryId: string }> =>
        addBanAppealNote(p.organizationId, caseActorOf(p), { appealId: p.appealId, message: p.message }),

    // ── Self-scoped: reachable WHILE BANNED (BAN_EXEMPT_ACTIONS) ──────────────

    /**
     * The banned user's own notice. Takes no target: `userId` is
     * dispatcher-forced, so this cannot be aimed at anyone else. Returns null for
     * a caller who is not banned, which is the honest answer and not a leak — the
     * only thing it reveals is the caller's own status.
     */
    'ban:my_notice': ({ organizationId, userId, user }: ActorPayload): Promise<BanNotice | null> =>
        db.getBanNotice(organizationId, userId, user?.discordId),

    /**
     * The banned member's one appeal (it opens the ban_appeal case and links the appeal to it in one act, then tells
     * admin:user:ban, the placer left out: lib/db/banAppealCases.ts submitBanAppeal).
     *
     * The ban is resolved from the ACTOR's own active ban, never from a
     * client-supplied banId: this action is reachable by someone the org has
     * locked out, so it must not be usable to write onto another person's ban.
     */
    'ban:submit_appeal': ({ organizationId, userId, user, statement }: SubmitAppealPayload): Promise<BanAppeal> =>
        submitBanAppeal(organizationId, { userId, discordId: user?.discordId }, statement),
};
