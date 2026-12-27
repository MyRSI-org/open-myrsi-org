// An ask by the unit's leader or a quartermaster, issued all at once or declined.
//
// `qm_issue_unit_ask` is the one transaction: it locks the ask, refuses a member not live in that org and unit, refuses a
// short line, and calls 036's bulk issue once per member, so one refusal refuses the lot. This file is everything around it:
// the writer of an ask (from an allowlist, every client-supplied id asserted in the org), the read of who is in the unit at
// the press, each refusal in words, and the ONE writer and ONE resolve of the owed row.
//
// THE OWED ROW `qm_unit_ask` (action, work; subject qm_unit_ask:<ask id>): owed by the qm:manage holders, never the member who
// asked. Every path out of `requested` resolves it: issue, decline and withdraw (api/actions/quartermaster.ts, named to the
// actor), the era (lib/db/eras.ts, closeUnitAsksForEra), the unit deleted (lib/db/structure.ts deleteUnitChecked,
// closeUnitAsksOfUnit, before the cascade takes the row) and the asker gone (lib/db/logisticsGone.ts, closeUnitAsksOfMember).
// tests/qmUnitAsk.test.ts walks each one. Generic words: no item, quantity, unit or reason fans to a group.

import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import { assertQmOperationInOrg, issueRefusal } from './quartermaster.js';
import { filterActivelyBanned } from './bans.js';
import { clientRoleIdOf } from './structureMeets.js';
import { kitOpsVisible, type KitViewer } from './kitOps.js';
import { toQmOwnUnitAsk, toQmUnitAskBase, toQmUnitAskLine, toQmUnitAskRequester, type QmUnitAskLineRow, type QmUnitAskRowWithEmbeds } from './mappers.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { listMetaOf } from '../listMeta.js';
import { requireUuid } from '../pgrest.js';
import { DECLINE_REASON_MAX, UNIT_ASK_LINES_MAX, UNIT_ASK_MEMBERS_MAX, UNIT_ASK_REASON_MAX, reasonProblem, unitAskLinesOf } from '../logistics/rules.js';
import { log as baseLog } from '../log.js';
import type { ResolvedBy } from '../notificationSpine.js';
import type { QmOwnUnitAsk, QmUnitAskLine, QmUnitAskQueue, QmUnitAskQueueLine, QmUnitAskRow } from '../../types.js';

const log = baseLog.child({ module: 'db.qmUnitAsks' });

export const UNIT_ASK_NOTICE_SOURCE = 'qm_unit_ask' as const;
export const UNIT_ASK_NOTICE_TYPE = 'qm_unit_ask' as const;
/** The quartermaster's block: an ask waits here, not in `qm_queue`'s pages of 50 over another table. */
export const UNIT_ASK_CAP = 50;
/** `qm_mine`: how many of the asker's own asks ride it. */
export const OWN_UNIT_ASKS = 10;

// Only what the mappers read: the asker comes through the embed, the org from the filter.
const UNIT_ASK_COLS = 'id, unit_id, reason, operation_uuid, due_back_at, status, decided_at, decline_reason, created_at';
const UNIT_ASK_SELECT = `${UNIT_ASK_COLS}, unit:units!qm_unit_asks_unit_fkey(id, name), requested_by:users!qm_unit_asks_requested_by_fkey(id, name, avatar_url, rsi_handle)`;
const UNIT_ASK_LINE_SELECT = 'ask_id, inventory_id, quantity_each, inventory:quartermaster_inventory(id, custom_name, catalog:quartermaster_catalog(name))';

export interface UnitAskActor { id: number; permissions?: readonly string[] | null }

const crossOrg = (organizationId: string, fields: Record<string, unknown>): SecurityDenial => new SecurityDenial('That does not belong to this organization.', {
    auditEvent: 'authz.cross_org.denied',
    fields: { organizationId, ...fields },
});

// ── The owed row ─────────────────────────────────────────────────────────────────────────────────────

/** The owed row to the org's qm:manage holders, less the member who asked. Never rejects: the ask stands (logged). */
async function oweUnitAsk(organizationId: string, askId: string, requesterId: number): Promise<void> {
    await notify({
        organizationId,
        to: { permission: 'qm:manage' },
        kind: 'action',
        category: 'work',
        source: UNIT_ASK_NOTICE_SOURCE,
        sourceId: askId,
        type: UNIT_ASK_NOTICE_TYPE,
        title: 'A unit asked for kit',
        body: 'Open the kit requests to issue it or decline it.',
        link: 'quartermaster-requests',
        excludeUserIds: [requesterId],
        push: { tag: `qm-unit-ask-${askId}`, data: { view: 'quartermaster-requests' } },
    }).catch((err) => log.warn('a unit ask could not be owed', { organizationId, askId, err }));
}

/** Every inbox owed this ask clears at once. Throws on a failed write: each caller says what that means for it. */
export function resolveUnitAskOwed(organizationId: string, askId: string, resolvedBy: ResolvedBy): Promise<number> {
    return resolveNotifications({ organizationId, source: UNIT_ASK_NOTICE_SOURCE, sourceId: askId, resolvedBy, scope: 'group' });
}

/** The same, for a path whose close already stands: a failure is logged, never thrown. */
async function resolveQuietly(organizationId: string, askId: string, resolvedBy: ResolvedBy): Promise<void> {
    await resolveUnitAskOwed(organizationId, askId, resolvedBy)
        .catch((err) => log.warn('a unit ask row was not resolved', { organizationId, askId, err }));
}

// ── Reads a writer needs ─────────────────────────────────────────────────────────────────────────────

interface AskFacts { id: string; unit_id: number; status: string; requested_by_user_id: number | null }

/**
 * The ask, in this org. One answer when it is not: an ask its unit's delete just took and another org's both read as decided, so
 * the answer is no oracle and a harmless race is no 500; only an id another org holds is audited (the second read, by id alone,
 * returns nothing of that row).
 */
async function askInOrg(organizationId: string, rawAskId: unknown): Promise<AskFacts> {
    let askId: string;
    try { askId = requireUuid(rawAskId, 'askId'); } catch { throw new BadRequest("Couldn't load that request."); }
    const { data, error } = await supabase.from('qm_unit_asks').select('id, unit_id, status, requested_by_user_id')
        .eq('id', askId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the ask' });
    if (!data) {
        const { data: held } = await supabase.from('qm_unit_asks').select('organization_id').eq('id', askId).maybeSingle();
        const heldBy = (held as { organization_id?: string } | null)?.organization_id;
        if (heldBy && heldBy !== organizationId) securityAudit({ event: 'authz.cross_org.denied', outcome: 'denied', organizationId, askId });
        throw askClosed(organizationId, askId);
    }
    return data as AskFacts;
}

const unitInOrg = async (organizationId: string, unitId: number): Promise<{ id: number; leader_id: number | null } | null> => {
    const { data, error } = await supabase.from('units').select('id, leader_id')
        .eq('id', unitId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the unit' });
    return (data as { id: number; leader_id: number | null } | null) ?? null;
};

/** The narrow ownership the plan gives an ask: the unit's own leader in this org, or qm:manage. A SecurityDenial otherwise. */
function assertLeaderOrManager(organizationId: string, actor: UnitAskActor, unit: { id: number; leader_id: number | null }): void {
    if (permissionSatisfied(actor.permissions, 'qm:manage')) return;
    if (unit.leader_id !== null && unit.leader_id === actor.id) return;
    throw new SecurityDenial("Only the unit's leader or a quartermaster can do that.", {
        auditEvent: 'authz.denied',
        fields: { organizationId, userId: actor.id, unitId: unit.id },
    });
}

// ── Asking ───────────────────────────────────────────────────────────────────────────────────────────

export interface AskUnitKitInput { unitId?: unknown; lines?: unknown; reason?: unknown; operationId?: unknown; dueBackAt?: unknown }

/**
 * `qm:ask_unit_kit`: the unit, then who may ask for it, then the lines and the words, then the op. Every row is built from
 * its allowlist; each line's inventory id and the op are asserted in the org (the keys hold them too). The owed row is written
 * only once the ask and every line exist; a line insert that fails takes its ask back with it. `readsOperation` refuses an
 * operation the asker may not read in the missing words (opKit.ts assertIssuerReadsOperation: the asker's own gate).
 */
export async function askUnitKit(
    organizationId: string, actor: UnitAskActor, input: AskUnitKitInput, readsOperation: (operationId: unknown) => Promise<void>,
): Promise<{ askId: string }> {
    if (!organizationId) throw new Error('askUnitKit: organizationId is required');
    const unitId = input.unitId;
    if (typeof unitId !== 'number' || !Number.isSafeInteger(unitId) || unitId <= 0) throw new BadRequest("Couldn't load that unit.");
    const unit = await unitInOrg(organizationId, unitId);
    if (!unit) throw crossOrg(organizationId, { unitId });
    assertLeaderOrManager(organizationId, actor, unit);

    const parsed = unitAskLinesOf(input.lines);
    if ('problem' in parsed) throw new BadRequest(parsed.problem);
    const problem = reasonProblem(input.reason, UNIT_ASK_REASON_MAX);
    if (problem) throw new BadRequest(problem === 'Say why.' ? 'Enter a purpose.' : problem);
    const reason = String(input.reason).trim();
    let dueBackAt: string | null = null;
    if (input.dueBackAt !== undefined && input.dueBackAt !== null && input.dueBackAt !== '') {
        const ms = typeof input.dueBackAt === 'string' ? Date.parse(input.dueBackAt) : NaN;
        if (!Number.isFinite(ms)) throw new BadRequest('Invalid due date.');
        if (ms <= Date.now()) throw new BadRequest('The due date must be in the future.');
        dueBackAt = new Date(ms).toISOString();
    }
    await assertQmOperationInOrg(organizationId, input.operationId);
    if (input.operationId !== undefined && input.operationId !== null) await readsOperation(input.operationId);
    const operationId = typeof input.operationId === 'string' ? input.operationId : null;

    const ids = parsed.lines.map((l) => l.inventoryId);
    const { data: kit, error: kitErr } = await supabase.from('quartermaster_inventory').select('id, is_archived')
        .eq('organization_id', organizationId).in('id', ids).limit(UNIT_ASK_LINES_MAX);
    handleSupabaseError({ error: kitErr, message: 'Failed to load the kit' });
    const found = new Map(((kit ?? []) as Array<{ id: number; is_archived: boolean | null }>).map((r) => [Number(r.id), r.is_archived === true]));
    for (const id of ids) {
        if (!found.has(id)) throw crossOrg(organizationId, { inventoryId: id });
        if (found.get(id)) throw new BadRequest('An item on the request is archived. Remove it first.');
    }

    const { data: row, error } = await supabase.from('qm_unit_asks').insert({
        organization_id: organizationId,
        unit_id: unitId,
        requested_by_user_id: actor.id,
        reason,
        operation_uuid: operationId,
        due_back_at: dueBackAt,
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to file the ask' });
    const askId = (row as { id: string }).id;
    const { error: lineErr } = await supabase.from('qm_unit_ask_lines').insert(parsed.lines.map((l) => ({
        organization_id: organizationId,
        ask_id: askId,
        inventory_id: l.inventoryId,
        quantity_each: l.quantityEach,
    })));
    if (lineErr) {
        const { error: backErr } = await supabase.from('qm_unit_asks').delete().eq('id', askId).eq('organization_id', organizationId);
        if (backErr) log.error('an ask whose lines failed was not taken back', { organizationId, askId, code: backErr.code });
        handleSupabaseError({ error: lineErr, message: 'Failed to file the ask' });
    }
    await oweUnitAsk(organizationId, askId, actor.id);
    broadcastToOrg(organizationId, 'qm:issuance_update', {});
    return { askId };
}

// ── Closing ──────────────────────────────────────────────────────────────────────────────────────────

/** Claim-first: only the call that moved `requested` reads back a row. */
async function claimAsk(
    organizationId: string,
    askId: string,
    patch: { status: 'declined' | 'withdrawn'; decided_by: number; decline_reason?: string },
): Promise<{ requesterId: number | null } | null> {
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('qm_unit_asks').update({ ...patch, decided_at: now, updated_at: now })
        .eq('organization_id', organizationId).eq('id', askId).eq('status', 'requested')
        .select('id, requested_by_user_id');
    handleSupabaseError({ error, message: 'Failed to close the ask' });
    const moved = ((data ?? []) as Array<{ id: string; requested_by_user_id: number | null }>)[0];
    return moved ? { requesterId: moved.requested_by_user_id ?? null } : null;
}

/** `qm:withdraw_unit_ask`: the unit's leader or qm:manage. Moved nothing (already decided): `applied: false`, nothing resolved. */
export async function withdrawUnitAsk(organizationId: string, actor: UnitAskActor, rawAskId: unknown): Promise<{ applied: boolean; requesterId: number | null }> {
    if (!organizationId) throw new Error('withdrawUnitAsk: organizationId is required');
    const ask = await askInOrg(organizationId, rawAskId);
    const unit = await unitInOrg(organizationId, ask.unit_id);
    if (!unit) throw crossOrg(organizationId, { unitId: ask.unit_id });
    assertLeaderOrManager(organizationId, actor, unit);
    const moved = await claimAsk(organizationId, ask.id, { status: 'withdrawn', decided_by: actor.id });
    if (!moved) return { applied: false, requesterId: null };
    await resolveQuietly(organizationId, ask.id, { by: 'user', userId: actor.id });
    broadcastToOrg(organizationId, 'qm:issuance_update', {});
    return { applied: true, requesterId: moved.requesterId };
}

/** `qm:decline_unit_ask` (qm:manage): a reason the lead reads behind the link, and only behind it. */
export async function declineUnitAsk(organizationId: string, actorId: number, rawAskId: unknown, rawReason: unknown): Promise<{ applied: boolean; requesterId: number | null }> {
    if (!organizationId) throw new Error('declineUnitAsk: organizationId is required');
    const problem = reasonProblem(rawReason, DECLINE_REASON_MAX);
    if (problem) throw new BadRequest(problem === 'Say why.' ? 'Enter a reason for declining.' : problem);
    const ask = await askInOrg(organizationId, rawAskId);
    const moved = await claimAsk(organizationId, ask.id, { status: 'declined', decided_by: actorId, decline_reason: String(rawReason).trim() });
    if (!moved) return { applied: false, requesterId: null };
    await resolveQuietly(organizationId, ask.id, { by: 'user', userId: actorId });
    broadcastToOrg(organizationId, 'qm:issuance_update', {});
    return { applied: true, requesterId: moved.requesterId };
}

const ASK_PAGE = 200;
const ASK_MAX_PAGES = 100;

/**
 * Every open ask `narrow` picks, closed as `status`, a page at a time; each one's owed rows resolve as it moves. `strict`: the
 * rows resolve BEFORE the move and a failed resolve throws, the ask still open, so the unit's delete stops and its next press finds
 * the ask again (moved first, that press would read nothing open and the CASCADE would leave a badge nobody can clear). Otherwise a
 * failed resolve is logged and the close stands.
 */
async function closeOpenAsks(
    organizationId: string,
    narrow: Readonly<Record<string, string | number>>,
    close: { status: 'wiped' | 'withdrawn'; decidedBy: number | null; resolvedBy: ResolvedBy; strict?: boolean },
): Promise<{ closed: string[]; askers: number[] }> {
    const closed: string[] = [];
    const askers = new Set<number>();
    for (let page = 0; ; page++) {
        if (page >= ASK_MAX_PAGES) throw new Error('closeOpenAsks: the open asks did not end');
        let open = supabase.from('qm_unit_asks').select('id')
            .eq('organization_id', organizationId).eq('status', 'requested');
        for (const [col, val] of Object.entries(narrow)) open = open.eq(col, val);
        const { data, error } = await open.order('id', { ascending: true }).limit(ASK_PAGE);
        handleSupabaseError({ error, message: 'Failed to read the open asks' });
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (ids.length === 0) break;
        if (close.strict) {
            for (const id of ids) await resolveUnitAskOwed(organizationId, id, close.resolvedBy);
        }
        const now = new Date().toISOString();
        const { data: moved, error: moveErr } = await supabase.from('qm_unit_asks')
            .update({ status: close.status, decided_by: close.decidedBy, decided_at: now, updated_at: now })
            .eq('organization_id', organizationId).in('id', ids).eq('status', 'requested')
            .select('id, requested_by_user_id');
        handleSupabaseError({ error: moveErr, message: 'Failed to close the open asks' });
        const gone = (moved ?? []) as Array<{ id: string; requested_by_user_id: number | null }>;
        for (const r of gone) {
            if (!close.strict) await resolveQuietly(organizationId, r.id, close.resolvedBy);
            closed.push(r.id);
            if (r.requested_by_user_id !== null) askers.add(r.requested_by_user_id);
        }
        // Nothing this page moved (each raced to another exit): the next read would find the same rows; stop.
        if (gone.length === 0) break;
    }
    if (closed.length > 0) broadcastToOrg(organizationId, 'qm:issuance_update', {});
    return { closed, askers: [...askers] };
}

/** An era's start: every open ask closes as `wiped` (what it asked for is gone), its owed rows resolved (system:era). */
export function closeUnitAsksForEra(organizationId: string, actorId: number): Promise<{ closed: string[]; askers: number[] }> {
    if (!organizationId) throw new Error('closeUnitAsksForEra: organizationId is required');
    return closeOpenAsks(organizationId, {}, { status: 'wiped', decidedBy: actorId, resolvedBy: { by: 'system', reason: 'era' } });
}

/**
 * A unit's delete, BEFORE the row goes: its open asks are withdrawn and their owed rows resolved, because the key's CASCADE takes
 * the ask and a row naming it would be a permanent badge. Strict: a failure throws and the delete stops.
 */
export function closeUnitAsksOfUnit(organizationId: string, unitId: number): Promise<{ closed: string[]; askers: number[] }> {
    if (!organizationId) throw new Error('closeUnitAsksOfUnit: organizationId is required');
    return closeOpenAsks(organizationId, { unit_id: unitId }, { status: 'withdrawn', decidedBy: null, resolvedBy: { by: 'system', reason: 'unit_deleted' }, strict: true });
}

/** The asker gone (lib/db/logisticsGone.ts): their open asks close. Whether the unit still wants kit is for its next leader to ask. */
export function closeUnitAsksOfMember(organizationId: string, memberId: number): Promise<{ closed: string[]; askers: number[] }> {
    if (!organizationId) throw new Error('closeUnitAsksOfMember: organizationId is required');
    return closeOpenAsks(organizationId, { requested_by_user_id: memberId }, { status: 'withdrawn', decidedBy: null, resolvedBy: { by: 'system', reason: 'member_gone' } });
}

// ── Issue all ────────────────────────────────────────────────────────────────────────────────────────

export interface UnitMember { id: number; name: string }

function askClosed(organizationId: string, askId: string): RenderableDenial {
    return new RenderableDenial('This request has already been decided.', {
        auditEvent: 'qm.unit_ask.closed', clientCode: 'ASK_CLOSED', httpStatus: 409, outcome: 'refused',
        fields: { organizationId, askId },
    });
}

/** The ask a press names: in the org (the denial otherwise) and still open (409 otherwise). */
export async function askForPress(organizationId: string, rawAskId: unknown): Promise<{ askId: string; unitId: number }> {
    if (!organizationId) throw new Error('askForPress: organizationId is required');
    const ask = await askInOrg(organizationId, rawAskId);
    if (ask.status !== 'requested') throw askClosed(organizationId, ask.id);
    return { askId: ask.id, unitId: Number(ask.unit_id) };
}

/**
 * Who is in the unit NOW: live members of this org on this unit, not actively banned (a ban leaves `unit_id` set, and nobody who
 * cannot log in is given kit to return), Clients aside by the system Client ROLE ID. Either read that cannot say throws: fail
 * closed. Read at the press and never kept. Past UNIT_ASK_MEMBERS_MAX the answer is null, never a shorter list.
 */
export async function readUnitMembers(organizationId: string, unitId: number): Promise<UnitMember[] | null> {
    if (!organizationId) throw new Error('readUnitMembers: organizationId is required');
    const clientRoleId = await clientRoleIdOf(organizationId);
    const { data, error } = await supabase.from('users').select('id, name, role_id')
        .eq('organization_id', organizationId).eq('unit_id', unitId)
        .is('deleted_at', null).is('departed_at', null)
        .order('id', { ascending: true }).limit(UNIT_ASK_MEMBERS_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to read the unit' });
    const rows = (data ?? []) as Array<{ id: number; name: string | null; role_id: number | null }>;
    if (rows.length > UNIT_ASK_MEMBERS_MAX) return null;
    const members = rows.filter((r) => r.role_id !== clientRoleId).map((r) => ({ id: Number(r.id), name: r.name ?? 'Member' }));
    const banned = await filterActivelyBanned(organizationId, members.map((m) => m.id)).catch((err: unknown) => {
        throw new Error("Couldn't check the unit for bans. Try again.", { cause: err });
    });
    return members.filter((m) => !banned.has(m.id));
}

const lineName = async (organizationId: string, inventoryId: number): Promise<string | null> => {
    const { data, error } = await supabase.from('qm_unit_ask_lines').select(UNIT_ASK_LINE_SELECT)
        .eq('organization_id', organizationId).eq('inventory_id', inventoryId).limit(1);
    if (error) return null;
    const row = ((data ?? []) as unknown as QmUnitAskLineRow[])[0];
    return row ? toQmUnitAskLine(row).name : null;
};

/** The one call. Every refusal of the function in its words; nothing was written on any of them. */
export async function issueUnitAsk(
    organizationId: string,
    actorId: number,
    askId: string,
    memberIds: readonly number[],
): Promise<{ members: number[]; issuanceIds: number[] }> {
    if (!organizationId) throw new Error('issueUnitAsk: organizationId is required');
    const { data, error } = await supabase.rpc('qm_issue_unit_ask', {
        p_org: organizationId,
        p_ask: askId,
        p_actor: actorId,
        p_members: [...memberIds],
        p_now: new Date().toISOString(),
    });
    if (error) {
        const refusal = await issueRefusal(organizationId, error, { askId }, true);
        if (refusal) throw refusal;
        const word = error.code === 'P0001' ? error.message : '';
        if (word === 'unit_ask_not_open') throw askClosed(organizationId, askId);
        if (word === 'unit_ask_member_moved' || word === 'unit_ask_no_members') {
            throw new RenderableDenial("The unit's members have changed. Nothing was issued. Review and try again.", {
                auditEvent: 'qm.unit_ask.unit_changed', clientCode: 'UNIT_CHANGED', httpStatus: 409, outcome: 'refused',
                fields: { organizationId, askId },
            });
        }
        if (word === 'unit_ask_no_lines') {
            throw new RenderableDenial('This request has no items. Decline it.', {
                auditEvent: 'qm.unit_ask.no_lines', clientCode: 'ASK_EMPTY', httpStatus: 409, outcome: 'refused',
                fields: { organizationId, askId },
            });
        }
        if (word === 'unit_ask_short') {
            const inventoryId = Number(error.details);
            const name = Number.isSafeInteger(inventoryId) ? await lineName(organizationId, inventoryId) : null;
            throw new RenderableDenial(`${name ? `There isn't enough ${name}` : "Not enough stock on one line"} for everyone. Nothing was issued.`, {
                auditEvent: 'qm.unit_ask.short', clientCode: 'UNIT_ASK_SHORT', httpStatus: 409, outcome: 'refused',
                fields: { organizationId, askId },
                data: Number.isSafeInteger(inventoryId) ? { inventoryId } : {},
            });
        }
        handleSupabaseError({ error, message: 'Failed to issue the kit' });
    }
    const r = (data ?? {}) as { members?: unknown; issuances?: unknown };
    const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isSafeInteger(n)) : []);
    broadcastToOrg(organizationId, 'qm:issuance_update', {});
    broadcastToOrg(organizationId, 'qm:inventory_update', {});
    return { members: nums(r.members), issuanceIds: nums(r.issuances) };
}

// ── Reads ────────────────────────────────────────────────────────────────────────────────────────────

async function linesOfAsks(organizationId: string, askIds: readonly string[]): Promise<Map<string, QmUnitAskLine[]>> {
    const out = new Map<string, QmUnitAskLine[]>();
    if (askIds.length === 0) return out;
    const { data, error } = await supabase.from('qm_unit_ask_lines').select(UNIT_ASK_LINE_SELECT)
        .eq('organization_id', organizationId).in('ask_id', [...askIds])
        .order('inventory_id', { ascending: true }).limit(askIds.length * UNIT_ASK_LINES_MAX);
    handleSupabaseError({ error, message: 'Failed to load the lines of the asks' });
    for (const row of (data ?? []) as unknown as QmUnitAskLineRow[]) {
        const list = out.get(row.ask_id) ?? [];
        list.push(toQmUnitAskLine(row));
        out.set(row.ask_id, list);
    }
    return out;
}

/**
 * The asker's own, newest first, for `qm_mine`: every one still with the quartermasters (at most UNIT_ASK_CAP, more is a failed read,
 * so the door's count is whole or unread) and the last ten decided. Raw for the op: the response boundary withholds it (withholdOwnUnitAsks).
 */
export async function readOwnUnitAsks(organizationId: string, viewerId: number): Promise<QmOwnUnitAsk[]> {
    if (!organizationId) throw new Error('readOwnUnitAsks: organizationId is required');
    const [open, decided] = await Promise.all([
        supabase.from('qm_unit_asks').select(UNIT_ASK_SELECT).eq('organization_id', organizationId).eq('requested_by_user_id', viewerId)
            .eq('status', 'requested').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(UNIT_ASK_CAP + 1),
        supabase.from('qm_unit_asks').select(UNIT_ASK_SELECT).eq('organization_id', organizationId).eq('requested_by_user_id', viewerId)
            .neq('status', 'requested').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(OWN_UNIT_ASKS),
    ]);
    handleSupabaseError({ error: open.error ?? decided.error, message: 'Failed to load your unit asks' });
    const openRows = (open.data ?? []) as unknown as QmUnitAskRowWithEmbeds[];
    if (openRows.length > UNIT_ASK_CAP) throw new Error('readOwnUnitAsks: more open asks than one read holds');
    const rows = [...openRows, ...((decided.data ?? []) as unknown as QmUnitAskRowWithEmbeds[])]
        .sort((a, b) => (b.created_at < a.created_at ? -1 : b.created_at > a.created_at ? 1 : b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
    const lines = await linesOfAsks(organizationId, rows.map((r) => r.id));
    return rows.map((r) => toQmOwnUnitAsk(r, lines.get(r.id) ?? []));
}

/** On hand less held per line, archived lines nothing; absent where the line was not found. Throws on a failed read. */
async function freeOf(organizationId: string, inventoryIds: readonly number[]): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    if (inventoryIds.length === 0) return out;
    const { data, error } = await supabase.from('v_qm_inventory_with_qty').select('id, quantity_on_hand, quantity_held, is_archived')
        .eq('organization_id', organizationId).in('id', [...inventoryIds]).limit(inventoryIds.length);
    handleSupabaseError({ error, message: 'Failed to load the shelf' });
    for (const r of (data ?? []) as Array<{ id: number; quantity_on_hand: number | null; quantity_held: number | null; is_archived: boolean | null }>) {
        out.set(Number(r.id), r.is_archived ? 0 : Number(r.quantity_on_hand ?? 0) - Number(r.quantity_held ?? 0));
    }
    return out;
}

/** A unit on the block: its live members, and how many of them the press would issue to (a live kit suspension aside). A read that fails is null. */
async function unitHeadcount(organizationId: string, unitId: number): Promise<{ members: number | null; issuable: number | null }> {
    const known = await readUnitMembers(organizationId, unitId).catch((err) => {
        log.warn('unit asks: a unit could not be read', { organizationId, unitId, err });
        return null;
    });
    if (!known) return { members: null, issuable: null };
    // Loaded here: sanctions reaches Government and the bench, whose imports come back round to this file.
    const { liveSuspensionsAmong } = await import('./sanctions.js');
    const suspended = await liveSuspensionsAmong(organizationId, known.map((m) => m.id), 'kit').catch((err) => {
        log.warn('unit asks: a unit\'s suspensions could not be read', { organizationId, unitId, err });
        return null;
    });
    return { members: known.length, issuable: suspended ? known.length - suspended.size : null };
}

/**
 * `qm_unit_asks` (qm:manage): the open asks, oldest first, each with who is in the unit now and each line against the shelf, worked
 * over who the press would issue to: a line short only for the suspended is not short, because "Issue to the rest" would go. The
 * list itself throws on a failed read (the screen says Unavailable); a figure beside a row that failed is null, and `enough` then
 * says nothing. An op this viewer may not see is withheld, as on the queue. Filtered entirely in SQL, so it carries ListMeta.
 */
export async function readQmUnitAsks(organizationId: string, viewer: KitViewer): Promise<QmUnitAskQueue> {
    if (!organizationId) throw new Error('readQmUnitAsks: organizationId is required');
    const { data, error } = await supabase.from('qm_unit_asks').select(UNIT_ASK_SELECT)
        .eq('organization_id', organizationId).eq('status', 'requested')
        .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(UNIT_ASK_CAP);
    handleSupabaseError({ error, message: 'Failed to load the unit asks' });
    const asks = (data ?? []) as unknown as QmUnitAskRowWithEmbeds[];
    const meta = listMetaOf(asks, UNIT_ASK_CAP);
    if (asks.length === 0) return { rows: [], meta };

    const lines = await linesOfAsks(organizationId, asks.map((a) => a.id));
    const invIds = [...new Set([...lines.values()].flat().map((l) => l.inventoryId))];
    const free = await freeOf(organizationId, invIds).catch((err) => {
        log.warn('unit asks: the shelf figures are unavailable', { organizationId, err });
        return null;
    });
    const headcounts = new Map<number, { members: number | null; issuable: number | null }>();
    for (const unitId of new Set(asks.map((a) => Number(a.unit_id)))) headcounts.set(unitId, await unitHeadcount(organizationId, unitId));
    const visible = await kitOpsVisible(organizationId, viewer, asks.map((a) => ({ operationId: a.operation_uuid ?? null })));

    const rows: QmUnitAskRow[] = asks.map((a) => {
        const base = toQmUnitAskBase(a);
        const { members, issuable } = headcounts.get(base.unitId) ?? { members: null, issuable: null };
        const askLines: QmUnitAskQueueLine[] = (lines.get(a.id) ?? []).map((l) => {
            const f = free?.get(l.inventoryId) ?? null;
            const needed = issuable === null ? null : l.quantityEach * issuable;
            return { ...l, free: f, needed, enough: f === null || needed === null ? null : f >= needed };
        });
        return {
            ...base,
            ...(base.operationId !== null && !visible.has(base.operationId) ? { operationId: null, operationWithheld: true as const } : {}),
            requestedBy: toQmUnitAskRequester(a),
            members,
            issuable,
            lines: askLines,
            enough: askLines.length === 0 || askLines.some((l) => l.enough === null) ? null : askLines.every((l) => l.enough === true),
        };
    });
    return { rows, meta };
}
