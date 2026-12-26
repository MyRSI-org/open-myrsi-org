/**
 * The member record's switches and section caps (lib/db/memberRecord.ts reads them; the record UI
 * reads the same numbers to say what a capped section holds). Pure; both tsconfigs.
 */

import { OperationStatus, type ServiceRequestStatus } from '../types.js';
import { COMPLETED_STATUSES } from './requestStates.js';

export const RECORD_SHOWS_OPERATIONS_COUNT: boolean = true;

/** The record's change history (member_record_events), newest first. The meta says when it is full. */
export const RECORD_EVENTS_CAP = 200;
/** Position history rows (user_position_history_unified), newest first. */
export const RECORD_POSITIONS_CAP = 500;
/**
 * The page size of the record's operations and requests: the first page rides the record, every
 * older one comes from `personnel_history_page`. `operationsNext` / `requestsNext` say whether more
 * exist (null = the list is complete).
 */
export const RECORD_ROWS_CAP = 25;

// ── The took-part rule ─────────────────────────────────────────────
// An operation counts on a member's record when it is Concluded and their roster row is a PRESENT
// mark, or else neither a miss nor a declined RSVP. A present mark wins over a declined RSVP. The
// patterns are PostgREST ilike patterns (case-insensitive; `*` is any run) and they are interpolated
// into a filter, so they are constants of [a-z*] only (a test holds that).

/** Attendance marks that mean "was there": they count the op whatever the RSVP said. */
export const RECORD_OP_PRESENT_ATTENDANCE: readonly string[] = Object.freeze(['attended', 'late']);
/** Attendance marks that mean "was not there". An excused absence is a miss. */
export const RECORD_OP_ABSENT_ATTENDANCE: readonly string[] = Object.freeze(['no*show', 'excused']);
/** RSVP answers that mean "not coming". */
export const RECORD_OP_DECLINED_RSVP: readonly string[] = Object.freeze(['declined']);

/**
 * An RSVP is open while the op is being planned; it closes at Active. Claiming one on the seat board
 * (components/views/operations/seats/SeatBoard.tsx, PLAN's Seats card) answers it.
 */
export const OPERATION_RSVP_OPEN_STATUSES: readonly string[] = Object.freeze([OperationStatus.Planning, OperationStatus.Scheduled]);

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An ilike pattern above as a JS test, the way PostgREST reads it: any case, `*` any run, the whole value. */
const ilikeTest = (pattern: string): RegExp => new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`, 'i');

function matchesAny(value: string | null | undefined, patterns: readonly string[]): boolean {
    return typeof value === 'string' && patterns.some((p) => ilikeTest(p).test(value));
}

/** A member's roster row on an operation, as the writers read it. */
export interface RosterMarks {
    attendance: string | null | undefined;
    rsvp: string | null | undefined;
}

/**
 * The took-part rule for ONE roster row, in JS, from the same patterns as the record's SQL tree: a
 * present mark, or else neither a miss nor a declined RSVP. (The op must also be Concluded to count.)
 */
export function rosterRowCounts(row: RosterMarks): boolean {
    if (matchesAny(row.attendance, RECORD_OP_PRESENT_ATTENDANCE)) return true;
    return !matchesAny(row.attendance, RECORD_OP_ABSENT_ATTENDANCE) && !matchesAny(row.rsvp, RECORD_OP_DECLINED_RSVP);
}

/** Why a member may not take THEMSELVES off an operation. */
export type SelfLeaveBlock = 'concluded' | 'marked' | 'declined';

/**
 * Closed on the leave side. Leaving deletes the roster row and a re-join writes a fresh one, which
 * counts once the op concludes; so leaving and joining again would clear whatever keeps the op off the
 * member's record. A member may therefore not take themselves off an op that has concluded, over a No
 * Show or Excused mark, or over a Declined RSVP once RSVPs are closed (while they are open the member
 * can change the answer anyway). A row that already counts may leave: that only lowers the number. An
 * officer taking someone off is not held to this. Null = the member may leave.
 */
export function selfLeaveBlock(row: RosterMarks | null, opStatus: string): SelfLeaveBlock | null {
    if (opStatus === OperationStatus.Concluded) return 'concluded';
    if (!row || rosterRowCounts(row)) return null;
    if (matchesAny(row.attendance, RECORD_OP_ABSENT_ATTENDANCE)) return 'marked';
    return OPERATION_RSVP_OPEN_STATUSES.includes(opStatus) ? null : 'declined';
}

/**
 * The request statuses the record counts and lists: a completed job, whatever its outcome (an
 * aborted request is a stand-down, not a completion). A row also needs its close time.
 */
export const RECORD_REQUEST_STATUSES: readonly ServiceRequestStatus[] = COMPLETED_STATUSES;
