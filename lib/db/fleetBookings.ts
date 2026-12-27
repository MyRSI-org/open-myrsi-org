/**
 * Hull bookings. One airframe, one window: Postgres refuses an overlap itself, and this module is
 * the only thing that writes the table.
 *
 * Who books: a member's hull only by its OWNER, into an operation of this org they can see or as an
 * owner reservation; an ORG-OWNED hull by fleet staff (`fleet:manage` — the officer who registered it
 * is recorded, not its owner). An officer who wants a member's pledged hull ASKS. Who ends a held
 * booking: the hull's owner, the booking's creator, or a `fleet:manage` holder; a request is withdrawn
 * by its requester or fleet staff. The operation hooks below (conclude, delete) and the hull hooks
 * (removal, retirement, the owner leaving) are server-internal and never dispatchable; each ends the
 * open REQUESTS too and resolves their owed work (lib/db/fleetNotices.ts resolveBookingRequest).
 *
 * Deliberately free of any lib/db/ops.ts import: ops.ts imports this module for its hooks, so the
 * visibility rule comes from the pure lib/opVisibility.ts instead.
 *
 * Realtime: every write emits `fleet_update { userShipId }`, one per hull touched, never bulk.
 */
import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { viewerCanSeeOperation, type OpVisibility } from '../opVisibility.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { formatUserDate, formatUserDateTime, formatUserTime, getUserTimezoneLabel, isValidTimezone } from '../time.js';
import { log as baseLog } from '../log.js';
import { notifyHullChanged, notifyHullGone, resolveBookingRequest, hullLabelOf } from './fleetNotices.js';
import { recordHullEvents } from './fleetHistory.js';
import { isArchivedRow, conditionOf, type HullCondition } from '../fleet/condition.js';
import { FLEET_REFUSALS } from '../fleet/refusals.js';
import { loanStateOf } from '../fleet/loans.js';
import { fleetRefusal, operationRefsFor, readOpenLoan } from './fleetFilters.js';
import { closedHullsOf } from '../operations/splitBasis.js';
import { operationIdsReaderMaySee } from './opLinkVisibility.js';
import { OperationStatus } from '../../types.js';
import type { Tables } from './rows.js';
import type { FleetBooking, FleetBookingHolderKind, FleetBookingState } from '../../types.js';

const log = baseLog.child({ module: 'db.fleetBookings' });

/** Every column a booking read returns. `organization_id` and `ended_by` stay server-side. */
export const FLEET_BOOKING_COLS = 'id, user_ship_id, holder_kind, holder_id, starts_at, ends_at, state, ended_at, ended_reason, created_by, created_at';

type FleetBookingRow = Pick<Tables<'fleet_bookings'>,
    'id' | 'user_ship_id' | 'holder_kind' | 'holder_id' | 'starts_at' | 'ends_at' | 'state' | 'ended_at' | 'ended_reason' | 'created_by' | 'created_at'>;

/**
 * The vocabularies 008's CHECKs enforce, exported so a parity test can hold the two together. An element (a solo or a
 * crew, one uuid) holds a hull, and its stand-down ends the booking 'stood_down'. createFleetBooking (`fleet:book`) books
 * the first two kinds only; an element's hull is bookElementHull's, reached through `duty:set_hull`. 039; a loan (its
 * uuid) holds a hull from out to due, written and ended only by fleet_lend, fleet_extend_loan and fleet_end_loan.
 */
export const FLEET_BOOKING_HOLDER_KINDS: readonly FleetBookingHolderKind[] = ['operation', 'owner_reserved', 'element', 'loan'];
export const FLEET_BOOKING_STATES: readonly FleetBookingState[] = ['requested', 'held', 'cancelled', 'released', 'declined', 'lapsed'];
export const FLEET_BOOKING_ENDED_REASONS = [
    'cancelled', 'released', 'operation_concluded', 'operation_deleted', 'hull_removed', 'owner_left',
    // A request declined by its owner, lapsed unanswered, withdrawn by its requester.
    'declined', 'lapsed', 'withdrawn', 'hull_retired',
    // The element holding it stood down.
    'stood_down',
] as const;
export type FleetBookingEndedReason = typeof FLEET_BOOKING_ENDED_REASONS[number];

/** A booking may hold a hull for 30 days at most. */
export const FLEET_BOOKING_MAX_SPAN_MS = 30 * 24 * 60 * 60 * 1000;
/** At most this many held bookings still ahead on one hull. */
export const FLEET_BOOKING_MAX_AHEAD_PER_HULL = 50;

/** Markers on one operation. Real ops carry a handful; one over this is never shown to a booker. */
export const OP_MARKER_CAP = 200;
/** PostgREST's per-response ceiling; larger reads page. */
const PAGE_SIZE = 1000;
/** A member's hangar is capped at 1,000 (USER_HANGAR_LIMIT, fleet.ts); five pages is ample headroom. */
const OWNER_HULL_MAX_PAGES = 5;
/** Ids per `.in()` so a long list never builds an over-long request URL. */
const IN_CHUNK = 200;
const INT4_MAX = 2_147_483_647;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The authed caller, built from the dispatcher-injected user (never from a payload field). */
export interface FleetBookingActor {
    id: number;
    permissions?: string[] | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
    timezone?: string | null;
    dateFormat?: string | null;
}

const holderKindOf = (v: string): FleetBookingHolderKind =>
    (FLEET_BOOKING_HOLDER_KINDS as readonly string[]).includes(v) ? v as FleetBookingHolderKind : 'operation';
// An unknown state reads as ended, never as a live hold.
const stateOf = (v: string): FleetBookingState =>
    (FLEET_BOOKING_STATES as readonly string[]).includes(v) ? v as FleetBookingState : 'cancelled';

export function toFleetBooking(row: FleetBookingRow): FleetBooking {
    return {
        id: row.id,
        userShipId: row.user_ship_id,
        holderKind: holderKindOf(row.holder_kind),
        holderId: row.holder_id,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        state: stateOf(row.state),
        endedAt: row.ended_at,
        endedReason: row.ended_reason,
        createdBy: row.created_by,
        createdAt: row.created_at,
    };
}

function assertActor(actor: FleetBookingActor | undefined, fn: string): asserts actor is FleetBookingActor {
    if (!actor || !Number.isInteger(actor.id) || actor.id <= 0) throw new Error(`${fn}: an authenticated actor is required`);
}

function positiveInt(v: unknown): number | null {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    return Number.isInteger(n) && n > 0 && n <= INT4_MAX ? n : null;
}

/** An ISO-ish instant off the wire, as epoch ms; null when it is not one. */
function instantMs(v: unknown): number | null {
    if (typeof v !== 'string' || v.length === 0 || v.length > 64) return null;
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
}

interface HullForBooking { id: number; userId: number; status: string | null; orgOwned: boolean; archived: boolean; label: string; condition: HullCondition }

async function loadHull(organizationId: string, userShipId: number): Promise<HullForBooking | null> {
    const { data, error } = await supabase.from('user_ships')
        .select('id, user_id, status, org_owned, archived_at, custom_name, condition')
        .eq('id', userShipId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the hull' });
    if (!data) return null;
    const row = data as { id: number; user_id: number; status: string | null; org_owned?: boolean | null; archived_at?: string | null; custom_name?: string | null; condition?: string | null };
    return {
        id: row.id, userId: row.user_id, status: row.status, orgOwned: row.org_owned === true,
        archived: row.archived_at != null || row.status === 'Sold', label: hullLabelOf({ custom_name: row.custom_name ?? null }),
        condition: conditionOf({ condition: row.condition ?? null, status: row.status }),
    };
}

/**
 * What a loan or a loss bars, before any new window on a hull is written. A destroyed hull takes no booking ("It was
 * destroyed."); a hull out on a loan past its due date takes no new window ("It is out on loan and overdue."), its hold
 * having ended at the due date. With `window`, a request (which meets no EXCLUDE until its answer) is refused when a
 * loan's hold covers it ("It is out on loan then."). The borrower is never named. Org-scoped; a failed read throws (fail
 * closed).
 */
export async function assertNoLoanBar(
    organizationId: string, hull: { id: number; condition: HullCondition }, actorId: number,
    window?: { startsAt: string; endsAt: string }, nowMs = Date.now(),
): Promise<void> {
    if (!organizationId) throw new Error('assertNoLoanBar: organizationId is required');
    const fields = { userId: actorId, userShipId: hull.id };
    if (hull.condition === 'destroyed') throw fleetRefusal(organizationId, 'HULL_DESTROYED', fields);
    const loan = await readOpenLoan(organizationId, hull.id);
    if (loan && loanStateOf(loan, nowMs) === 'overdue') throw fleetRefusal(organizationId, 'LOAN_OVERDUE', fields);
    if (loan && window) {
        const { count, error } = await supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_ship_id', hull.id).eq('holder_kind', 'loan').eq('holder_id', loan.id)
            .eq('state', 'held').lt('starts_at', window.endsAt).gt('ends_at', window.startsAt);
        handleSupabaseError({ error, message: 'Failed to read the hull\'s loan' });
        if ((count ?? 1) > 0) throw fleetRefusal(organizationId, 'LOAN_HELD', fields);
    }
}

export interface OpForBooking {
    id: string;
    name: string;
    status: string;
    ownerId: number | null;
    clearanceLevel: number | null;
    /** null = more than OP_MARKER_CAP: the list is incomplete, so nobody can be shown to hold them all. */
    markerIds: number[] | null;
}

/** A HOST-org operation (joint ops hosted elsewhere are another org's calendar) with its markers. */
export async function loadOperation(organizationId: string, operationId: string): Promise<OpForBooking | null> {
    const { data, error } = await supabase.from('operations')
        .select('id, name, status, owner_id, clearance_level')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the operation' });
    if (!data) return null;
    const op = data as { id: string; name: string; status: string; owner_id: number | null; clearance_level: number | null };
    // Fail closed: a marker read that errors throws rather than reading as "no markers", and one
    // row over the cap marks the list incomplete rather than checking the actor against part of it.
    const { data: markers, error: markerErr } = await supabase.from('operation_limiting_markers')
        .select('marker_id')
        .eq('operation_id', op.id)
        .order('marker_id', { ascending: true })
        .limit(OP_MARKER_CAP + 1);
    handleSupabaseError({ error: markerErr, message: 'Failed to load the operation' });
    const markerRows = (markers ?? []) as Array<{ marker_id: number }>;
    return {
        id: op.id,
        name: op.name,
        status: op.status,
        ownerId: op.owner_id,
        clearanceLevel: op.clearance_level,
        markerIds: markerRows.length > OP_MARKER_CAP ? null : markerRows.map((m) => m.marker_id),
    };
}

/**
 * Read access to operations AND the op's own clearance/marker rule — the same predicate the op reads use — and a draft only to
 * its staff and its roster. A failed read throws.
 */
export async function actorSeesOperation(organizationId: string, op: OpForBooking, actor: FleetBookingActor): Promise<boolean> {
    if (!actorPassesOperationGate(op, actor)) return false;
    if (op.status !== OperationStatus.Planning) return true;
    const seen = await operationIdsReaderMaySee(organizationId, { ...actor, organizationId }, [op.id]);
    return seen.has(op.id.toLowerCase());
}

function actorPassesOperationGate(op: OpForBooking, actor: FleetBookingActor): boolean {
    const perms = actor.permissions ?? [];
    if (!permissionSatisfied(perms, 'operations:view') && !permissionSatisfied(perms, 'operations:manage')) return false;
    // An incomplete marker list is never checked as if it were whole.
    if (op.markerIds === null) return false;
    const vis: OpVisibility = {
        ownerId: op.ownerId ?? undefined,
        clearanceLevel: op.clearanceLevel,
        limitingMarkers: op.markerIds.map((id) => ({ id })),
    };
    return viewerCanSeeOperation(vis, {
        id: actor.id,
        permissions: perms,
        clearanceLevel: actor.clearanceLevel,
        limitingMarkers: actor.limitingMarkers,
    });
}

/** "24 Sep 26 08:00 pm–11:00 pm UTC", in the actor's own zone and date format (UTC when unset). */
function windowLabel(startIso: string, endIso: string, actor: FleetBookingActor): string {
    const timezone = actor.timezone && isValidTimezone(actor.timezone) ? actor.timezone : 'UTC';
    const prefs = { timezone, dateFormat: actor.dateFormat ?? null };
    const sameDay = formatUserDate(startIso, prefs) === formatUserDate(endIso, prefs);
    const end = sameDay ? formatUserTime(endIso, prefs) : formatUserDateTime(endIso, prefs);
    const zone = getUserTimezoneLabel(prefs);
    return `${formatUserDateTime(startIso, prefs)}–${end}${zone ? ` ${zone}` : ''}`;
}

/**
 * The refusal for a 23P01. It names the other operation only when the actor could read it; any
 * other holder, or a lookup that fails, gets the plain line. Never throws.
 */
export async function clashMessage(organizationId: string, userShipId: number, startsAt: string, endsAt: string, actor: FleetBookingActor): Promise<string> {
    const plain = 'That hull is already booked then.';
    const clash = await clashHolder(organizationId, userShipId, startsAt, endsAt, actor);
    if (clash === null) return plain;
    // A loan's hold reads as the loan, never its borrower.
    if (clash.kind === 'loan') return FLEET_REFUSALS.LOAN_HELD.words;
    if (clash.operationName === null) return plain;
    return `That hull is booked ${windowLabel(clash.startsAt, clash.endsAt, actor)} for ${clash.operationName}.`;
}

/**
 * The held booking a window meets on a hull: its holder kind, its window, and the operation's name only where the
 * actor's own fleet reads name it (operationRefsFor: Operations on, operations:view or manage, clearance and markers,
 * never a draft they do not run, never a PIN operation), else null. Null when none is found or the lookup fails. Never throws.
 */
export async function clashHolder(organizationId: string, userShipId: number, startsAt: string, endsAt: string, actor: FleetBookingActor): Promise<{ kind: string; startsAt: string; endsAt: string; operationName: string | null } | null> {
    try {
        const { data, error } = await supabase.from('fleet_bookings')
            .select('holder_kind, holder_id, starts_at, ends_at')
            .eq('organization_id', organizationId)
            .eq('user_ship_id', userShipId)
            .eq('state', 'held')
            .lt('starts_at', endsAt)
            .gt('ends_at', startsAt)
            .order('starts_at', { ascending: true })
            .limit(1)
            .maybeSingle();
        if (error || !data) return null;
        const other = data as { holder_kind: string; holder_id: string; starts_at: string; ends_at: string };
        const out = { kind: other.holder_kind, startsAt: other.starts_at, endsAt: other.ends_at, operationName: null as string | null };
        if (other.holder_kind !== 'operation' || !UUID_RE.test(other.holder_id)) return out;
        const ref = (await operationRefsFor(organizationId, [other.holder_id], actor)).get(other.holder_id);
        if (ref?.visible) out.operationName = ref.name;
        return out;
    } catch (err) {
        log.warn('booking clash lookup failed', { organizationId, userShipId, err });
        return null;
    }
}

/** One `fleet_update { userShipId }` per distinct hull. */
export function emitHullUpdates(organizationId: string, hullIds: ReadonlyArray<number | null>): void {
    const distinct = new Set(hullIds.filter((id): id is number => typeof id === 'number'));
    for (const userShipId of distinct) void broadcastToOrg(organizationId, 'fleet_update', { userShipId });
}

/**
 * A writer that just put a booking or a request on a hull reads the hull again. Retired meanwhile — its retire's cancels
 * ran before this row existed — the row is ended here ('hull_retired', its owed answer resolved) and the writer refused.
 * A hull that cannot be read, or is gone, counts as retired (fail closed). Together with retireHull cancelling again
 * after its archive, no interleaving leaves an open row on a retired hull.
 */
export async function endIfHullRetired(organizationId: string, userShipId: number, bookingId: string, actorId: number): Promise<void> {
    const { data, error } = await supabase.from('user_ships').select('archived_at, status')
        .eq('id', userShipId).eq('organization_id', organizationId).maybeSingle();
    if (!error && data && !isArchivedRow(data as { archived_at: string | null; status: string | null })) return;
    const { error: endErr } = await supabase.from('fleet_bookings')
        .update({ state: 'cancelled', ended_at: new Date().toISOString(), ended_reason: 'hull_retired', ended_by: actorId })
        .eq('id', bookingId).eq('organization_id', organizationId).in('state', ['held', 'requested']);
    handleSupabaseError({ error: endErr, message: 'Failed to book the hull' });
    await resolveBookingRequest(organizationId, bookingId, { by: 'system', reason: 'withdrawn' });
    emitHullUpdates(organizationId, [userShipId]);
    throw new Error("A retired ship can't be booked.");
}

export interface CreateFleetBookingInput {
    organizationId: string;
    userShipId: unknown;
    holderKind: unknown;
    /** The operation holding the hull, when `holderKind` is 'operation'. */
    operationId?: unknown;
    startsAt: unknown;
    endsAt: unknown;
    actor: FleetBookingActor;
}

/**
 * Book a hull. The refusals, in order: the booking type, the window (parsed, ordered, not over,
 * 30 days at most), the hull (in this org, the actor's own, not sold), the holder (an operation of
 * this org the actor can see, not concluded, with Operations on), the per-hull bound, and last the
 * database's own overlap refusal, mapped to a plain line.
 */
export async function createFleetBooking(input: CreateFleetBookingInput): Promise<FleetBooking> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('createFleetBooking: organizationId is required');
    assertActor(actor, 'createFleetBooking');

    const holderKind = input.holderKind;
    if (holderKind !== 'operation' && holderKind !== 'owner_reserved') throw new Error('Unknown booking type.');

    const startMs = instantMs(input.startsAt);
    const endMs = instantMs(input.endsAt);
    if (startMs === null || endMs === null) throw new Error('Select a start and end time.');
    if (endMs <= startMs) throw new Error('A booking must end after it starts.');
    const nowMs = Date.now();
    if (endMs <= nowMs) throw new Error('That window has already ended.');
    if (endMs - startMs > FLEET_BOOKING_MAX_SPAN_MS) throw new Error('A booking can run 30 days at most.');
    const startsAt = new Date(startMs).toISOString();
    const endsAt = new Date(endMs).toISOString();

    const hull = await hullTheActorMayBook(organizationId, input.userShipId, actor);

    let holderId: string;
    if (holderKind === 'operation') {
        if (!(await isModuleOn(organizationId, 'operations'))) throw new Error('Operations is not enabled for this organization.');
        const opId = typeof input.operationId === 'string' && UUID_RE.test(input.operationId) ? input.operationId : null;
        const op = opId === null ? null : await loadOperation(organizationId, opId);
        // One message for "not in this org" and "not yours to see", so neither is an oracle.
        if (!op) {
            throw new SecurityDenial('Operation not found.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, userId: actor.id },
            });
        }
        if (!(await actorSeesOperation(organizationId, op, actor))) {
            throw new SecurityDenial('Operation not found.', {
                auditEvent: 'authz.clearance.denied',
                fields: { organizationId, userId: actor.id },
            });
        }
        if (op.status === 'Concluded') throw new Error('That operation has concluded.');
        // The stored id, never the payload's spelling: the release hook matches holder_id as text.
        holderId = op.id;
    } else {
        holderId = String(actor.id);
    }

    return holdHull(organizationId, hull, holderKind, holderId, startsAt, endsAt, actor, nowMs);
}

/**
 * The hull a booking names, as the actor may book it (assertHullInOrg first: another org's id, or none, is a
 * SecurityDenial). A member's hull: its owner books it (an officer ASKS — fleetRequests.ts). An org-owned hull: fleet
 * staff book it; the officer who registered it is recorded in user_id and is NOT its owner. Retired: refused.
 */
async function hullTheActorMayBook(organizationId: string, rawId: unknown, actor: FleetBookingActor): Promise<HullForBooking> {
    const hull = await assertHullInOrg(organizationId, rawId, actor.id);
    if (hull.orgOwned) {
        if (!permissionSatisfied(actor.permissions, 'fleet:manage')) {
            throw new SecurityDenial('Only fleet staff can book an org-owned ship.', {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId, userId: actor.id, userShipId: hull.id },
            });
        }
    } else if (hull.userId !== actor.id) {
        throw new SecurityDenial("Only the hull's owner can book it.", {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, userId: actor.id, userShipId: hull.id },
        });
    }
    if (hull.archived) throw new Error("A retired ship can't be booked.");
    await assertNoLoanBar(organizationId, hull, actor.id);
    return hull;
}

/** BOLA guard for a client-supplied hull id: a hull of this org, or a SecurityDenial (`authz.cross_org.denied`). */
export async function assertHullInOrg(organizationId: string, rawId: unknown, actorId: number): Promise<HullForBooking> {
    if (!organizationId) throw new Error('assertHullInOrg: organizationId is required');
    const hullId = positiveInt(rawId);
    const hull = hullId === null ? null : await loadHull(organizationId, hullId);
    if (!hull) {
        throw new SecurityDenial('Hull not found.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId: actorId, userShipId: hullId },
        });
    }
    return hull;
}

/** The held write every holder kind shares: the per-hull bound, the insert (Postgres refuses an overlap), the retire re-read. */
async function holdHull(
    organizationId: string, hull: HullForBooking, holderKind: FleetBookingHolderKind, holderId: string,
    startsAt: string, endsAt: string, actor: FleetBookingActor, nowMs: number,
): Promise<FleetBooking> {
    // Check-then-insert: a burst of parallel non-overlapping bookings can pass this together and
    // land a few over the bound. It is a spam bound, not an invariant; the overlap rule is Postgres's.
    const { count: ahead, error: countErr } = await supabase.from('fleet_bookings')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('user_ship_id', hull.id)
        .eq('state', 'held')
        .gt('ends_at', new Date(nowMs).toISOString());
    handleSupabaseError({ error: countErr, message: 'Failed to book the hull' });
    if ((ahead ?? 0) >= FLEET_BOOKING_MAX_AHEAD_PER_HULL) {
        throw new Error(`That hull already has ${FLEET_BOOKING_MAX_AHEAD_PER_HULL} upcoming bookings, the maximum.`);
    }

    const { data, error } = await supabase.from('fleet_bookings')
        .insert({
            organization_id: organizationId,
            user_ship_id: hull.id,
            holder_kind: holderKind,
            holder_id: holderId,
            starts_at: startsAt,
            ends_at: endsAt,
            state: 'held',
            created_by: actor.id,
        })
        .select(FLEET_BOOKING_COLS)
        .single();
    // 23P01 = exclusion_violation: the hull is already held in an overlapping window.
    if ((error as { code?: string } | null)?.code === '23P01') {
        throw new Error(await clashMessage(organizationId, hull.id, startsAt, endsAt, actor));
    }
    handleSupabaseError({ error, message: 'Failed to book the hull' });
    if (!data) throw new Error('Failed to book the hull');
    await endIfHullRetired(organizationId, hull.id, (data as unknown as FleetBookingRow).id, actor.id);

    emitHullUpdates(organizationId, [hull.id]);
    void recordHullEvents(organizationId, [{ userShipId: hull.id, kind: 'booked', actorId: actor.id, operationId: holderKind === 'operation' ? holderId : null }]);
    return toFleetBooking(data as unknown as FleetBookingRow);
}

// ---------------------------------------------------------------------------
// The element holder (a solo or a crew, one uuid)
// ---------------------------------------------------------------------------

/** An element's held booking still running, as the duty writers read it. */
export interface ElementBooking { id: string; userShipId: number | null; endsAt: string; createdBy: number | null }

/**
 * The held bookings still running of these elements (at most one each: `duty:set_hull` holds one), keyed by the
 * element id. Org-scoped; a failed read throws (the caller decides what "could not tell" reads as).
 */
export async function heldElementBookings(organizationId: string, elementIds: readonly string[]): Promise<Map<string, ElementBooking>> {
    if (!organizationId) throw new Error('heldElementBookings: organizationId is required');
    const out = new Map<string, ElementBooking>();
    const ids = [...new Set(elementIds.filter((id) => typeof id === 'string' && UUID_RE.test(id)).map((id) => id.toLowerCase()))];
    const nowIso = new Date().toISOString();
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const { data, error } = await supabase.from('fleet_bookings')
            .select('id, user_ship_id, holder_id, ends_at, created_by')
            .eq('organization_id', organizationId)
            .eq('holder_kind', 'element')
            .in('holder_id', ids.slice(i, i + IN_CHUNK))
            .eq('state', 'held')
            .gt('ends_at', nowIso)
            .order('ends_at', { ascending: true })
            .limit(PAGE_SIZE);
        handleSupabaseError({ error, message: 'Failed to read the element bookings' });
        for (const r of (data ?? []) as Array<{ id: string; user_ship_id: number | null; holder_id: string; ends_at: string; created_by: number | null }>) {
            if (!out.has(r.holder_id)) out.set(r.holder_id, { id: r.id, userShipId: r.user_ship_id, endsAt: r.ends_at, createdBy: r.created_by });
        }
    }
    return out;
}

export interface BookElementHullInput {
    organizationId: string;
    /** The element the actor is in (the duty writer read their open membership; never a payload's id). */
    elementId: string;
    userShipId: unknown;
    /** The element's stand-down time: its members' latest shift end. */
    endsAt: string;
    actor: FleetBookingActor;
}

/**
 * Book a hull for an element, from now to its stand-down time: the actor's own hull, or an org-owned hull by a
 * `fleet:manage` holder, the rule every booking keeps (hullTheActorMayBook), through the one write (holdHull: the
 * bound, Postgres's overlap refusal, the retire re-read). Server-internal: the duty writer has checked Fleet, the mode
 * and that the actor is in the element; `fleet:book` never reaches this kind (createFleetBooking refuses it).
 */
export async function bookElementHull(input: BookElementHullInput): Promise<FleetBooking> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('bookElementHull: organizationId is required');
    assertActor(actor, 'bookElementHull');
    if (typeof input.elementId !== 'string' || !UUID_RE.test(input.elementId)) throw new Error('bookElementHull: an element id is required');
    const { hull, startsAt, endsAt, nowMs } = await vetElementHull(organizationId, input.userShipId, input.endsAt, actor);
    // The stored id in Postgres's own lower-case form: the triggers' release matches holder_id = element::text.
    return holdHull(organizationId, hull, 'element', input.elementId.toLowerCase(), startsAt, endsAt, actor, nowMs);
}

/** What bookElementHull checks before its write, in one place: the hull the actor may book, then the window. */
async function vetElementHull(organizationId: string, rawId: unknown, rawEndsAt: string, actor: FleetBookingActor): Promise<{ hull: HullForBooking; startsAt: string; endsAt: string; nowMs: number }> {
    const hull = await hullTheActorMayBook(organizationId, rawId, actor);
    const nowMs = Date.now();
    const endMs = instantMs(rawEndsAt);
    if (endMs === null || endMs <= nowMs) throw new Error('That window has already ended.');
    if (endMs - nowMs > FLEET_BOOKING_MAX_SPAN_MS) throw new Error('A booking can run 30 days at most.');
    return { hull, startsAt: new Date(nowMs).toISOString(), endsAt: new Date(endMs).toISOString(), nowMs };
}

/**
 * A hull swap's checks, run while the element's current hull is still held (setElementHull): every refusal
 * bookElementHull gives before its write (another org's id, a hull the actor may not book, a retired one, the window)
 * and the hull already held then (the clash words). Nothing is written. The write itself can still refuse on a race;
 * the caller then holds its old booking again (reholdElementBooking).
 */
export async function assertElementHullBookable(input: Omit<BookElementHullInput, 'elementId'>): Promise<void> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('assertElementHullBookable: organizationId is required');
    assertActor(actor, 'assertElementHullBookable');
    const { hull, startsAt, endsAt } = await vetElementHull(organizationId, input.userShipId, input.endsAt, actor);
    const { count, error } = await supabase.from('fleet_bookings')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('user_ship_id', hull.id)
        .eq('state', 'held')
        .lt('starts_at', endsAt)
        .gt('ends_at', startsAt);
    handleSupabaseError({ error, message: 'Failed to book the hull' });
    if ((count ?? 0) > 0) throw new Error(await clashMessage(organizationId, hull.id, startsAt, endsAt, actor));
}

/**
 * Hold again the element booking this actor released for a swap whose new hull then refused at its write (booked
 * meanwhile, the per-hull bound, a failed write), so a refused swap leaves the element its hull. Only the row this
 * actor released and still released; Postgres refuses it (23P01) when the hull was booked in between. Best-effort:
 * false, logged.
 */
export async function reholdElementBooking(organizationId: string, booking: ElementBooking, actor: FleetBookingActor): Promise<boolean> {
    if (!organizationId) throw new Error('reholdElementBooking: organizationId is required');
    assertActor(actor, 'reholdElementBooking');
    try {
        const { data, error } = await supabase.from('fleet_bookings')
            .update({ state: 'held', ended_at: null, ended_reason: null, ended_by: null })
            .eq('id', booking.id)
            .eq('organization_id', organizationId)
            .eq('holder_kind', 'element')
            .eq('state', 'released')
            .eq('ended_by', actor.id)
            .select('id, user_ship_id');
        if (error) throw new Error(`hold again failed (${error.code ?? 'no code'})`);
        const row = ((data ?? []) as Array<{ id: string; user_ship_id: number | null }>)[0];
        if (!row) return false;
        emitHullUpdates(organizationId, [row.user_ship_id]);
        if (row.user_ship_id !== null) void recordHullEvents(organizationId, [{ userShipId: row.user_ship_id, kind: 'booked', actorId: actor.id, operationId: null }]);
        return true;
    } catch (err) {
        log.warn('a refused hull swap could not hold the element hull again', { organizationId, bookingId: booking.id, err });
        return false;
    }
}

/**
 * End an element's held booking because the actor set another hull or none (`released`). The authority is every
 * booking's (mayEndBooking: its creator, fleet staff, or the hull's owner), so a crew member never takes back a hull
 * another member lent. False when the actor may not end it (nothing written).
 */
export async function releaseElementBooking(organizationId: string, booking: ElementBooking, actor: FleetBookingActor): Promise<boolean> {
    if (!organizationId) throw new Error('releaseElementBooking: organizationId is required');
    assertActor(actor, 'releaseElementBooking');
    const hull = await bookingHull(organizationId, booking.userShipId);
    if (!mayEndBooking({ id: booking.id, user_ship_id: booking.userShipId, created_by: booking.createdBy, state: 'held' }, hull, actor)) return false;
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ state: 'released', ended_at: new Date().toISOString(), ended_reason: 'released', ended_by: actor.id })
        .eq('id', booking.id)
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'element')
        .eq('state', 'held')
        .select('id, user_ship_id');
    handleSupabaseError({ error, message: 'Failed to release the hull' });
    const row = ((data ?? []) as Array<{ id: string; user_ship_id: number | null }>)[0];
    if (!row) return true;   // it ended meanwhile: nothing left to release
    emitHullUpdates(organizationId, [row.user_ship_id]);
    if (row.user_ship_id !== null) void recordHullEvents(organizationId, [{ userShipId: row.user_ship_id, kind: 'released', actorId: actor.id, operationId: null }]);
    return true;
}

/**
 * One hull per element (031 holds it with no index): of the element's held bookings the earliest made stands (created_at,
 * then id) and every other is released, whoever made it. Run after each write that holds one, so of any two the later
 * write's run sees both and ends the same one: exactly one is left whatever the order. Answers the one that stands, null
 * where none is held, undefined where it could not be read (logged; nothing released).
 */
export async function keepOneElementBooking(organizationId: string, elementId: string, actor: FleetBookingActor): Promise<string | null | undefined> {
    if (!organizationId) throw new Error('keepOneElementBooking: organizationId is required');
    assertActor(actor, 'keepOneElementBooking');
    const { data, error } = await supabase.from('fleet_bookings')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'element')
        .eq('holder_id', elementId.toLowerCase())
        .eq('state', 'held')
        .gt('ends_at', new Date().toISOString())
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PAGE_SIZE);
    if (error) {
        log.warn('the element hull holds could not be read', { organizationId, elementId, err: error });
        return undefined;
    }
    const [kept, ...rest] = ((data ?? []) as Array<{ id: string }>).map((b) => b.id);
    if (rest.length > 0) {
        const { data: ended, error: endErr } = await supabase.from('fleet_bookings')
            .update({ state: 'released', ended_at: new Date().toISOString(), ended_reason: 'released', ended_by: actor.id })
            .in('id', rest)
            .eq('organization_id', organizationId)
            .eq('state', 'held')
            .select('user_ship_id');
        if (endErr) log.warn('a second element hull hold could not be released', { organizationId, elementId, err: endErr });
        const hulls = ((ended ?? []) as Array<{ user_ship_id: number | null }>).map((b) => b.user_ship_id).filter((id): id is number => id !== null);
        emitHullUpdates(organizationId, hulls);
        void recordHullEvents(organizationId, hulls.map((userShipId) => ({ userShipId, kind: 'released', actorId: actor.id, operationId: null })));
    }
    return kept ?? null;
}

/**
 * Move an element's held booking to its new stand-down time when that is later (a top-up, a joiner with a later end).
 * Never shortens it. When the hull is booked by someone else from the old end, Postgres refuses (23P01) and the old end
 * stands: the board says when the hull is booked until. Returns whether it moved.
 */
export async function extendElementBooking(organizationId: string, elementId: string, endsAt: string): Promise<boolean> {
    if (!organizationId) throw new Error('extendElementBooking: organizationId is required');
    const endMs = instantMs(endsAt);
    if (typeof elementId !== 'string' || !UUID_RE.test(elementId) || endMs === null) return false;
    const held = (await heldElementBookings(organizationId, [elementId])).get(elementId.toLowerCase());
    if (!held) return false;
    const heldEnd = instantMs(held.endsAt);
    if (heldEnd !== null && heldEnd >= endMs) return false;
    const endIso = new Date(endMs).toISOString();
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ ends_at: endIso })
        .eq('id', held.id)
        .eq('organization_id', organizationId)
        .eq('state', 'held')
        .lt('ends_at', endIso)
        .select('id');
    if ((error as { code?: string } | null)?.code === '23P01') return false;
    handleSupabaseError({ error, message: 'Failed to move the hull booking' });
    const moved = ((data ?? []) as unknown[]).length > 0;
    if (moved) emitHullUpdates(organizationId, [held.userShipId]);
    return moved;
}

export interface EndFleetBookingInput {
    organizationId: string;
    bookingId: unknown;
    actor: FleetBookingActor;
}

/**
 * Cancel a held booking before it is used. The hull's owner, its creator, or `fleet:manage`. An operation's booking whose
 * operation went live is released instead (a hull taken back after go-live flew and earns its hull allowance): its
 * element keeps it, so the close counts it.
 */
export function cancelFleetBooking(input: EndFleetBookingInput): Promise<FleetBooking> {
    return endFleetBooking(input, 'cancelled', 'cancelFleetBooking');
}

/** Release a held booking early (the hull is free again). Same authority as cancel. */
export function releaseFleetBooking(input: EndFleetBookingInput): Promise<FleetBooking> {
    return endFleetBooking(input, 'released', 'releaseFleetBooking');
}

interface BookingAuthRow { id: string; user_ship_id: number | null; created_by: number | null; state: string }

interface BookingHull { userId: number; orgOwned: boolean; label: string }

async function bookingHull(organizationId: string, userShipId: number | null): Promise<BookingHull | null> {
    if (userShipId === null) return null;
    const { data, error } = await supabase.from('user_ships')
        .select('user_id, org_owned, custom_name')
        .eq('id', userShipId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the hull' });
    if (!data) return null;
    const row = data as { user_id: number; org_owned?: boolean | null; custom_name?: string | null };
    return { userId: row.user_id, orgOwned: row.org_owned === true, label: hullLabelOf({ custom_name: row.custom_name ?? null }) };
}

/**
 * A held booking: its creator, fleet staff, or the hull's owner (never the officer who registered an org-owned hull).
 * Its creator or fleet staff withdraw it.
 */
function mayEndBooking(booking: BookingAuthRow, hull: BookingHull | null, actor: FleetBookingActor): boolean {
    if (booking.created_by !== null && booking.created_by === actor.id) return true;
    if (permissionSatisfied(actor.permissions, 'fleet:manage')) return true;
    if (booking.state === 'requested') return false;
    return !!hull && !hull.orgOwned && hull.userId === actor.id;
}

async function endFleetBooking(input: EndFleetBookingInput, outcome: 'cancelled' | 'released', fn: string): Promise<FleetBooking> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    assertActor(actor, fn);

    const bookingId = typeof input.bookingId === 'string' && UUID_RE.test(input.bookingId) ? input.bookingId : null;
    let booking: (BookingAuthRow & { holder_kind: string; holder_id: string }) | null = null;
    if (bookingId !== null) {
        const { data, error } = await supabase.from('fleet_bookings')
            .select('id, user_ship_id, created_by, state, holder_kind, holder_id')
            .eq('id', bookingId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to load the booking' });
        booking = (data as (BookingAuthRow & { holder_kind: string; holder_id: string }) | null) ?? null;
    }
    if (!booking) {
        throw new SecurityDenial('Booking not found.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId: actor.id, bookingId },
        });
    }
    const hull = await bookingHull(organizationId, booking.user_ship_id);
    if (!mayEndBooking(booking, hull, actor)) {
        throw new SecurityDenial("You can't change this booking.", {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, userId: actor.id, bookingId: booking.id },
        });
    }
    if (booking.state !== 'held' && booking.state !== 'requested') throw new Error('That booking has already ended.');
    // A loan's hold ends only with its loan (fleet_end_loan on the return, or the retire). Ended here, the loan would stay open
    // and lent_out true while an operation booked the hull over the loan's window.
    if (booking.holder_kind === 'loan') throw new Error("Record the loan's return to end this booking.");

    // A request is never released (nothing is held): cancelling or releasing one WITHDRAWS it.
    const request = booking.state === 'requested';
    // A hull its operation flew on: an operation's held booking whose operation went live is RELEASED, never cancelled, and
    // its element keeps it, so the close counts it (041's guard: released after go-live). The seat board's withdraw takes the
    // same rule (opSeats.ts withdrawHull). A failed read of the operation throws: nothing is ended.
    const ended: 'cancelled' | 'released' = !request && outcome === 'cancelled' && booking.holder_kind === 'operation'
        && await operationWentLive(organizationId, booking.holder_id) ? 'released' : outcome;
    const patch = request
        ? { state: 'cancelled', ended_at: new Date().toISOString(), ended_reason: 'withdrawn', ended_by: actor.id }
        : { state: ended, ended_at: new Date().toISOString(), ended_reason: ended, ended_by: actor.id };
    // `.eq('state', …)` on the state read makes the end a compare-and-set: of two racing ends, one wins.
    const { data, error } = await supabase.from('fleet_bookings')
        .update(patch)
        .eq('id', booking.id)
        .eq('organization_id', organizationId)
        .eq('state', booking.state)
        .select(FLEET_BOOKING_COLS);
    handleSupabaseError({ error, message: 'Failed to end the booking' });
    const row = ((data ?? []) as unknown as FleetBookingRow[])[0];
    if (!row) throw new Error('That booking has already ended.');

    emitHullUpdates(organizationId, [row.user_ship_id]);
    if (request) {
        // The owner's owed answer goes with the request it was about.
        await resolveBookingRequest(organizationId, booking.id, { by: 'system', reason: 'withdrawn' });
    } else if (row.user_ship_id !== null) {
        void recordHullEvents(organizationId, [{ userShipId: row.user_ship_id, kind: 'released', actorId: actor.id, operationId: row.holder_kind === 'operation' ? row.holder_id : null }]);
        // A held booking of a member's hull ended by someone else: the owner is told.
        if (hull && !hull.orgOwned && hull.userId !== actor.id) {
            void notifyHullChanged(organizationId, { ownerId: hull.userId, userShipId: row.user_ship_id, hullLabel: hull.label, change: 'booking_cancelled' });
        }
    }
    return bookingForActor(organizationId, toFleetBooking(row), actor);
}

/**
 * A booking answered to the member who acted on it: an operation's id stays only when they may see that operation
 * (operationIdsReaderMaySee); otherwise it reads '' (no operation named). A failed read withholds it.
 */
export async function bookingForActor(organizationId: string, booking: FleetBooking, actor: FleetBookingActor): Promise<FleetBooking> {
    if (booking.holderKind !== 'operation' || booking.holderId === '') return booking;
    try {
        const seen = await operationIdsReaderMaySee(organizationId, { ...actor, organizationId }, [booking.holderId]);
        if (seen.has(booking.holderId.toLowerCase())) return booking;
    } catch (err) {
        log.warn('booking answer: its operation withheld, the operation could not be read', { organizationId, kind: err instanceof Error ? err.name : typeof err });
    }
    return { ...booking, holderId: '' };
}

/** Whether an operation went live (`active_start_time` set), read in the org. Not this org's, or no id: false. A failed read throws. */
export async function operationWentLive(organizationId: string, operationId: unknown): Promise<boolean> {
    if (!organizationId) throw new Error('operationWentLive: organizationId is required');
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) return false;
    const { data, error } = await supabase.from('operations')
        .select('active_start_time')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    return !!(data as { active_start_time?: string | null } | null)?.active_start_time;
}

/**
 * The operation hook (server-internal, never dispatchable): end every booking an operation holds.
 * Conclusion RELEASES them ('operation_concluded'); deletion CANCELS them ('operation_deleted').
 * Callers pass the id the org-scoped write returned, so a foreign op id reaches nothing, and the
 * update is org-scoped on its own as well. Reopening a concluded op does not restore them.
 */
export async function releaseOperationBookings(
    organizationId: string,
    operationId: string,
    reason: 'operation_concluded' | 'operation_deleted',
    endedBy: number | null,
): Promise<number> {
    if (!organizationId) throw new Error('releaseOperationBookings: organizationId is required');
    if (!operationId) return 0;
    const state: FleetBookingState = reason === 'operation_concluded' ? 'released' : 'cancelled';
    const nowIso = new Date().toISOString();
    // The operation's open requests end with it (cancelled, the same reason), and their owed answers resolve —
    // FIRST: an owner's approve after this fails its compare-and-set on 'requested', and one before it is a held row
    // the update below ends. Held first would let an approve between the two outlive the operation.
    const requests = await endOperationRequests(organizationId, [operationId], reason, endedBy, nowIso);
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ state, ended_at: nowIso, ended_reason: reason, ended_by: endedBy })
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .eq('holder_id', operationId)
        .eq('state', 'held')
        .select('user_ship_id');
    handleSupabaseError({ error, message: "Failed to end the operation's hull bookings" });
    const rows = (data ?? []) as Array<{ user_ship_id: number | null }>;
    emitHullUpdates(organizationId, [...rows.map((r) => r.user_ship_id), ...requests]);
    // A concluded operation flew its hulls: one signed "flown" line each ("Flown on" counts them).
    if (reason === 'operation_concluded') {
        await recordFlown(organizationId, operationId, rows.map((r) => r.user_ship_id).filter((id): id is number => id !== null), endedBy);
    }
    return rows.length;
}

/** The "flown" lines one operation can hold: its elements' own cap. */
const FLOWN_READ_MAX = 1000;

/**
 * Decision 15: the hulls a close flew are the ones it recorded (operations.closed_hulls, written by the database at the
 * move into Concluded: held at the close, released by a close, or released after go-live, a loan's hold among them) and
 * the operation's own holds this close released. One "flown" line a hull an operation: a hull a re-close finds already
 * written is not written again. Best-effort and never throws: with the record or the lines unread, the released holds
 * alone are written, as before.
 */
async function recordFlown(organizationId: string, operationId: string, released: readonly number[], actorId: number | null): Promise<void> {
    let hulls: number[];
    try {
        const { data: op, error } = await supabase.from('operations').select('closed_hulls')
            .eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw error;
        const closed = closedHullsOf((op as { closed_hulls?: unknown } | null)?.closed_hulls ?? null) ?? [];
        hulls = [...new Set([...released, ...closed.map((h) => h.ship_id)])];
        if (hulls.length === 0) return;
        const { data: had, error: hadErr } = await supabase.from('fleet_hull_events').select('user_ship_id')
            .eq('organization_id', organizationId).eq('operation_id', operationId).eq('kind', 'flown')
            .order('user_ship_id', { ascending: true }).limit(FLOWN_READ_MAX);
        if (hadErr) throw hadErr;
        const already = new Set(((had ?? []) as Array<{ user_ship_id: number }>).map((r) => r.user_ship_id));
        hulls = hulls.filter((id) => !already.has(id));
    } catch (e) {
        log.warn('the hulls an operation flew were not read; its released holds are written as flown', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        hulls = [...new Set(released)];
    }
    void recordHullEvents(organizationId, hulls.map((userShipId) => ({ userShipId, kind: 'flown' as const, actorId, operationId })));
}

/**
 * End the open requests of these operations (cancelled, ended_reason = the operation's), resolving each one's owed
 * answer `system:cancelled`. Returns the hulls touched. Throws on a failed write (the operation write behind it stays).
 */
async function endOperationRequests(organizationId: string, operationIds: readonly string[], reason: 'operation_concluded' | 'operation_deleted', endedBy: number | null, nowIso: string): Promise<Array<number | null>> {
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ state: 'cancelled', ended_at: nowIso, ended_reason: reason, ended_by: endedBy })
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .in('holder_id', [...operationIds])
        .eq('state', 'requested')
        .select('id, user_ship_id');
    handleSupabaseError({ error, message: "Failed to end the operation's hull requests" });
    const ended = (data ?? []) as Array<{ id: string; user_ship_id: number | null }>;
    for (const r of ended) await resolveBookingRequest(organizationId, r.id, { by: 'system', reason: 'cancelled' });
    return ended.map((r) => r.user_ship_id);
}

/**
 * The held bookings of operations that were just DELETED, cancelled the way deleteOperation's
 * releaseOperationBookings cancels one operation's; in one org-scoped write per call (the purge passes one chunk of
 * the ids its own delete returned, at most IN_LIST_CHUNK).
 */
export async function releaseBookingsOfDeletedOperations(organizationId: string, operationIds: readonly string[], endedBy: number | null): Promise<number> {
    if (!organizationId) throw new Error('releaseBookingsOfDeletedOperations: organizationId is required');
    const ids = operationIds.filter((id) => typeof id === 'string' && id.length > 0);
    if (ids.length === 0) return 0;
    const nowIso = new Date().toISOString();
    // The requests FIRST (see releaseOperationBookings): an approve cannot land between the two and outlive the ops.
    const requests = await endOperationRequests(organizationId, ids, 'operation_deleted', endedBy, nowIso);
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ state: 'cancelled', ended_at: nowIso, ended_reason: 'operation_deleted', ended_by: endedBy })
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .in('holder_id', ids)
        .eq('state', 'held')
        .select('user_ship_id');
    handleSupabaseError({ error, message: "Failed to end the operations' hull bookings" });
    const rows = (data ?? []) as Array<{ user_ship_id: number | null }>;
    emitHullUpdates(organizationId, [...rows.map((r) => r.user_ship_id), ...requests]);
    return rows.length;
}

/**
 * End ONE held booking an operation holds. Server-internal; the caller (lib/db/opSeats.ts withdrawHull) has decided who
 * may. The booking must be this org's, held, and held BY this operation: any other row matches nothing and nothing is
 * written (false). Before its window opens it is cancelled; once open, released (the hull is free again). `release`
 * releases it whatever its window.
 */
export async function endOperationBooking(organizationId: string, operationId: string, bookingId: string, endedBy: number | null, opts: { release?: boolean } = {}): Promise<boolean> {
    if (!organizationId) throw new Error('endOperationBooking: organizationId is required');
    if (!UUID_RE.test(operationId) || !UUID_RE.test(bookingId)) return false;
    const { data: row, error: readErr } = await supabase.from('fleet_bookings')
        .select('starts_at')
        .eq('id', bookingId)
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .eq('holder_id', operationId)
        .eq('state', 'held')
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load the booking' });
    if (!row) return false;
    const outcome: 'cancelled' | 'released' = !opts.release && Date.parse((row as { starts_at: string }).starts_at) > Date.now() ? 'cancelled' : 'released';
    // `.eq('state', 'held')` keeps it a compare-and-set: of two racing ends, one wins.
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ state: outcome, ended_at: new Date().toISOString(), ended_reason: outcome, ended_by: endedBy })
        .eq('id', bookingId)
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .eq('holder_id', operationId)
        .eq('state', 'held')
        .select('user_ship_id');
    handleSupabaseError({ error, message: 'Failed to end the booking' });
    const rows = (data ?? []) as Array<{ user_ship_id: number | null }>;
    emitHullUpdates(organizationId, rows.map((r) => r.user_ship_id));
    return rows.length > 0;
}

export const MOVE_BOOKINGS_WORDS = Object.freeze({
    clash: 'A hull on this operation is booked elsewhere then. Withdraw it or pick another time.',
    span: 'A booking can run 30 days at most.',
    window: 'An operation with hulls needs a start and an end.',
    loan: "A borrowed hull on this operation isn't on loan at that time. Withdraw it or select a time within the loan.",
    destroyed: 'A hull on this operation was destroyed. Withdraw it first.',
    overdue: 'A hull on this operation is overdue from loan. Withdraw it first.',
    lent: 'A hull on this operation is on loan at that time. Withdraw it or select another time.',
});

/** An operation's elements one read holds (its seat board's own cap). */
const OP_ELEMENTS_MAX = 1000;

/**
 * An element that rides a loan's hold moves only inside that loan. The operation's elements are read (this op's, the
 * caller's org already checked), then the loan holds among their bookings in this org: a new window any hold does not
 * cover refuses the whole move, so a lent hull never ends up on an operation outside its loan (and the owner can never
 * book the same airframe over the hours the operation moved to).
 */
async function assertLoanRidesCover(organizationId: string, operationId: string, startsAt: string | null, endsAt: string | null): Promise<void> {
    const { data: slots, error: slotsErr } = await supabase.from('operation_ship_slots').select('fleet_booking_id')
        .eq('operation_id', operationId).order('id', { ascending: true }).limit(OP_ELEMENTS_MAX);
    handleSupabaseError({ error: slotsErr, message: "Failed to read the operation's hulls" });
    const ids = [...new Set(((slots ?? []) as Array<{ fleet_booking_id: string | null }>).map((r) => r.fleet_booking_id).filter((v): v is string => !!v))];
    if (ids.length === 0) return;
    const { data: holds, error: holdsErr } = await supabase.from('fleet_bookings').select('id, starts_at, ends_at')
        .eq('organization_id', organizationId).eq('holder_kind', 'loan').eq('state', 'held').in('id', ids)
        .order('id', { ascending: true }).limit(ids.length);
    handleSupabaseError({ error: holdsErr, message: "Failed to read the operation's hulls" });
    const rides = (holds ?? []) as Array<{ starts_at: string; ends_at: string }>;
    if (rides.length === 0) return;
    const startMs = instantMs(startsAt);
    const endMs = instantMs(endsAt);
    if (startMs === null || endMs === null || endMs <= startMs) throw new Error(MOVE_BOOKINGS_WORDS.window);
    if (rides.some((hd) => startMs < Date.parse(hd.starts_at) || endMs > Date.parse(hd.ends_at))) throw new Error(MOVE_BOOKINGS_WORDS.loan);
}

/** A loan bar met by a hull the operation moves, in the operation's words. */
const MOVE_BAR_WORDS: Partial<Record<string, string>> = {
    HULL_DESTROYED: MOVE_BOOKINGS_WORDS.destroyed, LOAN_OVERDUE: MOVE_BOOKINGS_WORDS.overdue, LOAN_HELD: MOVE_BOOKINGS_WORDS.lent,
};

/**
 * Each hull the operation's own bookings name meets assertNoLoanBar at the new window, as a new booking would (a destroyed
 * hull, one out on loan and overdue, a loan's hold over the window), before anything moves. Org-scoped; a failed read
 * throws.
 */
async function assertMovedHullsFree(organizationId: string, operationId: string, window: { startsAt: string; endsAt: string }): Promise<void> {
    const { data, error } = await supabase.from('fleet_bookings').select('user_ship_id')
        .eq('organization_id', organizationId).eq('holder_kind', 'operation').eq('holder_id', operationId)
        .in('state', ['held', 'requested']).order('id', { ascending: true }).limit(OP_ELEMENTS_MAX);
    handleSupabaseError({ error, message: "Failed to read the operation's hull bookings" });
    const ids = [...new Set(((data ?? []) as Array<{ user_ship_id: number | null }>).map((r) => r.user_ship_id).filter((v): v is number => typeof v === 'number'))];
    if (ids.length === 0) return;
    const { data: hulls, error: hullErr } = await supabase.from('user_ships').select('id, condition, status')
        .eq('organization_id', organizationId).in('id', ids).order('id', { ascending: true }).limit(ids.length);
    handleSupabaseError({ error: hullErr, message: "Failed to read the operation's hulls" });
    for (const row of (hulls ?? []) as Array<{ id: number; condition: string | null; status: string | null }>) {
        try {
            await assertNoLoanBar(organizationId, { id: row.id, condition: conditionOf(row) }, 0, window);
        } catch (e) {
            const words = e instanceof RenderableDenial && e.clientCode ? MOVE_BAR_WORDS[e.clientCode] : undefined;
            throw words ? new Error(words) : e;
        }
    }
}

/**
 * Move every booking it holds to its new window in ONE statement, so an overlap anywhere refuses the whole move
 * (Postgres's 23P01) and nothing moves. Server-internal; the caller writes the new schedule only after this
 * returns. Returns how many bookings moved (0 when the operation holds none). An element on a loan's hold moves
 * only inside the loan.
 */
export async function moveOperationBookings(organizationId: string, operationId: string, startsAt: string | null, endsAt: string | null): Promise<number> {
    if (!organizationId) throw new Error('moveOperationBookings: organizationId is required');
    if (!UUID_RE.test(operationId)) return 0;
    await assertLoanRidesCover(organizationId, operationId, startsAt, endsAt);
    const { count, error: countErr } = await supabase.from('fleet_bookings')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .eq('holder_id', operationId)
        .in('state', ['held', 'requested']);
    handleSupabaseError({ error: countErr, message: "Failed to read the operation's hull bookings" });
    if (!count) return 0;
    const startMs = instantMs(startsAt);
    const endMs = instantMs(endsAt);
    if (startMs === null || endMs === null || endMs <= startMs) throw new Error(MOVE_BOOKINGS_WORDS.window);
    if (endMs - startMs > FLEET_BOOKING_MAX_SPAN_MS) throw new Error(MOVE_BOOKINGS_WORDS.span);
    await assertMovedHullsFree(organizationId, operationId, { startsAt: new Date(startMs).toISOString(), endsAt: new Date(endMs).toISOString() });
    // The operation's open requests move with it.
    const { data, error } = await supabase.from('fleet_bookings')
        .update({ starts_at: new Date(startMs).toISOString(), ends_at: new Date(endMs).toISOString() })
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'operation')
        .eq('holder_id', operationId)
        .in('state', ['held', 'requested'])
        .select('user_ship_id');
    if ((error as { code?: string } | null)?.code === '23P01') throw new Error(MOVE_BOOKINGS_WORDS.clash);
    handleSupabaseError({ error, message: "Failed to move the operation's hull bookings" });
    const rows = (data ?? []) as Array<{ user_ship_id: number | null }>;
    emitHullUpdates(organizationId, rows.map((r) => r.user_ship_id));
    return rows.length;
}

/**
 * The hull hook (server-internal, never dispatchable): end the held bookings AND the open requests on these hulls.
 * 'hull_removed' / 'hull_retired' end every open row, because a hull delete nulls the booking's hull and 020 refuses
 * an open (held or requested) booking with no hull, and a retired hull can never be flown; call it with EXACTLY the
 * hulls the caller is allowed to remove or retire. 'owner_left' (with `onlyAhead`) ends only the ones still ahead, so
 * expired holds stay as history. Each request's owed answer resolves `system:withdrawn`; with `notifyBookers` the
 * officers whose booking or request ended are told (notice 6). Throws on a failed write so the hull write behind it
 * never runs half-done.
 */
export async function cancelHullBookings(
    organizationId: string,
    userShipIds: readonly number[],
    reason: 'hull_removed' | 'hull_retired' | 'owner_left',
    endedBy: number | null,
    opts: { emit?: boolean; onlyAhead?: boolean; notifyBookers?: boolean } = {},
): Promise<number> {
    if (!organizationId) throw new Error('cancelHullBookings: organizationId is required');
    const ids = [...new Set(userShipIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (ids.length === 0) return 0;
    const nowIso = new Date().toISOString();
    const ended: Array<{ id: string; user_ship_id: number | null; state: string; created_by: number | null }> = [];
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const chunk = ids.slice(i, i + IN_CHUNK);
        // Requests FIRST: an owner's approve between the two writes would otherwise turn a request into a held booking
        // this call never sees (releaseOperationBookings has the same order).
        for (const from of ['requested', 'held'] as const) {
            // Never a loan's hold. It ends only with its loan (fleet_end_loan: the return, or the retire and remove, which
            // end the loan FIRST); an owner leaving keeps their lent hull's loan, hold and lent_out standing.
            let q = supabase.from('fleet_bookings')
                .update({ state: 'cancelled', ended_at: nowIso, ended_reason: reason, ended_by: endedBy })
                .eq('organization_id', organizationId)
                .in('user_ship_id', chunk)
                .eq('state', from)
                .neq('holder_kind', 'loan');
            if (opts.onlyAhead) q = q.gt('ends_at', nowIso);
            const { data, error } = await q.select('id, user_ship_id, created_by');
            handleSupabaseError({ error, message: 'Failed to cancel the hull bookings' });
            ended.push(...((data ?? []) as Array<{ id: string; user_ship_id: number | null; created_by: number | null }>).map((r) => ({ ...r, state: from })));
        }
    }
    for (const r of ended) {
        if (r.state === 'requested') await resolveBookingRequest(organizationId, r.id, { by: 'system', reason: 'withdrawn' });
    }
    if (opts.notifyBookers) {
        void notifyHullGone(organizationId, { bookerIds: ended.map((r) => r.created_by).filter((id): id is number => id !== null && id !== endedBy) });
    }
    if (opts.emit !== false) emitHullUpdates(organizationId, ended.map((r) => r.user_ship_id));
    return ended.length;
}

/**
 * The departure hook (server-internal): a member who leaves takes their hulls out of every booking
 * still ahead ('owner_left'). The hulls themselves stay; deleteUser is a soft delete.
 */
export async function cancelOwnerHullBookings(organizationId: string, ownerUserId: number): Promise<number> {
    if (!organizationId) throw new Error('cancelOwnerHullBookings: organizationId is required');
    if (!Number.isInteger(ownerUserId) || ownerUserId <= 0) return 0;
    const hullIds: number[] = [];
    for (let page = 0; page < OWNER_HULL_MAX_PAGES; page++) {
        const from = page * PAGE_SIZE;
        const { data, error } = await supabase.from('user_ships')
            .select('id, org_owned')
            .eq('organization_id', organizationId)
            .eq('user_id', ownerUserId)
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1);
        handleSupabaseError({ error, message: "Failed to read the member's hulls" });
        const batch = (data ?? []) as Array<{ id: number; org_owned?: boolean | null }>;
        // An org-owned hull is the org's — the officer who registered it leaving ends none of its bookings.
        hullIds.push(...batch.filter((r) => r.org_owned !== true).map((r) => r.id));
        if (batch.length < PAGE_SIZE) break;
    }
    return cancelHullBookings(organizationId, hullIds, 'owner_left', null, { onlyAhead: true });
}
