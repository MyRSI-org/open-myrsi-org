// Foundation 04 — settling an operation to the treasury.
//
// The commander's close marks an op ready (`operations.settle_ready_at`, stamped by the 010 trigger on
// the transition into Concluded). A `finance:manage` holder opens the preview here and presses Settle,
// which writes ONE batch through `finance_settle_operation`: a confirmed deposit of the take, confirmed
// withdrawals for the costs, one pending payout per payee, and no org-cut row. "Paid" is the existing
// `finance:approve_entry` on each payout, at the desk.
//
// Server-internal. Reached only through the `finance:preview_settlement` / `finance:settle_operation`
// handlers (api/actions/finances.ts, `finance:manage`, Finances-gated). Never from an `operation:*`
// handler or lib/db/ops.ts: the op-owner bypass (api/services.ts) passes any `operation:` action for the
// op's creator, and an ESLint import ban keeps this module out of both files. Do NOT re-export it from
// the lib/db.ts barrel either — api/actions/operations.ts imports the barrel.
//
// How a settlement stays exactly what was shown.
//   - the plan is built from inputs read EXACTLY (lib/db/exactReads.ts — a head count, pages checked
//     against it; PostgREST's 1,000-row cap never trims the crew or the cost log) and hashed into a
//     `planVersion`; Settle recomputes it and refuses a changed plan (409 STALE_PREVIEW);
//   - the SQL re-checks the same expectation under its locks (the op row CAS, the crew rows FOR UPDATE,
//     the account) and returns NULL — nothing written — on any difference; a NULL is re-read and worded
//     here, never taken as success;
//   - the plan carries the basis its split was worked out on (041, lib/db/splitBasis.ts: the role weights, the hulls the
//     close recorded, the allowance), so a weight changed after the preview is STALE_PREVIEW, the SQL checks the basis
//     exactly and keeps it, and a basis that could not be read refuses (`basis_unread`); a settled op reads only its own;
//   - the notices and broadcasts run after the money has committed and never undo it.

import { createHash } from 'node:crypto';
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { readExactly, countExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { notify, resolveNotifications } from './notifications.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { moduleOn } from '../modules.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { viewerCanSeeOperation } from '../opVisibility.js';
import { isNotificationSourceId, type ResolvedBy } from '../notificationSpine.js';
import { FINANCE_DESK_LINK, FINANCE_MY_MONEY_LINK } from '../ledger.js';
import {
    buildSettlementPlan, settlementPlanFingerprint, SETTLEMENT_BLOCKER_WORDS, PAYOUTS_OWED_TYPE,
    type SettlementInputs, type SettlementPlan, type SettlementPreview,
} from '../settlementPlan.js';
import { readHeldSeats, readSeatLog } from './opDebrief.js';
import { seatLogVouches } from '../operations/seatTime.js';
import { readSplitBasis, type SeatLogRead } from './splitBasis.js';
import { readGuestLabels, type GuestRef } from './guestLabels.js';
import { orgsWithheldFrom } from './alliances/reads/partners.js';
import { isBalanceCeilingError, balanceCeilingDenial } from './finances.js';
import { guestKeyOf } from './opGuests.js';
import type { GuestLabel } from '../guestLabel.js';

export {
    PAYOUTS_OWED_TYPE, SETTLEMENT_BLOCKERS, SETTLEMENT_BLOCKER_WORDS, buildSettlementPlan,
} from '../settlementPlan.js';
export type {
    SettlementBlocker, SettlementPreview, SettlementPayee, SettlementPayoutLine, SettlementInputs, SettlementPlan,
} from '../settlementPlan.js';

const log = baseLog.child({ module: 'db.settlement' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** More markers than this and the list is incomplete: nobody can be shown to hold them all (fail closed). */
const SETTLE_MARKER_CAP = 200;
/** The most roster rows a settlement reads — well past any real op; over it the read refuses. */
const SETTLE_CREW_CAP = 2000;
/** The most UEC_COST log lines a settlement reads. */
const SETTLE_COST_LOG_CAP = 5000;
/** Allied orgs told about a joint op's change (a handful in practice). */
const SETTLE_ALLY_CAP = 100;

/** The caller, as the settlement reads them. A `User` satisfies it. */
export interface SettlementActor {
    id: number;
    permissions?: string[] | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

interface LoadedSettlement {
    inputs: SettlementInputs;
    isJoint: boolean;
}

// ── Reading the inputs ────────────────────────────────────────────────────────

// One message for "not in this org" and "not yours to see", so neither is an oracle.
const opNotFound = (organizationId: string, actor: SettlementActor) =>
    new SecurityDenial('Operation not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id } });
const opHidden = (organizationId: string, actor: SettlementActor) =>
    new SecurityDenial('Operation not found.', { auditEvent: 'authz.clearance.denied', fields: { organizationId, userId: actor.id } });

/**
 * The Finances and Operations switches, read UNCACHED: the dispatcher's gate is a 5-minute memo, and a
 * settlement is a money write. An unreadable row throws; it is never read as "on".
 */
async function assertModulesOn(organizationId: string): Promise<void> {
    const { data, error } = await supabase.from('organizations')
        .select('features')
        .eq('id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Failed to read the organization's modules" });
    if (!data) throw new Error("Failed to read the organization's modules");
    const raw = data.features;
    const features = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, { enabled?: boolean } | undefined>)
        : {};
    if (!moduleOn(features, 'finances')) throw new Error('Finances is not enabled for this organization.');
    if (!moduleOn(features, 'operations')) throw new Error('Operations is not enabled for this organization.');
}

/**
 * The labels of the crew from other orgs (decision 5), each read in their own org. An org withheld from the officer gets none,
 * nor does a read that failed: the plan's words then name neither person nor org (settlementGuestLabel). A later read with
 * another answer changes the plan's version, so a line never reads other than what was shown. Each org is read on its own, so one
 * org's failed read leaves only its own guests unlabelled.
 */
async function readCrewGuestLabels(organizationId: string, actor: SettlementActor, guests: readonly GuestRef[]): Promise<ReadonlyMap<number, GuestLabel>> {
    if (guests.length === 0) return new Map();
    let withheld: ReadonlySet<string>;
    try {
        withheld = await orgsWithheldFrom(organizationId, actor, guests.map((g) => g.orgId));
    } catch (err) {
        log.warn('settlement: the guests\' orgs could not be read; each reads as an allied guest', { organizationId, err });
        return new Map();
    }
    const byOrg = new Map<string, GuestRef[]>();
    for (const g of guests) if (!withheld.has(g.orgId.toLowerCase())) byOrg.set(g.orgId, [...(byOrg.get(g.orgId) ?? []), g]);
    const out = new Map<number, GuestLabel>();
    for (const [orgId, people] of byOrg) {
        try {
            for (const [userId, label] of await readGuestLabels(organizationId, people)) out.set(userId, label);
        } catch (err) {
            log.warn('settlement: a guest org could not be read; its guests read as allied guests', { organizationId, guestOrgId: orgId, err });
        }
    }
    return out;
}

/**
 * Everything a settlement is computed from, for an op of THIS org that the actor may see. Throws
 * rather than return part of anything.
 */
export async function readSettlementInputs(organizationId: string, operationId: string, actor: SettlementActor): Promise<LoadedSettlement> {
    if (!organizationId) throw new Error('readSettlementInputs: organizationId is required');
    if (!permissionSatisfied(actor.permissions ?? [], 'finance:manage')) {
        throw new SecurityDenial('Settling an operation needs treasury authority.', {
            auditEvent: 'authz.permission_denied',
            fields: { organizationId, userId: actor.id },
        });
    }
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) throw opNotFound(organizationId, actor);
    await assertModulesOn(organizationId);

    const { data: op, error: opErr } = await supabase.from('operations')
        .select('id, status, tracks_uec, total_uec, total_costs, payout_mode, active_start_time, active_end_time, closed_spans, closed_hulls, split_basis, debrief_locks_at, settle_ready_at, settled_at, owner_id, clearance_level, is_joint')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: opErr, message: 'Failed to read the operation' });
    if (!op) throw opNotFound(organizationId, actor);

    // The op's own clearance and marker rule, the same predicate the op reads use. A marker list over
    // the cap is incomplete, and an incomplete list is never checked as if it were whole.
    const { data: markers, error: markerErr } = await supabase.from('operation_limiting_markers')
        .select('marker_id')
        .eq('operation_id', op.id)
        .order('marker_id', { ascending: true })
        .limit(SETTLE_MARKER_CAP + 1);
    handleSupabaseError({ error: markerErr, message: 'Failed to read the operation' });
    const markerRows = markers ?? [];
    const perms = actor.permissions ?? [];
    const mayView = permissionSatisfied(perms, 'operations:view') || permissionSatisfied(perms, 'operations:manage');
    const visible = mayView && markerRows.length <= SETTLE_MARKER_CAP && viewerCanSeeOperation(
        { ownerId: op.owner_id ?? undefined, clearanceLevel: op.clearance_level, limitingMarkers: markerRows.map((m) => ({ id: m.marker_id })) },
        { id: actor.id, permissions: perms, clearanceLevel: actor.clearanceLevel, limitingMarkers: actor.limitingMarkers },
    );
    if (!visible) throw opHidden(organizationId, actor);

    const crew = await readExactly<{ user_id: number; joined_at: string; payout_share_percent: number | null; rsvp_status: string | null; payout_paid_at: string | null }>(
        "the operation's crew", SETTLE_CREW_CAP,
        () => supabase.from('operation_participants')
            .select('user_id', { count: 'exact', head: true })
            .eq('operation_id', op.id),
        (from, to) => supabase.from('operation_participants')
            .select('user_id, joined_at, payout_share_percent, rsvp_status, payout_paid_at')
            .eq('operation_id', op.id)
            .order('user_id', { ascending: true })
            .range(from, to),
    );
    const costLog = await readExactly<{ id: number; uec_amount: number | null; cost_category: string | null }>(
        "the operation's cost log", SETTLE_COST_LOG_CAP,
        () => supabase.from('operation_log_entries')
            .select('id', { count: 'exact', head: true })
            .eq('operation_id', op.id)
            .eq('entry_type', 'UEC_COST'),
        (from, to) => supabase.from('operation_log_entries')
            .select('id, uec_amount, cost_category')
            .eq('operation_id', op.id)
            .eq('entry_type', 'UEC_COST')
            .order('id', { ascending: true })
            .range(from, to),
    );

    // The crew's user rows. A joint op's roster holds allied guests, so this read is not org-scoped by
    // design: it takes only the name, the org (member or guest) and whether the member has left. A guest's name stops here:
    // the plan, the preview and the ledger line have their label (decision 5).
    const users = new Map<number, { name: string; organization_id: string | null; deleted_at: string | null }>();
    for (const chunk of chunksOf([...new Set(crew.map((c) => c.user_id))], IN_LIST_CHUNK)) {
        const { data, error } = await supabase.from('users')
            .select('id, name, organization_id, deleted_at')
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        handleSupabaseError({ error, message: "Failed to read the operation's crew" });
        for (const u of data ?? []) users.set(u.id, { name: u.organization_id === organizationId ? u.name : '', organization_id: u.organization_id, deleted_at: u.deleted_at });
    }
    const guestLabels = await readCrewGuestLabels(organizationId, actor, [...users]
        .flatMap(([userId, u]) => (u.organization_id && u.organization_id !== organizationId ? [{ userId, orgId: u.organization_id }] : [])));
    // The rework: who ever sat, from the seat log — display only (the preview's "No seat"); the split never reads it.
    // Only where the log VOUCHES for the seats, by the debrief's own rule (seatLogVouches, and a lock stamped at a
    // close under 015). A read that fails, or a log that does not vouch, leaves it unknown (never "no seat"). The same
    // read gives an unsettled By role weight split its seat roles (041): there a failed read is `unread`.
    let seated: Set<number> | null = null;
    let seats: SeatLogRead | null | undefined;
    const rolesNeeded = op.payout_mode === 'role' && op.settled_at === null;
    if (op.debrief_locks_at || rolesNeeded) {
        try {
            const [events, holds] = await Promise.all([readSeatLog(organizationId, op.id), readHeldSeats(op.id)]);
            seats = { events, holds };
            const startMs = op.active_start_time ? Date.parse(op.active_start_time) : NaN;
            if (op.debrief_locks_at && seatLogVouches(events, holds, startMs)) {
                seated = new Set(events.filter((e) => e.kind === 'claim' && e.userId !== null).map((e) => Number(e.userId)));
            }
        } catch (err) {
            seats = null;
            log.warn('settlement preview: the seat log could not be read; "No seat" withheld', { organizationId, operationId: op.id, err });
        }
    }
    // 041: what the split is worked out on. A settled op reads only the basis it kept; an unsettled one the org's
    // settings, the seat roles and the hulls the close recorded (lib/db/splitBasis.ts).
    const basis = await readSplitBasis(organizationId, {
        id: op.id,
        status: op.status,
        payoutMode: op.payout_mode,
        settledAt: op.settled_at,
        splitBasis: op.split_basis,
        closedHulls: op.closed_hulls,
        activeStartTime: op.active_start_time,
        activeEndTime: op.active_end_time,
        closedSpans: op.closed_spans,
        debriefLocksAt: op.debrief_locks_at,
    }, crew.map((c) => c.user_id), seats);
    const participants = crew.map((c) => {
        const u = users.get(c.user_id);
        if (!u) throw new Error("Failed to read the operation's crew");
        return {
            seated: seated === null ? null : seated.has(c.user_id),
            userId: c.user_id,
            joinedAt: c.joined_at,
            sharePercent: c.payout_share_percent,
            rsvpStatus: c.rsvp_status,
            paidAt: c.payout_paid_at,
            name: u.name,
            organizationId: u.organization_id,
            deletedAt: u.deleted_at,
            guest: guestLabels.get(c.user_id) ?? null,
        };
    });

    return {
        isJoint: op.is_joint === true,
        inputs: {
            organizationId,
            op: {
                id: op.id,
                status: op.status,
                tracksUec: op.tracks_uec,
                totalUec: op.total_uec,
                totalCosts: op.total_costs,
                payoutMode: op.payout_mode,
                activeStartTime: op.active_start_time,
                activeEndTime: op.active_end_time,
                closedSpans: op.closed_spans,
                settleReadyAt: op.settle_ready_at,
                settledAt: op.settled_at,
            },
            participants,
            costLog: costLog.map((l) => ({ category: l.cost_category, amount: l.uec_amount })),
            basis,
            nowMs: Date.now(),
        },
    };
}

/** The server-side version of a plan: a hash of its expectation and every row it would write. */
function planVersionOf(plan: SettlementPlan): string {
    return 's1.' + createHash('sha256').update(settlementPlanFingerprint(plan)).digest('hex').slice(0, 40);
}

interface SettleAccount { id: number; name: string; balance: number }

/** The account to pay from: in this org (else a cross-org denial) and active. */
async function readAccount(organizationId: string, accountId: number): Promise<SettleAccount> {
    if (!Number.isSafeInteger(accountId) || accountId <= 0) throw new Error('Choose an account to pay from.');
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, name, balance_cached, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the account' });
    if (!data) {
        throw new SecurityDenial('Treasury account does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, accountId },
        });
    }
    if (data.is_active !== true) {
        throw new RenderableDenial('That account is archived. Choose an active account.', {
            auditEvent: 'authz.finance.settle_account_refused',
            outcome: 'refused',
            clientCode: 'ACCOUNT_INACTIVE',
            httpStatus: 409,
            fields: { organizationId, accountId },
        });
    }
    return { id: data.id, name: data.name, balance: data.balance_cached };
}

/** A blocked plan refuses in words: ALREADY_SETTLED for a settled op, SETTLE_BLOCKED (the first blocker's words) otherwise. */
function refuseIfBlocked(plan: SettlementPlan, organizationId: string, actor: SettlementActor): void {
    if (plan.blockers.length === 0) return;
    const fields = { organizationId, userId: actor.id, operationId: plan.operationId };
    if (plan.blockers.includes('settled')) {
        throw new RenderableDenial(SETTLEMENT_BLOCKER_WORDS.settled, {
            auditEvent: 'authz.finance.already_settled_refused',
            outcome: 'refused',
            clientCode: 'ALREADY_SETTLED',
            httpStatus: 409,
            fields,
        });
    }
    throw new RenderableDenial(SETTLEMENT_BLOCKER_WORDS[plan.blockers[0]], {
        auditEvent: 'authz.finance.settle_blocked_refused',
        outcome: 'refused',
        clientCode: 'SETTLE_BLOCKED',
        httpStatus: 409,
        fields,
        data: { blockers: plan.blockers },
    });
}

const stalePreview = (organizationId: string, actor: SettlementActor, operationId: string) =>
    new RenderableDenial('The numbers changed since you opened this. Review them again.', {
        auditEvent: 'authz.finance.settle_stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_PREVIEW',
        httpStatus: 409,
        fields: { organizationId, userId: actor.id, operationId },
    });

// ── The preview ───────────────────────────────────────────────────────────────

/**
 * What settling this op would write, with the account's held figure before and after when an account
 * is named. A blocked op still previews (the blockers say why); only a missing permission, an op the
 * viewer cannot see, a switched-off module or an account outside the org refuse.
 */
export async function getSettlementPreview(
    organizationId: string,
    operationId: string,
    accountId: number | null,
    viewer: SettlementActor,
): Promise<SettlementPreview> {
    if (!organizationId) throw new Error('getSettlementPreview: organizationId is required');
    const { inputs } = await readSettlementInputs(organizationId, operationId, viewer);
    const plan = buildSettlementPlan(inputs);
    const account = accountId == null ? null : await readAccount(organizationId, accountId);
    // An allied guest's payout line is their label only (decision 5) under their guest key on this operation, never their user
    // id. The plan's version is still worked out on the plan itself, and a settle builds its own plan again, so nothing the
    // preview answers is read back.
    const guests = new Set(inputs.participants.filter((p) => p.organizationId !== organizationId).map((p) => p.userId));
    const keyed = <L extends { userId: number }>(line: L): L => (guests.has(line.userId) ? { ...line, userId: guestKeyOf(plan.operationId, line.userId) } : line);
    return {
        operationId: plan.operationId,
        readyAt: plan.readyAt,
        settledAt: plan.settledAt,
        earned: plan.earned,
        costTotal: plan.costTotal,
        pool: plan.pool,
        costs: plan.costs,
        payouts: plan.payouts.map(keyed),
        unpaid: plan.unpaid.map(keyed),
        payoutTotal: plan.payoutTotal,
        orgKeeps: plan.orgKeeps,
        entryCount: plan.entryCount,
        allowancePercent: plan.allowancePercent,
        account: account === null ? null : {
            id: account.id,
            name: account.name,
            heldBefore: account.balance,
            heldAfter: account.balance + plan.earned - plan.costTotal,
        },
        blockers: plan.blockers,
        planVersion: planVersionOf(plan),
    };
}

// ── The write ─────────────────────────────────────────────────────────────────

/**
 * Settle the op onto `accountId`, exactly as previewed at `planVersion`. One batch or nothing. Returns
 * the batch's group id (the `transfer_group_id` on every row it wrote).
 */
export async function settleOperation(
    organizationId: string,
    operationId: string,
    accountId: number,
    planVersion: string,
    actor: SettlementActor,
): Promise<{ groupId: string }> {
    if (!organizationId) throw new Error('settleOperation: organizationId is required');
    const { inputs, isJoint } = await readSettlementInputs(organizationId, operationId, actor);
    const plan = buildSettlementPlan(inputs);
    refuseIfBlocked(plan, organizationId, actor);
    if (typeof planVersion !== 'string' || planVersion !== planVersionOf(plan)) throw stalePreview(organizationId, actor, plan.operationId);
    await readAccount(organizationId, accountId);

    const { data, error } = await supabase.rpc('finance_settle_operation', {
        p_org: organizationId,
        p_operation: plan.operationId,
        p_actor: actor.id,
        p_account: accountId,
        p_expect: plan.expect,
        p_costs: plan.rpcCosts,
        p_payouts: plan.rpcPayouts,
    });
    // 063's ceiling: the batch rolls back whole (one batch or nothing).
    if (isBalanceCeilingError(error)) throw balanceCeilingDenial({ organizationId, operationId: plan.operationId, accountId });
    handleSupabaseError({ error, message: 'Failed to settle the operation' });
    const groupId = typeof data === 'string' && UUID_RE.test(data) ? data : null;
    if (groupId === null) return explainRefusal(organizationId, plan.operationId, accountId, planVersion, actor);

    log.info('operation settled', {
        organizationId, operationId: plan.operationId, accountId, groupId, userId: actor.id,
        rows: plan.entryCount, payouts: plan.payouts.length,
    });
    await clearHandMarks(organizationId, plan.operationId, inputs.participants, actor.id);
    await announceSettlement(organizationId, plan, accountId, groupId, isJoint);
    return { groupId };
}

/** The operation log's line for the hand marks a settlement cleared (a count, no names and no amounts). */
export const HAND_MARKS_CLEARED_WORDS = (n: number): string => (n === 1
    ? 'One payout was marked paid by hand before settling. The treasury desk marks it paid from now.'
    : `${n} payouts were marked paid by hand before settling. The treasury desk marks them paid from now.`);

/**
 * The paid marks staff set by hand while Finances was off (operation:set_payout_paid) lose their time once the operation
 * settles, so from then payout_paid_at is the ledger's mirror alone: the desk's approve stamps it and a reversal clears
 * it, never a hand stamp reading Paid while the desk's payout still waits. Who set the mark stays (`payout_paid_by` with
 * no `payout_paid_at`: paid by hand before settling), so the desk's row and the debrief's line say so and nobody pays that
 * member again in game (`markPaidByHand` in lib/db/finances.ts). The desk's approve then writes both columns. Each row is
 * cleared only while it still holds the stamp the settlement read (an approve landing in between keeps its own), and the
 * operation's log keeps one line with the count. After the batch committed, so a failed clear is logged and never reported
 * as a failed settlement.
 */
async function clearHandMarks(
    organizationId: string,
    operationId: string,
    participants: readonly { userId: number; paidAt: string | null }[],
    actorId: number,
): Promise<void> {
    let cleared = 0;
    for (const p of participants) {
        if (p.paidAt === null) continue;
        const { data, error } = await supabase.from('operation_participants')
            .update({ payout_paid_at: null })
            .eq('operation_id', operationId)
            .eq('user_id', p.userId)
            .eq('payout_paid_at', p.paidAt)
            .select('user_id');
        if (error) {
            log.warn('settlement: a hand mark was not cleared', { organizationId, operationId, userId: p.userId, code: error.code });
            continue;
        }
        cleared += Array.isArray(data) ? data.length : 0;
    }
    if (cleared === 0) return;
    const { error } = await supabase.from('operation_log_entries').insert({
        operation_id: operationId, entry_type: 'SETTLEMENT', log_entry: HAND_MARKS_CLEARED_WORDS(cleared), author_id: actorId,
    });
    if (error) log.warn('settlement: the hand marks line was not logged', { organizationId, operationId, cleared, code: error.code });
}

/**
 * The SQL wrote nothing. Read again and say why — somebody settled it first, the numbers moved, the
 * account was archived — and never report success. What cannot be named gets the plain refusal.
 */
async function explainRefusal(
    organizationId: string,
    operationId: string,
    accountId: number,
    planVersion: string,
    actor: SettlementActor,
): Promise<never> {
    const { inputs } = await readSettlementInputs(organizationId, operationId, actor);
    const plan = buildSettlementPlan(inputs);
    refuseIfBlocked(plan, organizationId, actor);
    if (planVersionOf(plan) !== planVersion) throw stalePreview(organizationId, actor, operationId);
    await readAccount(organizationId, accountId);
    log.warn('settlement refused by the database with no reason found', { organizationId, operationId, accountId, userId: actor.id });
    throw new RenderableDenial("The settlement couldn't be written. Nothing was recorded.", {
        auditEvent: 'authz.finance.settle_refused',
        outcome: 'refused',
        clientCode: 'SETTLE_REFUSED',
        httpStatus: 409,
        fields: { organizationId, userId: actor.id, operationId },
    });
}

const formatAuec = (n: number): string => n.toLocaleString('en-US');
const formatShare = (n: number): string => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

/** `operation_update` to the host, and to every allied org on a joint op (id only). */
async function broadcastSettledOperation(organizationId: string, operationId: string, isJoint: boolean): Promise<void> {
    await broadcastToOrg(organizationId, 'operation_update', { operationId });
    if (!isJoint) return;
    const { data, error } = await supabase.from('operation_allied_orgs')
        .select('organization_id')
        .eq('operation_id', operationId)
        .order('id', { ascending: true })
        .limit(SETTLE_ALLY_CAP);
    if (error) {
        log.warn('settlement: allied orgs not told', { organizationId, operationId, err: error });
        return;
    }
    for (const ally of data ?? []) {
        if (ally.organization_id !== organizationId) await broadcastToOrg(ally.organization_id, 'operation_update', { operationId });
    }
}

/**
 * After the money has committed: the id-only signals, the owed-work row for the desk, and each live
 * payee's own figure. Every step is best-effort and logged — none of it can undo the settlement.
 */
async function announceSettlement(organizationId: string, plan: SettlementPlan, accountId: number, groupId: string, isJoint: boolean): Promise<void> {
    const operationId = plan.operationId;
    try {
        await broadcastToOrg(organizationId, 'finances:ledger_update', { groupId });
        await broadcastToOrg(organizationId, 'finances:account_update', { accountId });
        await broadcastSettledOperation(organizationId, operationId, isJoint);
    } catch (err) {
        log.error('settlement broadcast failed', { organizationId, operationId, groupId, err });
    }

    // Owed work, only when there is a payout to mark: an action nothing resolves is a permanent
    // badge. The settler is not excluded — if they can approve, they are one of the people who can do
    // it. Generic body: no amounts, no op name (op names are clearance-gated).
    if (plan.payouts.length > 0) {
        try {
            await notify({
                organizationId,
                to: { permission: 'finance:approve' },
                kind: 'action',
                category: 'work',
                source: 'operation',
                sourceId: operationId,
                type: PAYOUTS_OWED_TYPE,
                title: 'Operation payouts waiting',
                body: "A settled operation's payouts are waiting on the treasury desk.",
                // Owed work opens the desk.
                link: FINANCE_DESK_LINK,
            });
            // The payouts were on the desk from the moment the batch committed, before this row
            // existed. If the desk cleared them in that gap, their last resolve found nothing to
            // resolve — so count again now that the row is written, or it would be owed for ever.
            await resolvePayoutsOwedIfDone(organizationId, operationId, { by: 'system', reason: 'completed' });
        } catch (err) {
            log.error('settlement: payouts-owed notice failed', { organizationId, operationId, groupId, err });
        }
    }

    // Each live member payee hears their own figure and share. A departed member and an allied guest are
    // not told here: neither has an inbox in this org.
    const told = plan.payouts.filter((p) => p.payee === 'member');
    if (told.length > 0) {
        const byUser = new Map(told.map((p) => [p.userId, p]));
        const title = 'An operation was settled';
        try {
            await notify({
                organizationId,
                to: { users: told.map((p) => p.userId) },
                kind: 'fyi',
                category: 'about_me',
                source: 'operation',
                sourceId: operationId,
                type: 'finance_settled',
                title,
                // The payee's own money opens their record — a member without finance:view cannot open the treasury.
                link: FINANCE_MY_MONEY_LINK,
                perRecipient: (profile) => {
                    const mine = byUser.get(profile.userId);
                    return mine
                        ? { title, body: `Your share: ${formatAuec(mine.amount)} aUEC (${formatShare(mine.sharePercent)}).` }
                        : { title };
                },
            });
        } catch (err) {
            log.error('settlement: payee notices failed', { organizationId, operationId, groupId, err });
        }
    }
}

// ── The owed-work pair ────────────────────────────────────────────────────────

/**
 * Called by the desk's approve AND reject handlers after a settlement payout moves (after their own
 * commit). When the op has no pending payout left — an exact count, by the batch's source pair, so it
 * still works after the op is purged — the payouts-owed action resolves for everybody. Idempotent: the
 * last committer always counts 0, and a second resolve matches no open row.
 */
export async function resolvePayoutsOwedIfDone(organizationId: string, operationId: string, resolvedBy: ResolvedBy): Promise<void> {
    if (!organizationId) throw new Error('resolvePayoutsOwedIfDone: organizationId is required');
    if (!isNotificationSourceId(operationId)) throw new Error('resolvePayoutsOwedIfDone: a settled operation id is required');
    const pending = await countExactly("the operation's pending payouts",
        () => supabase.from('treasury_ledger_entries')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('entry_type', 'payout')
            .eq('source', 'operation')
            .eq('source_id', operationId)
            .eq('status', 'pending'));
    if (pending > 0) return;
    await resolveNotifications({
        organizationId,
        source: 'operation',
        sourceId: operationId,
        resolvedBy,
        scope: 'group',
        types: [PAYOUTS_OWED_TYPE],
    });
}
