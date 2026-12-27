
import { supabase, handleSupabaseError } from '../common.js';
import { RenderableDenial, SecurityDenial } from '../../errors.js';
import { orderStatusAt } from '../../governmentReadTime.js';
import { GOV_REASON_MAX } from '../../governmentClock.js';
import { assertStructureUnitInOrg } from '../structure.js';
import { broadcastGovernmentUpdate, liveSeatFilter, log, type GovActor } from './internal.js';
import { readLiveSeatsOf, actorHolds, actorIdOf, seatDenial, SEAT_POWER_WORDS } from './seatAuthority.js';
import { assertGovText } from './textLimits.js';

/** The ONE answer for an order a writer cannot touch because it is not there: missing, another org's, or deleted. */
export const ORDER_GONE_WORDS = 'That order is no longer available.';
function orderGone(organizationId: string, orderId: string): RenderableDenial {
    return new RenderableDenial(ORDER_GONE_WORDS, {
        auditEvent: 'government.order.not_available',
        outcome: 'refused',
        clientCode: 'ORDER_GONE',
        httpStatus: 404,
        fields: { organizationId, orderId },
    });
}

/** A member holds a handful of seats; the issuing-authority reads never need more. */
const HELD_SEATS_LIMIT = 100;

// A position the user holds that is authorized to issue orders.
type OrderIssuingPosition = { id: number; name?: string; icon?: string | null; organization_id: string; can_issue_orders: boolean; archived_at?: string | null };

export interface GovernmentOrderInput {
    id?: string;
    issuerPositionId: number;
    number?: string | null;
    title: string;
    preamble?: string | null;
    body: string;
    rationale?: string | null;
    effectiveAt?: string | null;
    expiresAt?: string | null;
    status?: 'draft' | 'active';
    /**
     * Who the order applies to, chosen EXPLICITLY. `appliesToAll: true` is everyone; otherwise `unitIds` names the units
     * (each asserted this org's). A create that names neither is refused: no scope never means everyone.
     */
    appliesToAll?: boolean;
    unitIds?: number[];
    /**
     * The named units AND every unit under them, resolved by the server on this call (unitsUnder; the tree walked in this
     * org, capped) and each written to the order by name. Only a call that carries it walks: a publish carrying it walks
     * the stored scope again, so the order as issued names the tree as it stands then (the record's Issue offers it
     * whenever a named unit has a unit under it the order does not name); a publish without it issues the scope as stored.
     * The caller never supplies that list. Only with named units (never with everyone), a boolean or nothing.
     */
    includeSubUnits?: boolean;
    /** The bill the order carries out (asserted this org's). */
    relatedBillId?: number | null;
}

/** What an order writer hands its handler: the order, whether it went into force, and its scope (for the notice). */
export interface OrderWriteResult {
    id: string;
    status: 'draft' | 'active';
    published: boolean;
    appliesToAll: boolean;
    unitIds: number[];
}

/** The words an order's scope and a revoke refuse with (409 or 400), never a 500. */
export const ORDER_WORDS = Object.freeze({
    scopeRequired: 'Select who the order applies to: everyone or selected units.',
    scopeBoth: 'An order applies to everyone or to selected units, not both.',
    scopeTooMany: 'Select up to 50 units.',
    scopeUnderAll: 'An order to everyone already reaches every unit.',
    scopeUnderTooMany: 'Over 50 units including subunits. Select fewer.',
    publishNoScope: 'Select the units this order applies to before issuing it.',
    revokeReason: 'Enter a reason for revoking the order.',
    revokeReasonTooLong: `The reason can be ${GOV_REASON_MAX} characters at most.`,
    revokeDraft: 'A draft is not in force. Delete it instead.',
    revokeExpired: 'This order has already expired.',
    revokeRevoked: 'This order has already been revoked.',
    revokeGone: 'This order is no longer in force.',
});
/** A scoped order names at most this many units (a unit list, never the org). */
export const ORDER_SCOPE_MAX = 50;

/** A refusal about an order's state or scope, in words (no audit noise for a malformed payload: outcome refused). */
function orderRefusal(words: string, clientCode: string, httpStatus: 400 | 409, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'government.order.refused', outcome: 'refused', clientCode, httpStatus, fields });
}

/** The scope a writer was handed: undefined when it named none (an edit that leaves it alone). */
type ScopeChoice = { appliesToAll: true; unitIds: [] } | { appliesToAll: false; unitIds: number[] };

function scopeChoiceOf(input: Partial<GovernmentOrderInput>, organizationId: string, required: boolean): ScopeChoice | undefined {
    const all = input.appliesToAll;
    const units = input.unitIds;
    const named = all !== undefined || units !== undefined;
    if (!named) {
        if (required) throw orderRefusal(ORDER_WORDS.scopeRequired, 'SCOPE_REQUIRED', 400, { organizationId });
        return undefined;
    }
    if (units !== undefined && (!Array.isArray(units) || units.some((u) => typeof u !== 'number' || !Number.isSafeInteger(u) || u <= 0))) {
        throw orderRefusal(ORDER_WORDS.scopeRequired, 'SCOPE_REQUIRED', 400, { organizationId });
    }
    const list = [...new Set(units ?? [])];
    if (all === true) {
        if (list.length > 0) throw orderRefusal(ORDER_WORDS.scopeBoth, 'SCOPE_BOTH', 400, { organizationId });
        return { appliesToAll: true, unitIds: [] };
    }
    if (all !== undefined && all !== false) throw orderRefusal(ORDER_WORDS.scopeRequired, 'SCOPE_REQUIRED', 400, { organizationId });
    if (list.length === 0) throw orderRefusal(ORDER_WORDS.scopeRequired, 'SCOPE_REQUIRED', 400, { organizationId });
    if (list.length > ORDER_SCOPE_MAX) throw orderRefusal(ORDER_WORDS.scopeTooMany, 'SCOPE_TOO_MANY', 400, { organizationId });
    return { appliesToAll: false, unitIds: list.sort((a, b) => a - b) };
}

/** A unit's snapshot label: its name trimmed, 1 to 80 characters (022's CHECK), "Unit" when it has none. */
const unitLabelOf = (name: string | null | undefined): string => ((name ?? '').trim() || 'Unit').slice(0, 80);

/** `includeSubUnits`: true, false or absent; anything else is refused in words (400). */
function includeSubUnitsOf(input: Partial<GovernmentOrderInput>, organizationId: string): boolean {
    const v = input.includeSubUnits;
    if (v === undefined || v === false) return false;
    if (v === true) return true;
    throw orderRefusal(ORDER_WORDS.scopeRequired, 'SCOPE_REQUIRED', 400, { organizationId });
}

/**
 * Every unit under these (already asserted, this org's) units, by name, resolved on the server: the tree walked down
 * `parent_unit_id` a level at a time, every read org-scoped (so a sub-unit is this org's by the read itself), a unit seen
 * twice (a loop) walked once. The named units and those under them together stay within ORDER_SCOPE_MAX: past it, or on a
 * level read cut at its limit, the order is refused in words (400), never cut to a part.
 */
async function unitsUnder(organizationId: string, named: readonly number[]): Promise<Map<number, string>> {
    const seen = new Set<number>(named);
    const out = new Map<number, string>();
    let frontier = [...seen];
    while (frontier.length > 0) {
        const { data, error } = await supabase.from('units').select('id, name')
            .eq('organization_id', organizationId).in('parent_unit_id', frontier)
            .order('id', { ascending: true }).limit(ORDER_SCOPE_MAX + 1);
        handleSupabaseError({ error, message: 'Could not read the units under them.' });
        const rows = (data ?? []) as Array<{ id: number; name: string | null }>;
        const next: number[] = [];
        for (const u of rows) {
            if (!Number.isSafeInteger(u.id) || seen.has(u.id)) continue;
            seen.add(u.id);
            out.set(u.id, unitLabelOf(u.name));
            next.push(u.id);
        }
        if (rows.length > ORDER_SCOPE_MAX || seen.size > ORDER_SCOPE_MAX) {
            throw orderRefusal(ORDER_WORDS.scopeUnderTooMany, 'SCOPE_TOO_MANY', 400, { organizationId });
        }
        frontier = next;
    }
    return out;
}

/**
 * A unit scope with every unit under it added (labels and ids), or the refusal for an order to everyone. The named
 * units' labels are `units` (asserted by unitLabels); the result is the whole scope to write.
 */
async function withUnitsUnder(organizationId: string, scope: ScopeChoice, units: Map<number, string>): Promise<{ scope: ScopeChoice; units: Map<number, string> }> {
    if (scope.appliesToAll) throw orderRefusal(ORDER_WORDS.scopeUnderAll, 'SCOPE_BOTH', 400, { organizationId });
    const all = new Map(units);
    for (const [id, label] of await unitsUnder(organizationId, scope.unitIds)) all.set(id, label);
    return { scope: { appliesToAll: false, unitIds: [...all.keys()].sort((a, b) => a - b) }, units: all };
}

/**
 * Every unit a scope names is this org's (assertStructureUnitInOrg: a foreign or malformed id is a SecurityDenial, before
 * anything is written), with its name for the snapshot label (1 to 80 characters, 022's CHECK).
 */
async function unitLabels(organizationId: string, unitIds: readonly number[]): Promise<Map<number, string>> {
    for (const id of unitIds) await assertStructureUnitInOrg(organizationId, id);
    const labels = new Map<number, string>();
    if (unitIds.length === 0) return labels;
    const { data, error } = await supabase.from('units').select('id, name')
        .eq('organization_id', organizationId).in('id', [...unitIds]).order('id', { ascending: true }).limit(ORDER_SCOPE_MAX);
    handleSupabaseError({ error, message: 'Could not read the units.' });
    for (const u of (data ?? []) as Array<{ id: number; name: string | null }>) labels.set(u.id, unitLabelOf(u.name));
    for (const id of unitIds) if (!labels.has(id)) throw new Error('Could not read the units.');
    return labels;
}

/** The bill an order names: this org's, or a cross-org denial before it is written. */
async function assertRelatedBillInOrg(organizationId: string, billId: unknown): Promise<number | null> {
    if (billId === undefined || billId === null) return null;
    if (typeof billId !== 'number' || !Number.isSafeInteger(billId) || billId <= 0) {
        throw new SecurityDenial('That bill does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId } });
    }
    const { data, error } = await supabase.from('government_legislation').select('id').eq('id', billId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the bill.' });
    if (!data) {
        throw new SecurityDenial('That bill does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, relatedBillId: billId } });
    }
    return billId;
}

/**
 * Replace an order's scope rows with `units` (inserting the new before removing the old, so a scoped draft never names
 * nothing in between), org-scoped. The caller sets applies_to_all.
 */
async function writeScope(organizationId: string, orderId: string, units: Map<number, string>): Promise<void> {
    const ids = [...units.keys()];
    const { data: existing, error: readError } = await supabase.from('government_order_scopes').select('id, unit_id')
        .eq('organization_id', organizationId).eq('order_id', orderId).order('id', { ascending: true }).limit(ORDER_SCOPE_MAX * 2);
    handleSupabaseError({ error: readError, message: 'Could not read the order\'s units.' });
    const rows = (existing ?? []) as Array<{ id: number; unit_id: number | null }>;
    const have = new Set(rows.map((r) => r.unit_id));
    const add = ids.filter((id) => !have.has(id)).map((id) => ({ organization_id: organizationId, order_id: orderId, unit_id: id, unit_label: units.get(id) as string }));
    if (add.length > 0) {
        const { error } = await supabase.from('government_order_scopes').insert(add);
        handleSupabaseError({ error, message: 'Could not save the order\'s units.' });
    }
    const keep = new Set(ids);
    const drop = rows.filter((r) => r.unit_id === null || !keep.has(r.unit_id)).map((r) => r.id);
    if (drop.length > 0) {
        const { error: dropError } = await supabase.from('government_order_scopes').delete()
            .eq('organization_id', organizationId).eq('order_id', orderId).in('id', drop);
        handleSupabaseError({ error: dropError, message: 'Could not save the order\'s units.' });
    }
}

/** An order's stored scope (applies_to_all and the units still linked). */
async function readScope(organizationId: string, orderId: string): Promise<{ appliesToAll: boolean; unitIds: number[] }> {
    const { data: order, error } = await supabase.from('government_orders').select('applies_to_all')
        .eq('id', orderId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the order.' });
    const appliesToAll = (order as { applies_to_all?: boolean } | null)?.applies_to_all !== false;
    if (appliesToAll) return { appliesToAll: true, unitIds: [] };
    const { data: rows, error: scopeError } = await supabase.from('government_order_scopes').select('unit_id')
        .eq('organization_id', organizationId).eq('order_id', orderId).order('id', { ascending: true }).limit(ORDER_SCOPE_MAX * 2);
    handleSupabaseError({ error: scopeError, message: 'Could not read the order\'s units.' });
    const unitIds = ((rows ?? []) as Array<{ unit_id: number | null }>).map((r) => r.unit_id).filter((u): u is number => typeof u === 'number');
    return { appliesToAll: false, unitIds };
}

/**
 * The positions this member holds IN THIS ORG through a LIVE seat (a seat past its recorded term
 * end issues nothing, at read time — the runner may not have recorded the lapse yet).
 */
async function heldIssuingPositions(userId: number, organizationId: string): Promise<OrderIssuingPosition[]> {
    const seats = supabase.from('government_position_holders')
        .select('position:government_positions!inner(id, name, icon, organization_id, can_issue_orders, archived_at)')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(HELD_SEATS_LIMIT);
    const { data, error } = await liveSeatFilter(seats, new Date().toISOString());
    handleSupabaseError({ error, message: 'Could not read your offices.' });
    return ((data || []) as unknown as Array<{ position: OrderIssuingPosition | null }>)
        .map(r => r.position)
        .filter((p): p is OrderIssuingPosition => p !== null && p !== undefined
            // An abolished office issues nothing.
            && p.organization_id === organizationId && p.can_issue_orders === true && p.archived_at == null);
}

/**
 * Verify caller currently holds a position with can_issue_orders. Throws if not. gov:issue_orders is retired
 * (lib/retiredPermissions.ts); this seat IS the authority, for create, every edit of a draft, and publish.
 */
async function assertCanIssueOrders(userId: number, organizationId: string, positionId?: number): Promise<OrderIssuingPosition> {
    const eligible = (await heldIssuingPositions(userId, organizationId))
        .filter(p => positionId == null || p.id === positionId);
    const first = eligible[0];
    if (!first) {
        // An authorization decision about the CALLER, so it is auditable: someone probing for an issuing position,
        // or holding one in ANOTHER org and trying it here, leaves a record. A 403 in words (seatDenial).
        throw seatDenial(SEAT_POWER_WORDS.issue, 'SEAT_REQUIRED', { organizationId, userId, power: 'issue', positionId: positionId ?? null });
    }
    return first;
}

/** An order's own words, as a new one and an edit of a draft both hold them. */
function assertOrderTexts(organizationId: string, sent: Partial<GovernmentOrderInput>): void {
    assertGovText(organizationId, 'orderNumber', 'The number', sent.number);
    assertGovText(organizationId, 'orderTitle', 'The title', sent.title);
    assertGovText(organizationId, 'orderPreamble', 'The preamble', sent.preamble);
    assertGovText(organizationId, 'orderBody', 'The body', sent.body);
    assertGovText(organizationId, 'orderRationale', 'The rationale', sent.rationale);
}

/**
 * Draft or issue an order (a live issuing seat in its office). The scope is an explicit choice (everyone, or named
 * units, each this org's) and the related bill this org's, all checked before anything is written. The order is written
 * as a draft, its units after it, and only then put in force when asked: a failure on the way leaves no order in force
 * that names nothing (the half-written draft is removed). Returns the order and its scope; `published` is true only when
 * this call put it in force.
 */
export async function createGovernmentOrder(input: GovernmentOrderInput, userId: number, organizationId: string): Promise<OrderWriteResult> {
    if (!organizationId) throw new Error('createGovernmentOrder: organizationId is required');
    assertOrderTexts(organizationId, input);
    if (!input.title?.trim() || !input.body?.trim()) throw new Error('Title and body are required.');

    const pos = await assertCanIssueOrders(userId, organizationId, input.issuerPositionId);
    let scope = scopeChoiceOf(input, organizationId, true) as ScopeChoice;
    const includeSubUnits = includeSubUnitsOf(input, organizationId);
    let units = await unitLabels(organizationId, scope.unitIds);
    // "And the units under it", resolved here (never the caller's list), before anything is written.
    if (includeSubUnits) ({ scope, units } = await withUnitsUnder(organizationId, scope, units));
    const relatedBillId = await assertRelatedBillInOrg(organizationId, input.relatedBillId);

    const wantsActive = input.status === 'active';
    const row = {
        organization_id: organizationId,
        issuer_position_id: pos.id,
        issuer_user_id: userId,
        number: input.number?.trim() || null,
        title: input.title.trim(),
        preamble: input.preamble?.trim() || null,
        body: input.body.trim(),
        rationale: input.rationale?.trim() || null,
        status: 'draft',
        effective_at: input.effectiveAt || null,
        expires_at: input.expiresAt || null,
        issued_at: null,
        applies_to_all: scope.appliesToAll,
        related_bill_id: relatedBillId,
    };
    const { data, error } = await supabase.from('government_orders').insert(row).select('id').single();
    handleSupabaseError({ error, message: 'Failed to create order' });
    const orderId = String((data as { id: string }).id);
    try {
        if (!scope.appliesToAll) await writeScope(organizationId, orderId, units);
        if (wantsActive) await publishDraft(organizationId, orderId, userId, input.effectiveAt);
    } catch (err) {
        // Never leave a half-written order: the draft (its scope rows cascade) goes.
        const { error: undoError } = await supabase.from('government_orders').delete()
            .eq('id', orderId).eq('organization_id', organizationId).eq('status', 'draft');
        if (undoError) log.warn('a half-written order was not removed', { organizationId, orderId, code: undoError.code });
        throw err;
    }
    // A draft is its author's alone (another member's is the one 404), so its id never rides the staff channel.
    broadcastGovernmentUpdate(organizationId, 'order', wantsActive ? orderId : null);
    return { id: orderId, status: wantsActive ? 'active' : 'draft', published: wantsActive, appliesToAll: scope.appliesToAll, unitIds: scope.unitIds };
}

/** Put a draft in force: the status rides the write, so only a draft is published, once. */
async function publishDraft(organizationId: string, orderId: string, userId: number, effectiveAt: string | null | undefined): Promise<void> {
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('government_orders')
        .update({ status: 'active', issued_at: now, effective_at: effectiveAt || now, updated_at: now })
        .eq('id', orderId).eq('organization_id', organizationId).eq('issuer_user_id', userId).eq('status', 'draft')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to issue the order' });
    if (!data || data.length === 0) throw new Error('This order is no longer a draft.');
}

/**
 * Edit a DRAFT. A published order is never edited (revoke and issue a replacement): the status
 * is checked on the read AND carried by the write, so an order published or deleted in between
 * is not touched. `patch.status: 'active'` publishes a draft; it is not a way past the guard.
 *
 * Publishing IS issuing (it stamps `issued_at` and makes the order binding), so it passes the same
 * gate create does: the author must hold the draft's own issuing office through a LIVE seat whose
 * office still has `can_issue_orders`. A draft written while in office is not a way to issue in
 * that office's name after the term lapsed, the seat was ended or the power was switched off.
 * `issuer_position_id` is NOT NULL, so the check is always pinned to that one office.
 */
export async function updateGovernmentOrder(orderId: string, patch: Partial<GovernmentOrderInput>, userId: number, organizationId: string): Promise<OrderWriteResult> {
    if (!organizationId) throw new Error('updateGovernmentOrder: organizationId is required');
    assertOrderTexts(organizationId, patch);

    const { data: existing, error: readError } = await supabase.from('government_orders')
        .select('issuer_user_id, issuer_position_id, status')
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not load the order.' });
    const ex = existing as { issuer_user_id?: number; issuer_position_id?: number | null; status?: string } | null;
    // A draft is its author's alone (listed and read for nobody else), so another member's draft is the same 404 as a
    // missing one; a published order is never edited, whoever asks.
    if (!ex || (ex.status === 'draft' && ex.issuer_user_id !== userId)) throw orderGone(organizationId, orderId);
    if (ex.status !== 'draft') {
        throw new Error('Published orders cannot be edited. Revoke and issue a replacement if needed.');
    }
    // Editing a draft is issuing work, so the author must still hold its issuing office with the power to issue —
    // for every edit, not only the publish. (Deleting your own draft needs no seat: it confers nothing.) Never
    // `undefined` into the gate: with no position id it would accept ANY issuing seat.
    if (typeof ex.issuer_position_id !== 'number') throw orderGone(organizationId, orderId);
    await assertCanIssueOrders(userId, organizationId, ex.issuer_position_id);
    // A new scope (everyone, or named units of this org) and a related bill of this org, checked before any write.
    let scope = scopeChoiceOf(patch, organizationId, false);
    const includeSubUnits = includeSubUnitsOf(patch, organizationId);
    let units = scope ? await unitLabels(organizationId, scope.unitIds) : new Map<number, string>();
    // "And the units under it" on this edit or this publish: the scope it names, or the draft's stored one, with every
    // unit under it resolved now (so an order issued names the tree as it stands at issue). Before any write.
    if (includeSubUnits) {
        if (!scope) {
            const stored = await readScope(organizationId, orderId);
            scope = stored.appliesToAll ? { appliesToAll: true, unitIds: [] } : { appliesToAll: false, unitIds: [...stored.unitIds].sort((a, b) => a - b) };
            units = scope.appliesToAll ? new Map<number, string>() : await unitLabels(organizationId, scope.unitIds);
        }
        ({ scope, units } = await withUnitsUnder(organizationId, scope, units));
    }
    const relatedBillId = patch.relatedBillId !== undefined ? await assertRelatedBillInOrg(organizationId, patch.relatedBillId) : undefined;

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.title !== undefined) updates.title = patch.title.trim();
    if (patch.body !== undefined) updates.body = patch.body.trim();
    if (patch.preamble !== undefined) updates.preamble = patch.preamble?.trim() || null;
    if (patch.rationale !== undefined) updates.rationale = patch.rationale?.trim() || null;
    if (patch.number !== undefined) updates.number = patch.number?.trim() || null;
    if (patch.effectiveAt !== undefined) updates.effective_at = patch.effectiveAt || null;
    if (patch.expiresAt !== undefined) updates.expires_at = patch.expiresAt || null;
    if (relatedBillId !== undefined) updates.related_bill_id = relatedBillId;
    if (scope) updates.applies_to_all = scope.appliesToAll;

    // The draft's own edits (status still draft), then its units, then the publish: a scoped order is never put in
    // force naming nothing.
    const { data, error } = await supabase.from('government_orders').update(updates)
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .eq('issuer_user_id', userId)
        .eq('status', 'draft')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update order' });
    if (!data || data.length === 0) throw new Error('This order is no longer a draft.');
    if (scope) await writeScope(organizationId, orderId, scope.appliesToAll ? new Map() : units);

    const stored = await readScope(organizationId, orderId);
    let published = false;
    if (patch.status === 'active') {
        if (!stored.appliesToAll && stored.unitIds.length === 0) throw orderRefusal(ORDER_WORDS.publishNoScope, 'SCOPE_REQUIRED', 409, { organizationId, orderId });
        await publishDraft(organizationId, orderId, userId, (updates.effective_at as string | null | undefined) ?? null);
        published = true;
    }
    // A draft's edit names no id on the staff channel (it is its author's alone); a publish does.
    broadcastGovernmentUpdate(organizationId, 'order', published ? orderId : null);
    return { id: orderId, status: published ? 'active' : 'draft', published, appliesToAll: stored.appliesToAll, unitIds: stored.unitIds };
}

/** The words a revoke refusal says. */
export const REVOKE_REFUSED_WORDS = 'Only its author while in the office, whoever holds that office now with the power to issue orders, or a government administrator can revoke this order.';

/**
 * Revoke an order IN FORCE. The write carries the status and the expiry, so an order that
 * expired (recorded or not) or was revoked in between is refused rather than overwritten.
 *
 * Who may (gov:issue_orders is retired): the order's author WHILE holding its issuing office (a live seat in it),
 * whoever holds that office now with the power to issue (a live seat in it whose office can issue), or gov:admin. Never
 * gov:manage. gov:admin is what keeps a lapsed author's orders revocable. The revoke is signed with the office when the
 * revoker holds it, and with no office when a government administrator acts outside it.
 */
export async function revokeGovernmentOrder(orderId: string, reason: unknown, actor: GovActor, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('revokeGovernmentOrder: organizationId is required');
    const userId = actorIdOf(actor, organizationId);
    // A reason is required, refused (never cut) past its bound; the revoke is signed below.
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (!text) throw orderRefusal(ORDER_WORDS.revokeReason, 'REASON_REQUIRED', 400, { organizationId, orderId });
    if (text.length > GOV_REASON_MAX) throw orderRefusal(ORDER_WORDS.revokeReasonTooLong, 'REASON_TOO_LONG', 400, { organizationId, orderId });

    const { data: existing, error: readError } = await supabase.from('government_orders')
        .select('issuer_user_id, issuer_position_id, status, expires_at')
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not load the order.' });
    const ex = existing as { issuer_user_id?: number; issuer_position_id?: number; status?: string; expires_at?: string | null } | null;
    // Missing and another org's are the same 404: the read is org-scoped, so a foreign id is simply not here. A draft is
    // its author's alone (listed and read for nobody else), so another member's draft is that 404 too, for gov:admin as
    // well: its status words would say a draft exists under that id.
    if (!ex || (ex.status === 'draft' && ex.issuer_user_id !== userId)) throw orderGone(organizationId, orderId);
    const nowIso = new Date().toISOString();
    const status = orderStatusAt(ex, nowIso);
    // Not in force: refused in words (409), never a 500. The author's own draft is deleted, not revoked.
    if (status === 'draft') throw orderRefusal(ORDER_WORDS.revokeDraft, 'ORDER_NOT_IN_FORCE', 409, { organizationId, orderId });
    if (status === 'expired') throw orderRefusal(ORDER_WORDS.revokeExpired, 'ORDER_NOT_IN_FORCE', 409, { organizationId, orderId });
    if (status === 'revoked') throw orderRefusal(ORDER_WORDS.revokeRevoked, 'ORDER_NOT_IN_FORCE', 409, { organizationId, orderId });
    if (status !== 'active') throw orderRefusal(ORDER_WORDS.revokeGone, 'ORDER_NOT_IN_FORCE', 409, { organizationId, orderId });
    const inOffice = typeof ex.issuer_position_id === 'number'
        ? (await readLiveSeatsOf(organizationId, userId, nowIso)).find((s) => s.positionId === ex.issuer_position_id) ?? null
        : null;
    const mayAsHolder = inOffice !== null && (ex.issuer_user_id === userId || inOffice.powers.has('issue'));
    if (!mayAsHolder && !actorHolds(actor, 'gov:admin')) {
        throw seatDenial(REVOKE_REFUSED_WORDS, 'REVOKE_REFUSED', { organizationId, userId, orderId }, 'authz.ownership.denied');
    }

    const { data, error } = await supabase.from('government_orders').update({
        status: 'revoked',
        revoked_at: nowIso,
        revoked_by_user_id: userId,
        revoked_by_position_id: inOffice ? ex.issuer_position_id : null,
        revoked_reason: text,
        updated_at: nowIso,
    })
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .eq('status', 'active')
        .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to revoke order' });
    // Revoked or expired in between: the same 409 in words.
    if (!data || data.length === 0) throw orderRefusal(ORDER_WORDS.revokeGone, 'ORDER_NOT_IN_FORCE', 409, { organizationId, orderId });
    broadcastGovernmentUpdate(organizationId, 'order', orderId);
}

export async function deleteGovernmentOrder(orderId: string, userId: number, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('deleteGovernmentOrder: organizationId is required');

    const { data: ex, error: readError } = await supabase.from('government_orders')
        .select('issuer_user_id, status')
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not load the order.' });
    const row = ex as { issuer_user_id?: number; status?: string } | null;
    // A draft is its author's alone (listed and read for nobody else), so another member's draft is the same 404 as a
    // missing one. The author and the status ride the delete as well.
    if (!row || (row.status === 'draft' && row.issuer_user_id !== userId)) throw orderGone(organizationId, orderId);
    if (row.status !== 'draft') throw new Error('Only draft orders can be deleted. Revoke published orders instead.');

    // The status rides the delete too: a draft published in between is not deleted.
    const { data, error } = await supabase.from('government_orders').delete()
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .eq('issuer_user_id', userId)
        .eq('status', 'draft')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete order' });
    if (!data || data.length === 0) throw new Error('Only draft orders can be deleted. Revoke published orders instead.');
    // Only a draft is deleted, and a draft's id never rides the staff channel.
    broadcastGovernmentUpdate(organizationId, 'order', null);
}
