/**
 * crews.
 *
 * Who answers a call is an ELEMENT: a solo or a crew. This module owns every crew write and the board's element read;
 * lib/db/duty.ts keeps the shift (start, top up, end, clear, the sweep) and calls back here for the two things a shift's
 * end leaves behind (afterMembershipsEnded) and for the board.
 *
 * The verbs, each on the member's OWN shift: form, join, leave, set the seat, the lead's set (callsign, capability, net)
 * and stand-down, and the hull. The officer's one cross-member act is `duty:stand_down_crew` (request:dispatch),
 * attributed (`stood_down_by`) and told. No path writes another member's membership: the triggers move whoever is in a
 * crew that stands down back to a solo of their own.
 *
 * The database holds the invariants (031's functions and triggers: one open membership per shift, one lead, one pilot,
 * one live callsign per org whatever its case, the lead's hand-over, the empty crew's stand-down, the hull releases).
 * What this module adds: the in-org asserts on every client-supplied id (SecurityDenial, `authz.cross_org.denied`), the
 * mode read strictly at every new write (a failed read refuses), the net checked against the setter's hearableNets, the
 * words, and the signals: `duty_update { part: 'board' }` and one `fleet_update { userShipId }` per hull a write released.
 *
 * Every function guards `organizationId` before its first query. Every read ordered and capped at 1,000.
 */

import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
// Direct import, never via the lib/db.js barrel (tests that mock the barrel still see the real notify).
import { notify } from './notifications.js';
import { hearableNets, type HearViewer } from './commsHear.js';
import {
    heldElementBookings, bookElementHull, releaseElementBooking, extendElementBooking, emitHullUpdates,
    assertElementHullBookable, reholdElementBooking, keepOneElementBooking, type ElementBooking, type FleetBookingActor,
} from './fleetBookings.js';
import { HULL_SELECT, projectHull, fleetManages, type HullRow } from './fleetFilters.js';
import { readDutySettings, openShiftFor, resolveCapability, isDispatchClass } from './duty.js';
import type { Tables } from './rows.js';
import { SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { ACTIVE_REQUEST_STATUSES } from '../requestStates.js';
import { isLive, modeAtLeast } from '../duty.js';
import {
    CREW_WORDS, CREW_NET_UNHEARD, CREW_CALLSIGN_TAKEN, PILOT_SEAT_TAKEN, SEAT_UNKNOWN, DUTY_SEATS,
    crewCallsignProblem, normaliseCrewCallsign, standsDownAt,
} from '../dutyCrew.js';
import type { DutyElementWire, DutyElementKind, DutyMode, DutySeat, DutyUpdatePart, FleetBooking, FleetHull } from '../../types.js';

const log = baseLog.child({ module: 'db.dutyCrews' });

/** Every element read is capped at PostgREST's ceiling; a read that reaches it says it could not tell. */
const ELEMENT_READ_CAP = 1000;
/** Ids per `.in()`, so a long list never builds an over-long request URL. */
const IN_CHUNK = 200;
/**
 * How far before a write its release window opens: the trigger stamps `ended_at = now()` on the database's clock, and a
 * signal for an older release is a refetch, never harm.
 */
const RELEASE_CLOCK_SLACK_MS = 5_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The permission `comms:board` sits on (api/services.ts fullPermissionMap; tests/crewNetHearable pins the two equal). */
export const COMMS_BOARD_PERMISSION = 'request:dispatch';

/** The one duty signal, base channel, no id and no name (realtime parity). */
export function signalDuty(organizationId: string, part: DutyUpdatePart = 'board'): Promise<void> {
    return broadcastToOrg(organizationId, 'duty_update', { part });
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

type ElementRow = Pick<Tables<'duty_elements'>, 'id' | 'kind' | 'callsign' | 'stood_down_at'>;

/**
 * BOLA guard for a client-supplied element id: an element of this org (crew or solo, live or not), or a SecurityDenial
 * (`authz.cross_org.denied`). One message for "another org's" and "none", so neither is an oracle.
 */
export async function assertElementInOrg(organizationId: string, rawId: unknown, actorId?: number): Promise<ElementRow> {
    if (!organizationId) throw new Error('assertElementInOrg: organizationId is required');
    const id = typeof rawId === 'string' && UUID_RE.test(rawId) ? rawId.toLowerCase() : null;
    let row: ElementRow | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('duty_elements')
            .select('id, kind, callsign, stood_down_at')
            .eq('id', id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the crew' });
        row = (data as ElementRow | null) ?? null;
    }
    if (!row) {
        throw new SecurityDenial(CREW_WORDS.crewNotFound, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId: actorId, elementId: id },
        });
    }
    return row;
}

/**
 * The mode, read strictly (a failed read throws, so the write is refused) and held to its floor in words. Every new
 * write reads it; the leave and the stand-downs do not (like ending a shift, they must never strand anyone).
 */
async function requireMode(organizationId: string, floor: DutyMode, words: string): Promise<DutyMode> {
    const { mode } = await readDutySettings(organizationId);
    if (!modeAtLeast(mode, floor)) throw new Error(words);
    return mode;
}

interface OwnPlace {
    shiftId: string;
    shiftEndsAt: string;
    membershipId: string | null;
    elementId: string | null;
    kind: DutyElementKind | null;
    seat: DutySeat | null;
    isLead: boolean;
}

/** The actor's live shift and their open membership. No live shift: "Go on duty first." */
async function ownPlace(organizationId: string, userId: number): Promise<OwnPlace> {
    const shift = await openShiftFor(organizationId, userId);
    if (!shift || !isLive({ endsAt: shift.ends_at, endedAt: shift.ended_at }, Date.now())) throw new Error(CREW_WORDS.notOnDuty);
    const { data, error } = await supabase.from('duty_element_members')
        .select('id, element_id, seat, is_lead, element:duty_elements!duty_element_members_element_fkey(kind)')
        .eq('organization_id', organizationId)
        .eq('shift_id', shift.id)
        .is('left_at', null)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read your crew' });
    const m = data as { id: string; element_id: string; seat: DutySeat; is_lead: boolean; element: { kind: DutyElementKind } | null } | null;
    return {
        shiftId: shift.id, shiftEndsAt: shift.ends_at,
        membershipId: m?.id ?? null, elementId: m?.element_id ?? null, kind: m?.element?.kind ?? null,
        seat: m?.seat ?? null, isLead: m?.is_lead === true,
    };
}

/** The actor leads this live crew, or a SecurityDenial (the lead's verbs). */
async function assertLeadOf(organizationId: string, userId: number, elementId: string): Promise<OwnPlace> {
    const place = await ownPlace(organizationId, userId);
    if (place.elementId !== elementId || !place.isLead) {
        throw new SecurityDenial(CREW_WORDS.notLead, {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId, userId, elementId },
        });
    }
    return place;
}

/** A live crew, or "That crew has stood down." (a solo is never a crew). */
function requireLiveCrew(el: ElementRow): void {
    if (el.kind !== 'crew' || el.stood_down_at !== null) throw new Error(CREW_WORDS.crewGone);
}

const seatOf = (raw: unknown, fallback: DutySeat): DutySeat => {
    if (raw === undefined || raw === null) return fallback;
    if (!(DUTY_SEATS as readonly unknown[]).includes(raw)) throw new Error(SEAT_UNKNOWN);
    return raw as DutySeat;
};

/** 031's plain codes in the member's words. NOT_IN_ORG is a boundary: the asserts above ran, so it means a race or a forgery. */
function rpcRefusal(fn: string, organizationId: string, userId: number, error: { code?: string; message?: string }): Error {
    const code = error.code === 'P0001' ? error.message : null;
    if (code === 'CALLSIGN_TAKEN') return new Error(CREW_CALLSIGN_TAKEN);
    if (code === 'SEAT_TAKEN') return new Error(PILOT_SEAT_TAKEN);
    if (code === 'NOT_LIVE') return new Error(fn === 'duty_move_to_crew' ? CREW_WORDS.crewGone : CREW_WORDS.notOnDuty);
    if (code === 'NOT_IN_ORG') {
        return new SecurityDenial(CREW_WORDS.crewNotFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId } });
    }
    log.error('duty crew write failed', { organizationId, userId, fn, code: error.code });
    return new Error('MyRSI couldn\'t change your crew just now. Try again.');
}

/** A crew's net: a standing or unit net the setter can hear, stored as its name; never an op or request net. */
async function resolveCrewNet(organizationId: string, viewer: HearViewer | undefined, rawKey: unknown): Promise<string | null> {
    if (rawKey === null || rawKey === '') return null;
    if (typeof rawKey !== 'string' || rawKey.length > 200 || !viewer) throw new Error(CREW_WORDS.netUnheard);
    const heard = await hearableNets(organizationId, viewer, { for: 'board', liveRooms: null });
    const net = heard.nets.find((n) => (n.scope === 'standing' || n.scope === 'unit') && n.key === rawKey);
    if (!net) throw new Error(CREW_WORDS.netUnheard);
    return net.name;
}

// ---------------------------------------------------------------------------
// What a membership's end leaves behind
// ---------------------------------------------------------------------------

/** The elements of these shifts' OPEN memberships (the one select a shift-ending writer makes before its write). */
export async function elementIdsOfShifts(organizationId: string, shiftIds: readonly string[]): Promise<string[]> {
    if (!organizationId) throw new Error('elementIdsOfShifts: organizationId is required');
    const ids = [...new Set(shiftIds.filter((s) => typeof s === 'string' && s.length > 0))];
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const { data, error } = await supabase.from('duty_element_members')
            .select('element_id')
            .eq('organization_id', organizationId)
            .in('shift_id', ids.slice(i, i + IN_CHUNK))
            .is('left_at', null)
            .order('element_id', { ascending: true })
            .limit(ELEMENT_READ_CAP);
        handleSupabaseError({ error, message: 'Failed to read duty memberships' });
        for (const r of (data ?? []) as Array<Pick<Tables<'duty_element_members'>, 'element_id'>>) out.add(r.element_id);
    }
    return [...out];
}

/** The release window a writer opens just before its write (see RELEASE_CLOCK_SLACK_MS). */
export const releaseWindowStart = (): string => new Date(Date.now() - RELEASE_CLOCK_SLACK_MS).toISOString();

/**
 * After a write that ended shifts or memberships (an end, a clear, the sweep's expiry, a departure, a leave, a move, a
 * stand-down, the mode's reconcile): one `fleet_update { userShipId }` per hull those elements' bookings released since
 * `sinceIso` (031's triggers release them: the leaver's own hull `released`, a stood-down element's `stood_down`).
 * Best-effort: a signal is a refetch, so a failed read is logged and never fails the write that ended the shift.
 */
export async function afterMembershipsEnded(organizationId: string, elementIds: readonly string[], sinceIso: string): Promise<void> {
    if (!organizationId) throw new Error('afterMembershipsEnded: organizationId is required');
    const ids = [...new Set(elementIds.filter((id) => typeof id === 'string' && UUID_RE.test(id)).map((id) => id.toLowerCase()))];
    if (ids.length === 0) return;
    try {
        const hulls: Array<number | null> = [];
        for (let i = 0; i < ids.length; i += IN_CHUNK) {
            const { data, error } = await supabase.from('fleet_bookings')
                .select('user_ship_id')
                .eq('organization_id', organizationId)
                .eq('holder_kind', 'element')
                .in('holder_id', ids.slice(i, i + IN_CHUNK))
                .eq('state', 'released')
                .gte('ended_at', sinceIso)
                .order('user_ship_id', { ascending: true })
                .limit(ELEMENT_READ_CAP);
            if (error) throw error;
            for (const r of (data ?? []) as Array<{ user_ship_id: number | null }>) hulls.push(r.user_ship_id);
        }
        emitHullUpdates(organizationId, hulls);
    } catch (err) {
        log.warn('released hull signals could not be read', { organizationId, err });
    }
}

/**
 * The element's booking follows its new stand-down time (a top-up, a joiner with a later end): moved later when the
 * constraint allows, never shortened. Best-effort and logged: the shift's write already stands.
 */
export async function syncElementHull(organizationId: string, elementId: string | null): Promise<void> {
    if (!organizationId) throw new Error('syncElementHull: organizationId is required');
    if (!elementId) return;
    try {
        const ends = await elementStandsDownAt(organizationId, elementId);
        if (ends) await extendElementBooking(organizationId, elementId, ends);
    } catch (err) {
        log.warn('the element hull window could not be moved', { organizationId, elementId, err });
    }
}

/** An element's stand-down time: its open members' latest live shift end. None: null. */
async function elementStandsDownAt(organizationId: string, elementId: string): Promise<string | null> {
    const { data, error } = await supabase.from('duty_element_members')
        .select('shift:duty_shifts!duty_element_members_shift_fkey(ends_at, ended_at)')
        .eq('organization_id', organizationId)
        .eq('element_id', elementId)
        .is('left_at', null)
        .order('joined_at', { ascending: true })
        .limit(ELEMENT_READ_CAP);
    handleSupabaseError({ error, message: 'Failed to read the crew' });
    const now = Date.now();
    const ends = ((data ?? []) as unknown as Array<{ shift: { ends_at: string; ended_at: string | null } | null }>)
        .map((r) => r.shift)
        .filter((s): s is { ends_at: string; ended_at: string | null } => !!s && isLive({ endsAt: s.ends_at, endedAt: s.ended_at }, now))
        .map((s) => s.ends_at);
    const at = standsDownAt(ends);
    return at ? at.toISOString() : null;
}

// ---------------------------------------------------------------------------
// The member's verbs (own shift; `user:toggle_duty`)
// ---------------------------------------------------------------------------

export interface FormCrewInput {
    organizationId: string;
    userId: number;
    callsign: unknown;
    capability?: unknown;
    seat?: unknown;
    netKey?: unknown;
    viewer?: HearViewer;
}

/** Form a crew from the actor's own live shift: they lead it, in the seat they pick (pilot unless they say crew). */
export async function formCrew(input: FormCrewInput): Promise<{ elementId: string }> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('formCrew: organizationId is required');
    await requireMode(organizationId, 'elements', CREW_WORDS.noCrews);
    const problem = crewCallsignProblem(input.callsign);
    if (problem) throw new Error(problem);
    const callsign = normaliseCrewCallsign(input.callsign) as string;
    const seat = seatOf(input.seat, 'pilot');
    const capability = input.capability === undefined ? null : await resolveCapability(organizationId, input.capability);
    const net = input.netKey === undefined ? null : await resolveCrewNet(organizationId, input.viewer, input.netKey);
    const place = await ownPlace(organizationId, userId);

    const since = releaseWindowStart();
    const { data, error } = await supabase.rpc('duty_move_to_crew', {
        p_org: organizationId, p_shift: place.shiftId, p_element: null,
        p_callsign: callsign, p_capability: capability, p_net: net, p_seat: seat,
    });
    if (error) throw rpcRefusal('duty_move_to_crew', organizationId, userId, error);
    const moved = data as { elementId: string; leftElementId: string | null };
    await afterMembershipsEnded(organizationId, [moved.leftElementId ?? ''], since);
    await signalDuty(organizationId);
    return { elementId: moved.elementId };
}

/** Join a live crew of this org from the actor's own live shift. A crew stays open to anyone on duty (its net never refuses a join). */
export async function joinCrew(input: { organizationId: string; userId: number; elementId: unknown; seat?: unknown }): Promise<{ elementId: string }> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('joinCrew: organizationId is required');
    const el = await assertElementInOrg(organizationId, input.elementId, userId);
    await requireMode(organizationId, 'elements', CREW_WORDS.noCrews);
    requireLiveCrew(el);
    const seat = seatOf(input.seat, 'crew');
    const place = await ownPlace(organizationId, userId);
    if (place.elementId === el.id) throw new Error(CREW_WORDS.alreadyInCrew);

    const since = releaseWindowStart();
    const { data, error } = await supabase.rpc('duty_move_to_crew', {
        p_org: organizationId, p_shift: place.shiftId, p_element: el.id,
        p_callsign: null, p_capability: null, p_net: null, p_seat: seat,
    });
    if (error) throw rpcRefusal('duty_move_to_crew', organizationId, userId, error);
    const moved = data as { elementId: string; leftElementId: string | null };
    await afterMembershipsEnded(organizationId, [moved.leftElementId ?? ''], since);
    // The joiner's shift may end later than everyone else's: the crew's hull follows (never shortened).
    await syncElementHull(organizationId, el.id);
    // A tasked crew's joiner answers its requests too (best-effort, the join stands). Loaded here, not at the top:
    // requests.ts reads this module, and its import graph reaches the lib/db barrel, which a test that mocks the barrel
    // with this module inside its factory would otherwise wait on for ever.
    const { addJoinerToCrewTaskings } = await import('./requests.js');
    await addJoinerToCrewTaskings(organizationId, el.id, userId);
    await signalDuty(organizationId);
    return { elementId: el.id };
}

/** Leave the crew, back to a solo of their own; their shift is untouched. Not in a crew: refused in words. */
export async function leaveCrew({ organizationId, userId }: { organizationId: string; userId: number }): Promise<{ elementId: string }> {
    if (!organizationId) throw new Error('leaveCrew: organizationId is required');
    const place = await ownPlace(organizationId, userId);
    if (place.kind !== 'crew') throw new Error(CREW_WORDS.notInCrew);
    const since = releaseWindowStart();
    const { data, error } = await supabase.rpc('duty_leave_crew', { p_org: organizationId, p_shift: place.shiftId });
    if (error) throw rpcRefusal('duty_leave_crew', organizationId, userId, error);
    const left = data as { elementId: string; leftElementId: string | null };
    await afterMembershipsEnded(organizationId, [left.leftElementId ?? ''], since);
    await signalDuty(organizationId);
    return { elementId: left.elementId };
}

/**
 * A member moved to the Client role (both wires, beside endTracksAfterDemote): their open crew membership ends through
 * duty_leave_crew, their shift left as it is. A solo's crew leave writes nothing (031 returns early), so the hull their solo
 * holds is released here (`released`, as the owner's leave releases it): a Client never keeps a ship booked for duty. True
 * when a crew was left or a hull released. Server-internal; best-effort and logged by the caller.
 */
export async function leaveCrewOnDemote(organizationId: string, userId: number): Promise<boolean> {
    if (!organizationId) throw new Error('leaveCrewOnDemote: organizationId is required');
    const shift = await openShiftFor(organizationId, userId);
    if (!shift) return false;
    const since = releaseWindowStart();
    const { data, error } = await supabase.rpc('duty_leave_crew', { p_org: organizationId, p_shift: shift.id });
    if (error) {
        // A lapsed shift (NOT_LIVE) has no crew to leave: the sweep's end closes it.
        if (error.code === 'P0001' && error.message === 'NOT_LIVE') return false;
        throw new Error('leaveCrewOnDemote: the crew leave failed');
    }
    const left = data as { elementId: string; leftElementId: string | null };
    if (!left.leftElementId) {
        if (typeof left.elementId !== 'string' || !UUID_RE.test(left.elementId)) return false;
        const { data: released, error: relErr } = await supabase.from('fleet_bookings')
            .update({ state: 'released', ended_at: new Date().toISOString(), ended_reason: 'released' })
            .eq('organization_id', organizationId)
            .eq('holder_kind', 'element')
            .eq('holder_id', left.elementId)
            .eq('state', 'held')
            .select('user_ship_id');
        if (relErr) throw new Error('leaveCrewOnDemote: the solo hull release failed');
        const hulls = ((released ?? []) as Array<{ user_ship_id: number | null }>).map((r) => r.user_ship_id);
        if (hulls.length === 0) return false;
        emitHullUpdates(organizationId, hulls);
        await signalDuty(organizationId);
        return true;
    }
    await afterMembershipsEnded(organizationId, [left.leftElementId], since);
    await signalDuty(organizationId);
    return true;
}

/** The actor's own seat in their crew: pilot (one per crew) or crew. The lead flag is not a seat. */
export async function setSeat({ organizationId, userId, seat: rawSeat }: { organizationId: string; userId: number; seat: unknown }): Promise<{ seat: DutySeat }> {
    if (!organizationId) throw new Error('setSeat: organizationId is required');
    await requireMode(organizationId, 'elements', CREW_WORDS.noCrews);
    if (!(DUTY_SEATS as readonly unknown[]).includes(rawSeat)) throw new Error(SEAT_UNKNOWN);
    const seat = rawSeat as DutySeat;
    const place = await ownPlace(organizationId, userId);
    if (place.kind !== 'crew' || !place.membershipId) throw new Error(CREW_WORDS.notInCrew);
    if (place.seat === seat) return { seat };
    const { data, error } = await supabase.from('duty_element_members')
        .update({ seat })
        .eq('id', place.membershipId)
        .eq('organization_id', organizationId)
        .is('left_at', null)
        .select('id');
    // 23505: duty_element_members_one_pilot — someone else is flying.
    if ((error as { code?: string } | null)?.code === '23505') throw new Error(PILOT_SEAT_TAKEN);
    handleSupabaseError({ error, message: 'Failed to change your seat' });
    if (((data ?? []) as unknown[]).length === 0) throw new Error(CREW_WORDS.notInCrew);
    await signalDuty(organizationId);
    return { seat };
}

export interface SetCrewInput {
    organizationId: string;
    userId: number;
    elementId: unknown;
    callsign?: unknown;
    capability?: unknown;
    /** A standing or unit net's key from the setter's hearableNets; null clears it. */
    netKey?: unknown;
    viewer?: HearViewer;
}

/** The lead sets the crew's callsign, capability or net. Only the fields given change; nothing given is refused. */
export async function setCrew(input: SetCrewInput): Promise<{ elementId: string }> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('setCrew: organizationId is required');
    const el = await assertElementInOrg(organizationId, input.elementId, userId);
    await requireMode(organizationId, 'elements', CREW_WORDS.noCrews);
    requireLiveCrew(el);
    await assertLeadOf(organizationId, userId, el.id);

    const patch: Record<string, string | null> = {};
    if (input.callsign !== undefined) {
        const problem = crewCallsignProblem(input.callsign);
        if (problem) throw new Error(problem);
        patch.callsign = normaliseCrewCallsign(input.callsign) as string;
    }
    if (input.capability !== undefined) patch.capability = await resolveCapability(organizationId, input.capability);
    if (input.netKey !== undefined) patch.net = await resolveCrewNet(organizationId, input.viewer, input.netKey);
    if (Object.keys(patch).length === 0) throw new Error(CREW_WORDS.nothingToChange);

    const { data, error } = await supabase.from('duty_elements')
        .update(patch)
        .eq('id', el.id)
        .eq('organization_id', organizationId)
        .eq('kind', 'crew')
        .is('stood_down_at', null)
        .select('id');
    // 23505: duty_elements_one_live_callsign, whatever its case.
    if ((error as { code?: string } | null)?.code === '23505') throw new Error(CREW_CALLSIGN_TAKEN);
    handleSupabaseError({ error, message: 'Failed to change the crew' });
    if (((data ?? []) as unknown[]).length === 0) throw new Error(CREW_WORDS.crewGone);
    await signalDuty(organizationId);
    return { elementId: el.id };
}

/** Stand a live crew down; the trigger moves each member back to a solo and releases its bookings (`stood_down`). */
async function standDown(organizationId: string, elementId: string, reason: 'lead' | 'dispatch', by: number): Promise<boolean> {
    const since = releaseWindowStart();
    const { data, error } = await supabase.from('duty_elements')
        .update({ stood_down_at: new Date().toISOString(), stood_down_reason: reason, stood_down_by: by })
        .eq('id', elementId)
        .eq('organization_id', organizationId)
        .eq('kind', 'crew')
        .is('stood_down_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to stand the crew down' });
    if (((data ?? []) as unknown[]).length === 0) return false;
    await afterMembershipsEnded(organizationId, [elementId], since);
    await signalDuty(organizationId);
    return true;
}

/** The lead stands their crew down (`user:toggle_duty`). Nobody goes off duty: each member is back on a solo. */
export async function standDownOwnCrew(input: { organizationId: string; userId: number; elementId: unknown }): Promise<{ elementId: string }> {
    const { organizationId, userId } = input;
    if (!organizationId) throw new Error('standDownOwnCrew: organizationId is required');
    const el = await assertElementInOrg(organizationId, input.elementId, userId);
    requireLiveCrew(el);
    await assertLeadOf(organizationId, userId, el.id);
    if (!(await standDown(organizationId, el.id, 'lead', userId))) throw new Error(CREW_WORDS.crewGone);
    return { elementId: el.id };
}

/**
 * The officer's act (`duty:stand_down_crew`, request:dispatch, as `admin:clear_duty`): any live crew of this org stands
 * down, attributed (`stood_down_by`), and each member (never the officer) is told with a generic fyi. Nobody's shift is
 * touched.
 */
export async function standDownCrewByOfficer(input: { organizationId: string; elementId: unknown; actorId: number }): Promise<{ elementId: string }> {
    const { organizationId, actorId } = input;
    if (!organizationId) throw new Error('standDownCrewByOfficer: organizationId is required');
    const el = await assertElementInOrg(organizationId, input.elementId, actorId);
    requireLiveCrew(el);
    // Who is in it, read before the write (the trigger closes their memberships).
    const { data: members, error: mErr } = await supabase.from('duty_element_members')
        .select('shift:duty_shifts!duty_element_members_shift_fkey(user_id)')
        .eq('organization_id', organizationId)
        .eq('element_id', el.id)
        .is('left_at', null)
        .order('joined_at', { ascending: true })
        .limit(ELEMENT_READ_CAP);
    handleSupabaseError({ error: mErr, message: 'Failed to read the crew' });
    const told = [...new Set(((members ?? []) as unknown as Array<{ shift: { user_id: number } | null }>)
        .map((m) => m.shift?.user_id)
        .filter((id): id is number => typeof id === 'number' && id !== actorId))];

    if (!(await standDown(organizationId, el.id, 'dispatch', actorId))) throw new Error(CREW_WORDS.crewGone);
    if (told.length > 0) {
        await notify({
            organizationId,
            to: { users: told },
            kind: 'fyi',
            category: 'ops_duty',
            source: 'duty',
            sourceId: el.id,
            type: 'duty_crew_stood_down',
            title: 'Your crew was stood down',
            body: 'A dispatcher stood your crew down. You are still on duty.',
            link: 'roster',
            metadata: { standDownBy: actorId },
        }).catch((err) => log.warn('crew stand-down notice failed', { organizationId, elementId: el.id, err }));
    }
    return { elementId: el.id };
}

/**
 * The hull the actor's element flies, Fleet on and the mode at least Elements: a solo's own hull; for a crew a hull a
 * crew member owns, set by its owner, or an org hull set by a `fleet:manage` holder in the crew (one rule:
 * bookElementHull's, the same as every booking). Booked from now to the element's stand-down time. `userShipId` null
 * takes the element's hull back (its owner, its setter or fleet staff). Another hull held by someone else: refused. A
 * swap checks the new hull first, with the current one still held; a refusal at the new hull's write holds it again.
 * Of two set at once the first made stands and the other is refused in words (hullHoldStands).
 */
export async function setElementHull(input: { organizationId: string; userId: number; userShipId: unknown; actor: FleetBookingActor }): Promise<{ elementId: string; bookingId: string | null }> {
    const { organizationId, userId, actor } = input;
    if (!organizationId) throw new Error('setElementHull: organizationId is required');
    if (!(await isModuleOn(organizationId, 'fleet'))) throw new Error(CREW_WORDS.fleetOff);
    await requireMode(organizationId, 'elements', CREW_WORDS.noCrews);
    const place = await ownPlace(organizationId, userId);
    if (!place.elementId) throw new Error(CREW_WORDS.notOnDuty);
    const elementId = place.elementId;
    const held = (await heldElementBookings(organizationId, [elementId])).get(elementId) ?? null;
    const fleetActor: FleetBookingActor = { ...actor, id: userId };

    if (input.userShipId === null) {
        if (!held) throw new Error(CREW_WORDS.noHull);
        if (!(await releaseElementBooking(organizationId, held, fleetActor))) throw new Error(CREW_WORDS.hullHeld);
        await signalDuty(organizationId);
        return { elementId, bookingId: null };
    }
    if (held && held.userShipId !== null && String(held.userShipId) === String(input.userShipId)) {
        await syncElementHull(organizationId, elementId);
        return { elementId, bookingId: held.id };
    }
    const endsAt = await elementStandsDownAt(organizationId, elementId);
    if (!endsAt) throw new Error(CREW_WORDS.notOnDuty);
    // Every refusal of the new hull (another org's id, not the setter's, retired, booked then) before anything is written.
    await assertElementHullBookable({ organizationId, userShipId: input.userShipId, endsAt, actor: fleetActor });
    if (held && !(await releaseElementBooking(organizationId, held, fleetActor))) throw new Error(CREW_WORDS.hullHeld);
    let booking: FleetBooking;
    try {
        booking = await bookElementHull({ organizationId, elementId, userShipId: input.userShipId, endsAt, actor: fleetActor });
    } catch (err) {
        // A ship another member set meanwhile stands; otherwise the old one is held again, and settled like any other hold.
        if (held && !(await keepOneElementBooking(organizationId, elementId, fleetActor)) && await reholdElementBooking(organizationId, held, fleetActor)) {
            await hullHoldStands(organizationId, elementId, held, fleetActor);
            await signalDuty(organizationId);
        }
        throw err;
    }
    const stands = await hullHoldStands(organizationId, elementId, { id: booking.id, userShipId: booking.userShipId, endsAt: booking.endsAt, createdBy: userId }, fleetActor);
    await signalDuty(organizationId);
    if (!stands) throw new Error(CREW_WORDS.hullOvertaken);
    return { elementId, bookingId: booking.id };
}

/**
 * The actor is still in the element (a stand-down or a leave in between released nothing of a hold not yet written),
 * else this hold is released; and it is the element's one (keepOneElementBooking). A read that fails says neither:
 * logged, and the hold stands.
 */
async function hullHoldStands(organizationId: string, elementId: string, booking: ElementBooking, actor: FleetBookingActor): Promise<boolean> {
    let gone: boolean;
    try {
        gone = (await ownPlace(organizationId, actor.id)).elementId !== elementId;
    } catch (err) {
        gone = err instanceof Error && err.message === CREW_WORDS.notOnDuty;
        if (!gone) log.warn('the setter of an element hull could not be checked after its write', { organizationId, elementId, err });
    }
    if (gone) {
        await releaseElementBooking(organizationId, booking, actor);
        return false;
    }
    const kept = await keepOneElementBooking(organizationId, elementId, actor);
    return kept === undefined || kept === booking.id;
}

// ---------------------------------------------------------------------------
// The board's elements (read)
// ---------------------------------------------------------------------------

/** The viewer as the board's element projection reads them (`toUser`'s User satisfies it). */
export interface ElementViewer {
    id?: number;
    permissions?: string[] | null;
    roleId?: number | null;
    unit?: { id: number } | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

/**
 * May this viewer read the board's elements: user:toggle_duty or dispatch class, and never a Client by the Client ROLE
 * ID whatever the role holds. The Client role not placed (null): nobody reads them (fail closed).
 */
export function seesElements(viewer: ElementViewer | null | undefined, clientRoleId: number | null | undefined): boolean {
    if (typeof clientRoleId !== 'number') return false;
    const perms = viewer?.permissions ?? [];
    if (viewer?.roleId === clientRoleId) return false;
    return permissionSatisfied(perms, 'user:toggle_duty') || isDispatchClass(perms);
}

/** A live shift as the board passed it (eligible: in the org, not deleted, not on the Client role). */
export interface LiveShiftForElements { id: string; user_id: number; capability: string | null; ends_at: string }

type MemberRow = Pick<Tables<'duty_element_members'>, 'element_id' | 'shift_id' | 'seat' | 'is_lead' | 'joined_at'>;
type BoardElementRow = Pick<Tables<'duty_elements'>, 'id' | 'kind' | 'callsign' | 'capability' | 'net'>;

async function readCapped<T>(label: string, run: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>, ids: readonly string[]): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const { data, error } = await run(ids.slice(i, i + IN_CHUNK));
        handleSupabaseError({ error, message: `Failed to read ${label}` });
        const rows = (data ?? []) as T[];
        // A page at the ceiling may have been cut; the board says it could not tell rather than draw a part.
        if (rows.length >= ELEMENT_READ_CAP) throw new Error(`${label}: the read reached its cap`);
        out.push(...rows);
    }
    return out;
}

/** Crews with a responder row on an active request (request_responders has no org column: scoped on the parent). */
async function taskedCrewIds(organizationId: string, crewIds: readonly string[]): Promise<Set<string>> {
    const rows = await readCapped<{ responders: Array<{ element_id: string | null }> | null }>('tasked crews', (chunk) => supabase
        .from('service_requests')
        .select('id, responders:request_responders!inner(element_id)')
        .eq('organization_id', organizationId)
        .in('status', [...ACTIVE_REQUEST_STATUSES])
        .in('responders.element_id', chunk)
        .order('id', { ascending: true })
        .limit(ELEMENT_READ_CAP), crewIds);
    const out = new Set<string>();
    for (const r of rows) for (const x of r.responders ?? []) if (x.element_id) out.add(x.element_id);
    return out;
}

/** The nets this viewer hears, by name (standing and unit only: a crew's net is never an op or request net). */
async function heardNetsByName(organizationId: string, viewer: ElementViewer): Promise<Map<string, string | null>> {
    const byName = new Map<string, string | null>();
    if (typeof viewer.id !== 'number') return byName;
    try {
        const heard = await hearableNets(organizationId, viewer as HearViewer, { for: 'board', liveRooms: null });
        for (const n of heard.nets) {
            if ((n.scope === 'standing' || n.scope === 'unit') && !byName.has(n.name)) byName.set(n.name, n.room);
        }
    } catch (err) {
        // Could not tell what they hear: every net reads "a net" (fail closed, never a name).
        log.warn('crew nets could not be checked for the board', { organizationId, err });
    }
    return byName;
}

/** LiveKit's count per room for a comms board viewer (a room's own null: LiveKit gave no count): null when the carrier could not be read. */
async function roomCounts(organizationId: string): Promise<Map<string, number | null> | null> {
    try {
        // Dynamic: lib/radio.ts imports lib/db/users.ts, which imports this module.
        const { readLiveKitRooms } = await import('../radio.js');
        const read = await readLiveKitRooms(organizationId);
        if (!read.configured || read.source !== 'live') return null;
        return new Map(read.rooms.map((r) => [r.name, r.numParticipants]));
    } catch (err) {
        log.warn('crew net counts could not be read', { organizationId, err });
        return null;
    }
}

/**
 * The board's elements, for a viewer seesElements admits: every live element with an open member on one of `live` (the
 * read-time rule: eligible members only, so a crew whose members are all gone or on the Client role is not drawn),
 * crews first by callsign, then solos by when they stand down. A failed read throws: the board says `elementsUnknown`,
 * never "no crews".
 */
export async function readBoardElements(
    organizationId: string,
    viewer: ElementViewer,
    live: readonly LiveShiftForElements[],
    taskedUsers: ReadonlySet<number>,
    clientRoleId: number,
): Promise<DutyElementWire[]> {
    if (!organizationId) throw new Error('readBoardElements: organizationId is required');
    if (live.length === 0) return [];
    const shiftById = new Map(live.map((s) => [s.id, s]));
    const members = await readCapped<MemberRow>('duty memberships', (chunk) => supabase
        .from('duty_element_members')
        .select('element_id, shift_id, seat, is_lead, joined_at')
        .eq('organization_id', organizationId)
        .in('shift_id', chunk)
        .is('left_at', null)
        .order('joined_at', { ascending: true })
        .limit(ELEMENT_READ_CAP), [...shiftById.keys()]);
    const byElement = new Map<string, MemberRow[]>();
    for (const m of members) {
        if (!shiftById.has(m.shift_id)) continue;
        const list = byElement.get(m.element_id) ?? [];
        list.push(m);
        byElement.set(m.element_id, list);
    }
    if (byElement.size === 0) return [];
    const elements = await readCapped<BoardElementRow>('duty elements', (chunk) => supabase
        .from('duty_elements')
        .select('id, kind, callsign, capability, net')
        .eq('organization_id', organizationId)
        .in('id', chunk)
        .is('stood_down_at', null)
        .order('id', { ascending: true })
        .limit(ELEMENT_READ_CAP), [...byElement.keys()]);

    const crews = elements.filter((e) => e.kind === 'crew');
    const tasked = crews.length > 0 ? await taskedCrewIds(organizationId, crews.map((c) => c.id)) : new Set<string>();

    // The hull: Fleet on and fleet:view, projected per viewer (projectHull has no officer bypass).
    const perms = viewer.permissions ?? [];
    const showHulls = permissionSatisfied(perms, 'fleet:view') && typeof viewer.id === 'number' && await isModuleOn(organizationId, 'fleet');
    const hullOf = new Map<string, { until: string; hull: FleetHull | null }>();
    if (showHulls) {
        const bookings = await heldElementBookings(organizationId, elements.map((e) => e.id));
        const hullIds = [...new Set([...bookings.values()].map((b) => b.userShipId).filter((id): id is number => typeof id === 'number'))];
        const hullRows = await readCapped<HullRow>('element hulls', (chunk) => supabase
            .from('user_ships')
            .select(HULL_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk.map(Number))
            .order('id', { ascending: true })
            .limit(ELEMENT_READ_CAP), hullIds.map(String));
        const rowById = new Map(hullRows.map((r) => [r.id, r]));
        const fv = { id: viewer.id as number, permissions: perms };
        for (const [elementId, b] of bookings) {
            const row = b.userShipId === null ? undefined : rowById.get(b.userShipId);
            const hull = row ? projectHull(row, fv, { manage: fleetManages(fv), clientRoleId }) : null;
            hullOf.set(elementId, { until: b.endsAt, hull });
        }
    }

    // The net: its name only to a viewer who hears it; its count only to a comms board viewer who hears it.
    const withNet = crews.filter((c) => typeof c.net === 'string' && c.net.length > 0);
    const heard = withNet.length > 0 ? await heardNetsByName(organizationId, viewer) : new Map<string, string | null>();
    const countsWanted = permissionSatisfied(perms, COMMS_BOARD_PERMISSION) && withNet.some((c) => heard.get(c.net as string));
    const counts = countsWanted ? await roomCounts(organizationId) : null;

    const out: DutyElementWire[] = [];
    for (const e of elements) {
        const ms = byElement.get(e.id) ?? [];
        if (ms.length === 0) continue;
        const shifts = ms.map((m) => shiftById.get(m.shift_id)).filter((s): s is LiveShiftForElements => !!s);
        const ends = standsDownAt(shifts.map((s) => s.ends_at));
        const isTasked = e.kind === 'crew' ? tasked.has(e.id) : shifts.some((s) => taskedUsers.has(s.user_id));
        let net: DutyElementWire['net'] = null;
        if (e.kind === 'crew' && typeof e.net === 'string' && e.net.length > 0) {
            if (heard.has(e.net)) {
                net = { name: e.net, heard: true };
                if (countsWanted) {
                    const room = heard.get(e.net);
                    // A room LiveKit does not list has nobody on it; one it lists with no count is unknown.
                    net.connected = room && counts ? (counts.has(room) ? counts.get(room) ?? null : 0) : null;
                }
            } else {
                net = { name: CREW_NET_UNHEARD, heard: false };
            }
        }
        const wire: DutyElementWire = {
            id: e.id,
            kind: e.kind as DutyElementKind,
            callsign: e.kind === 'crew' ? e.callsign : null,
            // 031: a solo stores no capability; its shift's is read (a top-up may have changed it).
            capability: e.kind === 'crew' ? e.capability : (shifts[0]?.capability ?? null),
            members: ms.map((m) => ({ shiftId: m.shift_id, seat: m.seat as DutySeat, isLead: m.is_lead })),
            state: isTasked ? 'tasked' : 'free',
            standsDownAt: ends ? ends.toISOString() : null,
            net,
        };
        if (showHulls) wire.hull = hullOf.get(e.id) ?? null;
        out.push(wire);
    }
    out.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'crew' ? -1 : 1;
        if (a.kind === 'crew') return (a.callsign ?? '').localeCompare(b.callsign ?? '');
        return (a.standsDownAt ?? '').localeCompare(b.standsDownAt ?? '');
    });
    return out;
}

// ---------------------------------------------------------------------------
// The mode flip's crew half (lib/db/duty.ts reconcileDutyMode)
// ---------------------------------------------------------------------------

/**
 * Below Elements nothing is a crew and nothing flies an element's hull: every live crew stands down `mode` (the
 * trigger moves each member back to a solo of their own; their shifts are kept) and every held element booking is
 * released (`stood_down`, a solo's own hull included), each released hull signalled. Idempotent.
 */
export async function dissolveCrewsForMode(organizationId: string): Promise<{ crews: number; hulls: number }> {
    if (!organizationId) throw new Error('dissolveCrewsForMode: organizationId is required');
    const since = releaseWindowStart();
    const { data: crews, error } = await supabase.from('duty_elements')
        .update({ stood_down_at: new Date().toISOString(), stood_down_reason: 'mode' })
        .eq('organization_id', organizationId)
        .eq('kind', 'crew')
        .is('stood_down_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to stand the crews down' });
    const crewIds = ((crews ?? []) as Array<{ id: string }>).map((c) => c.id);
    const { data: released, error: relErr } = await supabase.from('fleet_bookings')
        .update({ state: 'released', ended_at: new Date().toISOString(), ended_reason: 'stood_down' })
        .eq('organization_id', organizationId)
        .eq('holder_kind', 'element')
        .eq('state', 'held')
        .select('user_ship_id');
    handleSupabaseError({ error: relErr, message: 'Failed to release the element hulls' });
    const hulls = ((released ?? []) as Array<{ user_ship_id: number | null }>).map((r) => r.user_ship_id);
    emitHullUpdates(organizationId, hulls);
    await afterMembershipsEnded(organizationId, crewIds, since);
    return { crews: crewIds.length, hulls: hulls.length };
}
