// The Government clock's shared vocabulary.
//
// Pure and dependency-free: the server (the sweep, the election/motion writers, the 009 parity
// tests) and the client (status chips, "closed early by") read the SAME lists.
// tests/governmentClockSchemaParity pins the two together.
//
// What the clock may do, in one place: it opens candidacy at a stored candidacy_start, closes
// nominations, opens voting, closes the polls and COUNTS. It never certifies and never seats. A
// window that passed while it was not watching is FLAGGED for a person, never advanced.

import type { ElectionCountOutcome, ElectionFlagReason } from '../types.js';

/** Every election status, in lifecycle order. The 009 status CHECK mirrors it. */
export const ELECTION_STATUSES = [
    'Draft', 'Candidacy', 'Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Cancelled', 'Runoff',
] as const;

/** Statuses the clock may move an election out of. */
export const CLOCKED_ELECTION_STATUSES = ['Draft', 'Candidacy', 'Voting', 'Counting'] as const;

/** Statuses nothing moves on from (a person or the count ended it). */
export const TERMINAL_ELECTION_STATUSES = ['Concluded', 'Void', 'Cancelled', 'Runoff'] as const;

export const ELECTION_COUNT_OUTCOMES: readonly ElectionCountOutcome[] = [
    'elected', 'runoff', 'no_quorum', 'no_votes', 'inconclusive', 'tie',
];

export const ELECTION_FLAG_REASONS: readonly ElectionFlagReason[] = [
    'missed', 'too_few_candidates', 'electorate_unknown', 'count_failed', 'runoff_unscheduled',
];

/**
 * Who moved a record on: `user:<id>` (a person) or `system:<job>` (the clock). The same two shapes
 * as the notification spine's `resolved_by` (lib/notificationSpine.ts formatResolvedBy /
 * parseResolvedBy — use those to build and read it). Never a NULL user id: NULL already means
 * "a deleted officer" under ON DELETE SET NULL.
 */
export const GOV_ACTOR_SQL_RE = '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$';

/** The clock's own actor words. */
export const GOV_CLOCK_ACTOR = 'system:government_windows';
export const GOV_TERMS_ACTOR = 'system:government_terms';

/** A reason a person gives for a cancel or a void. */
export const GOV_REASON_MAX = 500;

/** A motion is hours: the default and the bounds of its vote. */
export const MOTION_CLOSE_DEFAULT_HOURS = 24;
export const MOTION_CLOSE_MIN_HOURS = 1;
export const MOTION_CLOSE_MAX_HOURS = 72;

/** A bill in Voting this long is flagged as stalled and never concluded by the clock. */
export const BILL_STALL_DAYS = 14;

/** A term ending this soon is told to the people who can refill the seat. */
export const TERM_WARNING_DAYS = 14;

/**
 * The clock's watch gap. If the windows job has not touched an org for longer than this, its
 * `watching_since` restarts, so anything that came due in the gap is flagged, not advanced. It is
 * the health strip's overdue threshold for a 5-minute job ((OVERDUE_TICKS + 1) × 300 s).
 */
export const GOV_CLOCK_GAP_SECONDS = 900;

/**
 * The electorate's window: the shortest vote anyone below gov:admin may run, schedule or close by hand. A schedule
 * written by an electoral officer gives voting at least this long, voting is not opened by hand with less than this
 * left, and the polls are not closed by hand before their scheduled close (or, with none, before they have been open
 * this long). Only a government administrator goes shorter; the clock keeps the stored schedule.
 */
export const ELECTION_MIN_VOTING_HOURS = 24;

/** A count claimed this long ago and never finished is re-counted (the tally is deterministic). */
export const COUNT_RESUME_SECONDS = 600;

/** How long a failure may persist before it becomes a flag a person sees (electorate, count). */
export const GOV_FLAG_GRACE_SECONDS = 900;
