
import * as db from '../../lib/db.js';
import { formatResolvedBy } from '../../lib/notificationSpine.js';
// Direct, never via the lib/db.js barrel: every Government notice is written by ONE module, tiered
// (lib/db/government/notices.ts); the clock's transitions call the same functions.
import {
    noticeElectionCalled, noticeElectionCancelled, noticeCertified, noticeBillProposed, noticeBillVoteOpen,
    noticeBillVetoed, noticeMotionVoteOpen, noticeOrderIssued,
} from '../../lib/db/government/notices.js';
import { governmentTemplateOf } from '../../lib/governmentTemplates.js';
import { BadRequest } from './badRequest.js';
import { answerSanctionAction, answerSanctionsForSeat, assertSeatSanctionAnswerable } from '../../lib/db/sanctions.js';
import type {
    GovernmentConfig,
    GovernmentBranch,
    GovernmentPosition,
    GovernmentElection,
    GovernmentLegislation,
} from '../../types.js';
import type { GovernmentOrderInput } from '../../lib/db/government/orders.js';
// direct, never via the lib/db.js barrel.
import { setJusticeMode } from '../../lib/db/government/justice/mode.js';
import { previewCase, referCase, type ReferralInput } from '../../lib/db/government/justice/refer.js';
import {
    addStatement, answerAdvocacy, callMember, editStatement, nameAdvocate, proceedPastTurn, setHearingClosed,
} from '../../lib/db/government/justice/hearing.js';
import { withdrawCase } from '../../lib/db/government/justice/lifecycle.js';
import { settleMovedActions } from '../../lib/db/government/justice/settle.js';
import { dissentJudgment, enterJudgment, previewJudgment, signJudgment, type JudgmentInput } from '../../lib/db/government/justice/judgment.js';
import { answerDeskSanctions, assertDeskSanction, courtOrderedReason } from '../../lib/db/government/justice/actions.js';
import { appealJudgment } from '../../lib/db/government/justice/appeal.js';
import { isJusticeMode } from '../../lib/justice.js';

// ---------------------------------------------------------------------------
// Payload interfaces — colocated, typed at the RPC auth boundary. The dispatcher
// (api/services.ts) types handlers as (payload: any) => Promise<unknown> and
// spreads them into a registry, so narrowing each handler's payload to a precise
// interface is assignment-safe. Nested create/update data shapes are passed
// straight through to lib/db functions (whose params are still `any`), so only
// the fields read directly in this file need precise typing.
// ---------------------------------------------------------------------------

interface UpdateFeatureConfigPayload {
    /** As sent: updateGovernmentsConfig builds the stored value from its known keys (a malformed switch is a 400). */
    config: unknown;
    organizationId: string;
}

interface UpsertConfigPayload {
    config: Partial<GovernmentConfig>;
    organizationId: string;
}

interface ApplyTemplatePayload {
    /** One of the founding list's ids (lib/governmentTemplates.ts). */
    templateId: unknown;
    /** The preview's baseVersion (the gov_restructure_preview read): the live offices and seats it read. */
    baseVersion: unknown;
    /** A restructure takes the template's sections only when asked; founding always does. */
    adoptTabs?: unknown;
    organizationId: string;
    user?: { id?: number; permissions?: string[] };
}

interface ResignOfficePayload {
    positionId: unknown;
    organizationId: string;
    user?: { id?: number; permissions?: string[] };
}

interface SetJusticeModePayload {
    mode: unknown;
    hearsRemoval?: unknown;
    organizationId: string;
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

/** The referral's own fields, named one by one (never the payload spread); `user` is the dispatcher's. */
interface ReferCasePayload extends ReferralInput {
    organizationId: string;
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

/** The hearing's fields, each read one by one by its handler; `user` is the dispatcher's. */
interface CasePayload {
    caseId?: unknown;
    statementId?: unknown;
    body?: unknown;
    reason?: unknown;
    memberId?: unknown;
    answersForMe?: unknown;
    accept?: unknown;
    closed?: unknown;
    organizationId: string;
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

/** The judgment's fields, each read one by one (never the payload spread); `user` is the dispatcher's. */
interface JudgmentPayload {
    caseId?: unknown;
    version?: unknown;
    finding?: unknown;
    body?: unknown;
    sanctions?: unknown;
    unticked?: unknown;
    appealOutcome?: unknown;
    text?: unknown;
    organizationId: string;
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

/** An appeal's two fields; `user` is the dispatcher's. */
interface AppealPayload {
    judgmentId?: unknown;
    grounds?: unknown;
    organizationId: string;
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

const judgmentInputOf = (p: JudgmentPayload): JudgmentInput => ({
    caseId: p.caseId, version: p.version, finding: p.finding, body: p.body, sanctions: p.sanctions, unticked: p.unticked,
    appealOutcome: p.appealOutcome,
});

const referralInputOf = (p: ReferCasePayload): ReferralInput => ({
    basis: p.basis, kind: p.kind, hrCaseId: p.hrCaseId, conductRecordId: p.conductRecordId, targetUserId: p.targetUserId,
    orderId: p.orderId, electionId: p.electionId, holderId: p.holderId, allegation: p.allegation, inGame: p.inGame,
});

interface UpdateConstitutionPayload {
    content: unknown;
    organizationId: string;
}

interface CreateBranchPayload {
    branchData: Partial<GovernmentBranch>;
    organizationId: string;
}

interface UpdateBranchPayload {
    branchId: number;
    updates: Partial<GovernmentBranch>;
    organizationId: string;
}

interface DeleteBranchPayload {
    branchId: number;
    organizationId: string;
}

interface ReorderBranchesPayload {
    // See ReorderGroupsPayload in api/actions/fleet.ts — validated in the db layer.
    orderedIds?: unknown;
    /** The order the client loaded; a live order that moved since is refused 409 STALE_LIST. */
    baseIds?: unknown;
    organizationId: string;
}

interface CreatePositionPayload {
    positionData: Partial<GovernmentPosition>;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied: the delegation rule reads its ROLE
    // id (lib/db/officeDelegation.ts).
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

interface UpdatePositionPayload {
    positionId: number;
    updates: Partial<GovernmentPosition>;
    /** The named list the editor loaded; a names save then lands only while the office still carries it (409). */
    baseNamed?: unknown;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied: the delegation rule reads its ROLE
    // id (lib/db/officeDelegation.ts).
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

interface DeletePositionPayload {
    positionId: number;
    organizationId: string;
    user?: { id?: number; permissions?: string[] };
}

interface ReorderPositionsPayload {
    branchId?: number | null;
    orderedIds?: unknown;
    /** The order the client loaded; a live order that moved since is refused 409 STALE_LIST. */
    baseIds?: unknown;
    organizationId: string;
}

interface AppointHolderPayload {
    positionId: number;
    targetUserId: number;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied. Its ROLE id is the delegation
    // rule's (a seat that would give a permission the appointer's role lacks, lib/db/officeDelegation.ts).
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
    /** The owed reseat this appointment carries out (a judgment that put a removal right). */
    sanctionId?: unknown;
}

interface RemoveHolderPayload {
    holderId: number;
    organizationId: string;
    user?: { id?: number; permissions?: string[] };
    /** The owed removal from office this unseat carries out (either source). */
    sanctionId?: unknown;
}

// Election creation data — passed through to db.createElection / db.callByElection
// after merging in `userId`. Only `title` is read in this file.
interface ElectionData {
    title?: string;
    positionId?: number;
    description?: string;
    electionType?: string;
    candidacyStart?: string;
    candidacyEnd?: string;
    votingStart?: string;
    votingEnd?: string;
    minCandidates?: number;
    maxWinners?: number;
    minVoterTurnoutPct?: number;
    minVoteThresholdPct?: number;
    allowRunoff?: boolean;
    runoffTopN?: number;
    isByElection?: boolean;
    remainingTermDays?: number;
}

interface CreateElectionPayload {
    electionData: ElectionData;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; permissions?: string[] };
}

interface UpdateElectionPayload {
    electionId: number;
    updates: Partial<GovernmentElection>;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

interface AdvanceElectionPayload {
    electionId: number;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

interface CancelElectionPayload {
    electionId: number;
    reason: unknown;
    userId: number;
    organizationId: string;
}

interface VoidElectionPayload {
    electionId: number;
    reason: unknown;
    userId: number;
    organizationId: string;
    /** The owed void this carries out (a judgment's); its reason then defaults to "As judgment … ordered." */
    sanctionId?: unknown;
}

interface CertifyResultsPayload {
    electionId: number;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; roleId?: number | null; permissions?: string[] };
}

interface CallByElectionPayload {
    electionData: ElectionData;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; permissions?: string[] };
}

interface DeclareCandidacyPayload {
    electionId: number;
    userId: number;
    statement: string | null;
    organizationId: string;
}

interface WithdrawCandidacyPayload {
    electionId: number;
    userId: number;
    organizationId: string;
}

interface CastElectionVotePayload {
    electionId: number;
    userId: number;
    selections: { candidateId: number; rankOrder?: number }[];
    organizationId: string;
}

interface CreateLegislationPayload {
    legislationData: Partial<GovernmentLegislation>;
    userId: number;
    organizationId: string;
}

interface UpdateLegislationPayload {
    legislationId: number;
    updates: Partial<GovernmentLegislation>;
    userId: number;
    organizationId: string;
}

interface DiscardLegislationPayload {
    legislationId: unknown;
    userId: number;
    organizationId: string;
}

interface WithdrawLegislationPayload {
    legislationId: unknown;
    userId: number;
    organizationId: string;
}

interface ProposeLegislationPayload {
    legislationId: number;
    userId: number;
    organizationId: string;
}

interface StartLegislationDebatePayload {
    legislationId: number;
    organizationId: string;
}

interface StartLegislationVotePayload {
    legislationId: number;
    organizationId: string;
}

interface CastLegislationVotePayload {
    legislationId: number;
    userId: number;
    positionId: number;
    vote: 'for' | 'against' | 'abstain';
    organizationId: string;
}

interface ConcludeLegislationVotePayload {
    legislationId: number;
    organizationId: string;
}

interface VetoLegislationPayload {
    legislationId: number;
    userId: number;
    reason: string;
    organizationId: string;
}

interface RepealLegislationPayload {
    legislationId: number;
    repealingLegislationId: number | null;
    /** Required: why the act leaves force. */
    reason: unknown;
    organizationId: string;
}

interface AddLegislationCommentPayload {
    legislationId: number;
    userId: number;
    content: string;
    organizationId: string;
}

interface DeleteLegislationCommentPayload {
    commentId: number;
    organizationId: string;
}

// Motion creation data — passed through to db.createMotion after merging in
// `userId`. Only `title` is read in this file.
interface MotionData {
    title?: string;
    description?: unknown;
    restrictedToPositionIds?: number[];
    isSecretBallot?: boolean;
}

interface CreateMotionPayload {
    motionData: MotionData;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; permissions?: string[] };
}

interface StartMotionVotePayload {
    motionId: number;
    /** 1–72 hours, default 24; validated in the db layer. */
    durationHours?: unknown;
    organizationId: string;
}

interface CastMotionVotePayload {
    motionId: number;
    userId: number;
    vote: 'for' | 'against' | 'abstain';
    organizationId: string;
}

interface ConcludeMotionPayload {
    motionId: number;
    userId: number;
    organizationId: string;
}

interface CancelMotionPayload {
    motionId: number;
    userId: number;
    organizationId: string;
}

interface WithdrawMotionPayload {
    motionId: unknown;
    userId: number;
    organizationId: string;
}

interface CreateOrderPayload {
    input: GovernmentOrderInput;
    userId: number;
    organizationId: string;
}

interface UpdateOrderPayload {
    orderId: string;
    patch: Partial<GovernmentOrderInput>;
    userId: number;
    organizationId: string;
}

interface RevokeOrderPayload {
    orderId: string;
    reason: unknown;
    userId: number;
    organizationId: string;
    // Injected by the dispatcher (api/services.ts payload.user), never client-supplied.
    user?: { id?: number; permissions?: string[] };
    /** The owed revoke this carries out (a judgment's); its reason then defaults to "As judgment … ordered." */
    sanctionId?: unknown;
}

interface DeleteOrderPayload {
    orderId: string;
    userId: number;
    organizationId: string;
}

// `notifyOrg` is gone. It told every gov:view holder about every step, with a bare numeric subject and no deep link.
// Every Government notice now goes through notify() from lib/db/government/notices.ts, tiered, with a prefixed
// subject, a generic body and the record's address, and only when the guarded write really changed something: each
// writer below returns the row it changed, or null.

/** The id a writer handed back, when it handed one back. */
const idOf = (result: unknown): number | null => {
    const id = result && typeof result === 'object' ? (result as { id?: unknown }).id : undefined;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** A reason a person must give (revoke, repeal): present and text, or a 400 in words before the database is asked. */
function requireReasonText(reason: unknown, words: string): void {
    if (typeof reason !== 'string' || reason.trim() === '') throw new BadRequest(words);
}

export const governmentActions = {
    // Feature Toggle
    'gov:update_feature_config': ({ config, organizationId }: UpdateFeatureConfigPayload) =>
        db.updateGovernmentsConfig(config, organizationId),

    // Config
    'gov:upsert_config': ({ config, organizationId }: UpsertConfigPayload) =>
        db.upsertGovernmentConfig(config, organizationId),

    // A template id plus the preview's baseVersion; the plan is built on the server and run as one function
    // (gov_restructure). An unknown template or a missing base is a 400 before anything is read.
    'gov:apply_template': async ({ templateId, baseVersion, adoptTabs, organizationId, user }: ApplyTemplatePayload) => {
        if (!governmentTemplateOf(templateId)) throw new BadRequest('Select a template.');
        if (typeof baseVersion !== 'string' || baseVersion === '') throw new BadRequest('Preview the restructure first.');
        return db.restructureGovernment(organizationId, user, { templateId, baseVersion, adoptTabs });
    },

    'gov:update_constitution': ({ content, organizationId }: UpdateConstitutionPayload) =>
        db.updateConstitution(content, organizationId),

    // Branches
    'gov:create_branch': ({ branchData, organizationId }: CreateBranchPayload) =>
        db.createGovernmentBranch(branchData, organizationId),

    'gov:update_branch': ({ branchId, updates, organizationId }: UpdateBranchPayload) =>
        db.updateGovernmentBranch(branchId, updates, organizationId),

    // Deleted when it never held an office, otherwise abolished; refused in words while a live office sits in it.
    'gov:delete_branch': ({ branchId, organizationId }: DeleteBranchPayload) =>
        db.deleteGovernmentBranch(branchId, organizationId),

    // The order it loaded rides with the new one (the stale-list guard, lib/db/government/structure.ts).
    'gov:reorder_branches': ({ orderedIds, baseIds, organizationId }: ReorderBranchesPayload) =>
        db.reorderGovernmentBranches(orderedIds, organizationId, baseIds),

    // Positions
    'gov:create_position': ({ positionData, organizationId, user }: CreatePositionPayload) =>
        db.createGovernmentPosition(positionData, organizationId, user),

    'gov:update_position': ({ positionId, updates, baseNamed, organizationId, user }: UpdatePositionPayload) =>
        db.updateGovernmentPosition(positionId, updates, organizationId, user, { baseNamed }),

    // Deleted when never used, otherwise abolished (archived, its history kept); refused in words while a seat in it is
    // live or an election for it is at the vote or the count. Its elections before the vote are cancelled and their owed
    // work closed in the db layer (lib/db/government/abolish.ts).
    'gov:delete_position': ({ positionId, organizationId, user }: DeletePositionPayload) =>
        db.deleteGovernmentPosition(positionId, organizationId, user),

    'gov:reorder_positions': ({ branchId, orderedIds, baseIds, organizationId }: ReorderPositionsPayload) =>
        db.reorderGovernmentPositions(branchId ?? null, orderedIds, organizationId, baseIds),

    // `sanctionId` answers an owed reseat (this member into this office); without one, the seating answers every open
    // reseat of it.
    'gov:appoint_holder': async ({ positionId, targetUserId, userId, organizationId, user, sanctionId }: AppointHolderPayload) => {
        const subject = { positionId, targetUserId };
        const owed = sanctionId === undefined ? null : await assertDeskSanction(organizationId, sanctionId, userId, 'reseat', subject);
        const result = await db.appointPositionHolder({ positionId, userId: targetUserId, appointedById: userId }, organizationId, user);
        if (owed) await answerSanctionAction(organizationId, owed.sanctionId, userId, 'done');
        else await answerDeskSanctions(organizationId, userId, 'reseat', subject);
        return result;
    },

    // The end reason is fixed server-side: a client reason is ignored. 'removed' is what a permanent ban's vacate writes,
    // so hr:view holders reading position history cannot tell an unseat from a ban (tests/vacatePositions.test.ts).
    // `sanctionId` answers an owed removal from office (a seat with a power is gov:admin's); without one, ending the seat
    // answers every open removal of it.
    'gov:remove_holder': async ({ holderId, organizationId, user, sanctionId }: RemoveHolderPayload) => {
        const owed = sanctionId === undefined ? null : await assertSeatSanctionAnswerable(organizationId, sanctionId, user?.id as number, holderId);
        // An owed removal whose seat already ended another way (resigned, lapsed) closes itself as a judgment's does ("The
        // seat had already ended."), never the removal's 404 that left it owed. A settle that could not read falls through to
        // the removal, as before.
        if (owed) {
            const settled = await settleMovedActions(organizationId, { memberIds: [owed.target_user_id] }).catch(() => [] as string[]);
            if (settled.includes(owed.id)) return { seatAlreadyEnded: true };
        }
        const result = await db.removePositionHolder(holderId, 'removed', organizationId, user);
        if (owed) await answerSanctionAction(organizationId, owed.id, user?.id as number, 'done');
        else await answerSanctionsForSeat(organizationId, user?.id as number, holderId);
        return result;
    },

    // Self only (the caller's own live seat, by the forced id), on gov:view; ends as `resigned`.
    'gov:resign_office': ({ positionId, organizationId, user }: ResignOfficePayload) =>
        db.resignOffice(organizationId, user, positionId),

    // The electoral officer, or a live seat that can call one (decided in the db layer from `user`). Tier: the
    // members who may stand and vote get a bell row, no push.
    'gov:create_election': async ({ electionData, userId, organizationId, user }: CreateElectionPayload) => {
        const result = await db.createElection({ ...electionData, userId }, organizationId, user ?? {});
        const id = idOf(result);
        if (id !== null) await noticeElectionCalled(organizationId, id, false, userId);
        return result;
    },

    // A schedule change that puts the next step back in the future clears a flag; the actor resolves the officers'
    // flag rows. Below gov:admin, a vote is scheduled at least the electorate's window and its close never moves
    // earlier.
    'gov:update_election': ({ electionId, updates, userId, organizationId, user }: UpdateElectionPayload) =>
        db.updateElection(electionId, updates, organizationId, userId, user),

    // The advance runs the clock's own transitions, attributed to the person. Its notices are the
    // transitions' (voting open to those who can vote; a count ready to certify, or a flag, to
    // the electoral officers) and fire only when the step was really taken. A phase change pushes
    // to nobody else, so this handler sends nothing of its own. Below gov:admin, the polls close
    // by hand only once the electorate's window is over.
    'gov:advance_election': ({ electionId, userId, organizationId, user }: AdvanceElectionPayload) =>
        db.advanceElection(electionId, organizationId, userId, user),

    'gov:cancel_election': async ({ electionId, reason, userId, organizationId }: CancelElectionPayload) => {
        // Throws when nothing was cancelled (a stale status, no reason) — so the notice below
        // only ever reports a real change.
        const result = await db.cancelElection(electionId, userId, reason, organizationId);
        // The free-text reason stays on the record; the notice is generic (a bell row, no push).
        if (result) await noticeElectionCancelled(organizationId, electionId, userId);
        return result;
    },

    // Counted → Void with a written reason. Seats nobody; resolves the certify/flag rows. No notice: the officers' rows fade
    // as resolved, and the record carries the reason. `sanctionId` answers a judgment's owed void (its electoral officers
    // less its candidates); without one, the void answers every open void of this election.
    'gov:void_election': async ({ electionId, reason, userId, organizationId, sanctionId }: VoidElectionPayload) => {
        const owed = sanctionId === undefined ? null : await assertDeskSanction(organizationId, sanctionId, userId, 'election_void', { electionId });
        const why = owed && (reason === undefined || reason === null || (typeof reason === 'string' && reason.trim() === ''))
            ? await courtOrderedReason(organizationId, owed.judgmentId) : reason;
        const result = await db.voidElection(electionId, userId, why, organizationId);
        if (owed) await answerSanctionAction(organizationId, owed.sanctionId, userId, 'done');
        else await answerDeskSanctions(organizationId, userId, 'election_void', { electionId });
        return result;
    },

    // The named human act that seats the winners. Throws unless it really certified, so the one whole-org
    // announcement only follows a real certification. The certify is a seating, so the hand seating's
    // delegation rule is the certifier's (their role).
    'gov:certify_results': async ({ electionId, userId, organizationId, user }: CertifyResultsPayload) => {
        const result = await db.certifyElection(electionId, userId, organizationId, user);
        if (result) await noticeCertified(organizationId, electionId, userId);
        return result;
    },

    'gov:call_by_election': async ({ electionData, userId, organizationId, user }: CallByElectionPayload) => {
        const result = await db.callByElection({ ...electionData, userId }, organizationId, user ?? {});
        const id = idOf(result);
        if (id !== null) await noticeElectionCalled(organizationId, id, true, userId);
        return result;
    },

    'gov:declare_candidacy': ({ electionId, userId, statement, organizationId }: DeclareCandidacyPayload) =>
        db.declareCandidacy(electionId, userId, statement, organizationId),

    'gov:withdraw_candidacy': ({ electionId, userId, organizationId }: WithdrawCandidacyPayload) =>
        db.withdrawCandidacy(electionId, userId, organizationId),

    'gov:cast_election_vote': ({ electionId, userId, selections, organizationId }: CastElectionVotePayload) =>
        db.castElectionVote(electionId, userId, selections, organizationId),

    // Legislation
    'gov:create_legislation': ({ legislationData, userId, organizationId }: CreateLegislationPayload) =>
        db.createLegislation({ ...legislationData, userId }, organizationId),

    // The author's own Draft (the db layer checks author and status on the read and the write).
    'gov:update_legislation': ({ legislationId, updates, userId, organizationId }: UpdateLegislationPayload) =>
        db.updateLegislation(legislationId, updates, organizationId, userId),

    // The author discards their own Draft (the db layer; the ONE 404 for anyone else's, 409 once proposed).
    'gov:discard_legislation': ({ legislationId, userId, organizationId }: DiscardLegislationPayload) =>
        db.discardLegislation(legislationId, organizationId, userId),

    // The author withdraws their own Proposed bill (the ONE 404 for anyone else's, 409 in any other status).
    'gov:withdraw_legislation': ({ legislationId, userId, organizationId }: WithdrawLegislationPayload) =>
        db.withdrawLegislation(legislationId, organizationId, userId),

    // A live seat that can propose (the db layer refuses in words otherwise).
    'gov:propose_legislation': async ({ legislationId, userId, organizationId }: ProposeLegislationPayload) => {
        const result = await db.proposeLegislation(legislationId, organizationId, userId);
        // Only a bill this call put on the floor; the chamber that will vote on it is told.
        if (result) await noticeBillProposed(organizationId, legislationId, userId);
        return result;
    },

    'gov:start_legislation_debate': ({ legislationId, organizationId }: StartLegislationDebatePayload) =>
        db.startLegislationDebate(legislationId, organizationId),

    'gov:start_legislation_vote': async ({ legislationId, organizationId }: StartLegislationVotePayload) => {
        const result = await db.startLegislationVote(legislationId, organizationId);
        // Owed work for every live seat that can vote, resolved by each cast and by the conclusion.
        if (result) await noticeBillVoteOpen(organizationId, legislationId);
        return result;
    },

    'gov:cast_legislation_vote': ({ legislationId, userId, positionId, vote, organizationId }: CastLegislationVotePayload) =>
        db.castLegislationVote(legislationId, userId, positionId, vote, organizationId),

    // A conclusion is a record change (the home widget's "decided" line), never a notice. Its owed votes close, and a
    // passed bill with a parent marks it (db layer).
    'gov:conclude_legislation_vote': ({ legislationId, organizationId }: ConcludeLegislationVotePayload) =>
        db.concludeLegislationVote(legislationId, organizationId),

    'gov:veto_legislation': async ({ legislationId, userId, reason, organizationId }: VetoLegislationPayload) => {
        const result = await db.vetoLegislation(legislationId, userId, reason, organizationId);
        // The free-text veto reason stays on the record; the chamber's notice is generic, and only a real veto.
        if (result) await noticeBillVetoed(organizationId, legislationId, userId);
        return result;
    },

    // The direct path keeps working, with a required reason and an optional repealing act. A record change, no notice.
    'gov:repeal_legislation': async ({ legislationId, repealingLegislationId, reason, organizationId }: RepealLegislationPayload) => {
        requireReasonText(reason, 'Enter a reason for the repeal.');
        return db.repealLegislation(legislationId, repealingLegislationId ?? null, organizationId, reason);
    },

    'gov:add_legislation_comment': ({ legislationId, userId, content, organizationId }: AddLegislationCommentPayload) =>
        db.addLegislationComment(legislationId, userId, content, organizationId),

    'gov:delete_legislation_comment': ({ commentId, organizationId }: DeleteLegislationCommentPayload) =>
        db.deleteLegislationComment(commentId, organizationId),

    // gov:manage, or a live seat that can propose. A motion raised is a record change: the notice is its vote
    // opening (owed work), never the raising.
    'gov:create_motion': ({ motionData, userId, organizationId, user }: CreateMotionPayload) =>
        db.createMotion({ ...motionData, userId }, organizationId, user ?? {}),

    // The vote gets a close time. The notice follows only a vote that really opened (null = it
    // was not in a state to open), and its body is generic: the returned row gates it, never
    // fills it.
    'gov:start_motion_vote': async ({ motionId, durationHours, organizationId }: StartMotionVotePayload) => {
        const result = await db.startMotionVote(motionId, organizationId, durationHours);
        // Owed work: the restricted seats, else every member who may vote.
        if (result) await noticeMotionVoteOpen(organizationId, motionId, result.restrictedTo);
        return result;
    },

    'gov:cast_motion_vote': ({ motionId, userId, vote, organizationId }: CastMotionVotePayload) =>
        db.castMotionVote(motionId, userId, vote, organizationId),

    // One close for the button and the clock (closeMotion: exact counts, sealed at the close time, status-guarded,
    // attributed); its owed votes close in the db layer. A conclusion and a cancel are record changes, no notice.
    'gov:conclude_motion': ({ motionId, userId, organizationId }: ConcludeMotionPayload) =>
        db.closeMotion(organizationId, motionId, formatResolvedBy({ by: 'user', userId })),

    'gov:cancel_motion': ({ motionId, userId, organizationId }: CancelMotionPayload) =>
        db.cancelMotion(motionId, organizationId, userId),

    // The mover withdraws their own Open motion (the ONE 404 for anyone else's, 409 once voting has opened). No notice.
    'gov:withdraw_motion': ({ motionId, userId, organizationId }: WithdrawMotionPayload) =>
        db.withdrawMotion(motionId, organizationId, userId),

    // --- The v15 reads (gov:list_orders, gov:get_order, gov:get_my_issuing_positions) are retired; every page reads its own
    // strict subset (gov_orders, gov_order, gov_citizen). A stale tab calling one is answered 400 "Invalid action". The
    // scope is an explicit choice (everyone, or named units of this org) and the related bill this org's. Only an order
    // this call put in force is announced, to the people it applies to (gov:view, or the units' members who hold it); the
    // body is generic and the title stays behind the read gate.
    'gov:create_order': async ({ input, userId, organizationId }: CreateOrderPayload) => {
        const result = await db.createGovernmentOrder(input, userId, organizationId);
        if (result.published) await noticeOrderIssued(organizationId, result.id, result, userId);
        return result;
    },

    // `patch.status: 'active'` publishes the draft (the writer throws on anything it did not write).
    'gov:update_order': async ({ orderId, patch, userId, organizationId }: UpdateOrderPayload) => {
        const result = await db.updateGovernmentOrder(orderId, patch, userId, organizationId);
        if (result.published) await noticeOrderIssued(organizationId, result.id, result, userId);
        return result;
    },

    // The author while in the office, its current holder with the power to issue, or gov:admin. A reason is required (a
    // 400 in words); the revoke is signed, and the order stays on the record struck through. No notice. `sanctionId`
    // answers a judgment's owed revoke (gov:admin's), its reason defaulting to "As judgment 2026-04 ordered."; without
    // one, the revoke answers every open revoke of this order.
    'gov:revoke_order': async ({ orderId, reason, organizationId, user, sanctionId }: RevokeOrderPayload) => {
        const actorId = user?.id as number;
        const owed = sanctionId === undefined ? null : await assertDeskSanction(organizationId, sanctionId, actorId, 'order_revoke', { orderId });
        const why = owed && (reason === undefined || reason === null || (typeof reason === 'string' && reason.trim() === ''))
            ? await courtOrderedReason(organizationId, owed.judgmentId) : reason;
        requireReasonText(why, 'Enter a reason for revoking the order.');
        const result = await db.revokeGovernmentOrder(orderId, why, user ?? {}, organizationId);
        if (owed) await answerSanctionAction(organizationId, owed.sanctionId, actorId, 'done');
        else await answerDeskSanctions(organizationId, actorId, 'order_revoke', { orderId });
        return result;
    },

    'gov:delete_order': ({ orderId, userId, organizationId }: DeleteOrderPayload) =>
        db.deleteGovernmentOrder(orderId, userId, organizationId),

    // --- JUSTICE --- gov:admin (the map). A move to a hearing mode with no live judging office creates one; refused in
    // words while no government is saved; a move to Off closes nothing.
    'gov:set_justice_mode': ({ mode, hearsRemoval, organizationId, user }: SetJusticeModePayload) => {
        if (!isJusticeMode(mode)) throw new BadRequest('Select a Justice mode: off, tribunal or court.');
        if (hearsRemoval !== undefined && typeof hearsRemoval !== 'boolean') throw new BadRequest('Specify whether the court hears removal from office.');
        return setJusticeMode(organizationId, user, { mode, hearsRemoval });
    },

    // user:manage:self (the map): who may refer, on which basis and about whom is decided in the db layer every time,
    // so a member's printed rights never depend on their permission set.
    'gov:preview_case': (payload: ReferCasePayload) =>
        previewCase(payload.organizationId, payload.user, referralInputOf(payload)),

    'gov:refer_case': (payload: ReferCasePayload) =>
        referCase(payload.organizationId, payload.user, referralInputOf(payload)),

    // The hearing and its ends (lib/db/government/justice/hearing.ts, lifecycle.ts), all on user:manage:self: the db layer
    // decides from the case who may act (the turn's holder, the accused, the asked advocate, the live bench, whoever
    // brought it). Fields picked one by one; a missing, foreign or closed-to-you case is ONE 404 there.
    'gov:add_statement': ({ caseId, body, organizationId, user }: CasePayload) =>
        addStatement(organizationId, user, { caseId, body }),

    'gov:edit_statement': ({ statementId, body, organizationId, user }: CasePayload) =>
        editStatement(organizationId, user, { statementId, body }),

    'gov:proceed_past_turn': ({ caseId, reason, organizationId, user }: CasePayload) =>
        proceedPastTurn(organizationId, user, { caseId, reason }),

    'gov:call_member': ({ caseId, memberId, organizationId, user }: CasePayload) =>
        callMember(organizationId, user, { caseId, memberId }),

    'gov:name_advocate': ({ caseId, memberId, answersForMe, organizationId, user }: CasePayload) => {
        if (answersForMe !== undefined && typeof answersForMe !== 'boolean') throw new BadRequest('Specify whether the advocate answers for you.');
        return nameAdvocate(organizationId, user, { caseId, memberId, answersForMe });
    },

    'gov:answer_advocacy': ({ caseId, accept, organizationId, user }: CasePayload) => {
        if (typeof accept !== 'boolean') throw new BadRequest('Specify whether you accept.');
        return answerAdvocacy(organizationId, user, { caseId, accept });
    },

    'gov:set_hearing_closed': ({ caseId, closed, organizationId, user }: CasePayload) => {
        if (typeof closed !== 'boolean') throw new BadRequest('Specify whether the hearing is closed.');
        return setHearingClosed(organizationId, user, { caseId, closed });
    },

    'gov:withdraw_case': ({ caseId, reason, organizationId, user }: CasePayload) =>
        withdrawCase(organizationId, user, { caseId, reason }),

    // --- JUSTICE: the judgment --- user:manage:self (the map): only the case's live, unconflicted bench, decided
    // in the db layer every time (lib/db/government/justice/judgment.ts); a missing, foreign or closed-to-you
    // case is ONE 404 there.
    'gov:preview_judgment': (payload: JudgmentPayload) =>
        previewJudgment(payload.organizationId, payload.user, judgmentInputOf(payload)),

    'gov:enter_judgment': (payload: JudgmentPayload) =>
        enterJudgment(payload.organizationId, payload.user, judgmentInputOf(payload)),

    'gov:sign_judgment': ({ caseId, version, organizationId, user }: JudgmentPayload) =>
        signJudgment(organizationId, user, { caseId, version }),

    'gov:dissent_judgment': ({ caseId, version, text, organizationId, user }: JudgmentPayload) =>
        dissentJudgment(organizationId, user, { caseId, version, text }),

    // user:manage:self (the map): the accused or respondent, or whoever brought the case, once, within the window; decided
    // in the db layer. Fields picked one by one.
    'gov:appeal_judgment': ({ judgmentId, grounds, organizationId, user }: AppealPayload) =>
        appealJudgment(organizationId, user, { judgmentId, grounds }),
};
