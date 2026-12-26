// The five-minute sweeps' due definitions, asked in the scheduler's minute call.
//
// Five sweeps tick every five minutes, and on most ticks each sends an idle probe that reads an empty answer. Their probes are now
// questions in the minute's one call: a probe answered idle is not read. Each definition is the probe's own filter, applied to the
// probe's read (`applyMinuteDue`) or, for the fleet's OR'd probes, written as its logic-tree member (`minuteDueLogic`), so the
// question and the read are the same object. A superset, so a probe is never answered idle when the read would have found a row (an
// org gated off only makes it "due").
//
//   fleet_bookings           fleet_clock's lapsed requests                  fleetRequestLapseDue
//   user_ships               fleet_clock's cover (today, soon) and claims    fleetCoverDue, fleetClaimDue
//   fleet_loans              fleet_clock's two loan stages                  fleetLoanDue
//   operations (key          fleet_clock's diagrams: operations ahead       operationsAheadDue
//     operations_ahead)
//   notification_push_holds  quiet_hours_release: any hold at all           quietHoldDue
//   access_asks              access_asks: any open ask                      accessAskOpenDue
//   intel_bulletins          intel_tick's filing of ended bulletins         intelBulletinEndedDue
//   intel_subjects           intel_tick's stale recompute                   intelSubjectStaleDue
//   academy_sessions         academy_clock's reminders                      academyRunSoonDue
//
// An integer is sent as a string literal (the routine renders it with %L; Postgres reads it as the column's type), as PostgREST
// sends it.

import type { MinuteDueCheck, MinuteDuePredicate } from './minuteDue.js';
import { COVER_WARN_DAYS } from '../../fleet/condition.js';
import { LOAN_STAFF_STAGE_DAYS } from '../../fleet/loans.js';
import { DIAGRAM_NOTICE_HORIZON_DAYS } from '../../fleet/diagrams.js';
import { REMINDER_WINDOW_MS } from '../../academy.js';

const iso = (ms: number) => new Date(ms).toISOString();
const dayOf = (ms: number) => iso(ms).slice(0, 10);
const DAY_MS = 86_400_000;

/** fleet_clock: an open request past its `requested_until` (fleet.ts lapseRequests). */
export const fleetRequestLapseDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'state', op: 'eq', val: 'requested' },
    { col: 'requested_until', op: 'lte', val: iso(nowMs) },
];

/** fleet_clock: a cover stage's due hulls (fleet.ts coverPass's read, every org). */
export function fleetCoverDue(stage: 'soon' | 'today', nowMs: number): MinuteDuePredicate {
    const base: MinuteDuePredicate = [
        { col: 'archived_at', op: 'is_null' }, { col: 'status', op: 'neq', val: 'Sold' }, { col: 'cover_lti', op: 'eq', val: false },
    ];
    const today = dayOf(nowMs);
    return stage === 'soon'
        ? [...base, { col: 'cover_told', op: 'eq', val: '0' }, { col: 'cover_until', op: 'gt', val: today },
            { col: 'cover_until', op: 'lte', val: dayOf(nowMs + COVER_WARN_DAYS * DAY_MS) }]
        : [...base, { col: 'cover_told', op: 'lt', val: '2' }, { col: 'cover_until', op: 'lte', val: today }];
}

/** fleet_clock: a destroyed hull whose claim timer ran out (fleet.ts claimHalf's read, every org). */
export const fleetClaimDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'archived_at', op: 'is_null' }, { col: 'condition', op: 'eq', val: 'destroyed' }, { col: 'insurance_due_at', op: 'lte', val: iso(nowMs) },
];

/** fleet_clock: a loan stage's due loans (fleet.ts loanStage's read, every org). */
export function fleetLoanDue(stage: 'due' | 'staff', nowMs: number): MinuteDuePredicate {
    return [
        { col: 'returned_at', op: 'is_null' },
        { col: 'overdue_told', op: 'eq', val: stage === 'due' ? '0' : '1' },
        { col: 'due_at', op: 'lte', val: iso(nowMs - (stage === 'due' ? 0 : LOAN_STAFF_STAGE_DAYS * DAY_MS)) },
    ];
}

/** fleet_clock's diagrams: an operation not concluded, starting within the notice horizon (fleet.ts diagramHalf, every org). */
export const operationsAheadDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'status', op: 'neq', val: 'Concluded' },
    { col: 'scheduled_start', op: 'gt', val: iso(nowMs) },
    { col: 'scheduled_start', op: 'lte', val: iso(nowMs + DIAGRAM_NOTICE_HORIZON_DAYS * DAY_MS) },
];

/** quiet_hours_release: any held push at all (notificationHolds.ts runQuietHoursRelease reads every hold; the key is never null). */
export const quietHoldDue = (): MinuteDuePredicate => [{ col: 'organization_id', op: 'not_null' }];

/** access_asks: any open ask (accessAsks.ts runAccessAsksClock's org list). */
export const accessAskOpenDue = (): MinuteDuePredicate => [{ col: 'status', op: 'eq', val: 'open' }];

/** intel_tick: a bulletin whose window ended and that is not filed (intel.ts fileEndedBulletins, every org). */
export const intelBulletinEndedDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'filed_at', op: 'is_null' }, { col: 'duration_minutes', op: 'gt', val: '0' }, { col: 'expires_at', op: 'lte', val: iso(nowMs) },
];

/** intel_tick: a stale subject (intel.ts STALE_SUBJECT, the pre-read's and the page read's own filter, every org). */
export const intelSubjectStaleDue = (): MinuteDuePredicate => [{ col: 'stale_at', op: 'not_null' }];

/** academy_clock: a scheduled, dated run not yet reminded, starting within the reminder window (academy/clock.ts, every org). */
export const academyRunSoonDue = (nowMs: number): MinuteDuePredicate => [
    { col: 'status', op: 'eq', val: 'scheduled' }, { col: 'is_implicit', op: 'eq', val: false }, { col: 'reminded_at', op: 'is_null' },
    { col: 'starts_at', op: 'gt', val: iso(nowMs) }, { col: 'starts_at', op: 'lt', val: iso(nowMs + REMINDER_WINDOW_MS) },
];

/** The five-minute sweeps that read the minute's answer, and their checks at `atMs`. */
const SWEEP_CHECKS: Readonly<Record<string, (atMs: number) => MinuteDueCheck[]>> = Object.freeze({
    fleet_clock: (atMs: number): MinuteDueCheck[] => [
        { table: 'fleet_bookings', predicates: [fleetRequestLapseDue(atMs)] },
        { table: 'user_ships', predicates: [fleetCoverDue('today', atMs), fleetCoverDue('soon', atMs), fleetClaimDue(atMs)] },
        { table: 'fleet_loans', predicates: [fleetLoanDue('due', atMs), fleetLoanDue('staff', atMs)] },
        { table: 'operations', key: 'operations_ahead', predicates: [operationsAheadDue(atMs)] },
    ],
    quiet_hours_release: (): MinuteDueCheck[] => [{ table: 'notification_push_holds', predicates: [quietHoldDue()] }],
    access_asks: (): MinuteDueCheck[] => [{ table: 'access_asks', predicates: [accessAskOpenDue()] }],
    intel_tick: (atMs: number): MinuteDueCheck[] => [
        { table: 'intel_bulletins', predicates: [intelBulletinEndedDue(atMs)] },
        { table: 'intel_subjects', predicates: [intelSubjectStaleDue()] },
    ],
    academy_clock: (atMs: number): MinuteDueCheck[] => [{ table: 'academy_sessions', predicates: [academyRunSoonDue(atMs)] }],
});

/** The five-minute sweeps whose probes ride in the minute's call. */
export const FIVE_MINUTE_DUE_JOBS: readonly string[] = Object.freeze(Object.keys(SWEEP_CHECKS));

/** The checks of the five-minute sweeps due this minute (`jobs`), at `atMs`. */
export function fiveMinuteDueChecks(atMs: number, jobs: readonly string[]): MinuteDueCheck[] {
    return FIVE_MINUTE_DUE_JOBS.filter((j) => jobs.includes(j)).flatMap((j) => SWEEP_CHECKS[j](atMs));
}
