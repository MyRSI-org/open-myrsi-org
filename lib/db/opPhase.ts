/**
 * The ONE guard every op-scoped write passes. In order, each step refusing before the next is read.
 *   1. the action's rule (lib/operations/phase.ts OPERATION_ACTION_RULES): no rule, no write;
 *   2. the org boundary: verifyOperationAccess (the host, or an ACCEPTED ally);
 *   3. the operation's row, in the HOST org — a read error says so in words (never "not found");
 *   4. who the caller is to it: staff (host-org operations:manage, or its owner), a deputy (a live RUN
 *      grant), on the roster;
 *   5. what the caller may see of it (lib/operations/projection.ts): hidden is "not found"; a PIN stub
 *      reaches only the two actions that take the code (join, claim a seat), and they check it;
 *   6. host only: an accepted ally's managers run nothing on the host's operation.
 *   7. staff only (or a deputy, where the rule says so);
 *   8. the action's class against the status, the debrief lock and (in the writers) settlement.
 * Everything here is server-internal: the handlers (api/actions/operations.ts `phased`) call it with
 * the dispatcher's own user, never a payload field.
 */
import { supabase } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { verifyOperationAccess, OPERATION_UNCHECKED_MESSAGE } from './ops.js';
import { hasLiveRunGrant } from './opGrants.js';
import {
    OPERATION_ACTION_RULES, OPERATION_PHASE_WORDS, debriefLock, debriefLockedWords,
    type OperationActionClass, type OperationActionRule,
} from '../operations/phase.js';
import { memberWouldSee, operationVerdict, operationViewerFlags, type OperationReader } from '../operations/projection.js';
import { OperationStatus, type HydratedOperation, type OperationViewerFlags } from '../../types.js';
import { formatUserDate, isValidTimezone } from '../time.js';
import { getUserById } from './users.js';
import { resolveActingUser, type GrantingPolicyMemo } from './officeGrants.js';
import { allyKeepsClosedOp, assertGuestNotClient } from './opGuests.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.opPhase' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the guard reads of the operation: the projection's inputs, the class rules' and the checklist's. */
const OP_GUARD_COLS = 'id, organization_id, owner_id, name, type, status, settled_at, is_special, join_code, clearance_level, scheduled_start, scheduled_end, active_start_time, active_end_time, debrief_locks_at, description, comms_plan, payout_mode, is_joint, discord_announcement_channel_id, discord_announcement_message_id, series_id, series_detached_at, limiting_markers:operation_limiting_markers(marker_id)';

/** The operation as the guard read it (host org, camelCase). */
export interface OpGuardRow {
    id: string;
    organizationId: string;
    ownerId: number | undefined;
    name: string;
    type: string;
    status: OperationStatus;
    settledAt: string | null;
    isSpecial: boolean;
    joinCode: string | null;
    clearanceLevel: number;
    scheduledStart: string | null;
    scheduledEnd: string | null;
    activeStartTime: string | null;
    activeEndTime: string | null;
    debriefLocksAt: string | null;
    description: string | null;
    commsPlanCount: number;
    payoutMode: string | null;
    isJoint: boolean;
    discordAnnouncementChannelId: string | null;
    discordAnnouncementMessageId: string | null;
    /** The series this is an instance of, and when its brief was edited by hand. */
    seriesId: string | null;
    seriesDetachedAt: string | null;
    limitingMarkers: Array<{ id: number }>;
}

/** The caller, as the dispatcher holds it: the projection's fields plus the reader's date prefs. */
export interface OpGuardViewer extends OperationReader {
    id?: number;
    organizationId?: string | null;
    timezone?: string | null;
    dateFormat?: string | null;
    /** The member's role (the dispatcher's user): the guest org's Client check reads it by id. */
    roleId?: number | null;
}

export interface OpWriteContext {
    operationId: string;
    hostOrgId: string;
    isJoint: boolean;
    op: OpGuardRow;
    flags: OperationViewerFlags;
    /** The caller's org is the operation's host. */
    hostMember: boolean;
    lock: { locksAt: string | null; locked: boolean };
    /** The caller sees only the PIN stub: the handler must check the code (join, claim a seat). */
    pinLocked: boolean;
    rule: OperationActionRule;
    cls: OperationActionClass;
    /**
     * Admitted ONLY as an accepted ally's officer under an allyOwn rule (not staff, not a deputy): the handler must
     * hold every target member to the caller's own org (assertAllyOwnTarget).
     */
    allyOwn: boolean;
    /** The dispatcher's org for the caller (the host's, or an accepted ally's). */
    callerOrg: string;
}

export interface LoadOpForWriteInput {
    operationId: unknown;
    callerOrg: string | undefined;
    viewer: OpGuardViewer | null | undefined;
    action: string;
    /** A class decided by the payload (operation:update's settings-only edit is 'live'). */
    cls?: OperationActionClass;
    /** The action takes the PIN code (join, claim_seat): a stub caller reaches the handler. */
    pinEntry?: boolean;
    nowMs?: number;
}

function notFound(fields: Record<string, unknown>): SecurityDenial {
    return new SecurityDenial('Operation not found or access denied.', { auditEvent: 'authz.not_found.denied', fields });
}

/** The refusal of a class rule: words, a 409 and a code the client can branch on. */
export function phaseDenial(message: string, clientCode: string, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(message, { auditEvent: 'operations.phase.refused', outcome: 'refused', clientCode, httpStatus: 409, fields });
}

/** The lock's date, in the reader's own zone and format (UTC when unset). */
export function lockDateWords(locksAt: string | null, viewer: OpGuardViewer | null | undefined): string | null {
    if (!locksAt) return null;
    const timezone = viewer?.timezone && isValidTimezone(viewer.timezone) ? viewer.timezone : 'UTC';
    return formatUserDate(locksAt, { timezone, dateFormat: viewer?.dateFormat ?? null });
}

function toGuardRow(row: Record<string, unknown>): OpGuardRow {
    const markers = Array.isArray(row.limiting_markers) ? row.limiting_markers as Array<{ marker_id: number }> : [];
    return {
        id: String(row.id),
        organizationId: String(row.organization_id),
        ownerId: typeof row.owner_id === 'number' ? row.owner_id : undefined,
        name: String(row.name ?? ''),
        type: String(row.type ?? ''),
        status: row.status as OperationStatus,
        settledAt: (row.settled_at as string | null) ?? null,
        isSpecial: row.is_special === true,
        joinCode: (row.join_code as string | null) ?? null,
        clearanceLevel: typeof row.clearance_level === 'number' ? row.clearance_level : 0,
        scheduledStart: (row.scheduled_start as string | null) ?? null,
        scheduledEnd: (row.scheduled_end as string | null) ?? null,
        activeStartTime: (row.active_start_time as string | null) ?? null,
        activeEndTime: (row.active_end_time as string | null) ?? null,
        debriefLocksAt: (row.debrief_locks_at as string | null) ?? null,
        description: (row.description as string | null) ?? null,
        commsPlanCount: Array.isArray(row.comms_plan) ? row.comms_plan.length : 0,
        payoutMode: (row.payout_mode as string | null) ?? null,
        isJoint: row.is_joint === true,
        discordAnnouncementChannelId: (row.discord_announcement_channel_id as string | null) ?? null,
        discordAnnouncementMessageId: (row.discord_announcement_message_id as string | null) ?? null,
        seriesId: (row.series_id as string | null) ?? null,
        seriesDetachedAt: (row.series_detached_at as string | null) ?? null,
        limitingMarkers: markers.map((m) => ({ id: m.marker_id })),
    };
}

/** The operation's row in its host org, for a guard. Error → words; missing → null. */
export async function readOpGuardRow(operationId: string, hostOrgId: string): Promise<OpGuardRow | null> {
    if (!hostOrgId) throw new Error('readOpGuardRow: hostOrgId is required');
    const { data, error } = await supabase.from('operations')
        .select(OP_GUARD_COLS)
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    if (error) {
        log.warn('operation guard read failed', { operationId, hostOrgId, code: error.code });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    return data ? toGuardRow(data as unknown as Record<string, unknown>) : null;
}

/** Is `userId` on the roster (a participant row)? A read error says so in words. */
export async function isOnRoster(operationId: string, userId: number | undefined): Promise<boolean> {
    if (typeof userId !== 'number') return false;
    const { data, error } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .maybeSingle();
    if (error) {
        log.warn('operation guard roster read failed', { operationId, code: error.code });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    return !!data;
}

/** The class rules (step 8). Throws the refusal; returns nothing when the class admits the write. */
export function assertClassAdmits(cls: OperationActionClass, op: Pick<OpGuardRow, 'id' | 'status'>, lock: { locksAt: string | null; locked: boolean }, viewer: OpGuardViewer | null | undefined): void {
    const fields = { operationId: op.id, status: op.status, cls };
    const planned = op.status === OperationStatus.Planning || op.status === OperationStatus.Scheduled;
    switch (cls) {
        case 'plan':
            if (!planned) throw phaseDenial(OPERATION_PHASE_WORDS.orderFrozen, 'OP_ORDER_FROZEN', fields);
            return;
        case 'live':
            if (op.status === OperationStatus.Concluded) throw phaseDenial(OPERATION_PHASE_WORDS.concluded, 'OP_CONCLUDED', fields);
            return;
        case 'delete':
            if (!planned) throw phaseDenial(OPERATION_PHASE_WORDS.ran, 'OP_RAN', fields);
            return;
        case 'money':
            if (lock.locked) throw phaseDenial(debriefLockedWords(lockDateWords(lock.locksAt, viewer)), 'OP_DEBRIEF_LOCKED', fields);
            return;
        case 'debrief':
            if (op.status !== OperationStatus.Concluded) throw phaseDenial(OPERATION_PHASE_WORDS.debriefNotOpen, 'OP_DEBRIEF_NOT_OPEN', fields);
            if (lock.locked) throw phaseDenial(debriefLockedWords(lockDateWords(lock.locksAt, viewer)), 'OP_DEBRIEF_LOCKED', fields);
            return;
        case 'status':
        case 'anytime':
        case 'read':
        case 'invite':
            return;
    }
}

/**
 * The guard. Returns what the handler needs to write; throws the refusal otherwise (a SecurityDenial
 * for an authorization step — one audit record, through the dispatcher — and a RenderableDenial 409 in
 * words for a class step).
 */
export async function loadOpForWrite(input: LoadOpForWriteInput): Promise<OpWriteContext> {
    const { action, callerOrg, viewer } = input;
    const rule = Object.prototype.hasOwnProperty.call(OPERATION_ACTION_RULES, action) ? OPERATION_ACTION_RULES[action] : undefined;
    if (!rule) throw new Error(`loadOpForWrite: ${action} has no operation rule`);
    if (!callerOrg) throw new Error('loadOpForWrite: organizationId is required');
    const operationId = typeof input.operationId === 'string' && UUID_RE.test(input.operationId) ? input.operationId.toLowerCase() : null;
    if (!operationId) throw notFound({ organizationId: callerOrg, action });

    const { isJoint, hostOrgId } = await verifyOperationAccess(operationId, callerOrg);
    // A Client of the guest org never acts on another org's operation, by that org's system Client ROLE ID, failing
    // closed when it cannot be placed (GUEST_IS_CLIENT, 403).
    if (callerOrg !== hostOrgId) await assertGuestNotClient(hostOrgId, callerOrg, viewer ?? {}, operationId);
    const op = await readOpGuardRow(operationId, hostOrgId);
    if (!op) throw notFound({ organizationId: callerOrg, operationId, hostOrgId });
    // A joined operation runs to its close whatever becomes of the alliance; after the close an ally acts on it (its
    // debrief lines) only while the debrief is open and the two orgs are still an Active Alliance.
    if (callerOrg !== hostOrgId && !(await allyKeepsClosedOp(callerOrg, hostOrgId, op, input.nowMs ?? Date.now()))) {
        throw notFound({ organizationId: callerOrg, operationId, hostOrgId });
    }

    const hostMember = !!viewer?.organizationId && viewer.organizationId === hostOrgId && callerOrg === hostOrgId;
    const [onRoster, liveRunGrant] = await Promise.all([
        isOnRoster(operationId, viewer?.id),
        hostMember && typeof viewer?.id === 'number' ? hasLiveRunGrant(hostOrgId, operationId, viewer.id) : Promise.resolve(false),
    ]);
    // verifyOperationAccess admitted the caller's org: not the host, so an ACCEPTED ally (a pending invitee is refused there).
    const acceptedAlly = callerOrg !== hostOrgId && !!viewer?.organizationId && viewer.organizationId === callerOrg;
    const flags = operationViewerFlags({ organizationId: hostOrgId, ownerId: op.ownerId }, viewer, { onRoster, liveRunGrant, acceptedAlly });

    const verdict = operationVerdict({
        id: op.id,
        status: op.status,
        type: op.type as HydratedOperation['type'],
        organizationId: hostOrgId,
        ownerId: op.ownerId,
        isSpecial: op.isSpecial,
        clearanceLevel: op.clearanceLevel,
        limitingMarkers: op.limitingMarkers,
    }, viewer, flags);
    if (verdict === 'hidden' || (verdict === 'stub' && !input.pinEntry)) {
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.operation_hidden.denied',
            fields: { organizationId: callerOrg, operationId, verdict },
        });
    }

    // An accepted ally's officer passes steps 6 and 7 only where the rule says allyOwn; the handler then holds the
    // TARGET to their own org (assertAllyOwnTarget). Host staff and deputies are never held to it. Only while the
    // operation has not concluded: after the close the roster is the record and the payout list, and putting a
    // member back on it, or taking one off, is the host staff's reconciliation alone.
    const allyOwn = rule.allyOwn && op.status !== OperationStatus.Concluded
        && flags.allyOfficer === true && !flags.staff && !flags.deputy;
    if (rule.hostOnly && !hostMember && !allyOwn) {
        throw new SecurityDenial(OPERATION_PHASE_WORDS.hostOnly, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId: callerOrg, operationId, hostOrgId, action },
        });
    }
    if (rule.staffOnly && !(flags.staff || (rule.deputy && flags.deputy) || allyOwn)) {
        throw new SecurityDenial(OPERATION_PHASE_WORDS.staffOnly, {
            auditEvent: 'authz.permission_denied',
            fields: { organizationId: callerOrg, operationId, action },
        });
    }

    const lock = debriefLock(op, input.nowMs ?? Date.now());
    const cls = input.cls ?? rule.cls;
    assertClassAdmits(cls, op, lock, viewer);

    return { operationId, hostOrgId, isJoint, op, flags, hostMember, lock, pinLocked: verdict === 'stub', rule, cls, allyOwn, callerOrg };
}

/**
 * The allyOwn rule's second half (the Operations rework): a caller the guard admitted ONLY as an accepted ally's
 * officer may act on members of their OWN org, never the host's or a third org's. `targetOrg` is the target
 * member's org as the server read it (never a payload field); unknown (null) is refused too. Host staff and
 * deputies (g.allyOwn false) pass untouched. A refusal is a SecurityDenial (one audit record, cross-org).
 */
export function assertAllyOwnTarget(g: Pick<OpWriteContext, 'allyOwn' | 'callerOrg' | 'operationId' | 'hostOrgId'>, targetOrg: string | null | undefined, targetUserId: unknown): void {
    if (!g.allyOwn) return;
    if (!targetOrg || targetOrg !== g.callerOrg) {
        throw new SecurityDenial(OPERATION_PHASE_WORDS.allyOwn, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId: g.callerOrg, operationId: g.operationId, hostOrgId: g.hostOrgId, targetUserId: typeof targetUserId === 'number' ? targetUserId : null },
        });
    }
}

/** A member's org as the server holds it (a live member row), or null — the allyOwn target check reads it. */
export async function memberOrgOf(userId: unknown): Promise<string | null> {
    if (typeof userId !== 'number' || !Number.isInteger(userId) || userId <= 0) return null;
    const { data, error } = await supabase.from('users')
        .select('organization_id')
        .eq('id', userId)
        .is('deleted_at', null)
        .maybeSingle();
    if (error) {
        log.warn('operation guard: a member read failed', { userId, code: error.code });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    return (data as { organization_id?: string } | null)?.organization_id ?? null;
}

/** What the verdict reads of an operation (the guard's row, or the one operation:create is about to write). */
export type SeeingOp = Pick<OpGuardRow, 'id' | 'status' | 'type' | 'ownerId' | 'isSpecial' | 'clearanceLevel' | 'limitingMarkers'>;

/**
 * Can this member open the operation in FULL — not hidden (clearance, markers), not the PIN stub — as
 * the write guard would read them? For a member the staff names: owed work landed on someone who could
 * never open it (an action's assignee) is a badge they can never clear; a seat or a deputy grant on
 * someone the operation stays hidden from is one they can never use.
 *
 * `as` reads them as the write that names them will make them: 'roster' (seated: on the roster) or
 * 'deputy' (named a deputy) — the gate's verdict with that flag (projection.ts memberWouldSee), so a
 * draft and a PIN operation open to them and the clearance and marker rule decides. Without it, their
 * flags are read now (the roster, a live grant). `memberOrg` is the org they are a live member of (an
 * accepted ally's member is seated on the host's operation); the host org by default. A read error
 * throws (fail closed).
 */
export async function memberSeesOperation(
    g: { op: SeeingOp; hostOrgId: string },
    userId: number,
    opts: { as?: 'roster' | 'deputy'; memberOrg?: string; grantingPolicy?: GrantingPolicyMemo } = {},
): Promise<boolean> {
    // As they would read it themselves: their live office grants included (an office's operations:manage is the bypass).
    const member = await resolveActingUser(await getUserById(userId, opts.memberOrg ?? g.hostOrgId, false), { grantingPolicy: opts.grantingPolicy });
    if (!member) return false;
    const viewer = member as unknown as OpGuardViewer;
    const source = {
        id: g.op.id,
        status: g.op.status,
        type: g.op.type as HydratedOperation['type'],
        organizationId: g.hostOrgId,
        ownerId: g.op.ownerId,
        isSpecial: g.op.isSpecial,
        clearanceLevel: g.op.clearanceLevel,
        limitingMarkers: g.op.limitingMarkers,
    };
    if (opts.as) return memberWouldSee(source, viewer, opts.as);
    const [onRoster, liveRunGrant] = await Promise.all([
        isOnRoster(g.op.id, userId),
        hasLiveRunGrant(g.hostOrgId, g.op.id, userId),
    ]);
    const flags = operationViewerFlags({ organizationId: g.hostOrgId, ownerId: g.op.ownerId }, viewer, { onRoster, liveRunGrant });
    return operationVerdict(source, viewer, flags) === 'full';
}
