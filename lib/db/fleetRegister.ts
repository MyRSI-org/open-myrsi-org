/**
 * The register's writers.
 *
 * Every writer: the org is required (fail closed); the hull is read IN THIS ORG first and anything else — another
 * org's id, a private hull that is not yours, a departed member's hull for anyone but fleet staff — is ONE "Ship not
 * found." (a SecurityDenial, no oracle); the authority is the ladder's (lib/fleet/claim.ts); every write is
 * org-scoped and a compare-and-set on what was read where a race matters; the v15 `status` is written beside the new
 * columns; the change becomes a signed history line; someone else's change to a member's hull tells its owner; every
 * client-supplied id (the model, the berth) is asserted before it is used.
 *
 *   registerHull a model from the catalogue, its name, berth and claim level, once. An org-owned
 *                     hull is fleet staff's, fixed at Loan out. 1,000 hulls per member. setClaimLevel the OWNER only — no
 *                     officer, no Admin. An org-owned hull has no ladder: refused in words. updateHull name, notes, star —
 *                     an allowlist; anything else is refused, never truncated. setCondition the owner, or fleet staff on
 *                     any shared hull (the owner told). Destroyed is a condition: it opens the insurance claim in the same
 *                     write; leaving it by hand clears the claim. moveBerth the same; over size or capacity is a warning
 *                     in the answer, never a refusal. setCover a date or LTI or neither; any change resets the cover
 *                     sweep's marker. setMarkers In storage. Any lentOut answers LEND_FROM_RECORD in words (a hull is lent
 *                     and comes back on its record, through the loan functions), so lent_out is never set without a loan
 *                     nor cleared with one open. retireHull final (typed name); its open loan ends FIRST, then its open
 *                     bookings and requests (fail closed), their bookers told; the archive clears an open insurance claim.
 *                     removeHull only a hull with no history past its registration and no booking ever Its open (carried)
 *                     loan is ended before the delete.
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial, RenderableDenial, isOpaqueServerError } from '../errors.js';
import { securityAudit } from '../audit.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { assertHangarHeadroom, settleHangarOverflow } from './fleetHangar.js';
import { cancelHullBookings } from './fleetBookings.js';
import {
    readHull, hullFactsOf, requireClientRoleId, ownerExcluded, readBerthHulls, countsAsBerthOccupant, loadHullForWrite, hullIdOf, readOpenLoan,
    fleetRefusal, type HullRow,
} from './fleetFilters.js';
import { recordHullEvents } from './fleetHistory.js';
import { notifyHullChanged, hullLabelOf } from './fleetNotices.js';
import { endLoanBeforeRemoval } from './fleetLoans.js';
import { hasLiveRepair, withdrawRepairBeforeRemoval } from './fleetRepairs.js';
import { clearHullFromDiagrams } from './fleetDiagramClear.js';
import { clearHullFromElements } from './fleetElementClear.js';
import { readClaimDays, readOpenClaim, claimOpenPatch, recordClaimLine, openInsuranceClaim, CLAIM_CLEARED_PATCH } from './fleetInsurance.js';
import { CLAIM_WORDS, isClaimLevel, maySetClaim, mayEditAsOwner, mayReportOrMove, rungLockedByLoan, type ClaimLevel, type FleetViewer } from '../fleet/claim.js';
import { CONDITION_WORDS, RETIRE_SEVERAL_MAX, conditionOf, coverDateOf, isArchiveReason, isHullCondition, lentOf, mirrorStatus, storedOf, type HullCondition } from '../fleet/condition.js';
import { berthWarnings, isHullSize, sizeOf, type BerthWarning } from '../fleet/sizes.js';
import { FLEET_REFUSALS } from '../fleet/refusals.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.fleetRegister' });

/** The actor: the dispatcher's user (id and permissions), never a payload field. */
export type FleetActor = FleetViewer;

export const HULL_NAME_MAX = 60;
export const LOADOUT_NOTES_MAX = 2000;
/** Org-owned hulls per org (they are not any one member's 1,000). */
export const ORG_OWNED_MAX = 1000;

export const FLEET_WORDS = Object.freeze({
    // The refusals in words, by code ({ status, words }; lib/fleet/refusals.ts).
    ...FLEET_REFUSALS,
    notFound: 'Ship not found.',
    claimOwnerOnly: "Only the ship's owner can change its claim level.",
    claimOrgOwned: 'An org-owned ship skips the ladder: it is always Loan out.',
    ownerOnly: "Only the ship's owner can change that.",
    retired: 'That ship is retired.',
    orgOwnedStaff: 'Only fleet staff can register an org-owned ship.',
    modelUnknown: 'Pick a model from the catalogue.',
    berthUnknown: 'Pick a berth from the list.',
    nameTooLong: `A ship's name can be ${HULL_NAME_MAX} characters at most.`,
    notesTooLong: `Loadout notes can be ${LOADOUT_NOTES_MAX} characters at most.`,
    unknownField: (k: string) => `"${k}" can't be changed here.`,
    rungUnknown: 'Pick a claim level: Private, Visible, Pledge or Loan out.',
    conditionUnknown: 'Pick a condition: Flyable, Needs work, In repair or Destroyed.',
    coverShape: 'Cover is a date or LTI, not both.',
    coverDate: 'Type the date the cover runs to.',
    confirmName: 'Type the ship\'s name exactly to retire it.',
    reasonUnknown: 'Say whether it was sold or destroyed.',
    hasHistory: 'This ship has a history. Retire it instead.',
    orgOwnedLimit: `An org can register ${ORG_OWNED_MAX} org-owned ships at most.`,
    statusRetired: 'The status of a ship is not set here any more: change its condition, mark it lent or in storage, or retire it.',
});

const idOf = hullIdOf;

const manages = (actor: FleetActor): boolean => permissionSatisfied(actor.permissions ?? [], 'fleet:manage');

/**
 * The hull this actor may address, or the one "Ship not found." — another org's, a private one not theirs, a
 * departed member's hull unless they are fleet staff. (Retired hulls are found: each writer says what it refuses.)
 * The rule is fleetFilters' loadHullForWrite, shared with the loan writers.
 */
const loadForWrite = (organizationId: string, actor: FleetActor, rawId: unknown): Promise<HullRow> => loadHullForWrite(organizationId, actor, rawId);

function emit(organizationId: string, userShipId: number): void {
    void broadcastToOrg(organizationId, 'fleet_update', { userShipId });
}

/** The status the hull's facts write beside them, after a patch. */
function statusAfter(row: HullRow, patch: { condition?: HullCondition; lent_out?: boolean; in_storage?: boolean; archived?: boolean }): string {
    return mirrorStatus({
        archived: patch.archived ?? (row.archived_at != null || row.status === 'Sold'),
        lentOut: patch.lent_out ?? lentOf(row),
        condition: patch.condition ?? conditionOf(row),
        inStorage: patch.in_storage ?? storedOf(row),
    });
}

/** One org-scoped update of one hull, a compare-and-set on `updated_at` (two racing edits: one wins, the other is told). */
async function writeHull(organizationId: string, row: HullRow, patch: Record<string, unknown>): Promise<void> {
    let q = supabase.from('user_ships').update(patch).eq('id', row.id).eq('organization_id', organizationId);
    q = row.updated_at ? q.eq('updated_at', row.updated_at) : q;
    const { data, error } = await q.select('id');
    handleSupabaseError({ error, message: 'Failed to update the ship' });
    if (!Array.isArray(data) || data.length === 0) throw new Error('That ship changed while you were editing it. Open it again.');
}

async function assertModel(shipId: unknown): Promise<{ id: number; name: string; size: string | null }> {
    const id = idOf(shipId);
    if (id === null) throw new Error(FLEET_WORDS.modelUnknown);
    const { data, error } = await supabase.from('platform_ships').select('id, name, size').eq('id', id).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the catalogue' });
    if (!data) throw new Error(FLEET_WORDS.modelUnknown);
    return data as { id: number; name: string; size: string | null };
}

interface BerthRow { id: number; name: string; max_size: string; capacity: number }

/** A berth of THIS org (the composite key holds it too; this says it in words, and audits a foreign id). */
async function assertBerthInOrg(organizationId: string, actor: FleetActor, rawBerthId: unknown): Promise<BerthRow> {
    const id = idOf(rawBerthId);
    if (id === null) throw new Error(FLEET_WORDS.berthUnknown);
    const { data, error } = await supabase.from('fleet_berths').select('id, name, max_size, capacity')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the berth' });
    if (!data) {
        throw new SecurityDenial(FLEET_WORDS.berthUnknown, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, berthId: id } });
    }
    return data as BerthRow;
}

/**
 * The warnings a berth gives once one more hull of `shipSize` sits there (never a refusal). The hulls already there are
 * counted by the berths view's own rule (countsAsBerthOccupant): a private hull, a departed member's or a Client's never
 * moves the number, or the warning would place a private hull the view leaves out.
 */
async function berthWarningsFor(organizationId: string, berth: BerthRow, shipSize: string | null, excludingHull: number | null): Promise<BerthWarning[]> {
    const [rows, clientRoleId] = await Promise.all([readBerthHulls(organizationId, berth.id), requireClientRoleId(organizationId)]);
    const count = rows.filter((r) => r.id !== excludingHull && countsAsBerthOccupant(r, clientRoleId)).length;
    const maxSize = isHullSize(berth.max_size) ? berth.max_size : 'capital';
    return berthWarnings({ name: berth.name, maxSize, capacity: berth.capacity }, count + 1, sizeOf(shipSize));
}

function textOf(v: unknown, max: number, tooLong: string): string | null {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string') throw new Error(tooLong);
    const s = v.trim();
    if (!s) return null;
    if (Array.from(s).length > max) throw new Error(tooLong);
    return s;
}

// ── register ──────────────────────────────────────────────────────────────────────────────────────────────

export interface RegisterHullInput {
    organizationId: string;
    actor: FleetActor;
    shipId: unknown;
    customName?: unknown;
    berthId?: unknown;
    claimLevel?: unknown;
    loadoutNotes?: unknown;
    orgOwned?: unknown;
}

export async function registerHull(input: RegisterHullInput): Promise<{ userShipId: number; warnings: BerthWarning[] }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('registerHull: organizationId is required');
    const orgOwned = input.orgOwned === true;
    if (orgOwned && !manages(actor)) {
        throw new SecurityDenial(FLEET_WORDS.orgOwnedStaff, { auditEvent: 'authz.permission_denied', fields: { organizationId, userId: actor.id } });
    }
    // A hull starts Visible unless its owner says otherwise. An org-owned hull is Loan out.
    let claim: ClaimLevel = 'visible';
    if (orgOwned) claim = 'loanable';
    else if (input.claimLevel !== undefined && input.claimLevel !== null) {
        if (!isClaimLevel(input.claimLevel)) throw new Error(FLEET_WORDS.rungUnknown);
        claim = input.claimLevel;
    }
    const customName = textOf(input.customName, HULL_NAME_MAX, FLEET_WORDS.nameTooLong);
    const loadoutNotes = textOf(input.loadoutNotes, LOADOUT_NOTES_MAX, FLEET_WORDS.notesTooLong);
    const model = await assertModel(input.shipId);
    const berth = input.berthId === undefined || input.berthId === null ? null : await assertBerthInOrg(organizationId, actor, input.berthId);
    if (orgOwned) {
        const { count, error } = await supabase.from('user_ships').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('org_owned', true);
        handleSupabaseError({ error, message: 'Failed to register the ship' });
        if ((count ?? 0) >= ORG_OWNED_MAX) throw new Error(FLEET_WORDS.orgOwnedLimit);
    } else {
        await assertHangarHeadroom(actor.id, organizationId, 1);
    }
    const warnings = berth ? await berthWarningsFor(organizationId, berth, model.size, null) : [];
    const { data, error } = await supabase.from('user_ships').insert({
        organization_id: organizationId,
        user_id: actor.id,
        ship_id: model.id,
        custom_name: customName,
        loadout_notes: loadoutNotes,
        claim_level: claim,
        condition: 'flyable',
        status: 'Active',
        berth_id: berth?.id ?? null,
        org_owned: orgOwned,
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to register the ship' });
    const userShipId = (data as { id: number }).id;
    if (!orgOwned) await settleHangarOverflow(actor.id, organizationId, 1);
    void recordHullEvents(organizationId, [{ userShipId, kind: 'registered', to: customName ?? model.name, actorId: actor.id }]);
    emit(organizationId, userShipId);
    return { userShipId, warnings };
}

// ── the claim ladder: the owner only ─────────────────────────────────────────────────────────────────────

export async function setClaimLevel(input: { organizationId: string; actor: FleetActor; userShipId: unknown; level: unknown }): Promise<{ claimLevel: ClaimLevel }> {
    const { organizationId, actor } = input;
    const row = await loadForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (facts.orgOwned) {
        throw new RenderableDenial(FLEET_WORDS.claimOrgOwned, { auditEvent: 'fleet.claim.org_owned', clientCode: 'ORG_OWNED', httpStatus: 409, fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    // No officer, no Admin, no fleet:manage. The owner of a member's hull and nobody else.
    if (!maySetClaim(facts, actor)) {
        throw new SecurityDenial(FLEET_WORDS.claimOwnerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    if (!isClaimLevel(input.level)) throw new Error(FLEET_WORDS.rungUnknown);
    const level = input.level;
    if (level === facts.claimLevel) return { claimLevel: level };
    // Reading 18: not below Loan out while an issued loan is open; a carried (unrecorded) loan locks nothing.
    const open = await readOpenLoan(organizationId, row.id);
    if (rungLockedByLoan(open?.source ?? null, level)) throw fleetRefusal(organizationId, 'RUNG_ON_LOAN', { userId: actor.id, userShipId: row.id });
    // Not Private while a repair is live: staff hold its owed row and its assignee works it, and a Private hull is the
    // ONE 404 to them both (REPAIR_OPEN: close it or withdraw it first).
    if (level === 'private' && await hasLiveRepair(organizationId, row.id)) throw fleetRefusal(organizationId, 'REPAIR_OPEN', { userId: actor.id, userShipId: row.id });
    const { data, error } = await supabase.from('user_ships').update({ claim_level: level })
        .eq('id', row.id).eq('organization_id', organizationId).eq('user_id', actor.id).eq('org_owned', false).is('archived_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to change the claim level' });
    if (!Array.isArray(data) || data.length === 0) throw new Error('That ship changed while you were editing it. Open it again.');
    // The Private lock, held: a repair raised between the check above and this write is read again after it, and the rung
    // goes back to where it was. writeRepair reads the rung again after its insert, so of a raise and a Private at once at
    // least one sees the other. A re-read that fails is treated as a live repair: the rung goes back and the read's words
    // answer, never a Private rung left with no claim line behind a "try again" a retry would skip as unchanged.
    let reReadErr: unknown = null;
    if (level === 'private' && await hasLiveRepair(organizationId, row.id).catch((e: unknown) => { reReadErr = e; return true; })) {
        const { error: backErr } = await supabase.from('user_ships').update({ claim_level: facts.claimLevel })
            .eq('id', row.id).eq('organization_id', organizationId).eq('claim_level', 'private');
        if (backErr) log.error('a Private rung over a live repair was not put back', { organizationId, userShipId: row.id, code: backErr.code ?? null });
        if (reReadErr) throw reReadErr;
        throw fleetRefusal(organizationId, 'REPAIR_OPEN', { userId: actor.id, userShipId: row.id });
    }
    void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'claim', from: CLAIM_WORDS[facts.claimLevel].label, to: CLAIM_WORDS[level].label, actorId: actor.id }]);
    emit(organizationId, row.id);
    return { claimLevel: level };
}

// ── the owner's edits ────────────────────────────────────────────────────────────────────────────────────

const UPDATE_KEYS = new Set(['customName', 'loadoutNotes', 'isPrimary']);

export async function updateHull(input: { organizationId: string; actor: FleetActor; userShipId: unknown; updates: unknown }): Promise<void> {
    const { organizationId, actor } = input;
    const updates = input.updates;
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('Nothing to change.');
    for (const k of Object.keys(updates)) if (!UPDATE_KEYS.has(k)) throw new Error(k === 'status' ? FLEET_WORDS.statusRetired : FLEET_WORDS.unknownField(k));
    const u = updates as { customName?: unknown; loadoutNotes?: unknown; isPrimary?: unknown };
    const row = await loadForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (!mayEditAsOwner(facts, actor, manages(actor))) {
        throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    const patch: Record<string, unknown> = {};
    if ('customName' in u) patch.custom_name = textOf(u.customName, HULL_NAME_MAX, FLEET_WORDS.nameTooLong);
    if ('loadoutNotes' in u) patch.loadout_notes = textOf(u.loadoutNotes, LOADOUT_NOTES_MAX, FLEET_WORDS.notesTooLong);
    if ('isPrimary' in u) {
        if (typeof u.isPrimary !== 'boolean') throw new Error('Star it or not.');
        patch.is_primary = u.isPrimary;
    }
    if (Object.keys(patch).length === 0) return;
    await writeHull(organizationId, row, patch);
    if ('custom_name' in patch && (patch.custom_name ?? null) !== (row.custom_name ?? null)) {
        void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'name', from: row.custom_name ?? row.ship?.name ?? null, to: (patch.custom_name as string | null) ?? row.ship?.name ?? null, actorId: actor.id }]);
    }
    emit(organizationId, row.id);
}

/** Tell the owner when someone else changed their (member's) hull. */
function tellOwner(organizationId: string, row: HullRow, actor: FleetActor, change: 'condition' | 'berth'): void {
    if (row.org_owned || row.user_id === actor.id) return;
    void notifyHullChanged(organizationId, { ownerId: row.user_id, userShipId: row.id, hullLabel: hullLabelOf(row), change });
}

export async function setCondition(input: { organizationId: string; actor: FleetActor; userShipId: unknown; condition: unknown }): Promise<{ condition: HullCondition }> {
    const { organizationId, actor } = input;
    const row = await loadForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (!mayReportOrMove(facts, actor, manages(actor))) {
        throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    if (!isHullCondition(input.condition)) throw new Error(FLEET_WORDS.conditionUnknown);
    const condition = input.condition;
    const before = conditionOf(row);
    if (condition === before && row.condition !== null) {
        // A destroyed hull whose claim never opened (a return's claim write that failed): Destroyed again opens it.
        if (condition === 'destroyed' && !(await readOpenClaim(organizationId, row.id))) {
            if (await openInsuranceClaim(organizationId, { userShipId: row.id, actorId: actor.id, claimDays: await readClaimDays(organizationId) })) emit(organizationId, row.id);
        }
        return { condition };
    }
    // Flyable by hand over an open or in-hand repair answers REPAIR_OPEN in words; closing or withdrawing the repair makes
    // it Flyable. The screens hide Flyable there on the read's markFlyable flag.
    if (condition === 'flyable' && await hasLiveRepair(organizationId, row.id)) {
        throw fleetRefusal(organizationId, 'REPAIR_OPEN', { userId: actor.id, userShipId: row.id });
    }
    // Destroyed opens the insurance claim IN THIS WRITE, on the org's timer read first (a failed read writes nothing);
    // leaving Destroyed by hand clears an open one in this write ("Claim cleared"). The condition and the claim land
    // together or not at all, so 039's user_ships_insurance_shape never meets one without the other.
    let claimPatch: Record<string, unknown> = {};
    let claimLine: 'opened' | 'cleared' | null = null;
    if (condition === 'destroyed') {
        claimPatch = claimOpenPatch(Date.now(), await readClaimDays(organizationId));
        claimLine = 'opened';
    } else if (before === 'destroyed') {
        claimLine = (await readOpenClaim(organizationId, row.id)) ? 'cleared' : null;
        claimPatch = { ...CLAIM_CLEARED_PATCH };
    }
    await writeHull(organizationId, row, { condition, status: statusAfter(row, { condition }), ...claimPatch });
    void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'condition', from: CONDITION_WORDS[before], to: CONDITION_WORDS[condition], actorId: actor.id }]);
    if (claimLine) recordClaimLine(organizationId, row.id, claimLine, actor.id);
    tellOwner(organizationId, row, actor, 'condition');
    emit(organizationId, row.id);
    return { condition };
}

export async function moveBerth(input: { organizationId: string; actor: FleetActor; userShipId: unknown; berthId: unknown }): Promise<{ berthId: number | null; warnings: BerthWarning[] }> {
    const { organizationId, actor } = input;
    const row = await loadForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (!mayReportOrMove(facts, actor, manages(actor))) {
        throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    const berth = input.berthId === null || input.berthId === undefined ? null : await assertBerthInOrg(organizationId, actor, input.berthId);
    if ((berth?.id ?? null) === (row.berth_id ?? null)) return { berthId: berth?.id ?? null, warnings: [] };
    const warnings = berth ? await berthWarningsFor(organizationId, berth, row.ship?.size ?? null, row.id) : [];
    let fromName: string | null = null;
    if (row.berth_id) {
        const { data } = await supabase.from('fleet_berths').select('name').eq('id', row.berth_id).eq('organization_id', organizationId).maybeSingle();
        fromName = (data as { name?: string } | null)?.name ?? null;
    }
    await writeHull(organizationId, row, { berth_id: berth?.id ?? null });
    void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'berth', from: fromName ?? 'Somewhere else', to: berth?.name ?? 'Somewhere else', actorId: actor.id }]);
    tellOwner(organizationId, row, actor, 'berth');
    emit(organizationId, row.id);
    return { berthId: berth?.id ?? null, warnings };
}

export async function setCover(input: { organizationId: string; actor: FleetActor; userShipId: unknown; coverUntil?: unknown; lti?: unknown }): Promise<{ coverUntil: string | null; coverLti: boolean }> {
    const { organizationId, actor } = input;
    const row = await loadForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (!mayEditAsOwner(facts, actor, manages(actor))) {
        throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    const lti = input.lti === true;
    if (input.lti !== undefined && typeof input.lti !== 'boolean') throw new Error(FLEET_WORDS.coverShape);
    let coverUntil: string | null = null;
    if (input.coverUntil !== undefined && input.coverUntil !== null && input.coverUntil !== '') {
        coverUntil = coverDateOf(input.coverUntil);
        if (!coverUntil) throw new Error(FLEET_WORDS.coverDate);
    }
    if (lti && coverUntil) throw new Error(FLEET_WORDS.coverShape);
    // Any change of cover resets the sweep's marker: the new date gets its own two notices.
    await writeHull(organizationId, row, { cover_until: coverUntil, cover_lti: lti, cover_told: 0 });
    const label = (c: { until: string | null; lti: boolean }) => (c.lti ? 'LTI' : c.until ?? 'Not recorded');
    void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'cover', from: label({ until: row.cover_until, lti: !!row.cover_lti }), to: label({ until: coverUntil, lti }), actorId: actor.id }]);
    emit(organizationId, row.id);
    return { coverUntil, coverLti: lti };
}

export async function setMarkers(input: { organizationId: string; actor: FleetActor; userShipId: unknown; lentOut?: unknown; inStorage?: unknown }): Promise<{ lentOut: boolean; inStorage: boolean }> {
    const { organizationId, actor } = input;
    const row = await loadForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    if (!mayEditAsOwner(facts, actor, manages(actor))) {
        throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    if ((input.lentOut !== undefined && typeof input.lentOut !== 'boolean') || (input.inStorage !== undefined && typeof input.inStorage !== 'boolean')) {
        throw new Error('Mark it or not.');
    }
    // Lent out is no longer a switch (any lentOut, on or off, the same as now or not): a hull is lent with Lend it and comes
    // back with Record the return, both on its record, through the loan functions. Refused in words, nothing written.
    if (input.lentOut !== undefined) throw fleetRefusal(organizationId, 'LEND_FROM_RECORD', { userId: actor.id, userShipId: row.id });
    const lentOut = lentOf(row);
    const storedNow = storedOf(row);
    const inStorage = typeof input.inStorage === 'boolean' ? input.inStorage : storedNow;
    if (inStorage === storedNow && row.condition !== null) return { lentOut, inStorage };
    await writeHull(organizationId, row, {
        in_storage: inStorage, condition: conditionOf(row), status: statusAfter(row, { in_storage: inStorage }),
    });
    if (inStorage !== storedNow) {
        void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'storage' as const, from: storedNow ? 'In storage' : 'Out', to: inStorage ? 'In storage' : 'Out of storage', actorId: actor.id }]);
    }
    emit(organizationId, row.id);
    return { lentOut, inStorage };
}

// ── retire (final) and remove (only a hull with nothing behind it) ────────────────────────────────────────

const normName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

export async function retireHull(input: { organizationId: string; actor: FleetActor; userShipId: unknown; reason: unknown; confirmName: unknown }): Promise<{ archived: true; bookingsEnded: number }> {
    const { confirmName } = input;
    return retireOne(input.organizationId, input.actor, input.userShipId, input.reason, {
        confirmed: (row) => typeof confirmName === 'string' && normName(confirmName) === normName(hullLabelOf(row)),
        emit: true,
    });
}

/** Who may retire a hull: the owner; fleet staff on an org-owned hull, or on the hull of a member who left (nobody else can). */
function assertMayRetire(organizationId: string, actor: FleetActor, row: HullRow, clientRoleId: number): void {
    const facts = hullFactsOf(row);
    const manage = manages(actor);
    const departed = !facts.orgOwned && ownerExcluded(row, clientRoleId);
    if (!(mayEditAsOwner(facts, actor, manage) || (manage && departed))) {
        throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
}

/**
 * ONE hull retired: retireHull's body, shared with Retire several. `confirmed` is the typed check (the hull's name for one;
 * the count, checked once before any hull, for several); `emit` false leaves the one signal to the caller.
 */
async function retireOne(
    organizationId: string, actor: FleetActor, userShipId: unknown, reason: unknown,
    opts: { confirmed: (row: HullRow) => boolean; emit: boolean; progress?: { loanEnded: boolean } },
): Promise<{ archived: true; bookingsEnded: number }> {
    const input = { reason };
    const row = await loadForWrite(organizationId, actor, userShipId);
    const facts = hullFactsOf(row);
    const clientRoleId = await requireClientRoleId(organizationId);
    assertMayRetire(organizationId, actor, row, clientRoleId);
    if (facts.archived) throw new Error(FLEET_WORDS.retired);
    if (!isArchiveReason(input.reason)) throw new Error(FLEET_WORDS.reasonUnknown);
    if (!opts.confirmed(row)) throw new Error(FLEET_WORDS.confirmName);
    // An open insurance claim is cleared by the archive below ("Claim cleared"); read first, failing closed.
    const claim = await readOpenClaim(organizationId, row.id);
    // Its open loan FIRST, failing closed (its hold cancelled through fleet_end_loan, the marker off, the borrower
    // told); cancelHullBookings never ends a loan's hold. Retire several says it when a later step then fails.
    if (await endLoanBeforeRemoval(organizationId, row.id, actor, row) !== null && opts.progress) opts.progress.loanEnded = true;
    // Its live repair withdrawn, failing closed, its owed row resolved (system:withdrawn).
    await withdrawRepairBeforeRemoval(organizationId, row.id, actor);
    // Then, and fail closed: a retired hull holds no booking and owes no answer.
    const ended = await cancelHullBookings(organizationId, [row.id], 'hull_retired', actor.id, { notifyBookers: true });
    // Decision 16, failing closed: off every element of an operation not yet Concluded that still names one of its bookings
    // (a loan's hold returned after go-live, or its own hold released after go-live, both kept for decision 15), so the
    // close never records a retired hull, pays its allowance or writes it flown.
    await clearHullFromElements(organizationId, row.id);
    // Off every diagram before the archive, failing closed; each slot keeps its want (an honest empty slot of its
    // size and role).
    await clearHullFromDiagrams(organizationId, row.id);
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase.from('user_ships')
        .update({ archived_at: nowIso, archive_reason: input.reason, archived_by: actor.id, status: 'Sold', is_primary: false, ...CLAIM_CLEARED_PATCH })
        .eq('id', row.id).eq('organization_id', organizationId).is('archived_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to retire the ship' });
    if (!Array.isArray(data) || data.length === 0) throw new Error(FLEET_WORDS.retired);
    // AGAIN, once the archive matched: a booking or request written between the first cancel and the archive (its writer
    // read the hull live) ends here, so a retired hull holds nothing. Idempotent; a failed write throws, never a quiet
    // "retired" over a booking still held (answerBooking also refuses a request on a retired hull).
    // A loan issued between the first end and the archive (fleet_lend locks the hull, then refuses an archived one) ends
    // here too, so a retired hull holds no loan.
    await endLoanBeforeRemoval(organizationId, row.id, actor, row);
    // And a repair raised meanwhile (its raise read the hull live).
    await withdrawRepairBeforeRemoval(organizationId, row.id, actor);
    const late = await cancelHullBookings(organizationId, [row.id], 'hull_retired', actor.id, { notifyBookers: true, emit: false });
    // Decision 16: and off any element whose booking was released between the first clear and the archive.
    await clearHullFromElements(organizationId, row.id);
    // And off any slot a placement wrote between the first clear and the archive (place_node reads it again too).
    await clearHullFromDiagrams(organizationId, row.id);
    if (claim) recordClaimLine(organizationId, row.id, 'cleared', actor.id);
    void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'retired', to: input.reason === 'sold' ? 'Sold' : 'Destroyed', actorId: actor.id }]);
    if (opts.emit) emit(organizationId, row.id);
    return { archived: true, bookingsEnded: ended + late };
}

// ── Retire several ─────────────────────────────────────────────────

/** Hulls one Retire several takes, at most (lib/fleet/condition.ts). */
export { RETIRE_SEVERAL_MAX };

export const RETIRE_SEVERAL_WORDS = Object.freeze({
    none: 'Pick the ships to retire.',
    tooMany: `Retire at most ${RETIRE_SEVERAL_MAX} ships at a time.`,
    twice: 'Pick each ship once.',
    count: 'Type the number of ships you picked.',
    client: 'This area is not available to clients.',
    failed: 'It could not be retired, so nothing changed for it. Try again.',
    /** A step after its loan ended failed before the archive: the loan stays ended, so never "nothing changed". */
    failedLoanEnded: 'It could not be retired, but its loan was ended. Try again.',
});

export interface RetireSeveralResult {
    userShipId: number;
    retired: boolean;
    /** Why this hull was not retired, in words; null when it was. */
    words: string | null;
}

/** The count as typed: digits only (the space around them ignored), or a whole number. */
function typedCountOf(v: unknown): number | null {
    if (typeof v === 'number') return Number.isSafeInteger(v) ? v : null;
    if (typeof v !== 'string' || !/^\s*\d{1,4}\s*$/.test(v)) return null;
    return Number.parseInt(v.trim(), 10);
}

/**
 * Whether this call's archive of the hull matched (a failure came after it): archived by this actor, at or after `sinceIso`
 * (the app writes archived_at on its own clock). A failed read: false.
 */
async function archivedByThisCall(organizationId: string, userShipId: number, actorId: number, sinceIso: string): Promise<boolean> {
    const { data, error } = await supabase.from('user_ships').select('archived_at, archived_by')
        .eq('organization_id', organizationId).eq('id', userShipId).maybeSingle();
    const r = data as { archived_at: string | null; archived_by: number | null } | null;
    return !error && !!r && r.archived_at !== null && r.archived_by === actorId && Date.parse(r.archived_at) >= Date.parse(sinceIso);
}

/** The words a hull's own refusal says (the writer's words), never a database or engine message. */
function retireRefusalWords(e: unknown): string {
    if (e instanceof RenderableDenial) return e.message;
    if (isOpaqueServerError(e) || !(e instanceof Error) || !e.message) return RETIRE_SEVERAL_WORDS.failed;
    return e.message;
}

/**
 * Retire several of the actor's hulls with one reason: the count typed must equal the number picked, at most
 * RETIRE_SEVERAL_MAX. Before any write: the shape, the reason, the count, the Client belt by the system Client ROLE ID, and
 * EVERY hull read in this org and the actor's to retire under retireHull's own rule (anything else is the whole call's one
 * "Ship not found." or "Only the ship's owner...", audited once by the dispatcher, nothing written). Then each hull goes
 * through retireHull's body (retireOne): its loan ends, its repair withdraws, its bookings end, its claim clears and its
 * diagram slots empty exactly as for one. A hull refused there (retired meanwhile, a loan that could not be ended, or one
 * removed, given away or made private in another tab since the check: its guard's denial, audited here once, as the dispatcher
 * would) is that hull's result in words; the others go on, and the hulls already archived are reported and signalled. One
 * fleet_update { bulk: true } for the hulls themselves (a hull's bookings, loan and repair signal as theirs do).
 */
export async function retireHulls(input: {
    organizationId: string; actor: FleetActor; userShipIds: unknown; reason: unknown; typedCount: unknown;
}): Promise<{ results: RetireSeveralResult[]; retired: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('retireHulls: organizationId is required');
    const raw = input.userShipIds;
    if (!Array.isArray(raw) || raw.length === 0) throw new Error(RETIRE_SEVERAL_WORDS.none);
    if (raw.length > RETIRE_SEVERAL_MAX) throw new Error(RETIRE_SEVERAL_WORDS.tooMany);
    if (!isArchiveReason(input.reason)) throw new Error(FLEET_WORDS.reasonUnknown);
    if (typedCountOf(input.typedCount) !== raw.length) throw new Error(RETIRE_SEVERAL_WORDS.count);
    // The writer's own Client belt, by the system Client ROLE ID (the dispatcher's fleet: namespace belt is the first).
    const clientRoleId = await requireClientRoleId(organizationId);
    const { data: me, error: meError } = await supabase.from('users').select('id, role_id')
        .eq('id', actor.id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: meError, message: 'Failed to read who is retiring' });
    const myRole = (me as { role_id?: number | null } | null)?.role_id ?? null;
    if (!me || myRole === null || myRole === clientRoleId) {
        throw new SecurityDenial(RETIRE_SEVERAL_WORDS.client, { auditEvent: 'authz.client_namespace.denied', fields: { organizationId, userId: actor.id } });
    }
    // Every hull, before anything is written: in this org, the actor's to retire.
    const rows: HullRow[] = [];
    for (const id of raw) {
        const row = await loadForWrite(organizationId, actor, id);
        assertMayRetire(organizationId, actor, row, clientRoleId);
        rows.push(row);
    }
    if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new Error(RETIRE_SEVERAL_WORDS.twice);
    const results: RetireSeveralResult[] = [];
    for (const row of rows) {
        const sinceIso = new Date().toISOString();
        const progress = { loanEnded: false };
        try {
            await retireOne(organizationId, actor, row.id, input.reason, { confirmed: () => true, emit: false, progress });
            results.push({ userShipId: row.id, retired: true, words: null });
        } catch (e) {
            // The rule moved under us after the check (the hull removed, given away or made private meanwhile): its guard
            // refused it before any write of its own. Throwing here would drop the report and the signal for the hulls
            // already archived, so the denial is audited once here, as the dispatcher would, and is this hull's result in
            // its client words.
            if (e instanceof SecurityDenial) {
                securityAudit({ event: e.auditEvent, outcome: e.outcome, action: 'fleet:retire_hulls', organizationId, actorUserId: actor.id, ...e.auditFields });
            } else if (!(e instanceof RenderableDenial) && await archivedByThisCall(organizationId, row.id, actor.id, sinceIso)) {
                // A failure after the archive (a late re-run of the tail): the hull IS retired, never "nothing changed".
                log.warn('retire several: a retired hull\'s late tidy-up failed', { organizationId, userShipId: row.id, kind: e instanceof Error ? e.name : typeof e });
                results.push({ userShipId: row.id, retired: true, words: null });
                continue;
            }
            // A failure after its loan ended (a later step, before the archive): the loan stays ended, and the words say so.
            results.push({ userShipId: row.id, retired: false, words: progress.loanEnded ? RETIRE_SEVERAL_WORDS.failedLoanEnded : retireRefusalWords(e) });
        }
    }
    const retired = results.filter((r) => r.retired).length;
    if (retired > 0) void broadcastToOrg(organizationId, 'fleet_update', { bulk: true });
    return { results, retired };
}

/**
 * Delete a hull outright — only its owner, and only one with no history past its registration and no booking ever (anything
 * else is retired, never deleted). Returns the ids removed. Throws the refusal for the first that may not.
 */
export async function removeHulls(organizationId: string, actor: FleetActor, rawIds: readonly unknown[]): Promise<number[]> {
    if (!organizationId) throw new Error('removeHulls: organizationId is required');
    const ids: number[] = [];
    for (const raw of rawIds) {
        const row = await loadForWrite(organizationId, actor, raw);
        if (row.org_owned ? !manages(actor) : row.user_id !== actor.id) {
            throw new SecurityDenial(FLEET_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
        }
        ids.push(row.id);
    }
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const [events, bookings] = await Promise.all([
        supabase.from('fleet_hull_events').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('user_ship_id', unique).neq('kind', 'registered'),
        supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('user_ship_id', unique),
    ]);
    handleSupabaseError({ error: events.error ?? bookings.error, message: 'Failed to read the ship history' });
    if ((events.count ?? 1) > 0 || (bookings.count ?? 1) > 0) throw new Error(FLEET_WORDS.hasHistory);
    // A hull's open loan ends before the hull is deleted, failing closed. (Only a carried, unrecorded loan can reach
    // here: an issued loan writes a history line and a hold, so its hull is retired, never removed.)
    for (const id of unique) {
        const row = await readHull(organizationId, id);
        await endLoanBeforeRemoval(organizationId, id, actor, row);
        // And its live repair withdrawn, failing closed, so no owed row outlives the hull's delete.
        await withdrawRepairBeforeRemoval(organizationId, id, actor);
    }
    // No booking ever, so none to end; the delete is scoped exactly as it was authorised.
    let q = supabase.from('user_ships').delete().in('id', unique).eq('organization_id', organizationId);
    if (!manages(actor)) q = q.eq('user_id', actor.id);
    const { error } = await q;
    handleSupabaseError({ error, message: 'Failed to remove the ship' });
    for (const id of unique) void broadcastToOrg(organizationId, 'fleet_update', { userShipId: id, deleted: true });
    return unique;
}

/** The label a hull is retired by (its name, else its model) — for the client's confirm line and the check above. */
export const retireConfirmLabel = (row: HullRow): string => hullLabelOf(row);
