/**
 * Booking requests and asks to pledge.
 *
 *   requestBooking  fleet staff ask for a hull for an operation. An ORG-OWNED hull is booked at once (it skips the
 *                   ladder). A member's hull must be PLEDGED or LOAN OUT; Visible is refused in words ("ask them to
 *                   pledge it"); a private hull is not found. The operation must be this org's, readable by the
 *                   officer AND by the owner, not concluded, with a start and an end. The request lapses at the window's
 *                   start or 72 hours after it is sent, whichever is first; at most 10 open on one hull. Its owner gets
 *                   ONE action row (fleetNotices notice 1) — written only together with its resolve paths.
 *   answerBooking   the OWNER says yes or no (never anyone else). Yes is a compare-and-set requested → held that
 *                   meets 008's EXCLUDE: an overlap (23P01) is refused in the clash words and the request STAYS
 *                   requested. Either way the owner's action row resolves (user) and the officer is told.
 *   askClaim        fleet staff ask an owner to pledge (fyi; "Saying no tells nobody"), one hull or every owner of a
 *                   capability whose hulls are private or Visible — unnamed, the reach (a count) said first. At most
 *                   one ask per subject per member per 24 hours.
 * The lapse is the fleet_clock sweep's (lib/db/sweeps/fleet.ts). Withdrawing is fleet:cancel_booking on the request.
 */
import { supabase, handleSupabaseError, isModuleOn } from './common.js';
import { SecurityDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { log as baseLog } from '../log.js';
import {
    createFleetBooking, loadOperation, actorSeesOperation, bookingForActor, clashMessage, emitHullUpdates, toFleetBooking, endIfHullRetired, FLEET_BOOKING_COLS,
    FLEET_BOOKING_MAX_SPAN_MS, assertNoLoanBar, type FleetBookingActor,
} from './fleetBookings.js';
import { isArchivedRow, conditionOf } from '../fleet/condition.js';
import type { ResolvedBy } from '../notificationSpine.js';
import { readHull, hullFactsOf, ownerExcluded, requireClientRoleId, readOrgHulls } from './fleetFilters.js';
import { recordHullEvents } from './fleetHistory.js';
import {
    notifyBookingRequest, notifyRequestOutcome, notifyAskClaim, resolveBookingRequest, hullLabelOf, FLEET_ASK_SOURCE,
} from './fleetNotices.js';
import { memberSeesOperation } from './opPhase.js';
import { REQUESTABLE_LEVELS } from '../fleet/claim.js';
import { capabilityOf, isCapabilityGroup, CAPABILITY_WORDS } from '../fleet/capability.js';
import type { FleetBooking } from '../../types.js';

const log = baseLog.child({ module: 'db.fleetRequests' });

/** Reading 6. */
export const REQUEST_LAPSE_MS = 72 * 60 * 60 * 1000;
export const REQUESTS_OPEN_PER_HULL_MAX = 10;
/** Reading 7: one ask per subject per member a day. */
export const ASK_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const REQUEST_WORDS = Object.freeze({
    notFound: 'Ship not found.',
    opNotFound: 'Operation not found.',
    visible: 'That ship is Visible: its owner has not pledged it. Ask them to pledge it first.',
    retired: "A retired ship can't be booked.",
    concluded: 'That operation has concluded.',
    noWindow: 'The operation needs a start and an end before a ship can be asked for.',
    started: 'That operation has already started.',
    ownerCannotSee: "The ship's owner can't see that operation, so they can't be asked to fly it.",
    tooMany: `That ship already has ${REQUESTS_OPEN_PER_HULL_MAX} requests waiting.`,
    duplicate: 'That ship is already asked for, or booked, for this operation.',
    ownerOnly: "Only the ship's owner can answer this request.",
    answered: 'That request has already been answered or has lapsed.',
    lapsed: 'That request has lapsed.',
    operationsOff: 'Operations is not enabled for this organization.',
    askPledged: 'That ship is already pledged.',
    askOrgOwned: 'An org-owned ship skips the ladder.',
    askSubject: 'Ask about one ship, or pick a capability.',
    askRetired: 'That ship is retired.',
    staffOnly: 'Only fleet staff can do that.',
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : NaN);
    return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
};

function assertStaff(organizationId: string, actor: FleetBookingActor): void {
    if (!permissionSatisfied(actor.permissions ?? [], 'fleet:manage')) {
        throw new SecurityDenial(REQUEST_WORDS.staffOnly, { auditEvent: 'authz.permission_denied', fields: { organizationId, userId: actor.id } });
    }
}

export interface RequestBookingInput {
    organizationId: string;
    userShipId: unknown;
    operationId: unknown;
    actor: FleetBookingActor;
    nowMs?: number;
}

/** See the file comment. Returns the booking: `held` for an org-owned hull, `requested` for a member's. */
export async function requestBooking(input: RequestBookingInput): Promise<FleetBooking> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('requestBooking: organizationId is required');
    assertStaff(organizationId, actor);
    const nowMs = input.nowMs ?? Date.now();

    const hullId = idOf(input.userShipId);
    const row = hullId === null ? null : await readHull(organizationId, hullId);
    const facts = row ? hullFactsOf(row) : null;
    const notFound = () => new SecurityDenial(REQUEST_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, userShipId: hullId } });
    if (!row || !facts) throw notFound();
    const own = !facts.orgOwned && facts.ownerId === actor.id;
    if (!facts.orgOwned && !own) {
        if (facts.claimLevel === 'private') throw notFound();
        if (ownerExcluded(row, await requireClientRoleId(organizationId))) throw notFound();
    }
    if (facts.archived) throw new Error(REQUEST_WORDS.retired);

    if (!(await isModuleOn(organizationId, 'operations'))) throw new Error(REQUEST_WORDS.operationsOff);
    const opId = typeof input.operationId === 'string' && UUID_RE.test(input.operationId) ? input.operationId.toLowerCase() : null;
    const op = opId === null ? null : await loadOperation(organizationId, opId);
    if (!op || !(await actorSeesOperation(organizationId, op, actor))) {
        throw new SecurityDenial(REQUEST_WORDS.opNotFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id } });
    }
    if (op.status === 'Concluded') throw new Error(REQUEST_WORDS.concluded);
    const { data: when, error: whenErr } = await supabase.from('operations')
        .select('type, is_special, scheduled_start, scheduled_end')
        .eq('id', op.id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: whenErr, message: 'Failed to read the operation' });
    const w = when as { type: string | null; is_special: boolean | null; scheduled_start: string | null; scheduled_end: string | null } | null;
    const startMs = w?.scheduled_start ? Date.parse(w.scheduled_start) : NaN;
    const endMs = w?.scheduled_end ? Date.parse(w.scheduled_end) : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > FLEET_BOOKING_MAX_SPAN_MS) throw new Error(REQUEST_WORDS.noWindow);
    if (startMs <= nowMs) throw new Error(REQUEST_WORDS.started);
    const startsAt = new Date(startMs).toISOString();
    const endsAt = new Date(endMs).toISOString();
    // A destroyed hull, a hull out on loan and overdue, or one whose loan holds that window is not asked for.
    await assertNoLoanBar(organizationId, { id: row.id, condition: conditionOf(row) }, actor.id, { startsAt, endsAt }, nowMs);

    // An org-owned hull skips the ladder: fleet staff book it outright. The officer's own hull: they book it.
    if (facts.orgOwned || own) {
        return createFleetBooking({ organizationId, userShipId: row.id, holderKind: 'operation', operationId: op.id, startsAt, endsAt, actor });
    }
    if (!REQUESTABLE_LEVELS.includes(facts.claimLevel)) throw new Error(REQUEST_WORDS.visible);

    // Reading 6: only into an operation the OWNER could open — the guard's own verdict, read now.
    const ownerSees = await memberSeesOperation({
        op: {
            id: op.id, status: op.status as never, type: (w?.type ?? 'Other') as never, ownerId: op.ownerId ?? undefined,
            isSpecial: !!w?.is_special, clearanceLevel: op.clearanceLevel, limitingMarkers: (op.markerIds ?? []).map((id) => ({ id })),
        } as never,
        hostOrgId: organizationId,
    }, facts.ownerId).catch(() => false);
    if (!ownerSees || op.markerIds === null) throw new Error(REQUEST_WORDS.ownerCannotSee);

    const [open, dup] = await Promise.all([
        supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_ship_id', row.id).eq('state', 'requested'),
        supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_ship_id', row.id).eq('holder_kind', 'operation').eq('holder_id', op.id)
            .in('state', ['requested', 'held']),
    ]);
    handleSupabaseError({ error: open.error ?? dup.error, message: 'Failed to read the ship\'s requests' });
    if ((dup.count ?? 1) > 0) throw new Error(REQUEST_WORDS.duplicate);
    if ((open.count ?? REQUESTS_OPEN_PER_HULL_MAX) >= REQUESTS_OPEN_PER_HULL_MAX) throw new Error(REQUEST_WORDS.tooMany);

    const requestedUntil = new Date(Math.min(startMs, nowMs + REQUEST_LAPSE_MS)).toISOString();
    const { data, error } = await supabase.from('fleet_bookings').insert({
        organization_id: organizationId,
        user_ship_id: row.id,
        holder_kind: 'operation',
        holder_id: op.id,
        starts_at: startsAt,
        ends_at: endsAt,
        state: 'requested',
        requested_until: requestedUntil,
        created_by: actor.id,
    }).select(FLEET_BOOKING_COLS).single();
    handleSupabaseError({ error, message: 'Failed to ask for the ship' });
    const booking = toFleetBooking(data as never);
    await endIfHullRetired(organizationId, row.id, booking.id, actor.id);
    // The owner's owed answer — its five resolve paths are answerBooking, the withdraw (fleetBookings), the lapse sweep,
    // the hull retired / removed / its owner gone (cancelHullBookings) and the operation concluded / deleted.
    await notifyBookingRequest(organizationId, { bookingId: booking.id, ownerId: facts.ownerId, userShipId: row.id, hullLabel: hullLabelOf(row) });
    // Read again once the bell row exists: a settle that landed between the insert and the notify (an answer, a
    // withdraw, the operation ending, the hull leaving) resolved nothing — there was no row yet — so it is resolved
    // here. Never left as an open action nobody can clear.
    await settleIfEnded(organizationId, booking.id, facts.ownerId);
    emitHullUpdates(organizationId, [row.id]);
    return booking;
}

/** Who closed a request that is no longer open, as its owed row records it. */
function resolvedByOf(b: { state: string; ended_reason: string | null }, ownerId: number): ResolvedBy {
    if (b.state === 'held' || b.state === 'declined') return { by: 'user', userId: ownerId };
    if (b.state === 'lapsed') return { by: 'system', reason: 'expired' };
    return { by: 'system', reason: b.ended_reason === 'operation_concluded' || b.ended_reason === 'operation_deleted' ? 'cancelled' : 'withdrawn' };
}

/** Resolve a request's owed row when the request is no longer open. A read that fails is logged and leaves it (the owner can still clear it: answerBooking resolves an ended request). */
async function settleIfEnded(organizationId: string, bookingId: string, ownerId: number): Promise<void> {
    const { data, error } = await supabase.from('fleet_bookings').select('state, ended_reason')
        .eq('id', bookingId).eq('organization_id', organizationId).maybeSingle();
    if (error) { log.warn('booking request: not re-read after its notice', { organizationId, code: error.code }); return; }
    const b = data as { state: string; ended_reason: string | null } | null;
    if (b && b.state === 'requested') return;
    await resolveBookingRequest(organizationId, bookingId, b ? resolvedByOf(b, ownerId) : { by: 'system', reason: 'withdrawn' });
}

/** See the file comment. */
export async function answerBooking(input: { organizationId: string; bookingId: unknown; approve: unknown; actor: FleetBookingActor; nowMs?: number }): Promise<FleetBooking> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('answerBooking: organizationId is required');
    if (typeof input.approve !== 'boolean') throw new Error('Say yes or no.');
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const bookingId = typeof input.bookingId === 'string' && UUID_RE.test(input.bookingId) ? input.bookingId.toLowerCase() : null;
    const { data: found, error: readErr } = bookingId === null ? { data: null, error: null } : await supabase.from('fleet_bookings')
        .select('id, user_ship_id, state, ended_reason, created_by, requested_until, starts_at, ends_at')
        .eq('id', bookingId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to read the request' });
    const b = found as { id: string; user_ship_id: number | null; state: string; ended_reason: string | null; created_by: number | null; requested_until: string | null; starts_at: string; ends_at: string } | null;
    if (!b) throw new SecurityDenial('Request not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, bookingId } });
    const hull = b.user_ship_id === null ? null : await readHull(organizationId, b.user_ship_id);
    // The OWNER of a member's hull, and nobody else — not the officer who asked, not fleet staff, not an Admin.
    if (!hull || hull.org_owned || hull.user_id !== actor.id) {
        throw new SecurityDenial(REQUEST_WORDS.ownerOnly, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, bookingId: b.id } });
    }
    // Already settled: the owner's owed row (if a settle missed it) is resolved here, so the owner can always clear it.
    if (b.state !== 'requested') {
        await resolveBookingRequest(organizationId, b.id, resolvedByOf(b, actor.id));
        throw new Error(REQUEST_WORDS.answered);
    }
    // A request on a retired hull: ended, its row resolved, and refused — never approved into a held booking.
    if (isArchivedRow(hull)) {
        const { error: endErr } = await supabase.from('fleet_bookings')
            .update({ state: 'cancelled', ended_at: nowIso, ended_reason: 'hull_retired', ended_by: actor.id })
            .eq('id', b.id).eq('organization_id', organizationId).eq('state', 'requested');
        handleSupabaseError({ error: endErr, message: 'Failed to read the request' });
        await resolveBookingRequest(organizationId, b.id, { by: 'system', reason: 'withdrawn' });
        emitHullUpdates(organizationId, [hull.id]);
        throw new Error(REQUEST_WORDS.retired);
    }

    if (input.approve) {
        if (b.requested_until && b.requested_until <= nowIso) throw new Error(REQUEST_WORDS.lapsed);
        // The approve writes a new held window: what refuses a fresh ask refuses it too (a loan gone overdue since it was
        // asked, whose hold ended at its due date; a hull destroyed since). The request stays requested.
        await assertNoLoanBar(organizationId, { id: hull.id, condition: conditionOf(hull) }, actor.id, { startsAt: b.starts_at, endsAt: b.ends_at }, Date.parse(nowIso));
        const { data, error } = await supabase.from('fleet_bookings')
            .update({ state: 'held', approved_at: nowIso, approved_by: actor.id })
            .eq('id', b.id).eq('organization_id', organizationId).eq('state', 'requested').gt('requested_until', nowIso)
            .select(FLEET_BOOKING_COLS);
        // 23P01: the hull is held elsewhere in that window — the request stays requested, the owner told in words.
        if ((error as { code?: string } | null)?.code === '23P01') {
            throw new Error(await clashMessage(organizationId, hull.id, b.starts_at, b.ends_at, actor));
        }
        handleSupabaseError({ error, message: 'Failed to approve the request' });
        const row = ((data ?? []) as never[])[0];
        if (!row) throw new Error(REQUEST_WORDS.answered);
        await resolveBookingRequest(organizationId, b.id, { by: 'user', userId: actor.id });
        void notifyRequestOutcome(organizationId, { bookingId: b.id, requesterId: b.created_by, outcome: 'approved' });
        const booking = toFleetBooking(row);
        void recordHullEvents(organizationId, [{ userShipId: hull.id, kind: 'booked', actorId: actor.id, operationId: booking.holderKind === 'operation' ? booking.holderId : null }]);
        emitHullUpdates(organizationId, [hull.id]);
        return bookingForActor(organizationId, booking, actor);
    }
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ state: 'declined', ended_at: nowIso, ended_reason: 'declined', ended_by: actor.id })
        .eq('id', b.id).eq('organization_id', organizationId).eq('state', 'requested')
        .select(FLEET_BOOKING_COLS);
    handleSupabaseError({ error, message: 'Failed to decline the request' });
    const row = ((data ?? []) as never[])[0];
    if (!row) throw new Error(REQUEST_WORDS.answered);
    await resolveBookingRequest(organizationId, b.id, { by: 'user', userId: actor.id });
    void notifyRequestOutcome(organizationId, { bookingId: b.id, requesterId: b.created_by, outcome: 'declined' });
    emitHullUpdates(organizationId, [hull.id]);
    return bookingForActor(organizationId, toFleetBooking(row), actor);
}

/** Who was already asked about this subject in the last day (no second ask; a failed read asks nobody). */
async function askedRecently(organizationId: string, subjectKey: string, nowMs: number): Promise<Set<number>> {
    const { data, error } = await supabase.from('notifications')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('source', FLEET_ASK_SOURCE)
        .eq('source_id', subjectKey)
        .gt('created_at', new Date(nowMs - ASK_COOLDOWN_MS).toISOString())
        .order('user_id', { ascending: true })
        .limit(1000);
    if (error) throw error;
    return new Set(((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
}

/**
 * Ask to pledge. `userShipId` asks one hull's owner (a Visible member's hull); `capability` asks every owner of a
 * private or Visible member's hull of that capability, unnamed. `preview` answers the reach (a count) and sends nothing.
 */
export async function askClaim(input: { organizationId: string; actor: FleetBookingActor; userShipId?: unknown; capability?: unknown; preview?: unknown; nowMs?: number })
    : Promise<{ reach: number; sent: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('askClaim: organizationId is required');
    assertStaff(organizationId, actor);
    const nowMs = input.nowMs ?? Date.now();
    const preview = input.preview === true;
    const clientRoleId = await requireClientRoleId(organizationId);
    let owners: number[];
    let subjectKey: string;
    let hullLabel: string | null = null;
    let hullId: number | null = null;
    if (input.userShipId !== undefined && input.userShipId !== null) {
        if (input.capability !== undefined && input.capability !== null) throw new Error(REQUEST_WORDS.askSubject);
        const id = idOf(input.userShipId);
        const row = id === null ? null : await readHull(organizationId, id);
        const facts = row ? hullFactsOf(row) : null;
        if (!row || !facts || (facts.claimLevel === 'private' && !facts.orgOwned) || ownerExcluded(row, clientRoleId)) {
            throw new SecurityDenial(REQUEST_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, userShipId: id } });
        }
        if (facts.orgOwned) throw new Error(REQUEST_WORDS.askOrgOwned);
        if (facts.archived) throw new Error(REQUEST_WORDS.askRetired);
        if (facts.claimLevel !== 'visible') throw new Error(REQUEST_WORDS.askPledged);
        owners = facts.ownerId === actor.id ? [] : [facts.ownerId];
        subjectKey = `hull:${row.id}`;
        hullLabel = hullLabelOf(row);
        hullId = row.id;
    } else if (isCapabilityGroup(input.capability)) {
        const cap = input.capability;
        const rows = await readOrgHulls(organizationId);
        owners = [...new Set(rows.filter((r) => !r.org_owned && !ownerExcluded(r, clientRoleId)
            && (r.claim_level === 'private' || r.claim_level === 'visible') && capabilityOf(r.ship) === cap && r.user_id !== actor.id)
            .map((r) => r.user_id))];
        subjectKey = `cap:${cap}`;
        log.debug('ask to pledge by capability', { organizationId, capability: CAPABILITY_WORDS[cap], reach: owners.length });
    } else {
        throw new Error(REQUEST_WORDS.askSubject);
    }
    const already = await askedRecently(organizationId, subjectKey, nowMs);
    const to = owners.filter((id) => !already.has(id));
    if (preview) return { reach: to.length, sent: 0 };
    await notifyAskClaim(organizationId, { ownerIds: to, subjectKey, hullLabel, userShipId: hullId });
    return { reach: to.length, sent: to.length };
}
