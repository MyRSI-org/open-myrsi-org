// What a Government record IS at an instant, read from what is stored.
//
// The clock (lib/db/government/govClock.ts) only RECORDS what these already say: a term that
// passed its recorded end, an order past its expiry, a bill that has sat in Voting too long. A
// member never waits for a tick to see it — the server's readers and the client's screens answer
// with these same functions, so a stopped runner can never stretch a seat's vote, veto or order
// power past its recorded end. Pure and dependency-free: server and client import the same code.

import { BILL_STALL_DAYS, MOTION_CLOSE_DEFAULT_HOURS, MOTION_CLOSE_MAX_HOURS, MOTION_CLOSE_MIN_HOURS } from './governmentClock.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** An instant as epoch ms; NaN when it cannot be read. */
function msOf(at: number | string | Date): number {
    if (typeof at === 'number') return at;
    if (at instanceof Date) return at.getTime();
    return Date.parse(at);
}

/** What a seat needs for the live test: the camelCase mapper shape or the snake_case row. */
export interface SeatTimes {
    endedAt?: string | null;
    termEndsAt?: string | null;
    ended_at?: string | null;
    term_ends_at?: string | null;
}

/**
 * Is this seat live at `now`? Not ended, and its recorded term not yet over. A seat with no
 * recorded end is open-ended: legacy holders are never given one. A recorded end that cannot
 * be read is treated as passed (a gate fails closed).
 */
export function isSeatLive(holder: SeatTimes, now: number | string | Date): boolean {
    const ended = holder.endedAt ?? holder.ended_at;
    if (ended) return false;
    const termEnds = holder.termEndsAt ?? holder.term_ends_at;
    if (termEnds == null || termEnds === '') return true;
    const ends = Date.parse(termEnds);
    const at = msOf(now);
    if (!Number.isFinite(ends) || !Number.isFinite(at)) return false;
    return ends > at;
}

/**
 * Does a candidate stand in a count? Still standing, or withdrawn at or after the polls closed (that withdrawal raced
 * the close: the count saw them standing). Before the close a withdrawal is final; no close on record counts the
 * standing only. The certify gate (conflictedCandidateUserIds) and the Overview's Certify verb read this one rule.
 */
export function standsInCount(withdrawnAt: string | null | undefined, closedAt: string | null | undefined): boolean {
    if (!withdrawnAt) return true;
    const closed = closedAt ? Date.parse(closedAt) : Number.NaN;
    return Number.isFinite(closed) && Date.parse(withdrawnAt) >= closed;
}

export type GovernmentOrderStatus = 'draft' | 'active' | 'expired' | 'revoked';

/** What an order needs for the status test (the raw row the orders reader returns, or the client's copy). */
export interface OrderTimes {
    status?: string | null;
    expires_at?: string | null;
}

/**
 * The order's status at `now`: an `active` order whose `expires_at` has come reads `expired`
 * whether or not the clock has recorded it. Every other status is what is stored.
 */
export function orderStatusAt(order: OrderTimes, now: number | string | Date): string {
    const status = order.status ?? '';
    if (status !== 'active' || !order.expires_at) return status;
    const expires = Date.parse(order.expires_at);
    const at = msOf(now);
    if (!Number.isFinite(expires) || !Number.isFinite(at)) return status;
    return expires <= at ? 'expired' : status;
}

/** What a bill needs for the stall test (the mapper's camelCase shape). */
export interface BillTimes {
    status?: string | null;
    votingStart?: string | null;
}

/** When a bill that opened its vote at `votingStart` counts as stalled. */
export function billStallsAt(votingStart: string | number | Date): number {
    return msOf(votingStart) + BILL_STALL_DAYS * DAY_MS;
}

/** Has this bill sat in Voting for BILL_STALL_DAYS or more? It stays open; a person concludes it. */
export function isBillStalled(bill: BillTimes, now: number | string | Date): boolean {
    if (bill.status !== 'Voting' || !bill.votingStart) return false;
    const stalls = billStallsAt(bill.votingStart);
    const at = msOf(now);
    return Number.isFinite(stalls) && Number.isFinite(at) && stalls <= at;
}

/** What a motion needs for the close test (the mapper's camelCase shape). */
export interface MotionTimes {
    status?: string | null;
    closesAt?: string | null;
}

/**
 * Is this motion's vote over at `now`? A motion in Voting past its `closesAt` takes no more votes,
 * whether or not it has been concluded yet. A vote started before v16 has no close time and
 * stays open until someone concludes it.
 */
export function motionVoteClosed(motion: MotionTimes, now: number | string | Date): boolean {
    if (motion.status !== 'Voting' || !motion.closesAt) return false;
    const closes = Date.parse(motion.closesAt);
    const at = msOf(now);
    if (!Number.isFinite(closes) || !Number.isFinite(at)) return true;
    return closes <= at;
}

/**
 * How long a motion vote runs, in whole hours: nothing sent is the default, a number is
 * rounded and held to the bounds, anything else is null (refused).
 */
export function motionVoteHours(value: unknown): number | null {
    if (value === undefined || value === null || value === '') return MOTION_CLOSE_DEFAULT_HOURS;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.min(MOTION_CLOSE_MAX_HOURS, Math.max(MOTION_CLOSE_MIN_HOURS, Math.round(value)));
}

/** When a vote started at `startMs` for `hours` closes (ISO). */
export function motionClosesAt(startMs: number, hours: number): string {
    return new Date(startMs + hours * HOUR_MS).toISOString();
}
