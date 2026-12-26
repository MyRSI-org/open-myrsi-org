/**
 * No React, no DB: it compiles under both tsconfigs, so the writer says the same words the header and the roster
 * render.
 *
 * The database holds the same rules (it refuses with CALLSIGN_TAKEN and SEAT_TAKEN), so these are what a writer
 * checks before it asks, never the boundary.
 *
 * An element is a solo (one per live shift, made by the start trigger) or a crew (a callsign, at most one hull, at most
 * one net and the members on duty in it). A membership is a shift in an element: a seat (pilot or crew) and, beside it,
 * the lead flag, so the lead may also fly.
 */

import type { DutyElementKind, DutySeat, DutyStandDownReason } from '../types.js';
import { CALLSIGN_MAX, callsignProblem } from './memberProfile.js';
import { CAPABILITY_MAX } from './duty.js';

/** duty_elements_kind_check. */
export const DUTY_ELEMENT_KINDS: readonly DutyElementKind[] = ['solo', 'crew'];
/** duty_element_members_seat_check. */
export const DUTY_SEATS: readonly DutySeat[] = ['pilot', 'crew'];
/** duty_elements_stood_down_reason_check. */
export const DUTY_STAND_DOWN_REASONS: readonly DutyStandDownReason[] = ['empty', 'lead', 'dispatch', 'mode'];
/** duty_elements_stood_down_by_check: only the lead's and a dispatcher's stand-down name who did it. */
export const DUTY_ATTRIBUTED_STAND_DOWNS: readonly DutyStandDownReason[] = ['lead', 'dispatch'];

/** A crew's capability, bounded as a shift's is (duty_elements_capability_check). */
export const CREW_CAPABILITY_MAX = CAPABILITY_MAX;
/** A crew's net is a room's name, bounded as a shift's channel is (002; duty_elements_net_check). */
export const CREW_NET_MAX = 80;
/** The callsign a responder row keeps once the crew is pruned (request_responders_crew_callsign_length). */
export const CREW_CALLSIGN_MAX = CALLSIGN_MAX;

export const CREW_CALLSIGN_TAKEN = 'Another crew on duty has that callsign.';
export const PILOT_SEAT_TAKEN = 'Someone else is flying.';
export const SEAT_UNKNOWN = 'Pick pilot or crew.';

type Instant = string | number | Date;

const toMs = (v: Instant | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    const ms = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
};

/** A crew's callsign as it is stored: runs of whitespace made one space, trimmed. Not text: null. */
export function normaliseCrewCallsign(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    return v.replace(/\s+/g, ' ').trim();
}

/**
 * The one sentence a refused crew callsign gets, or null when it may be stored: the member callsign's shape (2 to 24,
 * letters and digits with space . _ ' - inside) and its reserved words (lib/memberProfile.ts), judged as stored.
 */
export function crewCallsignProblem(v: unknown): string | null {
    return callsignProblem(normaliseCrewCallsign(v) ?? '');
}

/** The key the one-live-callsign index reads: lower(callsign). The shape is ASCII, so JS and Postgres agree. */
export const crewCallsignKey = (callsign: string): string => callsign.toLowerCase();

export interface CallsignHolder {
    id: string;
    kind: DutyElementKind;
    callsign: string | null;
    stoodDownAt: Instant | null;
}

/**
 * Is `callsign` held by another live crew of the org: case-blind, as duty_elements_one_live_callsign (lower(callsign)
 * among crews not stood down). A solo has none; a stood-down crew frees its callsign. `exceptId` is the crew being
 * renamed, which never blocks itself.
 */
export function callsignTaken(callsign: string, elements: readonly CallsignHolder[], exceptId: string | null = null): boolean {
    const want = normaliseCrewCallsign(callsign);
    if (!want) return false;
    const key = crewCallsignKey(want);
    return elements.some((e) => e.kind === 'crew' && e.id !== exceptId && e.stoodDownAt === null
        && typeof e.callsign === 'string' && crewCallsignKey(e.callsign) === key);
}

/** An open membership (left_at NULL) as the seat and lead rules read it. */
export interface OpenMembership {
    id: string;
    shiftId: string;
    seat: DutySeat;
    isLead: boolean;
    joinedAt: Instant;
    /** The membership's shift has not ended (duty_shifts.ended_at IS NULL). */
    shiftLive: boolean;
}

/**
 * The words a seat is refused with, or null. A crew seat is never full; the pilot seat holds one open member
 * (duty_element_members_one_pilot), and a member's own seat never blocks them (`shiftId`, null for a joiner). The lead
 * flag is not a seat: a lead may take the pilot seat.
 */
export function seatProblem(open: readonly OpenMembership[], seat: unknown, shiftId: string | null): string | null {
    if (!(DUTY_SEATS as readonly unknown[]).includes(seat)) return SEAT_UNKNOWN;
    if (seat !== 'pilot') return null;
    return open.some((m) => m.seat === 'pilot' && m.shiftId !== shiftId) ? PILOT_SEAT_TAKEN : null;
}

/**
 * Does a joiner take the lead: only when no open member holds it (031's duty_move_to_crew; the one-open-lead index
 * makes a second impossible). The former of a crew always does.
 */
export function joinsAsLead(open: readonly OpenMembership[]): boolean {
    return !open.some((m) => m.isLead);
}

const byJoined = (a: OpenMembership, b: OpenMembership): number => {
    const ja = toMs(a.joinedAt) ?? Number.POSITIVE_INFINITY;
    const jb = toMs(b.joinedAt) ?? Number.POSITIVE_INFINITY;
    if (ja !== jb) return ja < jb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/**
 * Who holds the lead once a membership has ended, from the memberships still open (031's duty_after_leave): nobody on a
 * live shift left, null, and the crew stands down `empty`; a live lead keeps it; else it passes to the earliest
 * remaining member by joined time, then membership id, their seat unchanged. Returns the lead's membership id.
 */
export function leadAfterLeave(remaining: readonly OpenMembership[]): string | null {
    const live = remaining.filter((m) => m.shiftLive);
    if (live.length === 0) return null;
    const lead = live.find((m) => m.isLead);
    if (lead) return lead.id;
    return [...live].sort(byJoined)[0].id;
}

/** When a crew stands down by itself if nobody leaves first: the latest of its members' shift ends. None: null. */
export function standsDownAt(memberShiftEnds: readonly Instant[]): Date | null {
    let latest: number | null = null;
    for (const e of memberShiftEnds) {
        const ms = toMs(e);
        if (ms !== null && (latest === null || ms > latest)) latest = ms;
    }
    return latest === null ? null : new Date(latest);
}

/** What a member who cannot hear a crew's net reads in its place: the net's name never reaches them. */
export const CREW_NET_UNHEARD = 'a net';

/**
 * The words a crew write is refused with. One list, so the writer and the header say the same thing. A refusal that
 * is a boundary (another org's id, not the lead) is a SecurityDenial carrying these words; the rest are plain.
 */
export const CREW_WORDS = Object.freeze({
    noCrews: 'This org does not run crews.',
    notOnDuty: 'Go on duty first.',
    notInCrew: 'You are not in a crew.',
    crewGone: 'That crew has stood down.',
    crewNotFound: 'Crew not found.',
    alreadyInCrew: 'You are already in that crew.',
    notLead: "Only the crew's lead can do that.",
    netUnheard: 'Pick a net you can hear.',
    fleetOff: 'Fleet is off in this organisation.',
    hullHeld: 'Your crew already flies a hull. Its owner can take it back first.',
    noHull: 'Your crew has no hull.',
    hullOvertaken: 'Your crew or its ship changed just now. Look again, then set the ship.',
    nothingToChange: 'Nothing to change.',
});
