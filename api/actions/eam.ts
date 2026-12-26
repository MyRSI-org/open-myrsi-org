// The emergency action message's actions, all in `broadcast:`: a PROTECTED namespace, Client-denied by
// the system Client ROLE ID above the permission gate, and the five EAM actions lock-exempt. No module
// switch gates any of them. By the time a handler runs the dispatcher has forced `organizationId` to
// the tenant and `userId` to the authed caller (ACTOR_ID_FIELDS) and put the session's member on
// `user`.
//
//   broadcast:eam             admin:broadcast:eam   send; `reach` org | wing
//   broadcast:eam_reach       admin:broadcast:eam   the count before sending; 20 a minute per member
//   broadcast:eam_stand_down  admin:broadcast:eam   never inferred from a message's text
//   broadcast:eam_ack         user:manage:self      the caller's own row
//   broadcast:eam_receipt     user:manage:self      the caller's own row
//
// Handlers pass named fields through and nothing else; lib/db/eam.ts checks every value. Input that
// could never be sent (lib/db/eam.ts EamInputError) is a 400 with its words and no audit record.
import * as db from '../../lib/db.js';
import { RenderableDenial, SecurityDenial } from '../../lib/errors.js';
import { isOperationStub } from '../../lib/operations/projection.js';
import { normaliseEamBody } from '../../lib/eam.js';
import { OperationStatus, type User } from '../../types.js';
import { eamReachLimiter } from '../../lib/authRateLimit.js';
import { BadRequest } from './badRequest.js';
import type { EamAckResult, EamReach, EamSendResult, EamStandDownResult } from '../../types.js';

interface EamCallerPayload {
    organizationId: string;
    /** Dispatcher-forced to the authenticated caller. */
    userId?: number;
    /** The dispatcher's session member (toUser): the name a push and a Discord post carry. */
    user?: { id?: number; name?: string | null } | null;
}

interface SendPayload extends EamCallerPayload {
    body?: unknown;
    /** A tab older than 16.0. */
    message?: unknown;
    templateKey?: unknown;
    pingTarget?: unknown;
    requestId?: unknown;
    /** Sent from this live operation (optional). */
    operationId?: unknown;
    /** Absent or `org` everyone, `wing` the sender's own wing (never with an operation). */
    reach?: unknown;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OP_NOT_LIVE = 'Send it from a live operation.';

/**
 * The operation an EAM is sent from, checked BEFORE anything is sent: Operations on, the operation this
 * org's own (an ally's is not), visible to the sender in full (a hidden or PIN-stub operation is "not
 * found"), and live. Null when the composer sent none.
 */
async function liveOperationFor(p: SendPayload): Promise<string | null> {
    if (p.operationId === undefined || p.operationId === null || p.operationId === '') return null;
    const notFound = () => new SecurityDenial('Operation not found or access denied.', {
        auditEvent: 'authz.not_found.denied',
        fields: { organizationId: p.organizationId, userId: p.userId },
    });
    if (typeof p.operationId !== 'string' || !UUID_RE.test(p.operationId)) throw notFound();
    if (!(await db.isModuleOn(p.organizationId, 'operations'))) throw new BadRequest('Operations is not enabled for this organization.');
    const viewer = (p.user ?? null) as unknown as User | null;
    const op = viewer ? await db.getOperationById(p.operationId, viewer) : null;
    if (!op || isOperationStub(op) || op.organizationId !== p.organizationId) throw notFound();
    if (op.status !== OperationStatus.Active) throw new BadRequest(OP_NOT_LIVE);
    return op.id;
}

/** An EAM line in the operation's log (attributed; the thread's own words). Best-effort. */
async function logEamOnOperation(operationId: string, actorId: number, text: string): Promise<void> {
    try {
        await db.logOperationEntry(operationId, 'EAM', text, actorId);
        await db.broadcastOpChange(operationId);
    } catch {
        // The message went out; its log line is a convenience, never a reason to fail the send.
    }
}

interface StandDownPayload extends EamCallerPayload {
    eamId?: unknown;
    body?: unknown;
    requestId?: unknown;
}

interface AckPayload extends EamCallerPayload {
    eamId?: unknown;
    rev?: unknown;
}

interface ReceiptPayload extends EamCallerPayload {
    eamId?: unknown;
    state?: unknown;
}

const callerOf = (p: EamCallerPayload): db.EamActor => ({
    id: typeof p.userId === 'number' ? p.userId : 0,
    name: typeof p.user?.name === 'string' ? p.user.name : null,
});

/**
 * The org's link base for the Discord post's "Open in MyRSI", asked for only when a post or an edit
 * is made. lib/db/eam.ts takes it from here: it cannot import the barrel itself.
 */
const postOptionsOf = (p: EamCallerPayload): db.EamPostOptions => ({ appUrl: () => db.getOrgTenantUrl(p.organizationId) });

/** EamInputError → the dispatcher's 400 (BadRequest): input, not an authorization event. */
async function asRequest<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (err) {
        if (err instanceof db.EamInputError) throw new BadRequest(err.message);
        throw err;
    }
}

export const eamActions = {
    // Optional `operationId` — the live operation it is sent from: a NEW thread carries it (written by eam_send itself, 059) and
    // is copied into its log ("Emergency message from {Sender}: {text}"); a merge or a replay adds nothing. A send merges only
    // into a thread of the same operation, or of none like it, so its allied guests read only what was sent from it. A retry that
    // finishes a fan-out (054) logs and reaches guests only when its head carries the operation it names: a retry naming another
    // operation reaches nobody new. `reach: 'wing'` narrows a NEW thread to the sender's unit and those under it (read in SQL off
    // their own row); anything but org or wing is a 400, and a wing from an operation is a 400 in words (its copy would land on a
    // log the whole operation reads), checked before the operation is.
    'broadcast:eam': async (p: SendPayload): Promise<EamSendResult> => {
        const reach = await asRequest(async () => db.eamSendReachOf(p.reach));
        if (reach === 'wing' && p.operationId !== undefined && p.operationId !== null && p.operationId !== '') {
            throw new BadRequest(db.EAM_WORDS.wingFromOperation);
        }
        const operationId = await liveOperationFor(p);
        const { headOperationId, ...result } = await asRequest(() => db.sendEam(p.organizationId, callerOf(p), {
            body: p.body,
            message: p.message,
            templateKey: p.templateKey,
            pingTarget: p.pingTarget,
            requestId: p.requestId,
            reach,
            operationId,
        }, undefined, postOptionsOf(p)));
        if (operationId && !result.merged && !result.replayed && headOperationId === operationId) {
            const body = normaliseEamBody(p.body !== undefined ? p.body : p.message);
            const name = callerOf(p).name ?? 'A member';
            await logEamOnOperation(operationId, callerOf(p).id, `Emergency message from ${name}: ${body.ok ? body.body : ''}`.trim());
            // The operation's allied guests are in the op, so they get it too; never another org's members otherwise.
            const guests = await db.reachEamGuests(p.organizationId, result.eamId, operationId);
            if (guests > 0) return { ...result, recipients: result.recipients + guests };
        }
        return result;
    },

    // `operationId` (optional) counts the live operation's allied guests too, checked as a send from it is.
    'broadcast:eam_reach': async (p: SendPayload): Promise<EamReach> => {
        const caller = callerOf(p);
        const gate = eamReachLimiter.check(`${p.organizationId}:${caller.id}`);
        if (!gate.ok) {
            throw new RenderableDenial(db.EAM_WORDS.reachLimited, {
                auditEvent: 'ratelimit.eam_reach.exceeded',
                outcome: 'rate_limited',
                clientCode: 'EAM_REACH_RATE_LIMITED',
                httpStatus: 429,
                fields: { organizationId: p.organizationId, userId: caller.id },
                data: { retryAfter: gate.retryAfter },
            });
        }
        const operationId = await liveOperationFor(p);
        return asRequest(() => db.eamReach(p.organizationId, caller, undefined, operationId));
    },

    // The stand-down of a thread sent from an operation is copied into that operation's log too.
    'broadcast:eam_stand_down': async (p: StandDownPayload): Promise<EamStandDownResult> => {
        const result = await asRequest(() => db.standDownEam(p.organizationId, callerOf(p), {
            eamId: p.eamId,
            body: p.body,
            requestId: p.requestId,
        }, undefined, postOptionsOf(p)));
        if (!result.replayed) {
            const operationId = await db.eamOperationId(p.organizationId, result.eamId);
            if (operationId) {
                const body = normaliseEamBody(p.body);
                const name = callerOf(p).name ?? 'A member';
                await logEamOnOperation(operationId, callerOf(p).id, `${name} stood down the emergency message${body.ok ? `: ${body.body}` : '.'}`);
            }
        }
        return result;
    },

    'broadcast:eam_ack': (p: AckPayload): Promise<EamAckResult> =>
        asRequest(() => db.ackEam(p.organizationId, callerOf(p).id, { eamId: p.eamId, rev: p.rev })),

    'broadcast:eam_receipt': (p: ReceiptPayload): Promise<{ app: 'none' | 'delivered' | 'seen' }> =>
        asRequest(() => db.recordEamReceipt(p.organizationId, callerOf(p).id, { eamId: p.eamId, state: p.state })),
};
