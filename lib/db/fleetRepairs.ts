/**
 * Repairs on the server.
 *
 * Who may is lib/fleet/claim.ts's (mayRaiseRepair, mayTakeRepair, mayAssignRepair, mayWorkRepair, mayWithdrawRepair);
 * the shape is lib/fleet/repairs.ts's (039's CHECKs). Every writer: the org is required (fail closed); the repair is read IN
 * THIS ORG first and its hull through loadHullForWrite, so another org's repair, a malformed id, or a repair on a hull the
 * actor may not address is the ONE "Ship not found." (a SecurityDenial, no oracle); every client-supplied id (the assignee,
 * the stock) is asserted before it is used; every state change is a compare-and-set on `version` (and the state it left),
 * a loser told in words (STALE); a notice never fails its act and the actor is never told of their own act.
 *
 *   raiseRepair        the owner, fleet staff on a shared hull, or the open issued loan's borrower (1k); one live job a
 *                      hull (REPAIR_OPEN); a Flyable hull becomes Needs work; the operation it last flew names it only when that ended in the last
 *                      7 days. Owes `fleet_repair` to fleet staff, the raiser left out, on a hull staff may open. takeRepair the owner or fleet
 *                      staff: open → in hand, theirs; the hull In repair. assignRepair fleet staff: the assignee a current member of this org who
 *                      keeps a hangar, never a Client by the system Client ROLE ID, who may open the ship's page (mayOpenHull); open or in hand →
 *                      in hand, theirs; the assignee told (fleet_repair_assigned). updateRepair the assignee, the owner or staff, in hand: the
 *                      fault, the estimate, the cost, ready by, on the version the client read (STALE otherwise). askRepairParts the same, through
 *                      Logistics' own member withdrawal request (createWithdrawalRequest and its owed row), warehouse:request asserted for the
 *                      actor and Warehouse on (the dispatcher's feature gate is by namespace, and this is fleet:), the stock asserted in-org by
 *                      that writer; linked to the repair. closeRepair the assignee, the owner or staff: in hand → closed on the version read; the
 *                      hull Flyable (never over Destroyed). The charge runs after this state change. withdrawRepair the owner or staff, or the
 *                      raiser while they may still raise (a borrower only while the loan is open): open or in hand → withdrawn; the hull Flyable.
 *                      withdrawRepairBeforeRemoval retire and remove withdraw the live job first, failing closed (system:withdrawn).
 *                      returnGoneAssigneeRepairs a gone assignee's jobs go back to open, the staff row owed again (fleetGone.ts).
 */
import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { userHoldsPermission } from './permissionHolders.js';
import { readExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { oweWithdrawal } from './warehouseOwed.js';
import {
    loadHullForWrite, hullFactsOf, fleetManages, requireClientRoleId, fleetRefusal, readOpenLoan, readHull, borrowerFactsOf,
    mayOpenHull, reachableByOthers, hullIdOf, HULL_NOT_FOUND, FLEET_READ_MAX, type HullRow,
} from './fleetFilters.js';
import { recordHullEvents } from './fleetHistory.js';
import { oweRepair, resolveRepairOwed, notifyRepairAssigned, notifyHullChanged, hullLabelOf } from './fleetNotices.js';
import {
    mayRaiseRepair, mayTakeRepair, mayAssignRepair, mayWorkRepair, mayWithdrawRepair, mayReportOrMove, type FleetViewer, type HullFacts,
} from '../fleet/claim.js';
import { CONDITION_WORDS, conditionOf, isArchivedRow, lentOf, mirrorStatus, storedOf, type HullCondition } from '../fleet/condition.js';
import { LIVE_REPAIR_STATES, repairFaultOf, repairMoneyOf, repairReportOf } from '../fleet/repairs.js';
import { REPAIR_LINE_LABELS } from '../fleet/history.js';
import type { FleetRepairRow } from '../fleet/rows.js';

const log = baseLog.child({ module: 'db.fleetRepairs' });

/** The actor: the dispatcher's user (id and permissions), never a payload field. */
export type RepairActor = FleetViewer;

/** Every fleet_repairs column a repair writer or reader uses. */
export const REPAIR_COLS = 'id, user_ship_id, loan_id, operation_id, raised_by, raised_at, report, names_user_id, state, assignee_user_id, assigned_by, assigned_at, fault, estimate, cost, ready_by, account_id, parts_request_id, closed_at, closed_by, charge_posted_at, version';
export type RepairRow = Omit<FleetRepairRow, 'organization_id'>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
/** Reading 6: a repair names the operation the hull last flew only when that ended in the last 7 days. */
const LAST_FLOWN_DAYS = 7;
/** One parts ask: the warehouse's own bound on a quantity is "positive"; this is the repair's. */
const PARTS_QUANTITY_MAX = 1_000_000;
/** The withdrawal's note: generic (warehouse managers read it), never the hull's name or owner. */
const PARTS_NOTE = 'Parts for a fleet repair.';
const RETIRED = 'That ship is retired.';
const MEMBER_NOT_FOUND = 'Member not found.';
const STOCK_NOT_FOUND = 'Stock does not belong to this organization.';
const WHO_RAISES = 'Only its owner, its borrower or fleet staff can report damage.';
const WHO_ACTS = 'Only its owner or fleet staff can do that.';
const WHO_ASSIGNS = 'Only fleet staff can give a repair job to someone.';

function emit(organizationId: string, userShipId: number): void {
    void broadcastToOrg(organizationId, 'fleet_update', { userShipId });
}

const denied = (organizationId: string, words: string, fields: Record<string, unknown>): SecurityDenial =>
    new SecurityDenial(words, { auditEvent: 'authz.ownership.denied', fields: { organizationId, ...fields } });

// ── The repair by id, and its hull ────────────────────────────────────────────────────────────────────────────

/** A repair of THIS org, or the ONE "Ship not found." (another org's id, a malformed one, none). */
export async function assertRepairInOrg(organizationId: string, actor: { id: number }, raw: unknown): Promise<RepairRow> {
    if (!organizationId) throw new Error('assertRepairInOrg: organizationId is required');
    const id = typeof raw === 'string' && UUID_RE.test(raw) ? raw.toLowerCase() : null;
    let repair: RepairRow | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('fleet_repairs').select(REPAIR_COLS).eq('id', id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the repair. Try again." });
        repair = (data as unknown as RepairRow | null) ?? null;
    }
    if (!repair) throw new SecurityDenial(HULL_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id } });
    return repair;
}

export interface RepairInHand { repair: RepairRow; row: HullRow; facts: HullFacts; manage: boolean; fields: { userId: number; userShipId: number } }

/**
 * The repair and the hull it is on, as this actor may address it (a hull they may not: the ONE 404). Exported for the
 * charge's writers (fleetMoney.ts), which address a repair by the same rule.
 */
export async function repairToAct(organizationId: string, actor: RepairActor, rawRepairId: unknown): Promise<RepairInHand> {
    const repair = await assertRepairInOrg(organizationId, actor, rawRepairId);
    const row = await loadHullForWrite(organizationId, actor, repair.user_ship_id);
    return { repair, row, facts: hullFactsOf(row), manage: fleetManages(actor), fields: { userId: actor.id, userShipId: row.id } };
}

/** A repair that is not live is ended; one still open has nobody doing it yet. */
function assertInHand(organizationId: string, repair: RepairRow, fields: Record<string, unknown>): void {
    if (repair.state === 'closed' || repair.state === 'withdrawn') throw fleetRefusal(organizationId, 'REPAIR_ENDED', fields);
    if (repair.state !== 'in_hand') throw fleetRefusal(organizationId, 'REPAIR_NOT_IN_HAND', fields);
}

/** The version the client read, or STALE (a missing or malformed one included: it must re-read). */
function assertVersion(organizationId: string, repair: RepairRow, raw: unknown, fields: Record<string, unknown>): void {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw !== repair.version) throw fleetRefusal(organizationId, 'STALE', fields);
}

/** The state change, claim-first: on the version read and the states it may leave; the loser is told (STALE). */
async function claimRepair(organizationId: string, repair: RepairRow, from: readonly string[], patch: Record<string, unknown>, fields: Record<string, unknown>): Promise<RepairRow> {
    const { data, error } = await supabase.from('fleet_repairs').update({ ...patch, version: repair.version + 1 })
        .eq('id', repair.id).eq('organization_id', organizationId).eq('version', repair.version).in('state', [...from])
        .select(REPAIR_COLS);
    handleSupabaseError({ error, message: "Couldn't save the repair. Try again." });
    const rows = (data ?? []) as unknown as RepairRow[];
    if (rows.length === 0) throw fleetRefusal(organizationId, 'STALE', fields);
    return rows[0];
}

/**
 * The hull's condition moved by a repair act, only from the conditions named (never over Destroyed, never on a retired
 * hull), with the mirrored status: a compare-and-set on `updated_at`, read again once if it lost. A signed history line.
 * Best-effort: the repair's own change already stands, so a failure is logged and answered false.
 */
async function moveCondition(organizationId: string, userShipId: number, from: readonly HullCondition[], to: HullCondition, actorId: number | null): Promise<boolean> {
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const row = await readHull(organizationId, userShipId);
            if (!row || isArchivedRow(row)) return false;
            const before = conditionOf(row);
            if (before === to || !from.includes(before)) return false;
            const status = mirrorStatus({ archived: false, lentOut: lentOf(row), condition: to, inStorage: storedOf(row) });
            let q = supabase.from('user_ships').update({ condition: to, status }).eq('id', row.id).eq('organization_id', organizationId).is('archived_at', null);
            q = row.updated_at ? q.eq('updated_at', row.updated_at) : q;
            const { data, error } = await q.select('id');
            if (error) throw error;
            if (Array.isArray(data) && data.length > 0) {
                void recordHullEvents(organizationId, [{ userShipId, kind: 'condition', from: CONDITION_WORDS[before], to: CONDITION_WORDS[to], actorId }]);
                return true;
            }
        }
        log.warn('repair: the hull changed twice while its condition was set; left as it is', { organizationId });
        return false;
    } catch (e) {
        log.warn('repair: the hull condition was not set', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return false;
    }
}

const repairLine = (organizationId: string, userShipId: number, label: string, actorId: number | null): void => {
    void recordHullEvents(organizationId, [{ userShipId, kind: 'repair', from: null, to: label, actorId }]);
};

/** Someone else reported damage on, or repaired, a member's hull: its owner told. */
function tellOwner(organizationId: string, row: HullRow, actor: { id: number }, change: 'repair_raised' | 'repaired'): void {
    if (row.org_owned || row.user_id === actor.id) return;
    void notifyHullChanged(organizationId, { ownerId: row.user_id, userShipId: row.id, hullLabel: hullLabelOf(row), change });
}

// ── Raise ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Reading 6: the operation this hull last flew (its booking held or released, ending in the last 7 days, the operation
 * this org's), or null. Best-effort: a failed read names none (the record keeps the report).
 */
async function lastFlownOperation(organizationId: string, userShipId: number, nowMs: number): Promise<string | null> {
    try {
        const { data, error } = await supabase.from('fleet_bookings').select('holder_id, ends_at')
            .eq('organization_id', organizationId).eq('user_ship_id', userShipId).eq('holder_kind', 'operation').in('state', ['held', 'released'])
            .gte('ends_at', new Date(nowMs - LAST_FLOWN_DAYS * DAY_MS).toISOString()).lte('ends_at', new Date(nowMs).toISOString())
            .order('ends_at', { ascending: false }).limit(1);
        if (error) throw error;
        const opId = ((data ?? []) as Array<{ holder_id: string | null }>)[0]?.holder_id ?? null;
        if (!opId || !UUID_RE.test(opId)) return null;
        const { data: op, error: opErr } = await supabase.from('operations').select('id').eq('id', opId).eq('organization_id', organizationId).maybeSingle();
        if (opErr) throw opErr;
        return op ? opId.toLowerCase() : null;
    } catch (e) {
        log.warn('repair: the last operation flown was not read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return null;
    }
}

export interface WriteRepairInput {
    row: HullRow;
    raisedBy: number;
    report: string;
    loanId: string | null;
    namesUserId: number | null;
    operationId: string | null;
}

/**
 * The one writer of a new repair: one live job a hull (REPAIR_OPEN in words, the partial UNIQUE a race's refusal), its
 * "Repair raised" line, and the owed `fleet_repair` row to fleet staff, the raiser left out, on a hull staff may open
 * (reachableByOthers: a member's Private hull owes it to nobody). Returns its id.
 */
export async function writeRepair(organizationId: string, p: WriteRepairInput): Promise<string> {
    if (!organizationId) throw new Error('writeRepair: organizationId is required');
    const fields = { userId: p.raisedBy, userShipId: p.row.id };
    const { count, error: liveErr } = await supabase.from('fleet_repairs').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('user_ship_id', p.row.id).in('state', [...LIVE_REPAIR_STATES]);
    handleSupabaseError({ error: liveErr, message: "Couldn't read the ship's repairs. Try again." });
    if ((count ?? 0) > 0) throw fleetRefusal(organizationId, 'REPAIR_OPEN', fields);
    const { data, error } = await supabase.from('fleet_repairs').insert({
        organization_id: organizationId, user_ship_id: p.row.id, loan_id: p.loanId, operation_id: p.operationId, raised_by: p.raisedBy,
        report: p.report, names_user_id: p.namesUserId, state: 'open',
    }).select('id');
    if ((error as { code?: string } | null)?.code === '23505') throw fleetRefusal(organizationId, 'REPAIR_OPEN', fields);
    handleSupabaseError({ error, message: "Couldn't raise the repair. Try again." });
    const repairId = String(((data ?? []) as Array<{ id: string }>)[0]?.id ?? '');
    if (!UUID_RE.test(repairId)) throw new Error("Couldn't raise the repair. Try again.");
    await assertStillReachable(organizationId, p, repairId);
    repairLine(organizationId, p.row.id, REPAIR_LINE_LABELS.raised, p.raisedBy);
    if (reachableByOthers(p.row)) {
        await oweRepair(organizationId, { repairId, userShipId: p.row.id, hullLabel: p.row.org_owned ? hullLabelOf(p.row) : null, excludeUserIds: [p.raisedBy] });
    }
    return repairId;
}

/**
 * The Private lock, held: a member's hull raised on by anyone but its owner has its rung read again after the insert. Made
 * Private meanwhile (setClaimLevel's check ran before this insert), it is the ONE "Ship not found." to them: the repair is
 * taken back (withdrawn on its state, nothing owed, no line written). setClaimLevel reads the repairs again after its own
 * write, so of a raise and a Private at once at least one sees the other. A rung that cannot be read takes it back too.
 */
async function assertStillReachable(organizationId: string, p: WriteRepairInput, repairId: string): Promise<void> {
    if (p.row.org_owned || p.row.user_id === p.raisedBy) return;
    let now: HullRow | null = null;
    let unread = false;
    try { now = await readHull(organizationId, p.row.id); } catch { unread = true; }
    if (!unread && now && reachableByOthers(now)) return;
    const { error } = await supabase.from('fleet_repairs').update({ state: 'withdrawn', closed_at: new Date().toISOString(), version: 1 })
        .eq('id', repairId).eq('organization_id', organizationId).eq('state', 'open').eq('version', 0);
    if (error) log.error('a repair raised on a hull made Private meanwhile was not taken back', { organizationId, code: (error as { code?: string }).code ?? null });
    if (unread) throw new Error("Couldn't raise the repair. Try again.");
    throw new SecurityDenial(HULL_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: p.raisedBy, userShipId: p.row.id } });
}

export async function raiseRepair(input: { organizationId: string; actor: RepairActor; userShipId: unknown; report: unknown; nowMs?: number }): Promise<{ repairId: string }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('raiseRepair: organizationId is required');
    const row = await loadHullForWrite(organizationId, actor, input.userShipId);
    const manage = fleetManages(actor);
    const fields = { userId: actor.id, userShipId: row.id };
    const loan = await readOpenLoan(organizationId, row.id);
    let facts = hullFactsOf(row);
    // The borrower is read only for someone who is neither the owner nor staff (the ladder's own facts).
    if (!mayReportOrMove(facts, actor, manage)) facts = { ...facts, borrower: await borrowerFactsOf(organizationId, loan, await requireClientRoleId(organizationId)) };
    if (!mayRaiseRepair({ ...facts, archived: false }, actor, manage)) throw denied(organizationId, WHO_RAISES, fields);
    if (facts.archived) throw new Error(RETIRED);
    if (conditionOf(row) === 'destroyed') throw fleetRefusal(organizationId, 'HULL_DESTROYED', fields);
    const report = repairReportOf(input.report);
    if (report === null) throw fleetRefusal(organizationId, 'REPAIR_REPORT', fields);
    const operationId = await lastFlownOperation(organizationId, row.id, input.nowMs ?? Date.now());
    const repairId = await writeRepair(organizationId, {
        row, raisedBy: actor.id, report, loanId: loan?.id ?? null,
        // The open issued loan's member borrower is the one the report names (a carried loan names nobody).
        namesUserId: loan?.source === 'issued' ? loan.borrower_user_id : null,
        operationId,
    });
    await moveCondition(organizationId, row.id, ['flyable'], 'needs_work', actor.id);
    tellOwner(organizationId, row, actor, 'repair_raised');
    emit(organizationId, row.id);
    return { repairId };
}

// ── Take, assign ──────────────────────────────────────────────────────────────────────────────────────────────

export async function takeRepair(input: { organizationId: string; actor: RepairActor; repairId: unknown }): Promise<{ version: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('takeRepair: organizationId is required');
    const { repair, row, facts, manage, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!mayTakeRepair({ ...facts, archived: false }, actor, manage)) throw denied(organizationId, WHO_ACTS, fields);
    if (facts.archived) throw new Error(RETIRED);
    if (repair.state === 'in_hand') throw fleetRefusal(organizationId, 'REPAIR_TAKEN', fields);
    if (repair.state !== 'open') throw fleetRefusal(organizationId, 'REPAIR_ENDED', fields);
    const next = await claimRepair(organizationId, repair, ['open'], {
        state: 'in_hand', assignee_user_id: actor.id, assigned_by: actor.id, assigned_at: new Date().toISOString(),
    }, fields);
    await resolveRepairOwed(organizationId, repair.id, { by: 'user', userId: actor.id });
    await moveCondition(organizationId, row.id, ['flyable', 'needs_work'], 'in_repair', actor.id);
    repairLine(organizationId, row.id, REPAIR_LINE_LABELS.inHand, actor.id);
    emit(organizationId, row.id);
    return { version: next.version };
}

interface AssigneeRow { id: number; role_id: number | null; deleted_at: string | null; departed_at: string | null }

/**
 * BOLA, then who may hold a job: a member row of THIS org (else "Member not found.", whatever the id was), current, never
 * a Client by the org's system Client ROLE ID (never by what the role holds), and one who keeps a hangar (fleet:manage_own,
 * resolved: the acts a job needs sit on it). Returns the assignee's id.
 */
export async function assertRepairAssignee(organizationId: string, actorId: number, raw: unknown): Promise<number> {
    if (!organizationId) throw new Error('assertRepairAssignee: organizationId is required');
    const id = hullIdOf(raw);
    let u: AssigneeRow | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('users').select('id, role_id, deleted_at, departed_at')
            .eq('id', id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the member. Try again." });
        u = (data as AssigneeRow | null) ?? null;
    }
    if (!u) throw new SecurityDenial(MEMBER_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actorId, targetUserId: id } });
    const fields = { userId: actorId, targetUserId: u.id };
    if (u.deleted_at !== null || u.departed_at !== null) throw fleetRefusal(organizationId, 'ASSIGNEE_GONE', fields);
    if (u.role_id === await requireClientRoleId(organizationId)) throw fleetRefusal(organizationId, 'ASSIGNEE_CLIENT', fields);
    if (!(await userHoldsPermission(organizationId, u.id, 'fleet:manage_own'))) throw fleetRefusal(organizationId, 'ASSIGNEE_NO_HANGAR', fields);
    return u.id;
}

/**
 * The job is worked on the ship's page, so the one given it must be able to open that page, by the page's own rule
 * (mayOpenHull) over what THEY hold, never what the one assigning holds. A read that fails refuses: nothing is given.
 */
async function assertAssigneeMayOpen(organizationId: string, row: HullRow, assigneeId: number, fields: Record<string, unknown>): Promise<void> {
    const clientRoleId = await requireClientRoleId(organizationId);
    const permissions: string[] = [];
    if (await userHoldsPermission(organizationId, assigneeId, 'fleet:manage')) permissions.push('fleet:manage');
    else if (await userHoldsPermission(organizationId, assigneeId, 'fleet:view')) permissions.push('fleet:view');
    const viewer: FleetViewer = { id: assigneeId, permissions };
    if (mayOpenHull(row, viewer, { clientRoleId, borrower: null })) return;
    const borrower = await borrowerFactsOf(organizationId, await readOpenLoan(organizationId, row.id), clientRoleId);
    if (!mayOpenHull(row, viewer, { clientRoleId, borrower })) throw fleetRefusal(organizationId, 'ASSIGNEE_CANT_OPEN', { ...fields, targetUserId: assigneeId });
}

export async function assignRepair(input: { organizationId: string; actor: RepairActor; repairId: unknown; assigneeId: unknown }): Promise<{ version: number; assigneeId: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('assignRepair: organizationId is required');
    const { repair, row, facts, manage, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!mayAssignRepair({ ...facts, archived: false }, manage)) throw denied(organizationId, WHO_ASSIGNS, fields);
    if (facts.archived) throw new Error(RETIRED);
    if (repair.state !== 'open' && repair.state !== 'in_hand') throw fleetRefusal(organizationId, 'REPAIR_ENDED', fields);
    const assigneeId = await assertRepairAssignee(organizationId, actor.id, input.assigneeId);
    if (repair.state === 'in_hand' && repair.assignee_user_id === assigneeId) return { version: repair.version, assigneeId };
    await assertAssigneeMayOpen(organizationId, row, assigneeId, fields);
    const next = await claimRepair(organizationId, repair, [repair.state], {
        state: 'in_hand', assignee_user_id: assigneeId, assigned_by: actor.id, assigned_at: new Date().toISOString(),
    }, fields);
    await resolveRepairOwed(organizationId, repair.id, { by: 'user', userId: actor.id });
    if (repair.state === 'open') {
        await moveCondition(organizationId, row.id, ['flyable', 'needs_work'], 'in_repair', actor.id);
        repairLine(organizationId, row.id, REPAIR_LINE_LABELS.inHand, actor.id);
    }
    if (assigneeId !== actor.id) {
        // The hull's name only to its owner: anyone else is told a job is theirs, and opens it to see.
        const hullLabel = !row.org_owned && row.user_id === assigneeId ? hullLabelOf(row) : null;
        void notifyRepairAssigned(organizationId, { assigneeId, repairId: repair.id, userShipId: row.id, hullLabel });
    }
    emit(organizationId, row.id);
    return { version: next.version, assigneeId };
}

// ── Work: the record, and parts ───────────────────────────────────────────────────────────────────────────────

/** ready_by: a calendar date (YYYY-MM-DD) that exists, or undefined (refused). */
function readyByOf(v: unknown): string | undefined {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
    const t = Date.parse(`${v}T00:00:00Z`);
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? v : undefined;
}

export interface UpdateRepairInput {
    organizationId: string;
    actor: RepairActor;
    repairId: unknown;
    /** Each absent (undefined) is left as it is; null clears it. */
    fault?: unknown;
    estimate?: unknown;
    cost?: unknown;
    readyBy?: unknown;
    expectedVersion: unknown;
}

export async function updateRepair(input: UpdateRepairInput): Promise<{ version: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('updateRepair: organizationId is required');
    const { repair, row, facts, manage, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!mayWorkRepair({ ...facts, archived: false }, actor, manage, repair.assignee_user_id)) throw denied(organizationId, WHO_ACTS, fields);
    if (facts.archived) throw new Error(RETIRED);
    assertInHand(organizationId, repair, fields);
    const patch: Record<string, unknown> = {};
    if (input.fault !== undefined) {
        const fault = input.fault === null ? null : repairFaultOf(input.fault);
        if (input.fault !== null && fault === null) throw fleetRefusal(organizationId, 'REPAIR_FAULT', fields);
        patch.fault = fault;
    }
    for (const [key, col] of [['estimate', 'estimate'], ['cost', 'cost']] as const) {
        const raw = input[key];
        if (raw === undefined) continue;
        const money = raw === null ? null : repairMoneyOf(raw);
        if (raw !== null && money === null) throw fleetRefusal(organizationId, 'REPAIR_MONEY', fields);
        patch[col] = money;
    }
    if (input.readyBy !== undefined) {
        const readyBy = input.readyBy === null ? null : readyByOf(input.readyBy);
        if (readyBy === undefined) throw fleetRefusal(organizationId, 'REPAIR_READY_BY', fields);
        patch.ready_by = readyBy;
    }
    if (Object.keys(patch).length === 0) throw fleetRefusal(organizationId, 'REPAIR_NOTHING', fields);
    assertVersion(organizationId, repair, input.expectedVersion, fields);
    const next = await claimRepair(organizationId, repair, ['in_hand'], patch, fields);
    emit(organizationId, row.id);
    return { version: next.version };
}

/**
 * Reading 8: parts through Logistics' own withdrawal request (the member branch, its owed row to warehouse:manage), never a
 * stock write here. The actor must hold warehouse:request (asserted, the dispatcher gated only fleet:'s permission) and
 * Warehouse must be on (refused on the server: the dispatcher's feature gate is by namespace). The stock is asserted in
 * this org by createWithdrawalRequest itself. One open ask a repair; the request is linked to it in this org only.
 */
export async function askRepairParts(input: { organizationId: string; actor: RepairActor; repairId: unknown; stockId: unknown; quantity: unknown }): Promise<{ requestId: string; linked: boolean }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('askRepairParts: organizationId is required');
    const { repair, row, facts, manage, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!mayWorkRepair({ ...facts, archived: false }, actor, manage, repair.assignee_user_id)) throw denied(organizationId, WHO_ACTS, fields);
    if (facts.archived) throw new Error(RETIRED);
    assertInHand(organizationId, repair, fields);
    if (!permissionSatisfied(actor.permissions ?? [], 'warehouse:request')) {
        throw new SecurityDenial('Your role cannot ask the warehouse for stock.', { auditEvent: 'authz.permission_denied', fields: { organizationId, ...fields } });
    }
    if (!(await isModuleOn(organizationId, 'warehouse'))) throw fleetRefusal(organizationId, 'WAREHOUSE_OFF', fields);
    const quantity = input.quantity;
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > PARTS_QUANTITY_MAX) throw fleetRefusal(organizationId, 'PARTS_QUANTITY', fields);
    const stockId = hullIdOf(input.stockId);
    if (stockId === null) throw new SecurityDenial(STOCK_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id } });
    if (repair.parts_request_id) {
        const { data, error } = await supabase.from('warehouse_requests').select('status')
            .eq('id', repair.parts_request_id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the parts request. Try again." });
        const status = (data as { status?: string } | null)?.status ?? null;
        if (status === 'pending' || status === 'approved') throw fleetRefusal(organizationId, 'PARTS_ASKED', fields);
    }
    // Logistics' own writer, loaded when asked for (Fleet's other writers never pull the warehouse module in).
    const { createWithdrawalRequest } = await import('./warehouse.js');
    const request = await createWithdrawalRequest(organizationId, actor.id, { stockId, requestedQuantity: quantity, reasonCategory: 'other', reasonNotes: PARTS_NOTE });
    void oweWithdrawal(organizationId, request.id, actor.id);
    // Linked on the version read: a repair that moved meanwhile keeps its own link, and the ask stands in the queue.
    const { data: linked, error: linkErr } = await supabase.from('fleet_repairs').update({ parts_request_id: request.id, version: repair.version + 1 })
        .eq('id', repair.id).eq('organization_id', organizationId).eq('version', repair.version).eq('state', 'in_hand').select('id');
    if (linkErr) log.warn('repair: the parts request was not linked', { organizationId, code: (linkErr as { code?: string }).code ?? null });
    emit(organizationId, row.id);
    return { requestId: String(request.id), linked: !linkErr && Array.isArray(linked) && linked.length > 0 };
}

// ── Close, withdraw ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * The close's state change: in hand → closed on the version the client read, the owed row resolved, the hull Flyable
 * (from Needs work or In repair; a Destroyed hull keeps its claim), "Repaired". `beforeClose` runs on the repair as read,
 * after every refusal and before the compare-and-set (fleetMoney.ts asserts the named account there, so an archived or
 * another org's account refuses the close); the version it saw is the one the close claims. The charge (fleetMoney.ts
 * closeRepairAndCharge) is the caller's next step, after this returns, with the hull's model for its note.
 */
export async function closeRepair(input: {
    organizationId: string; actor: RepairActor; repairId: unknown; condition?: unknown; expectedVersion: unknown;
    beforeClose?: (repair: RepairRow, fields: Record<string, unknown>) => Promise<void>;
}): Promise<{ repair: RepairRow; conditionSet: boolean; model: string | null }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('closeRepair: organizationId is required');
    const { repair, row, facts, manage, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!mayWorkRepair({ ...facts, archived: false }, actor, manage, repair.assignee_user_id)) throw denied(organizationId, WHO_ACTS, fields);
    if (facts.archived) throw new Error(RETIRED);
    if (input.condition !== undefined && input.condition !== null && input.condition !== 'flyable') throw fleetRefusal(organizationId, 'REPAIR_CLOSE_CONDITION', fields);
    assertInHand(organizationId, repair, fields);
    assertVersion(organizationId, repair, input.expectedVersion, fields);
    if (input.beforeClose) await input.beforeClose(repair, fields);
    const next = await claimRepair(organizationId, repair, ['in_hand'], { state: 'closed', closed_at: new Date().toISOString(), closed_by: actor.id }, fields);
    await resolveRepairOwed(organizationId, repair.id, { by: 'user', userId: actor.id });
    const conditionSet = await moveCondition(organizationId, row.id, ['needs_work', 'in_repair'], 'flyable', actor.id);
    repairLine(organizationId, row.id, REPAIR_LINE_LABELS.closed, actor.id);
    tellOwner(organizationId, row, actor, 'repaired');
    emit(organizationId, row.id);
    return { repair: next, conditionSet, model: row.ship?.name ?? null };
}

export async function withdrawRepair(input: { organizationId: string; actor: RepairActor; repairId: unknown }): Promise<{ version: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('withdrawRepair: organizationId is required');
    const { repair, row, facts: hullFacts, manage, fields } = await repairToAct(organizationId, actor, input.repairId);
    let facts = hullFacts;
    // The raiser who is neither the owner nor staff withdraws only while they may still raise (the open issued loan's
    // borrower, read as raiseRepair reads it): once the hull is back, the job is the owner's and staff's.
    if (!mayReportOrMove(facts, actor, manage) && repair.raised_by === actor.id) {
        facts = { ...facts, borrower: await borrowerFactsOf(organizationId, await readOpenLoan(organizationId, row.id), await requireClientRoleId(organizationId)) };
    }
    if (!mayWithdrawRepair({ ...facts, archived: false }, actor, manage, repair.raised_by)) throw denied(organizationId, WHO_ACTS, fields);
    if (facts.archived) throw new Error(RETIRED);
    if (repair.state !== 'open' && repair.state !== 'in_hand') throw fleetRefusal(organizationId, 'REPAIR_ENDED', fields);
    const next = await claimRepair(organizationId, repair, [repair.state], { state: 'withdrawn', closed_at: new Date().toISOString(), closed_by: actor.id }, fields);
    await resolveRepairOwed(organizationId, repair.id, { by: 'user', userId: actor.id });
    // Reading 5: withdrawing the job, like closing it, is what makes the hull Flyable again.
    await moveCondition(organizationId, row.id, ['needs_work', 'in_repair'], 'flyable', actor.id);
    repairLine(organizationId, row.id, REPAIR_LINE_LABELS.withdrawn, actor.id);
    emit(organizationId, row.id);
    return { version: next.version };
}

// ── The seams: a hull leaving the register, a member gone, Flyable by hand ───────────────────────────────────

/** Whether the hull has a live (open or in hand) repair. Org-scoped; a failed read throws (a gate never guesses). */
export async function hasLiveRepair(organizationId: string, userShipId: number): Promise<boolean> {
    if (!organizationId) throw new Error('hasLiveRepair: organizationId is required');
    const { count, error } = await supabase.from('fleet_repairs').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('user_ship_id', userShipId).in('state', [...LIVE_REPAIR_STATES]);
    handleSupabaseError({ error, message: "Couldn't read the ship's repairs. Try again." });
    return (count ?? 0) > 0;
}

/**
 * The hulls among `userShipIds` with a live (open or in hand) repair, this org's only. Strict: a failed read throws, so a
 * flag that turns on it is withheld, never guessed. One live job a hull, so each chunk bounds its own answer.
 */
export async function liveRepairHullIds(organizationId: string, userShipIds: readonly number[]): Promise<Set<number>> {
    if (!organizationId) throw new Error('liveRepairHullIds: organizationId is required');
    const out = new Set<number>();
    for (const chunk of chunksOf([...new Set(userShipIds)], IN_LIST_CHUNK)) {
        const { data, error } = await supabase.from('fleet_repairs').select('user_ship_id')
            .eq('organization_id', organizationId).in('user_ship_id', chunk).in('state', [...LIVE_REPAIR_STATES])
            .order('user_ship_id', { ascending: true }).limit(IN_LIST_CHUNK);
        handleSupabaseError({ error, message: "Couldn't read the ships' repairs. Try again." });
        for (const r of (data ?? []) as Array<{ user_ship_id: number }>) out.add(r.user_ship_id);
    }
    return out;
}

/**
 * Each needs-work row's Mark flyable (fleet_maintenance), by setCondition's own rule: the dispatcher's
 * fleet:manage_own, mayReportOrMove on a live hull, and no live repair (REPAIR_OPEN). Never throws: with the repairs
 * unread every flag is false (hidden, never a control the server would refuse).
 */
export async function markFlyableCan(organizationId: string, viewer: RepairActor, rows: readonly HullRow[]): Promise<Record<string, { markFlyable: boolean }>> {
    const live = await liveRepairHullIds(organizationId, rows.map((r) => r.id)).catch(() => null);
    const manage = fleetManages(viewer);
    const ownGate = permissionSatisfied(viewer.permissions ?? [], 'fleet:manage_own');
    const out: Record<string, { markFlyable: boolean }> = {};
    for (const r of rows) {
        const facts = hullFactsOf(r);
        out[String(r.id)] = { markFlyable: live !== null && !live.has(r.id) && ownGate && !facts.archived && mayReportOrMove(facts, viewer, manage) };
    }
    return out;
}

/**
 * Retire and remove: the hull's live repair withdrawn FIRST, failing closed (nothing of the retire or the remove is written
 * if it cannot be), its owed row resolved (system:withdrawn), "Repair withdrawn". The condition stays (the hull leaves).
 * Null when none was live.
 */
export async function withdrawRepairBeforeRemoval(organizationId: string, userShipId: number, actor: { id: number } | null): Promise<string | null> {
    if (!organizationId) throw new Error('withdrawRepairBeforeRemoval: organizationId is required');
    const failed = "The ship's repair could not be withdrawn, so nothing changed. Try again.";
    const { data, error } = await supabase.from('fleet_repairs').select('id, version')
        .eq('organization_id', organizationId).eq('user_ship_id', userShipId).in('state', [...LIVE_REPAIR_STATES]).maybeSingle();
    if (error) { log.warn('repair not read before the hull left', { organizationId, code: (error as { code?: string }).code ?? null }); throw new Error(failed); }
    const live = data as { id: string; version: number } | null;
    if (!live) return null;
    // Guarded on the state alone: an edit racing the retire must not make the hull's leaving fail.
    const { data: done, error: wErr } = await supabase.from('fleet_repairs')
        .update({ state: 'withdrawn', closed_at: new Date().toISOString(), closed_by: actor?.id ?? null, version: live.version + 1 })
        .eq('id', live.id).eq('organization_id', organizationId).in('state', [...LIVE_REPAIR_STATES]).select('id');
    if (wErr || !Array.isArray(done) || done.length === 0) {
        log.warn('repair not withdrawn before the hull left', { organizationId, code: (wErr as { code?: string } | null)?.code ?? null });
        throw new Error(failed);
    }
    await resolveRepairOwed(organizationId, live.id, { by: 'system', reason: 'withdrawn' });
    repairLine(organizationId, userShipId, REPAIR_LINE_LABELS.withdrawn, actor?.id ?? null);
    return live.id;
}

/**
 * A member gone (fleetGone.ts): each job in their hands goes back to open (nobody's), the hull from In repair back to Needs
 * work, and the staff row is owed again (the raiser left out) on a hull staff may open. Claim-first on the version and the
 * assignee, so a job finished or handed on meanwhile is left alone. Answers how many were owed again.
 */
export async function returnGoneAssigneeRepairs(organizationId: string, memberId: number): Promise<number> {
    if (!organizationId) throw new Error('returnGoneAssigneeRepairs: organizationId is required');
    const jobs = await readExactly<RepairRow>("the member's repair jobs", FLEET_READ_MAX,
        () => supabase.from('fleet_repairs').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('assignee_user_id', memberId).eq('state', 'in_hand'),
        (from, to) => supabase.from('fleet_repairs').select(REPAIR_COLS)
            .eq('organization_id', organizationId).eq('assignee_user_id', memberId).eq('state', 'in_hand')
            .order('id', { ascending: true }).range(from, to));
    let reowed = 0;
    for (const job of jobs) {
        const { data, error } = await supabase.from('fleet_repairs')
            .update({ state: 'open', assignee_user_id: null, assigned_by: null, assigned_at: null, version: job.version + 1 })
            .eq('id', job.id).eq('organization_id', organizationId).eq('version', job.version).eq('state', 'in_hand').eq('assignee_user_id', memberId)
            .select('id');
        if (error) throw error;
        if (!Array.isArray(data) || data.length === 0) continue;
        await moveCondition(organizationId, job.user_ship_id, ['in_repair'], 'needs_work', null);
        const hull = await readHull(organizationId, job.user_ship_id);
        if (hull && reachableByOthers(hull)) {
            await oweRepair(organizationId, { repairId: job.id, userShipId: hull.id, hullLabel: hull.org_owned ? hullLabelOf(hull) : null, excludeUserIds: job.raised_by !== null ? [job.raised_by] : [] });
            reowed++;
        }
        emit(organizationId, job.user_ship_id);
    }
    return reowed;
}
