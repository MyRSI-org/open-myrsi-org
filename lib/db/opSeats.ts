/**
 * A seat is optional since the Operations rework: "I'm in" is the roster row, and a seat still puts you on
 * it. operation_take_seat writes the hold, the seat log and the roster row in one call, and the DATABASE
 * holds capacity (the trigger) and one seat each (the unique index), so two members racing for the last
 * seat end with one in it and one told, in words. An Ask-first seat (021) is asked for instead (the section
 * at the end of this file). A commander's override (assign / remove) goes through the same functions with
 * the officer as the actor, which the seat log keeps. Nothing here drops a seat on its own: a lapsed duty
 * shift keeps it.
 *
 * An element's hull is a fleet_bookings row: booked by the hull's owner for the operation's
 * window, refused by Postgres on an overlap (23P01, fleetBookings' own words), and pointed at by
 * operation_ship_slots.fleet_booking_id. Withdrawing ends the booking (holder must be this op). No
 * free-text hull is ever written (`ship_utilized` has no writer here).
 *
 * Every function is server-internal and runs AFTER the write guard (lib/db/opPhase.ts): the operation
 * is the host org's, and the caller may do this to it.
 */
import { supabase, handleSupabaseError, isModuleOn } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { OPERATION_PHASE_WORDS } from '../operations/phase.js';
import { createFleetBooking, endOperationBooking, operationWentLive, type FleetBookingActor } from './fleetBookings.js';
import { isBorrowerOfHold, loanHoldToBring } from './fleetLoans.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { userHoldsPermission } from './permissionHolders.js';
import { resolveNotifications } from './notifications.js';
import { assertGuestNotClient } from './opGuests.js';
import { chunksOf } from './exactReads.js';
import { readSeatHoldings } from './certCurrency.js';
import { SEAT_CERT_WORDS, SEAT_NEEDS_CERT } from '../operations/seatCertificate.js';
import { log as baseLog } from '../log.js';
import { auditId, recordGoneDenial } from './recordGone.js';
import type { OperationHull } from '../../types.js';

const log = baseLog.child({ module: 'db.opSeats' });

export const SEAT_WORDS = Object.freeze({
    full: 'That seat was just taken.',
    ship: 'Pick a seat, not the ship.',
    twoSeats: 'You already hold a seat on this operation.',
    pickSeat: 'Pick a seat.',
    held: (n: number) => `${n === 1 ? '1 person holds a seat' : `${n} people hold seats`} here. Move them first.`,
    notAllowed: "They aren't in an org on this operation.",
    cantOpen: "They can't open operations, so they couldn't see their seat.",
    /** They can open operations, but not this one (its clearance or its markers). */
    cantSee: "They can't open this operation, so they couldn't see their seat.",
    windowFirst: 'Set how long the operation runs first.',
    elementOnly: 'Bring a hull to an element, not a seat.',
    hullTaken: 'This element already has a hull. Withdraw it first.',
    noHull: 'This element has no hull.',
    fleetOff: 'Fleet is not enabled for this organization.',
    notYourHull: "You can't withdraw that hull.",
});

/** The same rule as a seat's, said of the roster (operation:add_participant puts them on it without a seat). */
export const ROSTER_WORDS = Object.freeze({
    cantOpen: "They can't open operations, so they can't be added to one.",
    /** They can open operations, but not this one (its clearance or its markers). */
    cantSee: "They can't open this operation, so they can't be added to it.",
});

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
/** A slot id off the wire (number or numeric string), or null. */
export function slotIdOf(v: unknown): number | null {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
}

const seatDenial = (message: string, clientCode: string, fields: Record<string, unknown>): RenderableDenial =>
    new RenderableDenial(message, { auditEvent: 'operations.seat.refused', outcome: 'refused', clientCode, httpStatus: 409, fields });

type PgErr = { code?: string; message?: string } | null;

/** The functions' refusals, in words. Anything else is the caller's handleSupabaseError. */
function seatRefusal(error: PgErr, fields: Record<string, unknown>): Error | null {
    if (!error) return null;
    if (error.code === '23505') return seatDenial(SEAT_WORDS.twoSeats, 'SEAT_ONE_EACH', fields);
    if (error.code !== 'P0001') return null;
    switch (error.message) {
        case 'seat_full': return seatDenial(SEAT_WORDS.full, 'SEAT_FULL', fields);
        case 'seat_is_ship': return seatDenial(SEAT_WORDS.ship, 'SEAT_IS_SHIP', fields);
        case 'op_concluded': return seatDenial(OPERATION_PHASE_WORDS.concluded, 'OP_CONCLUDED', fields);
        case 'operation_settled': return seatDenial(OPERATION_PHASE_WORDS.settled, 'OPERATION_SETTLED', fields);
        case 'seat_missing':
        case 'op_missing':
            return new SecurityDenial("That seat isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields });
        default: return null;
    }
}

/** Claim, move to, or (an officer) seat someone in a seat. One call; the database holds the rules. */
export async function takeSeat(hostOrgId: string, operationId: string, slotId: unknown, userId: number, actorId: number): Promise<{ slotId: number; movedFrom: number | null }> {
    if (!hostOrgId) throw new Error('takeSeat: hostOrgId is required');
    const sid = slotIdOf(slotId);
    if (!sid) throw seatDenial(SEAT_WORDS.pickSeat, 'SEAT_REQUIRED', { operationId });
    const { data, error } = await supabase.rpc('operation_take_seat', {
        p_org: hostOrgId, p_op: operationId, p_slot: sid, p_user: userId, p_actor: actorId,
    });
    const refused = seatRefusal(error as PgErr, { organizationId: hostOrgId, operationId, slotId: sid, userId });
    if (refused) throw refused;
    handleSupabaseError({ error, message: 'Failed to take the seat' });
    const row = (Array.isArray(data) ? data[0] : data) as { slot_id?: number; moved_from?: number | null } | null;
    return { slotId: Number(row?.slot_id ?? sid), movedFrom: row?.moved_from == null ? null : Number(row.moved_from) };
}

/** Which of these certificates are this org's. A failed read throws: it cannot tell which are not. */
export async function seatCertificatesInOrg(organizationId: string, certificationIds: readonly number[]): Promise<Set<number>> {
    if (!organizationId) throw new Error('seatCertificatesInOrg: organizationId is required');
    const found = new Set<number>();
    for (const chunk of chunksOf([...new Set(certificationIds)])) {
        const { data, error } = await supabase.from('certifications')
            .select('id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        handleSupabaseError({ error, message: "Couldn't check the seat's certificate" });
        for (const r of (data ?? []) as Array<{ id: number }>) found.add(r.id);
    }
    return found;
}

/** The one denial for a certificate that is not the org's: foreign, missing or deleted. */
export function seatCertificateDenial(organizationId: string, certificationId: number): SecurityDenial {
    return new SecurityDenial(SEAT_CERT_WORDS.notInOrg, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, certificationId } });
}

/**
 * Certificates a seat writer was handed, each one this org's before anything is written (a client-supplied key into a
 * structure table; operation_ship_slots has no org column, so this assert holds the org). A foreign, missing or deleted id
 * is the one SecurityDenial: one audit line, no write. A failed read throws.
 */
export async function assertSeatCertificatesInOrg(organizationId: string, certificationIds: readonly number[]): Promise<void> {
    if (!organizationId) throw new Error('assertSeatCertificatesInOrg: organizationId is required');
    const found = await seatCertificatesInOrg(organizationId, certificationIds);
    const missing = certificationIds.find((id) => !found.has(id));
    if (missing !== undefined) throw seatCertificateDenial(organizationId, missing);
}

export interface SeatCertShort {
    slotId: number;
    certificationId: number;
    name: string;
    /** Held, past its refresh interval. */
    stale: boolean;
}

/**
 * Does this host-org member fall short of the certificate this seat names? Null: the seat names none, they are already in this
 * seat, they hold it and it is current, or nobody could tell. Already in it is operation_take_seat's "nothing moves and nothing
 * is logged", which that call answers the same as a real take, so ask BEFORE the take: after it, everyone is in the seat. The
 * Academy off is silent: the switch is read first and nothing of the Academy's after it. ADVICE ONLY: a read that fails here
 * refuses nobody and warns nobody, it only logs. Never asked about an ally's member: their certificates are another org's (the
 * caller holds that, as Fleet's crew test does).
 */
export async function seatCertificateShort(hostOrgId: string, operationId: string, slotId: unknown, userId: number, nowMs: number = Date.now()): Promise<SeatCertShort | null> {
    if (!hostOrgId) throw new Error('seatCertificateShort: hostOrgId is required');
    const sid = slotIdOf(slotId);
    if (!sid) return null;
    try {
        if (!(await isModuleOn(hostOrgId, 'academy'))) return null;
        const { data: slot, error: slotError } = await supabase.from('operation_ship_slots')
            .select('required_certification_id')
            .eq('id', sid)
            .eq('operation_id', operationId)
            .maybeSingle();
        if (slotError) throw slotError;
        const certificationId = (slot as { required_certification_id?: number | null } | null)?.required_certification_id;
        if (!isId(certificationId)) return null;
        const { data: hold, error: holdError } = await supabase.from('operation_slot_assignments')
            .select('id')
            .eq('operation_id', operationId)
            .eq('slot_id', sid)
            .eq('user_id', userId)
            .eq('status', 'assigned')
            .maybeSingle();
        if (holdError) throw holdError;
        if (hold) return null;
        const { data: cert, error: certError } = await supabase.from('certifications')
            .select('id, name')
            .eq('id', certificationId)
            .eq('organization_id', hostOrgId)
            .maybeSingle();
        if (certError) throw certError;
        if (!cert) return null;
        const { held, stale } = await readSeatHoldings(hostOrgId, [certificationId], [userId], nowMs);
        const name = (cert as { name: string }).name;
        if (!held.get(userId)?.has(certificationId)) return { slotId: sid, certificationId, name, stale: false };
        return stale.get(userId)?.has(certificationId) ? { slotId: sid, certificationId, name, stale: true } : null;
    } catch (err) {
        log.warn("a seat's certificate could not be checked", { operationId, slotId: sid, err });
        return null;
    }
}

/** The warning: 409 SEAT_NEEDS_CERT in words, the seat left free. The client confirms and sends acceptUncertified. */
export function seatNeedsCertDenial(short: SeatCertShort, fields: Record<string, unknown>): RenderableDenial {
    return seatDenial(short.stale ? SEAT_CERT_WORDS.stale(short.name) : SEAT_CERT_WORDS.needs(short.name), SEAT_NEEDS_CERT, { ...fields, slotId: short.slotId, certificationId: short.certificationId });
}

/**
 * The CHANGE line that says who decided, written once the seat is taken: the member's own confirm, or the officer who seated
 * them. The seat stands if the line cannot be written (the seat log still holds who took it): it never undoes a decision, and
 * a failure here is logged, never a refusal.
 */
export async function logSeatDecision(hostOrgId: string, operationId: string, short: SeatCertShort, memberId: number, actorId: number): Promise<void> {
    try {
        const { data: people, error: peopleError } = await supabase.from('users')
            .select('id, name, display_name')
            .eq('organization_id', hostOrgId)
            .in('id', [...new Set([memberId, actorId])])
            .order('id', { ascending: true })
            .limit(2);
        if (peopleError) throw peopleError;
        const named = new Map(((people ?? []) as Array<{ id: number; name: string | null; display_name: string | null }>)
            .map((u) => [u.id, u.display_name?.trim() || u.name || 'A member']));
        const { data: slots, error: slotError } = await supabase.from('operation_ship_slots')
            .select('id, label, seat_role, parent_slot_id')
            .eq('id', short.slotId)
            .eq('operation_id', operationId)
            .maybeSingle();
        if (slotError) throw slotError;
        const slot = slots as { label: string; seat_role: string | null; parent_slot_id: number | null } | null;
        let element: string | null = null;
        if (slot?.parent_slot_id) {
            const { data: parent, error: parentError } = await supabase.from('operation_ship_slots')
                .select('label')
                .eq('id', slot.parent_slot_id)
                .eq('operation_id', operationId)
                .maybeSingle();
            if (parentError) throw parentError;
            element = (parent as { label?: string } | null)?.label ?? null;
        }
        const seat = slot ? (slot.seat_role ? `${slot.label} · ${slot.seat_role}` : slot.label) : 'a seat';
        const where = element ? `${seat} on ${element}` : seat;
        const actor = named.get(actorId) ?? 'A member';
        const line = memberId === actorId
            ? SEAT_CERT_WORDS.logClaim(actor, where, short.name, short.stale)
            : SEAT_CERT_WORDS.logSeat(actor, named.get(memberId) ?? 'a member', where, short.name, short.stale);
        const { error } = await supabase.from('operation_log_entries').insert({
            operation_id: operationId,
            entry_type: 'CHANGE',
            log_entry: line,
            author_id: actorId,
            section: 'admin',
        });
        if (error) throw error;
    } catch (err) {
        log.warn('who decided an uncertified seat could not be logged', { operationId, slotId: short.slotId, err });
    }
}

/** Release a member's seat (with its event). Returns the seat left, or null when they held none. */
export async function leaveSeat(hostOrgId: string, operationId: string, userId: number, actorId: number): Promise<number | null> {
    if (!hostOrgId) throw new Error('leaveSeat: hostOrgId is required');
    const { data, error } = await supabase.rpc('operation_leave_seat', {
        p_org: hostOrgId, p_op: operationId, p_user: userId, p_actor: actorId,
    });
    const refused = seatRefusal(error as PgErr, { organizationId: hostOrgId, operationId, userId });
    if (refused) throw refused;
    handleSupabaseError({ error, message: 'Failed to leave the seat' });
    return data == null ? null : Number(data);
}

/** Returns how many it wrote. */
export async function snapshotSeats(hostOrgId: string, operationId: string): Promise<number> {
    if (!hostOrgId) throw new Error('snapshotSeats: hostOrgId is required');
    const { data, error } = await supabase.rpc('operation_seat_snapshot', { p_org: hostOrgId, p_op: operationId });
    handleSupabaseError({ error, message: 'Failed to log the held seats' });
    return Number(data ?? 0);
}

/**
 * The orgs whose members may sit on this operation: the host and its ACCEPTED allies (a pending
 * invitee cannot read the operation, so it cannot be seated). Read errors throw.
 */
export async function seatableOrgIds(operationId: string, hostOrgId: string): Promise<Set<string>> {
    const out = new Set<string>([hostOrgId]);
    const { data, error } = await supabase.from('operation_allied_orgs')
        .select('organization_id')
        .eq('operation_id', operationId)
        .eq('accepted', true)
        .order('organization_id', { ascending: true })
        .limit(200);
    handleSupabaseError({ error, message: 'Failed to read the allied orgs' });
    for (const r of (data ?? []) as Array<{ organization_id: string }>) out.add(r.organization_id);
    return out;
}

/**
 * A member an officer seats: a live member of an org on this operation (the host or an ACCEPTED ally;
 * any other org is a cross-org refusal) who can open operations — `operations:view` in their own org,
 * the gate's answer, which is never true for the system Client role (by its ROLE ID) — and who would
 * read THIS operation in full once seated (`seesOperation`: the write guard's own verdict, required so
 * no caller seats someone the operation stays hidden from). Each refusal is one sentence. Returns their
 * org (the one their notice is filed under).
 *
 * `as: 'roster'` is the same rule for operation:add_participant (on the roster without a seat), refused in
 * the roster's words (ROSTER_WORDS, code ROSTER_MEMBER): a member the operation stays hidden from is never
 * put on its roster either.
 */
export async function assertSeatableMember(
    operationId: string,
    hostOrgId: string,
    userId: unknown,
    seesOperation: (userId: number, memberOrg: string) => Promise<boolean>,
    as: 'seat' | 'roster' = 'seat',
): Promise<{ userId: number; organizationId: string }> {
    const words = as === 'roster' ? ROSTER_WORDS : SEAT_WORDS;
    const code = as === 'roster' ? 'ROSTER_MEMBER' : 'SEAT_MEMBER';
    if (!isId(userId)) throw seatDenial(SEAT_WORDS.notAllowed, code, { operationId });
    const { data, error } = await supabase.from('users')
        .select('id, organization_id, role_id')
        .eq('id', userId)
        .is('deleted_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the member' });
    const org = (data as { organization_id?: string } | null)?.organization_id;
    const allowed = org ? await seatableOrgIds(operationId, hostOrgId) : new Set<string>();
    if (!org || !allowed.has(org)) {
        throw new SecurityDenial(SEAT_WORDS.notAllowed, { auditEvent: 'authz.cross_org.denied', fields: { operationId, hostOrgId, targetUserId: userId } });
    }
    // An ally's member on its org's system Client ROLE ID never holds a seat or a place here (fail closed).
    await assertGuestNotClient(hostOrgId, org, { id: userId, roleId: (data as { role_id?: number | null } | null)?.role_id ?? null }, operationId);
    const fields = { organizationId: hostOrgId, operationId, targetUserId: userId };
    if (!(await userHoldsPermission(org, userId, 'operations:view'))) throw seatDenial(words.cantOpen, code, fields);
    if (!(await seesOperation(userId, org))) throw seatDenial(words.cantSee, code, fields);
    return { userId, organizationId: org };
}

/** How many members hold a seat on this slot or its seats (the delete refusal's number). */
export async function heldSeatCount(operationId: string, slotId: number): Promise<number> {
    const { data: children, error: childErr } = await supabase.from('operation_ship_slots')
        .select('id')
        .eq('operation_id', operationId)
        .eq('parent_slot_id', slotId)
        .order('id', { ascending: true })
        .limit(1000);
    handleSupabaseError({ error: childErr, message: 'Failed to read the seats' });
    const ids = [slotId, ...((children ?? []) as Array<{ id: number }>).map((c) => c.id)];
    const { count, error } = await supabase.from('operation_slot_assignments')
        .select('id', { count: 'exact', head: true })
        .eq('operation_id', operationId)
        .eq('status', 'assigned')
        .in('slot_id', ids);
    handleSupabaseError({ error, message: 'Failed to count the held seats' });
    return count ?? 0;
}

/** Refuse deleting a slot that members hold. */
export async function assertSlotNotHeld(operationId: string, slotId: number): Promise<void> {
    const n = await heldSeatCount(operationId, slotId);
    if (n > 0) throw seatDenial(SEAT_WORDS.held(n), 'SEAT_HELD', { operationId, slotId, held: n });
}

interface SlotHullRow { id: number; parent_slot_id: number | null; ship_id: number | null; fleet_booking_id: string | null }

async function readSlot(operationId: string, slotId: number): Promise<SlotHullRow> {
    const { data, error } = await supabase.from('operation_ship_slots')
        .select('id, parent_slot_id, ship_id, fleet_booking_id')
        .eq('id', slotId)
        .eq('operation_id', operationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the element' });
    if (!data) throw new SecurityDenial("That seat isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { operationId, slotId } });
    return data as SlotHullRow;
}

/**
 * Bring a hull to a top-level element: the hull's owner books it for the operation's window through createFleetBooking
 * (owner, not sold, the operation visible to them, Fleet's 30-day cap; an overlap is Postgres's 23P01 in
 * fleetBookings' words), then the element points at the booking and takes the hull's model when it has none. Needs
 * fleet:manage_own and Fleet on. A lent hull's borrower brings it on the loan's own hold instead, only inside the loan
 * (fleetLoans.ts loanHoldToBring); the operation's close leaves that hold standing (releaseOperationBookings ends
 * operation holds only) and the loan's end takes it off the element.
 */
export async function bringHull(input: {
    hostOrgId: string;
    operationId: string;
    slotId: unknown;
    userShipId: unknown;
    window: { startsAt: string | null; endsAt: string | null };
    actor: FleetBookingActor;
}): Promise<{ bookingId: string }> {
    const { hostOrgId, operationId, actor } = input;
    const sid = slotIdOf(input.slotId);
    if (!sid) throw seatDenial(SEAT_WORDS.elementOnly, 'HULL_ELEMENT', { operationId });
    if (!permissionSatisfied(actor.permissions, 'fleet:manage_own')) {
        throw new SecurityDenial("You can't bring a hull.", { auditEvent: 'authz.permission_denied', fields: { operationId, userId: actor.id } });
    }
    if (!(await isModuleOn(hostOrgId, 'fleet'))) throw seatDenial(SEAT_WORDS.fleetOff, 'FLEET_OFF', { operationId });
    if (!input.window.startsAt || !input.window.endsAt) throw seatDenial(SEAT_WORDS.windowFirst, 'HULL_WINDOW', { operationId });
    const slot = await readSlot(operationId, sid);
    if (slot.parent_slot_id !== null) throw seatDenial(SEAT_WORDS.elementOnly, 'HULL_ELEMENT', { operationId, slotId: sid });
    if (slot.fleet_booking_id) {
        const { data: held, error: heldErr } = await supabase.from('fleet_bookings')
            .select('id, state')
            .eq('id', slot.fleet_booking_id)
            .eq('organization_id', hostOrgId)
            .maybeSingle();
        handleSupabaseError({ error: heldErr, message: 'Failed to read the hull booking' });
        if ((held as { state?: string } | null)?.state === 'held') throw seatDenial(SEAT_WORDS.hullTaken, 'HULL_TAKEN', { operationId, slotId: sid });
    }
    // The open issued loan's borrower brings a lent hull on the LOAN'S OWN hold, only inside the loan (refused in
    // words outside it); anyone else books it as its owner does, and a loan's hold refuses that.
    const lent = await loanHoldToBring({
        organizationId: hostOrgId, actor, userShipId: input.userShipId, operationId, slotId: sid,
        startsAt: input.window.startsAt, endsAt: input.window.endsAt,
    });
    const booking = lent ? { id: lent.bookingId, userShipId: lent.userShipId } : await createFleetBooking({
        organizationId: hostOrgId,
        userShipId: input.userShipId,
        holderKind: 'operation',
        operationId,
        startsAt: input.window.startsAt,
        endsAt: input.window.endsAt,
        actor,
    });
    const patch: Record<string, unknown> = { fleet_booking_id: booking.id, updated_at: new Date().toISOString() };
    if (slot.ship_id === null) {
        const { data: hull } = await supabase.from('user_ships')
            .select('ship_id')
            .eq('id', booking.userShipId)
            .eq('organization_id', hostOrgId)
            .maybeSingle();
        const model = (hull as { ship_id?: number } | null)?.ship_id;
        if (isId(model)) patch.ship_id = model;
    }
    // A compare-and-set on the key this call read: of two hulls brought to one element at once (two
    // airframes, so Postgres sees no overlap), one points the element at its booking and the other
    // matches no row. That booking would then stand HELD with nothing pointing at it, blocking its hull
    // for the window: it is ended and the caller told the element already has a hull.
    let write = supabase.from('operation_ship_slots')
        .update(patch)
        .eq('id', sid)
        .eq('operation_id', operationId);
    write = slot.fleet_booking_id ? write.eq('fleet_booking_id', slot.fleet_booking_id) : write.is('fleet_booking_id', null);
    const { data: pointed, error } = await write.select('id');
    if (error || !Array.isArray(pointed) || pointed.length === 0) {
        // The booking stands with nothing pointing at it: end it rather than leave the hull held (never a loan's hold,
        // which is the loan's own and stands).
        if (error) log.error('bring hull: the element write failed; ending the booking', { organizationId: hostOrgId, operationId, code: error.code });
        if (!lent) await endOperationBooking(hostOrgId, operationId, booking.id, actor.id).catch(() => undefined);
        handleSupabaseError({ error, message: 'Failed to bring the hull' });
        throw seatDenial(SEAT_WORDS.hullTaken, 'HULL_TAKEN', { operationId, slotId: sid });
    }
    return { bookingId: booking.id };
}

/**
 * Withdraw an element's hull: the hull's owner, the booking's creator, a fleet:manage holder or the operation's staff.
 * Ends the booking (holder must be this operation) and clears the element's key. After the operation went live (a hull
 * that leaves its element after go-live still earns its hull allowance) the operation's own booking is RELEASED, never
 * cancelled, and the element keeps it (the board draws it withdrawn), so the close's record counts it (041's guard:
 * released after go-live). A loan's hold stands and the element is emptied; 057 records that departure on the element
 * (left_live_booking_ids) for the close.
 */
export async function withdrawHull(input: {
    hostOrgId: string;
    operationId: string;
    slotId: unknown;
    actor: FleetBookingActor;
    staff: boolean;
}): Promise<{ ended: boolean }> {
    const { hostOrgId, operationId, actor } = input;
    const sid = slotIdOf(input.slotId);
    if (!sid) throw seatDenial(SEAT_WORDS.noHull, 'HULL_NONE', { operationId });
    const slot = await readSlot(operationId, sid);
    if (!slot.fleet_booking_id) throw seatDenial(SEAT_WORDS.noHull, 'HULL_NONE', { operationId, slotId: sid });
    const { data: booking, error } = await supabase.from('fleet_bookings')
        .select('id, user_ship_id, created_by, state, holder_kind, holder_id')
        .eq('id', slot.fleet_booking_id)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the hull booking' });
    const b = booking as { id: string; user_ship_id: number | null; created_by: number | null; state: string; holder_kind: string; holder_id: string } | null;
    let may = input.staff || permissionSatisfied(actor.permissions, 'fleet:manage') || (b?.created_by != null && b.created_by === actor.id);
    if (!may && b?.user_ship_id) {
        const { data: hull, error: hullErr } = await supabase.from('user_ships')
            .select('user_id, org_owned')
            .eq('id', b.user_ship_id)
            .eq('organization_id', hostOrgId)
            .maybeSingle();
        handleSupabaseError({ error: hullErr, message: 'Failed to read the hull' });
        // The owner of a MEMBER's hull. An org-owned hull's user_id is the officer who registered it, never its owner
        // (fleetBookings mayEndBooking reads it the same way).
        const h = hull as { user_id?: number; org_owned?: boolean | null } | null;
        may = !!h && !h.org_owned && h.user_id === actor.id;
    }
    // The borrower takes their lent hull off an element riding their open loan's hold.
    if (!may && b?.holder_kind === 'loan') may = await isBorrowerOfHold(hostOrgId, actor.id, b.holder_id);
    if (!may) throw new SecurityDenial(SEAT_WORDS.notYourHull, { auditEvent: 'authz.ownership.denied', fields: { operationId, slotId: sid, userId: actor.id } });
    // A loan's hold is the loan's: withdrawing takes the hull off the element and leaves the hold standing.
    const own = !!b && b.state === 'held' && b.holder_kind === 'operation';
    const live = own ? await operationWentLive(hostOrgId, operationId) : false;
    const ended = own && b ? await endOperationBooking(hostOrgId, operationId, b.id, actor.id, { release: live }) : false;
    // Live: the element keeps its own booking, now released (or ended by a close or a release that landed first), so the
    // close records the hull that flew.
    if (live) return { ended };
    const { error: clearErr } = await supabase.from('operation_ship_slots')
        .update({ fleet_booking_id: null, updated_at: new Date().toISOString() })
        .eq('id', sid)
        .eq('operation_id', operationId);
    handleSupabaseError({ error: clearErr, message: 'Failed to withdraw the hull' });
    return { ended };
}

/**
 * Cancel the hull booking of an element being deleted (the element's key goes with it). The element is read on this
 * operation first, once: a missing one, or one not on this operation, is the one 404 before anything is ended or logged,
 * and a read that fails refuses the delete. Ending the booking stays best-effort, logged.
 */
export async function endElementHull(hostOrgId: string, operationId: string, slotId: number, actorId: number, organizationId: string): Promise<void> {
    const { data, error } = await supabase.from('operation_ship_slots')
        .select('fleet_booking_id')
        .eq('id', slotId)
        .eq('operation_id', operationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the element' });
    if (!data) throw recordGoneDenial(organizationId, { operationId, slotId: auditId(slotId) });
    const bookingId = (data as { fleet_booking_id: string | null }).fleet_booking_id;
    if (!bookingId) return;
    try {
        await endOperationBooking(hostOrgId, operationId, bookingId, actorId);
    } catch (err) {
        log.warn('ending a deleted element\'s hull booking failed', { organizationId: hostOrgId, operationId, slotId, err });
    }
}

/**
 * The hulls of an operation's elements, for the detail read: one booking read and one hull read for
 * the whole operation, org-scoped. A read error is logged and leaves `hull` null on every element —
 * never a wrong hull.
 */
export async function hullsForSlots(hostOrgId: string, slots: ReadonlyArray<{ id: number; fleetBookingId: string | null }>): Promise<Map<number, OperationHull | null>> {
    const out = new Map<number, OperationHull | null>();
    const withBooking = slots.filter((s) => !!s.fleetBookingId);
    if (withBooking.length === 0) return out;
    try {
        const bookingIds = [...new Set(withBooking.map((s) => s.fleetBookingId as string))];
        const { data: bookings, error } = await supabase.from('fleet_bookings')
            .select('id, user_ship_id, state, holder_kind')
            .eq('organization_id', hostOrgId)
            .in('id', bookingIds)
            .order('id', { ascending: true })
            .limit(bookingIds.length);
        if (error) throw error;
        const byId = new Map(((bookings ?? []) as Array<{ id: string; user_ship_id: number | null; state: string; holder_kind: string | null }>).map((b) => [b.id, b]));
        const hullIds = [...new Set([...byId.values()].map((b) => b.user_ship_id).filter(isId))];
        const hulls = new Map<number, { custom_name: string | null; user_id: number; ship?: { name?: string | null } | null }>();
        if (hullIds.length > 0) {
            const { data: rows, error: hullErr } = await supabase.from('user_ships')
                .select('id, custom_name, user_id, ship:platform_ships(name)')
                .eq('organization_id', hostOrgId)
                .in('id', hullIds)
                .order('id', { ascending: true })
                .limit(hullIds.length);
            if (hullErr) throw hullErr;
            for (const r of (rows ?? []) as unknown as Array<{ id: number; custom_name: string | null; user_id: number; ship?: { name?: string | null } | null }>) hulls.set(r.id, r);
        }
        for (const s of withBooking) {
            const b = byId.get(s.fleetBookingId as string);
            const h = b?.user_ship_id ? hulls.get(b.user_ship_id) : undefined;
            if (!b || !h || !isId(b.user_ship_id)) { out.set(s.id, null); continue; }
            const model = h.ship?.name ?? null;
            out.set(s.id, {
                userShipId: b.user_ship_id,
                name: (h.custom_name && h.custom_name.trim()) || model || 'A hull',
                model,
                ownerId: h.user_id,
                held: b.state === 'held',
                // A loan's hold released by its return (decision 15 keeps it on the element): said "returned", never "withdrawn".
                ...(b.holder_kind === 'loan' && b.state === 'released' ? { returned: true as const } : {}),
            });
        }
    } catch (err) {
        log.warn('element hull read failed; hulls shown as unknown', { organizationId: hostOrgId, err });
        for (const s of withBooking) out.set(s.id, null);
    }
    return out;
}

// ── Ask-first seats (seat applications return per seat) ──────────────────
// A seat marked Ask first (021's operation_ship_slots.ask_first) is asked for, not claimed: the ask is an `applied`
// row of operation_slot_assignments (the capacity trigger and the one-seat index ignore it; 021's partial unique
// index holds one open ask per member per operation), and operation_take_seat promotes it in place when command
// approves. Every open ask is owed work: an ACTION notice to the operation's staff, its live deputies and — for an
// ally's member — that org's officers (source SEAT_ASK_SOURCE, the ask's id), written ONLY with its resolve paths,
// each here: answered (user), withdrawn by the asker (user), the asker seated elsewhere or the seat filled
// (system:withdrawn), the asker out with Maybe / Can't (user), the seat deleted (system:withdrawn), the operation
// closed (system:closed), deleted or purged (system:purged). Resolved in the host org AND the asker's org.

export const SEAT_ASK_SOURCE = 'operation_seat_request';

export const ASK_WORDS = Object.freeze({
    askFirst: 'This seat is Ask first. Ask for it instead.',
    notAskFirst: 'This seat is open. Take it instead.',
    oneAsk: 'You already asked for a seat on this operation. Withdraw that request first.',
    inSeat: "You're already in that seat.",
    gone: "That request isn't open any more.",
    openAsks: (n: number) => `${n === 1 ? '1 request is' : `${n} requests are`} waiting for this seat. Answer them first.`,
});

/** An open ask, with the asker's org as the server read it (the allyOwn check and the second resolve read it). */
export interface OpenAsk {
    id: number;
    userId: number;
    slotId: number;
    askerOrg: string | null;
}

/** A seat as the ask path reads it: on this operation, or null. */
export async function readSeat(operationId: string, slotId: number): Promise<{ id: number; capacity: number; askFirst: boolean; isShip: boolean } | null> {
    const { data, error } = await supabase.from('operation_ship_slots')
        .select('id, capacity, ask_first')
        .eq('id', slotId)
        .eq('operation_id', operationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the seat' });
    if (!data) return null;
    const { data: kids, error: kidErr } = await supabase.from('operation_ship_slots')
        .select('id')
        .eq('operation_id', operationId)
        .eq('parent_slot_id', slotId)
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error: kidErr, message: 'Failed to read the seat' });
    const row = data as { id: number; capacity: number | null; ask_first: boolean | null };
    return { id: row.id, capacity: Number(row.capacity ?? 1), askFirst: row.ask_first === true, isShip: (kids ?? []).length > 0 };
}

/**
 * claim_seat on an Ask-first seat: the staff and the deputies take it directly (they could seat anyone in it);
 * everyone else asks (409 SEAT_ASK_FIRST, in words). A seat that is not on the operation is the claim's own refusal.
 */
export async function assertClaimable(operationId: string, slotId: unknown, command: boolean): Promise<void> {
    const sid = slotIdOf(slotId);
    if (!sid || command) return;
    const seat = await readSeat(operationId, sid);
    if (seat?.askFirst) throw seatDenial(ASK_WORDS.askFirst, 'SEAT_ASK_FIRST', { operationId, slotId: sid });
}

/** The open asks of these operations (optionally one member's, on these seats, or these ids), up to PostgREST's page. */
export async function readOpenAsks(operationIds: string | readonly string[], filter: { userId?: number; slotIds?: readonly number[]; ids?: readonly number[] } = {}): Promise<OpenAsk[]> {
    const ops = typeof operationIds === 'string' ? [operationIds] : [...operationIds];
    if (ops.length === 0) return [];
    let q = supabase.from('operation_slot_assignments')
        .select('id, user_id, slot_id')
        .in('operation_id', ops)
        .eq('status', 'applied');
    if (filter.userId !== undefined) q = q.eq('user_id', filter.userId);
    if (filter.slotIds) q = q.in('slot_id', [...filter.slotIds]);
    if (filter.ids) q = q.in('id', [...filter.ids]);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error, message: 'Failed to read the seat requests' });
    const rows = (data ?? []) as Array<{ id: number; user_id: number; slot_id: number }>;
    // Each asker's org (an accepted ally's member files their notices in their own org): one read by id.
    const askerIds = [...new Set(rows.map((r) => Number(r.user_id)))];
    const orgOf = new Map<number, string | null>();
    if (askerIds.length > 0) {
        const { data: users, error: userErr } = await supabase.from('users')
            .select('id, organization_id')
            .in('id', askerIds)
            .order('id', { ascending: true })
            .limit(askerIds.length);
        handleSupabaseError({ error: userErr, message: 'Failed to read the seat requests' });
        for (const u of (users ?? []) as Array<{ id: number; organization_id: string | null }>) orgOf.set(Number(u.id), u.organization_id ?? null);
    }
    return rows.map((r) => ({ id: Number(r.id), userId: Number(r.user_id), slotId: Number(r.slot_id), askerOrg: orgOf.get(Number(r.user_id)) ?? null }));
}

type AskResolvedBy = { by: 'user'; userId: number } | { by: 'system'; reason: string };

/** Resolve the asks' owed-work notices, in the host org and in each asker's own org. Never throws. */
export async function resolveAsks(hostOrgId: string, asks: readonly OpenAsk[], resolvedBy: AskResolvedBy): Promise<void> {
    for (const ask of asks) {
        const orgs = new Set([hostOrgId, ...(ask.askerOrg ? [ask.askerOrg] : [])]);
        for (const organizationId of orgs) {
            try {
                await resolveNotifications({ organizationId, source: SEAT_ASK_SOURCE, sourceId: String(ask.id), resolvedBy, scope: 'group' });
            } catch (err) {
                log.error("a seat request is still owed on somebody's badge", { organizationId, askId: ask.id, err });
            }
        }
    }
}

/** Delete these open asks (still applied, on this operation) and resolve their notices. Returns the asks that went. */
export async function dropAsks(hostOrgId: string, operationId: string, asks: readonly OpenAsk[], resolvedBy: AskResolvedBy): Promise<OpenAsk[]> {
    if (!hostOrgId) throw new Error('dropAsks: hostOrgId is required');
    if (asks.length === 0) return [];
    const { data, error } = await supabase.from('operation_slot_assignments')
        .delete()
        .eq('operation_id', operationId)
        .eq('status', 'applied')
        .in('id', asks.map((a) => a.id))
        .select('id');
    handleSupabaseError({ error, message: 'Failed to close the seat requests' });
    const gone = new Set(((data ?? []) as Array<{ id: number }>).map((r) => Number(r.id)));
    const dropped = asks.filter((a) => gone.has(a.id));
    await resolveAsks(hostOrgId, dropped, resolvedBy);
    return dropped;
}

/** A member's org as the server holds it, or null. */
async function orgOfMember(userId: number): Promise<string | null> {
    const { data, error } = await supabase.from('users').select('organization_id').eq('id', userId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the member' });
    return (data as { organization_id?: string } | null)?.organization_id ?? null;
}

/**
 * request_seat: the member asks for an Ask-first seat on this operation. Refused in words: a seat that is open (take
 * it), a ship with seats, the seat they already hold, a second open ask on the operation (021's index holds the race).
 * Returns the ask (the handler sends the owed-work notice).
 */
export async function requestSeat(hostOrgId: string, operationId: string, slotId: unknown, userId: number): Promise<OpenAsk> {
    if (!hostOrgId) throw new Error('requestSeat: hostOrgId is required');
    const sid = slotIdOf(slotId);
    if (!sid) throw seatDenial(SEAT_WORDS.pickSeat, 'SEAT_REQUIRED', { operationId });
    const fields = { organizationId: hostOrgId, operationId, slotId: sid, userId };
    const seat = await readSeat(operationId, sid);
    if (!seat) throw new SecurityDenial("That seat isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { organizationId: hostOrgId, operationId, slotId: sid, userId } });
    if (seat.isShip) throw seatDenial(SEAT_WORDS.ship, 'SEAT_IS_SHIP', fields);
    if (!seat.askFirst) throw seatDenial(ASK_WORDS.notAskFirst, 'SEAT_NOT_ASK_FIRST', fields);
    const { data: mine, error: mineErr } = await supabase.from('operation_slot_assignments')
        .select('id, slot_id, status')
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .order('id', { ascending: true })
        .limit(50);
    handleSupabaseError({ error: mineErr, message: 'Failed to read your seats' });
    const rows = (mine ?? []) as Array<{ id: number; slot_id: number; status: string }>;
    if (rows.some((r) => r.status === 'assigned' && Number(r.slot_id) === sid)) throw seatDenial(ASK_WORDS.inSeat, 'SEAT_HELD_BY_YOU', fields);
    if (rows.some((r) => r.status === 'applied')) throw seatDenial(ASK_WORDS.oneAsk, 'SEAT_ONE_ASK', fields);
    const { data, error } = await supabase.from('operation_slot_assignments')
        .insert({ operation_id: operationId, slot_id: sid, user_id: userId, status: 'applied' })
        .select('id')
        .single();
    if ((error as PgErr)?.code === '23505') throw seatDenial(ASK_WORDS.oneAsk, 'SEAT_ONE_ASK', fields);
    handleSupabaseError({ error, message: 'Failed to ask for the seat' });
    return { id: Number((data as { id: number }).id), userId, slotId: sid, askerOrg: await orgOfMember(userId) };
}

/** withdraw_seat_request: the member's own open ask on this operation goes, resolved by them. Idempotent. */
export async function withdrawSeatRequest(hostOrgId: string, operationId: string, userId: number): Promise<{ withdrawn: number }> {
    const asks = await readOpenAsks(operationId, { userId });
    const dropped = await dropAsks(hostOrgId, operationId, asks, { by: 'user', userId });
    return { withdrawn: dropped.length };
}

/** One open ask of this operation by its id, or the refusal (gone, or never on this operation: one answer). */
export async function readAsk(operationId: string, askId: unknown): Promise<OpenAsk> {
    const id = slotIdOf(askId);
    const asks = id ? await readOpenAsks(operationId, { ids: [id] }) : [];
    if (!asks[0]) throw seatDenial(ASK_WORDS.gone, 'SEAT_ASK_GONE', { operationId });
    return asks[0];
}

/**
 * A decline: the request goes and its notices resolve as the officer's. When it had already gone (withdrawn,
 * declined or approved by someone else since it was read) nothing is deleted and the decline is refused
 * (SEAT_ASK_GONE): the asker is never told "declined" about a request that ended another way.
 */
export async function declineAsk(hostOrgId: string, operationId: string, ask: OpenAsk, actorId: number): Promise<void> {
    const dropped = await dropAsks(hostOrgId, operationId, [ask], { by: 'user', userId: actorId });
    if (dropped.length === 0) throw seatDenial(ASK_WORDS.gone, 'SEAT_ASK_GONE', { operationId, askId: ask.id });
}

/**
 * request_seat writes the request and THEN its owed-work notice, several reads later. Whatever closed the request in
 * between (an answer, a withdrawal, the seat filled, the asker seated elsewhere) resolved notices that did not exist
 * yet, and the ones written after it would be owed for ever. So once the notices exist the request is read again:
 * gone, or no longer a request → its notices resolve now (system:withdrawn); still open on an operation that
 * concluded meanwhile (the close swept before this request was written) → it goes the close's way (system:closed)
 * and the caller is refused OP_CONCLUDED. Read failures are logged and leave it as it is.
 */
export async function settleAskAfterNotice(hostOrgId: string, operationId: string, ask: OpenAsk): Promise<void> {
    if (!hostOrgId) throw new Error('settleAskAfterNotice: hostOrgId is required');
    let closed = false;
    try {
        const [row, op] = await Promise.all([
            supabase.from('operation_slot_assignments').select('id, status').eq('id', ask.id).eq('operation_id', operationId).maybeSingle(),
            supabase.from('operations').select('status').eq('id', operationId).eq('organization_id', hostOrgId).maybeSingle(),
        ]);
        if (row.error || op.error) throw row.error ?? op.error;
        if ((row.data as { status?: string } | null)?.status !== 'applied') {
            await resolveAsks(hostOrgId, [ask], { by: 'system', reason: 'withdrawn' });
            return;
        }
        const status = (op.data as { status?: string } | null)?.status;
        if (status === 'Concluded') {
            await dropAsks(hostOrgId, operationId, [ask], { by: 'system', reason: 'closed' });
            closed = true;
        }
    } catch (err) {
        log.error('a seat request could not be read again after its notice', { organizationId: hostOrgId, operationId, askId: ask.id, err });
    }
    if (closed) throw seatDenial(OPERATION_PHASE_WORDS.concluded, 'OP_CONCLUDED', { organizationId: hostOrgId, operationId, askId: ask.id });
}

/**
 * After a seat is taken (claimed, assigned or an ask approved): the member's other open asks on the operation are
 * withdrawn (they are seated), and when the seat is now full every open ask on it is withdrawn too (the seat was
 * filled). Both resolve as system:withdrawn. Returns the asks the full seat closed (their askers are told). Never
 * throws: the seat is already taken.
 */
export async function settleAsksAfterSeat(hostOrgId: string, operationId: string, userId: number, slotId: number): Promise<OpenAsk[]> {
    try {
        const others = await readOpenAsks(operationId, { userId });
        await dropAsks(hostOrgId, operationId, others, { by: 'system', reason: 'withdrawn' });
        const seat = await readSeat(operationId, slotId);
        if (!seat) return [];
        const { count, error } = await supabase.from('operation_slot_assignments')
            .select('id', { count: 'exact', head: true })
            .eq('operation_id', operationId)
            .eq('slot_id', slotId)
            .eq('status', 'assigned');
        handleSupabaseError({ error, message: 'Failed to count the seat' });
        if ((count ?? 0) < seat.capacity) return [];
        const waiting = await readOpenAsks(operationId, { slotIds: [slotId] });
        return await dropAsks(hostOrgId, operationId, waiting, { by: 'system', reason: 'withdrawn' });
    } catch (err) {
        log.error('seat requests could not be settled after a seat was taken', { organizationId: hostOrgId, operationId, slotId, err });
        return [];
    }
}

/** Turning Ask first OFF while asks wait on the seat is refused in words (answer them first). */
export async function assertNoOpenAsksOn(operationId: string, slotId: number): Promise<void> {
    const asks = await readOpenAsks(operationId, { slotIds: [slotId] });
    if (asks.length > 0) throw seatDenial(ASK_WORDS.openAsks(asks.length), 'SEAT_HAS_ASKS', { operationId, slotId, asks: asks.length });
}
